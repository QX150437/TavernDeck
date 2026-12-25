import { genId, logWarn } from './utils.js';
import {
  state, saveStore, readBackendJsonFile, writeBackendJsonFile, deleteBackendJsonFile,
} from './store.js';
import { redactSecrets } from './api-manager.js';

const AI_HISTORY_FILE = 'taverndeck_ai_history.json';
const AI_HISTORY_LS_KEY = 'TavernDeck_aiUsageHistory_v1';

let historyCache = null;
let historyLoaded = false;
let historyLoading = null;
let writeChain = Promise.resolve();

function getTodayDateStr(ts = Date.now()) {
  const d = new Date(ts);
  const pad = (n) => (n < 10 ? `0${n}` : String(n));
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function estimateTokens(text) {
  const s = String(text || '');
  if (!s) return 0;
  let cjk = 0;
  for (let i = 0; i < s.length; i++) {
    if (s.charCodeAt(i) > 0x7f) cjk++;
  }
  const ascii = s.length - cjk;
  return Math.max(1, Math.round(cjk * 0.9 + ascii * 0.28));
}

export function getAiQuotaConfig() {
  const raw = state.store?.settings?.aiQuota || {};
  const callLim = Number(raw.dailyCallLimit);
  const tokLim = Number(raw.dailyTokenLimit);
  return {
    dailyCallLimit: (!Number.isNaN(callLim) && callLim > 0) ? Math.round(callLim) : 0,
    dailyTokenLimit: (!Number.isNaN(tokLim) && tokLim > 0) ? Math.round(tokLim) : 0,
  };
}

export function saveAiQuotaConfig(patch) {
  const cur = getAiQuotaConfig();
  state.store.settings.aiQuota = {
    dailyCallLimit: patch?.dailyCallLimit !== undefined ? Math.max(0, Math.round(Number(patch.dailyCallLimit) || 0)) : cur.dailyCallLimit,
    dailyTokenLimit: patch?.dailyTokenLimit !== undefined ? Math.max(0, Math.round(Number(patch.dailyTokenLimit) || 0)) : cur.dailyTokenLimit,
  };
  saveStore(state.store);
  return state.store.settings.aiQuota;
}

export function getTodayQuotaStats() {
  const today = getTodayDateStr();
  if (Array.isArray(historyCache)) {
    let calls = 0;
    let tokens = 0;
    for (let i = 0; i < historyCache.length; i++) {
      const r = historyCache[i];
      if (!r || r.date !== today) continue;
      calls++;
      tokens += Number(r.totalTokens) || 0;
    }
    return { date: today, calls, tokens };
  }
  const meta = state.store?.extensions?.aiHistoryMeta;
  if (meta && meta.todayDate === today) {
    return {
      date: today,
      calls: Number(meta.todayCalls) || 0,
      tokens: Number(meta.todayTokens) || 0,
    };
  }
  return { date: today, calls: 0, tokens: 0 };
}

export function getAiQuotaWarningText() {
  const q = getAiQuotaConfig();
  if (!q.dailyCallLimit && !q.dailyTokenLimit) return '';
  const stats = getTodayQuotaStats();
  if (q.dailyCallLimit > 0 && stats.calls >= q.dailyCallLimit) {
    return `今日插件 AI 调用已达上限 (${stats.calls}/${q.dailyCallLimit} 次)`;
  }
  if (q.dailyTokenLimit > 0 && stats.tokens >= q.dailyTokenLimit) {
    return `今日插件 AI Token 已达软上限 (${stats.tokens}/${q.dailyTokenLimit})`;
  }
  return '';
}

function normalizeRecord(raw) {
  if (!raw || typeof raw !== 'object' || !raw.id) return null;
  const ts = Number(raw.ts) || Date.now();
  return {
    id: String(raw.id),
    ts,
    date: typeof raw.date === 'string' && raw.date ? raw.date : getTodayDateStr(ts),
    source: String(raw.source || 'preset'),
    targetName: String(raw.targetName || ''),
    scopeType: String(raw.scopeType || ''),
    apiName: String(raw.apiName || '跟随酒馆'),
    model: String(raw.model || ''),
    durationMs: Math.max(0, Math.round(Number(raw.durationMs) || 0)),
    status: ['ok', 'error', 'abort'].includes(raw.status) ? raw.status : 'ok',
    promptTokens: Math.max(0, Math.round(Number(raw.promptTokens) || 0)),
    completionTokens: Math.max(0, Math.round(Number(raw.completionTokens) || 0)),
    totalTokens: Math.max(0, Math.round(Number(raw.totalTokens) || 0)),
    resultCount: Math.max(0, Math.round(Number(raw.resultCount) || 0)),
    summary: typeof raw.summary === 'string' ? raw.summary : '',
    errorText: typeof raw.errorText === 'string' ? redactSecrets(raw.errorText) : '',
    rawReply: typeof raw.rawReply === 'string' ? redactSecrets(raw.rawReply) : '',
    recoverable: !!raw.recoverable && !!(raw.recoveryPayload && Array.isArray(raw.recoveryPayload.results) && raw.recoveryPayload.results.length > 0),
    recoveryPayload: raw.recoveryPayload && typeof raw.recoveryPayload === 'object' ? raw.recoveryPayload : null,
  };
}

function syncHistoryMeta(list) {
  const today = getTodayDateStr();
  let todayCalls = 0;
  let todayTokens = 0;
  for (let i = 0; i < list.length; i++) {
    if (list[i].date === today) {
      todayCalls++;
      todayTokens += Number(list[i].totalTokens) || 0;
    }
  }
  const ext = (state.store.extensions = state.store.extensions || {});
  const prev = ext.aiHistoryMeta || {};
  ext.aiHistoryMeta = {
    fileName: prev.fileName || AI_HISTORY_FILE,
    bytes: prev.bytes || 0,
    count: list.length,
    todayDate: today,
    todayCalls,
    todayTokens,
    updatedAt: Date.now(),
  };
}

export async function ensureAiHistoryLoaded(force = false) {
  if (historyLoaded && !force && Array.isArray(historyCache)) return historyCache;
  if (historyLoading && !force) return historyLoading;

  historyLoading = (async () => {
    try {
      const meta = state.store?.extensions?.aiHistoryMeta || null;
      let doc = null;
      try {
        doc = await readBackendJsonFile(AI_HISTORY_FILE, meta?.fileName || '');
      } catch (e) {
        doc = null;
      }
      if (!doc && typeof localStorage !== 'undefined') {
        try {
          const raw = localStorage.getItem(AI_HISTORY_LS_KEY);
          if (raw) doc = JSON.parse(raw);
        } catch (e) {}
      }
      const arr = Array.isArray(doc?.records) ? doc.records : (Array.isArray(doc) ? doc : []);
      historyCache = arr.map(normalizeRecord).filter(Boolean).sort((a, b) => b.ts - a.ts);
      historyLoaded = true;
      return historyCache;
    } catch (e) {
      logWarn('读取插件 AI 调用记录失败', e);
      historyCache = Array.isArray(historyCache) ? historyCache : [];
      historyLoaded = true;
      return historyCache;
    } finally {
      historyLoading = null;
    }
  })();
  return historyLoading;
}

export function getAiHistoryListSync() {
  return Array.isArray(historyCache) ? historyCache : [];
}

async function persistHistoryList(list) {
  historyCache = list;
  historyLoaded = true;
  syncHistoryMeta(list);

  const payload = {
    app: 'TavernDeck',
    type: 'ai_usage_history',
    version: 1,
    records: list,
    updatedAt: Date.now(),
  };

  const task = writeChain.then(async () => {
    const ext = (state.store.extensions = state.store.extensions || {});
    const prevMeta = ext.aiHistoryMeta || null;
    let savedToBackend = false;
    try {
      const res = await writeBackendJsonFile(AI_HISTORY_FILE, payload, { prevFileName: prevMeta?.fileName || '' });
      if (res?.fileName) {
        ext.aiHistoryMeta.fileName = res.fileName;
        ext.aiHistoryMeta.bytes = Number(res.bytes) || 0;
        saveStore(state.store, { silent: true });
        savedToBackend = true;
      }
    } catch (e) {
      logWarn('写入插件 AI 调用记录到后端失败，降级使用本地缓存', e);
    }
    if (!savedToBackend && typeof localStorage !== 'undefined') {
      try {
        localStorage.setItem(AI_HISTORY_LS_KEY, JSON.stringify(payload));
        saveStore(state.store, { silent: true });
      } catch (e) {
        logWarn('写入本地 AI 调用记录缓存失败（可能已达浏览器配额）', e);
      }
    }
  });
  writeChain = task.catch(() => {});
  return task;
}

export function recordAiCall(entry) {
  const ts = Date.now();
  const promptTokens = Number(entry?.promptTokens) || 0;
  const completionTokens = Number(entry?.completionTokens) || 0;
  const rec = normalizeRecord({
    id: `ai_${genId()}`,
    ts,
    date: getTodayDateStr(ts),
    source: entry?.source || 'preset',
    targetName: entry?.targetName || '',
    scopeType: entry?.scopeType || '',
    apiName: entry?.apiName || '跟随酒馆',
    model: entry?.model || '',
    durationMs: entry?.durationMs || 0,
    status: entry?.status || 'ok',
    promptTokens,
    completionTokens,
    totalTokens: Number(entry?.totalTokens) || (promptTokens + completionTokens),
    resultCount: Number(entry?.resultCount) || 0,
    summary: entry?.summary || '',
    errorText: entry?.errorText || '',
    rawReply: entry?.rawReply || '',
    recoverable: !!entry?.recoverable,
    recoveryPayload: entry?.recoveryPayload || null,
  });
  if (!rec) return;

  ensureAiHistoryLoaded(false).then((list) => {
    const next = [rec, ...list];
    return persistHistoryList(next);
  }).catch(() => {});
}

export async function deleteAiHistoryItem(id) {
  const list = await ensureAiHistoryLoaded(false);
  const next = list.filter((x) => x.id !== id);
  if (next.length === list.length) return false;
  await persistHistoryList(next);
  return true;
}

export async function clearAiHistoryErrors() {
  const list = await ensureAiHistoryLoaded(false);
  const next = list.filter((x) => x.status === 'ok');
  const removed = list.length - next.length;
  if (removed > 0) await persistHistoryList(next);
  return removed;
}

export async function clearAllAiHistory() {
  const prevMeta = state.store?.extensions?.aiHistoryMeta || null;
  await deleteBackendJsonFile(AI_HISTORY_FILE, prevMeta?.fileName || '').catch(() => {});
  if (typeof localStorage !== 'undefined') {
    try { localStorage.removeItem(AI_HISTORY_LS_KEY); } catch (e) {}
  }
  historyCache = [];
  historyLoaded = true;
  if (state.store?.extensions?.aiHistoryMeta) {
    delete state.store.extensions.aiHistoryMeta;
    saveStore(state.store, { silent: true });
  }
  return true;
}
