import {
  callTH, hasTH, getST, notify, genId, formatTime,
  computeLineDiff, cloneWorldbookEntries, cloneWorldbookEntry,
  formatKeysInput, keysSignature, downloadJsonFile, downloadTextFile, logWarn, logError,
} from './utils.js';
import {
  state, saveStore,
  getSnapshotPayload, setSnapshotPayload, deleteSnapshotPayload, serializeRegExpDeep, reviveRegExpDeep,
  readBackendJsonFile, writeBackendJsonFile,
} from './store.js';
import { recordOpStep } from './dev-tools.js';
import { refreshAllCatalogs, refreshWorldbookCatalog } from './catalog.js';
import {
  PRESET_SETTING_FIELDS, getPresetRegexes, savePresetRegexes,
  normalizePresetRegexList, tavernRegexToRawScript, sanitizePresetForExport,
} from './preset-manager.js';

const MAX_AUTO_SNAPSHOTS = 10;

async function pruneAutoSnapshots() {
  const list = state.store.snapshots || [];
  const autoUnpinned = list
    .filter((s) => s && s.auto && !s.pinned)
    .sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
  if (autoUnpinned.length <= MAX_AUTO_SNAPSHOTS) return;
  const toRemove = autoUnpinned.slice(0, autoUnpinned.length - MAX_AUTO_SNAPSHOTS);
  const toRemoveIds = new Set(toRemove.map((s) => s.id));
  state.store.snapshots = list.filter((s) => !toRemoveIds.has(s.id));
  await Promise.all(toRemove.map((s) => deleteSnapshotPayload(s)));
}

export async function captureCurrentSnapshotData(name, mode, opts = {}) {
  const targetPreset = opts.presetName || state.presetName || '当前预设';
  const sourceName = opts.sourceName || 'in_use';
  const preset = callTH('getPreset', sourceName);
  const prompts = preset && Array.isArray(preset.prompts) ? preset.prompts : [];
  let enabledCount = 0;
  const promptStates = prompts.map((p) => {
    const en = !!p.enabled;
    if (en) enabledCount++;
    return { id: String(p.id), name: String(p.name || p.id), enabled: en };
  });

  const snapId = opts.id || genId();
  const resolvedMode = mode === 'full' ? 'full' : 'state';
  const regexes = resolvedMode === 'full' && preset ? getPresetRegexes(sourceName, preset) : [];
  let payloadBytes = 0;
  let payloadFile = '';
  if (resolvedMode === 'full' && preset) {
    const saved = await setSnapshotPayload(snapId, {
      fullPresetData: {
        settings: JSON.parse(JSON.stringify(preset.settings || {})),
        prompts: JSON.parse(JSON.stringify(preset.prompts || [])),
        prompts_unused: JSON.parse(JSON.stringify(preset.prompts_unused || [])),
        regexes: JSON.parse(JSON.stringify(regexes)),
      },
    }, { prevFileName: opts.prevFileName });
    payloadBytes = saved.bytes;
    payloadFile = saved.fileName;
  } else if (opts.prevFileName) {
    await deleteSnapshotPayload({ id: snapId, payloadFile: opts.prevFileName });
  }

  return {
    id: snapId,
    kind: 'preset',
    name: name || `${targetPreset} · ${formatTime(Date.now())}`,
    note: typeof opts.note === 'string' ? opts.note.trim() : '',
    pinned: !!opts.pinned,
    auto: !!opts.auto,
    targetName: targetPreset,
    presetName: targetPreset,
    mode: resolvedMode,
    createdAt: opts.createdAt || Date.now(),
    updatedAt: Date.now(),
    payloadBytes,
    ...(payloadFile ? { payloadFile } : {}),
    stats: {
      enabledCount,
      totalCount: promptStates.length,
      unusedCount: Array.isArray(preset?.prompts_unused) ? preset.prompts_unused.length : 0,
      ...(resolvedMode === 'full' ? { regexCount: regexes.length } : {}),
    },
    promptStates,
  };
}

export async function captureWorldbookSnapshotData(bookName, name, mode, opts = {}) {
  if (!bookName) throw new Error('请选择要创建快照的世界书');
  const rawEntries = await callTH('getWorldbook', bookName);
  const entries = cloneWorldbookEntries(rawEntries);
  let enabledCount = 0;
  const entryStates = entries.map((e) => {
    const en = !!e.enabled;
    if (en) enabledCount++;
    return { uid: Number(e.uid), name: String(e.name || `条目 #${e.uid}`), enabled: en };
  });

  const snapId = opts.id || genId();
  const resolvedMode = mode === 'full' ? 'full' : 'state';
  let payloadBytes = 0;
  let payloadFile = '';
  if (resolvedMode === 'full') {
    const saved = await setSnapshotPayload(snapId, {
      fullWorldbookData: entries,
    }, { prevFileName: opts.prevFileName });
    payloadBytes = saved.bytes;
    payloadFile = saved.fileName;
  } else if (opts.prevFileName) {
    await deleteSnapshotPayload({ id: snapId, payloadFile: opts.prevFileName });
  }

  return {
    id: snapId,
    kind: 'worldbook',
    name: name || `${bookName} · ${formatTime(Date.now())}`,
    note: typeof opts.note === 'string' ? opts.note.trim() : '',
    pinned: !!opts.pinned,
    auto: !!opts.auto,
    targetName: bookName,
    presetName: bookName,
    mode: resolvedMode,
    createdAt: opts.createdAt || Date.now(),
    updatedAt: Date.now(),
    payloadBytes,
    ...(payloadFile ? { payloadFile } : {}),
    stats: {
      enabledCount,
      totalCount: entryStates.length,
    },
    entryStates,
  };
}

function getChatSnapshotLiveMeta() {
  const st = getST();
  const charName = hasTH('getCurrentCharacterName') ? (callTH('getCurrentCharacterName') || '') : (st?.name2 || '');
  let charId = '';
  try {
    if (hasTH('getCurrentCharacterId')) charId = String(callTH('getCurrentCharacterId') || '');
  } catch (e) {}
  const chatId = String(st?.getCurrentChatId?.() || st?.chatId || '').trim();
  const userName = String(st?.name1 || 'User').trim();
  return { st, charName, charId, chatId, userName };
}

function readLiveChatMessages() {
  const st = getST();
  if (Array.isArray(st?.chat)) {
    return JSON.parse(JSON.stringify(st.chat));
  }
  if (hasTH('getChatMessages') && hasTH('getLastMessageId')) {
    try {
      const lastId = Number(callTH('getLastMessageId'));
      if (!Number.isNaN(lastId) && lastId >= 0) {
        const arr = callTH('getChatMessages', `0-${lastId}`, { include_swipes: true }) || [];
        return arr.map((m) => ({
          name: m.name || '',
          is_user: m.role === 'user',
          is_system: !!m.is_hidden,
          mes: Array.isArray(m.swipes) ? (m.swipes[m.swipe_id || 0] ?? '') : '',
          swipe_id: Number(m.swipe_id) || 0,
          swipes: Array.isArray(m.swipes) ? m.swipes.slice() : [],
          swipe_info: Array.isArray(m.swipes_info) ? JSON.parse(JSON.stringify(m.swipes_info)) : [],
          variables: Array.isArray(m.swipes_data) ? JSON.parse(JSON.stringify(m.swipes_data)) : [],
        }));
      }
    } catch (e) {
      logWarn('读取聊天消息失败', e);
    }
  }
  return null;
}

function getChatMsgText(msg) {
  if (!msg || typeof msg !== 'object') return '';
  if (typeof msg.mes === 'string') return msg.mes;
  if (Array.isArray(msg.swipes)) {
    const idx = Number(msg.swipe_id) || 0;
    if (typeof msg.swipes[idx] === 'string') return msg.swipes[idx];
  }
  return '';
}

function summarizeChatMessages(messages) {
  const list = Array.isArray(messages) ? messages : [];
  let userCount = 0;
  let aiCount = 0;
  list.forEach((m) => {
    if (!m) return;
    if (m.is_user) userCount++;
    else if (m.extra?.type !== 'narrator') aiCount++;
  });
  return {
    enabledCount: list.length,
    totalCount: list.length,
    msgCount: list.length,
    userCount,
    aiCount,
    lastMsgId: list.length - 1,
  };
}

export async function captureHistoryChatSnapshotData(meta, rawMessages, name, opts = {}) {
  const { charId = '', charName = '', userName = '', chatId = '', chatMetadata = null } = meta || {};
  const cleanChatId = String(chatId || '').trim().replace(/\.jsonl$/i, '');
  if (!cleanChatId) throw new Error('缺少对话标识');
  const messages = Array.isArray(rawMessages) ? JSON.parse(JSON.stringify(rawMessages)) : [];
  let resolvedMeta = chatMetadata;
  let resolvedUser = String(userName || '').trim();
  let resolvedCharName = String(charName || '').trim();

  if (messages.length > 0 && messages[0] && typeof messages[0] === 'object'
    && !('mes' in messages[0]) && !('is_user' in messages[0])
    && (messages[0].user_name !== undefined || messages[0].character_name !== undefined || messages[0].chat_metadata !== undefined)) {
    const hdr = messages.shift();
    if (!resolvedMeta && hdr?.chat_metadata && typeof hdr.chat_metadata === 'object') {
      resolvedMeta = hdr.chat_metadata;
    }
    if (!resolvedUser && hdr?.user_name) resolvedUser = String(hdr.user_name);
    if (!resolvedCharName && hdr?.character_name) resolvedCharName = String(hdr.character_name);
  }

  const stats = summarizeChatMessages(messages);
  const snapId = opts.id || genId();
  const displayTarget = resolvedCharName || cleanChatId;
  if (!resolvedUser) {
    try { resolvedUser = String(getST()?.name1 || 'User').trim(); } catch (e) { resolvedUser = 'User'; }
  }

  const fullChatData = {
    charId: String(charId || ''),
    charName: resolvedCharName || displayTarget,
    userName: resolvedUser || 'User',
    chatId: cleanChatId,
    savedAt: Date.now(),
    messages,
    ...(resolvedMeta ? { chatMetadata: resolvedMeta } : {}),
  };

  const saved = await setSnapshotPayload(snapId, { fullChatData }, { prevFileName: opts.prevFileName });

  return {
    id: snapId,
    kind: 'chat',
    name: name || `${displayTarget} · ${stats.msgCount}楼 · ${formatTime(Date.now())}`,
    note: typeof opts.note === 'string' ? opts.note.trim() : '',
    pinned: !!opts.pinned,
    auto: !!opts.auto,
    targetName: cleanChatId,
    presetName: displayTarget,
    charId: String(charId || ''),
    charName: resolvedCharName || displayTarget,
    chatId: cleanChatId,
    mode: 'full',
    createdAt: opts.createdAt || Date.now(),
    updatedAt: Date.now(),
    payloadBytes: saved.bytes,
    ...(saved.fileName ? { payloadFile: saved.fileName } : {}),
    stats,
  };
}

export async function captureChatSnapshotData(name, opts = {}) {
  const { st, charName, charId, chatId, userName } = getChatSnapshotLiveMeta();
  if (!chatId) throw new Error('当前未进入任何聊天记录，请先打开角色卡聊天');
  const messages = readLiveChatMessages();
  if (!Array.isArray(messages)) throw new Error('未能读取当前聊天记录');

  let chatMetadata = null;
  try {
    if (st?.chatMetadata && typeof st.chatMetadata === 'object') {
      chatMetadata = JSON.parse(JSON.stringify(st.chatMetadata));
    }
  } catch (e) {}

  return captureHistoryChatSnapshotData(
    { charId, charName, userName, chatId, chatMetadata },
    messages,
    name,
    opts,
  );
}

const FAV_FILE_NAME = 'taverndeck_favorites.json';
const NOTE_FILE_NAME = 'taverndeck_notes.json';

export async function captureFavoritesSnapshotData(name, opts = {}) {
  const meta = state.store?.extensions?.favoritesMeta || null;
  const doc = (await readBackendJsonFile(FAV_FILE_NAME, meta?.fileName || '')) || {};
  const favoritesData = {
    folders: Array.isArray(doc.folders) ? doc.folders : [],
    tagList: Array.isArray(doc.tagList) ? doc.tagList : [],
    items: Array.isArray(doc.items) ? doc.items : [],
  };
  const snapId = opts.id || genId();
  const saved = await setSnapshotPayload(snapId, { favoritesData }, { prevFileName: opts.prevFileName });
  return {
    id: snapId,
    kind: 'favorites',
    name: name || `收藏夹 · ${favoritesData.items.length}条 · ${formatTime(Date.now())}`,
    note: typeof opts.note === 'string' ? opts.note.trim() : '',
    pinned: !!opts.pinned,
    auto: !!opts.auto,
    targetName: '收藏夹',
    presetName: '收藏夹',
    mode: 'full',
    createdAt: opts.createdAt || Date.now(),
    updatedAt: Date.now(),
    payloadBytes: saved.bytes,
    ...(saved.fileName ? { payloadFile: saved.fileName } : {}),
    stats: {
      enabledCount: favoritesData.items.length,
      totalCount: favoritesData.items.length,
      folderCount: favoritesData.folders.length,
    },
  };
}

export async function captureNotesSnapshotData(name, opts = {}) {
  const meta = state.store?.extensions?.notesMeta || null;
  const doc = (await readBackendJsonFile(NOTE_FILE_NAME, meta?.fileName || '')) || {};
  const notesData = {
    folders: Array.isArray(doc.folders) ? doc.folders : [],
    categories: Array.isArray(doc.categories) ? doc.categories : ['约定', '生日', '喜好', '设定', '重要', '待办'],
    items: Array.isArray(doc.items) ? doc.items : [],
  };
  const snapId = opts.id || genId();
  const saved = await setSnapshotPayload(snapId, { notesData }, { prevFileName: opts.prevFileName });
  return {
    id: snapId,
    kind: 'notes',
    name: name || `聊天笔记 · ${notesData.items.length}条 · ${formatTime(Date.now())}`,
    note: typeof opts.note === 'string' ? opts.note.trim() : '',
    pinned: !!opts.pinned,
    auto: !!opts.auto,
    targetName: '聊天笔记',
    presetName: '聊天笔记',
    mode: 'full',
    createdAt: opts.createdAt || Date.now(),
    updatedAt: Date.now(),
    payloadBytes: saved.bytes,
    ...(saved.fileName ? { payloadFile: saved.fileName } : {}),
    stats: {
      enabledCount: notesData.items.length,
      totalCount: notesData.items.length,
      folderCount: notesData.folders.length,
    },
  };
}

export async function createAutoBackupSnapshot(kind, targetName, reason = '操作前备份') {
  try {
    const kindLabel = kind === 'worldbook' ? '世界书' : (kind === 'chat' ? '聊天' : (kind === 'favorites' ? '收藏夹' : (kind === 'notes' ? '聊天笔记' : state.presetName)));
    const label = `[自动·${reason}] ${targetName || kindLabel} · ${formatTime(Date.now())}`;
    let snap = null;
    if (kind === 'favorites') {
      snap = await captureFavoritesSnapshotData(label, { auto: true });
    } else if (kind === 'notes') {
      snap = await captureNotesSnapshotData(label, { auto: true });
    } else if (kind === 'chat') {
      snap = await captureChatSnapshotData(label, { auto: true });
    } else if (kind === 'worldbook') {
      if (!targetName) return null;
      const books = hasTH('getWorldbookNames') ? (callTH('getWorldbookNames') || []) : [];
      if (!books.includes(targetName)) return null;
      snap = await captureWorldbookSnapshotData(targetName, label, 'full', { auto: true });
    } else {
      const sourceName = (targetName && targetName !== 'in_use' && targetName !== state.presetName) ? targetName : 'in_use';
      snap = await captureCurrentSnapshotData(label, 'full', {
        presetName: targetName === 'in_use' ? state.presetName : (targetName || state.presetName),
        sourceName,
        auto: true,
      });
    }
    if (!snap) return null;
    state.store.snapshots = state.store.snapshots || [];
    state.store.snapshots.unshift(snap);
    await pruneAutoSnapshots();
    saveStore(state.store);
    return snap;
  } catch (e) {
    logWarn('创建自动备份快照失败', e);
    return null;
  }
}

export function computeSnapshotDiff(snap) {
  if (!snap) return [];
  const diffs = [];

  if (snap.kind === 'favorites') {
    const curCnt = Number(state.store?.extensions?.favoritesMeta?.count) || 0;
    const snapCnt = Number(snap.stats?.totalCount) || 0;
    if (curCnt !== snapCnt) diffs.push({ name: '收藏数', from: curCnt, to: snapCnt, type: 'favorites' });
    return diffs;
  }

  if (snap.kind === 'notes') {
    const curCnt = Number(state.store?.extensions?.notesMeta?.count) || 0;
    const snapCnt = Number(snap.stats?.totalCount) || 0;
    if (curCnt !== snapCnt) diffs.push({ name: '笔记数', from: curCnt, to: snapCnt, type: 'notes' });
    return diffs;
  }

  if (snap.kind === 'chat') {
    const { chatId } = getChatSnapshotLiveMeta();
    const liveChat = getST()?.chat;
    if (!chatId || !Array.isArray(liveChat)) return diffs;
    const snapCount = Number(snap.stats?.msgCount ?? snap.stats?.totalCount ?? 0);
    const liveCount = liveChat.length;
    if (snapCount !== liveCount) {
      diffs.push({ name: `楼层数`, from: liveCount, to: snapCount, type: 'chat' });
    }
    return diffs;
  }

  if (snap.kind === 'worldbook') {
    const wbGroup = (state.catalog.worldbook?.groups || []).find((g) => g.bookName === snap.targetName);
    if (!wbGroup) return diffs;
    const byUid = new Map();
    const byName = new Map();
    wbGroup.items.forEach((it) => {
      byUid.set(Number(it.uid), it);
      if (it.name && !byName.has(it.name)) byName.set(it.name, it);
    });
    (snap.entryStates || []).forEach((es) => {
      const cur = byUid.get(Number(es.uid)) || byName.get(es.name);
      if (cur && !!cur.enabled !== !!es.enabled) {
        diffs.push({ name: cur.name, from: !!cur.enabled, to: !!es.enabled, type: 'worldbook' });
      }
    });
    return diffs;
  }

  const byId = new Map();
  const byName = new Map();
  state.catalog.preset.forEach((p) => {
    byId.set(p.ref.id, p);
    if (!byName.has(p.name)) byName.set(p.name, p);
  });

  (snap.promptStates || []).forEach((ps) => {
    const cur = byId.get(ps.id) || byName.get(ps.name);
    if (cur && !!cur.enabled !== !!ps.enabled) {
      diffs.push({ name: cur.name, from: !!cur.enabled, to: !!ps.enabled, type: 'preset' });
    }
  });
  return diffs;
}

function getPresetSettingLabel(key) {
  const f = PRESET_SETTING_FIELDS.find((x) => x.key === key);
  return f ? f.label : key;
}

function formatWbStrategySummary(e) {
  if (!e) return '';
  const s = e.strategy || {};
  return JSON.stringify({
    type: s.type || 'selective',
    keys: keysSignature(s.keys),
    secLogic: s.keys_secondary?.logic || 'and_any',
    secKeys: keysSignature(s.keys_secondary?.keys),
    scan: s.scan_depth ?? 'same_as_global',
  });
}

export async function computeDetailedSnapshotDiff(targetSnap, baseSnap = null) {
  const isCompare = !!baseSnap;
  const kind = targetSnap.kind === 'worldbook' ? 'worldbook' : (targetSnap.kind === 'chat' ? 'chat' : 'preset');
  const targetPayload = targetSnap.mode === 'full' ? await getSnapshotPayload(targetSnap) : null;
  const basePayload = baseSnap && baseSnap.mode === 'full' ? await getSnapshotPayload(baseSnap) : null;

  const result = {
    kind,
    isCompare,
    hasFullPayload: !!targetPayload,
    missingBook: false,
    switchDiffs: [],
    contentDiffs: [],
    settingDiffs: [],
    structDiffs: [],
    totalCount: 0,
  };

  if (kind === 'chat') {
    const targetMsgs = Array.isArray(targetPayload?.fullChatData?.messages) ? targetPayload.fullChatData.messages : [];
    const baseMsgs = isCompare
      ? (Array.isArray(basePayload?.fullChatData?.messages) ? basePayload.fullChatData.messages : [])
      : (readLiveChatMessages() || []);

    if (!isCompare && !getChatSnapshotLiveMeta().chatId) {
      result.missingBook = true;
      return result;
    }

    const maxLen = Math.max(targetMsgs.length, baseMsgs.length);
    for (let i = 0; i < maxLen; i++) {
      const tm = targetMsgs[i];
      const bm = baseMsgs[i];
      const who = (tm || bm)?.name || ((tm || bm)?.is_user ? '用户' : 'AI');
      const label = `#${i} ${who}`;
      if (tm && !bm) {
        result.structDiffs.push({
          diffId: `struct:chat:snap:${i}`,
          scope: 'chatMsg',
          change: 'in_snap_only',
          floorId: i,
          name: `${label} (${getChatMsgText(tm).slice(0, 36).replace(/\s+/g, ' ')})`,
          restorable: false,
        });
        continue;
      }
      if (!tm && bm) {
        result.structDiffs.push({
          diffId: `struct:chat:cur:${i}`,
          scope: 'chatMsg',
          change: 'in_cur_only',
          floorId: i,
          name: `${label} (${getChatMsgText(bm).slice(0, 36).replace(/\s+/g, ' ')})`,
          restorable: false,
        });
        continue;
      }
      if (!!bm.is_system !== !!tm.is_system) {
        result.switchDiffs.push({
          diffId: `sw:chat:hid:${i}`,
          scope: 'chatMsg',
          floorId: i,
          name: `${label}（隐藏状态）`,
          from: !bm.is_system,
          to: !tm.is_system,
          restorable: false,
        });
      }
      const bText = getChatMsgText(bm);
      const tText = getChatMsgText(tm);
      const metaChanges = [];
      if ((bm.name || '') !== (tm.name || '')) metaChanges.push(`发送者: ${bm.name || ''} → ${tm.name || ''}`);
      if ((Number(bm.swipe_id) || 0) !== (Number(tm.swipe_id) || 0)) {
        metaChanges.push(`Swipe: ${(Number(bm.swipe_id) || 0) + 1} → ${(Number(tm.swipe_id) || 0) + 1}`);
      }
      const contentChanged = bText !== tText;
      if (contentChanged || metaChanges.length > 0) {
        result.contentDiffs.push({
          diffId: `ct:chat:${i}`,
          scope: 'chatMsg',
          floorId: i,
          name: label,
          contentChanged,
          metaChanges,
          lineDiffs: contentChanged ? computeLineDiff(bText, tText) : [],
          restorable: false,
        });
      }
    }
    result.totalCount = result.switchDiffs.length + result.contentDiffs.length + result.structDiffs.length;
    return result;
  }

  if (kind === 'worldbook') {
    let baseEntries = null;
    let baseStates = null;

    if (isCompare) {
      baseStates = baseSnap.entryStates || [];
      baseEntries = basePayload?.fullWorldbookData || null;
    } else {
      const books = hasTH('getWorldbookNames') ? (callTH('getWorldbookNames') || []) : [];
      if (!books.includes(targetSnap.targetName)) {
        result.missingBook = true;
      } else {
        try {
          baseEntries = cloneWorldbookEntries(await callTH('getWorldbook', targetSnap.targetName));
          baseStates = baseEntries.map((e) => ({ uid: Number(e.uid), name: String(e.name || `条目 #${e.uid}`), enabled: !!e.enabled }));
        } catch (e) {
          result.missingBook = true;
        }
      }
    }

    const targetEntries = targetPayload?.fullWorldbookData || null;
    const targetStates = targetSnap.entryStates || [];

    if (!result.missingBook && Array.isArray(baseStates)) {
      const baseByUid = new Map();
      const baseByName = new Map();
      baseStates.forEach((s) => {
        baseByUid.set(Number(s.uid), s);
        if (s.name && !baseByName.has(s.name)) baseByName.set(s.name, s);
      });
      const baseFullByUid = new Map();
      const baseFullByName = new Map();
      (baseEntries || []).forEach((e) => {
        baseFullByUid.set(Number(e.uid), e);
        if (e.name && !baseFullByName.has(e.name)) baseFullByName.set(e.name, e);
      });

      const matchedBaseUids = new Set();

      targetStates.forEach((ts, idx) => {
        const matchedState = baseByUid.get(Number(ts.uid)) || baseByName.get(ts.name);
        const snapEntry = targetEntries ? (targetEntries.find((e) => Number(e.uid) === Number(ts.uid)) || targetEntries[idx]) : null;
        if (!matchedState) {
          result.structDiffs.push({
            diffId: `struct:wb:snap:${ts.uid}:${idx}`,
            change: 'in_snap_only',
            uid: ts.uid,
            name: ts.name,
            restorable: !!snapEntry,
            snapEntry: snapEntry ? cloneWorldbookEntry(snapEntry) : null,
          });
          return;
        }

        matchedBaseUids.add(Number(matchedState.uid));
        if (!!matchedState.enabled !== !!ts.enabled) {
          result.switchDiffs.push({
            diffId: `sw:wb:${ts.uid}`,
            scope: 'wbEntry',
            uid: ts.uid,
            baseUid: matchedState.uid,
            name: ts.name || matchedState.name,
            from: !!matchedState.enabled,
            to: !!ts.enabled,
            restorable: true,
          });
        }

        if (snapEntry && baseEntries) {
          const curEntry = baseFullByUid.get(Number(matchedState.uid)) || baseFullByName.get(ts.name);
          if (curEntry) {
            const metaChanges = [];
            if ((curEntry.name || '') !== (snapEntry.name || '')) metaChanges.push(`标题: ${curEntry.name} → ${snapEntry.name}`);
            if (formatWbStrategySummary(curEntry) !== formatWbStrategySummary(snapEntry)) {
              metaChanges.push(`策略/关键词: [${formatKeysInput(curEntry.strategy?.keys)}] → [${formatKeysInput(snapEntry.strategy?.keys)}]`);
            }
            if (JSON.stringify(curEntry.position || null) !== JSON.stringify(snapEntry.position || null)) {
              metaChanges.push(`位置/顺: ${curEntry.position?.type}(顺${curEntry.position?.order ?? 100}) → ${snapEntry.position?.type}(顺${snapEntry.position?.order ?? 100})`);
            }
            if (
              (curEntry.probability ?? 100) !== (snapEntry.probability ?? 100)
              || JSON.stringify(curEntry.recursion || null) !== JSON.stringify(snapEntry.recursion || null)
              || JSON.stringify(curEntry.effect || null) !== JSON.stringify(snapEntry.effect || null)
            ) {
              metaChanges.push('概率/递归/时效参数不同');
            }
            const contentChanged = (curEntry.content || '') !== (snapEntry.content || '');
            if (contentChanged || metaChanges.length > 0) {
              result.contentDiffs.push({
                diffId: `ct:wb:${ts.uid}`,
                scope: 'wbEntry',
                uid: ts.uid,
                baseUid: matchedState.uid,
                name: snapEntry.name || curEntry.name || `#${ts.uid}`,
                contentChanged,
                metaChanges,
                lineDiffs: contentChanged ? computeLineDiff(curEntry.content || '', snapEntry.content || '') : [],
                snapEntry: cloneWorldbookEntry(snapEntry),
                restorable: true,
              });
            }
          }
        }
      });

      baseStates.forEach((bs, idx) => {
        if (!matchedBaseUids.has(Number(bs.uid))) {
          result.structDiffs.push({
            diffId: `struct:wb:cur:${bs.uid}:${idx}`,
            change: 'in_cur_only',
            uid: bs.uid,
            name: bs.name,
            restorable: !!targetPayload,
          });
        }
      });
    }

    result.totalCount = result.switchDiffs.length + result.contentDiffs.length + result.structDiffs.length;
    return result;
  }

  let basePreset = null;
  let basePromptStates = null;

  if (isCompare) {
    basePromptStates = baseSnap.promptStates || [];
    basePreset = basePayload?.fullPresetData || null;
  } else {
    try {
      basePreset = callTH('getPreset', 'in_use');
    } catch (e) {
      basePreset = null;
    }
    const prompts = Array.isArray(basePreset?.prompts) ? basePreset.prompts : [];
    basePromptStates = prompts.map((p) => ({ id: String(p.id), name: String(p.name || p.id), enabled: !!p.enabled }));
  }

  const targetPreset = targetPayload?.fullPresetData || null;
  const targetPromptStates = targetSnap.promptStates || [];

  const baseById = new Map();
  const baseByName = new Map();
  (basePromptStates || []).forEach((ps) => {
    baseById.set(ps.id, ps);
    if (ps.name && !baseByName.has(ps.name)) baseByName.set(ps.name, ps);
  });

  const baseFullById = new Map();
  const baseFullByName = new Map();
  (basePreset?.prompts || []).forEach((p) => {
    baseFullById.set(String(p.id), p);
    if (p.name && !baseFullByName.has(p.name)) baseFullByName.set(p.name, p);
  });

  const matchedBaseIds = new Set();

  targetPromptStates.forEach((ts, idx) => {
    const matched = baseById.get(ts.id) || baseByName.get(ts.name);
    const snapPrompt = targetPreset?.prompts
      ? (targetPreset.prompts.find((p) => String(p.id) === ts.id) || targetPreset.prompts[idx])
      : null;

    if (!matched) {
      result.structDiffs.push({
        diffId: `struct:pm:snap:${ts.id}`,
        change: 'in_snap_only',
        id: ts.id,
        name: ts.name,
        restorable: !!snapPrompt,
        snapPrompt: snapPrompt ? JSON.parse(JSON.stringify(snapPrompt)) : null,
      });
      return;
    }

    matchedBaseIds.add(matched.id);
    if (!!matched.enabled !== !!ts.enabled) {
      result.switchDiffs.push({
        diffId: `sw:pm:${ts.id}`,
        scope: 'prompt',
        id: ts.id,
        baseId: matched.id,
        name: ts.name || matched.name,
        from: !!matched.enabled,
        to: !!ts.enabled,
        restorable: true,
      });
    }

    if (snapPrompt && basePreset?.prompts) {
      const curPrompt = baseFullById.get(matched.id) || baseFullByName.get(ts.name);
      if (curPrompt) {
        const metaChanges = [];
        if ((curPrompt.name || '') !== (snapPrompt.name || '')) metaChanges.push(`名称: ${curPrompt.name} → ${snapPrompt.name}`);
        if ((curPrompt.role || 'system') !== (snapPrompt.role || 'system')) metaChanges.push(`身份: ${curPrompt.role} → ${snapPrompt.role}`);
        if (JSON.stringify(curPrompt.position || null) !== JSON.stringify(snapPrompt.position || null)) {
          metaChanges.push('插入位置/深度不同');
        }
        const contentChanged = (curPrompt.content || '') !== (snapPrompt.content || '');
        if (contentChanged || metaChanges.length > 0) {
          result.contentDiffs.push({
            diffId: `ct:pm:${ts.id}`,
            scope: 'prompt',
            id: ts.id,
            baseId: matched.id,
            name: snapPrompt.name || curPrompt.name || ts.id,
            contentChanged,
            metaChanges,
            lineDiffs: contentChanged ? computeLineDiff(curPrompt.content || '', snapPrompt.content || '') : [],
            snapPrompt: JSON.parse(JSON.stringify(snapPrompt)),
            restorable: true,
          });
        }
      }
    }
  });

  (basePromptStates || []).forEach((bs) => {
    if (!matchedBaseIds.has(bs.id)) {
      result.structDiffs.push({
        diffId: `struct:pm:cur:${bs.id}`,
        change: 'in_cur_only',
        id: bs.id,
        name: bs.name,
        restorable: !!targetPayload,
      });
    }
  });

  if (targetPreset?.settings && basePreset?.settings) {
    const allKeys = new Set([
      ...Object.keys(targetPreset.settings),
      ...Object.keys(basePreset.settings),
    ]);
    allKeys.forEach((k) => {
      const cv = basePreset.settings[k];
      const sv = targetPreset.settings[k];
      if (JSON.stringify(cv) !== JSON.stringify(sv)) {
        result.settingDiffs.push({
          diffId: `st:${k}`,
          key: k,
          label: getPresetSettingLabel(k),
          from: cv,
          to: sv,
          restorable: true,
        });
      }
    });
  }

  const targetRegexes = Array.isArray(targetPreset?.regexes) ? targetPreset.regexes : null;
  const baseRegexes = isCompare
    ? (Array.isArray(basePreset?.regexes) ? basePreset.regexes : null)
    : getPresetRegexes('in_use', basePreset);

  if (Array.isArray(targetRegexes) && Array.isArray(baseRegexes)) {
    const baseRegById = new Map();
    const baseRegByName = new Map();
    baseRegexes.forEach((r) => {
      if (!r) return;
      baseRegById.set(String(r.id), r);
      if (r.script_name && !baseRegByName.has(r.script_name)) baseRegByName.set(r.script_name, r);
    });
    const matchedBaseRegIds = new Set();

    targetRegexes.forEach((tr, idx) => {
      if (!tr) return;
      const matched = baseRegById.get(String(tr.id)) || (tr.script_name ? baseRegByName.get(tr.script_name) : null);
      const regLabel = `[正则] ${tr.script_name || tr.id}`;
      if (!matched) {
        result.structDiffs.push({
          diffId: `struct:reg:snap:${tr.id}:${idx}`,
          scope: 'regex',
          change: 'in_snap_only',
          id: String(tr.id),
          name: regLabel,
          restorable: true,
          snapRegex: JSON.parse(JSON.stringify(tr)),
        });
        return;
      }

      matchedBaseRegIds.add(String(matched.id));
      if (!!matched.enabled !== !!tr.enabled) {
        result.switchDiffs.push({
          diffId: `sw:reg:${tr.id}`,
          scope: 'regex',
          id: String(tr.id),
          baseId: String(matched.id),
          name: regLabel,
          from: !!matched.enabled,
          to: !!tr.enabled,
          restorable: true,
        });
      }

      const metaChanges = [];
      if ((matched.script_name || '') !== (tr.script_name || '')) {
        metaChanges.push(`名称: ${matched.script_name} → ${tr.script_name}`);
      }
      if (
        JSON.stringify(matched.source || null) !== JSON.stringify(tr.source || null)
        || JSON.stringify(matched.destination || null) !== JSON.stringify(tr.destination || null)
        || !!matched.run_on_edit !== !!tr.run_on_edit
        || (matched.min_depth ?? null) !== (tr.min_depth ?? null)
        || (matched.max_depth ?? null) !== (tr.max_depth ?? null)
        || JSON.stringify(matched.trim_strings || []) !== JSON.stringify(tr.trim_strings || [])
      ) {
        metaChanges.push('作用范围/深度/修剪属性不同');
      }
      const curText = `查找: ${matched.find_regex || ''}\n---\n${matched.replace_string || ''}`;
      const snapText = `查找: ${tr.find_regex || ''}\n---\n${tr.replace_string || ''}`;
      const contentChanged = curText !== snapText;
      if (contentChanged || metaChanges.length > 0) {
        result.contentDiffs.push({
          diffId: `ct:reg:${tr.id}`,
          scope: 'regex',
          id: String(tr.id),
          baseId: String(matched.id),
          name: regLabel,
          contentChanged,
          metaChanges,
          lineDiffs: contentChanged ? computeLineDiff(curText, snapText) : [],
          snapRegex: JSON.parse(JSON.stringify(tr)),
          restorable: true,
        });
      }
    });

    baseRegexes.forEach((br, idx) => {
      if (!br || matchedBaseRegIds.has(String(br.id))) return;
      result.structDiffs.push({
        diffId: `struct:reg:cur:${br.id}:${idx}`,
        scope: 'regex',
        change: 'in_cur_only',
        id: String(br.id),
        name: `[正则] ${br.script_name || br.id}`,
        restorable: true,
      });
    });
  }

  result.totalCount = result.switchDiffs.length
    + result.contentDiffs.length
    + result.settingDiffs.length
    + result.structDiffs.length;
  return result;
}

export async function applySnapshot(snap, restoreFull, opts = {}) {
  if (!snap || state.isBusy) return false;
  recordOpStep(`执行${restoreFull ? '完整' : '开关'}快照恢复`, snap.name);
  state.isBusy = true;
  try {
    if (!opts.skipAutoBackup) {
      const autoKind = ['worldbook', 'chat', 'favorites', 'notes'].includes(snap.kind) ? snap.kind : 'preset';
      const autoTarget = snap.kind === 'worldbook'
        ? snap.targetName
        : (snap.kind === 'chat' ? (getChatSnapshotLiveMeta().chatId || snap.targetName)
          : (snap.kind === 'favorites' ? '收藏夹' : (snap.kind === 'notes' ? '聊天笔记' : state.presetName)));
      const autoSnap = await createAutoBackupSnapshot(autoKind, autoTarget, '恢复前备份');
      if (autoSnap) state.lastUndoSnapshotId = autoSnap.id;
    }

    const payload = snap.mode === 'full' ? await getSnapshotPayload(snap) : null;

    if (snap.kind === 'favorites') {
      const fd = payload?.favoritesData;
      if (!fd || !Array.isArray(fd.items)) throw new Error('该收藏夹快照载荷缺失或已损坏，无法恢复');
      const ext = state.store.extensions = state.store.extensions || {};
      const prevMeta = ext.favoritesMeta || null;
      const nextDoc = {
        app: 'TavernDeck',
        updatedAt: Date.now(),
        folders: Array.isArray(fd.folders) ? JSON.parse(JSON.stringify(fd.folders)) : [],
        tagList: Array.isArray(fd.tagList) ? fd.tagList.slice() : [],
        items: JSON.parse(JSON.stringify(fd.items)),
      };
      const res = await writeBackendJsonFile(FAV_FILE_NAME, nextDoc, { prevFileName: prevMeta?.fileName || '' });
      ext.favoritesMeta = {
        fileName: res.fileName || FAV_FILE_NAME,
        count: nextDoc.items.length,
        folderCount: nextDoc.folders.length,
        bytes: res.bytes,
        updatedAt: nextDoc.updatedAt,
      };
      saveStore(state.store);
      state.isBusy = false;
      notify('success', `已恢复收藏夹快照「${snap.name}」（共 ${nextDoc.items.length} 条）`);
      return true;
    }

    if (snap.kind === 'notes') {
      const nd = payload?.notesData;
      if (!nd || !Array.isArray(nd.items)) throw new Error('该笔记快照载荷缺失或已损坏，无法恢复');
      const ext = state.store.extensions = state.store.extensions || {};
      const prevMeta = ext.notesMeta || null;
      const nextDoc = {
        app: 'TavernDeck',
        updatedAt: Date.now(),
        folders: Array.isArray(nd.folders) ? JSON.parse(JSON.stringify(nd.folders)) : [],
        categories: Array.isArray(nd.categories) ? nd.categories.slice() : ['约定', '生日', '喜好', '设定', '重要', '待办'],
        items: JSON.parse(JSON.stringify(nd.items)),
      };
      const res = await writeBackendJsonFile(NOTE_FILE_NAME, nextDoc, { prevFileName: prevMeta?.fileName || '' });
      ext.notesMeta = {
        fileName: res.fileName || NOTE_FILE_NAME,
        count: nextDoc.items.length,
        folderCount: nextDoc.folders.length,
        bytes: res.bytes,
        updatedAt: nextDoc.updatedAt,
      };
      saveStore(state.store);
      state.isBusy = false;
      notify('success', `已恢复聊天笔记快照「${snap.name}」（共 ${nextDoc.items.length} 条）`);
      return true;
    }

    if (snap.kind === 'chat') {
      const msgs = payload?.fullChatData?.messages;
      if (!Array.isArray(msgs)) throw new Error('该聊天快照载荷缺失或已损坏，无法恢复');
      const st = getST();
      if (!st || !st.getCurrentChatId?.()) {
        throw new Error('请先进入目标角色卡聊天后再恢复聊天快照');
      }
      const cloned = JSON.parse(JSON.stringify(msgs));
      if (Array.isArray(st.chat)) {
        st.chat.splice(0, st.chat.length, ...cloned);
        if (typeof st.saveChat === 'function') await st.saveChat();
        if (typeof st.reloadCurrentChat === 'function') await st.reloadCurrentChat();
      } else if (hasTH('deleteChatMessages') && hasTH('createChatMessages') && hasTH('getLastMessageId')) {
        const lastId = Number(callTH('getLastMessageId'));
        if (!Number.isNaN(lastId) && lastId >= 0) {
          await callTH('deleteChatMessages', Array.from({ length: lastId + 1 }, (_, i) => i), { refresh: 'none' });
        }
        await callTH('createChatMessages', cloned.map((m) => ({
          name: m.name || '',
          role: m.is_user ? 'user' : (m.extra?.type === 'narrator' ? 'system' : 'assistant'),
          is_hidden: !!m.is_system,
          message: getChatMsgText(m),
          extra: m.extra || {},
        })), { refresh: 'all' });
      } else {
        throw new Error('当前环境不支持聊天记录写入接口');
      }
      state.isBusy = false;
      notify('success', `已恢复聊天快照「${snap.name}」（共 ${cloned.length} 楼）`);
      return true;
    }

    if (snap.kind === 'worldbook') {
      const bookName = snap.targetName;
      const allBooks = hasTH('getWorldbookNames') ? (callTH('getWorldbookNames') || []) : [];
      const exists = allBooks.includes(bookName);

      if (restoreFull && payload?.fullWorldbookData) {
        const copy = cloneWorldbookEntries(payload.fullWorldbookData);
        if (exists) await callTH('replaceWorldbook', bookName, copy, { render: 'debounced' });
        else await callTH('createWorldbook', bookName, copy);
      } else {
        if (!exists) throw new Error(`世界书「${bookName}」已不存在，无法仅恢复开关状态`);
        const byUid = new Map();
        const byName = new Map();
        (snap.entryStates || []).forEach((es) => {
          byUid.set(Number(es.uid), !!es.enabled);
          if (es.name && !byName.has(es.name)) byName.set(es.name, !!es.enabled);
        });
        await callTH('updateWorldbookWith', bookName, (entries) =>
          (entries || []).map((e) => {
            if (byUid.has(Number(e.uid))) e.enabled = byUid.get(Number(e.uid));
            else if (e.name && byName.has(e.name)) e.enabled = byName.get(e.name);
            return e;
          }),
        );
      }

      state.isBusy = false;
      await refreshWorldbookCatalog(false);
      notify('success', `已应用世界书快照「${snap.name}」`);
      return true;
    }

    if (restoreFull && payload?.fullPresetData) {
      const fp = payload.fullPresetData;
      await callTH('updatePresetWith', 'in_use', (preset) => {
        preset.settings = JSON.parse(JSON.stringify(fp.settings || preset.settings));
        preset.prompts = JSON.parse(JSON.stringify(fp.prompts || preset.prompts));
        preset.prompts_unused = JSON.parse(JSON.stringify(fp.prompts_unused || preset.prompts_unused || []));
        return preset;
      }, { render: 'immediate' });
      if (Array.isArray(fp.regexes)) {
        await savePresetRegexes('in_use', fp.regexes, false);
      }
    } else {
      const stateById = new Map();
      const stateByName = new Map();
      (snap.promptStates || []).forEach((ps) => {
        stateById.set(ps.id, !!ps.enabled);
        if (!stateByName.has(ps.name)) stateByName.set(ps.name, !!ps.enabled);
      });
      await callTH('updatePresetWith', 'in_use', (preset) => {
        if (preset && Array.isArray(preset.prompts)) {
          preset.prompts.forEach((p) => {
            if (stateById.has(p.id)) p.enabled = stateById.get(p.id);
            else if (stateByName.has(p.name)) p.enabled = stateByName.get(p.name);
          });
        }
        return preset;
      }, { render: 'immediate' });
    }

    state.isBusy = false;
    await refreshAllCatalogs();
    notify('success', `已应用快照「${snap.name}」`);
    return true;
  } catch (e) {
    state.isBusy = false;
    logError('恢复快照失败', e);
    notify('error', `恢复快照失败: ${e && e.message ? e.message : e}`);
    return false;
  }
}

export async function applySelectiveSnapshot(snap, diffObj, selectedDiffIds) {
  if (!snap || !diffObj || !(selectedDiffIds instanceof Set) || selectedDiffIds.size === 0 || state.isBusy) {
    return false;
  }
  recordOpStep('执行局部差异恢复', `${snap.name} (${selectedDiffIds.size} 项)`);
  state.isBusy = true;
  try {
    const autoSnap = await createAutoBackupSnapshot(
      snap.kind === 'worldbook' ? 'worldbook' : 'preset',
      snap.kind === 'worldbook' ? snap.targetName : state.presetName,
      '局部恢复前备份',
    );
    if (autoSnap) state.lastUndoSnapshotId = autoSnap.id;

    if (snap.kind === 'worldbook') {
      const bookName = snap.targetName;
      const curEntries = cloneWorldbookEntries(await callTH('getWorldbook', bookName));
      const switchMap = new Map();
      const contentMap = new Map();
      diffObj.switchDiffs.forEach((d) => {
        if (selectedDiffIds.has(d.diffId)) switchMap.set(Number(d.baseUid ?? d.uid), d.to);
      });
      diffObj.contentDiffs.forEach((d) => {
        if (selectedDiffIds.has(d.diffId)) contentMap.set(Number(d.baseUid ?? d.uid), d.snapEntry);
      });

      const removeUids = new Set();
      const addEntries = [];
      diffObj.structDiffs.forEach((d) => {
        if (!selectedDiffIds.has(d.diffId)) return;
        if (d.change === 'in_cur_only') removeUids.add(Number(d.uid));
        else if (d.change === 'in_snap_only' && d.snapEntry) addEntries.push(cloneWorldbookEntry(d.snapEntry));
      });

      const nextEntries = [];
      curEntries.forEach((e) => {
        const uid = Number(e.uid);
        if (removeUids.has(uid)) return;
        let next = e;
        if (contentMap.has(uid)) {
          const prevEnabled = next.enabled;
          next = cloneWorldbookEntry(contentMap.get(uid));
          next.uid = uid;
          next.enabled = prevEnabled;
        }
        if (switchMap.has(uid)) {
          next.enabled = switchMap.get(uid);
        }
        nextEntries.push(next);
      });
      addEntries.forEach((ae) => nextEntries.push(ae));

      await callTH('replaceWorldbook', bookName, nextEntries, { render: 'debounced' });
      state.isBusy = false;
      await refreshWorldbookCatalog(false);
      notify('success', `已局部恢复 ${selectedDiffIds.size} 项差异到「${bookName}」`);
      return true;
    }

    const promptSwitchMap = new Map();
    const promptContentMap = new Map();
    const regexSwitchMap = new Map();
    const regexContentMap = new Map();

    diffObj.switchDiffs.forEach((d) => {
      if (!selectedDiffIds.has(d.diffId)) return;
      if (d.scope === 'prompt') promptSwitchMap.set(String(d.baseId ?? d.id), d.to);
      else if (d.scope === 'regex') regexSwitchMap.set(String(d.baseId ?? d.id), d.to);
    });
    diffObj.contentDiffs.forEach((d) => {
      if (!selectedDiffIds.has(d.diffId)) return;
      if (d.scope === 'prompt') promptContentMap.set(String(d.baseId ?? d.id), d.snapPrompt);
      else if (d.scope === 'regex') regexContentMap.set(String(d.baseId ?? d.id), d.snapRegex);
    });

    const settingUpdates = diffObj.settingDiffs.filter((d) => selectedDiffIds.has(d.diffId));
    const removePromptIds = new Set();
    const addPrompts = [];
    const removeRegexIds = new Set();
    const addRegexes = [];
    diffObj.structDiffs.forEach((d) => {
      if (!selectedDiffIds.has(d.diffId)) return;
      if (d.scope === 'regex') {
        if (d.change === 'in_cur_only') removeRegexIds.add(String(d.id));
        else if (d.change === 'in_snap_only' && d.snapRegex) addRegexes.push(JSON.parse(JSON.stringify(d.snapRegex)));
      } else {
        if (d.change === 'in_cur_only') removePromptIds.add(String(d.id));
        else if (d.change === 'in_snap_only' && d.snapPrompt) addPrompts.push(JSON.parse(JSON.stringify(d.snapPrompt)));
      }
    });

    if (
      promptSwitchMap.size > 0
      || promptContentMap.size > 0
      || settingUpdates.length > 0
      || removePromptIds.size > 0
      || addPrompts.length > 0
    ) {
      await callTH('updatePresetWith', 'in_use', (preset) => {
        if (settingUpdates.length > 0) {
          preset.settings = preset.settings || {};
          settingUpdates.forEach((st) => {
            preset.settings[st.key] = st.to === undefined ? undefined : JSON.parse(JSON.stringify(st.to));
          });
        }
        const nextPrompts = [];
        (preset.prompts || []).forEach((p) => {
          const pid = String(p.id);
          if (removePromptIds.has(pid)) return;
          let next = p;
          if (promptContentMap.has(pid)) {
            const prevEn = !!next.enabled;
            next = JSON.parse(JSON.stringify(promptContentMap.get(pid)));
            next.id = pid;
            next.enabled = prevEn;
          }
          if (promptSwitchMap.has(pid)) {
            next.enabled = promptSwitchMap.get(pid);
          }
          nextPrompts.push(next);
        });
        addPrompts.forEach((ap) => nextPrompts.push(ap));
        preset.prompts = nextPrompts;
        return preset;
      }, { render: 'immediate' });
    }

    if (
      regexSwitchMap.size > 0
      || regexContentMap.size > 0
      || removeRegexIds.size > 0
      || addRegexes.length > 0
    ) {
      const curRegexes = getPresetRegexes('in_use');
      const nextRegexes = [];
      curRegexes.forEach((r) => {
        const rid = String(r.id);
        if (removeRegexIds.has(rid)) return;
        let next = JSON.parse(JSON.stringify(r));
        if (regexContentMap.has(rid)) {
          const prevEn = !!next.enabled;
          next = JSON.parse(JSON.stringify(regexContentMap.get(rid)));
          next.id = rid;
          next.enabled = prevEn;
        }
        if (regexSwitchMap.has(rid)) {
          next.enabled = regexSwitchMap.get(rid);
        }
        nextRegexes.push(next);
      });
      addRegexes.forEach((ar) => nextRegexes.push(JSON.parse(JSON.stringify(ar))));
      await savePresetRegexes('in_use', nextRegexes, false);
    }

    state.isBusy = false;
    await refreshAllCatalogs();
    notify('success', `已局部恢复 ${selectedDiffIds.size} 项差异`);
    return true;
  } catch (e) {
    state.isBusy = false;
    logError('局部恢复快照失败', e);
    notify('error', `局部恢复失败: ${e && e.message ? e.message : e}`);
    return false;
  }
}

export async function saveSnapshotAsNewTarget(snap, newName) {
  const clean = String(newName || '').trim();
  if (!clean) throw new Error('请输入新名称');
  recordOpStep('将快照另存为新目标', `${snap?.name || ''} -> ${clean}`);
  const payload = await getSnapshotPayload(snap);
  if (!payload) throw new Error('该快照不包含完整数据，无法另存为独立预设或世界书');

  if (snap.kind === 'worldbook') {
    if (!payload.fullWorldbookData) throw new Error('完整世界书数据不可用');
    const existing = hasTH('getWorldbookNames') ? (callTH('getWorldbookNames') || []) : [];
    if (existing.includes(clean)) throw new Error(`世界书「${clean}」已存在`);
    await callTH('createWorldbook', clean, cloneWorldbookEntries(payload.fullWorldbookData));
    await refreshWorldbookCatalog(false);
    notify('success', `已将快照另存为新世界书「${clean}」`);
    return clean;
  }

  if (clean === 'in_use') throw new Error('不能使用 in_use 作为预设名称');
  const existing = hasTH('getPresetNames') ? (callTH('getPresetNames') || []) : [];
  if (existing.includes(clean)) throw new Error(`预设「${clean}」已存在`);
  const fp = payload.fullPresetData;
  await callTH('createPreset', clean, {
    settings: JSON.parse(JSON.stringify(fp.settings || {})),
    prompts: JSON.parse(JSON.stringify(fp.prompts || [])),
    prompts_unused: JSON.parse(JSON.stringify(fp.prompts_unused || [])),
    extensions: {},
  });
  if (Array.isArray(fp.regexes) && fp.regexes.length > 0) {
    await savePresetRegexes(clean, fp.regexes, false);
  }
  await refreshAllCatalogs();
  notify('success', `已将快照另存为新预设「${clean}」`);
  return clean;
}

export async function exportSingleSnapshotAsStandardJson(snap) {
  if (!snap) return;
  const safeName = String(snap.name || snap.targetName || 'snapshot').replace(/[\\/:*?"<>|]/g, '_');
  const payload = snap.mode === 'full' ? await getSnapshotPayload(snap) : null;
  if (snap.mode === 'full' && payload) {
    if (snap.kind === 'chat' && payload.fullChatData && Array.isArray(payload.fullChatData.messages)) {
      const fd = payload.fullChatData;
      const header = {
        user_name: fd.userName || 'User',
        character_name: fd.charName || snap.charName || 'Character',
        create_date: new Date(snap.createdAt || Date.now()).toISOString(),
        ...(fd.chatMetadata ? { chat_metadata: fd.chatMetadata } : {}),
      };
      const lines = [JSON.stringify(header), ...fd.messages.map((m) => JSON.stringify(m))];
      downloadTextFile(lines.join('\n') + '\n', `${safeName}.jsonl`, 'application/x-ndjson;charset=utf-8');
      notify('success', `已导出聊天记录文件「${safeName}.jsonl」（共 ${fd.messages.length} 楼）`);
      return;
    }
    if (snap.kind === 'worldbook' && payload.fullWorldbookData) {
      downloadJsonFile(serializeRegExpDeep(payload.fullWorldbookData), `${safeName}-世界书.json`);
      notify('success', `已导出标准世界书文件「${safeName}」`);
      return;
    }
    if ((!snap.kind || snap.kind === 'preset') && payload.fullPresetData) {
      const fp = payload.fullPresetData;
      const extensions = Array.isArray(fp.regexes) && fp.regexes.length > 0
        ? { regex_scripts: fp.regexes.map(tavernRegexToRawScript) }
        : {};
      const { sanitized } = sanitizePresetForExport({
        settings: fp.settings || {},
        prompts: fp.prompts || [],
        prompts_unused: fp.prompts_unused || [],
        extensions,
      });
      downloadJsonFile(sanitized, `${safeName}-预设.json`);
      notify('success', `已导出标准预设文件「${safeName}」`);
      return;
    }
  }
  const copy = JSON.parse(JSON.stringify(snap));
  delete copy.payloadFile;
  if (payload) {
    if (payload.fullPresetData) copy.fullPresetData = serializeRegExpDeep(payload.fullPresetData);
    if (payload.fullWorldbookData) copy.fullWorldbookData = serializeRegExpDeep(payload.fullWorldbookData);
    if (payload.fullChatData) copy.fullChatData = payload.fullChatData;
    if (payload.favoritesData) copy.favoritesData = payload.favoritesData;
    if (payload.notesData) copy.notesData = payload.notesData;
  }
  downloadJsonFile({ app: 'TavernDeck', schemaVersion: 3, exportedAt: Date.now(), scope: 'partial', snapshots: [copy] }, `${safeName}-快照.json`);
  notify('success', `已导出快照「${snap.name}」`);
}

export async function importSnapshotsFromFile(rawText, fileName = '', fallbackKind = 'preset') {
  const cleanFileBase = String(fileName || '导入快照')
    .replace(/\.(jsonl|json)$/i, '')
    .replace(/-(?:快照|预设|世界书)$/i, '')
    .trim() || '导入快照';
  const text = String(rawText || '').trim();
  if (!text) throw new Error('文件内容为空');

  const added = [];
  const existingIds = new Set((state.store.snapshots || []).map((s) => s.id));
  const allocId = (cand) => {
    let next = cand && typeof cand === 'string' ? cand : genId();
    if (existingIds.has(next)) next = genId();
    existingIds.add(next);
    return next;
  };

  if (/\.jsonl$/i.test(fileName) || (!text.startsWith('{') && !text.startsWith('[') && text.includes('\n'))) {
    const lines = text.split(/\r?\n/).map((ln) => ln.trim()).filter(Boolean);
    const objs = [];
    for (let i = 0; i < lines.length; i++) {
      try { objs.push(JSON.parse(lines[i])); } catch (e) { throw new Error(`第 ${i + 1} 行 JSONL 解析失败`); }
    }
    if (objs.length === 0) throw new Error('未在 JSONL 文件中找到有效聊天记录');
    const snap = await captureHistoryChatSnapshotData(
      { chatId: `${cleanFileBase}-${Date.now().toString(36)}` },
      objs,
      `${cleanFileBase} (导入)`,
    );
    snap.id = allocId(snap.id);
    added.push(snap);
  } else {
    let parsed;
    try { parsed = JSON.parse(text); } catch (e) { throw new Error('JSON 文件解析失败'); }

    const importOneSnapshotObj = async (rawSnap) => {
      if (!rawSnap || typeof rawSnap !== 'object') return null;
      const copy = JSON.parse(JSON.stringify(rawSnap));
      copy.id = allocId(copy.id);
      copy.kind = ['worldbook', 'chat', 'favorites', 'notes'].includes(copy.kind) ? copy.kind : 'preset';
      copy.targetName = copy.targetName || copy.presetName || cleanFileBase;
      copy.presetName = copy.presetName || copy.targetName;
      copy.note = typeof copy.note === 'string' ? copy.note : '';
      copy.pinned = !!copy.pinned;
      copy.auto = false;
      copy.createdAt = Number(copy.createdAt) || Date.now();
      copy.updatedAt = Date.now();
      delete copy.payloadFile;

      const heavy = {};
      if (copy.fullPresetData) heavy.fullPresetData = copy.fullPresetData;
      if (copy.fullWorldbookData) heavy.fullWorldbookData = reviveRegExpDeep(copy.fullWorldbookData);
      if (copy.fullChatData) heavy.fullChatData = copy.fullChatData;
      if (copy.favoritesData) heavy.favoritesData = copy.favoritesData;
      if (copy.notesData) heavy.notesData = copy.notesData;
      if (Object.keys(heavy).length > 0) {
        const saved = await setSnapshotPayload(copy.id, heavy);
        copy.mode = 'full';
        copy.payloadBytes = saved.bytes;
        if (saved.fileName) copy.payloadFile = saved.fileName;
      } else {
        copy.mode = 'state';
        copy.payloadBytes = 0;
      }
      delete copy.fullPresetData;
      delete copy.fullWorldbookData;
      delete copy.fullChatData;
      delete copy.favoritesData;
      delete copy.notesData;
      return copy;
    };

    if (parsed && parsed.app === 'TavernDeck' && Array.isArray(parsed.snapshots)) {
      for (let i = 0; i < parsed.snapshots.length; i++) {
        const s = await importOneSnapshotObj(parsed.snapshots[i]);
        if (s) added.push(s);
      }
      if (added.length === 0) throw new Error('备份文件中不包含任何快照');
    } else if (parsed && typeof parsed === 'object' && (Array.isArray(parsed.promptStates) || Array.isArray(parsed.entryStates) || parsed.fullPresetData || parsed.fullWorldbookData || parsed.fullChatData || parsed.favoritesData || parsed.notesData)) {
      const s = await importOneSnapshotObj(parsed);
      if (s) added.push(s);
    } else if (Array.isArray(parsed) || (parsed && Array.isArray(parsed.entries))) {
      const rawArr = Array.isArray(parsed) ? parsed : parsed.entries;
      const entries = cloneWorldbookEntries(reviveRegExpDeep(rawArr));
      let enabledCount = 0;
      const entryStates = entries.map((e) => {
        const en = !!e.enabled;
        if (en) enabledCount++;
        return { uid: Number(e.uid), name: String(e.name || `条目 #${e.uid}`), enabled: en };
      });
      const snapId = allocId('');
      const saved = await setSnapshotPayload(snapId, { fullWorldbookData: entries });
      added.push({
        id: snapId,
        kind: 'worldbook',
        name: `${cleanFileBase} (导入)`,
        note: '',
        pinned: false,
        auto: false,
        targetName: cleanFileBase,
        presetName: cleanFileBase,
        mode: 'full',
        createdAt: Date.now(),
        updatedAt: Date.now(),
        payloadBytes: saved.bytes,
        ...(saved.fileName ? { payloadFile: saved.fileName } : {}),
        stats: { enabledCount, totalCount: entryStates.length },
        entryStates,
      });
    } else if (parsed && Array.isArray(parsed.prompts)) {
      const prompts = JSON.parse(JSON.stringify(parsed.prompts));
      const promptsUnused = Array.isArray(parsed.prompts_unused) ? JSON.parse(JSON.stringify(parsed.prompts_unused)) : [];
      const regexes = normalizePresetRegexList(parsed?.extensions?.regex_scripts || parsed?.regexes);
      let enabledCount = 0;
      const promptStates = prompts.map((p) => {
        const en = !!p.enabled;
        if (en) enabledCount++;
        return { id: String(p.id || p.identifier || genId()), name: String(p.name || p.id || '未命名'), enabled: en };
      });
      const snapId = allocId('');
      const saved = await setSnapshotPayload(snapId, {
        fullPresetData: {
          settings: JSON.parse(JSON.stringify(parsed.settings || {})),
          prompts,
          prompts_unused: promptsUnused,
          regexes,
        },
      });
      added.push({
        id: snapId,
        kind: 'preset',
        name: `${cleanFileBase} (导入)`,
        note: '',
        pinned: false,
        auto: false,
        targetName: cleanFileBase,
        presetName: cleanFileBase,
        mode: 'full',
        createdAt: Date.now(),
        updatedAt: Date.now(),
        payloadBytes: saved.bytes,
        ...(saved.fileName ? { payloadFile: saved.fileName } : {}),
        stats: { enabledCount, totalCount: promptStates.length, unusedCount: promptsUnused.length, regexCount: regexes.length },
        promptStates,
      });
    } else {
      throw new Error(`无法识别的快照文件格式（当前分类：${fallbackKind}）`);
    }
  }

  state.store.snapshots = state.store.snapshots || [];
  state.store.snapshots.unshift(...added);
  saveStore(state.store);
  return { count: added.length, primaryKind: added[0]?.kind || fallbackKind };
}
