import {
  escapeHtml, notify, copyToClipboard, getST, logWarn,
} from './utils.js';
import { state } from './store.js';
import { redactSecrets, ensureApiSecretsLoaded } from './api-manager.js';
import { ICONS, uiCtx, getOrbSize } from './ui-common.js';
import { getViewportRect, getOrbPosition, wakeOrb, scheduleOrbIdle } from './ui-drag.js';
import { notifyCompanionEvent } from './ui-companion.js';
import {
  resolveChannelInfo, getChannelQuotaWarningText, recordChannelUsage, ensureAiHistoryLoaded,
} from './ai-usage-store.js';
import {
  computeMonitorHealthStats, countConsecutiveFailures, formatBriefRecordReport,
  formatLiveMetricsText, detectUnclosedTagsInText,
} from './api-monitor-utils.js';

const DEFAULT_SLOW_SEC = 45;
const DEFAULT_STALL_SEC = 30;
const SNOOZE_MS = 60 * 1000;
const MAX_RAW_PREVIEW = 4000;
const MAX_HISTORY = 20;
const WATCHDOG_INTERVAL_MS = 2000;

const activeRequests = new Map();
const requestHistory = [];
let origFetch = null;
let fetchInstalled = false;
let watchdogTimer = null;
let bubbleAutoHideTimer = null;
let bubbleEl = null;
let currentBubble = null;
let lastAlertRecord = null;
let reqSeq = 0;
let autoRetryCount = 0;
let autoRetryTimer = null;
let autoRetryTickTimer = null;
let autoRetryStartFallbackTimer = null;
let autoRetryDeadline = 0;
let autoRetryReason = '';
let autoRetryInProgress = false;
let lastManualStopAt = 0;
let lastMainGenType = '';
let pendingBadgeBubble = null;
let savedDocTitle = null;
let titleVisBound = false;
let tagRepairTriggerFn = null;

export function registerTagRepairTrigger(fn) {
  tagRepairTriggerFn = typeof fn === 'function' ? fn : null;
}

function isFocusModeForBubble() {
  if (state.previewCtx?.type === 'favDetail' && state.previewCtx.fullscreen) return true;
  if (state.selectPopup?.type === 'aiResultContentEdit') return true;
  return false;
}

function restoreDocTitle() {
  if (savedDocTitle !== null && typeof document !== 'undefined') {
    document.title = savedDocTitle;
    savedDocTitle = null;
  }
}

function bindTitleVisibilityGuard() {
  if (titleVisBound || typeof document === 'undefined') return;
  titleVisBound = true;
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) restoreDocTitle();
  });
}

function maybeSetBackgroundTitle(prefix) {
  if (state.store?.settings?.enableApiMonitorTitleAlert === false) return;
  if (typeof document === 'undefined' || !document.hidden) return;
  bindTitleVisibilityGuard();
  if (savedDocTitle === null) savedDocTitle = document.title;
  document.title = `[${prefix}] ${savedDocTitle}`;
}

export function notifyBgAiJobBubble({ level = 'ok', title = '后台 AI 任务', message = '', sub = '' } = {}, autoHideMs = 7000) {
  showOrbBubble({
    reqId: `bgjob_${Date.now().toString(36)}`,
    level,
    title,
    message,
    sub: redactSecrets(sub || ''),
    forceShow: true,
  }, autoHideMs);
  if (level === 'error') maybeSetBackgroundTitle('报错');
  else if (level === 'ok') maybeSetBackgroundTitle('完成');
}

export function flushPendingMonitorBubble() {
  if (!pendingBadgeBubble) return false;
  const { payload, autoHideMs } = pendingBadgeBubble;
  pendingBadgeBubble = null;
  syncOrbStatusRing();
  showOrbBubble({ ...payload, skipDefer: true }, autoHideMs);
  return true;
}

function isMonitorEnabled() {
  return state.store?.settings?.enableApiMonitorBubble !== false;
}

function getThresholds() {
  const s = state.store?.settings || {};
  const slowRaw = Number(s.apiMonitorSlowSec);
  const stallRaw = Number(s.apiMonitorStallSec);
  return {
    slowSec: (!Number.isNaN(slowRaw) && slowRaw >= 10 && slowRaw <= 300) ? Math.round(slowRaw) : DEFAULT_SLOW_SEC,
    stallSec: (!Number.isNaN(stallRaw) && stallRaw >= 10 && stallRaw <= 300) ? Math.round(stallRaw) : DEFAULT_STALL_SEC,
  };
}

function getAutoRetryConfig() {
  const s = state.store?.settings || {};
  const maxRaw = Number(s.apiAutoRetryMax);
  const delayRaw = Number(s.apiAutoRetryDelaySec);
  return {
    enabled: !!s.apiAutoRetryEnabled,
    maxRetries: (!Number.isNaN(maxRaw) && maxRaw >= 1 && maxRaw <= 5) ? Math.round(maxRaw) : 2,
    baseDelaySec: (!Number.isNaN(delayRaw) && delayRaw >= 2 && delayRaw <= 60) ? Math.round(delayRaw) : 4,
    onNetwork: s.apiAutoRetryOnNetwork !== false,
    onEmpty: s.apiAutoRetryOnEmpty !== false,
    on429: !!s.apiAutoRetryOn429,
    onTimeout: !!s.apiAutoRetryOnTimeout,
  };
}

function clearAutoRetryStartFallbackTimer() {
  if (autoRetryStartFallbackTimer) {
    clearTimeout(autoRetryStartFallbackTimer);
    autoRetryStartFallbackTimer = null;
  }
}

function clearAutoRetryTimers() {
  if (autoRetryTimer) {
    clearTimeout(autoRetryTimer);
    autoRetryTimer = null;
  }
  if (autoRetryTickTimer) {
    clearInterval(autoRetryTickTimer);
    autoRetryTickTimer = null;
  }
  clearAutoRetryStartFallbackTimer();
  autoRetryDeadline = 0;
}

function cancelAutoRetry(resetCounter = true) {
  clearAutoRetryTimers();
  autoRetryReason = '';
  if (resetCounter) {
    autoRetryCount = 0;
    autoRetryInProgress = false;
  }
}

function classifyRetryKind(rec, errDetail = '') {
  const errCode = Number(rec?.errorCode) || 0;
  const httpCode = Number(rec?.status) || 0;
  const code = errCode >= 400 ? errCode : httpCode;
  if (code === 400 || code === 401 || code === 403 || code === 404 || code === 413) return 'fatal';
  if (code === 429) return '429';
  if (code === 408 || code >= 500) return 'network';
  const low = String(errDetail || '').toLowerCase();
  if (/invalid.?api.?key|unauthorized|forbidden|context.?length|max.?tokens.?exceed|model.?not.?found|content.?filter|safety/.test(low)) {
    return 'fatal';
  }
  if (/429|rate.?limit|too many requests|quota|resource_exhausted|限流|限频|配额|请求过于频繁|请求太频繁|并发限制/.test(low)) {
    return '429';
  }
  return 'network';
}

function formatAutoRetryReason(rec, retryKind) {
  const isFake200 = rec.status >= 200 && rec.status < 300;
  if (retryKind === '429') return isFake200 ? '伪200返回429/限流' : 'HTTP 429 限流';
  if (isFake200 && rec.errorCode >= 400) return `伪200返回错误 (${rec.errorCode})`;
  if (isFake200) return '接口返回错误内容';
  return rec.status ? `HTTP ${rec.status} 异常` : '网络连接或流式中断';
}

function executeAutoRetryNow() {
  clearAutoRetryTimers();
  autoRetryInProgress = true;
  autoRetryStartFallbackTimer = setTimeout(() => {
    autoRetryStartFallbackTimer = null;
    if (autoRetryInProgress) {
      autoRetryInProgress = false;
      notify('warning', '自动重试未能启动（酒馆可能正忙），请手动重试');
    }
  }, 5000);
  retryMainChatRequest();
}

function scheduleAutoRetry(rec, reason, kind) {
  if (!rec || !rec.isMainChat || rec.isMock || rec.aborted) return false;
  if (Date.now() - lastManualStopAt < 3000) return false;
  const cfg = getAutoRetryConfig();
  if (!cfg.enabled) return false;
  if (kind === 'fatal') return false;
  if (kind === 'network' && !cfg.onNetwork) return false;
  if (kind === '429' && !cfg.on429) return false;
  if (kind === 'empty' && !cfg.onEmpty) return false;
  if (kind === 'timeout' && !cfg.onTimeout) return false;
  if (autoRetryCount >= cfg.maxRetries) return false;

  clearAutoRetryTimers();
  autoRetryCount++;
  const baseWait = Math.min(60, Math.round(cfg.baseDelaySec * Math.pow(2, autoRetryCount - 1)));
  let delaySec = baseWait;
  if (kind === '429') {
    const jitter = Math.floor(Math.random() * 4);
    const serverWait = Number(rec.retryAfterSec) || 0;
    delaySec = Math.min(60, Math.max(serverWait, Math.max(10, baseWait)) + jitter);
  }
  autoRetryReason = reason || '请求异常';
  autoRetryDeadline = Date.now() + delaySec * 1000;

  const msg = `${autoRetryReason}，将在 ${delaySec}s 后自动重试…`;
  showOrbBubble({
    reqId: rec.id,
    level: 'warn',
    title: `主对话 · 自动重试 (${autoRetryCount}/${cfg.maxRetries})`,
    message: msg,
    sub: rec.urlDisplay,
    canCancelRetry: true,
    canRetryNow: true,
    record: snapshotRecord(rec),
    forceShow: true,
  }, 0);

  autoRetryTickTimer = setInterval(() => {
    const remain = Math.max(0, Math.ceil((autoRetryDeadline - Date.now()) / 1000));
    if (remain <= 0) {
      if (autoRetryTickTimer) { clearInterval(autoRetryTickTimer); autoRetryTickTimer = null; }
      return;
    }
    updateActiveBubbleText(rec.id, `${autoRetryReason}，将在 ${remain}s 后自动重试…`);
  }, 500);

  autoRetryTimer = setTimeout(() => {
    executeAutoRetryNow();
  }, delaySec * 1000);
  return true;
}

function stopMainChatForTimeoutRetry() {
  try {
    const st = getST();
    if (typeof st?.stopGeneration === 'function') st.stopGeneration();
  } catch (e) {}
  try {
    const stopBtn = document.getElementById('mes_stop');
    if (stopBtn && stopBtn.offsetParent !== null) stopBtn.click();
  } catch (e) {}
}

function sanitizeUrlForDisplay(rawUrl) {
  const raw = String(rawUrl || '').trim();
  if (!raw) return '（未知接口）';
  try {
    const u = new URL(raw, window.location.origin);
    return redactSecrets(`${u.origin}${u.pathname}`);
  } catch (e) {
    return redactSecrets(raw.split('?')[0]);
  }
}

function detectRequestStreamFlag(init) {
  const body = init?.body;
  if (typeof body !== 'string' || !body) return null;
  const m = body.match(/"stream"\s*:\s*(true|false)/i);
  if (!m) return null;
  return m[1].toLowerCase() === 'true';
}

function extractBodyMetaLite(init) {
  const body = init?.body;
  if (typeof body !== 'string' || !body) return { source: '', reverse_proxy: '', custom_url: '', estPromptTokens: 0 };
  const pickStr = (key) => {
    const m = body.match(new RegExp(`"${key}"\\s*:\\s*"([^"\\\\]{1,220})"`));
    return m ? m[1] : '';
  };
  return {
    source: pickStr('chat_completion_source'),
    reverse_proxy: pickStr('reverse_proxy'),
    custom_url: pickStr('custom_url'),
    estPromptTokens: Math.max(1, Math.round(body.length * 0.3)),
  };
}

function detectApiRequestMeta(rawUrl, init) {
  const url = String(rawUrl || '');
  const method = String(init?.method || 'GET').toUpperCase();
  if (method !== 'POST') return null;

  const lower = url.toLowerCase();
  if (/\/(models|status|settings|characters|chats|extensions|taverndeck|files|assets|token-count|tokenizer)(\b|\/|\?)/.test(lower)) {
    return null;
  }

  const isMainChat = /\/api\/backends\/(?:chat-completions|text-completions|kobold|novel|openai)\/generate\b/.test(lower)
    || /\/api\/openrouter\/(?:chat|completions)/.test(lower);
  const isCustomLlm = /\/chat\/completions\b/.test(lower)
    || /\/v1\/messages\b/.test(lower)
    || /\/completions\b/.test(lower)
    || /:?(?:stream)?generatecontent\b/.test(lower);

  if (!isMainChat && !isCustomLlm) return null;
  return {
    label: isMainChat ? '主对话请求' : 'AI 接口请求',
    isMainChat,
    expectStream: detectRequestStreamFlag(init),
    urlDisplay: sanitizeUrlForDisplay(url),
  };
}

function getHttpStatusHint(status) {
  const code = Number(status) || 0;
  if (code === 400) return '请求参数可能异常（如模型名、上下文或格式不支持）';
  if (code === 401) return '密钥无效或未鉴权，检查 API Key 是否正确';
  if (code === 403) return '渠道拒绝访问，可能是权限/地区/风控限制';
  if (code === 404) return '接口路径或模型不存在，检查渠道地址与模型名';
  if (code === 408) return '渠道响应超时，建议先停止再重试';
  if (code === 413) return '发送内容过长，超出渠道请求体上限';
  if (code === 429) return '触发限流或配额耗尽（429），可以先停下来等等';
  if (code === 500) return '渠道服务端内部报错（500）';
  if (code === 502) return '网关异常（502），上游渠道可能挂了';
  if (code === 503) return '服务暂时不可用或过载（503）';
  if (code === 504) return '网关超时（504），上游没及时回包';
  if (code >= 500) return `渠道服务器报错 (${code})`;
  if (code >= 400) return `请求被渠道拒绝 (${code})`;
  return '请求返回异常状态';
}

function parseRetryAfterSec(res) {
  const raw = String(res?.headers?.get?.('retry-after') || '').trim();
  if (!raw) return 0;
  const asNum = Number(raw);
  if (!Number.isNaN(asNum) && asNum > 0) {
    return Math.max(1, Math.min(60, Math.ceil(asNum)));
  }
  const ts = Date.parse(raw);
  if (!Number.isNaN(ts)) {
    const sec = Math.ceil((ts - Date.now()) / 1000);
    if (sec > 0) return Math.max(1, Math.min(60, sec));
  }
  return 0;
}

function extractErrorCodeFromObject(parsed) {
  if (!parsed || typeof parsed !== 'object') return 0;
  const candidates = [
    parsed?.error?.code,
    parsed?.error?.status,
    parsed?.error?.statusCode,
    parsed?.code,
    parsed?.status,
    parsed?.statusCode,
    parsed?.status_code,
  ];
  for (let i = 0; i < candidates.length; i++) {
    const val = candidates[i];
    if (typeof val === 'number' && val >= 400 && val < 600) return Math.round(val);
    if (typeof val === 'string') {
      const m = val.trim().match(/^(\d{3})$/);
      if (m) {
        const n = Number(m[1]);
        if (n >= 400 && n < 600) return n;
      }
      if (/RESOURCE_EXHAUSTED|TOO_MANY_REQUESTS|RATE_LIMIT/i.test(val)) return 429;
    }
  }
  return 0;
}

function detectPlainTextErrorSignal(rawText, forceError = false) {
  const clean = String(rawText || '').replace(/\s+/g, ' ').trim();
  if (!clean) return null;
  if (forceError) {
    const codeMatch = clean.match(/\b(400|401|403|404|408|413|429|500|502|503|504)\b/);
    return {
      error: redactSecrets(clean).slice(0, 260),
      errorCode: codeMatch ? Number(codeMatch[1]) : (/rate.?limit|too many requests|quota|限流|限频|配额/i.test(clean) ? 429 : 0),
    };
  }
  if (/^(?:error|http\s*(?:4\d\d|5\d\d)|429\b|too many requests|rate.?limit(?:ed|\s+exceeded)?|quota\s+exceeded|resource_exhausted)/i.test(clean)
    || /<title>\s*(?:429|500|502|503|504)\b/i.test(clean)) {
    const codeMatch = clean.match(/\b(400|401|403|404|408|413|429|500|502|503|504)\b/);
    return {
      error: redactSecrets(clean).slice(0, 260),
      errorCode: codeMatch ? Number(codeMatch[1]) : (/rate.?limit|too many requests|quota|resource_exhausted/i.test(clean) ? 429 : 0),
    };
  }
  return null;
}

function extractErrorMessageFromBody(rawText) {
  const txt = String(rawText || '').trim();
  if (!txt) return '';
  try {
    const parsed = JSON.parse(txt);
    const msg = parsed?.error?.message
      || (typeof parsed?.error === 'string' ? parsed.error : '')
      || parsed?.message
      || parsed?.msg
      || parsed?.detail
      || '';
    if (msg) return redactSecrets(String(msg)).slice(0, 320);
  } catch (e) {}
  return redactSecrets(txt.replace(/\s+/g, ' ')).slice(0, 260);
}

function appendRawPreview(rec, chunkText) {
  if (!chunkText) return;
  if (rec.rawPreview.length >= MAX_RAW_PREVIEW) return;
  const remain = MAX_RAW_PREVIEW - rec.rawPreview.length;
  rec.rawPreview += String(chunkText).slice(0, remain);
}

function extractPayloadSignals(parsed) {
  const out = { error: '', errorCode: 0, textLen: 0, reasoningLen: 0, hasToolCall: false, finishReason: '' };
  if (!parsed || typeof parsed !== 'object') return out;

  const errCode = extractErrorCodeFromObject(parsed);
  if (errCode) out.errorCode = errCode;

  let errMsg = parsed?.error?.message
    || (typeof parsed?.error === 'string' ? parsed.error : '')
    || (parsed?.type === 'error' ? (parsed?.error?.message || parsed?.message || parsed?.msg || '流式接口返回错误事件') : '')
    || ((errCode >= 400 || (parsed?.error && typeof parsed.error === 'object')) ? (parsed?.message || parsed?.msg || parsed?.detail || `接口返回错误码 ${errCode || ''}`.trim()) : '');
  if (!errMsg && errCode >= 400) errMsg = `接口返回错误码 ${errCode}`;
  if (errMsg) out.error = redactSecrets(String(errMsg)).slice(0, 260);

  const choice = Array.isArray(parsed.choices) ? parsed.choices[0] : null;
  if (choice) {
    const c = choice.delta?.content ?? choice.message?.content;
    if (typeof c === 'string') out.textLen += c.length;
    else if (Array.isArray(c)) {
      c.forEach((p) => { out.textLen += typeof p === 'string' ? p.length : (typeof p?.text === 'string' ? p.text.length : 0); });
    } else if (typeof choice.text === 'string') {
      out.textLen += choice.text.length;
    }
    const r = choice.delta?.reasoning_content ?? choice.delta?.reasoning ?? choice.message?.reasoning_content ?? choice.message?.reasoning;
    if (typeof r === 'string') out.reasoningLen += r.length;
    if ((Array.isArray(choice.delta?.tool_calls) && choice.delta.tool_calls.length > 0)
      || (Array.isArray(choice.message?.tool_calls) && choice.message.tool_calls.length > 0)
      || choice.delta?.function_call || choice.message?.function_call) {
      out.hasToolCall = true;
    }
    if (choice.finish_reason) out.finishReason = String(choice.finish_reason);
  }

  if (parsed.delta && typeof parsed.delta === 'object') {
    if (typeof parsed.delta.text === 'string') out.textLen += parsed.delta.text.length;
    if (typeof parsed.delta.thinking === 'string') out.reasoningLen += parsed.delta.thinking.length;
    if (parsed.delta.stop_reason) out.finishReason = String(parsed.delta.stop_reason);
  }
  if (typeof parsed.stop_reason === 'string' && parsed.stop_reason) {
    out.finishReason = parsed.stop_reason;
  }

  const cand = Array.isArray(parsed.candidates) ? parsed.candidates[0] : null;
  if (cand) {
    const parts = Array.isArray(cand.content?.parts) ? cand.content.parts : [];
    parts.forEach((p) => {
      if (typeof p?.text === 'string') {
        if (p.thought) out.reasoningLen += p.text.length;
        else out.textLen += p.text.length;
      }
      if (p?.functionCall) out.hasToolCall = true;
    });
    if (cand.finishReason) out.finishReason = String(cand.finishReason);
  }
  if (parsed.promptFeedback?.blockReason && !out.finishReason) {
    out.finishReason = String(parsed.promptFeedback.blockReason);
  }
  return out;
}

function classifyFinishReason(reason) {
  const r = String(reason || '').trim().toLowerCase();
  if (!r || r === 'stop' || r === 'end_turn' || r === 'tool_calls' || r === 'function_call') return '';
  if (/content_filter|safety|prohibited|recitation|blocklist|spii|refusal|other_block/.test(r)) return 'filter';
  if (r === 'length' || r === 'max_tokens') return 'length';
  return '';
}

function formatNowTime(ts = Date.now()) {
  const d = new Date(ts);
  const pad = (n) => (n < 10 ? `0${n}` : String(n));
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

export function syncOrbStatusRing() {
  const orbEl = uiCtx.getOrbEl?.();
  if (!orbEl) return;
  orbEl.classList.remove('is-api-waiting', 'is-api-thinking', 'is-api-streaming', 'is-api-warn', 'is-api-error', 'has-api-badge');
  if (pendingBadgeBubble) orbEl.classList.add('has-api-badge');
  if (!isMonitorEnabled() || state.store?.settings?.enableApiMonitorRing === false) return;

  if (currentBubble?.level === 'error' && bubbleEl?.classList.contains('is-open')) {
    orbEl.classList.add('is-api-error');
    return;
  }
  if (activeRequests.size === 0) return;

  let hasErr = false;
  let hasWarn = false;
  let hasThinking = false;
  let hasStream = false;
  activeRequests.forEach((rec) => {
    if (rec.errorAlerted) hasErr = true;
    else if (rec.slowWarned || rec.stallWarned) hasWarn = true;
    else if (rec.reasoningLen > 0 && rec.textLen === 0) hasThinking = true;
    else if (rec.firstByteAt) hasStream = true;
  });

  if (hasErr) orbEl.classList.add('is-api-error');
  else if (hasWarn) orbEl.classList.add('is-api-warn');
  else if (hasThinking) orbEl.classList.add('is-api-thinking');
  else if (hasStream) orbEl.classList.add('is-api-streaming');
  else orbEl.classList.add('is-api-waiting');
}

function clearBubbleAutoHide() {
  if (bubbleAutoHideTimer) {
    clearTimeout(bubbleAutoHideTimer);
    bubbleAutoHideTimer = null;
  }
}

function ensureBubbleEl() {
  const rootEl = uiCtx.getRootEl?.();
  if (!rootEl) return null;
  if (bubbleEl && rootEl.contains(bubbleEl)) return bubbleEl;
  bubbleEl = document.createElement('div');
  bubbleEl.className = 'td-orb-bubble';
  bubbleEl.setAttribute('role', 'status');
  bubbleEl.setAttribute('aria-live', 'polite');
  rootEl.appendChild(bubbleEl);
  return bubbleEl;
}

export function isApiMonitorBubbleOpen() {
  return !!(currentBubble && bubbleEl && bubbleEl.classList.contains('is-open'));
}

export function hideOrbBubble() {
  clearBubbleAutoHide();
  currentBubble = null;
  if (bubbleEl) {
    bubbleEl.classList.remove('is-open', 'is-error', 'is-warn', 'is-info', 'is-ok');
    bubbleEl.innerHTML = '';
  }
  syncOrbStatusRing();
  try { notifyCompanionEvent('apiAlertClosed'); } catch (e) {}
  scheduleOrbIdle();
}

export function positionOrbBubble() {
  if (!bubbleEl || !currentBubble || !bubbleEl.classList.contains('is-open')) return;
  const orbEl = uiCtx.getOrbEl?.();
  const showOrb = state.store?.settings?.showOrb !== false;
  const vp = getViewportRect();
  const margin = 10;
  const gap = 12;

  if (!orbEl || !showOrb) {
    bubbleEl.setAttribute('data-side', 'none');
    bubbleEl.style.left = `${Math.round(vp.x + Math.max(margin, vp.w - bubbleEl.offsetWidth - margin))}px`;
    bubbleEl.style.top = `${Math.round(vp.y + 68)}px`;
    return;
  }

  const sz = getOrbSize();
  const orbPos = getOrbPosition();
  const orbCenterX = orbPos.x + sz / 2;
  const orbCenterY = orbPos.y + sz / 2;
  const bw = bubbleEl.offsetWidth || 248;
  const bh = bubbleEl.offsetHeight || 96;

  const leftSpace = orbPos.x - gap - margin;
  const rightSpace = vp.w - (orbPos.x + sz) - gap - margin;
  const topSpace = orbPos.y - gap - margin;
  const bottomSpace = vp.h - (orbPos.y + sz) - gap - margin;

  let side = 'left';
  let left = margin;
  let top = margin;

  if (Math.max(leftSpace, rightSpace) >= Math.min(bw, 210)) {
    side = leftSpace >= rightSpace ? 'left' : 'right';
    left = side === 'left'
      ? Math.max(margin, orbPos.x - bw - gap)
      : Math.min(vp.w - bw - margin, orbPos.x + sz + gap);
    top = Math.max(margin, Math.min(vp.h - bh - margin, Math.round(orbCenterY - bh / 2)));
    const tailY = Math.max(18, Math.min(bh - 18, Math.round(orbCenterY - top)));
    bubbleEl.style.setProperty('--td-bubble-tail-y', `${tailY}px`);
  } else {
    side = bottomSpace >= topSpace ? 'bottom' : 'top';
    top = side === 'bottom'
      ? Math.min(vp.h - bh - margin, orbPos.y + sz + gap)
      : Math.max(margin, orbPos.y - bh - gap);
    left = Math.max(margin, Math.min(vp.w - bw - margin, Math.round(orbCenterX - bw / 2)));
    const tailX = Math.max(20, Math.min(bw - 20, Math.round(orbCenterX - left)));
    bubbleEl.style.setProperty('--td-bubble-tail-x', `${tailX}px`);
  }

  bubbleEl.setAttribute('data-side', side);
  bubbleEl.style.left = `${Math.round(vp.x + left)}px`;
  bubbleEl.style.top = `${Math.round(vp.y + top)}px`;
}

function renderOrbBubble() {
  if (!currentBubble) return;
  const el = ensureBubbleEl();
  if (!el) return;

  const b = currentBubble;
  el.classList.remove('is-error', 'is-warn', 'is-info', 'is-ok');
  el.classList.add(`is-${b.level || 'info'}`);

  const canStop = !!b.canStop;
  const canSnooze = !!b.canSnooze;
  const canRetry = !!b.canRetry;
  const canContinue = !!b.canContinue;
  const canOpenApiConfig = !!b.canOpenApiConfig;
  const canOpenQuota = !!b.canOpenQuota;
  const canFixTags = !!b.canFixTags;
  const canCancelRetry = !!b.canCancelRetry;
  const canRetryNow = !!b.canRetryNow;
  const hasDetail = !!b.record || requestHistory.length > 0;

  el.innerHTML = `
    <div class='td-orb-bubble-head'>
      <span class='td-orb-bubble-dot'></span>
      <span class='td-orb-bubble-title' data-role='apimon-title'>${escapeHtml(b.title || 'API 提醒')}</span>
      <button type='button' class='td-orb-bubble-close' data-action='apimon-close' title='关闭气泡'>${ICONS.close}</button>
    </div>
    <div class='td-orb-bubble-msg' data-role='apimon-msg'>${escapeHtml(b.message || '')}</div>
    ${b.sub ? `<div class='td-orb-bubble-sub' data-role='apimon-sub' title='${escapeHtml(b.sub)}'>${escapeHtml(b.sub)}</div>` : ''}
    ${(canStop || canSnooze || canRetry || canContinue || canOpenApiConfig || canOpenQuota || canFixTags || canCancelRetry || canRetryNow || hasDetail) ? `
      <div class='td-orb-bubble-actions'>
        ${canCancelRetry ? `<button type='button' class='td-btn xs danger' data-action='apimon-cancel-retry'>取消重试</button>` : ''}
        ${canRetryNow ? `<button type='button' class='td-btn xs primary' data-action='apimon-retry-now'>立即重试</button>` : ''}
        ${canContinue ? `<button type='button' class='td-btn xs primary' data-action='apimon-continue'>继续生成</button>` : ''}
        ${canFixTags ? `<button type='button' class='td-btn xs primary' data-action='apimon-fix-tags'>修标签</button>` : ''}
        ${canOpenApiConfig ? `<button type='button' class='td-btn xs primary' data-action='apimon-open-api'>去 API 配置</button>` : ''}
        ${canOpenQuota ? `<button type='button' class='td-btn xs primary' data-action='apimon-open-quota'>查看额度</button>` : ''}
        ${canSnooze ? `<button type='button' class='td-btn xs' data-action='apimon-snooze'>再等60s</button>` : ''}
        ${canStop ? `<button type='button' class='td-btn xs ${b.level === 'error' ? 'danger' : 'warn'}' data-action='apimon-stop'>停止生成</button>` : ''}
        ${canRetry ? `<button type='button' class='td-btn xs primary' data-action='apimon-retry'>重试</button>` : ''}
        ${hasDetail ? `<button type='button' class='td-btn xs' data-action='apimon-detail'>详情</button>` : ''}
      </div>` : ''}`;

  el.classList.add('is-open');
  wakeOrb();
  syncOrbStatusRing();
  positionOrbBubble();
  requestAnimationFrame(positionOrbBubble);
}

function showOrbBubble(payload, autoHideMs = 0) {
  if (!isMonitorEnabled() && !payload?.forceShow) return;
  if (!payload?.skipDefer && payload?.level !== 'error' && !payload?.canCancelRetry && isFocusModeForBubble()) {
    pendingBadgeBubble = { payload, autoHideMs };
    syncOrbStatusRing();
    return;
  }
  clearBubbleAutoHide();
  uiCtx.hideCompanionBubble?.();
  try { notifyCompanionEvent('apiAlertShown', { level: payload.level || 'info' }); } catch (e) {}
  currentBubble = {
    reqId: payload.reqId || '',
    level: payload.level || 'info',
    title: payload.title || 'API 提醒',
    message: payload.message || '',
    sub: payload.sub || '',
    canStop: !!payload.canStop,
    canSnooze: !!payload.canSnooze,
    canRetry: !!payload.canRetry,
    canContinue: !!payload.canContinue,
    canOpenApiConfig: !!payload.canOpenApiConfig,
    canOpenQuota: !!payload.canOpenQuota,
    canFixTags: !!payload.canFixTags,
    canCancelRetry: !!payload.canCancelRetry,
    canRetryNow: !!payload.canRetryNow,
    record: payload.record || null,
  };
  if (payload.record) lastAlertRecord = payload.record;
  renderOrbBubble();

  if (autoHideMs > 0) {
    bubbleAutoHideTimer = setTimeout(() => {
      if (currentBubble && currentBubble.reqId === (payload.reqId || '') && currentBubble.title === (payload.title || '')) {
        hideOrbBubble();
      }
    }, autoHideMs);
  }
}

function updateActiveBubbleText(reqId, message, title = '') {
  if (!currentBubble || currentBubble.reqId !== reqId || !bubbleEl?.classList.contains('is-open')) return;
  currentBubble.message = message;
  if (title) currentBubble.title = title;
  const msgEl = bubbleEl.querySelector("[data-role='apimon-msg']");
  if (msgEl) msgEl.textContent = message;
  const titleEl = bubbleEl.querySelector("[data-role='apimon-title']");
  if (titleEl && title) titleEl.textContent = title;
  positionOrbBubble();
}

function snapshotRecord(rec) {
  const endTs = rec.endedAt || Date.now();
  return {
    id: rec.id,
    label: rec.label,
    isMainChat: !!rec.isMainChat,
    channelKey: rec.channelKey || '',
    channelLabel: rec.channelLabel || '',
    urlDisplay: rec.urlDisplay,
    status: rec.status || 0,
    errorCode: Number(rec.errorCode) || 0,
    isStream: !!rec.isStream,
    expectStream: rec.expectStream,
    startedAt: rec.startedAt,
    timeLabel: formatNowTime(rec.startedAt),
    elapsedSec: Math.max(0, Math.round((endTs - rec.startedAt) / 1000)),
    firstByteSec: rec.firstByteAt ? Math.max(0, Math.round((rec.firstByteAt - rec.startedAt) / 1000)) : null,
    idleSec: rec.lastChunkAt ? Math.max(0, Math.round((endTs - rec.lastChunkAt) / 1000)) : null,
    finishReason: rec.finishReason || '',
    textLen: rec.textLen || 0,
    reasoningLen: rec.reasoningLen || 0,
    outcome: rec.outcome || (rec.errorAlerted ? 'error' : (rec.aborted ? 'abort' : ((rec.slowWarned || rec.stallWarned || rec.contentWarned) ? 'warn' : 'ok'))),
    errorText: redactSecrets(rec.errorText || ''),
    rawPreview: redactSecrets(rec.rawPreview || ''),
    isMock: !!rec.isMock,
  };
}

function upsertHistoryRecord(rec) {
  if (!rec || rec.isMock) return;
  const snap = snapshotRecord(rec);
  const idx = requestHistory.findIndex((x) => x.id === snap.id);
  if (idx >= 0) requestHistory[idx] = snap;
  else {
    requestHistory.unshift(snap);
    if (requestHistory.length > MAX_HISTORY) requestHistory.length = MAX_HISTORY;
  }
}

function reportRequestError(rec, title, message, sub) {
  if (rec.aborted) return;
  rec.errorAlerted = true;
  rec.outcome = 'error';
  rec.errorText = sub || message;
  upsertHistoryRecord(rec);
  const codeDesc = rec.errorCode >= 400 && rec.status >= 200 && rec.status < 300
    ? `HTTP ${rec.status} (内容 ${rec.errorCode})`
    : `HTTP ${rec.status || 0}`;
  logWarn(`API 监控异常 [${rec.label}] ${codeDesc}: ${redactSecrets(sub || message)}`);
  const retryKind = classifyRetryKind(rec, `${message} ${sub || ''}`);
  const retryReason = formatAutoRetryReason(rec, retryKind);
  if (scheduleAutoRetry(rec, retryReason, retryKind)) {
    if (activeRequests.has(rec.id)) {
      rec.stoppedForRetry = true;
      stopMainChatForTimeoutRetry();
      finishRequest(rec, false);
    }
    return;
  }
  const effCode = rec.errorCode >= 400 ? rec.errorCode : (rec.status || 0);
  const canOpenApiConfig = effCode === 401 || effCode === 403 || effCode === 404;
  const consecFails = rec.channelKey ? countConsecutiveFailures(requestHistory, rec.channelKey) : 0;
  let finalSub = redactSecrets(sub || '');
  if (consecFails >= 3) {
    finalSub = `${finalSub ? `${finalSub} · ` : ''}该渠道已连续失败 ${consecFails} 次，建议稍等或切换备用渠道`;
  }
  maybeSetBackgroundTitle('报错');
  try { notifyCompanionEvent('apiError', { status: effCode, label: rec.label }); } catch (e) {}
  showOrbBubble({
    reqId: rec.id,
    level: 'error',
    title,
    message,
    sub: finalSub,
    canStop: activeRequests.has(rec.id),
    canRetry: !!rec.isMainChat && !activeRequests.has(rec.id),
    canOpenApiConfig,
    record: snapshotRecord(rec),
  }, 0);
}

function reportRequestWarning(rec, title, message, sub, autoHideMs = 0) {
  if (rec.aborted || rec.errorAlerted) return;
  rec.contentWarned = true;
  if (!rec.outcome || rec.outcome === 'ok') rec.outcome = 'warn';
  if (!rec.errorText) rec.errorText = sub || message;
  upsertHistoryRecord(rec);
  showOrbBubble({
    reqId: rec.id,
    level: 'warn',
    title,
    message,
    sub: redactSecrets(sub || ''),
    canStop: activeRequests.has(rec.id),
    canRetry: !!rec.isMainChat && !activeRequests.has(rec.id),
    record: snapshotRecord(rec),
  }, autoHideMs);
}

function stopWatchdogIfIdle() {
  if (activeRequests.size === 0 && watchdogTimer) {
    clearInterval(watchdogTimer);
    watchdogTimer = null;
  }
}

function runWatchdogTick() {
  if (!isMonitorEnabled() || activeRequests.size === 0) {
    stopWatchdogIfIdle();
    syncOrbStatusRing();
    return;
  }
  const { slowSec, stallSec } = getThresholds();
  const now = Date.now();

  activeRequests.forEach((rec) => {
    if (rec.aborted || rec.errorAlerted) return;
    if (rec.snoozeUntil && now < rec.snoozeUntil) return;
    const elapsedSec = Math.floor((now - rec.startedAt) / 1000);
    const effectiveSlowSec = rec.expectStream === false ? slowSec * 2 : slowSec;

    if (!rec.firstByteAt) {
      if (elapsedSec >= effectiveSlowSec) {
        const retryCfg = getAutoRetryConfig();
        if (rec.isMainChat && !rec.isMock && retryCfg.enabled && retryCfg.onTimeout && autoRetryCount < retryCfg.maxRetries && Date.now() - lastManualStopAt >= 3000) {
          rec.slowWarned = true;
          rec.outcome = 'warn';
          rec.errorText = `首响超时 (${elapsedSec}s)，已触发自动重试`;
          rec.stoppedForRetry = true;
          stopMainChatForTimeoutRetry();
          finishRequest(rec, false);
          scheduleAutoRetry(rec, `首响超时 (${elapsedSec}s)`, 'timeout');
          return;
        }
        const modeTip = rec.expectStream === false ? '（非流式，阈值已放宽2倍）' : '';
        const msg = `等了 ${elapsedSec}s 还没回音${modeTip}，渠道可能卡住了，要及时止损吗？`;
        if (!rec.slowWarned) {
          rec.slowWarned = true;
          rec.outcome = 'warn';
          upsertHistoryRecord(rec);
          showOrbBubble({
            reqId: rec.id,
            level: 'warn',
            title: `${rec.label} · 响应偏慢`,
            message: msg,
            sub: rec.urlDisplay,
            canStop: true,
            canSnooze: true,
            record: snapshotRecord(rec),
          }, 0);
        } else {
          updateActiveBubbleText(rec.id, msg);
        }
      }
      return;
    }

    if (rec.isStream && rec.lastChunkAt) {
      const idleSec = Math.floor((now - rec.lastChunkAt) / 1000);
      if (idleSec >= stallSec) {
        const retryCfg = getAutoRetryConfig();
        if (rec.isMainChat && !rec.isMock && retryCfg.enabled && retryCfg.onTimeout && autoRetryCount < retryCfg.maxRetries && Date.now() - lastManualStopAt >= 3000) {
          rec.stallWarned = true;
          rec.outcome = 'warn';
          rec.errorText = `流式停滞 (${idleSec}s)，已触发自动重试`;
          rec.stoppedForRetry = true;
          stopMainChatForTimeoutRetry();
          finishRequest(rec, false);
          scheduleAutoRetry(rec, `流式停滞 (${idleSec}s)`, 'timeout');
          return;
        }
        const metricsSub = formatLiveMetricsText(rec, now);
        const msg = (rec.reasoningLen > 0 && rec.textLen === 0)
          ? `思考中已停滞 ${idleSec}s 没新内容了，要不要先停下来重试？`
          : `已经停在原地 ${idleSec}s 没新字了，要不要先停下来重试？`;
        if (!rec.stallWarned) {
          rec.stallWarned = true;
          rec.outcome = 'warn';
          upsertHistoryRecord(rec);
          showOrbBubble({
            reqId: rec.id,
            level: 'warn',
            title: `${rec.label} · 流式停滞`,
            message: msg,
            sub: `${metricsSub} · ${rec.urlDisplay}`,
            canStop: true,
            canSnooze: true,
            record: snapshotRecord(rec),
          }, 0);
        } else {
          updateActiveBubbleText(rec.id, msg);
          const subEl = bubbleEl?.querySelector("[data-role='apimon-sub']");
          if (subEl && currentBubble?.reqId === rec.id) subEl.textContent = `${metricsSub} · ${rec.urlDisplay}`;
        }
      }
    }
  });
  syncOrbStatusRing();
}

function startWatchdog() {
  if (watchdogTimer) return;
  watchdogTimer = setInterval(runWatchdogTick, WATCHDOG_INTERVAL_MS);
}

function checkCompletionSignals(rec) {
  if (rec.aborted || rec.errorAlerted) return;
  const kind = classifyFinishReason(rec.finishReason);
  if (kind === 'filter') {
    reportRequestWarning(
      rec,
      `${rec.label} · 风控拦截`,
      `渠道返回 finish_reason=${rec.finishReason}，内容可能被审核过滤。`,
      rec.urlDisplay,
      9000,
    );
    return;
  }
  if (kind === 'length') {
    rec.contentWarned = true;
    if (!rec.outcome || rec.outcome === 'ok') rec.outcome = 'warn';
    if (!rec.errorText) rec.errorText = `finish_reason=${rec.finishReason}`;
    upsertHistoryRecord(rec);
    showOrbBubble({
      reqId: rec.id,
      level: 'warn',
      title: `${rec.label} · 回复截断`,
      message: `回复达到最大 Token 上限（${rec.finishReason}）被截断了。`,
      sub: `已输出约 ${rec.textLen} 字 · ${rec.urlDisplay}`,
      canContinue: !!rec.isMainChat,
      canRetry: !!rec.isMainChat,
      record: snapshotRecord(rec),
    }, 10000);
    return;
  }
  if (rec.status >= 200 && rec.status < 300 && !rec.hasToolCall && rec.textLen === 0 && rec.reasoningLen === 0) {
    rec.contentWarned = true;
    if (!rec.outcome || rec.outcome === 'ok') rec.outcome = 'warn';
    upsertHistoryRecord(rec);
    if (scheduleAutoRetry(rec, '接口返回空回复 (假200)', 'empty')) {
      return;
    }
    reportRequestWarning(
      rec,
      `${rec.label} · 空回复 (假200)`,
      '接口返回了 200 成功，但没有收到任何正文内容，可能是上游异常或空回。',
      rec.urlDisplay,
      9000,
    );
  }
}

function finishRequest(rec, wasAbort = false) {
  if (!rec || rec.finished) return;
  rec.finished = true;
  rec.endedAt = Date.now();
  if (wasAbort) {
    rec.aborted = true;
    rec.outcome = 'abort';
  }
  activeRequests.delete(rec.id);
  stopWatchdogIfIdle();

  if (!wasAbort && !rec.stoppedForRetry) checkCompletionSignals(rec);
  if (rec.isMainChat && !wasAbort && !rec.stoppedForRetry && !rec.errorAlerted && !rec.contentWarned && !rec.slowWarned && !rec.stallWarned && rec.status >= 200 && rec.status < 300) {
    cancelAutoRetry(true);
  }
  if (!rec.outcome) {
    rec.outcome = rec.errorAlerted ? 'error' : ((rec.slowWarned || rec.stallWarned || rec.contentWarned) ? 'warn' : 'ok');
  }
  if (!rec.isPluginManaged && !rec.usageRecorded && rec.channelKey) {
    rec.usageRecorded = true;
    const compTok = Math.round(((rec.textLen || 0) + (rec.reasoningLen || 0)) * 0.75);
    recordChannelUsage({
      channelKey: rec.channelKey,
      label: rec.channelLabel,
      originKind: rec.isMainChat ? 'host' : 'ext',
      status: wasAbort ? 'abort' : (rec.errorAlerted ? 'error' : 'ok'),
      totalTokens: (rec.estPromptTokens || 0) + compTok,
      ts: rec.startedAt,
    });
  }
  upsertHistoryRecord(rec);

  if (currentBubble && currentBubble.reqId === rec.id) {
    if (currentBubble.canCancelRetry) {
      // 保留自动重试倒计时气泡，不被 finishRequest 覆盖
    } else if (rec.errorAlerted || rec.contentWarned) {
      currentBubble.canStop = false;
      currentBubble.canSnooze = false;
      currentBubble.canRetry = !!rec.isMainChat;
      currentBubble.record = snapshotRecord(rec);
      renderOrbBubble();
    } else if (!wasAbort) {
      hideOrbBubble();
    }
  }
  syncOrbStatusRing();
}

function sniffStreamResponse(rec, clonedRes) {
  if (!clonedRes?.body || typeof clonedRes.body.getReader !== 'function') return;
  const reader = clonedRes.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  let lastSseEvent = '';
  let nonSseRaw = '';

  const checkLine = (rawLine) => {
    const line = String(rawLine || '').trim();
    if (!line) {
      lastSseEvent = '';
      return;
    }
    if (line.startsWith('event:')) {
      lastSseEvent = line.slice(6).trim().toLowerCase();
      return;
    }
    if (line.startsWith(':') || line.startsWith('id:') || line.startsWith('retry:')) return;
    if (!line.startsWith('data:')) {
      if (nonSseRaw.length < MAX_RAW_PREVIEW) {
        nonSseRaw += (nonSseRaw ? '\n' : '') + line.slice(0, MAX_RAW_PREVIEW - nonSseRaw.length);
      }
      return;
    }
    const dataStr = line.slice(5).trim();
    if (!dataStr || dataStr === '[DONE]') return;
    try {
      const parsed = JSON.parse(dataStr);
      const sig = extractPayloadSignals(parsed);
      rec.parsedChunkCount++;
      rec.textLen += sig.textLen;
      rec.reasoningLen += sig.reasoningLen;
      if (sig.hasToolCall) rec.hasToolCall = true;
      if (sig.finishReason) rec.finishReason = sig.finishReason;
      if (sig.errorCode && !rec.errorCode) rec.errorCode = sig.errorCode;
      if ((sig.error || lastSseEvent === 'error') && !rec.errorAlerted) {
        const msg = sig.error || redactSecrets(parsed?.message || parsed?.msg || parsed?.detail || dataStr).slice(0, 260);
        reportRequestError(
          rec,
          sig.errorCode === 429 ? `${rec.label} · 假200限流 (429)` : `${rec.label} · 流式报错`,
          sig.errorCode === 429 ? getHttpStatusHint(429) : '收到渠道报错，可以马上停下止损了。',
          msg,
        );
      }
    } catch (e) {
      const txtSig = detectPlainTextErrorSignal(dataStr, lastSseEvent === 'error');
      if (txtSig && !rec.errorAlerted) {
        if (txtSig.errorCode && !rec.errorCode) rec.errorCode = txtSig.errorCode;
        reportRequestError(
          rec,
          txtSig.errorCode === 429 ? `${rec.label} · 假200限流 (429)` : `${rec.label} · 流式报错`,
          txtSig.errorCode === 429 ? getHttpStatusHint(429) : '收到渠道报错，可以马上停下止损了。',
          txtSig.error,
        );
      }
    }
  };

  const pump = () => {
    reader.read().then(({ value, done }) => {
      if (done) {
        const tail = decoder.decode();
        if (tail) {
          appendRawPreview(rec, tail);
          buffer += tail;
        }
        if (buffer.trim()) checkLine(buffer);
        if (rec.parsedChunkCount === 0 && !rec.errorAlerted && nonSseRaw.trim()) {
          const trimmedNonSse = nonSseRaw.trim();
          let handled = false;
          if (trimmedNonSse.startsWith('{')) {
            try {
              const parsed = JSON.parse(trimmedNonSse);
              const sig = extractPayloadSignals(parsed);
              rec.parsedChunkCount++;
              rec.textLen += sig.textLen;
              rec.reasoningLen += sig.reasoningLen;
              if (sig.hasToolCall) rec.hasToolCall = true;
              if (sig.finishReason) rec.finishReason = sig.finishReason;
              if (sig.errorCode && !rec.errorCode) rec.errorCode = sig.errorCode;
              if (sig.error) {
                handled = true;
                reportRequestError(
                  rec,
                  sig.errorCode === 429 ? `${rec.label} · 假200限流 (429)` : `${rec.label} · 接口报错`,
                  sig.errorCode === 429 ? getHttpStatusHint(429) : '渠道在 SSE 响应里返回了错误 JSON。',
                  sig.error,
                );
              }
            } catch (e) {}
          }
          if (!handled && !rec.errorAlerted) {
            const txtSig = detectPlainTextErrorSignal(trimmedNonSse, false);
            if (txtSig) {
              if (txtSig.errorCode && !rec.errorCode) rec.errorCode = txtSig.errorCode;
              reportRequestError(
                rec,
                txtSig.errorCode === 429 ? `${rec.label} · 假200限流 (429)` : `${rec.label} · 接口报错`,
                txtSig.errorCode === 429 ? getHttpStatusHint(429) : '渠道返回了异常文本内容。',
                txtSig.error,
              );
            }
          }
        }
        finishRequest(rec, false);
        return;
      }
      const now = Date.now();
      if (!rec.firstByteAt) {
        rec.firstByteAt = now;
        syncOrbStatusRing();
      }
      rec.lastChunkAt = now;
      rec.chunkCount++;
      if ((rec.stallWarned || rec.slowWarned) && !rec.errorAlerted && currentBubble?.reqId === rec.id) {
        rec.stallWarned = false;
        rec.slowWarned = false;
        hideOrbBubble();
      }
      const text = decoder.decode(value, { stream: true });
      appendRawPreview(rec, text);
      buffer += text;
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() || '';
      lines.forEach(checkLine);
      if (rec.finished) {
        try { reader.cancel(); } catch (e) {}
        return;
      }
      pump();
    }).catch((err) => {
      const isAbort = rec.aborted || rec.stoppedForRetry || err?.name === 'AbortError';
      if (!isAbort && !rec.errorAlerted) {
        reportRequestError(
          rec,
          `${rec.label} · 流式中断`,
          '输出中途断开了，渠道可能波动或超时。',
          redactSecrets(err?.message || String(err)),
        );
      }
      finishRequest(rec, isAbort && !rec.stoppedForRetry);
    });
  };
  pump();
}

function handleInterceptedResponse(rec, res) {
  rec.status = res?.status || 0;
  rec.retryAfterSec = parseRetryAfterSec(res);
  if (!res.ok) {
    let clone = null;
    try { clone = res.clone(); } catch (e) {}
    if (clone) {
      rec.parsingBody = true;
      clone.text().then((rawText) => {
        rec.parsingBody = false;
        appendRawPreview(rec, rawText);
        const detail = extractErrorMessageFromBody(rawText) || `HTTP ${rec.status}`;
        rec.errorAlerted = true;
        rec.errorText = detail;
        rec.outcome = 'error';
        finishRequest(rec, false);
        reportRequestError(
          rec,
          `${rec.label} · 异常 (${rec.status})`,
          getHttpStatusHint(rec.status),
          detail,
        );
      }).catch(() => {
        rec.parsingBody = false;
        rec.errorAlerted = true;
        rec.outcome = 'error';
        finishRequest(rec, false);
        reportRequestError(rec, `${rec.label} · 异常 (${rec.status})`, getHttpStatusHint(rec.status), `HTTP ${rec.status}`);
      });
    } else {
      rec.errorAlerted = true;
      rec.outcome = 'error';
      finishRequest(rec, false);
      reportRequestError(rec, `${rec.label} · 异常 (${rec.status})`, getHttpStatusHint(rec.status), `HTTP ${rec.status}`);
    }
    return;
  }

  const contentType = String(res.headers?.get?.('content-type') || '').toLowerCase();
  const isSse = contentType.includes('text/event-stream') || contentType.includes('ndjson');
  rec.isStream = isSse;

  if (isSse) {
    let clone = null;
    try { clone = res.clone(); } catch (e) {}
    if (clone) {
      sniffStreamResponse(rec, clone);
    } else {
      rec.firstByteAt = Date.now();
      rec.lastChunkAt = Date.now();
      finishRequest(rec, false);
    }
    return;
  }

  let clone = null;
  try { clone = res.clone(); } catch (e) {}
  if (clone) {
    rec.parsingBody = true;
    clone.text().then((rawText) => {
      rec.parsingBody = false;
      rec.firstByteAt = Date.now();
      rec.lastChunkAt = Date.now();
      appendRawPreview(rec, rawText);
      const trimmed = String(rawText || '').trim();
      if (/^\s*data:/m.test(trimmed)) {
        const lines = trimmed.split(/\r?\n/);
        let lastEvt = '';
        for (let i = 0; i < lines.length; i++) {
          const ln = lines[i].trim();
          if (!ln) { lastEvt = ''; continue; }
          if (ln.startsWith('event:')) { lastEvt = ln.slice(6).trim().toLowerCase(); continue; }
          if (!ln.startsWith('data:')) continue;
          const ds = ln.slice(5).trim();
          if (!ds || ds === '[DONE]') continue;
          try {
            const p = JSON.parse(ds);
            const sig = extractPayloadSignals(p);
            rec.parsedChunkCount++;
            rec.textLen += sig.textLen;
            rec.reasoningLen += sig.reasoningLen;
            if (sig.hasToolCall) rec.hasToolCall = true;
            if (sig.finishReason) rec.finishReason = sig.finishReason;
            if (sig.errorCode && !rec.errorCode) rec.errorCode = sig.errorCode;
            if (sig.error || lastEvt === 'error') {
              const msg = sig.error || redactSecrets(p?.message || p?.msg || p?.detail || ds).slice(0, 260);
              rec.errorAlerted = true;
              rec.errorText = msg;
              rec.outcome = 'error';
              finishRequest(rec, false);
              reportRequestError(
                rec,
                sig.errorCode === 429 ? `${rec.label} · 假200限流 (429)` : `${rec.label} · 接口报错`,
                sig.errorCode === 429 ? getHttpStatusHint(429) : '渠道在返回正文里塞了错误信息。',
                msg,
              );
              return;
            }
          } catch (e) {
            const txtSig = detectPlainTextErrorSignal(ds, lastEvt === 'error');
            if (txtSig) {
              if (txtSig.errorCode && !rec.errorCode) rec.errorCode = txtSig.errorCode;
              rec.errorAlerted = true;
              rec.errorText = txtSig.error;
              rec.outcome = 'error';
              finishRequest(rec, false);
              reportRequestError(
                rec,
                txtSig.errorCode === 429 ? `${rec.label} · 假200限流 (429)` : `${rec.label} · 接口报错`,
                txtSig.errorCode === 429 ? getHttpStatusHint(429) : '渠道在返回正文里塞了错误信息。',
                txtSig.error,
              );
              return;
            }
          }
        }
      } else if (trimmed.startsWith('{')) {
        try {
          const parsed = JSON.parse(trimmed);
          const sig = extractPayloadSignals(parsed);
          rec.parsedChunkCount++;
          rec.textLen += sig.textLen;
          rec.reasoningLen += sig.reasoningLen;
          if (sig.hasToolCall) rec.hasToolCall = true;
          if (sig.finishReason) rec.finishReason = sig.finishReason;
          if (sig.errorCode && !rec.errorCode) rec.errorCode = sig.errorCode;
          if (sig.error) {
            rec.errorAlerted = true;
            rec.errorText = sig.error;
            rec.outcome = 'error';
            finishRequest(rec, false);
            reportRequestError(
              rec,
              sig.errorCode === 429 ? `${rec.label} · 假200限流 (429)` : `${rec.label} · 接口报错`,
              sig.errorCode === 429 ? getHttpStatusHint(429) : '渠道返回了错误 JSON，可以不用继续等了。',
              sig.error,
            );
            return;
          }
        } catch (e) {}
      } else {
        const txtSig = detectPlainTextErrorSignal(trimmed, false);
        if (txtSig) {
          if (txtSig.errorCode && !rec.errorCode) rec.errorCode = txtSig.errorCode;
          rec.errorAlerted = true;
          rec.errorText = txtSig.error;
          rec.outcome = 'error';
          finishRequest(rec, false);
          reportRequestError(
            rec,
            txtSig.errorCode === 429 ? `${rec.label} · 假200限流 (429)` : `${rec.label} · 接口报错`,
            txtSig.errorCode === 429 ? getHttpStatusHint(429) : '渠道返回了异常文本内容。',
            txtSig.error,
          );
          return;
        }
      }
      finishRequest(rec, false);
    }).catch(() => {
      rec.parsingBody = false;
      finishRequest(rec, false);
    });
  } else {
    finishRequest(rec, false);
  }
}

function stopAllActiveGenerations() {
  lastManualStopAt = Date.now();
  cancelAutoRetry(true);
  let stopped = false;
  try {
    const st = getST();
    if (typeof st?.stopGeneration === 'function') {
      st.stopGeneration();
      stopped = true;
    }
  } catch (e) {}
  try {
    const stopBtn = document.getElementById('mes_stop');
    if (stopBtn && stopBtn.offsetParent !== null) {
      stopBtn.click();
      stopped = true;
    }
  } catch (e) {}

  [state.aiEditJobs, state.personaAiJobs, state.regexAiJobs].forEach((jobsMap) => {
    if (!(jobsMap instanceof Map)) return;
    jobsMap.forEach((job) => {
      if (job?.aiCtx?.loading) {
        job.cancelled = true;
        job.aiCtx.loading = false;
        try { job.aiCtx._abortController?.abort(); } catch (e) {}
        stopped = true;
      }
    });
  });
  if (state.aliasAiJob?.loading) {
    state.aliasAiJob.cancelled = true;
    state.aliasAiJob.loading = false;
    try { state.aliasAiJob.abortController?.abort(); } catch (e) {}
    stopped = true;
  }

  activeRequests.forEach((rec) => {
    rec.aborted = true;
    finishRequest(rec, true);
  });

  showOrbBubble({
    reqId: '',
    level: 'ok',
    title: '已发送停止指令',
    message: stopped ? '已帮你叫停当前请求，避免继续干等。' : '当前没有进行中的请求啦。',
    canStop: false,
    forceShow: true,
  }, 2600);
}

function retryMainChatRequest() {
  hideOrbBubble();
  try {
    const st = getST();
    const chat = Array.isArray(st?.chat) ? st.chat : [];
    const lastMsg = chat.length > 0 ? chat[chat.length - 1] : null;
    const genType = lastMainGenType;
    if (typeof st?.generate === 'function') {
      if (genType === 'continue') {
        st.generate('continue');
        return;
      }
      if (genType === 'swipe') {
        st.generate('swipe');
        return;
      }
      if (genType === 'normal' || lastMsg?.is_user) {
        st.generate('normal');
        return;
      }
      st.generate('regenerate');
      return;
    }
    if (genType === 'normal' || lastMsg?.is_user) {
      const sendBtn = document.getElementById('send_but');
      if (sendBtn && !sendBtn.disabled) { sendBtn.click(); return; }
    }
    const regenBtn = document.getElementById('option_regenerate');
    if (regenBtn) { regenBtn.click(); return; }
    notify('warning', '未找到可用的酒馆重试入口，请手动重新发送');
  } catch (err) {
    logWarn('API 监控一键重试失败', err);
    notify('error', `重试失败: ${err?.message || err}`);
  }
}

export function onApiMonitorGenStarted(type = '') {
  if (typeof type === 'string' && type.trim()) {
    lastMainGenType = type.trim().toLowerCase();
  }
  clearAutoRetryStartFallbackTimer();
  if (autoRetryInProgress) {
    autoRetryInProgress = false;
  } else if (autoRetryTimer) {
    cancelAutoRetry(true);
  }
  syncOrbStatusRing();
}

export function onApiMonitorGenEnded() {
  let completedOkMain = false;
  activeRequests.forEach((rec) => {
    if (rec.isMainChat && !rec.errorAlerted && !rec.finished && !rec.parsingBody) {
      finishRequest(rec, false);
      if (!rec.errorAlerted && !rec.contentWarned && !rec.aborted && !rec.stoppedForRetry && rec.status >= 200 && rec.status < 300) {
        completedOkMain = true;
      }
    }
  });
  syncOrbStatusRing();
  if (completedOkMain) {
    maybeSetBackgroundTitle('完成');
    if (state.store?.settings?.enableTagRepairHint !== false && tagRepairTriggerFn) {
      try {
        const st = getST();
        const chat = Array.isArray(st?.chat) ? st.chat : [];
        const lastMsg = chat.length > 0 ? chat[chat.length - 1] : null;
        if (lastMsg && !lastMsg.is_user && !lastMsg.is_system && typeof lastMsg.mes === 'string') {
          const unclosed = detectUnclosedTagsInText(lastMsg.mes);
          if (unclosed.length > 0) {
            showOrbBubble({
              reqId: `taghint_${Date.now().toString(36)}`,
              level: 'warn',
              title: '检测到标签可能未闭合',
              message: `疑似缺少闭合标签：${unclosed.map((t) => `<${t}>`).join('、')}`,
              sub: '点击「修标签」可按已保存规则快速补全最新楼层',
              canFixTags: true,
            }, 12000);
          }
        }
      } catch (e) {}
    }
  }
  try {
    const st = getST();
    const chatLen = Array.isArray(st?.chat) ? st.chat.length : 0;
    if (chatLen >= 40) notifyCompanionEvent('chatFloorCheck', { floorCount: chatLen });
  } catch (e) {}
}

export function triggerTestApiBubble(kind = 'error') {
  const isErr = kind !== 'warn';
  const mockRec = {
    id: `mock_${Date.now()}`,
    label: '主对话请求 (模拟)',
    isMainChat: true,
    urlDisplay: '/api/backends/chat-completions/generate',
    status: isErr ? 429 : 0,
    isStream: !isErr,
    expectStream: true,
    startedAt: Date.now() - (isErr ? 3000 : 48000),
    firstByteAt: isErr ? Date.now() - 1000 : 0,
    lastChunkAt: isErr ? Date.now() - 1000 : 0,
    errorText: isErr ? 'Too Many Requests: Rate limit exceeded for current API channel.' : '',
    rawPreview: isErr
      ? JSON.stringify({ error: { message: 'Rate limit exceeded for current API channel.', code: 429 } }, null, 2)
      : '（模拟慢响应预警：尚未收到首字响应）',
    isMock: true,
  };
  showOrbBubble({
    reqId: mockRec.id,
    level: isErr ? 'error' : 'warn',
    title: isErr ? '主对话请求 · 异常 (429)' : '主对话请求 · 响应偏慢',
    message: isErr ? getHttpStatusHint(429) : '等了 48s 还没回音，渠道可能卡住了，要及时止损吗？',
    sub: isErr ? mockRec.errorText : mockRec.urlDisplay,
    canStop: !isErr,
    canSnooze: !isErr,
    canRetry: isErr,
    record: snapshotRecord(mockRec),
    forceShow: true,
  }, 0);
}

export function initApiMonitor() {
  if (fetchInstalled || typeof window === 'undefined' || typeof window.fetch !== 'function') return;
  fetchInstalled = true;
  origFetch = window.fetch.bind(window);

  window.fetch = function tdMonitoredFetch(input, init) {
    const rawUrl = typeof input === 'string' ? input : (input?.url || '');
    const meta = detectApiRequestMeta(rawUrl, init);
    if (!meta) {
      return origFetch(input, init);
    }
    const isPluginManaged = !!(init && init._tdPluginManaged);
    const bodyMeta = extractBodyMetaLite(init);
    const chInfo = resolveChannelInfo({ url: rawUrl, bodyMeta, isMainChat: meta.isMainChat });
    if (!isPluginManaged) {
      const qWarn = getChannelQuotaWarningText(chInfo.channelKey, chInfo.label, { consume: true });
      if (qWarn) {
        showOrbBubble({
          reqId: `quota_${Date.now().toString(36)}`,
          level: 'warn',
          title: '渠道额度提醒',
          message: qWarn,
          canOpenQuota: true,
          forceShow: true,
        }, 9000);
        try { notifyCompanionEvent('quotaWarn', { channelKey: chInfo.channelKey, label: chInfo.label, warningText: qWarn }); } catch (e) {}
      }
    }

    const rec = {
      id: `apimon_${++reqSeq}_${Date.now().toString(36)}`,
      label: meta.label,
      isMainChat: meta.isMainChat,
      isPluginManaged,
      channelKey: chInfo.channelKey,
      channelLabel: chInfo.label,
      estPromptTokens: bodyMeta.estPromptTokens || 0,
      usageRecorded: false,
      expectStream: meta.expectStream,
      urlDisplay: meta.urlDisplay,
      status: 0,
      isStream: false,
      startedAt: Date.now(),
      endedAt: 0,
      firstByteAt: 0,
      lastChunkAt: 0,
      chunkCount: 0,
      parsedChunkCount: 0,
      textLen: 0,
      reasoningLen: 0,
      hasToolCall: false,
      finishReason: '',
      snoozeUntil: 0,
      slowWarned: false,
      stallWarned: false,
      contentWarned: false,
      errorAlerted: false,
      errorCode: 0,
      retryAfterSec: 0,
      parsingBody: false,
      stoppedForRetry: false,
      outcome: '',
      errorText: '',
      rawPreview: '',
      aborted: false,
      finished: false,
    };
    if (isMonitorEnabled()) {
      activeRequests.set(rec.id, rec);
      startWatchdog();
      syncOrbStatusRing();
    }

    const sig = init?.signal || (input && typeof input === 'object' ? input.signal : null);
    if (sig && typeof sig.addEventListener === 'function') {
      sig.addEventListener('abort', () => finishRequest(rec, true), { once: true });
    }

    return origFetch(input, init).then(
      (res) => {
        try {
          handleInterceptedResponse(rec, res);
        } catch (err) {
          logWarn('API 监控解析响应异常', err);
          finishRequest(rec, false);
        }
        return res;
      },
      (err) => {
        const isAbort = err?.name === 'AbortError' || !!sig?.aborted;
        if (!isAbort && !rec.errorAlerted) {
          rec.errorAlerted = true;
          rec.outcome = 'error';
          finishRequest(rec, false);
          reportRequestError(
            rec,
            `${rec.label} · 连接失败`,
            '网络断了或者渠道连不上，可以早点重试。',
            redactSecrets(err?.message || String(err)),
          );
        } else {
          finishRequest(rec, isAbort);
        }
        throw err;
      },
    );
  };
}

export function destroyApiMonitor() {
  cancelAutoRetry(true);
  restoreDocTitle();
  pendingBadgeBubble = null;
  if (watchdogTimer) {
    clearInterval(watchdogTimer);
    watchdogTimer = null;
  }
  clearBubbleAutoHide();
  activeRequests.clear();
  if (fetchInstalled && origFetch && typeof window !== 'undefined') {
    window.fetch = origFetch;
  }
  origFetch = null;
  fetchInstalled = false;
  bubbleEl?.remove();
  bubbleEl = null;
  currentBubble = null;
  syncOrbStatusRing();
}

function getOutcomeBadgeHtml(outcome) {
  if (outcome === 'error') return "<span class='td-mode-tag del'>异常</span>";
  if (outcome === 'warn') return "<span class='td-mode-tag single'>预警</span>";
  if (outcome === 'abort') return "<span class='td-mode-tag is-ignored'>已停止</span>";
  return "<span class='td-mode-tag ok'>正常</span>";
}

function formatRecordReport(rec) {
  const modeText = rec.isStream ? '流式 (SSE)' : (rec.expectStream === false ? '非流式' : '非流式 / 未知');
  return [
    `[${rec.label}] HTTP ${rec.status || '无响应'} · 耗时 ${rec.elapsedSec ?? 0}s${rec.firstByteSec !== null ? ` · 首响 ${rec.firstByteSec}s` : ''}`,
    `模式: ${modeText}${rec.finishReason ? ` · 结束原因: ${rec.finishReason}` : ''}`,
    `URL: ${rec.urlDisplay}`,
    rec.errorText ? `Error: ${rec.errorText}` : '',
    rec.rawPreview ? `\n--- Response ---\n${rec.rawPreview}` : '',
  ].filter(Boolean).join('\n');
}

export const apiMonitorUiModule = {
  renderSelectPopup(sp, selectLayerEl) {
    if (sp.type !== 'apiMonitorDetail') return false;
    const rec = sp.record || lastAlertRecord || requestHistory[0] || null;
    const tab = !rec || sp.tab === 'history' ? 'history' : 'detail';
    const modeText = rec ? (rec.isStream ? '流式 (SSE)' : (rec.expectStream === false ? '非流式' : '非流式 / 未知')) : '';

    const infoLines = rec ? [
      `请求类型：${rec.label}`,
      `接口地址：${rec.urlDisplay}`,
      `HTTP 状态：${rec.status || '无响应'}`,
      `耗时：${rec.elapsedSec ?? 0}s${rec.firstByteSec !== null ? ` · 首响 ${rec.firstByteSec}s` : ' · 未收到首响'}`,
      `响应模式：${modeText}${rec.finishReason ? ` · 结束原因：${rec.finishReason}` : ''}`,
      (rec.textLen || rec.reasoningLen) ? `字数统计：正文 ${rec.textLen || 0} / 思考 ${rec.reasoningLen || 0}` : '',
    ].filter(Boolean).join('\n') : '暂无请求记录';
    const rawDetail = rec ? (rec.rawPreview || rec.errorText || '（无更多返回详情）') : '';
    const hStats = computeMonitorHealthStats(requestHistory);
    const statsBarHtml = hStats.total > 0 ? `
      <div class='td-apimon-stats-bar'>
        <span>成功 <b>${hStats.okCount}/${hStats.total}</b></span>
        ${hStats.avgTtftSec !== null ? `<span>平均首响 <b>${hStats.avgTtftSec}s</b></span>` : ''}
        ${hStats.rateLimitCount > 0 ? `<span class='is-bad'>429 <b>${hStats.rateLimitCount}</b></span>` : ''}
        ${hStats.timeoutCount > 0 ? `<span class='is-warn'>超时 <b>${hStats.timeoutCount}</b></span>` : ''}
        ${hStats.emptyCount > 0 ? `<span class='is-warn'>空回 <b>${hStats.emptyCount}</b></span>` : ''}
        ${hStats.lengthCount > 0 ? `<span class='is-warn'>截断 <b>${hStats.lengthCount}</b></span>` : ''}
        ${hStats.ttftTrend.length >= 2 ? `<span>趋势 ${hStats.ttftTrend.map((v) => `${v}s`).join('→')}</span>` : ''}
      </div>` : '';

    const historyRowsHtml = requestHistory.length > 0
      ? requestHistory.map((h) => `
          <div class='td-mgr-row ${rec && h.id === rec.id ? 'is-active' : ''}' style='padding:7px 9px;gap:4px;cursor:pointer;' data-action='apimon-pick-history' data-id='${escapeHtml(h.id)}'>
            <div class='td-mgr-row-head'>
              <div style='display:flex;align-items:center;gap:6px;min-width:0;flex:1;'>
                ${getOutcomeBadgeHtml(h.outcome)}
                <span style='font-size:12px;font-weight:700;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;'>${escapeHtml(h.label)}</span>
              </div>
              <span class='td-src-badge'>${escapeHtml(h.timeLabel || '')}</span>
            </div>
            <div class='td-mgr-row-sub'>
              <span>HTTP ${h.status || '无'}</span>
              <span>· 耗时 ${h.elapsedSec ?? 0}s</span>
              ${h.firstByteSec !== null ? `<span>· 首响 ${h.firstByteSec}s</span>` : ''}
              ${h.finishReason ? `<span>· ${escapeHtml(h.finishReason)}</span>` : ''}
            </div>
            ${h.errorText ? `<div style='font-size:11px;color:var(--td-danger);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;'>${escapeHtml(h.errorText)}</div>` : ''}
          </div>`).join('')
      : "<div class='td-group-empty'>暂无最近请求记录</div>";

    selectLayerEl.innerHTML = `
      <div class='td-modal td-modal-tall'>
        <div class='td-modal-head'>
          <div class='td-modal-title'>API 监控${rec ? ` · ${escapeHtml(rec.label)}` : '记录'}</div>
          <div class='td-modal-head-actions'>
            ${rec ? `<button type='button' class='td-icon-btn' data-action='apimon-copy-detail' title='复制详情'>${ICONS.copy}</button>` : ''}
            <button type='button' class='td-icon-btn' data-action='close-select-popup'>${ICONS.close}</button>
          </div>
        </div>
        <div class='td-modal-body td-picker-body' style='gap:8px;'>
          <div class='td-source-tabs' style='grid-template-columns:1fr 1fr;'>
            <button type='button' class='td-source-tab ${tab === 'detail' ? 'active' : ''}' data-action='apimon-set-tab' data-tab='detail' ${!rec ? 'disabled' : ''}>当前详情</button>
            <button type='button' class='td-source-tab ${tab === 'history' ? 'active' : ''}' data-action='apimon-set-tab' data-tab='history'>最近记录 (${requestHistory.length})</button>
          </div>
          ${tab === 'history'
            ? `${statsBarHtml}<div class='td-picker-list td-scroll'>${historyRowsHtml}</div>`
            : `<div class='td-field' style='flex-shrink:0;'>
                 <label class='td-label'>请求摘要（已自动脱敏）</label>
                 <div class='td-code-block'>${escapeHtml(infoLines)}</div>
               </div>
               ${rec?.errorText ? `
                 <div class='td-field' style='flex-shrink:0;'>
                   <label class='td-label'>错误 / 提醒摘要</label>
                   <div class='td-code-block' style='border-color:rgba(239,68,68,0.45);'>${escapeHtml(rec.errorText)}</div>
                 </div>` : ''}
               <div class='td-field' style='flex:1;display:flex;flex-direction:column;min-height:140px;'>
                 <label class='td-label'>响应片段</label>
                 <textarea class='td-textarea td-scroll' readonly style='flex:1;min-height:140px;'>${escapeHtml(rawDetail)}</textarea>
               </div>`}
        </div>
        <div class='td-modal-foot'>
          ${rec ? `<button type='button' class='td-btn' data-action='apimon-copy-brief' title='仅复制核心排查信息，方便发给渠道客服'>复制摘要</button>` : ''}
          ${rec ? `<button type='button' class='td-btn' data-action='apimon-copy-detail'>${ICONS.copy} 复制报告</button>` : ''}
          <button type='button' class='td-btn primary' data-action='close-select-popup'>关闭</button>
        </div>
      </div>`;
    uiCtx.syncOverlayBounds();
    return true;
  },

  handleClick(e, actionEl, action) {
    if (action === 'apimon-close') {
      hideOrbBubble();
      return true;
    }
    if (action === 'apimon-stop') {
      stopAllActiveGenerations();
      return true;
    }
    if (action === 'apimon-cancel-retry') {
      cancelAutoRetry(true);
      hideOrbBubble();
      notify('info', '已取消自动重试', { skipLog: true });
      return true;
    }
    if (action === 'apimon-retry-now') {
      executeAutoRetryNow();
      return true;
    }
    if (action === 'apimon-snooze') {
      const reqId = currentBubble?.reqId || '';
      const rec = reqId ? activeRequests.get(reqId) : null;
      if (rec) {
        rec.snoozeUntil = Date.now() + SNOOZE_MS;
        rec.slowWarned = false;
        rec.stallWarned = false;
      }
      hideOrbBubble();
      notify('info', '已延后 60 秒再提醒', { skipLog: true });
      return true;
    }
    if (action === 'apimon-retry') {
      retryMainChatRequest();
      return true;
    }
    if (action === 'apimon-continue') {
      hideOrbBubble();
      try {
        const st = getST();
        if (typeof st?.generate === 'function') st.generate('continue');
        else notify('warning', '未找到可用的继续生成入口');
      } catch (err) {
        logWarn('API 监控继续生成失败', err);
        notify('error', `继续生成失败: ${err?.message || err}`);
      }
      return true;
    }
    if (action === 'apimon-fix-tags') {
      hideOrbBubble();
      if (tagRepairTriggerFn) tagRepairTriggerFn();
      else notify('warning', '标签修复模块尚未就绪');
      return true;
    }
    if (action === 'apimon-open-api' || action === 'apimon-open-quota') {
      const tab = action === 'apimon-open-quota' ? 'records' : 'configs';
      hideOrbBubble();
      Promise.all([ensureApiSecretsLoaded(false), ensureAiHistoryLoaded(false)]).finally(() => {
        state.selectPopup = null;
        state.modal = { type: 'apiManager', tab, recSource: 'all', recStatus: 'all', recQuery: '', recLimit: 25 };
        if (!state.panelOpen) uiCtx.setPanelOpen?.(true);
        else uiCtx.renderModal?.();
      });
      return true;
    }
    if (action === 'apimon-open-history') {
      const rec = requestHistory[0] || lastAlertRecord || null;
      state.selectPopup = { type: 'apiMonitorDetail', record: rec, tab: 'history' };
      uiCtx.renderSelectPopup();
      return true;
    }
    if (action === 'apimon-detail') {
      const rec = currentBubble?.record || lastAlertRecord || requestHistory[0];
      if (!rec) return true;
      state.selectPopup = { type: 'apiMonitorDetail', record: rec, tab: 'detail' };
      uiCtx.renderSelectPopup();
      return true;
    }
    if (action === 'apimon-set-tab' && state.selectPopup?.type === 'apiMonitorDetail') {
      state.selectPopup.tab = actionEl.getAttribute('data-tab') === 'history' ? 'history' : 'detail';
      uiCtx.renderSelectPopup();
      return true;
    }
    if (action === 'apimon-pick-history' && state.selectPopup?.type === 'apiMonitorDetail') {
      const id = actionEl.getAttribute('data-id');
      const hit = requestHistory.find((x) => x.id === id);
      if (hit) {
        state.selectPopup.record = hit;
        state.selectPopup.tab = 'detail';
        uiCtx.renderSelectPopup();
      }
      return true;
    }
    if (action === 'apimon-copy-brief' && state.selectPopup?.type === 'apiMonitorDetail') {
      const rec = state.selectPopup.record || lastAlertRecord || requestHistory[0];
      if (!rec) return true;
      copyToClipboard(formatBriefRecordReport(rec))
        .then(() => notify('success', '精简排查摘要已复制'))
        .catch(() => notify('error', '复制失败'));
      return true;
    }
    if (action === 'apimon-copy-detail' && state.selectPopup?.type === 'apiMonitorDetail') {
      const rec = state.selectPopup.record || lastAlertRecord || requestHistory[0];
      if (!rec) return true;
      copyToClipboard(formatRecordReport(rec))
        .then(() => notify('success', 'API 监控报告已复制'))
        .catch(() => notify('error', '复制失败'));
      return true;
    }
    return false;
  },
};
