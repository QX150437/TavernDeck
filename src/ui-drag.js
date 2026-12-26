import { cssEscape, getTT } from './utils.js';
import { state, saveStore, performDrop, performToolDrop } from './store.js';
import { uiCtx, getOrbSize, setSuppressClickUntil } from './ui-common.js';

let orbIdleTimer = null;
let orbDragging = false;
let orbMoved = false;
let orbLongPressTimer = null;
let orbLongPressFired = false;
let orbDragStart = { x: 0, y: 0, orbX: 0, orbY: 0 };
let winDragging = false;
let winDragStart = { x: 0, y: 0, left: 0, top: 0 };
let winResizing = false;
let winResizeStart = { x: 0, y: 0, w: 0, h: 0, left: 0, top: 0 };
let dragOp = null;
let stickyRaf = 0;
let ttLayoutUnsub = null;

export function getViewportRect() {
  const ttLayout = getTT()?.api?.layout;
  if (ttLayout && typeof ttLayout.snapshot === 'function') {
    try {
      const snap = ttLayout.snapshot();
      const sf = snap?.safeFrame || snap?.viewport;
      if (sf && sf.width > 0 && sf.height > 0) {
        const kbOffset = Math.max(0, Number(snap?.ime?.keyboardOffset) || 0);
        return {
          x: Number(sf.left) || 0,
          y: Number(sf.top) || 0,
          w: Number(sf.width),
          h: Math.max(240, Number(sf.height) - kbOffset),
        };
      }
    } catch (e) {}
  }
  const vv = window.visualViewport;
  return {
    x: vv && typeof vv.offsetLeft === 'number' ? vv.offsetLeft : 0,
    y: vv && typeof vv.offsetTop === 'number' ? vv.offsetTop : 0,
    w: (vv && vv.width) || window.innerWidth || document.documentElement.clientWidth || 1200,
    h: (vv && vv.height) || window.innerHeight || document.documentElement.clientHeight || 800,
  };
}

export function isMobileViewport() {
  return (window.innerWidth || 1200) <= 640;
}

export function clampOrbPosition(x, y) {
  const vp = getViewportRect();
  const sz = getOrbSize();
  return {
    x: Math.max(6, Math.min(vp.w - sz - 6, Math.round(x))),
    y: Math.max(6, Math.min(vp.h - sz - 6, Math.round(y))),
  };
}

export function getOrbPosition() {
  const saved = state.store.settings.orbPosition;
  const sz = getOrbSize();
  if (saved && typeof saved.x === 'number' && typeof saved.y === 'number') {
    return clampOrbPosition(saved.x, saved.y);
  }
  const vp = getViewportRect();
  return clampOrbPosition(vp.w - sz - 14, 110);
}

function getIdleOrbCoords(pos, vp, sz) {
  const EDGE = 46;
  const hideOffset = Math.round(sz * 0.34);
  let x = pos.x;
  let y = pos.y;
  let edge = '';
  if (pos.x <= EDGE) { x = -hideOffset; edge = 'left'; }
  else if (pos.x >= vp.w - sz - EDGE) { x = vp.w - sz + hideOffset; edge = 'right'; }
  else if (pos.y <= EDGE) { y = -hideOffset; edge = 'top'; }
  else if (pos.y >= vp.h - sz - EDGE) { y = vp.h - sz + hideOffset; edge = 'bottom'; }
  return { x, y, edge };
}

export function clearOrbIdleTimer() {
  if (orbIdleTimer) { clearTimeout(orbIdleTimer); orbIdleTimer = null; }
}

export function wakeOrb() {
  clearOrbIdleTimer();
  if (state.orbIdle) { state.orbIdle = false; applyOrbVisualState(); }
}

export function scheduleOrbIdle() {
  clearOrbIdleTimer();
  if (state.panelOpen || state.liteOpen || orbDragging || !state.store.settings.showOrb) return;
  orbIdleTimer = setTimeout(() => {
    if (!state.panelOpen && !state.liteOpen && !orbDragging && state.store.settings.showOrb) {
      state.orbIdle = true;
      applyOrbVisualState();
    }
  }, 2800);
}

export function applyOrbVisualState() {
  const orbEl = uiCtx.getOrbEl();
  if (!orbEl) return;
  const showOrb = state.store.settings.showOrb !== false;
  orbEl.classList.toggle('is-hidden', !showOrb);
  if (!showOrb) return;

  const vp = getViewportRect();
  const sz = getOrbSize();
  const basePos = getOrbPosition();
  const opacity = state.store.settings.orbOpacity ?? 0.96;
  const isAnyOpen = !!(state.panelOpen || state.liteOpen);

  orbEl.style.width = `${sz}px`;
  orbEl.style.height = `${sz}px`;
  const svg = orbEl.querySelector('svg');
  if (svg) {
    const iconSz = Math.round(sz * 0.44);
    svg.style.width = `${iconSz}px`;
    svg.style.height = `${iconSz}px`;
  }
  const autoEdge = state.store.settings.orbAutoEdge !== false;
  const isIdle = !!state.orbIdle && !isAnyOpen && !orbDragging;
  orbEl.style.opacity = String(opacity);
  orbEl.classList.toggle('is-open', isAnyOpen);
  orbEl.classList.toggle('is-idle', isIdle);

  const idleInfo = isIdle && autoEdge
    ? getIdleOrbCoords(basePos, vp, sz)
    : { x: basePos.x, y: basePos.y, edge: '' };
  orbEl.classList.toggle('is-edge-peek', !!idleInfo.edge);
  if (idleInfo.edge) orbEl.setAttribute('data-edge', idleInfo.edge);
  else orbEl.removeAttribute('data-edge');

  orbEl.style.left = `${Math.round(vp.x + idleInfo.x)}px`;
  orbEl.style.top = `${Math.round(vp.y + idleInfo.y)}px`;
  uiCtx.positionOrbBubble?.();
  uiCtx.positionCompanionBubble?.();
}

export function positionLitePanel() {
  const liteEl = uiCtx.getLiteEl ? uiCtx.getLiteEl() : null;
  if (!liteEl || !state.liteOpen) return;
  const vp = getViewportRect();
  const sz = getOrbSize();
  const orbPos = getOrbPosition();
  const gap = 10;
  const margin = 8;
  const isMob = isMobileViewport();

  const savedLite = state.store.settings.litePanelSize;
  const hasSavedW = savedLite && typeof savedLite.w === 'number' && !Number.isNaN(savedLite.w);
  const hasSavedH = savedLite && typeof savedLite.h === 'number' && !Number.isNaN(savedLite.h);
  const defaultW = isMob
    ? Math.min(300, Math.max(220, Math.round(vp.w - margin * 2)))
    : Math.min(340, Math.max(280, Math.round(vp.w * 0.34)));
  const defaultMaxH = isMob
    ? Math.min(460, Math.max(180, Math.round(vp.h * 0.62)))
    : Math.min(560, Math.max(220, Math.round(vp.h * 0.68)));
  const desiredW = hasSavedW
    ? Math.max(200, Math.min(Math.round(vp.w - margin * 2), Math.round(savedLite.w)))
    : defaultW;
  const desiredMaxH = hasSavedH
    ? Math.max(160, Math.min(Math.round(vp.h - margin * 2), Math.round(savedLite.h)))
    : defaultMaxH;

  const leftSpace = Math.floor(orbPos.x - gap - margin);
  const rightSpace = Math.floor(vp.w - (orbPos.x + sz) - gap - margin);
  const topSpace = Math.floor(orbPos.y - gap - margin);
  const bottomSpace = Math.floor(vp.h - (orbPos.y + sz) - gap - margin);

  const bestSideX = rightSpace >= leftSpace ? 'right' : 'left';
  const maxSideX = Math.max(leftSpace, rightSpace);
  const bestSideY = bottomSpace >= topSpace ? 'bottom' : 'top';
  const maxSideY = Math.max(topSpace, bottomSpace);

  let width = desiredW;
  let maxH = desiredMaxH;
  let left = margin;
  let top = margin;

  const canPlaceHorizontally = maxSideX >= 210 && (maxSideX >= desiredW || maxSideX >= maxSideY);
  if (canPlaceHorizontally) {
    width = Math.min(desiredW, maxSideX);
    maxH = desiredMaxH;
    liteEl.style.width = `${width}px`;
    liteEl.style.maxHeight = `${maxH}px`;
    const measuredH = Math.min(maxH, liteEl.offsetHeight || 260);
    left = bestSideX === 'left'
      ? Math.max(margin, orbPos.x - width - gap)
      : Math.min(vp.w - width - margin, orbPos.x + sz + gap);
    top = (orbPos.y + sz / 2) > vp.h * 0.58
      ? orbPos.y + sz - measuredH
      : orbPos.y;
    top = Math.max(margin, Math.min(vp.h - measuredH - margin, top));
  } else {
    width = Math.min(desiredW, Math.max(200, Math.round(vp.w - margin * 2)));
    maxH = Math.max(140, Math.min(desiredMaxH, maxSideY));
    liteEl.style.width = `${width}px`;
    liteEl.style.maxHeight = `${maxH}px`;
    const measuredH = Math.min(maxH, liteEl.offsetHeight || 220);
    top = bestSideY === 'bottom'
      ? Math.min(vp.h - measuredH - margin, orbPos.y + sz + gap)
      : Math.max(margin, orbPos.y - measuredH - gap);
    left = Math.round(orbPos.x + sz / 2 - width / 2);
    left = Math.max(margin, Math.min(vp.w - width - margin, left));
  }

  liteEl.style.left = `${Math.round(vp.x + left)}px`;
  liteEl.style.top = `${Math.round(vp.y + top)}px`;
}

let liteStickyRaf = 0;

export function updateLiteStickyHeaders() {
  const liteEl = uiCtx.getLiteEl ? uiCtx.getLiteEl() : null;
  if (!liteEl || !state.liteOpen) return;
  const bodyEl = liteEl.querySelector('.td-lite-body');
  if (!bodyEl) return;
  const bodyTop = bodyEl.getBoundingClientRect().top;
  bodyEl.querySelectorAll('.td-lite-group').forEach((grp) => {
    const head = Array.from(grp.children).find((el) => el.classList.contains('td-lite-group-head'));
    if (!head) return;
    if (grp.classList.contains('collapsed')) {
      head.classList.remove('is-stuck');
      return;
    }
    const gRect = grp.getBoundingClientRect();
    const hRect = head.getBoundingClientRect();
    const isStuck = gRect.top < bodyTop - 0.5 && gRect.bottom > bodyTop + hRect.height + 4;
    head.classList.toggle('is-stuck', isStuck);
  });
}

export function bindLiteStickyScroll() {
  const liteEl = uiCtx.getLiteEl ? uiCtx.getLiteEl() : null;
  const bodyEl = liteEl?.querySelector('.td-lite-body');
  if (!bodyEl || bodyEl.dataset.tdLiteStickyBound) return;
  bodyEl.dataset.tdLiteStickyBound = '1';
  bodyEl.addEventListener('scroll', () => {
    if (liteStickyRaf) return;
    liteStickyRaf = requestAnimationFrame(() => {
      liteStickyRaf = 0;
      updateLiteStickyHeaders();
    });
  }, { passive: true });
}

export function getDefaultPanelSize() {
  const vp = getViewportRect();
  if (isMobileViewport()) {
    return { w: Math.max(290, Math.min(480, Math.round(vp.w - 16))), h: Math.max(360, Math.min(760, Math.round(vp.h * 0.82))) };
  }
  return { w: Math.min(500, vp.w - 24), h: Math.min(680, vp.h - 32) };
}

export function getPanelSize() {
  const vp = getViewportRect();
  const saved = state.store.settings.panelSize;
  const def = getDefaultPanelSize();
  const rawW = saved && typeof saved.w === 'number' ? saved.w : def.w;
  const rawH = saved && typeof saved.h === 'number' ? saved.h : def.h;
  return {
    w: Math.max(280, Math.min(vp.w - 8, Math.round(rawW))),
    h: Math.max(280, Math.min(vp.h - 8, Math.round(rawH))),
  };
}

export function getPanelPosition(size) {
  const vp = getViewportRect();
  const saved = state.store.settings.panelPosition;
  const x = saved && typeof saved.x === 'number' ? saved.x : Math.round((vp.w - size.w) / 2);
  const y = saved && typeof saved.y === 'number' ? saved.y : Math.round((vp.h - size.h) / 2);
  return {
    x: Math.max(4, Math.min(Math.max(4, vp.w - size.w - 4), Math.round(x))),
    y: Math.max(4, Math.min(Math.max(4, vp.h - size.h - 4), Math.round(y))),
  };
}

export function syncOverlayBounds() {
  const vp = getViewportRect();
  const pad = isMobileViewport() ? 16 : 24;
  const maxModalH = Math.max(220, Math.round(vp.h - pad));
  const tallModalH = Math.min(760, maxModalH);

  [
    uiCtx.getModalLayer(),
    uiCtx.getPreviewLayer(),
    uiCtx.getSelectLayer(),
    uiCtx.getConfirmLayer(),
    uiCtx.getHelpLayer(),
  ].forEach((layer) => {
    if (!layer) return;
    layer.style.left = `${Math.round(vp.x)}px`;
    layer.style.top = `${Math.round(vp.y)}px`;
    layer.style.width = `${Math.round(vp.w)}px`;
    layer.style.height = `${Math.round(vp.h)}px`;
    const modal = layer.querySelector('.td-modal');
    if (modal) {
      if (modal.classList.contains('td-preview-fullscreen')) {
        modal.style.maxHeight = '';
        modal.style.height = '';
      } else {
        modal.style.maxHeight = `${maxModalH}px`;
        if (modal.classList.contains('td-modal-tall')) modal.style.height = `${tallModalH}px`;
        else modal.style.height = '';
      }
    }
  });
}

export function repositionUI() {
  const rootEl = uiCtx.getRootEl();
  const orbEl = uiCtx.getOrbEl();
  const panelEl = uiCtx.getPanelEl();
  if (!rootEl || !orbEl || !panelEl) return;
  const vp = getViewportRect();
  applyOrbVisualState();
  if (state.panelOpen) {
    const isFs = !!state.store.settings.fullscreen;
    panelEl.classList.toggle('is-fullscreen', isFs);
    if (isFs) {
      panelEl.style.left = `${Math.round(vp.x)}px`;
      panelEl.style.top = `${Math.round(vp.y)}px`;
      panelEl.style.width = `${Math.round(vp.w)}px`;
      panelEl.style.height = `${Math.round(vp.h)}px`;
    } else {
      const size = getPanelSize();
      const pos = getPanelPosition(size);
      panelEl.style.width = `${size.w}px`;
      panelEl.style.height = `${size.h}px`;
      panelEl.style.left = `${Math.round(vp.x + pos.x)}px`;
      panelEl.style.top = `${Math.round(vp.y + pos.y)}px`;
    }
  }
  if (state.liteOpen) positionLitePanel();
  uiCtx.positionOrbBubble?.();
  uiCtx.positionCompanionBubble?.();
  syncOverlayBounds();
}

export function updateStickyGroupHeaders() {
  const panelMainEl = uiCtx.getPanelMainEl();
  if (!panelMainEl || !state.panelOpen) return;
  const bodyEl = panelMainEl.querySelector('.td-body');
  if (!bodyEl) return;
  const bodyTop = bodyEl.getBoundingClientRect().top;
  bodyEl.querySelectorAll('.td-group').forEach((grp) => {
    const stickyTop = Array.from(grp.children).find((el) => el.classList.contains('td-group-sticky-top'));
    if (!stickyTop) return;
    if (grp.classList.contains('collapsed')) {
      stickyTop.classList.remove('is-stuck');
      return;
    }
    const gRect = grp.getBoundingClientRect();
    const sRect = stickyTop.getBoundingClientRect();
    const isStuck = gRect.top < bodyTop - 0.5 && gRect.bottom > bodyTop + sRect.height + 6;
    stickyTop.classList.toggle('is-stuck', isStuck);
  });
}

export function bindBodyStickyScroll() {
  const panelMainEl = uiCtx.getPanelMainEl();
  const bodyEl = panelMainEl?.querySelector('.td-body');
  if (!bodyEl || bodyEl.dataset.tdStickyBound) return;
  bodyEl.dataset.tdStickyBound = '1';
  bodyEl.addEventListener('scroll', () => {
    if (stickyRaf) return;
    stickyRaf = requestAnimationFrame(() => {
      stickyRaf = 0;
      updateStickyGroupHeaders();
    });
  }, { passive: true });
}

function clearOrbLongPress() {
  if (orbLongPressTimer) {
    clearTimeout(orbLongPressTimer);
    orbLongPressTimer = null;
  }
}

function onOrbPointerDown(e) {
  const orbEl = uiCtx.getOrbEl();
  if (!orbEl || (e.button !== undefined && e.button !== 0)) return;
  e.preventDefault(); e.stopPropagation(); wakeOrb();
  orbDragging = true; orbMoved = false; orbLongPressFired = false; orbEl.classList.add('is-dragging');
  clearOrbLongPress();
  orbLongPressTimer = setTimeout(() => {
    orbLongPressTimer = null;
    if (orbDragging && !orbMoved) {
      orbLongPressFired = true;
      orbDragging = false;
      orbEl.classList.remove('is-dragging');
      setSuppressClickUntil(Date.now() + 450);
      uiCtx.triggerCompanionOrbInteraction?.();
    }
  }, 520);
  const pos = getOrbPosition();
  orbDragStart = { x: e.clientX, y: e.clientY, orbX: pos.x, orbY: pos.y };
  if (orbEl.setPointerCapture && e.pointerId !== undefined) { try { orbEl.setPointerCapture(e.pointerId); } catch (err) {} }
}

function onOrbPointerMove(e) {
  const orbEl = uiCtx.getOrbEl();
  if (!orbDragging || !orbEl) return;
  const dx = e.clientX - orbDragStart.x, dy = e.clientY - orbDragStart.y;
  if (Math.hypot(dx, dy) > 5) { orbMoved = true; clearOrbLongPress(); }
  if (!orbMoved) return;
  const vp = getViewportRect(), clamped = clampOrbPosition(orbDragStart.orbX + dx, orbDragStart.orbY + dy);
  state.store.settings.orbPosition = clamped;
  orbEl.style.left = `${Math.round(vp.x + clamped.x)}px`; orbEl.style.top = `${Math.round(vp.y + clamped.y)}px`;
  if (state.liteOpen) positionLitePanel();
  uiCtx.positionOrbBubble?.();
  uiCtx.positionCompanionBubble?.();
}

function onOrbPointerUp(e) {
  clearOrbLongPress();
  if (orbLongPressFired) { orbLongPressFired = false; return; }
  const orbEl = uiCtx.getOrbEl();
  if (!orbDragging) return;
  e.preventDefault(); e.stopPropagation(); orbDragging = false; orbEl?.classList.remove('is-dragging');
  if (orbMoved) {
    saveStore(state.store);
    if (state.liteOpen) positionLitePanel();
    scheduleOrbIdle();
  } else {
    setSuppressClickUntil(Date.now() + 450);
    setTimeout(() => {
      if (state.store?.settings?.liteMode && !state.panelOpen) {
        uiCtx.setLiteOpen(!state.liteOpen);
      } else {
        uiCtx.setPanelOpen(!state.panelOpen);
      }
    }, 45);
  }
}

function onOrbClick(e) { e.preventDefault(); e.stopPropagation(); }

function onPanelHeaderPointerDown(e) {
  const panelEl = uiCtx.getPanelEl();
  if (!panelEl || !state.store?.settings?.enablePanelDrag || state.store.settings.fullscreen || (e.button !== undefined && e.button !== 0)) return;
  const header = e.target.closest('[data-drag-handle]');
  if (!header || e.target.closest('button, a, input, select, [data-action]')) return;
  winDragging = true; const pos = getPanelPosition(getPanelSize());
  winDragStart = { x: e.clientX, y: e.clientY, left: pos.x, top: pos.y };
  if (panelEl.setPointerCapture && e.pointerId !== undefined) { try { panelEl.setPointerCapture(e.pointerId); } catch (err) {} }
}

function onResizePointerDown(e) {
  const resizeHandleEl = uiCtx.getResizeHandleEl();
  if (!resizeHandleEl || state.store.settings.fullscreen || (e.button !== undefined && e.button !== 0)) return;
  e.stopPropagation(); e.preventDefault(); winResizing = true;
  const size = getPanelSize(), pos = getPanelPosition(size);
  winResizeStart = { x: e.clientX, y: e.clientY, w: size.w, h: size.h, left: pos.x, top: pos.y };
  if (resizeHandleEl.setPointerCapture && e.pointerId !== undefined) { try { resizeHandleEl.setPointerCapture(e.pointerId); } catch (err) {} }
}

function onPanelPointerMove(e) {
  const panelEl = uiCtx.getPanelEl();
  if (!panelEl) return;
  if (winDragging) {
    const vp = getViewportRect(), size = getPanelSize();
    const nx = Math.max(4, Math.min(Math.max(4, vp.w - size.w - 4), Math.round(winDragStart.left + e.clientX - winDragStart.x)));
    const ny = Math.max(4, Math.min(Math.max(4, vp.h - size.h - 4), Math.round(winDragStart.top + e.clientY - winDragStart.y)));
    state.store.settings.panelPosition = { x: nx, y: ny }; panelEl.style.left = `${Math.round(vp.x + nx)}px`; panelEl.style.top = `${Math.round(vp.y + ny)}px`; return;
  }
  if (winResizing) {
    const vp = getViewportRect(), maxW = Math.max(280, vp.w - winResizeStart.left - 4), maxH = Math.max(280, vp.h - winResizeStart.top - 4);
    const nw = Math.max(280, Math.min(maxW, Math.round(winResizeStart.w + e.clientX - winResizeStart.x)));
    const nh = Math.max(280, Math.min(maxH, Math.round(winResizeStart.h + e.clientY - winResizeStart.y)));
    state.store.settings.panelSize = { w: nw, h: nh }; panelEl.style.width = `${nw}px`; panelEl.style.height = `${nh}px`;
  }
}

function onPanelPointerUp() {
  if (winDragging) { winDragging = false; saveStore(state.store); }
  if (winResizing) { winResizing = false; saveStore(state.store); }
}

function clearDragVisuals() {
  const panelMainEl = uiCtx.getPanelMainEl();
  if (!panelMainEl) return;
  panelMainEl.querySelectorAll('.td-is-dragging').forEach((el) => el.classList.remove('td-is-dragging'));
  panelMainEl.querySelectorAll('.td-drop-before,.td-drop-after,.td-drop-into,.td-drop-active').forEach((el) => {
    el.classList.remove('td-drop-before', 'td-drop-after', 'td-drop-into', 'td-drop-active');
  });
  panelMainEl.querySelector('.td-body')?.classList.remove('is-dragging-group', 'is-dragging-item');
  panelMainEl.querySelector('#td-tools-drawer')?.classList.remove('is-dragging-tool');
}

function onSortGripPointerDown(e) {
  if (!state.store.settings.enableDragSort || (e.button !== undefined && e.button !== 0)) return;
  const grip = e.target.closest('.td-drag-grip'); if (!grip) return;
  e.preventDefault(); e.stopPropagation();
  const dragType = grip.getAttribute('data-drag-type');
  dragOp = {
    type: dragType,
    sourceGroupId: grip.getAttribute('data-group-id') || '',
    itemKey: grip.getAttribute('data-item-key') || '',
    toolId: grip.getAttribute('data-tool-id') || '',
    sourceZone: grip.getAttribute('data-source-zone') || '',
    label: grip.getAttribute('data-drag-label') || '拖拽项',
    startX: e.clientX, startY: e.clientY, active: false, ghostEl: null, dropTarget: null,
  };
}

function onGlobalPointerMove(e) {
  const rootEl = uiCtx.getRootEl();
  const panelMainEl = uiCtx.getPanelMainEl();
  if (!dragOp || !rootEl || !panelMainEl) return;
  if (!dragOp.active) {
    if (Math.hypot(e.clientX - dragOp.startX, e.clientY - dragOp.startY) < 6) return;
    dragOp.active = true;
    const ghost = document.createElement('div'); ghost.className = 'td-drag-ghost'; ghost.textContent = dragOp.label;
    rootEl.appendChild(ghost); dragOp.ghostEl = ghost;
    if (dragOp.type === 'tool') {
      panelMainEl.querySelector('#td-tools-drawer')?.classList.add('is-dragging-tool');
      panelMainEl.querySelector(`.td-tool-item[data-tool-id='${cssEscape(dragOp.toolId)}']`)?.classList.add('td-is-dragging');
    } else {
      panelMainEl.querySelector('.td-body')?.classList.add(dragOp.type === 'group' ? 'is-dragging-group' : 'is-dragging-item');
      if (dragOp.type === 'group') panelMainEl.querySelector(`.td-group[data-group-id='${dragOp.sourceGroupId}']`)?.classList.add('td-is-dragging');
      else panelMainEl.querySelector(`.td-item[data-group-id='${dragOp.sourceGroupId}'][data-item-key='${cssEscape(dragOp.itemKey)}']`)?.classList.add('td-is-dragging');
    }
  }
  if (dragOp.ghostEl) { dragOp.ghostEl.style.left = `${Math.round(e.clientX + 12)}px`; dragOp.ghostEl.style.top = `${Math.round(e.clientY - 18)}px`; }
  if (dragOp.type !== 'tool') {
    const body = panelMainEl.querySelector('.td-body');
    if (body) { const br = body.getBoundingClientRect(); if (e.clientY < br.top + 44) body.scrollTop -= 10; else if (e.clientY > br.bottom - 44) body.scrollTop += 10; }
  }
  panelMainEl.querySelectorAll('.td-drop-before,.td-drop-after,.td-drop-into,.td-drop-active').forEach((el) => {
    el.classList.remove('td-drop-before', 'td-drop-after', 'td-drop-into', 'td-drop-active');
  });
  dragOp.dropTarget = null;
  const hit = document.elementFromPoint(e.clientX, e.clientY); if (!hit || !panelMainEl.contains(hit)) return;

  if (dragOp.type === 'tool') {
    const toolEl = hit.closest('.td-tool-item[data-tool-id]');
    if (toolEl) {
      const tId = toolEl.getAttribute('data-tool-id');
      const tZone = toolEl.getAttribute('data-tools-zone');
      if (!tId || !tZone || tId === dragOp.toolId) return;
      const rect = toolEl.getBoundingClientRect();
      const pos = e.clientX < rect.left + rect.width / 2 ? 'before' : 'after';
      toolEl.classList.add(pos === 'before' ? 'td-drop-before' : 'td-drop-after');
      dragOp.dropTarget = { kind: 'tool', zone: tZone, targetToolId: tId, pos };
      return;
    }
    const zoneEl = hit.closest('[data-tools-zone]');
    if (zoneEl) {
      const tZone = zoneEl.getAttribute('data-tools-zone');
      if (!tZone) return;
      zoneEl.classList.add('td-drop-into');
      dragOp.dropTarget = { kind: 'tool-zone', zone: tZone };
    }
    return;
  }

  if (dragOp.type === 'item') {
    const itemEl = hit.closest('.td-item[data-item-key]');
    if (itemEl) {
      const tGroupId = itemEl.getAttribute('data-group-id'), tKey = itemEl.getAttribute('data-item-key');
      if (tGroupId === dragOp.sourceGroupId && tKey === dragOp.itemKey) return;
      const rect = itemEl.getBoundingClientRect(), pos = e.clientY < rect.top + rect.height / 2 ? 'before' : 'after';
      itemEl.classList.add(pos === 'before' ? 'td-drop-before' : 'td-drop-after');
      dragOp.dropTarget = { kind: 'item', groupId: tGroupId, itemKey: tKey, pos }; return;
    }
    const grpEl = hit.closest('.td-group-head[data-group-id], .td-group-empty[data-group-id], .td-group-items[data-group-id]');
    if (grpEl) {
      const tGroupId = grpEl.getAttribute('data-group-id');
      panelMainEl.querySelector(`.td-group[data-group-id='${tGroupId}'] .td-group-head`)?.classList.add('td-drop-into');
      dragOp.dropTarget = { kind: 'group-append', groupId: tGroupId };
    }
    return;
  }
  if (dragOp.type === 'group') {
    const srcGroupEl = panelMainEl.querySelector(`.td-group[data-group-id='${dragOp.sourceGroupId}']`);
    const rootZone = hit.closest('.td-root-dropzone[data-root-pos]');
    if (rootZone) { rootZone.classList.add('td-drop-active'); dragOp.dropTarget = { kind: 'root', pos: rootZone.getAttribute('data-root-pos') }; return; }
    const headEl = hit.closest('.td-group-head[data-group-id]');
    if (headEl) {
      const tId = headEl.getAttribute('data-group-id'), tGroupEl = headEl.closest('.td-group');
      if (tId === dragOp.sourceGroupId || (srcGroupEl && srcGroupEl.contains(headEl))) return;
      const rect = headEl.getBoundingClientRect(), rel = (e.clientY - rect.top) / Math.max(1, rect.height);
      if (rel < 0.28) { tGroupEl?.classList.add('td-drop-before'); dragOp.dropTarget = { kind: 'group', targetGroupId: tId, pos: 'before' }; }
      else if (rel > 0.72) { tGroupEl?.classList.add('td-drop-after'); dragOp.dropTarget = { kind: 'group', targetGroupId: tId, pos: 'after' }; }
      else { headEl.classList.add('td-drop-into'); dragOp.dropTarget = { kind: 'group', targetGroupId: tId, pos: 'into' }; }
      return;
    }
    const grpEl = hit.closest('.td-group[data-group-id]');
    if (grpEl) {
      const tId = grpEl.getAttribute('data-group-id');
      if (tId === dragOp.sourceGroupId || (srcGroupEl && srcGroupEl.contains(grpEl))) return;
      const rect = grpEl.getBoundingClientRect(), pos = e.clientY < rect.top + rect.height / 2 ? 'before' : 'after';
      grpEl.classList.add(pos === 'before' ? 'td-drop-before' : 'td-drop-after');
      dragOp.dropTarget = { kind: 'group', targetGroupId: tId, pos };
    }
  }
}

function onGlobalPointerUp() {
  if (!dragOp) return; const op = dragOp; dragOp = null;
  op.ghostEl?.remove(); clearDragVisuals();
  if (op.active && op.dropTarget) {
    setSuppressClickUntil(Date.now() + 200);
    const changed = op.type === 'tool' ? performToolDrop(op) : performDrop(op);
    if (changed) uiCtx.renderMain();
  }
}

let gestureTouchStart = null;

function onGestureTouchStart(e) {
  const s = state.store?.settings;
  if (!s || (!s.enableModalSwipeClose && !s.enableEdgeSwipeBack)) return;
  if (!e.touches || e.touches.length !== 1) { gestureTouchStart = null; return; }
  const t = e.touches[0];
  const target = e.target;
  if (!target || target.closest('input, textarea, select, button, [data-scroll-bar], .td-folder-bar')) {
    gestureTouchStart = null;
    return;
  }
  const layer = target.closest('.td-select-layer.is-open, .td-preview-layer.is-open, .td-modal-layer.is-open');
  if (!layer) { gestureTouchStart = null; return; }
  const onHead = !!target.closest('.td-modal-head');
  const onLeftEdge = t.clientX <= 26;
  if ((onHead && s.enableModalSwipeClose) || (onLeftEdge && s.enableEdgeSwipeBack)) {
    gestureTouchStart = { x: t.clientX, y: t.clientY, t: Date.now(), layer, onHead, onLeftEdge };
  } else {
    gestureTouchStart = null;
  }
}

function onGestureTouchEnd(e) {
  const st = gestureTouchStart;
  gestureTouchStart = null;
  if (!st || !e.changedTouches || !e.changedTouches.length) return;
  if (Date.now() - st.t > 700) return;
  const end = e.changedTouches[0];
  const dx = end.clientX - st.x;
  const dy = end.clientY - st.y;
  const s = state.store?.settings || {};

  const closeLayer = () => {
    const btn = st.layer.classList.contains('td-select-layer')
      ? st.layer.querySelector("[data-action='fav-anno-close'], [data-action='fav-bre-close'], [data-action='close-select-popup']")
      : (st.layer.classList.contains('td-preview-layer')
        ? st.layer.querySelector("[data-action='close-preview']")
        : st.layer.querySelector("[data-action='close-modal']"));
    btn?.click();
  };

  if (st.onHead && s.enableModalSwipeClose && dy >= 64 && dy > Math.abs(dx) * 1.4) {
    closeLayer();
    return;
  }
  if (st.onLeftEdge && s.enableEdgeSwipeBack && dx >= 72 && dx > Math.abs(dy) * 1.6) {
    closeLayer();
  }
}

function onHostResize() {
  const rootEl = uiCtx.getRootEl();
  const active = document.activeElement;
  if (active && rootEl && rootEl.contains(active) && ['INPUT', 'TEXTAREA', 'SELECT'].includes(active.tagName)) { syncOverlayBounds(); return; }
  repositionUI();
}

export function bindDragListeners() {
  const orbEl = uiCtx.getOrbEl();
  const panelEl = uiCtx.getPanelEl();
  const resizeHandleEl = uiCtx.getResizeHandleEl();

  orbEl?.addEventListener('pointerdown', onOrbPointerDown);
  orbEl?.addEventListener('pointermove', onOrbPointerMove);
  orbEl?.addEventListener('pointerup', onOrbPointerUp);
  orbEl?.addEventListener('pointercancel', onOrbPointerUp);
  orbEl?.addEventListener('click', onOrbClick);

  panelEl?.addEventListener('pointerdown', onPanelHeaderPointerDown);
  panelEl?.addEventListener('pointerdown', onSortGripPointerDown);
  panelEl?.addEventListener('pointermove', onPanelPointerMove);
  panelEl?.addEventListener('pointerup', onPanelPointerUp);
  panelEl?.addEventListener('pointercancel', onPanelPointerUp);

  resizeHandleEl?.addEventListener('pointerdown', onResizePointerDown);
  resizeHandleEl?.addEventListener('pointermove', onPanelPointerMove);
  resizeHandleEl?.addEventListener('pointerup', onPanelPointerUp);
  resizeHandleEl?.addEventListener('pointercancel', onPanelPointerUp);

  window.addEventListener('pointermove', onGlobalPointerMove);
  window.addEventListener('pointerup', onGlobalPointerUp);
  window.addEventListener('pointercancel', onGlobalPointerUp);
  uiCtx.getRootEl()?.addEventListener('touchstart', onGestureTouchStart, { passive: true });
  uiCtx.getRootEl()?.addEventListener('touchend', onGestureTouchEnd, { passive: true });
  window.addEventListener('resize', onHostResize);
  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', onHostResize);
    window.visualViewport.addEventListener('scroll', onHostResize);
  }
  const ttLayout = getTT()?.api?.layout;
  if (ttLayout && typeof ttLayout.subscribe === 'function') {
    Promise.resolve(ttLayout.subscribe(() => onHostResize()))
      .then((unsub) => {
        if (typeof unsub === 'function') ttLayoutUnsub = unsub;
      })
      .catch(() => {});
  }
}

export function unbindDragListeners() {
  clearOrbIdleTimer();
  clearOrbLongPress();
  if (typeof ttLayoutUnsub === 'function') {
    try { ttLayoutUnsub(); } catch (e) {}
    ttLayoutUnsub = null;
  }
  window.removeEventListener('pointermove', onGlobalPointerMove);
  window.removeEventListener('pointerup', onGlobalPointerUp);
  window.removeEventListener('pointercancel', onGlobalPointerUp);
  uiCtx.getRootEl()?.removeEventListener('touchstart', onGestureTouchStart);
  uiCtx.getRootEl()?.removeEventListener('touchend', onGestureTouchEnd);
  window.removeEventListener('resize', onHostResize);
  if (window.visualViewport) {
    window.visualViewport.removeEventListener('resize', onHostResize);
    window.visualViewport.removeEventListener('scroll', onHostResize);
  }
}
