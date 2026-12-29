import { escapeHtml, notify } from './utils.js';
import { state, saveStore } from './store.js';
import { ICONS } from './ui-common.js';

const QR_HELPER_BAR_ID = 'td-qr-helper-bar';
const QR_HIDDEN_CLS = 'td-qr-hidden';
const QR_COLLAPSED_CLS = 'td-qr-collapsed';
const QR_COMPACT_CLS = 'td-qr-compact';
const QR_ACTIVE_CLS = 'td-qr-helper-on';

let qrObserver = null;
let qrSyncTimer = null;
let qrExpanded = false;
let qrApplying = false;
let qrSearchQuery = '';
let renderAssistCb = null;

export function registerQrAssistRenderer(fn) {
  renderAssistCb = typeof fn === 'function' ? fn : null;
}

export function getQrHelperConfig() {
  const raw = state.store?.settings?.qrHelper;
  const cfg = (raw && typeof raw === 'object') ? raw : {};
  return {
    enabled: !!cfg.enabled,
    mode: cfg.mode === 'compact' ? 'compact' : 'collapse',
    defaultExpanded: !!cfg.defaultExpanded,
    hiddenLabels: Array.isArray(cfg.hiddenLabels)
      ? Array.from(new Set(cfg.hiddenLabels.map((s) => String(s || '').trim()).filter(Boolean)))
      : [],
  };
}

function saveQrHelperConfig(next) {
  state.store.settings.qrHelper = {
    enabled: !!next.enabled,
    mode: next.mode === 'compact' ? 'compact' : 'collapse',
    defaultExpanded: !!next.defaultExpanded,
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

function getQrButtonLabel(btn) {
  if (!btn) return '';
  return String(btn.querySelector('.qr--button-label')?.textContent || btn.getAttribute('title') || btn.textContent || '')
    .replace(/\s+/g, ' ')
    .trim();
}

function collectQrButtons(qrBar) {
  if (!qrBar) return [];
  const raw = Array.from(qrBar.querySelectorAll('.qr--button'));
  return raw.filter((el) => el && !el.closest(`#${QR_HELPER_BAR_ID}`));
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

function cleanupQrBarEffects() {
  const bar = typeof document !== 'undefined' ? document.getElementById(QR_HELPER_BAR_ID) : null;
  if (bar) bar.remove();
  const qrBar = getQrBarEl();
  if (qrBar) {
    qrBar.classList.remove(QR_ACTIVE_CLS, QR_COLLAPSED_CLS, QR_COMPACT_CLS);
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
    const buttons = collectQrButtons(qrBar);
    let visibleCount = 0;
    buttons.forEach((btn) => {
      const label = getQrButtonLabel(btn);
      const shouldHide = !!label && hiddenSet.has(label);
      btn.classList.toggle(QR_HIDDEN_CLS, shouldHide);
      if (!shouldHide) visibleCount++;
    });

    qrBar.classList.add(QR_ACTIVE_CLS);
    const isCollapseMode = cfg.mode === 'collapse';
    qrBar.classList.toggle(QR_COMPACT_CLS, cfg.mode === 'compact');
    qrBar.classList.toggle(QR_COLLAPSED_CLS, isCollapseMode && !qrExpanded);

    let bar = document.getElementById(QR_HELPER_BAR_ID);
    if (!bar) {
      bar = document.createElement('div');
      bar.id = QR_HELPER_BAR_ID;
      bar.addEventListener('click', (ev) => {
        const actEl = ev.target.closest?.('[data-td-qr-act]');
        if (!actEl) return;
        ev.preventDefault();
        ev.stopPropagation();
        const act = actEl.getAttribute('data-td-qr-act');
        if (act === 'toggle-expand') {
          qrExpanded = !qrExpanded;
          syncQrHelperDom();
        } else if (act === 'toggle-mode') {
          const cur = getQrHelperConfig();
          cur.mode = cur.mode === 'compact' ? 'collapse' : 'compact';
          if (cur.mode === 'collapse') qrExpanded = false;
          saveQrHelperConfig(cur);
          syncQrHelperDom();
          if (renderAssistCb) renderAssistCb();
        }
      });
    }
    if (bar.parentElement !== qrBar || qrBar.firstElementChild !== bar) {
      qrBar.insertBefore(bar, qrBar.firstElementChild);
    }

    const hiddenCnt = buttons.length - visibleCount;
    const expandLabel = qrExpanded ? '收起' : '展开';
    bar.innerHTML = `
      <div class='td-qr-helper-left' data-td-qr-act='${isCollapseMode ? 'toggle-expand' : ''}' style='cursor:${isCollapseMode ? 'pointer' : 'default'};'>
        <span class='td-qr-helper-title'>QR</span>
        <span class='td-qr-helper-cnt'>${visibleCount}/${buttons.length}${hiddenCnt > 0 ? ` · 已藏${hiddenCnt}` : ''}</span>
      </div>
      <div class='td-qr-helper-ops'>
        <button type='button' class='td-qr-helper-btn' data-td-qr-act='toggle-mode' title='切换折叠/紧凑横滑'>${isCollapseMode ? '横滑模式' : '折叠模式'}</button>
        ${isCollapseMode ? `<button type='button' class='td-qr-helper-btn is-primary' data-td-qr-act='toggle-expand'>${expandLabel}</button>` : ''}
      </div>`;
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

export function initQrHelper() {
  if (typeof document === 'undefined') return;
  const cfg = getQrHelperConfig();
  qrExpanded = !!cfg.defaultExpanded;
  syncQrHelperDom();
  if (qrObserver) return;
  qrObserver = new MutationObserver((mutations) => {
    if (qrApplying || !getQrHelperConfig().enabled) return;
    let relevant = false;
    for (let i = 0; i < mutations.length; i++) {
      const t = mutations[i].target;
      if (!t || (t.closest && t.closest(`#${QR_HELPER_BAR_ID}`))) continue;
      if (t.id === 'qr--bar' || t.id === 'send_form' || t.closest?.('#qr--bar') || t.classList?.contains('qr--buttons')) {
        relevant = true;
        break;
      }
      if (mutations[i].addedNodes?.length) {
        for (let j = 0; j < mutations[i].addedNodes.length; j++) {
          const n = mutations[i].addedNodes[j];
          if (n?.id === 'qr--bar' || n?.querySelector?.('#qr--bar')) {
            relevant = true;
            break;
          }
        }
      }
      if (relevant) break;
    }
    if (relevant) scheduleQrSync();
  });
  const watchRoot = document.getElementById('send_form') || document.body;
  if (watchRoot) {
    qrObserver.observe(watchRoot, { childList: true, subtree: true });
  }
}

export function destroyQrHelper() {
  if (qrSyncTimer) {
    clearTimeout(qrSyncTimer);
    qrSyncTimer = null;
  }
  if (qrObserver) {
    qrObserver.disconnect();
    qrObserver = null;
  }
  cleanupQrBarEffects();
}

function buildQrLabelsListHtml(cfg) {
  const detected = scanCurrentQrLabels();
  const hiddenSet = new Set(cfg.hiddenLabels);
  const all = Array.from(new Set([...detected, ...cfg.hiddenLabels]));
  const q = qrSearchQuery.trim().toLowerCase();
  const shown = q ? all.filter((lb) => lb.toLowerCase().includes(q)) : all;

  if (all.length === 0) {
    return "<div class='td-group-empty'>未检测到原生 Quick Replies 按钮（#qr--bar）</div>";
  }
  if (shown.length === 0) {
    return "<div class='td-group-empty'>没有匹配的 QR 按钮</div>";
  }
  const detectedSet = new Set(detected);
  return shown.map((lb) => {
    const isHidden = hiddenSet.has(lb);
    const present = detectedSet.has(lb);
    return `
      <div class='td-rule-prev-row ${isHidden ? 'is-excluded' : ''}'>
        <input type='checkbox' class='td-checkbox sm' data-action='qr-toggle-label-show' data-label='${escapeHtml(lb)}' ${isHidden ? '' : 'checked'} title='${isHidden ? '勾选以显示此按钮' : '取消勾选以隐藏此按钮'}' />
        <span class='td-rule-prev-name' title='${escapeHtml(lb)}'>${escapeHtml(lb)}</span>
        ${!present ? "<span class='td-src-badge'>当前未出现</span>" : ''}
        <span class='td-mode-tag ${isHidden ? 'is-ignored' : 'ok'}'>${isHidden ? '隐藏' : '显示'}</span>
      </div>`;
  }).join('');
}

export function renderAssistQrSectionHtml(m) {
  const cfg = getQrHelperConfig();
  const badgeText = cfg.enabled
    ? `${cfg.mode === 'compact' ? '横滑' : '折叠'}${cfg.hiddenLabels.length > 0 ? ` · 藏${cfg.hiddenLabels.length}` : ''}`
    : '已关闭';

  return `
    <details class='td-storage-card td-storage-module' ${m.secQrOpen ? 'open' : ''}>
      <summary class='td-storage-card-head td-storage-module-head' data-action='assist-toggle-sec' data-sec='secQrOpen'>
        <span class='td-storage-module-title'>QR 快捷回复收纳助手</span>
        <span class='td-mode-tag ${cfg.enabled ? 'ok' : 'is-ignored'}' data-role='assist-qr-badge'>${escapeHtml(badgeText)}</span>
      </summary>
      <div class='td-storage-module-body'>
        <div class='td-setting-row'>
          <div>
            <div class='td-setting-title'>启用 QR 收纳助手</div>
            <div class='td-setting-desc'>收纳输入框上方的 Quick Replies 按钮栏，避免多行刷屏（仅前端样式控制，绝不修改原 QR 数据）</div>
          </div>
          <button type='button' class='td-switch ${cfg.enabled ? 'on' : ''}' data-action='qr-toggle-enable'></button>
        </div>
        <div class='td-size-box' data-role='qr-cfg-box' style='display:${cfg.enabled ? 'flex' : 'none'};gap:7px;'>
          <div class='td-source-tabs' style='grid-template-columns:1fr 1fr;'>
            <button type='button' class='td-source-tab ${cfg.mode === 'collapse' ? 'active' : ''}' data-action='qr-set-mode' data-mode='collapse'>折叠成窄条</button>
            <button type='button' class='td-source-tab ${cfg.mode === 'compact' ? 'active' : ''}' data-action='qr-set-mode' data-mode='compact'>单行紧凑横滑</button>
          </div>
          <label style='display:inline-flex;align-items:center;gap:6px;font-size:12px;'>
            <input type='checkbox' class='td-checkbox sm' data-action='qr-toggle-default-exp' ${cfg.defaultExpanded ? 'checked' : ''} />
            <span>折叠模式下刷新后默认展开</span>
          </label>
          <div style='display:flex;align-items:center;gap:6px;flex-wrap:wrap;'>
            <input type='text' class='td-input' id='td-qr-search' placeholder='筛选 QR 按钮名称...' value='${escapeHtml(qrSearchQuery)}' style='flex:1;min-width:120px;height:30px;font-size:12px;' />
            <button type='button' class='td-btn xs' data-action='qr-refresh-list'>${ICONS.refresh} 刷新</button>
            ${cfg.hiddenLabels.length > 0 ? `<button type='button' class='td-btn xs warn' data-action='qr-clear-hidden'>全部显示</button>` : ''}
          </div>
          <div class='td-rule-prev-list td-scroll' data-role='qr-labels-list' style='max-height:175px;'>${buildQrLabelsListHtml(cfg)}</div>
        </div>
      </div>
    </details>`;
}

function syncQrBadgeDom(modalLayerEl, cfg) {
  const badge = modalLayerEl?.querySelector("[data-role='assist-qr-badge']");
  if (!badge) return;
  badge.textContent = cfg.enabled
    ? `${cfg.mode === 'compact' ? '横滑' : '折叠'}${cfg.hiddenLabels.length > 0 ? ` · 藏${cfg.hiddenLabels.length}` : ''}`
    : '已关闭';
  badge.className = `td-mode-tag ${cfg.enabled ? 'ok' : 'is-ignored'}`;
}

export function handleQrAssistClick(e, actionEl, action, modalLayerEl) {
  if (!action.startsWith('qr-')) return false;
  const cfg = getQrHelperConfig();

  if (action === 'qr-toggle-enable') {
    cfg.enabled = !cfg.enabled;
    qrExpanded = !!cfg.defaultExpanded;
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
  if (action === 'qr-set-mode') {
    cfg.mode = actionEl.getAttribute('data-mode') === 'compact' ? 'compact' : 'collapse';
    if (cfg.mode === 'collapse') qrExpanded = false;
    saveQrHelperConfig(cfg);
    syncQrHelperDom();
    if (renderAssistCb) renderAssistCb();
    return true;
  }
  if (action === 'qr-toggle-default-exp') {
    cfg.defaultExpanded = !!actionEl.checked;
    saveQrHelperConfig(cfg);
    return true;
  }
  if (action === 'qr-refresh-list') {
    const listEl = modalLayerEl?.querySelector("[data-role='qr-labels-list']");
    if (listEl) listEl.innerHTML = buildQrLabelsListHtml(cfg);
    syncQrHelperDom();
    notify('success', '已刷新 QR 按钮列表');
    return true;
  }
  if (action === 'qr-clear-hidden') {
    cfg.hiddenLabels = [];
    saveQrHelperConfig(cfg);
    syncQrHelperDom();
    if (renderAssistCb) renderAssistCb();
    notify('info', '已恢复显示全部 QR 按钮');
    return true;
  }
  if (action === 'qr-toggle-label-show') {
    const lb = actionEl.getAttribute('data-label') || '';
    if (!lb) return true;
    const set = new Set(cfg.hiddenLabels);
    if (actionEl.checked) set.delete(lb);
    else set.add(lb);
    cfg.hiddenLabels = Array.from(set);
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
  if (!t || t.id !== 'td-qr-search') return false;
  qrSearchQuery = t.value;
  clearTimeout(t._tdQrSTimer);
  t._tdQrSTimer = setTimeout(() => {
    const listEl = modalLayerEl?.querySelector("[data-role='qr-labels-list']");
    if (listEl) listEl.innerHTML = buildQrLabelsListHtml(getQrHelperConfig());
  }, 120);
  return true;
}
