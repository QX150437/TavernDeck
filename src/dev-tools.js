import { APP_NAME, APP_VERSION } from './utils.js';

const logBuffer = [];
const hostLogBuffer = [];
const opStepBuffer = [];
const MAX_LOGS = 200;
const MAX_HOST_LOGS = 300;
const MAX_STEPS = 15;
let captureInstalled = false;
let hostLogCaptureEnabled = true;
let currentUiContext = '主面板';
let persistLogHandler = null;
let persistHostLogHandler = null;
let secretRedactor = null;

const OWN_BASE_URL = (() => {
  try {
    return String(import.meta.url || '').replace(/\/src\/dev-tools\.js(?:[?#].*)?$/i, '/').toLowerCase();
  } catch (e) {
    return '';
  }
})();

const OWN_FILES = [
  'taverndeck', 'dev-tools.js', 'native-ui.js',
  'src/catalog.js', 'src/snapshot.js', 'preset-manager.js', 'preset-merge.js',
  'worldbook-manager.js', 'worldbook-merge.js', 'ai-preset-edit.js', 'merge-ui.js',
  'ui-app.js', 'ui-views.js', 'ui-common.js', 'ui-drag.js', 'ui-groups.js',
  'ui-snapshots.js', 'ui-presets.js', 'ui-preset-vars.js', 'ui-worldbooks.js',
  'ui-ai-assistant.js', 'ui-mvu.js', 'ui-merge-panel.js', 'ui-merge-dialogs.js',
  'ui-settings.js', 'ui-tools.js', 'ui-help.js', 'ui-snippets.js', 'ui-editor-search.js',
  'edit-draft.js', 'ui-personas.js', 'ui-ai-ref.js', 'ui-regex-test.js',
  'storage-backend.js', 'storage-diag.js', 'store.js', 'ui-favorites.js', 'ui-notes.js',
  'character-manager.js', 'ui-characters.js', 'api-manager.js', 'ui-api-manager.js',
  'ui-regex-manager.js',
];

function isOwnSource(text) {
  const s = String(text || '').toLowerCase();
  if (!s) return false;
  if (OWN_BASE_URL && s.includes(OWN_BASE_URL)) return true;
  return OWN_FILES.some((f) => s.includes(f));
}

function getNowDateStr(d = new Date()) {
  const pad = (n) => (n < 10 ? `0${n}` : String(n));
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function getNowTimeStr(d = new Date()) {
  const pad = (n) => (n < 10 ? `0${n}` : String(n));
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function formatLogArg(a) {
  if (a instanceof Error) {
    return a.message || String(a);
  }
  if (a && typeof a === 'object') {
    if (typeof a.message === 'string') return a.message;
    try {
      const s = JSON.stringify(a);
      return s === '{}' ? String(a) : s;
    } catch (e) {
      return String(a);
    }
  }
  return String(a);
}

function cleanStackLine(line) {
  const trimmed = String(line || '').trim();
  if (!trimmed || /^Error\b/i.test(trimmed)) return '';
  if (trimmed.includes('dev-tools.js')) return '';
  if (/\b(logWarn|logError|logInfo|notify)\b/.test(trimmed) && trimmed.includes('utils.js')) return '';
  const m = trimmed.match(/((?:src\/)?[A-Za-z0-9_.-]+\.js:\d+:\d+)/);
  const fnMatch = trimmed.match(/^at\s+([^\s(]+)\s*\(/);
  if (m) {
    return fnMatch ? `${fnMatch[1]} (${m[1]})` : m[1];
  }
  return trimmed.slice(0, 120);
}

function extractStackFromArgs(args) {
  let rawStack = '';
  for (let i = 0; i < (args || []).length; i++) {
    if (args[i] instanceof Error && args[i].stack) {
      rawStack = String(args[i].stack);
      break;
    }
  }
  if (!rawStack) {
    try { rawStack = String(new Error().stack || ''); } catch (e) { rawStack = ''; }
  }
  if (!rawStack) return '';
  const frames = rawStack.split('\n').map(cleanStackLine).filter(Boolean);
  return frames.slice(0, 5).join('\n');
}

function stripAppPrefix(txt) {
  return String(txt || '').replace(new RegExp(`^\\[${APP_NAME}\\]\\s*`), '');
}

export function setDevUiContext(ctxLabel) {
  const clean = String(ctxLabel || '').trim();
  if (clean) currentUiContext = clean;
}

export function setDevLogPersistHandler(fn) {
  persistLogHandler = typeof fn === 'function' ? fn : null;
}

export function setHostLogPersistHandler(fn) {
  persistHostLogHandler = typeof fn === 'function' ? fn : null;
}

export function setHostLogCaptureEnabled(enabled) {
  hostLogCaptureEnabled = enabled !== false;
}

export function setDevSecretRedactor(fn) {
  secretRedactor = typeof fn === 'function' ? fn : null;
}

function applySecretRedaction(txt) {
  const s = String(txt ?? '');
  if (!s || !secretRedactor) return s;
  try { return secretRedactor(s); } catch (e) { return s; }
}

function extractHostSourceLabel(text, stackOrFile = '') {
  const sf = String(stackOrFile || '');
  const extMatch = sf.match(/extensions\/(?:third-party\/)?([^/?#:\s]+)/i);
  if (extMatch && extMatch[1]) return `扩展:${extMatch[1]}`;
  if (/\/scripts\//i.test(sf)) return '酒馆核心';
  const bracket = String(text || '').trim().match(/^\[([^\]\n]{1,28})\]/);
  if (bracket && bracket[1]) return bracket[1].trim();
  return '酒馆/其他';
}

export function pushHostLog(level, message, extra = {}) {
  if (!hostLogCaptureEnabled) return;
  const now = new Date();
  const entry = {
    date: getNowDateStr(now),
    time: getNowTimeStr(now),
    ts: now.getTime(),
    level: level || 'INFO',
    source: extra.source || extractHostSourceLabel(message, extra.stack || ''),
    message: applySecretRedaction(String(message || '')).slice(0, 1200),
    stack: extra.stack ? applySecretRedaction(String(extra.stack)).slice(0, 800) : '',
  };
  if ((entry.level === 'WARN' || entry.level === 'ERR') && persistHostLogHandler && !extra.skipPersist) {
    try { persistHostLogHandler(Object.assign({}, entry)); } catch (e) {}
  }
  hostLogBuffer.unshift(entry);
  if (hostLogBuffer.length > MAX_HOST_LOGS) hostLogBuffer.length = MAX_HOST_LOGS;
}

export function getHostLogs(levelFilter = 'ALL') {
  if (!levelFilter || levelFilter === 'ALL') return hostLogBuffer.slice();
  return hostLogBuffer.filter((l) => l.level === levelFilter);
}

export function clearHostLogs() {
  hostLogBuffer.length = 0;
}

export function formatSingleHostLogReport(l) {
  if (!l) return '';
  const lines = [`[${l.date ? `${l.date} ` : ''}${l.time}][${l.level}]${l.source ? `[${l.source}]` : ''} ${l.message}`];
  if (l.stack) {
    lines.push('  调用堆栈:');
    l.stack.split('\n').forEach((st) => lines.push(`    ${st}`));
  }
  return lines.join('\n');
}

export function formatHostLogsReport(levelFilter = 'ALL') {
  const list = getHostLogs(levelFilter);
  const header = `=== SillyTavern 前端日志监控 (${list.length} 条) ===`;
  if (list.length === 0) return `${header}\n（暂无日志）`;
  return [header, ...list.map(formatSingleHostLogReport)].join('\n');
}

export function recordOpStep(stepLabel, detail = '') {
  const step = String(stepLabel || '').trim();
  if (!step) return;
  const time = getNowTimeStr();
  const det = String(detail || '').trim();
  const prev = opStepBuffer[0];
  if (prev && prev.step === step && prev.detail === det && prev.ui === currentUiContext && prev.time === time) {
    return;
  }
  opStepBuffer.unshift({ time, ui: currentUiContext, step, detail: det });
  if (opStepBuffer.length > MAX_STEPS) opStepBuffer.length = MAX_STEPS;
}

export function getRecentOpSteps(limit = 6) {
  return opStepBuffer.slice(0, limit);
}

export function pushDevLog(level, message, extra = {}) {
  const now = new Date();
  const date = getNowDateStr(now);
  const time = getNowTimeStr(now);
  const ts = now.getTime();
  const lv = level || 'INFO';
  const entry = {
    date,
    time,
    ts,
    level: lv,
    message: applySecretRedaction(stripAppPrefix(message)),
    uiContext: '',
    step: '',
    trail: '',
    stack: '',
  };

  if (lv === 'WARN' || lv === 'ERR') {
    const latest = opStepBuffer[0];
    entry.uiContext = extra.uiContext || currentUiContext || '未知界面';
    entry.step = extra.step || (latest ? `${latest.step}${latest.detail ? ` (${latest.detail})` : ''}` : '自动后台同步 / 初始化');
    entry.trail = extra.trail || opStepBuffer.slice(0, 5)
      .map((s) => `[${s.time}] ${s.ui ? `${s.ui} -> ` : ''}${s.step}${s.detail ? ` (${s.detail})` : ''}`)
      .join('\n');
    entry.stack = extra.stack ? applySecretRedaction(extra.stack) : '';
    if (persistLogHandler && !extra.skipPersist) {
      try { persistLogHandler(Object.assign({}, entry)); } catch (e) {}
    }
  }

  logBuffer.unshift(entry);
  if (logBuffer.length > MAX_LOGS) logBuffer.length = MAX_LOGS;
}

export function getDevLogs(levelFilter = 'ALL') {
  if (!levelFilter || levelFilter === 'ALL') return logBuffer.slice();
  return logBuffer.filter((l) => l.level === levelFilter);
}

export function clearDevLogs() {
  logBuffer.length = 0;
}

export function getDevLogsStorageInfo() {
  let bytes = 0;
  try {
    const str = JSON.stringify(logBuffer) + JSON.stringify(opStepBuffer);
    bytes = typeof TextEncoder !== 'undefined' ? new TextEncoder().encode(str).length : str.length;
  } catch (e) {}
  return {
    count: logBuffer.length,
    maxCount: MAX_LOGS,
    opStepCount: opStepBuffer.length,
    bytes,
  };
}

export function formatSingleLogReport(l) {
  if (!l) return '';
  const lines = [`[${l.date ? `${l.date} ` : ''}${l.time}][${l.level}] ${l.message}`];
  if (l.uiContext) lines.push(`  当前界面: ${l.uiContext}`);
  if (l.step) lines.push(`  触发步骤: ${l.step}`);
  if (l.trail) {
    lines.push('  近期操作轨迹:');
    l.trail.split('\n').forEach((t) => lines.push(`    ${t}`));
  }
  if (l.stack) {
    lines.push('  调用堆栈:');
    l.stack.split('\n').forEach((st) => lines.push(`    ${st}`));
  }
  return lines.join('\n');
}

export function formatLogsReport(levelFilter = 'ALL') {
  const list = getDevLogs(levelFilter);
  const header = `=== ${APP_NAME} ${APP_VERSION} 运行日志 (${list.length} 条) ===`;
  if (list.length === 0) return `${header}\n（暂无日志）`;
  return [header, ...list.map(formatSingleLogReport)].join('\n');
}

export function formatDayLogsReport(date, logs, levelFilter = 'ALL') {
  const arr = Array.isArray(logs) ? logs : [];
  const list = (!levelFilter || levelFilter === 'ALL') ? arr : arr.filter((l) => l.level === levelFilter);
  const header = `=== ${APP_NAME} ${APP_VERSION} 后端日志存档 [${date}] (${list.length} 条) ===`;
  if (list.length === 0) return `${header}\n（暂无日志）`;
  return [header, ...list.map(formatSingleLogReport)].join('\n');
}

export function initDevErrorCapture() {
  if (captureInstalled) return;
  captureInstalled = true;
  pushDevLog('INFO', `${APP_NAME} ${APP_VERSION} 初始化完成`);

  const origInfo = console.info;
  const origWarn = console.warn;
  const origError = console.error;

  console.info = function (...args) {
    try {
      const txt = args.map(formatLogArg).join(' ');
      if (txt.includes(APP_NAME)) pushDevLog('INFO', txt);
      else if (txt.trim()) pushHostLog('INFO', txt);
    } catch (e) {}
    return origInfo.apply(this, args);
  };
  console.warn = function (...args) {
    try {
      const txt = args.map(formatLogArg).join(' ');
      const stack = extractStackFromArgs(args);
      if (txt.includes(APP_NAME)) {
        pushDevLog('WARN', txt, { stack });
      } else if (txt.trim()) {
        pushHostLog('WARN', txt, { stack });
      }
    } catch (e) {}
    return origWarn.apply(this, args);
  };
  console.error = function (...args) {
    try {
      const txt = args.map(formatLogArg).join(' ');
      const stack = extractStackFromArgs(args);
      if (txt.includes(APP_NAME)) {
        pushDevLog('ERR', txt, { stack });
      } else if (txt.trim()) {
        pushHostLog('ERR', txt, { stack });
      }
    } catch (e) {}
    return origError.apply(this, args);
  };

  window.addEventListener('error', (ev) => {
    const file = String(ev.filename || '');
    const msg = String(ev.message || '');
    const stackStr = ev.error instanceof Error ? String(ev.error.stack || '') : '';
    const stack = extractStackFromArgs(ev.error ? [ev.error] : []);
    const formatted = `${msg || 'Uncaught Error'}${file ? ` (${file}:${ev.lineno || 0})` : ''}`;
    if (isOwnSource(file) || isOwnSource(msg) || isOwnSource(stackStr)) {
      pushDevLog('ERR', formatted, { stack });
    } else if (msg || file) {
      pushHostLog('ERR', formatted, { stack, source: extractHostSourceLabel(msg, file || stackStr) });
    }
  });
  window.addEventListener('unhandledrejection', (ev) => {
    const msg = formatLogArg(ev.reason);
    const stackStr = ev.reason instanceof Error ? String(ev.reason.stack || '') : '';
    const stack = extractStackFromArgs(ev.reason instanceof Error ? [ev.reason] : []);
    if (isOwnSource(msg) || isOwnSource(stackStr)) {
      pushDevLog('ERR', `UnhandledRejection: ${msg}`, { stack });
    } else if (msg) {
      pushHostLog('ERR', `UnhandledRejection: ${msg}`, { stack, source: extractHostSourceLabel(msg, stackStr) });
    }
  });
}
