import { escapeHtml, notify } from './utils.js';
import { state, saveStore } from './store.js';
import { ICONS } from './ui-common.js';

const QR_MORE_BTN_ID = 'td-qr-more-btn';
const QR_POPUP_ID = 'td-qr-overflow-popup';
const QR_HIDDEN_CLS = 'td-qr-hidden';
const QR_KEEP_OPEN_CLS = 'td-qr-keep-open';
const QR_ACTIVE_CLS = 'td-qr-helper-on';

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

export function registerQrAssistRenderer(fn) {
  renderAssistCb = typeof fn === 'function' ? fn : null;
}

export function getQrHelperConfig() {
  const raw = state.store?.settings?.qrHelper;
  const cfg = (raw && typeof raw === 'object') ? raw : {};
  const maxRaw = Number(cfg.maxVisible);
  return {
    enabled: !!cfg.enabled,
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

function getQrBarEl() {
  if (typeof document === 'undefined') return null;
  return document.getElementById('qr--bar') || document.querySelector('#send_form .qr--bar');
}

function getQrButtonsContainer(qrBar) {
  if (!qrBar) return null;
  const lists = Array.from(qrBar.querySelectorAll('.qr--buttons'));
  return lists[0] || qrBar;
}

function getQrButtonLabel(btn) {
  if (!btn) return '';
  return String(btn.querySelector('.qr--button-label')?.textContent || btn.getAttribute('title') || btn.textContent || '')
    .replace(/\s+/g, ' ')
    .trim();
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
  const qrBar = getQrBarEl();
  qrBar?.classList.remove(QR_KEEP_OPEN_CLS);
  const moreBtn = typeof document !== 'undefined' ? document.getElementById(QR_MORE_BTN_ID) : null;
  moreBtn?.classList.remove('is-open');
}

function positionQrPopup() {
  const popup = typeof document !== 'undefined' ? document.getElementById(QR_POPUP_ID) : null;
  if (!popup || !qrPopupOpen) return;
  const anchor = document.getElementById(QR_MORE_BTN_ID) || getQrBarEl() || document.getElementById('send_form');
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
  const bottomPx = Math.max(8, Math.round(vh - rect.top + 8));
  popup.style.left = `${left}px`;
  popup.style.bottom = `${bottomPx}px`;
  popup.style.top = 'auto';
}

function buildQrPopupInnerHtml() {
  const cfg = getQrHelperConfig();
  const q = qrPopupSearch.trim().toLowerCase();
  const shown = q
    ? lastOverflowEntries.filter((it) => it.label.toLowerCase().includes(q))
    : lastOverflowEntries;
  const listHtml = shown.length === 0
    ? "<div class='td-qr-pop-empty'>无匹配的快捷回复按钮</div>"
    : shown.map((it) => {
        const isPinned = cfg.pinnedLabels.includes(it.label);
        return `
          <div class='td-qr-pop-row'>
            <button type='button' class='td-qr-pop-item' data-td-qr-pop='fire' data-idx='${it.idx}' title='${escapeHtml(it.label)}'>${escapeHtml(it.label)}</button>
            <button type='button' class='td-qr-pop-pin ${isPinned ? 'is-pinned' : ''}' data-td-qr-pop='pin' data-label='${escapeHtml(it.label)}' title='${isPinned ? '移回更多' : '固定到 QR 栏常驻'}'>📌</button>
          </div>`;
      }).join('');

  return `
    <div class='td-qr-pop-head'>
      <span class='td-qr-pop-title'>更多快捷回复 (${lastOverflowEntries.length})</span>
      <button type='button' class='td-qr-pop-close' data-td-qr-pop='close' title='关闭'>${ICONS.close}</button>
    </div>
    ${lastOverflowEntries.length > 6 ? `<div class='td-qr-pop-search-wrap'><input type='text' class='td-qr-pop-search' id='td-qr-pop-search' placeholder='搜索按钮...' value='${escapeHtml(qrPopupSearch)}' /></div>` : ''}
    <div class='td-qr-pop-list td-scroll'>${listHtml}</div>`;
}

function ensureQrPopupEl() {
  let popup = typeof document !== 'undefined' ? document.getElementById(QR_POPUP_ID) : null;
  if (popup) return popup;
  const host = document.getElementById('tavern-deck-root') || document.body;
  popup = document.createElement('div');
  popup.id = QR_POPUP_ID;
  popup.className = 'td-qr-pop';
  // 关键：拦截 mousedown/pointerdown，防止点击弹窗按钮时输入框失焦导致 QR 栏自动收起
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
      if (listEl) {
        const cfg = getQrHelperConfig();
        const q = qrPopupSearch.trim().toLowerCase();
        const shown = q ? lastOverflowEntries.filter((it) => it.label.toLowerCase().includes(q)) : lastOverflowEntries;
        listEl.innerHTML = shown.length === 0
          ? "<div class='td-qr-pop-empty'>无匹配的快捷回复按钮</div>"
          : shown.map((it) => {
              const isPinned = cfg.pinnedLabels.includes(it.label);
              return `<div class='td-qr-pop-row'><button type='button' class='td-qr-pop-item' data-td-qr-pop='fire' data-idx='${it.idx}' title='${escapeHtml(it.label)}'>${escapeHtml(it.label)}</button><button type='button' class='td-qr-pop-pin ${isPinned ? 'is-pinned' : ''}' data-td-qr-pop='pin' data-label='${escapeHtml(it.label)}' title='${isPinned ? '移回更多' : '固定到 QR 栏常驻'}'>📌</button></div>`;
            }).join('');
      }
    }
  });
  popup.addEventListener('click', (ev) => {
    const actEl = ev.target.closest?.('[data-td-qr-pop]');
    if (!actEl) return;
    ev.preventDefault();
    ev.stopPropagation();
    const act = actEl.getAttribute('data-td-qr-pop');
    if (act === 'close') {
      closeQrPopup();
      return;
    }
    if (act === 'pin') {
      const lb = actEl.getAttribute('data-label') || '';
      if (!lb) return;
      const cfg = getQrHelperConfig();
      if (!cfg.manualPin) {
        // 首次从弹窗手动固定时，把当前常驻按钮转为显式清单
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
      else {
        popup.innerHTML = buildQrPopupInnerHtml();
        positionQrPopup();
      }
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
  if (qrPopupOpen) {
    closeQrPopup();
    return;
  }
  if (lastOverflowEntries.length === 0) return;
  qrPopupOpen = true;
  qrPopupSearch = '';
  const qrBar = getQrBarEl();
  qrBar?.classList.add(QR_KEEP_OPEN_CLS);
  const moreBtn = document.getElementById(QR_MORE_BTN_ID);
  moreBtn?.classList.add('is-open');
  const popup = ensureQrPopupEl();
  popup.innerHTML = buildQrPopupInnerHtml();
  popup.classList.add('is-open');
  positionQrPopup();
}

function cleanupQrBarEffects() {
  closeQrPopup();
  document.getElementById(QR_MORE_BTN_ID)?.remove();
  const qrBar = getQrBarEl();
  if (qrBar) {
    qrBar.classList.remove(QR_ACTIVE_CLS, QR_KEEP_OPEN_CLS);
    collectQrButtons(qrBar).forEach((b) => b.classList.remove(QR_HIDDEN_CLS));
  }
}

export function syncQrHelperDom() {
  if (qrApplying || typeof document === 'undefined') return;
  qrApplying = true;
  try {
    const cfg = getQrHelperConfig();
    const qrBar = getQrBarEl();
    if (!cfg.enabled || !qrBar) {
      cleanupQrBarEffects();
      return;
    }

    const hiddenSet = new Set(cfg.hiddenLabels);
    const pinnedSet = new Set(cfg.pinnedLabels);
    const buttons = collectQrButtons(qrBar);
    const overflow = [];
    let visibleShownCount = 0;

    buttons.forEach((btn, idx) => {
      const label = getQrButtonLabel(btn);
      if (!label || hiddenSet.has(label)) {
        btn.classList.add(QR_HIDDEN_CLS);
        return;
      }
      const isPinned = cfg.manualPin
        ? pinnedSet.has(label)
        : (visibleShownCount < cfg.maxVisible);
      if (isPinned) {
        btn.classList.remove(QR_HIDDEN_CLS);
        visibleShownCount++;
      } else {
        btn.classList.add(QR_HIDDEN_CLS);
        overflow.push({ idx, label, btn });
      }
    });

    lastOverflowEntries = overflow;
    qrBar.classList.add(QR_ACTIVE_CLS);
    qrBar.classList.toggle(QR_KEEP_OPEN_CLS, qrPopupOpen);

    let moreBtn = document.getElementById(QR_MORE_BTN_ID);
    if (overflow.length === 0) {
      if (moreBtn) moreBtn.remove();
      if (qrPopupOpen) closeQrPopup();
      return;
    }

    const host = getQrButtonsContainer(qrBar);
    if (!moreBtn) {
      moreBtn = document.createElement('button');
      moreBtn.id = QR_MORE_BTN_ID;
      moreBtn.type = 'button';
      moreBtn.className = 'qr--button menu_button td-qr-more-btn';
      // 关键：阻止 pointerdown/mousedown 抢走输入框焦点，避免 QR 栏自动收起
      const keepFocus = (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
      };
      moreBtn.addEventListener('pointerdown', keepFocus);
      moreBtn.addEventListener('mousedown', keepFocus);
      moreBtn.addEventListener('click', (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        toggleQrPopup();
      });
    }
    moreBtn.classList.toggle('is-open', qrPopupOpen);
    moreBtn.title = `展开被收纳的 ${overflow.length} 个快捷回复按钮`;
    moreBtn.textContent = `更多 (${overflow.length})`;
    if (host && (moreBtn.parentElement !== host || host.lastElementChild !== moreBtn)) {
      host.appendChild(moreBtn);
    }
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
    if (qrApplying || !getQrHelperConfig().enabled) return;
    let relevant = false;
    for (let i = 0; i < mutations.length; i++) {
      const t = mutations[i].target;
      if (!t || (t.id === QR_MORE_BTN_ID) || (t.closest && (t.closest(`#${QR_MORE_BTN_ID}`) || t.closest(`#${QR_POPUP_ID}`)))) continue;
      if (t.id === 'qr--bar' || t.id === 'send_form' || t.closest?.('#qr--bar') || t.classList?.contains('qr--buttons')) {
        relevant = true;
        break;
      }
      if (mutations[i].addedNodes?.length) {
        for (let j = 0; j < mutations[i].addedNodes.length; j++) {
          const n = mutations[i].addedNodes[j];
          if (n?.id === 'qr--bar' || n?.querySelector?.('#qr--bar')) { relevant = true; break; }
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
  detected.forEach((lb) => {
    if (!hiddenSet.has(lb)) idxMap.set(lb, visIdx++);
  });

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
  if (!cfg.enabled) return '已关闭';
  if (cfg.manualPin) return `常驻${cfg.pinnedLabels.length}${cfg.hiddenLabels.length > 0 ? ` · 藏${cfg.hiddenLabels.length}` : ''}`;
  return `前${cfg.maxVisible}常驻${cfg.hiddenLabels.length > 0 ? ` · 藏${cfg.hiddenLabels.length}` : ''}`;
}

export function renderAssistQrSectionHtml(m) {
  const cfg = getQrHelperConfig();
  return `
    <details class='td-storage-card td-storage-module' ${m.secQrOpen ? 'open' : ''}>
      <summary class='td-storage-card-head td-storage-module-head' data-action='assist-toggle-sec' data-sec='secQrOpen'>
        <span class='td-storage-module-title'>QR 快捷回复收纳助手</span>
        <span class='td-mode-tag ${cfg.enabled ? 'ok' : 'is-ignored'}' data-role='assist-qr-badge'>${escapeHtml(formatQrBadgeText(cfg))}</span>
      </summary>
      <div class='td-storage-module-body'>
        <div class='td-setting-row'>
          <div>
            <div class='td-setting-title'>启用 QR 收纳助手</div>
            <div class='td-setting-desc'>常用按钮留在 QR 栏，其余收进「更多」弹窗；点击不会抢走输入框焦点（不改原 QR 数据）</div>
          </div>
          <button type='button' class='td-switch ${cfg.enabled ? 'on' : ''}' data-action='qr-toggle-enable'></button>
        </div>
        <div class='td-size-box' data-role='qr-cfg-box' style='display:${cfg.enabled ? 'flex' : 'none'};gap:7px;'>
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
  badge.className = `td-mode-tag ${cfg.enabled ? 'ok' : 'is-ignored'}`;
}

export function handleQrAssistClick(e, actionEl, action, modalLayerEl) {
  if (!action.startsWith('qr-')) return false;
  const cfg = getQrHelperConfig();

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
    notify('info', cfg.enabled ? '已启用 QR 快捷回复收纳助手' : '已关闭 QR 收纳助手并恢复原生显示');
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
    notify('info', `已切回自动模式：前 ${cfg.maxVisible} 个常驻，其余收进「更多」`);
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
    // 首次切换任意按钮为常驻/更多时，将当前自动模式结果固化为手动清单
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
