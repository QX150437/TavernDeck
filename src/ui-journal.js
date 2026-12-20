import {
  escapeHtml, formatTime, genId, getST, getTH, hasTH, callTH,
  notify, copyToClipboard, logWarn, logError,
} from './utils.js';
import { state, saveStore } from './store.js';
import { isInActiveChat } from './worldbook-manager.js';
import { ICONS, uiCtx, openConfirm, withBtnLoading } from './ui-common.js';

const NOTE_TAGS = ['约定', '生日', '喜好', '设定', '重要', '待办'];
const EXTRA_BLOCK_RE = /<(think|thinking|thought|UpdateVariable|status|status_bar|statusbar|state|mini_theater|theater|剧场|小剧场|状态栏|details)\b[^>]*>[\s\S]*?<\/\1>/gi;

let journalSearchTimer = null;
let selQuickBarEl = null;
let selChangeTimer = null;
let selListenersBound = false;
let pendingSelectionInfo = null;

function scheduleJournalModalRender() {
  if (journalSearchTimer) clearTimeout(journalSearchTimer);
  journalSearchTimer = setTimeout(() => {
    journalSearchTimer = null;
    uiCtx.renderModal();
  }, 120);
}

function getCurrentChatMeta() {
  const st = getST();
  const charName = hasTH('getCurrentCharacterName') ? (callTH('getCurrentCharacterName') || '') : '';
  let charId = '';
  try {
    if (hasTH('getCurrentCharacterId')) charId = String(callTH('getCurrentCharacterId') || '');
  } catch (e) {}
  if (!charId) charId = charName || '';
  const chatId = String(st?.getCurrentChatId?.() || st?.chatId || '').trim();
  const inChat = isInActiveChat();
  return { inChat, charName, charId, chatId };
}

function ensureFavoritesStore() {
  state.store.extensions = state.store.extensions || {};
  if (!Array.isArray(state.store.extensions.favorites)) {
    state.store.extensions.favorites = [];
  }
  return state.store.extensions.favorites;
}

function ensureNotesStore() {
  state.store.extensions = state.store.extensions || {};
  if (!Array.isArray(state.store.extensions.notes)) {
    state.store.extensions.notes = [];
  }
  return state.store.extensions.notes;
}

function extractCleanBody(raw) {
  const src = String(raw || '');
  if (!src) return '';
  const stripped = src
    .replace(EXTRA_BLOCK_RE, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return stripped;
}

function hasExtraBlocks(raw) {
  const src = String(raw || '');
  if (!src) return false;
  EXTRA_BLOCK_RE.lastIndex = 0;
  return EXTRA_BLOCK_RE.test(src);
}

function sanitizeRenderHtml(rawHtml) {
  const str = String(rawHtml ?? '');
  if (!str) return '';
  try {
    const parser = new DOMParser();
    const doc = parser.parseFromString(`<div>${str}</div>`, 'text/html');
    const root = doc.body.firstElementChild;
    if (!root) return escapeHtml(str).replace(/\n/g, '<br>');
    const walk = (node) => {
      Array.from(node.childNodes).forEach((child) => {
        if (child.nodeType !== 1) return;
        const tag = child.tagName;
        if (['SCRIPT', 'IFRAME', 'OBJECT', 'EMBED', 'FRAME', 'FRAMESET', 'BASE', 'META', 'LINK'].includes(tag)) {
          child.remove();
          return;
        }
        Array.from(child.attributes).forEach((attr) => {
          const name = attr.name.toLowerCase();
          if (name.startsWith('on') || ((name === 'href' || name === 'src' || name === 'action') && /^\s*javascript:/i.test(attr.value))) {
            child.removeAttribute(attr.name);
          }
        });
        walk(child);
      });
    };
    walk(root);
    return root.innerHTML;
  } catch (e) {
    return escapeHtml(str).replace(/\n/g, '<br>');
  }
}

function isMobileSelectionViewport() {
  if (typeof window === 'undefined') return false;
  try {
    if (getST()?.isMobile?.()) return true;
  } catch (e) {}
  if (window.innerWidth <= 768) return true;
  try {
    if (window.matchMedia?.('(pointer: coarse)')?.matches) return true;
  } catch (e) {}
  return false;
}

function sanitizeEmbedDocHtml(rawDoc) {
  return String(rawDoc || '').replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '');
}

function extractEmbeddedHtmlDocs(text) {
  const embeds = [];
  const makePlaceholder = (docHtml) => {
    const idx = embeds.length;
    embeds.push(String(docHtml || '').trim());
    return `\n\nTDEMBEDSLOT${idx}END\n\n`;
  };

  let out = String(text || '').replace(/```(?:html|htm)?\s*([\s\S]*?)```/gi, (match, inner) => {
    if (/<!doctype\s+html|<html[\s>]/i.test(inner)) {
      return makePlaceholder(inner);
    }
    return match;
  });

  out = out.replace(/<!doctype\s+html[\s\S]*?(?:<\/html>|$)/gi, (match) => makePlaceholder(match));
  out = out.replace(/<html\b[^>]*>[\s\S]*?(?:<\/html>|$)/gi, (match) => makePlaceholder(match));
  return { text: out, embeds };
}

function restoreEmbeddedHtmlDocs(html, embeds) {
  if (!Array.isArray(embeds) || embeds.length === 0) return html;
  return String(html || '').replace(/(?:<p>\s*)?TDEMBEDSLOT(\d+)END(?:\s*<\/p>)?/gi, (m, idxStr) => {
    const doc = embeds[Number(idxStr)];
    if (!doc) return '';
    return `<iframe class='td-fav-embed-frame' sandbox='' referrerpolicy='no-referrer' srcdoc="${escapeHtml(sanitizeEmbedDocHtml(doc))}"></iframe>`;
  });
}

function applyTavernBeautifyForPreview(rawText, fav = null) {
  let text = String(rawText || '');
  if (!text) return { html: '', embeds: [] };
  const source = fav?.role === 'user' ? 'user_input' : 'ai_output';
  const charName = fav?.charName || '';

  if (hasTH('substitudeMacros')) {
    try {
      text = callTH('substitudeMacros', text);
    } catch (e) {
      logWarn('渲染收藏宏替换失败', e);
    }
  }

  let regexApplied = false;
  if (hasTH('formatAsTavernRegexedString')) {
    try {
      const opt = charName ? { character_name: charName } : {};
      text = callTH('formatAsTavernRegexedString', text, source, 'display', opt);
      regexApplied = true;
    } catch (e) {
      if (charName) {
        try {
          text = callTH('formatAsTavernRegexedString', text, source, 'display', {});
          regexApplied = true;
        } catch (err2) {
          logWarn('渲染收藏应用酒馆正则失败', err2);
        }
      } else {
        logWarn('渲染收藏应用酒馆正则失败', e);
      }
    }
  }

  if (!regexApplied && hasTH('formatAsDisplayedMessage')) {
    try {
      return {
        html: callTH('formatAsDisplayedMessage', String(rawText || ''), { message_id: 'last' }),
        embeds: [],
      };
    } catch (e) {}
  }

  const extracted = extractEmbeddedHtmlDocs(text);
  let html = '';
  try {
    const th = getTH();
    if (typeof th?.builtin?.renderMarkdown === 'function') {
      html = th.builtin.renderMarkdown(extracted.text);
    } else {
      html = escapeHtml(extracted.text).replace(/\n/g, '<br>');
    }
  } catch (e) {
    logWarn('渲染收藏 Markdown 失败', e);
    html = escapeHtml(extracted.text).replace(/\n/g, '<br>');
  }
  return { html, embeds: extracted.embeds };
}

function buildPreviewSrcdoc(rawText, fav = null) {
  const { html, embeds } = applyTavernBeautifyForPreview(rawText, fav);
  const safeBody = restoreEmbeddedHtmlDocs(sanitizeRenderHtml(html), embeds);
  const theme = state.store?.settings?.theme || 'dark';
  const isLight = theme === 'light' || theme === 'parchment';
  const fg = isLight ? '#0f172a' : '#f1f5f9';
  const bg = theme === 'parchment' ? '#ede0c2' : (theme === 'light' ? '#f8fafc' : '#0b0d14');
  return `<!DOCTYPE html><html><head><meta charset='utf-8'><style>
*{box-sizing:border-box;}
html,body{margin:0;padding:10px 12px;background:${bg};color:${fg};font-family:-apple-system,BlinkMacSystemFont,'Segoe UI','PingFang SC','Microsoft YaHei',sans-serif;font-size:13px;line-height:1.6;word-break:break-word;overflow-wrap:anywhere;}
img{max-width:100%;height:auto;}
p{margin:0 0 8px;}p:last-child{margin-bottom:0;}
pre,code{font-family:ui-monospace,Menlo,Consolas,monospace;font-size:12px;background:rgba(128,128,128,0.16);border-radius:4px;}
pre{padding:8px 10px;overflow-x:auto;}code{padding:1px 4px;}
details{border:1px solid rgba(128,128,128,0.32);border-radius:8px;padding:6px 10px;margin:6px 0;}
summary{cursor:pointer;font-weight:700;}
hr{border:none;border-top:1px solid rgba(128,128,128,0.3);margin:8px 0;}
blockquote{margin:4px 0;padding-left:10px;border-left:3px solid rgba(99,102,241,0.55);opacity:0.9;}
.td-fav-embed-frame{display:block;width:100%;min-height:360px;border:1px solid rgba(128,128,128,0.28);border-radius:10px;margin:8px 0;background:transparent;}
</style></head><body>${safeBody}</body></html>`;
}

function getAllChatMessagesSafe() {
  if (!hasTH('getChatMessages')) return [];
  try {
    const lastId = hasTH('getLastMessageId') ? Number(callTH('getLastMessageId')) : -1;
    if (Number.isNaN(lastId) || lastId < 0) return [];
    return callTH('getChatMessages', `0-${lastId}`) || [];
  } catch (e) {
    logWarn('读取聊天记录失败', e);
    return [];
  }
}

function parseTagsInput(raw) {
  return Array.from(new Set(
    String(raw || '')
      .split(/[\n,，、\s]+/)
      .map((s) => s.trim())
      .filter(Boolean)
      .slice(0, 8),
  ));
}

function addFavoriteItem({ kind, text, title = '', floorId = null, role = '', speaker = '', note = '', tags = [], meta = null }) {
  const cleanText = String(text || '').trim();
  if (!cleanText) return null;
  const ctxMeta = meta || getCurrentChatMeta();
  const fav = {
    id: genId(),
    kind: kind === 'message' ? 'message' : 'highlight',
    title: String(title || '').trim(),
    content: cleanText,
    note: String(note || '').trim(),
    tags: Array.isArray(tags) ? tags.filter(Boolean) : [],
    pinned: false,
    charId: ctxMeta.charId || '',
    charName: ctxMeta.charName || '',
    chatId: ctxMeta.chatId || '',
    floorId: (typeof floorId === 'number' && !Number.isNaN(floorId)) ? floorId : null,
    role: String(role || ''),
    speaker: String(speaker || ''),
    createdAt: Date.now(),
  };
  const list = ensureFavoritesStore();
  list.unshift(fav);
  saveStore(state.store);
  return fav;
}

function addNoteItem({ content, tag = '', meta = null }) {
  const clean = String(content || '').trim();
  if (!clean) return null;
  const ctxMeta = meta || getCurrentChatMeta();
  const note = {
    id: genId(),
    content: clean,
    tag: String(tag || '').trim(),
    pinned: false,
    charId: ctxMeta.charId || '',
    charName: ctxMeta.charName || '',
    chatId: ctxMeta.chatId || '',
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };
  const list = ensureNotesStore();
  list.unshift(note);
  saveStore(state.store);
  return note;
}

function jumpToChatFloor(floorId) {
  if (typeof floorId !== 'number' || Number.isNaN(floorId) || floorId < 0) return false;
  const mesEl = document.querySelector(`#chat .mes[mesid="${floorId}"]`);
  if (!mesEl) {
    notify('warning', `未在当前聊天视图中找到楼层 #${floorId}`);
    return false;
  }
  mesEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
  const prevTransition = mesEl.style.transition;
  const prevShadow = mesEl.style.boxShadow;
  mesEl.style.transition = 'box-shadow 0.25s ease';
  mesEl.style.boxShadow = '0 0 0 2px #6366f1';
  setTimeout(() => {
    mesEl.style.boxShadow = prevShadow;
    mesEl.style.transition = prevTransition;
  }, 1500);
  notify('info', `已定位到楼层 #${floorId}`);
  return true;
}

function hideSelectionQuickBar() {
  pendingSelectionInfo = null;
  if (selQuickBarEl) {
    selQuickBarEl.classList.remove('is-open');
  }
}

function handleChatSelectionChange() {
  if (!state.store?.settings?.enableSelectionQuickBar) {
    hideSelectionQuickBar();
    return;
  }
  const sel = typeof window !== 'undefined' ? window.getSelection() : null;
  if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
    hideSelectionQuickBar();
    return;
  }
  const text = sel.toString().trim();
  if (text.length < 2) {
    hideSelectionQuickBar();
    return;
  }
  const rootEl = uiCtx.getRootEl();
  const anchorNode = sel.anchorNode;
  if (!anchorNode || (rootEl && rootEl.contains(anchorNode))) {
    return;
  }
  const el = anchorNode.nodeType === 1 ? anchorNode : anchorNode.parentElement;
  const mesEl = el?.closest?.('#chat .mes');
  if (!mesEl) {
    hideSelectionQuickBar();
    return;
  }

  const mesIdRaw = mesEl.getAttribute('mesid');
  const floorId = mesIdRaw !== null && mesIdRaw !== '' ? Number(mesIdRaw) : null;
  const isUser = mesEl.getAttribute('is_user') === 'true';
  const chNameEl = mesEl.querySelector('.ch_name, .name_text');
  const speaker = (chNameEl?.textContent || '').trim();
  const meta = getCurrentChatMeta();

  let rect = null;
  try {
    const r = sel.getRangeAt(0).getBoundingClientRect();
    if (r && (r.width > 0 || r.height > 0)) rect = r;
  } catch (e) {}
  if (!rect) {
    hideSelectionQuickBar();
    return;
  }

  pendingSelectionInfo = {
    text,
    floorId: (floorId !== null && !Number.isNaN(floorId)) ? floorId : null,
    role: isUser ? 'user' : 'assistant',
    speaker,
    meta,
  };

  if (!selQuickBarEl && rootEl) {
    selQuickBarEl = document.createElement('div');
    selQuickBarEl.className = 'td-sel-quickbar';
    selQuickBarEl.innerHTML = `
      <button type='button' class='td-sel-qb-btn primary' data-sel-act='fav'>${ICONS.bookmark} 收藏划线</button>
      <button type='button' class='td-sel-qb-btn' data-sel-act='favFloor'>${ICONS.layers} 收藏本楼层</button>
      <button type='button' class='td-sel-qb-btn' data-sel-act='note'>${ICONS.note} 记为笔记</button>
      <button type='button' class='td-sel-qb-close' data-sel-act='close' title='关闭'>×</button>`;
    selQuickBarEl.addEventListener('pointerdown', (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
    });
    selQuickBarEl.addEventListener('mousedown', (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
    });
    selQuickBarEl.addEventListener('click', (ev) => {
      const btn = ev.target.closest('[data-sel-act]');
      if (!btn) return;
      ev.preventDefault();
      ev.stopPropagation();
      const act = btn.getAttribute('data-sel-act');
      const info = pendingSelectionInfo;
      if (act === 'close' || !info) {
        hideSelectionQuickBar();
        return;
      }
      if (act === 'fav') {
        const fav = addFavoriteItem({
          kind: 'highlight',
          text: info.text,
          floorId: info.floorId,
          role: info.role,
          speaker: info.speaker,
          meta: info.meta,
        });
        if (fav) {
          notify('success', `已收藏划线（${info.text.slice(0, 18)}${info.text.length > 18 ? '…' : ''}）`);
          if (state.panelOpen && state.modal?.type === 'favorites') uiCtx.renderModal();
        }
      } else if (act === 'favFloor') {
        if (typeof info.floorId !== 'number' || Number.isNaN(info.floorId) || !hasTH('getChatMessages')) {
          notify('warning', '未能定位到当前楼层消息');
        } else {
          let msg = null;
          try {
            msg = callTH('getChatMessages', info.floorId)?.[0] || null;
          } catch (err) {
            logWarn('读取当前楼层消息失败', err);
          }
          if (!msg || !msg.message) {
            notify('warning', `未读取到楼层 #${info.floorId} 的消息内容`);
          } else {
            const fav = addFavoriteItem({
              kind: 'message',
              title: `${msg.name || (msg.role === 'user' ? '用户' : 'AI')} #${msg.message_id}`,
              text: msg.message,
              floorId: msg.message_id,
              role: msg.role,
              speaker: msg.name || '',
              meta: info.meta,
            });
            if (fav) {
              notify('success', `已收藏楼层 #${msg.message_id} 的完整回复`);
              if (state.panelOpen && state.modal?.type === 'favorites') uiCtx.renderModal();
            }
          }
        }
      } else if (act === 'note') {
        const n = addNoteItem({
          content: info.text,
          tag: '',
          meta: info.meta,
        });
        if (n) {
          notify('success', '已快速保存为聊天笔记');
          if (state.panelOpen && state.modal?.type === 'notes') uiCtx.renderModal();
        }
      }
      try { window.getSelection()?.removeAllRanges(); } catch (e) {}
      hideSelectionQuickBar();
    });
    rootEl.appendChild(selQuickBarEl);
  }

  if (selQuickBarEl) {
    const vp = uiCtx.getViewportRect();
    if (isMobileSelectionViewport()) {
      selQuickBarEl.classList.add('is-docked-bottom');
      selQuickBarEl.style.left = `${Math.round(vp.x + vp.w / 2)}px`;
      selQuickBarEl.style.top = `${Math.round(vp.y + vp.h - 58)}px`;
    } else {
      selQuickBarEl.classList.remove('is-docked-bottom');
      const barW = 304;
      const rawLeft = rect.left + rect.width / 2 - barW / 2;
      const left = Math.max(vp.x + 8, Math.min(vp.x + vp.w - barW - 8, Math.round(rawLeft)));
      const topAbove = rect.top - 42;
      const top = topAbove >= vp.y + 8 ? Math.round(topAbove) : Math.min(vp.y + vp.h - 46, Math.round(rect.bottom + 8));
      selQuickBarEl.style.left = `${left}px`;
      selQuickBarEl.style.top = `${top}px`;
    }
    selQuickBarEl.classList.add('is-open');
  }
}

function onDocSelectionChange() {
  if (selChangeTimer) clearTimeout(selChangeTimer);
  selChangeTimer = setTimeout(handleChatSelectionChange, 140);
}

function onDocScrollHideSel() {
  if (selQuickBarEl?.classList.contains('is-open')) {
    hideSelectionQuickBar();
  }
}

export function initSelectionQuickBar() {
  if (selListenersBound) return;
  selListenersBound = true;
  document.addEventListener('selectionchange', onDocSelectionChange);
  document.addEventListener('scroll', onDocScrollHideSel, true);
}

export function destroySelectionQuickBar() {
  if (selChangeTimer) {
    clearTimeout(selChangeTimer);
    selChangeTimer = null;
  }
  if (journalSearchTimer) {
    clearTimeout(journalSearchTimer);
    journalSearchTimer = null;
  }
  document.removeEventListener('selectionchange', onDocSelectionChange);
  document.removeEventListener('scroll', onDocScrollHideSel, true);
  selQuickBarEl?.remove();
  selQuickBarEl = null;
  pendingSelectionInfo = null;
  selListenersBound = false;
}

function renderJournalHeaderSwitchHtml(activeTab) {
  const favCnt = ensureFavoritesStore().length;
  const noteCnt = ensureNotesStore().length;
  return `
    <div class='td-source-tabs cols-2' style='grid-template-columns:1fr 1fr;'>
      <button type='button' class='td-source-tab ${activeTab === 'favorites' ? 'active' : ''}' data-action='jrn-switch-tab' data-tab='favorites'>${ICONS.bookmark} 收藏夹 (${favCnt})</button>
      <button type='button' class='td-source-tab ${activeTab === 'notes' ? 'active' : ''}' data-action='jrn-switch-tab' data-tab='notes'>${ICONS.note} 聊天笔记 (${noteCnt})</button>
    </div>`;
}

function matchScope(item, scope, meta) {
  if (scope === 'chat') {
    if (!meta.chatId) return !item.chatId;
    return item.chatId === meta.chatId;
  }
  if (scope === 'char') {
    if (!meta.charId) return !item.charId;
    return item.charId === meta.charId;
  }
  return true;
}

function renderFavoritesModal(m, modalLayerEl) {
  const meta = getCurrentChatMeta();
  const list = ensureFavoritesStore();
  const scope = m.scope || (meta.chatId ? 'chat' : 'all');
  const kindFilter = m.kindFilter || 'all';
  const q = (m.query || '').trim().toLowerCase();

  const filtered = list
    .filter((it) => {
      if (!matchScope(it, scope, meta)) return false;
      if (kindFilter !== 'all' && it.kind !== kindFilter) return false;
      if (!q) return true;
      return (it.content || '').toLowerCase().includes(q)
        || (it.title || '').toLowerCase().includes(q)
        || (it.note || '').toLowerCase().includes(q)
        || (it.charName || '').toLowerCase().includes(q)
        || (it.tags || []).some((t) => t.toLowerCase().includes(q));
    })
    .slice()
    .sort((a, b) => (!!b.pinned - !!a.pinned) || ((b.createdAt || 0) - (a.createdAt || 0)));

  const rowsHtml = filtered.map((it) => {
    const isMsg = it.kind === 'message';
    const hasExtra = isMsg && hasExtraBlocks(it.content);
    const previewText = isMsg ? (extractCleanBody(it.content) || it.content) : it.content;
    const isSameChat = !!(meta.chatId && it.chatId === meta.chatId && typeof it.floorId === 'number');
    const titleText = it.title || (isMsg ? (it.speaker ? `${it.speaker} 的回复` : '消息回复') : '划线高亮');
    const metaTags = [
      it.charName ? escapeHtml(it.charName) : '',
      typeof it.floorId === 'number' ? `#${it.floorId}` : '',
      escapeHtml(formatTime(it.createdAt)),
    ].filter(Boolean).join(' · ');

    return `
      <div class='td-mgr-row ${it.pinned ? 'is-active' : ''}'>
        <div class='td-mgr-row-head is-wrap-head'>
          <div class='td-mgr-row-left' style='flex-wrap:wrap;gap:5px;'>
            <span class='td-mode-tag ${isMsg ? 'multi' : 'single'}'>${isMsg ? '回复' : '划线'}</span>
            ${hasExtra ? "<span class='td-src-badge' title='包含状态栏/小剧场等附加内容'>含附加块</span>" : ''}
            ${(it.tags || []).map((t) => `<span class='td-src-badge'>${escapeHtml(t)}</span>`).join('')}
            <span class='td-mgr-row-title is-wrap' style='flex:1 1 110px;'>${it.pinned ? '★ ' : ''}${escapeHtml(titleText)}</span>
          </div>
          <span class='td-src-badge' style='flex-shrink:0;'>${metaTags}</span>
        </div>
        <div class='td-jrn-excerpt'>${escapeHtml(previewText.slice(0, 220))}${previewText.length > 220 ? '…' : ''}</div>
        ${it.note ? `<div class='td-jrn-note-line'>备注：${escapeHtml(it.note)}</div>` : ''}
        <div class='td-mgr-row-actions'>
          <button type='button' class='td-btn sm primary' data-action='fav-open-detail' data-id='${escapeHtml(it.id)}'>${ICONS.eye} 查看</button>
          ${isSameChat ? `<button type='button' class='td-btn sm' data-action='fav-jump' data-floor='${it.floorId}'>定位</button>` : ''}
          <button type='button' class='td-btn sm icon-only ${it.pinned ? 'primary' : ''}' data-action='fav-pin' data-id='${escapeHtml(it.id)}' title='${it.pinned ? '取消置顶' : '置顶'}'>${ICONS.pin}</button>
          <button type='button' class='td-btn sm icon-only' data-action='fav-copy' data-id='${escapeHtml(it.id)}' title='复制原文'>${ICONS.copy}</button>
          <button type='button' class='td-btn sm icon-only danger' data-action='fav-del' data-id='${escapeHtml(it.id)}' title='删除收藏'>${ICONS.trash}</button>
        </div>
      </div>`;
  }).join('');

  modalLayerEl.innerHTML = `
    <div class='td-modal td-modal-tall'>
      <div class='td-modal-head'>
        <div class='td-modal-title'>${ICONS.bookmark} 收藏夹</div>
        <div class='td-modal-head-actions'>
          <button class='td-icon-btn' data-action='open-help' data-help-key='favorites' title='功能说明'>${ICONS.help}</button>
          <button class='td-icon-btn' data-action='close-modal'>${ICONS.close}</button>
        </div>
      </div>
      <div class='td-modal-body td-picker-body' style='gap:7px;'>
        ${renderJournalHeaderSwitchHtml('favorites')}
        ${meta.inChat ? `
          <div class='td-dual-btn-row'>
            <button type='button' class='td-btn sm primary' data-action='fav-save-latest'>${ICONS.bookmark} 收藏最新楼层</button>
            <button type='button' class='td-btn sm' data-action='fav-open-picker'>${ICONS.list} 批量选取楼层</button>
          </div>` : ''}
        <div class='td-search-input-wrap'>
          <input class='td-input' id='td-fav-search' type='text' placeholder='搜索收藏内容、备注、角色或标签...' value='${escapeHtml(m.query || '')}' style='height:32px;font-size:12.5px;border-radius:8px;padding:0 ${m.query ? '26px' : '10px'} 0 10px;' />
          ${m.query ? `<button type='button' class='td-search-clear' data-action='fav-clear-search' title='清空'>${ICONS.close}</button>` : ''}
        </div>
        <div class='td-filter-bar'>
          <button type='button' class='td-chip sm ${scope === 'chat' ? 'active' : ''}' data-action='fav-set-scope' data-scope='chat'>当前聊天</button>
          <button type='button' class='td-chip sm ${scope === 'char' ? 'active' : ''}' data-action='fav-set-scope' data-scope='char'>当前角色</button>
          <button type='button' class='td-chip sm ${scope === 'all' ? 'active' : ''}' data-action='fav-set-scope' data-scope='all'>全部 (${list.length})</button>
          <span style='opacity:0.35;'>|</span>
          <button type='button' class='td-chip sm ${kindFilter === 'all' ? 'active' : ''}' data-action='fav-set-kind' data-kind='all'>全部类型</button>
          <button type='button' class='td-chip sm ${kindFilter === 'highlight' ? 'active' : ''}' data-action='fav-set-kind' data-kind='highlight'>划线</button>
          <button type='button' class='td-chip sm ${kindFilter === 'message' ? 'active' : ''}' data-action='fav-set-kind' data-kind='message'>回复</button>
        </div>
        <div class='td-picker-list td-scroll'>
          ${rowsHtml || `<div class='td-group-empty'>${meta.inChat ? '暂无收藏。选中聊天文本可一键划线收藏，或点击上方收藏楼层回复' : '暂无收藏记录'}</div>`}
        </div>
      </div>
      <div class='td-modal-foot'>
        <button type='button' class='td-btn' style='margin-right:auto;' data-action='fav-manual-add'>${ICONS.plus} 手动添加</button>
        <button type='button' class='td-btn primary' data-action='close-modal'>完成</button>
      </div>
    </div>`;
  uiCtx.syncOverlayBounds();
}

function renderNotesModal(m, modalLayerEl) {
  const meta = getCurrentChatMeta();
  const list = ensureNotesStore();
  const scope = m.scope || (meta.chatId ? 'chat' : 'all');
  const tagFilter = m.tagFilter || 'all';
  const draftTag = m.draftTag || '';
  const q = (m.query || '').trim().toLowerCase();

  const filtered = list
    .filter((it) => {
      if (!matchScope(it, scope, meta)) return false;
      if (tagFilter !== 'all' && it.tag !== tagFilter) return false;
      if (!q) return true;
      return (it.content || '').toLowerCase().includes(q)
        || (it.tag || '').toLowerCase().includes(q)
        || (it.charName || '').toLowerCase().includes(q);
    })
    .slice()
    .sort((a, b) => (!!b.pinned - !!a.pinned) || ((b.updatedAt || b.createdAt || 0) - (a.updatedAt || a.createdAt || 0)));

  const draftTagChips = NOTE_TAGS.map((t) => (
    `<button type='button' class='td-chip sm ${draftTag === t ? 'active' : ''}' data-action='note-pick-draft-tag' data-tag='${escapeHtml(t)}'>${escapeHtml(t)}</button>`
  )).join('');

  const filterTagChips = NOTE_TAGS.map((t) => (
    `<button type='button' class='td-chip sm ${tagFilter === t ? 'active' : ''}' data-action='note-set-tag-filter' data-tag='${escapeHtml(t)}'>${escapeHtml(t)}</button>`
  )).join('');

  const rowsHtml = filtered.map((it) => {
    const isEditing = m.editingId === it.id;
    const metaText = [it.charName || '', formatTime(it.updatedAt || it.createdAt)].filter(Boolean).join(' · ');
    if (isEditing) {
      return `
        <div class='td-mgr-row is-active'>
          <div class='td-filter-bar' style='gap:4px;'>
            ${NOTE_TAGS.map((t) => `<button type='button' class='td-chip sm ${m.editTag === t ? 'active' : ''}' data-action='note-pick-edit-tag' data-tag='${escapeHtml(t)}'>${escapeHtml(t)}</button>`).join('')}
          </div>
          <textarea class='td-textarea td-scroll' id='td-note-edit-text' style='min-height:76px;height:84px;font-size:13px;font-family:inherit;'>${escapeHtml(m.editContent ?? it.content)}</textarea>
          <div class='td-mgr-row-actions' style='justify-content:flex-end;'>
            <button type='button' class='td-btn sm' data-action='note-cancel-edit'>取消</button>
            <button type='button' class='td-btn sm primary' data-action='note-save-edit' data-id='${escapeHtml(it.id)}'>${ICONS.save} 保存</button>
          </div>
        </div>`;
    }
    return `
      <div class='td-mgr-row ${it.pinned ? 'is-active' : ''}'>
        <div class='td-mgr-row-head is-wrap-head'>
          <div class='td-mgr-row-left' style='flex-wrap:wrap;gap:5px;align-items:center;'>
            ${it.pinned ? "<span class='td-mode-tag ok'>置顶</span>" : ''}
            ${it.tag ? `<span class='td-mode-tag multi'>${escapeHtml(it.tag)}</span>` : ''}
            <span class='td-src-badge'>${escapeHtml(metaText)}</span>
          </div>
        </div>
        <div class='td-jrn-note-body'>${escapeHtml(it.content)}</div>
        <div class='td-mgr-row-actions'>
          <button type='button' class='td-btn sm' data-action='note-start-edit' data-id='${escapeHtml(it.id)}'>${ICONS.edit} 编辑</button>
          <button type='button' class='td-btn sm icon-only ${it.pinned ? 'primary' : ''}' data-action='note-pin' data-id='${escapeHtml(it.id)}' title='${it.pinned ? '取消置顶' : '置顶'}'>${ICONS.pin}</button>
          <button type='button' class='td-btn sm icon-only' data-action='note-copy' data-id='${escapeHtml(it.id)}' title='复制笔记'>${ICONS.copy}</button>
          <button type='button' class='td-btn sm icon-only danger' data-action='note-del' data-id='${escapeHtml(it.id)}' title='删除笔记'>${ICONS.trash}</button>
        </div>
      </div>`;
  }).join('');

  modalLayerEl.innerHTML = `
    <div class='td-modal td-modal-tall'>
      <div class='td-modal-head'>
        <div class='td-modal-title'>${ICONS.note} 聊天笔记${meta.charName ? ` · ${escapeHtml(meta.charName)}` : ''}</div>
        <div class='td-modal-head-actions'>
          <button class='td-icon-btn' data-action='open-help' data-help-key='notes' title='功能说明'>${ICONS.help}</button>
          <button class='td-icon-btn' data-action='close-modal'>${ICONS.close}</button>
        </div>
      </div>
      <div class='td-modal-body td-picker-body' style='gap:7px;'>
        ${renderJournalHeaderSwitchHtml('notes')}
        <div class='td-jrn-quick-box'>
          <div style='display:flex;gap:6px;align-items:flex-end;'>
            <textarea class='td-textarea td-scroll' id='td-note-quick-input' style='flex:1;min-height:50px;height:56px;padding:7px 9px;font-size:13px;font-family:inherit;' placeholder='随手记下角色生日、喜好、约定...（Ctrl+Enter 快捷保存）'>${escapeHtml(m.draftContent || '')}</textarea>
            <button type='button' class='td-btn primary' data-action='note-quick-save' style='height:56px;padding:0 13px;flex-shrink:0;'>记下</button>
          </div>
          <div class='td-filter-bar' style='gap:4px;'>${draftTagChips}</div>
        </div>
        <div class='td-search-input-wrap'>
          <input class='td-input' id='td-note-search' type='text' placeholder='搜索笔记内容或标签...' value='${escapeHtml(m.query || '')}' style='height:30px;font-size:12.5px;border-radius:8px;padding:0 ${m.query ? '26px' : '10px'} 0 10px;' />
          ${m.query ? `<button type='button' class='td-search-clear' data-action='note-clear-search' title='清空'>${ICONS.close}</button>` : ''}
        </div>
        <div class='td-filter-bar' style='gap:4px;'>
          <button type='button' class='td-chip sm ${scope === 'chat' ? 'active' : ''}' data-action='note-set-scope' data-scope='chat'>当前聊天</button>
          <button type='button' class='td-chip sm ${scope === 'char' ? 'active' : ''}' data-action='note-set-scope' data-scope='char'>当前角色</button>
          <button type='button' class='td-chip sm ${scope === 'all' ? 'active' : ''}' data-action='note-set-scope' data-scope='all'>全部 (${list.length})</button>
          <span style='opacity:0.35;'>|</span>
          <button type='button' class='td-chip sm ${tagFilter === 'all' ? 'active' : ''}' data-action='note-set-tag-filter' data-tag='all'>全部标签</button>
          ${filterTagChips}
        </div>
        <div class='td-picker-list td-scroll'>
          ${rowsHtml || "<div class='td-group-empty'>暂无笔记，在上方输入即可快速记录</div>"}
        </div>
      </div>
      <div class='td-modal-foot'>
        <button type='button' class='td-btn primary' data-action='close-modal'>完成</button>
      </div>
    </div>`;
  uiCtx.syncOverlayBounds();
}

export const journalUiModule = {
  renderModal(m, modalLayerEl) {
    if (m.type === 'favorites') {
      renderFavoritesModal(m, modalLayerEl);
      return true;
    }
    if (m.type === 'notes') {
      renderNotesModal(m, modalLayerEl);
      return true;
    }
    return false;
  },

  renderPreview(previewLayerEl) {
    const pc = state.previewCtx;
    if (!pc) return false;

    if (pc.type === 'favDetail') {
      const fav = ensureFavoritesStore().find((x) => x.id === pc.favId);
      if (!fav) {
        state.previewCtx = null;
        return false;
      }
      const rawMode = pc.viewMode || (fav.kind === 'message' ? 'render' : 'raw');
      const viewMode = rawMode === 'raw' ? 'raw' : 'render';
      const hasExtra = hasExtraBlocks(fav.content);
      const meta = getCurrentChatMeta();
      const canJump = !!(meta.chatId && fav.chatId === meta.chatId && typeof fav.floorId === 'number');

      const bodyViewHtml = viewMode === 'render'
        ? `<iframe class='td-regex-render-frame' sandbox='' srcdoc="${escapeHtml(buildPreviewSrcdoc(fav.content, fav))}" style='min-height:220px;'></iframe>`
        : `<textarea class='td-textarea td-scroll' readonly style='flex:1;min-height:220px;font-size:12.5px;'>${escapeHtml(fav.content)}</textarea>`;

      previewLayerEl.classList.add('is-open');
      previewLayerEl.innerHTML = `
        <div class='td-modal td-modal-tall'>
          <div class='td-modal-head'>
            <div class='td-modal-title'>${ICONS.bookmark} ${escapeHtml(fav.title || (fav.kind === 'message' ? '消息回复收藏' : '划线高亮收藏'))}</div>
            <div class='td-modal-head-actions'>
              <button type='button' class='td-icon-btn' data-action='fav-detail-copy' title='复制当前视图文本'>${ICONS.copy}</button>
              <button type='button' class='td-icon-btn' data-action='close-preview'>${ICONS.close}</button>
            </div>
          </div>
          <div class='td-modal-body' style='gap:7px;'>
            <div class='td-preview-meta'>
              <span class='td-meta-tag'>${fav.kind === 'message' ? '完整回复' : '划线高亮'}</span>
              ${fav.charName ? `<span class='td-meta-tag'>${escapeHtml(fav.charName)}</span>` : ''}
              ${typeof fav.floorId === 'number' ? `<span class='td-meta-tag'>楼层 #${fav.floorId}</span>` : ''}
              ${fav.speaker ? `<span class='td-meta-tag'>${escapeHtml(fav.speaker)}</span>` : ''}
              <span class='td-meta-tag'>${escapeHtml(formatTime(fav.createdAt))}</span>
            </div>
            <div class='td-pv-seg' style='align-self:flex-start;'>
              <button type='button' class='td-pv-seg-btn ${viewMode === 'render' ? 'active' : ''}' data-action='fav-detail-mode' data-mode='render'>渲染预览</button>
              <button type='button' class='td-pv-seg-btn ${viewMode === 'raw' ? 'active' : ''}' data-action='fav-detail-mode' data-mode='raw'>原文${hasExtra ? '(含附加块)' : ''}</button>
            </div>
            <div style='flex:1;min-height:200px;display:flex;flex-direction:column;'>${bodyViewHtml}</div>
            <details class='td-attr-diff-box' ${pc.editMetaOpen ? 'open' : ''}>
              <summary class='td-attr-diff-head' data-action='fav-detail-toggle-meta'>
                <span>编辑标题、标签与备注</span>
              </summary>
              <div style='padding:8px 10px;display:flex;flex-direction:column;gap:7px;border-top:1px solid var(--td-border);'>
                <div class='td-form-grid'>
                  <div class='td-field'>
                    <label class='td-label'>标题（可选）</label>
                    <input class='td-input' id='td-fav-det-title' type='text' value='${escapeHtml(fav.title || '')}' style='height:32px;font-size:12.5px;' />
                  </div>
                  <div class='td-field'>
                    <label class='td-label'>标签（空格或逗号分隔）</label>
                    <input class='td-input' id='td-fav-det-tags' type='text' value='${escapeHtml((fav.tags || []).join(' '))}' style='height:32px;font-size:12.5px;' />
                  </div>
                </div>
                <div class='td-field'>
                  <label class='td-label'>收藏备注 / 批注</label>
                  <textarea class='td-textarea td-scroll' id='td-fav-det-note' style='min-height:58px;height:66px;font-size:12.5px;font-family:inherit;'>${escapeHtml(fav.note || '')}</textarea>
                </div>
                <div style='display:flex;justify-content:flex-end;'>
                  <button type='button' class='td-btn sm primary' data-action='fav-detail-save-meta'>${ICONS.save} 保存信息</button>
                </div>
              </div>
            </details>
          </div>
          <div class='td-modal-foot'>
            ${canJump ? `<button type='button' class='td-btn' style='margin-right:auto;' data-action='fav-jump' data-floor='${fav.floorId}'>定位到楼层 #${fav.floorId}</button>` : ''}
            <button type='button' class='td-btn primary' data-action='close-preview'>关闭</button>
          </div>
        </div>`;
      uiCtx.syncOverlayBounds();
      return true;
    }

    if (pc.type === 'favManualAdd') {
      previewLayerEl.classList.add('is-open');
      previewLayerEl.innerHTML = `
        <div class='td-modal td-modal-tall'>
          <div class='td-modal-head'>
            <div class='td-modal-title'>${ICONS.plus} 手动添加收藏</div>
            <button type='button' class='td-icon-btn' data-action='close-preview'>${ICONS.close}</button>
          </div>
          <div class='td-modal-body' style='gap:8px;'>
            <div class='td-form-grid'>
              <div class='td-field'>
                <label class='td-label'>标题（可选）</label>
                <input class='td-input' id='td-fav-add-title' type='text' placeholder='例如：雨夜告白片段' />
              </div>
              <div class='td-field'>
                <label class='td-label'>类型</label>
                <select class='td-select' id='td-fav-add-kind'>
                  <option value='highlight'>划线 / 金句片段</option>
                  <option value='message'>完整回复（含状态栏/小剧场）</option>
                </select>
              </div>
            </div>
            <div class='td-field'>
              <label class='td-label'>标签（空格或逗号分隔）</label>
              <input class='td-input' id='td-fav-add-tags' type='text' placeholder='例如：名场面 高甜' />
            </div>
            <div class='td-field' style='flex:1;display:flex;flex-direction:column;min-height:150px;'>
              <label class='td-label'>收藏正文</label>
              <textarea class='td-textarea td-scroll' id='td-fav-add-content' style='flex:1;min-height:150px;font-family:inherit;' placeholder='粘贴想收藏的词句或完整消息回复...'></textarea>
            </div>
            <div class='td-field'>
              <label class='td-label'>备注（可选）</label>
              <input class='td-input' id='td-fav-add-note' type='text' placeholder='写下喜欢的原因...' />
            </div>
          </div>
          <div class='td-modal-foot'>
            <button type='button' class='td-btn' data-action='close-preview'>取消</button>
            <button type='button' class='td-btn primary' data-action='fav-manual-save'>${ICONS.save} 保存收藏</button>
          </div>
        </div>`;
      uiCtx.syncOverlayBounds();
      return true;
    }

    if (pc.type === 'favPickMessages') {
      const roleFilter = pc.roleFilter || 'assistant';
      const q = (pc.query || '').trim().toLowerCase();
      const selectedSet = pc.selectedIds instanceof Set ? pc.selectedIds : (pc.selectedIds = new Set());
      const allMsgs = Array.isArray(pc.messages) ? pc.messages : [];
      const visible = allMsgs.filter((msg) => {
        if (roleFilter === 'assistant' && msg.role !== 'assistant') return false;
        if (roleFilter === 'user' && msg.role !== 'user') return false;
        if (!q) return true;
        return `#${msg.message_id}`.includes(q)
          || (msg.name || '').toLowerCase().includes(q)
          || (msg.message || '').toLowerCase().includes(q);
      }).slice().reverse();

      const rowsHtml = visible.map((msg) => {
        const checked = selectedSet.has(msg.message_id);
        const bodyPreview = (extractCleanBody(msg.message) || msg.message || '').replace(/\s+/g, ' ').slice(0, 120);
        return `
          <div class='td-picker-row ${checked ? 'checked' : ''}' style='align-items:flex-start;padding:7px 10px;'>
            <div class='td-picker-left' style='align-items:flex-start;'>
              <input type='checkbox' class='td-checkbox' data-action='fav-pick-toggle' data-floor='${msg.message_id}' ${checked ? 'checked' : ''} style='margin-top:2px;' />
              <div style='min-width:0;flex:1;display:flex;flex-direction:column;gap:2px;'>
                <div style='display:flex;align-items:center;gap:5px;flex-wrap:wrap;'>
                  <span class='td-idx-badge'>#${msg.message_id}</span>
                  <span class='td-mode-tag ${msg.role === 'user' ? 'single' : 'multi'}'>${msg.role === 'user' ? '用户' : 'AI'}</span>
                  <span style='font-size:12.5px;font-weight:700;'>${escapeHtml(msg.name || '')}</span>
                  ${hasExtraBlocks(msg.message) ? "<span class='td-src-badge'>含附加块</span>" : ''}
                </div>
                <div style='font-size:11.5px;color:var(--td-text-muted);line-height:1.4;word-break:break-word;'>${escapeHtml(bodyPreview)}${(msg.message || '').length > 120 ? '…' : ''}</div>
              </div>
            </div>
          </div>`;
      }).join('');

      previewLayerEl.classList.add('is-open');
      previewLayerEl.innerHTML = `
        <div class='td-modal td-modal-tall'>
          <div class='td-modal-head'>
            <div class='td-modal-title'>批量选取楼层回复收藏</div>
            <button type='button' class='td-icon-btn' data-action='close-preview'>${ICONS.close}</button>
          </div>
          <div class='td-modal-body td-picker-body' style='gap:7px;'>
            <input class='td-input' id='td-fav-pick-search' type='text' placeholder='搜索楼层号或消息内容...' value='${escapeHtml(pc.query || '')}' style='height:32px;font-size:12.5px;' />
            <div class='td-filter-bar'>
              <button type='button' class='td-chip sm ${roleFilter === 'assistant' ? 'active' : ''}' data-action='fav-pick-role' data-role='assistant'>AI 回复</button>
              <button type='button' class='td-chip sm ${roleFilter === 'user' ? 'active' : ''}' data-action='fav-pick-role' data-role='user'>用户消息</button>
              <button type='button' class='td-chip sm ${roleFilter === 'all' ? 'active' : ''}' data-action='fav-pick-role' data-role='all'>全部 (${allMsgs.length})</button>
            </div>
            <div class='td-picker-list td-scroll'>${rowsHtml || "<div class='td-group-empty'>无匹配楼层</div>"}</div>
          </div>
          <div class='td-modal-foot'>
            <span style='margin-right:auto;font-size:12px;color:var(--td-text-muted);' data-role='fav-pick-count'>已选 ${selectedSet.size} 条</span>
            <button type='button' class='td-btn' data-action='fav-pick-save' data-mode='merge' ${selectedSet.size < 2 ? 'disabled' : ''}>合并为一条</button>
            <button type='button' class='td-btn primary' data-action='fav-pick-save' data-mode='separate' ${selectedSet.size === 0 ? 'disabled' : ''}>逐条收藏</button>
          </div>
        </div>`;
      uiCtx.syncOverlayBounds();
      return true;
    }

    return false;
  },

  handleClick(e, actionEl, action) {
    const modalLayerEl = uiCtx.getModalLayer();
    const previewLayerEl = uiCtx.getPreviewLayer();

    if (action === 'open-favorites') {
      const meta = getCurrentChatMeta();
      state.modal = { type: 'favorites', scope: meta.chatId ? 'chat' : 'all', kindFilter: 'all', query: '' };
      uiCtx.renderModal();
      return true;
    }
    if (action === 'open-notes') {
      const meta = getCurrentChatMeta();
      state.modal = { type: 'notes', scope: meta.chatId ? 'chat' : 'all', tagFilter: 'all', draftTag: '', draftContent: '', query: '', editingId: null };
      uiCtx.renderModal();
      return true;
    }
    if (action === 'jrn-switch-tab') {
      const tab = actionEl.getAttribute('data-tab') === 'notes' ? 'notes' : 'favorites';
      const meta = getCurrentChatMeta();
      state.modal = tab === 'notes'
        ? { type: 'notes', scope: meta.chatId ? 'chat' : 'all', tagFilter: 'all', draftTag: '', draftContent: '', query: '', editingId: null }
        : { type: 'favorites', scope: meta.chatId ? 'chat' : 'all', kindFilter: 'all', query: '' };
      uiCtx.renderModal();
      return true;
    }

    if (state.modal?.type === 'favorites') {
      if (action === 'fav-set-scope') {
        state.modal.scope = actionEl.getAttribute('data-scope') || 'all';
        uiCtx.renderModal();
        return true;
      }
      if (action === 'fav-set-kind') {
        state.modal.kindFilter = actionEl.getAttribute('data-kind') || 'all';
        uiCtx.renderModal();
        return true;
      }
      if (action === 'fav-clear-search') {
        state.modal.query = '';
        uiCtx.renderModal();
        return true;
      }
      if (action === 'fav-save-latest') {
        withBtnLoading(actionEl, () => {
          const all = getAllChatMessagesSafe();
          const lastAi = all.slice().reverse().find((x) => x.role === 'assistant') || all[all.length - 1];
          if (!lastAi || !lastAi.message) {
            notify('warning', '当前聊天暂无可收藏的消息');
            return;
          }
          addFavoriteItem({
            kind: 'message',
            title: `${lastAi.name || (lastAi.role === 'user' ? '用户' : 'AI')} #${lastAi.message_id}`,
            text: lastAi.message,
            floorId: lastAi.message_id,
            role: lastAi.role,
            speaker: lastAi.name || '',
          });
          uiCtx.renderModal();
          notify('success', `已收藏楼层 #${lastAi.message_id} 的完整回复`);
        });
        return true;
      }
      if (action === 'fav-open-picker') {
        const msgs = getAllChatMessagesSafe();
        state.previewKey = null;
        state.snapshotDetailId = null;
        state.previewCtx = { type: 'favPickMessages', messages: msgs, roleFilter: 'assistant', query: '', selectedIds: new Set() };
        uiCtx.renderPreviewModal();
        return true;
      }
      if (action === 'fav-manual-add') {
        state.previewKey = null;
        state.snapshotDetailId = null;
        state.previewCtx = { type: 'favManualAdd' };
        uiCtx.renderPreviewModal();
        return true;
      }
      if (action === 'fav-open-detail') {
        const id = actionEl.getAttribute('data-id');
        state.previewKey = null;
        state.snapshotDetailId = null;
        state.previewCtx = { type: 'favDetail', favId: id, viewMode: '', editMetaOpen: false };
        uiCtx.renderPreviewModal();
        return true;
      }
      if (action === 'fav-pin') {
        const fav = ensureFavoritesStore().find((x) => x.id === actionEl.getAttribute('data-id'));
        if (fav) {
          fav.pinned = !fav.pinned;
          saveStore(state.store);
          uiCtx.renderModal();
        }
        return true;
      }
      if (action === 'fav-copy') {
        const fav = ensureFavoritesStore().find((x) => x.id === actionEl.getAttribute('data-id'));
        if (fav) {
          copyToClipboard(fav.content || '').then(() => notify('success', '已复制收藏原文')).catch(() => notify('error', '复制失败'));
        }
        return true;
      }
      if (action === 'fav-del') {
        const id = actionEl.getAttribute('data-id');
        openConfirm({
          title: '删除收藏确认',
          message: '确定要删除这条收藏吗？',
          confirmText: '确认删除',
          onConfirm: () => {
            state.store.extensions.favorites = ensureFavoritesStore().filter((x) => x.id !== id);
            saveStore(state.store);
            uiCtx.renderModal();
            notify('info', '已删除收藏');
          },
        });
        return true;
      }
    }

    if (action === 'fav-jump') {
      const floor = Number(actionEl.getAttribute('data-floor'));
      jumpToChatFloor(floor);
      return true;
    }

    if (state.previewCtx?.type === 'favDetail') {
      const pc = state.previewCtx;
      const fav = ensureFavoritesStore().find((x) => x.id === pc.favId);
      if (!fav) return false;
      if (action === 'fav-detail-mode') {
        pc.viewMode = actionEl.getAttribute('data-mode') || 'raw';
        uiCtx.renderPreviewModal();
        return true;
      }
      if (action === 'fav-detail-toggle-meta') {
        pc.editMetaOpen = !pc.editMetaOpen;
        return true;
      }
      if (action === 'fav-detail-copy') {
        copyToClipboard(fav.content || '').then(() => notify('success', '已复制到剪贴板')).catch(() => notify('error', '复制失败'));
        return true;
      }
      if (action === 'fav-detail-save-meta') {
        fav.title = (previewLayerEl?.querySelector('#td-fav-det-title')?.value || '').trim();
        fav.tags = parseTagsInput(previewLayerEl?.querySelector('#td-fav-det-tags')?.value || '');
        fav.note = (previewLayerEl?.querySelector('#td-fav-det-note')?.value || '').trim();
        saveStore(state.store);
        uiCtx.renderModal();
        notify('success', '已保存收藏信息');
        return true;
      }
    }

    if (state.previewCtx?.type === 'favManualAdd' && action === 'fav-manual-save') {
      const content = previewLayerEl?.querySelector('#td-fav-add-content')?.value || '';
      if (!content.trim()) {
        notify('warning', '请输入收藏正文内容');
        return true;
      }
      const title = previewLayerEl?.querySelector('#td-fav-add-title')?.value || '';
      const kind = previewLayerEl?.querySelector('#td-fav-add-kind')?.value || 'highlight';
      const tags = parseTagsInput(previewLayerEl?.querySelector('#td-fav-add-tags')?.value || '');
      const note = previewLayerEl?.querySelector('#td-fav-add-note')?.value || '';
      addFavoriteItem({ kind, title, text: content, tags, note });
      state.previewCtx = null;
      uiCtx.renderPreviewModal();
      uiCtx.renderModal();
      notify('success', '已添加到收藏夹');
      return true;
    }

    if (state.previewCtx?.type === 'favPickMessages') {
      const pc = state.previewCtx;
      if (action === 'fav-pick-role') {
        pc.roleFilter = actionEl.getAttribute('data-role') || 'assistant';
        uiCtx.renderPreviewModal();
        return true;
      }
      if (action === 'fav-pick-toggle') {
        const fl = Number(actionEl.getAttribute('data-floor'));
        if (pc.selectedIds.has(fl)) pc.selectedIds.delete(fl);
        else pc.selectedIds.add(fl);
        actionEl.closest('.td-picker-row')?.classList.toggle('checked', pc.selectedIds.has(fl));
        const cntEl = previewLayerEl?.querySelector("[data-role='fav-pick-count']");
        if (cntEl) cntEl.textContent = `已选 ${pc.selectedIds.size} 条`;
        const mergeBtn = previewLayerEl?.querySelector("[data-action='fav-pick-save'][data-mode='merge']");
        const sepBtn = previewLayerEl?.querySelector("[data-action='fav-pick-save'][data-mode='separate']");
        if (mergeBtn) mergeBtn.disabled = pc.selectedIds.size < 2;
        if (sepBtn) sepBtn.disabled = pc.selectedIds.size === 0;
        return true;
      }
      if (action === 'fav-pick-save') {
        const mode = actionEl.getAttribute('data-mode') || 'separate';
        const chosen = (pc.messages || [])
          .filter((msg) => pc.selectedIds.has(msg.message_id))
          .sort((a, b) => a.message_id - b.message_id);
        if (chosen.length === 0) return true;
        if (mode === 'merge' && chosen.length >= 2) {
          const mergedText = chosen
            .map((msg) => `--- #${msg.message_id} ${msg.name || (msg.role === 'user' ? '用户' : 'AI')} ---\n${msg.message}`)
            .join('\n\n');
          const rangeLabel = `#${chosen[0].message_id}–#${chosen[chosen.length - 1].message_id} 合集 (${chosen.length}条)`;
          addFavoriteItem({
            kind: 'message',
            title: rangeLabel,
            text: mergedText,
            floorId: chosen[0].message_id,
            role: 'mixed',
            speaker: `${chosen.length}条回复`,
          });
          notify('success', `已将 ${chosen.length} 条回复合并收藏`);
        } else {
          chosen.slice().reverse().forEach((msg) => {
            addFavoriteItem({
              kind: 'message',
              title: `${msg.name || (msg.role === 'user' ? '用户' : 'AI')} #${msg.message_id}`,
              text: msg.message,
              floorId: msg.message_id,
              role: msg.role,
              speaker: msg.name || '',
            });
          });
          notify('success', `已逐条收藏 ${chosen.length} 条消息回复`);
        }
        state.previewCtx = null;
        uiCtx.renderPreviewModal();
        uiCtx.renderModal();
        return true;
      }
    }

    if (state.modal?.type === 'notes') {
      const m = state.modal;
      if (action === 'note-pick-draft-tag') {
        const t = actionEl.getAttribute('data-tag') || '';
        m.draftTag = m.draftTag === t ? '' : t;
        modalLayerEl?.querySelectorAll("[data-action='note-pick-draft-tag']").forEach((btn) => {
          btn.classList.toggle('active', btn.getAttribute('data-tag') === m.draftTag);
        });
        return true;
      }
      if (action === 'note-quick-save') {
        const inp = modalLayerEl?.querySelector('#td-note-quick-input');
        const text = (inp ? inp.value : m.draftContent || '').trim();
        if (!text) {
          notify('warning', '请输入要记录的笔记内容');
          inp?.focus();
          return true;
        }
        addNoteItem({ content: text, tag: m.draftTag || '' });
        m.draftContent = '';
        uiCtx.renderModal();
        modalLayerEl?.querySelector('#td-note-quick-input')?.focus();
        notify('success', '已记录笔记');
        return true;
      }
      if (action === 'note-set-scope') {
        m.scope = actionEl.getAttribute('data-scope') || 'all';
        uiCtx.renderModal();
        return true;
      }
      if (action === 'note-set-tag-filter') {
        m.tagFilter = actionEl.getAttribute('data-tag') || 'all';
        uiCtx.renderModal();
        return true;
      }
      if (action === 'note-clear-search') {
        m.query = '';
        uiCtx.renderModal();
        return true;
      }
      if (action === 'note-start-edit') {
        const note = ensureNotesStore().find((x) => x.id === actionEl.getAttribute('data-id'));
        if (note) {
          m.editingId = note.id;
          m.editContent = note.content;
          m.editTag = note.tag || '';
          uiCtx.renderModal();
          modalLayerEl?.querySelector('#td-note-edit-text')?.focus();
        }
        return true;
      }
      if (action === 'note-pick-edit-tag') {
        const t = actionEl.getAttribute('data-tag') || '';
        m.editTag = m.editTag === t ? '' : t;
        modalLayerEl?.querySelectorAll("[data-action='note-pick-edit-tag']").forEach((btn) => {
          btn.classList.toggle('active', btn.getAttribute('data-tag') === m.editTag);
        });
        return true;
      }
      if (action === 'note-cancel-edit') {
        m.editingId = null;
        uiCtx.renderModal();
        return true;
      }
      if (action === 'note-save-edit') {
        const id = actionEl.getAttribute('data-id');
        const note = ensureNotesStore().find((x) => x.id === id);
        const text = (modalLayerEl?.querySelector('#td-note-edit-text')?.value ?? m.editContent ?? '').trim();
        if (!text) {
          notify('warning', '笔记内容不能为空');
          return true;
        }
        if (note) {
          note.content = text;
          note.tag = m.editTag || '';
          note.updatedAt = Date.now();
          saveStore(state.store);
        }
        m.editingId = null;
        uiCtx.renderModal();
        notify('success', '笔记已更新');
        return true;
      }
      if (action === 'note-pin') {
        const note = ensureNotesStore().find((x) => x.id === actionEl.getAttribute('data-id'));
        if (note) {
          note.pinned = !note.pinned;
          saveStore(state.store);
          uiCtx.renderModal();
        }
        return true;
      }
      if (action === 'note-copy') {
        const note = ensureNotesStore().find((x) => x.id === actionEl.getAttribute('data-id'));
        if (note) {
          copyToClipboard(note.content || '').then(() => notify('success', '笔记已复制')).catch(() => notify('error', '复制失败'));
        }
        return true;
      }
      if (action === 'note-del') {
        const id = actionEl.getAttribute('data-id');
        openConfirm({
          title: '删除笔记确认',
          message: '确定要删除这条笔记吗？',
          confirmText: '确认删除',
          onConfirm: () => {
            state.store.extensions.notes = ensureNotesStore().filter((x) => x.id !== id);
            if (m.editingId === id) m.editingId = null;
            saveStore(state.store);
            uiCtx.renderModal();
            notify('info', '笔记已删除');
          },
        });
        return true;
      }
    }

    return false;
  },

  handleInput(e) {
    const target = e.target;
    if (!target) return false;
    const id = target.id || '';
    if (id === 'td-fav-search' && state.modal?.type === 'favorites') {
      state.modal.query = target.value;
      scheduleJournalModalRender();
      return true;
    }
    if (id === 'td-note-search' && state.modal?.type === 'notes') {
      state.modal.query = target.value;
      scheduleJournalModalRender();
      return true;
    }
    if (id === 'td-note-quick-input' && state.modal?.type === 'notes') {
      state.modal.draftContent = target.value;
      return true;
    }
    if (id === 'td-note-edit-text' && state.modal?.type === 'notes') {
      state.modal.editContent = target.value;
      return true;
    }
    if (id === 'td-fav-pick-search' && state.previewCtx?.type === 'favPickMessages') {
      state.previewCtx.query = target.value;
      if (journalSearchTimer) clearTimeout(journalSearchTimer);
      journalSearchTimer = setTimeout(() => {
        journalSearchTimer = null;
        uiCtx.renderPreviewModal();
      }, 120);
      return true;
    }
    return false;
  },

  handleChange() {
    return false;
  },
};
