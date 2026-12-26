import { escapeHtml, formatKeysInput, hasTH, callTH, notify, logWarn } from './utils.js';
import { state } from './store.js';
import { getPresetRegexes } from './preset-manager.js';
import { isInActiveChat } from './worldbook-manager.js';
import { ICONS, uiCtx, confirmBySetting } from './ui-common.js';

function isInChatForRef() {
  try {
    return isInActiveChat() && hasTH('getLastMessageId') && hasTH('getChatMessages');
  } catch (e) {
    return false;
  }
}

export function getChatFloorRefItems(ai, roleFilter = 'all') {
  if (!isInChatForRef()) return [];
  ai.refCache = ai.refCache || { presets: {}, worldbooks: {}, personas: null, regexes: {}, chatFloors: null };
  if (!Array.isArray(ai.refCache.chatFloors)) {
    let list = [];
    try {
      const lastId = Number(callTH('getLastMessageId'));
      if (!Number.isNaN(lastId) && lastId >= 0) {
        const msgs = callTH('getChatMessages', `0-${lastId}`) || [];
        list = msgs
          .filter((m) => m && typeof m.message === 'string' && !Number.isNaN(Number(m.message_id)))
          .map((m) => {
            const floorId = Number(m.message_id);
            const role = m.role || 'assistant';
            const roleLabel = role === 'user' ? '用户' : (role === 'system' ? '系统' : 'AI');
            const speaker = String(m.name || roleLabel).trim();
            const preview = String(m.message || '').replace(/\s+/g, ' ').trim().slice(0, 48);
            const badge = `[#${floorId} ${roleLabel}]`;
            const name = `${speaker}${preview ? ` · ${preview}${m.message.length > 48 ? '…' : ''}` : ''}`;
            return {
              refKey: `chat::${floorId}`,
              kind: 'chatFloor',
              floorId,
              role,
              speaker,
              sourceName: `楼层 #${floorId}`,
              sourceLabel: '聊天楼层',
              badge,
              name,
              label: `${badge} ${name}`,
              enabled: true,
              message: m,
            };
          })
          .reverse();
      }
    } catch (e) {
      logWarn('读取参考聊天楼层失败', e);
      list = [];
    }
    ai.refCache.chatFloors = list;
  }
  const rf = roleFilter || 'all';
  if (rf === 'assistant') return ai.refCache.chatFloors.filter((x) => x.role === 'assistant');
  if (rf === 'user') return ai.refCache.chatFloors.filter((x) => x.role === 'user');
  return ai.refCache.chatFloors;
}

function extractPresetNameFromRefKey(rk) {
  const s = String(rk || '');
  if (!s.startsWith('preset::')) return '';
  const m = s.match(/^preset::([\s\S]+)::(?:prompts|prompts_unused|regex)::(?:id|idx)::/);
  return m ? m[1] : s.slice(8).split('::')[0];
}

function extractWbNameFromRefKey(rk) {
  const s = String(rk || '');
  if (!s.startsWith('wb::')) return '';
  const m = s.match(/^wb::([\s\S]+)::(?:uid|idx)::/);
  return m ? m[1] : s.slice(4).split('::')[0];
}

function extractRegexSourceFromRefKey(rk) {
  const s = String(rk || '');
  if (!s.startsWith('regex::')) return '';
  const m = s.match(/^regex::([\s\S]+)::(?:id|idx)::/);
  return m ? m[1] : '';
}

export function getRegexRefItems(ai, sourceKey) {
  const key = String(sourceKey || 'global');
  ai.refCache = ai.refCache || { presets: {}, worldbooks: {}, personas: null, regexes: {} };
  ai.refCache.regexes = ai.refCache.regexes || {};
  if (Array.isArray(ai.refCache.regexes[key])) return ai.refCache.regexes[key];
  let list = [];
  let sourceLabel = '全局正则';
  try {
    if (key === 'global') {
      list = hasTH('getTavernRegexes') ? (callTH('getTavernRegexes', { type: 'global' }) || []) : [];
      sourceLabel = '全局正则';
    } else if (key === 'character') {
      list = hasTH('getTavernRegexes') ? (callTH('getTavernRegexes', { type: 'character', name: 'current' }) || []) : [];
      sourceLabel = '当前角色卡正则';
    } else if (key.startsWith('preset:')) {
      const pName = key.slice(7);
      list = getPresetRegexes(pName);
      sourceLabel = `预设正则: ${pName === 'in_use' ? (state.presetName || 'in_use') : pName}`;
    }
  } catch (e) {
    logWarn(`读取参考正则「${key}」失败`, e);
    list = [];
  }
  const seen = new Set();
  const out = (Array.isArray(list) ? list : []).map((r, idx) => {
    if (!r) return null;
    const base = r.id ? `regex::${key}::id::${r.id}` : `regex::${key}::idx::${idx}`;
    const refKey = seen.has(base) ? `${base}::${idx}` : base;
    seen.add(refKey);
    const name = r.script_name || r.id || `正则 #${idx + 1}`;
    return {
      refKey,
      kind: 'regex',
      sourceName: sourceLabel,
      sourceLabel,
      index: idx,
      badge: `[正则 #${idx + 1}]`,
      name,
      label: `[#${idx + 1}] ${name}`,
      enabled: !!r.enabled,
      regex: r,
    };
  }).filter(Boolean);
  ai.refCache.regexes[key] = out;
  return out;
}

export function buildPresetRefItemsList(presetName, presetData) {
  const out = [];
  const seen = new Set();
  const displayPreset = presetName === 'in_use'
    ? `当前实时预设 (${state.presetName || 'in_use'})`
    : presetName;
  ['prompts', 'prompts_unused'].forEach((listName) => {
    const list = Array.isArray(presetData?.[listName]) ? presetData[listName] : [];
    list.forEach((p, idx) => {
      if (!p) return;
      const base = p.id ? `preset::${presetName}::${listName}::id::${p.id}` : `preset::${presetName}::${listName}::idx::${idx}`;
      const refKey = seen.has(base) ? `${base}::${idx}` : base;
      seen.add(refKey);
      const badge = listName === 'prompts_unused' ? `[未添加 #${idx + 1}]` : `[主列表 #${idx + 1}]`;
      const name = p.name || p.id || `条目 #${idx + 1}`;
      out.push({
        refKey,
        kind: 'preset',
        sourceName: presetName,
        sourceLabel: `预设: ${displayPreset}`,
        listName,
        index: idx,
        badge,
        name,
        label: `${badge} ${name}`,
        enabled: !!p.enabled,
        prompt: p,
      });
    });
  });
  return out;
}

export function buildWorldbookRefItemsList(bookName, entries) {
  const out = [];
  const seen = new Set();
  (Array.isArray(entries) ? entries : []).forEach((e, idx) => {
    if (!e) return;
    const base = (e.uid !== undefined && e.uid !== null)
      ? `wb::${bookName}::uid::${e.uid}`
      : `wb::${bookName}::idx::${idx}`;
    const refKey = seen.has(base) ? `${base}::${idx}` : base;
    seen.add(refKey);
    const badge = `[#${idx + 1}]`;
    const name = e.name || `条目 #${e.uid}`;
    out.push({
      refKey,
      kind: 'worldbook',
      sourceName: bookName,
      sourceLabel: `世界书: ${bookName}`,
      index: idx,
      badge,
      name,
      label: `${badge} ${name}`,
      enabled: !!e.enabled,
      entry: e,
    });
  });
  return out;
}

export function getAllSavedPresetNames() {
  const list = hasTH('getPresetNames') ? (callTH('getPresetNames') || []).filter((n) => n && n !== 'in_use') : [];
  if (state.presetName && state.presetName !== 'in_use' && !list.includes(state.presetName)) {
    list.unshift(state.presetName);
  }
  return list;
}

export function getAllWorldbookNames() {
  return hasTH('getWorldbookNames') ? (callTH('getWorldbookNames') || []) : [];
}

export function getPersonaRefItems(ai) {
  if (!hasTH('getPersonaIds') || !hasTH('getPersona')) return [];
  ai.refCache = ai.refCache || { presets: {}, worldbooks: {}, personas: null };
  if (Array.isArray(ai.refCache.personas)) return ai.refCache.personas;
  const ids = callTH('getPersonaIds') || [];
  const curId = hasTH('getCurrentPersonaId') ? callTH('getCurrentPersonaId') : null;
  const out = [];
  ids.forEach((avatarId) => {
    try {
      const p = callTH('getPersona', avatarId);
      if (!p) return;
      const isCurrent = curId === p.avatar_id;
      const name = p.name || p.avatar_id;
      const badge = isCurrent ? '[使用中]' : '[人设]';
      out.push({
        refKey: `persona::${p.avatar_id}`,
        kind: 'persona',
        sourceName: name,
        sourceLabel: 'User人设',
        badge,
        name,
        label: `${badge} ${name}${p.title ? ` · ${p.title}` : ''}`,
        enabled: true,
        isCurrent,
        persona: p,
      });
    } catch (e) {
      logWarn(`读取参考人设「${avatarId}」失败`, e);
    }
  });
  out.sort((a, b) => (b.isCurrent ? 1 : 0) - (a.isCurrent ? 1 : 0));
  ai.refCache.personas = out;
  return out;
}

export function getPresetRefItems(ai, presetName) {
  if (!presetName) return [];
  if (state.modal?.type === 'presetDetail' && state.modal.presetName === presetName) {
    return buildPresetRefItemsList(presetName, state.modal.data);
  }
  ai.refCache = ai.refCache || { presets: {}, worldbooks: {} };
  if (Array.isArray(ai.refCache.presets[presetName])) return ai.refCache.presets[presetName];
  if (!hasTH('getPreset')) return [];
  try {
    const pData = callTH('getPreset', presetName);
    const list = buildPresetRefItemsList(presetName, pData || {});
    ai.refCache.presets[presetName] = list;
    return list;
  } catch (e) {
    logWarn(`读取参考预设「${presetName}」失败`, e);
    return [];
  }
}

export function getWorldbookRefItemsSync(ai, bookName) {
  if (!bookName) return { items: [], loading: false };
  if (state.modal?.type === 'worldbookDetail' && state.modal.bookName === bookName) {
    return { items: buildWorldbookRefItemsList(bookName, state.modal.entries), loading: false };
  }
  ai.refCache = ai.refCache || { presets: {}, worldbooks: {} };
  if (Array.isArray(ai.refCache.worldbooks[bookName])) {
    return { items: ai.refCache.worldbooks[bookName], loading: false };
  }
  ai.refLoadingBooks = ai.refLoadingBooks || {};
  if (!ai.refLoadingBooks[bookName] && hasTH('getWorldbook')) {
    ai.refLoadingBooks[bookName] = true;
    callTH('getWorldbook', bookName).then((entries) => {
      ai.refCache.worldbooks[bookName] = buildWorldbookRefItemsList(bookName, entries || []);
      delete ai.refLoadingBooks[bookName];
      hydrateSelectedRefData(ai);
      if (state.previewCtx === ai) uiCtx.renderPreviewModal();
    }).catch((err) => {
      delete ai.refLoadingBooks[bookName];
      logWarn(`加载参考世界书「${bookName}」失败`, err);
      if (state.previewCtx === ai) uiCtx.renderPreviewModal();
    });
  }
  return { items: [], loading: !!ai.refLoadingBooks[bookName] };
}

export function hydrateSelectedRefData(ai) {
  if (!ai) return;
  ai.refSelectedData = ai.refSelectedData instanceof Map ? ai.refSelectedData : new Map();
  ai.refSelectedKeys.forEach((rk) => {
    if (ai.refSelectedData.has(rk)) return;
    if (rk.startsWith('preset::')) {
      const sName = extractPresetNameFromRefKey(rk);
      const hit = getPresetRefItems(ai, sName).find((x) => x.refKey === rk);
      if (hit) ai.refSelectedData.set(rk, hit);
    } else if (rk.startsWith('wb::')) {
      const bName = extractWbNameFromRefKey(rk);
      const { items } = getWorldbookRefItemsSync(ai, bName);
      const hit = items.find((x) => x.refKey === rk);
      if (hit) ai.refSelectedData.set(rk, hit);
    } else if (rk.startsWith('persona::')) {
      const hit = getPersonaRefItems(ai).find((x) => x.refKey === rk);
      if (hit) ai.refSelectedData.set(rk, hit);
    } else if (rk.startsWith('regex::')) {
      const sKey = extractRegexSourceFromRefKey(rk);
      const hit = getRegexRefItems(ai, sKey).find((x) => x.refKey === rk);
      if (hit) ai.refSelectedData.set(rk, hit);
    } else if (rk.startsWith('chat::')) {
      const hit = getChatFloorRefItems(ai, 'all').find((x) => x.refKey === rk);
      if (hit) ai.refSelectedData.set(rk, hit);
    }
  });
}

export async function resolveAllSelectedReferenceItems(ai) {
  hydrateSelectedRefData(ai);
  const missingBooks = new Set();
  ai.refSelectedKeys.forEach((rk) => {
    if (!ai.refSelectedData.has(rk) && rk.startsWith('wb::')) {
      const bName = extractWbNameFromRefKey(rk);
      if (bName) missingBooks.add(bName);
    }
  });
  if (missingBooks.size > 0 && hasTH('getWorldbook')) {
    ai.refCache = ai.refCache || { presets: {}, worldbooks: {} };
    await Promise.all(Array.from(missingBooks).map(async (bName) => {
      try {
        const entries = await callTH('getWorldbook', bName);
        ai.refCache.worldbooks[bName] = buildWorldbookRefItemsList(bName, entries || []);
      } catch (e) {
        logWarn(`加载参考世界书「${bName}」失败`, e);
      }
    }));
    hydrateSelectedRefData(ai);
  }
  const out = [];
  ai.refSelectedKeys.forEach((rk) => {
    const it = ai.refSelectedData.get(rk);
    if (it) out.push(it);
  });
  return out;
}

export function ensureAiRefDefaults(ai) {
  if (!(ai.refSelectedKeys instanceof Set)) ai.refSelectedKeys = new Set();
  if (!(ai.refSelectedData instanceof Map)) ai.refSelectedData = new Map();
  if (!ai.refCache) ai.refCache = { presets: {}, worldbooks: {}, personas: null, regexes: {}, chatFloors: null };
  if (!ai.refLoadingBooks) ai.refLoadingBooks = {};
  if (!['preset', 'worldbook', 'persona', 'regex', 'chat'].includes(ai.refSourceType)) {
    ai.refSourceType = (ai.type === 'wbAiEdit' || ai.type === 'personaAiEdit') ? 'worldbook' : (ai.type === 'regexAiEdit' ? 'regex' : 'preset');
  }
  if (ai.refSourceType === 'chat' && !isInChatForRef()) {
    ai.refSourceType = (ai.type === 'wbAiEdit' || ai.type === 'personaAiEdit') ? 'worldbook' : (ai.type === 'regexAiEdit' ? 'regex' : 'preset');
  }
  if (typeof ai.refOnlySelected !== 'boolean') ai.refOnlySelected = false;
  if (typeof ai.refExpanded !== 'boolean') ai.refExpanded = false;
  if (typeof ai.refSearch !== 'string') ai.refSearch = '';
  if (typeof ai.refExternalText !== 'string') ai.refExternalText = '';
}

export function renderReferencePickerHtml(ai) {
  const refOpen = !!ai.refExpanded;
  const inChat = isInChatForRef();
  const rq = (ai.refSearch || '').trim().toLowerCase();
  let srcType = ['worldbook', 'persona', 'regex', 'chat'].includes(ai.refSourceType)
    ? ai.refSourceType
    : 'preset';
  if (srcType === 'chat' && !inChat) srcType = 'preset';
  const presetNames = getAllSavedPresetNames();
  const bookNames = getAllWorldbookNames();
  const editingPreset = state.modal?.type === 'presetDetail' ? state.modal.presetName : '';
  const editingBook = state.modal?.type === 'worldbookDetail' ? state.modal.bookName : '';

  let sourceOptionsHtml = '';
  let sourceItems = [];
  let isLoadingSource = false;

  if (srcType === 'preset') {
    const validPresetNames = editingPreset === 'in_use' ? ['in_use', ...presetNames] : presetNames;
    if (!ai.refSourceName || !validPresetNames.includes(ai.refSourceName)) {
      ai.refSourceName = editingPreset || (state.presetName && validPresetNames.includes(state.presetName) ? state.presetName : (validPresetNames[0] || 'in_use'));
    }
    ai.refLastPreset = ai.refSourceName;
    if (refOpen) sourceItems = getPresetRefItems(ai, ai.refSourceName);
    sourceOptionsHtml = validPresetNames.map((pn) => {
      const isEditing = editingPreset === pn;
      const baseLabel = pn === 'in_use' ? `当前实时预设 (${state.presetName || 'in_use'})` : pn;
      const label = isEditing ? `${baseLabel} [当前编辑]` : baseLabel;
      return `<option value='${escapeHtml(pn)}' ${pn === ai.refSourceName ? 'selected' : ''}>${escapeHtml(label)}</option>`;
    }).join('');
  } else if (srcType === 'worldbook') {
    if (!ai.refSourceName || !bookNames.includes(ai.refSourceName)) {
      ai.refSourceName = (editingBook && bookNames.includes(editingBook)) ? editingBook : (bookNames[0] || '');
    }
    ai.refLastWorldbook = ai.refSourceName;
    if (refOpen && ai.refSourceName) {
      const wbRes = getWorldbookRefItemsSync(ai, ai.refSourceName);
      sourceItems = wbRes.items;
      isLoadingSource = wbRes.loading;
    }
    sourceOptionsHtml = bookNames.length > 0
      ? bookNames.map((bn) => {
          const label = editingBook === bn ? `${bn} [当前编辑]` : bn;
          return `<option value='${escapeHtml(bn)}' ${bn === ai.refSourceName ? 'selected' : ''}>${escapeHtml(label)}</option>`;
        }).join('')
      : "<option value=''>（暂无可用世界书）</option>";
  } else if (srcType === 'regex') {
    const validRegexSources = [
      { v: 'global', t: '全局正则' },
      ...(hasTH('getCurrentCharacterId') && callTH('getCurrentCharacterId') ? [{ v: 'character', t: '当前角色卡正则' }] : []),
      { v: 'preset:in_use', t: `实时预设 (${state.presetName || 'in_use'})` },
      ...presetNames.map((pn) => ({ v: `preset:${pn}`, t: `预设: ${pn}` })),
    ];
    if (!ai.refSourceName || !validRegexSources.some((o) => o.v === ai.refSourceName)) {
      ai.refSourceName = ai.refLastRegex || 'global';
    }
    ai.refLastRegex = ai.refSourceName;
    if (refOpen) sourceItems = getRegexRefItems(ai, ai.refSourceName);
    sourceOptionsHtml = validRegexSources.map((o) => (
      `<option value='${escapeHtml(o.v)}' ${o.v === ai.refSourceName ? 'selected' : ''}>${escapeHtml(o.t)}</option>`
    )).join('');
  } else if (srcType === 'chat') {
    const validChatFilters = [
      { v: 'all', t: '全部楼层（最新在前）' },
      { v: 'assistant', t: '仅 AI 回复楼层' },
      { v: 'user', t: '仅用户消息楼层' },
    ];
    if (!ai.refSourceName || !validChatFilters.some((o) => o.v === ai.refSourceName)) {
      ai.refSourceName = ai.refLastChatFilter || 'all';
    }
    ai.refLastChatFilter = ai.refSourceName;
    if (refOpen) sourceItems = getChatFloorRefItems(ai, ai.refSourceName);
    sourceOptionsHtml = validChatFilters.map((o) => (
      `<option value='${escapeHtml(o.v)}' ${o.v === ai.refSourceName ? 'selected' : ''}>${escapeHtml(o.t)}</option>`
    )).join('');
  } else {
    if (refOpen) sourceItems = getPersonaRefItems(ai);
    sourceOptionsHtml = "<option value='__persona_all__'>全部 User 人设列表</option>";
  }

  let listContentHtml = '';
  if (refOpen) {
    let displayList = [];
    if (ai.refOnlySelected) {
      hydrateSelectedRefData(ai);
      ai.refSelectedKeys.forEach((rk) => {
        const it = ai.refSelectedData.get(rk);
        if (it) displayList.push(it);
      });
    } else {
      displayList = sourceItems;
    }
    const visible = displayList.filter((it) => {
      if (!rq) return true;
      return `${it.sourceLabel} ${it.label}`.toLowerCase().includes(rq);
    });

    if (!ai.refOnlySelected && isLoadingSource) {
      listContentHtml = "<div class='td-group-empty'>正在加载世界书条目...</div>";
    } else if (visible.length === 0) {
      listContentHtml = ai.refOnlySelected
        ? "<div class='td-group-empty'>暂无已选参考条目</div>"
        : "<div class='td-group-empty'>无匹配参考条目</div>";
    } else {
      listContentHtml = visible.map((it) => {
        const checked = ai.refSelectedKeys.has(it.refKey);
        const text = ai.refOnlySelected ? `[${it.sourceLabel}] ${it.label}` : it.label;
        return `
          <div class='td-picker-row ${checked ? 'checked' : ''}' style='min-height:34px;padding:5px 8px;'>
            <div class='td-picker-left'>
              <input type='checkbox' class='td-checkbox' data-action='ai-toggle-ref' data-key='${escapeHtml(it.refKey)}' ${checked ? 'checked' : ''} />
              <span class='td-item-name' style='font-size:12.5px;' title='${escapeHtml(text)}'>${escapeHtml(text)}</span>
            </div>
            <button type='button' class='td-icon-btn' data-action='ai-preview-ref-item' data-key='${escapeHtml(it.refKey)}' title='预览条目内容'>${ICONS.eye}</button>
          </div>`;
      }).join('');
    }
  }

  const extLen = (ai.refExternalText || '').trim().length;
  const sumText = `参考条目（已选 ${ai.refSelectedKeys.size} 项${extLen > 0 ? ` · 含粘贴 ${extLen} 字` : ''}）`;
  return `
    <div class='td-ai-ref-box'>
      <div class='td-ai-ref-head'>
        <span class='td-ai-compact-summary' data-role='ai-ref-summary'>${sumText}</span>
        <div style='display:flex;align-items:center;gap:5px;flex-shrink:0;'>
          <button type='button' class='td-chip sm' data-action='ai-ref-clear' ${ai.refSelectedKeys.size === 0 && extLen === 0 ? 'disabled' : ''} title='清除已选参考条目与粘贴内容'>清除</button>
          <button type='button' class='td-chip sm ${refOpen ? 'active' : ''}' data-action='ai-toggle-ref-box'>${refOpen ? '收起参考' : '展开参考'}</button>
        </div>
      </div>
      ${refOpen ? `
        <div class='td-ai-ref-body'>
          <div class='td-ai-ref-source-row'>
            <div class='td-pv-seg'>
              <button type='button' class='td-pv-seg-btn ${srcType === 'preset' ? 'active' : ''}' data-action='ai-ref-set-type' data-type='preset'>预设</button>
              <button type='button' class='td-pv-seg-btn ${srcType === 'worldbook' ? 'active' : ''}' data-action='ai-ref-set-type' data-type='worldbook'>世界书</button>
              <button type='button' class='td-pv-seg-btn ${srcType === 'persona' ? 'active' : ''}' data-action='ai-ref-set-type' data-type='persona'>人设</button>
              <button type='button' class='td-pv-seg-btn ${srcType === 'regex' ? 'active' : ''}' data-action='ai-ref-set-type' data-type='regex'>正则</button>
              ${inChat ? `<button type='button' class='td-pv-seg-btn ${srcType === 'chat' ? 'active' : ''}' data-action='ai-ref-set-type' data-type='chat'>楼层</button>` : ''}
            </div>
            <select class='td-select' id='td-ai-ref-source-name' style='height:30px;font-size:12px;' ${srcType === 'persona' ? 'disabled' : ''}>${sourceOptionsHtml}</select>
          </div>
          <div style='display:flex;gap:5px;align-items:center;flex-wrap:wrap;'>
            <input class='td-input' id='td-ai-ref-search' type='text' placeholder='筛选参考条目...' value='${escapeHtml(ai.refSearch || '')}' style='flex:1;min-width:95px;height:28px;font-size:12px;' />
            <button type='button' class='td-chip sm ${ai.refOnlySelected ? 'active' : ''}' data-action='ai-ref-toggle-selected-view' data-role='ai-ref-selected-chip'>已选 (${ai.refSelectedKeys.size})</button>
            <button type='button' class='td-chip sm' data-action='ai-ref-select-all' ${ai.refOnlySelected ? 'disabled' : ''}>全选</button>
            <button type='button' class='td-chip sm' data-action='ai-ref-select-enabled' ${ai.refOnlySelected ? 'disabled' : ''}>全选启用</button>
          </div>
          <div class='td-picker-list td-scroll' style='max-height:150px;min-height:76px;border:1px solid var(--td-border);border-radius:9px;padding:5px;'>
            ${listContentHtml}
          </div>
          <div class='td-field' style='gap:4px;margin-top:2px;'>
            <div class='td-ai-sec-row'>
              <label class='td-label' style='margin:0;font-size:11.5px;'>外部参考信息（可粘贴规则/示例/HTML 等）</label>
              <div style='display:flex;gap:4px;'>
                <button type='button' class='td-chip sm' data-action='ai-ref-paste-external'>粘贴</button>
                <button type='button' class='td-chip sm' data-action='ai-ref-clear-external' ${extLen === 0 ? 'disabled' : ''}>清空</button>
              </div>
            </div>
            <textarea class='td-textarea td-scroll' id='td-ai-ref-external-text' style='min-height:68px;height:76px;font-size:12px;padding:6px 8px;font-family:inherit;' placeholder='粘贴外部参考内容，发送时将一并提供给 AI...'>${escapeHtml(ai.refExternalText || '')}</textarea>
          </div>
        </div>` : ''}
    </div>`;
}

export function handleAiRefClick(e, actionEl, action, { previewLayerEl, syncDraftInputs, persistDraft }) {
  const ai = state.previewCtx;
  if (!ai || (ai.type !== 'pmAiEdit' && ai.type !== 'wbAiEdit' && ai.type !== 'personaAiEdit' && ai.type !== 'regexAiEdit')) return false;

  if (action === 'ai-preview-ref-item') {
    e.stopPropagation();
    const rk = actionEl.getAttribute('data-key') || '';
    ensureAiRefDefaults(ai);
    hydrateSelectedRefData(ai);
    let it = ai.refSelectedData.get(rk);
    if (!it) {
      if (rk.startsWith('preset::')) {
        it = getPresetRefItems(ai, extractPresetNameFromRefKey(rk)).find((x) => x.refKey === rk);
      } else if (rk.startsWith('wb::')) {
        it = getWorldbookRefItemsSync(ai, extractWbNameFromRefKey(rk)).items.find((x) => x.refKey === rk);
      } else if (rk.startsWith('persona::')) {
        it = getPersonaRefItems(ai).find((x) => x.refKey === rk);
      } else if (rk.startsWith('regex::')) {
        it = getRegexRefItems(ai, extractRegexSourceFromRefKey(rk)).find((x) => x.refKey === rk);
      } else if (rk.startsWith('chat::')) {
        it = getChatFloorRefItems(ai, 'all').find((x) => x.refKey === rk);
      }
    }
    if (!it) return true;
    if (it.kind === 'preset' && it.prompt) {
      const p = it.prompt;
      const posLabel = p.position?.type === 'in_chat' ? `@D${p.position.depth ?? 0}` : '相对位置';
      state.selectPopup = {
        type: 'aiItemPreview',
        title: p.name || p.id,
        metas: [it.sourceLabel, it.badge, `状态: ${p.enabled ? '开启' : '关闭'}`, `身份: ${p.role || 'system'}`, posLabel],
        content: typeof p.content === 'string' ? p.content : '（此条目为内置占位符，无正文内容）',
      };
      uiCtx.renderSelectPopup();
    } else if (it.kind === 'regex' && it.regex) {
      const r = it.regex;
      state.selectPopup = {
        type: 'aiItemPreview',
        title: r.script_name || r.id,
        metas: [it.sourceLabel, it.badge, `状态: ${r.enabled ? '开启' : '关闭'}`, r.run_on_edit ? '编辑时运行' : ''],
        content: `查找正则 (Find Regex):\n${r.find_regex || ''}\n\n替换为 (Replace String):\n${r.replace_string || ''}`,
      };
      uiCtx.renderSelectPopup();
    } else if (it.kind === 'worldbook' && it.entry) {
      const entry = it.entry;
      const keysStr = formatKeysInput(entry.strategy?.keys);
      state.selectPopup = {
        type: 'aiItemPreview',
        title: entry.name || `条目 #${entry.uid}`,
        metas: [it.sourceLabel, it.badge, `状态: ${entry.enabled ? '开启' : '关闭'}`, keysStr ? `关键词: ${keysStr}` : '无关键词'],
        content: entry.content || '',
      };
      uiCtx.renderSelectPopup();
    } else if (it.kind === 'persona' && it.persona) {
      const per = it.persona;
      state.selectPopup = {
        type: 'aiItemPreview',
        title: per.name || per.avatar_id,
        metas: [
          'User 人设',
          it.isCurrent ? '当前使用中' : '',
          per.title ? `头衔: ${per.title}` : '',
          per.lorebook ? `世界书: ${per.lorebook}` : '',
        ],
        content: per.description || '（暂无人设描述内容）',
      };
      uiCtx.renderSelectPopup();
    } else if (it.kind === 'chatFloor' && it.message) {
      const msg = it.message;
      const roleLabel = it.role === 'user' ? '用户' : (it.role === 'system' ? '系统' : 'AI');
      state.selectPopup = {
        type: 'aiItemPreview',
        title: `楼层 #${it.floorId} · ${it.speaker || roleLabel}`,
        metas: ['聊天楼层', roleLabel, `长度: ${String(msg.message || '').length} 字`],
        content: msg.message || '（空消息）',
      };
      uiCtx.renderSelectPopup();
    }
    return true;
  }

  if (action === 'ai-toggle-ref-box') {
    syncDraftInputs(previewLayerEl);
    ai.refExpanded = !ai.refExpanded;
    uiCtx.renderPreviewModal();
    return true;
  }
  if (action === 'ai-ref-set-type') {
    ensureAiRefDefaults(ai);
    syncDraftInputs(previewLayerEl);
    const rawType = actionEl.getAttribute('data-type');
    const nextType = ['worldbook', 'persona', 'regex', 'chat'].includes(rawType) ? rawType : 'preset';
    if (nextType === 'chat' && !isInChatForRef()) {
      notify('warning', '请先进入角色卡聊天后再选择楼层作为参考');
      return true;
    }
    if (ai.refSourceType !== nextType) {
      ai.refSourceType = nextType;
      ai.refOnlySelected = false;
      ai.refSourceName = nextType === 'worldbook'
        ? (ai.refLastWorldbook || '')
        : (nextType === 'preset'
          ? (ai.refLastPreset || '')
          : (nextType === 'regex'
            ? (ai.refLastRegex || 'global')
            : (nextType === 'chat' ? (ai.refLastChatFilter || 'all') : '__persona_all__')));
      uiCtx.renderPreviewModal();
    }
    return true;
  }
  if (action === 'ai-ref-toggle-selected-view') {
    ensureAiRefDefaults(ai);
    syncDraftInputs(previewLayerEl);
    ai.refOnlySelected = !ai.refOnlySelected;
    uiCtx.renderPreviewModal();
    return true;
  }
  if (action === 'ai-toggle-ref') {
    ensureAiRefDefaults(ai);
    const k = actionEl.getAttribute('data-key');
    if (ai.refSelectedKeys.has(k)) {
      ai.refSelectedKeys.delete(k);
      ai.refSelectedData.delete(k);
    } else {
      ai.refSelectedKeys.add(k);
      if (k.startsWith('preset::')) {
        const hit = getPresetRefItems(ai, extractPresetNameFromRefKey(k)).find((x) => x.refKey === k);
        if (hit) ai.refSelectedData.set(k, hit);
      } else if (k.startsWith('wb::')) {
        const hit = getWorldbookRefItemsSync(ai, extractWbNameFromRefKey(k)).items.find((x) => x.refKey === k);
        if (hit) ai.refSelectedData.set(k, hit);
      } else if (k.startsWith('persona::')) {
        const hit = getPersonaRefItems(ai).find((x) => x.refKey === k);
        if (hit) ai.refSelectedData.set(k, hit);
      } else if (k.startsWith('regex::')) {
        const hit = getRegexRefItems(ai, extractRegexSourceFromRefKey(k)).find((x) => x.refKey === k);
        if (hit) ai.refSelectedData.set(k, hit);
      } else if (k.startsWith('chat::')) {
        const hit = getChatFloorRefItems(ai, 'all').find((x) => x.refKey === k);
        if (hit) ai.refSelectedData.set(k, hit);
      }
    }
    persistDraft(ai);
    if (ai.refOnlySelected) {
      uiCtx.renderPreviewModal();
      return true;
    }
    const extLen = (ai.refExternalText || '').trim().length;
    const sumEl = previewLayerEl?.querySelector("[data-role='ai-ref-summary']");
    if (sumEl) sumEl.textContent = `参考条目（已选 ${ai.refSelectedKeys.size} 项${extLen > 0 ? ` · 含粘贴 ${extLen} 字` : ''}）`;
    const selChip = previewLayerEl?.querySelector("[data-role='ai-ref-selected-chip']");
    if (selChip) selChip.textContent = `已选 (${ai.refSelectedKeys.size})`;
    const clrBtn = previewLayerEl?.querySelector("[data-action='ai-ref-clear']");
    if (clrBtn) clrBtn.disabled = ai.refSelectedKeys.size === 0 && extLen === 0;
    actionEl.closest('.td-picker-row')?.classList.toggle('checked', ai.refSelectedKeys.has(k));
    return true;
  }
  if (action === 'ai-ref-select-all') {
    ensureAiRefDefaults(ai);
    syncDraftInputs(previewLayerEl);
    const items = ai.refSourceType === 'worldbook'
      ? getWorldbookRefItemsSync(ai, ai.refSourceName).items
      : (ai.refSourceType === 'persona'
        ? getPersonaRefItems(ai)
        : (ai.refSourceType === 'regex'
          ? getRegexRefItems(ai, ai.refSourceName)
          : (ai.refSourceType === 'chat' ? getChatFloorRefItems(ai, ai.refSourceName) : getPresetRefItems(ai, ai.refSourceName))));
    const rq = (ai.refSearch || '').trim().toLowerCase();
    items.forEach((it) => {
      if (!rq || `${it.sourceLabel} ${it.label}`.toLowerCase().includes(rq)) {
        ai.refSelectedKeys.add(it.refKey);
        ai.refSelectedData.set(it.refKey, it);
      }
    });
    persistDraft(ai);
    uiCtx.renderPreviewModal();
    return true;
  }
  if (action === 'ai-ref-select-enabled') {
    ensureAiRefDefaults(ai);
    const items = ai.refSourceType === 'worldbook'
      ? getWorldbookRefItemsSync(ai, ai.refSourceName).items
      : (ai.refSourceType === 'persona'
        ? getPersonaRefItems(ai)
        : (ai.refSourceType === 'regex'
          ? getRegexRefItems(ai, ai.refSourceName)
          : (ai.refSourceType === 'chat' ? getChatFloorRefItems(ai, ai.refSourceName) : getPresetRefItems(ai, ai.refSourceName))));
    items.forEach((it) => {
      if (it.enabled) {
        ai.refSelectedKeys.add(it.refKey);
        ai.refSelectedData.set(it.refKey, it);
      }
    });
    persistDraft(ai);
    uiCtx.renderPreviewModal();
    return true;
  }
  if (action === 'ai-ref-paste-external') {
    ensureAiRefDefaults(ai);
    syncDraftInputs(previewLayerEl);
    const focusExternalInput = (tipText) => {
      const ta = previewLayerEl?.querySelector('#td-ai-ref-external-text');
      if (ta) {
        ta.focus();
        try { ta.scrollIntoView({ behavior: 'smooth', block: 'center' }); } catch (e) {}
      }
      notify('info', tipText, { skipLog: true });
    };
    if (!navigator.clipboard || typeof navigator.clipboard.readText !== 'function') {
      focusExternalInput('当前环境不支持自动读取剪贴板，已聚焦文本框，请手动粘贴');
      return true;
    }
    navigator.clipboard.readText().then((txt) => {
      const clean = String(txt || '');
      if (!clean) { notify('info', '剪贴板为空', { skipLog: true }); return; }
      ai.refExternalText = ai.refExternalText ? `${ai.refExternalText}\n${clean}` : clean;
      persistDraft(ai);
      uiCtx.renderPreviewModal();
      notify('success', '已粘贴到外部参考信息');
    }).catch(() => {
      focusExternalInput('当前环境限制自动读取剪贴板，已聚焦文本框，请长按或 Ctrl+V 粘贴');
    });
    return true;
  }
  if (action === 'ai-ref-clear-external') {
    ensureAiRefDefaults(ai);
    ai.refExternalText = '';
    persistDraft(ai);
    uiCtx.renderPreviewModal();
    return true;
  }
  if (action === 'ai-ref-clear') {
    confirmBySetting('clearAiInputs', {
      title: '清空参考信息确认',
      message: '确定要清除所有已选参考条目和外部粘贴内容吗？',
      confirmText: '确认清除',
      confirmClass: 'warn',
      onConfirm: () => {
        ensureAiRefDefaults(ai);
        ai.refSelectedKeys.clear();
        ai.refSelectedData.clear();
        ai.refExternalText = '';
        persistDraft(ai);
        uiCtx.renderPreviewModal();
      },
    });
    return true;
  }
  return false;
}

export function handleAiRefChange(target, { syncDraftInputs }) {
  if (target?.id !== 'td-ai-ref-source-name') return false;
  const ai = state.previewCtx;
  if (!ai || (ai.type !== 'pmAiEdit' && ai.type !== 'wbAiEdit' && ai.type !== 'personaAiEdit' && ai.type !== 'regexAiEdit')) return false;
  ensureAiRefDefaults(ai);
  syncDraftInputs(uiCtx.getPreviewLayer());
  ai.refSourceName = target.value;
  ai.refOnlySelected = false;
  if (ai.refSourceType === 'worldbook') ai.refLastWorldbook = target.value;
  else if (ai.refSourceType === 'regex') ai.refLastRegex = target.value;
  else if (ai.refSourceType === 'chat') ai.refLastChatFilter = target.value;
  else ai.refLastPreset = target.value;
  uiCtx.renderPreviewModal();
  return true;
}
