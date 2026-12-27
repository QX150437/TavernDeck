import { getST, notify, logWarn } from './utils.js';
import { state } from './store.js';

let autoRetryCount = 0;
let autoRetryTimer = null;
let autoRetryTickTimer = null;
let autoRetryStartFallbackTimer = null;
let autoRetryDeadline = 0;
let autoRetryReason = '';
let autoRetryInProgress = false;
let autoRetryToken = 0;
let autoRetryScheduledAt = 0;
let lastManualStopAt = 0;
let lastMainGenType = '';

let hooks = {
  showBubble: null,
  updateBubbleText: null,
  hideBubble: null,
  hideRetryBubble: null,
  snapshotRecord: null,
};

const NON_MAIN_GEN_TYPES = new Set(['quiet', 'impersonate', 'dryrun', 'dry_run']);

export function initAutoRetryHooks(nextHooks = {}) {
  hooks = Object.assign({}, hooks, nextHooks);
}

export function getAutoRetryConfig() {
  const s = state.store?.settings || {};
  const maxRaw = Number(s.apiAutoRetryMax);
  const delayRaw = Number(s.apiAutoRetryDelaySec);
  const minCharsRaw = Number(s.apiAutoRetryMinChars);
  return {
    enabled: !!s.apiAutoRetryEnabled,
    maxRetries: (!Number.isNaN(maxRaw) && maxRaw >= 1 && maxRaw <= 5) ? Math.round(maxRaw) : 2,
    baseDelaySec: (!Number.isNaN(delayRaw) && delayRaw >= 2 && delayRaw <= 60) ? Math.round(delayRaw) : 4,
    minChars: (!Number.isNaN(minCharsRaw) && minCharsRaw >= 1 && minCharsRaw <= 2000) ? Math.round(minCharsRaw) : 50,
    onNetwork: s.apiAutoRetryOnNetwork !== false,
    onEmpty: s.apiAutoRetryOnEmpty !== false,
    onShort: !!s.apiAutoRetryOnShort,
    on429: !!s.apiAutoRetryOn429,
    onTimeout: !!s.apiAutoRetryOnTimeout,
  };
}

export function getAutoRetryCount() {
  return autoRetryCount;
}

export function isAutoRetryPending() {
  return !!(autoRetryTimer || autoRetryTickTimer || autoRetryDeadline > 0);
}

export function getLastManualStopAt() {
  return lastManualStopAt;
}

export function markManualStop() {
  lastManualStopAt = Date.now();
  cancelAutoRetry(true);
}

export function clearAutoRetryStartFallbackTimer() {
  if (autoRetryStartFallbackTimer) {
    clearTimeout(autoRetryStartFallbackTimer);
    autoRetryStartFallbackTimer = null;
  }
}

export function clearAutoRetryTimers() {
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
  autoRetryScheduledAt = 0;
}

export function cancelAutoRetry(resetCounter = true) {
  const hadPending = isAutoRetryPending();
  autoRetryToken++;
  clearAutoRetryTimers();
  autoRetryReason = '';
  if (hadPending) {
    hooks.hideRetryBubble?.();
  }
  if (resetCounter) {
    autoRetryCount = 0;
    autoRetryInProgress = false;
  }
}

export function classifyRetryKind(rec, errDetail = '') {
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

export function formatAutoRetryReason(rec, retryKind) {
  const isFake200 = rec.status >= 200 && rec.status < 300;
  if (retryKind === '429') return isFake200 ? '伪200返回429/限流' : 'HTTP 429 限流';
  if (isFake200 && rec.errorCode >= 400) return `伪200返回错误 (${rec.errorCode})`;
  if (isFake200) return '接口返回错误内容';
  return rec.status ? `HTTP ${rec.status} 异常` : '网络连接或流式中断';
}

export function stopMainChatForTimeoutRetry() {
  try {
    const st = getST();
    if (typeof st?.stopGeneration === 'function') st.stopGeneration();
  } catch (e) {}
  try {
    const stopBtn = document.getElementById('mes_stop');
    if (stopBtn && stopBtn.offsetParent !== null) stopBtn.click();
  } catch (e) {}
}

export function retryMainChatRequest() {
  hooks.hideBubble?.();
  try {
    const st = getST();
    const chat = Array.isArray(st?.chat) ? st.chat : [];
    const lastMsg = chat.length > 0 ? chat[chat.length - 1] : null;
    const isLastAi = !!lastMsg && !lastMsg.is_user && !lastMsg.is_system;
    const genType = NON_MAIN_GEN_TYPES.has(lastMainGenType) ? '' : lastMainGenType;
    const targetMode = (isLastAi && genType === 'continue')
      ? 'continue'
      : ((isLastAi && genType === 'swipe') ? 'swipe' : 'regenerate');

    if (typeof st?.generate === 'function') {
      Promise.resolve(st.generate(targetMode)).catch((err) => {
        clearAutoRetryStartFallbackTimer();
        autoRetryInProgress = false;
        logWarn('API 监控自动重试/重新生成失败', err);
        notify('error', `重新生成失败: ${err?.message || err}`);
      });
      return true;
    }
    const regenBtn = document.getElementById('option_regenerate');
    if (regenBtn) {
      regenBtn.click();
      return true;
    }
    notify('warning', '未找到可用的酒馆重新生成入口，请手动点击重新生成');
    return false;
  } catch (err) {
    clearAutoRetryStartFallbackTimer();
    autoRetryInProgress = false;
    logWarn('API 监控一键重试失败', err);
    notify('error', `重试失败: ${err?.message || err}`);
    return false;
  }
}

export function executeAutoRetryNow() {
  if (!getAutoRetryConfig().enabled) {
    cancelAutoRetry(true);
    return;
  }
  if (!autoRetryTimer && !autoRetryTickTimer && !autoRetryDeadline && autoRetryInProgress) {
    return;
  }
  clearAutoRetryTimers();
  autoRetryInProgress = true;
  autoRetryStartFallbackTimer = setTimeout(() => {
    autoRetryStartFallbackTimer = null;
    if (autoRetryInProgress) {
      autoRetryInProgress = false;
      notify('warning', '自动重试未能启动（酒馆可能正忙），请手动重试');
    }
  }, 5000);
  if (!retryMainChatRequest()) {
    clearAutoRetryStartFallbackTimer();
    autoRetryInProgress = false;
  }
}

export function scheduleAutoRetry(rec, reason, kind) {
  if (!rec || !rec.isMainChat || rec.isMock || rec.aborted) return false;
  if (Date.now() - lastManualStopAt < 3000) return false;
  const cfg = getAutoRetryConfig();
  if (!cfg.enabled) return false;
  if (kind === 'fatal') return false;
  if (kind === 'network' && !cfg.onNetwork) return false;
  if (kind === '429' && !cfg.on429) return false;
  if (kind === 'empty' && !cfg.onEmpty) return false;
  if (kind === 'short' && !cfg.onShort) return false;
  if (kind === 'timeout' && !cfg.onTimeout) return false;
  if (autoRetryCount >= cfg.maxRetries) return false;

  clearAutoRetryTimers();
  const token = ++autoRetryToken;
  autoRetryCount++;
  const baseWait = Math.min(60, Math.round(cfg.baseDelaySec * Math.pow(2, autoRetryCount - 1)));
  let delaySec = baseWait;
  if (kind === '429') {
    const jitter = Math.floor(Math.random() * 4);
    const serverWait = Number(rec.retryAfterSec) || 0;
    delaySec = Math.min(60, Math.max(serverWait, Math.max(10, baseWait)) + jitter);
  }
  const reqId = rec.id;
  autoRetryReason = reason || '请求异常';
  autoRetryScheduledAt = Date.now();
  autoRetryDeadline = autoRetryScheduledAt + delaySec * 1000;

  const msg = `${autoRetryReason}，将在 ${delaySec}s 后自动重试…`;
  try {
    hooks.showBubble?.({
      reqId,
      level: 'warn',
      title: `主对话 · 自动重试 (${autoRetryCount}/${cfg.maxRetries})`,
      message: msg,
      sub: rec.urlDisplay,
      canCancelRetry: true,
      canRetryNow: true,
      record: hooks.snapshotRecord?.(rec) || null,
      forceShow: true,
    }, 0);
  } catch (err) {
    logWarn('显示自动重试倒计时气泡失败', err);
  }

  autoRetryTickTimer = setInterval(() => {
    if (token !== autoRetryToken) return;
    const remain = Math.max(0, Math.ceil((autoRetryDeadline - Date.now()) / 1000));
    if (remain <= 0) {
      executeAutoRetryNow();
      return;
    }
    hooks.updateBubbleText?.(reqId, `${autoRetryReason}，将在 ${remain}s 后自动重试…`);
  }, 500);

  autoRetryTimer = setTimeout(() => {
    if (token !== autoRetryToken) return;
    executeAutoRetryNow();
  }, delaySec * 1000);
  return true;
}

export function onAutoRetryGenStarted(type = '', options = null, dryRun = false) {
  const normType = typeof type === 'string' ? type.trim().toLowerCase() : '';
  const opts = options && typeof options === 'object' ? options : null;
  const isDryRun = dryRun === true || opts?.dryRun === true || opts?.isDryRun === true;
  const hasQuietOpt = !!(opts && (opts.quiet_prompt || opts.quiet || opts.quietToLoud));
  if (isDryRun || hasQuietOpt || NON_MAIN_GEN_TYPES.has(normType)) {
    return;
  }
  if (opts?.automatic_trigger && isAutoRetryPending() && !autoRetryInProgress) {
    return;
  }
  if (normType) {
    lastMainGenType = normType;
  }
  clearAutoRetryStartFallbackTimer();
  if (autoRetryInProgress) {
    autoRetryInProgress = false;
  } else if (isAutoRetryPending()) {
    const elapsedMs = autoRetryScheduledAt > 0 ? Math.max(0, Date.now() - autoRetryScheduledAt) : -1;
    const optsKeys = opts ? Object.keys(opts).filter((k) => opts[k] !== undefined && opts[k] !== false && opts[k] !== '').join(',') : '';
    logWarn(`检测到新主对话生成 (${normType || 'unknown'}, dryRun=${isDryRun}, quiet=${hasQuietOpt}, auto=${!!opts?.automatic_trigger}, elapsed=${elapsedMs}ms${optsKeys ? `, opts=[${optsKeys}]` : ''})，已取消待执行的自动重试倒计时`);
    cancelAutoRetry(true);
  } else if (autoRetryCount > 0) {
    autoRetryCount = 0;
  }
}
