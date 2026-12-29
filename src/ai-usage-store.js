import { genId, logWarn } from './utils.js';
import {
  state, saveStore, readBackendJsonFile, writeBackendJsonFile, deleteBackendJsonFile,
} from './store.js';
import { CUSTOM_API_PREFIX, getCustomApiList, redactSecrets } from './api-manager.js';

const AI_HISTORY_FILE = 'taverndeck_ai_history.json';
const AI_HISTORY_LS_KEY = 'TavernDeck_aiUsageHistory_v1';
const MAX_USAGE_DAYS = 35;

let historyCache = null;
let usageByDayCache = null;
let historyLoaded = false;
let historyLoading = null;
let writeChain = Promise.resolve();

function getTodayDateStr(ts = Date.now()) {
  const d = new Date(ts);
  const pad = (n) => (n < 10 ? `0${n}` : String(n));
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function getChannelCycleKey(resetHour = 0, ts = Date.now()) {
  const h = Math.max(0, Math.min(23, Math.floor(Number(resetHour) || 0)));
  const shifted = h > 0 ? (Number(ts) - h * 3600000) : Number(ts);
  return getTodayDateStr(shifted);
}

const alertedQuotaKeys = new Set();

function normalizeWarnPercent(raw, fallback = 0) {
  if (raw === null || raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  if (Number.isNaN(n)) return fallback;
  if (n <= 0) return 0;
  return Math.max(1, Math.min(99, Math.round(n)));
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

export function normalizeChannelEndpoint(rawUrl) {
  const raw = String(rawUrl || '').trim();
  if (!raw) return '';
  try {
    const u = new URL(raw, typeof window !== 'undefined' ? window.location.origin : 'http://localhost');
    const path = u.pathname
      .replace(/\/+$/, '')
      .replace(/\/(?:chat\/completions|completions|messages|models)$/i, '')
      .replace(/\/v\d+(?:beta)?$/i, '')
      .replace(/\/openai$/i, '')
      .replace(/\/+$/, '');
    return `${u.host.toLowerCase()}${path.toLowerCase()}`;
  } catch (e) {
    return raw.toLowerCase().replace(/^https?:\/\//, '').split('?')[0].replace(/\/+$/, '');
  }
}

export function resolveChannelInfo({ apiId = '', url = '', bodyMeta = null, isMainChat = false } = {}) {
  const customList = getCustomApiList();
  if (apiId) {
    const hit = customList.find((x) => x.id === apiId);
    if (hit) {
      return { channelKey: `${CUSTOM_API_PREFIX}${hit.id}`, label: hit.name, apiId: hit.id, isCustom: true };
    }
  }

  const candUrls = [bodyMeta?.reverse_proxy, bodyMeta?.custom_url, url].filter(Boolean);
  for (let i = 0; i < candUrls.length; i++) {
    const normCand = normalizeChannelEndpoint(candUrls[i]);
    if (!normCand) continue;
    const hit = customList.find((api) => {
      const normApi = normalizeChannelEndpoint(api.baseUrl);
      if (!normApi) return false;
      return normCand === normApi || normCand.startsWith(`${normApi}/`) || normApi.startsWith(`${normCand}/`);
    });
    if (hit) {
      return { channelKey: `${CUSTOM_API_PREFIX}${hit.id}`, label: hit.name, apiId: hit.id, isCustom: true };
    }
  }

  if (isMainChat) {
    const src = String(bodyMeta?.source || '').trim().toLowerCase() || 'tavern';
    const labelMap = {
      openai: '酒馆(OpenAI)',
      claude: '酒馆(Claude)',
      makersuite: '酒馆(Gemini)',
      vertexai: '酒馆(Vertex)',
      openrouter: '酒馆(OpenRouter)',
      deepseek: '酒馆(DeepSeek)',
      custom: '酒馆(自定义)',
      tavern: '酒馆当前连接',
    };
    return {
      channelKey: `host:${src}`,
      label: labelMap[src] || `酒馆(${src})`,
      apiId: '',
      isCustom: false,
    };
  }

  const fallbackUrl = candUrls[0] || '';
  if (fallbackUrl) {
    try {
      const u = new URL(fallbackUrl, typeof window !== 'undefined' ? window.location.origin : 'http://localhost');
      const host = u.host.toLowerCase();
      return { channelKey: `ext:${host}`, label: `外部(${host})`, apiId: '', isCustom: false };
    } catch (e) {}
  }
  return { channelKey: 'host:tavern', label: '酒馆当前连接', apiId: '', isCustom: false };
}

export function getChannelQuotaConfig(channelKey) {
  const key = String(channelKey || '').trim();
  const raw = key ? state.store?.settings?.apiChannelQuotas?.[key] : null;
  if (!raw || typeof raw !== 'object') {
    return { dailyCallLimit: 0, dailyTokenLimit: 0, resetHour: 0, warnPercent: 0 };
  }
  const callLim = Number(raw.dailyCallLimit);
  const tokLim = Number(raw.dailyTokenLimit);
  const rHour = Number(raw.resetHour);
  return {
    dailyCallLimit: (!Number.isNaN(callLim) && callLim > 0) ? Math.round(callLim) : 0,
    dailyTokenLimit: (!Number.isNaN(tokLim) && tokLim > 0) ? Math.round(tokLim) : 0,
    resetHour: (!Number.isNaN(rHour) && rHour >= 0 && rHour <= 23) ? Math.floor(rHour) : 0,
    warnPercent: normalizeWarnPercent(raw.warnPercent, 0),
  };
}

export function saveChannelQuotaConfig(channelKey, patch) {
  const key = String(channelKey || '').trim();
  if (!key) return { dailyCallLimit: 0, dailyTokenLimit: 0, resetHour: 0, warnPercent: 0 };
  const cur = getChannelQuotaConfig(key);
  const nextReset = patch?.resetHour !== undefined
    ? Math.max(0, Math.min(23, Math.floor(Number(patch.resetHour) || 0)))
    : cur.resetHour;
  const nextWarn = patch?.warnPercent !== undefined
    ? normalizeWarnPercent(patch.warnPercent, 0)
    : cur.warnPercent;
  const next = {
    dailyCallLimit: patch?.dailyCallLimit !== undefined ? Math.max(0, Math.round(Number(patch.dailyCallLimit) || 0)) : cur.dailyCallLimit,
    dailyTokenLimit: patch?.dailyTokenLimit !== undefined ? Math.max(0, Math.round(Number(patch.dailyTokenLimit) || 0)) : cur.dailyTokenLimit,
    resetHour: nextReset,
    warnPercent: nextWarn,
  };
  const map = (state.store.settings.apiChannelQuotas = state.store.settings.apiChannelQuotas || {});
  if (next.dailyCallLimit === 0 && next.dailyTokenLimit === 0 && next.resetHour === 0 && next.warnPercent === 0) {
    delete map[key];
  } else {
    map[key] = next;
  }
  saveStore(state.store);
  return next;
}

function getChannelBucketForCycle(channelKey, cycleKey) {
  const meta = state.store?.extensions?.aiHistoryMeta;
  return usageByDayCache?.[cycleKey]?.[channelKey]
    || (meta?.todayDate === cycleKey ? meta?.todayByChannel?.[channelKey] : null)
    || null;
}

export function getChannelTodayStats(channelKey) {
  const key = String(channelKey || '').trim();
  const q = getChannelQuotaConfig(key);
  const cycleKey = getChannelCycleKey(q.resetHour);
  const empty = {
    date: cycleKey,
    cycleKey,
    resetHour: q.resetHour,
    channelKey: key,
    label: '',
    calls: 0,
    tokens: 0,
    errors: 0,
    pluginCalls: 0,
    hostCalls: 0,
    extCalls: 0,
    lastAt: 0,
  };
  if (!key) return empty;
  const bucket = getChannelBucketForCycle(key, cycleKey);
  if (!bucket || typeof bucket !== 'object') return empty;
  return Object.assign({}, empty, bucket, {
    date: cycleKey,
    cycleKey,
    resetHour: q.resetHour,
    channelKey: key,
    calls: Number(bucket.calls) || 0,
    tokens: Number(bucket.tokens) || 0,
    errors: Number(bucket.errors) || 0,
    pluginCalls: Number(bucket.pluginCalls) || 0,
    hostCalls: Number(bucket.hostCalls) || 0,
    extCalls: Number(bucket.extCalls) || 0,
    lastAt: Number(bucket.lastAt) || 0,
  });
}

export function getAllTodayChannelStats() {
  const byKey = new Map();
  const knownKeys = new Set();

  getCustomApiList().forEach((api) => {
    const ck = `${CUSTOM_API_PREFIX}${api.id}`;
    knownKeys.add(ck);
    byKey.set(ck, {
      channelKey: ck,
      label: api.name,
      isCustom: true,
      calls: 0,
      tokens: 0,
      errors: 0,
      pluginCalls: 0,
      hostCalls: 0,
      extCalls: 0,
      lastAt: 0,
      quota: getChannelQuotaConfig(ck),
    });
  });

  Object.keys(state.store?.settings?.apiChannelQuotas || {}).forEach((ck) => knownKeys.add(ck));
  Object.values(usageByDayCache || {}).forEach((dayObj) => {
    if (dayObj && typeof dayObj === 'object') Object.keys(dayObj).forEach((ck) => knownKeys.add(ck));
  });
  const metaMap = state.store?.extensions?.aiHistoryMeta?.todayByChannel;
  if (metaMap && typeof metaMap === 'object') {
    Object.keys(metaMap).forEach((ck) => knownKeys.add(ck));
  }

  knownKeys.forEach((ck) => {
    const prev = byKey.get(ck);
    const q = prev?.quota || getChannelQuotaConfig(ck);
    const cycleKey = getChannelCycleKey(q.resetHour);
    const raw = getChannelBucketForCycle(ck, cycleKey) || {};
    if (!prev && !raw.calls && !raw.tokens && q.dailyCallLimit === 0 && q.dailyTokenLimit === 0 && q.resetHour === 0 && q.warnPercent === 0) {
      return;
    }
    byKey.set(ck, {
      channelKey: ck,
      label: prev?.label || raw.label || ck,
      isCustom: !!prev?.isCustom || ck.startsWith(CUSTOM_API_PREFIX),
      resetHour: q.resetHour,
      cycleKey,
      calls: Number(raw.calls) || 0,
      tokens: Number(raw.tokens) || 0,
      errors: Number(raw.errors) || 0,
      pluginCalls: Number(raw.pluginCalls) || 0,
      hostCalls: Number(raw.hostCalls) || 0,
      extCalls: Number(raw.extCalls) || 0,
      lastAt: Number(raw.lastAt) || 0,
      quota: q,
    });
  });

  return Array.from(byKey.values()).sort((a, b) => {
    if (b.calls !== a.calls) return b.calls - a.calls;
    if (a.isCustom !== b.isCustom) return a.isCustom ? -1 : 1;
    return a.label.localeCompare(b.label);
  });
}

function evaluateLimitPair({ label, calls, tokens, dailyCallLimit, dailyTokenLimit, warnPercent }) {
  if (dailyCallLimit > 0 && calls >= dailyCallLimit) {
    return { level: 'limit', text: `${label}今日调用已达上限 (${calls}/${dailyCallLimit} 次)` };
  }
  if (dailyTokenLimit > 0 && tokens >= dailyTokenLimit) {
    return { level: 'limit', text: `${label}今日 Token 已达软上限 (${tokens}/${dailyTokenLimit})` };
  }
  if (warnPercent > 0) {
    if (dailyCallLimit > 0 && calls >= Math.ceil((dailyCallLimit * warnPercent) / 100)) {
      return { level: 'warn', text: `${label}今日调用已达 ${warnPercent}% 预警阈值 (${calls}/${dailyCallLimit} 次)` };
    }
    if (dailyTokenLimit > 0 && tokens >= Math.ceil((dailyTokenLimit * warnPercent) / 100)) {
      return { level: 'warn', text: `${label}今日 Token 已达 ${warnPercent}% 预警阈值 (${tokens}/${dailyTokenLimit})` };
    }
  }
  return null;
}

export function checkQuotaAlert({ channelKey, labelFallback = '', consume = false } = {}) {
  const key = String(channelKey || '').trim();
  if (!key) return null;
  const chCfg = getChannelQuotaConfig(key);
  if (!chCfg.dailyCallLimit && !chCfg.dailyTokenLimit) return null;
  const chStats = getChannelTodayStats(key);
  const chName = labelFallback || chStats.label || key;
  const hit = evaluateLimitPair({
    label: `渠道「${chName}」`,
    calls: chStats.calls,
    tokens: chStats.tokens,
    dailyCallLimit: chCfg.dailyCallLimit,
    dailyTokenLimit: chCfg.dailyTokenLimit,
    warnPercent: chCfg.warnPercent,
  });
  if (!hit) return null;
  if (!consume) return { ...hit, channelKey: key, cycleKey: chStats.cycleKey };
  const dedupeKey = `channel::${key}::${chStats.cycleKey}::${hit.level}`;
  if (alertedQuotaKeys.has(dedupeKey)) return null;
  alertedQuotaKeys.add(dedupeKey);
  return { ...hit, channelKey: key, cycleKey: chStats.cycleKey };
}

export function getChannelQuotaWarningText(channelKey, labelFallback = '', opts = {}) {
  const hit = checkQuotaAlert({
    channelKey,
    labelFallback,
    consume: !!opts?.consume,
  });
  return hit ? hit.text : '';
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
    channelKey: String(raw.channelKey || ''),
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
    recoverable: !!raw.recoverable && !!(
      raw.recoveryPayload
      && typeof raw.recoveryPayload === 'object'
      && (
        (Array.isArray(raw.recoveryPayload.results) && raw.recoveryPayload.results.length > 0)
        || raw.recoveryPayload.type === 'tagRepair'
        || raw.recoveryPayload.type === 'mvuAiUpdate'
        || raw.recoveryPayload.type === 'personaAiEdit'
        || (raw.recoveryPayload.type === 'aiGroupPlan' && Array.isArray(raw.recoveryPayload.groups) && raw.recoveryPayload.groups.length > 0)
      )
    ),
    recoveryPayload: raw.recoveryPayload && typeof raw.recoveryPayload === 'object' ? raw.recoveryPayload : null,
  };
}

function pruneUsageDays(usageMap) {
  const keys = Object.keys(usageMap || {}).sort();
  if (keys.length <= MAX_USAGE_DAYS) return usageMap;
  const keep = keys.slice(-MAX_USAGE_DAYS);
  const next = {};
  keep.forEach((k) => { next[k] = usageMap[k]; });
  return next;
}

function syncHistoryMeta(list, usageMap) {
  const today = getTodayDateStr();
  const todayByChannel = usageMap && usageMap[today] && typeof usageMap[today] === 'object'
    ? JSON.parse(JSON.stringify(usageMap[today]))
    : {};
  let todayCalls = 0;
  let todayTokens = 0;
  Object.values(todayByChannel).forEach((b) => {
    todayCalls += Number(b?.calls) || 0;
    todayTokens += Number(b?.tokens) || 0;
  });
  const ext = (state.store.extensions = state.store.extensions || {});
  const prev = ext.aiHistoryMeta || {};
  ext.aiHistoryMeta = {
    fileName: prev.fileName || AI_HISTORY_FILE,
    bytes: prev.bytes || 0,
    count: list.length,
    todayDate: today,
    todayCalls,
    todayTokens,
    todayByChannel,
    updatedAt: Date.now(),
  };
}

function incrementUsageBucket({ channelKey, label, originKind = 'plugin', status = 'ok', totalTokens = 0, ts = Date.now() }) {
  if (!channelKey) return;
  const tok = Math.max(0, Math.round(Number(totalTokens) || 0));
  const q = getChannelQuotaConfig(channelKey);
  const date = getChannelCycleKey(q.resetHour, ts);
  if (!usageByDayCache || typeof usageByDayCache !== 'object') usageByDayCache = {};
  if (!usageByDayCache[date] || typeof usageByDayCache[date] !== 'object') usageByDayCache[date] = {};
  const b = usageByDayCache[date][channelKey] || {
    label: label || channelKey,
    calls: 0,
    tokens: 0,
    errors: 0,
    pluginCalls: 0,
    hostCalls: 0,
    extCalls: 0,
    lastAt: 0,
  };
  if (label) b.label = label;
  b.calls = (Number(b.calls) || 0) + 1;
  b.tokens = (Number(b.tokens) || 0) + tok;
  if (status === 'error') b.errors = (Number(b.errors) || 0) + 1;
  if (originKind === 'host') b.hostCalls = (Number(b.hostCalls) || 0) + 1;
  else if (originKind === 'ext') b.extCalls = (Number(b.extCalls) || 0) + 1;
  else b.pluginCalls = (Number(b.pluginCalls) || 0) + 1;
  b.lastAt = ts;
  usageByDayCache[date][channelKey] = b;
  usageByDayCache = pruneUsageDays(usageByDayCache);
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
      usageByDayCache = (doc && doc.usageByDay && typeof doc.usageByDay === 'object' && !Array.isArray(doc.usageByDay))
        ? pruneUsageDays(doc.usageByDay)
        : {};
      historyLoaded = true;
      return historyCache;
    } catch (e) {
      logWarn('读取插件 AI 调用记录失败', e);
      historyCache = Array.isArray(historyCache) ? historyCache : [];
      usageByDayCache = usageByDayCache && typeof usageByDayCache === 'object' ? usageByDayCache : {};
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

async function persistHistoryState(list) {
  historyCache = list;
  usageByDayCache = usageByDayCache && typeof usageByDayCache === 'object' ? pruneUsageDays(usageByDayCache) : {};
  historyLoaded = true;
  syncHistoryMeta(list, usageByDayCache);

  const payload = {
    app: 'TavernDeck',
    type: 'ai_usage_history',
    version: 2,
    records: list,
    usageByDay: usageByDayCache,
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

export function recordChannelUsage({ channelKey, label, originKind = 'host', status = 'ok', totalTokens = 0, ts = Date.now() }) {
  if (!channelKey) return;
  ensureAiHistoryLoaded(false).then((list) => {
    incrementUsageBucket({ channelKey, label, originKind, status, totalTokens, ts });
    return persistHistoryState(list);
  }).catch(() => {});
}

export function recordAiCall(entry) {
  const ts = Date.now();
  const promptTokens = Number(entry?.promptTokens) || 0;
  const completionTokens = Number(entry?.completionTokens) || 0;
  const totalTokens = Number(entry?.totalTokens) || (promptTokens + completionTokens);
  const channelKey = String(entry?.channelKey || '').trim() || (entry?.apiId ? `${CUSTOM_API_PREFIX}${entry.apiId}` : 'host:tavern');
  const rec = normalizeRecord({
    id: `ai_${genId()}`,
    ts,
    date: getTodayDateStr(ts),
    source: entry?.source || 'preset',
    targetName: entry?.targetName || '',
    scopeType: entry?.scopeType || '',
    channelKey,
    apiName: entry?.apiName || '跟随酒馆',
    model: entry?.model || '',
    durationMs: entry?.durationMs || 0,
    status: entry?.status || 'ok',
    promptTokens,
    completionTokens,
    totalTokens,
    resultCount: Number(entry?.resultCount) || 0,
    summary: entry?.summary || '',
    errorText: entry?.errorText || '',
    rawReply: entry?.rawReply || '',
    recoverable: !!entry?.recoverable,
    recoveryPayload: entry?.recoveryPayload || null,
  });
  if (!rec) return;

  ensureAiHistoryLoaded(false).then((list) => {
    incrementUsageBucket({
      channelKey,
      label: entry?.apiName || '跟随酒馆',
      originKind: 'plugin',
      status: rec.status,
      totalTokens,
      ts,
    });
    const next = [rec, ...list];
    return persistHistoryState(next);
  }).catch(() => {});
}

export async function deleteAiHistoryItem(id) {
  const list = await ensureAiHistoryLoaded(false);
  const next = list.filter((x) => x.id !== id);
  if (next.length === list.length) return false;
  await persistHistoryState(next);
  return true;
}

export async function deleteAiHistoryItemsBatch(ids) {
  const idSet = new Set(Array.isArray(ids) ? ids : []);
  if (idSet.size === 0) return 0;
  const list = await ensureAiHistoryLoaded(false);
  const next = list.filter((x) => !idSet.has(x.id));
  const removed = list.length - next.length;
  if (removed > 0) await persistHistoryState(next);
  return removed;
}

export async function clearAiHistoryErrors() {
  const list = await ensureAiHistoryLoaded(false);
  const next = list.filter((x) => x.status === 'ok');
  const removed = list.length - next.length;
  if (removed > 0) await persistHistoryState(next);
  return removed;
}

export async function clearAllAiHistory() {
  await ensureAiHistoryLoaded(false);
  historyCache = [];
  await persistHistoryState([]);
  return true;
}
