import {
  TYPE_LABELS, escapeHtml, genId, makeItemKey, cloneItemRef, notify, copyToClipboard, logError,
} from './utils.js';
import {
  state, saveStore, ensureSchemesPool, getVisibleSchemes, getActiveScheme, findGroupNode,
  setActiveSchemeId, setAllGroupsCollapsed, duplicateGroup, copyOrMoveGroupToScheme,
  createOrUpdateScheme, setGroupLockedKeys, setEntryAliasesBatch,
  getDividerRules, saveDividerRules, resetDividerRules,
  addItemRefToGroup, reorderGroupItemsByKeys, saveSchemeScene, deleteSchemeScene,
  saveGroupScene, deleteGroupScene, bindSceneTarget, unbindSceneTarget, saveGroupCombo, deleteGroupCombo,
  rebindGroupItemRef, cleanIssuesInScheme, insertGroupsIntoScheme,
  buildGroupOrSchemeExport, importGroupOrSchemePayload,
} from './store.js';
import {
  resolveGroupItemStatus, getGroupEffectiveRefs, isItemLockedInGroup,
  getToggleUndoInfo, undoLastToggleMutation, getCurrentChatSceneContext,
  captureStatesForScope, getSceneMatchStatus, applySceneStates, scanSchemeIssues,
  countPresetDividerMatches,
  buildSmartGroupsFromPreset, buildSmartGroupsFromScripts,
  buildSmartGroupsFromWorldbooks, buildSmartGroupsFromRegex,
  refreshAllCatalogs,
} from './catalog.js';
import { runAiGenerateGroups, fetchModelsForApiTarget, stopAiGenerationRequest } from './ai-preset-edit.js';
import { CUSTOM_API_PREFIX, getCustomApiList, getCustomApiById, isApiSecretsLocked } from './api-manager.js';
import { ICONS, uiCtx, confirmBySetting, withBtnLoading } from './ui-common.js';

const COLOR_PRESETS = ['', '#6366f1', '#10b981', '#f59e0b', '#ef4444', '#ec4899', '#06b6d4', '#8b5cf6'];

function downloadJsonFile(filename, data) {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { a.remove(); URL.revokeObjectURL(url); }, 150);
}

function collectFlatGroups(groups, depth = 0, out = []) {
  (groups || []).forEach((g) => {
    if (g.meta?.kind !== 'divider') out.push({ id: g.id, name: g.name, depth, group: g });
    if (Array.isArray(g.children) && g.children.length > 0) collectFlatGroups(g.children, depth + 1, out);
  });
  return out;
}

function ensureGroupPanelSettings() {
  state.store.settings.groupPanel = state.store.settings.groupPanel || {
    showQuickBar: true,
    useAliasInMain: false,
    chipCols: 'auto',
  };
  return state.store.settings.groupPanel;
}

export function hasAnyExpandedGroup(groups) {
  return (groups || []).some((g) => {
    if (g.meta?.kind === 'divider') return false;
    if (!g.collapsed) return true;
    return hasAnyExpandedGroup(g.children);
  });
}

export function renderScenesBarHtml(scenes, scopeGroupId = null, scheme = getActiveScheme()) {
  if (!Array.isArray(scenes) || scenes.length === 0) return '';
  const chips = scenes.map((sc) => {
    const match = getSceneMatchStatus(sc, scheme);
    const dotHtml = sc.color ? `<span class='td-scene-dot' style='background:${escapeHtml(sc.color)};'></span>` : '';
    const scopeAttr = scopeGroupId ? `data-group-id='${escapeHtml(scopeGroupId)}'` : '';
    const hasBind = (sc.bindings?.chars?.length || 0) + (sc.bindings?.chats?.length || 0) > 0;
    const tipParts = [match === 'exact' ? '当前完全匹配' : (match === 'partial' ? '部分匹配' : '未激活')];
    if (sc.bindings?.chars?.length) tipParts.push(`绑角色:${sc.bindings.chars.map((c) => c.name).join('、')}`);
    if (sc.bindings?.chats?.length) tipParts.push(`绑聊天:${sc.bindings.chats.length}个`);
    return `
      <button type='button' class='td-scene-pill ${match === 'exact' ? 'is-exact' : (match === 'partial' ? 'is-partial' : '')}' data-action='gt-apply-scene' data-scene-id='${escapeHtml(sc.id)}' ${scopeAttr} title='切换场景「${escapeHtml(sc.name)}」(${escapeHtml(tipParts.join(' · '))})'>
        ${dotHtml}<span>${escapeHtml(sc.name)}</span>${hasBind ? "<span class='td-scene-bind-mark' title='已绑定角色/聊天自动切换'>●</span>" : ''}
      </button>`;
  }).join('');
  return `
    <div class='td-scenes-bar-wrap ${scopeGroupId ? 'is-in-group' : ''}'>
      <div class='td-scenes-strip' data-scroll-bar='${scopeGroupId ? `scenes-${scopeGroupId}` : 'scenes-scheme'}'>
        ${chips}
      </div>
      <button type='button' class='td-scene-manage-btn td-scene-manage-fixed' data-action='gt-open-scenes' ${scopeGroupId ? `data-group-id='${escapeHtml(scopeGroupId)}'` : ''} title='管理快捷场景'>${ICONS.settings}</button>
    </div>`;
}

export function renderQuickBarHtml() {
  const gp = ensureGroupPanelSettings();
  if (gp.showQuickBar === false) return '';
  const vis = getVisibleSchemes(state.presetName);
  const activeScheme = getActiveScheme();
  const q = state.groupPanelSearch || '';
  const filter = state.groupPanelFilter || 'all';
  const undoInfo = getToggleUndoInfo();
  const issues = scanSchemeIssues(activeScheme, false);
  const anyExpanded = hasAnyExpandedGroup(activeScheme.groups);
  const schemeOpts = vis.schemes.map((s) => (
    `<option value='${escapeHtml(s.id)}' ${s.id === activeScheme.id ? 'selected' : ''}>${escapeHtml(s.name)}</option>`
  )).join('');

  return `
    <div class='td-quickbar'>
      <div class='td-quickbar-row'>
        <select class='td-select td-quickbar-scheme' id='td-quick-scheme-select' title='快速切换方案'>${schemeOpts}</select>
        <div class='td-search-input-wrap td-quickbar-search-wrap'>
          <input class='td-search-input td-quickbar-search' id='td-group-global-search' type='text' placeholder='搜索组名/条目/别名...' value='${escapeHtml(q)}' />
          ${q ? `<button type='button' class='td-search-clear' data-action='gt-clear-global-search' title='清空'>${ICONS.close}</button>` : ''}
        </div>
        <button type='button' class='td-icon-btn accent' data-action='new-group' title='新建分组'>${ICONS.plus}</button>
      </div>
      <div class='td-quickbar-row td-quickbar-chips'>
        <button type='button' class='td-chip sm ${filter === 'all' ? 'active' : ''}' data-action='gt-set-filter' data-filter='all'>全部</button>
        <button type='button' class='td-chip sm ${filter === 'enabled' ? 'active' : ''}' data-action='gt-set-filter' data-filter='enabled'>已启用</button>
        <button type='button' class='td-chip sm ${filter === 'issue' ? 'active' : ''} ${issues.length > 0 ? 'has-issue' : ''}' data-action='gt-set-filter' data-filter='issue'>异常${issues.length > 0 ? ` (${issues.length})` : ''}</button>
        <div class='td-quickbar-spacer'></div>
        <button type='button' class='td-chip sm td-undo-chip' data-action='gt-undo-toggle' data-role='gt-undo-btn' style='${undoInfo ? '' : 'display:none;'}' title='${undoInfo ? `撤销：${escapeHtml(undoInfo.label)}` : '撤销上次开关'}'>${ICONS.undo} 撤销</button>
        <button type='button' class='td-icon-btn sm-qb' data-action='gt-toggle-all-collapse' data-role='gt-collapse-toggle-btn' data-collapse='${anyExpanded ? '1' : '0'}' title='${anyExpanded ? '全部折叠' : '全部展开'}'>${anyExpanded ? ICONS.minimize : ICONS.maximize}</button>
        <button type='button' class='td-icon-btn sm-qb' data-action='open-alias-manager' title='条目短别名管理（含 AI 一键精简）'>${ICONS.edit}</button>
        <button type='button' class='td-icon-btn sm-qb' data-action='gt-open-scenes' title='快捷场景管理'>${ICONS.sparkles}</button>
        <button type='button' class='td-icon-btn sm-qb' data-action='gt-open-smart-build' title='一键智能建组（含 AI 规划）'>${ICONS.layers}</button>
        <button type='button' class='td-icon-btn sm-qb ${issues.length > 0 ? 'danger' : ''}' data-action='gt-open-issues' title='失联条目诊断与重绑'>${ICONS.replace}</button>
        <button type='button' class='td-icon-btn sm-qb' data-action='gt-open-io' data-kind='scheme' title='分组/方案导入导出'>${ICONS.download}</button>
      </div>
    </div>`;
}

function getAllCatalogItemsForCombo(source, query) {
  const q = (query || '').trim().toLowerCase();
  let items = [];
  if (source === 'preset') items = state.catalog.preset || [];
  else if (source === 'worldbook') (state.catalog.worldbook.groups || []).forEach((g) => items.push(...(g.items || [])));
  else if (source === 'script') (state.catalog.script || []).forEach((g) => items.push(...(g.items || [])));
  else if (source === 'regex') (state.catalog.regex || []).forEach((g) => items.push(...(g.items || [])));
  if (!q) return items;
  return items.filter((it) => `${it.name || ''} ${it.key || ''} ${it.folder || ''}`.toLowerCase().includes(q));
}

function renderSceneManagerPopup(sp, selectLayerEl) {
  const scheme = getActiveScheme();
  const group = sp.groupId ? findGroupNode(scheme.groups, sp.groupId)?.group : null;
  const scenes = group ? (group.meta?.scenes || []) : (scheme.scenes || []);
  const title = group ? `组内快捷场景 · ${group.name}` : `方案快捷场景 · ${scheme.name}`;
  const editing = sp.editing || null;
  const ctx = getCurrentChatSceneContext();

  const listHtml = scenes.length === 0
    ? "<div class='td-group-empty'>暂无场景。点击下方按钮记录当前开关状态。</div>"
    : scenes.map((sc) => {
        const match = getSceneMatchStatus(sc, scheme);
        const cnt = Object.keys(sc.states || {}).length;
        const onCnt = Object.values(sc.states || {}).filter(Boolean).length;
        const boundChars = sc.bindings?.chars || [];
        const boundChats = sc.bindings?.chats || [];
        const curCharBound = !!ctx.charKey && boundChars.some((c) => c.key === ctx.charKey);
        const curChatBound = !!ctx.chatId && boundChats.some((c) => c.id === ctx.chatId);
        const bindChips = [
          ...boundChars.map((c) => `<span class='td-scheme-src-chip ${c.key === ctx.charKey ? 'is-current' : ''}' title='角色卡绑定：${escapeHtml(c.name)}'><span class='td-scheme-src-name'>角:${escapeHtml(c.name)}</span><button type='button' class='td-scheme-src-del' data-action='gt-scene-unbind' data-scene-id='${escapeHtml(sc.id)}' data-kind='char' data-key='${escapeHtml(c.key)}' title='解除绑定'>×</button></span>`),
          ...boundChats.map((c) => `<span class='td-scheme-src-chip ${c.id === ctx.chatId ? 'is-current' : ''}' title='聊天绑定：${escapeHtml(c.id)}'><span class='td-scheme-src-name'>聊:${escapeHtml(c.charName ? `${c.charName}·` : '')}${escapeHtml(c.id.slice(-8))}</span><button type='button' class='td-scheme-src-del' data-action='gt-scene-unbind' data-scene-id='${escapeHtml(sc.id)}' data-kind='chat' data-key='${escapeHtml(c.id)}' title='解除绑定'>×</button></span>`),
        ].join('');
        return `
          <div class='td-mgr-row ${match === 'exact' ? 'is-active' : ''}'>
            <div class='td-mgr-row-head'>
              <div class='td-mgr-row-left' style='align-items:center;'>
                ${sc.color ? `<span class='td-scene-dot lg' style='background:${escapeHtml(sc.color)};'></span>` : ''}
                <span class='td-mgr-row-title'>${escapeHtml(sc.name)}</span>
                <span class='td-mode-tag ${match === 'exact' ? 'ok' : (match === 'partial' ? 'single' : 'multi')}'>${match === 'exact' ? '已匹配' : (match === 'partial' ? '部分匹配' : `${onCnt}/${cnt} 开`)}</span>
              </div>
              <div class='td-mgr-row-actions'>
                <button type='button' class='td-btn sm primary' data-action='gt-apply-scene' data-scene-id='${escapeHtml(sc.id)}' ${group ? `data-group-id='${escapeHtml(group.id)}'` : ''}>应用</button>
                <button type='button' class='td-btn sm ${match === 'exact' ? '' : 'warn'}' data-action='gt-scene-overwrite' data-scene-id='${escapeHtml(sc.id)}' title='用当前开关状态更新覆盖此场景'>${ICONS.save} 更新</button>
                <button type='button' class='td-btn sm icon-only' data-action='gt-scene-edit' data-scene-id='${escapeHtml(sc.id)}' title='编辑名称/颜色/状态'>${ICONS.edit}</button>
                <button type='button' class='td-btn sm icon-only danger' data-action='gt-scene-del' data-scene-id='${escapeHtml(sc.id)}' title='删除'>${ICONS.trash}</button>
              </div>
            </div>
            <div class='td-scene-bind-row'>
              <button type='button' class='td-chip sm ${curCharBound ? 'active' : ''}' data-action='gt-scene-bind-cur' data-scene-id='${escapeHtml(sc.id)}' data-kind='char' ${ctx.charKey ? '' : 'disabled'} title='${ctx.charKey ? `将当前角色「${escapeHtml(ctx.charName)}」绑定至此场景` : '当前未打开角色卡'}'>${curCharBound ? '已绑当前角色' : '+ 绑当前角色'}</button>
              <button type='button' class='td-chip sm ${curChatBound ? 'active' : ''}' data-action='gt-scene-bind-cur' data-scene-id='${escapeHtml(sc.id)}' data-kind='chat' ${ctx.chatId ? '' : 'disabled'} title='${ctx.chatId ? '将当前聊天绑定至此场景（优先级高于角色绑定）' : '当前未打开聊天'}'>${curChatBound ? '已绑当前聊天' : '+ 绑当前聊天'}</button>
              ${bindChips}
            </div>
          </div>`;
      }).join('');

  const colorDots = COLOR_PRESETS.map((c) => (
    `<button type='button' class='td-color-dot ${editing?.color === c ? 'active' : ''}' data-action='gt-scene-pick-color' data-color='${escapeHtml(c)}' style='${c ? `background:${escapeHtml(c)};` : ''}' title='${c || '默认色'}'>${c ? '' : '×'}</button>`
  )).join('');

  const editorHtml = editing
    ? `
      <div class='td-storage-card' style='gap:8px;'>
        <div class='td-storage-card-head'><span>${editing.id ? '编辑并更新场景' : '记录当前状态为新场景'}</span></div>
        <input type='text' class='td-input' id='td-gt-scene-name' placeholder='例如：日常文风 / 战斗爽文 / 省Token' value='${escapeHtml(editing.name || '')}' style='height:34px;font-size:13px;' />
        <div style='display:flex;align-items:center;gap:6px;flex-wrap:wrap;'>
          <span class='td-label' style='font-size:11.5px;'>标签色</span>${colorDots}
        </div>
        ${editing.id ? `
          <label style='display:inline-flex;align-items:center;gap:6px;font-size:12px;'>
            <input type='checkbox' class='td-checkbox sm' id='td-gt-scene-update-states' ${editing.updateStates ? 'checked' : ''} />
            <span>同时用当前${group ? '本组' : '全方案'}开关状态覆盖更新该场景</span>
          </label>` : ''}
        <div style='display:flex;gap:6px;justify-content:flex-end;'>
          <button type='button' class='td-btn sm' data-action='gt-scene-cancel-edit'>取消</button>
          <button type='button' class='td-btn sm primary' data-action='gt-scene-save'>${ICONS.save} ${editing.id ? '保存更新' : '保存场景'}</button>
        </div>
      </div>`
    : `<button type='button' class='td-btn primary' data-action='gt-scene-new' style='width:100%;'>${ICONS.plus} 记录当前${group ? '本组' : '全方案'}开关状态为场景</button>`;

  selectLayerEl.innerHTML = `
    <div class='td-modal td-modal-tall'>
      <div class='td-modal-head'>
        <div class='td-modal-title'>${ICONS.sparkles} ${escapeHtml(title)}</div>
        <button type='button' class='td-icon-btn' data-action='close-select-popup'>${ICONS.close}</button>
      </div>
      <div class='td-modal-body' style='gap:9px;'>
        <div style='font-size:12px;color:var(--td-text-muted);line-height:1.45;'>一键保存跨源开关组合，切换时自动跳过锁定条目。绑定角色卡/聊天后进入对话将自动切换（聊天绑定优先于角色绑定）。</div>
        ${editorHtml}
        <div style='display:flex;flex-direction:column;gap:7px;'>${listHtml}</div>
      </div>
      <div class='td-modal-foot'><button type='button' class='td-btn' data-action='close-select-popup'>关闭</button></div>
    </div>`;
  uiCtx.syncOverlayBounds();
}

function buildComboPickerRowsHtml(sp) {
  const items = getAllCatalogItemsForCombo(sp.source || 'preset', sp.query || '');
  const selectedSet = sp.editing?.refKeys || new Set();
  if (items.length === 0) return "<div class='td-group-empty'>当前来源下无匹配条目</div>";
  return items.map((it) => {
    const checked = selectedSet.has(it.key);
    return `
      <div class='td-picker-row ${checked ? 'checked' : ''}' style='min-height:40px;padding:7px 10px;'>
        <div class='td-picker-left'>
          <input type='checkbox' class='td-checkbox' data-action='gt-combo-toggle-ref' data-item-key='${escapeHtml(it.key)}' ${checked ? 'checked' : ''} />
          <span class='td-item-name' title='${escapeHtml(it.name)}'>${escapeHtml(it.name)}</span>
          <span class='td-src-badge'>${escapeHtml(TYPE_LABELS[it.type] || it.type)}</span>
        </div>
      </div>`;
  }).join('');
}

function renderComboManagerPopup(sp, selectLayerEl) {
  const found = findGroupNode(getActiveScheme().groups, sp.groupId);
  const group = found?.group;
  if (!group) { state.selectPopup = null; uiCtx.renderSelectPopup(); return; }
  const combos = group.meta?.combos || [];

  if (sp.editing) {
    const ed = sp.editing;
    const src = sp.source || 'preset';
    const selectedSet = ed.refKeys;
    const rowsHtml = buildComboPickerRowsHtml(sp);
    selectLayerEl.innerHTML = `
      <div class='td-modal td-modal-tall'>
        <div class='td-modal-head'>
          <div class='td-modal-title'>${ed.id ? '编辑复合开关' : '新建复合开关'} · ${escapeHtml(group.name)}</div>
          <button type='button' class='td-icon-btn' data-action='close-select-popup'>${ICONS.close}</button>
        </div>
        <div class='td-modal-body td-picker-body' style='gap:8px;'>
          <div class='td-form-grid'>
            <input type='text' class='td-input' id='td-gt-combo-name' placeholder='显示名称（如：状态栏美化）' value='${escapeHtml(ed.name || '')}' style='height:34px;font-size:13px;' />
            <input type='text' class='td-input' id='td-gt-combo-alias' placeholder='短别名（可选）' value='${escapeHtml(ed.alias || '')}' style='height:34px;font-size:13px;' />
          </div>
          <div class='td-source-tabs'>
            ${['preset', 'worldbook', 'script', 'regex'].map((s) => (
              `<button type='button' class='td-source-tab ${src === s ? 'active' : ''}' data-action='gt-combo-source' data-source='${s}'>${{ preset: '预设', worldbook: '世界书', script: '脚本', regex: '正则' }[s]}</button>`
            )).join('')}
          </div>
          <input type='text' class='td-input' id='td-gt-combo-search' placeholder='搜索要绑定的条目...' value='${escapeHtml(sp.query || '')}' style='height:32px;font-size:13px;' />
          <div class='td-picker-list td-scroll'>${rowsHtml}</div>
        </div>
        <div class='td-modal-foot'>
          <span style='margin-right:auto;font-size:12px;color:var(--td-text-muted);'>已关联 ${selectedSet.size} 项</span>
          <button type='button' class='td-btn' data-action='gt-combo-cancel-edit'>返回列表</button>
          <button type='button' class='td-btn primary' data-action='gt-combo-save'>${ICONS.save} 保存</button>
        </div>
      </div>`;
    uiCtx.syncOverlayBounds();
    return;
  }

  const listHtml = combos.length === 0
    ? "<div class='td-group-empty'>暂无复合开关，可将预设/正则/世界书打包成单个按钮。</div>"
    : combos.map((cb) => `
        <div class='td-mgr-row'>
          <div class='td-mgr-row-head'>
            <div class='td-mgr-row-left' style='align-items:center;'>
              <span class='td-mgr-row-title'>${escapeHtml(cb.name)}${cb.alias ? ` (${escapeHtml(cb.alias)})` : ''}</span>
              <span class='td-mode-tag multi'>${(cb.refs || []).length} 项联动</span>
            </div>
            <div class='td-mgr-row-actions'>
              <button type='button' class='td-btn sm icon-only' data-action='gt-combo-edit' data-combo-id='${escapeHtml(cb.id)}'>${ICONS.edit}</button>
              <button type='button' class='td-btn sm icon-only danger' data-action='gt-combo-del' data-combo-id='${escapeHtml(cb.id)}'>${ICONS.trash}</button>
            </div>
          </div>
          <div class='td-mgr-row-sub'>${(cb.refs || []).map((r) => escapeHtml(r.name || r.id || r.uid || r.key)).join(' · ')}</div>
        </div>`).join('');

  selectLayerEl.innerHTML = `
    <div class='td-modal td-modal-tall'>
      <div class='td-modal-head'>
        <div class='td-modal-title'>${ICONS.link} 复合虚拟开关 · ${escapeHtml(group.name)}</div>
        <button type='button' class='td-icon-btn' data-action='close-select-popup'>${ICONS.close}</button>
      </div>
      <div class='td-modal-body' style='gap:9px;'>
        <button type='button' class='td-btn primary' data-action='gt-combo-new' style='width:100%;'>${ICONS.plus} 新建复合开关</button>
        <div style='display:flex;flex-direction:column;gap:7px;'>${listHtml}</div>
      </div>
      <div class='td-modal-foot'><button type='button' class='td-btn' data-action='close-select-popup'>关闭</button></div>
    </div>`;
  uiCtx.syncOverlayBounds();
}

function getSmartDraftsByMode(mode) {
  if (mode === 'preset') return buildSmartGroupsFromPreset();
  if (mode === 'script') return buildSmartGroupsFromScripts();
  if (mode === 'worldbook') return buildSmartGroupsFromWorldbooks();
  if (mode === 'regex') return buildSmartGroupsFromRegex();
  return [];
}

const AI_GROUP_TPLS = [
  { id: 'func', label: '功能分类', text: '按破限/核心规则/文风/字数/视角/功能/状态栏等分类；互斥切换类设 single+segmented，高频开关设 multi+chips，其余用 list。' },
  { id: 'compact', label: '极简常用', text: '精简控制在 4~6 个分组以内，优先把常用开关合并成清爽的矩阵按钮墙，适合手机端快速切换。' },
  { id: 'all', label: '全量整理', text: '尽可能将全部条目合理归类（跳过纯装饰分隔行），并为每组补上简短中文备注说明用途。' },
];

function collectAiGroupCandidateItems(sourcesSet, includeSummary) {
  const out = [];
  const pushItem = (it, type) => {
    if (!it || !it.key || !it.ref) return;
    let brief = '';
    if (includeSummary) {
      if (typeof it.raw?.content === 'string') brief = it.raw.content.replace(/\s+/g, ' ').trim().slice(0, 80);
      else if (Array.isArray(it.raw?.strategy?.keys)) brief = it.raw.strategy.keys.join(',').slice(0, 80);
    }
    out.push({ key: it.key, ref: it.ref, type, name: it.name || it.key, enabled: !!it.enabled, folder: it.folder || '', brief });
  };
  if (sourcesSet.has('preset')) (state.catalog.preset || []).forEach((it) => pushItem(it, 'preset'));
  if (sourcesSet.has('worldbook')) (state.catalog.worldbook.groups || []).forEach((g) => (g.items || []).forEach((it) => pushItem(it, 'worldbook')));
  if (sourcesSet.has('script')) (state.catalog.script || []).forEach((g) => (g.items || []).forEach((it) => pushItem(it, 'script')));
  if (sourcesSet.has('regex')) (state.catalog.regex || []).forEach((g) => (g.items || []).forEach((it) => pushItem(it, 'regex')));
  return out;
}

function renderSmartBuildPopup(sp, selectLayerEl) {
  const mode = sp.mode || 'preset';
  const activeJob = state.groupAiJob || null;
  if (mode === 'ai' && activeJob) {
    sp.aiLoading = !!activeJob.loading;
    if (activeJob.startedAt) sp.startedAt = activeJob.startedAt;
    if (!sp.aiDrafts && Array.isArray(activeJob.drafts) && activeJob.drafts.length > 0) {
      sp.aiDrafts = activeJob.drafts;
      sp.aiSummary = activeJob.summary || '';
      sp.aiUnassigned = activeJob.unassignedCount || 0;
      sp.aiAliasMap = activeJob.aliasMap || null;
      if (sp.aiApplyAliases === undefined) sp.aiApplyAliases = true;
      sp.selectedIds = new Set(activeJob.drafts.map((d) => d.id));
    }
    if (activeJob.error && !sp.aiError) sp.aiError = activeJob.error;
  }

  const tabsHtml = `
    <div class='td-source-tabs cols-5'>
      ${[['ai', 'AI 规划'], ['preset', '预设分段'], ['script', '脚本目录'], ['worldbook', '世界书'], ['regex', '正则']].map(([m, lb]) => (
        `<button type='button' class='td-source-tab ${mode === m ? 'active' : ''}' data-action='gt-sb-mode' data-mode='${m}'>${lb}</button>`
      )).join('')}
    </div>`;

  if (mode === 'ai') {
    sp.aiSources = sp.aiSources instanceof Set ? sp.aiSources : new Set(['preset']);
    const cfg = state.store.settings.aiEditConfig || (state.store.settings.aiEditConfig = { proxyPreset: '', jailbreakPreset: '', model: '' });
    const customApis = getCustomApiList();
    const rawTarget = String(cfg.proxyPreset || '');
    const selectedApi = rawTarget.startsWith(CUSTOM_API_PREFIX) ? getCustomApiById(rawTarget.slice(CUSTOM_API_PREFIX.length)) : null;
    const isCustom = !!selectedApi;
    const apiOpts = [
      `<option value='' ${!isCustom ? 'selected' : ''}>跟随酒馆当前连接</option>`,
      ...customApis.map((api) => {
        const val = `${CUSTOM_API_PREFIX}${api.id}`;
        const suf = api.keyStorage === 'session' ? ' (临时)' : (isApiSecretsLocked() ? ' [已锁定]' : '');
        return `<option value='${escapeHtml(val)}' ${val === rawTarget ? 'selected' : ''}>${escapeHtml(api.name + suf)}</option>`;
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
    const candCount = collectAiGroupCandidateItems(sp.aiSources, false).length;
    const drafts = Array.isArray(sp.aiDrafts) ? sp.aiDrafts : [];
    sp.selectedIds = sp.selectedIds instanceof Set ? sp.selectedIds : new Set(drafts.map((d) => d.id));
    const layoutName = { list: '列表', chips: '矩阵', segmented: '分段' };
    const aliasCnt = sp.aiAliasMap ? Object.keys(sp.aiAliasMap).length : 0;

    const draftsHtml = drafts.length === 0
      ? `<div class='td-group-empty' style='flex-direction:column;gap:4px;'><span>配置偏好后点击「AI 智能规划」，将自动在后台生成分组草稿（关闭弹窗不中断）。</span></div>`
      : `
        ${sp.aiSummary ? `<div class='td-ai-note-box'><div class='td-ai-note-text'><span class='td-ai-note-label'>规划说明：</span>${escapeHtml(sp.aiSummary)}${sp.aiUnassigned > 0 ? `（另有 ${sp.aiUnassigned} 项未归组）` : ''}</div></div>` : ''}
        ${aliasCnt > 0 ? `<label class='td-regex-chk' style='font-size:12px;padding:4px 6px;border-radius:8px;background:var(--td-accent-soft);'><input type='checkbox' class='td-checkbox sm' data-action='gt-ai-toggle-apply-aliases' ${sp.aiApplyAliases !== false ? 'checked' : ''} />同时保存 AI 生成的 ${aliasCnt} 个条目短别名</label>` : ''}
        ${drafts.map((g) => {
          const checked = sp.selectedIds.has(g.id);
          const colorDot = g.meta?.color ? `<span class='td-scene-dot lg' style='background:${escapeHtml(g.meta.color)};'></span>` : '';
          return `
            <div class='td-picker-row ${checked ? 'checked' : ''}' style='align-items:flex-start;padding:8px 10px;'>
              <div class='td-picker-left' style='align-items:flex-start;'>
                <input type='checkbox' class='td-checkbox' data-action='gt-sb-toggle' data-draft-id='${escapeHtml(g.id)}' ${checked ? 'checked' : ''} style='margin-top:2px;' />
                <div style='display:flex;flex-direction:column;gap:3px;min-width:0;flex:1;'>
                  <div style='display:flex;align-items:center;gap:5px;flex-wrap:wrap;'>
                    ${colorDot}
                    <span class='td-item-name' style='font-weight:700;'>${escapeHtml(g.name)}</span>
                    <span class='td-mode-tag ${g.mode === 'single' ? 'single' : 'multi'}'>${g.mode === 'single' ? '单选' : '多选'}</span>
                    <span class='td-src-badge'>${layoutName[g.meta?.layout || 'list']}</span>
                    <span class='td-count-tag'>${(g.items || []).length} 项</span>
                  </div>
                  ${g.meta?.note ? `<div style='font-size:11px;color:var(--td-text-muted);line-height:1.35;'>${escapeHtml(g.meta.note)}</div>` : ''}
                </div>
              </div>
            </div>`;
        }).join('')}`;

    selectLayerEl.innerHTML = `
      <div class='td-modal td-modal-tall'>
        <div class='td-modal-head'>
          <div class='td-modal-title'>${ICONS.sparkles} 一键智能建组 · AI 规划</div>
          <button type='button' class='td-icon-btn' data-action='close-select-popup'>${ICONS.close}</button>
        </div>
        <div class='td-modal-body td-picker-body' style='gap:7px;'>
          ${tabsHtml}
          <div class='td-form-grid' style='gap:6px;flex-shrink:0;'>
            <select class='td-select' id='td-gt-ai-api-select'>${apiOpts}</select>
            <div style='display:flex;gap:5px;align-items:center;'>
              <select class='td-select' id='td-gt-ai-model-select' style='flex:1;min-width:0;'>${modelOpts}</select>
              <button type='button' class='td-btn xs' data-action='gt-ai-fetch-models' style='height:30px;flex-shrink:0;' ${state.aiFetchingModels ? 'disabled' : ''}>${state.aiFetchingModels ? '拉取中' : '拉取'}</button>
            </div>
          </div>
          <div style='display:flex;align-items:center;gap:6px;flex-wrap:wrap;flex-shrink:0;'>
            <span style='font-size:11.5px;color:var(--td-text-muted);font-weight:600;'>来源(${candCount}):</span>
            ${[['preset', '预设'], ['worldbook', '世界书'], ['script', '脚本'], ['regex', '正则']].map(([sk, lb]) => (
              `<label class='td-regex-chk' style='font-size:11.5px;'><input type='checkbox' class='td-checkbox sm' data-action='gt-ai-toggle-src' data-src='${sk}' ${sp.aiSources.has(sk) ? 'checked' : ''} />${lb}</label>`
            )).join('')}
            <label class='td-regex-chk' style='font-size:11.5px;margin-left:auto;' title='同时为归组条目生成 2~8 字中文短别名'><input type='checkbox' class='td-checkbox sm' data-action='gt-ai-toggle-gen-aliases' ${sp.aiGenAliases ? 'checked' : ''} />同时生成短别名</label>
            <label class='td-regex-chk' style='font-size:11.5px;' title='默认只发条目名称与类型，极省 Token；勾选后附带前80字摘要'><input type='checkbox' class='td-checkbox sm' data-action='gt-ai-toggle-brief' ${sp.aiIncludeSummary ? 'checked' : ''} />附摘要</label>
          </div>
          <div style='display:flex;gap:5px;flex-wrap:wrap;align-items:center;flex-shrink:0;'>
            ${AI_GROUP_TPLS.map((t) => `<button type='button' class='td-chip sm' data-action='gt-ai-fill-tpl' data-tpl='${t.id}'>${t.label}</button>`).join('')}
            <button type='button' class='td-btn sm ${sp.aiLoading ? 'danger' : 'warn'}' data-action='gt-ai-gen' style='margin-left:auto;' ${!sp.aiLoading && candCount === 0 ? 'disabled' : ''}>${sp.aiLoading ? `停止生成 (${aiSec}s)` : `${ICONS.sparkles} AI 智能规划`}</button>
          </div>
          <textarea class='td-textarea' id='td-gt-ai-instruction' placeholder='补充你的分组偏好（留空则按功能语义自动规划）...' style='min-height:54px;max-height:80px;font-size:12.5px;font-family:inherit;flex-shrink:0;'>${escapeHtml(sp.aiInstruction || '')}</textarea>
          ${sp.aiError ? `<div class='td-ai-error-bar' style='border-radius:9px;padding:5px 9px;'><span class='td-ai-error-msg' title='${escapeHtml(sp.aiError)}'>${escapeHtml(sp.aiError)}</span><button type='button' class='td-btn xs' data-action='gt-ai-clear-err'>关闭</button></div>` : ''}
          <div class='td-picker-list td-scroll'>${draftsHtml}</div>
        </div>
        <div class='td-modal-foot'>
          <span style='margin-right:auto;font-size:12px;color:var(--td-text-muted);' data-role='sb-sel-count'>已选 ${sp.selectedIds.size} 组</span>
          ${drafts.length > 0 ? `<button type='button' class='td-btn sm' data-action='gt-sb-apply-new-scheme' ${sp.selectedIds.size === 0 ? 'disabled' : ''}>建为新方案</button>` : ''}
          <button type='button' class='td-btn sm primary' data-action='gt-sb-apply' ${sp.selectedIds.size === 0 ? 'disabled' : ''}>追加到当前方案</button>
        </div>
      </div>`;
    uiCtx.syncOverlayBounds();
    return;
  }

  if (!Array.isArray(sp.drafts)) {
    sp.drafts = getSmartDraftsByMode(mode);
    sp.selectedIds = new Set(sp.drafts.map((d) => d.id));
  }
  const rowsHtml = sp.drafts.length === 0
    ? "<div class='td-group-empty'>当前来源未检测到可生成的条目</div>"
    : sp.drafts.map((g) => {
        const checked = sp.selectedIds.has(g.id);
        const childCnt = (g.children || []).length;
        const itemCnt = (g.items || []).length + (g.children || []).reduce((s, c) => s + (c.items || []).length, 0);
        return `
          <div class='td-picker-row ${checked ? 'checked' : ''}'>
            <div class='td-picker-left'>
              <input type='checkbox' class='td-checkbox' data-action='gt-sb-toggle' data-draft-id='${escapeHtml(g.id)}' ${checked ? 'checked' : ''} />
              <span class='td-item-name'>${escapeHtml(g.name)}</span>
              <span class='td-count-tag'>${childCnt > 0 ? `${childCnt} 子组 · ` : ''}${itemCnt} 项</span>
            </div>
          </div>`;
      }).join('');

  selectLayerEl.innerHTML = `
    <div class='td-modal td-modal-tall'>
      <div class='td-modal-head'>
        <div class='td-modal-title'>${ICONS.layers} 一键智能建组</div>
        <button type='button' class='td-icon-btn' data-action='close-select-popup'>${ICONS.close}</button>
      </div>
      <div class='td-modal-body td-picker-body' style='gap:8px;'>
        ${tabsHtml}
        <div style='display:flex;align-items:center;justify-content:space-between;gap:6px;flex-wrap:wrap;font-size:12px;color:var(--td-text-muted);'>
          <span>${mode === 'preset' ? `按当前 ${getDividerRules().filter((r) => r.enabled).length} 条分隔规则拆分（命中 ${countPresetDividerMatches()} 条分隔条目）。` : '按现有目录/作用域直接生成对应分组结构。'}</span>
          ${mode === 'preset' ? `<button type='button' class='td-btn xs' data-action='gt-open-divider-rules'>${ICONS.settings} 管理分隔规则</button>` : ''}
        </div>
        <div class='td-picker-list td-scroll'>${rowsHtml}</div>
      </div>
      <div class='td-modal-foot'>
        <span style='margin-right:auto;font-size:12px;color:var(--td-text-muted);' data-role='sb-sel-count'>已选 ${sp.selectedIds.size} 组</span>
        <button type='button' class='td-btn' data-action='close-select-popup'>取消</button>
        <button type='button' class='td-btn primary' data-action='gt-sb-apply' ${sp.selectedIds.size === 0 ? 'disabled' : ''}>生成所选分组</button>
      </div>
    </div>`;
  uiCtx.syncOverlayBounds();
}

function renderDividerRulesPopup(sp, selectLayerEl) {
  if (!Array.isArray(sp.rules)) sp.rules = getDividerRules();
  const typeLabels = { prefix: '开头', contains: '包含', regex: '正则' };
  const hitCount = countPresetDividerMatches(sp.rules);
  const rowsHtml = sp.rules.length === 0
    ? "<div class='td-group-empty'>暂无规则，请添加规则或恢复默认。</div>"
    : sp.rules.map((r) => `
        <div class='td-mgr-row' style='padding:7px 9px;gap:4px;'>
          <div class='td-mgr-row-head' style='align-items:center;'>
            <div class='td-mgr-row-left' style='align-items:center;gap:6px;'>
              <input type='checkbox' class='td-checkbox sm' data-action='gt-dr-toggle' data-rule-id='${escapeHtml(r.id)}' ${r.enabled ? 'checked' : ''} />
              <span class='td-src-badge'>${typeLabels[r.type] || r.type}</span>
              <span class='td-mgr-row-title' style='font-size:12.5px;' title='${escapeHtml(r.pattern)}'>${escapeHtml(r.label || r.pattern)}</span>
            </div>
            <button type='button' class='td-btn xs danger icon-only' data-action='gt-dr-del' data-rule-id='${escapeHtml(r.id)}' title='删除规则'>${ICONS.trash}</button>
          </div>
          <div style='font-size:11px;color:var(--td-text-dim);font-family:ui-monospace,monospace;word-break:break-all;padding-left:22px;'>${escapeHtml(r.pattern)}</div>
        </div>`).join('');

  selectLayerEl.innerHTML = `
    <div class='td-modal td-modal-tall'>
      <div class='td-modal-head'>
        <div class='td-modal-title'>${ICONS.settings} 分隔条目识别规则</div>
        <button type='button' class='td-icon-btn' data-action='gt-dr-back' title='返回'>${ICONS.close}</button>
      </div>
      <div class='td-modal-body td-picker-body' style='gap:8px;'>
        <div style='display:flex;align-items:center;justify-content:space-between;gap:6px;font-size:12px;color:var(--td-text-muted);flex-shrink:0;'>
          <span data-role='dr-hit-count'>当前预设命中 <strong>${hitCount}</strong> 条分隔条目</span>
          <button type='button' class='td-btn xs warn' data-action='gt-dr-reset'>恢复默认</button>
        </div>
        <div class='td-storage-card' style='gap:6px;padding:8px 9px;flex-shrink:0;'>
          <div class='td-form-grid' style='gap:6px;'>
            <select class='td-select' id='td-dr-type'>
              <option value='prefix'>开头匹配（前缀）</option>
              <option value='contains'>名称包含</option>
              <option value='regex'>正则表达式</option>
            </select>
            <input type='text' class='td-input' id='td-dr-pattern' placeholder='规则内容，如：>> 或 ^第.+章' style='height:30px;font-size:12.5px;' />
          </div>
          <div style='display:flex;gap:6px;align-items:center;'>
            <input type='text' class='td-input' id='td-dr-label' placeholder='规则备注名（可选）' style='height:30px;font-size:12px;flex:1;' />
            <button type='button' class='td-btn sm primary' data-action='gt-dr-add'>${ICONS.plus} 添加</button>
          </div>
        </div>
        <div class='td-picker-list td-scroll'>${rowsHtml}</div>
      </div>
      <div class='td-modal-foot'>
        <button type='button' class='td-btn' data-action='gt-dr-back'>返回</button>
        <button type='button' class='td-btn primary' data-action='gt-dr-save'>${ICONS.save} 保存并重扫</button>
      </div>
    </div>`;
  uiCtx.syncOverlayBounds();
}

function renderLockManagerPopup(sp, selectLayerEl) {
  const activeScheme = getActiveScheme();
  const found = findGroupNode(activeScheme.groups, sp.groupId);
  const group = found?.group;
  if (!group) { state.selectPopup = null; uiCtx.renderSelectPopup(); return; }
  const effRefs = getGroupEffectiveRefs(group);
  if (!(sp.selectedKeys instanceof Set)) {
    sp.selectedKeys = new Set(effRefs.filter((r) => isItemLockedInGroup(group, r.key)).map((r) => r.key));
  }
  const rowsHtml = effRefs.length === 0
    ? "<div class='td-group-empty'>该分组暂无条目</div>"
    : effRefs.map(({ ref, key, isRule }) => {
        const st = resolveGroupItemStatus(ref, activeScheme);
        const name = st.entry ? st.entry.name : String(ref.name || ref.id || ref.uid || key);
        const checked = sp.selectedKeys.has(key);
        return `
          <div class='td-picker-row ${checked ? 'checked' : ''}' style='min-height:40px;padding:7px 10px;'>
            <div class='td-picker-left'>
              <input type='checkbox' class='td-checkbox' data-action='gt-lock-toggle-cb' data-item-key='${escapeHtml(key)}' ${checked ? 'checked' : ''} />
              <span class='td-item-name' title='${escapeHtml(name)}'>${escapeHtml(name)}</span>
              ${isRule ? "<span class='td-src-badge is-rule'>规则</span>" : ''}
              ${st.entry?.enabled ? "<span class='td-mode-tag multi'>启用</span>" : ''}
            </div>
          </div>`;
      }).join('');

  selectLayerEl.innerHTML = `
    <div class='td-modal td-modal-tall'>
      <div class='td-modal-head'>
        <div class='td-modal-title'>🔒 批量锁定 · ${escapeHtml(group.name)}</div>
        <button type='button' class='td-icon-btn' data-action='close-select-popup'>${ICONS.close}</button>
      </div>
      <div class='td-modal-body td-picker-body' style='gap:8px;'>
        <div style='font-size:12px;color:var(--td-text-muted);line-height:1.45;'>勾选的条目将锁定防误关：一键全关、子组互斥与场景切换均会自动跳过它们（仅点击复选框切换）。</div>
        <div class='td-filter-bar'>
          <button type='button' class='td-chip sm' data-action='gt-lock-batch' data-mode='all'>全选</button>
          <button type='button' class='td-chip sm' data-action='gt-lock-batch' data-mode='none'>全不选</button>
          <button type='button' class='td-chip sm' data-action='gt-lock-batch' data-mode='enabled'>仅锁已启用</button>
          <button type='button' class='td-chip sm' data-action='gt-lock-batch' data-mode='invert'>反选</button>
        </div>
        <div class='td-picker-list td-scroll'>${rowsHtml}</div>
      </div>
      <div class='td-modal-foot'>
        <span style='margin-right:auto;font-size:12px;color:var(--td-text-muted);' data-role='lock-sel-count'>已锁定 ${sp.selectedKeys.size}/${effRefs.length} 项</span>
        <button type='button' class='td-btn' data-action='close-select-popup'>取消</button>
        <button type='button' class='td-btn primary' data-action='gt-lock-save'>${ICONS.save} 保存锁定</button>
      </div>
    </div>`;
  uiCtx.syncOverlayBounds();
}

function renderIssueCenterPopup(sp, selectLayerEl) {
  const issues = scanSchemeIssues(getActiveScheme());
  const exactCount = issues.filter((it) => it.kind === 'missing' && it.suggestions[0]?.score >= 95).length;
  const rowsHtml = issues.length === 0
    ? "<div class='td-group-empty'>所有分组条目均已正常匹配！</div>"
    : issues.map((it) => {
        const name = it.ref?.name || it.ref?.id || it.ref?.uid || it.itemKey;
        const suggBtns = (it.suggestions || []).map((s) => (
          `<button type='button' class='td-chip sm' data-action='gt-rebind-item' data-group-id='${escapeHtml(it.groupId)}' data-old-key='${escapeHtml(it.itemKey)}' data-new-key='${escapeHtml(s.item.key)}' title='匹配度 ${s.score}%'>重绑 → ${escapeHtml(s.item.name)}</button>`
        )).join('');
        return `
          <div class='td-mgr-row'>
            <div class='td-mgr-row-head'>
              <div class='td-mgr-row-left' style='flex-direction:column;gap:2px;'>
                <div style='display:flex;align-items:center;gap:6px;flex-wrap:wrap;'>
                  <span class='td-mode-tag ${it.kind === 'blocked' ? 'single' : 'del'}'>${it.kind === 'blocked' ? '跨源' : '失联'}</span>
                  <span class='td-mgr-row-title' style='white-space:normal;'>${escapeHtml(name)}</span>
                </div>
                <span style='font-size:11px;color:var(--td-text-muted);'>分组：${escapeHtml(it.groupName)} · ${escapeHtml(it.reason)}</span>
              </div>
              <button type='button' class='td-btn sm danger icon-only' data-action='gt-clean-one-issue' data-group-id='${escapeHtml(it.groupId)}' data-item-key='${escapeHtml(it.itemKey)}' title='移出'>${ICONS.trash}</button>
            </div>
            ${suggBtns ? `<div style='display:flex;flex-wrap:wrap;gap:5px;'>${suggBtns}</div>` : ''}
          </div>`;
      }).join('');

  selectLayerEl.innerHTML = `
    <div class='td-modal td-modal-tall'>
      <div class='td-modal-head'>
        <div class='td-modal-title'>${ICONS.replace} 分组条目健康诊断 (${issues.length})</div>
        <button type='button' class='td-icon-btn' data-action='close-select-popup'>${ICONS.close}</button>
      </div>
      <div class='td-modal-body' style='gap:8px;'>
        ${issues.length > 0 ? `
          <div class='td-dual-btn-row'>
            <button type='button' class='td-btn sm primary' data-action='gt-auto-rebind-exact' ${exactCount === 0 ? 'disabled' : ''}>一键重绑同名项 (${exactCount})</button>
            <button type='button' class='td-btn sm danger' data-action='gt-clean-all-issues'>清理全部异常 (${issues.length})</button>
          </div>` : ''}
        <div style='display:flex;flex-direction:column;gap:7px;'>${rowsHtml}</div>
      </div>
      <div class='td-modal-foot'><button type='button' class='td-btn' data-action='close-select-popup'>关闭</button></div>
    </div>`;
  uiCtx.syncOverlayBounds();
}

function renderCrossSchemePopup(sp, selectLayerEl) {
  const activeScheme = getActiveScheme();
  const found = findGroupNode(activeScheme.groups, sp.groupId);
  if (!found) { state.selectPopup = null; uiCtx.renderSelectPopup(); return; }
  const opts = ensureSchemesPool().map((s) => (
    `<option value='${escapeHtml(s.id)}' ${s.id === (sp.targetSchemeId || activeScheme.id) ? 'selected' : ''}>${escapeHtml(s.name)}${s.id === activeScheme.id ? '（当前）' : ''}</option>`
  )).join('');
  selectLayerEl.innerHTML = `
    <div class='td-modal td-modal-sm'>
      <div class='td-modal-head'>
        <div class='td-modal-title'>复制/移动分组 · ${escapeHtml(found.group.name)}</div>
        <button type='button' class='td-icon-btn' data-action='close-select-popup'>${ICONS.close}</button>
      </div>
      <div class='td-modal-body' style='gap:9px;'>
        <div class='td-field'><label class='td-label'>目标方案</label><select class='td-select' id='td-gt-target-scheme'>${opts}</select></div>
        <div class='td-dual-btn-row'>
          <button type='button' class='td-btn primary' data-action='gt-cross-scheme-do' data-mode='copy'>${ICONS.copy} 复制到目标</button>
          <button type='button' class='td-btn warn' data-action='gt-cross-scheme-do' data-mode='move'>${ICONS.move} 移动到目标</button>
        </div>
      </div>
      <div class='td-modal-foot'><button type='button' class='td-btn' data-action='close-select-popup'>取消</button></div>
    </div>`;
  uiCtx.syncOverlayBounds();
}

function renderItemMoveCopyPopup(sp, selectLayerEl) {
  const flat = collectFlatGroups(getActiveScheme().groups);
  const opts = flat.map((g) => (
    `<option value='${escapeHtml(g.id)}' ${g.id === sp.targetGroupId ? 'selected' : ''}>${'  '.repeat(g.depth)}${escapeHtml(g.name)}${g.id === sp.sourceGroupId ? '（当前）' : ''}</option>`
  )).join('');
  selectLayerEl.innerHTML = `
    <div class='td-modal td-modal-sm'>
      <div class='td-modal-head'>
        <div class='td-modal-title'>添加/移动条目 · ${escapeHtml(sp.itemName || sp.itemKey)}</div>
        <button type='button' class='td-icon-btn' data-action='close-select-popup'>${ICONS.close}</button>
      </div>
      <div class='td-modal-body' style='gap:9px;'>
        <div class='td-field'><label class='td-label'>目标分组</label><select class='td-select' id='td-gt-target-group'>${opts}</select></div>
        <div class='td-dual-btn-row'>
          <button type='button' class='td-btn primary' data-action='gt-item-mc-do' data-mode='copy'>${ICONS.copy} 复制到该组</button>
          <button type='button' class='td-btn warn' data-action='gt-item-mc-do' data-mode='move'>${ICONS.move} 移动到该组</button>
        </div>
      </div>
      <div class='td-modal-foot'><button type='button' class='td-btn' data-action='close-select-popup'>取消</button></div>
    </div>`;
  uiCtx.syncOverlayBounds();
}

function renderSortPopup(sp, selectLayerEl) {
  const found = findGroupNode(getActiveScheme().groups, sp.groupId);
  if (!found) { state.selectPopup = null; uiCtx.renderSelectPopup(); return; }
  const opts = [
    ['catalog', '按原预设/目录顺序'],
    ['name', '按条目名称 A→Z'],
    ['enabled', '已启用置顶'],
    ['type', '按来源类型分组'],
  ];
  selectLayerEl.innerHTML = `
    <div class='td-modal td-modal-sm'>
      <div class='td-modal-head'>
        <div class='td-modal-title'>组内条目排序 · ${escapeHtml(found.group.name)}</div>
        <button type='button' class='td-icon-btn' data-action='close-select-popup'>${ICONS.close}</button>
      </div>
      <div class='td-modal-body' style='gap:6px;'>
        ${opts.map(([m, label]) => `<button type='button' class='td-select-option' data-action='gt-sort-do' data-mode='${m}'><div class='td-select-option-left'><span class='td-select-option-name'>${label}</span></div></button>`).join('')}
      </div>
      <div class='td-modal-foot'><button type='button' class='td-btn' data-action='close-select-popup'>取消</button></div>
    </div>`;
  uiCtx.syncOverlayBounds();
}

function renderGroupIoPopup(sp, selectLayerEl) {
  const group = sp.groupId ? findGroupNode(getActiveScheme().groups, sp.groupId)?.group : null;
  selectLayerEl.innerHTML = `
    <div class='td-modal td-modal-sm'>
      <div class='td-modal-head'>
        <div class='td-modal-title'>${ICONS.download} ${group ? `导出分组 · ${escapeHtml(group.name)}` : '分组 / 方案导入导出'}</div>
        <button type='button' class='td-icon-btn' data-action='close-select-popup'>${ICONS.close}</button>
      </div>
      <div class='td-modal-body' style='gap:9px;'>
        <div class='td-dual-btn-row'>
          ${group
            ? `<button type='button' class='td-btn sm primary' data-action='gt-io-export' data-kind='group' data-group-id='${escapeHtml(group.id)}'>${ICONS.download} 导出本组 JSON</button>`
            : `<button type='button' class='td-btn sm primary' data-action='gt-io-export' data-kind='scheme'>${ICONS.download} 导出当前方案</button>`}
          <button type='button' class='td-btn sm' data-action='gt-io-copy' data-kind='${group ? 'group' : 'scheme'}' ${group ? `data-group-id='${escapeHtml(group.id)}'` : ''}>${ICONS.copy} 复制 JSON</button>
        </div>
        <div class='td-field'>
          <div style='display:flex;align-items:center;justify-content:space-between;gap:6px;'>
            <label class='td-label'>粘贴或选择 JSON 文件导入</label>
            <button type='button' class='td-btn xs' data-action='gt-io-pick-file'>${ICONS.upload} 选择文件</button>
            <input type='file' id='td-gt-io-file' accept='.json,application/json' style='display:none;' />
          </div>
          <textarea class='td-textarea' id='td-gt-io-text' placeholder='{"app":"TavernDeckGroup", ...}' style='min-height:110px;font-size:12px;'></textarea>
        </div>
        <div class='td-dual-btn-row'>
          <button type='button' class='td-btn sm' data-action='gt-io-import' data-mode='append'>${ICONS.upload} 追加到当前方案</button>
          <button type='button' class='td-btn sm primary' data-action='gt-io-import' data-mode='newScheme'>${ICONS.plus} 导入为新方案</button>
        </div>
      </div>
      <div class='td-modal-foot'><button type='button' class='td-btn' data-action='close-select-popup'>关闭</button></div>
    </div>`;
  uiCtx.syncOverlayBounds();
}

export const groupToolsUiModule = {
  renderSelectPopup(sp, selectLayerEl) {
    if (sp.type === 'groupSceneManager') { renderSceneManagerPopup(sp, selectLayerEl); return true; }
    if (sp.type === 'groupComboManager') { renderComboManagerPopup(sp, selectLayerEl); return true; }
    if (sp.type === 'groupSmartBuild') { renderSmartBuildPopup(sp, selectLayerEl); return true; }
    if (sp.type === 'groupIssueCenter') { renderIssueCenterPopup(sp, selectLayerEl); return true; }
    if (sp.type === 'groupCrossScheme') { renderCrossSchemePopup(sp, selectLayerEl); return true; }
    if (sp.type === 'groupItemMoveCopy') { renderItemMoveCopyPopup(sp, selectLayerEl); return true; }
    if (sp.type === 'groupSortMenu') { renderSortPopup(sp, selectLayerEl); return true; }
    if (sp.type === 'groupIoModal') { renderGroupIoPopup(sp, selectLayerEl); return true; }
    if (sp.type === 'groupLockManager') { renderLockManagerPopup(sp, selectLayerEl); return true; }
    if (sp.type === 'groupDividerRules') { renderDividerRulesPopup(sp, selectLayerEl); return true; }
    return false;
  },

  handleClick(e, actionEl, action) {
    if (!action.startsWith('gt-')) return false;
    e.stopPropagation();
    const sp = state.selectPopup;
    const selectLayerEl = uiCtx.getSelectLayer();

    if (action === 'gt-toggle-quickbar') {
      const gp = ensureGroupPanelSettings();
      gp.showQuickBar = gp.showQuickBar === false;
      saveStore(state.store);
      uiCtx.renderMain();
      return true;
    }
    if (action === 'gt-toggle-use-alias') {
      const gp = ensureGroupPanelSettings();
      gp.useAliasInMain = !gp.useAliasInMain;
      saveStore(state.store);
      uiCtx.renderMain();
      return true;
    }
    if (action === 'gt-cycle-chip-cols') {
      const gp = ensureGroupPanelSettings();
      const order = ['auto', '2', '3'];
      gp.chipCols = order[(order.indexOf(String(gp.chipCols || 'auto')) + 1) % order.length];
      saveStore(state.store);
      uiCtx.renderMain();
      return true;
    }
    if (action === 'gt-clear-global-search') { state.groupPanelSearch = ''; uiCtx.renderMain(); return true; }
    if (action === 'gt-reset-global-filter') { state.groupPanelSearch = ''; state.groupPanelFilter = 'all'; uiCtx.renderMain(); return true; }
    if (action === 'gt-set-filter') { state.groupPanelFilter = actionEl.getAttribute('data-filter') || 'all'; uiCtx.renderMain(); return true; }
    if (action === 'gt-undo-toggle') {
      withBtnLoading(actionEl, () => undoLastToggleMutation().then(() => {
        uiCtx.syncEntryStatesUI();
        if (state.liteOpen) uiCtx.syncLiteEntryStatesUI();
        if (state.panelOpen) uiCtx.renderMain();
      }));
      return true;
    }
    if (action === 'gt-toggle-all-collapse') {
      const nextCollapsed = actionEl.getAttribute('data-collapse') === '1';
      setAllGroupsCollapsed(nextCollapsed);
      uiCtx.renderMainBodyOnly();
      const btn = uiCtx.getPanelMainEl()?.querySelector("[data-role='gt-collapse-toggle-btn']");
      if (btn) {
        btn.setAttribute('data-collapse', nextCollapsed ? '0' : '1');
        btn.title = nextCollapsed ? '全部展开' : '全部折叠';
        btn.innerHTML = nextCollapsed ? ICONS.maximize : ICONS.minimize;
      }
      return true;
    }
    if (action === 'gt-open-scenes') {
      state.selectPopup = { type: 'groupSceneManager', groupId: actionEl.getAttribute('data-group-id') || null, editing: null };
      uiCtx.renderSelectPopup();
      return true;
    }
    if (action === 'gt-open-combos') {
      state.selectPopup = { type: 'groupComboManager', groupId: actionEl.getAttribute('data-group-id'), editing: null, source: 'preset', query: '' };
      uiCtx.renderSelectPopup();
      return true;
    }
    if (action === 'gt-open-smart-build') {
      withBtnLoading(actionEl, () => refreshAllCatalogs().then(() => {
        const hasAiJob = !!state.groupAiJob && (state.groupAiJob.loading || (state.groupAiJob.drafts?.length > 0));
        const mode = hasAiJob ? 'ai' : 'preset';
        const drafts = mode === 'ai' ? [] : getSmartDraftsByMode('preset');
        state.selectPopup = {
          type: 'groupSmartBuild',
          mode,
          drafts,
          selectedIds: new Set(mode === 'ai' ? (state.groupAiJob?.drafts || []).map((d) => d.id) : drafts.map((d) => d.id)),
          aiSources: new Set(['preset']),
          aiIncludeSummary: false,
          aiGenAliases: false,
          aiApplyAliases: true,
          aiAliasMap: null,
          aiInstruction: '',
          aiDrafts: null,
          aiSummary: '',
          aiUnassigned: 0,
          aiError: '',
          aiLoading: !!state.groupAiJob?.loading,
        };
        uiCtx.renderSelectPopup();
      }));
      return true;
    }
    if (action === 'gt-open-divider-rules' && sp?.type === 'groupSmartBuild') {
      state.selectPopup = { type: 'groupDividerRules', rules: getDividerRules(), returnPopup: sp };
      uiCtx.renderSelectPopup();
      return true;
    }
    if (action === 'gt-dr-back' && sp?.type === 'groupDividerRules') {
      state.selectPopup = sp.returnPopup || null;
      uiCtx.renderSelectPopup();
      return true;
    }
    if (action === 'gt-dr-toggle' && sp?.type === 'groupDividerRules') {
      const r = (sp.rules || []).find((x) => x.id === actionEl.getAttribute('data-rule-id'));
      if (r) { r.enabled = !!actionEl.checked; }
      const hitEl = selectLayerEl?.querySelector("[data-role='dr-hit-count'] strong");
      if (hitEl) hitEl.textContent = String(countPresetDividerMatches(sp.rules));
      return true;
    }
    if (action === 'gt-dr-del' && sp?.type === 'groupDividerRules') {
      sp.rules = (sp.rules || []).filter((x) => x.id !== actionEl.getAttribute('data-rule-id'));
      uiCtx.renderSelectPopup();
      return true;
    }
    if (action === 'gt-dr-add' && sp?.type === 'groupDividerRules') {
      const type = selectLayerEl?.querySelector('#td-dr-type')?.value || 'prefix';
      const pattern = (selectLayerEl?.querySelector('#td-dr-pattern')?.value || '').trim();
      const label = (selectLayerEl?.querySelector('#td-dr-label')?.value || '').trim();
      if (!pattern) { notify('warning', '请输入规则匹配内容'); return true; }
      if (type === 'regex') {
        try { new RegExp(pattern); } catch (err) { notify('error', `正则表达式无效: ${err.message}`); return true; }
      }
      sp.rules = sp.rules || [];
      sp.rules.push({ id: genId(), enabled: true, type, pattern, label: label || pattern });
      uiCtx.renderSelectPopup();
      return true;
    }
    if (action === 'gt-dr-reset' && sp?.type === 'groupDividerRules') {
      resetDividerRules();
      sp.rules = getDividerRules();
      uiCtx.renderSelectPopup();
      notify('info', '已恢复默认分隔规则');
      return true;
    }
    if (action === 'gt-dr-save' && sp?.type === 'groupDividerRules') {
      saveDividerRules(sp.rules || []);
      const back = sp.returnPopup;
      if (back) {
        back.mode = 'preset';
        back.drafts = buildSmartGroupsFromPreset();
        back.selectedIds = new Set(back.drafts.map((d) => d.id));
        state.selectPopup = back;
      } else state.selectPopup = null;
      uiCtx.renderSelectPopup();
      notify('success', '已保存分隔规则并重新扫描预设');
      return true;
    }
    if (action === 'gt-open-locks') {
      const gid = actionEl.getAttribute('data-group-id');
      if (!gid) return true;
      state.selectPopup = { type: 'groupLockManager', groupId: gid, selectedKeys: null };
      uiCtx.renderSelectPopup();
      return true;
    }
    if (action === 'gt-lock-toggle-cb' && sp?.type === 'groupLockManager') {
      const k = actionEl.getAttribute('data-item-key');
      if (!k || !(sp.selectedKeys instanceof Set)) return true;
      const checked = !sp.selectedKeys.has(k);
      if (checked) sp.selectedKeys.add(k);
      else sp.selectedKeys.delete(k);
      actionEl.checked = checked;
      actionEl.closest('.td-picker-row')?.classList.toggle('checked', checked);
      const total = findGroupNode(getActiveScheme().groups, sp.groupId)?.group;
      const effLen = total ? getGroupEffectiveRefs(total).length : 0;
      const cntEl = selectLayerEl?.querySelector("[data-role='lock-sel-count']");
      if (cntEl) cntEl.textContent = `已锁定 ${sp.selectedKeys.size}/${effLen} 项`;
      return true;
    }
    if (action === 'gt-lock-batch' && sp?.type === 'groupLockManager') {
      const activeScheme = getActiveScheme();
      const group = findGroupNode(activeScheme.groups, sp.groupId)?.group;
      if (!group) return true;
      const effRefs = getGroupEffectiveRefs(group);
      const bm = actionEl.getAttribute('data-mode');
      const next = new Set();
      if (bm === 'all') effRefs.forEach((r) => next.add(r.key));
      else if (bm === 'enabled') effRefs.forEach((r) => { if (resolveGroupItemStatus(r.ref, activeScheme).entry?.enabled) next.add(r.key); });
      else if (bm === 'invert') effRefs.forEach((r) => { if (!sp.selectedKeys?.has(r.key)) next.add(r.key); });
      sp.selectedKeys = next;
      uiCtx.renderSelectPopup();
      return true;
    }
    if (action === 'gt-lock-save' && sp?.type === 'groupLockManager') {
      setGroupLockedKeys(sp.groupId, Array.from(sp.selectedKeys || []));
      const gid = sp.groupId;
      const cnt = (sp.selectedKeys || new Set()).size;
      state.selectPopup = null;
      uiCtx.renderSelectPopup();
      uiCtx.updateGroupItemsDom(gid);
      if (state.liteOpen) uiCtx.renderLitePanel();
      notify('success', cnt > 0 ? `已保存 ${cnt} 个锁定条目` : '已清空本组锁定条目');
      return true;
    }
    if (action === 'gt-open-issues') { state.selectPopup = { type: 'groupIssueCenter' }; uiCtx.renderSelectPopup(); return true; }
    if (action === 'gt-open-cross-scheme') {
      state.selectPopup = { type: 'groupCrossScheme', groupId: actionEl.getAttribute('data-group-id'), targetSchemeId: getActiveScheme().id };
      uiCtx.renderSelectPopup();
      return true;
    }
    if (action === 'gt-open-item-mc') {
      const gid = actionEl.getAttribute('data-group-id');
      const k = actionEl.getAttribute('data-item-key');
      const ref = (findGroupNode(getActiveScheme().groups, gid)?.group?.items || []).find((it) => (it.key || makeItemKey(it)) === k);
      if (!ref) return true;
      state.selectPopup = { type: 'groupItemMoveCopy', sourceGroupId: gid, targetGroupId: gid, itemKey: k, ref, itemName: ref.name || k };
      uiCtx.renderSelectPopup();
      return true;
    }
    if (action === 'gt-open-sort') {
      state.selectPopup = { type: 'groupSortMenu', groupId: actionEl.getAttribute('data-group-id') };
      uiCtx.renderSelectPopup();
      return true;
    }
    if (action === 'gt-open-io') {
      state.selectPopup = { type: 'groupIoModal', groupId: actionEl.getAttribute('data-group-id') || null };
      uiCtx.renderSelectPopup();
      return true;
    }
    if (action === 'gt-dup-group') {
      if (duplicateGroup(actionEl.getAttribute('data-group-id'))) { uiCtx.renderMainBodyOnly(); notify('success', '已复制分组'); }
      return true;
    }
    if (action === 'gt-apply-scene') {
      const sid = actionEl.getAttribute('data-scene-id');
      const gid = actionEl.getAttribute('data-group-id') || null;
      const scheme = getActiveScheme();
      const sc = (gid ? (findGroupNode(scheme.groups, gid)?.group?.meta?.scenes || []) : (scheme.scenes || [])).find((s) => s.id === sid);
      if (!sc) return true;
      const task = applySceneStates(sc, gid);
      uiCtx.syncEntryStatesUI();
      if (state.liteOpen) uiCtx.syncLiteEntryStatesUI();
      task.then(() => {
        uiCtx.syncEntryStatesUI();
        if (state.liteOpen) uiCtx.syncLiteEntryStatesUI();
        if (state.selectPopup?.type === 'groupSceneManager') uiCtx.renderSelectPopup();
        if (state.panelOpen) uiCtx.renderMain();
      });
      return true;
    }
    if (action === 'gt-scene-new' && sp?.type === 'groupSceneManager') { sp.editing = { id: null, name: '', color: '#6366f1' }; uiCtx.renderSelectPopup(); return true; }
    if (action === 'gt-scene-edit' && sp?.type === 'groupSceneManager') {
      const scheme = getActiveScheme();
      const sc = (sp.groupId ? (findGroupNode(scheme.groups, sp.groupId)?.group?.meta?.scenes || []) : (scheme.scenes || [])).find((x) => x.id === actionEl.getAttribute('data-scene-id'));
      if (sc) {
        sp.editing = { id: sc.id, name: sc.name, color: sc.color || '', states: sc.states, bindings: sc.bindings || null, updateStates: false };
        uiCtx.renderSelectPopup();
      }
      return true;
    }
    if (action === 'gt-scene-cancel-edit' && sp?.type === 'groupSceneManager') { sp.editing = null; uiCtx.renderSelectPopup(); return true; }
    if (action === 'gt-scene-pick-color' && sp?.type === 'groupSceneManager' && sp.editing) {
      const inp = selectLayerEl?.querySelector('#td-gt-scene-name');
      if (inp) sp.editing.name = inp.value;
      const updCb = selectLayerEl?.querySelector('#td-gt-scene-update-states');
      if (updCb) sp.editing.updateStates = !!updCb.checked;
      sp.editing.color = actionEl.getAttribute('data-color') || '';
      uiCtx.renderSelectPopup();
      return true;
    }
    if (action === 'gt-scene-save' && sp?.type === 'groupSceneManager' && sp.editing) {
      const name = (selectLayerEl?.querySelector('#td-gt-scene-name')?.value || sp.editing.name || '').trim();
      if (!name) { notify('warning', '请输入场景名称'); return true; }
      const updCb = selectLayerEl?.querySelector('#td-gt-scene-update-states');
      const shouldUpdateStates = !sp.editing.id || !!updCb?.checked || !!sp.editing.updateStates;
      const states = shouldUpdateStates ? captureStatesForScope(sp.groupId, true) : (sp.editing.states || {});
      if (Object.keys(states).length === 0) { notify('warning', '当前范围内没有可记录的有效条目'); return true; }
      const payload = {
        id: sp.editing.id || genId(),
        name,
        color: sp.editing.color || '',
        states,
        ...(sp.editing.bindings ? { bindings: sp.editing.bindings } : {}),
      };
      if (sp.groupId) saveGroupScene(sp.groupId, payload);
      else saveSchemeScene(payload);
      sp.editing = null;
      uiCtx.renderSelectPopup();
      if (state.panelOpen) uiCtx.renderMain();
      if (state.liteOpen) uiCtx.renderLitePanel();
      notify('success', shouldUpdateStates && updCb ? `已保存并更新场景「${name}」状态` : `已保存场景「${name}」`);
      return true;
    }
    if (action === 'gt-scene-overwrite' && sp?.type === 'groupSceneManager') {
      const scheme = getActiveScheme();
      const sc = (sp.groupId ? (findGroupNode(scheme.groups, sp.groupId)?.group?.meta?.scenes || []) : (scheme.scenes || [])).find((x) => x.id === actionEl.getAttribute('data-scene-id'));
      if (!sc) return true;
      const nextStates = captureStatesForScope(sp.groupId, true);
      confirmBySetting('saveAndApply', {
        title: '覆盖场景确认',
        message: `确定要用当前开关状态覆盖场景「${sc.name}」吗？（共 ${Object.keys(nextStates).length} 项）`,
        confirmText: '确认覆盖',
        onConfirm: () => {
          const payload = { ...sc, states: nextStates };
          if (sp.groupId) saveGroupScene(sp.groupId, payload);
          else saveSchemeScene(payload);
          uiCtx.renderSelectPopup();
          if (state.panelOpen) uiCtx.renderMain();
          notify('success', `已更新场景「${sc.name}」`);
        },
      });
      return true;
    }
    if (action === 'gt-scene-bind-cur' && sp?.type === 'groupSceneManager') {
      const sid = actionEl.getAttribute('data-scene-id');
      const kind = actionEl.getAttribute('data-kind') === 'chat' ? 'chat' : 'char';
      const ctx = getCurrentChatSceneContext();
      const scheme = getActiveScheme();
      const sc = (sp.groupId ? (findGroupNode(scheme.groups, sp.groupId)?.group?.meta?.scenes || []) : (scheme.scenes || [])).find((s) => s.id === sid);
      if (!sc) return true;
      if (kind === 'chat') {
        if (!ctx.chatId) { notify('warning', '当前未打开聊天'); return true; }
        const already = (sc.bindings?.chats || []).some((c) => c.id === ctx.chatId);
        if (already) { unbindSceneTarget(sp.groupId, sid, 'chat', ctx.chatId); notify('info', '已解除当前聊天绑定'); }
        else {
          const res = bindSceneTarget(sp.groupId, sid, 'chat', { id: ctx.chatId, charName: ctx.charName, charKey: ctx.charKey });
          notify('success', res.replacedFrom ? `已从「${res.replacedFrom}」改绑当前聊天至「${sc.name}」` : `已将当前聊天绑定至「${sc.name}」`);
        }
      } else {
        if (!ctx.charKey) { notify('warning', '当前未打开角色卡'); return true; }
        const already = (sc.bindings?.chars || []).some((c) => c.key === ctx.charKey);
        if (already) { unbindSceneTarget(sp.groupId, sid, 'char', ctx.charKey); notify('info', `已解除角色「${ctx.charName}」绑定`); }
        else {
          const res = bindSceneTarget(sp.groupId, sid, 'char', { key: ctx.charKey, name: ctx.charName });
          notify('success', res.replacedFrom ? `已从「${res.replacedFrom}」改绑角色「${ctx.charName}」至「${sc.name}」` : `已将角色「${ctx.charName}」绑定至「${sc.name}」`);
        }
      }
      uiCtx.renderSelectPopup();
      if (state.panelOpen) uiCtx.renderMain();
      if (state.liteOpen) uiCtx.renderLitePanel();
      return true;
    }
    if (action === 'gt-scene-unbind' && sp?.type === 'groupSceneManager') {
      const sid = actionEl.getAttribute('data-scene-id');
      const kind = actionEl.getAttribute('data-kind') === 'chat' ? 'chat' : 'char';
      const key = actionEl.getAttribute('data-key');
      if (unbindSceneTarget(sp.groupId, sid, kind, key)) {
        uiCtx.renderSelectPopup();
        if (state.panelOpen) uiCtx.renderMain();
        if (state.liteOpen) uiCtx.renderLitePanel();
      }
      return true;
    }
    if (action === 'gt-scene-del' && sp?.type === 'groupSceneManager') {
      const sid = actionEl.getAttribute('data-scene-id');
      confirmBySetting('deleteData', {
        title: '删除场景确认', message: '确定删除该快捷场景吗？', confirmText: '确认删除',
        onConfirm: () => {
          if (sp.groupId) deleteGroupScene(sp.groupId, sid);
          else deleteSchemeScene(sid);
          uiCtx.renderSelectPopup();
          if (state.panelOpen) uiCtx.renderMain();
          if (state.liteOpen) uiCtx.renderLitePanel();
        },
      });
      return true;
    }

    if (action === 'gt-combo-new' && sp?.type === 'groupComboManager') { sp.editing = { id: null, name: '', alias: '', refKeys: new Set() }; sp.query = ''; uiCtx.renderSelectPopup(); return true; }
    if (action === 'gt-combo-edit' && sp?.type === 'groupComboManager') {
      const cb = (findGroupNode(getActiveScheme().groups, sp.groupId)?.group?.meta?.combos || []).find((x) => x.id === actionEl.getAttribute('data-combo-id'));
      if (cb) { sp.editing = { id: cb.id, name: cb.name, alias: cb.alias || '', refKeys: new Set((cb.refs || []).map((r) => r.key || makeItemKey(r))) }; uiCtx.renderSelectPopup(); }
      return true;
    }
    if (action === 'gt-combo-cancel-edit' && sp?.type === 'groupComboManager') { sp.editing = null; uiCtx.renderSelectPopup(); return true; }
    if (action === 'gt-combo-source' && sp?.type === 'groupComboManager') {
      if (sp.editing) {
        sp.editing.name = selectLayerEl?.querySelector('#td-gt-combo-name')?.value ?? sp.editing.name;
        sp.editing.alias = selectLayerEl?.querySelector('#td-gt-combo-alias')?.value ?? sp.editing.alias;
      }
      sp.source = actionEl.getAttribute('data-source') || 'preset';
      uiCtx.renderSelectPopup();
      return true;
    }
    if (action === 'gt-combo-toggle-ref' && sp?.type === 'groupComboManager' && sp.editing) {
      const k = actionEl.getAttribute('data-item-key');
      if (!k) return true;
      if (sp.editing.refKeys.has(k)) sp.editing.refKeys.delete(k);
      else sp.editing.refKeys.add(k);
      actionEl.closest('.td-picker-row')?.classList.toggle('checked', sp.editing.refKeys.has(k));
      const footCnt = selectLayerEl?.querySelector('.td-modal-foot span');
      if (footCnt) footCnt.textContent = `已关联 ${sp.editing.refKeys.size} 项`;
      return true;
    }
    if (action === 'gt-combo-save' && sp?.type === 'groupComboManager' && sp.editing) {
      const name = (selectLayerEl?.querySelector('#td-gt-combo-name')?.value || sp.editing.name || '').trim();
      const alias = (selectLayerEl?.querySelector('#td-gt-combo-alias')?.value || sp.editing.alias || '').trim();
      if (!name) { notify('warning', '请输入复合开关名称'); return true; }
      const refs = [];
      sp.editing.refKeys.forEach((k) => { const it = state.catalog.byKey.get(k); if (it?.ref) refs.push(cloneItemRef(it.ref)); });
      if (refs.length === 0) { notify('warning', '请至少勾选 1 个关联条目'); return true; }
      saveGroupCombo(sp.groupId, { id: sp.editing.id || genId(), name, alias, refs });
      sp.editing = null;
      uiCtx.renderSelectPopup();
      if (state.panelOpen) uiCtx.renderMainBodyOnly();
      if (state.liteOpen) uiCtx.renderLitePanel();
      notify('success', `已保存复合开关「${name}」`);
      return true;
    }
    if (action === 'gt-combo-del' && sp?.type === 'groupComboManager') {
      const cid = actionEl.getAttribute('data-combo-id');
      confirmBySetting('deleteData', {
        title: '删除复合开关确认', message: '确定删除该复合开关吗？（不会删除原条目）', confirmText: '确认删除',
        onConfirm: () => {
          deleteGroupCombo(sp.groupId, cid);
          uiCtx.renderSelectPopup();
          if (state.panelOpen) uiCtx.renderMainBodyOnly();
          if (state.liteOpen) uiCtx.renderLitePanel();
        },
      });
      return true;
    }

    if (action === 'gt-sb-mode' && sp?.type === 'groupSmartBuild') {
      sp.mode = actionEl.getAttribute('data-mode') || 'preset';
      if (sp.mode !== 'ai') {
        sp.drafts = getSmartDraftsByMode(sp.mode);
        sp.selectedIds = new Set(sp.drafts.map((d) => d.id));
      } else if (Array.isArray(sp.aiDrafts)) {
        sp.selectedIds = new Set(sp.aiDrafts.map((d) => d.id));
      }
      uiCtx.renderSelectPopup();
      return true;
    }
    if (action === 'gt-ai-toggle-src' && sp?.type === 'groupSmartBuild') {
      const sk = actionEl.getAttribute('data-src');
      sp.aiSources = sp.aiSources instanceof Set ? sp.aiSources : new Set(['preset']);
      if (sp.aiSources.has(sk)) sp.aiSources.delete(sk);
      else sp.aiSources.add(sk);
      uiCtx.renderSelectPopup();
      return true;
    }
    if (action === 'gt-ai-toggle-brief' && sp?.type === 'groupSmartBuild') {
      sp.aiIncludeSummary = !!actionEl.checked;
      return true;
    }
    if (action === 'gt-ai-toggle-gen-aliases' && sp?.type === 'groupSmartBuild') {
      sp.aiGenAliases = !!actionEl.checked;
      return true;
    }
    if (action === 'gt-ai-toggle-apply-aliases' && sp?.type === 'groupSmartBuild') {
      sp.aiApplyAliases = !!actionEl.checked;
      return true;
    }
    if (action === 'gt-ai-fill-tpl' && sp?.type === 'groupSmartBuild') {
      const tpl = AI_GROUP_TPLS.find((t) => t.id === actionEl.getAttribute('data-tpl'));
      if (tpl) {
        sp.aiInstruction = tpl.text;
        const ta = selectLayerEl?.querySelector('#td-gt-ai-instruction');
        if (ta) ta.value = tpl.text;
      }
      return true;
    }
    if (action === 'gt-ai-clear-err' && sp?.type === 'groupSmartBuild') {
      sp.aiError = '';
      if (state.groupAiJob) state.groupAiJob.error = '';
      uiCtx.renderSelectPopup();
      return true;
    }
    if (action === 'gt-ai-fetch-models' && sp?.type === 'groupSmartBuild') {
      const cfg = state.store.settings.aiEditConfig || (state.store.settings.aiEditConfig = { proxyPreset: '', jailbreakPreset: '', model: '' });
      if (state.aiFetchingModels) return true;
      state.aiFetchingModels = true;
      uiCtx.renderSelectPopup();
      fetchModelsForApiTarget(cfg.proxyPreset || '')
        .then(({ models }) => {
          state.aiFetchingModels = false;
          state.aiFetchedModels = Array.isArray(models) ? models : [];
          if (state.selectPopup?.type === 'groupSmartBuild') uiCtx.renderSelectPopup();
          notify(state.aiFetchedModels.length > 0 ? 'success' : 'warning', state.aiFetchedModels.length > 0 ? `已拉取 ${state.aiFetchedModels.length} 个模型` : '未获取到可用模型');
        })
        .catch((err) => {
          state.aiFetchingModels = false;
          if (state.selectPopup?.type === 'groupSmartBuild') uiCtx.renderSelectPopup();
          notify('error', `拉取模型失败: ${err?.message || err}`);
        });
      return true;
    }
    if (action === 'gt-ai-gen' && sp?.type === 'groupSmartBuild') {
      const existing = state.groupAiJob;
      if (existing?.loading) {
        if (Date.now() - (existing.startedAt || 0) < 350) return true;
        existing.cancelled = true;
        existing.loading = false;
        if (existing.timerId) { clearInterval(existing.timerId); existing.timerId = null; }
        try { existing.abortController?.abort(); } catch (err) {}
        if (existing.generationId) stopAiGenerationRequest(existing.generationId);
        state.groupAiJob = null;
        sp.aiLoading = false;
        uiCtx.renderSelectPopup();
        notify('info', '已取消 AI 智能分组规划');
        return true;
      }
      const ta = selectLayerEl?.querySelector('#td-gt-ai-instruction');
      if (ta) sp.aiInstruction = ta.value;
      const items = collectAiGroupCandidateItems(sp.aiSources || new Set(['preset']), !!sp.aiIncludeSummary);
      if (items.length === 0) { notify('warning', '请至少勾选一个有条目的来源'); return true; }
      const job = {
        loading: true,
        cancelled: false,
        startedAt: Date.now(),
        abortController: typeof AbortController !== 'undefined' ? new AbortController() : null,
        generationId: `td_grpplan_${Date.now().toString(36)}`,
        timerId: null,
        drafts: [],
        summary: '',
        unassignedCount: 0,
        error: '',
      };
      state.groupAiJob = job;
      sp.aiLoading = true;
      sp.aiError = '';
      sp.startedAt = job.startedAt;
      job.timerId = setInterval(() => {
        if (!job.loading) { clearInterval(job.timerId); job.timerId = null; return; }
        if (state.selectPopup?.type === 'groupSmartBuild' && state.selectPopup.mode === 'ai') {
          const btn = uiCtx.getSelectLayer()?.querySelector("[data-action='gt-ai-gen']");
          if (btn) btn.textContent = `停止生成 (${Math.max(0, Math.floor((Date.now() - job.startedAt) / 1000))}s)`;
        }
      }, 1000);
      uiCtx.renderSelectPopup();

      runAiGenerateGroups({
        items,
        instruction: sp.aiInstruction || '',
        includeSummary: !!sp.aiIncludeSummary,
        generateAliases: !!sp.aiGenAliases,
        apiCfg: state.store?.settings?.aiEditConfig || {},
        generationId: job.generationId,
        signal: job.abortController?.signal,
      })
        .then(({ groups, summary, unassignedCount, aliasMap }) => {
          if (job.timerId) { clearInterval(job.timerId); job.timerId = null; }
          if (job.cancelled) return;
          job.loading = false;
          job.abortController = null;
          job.generationId = '';
          job.drafts = groups;
          job.summary = summary;
          job.unassignedCount = unassignedCount;
          job.aliasMap = aliasMap || null;
          const aliasCnt = aliasMap ? Object.keys(aliasMap).length : 0;
          const curSp = state.selectPopup;
          if (curSp?.type === 'groupSmartBuild' && curSp.mode === 'ai') {
            curSp.aiLoading = false;
            curSp.aiDrafts = groups;
            curSp.aiSummary = summary;
            curSp.aiUnassigned = unassignedCount;
            curSp.aiAliasMap = aliasMap || null;
            curSp.aiApplyAliases = true;
            curSp.selectedIds = new Set(groups.map((d) => d.id));
            uiCtx.renderSelectPopup();
            notify('success', `AI 已规划 ${groups.length} 个分组${aliasCnt > 0 ? `并生成 ${aliasCnt} 个短别名` : ''}，请核对勾选后应用`);
          } else {
            notify('success', `后台 AI 已规划好 ${groups.length} 个分组${aliasCnt > 0 ? `（含 ${aliasCnt} 个短别名）` : ''}，重新打开「智能建组」即可检视应用`);
          }
        })
        .catch((err) => {
          if (job.timerId) { clearInterval(job.timerId); job.timerId = null; }
          job.loading = false;
          job.abortController = null;
          job.generationId = '';
          if (job.cancelled || err?.isAiAborted) {
            if (state.groupAiJob === job) state.groupAiJob = null;
            return;
          }
          const msg = err?.message || String(err);
          job.error = msg;
          logError('AI 智能分组失败', err);
          const curSp = state.selectPopup;
          if (curSp?.type === 'groupSmartBuild' && curSp.mode === 'ai') {
            curSp.aiLoading = false;
            curSp.aiError = msg;
            uiCtx.renderSelectPopup();
          }
          notify('error', msg);
        });
      return true;
    }
    if (action === 'gt-sb-toggle' && sp?.type === 'groupSmartBuild') {
      const id = actionEl.getAttribute('data-draft-id');
      const checked = !sp.selectedIds.has(id);
      if (checked) sp.selectedIds.add(id);
      else sp.selectedIds.delete(id);
      actionEl.checked = checked;
      actionEl.closest('.td-picker-row')?.classList.toggle('checked', checked);
      const cntEl = selectLayerEl?.querySelector("[data-role='sb-sel-count']");
      if (cntEl) cntEl.textContent = `已选 ${sp.selectedIds.size} 组`;
      const applyBtn = selectLayerEl?.querySelector("[data-action='gt-sb-apply']");
      if (applyBtn) applyBtn.disabled = sp.selectedIds.size === 0;
      const newBtn = selectLayerEl?.querySelector("[data-action='gt-sb-apply-new-scheme']");
      if (newBtn) newBtn.disabled = sp.selectedIds.size === 0;
      return true;
    }
    if ((action === 'gt-sb-apply' || action === 'gt-sb-apply-new-scheme') && sp?.type === 'groupSmartBuild') {
      const srcList = sp.mode === 'ai' ? (sp.aiDrafts || []) : (sp.drafts || []);
      const picked = srcList.filter((d) => sp.selectedIds.has(d.id));
      if (picked.length === 0) return true;
      if (action === 'gt-sb-apply-new-scheme') {
        const sName = `${state.presetName ? `${state.presetName} ` : ''}AI方案`;
        createOrUpdateScheme({ name: sName });
      }
      const cnt = insertGroupsIntoScheme(picked);
      let aliasSaved = 0;
      if (sp.mode === 'ai' && sp.aiApplyAliases !== false && sp.aiAliasMap && Object.keys(sp.aiAliasMap).length > 0) {
        aliasSaved = setEntryAliasesBatch(sp.aiAliasMap);
      }
      if (sp.mode === 'ai' && state.groupAiJob && !state.groupAiJob.loading) state.groupAiJob = null;
      state.selectPopup = null;
      uiCtx.renderSelectPopup();
      uiCtx.renderMain();
      if (state.liteOpen) uiCtx.renderLitePanel();
      const extra = aliasSaved > 0 ? `并保存 ${aliasSaved} 个短别名` : '';
      notify('success', action === 'gt-sb-apply-new-scheme' ? `已新建方案并导入 ${cnt} 个分组${extra}` : `已生成 ${cnt} 个分组${extra}`);
      return true;
    }

    if (action === 'gt-rebind-item') {
      const entry = state.catalog.byKey.get(actionEl.getAttribute('data-new-key'));
      if (entry && rebindGroupItemRef(actionEl.getAttribute('data-group-id'), actionEl.getAttribute('data-old-key'), entry.ref)) {
        uiCtx.renderSelectPopup();
        uiCtx.renderMain();
        notify('success', `已重绑为「${entry.name}」`);
      }
      return true;
    }
    if (action === 'gt-auto-rebind-exact') {
      let cnt = 0;
      scanSchemeIssues(getActiveScheme()).forEach((it) => {
        if (it.kind === 'missing' && it.suggestions[0]?.score >= 95 && rebindGroupItemRef(it.groupId, it.itemKey, it.suggestions[0].item.ref)) cnt++;
      });
      uiCtx.renderSelectPopup();
      uiCtx.renderMain();
      notify('success', `已自动重绑 ${cnt} 个同名条目`);
      return true;
    }
    if (action === 'gt-clean-one-issue') {
      cleanIssuesInScheme([{ groupId: actionEl.getAttribute('data-group-id'), itemKey: actionEl.getAttribute('data-item-key') }]);
      uiCtx.renderSelectPopup();
      uiCtx.renderMain();
      return true;
    }
    if (action === 'gt-clean-all-issues') {
      const issues = scanSchemeIssues(getActiveScheme());
      confirmBySetting('deleteData', {
        title: '清理异常条目确认', message: `确定移除当前方案下全部 ${issues.length} 个异常引用吗？`, confirmText: '确认清理',
        onConfirm: () => {
          const n = cleanIssuesInScheme(issues.map((it) => ({ groupId: it.groupId, itemKey: it.itemKey })));
          uiCtx.renderSelectPopup();
          uiCtx.renderMain();
          notify('info', `已清理 ${n} 项异常引用`);
        },
      });
      return true;
    }

    if (action === 'gt-cross-scheme-do' && sp?.type === 'groupCrossScheme') {
      const tgt = selectLayerEl?.querySelector('#td-gt-target-scheme')?.value || sp.targetSchemeId;
      const mode = actionEl.getAttribute('data-mode') === 'move' ? 'move' : 'copy';
      if (copyOrMoveGroupToScheme(sp.groupId, tgt, mode)) {
        state.selectPopup = null;
        uiCtx.renderSelectPopup();
        uiCtx.renderMain();
        notify('success', mode === 'move' ? '已移动分组至目标方案' : '已复制分组至目标方案');
      } else {
        notify('warning', mode === 'move' ? '无法移动到当前同一方案' : '复制失败');
      }
      return true;
    }
    if (action === 'gt-item-mc-do' && sp?.type === 'groupItemMoveCopy') {
      const tgt = selectLayerEl?.querySelector('#td-gt-target-group')?.value || sp.targetGroupId;
      const mode = actionEl.getAttribute('data-mode') === 'move' ? 'move' : 'copy';
      if (addItemRefToGroup(tgt, sp.ref, mode === 'move' ? sp.sourceGroupId : '')) {
        state.selectPopup = null;
        uiCtx.renderSelectPopup();
        uiCtx.renderMainBodyOnly();
        notify('success', mode === 'move' ? '已移动条目' : '已复制到目标分组');
      }
      return true;
    }
    if (action === 'gt-sort-do' && sp?.type === 'groupSortMenu') {
      const mode = actionEl.getAttribute('data-mode') || 'name';
      const found = findGroupNode(getActiveScheme().groups, sp.groupId);
      if (!found) return true;
      const scheme = getActiveScheme();
      const orderMap = new Map();
      let idx = 0;
      state.catalog.preset.forEach((it) => orderMap.set(it.key, idx++));
      state.catalog.worldbook.groups.forEach((g) => g.items.forEach((it) => orderMap.set(it.key, idx++)));
      state.catalog.script.forEach((g) => g.items.forEach((it) => orderMap.set(it.key, idx++)));
      state.catalog.regex.forEach((g) => g.items.forEach((it) => orderMap.set(it.key, idx++)));
      const rows = (found.group.items || []).map((ref) => {
        const st = resolveGroupItemStatus(ref, scheme);
        return { key: st.key, name: st.entry ? st.entry.name : (ref.name || st.key), enabled: !!st.entry?.enabled, type: ref.type || '', order: orderMap.has(st.key) ? orderMap.get(st.key) : 999999 };
      });
      if (mode === 'catalog') rows.sort((a, b) => a.order - b.order);
      else if (mode === 'name') rows.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
      else if (mode === 'enabled') rows.sort((a, b) => Number(b.enabled) - Number(a.enabled) || a.order - b.order);
      else if (mode === 'type') rows.sort((a, b) => a.type.localeCompare(b.type) || a.name.localeCompare(b.name, 'zh-CN'));
      reorderGroupItemsByKeys(sp.groupId, rows.map((r) => r.key));
      state.selectPopup = null;
      uiCtx.renderSelectPopup();
      uiCtx.renderMainBodyOnly();
      notify('success', '已完成组内排序');
      return true;
    }

    if (action === 'gt-io-export') {
      const kind = actionEl.getAttribute('data-kind') === 'group' ? 'group' : 'scheme';
      const data = buildGroupOrSchemeExport(kind, actionEl.getAttribute('data-group-id') || null);
      if (data) {
        const fname = `TavernDeck_${kind === 'group' ? data.group.name : data.scheme.name}.json`.replace(/[\\/:*?"<>|]/g, '_');
        downloadJsonFile(fname, data);
        notify('success', `已导出 ${fname}`);
      }
      return true;
    }
    if (action === 'gt-io-copy') {
      const kind = actionEl.getAttribute('data-kind') === 'group' ? 'group' : 'scheme';
      const data = buildGroupOrSchemeExport(kind, actionEl.getAttribute('data-group-id') || null);
      if (data) copyToClipboard(JSON.stringify(data, null, 2)).then(() => notify('success', '已复制 JSON 到剪贴板'));
      return true;
    }
    if (action === 'gt-io-pick-file') {
      selectLayerEl?.querySelector('#td-gt-io-file')?.click();
      return true;
    }
    if (action === 'gt-io-import') {
      const raw = (selectLayerEl?.querySelector('#td-gt-io-text')?.value || '').trim();
      if (!raw) { notify('warning', '请先粘贴 JSON 内容'); return true; }
      try {
        const res = importGroupOrSchemePayload(JSON.parse(raw), actionEl.getAttribute('data-mode') === 'newScheme' ? 'newScheme' : 'append');
        state.selectPopup = null;
        uiCtx.renderSelectPopup();
        uiCtx.renderMain();
        notify('success', `已导入「${res.name}」（${res.count} 组）`);
      } catch (err) {
        notify('error', `导入失败: ${err?.message || err}`);
      }
      return true;
    }
    return false;
  },

  handleInput(e) {
    const t = e.target;
    if (!t) return false;
    if (t.id === 'td-group-global-search') {
      state.groupPanelSearch = t.value;
      const wrap = t.parentElement;
      if (wrap) {
        let clr = wrap.querySelector('.td-search-clear');
        if (t.value && !clr) {
          clr = document.createElement('button');
          clr.type = 'button';
          clr.className = 'td-search-clear';
          clr.setAttribute('data-action', 'gt-clear-global-search');
          clr.title = '清空';
          clr.innerHTML = ICONS.close;
          wrap.appendChild(clr);
        } else if (!t.value && clr) clr.remove();
      }
      clearTimeout(t._tdGsTimer);
      t._tdGsTimer = setTimeout(() => uiCtx.renderMainBodyOnly(), 120);
      return true;
    }
    if (t.id === 'td-gt-ai-instruction' && state.selectPopup?.type === 'groupSmartBuild') {
      state.selectPopup.aiInstruction = t.value;
      return true;
    }
    if (t.id === 'td-gt-combo-search' && state.selectPopup?.type === 'groupComboManager') {
      state.selectPopup.query = t.value;
      clearTimeout(t._tdCbTimer);
      t._tdCbTimer = setTimeout(() => {
        const listEl = uiCtx.getSelectLayer()?.querySelector('.td-picker-list');
        if (listEl && state.selectPopup?.type === 'groupComboManager' && state.selectPopup.editing) {
          listEl.innerHTML = buildComboPickerRowsHtml(state.selectPopup);
        }
      }, 120);
      return true;
    }
    return false;
  },

  handleChange(e) {
    const t = e.target;
    if (!t) return false;
    if (state.selectPopup?.type === 'groupSmartBuild' && (t.id === 'td-gt-ai-api-select' || t.id === 'td-gt-ai-model-select')) {
      const cfg = state.store.settings.aiEditConfig || (state.store.settings.aiEditConfig = { proxyPreset: '', jailbreakPreset: '', model: '' });
      if (t.id === 'td-gt-ai-api-select') {
        const v = String(t.value || '');
        const nextVal = v.startsWith(CUSTOM_API_PREFIX) ? v : '';
        if (nextVal !== cfg.proxyPreset) { cfg.proxyPreset = nextVal; cfg.model = ''; state.aiFetchedModels = []; }
      } else {
        cfg.model = String(t.value || '');
      }
      saveStore(state.store);
      uiCtx.renderSelectPopup();
      return true;
    }
    if (t.id === 'td-quick-scheme-select' || t.id === 'td-lite-scheme-select') {
      setActiveSchemeId(t.value);
      if (state.panelOpen) uiCtx.renderMain();
      if (state.liteOpen) uiCtx.renderLitePanel();
      return true;
    }
    if (t.id === 'td-gt-io-file' && state.selectPopup?.type === 'groupIoModal') {
      const file = t.files?.[0];
      if (!file) return true;
      const reader = new FileReader();
      reader.onload = () => {
        const ta = uiCtx.getSelectLayer()?.querySelector('#td-gt-io-text');
        if (ta) ta.value = String(reader.result || '');
        notify('info', `已读取「${file.name}」，请点击下方按钮确认导入`);
      };
      reader.onerror = () => notify('error', '读取文件失败');
      reader.readAsText(file);
      t.value = '';
      return true;
    }
    return false;
  },
};
