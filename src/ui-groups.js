import {
  TYPE_LABELS, escapeHtml, makeItemKey, cloneItemRef,
  notify, copyToClipboard, computeLineDiff, logError,
} from './utils.js';
import {
  state, saveStore, ensureSchemesPool, getBoundSchemeIds, getVisibleSchemes,
  getActiveScheme, getSchemeSources, setPresetBindingsForPreset, removeSchemeSource,
  setActiveSchemeId, getEntryAlias, setEntryAlias, setEntryAliasesBatch, clearEntryAliasesByKeys,
  createOrUpdateScheme, deleteActiveScheme, createOrUpdateGroup,
  clearGroupContents, deleteGroup, removeEntryFromGroup, setGroupItems,
} from './store.js';
import {
  refreshWorldbookCatalog, refreshAllCatalogs, resolveGroupItemStatus,
  toggleEntryInGroup, toggleMultiGroupAll, saveEditedEntry, applyItemMutations,
} from './catalog.js';
import {
  findAnyGroupNode, getDisplayGroups, getGroupRule, resolveEffectiveGroupItems,
  collectGroupSummaryText, excludeRuleItemInGroup, sortGroupItems,
  duplicateGroupInPlace, markManualSchemeSwitch,
} from './group-rules.js';
import { hasUnsavedPresetChanges, saveInUseToPreset, describePresetChanges } from './preset-merge.js';
import { getPresetDetail, getPresetRegexes } from './preset-manager.js';
import { runAiGenerateAliases, fetchModelsForApiTarget, stopAiGenerationRequest } from './ai-preset-edit.js';
import { CUSTOM_API_PREFIX, getCustomApiList, getCustomApiById, isApiSecretsLocked } from './api-manager.js';
import { ICONS, uiCtx, openConfirm, confirmBySetting, openPrompt, withBtnLoading, readPreviewSnapshot } from './ui-common.js';
import { makeEntryDraftKey, clearEntryEditDraft } from './edit-draft.js';

const SOURCE_LABELS = { preset: '预设条目', worldbook: '世界书', script: '酒馆脚本', regex: '正则条目' };
const FILTER_LABELS = { all: '全部', enabled: '已启用', disabled: '未启用', selected: '已勾选' };
const VIEW_MODE_LABELS = { list: '列表', chips: '胶囊', select: '下拉' };
const SVG_LOCK = `<svg viewBox='0 0 24 24' fill='none' stroke='currentColor' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'><rect x='3' y='11' width='18' height='11' rx='2'/><path d='M7 11V7a5 5 0 0 1 10 0v4'/></svg>`;
const SVG_UNLOCK = `<svg viewBox='0 0 24 24' fill='none' stroke='currentColor' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'><rect x='3' y='11' width='18' height='11' rx='2'/><path d='M7 11V7a5 5 0 0 1 9.9-1'/></svg>`;

export function renderGroupItemsListHtml(group) {
  const activeScheme = getActiveScheme();
  const effectiveRows = resolveEffectiveGroupItems(group, activeScheme);
  const children = group.children || [];
  const dragEnabled = !!state.store.settings.enableDragSort;
  const gQuery = (state.groupSearch[group.id] || '').trim().toLowerCase();
  const onlyEnabled = !!state.groupOnlyEnabled?.[group.id];
  const isMulti = group.mode === 'multi';
  const viewMode = group.meta?.viewMode || 'list';
  const isTempExpanded = !!state.groupTempExpand?.[group.id];
  const isLocked = !!group.meta?.locked;

  const collapseEnabled = state.store.settings.collapseEntryActions !== false;
  const collapsedCfg = state.store.settings.collapsedEntryItems || { badge: true, preview: false, remove: true };
  const foldBadge = collapseEnabled && !!collapsedCfg.badge;
  const foldPreview = collapseEnabled && !!collapsedCfg.preview;
  const foldRemove = collapseEnabled && !!collapsedCfg.remove;
  const hasAnyFolded = collapseEnabled && (foldBadge || foldPreview || foldRemove);

  if (effectiveRows.length === 0 && children.length === 0) {
    return `
      <div class='td-group-empty' data-group-id='${escapeHtml(group.id)}'>
        <span>暂无条目</span>
        <button class='td-btn' data-action='open-picker' data-group-id='${escapeHtml(group.id)}'>${ICONS.plus} 添加条目</button>
        <button class='td-btn' data-action='grule-open' data-group-id='${escapeHtml(group.id)}'>${ICONS.sparkles} 动态规则</button>
        <button class='td-btn' data-action='new-subgroup' data-group-id='${escapeHtml(group.id)}'>${ICONS.folderPlus} 子分组</button>
      </div>`;
  }

  const visibleRows = effectiveRows.filter((row) => {
    if (onlyEnabled && !row.entry?.enabled) return false;
    if (!gQuery) return true;
    const alias = getEntryAlias(row.key).toLowerCase();
    const nameStr = (row.entry ? row.entry.name : String(row.ref.name || row.ref.id || row.ref.uid || row.key)).toLowerCase();
    return nameStr.includes(gQuery) || alias.includes(gQuery) || row.key.toLowerCase().includes(gQuery);
  });

  if (effectiveRows.length > 0 && visibleRows.length === 0) {
    const emptyTip = onlyEnabled && !gQuery ? '当前组暂无已启用的条目' : `未搜到匹配「${escapeHtml(state.groupSearch[group.id])}」的条目`;
    return `<div class='td-group-empty' data-group-id='${escapeHtml(group.id)}'>${emptyTip}</div>`;
  }

  if (viewMode === 'select' && !gQuery && !isTempExpanded) {
    if (!isMulti) {
      const activeRow = effectiveRows.find((r) => !!r.entry?.enabled);
      const opts = [
        group.meta?.required ? '' : `<option value='' ${!activeRow ? 'selected' : ''}>（全部关闭）</option>`,
        ...visibleRows.map((r) => {
          const name = getEntryAlias(r.key) || (r.entry ? r.entry.name : (r.ref.name || r.ref.id || r.key));
          return `<option value='${escapeHtml(r.key)}' ${r.entry?.enabled ? 'selected' : ''} ${!r.entry ? 'disabled' : ''}>${escapeHtml(name)}${!r.entry ? ' [不可用]' : ''}</option>`;
        }),
      ].join('');
      return `
        <div class='td-group-select-row'>
          <select class='td-select' data-role='group-single-select' data-group-id='${escapeHtml(group.id)}' ${isLocked ? 'disabled' : ''}>${opts}</select>
          ${activeRow?.entry ? `<button type='button' class='td-icon-btn' data-action='preview-entry' data-group-id='${escapeHtml(group.id)}' data-item-key='${escapeHtml(activeRow.key)}' title='预览当前启用条目'>${ICONS.eye}</button>` : ''}
          <button type='button' class='td-btn xs' data-action='toggle-group-temp-expand' data-group-id='${escapeHtml(group.id)}'>列表</button>
        </div>`;
    }
    const activeNames = effectiveRows
      .filter((r) => !!r.entry?.enabled)
      .map((r) => getEntryAlias(r.key) || r.entry?.name || r.ref?.name || r.key);
    return `
      <div class='td-group-select-row' style='justify-content:space-between;'>
        <div style='font-size:12px;color:var(--td-text-muted);flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;'>
          ${activeNames.length > 0 ? `已开：${escapeHtml(activeNames.join(' · '))}` : '当前全部关闭'}
        </div>
        <button type='button' class='td-btn xs' data-action='toggle-group-temp-expand' data-group-id='${escapeHtml(group.id)}'>展开明细 (${visibleRows.length})</button>
      </div>`;
  }

  if (viewMode === 'chips' && !isTempExpanded) {
    return `
      <div class='td-group-chips-grid'>
        ${visibleRows.map((row) => {
          const k = row.key;
          const entry = row.entry;
          const isOtherPreset = !!row.blockedReason;
          const missing = !entry && !isOtherPreset;
          const fullName = entry ? entry.name : (isOtherPreset ? (row.ref.name || row.ref.id) : `失效:${row.ref.name || row.ref.id || k}`);
          const displayName = getEntryAlias(k) || fullName;
          const enabled = !!entry?.enabled;
          return `
            <button type='button' class='td-entry-chip ${enabled ? (isMulti ? 'is-on-multi' : 'is-on-single') : ''} ${missing ? 'is-missing' : ''} ${row._fromRule ? 'is-rule' : ''}' data-action='toggle-entry' data-group-id='${escapeHtml(group.id)}' data-item-key='${escapeHtml(k)}' ${!entry ? 'disabled' : ''} title='${escapeHtml(fullName + (row._fromRule ? '（动态规则）' : ''))}'>
              <span class='td-entry-chip-dot'></span>
              <span class='td-entry-chip-text'>${escapeHtml(displayName)}</span>
            </button>`;
        }).join('')}
      </div>`;
  }

  return visibleRows.map((row) => {
    const k = row.key;
    const ref = row.ref;
    const entry = row.entry;
    const isOtherPreset = !!row.blockedReason;
    const missing = !entry && !isOtherPreset;
    const unavailable = !entry;
    const name = entry ? entry.name : (isOtherPreset ? (ref.name || ref.id) : `未找到条目 (${ref.name || ref.id || ref.uid || k})`);
    const enabled = entry ? !!entry.enabled : false;
    const typeBadge = isOtherPreset ? row.blockedBadge : (TYPE_LABELS[ref.type] || ref.type);
    const drawerId = `${group.id}::${k}`;
    const drawerOpen = hasAnyFolded && state.activeItemDrawerId === drawerId;
    const disableTitle = isOtherPreset ? row.blockedReason : (isLocked ? '分组已锁定防误触' : '');

    const controlBtn = isMulti
      ? `<button type='button' class='td-switch sm ${enabled ? 'on' : ''}' data-action='toggle-entry' data-group-id='${escapeHtml(group.id)}' data-item-key='${escapeHtml(k)}' ${unavailable ? 'disabled' : ''} title='${escapeHtml(disableTitle || '点击开关条目')}'></button>`
      : `<button type='button' class='td-radio-btn' data-action='toggle-entry' data-group-id='${escapeHtml(group.id)}' data-item-key='${escapeHtml(k)}' ${unavailable ? 'disabled' : ''} title='${escapeHtml(disableTitle || '点击切换选中')}'><span class='td-radio-dot ${enabled ? 'on' : ''}'></span></button>`;

    const gripHtml = dragEnabled && !gQuery && !row._fromRule
      ? `<span class='td-drag-grip' data-drag-type='item' data-group-id='${escapeHtml(group.id)}' data-item-key='${escapeHtml(k)}' data-drag-label='${escapeHtml(name)}' title='按住拖拽移动'>${ICONS.gripDots}</span>`
      : '';

    const removeBtnAction = row._fromRule ? 'exclude-rule-entry' : 'remove-entry';
    const removeBtnTitle = row._fromRule ? '排除出动态规则' : '从分组移除';

    const inlineOps = [
      (!foldBadge || isOtherPreset) ? `<span class='td-src-badge'>${escapeHtml(typeBadge)}</span>` : '',
      row._fromRule ? `<span class='td-src-badge is-rule-tag'>规则</span>` : '',
      !foldPreview && !unavailable ? `<button class='td-icon-btn' data-action='preview-entry' data-group-id='${escapeHtml(group.id)}' data-item-key='${escapeHtml(k)}' title='预览与编辑'>${ICONS.eye}</button>` : '',
      !foldRemove ? `<button class='td-icon-btn danger' data-action='${removeBtnAction}' data-group-id='${escapeHtml(group.id)}' data-item-key='${escapeHtml(k)}' title='${removeBtnTitle}'>${ICONS.minusCircle}</button>` : '',
      controlBtn,
      hasAnyFolded ? `<button class='td-icon-btn ${drawerOpen ? 'is-active' : ''}' data-action='toggle-item-drawer' data-group-id='${escapeHtml(group.id)}' data-item-key='${escapeHtml(k)}' title='更多操作'>${ICONS.more}</button>` : '',
    ].join('');

    const drawerHtml = drawerOpen
      ? `
        <div class='td-item-drawer'>
          ${foldBadge && !isOtherPreset ? `<span class='td-src-badge'>类型: ${escapeHtml(typeBadge)}</span>` : ''}
          <button class='td-group-menu-btn' style='flex:0 1 auto;' data-action='edit-entry-alias' data-item-key='${escapeHtml(k)}' data-item-name='${escapeHtml(name)}'>${ICONS.edit} 别名${getEntryAlias(k) ? `:${escapeHtml(getEntryAlias(k))}` : ''}</button>
          ${foldPreview && !unavailable ? `<button class='td-group-menu-btn' style='flex:0 1 auto;' data-action='preview-entry' data-group-id='${escapeHtml(group.id)}' data-item-key='${escapeHtml(k)}'>${ICONS.eye} 预览与编辑</button>` : ''}
          ${missing ? `<button class='td-group-menu-btn' style='flex:0 1 auto;' data-action='gmiss-open'>${ICONS.link} 排查重绑</button>` : ''}
          ${foldRemove ? `<button class='td-group-menu-btn danger' style='flex:0 1 auto;' data-action='${removeBtnAction}' data-group-id='${escapeHtml(group.id)}' data-item-key='${escapeHtml(k)}'>${ICONS.minusCircle} ${row._fromRule ? '排除规则' : '移出'}</button>` : ''}
        </div>`
      : '';

    return `
      <div class='td-item-wrap' data-group-id='${escapeHtml(group.id)}' data-item-key='${escapeHtml(k)}'>
        <div class='td-item ${missing ? 'missing' : ''} ${isOtherPreset ? 'is-other-preset' : ''}' data-group-id='${escapeHtml(group.id)}' data-item-key='${escapeHtml(k)}' ${disableTitle ? `title='${escapeHtml(disableTitle)}'` : ''}>
          ${gripHtml}
          <div class='td-item-main'>
            <span class='td-item-name' title='${escapeHtml(name)}'>${escapeHtml(name)}</span>
          </div>
          <div class='td-item-ops'>${inlineOps}</div>
        </div>
        ${drawerHtml}
      </div>`;
  }).join('') + (viewMode === 'select' && isTempExpanded ? `<div style='text-align:center;padding-top:4px;'><button type='button' class='td-btn xs' data-action='toggle-group-temp-expand' data-group-id='${escapeHtml(group.id)}'>收起为下拉/摘要</button></div>` : '');
}

export function renderGroupHtml(group, depth, isShared = false) {
  const effectiveRows = resolveEffectiveGroupItems(group, getActiveScheme());
  const children = group.children || [];
  const dragEnabled = !!state.store.settings.enableDragSort;
  const gQueryRaw = state.groupSearch[group.id] || '';
  const gQuery = gQueryRaw.trim();
  const onlyEnabled = !!state.groupOnlyEnabled?.[group.id];
  const rule = getGroupRule(group);
  const viewMode = group.meta?.viewMode || 'list';
  const isLocked = !!group.meta?.locked;
  const isRequired = group.mode === 'single' && !!group.meta?.required;
  const mutexChannel = String(group.meta?.mutexChannel || '').trim();

  const collapseGrp = state.store.settings.collapseGroupActions !== false;
  const grpCfg = state.store.settings.collapsedGroupItems || { quickToggle: false, add: true, subgroup: true, edit: true, delete: true };
  const foldQuick = collapseGrp && !!grpCfg.quickToggle;
  const foldAdd = collapseGrp && !!grpCfg.add;
  const foldSub = collapseGrp && !!grpCfg.subgroup;
  const foldEdit = collapseGrp && !!grpCfg.edit;
  const foldDel = collapseGrp && !!grpCfg.delete;

  let validCount = 0;
  let activeCount = 0;
  effectiveRows.forEach((r) => {
    if (r.entry) { validCount++; if (r.entry.enabled) activeCount++; }
  });

  const isMulti = group.mode === 'multi';
  const isMemory = isMulti && !!group.meta?.memoryToggle;
  const isExclusive = !!group.meta?.exclusiveChildren;
  const isAllActive = validCount > 0 && activeCount === validCount;
  const isSwitchOn = isMemory ? (validCount > 0 && activeCount > 0) : isAllActive;
  const menuOpen = state.activeGroupMenuId === group.id;
  const isCollapsed = !!group.collapsed && !gQuery;
  const summaryText = isCollapsed ? collectGroupSummaryText(group, getActiveScheme()) : '';

  const itemsHtml = renderGroupItemsListHtml(group);
  const childrenHtml = children.length > 0
    ? `<div class='td-group-children' data-parent-group-id='${escapeHtml(group.id)}'>${children.map((cg) => renderGroupHtml(cg, depth + 1, isShared)).join('')}</div>`
    : '';

  const switchTitle = isLocked
    ? '分组已锁定防误触'
    : (isMemory
      ? (isSwitchOn ? '记忆开关：点击记住当前并关闭' : '记忆开关：点击恢复上次启用状态')
      : (isAllActive ? '一键全关' : '一键全开'));
  const quickSwitch = isMulti
    ? `<button class='td-switch ${isSwitchOn ? 'on' : ''}' data-action='toggle-multi-group' data-group-id='${escapeHtml(group.id)}' title='${switchTitle}'></button>`
    : '';

  const lockBtn = isLocked
    ? `<button class='td-icon-btn is-active' data-action='toggle-group-lock' data-group-id='${escapeHtml(group.id)}' title='已锁定防误触，点击解锁'>${SVG_LOCK}</button>`
    : '';

  const groupInlineActions = [
    lockBtn,
    !foldQuick ? quickSwitch : '',
    !foldAdd ? `<button class='td-icon-btn accent' data-action='open-picker' data-group-id='${escapeHtml(group.id)}' title='添加条目'>${ICONS.plus}</button>` : '',
    !foldSub ? `<button class='td-icon-btn' data-action='new-subgroup' data-group-id='${escapeHtml(group.id)}' title='子分组'>${ICONS.folderPlus}</button>` : '',
    !foldEdit ? `<button class='td-icon-btn' data-action='edit-group' data-group-id='${escapeHtml(group.id)}' title='编辑分组'>${ICONS.edit}</button>` : '',
    !foldDel ? `<button class='td-icon-btn danger' data-action='delete-group' data-group-id='${escapeHtml(group.id)}' title='删除分组'>${ICONS.trash}</button>` : '',
    `<button class='td-icon-btn ${menuOpen || gQuery || onlyEnabled ? 'is-active' : ''}' data-action='toggle-group-menu' data-group-id='${escapeHtml(group.id)}' title='搜索与更多操作'>${ICONS.more}</button>`,
  ].join('');

  const groupGripHtml = dragEnabled
    ? `<span class='td-drag-grip' data-drag-type='group' data-group-id='${escapeHtml(group.id)}' data-drag-label='${escapeHtml(group.name)}' title='按住拖拽排序或嵌套'>${ICONS.gripDots}</span>`
    : '';

  const foldedMenuBtns = [
    foldQuick && isMulti ? `<button class='td-group-menu-btn' data-action='toggle-multi-group' data-group-id='${escapeHtml(group.id)}'>${isSwitchOn ? (isMemory ? '记忆关闭' : '一键全关') : (isMemory ? '记忆恢复' : '一键全开')}</button>` : '',
    foldAdd ? `<button class='td-group-menu-btn' data-action='open-picker' data-group-id='${escapeHtml(group.id)}'>${ICONS.plus} 添加条目</button>` : '',
    foldSub ? `<button class='td-group-menu-btn' data-action='new-subgroup' data-group-id='${escapeHtml(group.id)}'>${ICONS.folderPlus} 子分组</button>` : '',
    foldEdit ? `<button class='td-group-menu-btn' data-action='edit-group' data-group-id='${escapeHtml(group.id)}'>${ICONS.edit} 编辑</button>` : '',
    foldDel ? `<button class='td-group-menu-btn danger' data-action='delete-group' data-group-id='${escapeHtml(group.id)}'>${ICONS.trash} 删除</button>` : '',
    `<button class='td-group-menu-btn ${onlyEnabled ? 'is-on' : ''}' data-action='toggle-group-only-enabled' data-group-id='${escapeHtml(group.id)}'>${ICONS.eye} ${onlyEnabled ? '显示全部' : '仅看已开'}</button>`,
    `<button class='td-group-menu-btn' data-action='cycle-group-view-mode' data-group-id='${escapeHtml(group.id)}'>视图:${VIEW_MODE_LABELS[viewMode] || '列表'}</button>`,
    `<button class='td-group-menu-btn' data-action='grule-open' data-group-id='${escapeHtml(group.id)}'>${ICONS.sparkles} 规则${rule?.enabled ? '·开' : ''}</button>`,
    `<button class='td-group-menu-btn' data-action='toggle-group-lock' data-group-id='${escapeHtml(group.id)}'>${isLocked ? SVG_UNLOCK : SVG_LOCK} ${isLocked ? '解锁' : '锁定'}</button>`,
    `<button class='td-group-menu-btn' data-action='gtrans-open' data-group-id='${escapeHtml(group.id)}'>${ICONS.copy} 复制/移动</button>`,
    `<button class='td-group-menu-btn' data-action='sort-group-items' data-group-id='${escapeHtml(group.id)}' data-sort='enabled'>启用置顶</button>`,
    `<button class='td-group-menu-btn' data-action='sort-group-items' data-group-id='${escapeHtml(group.id)}' data-sort='name'>按名称排</button>`,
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

  return `
    <div class='td-group ${depth > 0 ? 'is-nested' : ''} ${isShared ? 'is-shared' : ''} ${isLocked ? 'is-locked' : ''} ${isCollapsed ? 'collapsed' : ''}' data-group-id='${escapeHtml(group.id)}'>
      <div class='td-group-sticky-top' style='--td-sticky-z:${20 + Math.min(depth, 6) * 2};'>
        <div class='td-group-head' data-action='toggle-collapse' data-group-id='${escapeHtml(group.id)}'>
          <div class='td-group-left'>
            ${groupGripHtml}
            <span class='td-chevron'>${ICONS.chevron}</span>
            <span class='td-group-name' title='${escapeHtml(group.name)}'>${escapeHtml(group.name)}</span>
            ${isShared && depth === 0 ? "<span class='td-mode-tag ok'>共享</span>" : ''}
            ${rule?.enabled ? "<span class='td-mode-tag is-rule-tag'>规则</span>" : ''}
            <span class='td-mode-tag ${isMulti ? 'multi' : 'single'}'>${isMulti ? (isMemory ? '多选·记忆' : '多选') : (isRequired ? '单选·必选' : '单选')}</span>
            ${isExclusive ? "<span class='td-mode-tag single'>子组互斥</span>" : ''}
            ${mutexChannel ? `<span class='td-mode-tag single' title='跨组互斥频道：${escapeHtml(mutexChannel)}'>互斥:${escapeHtml(mutexChannel)}</span>` : ''}
            <span class='td-count-tag'>${activeCount}/${effectiveRows.length}</span>
          </div>
          <div class='td-group-actions' data-stop-collapse='1'>${groupInlineActions}</div>
        </div>
        ${summaryText ? `<div class='td-group-collapsed-summary' data-role='group-summary'>${escapeHtml(summaryText)}</div>` : ''}
        ${menuBarHtml}
      </div>
      <div class='td-group-body'>
        ${itemsHtml ? `<div class='td-group-items' data-group-id='${escapeHtml(group.id)}'>${itemsHtml}</div>` : ''}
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
      resolveEffectiveGroupItems(g, scheme).forEach((row) => {
        const k = row.key;
        if (!k || seen.has(k)) return;
        seen.add(k);
        const name = row.entry ? row.entry.name : String(row.ref.name || row.ref.id || row.ref.uid || k);
        out.push({ key: k, name });
      });
      if (Array.isArray(g.children) && g.children.length > 0) walk(g.children);
    });
  };
  walk(getDisplayGroups(scheme));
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
          <div class='td-modal-title'>${ICONS.sparkles} 条目短别名管理 · ${escapeHtml(scheme.name)} (${items.length})</div>
          <button type='button' class='td-icon-btn' data-action='close-select-popup'>${ICONS.close}</button>
        </div>
        <div class='td-modal-body td-picker-body' style='gap:8px;'>
          <div style='font-size:11.5px;color:var(--td-text-muted);line-height:1.45;'>
            仅用于轻量模式显示精简名称，<strong>绝不修改原预设或条目</strong>。AI 生成时仅发送条目名称（不带正文，极省 token）。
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
      const isEdit = !!m.groupId, title = isEdit ? '编辑分组' : (m.parentId ? `新建子分组 · ${m.parentName || ''}` : '新建分组');
      const vm = m.viewMode || 'list';
      modalLayerEl.innerHTML = `
        <div class='td-modal td-modal-sm'>
          <div class='td-modal-head'><div class='td-modal-title'>${escapeHtml(title)}</div><div class='td-modal-head-actions'><button class='td-icon-btn' data-action='open-help' data-help-key='groupForm' title='功能说明'>${ICONS.help}</button><button class='td-icon-btn' data-action='close-modal'>${ICONS.close}</button></div></div>
          <div class='td-modal-body'>
            <div class='td-field'><label class='td-label'>分组名称</label><input class='td-input' id='td-group-name-input' type='text' placeholder='例如：破限预设、文风切换、功能开关...' value='${escapeHtml(m.name || '')}' /></div>
            <div class='td-form-grid'>
              <div class='td-field'><label class='td-label'>分类标签（可选）</label><input class='td-input' id='td-group-cat-input' type='text' placeholder='如：文风 / 战斗 / 常用' value='${escapeHtml(m.category || '')}' /></div>
              <div class='td-field'><label class='td-label'>跨组互斥频道（可选）</label><input class='td-input' id='td-group-mutex-input' type='text' placeholder='同名频道互相排斥' value='${escapeHtml(m.mutexChannel || '')}' /></div>
            </div>
            <div class='td-field'><label class='td-label'>展示形态</label>
              <div class='td-source-tabs cols-3'>
                <button type='button' class='td-source-tab ${vm === 'list' ? 'active' : ''}' data-action='set-modal-view-mode' data-view-mode='list'>标准列表</button>
                <button type='button' class='td-source-tab ${vm === 'chips' ? 'active' : ''}' data-action='set-modal-view-mode' data-view-mode='chips'>胶囊宫格</button>
                <button type='button' class='td-source-tab ${vm === 'select' ? 'active' : ''}' data-action='set-modal-view-mode' data-view-mode='select'>下拉/摘要</button>
              </div>
            </div>
            <div class='td-field'><label class='td-label'>分组模式</label><div class='td-seg-grid'><button type='button' class='td-seg-card ${m.mode === 'multi' ? 'active' : ''}' data-action='set-modal-mode' data-mode='multi'><div class='td-seg-title'>多选分组</div><div class='td-seg-desc'>条目自由开关，支持一键全开 / 全关</div></button><button type='button' class='td-seg-card single-card ${m.mode === 'single' ? 'active' : ''}' data-action='set-modal-mode' data-mode='single'><div class='td-seg-title'>单选分组</div><div class='td-seg-desc'>组内条目互斥，开启一项自动关闭其余</div></button></div></div>
            <div class='td-field'>
              <label class='td-label'>扩展联动选项</label>
              ${!isEdit && !m.parentId ? `<div class='td-setting-row'><div><div class='td-setting-title'>设为全局共享分组</div><div class='td-setting-desc'>切换任意方案时常驻显示，适合放通用正则/脚本/世界书</div></div><button type='button' class='td-switch ${m.isShared ? 'on' : ''}' data-action='toggle-modal-group-opt' data-opt='isShared'></button></div>` : ''}
              <div class='td-setting-row' data-role='group-memory-opt-row' style='display:${m.mode === 'multi' ? 'flex' : 'none'};'>
                <div><div class='td-setting-title'>记忆总开关</div><div class='td-setting-desc'>关闭本组时记住已开启的条目，再次开启时按记忆恢复</div></div>
                <button type='button' class='td-switch ${m.memoryToggle ? 'on' : ''}' data-action='toggle-modal-group-opt' data-opt='memoryToggle'></button>
              </div>
              <div class='td-setting-row' data-role='group-required-opt-row' style='display:${m.mode === 'single' ? 'flex' : 'none'};'>
                <div><div class='td-setting-title'>必选其一</div><div class='td-setting-desc'>单选组不允许全部关闭，只能点其他条目切换</div></div>
                <button type='button' class='td-switch ${m.required ? 'on' : ''}' data-action='toggle-modal-group-opt' data-opt='required'></button>
              </div>
              <div class='td-setting-row'>
                <div><div class='td-setting-title'>锁定防误触</div><div class='td-setting-desc'>锁定后阻止主面板误关开关，可随时在组头点锁图标解锁</div></div>
                <button type='button' class='td-switch ${m.locked ? 'on' : ''}' data-action='toggle-modal-group-opt' data-opt='locked'></button>
              </div>
              <div class='td-setting-row'>
                <div><div class='td-setting-title'>子分组互斥（套件单选）</div><div class='td-setting-desc'>激活任一子分组或子组内条目时，自动关闭同级其他子分组</div></div>
                <button type='button' class='td-switch ${m.exclusiveChildren ? 'on' : ''}' data-action='toggle-modal-group-opt' data-opt='exclusiveChildren'></button>
              </div>
              <div class='td-setting-row'>
                <div><div class='td-setting-title'>折叠态显示已开摘要</div><div class='td-setting-desc'>分组收起时在组头下方显示当前已启用的条目简称</div></div>
                <button type='button' class='td-switch ${m.collapsedSummary !== false ? 'on' : ''}' data-action='toggle-modal-group-opt' data-opt='collapsedSummary'></button>
              </div>
            </div>
          </div>
          <div class='td-modal-foot'><button class='td-btn' data-action='close-modal'>取消</button><button class='td-btn primary' data-action='submit-group-form'>${isEdit ? '保存修改' : '创建分组'}</button></div>
        </div>`;
      uiCtx.syncOverlayBounds();
      return true;
    }

    if (m.type === 'picker') {
      const found = findAnyGroupNode(getActiveScheme(), m.groupId), group = found ? found.group : null;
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
    if (action === 'edit-entry-alias') {
      e.stopPropagation();
      const origName = actionEl.getAttribute('data-item-name') || itemKey;
      openPrompt({
        title: '设置条目短别名（仅轻量模式生效）',
        message: `原名称：${origName}\n留空则恢复显示原名称，不会修改原预设。`,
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
      confirmBySetting('deleteData', { title: '删除方案确认', message: `确定要从全局方案池中永久删除方案「${s.name}」及其包含的所有分组配置吗？`, confirmText: '确认删除', onConfirm: () => { deleteActiveScheme(); uiCtx.renderMain(); } });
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

    if (action === 'toggle-group-lock') {
      e.stopPropagation();
      const found = findAnyGroupNode(getActiveScheme(), groupId); if (!found) return true;
      found.group.meta = found.group.meta || {};
      found.group.meta.locked = !found.group.meta.locked;
      saveStore(state.store);
      uiCtx.renderMainBodyOnly();
      notify('info', found.group.meta.locked ? `已锁定「${found.group.name}」` : `已解锁「${found.group.name}」`);
      return true;
    }
    if (action === 'toggle-group-only-enabled') {
      e.stopPropagation();
      state.groupOnlyEnabled = state.groupOnlyEnabled || {};
      state.groupOnlyEnabled[groupId] = !state.groupOnlyEnabled[groupId];
      uiCtx.updateGroupItemsDom(groupId);
      return true;
    }
    if (action === 'cycle-group-view-mode') {
      e.stopPropagation();
      const found = findAnyGroupNode(getActiveScheme(), groupId); if (!found) return true;
      const order = ['list', 'chips', 'select'];
      const cur = found.group.meta?.viewMode || 'list';
      const next = order[(order.indexOf(cur) + 1) % order.length];
      found.group.meta = found.group.meta || {};
      found.group.meta.viewMode = next;
      if (state.groupTempExpand) delete state.groupTempExpand[groupId];
      saveStore(state.store);
      uiCtx.renderMainBodyOnly();
      notify('info', `已切换为「${VIEW_MODE_LABELS[next]}」视图`);
      return true;
    }
    if (action === 'toggle-group-temp-expand') {
      e.stopPropagation();
      state.groupTempExpand = state.groupTempExpand || {};
      state.groupTempExpand[groupId] = !state.groupTempExpand[groupId];
      uiCtx.updateGroupItemsDom(groupId);
      return true;
    }
    if (action === 'sort-group-items') {
      e.stopPropagation();
      const sortMode = actionEl.getAttribute('data-sort') || 'name';
      if (sortGroupItems(groupId, sortMode)) {
        uiCtx.updateGroupItemsDom(groupId);
        notify('success', sortMode === 'enabled' ? '已将启用条目置顶' : '已按名称排序');
      }
      return true;
    }
    if (action === 'exclude-rule-entry') {
      e.stopPropagation();
      if (excludeRuleItemInGroup(groupId, itemKey)) {
        uiCtx.renderMainBodyOnly();
        notify('info', '已从本组动态规则中排除该条目');
      }
      return true;
    }
    if (action === 'duplicate-group') {
      e.stopPropagation();
      const copy = duplicateGroupInPlace(groupId);
      if (copy) { uiCtx.renderMain(); notify('success', `已复制分组「${copy.name}」`); }
      return true;
    }
    if (action === 'new-group') { state.modal = { type: 'groupForm', groupId: null, parentId: null, name: '', mode: 'multi', viewMode: 'list', category: '', mutexChannel: '', isShared: false, locked: false, required: false, memoryToggle: false, exclusiveChildren: false, collapsedSummary: true }; uiCtx.renderModal(); return true; }
    if (action === 'new-subgroup') {
      e.stopPropagation();
      const found = findAnyGroupNode(getActiveScheme(), groupId); if (!found) return true;
      state.modal = { type: 'groupForm', groupId: null, parentId: found.group.id, parentName: found.group.name, name: '', mode: 'multi', viewMode: 'list', category: '', mutexChannel: '', isShared: false, locked: false, required: false, memoryToggle: false, exclusiveChildren: false, collapsedSummary: true }; uiCtx.renderModal();
      return true;
    }
    if (action === 'edit-group') {
      e.stopPropagation();
      const found = findAnyGroupNode(getActiveScheme(), groupId); if (!found) return true;
      state.modal = {
        type: 'groupForm',
        groupId: found.group.id,
        parentId: null,
        name: found.group.name,
        mode: found.group.mode,
        viewMode: found.group.meta?.viewMode || 'list',
        category: found.group.meta?.category || '',
        mutexChannel: found.group.meta?.mutexChannel || '',
        locked: !!found.group.meta?.locked,
        required: !!found.group.meta?.required,
        memoryToggle: !!found.group.meta?.memoryToggle,
        exclusiveChildren: !!found.group.meta?.exclusiveChildren,
        collapsedSummary: found.group.meta?.collapsedSummary !== false,
      };
      uiCtx.renderModal();
      return true;
    }
    if (action === 'delete-group') {
      e.stopPropagation();
      const found = findAnyGroupNode(getActiveScheme(), groupId); if (!found) return true;
      confirmBySetting('deleteData', {
        title: `管理分组 · ${found.group.name}`, message: '你可以选择仅「清空分组」（保留该分组结构，清空其内部条目和子分组），或「确认删除」该分组。', confirmText: '确认删除',
        extraButton: { text: '清空分组', className: 'warn', onClick: () => { clearGroupContents(groupId); uiCtx.renderMain(); } },
        onConfirm: () => { if (state.activeGroupMenuId === groupId) state.activeGroupMenuId = null; deleteGroup(groupId); uiCtx.renderMain(); },
      });
      return true;
    }
    if (action === 'toggle-collapse') {
      if (e.target.closest('[data-stop-collapse]') || e.target.closest('.td-drag-grip')) return true;
      const found = findAnyGroupNode(getActiveScheme(), groupId); if (!found) return true;
      found.group.collapsed = !found.group.collapsed; saveStore(state.store);
      uiCtx.renderMainBodyOnly();
      return true;
    }
    if (action === 'toggle-multi-group') {
      e.stopPropagation();
      const found = findAnyGroupNode(getActiveScheme(), groupId);
      const ruleItems = found ? resolveEffectiveGroupItems(found.group, getActiveScheme()).filter((r) => r._fromRule) : null;
      const task = toggleMultiGroupAll(groupId, ruleItems);
      uiCtx.syncEntryStatesUI();
      task.then(() => uiCtx.syncEntryStatesUI());
      return true;
    }
    if (action === 'open-picker') {
      e.stopPropagation();
      const found = findAnyGroupNode(getActiveScheme(), groupId); if (!found) return true;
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
    if (action === 'toggle-entry') {
      e.stopPropagation();
      const found = findAnyGroupNode(getActiveScheme(), groupId);
      const ruleItems = found ? resolveEffectiveGroupItems(found.group, getActiveScheme()).filter((r) => r._fromRule) : null;
      const task = toggleEntryInGroup(groupId, itemKey, ruleItems);
      uiCtx.syncEntryStatesUI();
      task.then(() => uiCtx.syncEntryStatesUI());
      return true;
    }
    if (action === 'remove-entry') {
      const entry = state.catalog.byKey.get(itemKey);
      confirmBySetting('unbindAndRemove', { title: '移除条目确认', message: `确定要将「${entry ? entry.name : itemKey}」从此分组中移除吗？`, confirmText: '确认移除', onConfirm: () => { removeEntryFromGroup(groupId, itemKey); uiCtx.renderMainBodyOnly(); } });
      return true;
    }
    if (action === 'preview-entry') {
      e.stopPropagation();
      let resolvedKey = itemKey;
      if (!state.catalog.byKey.has(resolvedKey) && groupId) {
        const found = findAnyGroupNode(getActiveScheme(), groupId);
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

    if (action === 'set-modal-view-mode' && state.modal?.type === 'groupForm') {
      const vm = actionEl.getAttribute('data-view-mode') || 'list';
      state.modal.viewMode = vm;
      modalLayerEl?.querySelectorAll("[data-action='set-modal-view-mode']").forEach((btn) => btn.classList.toggle('active', btn.getAttribute('data-view-mode') === vm));
      return true;
    }
    if (action === 'set-modal-mode' && state.modal?.type === 'groupForm') {
      const nextMode = actionEl.getAttribute('data-mode') === 'single' ? 'single' : 'multi';
      state.modal.mode = nextMode;
      modalLayerEl?.querySelectorAll("[data-action='set-modal-mode']").forEach((card) => card.classList.toggle('active', card.getAttribute('data-mode') === nextMode));
      const memRow = modalLayerEl?.querySelector("[data-role='group-memory-opt-row']");
      if (memRow) memRow.style.display = nextMode === 'multi' ? 'flex' : 'none';
      const reqRow = modalLayerEl?.querySelector("[data-role='group-required-opt-row']");
      if (reqRow) reqRow.style.display = nextMode === 'single' ? 'flex' : 'none';
      return true;
    }
    if (action === 'toggle-modal-group-opt' && state.modal?.type === 'groupForm') {
      const opt = actionEl.getAttribute('data-opt');
      if (['memoryToggle', 'exclusiveChildren', 'locked', 'required', 'isShared', 'collapsedSummary'].includes(opt)) {
        state.modal[opt] = opt === 'collapsedSummary' ? state.modal[opt] === false : !state.modal[opt];
        actionEl.classList.toggle('on', state.modal[opt] !== false && !!state.modal[opt]);
      }
      return true;
    }
    if (action === 'submit-group-form' && state.modal?.type === 'groupForm') {
      const inp = modalLayerEl?.querySelector('#td-group-name-input');
      const catInp = modalLayerEl?.querySelector('#td-group-cat-input');
      const mutexInp = modalLayerEl?.querySelector('#td-group-mutex-input');
      const name = (inp ? inp.value : state.modal.name || '').trim();
      if (!name) { notify('warning', '请输入分组名称'); if (inp) inp.focus(); return true; }
      createOrUpdateGroup({
        id: state.modal.groupId,
        parentId: state.modal.parentId,
        name,
        mode: state.modal.mode,
        viewMode: state.modal.viewMode || 'list',
        category: catInp ? catInp.value : (state.modal.category || ''),
        mutexChannel: mutexInp ? mutexInp.value : (state.modal.mutexChannel || ''),
        isShared: !!state.modal.isShared,
        locked: !!state.modal.locked,
        required: !!state.modal.required,
        memoryToggle: !!state.modal.memoryToggle,
        exclusiveChildren: !!state.modal.exclusiveChildren,
        collapsedSummary: state.modal.collapsedSummary !== false,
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
    if (id === 'td-group-cat-input' && state.modal?.type === 'groupForm') { state.modal.category = target.value; return true; }
    if (id === 'td-group-mutex-input' && state.modal?.type === 'groupForm') { state.modal.mutexChannel = target.value; return true; }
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
    if (target.getAttribute('data-role') === 'group-single-select') {
      const gid = target.getAttribute('data-group-id');
      const nextKey = target.value;
      const found = findAnyGroupNode(getActiveScheme(), gid);
      if (!found) return true;
      const rows = resolveEffectiveGroupItems(found.group, getActiveScheme());
      if (!nextKey) {
        if (found.group.meta?.required) {
          notify('info', `「${found.group.name}」已开启必选其一`);
          uiCtx.renderMainBodyOnly();
          return true;
        }
        const muts = rows.filter((r) => !!r.entry?.enabled).map((r) => ({ ref: r.entry.ref, enabled: false }));
        applyItemMutations(muts).then(() => uiCtx.syncEntryStatesUI());
      } else {
        const targetRow = rows.find((r) => r.key === nextKey);
        if (targetRow?.entry) {
          if (targetRow.entry.enabled) return true;
          const ruleItems = rows.filter((r) => r._fromRule);
          toggleEntryInGroup(gid, nextKey, ruleItems).then(() => uiCtx.syncEntryStatesUI());
        }
      }
      return true;
    }
    if (id === 'td-scheme-select') { markManualSchemeSwitch(); setActiveSchemeId(target.value); uiCtx.renderMain(); return true; }
    return false;
  },
};
