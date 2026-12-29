import {
  TYPE_LABELS, escapeHtml, makeItemKey, cloneItemRef,
  notify, copyToClipboard, computeLineDiff, logError,
} from './utils.js';
import {
  state, saveStore, ensureSchemesPool, getBoundSchemeIds, getVisibleSchemes,
  getActiveScheme, getSchemeSources, setPresetBindingsForPreset, removeSchemeSource,
  setActiveSchemeId, findGroupNode, getEntryAlias, setEntryAlias, setEntryAliasesBatch, clearEntryAliasesByKeys,
  createOrUpdateScheme, deleteActiveScheme, clearActiveScheme, createOrUpdateGroup, toggleGroupLockedKey,
  clearGroupContents, deleteGroup, removeEntryFromGroup, setGroupItems,
} from './store.js';
import {
  refreshWorldbookCatalog, refreshAllCatalogs, resolveGroupItemStatus,
  getGroupEffectiveRefs, getGroupSubtreeStats, getComboStatus, isItemLockedInGroup,
  analyzeDynamicRule, resolveDynamicRuleItems, getSceneMatchStatus, toggleEntryInGroup, toggleMultiGroupAll, toggleComboInGroup, saveEditedEntry,
} from './catalog.js';
import { hasUnsavedPresetChanges, saveInUseToPreset, describePresetChanges } from './preset-merge.js';
import { getPresetDetail, getPresetRegexes } from './preset-manager.js';
import { runAiGenerateAliases, fetchModelsForApiTarget, stopAiGenerationRequest } from './ai-preset-edit.js';
import { CUSTOM_API_PREFIX, getCustomApiList, getCustomApiById, isApiSecretsLocked } from './api-manager.js';
import { ICONS, uiCtx, openConfirm, confirmBySetting, openPrompt, withBtnLoading, readPreviewSnapshot } from './ui-common.js';
import { makeEntryDraftKey, clearEntryEditDraft } from './edit-draft.js';

const SOURCE_LABELS = { preset: '预设条目', worldbook: '世界书', script: '酒馆脚本', regex: '正则条目' };
const FILTER_LABELS = { all: '全部', enabled: '已启用', disabled: '未启用', selected: '已勾选' };
const GROUP_COLORS = ['', '#6366f1', '#10b981', '#f59e0b', '#ef4444', '#ec4899', '#06b6d4', '#8b5cf6'];

function matchText(text, q) {
  return !q || String(text || '').toLowerCase().includes(q);
}

function highlightRuleMatch(text, keywords, regexStr) {
  let html = escapeHtml(String(text || ''));
  const terms = (keywords || []).filter(Boolean).map((k) => k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  if (terms.length > 0) {
    try {
      html = html.replace(new RegExp(`(${terms.join('|')})`, 'ig'), '<mark class="td-rule-mark">$1</mark>');
      return html;
    } catch (e) {}
  }
  if (regexStr) {
    try {
      html = html.replace(new RegExp(`(${regexStr})`, 'ig'), '<mark class="td-rule-mark">$1</mark>');
    } catch (e) {}
  }
  return html;
}

function buildRulePreviewInnerHtml(rule, isEditGroup) {
  if (!rule || !rule.source) return '';
  const res = analyzeDynamicRule(rule);
  if (res.error) {
    return `<div class='td-rule-error'>${escapeHtml(res.error)}</div>`;
  }
  const excludeSet = new Set(Array.isArray(rule.excludeKeys) ? rule.excludeKeys : []);
  const headHtml = `
    <div class='td-rule-preview-head'>
      <span>匹配 <strong>${res.matchedCount}</strong> 项${res.excludedCount > 0 ? `（已排除 ${res.excludedCount}）` : ''}</span>
      <div style='display:flex;gap:4px;flex-wrap:wrap;'>
        ${res.excludedCount > 0 ? `<button type='button' class='td-chip sm' data-action='rule-clear-excludes'>恢复全部排除</button>` : ''}
        ${isEditGroup && res.matchedCount > 0 ? `<button type='button' class='td-chip sm' data-action='rule-convert-manual' title='将当前匹配结果转为手动条目并关闭动态规则'>转为手动条目</button>` : ''}
      </div>
    </div>`;
  if (res.allItems.length === 0) {
    return `${headHtml}<div class='td-group-empty' style='padding:10px 6px;'>当前规则未匹配到任何条目</div>`;
  }
  const MAX_SHOW = 80;
  const shown = res.allItems.slice(0, MAX_SHOW);
  const rowsHtml = shown.map((it) => {
    const isEx = excludeSet.has(it.key);
    const strat = it.type === 'worldbook'
      ? (it.raw?.strategy?.type || (it.raw?.constant ? 'constant' : (it.raw?.vectorized ? 'vectorized' : 'selective')))
      : '';
    const ledHtml = strat ? `<span class='td-wb-led is-${escapeHtml(strat)}'></span>` : '';
    const nameHtml = highlightRuleMatch(it.name || it.key, res.keywords, rule.regex);
    return `
      <div class='td-rule-preview-row ${isEx ? 'is-excluded' : ''}'>
        <input type='checkbox' class='td-checkbox sm' data-action='toggle-rule-exclude' data-item-key='${escapeHtml(it.key)}' ${isEx ? '' : 'checked'} title='${isEx ? '取消排除以重新收录' : '取消勾选即可排除此条'}' />
        ${ledHtml}
        <span class='td-rule-preview-name' title='${escapeHtml(it.name || it.key)}'>${nameHtml}</span>
        <span class='td-src-badge'>${escapeHtml(TYPE_LABELS[it.type] || it.type)}</span>
        ${it.enabled ? "<span class='td-mode-tag multi'>启用</span>" : ''}
      </div>`;
  }).join('');
  const moreHtml = res.allItems.length > MAX_SHOW
    ? `<div style='font-size:11px;color:var(--td-text-dim);text-align:center;padding:4px 0;'>仅展示前 ${MAX_SHOW} / ${res.allItems.length} 项</div>`
    : '';
  return `${headHtml}<div class='td-rule-preview-list td-scroll'>${rowsHtml}${moreHtml}</div>`;
}

export function groupMatchesGlobalFilter(group, globalQuery, globalFilter, activeScheme) {
  if (group.meta?.kind === 'divider') {
    return (!globalFilter || globalFilter === 'all') && matchText(group.name, globalQuery);
  }
  const refs = getGroupEffectiveRefs(group);
  const combos = group.meta?.combos || [];
  const nameHit = !globalQuery || matchText(group.name, globalQuery) || matchText(group.meta?.note, globalQuery);
  const anyItem = refs.some(({ ref, key }) => {
    const st = resolveGroupItemStatus(ref, activeScheme);
    if (globalFilter === 'enabled' && !st.entry?.enabled) return false;
    if (globalFilter === 'issue' && !!st.entry) return false;
    return matchText(st.entry ? st.entry.name : String(ref.name || ref.id || ref.uid || key), globalQuery)
      || matchText(getEntryAlias(key), globalQuery)
      || matchText(key, globalQuery);
  });
  const anyCombo = combos.some((cb) => {
    const cst = getComboStatus(cb, activeScheme);
    if (globalFilter === 'enabled' && cst.state === 'off') return false;
    if (globalFilter === 'issue' && cst.valid === cst.total) return false;
    return matchText(cb.name, globalQuery) || matchText(cb.alias, globalQuery);
  });
  const anyChild = (group.children || []).some((cg) => groupMatchesGlobalFilter(cg, globalQuery, globalFilter, activeScheme));
  if (globalQuery) return globalFilter === 'all' ? (nameHit || anyItem || anyCombo || anyChild) : (anyItem || anyCombo || anyChild);
  return (globalFilter === 'enabled' || globalFilter === 'issue') ? (anyItem || anyCombo || anyChild) : true;
}

export function getGroupItemsLayoutClass(group) {
  if (state.groupTempListView?.[group.id]) return '';
  const layout = group.meta?.layout || 'list';
  if (layout === 'chips') return `is-chips cols-${String(state.store.settings.groupPanel?.chipCols || 'auto')}`;
  if (layout === 'segmented') return 'is-segmented';
  return '';
}

export function renderGroupItemsListHtml(group) {
  const activeScheme = getActiveScheme();
  const effRefs = getGroupEffectiveRefs(group);
  const combos = group.meta?.combos || [];
  const children = group.children || [];
  const dragEnabled = !!state.store.settings.enableDragSort;
  const gQuery = (state.groupSearch[group.id] || '').trim().toLowerCase();
  const pQuery = (state.groupPanelSearch || '').trim().toLowerCase();
  const pFilter = state.groupPanelFilter || 'all';
  const useAlias = !!state.store.settings.groupPanel?.useAliasInMain;
  const isMulti = group.mode === 'multi';
  const layout = state.groupTempListView?.[group.id] ? 'list' : (group.meta?.layout || 'list');

  const collapseEnabled = state.store.settings.collapseEntryActions !== false;
  const collapsedCfg = state.store.settings.collapsedEntryItems || { badge: true, preview: false, remove: true };
  const foldBadge = collapseEnabled && !!collapsedCfg.badge;
  const foldPreview = collapseEnabled && !!collapsedCfg.preview;
  const foldRemove = collapseEnabled && !!collapsedCfg.remove;
  const hasAnyFolded = collapseEnabled && (foldBadge || foldPreview || foldRemove);

  if (effRefs.length === 0 && combos.length === 0 && children.length === 0) {
    return `
      <div class='td-group-empty' data-group-id='${escapeHtml(group.id)}'>
        <span>暂无条目</span>
        <button class='td-btn' data-action='open-picker' data-group-id='${escapeHtml(group.id)}'>${ICONS.plus} 添加条目</button>
        <button class='td-btn' data-action='new-subgroup' data-group-id='${escapeHtml(group.id)}'>${ICONS.folderPlus} 子分组</button>
      </div>`;
  }

  const groupNameHitsGlobal = !!pQuery && (matchText(group.name, pQuery) || matchText(group.meta?.note, pQuery));
  const visibleCombos = combos.filter((cb) => {
    const cst = getComboStatus(cb, activeScheme);
    if (pFilter === 'enabled' && cst.state === 'off') return false;
    if (pFilter === 'issue' && cst.valid === cst.total) return false;
    if (gQuery && !matchText(`${cb.name} ${cb.alias || ''}`, gQuery)) return false;
    if (pQuery && !groupNameHitsGlobal && !matchText(`${cb.name} ${cb.alias || ''}`, pQuery)) return false;
    return true;
  });

  const visibleRefs = effRefs.filter(({ ref, key }) => {
    const st = resolveGroupItemStatus(ref, activeScheme);
    const nameStr = `${st.entry ? st.entry.name : String(ref.name || ref.id || ref.uid || key)} ${getEntryAlias(key)}`.toLowerCase();
    if (pFilter === 'enabled' && !st.entry?.enabled) return false;
    if (pFilter === 'issue' && !!st.entry) return false;
    if (gQuery && !nameStr.includes(gQuery) && !key.toLowerCase().includes(gQuery)) return false;
    if (pQuery && !groupNameHitsGlobal && !nameStr.includes(pQuery) && !key.toLowerCase().includes(pQuery)) return false;
    return true;
  });

  if (effRefs.length > 0 && visibleRefs.length === 0 && visibleCombos.length === 0 && (gQuery || pQuery || pFilter !== 'all')) {
    return gQuery ? `<div class='td-group-empty' data-group-id='${escapeHtml(group.id)}'>未搜到匹配「${escapeHtml(state.groupSearch[group.id])}」的条目</div>` : '';
  }

  const combosHtml = visibleCombos.map((cb) => {
    const cst = getComboStatus(cb, activeScheme);
    const label = (useAlias && cb.alias) ? cb.alias : cb.name;
    const badge = `${cst.active}/${cst.valid}`;
    const stateCls = cst.state === 'on' ? 'on' : (cst.state === 'partial' ? 'is-partial' : '');
    if (layout === 'chips' || layout === 'segmented') {
      return `
        <button type='button' class='td-chip-toggle is-combo ${stateCls}' data-action='toggle-combo' data-group-id='${escapeHtml(group.id)}' data-combo-id='${escapeHtml(cb.id)}' title='复合开关：${escapeHtml(cb.name)} (${badge})'>
          <span class='td-chip-toggle-dot'></span>
          <span class='td-chip-toggle-name'>${escapeHtml(label)}</span>
          <span class='td-chip-toggle-meta'>${badge}</span>
        </button>`;
    }
    return `
      <div class='td-item-wrap td-combo-wrap' data-group-id='${escapeHtml(group.id)}' data-combo-id='${escapeHtml(cb.id)}'>
        <div class='td-item is-combo' data-group-id='${escapeHtml(group.id)}' data-combo-id='${escapeHtml(cb.id)}'>
          <div class='td-item-main'>
            <span class='td-mode-tag ${cst.state === 'partial' ? 'single' : 'multi'}'>复合</span>
            <span class='td-item-name' title='${escapeHtml(cb.name)}'>${escapeHtml(label)}</span>
            <span class='td-count-tag'>${badge}</span>
          </div>
          <div class='td-item-ops'>
            <button type='button' class='td-switch sm ${stateCls}' data-action='toggle-combo' data-group-id='${escapeHtml(group.id)}' data-combo-id='${escapeHtml(cb.id)}' title='切换复合开关'></button>
          </div>
        </div>
      </div>`;
  }).join('');

  const itemsHtml = visibleRefs.map(({ ref, key: k, isRule }) => {
    const st = resolveGroupItemStatus(ref, activeScheme);
    const entry = st.entry;
    const isOtherPreset = !!st.blockedReason;
    const missing = !entry && !isOtherPreset;
    const unavailable = !entry;
    const fullName = entry ? entry.name : (isOtherPreset ? (ref.name || ref.id) : `未找到条目 (${ref.name || ref.id || ref.uid || k})`);
    const alias = getEntryAlias(k);
    const displayName = (useAlias && alias) ? alias : fullName;
    const enabled = entry ? !!entry.enabled : false;
    const locked = isItemLockedInGroup(group, k);
    const typeBadge = isOtherPreset ? st.blockedBadge : (TYPE_LABELS[ref.type] || ref.type);

    if (layout === 'chips' || layout === 'segmented') {
      const chipCls = layout === 'segmented' ? 'td-seg-opt' : 'td-chip-toggle';
      return `
        <button type='button' class='${chipCls} ${enabled ? 'on' : ''} ${!isMulti ? 'is-single' : ''} ${locked ? 'is-locked' : ''} ${missing ? 'is-missing' : ''} ${isOtherPreset ? 'is-other-preset' : ''}' data-action='toggle-entry' data-group-id='${escapeHtml(group.id)}' data-item-key='${escapeHtml(k)}' ${unavailable ? 'disabled' : ''} title='${escapeHtml(st.blockedReason || fullName)}${locked ? '（已锁定）' : ''}'>
          ${layout === 'chips' ? "<span class='td-chip-toggle-dot'></span>" : ''}
          <span class='td-chip-toggle-name'>${escapeHtml(displayName)}</span>
          ${locked ? "<span class='td-lock-glyph' title='已锁定'>🔒</span>" : ''}
        </button>`;
    }

    const drawerId = `${group.id}::${k}`;
    const drawerOpen = state.activeItemDrawerId === drawerId;
    const disableTitle = isOtherPreset ? st.blockedReason : (locked ? '已锁定防误关，点击锁图标或更多操作解锁' : '');
    const controlBtn = isMulti
      ? `<button type='button' class='td-switch sm ${enabled ? 'on' : ''}' data-action='toggle-entry' data-group-id='${escapeHtml(group.id)}' data-item-key='${escapeHtml(k)}' ${unavailable ? 'disabled' : ''} title='${escapeHtml(disableTitle || '点击开关条目')}'></button>`
      : `<button type='button' class='td-radio-btn' data-action='toggle-entry' data-group-id='${escapeHtml(group.id)}' data-item-key='${escapeHtml(k)}' ${unavailable ? 'disabled' : ''} title='${escapeHtml(disableTitle || '点击切换选中')}'><span class='td-radio-dot ${enabled ? 'on' : ''}'></span></button>`;
    const gripHtml = dragEnabled && !gQuery && !pQuery && !isRule
      ? `<span class='td-drag-grip' data-drag-type='item' data-group-id='${escapeHtml(group.id)}' data-item-key='${escapeHtml(k)}' data-drag-label='${escapeHtml(fullName)}' title='按住拖拽移动'>${ICONS.gripDots}</span>`
      : '';
    const inlineOps = [
      locked ? `<button type='button' class='td-icon-btn is-lock-on' data-action='toggle-lock-entry' data-group-id='${escapeHtml(group.id)}' data-item-key='${escapeHtml(k)}' title='已锁定防误关，点击解锁'>🔒</button>` : '',
      isRule ? "<span class='td-src-badge is-rule'>规则</span>" : '',
      (!foldBadge || isOtherPreset) ? `<span class='td-src-badge'>${escapeHtml(typeBadge)}</span>` : '',
      !foldPreview && !unavailable ? `<button class='td-icon-btn' data-action='preview-entry' data-group-id='${escapeHtml(group.id)}' data-item-key='${escapeHtml(k)}' title='预览与编辑'>${ICONS.eye}</button>` : '',
      !foldRemove && !isRule ? `<button class='td-icon-btn danger' data-action='remove-entry' data-group-id='${escapeHtml(group.id)}' data-item-key='${escapeHtml(k)}' title='从分组移除'>${ICONS.minusCircle}</button>` : '',
      controlBtn,
      `<button class='td-icon-btn ${drawerOpen ? 'is-active' : ''}' data-action='toggle-item-drawer' data-group-id='${escapeHtml(group.id)}' data-item-key='${escapeHtml(k)}' title='更多操作（锁定/别名/复制移动）'>${ICONS.more}</button>`,
    ].join('');
    const drawerHtml = drawerOpen
      ? `
        <div class='td-item-drawer'>
          ${foldBadge && !isOtherPreset ? `<span class='td-src-badge'>类型: ${escapeHtml(typeBadge)}</span>` : ''}
          <button class='td-group-menu-btn' style='flex:0 1 auto;' data-action='toggle-lock-entry' data-group-id='${escapeHtml(group.id)}' data-item-key='${escapeHtml(k)}'>${locked ? '🔓 解锁' : '🔒 锁定'}</button>
          <button class='td-group-menu-btn' style='flex:0 1 auto;' data-action='edit-entry-alias' data-item-key='${escapeHtml(k)}' data-item-name='${escapeHtml(fullName)}'>${ICONS.edit} 别名${alias ? `:${escapeHtml(alias)}` : ''}</button>
          ${!isRule ? `<button class='td-group-menu-btn' style='flex:0 1 auto;' data-action='gt-open-item-mc' data-group-id='${escapeHtml(group.id)}' data-item-key='${escapeHtml(k)}'>${ICONS.copy} 复制/移动</button>` : ''}
          ${foldPreview && !unavailable ? `<button class='td-group-menu-btn' style='flex:0 1 auto;' data-action='preview-entry' data-group-id='${escapeHtml(group.id)}' data-item-key='${escapeHtml(k)}'>${ICONS.eye} 预览与编辑</button>` : ''}
          ${foldRemove && !isRule ? `<button class='td-group-menu-btn danger' style='flex:0 1 auto;' data-action='remove-entry' data-group-id='${escapeHtml(group.id)}' data-item-key='${escapeHtml(k)}'>${ICONS.minusCircle} 移出</button>` : ''}
        </div>`
      : '';

    return `
      <div class='td-item-wrap' data-group-id='${escapeHtml(group.id)}' data-item-key='${escapeHtml(k)}'>
        <div class='td-item ${missing ? 'missing' : ''} ${isOtherPreset ? 'is-other-preset' : ''} ${locked ? 'is-locked' : ''}' data-group-id='${escapeHtml(group.id)}' data-item-key='${escapeHtml(k)}' ${disableTitle ? `title='${escapeHtml(disableTitle)}'` : ''}>
          ${gripHtml}
          <div class='td-item-main'><span class='td-item-name' title='${escapeHtml(fullName)}'>${escapeHtml(displayName)}</span></div>
          <div class='td-item-ops'>${inlineOps}</div>
        </div>
        ${drawerHtml}
      </div>`;
  }).join('');

  return `${combosHtml}${itemsHtml}`;
}

function renderGroupScenesInlineHtml(group, activeScheme) {
  const scenes = group.meta?.scenes || [];
  if (scenes.length === 0) return '';
  const pills = scenes.map((sc) => {
    const m = getSceneMatchStatus(sc, activeScheme);
    const dot = sc.color ? `<span class='td-scene-dot' style='background:${escapeHtml(sc.color)};'></span>` : '';
    return `<button type='button' class='td-scene-pill ${m === 'exact' ? 'is-exact' : (m === 'partial' ? 'is-partial' : '')}' data-action='gt-apply-scene' data-scene-id='${escapeHtml(sc.id)}' data-group-id='${escapeHtml(group.id)}'>${dot}<span>${escapeHtml(sc.name)}</span></button>`;
  }).join('');
  return `<div class='td-scenes-strip is-in-group'>${pills}</div>`;
}

export function renderGroupHtml(group, depth) {
  const activeScheme = getActiveScheme();
  const pQuery = (state.groupPanelSearch || '').trim().toLowerCase();
  const pFilter = state.groupPanelFilter || 'all';
  if ((pQuery || pFilter !== 'all') && !groupMatchesGlobalFilter(group, pQuery, pFilter, activeScheme)) return '';

  const dragEnabled = !!state.store.settings.enableDragSort;
  const gColor = group.meta?.color || '';
  const groupStyle = gColor ? `style='--td-grp-accent:${escapeHtml(gColor)};border-left:3.5px solid ${escapeHtml(gColor)};'` : '';

  if (group.meta?.kind === 'divider') {
    const divStyle = gColor ? `style='--td-grp-accent:${escapeHtml(gColor)};'` : '';
    const divMenuOpen = state.activeGroupMenuId === group.id;
    const grip = dragEnabled
      ? `<span class='td-drag-grip' data-drag-type='group' data-group-id='${escapeHtml(group.id)}' data-drag-label='${escapeHtml(group.name)}' title='拖拽移动分隔条'>${ICONS.gripDots}</span>`
      : '';
    return `
      <div class='td-group is-divider' data-group-id='${escapeHtml(group.id)}' ${divStyle}>
        <div class='td-divider-head'>
          ${grip}
          <span class='td-divider-line'></span>
          <div class='td-divider-center'>
            <span class='td-divider-title'>${escapeHtml(group.name)}</span>
            ${group.meta?.note ? `<span class='td-divider-note'>${escapeHtml(group.meta.note)}</span>` : ''}
          </div>
          <span class='td-divider-line'></span>
          <button type='button' class='td-icon-btn td-divider-more ${divMenuOpen ? 'is-active' : ''}' data-action='toggle-group-menu' data-group-id='${escapeHtml(group.id)}' title='分隔条操作'>${ICONS.more}</button>
        </div>
        ${divMenuOpen ? `
          <div class='td-divider-menu' data-stop-collapse='1'>
            <button type='button' class='td-group-menu-btn' style='flex:0 1 auto;' data-action='edit-group' data-group-id='${escapeHtml(group.id)}'>${ICONS.edit} 编辑</button>
            <button type='button' class='td-group-menu-btn danger' style='flex:0 1 auto;' data-action='delete-group' data-group-id='${escapeHtml(group.id)}'>${ICONS.trash} 删除</button>
          </div>` : ''}
      </div>`;
  }

  const children = group.children || [];
  const gQueryRaw = state.groupSearch[group.id] || '';
  const gQuery = gQueryRaw.trim();
  const collapseGrp = state.store.settings.collapseGroupActions !== false;
  const grpCfg = state.store.settings.collapsedGroupItems || { quickToggle: false, add: true, subgroup: true, edit: true, delete: true };
  const foldQuick = collapseGrp && !!grpCfg.quickToggle;
  const foldAdd = collapseGrp && !!grpCfg.add;
  const foldSub = collapseGrp && !!grpCfg.subgroup;
  const foldEdit = collapseGrp && !!grpCfg.edit;
  const foldDel = collapseGrp && !!grpCfg.delete;
  const stats = getGroupSubtreeStats(group, activeScheme);
  const cascade = !!group.meta?.cascadeChildren;
  const isMulti = group.mode === 'multi';
  const isMemory = isMulti && !!group.meta?.memoryToggle;
  const isExclusive = !!group.meta?.exclusiveChildren;
  const hasRule = !!group.meta?.rule;
  const ctrlValid = cascade ? stats.valid : stats.directValid;
  const ctrlActive = cascade ? stats.active : stats.directActive;
  const isAllActive = ctrlValid > 0 && ctrlActive === ctrlValid;
  const isSwitchOn = isMemory ? (ctrlValid > 0 && ctrlActive > 0) : isAllActive;
  const menuOpen = state.activeGroupMenuId === group.id;
  const isCollapsed = !!group.collapsed && !gQuery && !pQuery && pFilter === 'all';
  const countText = stats.hasChildren
    ? (stats.directTotal > 0 ? `${stats.directActive}/${stats.directTotal} · 全${stats.active}/${stats.total}` : `全${stats.active}/${stats.total}`)
    : `${stats.directActive}/${stats.directTotal}`;

  const itemsLayoutCls = getGroupItemsLayoutClass(group);
  const itemsHtml = renderGroupItemsListHtml(group);
  const groupScenesHtml = renderGroupScenesInlineHtml(group, activeScheme);
  const childrenHtml = children.length > 0
    ? `<div class='td-group-children' data-parent-group-id='${escapeHtml(group.id)}'>${children.map((cg) => renderGroupHtml(cg, depth + 1)).join('')}</div>`
    : '';
  const switchTitle = isMemory
    ? (isSwitchOn ? '记忆开关：点击记住当前并关闭' : '记忆开关：点击恢复上次启用状态')
    : (cascade ? '级联开关（含子分组）' : (isAllActive ? '一键全关' : '一键全开'));
  const quickSwitch = isMulti
    ? `<button class='td-switch ${isSwitchOn ? 'on' : ''}' data-action='toggle-multi-group' data-group-id='${escapeHtml(group.id)}' title='${switchTitle}'></button>`
    : '';
  const groupInlineActions = [
    !foldQuick ? quickSwitch : '',
    !foldAdd ? `<button class='td-icon-btn accent' data-action='open-picker' data-group-id='${escapeHtml(group.id)}' title='添加条目'>${ICONS.plus}</button>` : '',
    !foldSub ? `<button class='td-icon-btn' data-action='new-subgroup' data-group-id='${escapeHtml(group.id)}' title='子分组'>${ICONS.folderPlus}</button>` : '',
    !foldEdit ? `<button class='td-icon-btn' data-action='edit-group' data-group-id='${escapeHtml(group.id)}' title='编辑分组'>${ICONS.edit}</button>` : '',
    !foldDel ? `<button class='td-icon-btn danger' data-action='delete-group' data-group-id='${escapeHtml(group.id)}' title='删除分组'>${ICONS.trash}</button>` : '',
    `<button class='td-icon-btn ${menuOpen || gQuery ? 'is-active' : ''}' data-action='toggle-group-menu' data-group-id='${escapeHtml(group.id)}' title='搜索与更多操作'>${ICONS.more}</button>`,
  ].join('');
  const groupGripHtml = dragEnabled
    ? `<span class='td-drag-grip' data-drag-type='group' data-group-id='${escapeHtml(group.id)}' data-drag-label='${escapeHtml(group.name)}' title='按住拖拽排序或嵌套'>${ICONS.gripDots}</span>`
    : '';
  const isTempList = !!state.groupTempListView?.[group.id];
  const isCompactLayout = group.meta?.layout === 'chips' || group.meta?.layout === 'segmented';
  const foldedMenuBtns = [
    isCompactLayout ? `<button class='td-group-menu-btn ${isTempList ? 'is-active' : ''}' data-action='toggle-group-list-manage' data-group-id='${escapeHtml(group.id)}'>${ICONS.list} ${isTempList ? '回到按钮视图' : '列表管理'}</button>` : '',
    foldQuick && isMulti ? `<button class='td-group-menu-btn' data-action='toggle-multi-group' data-group-id='${escapeHtml(group.id)}'>${isSwitchOn ? (isMemory ? '记忆关闭' : '一键全关') : (isMemory ? '记忆恢复' : '一键全开')}</button>` : '',
    foldAdd ? `<button class='td-group-menu-btn' data-action='open-picker' data-group-id='${escapeHtml(group.id)}'>${ICONS.plus} 添加条目</button>` : '',
    foldSub ? `<button class='td-group-menu-btn' data-action='new-subgroup' data-group-id='${escapeHtml(group.id)}'>${ICONS.folderPlus} 子分组</button>` : '',
    foldEdit ? `<button class='td-group-menu-btn' data-action='edit-group' data-group-id='${escapeHtml(group.id)}'>${ICONS.edit} 编辑</button>` : '',
    `<button class='td-group-menu-btn' data-action='gt-open-locks' data-group-id='${escapeHtml(group.id)}'>🔒 批量锁定</button>`,
    `<button class='td-group-menu-btn' data-action='gt-open-scenes' data-group-id='${escapeHtml(group.id)}'>${ICONS.sparkles} 场景</button>`,
    `<button class='td-group-menu-btn' data-action='gt-open-combos' data-group-id='${escapeHtml(group.id)}'>${ICONS.link} 复合</button>`,
    `<button class='td-group-menu-btn' data-action='gt-open-sort' data-group-id='${escapeHtml(group.id)}'>${ICONS.list} 排序</button>`,
    `<button class='td-group-menu-btn' data-action='gt-dup-group' data-group-id='${escapeHtml(group.id)}'>${ICONS.copy} 复制</button>`,
    `<button class='td-group-menu-btn' data-action='gt-open-cross-scheme' data-group-id='${escapeHtml(group.id)}'>${ICONS.move} 跨方案</button>`,
    `<button class='td-group-menu-btn' data-action='gt-open-io' data-group-id='${escapeHtml(group.id)}'>${ICONS.download} 导出</button>`,
    foldDel ? `<button class='td-group-menu-btn danger' data-action='delete-group' data-group-id='${escapeHtml(group.id)}'>${ICONS.trash} 删除</button>` : '',
  ].filter(Boolean).join('');

  const menuBarHtml = menuOpen
    ? `
      <div class='td-group-menu' data-stop-collapse='1'>
        <div class='td-search-input-wrap'>
          <input class='td-search-input' data-role='group-search-input' data-group-id='${escapeHtml(group.id)}' type='text' placeholder='搜索当前分组条目（不含子分组）...' value='${escapeHtml(gQueryRaw)}' />
          ${gQueryRaw ? `<button type='button' class='td-search-clear' data-action='clear-group-search' data-group-id='${escapeHtml(group.id)}' title='清空'>${ICONS.close}</button>` : ''}
        </div>
        ${foldedMenuBtns ? `<div class='td-group-menu-btns'>${foldedMenuBtns}</div>` : ''}
      </div>`
    : '';
  const noteHtml = group.meta?.note ? `<div class='td-group-note'>${escapeHtml(group.meta.note)}</div>` : '';

  return `
    <div class='td-group ${depth > 0 ? 'is-nested' : ''} ${isCollapsed ? 'collapsed' : ''}' data-group-id='${escapeHtml(group.id)}' ${groupStyle}>
      <div class='td-group-sticky-top' style='--td-sticky-z:${20 + Math.min(depth, 6) * 2};'>
        <div class='td-group-head' data-action='toggle-collapse' data-group-id='${escapeHtml(group.id)}'>
          <div class='td-group-left'>
            ${groupGripHtml}
            <span class='td-chevron'>${ICONS.chevron}</span>
            <span class='td-group-name' title='${escapeHtml(group.name)}'>${escapeHtml(group.name)}</span>
            <span class='td-mode-tag ${isMulti ? 'multi' : 'single'}'>${isMulti ? (isMemory ? '多·记' : (cascade ? '多·级' : '多选')) : '单选'}</span>
            ${isExclusive ? "<span class='td-mode-tag single'>互斥</span>" : ''}
            ${hasRule ? "<span class='td-mode-tag ok'>动态</span>" : ''}
            <span class='td-count-tag'>${countText}</span>
          </div>
          <div class='td-group-actions' data-stop-collapse='1'>${groupInlineActions}</div>
        </div>
        ${menuBarHtml}
      </div>
      <div class='td-group-body'>
        ${noteHtml}
        ${groupScenesHtml}
        ${itemsHtml ? `<div class='td-group-items ${itemsLayoutCls}' data-group-id='${escapeHtml(group.id)}'>${itemsHtml}</div>` : ''}
        ${childrenHtml}
      </div>
    </div>`;
}

export function getPickerSections() {
  const m = state.modal;
  if (!m || m.type !== 'picker') return [];
  const src = m.source || 'preset';
  const q = (m.query || '').trim().toLowerCase();
  const filter = m.filter || 'all';
  const selectedMap = m.selectedMap;

  const matchItem = (item) => {
    if (filter === 'enabled' && !item.enabled) return false;
    if (filter === 'disabled' && item.enabled) return false;
    if (filter === 'selected' && !selectedMap.has(item.key)) return false;
    if (!q) return true;
    const n = (item.name || '').toLowerCase();
    const k = (item.key || '').toLowerCase();
    let extra = '';
    if (item.raw && typeof item.raw.content === 'string') extra = item.raw.content.toLowerCase();
    else if (item.raw && typeof item.raw.find_regex === 'string') extra = item.raw.find_regex.toLowerCase();
    return n.includes(q) || k.includes(q) || extra.includes(q);
  };

  if (src === 'preset') {
    return [{ scopeKey: 'preset-main', title: `当前预设条目 · ${state.presetName}`, items: state.catalog.preset.filter(matchItem) }];
  }
  if (src === 'worldbook') {
    return state.catalog.worldbook.groups.map((g) => ({ scopeKey: g.scopeKey, title: g.title, items: g.items.filter(matchItem) })).filter((g) => g.items.length > 0);
  }
  if (src === 'script') {
    return state.catalog.script.map((g) => ({ scopeKey: g.scopeKey, title: g.title, items: g.items.filter(matchItem) })).filter((g) => g.items.length > 0);
  }
  if (src === 'regex') {
    return state.catalog.regex.map((g) => ({ scopeKey: g.scopeKey, title: g.title, items: g.items.filter(matchItem) })).filter((g) => g.items.length > 0);
  }
  return [];
}

export function updatePickerList() {
  const modalLayerEl = uiCtx.getModalLayer();
  if (!modalLayerEl || !state.modal || state.modal.type !== 'picker') return;
  const listEl = modalLayerEl.querySelector('.td-picker-list');
  const prevScrollTop = listEl ? listEl.scrollTop : 0;
  const countEl = modalLayerEl.querySelector("[data-role='picker-count']");
  const summaryEl = modalLayerEl.querySelector("[data-role='picker-summary-text']");
  const ctrlBox = modalLayerEl.querySelector('.td-picker-controls');
  const toggleCtrlBtn = modalLayerEl.querySelector("[data-action='toggle-picker-controls']");
  const selectedChipEl = modalLayerEl.querySelector("[data-action='set-picker-filter'][data-filter='selected']");
  const modeBtn = modalLayerEl.querySelector("[data-action='toggle-picker-select-mode']");
  const rangeHintEl = modalLayerEl.querySelector("[data-role='picker-range-hint']");
  const selectedMap = state.modal.selectedMap;
  const src = state.modal.source || 'preset';
  const filter = state.modal.filter || 'all';
  const isRange = state.modal.selectMode === 'range';
  const anchorKey = state.modal.rangeAnchorKey;
  const ctrlOpen = !!state.modal.controlsOpen;

  if (ctrlBox) ctrlBox.classList.toggle('is-open', ctrlOpen);
  if (toggleCtrlBtn) toggleCtrlBtn.classList.toggle('is-active', ctrlOpen);
  if (summaryEl) {
    const qText = (state.modal.query || '').trim();
    summaryEl.textContent = `数据源: ${SOURCE_LABELS[src] || src} · ${FILTER_LABELS[filter] || '全部'}${qText ? ` · 搜"${qText}"` : ''}`;
  }

  modalLayerEl.querySelectorAll("[data-action='set-picker-source']").forEach((tab) => tab.classList.toggle('active', tab.getAttribute('data-source') === src));
  modalLayerEl.querySelectorAll("[data-action='set-picker-filter']").forEach((chip) => chip.classList.toggle('active', chip.getAttribute('data-filter') === filter));
  if (modeBtn) {
    modeBtn.classList.toggle('range-on', isRange);
    modeBtn.textContent = isRange ? '范围选择：开' : '单选点选';
  }
  if (rangeHintEl) {
    rangeHintEl.style.display = isRange ? 'block' : 'none';
    if (isRange) {
      if (anchorKey) {
        const anchorItem = state.catalog.byKey.get(anchorKey);
        rangeHintEl.textContent = `起点「${anchorItem ? anchorItem.name : anchorKey}」· 点击终点将${state.modal.rangeAction ? '批量选中' : '批量取消'}区间（再点起点取消）`;
      } else {
        rangeHintEl.textContent = '范围选择模式：先点击起点条目，再点击终点条目即可批量选区';
      }
    }
  }

  if (listEl) {
    if (src === 'worldbook' && state.loadingWorldbooks) {
      listEl.innerHTML = "<div class='td-group-empty'>正在加载世界书条目...</div>";
    } else {
      const sections = getPickerSections();
      let html = '';
      if (sections.length === 0 || sections.every((s) => s.items.length === 0)) {
        html = "<div class='td-group-empty'>当前数据源下没有匹配的条目</div>";
      } else {
        html = sections.map((sec) => {
          const rows = sec.items.map((item) => {
            const checked = selectedMap.has(item.key) || (!!item.legacyKey && selectedMap.has(item.legacyKey));
            const isAnchor = isRange && anchorKey === item.key;
            const folderSub = item.folder ? `[${item.folder}] ` : '';
            return `
              <div class='td-picker-row ${checked ? 'checked' : ''} ${isAnchor ? 'range-anchor' : ''}' data-item-key='${escapeHtml(item.key)}'>
                <div class='td-picker-left'>
                  <input class='td-checkbox' type='checkbox' data-action='toggle-pick' data-item-key='${escapeHtml(item.key)}' ${checked ? 'checked' : ''} />
                  <span class='td-item-name' title='${escapeHtml(folderSub + item.name)}'>${escapeHtml(folderSub + item.name)}</span>
                  ${isAnchor ? "<span class='td-mode-tag single'>起点</span>" : ''}
                  ${item.enabled ? "<span class='td-mode-tag multi'>启用</span>" : ''}
                </div>
                <button class='td-icon-btn' data-action='preview-entry' data-item-key='${escapeHtml(item.key)}' title='预览与编辑'>${ICONS.eye}</button>
              </div>`;
          }).join('');
          return `
            <div class='td-scope-head'>
              <span>${escapeHtml(sec.title)} (${sec.items.length})</span>
              <button class='td-chip' data-action='picker-select-scope' data-scope-key='${escapeHtml(sec.scopeKey)}'>全选本组</button>
            </div>
            ${rows}`;
        }).join('');
      }
      if (src === 'worldbook' && state.catalog.worldbook.unloadedBooks.length > 0) {
        html += `<div style='padding:10px 4px;text-align:center;'><button class='td-btn' data-action='load-all-worldbooks'>加载其余 ${state.catalog.worldbook.unloadedBooks.length} 本未绑定世界书</button></div>`;
      }
      listEl.innerHTML = html;
      if (prevScrollTop > 0) listEl.scrollTop = prevScrollTop;
    }
  }
  if (countEl) countEl.textContent = `已选 ${selectedMap.size} 项`;
  if (selectedChipEl) selectedChipEl.textContent = `已勾选 (${selectedMap.size})`;
}

function collectSchemeUniqueItems(scheme) {
  const seen = new Set();
  const out = [];
  const walk = (groups) => {
    (groups || []).forEach((g) => {
      (g.items || []).forEach((ref) => {
        const st = resolveGroupItemStatus(ref, scheme);
        const k = st.key;
        if (!k || seen.has(k)) return;
        seen.add(k);
        const name = st.entry ? st.entry.name : String(ref.name || ref.id || ref.uid || k);
        out.push({ key: k, name });
      });
      if (Array.isArray(g.children) && g.children.length > 0) walk(g.children);
    });
  };
  walk(scheme?.groups || []);
  return out;
}

export const groupsUiModule = {
  renderSelectPopup(sp, selectLayerEl) {
    if (sp.type !== 'entryAliasManager') return false;
    const scheme = getActiveScheme();
    const items = collectSchemeUniqueItems(scheme);
    const activeJob = state.aliasAiJob && state.aliasAiJob.schemeId === scheme.id ? state.aliasAiJob : null;
    if (activeJob) {
      sp.aiLoading = !!activeJob.loading;
      if (activeJob.startedAt) sp.startedAt = activeJob.startedAt;
    }
    if (!sp.drafts || typeof sp.drafts !== 'object') {
      sp.drafts = {};
      items.forEach((it) => { sp.drafts[it.key] = getEntryAlias(it.key); });
      if (activeJob?.drafts && typeof activeJob.drafts === 'object') {
        Object.assign(sp.drafts, activeJob.drafts);
      }
    }
    const cfg = state.store.settings.aiEditConfig || (state.store.settings.aiEditConfig = { proxyPreset: '', jailbreakPreset: '', model: '' });
    const customApis = getCustomApiList();
    const rawTarget = String(cfg.proxyPreset || '');
    const selectedApi = rawTarget.startsWith(CUSTOM_API_PREFIX)
      ? getCustomApiById(rawTarget.slice(CUSTOM_API_PREFIX.length))
      : null;
    const isCustom = !!selectedApi;
    const apiOpts = [
      `<option value='' ${!isCustom ? 'selected' : ''}>跟随酒馆当前连接</option>`,
      ...customApis.map((api) => {
        const val = `${CUSTOM_API_PREFIX}${api.id}`;
        const suffix = api.keyStorage === 'session' ? ' (临时)' : (isApiSecretsLocked() ? ' [已锁定]' : '');
        return `<option value='${escapeHtml(val)}' ${val === rawTarget ? 'selected' : ''}>${escapeHtml(api.name + suffix)}</option>`;
      }),
    ].join('');
    const fetched = Array.isArray(state.aiFetchedModels) ? state.aiFetchedModels.slice() : [];
    if (selectedApi?.model && !fetched.includes(selectedApi.model)) fetched.unshift(selectedApi.model);
    if (cfg.model && !fetched.includes(cfg.model)) fetched.unshift(cfg.model);
    const modelOpts = [
      `<option value=''>${isCustom ? (selectedApi.model ? `默认 (${escapeHtml(selectedApi.model)})` : '未设默认模型') : '跟随酒馆当前模型'}</option>`,
      ...fetched.map((m) => `<option value='${escapeHtml(m)}' ${m === cfg.model ? 'selected' : ''}>${escapeHtml(m)}</option>`),
    ].join('');

    const aiSec = sp.aiLoading ? Math.max(0, Math.floor((Date.now() - (sp.startedAt || Date.now())) / 1000)) : 0;
    const rowsHtml = items.length === 0
      ? "<div class='td-group-empty'>当前方案暂无条目</div>"
      : items.map((it) => `
          <div class='td-storage-row' style='padding:6px 9px;gap:6px;'>
            <div style='flex:1;min-width:120px;font-size:12px;word-break:break-word;' title='${escapeHtml(it.name)}'>${escapeHtml(it.name)}</div>
            <input type='text' class='td-input' data-role='alias-input' data-item-key='${escapeHtml(it.key)}' value='${escapeHtml(sp.drafts[it.key] ?? '')}' placeholder='短别名（留空用原名）' style='width:124px;height:28px;font-size:12px;border-radius:7px;flex-shrink:0;' />
          </div>`).join('');

    selectLayerEl.innerHTML = `
      <div class='td-modal td-modal-tall'>
        <div class='td-modal-head'>
          <div class='td-modal-title'>${ICONS.edit} 条目短别名管理 · ${escapeHtml(scheme.name)} (${items.length})</div>
          <button type='button' class='td-icon-btn' data-action='close-select-popup'>${ICONS.close}</button>
        </div>
        <div class='td-modal-body td-picker-body' style='gap:8px;'>
          <div style='font-size:11.5px;color:var(--td-text-muted);line-height:1.45;'>
            用于轻量模式及主面板（开启「主面板短别名」后）显示精简名称，<strong>绝不修改原预设或条目</strong>。AI 生成仅发送条目名称，极省 token。
          </div>
          <div class='td-form-grid' style='gap:6px;flex-shrink:0;'>
            <select class='td-select' id='td-alias-api-select' style='height:30px;font-size:12px;'>${apiOpts}</select>
            <div style='display:flex;gap:5px;align-items:center;'>
              <select class='td-select' id='td-alias-model-select' style='flex:1;min-width:0;height:30px;font-size:12px;'>${modelOpts}</select>
              <button type='button' class='td-btn xs' data-action='alias-fetch-models' style='height:30px;flex-shrink:0;' ${state.aiFetchingModels ? 'disabled' : ''}>${state.aiFetchingModels ? '拉取中' : '拉取'}</button>
            </div>
          </div>
          <div style='display:flex;gap:6px;flex-wrap:wrap;'>
            <button type='button' class='td-btn sm ${sp.aiLoading ? 'danger' : 'warn'}' data-action='alias-ai-gen' ${items.length === 0 ? 'disabled' : ''}>${sp.aiLoading ? `停止生成 (${aiSec}s)` : `${ICONS.sparkles} AI 一键生成短别名`}</button>
            <button type='button' class='td-btn sm danger' data-action='alias-clear-all' ${items.length === 0 ? 'disabled' : ''}>清空本方案别名</button>
          </div>
          <div class='td-picker-list td-scroll'>${rowsHtml}</div>
        </div>
        <div class='td-modal-foot'>
          <button type='button' class='td-btn' data-action='close-select-popup'>取消</button>
          <button type='button' class='td-btn primary' data-action='alias-save-all'>${ICONS.save} 保存别名</button>
        </div>
      </div>`;
    uiCtx.syncOverlayBounds();
    return true;
  },

  renderModal(m, modalLayerEl) {
    if (m.type === 'schemeForm') {
      const title = m.mode === 'rename' ? '重命名方案' : (m.mode === 'duplicate' ? '复制方案' : '新建方案');
      const curScheme = m.mode === 'rename' ? ensureSchemesPool().find((s) => s.id === m.schemeId) : null;
      const curSources = curScheme ? getSchemeSources(curScheme) : [];
      const tipHtml = m.mode === 'rename'
        ? `<div class='td-field'>
             <label class='td-label'>当前方案来源 (${curSources.length})</label>
             ${curSources.length > 0
               ? `<div class='td-scheme-sources-wrap td-scroll' style='max-height:120px;overflow-y:auto;padding:8px;border-radius:10px;background:var(--td-surface);border:1px solid var(--td-border);'>
                    ${curSources.map((src) => `
                      <span class='td-scheme-src-chip ${src === state.presetName ? 'is-current' : ''}' title='${escapeHtml(src)}'>
                        <span class='td-scheme-src-name'>${escapeHtml(src)}</span>
                        <button type='button' class='td-scheme-src-del' data-action='unbind-scheme-source' data-scheme-id='${escapeHtml(curScheme.id)}' data-source='${escapeHtml(src)}' title='解除源「${escapeHtml(src)}」'>×</button>
                      </span>`).join('')}
                  </div>`
               : `<div style='font-size:12px;color:var(--td-text-muted);line-height:1.5;'>未绑定源（可在各预设下通过 🔗 绑定按钮指定）</div>`}
           </div>`
        : `<div style='font-size:12px;color:var(--td-text-muted);line-height:1.5;'>新方案默认不指定源；如需限定仅作用于特定预设，请在创建后通过 🔗 绑定按钮绑定（支持绑定多个来源预设）。</div>`;
      modalLayerEl.innerHTML = `<div class='td-modal td-modal-sm'><div class='td-modal-head'><div class='td-modal-title'>${title}</div><button class='td-icon-btn' data-action='close-modal'>${ICONS.close}</button></div><div class='td-modal-body'><div class='td-field'><label class='td-label'>方案名称</label><input class='td-input' id='td-scheme-name-input' type='text' placeholder='例如：日常聊天、战斗模式、纯文风...' value='${escapeHtml(m.name || '')}' /></div>${tipHtml}</div><div class='td-modal-foot'><button class='td-btn' data-action='close-modal'>取消</button><button class='td-btn primary' data-action='submit-scheme-form'>确定</button></div></div>`;
      uiCtx.syncOverlayBounds();
      return true;
    }

    if (m.type === 'bindings') {
      const pool = ensureSchemesPool(), selectedSet = m.selectedIds;
      const rowsHtml = pool.map((s) => {
        const sources = getSchemeSources(s);
        const sourcesHtml = sources.length > 0
          ? `<div class='td-scheme-sources-wrap'>${sources.map((src) => `
              <span class='td-scheme-src-chip ${src === state.presetName ? 'is-current' : ''}' title='${escapeHtml(src)}'>
                <span class='td-scheme-src-name'>${escapeHtml(src)}</span>
                <button type='button' class='td-scheme-src-del' data-action='unbind-scheme-source' data-scheme-id='${escapeHtml(s.id)}' data-source='${escapeHtml(src)}' title='单独解除源「${escapeHtml(src)}」'>×</button>
              </span>`).join('')}</div>`
          : `<span style='font-size:11.5px;color:var(--td-text-dim);'>未指定源</span>`;
        return `
          <div class='td-bind-card ${selectedSet.has(s.id) ? 'checked' : ''}'>
            <div class='td-bind-card-head'>
              <div class='td-picker-left'>
                <input class='td-checkbox' type='checkbox' data-action='toggle-bind-scheme' data-scheme-id='${escapeHtml(s.id)}' ${selectedSet.has(s.id) ? 'checked' : ''} />
                <span class='td-item-name' title='${escapeHtml(s.name)}'>${escapeHtml(s.name)}</span>
              </div>
              <span class='td-count-tag'>${(s.groups || []).length} 组</span>
            </div>
            <div class='td-bind-card-sources'>
              <span class='td-scheme-sources-label'>来源</span>
              ${sourcesHtml}
            </div>
          </div>`;
      }).join('');
      modalLayerEl.innerHTML = `<div class='td-modal'><div class='td-modal-head'><div class='td-modal-title'>预设方案绑定 · ${escapeHtml(state.presetName)}</div><div class='td-modal-head-actions'><button class='td-icon-btn' data-action='open-help' data-help-key='bindings' title='功能说明'>${ICONS.help}</button><button class='td-icon-btn' data-action='close-modal'>${ICONS.close}</button></div></div><div class='td-modal-body'><div style='font-size:12.5px;color:var(--td-text-muted);line-height:1.5;'>勾选即可将当前预设「${escapeHtml(state.presetName)}」指定为对应方案的源（支持多源共用）；点击各来源标签右侧的 × 可单独解除对应预设的源。若当前预设未绑定任何方案，默认列出全部方案。</div><div class='td-bind-list'>${rowsHtml}</div></div><div class='td-modal-foot'><button class='td-btn' style='margin-right:auto;' data-action='clear-bindings'>全部不选(解绑)</button><button class='td-btn' data-action='close-modal'>取消</button><button class='td-btn primary' data-action='save-bindings'>保存绑定</button></div></div>`;
      uiCtx.syncOverlayBounds();
      return true;
    }

    if (m.type === 'groupForm') {
      const isEdit = !!m.groupId;
      const isDivider = m.kind === 'divider';
      const title = isEdit ? '编辑分组' : (m.parentId ? `新建子分组 · ${m.parentName || ''}` : '新建分组');
      const colorDots = GROUP_COLORS.map((c) => (
        `<button type='button' class='td-color-dot ${(m.color || '') === c ? 'active' : ''}' data-action='set-modal-color' data-color='${escapeHtml(c)}' style='${c ? `background:${escapeHtml(c)};` : ''}' title='${c || '默认色'}'>${c ? '' : '×'}</button>`
      )).join('');
      const rule = m.rule || { source: '', book: '', scope: '', strategy: '', keyword: '', regex: '', matchMode: 'any', matchField: 'name', excludeKeys: [] };
      const ruleRes = rule.source ? analyzeDynamicRule(rule) : null;
      const ruleBadgeText = !rule.source
        ? '未启用'
        : (ruleRes.error ? '规则有误' : `匹配 ${ruleRes.matchedCount} 项${ruleRes.excludedCount > 0 ? ` (-${ruleRes.excludedCount})` : ''}`);
      const wbOpts = [
        `<option value=''>全部已加载世界书</option>`,
        ...(state.catalog.worldbook.groups || []).map((g) => `<option value='${escapeHtml(g.bookName)}' ${rule.book === g.bookName ? 'selected' : ''}>${escapeHtml(g.bookName)}</option>`),
      ].join('');
      const defOpts = isEdit
        ? [
            `<option value=''>无默认回落项</option>`,
            ...(findGroupNode(getActiveScheme().groups, m.groupId)?.group?.items || []).map((r) => {
              const k = r.key || makeItemKey(r);
              return `<option value='${escapeHtml(k)}' ${m.defaultKey === k ? 'selected' : ''}>${escapeHtml(r.name || r.id || k)}</option>`;
            }),
          ].join('')
        : `<option value=''>保存后添加条目再指定</option>`;
      modalLayerEl.innerHTML = `
        <div class='td-modal'>
          <div class='td-modal-head'><div class='td-modal-title'>${escapeHtml(title)}</div><div class='td-modal-head-actions'><button class='td-icon-btn' data-action='open-help' data-help-key='groupForm' title='功能说明'>${ICONS.help}</button><button class='td-icon-btn' data-action='close-modal'>${ICONS.close}</button></div></div>
          <div class='td-modal-body' style='gap:10px;'>
            <div class='td-field'><label class='td-label'>${isDivider ? '分隔标题' : '分组名称'}</label><input class='td-input' id='td-group-name-input' type='text' placeholder='${isDivider ? '例如：— 核心文风区 —' : '例如：破限预设、文风切换、功能开关...'}' value='${escapeHtml(m.name || '')}' /></div>
            <div class='td-field'>
              <label class='td-label'>类型</label>
              <div class='td-seg-grid'>
                <button type='button' class='td-seg-card ${!isDivider ? 'active' : ''}' data-action='set-modal-kind' data-kind='normal'><div class='td-seg-title'>普通分组</div><div class='td-seg-desc'>可容纳条目、子分组与复合开关</div></button>
                <button type='button' class='td-seg-card ${isDivider ? 'active' : ''}' data-action='set-modal-kind' data-kind='divider'><div class='td-seg-title'>分隔标题条</div><div class='td-seg-desc'>仅作为视觉分区标题</div></button>
              </div>
            </div>
            <div class='td-field'><label class='td-label'>备注说明（可选）</label><input class='td-input' id='td-group-note-input' type='text' placeholder='简短说明此分组用途...' value='${escapeHtml(m.note || '')}' style='height:34px;font-size:13px;' /></div>
            <div class='td-field'><label class='td-label'>色标</label><div style='display:flex;align-items:center;gap:6px;flex-wrap:wrap;'>${colorDots}</div></div>
            ${!isDivider ? `
            <div class='td-field'><label class='td-label'>分组模式</label><div class='td-seg-grid'><button type='button' class='td-seg-card ${m.mode === 'multi' ? 'active' : ''}' data-action='set-modal-mode' data-mode='multi'><div class='td-seg-title'>多选分组</div><div class='td-seg-desc'>自由开关，支持全开/全关/级联</div></button><button type='button' class='td-seg-card single-card ${m.mode === 'single' ? 'active' : ''}' data-action='set-modal-mode' data-mode='single'><div class='td-seg-title'>单选分组</div><div class='td-seg-desc'>组内互斥，开一项自动关其余</div></button></div></div>
            <div class='td-field'>
              <label class='td-label'>显示布局</label>
              <div class='td-source-tabs cols-3'>
                <button type='button' class='td-source-tab ${(m.layout || 'list') === 'list' ? 'active' : ''}' data-action='set-modal-layout' data-layout='list'>列表行</button>
                <button type='button' class='td-source-tab ${m.layout === 'chips' ? 'active' : ''}' data-action='set-modal-layout' data-layout='chips'>矩阵按钮</button>
                <button type='button' class='td-source-tab ${m.layout === 'segmented' ? 'active' : ''}' data-action='set-modal-layout' data-layout='segmented'>分段切换条</button>
              </div>
            </div>
            <details class='td-storage-card td-storage-module'>
              <summary class='td-storage-card-head td-storage-module-head'><span class='td-storage-module-title'>高级联动与防误关</span></summary>
              <div class='td-storage-module-body'>
                <div class='td-setting-row' style='display:${m.mode === 'multi' ? 'flex' : 'none'};'>
                  <div><div class='td-setting-title'>记忆总开关</div><div class='td-setting-desc'>关闭时记住已开启条目，再开时按记忆恢复</div></div>
                  <button type='button' class='td-switch ${m.memoryToggle ? 'on' : ''}' data-action='toggle-modal-group-opt' data-opt='memoryToggle'></button>
                </div>
                <div class='td-setting-row' style='display:${m.mode === 'multi' ? 'flex' : 'none'};'>
                  <div><div class='td-setting-title'>级联控制子分组</div><div class='td-setting-desc'>总开关同步开关所有子分组未锁定条目</div></div>
                  <button type='button' class='td-switch ${m.cascadeChildren ? 'on' : ''}' data-action='toggle-modal-group-opt' data-opt='cascadeChildren'></button>
                </div>
                <div class='td-setting-row' style='display:${m.mode === 'single' ? 'flex' : 'none'};'>
                  <div><div class='td-setting-title'>至少保留一项</div><div class='td-setting-desc'>禁止把单选组关空</div></div>
                  <button type='button' class='td-switch ${m.required ? 'on' : ''}' data-action='toggle-modal-group-opt' data-opt='required'></button>
                </div>
                <div class='td-field' style='display:${m.mode === 'single' ? 'flex' : 'none'};'>
                  <label class='td-label'>单选默认回落项</label>
                  <select class='td-select' id='td-group-default-select'>${defOpts}</select>
                </div>
                <div class='td-setting-row'>
                  <div><div class='td-setting-title'>子分组互斥（套件单选）</div><div class='td-setting-desc'>激活任一子组时自动关闭同级其他子组</div></div>
                  <button type='button' class='td-switch ${m.exclusiveChildren ? 'on' : ''}' data-action='toggle-modal-group-opt' data-opt='exclusiveChildren'></button>
                </div>
              </div>
            </details>
            <details class='td-storage-card td-storage-module' ${rule.source ? 'open' : ''}>
              <summary class='td-storage-card-head td-storage-module-head'><span class='td-storage-module-title'>动态规则收录（自动同步）</span><span class='td-count-tag' data-role='rule-preview-cnt'>${escapeHtml(ruleBadgeText)}</span></summary>
              <div class='td-storage-module-body'>
                <select class='td-select' id='td-group-rule-source'>
                  <option value='' ${!rule.source ? 'selected' : ''}>不启用动态规则</option>
                  <option value='preset' ${rule.source === 'preset' ? 'selected' : ''}>预设条目</option>
                  <option value='worldbook' ${rule.source === 'worldbook' ? 'selected' : ''}>世界书</option>
                  <option value='script' ${rule.source === 'script' ? 'selected' : ''}>酒馆脚本</option>
                  <option value='regex' ${rule.source === 'regex' ? 'selected' : ''}>正则条目</option>
                </select>
                ${rule.source === 'worldbook' ? `
                  <div class='td-form-grid'>
                    <select class='td-select' id='td-group-rule-book'>${wbOpts}</select>
                    <select class='td-select' id='td-group-rule-strategy'>
                      <option value='' ${!rule.strategy ? 'selected' : ''}>全部触发策略</option>
                      <option value='constant' ${rule.strategy === 'constant' ? 'selected' : ''}>常驻蓝灯</option>
                      <option value='selective' ${rule.strategy === 'selective' ? 'selected' : ''}>关键词绿灯</option>
                      <option value='vectorized' ${rule.strategy === 'vectorized' ? 'selected' : ''}>向量化</option>
                    </select>
                  </div>` : ''}
                ${(rule.source === 'script' || rule.source === 'regex') ? `
                  <select class='td-select' id='td-group-rule-scope'>
                    <option value='' ${!rule.scope ? 'selected' : ''}>全部作用域</option>
                    <option value='global' ${rule.scope === 'global' ? 'selected' : ''}>全局</option>
                    <option value='preset' ${rule.scope === 'preset' ? 'selected' : ''}>预设</option>
                    <option value='character' ${rule.scope === 'character' ? 'selected' : ''}>角色卡</option>
                  </select>` : ''}
                ${rule.source ? `
                  <div class='td-form-grid'>
                    <input type='text' class='td-input' id='td-group-rule-keyword' placeholder='多关键词用空格/逗号分隔' value='${escapeHtml(rule.keyword || '')}' style='height:32px;font-size:12.5px;' />
                    <input type='text' class='td-input' id='td-group-rule-regex' placeholder='正则过滤（可选）' value='${escapeHtml(rule.regex || '')}' style='height:32px;font-size:12.5px;' />
                  </div>
                  <div class='td-form-grid'>
                    <select class='td-select' id='td-group-rule-match-mode'>
                      <option value='any' ${rule.matchMode !== 'all' ? 'selected' : ''}>多关键词：任一匹配</option>
                      <option value='all' ${rule.matchMode === 'all' ? 'selected' : ''}>多关键词：全部匹配</option>
                    </select>
                    <select class='td-select' id='td-group-rule-match-field'>
                      <option value='name' ${(rule.matchField || 'name') === 'name' ? 'selected' : ''}>匹配范围：仅标题/目录</option>
                      <option value='keys' ${rule.matchField === 'keys' ? 'selected' : ''}>匹配范围：标题+关键词</option>
                      <option value='content' ${rule.matchField === 'content' ? 'selected' : ''}>匹配范围：标题+正文</option>
                    </select>
                  </div>
                  <div class='td-rule-preview-box' data-role='rule-preview-box'>${buildRulePreviewInnerHtml(rule, isEdit)}</div>` : ''}
              </div>
            </details>` : ''}
          </div>
          <div class='td-modal-foot'><button class='td-btn' data-action='close-modal'>取消</button><button class='td-btn primary' data-action='submit-group-form'>${isEdit ? '保存修改' : '创建分组'}</button></div>
        </div>`;
      uiCtx.syncOverlayBounds();
      return true;
    }

    if (m.type === 'picker') {
      const found = findGroupNode(getActiveScheme().groups, m.groupId), group = found ? found.group : null;
      modalLayerEl.innerHTML = `
        <div class='td-modal td-modal-tall'>
          <div class='td-modal-head'>
            <div class='td-modal-title'>添加 · ${escapeHtml(group ? group.name : '')}</div>
            <div class='td-modal-head-actions'><button class='td-btn' data-action='toggle-picker-controls'>${ICONS.sliders} 筛选与来源</button><button class='td-icon-btn' data-action='open-help' data-help-key='picker' title='功能说明'>${ICONS.help}</button><button class='td-icon-btn' data-action='close-modal'>${ICONS.close}</button></div>
          </div>
          <div class='td-modal-body td-picker-body'>
            <div class='td-picker-summary'><span data-role='picker-summary-text' style='overflow:hidden;text-overflow:ellipsis;white-space:nowrap;'></span><button class='td-chip' data-action='toggle-picker-select-mode'>单选点选</button></div>
            <div class='td-picker-controls'>
              <div class='td-source-tabs'><button class='td-source-tab' data-action='set-picker-source' data-source='preset'>预设条目</button><button class='td-source-tab' data-action='set-picker-source' data-source='worldbook'>世界书</button><button class='td-source-tab' data-action='set-picker-source' data-source='script'>酒馆脚本</button><button class='td-source-tab' data-action='set-picker-source' data-source='regex'>正则条目</button></div>
              <input class='td-input' id='td-picker-search' type='text' placeholder='搜索条目名称、ID 或正文关键字...' value='${escapeHtml(m.query || '')}' />
              <div class='td-filter-bar'><button class='td-chip' data-action='set-picker-filter' data-filter='all'>全部</button><button class='td-chip' data-action='set-picker-filter' data-filter='enabled'>已启用</button><button class='td-chip' data-action='set-picker-filter' data-filter='disabled'>未启用</button><button class='td-chip' data-action='set-picker-filter' data-filter='selected'>已勾选 (${m.selectedMap.size})</button><button class='td-chip' data-action='picker-select-visible'>全选当前</button><button class='td-chip' data-action='picker-unselect-visible'>清空当前</button></div>
            </div>
            <div class='td-range-hint' data-role='picker-range-hint' style='display:none;'></div>
            <div class='td-picker-list td-scroll'></div>
          </div>
          <div class='td-modal-foot'><span data-role='picker-count' style='margin-right:auto;font-size:13px;font-weight:600;color:var(--td-text-muted);'>已选 ${m.selectedMap.size} 项</span><button class='td-btn' data-action='close-modal'>取消</button><button class='td-btn primary' data-action='save-picker'>保存条目</button></div>
        </div>`;
      updatePickerList();
      uiCtx.syncOverlayBounds();
      return true;
    }

    return false;
  },

  handleClick(e, actionEl, action) {
    const panelMainEl = uiCtx.getPanelMainEl();
    const modalLayerEl = uiCtx.getModalLayer();
    const previewLayerEl = uiCtx.getPreviewLayer();
    const groupId = actionEl.getAttribute('data-group-id');
    const itemKey = actionEl.getAttribute('data-item-key');

    if (action === 'toggle-group-menu') {
      e.stopPropagation();
      state.activeGroupMenuId = state.activeGroupMenuId === groupId ? null : groupId;
      uiCtx.renderMainBodyOnly();
      if (state.activeGroupMenuId) {
        const inp = panelMainEl?.querySelector(`input[data-role='group-search-input'][data-group-id='${state.activeGroupMenuId}']`);
        if (inp && state.groupSearch[state.activeGroupMenuId]) inp.focus();
      }
      return true;
    }
    if (action === 'clear-group-search') {
      e.stopPropagation();
      delete state.groupSearch[groupId];
      const inp = panelMainEl?.querySelector(`input[data-role='group-search-input'][data-group-id='${groupId}']`);
      if (inp) { inp.value = ''; inp.focus(); }
      actionEl.remove();
      uiCtx.updateGroupItemsDom(groupId);
      return true;
    }
    if (action === 'toggle-group-list-manage') {
      e.stopPropagation();
      state.groupTempListView = state.groupTempListView || {};
      state.groupTempListView[groupId] = !state.groupTempListView[groupId];
      uiCtx.renderMainBodyOnly();
      return true;
    }
    if (action === 'edit-entry-alias') {
      e.stopPropagation();
      const origName = actionEl.getAttribute('data-item-name') || itemKey;
      openPrompt({
        title: '设置条目短别名',
        message: `原名称：${origName}\n轻量模式直接生效；主面板开启「主面板短别名」后同步生效，不会修改原预设。`,
        placeholder: '输入 2~8 字短别名...',
        defaultValue: getEntryAlias(itemKey),
        confirmText: '保存',
        confirmClass: 'primary',
        onConfirm: (val) => {
          setEntryAlias(itemKey, val);
          uiCtx.renderMainBodyOnly();
          if (state.liteOpen) uiCtx.renderLitePanel();
          notify('success', String(val || '').trim() ? '已保存条目短别名' : '已清除短别名');
        },
      });
      return true;
    }
    if (state.selectPopup?.type === 'entryAliasManager') {
      const sp = state.selectPopup;
      const selectLayerEl = uiCtx.getSelectLayer();
      const syncDraftsFromDom = () => {
        sp.drafts = sp.drafts || {};
        selectLayerEl?.querySelectorAll("input[data-role='alias-input']").forEach((inp) => {
          const k = inp.getAttribute('data-item-key');
          if (k) sp.drafts[k] = inp.value;
        });
      };
      if (action === 'alias-fetch-models') {
        syncDraftsFromDom();
        const cfg = state.store.settings.aiEditConfig || (state.store.settings.aiEditConfig = { proxyPreset: '', jailbreakPreset: '', model: '' });
        if (state.aiFetchingModels) return true;
        state.aiFetchingModels = true;
        uiCtx.renderSelectPopup();
        fetchModelsForApiTarget(cfg.proxyPreset || '')
          .then(({ models }) => {
            state.aiFetchingModels = false;
            state.aiFetchedModels = Array.isArray(models) ? models : [];
            if (state.selectPopup?.type === 'entryAliasManager') uiCtx.renderSelectPopup();
            notify(state.aiFetchedModels.length > 0 ? 'success' : 'warning', state.aiFetchedModels.length > 0 ? `已拉取 ${state.aiFetchedModels.length} 个模型` : '未获取到可用模型');
          })
          .catch((err) => {
            state.aiFetchingModels = false;
            if (state.selectPopup?.type === 'entryAliasManager') uiCtx.renderSelectPopup();
            notify('error', `拉取模型失败: ${err?.message || err}`);
          });
        return true;
      }
      if (action === 'alias-ai-gen') {
        const scheme = getActiveScheme();
        const existingJob = state.aliasAiJob;
        if (existingJob?.loading) {
          if (existingJob.schemeId !== scheme.id) {
            notify('warning', '另一方案的短别名 AI 任务正在运行，请稍候或切回原方案停止');
            return true;
          }
          if (Date.now() - (existingJob.startedAt || 0) < 350) return true;
          existingJob.cancelled = true;
          existingJob.loading = false;
          if (existingJob.timerId) { clearInterval(existingJob.timerId); existingJob.timerId = null; }
          try { existingJob.abortController?.abort(); } catch (err) {}
          if (existingJob.generationId) stopAiGenerationRequest(existingJob.generationId);
          state.aliasAiJob = null;
          sp.aiLoading = false;
          uiCtx.renderSelectPopup();
          notify('info', '已取消 AI 短别名生成');
          return true;
        }
        const items = collectSchemeUniqueItems(scheme);
        if (items.length === 0) return true;
        syncDraftsFromDom();
        const apiCfg = state.store?.settings?.aiEditConfig || {};
        const job = {
          schemeId: scheme.id,
          loading: true,
          cancelled: false,
          startedAt: Date.now(),
          abortController: typeof AbortController !== 'undefined' ? new AbortController() : null,
          generationId: `td_alias_${Date.now().toString(36)}`,
          timerId: null,
          drafts: Object.assign({}, sp.drafts || {}),
        };
        state.aliasAiJob = job;
        sp.aiLoading = true;
        sp.startedAt = job.startedAt;
        job.timerId = setInterval(() => {
          if (!job.loading) { clearInterval(job.timerId); job.timerId = null; return; }
          if (state.selectPopup?.type === 'entryAliasManager' && getActiveScheme().id === job.schemeId) {
            const btn = uiCtx.getSelectLayer()?.querySelector("[data-action='alias-ai-gen']");
            if (btn) {
              const sec = Math.max(0, Math.floor((Date.now() - (job.startedAt || Date.now())) / 1000));
              btn.textContent = `停止生成 (${sec}s)`;
            }
          }
        }, 1000);
        uiCtx.renderSelectPopup();

        runAiGenerateAliases({
          items,
          apiCfg,
          generationId: job.generationId,
          signal: job.abortController?.signal,
        })
          .then((aliasMap) => {
            if (job.timerId) { clearInterval(job.timerId); job.timerId = null; }
            if (job.cancelled) return;
            job.loading = false;
            job.abortController = null;
            job.generationId = '';
            Object.assign(job.drafts, aliasMap);
            const curSp = state.selectPopup;
            if (curSp?.type === 'entryAliasManager' && getActiveScheme().id === job.schemeId) {
              curSp.aiLoading = false;
              curSp.drafts = Object.assign({}, curSp.drafts || {}, aliasMap);
              uiCtx.renderSelectPopup();
              notify('success', `已生成 ${Object.keys(aliasMap).length} 个短别名预览，请核对后点击「保存别名」`);
            } else {
              notify('success', `后台已生成 ${Object.keys(aliasMap).length} 个短别名预览，重新打开「短别名管理」即可核对保存`);
            }
          })
          .catch((err) => {
            if (job.timerId) { clearInterval(job.timerId); job.timerId = null; }
            job.loading = false;
            job.abortController = null;
            job.generationId = '';
            if (state.aliasAiJob === job) state.aliasAiJob = null;
            const curSp = state.selectPopup;
            if (curSp?.type === 'entryAliasManager' && getActiveScheme().id === job.schemeId) {
              curSp.aiLoading = false;
              uiCtx.renderSelectPopup();
            }
            if (job.cancelled || err?.isAiAborted) return;
            logError('AI 生成短别名失败', err);
            notify('error', err?.message || String(err));
          });
        return true;
      }
      if (action === 'alias-clear-all') {
        const keys = collectSchemeUniqueItems(getActiveScheme()).map((x) => x.key);
        confirmBySetting('clearAndTrash', {
          title: '清空本方案短别名确认',
          message: '确定要清空当前方案下所有条目的短别名吗？原条目名称不受影响。',
          confirmText: '确认清空',
          confirmClass: 'danger',
          onConfirm: () => {
            clearEntryAliasesByKeys(keys);
            sp.drafts = {};
            if (state.aliasAiJob && !state.aliasAiJob.loading && state.aliasAiJob.schemeId === getActiveScheme().id) {
              state.aliasAiJob.drafts = {};
            }
            if (state.liteOpen) uiCtx.renderLitePanel();
            uiCtx.renderMainBodyOnly();
            uiCtx.renderSelectPopup();
            notify('info', '已清空本方案短别名');
          },
        });
        return true;
      }
      if (action === 'alias-save-all') {
        syncDraftsFromDom();
        setEntryAliasesBatch(sp.drafts || {});
        if (state.aliasAiJob && !state.aliasAiJob.loading && state.aliasAiJob.schemeId === getActiveScheme().id) {
          state.aliasAiJob = null;
        }
        state.selectPopup = null;
        uiCtx.renderSelectPopup();
        uiCtx.renderMainBodyOnly();
        if (state.liteOpen) uiCtx.renderLitePanel();
        notify('success', '已保存短别名设置');
        return true;
      }
    }
    if (action === 'toggle-item-drawer') {
      e.stopPropagation();
      const drawerId = `${groupId}::${itemKey}`;
      state.activeItemDrawerId = state.activeItemDrawerId === drawerId ? null : drawerId;
      uiCtx.updateGroupItemsDom(groupId);
      return true;
    }

    if (action === 'open-bindings') { state.modal = { type: 'bindings', selectedIds: new Set(getBoundSchemeIds(state.presetName)) }; uiCtx.renderModal(); return true; }
    if (action === 'unbind-scheme-source') {
      e.stopPropagation();
      const sid = actionEl.getAttribute('data-scheme-id');
      const src = actionEl.getAttribute('data-source');
      if (!sid || !src) return true;
      if (state.modal?.type === 'schemeForm') {
        const inp = modalLayerEl?.querySelector('#td-scheme-name-input');
        if (inp) state.modal.name = inp.value;
      }
      const scheme = ensureSchemesPool().find((s) => s.id === sid);
      confirmBySetting('unbindAndRemove', {
        title: '解除方案来源确认',
        message: `确定要解除方案「${scheme ? scheme.name : sid}」的来源预设「${src}」吗？`,
        confirmText: '确认解除',
        confirmClass: 'warn',
        onConfirm: () => {
          if (removeSchemeSource(sid, src)) {
            const curPresetKey = state.presetName || '__default__';
            if (state.modal?.type === 'bindings' && src === curPresetKey) {
              state.modal.selectedIds.delete(sid);
            }
            uiCtx.renderMain();
            if (state.modal?.type === 'bindings' || state.modal?.type === 'schemeForm') {
              uiCtx.renderModal();
            }
            notify('info', `已解除方案「${scheme ? scheme.name : sid}」的源「${src}」`);
          }
        },
      });
      return true;
    }
    if (action === 'toggle-bind-scheme' && state.modal?.type === 'bindings') {
      const sid = actionEl.getAttribute('data-scheme-id'); if (!sid) return true;
      const set = state.modal.selectedIds, willCheck = !set.has(sid);
      if (willCheck) set.add(sid); else set.delete(sid);
      actionEl.checked = willCheck;
      actionEl.closest('.td-bind-card, .td-picker-row')?.classList.toggle('checked', willCheck);
      return true;
    }
    if (action === 'clear-bindings' && state.modal?.type === 'bindings') {
      confirmBySetting('unbindAndRemove', {
        title: '清空绑定确认',
        message: '确定要取消勾选当前预设的全部方案绑定吗？',
        confirmText: '全部取消',
        confirmClass: 'warn',
        onConfirm: () => {
          state.modal.selectedIds.clear();
          modalLayerEl?.querySelectorAll("[data-action='toggle-bind-scheme']").forEach((cb) => {
            cb.checked = false;
            cb.closest('.td-bind-card, .td-picker-row')?.classList.remove('checked');
          });
        },
      });
      return true;
    }
    if (action === 'save-bindings' && state.modal?.type === 'bindings') {
      const pKey = state.presetName || '__default__';
      const arr = setPresetBindingsForPreset(pKey, Array.from(state.modal.selectedIds));
      state.modal = null; uiCtx.renderModal(); uiCtx.renderMain();
      notify('success', arr.length > 0 ? `已将「${pKey}」指定为 ${arr.length} 个方案的源` : `已解除「${pKey}」对应的方案源绑定`);
      return true;
    }
    if (action === 'new-scheme') { state.modal = { type: 'schemeForm', mode: 'create', schemeId: null, name: '' }; uiCtx.renderModal(); return true; }
    if (action === 'rename-scheme') { const s = getActiveScheme(); state.modal = { type: 'schemeForm', mode: 'rename', schemeId: s.id, name: s.name }; uiCtx.renderModal(); return true; }
    if (action === 'duplicate-scheme') { const s = getActiveScheme(); state.modal = { type: 'schemeForm', mode: 'duplicate', duplicateFromId: s.id, name: `${s.name} (副本)` }; uiCtx.renderModal(); return true; }
    if (action === 'delete-scheme') {
      const s = getActiveScheme();
      confirmBySetting('deleteData', {
        title: '删除方案确认',
        message: `你可以选择仅「清空方案」（保留方案「${s.name}」及预设来源绑定，清空其内部分组和场景），或「确认删除」永久移除该方案。`,
        confirmText: '确认删除',
        extraButton: {
          text: '清空方案',
          className: 'warn',
          onClick: () => { clearActiveScheme(); uiCtx.renderMain(); if (state.liteOpen) uiCtx.renderLitePanel(); },
        },
        onConfirm: () => { deleteActiveScheme(); uiCtx.renderMain(); if (state.liteOpen) uiCtx.renderLitePanel(); },
      });
      return true;
    }
    if (action === 'submit-scheme-form' && state.modal?.type === 'schemeForm') {
      const inp = modalLayerEl?.querySelector('#td-scheme-name-input');
      const name = (inp ? inp.value : state.modal.name || '').trim();
      if (!name) { notify('warning', '请输入方案名称'); if (inp) inp.focus(); return true; }
      const mode = state.modal.mode;
      if (mode === 'rename') createOrUpdateScheme({ id: state.modal.schemeId, name });
      else if (mode === 'duplicate') createOrUpdateScheme({ duplicateFromId: state.modal.duplicateFromId, name });
      else createOrUpdateScheme({ name });
      state.modal = null; uiCtx.renderModal(); uiCtx.renderMain();
      if (mode !== 'rename' && getVisibleSchemes(state.presetName).isBound) {
        notify('info', `已创建无源方案「${name}」，请点击 🔗 绑定按钮将其绑定到当前预设`);
      }
      return true;
    }

    if (action === 'new-group') {
      state.modal = {
        type: 'groupForm', groupId: null, parentId: null, name: '', mode: 'multi', kind: 'normal', layout: 'list',
        color: '', note: '', memoryToggle: false, exclusiveChildren: false, cascadeChildren: false,
        required: false, defaultKey: '', rule: { source: '', book: '', scope: '', strategy: '', keyword: '', regex: '', matchMode: 'any', matchField: 'name', excludeKeys: [] },
      };
      uiCtx.renderModal();
      return true;
    }
    if (action === 'new-subgroup') {
      e.stopPropagation();
      const found = findGroupNode(getActiveScheme().groups, groupId); if (!found) return true;
      state.modal = {
        type: 'groupForm', groupId: null, parentId: found.group.id, parentName: found.group.name, name: '', mode: 'multi', kind: 'normal', layout: 'list',
        color: '', note: '', memoryToggle: false, exclusiveChildren: false, cascadeChildren: false,
        required: false, defaultKey: '', rule: { source: '', book: '', scope: '', strategy: '', keyword: '', regex: '', matchMode: 'any', matchField: 'name', excludeKeys: [] },
      };
      uiCtx.renderModal();
      return true;
    }
    if (action === 'edit-group') {
      e.stopPropagation();
      const found = findGroupNode(getActiveScheme().groups, groupId); if (!found) return true;
      const mt = found.group.meta || {};
      state.modal = {
        type: 'groupForm', groupId: found.group.id, parentId: null, name: found.group.name, mode: found.group.mode,
        kind: mt.kind === 'divider' ? 'divider' : 'normal', layout: mt.layout || 'list', color: mt.color || '', note: mt.note || '',
        memoryToggle: !!mt.memoryToggle, exclusiveChildren: !!mt.exclusiveChildren, cascadeChildren: !!mt.cascadeChildren,
        required: !!mt.required, defaultKey: mt.defaultKey || '',
        rule: mt.rule
          ? Object.assign({ source: '', book: '', scope: '', strategy: '', keyword: '', regex: '', matchMode: 'any', matchField: 'name', excludeKeys: [] }, mt.rule, { excludeKeys: Array.isArray(mt.rule.excludeKeys) ? mt.rule.excludeKeys.slice() : [] })
          : { source: '', book: '', scope: '', strategy: '', keyword: '', regex: '', matchMode: 'any', matchField: 'name', excludeKeys: [] },
      };
      uiCtx.renderModal();
      return true;
    }
    if (action === 'toggle-combo') {
      e.stopPropagation();
      const task = toggleComboInGroup(groupId, actionEl.getAttribute('data-combo-id'));
      uiCtx.syncEntryStatesUI();
      task.then(() => { uiCtx.syncEntryStatesUI(); if (state.panelOpen) uiCtx.renderMain(); });
      return true;
    }
    if (action === 'toggle-lock-entry') {
      e.stopPropagation();
      const locked = toggleGroupLockedKey(groupId, itemKey);
      uiCtx.updateGroupItemsDom(groupId);
      notify('info', locked ? '已锁定该条目（总开关/互斥/场景将跳过）' : '已解除条目锁定');
      return true;
    }
    if (action === 'delete-group') {
      e.stopPropagation();
      const found = findGroupNode(getActiveScheme().groups, groupId); if (!found) return true;
      confirmBySetting('deleteData', {
        title: `管理分组 · ${found.group.name}`, message: '你可以选择仅「清空分组」（保留该分组结构，清空其内部条目和子分组），或「确认删除」该分组。', confirmText: '确认删除',
        extraButton: { text: '清空分组', className: 'warn', onClick: () => { clearGroupContents(groupId); uiCtx.renderMain(); } },
        onConfirm: () => { if (state.activeGroupMenuId === groupId) state.activeGroupMenuId = null; deleteGroup(groupId); uiCtx.renderMain(); },
      });
      return true;
    }
    if (action === 'toggle-collapse') {
      if (e.target.closest('[data-stop-collapse]') || e.target.closest('.td-drag-grip')) return true;
      const found = findGroupNode(getActiveScheme().groups, groupId); if (!found) return true;
      found.group.collapsed = !found.group.collapsed; saveStore(state.store);
      const groupEl = panelMainEl?.querySelector(`.td-group[data-group-id='${groupId}']`);
      if (groupEl) {
        groupEl.classList.toggle('collapsed', found.group.collapsed);
        uiCtx.repositionUI();
      } else uiCtx.renderMainBodyOnly();
      const cBtn = panelMainEl?.querySelector("[data-role='gt-collapse-toggle-btn']");
      if (cBtn) {
        const hasExp = (function walk(list) {
          return (list || []).some((g) => (g.meta?.kind !== 'divider' && !g.collapsed) || walk(g.children));
        })(getActiveScheme().groups);
        cBtn.setAttribute('data-collapse', hasExp ? '1' : '0');
        cBtn.title = hasExp ? '全部折叠' : '全部展开';
        cBtn.innerHTML = hasExp ? ICONS.minimize : ICONS.maximize;
      }
      return true;
    }
    if (action === 'toggle-multi-group') { e.stopPropagation(); const task = toggleMultiGroupAll(groupId); uiCtx.syncEntryStatesUI(); task.then(() => uiCtx.syncEntryStatesUI()); return true; }
    if (action === 'open-picker') {
      e.stopPropagation();
      const found = findGroupNode(getActiveScheme().groups, groupId); if (!found) return true;
      const g = found.group;
      withBtnLoading(actionEl, () => {
        const selectedMap = new Map();
        (g.items || []).forEach((it) => { const cloned = cloneItemRef(it); if (cloned) selectedMap.set(cloned.key, cloned); });
        state.modal = { type: 'picker', groupId: g.id, source: 'preset', selectedMap, query: '', filter: 'all', selectMode: 'single', rangeAnchorKey: null, rangeAction: true, controlsOpen: false };
        uiCtx.renderModal();
        return refreshAllCatalogs().then(() => { if (state.modal?.type === 'picker') updatePickerList(); });
      }, '加载中...');
      return true;
    }
    if (action === 'toggle-entry') { e.stopPropagation(); const task = toggleEntryInGroup(groupId, itemKey); uiCtx.syncEntryStatesUI(); task.then(() => uiCtx.syncEntryStatesUI()); return true; }
    if (action === 'remove-entry') {
      const entry = state.catalog.byKey.get(itemKey);
      confirmBySetting('unbindAndRemove', { title: '移除条目确认', message: `确定要将「${entry ? entry.name : itemKey}」从此分组中移除吗？`, confirmText: '确认移除', onConfirm: () => { removeEntryFromGroup(groupId, itemKey); uiCtx.renderMainBodyOnly(); } });
      return true;
    }
    if (action === 'preview-entry') {
      e.stopPropagation();
      let resolvedKey = itemKey;
      if (!state.catalog.byKey.has(resolvedKey) && groupId) {
        const found = findGroupNode(getActiveScheme().groups, groupId);
        const refInGroup = (found?.group?.items || []).find((it) => (it.key || makeItemKey(it)) === itemKey);
        const st = resolveGroupItemStatus(refInGroup || { key: itemKey }, getActiveScheme());
        if (st.entry) resolvedKey = st.entry.key;
      }
      state.snapshotDetailId = null; state.snapshotDetailCtx = null; state.previewCtx = null; state.previewKey = resolvedKey;
      uiCtx.renderPreviewModal();
      return true;
    }
    if (action === 'copy-preview') {
      const contentEl = previewLayerEl?.querySelector('#td-edit-content') || previewLayerEl?.querySelector('#td-edit-replace-string');
      copyToClipboard(contentEl ? contentEl.value : '').then(() => notify('success', '内容已复制到剪贴板')).catch((err) => { logError('复制预览内容失败', err); notify('error', '复制失败'); });
      return true;
    }
    if (action === 'save-preview-edit') {
      const item = state.catalog.byKey.get(state.previewKey); if (!item) return true;
      const targetKey = state.previewKey, snap = readPreviewSnapshot();
      const fields = { name: snap.name || item.name };
      const changeDetails = [];
      if (fields.name !== (item.name || '')) {
        changeDetails.push(`名称:「${item.name || ''}」→「${fields.name}」`);
      }
      if (previewLayerEl?.querySelector('#td-edit-content')) {
        fields.content = snap.content;
        fields.allowContent = typeof item.raw.content === 'string' || snap.content.length > 0;
        const oldC = typeof item.raw.content === 'string' ? item.raw.content : '';
        if (oldC !== snap.content) {
          const diffs = computeLineDiff(oldC, snap.content);
          const addCnt = diffs.filter((d) => d.type === 'add').length;
          const delCnt = diffs.filter((d) => d.type === 'del').length;
          changeDetails.push(`正文修改 (${oldC.length}→${snap.content.length}字, +${addCnt}/-${delCnt}行)`);
        }
      }
      if (previewLayerEl?.querySelector('#td-edit-find-regex')) {
        fields.find_regex = snap.find_regex;
        if ((item.raw.find_regex || '') !== snap.find_regex) {
          changeDetails.push(`查找正则:「${item.raw.find_regex || ''}」→「${snap.find_regex}」`);
        }
      }
      if (previewLayerEl?.querySelector('#td-edit-replace-string')) {
        fields.replace_string = snap.replace_string;
        const oldR = item.raw.replace_string || '';
        if (oldR !== snap.replace_string) {
          changeDetails.push(`替换文本修改 (${oldR.length}→${snap.replace_string.length}字)`);
        }
      }
      confirmBySetting('saveAndApply', {
        title: '保存更改确认',
        message: changeDetails.length > 0
          ? `确定要将对「${fields.name || item.name}」的以下修改保存并持久化吗？`
          : `未检测到「${fields.name || item.name}」有内容变动，确定仍要保存吗？`,
        details: changeDetails,
        confirmText: '确认保存',
        confirmClass: 'primary',
        onConfirm: () => withBtnLoading(actionEl, () => saveEditedEntry(targetKey, fields).then((ok) => { if (ok) { clearEntryEditDraft(makeEntryDraftKey('preview', targetKey)); uiCtx.renderMain(); uiCtx.renderPreviewModal(); if (state.modal?.type === 'picker') updatePickerList(); } }), '保存中...'),
      });
      return true;
    }

    if (action === 'set-modal-kind' && state.modal?.type === 'groupForm') {
      state.modal.kind = actionEl.getAttribute('data-kind') === 'divider' ? 'divider' : 'normal';
      uiCtx.renderModal();
      return true;
    }
    if (action === 'set-modal-layout' && state.modal?.type === 'groupForm') {
      state.modal.layout = actionEl.getAttribute('data-layout') || 'list';
      modalLayerEl?.querySelectorAll("[data-action='set-modal-layout']").forEach((b) => b.classList.toggle('active', b.getAttribute('data-layout') === state.modal.layout));
      return true;
    }
    if (action === 'set-modal-color' && state.modal?.type === 'groupForm') {
      state.modal.color = actionEl.getAttribute('data-color') || '';
      modalLayerEl?.querySelectorAll("[data-action='set-modal-color']").forEach((b) => b.classList.toggle('active', (b.getAttribute('data-color') || '') === state.modal.color));
      return true;
    }
    if (action === 'set-modal-mode' && state.modal?.type === 'groupForm') {
      state.modal.mode = actionEl.getAttribute('data-mode') === 'single' ? 'single' : 'multi';
      uiCtx.renderModal();
      return true;
    }
    if (action === 'toggle-modal-group-opt' && state.modal?.type === 'groupForm') {
      const opt = actionEl.getAttribute('data-opt');
      if (['memoryToggle', 'exclusiveChildren', 'cascadeChildren', 'required'].includes(opt)) {
        state.modal[opt] = !state.modal[opt];
        actionEl.classList.toggle('on', !!state.modal[opt]);
      }
      return true;
    }
    if (action === 'toggle-rule-exclude' && state.modal?.type === 'groupForm') {
      const k = actionEl.getAttribute('data-item-key');
      const r = state.modal.rule;
      if (!k || !r) return true;
      const ex = new Set(Array.isArray(r.excludeKeys) ? r.excludeKeys : []);
      if (actionEl.checked) ex.delete(k);
      else ex.add(k);
      r.excludeKeys = Array.from(ex);
      actionEl.closest('.td-rule-preview-row')?.classList.toggle('is-excluded', !actionEl.checked);
      const res = analyzeDynamicRule(r);
      const cntEl = modalLayerEl?.querySelector("[data-role='rule-preview-cnt']");
      if (cntEl) cntEl.textContent = res.error ? '规则有误' : `匹配 ${res.matchedCount} 项${res.excludedCount > 0 ? ` (-${res.excludedCount})` : ''}`;
      const boxEl = modalLayerEl?.querySelector("[data-role='rule-preview-box']");
      if (boxEl) boxEl.innerHTML = buildRulePreviewInnerHtml(r, !!state.modal.groupId);
      return true;
    }
    if (action === 'rule-clear-excludes' && state.modal?.type === 'groupForm' && state.modal.rule) {
      state.modal.rule.excludeKeys = [];
      const res = analyzeDynamicRule(state.modal.rule);
      const cntEl = modalLayerEl?.querySelector("[data-role='rule-preview-cnt']");
      if (cntEl) cntEl.textContent = res.error ? '规则有误' : `匹配 ${res.matchedCount} 项`;
      const boxEl = modalLayerEl?.querySelector("[data-role='rule-preview-box']");
      if (boxEl) boxEl.innerHTML = buildRulePreviewInnerHtml(state.modal.rule, !!state.modal.groupId);
      return true;
    }
    if (action === 'rule-convert-manual' && state.modal?.type === 'groupForm' && state.modal.groupId && state.modal.rule) {
      const r = state.modal.rule;
      const matched = resolveDynamicRuleItems(r);
      if (matched.length === 0) { notify('warning', '当前规则没有可固化的条目'); return true; }
      confirmBySetting('saveAndApply', {
        title: '转为手动条目确认',
        message: `将当前规则命中的 ${matched.length} 个条目合并写入该分组，并关闭动态规则收录吗？`,
        confirmText: '确认固化',
        confirmClass: 'primary',
        onConfirm: () => {
          const found = findGroupNode(getActiveScheme().groups, state.modal.groupId);
          if (!found) return;
          found.group.items = found.group.items || [];
          const seen = new Set(found.group.items.map((it) => it.key || makeItemKey(it)));
          matched.forEach((it) => {
            if (!seen.has(it.key)) {
              const cloned = cloneItemRef(it.ref);
              if (cloned) { found.group.items.push(cloned); seen.add(cloned.key); }
            }
          });
          if (found.group.meta) delete found.group.meta.rule;
          saveStore(state.store);
          state.modal.rule = { source: '', book: '', scope: '', strategy: '', keyword: '', regex: '', matchMode: 'any', matchField: 'name', excludeKeys: [] };
          uiCtx.renderModal();
          uiCtx.renderMain();
          notify('success', `已固化 ${matched.length} 个条目为手动列表`);
        },
      });
      return true;
    }
    if (action === 'submit-group-form' && state.modal?.type === 'groupForm') {
      const inp = modalLayerEl?.querySelector('#td-group-name-input');
      const noteInp = modalLayerEl?.querySelector('#td-group-note-input');
      const defSel = modalLayerEl?.querySelector('#td-group-default-select');
      const name = (inp ? inp.value : state.modal.name || '').trim();
      if (!name) { notify('warning', '请输入分组名称'); if (inp) inp.focus(); return true; }
      const r = state.modal.rule || {};
      createOrUpdateGroup({
        id: state.modal.groupId, parentId: state.modal.parentId, name, mode: state.modal.mode,
        kind: state.modal.kind || 'normal', layout: state.modal.layout || 'list', color: state.modal.color || '',
        note: noteInp ? noteInp.value : (state.modal.note || ''),
        memoryToggle: !!state.modal.memoryToggle, exclusiveChildren: !!state.modal.exclusiveChildren,
        cascadeChildren: !!state.modal.cascadeChildren, required: !!state.modal.required,
        defaultKey: defSel ? defSel.value : (state.modal.defaultKey || ''),
        rule: r.source ? r : null,
      });
      state.modal = null; uiCtx.renderModal(); uiCtx.renderMain();
      return true;
    }

    if (action === 'toggle-picker-controls' && state.modal?.type === 'picker') { state.modal.controlsOpen = !state.modal.controlsOpen; updatePickerList(); return true; }
    if (action === 'toggle-picker-select-mode' && state.modal?.type === 'picker') { state.modal.selectMode = state.modal.selectMode === 'range' ? 'single' : 'range'; state.modal.rangeAnchorKey = null; updatePickerList(); return true; }
    if (action === 'set-picker-source' && state.modal?.type === 'picker') {
      const nextSrc = actionEl.getAttribute('data-source') || 'preset'; state.modal.source = nextSrc; state.modal.rangeAnchorKey = null;
      if (nextSrc === 'worldbook' && state.catalog.worldbook.groups.length === 0) { updatePickerList(); withBtnLoading(actionEl, () => refreshWorldbookCatalog(false).then(() => { if (state.modal?.type === 'picker') updatePickerList(); })); }
      else updatePickerList();
      return true;
    }
    if (action === 'load-all-worldbooks' && state.modal?.type === 'picker') { withBtnLoading(actionEl, () => refreshWorldbookCatalog(true).then(() => { if (state.modal?.type === 'picker') updatePickerList(); }), '加载中...'); return true; }
    if (action === 'toggle-pick' && state.modal?.type === 'picker') {
      const m = state.modal, item = state.catalog.byKey.get(itemKey); if (!item) return true;
      const map = m.selectedMap;
      if (m.selectMode === 'range') {
        const visibleKeys = Array.from(modalLayerEl.querySelectorAll('.td-picker-row[data-item-key]')).map((r) => r.getAttribute('data-item-key'));
        if (!m.rangeAnchorKey || !visibleKeys.includes(m.rangeAnchorKey)) {
          const willCheck = !(map.has(itemKey) || (!!item.legacyKey && map.has(item.legacyKey)));
          if (item.legacyKey) map.delete(item.legacyKey);
          if (willCheck) map.set(itemKey, cloneItemRef(item.ref)); else map.delete(itemKey);
          m.rangeAnchorKey = itemKey; m.rangeAction = willCheck; updatePickerList(); return true;
        }
        if (m.rangeAnchorKey === itemKey) { m.rangeAnchorKey = null; updatePickerList(); return true; }
        const idx1 = visibleKeys.indexOf(m.rangeAnchorKey), idx2 = visibleKeys.indexOf(itemKey);
        for (let i = Math.min(idx1, idx2); i <= Math.max(idx1, idx2); i++) {
          const rk = visibleKeys[i], rItem = state.catalog.byKey.get(rk);
          if (rItem?.legacyKey) map.delete(rItem.legacyKey);
          if (m.rangeAction) { if (rItem) map.set(rk, cloneItemRef(rItem.ref)); } else map.delete(rk);
        }
        m.rangeAnchorKey = null; updatePickerList(); return true;
      }
      const willCheck = !(map.has(itemKey) || (!!item.legacyKey && map.has(item.legacyKey)));
      if (item.legacyKey) map.delete(item.legacyKey);
      if (willCheck) map.set(itemKey, cloneItemRef(item.ref)); else map.delete(itemKey);
      actionEl.checked = willCheck;
      actionEl.closest('.td-picker-row')?.classList.toggle('checked', willCheck);
      const countEl = modalLayerEl.querySelector("[data-role='picker-count']"); if (countEl) countEl.textContent = `已选 ${map.size} 项`;
      const selectedChipEl = modalLayerEl.querySelector("[data-action='set-picker-filter'][data-filter='selected']");
      if (selectedChipEl) selectedChipEl.textContent = `已勾选 (${map.size})`;
      if (m.filter === 'selected') updatePickerList();
      return true;
    }
    if (action === 'set-picker-filter' && state.modal?.type === 'picker') { state.modal.filter = actionEl.getAttribute('data-filter'); state.modal.rangeAnchorKey = null; updatePickerList(); return true; }
    if (action === 'picker-select-scope' && state.modal?.type === 'picker') {
      const sec = getPickerSections().find((s) => s.scopeKey === actionEl.getAttribute('data-scope-key'));
      if (sec) {
        sec.items.forEach((it) => {
          if (it.legacyKey) state.modal.selectedMap.delete(it.legacyKey);
          state.modal.selectedMap.set(it.key, cloneItemRef(it.ref));
        });
        state.modal.rangeAnchorKey = null; updatePickerList();
      }
      return true;
    }
    if (action === 'picker-select-visible' && state.modal?.type === 'picker') {
      modalLayerEl.querySelectorAll('.td-picker-row[data-item-key]').forEach((r) => {
        const k = r.getAttribute('data-item-key'), it = state.catalog.byKey.get(k);
        if (it) {
          if (it.legacyKey) state.modal.selectedMap.delete(it.legacyKey);
          state.modal.selectedMap.set(k, cloneItemRef(it.ref));
        }
      });
      state.modal.rangeAnchorKey = null; updatePickerList(); return true;
    }
    if (action === 'picker-unselect-visible' && state.modal?.type === 'picker') {
      modalLayerEl.querySelectorAll('.td-picker-row[data-item-key]').forEach((r) => {
        const k = r.getAttribute('data-item-key'), it = state.catalog.byKey.get(k);
        state.modal.selectedMap.delete(k);
        if (it?.legacyKey) state.modal.selectedMap.delete(it.legacyKey);
      });
      state.modal.rangeAnchorKey = null; updatePickerList(); return true;
    }
    if (action === 'save-picker' && state.modal?.type === 'picker') {
      setGroupItems(state.modal.groupId, state.modal.selectedMap);
      state.modal = null; uiCtx.renderModal(); uiCtx.renderMain();
      notify('success', '分组条目已更新');
      return true;
    }

    return false;
  },

  handleInput(e) {
    const target = e.target;
    if (!target) return false;
    const id = target.id, role = target.getAttribute('data-role') || '';
    if (role === 'group-search-input') {
      const gid = target.getAttribute('data-group-id'); if (!gid) return true;
      const val = target.value; state.groupSearch[gid] = val;
      const wrap = target.parentElement;
      if (wrap) {
        let clr = wrap.querySelector('.td-search-clear');
        if (val && !clr) {
          clr = document.createElement('button'); clr.type = 'button'; clr.className = 'td-search-clear';
          clr.setAttribute('data-action', 'clear-group-search'); clr.setAttribute('data-group-id', gid);
          clr.title = '清空'; clr.innerHTML = ICONS.close; wrap.appendChild(clr);
        } else if (!val && clr) clr.remove();
      }
      uiCtx.updateGroupItemsDom(gid);
      return true;
    }
    if (id === 'td-group-name-input' && state.modal?.type === 'groupForm') { state.modal.name = target.value; return true; }
    if (id === 'td-group-note-input' && state.modal?.type === 'groupForm') { state.modal.note = target.value; return true; }
    if (state.modal?.type === 'groupForm' && (id === 'td-group-rule-keyword' || id === 'td-group-rule-regex')) {
      state.modal.rule = state.modal.rule || { source: '', book: '', scope: '', strategy: '', keyword: '', regex: '', matchMode: 'any', matchField: 'name', excludeKeys: [] };
      if (id === 'td-group-rule-keyword') state.modal.rule.keyword = target.value;
      else state.modal.rule.regex = target.value;
      clearTimeout(target._tdRuleTimer);
      target._tdRuleTimer = setTimeout(() => {
        if (state.modal?.type !== 'groupForm' || !state.modal.rule?.source) return;
        const res = analyzeDynamicRule(state.modal.rule);
        const layer = uiCtx.getModalLayer();
        const cntEl = layer?.querySelector("[data-role='rule-preview-cnt']");
        if (cntEl) cntEl.textContent = res.error ? '规则有误' : `匹配 ${res.matchedCount} 项${res.excludedCount > 0 ? ` (-${res.excludedCount})` : ''}`;
        const boxEl = layer?.querySelector("[data-role='rule-preview-box']");
        if (boxEl) boxEl.innerHTML = buildRulePreviewInnerHtml(state.modal.rule, !!state.modal.groupId);
      }, 120);
      return true;
    }
    if (id === 'td-scheme-name-input' && state.modal?.type === 'schemeForm') { state.modal.name = target.value; return true; }
    if (target.getAttribute('data-role') === 'alias-input' && state.selectPopup?.type === 'entryAliasManager') {
      const k = target.getAttribute('data-item-key');
      if (k) {
        state.selectPopup.drafts = state.selectPopup.drafts || {};
        state.selectPopup.drafts[k] = target.value;
      }
      return true;
    }
    if (id === 'td-picker-search' && state.modal?.type === 'picker') { state.modal.query = target.value; state.modal.rangeAnchorKey = null; updatePickerList(); return true; }
    return false;
  },

  handleChange(e) {
    const target = e.target;
    if (!target) return false;
    const id = target.id;
    if (state.selectPopup?.type === 'entryAliasManager' && (id === 'td-alias-api-select' || id === 'td-alias-model-select')) {
      const cfg = state.store.settings.aiEditConfig || (state.store.settings.aiEditConfig = { proxyPreset: '', jailbreakPreset: '', model: '' });
      if (id === 'td-alias-api-select') {
        const v = String(target.value || '');
        const nextVal = v.startsWith(CUSTOM_API_PREFIX) ? v : '';
        if (nextVal !== cfg.proxyPreset) {
          cfg.proxyPreset = nextVal;
          cfg.model = '';
          state.aiFetchedModels = [];
        }
      } else {
        cfg.model = String(target.value || '');
      }
      saveStore(state.store);
      uiCtx.renderSelectPopup();
      return true;
    }
    if (id === 'td-preset-select') {
      const nextPreset = target.value; if (!nextPreset || nextPreset === state.presetName) return true;
      const prevName = state.presetName;
      if (hasUnsavedPresetChanges(prevName)) {
        let diffDetails = [];
        try {
          const prevDetail = getPresetDetail(prevName);
          const inUseDetail = getPresetDetail('in_use');
          diffDetails = describePresetChanges(
            prevDetail,
            inUseDetail,
            getPresetRegexes(prevName, prevDetail),
            getPresetRegexes('in_use', inUseDetail),
          ).lines;
        } catch (err) {}
        openConfirm({
          title: '检测到未保存的预设修改',
          message: `当前预设「${prevName}」与原预设文件存在以下变动，切换至「${nextPreset}」前是否保存？`,
          details: diffDetails,
          confirmText: '保存并切换', confirmClass: 'primary',
          extraButton: { text: '仅切换', className: 'warn', onClick: () => uiCtx.performSwitchPreset(nextPreset) },
          onCancel: () => { target.value = prevName; },
          onConfirm: () => { saveInUseToPreset(prevName).then(() => uiCtx.performSwitchPreset(nextPreset)).catch((err) => { logError('保存预设修改失败', err); notify('error', `保存失败: ${err.message || err}`); }); },
        });
        return true;
      }
      uiCtx.performSwitchPreset(nextPreset);
      return true;
    }
    if (state.modal?.type === 'groupForm' && ['td-group-rule-source', 'td-group-rule-book', 'td-group-rule-scope', 'td-group-rule-strategy', 'td-group-rule-match-mode', 'td-group-rule-match-field', 'td-group-default-select'].includes(id)) {
      state.modal.rule = state.modal.rule || { source: '', book: '', scope: '', strategy: '', keyword: '', regex: '', matchMode: 'any', matchField: 'name', excludeKeys: [] };
      if (id === 'td-group-rule-source') { state.modal.rule.source = target.value; state.modal.rule.excludeKeys = []; uiCtx.renderModal(); return true; }
      if (id === 'td-group-rule-book') state.modal.rule.book = target.value;
      else if (id === 'td-group-rule-scope') state.modal.rule.scope = target.value;
      else if (id === 'td-group-rule-strategy') state.modal.rule.strategy = target.value;
      else if (id === 'td-group-rule-match-mode') state.modal.rule.matchMode = target.value === 'all' ? 'all' : 'any';
      else if (id === 'td-group-rule-match-field') state.modal.rule.matchField = target.value;
      else if (id === 'td-group-default-select') { state.modal.defaultKey = target.value; return true; }
      const res = analyzeDynamicRule(state.modal.rule);
      const layer = uiCtx.getModalLayer();
      const cntEl = layer?.querySelector("[data-role='rule-preview-cnt']");
      if (cntEl && state.modal.rule.source) cntEl.textContent = res.error ? '规则有误' : `匹配 ${res.matchedCount} 项${res.excludedCount > 0 ? ` (-${res.excludedCount})` : ''}`;
      const boxEl = layer?.querySelector("[data-role='rule-preview-box']");
      if (boxEl) boxEl.innerHTML = buildRulePreviewInnerHtml(state.modal.rule, !!state.modal.groupId);
      return true;
    }
    if (id === 'td-scheme-select') { setActiveSchemeId(target.value); uiCtx.renderMain(); if (state.liteOpen) uiCtx.renderLitePanel(); return true; }
    return false;
  },
};
