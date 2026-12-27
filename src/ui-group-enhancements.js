import { escapeHtml, notify } from './utils.js';
import {
  state, saveStore, ensureSchemesPool, getActiveScheme, getSharedGroups,
} from './store.js';
import { toggleEntryInGroup, applyItemMutations } from './catalog.js';
import {
  getDisplayGroups, findAnyGroupNode, getGroupCategories, getGroupRule,
  evaluateRuleItems, collectAllEnabledItems, collectUngroupedItems,
  findMissingGroupItems, suggestRebindCandidates, replaceGroupItemRef,
  cleanupMissingItems, transferGroupToTarget, packItemsIntoNewGroup,
  getSchemeScenes, saveSchemeScene, deleteSchemeScene, applySchemeScene,
  getCurrentChatContext, getTypeLabelSafe,
} from './group-rules.js';
import { ICONS, uiCtx, openConfirm, confirmBySetting, openPrompt } from './ui-common.js';

const LOCAL_ICONS = {
  zap: `<svg viewBox='0 0 24 24' fill='none' stroke='currentColor' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'><polygon points='13 2 3 14 12 14 11 22 21 10 12 10 13 2'/></svg>`,
  globe: `<svg viewBox='0 0 24 24' fill='none' stroke='currentColor' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'><circle cx='12' cy='12' r='10'/><line x1='2' y1='12' x2='22' y2='12'/><path d='M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z'/></svg>`,
  alert: `<svg viewBox='0 0 24 24' fill='none' stroke='currentColor' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'><path d='m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z'/><line x1='12' y1='9' x2='12' y2='13'/><line x1='12' y1='17' x2='12.01' y2='17'/></svg>`,
};

export function renderMainGroupToolbarHtml() {
  const activeScheme = getActiveScheme();
  const scenes = getSchemeScenes(activeScheme);
  const categories = getGroupCategories(activeScheme);
  const displayGroups = getDisplayGroups(activeScheme);
  const missingList = findMissingGroupItems(displayGroups, activeScheme);
  const enabledCount = collectAllEnabledItems().length;
  const ungroupedCount = collectUngroupedItems(activeScheme).length;
  const vView = state.virtualView || '';
  const catFilter = state.groupCategoryFilter || '';
  const barCollapsed = !!state.store?.extensions?.groupToolbarCollapsed;

  if (displayGroups.length === 0 && scenes.length === 0 && enabledCount === 0) return '';

  const sceneBarHtml = scenes.length > 0
    ? `
      <div class='td-chip-bar-wrap'>
        <div class='td-folder-bar td-filter-bar' data-scroll-bar='td-scenes'>
          ${scenes.map((sc) => `
            <button type='button' class='td-chip sm ${state.activeSceneId === sc.id ? 'active' : ''}' data-action='scene-apply' data-scene-id='${escapeHtml(sc.id)}' title='点击一键切换场景「${escapeHtml(sc.name)}」'>${escapeHtml(sc.name)}</button>`).join('')}
        </div>
        <button type='button' class='td-chip td-bar-fixed-btn' data-action='scene-open-mgr' title='管理或保存场景组合'>${LOCAL_ICONS.zap} 场景</button>
      </div>`
    : '';

  const catChipsHtml = categories.map((c) => `
    <button type='button' class='td-chip sm ${!vView && catFilter === c ? 'active' : ''}' data-action='vview-set-cat' data-cat='${escapeHtml(c)}'>${escapeHtml(c)}</button>`).join('');

  const missingChipHtml = missingList.length > 0
    ? `<button type='button' class='td-chip sm td-chip-warn' data-action='gmiss-open' title='排查并清理/重绑失效条目'>${LOCAL_ICONS.alert} 失效 (${missingList.length})</button>`
    : '';

  if (barCollapsed) {
    return `
      <div class='td-grp-enh-bar is-collapsed'>
        <button type='button' class='td-chip sm' data-action='grp-enh-toggle-bar'>展开快捷栏${scenes.length ? ` · ${scenes.length}场景` : ''}${missingList.length ? ` · 失效${missingList.length}` : ''}</button>
        ${missingChipHtml}
      </div>`;
  }

  return `
    <div class='td-grp-enh-bar'>
      ${sceneBarHtml}
      <div class='td-chip-bar-wrap'>
        <div class='td-folder-bar td-filter-bar' data-scroll-bar='td-grp-cats'>
          <button type='button' class='td-chip sm ${!vView && !catFilter ? 'active' : ''}' data-action='vview-set' data-view=''>全部</button>
          <button type='button' class='td-chip sm ${vView === 'enabled' ? 'active' : ''}' data-action='vview-set' data-view='enabled'>已启用 (${enabledCount})</button>
          <button type='button' class='td-chip sm ${vView === 'ungrouped' ? 'active' : ''}' data-action='vview-set' data-view='ungrouped'>未分组 (${ungroupedCount})</button>
          ${catChipsHtml}
          ${missingChipHtml}
        </div>
        ${scenes.length === 0 ? `<button type='button' class='td-chip td-bar-fixed-btn' data-action='scene-open-mgr' title='保存或管理一键场景组合'>${LOCAL_ICONS.zap} 场景</button>` : ''}
        <button type='button' class='td-chip td-bar-fixed-btn' data-action='grp-enh-toggle-bar' title='收起快捷栏'>收起</button>
      </div>
    </div>`;
}

export function renderVirtualViewHtml(kind) {
  const activeScheme = getActiveScheme();
  const isEnabledView = kind === 'enabled';
  const rawList = isEnabledView ? collectAllEnabledItems() : collectUngroupedItems(activeScheme);
  const srcFilter = state.virtualViewSource || 'all';
  const filtered = srcFilter === 'all' ? rawList : rawList.filter((it) => it.type === srcFilter);
  const counts = { all: rawList.length, preset: 0, worldbook: 0, script: 0, regex: 0 };
  rawList.forEach((it) => { if (counts[it.type] !== undefined) counts[it.type]++; });

  const filterBar = `
    <div class='td-filter-bar' style='padding:2px 0;'>
      ${[
        ['all', `全部 (${counts.all})`],
        ['preset', `预设 (${counts.preset})`],
        ['worldbook', `世界书 (${counts.worldbook})`],
        ['script', `脚本 (${counts.script})`],
        ['regex', `正则 (${counts.regex})`],
      ].map(([k, lbl]) => `<button type='button' class='td-chip sm ${srcFilter === k ? 'active' : ''}' data-action='vview-set-src' data-src='${k}'>${lbl}</button>`).join('')}
    </div>`;

  const rowsHtml = filtered.length === 0
    ? `<div class='td-group-empty'>${isEnabledView ? '当前没有匹配的已启用条目' : '太棒了，当前没有未分组条目'}</div>`
    : filtered.map((it) => `
        <div class='td-item' data-item-key='${escapeHtml(it.key)}'>
          <div class='td-item-main'>
            <span class='td-src-badge'>${escapeHtml(getTypeLabelSafe(it.type))}</span>
            <span class='td-item-name' title='${escapeHtml(it.name)}'>${escapeHtml(it.name)}</span>
          </div>
          <div class='td-item-ops'>
            <button type='button' class='td-icon-btn' data-action='preview-entry' data-item-key='${escapeHtml(it.key)}' title='预览与编辑'>${ICONS.eye}</button>
            <button type='button' class='td-switch sm ${it.enabled ? 'on' : ''}' data-action='vview-toggle-entry' data-item-key='${escapeHtml(it.key)}' title='开关条目'></button>
          </div>
        </div>`).join('');

  return `
    <div class='td-group td-virtual-view-card'>
      <div class='td-group-head' style='cursor:default;'>
        <div class='td-group-left'>
          <span class='td-mode-tag ${isEnabledView ? 'ok' : 'multi'}'>虚拟视图</span>
          <span class='td-group-name'>${isEnabledView ? '全部已启用条目' : '未归类条目池'}</span>
          <span class='td-count-tag'>${filtered.length}</span>
        </div>
        <div class='td-group-actions'>
          ${filtered.length > 0 ? `<button type='button' class='td-btn xs primary' data-action='vview-pack-group'>${ICONS.plus} 打包成组</button>` : ''}
          <button type='button' class='td-btn xs' data-action='vview-set' data-view=''>返回</button>
        </div>
      </div>
      <div class='td-group-body'>
        ${filterBar}
        <div class='td-group-items'>${rowsHtml}</div>
      </div>
    </div>`;
}

function renderSceneManagerPopup(selectLayerEl) {
  const activeScheme = getActiveScheme();
  const scenes = getSchemeScenes(activeScheme);
  const rowsHtml = scenes.length === 0
    ? `<div class='td-group-empty'>暂无场景组合。把各个分组调好后，点击下方「保存当前状态为场景」即可一键切换！</div>`
    : scenes.map((sc) => {
        const onCnt = (sc.items || []).filter((x) => !!x.enabled).length;
        return `
          <div class='td-storage-row'>
            <div class='td-storage-info'>
              <div class='td-storage-title'>${escapeHtml(sc.name)}</div>
              <div class='td-storage-sub'><span>记录 ${(sc.items || []).length} 项（启用 ${onCnt} 项）</span></div>
            </div>
            <div class='td-storage-actions'>
              <button type='button' class='td-btn sm primary' data-action='scene-apply' data-scene-id='${escapeHtml(sc.id)}'>${ICONS.play} 应用</button>
              <button type='button' class='td-btn sm' data-action='scene-overwrite' data-scene-id='${escapeHtml(sc.id)}' title='用当前开关状态覆盖更新此场景'>更新</button>
              <button type='button' class='td-btn sm icon-only' data-action='scene-rename' data-scene-id='${escapeHtml(sc.id)}' title='重命名'>${ICONS.edit}</button>
              <button type='button' class='td-btn sm icon-only danger' data-action='scene-delete' data-scene-id='${escapeHtml(sc.id)}' title='删除'>${ICONS.trash}</button>
            </div>
          </div>`;
      }).join('');

  selectLayerEl.innerHTML = `
    <div class='td-modal td-modal-sm'>
      <div class='td-modal-head'>
        <div class='td-modal-title'>${LOCAL_ICONS.zap} 场景组合 · ${escapeHtml(activeScheme.name)}</div>
        <button type='button' class='td-icon-btn' data-action='close-select-popup'>${ICONS.close}</button>
      </div>
      <div class='td-modal-body' style='gap:8px;'>
        <div style='font-size:12px;color:var(--td-text-muted);line-height:1.45;'>
          将当前方案（含共享分组）内所有条目的开关状态存为一键按钮，适合在「日常 / 战斗 / 写作 / 省 Token」等模式间瞬间切换。
        </div>
        <div class='td-dual-btn-row'>
          <button type='button' class='td-btn primary sm' data-action='scene-create'>${ICONS.plus} 保存当前状态</button>
          <button type='button' class='td-btn sm' data-action='sam-open'>自动切方案设置</button>
        </div>
        <div class='td-storage-sublist'>${rowsHtml}</div>
      </div>
      <div class='td-modal-foot'>
        <button type='button' class='td-btn' data-action='close-select-popup'>关闭</button>
      </div>
    </div>`;
  uiCtx.syncOverlayBounds();
}

function renderGroupRuleEditorPopup(sp, selectLayerEl) {
  const found = findAnyGroupNode(getActiveScheme(), sp.groupId);
  if (!found) {
    state.selectPopup = null;
    uiCtx.renderSelectPopup();
    return;
  }
  const d = sp.draft;
  const wbBooks = (state.catalog?.worldbook?.groups || []).map((g) => g.bookName).filter(Boolean);
  const previewHits = evaluateRuleItems(found.group, d);

  const bookOpts = [
    `<option value='' ${!d.book ? 'selected' : ''}>全部已加载世界书</option>`,
    ...wbBooks.map((b) => `<option value='${escapeHtml(b)}' ${b === d.book ? 'selected' : ''}>${escapeHtml(b)}</option>`),
  ].join('');

  selectLayerEl.innerHTML = `
    <div class='td-modal td-modal-sm'>
      <div class='td-modal-head'>
        <div class='td-modal-title'>智能动态规则 · ${escapeHtml(found.group.name)}</div>
        <button type='button' class='td-icon-btn' data-action='close-select-popup'>${ICONS.close}</button>
      </div>
      <div class='td-modal-body' style='gap:9px;'>
        <div class='td-setting-row'>
          <div>
            <div class='td-setting-title'>启用动态规则归集</div>
            <div class='td-setting-desc'>自动把匹配的条目纳入本组（可与手动条目共存）</div>
          </div>
          <button type='button' class='td-switch ${d.enabled ? 'on' : ''}' data-action='grule-toggle' data-field='enabled'></button>
        </div>
        <div class='td-field'>
          <label class='td-label'>来源类型</label>
          <select class='td-select' id='td-grule-source'>
            ${[
              ['all', '全部来源'],
              ['preset', '预设条目'],
              ['worldbook', '世界书条目'],
              ['script', '酒馆脚本'],
              ['regex', '正则条目'],
            ].map(([v, lbl]) => `<option value='${v}' ${d.source === v ? 'selected' : ''}>${lbl}</option>`).join('')}
          </select>
        </div>
        <div class='td-field' style='display:${d.source === 'worldbook' || d.source === 'all' ? 'flex' : 'none'};'>
          <label class='td-label'>限定世界书（可选）</label>
          <select class='td-select' id='td-grule-book'>${bookOpts}</select>
        </div>
        <div class='td-field'>
          <label class='td-label'>名称关键字 / 正则表达式（空格分隔多词）</label>
          <input class='td-input' id='td-grule-keyword' type='text' value='${escapeHtml(d.keyword || '')}' placeholder='如：战斗 风格，或 ^\\[文风\\]' />
        </div>
        <div class='td-dual-btn-row'>
          <button type='button' class='td-check-pill ${d.isRegex ? 'on' : ''}' data-action='grule-toggle' data-field='isRegex'>正则匹配</button>
          <button type='button' class='td-check-pill ${d.onlyEnabled ? 'on' : ''}' data-action='grule-toggle' data-field='onlyEnabled'>仅当前已启用</button>
        </div>
        <div class='td-picker-summary'>
          <span>实时匹配预览：<strong>${previewHits.length}</strong> 项${d.excludeKeys.length ? ` · 已排除 ${d.excludeKeys.length} 项` : ''}</span>
          ${d.excludeKeys.length ? `<button type='button' class='td-chip sm' data-action='grule-clear-excludes'>清空排除</button>` : ''}
        </div>
        ${previewHits.length > 0
          ? `<div class='td-diff-box' style='max-height:110px;padding:6px 8px;'>${previewHits.slice(0, 20).map((it) => `<div style='font-size:11.5px;padding:1px 0;'>[${escapeHtml(getTypeLabelSafe(it.entry.type))}] ${escapeHtml(it.entry.name)}</div>`).join('')}${previewHits.length > 20 ? `<div style='font-size:11px;opacity:0.7;'>...还有 ${previewHits.length - 20} 项</div>` : ''}</div>`
          : ''}
      </div>
      <div class='td-modal-foot'>
        <button type='button' class='td-btn' data-action='close-select-popup'>取消</button>
        <button type='button' class='td-btn primary' data-action='grule-save'>${ICONS.save} 保存规则</button>
      </div>
    </div>`;
  uiCtx.syncOverlayBounds();
}

function renderGroupTransferPopup(sp, selectLayerEl) {
  const active = getActiveScheme();
  const found = findAnyGroupNode(active, sp.groupId);
  if (!found) {
    state.selectPopup = null;
    uiCtx.renderSelectPopup();
    return;
  }
  const pool = ensureSchemesPool();
  const targets = [
    { id: '__shared__', name: '全局共享分组池（所有方案常驻可见）', isShared: true },
    ...pool.map((s) => ({ id: s.id, name: `${s.name}${s.id === active.id ? '（当前方案）' : ''}`, isShared: false })),
  ];
  const rowsHtml = targets.map((t) => {
    const isSame = (found.isShared && t.isShared) || (!found.isShared && !t.isShared && t.id === active.id);
    return `
      <div class='td-storage-row'>
        <div class='td-storage-info'>
          <div class='td-storage-title'>${t.isShared ? `${LOCAL_ICONS.globe} ` : ''}${escapeHtml(t.name)}</div>
        </div>
        <div class='td-storage-actions'>
          <button type='button' class='td-btn sm' data-action='gtrans-exec' data-op='copy' data-target='${escapeHtml(t.id)}'>复制到此</button>
          <button type='button' class='td-btn sm warn' data-action='gtrans-exec' data-op='move' data-target='${escapeHtml(t.id)}' ${isSame ? 'disabled' : ''}>移动到此</button>
        </div>
      </div>`;
  }).join('');

  selectLayerEl.innerHTML = `
    <div class='td-modal td-modal-sm'>
      <div class='td-modal-head'>
        <div class='td-modal-title'>复制 / 移动分组 · ${escapeHtml(found.group.name)}</div>
        <button type='button' class='td-icon-btn' data-action='close-select-popup'>${ICONS.close}</button>
      </div>
      <div class='td-modal-body' style='gap:8px;'>
        <div style='font-size:12px;color:var(--td-text-muted);line-height:1.45;'>
          当前位置：<strong>${found.isShared ? '全局共享分组' : `方案「${escapeHtml(active.name)}」`}</strong>。设为共享分组后，切换任意方案都会常驻显示。
        </div>
        <div class='td-storage-sublist'>${rowsHtml}</div>
      </div>
      <div class='td-modal-foot'>
        <button type='button' class='td-btn' data-action='close-select-popup'>关闭</button>
      </div>
    </div>`;
  uiCtx.syncOverlayBounds();
}

function renderGroupMissingFixPopup(selectLayerEl) {
  const active = getActiveScheme();
  const missing = findMissingGroupItems(getDisplayGroups(active), active);
  const rowsHtml = missing.length === 0
    ? `<div class='td-group-empty'>太好了，当前方案与共享组内没有失效条目！</div>`
    : missing.map((m) => {
        const cands = suggestRebindCandidates(m.ref);
        const candHtml = cands.length > 0
          ? `<div style='display:flex;flex-wrap:wrap;gap:4px;margin-top:4px;'>
               ${cands.map((c) => `
                 <button type='button' class='td-chip sm' data-action='gmiss-rebind' data-group-id='${escapeHtml(m.groupId)}' data-old-key='${escapeHtml(m.key)}' data-new-key='${escapeHtml(c.key)}' title='重绑为「${escapeHtml(c.name)}」'>
                   重绑 → ${escapeHtml(c.name)}
                 </button>`).join('')}
             </div>`
          : `<div style='font-size:11px;color:var(--td-text-dim);'>未找到相似候选条目</div>`;
        return `
          <div class='td-storage-row' style='flex-direction:column;align-items:stretch;'>
            <div style='display:flex;align-items:center;justify-content:space-between;gap:8px;'>
              <div class='td-storage-info'>
                <div class='td-storage-title' style='color:var(--td-danger);'>${escapeHtml(m.ref?.name || m.ref?.id || m.ref?.uid || m.key)}</div>
                <div class='td-storage-sub'><span>所在分组：${escapeHtml(m.groupName)}${m.isShared ? ' (共享)' : ''} · 类型：${escapeHtml(getTypeLabelSafe(m.ref?.type))}</span></div>
              </div>
              <button type='button' class='td-btn xs danger' data-action='gmiss-remove-one' data-group-id='${escapeHtml(m.groupId)}' data-old-key='${escapeHtml(m.key)}'>移除</button>
            </div>
            ${candHtml}
          </div>`;
      }).join('');

  selectLayerEl.innerHTML = `
    <div class='td-modal td-modal-tall'>
      <div class='td-modal-head'>
        <div class='td-modal-title'>${LOCAL_ICONS.alert} 失效条目排查与重绑 (${missing.length})</div>
        <button type='button' class='td-icon-btn' data-action='close-select-popup'>${ICONS.close}</button>
      </div>
      <div class='td-modal-body td-picker-body' style='gap:8px;'>
        <div style='font-size:12px;color:var(--td-text-muted);line-height:1.45;'>
          预设或世界书改版后，已改名/删除的旧引用会显示为失效。你可以点击相似项一键重绑，或一键清理全部失效引用。
        </div>
        <div class='td-picker-list td-scroll'>${rowsHtml}</div>
      </div>
      <div class='td-modal-foot'>
        ${missing.length > 0 ? `<button type='button' class='td-btn danger' style='margin-right:auto;' data-action='gmiss-clean-all'>一键清理全部失效</button>` : ''}
        <button type='button' class='td-btn' data-action='close-select-popup'>关闭</button>
      </div>
    </div>`;
  uiCtx.syncOverlayBounds();
}

function renderSchemeAutoMatchPopup(selectLayerEl) {
  const pool = ensureSchemesPool();
  const enabled = state.store?.extensions?.autoSwitchScheme !== false;
  const ctx = getCurrentChatContext();
  const rowsHtml = pool.map((s) => {
    const chars = Array.isArray(s.autoMatch?.charNames) ? s.autoMatch.charNames : [];
    const chats = Array.isArray(s.autoMatch?.chatIds) ? s.autoMatch.chatIds : [];
    const hasCurChar = !!ctx.charName && chars.includes(ctx.charName);
    const hasCurChat = !!ctx.chatId && chats.includes(ctx.chatId);
    return `
      <div class='td-storage-row' style='flex-direction:column;align-items:stretch;gap:6px;'>
        <div style='display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;'>
          <div class='td-storage-title'>${escapeHtml(s.name)}</div>
          <div class='td-storage-actions'>
            ${ctx.charName ? `<button type='button' class='td-btn xs ${hasCurChar ? 'primary' : ''}' data-action='sam-toggle' data-kind='charNames' data-scheme-id='${escapeHtml(s.id)}'>${hasCurChar ? '已绑此角色' : '绑当前角色'}</button>` : ''}
            ${ctx.chatId ? `<button type='button' class='td-btn xs ${hasCurChat ? 'primary' : ''}' data-action='sam-toggle' data-kind='chatIds' data-scheme-id='${escapeHtml(s.id)}'>${hasCurChat ? '已绑此聊天' : '绑当前聊天'}</button>` : ''}
          </div>
        </div>
        ${(chars.length > 0 || chats.length > 0)
          ? `<div style='display:flex;flex-wrap:wrap;gap:4px;'>
               ${chars.map((c) => `<span class='td-scheme-src-chip'>角色:${escapeHtml(c)}<button type='button' class='td-scheme-src-del' data-action='sam-del' data-kind='charNames' data-scheme-id='${escapeHtml(s.id)}' data-val='${escapeHtml(c)}'>×</button></span>`).join('')}
               ${chats.map((c) => `<span class='td-scheme-src-chip'>聊天:${escapeHtml(c.slice(0, 18))}<button type='button' class='td-scheme-src-del' data-action='sam-del' data-kind='chatIds' data-scheme-id='${escapeHtml(s.id)}' data-val='${escapeHtml(c)}'>×</button></span>`).join('')}
             </div>`
          : `<div style='font-size:11px;color:var(--td-text-dim);'>未绑定自动切换触发器</div>`}
      </div>`;
  }).join('');

  selectLayerEl.innerHTML = `
    <div class='td-modal td-modal-sm'>
      <div class='td-modal-head'>
        <div class='td-modal-title'>方案自动切换触发器</div>
        <button type='button' class='td-icon-btn' data-action='close-select-popup'>${ICONS.close}</button>
      </div>
      <div class='td-modal-body' style='gap:8px;'>
        <div class='td-setting-row'>
          <div>
            <div class='td-setting-title'>启用自动切换</div>
            <div class='td-setting-desc'>切换角色卡或聊天时自动匹配对应方案（聊天绑定优先）</div>
          </div>
          <button type='button' class='td-switch ${enabled ? 'on' : ''}' data-action='sam-toggle-global'></button>
        </div>
        <div class='td-picker-summary'>
          <span>当前角色：${escapeHtml(ctx.charName || '无')} · 当前聊天：${escapeHtml(ctx.chatId ? ctx.chatId.slice(0, 20) : '无')}</span>
        </div>
        <div class='td-storage-sublist'>${rowsHtml}</div>
      </div>
      <div class='td-modal-foot'>
        <button type='button' class='td-btn' data-action='close-select-popup'>关闭</button>
      </div>
    </div>`;
  uiCtx.syncOverlayBounds();
}

export const groupEnhancementsUiModule = {
  renderSelectPopup(sp, selectLayerEl) {
    if (sp.type === 'sceneManager') { renderSceneManagerPopup(selectLayerEl); return true; }
    if (sp.type === 'groupRuleEditor') { renderGroupRuleEditorPopup(sp, selectLayerEl); return true; }
    if (sp.type === 'groupTransfer') { renderGroupTransferPopup(sp, selectLayerEl); return true; }
    if (sp.type === 'groupMissingFix') { renderGroupMissingFixPopup(selectLayerEl); return true; }
    if (sp.type === 'schemeAutoMatch') { renderSchemeAutoMatchPopup(selectLayerEl); return true; }
    return false;
  },

  handleClick(e, actionEl, action) {
    if (action === 'grp-enh-toggle-bar') {
      state.store.extensions = state.store.extensions || {};
      state.store.extensions.groupToolbarCollapsed = !state.store.extensions.groupToolbarCollapsed;
      saveStore(state.store);
      uiCtx.renderMain();
      return true;
    }
    if (action === 'vview-set') {
      state.virtualView = actionEl.getAttribute('data-view') || '';
      if (!state.virtualView) state.groupCategoryFilter = '';
      uiCtx.renderMain();
      return true;
    }
    if (action === 'vview-set-cat') {
      const cat = actionEl.getAttribute('data-cat') || '';
      state.virtualView = '';
      state.groupCategoryFilter = state.groupCategoryFilter === cat ? '' : cat;
      uiCtx.renderMain();
      return true;
    }
    if (action === 'vview-set-src') {
      state.virtualViewSource = actionEl.getAttribute('data-src') || 'all';
      uiCtx.renderMainBodyOnly();
      return true;
    }
    if (action === 'vview-toggle-entry') {
      const k = actionEl.getAttribute('data-item-key');
      const it = state.catalog.byKey.get(k);
      if (!it) return true;
      const task = applyItemMutations([{ ref: it.ref, enabled: !it.enabled }]);
      uiCtx.syncEntryStatesUI();
      task.then(() => uiCtx.renderMain());
      return true;
    }
    if (action === 'vview-pack-group') {
      const isEnabledView = state.virtualView === 'enabled';
      const srcFilter = state.virtualViewSource || 'all';
      const raw = isEnabledView ? collectAllEnabledItems() : collectUngroupedItems(getActiveScheme());
      const list = srcFilter === 'all' ? raw : raw.filter((x) => x.type === srcFilter);
      if (list.length === 0) return true;
      openPrompt({
        title: `打包 ${list.length} 项为新分组`,
        message: '输入新分组名称（创建后可在分组编辑中调整视图模式或设为共享组）：',
        placeholder: isEnabledView ? '如：当前常用组合' : '如：未分类整理',
        defaultValue: isEnabledView ? '已启用集合' : '新整理分组',
        confirmText: '创建分组',
        confirmClass: 'primary',
        onConfirm: (val) => {
          if (!String(val || '').trim()) return;
          packItemsIntoNewGroup(val, list, { viewMode: 'list' });
          state.virtualView = '';
          uiCtx.renderMain();
          notify('success', `已创建分组「${val.trim()}」（含 ${list.length} 项）`);
        },
      });
      return true;
    }

    if (action === 'scene-open-mgr') {
      state.selectPopup = { type: 'sceneManager' };
      uiCtx.renderSelectPopup();
      return true;
    }
    if (action === 'scene-apply') {
      const sid = actionEl.getAttribute('data-scene-id');
      if (!sid) return true;
      applySchemeScene(sid).then(() => {
        uiCtx.syncEntryStatesUI();
        uiCtx.renderMain();
        if (state.selectPopup?.type === 'sceneManager') uiCtx.renderSelectPopup();
      });
      return true;
    }
    if (action === 'scene-create') {
      openPrompt({
        title: '保存当前状态为场景',
        message: '将记录当前方案（含共享分组）内所有条目的开关状态：',
        placeholder: '如：日常聊天、战斗模式、纯写作...',
        confirmText: '保存场景',
        confirmClass: 'primary',
        onConfirm: (val) => {
          const s = saveSchemeScene(val);
          if (s) {
            state.activeSceneId = s.id;
            notify('success', `已保存场景「${s.name}」`);
            uiCtx.renderSelectPopup();
            uiCtx.renderMain();
          }
        },
      });
      return true;
    }
    if (action === 'scene-overwrite') {
      const sid = actionEl.getAttribute('data-scene-id');
      const sc = getSchemeScenes(getActiveScheme()).find((x) => x.id === sid);
      if (!sc) return true;
      confirmBySetting('saveAndApply', {
        title: '覆盖更新场景确认',
        message: `确定要用当前各条目的开关状态覆盖场景「${sc.name}」吗？`,
        confirmText: '确认覆盖',
        confirmClass: 'primary',
        onConfirm: () => {
          saveSchemeScene(sc.name, sc.id, { updateItems: true });
          notify('success', `已更新场景「${sc.name}」`);
          uiCtx.renderSelectPopup();
        },
      });
      return true;
    }
    if (action === 'scene-rename') {
      const sid = actionEl.getAttribute('data-scene-id');
      const sc = getSchemeScenes(getActiveScheme()).find((x) => x.id === sid);
      if (!sc) return true;
      openPrompt({
        title: '重命名场景',
        defaultValue: sc.name,
        confirmText: '保存',
        confirmClass: 'primary',
        onConfirm: (val) => {
          if (!String(val || '').trim()) return;
          saveSchemeScene(val, sc.id, { updateItems: false });
          uiCtx.renderSelectPopup();
          uiCtx.renderMain();
        },
      });
      return true;
    }
    if (action === 'scene-delete') {
      const sid = actionEl.getAttribute('data-scene-id');
      const sc = getSchemeScenes(getActiveScheme()).find((x) => x.id === sid);
      if (!sc) return true;
      confirmBySetting('deleteData', {
        title: '删除场景确认',
        message: `确定要删除场景「${sc.name}」吗？`,
        confirmText: '确认删除',
        onConfirm: () => {
          deleteSchemeScene(sid);
          if (state.activeSceneId === sid) state.activeSceneId = '';
          uiCtx.renderSelectPopup();
          uiCtx.renderMain();
        },
      });
      return true;
    }

    if (action === 'grule-open') {
      const gid = actionEl.getAttribute('data-group-id');
      const found = findAnyGroupNode(getActiveScheme(), gid);
      if (!found) return true;
      const cur = getGroupRule(found.group) || {
        enabled: true, source: 'all', book: '', keyword: '', isRegex: false, onlyEnabled: false, excludeKeys: [],
      };
      state.selectPopup = { type: 'groupRuleEditor', groupId: gid, draft: { ...cur, excludeKeys: cur.excludeKeys.slice() } };
      uiCtx.renderSelectPopup();
      return true;
    }
    if (state.selectPopup?.type === 'groupRuleEditor') {
      const sp = state.selectPopup;
      if (action === 'grule-toggle') {
        const f = actionEl.getAttribute('data-field');
        if (['enabled', 'isRegex', 'onlyEnabled'].includes(f)) {
          sp.draft[f] = !sp.draft[f];
          uiCtx.renderSelectPopup();
        }
        return true;
      }
      if (action === 'grule-clear-excludes') {
        sp.draft.excludeKeys = [];
        uiCtx.renderSelectPopup();
        return true;
      }
      if (action === 'grule-save') {
        const found = findAnyGroupNode(getActiveScheme(), sp.groupId);
        if (found) {
          found.group.meta = found.group.meta || {};
          found.group.meta.rule = { ...sp.draft, keyword: String(sp.draft.keyword || '').trim() };
          saveStore(state.store);
        }
        state.selectPopup = null;
        uiCtx.renderSelectPopup();
        uiCtx.renderMain();
        notify('success', '已保存动态规则');
        return true;
      }
    }

    if (action === 'gtrans-open') {
      const gid = actionEl.getAttribute('data-group-id');
      state.selectPopup = { type: 'groupTransfer', groupId: gid };
      uiCtx.renderSelectPopup();
      return true;
    }
    if (action === 'gtrans-exec' && state.selectPopup?.type === 'groupTransfer') {
      const op = actionEl.getAttribute('data-op');
      const target = actionEl.getAttribute('data-target');
      const ok = transferGroupToTarget(state.selectPopup.groupId, target, op);
      if (ok) {
        state.selectPopup = null;
        uiCtx.renderSelectPopup();
        uiCtx.renderMain();
        notify('success', op === 'move' ? '已移动分组' : '已复制分组');
      }
      return true;
    }

    if (action === 'gmiss-open') {
      state.selectPopup = { type: 'groupMissingFix' };
      uiCtx.renderSelectPopup();
      return true;
    }
    if (action === 'gmiss-rebind') {
      const gid = actionEl.getAttribute('data-group-id');
      const oldKey = actionEl.getAttribute('data-old-key');
      const newKey = actionEl.getAttribute('data-new-key');
      const newEntry = state.catalog.byKey.get(newKey);
      if (newEntry && replaceGroupItemRef(gid, oldKey, newEntry)) {
        notify('success', `已重绑为「${newEntry.name}」`);
        uiCtx.renderSelectPopup();
        uiCtx.renderMain();
      }
      return true;
    }
    if (action === 'gmiss-remove-one') {
      const gid = actionEl.getAttribute('data-group-id');
      const oldKey = actionEl.getAttribute('data-old-key');
      const found = findAnyGroupNode(getActiveScheme(), gid);
      if (found) {
        found.group.items = (found.group.items || []).filter((it) => (it.key || it.id) !== oldKey);
        saveStore(state.store);
        uiCtx.renderSelectPopup();
        uiCtx.renderMain();
      }
      return true;
    }
    if (action === 'gmiss-clean-all') {
      confirmBySetting('deleteData', {
        title: '一键清理失效条目确认',
        message: '确定要移除当前方案与共享分组中所有找不到的失效引用吗？（不会删除原预设或世界书条目）',
        confirmText: '确认清理',
        onConfirm: () => {
          const n = cleanupMissingItems();
          notify('success', `已清理 ${n} 个失效引用`);
          state.selectPopup = null;
          uiCtx.renderSelectPopup();
          uiCtx.renderMain();
        },
      });
      return true;
    }

    if (action === 'sam-open') {
      state.selectPopup = { type: 'schemeAutoMatch' };
      uiCtx.renderSelectPopup();
      return true;
    }
    if (action === 'sam-toggle-global') {
      state.store.extensions = state.store.extensions || {};
      state.store.extensions.autoSwitchScheme = state.store.extensions.autoSwitchScheme === false;
      saveStore(state.store);
      uiCtx.renderSelectPopup();
      return true;
    }
    if (action === 'sam-toggle') {
      const sid = actionEl.getAttribute('data-scheme-id');
      const kind = actionEl.getAttribute('data-kind');
      const ctx = getCurrentChatContext();
      const val = kind === 'chatIds' ? ctx.chatId : ctx.charName;
      if (!val || !sid) return true;
      const pool = ensureSchemesPool();
      const target = pool.find((s) => s.id === sid);
      if (!target) return true;
      target.autoMatch = target.autoMatch || { charNames: [], chatIds: [] };
      const curList = Array.isArray(target.autoMatch[kind]) ? target.autoMatch[kind] : [];
      if (curList.includes(val)) {
        target.autoMatch[kind] = curList.filter((x) => x !== val);
      } else {
        pool.forEach((s) => {
          if (s.autoMatch && Array.isArray(s.autoMatch[kind])) {
            s.autoMatch[kind] = s.autoMatch[kind].filter((x) => x !== val);
          }
        });
        target.autoMatch[kind].push(val);
      }
      saveStore(state.store);
      uiCtx.renderSelectPopup();
      return true;
    }
    if (action === 'sam-del') {
      const sid = actionEl.getAttribute('data-scheme-id');
      const kind = actionEl.getAttribute('data-kind');
      const val = actionEl.getAttribute('data-val');
      const target = ensureSchemesPool().find((s) => s.id === sid);
      if (target?.autoMatch && Array.isArray(target.autoMatch[kind])) {
        target.autoMatch[kind] = target.autoMatch[kind].filter((x) => x !== val);
        saveStore(state.store);
        uiCtx.renderSelectPopup();
      }
      return true;
    }

    return false;
  },

  handleInput(e) {
    const t = e.target;
    if (!t || state.selectPopup?.type !== 'groupRuleEditor') return false;
    if (t.id === 'td-grule-keyword') {
      state.selectPopup.draft.keyword = t.value;
      clearTimeout(state.selectPopup._timer);
      state.selectPopup._timer = setTimeout(() => {
        if (state.selectPopup?.type === 'groupRuleEditor') uiCtx.renderSelectPopup();
      }, 150);
      return true;
    }
    return false;
  },

  handleChange(e) {
    const t = e.target;
    if (!t || state.selectPopup?.type !== 'groupRuleEditor') return false;
    if (t.id === 'td-grule-source') {
      state.selectPopup.draft.source = t.value;
      uiCtx.renderSelectPopup();
      return true;
    }
    if (t.id === 'td-grule-book') {
      state.selectPopup.draft.book = t.value;
      uiCtx.renderSelectPopup();
      return true;
    }
    return false;
  },
};
