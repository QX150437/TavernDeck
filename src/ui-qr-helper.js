import { escapeHtml, notify } from './utils.js';
import { state, saveStore } from './store.js';
import { ICONS } from './ui-common.js';

const QR_MORE_BTN_ID = 'td-qr-more-btn';
const QR_POPUP_ID = 'td-qr-overflow-popup';
const QR_HIDDEN_CLS = 'td-qr-hidden';
const QR_GROUP_EMPTY_CLS = 'td-qr-group-empty';
const QR_ALL_HIDDEN_CLS = 'td-qr-all-hidden';
const QR_STYLED_CLS = 'td-qr-styled';
const QR_COMPACT_ROW_CLS = 'td-qr-compact-row';

export const QR_MORE_ICONS = [
  {
    id: 'grid',
    name: '四格矩阵',
    svg: "<svg viewBox='0 0 24 24' fill='none' stroke='currentColor' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'><rect x='3' y='3' width='7' height='7' rx='2'/><rect x='14' y='3' width='7' height='7' rx='2'/><rect x='3' y='14' width='7' height='7' rx='2'/><rect x='14' y='14' width='7' height='7' rx='2'/></svg>",
  },
  {
    id: 'sparkles',
    name: '星光',
    svg: "<svg viewBox='0 0 24 24' fill='none' stroke='currentColor' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'><path d='M12 3l1.9 5.3L19 10.2l-5.1 1.9L12 17.4l-1.9-5.3L5 10.2l5.1-1.9L12 3z'/><path d='M19 16l.8 2.2L22 19l-2.2.8L19 22l-.8-2.2L16 19l2.2-.8L19 16z'/></svg>",
  },
  {
    id: 'layers',
    name: '堆叠卡片',
    svg: "<svg viewBox='0 0 24 24' fill='none' stroke='currentColor' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'><polygon points='12 2 2 7 12 12 22 7 12 2'/><polyline points='2 17 12 22 22 17'/><polyline points='2 12 12 17 22 12'/></svg>",
  },
  {
    id: 'bolt',
    name: '快捷闪电',
    svg: "<svg viewBox='0 0 24 24' fill='none' stroke='currentColor' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'><polygon points='13 2 3 14 12 14 11 22 21 10 12 10 13 2'/></svg>",
  },
  {
    id: 'dots',
    name: '圆圈三点',
    svg: "<svg viewBox='0 0 24 24' fill='none' stroke='currentColor' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'><circle cx='12' cy='12' r='9'/><circle cx='8' cy='12' r='1' fill='currentColor'/><circle cx='12' cy='12' r='1' fill='currentColor'/><circle cx='16' cy='12' r='1' fill='currentColor'/></svg>",
  },
  {
    id: 'sliders',
    name: '滑杆',
    svg: "<svg viewBox='0 0 24 24' fill='none' stroke='currentColor' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'><line x1='4' y1='6' x2='20' y2='6'/><circle cx='9' cy='6' r='2' fill='currentColor'/><line x1='4' y1='12' x2='20' y2='12'/><circle cx='15' cy='12' r='2' fill='currentColor'/><line x1='4' y1='18' x2='20' y2='18'/><circle cx='10' cy='18' r='2' fill='currentColor'/></svg>",
  },
  {
    id: 'command',
    name: '命令键',
    svg: "<svg viewBox='0 0 24 24' fill='none' stroke='currentColor' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'><path d='M18 3a3 3 0 0 0-3 3v12a3 3 0 0 0 3 3 3 3 0 0 0 3-3 3 3 0 0 0-3-3H6a3 3 0 0 0-3 3 3 3 0 0 0 3 3 3 3 0 0 0 3-3V6a3 3 0 0 0-3-3 3 3 0 0 0-3 3 3 3 0 0 0 3 3h12a3 3 0 0 0 3-3 3 3 0 0 0-3-3z'/></svg>",
  },
  {
    id: 'chevronUp',
    name: '上拉展开',
    svg: "<svg viewBox='0 0 24 24' fill='none' stroke='currentColor' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'><rect x='3' y='3' width='18' height='18' rx='5'/><polyline points='8 14 12 10 16 14'/></svg>",
  },
];

export const QR_BAR_THEMES = [
  { id: 'glass', name: '磨砂胶囊', desc: '毛玻璃圆角 · 细腻微光边框', swatch: 'linear-gradient(135deg, rgba(148,163,184,0.65), rgba(99,102,241,0.55))' },
  { id: 'outline', name: '极简描边', desc: '透明轻薄 · 细线轮廓高亮', swatch: 'linear-gradient(135deg, rgba(100,116,139,0.28), rgba(226,232,240,0.65))' },
  { id: 'soft', name: '柔和卡片', desc: '温润衬底 · 柔和层次微阴影', swatch: 'linear-gradient(135deg, #334155, #475569)' },
  { id: 'indigo', name: '靛紫微光', desc: '主题渐变 · 现代质感强调', swatch: 'linear-gradient(135deg, #6366f1, #8b5cf6)' },
  { id: 'parchment', name: '暖纸雅致', desc: '低饱和暖调 · 护眼阅读质感', swatch: 'linear-gradient(135deg, #e7d7bc, #b07d4f)' },
  { id: 'neon', name: '霓虹赛博', desc: '深邃底色 · 粉青双色描边', swatch: 'linear-gradient(135deg, #ec4899, #06b6d4)' },
];

let qrObserver = null;
let qrSyncTimer = null;
let qrApplying = false;
let qrPopupOpen = false;
let qrPopupSearch = '';
let qrAssistSearch = '';
let renderAssistCb = null;
let docClickBound = false;
let resizeBound = false;
let lastOverflowEntries = [];
let orbDockBridge = null;

export function registerQrAssistRenderer(fn) {
  renderAssistCb = typeof fn === 'function' ? fn : null;
}

export function registerQrOrbDockBridge(bridge) {
  orbDockBridge = (bridge && typeof bridge === 'object') ? bridge : null;
}

function getDockedOrbsForPopup() {
  try {
    const list = orbDockBridge?.getItems?.();
    return Array.isArray(list) ? list : [];
  } catch (e) {
    return [];
  }
}

export function getQrHelperConfig() {
  const raw = state.store?.settings?.qrHelper;
  const cfg = (raw && typeof raw === 'object') ? raw : {};
  const maxRaw = Number(cfg.maxVisible);
  const moreIcon = QR_MORE_ICONS.some((i) => i.id === cfg.moreIcon) ? cfg.moreIcon : 'grid';
  const theme = QR_BAR_THEMES.some((t) => t.id === cfg.theme) ? cfg.theme : 'glass';
  return {
    enabled: !!cfg.enabled,
    beautifyEnabled: !!cfg.beautifyEnabled,
    theme,
    compactRow: !!cfg.compactRow,
    moreIcon,
    showCountBadge: cfg.showCountBadge !== false,
    manualPin: !!cfg.manualPin,
    maxVisible: (!Number.isNaN(maxRaw) && maxRaw >= 0 && maxRaw <= 20) ? Math.round(maxRaw) : 4,
    keepOpenOnPick: !!cfg.keepOpenOnPick,
    pinnedLabels: Array.isArray(cfg.pinnedLabels)
      ? Array.from(new Set(cfg.pinnedLabels.map((s) => String(s || '').trim()).filter(Boolean)))
      : [],
    hiddenLabels: Array.isArray(cfg.hiddenLabels)
      ? Array.from(new Set(cfg.hiddenLabels.map((s) => String(s || '').trim()).filter(Boolean)))
      : [],
  };
}

function saveQrHelperConfig(next) {
  state.store.settings.qrHelper = {
    enabled: !!next.enabled,
    beautifyEnabled: !!next.beautifyEnabled,
    theme: QR_BAR_THEMES.some((t) => t.id === next.theme) ? next.theme : 'glass',
    compactRow: !!next.compactRow,
    moreIcon: QR_MORE_ICONS.some((i) => i.id === next.moreIcon) ? next.moreIcon : 'grid',
    showCountBadge: next.showCountBadge !== false,
    manualPin: !!next.manualPin,
    maxVisible: Math.max(0, Math.min(20, Math.round(Number(next.maxVisible) ?? 4))),
    keepOpenOnPick: !!next.keepOpenOnPick,
    pinnedLabels: Array.isArray(next.pinnedLabels)
      ? Array.from(new Set(next.pinnedLabels.map((s) => String(s || '').trim()).filter(Boolean)))
      : [],
    hiddenLabels: Array.isArray(next.hiddenLabels)
      ? Array.from(new Set(next.hiddenLabels.map((s) => String(s || '').trim()).filter(Boolean)))
      : [],
  };
  saveStore(state.store);
}

function getQrIconSvg(iconId) {
  return (QR_MORE_ICONS.find((i) => i.id === iconId) || QR_MORE_ICONS[0]).svg;
}

function getQrBarEl() {
  if (typeof document === 'undefined') return null;
  return document.getElementById('qr--bar') || document.querySelector('#send_form .qr--bar');
}

function getSendButtonAnchor() {
  if (typeof document === 'undefined') return { parent: null, beforeEl: null };
  const sendBut = document.getElementById('send_but');
  if (sendBut && sendBut.parentElement) {
    return { parent: sendBut.parentElement, beforeEl: sendBut };
  }
  const rightForm = document.getElementById('rightSendForm');
  if (rightForm) {
    return { parent: rightForm, beforeEl: rightForm.firstElementChild || null };
  }
  const qrBar = getQrBarEl();
  if (qrBar) {
    return { parent: qrBar, beforeEl: null };
  }
  return { parent: null, beforeEl: null };
}

function getQrButtonLabel(btn) {
  if (!btn) return '';
  return String(
    btn.querySelector('.qr--button-label')?.textContent
    || btn.getAttribute('title')
    || btn.getAttribute('aria-label')
    || btn.textContent
    || '',
  ).replace(/\s+/g, ' ').trim();
}

function setQrBtnHidden(btn, hidden) {
  if (!btn) return;
  if (hidden) {
    btn.classList.add(QR_HIDDEN_CLS);
    btn.setAttribute('data-td-qr-hidden', '1');
    if (btn.dataset.tdOrigDisplay === undefined) {
      btn.dataset.tdOrigDisplay = btn.style.getPropertyValue('display');
      btn.dataset.tdOrigDisplayPri = btn.style.getPropertyPriority('display');
    }
    btn.style.setProperty('display', 'none', 'important');
  } else {
    btn.classList.remove(QR_HIDDEN_CLS);
    btn.removeAttribute('data-td-qr-hidden');
    if (btn.dataset.tdOrigDisplay !== undefined) {
      if (btn.dataset.tdOrigDisplay) {
        btn.style.setProperty('display', btn.dataset.tdOrigDisplay, btn.dataset.tdOrigDisplayPri || '');
      } else {
        btn.style.removeProperty('display');
      }
      delete btn.dataset.tdOrigDisplay;
      delete btn.dataset.tdOrigDisplayPri;
    }
  }
}

function syncQrEmptyContainers(qrBar, visibleShownCount) {
  if (!qrBar) return;
  qrBar.querySelectorAll('.qr--buttons, .qr--set').forEach((container) => {
    const hasVisibleBtn = Array.from(container.querySelectorAll('.qr--button'))
      .some((b) => b && b.id !== QR_MORE_BTN_ID && !b.classList.contains(QR_HIDDEN_CLS));
    container.classList.toggle(QR_GROUP_EMPTY_CLS, !hasVisibleBtn);
  });
  qrBar.classList.toggle(QR_ALL_HIDDEN_CLS, visibleShownCount <= 0);
}

function clearQrEmptyContainers(qrBar) {
  if (!qrBar) return;
  qrBar.classList.remove(QR_ALL_HIDDEN_CLS);
  qrBar.querySelectorAll(`.${QR_GROUP_EMPTY_CLS}`).forEach((el) => el.classList.remove(QR_GROUP_EMPTY_CLS));
}

function collectQrButtons(qrBar) {
  if (!qrBar) return [];
  return Array.from(qrBar.querySelectorAll('.qr--button'))
    .filter((el) => el && el.id !== QR_MORE_BTN_ID && !el.closest(`#${QR_POPUP_ID}`));
}

export function scanCurrentQrLabels() {
  const qrBar = getQrBarEl();
  if (!qrBar) return [];
  const seen = new Set();
  const out = [];
  collectQrButtons(qrBar).forEach((btn) => {
    const label = getQrButtonLabel(btn);
    if (!label || seen.has(label)) return;
    seen.add(label);
    out.push(label);
  });
  return out;
}

function closeQrPopup() {
  qrPopupOpen = false;
  qrPopupSearch = '';
  const popup = typeof document !== 'undefined' ? document.getElementById(QR_POPUP_ID) : null;
  if (popup) {
    popup.classList.remove('is-open');
    popup.innerHTML = '';
  }
  const moreBtn = typeof document !== 'undefined' ? document.getElementById(QR_MORE_BTN_ID) : null;
  moreBtn?.classList.remove('is-open');
}

function positionQrPopup() {
  const popup = typeof document !== 'undefined' ? document.getElementById(QR_POPUP_ID) : null;
  if (!popup || !qrPopupOpen) return;
  const anchor = document.getElementById(QR_MORE_BTN_ID) || document.getElementById('send_but') || getQrBarEl() || document.getElementById('send_form');
  const vw = window.innerWidth || 1200;
  const vh = window.innerHeight || 800;
  const pw = Math.min(340, vw - 16);
  popup.style.width = `${pw}px`;
  popup.style.maxHeight = `${Math.min(360, Math.max(180, Math.round(vh * 0.52)))}px`;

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

function buildQrPopupListHtml() {
  const cfg = getQrHelperConfig();
  const q = qrPopupSearch.trim().toLowerCase();
  const shown = q
    ? lastOverflowEntries.filter((it) => it.label.toLowerCase().includes(q))
    : lastOverflowEntries;
  if (shown.length === 0) return "<div class='td-qr-pop-empty'>无匹配的快捷回复按钮</div>";
  return shown.map((it) => {
    const isPinned = cfg.pinnedLabels.includes(it.label);
    return `
      <div class='td-qr-pop-row'>
        <button type='button' class='td-qr-pop-item' data-td-qr-pop='fire' data-idx='${it.idx}' title='${escapeHtml(it.label)}'>${escapeHtml(it.label)}</button>
        <button type='button' class='td-qr-pop-pin ${isPinned ? 'is-pinned' : ''}' data-td-qr-pop='pin' data-label='${escapeHtml(it.label)}' title='${isPinned ? '移回更多' : '固定到 QR 栏常驻'}'>📌</button>
      </div>`;
  }).join('');
}

function buildQrPopupDockedOrbsHtml(dockedItems) {
  if (!dockedItems || dockedItems.length === 0) return '';
  return `
    ${lastOverflowEntries.length > 0 ? "<div class='td-qr-pop-divider'></div>" : ''}
    <div class='td-qr-pop-section-title'>已收纳悬浮球 (${dockedItems.length})</div>
    <div class='td-qr-pop-list td-scroll' style='max-height:160px;'>
      ${dockedItems.map((it) => `
        <div class='td-qr-pop-row'>
          <button type='button' class='td-qr-pop-item ${it.connected ? '' : 'is-disconnected'}' data-td-qr-pop='od-fire' data-id='${escapeHtml(it.id)}' title='${escapeHtml(it.label)}'>
            <span class='td-orb-dock-dot ${it.connected ? (it.tempShown ? 'is-temp' : 'is-ok') : ''}'></span>
            <span>${escapeHtml(it.label)}</span>
          </button>
          <button type='button' class='td-qr-pop-pin ${it.tempShown ? 'is-pinned' : ''}' data-td-qr-pop='od-temp' data-id='${escapeHtml(it.id)}' title='${it.tempShown ? '重新收纳' : '临时显现'}'>${it.tempShown ? '📥' : '👁'}</button>
          <button type='button' class='td-qr-pop-pin' data-td-qr-pop='od-release' data-id='${escapeHtml(it.id)}' title='放回原位'>↗</button>
        </div>`).join('')}
    </div>`;
}

function buildQrPopupInnerHtml() {
  const dockedItems = getDockedOrbsForPopup();
  const hasQr = lastOverflowEntries.length > 0;
  const headTitle = hasQr
    ? `更多快捷回复 (${lastOverflowEntries.length})`
    : `已收纳悬浮球 (${dockedItems.length})`;
  return `
    <div class='td-qr-pop-head'>
      <span class='td-qr-pop-title'>${headTitle}</span>
      <button type='button' class='td-qr-pop-close' data-td-qr-pop='close' title='关闭'>${ICONS.close}</button>
    </div>
    ${hasQr ? `
      ${lastOverflowEntries.length > 6 ? `<div class='td-qr-pop-search-wrap'><input type='text' class='td-qr-pop-search' id='td-qr-pop-search' placeholder='搜索按钮...' value='${escapeHtml(qrPopupSearch)}' /></div>` : ''}
      <div class='td-qr-pop-list td-scroll'>${buildQrPopupListHtml()}</div>
    ` : ''}
    ${buildQrPopupDockedOrbsHtml(dockedItems)}`;
}

function ensureQrPopupEl() {
  let popup = typeof document !== 'undefined' ? document.getElementById(QR_POPUP_ID) : null;
  if (popup) return popup;
  const host = document.getElementById('tavern-deck-root') || document.body;
  popup = document.createElement('div');
  popup.id = QR_POPUP_ID;
  popup.className = 'td-qr-pop';
  // 拦截 mousedown/pointerdown 防止输入框失焦导致 QR 栏自动收起
  const preventBlur = (ev) => {
    if (ev.target && ev.target.closest?.('input')) return;
    ev.preventDefault();
  };
  popup.addEventListener('mousedown', preventBlur);
  popup.addEventListener('pointerdown', preventBlur);
  popup.addEventListener('input', (ev) => {
    if (ev.target?.id === 'td-qr-pop-search') {
      qrPopupSearch = ev.target.value;
      const listEl = popup.querySelector('.td-qr-pop-list');
      if (listEl) listEl.innerHTML = buildQrPopupListHtml();
    }
  });
  popup.addEventListener('click', (ev) => {
    const actEl = ev.target.closest?.('[data-td-qr-pop]');
    if (!actEl) return;
    ev.preventDefault();
    ev.stopPropagation();
    const act = actEl.getAttribute('data-td-qr-pop');
    if (act === 'close') { closeQrPopup(); return; }
    if (act === 'od-fire') {
      const id = actEl.getAttribute('data-id') || '';
      const keepOpen = !!orbDockBridge?.shouldKeepOpen?.();
      if (!keepOpen) closeQrPopup();
      orbDockBridge?.onFire?.(id);
      return;
    }
    if (act === 'od-temp') {
      const id = actEl.getAttribute('data-id') || '';
      orbDockBridge?.onTempShow?.(id);
      if (qrPopupOpen) {
        popup.innerHTML = buildQrPopupInnerHtml();
        positionQrPopup();
      }
      return;
    }
    if (act === 'od-release') {
      const id = actEl.getAttribute('data-id') || '';
      orbDockBridge?.onRelease?.(id);
      const leftCount = lastOverflowEntries.length + getDockedOrbsForPopup().length;
      if (leftCount === 0) closeQrPopup();
      else {
        popup.innerHTML = buildQrPopupInnerHtml();
        positionQrPopup();
      }
      return;
    }
    if (act === 'pin') {
      const lb = actEl.getAttribute('data-label') || '';
      if (!lb) return;
      const cfg = getQrHelperConfig();
      if (!cfg.manualPin) {
        const curPinned = [];
        const qrBar = getQrBarEl();
        const ovSet = new Set(lastOverflowEntries.map((x) => x.label));
        const hidSet = new Set(cfg.hiddenLabels);
        collectQrButtons(qrBar).forEach((b) => {
          const l = getQrButtonLabel(b);
          if (l && !ovSet.has(l) && !hidSet.has(l) && !curPinned.includes(l)) curPinned.push(l);
        });
        cfg.pinnedLabels = curPinned;
        cfg.manualPin = true;
      }
      const pSet = new Set(cfg.pinnedLabels);
      if (pSet.has(lb)) pSet.delete(lb);
      else pSet.add(lb);
      cfg.pinnedLabels = Array.from(pSet);
      saveQrHelperConfig(cfg);
      syncQrHelperDom();
      if (renderAssistCb) renderAssistCb();
      if (lastOverflowEntries.length === 0) closeQrPopup();
      else { popup.innerHTML = buildQrPopupInnerHtml(); positionQrPopup(); }
      return;
    }
    if (act === 'fire') {
      const idx = Number(actEl.getAttribute('data-idx'));
      const hit = lastOverflowEntries.find((x) => x.idx === idx);
      const origBtn = hit?.btn;
      if (origBtn && origBtn.isConnected) {
        const cfg = getQrHelperConfig();
        if (!cfg.keepOpenOnPick) closeQrPopup();
        try { origBtn.click(); } catch (err) {}
      } else {
        notify('warning', '该 QR 按钮已刷新，请重试');
        syncQrHelperDom();
      }
    }
  });
  host.appendChild(popup);
  return popup;
}

function toggleQrPopup() {
  if (qrPopupOpen) { closeQrPopup(); return; }
  if (lastOverflowEntries.length === 0 && getDockedOrbsForPopup().length === 0) return;
  qrPopupOpen = true;
  qrPopupSearch = '';
  document.getElementById(QR_MORE_BTN_ID)?.classList.add('is-open');
  const popup = ensureQrPopupEl();
  popup.innerHTML = buildQrPopupInnerHtml();
  popup.classList.add('is-open');
  positionQrPopup();
}

function removeMoreBtn() {
  document.getElementById(QR_MORE_BTN_ID)?.remove();
}

function applyQrBeautify(qrBar, cfg) {
  if (!qrBar) return;
  if (cfg.beautifyEnabled) {
    qrBar.classList.add(QR_STYLED_CLS);
    qrBar.setAttribute('data-td-qr-theme', cfg.theme || 'glass');
    qrBar.classList.toggle(QR_COMPACT_ROW_CLS, !!cfg.compactRow);
  } else {
    qrBar.classList.remove(QR_STYLED_CLS, QR_COMPACT_ROW_CLS);
    qrBar.removeAttribute('data-td-qr-theme');
  }
}

function cleanupQrBarEffects() {
  closeQrPopup();
  removeMoreBtn();
  const qrBar = getQrBarEl();
  if (qrBar) {
    qrBar.classList.remove(QR_STYLED_CLS, QR_COMPACT_ROW_CLS, QR_ALL_HIDDEN_CLS);
    qrBar.removeAttribute('data-td-qr-theme');
    collectQrButtons(qrBar).forEach((b) => setQrBtnHidden(b, false));
    clearQrEmptyContainers(qrBar);
  }
}

function ensureAndMountMoreBtn(cfg, overflowCount) {
  const { parent, beforeEl } = getSendButtonAnchor();
  if (!parent) return null;
  let moreBtn = document.getElementById(QR_MORE_BTN_ID);
  if (!moreBtn) {
    moreBtn = document.createElement('button');
    moreBtn.id = QR_MORE_BTN_ID;
    moreBtn.type = 'button';
    moreBtn.className = 'td-qr-sendbar-btn';
    // 阻止抢走输入框焦点，避免酒馆自动隐藏 QR 栏
    const keepFocus = (ev) => { ev.preventDefault(); ev.stopPropagation(); };
    moreBtn.addEventListener('pointerdown', keepFocus);
    moreBtn.addEventListener('mousedown', keepFocus);
    moreBtn.addEventListener('click', (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      toggleQrPopup();
    });
  }
  moreBtn.setAttribute('data-td-qr-theme', cfg.beautifyEnabled ? cfg.theme : 'default');
  moreBtn.classList.toggle('is-open', qrPopupOpen);
  moreBtn.title = `展开被收纳的 ${overflowCount} 个快捷回复`;
  moreBtn.innerHTML = `${getQrIconSvg(cfg.moreIcon)}${cfg.showCountBadge ? `<span class='td-qr-more-badge'>${overflowCount > 99 ? '99+' : overflowCount}</span>` : ''}`;

  if (beforeEl && beforeEl.parentElement === parent) {
    if (moreBtn.parentElement !== parent || moreBtn.nextElementSibling !== beforeEl) {
      parent.insertBefore(moreBtn, beforeEl);
    }
  } else if (moreBtn.parentElement !== parent) {
    parent.appendChild(moreBtn);
  }
  return moreBtn;
}

export function syncQrHelperDom() {
  if (qrApplying || typeof document === 'undefined') return;
  qrApplying = true;
  try {
    const cfg = getQrHelperConfig();
    const qrBar = getQrBarEl();
    const dockedItems = getDockedOrbsForPopup();

    if (!qrBar) {
      lastOverflowEntries = [];
      if (dockedItems.length > 0) {
        ensureAndMountMoreBtn(cfg, dockedItems.length);
        if (qrPopupOpen) {
          const popup = document.getElementById(QR_POPUP_ID);
          if (popup) {
            popup.innerHTML = buildQrPopupInnerHtml();
            positionQrPopup();
          }
        }
      } else {
        removeMoreBtn();
        if (qrPopupOpen) closeQrPopup();
      }
      return;
    }

    // 1. 独立应用美化主题
    applyQrBeautify(qrBar, cfg);

    // 2. 按钮收纳逻辑
    if (!cfg.enabled) {
      const allBtns = collectQrButtons(qrBar);
      allBtns.forEach((b) => setQrBtnHidden(b, false));
      clearQrEmptyContainers(qrBar);
      lastOverflowEntries = [];
    } else {
      const hiddenSet = new Set(cfg.hiddenLabels);
      const pinnedSet = new Set(cfg.pinnedLabels);
      const buttons = collectQrButtons(qrBar);
      const overflow = [];
      let visibleShownCount = 0;

      buttons.forEach((btn, idx) => {
        const label = getQrButtonLabel(btn);
        if (!label || hiddenSet.has(label)) {
          setQrBtnHidden(btn, true);
          return;
        }
        const isPinned = cfg.manualPin
          ? pinnedSet.has(label)
          : (visibleShownCount < cfg.maxVisible);
        if (isPinned) {
          setQrBtnHidden(btn, false);
          visibleShownCount++;
        } else {
          setQrBtnHidden(btn, true);
          overflow.push({ idx, label, btn });
        }
      });

      syncQrEmptyContainers(qrBar, visibleShownCount);
      lastOverflowEntries = overflow;
    }

    const totalCount = lastOverflowEntries.length + dockedItems.length;
    if (totalCount === 0) {
      removeMoreBtn();
      if (qrPopupOpen) closeQrPopup();
      return;
    }

    ensureAndMountMoreBtn(cfg, totalCount);
    if (qrPopupOpen) {
      const popup = document.getElementById(QR_POPUP_ID);
      if (popup) {
        popup.innerHTML = buildQrPopupInnerHtml();
        positionQrPopup();
      }
    }
  } finally {
    qrApplying = false;
  }
}

function scheduleQrSync() {
  if (qrSyncTimer) clearTimeout(qrSyncTimer);
  qrSyncTimer = setTimeout(() => {
    qrSyncTimer = null;
    syncQrHelperDom();
  }, 150);
}

function onDocPointerDown(ev) {
  if (!qrPopupOpen) return;
  const popup = document.getElementById(QR_POPUP_ID);
  const moreBtn = document.getElementById(QR_MORE_BTN_ID);
  if ((popup && popup.contains(ev.target)) || (moreBtn && moreBtn.contains(ev.target))) return;
  closeQrPopup();
}

export function initQrHelper() {
  if (typeof document === 'undefined') return;
  syncQrHelperDom();
  if (!docClickBound) {
    docClickBound = true;
    document.addEventListener('pointerdown', onDocPointerDown, true);
  }
  if (!resizeBound && typeof window !== 'undefined') {
    resizeBound = true;
    window.addEventListener('resize', positionQrPopup);
  }
  if (qrObserver) return;
  qrObserver = new MutationObserver((mutations) => {
    const cfg = getQrHelperConfig();
    if (qrApplying || (!cfg.enabled && !cfg.beautifyEnabled)) return;
    let relevant = false;
    for (let i = 0; i < mutations.length; i++) {
      const t = mutations[i].target;
      if (!t || t.id === QR_MORE_BTN_ID || (t.closest && (t.closest(`#${QR_MORE_BTN_ID}`) || t.closest(`#${QR_POPUP_ID}`)))) continue;
      if (t.id === 'qr--bar' || t.id === 'send_form' || t.id === 'rightSendForm' || t.closest?.('#qr--bar') || t.classList?.contains('qr--buttons')) {
        relevant = true;
        break;
      }
      if (mutations[i].addedNodes?.length) {
        for (let j = 0; j < mutations[i].addedNodes.length; j++) {
          const n = mutations[i].addedNodes[j];
          if (n?.id === 'qr--bar' || n?.id === 'send_but' || n?.querySelector?.('#qr--bar')) { relevant = true; break; }
        }
      }
      if (relevant) break;
    }
    if (relevant) scheduleQrSync();
  });
  const watchRoot = document.getElementById('send_form') || document.body;
  if (watchRoot) qrObserver.observe(watchRoot, { childList: true, subtree: true });
}

export function destroyQrHelper() {
  if (qrSyncTimer) { clearTimeout(qrSyncTimer); qrSyncTimer = null; }
  if (qrObserver) { qrObserver.disconnect(); qrObserver = null; }
  if (docClickBound && typeof document !== 'undefined') {
    document.removeEventListener('pointerdown', onDocPointerDown, true);
    docClickBound = false;
  }
  if (resizeBound && typeof window !== 'undefined') {
    window.removeEventListener('resize', positionQrPopup);
    resizeBound = false;
  }
  document.getElementById(QR_POPUP_ID)?.remove();
  cleanupQrBarEffects();
}

function getButtonState(label, cfg, idxInVisible) {
  if (cfg.hiddenLabels.includes(label)) return 'hidden';
  if (cfg.manualPin) return cfg.pinnedLabels.includes(label) ? 'pin' : 'more';
  return idxInVisible < cfg.maxVisible ? 'pin' : 'more';
}

function buildQrLabelsListHtml(cfg) {
  const detected = scanCurrentQrLabels();
  const all = Array.from(new Set([...detected, ...cfg.pinnedLabels, ...cfg.hiddenLabels]));
  const q = qrAssistSearch.trim().toLowerCase();
  const shown = q ? all.filter((lb) => lb.toLowerCase().includes(q)) : all;

  if (all.length === 0) return "<div class='td-group-empty'>未检测到原生 Quick Replies 按钮（#qr--bar）</div>";
  if (shown.length === 0) return "<div class='td-group-empty'>没有匹配的 QR 按钮</div>";

  const hiddenSet = new Set(cfg.hiddenLabels);
  let visIdx = 0;
  const idxMap = new Map();
  detected.forEach((lb) => { if (!hiddenSet.has(lb)) idxMap.set(lb, visIdx++); });

  return shown.map((lb) => {
    const st = getButtonState(lb, cfg, idxMap.has(lb) ? idxMap.get(lb) : 9999);
    return `
      <div class='td-rule-prev-row' style='gap:4px;'>
        <span class='td-rule-prev-name' title='${escapeHtml(lb)}'>${escapeHtml(lb)}</span>
        <div class='td-pv-seg' style='height:24px;padding:1px;'>
          <button type='button' class='td-pv-seg-btn ${st === 'pin' ? 'active' : ''}' data-action='qr-set-btn-state' data-label='${escapeHtml(lb)}' data-state='pin' style='height:20px;line-height:20px;padding:0 6px;font-size:10.5px;'>常驻</button>
          <button type='button' class='td-pv-seg-btn ${st === 'more' ? 'active' : ''}' data-action='qr-set-btn-state' data-label='${escapeHtml(lb)}' data-state='more' style='height:20px;line-height:20px;padding:0 6px;font-size:10.5px;'>更多</button>
          <button type='button' class='td-pv-seg-btn ${st === 'hidden' ? 'active' : ''}' data-action='qr-set-btn-state' data-label='${escapeHtml(lb)}' data-state='hidden' style='height:20px;line-height:20px;padding:0 6px;font-size:10.5px;'>隐藏</button>
        </div>
      </div>`;
  }).join('');
}

function formatQrBadgeText(cfg) {
  const parts = [];
  if (cfg.enabled) {
    parts.push(cfg.manualPin ? `常驻${cfg.pinnedLabels.length}` : `前${cfg.maxVisible}常驻`);
  }
  if (cfg.beautifyEnabled) {
    const th = QR_BAR_THEMES.find((t) => t.id === cfg.theme);
    parts.push(th ? th.name : '已美化');
  }
  return parts.length > 0 ? parts.join(' · ') : '已关闭';
}

export function renderAssistQrSectionHtml(m) {
  const cfg = getQrHelperConfig();
  const anyOn = cfg.enabled || cfg.beautifyEnabled;
  const iconGridHtml = QR_MORE_ICONS.map((ic) => `
    <button type='button' class='td-qr-icon-card ${cfg.moreIcon === ic.id ? 'active' : ''}' data-action='qr-set-icon' data-icon='${ic.id}' title='${escapeHtml(ic.name)}'>
      <span class='td-qr-icon-preview'>${ic.svg}</span>
      <span class='td-qr-icon-name'>${escapeHtml(ic.name)}</span>
    </button>`).join('');

  const themeGridHtml = QR_BAR_THEMES.map((th) => `
    <button type='button' class='td-qr-theme-card ${cfg.theme === th.id ? 'active' : ''}' data-action='qr-set-theme' data-theme='${th.id}'>
      <span class='td-qr-theme-swatch' style='background:${th.swatch};'></span>
      <span class='td-qr-theme-meta'>
        <span class='td-qr-theme-name'>${escapeHtml(th.name)}</span>
        <span class='td-qr-theme-desc'>${escapeHtml(th.desc)}</span>
      </span>
    </button>`).join('');

  return `
    <details class='td-storage-card td-storage-module' ${m.secQrOpen ? 'open' : ''}>
      <summary class='td-storage-card-head td-storage-module-head' data-action='assist-toggle-sec' data-sec='secQrOpen'>
        <span class='td-storage-module-title'>QR 快捷回复助手与美化</span>
        <span class='td-mode-tag ${anyOn ? 'ok' : 'is-ignored'}' data-role='assist-qr-badge'>${escapeHtml(formatQrBadgeText(cfg))}</span>
      </summary>
      <div class='td-storage-module-body'>
        <div class='td-setting-row'>
          <div>
            <div class='td-setting-title'>启用 QR 栏美化</div>
            <div class='td-setting-desc'>提供多套统一美观的按钮风格，可独立开关（不改原 QR 数据与功能）</div>
          </div>
          <button type='button' class='td-switch ${cfg.beautifyEnabled ? 'on' : ''}' data-action='qr-toggle-beautify'></button>
        </div>
        <div class='td-size-box' data-role='qr-beautify-box' style='display:${cfg.beautifyEnabled ? 'flex' : 'none'};gap:7px;'>
          <div class='td-qr-theme-grid'>${themeGridHtml}</div>
          <label style='display:inline-flex;align-items:center;gap:6px;font-size:12px;'>
            <input type='checkbox' class='td-checkbox sm' data-action='qr-toggle-compact-row' ${cfg.compactRow ? 'checked' : ''} />
            <span>单行紧凑横向滑动（手机端更省垂直空间）</span>
          </label>
        </div>

        <div class='td-setting-row'>
          <div>
            <div class='td-setting-title'>启用 QR 按钮收纳</div>
            <div class='td-setting-desc'>常用按钮留在 QR 栏，其余收进发送按钮左侧的图标弹窗（点击不丢焦点）</div>
          </div>
          <button type='button' class='td-switch ${cfg.enabled ? 'on' : ''}' data-action='qr-toggle-enable'></button>
        </div>
        <div class='td-size-box' data-role='qr-cfg-box' style='display:${cfg.enabled ? 'flex' : 'none'};gap:7px;'>
          <div class='td-field' style='gap:4px;'>
            <div style='display:flex;align-items:center;justify-content:space-between;gap:6px;'>
              <span class='td-label' style='font-size:11.5px;'>发送栏「更多」图标风格</span>
              <label style='display:inline-flex;align-items:center;gap:4px;font-size:11.5px;color:var(--td-text-muted);'>
                <input type='checkbox' class='td-checkbox sm' data-action='qr-toggle-badge' ${cfg.showCountBadge ? 'checked' : ''} />
                <span>显示数量角标</span>
              </label>
            </div>
            <div class='td-qr-icon-grid'>${iconGridHtml}</div>
          </div>
          <div style='display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;font-size:12px;'>
            <div style='display:inline-flex;align-items:center;gap:6px;'>
              <span>自动模式下常驻前</span>
              <input type='number' class='td-input' id='td-qr-max-vis' min='0' max='20' value='${cfg.maxVisible}' style='width:54px;height:28px;font-size:12px;text-align:center;padding:0 4px;' ${cfg.manualPin ? 'disabled' : ''} />
              <span>个按钮</span>
            </div>
            ${cfg.manualPin ? `<button type='button' class='td-btn xs warn' data-action='qr-reset-auto'>切回自动前N个</button>` : `<span class='td-src-badge'>自动分配</span>`}
          </div>
          <label style='display:inline-flex;align-items:center;gap:6px;font-size:12px;'>
            <input type='checkbox' class='td-checkbox sm' data-action='qr-toggle-keep-open' ${cfg.keepOpenOnPick ? 'checked' : ''} />
            <span>在「更多」弹窗中点击按钮后保持展开</span>
          </label>
          <div style='display:flex;align-items:center;gap:6px;flex-wrap:wrap;'>
            <input type='text' class='td-input' id='td-qr-search' placeholder='筛选 QR 按钮名称...' value='${escapeHtml(qrAssistSearch)}' style='flex:1;min-width:120px;height:30px;font-size:12px;' />
            <button type='button' class='td-btn xs' data-action='qr-refresh-list'>${ICONS.refresh} 刷新</button>
            ${(cfg.hiddenLabels.length > 0 || cfg.manualPin) ? `<button type='button' class='td-btn xs warn' data-action='qr-clear-all'>重置分配</button>` : ''}
          </div>
          <div class='td-rule-prev-list td-scroll' data-role='qr-labels-list' style='max-height:190px;'>${buildQrLabelsListHtml(cfg)}</div>
        </div>
      </div>
    </details>`;
}

function syncQrBadgeDom(modalLayerEl, cfg) {
  const badge = modalLayerEl?.querySelector("[data-role='assist-qr-badge']");
  if (!badge) return;
  badge.textContent = formatQrBadgeText(cfg);
  badge.className = `td-mode-tag ${(cfg.enabled || cfg.beautifyEnabled) ? 'ok' : 'is-ignored'}`;
}

export function handleQrAssistClick(e, actionEl, action, modalLayerEl) {
  if (!action.startsWith('qr-')) return false;
  const cfg = getQrHelperConfig();

  if (action === 'qr-toggle-beautify') {
    cfg.beautifyEnabled = !cfg.beautifyEnabled;
    saveQrHelperConfig(cfg);
    syncQrHelperDom();
    actionEl.classList.toggle('on', cfg.beautifyEnabled);
    const box = modalLayerEl?.querySelector("[data-role='qr-beautify-box']");
    if (box) box.style.display = cfg.beautifyEnabled ? 'flex' : 'none';
    syncQrBadgeDom(modalLayerEl, cfg);
    notify('info', cfg.beautifyEnabled ? '已开启 QR 栏美化' : '已关闭 QR 栏美化并恢复原生样式');
    return true;
  }
  if (action === 'qr-set-theme') {
    const th = actionEl.getAttribute('data-theme');
    if (QR_BAR_THEMES.some((t) => t.id === th)) {
      cfg.theme = th;
      saveQrHelperConfig(cfg);
      syncQrHelperDom();
      modalLayerEl?.querySelectorAll("[data-action='qr-set-theme']").forEach((b) => b.classList.toggle('active', b.getAttribute('data-theme') === th));
      syncQrBadgeDom(modalLayerEl, cfg);
    }
    return true;
  }
  if (action === 'qr-toggle-compact-row') {
    cfg.compactRow = !!actionEl.checked;
    saveQrHelperConfig(cfg);
    syncQrHelperDom();
    return true;
  }
  if (action === 'qr-set-icon') {
    const ic = actionEl.getAttribute('data-icon');
    if (QR_MORE_ICONS.some((i) => i.id === ic)) {
      cfg.moreIcon = ic;
      saveQrHelperConfig(cfg);
      syncQrHelperDom();
      modalLayerEl?.querySelectorAll("[data-action='qr-set-icon']").forEach((b) => b.classList.toggle('active', b.getAttribute('data-icon') === ic));
    }
    return true;
  }
  if (action === 'qr-toggle-badge') {
    cfg.showCountBadge = !!actionEl.checked;
    saveQrHelperConfig(cfg);
    syncQrHelperDom();
    return true;
  }
  if (action === 'qr-toggle-enable') {
    cfg.enabled = !cfg.enabled;
    saveQrHelperConfig(cfg);
    syncQrHelperDom();
    actionEl.classList.toggle('on', cfg.enabled);
    const box = modalLayerEl?.querySelector("[data-role='qr-cfg-box']");
    if (box) box.style.display = cfg.enabled ? 'flex' : 'none';
    syncQrBadgeDom(modalLayerEl, cfg);
    if (cfg.enabled) {
      const listEl = modalLayerEl?.querySelector("[data-role='qr-labels-list']");
      if (listEl) listEl.innerHTML = buildQrLabelsListHtml(cfg);
    }
    notify('info', cfg.enabled ? '已启用 QR 按钮收纳（更多按钮已移至发送按钮左侧）' : '已关闭 QR 按钮收纳并恢复全部显示');
    return true;
  }
  if (action === 'qr-toggle-keep-open') {
    cfg.keepOpenOnPick = !!actionEl.checked;
    saveQrHelperConfig(cfg);
    return true;
  }
  if (action === 'qr-reset-auto') {
    cfg.manualPin = false;
    cfg.pinnedLabels = [];
    saveQrHelperConfig(cfg);
    syncQrHelperDom();
    if (renderAssistCb) renderAssistCb();
    notify('info', `已切回自动模式：前 ${cfg.maxVisible} 个常驻，其余收进发送栏「更多」`);
    return true;
  }
  if (action === 'qr-refresh-list') {
    const listEl = modalLayerEl?.querySelector("[data-role='qr-labels-list']");
    if (listEl) listEl.innerHTML = buildQrLabelsListHtml(cfg);
    syncQrHelperDom();
    notify('success', '已刷新 QR 按钮列表');
    return true;
  }
  if (action === 'qr-clear-all') {
    cfg.manualPin = false;
    cfg.pinnedLabels = [];
    cfg.hiddenLabels = [];
    saveQrHelperConfig(cfg);
    syncQrHelperDom();
    if (renderAssistCb) renderAssistCb();
    notify('info', '已重置 QR 按钮分配');
    return true;
  }
  if (action === 'qr-set-btn-state') {
    const lb = actionEl.getAttribute('data-label') || '';
    const nextState = actionEl.getAttribute('data-state') || 'more';
    if (!lb) return true;
    if (!cfg.manualPin && (nextState === 'pin' || nextState === 'more')) {
      const detected = scanCurrentQrLabels();
      const hidSet = new Set(cfg.hiddenLabels);
      let vis = 0;
      const curPins = [];
      detected.forEach((d) => {
        if (hidSet.has(d)) return;
        if (vis < cfg.maxVisible) curPins.push(d);
        vis++;
      });
      cfg.pinnedLabels = curPins;
      cfg.manualPin = true;
    }
    const pSet = new Set(cfg.pinnedLabels);
    const hSet = new Set(cfg.hiddenLabels);
    pSet.delete(lb);
    hSet.delete(lb);
    if (nextState === 'pin') pSet.add(lb);
    else if (nextState === 'hidden') hSet.add(lb);
    cfg.pinnedLabels = Array.from(pSet);
    cfg.hiddenLabels = Array.from(hSet);
    saveQrHelperConfig(cfg);
    syncQrHelperDom();
    syncQrBadgeDom(modalLayerEl, cfg);
    const listEl = modalLayerEl?.querySelector("[data-role='qr-labels-list']");
    if (listEl) listEl.innerHTML = buildQrLabelsListHtml(cfg);
    return true;
  }
  return false;
}

export function handleQrAssistInput(e, modalLayerEl) {
  const t = e?.target;
  if (!t) return false;
  if (t.id === 'td-qr-search') {
    qrAssistSearch = t.value;
    clearTimeout(t._tdQrSTimer);
    t._tdQrSTimer = setTimeout(() => {
      const listEl = modalLayerEl?.querySelector("[data-role='qr-labels-list']");
      if (listEl) listEl.innerHTML = buildQrLabelsListHtml(getQrHelperConfig());
    }, 120);
    return true;
  }
  if (t.id === 'td-qr-max-vis') {
    const val = Math.max(0, Math.min(20, Math.round(Number(t.value) || 0)));
    const cfg = getQrHelperConfig();
    cfg.maxVisible = val;
    saveQrHelperConfig(cfg);
    syncQrHelperDom();
    syncQrBadgeDom(modalLayerEl, cfg);
    const listEl = modalLayerEl?.querySelector("[data-role='qr-labels-list']");
    if (listEl) listEl.innerHTML = buildQrLabelsListHtml(cfg);
    return true;
  }
  return false;
}
