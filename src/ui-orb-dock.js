import { escapeHtml, notify } from './utils.js';
import { state, saveStore } from './store.js';
import { ICONS, openConfirm, openPrompt } from './ui-common.js';

const ORB_DOCK_BTN_ID = 'td-orb-dock-btn';
const ORB_DOCK_POPUP_ID = 'td-orb-dock-popup';
const ORB_DOCK_HIDDEN_CLS = 'td-orb-docked-hidden';
const ORB_DOCK_ATTR = 'data-td-orb-docked';
const ORB_PICK_HUD_ID = 'td-orb-pick-hud';
const ORB_PICK_HL_ID = 'td-orb-pick-highlight';
const ROOT_PICKING_CLS = 'is-orb-picking';

const DOCK_ICON_SVG = "<svg viewBox='0 0 24 24' fill='none' stroke='currentColor' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'><path d='M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z'/><polyline points='3.27 6.96 12 12.01 20.73 6.96'/><line x1='12' y1='22.08' x2='12' y2='12'/></svg>";

const EXCLUDED_CORE_IDS = new Set([
  'tavern-deck-root',
  'sheld',
  'chat',
  'send_form',
  'rightSendForm',
  'leftSendForm',
  'send_but',
  'send_textarea',
  'top-bar',
  'top-settings-holder',
  'left-nav-panel',
  'right-nav-panel',
  'character_popup',
  'qr--bar',
  'dialogue_popup',
  'shadow_popup',
  'toast-container',
  ORB_DOCK_BTN_ID,
  ORB_DOCK_POPUP_ID,
  ORB_PICK_HUD_ID,
  ORB_PICK_HL_ID,
  'td-qr-more-btn',
  'td-qr-overflow-popup',
]);

let dockObserver = null;
let dockSyncTimer = null;
let dockPopupOpen = false;
let docClickBound = false;
let resizeBound = false;
let pickModeActive = false;
let pickLastEl = null;
let lastScanCandidates = [];
let tempShownIds = new Set();
let renderAssistCb = null;
let qrSyncCb = null;

export function registerOrbDockAssistRenderer(fn) {
  renderAssistCb = typeof fn === 'function' ? fn : null;
}

export function registerOrbDockQrSync(fn) {
  qrSyncCb = typeof fn === 'function' ? fn : null;
}

function genDockId() {
  return `od_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

export function normalizeOrbDockConfig(raw) {
  const cfg = (raw && typeof raw === 'object') ? raw : {};
  const position = ['qrMore', 'standalone', 'hidden'].includes(cfg.position) ? cfg.position : 'qrMore';
  const items = [];
  const seen = new Set();
  if (Array.isArray(cfg.items)) {
    cfg.items.forEach((it) => {
      if (!it || typeof it !== 'object') return;
      const selector = String(it.selector || '').trim();
      const domId = String(it.domId || '').trim();
      if (!selector && !domId) return;
      const dedupeKey = domId ? `#${domId}` : selector;
      if (seen.has(dedupeKey)) return;
      seen.add(dedupeKey);
      items.push({
        id: String(it.id || genDockId()),
        label: String(it.label || domId || selector).trim().slice(0, 48),
        selector,
        domId,
        tag: String(it.tag || '').trim().toLowerCase(),
        iconHint: String(it.iconHint || '').trim().slice(0, 4),
      });
    });
  }
  return {
    enabled: !!cfg.enabled,
    position,
    showBadge: cfg.showBadge !== false,
    keepOpenOnFire: !!cfg.keepOpenOnFire,
    items,
  };
}

export function getOrbDockConfig() {
  return normalizeOrbDockConfig(state.store?.settings?.orbDock);
}

function saveOrbDockConfig(next) {
  state.store.settings.orbDock = normalizeOrbDockConfig(next);
  saveStore(state.store);
}

function cssEsc(val) {
  try {
    if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') {
      return CSS.escape(String(val));
    }
  } catch (e) {}
  return String(val).replace(/([!"#$%&'()*+,.\/:;<=>?@[\\\]^`{|}~])/g, '\\$1');
}

function isInsideOwnRoot(el) {
  if (!el || typeof el.closest !== 'function') return false;
  return !!el.closest(`#tavern-deck-root, #${ORB_DOCK_BTN_ID}, #${ORB_DOCK_POPUP_ID}, #${ORB_PICK_HUD_ID}, #${ORB_PICK_HL_ID}, #td-qr-more-btn, #td-qr-overflow-popup`);
}

function isCoreForbiddenEl(el) {
  if (!el || el.nodeType !== 1) return true;
  if (el === document.documentElement || el === document.body) return true;
  if (isInsideOwnRoot(el)) return true;
  if (el.id && EXCLUDED_CORE_IDS.has(el.id)) return true;
  if (el.closest?.('#toast-container, .toast-container')) return true;
  return false;
}

function generateElementSelector(el) {
  if (!el || el.nodeType !== 1) return '';
  if (el.id) {
    const idSel = `#${cssEsc(el.id)}`;
    try {
      if (document.querySelectorAll(idSel).length === 1) return idSel;
    } catch (e) {}
  }

  const parts = [];
  let cur = el;
  let depth = 0;
  while (cur && cur.nodeType === 1 && cur !== document.body && cur !== document.documentElement && depth < 6) {
    if (cur.id) {
      const anchored = `#${cssEsc(cur.id)}${parts.length ? ` > ${parts.join(' > ')}` : ''}`;
      try {
        if (document.querySelectorAll(anchored).length === 1) return anchored;
      } catch (e) {}
    }
    let part = cur.tagName.toLowerCase();
    const stableClasses = Array.from(cur.classList || [])
      .filter((c) => c && c !== ORB_DOCK_HIDDEN_CLS && !/^(active|open|is-|has-|hover|focus)/i.test(c))
      .slice(0, 2);
    if (stableClasses.length > 0) {
      part += stableClasses.map((c) => `.${cssEsc(c)}`).join('');
    }
    const parent = cur.parentElement;
    if (parent) {
      const siblings = Array.from(parent.children).filter((s) => s.tagName === cur.tagName);
      if (siblings.length > 1) {
        const idx = siblings.indexOf(cur) + 1;
        part += `:nth-of-type(${idx})`;
      }
    }
    parts.unshift(part);
    const full = parts.join(' > ');
    try {
      if (document.querySelectorAll(full).length === 1) return full;
    } catch (e) {}
    cur = parent;
    depth++;
  }
  return parts.join(' > ');
}

function deriveElementLabel(el) {
  if (!el) return '悬浮球';
  const raw = el.getAttribute('aria-label')
    || el.getAttribute('title')
    || el.getAttribute('data-tooltip')
    || el.querySelector?.('img')?.getAttribute('alt')
    || '';
  const cleaned = String(raw).replace(/\s+/g, ' ').trim();
  if (cleaned) return cleaned.slice(0, 24);
  const txt = String(el.textContent || '').replace(/\s+/g, ' ').trim();
  if (txt && txt.length <= 16) return txt;
  if (el.id) return el.id.replace(/[_-]+/g, ' ').trim().slice(0, 24);
  const firstCls = Array.from(el.classList || []).find((c) => c && c !== ORB_DOCK_HIDDEN_CLS);
  if (firstCls) return firstCls.replace(/[_-]+/g, ' ').trim().slice(0, 24);
  return `悬浮球 (${el.tagName.toLowerCase()})`;
}

function deriveElementIconHint(el) {
  if (!el) return '●';
  const txt = String(el.textContent || '').replace(/\s+/g, '').trim();
  if (txt && txt.length <= 2) return txt;
  return '●';
}

function resolveDockedElement(item) {
  if (!item || typeof document === 'undefined') return null;
  let el = null;
  if (item.domId) {
    el = document.getElementById(item.domId);
    if (el && !isCoreForbiddenEl(el)) return el;
  }
  if (item.selector) {
    try {
      el = document.querySelector(item.selector);
      if (el && !isCoreForbiddenEl(el)) return el;
    } catch (e) {}
  }
  return null;
}

const ORB_DOCK_FIRING_CLS = 'td-orb-docked-firing';

function setElDockedHidden(el, hidden, itemId) {
  if (!el) return;
  if (hidden) {
    el.classList.remove(ORB_DOCK_FIRING_CLS);
    el.classList.add(ORB_DOCK_HIDDEN_CLS);
    el.setAttribute(ORB_DOCK_ATTR, itemId || '1');
  } else {
    el.classList.remove(ORB_DOCK_HIDDEN_CLS);
    el.classList.remove(ORB_DOCK_FIRING_CLS);
    if (el.getAttribute(ORB_DOCK_ATTR) === itemId || !itemId) {
      el.removeAttribute(ORB_DOCK_ATTR);
    }
  }
}

function clearAllDockedHiddenEffects() {
  if (typeof document === 'undefined') return;
  document.querySelectorAll(`.${ORB_DOCK_HIDDEN_CLS}, .${ORB_DOCK_FIRING_CLS}`).forEach((el) => {
    el.classList.remove(ORB_DOCK_HIDDEN_CLS, ORB_DOCK_FIRING_CLS);
    el.removeAttribute(ORB_DOCK_ATTR);
  });
}

function resolveInteractiveTarget(el) {
  if (!el || el.nodeType !== 1) return el;
  const tag = el.tagName;
  if (tag === 'BUTTON' || tag === 'A' || tag === 'INPUT' || el.getAttribute('role') === 'button') {
    return el;
  }
  const inner = el.querySelector("button, a, [role='button'], [onclick], [tabindex]:not([tabindex='-1'])");
  if (inner && inner.nodeType === 1) {
    return inner;
  }
  return el;
}

function getDockButtonAnchor() {
  if (typeof document === 'undefined') return { parent: null, beforeEl: null };
  const qrMore = document.getElementById('td-qr-more-btn');
  if (qrMore && qrMore.parentElement) {
    return { parent: qrMore.parentElement, beforeEl: qrMore };
  }
  const sendBut = document.getElementById('send_but');
  if (sendBut && sendBut.parentElement) {
    return { parent: sendBut.parentElement, beforeEl: sendBut };
  }
  const rightForm = document.getElementById('rightSendForm');
  if (rightForm) {
    return { parent: rightForm, beforeEl: rightForm.firstElementChild || null };
  }
  return { parent: null, beforeEl: null };
}

function removeDockBtn() {
  document.getElementById(ORB_DOCK_BTN_ID)?.remove();
}

function closeDockPopup() {
  dockPopupOpen = false;
  const popup = typeof document !== 'undefined' ? document.getElementById(ORB_DOCK_POPUP_ID) : null;
  if (popup) {
    popup.classList.remove('is-open');
    popup.innerHTML = '';
  }
  document.getElementById(ORB_DOCK_BTN_ID)?.classList.remove('is-open');
}

function positionDockPopup() {
  const popup = typeof document !== 'undefined' ? document.getElementById(ORB_DOCK_POPUP_ID) : null;
  if (!popup || !dockPopupOpen) return;
  const anchor = document.getElementById(ORB_DOCK_BTN_ID) || document.getElementById('send_but') || document.getElementById('send_form');
  const vw = window.innerWidth || 1200;
  const vh = window.innerHeight || 800;
  const pw = Math.min(320, vw - 16);
  popup.style.width = `${pw}px`;
  popup.style.maxHeight = `${Math.min(320, Math.max(160, Math.round(vh * 0.48)))}px`;

  if (!anchor) {
    popup.style.left = `${Math.round((vw - pw) / 2)}px`;
    popup.style.bottom = '72px';
    popup.style.top = 'auto';
    return;
  }
  const rect = anchor.getBoundingClientRect();
  const left = Math.max(8, Math.min(vw - pw - 8, Math.round(rect.right - pw)));
  const bottomPx = Math.max(8, Math.round(vh - rect.top + 10));
  popup.style.left = `${left}px`;
  popup.style.bottom = `${bottomPx}px`;
  popup.style.top = 'auto';
}

export function getDockedOrbViewItems() {
  const cfg = getOrbDockConfig();
  return cfg.items.map((it) => {
    const el = resolveDockedElement(it);
    return {
      id: it.id,
      label: it.label,
      selector: it.selector,
      iconHint: it.iconHint || '●',
      connected: !!el,
      tempShown: tempShownIds.has(it.id),
    };
  });
}

export function getDockedOrbsForQrMore() {
  const cfg = getOrbDockConfig();
  if (!cfg.enabled || cfg.position !== 'qrMore' || cfg.items.length === 0) return [];
  return getDockedOrbViewItems();
}

export function fireDockedOrb(itemId) {
  const cfg = getOrbDockConfig();
  const item = cfg.items.find((x) => x.id === itemId);
  if (!item) return false;
  const el = resolveDockedElement(item);
  if (!el) {
    notify('warning', `未在当前界面找到「${item.label}」对应的悬浮球`);
    return false;
  }
  if (!cfg.keepOpenOnFire && dockPopupOpen) closeDockPopup();

  // 延迟到当前点击冒泡结束后再派发，避免与收纳弹窗的关闭/外部点击监听冲突
  setTimeout(() => {
    const curEl = resolveDockedElement(item);
    if (!curEl) return;
    const wasHidden = curEl.classList.contains(ORB_DOCK_HIDDEN_CLS);
    if (wasHidden) {
      curEl.classList.remove(ORB_DOCK_HIDDEN_CLS);
      curEl.classList.add(ORB_DOCK_FIRING_CLS);
    }

    const target = resolveInteractiveTarget(curEl);
    const rect = (target || curEl).getBoundingClientRect();
    const cx = Math.round(rect.left + Math.max(1, rect.width) / 2);
    const cy = Math.round(rect.top + Math.max(1, rect.height) / 2);
    const baseEvt = {
      bubbles: true,
      cancelable: true,
      composed: true,
      view: window,
      clientX: cx,
      clientY: cy,
      button: 0,
      buttons: 1,
    };
    const upEvt = { ...baseEvt, buttons: 0 };

    const safeDispatch = (node, ev) => {
      if (!node) return;
      try { node.dispatchEvent(ev); } catch (e) {}
    };

    if (typeof PointerEvent === 'function') {
      safeDispatch(target, new PointerEvent('pointerdown', { ...baseEvt, pointerId: 1, pointerType: 'mouse', isPrimary: true }));
    }
    safeDispatch(target, new MouseEvent('mousedown', baseEvt));
    if (typeof PointerEvent === 'function') {
      safeDispatch(target, new PointerEvent('pointerup', { ...upEvt, pointerId: 1, pointerType: 'mouse', isPrimary: true }));
    }
    safeDispatch(target, new MouseEvent('mouseup', upEvt));
    try {
      if (typeof target.click === 'function') target.click();
      else safeDispatch(target, new MouseEvent('click', upEvt));
    } catch (e) {
      safeDispatch(curEl, new MouseEvent('click', upEvt));
    }

    if (wasHidden) {
      setTimeout(() => {
        if (!tempShownIds.has(item.id) && curEl.classList.contains(ORB_DOCK_FIRING_CLS)) {
          curEl.classList.remove(ORB_DOCK_FIRING_CLS);
          curEl.classList.add(ORB_DOCK_HIDDEN_CLS);
        }
      }, 220);
    }
  }, 16);

  return true;
}

export function toggleTempShowDockedOrb(itemId) {
  if (!itemId) return false;
  if (tempShownIds.has(itemId)) tempShownIds.delete(itemId);
  else tempShownIds.add(itemId);
  syncOrbDockDom();
  if (renderAssistCb) renderAssistCb();
  return true;
}

export function releaseDockedOrb(itemId) {
  const cfg = getOrbDockConfig();
  const target = cfg.items.find((x) => x.id === itemId);
  if (!target) return false;
  const el = resolveDockedElement(target);
  if (el) setElDockedHidden(el, false, itemId);
  tempShownIds.delete(itemId);
  cfg.items = cfg.items.filter((x) => x.id !== itemId);
  saveOrbDockConfig(cfg);
  syncOrbDockDom();
  if (renderAssistCb) renderAssistCb();
  notify('info', `已放回悬浮球「${target.label}」`);
  return true;
}

function buildDockPopupHtml() {
  const items = getDockedOrbViewItems();
  const rowsHtml = items.length === 0
    ? "<div class='td-qr-pop-empty'>暂无已收纳的悬浮球</div>"
    : items.map((it) => `
      <div class='td-qr-pop-row'>
        <button type='button' class='td-qr-pop-item ${it.connected ? '' : 'is-disconnected'}' data-td-od-pop='fire' data-id='${escapeHtml(it.id)}' title='${escapeHtml(it.label)}'>
          <span class='td-orb-dock-dot ${it.connected ? (it.tempShown ? 'is-temp' : 'is-ok') : ''}'></span>
          <span>${escapeHtml(it.label)}</span>
        </button>
        <button type='button' class='td-qr-pop-pin ${it.tempShown ? 'is-pinned' : ''}' data-td-od-pop='temp' data-id='${escapeHtml(it.id)}' title='${it.tempShown ? '重新收纳' : '临时显现'}'>${it.tempShown ? '📥' : '👁'}</button>
        <button type='button' class='td-qr-pop-pin' data-td-od-pop='release' data-id='${escapeHtml(it.id)}' title='放回原位'>↗</button>
      </div>`).join('');
  return `
    <div class='td-qr-pop-head'>
      <span class='td-qr-pop-title'>已收纳悬浮球 (${items.length})</span>
      <button type='button' class='td-qr-pop-close' data-td-od-pop='close' title='关闭'>${ICONS.close}</button>
    </div>
    <div class='td-qr-pop-list td-scroll'>${rowsHtml}</div>`;
}

function ensureDockPopupEl() {
  let popup = typeof document !== 'undefined' ? document.getElementById(ORB_DOCK_POPUP_ID) : null;
  if (popup) return popup;
  const host = document.getElementById('tavern-deck-root') || document.body;
  popup = document.createElement('div');
  popup.id = ORB_DOCK_POPUP_ID;
  popup.className = 'td-qr-pop';
  const preventBlur = (ev) => { ev.preventDefault(); };
  popup.addEventListener('mousedown', preventBlur);
  popup.addEventListener('pointerdown', preventBlur);
  popup.addEventListener('click', (ev) => {
    const actEl = ev.target.closest?.('[data-td-od-pop]');
    if (!actEl) return;
    ev.preventDefault();
    ev.stopPropagation();
    const act = actEl.getAttribute('data-td-od-pop');
    const id = actEl.getAttribute('data-id') || '';
    if (act === 'close') { closeDockPopup(); return; }
    if (act === 'fire') { fireDockedOrb(id); return; }
    if (act === 'temp') {
      toggleTempShowDockedOrb(id);
      if (dockPopupOpen) {
        popup.innerHTML = buildDockPopupHtml();
        positionDockPopup();
      }
      return;
    }
    if (act === 'release') {
      releaseDockedOrb(id);
      const nextItems = getDockedOrbViewItems();
      if (nextItems.length === 0) closeDockPopup();
      else {
        popup.innerHTML = buildDockPopupHtml();
        positionDockPopup();
      }
    }
  });
  host.appendChild(popup);
  return popup;
}

function toggleDockPopup() {
  if (dockPopupOpen) { closeDockPopup(); return; }
  const items = getDockedOrbViewItems();
  if (items.length === 0) return;
  dockPopupOpen = true;
  document.getElementById(ORB_DOCK_BTN_ID)?.classList.add('is-open');
  const popup = ensureDockPopupEl();
  popup.innerHTML = buildDockPopupHtml();
  popup.classList.add('is-open');
  positionDockPopup();
}

function ensureAndMountDockBtn(cfg, count) {
  const { parent, beforeEl } = getDockButtonAnchor();
  if (!parent) return null;
  let btn = document.getElementById(ORB_DOCK_BTN_ID);
  if (!btn) {
    btn = document.createElement('button');
    btn.id = ORB_DOCK_BTN_ID;
    btn.type = 'button';
    btn.className = 'td-qr-sendbar-btn td-orb-dock-sendbar-btn';
    const keepFocus = (ev) => { ev.preventDefault(); ev.stopPropagation(); };
    btn.addEventListener('pointerdown', keepFocus);
    btn.addEventListener('mousedown', keepFocus);
    btn.addEventListener('click', (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      toggleDockPopup();
    });
  }
  btn.classList.toggle('is-open', dockPopupOpen);
  btn.title = `已收纳的 ${count} 个悬浮球`;
  btn.innerHTML = `${DOCK_ICON_SVG}${cfg.showBadge ? `<span class='td-qr-more-badge'>${count > 99 ? '99+' : count}</span>` : ''}`;

  if (beforeEl && beforeEl.parentElement === parent) {
    if (btn.parentElement !== parent || btn.nextElementSibling !== beforeEl) {
      parent.insertBefore(btn, beforeEl);
    }
  } else if (btn.parentElement !== parent) {
    parent.appendChild(btn);
  }
  return btn;
}

export function syncOrbDockDom() {
  if (typeof document === 'undefined') return;
  const cfg = getOrbDockConfig();

  // 先清理旧标记，再按当前配置重新应用
  clearAllDockedHiddenEffects();

  if (cfg.enabled && cfg.items.length > 0) {
    cfg.items.forEach((it) => {
      if (tempShownIds.has(it.id)) return;
      const el = resolveDockedElement(it);
      if (el) setElDockedHidden(el, true, it.id);
    });
  }

  if (cfg.enabled && cfg.position === 'standalone' && cfg.items.length > 0) {
    ensureAndMountDockBtn(cfg, cfg.items.length);
    if (dockPopupOpen) {
      const popup = document.getElementById(ORB_DOCK_POPUP_ID);
      if (popup) {
        popup.innerHTML = buildDockPopupHtml();
        positionDockPopup();
      }
    }
  } else {
    removeDockBtn();
    if (dockPopupOpen) closeDockPopup();
  }

  if (qrSyncCb) qrSyncCb();
}

function scheduleOrbDockSync() {
  if (dockSyncTimer) clearTimeout(dockSyncTimer);
  dockSyncTimer = setTimeout(() => {
    dockSyncTimer = null;
    syncOrbDockDom();
  }, 180);
}

function onDocPointerDown(ev) {
  if (!dockPopupOpen) return;
  const popup = document.getElementById(ORB_DOCK_POPUP_ID);
  const btn = document.getElementById(ORB_DOCK_BTN_ID);
  if ((popup && popup.contains(ev.target)) || (btn && btn.contains(ev.target))) return;
  closeDockPopup();
}

// ===== 手动点选屏幕悬浮球模式 =====
function resolvePickCandidate(rawEl) {
  if (!rawEl || rawEl.nodeType !== 1) return null;
  if (isCoreForbiddenEl(rawEl)) return null;

  let cur = rawEl;
  let compactFallback = null;
  let depth = 0;

  while (cur && cur.nodeType === 1 && cur !== document.body && cur !== document.documentElement && depth < 10) {
    if (isCoreForbiddenEl(cur)) break;
    const rect = cur.getBoundingClientRect();
    const isCompact = rect.width >= 16 && rect.width <= 180 && rect.height >= 16 && rect.height <= 180;
    const cs = window.getComputedStyle(cur);
    if (cs.position === 'fixed' || cs.position === 'sticky') {
      if (isCompact) return cur;
      if (rect.width <= 320 && rect.height <= 320) return cur;
      break;
    }
    if (!compactFallback && isCompact && (cur.id || cur.tagName === 'BUTTON' || cur.getAttribute('role') === 'button' || cs.position === 'absolute')) {
      compactFallback = cur;
    }
    cur = cur.parentElement;
    depth++;
  }

  if (compactFallback) return compactFallback;
  const rawRect = rawEl.getBoundingClientRect();
  if (rawRect.width <= 260 && rawRect.height <= 260 && rawRect.width >= 12 && rawRect.height >= 12) {
    return rawEl;
  }
  return null;
}

function updatePickHighlight(el) {
  const hl = document.getElementById(ORB_PICK_HL_ID);
  if (!hl) return;
  if (!el) {
    hl.style.display = 'none';
    pickLastEl = null;
    return;
  }
  pickLastEl = el;
  const r = el.getBoundingClientRect();
  hl.style.display = 'block';
  hl.style.left = `${Math.round(r.left - 3)}px`;
  hl.style.top = `${Math.round(r.top - 3)}px`;
  hl.style.width = `${Math.round(r.width + 6)}px`;
  hl.style.height = `${Math.round(r.height + 6)}px`;
  const tagTxt = `${deriveElementLabel(el)} (${Math.round(r.width)}×${Math.round(r.height)})`;
  hl.setAttribute('data-label', tagTxt);
}

function addDockedItemFromElement(el) {
  if (!el || isCoreForbiddenEl(el)) {
    notify('warning', '该元素不可收纳（已排除酒馆核心界面与 TavernDeck 自身）');
    return false;
  }
  const domId = el.id || '';
  const selector = generateElementSelector(el);
  if (!domId && !selector) {
    notify('warning', '未能生成有效的元素选择器');
    return false;
  }
  const cfg = getOrbDockConfig();
  const exists = cfg.items.some((it) => (domId && it.domId === domId) || (selector && it.selector === selector));
  if (exists) {
    notify('info', '该悬浮球已在收纳列表中');
    return false;
  }
  const label = deriveElementLabel(el);
  cfg.items.push({
    id: genDockId(),
    label,
    selector,
    domId,
    tag: el.tagName.toLowerCase(),
    iconHint: deriveElementIconHint(el),
  });
  cfg.enabled = true;
  saveOrbDockConfig(cfg);
  syncOrbDockDom();
  notify('success', `已收纳「${label}」`);
  return true;
}

function onPickPointerMove(ev) {
  if (!pickModeActive) return;
  const raw = document.elementFromPoint(ev.clientX, ev.clientY);
  if (!raw || raw.closest?.(`#${ORB_PICK_HUD_ID}`)) {
    updatePickHighlight(null);
    return;
  }
  const cand = resolvePickCandidate(raw);
  updatePickHighlight(cand);
}

function onPickClick(ev) {
  if (!pickModeActive) return;
  if (ev.target?.closest?.(`#${ORB_PICK_HUD_ID}`)) return;
  ev.preventDefault();
  ev.stopPropagation();
  const raw = document.elementFromPoint(ev.clientX, ev.clientY) || ev.target;
  const cand = resolvePickCandidate(raw) || pickLastEl;
  if (!cand) {
    notify('warning', '未选中可收纳的悬浮球，请点准悬浮球位置（或点上方取消）');
    return;
  }
  addDockedItemFromElement(cand);
  exitPickMode();
  if (renderAssistCb) renderAssistCb();
}

function onPickKeyDown(ev) {
  if (pickModeActive && ev.key === 'Escape') {
    ev.preventDefault();
    ev.stopPropagation();
    exitPickMode();
    if (renderAssistCb) renderAssistCb();
  }
}

export function exitPickMode() {
  if (!pickModeActive) return;
  pickModeActive = false;
  pickLastEl = null;
  document.getElementById('tavern-deck-root')?.classList.remove(ROOT_PICKING_CLS);
  document.getElementById(ORB_PICK_HUD_ID)?.remove();
  document.getElementById(ORB_PICK_HL_ID)?.remove();
  document.removeEventListener('pointermove', onPickPointerMove, true);
  document.removeEventListener('click', onPickClick, true);
  document.removeEventListener('keydown', onPickKeyDown, true);
}

function enterPickMode() {
  if (pickModeActive || typeof document === 'undefined') return;
  pickModeActive = true;
  closeDockPopup();
  const root = document.getElementById('tavern-deck-root') || document.body;
  root.classList.add(ROOT_PICKING_CLS);

  const hl = document.createElement('div');
  hl.id = ORB_PICK_HL_ID;
  hl.style.display = 'none';
  root.appendChild(hl);

  const hud = document.createElement('div');
  hud.id = ORB_PICK_HUD_ID;
  hud.innerHTML = `
    <span class='td-orb-pick-hud-text'>请点击屏幕上要收纳的悬浮球（已自动排除 TavernDeck 自身）</span>
    <button type='button' class='td-btn xs primary' data-td-pick-cancel='1'>取消 (ESC)</button>
  `;
  hud.addEventListener('click', (ev) => {
    if (ev.target?.closest?.('[data-td-pick-cancel]')) {
      ev.preventDefault();
      ev.stopPropagation();
      exitPickMode();
      if (renderAssistCb) renderAssistCb();
    }
  });
  root.appendChild(hud);

  document.addEventListener('pointermove', onPickPointerMove, true);
  document.addEventListener('click', onPickClick, true);
  document.addEventListener('keydown', onPickKeyDown, true);
}

// ===== 自动扫描页面悬浮球 =====
export function scanCandidateOrbs() {
  if (typeof document === 'undefined') return [];
  const cfg = getOrbDockConfig();
  const dockedEls = new Set(cfg.items.map((it) => resolveDockedElement(it)).filter(Boolean));
  const dockedSels = new Set(cfg.items.map((it) => it.selector).filter(Boolean));
  const dockedIds = new Set(cfg.items.map((it) => it.domId).filter(Boolean));

  const found = [];
  const matchedSet = new Set();
  const nodes = document.querySelectorAll('body *');
  for (let i = 0; i < nodes.length; i++) {
    const el = nodes[i];
    if (!el || el.nodeType !== 1) continue;
    if (['SCRIPT', 'STYLE', 'LINK', 'META', 'SVG', 'PATH'].includes(el.tagName)) continue;
    if (isCoreForbiddenEl(el)) continue;
    if (dockedEls.has(el) || el.classList.contains(ORB_DOCK_HIDDEN_CLS)) continue;

    // 跳过已匹配候选的子元素
    let hasMatchedParent = false;
    let p = el.parentElement;
    while (p && p !== document.body) {
      if (matchedSet.has(p)) { hasMatchedParent = true; break; }
      p = p.parentElement;
    }
    if (hasMatchedParent) continue;

    const cs = window.getComputedStyle(el);
    if (cs.position !== 'fixed') continue;
    if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) === 0) continue;

    const r = el.getBoundingClientRect();
    if (r.width < 20 || r.height < 20 || r.width > 120 || r.height > 120) continue;

    const zVal = Number(cs.zIndex);
    const hasHighZ = Number.isFinite(zVal) && zVal >= 5;
    const isRound = parseFloat(cs.borderTopLeftRadius) >= Math.min(r.width, r.height) * 0.35;
    const isInteractive = el.tagName === 'BUTTON' || el.getAttribute('role') === 'button' || cs.cursor === 'pointer';
    if (!hasHighZ && !isRound && !isInteractive) continue;

    const domId = el.id || '';
    const selector = generateElementSelector(el);
    const alreadyDocked = (domId && dockedIds.has(domId)) || (selector && dockedSels.has(selector));
    matchedSet.add(el);
    found.push({
      key: `cand_${i}`,
      label: deriveElementLabel(el),
      domId,
      selector,
      tag: el.tagName.toLowerCase(),
      iconHint: deriveElementIconHint(el),
      sizeText: `${Math.round(r.width)}×${Math.round(r.height)}`,
      alreadyDocked,
    });
  }
  lastScanCandidates = found;
  return found;
}

export function initOrbDock() {
  if (typeof document === 'undefined') return;
  syncOrbDockDom();
  if (!docClickBound) {
    docClickBound = true;
    document.addEventListener('pointerdown', onDocPointerDown, true);
  }
  if (!resizeBound && typeof window !== 'undefined') {
    resizeBound = true;
    window.addEventListener('resize', positionDockPopup);
  }
  if (dockObserver) return;
  dockObserver = new MutationObserver((mutations) => {
    const cfg = getOrbDockConfig();
    if (!cfg.enabled || cfg.items.length === 0) return;
    let relevant = false;
    for (let i = 0; i < mutations.length; i++) {
      const m = mutations[i];
      if (!m.addedNodes?.length) continue;
      for (let j = 0; j < m.addedNodes.length; j++) {
        const n = m.addedNodes[j];
        if (n?.nodeType === 1 && !isInsideOwnRoot(n)) { relevant = true; break; }
      }
      if (relevant) break;
    }
    if (relevant) scheduleOrbDockSync();
  });
  if (document.body) dockObserver.observe(document.body, { childList: true, subtree: false });
}

export function destroyOrbDock() {
  exitPickMode();
  if (dockSyncTimer) { clearTimeout(dockSyncTimer); dockSyncTimer = null; }
  if (dockObserver) { dockObserver.disconnect(); dockObserver = null; }
  if (docClickBound && typeof document !== 'undefined') {
    document.removeEventListener('pointerdown', onDocPointerDown, true);
    docClickBound = false;
  }
  if (resizeBound && typeof window !== 'undefined') {
    window.removeEventListener('resize', positionDockPopup);
    resizeBound = false;
  }
  removeDockBtn();
  document.getElementById(ORB_DOCK_POPUP_ID)?.remove();
  clearAllDockedHiddenEffects();
}

// ===== 辅助中心渲染与事件处理 =====
function formatDockPosName(pos) {
  if (pos === 'standalone') return '独立按钮';
  if (pos === 'hidden') return '仅隐藏';
  return 'QR更多';
}

function formatDockBadgeText(cfg) {
  if (!cfg.enabled) return cfg.items.length > 0 ? `已停用 · ${cfg.items.length}` : '已关闭';
  return `${cfg.items.length} 个 · ${formatDockPosName(cfg.position)}`;
}

function buildDockedListHtml() {
  const items = getDockedOrbViewItems();
  if (items.length === 0) {
    return "<div class='td-group-empty'>暂未收纳悬浮球，可使用「手动点选收纳」或「扫描页面悬浮球」添加</div>";
  }
  return items.map((it) => `
    <div class='td-rule-prev-row' style='gap:5px;'>
      <span class='td-orb-dock-dot ${it.connected ? (it.tempShown ? 'is-temp' : 'is-ok') : ''}' title='${it.connected ? (it.tempShown ? '已临时显现' : '已收纳') : '未在当前页找到'}'></span>
      <div style='flex:1;min-width:0;display:flex;flex-direction:column;'>
        <span class='td-rule-prev-name' title='${escapeHtml(it.label)}'>${escapeHtml(it.label)}</span>
        <span style='font-size:10px;color:var(--td-text-dim);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;' title='${escapeHtml(it.selector)}'>${escapeHtml(it.selector)}</span>
      </div>
      <div style='display:flex;gap:3px;flex-shrink:0;'>
        <button type='button' class='td-btn xs' data-action='od-fire' data-id='${escapeHtml(it.id)}'>触发</button>
        <button type='button' class='td-btn xs ${it.tempShown ? 'primary' : ''}' data-action='od-temp-show' data-id='${escapeHtml(it.id)}'>${it.tempShown ? '收起' : '显现'}</button>
        <button type='button' class='td-btn xs' data-action='od-rename' data-id='${escapeHtml(it.id)}'>改名</button>
        <button type='button' class='td-btn xs warn' data-action='od-release' data-id='${escapeHtml(it.id)}'>放回</button>
      </div>
    </div>`).join('');
}

function buildCandidatesListHtml() {
  if (!lastScanCandidates || lastScanCandidates.length === 0) return '';
  return `
    <div class='td-field' style='gap:4px;padding-top:4px;border-top:1px dashed var(--td-border);'>
      <div style='display:flex;align-items:center;justify-content:space-between;gap:6px;'>
        <span class='td-label' style='font-size:11.5px;'>扫描到的候选悬浮球 (${lastScanCandidates.length})</span>
        <button type='button' class='td-btn xs' data-action='od-clear-scan'>收起</button>
      </div>
      <div class='td-rule-prev-list td-scroll' style='max-height:160px;'>
        ${lastScanCandidates.map((c) => `
          <div class='td-rule-prev-row' style='gap:5px;'>
            <div style='flex:1;min-width:0;display:flex;flex-direction:column;'>
              <span class='td-rule-prev-name' title='${escapeHtml(c.label)}'>${escapeHtml(c.label)} <span style='font-size:10px;color:var(--td-text-dim);'>(${escapeHtml(c.sizeText)})</span></span>
              <span style='font-size:10px;color:var(--td-text-dim);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;' title='${escapeHtml(c.selector)}'>${escapeHtml(c.selector)}</span>
            </div>
            <button type='button' class='td-btn xs ${c.alreadyDocked ? '' : 'primary'}' data-action='od-add-cand' data-key='${escapeHtml(c.key)}' ${c.alreadyDocked ? 'disabled' : ''}>${c.alreadyDocked ? '已收纳' : '收纳'}</button>
          </div>`).join('')}
      </div>
    </div>`;
}

export function renderAssistOrbDockSectionHtml(m) {
  const cfg = getOrbDockConfig();
  return `
    <details class='td-storage-card td-storage-module' ${m.secOrbDockOpen ? 'open' : ''}>
      <summary class='td-storage-card-head td-storage-module-head' data-action='assist-toggle-sec' data-sec='secOrbDockOpen'>
        <span class='td-storage-module-title'>悬浮球收纳</span>
        <span class='td-mode-tag ${cfg.enabled ? 'ok' : 'is-ignored'}' data-role='assist-od-badge'>${escapeHtml(formatDockBadgeText(cfg))}</span>
      </summary>
      <div class='td-storage-module-body'>
        <div class='td-setting-row'>
          <div>
            <div class='td-setting-title'>启用其他插件悬浮球收纳</div>
            <div class='td-setting-desc'>收纳酒馆界面上其他插件的悬浮球（自动排除 TavernDeck 自身悬浮球）</div>
          </div>
          <button type='button' class='td-switch ${cfg.enabled ? 'on' : ''}' data-action='od-toggle-enable'></button>
        </div>

        <div class='td-size-box' style='gap:8px;'>
          <div class='td-field' style='gap:4px;'>
            <span class='td-label' style='font-size:11.5px;'>收纳入口位置</span>
            <select class='td-select' data-action='od-change-pos'>
              <option value='qrMore' ${cfg.position === 'qrMore' ? 'selected' : ''}>并入 QR 栏「更多快捷回复」弹窗（分区显示）</option>
              <option value='standalone' ${cfg.position === 'standalone' ? 'selected' : ''}>发送按钮左侧独立收纳按钮</option>
              <option value='hidden' ${cfg.position === 'hidden' ? 'selected' : ''}>仅收纳隐藏（在本面板中触发或放回）</option>
            </select>
          </div>

          <div style='display:flex;flex-wrap:wrap;gap:8px 14px;font-size:12px;'>
            <label style='display:inline-flex;align-items:center;gap:5px;'>
              <input type='checkbox' class='td-checkbox sm' data-action='od-toggle-badge' ${cfg.showBadge ? 'checked' : ''} />
              <span>独立按钮显示数量角标</span>
            </label>
            <label style='display:inline-flex;align-items:center;gap:5px;'>
              <input type='checkbox' class='td-checkbox sm' data-action='od-toggle-keep-open' ${cfg.keepOpenOnFire ? 'checked' : ''} />
              <span>触发悬浮球后保持收纳弹窗展开</span>
            </label>
          </div>

          <div class='td-dual-btn-row'>
            <button type='button' class='td-btn sm primary' data-action='od-start-pick'>手动点选收纳</button>
            <button type='button' class='td-btn sm' data-action='od-scan'>${ICONS.refresh} 扫描页面悬浮球</button>
          </div>

          <div class='td-field' style='gap:4px;'>
            <div style='display:flex;align-items:center;justify-content:space-between;gap:6px;'>
              <span class='td-label' style='font-size:11.5px;'>已收纳列表 (${cfg.items.length})</span>
              ${cfg.items.length > 0 ? `<button type='button' class='td-btn xs warn' data-action='od-release-all'>全部放回</button>` : ''}
            </div>
            <div class='td-rule-prev-list td-scroll' data-role='od-items-list' style='max-height:190px;'>${buildDockedListHtml()}</div>
          </div>

          <div data-role='od-cand-wrap'>${buildCandidatesListHtml()}</div>
        </div>
      </div>
    </details>`;
}

export function handleOrbDockAssistClick(e, actionEl, action) {
  if (!action.startsWith('od-')) return false;
  const cfg = getOrbDockConfig();

  if (action === 'od-toggle-enable') {
    cfg.enabled = !cfg.enabled;
    saveOrbDockConfig(cfg);
    syncOrbDockDom();
    if (renderAssistCb) renderAssistCb();
    notify('info', cfg.enabled ? '已启用悬浮球收纳' : '已停用悬浮球收纳，所有悬浮球已临时恢复显示');
    return true;
  }
  if (action === 'od-toggle-badge') {
    cfg.showBadge = !!actionEl.checked;
    saveOrbDockConfig(cfg);
    syncOrbDockDom();
    return true;
  }
  if (action === 'od-toggle-keep-open') {
    cfg.keepOpenOnFire = !!actionEl.checked;
    saveOrbDockConfig(cfg);
    return true;
  }
  if (action === 'od-start-pick') {
    enterPickMode();
    return true;
  }
  if (action === 'od-scan') {
    const list = scanCandidateOrbs();
    if (renderAssistCb) renderAssistCb();
    if (list.length === 0) notify('info', '未扫描到明显的固定定位悬浮球，可尝试「手动点选收纳」');
    else notify('success', `扫描到 ${list.length} 个候选悬浮球`);
    return true;
  }
  if (action === 'od-clear-scan') {
    lastScanCandidates = [];
    if (renderAssistCb) renderAssistCb();
    return true;
  }
  if (action === 'od-add-cand') {
    const key = actionEl.getAttribute('data-key');
    const cand = lastScanCandidates.find((c) => c.key === key);
    if (!cand) return true;
    const exists = cfg.items.some((it) => (cand.domId && it.domId === cand.domId) || (cand.selector && it.selector === cand.selector));
    if (!exists) {
      cfg.items.push({
        id: genDockId(),
        label: cand.label,
        selector: cand.selector,
        domId: cand.domId,
        tag: cand.tag,
        iconHint: cand.iconHint,
      });
      cfg.enabled = true;
      cand.alreadyDocked = true;
      saveOrbDockConfig(cfg);
      syncOrbDockDom();
      notify('success', `已收纳「${cand.label}」`);
    }
    if (renderAssistCb) renderAssistCb();
    return true;
  }
  if (action === 'od-fire') {
    fireDockedOrb(actionEl.getAttribute('data-id') || '');
    return true;
  }
  if (action === 'od-temp-show') {
    toggleTempShowDockedOrb(actionEl.getAttribute('data-id') || '');
    return true;
  }
  if (action === 'od-rename') {
    const id = actionEl.getAttribute('data-id') || '';
    const item = cfg.items.find((x) => x.id === id);
    if (!item) return true;
    openPrompt({
      title: '重命名已收纳悬浮球',
      label: '显示名称',
      defaultValue: item.label,
      onConfirm: (val) => {
        const nextName = String(val || '').trim();
        if (!nextName) return;
        item.label = nextName.slice(0, 48);
        saveOrbDockConfig(cfg);
        syncOrbDockDom();
        if (renderAssistCb) renderAssistCb();
      },
    });
    return true;
  }
  if (action === 'od-release') {
    releaseDockedOrb(actionEl.getAttribute('data-id') || '');
    return true;
  }
  if (action === 'od-release-all') {
    openConfirm({
      title: '全部放回悬浮球',
      message: `确定放回当前收纳的全部 ${cfg.items.length} 个悬浮球并清空收纳列表吗？`,
      confirmText: '全部放回',
      danger: true,
      onConfirm: () => {
        tempShownIds.clear();
        clearAllDockedHiddenEffects();
        cfg.items = [];
        saveOrbDockConfig(cfg);
        syncOrbDockDom();
        if (renderAssistCb) renderAssistCb();
        notify('info', '已放回全部悬浮球');
      },
    });
    return true;
  }
  return false;
}

export function handleOrbDockAssistChange(e) {
  const el = e?.target?.closest?.("[data-action='od-change-pos']");
  if (!el) return false;
  const pos = ['qrMore', 'standalone', 'hidden'].includes(el.value) ? el.value : 'qrMore';
  const cfg = getOrbDockConfig();
  cfg.position = pos;
  saveOrbDockConfig(cfg);
  syncOrbDockDom();
  if (renderAssistCb) renderAssistCb();
  notify('info', `已切换收纳入口位置：${formatDockPosName(pos)}`);
  return true;
}
