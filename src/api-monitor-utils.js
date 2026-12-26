import { redactSecrets } from './api-manager.js';

const MONITOR_CHECK_TAGS = new Set([
  'thinking', 'think', 'thought', 'reasoning',
  'content', 'main', 'story', 'narrative', 'text',
  'status', 'statusbar', 'state', 'stats',
  'summary', 'memory', 'recap',
  'update', 'updatevariable', 'variable', 'variables',
  'options', 'choices', 'choice', 'actions',
  'details', 'table', 'card', 'panel',
]);

export function computeMonitorHealthStats(history) {
  const list = Array.isArray(history) ? history : [];
  const total = list.length;
  if (total === 0) {
    return {
      total: 0, okCount: 0, errCount: 0, warnCount: 0, abortCount: 0,
      avgTtftSec: null, rateLimitCount: 0, timeoutCount: 0, emptyCount: 0, lengthCount: 0,
      ttftTrend: [],
    };
  }
  let okCount = 0;
  let errCount = 0;
  let warnCount = 0;
  let abortCount = 0;
  let ttftSum = 0;
  let ttftNum = 0;
  let rateLimitCount = 0;
  let timeoutCount = 0;
  let emptyCount = 0;
  let lengthCount = 0;
  const ttftTrend = [];

  for (let i = 0; i < list.length; i++) {
    const h = list[i];
    if (!h) continue;
    if (h.outcome === 'ok') okCount++;
    else if (h.outcome === 'error') errCount++;
    else if (h.outcome === 'warn') warnCount++;
    else if (h.outcome === 'abort') abortCount++;

    if (typeof h.firstByteSec === 'number' && !Number.isNaN(h.firstByteSec)) {
      ttftSum += h.firstByteSec;
      ttftNum++;
      if (ttftTrend.length < 5) ttftTrend.push(h.firstByteSec);
    }
    const errCode = Number(h.errorCode) || 0;
    const status = Number(h.status) || 0;
    const errLow = String(h.errorText || '').toLowerCase();
    if (errCode === 429 || status === 429 || /429|限流|rate.?limit|too many requests/.test(errLow)) {
      rateLimitCount++;
    }
    if (/首响超时|流式停滞|timeout|timed out/.test(errLow) || status === 408 || status === 504) {
      timeoutCount++;
    }
    if (status >= 200 && status < 300 && !h.finishReason && !h.textLen && !h.reasoningLen && h.outcome === 'warn') {
      emptyCount++;
    }
    const fr = String(h.finishReason || '').toLowerCase();
    if (fr === 'length' || fr === 'max_tokens') lengthCount++;
  }

  return {
    total,
    okCount,
    errCount,
    warnCount,
    abortCount,
    avgTtftSec: ttftNum > 0 ? Math.round((ttftSum / ttftNum) * 10) / 10 : null,
    rateLimitCount,
    timeoutCount,
    emptyCount,
    lengthCount,
    ttftTrend: ttftTrend.reverse(),
  };
}

export function countConsecutiveFailures(history, channelKey) {
  if (!Array.isArray(history) || !channelKey) return 0;
  let count = 0;
  for (let i = 0; i < history.length; i++) {
    const h = history[i];
    if (!h || h.isMock) continue;
    if (h.channelKey !== channelKey) continue;
    if (h.outcome === 'error') count++;
    else break;
  }
  return count;
}

export function formatBriefRecordReport(rec) {
  if (!rec) return '';
  const mode = rec.isStream ? 'SSE' : (rec.expectStream === false ? '非流式' : '未知');
  const codePart = rec.errorCode >= 400 && rec.status >= 200 && rec.status < 300
    ? `HTTP ${rec.status}(内容 ${rec.errorCode})`
    : `HTTP ${rec.status || '无响应'}`;
  const parts = [
    `[${rec.label}]`,
    codePart,
    `模式:${mode}`,
    `耗时:${rec.elapsedSec ?? 0}s`,
    rec.firstByteSec !== null && rec.firstByteSec !== undefined ? `首响:${rec.firstByteSec}s` : '首响:无',
    rec.finishReason ? `结束:${rec.finishReason}` : '',
    rec.errorText ? `错误:${redactSecrets(rec.errorText).slice(0, 180)}` : '',
  ].filter(Boolean);
  return parts.join(' | ');
}

export function formatLiveMetricsText(rec, nowTs = Date.now()) {
  if (!rec) return '';
  const elapsedSec = Math.max(0, Math.floor((nowTs - (rec.startedAt || nowTs)) / 1000));
  const totalChars = (rec.textLen || 0) + (rec.reasoningLen || 0);
  const parts = [`已等 ${elapsedSec}s`];
  if (rec.firstByteAt) {
    const ttft = Math.max(0, Math.round(((rec.firstByteAt - rec.startedAt) / 1000) * 10) / 10);
    parts.push(`首响 ${ttft}s`);
  }
  if (rec.reasoningLen > 0 && rec.textLen === 0) {
    parts.push(`思考中 ${rec.reasoningLen}字`);
  } else if (totalChars > 0) {
    parts.push(rec.reasoningLen > 0 ? `正文 ${rec.textLen} / 思考 ${rec.reasoningLen}` : `已输出 ${rec.textLen}字`);
    if (rec.firstByteAt && nowTs > rec.firstByteAt + 1000) {
      const genSec = (nowTs - rec.firstByteAt) / 1000;
      const cps = Math.round(totalChars / genSec);
      if (cps > 0) parts.push(`≈${cps}字/s`);
    }
  }
  return parts.join(' · ');
}

export function detectUnclosedTagsInText(rawText, maxTags = 5) {
  const txt = String(rawText || '');
  if (!txt || txt.indexOf('<') < 0) return [];
  const cleaned = txt
    .replace(/```[\s\S]*?```/g, '')
    .replace(/`[^`\n]+`/g, '')
    .replace(/<!--[\s\S]*?-->/g, '');
  const stack = [];
  const tagRe = /<(\/?)([a-zA-Z][a-zA-Z0-9_-]{0,28})(?:\s+[^<>]*)?(\/?)>/g;
  let m;
  while ((m = tagRe.exec(cleaned)) !== null) {
    const isClose = m[1] === '/';
    const name = m[2].toLowerCase();
    const isSelfClose = m[3] === '/';
    if (!MONITOR_CHECK_TAGS.has(name) || isSelfClose) continue;
    if (!isClose) {
      stack.push(name);
    } else {
      const idx = stack.lastIndexOf(name);
      if (idx >= 0) stack.splice(idx, 1);
    }
  }
  return Array.from(new Set(stack)).slice(0, maxTags);
}
