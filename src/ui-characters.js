import {
  escapeHtml, cloneWorldbookEntry, getST, hasTH, callTH, notify,
  copyToClipboard, logWarn, logError,
} from './utils.js';
import { state, saveStore, serializeRegExpDeep } from './store.js';
import { refreshAllCatalogs } from './catalog.js';
import { isInActiveChat, bindChatWorldbookSafe } from './worldbook-manager.js';
import { captureHistoryChatSnapshotData } from './snapshot.js';
import {
  collectCharacters, getAllTagsSummary, addNativeTag, getAvatarFullUrl, parseTagsStr,
  estimateTokens, mergeCharAttributes, setCharacterFav, saveCharacterTags,
  syncCharacterMetaLocal, syncNativeWorldInfoUi,
  getCharWorldbookBindings, rebindCharWorldbooksSafe,
  loadCharacterChatMessages, deleteCharacterChat, refreshHostCharacters, openCharByAvatar,
  exportSingleCharacter, exportCharactersBundle, batchToggleFav, batchUpdateTags,
  renameTagAcrossAll, deleteTagAcrossAll, batchBindWorldbook, importCharacterFile,
  loadCharacterExtensionOverview,
} from './character-manager.js';
import {
  ICONS, uiCtx, confirmBySetting, openPrompt, withBtnLoading,
  renderTagCheckboxesHtml, renderTagManagerPopupHtml,
} from './ui-common.js';
import { renderQuickInsertHtml } from './ui-snippets.js';
import { renderSearchableTextareaHtml, bindEditorSearchEvents } from './ui-editor-search.js';
import { openFavoritesWithFilter } from './ui-favorites.js';
import { openNotesWithFilter } from './ui-notes.js';

let charSearchTimer = null;
let fmHistTimer = null;
let fmBrTimer = null;
let charChatSearchTimer = null;

function scheduleCharRender() {
  if (charSearchTimer) clearTimeout(charSearchTimer);
  charSearchTimer = setTimeout(() => {
    charSearchTimer = null;
    uiCtx.renderModal();
  }, 120);
}

function scheduleFmBrRender(focusId) {
  if (fmBrTimer) clearTimeout(fmBrTimer);
  fmBrTimer = setTimeout(() => {
    fmBrTimer = null;
    if (state.selectPopup?.type !== 'charFmBatchReplace') return;
    const prevEl = focusId ? uiCtx.getSelectLayer()?.querySelector(`#${focusId}`) : null;
    const selStart = prevEl && typeof prevEl.selectionStart === 'number' ? prevEl.selectionStart : null;
    const selEnd = prevEl && typeof prevEl.selectionEnd === 'number' ? prevEl.selectionEnd : null;
    uiCtx.renderSelectPopup();
    if (focusId) {
      const inp = uiCtx.getSelectLayer()?.querySelector(`#${focusId}`);
      if (inp) {
        inp.focus();
        if (selStart !== null && typeof inp.setSelectionRange === 'function') {
          try { inp.setSelectionRange(selStart, selEnd ?? selStart); } catch (err) {}
        }
      }
    }
  }, 120);
}

function ensureFmHistories(pc) {
  const msgs = Array.isArray(pc?.draft?.firstMessages) ? pc.draft.firstMessages : [];
  if (!Array.isArray(pc.fmHistories)) {
    pc.fmHistories = msgs.map((txt) => ({ stack: [String(txt || '')], index: 0 }));
    return pc.fmHistories;
  }
  while (pc.fmHistories.length < msgs.length) {
    const val = String(msgs[pc.fmHistories.length] || '');
    pc.fmHistories.push({ stack: [val], index: 0 });
  }
  if (pc.fmHistories.length > msgs.length) {
    pc.fmHistories.length = msgs.length;
  }
  return pc.fmHistories;
}

function getFmHist(pc, idx) {
  const arr = ensureFmHistories(pc);
  if (!arr[idx]) {
    const val = String(pc?.draft?.firstMessages?.[idx] || '');
    arr[idx] = { stack: [val], index: 0 };
  }
  return arr[idx];
}

function syncFmHistoryButtonsDom(pc, idx) {
  const pl = uiCtx.getPreviewLayer();
  if (!pl || !pc) return;
  const hist = getFmHist(pc, idx);
  const canUndo = hist.index > 0;
  const canRedo = hist.index < hist.stack.length - 1;
  pl.querySelectorAll(`[data-action='char-fm-undo'][data-idx='${idx}']`).forEach((btn) => { btn.disabled = !canUndo; });
  pl.querySelectorAll(`[data-action='char-fm-redo'][data-idx='${idx}']`).forEach((btn) => { btn.disabled = !canRedo; });
}

function pushFmSnapshot(pc, idx, val, force = false) {
  if (!pc || Number.isNaN(idx) || idx < 0) return;
  if (fmHistTimer) {
    clearTimeout(fmHistTimer);
    fmHistTimer = null;
  }
  const next = String(val ?? '');
  const hist = getFmHist(pc, idx);
  if (hist.stack[hist.index] === next) {
    syncFmHistoryButtonsDom(pc, idx);
    return;
  }
  if (!force || hist.index < hist.stack.length - 1) {
    hist.stack = hist.stack.slice(0, hist.index + 1);
  }
  hist.stack.push(next);
  if (hist.stack.length > 80) hist.stack.shift();
  hist.index = hist.stack.length - 1;
  syncFmHistoryButtonsDom(pc, idx);
}

function scheduleFmSnapshot(pc, idx, val) {
  if (fmHistTimer) clearTimeout(fmHistTimer);
  fmHistTimer = setTimeout(() => {
    fmHistTimer = null;
    pushFmSnapshot(pc, idx, val, false);
  }, 300);
}

function getCachedCharacters(m) {
  if (m && Array.isArray(m._charsCache)) return m._charsCache;
  const list = collectCharacters();
  if (m) m._charsCache = list;
  return list;
}

function invalidateCharsCache() {
  if (state.modal?.type === 'characterManager') state.modal._charsCache = null;
}

async function syncAllCharsAndCatalogs() {
  await refreshHostCharacters();
  await refreshAllCatalogs();
  invalidateCharsCache();
}

function getFilteredCharacters(m, all) {
  const filter = m.filter || 'all';
  const tagFilter = m.tagFilter || '';
  const sortMode = m.sortMode || 'default';
  const q = (m.query || '').trim().toLowerCase();

  let filtered = all.filter((c) => {
    if (filter === 'fav' && !c.fav) return false;
    if (filter === 'untagged' && c.tags.length > 0) return false;
    if (tagFilter && !c.tags.includes(tagFilter)) return false;
    if (!q) return true;
    return c.name.toLowerCase().includes(q)
      || c.creator.toLowerCase().includes(q)
      || c.creatorNotes.toLowerCase().includes(q)
      || c.worldbook.toLowerCase().includes(q)
      || c.desc.toLowerCase().includes(q)
      || c.tags.some((t) => t.toLowerCase().includes(q));
  });

  return filtered.slice().sort((a, b) => {
    if (a.isCurrent !== b.isCurrent) return a.isCurrent ? -1 : 1;
    if (sortMode === 'name') return a.name.localeCompare(b.name, 'zh-CN');
    if (sortMode === 'recent') return (b.dateLastChat || 0) - (a.dateLastChat || 0);
    if (sortMode === 'fav') return (!!b.fav - !!a.fav) || a.name.localeCompare(b.name, 'zh-CN');
    if (sortMode === 'greetings') return (b.greetingCount - a.greetingCount) || a.name.localeCompare(b.name, 'zh-CN');
    if (sortMode === 'tokens') return (b.estTokens - a.estTokens) || a.name.localeCompare(b.name, 'zh-CN');
    return a.idx - b.idx;
  });
}

function buildFmBatchMatcher(findText, useRegex, caseSensitive) {
  const raw = String(findText || '');
  if (!raw) return { regex: null, error: '' };
  if (!useRegex) {
    const escaped = raw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return { regex: new RegExp(escaped, caseSensitive ? 'g' : 'gi'), error: '' };
  }
  try {
    const m = raw.match(/^\/([\s\S]*)\/([gimsuydv]*)$/);
    const pattern = m ? m[1] : raw;
    let flags = m ? m[2] : '';
    if (!flags.includes('g')) flags += 'g';
    if (!caseSensitive && !flags.includes('i')) flags += 'i';
    return { regex: new RegExp(pattern, flags), error: '' };
  } catch (err) {
    return { regex: null, error: err?.message || String(err) };
  }
}

function replaceFmText(src, regex, replaceText, useRegex) {
  const text = String(src ?? '');
  if (!text || !regex) return { count: 0, next: text };
  let count = 0;
  const re = new RegExp(regex.source, regex.flags);
  const next = text.replace(re, (...args) => {
    count++;
    if (!useRegex) return replaceText;
    const full = args[0];
    const hasGroupsObj = typeof args[args.length - 1] === 'object' && args[args.length - 1] !== null;
    const offset = Number(hasGroupsObj ? args[args.length - 3] : args[args.length - 2]) || 0;
    const captures = hasGroupsObj ? args.slice(1, -3) : args.slice(1, -2);
    const groupsObj = hasGroupsObj ? args[args.length - 1] : null;
    return String(replaceText).replace(/\$([1-9]\d*|&|\$|`|'|<([^>]+)>)/g, (tok, key, gName) => {
      if (key === '$') return '$';
      if (key === '&') return full;
      if (key === '`') return text.slice(0, offset);
      if (key === "'") return text.slice(offset + full.length);
      if (gName) return (groupsObj && groupsObj[gName] !== undefined) ? String(groupsObj[gName]) : '';
      const idx = Number(key) - 1;
      return (idx >= 0 && idx < captures.length) ? String(captures[idx] ?? '') : tok;
    });
  });
  return { count, next };
}

function computeFmBatchPreview(pc, sp) {
  const msgs = Array.isArray(pc?.draft?.firstMessages) ? pc.draft.firstMessages : [];
  const { regex, error } = buildFmBatchMatcher(sp.findText, sp.useRegex, sp.caseSensitive);
  if (error) return { valid: false, error, matches: [], totalHits: 0, regex: null };
  if (!regex) return { valid: true, error: '', matches: [], totalHits: 0, regex: null };
  const matches = [];
  let totalHits = 0;
  msgs.forEach((txt, idx) => {
    const r = replaceFmText(txt, regex, sp.replaceText || '', sp.useRegex);
    if (r.count > 0) {
      if (!sp.excluded.has(idx)) totalHits += r.count;
      const line = String(txt || '').split('\n').find((ln) => new RegExp(regex.source, regex.flags.replace('g', '')).test(ln)) || '';
      matches.push({ idx, count: r.count, snippet: line.trim().slice(0, 80) });
    }
  });
  return { valid: true, error: '', matches, totalHits, regex };
}

function renderListItemHtml(c, batchMode, checked) {
  const initial = escapeHtml((c.name || '?').slice(0, 1).toUpperCase());
  const avatarHtml = c.thumbUrl
    ? `<img class='td-char-avatar' src='${escapeHtml(c.thumbUrl)}' alt='${initial}' loading='lazy' data-action='char-preview-avatar' data-avatar='${escapeHtml(c.avatar)}' data-name='${escapeHtml(c.name)}' title='点击查看立绘' />`
    : `<div class='td-char-avatar td-char-avatar-ph'>${initial}</div>`;
  const summaryText = (c.creatorNotes || c.desc || '').replace(/\s+/g, ' ').trim();
  const shownTags = c.tags.slice(0, 3);
  const moreTagCount = c.tags.length - shownTags.length;

  return `
    <div class='td-char-card ${c.isCurrent ? 'is-active' : ''} ${checked ? 'is-selected' : ''}'>
      <div class='td-char-card-top'>
        ${batchMode ? `<input type='checkbox' class='td-checkbox' data-action='char-batch-check' data-avatar='${escapeHtml(c.avatar)}' ${checked ? 'checked' : ''} style='margin-top:4px;' />` : ''}
        ${avatarHtml}
        <div class='td-char-main'>
          <div class='td-mgr-row-head is-wrap-head' style='gap:6px;'>
            <div class='td-mgr-row-left' style='flex-wrap:wrap;gap:4px;align-items:center;'>
              ${c.isCurrent ? "<span class='td-mode-tag ok'>使用中</span>" : ''}
              <span class='td-mgr-row-title is-wrap' style='flex:1 1 100px;' title='${escapeHtml(c.name)}'>${escapeHtml(c.name)}</span>
            </div>
            <button type='button' class='td-icon-btn td-char-fav-btn ${c.fav ? 'is-fav' : ''}' data-action='char-toggle-fav' data-avatar='${escapeHtml(c.avatar)}' title='${c.fav ? '取消收藏' : '收藏角色卡'}'>${c.fav ? '★' : '☆'}</button>
          </div>
          <div class='td-char-meta-bar'>
            ${c.version ? `<span class='td-src-badge'>v${escapeHtml(c.version)}</span>` : ''}
            ${c.creator ? `<span class='td-src-badge'>by ${escapeHtml(c.creator)}</span>` : ''}
            ${c.worldbook ? `<button type='button' class='td-src-badge td-char-wb-link' data-action='char-open-worldbook' data-book='${escapeHtml(c.worldbook)}' title='点击管理世界书「${escapeHtml(c.worldbook)}」'>📖 ${escapeHtml(c.worldbook)}</button>` : ''}
            ${c.greetingCount > 1 ? `<span class='td-src-badge' title='开场白数量'>${c.greetingCount} 开场</span>` : ''}
            ${c.regexCount > 0 ? `<span class='td-src-badge' title='局部正则数'>正则 ${c.regexCount}</span>` : ''}
            ${c.scriptCount > 0 ? `<span class='td-src-badge' title='内置脚本数'>脚本 ${c.scriptCount}</span>` : ''}
            ${shownTags.map((t) => `<span class='td-mode-tag multi'>${escapeHtml(t)}</span>`).join('')}
            ${moreTagCount > 0 ? `<span class='td-src-badge'>+${moreTagCount}</span>` : ''}
          </div>
          ${summaryText ? `<div class='td-char-desc'>${escapeHtml(summaryText.slice(0, 120))}</div>` : ''}
        </div>
      </div>
      ${batchMode ? '' : `
        <div class='td-mgr-row-actions'>
          <button type='button' class='td-btn sm primary' data-action='char-enter-chat' data-avatar='${escapeHtml(c.avatar)}'>${ICONS.play} ${c.isCurrent ? '打开' : '切换'}</button>
          <button type='button' class='td-btn sm' data-action='char-open-detail' data-avatar='${escapeHtml(c.avatar)}'>${ICONS.edit} 编辑</button>
          <button type='button' class='td-btn sm' data-action='char-open-wb-bind' data-avatar='${escapeHtml(c.avatar)}' title='快速绑定主/附加/聊天世界书'>${ICONS.layers} 世界书</button>
          <button type='button' class='td-btn sm' data-action='char-open-chats' data-avatar='${escapeHtml(c.avatar)}' title='查看并切换历史对话'>${ICONS.messageSquare} 对话</button>
          <button type='button' class='td-btn sm icon-only' data-action='char-open-favorites' data-avatar='${escapeHtml(c.avatar)}' data-name='${escapeHtml(c.name)}' title='查看该角色收藏'>${ICONS.bookmark}</button>
          <button type='button' class='td-btn sm icon-only' data-action='char-open-notes' data-avatar='${escapeHtml(c.avatar)}' data-name='${escapeHtml(c.name)}' title='查看该角色笔记'>${ICONS.note}</button>
          <button type='button' class='td-btn sm icon-only' data-action='char-dup' data-avatar='${escapeHtml(c.avatar)}' title='复制角色卡'>${ICONS.copy}</button>
          <button type='button' class='td-btn sm icon-only' data-action='char-export' data-avatar='${escapeHtml(c.avatar)}' title='导出 V2 JSON'>${ICONS.download}</button>
          <button type='button' class='td-btn sm icon-only danger' data-action='char-del' data-avatar='${escapeHtml(c.avatar)}' data-name='${escapeHtml(c.name)}' title='删除角色卡'>${ICONS.trash}</button>
        </div>`}
    </div>`;
}

function renderGridItemHtml(c, batchMode, checked) {
  const initial = escapeHtml((c.name || '?').slice(0, 1).toUpperCase());
  const coverHtml = c.thumbUrl
    ? `<img class='td-char-tile-img' src='${escapeHtml(c.thumbUrl)}' alt='${initial}' loading='lazy' />`
    : `<div class='td-char-tile-img td-char-avatar-ph'>${initial}</div>`;

  return `
    <div class='td-char-tile ${c.isCurrent ? 'is-active' : ''} ${checked ? 'is-selected' : ''}'>
      <div class='td-char-tile-cover' ${batchMode ? '' : `data-action='char-open-detail' data-avatar='${escapeHtml(c.avatar)}'`}>
        ${coverHtml}
        <div class='td-char-tile-badges'>
          ${c.isCurrent ? "<span class='td-mode-tag ok'>使用中</span>" : ''}
          ${c.worldbook ? `<button type='button' class='td-src-badge td-char-wb-link' data-action='char-open-worldbook' data-book='${escapeHtml(c.worldbook)}' title='点击管理世界书「${escapeHtml(c.worldbook)}」'>📖</button>` : ''}
        </div>
        ${batchMode
          ? `<input type='checkbox' class='td-checkbox td-char-tile-chk' data-action='char-batch-check' data-avatar='${escapeHtml(c.avatar)}' ${checked ? 'checked' : ''} />`
          : `<button type='button' class='td-char-tile-fav ${c.fav ? 'is-fav' : ''}' data-action='char-toggle-fav' data-avatar='${escapeHtml(c.avatar)}' title='${c.fav ? '取消收藏' : '收藏'}'>${c.fav ? '★' : '☆'}</button>`}
      </div>
      <div class='td-char-tile-info'>
        <div class='td-char-tile-name' title='${escapeHtml(c.name)}'>${escapeHtml(c.name)}</div>
        <div class='td-char-tile-sub'>
          ${c.tags.length > 0 ? escapeHtml(c.tags[0]) : (c.creator ? escapeHtml(c.creator) : `${c.greetingCount} 开场`)}
        </div>
      </div>
      ${batchMode ? '' : `
        <div class='td-char-tile-ops' style='grid-template-columns:repeat(4,1fr);'>
          <button type='button' class='td-btn xs primary' data-action='char-enter-chat' data-avatar='${escapeHtml(c.avatar)}' title='切换到此角色'>${ICONS.play}</button>
          <button type='button' class='td-btn xs' data-action='char-open-wb-bind' data-avatar='${escapeHtml(c.avatar)}' title='绑定世界书'>${ICONS.layers}</button>
          <button type='button' class='td-btn xs' data-action='char-open-chats' data-avatar='${escapeHtml(c.avatar)}' title='历史对话'>${ICONS.messageSquare}</button>
          <button type='button' class='td-btn xs' data-action='char-open-detail' data-avatar='${escapeHtml(c.avatar)}' title='编辑角色卡'>${ICONS.edit}</button>
        </div>`}
    </div>`;
}

function renderCharacterListModal(m, modalLayerEl) {
  const savedScrolls = {};
  modalLayerEl.querySelectorAll('[data-scroll-bar]').forEach((el) => {
    savedScrolls[el.getAttribute('data-scroll-bar')] = el.scrollLeft || 0;
  });
  const all = getCachedCharacters(m);
  const filter = m.filter || 'all';
  const tagFilter = m.tagFilter || '';
  const sortMode = m.sortMode || 'default';
  const viewMode = m.viewMode === 'grid' ? 'grid' : 'list';
  const batchMode = !!m.batchMode;
  const selectedSet = m.selectedAvatars instanceof Set ? m.selectedAvatars : (m.selectedAvatars = new Set());

  const tagSummary = getAllTagsSummary(all);
  const favCount = all.filter((c) => c.fav).length;
  const filtered = getFilteredCharacters(m, all);
  m._lastVisibleAvatars = filtered.map((c) => c.avatar);

  const itemsHtml = filtered.length === 0
    ? "<div class='td-group-empty'>未找到匹配的角色卡</div>"
    : (viewMode === 'grid'
      ? `<div class='td-char-grid'>${filtered.map((c) => renderGridItemHtml(c, batchMode, selectedSet.has(c.avatar))).join('')}</div>`
      : filtered.map((c) => renderListItemHtml(c, batchMode, selectedSet.has(c.avatar))).join(''));

  const tagBarHtml = `
    <div class='td-chip-bar-wrap'>
      <div class='td-filter-bar td-folder-bar' data-scroll-bar='char-tags' style='gap:4px;'>
        <button type='button' class='td-chip sm ${!tagFilter ? 'active' : ''}' data-action='char-set-tag' data-tag=''>全部标签</button>
        ${tagSummary.slice(0, 24).map(({ tag, count }) => (
          `<button type='button' class='td-chip sm ${tagFilter === tag ? 'active' : ''}' data-action='char-set-tag' data-tag='${escapeHtml(tag)}'>${escapeHtml(tag)} (${count})</button>`
        )).join('')}
      </div>
      <button type='button' class='td-chip sm td-bar-fixed-btn' data-action='char-open-tag-mgr'>${ICONS.sliders} 管理标签</button>
    </div>`;

  const batchBarHtml = batchMode ? `
    <div class='td-char-batch-bar'>
      <div style='display:flex;align-items:center;gap:5px;flex-wrap:wrap;'>
        <span class='td-mode-tag multi' data-role='char-batch-count'>已选 ${selectedSet.size}</span>
        <button type='button' class='td-chip sm' data-action='char-batch-all'>全选可见 (${filtered.length})</button>
        <button type='button' class='td-chip sm' data-action='char-batch-none'>清空</button>
      </div>
      <div style='display:flex;align-items:center;gap:4px;flex-wrap:wrap;'>
        <button type='button' class='td-btn xs' data-action='char-batch-fav' data-val='1' ${selectedSet.size === 0 ? 'disabled' : ''}>★ 收藏</button>
        <button type='button' class='td-btn xs' data-action='char-batch-fav' data-val='0' ${selectedSet.size === 0 ? 'disabled' : ''}>☆ 取藏</button>
        <button type='button' class='td-btn xs' data-action='char-batch-tags' ${selectedSet.size === 0 ? 'disabled' : ''}>标签</button>
        <button type='button' class='td-btn xs' data-action='char-batch-wb' ${selectedSet.size === 0 ? 'disabled' : ''}>世界书</button>
        <button type='button' class='td-btn xs' data-action='char-batch-export' ${selectedSet.size === 0 ? 'disabled' : ''}>打包导出</button>
        <button type='button' class='td-btn xs danger' data-action='char-batch-del' ${selectedSet.size === 0 ? 'disabled' : ''}>删除</button>
      </div>
    </div>` : '';

  modalLayerEl.innerHTML = `
    <div class='td-modal td-modal-tall'>
      <div class='td-modal-head'>
        <div class='td-modal-title'>${ICONS.idCard} 角色卡管理 (${all.length})</div>
        <div class='td-modal-head-actions'>
          <button type='button' class='td-btn sm primary' data-action='char-open-create'>${ICONS.plus} 新建/导入</button>
          <button type='button' class='td-icon-btn' data-action='char-refresh' title='刷新列表'>${ICONS.refresh}</button>
          <button class='td-icon-btn' data-action='open-help' data-help-key='characterManager' title='功能说明'>${ICONS.help}</button>
          <button class='td-icon-btn' data-action='close-modal'>${ICONS.close}</button>
        </div>
      </div>
      <div class='td-modal-body td-picker-body' style='gap:7px;'>
        <div class='td-compact-bar'>
          <div class='td-search-input-wrap' style='flex:1;min-width:110px;'>
            <input class='td-input' id='td-char-search' type='text' placeholder='搜索名称、作者、标签、世界书或设定...' value='${escapeHtml(m.query || '')}' style='height:30px;font-size:12.5px;border-radius:8px;padding:0 ${m.query ? '24px' : '9px'} 0 9px;' />
            ${m.query ? `<button type='button' class='td-search-clear' data-action='char-clear-search' title='清空' style='width:22px;height:22px;right:3px;'>${ICONS.close}</button>` : ''}
          </div>
          <select class='td-select' id='td-char-sort' style='width:auto;flex:0 0 auto;height:30px;font-size:12px;'>
            <option value='default' ${sortMode === 'default' ? 'selected' : ''}>默认排序</option>
            <option value='recent' ${sortMode === 'recent' ? 'selected' : ''}>最近对话</option>
            <option value='fav' ${sortMode === 'fav' ? 'selected' : ''}>收藏优先</option>
            <option value='name' ${sortMode === 'name' ? 'selected' : ''}>名称 A-Z</option>
            <option value='greetings' ${sortMode === 'greetings' ? 'selected' : ''}>开场白最多</option>
            <option value='tokens' ${sortMode === 'tokens' ? 'selected' : ''}>设定量最多</option>
          </select>
          <button type='button' class='td-btn sm icon-only ${viewMode === 'grid' ? 'primary' : ''}' data-action='char-toggle-view' title='${viewMode === 'grid' ? '切换为列表视图' : '切换为书架网格'}'>${viewMode === 'grid' ? ICONS.list : ICONS.deck}</button>
          <button type='button' class='td-btn sm ${batchMode ? 'warn' : ''}' data-action='char-toggle-batch'>${batchMode ? '退出' : '批量'}</button>
        </div>
        <div class='td-filter-bar td-folder-bar' style='gap:4px;'>
          <button type='button' class='td-chip sm ${filter === 'all' ? 'active' : ''}' data-action='char-set-filter' data-filter='all'>全部 (${all.length})</button>
          <button type='button' class='td-chip sm ${filter === 'fav' ? 'active' : ''}' data-action='char-set-filter' data-filter='fav'>★ 收藏 (${favCount})</button>
          <button type='button' class='td-chip sm ${filter === 'untagged' ? 'active' : ''}' data-action='char-set-filter' data-filter='untagged'>无标签</button>
        </div>
        ${tagBarHtml}
        ${batchBarHtml}
        <div class='td-picker-list td-scroll'>${itemsHtml}</div>
      </div>
      <div class='td-modal-foot'>
        <span style='margin-right:auto;font-size:11.5px;color:var(--td-text-muted);'>当前显示 ${filtered.length} / ${all.length} 张角色卡</span>
        <button type='button' class='td-btn primary' data-action='close-modal'>完成</button>
      </div>
    </div>`;
  uiCtx.syncOverlayBounds();
  const pendingTop = Number(m._pendingScrollTop) || 0;
  m._pendingScrollTop = 0;
  const restoreBars = () => {
    Object.keys(savedScrolls).forEach((key) => {
      const left = savedScrolls[key];
      if (left > 0) {
        const el = modalLayerEl.querySelector(`[data-scroll-bar='${key}']`);
        if (el) el.scrollLeft = left;
      }
    });
    if (pendingTop > 0) {
      const listEl = modalLayerEl.querySelector('.td-picker-list');
      if (listEl) listEl.scrollTop = pendingTop;
    }
  };
  restoreBars();
  requestAnimationFrame(restoreBars);
}

function renderCharDetailPreview(pc, previewLayerEl) {
  const d = pc.draft;
  ensureFmHistories(pc);
  if (typeof pc.fmFsIdx === 'number' && pc.fmFsIdx >= 0 && Array.isArray(d.firstMessages) && pc.fmFsIdx < d.firstMessages.length) {
    const idx = pc.fmFsIdx;
    const total = d.firstMessages.length;
    const txt = d.firstMessages[idx] || '';
    const hist = getFmHist(pc, idx);
    previewLayerEl.classList.add('is-open');
    previewLayerEl.innerHTML = `
      <div class='td-modal td-modal-tall td-preview-fullscreen'>
        <div class='td-modal-body'>
          <textarea class='td-textarea td-scroll' data-role='char-fm-fs-ta' data-idx='${idx}' style='font-family:inherit;font-size:14px;line-height:1.65;padding:14px 16px;' placeholder='在此编辑开场白内容...'>${escapeHtml(txt)}</textarea>
        </div>
        <div class='td-fs-float-bar'>
          <span class='td-src-badge'>${idx === 0 ? '默认' : `备选#${idx}`} · ${idx + 1}/${total}</span>
          <span class='td-src-badge' data-role='char-fm-fs-len'>${txt.length}字</span>
          <button type='button' class='td-btn xs icon-only' data-action='char-fm-undo' data-idx='${idx}' title='撤销' ${hist.index <= 0 ? 'disabled' : ''}>${ICONS.undo}</button>
          <button type='button' class='td-btn xs icon-only' data-action='char-fm-redo' data-idx='${idx}' title='重做' ${hist.index >= hist.stack.length - 1 ? 'disabled' : ''}>${ICONS.redo}</button>
          <button type='button' class='td-btn xs' data-action='char-fm-fs-step' data-dir='-1' ${idx <= 0 ? 'disabled' : ''} title='上一条开场白'>‹</button>
          <button type='button' class='td-btn xs' data-action='char-fm-fs-step' data-dir='1' ${idx >= total - 1 ? 'disabled' : ''} title='下一条开场白'>›</button>
          <button type='button' class='td-btn xs icon-only' data-action='char-fm-copy' data-idx='${idx}' title='复制'>${ICONS.copy}</button>
          <button type='button' class='td-btn xs primary' data-action='char-fm-fs-exit'>${ICONS.minimize} 退出</button>
        </div>
      </div>`;
    uiCtx.syncOverlayBounds();
    return;
  }
  const tab = pc.tab || 'basic';
  const books = hasTH('getWorldbookNames') ? (callTH('getWorldbookNames') || []) : [];
  const bookOpts = [
    `<option value=''>（不绑定世界书）</option>`,
    ...books.map((b) => `<option value='${escapeHtml(b)}' ${b === d.worldbook ? 'selected' : ''}>${escapeHtml(b)}</option>`),
  ].join('');

  const curTags = Array.isArray(d.tags) ? d.tags : [];
  const allTagNames = getAllTagsSummary(collectCharacters()).map((x) => x.tag);

  const coreTextTotal = (d.description || '').length + (d.personality || '').length + (d.scenario || '').length + (d.mesExample || '').length;
  const coreEstTokens = estimateTokens((d.description || '') + (d.personality || '') + (d.scenario || '') + (d.mesExample || ''));

  let bodyHtml = '';
  if (tab === 'basic') {
    const avatarSrc = pc.pendingAvatarUrl || pc.thumbUrl || '';
    const initial = escapeHtml((d.name || '?').slice(0, 1).toUpperCase());
    bodyHtml = `
      <div class='td-cd-hero'>
        <div class='td-cd-hero-avatar'>
          ${avatarSrc
            ? `<img class='td-cd-avatar-img' src='${escapeHtml(avatarSrc)}' alt='${initial}' data-action='char-preview-avatar' data-avatar='${escapeHtml(pc.avatar)}' data-name='${escapeHtml(d.name)}' />`
            : `<div class='td-cd-avatar-img td-char-avatar-ph'>${initial}</div>`}
          <button type='button' class='td-btn xs' data-action='char-trigger-avatar' style='width:100%;'>更换头像</button>
          <input type='file' id='td-cd-avatar-input' accept='image/png,image/jpeg,image/webp' style='display:none;' />
        </div>
        <div class='td-cd-hero-fields'>
          <div class='td-cd-name-row'>
            <div class='td-field' style='flex:1;min-width:0;'>
              <label class='td-label'>角色名称</label>
              <input class='td-input' id='td-cd-name' type='text' value='${escapeHtml(d.name)}' />
            </div>
            <label class='td-cd-fav-check'>
              <input type='checkbox' class='td-checkbox' id='td-cd-fav' ${d.fav ? 'checked' : ''} />
              <span>收藏</span>
            </label>
          </div>
          <div class='td-form-grid'>
            <div class='td-field'>
              <label class='td-label'>作者 (Creator)</label>
              <input class='td-input' id='td-cd-creator' type='text' value='${escapeHtml(d.creator)}' />
            </div>
            <div class='td-field'>
              <label class='td-label'>版本 (Version)</label>
              <input class='td-input' id='td-cd-version' type='text' value='${escapeHtml(d.version)}' />
            </div>
          </div>
        </div>
      </div>

      <div class='td-cd-stats-row'>
        <span class='td-meta-tag'>设定 ${coreTextTotal} 字</span>
        <span class='td-meta-tag'>约 ${coreEstTokens} Tokens</span>
        <span class='td-meta-tag'>开场白 ${(d.firstMessages || []).length}</span>
        <span class='td-meta-tag'>正则 ${(pc.extOverview?.regexes || []).length}</span>
        <span class='td-meta-tag'>脚本 ${(pc.extOverview?.scripts || []).length}</span>
        <button type='button' class='td-btn xs' data-action='char-open-favorites' data-avatar='${escapeHtml(pc.avatar)}' data-name='${escapeHtml(d.name)}' data-from-detail='1'>${ICONS.bookmark} 收藏</button>
        <button type='button' class='td-btn xs' data-action='char-open-notes' data-avatar='${escapeHtml(pc.avatar)}' data-name='${escapeHtml(d.name)}' data-from-detail='1'>${ICONS.note} 笔记</button>
      </div>

      <div class='td-field'>
        <label class='td-label'>绑定主世界书</label>
        <div class='td-cd-wb-row'>
          <select class='td-select' id='td-cd-worldbook'>${bookOpts}</select>
          ${d.worldbook ? `<button type='button' class='td-btn sm' data-action='char-open-worldbook' data-book='${escapeHtml(d.worldbook)}' data-from-detail='1' title='跳转到世界书条目管理'>${ICONS.list} 管理</button>` : ''}
        </div>
      </div>

      <div class='td-field'>
        <label class='td-label'>绑定附加世界书（可多选 · ${(d.additionalWorldbooks || []).length}）</label>
        <div class='td-cd-tags-box'>
          ${(d.additionalWorldbooks || []).length > 0
            ? `<div class='td-cd-tags-list'>${(d.additionalWorldbooks || []).map((b) => (
                `<span class='td-note-cat-chip'>
                   <button type='button' class='td-wb-chip-link' data-action='char-open-worldbook' data-book='${escapeHtml(b)}' data-from-detail='1' title='跳转到「${escapeHtml(b)}」'>📖 ${escapeHtml(b)}</button>
                   <button type='button' class='td-note-cat-op del' data-action='char-det-del-add-wb' data-book='${escapeHtml(b)}' title='移除'>×</button>
                 </span>`
              )).join('')}</div>`
            : `<div style='font-size:11.5px;color:var(--td-text-dim);'>暂未绑定附加世界书</div>`}
          <div class='td-cd-wb-row'>
            <select class='td-select' id='td-cd-add-wb-sel'>
              <option value=''>（选择要添加的附加世界书）</option>
              ${books.filter((b) => b !== d.worldbook && !(d.additionalWorldbooks || []).includes(b)).map((b) => `<option value='${escapeHtml(b)}'>${escapeHtml(b)}</option>`).join('')}
            </select>
            <button type='button' class='td-btn sm primary' data-action='char-det-add-add-wb'>${ICONS.plus} 添加</button>
          </div>
        </div>
      </div>

      <div class='td-field'>
        <label class='td-label'>绑定聊天世界书（仅当前聊天）</label>
        ${pc.isCurrentInChat
          ? `<div class='td-cd-wb-row'>
               <select class='td-select' id='td-cd-chat-wb'>
                 <option value=''>（不绑定聊天世界书）</option>
                 ${books.map((b) => `<option value='${escapeHtml(b)}' ${b === (d.chatWorldbook || '') ? 'selected' : ''}>${escapeHtml(b)}</option>`).join('')}
               </select>
               ${d.chatWorldbook ? `<button type='button' class='td-btn sm' data-action='char-open-worldbook' data-book='${escapeHtml(d.chatWorldbook)}' data-from-detail='1' title='跳转到聊天世界书条目管理'>${ICONS.list} 管理</button>` : ''}
             </div>`
          : `<div style='font-size:11.5px;color:var(--td-text-dim);padding:6px 9px;border-radius:9px;border:1px dashed var(--td-border-strong);background:var(--td-surface);'>仅在打开该角色卡并进入有效聊天后，可在此绑定聊天世界书。</div>`}
      </div>

      <div class='td-field'>
        <label class='td-label'>角色标签 (${curTags.length})</label>
        ${renderTagCheckboxesHtml({
          allTags: allTagNames,
          selectedTags: curTags,
          action: 'char-det-toggle-tag',
          addInputId: 'td-cd-tag-add-input',
          addAction: 'char-det-add-tag',
        })}
      </div>

      <div class='td-field'>
        <label class='td-label'>作者注释 (Creator Notes)</label>
        <textarea class='td-textarea td-scroll' id='td-cd-notes' style='min-height:110px;height:130px;font-family:inherit;font-size:13px;'>${escapeHtml(d.creatorNotes)}</textarea>
      </div>`;
  } else if (tab === 'core') {
    bodyHtml = `
      <div class='td-field'>
        <div style='display:flex;justify-content:space-between;align-items:center;gap:6px;'>
          <label class='td-label' style='margin:0;'>角色描述 (Description)</label>
          <span class='td-src-badge'>${(d.description || '').length} 字 · ~${estimateTokens(d.description)} Tokens</span>
        </div>
        ${renderQuickInsertHtml('td-cd-desc')}
        ${renderSearchableTextareaHtml({ id: 'td-cd-desc', value: d.description, minHeight: '180px' })}
      </div>
      <div class='td-field'>
        <label class='td-label'>性格摘要 (Personality)</label>
        <textarea class='td-textarea td-scroll' id='td-cd-personality' style='min-height:86px;height:96px;font-family:inherit;font-size:13px;'>${escapeHtml(d.personality)}</textarea>
      </div>
      <div class='td-field'>
        <label class='td-label'>场景背景 (Scenario)</label>
        <textarea class='td-textarea td-scroll' id='td-cd-scenario' style='min-height:86px;height:96px;font-family:inherit;font-size:13px;'>${escapeHtml(d.scenario)}</textarea>
      </div>
      <div class='td-field'>
        <label class='td-label'>对话示例 (Mes Example)</label>
        <textarea class='td-textarea td-scroll' id='td-cd-example' style='min-height:110px;height:130px;font-family:inherit;font-size:13px;'>${escapeHtml(d.mesExample)}</textarea>
      </div>`;
  } else if (tab === 'greetings') {
    const msgs = Array.isArray(d.firstMessages) ? d.firstMessages : [];
    const cardsHtml = msgs.map((txt, idx) => {
      const hist = getFmHist(pc, idx);
      return `
      <div class='td-mgr-row'>
        <div class='td-cd-fm-head'>
          <div class='td-cd-fm-meta'>
            <span class='td-mode-tag ${idx === 0 ? 'ok' : 'multi'}'>${idx === 0 ? '默认开场白' : `备选 #${idx}`}</span>
            <span class='td-src-badge' data-role='char-fm-len' data-idx='${idx}'>${String(txt || '').length} 字</span>
          </div>
          ${idx > 0 ? `<button type='button' class='td-btn xs primary' data-action='char-fm-set-default' data-idx='${idx}' title='设为默认开场白'>设为默认</button>` : ''}
        </div>
        <div class='td-cd-fm-ops'>
          <button type='button' class='td-btn xs icon-only' data-action='char-fm-undo' data-idx='${idx}' title='撤销' ${hist.index <= 0 ? 'disabled' : ''}>${ICONS.undo}</button>
          <button type='button' class='td-btn xs icon-only' data-action='char-fm-redo' data-idx='${idx}' title='重做' ${hist.index >= hist.stack.length - 1 ? 'disabled' : ''}>${ICONS.redo}</button>
          <button type='button' class='td-btn xs icon-only' data-action='char-fm-fullscreen' data-idx='${idx}' title='全屏编辑开场白'>${ICONS.maximize}</button>
          ${idx > 0 ? `<button type='button' class='td-btn xs icon-only' data-action='char-fm-move' data-idx='${idx}' data-dir='-1' title='上移'>↑</button>` : ''}
          ${idx < msgs.length - 1 ? `<button type='button' class='td-btn xs icon-only' data-action='char-fm-move' data-idx='${idx}' data-dir='1' title='下移'>↓</button>` : ''}
          <button type='button' class='td-btn xs icon-only' data-action='char-fm-copy' data-idx='${idx}' title='复制'>${ICONS.copy}</button>
          ${msgs.length > 1 ? `<button type='button' class='td-btn xs icon-only danger' data-action='char-fm-del' data-idx='${idx}' title='删除' style='margin-left:auto;'>${ICONS.trash}</button>` : ''}
        </div>
        ${renderSearchableTextareaHtml({ id: `td-cd-fm-${idx}`, value: txt, placeholder: '输入开场白正文...', minHeight: '130px' })}
      </div>`;
    }).join('');
    bodyHtml = `
      <div style='display:flex;justify-content:space-between;align-items:center;gap:6px;flex-wrap:wrap;'>
        <span class='td-label' style='margin:0;'>开场白列表 (${msgs.length} 条)</span>
        <div style='display:flex;gap:5px;'>
          <button type='button' class='td-btn sm' data-action='char-fm-open-batch-replace'>${ICONS.replace} 批量替换</button>
          <button type='button' class='td-btn sm primary' data-action='char-fm-add'>${ICONS.plus} 新增开场白</button>
        </div>
      </div>
      ${cardsHtml}`;
  } else {
    const ext = pc.extOverview || { regexes: [], scripts: [] };
    const regexHtml = ext.regexes.length === 0
      ? `<div style='font-size:12px;color:var(--td-text-dim);padding:6px 0;'>无内置局部正则</div>`
      : ext.regexes.map((r) => `
          <div class='td-storage-row' style='padding:6px 9px;'>
            <span style='flex:1;min-width:0;font-size:12px;font-weight:600;word-break:break-word;'>${escapeHtml(r.script_name || r.id || '未命名正则')}</span>
            <span class='td-mode-tag ${r.enabled ? 'ok' : 'is-ignored'}'>${r.enabled ? '启用' : '关闭'}</span>
          </div>`).join('');
    const scriptHtml = ext.scripts.length === 0
      ? `<div style='font-size:12px;color:var(--td-text-dim);padding:6px 0;'>无内置酒馆助手脚本</div>`
      : ext.scripts.map((s) => `
          <div class='td-storage-row' style='padding:6px 9px;'>
            <span style='flex:1;min-width:0;font-size:12px;font-weight:600;word-break:break-word;'>${s.folder ? `[${escapeHtml(s.folder)}] ` : ''}${escapeHtml(s.name)}</span>
            <span class='td-mode-tag ${s.enabled ? 'ok' : 'is-ignored'}'>${s.enabled ? '启用' : '关闭'}</span>
          </div>`).join('');

    bodyHtml = `
      <div class='td-field'>
        <label class='td-label'>角色专属系统提示词 (System Prompt)</label>
        <textarea class='td-textarea td-scroll' id='td-cd-sys-prompt' style='min-height:84px;height:94px;font-family:inherit;font-size:13px;' placeholder='覆盖默认主提示词（留空则使用全局预设）...'>${escapeHtml(d.systemPrompt || '')}</textarea>
      </div>
      <div class='td-field'>
        <label class='td-label'>历史后指令 (Post-History Instructions)</label>
        <textarea class='td-textarea td-scroll' id='td-cd-phi' style='min-height:84px;height:94px;font-family:inherit;font-size:13px;' placeholder='在聊天记录之后注入的角色专属指令...'>${escapeHtml(d.postHistoryInstructions || '')}</textarea>
      </div>
      <div class='td-cd-subcard'>
        <div class='td-label' style='margin:0;'>深度提示词 (Depth Prompt)</div>
        <div class='td-form-grid'>
          <div class='td-field'>
            <label class='td-label'>插入深度 (Depth)</label>
            <input class='td-input' id='td-cd-dp-depth' type='number' min='0' max='999' value='${escapeHtml(d.depthPrompt?.depth ?? 4)}' />
          </div>
          <div class='td-field'>
            <label class='td-label'>身份 (Role)</label>
            <select class='td-select' id='td-cd-dp-role'>
              <option value='system' ${(d.depthPrompt?.role || 'system') === 'system' ? 'selected' : ''}>System</option>
              <option value='user' ${d.depthPrompt?.role === 'user' ? 'selected' : ''}>User</option>
              <option value='assistant' ${d.depthPrompt?.role === 'assistant' ? 'selected' : ''}>Assistant</option>
            </select>
          </div>
        </div>
        <textarea class='td-textarea td-scroll' id='td-cd-dp-prompt' style='min-height:76px;height:84px;font-family:inherit;font-size:13px;' placeholder='按深度注入的提示词内容...'>${escapeHtml(d.depthPrompt?.prompt || '')}</textarea>
      </div>
      <details class='td-attr-diff-box' open>
        <summary class='td-attr-diff-head'><span>内置局部正则 (${ext.regexes.length})</span></summary>
        <div class='td-storage-sublist' style='padding:6px;border-top:1px solid var(--td-border);'>${regexHtml}</div>
      </details>
      <details class='td-attr-diff-box' open>
        <summary class='td-attr-diff-head'><span>内置酒馆助手脚本 (${ext.scripts.length})</span></summary>
        <div class='td-storage-sublist' style='padding:6px;border-top:1px solid var(--td-border);'>${scriptHtml}</div>
      </details>`;
  }

  previewLayerEl.classList.add('is-open');
  previewLayerEl.innerHTML = `
    <div class='td-modal td-modal-tall'>
      <div class='td-modal-head'>
        <div class='td-modal-title'>编辑角色卡 · ${escapeHtml(d.name || pc.avatar)}</div>
        <div class='td-modal-head-actions'>
          <button type='button' class='td-btn sm' data-action='char-enter-chat' data-avatar='${escapeHtml(pc.avatar)}'>${ICONS.play} 打开</button>
          <button type='button' class='td-icon-btn' data-action='close-preview'>${ICONS.close}</button>
        </div>
      </div>
      <div class='td-cd-tabs-wrap'>
        <div class='td-source-tabs'>
          <button type='button' class='td-source-tab ${tab === 'basic' ? 'active' : ''}' data-action='char-det-tab' data-tab='basic'>基础</button>
          <button type='button' class='td-source-tab ${tab === 'core' ? 'active' : ''}' data-action='char-det-tab' data-tab='core'>设定</button>
          <button type='button' class='td-source-tab ${tab === 'greetings' ? 'active' : ''}' data-action='char-det-tab' data-tab='greetings'>开场白 (${(d.firstMessages || []).length})</button>
          <button type='button' class='td-source-tab ${tab === 'advanced' ? 'active' : ''}' data-action='char-det-tab' data-tab='advanced'>高级</button>
        </div>
      </div>
      <div class='td-modal-body td-cd-scroll'>${bodyHtml}</div>
      <div class='td-modal-foot'>
        <button type='button' class='td-btn' data-action='close-preview'>取消</button>
        <button type='button' class='td-btn primary' data-action='char-save-detail'>${ICONS.save} 保存修改</button>
      </div>
    </div>`;
  if (tab === 'core' || tab === 'greetings') bindEditorSearchEvents(previewLayerEl);
  uiCtx.syncOverlayBounds();
}

function syncDetailDraftFromDom(pc, previewLayerEl) {
  if (!pc || pc.type !== 'charDetail' || !previewLayerEl) return;
  const d = pc.draft;
  const q = (sel) => previewLayerEl.querySelector(sel);
  if (q('#td-cd-name')) d.name = q('#td-cd-name').value;
  if (q('#td-cd-fav')) d.fav = !!q('#td-cd-fav').checked;
  if (q('#td-cd-creator')) d.creator = q('#td-cd-creator').value;
  if (q('#td-cd-version')) d.version = q('#td-cd-version').value;
  if (q('#td-cd-worldbook')) d.worldbook = q('#td-cd-worldbook').value;
  if (q('#td-cd-chat-wb')) d.chatWorldbook = q('#td-cd-chat-wb').value;
  if (q('#td-cd-notes')) d.creatorNotes = q('#td-cd-notes').value;
  if (q('#td-cd-desc')) d.description = q('#td-cd-desc').value;
  if (q('#td-cd-personality')) d.personality = q('#td-cd-personality').value;
  if (q('#td-cd-scenario')) d.scenario = q('#td-cd-scenario').value;
  if (q('#td-cd-example')) d.mesExample = q('#td-cd-example').value;
  if (q('#td-cd-sys-prompt')) d.systemPrompt = q('#td-cd-sys-prompt').value;
  if (q('#td-cd-phi')) d.postHistoryInstructions = q('#td-cd-phi').value;
  if (q('#td-cd-dp-depth')) d.depthPrompt.depth = Math.max(0, Number(q('#td-cd-dp-depth').value) || 0);
  if (q('#td-cd-dp-role')) d.depthPrompt.role = q('#td-cd-dp-role').value || 'system';
  if (q('#td-cd-dp-prompt')) d.depthPrompt.prompt = q('#td-cd-dp-prompt').value;
  previewLayerEl.querySelectorAll("textarea[data-role='char-fm-fs-ta']").forEach((ta) => {
    const idx = Number(ta.getAttribute('data-idx'));
    if (!Number.isNaN(idx) && d.firstMessages) d.firstMessages[idx] = ta.value;
  });
  previewLayerEl.querySelectorAll("textarea[id^='td-cd-fm-']").forEach((ta) => {
    const idx = Number(ta.id.slice(9));
    if (!Number.isNaN(idx) && d.firstMessages && idx >= 0 && idx < d.firstMessages.length) {
      d.firstMessages[idx] = ta.value;
    }
  });
}

function renderCharChatsPreview(pc, previewLayerEl) {
  const chats = Array.isArray(pc.chats) ? pc.chats : [];
  const q = (pc.query || '').trim().toLowerCase();
  const visible = chats.filter((c) => {
    if (!q) return true;
    return String(c.file_name || c.name || '').toLowerCase().includes(q)
      || String(c.mes || c.preview || '').toLowerCase().includes(q);
  });

  const rowsHtml = pc.loading
    ? "<div class='td-group-empty'>正在读取历史对话列表...</div>"
    : (visible.length === 0
      ? "<div class='td-group-empty'>暂无匹配的历史对话记录</div>"
      : visible.map((c) => {
          const fname = String(c.file_name || c.name || '');
          const label = fname.replace(/\.jsonl$/i, '');
          const count = c.chat_items ?? c.message_count ?? '?';
          const lastMes = String(c.mes || c.preview || '').replace(/\s+/g, ' ').trim();
          const lastDate = c.last_mes || c.date || '';
          const snapCount = (state.store?.snapshots || []).filter((s) => (
            s && s.kind === 'chat' && String(s.chatId || s.targetName || '').replace(/\.jsonl$/i, '') === label
          )).length;
          return `
            <div class='td-mgr-row'>
              <div class='td-mgr-row-head is-wrap-head'>
                <span class='td-mgr-row-title is-wrap'>${escapeHtml(label)}</span>
                <div style='display:flex;align-items:center;gap:4px;flex-shrink:0;'>
                  ${snapCount > 0 ? `<span class='td-mode-tag multi'>快照 ${snapCount}</span>` : ''}
                  <span class='td-src-badge'>${escapeHtml(String(count))} 条</span>
                </div>
              </div>
              ${lastDate ? `<div style='font-size:11px;color:var(--td-text-dim);'>${escapeHtml(String(lastDate))}</div>` : ''}
              ${lastMes ? `<div class='td-jrn-excerpt'>${escapeHtml(lastMes.slice(0, 140))}</div>` : ''}
              <div class='td-mgr-row-actions'>
                <button type='button' class='td-btn sm primary' data-action='char-switch-chat' data-avatar='${escapeHtml(pc.avatar)}' data-file='${escapeHtml(fname)}'>${ICONS.play} 打开对话</button>
                <button type='button' class='td-btn sm' data-action='char-snap-chat' data-avatar='${escapeHtml(pc.avatar)}' data-file='${escapeHtml(fname)}' title='为该对话创建快照'>${ICONS.camera} 快照</button>
                <button type='button' class='td-btn sm icon-only danger' data-action='char-del-chat' data-avatar='${escapeHtml(pc.avatar)}' data-file='${escapeHtml(fname)}' title='删除此对话'>${ICONS.trash}</button>
              </div>
            </div>`;
        }).join(''));

  previewLayerEl.classList.add('is-open');
  previewLayerEl.innerHTML = `
    <div class='td-modal td-modal-tall'>
      <div class='td-modal-head'>
        <div class='td-modal-title'>${ICONS.messageSquare} 历史对话 · ${escapeHtml(pc.name)} (${chats.length})</div>
        <div class='td-modal-head-actions'>
          <button type='button' class='td-btn sm' data-action='char-open-chat-snapshots' title='查看聊天快照中心'>${ICONS.camera} 快照中心</button>
          <button type='button' class='td-icon-btn' data-action='close-preview'>${ICONS.close}</button>
        </div>
      </div>
      <div class='td-modal-body td-picker-body' style='gap:7px;'>
        ${chats.length > 0 ? `<input class='td-input' id='td-char-chat-search' type='text' placeholder='搜索对话名称或最新内容...' value='${escapeHtml(pc.query || '')}' style='height:32px;font-size:12.5px;' />` : ''}
        <div class='td-picker-list td-scroll'>${rowsHtml}</div>
      </div>
      <div class='td-modal-foot'>
        <button type='button' class='td-btn primary' data-action='close-preview'>关闭</button>
      </div>
    </div>`;
  uiCtx.syncOverlayBounds();
}

export const charactersUiModule = {
  confirmClosePreview(onProceed) {
    const pc = state.previewCtx;
    if (!pc || pc.type !== 'charDetail') return false;
    syncDetailDraftFromDom(pc, uiCtx.getPreviewLayer());
    const isDirty = !!pc.pendingAvatarBlob
      || (typeof pc.origSnapshot === 'string' && JSON.stringify(pc.draft) !== pc.origSnapshot);
    const cleanupAndProceed = () => {
      if (pc.pendingAvatarUrl) {
        try { URL.revokeObjectURL(pc.pendingAvatarUrl); } catch (err) {}
        pc.pendingAvatarUrl = '';
      }
      onProceed();
    };
    if (!isDirty) {
      cleanupAndProceed();
      return true;
    }
    confirmBySetting('discardDraft', {
      title: '未保存的角色卡修改',
      message: `角色卡「${pc.draft?.name || pc.avatar}」有未保存的修改，确定要放弃并关闭吗？`,
      confirmText: '放弃修改',
      confirmClass: 'danger',
      onConfirm: cleanupAndProceed,
    });
    return true;
  },

  onSnippetInsert(layerEl) {
    const pc = state.previewCtx;
    if (!pc || pc.type !== 'charDetail' || !layerEl) return false;
    let synced = false;
    layerEl.querySelectorAll("textarea[id^='td-cd-fm-']").forEach((ta) => {
      const idx = Number(ta.id.slice(9));
      if (!Number.isNaN(idx) && pc.draft?.firstMessages && idx >= 0 && idx < pc.draft.firstMessages.length) {
        if (pc.draft.firstMessages[idx] !== ta.value) {
          pc.draft.firstMessages[idx] = ta.value;
          const lenEl = layerEl.querySelector(`[data-role='char-fm-len'][data-idx='${idx}']`);
          if (lenEl) lenEl.textContent = `${ta.value.length} 字`;
          pushFmSnapshot(pc, idx, ta.value, true);
          synced = true;
        }
      }
    });
    return synced;
  },

  renderSelectPopup(sp, selectLayerEl) {
    if (sp.type === 'charWbBind') {
      const books = hasTH('getWorldbookNames') ? (callTH('getWorldbookNames') || []) : [];
      const addList = Array.isArray(sp.additional) ? sp.additional : [];
      const priOpts = [
        `<option value=''>（不绑定主世界书）</option>`,
        ...books.map((b) => `<option value='${escapeHtml(b)}' ${b === sp.primary ? 'selected' : ''}>${escapeHtml(b)}</option>`),
      ].join('');
      const addChecks = books.length === 0
        ? "<div class='td-group-empty'>暂无可用世界书</div>"
        : books.filter((b) => b !== sp.primary).map((b) => {
            const chk = addList.includes(b);
            return `
              <div class='td-picker-row ${chk ? 'checked' : ''}' style='min-height:36px;padding:5px 9px;'>
                <div class='td-picker-left'>
                  <input type='checkbox' class='td-checkbox' data-action='char-wbb-toggle-add' data-book='${escapeHtml(b)}' ${chk ? 'checked' : ''} />
                  <span class='td-item-name' style='font-size:12.5px;'>${escapeHtml(b)}</span>
                </div>
              </div>`;
          }).join('');
      selectLayerEl.innerHTML = `
        <div class='td-modal td-modal-tall'>
          <div class='td-modal-head'>
            <div class='td-modal-title'>${ICONS.layers} 绑定世界书 · ${escapeHtml(sp.name || sp.avatar)}</div>
            <button type='button' class='td-icon-btn' data-action='close-select-popup'>${ICONS.close}</button>
          </div>
          <div class='td-modal-body' style='gap:10px;'>
            <div class='td-field'>
              <label class='td-label'>1. 主世界书</label>
              <select class='td-select' id='td-wbb-primary' style='flex:none;width:100%;height:36px;'>${priOpts}</select>
            </div>
            <div class='td-field' style='flex:1;min-height:140px;display:flex;flex-direction:column;gap:5px;'>
              <label class='td-label'>2. 附加世界书（已选 ${addList.length}）</label>
              <div class='td-picker-list td-scroll' style='max-height:240px;border:1px solid var(--td-border);border-radius:10px;padding:5px;'>${addChecks}</div>
            </div>
            <div class='td-field'>
              <label class='td-label'>3. 聊天世界书（仅当前聊天）</label>
              ${sp.isCurrentInChat
                ? `<select class='td-select' id='td-wbb-chat' style='flex:none;width:100%;height:36px;'>
                     <option value=''>（不绑定聊天世界书）</option>
                     ${books.map((b) => `<option value='${escapeHtml(b)}' ${b === (sp.chatWb || '') ? 'selected' : ''}>${escapeHtml(b)}</option>`).join('')}
                   </select>`
                : `<div style='font-size:11.5px;color:var(--td-text-dim);padding:6px 9px;border-radius:9px;border:1px dashed var(--td-border-strong);background:var(--td-surface);'>切换并打开该角色卡的聊天后，可在此绑定聊天世界书。</div>`}
            </div>
          </div>
          <div class='td-modal-foot'>
            <button type='button' class='td-btn' data-action='close-select-popup'>取消</button>
            <button type='button' class='td-btn primary' data-action='char-wbb-save'>${ICONS.save} 保存绑定</button>
          </div>
        </div>`;
      uiCtx.syncOverlayBounds();
      return true;
    }

    if (sp.type === 'charFmBatchReplace' && state.previewCtx?.type === 'charDetail') {
      const preview = computeFmBatchPreview(state.previewCtx, sp);
      const activeMatches = preview.matches.filter((mt) => !sp.excluded.has(mt.idx));
      const rowsHtml = !preview.valid
        ? `<div class='td-attr-warn-banner'>正则表达式语法错误：${escapeHtml(preview.error)}</div>`
        : (!sp.findText
          ? "<div class='td-group-empty'>输入查找内容即可实时预览命中的开场白</div>"
          : (preview.matches.length === 0
            ? "<div class='td-group-empty'>所有开场白中均未匹配到目标文本</div>"
            : preview.matches.map((mt) => {
                const chk = !sp.excluded.has(mt.idx);
                return `
                  <div class='td-picker-row ${chk ? 'checked' : ''}' style='align-items:flex-start;padding:7px 9px;'>
                    <div class='td-picker-left' style='align-items:flex-start;'>
                      <input type='checkbox' class='td-checkbox' data-action='char-fm-br-toggle' data-idx='${mt.idx}' ${chk ? 'checked' : ''} style='margin-top:2px;' />
                      <div style='min-width:0;flex:1;'>
                        <div style='display:flex;align-items:center;gap:5px;'>
                          <span class='td-mode-tag ${mt.idx === 0 ? 'ok' : 'multi'}'>${mt.idx === 0 ? '默认开场白' : `备选 #${mt.idx}`}</span>
                          <span class='td-src-badge'>命中 ${mt.count} 处</span>
                        </div>
                        ${mt.snippet ? `<div style='font-size:11.5px;color:var(--td-text-muted);margin-top:3px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;'>${escapeHtml(mt.snippet)}</div>` : ''}
                      </div>
                    </div>
                  </div>`;
              }).join('')));
      selectLayerEl.innerHTML = `
        <div class='td-modal td-modal-tall'>
          <div class='td-modal-head'>
            <div class='td-modal-title'>${ICONS.replace} 开场白批量查找与替换</div>
            <button type='button' class='td-icon-btn' data-action='close-select-popup'>${ICONS.close}</button>
          </div>
          <div class='td-modal-body td-picker-body' style='gap:7px;'>
            <div class='td-form-grid' style='gap:7px;flex-shrink:0;'>
              <div class='td-field' style='gap:3px;'>
                <label class='td-label'>查找内容</label>
                <input class='td-input' id='td-cfm-br-find' type='text' placeholder='输入要查找的词句...' value='${escapeHtml(sp.findText || '')}' style='height:34px;font-size:13px;' />
              </div>
              <div class='td-field' style='gap:3px;'>
                <label class='td-label'>替换为（留空即删除）</label>
                <input class='td-input' id='td-cfm-br-replace' type='text' placeholder='输入替换内容...' value='${escapeHtml(sp.replaceText || '')}' style='height:34px;font-size:13px;' />
              </div>
            </div>
            <div class='td-filter-bar'>
              <button type='button' class='td-chip sm ${sp.caseSensitive ? 'active' : ''}' data-action='char-fm-br-opt' data-opt='caseSensitive'>区分大小写</button>
              <button type='button' class='td-chip sm ${sp.useRegex ? 'active' : ''}' data-action='char-fm-br-opt' data-opt='useRegex'>正则表达式</button>
            </div>
            <div class='td-picker-list td-scroll' style='border:1px solid var(--td-border);border-radius:10px;padding:6px;'>${rowsHtml}</div>
          </div>
          <div class='td-modal-foot'>
            <span style='margin-right:auto;font-size:12px;color:var(--td-text-muted);'>将替换 ${activeMatches.length} 条开场白（共 ${preview.totalHits} 处）</span>
            <button type='button' class='td-btn' data-action='close-select-popup'>取消</button>
            <button type='button' class='td-btn primary' data-action='char-fm-br-exec' ${!preview.valid || activeMatches.length === 0 ? 'disabled' : ''}>${ICONS.check} 执行替换</button>
          </div>
        </div>`;
      uiCtx.syncOverlayBounds();
      return true;
    }

    if (sp.type === 'charAvatarPreview') {
      const url = getAvatarFullUrl(sp.avatar);
      selectLayerEl.innerHTML = `
        <div class='td-modal td-modal-sm'>
          <div class='td-modal-head'>
            <div class='td-modal-title'>${escapeHtml(sp.name || sp.avatar)}</div>
            <button type='button' class='td-icon-btn' data-action='close-select-popup'>${ICONS.close}</button>
          </div>
          <div class='td-modal-body' style='align-items:center;gap:10px;'>
            <img src='${escapeHtml(url)}' alt='${escapeHtml(sp.name)}' style='max-width:100%;max-height:58vh;border-radius:12px;border:1px solid var(--td-border-strong);object-fit:contain;' />
            <div style='font-size:11.5px;color:var(--td-text-muted);word-break:break-all;'>文件：${escapeHtml(sp.avatar)}</div>
          </div>
        </div>`;
      uiCtx.syncOverlayBounds();
      return true;
    }

    if (sp.type === 'charCreate') {
      selectLayerEl.innerHTML = `
        <div class='td-modal td-modal-sm'>
          <div class='td-modal-head'>
            <div class='td-modal-title'>${ICONS.plus} 新建或导入角色卡</div>
            <button type='button' class='td-icon-btn' data-action='close-select-popup'>${ICONS.close}</button>
          </div>
          <div class='td-modal-body' style='gap:10px;'>
            <button type='button' class='td-btn primary' data-action='char-trigger-import' style='width:100%;min-height:38px;'>${ICONS.upload} 从本地导入角色卡 (.png / .json)</button>
            <input type='file' id='td-char-import-input' accept='.png,.json,image/png,application/json' style='display:none;' />
            <div style='border-top:1px dashed var(--td-border-strong);padding-top:10px;display:flex;flex-direction:column;gap:8px;'>
              <div class='td-field'>
                <label class='td-label'>新建空白角色卡名称</label>
                <input class='td-input' id='td-char-new-name' type='text' placeholder='输入角色名称...' />
              </div>
              <div class='td-field'>
                <label class='td-label'>初始标签（可选，逗号分隔）</label>
                <input class='td-input' id='td-char-new-tags' type='text' placeholder='例如：奇幻, 原创' />
              </div>
              <button type='button' class='td-btn' data-action='char-create-submit' style='width:100%;'>${ICONS.plus} 创建并进入编辑</button>
            </div>
          </div>
        </div>`;
      uiCtx.syncOverlayBounds();
      return true;
    }

    if (sp.type === 'charTagManager') {
      const tags = getAllTagsSummary(collectCharacters());
      if (!(sp.selected instanceof Set)) sp.selected = new Set();
      selectLayerEl.innerHTML = renderTagManagerPopupHtml({
        title: '角色卡标签管理',
        tags,
        unitLabel: '张',
        filterAction: 'char-tm-filter',
        renameAction: 'char-tm-rename',
        delAction: 'char-tm-del',
        addInputId: 'td-char-tag-new-input',
        addAction: 'char-tm-add',
        batchMode: !!sp.batchMode,
        selectedSet: sp.selected,
        batchToggleAction: 'char-tm-toggle-batch',
        batchCheckAction: 'char-tm-batch-check',
        batchAllAction: 'char-tm-batch-all',
        batchNoneAction: 'char-tm-batch-none',
        batchDelAction: 'char-tm-batch-del',
        emptyHint: '当前没有任何角色卡标签，可在上方新增',
      });
      uiCtx.syncOverlayBounds();
      return true;
    }

    if (sp.type === 'charBatchTags') {
      const allTagNames = getAllTagsSummary(collectCharacters()).map((x) => x.tag);
      sp.addTags = Array.isArray(sp.addTags) ? sp.addTags : [];
      sp.remTags = Array.isArray(sp.remTags) ? sp.remTags : [];
      selectLayerEl.innerHTML = `
        <div class='td-modal td-modal-sm'>
          <div class='td-modal-head'>
            <div class='td-modal-title'>批量管理标签 (${sp.count} 张)</div>
            <button type='button' class='td-icon-btn' data-action='close-select-popup'>${ICONS.close}</button>
          </div>
          <div class='td-modal-body' style='gap:9px;'>
            <div class='td-field'>
              <label class='td-label'>添加标签（可多选）</label>
              ${renderTagCheckboxesHtml({
                allTags: allTagNames,
                selectedTags: sp.addTags,
                action: 'char-bt-toggle-add',
                addInputId: 'td-char-bt-add-input',
                addAction: 'char-bt-add-new',
              })}
            </div>
            <div class='td-field'>
              <label class='td-label'>移除标签（可多选）</label>
              ${renderTagCheckboxesHtml({
                allTags: allTagNames,
                selectedTags: sp.remTags,
                action: 'char-bt-toggle-rem',
                emptyHint: '暂无可移除的标签',
              })}
            </div>
          </div>
          <div class='td-modal-foot'>
            <button type='button' class='td-btn' data-action='close-select-popup'>取消</button>
            <button type='button' class='td-btn primary' data-action='char-batch-tags-confirm'>应用</button>
          </div>
        </div>`;
      uiCtx.syncOverlayBounds();
      return true;
    }

    if (sp.type === 'charBatchWb') {
      const books = hasTH('getWorldbookNames') ? (callTH('getWorldbookNames') || []) : [];
      const opts = [
        `<option value=''>（解除主世界书绑定）</option>`,
        ...books.map((b) => `<option value='${escapeHtml(b)}'>${escapeHtml(b)}</option>`),
      ].join('');
      selectLayerEl.innerHTML = `
        <div class='td-modal td-modal-sm'>
          <div class='td-modal-head'>
            <div class='td-modal-title'>批量绑定主世界书 (${sp.count} 张)</div>
            <button type='button' class='td-icon-btn' data-action='close-select-popup'>${ICONS.close}</button>
          </div>
          <div class='td-modal-body'>
            <div class='td-field'>
              <label class='td-label'>选择目标世界书</label>
              <select class='td-select' id='td-char-bwb-sel' style='flex:none;width:100%;height:36px;'>${opts}</select>
            </div>
          </div>
          <div class='td-modal-foot'>
            <button type='button' class='td-btn' data-action='close-select-popup'>取消</button>
            <button type='button' class='td-btn primary' data-action='char-batch-wb-confirm'>应用</button>
          </div>
        </div>`;
      uiCtx.syncOverlayBounds();
      return true;
    }

    return false;
  },

  renderModal(m, modalLayerEl) {
    if (m.type === 'characterManager') {
      renderCharacterListModal(m, modalLayerEl);
      return true;
    }
    return false;
  },

  renderPreview(previewLayerEl) {
    const pc = state.previewCtx;
    if (!pc) return false;
    if (pc.type === 'charDetail') {
      renderCharDetailPreview(pc, previewLayerEl);
      return true;
    }
    if (pc.type === 'charChats') {
      renderCharChatsPreview(pc, previewLayerEl);
      return true;
    }
    return false;
  },

  handleClick(e, actionEl, action) {
    const previewLayerEl = uiCtx.getPreviewLayer();
    const selectLayerEl = uiCtx.getSelectLayer();

    if (action === 'open-character-manager') {
      withBtnLoading(actionEl, () => {
        state.modal = {
          type: 'characterManager',
          query: '',
          filter: 'all',
          tagFilter: '',
          sortMode: 'default',
          viewMode: 'list',
          batchMode: false,
          selectedAvatars: new Set(),
        };
        uiCtx.renderModal();
      }, '加载中...');
      return true;
    }

    if (action === 'char-open-favorites' || action === 'char-open-notes') {
      e.stopPropagation();
      const avatar = actionEl.getAttribute('data-avatar') || '';
      const name = actionEl.getAttribute('data-name') || avatar;
      const fromDetail = actionEl.getAttribute('data-from-detail') === '1';
      if (fromDetail && state.previewCtx?.type === 'charDetail') {
        syncDetailDraftFromDom(state.previewCtx, previewLayerEl);
      }
      const returnModal = state.modal?.type === 'characterManager' ? state.modal : null;
      if (returnModal) {
        returnModal._pendingScrollTop = uiCtx.getModalLayer()?.querySelector('.td-picker-list')?.scrollTop || 0;
      }
      const returnPreviewCtx = (fromDetail && state.previewCtx?.type === 'charDetail') ? state.previewCtx : null;
      const returnLabel = returnPreviewCtx ? '返回角色卡编辑' : (returnModal ? '返回角色卡管理' : '');
      state.previewKey = null;
      state.previewCtx = null;
      state.snapshotDetailId = null;
      uiCtx.renderPreviewModal();
      const openFn = action === 'char-open-favorites' ? openFavoritesWithFilter : openNotesWithFilter;
      openFn({ charFilter: { id: avatar, name }, returnModal, returnPreviewCtx, returnLabel });
      return true;
    }

    if (action === 'char-open-worldbook') {
      e.stopPropagation();
      const bookName = String(actionEl.getAttribute('data-book') || '').trim();
      const fromDetail = actionEl.getAttribute('data-from-detail') === '1';
      if (!bookName) return true;
      const modalLayerEl = uiCtx.getModalLayer();
      const returnModal = state.modal?.type === 'characterManager' ? state.modal : null;
      const returnModalScrollTop = returnModal ? (modalLayerEl?.querySelector('.td-picker-list')?.scrollTop || 0) : 0;
      const doOpenWb = () => withBtnLoading(actionEl, async () => {
        let allBooks = hasTH('getWorldbookNames') ? (callTH('getWorldbookNames') || []) : [];
        if (!allBooks.includes(bookName)) {
          await syncNativeWorldInfoUi(bookName);
          allBooks = hasTH('getWorldbookNames') ? (callTH('getWorldbookNames') || []) : [];
        }
        if (!allBooks.includes(bookName)) {
          notify('warning', `未找到世界书「${bookName}」，请确认该世界书已导入`);
          return;
        }
        if (fromDetail && state.previewCtx?.type === 'charDetail') {
          syncDetailDraftFromDom(state.previewCtx, previewLayerEl);
        }
        const returnPreviewCtx = (fromDetail && state.previewCtx?.type === 'charDetail') ? state.previewCtx : null;
        if (returnModal) {
          returnModal._pendingScrollTop = returnModalScrollTop;
        }
        const entries = await callTH('getWorldbook', bookName);
        const clonedEntries = (entries || []).map(cloneWorldbookEntry);
        state.previewKey = null;
        state.previewCtx = null;
        state.snapshotDetailId = null;
        state.modal = {
          type: 'worldbookDetail',
          bookName,
          entries: clonedEntries,
          savedSnapshot: JSON.stringify(serializeRegExpDeep(clonedEntries)),
          query: '',
          dirty: false,
          prevManagerState: { filter: 'all', query: '' },
          returnModal,
          returnPreviewCtx,
          returnLabel: returnPreviewCtx ? '返回角色卡编辑' : (returnModal ? '返回角色卡管理' : ''),
        };
        uiCtx.renderPreviewModal();
        uiCtx.renderModal();
      }, '读取中...').catch((err) => {
        logError(`打开世界书「${bookName}」失败`, err);
        notify('error', err.message || String(err));
      });
      if (fromDetail) {
        confirmBySetting('discardDraft', {
          title: '跳转世界书管理',
          message: `确定要跳转到世界书「${bookName}」吗？当前编辑草稿会暂存，点击右上角「返回」可回到此编辑界面。`,
          confirmText: '跳转',
          confirmClass: 'primary',
          onConfirm: doOpenWb,
        });
      } else {
        doOpenWb();
      }
      return true;
    }

    if (action === 'char-preview-avatar') {
      e.stopPropagation();
      state.selectPopup = {
        type: 'charAvatarPreview',
        avatar: actionEl.getAttribute('data-avatar') || '',
        name: actionEl.getAttribute('data-name') || '',
      };
      uiCtx.renderSelectPopup();
      return true;
    }

    if (action === 'char-trigger-import') {
      selectLayerEl?.querySelector('#td-char-import-input')?.click();
      return true;
    }

    if (action === 'char-create-submit' && state.selectPopup?.type === 'charCreate') {
      const name = String(selectLayerEl?.querySelector('#td-char-new-name')?.value || '').trim();
      const tags = parseTagsStr(selectLayerEl?.querySelector('#td-char-new-tags')?.value || '');
      if (!name) { notify('warning', '请输入新角色卡名称'); return true; }
      if (!hasTH('createCharacter')) { notify('warning', '当前环境不支持 createCharacter 接口'); return true; }
      withBtnLoading(actionEl, async () => {
        const ok = await callTH('createCharacter', name, { description: '', first_messages: [''] });
        if (!ok) throw new Error('创建失败，可能已存在同名角色卡');
        await syncAllCharsAndCatalogs();
        const created = collectCharacters().find((c) => c.name === name);
        if (created && tags.length > 0) {
          await saveCharacterTags(created.avatar, tags);
          await syncAllCharsAndCatalogs();
        }
        state.selectPopup = null;
        uiCtx.renderSelectPopup();
        uiCtx.renderModal();
        notify('success', `已创建角色卡「${name}」`);
      }, '创建中...').catch((err) => { logError('新建角色卡失败', err); notify('error', err.message || String(err)); });
      return true;
    }

    if (state.selectPopup?.type === 'charTagManager') {
      if (action === 'char-tm-add') {
        const inp = selectLayerEl?.querySelector('#td-char-tag-new-input');
        const names = parseTagsStr(inp?.value || '');
        if (names.length === 0) { notify('warning', '请输入标签名称'); inp?.focus(); return true; }
        let added = 0;
        names.forEach((n) => { if (addNativeTag(n)) added++; });
        if (added === 0) { notify('info', '标签已存在'); return true; }
        uiCtx.renderSelectPopup();
        uiCtx.renderModal();
        selectLayerEl?.querySelector('#td-char-tag-new-input')?.focus();
        notify('success', `已新增 ${added} 个标签`);
        return true;
      }
      if (action === 'char-tm-filter') {
        if (state.modal?.type === 'characterManager') {
          state.modal.tagFilter = actionEl.getAttribute('data-tag') || '';
        }
        state.selectPopup = null;
        uiCtx.renderSelectPopup();
        uiCtx.renderModal();
        return true;
      }
      if (action === 'char-tm-rename') {
        const oldTag = actionEl.getAttribute('data-tag') || '';
        openPrompt({
          title: `重命名标签 · ${oldTag}`,
          placeholder: '输入新标签名',
          defaultValue: oldTag,
          confirmText: '应用',
          onConfirm: (raw) => {
            const next = String(raw || '').trim();
            if (!next || next === oldTag) return;
            renameTagAcrossAll(collectCharacters(), oldTag, next)
              .then(syncAllCharsAndCatalogs)
              .then(() => {
                if (state.modal?.type === 'characterManager' && state.modal.tagFilter === oldTag) state.modal.tagFilter = next;
                uiCtx.renderSelectPopup();
                uiCtx.renderModal();
                notify('success', `已将标签「${oldTag}」重命名为「${next}」`);
              })
              .catch((err) => { logError('重命名标签失败', err); notify('error', err.message || String(err)); });
          },
        });
        return true;
      }
      if (action === 'char-tm-toggle-batch') {
        const sp = state.selectPopup;
        sp.batchMode = !sp.batchMode;
        if (!sp.batchMode) sp.selected = new Set();
        uiCtx.renderSelectPopup();
        return true;
      }
      if (action === 'char-tm-batch-check') {
        const sp = state.selectPopup;
        const t = actionEl.getAttribute('data-tag') || '';
        if (!(sp.selected instanceof Set)) sp.selected = new Set();
        if (sp.selected.has(t)) sp.selected.delete(t);
        else sp.selected.add(t);
        uiCtx.renderSelectPopup();
        return true;
      }
      if (action === 'char-tm-batch-all') {
        state.selectPopup.selected = new Set(getAllTagsSummary(collectCharacters()).map((x) => x.tag));
        uiCtx.renderSelectPopup();
        return true;
      }
      if (action === 'char-tm-batch-none') {
        state.selectPopup.selected = new Set();
        uiCtx.renderSelectPopup();
        return true;
      }
      if (action === 'char-tm-batch-del') {
        const sp = state.selectPopup;
        const arr = Array.from(sp.selected instanceof Set ? sp.selected : []);
        if (arr.length === 0) return true;
        confirmBySetting('deleteData', {
          title: `批量删除标签 (${arr.length} 个)`,
          message: `确定要删除选中的 ${arr.length} 个标签并从所有角色卡中移除吗？`,
          confirmText: '确认删除',
          confirmClass: 'danger',
          onConfirm: () => {
            withBtnLoading(actionEl, async () => {
              const allChars = collectCharacters();
              for (const tag of arr) await deleteTagAcrossAll(allChars, tag);
              await syncAllCharsAndCatalogs();
              if (state.modal?.type === 'characterManager' && arr.includes(state.modal.tagFilter)) state.modal.tagFilter = '';
              sp.selected = new Set();
              sp.batchMode = false;
              uiCtx.renderSelectPopup();
              uiCtx.renderModal();
              notify('info', `已批量删除 ${arr.length} 个标签`);
            }, '删除中...').catch((err) => { logError('批量删除标签失败', err); notify('error', err.message || String(err)); });
          },
        });
        return true;
      }
      if (action === 'char-tm-del') {
        const tag = actionEl.getAttribute('data-tag') || '';
        confirmBySetting('deleteData', {
          title: `删除标签 · ${tag}`,
          message: `确定要删除标签「${tag}」并从所有角色卡中移除吗？`,
          confirmText: '确认删除',
          confirmClass: 'danger',
          onConfirm: () => {
            deleteTagAcrossAll(collectCharacters(), tag)
              .then(syncAllCharsAndCatalogs)
              .then(() => {
                if (state.modal?.type === 'characterManager' && state.modal.tagFilter === tag) state.modal.tagFilter = '';
                uiCtx.renderSelectPopup();
                uiCtx.renderModal();
                notify('info', `已删除标签「${tag}」`);
              })
              .catch((err) => { logError('删除标签失败', err); notify('error', err.message || String(err)); });
          },
        });
        return true;
      }
    }

    if (state.selectPopup?.type === 'charBatchTags' && state.modal?.type === 'characterManager') {
      const sp = state.selectPopup;
      if (action === 'char-bt-toggle-add' || action === 'char-bt-toggle-rem') {
        const tag = actionEl.getAttribute('data-tag') || '';
        const arrKey = action === 'char-bt-toggle-add' ? 'addTags' : 'remTags';
        const list = Array.isArray(sp[arrKey]) ? sp[arrKey] : (sp[arrKey] = []);
        const idx = list.indexOf(tag);
        if (idx >= 0) list.splice(idx, 1);
        else list.push(tag);
        actionEl.closest('.td-tag-check-item')?.classList.toggle('checked', idx < 0);
        return true;
      }
      if (action === 'char-bt-add-new') {
        const inp = selectLayerEl?.querySelector('#td-char-bt-add-input');
        const names = parseTagsStr(inp?.value || '');
        if (names.length === 0) return true;
        names.forEach((n) => addNativeTag(n));
        sp.addTags = Array.from(new Set([...(sp.addTags || []), ...names]));
        uiCtx.renderSelectPopup();
        return true;
      }
      if (action === 'char-batch-tags-confirm') {
        const pending = parseTagsStr(selectLayerEl?.querySelector('#td-char-bt-add-input')?.value || '');
        pending.forEach((n) => addNativeTag(n));
        const addTags = Array.from(new Set([...(sp.addTags || []), ...pending]));
        const remTags = Array.isArray(sp.remTags) ? sp.remTags : [];
        const targets = collectCharacters().filter((c) => state.modal.selectedAvatars.has(c.avatar));
        withBtnLoading(actionEl, async () => {
          const cnt = await batchUpdateTags(targets, addTags, remTags);
          await syncAllCharsAndCatalogs();
          state.selectPopup = null;
          uiCtx.renderSelectPopup();
          uiCtx.renderModal();
          notify('success', `已更新 ${cnt} 张角色卡的标签`);
        }, '应用中...').catch((err) => { logError('批量更新标签失败', err); notify('error', err.message || String(err)); });
        return true;
      }
    }

    if (state.selectPopup?.type === 'charWbBind') {
      const sp = state.selectPopup;
      if (action === 'char-wbb-toggle-add') {
        const b = actionEl.getAttribute('data-book') || '';
        if (!b) return true;
        sp.additional = Array.isArray(sp.additional) ? sp.additional : [];
        const idx = sp.additional.indexOf(b);
        if (idx >= 0) sp.additional.splice(idx, 1);
        else sp.additional.push(b);
        uiCtx.renderSelectPopup();
        return true;
      }
      if (action === 'char-wbb-save') {
        const nextPri = selectLayerEl?.querySelector('#td-wbb-primary')?.value || '';
        const nextChat = selectLayerEl?.querySelector('#td-wbb-chat')?.value;
        withBtnLoading(actionEl, async () => {
          const wbRes = await rebindCharWorldbooksSafe(sp.avatar, { primary: nextPri || null, additional: sp.additional || [] });
          if (sp.isCurrentInChat && nextChat !== undefined && (nextChat || '') !== (sp.origChatWb || '')) {
            await bindChatWorldbookSafe(nextChat || '');
          }
          await syncAllCharsAndCatalogs();
          state.selectPopup = null;
          uiCtx.renderSelectPopup();
          if (state.modal?.type === 'characterManager') uiCtx.renderModal();
          if (wbRes?.additionalWarning && Array.isArray(sp.additional) && sp.additional.length > 0) {
            notify('warning', wbRes.additionalWarning);
          } else {
            notify('success', `已更新「${sp.name}」的世界书绑定`);
          }
        }, '保存中...').catch((err) => { logError('保存世界书绑定失败', err); notify('error', err.message || String(err)); });
        return true;
      }
    }

    if (state.selectPopup?.type === 'charFmBatchReplace' && state.previewCtx?.type === 'charDetail') {
      const sp = state.selectPopup;
      const pc = state.previewCtx;
      if (action === 'char-fm-br-opt') {
        const opt = actionEl.getAttribute('data-opt');
        if (opt === 'useRegex' || opt === 'caseSensitive') sp[opt] = !sp[opt];
        uiCtx.renderSelectPopup();
        return true;
      }
      if (action === 'char-fm-br-toggle') {
        const idx = Number(actionEl.getAttribute('data-idx'));
        if (sp.excluded.has(idx)) sp.excluded.delete(idx);
        else sp.excluded.add(idx);
        uiCtx.renderSelectPopup();
        return true;
      }
      if (action === 'char-fm-br-exec') {
        const preview = computeFmBatchPreview(pc, sp);
        if (!preview.valid || !preview.regex) return true;
        const active = preview.matches.filter((mt) => !sp.excluded.has(mt.idx));
        if (active.length === 0) return true;
        let replacedHits = 0;
        active.forEach(({ idx }) => {
          const oldTxt = pc.draft.firstMessages[idx] || '';
          pushFmSnapshot(pc, idx, oldTxt, true);
          const r = replaceFmText(oldTxt, preview.regex, sp.replaceText || '', sp.useRegex);
          if (r.count > 0) {
            pc.draft.firstMessages[idx] = r.next;
            pushFmSnapshot(pc, idx, r.next, true);
            replacedHits += r.count;
          }
        });
        state.selectPopup = null;
        uiCtx.renderSelectPopup();
        uiCtx.renderPreviewModal();
        notify('success', `已批量替换 ${active.length} 条开场白（共 ${replacedHits} 处，支持撤销）`);
        return true;
      }
    }

    if (action === 'char-batch-wb-confirm' && state.selectPopup?.type === 'charBatchWb' && state.modal?.type === 'characterManager') {
      const book = selectLayerEl?.querySelector('#td-char-bwb-sel')?.value || '';
      const targets = collectCharacters().filter((c) => state.modal.selectedAvatars.has(c.avatar));
      withBtnLoading(actionEl, async () => {
        const cnt = await batchBindWorldbook(targets, book);
        await syncAllCharsAndCatalogs();
        state.selectPopup = null;
        uiCtx.renderSelectPopup();
        uiCtx.renderModal();
        notify('success', book ? `已为 ${cnt} 张角色卡绑定世界书「${book}」` : `已解绑 ${cnt} 张角色卡的主世界书`);
      }, '应用中...').catch((err) => { logError('批量绑定世界书失败', err); notify('error', err.message || String(err)); });
      return true;
    }

    if (state.modal?.type === 'characterManager') {
      const m = state.modal;
      if (action === 'char-refresh') {
        withBtnLoading(actionEl, () => syncAllCharsAndCatalogs().then(() => {
          uiCtx.renderModal();
          notify('success', '角色卡列表已刷新');
        }).catch((err) => { logError('刷新角色卡列表失败', err); notify('error', err.message || String(err)); }));
        return true;
      }
      if (action === 'char-clear-search') { m.query = ''; uiCtx.renderModal(); return true; }
      if (action === 'char-set-filter') { m.filter = actionEl.getAttribute('data-filter') || 'all'; uiCtx.renderModal(); return true; }
      if (action === 'char-set-tag') { m.tagFilter = actionEl.getAttribute('data-tag') || ''; uiCtx.renderModal(); return true; }
      if (action === 'char-toggle-view') { m.viewMode = m.viewMode === 'grid' ? 'list' : 'grid'; uiCtx.renderModal(); return true; }
      if (action === 'char-open-tag-mgr') { state.selectPopup = { type: 'charTagManager', batchMode: false, selected: new Set() }; uiCtx.renderSelectPopup(); return true; }
      if (action === 'char-open-create') { state.selectPopup = { type: 'charCreate' }; uiCtx.renderSelectPopup(); return true; }
      if (action === 'char-toggle-batch') {
        m.batchMode = !m.batchMode;
        if (!m.batchMode) m.selectedAvatars.clear();
        uiCtx.renderModal();
        return true;
      }
      if (action === 'char-batch-check' || action === 'char-batch-check-tile') {
        e.stopPropagation();
        const av = actionEl.getAttribute('data-avatar') || '';
        if (!av) return true;
        if (m.selectedAvatars.has(av)) m.selectedAvatars.delete(av);
        else m.selectedAvatars.add(av);
        uiCtx.renderModal();
        return true;
      }
      if (action === 'char-batch-all') {
        (m._lastVisibleAvatars || []).forEach((av) => m.selectedAvatars.add(av));
        uiCtx.renderModal();
        return true;
      }
      if (action === 'char-batch-none') { m.selectedAvatars.clear(); uiCtx.renderModal(); return true; }
      if (action === 'char-batch-fav') {
        const val = actionEl.getAttribute('data-val') === '1';
        const targets = collectCharacters().filter((c) => m.selectedAvatars.has(c.avatar));
        withBtnLoading(actionEl, async () => {
          const cnt = await batchToggleFav(targets, val);
          await syncAllCharsAndCatalogs();
          uiCtx.renderModal();
          notify('success', `已${val ? '收藏' : '取消收藏'} ${cnt} 张角色卡`);
        }).catch((err) => { logError('批量收藏操作失败', err); notify('error', err.message || String(err)); });
        return true;
      }
      if (action === 'char-batch-tags') { state.selectPopup = { type: 'charBatchTags', count: m.selectedAvatars.size }; uiCtx.renderSelectPopup(); return true; }
      if (action === 'char-batch-wb') { state.selectPopup = { type: 'charBatchWb', count: m.selectedAvatars.size }; uiCtx.renderSelectPopup(); return true; }
      if (action === 'char-batch-export') {
        const targets = collectCharacters().filter((c) => m.selectedAvatars.has(c.avatar));
        withBtnLoading(actionEl, () => exportCharactersBundle(targets)
          .then(() => notify('success', `已打包导出 ${targets.length} 张角色卡`))
          .catch((err) => { logError('打包导出角色卡失败', err); notify('error', err.message || String(err)); }), '打包中...');
        return true;
      }
      if (action === 'char-batch-del') {
        const targets = collectCharacters().filter((c) => m.selectedAvatars.has(c.avatar));
        if (targets.length === 0) return true;
        const doBatchDel = (delChats) => {
          withBtnLoading(actionEl, async () => {
            for (const c of targets) await callTH('deleteCharacter', c.avatar, { delete_chats: delChats });
            m.selectedAvatars.clear();
            m.batchMode = false;
            await syncAllCharsAndCatalogs();
            uiCtx.renderModal();
            notify('info', `已删除 ${targets.length} 张角色卡`);
          }, '删除中...').catch((err) => { logError('批量删除角色卡失败', err); notify('error', err.message || String(err)); });
        };
        confirmBySetting('deleteData', {
          title: `批量删除角色卡 (${targets.length} 张)`,
          message: `确定要删除选中的 ${targets.length} 张角色卡吗？此操作不可撤销。`,
          confirmText: '仅删卡片',
          confirmClass: 'warn',
          extraButton: { text: '连同聊天删除', className: 'danger', onClick: () => doBatchDel(true) },
          onConfirm: () => doBatchDel(false),
        });
        return true;
      }
      if (action === 'char-toggle-fav') {
        e.stopPropagation();
        const avatar = actionEl.getAttribute('data-avatar') || '';
        const item = collectCharacters().find((c) => c.avatar === avatar);
        if (!item) return true;
        const nextFav = !item.fav;
        withBtnLoading(actionEl, () => setCharacterFav(avatar, nextFav)
          .then(() => {
            invalidateCharsCache();
            uiCtx.renderModal();
            notify('success', nextFav ? `已收藏「${item.name}」` : `已取消收藏「${item.name}」`);
          })
          .catch((err) => { logError('切换收藏状态失败', err); notify('error', err.message || String(err)); }));
        return true;
      }
      if (action === 'char-enter-chat') {
        const avatar = actionEl.getAttribute('data-avatar') || '';
        const targetItem = collectCharacters().find((c) => c.avatar === avatar);
        const doEnter = () => {
          uiCtx.setPanelOpen(false, true);
          openCharByAvatar(avatar)
            .then(() => syncNativeWorldInfoUi(targetItem?.worldbook || ''))
            .then(() => refreshAllCatalogs())
            .then(() => {
              setTimeout(() => {
                syncNativeWorldInfoUi(targetItem?.worldbook || '')
                  .then(() => refreshAllCatalogs())
                  .catch(() => {});
              }, 500);
              notify('success', `已切换角色卡${targetItem?.name ? `「${targetItem.name}」` : ''}`);
            })
            .catch((err) => { logError('切换角色卡失败', err); notify('error', err.message || String(err)); });
        };
        if (state.previewCtx?.type === 'charDetail') {
          charactersUiModule.confirmClosePreview(doEnter);
        } else {
          doEnter();
        }
        return true;
      }
      if (action === 'char-open-wb-bind') {
        e.stopPropagation();
        const avatar = actionEl.getAttribute('data-avatar') || '';
        const item = collectCharacters().find((c) => c.avatar === avatar);
        if (!item) return true;
        const bindings = getCharWorldbookBindings(avatar);
        const curAvatar = hasTH('getCurrentCharacterId') ? (callTH('getCurrentCharacterId') || '') : '';
        const isCurrentInChat = !!(curAvatar && curAvatar === avatar && isInActiveChat());
        let chatWb = '';
        if (isCurrentInChat && hasTH('getChatWorldbookName')) {
          try { chatWb = callTH('getChatWorldbookName', 'current') || ''; } catch (err) {}
        }
        state.selectPopup = {
          type: 'charWbBind',
          avatar,
          name: item.name,
          primary: bindings.primary || item.worldbook || '',
          additional: bindings.additional.slice(),
          isCurrentInChat,
          chatWb,
          origChatWb: chatWb,
        };
        uiCtx.renderSelectPopup();
        return true;
      }
      if (action === 'char-open-detail') {
        const avatar = actionEl.getAttribute('data-avatar') || '';
        const item = collectCharacters().find((c) => c.avatar === avatar);
        if (!item) return true;
        withBtnLoading(actionEl, async () => {
          let thChar = null;
          if (hasTH('getCharacter')) {
            try { thChar = await callTH('getCharacter', avatar); } catch (err) { logWarn('读取角色卡详情失败', err); }
          }
          const raw = item.raw || {};
          const v2 = raw.data || {};
          const dp = v2.extensions?.depth_prompt || {};
          const firstMessages = Array.isArray(thChar?.first_messages) && thChar.first_messages.length > 0
            ? thChar.first_messages.slice()
            : [String(raw.first_mes || v2.first_mes || ''), ...(Array.isArray(v2.alternate_greetings) ? v2.alternate_greetings.map(String) : [])];
          if (firstMessages.length === 0) firstMessages.push('');
          const extOverview = await loadCharacterExtensionOverview(avatar);
          const curAvatar = hasTH('getCurrentCharacterId') ? (callTH('getCurrentCharacterId') || '') : '';
          const isCurrentInChat = !!(curAvatar && curAvatar === avatar && isInActiveChat());
          let chatWorldbook = '';
          if (isCurrentInChat && hasTH('getChatWorldbookName')) {
            try { chatWorldbook = callTH('getChatWorldbookName', 'current') || ''; } catch (e) {}
          }
          const wbBindings = getCharWorldbookBindings(avatar);

          const initialDraft = {
            name: item.name,
            fav: item.fav,
            creator: thChar?.creator ?? item.creator,
            version: thChar?.version ?? item.version,
            worldbook: wbBindings.primary || thChar?.worldbook || item.worldbook || '',
            origWorldbook: wbBindings.primary || thChar?.worldbook || item.worldbook || '',
            additionalWorldbooks: wbBindings.additional.slice(),
            origAdditionalWorldbooks: wbBindings.additional.slice(),
            chatWorldbook,
            origChatWorldbook: chatWorldbook,
            tags: item.tags.slice(),
            creatorNotes: thChar?.creator_notes ?? item.creatorNotes,
            description: thChar?.description ?? item.desc,
            personality: item.personality,
            scenario: item.scenario,
            mesExample: item.mesExample,
            systemPrompt: String(v2.system_prompt || ''),
            postHistoryInstructions: String(v2.post_history_instructions || ''),
            depthPrompt: {
              depth: Number(dp.depth ?? 4),
              role: String(dp.role || 'system'),
              prompt: String(dp.prompt || ''),
            },
            firstMessages,
          };
          state.previewKey = null;
          state.snapshotDetailId = null;
          state.previewCtx = {
            type: 'charDetail',
            avatar,
            thumbUrl: item.thumbUrl,
            isCurrentInChat,
            pendingAvatarBlob: null,
            pendingAvatarUrl: '',
            extOverview,
            tab: 'basic',
            draft: initialDraft,
            origSnapshot: JSON.stringify(initialDraft),
          };
          uiCtx.renderPreviewModal();
        }, '读取中...');
        return true;
      }
      if (action === 'char-open-chats') {
        const avatar = actionEl.getAttribute('data-avatar') || '';
        const item = collectCharacters().find((c) => c.avatar === avatar);
        if (!item) return true;
        state.previewKey = null;
        state.snapshotDetailId = null;
        state.previewCtx = { type: 'charChats', avatar, name: item.name, query: '', loading: true, chats: [] };
        uiCtx.renderPreviewModal();
        if (hasTH('getChatHistoryBrief')) {
          callTH('getChatHistoryBrief', avatar, true)
            .then((arr) => {
              if (state.previewCtx?.type === 'charChats' && state.previewCtx.avatar === avatar) {
                state.previewCtx.loading = false;
                state.previewCtx.chats = Array.isArray(arr) ? arr : [];
                uiCtx.renderPreviewModal();
              }
            })
            .catch((err) => {
              logWarn('读取角色历史对话失败', err);
              if (state.previewCtx?.type === 'charChats' && state.previewCtx.avatar === avatar) {
                state.previewCtx.loading = false;
                state.previewCtx.chats = [];
                uiCtx.renderPreviewModal();
              }
            });
        } else {
          state.previewCtx.loading = false;
          uiCtx.renderPreviewModal();
        }
        return true;
      }
      if (action === 'char-dup') {
        const avatar = actionEl.getAttribute('data-avatar') || '';
        const item = collectCharacters().find((c) => c.avatar === avatar);
        if (!item) return true;
        openPrompt({
          title: `复制角色卡 · ${item.name}`,
          placeholder: '请输入副本名称',
          defaultValue: `${item.name} (副本)`,
          confirmText: '复制',
          onConfirm: (rawName) => {
            const newName = String(rawName || '').trim();
            if (!newName) return;
            withBtnLoading(actionEl, async () => {
              const src = hasTH('getCharacter') ? await callTH('getCharacter', avatar) : null;
              await callTH('createCharacter', newName, {
                version: src?.version ?? item.version,
                creator: src?.creator ?? item.creator,
                creator_notes: src?.creator_notes ?? item.creatorNotes,
                worldbook: src?.worldbook ?? (item.worldbook || null),
                description: src?.description ?? item.desc,
                first_messages: Array.isArray(src?.first_messages) ? src.first_messages.slice() : [String(item.raw?.first_mes || '')],
                extensions: src?.extensions ? JSON.parse(JSON.stringify(src.extensions)) : undefined,
              });
              await syncAllCharsAndCatalogs();
              uiCtx.renderModal();
              notify('success', `已复制角色卡「${newName}」`);
            }).catch((err) => { logError('复制角色卡失败', err); notify('error', err.message || String(err)); });
          },
        });
        return true;
      }
      if (action === 'char-export') {
        const avatar = actionEl.getAttribute('data-avatar') || '';
        const item = collectCharacters().find((c) => c.avatar === avatar);
        if (!item) return true;
        withBtnLoading(actionEl, () => exportSingleCharacter(item)
          .then(() => notify('success', `已导出角色卡「${item.name}」`))
          .catch((err) => { logError('导出角色卡失败', err); notify('error', err.message || String(err)); }));
        return true;
      }
      if (action === 'char-del') {
        const avatar = actionEl.getAttribute('data-avatar') || '';
        const name = actionEl.getAttribute('data-name') || avatar;
        confirmBySetting('deleteData', {
          title: `删除角色卡 · ${name}`,
          message: `确定要删除角色卡「${name}」吗？\n你可以选择仅删除卡片（保留聊天记录）或连同聊天记录一起删除。`,
          confirmText: '仅删卡片',
          confirmClass: 'warn',
          extraButton: {
            text: '连同聊天删除',
            className: 'danger',
            onClick: () => {
              callTH('deleteCharacter', avatar, { delete_chats: true })
                .then(syncAllCharsAndCatalogs)
                .then(() => { uiCtx.renderModal(); notify('info', `已删除角色卡「${name}」及聊天记录`); })
                .catch((err) => { logError('删除角色卡失败', err); notify('error', err.message || String(err)); });
            },
          },
          onConfirm: () => {
            callTH('deleteCharacter', avatar, { delete_chats: false })
              .then(syncAllCharsAndCatalogs)
              .then(() => { uiCtx.renderModal(); notify('info', `已删除角色卡「${name}」`); })
              .catch((err) => { logError('删除角色卡失败', err); notify('error', err.message || String(err)); });
          },
        });
        return true;
      }
    }

    if (state.previewCtx?.type === 'charChats') {
      const pc = state.previewCtx;
      if (action === 'char-switch-chat') {
        const avatar = actionEl.getAttribute('data-avatar') || '';
        const fname = actionEl.getAttribute('data-file') || '';
        if (!fname) return true;
        const st = getST();
        withBtnLoading(actionEl, async () => {
          const curAvatar = hasTH('getCurrentCharacterId') ? (callTH('getCurrentCharacterId') || '') : '';
          if (avatar && avatar !== curAvatar) await openCharByAvatar(avatar);
          const chatName = fname.replace(/\.jsonl$/i, '');
          if (typeof st?.openCharacterChat === 'function') await st.openCharacterChat(chatName);
          else throw new Error('当前酒馆版本不支持 openCharacterChat 接口');
          state.previewCtx = null;
          uiCtx.setPanelOpen(false, true);
          notify('success', `已打开对话：${chatName}`);
        }, '打开中...').catch((err) => { logError('打开历史对话失败', err); notify('error', err.message || String(err)); });
        return true;
      }
      if (action === 'char-open-chat-snapshots') {
        state.previewCtx = null;
        state.modal = {
          type: 'snapshots',
          kind: 'chat',
          targetBook: '',
          createMode: 'full',
          filter: 'all',
          search: pc.name || '',
          draftName: '',
          draftNote: '',
          createOpen: false,
          expandedCardId: null,
          compareBaseId: null,
        };
        uiCtx.renderPreviewModal();
        uiCtx.renderModal();
        return true;
      }
      if (action === 'char-snap-chat') {
        const avatar = actionEl.getAttribute('data-avatar') || pc.avatar || '';
        const fname = actionEl.getAttribute('data-file') || '';
        if (!fname) return true;
        const label = fname.replace(/\.jsonl$/i, '');
        const chatEntry = (pc.chats || []).find((c) => String(c.file_name || c.name || '') === fname) || { file_name: fname };
        openPrompt({
          title: '创建聊天记录快照',
          message: `为对话「${label}」创建完整快照（留空自动命名）：`,
          placeholder: `${pc.name} · ${label}`,
          defaultValue: '',
          confirmText: '保存快照',
          confirmClass: 'primary',
          onConfirm: (rawName) => {
            const customName = String(rawName || '').trim();
            withBtnLoading(actionEl, async () => {
              const loaded = await loadCharacterChatMessages(avatar, chatEntry, pc.name || '');
              const snap = await captureHistoryChatSnapshotData(
                {
                  charId: avatar,
                  charName: pc.name || '',
                  chatId: loaded.chatId,
                  chatMetadata: loaded.chatMetadata,
                },
                loaded.messages,
                customName,
              );
              state.store.snapshots = state.store.snapshots || [];
              state.store.snapshots.unshift(snap);
              saveStore(state.store);
              uiCtx.renderPreviewModal();
              uiCtx.renderMain();
              notify('success', `已保存聊天快照「${snap.name}」（${snap.stats?.msgCount ?? 0} 楼）`);
            }, '保存中...').catch((err) => {
              logError('创建历史对话快照失败', err);
              notify('error', err.message || String(err));
            });
          },
        });
        return true;
      }
      if (action === 'char-del-chat') {
        const avatar = actionEl.getAttribute('data-avatar') || pc.avatar || '';
        const fname = actionEl.getAttribute('data-file') || '';
        if (!fname) return true;
        const label = fname.replace(/\.jsonl$/i, '');
        confirmBySetting('deleteData', {
          title: '删除历史对话确认',
          message: `确定要永久删除对话「${label}」吗？此操作不可撤销。`,
          confirmText: '确认删除',
          confirmClass: 'danger',
          onConfirm: () => {
            deleteCharacterChat(avatar, fname)
              .then(({ isCurrentChat } = {}) => {
                pc.chats = (pc.chats || []).filter((c) => String(c.file_name || c.name || '') !== fname);
                uiCtx.renderPreviewModal();
                notify('info', isCurrentChat ? `已删除当前对话「${label}」并清空聊天窗口` : `已删除对话「${label}」`);
              })
              .catch((err) => { logError('删除历史对话失败', err); notify('error', err.message || String(err)); });
          },
        });
        return true;
      }
    }

    if (state.previewCtx?.type === 'charDetail') {
      const pc = state.previewCtx;
      if (action === 'char-trigger-avatar') {
        previewLayerEl?.querySelector('#td-cd-avatar-input')?.click();
        return true;
      }
      if (action === 'char-det-tab') {
        syncDetailDraftFromDom(pc, previewLayerEl);
        pc.tab = actionEl.getAttribute('data-tab') || 'basic';
        uiCtx.renderPreviewModal();
        return true;
      }
      if (action === 'char-det-toggle-tag') {
        const t = actionEl.getAttribute('data-tag') || '';
        if (!t) return true;
        pc.draft.tags = Array.isArray(pc.draft.tags) ? pc.draft.tags : [];
        const idx = pc.draft.tags.indexOf(t);
        if (idx >= 0) pc.draft.tags.splice(idx, 1);
        else pc.draft.tags.push(t);
        actionEl.closest('.td-tag-check-item')?.classList.toggle('checked', idx < 0);
        return true;
      }
      if (action === 'char-det-add-tag') {
        syncDetailDraftFromDom(pc, previewLayerEl);
        const inp = previewLayerEl?.querySelector('#td-cd-tag-add-input');
        const added = parseTagsStr(inp?.value || '');
        if (added.length === 0) return true;
        added.forEach((n) => addNativeTag(n));
        pc.draft.tags = Array.from(new Set([...(pc.draft.tags || []), ...added]));
        uiCtx.renderPreviewModal();
        return true;
      }
      if (action === 'char-det-add-add-wb') {
        syncDetailDraftFromDom(pc, previewLayerEl);
        const book = previewLayerEl?.querySelector('#td-cd-add-wb-sel')?.value || '';
        if (!book) return true;
        pc.draft.additionalWorldbooks = Array.from(new Set([...(pc.draft.additionalWorldbooks || []), book]));
        uiCtx.renderPreviewModal();
        return true;
      }
      if (action === 'char-det-del-add-wb') {
        syncDetailDraftFromDom(pc, previewLayerEl);
        const book = actionEl.getAttribute('data-book') || '';
        confirmBySetting('unbindAndRemove', {
          title: '移除附加世界书确认',
          message: `确定要移除附加世界书「${book}」吗？（需点击「保存修改」生效）`,
          confirmText: '确认移除',
          confirmClass: 'warn',
          onConfirm: () => {
            pc.draft.additionalWorldbooks = (pc.draft.additionalWorldbooks || []).filter((x) => x !== book);
            uiCtx.renderPreviewModal();
          },
        });
        return true;
      }
      if (action === 'char-fm-open-batch-replace') {
        syncDetailDraftFromDom(pc, previewLayerEl);
        state.selectPopup = {
          type: 'charFmBatchReplace',
          findText: '',
          replaceText: '',
          useRegex: false,
          caseSensitive: true,
          excluded: new Set(),
        };
        uiCtx.renderSelectPopup();
        return true;
      }
      if (action === 'char-fm-undo' || action === 'char-fm-redo') {
        const idx = Number(actionEl.getAttribute('data-idx'));
        if (Number.isNaN(idx) || idx < 0 || !pc.draft.firstMessages || idx >= pc.draft.firstMessages.length) return true;
        const ta = previewLayerEl?.querySelector(`textarea[data-role='char-fm-fs-ta'][data-idx='${idx}'], textarea[id='td-cd-fm-${idx}']`);
        if (action === 'char-fm-undo' && ta) {
          pushFmSnapshot(pc, idx, ta.value, true);
        }
        const hist = getFmHist(pc, idx);
        const nextIndex = action === 'char-fm-undo' ? hist.index - 1 : hist.index + 1;
        if (nextIndex >= 0 && nextIndex < hist.stack.length) {
          hist.index = nextIndex;
          const nextVal = hist.stack[nextIndex];
          pc.draft.firstMessages[idx] = nextVal;
          if (ta) ta.value = nextVal;
          const lenEl = previewLayerEl?.querySelector(`[data-role='char-fm-fs-len'], [data-role='char-fm-len'][data-idx='${idx}']`);
          if (lenEl) {
            lenEl.textContent = lenEl.getAttribute('data-role') === 'char-fm-fs-len' ? `${nextVal.length}字` : `${nextVal.length} 字`;
          }
          syncFmHistoryButtonsDom(pc, idx);
        }
        return true;
      }
      if (action === 'char-fm-add') {
        syncDetailDraftFromDom(pc, previewLayerEl);
        pc.draft.firstMessages.push('');
        ensureFmHistories(pc).push({ stack: [''], index: 0 });
        uiCtx.renderPreviewModal();
        return true;
      }
      if (action === 'char-fm-del') {
        syncDetailDraftFromDom(pc, previewLayerEl);
        const idx = Number(actionEl.getAttribute('data-idx'));
        if (pc.draft.firstMessages.length > 1 && idx >= 0 && idx < pc.draft.firstMessages.length) {
          const label = idx === 0 ? '默认开场白' : `备选开场白 #${idx}`;
          confirmBySetting('deleteData', {
            title: '删除开场白确认',
            message: `确定要删除「${label}」吗？（需点击「保存修改」生效）`,
            confirmText: '确认删除',
            onConfirm: () => {
              pc.draft.firstMessages.splice(idx, 1);
              ensureFmHistories(pc).splice(idx, 1);
              uiCtx.renderPreviewModal();
            },
          });
        }
        return true;
      }
      if (action === 'char-fm-set-default') {
        syncDetailDraftFromDom(pc, previewLayerEl);
        const idx = Number(actionEl.getAttribute('data-idx'));
        if (idx > 0 && idx < pc.draft.firstMessages.length) {
          const [picked] = pc.draft.firstMessages.splice(idx, 1);
          pc.draft.firstMessages.unshift(picked);
          const hArr = ensureFmHistories(pc);
          const [hPicked] = hArr.splice(idx, 1);
          hArr.unshift(hPicked);
          uiCtx.renderPreviewModal();
          notify('info', '已设为默认开场白（记得点击「保存修改」）');
        }
        return true;
      }
      if (action === 'char-fm-move') {
        syncDetailDraftFromDom(pc, previewLayerEl);
        const idx = Number(actionEl.getAttribute('data-idx'));
        const dir = Number(actionEl.getAttribute('data-dir')) || 0;
        const target = idx + dir;
        const arr = pc.draft.firstMessages;
        if (idx >= 0 && idx < arr.length && target >= 0 && target < arr.length) {
          [arr[idx], arr[target]] = [arr[target], arr[idx]];
          const hArr = ensureFmHistories(pc);
          [hArr[idx], hArr[target]] = [hArr[target], hArr[idx]];
          uiCtx.renderPreviewModal();
        }
        return true;
      }
      if (action === 'char-fm-fullscreen') {
        syncDetailDraftFromDom(pc, previewLayerEl);
        const idx = Number(actionEl.getAttribute('data-idx'));
        if (!Number.isNaN(idx) && idx >= 0 && idx < pc.draft.firstMessages.length) {
          pushFmSnapshot(pc, idx, pc.draft.firstMessages[idx] || '', true);
          pc.fmFsIdx = idx;
          uiCtx.renderPreviewModal();
        }
        return true;
      }
      if (action === 'char-fm-fs-exit') {
        syncDetailDraftFromDom(pc, previewLayerEl);
        if (typeof pc.fmFsIdx === 'number' && pc.fmFsIdx >= 0) {
          pushFmSnapshot(pc, pc.fmFsIdx, pc.draft.firstMessages[pc.fmFsIdx] || '', true);
        }
        pc.fmFsIdx = -1;
        uiCtx.renderPreviewModal();
        return true;
      }
      if (action === 'char-fm-fs-step') {
        syncDetailDraftFromDom(pc, previewLayerEl);
        if (typeof pc.fmFsIdx === 'number' && pc.fmFsIdx >= 0) {
          pushFmSnapshot(pc, pc.fmFsIdx, pc.draft.firstMessages[pc.fmFsIdx] || '', true);
        }
        const dir = Number(actionEl.getAttribute('data-dir')) || 0;
        const nextIdx = (typeof pc.fmFsIdx === 'number' ? pc.fmFsIdx : 0) + dir;
        if (nextIdx >= 0 && nextIdx < pc.draft.firstMessages.length) {
          pc.fmFsIdx = nextIdx;
          uiCtx.renderPreviewModal();
        }
        return true;
      }
      if (action === 'char-fm-copy') {
        syncDetailDraftFromDom(pc, previewLayerEl);
        const txt = pc.draft.firstMessages[Number(actionEl.getAttribute('data-idx'))] || '';
        copyToClipboard(txt).then(() => notify('success', '开场白已复制')).catch(() => notify('error', '复制失败'));
        return true;
      }
      if (action === 'char-save-detail') {
        syncDetailDraftFromDom(pc, previewLayerEl);
        const pendingTagInput = previewLayerEl?.querySelector('#td-cd-tag-add-input');
        if (pendingTagInput && pendingTagInput.value.trim()) {
          const extra = parseTagsStr(pendingTagInput.value);
          pc.draft.tags = Array.from(new Set([...(pc.draft.tags || []), ...extra]));
        }
        const d = pc.draft;
        const cleanName = String(d.name || '').trim();
        if (!cleanName) { notify('warning', '角色名称不能为空'); return true; }
        const finalTags = Array.isArray(d.tags) ? d.tags.slice() : [];

        withBtnLoading(actionEl, async () => {
          if (hasTH('updateCharacterWith')) {
            await callTH('updateCharacterWith', pc.avatar, (ch) => {
              ch.version = String(d.version || '');
              ch.creator = String(d.creator || '');
              ch.creator_notes = String(d.creatorNotes || '');
              ch.worldbook = d.worldbook ? String(d.worldbook) : null;
              ch.description = String(d.description || '');
              ch.first_messages = Array.isArray(d.firstMessages) && d.firstMessages.length > 0 ? d.firstMessages.slice() : [''];
              if (pc.pendingAvatarBlob) ch.avatar = pc.pendingAvatarBlob;
              return ch;
            });
          }
          await mergeCharAttributes({
            avatar: pc.avatar,
            name: cleanName,
            fav: String(!!d.fav),
            personality: String(d.personality || ''),
            scenario: String(d.scenario || ''),
            mes_example: String(d.mesExample || ''),
            tags: finalTags,
            data: {
              tags: finalTags,
              system_prompt: String(d.systemPrompt || ''),
              post_history_instructions: String(d.postHistoryInstructions || ''),
              extensions: {
                fav: !!d.fav,
                depth_prompt: {
                  depth: Math.max(0, Number(d.depthPrompt?.depth) || 0),
                  role: d.depthPrompt?.role || 'system',
                  prompt: String(d.depthPrompt?.prompt || ''),
                },
              },
            },
          });
          const nextPri = d.worldbook || '';
          const nextAdd = Array.isArray(d.additionalWorldbooks) ? d.additionalWorldbooks : [];
          const origPri = d.origWorldbook || '';
          const origAdd = Array.isArray(d.origAdditionalWorldbooks) ? d.origAdditionalWorldbooks : [];
          const wbChanged = nextPri !== origPri;
          const addWbChanged = JSON.stringify(nextAdd.slice().sort()) !== JSON.stringify(origAdd.slice().sort());
          if (wbChanged || addWbChanged) {
            const wbRes = await rebindCharWorldbooksSafe(pc.avatar, {
              primary: nextPri || null,
              additional: nextAdd,
            });
            d.origWorldbook = nextPri;
            d.origAdditionalWorldbooks = nextAdd.slice();
            if (addWbChanged && wbRes?.additionalWarning) {
              notify('warning', wbRes.additionalWarning);
            }
          }
          if (pc.isCurrentInChat && (d.chatWorldbook || '') !== (d.origChatWorldbook || '')) {
            await bindChatWorldbookSafe(d.chatWorldbook || '');
            d.origChatWorldbook = d.chatWorldbook || '';
          }
          syncCharacterMetaLocal(pc.avatar, { fav: !!d.fav, tags: finalTags });
          if (pc.pendingAvatarUrl) {
            try { URL.revokeObjectURL(pc.pendingAvatarUrl); } catch (err) {}
          }
          await syncAllCharsAndCatalogs();
          state.previewCtx = null;
          uiCtx.renderPreviewModal();
          uiCtx.renderModal();
          notify('success', `已保存角色卡「${cleanName}」`);
        }, '保存中...').catch((err) => { logError('保存角色卡失败', err); notify('error', err.message || String(err)); });
        return true;
      }
    }

    return false;
  },

  handleInput(e) {
    const target = e.target;
    if (!target) return false;
    if (target.id === 'td-char-search' && state.modal?.type === 'characterManager') {
      state.modal.query = target.value;
      scheduleCharRender();
      return true;
    }
    if (target.id === 'td-char-chat-search' && state.previewCtx?.type === 'charChats') {
      state.previewCtx.query = target.value;
      if (charChatSearchTimer) clearTimeout(charChatSearchTimer);
      charChatSearchTimer = setTimeout(() => {
        charChatSearchTimer = null;
        uiCtx.renderPreviewModal();
      }, 120);
      return true;
    }
    if ((target.id === 'td-cfm-br-find' || target.id === 'td-cfm-br-replace') && state.selectPopup?.type === 'charFmBatchReplace') {
      if (target.id === 'td-cfm-br-find') state.selectPopup.findText = target.value;
      else state.selectPopup.replaceText = target.value;
      if (!e.isComposing) scheduleFmBrRender(target.id);
      return true;
    }
    if ((target.getAttribute('data-role') === 'char-fm-fs-ta' || target.id?.startsWith('td-cd-fm-')) && state.previewCtx?.type === 'charDetail') {
      const pc = state.previewCtx;
      const isFs = target.getAttribute('data-role') === 'char-fm-fs-ta';
      const idx = isFs ? Number(target.getAttribute('data-idx')) : Number(target.id.slice(9));
      if (!Number.isNaN(idx) && pc.draft?.firstMessages) {
        pc.draft.firstMessages[idx] = target.value;
        const lenEl = uiCtx.getPreviewLayer()?.querySelector(isFs ? "[data-role='char-fm-fs-len']" : `[data-role='char-fm-len'][data-idx='${idx}']`);
        if (lenEl) lenEl.textContent = isFs ? `${target.value.length}字` : `${target.value.length} 字`;
        const isLarge = e.inputType === 'insertFromPaste' || e.inputType === 'deleteByCut';
        if (isLarge) pushFmSnapshot(pc, idx, target.value, true);
        else scheduleFmSnapshot(pc, idx, target.value);
      }
      return true;
    }
    return false;
  },

  handleChange(e) {
    const target = e.target;
    if (!target) return false;
    if (target.id === 'td-char-sort' && state.modal?.type === 'characterManager') {
      state.modal.sortMode = target.value || 'default';
      uiCtx.renderModal();
      return true;
    }
    if ((target.id === 'td-wbb-primary' || target.id === 'td-wbb-chat') && state.selectPopup?.type === 'charWbBind') {
      const sp = state.selectPopup;
      if (target.id === 'td-wbb-primary') {
        sp.primary = target.value || '';
        if (sp.primary && Array.isArray(sp.additional)) {
          sp.additional = sp.additional.filter((b) => b !== sp.primary);
        }
        uiCtx.renderSelectPopup();
      } else {
        sp.chatWb = target.value || '';
      }
      return true;
    }
    if ((target.id === 'td-cd-worldbook' || target.id === 'td-cd-chat-wb') && state.previewCtx?.type === 'charDetail') {
      syncDetailDraftFromDom(state.previewCtx, uiCtx.getPreviewLayer());
      uiCtx.renderPreviewModal();
      return true;
    }
    if (target.id === 'td-char-import-input') {
      const file = target.files?.[0];
      target.value = '';
      if (!file) return true;
      const importBtn = uiCtx.getSelectLayer()?.querySelector("[data-action='char-trigger-import']");
      withBtnLoading(importBtn, async () => {
        await importCharacterFile(file);
        await syncNativeWorldInfoUi('');
        await syncAllCharsAndCatalogs();
        state.selectPopup = null;
        uiCtx.renderSelectPopup();
        uiCtx.renderModal();
        notify('success', `已导入角色卡「${file.name}」`);
      }, '导入中...').catch((err) => { logError('导入角色卡失败', err); notify('error', err.message || String(err)); });
      return true;
    }
    if (target.id === 'td-cd-avatar-input' && state.previewCtx?.type === 'charDetail') {
      const file = target.files?.[0];
      target.value = '';
      if (!file) return true;
      const pc = state.previewCtx;
      if (pc.pendingAvatarUrl) {
        try { URL.revokeObjectURL(pc.pendingAvatarUrl); } catch (err) {}
      }
      pc.pendingAvatarBlob = file;
      pc.pendingAvatarUrl = URL.createObjectURL(file);
      syncDetailDraftFromDom(pc, uiCtx.getPreviewLayer());
      uiCtx.renderPreviewModal();
      notify('info', '已选择新头像，点击「保存修改」生效');
      return true;
    }
    return false;
  },
};
