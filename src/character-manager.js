import { getST, hasTH, callTH, downloadJsonFile, logWarn } from './utils.js';

export function isFavFlag(val) {
  return val === true || val === 'true' || val === 1;
}

export function parseTagsStr(raw) {
  return Array.from(new Set(
    String(raw || '').split(/[\n,，、]+/).map((s) => s.trim()).filter(Boolean),
  ));
}

export function estimateTokens(text) {
  const s = String(text || '');
  if (!s) return 0;
  let cjk = 0;
  for (let i = 0; i < s.length; i++) {
    if (s.charCodeAt(i) > 0x2e80) cjk++;
  }
  const other = s.length - cjk;
  return Math.max(1, Math.round(cjk * 0.7 + other * 0.28));
}

export function getAvatarThumbUrl(st, avatar) {
  if (!avatar) return '';
  try {
    if (typeof st?.getThumbnailUrl === 'function') {
      return st.getThumbnailUrl('avatar', avatar) || '';
    }
  } catch (e) {}
  try {
    if (hasTH('getCharAvatarPath')) {
      return callTH('getCharAvatarPath', avatar) || '';
    }
  } catch (e) {}
  return `/characters/${encodeURIComponent(avatar)}`;
}

export function getAvatarFullUrl(avatar) {
  if (!avatar) return '';
  try {
    if (hasTH('getCharAvatarPath')) {
      const p = callTH('getCharAvatarPath', avatar);
      if (p) return p;
    }
  } catch (e) {}
  return `/characters/${encodeURIComponent(avatar)}`;
}

function countScriptsInTrees(trees) {
  if (!Array.isArray(trees)) return 0;
  let cnt = 0;
  trees.forEach((node) => {
    if (!node) return;
    if (node.type === 'folder') cnt += countScriptsInTrees(node.scripts);
    else cnt += 1;
  });
  return cnt;
}

export function collectCharacters() {
  const st = getST();
  const list = Array.isArray(st?.characters) ? st.characters : [];
  const curAvatar = hasTH('getCurrentCharacterId') ? (callTH('getCurrentCharacterId') || '') : '';
  const curIdx = st?.characterId !== undefined && st?.characterId !== '' ? Number(st.characterId) : -1;

  const globalTagsById = new Map();
  if (Array.isArray(st?.tags)) {
    st.tags.forEach((t) => {
      if (t && t.id && t.name) globalTagsById.set(String(t.id), String(t.name));
    });
  }
  const tagMap = st?.tagMap && typeof st.tagMap === 'object' ? st.tagMap : {};

  return list.map((ch, idx) => {
    if (!ch || !ch.avatar) return null;
    const v2 = ch.data || {};
    const exts = v2.extensions || {};
    const mappedTagNames = Array.isArray(tagMap[ch.avatar])
      ? tagMap[ch.avatar].map((id) => globalTagsById.get(String(id))).filter(Boolean)
      : [];
    const chTags = Array.isArray(ch.tags) ? ch.tags : [];
    const v2Tags = Array.isArray(v2.tags) ? v2.tags : [];
    const tags = Array.from(new Set([...chTags, ...v2Tags, ...mappedTagNames].filter(Boolean).map(String)));
    const worldbook = String(exts.world || v2.character_book?.name || '').trim();
    const isCurrent = (curAvatar && ch.avatar === curAvatar) || (curIdx >= 0 && idx === curIdx);
    const fav = ch.fav !== undefined
      ? isFavFlag(ch.fav)
      : (exts.fav !== undefined ? isFavFlag(exts.fav) : false);
    const desc = String(ch.description || v2.description || '');
    const personality = String(ch.personality || v2.personality || '');
    const scenario = String(ch.scenario || v2.scenario || '');
    const mesExample = String(ch.mes_example || v2.mes_example || '');
    const creator = String(v2.creator || '');
    const creatorNotes = String(ch.creatorcomment || v2.creator_notes || '');
    const version = String(v2.character_version || '');
    const altGreetings = Array.isArray(v2.alternate_greetings) ? v2.alternate_greetings : [];
    const greetingCount = 1 + altGreetings.filter((x) => typeof x === 'string').length;
    const regexScripts = Array.isArray(exts.regex_scripts) ? exts.regex_scripts : [];
    const scriptTrees = Array.isArray(exts.tavern_helper?.scripts) ? exts.tavern_helper.scripts : [];
    const totalChars = desc.length + personality.length + scenario.length + mesExample.length;

    return {
      idx,
      avatar: String(ch.avatar),
      name: String(ch.name || v2.name || ch.avatar.replace(/\.png$/i, '')),
      thumbUrl: getAvatarThumbUrl(st, ch.avatar),
      isCurrent,
      fav,
      worldbook,
      tags,
      desc,
      personality,
      scenario,
      mesExample,
      creator,
      creatorNotes,
      version,
      greetingCount,
      regexCount: regexScripts.length,
      scriptCount: countScriptsInTrees(scriptTrees),
      totalChars,
      estTokens: estimateTokens(desc + personality + scenario + mesExample),
      lastChat: String(ch.chat || ''),
      createDate: String(ch.create_date || ''),
      dateLastChat: Number(ch.date_last_chat) || 0,
      raw: ch,
    };
  }).filter(Boolean);
}

export function getAllTagsSummary(items, includeNative = true) {
  const map = new Map();
  if (includeNative) {
    const st = getST();
    if (Array.isArray(st?.tags)) {
      st.tags.forEach((t) => {
        const name = String(t?.name || '').trim();
        if (name && !map.has(name)) map.set(name, 0);
      });
    }
  }
  (items || []).forEach((c) => {
    (c.tags || []).forEach((t) => {
      const name = String(t || '').trim();
      if (name) map.set(name, (map.get(name) || 0) + 1);
    });
  });
  return Array.from(map.entries())
    .map(([tag, count]) => ({ tag, count }))
    .sort((a, b) => (b.count - a.count) || a.tag.localeCompare(b.tag, 'zh-CN'));
}

export function addNativeTag(rawName) {
  const clean = String(rawName || '').trim();
  if (!clean) return false;
  const st = getST();
  if (!st || !Array.isArray(st.tags)) return false;
  if (st.tags.some((t) => String(t?.name || '').trim() === clean)) return false;
  st.tags.push({
    id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    name: clean,
    folder_type: 'NONE',
    filter_state: 'UNDEFINED',
    create_date: Date.now(),
    color: '',
    color2: '',
  });
  if (typeof st.saveSettingsDebounced === 'function') st.saveSettingsDebounced();
  return true;
}

export async function mergeCharAttributes(payload) {
  const st = getST();
  const headers = typeof st?.getRequestHeaders === 'function'
    ? st.getRequestHeaders()
    : { 'Content-Type': 'application/json' };
  const res = await fetch('/api/characters/merge-attributes', {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const txt = await res.text().catch(() => '');
    throw new Error(txt || `HTTP ${res.status}`);
  }
  return true;
}

export async function refreshHostCharacters() {
  const st = getST();
  if (typeof st?.getCharacters === 'function') {
    await st.getCharacters();
  }
}

export async function syncNativeWorldInfoUi(targetBookName = '') {
  const st = getST();
  try {
    if (typeof st?.updateWorldInfoList === 'function') {
      await st.updateWorldInfoList();
    }
  } catch (e) {
    logWarn('同步原生世界书列表失败', e);
  }
  const book = String(targetBookName || '').trim()
    || (hasTH('getCharWorldbookNames') ? (() => {
      try { return callTH('getCharWorldbookNames', 'current')?.primary || ''; } catch (e) { return ''; }
    })() : '');
  if (book) {
    try {
      if (typeof st?.reloadWorldInfoEditor === 'function') {
        st.reloadWorldInfoEditor(book, false);
      }
    } catch (e) {
      logWarn('刷新原生世界书编辑器失败', e);
    }
  }
}

export async function openCharByAvatar(avatar) {
  const st = getST();
  const list = Array.isArray(st?.characters) ? st.characters : [];
  const idx = list.findIndex((c) => c && c.avatar === avatar);
  if (idx < 0) throw new Error('未找到对应角色卡');
  if (typeof st?.selectCharacterById === 'function') {
    await st.selectCharacterById(idx, { switchMenu: false });
  } else {
    throw new Error('当前酒馆版本不支持 selectCharacterById 接口');
  }
}

export function buildV2ExportCard(item, thChar) {
  const raw = item.raw || {};
  const v2 = raw.data || {};
  const firstMsgs = Array.isArray(thChar?.first_messages) && thChar.first_messages.length > 0
    ? thChar.first_messages
    : [raw.first_mes || v2.first_mes || '', ...(Array.isArray(v2.alternate_greetings) ? v2.alternate_greetings : [])];

  return {
    spec: 'chara_card_v2',
    spec_version: '2.0',
    data: {
      name: item.name,
      description: thChar?.description ?? raw.description ?? v2.description ?? '',
      personality: raw.personality ?? v2.personality ?? '',
      scenario: raw.scenario ?? v2.scenario ?? '',
      first_mes: firstMsgs[0] || '',
      mes_example: raw.mes_example ?? v2.mes_example ?? '',
      creator_notes: thChar?.creator_notes ?? raw.creatorcomment ?? v2.creator_notes ?? '',
      system_prompt: v2.system_prompt || '',
      post_history_instructions: v2.post_history_instructions || '',
      alternate_greetings: firstMsgs.slice(1),
      tags: item.tags.slice(),
      creator: thChar?.creator ?? v2.creator ?? '',
      character_version: thChar?.version ?? v2.character_version ?? '',
      extensions: thChar?.extensions ? JSON.parse(JSON.stringify(thChar.extensions)) : JSON.parse(JSON.stringify(v2.extensions || {})),
      ...(v2.character_book ? { character_book: JSON.parse(JSON.stringify(v2.character_book)) } : {}),
    },
  };
}

export async function exportSingleCharacter(item) {
  const thChar = hasTH('getCharacter') ? await callTH('getCharacter', item.avatar).catch(() => null) : null;
  const cardObj = buildV2ExportCard(item, thChar);
  const safe = item.name.replace(/[\\/:*?"<>|]/g, '_');
  downloadJsonFile(cardObj, `${safe}.json`);
}

export async function exportCharactersBundle(items) {
  const cards = [];
  for (const item of items) {
    const thChar = hasTH('getCharacter') ? await callTH('getCharacter', item.avatar).catch(() => null) : null;
    cards.push(buildV2ExportCard(item, thChar));
  }
  const dateStr = new Date().toISOString().slice(0, 10);
  downloadJsonFile({ app: 'TavernDeck', type: 'character_bundle', exportedAt: Date.now(), count: cards.length, cards }, `TavernDeck-角色卡打包-${dateStr}.json`);
}

function syncNativeTagMapForChar(st, avatar, nextTags) {
  if (!st || !avatar || !Array.isArray(st.tags) || !st.tagMap || typeof st.tagMap !== 'object') return false;
  const tagIdByName = new Map();
  st.tags.forEach((t) => {
    if (t && t.id && t.name) tagIdByName.set(String(t.name), String(t.id));
  });
  const ids = [];
  let created = false;
  (nextTags || []).forEach((name) => {
    const clean = String(name || '').trim();
    if (!clean) return;
    let id = tagIdByName.get(clean);
    if (!id) {
      id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
      st.tags.push({
        id,
        name: clean,
        folder_type: 'NONE',
        filter_state: 'UNDEFINED',
        create_date: Date.now(),
        color: '',
        color2: '',
      });
      tagIdByName.set(clean, id);
      created = true;
    }
    if (!ids.includes(id)) ids.push(id);
  });
  st.tagMap[avatar] = ids;
  if (typeof st.saveSettingsDebounced === 'function') {
    st.saveSettingsDebounced();
  }
  return created;
}

export async function setCharacterFav(avatar, nextFav) {
  const flag = !!nextFav;
  await mergeCharAttributes({
    avatar,
    fav: String(flag),
    data: { extensions: { fav: flag } },
  });
  const st = getST();
  const ch = Array.isArray(st?.characters) ? st.characters.find((c) => c && c.avatar === avatar) : null;
  if (ch) {
    ch.fav = flag;
    ch.data = ch.data || {};
    ch.data.extensions = ch.data.extensions || {};
    ch.data.extensions.fav = flag;
  }
  return flag;
}

export function syncCharacterMetaLocal(avatar, { fav, tags } = {}) {
  const st = getST();
  const ch = Array.isArray(st?.characters) ? st.characters.find((c) => c && c.avatar === avatar) : null;
  if (ch) {
    if (fav !== undefined) {
      const flag = !!fav;
      ch.fav = flag;
      ch.data = ch.data || {};
      ch.data.extensions = ch.data.extensions || {};
      ch.data.extensions.fav = flag;
    }
    if (Array.isArray(tags)) {
      const cleanTags = Array.from(new Set(tags.map((s) => String(s || '').trim()).filter(Boolean)));
      ch.tags = cleanTags.slice();
      ch.data = ch.data || {};
      ch.data.tags = cleanTags.slice();
      syncNativeTagMapForChar(st, avatar, cleanTags);
    }
  }
}

export async function saveCharacterTags(avatar, nextTags) {
  const cleanTags = Array.from(new Set((Array.isArray(nextTags) ? nextTags : []).map((s) => String(s || '').trim()).filter(Boolean)));
  await mergeCharAttributes({
    avatar,
    tags: cleanTags,
    data: { tags: cleanTags },
  });
  syncCharacterMetaLocal(avatar, { tags: cleanTags });
  return cleanTags;
}

export async function batchToggleFav(items, targetFav) {
  let ok = 0;
  for (const it of items) {
    if (!!it.fav === !!targetFav) continue;
    await setCharacterFav(it.avatar, !!targetFav);
    ok++;
  }
  return ok;
}

export async function batchUpdateTags(items, addTags, removeTags) {
  const addList = (addTags || []).filter(Boolean);
  const remSet = new Set((removeTags || []).filter(Boolean));
  let ok = 0;
  for (const it of items) {
    const next = Array.from(new Set([
      ...it.tags.filter((t) => !remSet.has(t)),
      ...addList,
    ]));
    const changed = next.length !== it.tags.length || next.some((t, i) => t !== it.tags[i]);
    if (!changed) continue;
    await saveCharacterTags(it.avatar, next);
    ok++;
  }
  return ok;
}

export async function renameTagAcrossAll(items, oldTag, newTag) {
  const cleanNew = String(newTag || '').trim();
  if (!oldTag || !cleanNew || oldTag === cleanNew) return 0;
  let ok = 0;
  for (const it of items) {
    if (!it.tags.includes(oldTag)) continue;
    const next = Array.from(new Set(it.tags.map((t) => (t === oldTag ? cleanNew : t))));
    await saveCharacterTags(it.avatar, next);
    ok++;
  }
  const st = getST();
  if (st && Array.isArray(st.tags)) {
    const oldObj = st.tags.find((t) => String(t?.name || '') === oldTag);
    const hasNew = st.tags.some((t) => String(t?.name || '') === cleanNew);
    if (oldObj && !hasNew) {
      oldObj.name = cleanNew;
    } else if (oldObj && hasNew) {
      st.tags.splice(st.tags.indexOf(oldObj), 1);
    }
    if (typeof st.saveSettingsDebounced === 'function') st.saveSettingsDebounced();
  }
  return ok;
}

export async function deleteTagAcrossAll(items, tag) {
  if (!tag) return 0;
  let ok = 0;
  for (const it of items) {
    if (!it.tags.includes(tag)) continue;
    const next = it.tags.filter((t) => t !== tag);
    await saveCharacterTags(it.avatar, next);
    ok++;
  }
  const st = getST();
  if (st && Array.isArray(st.tags)) {
    const idx = st.tags.findIndex((t) => String(t?.name || '') === tag);
    if (idx >= 0) {
      const removed = st.tags.splice(idx, 1)[0];
      if (removed?.id && st.tagMap && typeof st.tagMap === 'object') {
        Object.keys(st.tagMap).forEach((k) => {
          if (Array.isArray(st.tagMap[k])) {
            st.tagMap[k] = st.tagMap[k].filter((id) => String(id) !== String(removed.id));
          }
        });
      }
      if (typeof st.saveSettingsDebounced === 'function') st.saveSettingsDebounced();
    }
  }
  return ok;
}

export async function loadCharacterChatMessages(avatar, chatEntry, charName = '') {
  const fileName = String(chatEntry?.file_name || chatEntry?.name || '').trim();
  if (!fileName) throw new Error('缺少对话文件名');
  const chatBase = fileName.replace(/\.jsonl$/i, '');
  const st = getST();
  const curAvatar = hasTH('getCurrentCharacterId') ? (callTH('getCurrentCharacterId') || '') : '';
  const curChatId = String(st?.getCurrentChatId?.() || st?.chatId || '').trim().replace(/\.jsonl$/i, '');

  if (curAvatar && curAvatar === avatar && curChatId && curChatId === chatBase && Array.isArray(st?.chat)) {
    return {
      isCurrent: true,
      chatId: curChatId,
      messages: JSON.parse(JSON.stringify(st.chat)),
      chatMetadata: st?.chatMetadata ? JSON.parse(JSON.stringify(st.chatMetadata)) : null,
    };
  }

  if (hasTH('getChatHistoryDetail') && chatEntry && typeof chatEntry === 'object') {
    try {
      const dict = await callTH('getChatHistoryDetail', [chatEntry], false);
      const arr = dict?.[fileName] || dict?.[`${chatBase}.jsonl`] || dict?.[chatBase];
      if (Array.isArray(arr) && arr.length > 0) {
        return { isCurrent: false, chatId: chatBase, messages: arr, chatMetadata: null };
      }
    } catch (e) {
      logWarn('通过 getChatHistoryDetail 读取历史对话失败，尝试原生接口', e);
    }
  }

  const headers = typeof st?.getRequestHeaders === 'function'
    ? st.getRequestHeaders()
    : { 'Content-Type': 'application/json' };
  const res = await fetch('/api/chats/get', {
    method: 'POST',
    headers,
    body: JSON.stringify({
      ch_name: charName || avatar.replace(/\.png$/i, ''),
      file_name: chatBase,
      avatar_url: avatar,
    }),
  });
  if (!res.ok) {
    const txt = await res.text().catch(() => '');
    throw new Error(txt || `HTTP ${res.status}`);
  }
  const data = await res.json();
  if (!Array.isArray(data)) throw new Error('读取到的对话数据格式无效');
  return { isCurrent: false, chatId: chatBase, messages: data, chatMetadata: null };
}

export async function deleteCharacterChat(avatar, fileName) {
  if (!avatar || !fileName) throw new Error('缺少角色或对话文件名');
  const st = getST();
  const headers = typeof st?.getRequestHeaders === 'function'
    ? st.getRequestHeaders()
    : { 'Content-Type': 'application/json' };
  const rawName = String(fileName).trim();
  const chatBase = rawName.replace(/\.jsonl$/i, '');
  const chatfile = `${chatBase}.jsonl`;
  const curAvatar = hasTH('getCurrentCharacterId') ? (callTH('getCurrentCharacterId') || '') : '';
  const curChatId = String(st?.getCurrentChatId?.() || st?.chatId || '').trim().replace(/\.jsonl$/i, '');
  const isCurrentChat = !!(curAvatar && curAvatar === avatar && curChatId && curChatId === chatBase);

  const res = await fetch('/api/chats/delete', {
    method: 'POST',
    headers,
    body: JSON.stringify({
      chatfile,
      avatar_url: avatar,
    }),
  });
  if (!res.ok) {
    const txt = await res.text().catch(() => '');
    throw new Error(txt || `HTTP ${res.status}`);
  }

  const removeStaleChatDom = () => {
    try {
      const selectors = [
        '.select_chat_block',
        '.recentChat',
        '.welcomeRecent [data-file]',
        '.welcomeRecent [file_name]',
        '.welcomeRecent [data-file-name]',
        '.welcomeRecent [data-chat]',
      ].join(',');
      document.querySelectorAll(selectors).forEach((el) => {
        const rawAttr = el.getAttribute('file_name')
          || el.getAttribute('data-file')
          || el.getAttribute('data-file-name')
          || el.getAttribute('data-chat')
          || '';
        const norm = String(rawAttr).trim().replace(/\.jsonl$/i, '');
        if (!norm || norm !== chatBase) return;
        const elAvatar = String(el.getAttribute('data-avatar') || el.getAttribute('avatar') || '').trim();
        if (elAvatar && avatar && elAvatar !== avatar) return;
        el.remove();
      });
    } catch (e) {}
  };

  removeStaleChatDom();

  try {
    const ch = Array.isArray(st?.characters) ? st.characters.find((c) => c && c.avatar === avatar) : null;
    if (ch && String(ch.chat || '').trim().replace(/\.jsonl$/i, '') === chatBase) {
      ch.chat = '';
    }
  } catch (e) {}

  try {
    if (st?.eventSource && st?.eventTypes?.CHAT_DELETED) {
      await st.eventSource.emit(st.eventTypes.CHAT_DELETED, chatfile);
    }
  } catch (e) {
    logWarn('派发 CHAT_DELETED 事件失败', e);
  }

  if (isCurrentChat) {
    try {
      if (typeof st?.clearChat === 'function') await st.clearChat();
    } catch (e) {
      logWarn('清空当前已删除聊天视口失败', e);
    }
  }

  await refreshHostCharacters().catch((e) => logWarn('删除对话后刷新角色列表失败', e));
  removeStaleChatDom();
  return { isCurrentChat };
}

export async function batchBindWorldbook(items, bookName) {
  let ok = 0;
  const target = bookName ? String(bookName) : null;
  for (const it of items) {
    if (hasTH('updateCharacterWith')) {
      await callTH('updateCharacterWith', it.avatar, (ch) => {
        ch.worldbook = target;
        return ch;
      });
      ok++;
    } else {
      await mergeCharAttributes({ avatar: it.avatar, data: { extensions: { world: target || '' } } });
      ok++;
    }
  }
  return ok;
}

async function validateCharacterImportResult(res, fallbackMsg = '') {
  if (res === false) {
    const err = new Error(fallbackMsg || '角色卡导入失败');
    err._serverRejected = true;
    throw err;
  }
  if (!res || typeof res !== 'object') return res || true;

  if ('ok' in res) {
    const rawText = typeof res.text === 'function' ? await res.text().catch(() => '') : '';
    let parsed = null;
    if (rawText) {
      try { parsed = JSON.parse(rawText); } catch (e) {}
    }
    if (!res.ok) {
      const detail = parsed?.error ? `error: ${parsed.error}` : (rawText || `HTTP ${res.status}`);
      const err = new Error(`导入角色卡失败：${detail}`);
      err._serverRejected = true;
      throw err;
    }
    if (parsed && parsed.error) {
      const reason = parsed.error === true ? '角色卡文件无效或缺少有效元数据' : String(parsed.error);
      const err = new Error(`服务端返回错误（${reason}）`);
      err._serverRejected = true;
      throw err;
    }
    if (parsed && typeof parsed === 'object' && 'file_name' in parsed && !parsed.file_name) {
      const err = new Error('服务端未返回有效角色卡文件名，导入失败');
      err._serverRejected = true;
      throw err;
    }
    return parsed || true;
  }

  if (res.error) {
    const reason = res.error === true ? '角色卡文件无效或缺少有效元数据' : String(res.error);
    const err = new Error(`服务端返回错误（${reason}）`);
    err._serverRejected = true;
    throw err;
  }
  return res;
}

export async function importCharacterFile(file) {
  if (!file) throw new Error('未选择文件');
  const rawName = String(file.name || 'character.png');
  const extMatch = rawName.match(/\.([A-Za-z0-9]+)$/);
  const ext = extMatch ? extMatch[1].toLowerCase() : 'png';
  const baseName = extMatch ? rawName.slice(0, -extMatch[0].length) : rawName;
  const normalizedName = `${baseName}.${ext}`;

  const st = getST();
  const rawHeaders = typeof st?.getRequestHeaders === 'function' ? st.getRequestHeaders() : {};
  const headers = Object.assign({}, rawHeaders);
  delete headers['Content-Type'];
  delete headers['content-type'];

  try {
    const formData = new FormData();
    formData.append('avatar', file, normalizedName);
    formData.append('file_type', ext);
    const res = await fetch('/api/characters/import', {
      method: 'POST',
      headers,
      body: formData,
    });
    return await validateCharacterImportResult(res);
  } catch (apiErr) {
    if (apiErr?._serverRejected) throw apiErr;
    if (hasTH('importRawCharacter')) {
      const res = await callTH('importRawCharacter', baseName, file);
      return await validateCharacterImportResult(res, apiErr.message || '导入失败');
    }
    throw apiErr;
  }
}

export function getCharWorldbookBindings(avatar) {
  if (!avatar || !hasTH('getCharWorldbookNames')) return { primary: '', additional: [] };
  try {
    const cw = callTH('getCharWorldbookNames', avatar);
    return {
      primary: cw?.primary ? String(cw.primary) : '',
      additional: Array.isArray(cw?.additional) ? Array.from(new Set(cw.additional.filter(Boolean).map(String))) : [],
    };
  } catch (e) {
    return { primary: '', additional: [] };
  }
}

export async function rebindCharWorldbooksSafe(avatar, { primary = null, additional = [] } = {}) {
  if (!avatar) throw new Error('缺少角色卡标识');
  const cleanPrimary = primary ? String(primary).trim() : null;
  const cleanAdd = Array.from(new Set(
    (Array.isArray(additional) ? additional : [])
      .map((n) => String(n || '').trim())
      .filter((n) => n && n !== cleanPrimary),
  ));
  const curAvatar = hasTH('getCurrentCharacterId') ? (callTH('getCurrentCharacterId') || '') : '';
  const isCurrent = avatar === 'current' || (!!curAvatar && avatar === curAvatar);

  if (isCurrent && hasTH('rebindCharWorldbooks')) {
    await callTH('rebindCharWorldbooks', 'current', { primary: cleanPrimary, additional: cleanAdd });
    return { primary: cleanPrimary || '', additional: cleanAdd, isCurrent: true, additionalWarning: '' };
  }

  if (hasTH('updateCharacterWith')) {
    await callTH('updateCharacterWith', avatar, (ch) => {
      ch.worldbook = cleanPrimary;
      return ch;
    });
    return {
      primary: cleanPrimary || '',
      additional: cleanAdd,
      isCurrent,
      additionalWarning: !isCurrent
        ? '已保存主世界书；非当前角色卡暂不支持通过酒馆助手直接更新附加世界书，请切换至该角色后再绑定'
        : '',
    };
  }

  await mergeCharAttributes({
    avatar,
    data: { extensions: { world: cleanPrimary || '' } },
  });
  return {
    primary: cleanPrimary || '',
    additional: cleanAdd,
    isCurrent,
    additionalWarning: !isCurrent
      ? '已保存主世界书；非当前角色卡暂不支持直接更新附加世界书，请切换至该角色后再绑定'
      : '',
  };
}

export async function loadCharacterExtensionOverview(avatar) {
  if (!hasTH('getCharacter')) return { regexes: [], scripts: [] };
  try {
    const ch = await callTH('getCharacter', avatar);
    const regexes = Array.isArray(ch?.extensions?.regex_scripts) ? ch.extensions.regex_scripts : [];
    const scripts = [];
    const walk = (trees, folder = '') => {
      if (!Array.isArray(trees)) return;
      trees.forEach((n) => {
        if (!n) return;
        if (n.type === 'folder') walk(n.scripts, folder ? `${folder} / ${n.name || '文件夹'}` : (n.name || '文件夹'));
        else scripts.push({ name: n.name || n.id || '脚本', enabled: !!n.enabled, folder });
      });
    };
    walk(ch?.extensions?.tavern_helper?.scripts);
    return { regexes, scripts };
  } catch (e) {
    logWarn('读取角色卡扩展信息失败', e);
    return { regexes: [], scripts: [] };
  }
}
