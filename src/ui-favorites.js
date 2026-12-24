import {
  escapeHtml, formatTime, genId, getST, getTH, hasTH, callTH,
  notify, copyToClipboard, downloadTextFile, logWarn,
} from './utils.js';
import {
  state, saveStore, readBackendJsonFile, writeBackendJsonFile,
} from './store.js';
import { isInActiveChat } from './worldbook-manager.js';
import {
  ICONS, uiCtx, openConfirm, confirmBySetting, openPrompt, withBtnLoading,
  renderTagCheckboxesHtml, renderTagManagerPopupHtml,
} from './ui-common.js';

const FAV_FILE_NAME = 'taverndeck_favorites.json';
const NOTE_FILE_NAME = 'taverndeck_notes.json';
const EXTRA_BLOCK_RE = /<(think|thinking|thought|UpdateVariable|status|status_bar|statusbar|state|mini_theater|theater|剧场|小剧场|状态栏|details)\b[^>]*>[\s\S]*?<\/\1>/gi;

const HL_COLORS = [
  { id: 'yellow', label: '荧光黄', bg: 'rgba(250, 204, 21, 0.48)', swatch: '#facc15' },
  { id: 'green', label: '薄荷绿', bg: 'rgba(52, 211, 153, 0.42)', swatch: '#34d399' },
  { id: 'blue', label: '天空蓝', bg: 'rgba(56, 189, 248, 0.42)', swatch: '#38bdf8' },
  { id: 'pink', label: '樱花粉', bg: 'rgba(244, 114, 182, 0.42)', swatch: '#f472b6' },
  { id: 'purple', label: '星云紫', bg: 'rgba(167, 139, 250, 0.44)', swatch: '#a78bfa' },
];
const HL_COLOR_MAP = Object.fromEntries(HL_COLORS.map((c) => [c.id, c.bg]));

function getPreviewFontSize() {
  const n = Number(state.store?.settings?.previewFontSize);
  return (!Number.isNaN(n) && n >= 11 && n <= 24) ? Math.round(n) : 13;
}

function normalizeHighlightItem(item) {
  if (!item) return null;
  if (typeof item === 'string') {
    const text = item.trim();
    return text ? { text, color: 'yellow' } : null;
  }
  if (typeof item === 'object' && typeof item.text === 'string') {
    const text = item.text.trim();
    if (!text) return null;
    return { text, color: HL_COLOR_MAP[item.color] ? item.color : 'yellow' };
  }
  return null;
}

function getNormalizedHighlights(fav) {
  return Array.isArray(fav?.highlights) ? fav.highlights.map(normalizeHighlightItem).filter(Boolean) : [];
}

function normalizeAnnotationItem(item) {
  if (!item || typeof item !== 'object') return null;
  const text = String(item.text || '').trim();
  const comment = String(item.comment || '').trim();
  if (!text) return null;
  return {
    id: String(item.id || genId()),
    text,
    comment,
    color: HL_COLOR_MAP[item.color] ? item.color : 'blue',
    createdAt: Number(item.createdAt) || Date.now(),
  };
}

function getNormalizedAnnotations(fav) {
  return Array.isArray(fav?.annotations) ? fav.annotations.map(normalizeAnnotationItem).filter(Boolean) : [];
}

function postToPreviewIframe(payload) {
  const iframe = uiCtx.getPreviewLayer()?.querySelector('iframe.td-regex-render-frame');
  if (iframe?.contentWindow) {
    try { iframe.contentWindow.postMessage(Object.assign({ source: 'td-fav-host' }, payload), '*'); } catch (e) {}
  }
}

function renderHlSwatchesHtml(activeColor) {
  const cur = HL_COLOR_MAP[activeColor] ? activeColor : 'yellow';
  return `<span class='td-hl-swatches'>${HL_COLORS.map((c) => (
    `<button type='button' class='td-hl-swatch ${c.id === cur ? 'is-active' : ''}' data-action='fav-set-hl-color' data-color='${c.id}' style='background:${c.swatch};' title='颜色：${c.label}'></button>`
  )).join('')}</span>`;
}

function renderFavHlPanelInnerHtml(fav, pc) {
  const hlCnt = getNormalizedHighlights(fav).length;
  const annoCnt = getNormalizedAnnotations(fav).length;
  const totalCnt = hlCnt + annoCnt;
  const curSel = String(pc.selectedText || '').trim();
  const activeColor = HL_COLOR_MAP[pc.hlColor] ? pc.hlColor : 'yellow';
  return `
    <div class='td-fav-hl-bar'>
      ${renderHlSwatchesHtml(activeColor)}
      <button type='button' class='td-btn xs ${curSel ? 'warn' : ''}' data-action='fav-add-highlight'>${curSel ? `高亮 (${curSel.length})` : '+ 高亮'}</button>
      <button type='button' class='td-btn xs ${curSel ? 'primary' : ''}' data-action='fav-add-annotation'>${curSel ? `批注 (${curSel.length})` : '+ 批注'}</button>
      ${curSel ? `
        <button type='button' class='td-btn xs' data-action='fav-sel-to-highlight'>存词句</button>
        <button type='button' class='td-btn xs' data-action='fav-sel-to-note'>记笔记</button>` : ''}
      <button type='button' class='td-btn xs' style='margin-left:auto;' data-action='fav-open-anno-mgr' title='管理、定位或批量删除高亮与批注'>${ICONS.list} 管理 (${totalCnt})</button>
    </div>`;
}

function renderFavFsSelBarInnerHtml(fav, pc) {
  const isEditMode = pc.fsMode === 'edit';
  if (!isEditMode) return '';
  const curSel = String(pc.selectedText || '').trim();
  const activeColor = HL_COLOR_MAP[pc.hlColor] ? pc.hlColor : 'yellow';
  const totalCount = getNormalizedHighlights(fav).length + getNormalizedAnnotations(fav).length;
  return `
    <div class='td-fav-fs-sel-row'>
      ${renderHlSwatchesHtml(activeColor)}
      <span class='td-fav-fs-sel-hint'>${curSel ? `已选 ${curSel.length} 字` : '编辑模式'}</span>
      ${totalCount > 0 ? `<button type='button' class='td-btn xs' data-action='fav-open-anno-mgr' style='margin-left:auto;'>管理 (${totalCount})</button>` : ''}
    </div>
    <div class='td-fav-fs-sel-row'>
      <button type='button' class='td-btn xs ${curSel ? 'warn' : ''}' data-action='fav-add-highlight'>${curSel ? '高亮' : '+ 高亮'}</button>
      <button type='button' class='td-btn xs ${curSel ? 'primary' : ''}' data-action='fav-add-annotation'>${curSel ? '批注' : '+ 批注'}</button>
      ${curSel ? `
        <button type='button' class='td-btn xs' data-action='fav-sel-to-highlight'>存词句</button>
        <button type='button' class='td-btn xs' data-action='fav-sel-to-note'>记笔记</button>` : ''}
    </div>`;
}

function syncFavSelectionUi(fav, pc) {
  const pl = uiCtx.getPreviewLayer();
  if (!pl || !fav || !pc) return;
  const panel = pl.querySelector("[data-role='fav-hl-panel']");
  if (panel) panel.innerHTML = renderFavHlPanelInnerHtml(fav, pc);
  const fsBar = pl.querySelector("[data-role='fav-fs-sel-bar']");
  if (fsBar) {
    const html = renderFavFsSelBarInnerHtml(fav, pc);
    fsBar.innerHTML = html;
    fsBar.classList.toggle('is-open', !!html);
  }
}

const favStore = {
  loaded: false,
  loading: false,
  metaTs: -1,
  items: [],
  folders: [],
  tagList: [],
};
let favWriteChain = Promise.resolve();
let favSearchTimer = null;
let selQuickBarEl = null;
let selChangeTimer = null;
let selListenersBound = false;
let pendingSelectionInfo = null;
let previewSwipeStart = null;

function scheduleFavRender(isPreview = false) {
  if (favSearchTimer) clearTimeout(favSearchTimer);
  favSearchTimer = setTimeout(() => {
    favSearchTimer = null;
    if (isPreview) uiCtx.renderPreviewModal();
    else uiCtx.renderModal();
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
  return { inChat: isInActiveChat(), charName, charId, chatId };
}

function getFavMeta() {
  return state.store?.extensions?.favoritesMeta || null;
}

async function ensureFavoritesLoaded(force = false) {
  const meta = getFavMeta();
  const curMetaTs = Number(meta?.updatedAt) || 0;
  if (!force && favStore.loaded && favStore.metaTs === curMetaTs) return favStore;
  if (favStore.loading) return favStore;
  favStore.loading = true;
  try {
    const doc = await readBackendJsonFile(FAV_FILE_NAME, meta?.fileName || '');
    favStore.items = Array.isArray(doc?.items) ? doc.items : [];
    favStore.folders = Array.isArray(doc?.folders) ? doc.folders : [];
    favStore.tagList = Array.isArray(doc?.tagList)
      ? Array.from(new Set(doc.tagList.map((s) => String(s || '').trim()).filter(Boolean)))
      : [];
    favStore.loaded = true;
    favStore.metaTs = curMetaTs;
  } catch (e) {
    logWarn('读取后端收藏夹文件失败', e);
    favStore.items = [];
    favStore.folders = [];
    favStore.tagList = [];
    favStore.loaded = true;
  } finally {
    favStore.loading = false;
  }
  return favStore;
}

function persistFavoritesToBackend() {
  const snapshot = {
    app: 'TavernDeck',
    updatedAt: Date.now(),
    folders: JSON.parse(JSON.stringify(favStore.folders)),
    tagList: favStore.tagList.slice(),
    items: JSON.parse(JSON.stringify(favStore.items)),
  };
  favWriteChain = favWriteChain.then(async () => {
    const prevMeta = getFavMeta();
    const res = await writeBackendJsonFile(FAV_FILE_NAME, snapshot, { prevFileName: prevMeta?.fileName || '' });
    state.store.extensions = state.store.extensions || {};
    state.store.extensions.favoritesMeta = {
      fileName: res.fileName || FAV_FILE_NAME,
      count: snapshot.items.length,
      folderCount: snapshot.folders.length,
      bytes: res.bytes,
      updatedAt: snapshot.updatedAt,
    };
    favStore.metaTs = snapshot.updatedAt;
    saveStore(state.store, { silent: true });
  }).catch((err) => {
    logWarn('写入后端收藏夹文件失败', err);
    notify('warning', `收藏夹写入后端失败：${err?.message || err}`);
  });
  return favWriteChain;
}

async function appendNoteToBackend(noteObj) {
  const ext = state.store.extensions = state.store.extensions || {};
  const meta = ext.notesMeta || null;
  const doc = (await readBackendJsonFile(NOTE_FILE_NAME, meta?.fileName || '')) || {};
  const items = Array.isArray(doc.items) ? doc.items : [];
  const folders = Array.isArray(doc.folders) ? doc.folders : [];
  const categories = Array.isArray(doc.categories) ? doc.categories : null;
  items.unshift(noteObj);
  const nextDoc = {
    app: 'TavernDeck',
    updatedAt: Date.now(),
    folders,
    ...(categories ? { categories } : {}),
    items,
  };
  const res = await writeBackendJsonFile(NOTE_FILE_NAME, nextDoc, { prevFileName: meta?.fileName || '' });
  ext.notesMeta = {
    fileName: res.fileName || NOTE_FILE_NAME,
    count: items.length,
    folderCount: folders.length,
    bytes: res.bytes,
    updatedAt: nextDoc.updatedAt,
  };
  saveStore(state.store, { silent: true });
}

function extractCleanBody(raw) {
  const src = String(raw || '');
  if (!src) return '';
  return src.replace(EXTRA_BLOCK_RE, '').replace(/\n{3,}/g, '\n\n').trim();
}

function hasExtraBlocks(raw) {
  const src = String(raw || '');
  if (!src) return false;
  EXTRA_BLOCK_RE.lastIndex = 0;
  return EXTRA_BLOCK_RE.test(src);
}

function parseTagsInput(raw) {
  return Array.from(new Set(
    String(raw || '').split(/[\n,，、\s]+/).map((s) => s.trim()).filter(Boolean).slice(0, 8),
  ));
}

function escapeJsonForScript(obj) {
  return JSON.stringify(obj ?? null).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
}

function isMobileSelectionViewport() {
  if (typeof window === 'undefined') return false;
  try { if (getST()?.isMobile?.()) return true; } catch (e) {}
  if (window.innerWidth <= 768) return true;
  try { if (window.matchMedia?.('(pointer: coarse)')?.matches) return true; } catch (e) {}
  return false;
}

function sanitizeRenderHtml(rawHtml) {
  const str = String(rawHtml ?? '');
  if (!str) return '';
  try {
    const doc = new DOMParser().parseFromString(`<div>${str}</div>`, 'text/html');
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

function tryReadSingleFloorVars(id) {
  const opt = { type: 'message', message_id: id };
  const candidates = [];
  try {
    if (window.Mvu?.getMvuData) {
      const d = window.Mvu.getMvuData(opt);
      if (d && typeof d === 'object') candidates.push(d);
    }
  } catch (e) {}
  try {
    if (hasTH('getVariables')) {
      const d = callTH('getVariables', opt);
      if (d && typeof d === 'object') candidates.push(d);
    }
  } catch (e) {}
  try {
    if (hasTH('getChatMessages')) {
      const msg = callTH('getChatMessages', id, { include_swipes: true })?.[0];
      if (msg?.data && typeof msg.data === 'object') candidates.push(msg.data);
      const swData = Array.isArray(msg?.swipes_data) ? msg.swipes_data[Number(msg?.swipe_id) || 0] : null;
      if (swData && typeof swData === 'object') candidates.push(swData);
    }
  } catch (e) {}
  try {
    const rawChat = getST()?.chat?.[id];
    const swIdx = Number(rawChat?.swipe_id) || 0;
    const v = Array.isArray(rawChat?.variables)
      ? (rawChat.variables[swIdx] ?? rawChat.variables[0])
      : (rawChat?.variables && typeof rawChat.variables === 'object' ? rawChat.variables[swIdx] : null);
    if (v && typeof v === 'object') candidates.push(v);
  } catch (e) {}

  return candidates.find((d) => d?.stat_data && typeof d.stat_data === 'object')
    || candidates.find((d) => d && Object.keys(d).length > 0)
    || null;
}

function captureFloorMvuSnapshot(floorId) {
  if (typeof floorId !== 'number' || Number.isNaN(floorId) || floorId < 0) return null;
  let best = tryReadSingleFloorVars(floorId);
  if (!best || !best.stat_data) {
    for (let id = floorId - 1; id >= 0; id--) {
      const cand = tryReadSingleFloorVars(id);
      if (cand?.stat_data && typeof cand.stat_data === 'object') { best = cand; break; }
      if (!best && cand) best = cand;
    }
  }
  if (!best && hasTH('getVariables')) {
    try {
      const chatVars = callTH('getVariables', { type: 'chat' });
      if (chatVars && typeof chatVars === 'object' && Object.keys(chatVars).length > 0) best = chatVars;
    } catch (e) {}
  }
  if (!best) return null;
  try { return JSON.parse(JSON.stringify(best)); } catch (e) { return null; }
}

function resolveMvuPathValue(rootObj, rawPath) {
  if (!rootObj || typeof rootObj !== 'object') return undefined;
  const parts = String(rawPath || '').trim().replace(/\[(\d+)\]/g, '.$1').split('.').filter(Boolean);
  let cur = rootObj;
  for (let i = 0; i < parts.length; i++) {
    if (cur === null || cur === undefined || typeof cur !== 'object') return undefined;
    if (!Object.prototype.hasOwnProperty.call(cur, parts[i])) return undefined;
    cur = cur[parts[i]];
  }
  return cur;
}

function resolveMvuMacrosInText(text, mvuData) {
  const src = String(text || '');
  if (!src || !mvuData || typeof mvuData !== 'object') return src;
  return src.replace(/\{\{\s*(get_message_variable|getvar)\s*::\s*([^}]+?)\s*\}\}/gi, (m, _op, path) => {
    const p = String(path || '').trim();
    let val = resolveMvuPathValue(mvuData, p);
    if (val === undefined && mvuData.stat_data) val = resolveMvuPathValue(mvuData.stat_data, p.replace(/^stat_data\./, ''));
    if (val === undefined) return m;
    if (val === null) return '';
    if (typeof val === 'object') {
      if (Array.isArray(val) && val.length >= 1 && (typeof val[0] !== 'object' || val[0] === null)) return String(val[0]);
      try { return JSON.stringify(val); } catch (e) { return m; }
    }
    return String(val);
  });
}

function applyIdempotentJsonPatch(mvuData, rawText) {
  const src = String(rawText || '');
  if (!src || !/<json_patch\b/i.test(src)) return mvuData;
  const base = mvuData && typeof mvuData === 'object' ? JSON.parse(JSON.stringify(mvuData)) : { initialized_lorebooks: {}, stat_data: {} };
  if (!base.stat_data || typeof base.stat_data !== 'object') base.stat_data = {};
  const patchRe = /<json_patch\b[^>]*>([\s\S]*?)<\/json_patch>/gi;
  let match;
  while ((match = patchRe.exec(src)) !== null) {
    const body = String(match[1] || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
    if (!body) continue;
    let ops = null;
    try { ops = JSON.parse(body); } catch (e) { continue; }
    if (!Array.isArray(ops)) continue;
    ops.forEach((op) => {
      if (!op || op.op !== 'replace' || typeof op.path !== 'string') return;
      const segs = op.path.replace(/^\/+/, '').split('/').map((s) => s.replace(/~1/g, '/').replace(/~0/g, '~')).filter(Boolean);
      if (!segs.length) return;
      if (segs[0] === 'stat_data' && segs.length > 1) segs.shift();
      let cur = base.stat_data;
      for (let i = 0; i < segs.length - 1; i++) {
        if (cur[segs[i]] === null || cur[segs[i]] === undefined || typeof cur[segs[i]] !== 'object') cur[segs[i]] = {};
        cur = cur[segs[i]];
      }
      const last = segs[segs.length - 1];
      const existing = cur[last];
      if (Array.isArray(existing) && existing.length === 2 && typeof existing[1] === 'string' && !Array.isArray(op.value)) existing[0] = op.value;
      else cur[last] = op.value;
    });
  }
  return base;
}

function getEffectiveMvuDataForFav(fav) {
  let base = null;
  if (fav?.mvuSnapshot && typeof fav.mvuSnapshot === 'object') base = fav.mvuSnapshot;
  else {
    const meta = getCurrentChatMeta();
    if (fav && meta.chatId && fav.chatId === meta.chatId && typeof fav.floorId === 'number') base = captureFloorMvuSnapshot(fav.floorId);
  }
  return (fav?.content && /<json_patch\b/i.test(fav.content)) ? applyIdempotentJsonPatch(base, fav.content) : base;
}

function compileTavernRegexPattern(rawPattern) {
  const raw = String(rawPattern || '');
  if (!raw) return null;
  try {
    const parsed = getTH()?.builtin?.parseRegexFromString?.(raw);
    if (parsed instanceof RegExp) return parsed;
  } catch (e) {}
  const m = raw.match(/^\/([\s\S]*)\/([gimsuydv]*)$/);
  try { return m ? new RegExp(m[1], m[2]) : new RegExp(raw, 'g'); } catch (e) { return null; }
}

function applyRegexListToText(text, regexList, source) {
  let out = String(text || '');
  const srcKey = source === 'user_input' ? 'user_input' : 'ai_output';
  (Array.isArray(regexList) ? regexList : []).forEach((r) => {
    if (!r || !r.enabled || !r.destination?.display || (r.source && !r.source[srcKey])) return;
    const re = compileTavernRegexPattern(r.find_regex);
    if (!re) return;
    const repTpl = String(r.replace_string ?? '');
    const trims = Array.isArray(r.trim_strings) ? r.trim_strings.filter(Boolean) : [];
    try {
      out = out.replace(re, (...args) => {
        const fullMatch = args[0];
        const hasGroupsObj = typeof args[args.length - 1] === 'object' && args[args.length - 1] !== null;
        const groupsObj = hasGroupsObj ? args[args.length - 1] : null;
        const offset = Number(hasGroupsObj ? args[args.length - 3] : args[args.length - 2]) || 0;
        const captures = hasGroupsObj ? args.slice(1, -3) : args.slice(1, -2);
        let trimmed = fullMatch;
        trims.forEach((t) => { trimmed = trimmed.split(t).join(''); });
        return repTpl.replace(/\{\{match\}\}/gi, () => trimmed).replace(/\$([1-9]\d*|&|\$|`|'|<([^>]+)>)/g, (tok, key, gName) => {
          if (key === '$') return '$';
          if (key === '&') return trimmed;
          if (key === '`') return out.slice(0, offset);
          if (key === "'") return out.slice(offset + fullMatch.length);
          if (gName) return (groupsObj && groupsObj[gName] !== undefined) ? String(groupsObj[gName]) : '';
          const idx = Number(key) - 1;
          return (idx >= 0 && idx < captures.length) ? String(captures[idx] ?? '') : tok;
        });
      });
    } catch (e) {}
  });
  return out;
}

function captureRenderedCache(rawText, role, charName, mvuData) {
  let text = String(rawText || '');
  if (!text) return '';
  const source = role === 'user' ? 'user_input' : 'ai_output';
  if (mvuData) text = resolveMvuMacrosInText(text, mvuData);
  if (hasTH('substitudeMacros')) { try { text = callTH('substitudeMacros', text); } catch (e) {} }
  if (hasTH('formatAsTavernRegexedString')) {
    try { text = callTH('formatAsTavernRegexedString', text, source, 'display', charName ? { character_name: charName } : {}); } catch (e) {
      if (charName) { try { text = callTH('formatAsTavernRegexedString', text, source, 'display', {}); } catch (e2) {} }
    }
  }
  return text;
}

function buildFavBridgeScript(highlights = [], annotations = [], fontSize = 13, isEmbed = false) {
  const normHl = (Array.isArray(highlights) ? highlights : []).map(normalizeHighlightItem).filter(Boolean);
  const normAn = (Array.isArray(annotations) ? annotations : []).map(normalizeAnnotationItem).filter(Boolean);
  const hlJson = escapeJsonForScript(normHl);
  const anJson = escapeJsonForScript(normAn);
  const cmapJson = escapeJsonForScript(HL_COLOR_MAP);
  const swMapJson = escapeJsonForScript(Object.fromEntries(HL_COLORS.map((c) => [c.id, c.swatch])));
  const fsNum = (!Number.isNaN(Number(fontSize)) && Number(fontSize) >= 11 && Number(fontSize) <= 24) ? Math.round(Number(fontSize)) : 13;
  return `<style>.td-fav-mark{background:rgba(250,204,21,0.48);color:inherit;border-radius:3px;padding:0 2px;cursor:pointer;}.td-fav-anno{border-bottom:2px dashed #38bdf8;background:rgba(56,189,248,0.16);border-radius:2px;padding:0 2px;cursor:pointer;}body.td-is-reader{padding:18px 18px 110px!important;line-height:1.85!important;}body.td-is-reader p{margin:0 0 12px!important;}@keyframes tdFavPulse{0%,100%{box-shadow:0 0 0 2px rgba(99,102,241,0.85);}50%{box-shadow:0 0 0 6px rgba(99,102,241,0.25);}}.td-fav-pulse{animation:tdFavPulse 0.9s ease-in-out 2;}</style><script>(function(){
  var __HL=${hlJson},__AN=${anJson},__CM=${cmapJson},__SW=${swMapJson},__IS_EMBED=${isEmbed ? 'true' : 'false'};
  function __clearMarks(){
    var ms=document.querySelectorAll('mark.td-fav-mark,span.td-fav-anno');
    for(var i=0;i<ms.length;i++){
      var m=ms[i],p=m.parentNode;
      if(!p)continue;
      p.replaceChild(document.createTextNode(m.textContent||''),m);
      if(p.normalize)p.normalize();
    }
  }
  function __applyMarks(){
    __clearMarks();
    if(!document.body)return;
    var hlItems=(__HL||[]).map(function(h){return typeof h==='string'?{text:h,color:'yellow'}:h;}).filter(function(h){return h&&h.text;});
    var anItems=(__AN||[]).filter(function(a){return a&&a.text;});
    if(!hlItems.length&&!anItems.length)return;
    var metaByText={};
    hlItems.forEach(function(h){if(!metaByText[h.text])metaByText[h.text]={bg:__CM[h.color]||__CM.yellow,anno:null};});
    anItems.forEach(function(a){
      if(!metaByText[a.text])metaByText[a.text]={bg:__CM[a.color]||__CM.blue,anno:a};
      else metaByText[a.text].anno=a;
    });
    var skip={SCRIPT:1,STYLE:1,TEXTAREA:1,IFRAME:1,MARK:1,NOSCRIPT:1};
    var walker=document.createTreeWalker(document.body,NodeFilter.SHOW_TEXT,null),nodes=[],n;
    while((n=walker.nextNode())){if(n.nodeValue&&n.nodeValue.trim()&&n.parentElement&&!skip[n.parentElement.tagName]&&!n.parentElement.classList.contains('td-fav-anno'))nodes.push(n);}
    var esc=Object.keys(metaByText).sort(function(a,b){return b.length-a.length;}).map(function(s){return s.replace(/[.*+?^\${}()|[\\]\\\\]/g,'\\\\$&');});
    if(!esc.length)return;
    var re=new RegExp('('+esc.join('|')+')','g');
    nodes.forEach(function(node){
      var txt=node.nodeValue,parts=txt.split(re);
      if(parts.length<=1)return;
      var frag=document.createDocumentFragment();
      parts.forEach(function(part,idx){
        if(!part)return;
        if(idx%2===1){
          var info=metaByText[part];
          if(info&&info.anno){
            var sp=document.createElement('span');
            sp.className='td-fav-anno';
            sp.setAttribute('data-anno-id',info.anno.id||'');
            sp.title=info.anno.comment?('批注：'+info.anno.comment):'点击编辑批注';
            sp.style.background=info.bg||__CM.blue;
            sp.style.borderBottomColor=__SW[info.anno.color]||'#38bdf8';
            sp.textContent=part;
            frag.appendChild(sp);
          }else{
            var m=document.createElement('mark');m.className='td-fav-mark';m.style.background=(info&&info.bg)||__CM.yellow;m.textContent=part;frag.appendChild(m);
          }
        }
        else frag.appendChild(document.createTextNode(part));
      });
      if(node.parentNode)node.parentNode.replaceChild(frag,node);
    });
  }
  function __applyFontSize(px){
    var n=Number(px);if(isNaN(n)||n<11||n>24)return;
    document.documentElement.style.fontSize=n+'px';
    if(document.body)document.body.style.fontSize=n+'px';
  }
  function __relayToChildren(msg){
    var fs=document.querySelectorAll('iframe.td-fav-embed-frame');
    for(var i=0;i<fs.length;i++){try{if(fs[i].contentWindow)fs[i].contentWindow.postMessage(msg,'*');}catch(e){}}
  }
  if(!__IS_EMBED)__applyFontSize(${fsNum});
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',function(){if(!__IS_EMBED)__applyFontSize(${fsNum});__applyMarks();});else __applyMarks();
  setTimeout(__applyMarks,180);
  if(__IS_EMBED){
    var __lastEmbedH=0,__ehTimer=null;
    function __measureEmbedH(){
      var body=document.body;if(!body)return 0;
      var bTop=body.getBoundingClientRect().top,maxB=0,cs=null;
      try{cs=window.getComputedStyle(body);}catch(e){}
      var padB=cs?(parseFloat(cs.paddingBottom)||0):0,kids=body.children;
      for(var i=0;i<kids.length;i++){
        var el=kids[i];if(!el||el.tagName==='SCRIPT'||el.tagName==='STYLE'||el.tagName==='NOSCRIPT')continue;
        var ecs=null;try{ecs=window.getComputedStyle(el);}catch(e){}
        if(ecs&&(ecs.display==='none'||ecs.position==='fixed'))continue;
        var r=el.getBoundingClientRect(),mb=ecs?(parseFloat(ecs.marginBottom)||0):0;
        if(r.height>0||r.bottom>bTop){var bot=r.bottom-bTop+mb;if(bot>maxB)maxB=bot;}
      }
      var h=Math.ceil(maxB+padB);
      if(h<36){var sh=body.scrollHeight||0;if(sh>h)h=Math.ceil(sh);}
      return Math.max(36,Math.min(h+4,8000));
    }
    function __postEmbedH(force){
      var h=__measureEmbedH();if(!h)return;
      if(!force&&Math.abs(h-__lastEmbedH)<2)return;
      __lastEmbedH=h;
      try{window.parent.postMessage({source:'td-fav-preview',type:'embedHeight',height:h},'*');}catch(e){}
    }
    function __schedEmbedH(delay){
      if(__ehTimer)clearTimeout(__ehTimer);
      __ehTimer=setTimeout(function(){__ehTimer=null;__postEmbedH(false);},delay||40);
    }
    if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',function(){__postEmbedH(true);__schedEmbedH(160);});
    else{__postEmbedH(true);__schedEmbedH(160);}
    window.addEventListener('load',function(){__postEmbedH(true);__schedEmbedH(240);});
    document.addEventListener('toggle',function(){__schedEmbedH(20);setTimeout(function(){__postEmbedH(false);},220);},true);
    document.addEventListener('click',function(){__schedEmbedH(60);setTimeout(function(){__postEmbedH(false);},280);},true);
    document.addEventListener('transitionend',function(){__schedEmbedH(30);},true);
    document.addEventListener('animationend',function(){__schedEmbedH(30);},true);
    if(typeof ResizeObserver==='function'){
      try{var __ro=new ResizeObserver(function(){__schedEmbedH(40);});if(document.body)__ro.observe(document.body);else document.addEventListener('DOMContentLoaded',function(){if(document.body)__ro.observe(document.body);});}catch(e){}
    }
    if(typeof MutationObserver==='function'){
      try{var __mo=new MutationObserver(function(){__schedEmbedH(60);});var __startMo=function(){if(document.body)__mo.observe(document.body,{childList:true,subtree:true,attributes:true});};if(document.body)__startMo();else document.addEventListener('DOMContentLoaded',__startMo);}catch(e){}
    }
    setTimeout(function(){__postEmbedH(false);},600);
    setTimeout(function(){__postEmbedH(false);},1400);
  }
  function __scrollToText(needle){
    var t=String(needle||'').trim();if(!t)return false;
    var els=document.querySelectorAll('mark.td-fav-mark,span.td-fav-anno');
    for(var i=0;i<els.length;i++){
      var el=els[i],txt=(el.textContent||'').trim();
      if(txt===t||txt.indexOf(t)>=0||t.indexOf(txt)>=0){
        try{el.scrollIntoView({behavior:'smooth',block:'center'});}catch(e){}
        el.classList.remove('td-fav-pulse');void el.offsetWidth;el.classList.add('td-fav-pulse');
        setTimeout(function(x){x.classList.remove('td-fav-pulse');},2000,el);
        return true;
      }
    }
    return false;
  }
  document.addEventListener('click',function(ev){
    var s=window.getSelection?window.getSelection():null;
    if(s&&!s.isCollapsed&&String(s.toString()||'').trim().length>0)return;
    var an=ev.target&&ev.target.closest?ev.target.closest('span.td-fav-anno[data-anno-id]'):null;
    if(an){
      var aid=an.getAttribute('data-anno-id');
      if(aid){ev.preventDefault();ev.stopPropagation();try{window.parent.postMessage({source:'td-fav-preview',type:'annoClick',id:aid},'*');}catch(e){}}
      return;
    }
    var mk=ev.target&&ev.target.closest?ev.target.closest('mark.td-fav-mark'):null;
    if(mk){
      var mtxt=String(mk.textContent||'').trim();
      if(mtxt){ev.preventDefault();ev.stopPropagation();try{window.parent.postMessage({source:'td-fav-preview',type:'hlClick',text:mtxt},'*');}catch(e){}}
    }
  });
  var __t=null,__sw=null;
  function __postSel(){
    var s=window.getSelection?window.getSelection():null;
    var txt=s&&!s.isCollapsed?String(s.toString()||'').trim():'';
    try{window.parent.postMessage({source:'td-fav-preview',type:'sel',text:txt},'*');}catch(e){}
  }
  document.addEventListener('selectionchange',function(){if(__t)clearTimeout(__t);__t=setTimeout(__postSel,120);});
  document.addEventListener('mouseup',function(){setTimeout(__postSel,30);});
  document.addEventListener('touchstart',function(ev){
    if(ev.touches&&ev.touches.length===1)__sw={x:ev.touches[0].clientX,y:ev.touches[0].clientY,t:Date.now()};
    else __sw=null;
  },{passive:true});
  document.addEventListener('touchend',function(ev){
    setTimeout(__postSel,80);
    if(!__sw||!ev.changedTouches||!ev.changedTouches.length)return;
    var s=window.getSelection?window.getSelection():null;
    if(s&&!s.isCollapsed&&String(s.toString()||'').trim().length>0){__sw=null;return;}
    var dx=ev.changedTouches[0].clientX-__sw.x,dy=ev.changedTouches[0].clientY-__sw.y,dt=Date.now()-__sw.t;
    __sw=null;
    if(dt<550&&Math.abs(dx)>=68&&Math.abs(dx)>Math.abs(dy)*1.7){
      try{window.parent.postMessage({source:'td-fav-preview',type:'swipe',dir:dx<0?1:-1},'*');}catch(e){}
    }
  },{passive:true});
  window.addEventListener('message',function(ev){
    var d=ev.data;if(!d)return;
    if(d.source==='td-fav-preview'&&d.type==='embedHeight'&&!__IS_EMBED){
      var fs=document.querySelectorAll('iframe.td-fav-embed-frame'),nh=Math.ceil(Number(d.height)||0);
      if(nh>0){
        var clamped=Math.max(36,Math.min(nh,8000));
        for(var i=0;i<fs.length;i++){
          if(fs[i].contentWindow===ev.source){fs[i].style.height=clamped+'px';break;}
        }
      }
      return;
    }
    if(d.source==='td-fav-preview'&&(d.type==='sel'||d.type==='err'||d.type==='swipe'||d.type==='annoClick'||d.type==='hlClick')){try{window.parent.postMessage(d,'*');}catch(e){}}
    else if(d.source==='td-fav-host'){
      if(d.type==='setHighlights'){__HL=Array.isArray(d.highlights)?d.highlights:[];__applyMarks();__relayToChildren(d);}
      else if(d.type==='setAnnotations'){__AN=Array.isArray(d.annotations)?d.annotations:[];__applyMarks();__relayToChildren(d);}
      else if(d.type==='setFontSize'){__applyFontSize(d.fontSize);__relayToChildren(d);}
      else if(d.type==='setReaderMode'){if(document.body)document.body.classList.toggle('td-is-reader',!!d.isReader);__relayToChildren(d);}
      else if(d.type==='scrollToText'){if(!__scrollToText(d.text))__relayToChildren(d);}
      else if(d.type==='clearSelection'){try{if(window.getSelection)window.getSelection().removeAllRanges();}catch(e){}__relayToChildren(d);}
    }
  });
})();<\/script>`;
}

function buildMvuShimScript(mvuData, floorId, embedMeta = null) {
  const userName = String(embedMeta?.userName || '').trim();
  let preparedMvu = mvuData && typeof mvuData === 'object' ? JSON.parse(JSON.stringify(mvuData)) : { initialized_lorebooks: {}, stat_data: {} };
  if (!preparedMvu.stat_data || typeof preparedMvu.stat_data !== 'object') {
    const initBooks = (preparedMvu.initialized_lorebooks && typeof preparedMvu.initialized_lorebooks === 'object') ? preparedMvu.initialized_lorebooks : {};
    const inner = {};
    Object.keys(preparedMvu).forEach((k) => { if (k !== 'initialized_lorebooks') inner[k] = preparedMvu[k]; });
    preparedMvu = { initialized_lorebooks: initBooks, stat_data: inner };
  }
  if (userName && Object.prototype.hasOwnProperty.call(preparedMvu.stat_data, userName) && Object.prototype.hasOwnProperty.call(preparedMvu.stat_data, '{{user}}') && typeof preparedMvu.stat_data[userName] === 'object' && preparedMvu.stat_data[userName] !== null) {
    preparedMvu.stat_data['{{user}}'] = JSON.parse(JSON.stringify(preparedMvu.stat_data[userName]));
  }
  const mvuJson = escapeJsonForScript(preparedMvu);
  const floorVal = (typeof floorId === 'number' && !Number.isNaN(floorId)) ? floorId : 0;
  const metaJson = escapeJsonForScript({ userName: userName || 'User', speaker: embedMeta?.speaker || '', role: embedMeta?.role || 'assistant', message: embedMeta?.message || '' });

  return `<script>(function(){
  var __TD_MVU=${mvuJson},__TD_FLOOR=${floorVal},__TD_META=${metaJson},__TD_EV={};
  function __clone(v){try{return JSON.parse(JSON.stringify(v));}catch(e){return v;}}
  function __getVars(){return __clone(__TD_MVU||{initialized_lorebooks:{},stat_data:{}});}
  function __getAll(){var b=__clone(__TD_MVU||{});return(b&&b.stat_data&&typeof b.stat_data==='object')?Object.assign({},b,b.stat_data):b;}
  function __getChatMsgs(){var v=__getVars();return[{message_id:__TD_FLOOR,name:__TD_META.speaker||'',role:__TD_META.role||'assistant',is_hidden:false,is_user:__TD_META.role==='user',is_system:false,swipe_id:0,mes:__TD_META.message||'',message:__TD_META.message||'',data:v,variables:[__clone(v)],extra:{}}];}
  function __onEv(t,f){if(typeof f!=='function')return{stop:function(){}};(__TD_EV[t]=__TD_EV[t]||[]).push(f);return{stop:function(){if(__TD_EV[t])__TD_EV[t]=__TD_EV[t].filter(function(x){return x!==f;});}};}
  function __offEv(t,f){if(!__TD_EV[t])return;if(!f)delete __TD_EV[t];else __TD_EV[t]=__TD_EV[t].filter(function(x){return x!==f;});}
  function __emitEv(t){var a=Array.prototype.slice.call(arguments,1);(__TD_EV[t]||[]).slice().forEach(function(f){try{f.apply(null,a);}catch(e){}});return Promise.resolve();}
  function __macro(s){return String(s==null?'':s).replace(/\\{\\{\\s*user\\s*\\}\\}/gi,__TD_META.userName||'User').replace(/\\{\\{\\s*char\\s*\\}\\}/gi,__TD_META.speaker||'');}
  function __toPath(p){return Array.isArray(p)?p:String(p==null?'':p).replace(/\\[(\\d+)\\]/g,'.$1').split('.').filter(Boolean);}
  function __get(o,p,d){var ps=__toPath(p),c=o;for(var i=0;i<ps.length;i++){if(c==null||typeof c!=='object'||!Object.prototype.hasOwnProperty.call(c,ps[i]))return d;c=c[ps[i]];}return c===undefined?d:c;}
  function __postErr(m){try{window.parent.postMessage({source:'td-fav-preview',type:'err',message:String(m||'Unknown error').slice(0,260)},'*');}catch(e){}}
  window.addEventListener('error',function(ev){if(ev&&ev.message)__postErr(ev.message);});
  window.addEventListener('unhandledrejection',function(ev){var r=ev&&ev.reason;__postErr(r&&r.message?r.message:String(r||'Promise rejected'));});
  if(!window._){window._={get:__get,has:function(o,p){return __get(o,p,undefined)!==undefined;},set:function(o,p,v){if(!o||typeof o!=='object')return o;var ps=__toPath(p),c=o;for(var i=0;i<ps.length-1;i++){if(c[ps[i]]==null||typeof c[ps[i]]!=='object')c[ps[i]]={};c=c[ps[i]];}if(ps.length)c[ps[ps.length-1]]=v;return o;},cloneDeep:__clone,isArray:Array.isArray,isObject:function(v){return v!==null&&(typeof v==='object'||typeof v==='function');},isNil:function(v){return v==null;},isNumber:function(v){return typeof v==='number'&&!Number.isNaN(v);},isString:function(v){return typeof v==='string';},isEmpty:function(v){if(v==null)return true;if(Array.isArray(v)||typeof v==='string')return!v.length;return typeof v==='object'&&!Object.keys(v).length;},clamp:function(n,l,h){return Math.min(Math.max(n,l),h);},escape:function(s){return String(s==null?'':s).replace(/[&<>"']/g,function(c){return({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c];});}};}
  window.getCurrentMessageId=function(){return __TD_FLOOR;};window.getLastMessageId=function(){return __TD_FLOOR;};window.getIframeName=function(){return'TH-message--'+__TD_FLOOR+'--0';};
  window.getCurrentCharacterName=function(){return __TD_META.speaker||'';};window.getCurrentCharacterId=function(){return __TD_META.speaker||'';};
  window.errorCatched=function(fn){return fn;};window.getVariables=__getVars;window.getAllVariables=__getAll;window.getChatMessages=__getChatMsgs;window.substitudeMacros=__macro;window.triggerSlash=function(){return Promise.resolve('');};
  window.eventOn=__onEv;window.eventOnce=__onEv;window.eventMakeLast=__onEv;window.eventMakeFirst=__onEv;window.eventRemoveListener=__offEv;window.eventEmit=__emitEv;window.eventEmitAndWait=function(){__emitEv.apply(null,arguments);};
  window.toastr=window.toastr||{info:function(){},success:function(){},warning:function(){},error:function(){},clear:function(){},remove:function(){}};
  window.Mvu=window.Mvu||{events:{VARIABLE_INITIALIZED:'mag_variable_initiailized',VARIABLE_UPDATE_STARTED:'mag_variable_update_started',COMMAND_PARSED:'mag_command_parsed',VARIABLE_UPDATE_ENDED:'mag_variable_update_ended',BEFORE_MESSAGE_UPDATE:'mag_before_message_update'},getMvuData:__getVars,replaceMvuData:function(){return Promise.resolve();},parseMessage:function(){return Promise.resolve(__getVars());},isDuringExtraAnalysis:function(){return false;}};
  window.TavernHelper=window.TavernHelper||{getVariables:__getVars,getAllVariables:__getAll,getChatMessages:__getChatMsgs,getCurrentMessageId:window.getCurrentMessageId,getLastMessageId:window.getLastMessageId,getIframeName:window.getIframeName,getCurrentCharacterName:window.getCurrentCharacterName,getCurrentCharacterId:window.getCurrentCharacterId,errorCatched:window.errorCatched,substitudeMacros:__macro,triggerSlash:window.triggerSlash,eventOn:__onEv,eventOnce:__onEv,eventEmit:__emitEv,builtin:{renderMarkdown:function(s){return String(s==null?'':s);},uuidv4:function(){return'td-fav';}}};
  window.SillyTavern=window.SillyTavern||{getContext:function(){var ms=__getChatMsgs(),arr=ms.slice();if(__TD_FLOOR>0&&__TD_FLOOR<5000)arr[__TD_FLOOR]=ms[0];return{chat:arr,name1:__TD_META.userName||'User',name2:__TD_META.speaker||'',chatId:'td-fav-preview'};}};
  window.waitGlobalInitialized=function(n){return Promise.resolve(n==='Mvu'?window.Mvu:window[n]);};
  function __fireReady(){var v=__getVars();__emitEv('mag_variable_update_ended',v,v);__emitEv('mag_variable_initiailized',v,0);}
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',function(){setTimeout(__fireReady,60);},{once:true});else setTimeout(__fireReady,60);
  if(!window.$&&!window.jQuery){
    var __kebab=function(s){return String(s).replace(/([A-Z])/g,'-$1').toLowerCase();},__camel=function(s){return String(s).replace(/-([a-z])/g,function(_,c){return c.toUpperCase();});},__ws=function(s){return String(s==null?'':s).trim().split(/\\s+/).filter(Boolean);};
    var __parse=function(h){var t=document.createElement('template');t.innerHTML=String(h||'').trim();return Array.prototype.slice.call(t.content.childNodes);};
    var __nodes=function(a){if(a==null||a===false)return[];if(a instanceof __JQ)return a.toArray();if(typeof a==='string')return __parse(a);if(a.nodeType)return[a];if(Array.isArray(a)){var o=[];a.forEach(function(x){o=o.concat(__nodes(x));});return o;}return[document.createTextNode(String(a))];};
    var __rdy=function(f){if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',f,{once:true});else setTimeout(f,0);};
    var __JQ=function(sel,ctx){if(!(this instanceof __JQ))return new __JQ(sel,ctx);var ns=[];if(!sel)ns=[];else if(typeof sel==='function'){__rdy(sel);return this;}else if(sel instanceof __JQ)ns=sel.toArray();else if(typeof sel==='string'){var tr=sel.trim();if(/^\\s*</.test(tr))ns=__parse(tr);else{var rt=ctx?((ctx instanceof __JQ)?(ctx[0]||document):ctx):document;try{ns=Array.prototype.slice.call(rt.querySelectorAll(tr));}catch(e){ns=[];}}}else if(sel.nodeType||sel===window||sel===document)ns=[sel];else if(typeof sel.length==='number')ns=Array.prototype.slice.call(sel).filter(Boolean);this.length=ns.length;for(var i=0;i<ns.length;i++)this[i]=ns[i];};
    __JQ.prototype={constructor:__JQ,length:0,toArray:function(){return Array.prototype.slice.call(this,0,this.length);},get:function(i){return i===undefined?this.toArray():this[i<0?this.length+i:i];},eq:function(i){var e=this.get(i);return __JQ(e?[e]:[]);},first:function(){return this.eq(0);},last:function(){return this.eq(-1);},
      each:function(cb){for(var i=0;i<this.length;i++){if(cb.call(this[i],i,this[i])===false)break;}return this;},ready:function(f){if(typeof f==='function')__rdy(f);return this;},
      find:function(s){var o=[];this.each(function(_,el){if(el&&el.querySelectorAll){try{var f=el.querySelectorAll(s);for(var j=0;j<f.length;j++)if(o.indexOf(f[j])<0)o.push(f[j]);}catch(e){}}});return __JQ(o);},
      closest:function(s){var o=[];this.each(function(_,el){if(el&&el.closest){try{var m=el.closest(s);if(m&&o.indexOf(m)<0)o.push(m);}catch(e){}}});return __JQ(o);},
      parent:function(s){var o=[];this.each(function(_,el){var p=el&&el.parentElement;if(p&&(!s||(p.matches&&p.matches(s)))&&o.indexOf(p)<0)o.push(p);});return __JQ(o);},
      children:function(s){var o=[];this.each(function(_,el){if(el&&el.children)for(var j=0;j<el.children.length;j++){var c=el.children[j];if((!s||(c.matches&&c.matches(s)))&&o.indexOf(c)<0)o.push(c);}});return __JQ(o);},
      siblings:function(s){var o=[];this.each(function(_,el){var p=el&&el.parentElement;if(p)for(var j=0;j<p.children.length;j++){var c=p.children[j];if(c!==el&&(!s||(c.matches&&c.matches(s)))&&o.indexOf(c)<0)o.push(c);}});return __JQ(o);},
      next:function(s){var o=[];this.each(function(_,el){var n=el&&el.nextElementSibling;if(n&&(!s||(n.matches&&n.matches(s))))o.push(n);});return __JQ(o);},
      prev:function(s){var o=[];this.each(function(_,el){var n=el&&el.previousElementSibling;if(n&&(!s||(n.matches&&n.matches(s))))o.push(n);});return __JQ(o);},
      filter:function(s){var o=[];this.each(function(i,el){if(typeof s==='function'){if(s.call(el,i,el))o.push(el);}else if(el&&el.matches&&el.matches(s))o.push(el);});return __JQ(o);},
      is:function(s){for(var i=0;i<this.length;i++){var el=this[i];if(typeof s==='string'&&el&&el.matches){try{if(el.matches(s))return true;}catch(e){}}else if(el===s)return true;}return false;},
      text:function(v){return v===undefined?(this[0]?this[0].textContent||'':''):this.each(function(_,el){if(el)el.textContent=String(v);});},
      html:function(v){return v===undefined?(this[0]?this[0].innerHTML||'':''):this.each(function(_,el){if(el)el.innerHTML=String(v);});},
      val:function(v){return v===undefined?(this[0]&&'value'in this[0]?this[0].value:undefined):this.each(function(_,el){if(el&&'value'in el)el.value=v;});},
      empty:function(){return this.each(function(_,el){if(el)el.innerHTML='';});},remove:function(){return this.each(function(_,el){if(el&&el.parentNode)el.parentNode.removeChild(el);});},
      append:function(){var as=Array.prototype.slice.call(arguments);return this.each(function(i,el){if(el&&el.appendChild)as.forEach(function(a){__nodes(a).forEach(function(n){el.appendChild(i===0?n:n.cloneNode(true));});});});},
      prepend:function(){var as=Array.prototype.slice.call(arguments);return this.each(function(i,el){if(el&&el.insertBefore){var rf=el.firstChild;as.forEach(function(a){__nodes(a).forEach(function(n){el.insertBefore(i===0?n:n.cloneNode(true),rf);});});}});},
      appendTo:function(t){__JQ(t).append(this);return this;},
      attr:function(n,v){if(typeof n==='object'&&n){var self=this;Object.keys(n).forEach(function(k){self.attr(k,n[k]);});return this;}return v===undefined?(this[0]&&this[0].getAttribute?this[0].getAttribute(n):undefined):this.each(function(_,el){if(el&&el.setAttribute){if(v===null)el.removeAttribute(n);else el.setAttribute(n,String(v));}});},
      removeAttr:function(n){var ns=__ws(n);return this.each(function(_,el){if(el&&el.removeAttribute)ns.forEach(function(k){el.removeAttribute(k);});});},
      prop:function(n,v){return v===undefined?(this[0]?this[0][n]:undefined):this.each(function(_,el){if(el)el[n]=v;});},
      data:function(k,v){if(k===undefined)return this[0]&&this[0].dataset?Object.assign({},this[0].dataset):{};var a='data-'+__kebab(k);return v===undefined?(this[0]&&this[0].getAttribute?this[0].getAttribute(a):undefined):this.each(function(_,el){if(el&&el.setAttribute)el.setAttribute(a,String(v));});},
      addClass:function(c){var ls=__ws(c);return this.each(function(_,el){if(el&&el.classList)ls.forEach(function(x){el.classList.add(x);});});},
      removeClass:function(c){var ls=__ws(c);return this.each(function(_,el){if(el&&el.classList){if(!ls.length)el.className='';else ls.forEach(function(x){el.classList.remove(x);});}});},
      toggleClass:function(c,f){var ls=__ws(c);return this.each(function(_,el){if(el&&el.classList)ls.forEach(function(x){if(f===undefined)el.classList.toggle(x);else el.classList.toggle(x,!!f);});});},
      hasClass:function(c){for(var i=0;i<this.length;i++)if(this[i]&&this[i].classList&&this[i].classList.contains(c))return true;return false;},
      css:function(p,v){if(typeof p==='object'&&p){var self=this;Object.keys(p).forEach(function(k){self.css(k,p[k]);});return this;}if(v===undefined){if(!this[0])return'';try{return window.getComputedStyle(this[0]).getPropertyValue(__kebab(p));}catch(e){return'';}}var cn=__camel(p);return this.each(function(_,el){if(el&&el.style)el.style[cn]=(v===null||v===undefined)?'':String(v);});},
      show:function(){return this.each(function(_,el){if(el&&el.style)el.style.display=el.dataset&&el.dataset.tdPrevDisp?el.dataset.tdPrevDisp:'';});},
      hide:function(){return this.each(function(_,el){if(el&&el.style){if(el.style.display&&el.style.display!=='none'&&el.dataset)el.dataset.tdPrevDisp=el.style.display;el.style.display='none';}});},
      toggle:function(f){return this.each(function(_,el){if(el&&el.style)el.style.display=(f!==undefined?!!f:window.getComputedStyle(el).display==='none')?'':'none';});},
      on:function(evs,sel,fn){if(typeof sel==='function'){fn=sel;sel=null;}if(typeof fn!=='function')return this;var ls=__ws(evs);return this.each(function(_,el){if(!el||!el.addEventListener)return;el.__tdJqEv=el.__tdJqEv||[];ls.forEach(function(raw){var ev=raw.split('.')[0];if(!ev)return;var w=function(e){if(sel){var t=e.target&&e.target.closest?e.target.closest(sel):null;if(!t||(el.contains&&!el.contains(t)&&el!==document&&el!==window))return;fn.call(t,e);}else fn.call(el,e);};el.__tdJqEv.push({raw:raw,evName:ev,orig:fn,wrapped:w});el.addEventListener(ev,w);});});},
      off:function(evs,fn){var ls=evs?__ws(evs):null;return this.each(function(_,el){if(!el||!el.__tdJqEv)return;el.__tdJqEv=el.__tdJqEv.filter(function(it){var me=!ls||ls.some(function(r){return it.raw===r||it.evName===r;}),mf=!fn||it.orig===fn;if(me&&mf){try{el.removeEventListener(it.evName,it.wrapped);}catch(e){}return false;}return true;});});},
      one:function(evs,sel,fn){if(typeof sel==='function'){fn=sel;sel=null;}var self=this,of=function(e){self.off(evs,of);return fn.call(this,e);};return this.on(evs,sel,of);},
      trigger:function(ev){return this.each(function(_,el){if(el&&el.dispatchEvent)try{el.dispatchEvent(new Event(ev,{bubbles:true,cancelable:true}));}catch(e){}});},
      width:function(){return this[0]&&this[0].getBoundingClientRect?this[0].getBoundingClientRect().width:0;},height:function(){return this[0]&&this[0].getBoundingClientRect?this[0].getBoundingClientRect().height:0;},outerWidth:function(){return this.width();},outerHeight:function(){return this.height();}
    };
    ['click','change','input','submit','focus','blur','keydown','keyup','mouseenter','mouseleave'].forEach(function(ev){__JQ.prototype[ev]=function(f){return typeof f==='function'?this.on(ev,f):this.trigger(ev);};});
    __JQ.fn=__JQ.prototype;__JQ.each=function(o,cb){if(!o)return o;if(Array.isArray(o)||typeof o.length==='number'){for(var i=0;i<o.length;i++)if(cb.call(o[i],i,o[i])===false)break;}else Object.keys(o).forEach(function(k){cb.call(o[k],k,o[k]);});return o;};
    __JQ.map=function(a,cb){return Array.prototype.map.call(a||[],cb);};__JQ.extend=function(){var t=arguments[0]||{};for(var i=1;i<arguments.length;i++){var s=arguments[i];if(s&&typeof s==='object')Object.keys(s).forEach(function(k){t[k]=s[k];});}return t;};
    __JQ.trim=function(s){return String(s==null?'':s).trim();};__JQ.isArray=Array.isArray;__JQ.isFunction=function(f){return typeof f==='function';};
    window.$=__JQ;window.jQuery=__JQ;
  }
})();<\/script>`;
}

function prepareEmbedDocHtml(rawDoc, mvuData, floorId, highlights, annotations, embedMeta = null, fontSize = 13) {
  const theme = state.store?.settings?.theme || 'dark';
  const isLight = theme === 'light' || theme === 'parchment';
  const fg = isLight ? '#0f172a' : '#f1f5f9';
  const baseCss = `<style>:root{color-scheme:${isLight ? 'light' : 'dark'};}html,body{margin:0;padding:0;background:transparent;color:${fg};height:auto;}</style>`;
  const shim = `${baseCss}${buildMvuShimScript(mvuData, floorId, embedMeta)}${buildFavBridgeScript(highlights, annotations, fontSize, true)}`;
  const doc = String(rawDoc || '');
  if (/<head\b[^>]*>/i.test(doc)) return doc.replace(/<head\b[^>]*>/i, (m) => `${m}${shim}`);
  if (/<html\b[^>]*>/i.test(doc)) return doc.replace(/<html\b[^>]*>/i, (m) => `${m}<head>${shim}</head>`);
  return `<!DOCTYPE html><html><head><meta charset='utf-8'>${shim}</head><body>${doc}</body></html>`;
}

function shouldExtractFencedHtml(lang, inner) {
  const s = String(inner || '').trim();
  if (!s) return false;
  if (/<!doctype\s+html|<html[\s>]/i.test(s)) return true;
  const isHtmlLang = /^(html?|xml|svg)$/i.test(String(lang || '').trim());
  const hasBlockTag = /<(?:div|section|article|main|header|footer|aside|table|details|form|svg|canvas|style|script)\b/i.test(s);
  const hasClosing = /<\/[a-z][a-z0-9-]*\s*>/i.test(s) || /<svg\b[\s\S]*\/>/i.test(s);
  if (isHtmlLang) return hasBlockTag && hasClosing;
  return /<(?:style|script)\b/i.test(s) && /<(?:div|section|article|table|details|span|p|button|input|canvas|svg)\b/i.test(s);
}

function normalizeRawHtmlIndent(text) {
  const lines = String(text || '').split('\n');
  let inFence = false;
  let htmlDepth = 0;
  const openTagRe = /<(div|section|article|main|header|footer|aside|table|thead|tbody|tfoot|tr|td|th|ul|ol|li|details|summary|style|form|fieldset)\b[^>]*>/gi;
  const closeTagRe = /<\/(div|section|article|main|header|footer|aside|table|thead|tbody|tfoot|tr|td|th|ul|ol|li|details|summary|style|form|fieldset)\s*>/gi;
  return lines.map((line) => {
    const trimmedStart = line.trimStart();
    if (/^```/.test(trimmedStart)) {
      inFence = !inFence;
      return line;
    }
    if (inFence) return line;
    const out = htmlDepth > 0 ? trimmedStart : line;
    const opens = (trimmedStart.match(openTagRe) || []).length;
    const closes = (trimmedStart.match(closeTagRe) || []).length;
    const selfCloses = (trimmedStart.match(/<(div|section|article|main|header|footer|aside|table|details|style|form|fieldset)\b[^>]*\/>/gi) || []).length;
    htmlDepth = Math.max(0, htmlDepth + opens - closes - selfCloses);
    return out;
  }).join('\n');
}

function extractEmbeddedHtmlDocs(text) {
  const embeds = [];
  const makePlaceholder = (docHtml) => {
    const idx = embeds.length;
    embeds.push(String(docHtml || '').trim());
    return `\n\nTDEMBEDSLOT${idx}END\n\n`;
  };
  let out = String(text || '').replace(/```([a-zA-Z0-9_-]*)[ \t]*\r?\n?([\s\S]*?)```/g, (match, lang, inner) => (
    shouldExtractFencedHtml(lang, inner) ? makePlaceholder(inner) : match
  ));
  out = out.replace(/<!doctype\s+html[\s\S]*?(?:<\/html>|$)/gi, (match) => makePlaceholder(match));
  out = out.replace(/<html\b[^>]*>[\s\S]*?(?:<\/html>|$)/gi, (match) => makePlaceholder(match));
  return { text: out, embeds };
}

function restoreEmbeddedHtmlDocs(html, embeds, mvuData, floorId, highlights, annotations, embedMeta = null, fontSize = 13) {
  if (!Array.isArray(embeds) || embeds.length === 0) return html;
  return String(html || '').replace(/(?:<p>\s*)?TDEMBEDSLOT(\d+)END(?:\s*<\/p>)?/gi, (m, idxStr) => {
    const doc = embeds[Number(idxStr)];
    if (!doc) return '';
    return `<iframe class='td-fav-embed-frame' sandbox='allow-scripts allow-forms allow-modals' referrerpolicy='no-referrer' srcdoc="${escapeHtml(prepareEmbedDocHtml(doc, mvuData, floorId, highlights, annotations, embedMeta, fontSize))}"></iframe>`;
  });
}

function applyTavernBeautifyForPreview(rawText, fav = null) {
  const mvuData = getEffectiveMvuDataForFav(fav);
  let text = '';
  if (fav?.renderedCache && typeof fav.renderedCache === 'string') {
    text = mvuData ? resolveMvuMacrosInText(fav.renderedCache, mvuData) : fav.renderedCache;
  } else {
    text = String(rawText || '');
    if (!text) return { html: '', embeds: [], mvuData };
    const source = fav?.role === 'user' ? 'user_input' : 'ai_output';
    const charName = fav?.charName || '', charId = fav?.charId || '', meta = getCurrentChatMeta();
    if (mvuData) text = resolveMvuMacrosInText(text, mvuData);
    if (hasTH('substitudeMacros')) { try { text = callTH('substitudeMacros', text); } catch (e) {} }
    const inSameChar = !!(charId && meta.charId === charId) || (!charId && (!charName || meta.charName === charName));
    if (inSameChar && hasTH('formatAsTavernRegexedString')) {
      try { text = callTH('formatAsTavernRegexedString', text, source, 'display', charName ? { character_name: charName } : {}); } catch (e) {
        try { text = callTH('formatAsTavernRegexedString', text, source, 'display', {}); } catch (e2) {}
      }
    } else if (hasTH('getTavernRegexes')) {
      const merged = [];
      try { merged.push(...(callTH('getTavernRegexes', { type: 'global' }) || [])); } catch (e) {}
      try { merged.push(...(callTH('getTavernRegexes', { type: 'preset', name: 'in_use' }) || [])); } catch (e) {}
      if (charId || charName) {
        try { merged.push(...(callTH('getTavernRegexes', { type: 'character', name: charId || charName }) || [])); } catch (e) {
          if (charId && charName && charId !== charName) { try { merged.push(...(callTH('getTavernRegexes', { type: 'character', name: charName }) || [])); } catch (e2) {} }
        }
      }
      text = applyRegexListToText(text, merged, source);
    } else if (hasTH('formatAsDisplayedMessage')) {
      try { return { html: callTH('formatAsDisplayedMessage', String(rawText || ''), { message_id: 'last' }), embeds: [], mvuData }; } catch (e) {}
    }
  }
  const extracted = extractEmbeddedHtmlDocs(text);
  const normalizedText = normalizeRawHtmlIndent(extracted.text);
  let html = '';
  try {
    html = getTH()?.builtin?.renderMarkdown
      ? getTH().builtin.renderMarkdown(normalizedText)
      : escapeHtml(normalizedText).replace(/\n/g, '<br>');
  } catch (e) {
    html = escapeHtml(normalizedText).replace(/\n/g, '<br>');
  }
  return { html, embeds: extracted.embeds, mvuData };
}

function parseMergedFavSegments(fav) {
  if (!fav) return null;
  if (Array.isArray(fav.segments) && fav.segments.length >= 2) {
    return fav.segments;
  }
  const raw = String(fav.content || '');
  const headerRe = /(?:^|\n)---\s*#(\d+)\s+([^\n]*?)\s*---\n/g;
  const headers = [];
  let m;
  while ((m = headerRe.exec(raw)) !== null) {
    headers.push({
      start: m.index,
      bodyStart: m.index + m[0].length,
      floorId: Number(m[1]),
      speaker: String(m[2] || '').trim(),
    });
  }
  if (headers.length < 2) return null;
  return headers.map((h, i) => {
    const end = i + 1 < headers.length ? headers[i + 1].start : raw.length;
    return {
      floorId: Number.isNaN(h.floorId) ? null : h.floorId,
      speaker: h.speaker,
      role: 'assistant',
      content: raw.slice(h.bodyStart, end).replace(/\n+$/, ''),
      mvuSnapshot: null,
      renderedCache: '',
    };
  });
}

function buildPreviewSrcdoc(rawText, fav = null, opts = {}) {
  const highlights = getNormalizedHighlights(fav);
  const annotations = getNormalizedAnnotations(fav);
  const fontSize = getPreviewFontSize();
  const isReader = !!opts.isReader;
  let userName = fav?.userName || '';
  if (!userName) { try { userName = String(getST()?.name1 || '').trim(); } catch (e) {} }
  const theme = state.store?.settings?.theme || 'dark';
  const isLight = theme === 'light' || theme === 'parchment';
  const fg = isLight ? '#0f172a' : '#f1f5f9';
  const bg = theme === 'parchment' ? '#ede0c2' : (theme === 'light' ? '#f8fafc' : '#0b0d14');
  const bodyPad = isReader ? '18px 18px 110px' : '12px 12px 18px';
  const lineH = isReader ? '1.85' : '1.62';

  const segments = parseMergedFavSegments(fav);
  let safeBody = '';
  if (segments && segments.length >= 2) {
    safeBody = segments.map((seg, idx) => {
      const segContent = String(seg.content || '');
      const segFav = {
        kind: 'message',
        content: segContent,
        role: seg.role === 'user' ? 'user' : 'assistant',
        speaker: seg.speaker || '',
        charName: fav?.charName || '',
        charId: fav?.charId || '',
        chatId: fav?.chatId || '',
        floorId: typeof seg.floorId === 'number' ? seg.floorId : null,
        mvuSnapshot: seg.mvuSnapshot || null,
        renderedCache: seg.renderedCache || '',
      };
      const { html, embeds, mvuData } = applyTavernBeautifyForPreview(segContent, segFav);
      const embedMeta = { userName, speaker: segFav.speaker, role: segFav.role, message: segContent };
      const segSafe = restoreEmbeddedHtmlDocs(sanitizeRenderHtml(html), embeds, mvuData, segFav.floorId, highlights, annotations, embedMeta, fontSize);
      const label = [typeof seg.floorId === 'number' ? `#${seg.floorId}` : `#${idx + 1}`, seg.speaker || ''].filter(Boolean).join(' · ');
      return `<section class='td-fav-merge-seg'><header class='td-fav-merge-seg-head'>${escapeHtml(label)}</header><div class='td-fav-merge-seg-body'>${segSafe}</div></section>`;
    }).join('');
  } else {
    const { html, embeds, mvuData } = applyTavernBeautifyForPreview(rawText, fav);
    const embedMeta = { userName, speaker: fav?.speaker || '', role: fav?.role || 'assistant', message: String(rawText || '') };
    safeBody = restoreEmbeddedHtmlDocs(sanitizeRenderHtml(html), embeds, mvuData, fav?.floorId, highlights, annotations, embedMeta, fontSize);
  }

  return `<!DOCTYPE html><html><head><meta charset='utf-8'><style>
*{box-sizing:border-box;}
:root{color-scheme:${isLight ? 'light' : 'dark'};}
html,body{margin:0;padding:${bodyPad};background:${bg};color:${fg};font-family:-apple-system,BlinkMacSystemFont,'Segoe UI','PingFang SC','Microsoft YaHei',sans-serif;font-size:${fontSize}px;line-height:${lineH};word-break:break-word;overflow-wrap:anywhere;}
img{max-width:100%;height:auto;}p{margin:0 0 ${isReader ? '12px' : '8px'};}p:last-child{margin-bottom:0;}
pre,code{font-family:ui-monospace,Menlo,Consolas,monospace;font-size:0.92em;background:rgba(128,128,128,0.16);border-radius:4px;}
pre{padding:8px 10px;overflow-x:auto;}code{padding:1px 4px;}
details{border:1px solid rgba(128,128,128,0.32);border-radius:8px;padding:6px 10px;margin:6px 0;}
summary{cursor:pointer;font-weight:700;}hr{border:none;border-top:1px solid rgba(128,128,128,0.3);margin:8px 0;}
blockquote{margin:4px 0;padding-left:10px;border-left:3px solid rgba(99,102,241,0.55);opacity:0.9;}
.td-fav-embed-frame{display:block;width:100%;height:72px;min-height:36px;border:none;border-radius:10px;margin:8px 0;background:transparent;color-scheme:${isLight ? 'light' : 'dark'};transition:height 0.12s ease;}
.td-fav-merge-seg{border:1px solid rgba(128,128,128,0.28);border-radius:10px;margin:0 0 12px;overflow:hidden;}
.td-fav-merge-seg:last-child{margin-bottom:0;}
.td-fav-merge-seg-head{padding:5px 10px;font-size:0.86em;font-weight:700;background:rgba(99,102,241,0.14);border-bottom:1px solid rgba(128,128,128,0.22);opacity:0.92;}
.td-fav-merge-seg-body{padding:10px 11px;}
</style>${buildFavBridgeScript(highlights, annotations, fontSize, false)}</head><body class='${isReader ? 'td-is-reader' : ''}'>${safeBody}</body></html>`;
}

function makeDefaultBodyRuleName(startTag, endTag) {
  const s = String(startTag || '').trim();
  const e = String(endTag || '').trim();
  if (s && e) return `${s}…${e}`.slice(0, 20);
  return (s || e || '规则').slice(0, 20);
}

function getFavBodyExtractConfig() {
  const cfg = state.store?.extensions?.favBodyExtractTags;
  if (!cfg || typeof cfg !== 'object') {
    return { activeId: 'auto', rules: [] };
  }
  if (Array.isArray(cfg.rules)) {
    const rules = cfg.rules
      .map((r) => {
        if (!r || typeof r !== 'object') return null;
        const startTag = String(r.startTag || '').trim();
        const endTag = String(r.endTag || '').trim();
        if (!startTag && !endTag) return null;
        return {
          id: String(r.id || genId()),
          name: String(r.name || '').trim() || makeDefaultBodyRuleName(startTag, endTag),
          startTag,
          endTag,
        };
      })
      .filter(Boolean);
    const activeId = (cfg.activeId && cfg.activeId !== 'auto' && rules.some((r) => r.id === cfg.activeId))
      ? cfg.activeId
      : 'auto';
    return { activeId, rules };
  }
  const s = String(cfg.startTag || '').trim();
  const e = String(cfg.endTag || '').trim();
  if (!s && !e) return { activeId: 'auto', rules: [] };
  return {
    activeId: 'auto',
    rules: [{
      id: 'legacy-1',
      name: makeDefaultBodyRuleName(s, e),
      startTag: s,
      endTag: e,
    }],
  };
}

function saveFavBodyExtractConfig(cfg) {
  state.store.extensions = state.store.extensions || {};
  const rules = Array.isArray(cfg?.rules)
    ? cfg.rules
        .map((r) => {
          const startTag = String(r?.startTag || '').trim();
          const endTag = String(r?.endTag || '').trim();
          if (!startTag && !endTag) return null;
          return {
            id: String(r?.id || genId()),
            name: String(r?.name || '').trim() || makeDefaultBodyRuleName(startTag, endTag),
            startTag,
            endTag,
          };
        })
        .filter(Boolean)
    : [];
  if (rules.length === 0) {
    delete state.store.extensions.favBodyExtractTags;
  } else {
    const activeId = (cfg?.activeId && cfg.activeId !== 'auto' && rules.some((r) => r.id === cfg.activeId))
      ? cfg.activeId
      : 'auto';
    state.store.extensions.favBodyExtractTags = { activeId, rules };
  }
  saveStore(state.store);
}

function extractBodyWithRules(rawText, tagCfg) {
  const rules = Array.isArray(tagCfg?.rules) ? tagCfg.rules : [];
  if (rules.length === 0) {
    return Object.assign(extractBodyByTags(rawText, '', ''), { ruleName: '' });
  }
  if (tagCfg.activeId && tagCfg.activeId !== 'auto') {
    const activeRule = rules.find((r) => r.id === tagCfg.activeId);
    if (activeRule) {
      return Object.assign(extractBodyByTags(rawText, activeRule.startTag, activeRule.endTag), { ruleName: activeRule.name });
    }
  }
  for (let i = 0; i < rules.length; i++) {
    const r = rules[i];
    const res = extractBodyByTags(rawText, r.startTag, r.endTag);
    if (res.matched) {
      return Object.assign(res, { ruleName: r.name });
    }
  }
  return { text: extractCleanBody(rawText) || String(rawText || ''), matched: false, mode: 'fallback', count: 0, ruleName: '' };
}

function escapeRegExpStr(str) {
  return String(str || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function extractBodyByTags(rawText, startTag, endTag) {
  const src = String(rawText || '');
  const s = String(startTag || '').trim();
  const e = String(endTag || '').trim();
  if (!src) return { text: '', matched: false, mode: 'empty', count: 0 };
  if (!s && !e) {
    return { text: extractCleanBody(src) || src, matched: false, mode: 'auto', count: 0 };
  }

  let re = null;
  if (s && !e) {
    const xmlOpen = s.match(/^<([A-Za-z0-9_\u4e00-\u9fa5-]+)(?:\s[^>]*)?>$/);
    const bracketOpen = s.match(/^\[([^\[\]]+)\]$/);
    if (xmlOpen) {
      const name = escapeRegExpStr(xmlOpen[1]);
      re = new RegExp(`<${name}\\b[^>]*>([\\s\\S]*?)<\\/${name}>`, 'gi');
    } else if (bracketOpen) {
      const name = escapeRegExpStr(bracketOpen[1].trim());
      re = new RegExp(`\\[${name}\\]([\\s\\S]*?)\\[\\/${name}\\]`, 'gi');
    } else if (!/[<>[\]]/.test(s)) {
      const name = escapeRegExpStr(s);
      re = new RegExp(`<${name}\\b[^>]*>([\\s\\S]*?)<\\/${name}>`, 'gi');
    } else {
      const esc = escapeRegExpStr(s);
      re = new RegExp(`${esc}([\\s\\S]*?)${esc}`, 'gi');
    }
  } else if (s && e) {
    const xmlOpen = s.match(/^<([A-Za-z0-9_\u4e00-\u9fa5-]+)>$/);
    const xmlClose = e.match(/^<\/([A-Za-z0-9_\u4e00-\u9fa5-]+)>$/);
    if (xmlOpen && xmlClose && xmlOpen[1].toLowerCase() === xmlClose[1].toLowerCase()) {
      const name = escapeRegExpStr(xmlOpen[1]);
      re = new RegExp(`<${name}\\b[^>]*>([\\s\\S]*?)<\\/${name}>`, 'gi');
    } else {
      re = new RegExp(`${escapeRegExpStr(s)}([\\s\\S]*?)${escapeRegExpStr(e)}`, 'gi');
    }
  } else if (!s && e) {
    const idx = src.toLowerCase().indexOf(e.toLowerCase());
    if (idx >= 0) {
      const hit = src.slice(0, idx).trim();
      if (hit) return { text: hit, matched: true, mode: 'tag', count: 1 };
    }
    return { text: extractCleanBody(src) || src, matched: false, mode: 'fallback', count: 0 };
  }

  const hits = [];
  if (re) {
    let m;
    while ((m = re.exec(src)) !== null) {
      const piece = String(m[1] || '').trim();
      if (piece) hits.push(piece);
    }
  }
  if (hits.length > 0) {
    return { text: hits.join('\n\n'), matched: true, mode: 'tag', count: hits.length };
  }
  return { text: extractCleanBody(src) || src, matched: false, mode: 'fallback', count: 0 };
}

function buildPlainTextPreviewSrcdoc(plainText, fav = null, opts = {}) {
  const highlights = getNormalizedHighlights(fav);
  const annotations = getNormalizedAnnotations(fav);
  const fontSize = getPreviewFontSize();
  const isReader = !!opts.isReader;
  const isRaw = !!opts.isRaw;
  const bodySegments = Array.isArray(opts.segments) && opts.segments.length >= 2 ? opts.segments : null;
  const theme = state.store?.settings?.theme || 'dark';
  const isLight = theme === 'light' || theme === 'parchment';
  const fg = isLight ? '#0f172a' : '#f1f5f9';
  const bg = theme === 'parchment' ? '#ede0c2' : (theme === 'light' ? '#f8fafc' : '#0b0d14');
  const bodyPad = isReader ? '18px 18px 110px' : '12px 12px 18px';
  const lineH = isReader ? '1.85' : (isRaw ? '1.58' : '1.78');
  const fontFamily = isRaw
    ? "ui-monospace,Menlo,Consolas,'PingFang SC','Microsoft YaHei',monospace"
    : "-apple-system,BlinkMacSystemFont,'Segoe UI','PingFang SC','Microsoft YaHei',sans-serif";

  const bodyHtml = bodySegments
    ? bodySegments.map((seg, idx) => {
        const label = [typeof seg.floorId === 'number' ? `#${seg.floorId}` : `#${idx + 1}`, seg.speaker || ''].filter(Boolean).join(' · ');
        return `<section class='td-fav-merge-seg'><header class='td-fav-merge-seg-head'>${escapeHtml(label)}</header><div class='td-fav-merge-seg-body td-plain-text'>${escapeHtml(seg.text || '')}</div></section>`;
      }).join('')
    : `<div class='td-plain-text'>${escapeHtml(plainText || '')}</div>`;

  return `<!DOCTYPE html><html><head><meta charset='utf-8'><style>
*{box-sizing:border-box;}
:root{color-scheme:${isLight ? 'light' : 'dark'};}
html,body{margin:0;padding:${bodyPad};background:${bg};color:${fg};font-family:${fontFamily};font-size:${fontSize}px;line-height:${lineH};word-break:break-word;overflow-wrap:anywhere;}
.td-plain-text{white-space:pre-wrap;word-break:break-word;overflow-wrap:anywhere;}
.td-fav-merge-seg{border:1px solid rgba(128,128,128,0.28);border-radius:10px;margin:0 0 12px;overflow:hidden;}
.td-fav-merge-seg:last-child{margin-bottom:0;}
.td-fav-merge-seg-head{padding:5px 10px;font-size:0.86em;font-weight:700;background:rgba(99,102,241,0.14);border-bottom:1px solid rgba(128,128,128,0.22);opacity:0.92;}
.td-fav-merge-seg-body{padding:10px 11px;}
</style>${buildFavBridgeScript(highlights, annotations, fontSize, false)}</head><body class='${isReader ? 'td-is-reader' : ''}'>${bodyHtml}</body></html>`;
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

function addFavoriteItem({ kind, text, title = '', floorId = null, role = '', speaker = '', note = '', tags = [], folderId = '', meta = null, segments = null }) {
  const cleanText = String(text || '').trim();
  if (!cleanText) return null;
  const ctxMeta = meta || getCurrentChatMeta();
  const resolvedFloorId = (typeof floorId === 'number' && !Number.isNaN(floorId)) ? floorId : null;
  const isMsg = kind === 'message';
  const hasSegs = Array.isArray(segments) && segments.length >= 2;
  const mvuSnapshot = (isMsg && !hasSegs && resolvedFloorId !== null) ? captureFloorMvuSnapshot(resolvedFloorId) : null;
  const renderedCache = (isMsg && !hasSegs) ? captureRenderedCache(cleanText, role, ctxMeta.charName || '', mvuSnapshot) : '';
  let userName = '';
  try { userName = String(getST()?.name1 || '').trim(); } catch (e) {}
  const fav = {
    id: genId(),
    kind: isMsg ? 'message' : 'highlight',
    title: String(title || '').trim(),
    content: cleanText,
    folderId: String(folderId || ''),
    ...(hasSegs ? { segments } : {}),
    ...(mvuSnapshot ? { mvuSnapshot } : {}),
    ...(renderedCache ? { renderedCache } : {}),
    highlights: [],
    annotations: [],
    note: String(note || '').trim(),
    tags: Array.isArray(tags) ? tags.filter(Boolean) : [],
    pinned: false,
    charId: ctxMeta.charId || '',
    charName: ctxMeta.charName || '',
    userName,
    chatId: ctxMeta.chatId || '',
    floorId: resolvedFloorId,
    role: String(role || ''),
    speaker: String(speaker || ''),
    createdAt: Date.now(),
  };
  favStore.items.unshift(fav);
  persistFavoritesToBackend();
  return fav;
}

function highlightPhraseInElement(container, rawPhrase) {
  const phrase = String(rawPhrase || '').trim();
  if (!container || !phrase) return null;

  const tryWrap = (needle) => {
    if (!needle || needle.length < 2) return null;
    const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT, null);
    const nodes = [];
    let fullText = '';
    let n;
    while ((n = walker.nextNode())) {
      const p = n.parentElement;
      if (!p || p.tagName === 'SCRIPT' || p.tagName === 'STYLE') continue;
      const val = n.nodeValue || '';
      if (!val) continue;
      nodes.push({ node: n, start: fullText.length, end: fullText.length + val.length });
      fullText += val;
    }
    const idx = fullText.indexOf(needle);
    if (idx < 0) return null;
    const endIdx = idx + needle.length;
    const marks = [];
    for (let i = nodes.length - 1; i >= 0; i--) {
      const item = nodes[i];
      if (item.end <= idx || item.start >= endIdx) continue;
      const localStart = Math.max(0, idx - item.start);
      const localEnd = Math.min(item.end - item.start, endIdx - item.start);
      if (localEnd <= localStart) continue;
      const textNode = item.node;
      const parent = textNode.parentNode;
      if (!parent) continue;
      const before = textNode.nodeValue.slice(0, localStart);
      const mid = textNode.nodeValue.slice(localStart, localEnd);
      const after = textNode.nodeValue.slice(localEnd);
      const frag = document.createDocumentFragment();
      if (before) frag.appendChild(document.createTextNode(before));
      const mark = document.createElement('mark');
      mark.className = 'td-chat-locate-mark';
      mark.textContent = mid;
      frag.appendChild(mark);
      if (after) frag.appendChild(document.createTextNode(after));
      parent.replaceChild(frag, textNode);
      marks.push(mark);
    }
    return marks.length > 0 ? marks : null;
  };

  let marks = tryWrap(phrase);
  if (!marks && phrase.includes('\n')) {
    const firstLine = phrase.split('\n').map((s) => s.trim()).find((s) => s.length >= 2);
    if (firstLine) marks = tryWrap(firstLine);
  }
  if (!marks && phrase.length > 24) marks = tryWrap(phrase.slice(0, 24));
  if (!marks || marks.length === 0) return null;

  const firstMark = marks[marks.length - 1];
  setTimeout(() => {
    marks.forEach((mk) => {
      if (!mk || !mk.parentNode) return;
      const parent = mk.parentNode;
      parent.replaceChild(document.createTextNode(mk.textContent || ''), mk);
      parent.normalize?.();
    });
  }, 4500);
  return firstMark;
}

async function ensureFloorElementInDom(floorId) {
  let mesEl = document.querySelector(`#chat .mes[mesid="${floorId}"]`);
  if (mesEl) return mesEl;

  for (let i = 0; i < 20; i++) {
    const showMoreBtn = document.getElementById('show_more_messages');
    if (!showMoreBtn || showMoreBtn.offsetParent === null) break;
    const prevCount = document.querySelectorAll('#chat .mes').length;
    showMoreBtn.click();
    await new Promise((r) => setTimeout(r, 110));
    mesEl = document.querySelector(`#chat .mes[mesid="${floorId}"]`);
    if (mesEl) return mesEl;
    const nextCount = document.querySelectorAll('#chat .mes').length;
    if (nextCount <= prevCount) {
      await new Promise((r) => setTimeout(r, 180));
      mesEl = document.querySelector(`#chat .mes[mesid="${floorId}"]`);
      if (mesEl) return mesEl;
      if (document.querySelectorAll('#chat .mes').length <= prevCount) break;
    }
  }
  return document.querySelector(`#chat .mes[mesid="${floorId}"]`);
}

function expandAncestorDetails(el) {
  let cur = el?.parentElement || null;
  while (cur && cur.id !== 'chat') {
    if (cur.tagName === 'DETAILS' && !cur.open) cur.open = true;
    cur = cur.parentElement;
  }
}

async function jumpToChatFloor(floorId, highlightText = '') {
  if (typeof floorId !== 'number' || Number.isNaN(floorId) || floorId < 0) return false;
  const mesEl = await ensureFloorElementInDom(floorId);
  if (!mesEl) { notify('warning', `未在当前聊天视图中找到楼层 #${floorId}`); return false; }

  expandAncestorDetails(mesEl);
  const textRoot = mesEl.querySelector('.mes_text') || mesEl;
  const targetMark = highlightText ? highlightPhraseInElement(textRoot, highlightText) : null;
  if (targetMark) expandAncestorDetails(targetMark);

  if (targetMark) {
    targetMark.scrollIntoView({ behavior: 'smooth', block: 'center' });
    notify('info', `已定位并高亮楼层 #${floorId} 中的收藏词句`);
  } else {
    mesEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
    const prevT = mesEl.style.transition, prevS = mesEl.style.boxShadow;
    mesEl.style.transition = 'box-shadow 0.25s ease';
    mesEl.style.boxShadow = '0 0 0 2px #6366f1';
    setTimeout(() => { mesEl.style.boxShadow = prevS; mesEl.style.transition = prevT; }, 1600);
    notify('info', highlightText ? `已定位到楼层 #${floorId} 开头（未直接匹配到原词句）` : `已定位到楼层 #${floorId} 开头`);
  }
  return true;
}

function exportFavoritesArchive(items, format, titleLabel = '收藏夹故事档案') {
  if (!Array.isArray(items) || items.length === 0) {
    notify('warning', '当前范围没有可导出的收藏');
    return;
  }
  const safeBase = String(titleLabel).replace(/[\\/:*?"<>|]/g, '_');
  const dateStr = new Date().toISOString().slice(0, 10);
  if (format === 'txt') {
    const body = items.map((it, i) => {
      const head = `[${i + 1}] ${it.title || (it.kind === 'message' ? '收藏全文' : '收藏词句')}`;
      const meta = [it.charName, typeof it.floorId === 'number' ? `#${it.floorId}` : '', formatTime(it.createdAt)].filter(Boolean).join(' · ');
      const lines = [head, meta ? `来源：${meta}` : '', it.tags?.length ? `标签：${it.tags.join('、')}` : '', '', it.content || ''];
      if (it.note) lines.push('', `备注：${it.note}`);
      return lines.filter((l, idx) => idx === 0 || l !== '' || lines[idx - 1] !== '').join('\n');
    }).join('\n\n' + '='.repeat(36) + '\n\n');
    downloadTextFile(`${titleLabel}（共 ${items.length} 条）\n导出时间：${dateStr}\n\n${body}\n`, `${safeBase}-${dateStr}.txt`);
    notify('success', `已导出 TXT 故事档案（${items.length} 条）`);
    return;
  }
  if (format === 'html') {
    const cards = items.map((it) => {
      const meta = [it.kind === 'message' ? '全文' : '词句', it.charName, typeof it.floorId === 'number' ? `#${it.floorId}` : '', formatTime(it.createdAt)].filter(Boolean).join(' · ');
      return `<article class="card"><h2>${escapeHtml(it.title || (it.kind === 'message' ? '收藏全文' : '收藏词句'))}</h2><div class="meta">${escapeHtml(meta)}${it.tags?.length ? ` · ${escapeHtml(it.tags.join(' / '))}` : ''}</div><pre>${escapeHtml(it.content || '')}</pre>${it.note ? `<div class="note">备注：${escapeHtml(it.note)}</div>` : ''}</article>`;
    }).join('\n');
    const doc = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(titleLabel)}</title><style>body{margin:0;padding:24px;background:#0f121a;color:#f1f5f9;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI','PingFang SC','Microsoft YaHei',sans-serif;line-height:1.65;}h1{margin:0 0 6px;font-size:22px;}.sub{color:#94a3b8;font-size:13px;margin-bottom:20px;}.card{background:#181c28;border:1px solid rgba(255,255,255,.12);border-radius:14px;padding:16px 18px;margin-bottom:16px;}h2{margin:0 0 6px;font-size:16px;}.meta{font-size:12px;color:#94a3b8;margin-bottom:10px;}pre{margin:0;white-space:pre-wrap;word-break:break-word;font-family:inherit;font-size:14px;}.note{margin-top:10px;padding:8px 10px;border-radius:8px;background:rgba(99,102,241,.16);color:#c7d2fe;font-size:13px;}</style></head><body><h1>${escapeHtml(titleLabel)}</h1><div class="sub">共 ${items.length} 条 · 导出于 ${dateStr}</div>${cards}</body></html>`;
    downloadTextFile(doc, `${safeBase}-${dateStr}.html`, 'text/html;charset=utf-8');
    notify('success', `已导出 HTML 故事档案（${items.length} 条）`);
    return;
  }
  const md = [
    `# ${titleLabel}`,
    `> 共 ${items.length} 条 · 导出时间：${dateStr}`,
    '',
    ...items.map((it, i) => {
      const meta = [it.kind === 'message' ? '全文' : '词句', it.charName, typeof it.floorId === 'number' ? `#${it.floorId}` : '', formatTime(it.createdAt)].filter(Boolean).join(' · ');
      const parts = [
        `## ${i + 1}. ${it.title || (it.kind === 'message' ? '收藏全文' : '收藏词句')}`,
        `_${meta}_${it.tags?.length ? ` · 标签：${it.tags.map((t) => `\`${t}\``).join(' ')}` : ''}`,
        '',
        it.content || '',
      ];
      if (it.note) parts.push('', `> **备注**：${it.note}`);
      return parts.join('\n');
    }),
  ].join('\n\n---\n\n');
  downloadTextFile(md, `${safeBase}-${dateStr}.md`, 'text/markdown;charset=utf-8');
  notify('success', `已导出 Markdown 故事档案（${items.length} 条）`);
}

function getChatScrollContainerForQuickBar() {
  const chatEl = document.getElementById('chat');
  if (!chatEl) return null;
  let cur = chatEl;
  while (cur && cur !== document.body && cur !== document.documentElement) {
    try {
      const ovY = window.getComputedStyle(cur)?.overflowY || '';
      if ((ovY === 'auto' || ovY === 'scroll' || ovY === 'overlay') && cur.scrollHeight >= cur.clientHeight) {
        return cur;
      }
    } catch (e) {}
    cur = cur.parentElement;
  }
  return chatEl;
}

function hideSelectionQuickBar() {
  pendingSelectionInfo = null;
  selQuickBarEl?.classList.remove('is-open');
}

function handleChatSelectionChange() {
  if (!state.store?.settings?.enableSelectionQuickBar) { hideSelectionQuickBar(); return; }
  const sel = window.getSelection?.();
  if (!sel || sel.isCollapsed || sel.rangeCount === 0) { hideSelectionQuickBar(); return; }
  const text = sel.toString().trim();
  if (text.length < 2) { hideSelectionQuickBar(); return; }
  const rootEl = uiCtx.getRootEl();
  const anchorNode = sel.anchorNode;
  if (!anchorNode || (rootEl && rootEl.contains(anchorNode))) return;
  const el = anchorNode.nodeType === 1 ? anchorNode : anchorNode.parentElement;
  const mesEl = el?.closest?.('#chat .mes');
  if (!mesEl) { hideSelectionQuickBar(); return; }
  const mesIdRaw = mesEl.getAttribute('mesid');
  const floorId = mesIdRaw !== null && mesIdRaw !== '' ? Number(mesIdRaw) : null;
  const isUser = mesEl.getAttribute('is_user') === 'true';
  const speaker = (mesEl.querySelector('.ch_name, .name_text')?.textContent || '').trim();
  let rect = null;
  try { const r = sel.getRangeAt(0).getBoundingClientRect(); if (r && (r.width > 0 || r.height > 0)) rect = r; } catch (e) {}
  if (!rect) { hideSelectionQuickBar(); return; }
  pendingSelectionInfo = { text, floorId: (floorId !== null && !Number.isNaN(floorId)) ? floorId : null, role: isUser ? 'user' : 'assistant', speaker, meta: getCurrentChatMeta() };

  if (!selQuickBarEl && rootEl) {
    selQuickBarEl = document.createElement('div');
    selQuickBarEl.className = 'td-sel-quickbar';
    selQuickBarEl.innerHTML = `
      <div class='td-sel-qb-row'>
        <button type='button' class='td-sel-qb-btn primary' data-sel-act='fav'>${ICONS.bookmark} 收藏词句</button>
        <button type='button' class='td-sel-qb-btn' data-sel-act='favFloor'>${ICONS.layers} 收藏全文</button>
        <button type='button' class='td-sel-qb-btn' data-sel-act='note'>${ICONS.note} 记笔记</button>
        <button type='button' class='td-sel-qb-btn' data-sel-act='newNote'>${ICONS.plus} 新建笔记</button>
        <button type='button' class='td-sel-qb-close' data-sel-act='close' title='关闭'>×</button>
      </div>
      <div class='td-sel-qb-row'>
        <button type='button' class='td-sel-qb-btn' data-sel-act='jumpFloor'>${ICONS.move} 楼层跳转</button>
        <button type='button' class='td-sel-qb-btn' data-sel-act='scrollBottom'>↓ 回底</button>
      </div>`;
    const stopEv = (ev) => { ev.preventDefault(); ev.stopPropagation(); };
    selQuickBarEl.addEventListener('pointerdown', stopEv);
    selQuickBarEl.addEventListener('mousedown', stopEv);
    selQuickBarEl.addEventListener('click', (ev) => {
      const btn = ev.target.closest('[data-sel-act]');
      if (!btn) return;
      stopEv(ev);
      const act = btn.getAttribute('data-sel-act'), info = pendingSelectionInfo;
      if (act === 'close' || !info) { hideSelectionQuickBar(); return; }
      if (act === 'fav') {
        ensureFavoritesLoaded().then(() => {
          if (addFavoriteItem({ kind: 'highlight', text: info.text, floorId: info.floorId, role: info.role, speaker: info.speaker, meta: info.meta })) {
            notify('success', `已收藏词句（${info.text.slice(0, 18)}${info.text.length > 18 ? '…' : ''}）`);
            if (state.panelOpen && state.modal?.type === 'favorites') uiCtx.renderModal();
          }
        });
      } else if (act === 'favFloor') {
        if (typeof info.floorId !== 'number' || Number.isNaN(info.floorId) || !hasTH('getChatMessages')) {
          notify('warning', '未能定位到当前楼层消息');
        } else {
          let msg = null;
          try { msg = callTH('getChatMessages', info.floorId)?.[0] || null; } catch (err) {}
          if (!msg?.message) notify('warning', `未读取到楼层 #${info.floorId} 的消息内容`);
          else ensureFavoritesLoaded().then(() => {
            if (addFavoriteItem({ kind: 'message', title: `${msg.name || (msg.role === 'user' ? '用户' : 'AI')} #${msg.message_id}`, text: msg.message, floorId: msg.message_id, role: msg.role, speaker: msg.name || '', meta: info.meta })) {
              notify('success', `已收藏全文 #${msg.message_id}`);
              if (state.panelOpen && state.modal?.type === 'favorites') uiCtx.renderModal();
            }
          });
        }
      } else if (act === 'note') {
        appendNoteToBackend({
          id: genId(),
          content: info.text.trim(),
          tag: '',
          folderId: '',
          pinned: false,
          charId: info.meta?.charId || '',
          charName: info.meta?.charName || '',
          chatId: info.meta?.chatId || '',
          createdAt: Date.now(),
          updatedAt: Date.now(),
        }).then(() => {
          notify('success', '已快速保存为聊天笔记');
        }).catch((err) => notify('error', `保存笔记失败：${err?.message || err}`));
      } else if (act === 'newNote') {
        const metaCopy = info.meta || getCurrentChatMeta();
        openPrompt({
          title: '新建聊天笔记',
          message: '编辑或补充要记录的笔记内容：',
          placeholder: '输入笔记内容...',
          defaultValue: info.text.trim(),
          confirmText: '保存笔记',
          confirmClass: 'primary',
          onConfirm: (rawText) => {
            const clean = String(rawText || '').trim();
            if (!clean) { notify('warning', '笔记内容不能为空'); return; }
            appendNoteToBackend({
              id: genId(),
              content: clean,
              tag: '',
              folderId: '',
              pinned: false,
              charId: metaCopy.charId || '',
              charName: metaCopy.charName || '',
              chatId: metaCopy.chatId || '',
              createdAt: Date.now(),
              updatedAt: Date.now(),
            }).then(() => {
              notify('success', '已新建聊天笔记');
            }).catch((err) => notify('error', `保存笔记失败：${err?.message || err}`));
          },
        });
      } else if (act === 'jumpFloor') {
        let lastId = -1;
        try {
          if (hasTH('getLastMessageId')) lastId = Number(callTH('getLastMessageId'));
          if (Number.isNaN(lastId)) lastId = -1;
        } catch (e) {}
        openPrompt({
          title: '楼层跳转',
          message: lastId >= 0 ? `请输入目标楼层号 (0 ~ ${lastId})：` : '请输入要跳转的楼层号：',
          placeholder: lastId >= 0 ? `0 ~ ${lastId}` : '例如：0',
          defaultValue: typeof info.floorId === 'number' ? String(info.floorId) : '',
          confirmText: '跳转',
          confirmClass: 'primary',
          onConfirm: (rawVal) => {
            const s = String(rawVal ?? '').trim();
            const n = Number(s);
            if (s === '' || Number.isNaN(n) || n < 0) {
              notify('warning', '请输入有效的楼层号（>= 0）');
              return;
            }
            const target = lastId >= 0 ? Math.min(lastId, Math.floor(n)) : Math.floor(n);
            jumpToChatFloor(target, '');
          },
        });
      } else if (act === 'scrollBottom') {
        const scrollEl = getChatScrollContainerForQuickBar();
        if (scrollEl) {
          const maxTop = Math.max(0, scrollEl.scrollHeight - scrollEl.clientHeight);
          if (typeof scrollEl.scrollTo === 'function') scrollEl.scrollTo({ top: maxTop, behavior: 'smooth' });
          else scrollEl.scrollTop = maxTop;
        }
      }
      try { window.getSelection()?.removeAllRanges(); } catch (e) {}
      hideSelectionQuickBar();
    });
    rootEl.appendChild(selQuickBarEl);
  }
  if (selQuickBarEl) {
    const vp = uiCtx.getViewportRect();
    const isMob = isMobileSelectionViewport();
    selQuickBarEl.classList.toggle('is-docked-bottom', isMob);
    selQuickBarEl.style.left = '8px';
    selQuickBarEl.style.top = '8px';
    selQuickBarEl.classList.add('is-open');

    const measured = selQuickBarEl.getBoundingClientRect();
    const realW = Math.min(measured.width || 300, vp.w - 16);
    const realH = measured.height || 72;
    const minX = vp.x + 8;
    const maxX = Math.max(minX, vp.x + vp.w - realW - 8);
    const minY = vp.y + 8;
    const maxY = Math.max(minY, vp.y + vp.h - realH - 12);

    if (isMob) {
      selQuickBarEl.style.left = `${Math.max(minX, Math.min(maxX, Math.round(vp.x + (vp.w - realW) / 2)))}px`;
      selQuickBarEl.style.top = `${maxY}px`;
    } else {
      const desiredX = Math.round(rect.left + rect.width / 2 - realW / 2);
      selQuickBarEl.style.left = `${Math.max(minX, Math.min(maxX, desiredX))}px`;
      const topAbove = Math.round(rect.top - realH - 8);
      selQuickBarEl.style.top = `${topAbove >= minY ? topAbove : Math.max(minY, Math.min(maxY, Math.round(rect.bottom + 8)))}px`;
    }
  }
}

function stepFavDetail(dir) {
  const pc = state.previewCtx;
  if (!pc || pc.type !== 'favDetail') return false;
  const navIds = Array.isArray(pc.navIds) ? pc.navIds : [];
  const nextIdx = navIds.indexOf(pc.favId) + dir;
  if (nextIdx >= 0 && nextIdx < navIds.length) {
    pc.favId = navIds[nextIdx];
    pc.selectedText = '';
    uiCtx.renderPreviewModal();
    return true;
  }
  return false;
}

function onDocSelectionChange() { if (selChangeTimer) clearTimeout(selChangeTimer); selChangeTimer = setTimeout(handleChatSelectionChange, 140); }
function onDocScrollHideSel() { if (selQuickBarEl?.classList.contains('is-open')) hideSelectionQuickBar(); }

function onPreviewIframeMessage(ev) {
  const data = ev?.data;
  if (!data || data.source !== 'td-fav-preview') return;
  const pc = state.previewCtx;
  if (!pc || pc.type !== 'favDetail') return;
  const iframe = uiCtx.getPreviewLayer()?.querySelector('iframe.td-regex-render-frame');
  if (!iframe || ev.source !== iframe.contentWindow) return;
  if (data.type === 'swipe') {
    stepFavDetail(Number(data.dir) > 0 ? 1 : -1);
    return;
  }
  if (data.type === 'err') {
    const errEl = uiCtx.getPreviewLayer()?.querySelector("[data-role='fav-embed-err']");
    const msg = String(data.message || '').trim();
    if (errEl && msg) { errEl.textContent = `美化脚本运行异常：${msg}`; errEl.style.display = 'block'; }
    return;
  }
  if (data.type === 'hlClick' && data.text) {
    const txt = String(data.text || '').trim();
    if (txt) {
      copyToClipboard(txt)
        .then(() => notify('success', '已复制高亮内容'))
        .catch(() => notify('error', '复制失败'));
    }
    return;
  }
  if (data.type === 'annoClick' && data.id) {
    const fav = favStore.items.find((x) => x.id === pc.favId);
    const anno = fav ? getNormalizedAnnotations(fav).find((a) => a.id === data.id) : null;
    if (!anno) return;
    if (pc.isFullscreen && pc.fsMode !== 'edit') {
      const qPreview = anno.text.length > 24 ? `${anno.text.slice(0, 24)}…` : anno.text;
      notify('info', anno.comment || '（无批注文字）', {
        title: `批注 · ${qPreview}`,
        forceShow: true,
        duration: 5000,
      });
      return;
    }
    state.selectPopup = {
      type: 'favAnnoEdit',
      favId: fav.id,
      annoId: anno.id,
      quote: anno.text,
      comment: anno.comment,
      color: anno.color || 'blue',
      returnToAnnoMgr: false,
    };
    uiCtx.renderSelectPopup();
    return;
  }
  if (data.type !== 'sel') return;
  const txt = String(data.text || '').trim().slice(0, 500);
  pc.selectedText = txt;
  const fav = favStore.items.find((x) => x.id === pc.favId);
  if (fav) syncFavSelectionUi(fav, pc);
}

function onPreviewTouchStart(ev) {
  const pc = state.previewCtx;
  if (!pc || (pc.type !== 'favDetail' && pc.type !== 'noteDetail')) return;
  if (ev.touches && ev.touches.length === 1) {
    previewSwipeStart = { x: ev.touches[0].clientX, y: ev.touches[0].clientY, t: Date.now() };
  } else {
    previewSwipeStart = null;
  }
}

function onPreviewTouchEnd(ev) {
  const start = previewSwipeStart;
  previewSwipeStart = null;
  if (!start || !ev.changedTouches || !ev.changedTouches.length) return;
  const pc = state.previewCtx;
  if (!pc || (pc.type !== 'favDetail' && pc.type !== 'noteDetail')) return;
  const sel = window.getSelection?.();
  if (sel && !sel.isCollapsed && sel.toString().trim().length > 0) return;
  const dx = ev.changedTouches[0].clientX - start.x;
  const dy = ev.changedTouches[0].clientY - start.y;
  if (Date.now() - start.t < 550 && Math.abs(dx) >= 68 && Math.abs(dx) > Math.abs(dy) * 1.7) {
    const dir = dx < 0 ? 1 : -1;
    if (pc.type === 'favDetail') stepFavDetail(dir);
    else {
      const btn = uiCtx.getPreviewLayer()?.querySelector(`[data-action='note-detail-step'][data-dir='${dir}']`);
      if (btn && !btn.disabled) btn.click();
    }
  }
}

export function initSelectionQuickBar() {
  if (selListenersBound) return;
  selListenersBound = true;
  document.addEventListener('selectionchange', onDocSelectionChange);
  document.addEventListener('scroll', onDocScrollHideSel, true);
  window.addEventListener('message', onPreviewIframeMessage);
  const pl = uiCtx.getPreviewLayer();
  if (pl && !pl.dataset.tdSwipeBound) {
    pl.dataset.tdSwipeBound = '1';
    pl.addEventListener('touchstart', onPreviewTouchStart, { passive: true });
    pl.addEventListener('touchend', onPreviewTouchEnd, { passive: true });
  }
}

export function destroySelectionQuickBar() {
  if (selChangeTimer) { clearTimeout(selChangeTimer); selChangeTimer = null; }
  if (favSearchTimer) { clearTimeout(favSearchTimer); favSearchTimer = null; }
  document.removeEventListener('selectionchange', onDocSelectionChange);
  document.removeEventListener('scroll', onDocScrollHideSel, true);
  window.removeEventListener('message', onPreviewIframeMessage);
  selQuickBarEl?.remove();
  selQuickBarEl = null;
  pendingSelectionInfo = null;
  selListenersBound = false;
}

function matchScope(item, scope, meta) {
  if (scope === 'chat') return meta.chatId ? item.chatId === meta.chatId : !item.chatId;
  if (scope === 'char') return meta.charId ? item.charId === meta.charId : !item.charId;
  return true;
}

function getActiveFolderId(m) {
  return (m?.folderFilter && m.folderFilter !== 'all' && m.folderFilter !== 'unfiled') ? m.folderFilter : '';
}

function getAllFavTagsSummary(items, includeDefined = true) {
  const map = new Map();
  if (includeDefined) {
    (favStore.tagList || []).forEach((t) => {
      const clean = String(t || '').trim();
      if (clean && !map.has(clean)) map.set(clean, 0);
    });
  }
  (items || []).forEach((it) => {
    (Array.isArray(it?.tags) ? it.tags : []).forEach((t) => {
      const clean = String(t || '').trim();
      if (!clean) return;
      map.set(clean, (map.get(clean) || 0) + 1);
    });
  });
  return Array.from(map.entries())
    .map(([tag, count]) => ({ tag, count }))
    .sort((a, b) => (b.count - a.count) || a.tag.localeCompare(b.tag, 'zh-CN'));
}

function registerFavTags(tagsArr) {
  const clean = (Array.isArray(tagsArr) ? tagsArr : []).map((s) => String(s || '').trim()).filter(Boolean);
  if (clean.length === 0) return false;
  let changed = false;
  clean.forEach((t) => {
    if (!favStore.tagList.includes(t)) {
      favStore.tagList.push(t);
      changed = true;
    }
  });
  return changed;
}

function getFilteredFavorites(m, meta, foldersList = favStore.folders, itemsList = favStore.items) {
  const folderById = new Map(foldersList.map((f) => [f.id, f.name]));
  const scope = m.scope || (meta.chatId ? 'chat' : 'all');
  const folderFilter = m.folderFilter || 'all';
  const kindFilter = m.kindFilter || 'all';
  const tagFilter = m.tagFilter || '';
  const q = (m.query || '').trim().toLowerCase();
  return itemsList
    .filter((it) => {
      if (!matchScope(it, scope, meta)) return false;
      const fid = it.folderId || '';
      if (folderFilter === 'unfiled' && fid && folderById.has(fid)) return false;
      if (folderFilter !== 'all' && folderFilter !== 'unfiled' && fid !== folderFilter) return false;
      if (kindFilter !== 'all' && it.kind !== kindFilter) return false;
      if (tagFilter && !(Array.isArray(it.tags) && it.tags.includes(tagFilter))) return false;
      if (!q) return true;
      return (it.content || '').toLowerCase().includes(q)
        || (it.title || '').toLowerCase().includes(q)
        || (it.note || '').toLowerCase().includes(q)
        || (it.charName || '').toLowerCase().includes(q)
        || (it.tags || []).some((t) => t.toLowerCase().includes(q));
    })
    .slice()
    .sort((a, b) => (!!b.pinned - !!a.pinned) || ((b.createdAt || 0) - (a.createdAt || 0)));
}

function renderFavoritesModal(m, modalLayerEl) {
  const savedScrolls = {};
  modalLayerEl.querySelectorAll('[data-scroll-bar]').forEach((el) => {
    savedScrolls[el.getAttribute('data-scroll-bar')] = el.scrollLeft || 0;
  });
  const meta = getCurrentChatMeta();
  const list = favStore.items;
  const folders = favStore.folders;
  const folderById = new Map(folders.map((f) => [f.id, f.name]));
  const scope = m.scope || (meta.chatId ? 'chat' : 'all');
  const folderFilter = m.folderFilter || 'all';
  const kindFilter = m.kindFilter || 'all';
  const batchMode = !!m.batchMode;
  const selectedSet = m.selectedIds instanceof Set ? m.selectedIds : (m.selectedIds = new Set());

  const tagFilter = m.tagFilter || '';
  const scoped = list.filter((it) => matchScope(it, scope, meta));
  const unfiledCount = scoped.filter((it) => !it.folderId || !folderById.has(it.folderId)).length;
  const favTagSummary = getAllFavTagsSummary(scoped);
  const filtered = getFilteredFavorites(m, meta, folders, list);
  m._lastVisibleIds = filtered.map((x) => x.id);

  const tagBarHtml = `
    <div class='td-chip-bar-wrap'>
      <div class='td-filter-bar td-folder-bar' data-scroll-bar='fav-tags' style='gap:4px;'>
        <button type='button' class='td-chip sm ${!tagFilter ? 'active' : ''}' data-action='fav-set-tag' data-tag=''>全部标签</button>
        ${favTagSummary.slice(0, 24).map(({ tag, count }) => (
          `<button type='button' class='td-chip sm ${tagFilter === tag ? 'active' : ''}' data-action='fav-set-tag' data-tag='${escapeHtml(tag)}'>${escapeHtml(tag)} (${count})</button>`
        )).join('')}
      </div>
      <button type='button' class='td-chip sm td-bar-fixed-btn' data-action='fav-open-tag-mgr'>${ICONS.sliders} 管理标签</button>
    </div>`;

  const batchBarHtml = batchMode ? `
    <div class='td-char-batch-bar'>
      <div style='display:flex;align-items:center;gap:5px;flex-wrap:wrap;'>
        <span class='td-mode-tag multi' data-role='fav-batch-count'>已选 ${selectedSet.size}</span>
        <button type='button' class='td-chip sm' data-action='fav-batch-all'>全选可见 (${filtered.length})</button>
        <button type='button' class='td-chip sm' data-action='fav-batch-none'>清空</button>
        <button type='button' class='td-btn xs' data-action='fav-batch-tags' ${selectedSet.size === 0 ? 'disabled' : ''}>批量标签</button>
        <button type='button' class='td-btn xs danger' data-action='fav-batch-del' style='margin-left:auto;' ${selectedSet.size === 0 ? 'disabled' : ''}>${ICONS.trash} 批量删除</button>
      </div>
    </div>` : '';

  const folderChipsHtml = `
    <div class='td-chip-bar-wrap'>
      <div class='td-filter-bar td-folder-bar' data-scroll-bar='fav-folders' style='gap:4px;'>
        <button type='button' class='td-chip sm ${folderFilter === 'all' ? 'active' : ''}' data-action='fav-set-folder' data-folder='all'>全部 (${scoped.length})</button>
        <button type='button' class='td-chip sm ${folderFilter === 'unfiled' ? 'active' : ''}' data-action='fav-set-folder' data-folder='unfiled'>未归类 (${unfiledCount})</button>
        ${folders.map((f) => {
          const cnt = scoped.filter((it) => it.folderId === f.id).length;
          return `<button type='button' class='td-chip sm ${folderFilter === f.id ? 'active' : ''}' data-action='fav-set-folder' data-folder='${escapeHtml(f.id)}'>📁 ${escapeHtml(f.name)} (${cnt})</button>`;
        }).join('')}
      </div>
      <button type='button' class='td-chip sm td-bar-fixed-btn' data-action='fav-open-folder-mgr'>${ICONS.folderPlus} 管理文件夹</button>
    </div>`;

  const folderMgrHtml = '';

  const rowsHtml = favStore.loading
    ? `<div class='td-group-empty'>正在从酒馆后端读取收藏夹...</div>`
    : filtered.map((it) => {
      const isMsg = it.kind === 'message';
      const hasExtra = isMsg && hasExtraBlocks(it.content);
      const fName = it.folderId ? folderById.get(it.folderId) : '';
      const previewText = isMsg ? (extractCleanBody(it.content) || it.content) : it.content;
      const isSameChat = !!(meta.chatId && it.chatId === meta.chatId && typeof it.floorId === 'number');
      const titleText = it.title || (isMsg ? (it.speaker ? `${it.speaker} 的全文` : '收藏全文') : '收藏词句');
      const metaTags = [it.charName || '', typeof it.floorId === 'number' ? `#${it.floorId}` : '', formatTime(it.createdAt)].filter(Boolean).join(' · ');

      const checked = batchMode && selectedSet.has(it.id);
      return `
        <div class='td-mgr-row ${it.pinned || checked ? 'is-active' : ''}'>
          <div class='td-mgr-row-head is-wrap-head'>
            <div class='td-mgr-row-left' style='flex-wrap:wrap;gap:5px;align-items:center;'>
              ${batchMode ? `<input type='checkbox' class='td-checkbox' data-action='fav-batch-check' data-id='${escapeHtml(it.id)}' ${checked ? 'checked' : ''} />` : ''}
              <span class='td-mode-tag ${isMsg ? 'multi' : 'single'}'>${isMsg ? '全文' : '词句'}</span>
              ${fName ? `<span class='td-src-badge'>📁 ${escapeHtml(fName)}</span>` : ''}
              ${hasExtra ? "<span class='td-src-badge'>含附加块</span>" : ''}
              ${(it.tags || []).map((t) => `<span class='td-src-badge'>${escapeHtml(t)}</span>`).join('')}
              <span class='td-mgr-row-title is-wrap' style='flex:1 1 110px;'>${it.pinned ? '★ ' : ''}${escapeHtml(titleText)}</span>
            </div>
            <span class='td-src-badge' style='flex-shrink:0;'>${escapeHtml(metaTags)}</span>
          </div>
          <div class='td-jrn-excerpt'>${escapeHtml(previewText.slice(0, 220))}${previewText.length > 220 ? '…' : ''}</div>
          ${it.note ? `<div class='td-jrn-note-line'>备注：${escapeHtml(it.note)}</div>` : ''}
          ${batchMode ? '' : `
            <div class='td-mgr-row-actions'>
              <button type='button' class='td-btn sm primary' data-action='fav-open-detail' data-id='${escapeHtml(it.id)}'>${ICONS.eye} 查看</button>
              ${isSameChat ? `<button type='button' class='td-btn sm' data-action='fav-jump' data-floor='${it.floorId}' data-id='${escapeHtml(it.id)}'>定位</button>` : ''}
              <button type='button' class='td-btn sm icon-only' data-action='fav-quick-edit' data-id='${escapeHtml(it.id)}' title='编辑标题、文件夹、标签与备注'>${ICONS.edit}</button>
              <button type='button' class='td-btn sm icon-only' data-action='fav-move-folder' data-id='${escapeHtml(it.id)}' title='移动到文件夹'>${ICONS.folderPlus}</button>
              <button type='button' class='td-btn sm icon-only ${it.pinned ? 'primary' : ''}' data-action='fav-pin' data-id='${escapeHtml(it.id)}' title='${it.pinned ? '取消置顶' : '置顶'}'>${ICONS.pin}</button>
              <button type='button' class='td-btn sm icon-only' data-action='fav-copy' data-id='${escapeHtml(it.id)}' title='复制原文'>${ICONS.copy}</button>
              <button type='button' class='td-btn sm icon-only danger' data-action='fav-del' data-id='${escapeHtml(it.id)}' title='删除收藏'>${ICONS.trash}</button>
            </div>`}
        </div>`;
    }).join('');

  modalLayerEl.innerHTML = `
    <div class='td-modal td-modal-tall'>
      <div class='td-modal-head'>
        <div class='td-modal-title'>${ICONS.bookmark} 收藏夹 (${list.length})</div>
        <div class='td-modal-head-actions'>
          <button type='button' class='td-btn sm primary' data-action='fav-open-reader' title='全屏小说阅读模式' ${filtered.length === 0 ? 'disabled' : ''}>${ICONS.fileText} 阅读</button>
          <button type='button' class='td-btn sm' data-action='open-notes' title='跳转到聊天笔记'>${ICONS.note} 笔记</button>
          <button type='button' class='td-btn sm ${batchMode ? 'warn' : ''}' data-action='fav-toggle-batch'>${batchMode ? '退出' : '批量'}</button>
          <button type='button' class='td-icon-btn' data-action='fav-open-snapshots' title='收藏夹快照'>${ICONS.camera}</button>
          <button type='button' class='td-icon-btn' data-action='fav-open-export' title='导出故事档案'>${ICONS.download}</button>
          <button class='td-icon-btn' data-action='open-help' data-help-key='favorites' title='功能说明'>${ICONS.help}</button>
          <button class='td-icon-btn' data-action='close-modal'>${ICONS.close}</button>
        </div>
      </div>
      <div class='td-modal-body td-picker-body' style='gap:7px;'>
        ${folderChipsHtml}
        ${folderMgrHtml}
        ${meta.inChat ? `
          <div class='td-dual-btn-row'>
            <button type='button' class='td-btn sm primary' data-action='fav-save-latest'>${ICONS.bookmark} 收藏最新全文</button>
            <button type='button' class='td-btn sm' data-action='fav-open-picker'>${ICONS.list} 批量选取全文</button>
          </div>` : ''}
        <div class='td-search-input-wrap'>
          <input class='td-input' id='td-fav-search' type='text' placeholder='搜索收藏内容、备注、角色或标签...' value='${escapeHtml(m.query || '')}' style='height:32px;font-size:12.5px;border-radius:8px;padding:0 ${m.query ? '26px' : '10px'} 0 10px;' />
          ${m.query ? `<button type='button' class='td-search-clear' data-action='fav-clear-search' title='清空'>${ICONS.close}</button>` : ''}
        </div>
        <div class='td-filter-bar'>
          <button type='button' class='td-chip sm ${scope === 'chat' ? 'active' : ''}' data-action='fav-set-scope' data-scope='chat'>当前聊天</button>
          <button type='button' class='td-chip sm ${scope === 'char' ? 'active' : ''}' data-action='fav-set-scope' data-scope='char'>当前角色</button>
          <button type='button' class='td-chip sm ${scope === 'all' ? 'active' : ''}' data-action='fav-set-scope' data-scope='all'>全部</button>
          <span style='opacity:0.35;'>|</span>
          <button type='button' class='td-chip sm ${kindFilter === 'all' ? 'active' : ''}' data-action='fav-set-kind' data-kind='all'>全部类型</button>
          <button type='button' class='td-chip sm ${kindFilter === 'highlight' ? 'active' : ''}' data-action='fav-set-kind' data-kind='highlight'>词句</button>
          <button type='button' class='td-chip sm ${kindFilter === 'message' ? 'active' : ''}' data-action='fav-set-kind' data-kind='message'>全文</button>
        </div>
        ${tagBarHtml}
        ${batchBarHtml}
        <div class='td-picker-list td-scroll'>
          ${rowsHtml || `<div class='td-group-empty'>${meta.inChat ? '暂无收藏。选中聊天文本可一键收藏词句，或点击上方收藏全文' : '暂无收藏记录'}</div>`}
        </div>
      </div>
      <div class='td-modal-foot'>
        <button type='button' class='td-btn' style='margin-right:auto;' data-action='fav-manual-add'>${ICONS.plus} 手动添加</button>
        <button type='button' class='td-btn primary' data-action='close-modal'>完成</button>
      </div>
    </div>`;
  uiCtx.syncOverlayBounds();
  const restoreBars = () => {
    Object.keys(savedScrolls).forEach((key) => {
      const left = savedScrolls[key];
      if (left > 0) {
        const el = modalLayerEl.querySelector(`[data-scroll-bar='${key}']`);
        if (el) el.scrollLeft = left;
      }
    });
  };
  restoreBars();
  requestAnimationFrame(restoreBars);
}

export const favoritesUiModule = {
  renderSelectPopup(sp, selectLayerEl) {
    if (sp.type === 'favNavList') {
      const pc = state.previewCtx?.type === 'favDetail' ? state.previewCtx : null;
      const navIds = Array.isArray(pc?.navIds) ? pc.navIds : [];
      const curId = pc?.favId || '';
      const rowsHtml = navIds.map((id, idx) => {
        const it = favStore.items.find((x) => x.id === id);
        if (!it) return '';
        const isMsg = it.kind === 'message';
        const active = id === curId;
        const title = it.title || (isMsg ? (it.speaker ? `${it.speaker} 的全文` : '收藏全文') : '收藏词句');
        const sub = (isMsg ? (extractCleanBody(it.content) || it.content) : it.content).replace(/\s+/g, ' ').trim().slice(0, 60);
        return `
          <button type='button' class='td-select-option ${active ? 'active' : ''}' data-action='fav-nav-pick' data-id='${escapeHtml(id)}' style='align-items:flex-start;padding:8px 10px;'>
            <span class='td-select-option-left' style='flex-direction:column;align-items:flex-start;gap:2px;'>
              <span style='display:flex;align-items:center;gap:5px;max-width:100%;'>
                <span class='td-idx-badge'>${idx + 1}</span>
                <span class='td-mode-tag ${isMsg ? 'multi' : 'single'}'>${isMsg ? '全文' : '词句'}</span>
                <span class='td-select-option-name' style='font-size:12.5px;'>${it.pinned ? '★ ' : ''}${escapeHtml(title)}</span>
              </span>
              ${sub ? `<span style='font-size:11px;color:var(--td-text-muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:100%;'>${escapeHtml(sub)}</span>` : ''}
            </span>
            ${active ? "<span class='td-mode-tag ok'>当前</span>" : ''}
          </button>`;
      }).join('');
      selectLayerEl.innerHTML = `
        <div class='td-modal td-modal-tall'>
          <div class='td-modal-head'>
            <div class='td-modal-title'>${ICONS.list} 切换收藏条目 (${navIds.length})</div>
            <button type='button' class='td-icon-btn' data-action='close-select-popup'>${ICONS.close}</button>
          </div>
          <div class='td-modal-body td-picker-body'>
            <div class='td-select-list td-picker-list td-scroll'>${rowsHtml || "<div class='td-group-empty'>暂无条目</div>"}</div>
          </div>
          <div class='td-modal-foot'>
            <button type='button' class='td-btn primary' data-action='close-select-popup'>关闭</button>
          </div>
        </div>`;
      uiCtx.syncOverlayBounds();
      return true;
    }

    if (sp.type === 'favBatchTags' && state.modal?.type === 'favorites') {
      const allTagNames = getAllFavTagsSummary(favStore.items, true).map((x) => x.tag);
      sp.addTags = Array.isArray(sp.addTags) ? sp.addTags : [];
      sp.remTags = Array.isArray(sp.remTags) ? sp.remTags : [];
      selectLayerEl.innerHTML = `
        <div class='td-modal td-modal-sm'>
          <div class='td-modal-head'>
            <div class='td-modal-title'>批量管理标签 (${sp.count} 条)</div>
            <button type='button' class='td-icon-btn' data-action='close-select-popup'>${ICONS.close}</button>
          </div>
          <div class='td-modal-body' style='gap:9px;'>
            <div class='td-field'>
              <label class='td-label'>添加标签（可多选）</label>
              ${renderTagCheckboxesHtml({
                allTags: allTagNames,
                selectedTags: sp.addTags,
                action: 'fav-bt-toggle-add',
                addInputId: 'td-fav-bt-add-input',
                addAction: 'fav-bt-add-new',
              })}
            </div>
            <div class='td-field'>
              <label class='td-label'>移除标签（可多选）</label>
              ${renderTagCheckboxesHtml({
                allTags: allTagNames,
                selectedTags: sp.remTags,
                action: 'fav-bt-toggle-rem',
                emptyHint: '暂无可移除的标签',
              })}
            </div>
          </div>
          <div class='td-modal-foot'>
            <button type='button' class='td-btn' data-action='close-select-popup'>取消</button>
            <button type='button' class='td-btn primary' data-action='fav-batch-tags-confirm'>应用</button>
          </div>
        </div>`;
      uiCtx.syncOverlayBounds();
      return true;
    }

    if (sp.type === 'favAnnoEdit') {
      const activeColor = HL_COLOR_MAP[sp.color] ? sp.color : 'blue';
      const swatches = HL_COLORS.map((c) => (
        `<button type='button' class='td-hl-swatch ${c.id === activeColor ? 'is-active' : ''}' data-action='fav-anno-set-color' data-color='${c.id}' style='background:${c.swatch};' title='颜色：${c.label}'></button>`
      )).join('');
      selectLayerEl.innerHTML = `
        <div class='td-modal td-modal-sm'>
          <div class='td-modal-head'>
            <div class='td-modal-title'>${sp.annoId ? '编辑划线批注' : '添加划线批注'}</div>
            <button type='button' class='td-icon-btn' data-action='fav-anno-close'>${ICONS.close}</button>
          </div>
          <div class='td-modal-body' style='gap:8px;'>
            <div class='td-field'>
              <label class='td-label'>引用词句</label>
              <textarea class='td-textarea td-scroll' id='td-fav-anno-quote' style='min-height:56px;height:68px;font-family:inherit;font-size:12.5px;' ${sp.annoId ? 'readonly' : ''} placeholder='输入或粘贴要批注的原文词句...'>${escapeHtml(sp.quote || '')}</textarea>
            </div>
            <div class='td-field'>
              <label class='td-label'>批注颜色</label>
              <div class='td-hl-swatches'>${swatches}</div>
            </div>
            <div class='td-field'>
              <label class='td-label'>批注内容</label>
              <textarea class='td-textarea td-scroll' id='td-fav-anno-comment' style='min-height:84px;height:100px;font-family:inherit;font-size:13px;' placeholder='写下你的想法、赏析或批注...'>${escapeHtml(sp.comment || '')}</textarea>
            </div>
          </div>
          <div class='td-modal-foot'>
            ${sp.annoId ? `<button type='button' class='td-btn danger' style='margin-right:auto;' data-action='fav-anno-edit-del'>删除批注</button>` : ''}
            <button type='button' class='td-btn' data-action='fav-anno-close'>取消</button>
            <button type='button' class='td-btn primary' data-action='fav-anno-save'>${ICONS.save} 保存批注</button>
          </div>
        </div>`;
      uiCtx.syncOverlayBounds();
      return true;
    }

    if (sp.type === 'favAnnoManager') {
      const fav = favStore.items.find((x) => x.id === sp.favId);
      if (!fav) return false;
      const hlList = getNormalizedHighlights(fav);
      const annoList = getNormalizedAnnotations(fav);
      const totalCnt = hlList.length + annoList.length;
      const batchMode = !!sp.batchMode;
      if (!(sp.selectedHls instanceof Set)) sp.selectedHls = new Set();
      if (!(sp.selectedAnnos instanceof Set)) sp.selectedAnnos = new Set();
      const selTotal = sp.selectedHls.size + sp.selectedAnnos.size;

      const batchBarHtml = batchMode ? `
        <div class='td-char-batch-bar'>
          <div style='display:flex;align-items:center;gap:5px;flex-wrap:wrap;'>
            <span class='td-mode-tag multi'>已选 ${selTotal}</span>
            <button type='button' class='td-chip sm' data-action='fav-mgr-batch-all'>全选 (${totalCnt})</button>
            <button type='button' class='td-chip sm' data-action='fav-mgr-batch-none'>清空</button>
            <button type='button' class='td-btn xs danger' data-action='fav-mgr-batch-del' style='margin-left:auto;' ${selTotal === 0 ? 'disabled' : ''}>${ICONS.trash} 批量删除</button>
          </div>
        </div>` : '';

      const hlRows = hlList.map((h, idx) => {
        const bg = HL_COLOR_MAP[h.color] || HL_COLOR_MAP.yellow;
        const checked = batchMode && sp.selectedHls.has(idx);
        return `
          <div class='td-storage-row ${checked ? 'checked' : ''}' style='padding:6px 9px;'>
            ${batchMode ? `<input type='checkbox' class='td-checkbox' data-action='fav-mgr-chk-hl' data-idx='${idx}' ${checked ? 'checked' : ''} />` : ''}
            <span style='flex:1;min-width:0;font-size:12px;border-radius:4px;padding:2px 6px;background:${bg};word-break:break-word;'>${escapeHtml(h.text)}</span>
            ${batchMode ? '' : `
              <div style='display:flex;gap:4px;flex-shrink:0;'>
                <button type='button' class='td-btn xs' data-action='fav-mgr-locate' data-text='${escapeHtml(h.text)}'>定位</button>
                <button type='button' class='td-btn xs' data-action='fav-copy-highlight' data-idx='${idx}'>复制</button>
                <button type='button' class='td-btn xs danger' data-action='fav-mgr-del-hl' data-idx='${idx}'>删除</button>
              </div>`}
          </div>`;
      }).join('');
      const annoRows = annoList.map((a) => {
        const checked = batchMode && sp.selectedAnnos.has(a.id);
        return `
          <div class='td-mgr-row ${checked ? 'is-active' : ''}' style='padding:7px 9px;gap:4px;'>
            <div style='display:flex;align-items:flex-start;gap:6px;'>
              ${batchMode ? `<input type='checkbox' class='td-checkbox' data-action='fav-mgr-chk-anno' data-anno-id='${escapeHtml(a.id)}' ${checked ? 'checked' : ''} style='margin-top:2px;' />` : ''}
              <div style='flex:1;min-width:0;display:flex;flex-direction:column;gap:3px;'>
                <div style='font-size:11.5px;color:var(--td-text-muted);border-left:2px dashed var(--td-accent);padding-left:7px;word-break:break-word;'>“${escapeHtml(a.text)}”</div>
                <div style='font-size:12.5px;color:var(--td-text);word-break:break-word;'>${escapeHtml(a.comment || '（无批注文字）')}</div>
              </div>
            </div>
            ${batchMode ? '' : `
              <div style='display:flex;gap:4px;justify-content:flex-end;'>
                <button type='button' class='td-btn xs' data-action='fav-mgr-locate' data-text='${escapeHtml(a.text)}'>定位</button>
                <button type='button' class='td-btn xs' data-action='fav-anno-open' data-anno-id='${escapeHtml(a.id)}' data-from-mgr='1'>编辑</button>
                <button type='button' class='td-btn xs danger' data-action='fav-mgr-del-anno' data-anno-id='${escapeHtml(a.id)}'>删除</button>
              </div>`}
          </div>`;
      }).join('');
      selectLayerEl.innerHTML = `
        <div class='td-modal td-modal-tall'>
          <div class='td-modal-head'>
            <div class='td-modal-title'>高亮与批注管理 (${totalCnt})</div>
            <div class='td-modal-head-actions'>
              ${totalCnt > 0 ? `<button type='button' class='td-btn sm ${batchMode ? 'warn' : ''}' data-action='fav-mgr-toggle-batch'>${batchMode ? '退出' : '批量'}</button>` : ''}
              <button type='button' class='td-icon-btn' data-action='close-select-popup'>${ICONS.close}</button>
            </div>
          </div>
          <div class='td-modal-body td-scroll' style='gap:10px;'>
            ${batchBarHtml}
            <div class='td-field'>
              <label class='td-label'>划线批注 (${annoList.length})</label>
              <div class='td-storage-sublist'>${annoRows || "<div class='td-group-empty' style='padding:8px;'>暂无批注</div>"}</div>
            </div>
            <div class='td-field'>
              <label class='td-label'>文本高亮 (${hlList.length})</label>
              <div class='td-storage-sublist'>${hlRows || "<div class='td-group-empty' style='padding:8px;'>暂无高亮</div>"}</div>
            </div>
          </div>
          <div class='td-modal-foot'>
            <button type='button' class='td-btn primary' data-action='close-select-popup'>完成</button>
          </div>
        </div>`;
      uiCtx.syncOverlayBounds();
      return true;
    }

    if (sp.type === 'favBodyRuleEdit') {
      selectLayerEl.innerHTML = `
        <div class='td-modal td-modal-sm'>
          <div class='td-modal-head'>
            <div class='td-modal-title'>${sp.ruleId ? '编辑提取规则' : '新增提取规则'}</div>
            <button type='button' class='td-icon-btn' data-action='fav-bre-close'>${ICONS.close}</button>
          </div>
          <div class='td-modal-body' style='gap:8px;'>
            <div class='td-field'>
              <label class='td-label'>规则名称（如预设名，可选）</label>
              <input class='td-input' id='td-fav-bre-name' type='text' value='${escapeHtml(sp.name || '')}' placeholder='留空将自动按标签生成名称' />
            </div>
            <div class='td-field'>
              <label class='td-label'>起始标签</label>
              <input class='td-input' id='td-fav-bre-start' type='text' value='${escapeHtml(sp.startTag || '')}' placeholder='例如：<content>、[正文] 或 正文' />
            </div>
            <div class='td-field'>
              <label class='td-label'>结束标签（可留空自动闭合）</label>
              <input class='td-input' id='td-fav-bre-end' type='text' value='${escapeHtml(sp.endTag || '')}' placeholder='留空时自动匹配对应闭合标签' />
            </div>
          </div>
          <div class='td-modal-foot'>
            ${sp.ruleId ? `<button type='button' class='td-btn danger' style='margin-right:auto;' data-action='fav-bre-del'>删除规则</button>` : ''}
            <button type='button' class='td-btn' data-action='fav-bre-close'>取消</button>
            <button type='button' class='td-btn primary' data-action='fav-bre-save'>${ICONS.save} 保存规则</button>
          </div>
        </div>`;
      uiCtx.syncOverlayBounds();
      return true;
    }

    if (sp.type === 'favBodyRuleManager') {
      const cfg = getFavBodyExtractConfig();
      const rules = cfg.rules;
      const batchMode = !!sp.batchMode;
      if (!(sp.selectedIds instanceof Set)) sp.selectedIds = new Set();
      const selSize = sp.selectedIds.size;

      const batchBarHtml = batchMode ? `
        <div class='td-char-batch-bar'>
          <div style='display:flex;align-items:center;gap:5px;flex-wrap:wrap;'>
            <span class='td-mode-tag multi'>已选 ${selSize}</span>
            <button type='button' class='td-chip sm' data-action='fav-brm-batch-all'>全选 (${rules.length})</button>
            <button type='button' class='td-chip sm' data-action='fav-brm-batch-none'>清空</button>
            <button type='button' class='td-btn xs danger' data-action='fav-brm-batch-del' style='margin-left:auto;' ${selSize === 0 ? 'disabled' : ''}>${ICONS.trash} 批量删除</button>
          </div>
        </div>` : '';

      const rowsHtml = rules.length === 0
        ? "<div class='td-group-empty'>暂无正文提取规则，点击上方「新增规则」添加</div>"
        : rules.map((r, idx) => {
            const isActive = cfg.activeId === r.id;
            const checked = batchMode && sp.selectedIds.has(r.id);
            return `
              <div class='td-mgr-row ${isActive || checked ? 'is-active' : ''}' style='padding:7px 9px;gap:5px;'>
                <div class='td-mgr-row-head is-wrap-head' style='gap:6px;'>
                  <div class='td-mgr-row-left' style='align-items:center;gap:5px;flex-wrap:wrap;'>
                    ${batchMode ? `<input type='checkbox' class='td-checkbox' data-action='fav-brm-batch-check' data-rule-id='${escapeHtml(r.id)}' ${checked ? 'checked' : ''} />` : ''}
                    <span class='td-idx-badge'>#${idx + 1}</span>
                    <span class='td-mgr-row-title is-wrap'>${escapeHtml(r.name)}</span>
                    ${isActive ? "<span class='td-mode-tag ok'>当前使用</span>" : ''}
                  </div>
                </div>
                <div style='font-size:11.5px;color:var(--td-text-muted);word-break:break-all;'>起始：${escapeHtml(r.startTag || '（空）')} · 结束：${escapeHtml(r.endTag || '（自动闭合）')}</div>
                ${batchMode ? '' : `
                  <div class='td-mgr-row-actions'>
                    <button type='button' class='td-btn xs ${isActive ? 'warn' : 'primary'}' data-action='fav-brm-set-active' data-rule-id='${isActive ? 'auto' : escapeHtml(r.id)}'>${isActive ? '切回自动' : '使用'}</button>
                    ${idx > 0 ? `<button type='button' class='td-btn xs icon-only' data-action='fav-brm-move' data-rule-id='${escapeHtml(r.id)}' data-dir='-1' title='上移（自动匹配优先级更高）'>↑</button>` : ''}
                    ${idx < rules.length - 1 ? `<button type='button' class='td-btn xs icon-only' data-action='fav-brm-move' data-rule-id='${escapeHtml(r.id)}' data-dir='1' title='下移（自动匹配优先级更低）'>↓</button>` : ''}
                    <button type='button' class='td-btn xs' data-action='fav-brm-edit' data-rule-id='${escapeHtml(r.id)}'>编辑</button>
                    <button type='button' class='td-btn xs danger' data-action='fav-brm-del' data-rule-id='${escapeHtml(r.id)}'>删除</button>
                  </div>`}
              </div>`;
          }).join('');

      selectLayerEl.innerHTML = `
        <div class='td-modal td-modal-tall'>
          <div class='td-modal-head'>
            <div class='td-modal-title'>${ICONS.sliders} 正文提取规则管理 (${rules.length})</div>
            <div class='td-modal-head-actions'>
              ${rules.length > 0 ? `<button type='button' class='td-btn sm ${batchMode ? 'warn' : ''}' data-action='fav-brm-toggle-batch'>${batchMode ? '退出' : '批量'}</button>` : ''}
              <button type='button' class='td-icon-btn' data-action='close-select-popup'>${ICONS.close}</button>
            </div>
          </div>
          <div class='td-modal-body td-picker-body' style='gap:8px;'>
            <div style='display:flex;align-items:center;gap:6px;flex-wrap:wrap;flex-shrink:0;'>
              <button type='button' class='td-chip sm ${cfg.activeId === 'auto' ? 'active' : ''}' data-action='fav-brm-set-active' data-rule-id='auto' title='按顺序尝试全部规则，命中首个即停'>自动匹配</button>
              <span style='font-size:11.5px;color:var(--td-text-muted);flex:1;min-width:120px;'>自动模式下按 #1 → #${Math.max(1, rules.length)} 顺序匹配</span>
              <button type='button' class='td-btn sm primary' data-action='fav-brm-add'>${ICONS.plus} 新增规则</button>
            </div>
            ${batchBarHtml}
            <div class='td-picker-list td-scroll'>${rowsHtml}</div>
          </div>
          <div class='td-modal-foot'>
            <button type='button' class='td-btn primary' data-action='close-select-popup'>完成</button>
          </div>
        </div>`;
      uiCtx.syncOverlayBounds();
      return true;
    }

    if (sp.type === 'favExport') {
      const m = state.modal?.type === 'favorites' ? state.modal : null;
      const scope = sp.scope || 'visible';
      const curCount = m ? (m._lastVisibleIds?.length || 0) : 0;
      selectLayerEl.innerHTML = `
        <div class='td-modal td-modal-sm'>
          <div class='td-modal-head'><div class='td-modal-title'>${ICONS.download} 导出故事档案</div><button type='button' class='td-icon-btn' data-action='close-select-popup'>${ICONS.close}</button></div>
          <div class='td-modal-body' style='gap:10px;'>
            <div class='td-field'>
              <label class='td-label'>导出范围</label>
              <div class='td-seg-grid'>
                <button type='button' class='td-seg-card ${scope === 'visible' ? 'active' : ''}' data-action='fav-exp-scope' data-scope='visible'><div class='td-seg-title'>当前筛选 (${curCount})</div><div class='td-seg-desc'>仅导出当前文件夹/搜索结果</div></button>
                <button type='button' class='td-seg-card ${scope === 'all' ? 'active' : ''}' data-action='fav-exp-scope' data-scope='all'><div class='td-seg-title'>全部收藏 (${favStore.items.length})</div><div class='td-seg-desc'>导出全部角色与文件夹收藏</div></button>
              </div>
            </div>
            <div class='td-field'>
              <label class='td-label'>选择导出格式</label>
              <div style='display:grid;grid-template-columns:1fr 1fr 1fr;gap:6px;'>
                <button type='button' class='td-btn sm primary' data-action='fav-exp-do' data-fmt='md'>Markdown</button>
                <button type='button' class='td-btn sm' data-action='fav-exp-do' data-fmt='html'>HTML 网页</button>
                <button type='button' class='td-btn sm' data-action='fav-exp-do' data-fmt='txt'>纯文本 TXT</button>
              </div>
            </div>
          </div>
        </div>`;
      uiCtx.syncOverlayBounds();
      return true;
    }

    if (sp.type === 'favPickPreview') {
      const msg = sp.msg;
      if (!msg) return false;
      const mode = sp.mode === 'raw' ? 'raw' : 'render';
      const meta = getCurrentChatMeta();
      const tempFav = {
        kind: 'message', content: msg.message || '', role: msg.role || 'assistant',
        speaker: msg.name || '', charName: meta.charName || '', charId: meta.charId || '', chatId: meta.chatId || '', floorId: msg.message_id,
      };
      const isSelected = !!(state.previewCtx?.type === 'favPickMessages' && state.previewCtx.selectedIds?.has(msg.message_id));
      const bodyHtml = mode === 'render'
        ? `<iframe class='td-regex-render-frame' sandbox='allow-scripts allow-forms allow-modals' referrerpolicy='no-referrer' srcdoc="${escapeHtml(buildPreviewSrcdoc(msg.message || '', tempFav))}" style='min-height:220px;'></iframe>`
        : `<textarea class='td-textarea td-scroll' readonly style='flex:1;min-height:220px;font-size:12.5px;'>${escapeHtml(msg.message || '')}</textarea>`;
      selectLayerEl.innerHTML = `
        <div class='td-modal td-modal-tall'>
          <div class='td-modal-head'><div class='td-modal-title'>楼层预览 · #${msg.message_id} ${escapeHtml(msg.name || (msg.role === 'user' ? '用户' : 'AI'))}</div><button type='button' class='td-icon-btn' data-action='close-select-popup'>${ICONS.close}</button></div>
          <div class='td-modal-body' style='gap:7px;'>
            <div class='td-pv-seg' style='align-self:flex-start;'>
              <button type='button' class='td-pv-seg-btn ${mode === 'render' ? 'active' : ''}' data-action='fav-pick-preview-mode' data-mode='render'>渲染预览</button>
              <button type='button' class='td-pv-seg-btn ${mode === 'raw' ? 'active' : ''}' data-action='fav-pick-preview-mode' data-mode='raw'>原文</button>
            </div>
            <div style='flex:1;min-height:200px;display:flex;flex-direction:column;'>${bodyHtml}</div>
          </div>
          <div class='td-modal-foot'>
            <button type='button' class='td-btn ${isSelected ? 'warn' : ''}' style='margin-right:auto;' data-action='fav-pick-preview-toggle' data-floor='${msg.message_id}'>${isSelected ? '取消勾选此楼层' : '勾选此楼层'}</button>
            <button type='button' class='td-btn primary' data-action='close-select-popup'>关闭</button>
          </div>
        </div>`;
      uiCtx.syncOverlayBounds();
      return true;
    }

    if (sp.type === 'favTagManager') {
      const tags = getAllFavTagsSummary(favStore.items, true);
      if (!(sp.selected instanceof Set)) sp.selected = new Set();
      selectLayerEl.innerHTML = renderTagManagerPopupHtml({
        title: '收藏夹标签管理',
        tags,
        unitLabel: '条',
        filterAction: 'fav-tm-filter',
        renameAction: 'fav-tm-rename',
        delAction: 'fav-tm-del',
        addInputId: 'td-fav-tag-new-input',
        addAction: 'fav-tm-add',
        batchMode: !!sp.batchMode,
        selectedSet: sp.selected,
        batchToggleAction: 'fav-tm-toggle-batch',
        batchCheckAction: 'fav-tm-batch-check',
        batchAllAction: 'fav-tm-batch-all',
        batchNoneAction: 'fav-tm-batch-none',
        batchDelAction: 'fav-tm-batch-del',
        emptyHint: '当前没有任何收藏标签，可在上方新增',
      });
      uiCtx.syncOverlayBounds();
      return true;
    }

    if (sp.type === 'favFolderManager') {
      if (!(sp.selected instanceof Set)) sp.selected = new Set();
      const items = favStore.folders.map((f) => ({
        value: f.id,
        label: f.name,
        count: favStore.items.filter((x) => x && x.folderId === f.id).length,
      }));
      selectLayerEl.innerHTML = renderTagManagerPopupHtml({
        title: '收藏夹文件夹管理',
        tags: items,
        unitLabel: '条',
        itemAttr: 'data-id',
        badgePrefix: '📁 ',
        addPlaceholder: '新文件夹名称（回车创建）...',
        filterAction: 'fav-fm-filter',
        renameAction: 'fav-fm-rename',
        delAction: 'fav-fm-del',
        addInputId: 'td-fav-folder-new-input',
        addAction: 'fav-fm-add',
        batchMode: !!sp.batchMode,
        selectedSet: sp.selected,
        batchToggleAction: 'fav-fm-toggle-batch',
        batchCheckAction: 'fav-fm-batch-check',
        batchAllAction: 'fav-fm-batch-all',
        batchNoneAction: 'fav-fm-batch-none',
        batchDelAction: 'fav-fm-batch-del',
        emptyHint: '当前没有任何文件夹，可在上方新建',
      });
      uiCtx.syncOverlayBounds();
      return true;
    }

    if (sp.type === 'favQuickEdit') {
      const fav = favStore.items.find((x) => x.id === sp.favId);
      if (!fav) return false;
      const folders = favStore.folders;
      if (!Array.isArray(sp.tags)) sp.tags = Array.isArray(fav.tags) ? fav.tags.slice() : [];
      const allTagNames = getAllFavTagsSummary(favStore.items, true).map((x) => x.tag);
      selectLayerEl.innerHTML = `
        <div class='td-modal td-modal-sm'>
          <div class='td-modal-head'>
            <div class='td-modal-title'>${ICONS.edit} 编辑收藏信息</div>
            <button type='button' class='td-icon-btn' data-action='close-select-popup'>${ICONS.close}</button>
          </div>
          <div class='td-modal-body' style='gap:8px;'>
            <div class='td-field'>
              <label class='td-label'>标题（可选）</label>
              <input class='td-input' id='td-fav-qe-title' type='text' value='${escapeHtml(fav.title || '')}' placeholder='输入收藏标题...' />
            </div>
            <div class='td-field'>
              <label class='td-label'>所属文件夹</label>
              <select class='td-select' id='td-fav-qe-folder' style='flex:none;width:100%;height:36px;'>
                <option value='' ${!fav.folderId ? 'selected' : ''}>未归类</option>
                ${folders.map((f) => `<option value='${escapeHtml(f.id)}' ${fav.folderId === f.id ? 'selected' : ''}>${escapeHtml(f.name)}</option>`).join('')}
              </select>
            </div>
            <div class='td-field'>
              <label class='td-label'>标签（可多选）</label>
              ${renderTagCheckboxesHtml({
                allTags: allTagNames,
                selectedTags: sp.tags,
                action: 'fav-qe-toggle-tag',
                addInputId: 'td-fav-qe-tag-add',
                addAction: 'fav-qe-add-tag',
              })}
            </div>
            <div class='td-field'>
              <label class='td-label'>收藏备注 / 批注</label>
              <textarea class='td-textarea td-scroll' id='td-fav-qe-note' style='min-height:70px;height:82px;font-family:inherit;font-size:13px;'>${escapeHtml(fav.note || '')}</textarea>
            </div>
          </div>
          <div class='td-modal-foot'>
            <button type='button' class='td-btn' data-action='close-select-popup'>取消</button>
            <button type='button' class='td-btn primary' data-action='fav-qe-save'>${ICONS.save} 保存信息</button>
          </div>
        </div>`;
      uiCtx.syncOverlayBounds();
      return true;
    }

    if (sp.type !== 'favMoveFolder') return false;
    const fav = favStore.items.find((x) => x.id === sp.favId);
    if (!fav) return false;
    const folders = favStore.folders;
    const curFid = fav.folderId || '';
    const optsHtml = [
      `<button type='button' class='td-select-option ${!curFid ? 'active' : ''}' data-action='fav-move-pick' data-folder-id=''><span class='td-select-option-left'><span class='td-select-option-name'>未归类</span></span>${!curFid ? "<span class='td-mode-tag multi'>当前</span>" : ''}</button>`,
      ...folders.map((f) => `<button type='button' class='td-select-option ${curFid === f.id ? 'active' : ''}' data-action='fav-move-pick' data-folder-id='${escapeHtml(f.id)}'><span class='td-select-option-left'><span class='td-select-option-name'>📁 ${escapeHtml(f.name)}</span></span>${curFid === f.id ? "<span class='td-mode-tag multi'>当前</span>" : ''}</button>`),
    ].join('');
    selectLayerEl.innerHTML = `
      <div class='td-modal td-modal-sm'>
        <div class='td-modal-head'><div class='td-modal-title'>移动收藏到文件夹</div><button type='button' class='td-icon-btn' data-action='close-select-popup'>${ICONS.close}</button></div>
        <div class='td-modal-body'><div class='td-select-list td-scroll' style='max-height:340px;overflow-y:auto;'>${optsHtml}</div></div>
      </div>`;
    uiCtx.syncOverlayBounds();
    return true;
  },

  renderModal(m, modalLayerEl) {
    if (m.type === 'favorites') { renderFavoritesModal(m, modalLayerEl); return true; }
    return false;
  },

  renderPreview(previewLayerEl) {
    const pc = state.previewCtx;
    if (!pc) return false;

    if (pc.type === 'favDetail') {
      const fav = favStore.items.find((x) => x.id === pc.favId);
      if (!fav) { state.previewCtx = null; return false; }
      const rawMode = pc.viewMode || (fav.kind === 'message' ? 'render' : 'raw');
      const viewMode = (rawMode === 'raw' || rawMode === 'body') ? rawMode : 'render';
      const hasExtra = hasExtraBlocks(fav.content);
      const meta = getCurrentChatMeta();
      const canJump = !!(meta.chatId && fav.chatId === meta.chatId && typeof fav.floorId === 'number');
      const folders = favStore.folders;
      const fName = fav.folderId ? (folders.find((f) => f.id === fav.folderId)?.name || '') : '';
      if (pc._draftFavId !== fav.id) {
        pc._draftFavId = fav.id;
        pc.draftTags = Array.isArray(fav.tags) ? fav.tags.slice() : [];
      }
      const allFavTagNames = getAllFavTagsSummary(favStore.items, true).map((x) => x.tag);
      const navIds = Array.isArray(pc.navIds) ? pc.navIds : [fav.id];
      const navIdx = navIds.indexOf(fav.id);
      const hasPrev = navIdx > 0;
      const hasNext = navIdx >= 0 && navIdx < navIds.length - 1;
      const isFs = !!pc.isFullscreen;
      const fsMode = pc.fsMode === 'edit' ? 'edit' : 'read';
      const isReader = isFs && fsMode === 'read';
      const fontSize = getPreviewFontSize();
      const tagCfg = getFavBodyExtractConfig();
      const activeRule = tagCfg.activeId !== 'auto'
        ? (tagCfg.rules.find((r) => r.id === tagCfg.activeId) || null)
        : null;

      let bodySrcdoc = '';
      let bodyExtractHint = '';
      if (viewMode === 'render') {
        bodySrcdoc = buildPreviewSrcdoc(fav.content, fav, { isReader });
      } else if (viewMode === 'body') {
        const mergedSegs = parseMergedFavSegments(fav);
        if (mergedSegs && mergedSegs.length >= 2) {
          let hitSegs = 0;
          const hitRuleNames = new Set();
          const extractedSegs = mergedSegs.map((seg) => {
            const res = extractBodyWithRules(seg.content || '', tagCfg);
            if (res.matched) {
              hitSegs++;
              if (res.ruleName) hitRuleNames.add(res.ruleName);
            }
            return { floorId: seg.floorId, speaker: seg.speaker, text: res.text };
          });
          bodySrcdoc = buildPlainTextPreviewSrcdoc('', fav, { isReader, isRaw: false, segments: extractedSegs });
          if (tagCfg.rules.length === 0) {
            bodyExtractHint = '未设置提取规则，当前自动过滤附加块';
          } else if (hitSegs > 0) {
            const nameText = hitRuleNames.size > 0 ? `（${Array.from(hitRuleNames).join('、')}）` : '';
            bodyExtractHint = `${tagCfg.activeId === 'auto' ? '自动匹配' : '按规则'}命中 ${hitSegs}/${mergedSegs.length} 段${nameText}`;
          } else {
            bodyExtractHint = '未匹配到已保存规则，已自动过滤附加块';
          }
        } else {
          const res = extractBodyWithRules(fav.content || '', tagCfg);
          bodySrcdoc = buildPlainTextPreviewSrcdoc(res.text, fav, { isReader, isRaw: false });
          bodyExtractHint = res.mode === 'tag'
            ? `${tagCfg.activeId === 'auto' ? '自动命中' : '已按'}「${res.ruleName}」，提取 ${res.count} 段`
            : (res.mode === 'fallback' ? '未匹配到已保存规则，已自动过滤附加块' : '未设置提取规则，当前自动过滤附加块');
        }
      } else {
        bodySrcdoc = buildPlainTextPreviewSrcdoc(fav.content || '', fav, { isReader, isRaw: true });
      }

      const bodyViewHtml = `<iframe class='td-regex-render-frame' sandbox='allow-scripts allow-forms allow-modals' referrerpolicy='no-referrer' srcdoc="${escapeHtml(bodySrcdoc)}" style='min-height:220px;'></iframe>`;
      const hlBarHtml = `<div data-role='fav-hl-panel' style='display:flex;flex-direction:column;gap:5px;flex-shrink:0;'>${renderFavHlPanelInnerHtml(fav, pc)}</div>`;
      const fsSelInner = renderFavFsSelBarInnerHtml(fav, pc);
      const nextFsMode = viewMode === 'render' ? 'body' : (viewMode === 'body' ? 'raw' : 'render');
      const curFsModeLabel = viewMode === 'render' ? '渲染' : (viewMode === 'body' ? '正文' : '原文');
      const nextFsModeLabel = nextFsMode === 'render' ? '渲染' : (nextFsMode === 'body' ? '正文' : '原文');
      const bodyTagBarHtml = viewMode === 'body' ? `
        <div style='display:flex;flex-direction:column;gap:5px;padding:6px 8px;border-radius:9px;background:var(--td-surface);border:1px solid var(--td-border);flex-shrink:0;'>
          <div style='display:flex;align-items:center;gap:5px;'>
            <input class='td-input' id='td-fav-body-quick-start' type='text' placeholder='起始标签（如 <content>）' style='flex:1;min-width:0;height:28px;font-size:12px;border-radius:7px;' />
            <input class='td-input' id='td-fav-body-quick-end' type='text' placeholder='结束标签（可留空）' style='flex:1;min-width:0;height:28px;font-size:12px;border-radius:7px;' />
            <button type='button' class='td-btn xs primary' data-action='fav-body-rule-quick-add' style='flex-shrink:0;'>${ICONS.plus} 新增规则</button>
          </div>
          <div class='td-fav-hl-bar' style='flex-wrap:wrap;gap:6px;'>
            <span class='td-mode-tag ${tagCfg.activeId === 'auto' ? 'multi' : 'ok'}'>${tagCfg.activeId === 'auto' ? '自动匹配' : escapeHtml(activeRule?.name || '规则')}</span>
            <span style='font-size:11.5px;color:var(--td-text-muted);flex:1;min-width:110px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;' title='${escapeHtml(bodyExtractHint)}'>${escapeHtml(bodyExtractHint)}</span>
            <button type='button' class='td-btn xs' data-action='fav-open-body-rule-mgr' title='管理、新增、排序或批量删除正文提取规则'>${ICONS.list} 管理规则 (${tagCfg.rules.length})</button>
          </div>
        </div>` : '';

      previewLayerEl.classList.add('is-open');
      previewLayerEl.innerHTML = isFs
        ? `
          <div class='td-modal td-modal-tall td-preview-fullscreen'>
            <div class='td-modal-body'>${bodyViewHtml}</div>
            <div class='td-fav-fs-sel-bar ${fsSelInner ? 'is-open' : ''}' data-role='fav-fs-sel-bar'>${fsSelInner}</div>
            <div class='td-fs-float-bar'>
              <button type='button' class='td-btn xs' data-action='fav-detail-step' data-dir='-1' ${hasPrev ? '' : 'disabled'} title='上一条'>‹</button>
              <button type='button' class='td-btn xs' data-action='fav-fs-open-list' title='打开收藏列表切换'>${navIdx >= 0 ? `${navIdx + 1}/${navIds.length}` : '1/1'} ▾</button>
              <button type='button' class='td-btn xs' data-action='fav-detail-step' data-dir='1' ${hasNext ? '' : 'disabled'} title='下一条'>›</button>
              <button type='button' class='td-btn xs' data-action='fav-font-step' data-step='-1' title='减小字号'>A-</button>
              <button type='button' class='td-btn xs' data-action='fav-font-step' data-step='1' title='增大字号'>A+</button>
              <button type='button' class='td-btn xs' data-action='fav-detail-mode' data-mode='${nextFsMode}' title='当前：${curFsModeLabel}，点击切换至${nextFsModeLabel}'>${curFsModeLabel}</button>
              <button type='button' class='td-btn xs ${fsMode === 'edit' ? 'warn' : ''}' data-action='fav-fs-mode-toggle' title='切换阅读/编辑模式'>${fsMode === 'edit' ? '阅读' : '编辑'}</button>
              <button type='button' class='td-btn xs primary' data-action='fav-detail-fullscreen'>${ICONS.minimize} 退出</button>
            </div>
          </div>`
        : `
          <div class='td-modal td-modal-tall'>
            <div class='td-modal-head'>
              <div class='td-modal-title'>${ICONS.bookmark} ${escapeHtml(fav.title || (fav.kind === 'message' ? '收藏全文' : '收藏词句'))}</div>
              <div class='td-modal-head-actions'>
                <button type='button' class='td-btn sm primary' data-action='fav-detail-fullscreen' title='进入全屏阅读模式'>${ICONS.fileText} 阅读</button>
                <button type='button' class='td-icon-btn' data-action='fav-detail-copy' title='复制原文'>${ICONS.copy}</button>
                <button type='button' class='td-icon-btn' data-action='close-preview'>${ICONS.close}</button>
              </div>
            </div>
            <div class='td-modal-body' style='gap:7px;'>
              <div class='td-preview-meta'>
                <span class='td-meta-tag'>${fav.kind === 'message' ? '全文' : '词句'}</span>
                ${fName ? `<span class='td-meta-tag'>📁 ${escapeHtml(fName)}</span>` : ''}
                ${fav.charName ? `<span class='td-meta-tag'>${escapeHtml(fav.charName)}</span>` : ''}
                ${typeof fav.floorId === 'number' ? `<span class='td-meta-tag'>#${fav.floorId}</span>` : ''}
                ${fav.mvuSnapshot ? `<span class='td-meta-tag'>含 MVU 快照</span>` : (fav.kind === 'message' ? `<span class='td-meta-tag'>无 MVU 快照</span>` : '')}
              </div>
              <div style='display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;flex-shrink:0;'>
                <div class='td-pv-seg'>
                  <button type='button' class='td-pv-seg-btn ${viewMode === 'render' ? 'active' : ''}' data-action='fav-detail-mode' data-mode='render'>渲染预览</button>
                  <button type='button' class='td-pv-seg-btn ${viewMode === 'body' ? 'active' : ''}' data-action='fav-detail-mode' data-mode='body'>正文</button>
                  <button type='button' class='td-pv-seg-btn ${viewMode === 'raw' ? 'active' : ''}' data-action='fav-detail-mode' data-mode='raw'>原文${hasExtra ? '(含附加块)' : ''}</button>
                </div>
                <div style='display:flex;align-items:center;gap:5px;'>
                  <div class='td-font-ctl'>
                    <button type='button' class='td-btn xs' data-action='fav-font-step' data-step='-1' title='减小字号'>A-</button>
                    <span class='td-font-val' data-role='fav-font-val'>${fontSize}px</span>
                    <button type='button' class='td-btn xs' data-action='fav-font-step' data-step='1' title='增大字号'>A+</button>
                  </div>
                  ${canJump ? `<button type='button' class='td-btn xs' data-action='fav-jump' data-floor='${fav.floorId}' data-id='${escapeHtml(fav.id)}'>定位 #${fav.floorId}</button>` : ''}
                </div>
              </div>
              ${bodyTagBarHtml}
              <div class='td-attr-warn-banner' data-role='fav-embed-err' style='display:none;padding:5px 8px;font-size:11.5px;'></div>
              <div style='flex:1;min-height:200px;display:flex;flex-direction:column;'>${bodyViewHtml}</div>
              ${hlBarHtml}
              <details class='td-attr-diff-box' ${pc.editMetaOpen ? 'open' : ''}>
                <summary class='td-attr-diff-head' data-action='fav-detail-toggle-meta'><span>编辑标题、文件夹、标签与备注</span></summary>
                <div style='padding:8px 10px;display:flex;flex-direction:column;gap:7px;border-top:1px solid var(--td-border);'>
                  <div class='td-form-grid'>
                    <div class='td-field'><label class='td-label'>标题（可选）</label><input class='td-input' id='td-fav-det-title' type='text' value='${escapeHtml(fav.title || '')}' style='height:32px;font-size:12.5px;' /></div>
                    <div class='td-field'><label class='td-label'>所属文件夹</label><select class='td-select' id='td-fav-det-folder' style='height:32px;font-size:12.5px;'><option value='' ${!fav.folderId ? 'selected' : ''}>未归类</option>${folders.map((f) => `<option value='${escapeHtml(f.id)}' ${fav.folderId === f.id ? 'selected' : ''}>${escapeHtml(f.name)}</option>`).join('')}</select></div>
                  </div>
                  <div class='td-field'><label class='td-label'>标签（可多选）</label>${renderTagCheckboxesHtml({
                    allTags: allFavTagNames,
                    selectedTags: pc.draftTags || [],
                    action: 'fav-det-toggle-tag',
                    addInputId: 'td-fav-det-tag-add',
                    addAction: 'fav-det-add-tag',
                  })}</div>
                  <div class='td-field'><label class='td-label'>收藏备注 / 批注</label><textarea class='td-textarea td-scroll' id='td-fav-det-note' style='min-height:54px;height:62px;font-size:12.5px;font-family:inherit;'>${escapeHtml(fav.note || '')}</textarea></div>
                  <div style='display:flex;justify-content:flex-end;'><button type='button' class='td-btn sm primary' data-action='fav-detail-save-meta'>${ICONS.save} 保存信息</button></div>
                </div>
              </details>
            </div>
            <div class='td-modal-foot' style='justify-content:space-between;'>
              <div class='td-jrn-nav-bar'>
                <button type='button' class='td-btn sm' data-action='fav-detail-step' data-dir='-1' ${hasPrev ? '' : 'disabled'}>‹ 上一条</button>
                <span class='td-src-badge'>${navIdx >= 0 ? `${navIdx + 1}/${navIds.length}` : '1/1'}</span>
                <button type='button' class='td-btn sm' data-action='fav-detail-step' data-dir='1' ${hasNext ? '' : 'disabled'}>下一条 ›</button>
              </div>
              <button type='button' class='td-btn primary' data-action='close-preview'>关闭</button>
            </div>
          </div>`;
      uiCtx.syncOverlayBounds();
      return true;
    }

    if (pc.type === 'favManualAdd') {
      const folders = favStore.folders;
      const defFid = getActiveFolderId(state.modal);
      if (!Array.isArray(pc.draftTags)) pc.draftTags = [];
      const allFavTagNames = getAllFavTagsSummary(favStore.items, true).map((x) => x.tag);
      previewLayerEl.classList.add('is-open');
      previewLayerEl.innerHTML = `
        <div class='td-modal td-modal-tall'>
          <div class='td-modal-head'><div class='td-modal-title'>${ICONS.plus} 手动添加收藏</div><button type='button' class='td-icon-btn' data-action='close-preview'>${ICONS.close}</button></div>
          <div class='td-modal-body' style='gap:8px;'>
            <div class='td-form-grid'>
              <div class='td-field'><label class='td-label'>标题（可选）</label><input class='td-input' id='td-fav-add-title' type='text' placeholder='例如：雨夜告白片段' /></div>
              <div class='td-field'><label class='td-label'>所属文件夹</label><select class='td-select' id='td-fav-add-folder' style='flex:none;width:100%;height:36px;'><option value=''>未归类</option>${folders.map((f) => `<option value='${escapeHtml(f.id)}' ${defFid === f.id ? 'selected' : ''}>${escapeHtml(f.name)}</option>`).join('')}</select></div>
            </div>
            <div class='td-field'><label class='td-label'>类型</label><select class='td-select' id='td-fav-add-kind' style='flex:none;width:100%;height:36px;'><option value='highlight'>收藏词句 / 金句片段</option><option value='message'>收藏全文（含状态栏/小剧场）</option></select></div>
            <div class='td-field'><label class='td-label'>标签（可多选）</label>${renderTagCheckboxesHtml({
              allTags: allFavTagNames,
              selectedTags: pc.draftTags,
              action: 'fav-add-toggle-tag',
              addInputId: 'td-fav-add-tag-add',
              addAction: 'fav-add-add-tag',
            })}</div>
            <div class='td-field' style='flex:1;display:flex;flex-direction:column;min-height:150px;'><label class='td-label'>收藏正文</label><textarea class='td-textarea td-scroll' id='td-fav-add-content' style='flex:1;min-height:150px;font-family:inherit;' placeholder='粘贴想收藏的词句或完整消息回复...'></textarea></div>
            <div class='td-field'><label class='td-label'>备注（可选）</label><input class='td-input' id='td-fav-add-note' type='text' placeholder='写下喜欢的原因...' /></div>
          </div>
          <div class='td-modal-foot'><button type='button' class='td-btn' data-action='close-preview'>取消</button><button type='button' class='td-btn primary' data-action='fav-manual-save'>${ICONS.save} 保存收藏</button></div>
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
        return `#${msg.message_id}`.includes(q) || (msg.name || '').toLowerCase().includes(q) || (msg.message || '').toLowerCase().includes(q);
      }).slice().reverse();

      const rowsHtml = visible.map((msg) => {
        const checked = selectedSet.has(msg.message_id);
        const bodyPreview = (extractCleanBody(msg.message) || msg.message || '').replace(/\s+/g, ' ').slice(0, 120);
        return `
          <div class='td-picker-row ${checked ? 'checked' : ''}' style='align-items:flex-start;padding:7px 10px;'>
            <div class='td-picker-left' style='align-items:flex-start;'>
              <input type='checkbox' class='td-checkbox' data-action='fav-pick-toggle' data-floor='${msg.message_id}' ${checked ? 'checked' : ''} style='margin-top:2px;' />
              <div style='min-width:0;flex:1;display:flex;flex-direction:column;gap:2px;'>
                <div style='display:flex;align-items:center;gap:5px;flex-wrap:wrap;'><span class='td-idx-badge'>#${msg.message_id}</span><span class='td-mode-tag ${msg.role === 'user' ? 'single' : 'multi'}'>${msg.role === 'user' ? '用户' : 'AI'}</span><span style='font-size:12.5px;font-weight:700;'>${escapeHtml(msg.name || '')}</span>${hasExtraBlocks(msg.message) ? "<span class='td-src-badge'>含附加块</span>" : ''}</div>
                <div style='font-size:11.5px;color:var(--td-text-muted);line-height:1.4;word-break:break-word;'>${escapeHtml(bodyPreview)}${(msg.message || '').length > 120 ? '…' : ''}</div>
              </div>
            </div>
            <button type='button' class='td-icon-btn' data-action='fav-pick-preview' data-floor='${msg.message_id}' title='预览楼层内容' style='flex-shrink:0;'>${ICONS.eye}</button>
          </div>`;
      }).join('');

      previewLayerEl.classList.add('is-open');
      previewLayerEl.innerHTML = `
        <div class='td-modal td-modal-tall'>
          <div class='td-modal-head'><div class='td-modal-title'>批量选取楼层回复收藏</div><button type='button' class='td-icon-btn' data-action='close-preview'>${ICONS.close}</button></div>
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
      state.modal = { type: 'favorites', scope: meta.chatId ? 'chat' : 'all', folderFilter: 'all', kindFilter: 'all', tagFilter: '', query: '', folderMgrOpen: false };
      uiCtx.renderModal();
      ensureFavoritesLoaded().then(() => { if (state.modal?.type === 'favorites') uiCtx.renderModal(); });
      return true;
    }

    if (state.selectPopup?.type === 'favTagManager') {
      const selectLayerEl = uiCtx.getSelectLayer();
      if (action === 'fav-tm-add') {
        const inp = selectLayerEl?.querySelector('#td-fav-tag-new-input');
        const names = parseTagsInput(inp?.value || '');
        if (names.length === 0) { notify('warning', '请输入标签名称'); inp?.focus(); return true; }
        if (!registerFavTags(names)) { notify('info', '标签已存在'); return true; }
        persistFavoritesToBackend();
        uiCtx.renderSelectPopup();
        uiCtx.renderModal();
        selectLayerEl?.querySelector('#td-fav-tag-new-input')?.focus();
        notify('success', `已新增标签「${names.join('、')}」`);
        return true;
      }
      if (action === 'fav-tm-filter') {
        if (state.modal?.type === 'favorites') {
          state.modal.tagFilter = actionEl.getAttribute('data-tag') || '';
        }
        state.selectPopup = null;
        uiCtx.renderSelectPopup();
        uiCtx.renderModal();
        return true;
      }
      if (action === 'fav-tm-rename') {
        const oldTag = actionEl.getAttribute('data-tag') || '';
        openPrompt({
          title: `重命名标签 · ${oldTag}`,
          placeholder: '输入新标签名',
          defaultValue: oldTag,
          confirmText: '应用',
          onConfirm: (raw) => {
            const next = String(raw || '').trim();
            if (!next || next === oldTag) return;
            favStore.tagList = Array.from(new Set(favStore.tagList.map((t) => (t === oldTag ? next : t))));
            favStore.items.forEach((it) => {
              if (!Array.isArray(it?.tags) || !it.tags.includes(oldTag)) return;
              it.tags = Array.from(new Set(it.tags.map((t) => (t === oldTag ? next : t))));
            });
            if (state.modal?.type === 'favorites' && state.modal.tagFilter === oldTag) {
              state.modal.tagFilter = next;
            }
            persistFavoritesToBackend();
            uiCtx.renderSelectPopup();
            uiCtx.renderModal();
            notify('success', `已将标签「${oldTag}」重命名为「${next}」`);
          },
        });
        return true;
      }
      if (action === 'fav-tm-toggle-batch') {
        const sp = state.selectPopup;
        sp.batchMode = !sp.batchMode;
        if (!sp.batchMode) sp.selected = new Set();
        uiCtx.renderSelectPopup();
        return true;
      }
      if (action === 'fav-tm-batch-check') {
        const sp = state.selectPopup;
        const t = actionEl.getAttribute('data-tag') || '';
        if (!(sp.selected instanceof Set)) sp.selected = new Set();
        if (sp.selected.has(t)) sp.selected.delete(t);
        else sp.selected.add(t);
        uiCtx.renderSelectPopup();
        return true;
      }
      if (action === 'fav-tm-batch-all') {
        const sp = state.selectPopup;
        sp.selected = new Set(getAllFavTagsSummary(favStore.items, true).map((x) => x.tag));
        uiCtx.renderSelectPopup();
        return true;
      }
      if (action === 'fav-tm-batch-none') {
        state.selectPopup.selected = new Set();
        uiCtx.renderSelectPopup();
        return true;
      }
      if (action === 'fav-tm-batch-del') {
        const sp = state.selectPopup;
        const arr = Array.from(sp.selected instanceof Set ? sp.selected : []);
        if (arr.length === 0) return true;
        confirmBySetting('deleteData', {
          title: `批量删除标签 (${arr.length} 个)`,
          message: `确定要删除选中的 ${arr.length} 个标签并从所有收藏中移除吗？`,
          confirmText: '确认删除',
          confirmClass: 'danger',
          onConfirm: () => {
            const delSet = new Set(arr);
            favStore.tagList = favStore.tagList.filter((t) => !delSet.has(t));
            favStore.items.forEach((it) => {
              if (Array.isArray(it?.tags)) it.tags = it.tags.filter((t) => !delSet.has(t));
            });
            if (state.modal?.type === 'favorites' && delSet.has(state.modal.tagFilter)) state.modal.tagFilter = '';
            sp.selected = new Set();
            sp.batchMode = false;
            persistFavoritesToBackend();
            uiCtx.renderSelectPopup();
            uiCtx.renderModal();
            notify('info', `已批量删除 ${arr.length} 个标签`);
          },
        });
        return true;
      }
      if (action === 'fav-tm-del') {
        const tag = actionEl.getAttribute('data-tag') || '';
        confirmBySetting('deleteData', {
          title: `删除标签 · ${tag}`,
          message: `确定要删除标签「${tag}」并从所有收藏中移除吗？`,
          confirmText: '确认删除',
          confirmClass: 'danger',
          onConfirm: () => {
            favStore.tagList = favStore.tagList.filter((t) => t !== tag);
            favStore.items.forEach((it) => {
              if (!Array.isArray(it?.tags) || !it.tags.includes(tag)) return;
              it.tags = it.tags.filter((t) => t !== tag);
            });
            if (state.modal?.type === 'favorites' && state.modal.tagFilter === tag) {
              state.modal.tagFilter = '';
            }
            persistFavoritesToBackend();
            uiCtx.renderSelectPopup();
            uiCtx.renderModal();
            notify('info', `已删除标签「${tag}」`);
          },
        });
        return true;
      }
    }

    if (state.selectPopup?.type === 'favFolderManager') {
      const sp = state.selectPopup;
      const selectLayerEl = uiCtx.getSelectLayer();
      if (action === 'fav-fm-add') {
        const inp = selectLayerEl?.querySelector('#td-fav-folder-new-input');
        const name = (inp?.value || '').trim();
        if (!name) { notify('warning', '请输入文件夹名称'); inp?.focus(); return true; }
        if (favStore.folders.some((f) => f.name === name)) { notify('info', `文件夹「${name}」已存在`); return true; }
        favStore.folders.push({ id: genId(), name, createdAt: Date.now() });
        persistFavoritesToBackend();
        uiCtx.renderSelectPopup();
        uiCtx.renderModal();
        selectLayerEl?.querySelector('#td-fav-folder-new-input')?.focus();
        notify('success', `已创建文件夹「${name}」`);
        return true;
      }
      if (action === 'fav-fm-filter') {
        if (state.modal?.type === 'favorites') state.modal.folderFilter = actionEl.getAttribute('data-id') || 'all';
        state.selectPopup = null;
        uiCtx.renderSelectPopup();
        uiCtx.renderModal();
        return true;
      }
      if (action === 'fav-fm-rename') {
        const fid = actionEl.getAttribute('data-id') || '';
        const folder = favStore.folders.find((f) => f.id === fid);
        if (!folder) return true;
        openPrompt({
          title: `重命名文件夹 · ${folder.name}`,
          placeholder: '请输入新文件夹名称',
          defaultValue: folder.name,
          confirmText: '保存',
          onConfirm: (rawName) => {
            const nextName = String(rawName || '').trim();
            if (!nextName || nextName === folder.name) return;
            folder.name = nextName;
            persistFavoritesToBackend();
            uiCtx.renderSelectPopup();
            uiCtx.renderModal();
            notify('success', `已重命名为「${nextName}」`);
          },
        });
        return true;
      }
      if (action === 'fav-fm-del') {
        const fid = actionEl.getAttribute('data-id') || '';
        const folder = favStore.folders.find((f) => f.id === fid);
        if (!folder) return true;
        const usedCnt = favStore.items.filter((x) => x && x.folderId === fid).length;
        confirmBySetting('deleteData', {
          title: '删除文件夹确认',
          message: usedCnt > 0 ? `确定要删除文件夹「${folder.name}」吗？其中的 ${usedCnt} 条收藏将移回「未归类」，内容不会丢失。` : `确定要删除文件夹「${folder.name}」吗？`,
          confirmText: '确认删除',
          confirmClass: 'danger',
          onConfirm: () => {
            favStore.folders = favStore.folders.filter((f) => f.id !== fid);
            if (usedCnt > 0) favStore.items.forEach((x) => { if (x && x.folderId === fid) x.folderId = ''; });
            if (state.modal?.type === 'favorites' && state.modal.folderFilter === fid) state.modal.folderFilter = 'all';
            persistFavoritesToBackend();
            uiCtx.renderSelectPopup();
            uiCtx.renderModal();
            notify('info', `已删除文件夹「${folder.name}」`);
          },
        });
        return true;
      }
      if (action === 'fav-fm-toggle-batch') {
        sp.batchMode = !sp.batchMode;
        if (!sp.batchMode) sp.selected = new Set();
        uiCtx.renderSelectPopup();
        return true;
      }
      if (action === 'fav-fm-batch-check') {
        const fid = actionEl.getAttribute('data-id') || '';
        if (!(sp.selected instanceof Set)) sp.selected = new Set();
        if (sp.selected.has(fid)) sp.selected.delete(fid);
        else sp.selected.add(fid);
        uiCtx.renderSelectPopup();
        return true;
      }
      if (action === 'fav-fm-batch-all') {
        sp.selected = new Set(favStore.folders.map((f) => f.id));
        uiCtx.renderSelectPopup();
        return true;
      }
      if (action === 'fav-fm-batch-none') {
        sp.selected = new Set();
        uiCtx.renderSelectPopup();
        return true;
      }
      if (action === 'fav-fm-batch-del') {
        const ids = Array.from(sp.selected instanceof Set ? sp.selected : []);
        if (ids.length === 0) return true;
        confirmBySetting('deleteData', {
          title: `批量删除文件夹 (${ids.length} 个)`,
          message: `确定要删除选中的 ${ids.length} 个文件夹吗？其中的收藏将移回「未归类」，内容不会丢失。`,
          confirmText: '确认删除',
          confirmClass: 'danger',
          onConfirm: () => {
            const delSet = new Set(ids);
            favStore.folders = favStore.folders.filter((f) => !delSet.has(f.id));
            favStore.items.forEach((x) => { if (x && delSet.has(x.folderId)) x.folderId = ''; });
            if (state.modal?.type === 'favorites' && delSet.has(state.modal.folderFilter)) state.modal.folderFilter = 'all';
            sp.selected = new Set();
            sp.batchMode = false;
            persistFavoritesToBackend();
            uiCtx.renderSelectPopup();
            uiCtx.renderModal();
            notify('info', `已批量删除 ${ids.length} 个文件夹`);
          },
        });
        return true;
      }
    }

    if (state.selectPopup?.type === 'favExport') {
      if (action === 'fav-exp-scope') {
        state.selectPopup.scope = actionEl.getAttribute('data-scope') === 'all' ? 'all' : 'visible';
        uiCtx.renderSelectPopup();
        return true;
      }
      if (action === 'fav-exp-do') {
        const fmt = actionEl.getAttribute('data-fmt') || 'md';
        const scope = state.selectPopup.scope || 'visible';
        const m = state.modal?.type === 'favorites' ? state.modal : null;
        const meta = getCurrentChatMeta();
        const items = scope === 'all'
          ? favStore.items.slice().sort((a, b) => (!!b.pinned - !!a.pinned) || ((b.createdAt || 0) - (a.createdAt || 0)))
          : (m ? getFilteredFavorites(m, meta) : favStore.items);
        const fName = m && getActiveFolderId(m) ? (favStore.folders.find((f) => f.id === getActiveFolderId(m))?.name || '') : '';
        const titleLabel = scope === 'all' ? 'TavernDeck-故事档案' : (fName ? `故事档案-${fName}` : (meta.charName ? `故事档案-${meta.charName}` : '故事档案'));
        exportFavoritesArchive(items, fmt, titleLabel);
        state.selectPopup = null;
        uiCtx.renderSelectPopup();
        return true;
      }
    }

    if (state.selectPopup?.type === 'favPickPreview') {
      if (action === 'fav-pick-preview-mode') { state.selectPopup.mode = actionEl.getAttribute('data-mode') === 'raw' ? 'raw' : 'render'; uiCtx.renderSelectPopup(); return true; }
      if (action === 'fav-pick-preview-toggle' && state.previewCtx?.type === 'favPickMessages') {
        const fl = Number(actionEl.getAttribute('data-floor'));
        const set = state.previewCtx.selectedIds;
        if (set.has(fl)) set.delete(fl); else set.add(fl);
        uiCtx.renderSelectPopup();
        uiCtx.renderPreviewModal();
        return true;
      }
    }

    if (state.selectPopup?.type === 'favQuickEdit') {
      const sp = state.selectPopup;
      const selectLayerEl = uiCtx.getSelectLayer();
      if (action === 'fav-qe-toggle-tag') {
        const tag = actionEl.getAttribute('data-tag') || '';
        if (!tag) return true;
        sp.tags = Array.isArray(sp.tags) ? sp.tags : [];
        const idx = sp.tags.indexOf(tag);
        if (idx >= 0) sp.tags.splice(idx, 1);
        else sp.tags.push(tag);
        actionEl.closest('.td-tag-check-item')?.classList.toggle('checked', idx < 0);
        return true;
      }
      if (action === 'fav-qe-add-tag') {
        const inp = selectLayerEl?.querySelector('#td-fav-qe-tag-add');
        const names = parseTagsInput(inp?.value || '');
        if (names.length === 0) return true;
        registerFavTags(names);
        sp.tags = Array.from(new Set([...(sp.tags || []), ...names]));
        persistFavoritesToBackend();
        uiCtx.renderSelectPopup();
        return true;
      }
      if (action === 'fav-qe-save') {
        const fav = favStore.items.find((x) => x.id === sp.favId);
        if (fav && selectLayerEl) {
          const pending = parseTagsInput(selectLayerEl.querySelector('#td-fav-qe-tag-add')?.value || '');
          const finalTags = Array.from(new Set([...(sp.tags || []), ...pending]));
          registerFavTags(finalTags);
          fav.title = (selectLayerEl.querySelector('#td-fav-qe-title')?.value || '').trim();
          fav.folderId = selectLayerEl.querySelector('#td-fav-qe-folder')?.value || '';
          fav.tags = finalTags;
          fav.note = (selectLayerEl.querySelector('#td-fav-qe-note')?.value || '').trim();
          persistFavoritesToBackend();
          notify('success', '已保存收藏信息');
        }
        state.selectPopup = null;
        uiCtx.renderSelectPopup();
        if (state.modal?.type === 'favorites') uiCtx.renderModal();
        return true;
      }
    }

    if (state.selectPopup?.type === 'favNavList' && action === 'fav-nav-pick') {
      const targetId = actionEl.getAttribute('data-id') || '';
      if (targetId && state.previewCtx?.type === 'favDetail') {
        state.previewCtx.favId = targetId;
        state.previewCtx.selectedText = '';
      }
      state.selectPopup = null;
      uiCtx.renderSelectPopup();
      uiCtx.renderPreviewModal();
      return true;
    }

    if (state.selectPopup?.type === 'favBatchTags' && state.modal?.type === 'favorites') {
      const sp = state.selectPopup;
      const selectLayerEl = uiCtx.getSelectLayer();
      if (action === 'fav-bt-toggle-add' || action === 'fav-bt-toggle-rem') {
        const tag = actionEl.getAttribute('data-tag') || '';
        const key = action === 'fav-bt-toggle-add' ? 'addTags' : 'remTags';
        const list = Array.isArray(sp[key]) ? sp[key] : (sp[key] = []);
        const idx = list.indexOf(tag);
        if (idx >= 0) list.splice(idx, 1); else list.push(tag);
        actionEl.closest('.td-tag-check-item')?.classList.toggle('checked', idx < 0);
        return true;
      }
      if (action === 'fav-bt-add-new') {
        const inp = selectLayerEl?.querySelector('#td-fav-bt-add-input');
        const names = parseTagsInput(inp?.value || '');
        if (names.length === 0) return true;
        registerFavTags(names);
        sp.addTags = Array.from(new Set([...(sp.addTags || []), ...names]));
        persistFavoritesToBackend();
        uiCtx.renderSelectPopup();
        return true;
      }
      if (action === 'fav-batch-tags-confirm') {
        const pending = parseTagsInput(selectLayerEl?.querySelector('#td-fav-bt-add-input')?.value || '');
        const addTags = Array.from(new Set([...(sp.addTags || []), ...pending]));
        const remSet = new Set(Array.isArray(sp.remTags) ? sp.remTags : []);
        registerFavTags(addTags);
        const selSet = state.modal.selectedIds instanceof Set ? state.modal.selectedIds : new Set();
        let cnt = 0;
        favStore.items.forEach((it) => {
          if (!selSet.has(it.id)) return;
          const prev = Array.isArray(it.tags) ? it.tags : [];
          it.tags = Array.from(new Set([...prev.filter((t) => !remSet.has(t)), ...addTags]));
          cnt++;
        });
        persistFavoritesToBackend();
        state.selectPopup = null;
        uiCtx.renderSelectPopup();
        uiCtx.renderModal();
        notify('success', `已批量更新 ${cnt} 条收藏的标签`);
        return true;
      }
    }

    if (state.selectPopup?.type === 'favAnnoEdit') {
      const sp = state.selectPopup;
      const selectLayerEl = uiCtx.getSelectLayer();
      const fav = favStore.items.find((x) => x.id === sp.favId);
      const finishAnnoEdit = () => {
        if (sp.returnToAnnoMgr && fav) {
          state.selectPopup = { type: 'favAnnoManager', favId: fav.id };
        } else {
          state.selectPopup = null;
        }
        uiCtx.renderSelectPopup();
      };
      if (action === 'fav-anno-close') {
        finishAnnoEdit();
        return true;
      }
      if (action === 'fav-anno-set-color') {
        const c = actionEl.getAttribute('data-color') || 'blue';
        sp.color = HL_COLOR_MAP[c] ? c : 'blue';
        sp.quote = selectLayerEl?.querySelector('#td-fav-anno-quote')?.value ?? sp.quote;
        sp.comment = selectLayerEl?.querySelector('#td-fav-anno-comment')?.value ?? sp.comment;
        selectLayerEl?.querySelectorAll("[data-action='fav-anno-set-color']").forEach((btn) => {
          btn.classList.toggle('is-active', btn.getAttribute('data-color') === sp.color);
        });
        return true;
      }
      if (action === 'fav-anno-save' && fav) {
        const quote = String(selectLayerEl?.querySelector('#td-fav-anno-quote')?.value ?? sp.quote ?? '').trim();
        const comment = String(selectLayerEl?.querySelector('#td-fav-anno-comment')?.value ?? sp.comment ?? '').trim();
        if (!quote) { notify('warning', '引用词句不能为空'); return true; }
        const list = getNormalizedAnnotations(fav);
        if (sp.annoId) {
          const hit = list.find((a) => a.id === sp.annoId);
          if (hit) { hit.comment = comment; hit.color = sp.color || hit.color; }
        } else {
          list.unshift({ id: genId(), text: quote, comment, color: sp.color || 'blue', createdAt: Date.now() });
        }
        fav.annotations = list;
        persistFavoritesToBackend();
        if (state.previewCtx?.type === 'favDetail' && state.previewCtx.favId === fav.id) {
          state.previewCtx.selectedText = '';
          postToPreviewIframe({ type: 'setAnnotations', annotations: list });
          postToPreviewIframe({ type: 'clearSelection' });
          syncFavSelectionUi(fav, state.previewCtx);
        }
        finishAnnoEdit();
        notify('success', sp.annoId ? '已更新批注' : '已添加划线批注');
        return true;
      }
      if (action === 'fav-anno-edit-del' && fav && sp.annoId) {
        confirmBySetting('deleteData', {
          title: '删除批注确认',
          message: '确定要删除这条划线批注吗？',
          confirmText: '确认删除',
          onConfirm: () => {
            const list = getNormalizedAnnotations(fav).filter((a) => a.id !== sp.annoId);
            fav.annotations = list;
            persistFavoritesToBackend();
            if (state.previewCtx?.type === 'favDetail' && state.previewCtx.favId === fav.id) {
              postToPreviewIframe({ type: 'setAnnotations', annotations: list });
              syncFavSelectionUi(fav, state.previewCtx);
            }
            finishAnnoEdit();
            notify('info', '已删除批注');
          },
        });
        return true;
      }
    }

    if (state.selectPopup?.type === 'favAnnoManager') {
      const sp = state.selectPopup;
      const fav = favStore.items.find((x) => x.id === sp.favId);
      if (action === 'fav-mgr-locate') {
        const txt = actionEl.getAttribute('data-text') || '';
        state.selectPopup = null;
        uiCtx.renderSelectPopup();
        if (txt) postToPreviewIframe({ type: 'scrollToText', text: txt });
        return true;
      }
      if (action === 'fav-mgr-toggle-batch') {
        sp.batchMode = !sp.batchMode;
        sp.selectedHls = new Set();
        sp.selectedAnnos = new Set();
        uiCtx.renderSelectPopup();
        return true;
      }
      if (action === 'fav-mgr-chk-hl') {
        const idx = Number(actionEl.getAttribute('data-idx'));
        if (!(sp.selectedHls instanceof Set)) sp.selectedHls = new Set();
        if (sp.selectedHls.has(idx)) sp.selectedHls.delete(idx); else sp.selectedHls.add(idx);
        uiCtx.renderSelectPopup();
        return true;
      }
      if (action === 'fav-mgr-chk-anno') {
        const aid = actionEl.getAttribute('data-anno-id') || '';
        if (!(sp.selectedAnnos instanceof Set)) sp.selectedAnnos = new Set();
        if (sp.selectedAnnos.has(aid)) sp.selectedAnnos.delete(aid); else sp.selectedAnnos.add(aid);
        uiCtx.renderSelectPopup();
        return true;
      }
      if (fav && action === 'fav-mgr-batch-all') {
        sp.selectedHls = new Set(getNormalizedHighlights(fav).map((_, i) => i));
        sp.selectedAnnos = new Set(getNormalizedAnnotations(fav).map((a) => a.id));
        uiCtx.renderSelectPopup();
        return true;
      }
      if (action === 'fav-mgr-batch-none') {
        sp.selectedHls = new Set();
        sp.selectedAnnos = new Set();
        uiCtx.renderSelectPopup();
        return true;
      }
      if (fav && action === 'fav-mgr-batch-del') {
        const hlDel = sp.selectedHls instanceof Set ? sp.selectedHls : new Set();
        const anDel = sp.selectedAnnos instanceof Set ? sp.selectedAnnos : new Set();
        const cnt = hlDel.size + anDel.size;
        if (cnt === 0) return true;
        confirmBySetting('deleteData', {
          title: `批量删除高亮与批注 (${cnt} 项)`,
          message: `确定要删除选中的 ${cnt} 项高亮/批注吗？`,
          confirmText: '确认删除',
          confirmClass: 'danger',
          onConfirm: () => {
            if (hlDel.size > 0) {
              fav.highlights = getNormalizedHighlights(fav).filter((_, i) => !hlDel.has(i));
              postToPreviewIframe({ type: 'setHighlights', highlights: fav.highlights });
            }
            if (anDel.size > 0) {
              fav.annotations = getNormalizedAnnotations(fav).filter((a) => !anDel.has(a.id));
              postToPreviewIframe({ type: 'setAnnotations', annotations: fav.annotations });
            }
            persistFavoritesToBackend();
            sp.selectedHls = new Set();
            sp.selectedAnnos = new Set();
            sp.batchMode = false;
            if (state.previewCtx?.type === 'favDetail') syncFavSelectionUi(fav, state.previewCtx);
            uiCtx.renderSelectPopup();
            notify('info', `已批量删除 ${cnt} 项高亮与批注`);
          },
        });
        return true;
      }
      if (fav && action === 'fav-mgr-del-hl') {
        const idx = Number(actionEl.getAttribute('data-idx'));
        const list = getNormalizedHighlights(fav);
        if (idx >= 0 && idx < list.length) {
          confirmBySetting('deleteData', {
            title: '删除高亮确认',
            message: '确定要移除这条文本高亮吗？',
            confirmText: '确认删除',
            onConfirm: () => {
              const cur = getNormalizedHighlights(fav);
              if (idx >= 0 && idx < cur.length) {
                cur.splice(idx, 1);
                fav.highlights = cur;
                persistFavoritesToBackend();
                postToPreviewIframe({ type: 'setHighlights', highlights: cur });
                if (state.previewCtx?.type === 'favDetail') syncFavSelectionUi(fav, state.previewCtx);
                uiCtx.renderSelectPopup();
                notify('info', '已移除高亮');
              }
            },
          });
        }
        return true;
      }
      if (fav && action === 'fav-mgr-del-anno') {
        const aid = actionEl.getAttribute('data-anno-id');
        confirmBySetting('deleteData', {
          title: '删除批注确认',
          message: '确定要移除这条划线批注吗？',
          confirmText: '确认删除',
          onConfirm: () => {
            const list = getNormalizedAnnotations(fav).filter((a) => a.id !== aid);
            fav.annotations = list;
            persistFavoritesToBackend();
            postToPreviewIframe({ type: 'setAnnotations', annotations: list });
            if (state.previewCtx?.type === 'favDetail') syncFavSelectionUi(fav, state.previewCtx);
            uiCtx.renderSelectPopup();
            notify('info', '已移除批注');
          },
        });
        return true;
      }
    }

    if (state.selectPopup?.type === 'favBodyRuleEdit') {
      const sp = state.selectPopup;
      const selectLayerEl = uiCtx.getSelectLayer();
      const backToMgr = () => {
        state.selectPopup = { type: 'favBodyRuleManager', batchMode: false, selectedIds: new Set() };
        uiCtx.renderSelectPopup();
      };
      if (action === 'fav-bre-close') {
        backToMgr();
        return true;
      }
      if (action === 'fav-bre-save') {
        const name = (selectLayerEl?.querySelector('#td-fav-bre-name')?.value || '').trim();
        const startTag = (selectLayerEl?.querySelector('#td-fav-bre-start')?.value || '').trim();
        const endTag = (selectLayerEl?.querySelector('#td-fav-bre-end')?.value || '').trim();
        if (!startTag && !endTag) {
          notify('warning', '请至少填写起始标签或结束标签');
          return true;
        }
        const cfg = getFavBodyExtractConfig();
        const ruleName = name || makeDefaultBodyRuleName(startTag, endTag);
        if (sp.ruleId) {
          const hit = cfg.rules.find((r) => r.id === sp.ruleId);
          if (hit) {
            hit.name = ruleName;
            hit.startTag = startTag;
            hit.endTag = endTag;
          }
          notify('success', `已更新规则「${ruleName}」`);
        } else {
          cfg.rules.push({ id: genId(), name: ruleName, startTag, endTag });
          notify('success', `已新增规则「${ruleName}」`);
        }
        saveFavBodyExtractConfig(cfg);
        if (state.previewCtx?.type === 'favDetail') {
          state.previewCtx.selectedText = '';
          uiCtx.renderPreviewModal();
        }
        backToMgr();
        return true;
      }
      if (action === 'fav-bre-del' && sp.ruleId) {
        const cfg = getFavBodyExtractConfig();
        const target = cfg.rules.find((r) => r.id === sp.ruleId);
        if (!target) { backToMgr(); return true; }
        confirmBySetting('deleteData', {
          title: '删除提取规则确认',
          message: `确定要删除正文提取规则「${target.name}」吗？`,
          confirmText: '确认删除',
          confirmClass: 'danger',
          onConfirm: () => {
            cfg.rules = cfg.rules.filter((r) => r.id !== target.id);
            if (cfg.activeId === target.id) cfg.activeId = 'auto';
            saveFavBodyExtractConfig(cfg);
            if (state.previewCtx?.type === 'favDetail') {
              state.previewCtx.selectedText = '';
              uiCtx.renderPreviewModal();
            }
            backToMgr();
            notify('info', `已删除规则「${target.name}」`);
          },
        });
        return true;
      }
    }

    if (state.selectPopup?.type === 'favBodyRuleManager') {
      const sp = state.selectPopup;
      if (action === 'fav-brm-add') {
        state.selectPopup = { type: 'favBodyRuleEdit', ruleId: '', name: '', startTag: '', endTag: '' };
        uiCtx.renderSelectPopup();
        return true;
      }
      if (action === 'fav-brm-edit') {
        const rid = actionEl.getAttribute('data-rule-id') || '';
        const rule = getFavBodyExtractConfig().rules.find((r) => r.id === rid);
        if (!rule) return true;
        state.selectPopup = {
          type: 'favBodyRuleEdit',
          ruleId: rule.id,
          name: rule.name,
          startTag: rule.startTag,
          endTag: rule.endTag,
        };
        uiCtx.renderSelectPopup();
        return true;
      }
      if (action === 'fav-brm-set-active') {
        const rid = actionEl.getAttribute('data-rule-id') || 'auto';
        const cfg = getFavBodyExtractConfig();
        cfg.activeId = rid;
        saveFavBodyExtractConfig(cfg);
        if (state.previewCtx?.type === 'favDetail') {
          state.previewCtx.selectedText = '';
          uiCtx.renderPreviewModal();
        }
        uiCtx.renderSelectPopup();
        return true;
      }
      if (action === 'fav-brm-move') {
        const rid = actionEl.getAttribute('data-rule-id') || '';
        const dir = Number(actionEl.getAttribute('data-dir')) || 0;
        const cfg = getFavBodyExtractConfig();
        const idx = cfg.rules.findIndex((r) => r.id === rid);
        const targetIdx = idx + dir;
        if (idx >= 0 && targetIdx >= 0 && targetIdx < cfg.rules.length) {
          const [moved] = cfg.rules.splice(idx, 1);
          cfg.rules.splice(targetIdx, 0, moved);
          saveFavBodyExtractConfig(cfg);
          if (state.previewCtx?.type === 'favDetail') {
            state.previewCtx.selectedText = '';
            uiCtx.renderPreviewModal();
          }
          uiCtx.renderSelectPopup();
        }
        return true;
      }
      if (action === 'fav-brm-del') {
        const rid = actionEl.getAttribute('data-rule-id') || '';
        const cfg = getFavBodyExtractConfig();
        const target = cfg.rules.find((r) => r.id === rid);
        if (!target) return true;
        confirmBySetting('deleteData', {
          title: '删除提取规则确认',
          message: `确定要删除正文提取规则「${target.name}」吗？`,
          confirmText: '确认删除',
          confirmClass: 'danger',
          onConfirm: () => {
            cfg.rules = cfg.rules.filter((r) => r.id !== rid);
            if (cfg.activeId === rid) cfg.activeId = 'auto';
            saveFavBodyExtractConfig(cfg);
            if (sp.selectedIds instanceof Set) sp.selectedIds.delete(rid);
            if (state.previewCtx?.type === 'favDetail') {
              state.previewCtx.selectedText = '';
              uiCtx.renderPreviewModal();
            }
            uiCtx.renderSelectPopup();
            notify('info', `已删除规则「${target.name}」`);
          },
        });
        return true;
      }
      if (action === 'fav-brm-toggle-batch') {
        sp.batchMode = !sp.batchMode;
        sp.selectedIds = new Set();
        uiCtx.renderSelectPopup();
        return true;
      }
      if (action === 'fav-brm-batch-check') {
        const rid = actionEl.getAttribute('data-rule-id') || '';
        if (!rid) return true;
        if (!(sp.selectedIds instanceof Set)) sp.selectedIds = new Set();
        if (sp.selectedIds.has(rid)) sp.selectedIds.delete(rid);
        else sp.selectedIds.add(rid);
        uiCtx.renderSelectPopup();
        return true;
      }
      if (action === 'fav-brm-batch-all') {
        sp.selectedIds = new Set(getFavBodyExtractConfig().rules.map((r) => r.id));
        uiCtx.renderSelectPopup();
        return true;
      }
      if (action === 'fav-brm-batch-none') {
        sp.selectedIds = new Set();
        uiCtx.renderSelectPopup();
        return true;
      }
      if (action === 'fav-brm-batch-del') {
        const ids = Array.from(sp.selectedIds instanceof Set ? sp.selectedIds : []);
        if (ids.length === 0) return true;
        confirmBySetting('deleteData', {
          title: `批量删除提取规则 (${ids.length} 条)`,
          message: `确定要删除选中的 ${ids.length} 条正文提取规则吗？`,
          confirmText: '确认删除',
          confirmClass: 'danger',
          onConfirm: () => {
            const delSet = new Set(ids);
            const cfg = getFavBodyExtractConfig();
            cfg.rules = cfg.rules.filter((r) => !delSet.has(r.id));
            if (delSet.has(cfg.activeId)) cfg.activeId = 'auto';
            saveFavBodyExtractConfig(cfg);
            sp.selectedIds = new Set();
            sp.batchMode = false;
            if (state.previewCtx?.type === 'favDetail') {
              state.previewCtx.selectedText = '';
              uiCtx.renderPreviewModal();
            }
            uiCtx.renderSelectPopup();
            notify('info', `已批量删除 ${ids.length} 条提取规则`);
          },
        });
        return true;
      }
    }

    if (state.selectPopup?.type === 'favMoveFolder' && action === 'fav-move-pick') {
      const fav = favStore.items.find((x) => x.id === state.selectPopup.favId);
      const nextFid = actionEl.getAttribute('data-folder-id') || '';
      if (fav) {
        fav.folderId = nextFid;
        persistFavoritesToBackend();
        const fName = nextFid ? (favStore.folders.find((f) => f.id === nextFid)?.name || '') : '未归类';
        notify('success', `已移动到「${fName}」`);
      }
      state.selectPopup = null;
      uiCtx.renderSelectPopup();
      if (state.modal?.type === 'favorites') uiCtx.renderModal();
      return true;
    }

    if (action === 'fav-jump') {
      const floor = Number(actionEl.getAttribute('data-floor'));
      const favId = actionEl.getAttribute('data-id') || '';
      const fav = favId ? favStore.items.find((x) => x.id === favId) : null;
      const hlText = fav?.kind === 'highlight' ? (fav.content || '') : '';
      withBtnLoading(actionEl, () => jumpToChatFloor(floor, hlText).then((ok) => {
        if (ok) uiCtx.setPanelOpen(false, true);
      }));
      return true;
    }

    if (state.modal?.type === 'favorites') {
      const m = state.modal;
      if (action === 'fav-open-snapshots') {
        state.selectPopup = {
          type: 'quickSnapshot',
          kind: 'favorites',
          targetName: '收藏夹',
          mode: 'full',
          name: '',
          note: '',
        };
        uiCtx.renderSelectPopup();
        return true;
      }
      if (action === 'fav-open-reader') {
        const ids = Array.isArray(m._lastVisibleIds) && m._lastVisibleIds.length > 0 ? m._lastVisibleIds.slice() : favStore.items.map((x) => x.id);
        if (ids.length === 0) { notify('info', '当前暂无可阅读的收藏'); return true; }
        state.previewKey = null; state.snapshotDetailId = null;
        state.previewCtx = { type: 'favDetail', favId: ids[0], navIds: ids, viewMode: '', editMetaOpen: false, isFullscreen: true, fsMode: 'read' };
        uiCtx.renderPreviewModal();
        return true;
      }
      if (action === 'fav-batch-tags') {
        const selSize = m.selectedIds instanceof Set ? m.selectedIds.size : 0;
        if (selSize === 0) return true;
        state.selectPopup = { type: 'favBatchTags', count: selSize, addTags: [], remTags: [] };
        uiCtx.renderSelectPopup();
        return true;
      }
      if (action === 'fav-open-export') { state.selectPopup = { type: 'favExport', scope: 'visible' }; uiCtx.renderSelectPopup(); return true; }
      if (action === 'fav-set-folder') { m.folderFilter = actionEl.getAttribute('data-folder') || 'all'; uiCtx.renderModal(); return true; }
      if (action === 'fav-open-folder-mgr') { state.selectPopup = { type: 'favFolderManager', batchMode: false, selected: new Set() }; uiCtx.renderSelectPopup(); return true; }
      if (action === 'fav-folder-add') {
        const inp = modalLayerEl?.querySelector('#td-fav-folder-new-input');
        const name = (inp?.value || '').trim();
        if (!name) { notify('warning', '请输入文件夹名称'); inp?.focus(); return true; }
        if (favStore.folders.some((f) => f.name === name)) { notify('info', `文件夹「${name}」已存在`); return true; }
        favStore.folders.push({ id: genId(), name, createdAt: Date.now() });
        persistFavoritesToBackend();
        uiCtx.renderModal();
        modalLayerEl?.querySelector('#td-fav-folder-new-input')?.focus();
        notify('success', `已创建文件夹「${name}」`);
        return true;
      }
      if (action === 'fav-folder-rename') {
        const fid = actionEl.getAttribute('data-id') || '';
        const folder = favStore.folders.find((f) => f.id === fid);
        if (!folder) return true;
        openPrompt({
          title: `重命名文件夹 · ${folder.name}`,
          placeholder: '请输入新文件夹名称',
          defaultValue: folder.name,
          confirmText: '保存',
          onConfirm: (rawName) => {
            const nextName = String(rawName || '').trim();
            if (!nextName || nextName === folder.name) return;
            folder.name = nextName;
            persistFavoritesToBackend();
            uiCtx.renderModal();
            notify('success', `已重命名为「${nextName}」`);
          },
        });
        return true;
      }
      if (action === 'fav-folder-del') {
        const fid = actionEl.getAttribute('data-id') || '';
        const folder = favStore.folders.find((f) => f.id === fid);
        if (!folder) return true;
        const usedCnt = favStore.items.filter((x) => x && x.folderId === fid).length;
        confirmBySetting('deleteData', {
          title: '删除文件夹确认',
          message: usedCnt > 0 ? `确定要删除文件夹「${folder.name}」吗？其中的 ${usedCnt} 条收藏将移回「未归类」，内容不会丢失。` : `确定要删除文件夹「${folder.name}」吗？`,
          confirmText: '确认删除',
          onConfirm: () => {
            favStore.folders = favStore.folders.filter((f) => f.id !== fid);
            if (usedCnt > 0) favStore.items.forEach((x) => { if (x && x.folderId === fid) x.folderId = ''; });
            if (m.folderFilter === fid) m.folderFilter = 'all';
            persistFavoritesToBackend();
            uiCtx.renderModal();
            notify('info', `已删除文件夹「${folder.name}」`);
          },
        });
        return true;
      }
      if (action === 'fav-toggle-batch') {
        m.batchMode = !m.batchMode;
        if (!m.batchMode) m.selectedIds = new Set();
        uiCtx.renderModal();
        return true;
      }
      if (action === 'fav-batch-check') {
        const id = actionEl.getAttribute('data-id') || '';
        if (!id) return true;
        if (!(m.selectedIds instanceof Set)) m.selectedIds = new Set();
        if (m.selectedIds.has(id)) m.selectedIds.delete(id);
        else m.selectedIds.add(id);
        uiCtx.renderModal();
        return true;
      }
      if (action === 'fav-batch-all') {
        if (!(m.selectedIds instanceof Set)) m.selectedIds = new Set();
        (m._lastVisibleIds || []).forEach((id) => m.selectedIds.add(id));
        uiCtx.renderModal();
        return true;
      }
      if (action === 'fav-batch-none') {
        m.selectedIds = new Set();
        uiCtx.renderModal();
        return true;
      }
      if (action === 'fav-batch-del') {
        const ids = Array.from(m.selectedIds instanceof Set ? m.selectedIds : []);
        if (ids.length === 0) return true;
        confirmBySetting('deleteData', {
          title: `批量删除收藏 (${ids.length} 条)`,
          message: `确定要永久删除选中的 ${ids.length} 条收藏吗？此操作不可撤销。`,
          confirmText: '确认删除',
          confirmClass: 'danger',
          onConfirm: () => {
            const delSet = new Set(ids);
            favStore.items = favStore.items.filter((x) => !delSet.has(x.id));
            m.selectedIds = new Set();
            m.batchMode = false;
            persistFavoritesToBackend();
            uiCtx.renderModal();
            notify('info', `已批量删除 ${ids.length} 条收藏`);
          },
        });
        return true;
      }
      if (action === 'fav-quick-edit') {
        state.selectPopup = { type: 'favQuickEdit', favId: actionEl.getAttribute('data-id') || '' };
        uiCtx.renderSelectPopup();
        return true;
      }
      if (action === 'fav-move-folder') { state.selectPopup = { type: 'favMoveFolder', favId: actionEl.getAttribute('data-id') || '' }; uiCtx.renderSelectPopup(); return true; }
      if (action === 'fav-set-scope') { m.scope = actionEl.getAttribute('data-scope') || 'all'; uiCtx.renderModal(); return true; }
      if (action === 'fav-set-kind') { m.kindFilter = actionEl.getAttribute('data-kind') || 'all'; uiCtx.renderModal(); return true; }
      if (action === 'fav-set-tag') { m.tagFilter = actionEl.getAttribute('data-tag') || ''; uiCtx.renderModal(); return true; }
      if (action === 'fav-open-tag-mgr') { state.selectPopup = { type: 'favTagManager', batchMode: false, selected: new Set() }; uiCtx.renderSelectPopup(); return true; }
      if (action === 'fav-clear-search') { m.query = ''; uiCtx.renderModal(); return true; }
      if (action === 'fav-save-latest') {
        withBtnLoading(actionEl, () => {
          const all = getAllChatMessagesSafe();
          const lastAi = all.slice().reverse().find((x) => x.role === 'assistant') || all[all.length - 1];
          if (!lastAi?.message) { notify('warning', '当前聊天暂无可收藏的消息'); return; }
          addFavoriteItem({ kind: 'message', title: `${lastAi.name || (lastAi.role === 'user' ? '用户' : 'AI')} #${lastAi.message_id}`, text: lastAi.message, floorId: lastAi.message_id, role: lastAi.role, speaker: lastAi.name || '', folderId: getActiveFolderId(m) });
          uiCtx.renderModal();
          notify('success', `已收藏全文 #${lastAi.message_id}`);
        });
        return true;
      }
      if (action === 'fav-open-picker') {
        state.previewKey = null; state.snapshotDetailId = null;
        state.previewCtx = { type: 'favPickMessages', messages: getAllChatMessagesSafe(), roleFilter: 'assistant', query: '', selectedIds: new Set() };
        uiCtx.renderPreviewModal();
        return true;
      }
      if (action === 'fav-manual-add') {
        state.previewKey = null; state.snapshotDetailId = null;
        state.previewCtx = { type: 'favManualAdd' };
        uiCtx.renderPreviewModal();
        return true;
      }
      if (action === 'fav-open-detail') {
        const id = actionEl.getAttribute('data-id');
        const navIds = Array.isArray(m._lastVisibleIds) && m._lastVisibleIds.includes(id) ? m._lastVisibleIds.slice() : [id];
        state.previewKey = null; state.snapshotDetailId = null;
        state.previewCtx = { type: 'favDetail', favId: id, navIds, viewMode: '', editMetaOpen: false, isFullscreen: false };
        uiCtx.renderPreviewModal();
        return true;
      }
      if (action === 'fav-pin') {
        const fav = favStore.items.find((x) => x.id === actionEl.getAttribute('data-id'));
        if (fav) { fav.pinned = !fav.pinned; persistFavoritesToBackend(); uiCtx.renderModal(); }
        return true;
      }
      if (action === 'fav-copy') {
        const fav = favStore.items.find((x) => x.id === actionEl.getAttribute('data-id'));
        if (fav) copyToClipboard(fav.content || '').then(() => notify('success', '已复制收藏原文')).catch(() => notify('error', '复制失败'));
        return true;
      }
      if (action === 'fav-del') {
        const id = actionEl.getAttribute('data-id');
        confirmBySetting('deleteData', {
          title: '删除收藏确认', message: '确定要删除这条收藏吗？', confirmText: '确认删除',
          onConfirm: () => { favStore.items = favStore.items.filter((x) => x.id !== id); persistFavoritesToBackend(); uiCtx.renderModal(); notify('info', '已删除收藏'); },
        });
        return true;
      }
    }

    if (state.previewCtx?.type === 'favDetail') {
      const pc = state.previewCtx;
      const fav = favStore.items.find((x) => x.id === pc.favId);
      if (!fav) return false;
      if (action === 'fav-font-step') {
        const step = Number(actionEl.getAttribute('data-step')) || 0;
        const nextSz = Math.max(11, Math.min(24, getPreviewFontSize() + step));
        state.store.settings.previewFontSize = nextSz;
        saveStore(state.store);
        const valEl = previewLayerEl?.querySelector("[data-role='fav-font-val']");
        if (valEl) valEl.textContent = `${nextSz}px`;
        const rawTa = previewLayerEl?.querySelector("[data-role='fav-raw-ta']");
        if (rawTa) rawTa.style.fontSize = `${nextSz}px`;
        postToPreviewIframe({ type: 'setFontSize', fontSize: nextSz });
        return true;
      }
      if (action === 'fav-set-hl-color') {
        const color = actionEl.getAttribute('data-color') || 'yellow';
        pc.hlColor = HL_COLOR_MAP[color] ? color : 'yellow';
        previewLayerEl?.querySelectorAll("[data-action='fav-set-hl-color']").forEach((btn) => {
          btn.classList.toggle('is-active', btn.getAttribute('data-color') === pc.hlColor);
        });
        return true;
      }
      if (action === 'fav-detail-fullscreen') {
        pc.isFullscreen = !pc.isFullscreen;
        if (pc.isFullscreen && !pc.fsMode) pc.fsMode = 'read';
        uiCtx.renderPreviewModal();
        return true;
      }
      if (action === 'fav-fs-open-list') {
        state.selectPopup = { type: 'favNavList' };
        uiCtx.renderSelectPopup();
        return true;
      }
      if (action === 'fav-fs-mode-toggle') {
        pc.fsMode = pc.fsMode === 'edit' ? 'read' : 'edit';
        const isEdit = pc.fsMode === 'edit';
        actionEl.classList.toggle('warn', isEdit);
        actionEl.textContent = isEdit ? '阅读' : '编辑';
        postToPreviewIframe({ type: 'setReaderMode', isReader: !isEdit });
        syncFavSelectionUi(fav, pc);
        return true;
      }
      if (action === 'fav-open-anno-mgr') {
        state.selectPopup = {
          type: 'favAnnoManager',
          favId: fav.id,
          batchMode: false,
          selectedHls: new Set(),
          selectedAnnos: new Set(),
        };
        uiCtx.renderSelectPopup();
        return true;
      }
      if (action === 'fav-add-annotation') {
        const quote = String(pc.selectedText || '').trim();
        state.selectPopup = {
          type: 'favAnnoEdit',
          favId: fav.id,
          annoId: '',
          quote,
          comment: '',
          color: HL_COLOR_MAP[pc.hlColor] ? pc.hlColor : 'blue',
          returnToAnnoMgr: false,
        };
        uiCtx.renderSelectPopup();
        return true;
      }
      if (action === 'fav-anno-open') {
        const aid = actionEl.getAttribute('data-anno-id');
        const fromMgr = actionEl.getAttribute('data-from-mgr') === '1';
        const anno = getNormalizedAnnotations(fav).find((a) => a.id === aid);
        if (anno) {
          state.selectPopup = {
            type: 'favAnnoEdit',
            favId: fav.id,
            annoId: anno.id,
            quote: anno.text,
            comment: anno.comment,
            color: anno.color || 'blue',
            returnToAnnoMgr: fromMgr,
          };
          uiCtx.renderSelectPopup();
        }
        return true;
      }
      if (action === 'fav-anno-del') {
        const aid = actionEl.getAttribute('data-anno-id');
        confirmBySetting('deleteData', {
          title: '删除批注确认',
          message: '确定要移除这条划线批注吗？',
          confirmText: '确认删除',
          onConfirm: () => {
            const list = getNormalizedAnnotations(fav).filter((a) => a.id !== aid);
            fav.annotations = list;
            persistFavoritesToBackend();
            postToPreviewIframe({ type: 'setAnnotations', annotations: list });
            syncFavSelectionUi(fav, pc);
            notify('info', '已移除批注');
          },
        });
        return true;
      }
      if (action === 'fav-detail-step') { stepFavDetail(Number(actionEl.getAttribute('data-dir')) || 0); return true; }
      if (action === 'fav-detail-mode') { pc.viewMode = actionEl.getAttribute('data-mode') || 'raw'; pc.selectedText = ''; uiCtx.renderPreviewModal(); return true; }
      if (action === 'fav-body-rule-quick-add') {
        const startTag = (previewLayerEl?.querySelector('#td-fav-body-quick-start')?.value || '').trim();
        const endTag = (previewLayerEl?.querySelector('#td-fav-body-quick-end')?.value || '').trim();
        if (!startTag && !endTag) {
          notify('warning', '请至少填写起始标签或结束标签');
          previewLayerEl?.querySelector('#td-fav-body-quick-start')?.focus();
          return true;
        }
        const cfg = getFavBodyExtractConfig();
        const ruleName = makeDefaultBodyRuleName(startTag, endTag);
        const newRule = { id: genId(), name: ruleName, startTag, endTag };
        cfg.rules.push(newRule);
        saveFavBodyExtractConfig(cfg);
        pc.selectedText = '';
        uiCtx.renderPreviewModal();
        notify('success', `已新增规则「${ruleName}」`);
        return true;
      }
      if (action === 'fav-open-body-rule-mgr') {
        state.selectPopup = {
          type: 'favBodyRuleManager',
          batchMode: false,
          selectedIds: new Set(),
        };
        uiCtx.renderSelectPopup();
        return true;
      }
      if (action === 'fav-add-highlight') {
        const pushHighlight = (rawPhrase) => {
          const phrase = String(rawPhrase || '').trim();
          if (!phrase) return;
          const color = HL_COLOR_MAP[pc.hlColor] ? pc.hlColor : 'yellow';
          const list = getNormalizedHighlights(fav);
          const existing = list.find((it) => it.text === phrase);
          if (existing) {
            existing.color = color;
            notify('success', '已更新高亮颜色');
          } else {
            list.unshift({ text: phrase, color });
            notify('success', '已高亮并保存该词句');
          }
          fav.highlights = list;
          persistFavoritesToBackend();
          pc.selectedText = '';
          postToPreviewIframe({ type: 'setHighlights', highlights: list });
          postToPreviewIframe({ type: 'clearSelection' });
          syncFavSelectionUi(fav, pc);
        };
        if (pc.selectedText?.trim()) pushHighlight(pc.selectedText);
        else openPrompt({ title: '手动高亮词句', placeholder: '粘贴或输入要高亮的词句...', defaultValue: '', confirmText: '高亮', onConfirm: pushHighlight });
        return true;
      }
      if (action === 'fav-sel-to-highlight') {
        const txt = String(pc.selectedText || '').trim();
        if (!txt) { notify('warning', '请先在预览中选中词句'); return true; }
        const added = addFavoriteItem({
          kind: 'highlight',
          text: txt,
          folderId: getActiveFolderId(state.modal) || fav.folderId || '',
          floorId: fav.floorId,
          role: fav.role || 'assistant',
          speaker: fav.speaker || '',
          meta: { charId: fav.charId || '', charName: fav.charName || '', chatId: fav.chatId || '' },
        });
        if (added) {
          pc.selectedText = '';
          postToPreviewIframe({ type: 'clearSelection' });
          syncFavSelectionUi(fav, pc);
          if (state.modal?.type === 'favorites') uiCtx.renderModal();
          notify('success', '已将选中内容存为收藏词句');
        }
        return true;
      }
      if (action === 'fav-sel-to-note') {
        const txt = String(pc.selectedText || '').trim();
        if (!txt) { notify('warning', '请先在预览中选中词句'); return true; }
        withBtnLoading(actionEl, () => appendNoteToBackend({
          id: genId(), content: txt, tag: '', folderId: '', pinned: false,
          charId: fav.charId || '', charName: fav.charName || '', chatId: fav.chatId || '',
          createdAt: Date.now(), updatedAt: Date.now(),
        }).then(() => {
          pc.selectedText = '';
          postToPreviewIframe({ type: 'clearSelection' });
          syncFavSelectionUi(fav, pc);
          notify('success', '已将选中词句保存为笔记');
        }).catch((err) => notify('error', `保存笔记失败：${err?.message || err}`)));
        return true;
      }
      if (action === 'fav-copy-highlight') {
        const list = getNormalizedHighlights(fav);
        const txt = list[Number(actionEl.getAttribute('data-idx'))]?.text || '';
        if (txt) copyToClipboard(txt).then(() => notify('success', '已复制高亮词句')).catch(() => notify('error', '复制失败'));
        return true;
      }
      if (action === 'fav-del-highlight') {
        const idx = Number(actionEl.getAttribute('data-idx'));
        const list = getNormalizedHighlights(fav);
        if (idx >= 0 && idx < list.length) {
          confirmBySetting('deleteData', {
            title: '删除高亮确认',
            message: '确定要移除这条文本高亮吗？',
            confirmText: '确认删除',
            onConfirm: () => {
              const cur = getNormalizedHighlights(fav);
              if (idx >= 0 && idx < cur.length) {
                cur.splice(idx, 1);
                fav.highlights = cur;
                persistFavoritesToBackend();
                postToPreviewIframe({ type: 'setHighlights', highlights: cur });
                syncFavSelectionUi(fav, pc);
                notify('info', '已移除高亮');
              }
            },
          });
        }
        return true;
      }
      if (action === 'fav-detail-toggle-meta') { pc.editMetaOpen = !pc.editMetaOpen; return true; }
      if (action === 'fav-detail-copy') { copyToClipboard(fav.content || '').then(() => notify('success', '已复制到剪贴板')).catch(() => notify('error', '复制失败')); return true; }
      if (action === 'fav-det-toggle-tag') {
        const tag = actionEl.getAttribute('data-tag') || '';
        if (!tag) return true;
        pc.draftTags = Array.isArray(pc.draftTags) ? pc.draftTags : [];
        const idx = pc.draftTags.indexOf(tag);
        if (idx >= 0) pc.draftTags.splice(idx, 1);
        else pc.draftTags.push(tag);
        actionEl.closest('.td-tag-check-item')?.classList.toggle('checked', idx < 0);
        return true;
      }
      if (action === 'fav-det-add-tag') {
        const inp = previewLayerEl?.querySelector('#td-fav-det-tag-add');
        const names = parseTagsInput(inp?.value || '');
        if (names.length === 0) return true;
        registerFavTags(names);
        pc.draftTags = Array.from(new Set([...(pc.draftTags || []), ...names]));
        persistFavoritesToBackend();
        uiCtx.renderPreviewModal();
        return true;
      }
      if (action === 'fav-detail-save-meta') {
        const pending = parseTagsInput(previewLayerEl?.querySelector('#td-fav-det-tag-add')?.value || '');
        const finalTags = Array.from(new Set([...(pc.draftTags || []), ...pending]));
        registerFavTags(finalTags);
        fav.title = (previewLayerEl?.querySelector('#td-fav-det-title')?.value || '').trim();
        fav.folderId = previewLayerEl?.querySelector('#td-fav-det-folder')?.value || '';
        fav.tags = finalTags;
        fav.note = (previewLayerEl?.querySelector('#td-fav-det-note')?.value || '').trim();
        pc.draftTags = finalTags.slice();
        persistFavoritesToBackend(); uiCtx.renderModal(); notify('success', '已保存收藏信息');
        return true;
      }
    }

    if (state.previewCtx?.type === 'favManualAdd') {
      const pc = state.previewCtx;
      if (action === 'fav-add-toggle-tag') {
        const tag = actionEl.getAttribute('data-tag') || '';
        if (!tag) return true;
        pc.draftTags = Array.isArray(pc.draftTags) ? pc.draftTags : [];
        const idx = pc.draftTags.indexOf(tag);
        if (idx >= 0) pc.draftTags.splice(idx, 1);
        else pc.draftTags.push(tag);
        actionEl.closest('.td-tag-check-item')?.classList.toggle('checked', idx < 0);
        return true;
      }
      if (action === 'fav-add-add-tag') {
        const inp = previewLayerEl?.querySelector('#td-fav-add-tag-add');
        const names = parseTagsInput(inp?.value || '');
        if (names.length === 0) return true;
        registerFavTags(names);
        pc.draftTags = Array.from(new Set([...(pc.draftTags || []), ...names]));
        persistFavoritesToBackend();
        uiCtx.renderPreviewModal();
        return true;
      }
      if (action === 'fav-manual-save') {
        const content = previewLayerEl?.querySelector('#td-fav-add-content')?.value || '';
        if (!content.trim()) { notify('warning', '请输入收藏正文内容'); return true; }
        const pending = parseTagsInput(previewLayerEl?.querySelector('#td-fav-add-tag-add')?.value || '');
        const finalTags = Array.from(new Set([...(pc.draftTags || []), ...pending]));
        registerFavTags(finalTags);
        addFavoriteItem({
          kind: previewLayerEl?.querySelector('#td-fav-add-kind')?.value || 'highlight',
          title: previewLayerEl?.querySelector('#td-fav-add-title')?.value || '',
          folderId: previewLayerEl?.querySelector('#td-fav-add-folder')?.value || '',
          text: content,
          tags: finalTags,
          note: previewLayerEl?.querySelector('#td-fav-add-note')?.value || '',
        });
        state.previewCtx = null; uiCtx.renderPreviewModal(); uiCtx.renderModal(); notify('success', '已添加到收藏夹');
        return true;
      }
    }

    if (state.previewCtx?.type === 'favPickMessages') {
      const pc = state.previewCtx;
      if (action === 'fav-pick-role') { pc.roleFilter = actionEl.getAttribute('data-role') || 'assistant'; uiCtx.renderPreviewModal(); return true; }
      if (action === 'fav-pick-preview') {
        e.stopPropagation();
        const fl = Number(actionEl.getAttribute('data-floor'));
        const msg = (pc.messages || []).find((x) => x.message_id === fl);
        if (!msg) return true;
        state.selectPopup = { type: 'favPickPreview', msg, mode: 'render' };
        uiCtx.renderSelectPopup();
        return true;
      }
      if (action === 'fav-pick-toggle') {
        const fl = Number(actionEl.getAttribute('data-floor'));
        if (pc.selectedIds.has(fl)) pc.selectedIds.delete(fl); else pc.selectedIds.add(fl);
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
        const chosen = (pc.messages || []).filter((msg) => pc.selectedIds.has(msg.message_id)).sort((a, b) => a.message_id - b.message_id);
        if (!chosen.length) return true;
        const folderId = getActiveFolderId(state.modal);
        if (mode === 'merge' && chosen.length >= 2) {
          const curMeta = getCurrentChatMeta();
          const segments = chosen.map((msg) => {
            const mvuSnap = captureFloorMvuSnapshot(msg.message_id);
            return {
              floorId: msg.message_id,
              role: msg.role || 'assistant',
              speaker: msg.name || '',
              content: msg.message || '',
              ...(mvuSnap ? { mvuSnapshot: mvuSnap } : {}),
              renderedCache: captureRenderedCache(msg.message || '', msg.role, curMeta.charName || '', mvuSnap),
            };
          });
          addFavoriteItem({
            kind: 'message',
            folderId,
            title: `#${chosen[0].message_id}–#${chosen[chosen.length - 1].message_id} 合集 (${chosen.length}条)`,
            text: chosen.map((msg) => `--- #${msg.message_id} ${msg.name || (msg.role === 'user' ? '用户' : 'AI')} ---\n${msg.message}`).join('\n\n'),
            floorId: chosen[0].message_id,
            role: 'mixed',
            speaker: `${chosen.length}条回复`,
            meta: curMeta,
            segments,
          });
          notify('success', `已将 ${chosen.length} 条回复合并收藏`);
        } else {
          chosen.slice().reverse().forEach((msg) => {
            addFavoriteItem({ kind: 'message', folderId, title: `${msg.name || (msg.role === 'user' ? '用户' : 'AI')} #${msg.message_id}`, text: msg.message, floorId: msg.message_id, role: msg.role, speaker: msg.name || '' });
          });
          notify('success', `已逐条收藏 ${chosen.length} 条全文`);
        }
        state.previewCtx = null; uiCtx.renderPreviewModal(); uiCtx.renderModal();
        return true;
      }
    }

    return false;
  },

  handleInput(e) {
    const target = e.target;
    if (!target) return false;
    if (target.id === 'td-fav-search' && state.modal?.type === 'favorites') { state.modal.query = target.value; scheduleFavRender(false); return true; }
    if (target.id === 'td-fav-pick-search' && state.previewCtx?.type === 'favPickMessages') { state.previewCtx.query = target.value; scheduleFavRender(true); return true; }
    return false;
  },

  handleChange() {
    return false;
  },
};
