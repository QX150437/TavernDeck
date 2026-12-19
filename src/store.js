import {
  STORAGE_KEY, SCHEMA_VERSION,
  getST, getTTStore, hasTH, callTH, notify, genId, makeItemKey, cloneItemRef, logWarn, logError,
} from './utils.js';
import { pushDevLog, getDevLogsStorageInfo } from './dev-tools.js';

const MERGE_DRAFTS_STORAGE_KEY = 'TavernDeck_mergeDrafts_v1';
const SNAPSHOT_PAYLOADS_STORAGE_KEY = 'TavernDeck_snapshotPayloads_v1';
const EDIT_DRAFTS_STORAGE_KEY = 'TavernDeck_editDrafts_v1';
const LS_TRASH_FILE = 'taverndeck_ls_trash.json';
const MAX_LS_TRASH_BATCHES = 15;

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

function stringifyWithRegExp(obj) {
  return JSON.stringify(serializeRegExpDeep(obj));
}

function parseWithRegExp(str) {
  return reviveRegExpDeep(JSON.parse(str));
}

let snapshotPayloadCache = null;

function readAllSnapshotPayloads() {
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

function jsonToBlob(jsonStr) {
  return new Blob([String(jsonStr || '')], { type: 'application/json;charset=utf-8' });
}

function utf8ToBase64(str) {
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

const TT_STORE_PREFIX = 'ttstore::';

function parseTTStoreRef(raw) {
  const s = String(raw || '').trim();
  if (!s.startsWith(TT_STORE_PREFIX)) return null;
  const rest = s.slice(TT_STORE_PREFIX.length);
  const sep = rest.indexOf('::');
  if (sep <= 0) return null;
  return { table: rest.slice(0, sep), key: rest.slice(sep + 2) };
}

function makeTTStoreRef(table, key) {
  return `${TT_STORE_PREFIX}${table}::${key}`;
}

function normalizeBackendFileName(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  if (s.startsWith(TT_STORE_PREFIX)) return s;
  const parts = s.split(/[\\/]/).filter(Boolean);
  return parts.length > 0 ? parts[parts.length - 1] : '';
}

function getBackendFileCandidates(raw) {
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

function writeAllSnapshotPayloads(map) {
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
  const snap = typeof snapOrId === 'string'
    ? (state.store.snapshots || []).find((s) => s.id === snapOrId)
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
          const res = await fetch(url);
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
    if (prevNorm && prevNorm !== fileName && hasTH('deleteTavernFile')) {
      for (const cand of getBackendFileCandidates(opts.prevFileName)) {
        try {
          await callTH('deleteTavernFile', cand);
          break;
        } catch (e) {
          logWarn(`清理旧快照文件「${cand}」失败`, e);
        }
      }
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

async function deleteBackendFileByName(rawFileName, opts = {}) {
  const fileName = String(rawFileName || '').trim();
  if (!fileName) return;
  const ttRef = parseTTStoreRef(fileName);
  if (ttRef) {
    const ttStore = getTTStore();
    if (ttStore && typeof ttStore.deleteBlob === 'function') {
      try {
        await ttStore.deleteBlob({ namespace: STORAGE_KEY, table: ttRef.table, key: ttRef.key });
      } catch (e) {
        if (!opts.silent) logWarn(`删除 TauriTavern 扩展存储「${fileName}」失败`, e);
        if (opts.strict) throw e;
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
      base,
      base ? `user/files/${base}` : '',
      base ? `/user/files/${base}` : '',
      base ? `files/${base}` : '',
      base ? `/files/${base}` : '',
      fileName,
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
        lastErr = new Error(errText || `HTTP ${res.status}`);
      } catch (e) {
        lastErr = e;
      }
    }
  }

  if (!deletedOk && lastErr) {
    if (!opts.silent) logWarn(`删除酒馆后端文件「${fileName}」失败`, lastErr);
    if (opts.strict) throw lastErr;
  }
}

export async function deleteSnapshotPayload(snapOrId, opts = {}) {
  const snap = typeof snapOrId === 'string'
    ? (state.store.snapshots || []).find((s) => s.id === snapOrId)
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

export function loadMergeDrafts() {
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(MERGE_DRAFTS_STORAGE_KEY) : null;
    if (!raw) return { preset: null, worldbook: null };
    const parsed = parseWithRegExp(raw);
    return {
      preset: parsed && parsed.preset ? parsed.preset : null,
      worldbook: parsed && parsed.worldbook ? parsed.worldbook : null,
    };
  } catch (e) {
    logWarn('读取本地缝合草稿失败', e);
    return { preset: null, worldbook: null };
  }
}

function isOnlyEnabledDiff(baseObj, customObj) {
  if (!baseObj || !customObj) return false;
  const copy = Object.assign({}, baseObj, { enabled: !!customObj.enabled });
  return JSON.stringify(copy) === JSON.stringify(customObj);
}

function isSameExceptIdAndEnabled(origObj, curObj, idKey, isPreset) {
  if (!origObj || !curObj) return null;
  const normA = isPreset ? JSON.parse(JSON.stringify(origObj)) : serializeRegExpDeep(origObj);
  const normB = isPreset ? JSON.parse(JSON.stringify(curObj)) : serializeRegExpDeep(curObj);
  const idChanged = normA[idKey] !== normB[idKey];
  const enChanged = !!normA.enabled !== !!normB.enabled;
  normA[idKey] = normB[idKey];
  normA.enabled = normB.enabled;
  if (JSON.stringify(normA) !== JSON.stringify(normB)) return null;
  return { idChanged, enChanged };
}

export function compactMergeDraft(kind, session) {
  if (!session || typeof session !== 'object') return null;
  if (session.v === 2 || (session.v === 3 && Array.isArray(session.sourceList) && Array.isArray(session.baseList))) {
    return session;
  }
  const isPreset = kind === 'preset';

  if (session.v === 3 && Array.isArray(session.sourceEntries) && Array.isArray(session.baseEntries)) {
    const origMap = session.origMap || {};
    const idKey = isPreset ? 'id' : 'uid';
    const dataPool = [];
    const dataPoolMap = new Map();
    const internData = (dataObj) => {
      const norm = isPreset ? JSON.parse(JSON.stringify(dataObj)) : serializeRegExpDeep(dataObj);
      const sig = JSON.stringify(norm);
      if (dataPoolMap.has(sig)) return dataPoolMap.get(sig);
      const idx = dataPool.length;
      dataPool.push(isPreset ? norm : reviveRegExpDeep(norm));
      dataPoolMap.set(sig, idx);
      return idx;
    };

    const encodeSide = (list) => (list || []).map((item) => {
      const ref = item.origRef;
      const orig = ref ? origMap[ref] : null;
      const mt = item._migTag || null;
      if (orig && orig.data) {
        const diffMeta = isSameExceptIdAndEnabled(orig.data, item.data, idKey, isPreset);
        if (diffMeta) {
          if (!diffMeta.idChanged && !diffMeta.enChanged && !mt) return ref;
          const patch = { r: ref };
          if (diffMeta.idChanged) patch[idKey] = item.data[idKey];
          if (diffMeta.enChanged) patch.en = !!item.data.enabled;
          if (mt) patch.mt = mt;
          return patch;
        }
      }
      const token = { p: internData(item.data) };
      if (ref) token.r = ref;
      if (mt) token.mt = mt;
      return token;
    });

    const encodeHistorySnap = (snap) => ({
      s: encodeSide(snap.sourceEntries),
      b: encodeSide(snap.baseEntries),
      ...(isPreset ? {
        ms: !!snap.migrateSettings,
        msd: snap.migrateSettingsDir || (snap.migrateSettings ? 'a2b' : 'none'),
      } : {}),
    });

    const sourceList = encodeSide(session.sourceEntries);
    const baseList = encodeSide(session.baseEntries);
    const undoStack = (session.undoStack || []).slice(-20).map(encodeHistorySnap);
    const redoStack = (session.redoStack || []).slice(-10).map(encodeHistorySnap);

    let pendingCustom = null;
    if (session._pendingCustom && session._pendingCustom.draft) {
      const pc = session._pendingCustom;
      const dCopy = JSON.parse(JSON.stringify(pc.draft));
      const srcOrig = pc.srcRef && origMap[pc.srcRef]?.data?.content;
      const baseOrig = pc.baseRef && origMap[pc.baseRef]?.data?.content;
      if (srcOrig !== undefined && dCopy.oldContent === srcOrig) delete dCopy.oldContent;
      if (baseOrig !== undefined && dCopy.newContent === baseOrig) delete dCopy.newContent;
      pendingCustom = {
        targetSide: pc.targetSide || 'base',
        targetKey: pc.targetKey || null,
        srcRef: pc.srcRef || null,
        baseRef: pc.baseRef || null,
        entryName: pc.entryName || '',
        contentOnly: !!pc.contentOnly,
        draft: dCopy,
      };
    }

    return {
      v: 3,
      kind,
      sourceName: session.sourceName,
      baseName: session.baseName,
      savedAt: Date.now(),
      sourceQuery: session.sourceQuery || '',
      baseQuery: session.baseQuery || '',
      activePane: session.activePane || 'both',
      ...(isPreset ? {
        migrateSettings: !!session.migrateSettings,
        migrateSettingsDir: session.migrateSettingsDir || (session.migrateSettings ? 'a2b' : 'none'),
      } : {}),
      sourceDirty: !!session.sourceDirty,
      baseDirty: !!session.baseDirty,
      dirty: !!session.dirty,
      ...(dataPool.length > 0 ? { dataPool } : {}),
      sourceList,
      baseList,
      ...(undoStack.length > 0 ? { undoStack } : {}),
      ...(redoStack.length > 0 ? { redoStack } : {}),
      ...(pendingCustom ? { _pendingCustom: pendingCustom } : {}),
    };
  }

  const entryOverrides = {};
  (session.entries || []).forEach((it) => {
    if (!it || !it.key) return;
    const choice = it.choice || 'new';
    const hasCustom = choice === 'custom' && (isPreset ? !!it.customPrompt : !!it.customEntry);
    const expanded = !!it.expanded;
    if (choice === 'new' && !hasCustom && !expanded) return;

    const ov = { choice };
    if (expanded) ov.expanded = true;
    if (hasCustom) {
      if (isPreset) {
        const cp = it.customPrompt;
        const np = it.newPrompt;
        if (np && isOnlyEnabledDiff(np, cp)) {
          ov.stateOnly = true;
          ov.enabled = !!cp.enabled;
        } else {
          ov.customPrompt = cp;
        }
      } else {
        const ce = it.customEntry;
        const ne = it.newEntry;
        if (ne && isOnlyEnabledDiff(serializeRegExpDeep(ne), serializeRegExpDeep(ce))) {
          ov.stateOnly = true;
          ov.enabled = !!ce.enabled;
        } else {
          ov.customEntry = ce;
        }
      }
    }
    entryOverrides[it.key] = ov;
  });

  let pendingCustom = null;
  if (session._pendingCustom && session._pendingCustom.entryKey && session._pendingCustom.draft) {
    const pc = session._pendingCustom;
    const entry = (session.entries || []).find((x) => x.key === pc.entryKey);
    const origOld = isPreset ? (entry?.oldPrompt?.content || '') : (entry?.oldEntry?.content || '');
    const origNew = isPreset ? (entry?.newPrompt?.content || '') : (entry?.newEntry?.content || '');
    const dCopy = JSON.parse(JSON.stringify(pc.draft));
    if (dCopy.oldContent === origOld) delete dCopy.oldContent;
    if (dCopy.newContent === origNew) delete dCopy.newContent;
    pendingCustom = {
      entryKey: pc.entryKey,
      contentOnly: !!pc.contentOnly,
      draft: dCopy,
    };
  }

  return {
    v: 2,
    kind,
    oldName: session.oldName,
    newName: session.newName,
    savedAt: Date.now(),
    filter: session.filter || 'diff',
    query: session.query || '',
    controlsOpen: !!session.controlsOpen,
    ...(isPreset ? { migrateSettings: !!session.migrateSettings } : {}),
    dirty: !!session.dirty,
    entryOverrides,
    ...(pendingCustom ? { _pendingCustom: pendingCustom } : {}),
  };
}

export function persistMergeDrafts() {
  try {
    if (typeof localStorage === 'undefined') return;
    const drafts = state.mergeDrafts || { preset: null, worldbook: null };
    if (!drafts.preset && !drafts.worldbook) {
      localStorage.removeItem(MERGE_DRAFTS_STORAGE_KEY);
    } else {
      localStorage.setItem(MERGE_DRAFTS_STORAGE_KEY, stringifyWithRegExp(drafts));
    }
  } catch (e) {
    logWarn('保存本地缝合草稿失败（可能超出浏览器存储配额）', e);
    notify('warning', '本地存储空间不足，暂存草稿失败，请先清理部分快照或完成当前缝合');
  }
}

export function saveMergeDraft(kind, session) {
  if (!kind || !session) return;
  state.mergeDrafts = state.mergeDrafts || { preset: null, worldbook: null };
  state.mergeDrafts[kind] = compactMergeDraft(kind, session);
  persistMergeDrafts();
}

export function clearMergeDraft(kind) {
  if (!state.mergeDrafts || !kind) return;
  state.mergeDrafts[kind] = null;
  persistMergeDrafts();
}

export function clearAllMergeDrafts() {
  state.mergeDrafts = { preset: null, worldbook: null };
  persistMergeDrafts();
}

export function createDefaultStore() {
  const defId = genId();
  return {
    schemaVersion: SCHEMA_VERSION,
    settings: {
      theme: 'dark',
      orbStyle: 'indigo',
      orbImage: '',
      orbImageFit: 'cover',
      groupTextColor: '',
      entryTextColor: '',
      collapseNativePresetSettings: false,
      renderNativeOnToggle: true,
      autoScrollToBottomOnChatOpen: false,
      autoScrollToNewMessageTop: false,
      takeoverNativeToast: false,
      nativeToastTheme: 'glass',
      nativeToastPosition: 'top-right',
      tdToastTheme: 'panel',
      tdSilentToast: false,
      showOrb: true,
      enableExtButton: false,
      enableTopBarButton: false,
      topBarPosition: 'after_extensions',
      enablePanelDrag: false,
      enableDragSort: false,
      showControlBar: false,
      showToolsDrawer: false,
      collapseGroupActions: true,
      collapsedGroupItems: {
        quickToggle: false,
        add: true,
        subgroup: true,
        edit: true,
        delete: true,
      },
      collapseEntryActions: true,
      collapsedEntryItems: {
        badge: true,
        preview: false,
        remove: true,
      },
      aiEditConfig: {
        proxyPreset: '',
        jailbreakPreset: '',
        model: '',
      },
      unlockOrbSliders: false,
      orbSize: 50,
      orbOpacity: 0.96,
      orbPosition: null,
      panelPosition: null,
      panelSize: null,
      fullscreen: false,
    },
    schemes: [{ id: defId, name: '默认方案', groups: [], sources: [] }],
    presetBindings: {},
    activeSchemeByPreset: {},
    activeSchemeId: defId,
    snapshots: [],
    extensions: {},
  };
}

export const state = {
  store: createDefaultStore(),
  presetName: '',
  presetNames: [],
  hasCharacter: false,
  catalog: {
    preset: [],
    worldbook: { groups: [], unloadedBooks: [] },
    script: [],
    regex: [],
    byKey: new Map(),
  },
  loadingWorldbooks: false,
  extraLoadedBooks: {},
  panelOpen: false,
  activeGroupMenuId: null,
  groupSearch: {},
  activeItemDrawerId: null,
  modal: null,
  previewKey: null,
  previewCtx: null,
  snapshotDetailId: null,
  snapshotDetailCtx: null,
  lastUndoSnapshotId: null,
  selectPopup: null,
  confirmModal: null,
  mergeDrafts: loadMergeDrafts(),
  isBusy: false,
  orbIdle: false,
};

function normalizeGroupNode(g) {
  if (!g || typeof g !== 'object') return null;
  return {
    id: g.id || genId(),
    name: g.name || '未命名分组',
    mode: g.mode === 'single' ? 'single' : 'multi',
    collapsed: !!g.collapsed,
    items: Array.isArray(g.items) ? g.items : [],
    children: Array.isArray(g.children) ? g.children.map(normalizeGroupNode).filter(Boolean) : [],
    meta: g.meta && typeof g.meta === 'object' ? g.meta : {},
  };
}

export function ensureAtLeastOneEntry(settings) {
  if (!settings.showOrb && !settings.enableExtButton && !settings.enableTopBarButton) {
    settings.showOrb = true;
  }
}

export function loadStore() {
  try {
    const globals = hasTH('getVariables') ? (callTH('getVariables', { type: 'global' }) || {}) : {};
    const raw = globals[STORAGE_KEY];
    const def = createDefaultStore();
    if (!raw || typeof raw !== 'object' || raw.schemaVersion !== SCHEMA_VERSION) {
      return def;
    }
    const settings = Object.assign({}, def.settings, raw.settings || {});
    delete settings.enableDevMode;
    delete settings.githubRepo;
    if (/^https?:\/\//i.test(settings.orbImage || '')) {
      settings.orbImage = '';
    }
    settings.orbImageFit = settings.orbImageFit === 'contain' ? 'contain' : 'cover';
    settings.unlockOrbSliders = !!settings.unlockOrbSliders;
    settings.enablePanelDrag = !!settings.enablePanelDrag;
    settings.renderNativeOnToggle = !!settings.renderNativeOnToggle;
    settings.autoScrollToBottomOnChatOpen = !!settings.autoScrollToBottomOnChatOpen;
    settings.autoScrollToNewMessageTop = !!settings.autoScrollToNewMessageTop;
    settings.takeoverNativeToast = !!settings.takeoverNativeToast;
    if (!settings.nativeToastTheme) settings.nativeToastTheme = 'glass';
    if (!['top-right', 'top-center', 'bottom-right'].includes(settings.nativeToastPosition)) {
      settings.nativeToastPosition = 'top-right';
    }
    if (!settings.tdToastTheme) settings.tdToastTheme = 'panel';
    settings.tdSilentToast = !!settings.tdSilentToast;
    settings.collapsedGroupItems = Object.assign(
      {},
      def.settings.collapsedGroupItems,
      (raw.settings && raw.settings.collapsedGroupItems) || {},
    );
    settings.collapsedEntryItems = Object.assign(
      {},
      def.settings.collapsedEntryItems,
      (raw.settings && raw.settings.collapsedEntryItems) || {},
    );
    const oldAi = (raw.settings && raw.settings.aiEditConfig) || {};
    settings.aiEditConfig = {
      proxyPreset: '',
      jailbreakPreset: typeof oldAi.jailbreakPreset === 'string' ? oldAi.jailbreakPreset : '',
      model: typeof oldAi.model === 'string' ? oldAi.model : '',
    };
    ensureAtLeastOneEntry(settings);
    const schemes = Array.isArray(raw.schemes) && raw.schemes.length > 0
      ? raw.schemes.map((s) => ({
          id: (s && s.id) || genId(),
          name: (s && s.name) || '方案',
          groups: s && Array.isArray(s.groups) ? s.groups.map(normalizeGroupNode).filter(Boolean) : [],
          sources: s && Array.isArray(s.sources) ? Array.from(new Set(s.sources.filter(Boolean).map(String))) : [],
        }))
      : def.schemes;
    const normalizedSnapshots = Array.isArray(raw.snapshots)
      ? raw.snapshots.filter(Boolean).map((rawSnap) => {
          const snap = Object.assign({}, rawSnap);
          snap.id = snap.id || genId();
          snap.kind = snap.kind === 'worldbook' ? 'worldbook' : 'preset';
          snap.targetName = snap.targetName || snap.presetName || '';
          snap.presetName = snap.targetName;
          snap.note = typeof snap.note === 'string' ? snap.note : '';
          snap.pinned = !!snap.pinned;
          snap.auto = !!snap.auto;
          if (snap.payloadFile) {
            snap.payloadFile = normalizeBackendFileName(snap.payloadFile);
          }
          if (snap.fullPresetData || snap.fullWorldbookData) {
            const payload = {};
            if (snap.fullPresetData) payload.fullPresetData = snap.fullPresetData;
            if (snap.fullWorldbookData) payload.fullWorldbookData = snap.fullWorldbookData;
            snap.payloadBytes = setSnapshotPayloadLocal(snap.id, payload);
            delete snap.fullPresetData;
            delete snap.fullWorldbookData;
          }
          return snap;
        })
      : [];
    const loadedStore = {
      schemaVersion: SCHEMA_VERSION,
      settings,
      schemes,
      presetBindings: raw.presetBindings && typeof raw.presetBindings === 'object' ? raw.presetBindings : {},
      activeSchemeByPreset: raw.activeSchemeByPreset && typeof raw.activeSchemeByPreset === 'object' ? raw.activeSchemeByPreset : {},
      activeSchemeId: raw.activeSchemeId || schemes[0].id,
      snapshots: normalizedSnapshots,
      extensions: raw.extensions && typeof raw.extensions === 'object' ? raw.extensions : {},
    };
    syncSchemeSourcesFromBindings(loadedStore);
    return loadedStore;
  } catch (e) {
    logError('读取全局变量失败', e);
    return createDefaultStore();
  }
}

export function saveStore(store = state.store, opts = {}) {
  try {
    if (!hasTH('updateVariablesWith')) return;
    callTH('updateVariablesWith', (vars) => {
      const next = vars && typeof vars === 'object' ? vars : {};
      next[STORAGE_KEY] = JSON.parse(JSON.stringify(store));
      return next;
    }, { type: 'global' });
  } catch (e) {
    if (!opts?.silent) {
      logError('保存全局变量失败', e);
      notify('error', '保存配置到全局变量失败');
    }
  }
}

export function ensureSchemesPool() {
  if (!Array.isArray(state.store.schemes) || state.store.schemes.length === 0) {
    const defId = genId();
    state.store.schemes = [{ id: defId, name: '默认方案', groups: [], sources: [] }];
    state.store.activeSchemeId = defId;
  }
  return state.store.schemes;
}

export function syncSchemeSourcesFromBindings(store = state.store) {
  if (!store || typeof store !== 'object') return;
  const pool = Array.isArray(store.schemes) ? store.schemes : [];
  const bindings = store.presetBindings && typeof store.presetBindings === 'object' ? store.presetBindings : {};
  const sourcesMap = new Map();
  pool.forEach((s) => {
    if (s && s.id) sourcesMap.set(s.id, []);
  });
  Object.keys(bindings).forEach((pName) => {
    const arr = Array.isArray(bindings[pName]) ? bindings[pName] : [];
    arr.forEach((sid) => {
      if (sourcesMap.has(sid) && pName && !sourcesMap.get(sid).includes(pName)) {
        sourcesMap.get(sid).push(pName);
      }
    });
  });
  pool.forEach((s) => {
    if (s) s.sources = sourcesMap.get(s.id) || [];
  });
}

export function getSchemeSources(scheme) {
  if (!scheme) return [];
  if (Array.isArray(scheme.sources)) return scheme.sources;
  const out = [];
  const bindings = state.store?.presetBindings || {};
  Object.keys(bindings).forEach((pName) => {
    if (Array.isArray(bindings[pName]) && bindings[pName].includes(scheme.id) && !out.includes(pName)) {
      out.push(pName);
    }
  });
  return out;
}

export function setPresetBindingsForPreset(presetName, schemeIds) {
  const pKey = presetName || '__default__';
  const pool = ensureSchemesPool();
  const validIds = new Set(pool.map((s) => s.id));
  const cleanIds = Array.from(new Set((schemeIds || []).filter((id) => validIds.has(id))));
  if (cleanIds.length > 0) state.store.presetBindings[pKey] = cleanIds;
  else delete state.store.presetBindings[pKey];
  syncSchemeSourcesFromBindings(state.store);
  saveStore(state.store);
  return cleanIds;
}

export function removeSchemeSource(schemeId, sourceName) {
  if (!schemeId || !sourceName) return false;
  const pKey = sourceName || '__default__';
  const bindings = state.store?.presetBindings;
  if (!bindings || !Array.isArray(bindings[pKey]) || !bindings[pKey].includes(schemeId)) {
    return false;
  }
  const next = bindings[pKey].filter((id) => id !== schemeId);
  if (next.length > 0) bindings[pKey] = next;
  else delete bindings[pKey];
  syncSchemeSourcesFromBindings(state.store);
  getActiveScheme();
  saveStore(state.store);
  return true;
}

export function getBoundSchemeIds(presetName) {
  const key = presetName || '__default__';
  const pool = ensureSchemesPool();
  const validIds = new Set(pool.map((s) => s.id));
  const rawList = state.store.presetBindings[key];
  if (!Array.isArray(rawList)) return [];
  return rawList.filter((id) => validIds.has(id));
}

export function getVisibleSchemes(presetName) {
  const pool = ensureSchemesPool();
  const boundIds = getBoundSchemeIds(presetName);
  if (boundIds.length > 0) {
    const boundSet = new Set(boundIds);
    const filtered = pool.filter((s) => boundSet.has(s.id));
    if (filtered.length > 0) return { schemes: filtered, isBound: true };
  }
  return { schemes: pool, isBound: false };
}

export function getActiveScheme() {
  const pKey = state.presetName || '__default__';
  const vis = getVisibleSchemes(pKey).schemes;
  const savedForPreset = state.store.activeSchemeByPreset[pKey];
  let active = vis.find((s) => s.id === savedForPreset);
  if (!active) active = vis.find((s) => s.id === state.store.activeSchemeId);
  if (!active) active = vis[0];
  state.store.activeSchemeByPreset[pKey] = active.id;
  state.store.activeSchemeId = active.id;
  return active;
}

export function setActiveSchemeId(schemeId) {
  const pKey = state.presetName || '__default__';
  state.store.activeSchemeByPreset[pKey] = schemeId;
  state.store.activeSchemeId = schemeId;
  saveStore(state.store);
}

export function findGroupNode(groups, targetId, parent = null) {
  if (!Array.isArray(groups)) return null;
  for (let i = 0; i < groups.length; i++) {
    const g = groups[i];
    if (g.id === targetId) return { group: g, parent, list: groups, index: i };
    if (Array.isArray(g.children) && g.children.length > 0) {
      const found = findGroupNode(g.children, targetId, g);
      if (found) return found;
    }
  }
  return null;
}

export function findGroupPath(groups, targetId, trail = []) {
  if (!Array.isArray(groups)) return null;
  for (let i = 0; i < groups.length; i++) {
    const g = groups[i];
    const nextTrail = [...trail, g];
    if (g.id === targetId) return nextTrail;
    if (Array.isArray(g.children) && g.children.length > 0) {
      const found = findGroupPath(g.children, targetId, nextTrail);
      if (found) return found;
    }
  }
  return null;
}

export function isGroupDescendant(group, possibleChildId) {
  if (!group || !Array.isArray(group.children)) return false;
  for (let i = 0; i < group.children.length; i++) {
    const c = group.children[i];
    if (c.id === possibleChildId || isGroupDescendant(c, possibleChildId)) return true;
  }
  return false;
}

export function createOrUpdateScheme(data) {
  const pool = ensureSchemesPool();
  if (data.id) {
    const s = pool.find((item) => item.id === data.id);
    if (s) s.name = data.name;
    saveStore(state.store);
    return s?.id || data.id;
  }
  const newId = genId();
  if (data.duplicateFromId) {
    const src = pool.find((item) => item.id === data.duplicateFromId);
    const cloneGroupsDeep = (list) =>
      (list || []).map((g) => {
        const copy = JSON.parse(JSON.stringify(g));
        copy.id = genId();
        copy.children = cloneGroupsDeep(copy.children);
        return copy;
      });
    pool.push({ id: newId, name: data.name, groups: src ? cloneGroupsDeep(src.groups) : [], sources: [] });
  } else {
    pool.push({ id: newId, name: data.name, groups: [], sources: [] });
  }
  setActiveSchemeId(newId);
  return newId;
}

export function deleteActiveScheme() {
  const pool = ensureSchemesPool();
  if (pool.length <= 1) {
    notify('warning', '全局至少需要保留一个方案');
    return;
  }
  const active = getActiveScheme();
  state.store.schemes = pool.filter((s) => s.id !== active.id);
  Object.keys(state.store.presetBindings).forEach((k) => {
    if (Array.isArray(state.store.presetBindings[k])) {
      state.store.presetBindings[k] = state.store.presetBindings[k].filter((id) => id !== active.id);
      if (state.store.presetBindings[k].length === 0) delete state.store.presetBindings[k];
    }
  });
  syncSchemeSourcesFromBindings(state.store);
  getActiveScheme();
  saveStore(state.store);
  notify('info', '方案已删除');
}

export function createOrUpdateGroup(data) {
  const scheme = getActiveScheme();
  if (data.id) {
    const found = findGroupNode(scheme.groups, data.id);
    if (found) {
      found.group.name = data.name;
      found.group.mode = data.mode;
      found.group.meta = found.group.meta || {};
      found.group.meta.memoryToggle = data.mode === 'multi' && !!data.memoryToggle;
      found.group.meta.exclusiveChildren = !!data.exclusiveChildren;
    }
  } else {
    const newGroup = {
      id: genId(),
      name: data.name,
      mode: data.mode,
      collapsed: false,
      items: [],
      children: [],
      meta: {
        memoryToggle: data.mode === 'multi' && !!data.memoryToggle,
        exclusiveChildren: !!data.exclusiveChildren,
      },
    };
    if (data.parentId) {
      const pFound = findGroupNode(scheme.groups, data.parentId);
      if (pFound) {
        pFound.group.children = pFound.group.children || [];
        pFound.group.children.push(newGroup);
        pFound.group.collapsed = false;
      } else {
        scheme.groups.push(newGroup);
      }
    } else {
      scheme.groups.push(newGroup);
    }
  }
  saveStore(state.store);
}

export function clearGroupContents(groupId) {
  const found = findGroupNode(getActiveScheme().groups, groupId);
  if (!found) return;
  found.group.items = [];
  found.group.children = [];
  saveStore(state.store);
  notify('info', '已清空分组内容');
}

export function deleteGroup(groupId) {
  const found = findGroupNode(getActiveScheme().groups, groupId);
  if (!found) return;
  found.list.splice(found.index, 1);
  saveStore(state.store);
}

export function removeEntryFromGroup(groupId, itemKey) {
  const found = findGroupNode(getActiveScheme().groups, groupId);
  if (!found) return;
  found.group.items = (found.group.items || []).filter((it) => (it.key || makeItemKey(it)) !== itemKey);
  saveStore(state.store);
}

export function setGroupItems(groupId, selectedMap) {
  const found = findGroupNode(getActiveScheme().groups, groupId);
  if (!found) return;
  const g = found.group;
  const kept = (g.items || []).filter((it) => selectedMap.has(it.key || makeItemKey(it)));
  const keptSet = new Set(kept.map((it) => it.key || makeItemKey(it)));
  selectedMap.forEach((ref, k) => {
    if (!keptSet.has(k)) {
      const cloned = cloneItemRef(ref);
      if (cloned) {
        kept.push(cloned);
        keptSet.add(k);
      }
    }
  });
  g.items = kept;
  saveStore(state.store);
}

export function performDrop(op) {
  const scheme = getActiveScheme();
  const dt = op && op.dropTarget;
  if (!dt) return false;
  if (op.type === 'item') {
    const srcFound = findGroupNode(scheme.groups, op.sourceGroupId);
    if (!srcFound) return false;
    const srcItems = srcFound.group.items || [];
    const srcIdx = srcItems.findIndex((it) => (it.key || makeItemKey(it)) === op.itemKey);
    if (srcIdx < 0) return false;
    const movedRef = srcItems.splice(srcIdx, 1)[0];
    const tgtFound = findGroupNode(scheme.groups, dt.groupId);
    if (!tgtFound) return false;
    const tgtItems = (tgtFound.group.items = tgtFound.group.items || []);
    const dupIdx = tgtItems.findIndex((it) => (it.key || makeItemKey(it)) === op.itemKey);
    if (dupIdx >= 0) tgtItems.splice(dupIdx, 1);
    if (dt.kind === 'group-append') {
      tgtItems.push(movedRef);
      tgtFound.group.collapsed = false;
    } else if (dt.kind === 'item') {
      let tIdx = tgtItems.findIndex((it) => (it.key || makeItemKey(it)) === dt.itemKey);
      if (tIdx < 0) tgtItems.push(movedRef);
      else {
        if (dt.pos === 'after') tIdx++;
        tgtItems.splice(tIdx, 0, movedRef);
      }
    }
    saveStore(state.store);
    return true;
  }
  if (op.type === 'group') {
    const srcFound = findGroupNode(scheme.groups, op.sourceGroupId);
    if (!srcFound) return false;
    if (dt.kind === 'group' && (dt.targetGroupId === op.sourceGroupId || isGroupDescendant(srcFound.group, dt.targetGroupId))) {
      return false;
    }
    const movedGroup = srcFound.list.splice(srcFound.index, 1)[0];
    if (dt.kind === 'root') {
      if (dt.pos === 'top') scheme.groups.unshift(movedGroup);
      else scheme.groups.push(movedGroup);
    } else if (dt.kind === 'group') {
      const tgtFound = findGroupNode(scheme.groups, dt.targetGroupId);
      if (!tgtFound) scheme.groups.push(movedGroup);
      else if (dt.pos === 'into') {
        tgtFound.group.children = tgtFound.group.children || [];
        tgtFound.group.children.push(movedGroup);
        tgtFound.group.collapsed = false;
      } else {
        const insertIdx = dt.pos === 'after' ? tgtFound.index + 1 : tgtFound.index;
        tgtFound.list.splice(insertIdx, 0, movedGroup);
      }
    }
    saveStore(state.store);
    return true;
  }
  return false;
}

async function hydrateSnapshotsForExport(snaps) {
  return Promise.all((snaps || []).map(async (snap) => {
    const copy = JSON.parse(JSON.stringify(snap));
    const heavy = await getSnapshotPayload(snap);
    if (heavy) {
      if (heavy.fullPresetData) copy.fullPresetData = serializeRegExpDeep(heavy.fullPresetData);
      if (heavy.fullWorldbookData) copy.fullWorldbookData = serializeRegExpDeep(heavy.fullWorldbookData);
    }
    delete copy.payloadFile;
    return copy;
  }));
}

export async function exportStoreData(opts) {
  const payload = {
    app: 'TavernDeck',
    schemaVersion: SCHEMA_VERSION,
    exportedAt: Date.now(),
    scope: 'partial',
  };
  if (opts.includeSettings) {
    payload.settings = JSON.parse(JSON.stringify(state.store.settings));
  }
  if (opts.schemeIds && opts.schemeIds.length > 0) {
    const idSet = new Set(opts.schemeIds);
    payload.schemes = ensureSchemesPool()
      .filter((s) => idSet.has(s.id))
      .map((s) => JSON.parse(JSON.stringify(s)));
    const bindings = {};
    Object.keys(state.store.presetBindings || {}).forEach((pName) => {
      const kept = (state.store.presetBindings[pName] || []).filter((id) => idSet.has(id));
      if (kept.length > 0) bindings[pName] = kept;
    });
    payload.presetBindings = bindings;
  }
  if (opts.includeSnapshots) {
    payload.snapshots = await hydrateSnapshotsForExport(state.store.snapshots);
  }
  if (opts.includeAll) {
    payload.scope = 'all';
    payload.settings = JSON.parse(JSON.stringify(state.store.settings));
    payload.schemes = JSON.parse(JSON.stringify(ensureSchemesPool()));
    payload.presetBindings = JSON.parse(JSON.stringify(state.store.presetBindings || {}));
    payload.snapshots = await hydrateSnapshotsForExport(state.store.snapshots);
  }
  return payload;
}

export async function importStoreData(data, opts) {
  if (!data || typeof data !== 'object' || data.app !== 'TavernDeck') {
    throw new Error('无效的 TavernDeck 备份文件格式');
  }
  const mode = opts.mode === 'overwrite' ? 'overwrite' : 'merge';

  if (opts.importSettings && data.settings && typeof data.settings === 'object') {
    state.store.settings = Object.assign(createDefaultStore().settings, state.store.settings, data.settings);
    ensureAtLeastOneEntry(state.store.settings);
  }

  if (opts.importSchemes && Array.isArray(data.schemes)) {
    const incoming = data.schemes.map((s) => ({
      id: (s && s.id) || genId(),
      name: (s && s.name) || '导入方案',
      groups: s && Array.isArray(s.groups) ? s.groups.map(normalizeGroupNode).filter(Boolean) : [],
      sources: [],
    }));
    if (mode === 'overwrite') {
      if (incoming.length > 0) {
        state.store.schemes = incoming;
        state.store.activeSchemeId = incoming[0].id;
        state.store.activeSchemeByPreset = {};
        if (data.presetBindings && typeof data.presetBindings === 'object') {
          state.store.presetBindings = JSON.parse(JSON.stringify(data.presetBindings));
        } else {
          state.store.presetBindings = {};
        }
        syncSchemeSourcesFromBindings(state.store);
      }
    } else {
      const pool = ensureSchemesPool();
      const idMap = new Map();
      const existingIds = new Set(pool.map((s) => s.id));
      incoming.forEach((s) => {
        let newId = s.id;
        if (existingIds.has(newId)) newId = genId();
        idMap.set(s.id, newId);
        existingIds.add(newId);
        pool.push({ id: newId, name: s.name, groups: s.groups, sources: [] });
      });
      if (data.presetBindings && typeof data.presetBindings === 'object') {
        Object.keys(data.presetBindings).forEach((pName) => {
          const cur = getBoundSchemeIds(pName);
          (data.presetBindings[pName] || []).forEach((oldId) => {
            const mapped = idMap.get(oldId) || oldId;
            if (!cur.includes(mapped)) cur.push(mapped);
          });
          if (cur.length > 0) state.store.presetBindings[pName] = cur;
        });
      }
      syncSchemeSourcesFromBindings(state.store);
    }
  }

  if (opts.importSnapshots && Array.isArray(data.snapshots)) {
    const normalizeImportedSnap = async (rawSnap, newId) => {
      const copy = JSON.parse(JSON.stringify(rawSnap));
      copy.id = newId;
      copy.kind = copy.kind === 'worldbook' ? 'worldbook' : 'preset';
      copy.targetName = copy.targetName || copy.presetName || '';
      copy.presetName = copy.targetName;
      copy.note = typeof copy.note === 'string' ? copy.note : '';
      copy.pinned = !!copy.pinned;
      copy.auto = !!copy.auto;
      delete copy.payloadFile;
      if (copy.fullPresetData || copy.fullWorldbookData) {
        const heavy = {};
        if (copy.fullPresetData) heavy.fullPresetData = copy.fullPresetData;
        if (copy.fullWorldbookData) heavy.fullWorldbookData = reviveRegExpDeep(copy.fullWorldbookData);
        const saved = await setSnapshotPayload(copy.id, heavy);
        copy.payloadBytes = saved.bytes;
        if (saved.fileName) copy.payloadFile = saved.fileName;
        delete copy.fullPresetData;
        delete copy.fullWorldbookData;
      }
      return copy;
    };

    if (mode === 'overwrite') {
      await Promise.all((state.store.snapshots || []).map((old) => deleteSnapshotPayload(old)));
      state.store.snapshots = await Promise.all(
        data.snapshots.filter(Boolean).map((s) => normalizeImportedSnap(s, s.id || genId())),
      );
    } else {
      const existingIds = new Set((state.store.snapshots || []).map((s) => s.id));
      const tasks = [];
      data.snapshots.filter(Boolean).forEach((snap) => {
        let newId = snap.id || genId();
        if (existingIds.has(newId)) newId = genId();
        existingIds.add(newId);
        tasks.push(normalizeImportedSnap(snap, newId));
      });
      const added = await Promise.all(tasks);
      state.store.snapshots.push(...added);
    }
  }

  saveStore(state.store);
}

function getUtf8ByteLength(str) {
  const s = String(str || '');
  if (!s) return 0;
  try {
    if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(s).length;
    if (typeof Blob !== 'undefined') return new Blob([s]).size;
  } catch (e) {}
  return s.length;
}

export function getStorageDiagnostics(devLogCount = 0) {
  const storeObj = state.store || createDefaultStore();
  const globalJson = JSON.stringify(storeObj);
  const globalTotalBytes = getUtf8ByteLength(globalJson);

  const schemesBytes = getUtf8ByteLength(JSON.stringify({
    schemes: storeObj.schemes || [],
    presetBindings: storeObj.presetBindings || {},
    activeSchemeByPreset: storeObj.activeSchemeByPreset || {},
  }));
  const settingsBytes = getUtf8ByteLength(JSON.stringify(storeObj.settings || {}));
  const orbImageBytes = getUtf8ByteLength(storeObj.settings?.orbImage || '');
  const snapshotsMetaBytes = getUtf8ByteLength(JSON.stringify(storeObj.snapshots || []));
  const extObj = storeObj.extensions && typeof storeObj.extensions === 'object' ? storeObj.extensions : {};
  const mvuMap = extObj.mvuStarred || {};
  const mvuBytes = getUtf8ByteLength(JSON.stringify(mvuMap));

  const mvuItems = Object.keys(mvuMap).map((chatKey) => {
    const list = Array.isArray(mvuMap[chatKey]) ? mvuMap[chatKey] : [];
    return {
      chatKey,
      count: list.length,
      bytes: getUtf8ByteLength(JSON.stringify(list)),
    };
  }).sort((a, b) => b.bytes - a.bytes);

  const aiDraftsMap = extObj.aiEditDrafts && typeof extObj.aiEditDrafts === 'object' ? extObj.aiEditDrafts : {};
  const aiDraftsBytes = getUtf8ByteLength(JSON.stringify(aiDraftsMap));
  const aiDraftItems = Object.keys(aiDraftsMap).map((draftKey) => {
    const d = aiDraftsMap[draftKey] || {};
    const label = draftKey.startsWith('preset::')
      ? `预设 · ${draftKey.slice(8)}`
      : (draftKey.startsWith('worldbook::')
        ? `世界书 · ${draftKey.slice(11)}`
        : (draftKey.startsWith('persona::')
          ? `User人设 · ${draftKey === 'persona::__new__' ? '新建人设' : draftKey.slice(9)}`
          : draftKey));
    return {
      draftKey,
      label,
      selectedCount: Array.isArray(d.selected) ? d.selected.length : 0,
      refCount: Array.isArray(d.refSelected) ? d.refSelected.length : 0,
      instructionLen: typeof d.instruction === 'string' ? d.instruction.length : 0,
      bytes: getUtf8ByteLength(JSON.stringify(d)),
      updatedAt: Number(d.updatedAt) || 0,
    };
  }).sort((a, b) => b.bytes - a.bytes);

  const aiTplsArr = Array.isArray(extObj.aiInstructionTemplates) ? extObj.aiInstructionTemplates : [];
  const aiTplsBytes = getUtf8ByteLength(JSON.stringify(aiTplsArr));
  const aiTplsItems = aiTplsArr.map((t, idx) => ({
    id: String(t?.id || `idx:${idx}`),
    name: String(t?.name || `模板 #${idx + 1}`),
    contentPreview: String(t?.content || '').replace(/\s+/g, ' ').trim().slice(0, 60),
    bytes: getUtf8ByteLength(JSON.stringify(t || {})),
  })).sort((a, b) => b.bytes - a.bytes);

  const quickTplsArr = Array.isArray(extObj.quickTemplates) ? extObj.quickTemplates : [];
  const quickTplsBytes = getUtf8ByteLength(JSON.stringify(quickTplsArr));
  const quickTplsItems = quickTplsArr.map((t, idx) => ({
    id: String(t?.id || `idx:${idx}`),
    name: String(t?.name || `模板 #${idx + 1}`),
    contentPreview: String(t?.content || '').replace(/\s+/g, ' ').trim().slice(0, 60),
    bytes: getUtf8ByteLength(JSON.stringify(t || {})),
  })).sort((a, b) => b.bytes - a.bytes);

  const ignoredMap = extObj.ignoredPresetVars && typeof extObj.ignoredPresetVars === 'object' ? extObj.ignoredPresetVars : {};
  const ignoredVarsBytes = getUtf8ByteLength(JSON.stringify(ignoredMap));
  const ignoredVarItems = Object.keys(ignoredMap).map((presetKey) => {
    const raw = ignoredMap[presetKey] || {};
    return {
      presetKey,
      varCount: Array.isArray(raw.vars) ? raw.vars.length : 0,
      entryCount: Array.isArray(raw.entries) ? raw.entries.length : 0,
      bytes: getUtf8ByteLength(JSON.stringify(raw)),
    };
  }).sort((a, b) => b.bytes - a.bytes);

  const backendLogMetaMap = extObj.backendLogDays && typeof extObj.backendLogDays === 'object' ? extObj.backendLogDays : {};
  const backendLogMetaBytes = getUtf8ByteLength(JSON.stringify(backendLogMetaMap));

  const knownExtKeys = new Set([
    'mvuStarred', 'aiEditDrafts', 'aiInstructionTemplates',
    'quickTemplates', 'ignoredPresetVars', 'backendLogDays',
  ]);
  const otherExtKeys = Object.keys(extObj).filter((k) => !knownExtKeys.has(k));
  const otherExtBytes = otherExtKeys.reduce(
    (sum, k) => sum + getUtf8ByteLength(JSON.stringify({ [k]: extObj[k] })),
    0,
  );

  const snapList = Array.isArray(storeObj.snapshots) ? storeObj.snapshots : [];
  const snapById = new Map(snapList.map((s) => [s.id, s]));

  const payloadMap = readAllSnapshotPayloads();
  let payloadsTotalBytes = 0;
  const payloadItems = [];
  const orphanPayloadIds = [];

  Object.keys(payloadMap).forEach((id) => {
    const rawStr = stringifyWithRegExp(payloadMap[id]);
    const bytes = getUtf8ByteLength(rawStr);
    payloadsTotalBytes += bytes;
    const snap = snapById.get(id);
    if (!snap) {
      orphanPayloadIds.push(id);
      payloadItems.push({
        id,
        name: `孤儿载荷 (${id.slice(0, 8)})`,
        kind: 'orphan',
        targetName: '未关联任何快照',
        auto: false,
        pinned: false,
        orphan: true,
        bytes,
        updatedAt: 0,
      });
    } else {
      payloadItems.push({
        id,
        name: snap.name || id,
        kind: snap.kind || 'preset',
        targetName: snap.targetName || snap.presetName || '',
        auto: !!snap.auto,
        pinned: !!snap.pinned,
        orphan: false,
        bytes,
        updatedAt: snap.updatedAt || snap.createdAt || 0,
      });
    }
  });
  payloadItems.sort((a, b) => b.bytes - a.bytes);

  const backendItems = [];
  let backendTotalBytes = 0;
  snapList.forEach((s) => {
    if (!s || !s.payloadFile) return;
    const bytes = typeof s.payloadBytes === 'number' && s.payloadBytes > 0 ? s.payloadBytes : 0;
    backendTotalBytes += bytes;
    backendItems.push({
      id: s.id,
      fileName: normalizeBackendFileName(s.payloadFile) || s.payloadFile,
      name: s.name || s.id,
      kind: s.kind || 'preset',
      targetName: s.targetName || s.presetName || '',
      auto: !!s.auto,
      pinned: !!s.pinned,
      bytes,
      updatedAt: s.updatedAt || s.createdAt || 0,
    });
  });
  backendItems.sort((a, b) => b.bytes - a.bytes);

  const missingPayloadSnaps = snapList.filter((s) => s && s.mode === 'full' && !s.payloadFile && !payloadMap[s.id]);

  const drafts = state.mergeDrafts || { preset: null, worldbook: null };
  const presetDraftBytes = drafts.preset ? getUtf8ByteLength(stringifyWithRegExp(drafts.preset)) : 0;
  const wbDraftBytes = drafts.worldbook ? getUtf8ByteLength(stringifyWithRegExp(drafts.worldbook)) : 0;
  const draftsTotalBytes = presetDraftBytes + wbDraftBytes;

  let originLocalStorageBytes = 0;
  let tdLocalStorageBytes = 0;
  let tdLocalStorageKeys = 0;
  let otherLocalStorageBytes = 0;
  let otherLocalStorageKeys = 0;
  try {
    if (typeof localStorage !== 'undefined') {
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (!k) continue;
        const v = localStorage.getItem(k) || '';
        const sz = getUtf8ByteLength(k) + getUtf8ByteLength(v);
        originLocalStorageBytes += sz;
        const isTdKey = k === SNAPSHOT_PAYLOADS_STORAGE_KEY
          || k === MERGE_DRAFTS_STORAGE_KEY
          || k === EDIT_DRAFTS_STORAGE_KEY
          || /^taverndeck/i.test(k);
        if (isTdKey) {
          tdLocalStorageBytes += sz;
          tdLocalStorageKeys++;
        } else {
          otherLocalStorageBytes += sz;
          otherLocalStorageKeys++;
        }
      }
    }
  } catch (e) {}

  const devLogStats = getDevLogsStorageInfo();
  const extraLoadedBooks = Object.keys(state.extraLoadedBooks || {});
  const extraLoadedBooksCount = extraLoadedBooks.length;

  const autoUnpinnedCount = snapList.filter((s) => s && s.auto && !s.pinned).length;
  const fullUnpinnedCount = snapList.filter((s) => s && s.mode === 'full' && !s.pinned && (!!s.payloadFile || !!payloadMap[s.id])).length;

  return {
    globalVar: {
      key: STORAGE_KEY,
      totalBytes: globalTotalBytes,
      schemesBytes,
      schemeCount: (storeObj.schemes || []).length,
      settingsBytes,
      orbImageBytes,
      hasOrbImage: !!storeObj.settings?.orbImage,
      snapshotsMetaBytes,
      snapshotCount: snapList.length,
      mvuBytes,
      mvuItems,
      aiDraftsBytes,
      aiDraftItems,
      aiTplsBytes,
      aiTplsCount: aiTplsArr.length,
      aiTplsItems,
      quickTplsBytes,
      quickTplsCount: quickTplsArr.length,
      quickTplsItems,
      ignoredVarsBytes,
      ignoredVarItems,
      backendLogMetaBytes,
      backendLogMetaCount: Object.keys(backendLogMetaMap).length,
      otherExtBytes,
      otherExtKeys,
    },
    backend: {
      available: (hasTH('uploadTavernFile') && hasTH('getTavernFile') && hasTH('deleteTavernFile')) || !!getTTStore(),
      snapTotalBytes: backendTotalBytes,
      logTotalBytes: (() => {
        const logMap = storeObj.extensions?.backendLogDays || {};
        return Object.values(logMap).reduce((sum, it) => sum + (Number(it?.bytes) || 0), 0);
      })(),
      totalBytes: backendTotalBytes + (() => {
        const logMap = storeObj.extensions?.backendLogDays || {};
        return Object.values(logMap).reduce((sum, it) => sum + (Number(it?.bytes) || 0), 0);
      })(),
      items: backendItems,
      logItems: Object.values(storeObj.extensions?.backendLogDays || {})
        .filter((it) => it && it.date)
        .map((it) => ({
          date: it.date,
          fileName: normalizeBackendFileName(it.fileName) || `taverndeck_log_${it.date}.json`,
          count: Number(it.count) || 0,
          warnCount: Number(it.warnCount) || 0,
          errCount: Number(it.errCount) || 0,
          bytes: Number(it.bytes) || 0,
          updatedAt: Number(it.updatedAt) || 0,
        }))
        .sort((a, b) => b.date.localeCompare(a.date)),
    },
    localStorage: {
      quotaEstimateBytes: 5 * 1024 * 1024,
      originTotalBytes: originLocalStorageBytes,
      tdTotalBytes: tdLocalStorageBytes,
      tdKeyCount: tdLocalStorageKeys,
      otherBytes: otherLocalStorageBytes,
      otherKeyCount: otherLocalStorageKeys,
      payloadsKey: SNAPSHOT_PAYLOADS_STORAGE_KEY,
      payloadsTotalBytes,
      payloadItems,
      orphanPayloadIds,
      missingPayloadCount: missingPayloadSnaps.length,
      draftsKey: MERGE_DRAFTS_STORAGE_KEY,
      draftsTotalBytes,
      presetDraft: drafts.preset ? {
        title: `${drafts.preset.sourceName || drafts.preset.oldName} ⇄ ${drafts.preset.baseName || drafts.preset.newName}`,
        bytes: presetDraftBytes,
      } : null,
      wbDraft: drafts.worldbook ? {
        title: `${drafts.worldbook.sourceName || drafts.worldbook.oldName} ⇄ ${drafts.worldbook.baseName || drafts.worldbook.newName}`,
        bytes: wbDraftBytes,
      } : null,
    },
    memory: {
      devLogCount: devLogCount || devLogStats.count,
      devLogBytes: devLogStats.bytes,
      opStepCount: devLogStats.opStepCount,
      pendingBackendLogCount: pendingBackendLogs.length,
      extraLoadedBooksCount,
      extraLoadedBooks,
    },
    quickCounts: {
      autoUnpinnedCount,
      fullUnpinnedCount,
      orphanCount: orphanPayloadIds.length,
      missingPayloadCount: missingPayloadSnaps.length,
    },
    grandTotalBytes: globalTotalBytes + backendTotalBytes + (() => {
      const logMap = storeObj.extensions?.backendLogDays || {};
      return Object.values(logMap).reduce((sum, it) => sum + (Number(it?.bytes) || 0), 0);
    })() + tdLocalStorageBytes,
  };
}

export function cleanOrphanSnapshotPayloads() {
  const snapIds = new Set((state.store.snapshots || []).map((s) => s.id));
  const map = readAllSnapshotPayloads();
  let removed = 0;
  Object.keys(map).forEach((id) => {
    if (!snapIds.has(id)) {
      delete map[id];
      removed++;
    }
  });
  if (removed > 0) writeAllSnapshotPayloads(map);
  return removed;
}

function inspectLocalStorageValueHint(key, val) {
  const raw = String(val || '');
  const trimmed = raw.trim();
  if (!trimmed) {
    return {
      category: 'cache',
      categoryLabel: '缓存/临时',
      safety: 'safe',
      friendlyName: `空值记录 (${key})`,
      description: '存储内容为空字符串，可安全清理。',
    };
  }
  if (trimmed === 'true' || trimmed === 'false') {
    return {
      category: 'ext',
      categoryLabel: '其他扩展',
      safety: 'caution',
      friendlyName: key,
      description: `布尔开关状态标记（当前值：${trimmed}），可能属于某个扩展或界面选项。`,
    };
  }
  if (/^-?\d+(?:\.\d+)?$/.test(trimmed)) {
    return {
      category: 'ext',
      categoryLabel: '其他扩展',
      safety: 'caution',
      friendlyName: key,
      description: `数值状态记录（当前值：${trimmed}），可能属于某个扩展、计数或界面尺寸参数。`,
    };
  }
  if ((trimmed.startsWith('{') || trimmed.startsWith('[')) && trimmed.length <= 200000) {
    try {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed)) {
        return {
          category: 'ext',
          categoryLabel: '其他扩展',
          safety: 'caution',
          friendlyName: key,
          description: `JSON 列表数据（共 ${parsed.length} 项），建议点「预览」确认来源后再决定是否清理。`,
        };
      }
      if (parsed && typeof parsed === 'object') {
        const keys = Object.keys(parsed);
        const keySet = new Set(keys);
        if (keySet.has('stat_data') || keySet.has('initialized_lorebooks')) {
          return {
            category: 'th',
            categoryLabel: '酒馆助手',
            safety: 'caution',
            friendlyName: `MVU 变量数据 (${key})`,
            description: '检测到 stat_data / initialized_lorebooks 结构，属于 MVU 变量框架数据或缓存。',
          };
        }
        if (keySet.has('prompts') || (keySet.has('temperature') && keySet.has('max_context'))) {
          return {
            category: 'st',
            categoryLabel: '酒馆核心',
            safety: 'caution',
            friendlyName: `预设数据缓存 (${key})`,
            description: '检测到预设提示词或生成参数结构，可能为酒馆预设本地备份或草稿。',
          };
        }
        if (keySet.has('entries') && (keySet.has('scan_depth') || keySet.has('name'))) {
          return {
            category: 'st',
            categoryLabel: '酒馆核心',
            safety: 'caution',
            friendlyName: `世界书数据缓存 (${key})`,
            description: '检测到世界书条目结构，可能为世界书本地缓存或草稿。',
          };
        }
        const posKeys = ['x', 'y', 'left', 'top', 'width', 'height', 'collapsed', 'open'];
        if (keys.length > 0 && keys.length <= 8 && keys.every((k) => posKeys.includes(k))) {
          return {
            category: 'cache',
            categoryLabel: '缓存/临时',
            safety: 'safe',
            friendlyName: `窗口位置/尺寸 (${key})`,
            description: '记录某个悬浮窗或面板的坐标、尺寸与折叠状态，清除后通常仅恢复默认布局。',
          };
        }
        const previewKeys = keys.slice(0, 4).join('、');
        return {
          category: 'ext',
          categoryLabel: '其他扩展',
          safety: 'caution',
          friendlyName: key,
          description: keys.length > 0
            ? `JSON 配置对象（含 ${previewKeys}${keys.length > 4 ? ' 等' : ''} 共 ${keys.length} 个字段），可点「预览」查看详情。`
            : '空 JSON 对象（{}），可点「预览」确认后清理。',
        };
      }
    } catch (e) {}
  }
  return {
    category: 'ext',
    categoryLabel: '其他扩展',
    safety: 'caution',
    friendlyName: key,
    description: `其他扩展或网页存储的文本数据（${raw.length} 字符），建议点「预览」确认归属后再清理。`,
  };
}

function classifyLocalStorageEntry(key, val, snapIds) {
  if (key === MERGE_DRAFTS_STORAGE_KEY) {
    return {
      isTd: true,
      safety: 'safe',
      category: 'td',
      categoryLabel: '本插件',
      friendlyName: 'TavernDeck 对比缝合草稿',
      description: '未保存的预设/世界书对比缝合临时进度，清除后不影响已保存的预设和世界书。',
    };
  }
  if (key === EDIT_DRAFTS_STORAGE_KEY) {
    return {
      isTd: true,
      safety: 'safe',
      category: 'td',
      categoryLabel: '本插件',
      friendlyName: 'TavernDeck 内容编辑草稿',
      description: '未保存的预设/世界书/条目正文编辑草稿，防止意外刷新丢失，可安全清理。',
    };
  }
  if (key === SNAPSHOT_PAYLOADS_STORAGE_KEY) {
    const map = readAllSnapshotPayloads();
    const mapKeys = Object.keys(map);
    const allOrphans = mapKeys.length === 0 || mapKeys.every((id) => !snapIds.has(id));
    return {
      isTd: true,
      safety: allOrphans ? 'safe' : 'caution',
      category: 'td',
      categoryLabel: '本插件',
      friendlyName: 'TavernDeck 旧版快照载荷',
      description: allOrphans
        ? '仅包含未关联任何快照的孤儿遗留数据，可安全清除释放配额。'
        : '旧版浏览器本地完整快照数据，建议优先点击「迁至后端」，或确认无需保留后再清除。',
    };
  }
  if (/^taverndeck/i.test(key)) {
    return {
      isTd: true,
      safety: 'caution',
      category: 'td',
      categoryLabel: '本插件',
      friendlyName: `TavernDeck 数据 (${key})`,
      description: '本插件关联的本地存储数据。',
    };
  }

  if (/(?:tavern[-_]?helper|js[-_]?slash[-_]?runner|^jsr[-_.]|^th[-_.])/i.test(key)) {
    const isCache = /log|cache|temp|tmp|debug|history/i.test(key);
    const isAudio = /audio|bgm|ambient/i.test(key);
    return {
      isTd: false,
      safety: isCache ? 'safe' : 'caution',
      category: 'th',
      categoryLabel: '酒馆助手',
      friendlyName: isCache ? '酒馆助手缓存/日志' : (isAudio ? '酒馆助手音频设置' : '酒馆助手配置/状态'),
      description: isCache
        ? '酒馆助手 (TavernHelper) 产生的临时缓存或调试日志，可安全清理。'
        : (isAudio
          ? '酒馆助手背景音乐 (BGM) / 音效播放列表或音量设置。'
          : '酒馆助手 (TavernHelper / JS-Slash-Runner) 的本地配置或脚本运行状态。'),
    };
  }
  if (/(?:ejs[-_]?template|st[-_]?prompt[-_]?template|prompt[-_]?template)/i.test(key)) {
    const isCache = /cache|compile/i.test(key);
    return {
      isTd: false,
      safety: isCache ? 'safe' : 'caution',
      category: 'th',
      categoryLabel: '酒馆助手',
      friendlyName: isCache ? '提示词模板编译缓存' : '提示词模板语法配置',
      description: isCache
        ? 'ST-Prompt-Template (EJS) 的模板编译缓存，清除后会自动重建。'
        : 'ST-Prompt-Template (EJS) 插件的功能开关或编译设置。',
    };
  }
  if (/(?:^mvu[-_.]|mag[-_]?var[-_]?update)/i.test(key)) {
    const isCache = /cache|temp|draft/i.test(key);
    return {
      isTd: false,
      safety: isCache ? 'safe' : 'caution',
      category: 'th',
      categoryLabel: '酒馆助手',
      friendlyName: 'MVU 变量框架本地数据',
      description: 'MagVarUpdate (MVU) 变量框架的本地状态或缓存记录。',
    };
  }

  if (/^(?:account|st[-_]?account|user[-_]?account|csrf|session|auth[-_]?token)/i.test(key) || /accountstorage/i.test(key)) {
    return {
      isTd: false,
      safety: 'caution',
      category: 'st',
      categoryLabel: '酒馆核心',
      friendlyName: '酒馆账号/会话状态',
      description: 'SillyTavern 登录账号或会话标识（accountStorage），清除后可能需要重新选择用户或登录。',
    };
  }
  if (/movingui|movable[-_]?panels?|nav[-_]?bar|top[-_]?settings|drawer[-_]?state|panel[-_]?(?:pos|size|rect|state)|sidebar|left[-_]?nav|right[-_]?nav/i.test(key)) {
    return {
      isTd: false,
      safety: 'safe',
      category: 'st',
      categoryLabel: '酒馆核心',
      friendlyName: '酒馆界面布局与面板位置',
      description: '记录酒馆可移动面板、侧边栏或抽屉的展开/位置状态，清除后仅恢复默认窗口布局。',
    };
  }
  if (/^(?:st[-_.]|sillytavern[-_.])?(?:theme|custom[-_]?css|css[-_]?var|background|bg[-_]|font[-_]|ui[-_]?theme|blur|opacity)/i.test(key) || /^power_user/i.test(key)) {
    return {
      isTd: false,
      safety: 'caution',
      category: 'st',
      categoryLabel: '酒馆核心',
      friendlyName: '酒馆外观与主题设置',
      description: 'SillyTavern 的界面主题、字体、背景或视觉外观本地设置。',
    };
  }
  if (/^(?:language|locale|i18next|st[-_]?lang)/i.test(key)) {
    return {
      isTd: false,
      safety: 'caution',
      category: 'st',
      categoryLabel: '酒馆核心',
      friendlyName: '酒馆界面语言设置',
      description: '记录当前选择的界面语言或 i18n 本地化翻译缓存，清除后将恢复默认语言。',
    };
  }
  if (/^(?:selected[-_]|last[-_]?(?:char|chat|group|preset)|active[-_]?(?:char|preset)|character[-_]?sort|character[-_]?filter|world[-_]?info|worldinfo|chat[-_]?completion|text[-_]?completion|oai[-_]|kobold|novelai|openai|claude|anthropic|google|makersuite|openrouter|deepseek|proxy[-_]|connection[-_]?profile|sillytavern|st[-_.])/i.test(key)) {
    const isUiState = /(?:sort|filter|scroll|collapsed|expanded|last[-_]|selected[-_])/i.test(key);
    return {
      isTd: false,
      safety: isUiState ? 'safe' : 'caution',
      category: 'st',
      categoryLabel: '酒馆核心',
      friendlyName: isUiState ? '酒馆列表排序/选中状态' : '酒馆核心配置状态',
      description: isUiState
        ? '记录酒馆角色/聊天/世界书的排序、筛选或最近选中项，清除后仅恢复默认视图。'
        : 'SillyTavern 原生功能的本地配置或连接状态记录。',
    };
  }

  if (/eruda|vconsole/i.test(key)) {
    return {
      isTd: false,
      safety: 'safe',
      category: 'ext',
      categoryLabel: '其他扩展',
      friendlyName: '移动端调试控制台 (Eruda/vConsole)',
      description: '移动端网页调试工具的面板位置与开关状态，可安全清理。',
    };
  }
  if (/codemirror|monaco|ace[-_]?editor/i.test(key)) {
    return {
      isTd: false,
      safety: 'safe',
      category: 'ext',
      categoryLabel: '其他扩展',
      friendlyName: '代码编辑器本地状态',
      description: '网页代码编辑器记录的光标、折叠或历史状态，可安全清理。',
    };
  }
  if (/^(?:qr[-_.]|quick[-_]?reply)/i.test(key)) {
    return {
      isTd: false,
      safety: 'caution',
      category: 'ext',
      categoryLabel: '其他扩展',
      friendlyName: '快速回复 (Quick Reply) 状态',
      description: '酒馆快速回复扩展的本地配置或按钮栏状态。',
    };
  }
  if (/(?:tts|sovits|vits|silero|elevenlabs|edge[-_]?tts)/i.test(key)) {
    return {
      isTd: false,
      safety: 'caution',
      category: 'ext',
      categoryLabel: '其他扩展',
      friendlyName: '语音合成 (TTS) 扩展设置',
      description: '语音合成扩展的音色、语速或接口本地配置。',
    };
  }
  if (/(?:memory|summary|vector|rag|embedding|chromadb|vectra)/i.test(key)) {
    const isCache = /cache|index|embed/i.test(key);
    return {
      isTd: false,
      safety: isCache ? 'safe' : 'caution',
      category: 'ext',
      categoryLabel: '其他扩展',
      friendlyName: isCache ? '记忆/向量索引缓存' : '记忆/总结扩展配置',
      description: isCache
        ? '记忆增强或向量检索扩展的本地缓存数据，清除后通常可重新生成。'
        : '记忆增强、聊天总结或向量检索扩展的本地设置。',
    };
  }
  if (/(?:^sd[-_.]|stable[-_]?diffusion|comfy|expression|sprite|live2d|vrm)/i.test(key)) {
    return {
      isTd: false,
      safety: 'caution',
      category: 'ext',
      categoryLabel: '其他扩展',
      friendlyName: '立绘/生图扩展配置',
      description: '角色立绘、Live2D 或 AI 生图扩展的本地配置或位置状态。',
    };
  }
  if (/(?:translate|immersive|bing[-_]?trans|deepl)/i.test(key)) {
    const isCache = /cache/i.test(key);
    return {
      isTd: false,
      safety: isCache ? 'safe' : 'caution',
      category: 'ext',
      categoryLabel: '其他扩展',
      friendlyName: isCache ? '翻译扩展译文缓存' : '翻译扩展本地配置',
      description: isCache
        ? '聊天翻译扩展缓存的译文数据，清除后可重新翻译。'
        : '聊天翻译扩展的本地接口或偏好设置。',
    };
  }

  if (/(?:^|[_\-.])(cache|temp|tmp|log|logs|history|draft|drafts|backup|debug|toast|scroll|recent|search|telemetry|analytics|collapsed|expanded)(?:$|[_\-.])/i.test(key)
    || /cache|temp|draft|history/i.test(key)) {
    return {
      isTd: false,
      safety: 'safe',
      category: 'cache',
      categoryLabel: '缓存/临时',
      friendlyName: key,
      description: '疑似缓存、折叠状态、历史记录或临时状态数据，清除后通常会自动重建，可安全释放空间。',
    };
  }

  return Object.assign({ isTd: false }, inspectLocalStorageValueHint(key, val));
}

export function getLocalStorageEntriesDiagnostics() {
  const quotaEstimateBytes = 5 * 1024 * 1024;
  const items = [];
  let totalBytes = 0;
  let tdBytes = 0;
  let safeBytes = 0;
  let safeCount = 0;
  let cautionCount = 0;
  let tdCount = 0;

  try {
    if (typeof localStorage !== 'undefined') {
      const snapIds = new Set((state.store?.snapshots || []).map((s) => s.id));
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (!key) continue;
        const val = localStorage.getItem(key) || '';
        const bytes = getUtf8ByteLength(key) + getUtf8ByteLength(val);
        totalBytes += bytes;

        const info = classifyLocalStorageEntry(key, val, snapIds);
        if (info.isTd) {
          tdBytes += bytes;
          tdCount++;
        }
        if (info.safety === 'safe') {
          safeBytes += bytes;
          safeCount++;
        } else {
          cautionCount++;
        }

        items.push({
          key,
          friendlyName: info.friendlyName,
          description: info.description,
          safety: info.safety,
          category: info.category,
          categoryLabel: info.categoryLabel,
          isTd: info.isTd,
          bytes,
        });
      }
    }
  } catch (e) {
    logWarn('读取 localStorage 诊断列表失败', e);
  }

  items.sort((a, b) => b.bytes - a.bytes);
  return {
    quotaEstimateBytes,
    totalBytes,
    tdBytes,
    otherBytes: Math.max(0, totalBytes - tdBytes),
    safeBytes,
    safeCount,
    cautionCount,
    tdCount,
    items,
  };
}

export function getLocalStorageItemPreview(key, maxLen = 8000) {
  try {
    if (typeof localStorage === 'undefined' || !key) return { exists: false, text: '', truncated: false, totalChars: 0, bytes: 0 };
    const raw = localStorage.getItem(key);
    if (raw === null) return { exists: false, text: '', truncated: false, totalChars: 0, bytes: 0 };
    const bytes = getUtf8ByteLength(key) + getUtf8ByteLength(raw);
    const truncated = raw.length > maxLen;
    return {
      exists: true,
      text: truncated ? raw.slice(0, maxLen) : raw,
      truncated,
      totalChars: raw.length,
      bytes,
    };
  } catch (e) {
    return { exists: false, text: '', truncated: false, totalChars: 0, bytes: 0 };
  }
}

let lsRecycleBin = [];
let lsTrashLoadedFromBackend = false;

function syncLsTrashToBackend() {
  const ttStore = getTTStore();
  if (!hasTH('uploadTavernFile') && !ttStore) return Promise.resolve();
  try {
    if (lsRecycleBin.length === 0) {
      const prevFile = state.store?.extensions?.lsTrashMeta?.fileName;
      if (state.store?.extensions?.lsTrashMeta) {
        delete state.store.extensions.lsTrashMeta;
        saveStore(state.store, { silent: true });
      }
      if (prevFile) return deleteBackendFileByName(prevFile, { silent: true });
      return Promise.resolve();
    }
    const jsonStr = JSON.stringify({ app: 'TavernDeck', updatedAt: Date.now(), batches: lsRecycleBin });
    const bytes = getUtf8ByteLength(jsonStr);
    const prevFile = state.store?.extensions?.lsTrashMeta?.fileName || '';
    const uploadTask = ttStore
      ? ttStore.setBlob({ namespace: STORAGE_KEY, table: 'trash', key: LS_TRASH_FILE, data: jsonToBlob(jsonStr) })
          .then(() => makeTTStoreRef('trash', LS_TRASH_FILE))
      : callTH('uploadTavernFile', LS_TRASH_FILE, utf8ToBase64(jsonStr));
    return uploadTask.then((actualName) => {
      const fileName = normalizeBackendFileName(actualName) || LS_TRASH_FILE;
      if (prevFile && prevFile !== fileName) {
        deleteBackendFileByName(prevFile, { silent: true });
      }
      state.store.extensions = state.store.extensions || {};
      state.store.extensions.lsTrashMeta = { fileName, bytes, updatedAt: Date.now() };
      saveStore(state.store, { silent: true });
    }).catch((err) => {
      logWarn('同步 localStorage 回收站到后端失败', err);
    });
  } catch (e) {
    return Promise.resolve();
  }
}

export async function loadLsTrashFromBackendIfNeeded() {
  if (lsTrashLoadedFromBackend) return lsRecycleBin;
  lsTrashLoadedFromBackend = true;
  const metaFile = state.store?.extensions?.lsTrashMeta?.fileName;
  const ttStore = getTTStore();
  if (!metaFile && !hasTH('getTavernFile') && !ttStore) return lsRecycleBin;
  try {
    const doc = await readBackendLogJson([metaFile, ttStore ? makeTTStoreRef('trash', LS_TRASH_FILE) : '', LS_TRASH_FILE]);
    if (doc && Array.isArray(doc.batches) && lsRecycleBin.length === 0) {
      lsRecycleBin = doc.batches.slice(0, MAX_LS_TRASH_BATCHES);
    }
  } catch (e) {}
  return lsRecycleBin;
}

export function getLsTrashBatches() {
  return lsRecycleBin.slice();
}

export function getLsTrashTotalCount() {
  return lsRecycleBin.reduce((sum, b) => sum + (Array.isArray(b.entries) ? b.entries.length : 0), 0);
}

function recordLsTrashBatch(entries, label) {
  if (!Array.isArray(entries) || entries.length === 0) return;
  const totalBytes = entries.reduce((sum, it) => sum + (it.bytes || 0), 0);
  lsRecycleBin.unshift({
    id: genId(),
    deletedAt: Date.now(),
    label: label || `清理 ${entries.length} 项`,
    totalBytes,
    entries,
  });
  if (lsRecycleBin.length > MAX_LS_TRASH_BATCHES) {
    lsRecycleBin.length = MAX_LS_TRASH_BATCHES;
  }
  lsTrashLoadedFromBackend = true;
  syncLsTrashToBackend();
}

export function restoreLsTrashItem(batchId, key) {
  const batch = lsRecycleBin.find((b) => b.id === batchId);
  if (!batch) return { ok: false, error: '未找到该回收站批次' };
  const idx = (batch.entries || []).findIndex((e) => e.key === key);
  if (idx < 0) return { ok: false, error: '未找到该条目' };
  const ent = batch.entries[idx];
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(ent.key, ent.value);
    }
  } catch (e) {
    return { ok: false, error: '浏览器本地存储空间不足，无法恢复该项，请先清理其他项目' };
  }
  if (ent.key === SNAPSHOT_PAYLOADS_STORAGE_KEY) snapshotPayloadCache = null;
  if (ent.key === MERGE_DRAFTS_STORAGE_KEY) state.mergeDrafts = loadMergeDrafts();
  batch.entries.splice(idx, 1);
  if (batch.entries.length === 0) {
    lsRecycleBin = lsRecycleBin.filter((b) => b.id !== batchId);
  } else {
    batch.totalBytes = batch.entries.reduce((s, x) => s + (x.bytes || 0), 0);
  }
  syncLsTrashToBackend();
  return { ok: true, restoredCount: 1, key: ent.key, friendlyName: ent.friendlyName || ent.key };
}

export function restoreLsTrashBatch(batchId) {
  const batch = lsRecycleBin.find((b) => b.id === batchId);
  if (!batch) return { ok: false, restoredCount: 0, error: '未找到该回收站批次' };
  let restoredCount = 0;
  const kept = [];
  let lastErr = '';
  (batch.entries || []).forEach((ent) => {
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(ent.key, ent.value);
      }
      if (ent.key === SNAPSHOT_PAYLOADS_STORAGE_KEY) snapshotPayloadCache = null;
      if (ent.key === MERGE_DRAFTS_STORAGE_KEY) state.mergeDrafts = loadMergeDrafts();
      restoredCount++;
    } catch (e) {
      lastErr = '浏览器本地存储空间不足，部分条目未能恢复';
      kept.push(ent);
    }
  });
  if (kept.length === 0) {
    lsRecycleBin = lsRecycleBin.filter((b) => b.id !== batchId);
  } else {
    batch.entries = kept;
    batch.totalBytes = kept.reduce((s, x) => s + (x.bytes || 0), 0);
  }
  if (restoredCount > 0) syncLsTrashToBackend();
  return { ok: restoredCount > 0, restoredCount, error: lastErr };
}

export function deleteLsTrashBatch(batchId) {
  const prevLen = lsRecycleBin.length;
  lsRecycleBin = lsRecycleBin.filter((b) => b.id !== batchId);
  if (lsRecycleBin.length !== prevLen) syncLsTrashToBackend();
}

export function clearLsTrash() {
  lsRecycleBin = [];
  lsTrashLoadedFromBackend = true;
  syncLsTrashToBackend();
}

export function deleteLocalStorageKey(key, opts = {}) {
  if (typeof localStorage === 'undefined' || !key) return 0;
  const raw = localStorage.getItem(key);
  if (raw === null) return 0;
  const bytes = getUtf8ByteLength(key) + getUtf8ByteLength(raw);

  if (!opts.skipTrash) {
    const snapIds = new Set((state.store?.snapshots || []).map((s) => s.id));
    const info = classifyLocalStorageEntry(key, raw, snapIds);
    recordLsTrashBatch([{
      key,
      value: raw,
      bytes,
      friendlyName: info.friendlyName,
      categoryLabel: info.categoryLabel,
    }], `清除「${info.friendlyName}」`);
  }

  localStorage.removeItem(key);

  if (key === SNAPSHOT_PAYLOADS_STORAGE_KEY) {
    snapshotPayloadCache = {};
    repairMissingSnapshotPayloads();
  } else if (key === MERGE_DRAFTS_STORAGE_KEY) {
    state.mergeDrafts = { preset: null, worldbook: null };
  }
  return bytes;
}

export function cleanSafeLocalStorageKeys(keys) {
  const list = Array.isArray(keys) ? keys : [];
  const snapIds = new Set((state.store?.snapshots || []).map((s) => s.id));
  const trashEntries = [];
  list.forEach((k) => {
    if (typeof localStorage === 'undefined' || !k) return;
    const raw = localStorage.getItem(k);
    if (raw === null) return;
    const bytes = getUtf8ByteLength(k) + getUtf8ByteLength(raw);
    const info = classifyLocalStorageEntry(k, raw, snapIds);
    trashEntries.push({
      key: k,
      value: raw,
      bytes,
      friendlyName: info.friendlyName,
      categoryLabel: info.categoryLabel,
    });
  });
  if (trashEntries.length > 0) {
    recordLsTrashBatch(trashEntries, `一键清理建议项 (${trashEntries.length} 项)`);
  }

  let count = 0;
  let freedBytes = 0;
  list.forEach((k) => {
    const freed = deleteLocalStorageKey(k, { skipTrash: true });
    if (freed > 0) {
      count++;
      freedBytes += freed;
    }
  });
  return { count, freedBytes };
}

export function repairMissingSnapshotPayloads() {
  const map = readAllSnapshotPayloads();
  let repaired = 0;
  (state.store.snapshots || []).forEach((s) => {
    if (s && s.mode === 'full' && !s.payloadFile && !map[s.id]) {
      s.mode = 'state';
      s.payloadBytes = 0;
      repaired++;
    }
  });
  if (repaired > 0) saveStore(state.store);
  return repaired;
}

export function clearMvuStarredChat(chatKey) {
  const map = state.store?.extensions?.mvuStarred;
  if (!map || !Object.prototype.hasOwnProperty.call(map, chatKey)) return false;
  delete map[chatKey];
  saveStore(state.store);
  return true;
}

export function clearAllMvuStarred() {
  if (!state.store?.extensions?.mvuStarred) return 0;
  const count = Object.keys(state.store.extensions.mvuStarred).length;
  delete state.store.extensions.mvuStarred;
  saveStore(state.store);
  return count;
}

export function clearAiEditDraftItem(draftKey) {
  const map = state.store?.extensions?.aiEditDrafts;
  if (!map || !Object.prototype.hasOwnProperty.call(map, draftKey)) return false;
  delete map[draftKey];
  if (Object.keys(map).length === 0) delete state.store.extensions.aiEditDrafts;
  saveStore(state.store);
  return true;
}

export function clearAllAiEditDrafts() {
  const map = state.store?.extensions?.aiEditDrafts;
  if (!map) return 0;
  const count = Object.keys(map).length;
  delete state.store.extensions.aiEditDrafts;
  saveStore(state.store);
  return count;
}

export function deleteAiInstructionTemplate(tplId) {
  const list = state.store?.extensions?.aiInstructionTemplates;
  if (!Array.isArray(list)) return false;
  const next = list.filter((t, idx) => String(t?.id || `idx:${idx}`) !== tplId);
  if (next.length === list.length) return false;
  state.store.extensions.aiInstructionTemplates = next;
  saveStore(state.store);
  return true;
}

export function clearAiInstructionTemplates() {
  if (!state.store?.extensions) return 0;
  const list = state.store.extensions.aiInstructionTemplates;
  const count = Array.isArray(list) ? list.length : 0;
  state.store.extensions.aiInstructionTemplates = [];
  saveStore(state.store);
  return count;
}

export function deleteQuickTemplate(tplId) {
  const list = state.store?.extensions?.quickTemplates;
  if (!Array.isArray(list)) return false;
  const next = list.filter((t, idx) => String(t?.id || `idx:${idx}`) !== tplId);
  if (next.length === list.length) return false;
  if (next.length === 0) delete state.store.extensions.quickTemplates;
  else state.store.extensions.quickTemplates = next;
  saveStore(state.store);
  return true;
}

export function clearQuickTemplates() {
  if (!state.store?.extensions?.quickTemplates) return 0;
  const count = Array.isArray(state.store.extensions.quickTemplates) ? state.store.extensions.quickTemplates.length : 0;
  delete state.store.extensions.quickTemplates;
  saveStore(state.store);
  return count;
}

export function clearIgnoredPresetVarsItem(presetKey) {
  const map = state.store?.extensions?.ignoredPresetVars;
  if (!map || !Object.prototype.hasOwnProperty.call(map, presetKey)) return false;
  delete map[presetKey];
  if (Object.keys(map).length === 0) delete state.store.extensions.ignoredPresetVars;
  saveStore(state.store);
  return true;
}

export function clearAllIgnoredPresetVars() {
  const map = state.store?.extensions?.ignoredPresetVars;
  if (!map) return 0;
  const count = Object.keys(map).length;
  delete state.store.extensions.ignoredPresetVars;
  saveStore(state.store);
  return count;
}

export async function cleanAutoBackupSnapshots() {
  const list = state.store.snapshots || [];
  const kept = [];
  const toDelete = [];
  list.forEach((s) => {
    if (s && s.auto && !s.pinned) toDelete.push(s);
    else if (s) kept.push(s);
  });
  if (toDelete.length === 0) return 0;

  await Promise.all(toDelete.map((s) => deleteSnapshotPayload(s)));
  toDelete.forEach((s) => {
    if (state.lastUndoSnapshotId === s.id) state.lastUndoSnapshotId = null;
  });
  state.store.snapshots = kept;
  saveStore(state.store);
  return toDelete.length;
}

export async function slimAllUnpinnedFullSnapshots() {
  const map = readAllSnapshotPayloads();
  const targets = (state.store.snapshots || []).filter((s) => s && s.mode === 'full' && !s.pinned);
  if (targets.length === 0) return 0;

  await Promise.all(targets.map(async (s) => {
    if (s.payloadFile) {
      await deleteBackendFileByName(s.payloadFile);
      delete s.payloadFile;
    }
    if (Object.prototype.hasOwnProperty.call(map, s.id)) {
      delete map[s.id];
    }
    s.mode = 'state';
    s.payloadBytes = 0;
    s.updatedAt = Date.now();
  }));
  writeAllSnapshotPayloads(map);
  saveStore(state.store);
  return targets.length;
}

export async function migrateLocalSnapshotsToBackend() {
  if (!hasTH('uploadTavernFile') && !getTTStore()) {
    throw new Error('当前环境不支持后端文件上传或 TauriTavern 扩展存储接口');
  }
  const map = readAllSnapshotPayloads();
  const ids = Object.keys(map);
  if (ids.length === 0) return { migrated: 0, orphansRemoved: 0 };

  const snapById = new Map((state.store.snapshots || []).map((s) => [s.id, s]));
  let migrated = 0;
  let orphansRemoved = 0;

  try {
    for (const id of ids) {
      const snap = snapById.get(id);
      if (!snap) {
        delete map[id];
        orphansRemoved++;
        continue;
      }
      const saved = await setSnapshotPayload(id, map[id], { prevFileName: snap.payloadFile });
      if (saved.fileName) {
        snap.payloadFile = saved.fileName;
        snap.payloadBytes = saved.bytes;
        delete map[id];
        migrated++;
      }
    }
  } finally {
    writeAllSnapshotPayloads(map);
    saveStore(state.store);
  }
  return { migrated, orphansRemoved };
}

const pendingBackendLogs = [];
let backendLogFlushTimer = null;
let backendLogTaskChain = Promise.resolve();

function getLocalDateStr(ts = Date.now()) {
  const d = new Date(ts);
  const pad = (n) => (n < 10 ? `0${n}` : String(n));
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

async function readBackendLogJson(candidates) {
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
        } catch (e) {}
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
            if (text) return JSON.parse(text);
          }
        } catch (e) {}
      }
    }
  }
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
    const batch = pendingBackendLogs.splice(0, pendingBackendLogs.length);
    const byDate = new Map();
    batch.forEach((item) => {
      const d = item.date || getLocalDateStr(item.ts || Date.now());
      if (!byDate.has(d)) byDate.set(d, []);
      byDate.get(d).push(item);
    });

    for (const [date, items] of byDate.entries()) {
      try {
        const curMeta = state.store?.extensions?.backendLogDays?.[date] || null;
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

        state.store.extensions = state.store.extensions || {};
        state.store.extensions.backendLogDays = state.store.extensions.backendLogDays || {};
        state.store.extensions.backendLogDays[date] = {
          date,
          fileName,
          count: combined.length,
          warnCount,
          errCount,
          bytes,
          updatedAt,
        };
        saveStore(state.store, { silent: true });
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
  const meta = state.store?.extensions?.backendLogDays?.[date] || null;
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
  backendLogTaskChain = backendLogTaskChain.then(async () => {
    const map = state.store?.extensions?.backendLogDays;
    const meta = map?.[date] || null;
    const targetFile = meta?.fileName || `taverndeck_log_${date}.json`;
    await deleteBackendFileByName(targetFile, { strict: !!meta?.fileName, silent: true });
    if (map && Object.prototype.hasOwnProperty.call(map, date)) {
      delete map[date];
      if (Object.keys(map).length === 0) delete state.store.extensions.backendLogDays;
      saveStore(state.store, { silent: true });
    }
  });
  return backendLogTaskChain;
}

export function clearAllBackendLogDays() {
  pendingBackendLogs.length = 0;
  if (backendLogFlushTimer) {
    clearTimeout(backendLogFlushTimer);
    backendLogFlushTimer = null;
  }
  backendLogTaskChain = backendLogTaskChain.then(async () => {
    const map = state.store?.extensions?.backendLogDays;
    if (!map) return 0;
    const dates = Object.keys(map);
    for (const d of dates) {
      const f = map[d]?.fileName || `taverndeck_log_${d}.json`;
      await deleteBackendFileByName(f, { silent: true });
    }
    delete state.store.extensions.backendLogDays;
    saveStore(state.store, { silent: true });
    return dates.length;
  });
  return backendLogTaskChain;
}
