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

const DEFAULT_MODEL_BUCKET_KEY = '__default__';
const alertedQuotaKeys = new Set();

function normalizeModelName(model) {
  return String(model || '').trim();
}

function getModelBucketKey(model) {
  const m = normalizeModelName(model);
  return m || DEFAULT_MODEL_BUCKET_KEY;
}

function normalizeWarnPercent(raw, fallback = 0) {
  if (raw === null || raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  if (Number.isNaN(n)) return fallback;
  if (n <= 0) return 0;
  return Math.max(1, Math.min(99, Math.round(n)));
}

function normalizeNullableResetHour(raw) {
  if (raw === null || raw === undefined || raw === '') return null;
  const n = Number(raw);
  if (Number.isNaN(n)) return null;
  return Math.max(0, Math.min(23, Math.floor(n)));
}

function normalizeNullableWarnPercent(raw) {
  if (raw === null || raw === undefined || raw === '') return null;
  const n = Number(raw);
  if (Number.isNaN(n)) return null;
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
    return { dailyCallLimit: 0, dailyTokenLimit: 0, resetHour: 0, warnPercent: 0, models: {} };
  }
  const callLim = Number(raw.dailyCallLimit);
  const tokLim = Number(raw.dailyTokenLimit);
  const rHour = Number(raw.resetHour);
  const models = {};
  if (raw.models && typeof raw.models === 'object' && !Array.isArray(raw.models)) {
    Object.keys(raw.models).forEach((mKey) => {
      const mr = raw.models[mKey];
      const cleanName = normalizeModelName(mKey);
      if (!cleanName || !mr || typeof mr !== 'object') return;
      const mc = Number(mr.dailyCallLimit);
      const mt = Number(mr.dailyTokenLimit);
      const mrh = normalizeNullableResetHour(mr.resetHour);
      const mwp = normalizeNullableWarnPercent(mr.warnPercent);
      const normalized = {
        dailyCallLimit: (!Number.isNaN(mc) && mc > 0) ? Math.round(mc) : 0,
        dailyTokenLimit: (!Number.isNaN(mt) && mt > 0) ? Math.round(mt) : 0,
        resetHour: mrh,
        warnPercent: mwp,
      };
      if (normalized.dailyCallLimit > 0 || normalized.dailyTokenLimit > 0 || normalized.resetHour !== null || normalized.warnPercent !== null) {
        models[cleanName] = normalized;
      }
    });
  }
  return {
    dailyCallLimit: (!Number.isNaN(callLim) && callLim > 0) ? Math.round(callLim) : 0,
    dailyTokenLimit: (!Number.isNaN(tokLim) && tokLim > 0) ? Math.round(tokLim) : 0,
    resetHour: (!Number.isNaN(rHour) && rHour >= 0 && rHour <= 23) ? Math.floor(rHour) : 0,
    warnPercent: normalizeWarnPercent(raw.warnPercent, 0),
    models,
  };
}

export function saveChannelQuotaConfig(channelKey, patch) {
  const key = String(channelKey || '').trim();
  if (!key) return { dailyCallLimit: 0, dailyTokenLimit: 0, resetHour: 0, warnPercent: 0, models: {} };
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
    models: (patch?.models && typeof patch.models === 'object') ? patch.models : cur.models,
  };
  const map = (state.store.settings.apiChannelQuotas = state.store.settings.apiChannelQuotas || {});
  const hasModels = next.models && Object.keys(next.models).length > 0;
  if (next.dailyCallLimit === 0 && next.dailyTokenLimit === 0 && next.resetHour === 0 && next.warnPercent === 0 && !hasModels) {
    delete map[key];
  } else {
    map[key] = hasModels ? next : {
      dailyCallLimit: next.dailyCallLimit,
      dailyTokenLimit: next.dailyTokenLimit,
      resetHour: next.resetHour,
      warnPercent: next.warnPercent,
    };
  }
  saveStore(state.store);
  return next;
}

export function getModelQuotaConfig(channelKey, modelName) {
  const key = String(channelKey || '').trim();
  const model = normalizeModelName(modelName);
  const chCfg = getChannelQuotaConfig(key);
  const mr = (model && chCfg.models?.[model]) ? chCfg.models[model] : null;
  const resetHourOverride = mr ? mr.resetHour : null;
  const warnPercentOverride = mr ? mr.warnPercent : null;
  return {
    channelKey: key,
    model,
    dailyCallLimit: mr ? mr.dailyCallLimit : 0,
    dailyTokenLimit: mr ? mr.dailyTokenLimit : 0,
    resetHour: resetHourOverride !== null ? resetHourOverride : chCfg.resetHour,
    resetHourOverride,
    warnPercent: warnPercentOverride !== null ? warnPercentOverride : chCfg.warnPercent,
    warnPercentOverride,
  };
}

export function saveModelQuotaConfig(channelKey, modelName, patch) {
  const key = String(channelKey || '').trim();
  const model = normalizeModelName(modelName);
  if (!key || !model) return null;
  const chCfg = getChannelQuotaConfig(key);
  const nextModels = Object.assign({}, chCfg.models || {});
  if (patch === null || patch?.remove) {
    delete nextModels[model];
    saveChannelQuotaConfig(key, { models: nextModels });
    return null;
  }
  const cur = nextModels[model] || { dailyCallLimit: 0, dailyTokenLimit: 0, resetHour: null, warnPercent: null };
  const next = {
    dailyCallLimit: patch?.dailyCallLimit !== undefined ? Math.max(0, Math.round(Number(patch.dailyCallLimit) || 0)) : cur.dailyCallLimit,
    dailyTokenLimit: patch?.dailyTokenLimit !== undefined ? Math.max(0, Math.round(Number(patch.dailyTokenLimit) || 0)) : cur.dailyTokenLimit,
    resetHour: patch?.resetHour !== undefined ? normalizeNullableResetHour(patch.resetHour) : cur.resetHour,
    warnPercent: patch?.warnPercent !== undefined ? normalizeNullableWarnPercent(patch.warnPercent) : cur.warnPercent,
  };
  if (next.dailyCallLimit === 0 && next.dailyTokenLimit === 0 && next.resetHour === null && next.warnPercent === null) {
    delete nextModels[model];
  } else {
    nextModels[model] = next;
  }
  saveChannelQuotaConfig(key, { models: nextModels });
  return next;
}

function getChannelBucketForCycle(channelKey, cycleKey) {
  const meta = state.store?.extensions?.aiHistoryMeta;
  return usageByDayCache?.[cycleKey]?.[channelKey]
    || (meta?.todayDate === cycleKey ? meta?.todayByChannel?.[channelKey] : null)
    || null;
}

export function getModelTodayStats(channelKey, modelName) {
  const key = String(channelKey || '').trim();
  const model = normalizeModelName(modelName);
  const bKey = getModelBucketKey(model);
  const mCfg = getModelQuotaConfig(key, model);
  const cycleKey = getChannelCycleKey(mCfg.resetHour);
  const empty = {
    channelKey: key,
    model,
    displayModel: model || '未指定模型',
    cycleKey,
    resetHour: mCfg.resetHour,
    calls: 0,
    tokens: 0,
    errors: 0,
    pluginCalls: 0,
    hostCalls: 0,
    extCalls: 0,
    lastAt: 0,
    quota: mCfg,
  };
  if (!key) return empty;
  const chBucket = getChannelBucketForCycle(key, cycleKey);
  const mBucket = chBucket?.models?.[bKey];
  if (!mBucket || typeof mBucket !== 'object') return empty;
  return Object.assign({}, empty, mBucket, {
    channelKey: key,
    model,
    displayModel: model || '未指定模型',
    cycleKey,
    resetHour: mCfg.resetHour,
    calls: Number(mBucket.calls) || 0,
    tokens: Number(mBucket.tokens) || 0,
    errors: Number(mBucket.errors) || 0,
    pluginCalls: Number(mBucket.pluginCalls) || 0,
    hostCalls: Number(mBucket.hostCalls) || 0,
    extCalls: Number(mBucket.extCalls) || 0,
    lastAt: Number(mBucket.lastAt) || 0,
    quota: mCfg,
  });
}

function collectKnownModelsForChannel(channelKey, chCfg, customDefaultModel = '') {
  const names = new Set();
  if (customDefaultModel) names.add(normalizeModelName(customDefaultModel));
  Object.keys(chCfg?.models || {}).forEach((mn) => {
    const clean = normalizeModelName(mn);
    if (clean) names.add(clean);
  });
  Object.values(usageByDayCache || {}).forEach((dayObj) => {
    const mMap = dayObj?.[channelKey]?.models;
    if (!mMap || typeof mMap !== 'object') return;
    Object.keys(mMap).forEach((mk) => {
      const clean = mk === DEFAULT_MODEL_BUCKET_KEY ? '' : normalizeModelName(mk);
      if (clean) names.add(clean);
    });
  });
  const metaMap = state.store?.extensions?.aiHistoryMeta?.todayByChannel?.[channelKey]?.models;
  if (metaMap && typeof metaMap === 'object') {
    Object.keys(metaMap).forEach((mk) => {
      const clean = mk === DEFAULT_MODEL_BUCKET_KEY ? '' : normalizeModelName(mk);
      if (clean) names.add(clean);
    });
  }
  return Array.from(names);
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
    models: [],
  };
  if (!key) return empty;
  const bucket = getChannelBucketForCycle(key, cycleKey);
  const customApi = key.startsWith(CUSTOM_API_PREFIX)
    ? getCustomApiList().find((a) => `${CUSTOM_API_PREFIX}${a.id}` === key)
    : null;
  const modelNames = collectKnownModelsForChannel(key, q, customApi?.model || '');
  const modelList = modelNames.map((mn) => getModelTodayStats(key, mn))
    .filter((ms) => ms.calls > 0 || ms.tokens > 0 || ms.quota.dailyCallLimit > 0 || ms.quota.dailyTokenLimit > 0 || ms.quota.resetHourOverride !== null || ms.quota.warnPercentOverride !== null || (customApi?.model && ms.model === customApi.model))
    .sort((a, b) => (b.calls - a.calls) || a.displayModel.localeCompare(b.displayModel));

  if (!bucket || typeof bucket !== 'object') {
    return Object.assign({}, empty, { models: modelList });
  }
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
    models: modelList,
  });
}

export function getAllTodayChannelStats() {
  const byKey = new Map();
  const knownKeys = new Set();
  const customByKey = new Map();

  getCustomApiList().forEach((api) => {
    const ck = `${CUSTOM_API_PREFIX}${api.id}`;
    knownKeys.add(ck);
    customByKey.set(ck, api);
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
      models: [],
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
    const customApi = customByKey.get(ck) || null;
    const modelNames = collectKnownModelsForChannel(ck, q, customApi?.model || '');
    const modelList = modelNames.map((mn) => getModelTodayStats(ck, mn))
      .filter((ms) => ms.calls > 0 || ms.tokens > 0 || ms.quota.dailyCallLimit > 0 || ms.quota.dailyTokenLimit > 0 || ms.quota.resetHourOverride !== null || ms.quota.warnPercentOverride !== null || (customApi?.model && ms.model === customApi.model))
      .sort((a, b) => (b.calls - a.calls) || a.displayModel.localeCompare(b.displayModel));
    const hasConfiguredModel = Object.keys(q.models || {}).length > 0;
    if (!prev && !raw.calls && !raw.tokens && q.dailyCallLimit === 0 && q.dailyTokenLimit === 0 && q.resetHour === 0 && q.warnPercent === 0 && !hasConfiguredModel) {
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
      models: modelList,
    });
  });

  return Array.from(byKey.values()).sort((a, b) => {
    if (b.calls !== a.calls) return b.calls - a.calls;
    if (a.isCustom !== b.isCustom) return a.isCustom ? -1 : 1;
    return a.label.localeCompare(b.label);
  });
}

function evaluateLimitPair({ label, calls, tokens, dailyCallLimit, dailyTokenLimit, warnPercent }) {
  if (dailyCallLimit > 0) {
    if (calls >= dailyCallLimit) {
      return { level: 'limit', text: `${label}今日调用已达上限 (${calls}/${dailyCallLimit} 次)` };
    }
  }
  if (dailyTokenLimit > 0) {
    if (tokens >= dailyTokenLimit) {
      return { level: 'limit', text: `${label}今日 Token 已达软上限 (${tokens}/${dailyTokenLimit})` };
    }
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

export function checkQuotaAlert({ channelKey, labelFallback = '', model = '', consume = false } = {}) {
  const key = String(channelKey || '').trim();
  if (!key) return null;
  const chCfg = getChannelQuotaConfig(key);
  const chStats = getChannelTodayStats(key);
  const chName = labelFallback || chStats.label || key;
  const cleanModel = normalizeModelName(model);

  const candidates = [];
  if (cleanModel) {
    const mStats = getModelTodayStats(key, cleanModel);
    const mq = mStats.quota;
    if (mq.dailyCallLimit > 0 || mq.dailyTokenLimit > 0) {
      const mHit = evaluateLimitPair({
        label: `渠道「${chName}」模型「${cleanModel}」`,
        calls: mStats.calls,
        tokens: mStats.tokens,
        dailyCallLimit: mq.dailyCallLimit,
        dailyTokenLimit: mq.dailyTokenLimit,
        warnPercent: mq.warnPercent,
      });
      if (mHit) {
        candidates.push({
          ...mHit,
          scope: 'model',
          channelKey: key,
          model: cleanModel,
          cycleKey: mStats.cycleKey,
        });
      }
    }
  }
  if (chCfg.dailyCallLimit > 0 || chCfg.dailyTokenLimit > 0) {
    const cHit = evaluateLimitPair({
      label: `渠道「${chName}」`,
      calls: chStats.calls,
      tokens: chStats.tokens,
      dailyCallLimit: chCfg.dailyCallLimit,
      dailyTokenLimit: chCfg.dailyTokenLimit,
      warnPercent: chCfg.warnPercent,
    });
    if (cHit) {
      candidates.push({
        ...cHit,
        scope: 'channel',
        channelKey: key,
        model: '',
        cycleKey: chStats.cycleKey,
      });
    }
  }

  for (let i = 0; i < candidates.length; i++) {
    const cand = candidates[i];
    if (!consume) return cand;
    const dedupeKey = `${cand.scope}::${cand.channelKey}::${cand.model}::${cand.cycleKey}::${cand.level}`;
    if (!alertedQuotaKeys.has(dedupeKey)) {
      alertedQuotaKeys.add(dedupeKey);
      return cand;
    }
  }
  return null;
}

export function getChannelQuotaWarningText(channelKey, labelFallback = '', model = '', opts = {}) {
  const hit = checkQuotaAlert({
    channelKey,
    labelFallback,
    model,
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

function incrementUsageBucket({ channelKey, label, model = '', originKind = 'plugin', status = 'ok', totalTokens = 0, ts = Date.now() }) {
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
    models: {},
  };
  if (label) b.label = label;
  b.calls = (Number(b.calls) || 0) + 1;
  b.tokens = (Number(b.tokens) || 0) + tok;
  if (status === 'error') b.errors = (Number(b.errors) || 0) + 1;
  if (originKind === 'host') b.hostCalls = (Number(b.hostCalls) || 0) + 1;
  else if (originKind === 'ext') b.extCalls = (Number(b.extCalls) || 0) + 1;
  else b.pluginCalls = (Number(b.pluginCalls) || 0) + 1;
  b.lastAt = ts;
  if (!b.models || typeof b.models !== 'object') b.models = {};
  usageByDayCache[date][channelKey] = b;

  const cleanModel = normalizeModelName(model);
  const mKey = getModelBucketKey(cleanModel);
  const mCfg = getModelQuotaConfig(channelKey, cleanModel);
  const mDate = getChannelCycleKey(mCfg.resetHour, ts);
  if (!usageByDayCache[mDate] || typeof usageByDayCache[mDate] !== 'object') usageByDayCache[mDate] = {};
  const mbParent = usageByDayCache[mDate][channelKey] || {
    label: label || channelKey,
    calls: 0,
    tokens: 0,
    errors: 0,
    pluginCalls: 0,
    hostCalls: 0,
    extCalls: 0,
    lastAt: 0,
    models: {},
  };
  if (!mbParent.models || typeof mbParent.models !== 'object') mbParent.models = {};
  const mb = mbParent.models[mKey] || {
    model: cleanModel,
    calls: 0,
    tokens: 0,
    errors: 0,
    pluginCalls: 0,
    hostCalls: 0,
    extCalls: 0,
    lastAt: 0,
  };
  mb.model = cleanModel;
  mb.calls = (Number(mb.calls) || 0) + 1;
  mb.tokens = (Number(mb.tokens) || 0) + tok;
  if (status === 'error') mb.errors = (Number(mb.errors) || 0) + 1;
  if (originKind === 'host') mb.hostCalls = (Number(mb.hostCalls) || 0) + 1;
  else if (originKind === 'ext') mb.extCalls = (Number(mb.extCalls) || 0) + 1;
  else mb.pluginCalls = (Number(mb.pluginCalls) || 0) + 1;
  mb.lastAt = ts;
  mbParent.models[mKey] = mb;
  usageByDayCache[mDate][channelKey] = mbParent;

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

export function recordChannelUsage({ channelKey, label, model = '', originKind = 'host', status = 'ok', totalTokens = 0, ts = Date.now() }) {
  if (!channelKey) return;
  ensureAiHistoryLoaded(false).then((list) => {
    incrementUsageBucket({ channelKey, label, model, originKind, status, totalTokens, ts });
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
      model: entry?.model || '',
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
