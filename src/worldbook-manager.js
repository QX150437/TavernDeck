import {
  callTH, hasTH, getST, notify, cloneWorldbookEntries, downloadJsonFile, logWarn,
} from './utils.js';
import { state, saveStore } from './store.js';

export function isInActiveChat() {
  try {
    const st = getST();
    const chatId = st?.getCurrentChatId?.() || st?.chatId;
    return !!(chatId && String(chatId).trim());
  } catch (e) {
    logWarn('检测当前聊天状态失败', e);
    return false;
  }
}

export function getWorldbookBindingsSnapshot() {
  const allBooks = hasTH('getWorldbookNames') ? (callTH('getWorldbookNames') || []) : [];
  const globalList = hasTH('getGlobalWorldbookNames') ? (callTH('getGlobalWorldbookNames') || []) : [];
  const globalSet = new Set(globalList);

  const hasCharacter = hasTH('getCurrentCharacterName') ? !!callTH('getCurrentCharacterName') : false;
  let charPrimary = null;
  let charAdditional = [];
  if (hasCharacter && hasTH('getCharWorldbookNames')) {
    try {
      const cw = callTH('getCharWorldbookNames', 'current');
      if (cw) {
        charPrimary = cw.primary || null;
        charAdditional = Array.isArray(cw.additional) ? cw.additional.slice() : [];
      }
    } catch (e) {
      logWarn('读取角色卡绑定世界书失败', e);
    }
  }

  const inChat = isInActiveChat();
  let chatBook = null;
  if (inChat && hasTH('getChatWorldbookName')) {
    try {
      chatBook = callTH('getChatWorldbookName', 'current');
    } catch (e) {
      logWarn('读取聊天绑定世界书失败', e);
    }
  }

  return {
    allBooks,
    globalList,
    globalSet,
    hasCharacter,
    inChat,
    charPrimary,
    charAdditional,
    charAdditionalSet: new Set(charAdditional),
    chatBook,
  };
}

export async function toggleGlobalWorldbook(bookName) {
  const snap = getWorldbookBindingsSnapshot();
  const next = snap.globalSet.has(bookName)
    ? snap.globalList.filter((n) => n !== bookName)
    : [...snap.globalList, bookName];
  await callTH('rebindGlobalWorldbooks', next);
  notify('success', snap.globalSet.has(bookName) ? `已从全局关闭「${bookName}」` : `已全局启用「${bookName}」`);
}

export async function toggleCharPrimaryWorldbook(bookName) {
  const snap = getWorldbookBindingsSnapshot();
  if (!snap.hasCharacter) throw new Error('当前未打开角色卡');
  const nextPrimary = snap.charPrimary === bookName ? null : bookName;
  const nextAdd = snap.charAdditional.filter((n) => n !== nextPrimary);
  await callTH('rebindCharWorldbooks', 'current', { primary: nextPrimary, additional: nextAdd });
  notify('success', nextPrimary ? `已设为角色卡主世界书「${bookName}」` : '已解除角色卡主世界书');
}

export async function toggleCharAdditionalWorldbook(bookName) {
  const snap = getWorldbookBindingsSnapshot();
  if (!snap.hasCharacter) throw new Error('当前未打开角色卡');
  const nextAdd = snap.charAdditionalSet.has(bookName)
    ? snap.charAdditional.filter((n) => n !== bookName)
    : [...snap.charAdditional, bookName];
  await callTH('rebindCharWorldbooks', 'current', { primary: snap.charPrimary, additional: nextAdd });
  notify('success', snap.charAdditionalSet.has(bookName) ? `已移除角色附加世界书「${bookName}」` : `已添加角色附加世界书「${bookName}」`);
}

export async function bindChatWorldbookSafe(bookName) {
  if (!isInActiveChat()) {
    throw new Error('当前未处于任何聊天中，请先打开角色卡聊天后再绑定/解绑聊天世界书');
  }
  const st = getST();
  if (!bookName) {
    if (st && st.chatMetadata) {
      delete st.chatMetadata.world_info;
      if (typeof st.saveMetadata === 'function') await st.saveMetadata();
    }
    const curCheck = hasTH('getChatWorldbookName') ? callTH('getChatWorldbookName', 'current') : null;
    if (curCheck) {
      const unbindBtn = document.getElementById('world_info_chat_unbind')
        || document.querySelector('[data-action="unbind-chat-lorebook"], #chat_lorebook_unbind');
      if (unbindBtn) unbindBtn.click();
    }
    notify('success', '已解绑当前聊天世界书');
    return;
  }

  await callTH('rebindChatWorldbook', 'current', bookName);
  const verified = hasTH('getChatWorldbookName') ? callTH('getChatWorldbookName', 'current') : bookName;
  if (verified !== bookName) {
    throw new Error('绑定聊天世界书未生效，请确认当前已打开有效聊天');
  }
  notify('success', `已绑定当前聊天世界书「${bookName}」`);
}

export async function createWorldbookSafe(name, sourceName = '') {
  const clean = String(name || '').trim();
  if (!clean) throw new Error('请输入世界书名称');
  const existing = hasTH('getWorldbookNames') ? (callTH('getWorldbookNames') || []) : [];
  if (existing.includes(clean)) throw new Error(`世界书「${clean}」已存在`);

  if (sourceName) {
    const entries = cloneWorldbookEntries(await callTH('getWorldbook', sourceName));
    await callTH('createWorldbook', clean, entries);
  } else {
    await callTH('createWorldbook', clean, []);
  }
  notify('success', `已创建世界书「${clean}」`);
}

function replaceBookRefInGroups(groups, oldName, newName) {
  if (!Array.isArray(groups)) return;
  groups.forEach((g) => {
    (g.items || []).forEach((it) => {
      if (it && it.type === 'worldbook' && it.book === oldName) {
        it.book = newName;
        it.key = `worldbook::${newName}::${it.uid}`;
      }
    });
    if (Array.isArray(g.children)) replaceBookRefInGroups(g.children, oldName, newName);
  });
}

export async function renameWorldbookSafe(oldName, newName) {
  const clean = String(newName || '').trim();
  if (!clean) throw new Error('请输入新世界书名称');
  if (clean === oldName) return;
  const existing = hasTH('getWorldbookNames') ? (callTH('getWorldbookNames') || []) : [];
  if (existing.includes(clean)) throw new Error(`世界书「${clean}」已存在`);

  const entries = cloneWorldbookEntries(await callTH('getWorldbook', oldName));
  await callTH('createWorldbook', clean, entries);

  try {
    const snap = getWorldbookBindingsSnapshot();
    if (snap.globalSet.has(oldName)) {
      const nextGlobal = snap.globalList.map((n) => (n === oldName ? clean : n));
      await callTH('rebindGlobalWorldbooks', nextGlobal);
    }
    if (snap.hasCharacter && (snap.charPrimary === oldName || snap.charAdditionalSet.has(oldName))) {
      const nextPrimary = snap.charPrimary === oldName ? clean : snap.charPrimary;
      const nextAdd = snap.charAdditional.map((n) => (n === oldName ? clean : n));
      await callTH('rebindCharWorldbooks', 'current', { primary: nextPrimary, additional: nextAdd });
    }
    if (snap.chatBook === oldName) {
      try { await callTH('rebindChatWorldbook', 'current', clean); } catch (e) { logWarn('重命名时迁移聊天世界书绑定失败', e); }
    }
  } catch (err) {
    try { await callTH('deleteWorldbook', clean); } catch (e) {}
    throw err;
  }

  (state.store.schemes || []).forEach((s) => replaceBookRefInGroups(s.groups, oldName, clean));
  (state.store.snapshots || []).forEach((s) => {
    if (!s || s.kind !== 'worldbook') return;
    if (s.targetName === oldName || s.presetName === oldName) {
      s.targetName = clean;
      s.presetName = clean;
    }
  });
  if (state.extraLoadedBooks && Object.prototype.hasOwnProperty.call(state.extraLoadedBooks, oldName)) {
    state.extraLoadedBooks[clean] = state.extraLoadedBooks[oldName];
    delete state.extraLoadedBooks[oldName];
  }
  const ext = state.store.extensions;
  if (ext && ext.aiEditDrafts && Object.prototype.hasOwnProperty.call(ext.aiEditDrafts, `worldbook::${oldName}`)) {
    ext.aiEditDrafts[`worldbook::${clean}`] = ext.aiEditDrafts[`worldbook::${oldName}`];
    delete ext.aiEditDrafts[`worldbook::${oldName}`];
  }
  saveStore(state.store);

  await callTH('deleteWorldbook', oldName);
  notify('success', `已将世界书重命名为「${clean}」`);
}

export async function deleteWorldbookSafe(name) {
  const ok = await callTH('deleteWorldbook', name);
  if (!ok) throw new Error(`删除世界书「${name}」失败`);
  let storeChanged = false;
  if (state.extraLoadedBooks && Object.prototype.hasOwnProperty.call(state.extraLoadedBooks, name)) {
    delete state.extraLoadedBooks[name];
  }
  const ext = state.store.extensions;
  if (ext && ext.aiEditDrafts && Object.prototype.hasOwnProperty.call(ext.aiEditDrafts, `worldbook::${name}`)) {
    delete ext.aiEditDrafts[`worldbook::${name}`];
    if (Object.keys(ext.aiEditDrafts).length === 0) delete ext.aiEditDrafts;
    storeChanged = true;
  }
  if (storeChanged) saveStore(state.store);
  notify('info', `已删除世界书「${name}」`);
}

export async function exportWorldbookFile(name) {
  let payload = null;
  try {
    const st = getST();
    if (st && typeof st.loadWorldInfo === 'function') {
      const raw = await st.loadWorldInfo(name);
      if (raw && typeof raw === 'object') payload = raw;
    }
  } catch (e) {
    logWarn(`从酒馆加载世界书「${name}」原始数据失败，改用助手导出`, e);
  }
  if (!payload) {
    payload = await callTH('getWorldbook', name);
  }
  downloadJsonFile(payload, `${name.replace(/[\\/:*?"<>|]/g, '_')}.json`);
  notify('success', `已导出世界书「${name}」`);
}

function normalizeWbNameKey(name) {
  return String(name || '')
    .normalize('NFKC')
    .replace(/\.json$/i, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

export function suggestUniqueWorldbookName(baseName, existingNames = null) {
  const list = existingNames || (hasTH('getWorldbookNames') ? (callTH('getWorldbookNames') || []) : []);
  const set = new Set(list.map(normalizeWbNameKey));
  const clean = String(baseName || '导入世界书').replace(/\.json$/i, '').trim() || '导入世界书';
  if (!set.has(normalizeWbNameKey(clean))) return clean;
  for (let i = 2; i < 200; i++) {
    const cand = `${clean} (${i})`;
    if (!set.has(normalizeWbNameKey(cand))) return cand;
  }
  return `${clean}-${Date.now().toString(36)}`;
}

export function detectDuplicateWorldbooks(candidateName) {
  const existingNames = hasTH('getWorldbookNames') ? (callTH('getWorldbookNames') || []) : [];
  const normCand = normalizeWbNameKey(candidateName);
  const matches = [];
  existingNames.forEach((n) => {
    if (n === candidateName) matches.push({ name: n, reason: '同名世界书', score: 100 });
    else if (normCand && normalizeWbNameKey(n) === normCand) matches.push({ name: n, reason: '规范化名称相同（大小写/空格差异）', score: 95 });
  });
  matches.sort((a, b) => b.score - a.score);
  return {
    hasDuplicate: matches.length > 0,
    exactNameMatch: existingNames.find((n) => n === candidateName) || null,
    primaryMatch: matches[0]?.name || '',
    matches,
    suggestedNewName: suggestUniqueWorldbookName(candidateName, existingNames),
  };
}

export async function importWorldbookDataSafe(targetName, rawText, parsedObj = null) {
  const cleanName = String(targetName || '').replace(/\.json$/i, '').trim();
  if (!cleanName) throw new Error('无效的世界书名称');
  const parsed = parsedObj || JSON.parse(rawText);
  const st = getST();

  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed) && parsed.entries && typeof parsed.entries === 'object') {
    if (typeof st?.saveWorldInfo === 'function') {
      await st.saveWorldInfo(cleanName, parsed, true);
      if (typeof st?.updateWorldInfoList === 'function') await st.updateWorldInfoList();
      return cleanName;
    }
    if (hasTH('importRawWorldbook')) {
      const jsonStr = typeof rawText === 'string' ? rawText : JSON.stringify(parsed);
      await callTH('importRawWorldbook', `${cleanName}.json`, jsonStr);
      return cleanName;
    }
  }

  if (Array.isArray(parsed) && hasTH('createOrReplaceWorldbook')) {
    await callTH('createOrReplaceWorldbook', cleanName, parsed, { render: 'debounced' });
    return cleanName;
  }

  throw new Error('不支持的世界书文件格式（需要 SillyTavern 世界书 JSON 或条目数组）');
}

export function moveWorldbookEntriesBatchBeforeIndex(list, fromIndices, beforeIdx) {
  if (!Array.isArray(list) || !Array.isArray(fromIndices) || fromIndices.length === 0) return false;
  const idxSet = new Set(fromIndices.map(Number).filter((n) => !Number.isNaN(n) && n >= 0 && n < list.length));
  if (idxSet.size === 0) return false;

  const target = Math.max(0, Math.min(list.length, Number(beforeIdx)));
  if (Number.isNaN(target)) return false;

  const moving = [];
  const before = [];
  const after = [];
  for (let i = 0; i < list.length; i++) {
    if (idxSet.has(i)) moving.push(list[i]);
    else if (i < target) before.push(list[i]);
    else after.push(list[i]);
  }
  const next = [...before, ...moving, ...after];
  if (next.every((item, i) => item === list[i])) return false;

  list.splice(0, list.length, ...next);
  return true;
}

export function disableAllRecursionInEntries(entries) {
  if (!Array.isArray(entries)) return 0;
  let changed = 0;
  entries.forEach((e) => {
    const cur = e.recursion || { prevent_incoming: false, prevent_outgoing: false, delay_until: null };
    if (!cur.prevent_incoming || !cur.prevent_outgoing || cur.delay_until !== null) {
      e.recursion = { prevent_incoming: true, prevent_outgoing: true, delay_until: null };
      changed++;
    }
  });
  return changed;
}

export function buildDefaultWorldbookEntry(fields = {}) {
  return {
    name: fields.name || '新条目',
    enabled: fields.enabled !== undefined ? !!fields.enabled : true,
    strategy: {
      type: fields.strategyType || 'selective',
      keys: Array.isArray(fields.keys) ? fields.keys : [],
      keys_secondary: {
        logic: fields.secLogic || 'and_any',
        keys: Array.isArray(fields.secKeys) ? fields.secKeys : [],
      },
      scan_depth: fields.scanDepth === 'same_as_global' || fields.scanDepth === undefined
        ? 'same_as_global'
        : Number(fields.scanDepth),
    },
    position: {
      type: fields.posType || 'after_character_definition',
      role: fields.role || 'system',
      depth: Number(fields.depth) || 4,
      order: Number(fields.order) || 100,
    },
    content: String(fields.content || ''),
    probability: fields.probability !== undefined ? Number(fields.probability) : 100,
    recursion: {
      prevent_incoming: !!fields.preventIncoming,
      prevent_outgoing: !!fields.preventOutgoing,
      delay_until: fields.delayUntil ? Number(fields.delayUntil) : null,
    },
    effect: {
      sticky: fields.sticky ? Number(fields.sticky) : null,
      cooldown: fields.cooldown ? Number(fields.cooldown) : null,
      delay: fields.delay ? Number(fields.delay) : null,
    },
  };
}

export const WB_POSITION_OPTIONS = [
  { v: 'before_character_definition', t: '角色定义之前' },
  { v: 'after_character_definition', t: '角色定义之后' },
  { v: 'before_example_messages', t: '示例消息之前' },
  { v: 'after_example_messages', t: '示例消息之后' },
  { v: 'before_author_note', t: '作者注释之前' },
  { v: 'after_author_note', t: '作者注释之后' },
  { v: 'at_depth', t: '按深度插入 (@D)' },
  { v: 'outlet', t: 'Outlet 输出口' },
];
