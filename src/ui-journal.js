import {
  escapeHtml, formatTime, genId, getST, getTH, hasTH, callTH,
  notify, copyToClipboard, logWarn, logError,
} from './utils.js';
import { state, saveStore } from './store.js';
import { isInActiveChat } from './worldbook-manager.js';
import { ICONS, uiCtx, openConfirm, openPrompt, withBtnLoading } from './ui-common.js';

const DEFAULT_NOTE_TAGS = ['约定', '生日', '喜好', '设定', '重要', '待办'];
const EXTRA_BLOCK_RE = /<(think|thinking|thought|UpdateVariable|status|status_bar|statusbar|state|mini_theater|theater|剧场|小剧场|状态栏|details)\b[^>]*>[\s\S]*?<\/\1>/gi;

function getNoteCategories() {
  const ext = state.store?.extensions;
  if (Array.isArray(ext?.noteCategories)) {
    return ext.noteCategories.filter((x) => typeof x === 'string' && x.trim());
  }
  return DEFAULT_NOTE_TAGS.slice();
}

function saveNoteCategories(list) {
  state.store.extensions = state.store.extensions || {};
  const cleaned = Array.from(new Set(
    (Array.isArray(list) ? list : [])
      .map((s) => String(s || '').trim())
      .filter(Boolean),
  ));
  state.store.extensions.noteCategories = cleaned;
  saveStore(state.store);
  return cleaned;
}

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

function escapeJsonForScript(obj) {
  return JSON.stringify(obj ?? null)
    .replace(/</g, '\\u003c')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

function tryReadSingleFloorVars(id) {
  const opt = { type: 'message', message_id: id };
  const candidates = [];
  try {
    if (typeof window !== 'undefined' && window.Mvu && typeof window.Mvu.getMvuData === 'function') {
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
      const swIdx = Number(msg?.swipe_id) || 0;
      const swData = Array.isArray(msg?.swipes_data) ? msg.swipes_data[swIdx] : null;
      if (swData && typeof swData === 'object') candidates.push(swData);
    }
  } catch (e) {}
  try {
    const rawChat = getST()?.chat?.[id];
    if (rawChat && Array.isArray(rawChat.variables)) {
      const swIdx = Number(rawChat.swipe_id) || 0;
      const v = rawChat.variables[swIdx] ?? rawChat.variables[0];
      if (v && typeof v === 'object') candidates.push(v);
    } else if (rawChat?.variables && typeof rawChat.variables === 'object') {
      const swIdx = Number(rawChat.swipe_id) || 0;
      const v = rawChat.variables[swIdx];
      if (v && typeof v === 'object') candidates.push(v);
    }
  } catch (e) {}

  return candidates.find((d) => d && d.stat_data && typeof d.stat_data === 'object')
    || candidates.find((d) => d && Object.keys(d).length > 0)
    || null;
}

function captureFloorMvuSnapshot(floorId) {
  if (typeof floorId !== 'number' || Number.isNaN(floorId) || floorId < 0) return null;
  let best = tryReadSingleFloorVars(floorId);
  if (!best || !best.stat_data) {
    for (let id = floorId - 1; id >= 0; id--) {
      const cand = tryReadSingleFloorVars(id);
      if (cand && cand.stat_data && typeof cand.stat_data === 'object') {
        best = cand;
        break;
      }
      if (!best && cand) best = cand;
    }
  }
  if (!best) {
    try {
      if (hasTH('getVariables')) {
        const chatVars = callTH('getVariables', { type: 'chat' });
        if (chatVars && typeof chatVars === 'object' && Object.keys(chatVars).length > 0) {
          best = chatVars;
        }
      }
    } catch (e) {}
  }
  if (!best) return null;
  try {
    return JSON.parse(JSON.stringify(best));
  } catch (e) {
    return null;
  }
}

function resolveMvuPathValue(rootObj, rawPath) {
  if (!rootObj || typeof rootObj !== 'object') return undefined;
  const cleaned = String(rawPath || '').trim();
  if (!cleaned) return undefined;
  const parts = cleaned.replace(/\[(\d+)\]/g, '.$1').split('.').filter(Boolean);
  let cur = rootObj;
  for (let i = 0; i < parts.length; i++) {
    if (cur === null || cur === undefined || typeof cur !== 'object') return undefined;
    const k = parts[i];
    if (!Object.prototype.hasOwnProperty.call(cur, k)) return undefined;
    cur = cur[k];
  }
  return cur;
}

function resolveMvuMacrosInText(text, mvuData) {
  const src = String(text || '');
  if (!src || !mvuData || typeof mvuData !== 'object') return src;
  return src.replace(/\{\{\s*(get_message_variable|getvar)\s*::\s*([^}]+?)\s*\}\}/gi, (m, _op, path) => {
    const p = String(path || '').trim();
    let val = resolveMvuPathValue(mvuData, p);
    if (val === undefined && mvuData.stat_data) {
      val = resolveMvuPathValue(mvuData.stat_data, p.replace(/^stat_data\./, ''));
    }
    if (val === undefined) return m;
    if (val === null) return '';
    if (typeof val === 'object') {
      if (Array.isArray(val) && val.length >= 1 && (typeof val[0] !== 'object' || val[0] === null)) {
        return String(val[0]);
      }
      try { return JSON.stringify(val); } catch (e) { return m; }
    }
    return String(val);
  });
}

function compileTavernRegexPattern(rawPattern) {
  const raw = String(rawPattern || '');
  if (!raw) return null;
  try {
    const th = getTH();
    if (typeof th?.builtin?.parseRegexFromString === 'function') {
      const parsed = th.builtin.parseRegexFromString(raw);
      if (parsed instanceof RegExp) return parsed;
    }
  } catch (e) {}
  const m = raw.match(/^\/([\s\S]*)\/([gimsuydv]*)$/);
  try {
    if (m) return new RegExp(m[1], m[2]);
    return new RegExp(raw, 'g');
  } catch (e) {
    return null;
  }
}

function applyRegexListToText(text, regexList, source) {
  let out = String(text || '');
  const srcKey = source === 'user_input' ? 'user_input' : 'ai_output';
  (Array.isArray(regexList) ? regexList : []).forEach((r) => {
    if (!r || !r.enabled || !r.destination?.display) return;
    if (r.source && !r.source[srcKey]) return;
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
        let replaced = repTpl.replace(/\{\{match\}\}/gi, () => trimmed);
        replaced = replaced.replace(/\$([1-9]\d*|&|\$|`|'|<([^>]+)>)/g, (tok, key, groupName) => {
          if (key === '$') return '$';
          if (key === '&') return trimmed;
          if (key === '`') return out.slice(0, offset);
          if (key === "'") return out.slice(offset + fullMatch.length);
          if (groupName) return (groupsObj && groupsObj[groupName] !== undefined) ? String(groupsObj[groupName]) : '';
          const idx = Number(key) - 1;
          return (idx >= 0 && idx < captures.length) ? String(captures[idx] ?? '') : tok;
        });
        return replaced;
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
  if (hasTH('substitudeMacros')) {
    try { text = callTH('substitudeMacros', text); } catch (e) {}
  }
  if (hasTH('formatAsTavernRegexedString')) {
    try {
      const opt = charName ? { character_name: charName } : {};
      text = callTH('formatAsTavernRegexedString', text, source, 'display', opt);
    } catch (e) {
      if (charName) {
        try { text = callTH('formatAsTavernRegexedString', text, source, 'display', {}); } catch (err2) {}
      }
    }
  }
  return text;
}

function buildFavBridgeScript(highlights = []) {
  const hlJson = escapeJsonForScript(Array.isArray(highlights) ? highlights.filter(Boolean) : []);
  return `<style>.td-fav-mark{background:rgba(250,204,21,0.48);color:inherit;border-radius:3px;padding:0 2px;}</style><script>(function(){
  var __HL = ${hlJson};
  function __applyMarks(){
    if (!__HL || !__HL.length || !document.body) return;
    var sorted = __HL.slice().sort(function(a,b){ return b.length - a.length; });
    var skip = { SCRIPT:1, STYLE:1, TEXTAREA:1, IFRAME:1, MARK:1, NOSCRIPT:1 };
    var walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, null);
    var nodes = [];
    var n;
    while ((n = walker.nextNode())) {
      if (!n.nodeValue || !n.nodeValue.trim()) continue;
      var p = n.parentElement;
      if (!p || skip[p.tagName]) continue;
      nodes.push(n);
    }
    nodes.forEach(function(node){
      var txt = node.nodeValue;
      var hit = false;
      for (var i = 0; i < sorted.length; i++) {
        if (sorted[i] && txt.indexOf(sorted[i]) >= 0) { hit = true; break; }
      }
      if (!hit) return;
      var escaped = sorted.filter(Boolean).map(function(s){ return s.replace(/[.*+?^\${}()|[\\]\\\\]/g, '\\\\$&'); });
      if (!escaped.length) return;
      var re = new RegExp('(' + escaped.join('|') + ')', 'g');
      var parts = txt.split(re);
      if (parts.length <= 1) return;
      var frag = document.createDocumentFragment();
      parts.forEach(function(part, idx){
        if (!part) return;
        if (idx % 2 === 1) {
          var m = document.createElement('mark');
          m.className = 'td-fav-mark';
          m.textContent = part;
          frag.appendChild(m);
        } else {
          frag.appendChild(document.createTextNode(part));
        }
      });
      if (node.parentNode) node.parentNode.replaceChild(frag, node);
    });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', __applyMarks);
  else __applyMarks();
  setTimeout(__applyMarks, 180);
  var __t = null;
  function __postSel(){
    var s = window.getSelection ? window.getSelection() : null;
    var txt = s && !s.isCollapsed ? String(s.toString() || '').trim() : '';
    try { window.parent.postMessage({ source: 'td-fav-preview', type: 'sel', text: txt }, '*'); } catch(e){}
  }
  document.addEventListener('selectionchange', function(){
    if (__t) clearTimeout(__t);
    __t = setTimeout(__postSel, 120);
  });
  document.addEventListener('mouseup', function(){ setTimeout(__postSel, 30); });
  document.addEventListener('touchend', function(){ setTimeout(__postSel, 80); });
  window.addEventListener('message', function(ev){
    if (ev.data && ev.data.source === 'td-fav-preview' && (ev.data.type === 'sel' || ev.data.type === 'err')) {
      try { window.parent.postMessage(ev.data, '*'); } catch(e){}
    }
  });
})();<\/script>`;
}

function buildMvuShimScript(mvuData, floorId, embedMeta = null) {
  const userName = String(embedMeta?.userName || '').trim();
  let preparedMvu = mvuData && typeof mvuData === 'object'
    ? JSON.parse(JSON.stringify(mvuData))
    : { initialized_lorebooks: {}, stat_data: {} };
  if (!preparedMvu.stat_data || typeof preparedMvu.stat_data !== 'object') {
    const initBooks = (preparedMvu.initialized_lorebooks && typeof preparedMvu.initialized_lorebooks === 'object')
      ? preparedMvu.initialized_lorebooks
      : {};
    const inner = {};
    Object.keys(preparedMvu).forEach((k) => {
      if (k !== 'initialized_lorebooks') inner[k] = preparedMvu[k];
    });
    preparedMvu = { initialized_lorebooks: initBooks, stat_data: inner };
  }
  if (preparedMvu.stat_data && typeof preparedMvu.stat_data === 'object' && userName) {
    if (
      Object.prototype.hasOwnProperty.call(preparedMvu.stat_data, userName)
      && Object.prototype.hasOwnProperty.call(preparedMvu.stat_data, '{{user}}')
      && typeof preparedMvu.stat_data[userName] === 'object'
      && preparedMvu.stat_data[userName] !== null
    ) {
      preparedMvu.stat_data['{{user}}'] = JSON.parse(JSON.stringify(preparedMvu.stat_data[userName]));
    }
  }
  const mvuJson = escapeJsonForScript(preparedMvu);
  const floorVal = (typeof floorId === 'number' && !Number.isNaN(floorId)) ? floorId : 0;
  const metaJson = escapeJsonForScript({
    userName: userName || 'User',
    speaker: embedMeta?.speaker || '',
    role: embedMeta?.role || 'assistant',
    message: embedMeta?.message || '',
  });
  return `<script>(function(){
  var __TD_MVU = ${mvuJson};
  var __TD_FLOOR = ${floorVal};
  var __TD_META = ${metaJson};
  var __TD_EV = {};
  function __clone(v){ try { return JSON.parse(JSON.stringify(v)); } catch(e){ return v; } }
  function __getVars(){ return __clone(__TD_MVU || { initialized_lorebooks: {}, stat_data: {} }); }
  function __getAll(){
    var base = __clone(__TD_MVU || {});
    if (base && base.stat_data && typeof base.stat_data === 'object') {
      return Object.assign({}, base, base.stat_data);
    }
    return base;
  }
  function __getChatMsgs(){
    var vars = __getVars();
    return [{
      message_id: __TD_FLOOR,
      name: __TD_META.speaker || '',
      role: __TD_META.role || 'assistant',
      is_hidden: false,
      is_user: __TD_META.role === 'user',
      is_system: false,
      swipe_id: 0,
      mes: __TD_META.message || '',
      message: __TD_META.message || '',
      data: vars,
      variables: [__clone(vars)],
      extra: {}
    }];
  }
  function __onEv(type, fn){
    if (typeof fn !== 'function') return { stop: function(){} };
    __TD_EV[type] = __TD_EV[type] || [];
    __TD_EV[type].push(fn);
    return {
      stop: function(){
        if (!__TD_EV[type]) return;
        __TD_EV[type] = __TD_EV[type].filter(function(f){ return f !== fn; });
      }
    };
  }
  function __offEv(type, fn){
    if (!__TD_EV[type]) return;
    if (!fn) delete __TD_EV[type];
    else __TD_EV[type] = __TD_EV[type].filter(function(f){ return f !== fn; });
  }
  function __emitEv(type){
    var args = Array.prototype.slice.call(arguments, 1);
    var list = (__TD_EV[type] || []).slice();
    list.forEach(function(fn){ try { fn.apply(null, args); } catch(e){} });
    return Promise.resolve();
  }
  function __macro(s){
    return String(s == null ? '' : s)
      .replace(/\{\{\s*user\s*\}\}/gi, __TD_META.userName || 'User')
      .replace(/\{\{\s*char\s*\}\}/gi, __TD_META.speaker || '');
  }
  function __noopAsync(){ return Promise.resolve(); }
  function __toPath(p){
    if (Array.isArray(p)) return p;
    return String(p == null ? '' : p).replace(/\\[(\\d+)\\]/g, '.$1').split('.').filter(Boolean);
  }
  function __get(obj, path, def){
    var parts = __toPath(path);
    var cur = obj;
    for (var i = 0; i < parts.length; i++) {
      if (cur == null || typeof cur !== 'object') return def;
      if (!Object.prototype.hasOwnProperty.call(cur, parts[i])) return def;
      cur = cur[parts[i]];
    }
    return cur === undefined ? def : cur;
  }
  function __postErr(msg){
    try { window.parent.postMessage({ source: 'td-fav-preview', type: 'err', message: String(msg || 'Unknown error').slice(0, 260) }, '*'); } catch(e){}
  }
  window.addEventListener('error', function(ev){
    if (ev && ev.message) __postErr(ev.message);
  });
  window.addEventListener('unhandledrejection', function(ev){
    var r = ev && ev.reason;
    __postErr(r && r.message ? r.message : String(r || 'Promise rejected'));
  });
  if (!window._) {
    window._ = {
      get: __get,
      has: function(obj, path){ return __get(obj, path, undefined) !== undefined; },
      set: function(obj, path, val){
        if (!obj || typeof obj !== 'object') return obj;
        var parts = __toPath(path);
        var cur = obj;
        for (var i = 0; i < parts.length - 1; i++) {
          if (cur[parts[i]] == null || typeof cur[parts[i]] !== 'object') cur[parts[i]] = {};
          cur = cur[parts[i]];
        }
        if (parts.length) cur[parts[parts.length - 1]] = val;
        return obj;
      },
      cloneDeep: __clone,
      isArray: Array.isArray,
      isObject: function(v){ return v !== null && (typeof v === 'object' || typeof v === 'function'); },
      isNil: function(v){ return v == null; },
      isNumber: function(v){ return typeof v === 'number' && !Number.isNaN(v); },
      isString: function(v){ return typeof v === 'string'; },
      isEmpty: function(v){
        if (v == null) return true;
        if (Array.isArray(v) || typeof v === 'string') return v.length === 0;
        if (typeof v === 'object') return Object.keys(v).length === 0;
        return false;
      },
      clamp: function(n, lo, hi){ return Math.min(Math.max(n, lo), hi); },
      escape: function(s){
        return String(s == null ? '' : s).replace(/[&<>"']/g, function(c){
          return ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' })[c];
        });
      }
    };
  }
  window.getCurrentMessageId = function(){ return __TD_FLOOR; };
  window.getLastMessageId = function(){ return __TD_FLOOR; };
  window.getIframeName = function(){ return 'TH-message--' + __TD_FLOOR + '--0'; };
  window.getCurrentCharacterName = function(){ return __TD_META.speaker || ''; };
  window.getCurrentCharacterId = function(){ return __TD_META.speaker || ''; };
  window.errorCatched = function(fn){ return fn; };
  window.getVariables = __getVars;
  window.getAllVariables = __getAll;
  window.getChatMessages = __getChatMsgs;
  window.substitudeMacros = __macro;
  window.triggerSlash = function(){ return Promise.resolve(''); };
  window.eventOn = __onEv;
  window.eventOnce = __onEv;
  window.eventMakeLast = __onEv;
  window.eventMakeFirst = __onEv;
  window.eventRemoveListener = __offEv;
  window.eventEmit = __emitEv;
  window.eventEmitAndWait = function(){ __emitEv.apply(null, arguments); };
  function __fireReadyMvu(){
    var v = __getVars();
    __emitEv('mag_variable_update_ended', v, v);
    __emitEv('mag_variable_initiailized', v, 0);
  }
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function(){ setTimeout(__fireReadyMvu, 60); }, { once: true });
  } else {
    setTimeout(__fireReadyMvu, 60);
  }
  window.toastr = window.toastr || {
    info: function(){}, success: function(){}, warning: function(){}, error: function(){},
    clear: function(){}, remove: function(){}
  };
  window.Mvu = window.Mvu || {
    events: {
      VARIABLE_INITIALIZED: 'mag_variable_initiailized',
      VARIABLE_UPDATE_STARTED: 'mag_variable_update_started',
      COMMAND_PARSED: 'mag_command_parsed',
      VARIABLE_UPDATE_ENDED: 'mag_variable_update_ended',
      BEFORE_MESSAGE_UPDATE: 'mag_before_message_update'
    },
    getMvuData: __getVars,
    replaceMvuData: __noopAsync,
    parseMessage: function(){ return Promise.resolve(__getVars()); },
    isDuringExtraAnalysis: function(){ return false; }
  };
  window.TavernHelper = window.TavernHelper || {
    getVariables: __getVars,
    getAllVariables: __getAll,
    getChatMessages: __getChatMsgs,
    getCurrentMessageId: window.getCurrentMessageId,
    getLastMessageId: window.getLastMessageId,
    getIframeName: window.getIframeName,
    getCurrentCharacterName: window.getCurrentCharacterName,
    getCurrentCharacterId: window.getCurrentCharacterId,
    errorCatched: window.errorCatched,
    substitudeMacros: window.substitudeMacros,
    triggerSlash: window.triggerSlash,
    eventOn: __onEv,
    eventOnce: __onEv,
    eventEmit: __emitEv,
    builtin: { renderMarkdown: function(s){ return String(s == null ? '' : s); }, uuidv4: function(){ return 'td-fav'; } }
  };
  window.SillyTavern = window.SillyTavern || {
    getContext: function(){
      var msgs = __getChatMsgs();
      var chatArr = msgs.slice();
      if (__TD_FLOOR > 0 && __TD_FLOOR < 5000) chatArr[__TD_FLOOR] = msgs[0];
      return {
        chat: chatArr,
        name1: __TD_META.userName || 'User',
        name2: __TD_META.speaker || '',
        chatId: 'td-fav-preview'
      };
    }
  };
  window.waitGlobalInitialized = function(name){
    if (name === 'Mvu') return Promise.resolve(window.Mvu);
    return Promise.resolve(window[name]);
  };
  if (!window.$ && !window.jQuery) {
    var __toKebab = function(s){ return String(s).replace(/([A-Z])/g, '-$1').toLowerCase(); };
    var __toCamel = function(s){ return String(s).replace(/-([a-z])/g, function(_, c){ return c.toUpperCase(); }); };
    var __splitWs = function(s){ return String(s == null ? '' : s).trim().split(/\\s+/).filter(Boolean); };
    var __parseHtml = function(html){
      var tpl = document.createElement('template');
      tpl.innerHTML = String(html || '').trim();
      return Array.prototype.slice.call(tpl.content.childNodes);
    };
    var __toNodes = function(arg){
      if (arg == null || arg === false) return [];
      if (arg instanceof __JQ) return arg.toArray();
      if (typeof arg === 'string') return __parseHtml(arg);
      if (arg.nodeType) return [arg];
      if (Array.isArray(arg)) {
        var out = [];
        arg.forEach(function(item){ out = out.concat(__toNodes(item)); });
        return out;
      }
      return [document.createTextNode(String(arg))];
    };
    var __onReady = function(fn){
      if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', fn, { once: true });
      else setTimeout(fn, 0);
    };
    var __JQ = function(sel, ctx){
      if (!(this instanceof __JQ)) return new __JQ(sel, ctx);
      var nodes = [];
      if (!sel) {
        nodes = [];
      } else if (typeof sel === 'function') {
        __onReady(sel);
        return this;
      } else if (sel instanceof __JQ) {
        nodes = sel.toArray();
      } else if (typeof sel === 'string') {
        var trimmed = sel.trim();
        if (/^\\s*</.test(trimmed)) {
          nodes = __parseHtml(trimmed);
        } else {
          var root = ctx ? ((ctx instanceof __JQ) ? (ctx[0] || document) : ctx) : document;
          try { nodes = Array.prototype.slice.call(root.querySelectorAll(trimmed)); } catch(e){ nodes = []; }
        }
      } else if (sel.nodeType || sel === window || sel === document) {
        nodes = [sel];
      } else if (typeof sel.length === 'number') {
        nodes = Array.prototype.slice.call(sel).filter(Boolean);
      }
      this.length = nodes.length;
      for (var i = 0; i < nodes.length; i++) this[i] = nodes[i];
    };
    __JQ.prototype = {
      constructor: __JQ,
      length: 0,
      toArray: function(){ return Array.prototype.slice.call(this, 0, this.length); },
      get: function(i){ return i === undefined ? this.toArray() : this[i < 0 ? this.length + i : i]; },
      eq: function(i){ var el = this.get(i); return __JQ(el ? [el] : []); },
      first: function(){ return this.eq(0); },
      last: function(){ return this.eq(-1); },
      each: function(cb){
        for (var i = 0; i < this.length; i++) {
          if (cb.call(this[i], i, this[i]) === false) break;
        }
        return this;
      },
      ready: function(fn){ if (typeof fn === 'function') __onReady(fn); return this; },
      find: function(sel){
        var out = [];
        this.each(function(_, el){
          if (!el || !el.querySelectorAll) return;
          try {
            var found = el.querySelectorAll(sel);
            for (var j = 0; j < found.length; j++) if (out.indexOf(found[j]) < 0) out.push(found[j]);
          } catch(e){}
        });
        return __JQ(out);
      },
      closest: function(sel){
        var out = [];
        this.each(function(_, el){
          if (!el || !el.closest) return;
          try { var m = el.closest(sel); if (m && out.indexOf(m) < 0) out.push(m); } catch(e){}
        });
        return __JQ(out);
      },
      parent: function(sel){
        var out = [];
        this.each(function(_, el){
          var p = el && el.parentElement;
          if (p && (!sel || (p.matches && p.matches(sel))) && out.indexOf(p) < 0) out.push(p);
        });
        return __JQ(out);
      },
      children: function(sel){
        var out = [];
        this.each(function(_, el){
          if (!el || !el.children) return;
          for (var j = 0; j < el.children.length; j++) {
            var c = el.children[j];
            if ((!sel || (c.matches && c.matches(sel))) && out.indexOf(c) < 0) out.push(c);
          }
        });
        return __JQ(out);
      },
      siblings: function(sel){
        var out = [];
        this.each(function(_, el){
          var p = el && el.parentElement;
          if (!p) return;
          for (var j = 0; j < p.children.length; j++) {
            var c = p.children[j];
            if (c !== el && (!sel || (c.matches && c.matches(sel))) && out.indexOf(c) < 0) out.push(c);
          }
        });
        return __JQ(out);
      },
      next: function(sel){
        var out = [];
        this.each(function(_, el){
          var n = el && el.nextElementSibling;
          if (n && (!sel || (n.matches && n.matches(sel)))) out.push(n);
        });
        return __JQ(out);
      },
      prev: function(sel){
        var out = [];
        this.each(function(_, el){
          var n = el && el.previousElementSibling;
          if (n && (!sel || (n.matches && n.matches(sel)))) out.push(n);
        });
        return __JQ(out);
      },
      filter: function(sel){
        var out = [];
        this.each(function(i, el){
          if (typeof sel === 'function') { if (sel.call(el, i, el)) out.push(el); }
          else if (el && el.matches && el.matches(sel)) out.push(el);
        });
        return __JQ(out);
      },
      is: function(sel){
        for (var i = 0; i < this.length; i++) {
          var el = this[i];
          if (typeof sel === 'string' && el && el.matches) { try { if (el.matches(sel)) return true; } catch(e){} }
          else if (el === sel) return true;
        }
        return false;
      },
      text: function(val){
        if (val === undefined) return this[0] ? (this[0].textContent || '') : '';
        return this.each(function(_, el){ if (el) el.textContent = String(val); });
      },
      html: function(val){
        if (val === undefined) return this[0] ? (this[0].innerHTML || '') : '';
        return this.each(function(_, el){ if (el) el.innerHTML = String(val); });
      },
      val: function(val){
        if (val === undefined) return this[0] && 'value' in this[0] ? this[0].value : undefined;
        return this.each(function(_, el){ if (el && 'value' in el) el.value = val; });
      },
      empty: function(){ return this.each(function(_, el){ if (el) el.innerHTML = ''; }); },
      remove: function(){ return this.each(function(_, el){ if (el && el.parentNode) el.parentNode.removeChild(el); }); },
      append: function(){
        var args = Array.prototype.slice.call(arguments);
        return this.each(function(i, el){
          if (!el || !el.appendChild) return;
          args.forEach(function(a){
            var ns = __toNodes(a);
            ns.forEach(function(n){ el.appendChild(i === 0 ? n : n.cloneNode(true)); });
          });
        });
      },
      prepend: function(){
        var args = Array.prototype.slice.call(arguments);
        return this.each(function(i, el){
          if (!el || !el.insertBefore) return;
          var ref = el.firstChild;
          args.forEach(function(a){
            var ns = __toNodes(a);
            ns.forEach(function(n){ el.insertBefore(i === 0 ? n : n.cloneNode(true), ref); });
          });
        });
      },
      appendTo: function(target){ __JQ(target).append(this); return this; },
      attr: function(name, val){
        if (typeof name === 'object' && name) {
          var self = this;
          Object.keys(name).forEach(function(k){ self.attr(k, name[k]); });
          return this;
        }
        if (val === undefined) return this[0] && this[0].getAttribute ? this[0].getAttribute(name) : undefined;
        return this.each(function(_, el){
          if (!el || !el.setAttribute) return;
          if (val === null) el.removeAttribute(name);
          else el.setAttribute(name, String(val));
        });
      },
      removeAttr: function(name){
        var names = __splitWs(name);
        return this.each(function(_, el){
          if (!el || !el.removeAttribute) return;
          names.forEach(function(n){ el.removeAttribute(n); });
        });
      },
      prop: function(name, val){
        if (val === undefined) return this[0] ? this[0][name] : undefined;
        return this.each(function(_, el){ if (el) el[name] = val; });
      },
      data: function(key, val){
        if (key === undefined) {
          var el0 = this[0];
          return el0 && el0.dataset ? Object.assign({}, el0.dataset) : {};
        }
        var attrName = 'data-' + __toKebab(key);
        if (val === undefined) return this[0] && this[0].getAttribute ? this[0].getAttribute(attrName) : undefined;
        return this.each(function(_, el){
          if (!el) return;
          if (el.setAttribute) el.setAttribute(attrName, String(val));
        });
      },
      addClass: function(cls){
        var list = __splitWs(cls);
        return this.each(function(_, el){
          if (!el || !el.classList) return;
          list.forEach(function(c){ el.classList.add(c); });
        });
      },
      removeClass: function(cls){
        var list = __splitWs(cls);
        return this.each(function(_, el){
          if (!el || !el.classList) return;
          if (!list.length) el.className = '';
          else list.forEach(function(c){ el.classList.remove(c); });
        });
      },
      toggleClass: function(cls, force){
        var list = __splitWs(cls);
        return this.each(function(_, el){
          if (!el || !el.classList) return;
          list.forEach(function(c){
            if (force === undefined) el.classList.toggle(c);
            else el.classList.toggle(c, !!force);
          });
        });
      },
      hasClass: function(cls){
        for (var i = 0; i < this.length; i++) {
          if (this[i] && this[i].classList && this[i].classList.contains(cls)) return true;
        }
        return false;
      },
      css: function(prop, val){
        if (typeof prop === 'object' && prop) {
          var self = this;
          Object.keys(prop).forEach(function(k){ self.css(k, prop[k]); });
          return this;
        }
        if (val === undefined) {
          if (!this[0]) return '';
          try { return window.getComputedStyle(this[0]).getPropertyValue(__toKebab(prop)); } catch(e){ return ''; }
        }
        var cName = __toCamel(prop);
        return this.each(function(_, el){
          if (!el || !el.style) return;
          el.style[cName] = (val === null || val === undefined) ? '' : String(val);
        });
      },
      show: function(){ return this.each(function(_, el){ if (el && el.style) el.style.display = el.dataset && el.dataset.tdPrevDisp ? el.dataset.tdPrevDisp : ''; }); },
      hide: function(){
        return this.each(function(_, el){
          if (!el || !el.style) return;
          if (el.style.display && el.style.display !== 'none' && el.dataset) el.dataset.tdPrevDisp = el.style.display;
          el.style.display = 'none';
        });
      },
      toggle: function(force){
        return this.each(function(_, el){
          if (!el || !el.style) return;
          var show = force !== undefined ? !!force : (window.getComputedStyle(el).display === 'none');
          el.style.display = show ? '' : 'none';
        });
      },
      on: function(events, selector, handler){
        if (typeof selector === 'function') { handler = selector; selector = null; }
        if (typeof handler !== 'function') return this;
        var evList = __splitWs(events);
        return this.each(function(_, el){
          if (!el || !el.addEventListener) return;
          el.__tdJqEv = el.__tdJqEv || [];
          evList.forEach(function(raw){
            var evName = raw.split('.')[0];
            if (!evName) return;
            var wrapped = function(ev){
              if (selector) {
                var target = ev.target && ev.target.closest ? ev.target.closest(selector) : null;
                if (!target || (el.contains && !el.contains(target) && el !== document && el !== window)) return;
                handler.call(target, ev);
              } else {
                handler.call(el, ev);
              }
            };
            el.__tdJqEv.push({ raw: raw, evName: evName, orig: handler, wrapped: wrapped });
            el.addEventListener(evName, wrapped);
          });
        });
      },
      off: function(events, handler){
        var evList = events ? __splitWs(events) : null;
        return this.each(function(_, el){
          if (!el || !el.__tdJqEv) return;
          el.__tdJqEv = el.__tdJqEv.filter(function(item){
            var matchEv = !evList || evList.some(function(raw){ return item.raw === raw || item.evName === raw; });
            var matchFn = !handler || item.orig === handler;
            if (matchEv && matchFn) {
              try { el.removeEventListener(item.evName, item.wrapped); } catch(e){}
              return false;
            }
            return true;
          });
        });
      },
      one: function(events, selector, handler){
        if (typeof selector === 'function') { handler = selector; selector = null; }
        var self = this;
        var onceFn = function(ev){ self.off(events, onceFn); return handler.call(this, ev); };
        return this.on(events, selector, onceFn);
      },
      trigger: function(evName){
        return this.each(function(_, el){
          if (!el || !el.dispatchEvent) return;
          try { el.dispatchEvent(new Event(evName, { bubbles: true, cancelable: true })); } catch(e){}
        });
      },
      width: function(){ return this[0] && this[0].getBoundingClientRect ? this[0].getBoundingClientRect().width : 0; },
      height: function(){ return this[0] && this[0].getBoundingClientRect ? this[0].getBoundingClientRect().height : 0; },
      outerWidth: function(){ return this.width(); },
      outerHeight: function(){ return this.height(); }
    };
    ['click','change','input','submit','focus','blur','keydown','keyup','mouseenter','mouseleave'].forEach(function(ev){
      __JQ.prototype[ev] = function(fn){ return typeof fn === 'function' ? this.on(ev, fn) : this.trigger(ev); };
    });
    __JQ.fn = __JQ.prototype;
    __JQ.each = function(obj, cb){
      if (!obj) return obj;
      if (Array.isArray(obj) || typeof obj.length === 'number') {
        for (var i = 0; i < obj.length; i++) if (cb.call(obj[i], i, obj[i]) === false) break;
      } else {
        Object.keys(obj).forEach(function(k){ cb.call(obj[k], k, obj[k]); });
      }
      return obj;
    };
    __JQ.map = function(arr, cb){ return Array.prototype.map.call(arr || [], cb); };
    __JQ.extend = function(){
      var target = arguments[0] || {};
      for (var i = 1; i < arguments.length; i++) {
        var src = arguments[i];
        if (!src || typeof src !== 'object') continue;
        Object.keys(src).forEach(function(k){ target[k] = src[k]; });
      }
      return target;
    };
    __JQ.trim = function(s){ return String(s == null ? '' : s).trim(); };
    __JQ.isArray = Array.isArray;
    __JQ.isFunction = function(fn){ return typeof fn === 'function'; };
    window.$ = __JQ;
    window.jQuery = __JQ;
  }
})();<\/script>`;
}

function prepareEmbedDocHtml(rawDoc, mvuData, floorId, highlights, embedMeta = null) {
  const shim = `${buildMvuShimScript(mvuData, floorId, embedMeta)}${buildFavBridgeScript(highlights)}`;
  const doc = String(rawDoc || '');
  if (/<head\b[^>]*>/i.test(doc)) {
    return doc.replace(/<head\b[^>]*>/i, (m) => `${m}${shim}`);
  }
  if (/<html\b[^>]*>/i.test(doc)) {
    return doc.replace(/<html\b[^>]*>/i, (m) => `${m}<head>${shim}</head>`);
  }
  return `<!DOCTYPE html><html><head><meta charset='utf-8'>${shim}</head><body>${doc}</body></html>`;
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

function restoreEmbeddedHtmlDocs(html, embeds, mvuData, floorId, highlights, embedMeta = null) {
  if (!Array.isArray(embeds) || embeds.length === 0) return html;
  return String(html || '').replace(/(?:<p>\s*)?TDEMBEDSLOT(\d+)END(?:\s*<\/p>)?/gi, (m, idxStr) => {
    const doc = embeds[Number(idxStr)];
    if (!doc) return '';
    const prepared = prepareEmbedDocHtml(doc, mvuData, floorId, highlights, embedMeta);
    return `<iframe class='td-fav-embed-frame' sandbox='allow-scripts allow-forms allow-modals' referrerpolicy='no-referrer' srcdoc="${escapeHtml(prepared)}"></iframe>`;
  });
}

function applyIdempotentJsonPatch(mvuData, rawText) {
  const src = String(rawText || '');
  if (!src || !/<json_patch\b/i.test(src)) return mvuData;

  let base = mvuData && typeof mvuData === 'object'
    ? JSON.parse(JSON.stringify(mvuData))
    : { initialized_lorebooks: {}, stat_data: {} };
  if (!base.stat_data || typeof base.stat_data !== 'object') {
    base.stat_data = {};
  }

  const patchRe = /<json_patch\b[^>]*>([\s\S]*?)<\/json_patch>/gi;
  let match;
  while ((match = patchRe.exec(src)) !== null) {
    let body = String(match[1] || '').trim();
    body = body.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
    if (!body) continue;
    let ops = null;
    try {
      ops = JSON.parse(body);
    } catch (e) {
      continue;
    }
    if (!Array.isArray(ops)) continue;

    ops.forEach((op) => {
      if (!op || op.op !== 'replace' || typeof op.path !== 'string') return;
      const rawPath = op.path.replace(/^\/+/, '');
      if (!rawPath) return;
      const segs = rawPath.split('/').map((s) => s.replace(/~1/g, '/').replace(/~0/g, '~'));
      if (segs[0] === 'stat_data' && segs.length > 1) segs.shift();

      let cur = base.stat_data;
      for (let i = 0; i < segs.length - 1; i++) {
        const k = segs[i];
        if (cur[k] === null || cur[k] === undefined || typeof cur[k] !== 'object') {
          cur[k] = {};
        }
        cur = cur[k];
      }
      const last = segs[segs.length - 1];
      const existing = cur[last];
      if (
        Array.isArray(existing)
        && existing.length === 2
        && typeof existing[1] === 'string'
        && !Array.isArray(op.value)
      ) {
        existing[0] = op.value;
      } else {
        cur[last] = op.value;
      }
    });
  }
  return base;
}

function getEffectiveMvuDataForFav(fav) {
  let base = null;
  if (fav?.mvuSnapshot && typeof fav.mvuSnapshot === 'object') {
    base = fav.mvuSnapshot;
  } else {
    const meta = getCurrentChatMeta();
    if (fav && meta.chatId && fav.chatId === meta.chatId && typeof fav.floorId === 'number') {
      base = captureFloorMvuSnapshot(fav.floorId);
    }
  }
  if (fav?.content && /<json_patch\b/i.test(fav.content)) {
    return applyIdempotentJsonPatch(base, fav.content);
  }
  return base;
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
    const charName = fav?.charName || '';
    const charId = fav?.charId || '';
    const meta = getCurrentChatMeta();

    if (mvuData) text = resolveMvuMacrosInText(text, mvuData);
    if (hasTH('substitudeMacros')) {
      try { text = callTH('substitudeMacros', text); } catch (e) {}
    }

    const inSameChar = !!(charId && meta.charId === charId) || (!charId && (!charName || meta.charName === charName));
    if (inSameChar && hasTH('formatAsTavernRegexedString')) {
      try {
        const opt = charName ? { character_name: charName } : {};
        text = callTH('formatAsTavernRegexedString', text, source, 'display', opt);
      } catch (e) {
        try { text = callTH('formatAsTavernRegexedString', text, source, 'display', {}); } catch (err2) {}
      }
    } else if (hasTH('getTavernRegexes')) {
      const mergedRegexes = [];
      try { mergedRegexes.push(...(callTH('getTavernRegexes', { type: 'global' }) || [])); } catch (e) {}
      try { mergedRegexes.push(...(callTH('getTavernRegexes', { type: 'preset', name: 'in_use' }) || [])); } catch (e) {}
      if (charId || charName) {
        try {
          mergedRegexes.push(...(callTH('getTavernRegexes', { type: 'character', name: charId || charName }) || []));
        } catch (e) {
          if (charId && charName && charId !== charName) {
            try {
              mergedRegexes.push(...(callTH('getTavernRegexes', { type: 'character', name: charName }) || []));
            } catch (e2) {}
          }
        }
      }
      text = applyRegexListToText(text, mergedRegexes, source);
    } else if (hasTH('formatAsDisplayedMessage')) {
      try {
        return {
          html: callTH('formatAsDisplayedMessage', String(rawText || ''), { message_id: 'last' }),
          embeds: [],
          mvuData,
        };
      } catch (e) {}
    }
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
  return { html, embeds: extracted.embeds, mvuData };
}

function buildPreviewSrcdoc(rawText, fav = null) {
  const { html, embeds, mvuData } = applyTavernBeautifyForPreview(rawText, fav);
  const highlights = Array.isArray(fav?.highlights) ? fav.highlights : [];
  let userName = fav?.userName || '';
  if (!userName) {
    try { userName = String(getST()?.name1 || '').trim(); } catch (e) {}
  }
  const embedMeta = {
    userName,
    speaker: fav?.speaker || '',
    role: fav?.role || 'assistant',
    message: String(rawText || ''),
  };
  const safeBody = restoreEmbeddedHtmlDocs(sanitizeRenderHtml(html), embeds, mvuData, fav?.floorId, highlights, embedMeta);
  const bridgeScript = buildFavBridgeScript(highlights);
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
</style>${bridgeScript}</head><body>${safeBody}</body></html>`;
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
  const resolvedFloorId = (typeof floorId === 'number' && !Number.isNaN(floorId)) ? floorId : null;
  const isMsg = kind === 'message';
  const mvuSnapshot = (isMsg && resolvedFloorId !== null) ? captureFloorMvuSnapshot(resolvedFloorId) : null;
  const renderedCache = isMsg ? captureRenderedCache(cleanText, role, ctxMeta.charName || '', mvuSnapshot) : '';
  let userName = '';
  try { userName = String(getST()?.name1 || '').trim(); } catch (e) {}
  const fav = {
    id: genId(),
    kind: isMsg ? 'message' : 'highlight',
    title: String(title || '').trim(),
    content: cleanText,
    ...(mvuSnapshot ? { mvuSnapshot } : {}),
    ...(renderedCache ? { renderedCache } : {}),
    highlights: [],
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

function onPreviewIframeMessage(ev) {
  const data = ev?.data;
  if (!data || data.source !== 'td-fav-preview') return;
  const pc = state.previewCtx;
  if (!pc || pc.type !== 'favDetail') return;
  if (data.type === 'err') {
    const errEl = uiCtx.getPreviewLayer()?.querySelector("[data-role='fav-embed-err']");
    const msg = String(data.message || '').trim();
    if (errEl && msg) {
      errEl.textContent = `美化脚本运行异常：${msg}`;
      errEl.style.display = 'block';
    }
    return;
  }
  if (data.type !== 'sel') return;
  const txt = String(data.text || '').trim().slice(0, 500);
  pc.selectedText = txt;
  const btn = uiCtx.getPreviewLayer()?.querySelector("[data-action='fav-add-highlight']");
  if (btn) {
    btn.classList.toggle('warn', !!txt);
    btn.textContent = txt ? `高亮选中 (${txt.length}字)` : '+ 高亮词句';
  }
}

export function initSelectionQuickBar() {
  if (selListenersBound) return;
  selListenersBound = true;
  document.addEventListener('selectionchange', onDocSelectionChange);
  document.addEventListener('scroll', onDocScrollHideSel, true);
  window.addEventListener('message', onPreviewIframeMessage);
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
  window.removeEventListener('message', onPreviewIframeMessage);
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

  const categories = getNoteCategories();
  const catMgrOpen = !!m.catMgrOpen;

  const draftTagChips = categories.map((t) => (
    `<button type='button' class='td-chip sm ${draftTag === t ? 'active' : ''}' data-action='note-pick-draft-tag' data-tag='${escapeHtml(t)}'>${escapeHtml(t)}</button>`
  )).join('');

  const filterTagChips = categories.map((t) => (
    `<button type='button' class='td-chip sm ${tagFilter === t ? 'active' : ''}' data-action='note-set-tag-filter' data-tag='${escapeHtml(t)}'>${escapeHtml(t)}</button>`
  )).join('');

  const catMgrHtml = catMgrOpen ? `
    <div class='td-note-cat-mgr'>
      <div style='display:flex;gap:6px;align-items:center;'>
        <input class='td-input' id='td-note-cat-new-input' type='text' placeholder='新分类名称（回车添加）...' style='flex:1;height:28px;font-size:12px;border-radius:8px;' />
        <button type='button' class='td-btn sm primary' data-action='note-cat-add' style='height:28px;'>${ICONS.plus} 添加</button>
        <button type='button' class='td-btn sm' data-action='note-cat-reset' style='height:28px;' title='恢复默认分类'>默认</button>
      </div>
      <div class='td-note-cat-list'>
        ${categories.length > 0
          ? categories.map((t) => `
              <span class='td-note-cat-chip'>
                <span class='td-note-cat-name'>${escapeHtml(t)}</span>
                <button type='button' class='td-note-cat-op' data-action='note-cat-rename' data-tag='${escapeHtml(t)}' title='重命名'>${ICONS.edit}</button>
                <button type='button' class='td-note-cat-op del' data-action='note-cat-del' data-tag='${escapeHtml(t)}' title='删除分类'>×</button>
              </span>`).join('')
          : `<span style='font-size:11.5px;color:var(--td-text-dim);'>暂无自定义分类，请在上方添加</span>`}
      </div>
    </div>` : '';

  const rowsHtml = filtered.map((it) => {
    const isEditing = m.editingId === it.id;
    const metaText = [it.charName || '', formatTime(it.updatedAt || it.createdAt)].filter(Boolean).join(' · ');
    if (isEditing) {
      const editTags = categories.includes(m.editTag) || !m.editTag ? categories : [m.editTag, ...categories];
      return `
        <div class='td-mgr-row is-active'>
          <div class='td-filter-bar' style='gap:4px;'>
            ${editTags.map((t) => `<button type='button' class='td-chip sm ${m.editTag === t ? 'active' : ''}' data-action='note-pick-edit-tag' data-tag='${escapeHtml(t)}'>${escapeHtml(t)}</button>`).join('')}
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
          <button type='button' class='td-chip sm ${catMgrOpen ? 'active' : ''}' data-action='note-toggle-cat-mgr' style='margin-left:auto;'>${ICONS.sliders} 管理分类</button>
        </div>
        ${catMgrHtml}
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

      const effectiveMvu = viewMode === 'render' ? getEffectiveMvuDataForFav(fav) : fav.mvuSnapshot;
      const bodyViewHtml = viewMode === 'render'
        ? `<iframe class='td-regex-render-frame' sandbox='allow-scripts allow-forms allow-modals' referrerpolicy='no-referrer' srcdoc="${escapeHtml(buildPreviewSrcdoc(fav.content, fav))}" style='min-height:220px;'></iframe>`
        : `<textarea class='td-textarea td-scroll' readonly style='flex:1;min-height:220px;font-size:12.5px;'>${escapeHtml(fav.content)}</textarea>`;
      const hlList = Array.isArray(fav.highlights) ? fav.highlights.filter(Boolean) : [];
      const curSel = String(pc.selectedText || '').trim();
      const hlBarHtml = viewMode === 'render'
        ? `
          <div class='td-fav-hl-bar'>
            <button type='button' class='td-btn xs ${curSel ? 'warn' : ''}' data-action='fav-add-highlight'>${curSel ? `高亮选中 (${curSel.length}字)` : '+ 高亮词句'}</button>
            ${hlList.length > 0 ? `<span class='td-src-badge'>已高亮 ${hlList.length} 处</span>` : `<span style='font-size:11px;color:var(--td-text-dim);'>选中正文文字后点此高亮</span>`}
          </div>
          ${hlList.length > 0 ? `
            <div class='td-fav-hl-chips td-scroll'>
              ${hlList.map((txt, idx) => `
                <span class='td-fav-hl-chip'>
                  <button type='button' class='td-fav-hl-txt' data-action='fav-copy-highlight' data-idx='${idx}' title='点击复制：${escapeHtml(txt)}'>${escapeHtml(txt)}</button>
                  <button type='button' class='td-fav-hl-del' data-action='fav-del-highlight' data-idx='${idx}' title='移除此高亮'>×</button>
                </span>`).join('')}
            </div>` : ''}`
        : '';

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
              ${fav.mvuSnapshot ? `<span class='td-meta-tag'>含 MVU 快照</span>` : (fav.kind === 'message' ? `<span class='td-meta-tag'>无 MVU 快照</span>` : '')}
              <span class='td-meta-tag'>${escapeHtml(formatTime(fav.createdAt))}</span>
            </div>
            <div class='td-pv-seg' style='align-self:flex-start;'>
              <button type='button' class='td-pv-seg-btn ${viewMode === 'render' ? 'active' : ''}' data-action='fav-detail-mode' data-mode='render'>渲染预览</button>
              <button type='button' class='td-pv-seg-btn ${viewMode === 'raw' ? 'active' : ''}' data-action='fav-detail-mode' data-mode='raw'>原文${hasExtra ? '(含附加块)' : ''}</button>
            </div>
            ${hlBarHtml}
            <div class='td-attr-warn-banner' data-role='fav-embed-err' style='display:none;padding:5px 8px;font-size:11.5px;'></div>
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
            ${fav.kind === 'message' ? `
              <details class='td-attr-diff-box'>
                <summary class='td-attr-diff-head'>
                  <span>MVU 快照数据${effectiveMvu?.stat_data ? '（含 stat_data）' : '（空）'}</span>
                  ${canJump ? `<button type='button' class='td-btn xs' data-action='fav-refresh-mvu'>刷新快照</button>` : ''}
                </summary>
                <div style='padding:6px 8px;border-top:1px solid var(--td-border);'>
                  <div class='td-code-block td-scroll' style='max-height:180px;overflow-y:auto;'>${escapeHtml(effectiveMvu ? JSON.stringify(effectiveMvu.stat_data ?? effectiveMvu, null, 2) : '（未捕获到 MVU 数据）')}</div>
                </div>
              </details>` : ''}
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
      if (jumpToChatFloor(floor)) {
        uiCtx.setPanelOpen(false, true);
      }
      return true;
    }

    if (state.previewCtx?.type === 'favDetail') {
      const pc = state.previewCtx;
      const fav = ensureFavoritesStore().find((x) => x.id === pc.favId);
      if (!fav) return false;
      if (action === 'fav-detail-mode') {
        pc.viewMode = actionEl.getAttribute('data-mode') || 'raw';
        pc.selectedText = '';
        uiCtx.renderPreviewModal();
        return true;
      }
      if (action === 'fav-add-highlight') {
        const pushHighlight = (rawPhrase) => {
          const phrase = String(rawPhrase || '').trim();
          if (!phrase) return;
          fav.highlights = Array.isArray(fav.highlights) ? fav.highlights : [];
          if (!fav.highlights.includes(phrase)) {
            fav.highlights.unshift(phrase);
            saveStore(state.store);
            notify('success', '已高亮并保存该词句');
          } else {
            notify('info', '该词句已在高亮列表中');
          }
          pc.selectedText = '';
          uiCtx.renderPreviewModal();
        };
        if (pc.selectedText && pc.selectedText.trim()) {
          pushHighlight(pc.selectedText);
        } else {
          openPrompt({
            title: '手动高亮词句',
            placeholder: '粘贴或输入要高亮的词句...',
            defaultValue: '',
            confirmText: '高亮',
            onConfirm: pushHighlight,
          });
        }
        return true;
      }
      if (action === 'fav-copy-highlight') {
        const idx = Number(actionEl.getAttribute('data-idx'));
        const txt = Array.isArray(fav.highlights) ? fav.highlights[idx] : '';
        if (txt) {
          copyToClipboard(txt).then(() => notify('success', '已复制高亮词句')).catch(() => notify('error', '复制失败'));
        }
        return true;
      }
      if (action === 'fav-del-highlight') {
        const idx = Number(actionEl.getAttribute('data-idx'));
        if (Array.isArray(fav.highlights) && idx >= 0 && idx < fav.highlights.length) {
          fav.highlights.splice(idx, 1);
          saveStore(state.store);
          uiCtx.renderPreviewModal();
          notify('info', '已移除高亮');
        }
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
      if (action === 'fav-refresh-mvu') {
        e.preventDefault();
        e.stopPropagation();
        if (typeof fav.floorId === 'number' && !Number.isNaN(fav.floorId)) {
          const fresh = captureFloorMvuSnapshot(fav.floorId);
          if (fresh) {
            fav.mvuSnapshot = fresh;
            fav.renderedCache = captureRenderedCache(fav.content, fav.role, fav.charName || '', fresh);
            saveStore(state.store);
            uiCtx.renderPreviewModal();
            notify('success', `已刷新楼层 #${fav.floorId} 的 MVU 快照`);
          } else {
            notify('warning', `未读取到楼层 #${fav.floorId} 的 MVU 数据`);
          }
        }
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
      if (action === 'note-toggle-cat-mgr') {
        m.catMgrOpen = !m.catMgrOpen;
        uiCtx.renderModal();
        if (m.catMgrOpen) modalLayerEl?.querySelector('#td-note-cat-new-input')?.focus();
        return true;
      }
      if (action === 'note-cat-add') {
        const inp = modalLayerEl?.querySelector('#td-note-cat-new-input');
        const name = (inp?.value || '').trim();
        if (!name) {
          notify('warning', '请输入分类名称');
          inp?.focus();
          return true;
        }
        const cats = getNoteCategories();
        if (cats.includes(name)) {
          notify('info', `分类「${name}」已存在`);
          return true;
        }
        saveNoteCategories([...cats, name]);
        uiCtx.renderModal();
        modalLayerEl?.querySelector('#td-note-cat-new-input')?.focus();
        notify('success', `已添加分类「${name}」`);
        return true;
      }
      if (action === 'note-cat-rename') {
        const oldTag = actionEl.getAttribute('data-tag') || '';
        if (!oldTag) return true;
        openPrompt({
          title: `重命名分类 · ${oldTag}`,
          placeholder: '请输入新分类名称',
          defaultValue: oldTag,
          confirmText: '保存',
          onConfirm: (rawName) => {
            const newTag = String(rawName || '').trim();
            if (!newTag || newTag === oldTag) return;
            const cats = getNoteCategories().map((c) => (c === oldTag ? newTag : c));
            saveNoteCategories(cats);
            ensureNotesStore().forEach((n) => {
              if (n && n.tag === oldTag) n.tag = newTag;
            });
            if (m.draftTag === oldTag) m.draftTag = newTag;
            if (m.tagFilter === oldTag) m.tagFilter = newTag;
            if (m.editTag === oldTag) m.editTag = newTag;
            saveStore(state.store);
            uiCtx.renderModal();
            notify('success', `已将分类重命名为「${newTag}」`);
          },
        });
        return true;
      }
      if (action === 'note-cat-del') {
        const tag = actionEl.getAttribute('data-tag') || '';
        if (!tag) return true;
        const usedCnt = ensureNotesStore().filter((n) => n && n.tag === tag).length;
        openConfirm({
          title: '删除分类确认',
          message: usedCnt > 0
            ? `确定要删除分类「${tag}」吗？已有 ${usedCnt} 条笔记使用该分类，删除后这些笔记将变为未分类（内容不会丢失）。`
            : `确定要删除分类「${tag}」吗？`,
          confirmText: '确认删除',
          onConfirm: () => {
            saveNoteCategories(getNoteCategories().filter((c) => c !== tag));
            if (usedCnt > 0) {
              ensureNotesStore().forEach((n) => {
                if (n && n.tag === tag) n.tag = '';
              });
            }
            if (m.draftTag === tag) m.draftTag = '';
            if (m.tagFilter === tag) m.tagFilter = 'all';
            if (m.editTag === tag) m.editTag = '';
            saveStore(state.store);
            uiCtx.renderModal();
            notify('info', `已删除分类「${tag}」`);
          },
        });
        return true;
      }
      if (action === 'note-cat-reset') {
        saveNoteCategories(DEFAULT_NOTE_TAGS.slice());
        uiCtx.renderModal();
        notify('success', '已恢复默认笔记分类');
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
