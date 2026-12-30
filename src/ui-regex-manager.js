import {
  escapeHtml, notify, hasTH, callTH, genId,
  computeLineDiff, renderDiffLinesHtml, logWarn, logError,
} from './utils.js';
import { state, saveStore } from './store.js';
import { refreshAllCatalogs } from './catalog.js';
import { buildDefaultPresetRegex, savePresetRegexes } from './preset-manager.js';
import { runAiRegexEdit, stopAiGenerationRequest } from './ai-preset-edit.js';
import { redactSecrets } from './api-manager.js';
import {
  ICONS, uiCtx, confirmBySetting, withBtnLoading, focusListRow,
  editHistory, readPreviewSnapshot, updatePreviewHistoryButtons, pushEditSnapshot,
} from './ui-common.js';
import {
  buildRegexAttrFieldsHtml, readRegexAttrFields, formatRegexAttrTags, openRegexTestPreview,
} from './ui-regex-test.js';
import {
  renderCollapsibleAiApiBoxHtml, saveSharedAiApiFieldsFromPreview, syncAiPreviewDraftInputs,
  estimateAiRequestTokens, renderAiTokenEstHtml,
} from './ui-ai-assistant.js';
import { createAutoBackupSnapshot } from './snapshot.js';
import {
  getAllSavedPresetNames, ensureAiRefDefaults, hydrateSelectedRefData,
  resolveAllSelectedReferenceItems, renderReferencePickerHtml, handleAiRefClick, handleAiRefChange,
} from './ui-ai-ref.js';
import { renderQuickInsertHtml } from './ui-snippets.js';
import { renderSearchableTextareaHtml, bindEditorSearchEvents } from './ui-editor-search.js';

let rmSearchTimer = null;
let rmAiDraftSaveTimer = null;

function encodeRegexAiSelectedKeys(keySet, regexes) {
  const out = [];
  if (!(keySet instanceof Set)) return out;
  const list = Array.isArray(regexes) ? regexes : [];
  keySet.forEach((k) => {
    const idx = Number(k);
    const r = list[idx];
    if (!r) return;
    out.push(r.id ? `id::${r.id}` : `idx::${idx}`);
  });
  return out;
}

function buildRegexAiTokenMap(regexes) {
  const map = new Map();
  (Array.isArray(regexes) ? regexes : []).forEach((r, idx) => {
    const k = String(idx);
    if (r?.id) map.set(`id::${r.id}`, k);
    map.set(`idx::${idx}`, k);
    map.set(k, k);
  });
  return map;
}

function persistRegexAiDraft(ai) {
  if (rmAiDraftSaveTimer) {
    clearTimeout(rmAiDraftSaveTimer);
    rmAiDraftSaveTimer = null;
  }
  if (!ai || ai.type !== 'regexAiEdit' || !ai.draftKey) return;
  const instruction = typeof ai.instruction === 'string' ? ai.instruction : '';
  const refExternalText = typeof ai.refExternalText === 'string' ? ai.refExternalText : '';
  const regexes = state.modal?.type === 'regexManager' ? state.modal.regexes : [];
  const selected = encodeRegexAiSelectedKeys(ai.selectedKeys, regexes);
  const refSelected = Array.from(ai.refSelectedKeys instanceof Set ? ai.refSelectedKeys : []);

  state.store.extensions = state.store.extensions || {};
  const drafts = (state.store.extensions.aiEditDrafts = state.store.extensions.aiEditDrafts || {});
  if (!instruction && !refExternalText && selected.length === 0 && refSelected.length === 0) {
    delete drafts[ai.draftKey];
    if (Object.keys(drafts).length === 0) delete state.store.extensions.aiEditDrafts;
  } else {
    drafts[ai.draftKey] = {
      instruction,
      refExternalText,
      selected,
      refSelected,
      updatedAt: Date.now(),
    };
  }
  saveStore(state.store);
}

function scheduleSaveRegexAiDraft(ai) {
  if (rmAiDraftSaveTimer) clearTimeout(rmAiDraftSaveTimer);
  rmAiDraftSaveTimer = setTimeout(() => {
    rmAiDraftSaveTimer = null;
    persistRegexAiDraft(ai);
  }, 260);
}

export function flushRegexAiDraft(previewLayerEl) {
  const pc = state.previewCtx;
  if (!pc || pc.type !== 'regexAiEdit') return;
  syncAiPreviewDraftInputs(previewLayerEl);
  persistRegexAiDraft(pc);
}

function createRegexAiEditCtx(draftKey, scopeLabel, regexes) {
  const rawDraft = draftKey ? state.store?.extensions?.aiEditDrafts?.[draftKey] : null;
  const tokenMap = buildRegexAiTokenMap(regexes);
  const selectedKeys = new Set();
  const refSelectedKeys = new Set();

  if (rawDraft && typeof rawDraft === 'object') {
    (Array.isArray(rawDraft.selected) ? rawDraft.selected : []).forEach((t) => {
      const resolved = tokenMap.get(t);
      if (resolved !== undefined) selectedKeys.add(resolved);
    });
    (Array.isArray(rawDraft.refSelected) ? rawDraft.refSelected : []).forEach((t) => {
      if (typeof t === 'string' && (t.startsWith('preset::') || t.startsWith('wb::') || t.startsWith('persona::') || t.startsWith('regex::') || t.startsWith('chat::'))) {
        refSelectedKeys.add(t);
      }
    });
  }

  const ctx = {
    type: 'regexAiEdit',
    draftKey,
    scopeLabel,
    step: 'setup',
    selectedKeys,
    refSelectedKeys,
    refSelectedData: new Map(),
    refCache: { presets: {}, worldbooks: {}, personas: null, regexes: {} },
    refLoadingBooks: {},
    refSourceType: 'regex',
    refSourceName: 'global',
    refExternalText: typeof rawDraft?.refExternalText === 'string' ? rawDraft.refExternalText : '',
    instruction: typeof rawDraft?.instruction === 'string' ? rawDraft.instruction : '',
    search: '',
    loading: false,
    results: [],
  };
  hydrateSelectedRefData(ctx);
  return ctx;
}

function scheduleRmModalRender() {
  if (rmSearchTimer) clearTimeout(rmSearchTimer);
  rmSearchTimer = setTimeout(() => {
    rmSearchTimer = null;
    uiCtx.renderModal();
  }, 120);
}

function getCurrentCharTargetInfo() {
  let charId = '';
  let charName = '';
  try {
    if (hasTH('getCurrentCharacterId')) charId = String(callTH('getCurrentCharacterId') || '');
    if (hasTH('getCurrentCharacterName')) charName = String(callTH('getCurrentCharacterName') || '');
  } catch (e) {}
  return { hasChar: !!(charId || charName), charId: charId || charName, charName: charName || charId };
}

function getScopeOptionInfo(scopeType, presetName, charInfo) {
  if (scopeType === 'global') {
    return {
      target: { type: 'global' },
      label: '全局正则',
      draftKey: 'regex::global',
    };
  }
  if (scopeType === 'character') {
    return {
      target: { type: 'character', name: charInfo.charId || 'current' },
      label: `角色卡正则 · ${charInfo.charName || '当前角色'}`,
      draftKey: `regex::char::${charInfo.charId || 'current'}`,
    };
  }
  const pName = presetName || state.presetName || 'in_use';
  const displayName = pName === 'in_use' ? `实时预设 (${state.presetName || 'in_use'})` : pName;
  return {
    target: { type: 'preset', name: pName },
    label: `预设正则 · ${displayName}`,
    draftKey: `regex::preset::${pName}`,
  };
}

function readRegexListSafe(target) {
  if (!hasTH('getTavernRegexes')) return [];
  try {
    const arr = callTH('getTavernRegexes', target);
    return Array.isArray(arr) ? JSON.parse(JSON.stringify(arr)) : [];
  } catch (e) {
    if (target?.type === 'character' && target.name !== 'current') {
      try {
        const arr = callTH('getTavernRegexes', { type: 'character', name: 'current' });
        return Array.isArray(arr) ? JSON.parse(JSON.stringify(arr)) : [];
      } catch (e2) {}
    }
    logWarn('读取正则列表失败', e);
    return [];
  }
}

function syncCatalogAfterRegexChange() {
  refreshAllCatalogs()
    .then(() => {
      if (state.panelOpen) uiCtx.renderMain();
      if (state.liteOpen) uiCtx.renderLitePanel();
    })
    .catch(() => {});
}

async function saveRegexListForScope(scopeType, presetName, list) {
  const cleanList = JSON.parse(JSON.stringify(Array.isArray(list) ? list : []));
  if (scopeType === 'preset') {
    await savePresetRegexes(presetName || state.presetName || 'in_use', cleanList, true);
    syncCatalogAfterRegexChange();
    return;
  }
  if (!hasTH('updateTavernRegexesWith')) {
    throw new Error('当前酒馆助手版本不支持 updateTavernRegexesWith 接口');
  }
  if (scopeType === 'global') {
    await callTH('updateTavernRegexesWith', () => JSON.parse(JSON.stringify(cleanList)), { type: 'global' });
    syncCatalogAfterRegexChange();
    return;
  }
  const ch = getCurrentCharTargetInfo();
  if (!ch.hasChar) throw new Error('当前未打开角色卡');
  await callTH('updateTavernRegexesWith', () => JSON.parse(JSON.stringify(cleanList)), { type: 'character', name: 'current' });
  syncCatalogAfterRegexChange();
}

function getRegexAiJobsMap() {
  if (!(state.regexAiJobs instanceof Map)) state.regexAiJobs = new Map();
  return state.regexAiJobs;
}

function stopRegexAiJobTimer(job) {
  if (job?.timerId) {
    clearInterval(job.timerId);
    job.timerId = null;
  }
}

function stopRegexAiEditJob(ai) {
  if (!ai || !ai.loading) return;
  const job = getRegexAiJobsMap().get(ai.draftKey);
  if (job) {
    job.cancelled = true;
    stopRegexAiJobTimer(job);
  }
  ai.loading = false;
  if (ai._timerId) { clearInterval(ai._timerId); ai._timerId = null; }
  try { ai._abortController?.abort(); } catch (err) {}
  if (ai._generationId) stopAiGenerationRequest(ai._generationId);
  ai._abortController = null;
  ai._generationId = '';
  if (state.panelOpen && state.previewCtx === ai) {
    uiCtx.renderPreviewModal();
  }
  notify('info', '已手动终止 AI 正则编辑请求');
}

function presentCompletedRegexAiJob(job) {
  const ai = job.aiCtx;
  const snap = job.modalSnapshot;
  const isSameRm = state.modal?.type === 'regexManager'
    && state.modal._loadedKey === snap?._loadedKey;
  const openReviewNow = () => {
    if (!isSameRm && snap) {
      const scopeInfo = getScopeOptionInfo(snap.scopeType, snap.presetName, getCurrentCharTargetInfo());
      state.modal = {
        type: 'regexManager',
        scopeType: snap.scopeType,
        presetName: snap.presetName,
        query: snap.query || '',
        regexes: readRegexListSafe(scopeInfo.target),
        _loadedKey: scopeInfo.draftKey,
      };
    }
    state.previewKey = null;
    state.snapshotDetailId = null;
    state.selectPopup = null;
    state.previewCtx = ai;
    if (!state.panelOpen) {
      uiCtx.setPanelOpen(true);
    } else {
      uiCtx.renderModal();
      uiCtx.renderPreviewModal();
    }
  };

  const isDirtyOtherModal = state.panelOpen && state.modal && !isSameRm
    && (!!state.modal.dirty || !!state.modal.session?.dirty);
  if (!isDirtyOtherModal) {
    openReviewNow();
    return;
  }

  confirmBySetting('discardDraft', {
    title: 'AI 正则编辑结果已返回',
    message: `AI 已处理完成并生成 ${ai.results.length} 条正则结果，当前正在编辑其他未保存内容，是否切换并打开检视界面？`,
    confirmText: '打开检视',
    confirmClass: 'primary',
    onConfirm: () => {
      uiCtx.confirmDiscardDirtyModal(openReviewNow);
    },
  });
}

function computeRmAiEstTokens(ai) {
  if (!ai || state.modal?.type !== 'regexManager') return 0;
  let body = '';
  (state.modal.regexes || []).forEach((r, idx) => {
    if (ai.selectedKeys?.has(String(idx)) && r) {
      body += `\n${r.script_name || ''}\n${r.find_regex || ''}\n${r.replace_string || ''}`;
    }
  });
  return estimateAiRequestTokens(ai, body);
}

function syncRmAiTokenEstDom(previewLayerEl, ai) {
  const el = previewLayerEl?.querySelector("[data-role='rm-ai-token-est']");
  if (!el || !ai) return;
  const tok = computeRmAiEstTokens(ai);
  const label = tok >= 1000 ? `${(tok / 1000).toFixed(1)}k` : String(tok);
  el.textContent = `≈ ${label} tok`;
  el.classList.toggle('is-warn', tok >= 16000 && tok < 32000);
  el.classList.toggle('is-danger', tok >= 32000);
}

function getRmAiRunLabel(ai) {
  if (!ai?.loading) return '发送给 AI 编辑';
  const sec = Math.max(0, Math.floor((Date.now() - (ai.startedAt || Date.now())) / 1000));
  return `停止生成 (${sec}s)`;
}

function ensureModalRegexes(m) {
  const charInfo = getCurrentCharTargetInfo();
  const presetNames = getAllSavedPresetNames();
  if (m.scopeType !== 'global' && m.scopeType !== 'preset' && m.scopeType !== 'character') {
    m.scopeType = 'global';
  }
  if (m.scopeType === 'character' && !charInfo.hasChar) {
    m.scopeType = 'global';
  }
  if (m.scopeType === 'preset') {
    const validPresets = ['in_use', ...presetNames];
    if (!m.presetName || !validPresets.includes(m.presetName)) {
      m.presetName = state.presetName && presetNames.includes(state.presetName) ? state.presetName : (presetNames[0] || 'in_use');
    }
  }
  const scopeInfo = getScopeOptionInfo(m.scopeType, m.presetName, charInfo);
  if (!Array.isArray(m.regexes) || m._loadedKey !== scopeInfo.draftKey) {
    m.regexes = readRegexListSafe(scopeInfo.target);
    m._loadedKey = scopeInfo.draftKey;
  }
  return { charInfo, presetNames, scopeInfo };
}

function renderRegexManagerModal(m, modalLayerEl) {
  const { charInfo, presetNames, scopeInfo } = ensureModalRegexes(m);
  const regexes = m.regexes || [];
  const q = (m.query || '').trim().toLowerCase();

  const indexed = regexes.map((r, idx) => ({ r, idx })).filter(({ r, idx }) => {
    if (!q) return true;
    return `#${idx + 1}`.includes(q)
      || (r.script_name || '').toLowerCase().includes(q)
      || (r.find_regex || '').toLowerCase().includes(q)
      || (r.replace_string || '').toLowerCase().includes(q);
  });

  const rowsHtml = indexed.map(({ r, idx }) => {
    const attrTags = formatRegexAttrTags(r);
    return `
      <div class='td-mgr-row' data-idx='${idx}'>
        <div class='td-mgr-row-head is-wrap-head'>
          <div class='td-mgr-row-left'>
            <span class='td-idx-badge'>#${idx + 1}</span>
            <span class='td-mgr-row-title is-wrap' title='${escapeHtml(r.script_name || r.id)}'>${escapeHtml(r.script_name || r.id || '未命名正则')}</span>
          </div>
          <div style='display:flex;align-items:center;gap:7px;flex-shrink:0;'>
            <button type='button' class='td-switch sm ${r.enabled ? 'on' : ''}' data-action='rm-toggle-enabled' data-idx='${idx}'></button>
          </div>
        </div>
        ${(r.find_regex || attrTags.length > 0) ? `
          <div class='td-mgr-row-sub' style='gap:4px;'>
            ${attrTags.map((t) => `<span class='td-src-badge'>${escapeHtml(t)}</span>`).join('')}
            ${r.find_regex ? `<span style='overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1;min-width:120px;'>查找: ${escapeHtml(r.find_regex)}</span>` : ''}
          </div>` : ''}
        <div class='td-mgr-row-actions'>
          <button type='button' class='td-btn sm primary' data-action='rm-edit-content' data-idx='${idx}' title='编辑查找与替换正文'>${ICONS.fileText} 内容</button>
          <button type='button' class='td-btn sm icon-only' data-action='rm-edit-attrs' data-idx='${idx}' title='编辑正则属性'>${ICONS.sliders}</button>
          <button type='button' class='td-btn sm icon-only' data-action='rm-test-regex' data-idx='${idx}' title='实时测试与渲染预览'>${ICONS.play}</button>
          <button type='button' class='td-btn sm icon-only' data-action='rm-move-before' data-idx='${idx}' title='移动到指定位置'>${ICONS.move}</button>
          <button type='button' class='td-btn sm icon-only' data-action='rm-dup' data-idx='${idx}' title='复制正则'>${ICONS.copy}</button>
          <button type='button' class='td-btn sm icon-only danger' data-action='rm-del' data-idx='${idx}' title='删除正则'>${ICONS.trash}</button>
        </div>
      </div>`;
  }).join('');

  const presetSelectHtml = m.scopeType === 'preset' ? `
    <select class='td-select' id='td-rm-preset-sel'>
      <option value='in_use' ${m.presetName === 'in_use' ? 'selected' : ''}>当前实时预设 (${escapeHtml(state.presetName || 'in_use')})</option>
      ${presetNames.map((pn) => `<option value='${escapeHtml(pn)}' ${pn === m.presetName ? 'selected' : ''}>${escapeHtml(pn)}</option>`).join('')}
    </select>` : '';

  modalLayerEl.innerHTML = `
    <div class='td-modal td-modal-tall'>
      <div class='td-modal-head'>
        <div class='td-modal-title' title='${escapeHtml(scopeInfo.label)}'>${ICONS.code} 正则管理 (${regexes.length})</div>
        <div class='td-modal-head-actions'>
          ${m.returnModal ? `<button type='button' class='td-btn sm' data-action='rm-back'${m.returnLabel ? ` title='${escapeHtml(m.returnLabel)}'` : ''}>返回</button>` : ''}
          <button type='button' class='td-icon-btn' data-action='rm-refresh' title='刷新正则列表'>${ICONS.refresh}</button>
          <button type='button' class='td-icon-btn' data-action='open-help' data-help-key='regexManager' title='功能说明'>${ICONS.help}</button>
          <button type='button' class='td-icon-btn' data-action='close-modal'>${ICONS.close}</button>
        </div>
      </div>
      <div class='td-modal-body td-picker-body' style='gap:7px;'>
        <div class='td-source-tabs' style='grid-template-columns:${charInfo.hasChar ? '1fr 1fr 1fr' : '1fr 1fr'};'>
          <button type='button' class='td-source-tab ${m.scopeType === 'global' ? 'active' : ''}' data-action='rm-set-scope' data-scope='global'>全局正则</button>
          <button type='button' class='td-source-tab ${m.scopeType === 'preset' ? 'active' : ''}' data-action='rm-set-scope' data-scope='preset'>预设正则</button>
          ${charInfo.hasChar ? `<button type='button' class='td-source-tab ${m.scopeType === 'character' ? 'active' : ''}' data-action='rm-set-scope' data-scope='character'>角色卡正则</button>` : ''}
        </div>
        ${presetSelectHtml}
        <div class='td-compact-bar'>
          <div class='td-search-input-wrap' style='flex:1;min-width:110px;'>
            <input class='td-input' id='td-rm-search' type='text' placeholder='搜索序号/名称/查找/替换...' value='${escapeHtml(m.query || '')}' style='height:30px;font-size:12.5px;padding:0 ${m.query ? '24px' : '9px'} 0 9px;border-radius:8px;' />
            ${m.query ? `<button type='button' class='td-search-clear' data-action='rm-clear-search' title='清空搜索' style='width:22px;height:22px;right:3px;'>${ICONS.close}</button>` : ''}
          </div>
          <button type='button' class='td-btn sm warn' data-action='rm-open-ai-edit' style='min-height:30px;'>${ICONS.sparkles} AI 编辑</button>
          <button type='button' class='td-btn sm primary' data-action='rm-add' style='min-height:30px;'>${ICONS.plus} 新增</button>
        </div>
        <div class='td-picker-list td-scroll'>${rowsHtml || "<div class='td-group-empty'>当前作用域暂无正则条目</div>"}</div>
      </div>
      <div class='td-modal-foot'>
        <span style='margin-right:auto;font-size:11.5px;color:var(--td-text-muted);'>${escapeHtml(scopeInfo.label)} · 即时生效</span>
        ${m.returnModal ? `<button type='button' class='td-btn' data-action='rm-back'${m.returnLabel ? ` title='${escapeHtml(m.returnLabel)}'` : ''}>返回</button>` : ''}
        <button type='button' class='td-btn primary' data-action='close-modal'>完成</button>
      </div>
    </div>`;
  uiCtx.syncOverlayBounds();
  if (typeof m._pendingFocusIdx === 'number' && m._pendingFocusIdx >= 0) {
    const focusIdx = m._pendingFocusIdx;
    m._pendingFocusIdx = -1;
    focusListRow(modalLayerEl, `.td-mgr-row[data-idx='${focusIdx}']`);
  }
}

function renderRmAiEditPreview(ai, previewLayerEl) {
  ensureAiRefDefaults(ai);
  if (ai.step === 'review') {
    const acceptedList = (ai.results || []).filter((x) => x.accepted);
    const modCnt = acceptedList.filter((x) => x.writeMode !== 'add').length;
    const addCnt = acceptedList.filter((x) => x.writeMode === 'add').length;
    const reviewRows = (ai.results || []).map((r, rIdx) => {
      const isAdd = r.writeMode === 'add';
      const oldDiffTxt = isAdd ? '' : `查找正则: ${r.oldRegex?.find_regex || ''}\n---\n${r.oldRegex?.replace_string || ''}`;
      const newDiffTxt = `查找正则: ${r.newFindRegex || ''}\n---\n${r.newReplaceString || ''}`;
      const lines = computeLineDiff(oldDiffTxt, newDiffTxt);
      const tagHtml = r.isAiNew
        ? "<span class='td-mode-tag ok'>AI 新增</span>"
        : (isAdd ? "<span class='td-mode-tag single'>新增写入</span>" : "<span class='td-mode-tag multi'>覆盖修改</span>");
      const attrTags = formatRegexAttrTags({
        source: r.newSource,
        destination: r.newDestination,
        run_on_edit: r.newRunOnEdit,
        min_depth: r.newMinDepth,
        max_depth: r.newMaxDepth,
      });
      return `
        <div class='td-mgr-row ${r.accepted ? 'is-active' : ''}'>
          <div class='td-mgr-row-head is-wrap-head'>
            <div class='td-mgr-row-left' style='flex-wrap:wrap;row-gap:4px;'>
              <input type='checkbox' class='td-checkbox' data-action='rm-ai-toggle-accept' data-ridx='${rIdx}' ${r.accepted ? 'checked' : ''} />
              ${tagHtml}
              ${!r.isAiNew ? `<span class='td-idx-badge'>#${r.index + 1}</span>` : ''}
              <span class='td-mgr-row-title is-wrap' style='flex:1 1 130px;'>${escapeHtml(r.newName)}</span>
            </div>
            <span class='td-src-badge'>${r.newEnabled ? '开' : '关'}</span>
          </div>
          ${attrTags.length > 0 ? `<div class='td-mgr-row-sub' style='gap:4px;flex-wrap:wrap;'>${attrTags.map((t) => `<span class='td-src-badge'>${escapeHtml(t)}</span>`).join('')}</div>` : ''}
          ${r.note ? `<div class='td-ai-note-box'><div class='td-ai-note-text'><strong class='td-ai-note-label'>AI 说明：</strong>${escapeHtml(r.note)}</div></div>` : ''}
          <div class='td-mgr-row-actions'>
            <button type='button' class='td-btn sm' data-action='rm-ai-test-regex' data-ridx='${rIdx}'>${ICONS.play} 测试预览</button>
            ${!r.isAiNew ? `<button type='button' class='td-btn sm ${isAdd ? 'warn' : ''}' data-action='rm-ai-toggle-mode' data-ridx='${rIdx}'>${isAdd ? '改为覆盖原条目' : '新增条目写入'}</button>` : ''}
          </div>
          <div class='td-diff-box td-scroll'>${renderDiffLinesHtml(lines, { onlyChanges: ai.diffOnlyChanges !== false })}</div>
        </div>`;
    }).join('');

    const hasAiNotes = !!(ai.summary && ai.summary.trim()) || (ai.results || []).some((x) => x.note && x.note.trim());
    const onlyChanges = ai.diffOnlyChanges !== false;
    previewLayerEl.classList.add('is-open');
    previewLayerEl.innerHTML = `
      <div class='td-modal td-modal-tall'>
        <div class='td-modal-head'>
          <div class='td-modal-title'>检视 AI 正则结果 (${acceptedList.length}/${(ai.results || []).length})</div>
          <div class='td-modal-head-actions'>
            <button type='button' class='td-btn xs ${onlyChanges ? 'primary' : ''}' data-action='rm-ai-toggle-diff-only'>${onlyChanges ? '仅看改动' : '完整全文'}</button>
            <button type='button' class='td-icon-btn' data-action='ai-open-notes' title='查看 AI 返回的整体说明与指导信息' style='${hasAiNotes ? 'color:var(--td-single);' : ''}'>${ICONS.help}</button>
            <button type='button' class='td-icon-btn' data-action='close-preview'>${ICONS.close}</button>
          </div>
        </div>
        <div class='td-modal-body td-picker-body' style='gap:7px;'>
          <div class='td-picker-list td-scroll' style='flex:1;min-height:0;overflow-y:auto;'>${reviewRows}</div>
        </div>
        <div class='td-modal-foot'>
          ${state.modal?.scopeType === 'preset' ? `<span style='display:inline-flex;align-items:center;gap:5px;font-size:11.5px;color:var(--td-text-muted);margin-right:auto;'><input type='checkbox' class='td-checkbox sm' data-action='rm-ai-toggle-backup-before-apply' ${state.store.settings.aiBackupBeforeApply !== false ? 'checked' : ''} /><span>写回前自动备份</span></span>` : ''}
          <button type='button' class='td-btn' data-action='rm-ai-back-setup'>返回修改需求</button>
          <button type='button' class='td-btn primary' data-action='rm-ai-apply'>${ICONS.check} 保存写回（改 ${modCnt} · 新增 ${addCnt}）</button>
        </div>
      </div>`;
    uiCtx.syncOverlayBounds();
    return;
  }

  const regexes = state.modal?.regexes || [];
  const q = (ai.search || '').trim().toLowerCase();
  const visible = regexes.map((r, idx) => ({ r, idx })).filter(({ r, idx }) => (
    !q || `#${idx + 1}`.includes(q) || (r.script_name || '').toLowerCase().includes(q) || (r.find_regex || '').toLowerCase().includes(q)
  ));
  const anySubExpanded = !!ai.apiExpanded || !!ai.refExpanded;

  previewLayerEl.classList.add('is-open');
  previewLayerEl.innerHTML = `
    <div class='td-modal td-modal-tall'>
      <div class='td-modal-head'>
        <div class='td-modal-title'>AI 编辑正则 · ${escapeHtml(ai.scopeLabel || '')}</div>
        <div class='td-modal-head-actions'>
          <button type='button' class='td-btn xs warn' data-action='rm-ai-clear-all' title='一键清空参考条目、外部参考、指令与待编辑勾选'>全部清空</button>
          <button type='button' class='td-icon-btn' data-action='close-preview'>${ICONS.close}</button>
        </div>
      </div>
      <div class='td-modal-body ${anySubExpanded ? '' : 'td-picker-body'}' style='gap:7px;'>
        ${renderCollapsibleAiApiBoxHtml(ai)}
        ${renderReferencePickerHtml(ai)}
        <div class='td-field' style='flex-shrink:0;gap:5px;'>
          <div class='td-ai-sec-row'>
            <label class='td-label' style='margin:0;'>修改 / 生成指令</label>
            <button type='button' class='td-chip sm' data-action='rm-ai-clear-instruction' ${ai.instruction ? '' : 'disabled'}>清除</button>
          </div>
          <textarea class='td-textarea' id='td-rm-ai-instruction' style='min-height:110px;height:125px;padding:8px 10px;font-size:13px;font-family:inherit;' placeholder='输入正则修改或新建指令；也可粘贴 HTML 卡片/样本到上方参考区域...' >${escapeHtml(ai.instruction || '')}</textarea>
        </div>
        <div class='td-field' style='flex:1;min-height:${anySubExpanded ? '180px' : '0'};display:flex;flex-direction:column;gap:5px;'>
          <div class='td-ai-sec-row'>
            <div style='display:flex;align-items:center;gap:5px;'>
              <label class='td-label' data-role='rm-ai-sel-label' style='margin:0;white-space:nowrap;'>待编辑正则 (已选 ${ai.selectedKeys.size})</label>
              <button type='button' class='td-chip sm' data-action='rm-ai-select-all' title='全选当前可见正则'>全选</button>
              <button type='button' class='td-chip sm' data-action='rm-ai-clear-selected' ${ai.selectedKeys.size > 0 ? '' : 'disabled'}>清除</button>
            </div>
            <input class='td-input' id='td-rm-ai-search' type='text' placeholder='筛选正则...' value='${escapeHtml(ai.search || '')}' style='flex:1;max-width:160px;height:28px;font-size:12px;border-radius:8px;' />
          </div>
          <div class='td-picker-list td-scroll' style='border:1px solid var(--td-border);border-radius:10px;padding:5px;min-height:130px;'>
            ${visible.map(({ r, idx }) => {
              const k = String(idx);
              const chk = ai.selectedKeys.has(k);
              return `
                <div class='td-picker-row ${chk ? 'checked' : ''}' style='min-height:34px;padding:5px 8px;'>
                  <div class='td-picker-left'>
                    <input type='checkbox' class='td-checkbox' data-action='rm-ai-toggle-item' data-idx='${idx}' ${chk ? 'checked' : ''} />
                    <span class='td-idx-badge'>#${idx + 1}</span>
                    <span class='td-item-name' style='font-size:12.5px;'>${escapeHtml(r.script_name || r.id || '未命名正则')}</span>
                  </div>
                  <button type='button' class='td-icon-btn' data-action='rm-test-regex' data-idx='${idx}' title='测试正则'>${ICONS.play}</button>
                </div>`;
            }).join('') || "<div class='td-group-empty'>无匹配正则条目</div>"}
          </div>
        </div>
      </div>
      ${ai.lastError && !ai.loading ? `
        <div class='td-ai-error-bar'>
          <span class='td-ai-error-msg' title='${escapeHtml(ai.lastError.message)}'>上次请求失败：${escapeHtml(ai.lastError.message)}</span>
          <div class='td-ai-error-btns'>
            <button type='button' class='td-btn xs danger' data-action='ai-view-error'>查看报错</button>
            <button type='button' class='td-btn xs' data-action='ai-copy-error'>复制</button>
            <button type='button' class='td-icon-btn' data-action='ai-clear-error' style='width:22px;height:22px;'>${ICONS.close}</button>
          </div>
        </div>` : ''}
      <div class='td-modal-foot'>
        ${renderAiTokenEstHtml(computeRmAiEstTokens(ai), 'rm-ai-token-est')}
        <button type='button' class='td-btn' data-action='close-preview'>取消</button>
        ${Array.isArray(ai.results) && ai.results.length > 0 ? `<button type='button' class='td-btn warn' data-action='rm-ai-goto-review' ${ai.loading ? 'disabled' : ''}>返回检视 (${ai.results.length})</button>` : ''}
        <button type='button' class='td-btn ${ai.loading ? 'danger' : 'primary'}' data-action='rm-ai-run'>${escapeHtml(getRmAiRunLabel(ai))}</button>
      </div>
    </div>`;
  uiCtx.syncOverlayBounds();
}

export const regexManagerUiModule = {
  renderModal(m, modalLayerEl) {
    if (m.type === 'regexManager') {
      renderRegexManagerModal(m, modalLayerEl);
      return true;
    }
    return false;
  },

  renderPreview(previewLayerEl) {
    const pc = state.previewCtx;
    if (!pc) return false;
    if (pc.type === 'rmRegexContentEdit' && state.modal?.type === 'regexManager') {
      const r = pc.regex;
      previewLayerEl.classList.add('is-open');
      previewLayerEl.innerHTML = `
        <div class='td-modal td-modal-tall'>
          <div class='td-modal-head'>
            <div class='td-modal-title'>编辑正则内容 · #${pc.idx + 1} ${escapeHtml(r.script_name || r.id)}</div>
            <div class='td-modal-head-actions'>
              <button class='td-icon-btn' data-action='preview-undo' title='撤销' disabled>${ICONS.undo}</button>
              <button class='td-icon-btn' data-action='preview-redo' title='重做' disabled>${ICONS.redo}</button>
              <button class='td-icon-btn' data-action='close-preview'>${ICONS.close}</button>
            </div>
          </div>
          <div class='td-modal-body'>
            <div class='td-field'><label class='td-label'>正则名称</label><input class='td-input' id='td-edit-name' type='text' value='${escapeHtml(r.script_name || '')}' /></div>
            <div class='td-field'><label class='td-label'>查找正则 (Find Regex)</label><input class='td-input' id='td-edit-find-regex' type='text' value='${escapeHtml(r.find_regex || '')}' /></div>
            <div class='td-field' style='flex:1;display:flex;flex-direction:column;min-height:0;'>
              <label class='td-label'>替换为 (Replace String · 支持撤销/重做)</label>
              ${renderQuickInsertHtml('td-edit-replace-string')}
              ${renderSearchableTextareaHtml({ id: 'td-edit-replace-string', value: r.replace_string || '', minHeight: '180px' })}
            </div>
          </div>
          <div class='td-modal-foot'>
            <button type='button' class='td-btn' data-action='rm-test-cur-regex' style='margin-right:auto;'>${ICONS.play} 测试正则</button>
            <button type='button' class='td-btn' data-action='close-preview'>取消</button>
            <button type='button' class='td-btn primary' data-action='rm-save-content'>${ICONS.save} 保存修改</button>
          </div>
        </div>`;
      bindEditorSearchEvents(previewLayerEl);
      editHistory.stack = [readPreviewSnapshot()];
      editHistory.index = 0;
      updatePreviewHistoryButtons();
      uiCtx.syncOverlayBounds();
      return true;
    }

    if (pc.type === 'rmRegexEdit' && state.modal?.type === 'regexManager') {
      const r = pc.regex;
      const isNew = !!pc.isNew;
      previewLayerEl.classList.add('is-open');
      previewLayerEl.innerHTML = `
        <div class='td-modal td-modal-tall'>
          <div class='td-modal-head'>
            <div class='td-modal-title'>${isNew ? '新增正则' : `正则属性 · ${escapeHtml(r.script_name || r.id)}`}</div>
            <div class='td-modal-head-actions'>
              ${isNew ? `<button class='td-icon-btn' data-action='preview-undo' title='撤销' disabled>${ICONS.undo}</button><button class='td-icon-btn' data-action='preview-redo' title='重做' disabled>${ICONS.redo}</button>` : ''}
              <button class='td-icon-btn' data-action='close-preview'>${ICONS.close}</button>
            </div>
          </div>
          <div class='td-modal-body'>
            <div style='display:flex;gap:8px;align-items:center;'>
              <div class='td-field' style='flex:1;'><label class='td-label'>正则名称</label><input class='td-input' id='td-edit-name' type='text' value='${escapeHtml(r.script_name || '')}' /></div>
              <div style='display:inline-flex;align-items:center;gap:6px;font-size:12.5px;font-weight:600;padding-top:18px;flex-shrink:0;'><input type='checkbox' class='td-checkbox' id='td-rm-r-enabled' ${r.enabled ? 'checked' : ''} /><span>启用</span></div>
            </div>
            ${buildRegexAttrFieldsHtml(r, 'td-rm-r')}
            ${isNew ? `
              <div class='td-field'><label class='td-label'>查找正则 (Find Regex)</label><input class='td-input' id='td-edit-find-regex' type='text' value='${escapeHtml(r.find_regex || '')}' /></div>
              <div class='td-field' style='flex:1;display:flex;flex-direction:column;min-height:140px;'>
                <label class='td-label'>替换为 (Replace String)</label>
                ${renderQuickInsertHtml('td-edit-replace-string')}
                ${renderSearchableTextareaHtml({ id: 'td-edit-replace-string', value: r.replace_string || '', minHeight: '120px' })}
              </div>` : ''}
          </div>
          <div class='td-modal-foot'>
            <button type='button' class='td-btn' data-action='close-preview'>取消</button>
            <button type='button' class='td-btn primary' data-action='rm-save-attrs'>${ICONS.save} ${isNew ? '创建正则' : '保存属性'}</button>
          </div>
        </div>`;
      if (isNew) {
        bindEditorSearchEvents(previewLayerEl);
        editHistory.stack = [readPreviewSnapshot()];
        editHistory.index = 0;
        updatePreviewHistoryButtons();
      } else {
        editHistory.stack = [];
        editHistory.index = -1;
      }
      uiCtx.syncOverlayBounds();
      return true;
    }

    if (pc.type === 'regexAiEdit' && state.modal?.type === 'regexManager') {
      renderRmAiEditPreview(pc, previewLayerEl);
      return true;
    }
    return false;
  },

  handleClick(e, actionEl, action) {
    const previewLayerEl = uiCtx.getPreviewLayer();

    if (action === 'open-regex-manager') {
      const scopeType = actionEl.getAttribute('data-scope') || 'global';
      const presetName = actionEl.getAttribute('data-preset') || state.presetName || 'in_use';
      state.modal = { type: 'regexManager', scopeType, presetName, query: '', regexes: null, _loadedKey: '' };
      uiCtx.renderModal();
      return true;
    }

    if (state.modal?.type === 'regexManager') {
      const m = state.modal;
      if (action === 'rm-back' && m.returnModal) {
        const returnModal = m.returnModal;
        const returnPreviewCtx = m.returnPreviewCtx;
        state.modal = returnModal;
        if (returnPreviewCtx) {
          state.previewCtx = returnPreviewCtx;
          uiCtx.renderPreviewModal();
        }
        uiCtx.renderModal();
        return true;
      }
      if (action === 'rm-set-scope') {
        m.scopeType = actionEl.getAttribute('data-scope') || 'global';
        m._loadedKey = '';
        m.query = '';
        uiCtx.renderModal();
        return true;
      }
      if (action === 'rm-refresh') {
        m._loadedKey = '';
        uiCtx.renderModal();
        notify('success', '正则列表已刷新');
        return true;
      }
      if (action === 'rm-clear-search') {
        m.query = '';
        uiCtx.renderModal();
        return true;
      }
      if (action === 'rm-toggle-enabled') {
        const idx = Number(actionEl.getAttribute('data-idx'));
        const r = m.regexes?.[idx];
        if (!r) return true;
        r.enabled = !r.enabled;
        saveRegexListForScope(m.scopeType, m.presetName, m.regexes)
          .then(() => { actionEl.classList.toggle('on', !!r.enabled); })
          .catch((err) => { r.enabled = !r.enabled; logError('切换正则状态失败', err); notify('error', err.message || String(err)); });
        return true;
      }
      if (action === 'rm-add') {
        state.previewKey = null;
        state.snapshotDetailId = null;
        state.previewCtx = { type: 'rmRegexEdit', idx: -1, isNew: true, regex: buildDefaultPresetRegex({ script_name: '新正则' }) };
        uiCtx.renderPreviewModal();
        return true;
      }
      if (action === 'rm-edit-content') {
        const idx = Number(actionEl.getAttribute('data-idx'));
        const r = m.regexes?.[idx];
        if (!r) return true;
        state.previewKey = null;
        state.snapshotDetailId = null;
        state.previewCtx = { type: 'rmRegexContentEdit', idx, regex: JSON.parse(JSON.stringify(r)) };
        uiCtx.renderPreviewModal();
        return true;
      }
      if (action === 'rm-edit-attrs') {
        const idx = Number(actionEl.getAttribute('data-idx'));
        const r = m.regexes?.[idx];
        if (!r) return true;
        state.previewKey = null;
        state.snapshotDetailId = null;
        state.previewCtx = { type: 'rmRegexEdit', idx, isNew: false, regex: JSON.parse(JSON.stringify(r)) };
        uiCtx.renderPreviewModal();
        return true;
      }
      if (action === 'rm-test-regex') {
        const idx = Number(actionEl.getAttribute('data-idx'));
        const r = m.regexes?.[idx];
        if (!r) return true;
        const retCtx = state.previewCtx?.type === 'regexAiEdit' ? state.previewCtx : null;
        openRegexTestPreview({
          title: `#${idx + 1} ${r.script_name || r.id}`,
          findRegex: r.find_regex || '',
          replaceString: r.replace_string || '',
          trimStrings: r.trim_strings || [],
          returnPreviewCtx: retCtx,
          onApplyBack: (next) => {
            const target = m.regexes?.[idx];
            if (target) {
              target.find_regex = next.find_regex;
              target.replace_string = next.replace_string;
              saveRegexListForScope(m.scopeType, m.presetName, m.regexes)
                .then(() => { if (state.modal?.type === 'regexManager') uiCtx.renderModal(); })
                .catch((err) => notify('error', err.message || String(err)));
            }
          },
        });
        return true;
      }
      if (action === 'rm-move-before') {
        const idx = Number(actionEl.getAttribute('data-idx'));
        state.selectPopup = {
          type: 'moveRegexTarget',
          fromIndices: [idx],
          onAfterMove: () => {
            saveRegexListForScope(m.scopeType, m.presetName, m.regexes)
              .then(() => {
                uiCtx.renderModal();
                notify('success', '已调整正则顺序');
              })
              .catch((err) => { logError('移动正则失败', err); notify('error', err.message || String(err)); });
          },
        };
        uiCtx.renderSelectPopup();
        return true;
      }
      if (action === 'rm-dup') {
        const idx = Number(actionEl.getAttribute('data-idx'));
        const src = m.regexes?.[idx];
        if (!src) return true;
        const copy = JSON.parse(JSON.stringify(src));
        copy.id = genId();
        copy.script_name = `${copy.script_name || '正则'} (副本)`;
        m.regexes.splice(idx + 1, 0, copy);
        m.query = '';
        m._pendingFocusIdx = idx + 1;
        saveRegexListForScope(m.scopeType, m.presetName, m.regexes)
          .then(() => { uiCtx.renderModal(); notify('success', '已复制正则条目'); })
          .catch((err) => { logError('复制正则失败', err); notify('error', err.message || String(err)); });
        return true;
      }
      if (action === 'rm-del') {
        const idx = Number(actionEl.getAttribute('data-idx'));
        const r = m.regexes?.[idx];
        if (!r) return true;
        confirmBySetting('deleteData', {
          title: '删除正则确认',
          message: `确定要永久删除正则 #${idx + 1}「${r.script_name || r.id}」吗？`,
          confirmText: '确认删除',
          confirmClass: 'danger',
          onConfirm: () => {
            m.regexes.splice(idx, 1);
            saveRegexListForScope(m.scopeType, m.presetName, m.regexes)
              .then(() => { uiCtx.renderModal(); notify('info', '已删除正则条目'); })
              .catch((err) => { logError('删除正则失败', err); notify('error', err.message || String(err)); });
          },
        });
        return true;
      }
      if (action === 'rm-open-ai-edit') {
        const { scopeInfo } = ensureModalRegexes(m);
        const draftKey = scopeInfo.draftKey;
        const existingJob = draftKey ? getRegexAiJobsMap().get(draftKey) : null;
        state.previewKey = null;
        state.snapshotDetailId = null;
        if (existingJob?.aiCtx && existingJob.aiCtx.type === 'regexAiEdit' && (
          existingJob.aiCtx.loading
          || existingJob.aiCtx.lastError
          || (Array.isArray(existingJob.aiCtx.results) && existingJob.aiCtx.results.length > 0)
        )) {
          state.previewCtx = existingJob.aiCtx;
        } else {
          state.previewCtx = createRegexAiEditCtx(draftKey, scopeInfo.label, m.regexes);
        }
        uiCtx.renderPreviewModal();
        return true;
      }
    }

    if (state.previewCtx?.type === 'rmRegexContentEdit' && state.modal?.type === 'regexManager') {
      const m = state.modal;
      const pc = state.previewCtx;
      if (action === 'rm-test-cur-regex') {
        const snap = readPreviewSnapshot();
        pc.regex.script_name = (snap?.name || '').trim() || pc.regex.script_name;
        pc.regex.find_regex = snap?.find_regex ?? '';
        pc.regex.replace_string = snap?.replace_string ?? '';
        openRegexTestPreview({
          title: pc.regex.script_name || `正则 #${pc.idx + 1}`,
          findRegex: pc.regex.find_regex,
          replaceString: pc.regex.replace_string,
          trimStrings: pc.regex.trim_strings || [],
          returnPreviewCtx: pc,
          onApplyBack: (next) => {
            pc.regex.find_regex = next.find_regex;
            pc.regex.replace_string = next.replace_string;
          },
        });
        return true;
      }
      if (action === 'rm-save-content') {
        pushEditSnapshot(true);
        const snap = readPreviewSnapshot();
        const target = m.regexes?.[pc.idx];
        if (!target || !snap) return true;
        if (snap.name.trim()) target.script_name = snap.name.trim();
        target.find_regex = snap.find_regex ?? '';
        target.replace_string = snap.replace_string ?? '';
        withBtnLoading(actionEl, () => saveRegexListForScope(m.scopeType, m.presetName, m.regexes)
          .then(() => {
            state.previewCtx = null;
            uiCtx.renderPreviewModal();
            uiCtx.renderModal();
            notify('success', `已保存正则「${target.script_name}」`);
          })
          .catch((err) => { logError('保存正则失败', err); notify('error', err.message || String(err)); }), '保存中...');
        return true;
      }
    }

    if (state.previewCtx?.type === 'rmRegexEdit' && state.modal?.type === 'regexManager') {
      const m = state.modal;
      const pc = state.previewCtx;
      if (action === 'rm-save-attrs') {
        if (pc.isNew) pushEditSnapshot(true);
        const snap = readPreviewSnapshot();
        const r = JSON.parse(JSON.stringify(pc.regex));
        r.script_name = (snap?.name || '').trim() || r.script_name || '未命名正则';
        r.enabled = !!previewLayerEl?.querySelector('#td-rm-r-enabled')?.checked;
        Object.assign(r, readRegexAttrFields(previewLayerEl, 'td-rm-r'));
        if (pc.isNew || previewLayerEl?.querySelector('#td-edit-find-regex')) r.find_regex = snap?.find_regex ?? '';
        if (pc.isNew || previewLayerEl?.querySelector('#td-edit-replace-string')) r.replace_string = snap?.replace_string ?? '';

        if (pc.isNew) {
          m.regexes.push(r);
          m.query = '';
          m._pendingFocusIdx = m.regexes.length - 1;
        } else {
          m.regexes[pc.idx] = r;
        }
        withBtnLoading(actionEl, () => saveRegexListForScope(m.scopeType, m.presetName, m.regexes)
          .then(() => {
            state.previewCtx = null;
            uiCtx.renderPreviewModal();
            uiCtx.renderModal();
            notify('success', pc.isNew ? `已新增正则「${r.script_name}」` : `已保存正则属性「${r.script_name}」`);
          })
          .catch((err) => { logError('保存正则属性失败', err); notify('error', err.message || String(err)); }), '保存中...');
        return true;
      }
    }

    if (state.previewCtx?.type === 'regexAiEdit' && state.modal?.type === 'regexManager') {
      const ai = state.previewCtx;
      const m = state.modal;
      if (handleAiRefClick(e, actionEl, action, {
        previewLayerEl,
        syncDraftInputs: syncAiPreviewDraftInputs,
        persistDraft: persistRegexAiDraft,
      })) {
        return true;
      }
      if (action === 'rm-ai-clear-all') {
        confirmBySetting('clearAiInputs', {
          title: '全部清空确认',
          message: '确定要一键清空参考条目、外部参考粘贴文本、修改指令和已选待编辑正则吗？',
          confirmText: '全部清空',
          confirmClass: 'warn',
          onConfirm: () => {
            ai.refSelectedKeys.clear();
            ai.refSelectedData.clear();
            ai.refExternalText = '';
            ai.instruction = '';
            ai.selectedKeys.clear();
            persistRegexAiDraft(ai);
            uiCtx.renderPreviewModal();
          },
        });
        return true;
      }
      if (action === 'rm-ai-clear-instruction') {
        confirmBySetting('clearAiInputs', {
          title: '清空指令确认',
          message: '确定要清空当前指令吗？',
          confirmText: '确认清空',
          confirmClass: 'warn',
          onConfirm: () => {
            ai.instruction = '';
            persistRegexAiDraft(ai);
            uiCtx.renderPreviewModal();
          },
        });
        return true;
      }
      if (action === 'rm-ai-select-all') {
        syncAiPreviewDraftInputs(previewLayerEl);
        let added = 0;
        previewLayerEl?.querySelectorAll("[data-action='rm-ai-toggle-item'][data-idx]").forEach((el) => {
          const k = String(el.getAttribute('data-idx'));
          if (!ai.selectedKeys.has(k)) {
            ai.selectedKeys.add(k);
            added++;
          }
        });
        if (added > 0) {
          persistRegexAiDraft(ai);
          uiCtx.renderPreviewModal();
        }
        return true;
      }
      if (action === 'rm-ai-clear-selected') {
        confirmBySetting('clearAiInputs', {
          title: '清空已选正则确认',
          message: '确定要清空已勾选的待编辑正则吗？',
          confirmText: '确认清空',
          confirmClass: 'warn',
          onConfirm: () => {
            ai.selectedKeys.clear();
            persistRegexAiDraft(ai);
            uiCtx.renderPreviewModal();
          },
        });
        return true;
      }
      if (action === 'rm-ai-toggle-diff-only') {
        ai.diffOnlyChanges = ai.diffOnlyChanges === false;
        uiCtx.renderPreviewModal();
        return true;
      }
      if (action === 'rm-ai-toggle-backup-before-apply') {
        state.store.settings.aiBackupBeforeApply = !!actionEl.checked;
        saveStore(state.store);
        return true;
      }
      if (action === 'rm-ai-toggle-item') {
        const k = String(actionEl.getAttribute('data-idx'));
        if (ai.selectedKeys.has(k)) ai.selectedKeys.delete(k);
        else ai.selectedKeys.add(k);
        persistRegexAiDraft(ai);
        const lbl = previewLayerEl?.querySelector("[data-role='rm-ai-sel-label']");
        if (lbl) lbl.textContent = `待编辑正则 (已选 ${ai.selectedKeys.size})`;
        const clrBtn = previewLayerEl?.querySelector("[data-action='rm-ai-clear-selected']");
        if (clrBtn) clrBtn.disabled = ai.selectedKeys.size === 0;
        actionEl.closest('.td-picker-row')?.classList.toggle('checked', ai.selectedKeys.has(k));
        syncRmAiTokenEstDom(previewLayerEl, ai);
        return true;
      }
      if (action === 'rm-ai-run') {
        if (ai.loading) {
          if (Date.now() - (ai.startedAt || 0) < 350) return true;
          stopRegexAiEditJob(ai);
          return true;
        }
        const cfg = saveSharedAiApiFieldsFromPreview(previewLayerEl);
        syncAiPreviewDraftInputs(previewLayerEl);
        ai.instruction = previewLayerEl?.querySelector('#td-rm-ai-instruction')?.value ?? ai.instruction;
        persistRegexAiDraft(ai);

        const selectedItems = (m.regexes || [])
          .map((regex, index) => ({ index, uidKey: `regex::${index}`, regex }))
          .filter((it) => ai.selectedKeys.has(String(it.index)));

        const draftKey = ai.draftKey || ensureModalRegexes(m).scopeInfo.draftKey;
        ai.draftKey = draftKey;
        ai.lastError = null;
        ai.loading = true;
        ai.startedAt = Date.now();
        ai._abortController = typeof AbortController !== 'undefined' ? new AbortController() : null;
        ai._generationId = `td_rmai_${Date.now().toString(36)}`;

        const job = {
          draftKey,
          aiCtx: ai,
          modalSnapshot: {
            type: 'regexManager',
            scopeType: m.scopeType,
            presetName: m.presetName,
            query: m.query || '',
            regexes: m.regexes,
            _loadedKey: m._loadedKey,
          },
          cancelled: false,
          timerId: null,
        };
        getRegexAiJobsMap().set(draftKey, job);
        job.timerId = setInterval(() => {
          if (!ai.loading) { stopRegexAiJobTimer(job); return; }
          if (state.panelOpen && state.previewCtx === ai) {
            const btn = uiCtx.getPreviewLayer()?.querySelector("[data-action='rm-ai-run']");
            if (btn) btn.textContent = getRmAiRunLabel(ai);
          }
        }, 1000);
        uiCtx.renderPreviewModal();

        resolveAllSelectedReferenceItems(ai)
          .then((referenceItems) => {
            if (job.cancelled) throw Object.assign(new Error('已手动终止 AI 生成'), { isAiAborted: true });
            return runAiRegexEdit({
              selectedItems,
              referenceItems,
              externalRefText: ai.refExternalText || '',
              instruction: ai.instruction,
              scopeLabel: ai.scopeLabel,
              apiCfg: cfg,
              generationId: ai._generationId,
              signal: ai._abortController?.signal,
            });
          })
          .then(({ results, summary, rawReply }) => {
            stopRegexAiJobTimer(job);
            if (job.cancelled) return;
            ai.loading = false;
            ai._abortController = null;
            ai._generationId = '';
            ai.lastError = null;
            ai.results = results;
            ai.summary = summary || '';
            ai.rawReply = rawReply || '';
            ai.step = 'review';
            presentCompletedRegexAiJob(job);
            notify('success', `AI 处理完成，返回 ${results.length} 条正则结果`);
          })
          .catch((err) => {
            stopRegexAiJobTimer(job);
            ai.loading = false;
            ai._abortController = null;
            ai._generationId = '';
            if (job.cancelled || err?.isAiAborted) {
              if (state.panelOpen && state.previewCtx === ai) uiCtx.renderPreviewModal();
              return;
            }
            const d = new Date();
            const pad = (n) => (n < 10 ? `0${n}` : String(n));
            ai.lastError = {
              message: redactSecrets(err?.message || String(err)),
              rawReply: typeof err?.rawReply === 'string' ? redactSecrets(err.rawReply) : '',
              time: `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`,
            };
            if (state.panelOpen && state.previewCtx === ai) uiCtx.renderPreviewModal();
            logError('AI 编辑正则失败', err);
            notify('error', ai.lastError.message);
          });
        return true;
      }
      if (action === 'rm-ai-toggle-accept') {
        const r = ai.results?.[Number(actionEl.getAttribute('data-ridx'))];
        if (r) { r.accepted = !r.accepted; uiCtx.renderPreviewModal(); }
        return true;
      }
      if (action === 'rm-ai-toggle-mode') {
        const r = ai.results?.[Number(actionEl.getAttribute('data-ridx'))];
        if (r && !r.isAiNew) { r.writeMode = r.writeMode === 'add' ? 'overwrite' : 'add'; uiCtx.renderPreviewModal(); }
        return true;
      }
      if (action === 'rm-ai-test-regex') {
        const r = ai.results?.[Number(actionEl.getAttribute('data-ridx'))];
        if (!r) return true;
        openRegexTestPreview({
          title: r.newName || 'AI 正则结果',
          findRegex: r.newFindRegex || '',
          replaceString: r.newReplaceString || '',
          trimStrings: r.newTrimStrings || [],
          returnPreviewCtx: ai,
          onApplyBack: (next) => {
            r.newFindRegex = next.find_regex;
            r.newReplaceString = next.replace_string;
          },
        });
        return true;
      }
      if (action === 'rm-ai-back-setup') { ai.step = 'setup'; uiCtx.renderPreviewModal(); return true; }
      if (action === 'rm-ai-goto-review' && ai.results?.length) { ai.step = 'review'; uiCtx.renderPreviewModal(); return true; }
      if (action === 'rm-ai-apply') {
        let updated = 0;
        let added = 0;
        const addedRegs = [];
        (ai.results || []).forEach((r) => {
          if (!r.accepted) return;
          if (r.writeMode === 'add') {
            addedRegs.push(buildDefaultPresetRegex({
              script_name: r.newName,
              enabled: r.newEnabled,
              find_regex: r.newFindRegex || '',
              replace_string: r.newReplaceString || '',
              source: r.newSource,
              destination: r.newDestination,
              run_on_edit: r.newRunOnEdit,
              min_depth: r.newMinDepth,
              max_depth: r.newMaxDepth,
              trim_strings: r.newTrimStrings,
            }));
            added++;
          } else {
            const list = m.regexes || [];
            const target = (r.oldRegex?.id ? list.find((x) => x && x.id === r.oldRegex.id) : null) || list[r.index];
            if (!target) return;
            target.script_name = r.newName;
            target.enabled = !!r.newEnabled;
            target.find_regex = r.newFindRegex ?? '';
            target.replace_string = r.newReplaceString ?? '';
            if (r.newSource && typeof r.newSource === 'object') target.source = Object.assign({}, target.source || {}, r.newSource);
            if (r.newDestination && typeof r.newDestination === 'object') target.destination = Object.assign({}, target.destination || {}, r.newDestination);
            if (typeof r.newRunOnEdit === 'boolean') target.run_on_edit = r.newRunOnEdit;
            if (r.newMinDepth !== undefined) target.min_depth = r.newMinDepth;
            if (r.newMaxDepth !== undefined) target.max_depth = r.newMaxDepth;
            if (Array.isArray(r.newTrimStrings)) target.trim_strings = r.newTrimStrings.slice();
            updated++;
          }
        });
        if (addedRegs.length > 0) {
          m.regexes.unshift(...addedRegs);
          m.query = '';
          m._pendingFocusIdx = 0;
        }
        const doBackup = m.scopeType === 'preset' && state.store.settings.aiBackupBeforeApply !== false;
        withBtnLoading(actionEl, async () => {
          const backedUp = doBackup
            ? await createAutoBackupSnapshot('preset', m.presetName || state.presetName, 'AI正则写回前备份')
            : null;
          await saveRegexListForScope(m.scopeType, m.presetName, m.regexes);
          if (ai.draftKey) getRegexAiJobsMap().delete(ai.draftKey);
          state.previewCtx = null;
          uiCtx.renderPreviewModal();
          uiCtx.renderModal();
          notify('success', `已保存正则（修改 ${updated} 项，新增 ${added} 项${backedUp ? '，已自动备份快照' : ''}）`);
        }, doBackup ? '备份中...' : '保存中...').catch((err) => { logError('保存 AI 正则结果失败', err); notify('error', err.message || String(err)); });
        return true;
      }
    }

    return false;
  },

  handleInput(e) {
    const target = e.target;
    if (!target) return false;
    if (target.id === 'td-rm-search' && state.modal?.type === 'regexManager') {
      state.modal.query = target.value;
      scheduleRmModalRender();
      return true;
    }
    if (state.previewCtx?.type === 'regexAiEdit') {
      if (target.id === 'td-rm-ai-instruction') {
        state.previewCtx.instruction = target.value;
        const pl = uiCtx.getPreviewLayer();
        const clrBtn = pl?.querySelector("[data-action='rm-ai-clear-instruction']");
        if (clrBtn) clrBtn.disabled = !target.value;
        syncRmAiTokenEstDom(pl, state.previewCtx);
        scheduleSaveRegexAiDraft(state.previewCtx);
        return true;
      }
      if (target.id === 'td-rm-ai-search') {
        state.previewCtx.search = target.value;
        if (rmSearchTimer) clearTimeout(rmSearchTimer);
        rmSearchTimer = setTimeout(() => { rmSearchTimer = null; uiCtx.renderPreviewModal(); }, 120);
        return true;
      }
      if (target.id === 'td-ai-ref-external-text') {
        state.previewCtx.refExternalText = target.value;
        syncRmAiTokenEstDom(uiCtx.getPreviewLayer(), state.previewCtx);
        scheduleSaveRegexAiDraft(state.previewCtx);
        return true;
      }
      if (target.id === 'td-ai-ref-search') {
        state.previewCtx.refSearch = target.value;
        if (rmSearchTimer) clearTimeout(rmSearchTimer);
        rmSearchTimer = setTimeout(() => { rmSearchTimer = null; uiCtx.renderPreviewModal(); }, 120);
        return true;
      }
    }
    return false;
  },

  handleChange(e) {
    const target = e.target;
    if (!target) return false;
    if (target.id === 'td-rm-preset-sel' && state.modal?.type === 'regexManager') {
      state.modal.presetName = target.value || 'in_use';
      state.modal._loadedKey = '';
      state.modal.query = '';
      uiCtx.renderModal();
      return true;
    }
    if (state.previewCtx?.type === 'regexAiEdit') {
      if (handleAiRefChange(target, { syncDraftInputs: syncAiPreviewDraftInputs })) return true;
    }
    return false;
  },
};
