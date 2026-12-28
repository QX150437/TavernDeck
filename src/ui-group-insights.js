import { TYPE_LABELS, escapeHtml, genId, cloneItemRef, notify, getST, callTH, hasTH } from './utils.js';
import {
  state, saveStore, getActiveScheme, findGroupNode, updateSceneLink, insertGroupsIntoScheme,
} from './store.js';
import {
  getGroupEffectiveRefs, resolveGroupItemStatus, computeSceneDiff,
  collectSchemeUnassignedItems, applySceneStates, refreshAllCatalogs,
} from './catalog.js';
import { estimateTokens } from './ai-usage-store.js';
import { ICONS, uiCtx, openConfirm, withBtnLoading } from './ui-common.js';

let lastLinkedChatKey = '';

export function formatTokensShort(n) {
  const num = Math.max(0, Math.round(Number(n) || 0));
  if (num >= 1000) return `${(num / 1000).toFixed(1)}k`;
  return String(num);
}

function estimateCatalogItemTokens(entry) {
  if (!entry || !entry.raw) return 0;
  let txt = '';
  if (typeof entry.raw.content === 'string') txt = entry.raw.content;
  else if (typeof entry.raw.replace_string === 'string') txt = entry.raw.replace_string;
  return txt ? estimateTokens(txt) : 0;
}

export function estimateGroupTokens(group, activeScheme = getActiveScheme(), includeChildren = true) {
  let sum = 0;
  const seen = new Set();
  const walk = (node) => {
    if (!node || node.meta?.kind === 'divider') return;
    getGroupEffectiveRefs(node).forEach(({ ref }) => {
      const entry = resolveGroupItemStatus(ref, activeScheme).entry;
      if (!entry || !entry.enabled || seen.has(entry.key)) return;
      seen.add(entry.key);
      sum += estimateCatalogItemTokens(entry);
    });
    if (includeChildren && Array.isArray(node.children)) node.children.forEach(walk);
  };
  walk(group);
  return sum;
}

export function estimateSceneTokens(scene) {
  let sum = 0;
  Object.entries(scene?.states || {}).forEach(([k, on]) => {
    if (!on) return;
    const entry = state.catalog.byKey.get(k);
    if (entry) sum += estimateCatalogItemTokens(entry);
  });
  return sum;
}

function getCurrentCharAndChat() {
  let charName = '';
  let chatId = '';
  try {
    if (hasTH('getCurrentCharacterName')) charName = String(callTH('getCurrentCharacterName') || '').trim();
  } catch (e) {}
  try {
    const st = getST();
    chatId = String(st?.getCurrentChatId?.() || st?.chatId || '').trim();
  } catch (e) {}
  return { charName, chatId };
}

export function checkAndHandleLinkedScene() {
  const { charName, chatId } = getCurrentCharAndChat();
  const curKey = `${charName}::${chatId}`;
  if (!charName && !chatId) return;
  if (curKey === lastLinkedChatKey) return;
  lastLinkedChatKey = curKey;

  const scheme = getActiveScheme();
  const scenes = scheme?.scenes || [];
  let matched = chatId ? scenes.find((sc) => sc.chatId && sc.chatId === chatId) : null;
  if (!matched && charName) matched = scenes.find((sc) => !sc.chatId && sc.charName && sc.charName === charName);
  if (!matched) return;

  const diff = computeSceneDiff(matched, scheme);
  if (diff.toEnable.length === 0 && diff.toDisable.length === 0) return;

  if (matched.autoApply) {
    applySceneStates(matched, null, { bypassLock: true }).then(() => {
      if (state.panelOpen) uiCtx.renderMain();
      if (state.liteOpen) uiCtx.syncLiteEntryStatesUI();
    });
    return;
  }

  openConfirm({
    title: '检测到关联快捷场景',
    message: `当前${chatId && matched.chatId === chatId ? '对话' : `角色「${charName}」`}已关联场景「${matched.name}」，将开启 ${diff.toEnable.length} 项 / 关闭 ${diff.toDisable.length} 项，是否立即切换？`,
    confirmText: '立即切换',
    confirmClass: 'primary',
    onConfirm: () => {
      applySceneStates(matched, null, { bypassLock: true }).then(() => {
        if (state.panelOpen) uiCtx.renderMain();
        if (state.liteOpen) uiCtx.syncLiteEntryStatesUI();
      });
    },
  });
}

function collectFlatGroups(groups, depth = 0, out = []) {
  (groups || []).forEach((g) => {
    if (g.meta?.kind !== 'divider') out.push({ id: g.id, name: g.name, depth });
    if (Array.isArray(g.children) && g.children.length > 0) collectFlatGroups(g.children, depth + 1, out);
  });
  return out;
}

function buildUnassignedRowsHtml(sp) {
  const src = sp.source || 'all';
  const q = (sp.query || '').trim().toLowerCase();
  const list = (sp.items || []).filter((it) => {
    if (src !== 'all' && it.type !== src) return false;
    if (!q) return true;
    return `${it.name} ${it.folder} ${it.key}`.toLowerCase().includes(q);
  });
  sp._visibleKeys = list.map((x) => x.key);
  if (list.length === 0) return "<div class='td-group-empty'>当前筛选下没有未归组条目 🎉</div>";
  return list.map((it) => {
    const checked = sp.selectedKeys.has(it.key);
    return `
      <div class='td-picker-row ${checked ? 'checked' : ''}' style='min-height:40px;padding:7px 10px;'>
        <div class='td-picker-left'>
          <input type='checkbox' class='td-checkbox' data-action='gi-ua-toggle' data-item-key='${escapeHtml(it.key)}' ${checked ? 'checked' : ''} />
          <span class='td-item-name' title='${escapeHtml(it.name)}'>${it.folder ? `[${escapeHtml(it.folder)}] ` : ''}${escapeHtml(it.name)}</span>
          <span class='td-src-badge'>${escapeHtml(TYPE_LABELS[it.type] || it.type)}</span>
          ${it.enabled ? "<span class='td-mode-tag multi'>启用</span>" : ''}
        </div>
      </div>`;
  }).join('');
}

function renderUnassignedPopup(sp, selectLayerEl) {
  const flat = collectFlatGroups(getActiveScheme().groups);
  const src = sp.source || 'all';
  const rowsHtml = buildUnassignedRowsHtml(sp);
  const targetOpts = flat.length > 0
    ? flat.map((g) => `<option value='${escapeHtml(g.id)}' ${g.id === sp.targetGroupId ? 'selected' : ''}>${'  '.repeat(g.depth)}${escapeHtml(g.name)}</option>`).join('')
    : "<option value=''>暂无分组（请点右侧新建）</option>";

  selectLayerEl.innerHTML = `
    <div class='td-modal td-modal-tall'>
      <div class='td-modal-head'>
        <div class='td-modal-title'>${ICONS.layers} 未归组条目 (${(sp.items || []).length})</div>
        <button type='button' class='td-icon-btn' data-action='close-select-popup'>${ICONS.close}</button>
      </div>
      <div class='td-modal-body td-picker-body' style='gap:7px;'>
        <div class='td-source-tabs cols-5'>
          ${[['all', '全部'], ['preset', '预设'], ['worldbook', '世界书'], ['script', '脚本'], ['regex', '正则']].map(([k, lb]) => (
            `<button type='button' class='td-source-tab ${src === k ? 'active' : ''}' data-action='gi-ua-source' data-source='${k}'>${lb}</button>`
          )).join('')}
        </div>
        <div style='display:flex;gap:5px;align-items:center;flex-shrink:0;'>
          <input type='text' class='td-input' id='td-gi-ua-search' placeholder='搜索未归组条目...' value='${escapeHtml(sp.query || '')}' style='flex:1;height:30px;font-size:12.5px;' />
          <button type='button' class='td-chip sm' data-action='gi-ua-sel-vis'>全选</button>
          <button type='button' class='td-chip sm' data-action='gi-ua-clr-vis'>清空</button>
        </div>
        <div class='td-picker-list td-scroll'>${rowsHtml}</div>
        <div class='td-compact-bar' style='padding-top:4px;border-top:1px dashed var(--td-border);'>
          <select class='td-select' id='td-gi-ua-target' style='flex:1;min-width:120px;'>${targetOpts}</select>
          <button type='button' class='td-btn sm primary' data-action='gi-ua-add-to-group' ${flat.length === 0 ? 'disabled' : ''}>追加到分组</button>
          <button type='button' class='td-btn sm warn' data-action='gi-ua-create-group'>新建为分组</button>
        </div>
      </div>
      <div class='td-modal-foot'>
        <span style='margin-right:auto;font-size:12px;color:var(--td-text-muted);' data-role='gi-ua-count'>已选 ${sp.selectedKeys.size} 项</span>
        <button type='button' class='td-btn' data-action='close-select-popup'>关闭</button>
      </div>
    </div>`;
  uiCtx.syncOverlayBounds();
}

function renderScenePreviewPopup(sp, selectLayerEl) {
  const scheme = getActiveScheme();
  const list = sp.groupId ? (findGroupNode(scheme.groups, sp.groupId)?.group?.meta?.scenes || []) : (scheme.scenes || []);
  const sc = list.find((s) => s.id === sp.sceneId);
  if (!sc) { state.selectPopup = null; uiCtx.renderSelectPopup(); return; }
  const diff = computeSceneDiff(sc, scheme);
  const tok = estimateSceneTokens(sc);

  const sec = (title, arr, cls) => arr.length === 0 ? '' : `
    <div class='td-diff-sec'>
      <div class='td-diff-sec-head'>${title} (${arr.length})</div>
      <div style='display:flex;flex-wrap:wrap;gap:4px;'>
        ${arr.map((n) => `<span class='td-mode-tag ${cls}' style='font-weight:600;'>${escapeHtml(n)}</span>`).join('')}
      </div>
    </div>`;

  selectLayerEl.innerHTML = `
    <div class='td-modal td-modal-sm'>
      <div class='td-modal-head'>
        <div class='td-modal-title'>场景差异预览 · ${escapeHtml(sc.name)}</div>
        <button type='button' class='td-icon-btn' data-action='close-select-popup'>${ICONS.close}</button>
      </div>
      <div class='td-modal-body' style='gap:8px;'>
        <div style='font-size:12px;color:var(--td-text-muted);'>
          预计开启 <strong>${diff.toEnable.length}</strong> 项 · 关闭 <strong>${diff.toDisable.length}</strong> 项 · 跳过锁定 <strong>${diff.skippedLocked.length}</strong> 项 · 估算约 <strong>~${formatTokensShort(tok)}</strong> tok
        </div>
        ${diff.toEnable.length === 0 && diff.toDisable.length === 0 ? "<div class='td-group-empty'>当前开关状态已与该场景一致。</div>" : ''}
        ${sec('将开启', diff.toEnable, 'ok')}
        ${sec('将关闭', diff.toDisable, 'del')}
        ${sec('已锁定（将跳过关闭）', diff.skippedLocked, 'single')}
        ${sec('未找到条目', diff.missing, 'is-ignored')}
      </div>
      <div class='td-modal-foot'>
        <button type='button' class='td-btn' data-action='gi-back-to-scenes'>返回</button>
        <button type='button' class='td-btn primary' data-action='gi-confirm-apply-scene' ${diff.toEnable.length === 0 && diff.toDisable.length === 0 ? 'disabled' : ''}>确认切换</button>
      </div>
    </div>`;
  uiCtx.syncOverlayBounds();
}

function renderSceneLinkPopup(sp, selectLayerEl) {
  const scheme = getActiveScheme();
  const list = sp.groupId ? (findGroupNode(scheme.groups, sp.groupId)?.group?.meta?.scenes || []) : (scheme.scenes || []);
  const sc = list.find((s) => s.id === sp.sceneId);
  if (!sc) { state.selectPopup = null; uiCtx.renderSelectPopup(); return; }
  const cur = getCurrentCharAndChat();

  selectLayerEl.innerHTML = `
    <div class='td-modal td-modal-sm'>
      <div class='td-modal-head'>
        <div class='td-modal-title'>${ICONS.link} 场景自动联动 · ${escapeHtml(sc.name)}</div>
        <button type='button' class='td-icon-btn' data-action='close-select-popup'>${ICONS.close}</button>
      </div>
      <div class='td-modal-body' style='gap:9px;'>
        <div class='td-field'>
          <div style='display:flex;align-items:center;justify-content:space-between;'>
            <label class='td-label'>绑定角色卡名</label>
            ${cur.charName ? `<button type='button' class='td-chip sm' data-action='gi-link-fill-char' data-val='${escapeHtml(cur.charName)}'>填入当前角色</button>` : ''}
          </div>
          <input type='text' class='td-input' id='td-gi-link-char' placeholder='留空表示不限角色卡' value='${escapeHtml(sc.charName || '')}' style='height:34px;font-size:13px;' />
        </div>
        <div class='td-field'>
          <div style='display:flex;align-items:center;justify-content:space-between;'>
            <label class='td-label'>绑定当前聊天 ID（优先于角色卡）</label>
            ${cur.chatId ? `<button type='button' class='td-chip sm' data-action='gi-link-fill-chat' data-val='${escapeHtml(cur.chatId)}'>填入当前聊天</button>` : ''}
          </div>
          <input type='text' class='td-input' id='td-gi-link-chat' placeholder='留空表示对该角色所有聊天生效' value='${escapeHtml(sc.chatId || '')}' style='height:34px;font-size:13px;' />
        </div>
        <div class='td-setting-row'>
          <div>
            <div class='td-setting-title'>进入时自动切换</div>
            <div class='td-setting-desc'>关闭则弹窗轻提示询问是否切换（更安全）</div>
          </div>
          <button type='button' class='td-switch ${sc.autoApply ? 'on' : ''}' id='td-gi-link-auto' data-action='gi-link-toggle-auto'></button>
        </div>
      </div>
      <div class='td-modal-foot'>
        <button type='button' class='td-btn' data-action='gi-back-to-scenes'>返回</button>
        <button type='button' class='td-btn danger' data-action='gi-link-clear'>解除联动</button>
        <button type='button' class='td-btn primary' data-action='gi-link-save'>${ICONS.save} 保存</button>
      </div>
    </div>`;
  uiCtx.syncOverlayBounds();
}

export const groupInsightsUiModule = {
  renderSelectPopup(sp, selectLayerEl) {
    if (sp.type === 'groupUnassignedManager') { renderUnassignedPopup(sp, selectLayerEl); return true; }
    if (sp.type === 'groupScenePreview') { renderScenePreviewPopup(sp, selectLayerEl); return true; }
    if (sp.type === 'groupSceneLink') { renderSceneLinkPopup(sp, selectLayerEl); return true; }
    return false;
  },

  handleClick(e, actionEl, action) {
    if (!action.startsWith('gi-')) return false;
    e.stopPropagation();
    const sp = state.selectPopup;
    const selectLayerEl = uiCtx.getSelectLayer();
    const gp = (state.store.settings.groupPanel = state.store.settings.groupPanel || {});

    if (action === 'gi-toggle-tokens') {
      gp.showTokens = !gp.showTokens;
      saveStore(state.store);
      if (state.panelOpen) uiCtx.renderMain();
      return true;
    }
    if (action === 'gi-toggle-touch-lock') {
      gp.touchLock = !gp.touchLock;
      saveStore(state.store);
      if (state.panelOpen) uiCtx.renderMain();
      if (state.liteOpen) uiCtx.renderLitePanel();
      notify('info', gp.touchLock ? '已开启防误触锁（仅浏览/折叠/搜索）' : '已解除防误触锁');
      return true;
    }
    if (action === 'gi-open-unassigned') {
      withBtnLoading(actionEl, () => refreshAllCatalogs().then(() => {
        const items = collectSchemeUnassignedItems(getActiveScheme());
        const flat = collectFlatGroups(getActiveScheme().groups);
        state.selectPopup = {
          type: 'groupUnassignedManager', items, source: 'all', query: '',
          selectedKeys: new Set(), targetGroupId: flat[0]?.id || '', _visibleKeys: [],
        };
        uiCtx.renderSelectPopup();
      }));
      return true;
    }
    if (sp?.type === 'groupUnassignedManager') {
      if (action === 'gi-ua-source') {
        sp.source = actionEl.getAttribute('data-source') || 'all';
        uiCtx.renderSelectPopup();
        return true;
      }
      if (action === 'gi-ua-toggle') {
        const k = actionEl.getAttribute('data-item-key');
        const checked = !sp.selectedKeys.has(k);
        if (checked) sp.selectedKeys.add(k); else sp.selectedKeys.delete(k);
        actionEl.checked = checked;
        actionEl.closest('.td-picker-row')?.classList.toggle('checked', checked);
        const cntEl = selectLayerEl?.querySelector("[data-role='gi-ua-count']");
        if (cntEl) cntEl.textContent = `已选 ${sp.selectedKeys.size} 项`;
        return true;
      }
      if (action === 'gi-ua-sel-vis') {
        (sp._visibleKeys || []).forEach((k) => sp.selectedKeys.add(k));
        uiCtx.renderSelectPopup();
        return true;
      }
      if (action === 'gi-ua-clr-vis') {
        (sp._visibleKeys || []).forEach((k) => sp.selectedKeys.delete(k));
        uiCtx.renderSelectPopup();
        return true;
      }
      if (action === 'gi-ua-add-to-group' || action === 'gi-ua-create-group') {
        const picked = (sp.items || []).filter((it) => sp.selectedKeys.has(it.key));
        if (picked.length === 0) { notify('warning', '请先勾选条目'); return true; }
        if (action === 'gi-ua-create-group') {
          insertGroupsIntoScheme([{
            id: genId(), name: `补录条目 (${picked.length})`, mode: 'multi', collapsed: false,
            items: picked.map((it) => cloneItemRef(it.ref)).filter(Boolean), children: [], meta: {},
          }]);
          notify('success', `已新建分组并收录 ${picked.length} 项`);
        } else {
          const gid = selectLayerEl?.querySelector('#td-gi-ua-target')?.value || sp.targetGroupId;
          const found = findGroupNode(getActiveScheme().groups, gid);
          if (!found) { notify('warning', '未找到目标分组'); return true; }
          found.group.items = found.group.items || [];
          picked.forEach((it) => {
            const c = cloneItemRef(it.ref);
            if (c && !found.group.items.some((x) => x.key === c.key)) found.group.items.push(c);
          });
          found.group.collapsed = false;
          saveStore(state.store);
          notify('success', `已追加 ${picked.length} 项到「${found.group.name}」`);
        }
        sp.items = collectSchemeUnassignedItems(getActiveScheme());
        sp.selectedKeys = new Set();
        uiCtx.renderSelectPopup();
        if (state.panelOpen) uiCtx.renderMain();
        if (state.liteOpen) uiCtx.renderLitePanel();
        return true;
      }
    }

    if (action === 'gi-scene-preview') {
      state.selectPopup = { type: 'groupScenePreview', sceneId: actionEl.getAttribute('data-scene-id'), groupId: actionEl.getAttribute('data-group-id') || null };
      uiCtx.renderSelectPopup();
      return true;
    }
    if (action === 'gi-scene-link') {
      state.selectPopup = { type: 'groupSceneLink', sceneId: actionEl.getAttribute('data-scene-id'), groupId: actionEl.getAttribute('data-group-id') || null };
      uiCtx.renderSelectPopup();
      return true;
    }
    if (action === 'gi-back-to-scenes') {
      state.selectPopup = { type: 'groupSceneManager', groupId: sp?.groupId || null, editing: null };
      uiCtx.renderSelectPopup();
      return true;
    }
    if (action === 'gi-confirm-apply-scene' && sp?.type === 'groupScenePreview') {
      const scheme = getActiveScheme();
      const sc = (sp.groupId ? (findGroupNode(scheme.groups, sp.groupId)?.group?.meta?.scenes || []) : (scheme.scenes || [])).find((s) => s.id === sp.sceneId);
      if (!sc) return true;
      applySceneStates(sc, sp.groupId, { bypassLock: true }).then(() => {
        state.selectPopup = { type: 'groupSceneManager', groupId: sp.groupId || null, editing: null };
        uiCtx.renderSelectPopup();
        if (state.panelOpen) uiCtx.renderMain();
        if (state.liteOpen) uiCtx.syncLiteEntryStatesUI();
      });
      return true;
    }
    if (action === 'gi-link-fill-char') {
      const inp = selectLayerEl?.querySelector('#td-gi-link-char');
      if (inp) inp.value = actionEl.getAttribute('data-val') || '';
      return true;
    }
    if (action === 'gi-link-fill-chat') {
      const inp = selectLayerEl?.querySelector('#td-gi-link-chat');
      if (inp) inp.value = actionEl.getAttribute('data-val') || '';
      return true;
    }
    if (action === 'gi-link-toggle-auto') {
      actionEl.classList.toggle('on');
      return true;
    }
    if (action === 'gi-link-clear' && sp?.type === 'groupSceneLink') {
      updateSceneLink(sp.sceneId, { charName: '', chatId: '', autoApply: false }, sp.groupId);
      state.selectPopup = { type: 'groupSceneManager', groupId: sp.groupId || null, editing: null };
      uiCtx.renderSelectPopup();
      notify('info', '已解除该场景的角色/聊天联动');
      return true;
    }
    if (action === 'gi-link-save' && sp?.type === 'groupSceneLink') {
      const charName = selectLayerEl?.querySelector('#td-gi-link-char')?.value || '';
      const chatId = selectLayerEl?.querySelector('#td-gi-link-chat')?.value || '';
      const autoApply = !!selectLayerEl?.querySelector('#td-gi-link-auto')?.classList.contains('on');
      updateSceneLink(sp.sceneId, { charName, chatId, autoApply }, sp.groupId);
      state.selectPopup = { type: 'groupSceneManager', groupId: sp.groupId || null, editing: null };
      uiCtx.renderSelectPopup();
      notify('success', '已保存场景联动设置');
      return true;
    }
    return false;
  },

  handleInput(e) {
    const t = e.target;
    if (t?.id === 'td-gi-ua-search' && state.selectPopup?.type === 'groupUnassignedManager') {
      state.selectPopup.query = t.value;
      clearTimeout(t._tdGiTimer);
      t._tdGiTimer = setTimeout(() => {
        const listEl = uiCtx.getSelectLayer()?.querySelector('.td-picker-list');
        if (listEl && state.selectPopup?.type === 'groupUnassignedManager') {
          listEl.innerHTML = buildUnassignedRowsHtml(state.selectPopup);
        }
      }, 120);
      return true;
    }
    return false;
  },

  handleChange(e) {
    const t = e.target;
    if (t?.id === 'td-gi-ua-target' && state.selectPopup?.type === 'groupUnassignedManager') {
      state.selectPopup.targetGroupId = t.value;
      return true;
    }
    return false;
  },
};
