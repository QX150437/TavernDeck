import {
  STORAGE_KEY,
  getST, getTTStore, hasTH, callTH, notify, logWarn,
} from './utils.js';
import { pushDevLog } from './dev-tools.js';

export const SNAPSHOT_PAYLOADS_STORAGE_KEY = 'TavernDeck_snapshotPayloads_v1';
export const TT_STORE_PREFIX = 'ttstore::';

let backendCtx = {
  getStore: () => null,
  saveStore: () => {},
};

export function configureStorageBackend(ctx) {
  if (ctx && typeof ctx === 'object') {
    backendCtx = Object.assign({}, backendCtx, ctx);
  }
}

export function getUtf8ByteLength(str) {
  const s = String(str || '');
  if (!s) return 0;
  try {
    if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(s).length;
    if (typeof Blob !== 'undefined') return new Blob([s]).size;
  } catch (e) {}
  return s.length;
}

export function serializeRegExpDeep(val) {
  if (val instanceof RegExp) return { __td_re: [val.source, val.flags] };
  if (Array.isArray(val)) return val.map(serializeRegExpDeep);
  if (val && typeof val === 'object') {
    const out = {};
    Object.keys(val).forEach((k) => { out[k] = serializeRegExpDeep(val[k]); });
    return out;
  }
  return val;
}

export function reviveRegExpDeep(val) {
  if (Array.isArray(val)) return val.map(reviveRegExpDeep);
  if (val && typeof val === 'object') {
    if (Array.isArray(val.__td_re) && val.__td_re.length === 2) {
      try { return new RegExp(val.__td_re[0], val.__td_re[1]); } catch (e) { return String(val.__td_re[0] || ''); }
    }
    const out = {};
    Object.keys(val).forEach((k) => { out[k] = reviveRegExpDeep(val[k]); });
    return out;
  }
  return val;
}

export function stringifyWithRegExp(obj) {
  return JSON.stringify(serializeRegExpDeep(obj));
}

export function parseWithRegExp(str) {
  return reviveRegExpDeep(JSON.parse(str));
}

export function jsonToBlob(jsonStr) {
  return new Blob([String(jsonStr || '')], { type: 'application/json;charset=utf-8' });
}

export function utf8ToBase64(str) {
  const s = String(str || '');
  if (typeof TextEncoder !== 'undefined') {
    const bytes = new TextEncoder().encode(s);
    let bin = '';
    const chunkSize = 0x8000;
    for (let i = 0; i < bytes.length; i += chunkSize) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunkSize));
    }
    return btoa(bin);
  }
  return btoa(unescape(encodeURIComponent(s)));
}

export function parseTTStoreRef(raw) {
  const s = String(raw || '').trim();
  if (!s.startsWith(TT_STORE_PREFIX)) return null;
  const rest = s.slice(TT_STORE_PREFIX.length);
  const sep = rest.indexOf('::');
  if (sep <= 0) return null;
  return { table: rest.slice(0, sep), key: rest.slice(sep + 2) };
}

export function makeTTStoreRef(table, key) {
  return `${TT_STORE_PREFIX}${table}::${key}`;
}

export function normalizeBackendFileName(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  if (s.startsWith(TT_STORE_PREFIX)) return s;
  const parts = s.split(/[\\/]/).filter(Boolean);
  return parts.length > 0 ? parts[parts.length - 1] : '';
}

export function getBackendFileCandidates(raw) {
  const s = String(raw || '').trim();
  const base = normalizeBackendFileName(s);
  const out = [];
  const push = (v) => { if (v && !out.includes(v)) out.push(v); };
  push(base);
  if (base) {
    push(`/user/files/${base}`);
    push(`user/files/${base}`);
  }
  push(s);
  return out;
}

let snapshotPayloadCache = null;

export function invalidateSnapshotPayloadCache(nextVal = null) {
  snapshotPayloadCache = nextVal;
}

export function readAllSnapshotPayloads() {
  if (snapshotPayloadCache) return snapshotPayloadCache;
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(SNAPSHOT_PAYLOADS_STORAGE_KEY) : null;
    if (!raw) {
      snapshotPayloadCache = {};
      return snapshotPayloadCache;
    }
    const parsed = parseWithRegExp(raw);
    snapshotPayloadCache = parsed && typeof parsed === 'object' ? parsed : {};
    return snapshotPayloadCache;
  } catch (e) {
    logWarn('读取本地快照载荷失败', e);
    snapshotPayloadCache = {};
    return snapshotPayloadCache;
  }
}

export function writeAllSnapshotPayloads(map) {
  snapshotPayloadCache = map || {};
  try {
    if (typeof localStorage === 'undefined') return true;
    const keys = Object.keys(snapshotPayloadCache);
    if (keys.length === 0) {
      localStorage.removeItem(SNAPSHOT_PAYLOADS_STORAGE_KEY);
    } else {
      localStorage.setItem(SNAPSHOT_PAYLOADS_STORAGE_KEY, stringifyWithRegExp(snapshotPayloadCache));
    }
    return true;
  } catch (e) {
    logWarn('写入本地快照载荷失败（可能超出浏览器存储配额）', e);
    notify('warning', '本地浏览器存储空间不足');
    return false;
  }
}

export function setSnapshotPayloadLocal(snapId, payload) {
  if (!snapId || !payload) return 0;
  const map = readAllSnapshotPayloads();
  const serialized = serializeRegExpDeep(payload);
  map[snapId] = reviveRegExpDeep(serialized);
  const bytes = getUtf8ByteLength(JSON.stringify(serialized));
  writeAllSnapshotPayloads(map);
  return bytes;
}

export function hasSnapshotPayload(snap) {
  if (!snap) return false;
  if (snap.payloadFile) return true;
  const map = readAllSnapshotPayloads();
  return !!map[snap.id];
}

export async function getSnapshotPayload(snapOrId) {
  if (!snapOrId) return null;
  const store = backendCtx.getStore();
  const snap = typeof snapOrId === 'string'
    ? (store?.snapshots || []).find((s) => s.id === snapOrId)
    : snapOrId;
  const snapId = typeof snapOrId === 'string' ? snapOrId : snapOrId.id;

  if (snap?.payloadFile) {
    const ttRef = parseTTStoreRef(snap.payloadFile);
    const ttStore = ttRef ? getTTStore() : null;
    if (ttRef && ttStore) {
      try {
        const blob = await ttStore.getBlob({ namespace: STORAGE_KEY, table: ttRef.table, key: ttRef.key });
        if (blob) {
          const text = await blob.text();
          if (text) return parseWithRegExp(text);
        }
      } catch (e) {}
    }
    const base = normalizeBackendFileName(snap.payloadFile);
    if (hasTH('getTavernFile')) {
      for (const cand of [base, snap.payloadFile].filter((v, i, a) => v && a.indexOf(v) === i)) {
        try {
          const res = await callTH('getTavernFile', cand);
          if (res && res.ok) {
            const text = await res.text();
            if (text) return parseWithRegExp(text);
          }
        } catch (e) {}
      }
    }
    if (base && typeof fetch === 'function') {
      for (const url of [`/user/files/${encodeURIComponent(base)}`, `user/files/${encodeURIComponent(base)}`]) {
        try {
          const res = await fetch(url, { cache: 'no-store' });
          if (res && res.ok) {
            const text = await res.text();
            if (text) return parseWithRegExp(text);
          }
        } catch (e) {}
      }
    }
  }

  if (snapId) {
    const map = readAllSnapshotPayloads();
    if (map[snapId]) return map[snapId];
  }
  return null;
}

export async function deleteBackendFileByName(rawFileName, opts = {}) {
  const fileName = String(rawFileName || '').trim();
  if (!fileName) return;
  const ttRef = parseTTStoreRef(fileName);
  if (ttRef) {
    const ttStore = getTTStore();
    if (ttStore && typeof ttStore.deleteBlob === 'function') {
      try {
        await ttStore.deleteBlob({ namespace: STORAGE_KEY, table: ttRef.table, key: ttRef.key });
      } catch (e) {
        if (!isNotFoundError(e)) {
          if (!opts.silent) logWarn(`删除 TauriTavern 扩展存储「${fileName}」失败`, e);
          if (opts.strict) throw e;
        }
      }
    }
    return;
  }
  const base = normalizeBackendFileName(fileName);
  const thCands = [base, fileName].filter((v, i, a) => v && a.indexOf(v) === i);
  let deletedOk = false;
  let lastErr = null;

  if (hasTH('deleteTavernFile')) {
    for (const cand of thCands) {
      try {
        await callTH('deleteTavernFile', cand);
        deletedOk = true;
        break;
      } catch (e) {
        if (isNotFoundError(e)) {
          deletedOk = true;
          break;
        }
        lastErr = e;
      }
    }
  }

  if (!deletedOk && typeof fetch === 'function') {
    const st = getST();
    const headers = st && typeof st.getRequestHeaders === 'function'
      ? st.getRequestHeaders()
      : { 'Content-Type': 'application/json' };
    const apiCands = [
      base ? `user/files/${base}` : '',
      base ? `/user/files/${base}` : '',
      base,
    ].filter((v, i, a) => v && a.indexOf(v) === i);

    for (const p of apiCands) {
      try {
        const res = await fetch('/api/files/delete', {
          method: 'POST',
          headers,
          body: JSON.stringify({ path: p }),
        });
        if (res.ok || res.status === 404) {
          deletedOk = true;
          break;
        }
        const errText = await res.text().catch(() => '');
        if (isNotFoundError(errText)) {
          deletedOk = true;
          break;
        }
        lastErr = new Error(errText || `HTTP ${res.status}`);
      } catch (e) {
        if (isNotFoundError(e)) {
          deletedOk = true;
          break;
        }
        lastErr = e;
      }
    }
  }

  if (!deletedOk && lastErr) {
    if (!opts.silent) logWarn(`删除酒馆后端文件「${fileName}」失败`, lastErr);
    if (opts.strict) throw lastErr;
  }
}

export async function setSnapshotPayload(snapId, payload, opts = {}) {
  if (!snapId || !payload) return { fileName: '', bytes: 0, storage: 'none' };
  const serialized = serializeRegExpDeep(payload);
  const jsonStr = JSON.stringify(serialized);
  const bytes = getUtf8ByteLength(jsonStr);

  const ttStore = getTTStore();
  if (ttStore) {
    await ttStore.setBlob({ namespace: STORAGE_KEY, table: 'snapshots', key: snapId, data: jsonToBlob(jsonStr) });
    const fileName = makeTTStoreRef('snapshots', snapId);
    const prevNorm = normalizeBackendFileName(opts.prevFileName);
    if (prevNorm && prevNorm !== fileName) {
      await deleteBackendFileByName(opts.prevFileName, { silent: true });
    }
    const localMap = readAllSnapshotPayloads();
    if (Object.prototype.hasOwnProperty.call(localMap, snapId)) {
      delete localMap[snapId];
      writeAllSnapshotPayloads(localMap);
    }
    return { fileName, bytes, storage: 'ttstore' };
  }

  if (hasTH('uploadTavernFile')) {
    const desiredName = opts.prevFileName
      ? `taverndeck_snap_${snapId}_${Date.now().toString(36)}.json`
      : `taverndeck_snap_${snapId}.json`;
    const actualName = await callTH('uploadTavernFile', desiredName, utf8ToBase64(jsonStr));
    const fileName = normalizeBackendFileName(actualName) || desiredName;
    const prevNorm = normalizeBackendFileName(opts.prevFileName);
    if (prevNorm && prevNorm !== fileName) {
      await deleteBackendFileByName(opts.prevFileName, { silent: true });
    }
    const localMap = readAllSnapshotPayloads();
    if (Object.prototype.hasOwnProperty.call(localMap, snapId)) {
      delete localMap[snapId];
      writeAllSnapshotPayloads(localMap);
    }
    return { fileName, bytes, storage: 'file' };
  }

  setSnapshotPayloadLocal(snapId, payload);
  return { fileName: '', bytes, storage: 'local' };
}

export async function deleteSnapshotPayload(snapOrId, opts = {}) {
  const store = backendCtx.getStore();
  const snap = typeof snapOrId === 'string'
    ? (store?.snapshots || []).find((s) => s.id === snapOrId)
    : snapOrId;
  const snapId = typeof snapOrId === 'string' ? snapOrId : snapOrId?.id;

  if (snap?.payloadFile) {
    await deleteBackendFileByName(snap.payloadFile, opts);
    delete snap.payloadFile;
  }

  if (snapId) {
    const map = readAllSnapshotPayloads();
    if (Object.prototype.hasOwnProperty.call(map, snapId)) {
      delete map[snapId];
      writeAllSnapshotPayloads(map);
    }
  }
}

export function getSnapshotPayloadSizeBytes(snap) {
  if (!snap) return 0;
  if (typeof snap.payloadBytes === 'number' && snap.payloadBytes > 0) return snap.payloadBytes;
  if (snap.payloadFile) return 0;
  const map = readAllSnapshotPayloads();
  const p = map[snap.id];
  if (!p) return 0;
  try {
    const bytes = getUtf8ByteLength(stringifyWithRegExp(p));
    snap.payloadBytes = bytes;
    return bytes;
  } catch (e) {
    return 0;
  }
}

const pendingBackendLogs = [];
let backendLogFlushTimer = null;
let backendLogTaskChain = Promise.resolve();

const pendingBackendHostLogs = [];
let backendHostLogFlushTimer = null;
let backendHostLogTaskChain = Promise.resolve();

export function isBackendStorageAvailable() {
  return (hasTH('uploadTavernFile') && hasTH('getTavernFile') && hasTH('deleteTavernFile')) || !!getTTStore();
}

function getLocalDateStr(ts = Date.now()) {
  const d = new Date(ts);
  const pad = (n) => (n < 10 ? `0${n}` : String(n));
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function isNotFoundError(err) {
  const msg = String(err?.message || err || '');
  return /\b404\b|not\s*found|enoent|no\s+such\s+file/i.test(msg);
}

export async function readBackendLogJson(candidates, opts = {}) {
  const throwOnError = !!opts?.throwOnError;
  let lastErr = null;
  const cands = (candidates || []).map((c) => String(c || '').trim()).filter((v, i, a) => v && a.indexOf(v) === i);
  for (const raw of cands) {
    const ttRef = parseTTStoreRef(raw);
    if (ttRef) {
      const ttStore = getTTStore();
      if (ttStore) {
        try {
          const blob = await ttStore.getBlob({ namespace: STORAGE_KEY, table: ttRef.table, key: ttRef.key });
          if (blob) {
            const text = await blob.text();
            if (text) return JSON.parse(text);
          }
        } catch (e) {
          if (!isNotFoundError(e)) lastErr = e;
        }
      }
      continue;
    }
    const base = normalizeBackendFileName(raw);
    if (hasTH('getTavernFile')) {
      for (const cand of [base, raw].filter((v, i, a) => v && a.indexOf(v) === i)) {
        try {
          const res = await callTH('getTavernFile', cand);
          if (res && res.ok) {
            const text = await res.text();
            if (text) return JSON.parse(text);
          } else if (res && res.status && res.status !== 404) {
            lastErr = new Error(`读取后端文件失败 (HTTP ${res.status})`);
          }
        } catch (e) {
          if (!isNotFoundError(e)) lastErr = e;
        }
      }
    }
    if (base && typeof fetch === 'function') {
      for (const url of [`/user/files/${encodeURIComponent(base)}`, `user/files/${encodeURIComponent(base)}`]) {
        try {
          const res = await fetch(url, { cache: 'no-store' });
          if (res && res.ok) {
            const text = await res.text();
            if (text) return JSON.parse(text);
          } else if (res && res.status && res.status !== 404) {
            lastErr = new Error(`读取后端文件失败 (HTTP ${res.status})`);
          }
        } catch (e) {
          if (!isNotFoundError(e)) lastErr = e;
        }
      }
    }
  }
  if (throwOnError && lastErr) throw lastErr;
  return null;
}

export function enqueueBackendLogPersist(entry) {
  if (!entry || (entry.level !== 'WARN' && entry.level !== 'ERR')) return;
  const date = entry.date || getLocalDateStr(entry.ts || Date.now());
  pendingBackendLogs.push(Object.assign({}, entry, { date }));
  if (backendLogFlushTimer) clearTimeout(backendLogFlushTimer);
  backendLogFlushTimer = setTimeout(() => {
    backendLogFlushTimer = null;
    flushBackendLogQueue();
  }, 300);
}

export function flushBackendLogQueue() {
  if (backendLogFlushTimer) {
    clearTimeout(backendLogFlushTimer);
    backendLogFlushTimer = null;
  }
  backendLogTaskChain = backendLogTaskChain.then(async () => {
    const ttStore = getTTStore();
    if (pendingBackendLogs.length === 0 || (!hasTH('uploadTavernFile') && !ttStore)) return;
    const store = backendCtx.getStore();
    const batch = pendingBackendLogs.splice(0, pendingBackendLogs.length);
    const byDate = new Map();
    batch.forEach((item) => {
      const d = item.date || getLocalDateStr(item.ts || Date.now());
      if (!byDate.has(d)) byDate.set(d, []);
      byDate.get(d).push(item);
    });

    for (const [date, items] of byDate.entries()) {
      try {
        const curMeta = store?.extensions?.backendLogDays?.[date] || null;
        const prevFile = curMeta?.fileName ? normalizeBackendFileName(curMeta.fileName) : '';
        const existingDoc = await readBackendLogJson([prevFile, `taverndeck_log_${date}.json`]);
        const existingLogs = Array.isArray(existingDoc?.logs) ? existingDoc.logs : [];
        const combined = [...existingLogs, ...items];
        if (combined.length > 2000) combined.splice(0, combined.length - 2000);

        const warnCount = combined.filter((x) => x.level === 'WARN').length;
        const errCount = combined.filter((x) => x.level === 'ERR').length;
        const updatedAt = Date.now();
        const doc = { app: 'TavernDeck', date, updatedAt, logs: combined };
        const jsonStr = JSON.stringify(doc, null, 2);
        const bytes = getUtf8ByteLength(jsonStr);
        const desiredName = prevFile
          ? `taverndeck_log_${date}_${Date.now().toString(36)}.json`
          : `taverndeck_log_${date}.json`;

        let fileName = '';
        if (ttStore) {
          await ttStore.setBlob({ namespace: STORAGE_KEY, table: 'logs', key: date, data: jsonToBlob(jsonStr) });
          fileName = makeTTStoreRef('logs', date);
        } else {
          const actualName = await callTH('uploadTavernFile', desiredName, utf8ToBase64(jsonStr));
          fileName = normalizeBackendFileName(actualName) || desiredName;
        }
        if (prevFile && prevFile !== fileName) {
          await deleteBackendFileByName(prevFile, { silent: true });
        }

        if (store) {
          store.extensions = store.extensions || {};
          store.extensions.backendLogDays = store.extensions.backendLogDays || {};
          store.extensions.backendLogDays[date] = {
            date,
            fileName,
            count: combined.length,
            warnCount,
            errCount,
            bytes,
            updatedAt,
          };
          backendCtx.saveStore(store, { silent: true });
        }
      } catch (err) {
        if (pendingBackendLogs.length < 200) {
          pendingBackendLogs.push(...items.slice(0, 200 - pendingBackendLogs.length));
        }
        pushDevLog('WARN', `写入 ${date} 后端日志文件失败: ${err?.message || err}`, { skipPersist: true });
      }
    }
  }).catch((err) => {
    pushDevLog('WARN', `后端日志持久化队列异常: ${err?.message || err}`, { skipPersist: true });
  });
  return backendLogTaskChain;
}

export async function getBackendLogDayDetail(date) {
  await flushBackendLogQueue();
  const store = backendCtx.getStore();
  const meta = store?.extensions?.backendLogDays?.[date] || null;
  const fileName = meta?.fileName ? normalizeBackendFileName(meta.fileName) : `taverndeck_log_${date}.json`;
  const doc = await readBackendLogJson([meta?.fileName, `taverndeck_log_${date}.json`]);
  if (!doc || !Array.isArray(doc.logs)) {
    return { date, fileName, logs: [], missing: true };
  }
  return { date, fileName, logs: doc.logs, missing: false };
}

export function deleteBackendLogDay(date) {
  for (let i = pendingBackendLogs.length - 1; i >= 0; i--) {
    if (pendingBackendLogs[i].date === date) pendingBackendLogs.splice(i, 1);
  }
  const task = backendLogTaskChain.then(async () => {
    const store = backendCtx.getStore();
    const map = store?.extensions?.backendLogDays;
    const meta = map?.[date] || null;
    const targetFile = meta?.fileName || `taverndeck_log_${date}.json`;
    await deleteBackendFileByName(targetFile, { strict: !!meta?.fileName, silent: true });
    if (map && Object.prototype.hasOwnProperty.call(map, date)) {
      delete map[date];
      if (Object.keys(map).length === 0) delete store.extensions.backendLogDays;
      backendCtx.saveStore(store, { silent: true });
    }
  });
  backendLogTaskChain = task.catch((err) => {
    pushDevLog('WARN', `删除 ${date} 后端日志文件失败: ${err?.message || err}`, { skipPersist: true });
  });
  return task;
}

export function clearAllBackendLogDays() {
  pendingBackendLogs.length = 0;
  if (backendLogFlushTimer) {
    clearTimeout(backendLogFlushTimer);
    backendLogFlushTimer = null;
  }
  const task = backendLogTaskChain.then(async () => {
    const store = backendCtx.getStore();
    const map = store?.extensions?.backendLogDays;
    if (!map) return 0;
    const dates = Object.keys(map);
    for (const d of dates) {
      const f = map[d]?.fileName || `taverndeck_log_${d}.json`;
      await deleteBackendFileByName(f, { silent: true });
    }
    delete store.extensions.backendLogDays;
    backendCtx.saveStore(store, { silent: true });
    return dates.length;
  });
  backendLogTaskChain = task.catch((err) => {
    pushDevLog('WARN', `清空后端日志文件失败: ${err?.message || err}`, { skipPersist: true });
  });
  return task;
}

export function enqueueBackendHostLogPersist(entry) {
  if (!entry || (entry.level !== 'WARN' && entry.level !== 'ERR')) return;
  const date = entry.date || getLocalDateStr(entry.ts || Date.now());
  const prev = pendingBackendHostLogs[pendingBackendHostLogs.length - 1];
  if (prev && prev.date === date && prev.level === entry.level && prev.source === entry.source && prev.message === entry.message) {
    prev.repeatCount = (prev.repeatCount || 1) + 1;
    prev.ts = entry.ts || Date.now();
  } else {
    pendingBackendHostLogs.push(Object.assign({}, entry, { date }));
  }
  if (backendHostLogFlushTimer) clearTimeout(backendHostLogFlushTimer);
  backendHostLogFlushTimer = setTimeout(() => {
    backendHostLogFlushTimer = null;
    flushBackendHostLogQueue();
  }, 4000);
}

export function flushBackendHostLogQueue() {
  if (backendHostLogFlushTimer) {
    clearTimeout(backendHostLogFlushTimer);
    backendHostLogFlushTimer = null;
  }
  backendHostLogTaskChain = backendHostLogTaskChain.then(async () => {
    const ttStore = getTTStore();
    if (pendingBackendHostLogs.length === 0 || (!hasTH('uploadTavernFile') && !ttStore)) return;
    const store = backendCtx.getStore();
    const batch = pendingBackendHostLogs.splice(0, pendingBackendHostLogs.length);
    const byDate = new Map();
    batch.forEach((item) => {
      const d = item.date || getLocalDateStr(item.ts || Date.now());
      if (!byDate.has(d)) byDate.set(d, []);
      byDate.get(d).push(item);
    });

    for (const [date, items] of byDate.entries()) {
      try {
        const curMeta = store?.extensions?.backendHostLogDays?.[date] || null;
        const prevFile = curMeta?.fileName ? normalizeBackendFileName(curMeta.fileName) : '';
        const existingDoc = await readBackendLogJson([prevFile, `taverndeck_host_log_${date}.json`]);
        const existingLogs = Array.isArray(existingDoc?.logs) ? existingDoc.logs : [];
        const combined = [...existingLogs, ...items];
        if (combined.length > 2000) combined.splice(0, combined.length - 2000);

        const warnCount = combined.filter((x) => x.level === 'WARN').length;
        const errCount = combined.filter((x) => x.level === 'ERR').length;
        const updatedAt = Date.now();
        const doc = { app: 'SillyTavernHostLogs', date, updatedAt, logs: combined };
        const jsonStr = JSON.stringify(doc, null, 2);
        const bytes = getUtf8ByteLength(jsonStr);
        const desiredName = prevFile
          ? `taverndeck_host_log_${date}_${Date.now().toString(36)}.json`
          : `taverndeck_host_log_${date}.json`;

        let fileName = '';
        if (ttStore) {
          await ttStore.setBlob({ namespace: STORAGE_KEY, table: 'host_logs', key: date, data: jsonToBlob(jsonStr) });
          fileName = makeTTStoreRef('host_logs', date);
        } else {
          const actualName = await callTH('uploadTavernFile', desiredName, utf8ToBase64(jsonStr));
          fileName = normalizeBackendFileName(actualName) || desiredName;
        }
        if (prevFile && prevFile !== fileName) {
          await deleteBackendFileByName(prevFile, { silent: true });
        }

        if (store) {
          store.extensions = store.extensions || {};
          store.extensions.backendHostLogDays = store.extensions.backendHostLogDays || {};
          store.extensions.backendHostLogDays[date] = {
            date,
            fileName,
            count: combined.length,
            warnCount,
            errCount,
            bytes,
            updatedAt,
          };
          backendCtx.saveStore(store, { silent: true });
        }
      } catch (err) {
        if (pendingBackendHostLogs.length < 200) {
          pendingBackendHostLogs.push(...items.slice(0, 200 - pendingBackendHostLogs.length));
        }
      }
    }
  }).catch(() => {});
  return backendHostLogTaskChain;
}

export async function getBackendHostLogDayDetail(date) {
  await flushBackendHostLogQueue();
  const store = backendCtx.getStore();
  const meta = store?.extensions?.backendHostLogDays?.[date] || null;
  const fileName = meta?.fileName ? normalizeBackendFileName(meta.fileName) : `taverndeck_host_log_${date}.json`;
  const doc = await readBackendLogJson([meta?.fileName, `taverndeck_host_log_${date}.json`]);
  if (!doc || !Array.isArray(doc.logs)) {
    return { date, fileName, logs: [], missing: true };
  }
  return { date, fileName, logs: doc.logs, missing: false };
}

export function deleteBackendHostLogDay(date) {
  for (let i = pendingBackendHostLogs.length - 1; i >= 0; i--) {
    if (pendingBackendHostLogs[i].date === date) pendingBackendHostLogs.splice(i, 1);
  }
  const task = backendHostLogTaskChain.then(async () => {
    const store = backendCtx.getStore();
    const map = store?.extensions?.backendHostLogDays;
    const meta = map?.[date] || null;
    const targetFile = meta?.fileName || `taverndeck_host_log_${date}.json`;
    await deleteBackendFileByName(targetFile, { strict: !!meta?.fileName, silent: true });
    if (map && Object.prototype.hasOwnProperty.call(map, date)) {
      delete map[date];
      if (Object.keys(map).length === 0) delete store.extensions.backendHostLogDays;
      backendCtx.saveStore(store, { silent: true });
    }
  });
  backendHostLogTaskChain = task.catch((err) => {
    pushDevLog('WARN', `删除 ${date} 酒馆/扩展后端日志失败: ${err?.message || err}`, { skipPersist: true });
  });
  return task;
}

export function clearAllBackendHostLogDays() {
  pendingBackendHostLogs.length = 0;
  if (backendHostLogFlushTimer) {
    clearTimeout(backendHostLogFlushTimer);
    backendHostLogFlushTimer = null;
  }
  const task = backendHostLogTaskChain.then(async () => {
    const store = backendCtx.getStore();
    const map = store?.extensions?.backendHostLogDays;
    if (!map) return 0;
    const dates = Object.keys(map);
    for (const d of dates) {
      const f = map[d]?.fileName || `taverndeck_host_log_${d}.json`;
      await deleteBackendFileByName(f, { silent: true });
    }
    delete store.extensions.backendHostLogDays;
    backendCtx.saveStore(store, { silent: true });
    return dates.length;
  });
  backendHostLogTaskChain = task.catch((err) => {
    pushDevLog('WARN', `清空酒馆/扩展后端日志失败: ${err?.message || err}`, { skipPersist: true });
  });
  return task;
}

export async function readBackendJsonFile(defaultName, metaFileName = '', opts = {}) {
  const candidates = [];
  if (metaFileName) candidates.push(metaFileName);
  const ttStore = getTTStore();
  if (ttStore && defaultName) candidates.push(makeTTStoreRef('journal', defaultName));
  if (defaultName) candidates.push(defaultName);
  return readBackendLogJson(candidates, opts);
}

export async function writeBackendJsonFile(defaultName, dataObj, opts = {}) {
  const jsonStr = JSON.stringify(dataObj);
  const bytes = getUtf8ByteLength(jsonStr);
  const prevNorm = normalizeBackendFileName(opts.prevFileName || '');

  const ttStore = getTTStore();
  if (ttStore) {
    await ttStore.setBlob({ namespace: STORAGE_KEY, table: 'journal', key: defaultName, data: jsonToBlob(jsonStr) });
    const fileName = makeTTStoreRef('journal', defaultName);
    if (prevNorm && prevNorm !== fileName) {
      await deleteBackendFileByName(prevNorm, { silent: true });
    }
    return { fileName, bytes, storage: 'ttstore' };
  }

  if (hasTH('uploadTavernFile')) {
    const baseName = String(defaultName || 'taverndeck_data.json').replace(/\.json$/i, '');
    const desiredName = prevNorm
      ? `${baseName}_${Date.now().toString(36)}.json`
      : `${baseName}.json`;
    const actualName = await callTH('uploadTavernFile', desiredName, utf8ToBase64(jsonStr));
    const fileName = normalizeBackendFileName(actualName) || desiredName;
    if (prevNorm && prevNorm !== fileName) {
      await deleteBackendFileByName(prevNorm, { silent: true });
    }
    return { fileName, bytes, storage: 'file' };
  }

  throw new Error('当前环境不支持酒馆后端文件写入接口，无法持久化保存');
}

export async function deleteBackendJsonFile(defaultName, metaFileName = '') {
  if (metaFileName) {
    await deleteBackendFileByName(metaFileName, { silent: true });
    return;
  }
  const ttStore = getTTStore();
  const target = ttStore && defaultName ? makeTTStoreRef('journal', defaultName) : defaultName;
  if (target) {
    await deleteBackendFileByName(target, { silent: true });
  }
}

function arrayBufferToBase64(buf) {
  const bytes = new Uint8Array(buf);
  let bin = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunkSize));
  }
  return btoa(bin);
}

export async function writeBackendBinaryBlob(key, blob, opts = {}) {
  if (!key || !blob) throw new Error('无效的音频文件数据');
  const bytes = Number(blob.size) || 0;
  const mime = String(opts.mime || blob.type || 'audio/mpeg').trim();
  const extRaw = String(opts.ext || '').replace(/[^a-zA-Z0-9]/g, '').toLowerCase();
  const ext = extRaw || (mime.includes('wav') ? 'wav' : (mime.includes('ogg') ? 'ogg' : (mime.includes('webm') ? 'webm' : (mime.includes('mp4') || mime.includes('m4a') ? 'm4a' : 'mp3'))));
  const prevNorm = normalizeBackendFileName(opts.prevFileName || '');

  const ttStore = getTTStore();
  if (ttStore) {
    await ttStore.setBlob({ namespace: STORAGE_KEY, table: 'audio', key, data: blob });
    const fileName = makeTTStoreRef('audio', key);
    if (prevNorm && prevNorm !== fileName) {
      await deleteBackendFileByName(prevNorm, { silent: true });
    }
    return { fileName, bytes, mime, storage: 'ttstore' };
  }

  if (hasTH('uploadTavernFile')) {
    const ab = await blob.arrayBuffer();
    const b64 = arrayBufferToBase64(ab);
    const desiredName = `taverndeck_audio_${key}_${Date.now().toString(36)}.${ext}`;
    const actualName = await callTH('uploadTavernFile', desiredName, b64);
    const fileName = normalizeBackendFileName(actualName) || desiredName;
    if (prevNorm && prevNorm !== fileName) {
      await deleteBackendFileByName(prevNorm, { silent: true });
    }
    return { fileName, bytes, mime, storage: 'file' };
  }

  throw new Error('当前环境不支持酒馆后端文件或 TauriTavern 扩展存储接口');
}

export async function readBackendBinaryBlob(rawFileName, mimeHint = '') {
  const s = String(rawFileName || '').trim();
  if (!s) return null;

  const ttRef = parseTTStoreRef(s);
  if (ttRef) {
    const ttStore = getTTStore();
    if (ttStore) {
      try {
        const blob = await ttStore.getBlob({ namespace: STORAGE_KEY, table: ttRef.table, key: ttRef.key });
        if (blob) return (mimeHint && !blob.type) ? new Blob([blob], { type: mimeHint }) : blob;
      } catch (e) {}
    }
    return null;
  }

  const base = normalizeBackendFileName(s);
  if (hasTH('getTavernFile')) {
    for (const cand of [base, s].filter((v, i, a) => v && a.indexOf(v) === i)) {
      try {
        const res = await callTH('getTavernFile', cand);
        if (res && res.ok) {
          const blob = await res.blob();
          if (blob && blob.size > 0) return (mimeHint && !blob.type) ? new Blob([blob], { type: mimeHint }) : blob;
        }
      } catch (e) {}
    }
  }
  if (base && typeof fetch === 'function') {
    for (const url of [`/user/files/${encodeURIComponent(base)}`, `user/files/${encodeURIComponent(base)}`]) {
      try {
        const res = await fetch(url, { cache: 'no-store' });
        if (res && res.ok) {
          const blob = await res.blob();
          if (blob && blob.size > 0) return (mimeHint && !blob.type) ? new Blob([blob], { type: mimeHint }) : blob;
        }
      } catch (e) {}
    }
  }
  return null;
}

export async function deleteBackendBinaryBlob(rawFileName) {
  if (!rawFileName) return;
  await deleteBackendFileByName(rawFileName, { silent: true });
}
