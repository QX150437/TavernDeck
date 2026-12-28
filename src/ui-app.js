import {
  APP_NAME, APP_SHORT, APP_CN, APP_VERSION, ROOT_ID, EXT_BTN_ID, EXT_SETTINGS_ID,
  hasTH, callTH, notify, escapeHtml, cssEscape, makeItemKey,
  logWarn, logError, syncNotifyRuntimeConfig,
} from './utils.js';
import { setDevUiContext, recordOpStep } from './dev-tools.js';
import {
  state, saveStore, ensureSchemesPool, getVisibleSchemes, getActiveScheme, getSchemeSources, findGroupNode,
  setActiveSchemeId, getEntryAlias, normalizeToolsLayout, flushBackendLogQueue, flushBackendHostLogQueue,
} from './store.js';
import {
  refreshAllCatalogs, resolveGroupItemStatus, getGroupEffectiveRefs, getGroupSubtreeStats,
  getComboStatus, getSceneMatchStatus, getToggleUndoInfo, isItemLockedInGroup, sortGroupsPinnedFirst,
  toggleEntryInGroup, toggleMultiGroupAll, toggleComboInGroup,
} from './catalog.js';
import { syncTopBarButton, cleanupNativeUiHooks } from './native-ui.js';
import { isInActiveChat } from './worldbook-manager.js';
import { stopAiGenerationRequest } from './ai-preset-edit.js';
import {
  flushActiveMergeDraft, scheduleActiveMergeDraftSave, discardPendingCustomMergeDraft,
} from './merge-ui.js';
import {
  scheduleActiveEditDraftSave, flushActiveEditDraft, clearActiveEditDraftOnCancel,
  restoreEntryDraftToDom, clearEntryEditDraft,
} from './edit-draft.js';
import {
  ICONS, ORB_STYLE_OPTIONS, editHistory, setUiContext,
  getSuppressClickUntil, setSuppressClickUntil, confirmDiscardDirtyModal, confirmBySetting, withBtnLoading,
  applyPreviewSnapshot, updatePreviewHistoryButtons, pushEditSnapshot, scheduleEditSnapshot,
} from './ui-common.js';
import { handleQuickInsertClick } from './ui-snippets.js';
import {
  syncEditorSearchHighlights, handleEditorSearchClick,
  handleEditorSearchInput, handleEditorSearchKeydown,
} from './ui-editor-search.js';
import { presetVarsUiModule } from './ui-preset-vars.js';
import {
  getViewportRect, getDefaultPanelSize, getPanelSize, syncOverlayBounds, repositionUI, positionLitePanel,
  wakeOrb, scheduleOrbIdle, applyOrbVisualState, updateStickyGroupHeaders, bindBodyStickyScroll,
  updateLiteStickyHeaders, bindLiteStickyScroll,
  bindDragListeners, unbindDragListeners,
} from './ui-drag.js';
import {
  renderConfirmModal, renderModal, syncPreviewStatusUi, renderPreviewModal,
} from './ui-views.js';
import { groupsUiModule, renderGroupHtml, renderGroupItemsListHtml, getGroupItemsLayoutClass, updatePickerList } from './ui-groups.js';
import { groupToolsUiModule, renderQuickBarHtml, renderScenesBarHtml } from './ui-group-tools.js';
import { groupInsightsUiModule } from './ui-group-insights.js';
import { snapshotsUiModule, updateSnapshotList } from './ui-snapshots.js';
import { mergeDialogsUiModule } from './ui-merge-dialogs.js';
import { mergePanelUiModule, updateDualMergeBody } from './ui-merge-panel.js';
import { presetsUiModule } from './ui-presets.js';
import { regexTestUiModule } from './ui-regex-test.js';
import { regexManagerUiModule, flushRegexAiDraft } from './ui-regex-manager.js';
import { worldbooksUiModule } from './ui-worldbooks.js';
import { personasUiModule, flushPersonaAiDraft } from './ui-personas.js';
import { aiAssistantUiModule, flushAiEditDraft } from './ui-ai-assistant.js';
import { mvuUiModule } from './ui-mvu.js';
import { apiManagerUiModule } from './ui-api-manager.js';
import {
  apiMonitorUiModule, initApiMonitor, destroyApiMonitor, positionOrbBubble, triggerTestApiBubble, syncOrbStatusRing, isApiMonitorBubbleOpen, flushPendingMonitorBubble,
} from './ui-api-monitor.js';
import { assistUiModule, initBrowserFullscreenGuard, destroyBrowserFullscreenGuard } from './ui-assist.js';
import { tagRepairUiModule, flushTagRepairDraft } from './ui-tag-repair.js';
import {
  companionUiModule, initCompanion, destroyCompanion, positionCompanionBubble, hideCompanionBubble, triggerCompanionOrbInteraction,
} from './ui-companion.js';
import { diagnosticsUiModule } from './ui-diagnostics.js';
import { globalSearchUiModule } from './ui-global-search.js';
import { settingsUiModule, renderSelectPopup, ORB_SHAPE_OPTIONS } from './ui-settings.js';
import { toolsUiModule } from './ui-tools.js';
import { helpUiModule, renderHelpModal } from './ui-help.js';
import { favoritesUiModule, initSelectionQuickBar, destroySelectionQuickBar } from './ui-favorites.js';
import { notesUiModule } from './ui-notes.js';
import { charactersUiModule } from './ui-characters.js';

const UI_MODULES = [
  helpUiModule,
  mergeDialogsUiModule,
  mergePanelUiModule,
  groupsUiModule,
  groupToolsUiModule,
  groupInsightsUiModule,
  snapshotsUiModule,
  presetsUiModule,
  regexTestUiModule,
  regexManagerUiModule,
  presetVarsUiModule,
  worldbooksUiModule,
  charactersUiModule,
  personasUiModule,
  aiAssistantUiModule,
  mvuUiModule,
  favoritesUiModule,
  notesUiModule,
  apiManagerUiModule,
  apiMonitorUiModule,
  assistUiModule,
  tagRepairUiModule,
  companionUiModule,
  diagnosticsUiModule,
  globalSearchUiModule,
  settingsUiModule,
  toolsUiModule,
];

let rootEl = null;
let orbEl = null;
let liteEl = null;
let panelEl = null;
let panelMainEl = null;
let resizeHandleEl = null;
let modalLayerEl = null;
let previewLayerEl = null;
let selectLayerEl = null;
let confirmLayerEl = null;
let helpLayerEl = null;

export function syncTopBarUI() {
  syncTopBarButton(ICONS.deck, () => setPanelOpen(!state.panelOpen), state.panelOpen);
}

export function syncExtensionButton() {
  try {
    const enabled = !!state.store.settings.enableExtButton;
    const menu = document.getElementById('extensionsMenu');
    const existing = document.getElementById(EXT_BTN_ID);
    if (!enabled) { if (existing) existing.remove(); return; }
    if (!menu || existing) return;

    const btn = document.createElement('div');
    btn.id = EXT_BTN_ID;
    btn.className = 'list-group-item flex-container flexGap5 interactable';
    btn.setAttribute('tabindex', '0');
    btn.style.cursor = 'pointer';
    btn.innerHTML = `<span style='display:inline-flex;align-items:center;justify-content:center;width:18px;height:18px;color:#6366f1;flex-shrink:0;'>${ICONS.deck}</span><span>总控台</span>`;
    btn.addEventListener('click', (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      setSuppressClickUntil(Date.now() + 450);
      try {
        if (window.$ && window.$('#extensionsMenu').length) window.$('#extensionsMenu').hide();
        else menu.style.display = 'none';
      } catch (err) {
        menu.style.display = 'none';
      }
      setTimeout(() => setPanelOpen(!state.panelOpen), 40);
    });
    menu.appendChild(btn);
  } catch (e) {
    logWarn('同步魔法棒扩展菜单按钮失败', e);
  }
}

export function mountExtensionSettingsPanel() {
  try {
    const container = document.getElementById('extensions_settings2') || document.getElementById('extensions_settings');
    if (!container || document.getElementById(EXT_SETTINGS_ID)) return;
    const wrap = document.createElement('div');
    wrap.id = EXT_SETTINGS_ID;
    wrap.className = 'inline-drawer';
    wrap.innerHTML = `
      <div class='inline-drawer-toggle inline-drawer-header'>
        <b>${APP_CN} ${APP_VERSION}</b>
        <div class='inline-drawer-icon fa-solid fa-circle-chevron-down down'></div>
      </div>
      <div class='inline-drawer-content'>
        <div style='display:grid;grid-template-columns:1fr 1fr;gap:8px;padding:6px 0;'>
          <button type='button' class='menu_button' id='td-ext-open-btn' style='width:100%;margin:0;'>打开总控台</button>
          <button type='button' class='menu_button' id='td-ext-reset-btn' style='width:100%;margin:0;'>重置悬浮球</button>
        </div>
        <small style='opacity:0.75;'>若悬浮球与顶部/魔法棒按钮均已关闭，可随时在此处打开总控台。</small>
      </div>`;
    container.appendChild(wrap);
    wrap.querySelector('#td-ext-open-btn')?.addEventListener('click', () => setPanelOpen(!state.panelOpen));
    wrap.querySelector('#td-ext-reset-btn')?.addEventListener('click', () => {
      state.store.settings.orbPosition = null;
      state.store.settings.panelPosition = null;
      state.store.settings.panelSize = null;
      state.store.settings.fullscreen = false;
      state.store.settings.showOrb = true;
      state.store.settings.orbSize = 50;
      saveStore(state.store);
      repositionUI();
      if (state.panelOpen) renderMain();
      notify('success', '窗口与悬浮球已重置');
    });
  } catch (e) {
    logWarn('挂载扩展设置面板失败', e);
  }
}

const CUSTOM_THEME_CSS_VARS = [
  '--td-accent', '--td-accent-hover', '--td-accent-soft',
  '--td-single', '--td-single-soft',
  '--td-bg', '--td-bg-solid', '--td-surface', '--td-surface-hover',
  '--td-border', '--td-border-strong',
  '--td-text', '--td-text-muted', '--td-text-dim',
  '--td-switch-off', '--td-code-bg',
];

export function applyThemeAttributes() {
  if (!rootEl) return;
  const s = state.store.settings;
  CUSTOM_THEME_CSS_VARS.forEach((k) => rootEl.style.removeProperty(k));
  const customThemes = Array.isArray(s.customThemes) ? s.customThemes : [];
  const customTheme = customThemes.find((t) => t && t.id === s.theme) || null;
  if (customTheme && customTheme.vars && typeof customTheme.vars === 'object') {
    rootEl.setAttribute('data-theme', customTheme.base === 'light' ? 'light' : 'dark');
    CUSTOM_THEME_CSS_VARS.forEach((k) => {
      const v = String(customTheme.vars[k] || '').trim();
      if (v && !/[;{}<>]|url\s*\(/i.test(v)) rootEl.style.setProperty(k, v);
    });
  } else {
    rootEl.setAttribute('data-theme', s.theme || 'dark');
  }

  const orbVal = s.orbStyle || 'indigo';
  const isPresetOrb = ORB_STYLE_OPTIONS.some((o) => o.id === orbVal);
  const customOrb = (Array.isArray(s.customOrbStyles) ? s.customOrbStyles : []).find((o) => o && o.id === orbVal) || null;
  if (isPresetOrb) {
    rootEl.setAttribute('data-orb-style', orbVal);
    rootEl.style.removeProperty('--td-orb-bg');
    rootEl.style.removeProperty('--td-orb-shadow');
    rootEl.style.removeProperty('--td-orb-color');
  } else if (customOrb && customOrb.bg && !/[;{}<>]|url\s*\(/i.test(customOrb.bg)) {
    rootEl.setAttribute('data-orb-style', 'custom');
    rootEl.style.setProperty('--td-orb-bg', customOrb.bg);
    rootEl.style.setProperty('--td-orb-shadow', (customOrb.shadow && !/[;{}<>]|url\s*\(/i.test(customOrb.shadow)) ? customOrb.shadow : '0 10px 28px rgba(0, 0, 0, 0.36), 0 0 0 1px rgba(255, 255, 255, 0.25) inset');
    rootEl.style.setProperty('--td-orb-color', (customOrb.color && !/[;{}<>]|url\s*\(/i.test(customOrb.color)) ? customOrb.color : '#ffffff');
  } else {
    rootEl.setAttribute('data-orb-style', 'custom');
    rootEl.style.setProperty('--td-orb-bg', orbVal);
    rootEl.style.setProperty('--td-orb-shadow', '0 10px 28px rgba(0, 0, 0, 0.36), 0 0 0 1px rgba(255, 255, 255, 0.25) inset');
    let iconColor = '#ffffff';
    const hex = orbVal.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
    if (hex) {
      const h = hex[1].length === 3 ? hex[1].split('').map((c) => c + c).join('') : hex[1];
      const r = parseInt(h.slice(0, 2), 16), g = parseInt(h.slice(2, 4), 16), b = parseInt(h.slice(4, 6), 16);
      if (0.299 * r + 0.587 * g + 0.114 * b > 186) iconColor = '#0f172a';
    }
    rootEl.style.setProperty('--td-orb-color', iconColor);
  }
  if (s.groupTextColor) rootEl.style.setProperty('--td-group-color', s.groupTextColor);
  else rootEl.style.removeProperty('--td-group-color');
  if (s.entryTextColor) rootEl.style.setProperty('--td-entry-color', s.entryTextColor);
  else rootEl.style.removeProperty('--td-entry-color');
  syncNotifyRuntimeConfig(s);
}

export function renderOrb() {
  if (!rootEl || !orbEl) return;
  applyThemeAttributes();
  const orbImg = state.store.settings.orbImage;
  const orbFit = state.store.settings.orbImageFit === 'contain' ? 'contain' : 'cover';
  const shapeId = state.store.settings.orbShape || 'circle';
  const validShape = ORB_SHAPE_OPTIONS.some((x) => x.id === shapeId) ? shapeId : 'circle';

  orbEl.classList.remove('is-shaped');
  orbEl.setAttribute('data-orb-shape', validShape);
  const innerHtml = orbImg
    ? `<img class='td-orb-img ${orbFit === 'contain' ? 'fit-contain' : 'fit-cover'}' src='${escapeHtml(orbImg)}' alt='orb' />`
    : ICONS.deck;
  orbEl.innerHTML = `<div class='td-orb-core'>${innerHtml}</div><span class='td-orb-status-ring' aria-hidden='true'></span><span class='td-orb-badge-dot' aria-hidden='true'></span>`;
  repositionUI();
  scheduleOrbIdle();
}

export function syncEntryStatesUI() {
  if (!panelMainEl || !state.panelOpen) return;
  const activeScheme = getActiveScheme();

  panelMainEl.querySelectorAll("[data-action='toggle-entry'][data-item-key]").forEach((ctrlEl) => {
    const k = ctrlEl.getAttribute('data-item-key');
    const gid = ctrlEl.getAttribute('data-group-id');
    const found = gid ? findGroupNode(activeScheme.groups, gid) : null;
    const refInGroup = found ? getGroupEffectiveRefs(found.group).find((it) => it.key === k)?.ref : null;
    const entry = refInGroup ? resolveGroupItemStatus(refInGroup, activeScheme).entry : state.catalog.byKey.get(k);
    const enabled = entry ? !!entry.enabled : false;
    if (ctrlEl.classList.contains('td-switch') || ctrlEl.classList.contains('td-chip-toggle') || ctrlEl.classList.contains('td-seg-opt')) {
      ctrlEl.classList.toggle('on', enabled);
    }
    const dot = ctrlEl.querySelector('.td-radio-dot');
    if (dot) dot.classList.toggle('on', enabled);
  });

  panelMainEl.querySelectorAll("[data-action='toggle-combo'][data-combo-id]").forEach((cbEl) => {
    const gid = cbEl.getAttribute('data-group-id');
    const cid = cbEl.getAttribute('data-combo-id');
    const combo = (findGroupNode(activeScheme.groups, gid)?.group?.meta?.combos || []).find((c) => c.id === cid);
    if (!combo) return;
    const cst = getComboStatus(combo, activeScheme);
    cbEl.classList.toggle('on', cst.state === 'on');
    cbEl.classList.toggle('is-partial', cst.state === 'partial');
    const metaEl = cbEl.querySelector('.td-chip-toggle-meta') || cbEl.closest('.td-item')?.querySelector('.td-count-tag');
    if (metaEl) metaEl.textContent = `${cst.active}/${cst.valid}`;
  });

  panelMainEl.querySelectorAll('.td-scene-pill[data-scene-id]').forEach((pillEl) => {
    const sid = pillEl.getAttribute('data-scene-id');
    const gid = pillEl.getAttribute('data-group-id');
    const list = gid ? (findGroupNode(activeScheme.groups, gid)?.group?.meta?.scenes || []) : (activeScheme.scenes || []);
    const sc = list.find((s) => s.id === sid);
    if (!sc) return;
    const m = getSceneMatchStatus(sc, activeScheme);
    pillEl.classList.toggle('is-exact', m === 'exact');
    pillEl.classList.toggle('is-partial', m === 'partial');
  });

  panelMainEl.querySelectorAll('.td-group[data-group-id]').forEach((groupEl) => {
    const found = findGroupNode(activeScheme.groups, groupEl.getAttribute('data-group-id'));
    if (!found || found.group.meta?.kind === 'divider') return;
    const g = found.group;
    const stats = getGroupSubtreeStats(g, activeScheme);
    const stickyTop = Array.from(groupEl.children).find((el) => el.classList.contains('td-group-sticky-top'));
    const headEl = stickyTop ? Array.from(stickyTop.children).find((el) => el.classList.contains('td-group-head')) : null;
    if (!headEl) return;
    const countEl = headEl.querySelector('.td-count-tag');
    if (countEl) {
      countEl.textContent = stats.hasChildren
        ? (stats.directTotal > 0 ? `${stats.directActive}/${stats.directTotal} · 全${stats.active}/${stats.total}` : `全${stats.active}/${stats.total}`)
        : `${stats.directActive}/${stats.directTotal}`;
    }
    if (g.mode === 'multi') {
      const groupSw = headEl.querySelector("[data-action='toggle-multi-group']");
      const cValid = g.meta?.cascadeChildren ? stats.valid : stats.directValid;
      const cActive = g.meta?.cascadeChildren ? stats.active : stats.directActive;
      if (groupSw) groupSw.classList.toggle('on', g.meta?.memoryToggle ? (cValid > 0 && cActive > 0) : (cValid > 0 && cActive === cValid));
    }
  });

  const undoBtn = panelMainEl.querySelector("[data-role='gt-undo-btn']");
  if (undoBtn) {
    const info = getToggleUndoInfo();
    undoBtn.style.display = info ? '' : 'none';
    if (info) undoBtn.title = `撤销：${info.label}`;
  }
  const statStrong = panelMainEl.querySelector('.td-stat-pill strong');
  if (statStrong) {
    statStrong.textContent = String(state.catalog.preset.filter((p) => !!p.enabled).length);
  }
  if (state.previewKey) syncPreviewStatusUi();
  if (state.modal?.type === 'picker') updatePickerList();
  if (state.liteOpen) syncLiteEntryStatesUI();
}

function liteGroupMatchesFilter(group, q, enabledOnly, activeScheme) {
  if (group.meta?.kind === 'divider') return !enabledOnly && (!q || String(group.name || '').toLowerCase().includes(q));
  const effRefs = getGroupEffectiveRefs(group);
  const combos = group.meta?.combos || [];
  const nameHit = !q || String(group.name || '').toLowerCase().includes(q);
  const anyItem = effRefs.some(({ ref, key }) => {
    const st = resolveGroupItemStatus(ref, activeScheme);
    if (enabledOnly && !st.entry?.enabled) return false;
    const full = `${st.entry ? st.entry.name : (ref.name || ref.id || key)} ${getEntryAlias(key)}`.toLowerCase();
    return !q || full.includes(q);
  });
  const anyCombo = combos.some((cb) => {
    const cst = getComboStatus(cb, activeScheme);
    if (enabledOnly && cst.state === 'off') return false;
    return !q || `${cb.name} ${cb.alias || ''}`.toLowerCase().includes(q);
  });
  const anyChild = (group.children || []).some((cg) => liteGroupMatchesFilter(cg, q, enabledOnly, activeScheme));
  if (q) return enabledOnly ? (anyItem || anyCombo || anyChild) : (nameHit || anyItem || anyCombo || anyChild);
  return enabledOnly ? (anyItem || anyCombo || anyChild) : true;
}

function renderLiteGroupHtml(group, depth = 0) {
  const activeScheme = getActiveScheme();
  const gp = state.store.settings.groupPanel || {};
  const lq = (state.liteSearch || '').trim().toLowerCase();
  const enabledOnly = !!gp.liteEnabledOnly;
  const pinnedOnly = !!gp.litePinnedOnly;
  if (depth === 0 && pinnedOnly && !group.meta?.pinned) return '';
  if ((lq || enabledOnly) && !liteGroupMatchesFilter(group, lq, enabledOnly, activeScheme)) return '';
  if (group.meta?.kind === 'divider') {
    const dStyle = group.meta?.color ? `style='color:${escapeHtml(group.meta.color)};'` : '';
    return `<div class='td-lite-divider' ${dStyle}>${escapeHtml(group.name)}</div>`;
  }
  const effRefs = getGroupEffectiveRefs(group);
  const combos = group.meta?.combos || [];
  const children = group.children || [];
  const isMulti = group.mode === 'multi';
  const isMemory = isMulti && !!group.meta?.memoryToggle;
  const layout = group.meta?.layout || 'list';
  const isCompact = layout === 'chips' || layout === 'segmented';
  const stats = getGroupSubtreeStats(group, activeScheme);
  const cValid = group.meta?.cascadeChildren ? stats.valid : stats.directValid;
  const cActive = group.meta?.cascadeChildren ? stats.active : stats.directActive;
  const isSwitchOn = isMemory ? (cValid > 0 && cActive > 0) : (cValid > 0 && cActive === cValid);
  const groupNameHit = !!lq && String(group.name || '').toLowerCase().includes(lq);

  const visibleCombos = combos.filter((cb) => {
    const cst = getComboStatus(cb, activeScheme);
    if (enabledOnly && cst.state === 'off') return false;
    return !lq || groupNameHit || `${cb.name} ${cb.alias || ''}`.toLowerCase().includes(lq);
  });
  const visibleRefs = effRefs.filter(({ ref, key }) => {
    const st = resolveGroupItemStatus(ref, activeScheme);
    if (enabledOnly && !st.entry?.enabled) return false;
    return !lq || groupNameHit || `${st.entry ? st.entry.name : (ref.name || ref.id || key)} ${getEntryAlias(key)}`.toLowerCase().includes(lq);
  });

  const combosHtml = visibleCombos.map((cb) => {
    const cst = getComboStatus(cb, activeScheme);
    const label = cb.alias || cb.name;
    const cls = cst.state === 'on' ? 'on' : (cst.state === 'partial' ? 'is-partial' : '');
    if (isCompact) {
      return `<button type='button' class='${layout === 'segmented' ? 'td-seg-opt' : 'td-chip-toggle'} is-combo td-lite-chip ${cls}' data-action='lite-toggle-combo' data-group-id='${escapeHtml(group.id)}' data-combo-id='${escapeHtml(cb.id)}' title='${escapeHtml(cb.name)} (${cst.active}/${cst.valid})'><span class='td-chip-toggle-dot'></span><span class='td-chip-toggle-name'>${escapeHtml(label)}</span></button>`;
    }
    return `
      <div class='td-lite-item is-combo' data-group-id='${escapeHtml(group.id)}' data-combo-id='${escapeHtml(cb.id)}'>
        <span class='td-lite-item-name' title='${escapeHtml(cb.name)}'>⚡ ${escapeHtml(label)}</span>
        <button type='button' class='td-switch sm ${cls}' data-action='lite-toggle-combo' data-group-id='${escapeHtml(group.id)}' data-combo-id='${escapeHtml(cb.id)}'></button>
      </div>`;
  }).join('');

  const itemsHtml = visibleRefs.map(({ ref, key: k }) => {
    const st = resolveGroupItemStatus(ref, activeScheme);
    const entry = st.entry;
    const enabled = entry ? !!entry.enabled : false;
    const name = entry ? entry.name : (ref.name || ref.id || ref.uid || k);
    const displayName = getEntryAlias(k) || name;
    const unavailable = !entry;
    const locked = isItemLockedInGroup(group, k);
    if (isCompact) {
      return `<button type='button' class='${layout === 'segmented' ? 'td-seg-opt' : 'td-chip-toggle'} td-lite-chip ${enabled ? 'on' : ''} ${!isMulti ? 'is-single' : ''} ${locked ? 'is-locked' : ''}' data-action='lite-toggle-entry' data-group-id='${escapeHtml(group.id)}' data-item-key='${escapeHtml(k)}' ${unavailable ? 'disabled' : ''} title='${escapeHtml(name)}${locked ? '（已锁定）' : ''}'>${layout === 'chips' ? "<span class='td-chip-toggle-dot'></span>" : ''}<span class='td-chip-toggle-name'>${escapeHtml(displayName)}</span>${locked ? "<span class='td-lock-glyph'>🔒</span>" : ''}</button>`;
    }
    const previewBtn = !unavailable
      ? `<button type='button' class='td-icon-btn td-lite-preview-btn' data-action='lite-preview-entry' data-group-id='${escapeHtml(group.id)}' data-item-key='${escapeHtml(k)}' title='预览条目'>${ICONS.eye}</button>`
      : '';
    const ctrl = isMulti
      ? `<button type='button' class='td-switch sm ${enabled ? 'on' : ''}' data-action='lite-toggle-entry' data-group-id='${escapeHtml(group.id)}' data-item-key='${escapeHtml(k)}' ${unavailable ? 'disabled' : ''}></button>`
      : `<button type='button' class='td-radio-btn' data-action='lite-toggle-entry' data-group-id='${escapeHtml(group.id)}' data-item-key='${escapeHtml(k)}' ${unavailable ? 'disabled' : ''}><span class='td-radio-dot ${enabled ? 'on' : ''}'></span></button>`;
    return `
      <div class='td-lite-item ${unavailable ? 'is-disabled' : ''} ${locked ? 'is-locked' : ''}' data-group-id='${escapeHtml(group.id)}' data-item-key='${escapeHtml(k)}'>
        <span class='td-lite-item-name' title='${escapeHtml(name)}'>${locked ? '🔒 ' : ''}${escapeHtml(displayName)}</span>
        ${previewBtn}
        ${ctrl}
      </div>`;
  }).join('');

  const childrenHtml = children.length > 0
    ? `<div class='td-lite-children'>${sortGroupsPinnedFirst(children).map((cg) => renderLiteGroupHtml(cg, depth + 1)).join('')}</div>`
    : '';
  const bodyItems = combosHtml || itemsHtml
    ? (isCompact ? `<div class='td-lite-items ${layout === 'segmented' ? 'is-segmented' : 'is-chips'}'>${combosHtml}${itemsHtml}</div>` : `${combosHtml}${itemsHtml}`)
    : (children.length === 0 ? `<div class='td-lite-empty'>暂无条目</div>` : '');
  const cntText = stats.hasChildren && stats.directTotal === 0 ? `全${stats.active}/${stats.total}` : `${stats.directActive}/${stats.directTotal}`;
  const gColor = group.meta?.color || '';
  const gStyle = gColor ? `style='border-left:3px solid ${escapeHtml(gColor)};'` : '';
  const isCollapsed = !!group.collapsed && !lq && !enabledOnly;

  return `
    <div class='td-lite-group ${depth > 0 ? 'is-nested' : ''} ${isCollapsed ? 'collapsed' : ''}' data-group-id='${escapeHtml(group.id)}' ${gStyle}>
      <div class='td-lite-group-head' style='--td-lite-sticky-z:${10 + Math.min(depth, 6) * 2};' data-action='lite-toggle-collapse' data-group-id='${escapeHtml(group.id)}'>
        <span class='td-chevron'>${ICONS.chevron}</span>
        <span class='td-lite-group-name' title='${escapeHtml(group.name)}'>${escapeHtml(group.name)}</span>
        <span class='td-lite-count'>${cntText}</span>
        ${isMulti ? `<button type='button' class='td-switch sm ${isSwitchOn ? 'on' : ''}' data-action='lite-toggle-multi-group' data-group-id='${escapeHtml(group.id)}' data-stop-collapse='1'></button>` : ''}
      </div>
      <div class='td-lite-group-body'>${bodyItems}${childrenHtml}</div>
    </div>`;
}

function buildLiteBodyHtml() {
  const activeScheme = getActiveScheme();
  if (activeScheme.groups.length === 0) {
    return `<div class='td-lite-empty' style='padding:18px 8px;'>当前方案暂无分组，点右上角展开完整版添加</div>`;
  }
  const html = sortGroupsPinnedFirst(activeScheme.groups).map((g) => renderLiteGroupHtml(g, 0)).join('');
  return html.trim() ? html : `<div class='td-lite-empty' style='padding:14px 8px;'>当前搜索或筛选下无匹配项</div>`;
}

export function renderLitePanel() {
  if (!liteEl) return;
  if (!state.liteOpen) {
    liteEl.classList.remove('is-open');
    liteEl.innerHTML = '';
    return;
  }
  const vis = getVisibleSchemes(state.presetName);
  const activeScheme = getActiveScheme();
  const undoInfo = getToggleUndoInfo();
  const schemeHtml = vis.schemes.length > 1
    ? `<select class='td-select td-lite-scheme-sel' id='td-lite-scheme-select' title='切换方案'>${vis.schemes.map((s) => `<option value='${escapeHtml(s.id)}' ${s.id === activeScheme.id ? 'selected' : ''}>${escapeHtml(s.name)}</option>`).join('')}</select>`
    : `<span class='td-lite-title'>${escapeHtml(activeScheme.name)}</span>`;
  const scenesHtml = renderScenesBarHtml(activeScheme.scenes || [], null, activeScheme);
  const searchBarHtml = state.liteSearchOpen
    ? `<div class='td-lite-search-row'><div class='td-search-input-wrap'><input type='text' class='td-search-input td-lite-search-inp' id='td-lite-search-input' placeholder='搜索组名/条目/别名...' value='${escapeHtml(state.liteSearch || '')}' />${state.liteSearch ? `<button type='button' class='td-search-clear' data-action='lite-clear-search'>${ICONS.close}</button>` : ''}</div></div>`
    : '';

  liteEl.innerHTML = `
    <div class='td-lite-head'>
      ${schemeHtml}
      <button type='button' class='td-icon-btn ${undoInfo ? '' : 'is-hidden-btn'}' data-action='gt-undo-toggle' data-role='lite-undo-btn' style='${undoInfo ? '' : 'display:none;'}' title='${undoInfo ? `撤销：${escapeHtml(undoInfo.label)}` : '撤销上次开关'}'>${ICONS.undo}</button>
      <button type='button' class='td-icon-btn ${state.store.settings.groupPanel?.touchLock ? 'is-lock-active' : ''}' data-action='gi-toggle-touch-lock' title='防误触锁'>${state.store.settings.groupPanel?.touchLock ? '🔒' : '🔓'}</button>
      <button type='button' class='td-icon-btn ${state.liteSearchOpen || state.liteSearch ? 'is-active' : ''}' data-action='lite-toggle-search' title='搜索条目'>${ICONS.code}</button>
      <button type='button' class='td-icon-btn ${state.store.settings.groupPanel?.litePinnedOnly ? 'is-active' : ''}' data-action='lite-toggle-pinned-only' title='仅看置顶分组'>📌</button>
      <button type='button' class='td-icon-btn ${state.store.settings.groupPanel?.liteEnabledOnly ? 'is-active' : ''}' data-action='lite-toggle-enabled-only' title='仅看已启用'>${ICONS.check}</button>
      <button type='button' class='td-icon-btn' data-action='open-alias-manager' title='短别名管理（含 AI 生成）'>${ICONS.sparkles}</button>
      <button type='button' class='td-icon-btn' data-action='lite-open-full' title='展开完整控制台'>${ICONS.maximize}</button>
      <button type='button' class='td-icon-btn' data-action='lite-close' title='收起'>${ICONS.close}</button>
    </div>
    ${searchBarHtml}
    ${scenesHtml}
    <div class='td-lite-body td-scroll ${state.store.settings.groupPanel?.touchLock ? 'is-touch-locked' : ''}'>${buildLiteBodyHtml()}</div>`;
  liteEl.classList.add('is-open');
  bindLiteStickyScroll();
  updateLiteStickyHeaders();
  requestAnimationFrame(() => { positionLitePanel(); updateLiteStickyHeaders(); });
}

export function syncLiteEntryStatesUI() {
  if (!liteEl || !state.liteOpen) return;
  const activeScheme = getActiveScheme();
  const undoBtn = liteEl.querySelector("[data-role='lite-undo-btn']");
  if (undoBtn) {
    const info = getToggleUndoInfo();
    undoBtn.style.display = info ? '' : 'none';
    if (info) undoBtn.title = `撤销：${info.label}`;
  }
  liteEl.querySelectorAll("[data-action='lite-toggle-entry'][data-item-key]").forEach((ctrlEl) => {
    const k = ctrlEl.getAttribute('data-item-key');
    const gid = ctrlEl.getAttribute('data-group-id');
    const found = gid ? findGroupNode(activeScheme.groups, gid) : null;
    const refInGroup = found ? getGroupEffectiveRefs(found.group).find((it) => it.key === k)?.ref : null;
    const entry = refInGroup ? resolveGroupItemStatus(refInGroup, activeScheme).entry : state.catalog.byKey.get(k);
    const enabled = entry ? !!entry.enabled : false;
    if (ctrlEl.classList.contains('td-switch') || ctrlEl.classList.contains('td-chip-toggle') || ctrlEl.classList.contains('td-seg-opt')) {
      ctrlEl.classList.toggle('on', enabled);
    }
    ctrlEl.querySelector('.td-radio-dot')?.classList.toggle('on', enabled);
  });
  liteEl.querySelectorAll("[data-action='lite-toggle-combo'][data-combo-id]").forEach((cbEl) => {
    const gid = cbEl.getAttribute('data-group-id');
    const cid = cbEl.getAttribute('data-combo-id');
    const combo = (findGroupNode(activeScheme.groups, gid)?.group?.meta?.combos || []).find((c) => c.id === cid);
    if (!combo) return;
    const cst = getComboStatus(combo, activeScheme);
    cbEl.classList.toggle('on', cst.state === 'on');
    cbEl.classList.toggle('is-partial', cst.state === 'partial');
  });
  liteEl.querySelectorAll('.td-scene-pill[data-scene-id]').forEach((pillEl) => {
    const sc = (activeScheme.scenes || []).find((s) => s.id === pillEl.getAttribute('data-scene-id'));
    if (!sc) return;
    const m = getSceneMatchStatus(sc, activeScheme);
    pillEl.classList.toggle('is-exact', m === 'exact');
    pillEl.classList.toggle('is-partial', m === 'partial');
  });
  liteEl.querySelectorAll('.td-lite-group[data-group-id]').forEach((grpEl) => {
    const found = findGroupNode(activeScheme.groups, grpEl.getAttribute('data-group-id'));
    if (!found || found.group.meta?.kind === 'divider') return;
    const g = found.group;
    const stats = getGroupSubtreeStats(g, activeScheme);
    const headEl = Array.from(grpEl.children).find((el) => el.classList.contains('td-lite-group-head'));
    if (!headEl) return;
    const cntEl = headEl.querySelector('.td-lite-count');
    if (cntEl) cntEl.textContent = stats.hasChildren && stats.directTotal === 0 ? `全${stats.active}/${stats.total}` : `${stats.directActive}/${stats.directTotal}`;
    if (g.mode === 'multi') {
      const sw = headEl.querySelector("[data-action='lite-toggle-multi-group']");
      const cValid = g.meta?.cascadeChildren ? stats.valid : stats.directValid;
      const cActive = g.meta?.cascadeChildren ? stats.active : stats.directActive;
      sw?.classList.toggle('on', g.meta?.memoryToggle ? (cValid > 0 && cActive > 0) : (cValid > 0 && cActive === cValid));
    }
  });
}

export function setLiteOpen(open) {
  state.liteOpen = !!open;
  if (state.liteOpen) {
    state.panelOpen = false;
    panelEl?.classList.remove('is-open');
    wakeOrb();
    renderLitePanel();
    applyOrbVisualState();
    refreshAllCatalogs()
      .then(() => { if (state.liteOpen) syncLiteEntryStatesUI(); })
      .catch(() => {});
  } else {
    renderLitePanel();
    applyOrbVisualState();
    scheduleOrbIdle();
  }
}

function updateGroupItemsDom(groupId) {
  if (!panelMainEl || !state.panelOpen) return;
  const found = findGroupNode(getActiveScheme().groups, groupId);
  if (!found) return;
  const groupEl = panelMainEl.querySelector(`.td-group[data-group-id='${groupId}']`);
  if (!groupEl) return;
  const bodyEl = Array.from(groupEl.children).find((el) => el.classList.contains('td-group-body'));
  if (!bodyEl) return;
  let itemsBox = Array.from(bodyEl.children).find((el) => el.classList.contains('td-group-items'));
  const layoutCls = getGroupItemsLayoutClass(found.group);
  const html = renderGroupItemsListHtml(found.group);
  if (itemsBox) {
    itemsBox.className = `td-group-items ${layoutCls}`.trim();
    itemsBox.innerHTML = html;
  } else if (html) {
    itemsBox = document.createElement('div');
    itemsBox.className = `td-group-items ${layoutCls}`.trim();
    itemsBox.setAttribute('data-group-id', groupId);
    itemsBox.innerHTML = html;
    const childrenEl = Array.from(bodyEl.children).find((el) => el.classList.contains('td-group-children'));
    bodyEl.insertBefore(itemsBox, childrenEl || null);
  }
  const q = (state.groupSearch[groupId] || '').trim();
  if (q) groupEl.classList.remove('collapsed');
  updateStickyGroupHeaders();
}

const TOOLS_ZONES = [
  { id: 'common', label: '常用功能' },
  { id: 'tools', label: '编辑与版本' },
  { id: 'system', label: '系统与维护' },
];

function buildToolsDrawerHtml(snapCount, inCharChat) {
  const dragEnabled = !!state.store.settings.enableDragSort;
  const layout = normalizeToolsLayout(state.store.settings.toolsLayout);
  const defs = {
    presetManager: { action: 'open-preset-manager', icon: ICONS.layers, label: '预设管理' },
    worldbookManager: { action: 'open-worldbook-manager', icon: ICONS.layers, label: '世界书管理' },
    characterManager: { action: 'open-character-manager', icon: ICONS.idCard, label: '角色卡管理' },
    personaManager: { action: 'open-persona-manager', icon: ICONS.user, label: 'User 人设' },
    mvuViewer: { action: 'open-mvu-viewer', icon: ICONS.eye, label: 'MVU 变量查看', visible: inCharChat },
    favorites: { action: 'open-favorites', icon: ICONS.bookmark, label: '收藏夹' },
    notes: { action: 'open-notes', icon: ICONS.note, label: '聊天笔记' },
    companion: { action: 'open-companion-center', icon: ICONS.messageSquare, label: '陪伴助手' },
    assistCenter: { action: 'open-assist-center', icon: ICONS.sparkles, label: '辅助中心' },
    snapshots: { action: 'open-snapshots', icon: ICONS.camera, label: '快照中心', badge: snapCount > 0 ? ` (${snapCount})` : '' },
    globalSearch: { action: 'open-global-search', icon: ICONS.code, label: '全局搜索' },
    presetMerge: { action: 'open-preset-merge', icon: ICONS.gitMerge, label: '预设对比缝合' },
    wbMerge: { action: 'open-wb-merge', icon: ICONS.gitMerge, label: '世界书对比缝合' },
    regexManager: { action: 'open-regex-manager', icon: ICONS.code, label: '正则管理' },
    apiManager: { action: 'open-api-manager', icon: ICONS.link, label: 'API 管理' },
    storageManager: { action: 'open-storage-manager', icon: ICONS.database, label: '存储空间' },
    logs: { action: 'open-logs', icon: ICONS.code, label: '运行日志' },
  };

  const hintHtml = dragEnabled
    ? "<div class='td-tools-drag-hint'>拖拽模式已开启：按住左侧手柄可排序或跨区移动</div>"
    : '';

  const sectionsHtml = TOOLS_ZONES.map((zone) => {
    const visibleIds = (layout[zone.id] || []).filter((id) => defs[id] && defs[id].visible !== false);
    if (visibleIds.length === 0 && !dragEnabled) return '';
    const contentHtml = visibleIds.length > 0
      ? visibleIds.map((id, idx) => {
          const d = defs[id];
          const isFull = visibleIds.length % 2 === 1 && idx === visibleIds.length - 1;
          const gripHtml = dragEnabled
            ? `<span class='td-drag-grip td-tool-grip' data-drag-type='tool' data-tool-id='${escapeHtml(id)}' data-source-zone='${escapeHtml(zone.id)}' data-drag-label='${escapeHtml(d.label)}' title='按住拖拽排序或跨区移动'>${ICONS.gripDots}</span>`
            : '';
          return `
            <div class='td-tool-item ${dragEnabled ? 'is-draggable' : ''} ${isFull ? 'is-full' : ''}' data-tool-id='${escapeHtml(id)}' data-tools-zone='${escapeHtml(zone.id)}'>
              ${gripHtml}
              <button class='td-btn td-tool-btn' data-action='${escapeHtml(d.action)}'>${d.icon} <span>${escapeHtml(d.label)}${escapeHtml(d.badge || '')}</span></button>
            </div>`;
        }).join('')
      : `<div class='td-tools-empty-zone' data-tools-zone='${escapeHtml(zone.id)}'>拖至此处放入「${escapeHtml(zone.label)}」</div>`;

    return `
      <div class='td-tools-sec' data-tools-zone='${escapeHtml(zone.id)}'>
        <div class='td-tools-sec-head'>
          <span>${escapeHtml(zone.label)}</span>
          <span class='td-tools-sec-count'>${visibleIds.length}</span>
        </div>
        <div class='td-drawer-grid td-tools-sec-grid' data-tools-zone='${escapeHtml(zone.id)}'>${contentHtml}</div>
      </div>`;
  }).join('');

  return `${hintHtml}<div class='td-tools-sections'>${sectionsHtml}</div>`;
}

function buildGroupListHtml() {
  const activeScheme = getActiveScheme();
  if (activeScheme.groups.length === 0) {
    return `
      <div class='td-empty'>
        <div class='td-empty-icon'>${ICONS.layers}</div>
        <div class='td-empty-title'>方案「${escapeHtml(activeScheme.name)}」暂无分组</div>
        <div class='td-empty-desc'>可手动新建分组，或使用「一键智能建组」直接从预设/脚本文件夹/世界书/正则生成。</div>
        <div style='display:flex;gap:8px;flex-wrap:wrap;justify-content:center;'>
          <button class='td-btn primary' data-action='new-group'>${ICONS.plus} 新建分组</button>
          <button class='td-btn' data-action='gt-open-smart-build'>${ICONS.layers} 智能建组</button>
        </div>
      </div>`;
  }
  const rendered = sortGroupsPinnedFirst(activeScheme.groups).map((g) => renderGroupHtml(g, 0)).join('');
  if (!rendered.trim()) {
    return `
      <div class='td-empty'>
        <div class='td-empty-title'>未找到匹配的分组或条目</div>
        <div class='td-empty-desc'>当前搜索或筛选条件下没有命中项。</div>
        <button class='td-btn' data-action='gt-reset-global-filter'>清空搜索与筛选</button>
      </div>`;
  }
  return `
    <div class='td-root-dropzone' data-root-pos='top'>拖至此处放到顶部（设为顶级分组）</div>
    ${rendered}
    <div class='td-root-dropzone' data-root-pos='bottom'>拖至此处放到底部（设为顶级分组）</div>`;
}

export function renderMainBodyOnly() {
  if (!panelMainEl || !state.panelOpen) return;
  const bodyEl = panelMainEl.querySelector('.td-body');
  if (!bodyEl) { renderMain(); return; }
  const prevScrollTop = bodyEl.scrollTop;
  bodyEl.innerHTML = buildGroupListHtml();
  if (prevScrollTop > 0) bodyEl.scrollTop = prevScrollTop;
  bindBodyStickyScroll();
  updateStickyGroupHeaders();
}

export function renderMain() {
  if (!panelMainEl) return;
  if (!state.panelOpen) { panelMainEl.innerHTML = ''; return; }
  const pool = ensureSchemesPool();
  const visInfo = getVisibleSchemes(state.presetName);
  const activeScheme = getActiveScheme();
  const enabledPresetTotal = state.catalog.preset.filter((p) => !!p.enabled).length;
  const snapCount = (state.store.snapshots || []).length;
  const isFs = !!state.store.settings.fullscreen;
  const showCtrl = !!state.store.settings.showControlBar;
  const showTools = !!state.store.settings.showToolsDrawer && !showCtrl;
  const inCharChat = (state.hasCharacter || (hasTH('getCurrentCharacterName') && !!callTH('getCurrentCharacterName'))) && isInActiveChat();
  const prevBody = panelMainEl.querySelector('.td-body');
  const prevScrollTop = prevBody ? prevBody.scrollTop : 0;

  const presetList = (state.presetNames || []).filter((n) => n && n !== 'in_use');
  if (state.presetName && state.presetName !== 'in_use' && !presetList.includes(state.presetName)) {
    presetList.unshift(state.presetName);
  }
  const presetOptions = presetList
    .map((pName) => `<option value='${escapeHtml(pName)}' ${pName === state.presetName ? 'selected' : ''}>${escapeHtml(pName)}</option>`)
    .join('');
  const activeSources = getSchemeSources(activeScheme);
  const schemeOptions = visInfo.schemes
    .map((s) => {
      const srcs = getSchemeSources(s);
      const srcSuffix = srcs.length > 0 ? ` · ${srcs.length}源` : '';
      return `<option value='${escapeHtml(s.id)}' ${s.id === activeScheme.id ? 'selected' : ''}>${escapeHtml(s.name)} (${(s.groups || []).length} 组${srcSuffix})</option>`;
    })
    .join('');

  panelEl?.classList.toggle('is-panel-drag', !!state.store.settings.enablePanelDrag);
  panelMainEl.innerHTML = `
    <div class='td-header' data-drag-handle='1'>
      <div class='td-brand'>
        <div class='td-brand-title'>${APP_SHORT} <span class='td-ver'>${APP_VERSION}</span></div>
      </div>
      <div class='td-header-actions'>
        <button class='td-icon-btn ${showTools ? 'is-active' : ''}' data-action='toggle-tools-drawer' title='工具箱（预设/世界书/缝合/快照/日志）'>${ICONS.toolbox}</button>
        <button class='td-icon-btn ${showCtrl ? 'is-active' : ''}' data-action='toggle-control-bar' title='方案与预设栏'>${ICONS.sliders}</button>
        <button class='td-icon-btn' data-action='toggle-fullscreen' title='${isFs ? '退出全屏' : '全屏显示'}'>${isFs ? ICONS.minimize : ICONS.maximize}</button>
        <button class='td-icon-btn' data-action='open-settings' title='设置与主题'>${ICONS.settings}</button>
        <button class='td-icon-btn' data-action='open-help' data-help-key='main' title='功能说明'>${ICONS.help}</button>
        <button class='td-icon-btn' data-action='close-panel' title='收起面板'>${ICONS.close}</button>
      </div>
    </div>
    <div class='td-control-drawer ${showTools ? 'is-open' : ''}' id='td-tools-drawer'>
      ${buildToolsDrawerHtml(snapCount, inCharChat)}
    </div>
    <div class='td-control-drawer ${showCtrl ? 'is-open' : ''}' id='td-scheme-drawer'>
      <div class='td-bar-row'>
        <span class='td-bar-label'>预设</span>
        <select class='td-select' id='td-preset-select'>${presetOptions}</select>
        <button class='td-icon-btn ${visInfo.isBound ? 'accent' : ''}' data-action='open-bindings' title='${visInfo.isBound ? '当前预设已绑定专属方案（点击管理）' : '为当前预设绑定方案（未绑定时显示全部）'}'>${ICONS.link}</button>
        <button class='td-icon-btn' data-action='refresh' title='同步酒馆状态'>${ICONS.refresh}</button>
      </div>
      <div class='td-bar-row'>
        <span class='td-bar-label'>方案</span>
        <select class='td-select' id='td-scheme-select'>${schemeOptions}</select>
        <button class='td-icon-btn accent' data-action='new-scheme' title='新建方案'>${ICONS.plus}</button>
        <button class='td-icon-btn' data-action='duplicate-scheme' title='复制当前方案'>${ICONS.copy}</button>
        <button class='td-icon-btn' data-action='rename-scheme' title='重命名方案'>${ICONS.edit}</button>
        ${pool.length > 1 ? `<button class='td-icon-btn danger' data-action='delete-scheme' title='删除当前方案'>${ICONS.trash}</button>` : ''}
      </div>
      <div class='td-drawer-actions'>
        <div class='td-stat-pill' title='${escapeHtml(activeSources.length > 0 ? `当前方案来源：${activeSources.join('、')}` : '当前方案未绑定源')}'><span>启用 <strong>${enabledPresetTotal}</strong>/${state.catalog.preset.length} · ${activeSources.length > 0 ? `已绑 ${activeSources.length} 源` : '未指定源'}</span></div>
        <div style='display:flex;align-items:center;gap:6px;flex-shrink:0;'>
          <span style='display:inline-flex;align-items:center;gap:4px;font-size:11.5px;color:var(--td-text-muted);' title='关闭后，通过分组开关预设条目时不重绘酒馆原生预设列表，可大幅减少大型预设卡顿'>
            <span>原生重绘</span>
            <button type='button' class='td-switch sm ${state.store.settings.renderNativeOnToggle ? 'on' : ''}' data-action='toggle-render-native-on-toggle'></button>
          </span>
          <button class='td-btn primary' data-action='new-group'>${ICONS.plus} 新建分组</button>
        </div>
      </div>
      <div class='td-gp-prefs-row'>
        <button type='button' class='td-chip sm ${state.store.settings.groupPanel?.showQuickBar !== false ? 'active' : ''}' data-action='gt-toggle-quickbar'>快捷条</button>
        <button type='button' class='td-chip sm ${state.store.settings.groupPanel?.useAliasInMain ? 'active' : ''}' data-action='gt-toggle-use-alias'>主面板短别名</button>
        <button type='button' class='td-chip sm' data-action='gt-cycle-chip-cols'>矩阵列:${{ auto: '自动', 2: '2列', 3: '3列' }[String(state.store.settings.groupPanel?.chipCols || 'auto')]}</button>
        <button type='button' class='td-chip sm' data-action='open-alias-manager'>短别名</button>
        <button type='button' class='td-chip sm' data-action='gt-open-scenes'>场景</button>
        <button type='button' class='td-chip sm' data-action='gt-open-smart-build'>智能建组</button>
        <button type='button' class='td-chip sm' data-action='gi-open-unassigned'>未归组</button>
        <button type='button' class='td-chip sm ${state.store.settings.groupPanel?.showTokens ? 'active' : ''}' data-action='gi-toggle-tokens'>Token估算</button>
        <button type='button' class='td-chip sm ${state.store.settings.groupPanel?.touchLock ? 'active' : ''}' data-action='gi-toggle-touch-lock'>防误触锁</button>
        <button type='button' class='td-chip sm' data-action='gt-open-issues'>诊断</button>
        <button type='button' class='td-chip sm' data-action='gt-open-io' data-kind='scheme'>导入导出</button>
      </div>
      ${activeSources.length > 0 ? `
        <div class='td-scheme-sources-row'>
          <span class='td-scheme-sources-label'>来源</span>
          <div class='td-scheme-sources-wrap td-scroll'>
            ${activeSources.map((src) => `
              <span class='td-scheme-src-chip ${src === state.presetName ? 'is-current' : ''}' title='${escapeHtml(src)}'>
                <span class='td-scheme-src-name'>${escapeHtml(src)}</span>
                <button type='button' class='td-scheme-src-del' data-action='unbind-scheme-source' data-scheme-id='${escapeHtml(activeScheme.id)}' data-source='${escapeHtml(src)}' title='解除源「${escapeHtml(src)}」'>×</button>
              </span>`).join('')}
          </div>
        </div>` : ''}
    </div>
    ${renderQuickBarHtml()}
    ${renderScenesBarHtml(activeScheme.scenes || [], null, activeScheme)}
    <div class='td-body ${state.store.settings.groupPanel?.touchLock ? 'is-touch-locked' : ''}'>${buildGroupListHtml()}</div>`;

  const nextBody = panelMainEl.querySelector('.td-body');
  if (nextBody && prevScrollTop > 0) nextBody.scrollTop = prevScrollTop;
  bindBodyStickyScroll();
  updateStickyGroupHeaders();
}

function renderPreservingFocus(targetLayer, renderFn) {
  const active = document.activeElement;
  let focusId = '';
  let selStart = null;
  let selEnd = null;
  if (active && targetLayer && targetLayer.contains(active) && active.id) {
    focusId = active.id;
    try { selStart = active.selectionStart; selEnd = active.selectionEnd; } catch (e) {}
  }
  const prevBodyTop = targetLayer?.querySelector('.td-modal-body')?.scrollTop || 0;
  const prevListTop = targetLayer?.querySelector('.td-picker-list')?.scrollTop || 0;
  const prevSnapDiffTop = targetLayer?.querySelector("[data-role='snap-diff-scroll']")?.scrollTop || 0;
  const prevDualSrcTop = targetLayer?.querySelector("[data-role='dual-list-source']")?.scrollTop || 0;
  const prevDualBaseTop = targetLayer?.querySelector("[data-role='dual-list-base']")?.scrollTop || 0;

  renderFn();

  if (targetLayer) {
    const restoreScroll = () => {
      if (prevBodyTop > 0) {
        const nextBody = targetLayer.querySelector('.td-modal-body');
        if (nextBody) nextBody.scrollTop = prevBodyTop;
      }
      if (prevListTop > 0) {
        const nextList = targetLayer.querySelector('.td-picker-list');
        if (nextList) nextList.scrollTop = prevListTop;
      }
      if (prevSnapDiffTop > 0) {
        const nextSnapDiff = targetLayer.querySelector("[data-role='snap-diff-scroll']");
        if (nextSnapDiff) nextSnapDiff.scrollTop = prevSnapDiffTop;
      }
      const nextDualSrc = targetLayer.querySelector("[data-role='dual-list-source']");
      if (nextDualSrc && prevDualSrcTop > 0) {
        nextDualSrc._tdIgnoreScroll = true;
        nextDualSrc.scrollTop = prevDualSrcTop;
        nextDualSrc._tdLastTop = nextDualSrc.scrollTop;
        requestAnimationFrame(() => { nextDualSrc._tdIgnoreScroll = false; });
      }
      const nextDualBase = targetLayer.querySelector("[data-role='dual-list-base']");
      if (nextDualBase && prevDualBaseTop > 0) {
        nextDualBase._tdIgnoreScroll = true;
        nextDualBase.scrollTop = prevDualBaseTop;
        nextDualBase._tdLastTop = nextDualBase.scrollTop;
        requestAnimationFrame(() => { nextDualBase._tdIgnoreScroll = false; });
      }
    };
    restoreScroll();
    requestAnimationFrame(restoreScroll);
  }
  if (focusId && targetLayer) {
    const nextEl = targetLayer.querySelector(`#${cssEscape(focusId)}`);
    if (nextEl) {
      nextEl.focus({ preventScroll: true });
      if (typeof selStart === 'number' && typeof nextEl.setSelectionRange === 'function') {
        try { nextEl.setSelectionRange(selStart, selEnd); } catch (e) {}
      }
    }
  }
}

function describeCurrentUiLocation() {
  if (!state.panelOpen) return '悬浮球/后台';
  const parts = ['主面板'];
  const m = state.modal;
  if (m) {
    const modalLabelMap = {
      presetManager: '预设管理',
      presetDetail: `预设编辑(${m.presetName || ''})`,
      worldbookManager: '世界书管理',
      worldbookDetail: `世界书条目(${m.bookName || ''})`,
      characterManager: '角色卡管理',
      personaManager: 'User人设管理',
      favorites: '收藏夹',
      notes: '聊天笔记',
      snapshots: '快照中心',
      snapshotRename: '重命名快照',
      presetMergeSelect: '预设缝合选择',
      presetMerge: '预设对比缝合',
      wbMergeSelect: '世界书缝合选择',
      wbMerge: '世界书对比缝合',
      mvuViewer: 'MVU变量查看',
      regexManager: '正则管理',
      globalSearch: '全局搜索',
      apiManager: 'API 管理',
      companionCenter: '陪伴助手',
      assistCenter: '辅助中心',
      settings: '设置',
      storageManager: '存储空间',
      logs: '运行日志',
      ioCenter: '导入导出中心',
      picker: '条目选择器',
      bindings: '方案绑定',
      groupForm: '分组表单',
      schemeForm: '方案表单',
    };
    parts.push(modalLabelMap[m.type] || m.type);
  }
  if (state.snapshotDetailId) parts.push('快照差异详情');
  else if (state.previewCtx?.type) parts.push(state.previewCtx.type);
  else if (state.previewKey) parts.push('条目预览编辑');
  if (state.selectPopup?.type) parts.push(`二级弹窗:${state.selectPopup.type}`);
  if (state.confirmModal) parts.push('确认弹窗');
  if (state.helpTopic) parts.push(`帮助:${state.helpTopic}`);
  return parts.join(' > ');
}

export function setPanelOpen(open, force = false) {
  if (!open && state.panelOpen && !force) {
    confirmDiscardDirtyModal(() => setPanelOpen(false, true));
    return;
  }
  recordOpStep(open ? '打开总控台面板' : '关闭总控台面板');
  state.panelOpen = !!open;
  if (state.panelOpen) {
    if (state.liteOpen) {
      state.liteOpen = false;
      renderLitePanel();
    }
    panelEl.classList.add('is-open');
    applyThemeAttributes();
    renderMain();
    renderModal();
    renderPreviewModal();
    renderSelectPopup();
    repositionUI({ skipOrb: true });
    syncTopBarUI();
    refreshAllCatalogs()
      .then(() => {
        if (!state.panelOpen) return;
        renderMain();
        if (state.previewKey) syncPreviewStatusUi();
        if (state.modal?.type === 'picker') updatePickerList();
        if (state.modal?.type === 'snapshots') updateSnapshotList();
      })
      .catch((e) => logWarn('同步数据异常', e));
  } else {
    if (state.previewCtx?.type === 'charDetail' && state.previewCtx.pendingAvatarUrl) {
      try { URL.revokeObjectURL(state.previewCtx.pendingAvatarUrl); } catch (err) {}
      state.previewCtx.pendingAvatarUrl = '';
    }
    state.modal = null;
    state.previewKey = null;
    state.previewCtx = null;
    state.snapshotDetailId = null;
    state.snapshotDetailCtx = null;
    state.selectPopup = null;
    state.confirmModal = null;
    state.helpTopic = null;
    state.activeItemDrawerId = null;
    panelEl.classList.remove('is-open');
    renderMain();
    renderModal();
    renderPreviewModal();
    renderSelectPopup();
    renderConfirmModal();
    renderHelpModal();
    syncTopBarUI();
  }
}

function performSwitchPreset(nextPreset) {
  try {
    if (hasTH('loadPreset')) {
      if (callTH('loadPreset', nextPreset) === false) {
        notify('error', `切换预设失败: ${nextPreset}`);
        const sel = panelMainEl?.querySelector('#td-preset-select');
        if (sel) sel.value = state.presetName;
        return;
      }
      setTimeout(() => {
        refreshAllCatalogs().then(() => {
          renderMain();
          if (state.liteOpen) renderLitePanel();
          renderOrb();
          notify('success', `已切换预设：${state.presetName}`);
        });
      }, 70);
    }
  } catch (err) {
    logError('切换预设出错', err);
    notify('error', '切换预设出错');
  }
}

function handleRootClickCapture(e) {
  if (Date.now() < getSuppressClickUntil() && e.target && !e.target.closest('.td-orb')) {
    e.preventDefault();
    e.stopPropagation();
  }
}

function handleRootClick(e) {
  if (Date.now() < getSuppressClickUntil()) { e.preventDefault(); e.stopPropagation(); return; }
  if (e.target === helpLayerEl) {
    state.helpTopic = null;
    renderHelpModal();
    return;
  }
  if (e.target === confirmLayerEl) {
    const cancelFn = state.confirmModal?.onCancel;
    state.confirmModal = null;
    renderConfirmModal();
    if (typeof cancelFn === 'function') cancelFn();
    return;
  }
  const requestClosePreview = () => {
    const doClose = () => {
      if (state.previewCtx?.type === 'pmAiEdit' || state.previewCtx?.type === 'wbAiEdit') {
        flushAiEditDraft(previewLayerEl);
        if (!state.previewCtx.loading && state.previewCtx.draftKey && state.aiEditJobs instanceof Map) {
          if (state.previewCtx.step === 'review' || (Array.isArray(state.previewCtx.results) && state.previewCtx.results.length > 0)) {
            state.aiEditJobs.delete(state.previewCtx.draftKey);
          }
        }
      }
      if (state.previewCtx?.type === 'personaAiEdit') {
        flushPersonaAiDraft(previewLayerEl);
        if (!state.previewCtx.loading && state.previewCtx.draftKey && state.personaAiJobs instanceof Map) {
          if (state.previewCtx.step === 'review' || !!state.previewCtx.result) {
            state.personaAiJobs.delete(state.previewCtx.draftKey);
          }
        }
      }
      if (state.previewCtx?.type === 'regexAiEdit') {
        if (!state.previewCtx.loading && state.previewCtx.draftKey && state.regexAiJobs instanceof Map) {
          if (state.previewCtx.step === 'review' || (Array.isArray(state.previewCtx.results) && state.previewCtx.results.length > 0)) {
            state.regexAiJobs.delete(state.previewCtx.draftKey);
          }
        }
      }
      if (state.previewCtx?.returnPreviewCtx) {
        state.previewCtx = state.previewCtx.returnPreviewCtx;
        renderPreservingFocus(previewLayerEl, renderPreviewModal);
        return;
      }
      if (state.previewCtx?.returnPreviewKey) {
        state.previewKey = state.previewCtx.returnPreviewKey;
        state.previewCtx = null;
        renderPreservingFocus(previewLayerEl, renderPreviewModal);
        return;
      }
      const prevType = state.previewCtx?.type;
      if (prevType === 'mvuAiUpdate' && state.previewCtx && !state.previewCtx.loading && state.mvuAiJob?.aiCtx === state.previewCtx) {
        if (state.previewCtx.step === 'review' || !!state.previewCtx.replyText) {
          state.mvuAiJob = null;
        }
      }
      if (prevType === 'tagRepair' && state.previewCtx && !state.previewCtx.loading && state.tagRepairJob?.ctx === state.previewCtx) {
        if (state.previewCtx.step === 'review' || !!state.previewCtx.repairedText) {
          state.tagRepairJob = null;
        }
      }
      const wasFavFs = prevType === 'favDetail' && !!(state.previewCtx?.isFullscreen || state.previewCtx?.fullscreen);
      discardPendingCustomMergeDraft();
      clearActiveEditDraftOnCancel(previewLayerEl, selectLayerEl);
      state.previewKey = null;
      state.previewCtx = null;
      state.snapshotDetailId = null;
      state.snapshotDetailCtx = null;
      renderPreviewModal();
      if ((prevType?.startsWith('merge') || prevType === 'wbMergeCustom')
        && (state.modal?.type === 'presetMerge' || state.modal?.type === 'wbMerge')
        && state.modal.session?.v === 3) {
        updateDualMergeBody(state.modal.session.kind);
      }
      if (wasFavFs) setTimeout(() => flushPendingMonitorBubble(), 120);
      if (!state.panelOpen && !state.liteOpen) scheduleOrbIdle();
    };
    const pc = state.previewCtx;
    const hasAiReview = pc && !pc.loading && (
      ((pc.type === 'pmAiEdit' || pc.type === 'wbAiEdit' || pc.type === 'regexAiEdit') && (pc.step === 'review' || (Array.isArray(pc.results) && pc.results.length > 0)))
      || (pc.type === 'personaAiEdit' && (pc.step === 'review' || !!pc.result))
      || (pc.type === 'mvuAiUpdate' && (pc.step === 'review' || !!pc.replyText))
      || (pc.type === 'tagRepair' && pc.step === 'review')
    );
    if (hasAiReview) {
      confirmBySetting('discardDraft', {
        title: '关闭检视窗口确认',
        message: '当前 AI 生成的检视结果尚未写回，关闭后本次结果将会丢失，确定要关闭吗？',
        confirmText: '确认关闭',
        confirmClass: 'danger',
        onConfirm: doClose,
      });
      return;
    }
    for (let i = 0; i < UI_MODULES.length; i++) {
      const mod = UI_MODULES[i];
      if (mod && typeof mod.confirmClosePreview === 'function' && mod.confirmClosePreview(doClose)) {
        return;
      }
    }
    doClose();
  };

  if (e.target === selectLayerEl) {
    if (state.selectPopup?.type === 'favAnnoEdit') {
      selectLayerEl.querySelector("[data-action='fav-anno-close']")?.click();
      return;
    }
    if (state.selectPopup?.type === 'favBodyRuleEdit') {
      selectLayerEl.querySelector("[data-action='fav-bre-close']")?.click();
      return;
    }
    if (state.selectPopup?.timer) clearTimeout(state.selectPopup.timer);
    const wasAiContentEdit = state.selectPopup?.type === 'aiResultContentEdit';
    if (wasAiContentEdit) {
      clearActiveEditDraftOnCancel(previewLayerEl, selectLayerEl);
    }
    state.selectPopup = null;
    renderSelectPopup();
    if (wasAiContentEdit) setTimeout(() => flushPendingMonitorBubble(), 120);
    return;
  }
  if (e.target === modalLayerEl) {
    confirmDiscardDirtyModal(() => {
      if (state.modal?.returnPreviewCtx?.pendingAvatarUrl) {
        try { URL.revokeObjectURL(state.modal.returnPreviewCtx.pendingAvatarUrl); } catch (err) {}
        state.modal.returnPreviewCtx.pendingAvatarUrl = '';
      }
      state.modal = null;
      renderModal();
    });
    return;
  }
  if (e.target === previewLayerEl) {
    requestClosePreview();
    return;
  }

  const actionEl = e.target.closest('[data-action]');
  if (!actionEl) {
    const titleEl = e.target.closest('.td-modal-title, .td-dual-pane-title, .td-brand-title');
    if (titleEl && (titleEl.scrollWidth > titleEl.clientWidth || titleEl.scrollHeight > titleEl.clientHeight + 1)) {
      const fullText = (titleEl.getAttribute('data-full-title') || titleEl.getAttribute('title') || titleEl.textContent || '').replace(/\s+/g, ' ').trim();
      if (fullText) notify('info', fullText, { title: '完整标题', forceShow: true, duration: 4500 });
    }
    return;
  }
  const action = actionEl.getAttribute('data-action');
  setDevUiContext(describeCurrentUiLocation());
  const btnLabel = (actionEl.getAttribute('title') || actionEl.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 32);
  const targetHint = actionEl.getAttribute('data-name')
    || actionEl.getAttribute('data-snap-id')
    || actionEl.getAttribute('data-item-key')
    || actionEl.getAttribute('data-group-id')
    || '';
  recordOpStep(`点击${btnLabel ? `「${btnLabel}」` : ''} [${action}]`, targetHint);

  if (actionEl.closest('[data-stop-collapse]') && action === 'toggle-collapse') return;
  if (action === 'confirm-cancel') {
    const cancelFn = state.confirmModal?.onCancel;
    state.confirmModal = null;
    renderConfirmModal();
    if (typeof cancelFn === 'function') cancelFn();
    return;
  }
  if (action === 'confirm-extra') {
    const fn = state.confirmModal?.extraButton?.onClick;
    state.confirmModal = null;
    renderConfirmModal();
    if (typeof fn === 'function') fn();
    return;
  }
  if (action === 'confirm-extra-idx') {
    const idx = Number(actionEl.getAttribute('data-idx'));
    const fn = state.confirmModal?.extraButtons?.[idx]?.onClick;
    state.confirmModal = null;
    renderConfirmModal();
    if (typeof fn === 'function') fn();
    return;
  }
  if (action === 'confirm-ok') {
    const c = state.confirmModal;
    const inputVal = c?.input ? (confirmLayerEl?.querySelector('#td-confirm-input')?.value ?? '') : undefined;
    const fn = c?.onConfirm;
    state.confirmModal = null;
    renderConfirmModal();
    if (typeof fn === 'function') fn(inputVal);
    return;
  }
  if (action === 'show-full-title') {
    const fullTitle = (actionEl.getAttribute('data-full-title') || actionEl.textContent || '').replace(/\s+/g, ' ').trim();
    if (fullTitle) notify('info', fullTitle, { title: '完整标题', forceShow: true, duration: 4500 });
    return;
  }

  if (action === 'lite-close') { setLiteOpen(false); return; }
  if (action === 'lite-open-full') { setLiteOpen(false); setPanelOpen(true); return; }
  if (action === 'lite-open-aliases' || action === 'open-alias-manager') {
    state.selectPopup = { type: 'entryAliasManager', drafts: null, aiLoading: false };
    renderSelectPopup();
    return;
  }
  if (action === 'lite-toggle-search') {
    state.liteSearchOpen = !state.liteSearchOpen;
    if (!state.liteSearchOpen) state.liteSearch = '';
    renderLitePanel();
    if (state.liteSearchOpen) liteEl?.querySelector('#td-lite-search-input')?.focus();
    return;
  }
  if (action === 'lite-clear-search') {
    state.liteSearch = '';
    const inp = liteEl?.querySelector('#td-lite-search-input');
    if (inp) { inp.value = ''; inp.focus(); }
    actionEl.remove();
    const b = liteEl?.querySelector('.td-lite-body');
    if (b) { b.innerHTML = buildLiteBodyHtml(); updateLiteStickyHeaders(); }
    return;
  }
  if (action === 'lite-toggle-pinned-only') {
    const gp = (state.store.settings.groupPanel = state.store.settings.groupPanel || {});
    gp.litePinnedOnly = !gp.litePinnedOnly;
    saveStore(state.store);
    renderLitePanel();
    return;
  }
  if (action === 'lite-toggle-enabled-only') {
    const gp = (state.store.settings.groupPanel = state.store.settings.groupPanel || {});
    gp.liteEnabledOnly = !gp.liteEnabledOnly;
    saveStore(state.store);
    renderLitePanel();
    return;
  }
  if (action === 'lite-preview-entry') {
    e.stopPropagation();
    const gid = actionEl.getAttribute('data-group-id');
    const k = actionEl.getAttribute('data-item-key');
    const activeScheme = getActiveScheme();
    const found = gid ? findGroupNode(activeScheme.groups, gid) : null;
    const refInGroup = found ? (found.group.items || []).find((it) => (it.key || makeItemKey(it)) === k) : null;
    const st = resolveGroupItemStatus(refInGroup || { key: k }, activeScheme);
    const entry = st.entry || state.catalog.byKey.get(k);
    if (!entry) return;
    let body = '';
    if (entry.raw && typeof entry.raw.content === 'string') {
      body = entry.raw.content;
    } else if (entry.raw && (typeof entry.raw.find_regex === 'string' || typeof entry.raw.replace_string === 'string')) {
      body = `查找正则:\n${entry.raw.find_regex || ''}\n\n替换为:\n${entry.raw.replace_string || ''}`;
    } else {
      body = '（该条目暂无可预览正文）';
    }
    state.selectPopup = {
      type: 'aiItemPreview',
      title: entry.name || k,
      metas: [],
      content: body,
    };
    renderSelectPopup();
    return;
  }
  if (action === 'lite-toggle-collapse') {
    if (e.target.closest('[data-stop-collapse]')) return;
    const gid = actionEl.getAttribute('data-group-id');
    const found = findGroupNode(getActiveScheme().groups, gid);
    if (!found) return;
    found.group.collapsed = !found.group.collapsed;
    saveStore(state.store);
    actionEl.closest('.td-lite-group')?.classList.toggle('collapsed', found.group.collapsed);
    requestAnimationFrame(() => {
      positionLitePanel();
      updateLiteStickyHeaders();
    });
    return;
  }
  if (action === 'lite-toggle-multi-group') {
    e.stopPropagation();
    const gid = actionEl.getAttribute('data-group-id');
    const task = toggleMultiGroupAll(gid);
    syncLiteEntryStatesUI();
    task.then(() => syncLiteEntryStatesUI());
    return;
  }
  if (action === 'lite-toggle-combo') {
    e.stopPropagation();
    const gid = actionEl.getAttribute('data-group-id');
    const cid = actionEl.getAttribute('data-combo-id');
    const task = toggleComboInGroup(gid, cid);
    syncLiteEntryStatesUI();
    task.then(() => syncLiteEntryStatesUI());
    return;
  }
  if (action === 'lite-toggle-entry') {
    e.stopPropagation();
    const gid = actionEl.getAttribute('data-group-id');
    const k = actionEl.getAttribute('data-item-key');
    const task = toggleEntryInGroup(gid, k);
    syncLiteEntryStatesUI();
    task.then(() => syncLiteEntryStatesUI());
    return;
  }
  if (action === 'close-panel') { setPanelOpen(false); return; }
  if (action === 'toggle-tools-drawer') {
    const next = !state.store.settings.showToolsDrawer;
    state.store.settings.showToolsDrawer = next;
    if (next && state.store.settings.showControlBar) {
      state.store.settings.showControlBar = false;
      panelMainEl.querySelector("[data-action='toggle-control-bar']")?.classList.remove('is-active');
      panelMainEl.querySelector('#td-scheme-drawer')?.classList.remove('is-open');
    }
    saveStore(state.store);
    actionEl.classList.toggle('is-active', next);
    panelMainEl.querySelector('#td-tools-drawer')?.classList.toggle('is-open', next);
    return;
  }
  if (action === 'toggle-control-bar') {
    const next = !state.store.settings.showControlBar;
    state.store.settings.showControlBar = next;
    if (next && state.store.settings.showToolsDrawer) {
      state.store.settings.showToolsDrawer = false;
      panelMainEl.querySelector("[data-action='toggle-tools-drawer']")?.classList.remove('is-active');
      panelMainEl.querySelector('#td-tools-drawer')?.classList.remove('is-open');
    }
    saveStore(state.store);
    actionEl.classList.toggle('is-active', next);
    panelMainEl.querySelector('#td-scheme-drawer')?.classList.toggle('is-open', next);
    return;
  }
  if (action === 'toggle-fullscreen') {
    state.store.settings.fullscreen = !state.store.settings.fullscreen;
    saveStore(state.store);
    repositionUI();
    const fsBtn = panelMainEl.querySelector("[data-action='toggle-fullscreen']");
    if (fsBtn) {
      const isFs = !!state.store.settings.fullscreen;
      fsBtn.innerHTML = isFs ? ICONS.minimize : ICONS.maximize;
      fsBtn.title = isFs ? '退出全屏' : '全屏显示';
    }
    return;
  }
  if (action === 'refresh') {
    withBtnLoading(actionEl, () => refreshAllCatalogs().then(() => {
      renderMain(); renderOrb(); syncTopBarUI();
      if (state.modal?.type === 'picker') updatePickerList();
      if (state.modal?.type === 'snapshots') updateSnapshotList();
      if (state.previewKey) syncPreviewStatusUi();
      notify('success', '已同步全部条目状态');
    }));
    return;
  }
  if (action === 'close-modal') {
    confirmDiscardDirtyModal(() => {
      if (state.modal?.returnPreviewCtx?.pendingAvatarUrl) {
        try { URL.revokeObjectURL(state.modal.returnPreviewCtx.pendingAvatarUrl); } catch (err) {}
        state.modal.returnPreviewCtx.pendingAvatarUrl = '';
      }
      state.modal = null;
      renderModal();
    });
    return;
  }
  if (action === 'close-preview') {
    requestClosePreview();
    return;
  }
  if (action === 'edit-draft-restore') {
    const dk = actionEl.getAttribute('data-draft-key') || '';
    const container = actionEl.closest('.td-modal') || previewLayerEl;
    if (restoreEntryDraftToDom(dk, container)) {
      if (selectLayerEl && selectLayerEl.contains(actionEl)) {
        UI_MODULES.forEach((mod) => mod?.onSnippetInsert?.(selectLayerEl));
      } else {
        pushEditSnapshot(true);
        syncEditorSearchHighlights('td-edit-content', previewLayerEl, false);
        syncEditorSearchHighlights('td-edit-replace-string', previewLayerEl, false);
      }
    }
    return;
  }
  if (action === 'edit-draft-discard') {
    const dk = actionEl.getAttribute('data-draft-key') || '';
    confirmBySetting('discardDraft', {
      title: '丢弃编辑草稿确认',
      message: '确定要丢弃该条未保存的编辑草稿吗？',
      confirmText: '确认丢弃',
      onConfirm: () => {
        clearEntryEditDraft(dk);
        actionEl.closest("[data-role='edit-draft-banner']")?.remove();
        notify('info', '已丢弃该条编辑草稿');
      },
    });
    return;
  }
  if (action === 'preview-undo') {
    pushEditSnapshot(true);
    if (editHistory.index > 0) {
      editHistory.index--;
      applyPreviewSnapshot(editHistory.stack[editHistory.index]);
      updatePreviewHistoryButtons();
      syncEditorSearchHighlights('td-edit-content', previewLayerEl, false);
      syncEditorSearchHighlights('td-edit-replace-string', previewLayerEl, false);
    }
    return;
  }
  if (action === 'preview-redo') {
    if (editHistory.index < editHistory.stack.length - 1) {
      editHistory.index++;
      applyPreviewSnapshot(editHistory.stack[editHistory.index]);
      updatePreviewHistoryButtons();
      syncEditorSearchHighlights('td-edit-content', previewLayerEl, false);
      syncEditorSearchHighlights('td-edit-replace-string', previewLayerEl, false);
    }
    return;
  }
  const syncAfterEditorReplace = (targetEl) => {
    if (selectLayerEl && selectLayerEl.contains(targetEl)) {
      UI_MODULES.forEach((mod) => mod?.onSnippetInsert?.(selectLayerEl));
    } else {
      pushEditSnapshot(true);
      UI_MODULES.forEach((mod) => mod?.onSnippetInsert?.(previewLayerEl));
    }
    scheduleActiveEditDraftSave(previewLayerEl, selectLayerEl);
  };
  if (action.startsWith('es-') && handleEditorSearchClick(e, actionEl, action, actionEl.closest('.td-modal') || previewLayerEl, {
    onAfterReplace: () => syncAfterEditorReplace(actionEl),
  })) {
    return;
  }
  if (action.startsWith('qi-') && handleQuickInsertClick(e, actionEl, action, {
    previewLayerEl: actionEl.closest('.td-modal') || previewLayerEl,
    onAfterInsert: () => {
      if (selectLayerEl && selectLayerEl.contains(actionEl)) {
        UI_MODULES.forEach((mod) => mod?.onSnippetInsert?.(selectLayerEl));
      } else {
        pushEditSnapshot(true);
      }
    },
    openConfirm: (cfg) => confirmBySetting('deleteData', cfg),
  })) {
    return;
  }

  for (let i = 0; i < UI_MODULES.length; i++) {
    const mod = UI_MODULES[i];
    if (mod && typeof mod.handleClick === 'function' && mod.handleClick(e, actionEl, action)) {
      return;
    }
  }
}

function handleRootInput(e) {
  if (!e.target) return;
  if (e.target.id === 'td-lite-search-input') {
    state.liteSearch = e.target.value;
    const wrap = e.target.parentElement;
    if (wrap) {
      let clr = wrap.querySelector('.td-search-clear');
      if (e.target.value && !clr) {
        clr = document.createElement('button');
        clr.type = 'button'; clr.className = 'td-search-clear';
        clr.setAttribute('data-action', 'lite-clear-search');
        clr.innerHTML = ICONS.close;
        wrap.appendChild(clr);
      } else if (!e.target.value && clr) clr.remove();
    }
    clearTimeout(e.target._tdLiteSTimer);
    e.target._tdLiteSTimer = setTimeout(() => {
      const b = liteEl?.querySelector('.td-lite-body');
      if (b) { b.innerHTML = buildLiteBodyHtml(); updateLiteStickyHeaders(); requestAnimationFrame(() => positionLitePanel()); }
    }, 120);
    return;
  }
  if ((previewLayerEl && previewLayerEl.contains(e.target)) || (selectLayerEl && selectLayerEl.contains(e.target))) {
    const esContainer = e.target.closest('.td-modal') || previewLayerEl;
    if (handleEditorSearchInput(e, esContainer)) return;
    if (previewLayerEl && previewLayerEl.contains(e.target) && (state.previewCtx?.type === 'mergeCustom' || state.previewCtx?.type === 'wbMergeCustom')) {
      scheduleActiveMergeDraftSave(previewLayerEl);
    }
  }

  const id = e.target.id || '';
  if (['td-edit-name', 'td-edit-content', 'td-edit-find-regex', 'td-edit-replace-string', 'td-aire-name', 'td-aire-content', 'td-mvu-cmd-text'].includes(id)) {
    scheduleActiveEditDraftSave(previewLayerEl, selectLayerEl);
  }

  for (let i = 0; i < UI_MODULES.length; i++) {
    const mod = UI_MODULES[i];
    if (mod && typeof mod.handleInput === 'function' && mod.handleInput(e)) {
      return;
    }
  }

  if (['td-edit-name', 'td-edit-content', 'td-edit-find-regex', 'td-edit-replace-string', 'td-merge-custom-name', 'td-merge-custom-content', 'td-wbm-custom-name', 'td-wbm-custom-keys'].includes(id)) {
    const isLarge = e.inputType === 'insertFromPaste' || e.inputType === 'deleteByCut';
    if (isLarge) pushEditSnapshot(true);
    else scheduleEditSnapshot();
  }
}

function handleRootChange(e) {
  if (!e.target) return;
  setDevUiContext(describeCurrentUiLocation());
  const ctrlId = e.target.id || e.target.getAttribute('data-action') || e.target.tagName;
  recordOpStep(`修改控件 (${ctrlId})`);
  if (previewLayerEl && previewLayerEl.contains(e.target)
    && (state.previewCtx?.type === 'mergeCustom' || state.previewCtx?.type === 'wbMergeCustom')) {
    scheduleActiveMergeDraftSave(previewLayerEl);
  }

  for (let i = 0; i < UI_MODULES.length; i++) {
    const mod = UI_MODULES[i];
    if (mod && typeof mod.handleChange === 'function' && mod.handleChange(e)) {
      return;
    }
  }
}

const EDITOR_SAVE_SELECTOR = [
  "[data-action='ai-edit-content-save']",
  "[data-action='ai-edit-attr-save']",
  "[data-action='save-preview-edit']",
  "[data-action='pm-save-content']",
  "[data-action='pm-save-prompt']",
  "[data-action='rm-save-content']",
  "[data-action='rm-save-attrs']",
  "[data-action='wb-save-content']",
  "[data-action='wb-save-entry']",
  "[data-action='char-save-detail']",
  "[data-action='per-save-content']",
  "[data-action='per-save-attrs']",
  "[data-action='fav-manual-save']",
  "[data-action='fav-qe-save']",
  "[data-action='note-qe-save']",
  "[data-action='note-detail-save-meta']",
  "[data-action='api-form-save']",
  "[data-action='mvu-save-val']",
  "[data-action='mvu-save-json']",
  "[data-action='mvu-cmd-apply']",
  "[data-action='tr-apply']",
  "[data-action='save-merge-custom']:not([data-target-side='source'])",
  "[data-action='wbm-save-merge-custom']:not([data-target-side='source'])",
  "[data-action='merge-save-entry-edit']",
  "[data-action='pm-save-detail']",
  "[data-action='wbd-save-book']",
].join(',');

function getTopActiveLayer() {
  if (helpLayerEl?.classList.contains('is-open')) return helpLayerEl;
  if (confirmLayerEl?.classList.contains('is-open')) return confirmLayerEl;
  if (selectLayerEl?.classList.contains('is-open')) return selectLayerEl;
  if (previewLayerEl?.classList.contains('is-open')) return previewLayerEl;
  if (modalLayerEl?.classList.contains('is-open')) return modalLayerEl;
  return null;
}

function handleRootKeydown(e) {
  if (!e.isComposing && (
    state.panelOpen
    || state.liteOpen
    || state.previewCtx?.type === 'companionChat'
    || state.selectPopup?.type === 'apiMonitorDetail'
    || state.selectPopup?.type === 'companionMemory'
    || state.selectPopup?.type === 'companionLines'
  )) {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      const top = getTopActiveLayer();
      if (top === helpLayerEl) {
        state.helpTopic = null;
        renderHelpModal();
      } else if (top === confirmLayerEl) {
        confirmLayerEl.querySelector("[data-action='confirm-cancel']")?.click();
      } else if (top === selectLayerEl) {
        const closeBtn = selectLayerEl.querySelector("[data-action='fav-anno-close'], [data-action='fav-bre-close'], [data-action='close-select-popup']");
        if (closeBtn) closeBtn.click();
        else { state.selectPopup = null; renderSelectPopup(); }
      } else if (top === previewLayerEl) {
        previewLayerEl.querySelector("[data-action='close-preview']")?.click();
      } else if (top === modalLayerEl) {
        modalLayerEl.querySelector("[data-action='close-modal']")?.click();
      } else if (state.liteOpen && !state.panelOpen) {
        setLiteOpen(false);
      } else {
        setPanelOpen(false);
      }
      return;
    }

    if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && !e.ctrlKey && !e.metaKey && !e.altKey) {
      const tag = e.target?.tagName || '';
      if (!['INPUT', 'TEXTAREA', 'SELECT'].includes(tag) && getTopActiveLayer() === previewLayerEl) {
        const pcType = state.previewCtx?.type;
        if (pcType === 'favDetail' || pcType === 'noteDetail') {
          const dir = e.key === 'ArrowLeft' ? '-1' : '1';
          const act = pcType === 'favDetail' ? 'fav-detail-step' : 'note-detail-step';
          const btn = previewLayerEl.querySelector(`[data-action='${act}'][data-dir='${dir}']`);
          if (btn && !btn.disabled) {
            e.preventDefault();
            btn.click();
            return;
          }
        }
      }
    }

    if ((e.ctrlKey || e.metaKey) && !e.altKey) {
      const k = String(e.key || '').toLowerCase();
      if (k === 'f') {
        const top = getTopActiveLayer();
        const searchInp = top?.querySelector("[data-role='editor-search-input']");
        if (searchInp) {
          e.preventDefault();
          searchInp.focus();
          searchInp.select?.();
          return;
        }
      }
      if (k === 's') {
        const top = getTopActiveLayer();
        const saveBtn = top?.querySelector(EDITOR_SAVE_SELECTOR);
        if (saveBtn && !saveBtn.disabled) {
          e.preventDefault();
          saveBtn.click();
          return;
        }
      }
    }
  }

  const esContainer = e.target?.closest?.('.td-modal') || previewLayerEl;
  if (esContainer && handleEditorSearchKeydown(e, esContainer, {
    onAfterReplace: () => {
      if (selectLayerEl && selectLayerEl.contains(e.target)) {
        UI_MODULES.forEach((mod) => mod?.onSnippetInsert?.(selectLayerEl));
      } else {
        pushEditSnapshot(true);
        UI_MODULES.forEach((mod) => mod?.onSnippetInsert?.(previewLayerEl));
      }
      scheduleActiveEditDraftSave(previewLayerEl, selectLayerEl);
    },
  })) return;
  if (e.key === 'Enter' && !e.isComposing && e.target) {
    if (e.target.id === 'td-sp-color-input') selectLayerEl.querySelector("[data-action='select-popup-apply-color']")?.click();
    else if (e.target.id === 'td-move-idx-input') selectLayerEl.querySelector("[data-action='move-by-number']")?.click();
    else if (e.target.id === 'td-pm-jump-idx') modalLayerEl.querySelector("[data-action='pm-jump-idx']")?.click();
    else if (e.target.id === 'td-wbd-jump-idx') modalLayerEl.querySelector("[data-action='wbd-jump-idx']")?.click();
    else if (e.target.id === 'td-group-name-input') modalLayerEl.querySelector("[data-action='submit-group-form']")?.click();
    else if (e.target.id === 'td-scheme-name-input') modalLayerEl.querySelector("[data-action='submit-scheme-form']")?.click();
    else if (e.target.id === 'td-snap-rename-input') modalLayerEl.querySelector("[data-action='submit-snap-rename']")?.click();
    else if (e.target.id === 'td-snap-name-input') modalLayerEl.querySelector("[data-action='create-snapshot']")?.click();
    else if (e.target.id === 'td-mig-target-idx') {
      selectLayerEl.querySelector("[data-action='confirm-merge-migrate']")?.click();
    }
    else if (e.target.id === 'td-confirm-input') {
      confirmLayerEl.querySelector("[data-action='confirm-ok']")?.click();
    }
    else if (e.target.id === 'td-qsnap-name' || e.target.id === 'td-qsnap-note') {
      selectLayerEl.querySelector("[data-action='qsnap-confirm']")?.click();
    }
    else if (e.target.id === 'td-panel-width-input' || e.target.id === 'td-panel-height-input') {
      modalLayerEl.querySelector("[data-action='apply-panel-size']")?.click();
    }
    else if (e.target.id === 'td-lite-width-input' || e.target.id === 'td-lite-height-input') {
      modalLayerEl.querySelector("[data-action='apply-lite-size']")?.click();
    }
    else if (e.target.id === 'td-fav-tag-new-input') {
      selectLayerEl.querySelector("[data-action='fav-tm-add']")?.click();
    }
    else if (e.target.id === 'td-note-tag-new-input') {
      selectLayerEl.querySelector("[data-action='note-tm-add']")?.click();
    }
    else if (e.target.id === 'td-char-tag-new-input') {
      selectLayerEl.querySelector("[data-action='char-tm-add']")?.click();
    }
    else if (e.target.id === 'td-note-folder-new-input') {
      selectLayerEl.querySelector("[data-action='note-fm-add']")?.click();
    }
    else if (e.target.id === 'td-fav-folder-new-input') {
      selectLayerEl.querySelector("[data-action='fav-fm-add']")?.click();
    }
    else if (e.target.id === 'td-api-unlock-pwd') {
      selectLayerEl.querySelector("[data-action='api-unlock-submit']")?.click();
    }
    else if (e.target.id === 'td-comp-line-input') {
      selectLayerEl.querySelector("[data-action='comp-line-add']")?.click();
    }
    else if (e.target.id === 'td-comp-fact-input') {
      selectLayerEl.querySelector("[data-action='comp-fact-add']")?.click();
    }
    else if (e.target.id === 'td-gt-scene-name') {
      selectLayerEl.querySelector("[data-action='gt-scene-save']")?.click();
    }
  }
  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !e.isComposing && e.target?.id === 'td-note-quick-input') {
    e.preventDefault();
    modalLayerEl?.querySelector("[data-action='note-quick-save']")?.click();
  }
  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !e.isComposing && e.target?.id === 'td-comp-input') {
    e.preventDefault();
    previewLayerEl?.querySelector("[data-action='comp-send']")?.click();
  }
}

function onHostWandClick(e) { if (e.target?.closest?.('#extensionsMenuButton')) setTimeout(syncExtensionButton, 0); }

function onHostBeforeUnload() {
  if (previewLayerEl) {
    flushActiveMergeDraft(previewLayerEl);
    flushAiEditDraft(previewLayerEl);
    flushPersonaAiDraft(previewLayerEl);
    flushRegexAiDraft(previewLayerEl);
    flushTagRepairDraft(previewLayerEl);
    flushActiveEditDraft(previewLayerEl, selectLayerEl);
  }
  flushBackendLogQueue();
  flushBackendHostLogQueue();
}

function onHostVisibilityChange() {
  if (document.visibilityState === 'hidden') {
    if (previewLayerEl) {
      flushActiveMergeDraft(previewLayerEl);
      flushAiEditDraft(previewLayerEl);
      flushPersonaAiDraft(previewLayerEl);
      flushRegexAiDraft(previewLayerEl);
      flushTagRepairDraft(previewLayerEl);
      flushActiveEditDraft(previewLayerEl, selectLayerEl);
    }
    flushBackendLogQueue();
    flushBackendHostLogQueue();
  }
}

export function mountUI() {
  cleanupDOM();
  rootEl = document.createElement('div'); rootEl.id = ROOT_ID;
  orbEl = document.createElement('div'); orbEl.className = 'td-orb'; orbEl.title = `${APP_NAME} ${APP_VERSION}`;
  liteEl = document.createElement('div'); liteEl.className = 'td-lite-panel';
  panelEl = document.createElement('div'); panelEl.className = 'td-panel';
  panelMainEl = document.createElement('div'); panelMainEl.className = 'td-panel-main';
  resizeHandleEl = document.createElement('div'); resizeHandleEl.className = 'td-resize-handle'; resizeHandleEl.innerHTML = ICONS.grip;
  panelEl.appendChild(panelMainEl); panelEl.appendChild(resizeHandleEl);
  modalLayerEl = document.createElement('div'); modalLayerEl.className = 'td-modal-layer';
  previewLayerEl = document.createElement('div'); previewLayerEl.className = 'td-preview-layer';
  selectLayerEl = document.createElement('div'); selectLayerEl.className = 'td-select-layer';
  confirmLayerEl = document.createElement('div'); confirmLayerEl.className = 'td-confirm-layer';
  helpLayerEl = document.createElement('div'); helpLayerEl.className = 'td-help-layer';
  rootEl.appendChild(orbEl); rootEl.appendChild(liteEl); rootEl.appendChild(panelEl); rootEl.appendChild(modalLayerEl);
  rootEl.appendChild(previewLayerEl); rootEl.appendChild(selectLayerEl); rootEl.appendChild(confirmLayerEl);
  rootEl.appendChild(helpLayerEl);
  document.body.appendChild(rootEl);

  setUiContext({
    getRootEl: () => rootEl,
    getOrbEl: () => orbEl,
    getLiteEl: () => liteEl,
    getPanelEl: () => panelEl,
    getPanelMainEl: () => panelMainEl,
    getResizeHandleEl: () => resizeHandleEl,
    getModalLayer: () => modalLayerEl,
    getPreviewLayer: () => previewLayerEl,
    getSelectLayer: () => selectLayerEl,
    getConfirmLayer: () => confirmLayerEl,
    getHelpLayer: () => helpLayerEl,
    getModules: () => UI_MODULES,
    getViewportRect,
    getPanelSize,
    getDefaultPanelSize,
    syncOverlayBounds,
    repositionUI,
    positionLitePanel,
    positionOrbBubble,
    positionCompanionBubble,
    hideCompanionBubble,
    isApiMonitorBubbleOpen,
    flushPendingMonitorBubble,
    triggerCompanionOrbInteraction,
    triggerTestApiBubble,
    syncOrbStatusRing,
    applyOrbVisualState,
    renderOrb,
    renderMain,
    renderMainBodyOnly,
    renderLitePanel,
    updateGroupItemsDom,
    syncEntryStatesUI,
    syncLiteEntryStatesUI,
    renderModal: () => renderPreservingFocus(modalLayerEl, renderModal),
    renderPreviewModal: () => renderPreservingFocus(previewLayerEl, () => {
      if (!state.panelOpen && state.previewCtx?.type === 'companionChat') {
        if (companionUiModule.renderPreview(previewLayerEl)) return;
      }
      renderPreviewModal();
    }),
    renderSelectPopup,
    renderConfirmModal,
    renderHelpModal,
    syncTopBarUI,
    syncExtensionButton,
    applyThemeAttributes,
    performSwitchPreset,
    setPanelOpen,
    setLiteOpen,
  });

  bindDragListeners();
  initBrowserFullscreenGuard();
  initSelectionQuickBar();
  initApiMonitor();
  initCompanion();
  rootEl.addEventListener('click', handleRootClickCapture, true);
  rootEl.addEventListener('click', handleRootClick);
  rootEl.addEventListener('input', handleRootInput);
  rootEl.addEventListener('change', handleRootChange);
  rootEl.addEventListener('keydown', handleRootKeydown);
  document.addEventListener('click', onHostWandClick, true);
  window.addEventListener('beforeunload', onHostBeforeUnload);
  window.addEventListener('pagehide', onHostBeforeUnload);
  document.addEventListener('visibilitychange', onHostVisibilityChange);
}

export function cleanupDOM() {
  unbindDragListeners();
  destroyBrowserFullscreenGuard();
  destroySelectionQuickBar();
  destroyApiMonitor();
  destroyCompanion();
  cleanupNativeUiHooks();
  if (editHistory.timer) clearTimeout(editHistory.timer);
  if (state.previewCtx?.type === 'charDetail' && state.previewCtx.pendingAvatarUrl) {
    try { URL.revokeObjectURL(state.previewCtx.pendingAvatarUrl); } catch (e) {}
    state.previewCtx.pendingAvatarUrl = '';
  }
  if (state.previewCtx?.type === 'mvuAiUpdate') {
    const ai = state.previewCtx;
    ai._cancelled = true;
    ai.loading = false;
    if (ai._timerId) { clearInterval(ai._timerId); ai._timerId = null; }
    try { ai._abortController?.abort(); } catch (e) {}
    if (ai._generationId) stopAiGenerationRequest(ai._generationId);
    ai._abortController = null;
    ai._generationId = '';
  }
  if (state.aliasAiJob) {
    const job = state.aliasAiJob;
    job.cancelled = true;
    job.loading = false;
    if (job.timerId) { clearInterval(job.timerId); job.timerId = null; }
    try { job.abortController?.abort(); } catch (e) {}
    if (job.generationId) stopAiGenerationRequest(job.generationId);
    state.aliasAiJob = null;
  }
  if (state.groupAiJob) {
    const job = state.groupAiJob;
    job.cancelled = true;
    job.loading = false;
    if (job.timerId) { clearInterval(job.timerId); job.timerId = null; }
    try { job.abortController?.abort(); } catch (e) {}
    if (job.generationId) stopAiGenerationRequest(job.generationId);
    state.groupAiJob = null;
  }
  if (state.tagRepairJob) {
    const job = state.tagRepairJob;
    job.cancelled = true;
    if (job.timerId) { clearInterval(job.timerId); job.timerId = null; }
    if (job.ctx) {
      job.ctx.loading = false;
      job.ctx._cancelled = true;
      if (job.ctx._timerId) { clearInterval(job.ctx._timerId); job.ctx._timerId = null; }
      try { job.ctx._abortController?.abort(); } catch (e) {}
      if (job.ctx._generationId) stopAiGenerationRequest(job.ctx._generationId);
      job.ctx._abortController = null;
      job.ctx._generationId = '';
    }
    state.tagRepairJob = null;
  }
  if (state.mvuAiJob) {
    const job = state.mvuAiJob;
    job.cancelled = true;
    if (job.aiCtx) {
      job.aiCtx.loading = false;
      job.aiCtx._cancelled = true;
      if (job.aiCtx._timerId) { clearInterval(job.aiCtx._timerId); job.aiCtx._timerId = null; }
      try { job.aiCtx._abortController?.abort(); } catch (e) {}
      if (job.aiCtx._generationId) stopAiGenerationRequest(job.aiCtx._generationId);
      job.aiCtx._abortController = null;
      job.aiCtx._generationId = '';
    }
    state.mvuAiJob = null;
  }
  [state.aiEditJobs, state.personaAiJobs, state.regexAiJobs].forEach((jobsMap) => {
    if (!(jobsMap instanceof Map)) return;
    jobsMap.forEach((job) => {
      if (!job) return;
      job.cancelled = true;
      if (job.timerId) { clearInterval(job.timerId); job.timerId = null; }
      const ai = job.aiCtx;
      if (ai) {
        ai.loading = false;
        if (ai._timerId) { clearInterval(ai._timerId); ai._timerId = null; }
        try { ai._abortController?.abort(); } catch (e) {}
        if (ai._generationId) stopAiGenerationRequest(ai._generationId);
        ai._abortController = null;
        ai._generationId = '';
      }
    });
    jobsMap.clear();
  });
  document.removeEventListener('click', onHostWandClick, true);
  window.removeEventListener('beforeunload', onHostBeforeUnload);
  window.removeEventListener('pagehide', onHostBeforeUnload);
  document.removeEventListener('visibilitychange', onHostVisibilityChange);
  document.getElementById(EXT_BTN_ID)?.remove();
  document.getElementById(EXT_SETTINGS_ID)?.remove();
  document.getElementById('tavern-deck-top-bar-btn')?.remove();
  document.getElementById(ROOT_ID)?.remove();
  rootEl = orbEl = liteEl = panelEl = panelMainEl = resizeHandleEl = modalLayerEl = previewLayerEl = selectLayerEl = confirmLayerEl = helpLayerEl = null;
}
