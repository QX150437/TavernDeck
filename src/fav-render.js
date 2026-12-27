import {
  escapeHtml, formatTime, genId, getST, getTH, hasTH, callTH,
  notify, downloadTextFile,
} from './utils.js';
import { state, saveStore } from './store.js';
import { isInActiveChat } from './worldbook-manager.js';

const EXTRA_BLOCK_RE = /<(think|thinking|thought|UpdateVariable|status|status_bar|statusbar|state|mini_theater|theater|剧场|小剧场|状态栏|details)\b[^>]*>[\s\S]*?<\/\1>/gi;

export const HL_COLORS = [
  { id: 'yellow', label: '荧光黄', bg: 'rgba(250, 204, 21, 0.48)', swatch: '#facc15' },
  { id: 'green', label: '薄荷绿', bg: 'rgba(52, 211, 153, 0.42)', swatch: '#34d399' },
  { id: 'blue', label: '天空蓝', bg: 'rgba(56, 189, 248, 0.42)', swatch: '#38bdf8' },
  { id: 'pink', label: '樱花粉', bg: 'rgba(244, 114, 182, 0.42)', swatch: '#f472b6' },
  { id: 'purple', label: '星云紫', bg: 'rgba(167, 139, 250, 0.44)', swatch: '#a78bfa' },
];
export const HL_COLOR_MAP = Object.fromEntries(HL_COLORS.map((c) => [c.id, c.bg]));

export function getPreviewFontSize() {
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

export function getNormalizedHighlights(fav) {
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

export function getNormalizedAnnotations(fav) {
  return Array.isArray(fav?.annotations) ? fav.annotations.map(normalizeAnnotationItem).filter(Boolean) : [];
}

export function getCurrentChatMeta() {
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

export function extractCleanBody(raw) {
  const src = String(raw || '');
  if (!src) return '';
  return src.replace(EXTRA_BLOCK_RE, '').replace(/\n{3,}/g, '\n\n').trim();
}

export function hasExtraBlocks(raw) {
  const src = String(raw || '');
  if (!src) return false;
  EXTRA_BLOCK_RE.lastIndex = 0;
  return EXTRA_BLOCK_RE.test(src);
}

function escapeJsonForScript(obj) {
  return JSON.stringify(obj ?? null).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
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

export function captureFloorMvuSnapshot(floorId) {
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

export function captureRenderedCache(rawText, role, charName, mvuData) {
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

export function parseMergedFavSegments(fav) {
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

export function buildPreviewSrcdoc(rawText, fav = null, opts = {}) {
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

export function makeDefaultBodyRuleName(startTag, endTag) {
  const s = String(startTag || '').trim();
  const e = String(endTag || '').trim();
  if (s && e) return `${s}…${e}`.slice(0, 20);
  return (s || e || '规则').slice(0, 20);
}

export function getFavBodyExtractConfig() {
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

export function saveFavBodyExtractConfig(cfg) {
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

export function extractBodyWithRules(rawText, tagCfg) {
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

export function buildPlainTextPreviewSrcdoc(plainText, fav = null, opts = {}) {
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

export function exportFavoritesArchive(items, format, titleLabel = '收藏夹故事档案') {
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
