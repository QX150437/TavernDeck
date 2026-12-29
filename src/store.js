import {
  STORAGE_KEY, SCHEMA_VERSION,
  getTTStore, hasTH, callTH, notify, genId, makeItemKey, cloneItemRef, logWarn, logError,
  normToastSec, normToastMaxCount, normToastDedupeMode,
} from './utils.js';
import {
  SNAPSHOT_PAYLOADS_STORAGE_KEY,
  configureStorageBackend,
  getUtf8ByteLength,
  serializeRegExpDeep,
  reviveRegExpDeep,
  stringifyWithRegExp,
  parseWithRegExp,
  normalizeBackendFileName,
  invalidateSnapshotPayloadCache,
  readAllSnapshotPayloads,
  writeAllSnapshotPayloads,
  setSnapshotPayloadLocal,
  hasSnapshotPayload,
  getSnapshotPayload,
  setSnapshotPayload,
  deleteSnapshotPayload,
  getSnapshotPayloadSizeBytes,
  isBackendStorageAvailable,
  enqueueBackendLogPersist,
  flushBackendLogQueue,
  getBackendLogDayDetail,
  deleteBackendLogDay,
  clearAllBackendLogDays,
  enqueueBackendHostLogPersist,
  flushBackendHostLogQueue,
  getBackendHostLogDayDetail,
  deleteBackendHostLogDay,
  clearAllBackendHostLogDays,
  readBackendJsonFile,
  writeBackendJsonFile,
  deleteBackendJsonFile,
} from './storage-backend.js';
import {
  MERGE_DRAFTS_STORAGE_KEY,
  EDIT_DRAFTS_STORAGE_KEY,
  configureStorageDiag,
  getLocalStorageEntriesDiagnostics,
  getLocalStorageItemPreview,
  loadLsTrashFromBackendIfNeeded,
  getLsTrashBatches,
  getLsTrashTotalCount,
  restoreLsTrashItem,
  restoreLsTrashBatch,
  deleteLsTrashBatch,
  clearLsTrash,
  deleteLocalStorageKey,
  cleanSafeLocalStorageKeys,
} from './storage-diag.js';

export {
  serializeRegExpDeep,
  reviveRegExpDeep,
  setSnapshotPayloadLocal,
  hasSnapshotPayload,
  getSnapshotPayload,
  setSnapshotPayload,
  deleteSnapshotPayload,
  getSnapshotPayloadSizeBytes,
  isBackendStorageAvailable,
  enqueueBackendLogPersist,
  flushBackendLogQueue,
  getBackendLogDayDetail,
  deleteBackendLogDay,
  clearAllBackendLogDays,
  enqueueBackendHostLogPersist,
  flushBackendHostLogQueue,
  getBackendHostLogDayDetail,
  deleteBackendHostLogDay,
  clearAllBackendHostLogDays,
  readBackendJsonFile,
  writeBackendJsonFile,
  deleteBackendJsonFile,
  getLocalStorageEntriesDiagnostics,
  getLocalStorageItemPreview,
  loadLsTrashFromBackendIfNeeded,
  getLsTrashBatches,
  getLsTrashTotalCount,
  restoreLsTrashItem,
  restoreLsTrashBatch,
  deleteLsTrashBatch,
  clearLsTrash,
  deleteLocalStorageKey,
  cleanSafeLocalStorageKeys,
};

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
  if (session.v === 3 && Array.isArray(session.sourceList) && Array.isArray(session.baseList)) {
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

  return null;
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

export const DEFAULT_TOOLS_LAYOUT = {
  common: ['presetManager', 'worldbookManager', 'characterManager', 'personaManager', 'mvuViewer', 'favorites', 'notes', 'companion', 'assistCenter'],
  tools: ['snapshots', 'globalSearch', 'presetMerge', 'wbMerge', 'regexManager', 'apiManager'],
  system: ['storageManager', 'logs'],
};

const TOOLS_ZONE_KEYS = ['common', 'tools', 'system'];

export const DEFAULT_CONFIRM_OPTIONS = {
  deleteData: true,
  clearAndTrash: true,
  discardDraft: true,
  saveAndApply: true,
  unbindAndRemove: false,
  clearCacheAndLogs: false,
  clearAiInputs: false,
};

export function normalizeToolsLayout(raw) {
  const knownIds = new Set();
  TOOLS_ZONE_KEYS.forEach((zone) => {
    DEFAULT_TOOLS_LAYOUT[zone].forEach((id) => knownIds.add(id));
  });

  const out = { common: [], tools: [], system: [] };
  const seen = new Set();
  if (raw && typeof raw === 'object') {
    TOOLS_ZONE_KEYS.forEach((zone) => {
      const list = Array.isArray(raw[zone]) ? raw[zone] : [];
      list.forEach((id) => {
        if (typeof id === 'string' && knownIds.has(id) && !seen.has(id)) {
          out[zone].push(id);
          seen.add(id);
        }
      });
    });
  }
  TOOLS_ZONE_KEYS.forEach((zone) => {
    DEFAULT_TOOLS_LAYOUT[zone].forEach((id) => {
      if (!seen.has(id)) {
        out[zone].push(id);
        seen.add(id);
      }
    });
  });
  return out;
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
      orbShape: 'circle',
      groupTextColor: '',
      entryTextColor: '',
      customThemes: [],
      customOrbStyles: [],
      collapseNativePresetSettings: false,
      renderNativeOnToggle: true,
      autoScrollToBottomOnChatOpen: false,
      autoScrollToNewMessageTop: false,
      enableSelectionQuickBar: true,
      browserFullscreenLockPortrait: true,
      browserFullscreenExitOnHide: true,
      browserFullscreenNotchSafe: false,
      browserFullscreenNotchTop: 28,
      browserFullscreenNotchBottom: 12,
      browserFullscreenNotchSide: 0,
      previewFontSize: 13,
      takeoverNativeToast: false,
      nativeToastTheme: 'glass',
      nativeToastPosition: 'top-right',
      nativeCompactToast: false,
      nativeToastInfoSec: 0,
      nativeToastWarnSec: 0,
      nativeToastErrorSec: 0,
      nativeToastMaxCount: 0,
      nativeToastErrorSticky: false,
      nativeToastDedupe: 'compact',
      tdToastTheme: 'panel',
      tdSilentToast: false,
      tdCompactToast: false,
      tdToastInfoSec: 0,
      tdToastWarnSec: 0,
      tdToastErrorSec: 0,
      tdToastMaxCount: 0,
      tdToastErrorSticky: false,
      tdToastDedupe: 'compact',
      showOrb: true,
      orbAutoEdge: true,
      liteMode: false,
      enableExtButton: false,
      enableTopBarButton: false,
      topBarPosition: 'after_extensions',
      enablePanelDrag: false,
      enableDragSort: false,
      showControlBar: false,
      showToolsDrawer: false,
      toolsLayout: normalizeToolsLayout(DEFAULT_TOOLS_LAYOUT),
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
      groupPanel: {
        showQuickBar: true,
        useAliasInMain: false,
        chipCols: 'auto',
      },
      aiEditConfig: {
        proxyPreset: '',
        jailbreakPreset: '',
        model: '',
      },
      enableApiMonitorBubble: true,
      enableApiMonitorRing: true,
      apiMonitorSlowSec: 45,
      apiMonitorStallSec: 30,
      apiAutoRetryEnabled: false,
      apiAutoRetryMax: 2,
      apiAutoRetryDelaySec: 4,
      apiAutoRetryOnNetwork: true,
      apiAutoRetryOnEmpty: true,
      apiAutoRetryOnShort: false,
      apiAutoRetryMinChars: 50,
      apiAutoRetryOn429: false,
      apiAutoRetryOnTimeout: false,
      chatSound: Object.assign({}, DEFAULT_CHAT_SOUND_CONFIG),
      apiChannelQuotas: {},
      companionConfig: {
        enabled: true,
        mode: 'local',
        nickname: '小酒',
        personaId: 'caring',
        customPersona: '',
        personaOverrides: {},
        greetOnOpen: true,
        careLongPlay: true,
        careLongPlayMin: 60,
        proactive: false,
        proactiveLevel: 'normal',
        proactiveAllowAi: false,
        proactiveAiDailyLimit: 8,
        apiTarget: '',
        model: '',
        dndEnabled: false,
        dndStartHour: 1,
        dndEndHour: 8,
        autoCompressThreshold: 16,
        customLines: [],
      },
      captureHostLogs: true,
      confirmOptions: Object.assign({}, DEFAULT_CONFIRM_OPTIONS),
      unlockOrbSliders: false,
      orbSize: 50,
      orbOpacity: 0.96,
      orbPosition: null,
      panelPosition: null,
      panelSize: null,
      litePanelSize: null,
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
  liteOpen: false,
  liteSearch: '',
  liteSearchOpen: false,
  liteEnabledOnly: false,
  activeGroupMenuId: null,
  groupSearch: {},
  groupPanelSearch: '',
  groupPanelFilter: 'all',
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

export const DEFAULT_DIVIDER_RULES = [
  { id: 'def_sym', enabled: true, type: 'regex', pattern: '^[=═\\-─━*_~#◆◇●○★☆■□✦✧▶▷▸►•]{2,}', label: '重复符号开头 (=== / --- / ◆◆)', builtIn: true },
  { id: 'def_cn_bracket', enabled: true, type: 'regex', pattern: '^【[^】]{1,24}】$', label: '中文方括号标题 【标题】', builtIn: true },
  { id: 'def_en_bracket', enabled: true, type: 'regex', pattern: '^\\[[^\\]]{1,24}\\]$', label: '英文方括号标题 [标题]', builtIn: true },
  { id: 'def_tail_sym', enabled: true, type: 'regex', pattern: '[=═─━]{3,}\\s*$', label: '结尾带分隔线 ===', builtIn: true },
];

function normalizeDividerRules(raw) {
  if (!Array.isArray(raw)) return DEFAULT_DIVIDER_RULES.map((r) => ({ ...r }));
  return raw
    .filter((r) => r && typeof r === 'object' && String(r.pattern || '').trim())
    .map((r) => ({
      id: r.id || genId(),
      enabled: r.enabled !== false,
      type: ['prefix', 'contains', 'regex'].includes(r.type) ? r.type : 'prefix',
      pattern: String(r.pattern).trim(),
      label: String(r.label || r.pattern).trim().slice(0, 60),
      ...(r.builtIn ? { builtIn: true } : {}),
    }));
}

export function getDividerRules() {
  const custom = state.store?.settings?.groupPanel?.dividerRules;
  if (Array.isArray(custom)) return normalizeDividerRules(custom);
  return DEFAULT_DIVIDER_RULES.map((r) => ({ ...r }));
}

export function saveDividerRules(rules) {
  state.store.settings.groupPanel = state.store.settings.groupPanel || {
    showQuickBar: true,
    useAliasInMain: false,
    chipCols: 'auto',
  };
  state.store.settings.groupPanel.dividerRules = normalizeDividerRules(rules);
  saveStore(state.store);
}

export function resetDividerRules() {
  if (state.store?.settings?.groupPanel) {
    delete state.store.settings.groupPanel.dividerRules;
    saveStore(state.store);
  }
}

function normalizeSceneBindings(raw) {
  const b = raw && typeof raw === 'object' ? raw : {};
  const chars = [];
  const seenChars = new Set();
  (Array.isArray(b.chars) ? b.chars : []).forEach((it) => {
    const key = typeof it === 'string' ? it.trim() : String(it?.key || it?.name || '').trim();
    if (!key || seenChars.has(key)) return;
    seenChars.add(key);
    const name = typeof it === 'string' ? it.trim() : String(it?.name || key).trim();
    chars.push({ key, name });
  });
  const chats = [];
  const seenChats = new Set();
  (Array.isArray(b.chats) ? b.chats : []).forEach((it) => {
    const id = typeof it === 'string' ? it.trim() : String(it?.id || '').trim();
    if (!id || seenChats.has(id)) return;
    seenChats.add(id);
    const charName = typeof it === 'object' ? String(it?.charName || '').trim() : '';
    const charKey = typeof it === 'object' ? String(it?.charKey || '').trim() : '';
    chats.push({ id, charName, charKey });
  });
  if (chars.length === 0 && chats.length === 0) return null;
  return { chars, chats };
}

function normalizeSceneList(raw) {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((sc) => sc && typeof sc === 'object' && sc.name)
    .map((sc) => {
      const states = {};
      if (sc.states && typeof sc.states === 'object') {
        Object.keys(sc.states).forEach((k) => {
          if (k) states[k] = !!sc.states[k];
        });
      }
      const bindings = normalizeSceneBindings(sc.bindings);
      return {
        id: sc.id || genId(),
        name: String(sc.name).trim() || '未命名场景',
        color: typeof sc.color === 'string' ? sc.color.trim() : '',
        states,
        ...(bindings ? { bindings } : {}),
      };
    });
}

function normalizeComboList(raw) {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((cb) => cb && typeof cb === 'object' && cb.name)
    .map((cb) => {
      const seen = new Set();
      const refs = [];
      (Array.isArray(cb.refs) ? cb.refs : []).forEach((r) => {
        const cloned = cloneItemRef(r);
        if (cloned && !seen.has(cloned.key)) {
          seen.add(cloned.key);
          refs.push(cloned);
        }
      });
      return {
        id: cb.id || genId(),
        name: String(cb.name).trim() || '复合开关',
        alias: typeof cb.alias === 'string' ? cb.alias.trim() : '',
        refs,
      };
    });
}

export const DEFAULT_CHAT_SOUND_CONFIG = {
  enableSuccess: false,
  enableError: false,
  successPreset: 'dingdong',
  errorPreset: 'alert',
  successVolume: 0.65,
  errorVolume: 0.72,
  onlyWhenHidden: false,
  muteOnAutoRetry: true,
};

function normalizeChatSoundConfig(raw) {
  const c = raw && typeof raw === 'object' ? raw : {};
  const clampVol = (v, fb) => {
    const n = Number(v);
    if (Number.isNaN(n)) return fb;
    return Math.max(0, Math.min(1, Number(n.toFixed(2))));
  };
  return {
    enableSuccess: !!c.enableSuccess,
    enableError: !!c.enableError,
    successPreset: typeof c.successPreset === 'string' && c.successPreset.trim() ? c.successPreset.trim() : DEFAULT_CHAT_SOUND_CONFIG.successPreset,
    errorPreset: typeof c.errorPreset === 'string' && c.errorPreset.trim() ? c.errorPreset.trim() : DEFAULT_CHAT_SOUND_CONFIG.errorPreset,
    successVolume: clampVol(c.successVolume, DEFAULT_CHAT_SOUND_CONFIG.successVolume),
    errorVolume: clampVol(c.errorVolume, DEFAULT_CHAT_SOUND_CONFIG.errorVolume),
    onlyWhenHidden: !!c.onlyWhenHidden,
    muteOnAutoRetry: c.muteOnAutoRetry !== false,
  };
}

function normalizeRuleObj(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const source = ['preset', 'worldbook', 'script', 'regex'].includes(raw.source) ? raw.source : '';
  if (!source) return null;
  const matchMode = raw.matchMode === 'all' ? 'all' : 'any';
  const matchField = ['name', 'keys', 'content'].includes(raw.matchField) ? raw.matchField : 'name';
  const excludeKeys = Array.isArray(raw.excludeKeys)
    ? Array.from(new Set(raw.excludeKeys.filter(Boolean).map(String)))
    : [];
  return {
    source,
    book: typeof raw.book === 'string' ? raw.book.trim() : '',
    scope: typeof raw.scope === 'string' ? raw.scope.trim() : '',
    strategy: typeof raw.strategy === 'string' ? raw.strategy.trim() : '',
    keyword: typeof raw.keyword === 'string' ? raw.keyword.trim() : '',
    regex: typeof raw.regex === 'string' ? raw.regex.trim() : '',
    ...(matchMode !== 'any' ? { matchMode } : {}),
    ...(matchField !== 'name' ? { matchField } : {}),
    ...(excludeKeys.length > 0 ? { excludeKeys } : {}),
  };
}

function normalizeGroupMeta(raw) {
  const m = raw && typeof raw === 'object' ? raw : {};
  const meta = {
    memoryToggle: !!m.memoryToggle,
    exclusiveChildren: !!m.exclusiveChildren,
  };
  if (Array.isArray(m.lastActiveKeys) && m.lastActiveKeys.length > 0) {
    meta.lastActiveKeys = Array.from(new Set(m.lastActiveKeys.filter(Boolean).map(String)));
  }
  if (m.kind === 'divider') meta.kind = 'divider';
  if (m.layout === 'chips' || m.layout === 'segmented') meta.layout = m.layout;
  if (typeof m.color === 'string' && m.color.trim()) meta.color = m.color.trim();
  if (typeof m.note === 'string' && m.note.trim()) meta.note = m.note.trim();
  if (m.cascadeChildren) meta.cascadeChildren = true;
  if (m.required) meta.required = true;
  if (typeof m.defaultKey === 'string' && m.defaultKey.trim()) meta.defaultKey = m.defaultKey.trim();
  if (Array.isArray(m.lockedKeys) && m.lockedKeys.length > 0) {
    meta.lockedKeys = Array.from(new Set(m.lockedKeys.filter(Boolean).map(String)));
  }
  const rule = normalizeRuleObj(m.rule);
  if (rule) meta.rule = rule;
  const scenes = normalizeSceneList(m.scenes);
  if (scenes.length > 0) meta.scenes = scenes;
  const combos = normalizeComboList(m.combos);
  if (combos.length > 0) meta.combos = combos;
  return meta;
}

function normalizeGroupNode(g) {
  if (!g || typeof g !== 'object') return null;
  return {
    id: g.id || genId(),
    name: g.name || '未命名分组',
    mode: g.mode === 'single' ? 'single' : 'multi',
    collapsed: !!g.collapsed,
    items: Array.isArray(g.items) ? g.items : [],
    children: Array.isArray(g.children) ? g.children.map(normalizeGroupNode).filter(Boolean) : [],
    meta: normalizeGroupMeta(g.meta),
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
    settings.orbShape = typeof raw.settings?.orbShape === 'string' && raw.settings.orbShape.trim() ? raw.settings.orbShape.trim() : 'circle';
    settings.customThemes = Array.isArray(raw.settings?.customThemes)
      ? raw.settings.customThemes.filter((t) => t && typeof t === 'object' && t.id && t.vars && typeof t.vars === 'object')
      : [];
    settings.customOrbStyles = Array.isArray(raw.settings?.customOrbStyles)
      ? raw.settings.customOrbStyles.filter((o) => o && typeof o === 'object' && o.id && o.bg)
      : [];
    settings.unlockOrbSliders = !!settings.unlockOrbSliders;
    settings.enablePanelDrag = !!settings.enablePanelDrag;
    settings.orbAutoEdge = raw.settings?.orbAutoEdge !== false;
    settings.liteMode = !!settings.liteMode;
    settings.renderNativeOnToggle = !!settings.renderNativeOnToggle;
    settings.autoScrollToBottomOnChatOpen = !!settings.autoScrollToBottomOnChatOpen;
    settings.autoScrollToNewMessageTop = !!settings.autoScrollToNewMessageTop;
    settings.enableSelectionQuickBar = settings.enableSelectionQuickBar !== false;
    settings.browserFullscreenLockPortrait = raw.settings?.browserFullscreenLockPortrait !== false;
    settings.browserFullscreenExitOnHide = raw.settings?.browserFullscreenExitOnHide !== false;
    settings.browserFullscreenNotchSafe = !!raw.settings?.browserFullscreenNotchSafe;
    const rawNt = Number(raw.settings?.browserFullscreenNotchTop);
    settings.browserFullscreenNotchTop = (!Number.isNaN(rawNt) && rawNt >= 0 && rawNt <= 80) ? Math.round(rawNt) : 28;
    const rawNb = Number(raw.settings?.browserFullscreenNotchBottom);
    settings.browserFullscreenNotchBottom = (!Number.isNaN(rawNb) && rawNb >= 0 && rawNb <= 60) ? Math.round(rawNb) : 12;
    const rawNs = Number(raw.settings?.browserFullscreenNotchSide);
    settings.browserFullscreenNotchSide = (!Number.isNaN(rawNs) && rawNs >= 0 && rawNs <= 60) ? Math.round(rawNs) : 0;
    const rawFs = Number(settings.previewFontSize);
    settings.previewFontSize = (!Number.isNaN(rawFs) && rawFs >= 11 && rawFs <= 24) ? Math.round(rawFs) : 13;
    settings.takeoverNativeToast = !!settings.takeoverNativeToast;
    if (!settings.nativeToastTheme) settings.nativeToastTheme = 'glass';
    if (!['top-right', 'top-center', 'bottom-right'].includes(settings.nativeToastPosition)) {
      settings.nativeToastPosition = 'top-right';
    }
    settings.nativeCompactToast = !!settings.nativeCompactToast;
    settings.nativeToastInfoSec = normToastSec(raw.settings?.nativeToastInfoSec);
    settings.nativeToastWarnSec = normToastSec(raw.settings?.nativeToastWarnSec);
    settings.nativeToastErrorSec = normToastSec(raw.settings?.nativeToastErrorSec);
    settings.nativeToastMaxCount = normToastMaxCount(raw.settings?.nativeToastMaxCount);
    settings.nativeToastErrorSticky = !!raw.settings?.nativeToastErrorSticky;
    settings.nativeToastDedupe = normToastDedupeMode(raw.settings?.nativeToastDedupe);
    if (!settings.tdToastTheme) settings.tdToastTheme = 'panel';
    settings.tdSilentToast = !!settings.tdSilentToast;
    settings.tdCompactToast = !!settings.tdCompactToast;
    settings.tdToastInfoSec = normToastSec(raw.settings?.tdToastInfoSec);
    settings.tdToastWarnSec = normToastSec(raw.settings?.tdToastWarnSec);
    settings.tdToastErrorSec = normToastSec(raw.settings?.tdToastErrorSec);
    settings.tdToastMaxCount = normToastMaxCount(raw.settings?.tdToastMaxCount);
    settings.tdToastErrorSticky = !!raw.settings?.tdToastErrorSticky;
    settings.tdToastDedupe = normToastDedupeMode(raw.settings?.tdToastDedupe);
    settings.toolsLayout = normalizeToolsLayout(raw.settings?.toolsLayout);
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
    const rawGp = (raw.settings && raw.settings.groupPanel) || {};
    settings.groupPanel = {
      showQuickBar: rawGp.showQuickBar !== false,
      useAliasInMain: !!rawGp.useAliasInMain,
      chipCols: ['auto', '2', '3'].includes(String(rawGp.chipCols)) ? String(rawGp.chipCols) : 'auto',
      ...(Array.isArray(rawGp.dividerRules) ? { dividerRules: normalizeDividerRules(rawGp.dividerRules) } : {}),
    };
    settings.enableApiMonitorBubble = raw.settings?.enableApiMonitorBubble !== false;
    settings.enableApiMonitorRing = raw.settings?.enableApiMonitorRing !== false;
    const rawSlowSec = Number(raw.settings?.apiMonitorSlowSec);
    settings.apiMonitorSlowSec = (!Number.isNaN(rawSlowSec) && rawSlowSec >= 10 && rawSlowSec <= 300) ? Math.round(rawSlowSec) : 45;
    const rawStallSec = Number(raw.settings?.apiMonitorStallSec);
    settings.apiMonitorStallSec = (!Number.isNaN(rawStallSec) && rawStallSec >= 10 && rawStallSec <= 300) ? Math.round(rawStallSec) : 30;
    settings.apiAutoRetryEnabled = !!raw.settings?.apiAutoRetryEnabled;
    const rawRetryMax = Number(raw.settings?.apiAutoRetryMax);
    settings.apiAutoRetryMax = (!Number.isNaN(rawRetryMax) && rawRetryMax >= 1 && rawRetryMax <= 5) ? Math.round(rawRetryMax) : 2;
    const rawRetryDelay = Number(raw.settings?.apiAutoRetryDelaySec);
    settings.apiAutoRetryDelaySec = (!Number.isNaN(rawRetryDelay) && rawRetryDelay >= 2 && rawRetryDelay <= 60) ? Math.round(rawRetryDelay) : 4;
    settings.apiAutoRetryOnNetwork = raw.settings?.apiAutoRetryOnNetwork !== false;
    settings.apiAutoRetryOnEmpty = raw.settings?.apiAutoRetryOnEmpty !== false;
    settings.apiAutoRetryOnShort = !!raw.settings?.apiAutoRetryOnShort;
    const rawRetryMinChars = Number(raw.settings?.apiAutoRetryMinChars);
    settings.apiAutoRetryMinChars = (!Number.isNaN(rawRetryMinChars) && rawRetryMinChars >= 1 && rawRetryMinChars <= 2000) ? Math.round(rawRetryMinChars) : 50;
    settings.apiAutoRetryOn429 = !!raw.settings?.apiAutoRetryOn429;
    settings.apiAutoRetryOnTimeout = !!raw.settings?.apiAutoRetryOnTimeout;
    settings.chatSound = normalizeChatSoundConfig(raw.settings?.chatSound);
    const rawComp = (raw.settings && raw.settings.companionConfig) || {};
    const compPlayMin = Number(rawComp.careLongPlayMin);
    const compThr = Number(rawComp.autoCompressThreshold);
    settings.companionConfig = {
      enabled: rawComp.enabled !== false,
      mode: rawComp.mode === 'ai' ? 'ai' : 'local',
      nickname: typeof rawComp.nickname === 'string' && rawComp.nickname.trim() ? rawComp.nickname.trim() : '小酒',
      personaId: ['caring', 'tsundere', 'concise', 'custom'].includes(rawComp.personaId) ? rawComp.personaId : 'caring',
      customPersona: typeof rawComp.customPersona === 'string' ? rawComp.customPersona : '',
      personaOverrides: (rawComp.personaOverrides && typeof rawComp.personaOverrides === 'object' && !Array.isArray(rawComp.personaOverrides))
        ? Object.fromEntries(
          Object.entries(rawComp.personaOverrides)
            .filter(([k, v]) => ['caring', 'tsundere', 'concise'].includes(k) && typeof v === 'string' && v.trim())
            .map(([k, v]) => [k, v.trim()]),
        )
        : {},
      greetOnOpen: rawComp.greetOnOpen !== false,
      careLongPlay: rawComp.careLongPlay !== false,
      careLongPlayMin: (!Number.isNaN(compPlayMin) && compPlayMin >= 15 && compPlayMin <= 360) ? Math.round(compPlayMin) : 60,
      proactive: !!rawComp.proactive,
      proactiveLevel: ['soft', 'normal', 'lively'].includes(rawComp.proactiveLevel) ? rawComp.proactiveLevel : 'normal',
      proactiveAllowAi: !!rawComp.proactiveAllowAi,
      proactiveAiDailyLimit: Number.isFinite(Number(rawComp.proactiveAiDailyLimit)) ? Math.max(0, Math.min(50, Math.floor(Number(rawComp.proactiveAiDailyLimit)))) : 8,
      apiTarget: typeof rawComp.apiTarget === 'string' ? rawComp.apiTarget.trim() : '',
      model: typeof rawComp.model === 'string' ? rawComp.model.trim() : '',
      dndEnabled: !!rawComp.dndEnabled,
      dndStartHour: Number.isFinite(Number(rawComp.dndStartHour)) ? Math.max(0, Math.min(23, Math.floor(Number(rawComp.dndStartHour)))) : 1,
      dndEndHour: Number.isFinite(Number(rawComp.dndEndHour)) ? Math.max(0, Math.min(23, Math.floor(Number(rawComp.dndEndHour)))) : 8,
      autoCompressThreshold: (!Number.isNaN(compThr) && compThr >= 8 && compThr <= 60) ? Math.round(compThr) : 16,
      customLines: Array.isArray(rawComp.customLines) ? rawComp.customLines.filter((x) => typeof x === 'string' && x.trim()) : [],
    };
    const rawQuotas = (raw.settings && raw.settings.apiChannelQuotas && typeof raw.settings.apiChannelQuotas === 'object' && !Array.isArray(raw.settings.apiChannelQuotas))
      ? raw.settings.apiChannelQuotas
      : {};
    const nextQuotas = {};
    Object.keys(rawQuotas).forEach((ck) => {
      const q = rawQuotas[ck];
      if (!ck || !q || typeof q !== 'object') return;
      const cLim = Math.max(0, Math.round(Number(q.dailyCallLimit) || 0));
      const tLim = Math.max(0, Math.round(Number(q.dailyTokenLimit) || 0));
      const rHourRaw = Number(q.resetHour);
      const resetHour = (!Number.isNaN(rHourRaw) && rHourRaw >= 0 && rHourRaw <= 23) ? Math.floor(rHourRaw) : 0;
      const wpRaw = Number(q.warnPercent);
      const warnPercent = (!Number.isNaN(wpRaw) && wpRaw > 0) ? Math.max(1, Math.min(99, Math.round(wpRaw))) : 0;
      if (cLim > 0 || tLim > 0 || resetHour > 0 || warnPercent > 0) {
        nextQuotas[ck] = { dailyCallLimit: cLim, dailyTokenLimit: tLim, resetHour, warnPercent };
      }
    });
    settings.apiChannelQuotas = nextQuotas;
    settings.captureHostLogs = raw.settings?.captureHostLogs !== false;
    settings.confirmOptions = Object.assign(
      {},
      DEFAULT_CONFIRM_OPTIONS,
      (raw.settings && raw.settings.confirmOptions) || {},
    );
    const oldAi = (raw.settings && raw.settings.aiEditConfig) || {};
    settings.aiEditConfig = {
      proxyPreset: (typeof oldAi.proxyPreset === 'string' && oldAi.proxyPreset.startsWith('custom:')) ? oldAi.proxyPreset : '',
      jailbreakPreset: typeof oldAi.jailbreakPreset === 'string' ? oldAi.jailbreakPreset : '',
      model: typeof oldAi.model === 'string' ? oldAi.model : '',
    };
    ensureAtLeastOneEntry(settings);
    const schemes = Array.isArray(raw.schemes) && raw.schemes.length > 0
      ? raw.schemes.map((s) => {
          const scenes = normalizeSceneList(s?.scenes);
          return {
            id: (s && s.id) || genId(),
            name: (s && s.name) || '方案',
            groups: s && Array.isArray(s.groups) ? s.groups.map(normalizeGroupNode).filter(Boolean) : [],
            sources: s && Array.isArray(s.sources) ? Array.from(new Set(s.sources.filter(Boolean).map(String))) : [],
            ...(scenes.length > 0 ? { scenes } : {}),
          };
        })
      : def.schemes;
    const normalizedSnapshots = Array.isArray(raw.snapshots)
      ? raw.snapshots.filter(Boolean).map((rawSnap) => {
          const snap = Object.assign({}, rawSnap);
          snap.id = snap.id || genId();
          snap.kind = ['worldbook', 'chat', 'favorites', 'notes'].includes(snap.kind) ? snap.kind : 'preset';
          snap.targetName = snap.targetName || snap.presetName || '';
          snap.presetName = snap.targetName;
          snap.note = typeof snap.note === 'string' ? snap.note : '';
          snap.pinned = !!snap.pinned;
          snap.auto = !!snap.auto;
          if (snap.payloadFile) {
            snap.payloadFile = normalizeBackendFileName(snap.payloadFile);
          }
          if (snap.fullPresetData || snap.fullWorldbookData || snap.fullChatData) {
            const payload = {};
            if (snap.fullPresetData) payload.fullPresetData = snap.fullPresetData;
            if (snap.fullWorldbookData) payload.fullWorldbookData = snap.fullWorldbookData;
            if (snap.fullChatData) payload.fullChatData = snap.fullChatData;
            snap.payloadBytes = setSnapshotPayloadLocal(snap.id, payload);
            delete snap.fullPresetData;
            delete snap.fullWorldbookData;
            delete snap.fullChatData;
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
    const scenes = src && Array.isArray(src.scenes)
      ? src.scenes.map((sc) => {
          const copy = JSON.parse(JSON.stringify(sc));
          copy.id = genId();
          delete copy.bindings;
          return copy;
        })
      : [];
    pool.push({
      id: newId,
      name: data.name,
      groups: src ? (src.groups || []).map(cloneGroupDeep) : [],
      sources: [],
      ...(scenes.length > 0 ? { scenes } : {}),
    });
  } else {
    pool.push({ id: newId, name: data.name, groups: [], sources: [] });
  }
  setActiveSchemeId(newId);
  return newId;
}

export function clearActiveScheme() {
  const active = getActiveScheme();
  active.groups = [];
  delete active.scenes;
  saveStore(state.store);
  notify('info', `已清空方案「${active.name}」的分组与场景`);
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

export function cloneGroupDeep(g) {
  const copy = JSON.parse(JSON.stringify(g));
  copy.id = genId();
  copy.meta = normalizeGroupMeta(copy.meta);
  if (Array.isArray(copy.meta.scenes)) {
    copy.meta.scenes = copy.meta.scenes.map((sc) => ({ ...sc, id: genId() }));
  }
  if (Array.isArray(copy.meta.combos)) {
    copy.meta.combos = copy.meta.combos.map((cb) => ({ ...cb, id: genId() }));
  }
  copy.children = (copy.children || []).map(cloneGroupDeep);
  return copy;
}

function applyGroupMetaFields(targetMeta, data, mode) {
  const next = Object.assign({}, targetMeta || {});
  next.memoryToggle = mode === 'multi' && !!data.memoryToggle;
  next.exclusiveChildren = !!data.exclusiveChildren;
  if (data.kind === 'divider') next.kind = 'divider';
  else delete next.kind;
  if (data.layout === 'chips' || data.layout === 'segmented') next.layout = data.layout;
  else delete next.layout;
  if (typeof data.color === 'string' && data.color.trim()) next.color = data.color.trim();
  else delete next.color;
  if (typeof data.note === 'string' && data.note.trim()) next.note = data.note.trim();
  else delete next.note;
  if (mode === 'multi' && data.cascadeChildren) next.cascadeChildren = true;
  else delete next.cascadeChildren;
  if (mode === 'single' && data.required) next.required = true;
  else delete next.required;
  if (mode === 'single' && typeof data.defaultKey === 'string' && data.defaultKey.trim()) {
    next.defaultKey = data.defaultKey.trim();
  } else {
    delete next.defaultKey;
  }
  if (data.rule !== undefined) {
    const nr = normalizeRuleObj(data.rule);
    if (nr) next.rule = nr;
    else delete next.rule;
  }
  return next;
}

export function createOrUpdateGroup(data) {
  const scheme = getActiveScheme();
  const mode = data.mode === 'single' ? 'single' : 'multi';
  if (data.id) {
    const found = findGroupNode(scheme.groups, data.id);
    if (found) {
      found.group.name = data.name;
      found.group.mode = mode;
      found.group.meta = applyGroupMetaFields(found.group.meta, data, mode);
    }
  } else {
    const newGroup = {
      id: genId(),
      name: data.name,
      mode,
      collapsed: false,
      items: [],
      children: [],
      meta: applyGroupMetaFields({}, data, mode),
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

export function duplicateGroup(groupId) {
  const scheme = getActiveScheme();
  const found = findGroupNode(scheme.groups, groupId);
  if (!found) return null;
  const copy = cloneGroupDeep(found.group);
  copy.name = `${found.group.name} (副本)`;
  found.list.splice(found.index + 1, 0, copy);
  saveStore(state.store);
  return copy.id;
}

export function copyOrMoveGroupToScheme(groupId, targetSchemeId, mode = 'copy') {
  const srcScheme = getActiveScheme();
  const pool = ensureSchemesPool();
  const tgtScheme = pool.find((s) => s.id === targetSchemeId);
  if (!tgtScheme) return false;
  const found = findGroupNode(srcScheme.groups, groupId);
  if (!found) return false;
  if (mode === 'move' && tgtScheme.id === srcScheme.id) return false;
  const payload = mode === 'move' ? found.list.splice(found.index, 1)[0] : cloneGroupDeep(found.group);
  tgtScheme.groups = tgtScheme.groups || [];
  tgtScheme.groups.push(payload);
  saveStore(state.store);
  return true;
}

export function addItemRefToGroup(targetGroupId, ref, removeFromGroupId = '') {
  const scheme = getActiveScheme();
  const tgtFound = findGroupNode(scheme.groups, targetGroupId);
  const cloned = cloneItemRef(ref);
  if (!tgtFound || !cloned) return false;
  tgtFound.group.items = tgtFound.group.items || [];
  if (!tgtFound.group.items.some((it) => (it.key || makeItemKey(it)) === cloned.key)) {
    tgtFound.group.items.push(cloned);
  }
  if (removeFromGroupId && removeFromGroupId !== targetGroupId) {
    const srcFound = findGroupNode(scheme.groups, removeFromGroupId);
    if (srcFound) {
      srcFound.group.items = (srcFound.group.items || []).filter((it) => (it.key || makeItemKey(it)) !== cloned.key);
    }
  }
  tgtFound.group.collapsed = false;
  saveStore(state.store);
  return true;
}

export function reorderGroupItemsByKeys(groupId, orderedKeys) {
  const found = findGroupNode(getActiveScheme().groups, groupId);
  if (!found) return false;
  const items = found.group.items || [];
  const map = new Map();
  items.forEach((it) => map.set(it.key || makeItemKey(it), it));
  const next = [];
  const seen = new Set();
  (orderedKeys || []).forEach((k) => {
    if (map.has(k) && !seen.has(k)) {
      next.push(map.get(k));
      seen.add(k);
    }
  });
  items.forEach((it) => {
    const k = it.key || makeItemKey(it);
    if (!seen.has(k)) next.push(it);
  });
  found.group.items = next;
  saveStore(state.store);
  return true;
}

export function setAllGroupsCollapsed(collapsed) {
  const scheme = getActiveScheme();
  const walk = (list) => {
    (list || []).forEach((g) => {
      if (g.meta?.kind !== 'divider') g.collapsed = !!collapsed;
      if (Array.isArray(g.children) && g.children.length > 0) walk(g.children);
    });
  };
  walk(scheme.groups);
  saveStore(state.store);
}

export function toggleGroupLockedKey(groupId, itemKey) {
  const found = findGroupNode(getActiveScheme().groups, groupId);
  if (!found || !itemKey) return false;
  const meta = (found.group.meta = found.group.meta || {});
  const cur = Array.isArray(meta.lockedKeys) ? meta.lockedKeys.slice() : [];
  const idx = cur.indexOf(itemKey);
  let locked = false;
  if (idx >= 0) cur.splice(idx, 1);
  else { cur.push(itemKey); locked = true; }
  if (cur.length > 0) meta.lockedKeys = cur;
  else delete meta.lockedKeys;
  saveStore(state.store);
  return locked;
}

export function setGroupLockedKeys(groupId, keys) {
  const found = findGroupNode(getActiveScheme().groups, groupId);
  if (!found) return false;
  const meta = (found.group.meta = found.group.meta || {});
  const clean = Array.from(new Set((Array.isArray(keys) ? keys : []).filter(Boolean).map(String)));
  if (clean.length > 0) meta.lockedKeys = clean;
  else delete meta.lockedKeys;
  saveStore(state.store);
  return true;
}

export function saveSchemeScene(sceneData) {
  const scheme = getActiveScheme();
  const list = (scheme.scenes = Array.isArray(scheme.scenes) ? scheme.scenes : []);
  const norm = normalizeSceneList([sceneData])[0];
  if (!norm) return null;
  const idx = list.findIndex((s) => s.id === norm.id);
  if (idx >= 0) list[idx] = norm;
  else list.push(norm);
  saveStore(state.store);
  return norm.id;
}

export function deleteSchemeScene(sceneId) {
  const scheme = getActiveScheme();
  if (!Array.isArray(scheme.scenes)) return false;
  const next = scheme.scenes.filter((s) => s.id !== sceneId);
  if (next.length === scheme.scenes.length) return false;
  if (next.length > 0) scheme.scenes = next;
  else delete scheme.scenes;
  saveStore(state.store);
  return true;
}

export function saveGroupScene(groupId, sceneData) {
  const found = findGroupNode(getActiveScheme().groups, groupId);
  if (!found) return null;
  const meta = (found.group.meta = found.group.meta || {});
  const list = (meta.scenes = Array.isArray(meta.scenes) ? meta.scenes : []);
  const norm = normalizeSceneList([sceneData])[0];
  if (!norm) return null;
  const idx = list.findIndex((s) => s.id === norm.id);
  if (idx >= 0) list[idx] = norm;
  else list.push(norm);
  saveStore(state.store);
  return norm.id;
}

export function deleteGroupScene(groupId, sceneId) {
  const found = findGroupNode(getActiveScheme().groups, groupId);
  if (!found || !Array.isArray(found.group.meta?.scenes)) return false;
  const next = found.group.meta.scenes.filter((s) => s.id !== sceneId);
  if (next.length > 0) found.group.meta.scenes = next;
  else delete found.group.meta.scenes;
  saveStore(state.store);
  return true;
}

export function bindSceneTarget(scopeGroupId, sceneId, kind, targetObj) {
  const scheme = getActiveScheme();
  const list = scopeGroupId
    ? (findGroupNode(scheme.groups, scopeGroupId)?.group?.meta?.scenes || [])
    : (scheme.scenes || []);
  const targetScene = list.find((s) => s.id === sceneId);
  if (!targetScene || !targetObj) return { ok: false, replacedFrom: '' };

  const matchKey = kind === 'chat' ? String(targetObj.id || '').trim() : String(targetObj.key || '').trim();
  if (!matchKey) return { ok: false, replacedFrom: '' };

  let replacedFrom = '';
  list.forEach((sc) => {
    if (!sc.bindings) return;
    if (kind === 'chat' && Array.isArray(sc.bindings.chats)) {
      const had = sc.bindings.chats.some((c) => c.id === matchKey);
      if (had && sc.id !== sceneId) replacedFrom = sc.name;
      sc.bindings.chats = sc.bindings.chats.filter((c) => c.id !== matchKey);
    }
    if (kind === 'char' && Array.isArray(sc.bindings.chars)) {
      const had = sc.bindings.chars.some((c) => c.key === matchKey);
      if (had && sc.id !== sceneId) replacedFrom = sc.name;
      sc.bindings.chars = sc.bindings.chars.filter((c) => c.key !== matchKey);
    }
    if ((sc.bindings.chars?.length || 0) === 0 && (sc.bindings.chats?.length || 0) === 0) {
      delete sc.bindings;
    }
  });

  const b = (targetScene.bindings = targetScene.bindings || { chars: [], chats: [] });
  if (kind === 'chat') {
    b.chats = Array.isArray(b.chats) ? b.chats : [];
    b.chats.push({ id: matchKey, charName: String(targetObj.charName || '').trim(), charKey: String(targetObj.charKey || '').trim() });
  } else {
    b.chars = Array.isArray(b.chars) ? b.chars : [];
    b.chars.push({ key: matchKey, name: String(targetObj.name || matchKey).trim() });
  }
  saveStore(state.store);
  return { ok: true, replacedFrom };
}

export function unbindSceneTarget(scopeGroupId, sceneId, kind, matchKey) {
  const scheme = getActiveScheme();
  const list = scopeGroupId
    ? (findGroupNode(scheme.groups, scopeGroupId)?.group?.meta?.scenes || [])
    : (scheme.scenes || []);
  const sc = list.find((s) => s.id === sceneId);
  if (!sc || !sc.bindings || !matchKey) return false;
  if (kind === 'chat' && Array.isArray(sc.bindings.chats)) {
    sc.bindings.chats = sc.bindings.chats.filter((c) => c.id !== matchKey);
  } else if (kind === 'char' && Array.isArray(sc.bindings.chars)) {
    sc.bindings.chars = sc.bindings.chars.filter((c) => c.key !== matchKey);
  }
  if ((sc.bindings.chars?.length || 0) === 0 && (sc.bindings.chats?.length || 0) === 0) {
    delete sc.bindings;
  }
  saveStore(state.store);
  return true;
}

export function saveGroupCombo(groupId, comboData) {
  const found = findGroupNode(getActiveScheme().groups, groupId);
  if (!found) return null;
  const meta = (found.group.meta = found.group.meta || {});
  const list = (meta.combos = Array.isArray(meta.combos) ? meta.combos : []);
  const norm = normalizeComboList([comboData])[0];
  if (!norm) return null;
  const idx = list.findIndex((c) => c.id === norm.id);
  if (idx >= 0) list[idx] = norm;
  else list.push(norm);
  saveStore(state.store);
  return norm.id;
}

export function deleteGroupCombo(groupId, comboId) {
  const found = findGroupNode(getActiveScheme().groups, groupId);
  if (!found || !Array.isArray(found.group.meta?.combos)) return false;
  const next = found.group.meta.combos.filter((c) => c.id !== comboId);
  if (next.length > 0) found.group.meta.combos = next;
  else delete found.group.meta.combos;
  saveStore(state.store);
  return true;
}

export function rebindGroupItemRef(groupId, oldKey, newRef) {
  const found = findGroupNode(getActiveScheme().groups, groupId);
  const cloned = cloneItemRef(newRef);
  if (!found || !cloned) return false;
  const items = found.group.items || [];
  const idx = items.findIndex((it) => (it.key || makeItemKey(it)) === oldKey);
  if (idx < 0) return false;
  if (items.some((it, i) => i !== idx && (it.key || makeItemKey(it)) === cloned.key)) {
    items.splice(idx, 1);
  } else {
    items[idx] = cloned;
  }
  if (found.group.meta?.lockedKeys) {
    found.group.meta.lockedKeys = found.group.meta.lockedKeys.map((k) => (k === oldKey ? cloned.key : k));
  }
  if (found.group.meta?.defaultKey === oldKey) {
    found.group.meta.defaultKey = cloned.key;
  }
  saveStore(state.store);
  return true;
}

export function cleanIssuesInScheme(targets) {
  const scheme = getActiveScheme();
  let removed = 0;
  (targets || []).forEach(({ groupId, itemKey }) => {
    const found = findGroupNode(scheme.groups, groupId);
    if (!found) return;
    const prevLen = (found.group.items || []).length;
    found.group.items = (found.group.items || []).filter((it) => (it.key || makeItemKey(it)) !== itemKey);
    removed += prevLen - found.group.items.length;
    if (found.group.meta?.lockedKeys) {
      const nextLocked = found.group.meta.lockedKeys.filter((k) => k !== itemKey);
      if (nextLocked.length > 0) found.group.meta.lockedKeys = nextLocked;
      else delete found.group.meta.lockedKeys;
    }
    if (found.group.meta?.defaultKey === itemKey) delete found.group.meta.defaultKey;
  });
  if (removed > 0) saveStore(state.store);
  return removed;
}

export function insertGroupsIntoScheme(newGroups, parentId = null) {
  const scheme = getActiveScheme();
  const normalized = (newGroups || []).map(normalizeGroupNode).filter(Boolean);
  if (normalized.length === 0) return 0;
  if (parentId) {
    const pFound = findGroupNode(scheme.groups, parentId);
    if (pFound) {
      pFound.group.children = pFound.group.children || [];
      pFound.group.children.push(...normalized);
      pFound.group.collapsed = false;
      saveStore(state.store);
      return normalized.length;
    }
  }
  scheme.groups.push(...normalized);
  saveStore(state.store);
  return normalized.length;
}

export function buildGroupOrSchemeExport(kind, groupId = null) {
  const scheme = getActiveScheme();
  if (kind === 'group' && groupId) {
    const found = findGroupNode(scheme.groups, groupId);
    if (!found) return null;
    return {
      app: 'TavernDeckGroup',
      version: 1,
      exportedAt: Date.now(),
      kind: 'group',
      group: JSON.parse(JSON.stringify(found.group)),
    };
  }
  return {
    app: 'TavernDeckGroup',
    version: 1,
    exportedAt: Date.now(),
    kind: 'scheme',
    scheme: JSON.parse(JSON.stringify({
      name: scheme.name,
      groups: scheme.groups || [],
      scenes: scheme.scenes || [],
    })),
  };
}

export function importGroupOrSchemePayload(data, mode = 'append') {
  if (!data || typeof data !== 'object') throw new Error('无效的 JSON 数据');
  if (data.app === 'TavernDeckGroup' && data.kind === 'group' && data.group) {
    const g = normalizeGroupNode(cloneGroupDeep(data.group));
    if (!g) throw new Error('分组结构无效');
    getActiveScheme().groups.push(g);
    saveStore(state.store);
    return { kind: 'group', name: g.name, count: 1 };
  }
  if ((data.app === 'TavernDeckGroup' && data.kind === 'scheme' && data.scheme) || (data.app === 'TavernDeck' && Array.isArray(data.schemes))) {
    const srcScheme = data.kind === 'scheme' ? data.scheme : data.schemes[0];
    if (!srcScheme) throw new Error('未找到可导入的方案');
    const clonedGroups = (srcScheme.groups || []).map((g) => normalizeGroupNode(cloneGroupDeep(g))).filter(Boolean);
    const clonedScenes = normalizeSceneList(srcScheme.scenes).map((sc) => ({ ...sc, id: genId() }));
    if (mode === 'newScheme') {
      const pool = ensureSchemesPool();
      const newId = genId();
      pool.push({
        id: newId,
        name: `${srcScheme.name || '导入方案'}`,
        groups: clonedGroups,
        sources: [],
        ...(clonedScenes.length > 0 ? { scenes: clonedScenes } : {}),
      });
      setActiveSchemeId(newId);
      return { kind: 'newScheme', name: srcScheme.name || '导入方案', count: clonedGroups.length };
    }
    const active = getActiveScheme();
    active.groups.push(...clonedGroups);
    if (clonedScenes.length > 0) {
      active.scenes = Array.isArray(active.scenes) ? active.scenes : [];
      active.scenes.push(...clonedScenes);
    }
    saveStore(state.store);
    return { kind: 'append', name: active.name, count: clonedGroups.length };
  }
  throw new Error('不支持的导入文件格式（请使用 TavernDeck 分组或方案导出文件）');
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

export function performToolDrop(op) {
  const dt = op && op.dropTarget;
  const toolId = op && op.toolId;
  if (!dt || !toolId || !TOOLS_ZONE_KEYS.includes(dt.zone)) return false;

  const layout = normalizeToolsLayout(state.store.settings?.toolsLayout);
  let removed = false;
  let srcZone = '';
  let srcIdx = -1;
  TOOLS_ZONE_KEYS.forEach((z) => {
    const idx = layout[z].indexOf(toolId);
    if (idx >= 0) {
      srcZone = z;
      srcIdx = idx;
      layout[z].splice(idx, 1);
      removed = true;
    }
  });
  if (!removed) return false;

  const targetList = layout[dt.zone];
  if (dt.kind === 'tool-zone') {
    if (srcZone === dt.zone && srcIdx === targetList.length) {
      targetList.push(toolId);
      return false;
    }
    targetList.push(toolId);
  } else if (dt.kind === 'tool') {
    let tIdx = targetList.indexOf(dt.targetToolId);
    if (tIdx < 0) targetList.push(toolId);
    else {
      if (dt.pos === 'after') tIdx++;
      targetList.splice(tIdx, 0, toolId);
    }
  } else {
    layout[srcZone].splice(srcIdx, 0, toolId);
    return false;
  }

  state.store.settings.toolsLayout = layout;
  saveStore(state.store);
  return true;
}

async function hydrateSnapshotsForExport(snaps) {
  return Promise.all((snaps || []).map(async (snap) => {
    const copy = JSON.parse(JSON.stringify(snap));
    const heavy = await getSnapshotPayload(snap);
    if (heavy) {
      if (heavy.fullPresetData) copy.fullPresetData = serializeRegExpDeep(heavy.fullPresetData);
      if (heavy.fullWorldbookData) copy.fullWorldbookData = serializeRegExpDeep(heavy.fullWorldbookData);
      if (heavy.fullChatData) copy.fullChatData = heavy.fullChatData;
      if (heavy.favoritesData) copy.favoritesData = heavy.favoritesData;
      if (heavy.notesData) copy.notesData = heavy.notesData;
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
  if (opts.includeCustomThemes) {
    payload.customThemes = JSON.parse(JSON.stringify(state.store.settings?.customThemes || []));
    payload.customOrbStyles = JSON.parse(JSON.stringify(state.store.settings?.customOrbStyles || []));
  }
  const ext = state.store?.extensions || {};
  if (opts.includeFavorites) {
    const doc = await readBackendJsonFile('taverndeck_favorites.json', ext.favoritesMeta?.fileName || '').catch(() => null);
    if (doc && typeof doc === 'object') payload.favoritesData = doc;
  }
  if (opts.includeNotes) {
    const doc = await readBackendJsonFile('taverndeck_notes.json', ext.notesMeta?.fileName || '').catch(() => null);
    if (doc && typeof doc === 'object') payload.notesData = doc;
  }
  if (opts.includeCompanion) {
    let doc = await readBackendJsonFile('taverndeck_companion_memory.json', ext.companionMeta?.fileName || '').catch(() => null);
    if (!doc && typeof localStorage !== 'undefined') {
      try { const raw = localStorage.getItem('TavernDeck_companionMemory_v1'); if (raw) doc = JSON.parse(raw); } catch (e) {}
    }
    if (doc && typeof doc === 'object') payload.companionMemory = doc;
  }
  if (opts.includeAiHistory) {
    let doc = await readBackendJsonFile('taverndeck_ai_history.json', ext.aiHistoryMeta?.fileName || '').catch(() => null);
    if (!doc && typeof localStorage !== 'undefined') {
      try { const raw = localStorage.getItem('TavernDeck_aiUsageHistory_v1'); if (raw) doc = JSON.parse(raw); } catch (e) {}
    }
    if (doc && typeof doc === 'object') payload.aiUsageHistory = doc;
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
  if (opts.importCustomThemes) {
    if (Array.isArray(data.customThemes)) {
      const cur = Array.isArray(state.store.settings.customThemes) ? state.store.settings.customThemes : [];
      if (mode === 'overwrite') {
        state.store.settings.customThemes = JSON.parse(JSON.stringify(data.customThemes));
      } else {
        const ids = new Set(cur.map((x) => x?.id));
        data.customThemes.forEach((t) => { if (t?.id && !ids.has(t.id)) { cur.push(t); ids.add(t.id); } });
        state.store.settings.customThemes = cur;
      }
    }
    if (Array.isArray(data.customOrbStyles)) {
      const cur = Array.isArray(state.store.settings.customOrbStyles) ? state.store.settings.customOrbStyles : [];
      if (mode === 'overwrite') {
        state.store.settings.customOrbStyles = JSON.parse(JSON.stringify(data.customOrbStyles));
      } else {
        const ids = new Set(cur.map((x) => x?.id));
        data.customOrbStyles.forEach((o) => { if (o?.id && !ids.has(o.id)) { cur.push(o); ids.add(o.id); } });
        state.store.settings.customOrbStyles = cur;
      }
    }
  }
  const ext = (state.store.extensions = state.store.extensions || {});
  if (opts.importFavorites && data.favoritesData && typeof data.favoritesData === 'object') {
    try {
      const res = await writeBackendJsonFile('taverndeck_favorites.json', data.favoritesData, { prevFileName: ext.favoritesMeta?.fileName || '' });
      ext.favoritesMeta = {
        fileName: res.fileName || 'taverndeck_favorites.json',
        count: Array.isArray(data.favoritesData.items) ? data.favoritesData.items.length : 0,
        folderCount: Array.isArray(data.favoritesData.folders) ? data.favoritesData.folders.length : 0,
        bytes: Number(res.bytes) || 0,
        updatedAt: Date.now(),
      };
    } catch (e) { logWarn('导入收藏夹文件失败', e); }
  }
  if (opts.importNotes && data.notesData && typeof data.notesData === 'object') {
    try {
      const res = await writeBackendJsonFile('taverndeck_notes.json', data.notesData, { prevFileName: ext.notesMeta?.fileName || '' });
      ext.notesMeta = {
        fileName: res.fileName || 'taverndeck_notes.json',
        count: Array.isArray(data.notesData.items) ? data.notesData.items.length : 0,
        folderCount: Array.isArray(data.notesData.folders) ? data.notesData.folders.length : 0,
        bytes: Number(res.bytes) || 0,
        updatedAt: Date.now(),
      };
    } catch (e) { logWarn('导入聊天笔记文件失败', e); }
  }
  if (opts.importCompanion && data.companionMemory && typeof data.companionMemory === 'object') {
    try {
      const res = await writeBackendJsonFile('taverndeck_companion_memory.json', data.companionMemory, { prevFileName: ext.companionMeta?.fileName || '' });
      ext.companionMeta = {
        fileName: res.fileName || 'taverndeck_companion_memory.json',
        bytes: Number(res.bytes) || 0,
        msgCount: Array.isArray(data.companionMemory.messages) ? data.companionMemory.messages.length : 0,
        hasSummary: !!(typeof data.companionMemory.summary === 'string' && data.companionMemory.summary.trim()),
        updatedAt: Date.now(),
      };
    } catch (e) {
      try { localStorage.setItem('TavernDeck_companionMemory_v1', JSON.stringify(data.companionMemory)); } catch (e2) {}
    }
  }
  if (opts.importAiHistory && data.aiUsageHistory && typeof data.aiUsageHistory === 'object') {
    try {
      const res = await writeBackendJsonFile('taverndeck_ai_history.json', data.aiUsageHistory, { prevFileName: ext.aiHistoryMeta?.fileName || '' });
      const recs = Array.isArray(data.aiUsageHistory.records) ? data.aiUsageHistory.records : [];
      ext.aiHistoryMeta = {
        fileName: res.fileName || 'taverndeck_ai_history.json',
        bytes: Number(res.bytes) || 0,
        count: recs.length,
        updatedAt: Date.now(),
      };
    } catch (e) {
      try { localStorage.setItem('TavernDeck_aiUsageHistory_v1', JSON.stringify(data.aiUsageHistory)); } catch (e2) {}
    }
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
      copy.kind = ['worldbook', 'chat', 'favorites', 'notes'].includes(copy.kind) ? copy.kind : 'preset';
      copy.targetName = copy.targetName || copy.presetName || '';
      copy.presetName = copy.targetName;
      copy.note = typeof copy.note === 'string' ? copy.note : '';
      copy.pinned = !!copy.pinned;
      copy.auto = !!copy.auto;
      delete copy.payloadFile;
      if (copy.fullPresetData || copy.fullWorldbookData || copy.fullChatData || copy.favoritesData || copy.notesData) {
        const heavy = {};
        if (copy.fullPresetData) heavy.fullPresetData = copy.fullPresetData;
        if (copy.fullWorldbookData) heavy.fullWorldbookData = reviveRegExpDeep(copy.fullWorldbookData);
        if (copy.fullChatData) heavy.fullChatData = copy.fullChatData;
        if (copy.favoritesData) heavy.favoritesData = copy.favoritesData;
        if (copy.notesData) heavy.notesData = copy.notesData;
        const saved = await setSnapshotPayload(copy.id, heavy);
        copy.payloadBytes = saved.bytes;
        if (saved.fileName) copy.payloadFile = saved.fileName;
        delete copy.fullPresetData;
        delete copy.fullWorldbookData;
        delete copy.fullChatData;
        delete copy.favoritesData;
        delete copy.notesData;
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

export function getStorageDiagnostics() {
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
  const backendLogTotalBytes = Object.values(backendLogMetaMap).reduce((sum, it) => sum + (Number(it?.bytes) || 0), 0);

  const backendHostLogMetaMap = extObj.backendHostLogDays && typeof extObj.backendHostLogDays === 'object' ? extObj.backendHostLogDays : {};
  const backendHostLogMetaBytes = getUtf8ByteLength(JSON.stringify(backendHostLogMetaMap));
  const backendHostLogTotalBytes = Object.values(backendHostLogMetaMap).reduce((sum, it) => sum + (Number(it?.bytes) || 0), 0);

  const favMeta = extObj.favoritesMeta && typeof extObj.favoritesMeta === 'object' ? extObj.favoritesMeta : null;
  const noteMeta = extObj.notesMeta && typeof extObj.notesMeta === 'object' ? extObj.notesMeta : null;
  const apiSecretsMeta = extObj.apiSecretsMeta && typeof extObj.apiSecretsMeta === 'object' ? extObj.apiSecretsMeta : null;
  const companionMeta = extObj.companionMeta && typeof extObj.companionMeta === 'object' ? extObj.companionMeta : null;
  const aiHistoryMeta = extObj.aiHistoryMeta && typeof extObj.aiHistoryMeta === 'object' ? extObj.aiHistoryMeta : null;
  const companionMetaBytes = companionMeta ? getUtf8ByteLength(JSON.stringify(companionMeta)) : 0;
  const aiHistoryMetaBytes = aiHistoryMeta ? getUtf8ByteLength(JSON.stringify(aiHistoryMeta)) : 0;
  const favoritesBytes = Number(favMeta?.bytes) || 0;
  const notesBytes = Number(noteMeta?.bytes) || 0;
  const apiSecretsBytes = Number(apiSecretsMeta?.bytes) || 0;
  const companionBytes = Number(companionMeta?.bytes) || 0;
  const aiHistoryBytes = Number(aiHistoryMeta?.bytes) || 0;

  const knownExtKeys = new Set([
    'mvuStarred', 'aiEditDrafts', 'aiInstructionTemplates',
    'quickTemplates', 'ignoredPresetVars', 'backendLogDays',
    'backendHostLogDays', 'backendLogRemindAckAt',
    'favoritesMeta', 'notesMeta',
    'customApis', 'apiSecretsMeta', 'apiSecurity',
    'entryAliases',
    'personaTemplates', 'ignoredLocalStorageKeys', 'lsTrashMeta', 'favBodyExtractTags',
    'companionMeta', 'companionProactiveStats', 'aiHistoryMeta', 'chatSoundMeta',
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
      backendLogMetaBytes: backendLogMetaBytes + backendHostLogMetaBytes,
      backendLogMetaCount: Object.keys(backendLogMetaMap).length + Object.keys(backendHostLogMetaMap).length,
      companionMetaBytes,
      aiHistoryMetaBytes,
      otherExtBytes,
      otherExtKeys,
    },
    backend: {
      available: (hasTH('uploadTavernFile') && hasTH('getTavernFile') && hasTH('deleteTavernFile')) || !!getTTStore(),
      snapTotalBytes: backendTotalBytes,
      logTotalBytes: backendLogTotalBytes,
      hostLogTotalBytes: backendHostLogTotalBytes,
      favoritesMeta: favMeta ? {
        fileName: normalizeBackendFileName(favMeta.fileName) || 'taverndeck_favorites.json',
        count: Number(favMeta.count) || 0,
        folderCount: Number(favMeta.folderCount) || 0,
        bytes: favoritesBytes,
        updatedAt: Number(favMeta.updatedAt) || 0,
      } : null,
      notesMeta: noteMeta ? {
        fileName: normalizeBackendFileName(noteMeta.fileName) || 'taverndeck_notes.json',
        count: Number(noteMeta.count) || 0,
        folderCount: Number(noteMeta.folderCount) || 0,
        bytes: notesBytes,
        updatedAt: Number(noteMeta.updatedAt) || 0,
      } : null,
      apiSecretsMeta: apiSecretsMeta ? {
        fileName: normalizeBackendFileName(apiSecretsMeta.fileName) || 'taverndeck_api_secrets.json',
        encrypted: !!apiSecretsMeta.encrypted,
        bytes: apiSecretsBytes,
        updatedAt: Number(apiSecretsMeta.updatedAt) || 0,
      } : null,
      companionMeta: companionMeta ? {
        fileName: normalizeBackendFileName(companionMeta.fileName) || 'taverndeck_companion_memory.json',
        msgCount: Number(companionMeta.msgCount) || 0,
        hasSummary: !!companionMeta.hasSummary,
        bytes: companionBytes,
        updatedAt: Number(companionMeta.updatedAt) || 0,
      } : null,
      aiHistoryMeta: aiHistoryMeta ? {
        fileName: normalizeBackendFileName(aiHistoryMeta.fileName) || 'taverndeck_ai_history.json',
        count: Number(aiHistoryMeta.count) || 0,
        todayCalls: Number(aiHistoryMeta.todayCalls) || 0,
        todayTokens: Number(aiHistoryMeta.todayTokens) || 0,
        bytes: aiHistoryBytes,
        updatedAt: Number(aiHistoryMeta.updatedAt) || 0,
      } : null,
      totalBytes: backendTotalBytes + backendLogTotalBytes + backendHostLogTotalBytes + favoritesBytes + notesBytes + apiSecretsBytes + companionBytes + aiHistoryBytes,
      items: backendItems,
      logItems: Object.values(backendLogMetaMap)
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
      hostLogItems: Object.values(backendHostLogMetaMap)
        .filter((it) => it && it.date)
        .map((it) => ({
          date: it.date,
          fileName: normalizeBackendFileName(it.fileName) || `taverndeck_host_log_${it.date}.json`,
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
    quickCounts: {
      autoUnpinnedCount,
      fullUnpinnedCount,
      orphanCount: orphanPayloadIds.length,
      missingPayloadCount: missingPayloadSnaps.length,
    },
    grandTotalBytes: globalTotalBytes + backendTotalBytes + backendLogTotalBytes + backendHostLogTotalBytes + favoritesBytes + notesBytes + apiSecretsBytes + companionBytes + aiHistoryBytes + tdLocalStorageBytes,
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

export function getEntryAlias(itemKey) {
  const map = state.store?.extensions?.entryAliases;
  if (!map || typeof map !== 'object' || !itemKey) return '';
  return typeof map[itemKey] === 'string' ? map[itemKey].trim() : '';
}

export function setEntryAlias(itemKey, alias) {
  if (!itemKey) return;
  state.store.extensions = state.store.extensions || {};
  const map = (state.store.extensions.entryAliases = state.store.extensions.entryAliases && typeof state.store.extensions.entryAliases === 'object'
    ? state.store.extensions.entryAliases
    : {});
  const clean = String(alias || '').trim();
  if (!clean) delete map[itemKey];
  else map[itemKey] = clean;
  if (Object.keys(map).length === 0) delete state.store.extensions.entryAliases;
  saveStore(state.store);
}

export function setEntryAliasesBatch(updates) {
  if (!updates || typeof updates !== 'object') return 0;
  state.store.extensions = state.store.extensions || {};
  const map = (state.store.extensions.entryAliases = state.store.extensions.entryAliases && typeof state.store.extensions.entryAliases === 'object'
    ? state.store.extensions.entryAliases
    : {});
  let cnt = 0;
  Object.keys(updates).forEach((k) => {
    const clean = String(updates[k] || '').trim();
    if (!k) return;
    if (!clean) {
      if (Object.prototype.hasOwnProperty.call(map, k)) { delete map[k]; cnt++; }
    } else if (map[k] !== clean) {
      map[k] = clean;
      cnt++;
    }
  });
  if (Object.keys(map).length === 0) delete state.store.extensions.entryAliases;
  saveStore(state.store);
  return cnt;
}

export function clearEntryAliasesByKeys(keys) {
  const map = state.store?.extensions?.entryAliases;
  if (!map || typeof map !== 'object') return 0;
  let cnt = 0;
  if (Array.isArray(keys)) {
    keys.forEach((k) => {
      if (Object.prototype.hasOwnProperty.call(map, k)) { delete map[k]; cnt++; }
    });
  } else {
    cnt = Object.keys(map).length;
    delete state.store.extensions.entryAliases;
  }
  if (state.store.extensions.entryAliases && Object.keys(state.store.extensions.entryAliases).length === 0) {
    delete state.store.extensions.entryAliases;
  }
  if (cnt > 0) saveStore(state.store);
  return cnt;
}

configureStorageBackend({
  getStore: () => state.store,
  saveStore,
});

configureStorageDiag({
  getStore: () => state.store,
  saveStore,
  onKeyRestored: (key) => {
    if (key === SNAPSHOT_PAYLOADS_STORAGE_KEY) {
      invalidateSnapshotPayloadCache(null);
      const map = readAllSnapshotPayloads();
      let restored = 0;
      (state.store.snapshots || []).forEach((s) => {
        if (s && !s.payloadFile && map[s.id] && s.mode !== 'full') {
          s.mode = 'full';
          try { s.payloadBytes = getUtf8ByteLength(stringifyWithRegExp(map[s.id])); } catch (e) {}
          restored++;
        }
      });
      if (restored > 0) saveStore(state.store);
    }
    if (key === MERGE_DRAFTS_STORAGE_KEY) state.mergeDrafts = loadMergeDrafts();
  },
  onKeyDeleted: (key) => {
    if (key === SNAPSHOT_PAYLOADS_STORAGE_KEY) {
      invalidateSnapshotPayloadCache({});
      repairMissingSnapshotPayloads();
    } else if (key === MERGE_DRAFTS_STORAGE_KEY) {
      state.mergeDrafts = { preset: null, worldbook: null };
    }
  },
});
