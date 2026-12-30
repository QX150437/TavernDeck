import {
  escapeHtml, notify, genId, hasTH, callTH, getST, computeLineDiff, renderDiffLinesHtml, logWarn, logError,
} from './utils.js';
import { state, saveStore } from './store.js';
import { isInActiveChat } from './worldbook-manager.js';
import { runAiPersonaEdit, stopAiGenerationRequest } from './ai-preset-edit.js';
import { redactSecrets } from './api-manager.js';
import {
  ICONS, uiCtx, confirmBySetting, openPrompt, withBtnLoading, editHistory,
  readPreviewSnapshot, updatePreviewHistoryButtons, pushEditSnapshot,
} from './ui-common.js';
import {
  renderCollapsibleAiApiBoxHtml, saveSharedAiApiFieldsFromPreview, syncAiPreviewDraftInputs,
} from './ui-ai-assistant.js';
import {
  getAllSavedPresetNames, getAllWorldbookNames, hydrateSelectedRefData,
  resolveAllSelectedReferenceItems, renderReferencePickerHtml,
  handleAiRefClick, handleAiRefChange,
} from './ui-ai-ref.js';
import { renderQuickInsertHtml } from './ui-snippets.js';
import { renderSearchableTextareaHtml, bindEditorSearchEvents } from './ui-editor-search.js';
import { makeEntryDraftKey, renderEntryDraftBannerHtml, clearEntryEditDraft } from './edit-draft.js';

const DEFAULT_PERSONA_TEMPLATES = [
  {
    id: 'ptpl_compact',
    name: '极简核心设定',
    content: '姓名：{{user}}\n性别 / 年龄：\n外貌特征：\n性格特点：\n身份背景：\n与 {{char}} 的关系：',
  },
  {
    id: 'ptpl_detail',
    name: '详细档案卡',
    content: '[基本信息]\n- 姓名：\n- 称呼 / 昵称：\n- 年龄 / 性别：\n- 外貌与穿搭：\n\n[性格与习惯]\n- 核心性格：\n- 说话风格：\n- 喜好 / 厌恶：\n\n[背景与关系]\n- 过往经历：\n- 当前处境：\n- 与 {{char}} 的初始关系：',
  },
  {
    id: 'ptpl_modern',
    name: '现代日常人设',
    content: '<user_persona>\n姓名：\n职业 / 学校：\n外貌与气质：\n性格与日常习惯：\n社交关系与背景：\n特殊秘密或目标：\n</user_persona>',
  },
  {
    id: 'ptpl_fantasy',
    name: '奇幻 / 异世界冒险者',
    content: '<user_profile>\n真名 / 称号：\n种族 / 年龄：\n外貌特征：\n职业 / 能力体系：\n装备与随身物品：\n性格与行事准则：\n出身与过往经历：\n</user_profile>',
  },
];

const PERSONA_POS_OPTIONS = [
  { v: 0, t: '提示词中 (In Prompt)' },
  { v: 2, t: '作者注释顶部 (Top of AN)' },
  { v: 3, t: '作者注释底部 (Bottom of AN)' },
  { v: 4, t: '按深度插入 (@Depth)' },
  { v: 9, t: '不自动注入 (None)' },
];

function getPersonaTemplates() {
  state.store.extensions = state.store.extensions || {};
  if (!Array.isArray(state.store.extensions.personaTemplates)) {
    state.store.extensions.personaTemplates = DEFAULT_PERSONA_TEMPLATES.map((t) => Object.assign({}, t));
    saveStore(state.store);
  }
  return state.store.extensions.personaTemplates;
}

function savePersonaTemplates(list) {
  state.store.extensions = state.store.extensions || {};
  state.store.extensions.personaTemplates = list;
  saveStore(state.store);
}

function getPersonaListSafe() {
  if (!hasTH('getPersonaIds') || !hasTH('getPersona')) return [];
  const ids = callTH('getPersonaIds') || [];
  const curId = hasTH('getCurrentPersonaId') ? callTH('getCurrentPersonaId') : null;
  const st = getST();
  const inChat = isInActiveChat();
  const chatPersonaId = inChat ? (st?.chatMetadata?.persona || '') : '';
  const hasChar = hasTH('getCurrentCharacterId') ? !!callTH('getCurrentCharacterId') : false;
  const curCharId = hasChar ? callTH('getCurrentCharacterId') : null;

  const list = [];
  ids.forEach((avatarId) => {
    try {
      const p = callTH('getPersona', avatarId);
      if (!p) return;
      const conns = Array.isArray(p.connections) ? p.connections : [];
      const boundToCurChar = !!(curCharId && conns.some((c) => c && c.type === 'character' && c.id === curCharId));
      const boundToCurChat = !!(chatPersonaId && chatPersonaId === p.avatar_id);
      list.push({
        ...p,
        isCurrent: curId === p.avatar_id,
        boundToCurChar,
        boundToCurChat,
        connCount: conns.length,
      });
    } catch (e) {
      logWarn(`读取 User 人设「${avatarId}」失败`, e);
    }
  });
  list.sort((a, b) => (b.isCurrent ? 1 : 0) - (a.isCurrent ? 1 : 0));
  return list;
}

function getCurrentCharContextText() {
  try {
    if (!hasTH('getCurrentCharacterName') || !callTH('getCurrentCharacterName')) return '';
    const st = getST();
    const chid = st?.characterId;
    const ch = (chid !== undefined && Array.isArray(st?.characters)) ? st.characters[Number(chid)] : null;
    if (!ch) return `当前角色卡：${callTH('getCurrentCharacterName')}`;
    const parts = [`角色名称：${ch.name || callTH('getCurrentCharacterName')}`];
    if (ch.description) parts.push(`角色描述：${String(ch.description).slice(0, 600)}`);
    if (ch.personality) parts.push(`角色性格：${String(ch.personality).slice(0, 300)}`);
    if (ch.scenario) parts.push(`场景背景：${String(ch.scenario).slice(0, 300)}`);
    return parts.join('\n');
  } catch (e) {
    return '';
  }
}

async function switchPersonaSafe(avatarId, name) {
  if (hasTH('triggerSlash')) {
    const target = String(name || avatarId || '').replace(/\n/g, ' ').trim();
    if (target) {
      await callTH('triggerSlash', `/persona ${target}`);
    }
  }
}

function syncNativePersonaDescription(avatarId, description) {
  try {
    const curId = hasTH('getCurrentPersonaId') ? callTH('getCurrentPersonaId') : null;
    if (!curId || curId !== avatarId) return;
    const desc = String(description ?? '');
    const st = getST();
    if (st?.powerUserSettings) {
      st.powerUserSettings.persona_description = desc;
    }
    const descEl = typeof document !== 'undefined' ? document.getElementById('persona_description') : null;
    if (descEl && 'value' in descEl) {
      descEl.value = desc;
      descEl.dispatchEvent(new Event('input', { bubbles: true }));
      descEl.dispatchEvent(new Event('change', { bubbles: true }));
    } else if (typeof st?.saveSettingsDebounced === 'function') {
      st.saveSettingsDebounced();
    }
  } catch (e) {
    logWarn('同步酒馆原生用户设定描述失败', e);
  }
}

async function toggleBindPersonaToCurrentChar(avatarId) {
  const curCharId = hasTH('getCurrentCharacterId') ? callTH('getCurrentCharacterId') : null;
  const curCharName = hasTH('getCurrentCharacterName') ? callTH('getCurrentCharacterName') : '';
  if (!curCharId) throw new Error('当前未打开任何角色卡');

  let wasBound = false;
  await callTH('updatePersonaWith', avatarId, (p) => {
    const conns = Array.isArray(p.connections) ? p.connections.slice() : [];
    const idx = conns.findIndex((c) => c && c.type === 'character' && c.id === curCharId);
    if (idx >= 0) {
      conns.splice(idx, 1);
      wasBound = true;
    } else {
      conns.push({ type: 'character', id: curCharId });
      wasBound = false;
    }
    p.connections = conns;
    return p;
  }, { render: 'debounced' });

  notify('success', wasBound ? `已解绑与角色卡「${curCharName || curCharId}」的关联` : `已绑定到角色卡「${curCharName || curCharId}」`);
}

async function toggleBindPersonaToCurrentChat(avatarId, name) {
  if (!isInActiveChat()) throw new Error('当前未进入任何聊天，请先打开角色卡聊天');
  const st = getST();
  if (!st || !st.chatMetadata) throw new Error('当前聊天元数据不可用');

  const curBound = st.chatMetadata.persona || '';
  if (curBound === avatarId) {
    delete st.chatMetadata.persona;
    if (typeof st.saveMetadata === 'function') await st.saveMetadata();
    notify('success', '已解绑当前聊天的人设锁定');
  } else {
    st.chatMetadata.persona = avatarId;
    if (typeof st.saveMetadata === 'function') await st.saveMetadata();
    try { await switchPersonaSafe(avatarId, name); } catch (e) {}
    notify('success', `已将「${name || avatarId}」绑定到当前聊天`);
  }
}

let perAiDraftSaveTimer = null;
let perSearchTimer = null;

function schedulePerModalRender() {
  if (perSearchTimer) clearTimeout(perSearchTimer);
  perSearchTimer = setTimeout(() => {
    perSearchTimer = null;
    uiCtx.renderModal();
  }, 120);
}

function getPersonaAiDraftKey(avatarId) {
  return avatarId ? `persona::${avatarId}` : 'persona::__new__';
}

function getPersonaAiJobsMap() {
  if (!(state.personaAiJobs instanceof Map)) state.personaAiJobs = new Map();
  return state.personaAiJobs;
}

function persistPersonaAiDraft(ai) {
  if (perAiDraftSaveTimer) {
    clearTimeout(perAiDraftSaveTimer);
    perAiDraftSaveTimer = null;
  }
  if (!ai || ai.type !== 'personaAiEdit') return;
  const draftKey = ai.draftKey || getPersonaAiDraftKey(ai.persona?.avatar_id);
  if (!draftKey) return;

  const instruction = typeof ai.instruction === 'string' ? ai.instruction : '';
  const refExternalText = typeof ai.refExternalText === 'string' ? ai.refExternalText : '';
  const refSelected = Array.from(ai.refSelectedKeys instanceof Set ? ai.refSelectedKeys : []);
  const selectedTemplateId = typeof ai.selectedTemplateId === 'string' ? ai.selectedTemplateId : '';
  const templateText = selectedTemplateId && typeof ai.templateText === 'string' ? ai.templateText : '';
  const defaultIncCur = !!ai.persona;
  const includeCurrentPersona = ai.persona ? (ai.includeCurrentPersona !== false) : false;
  const includeCharContext = !!ai.includeCharContext;

  const isDefault = !instruction
    && !refExternalText
    && refSelected.length === 0
    && !selectedTemplateId
    && !templateText
    && includeCurrentPersona === defaultIncCur
    && !includeCharContext;

  state.store.extensions = state.store.extensions || {};
  const drafts = (state.store.extensions.aiEditDrafts = state.store.extensions.aiEditDrafts || {});
  if (isDefault) {
    delete drafts[draftKey];
    if (Object.keys(drafts).length === 0) delete state.store.extensions.aiEditDrafts;
  } else {
    drafts[draftKey] = {
      instruction,
      refExternalText,
      refSelected,
      selectedTemplateId,
      templateText,
      includeCurrentPersona,
      includeCharContext,
      updatedAt: Date.now(),
    };
  }
  saveStore(state.store);
}

function scheduleSavePersonaAiDraft(ai) {
  if (perAiDraftSaveTimer) clearTimeout(perAiDraftSaveTimer);
  perAiDraftSaveTimer = setTimeout(() => {
    perAiDraftSaveTimer = null;
    persistPersonaAiDraft(ai);
  }, 260);
}

export function flushPersonaAiDraft(previewLayerEl) {
  const pc = state.previewCtx;
  if (!pc || pc.type !== 'personaAiEdit') return;
  syncAiPreviewDraftInputs(previewLayerEl);
  persistPersonaAiDraft(pc);
}

function createPersonaAiPreviewCtx(targetPersona) {
  const draftKey = getPersonaAiDraftKey(targetPersona?.avatar_id);
  const existingJob = getPersonaAiJobsMap().get(draftKey);
  if (existingJob?.aiCtx && existingJob.aiCtx.type === 'personaAiEdit' && (
    existingJob.aiCtx.loading
    || existingJob.aiCtx.lastError
    || !!existingJob.aiCtx.result
  )) {
    if (targetPersona) existingJob.aiCtx.persona = targetPersona;
    return existingJob.aiCtx;
  }

  const rawDraft = state.store?.extensions?.aiEditDrafts?.[draftKey];
  const templates = getPersonaTemplates();
  const bookNames = getAllWorldbookNames();
  const presetNames = getAllSavedPresetNames();

  const selectedTemplateId = typeof rawDraft?.selectedTemplateId === 'string'
    && templates.some((t) => t.id === rawDraft.selectedTemplateId)
    ? rawDraft.selectedTemplateId
    : '';
  const selectedTplObj = selectedTemplateId ? templates.find((t) => t.id === selectedTemplateId) : null;
  const templateText = selectedTemplateId
    ? (typeof rawDraft?.templateText === 'string' ? rawDraft.templateText : (selectedTplObj?.content || ''))
    : '';

  const refSelectedKeys = new Set();
  if (Array.isArray(rawDraft?.refSelected)) {
    rawDraft.refSelected.forEach((rk) => {
      if (typeof rk === 'string' && (rk.startsWith('preset::') || rk.startsWith('wb::') || rk.startsWith('persona::'))) {
        refSelectedKeys.add(rk);
      }
    });
  }

  const ctx = {
    type: 'personaAiEdit',
    draftKey,
    step: 'setup',
    persona: targetPersona || null,
    tplExpanded: false,
    tplAddOpen: false,
    selectedTemplateId,
    templateText,
    refSelectedKeys,
    refSelectedData: new Map(),
    refCache: { presets: {}, worldbooks: {}, personas: null },
    refLoadingBooks: {},
    refSourceType: 'worldbook',
    refSourceName: bookNames[0] || '',
    refLastPreset: state.presetName || presetNames[0] || 'in_use',
    refLastWorldbook: bookNames[0] || '',
    refOnlySelected: false,
    refExpanded: false,
    refSearch: '',
    refExternalText: typeof rawDraft?.refExternalText === 'string' ? rawDraft.refExternalText : '',
    includeCurrentPersona: targetPersona
      ? (typeof rawDraft?.includeCurrentPersona === 'boolean' ? rawDraft.includeCurrentPersona : true)
      : false,
    includeCharContext: !!rawDraft?.includeCharContext,
    instruction: typeof rawDraft?.instruction === 'string' ? rawDraft.instruction : '',
    loading: false,
    result: null,
    summary: '',
  };
  hydrateSelectedRefData(ctx);
  return ctx;
}

function presentCompletedPersonaAiJob(job) {
  const ai = job.aiCtx;
  const openReviewNow = () => {
    if (state.modal?.type !== 'personaManager') {
      state.modal = { type: 'personaManager', query: '' };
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

  const isDirtyOtherModal = state.panelOpen && state.modal && state.modal.type !== 'personaManager'
    && (!!state.modal.dirty || !!state.modal.session?.dirty);
  if (!isDirtyOtherModal) {
    openReviewNow();
    return;
  }

  confirmBySetting('discardDraft', {
    title: 'AI 人设生成已完成',
    message: 'AI 已生成 User 人设结果，当前正在编辑其他未保存内容，是否切换并打开检视界面？',
    confirmText: '打开检视',
    confirmClass: 'primary',
    onConfirm: () => {
      uiCtx.confirmDiscardDirtyModal(openReviewNow);
    },
  });
}

function getPersonaAiRunLabel(ai) {
  if (!ai?.loading) return '发送给 AI 生成';
  const sec = Math.max(0, Math.floor((Date.now() - (ai.startedAt || Date.now())) / 1000));
  return `停止生成 (${sec}s)`;
}

function renderPersonaAiTemplatesHtml(ai, templates) {
  const activeTplId = ai.selectedTemplateId || '';
  const chipsHtml = templates.length > 0
    ? templates.map((t) => `
        <span class='td-qi-tpl-chip ${t.id === activeTplId ? 'is-selected' : ''}' style='${t.id === activeTplId ? 'border-width:2px;box-shadow:0 0 0 1px var(--td-accent);' : ''}'>
          <button type='button' class='td-qi-tpl-btn' data-action='per-ai-use-tpl' data-tpl-id='${escapeHtml(t.id)}' title='${escapeHtml(t.content)}'>${t.id === activeTplId ? '✓ ' : ''}${escapeHtml(t.name)}</button>
          <button type='button' class='td-qi-tpl-del' data-action='per-ai-del-tpl' data-tpl-id='${escapeHtml(t.id)}' title='删除模板'>×</button>
        </span>`).join('')
    : "<span style='font-size:11.5px;color:var(--td-text-dim);'>暂无人设参考模板，可点击右侧新增</span>";

  const addFormHtml = ai.tplAddOpen ? `
    <div class='td-qi-add-form'>
      <div style='display:flex;gap:5px;align-items:center;'>
        <input class='td-input' id='td-per-tpl-name' type='text' placeholder='模板名称（如：赛博佣兵人设模板）' value='${escapeHtml(ai.tplDraftName || '')}' style='flex:1;height:28px;font-size:12px;' />
      </div>
      <textarea class='td-textarea td-scroll' id='td-per-tpl-content' placeholder='输入人设参考模板结构内容...' style='min-height:76px;height:86px;font-size:12px;padding:6px 8px;font-family:inherit;'>${escapeHtml(ai.tplDraftContent || '')}</textarea>
      <div style='display:flex;gap:5px;justify-content:flex-end;'>
        <button type='button' class='td-btn sm' data-action='per-ai-toggle-tpl-add'>取消</button>
        <button type='button' class='td-btn sm primary' data-action='per-ai-save-tpl'>保存模板</button>
      </div>
    </div>` : '';

  const selectedTpl = activeTplId ? templates.find((t) => t.id === activeTplId) : null;

  return `
    <div class='td-ai-ref-box'>
      <div class='td-ai-ref-head'>
        <span class='td-ai-compact-summary'>人设参考模板：${selectedTpl ? escapeHtml(selectedTpl.name) : '未选用（自由生成）'}</span>
        <div style='display:flex;align-items:center;gap:5px;flex-shrink:0;'>
          ${selectedTpl ? `<button type='button' class='td-chip sm' data-action='per-ai-clear-tpl'>取消选用</button>` : ''}
          <button type='button' class='td-chip sm ${ai.tplExpanded !== false ? 'active' : ''}' data-action='per-ai-toggle-tpl-box'>${ai.tplExpanded !== false ? '收起模板' : `展开模板 (${templates.length})`}</button>
        </div>
      </div>
      ${ai.tplExpanded !== false ? `
        <div class='td-ai-tpl-panel'>
          <div style='display:flex;align-items:center;justify-content:space-between;gap:6px;flex-wrap:wrap;'>
            <div class='td-qi-chips' style='flex:1;max-height:84px;'>${chipsHtml}</div>
            <button type='button' class='td-btn sm ${ai.tplAddOpen ? 'warn' : ''}' data-action='per-ai-toggle-tpl-add'>${ai.tplAddOpen ? '取消新增' : '+ 新增模板'}</button>
          </div>
          ${addFormHtml}
          ${selectedTpl ? `
            <div class='td-field' style='margin-top:2px;'>
              <span class='td-label' style='font-size:11px;'>当前选用模板预览（发送时将作为格式规范提供给 AI）</span>
              <textarea class='td-textarea td-scroll' id='td-per-ai-tpl-preview' style='min-height:68px;height:78px;font-size:12px;padding:6px 8px;'>${escapeHtml(ai.templateText ?? selectedTpl.content)}</textarea>
            </div>` : ''}
        </div>` : ''}
    </div>`;
}

export const personasUiModule = {
  renderModal(m, modalLayerEl) {
    if (m.type !== 'personaManager') return false;

    if (!hasTH('getPersonaIds') || !hasTH('getPersona')) {
      modalLayerEl.innerHTML = `
        <div class='td-modal td-modal-sm'>
          <div class='td-modal-head'><div class='td-modal-title'>${ICONS.user} User 人设管理</div><button class='td-icon-btn' data-action='close-modal'>${ICONS.close}</button></div>
          <div class='td-modal-body'><div class='td-empty'><div class='td-empty-title'>当前环境不支持 Persona 接口</div><div class='td-empty-desc'>请确认已安装并启用最新版酒馆助手 (TavernHelper)。</div></div></div>
          <div class='td-modal-foot'><button class='td-btn primary' data-action='close-modal'>关闭</button></div>
        </div>`;
      uiCtx.syncOverlayBounds();
      return true;
    }

    const list = getPersonaListSafe();
    const hasChar = hasTH('getCurrentCharacterId') && !!callTH('getCurrentCharacterId');
    const inChat = isInActiveChat();
    const q = (m.query || '').trim().toLowerCase();
    const filtered = list.filter((p) => {
      if (!q) return true;
      return (p.name || '').toLowerCase().includes(q)
        || (p.title || '').toLowerCase().includes(q)
        || (p.description || '').toLowerCase().includes(q);
    });

    const rowsHtml = filtered.map((p) => `
      <div class='td-mgr-row ${p.isCurrent ? 'is-active' : ''}'>
        <div class='td-mgr-row-head is-wrap-head'>
          <div class='td-mgr-row-left' style='flex-wrap:wrap;'>
            ${p.isCurrent ? "<span class='td-mode-tag ok'>使用中</span>" : ''}
            ${p.is_default ? "<span class='td-mode-tag multi'>默认</span>" : ''}
            ${p.boundToCurChar ? "<span class='td-mode-tag single'>绑角色卡</span>" : ''}
            ${p.boundToCurChat ? "<span class='td-mode-tag single'>绑聊天</span>" : ''}
            <span class='td-mgr-row-title is-wrap' style='flex:1 1 120px;' title='${escapeHtml(p.name)}'>${escapeHtml(p.name || p.avatar_id)}${p.title ? ` · ${escapeHtml(p.title)}` : ''}</span>
          </div>
          ${p.lorebook ? `<span class='td-src-badge' title='关联世界书'>📖 ${escapeHtml(p.lorebook)}</span>` : ''}
        </div>
        <div class='td-mgr-row-sub' style='display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;'>${escapeHtml(p.description || '（暂无描述内容）')}</div>
        <div class='td-mgr-row-actions'>
          ${!p.isCurrent ? `<button type='button' class='td-btn sm primary' data-action='per-switch' data-id='${escapeHtml(p.avatar_id)}' data-name='${escapeHtml(p.name)}'>${ICONS.play} 切换</button>` : ''}
          <button type='button' class='td-btn sm primary' data-action='per-edit-content' data-id='${escapeHtml(p.avatar_id)}' title='编辑人设名称与描述正文'>${ICONS.fileText} 内容</button>
          <button type='button' class='td-btn sm icon-only' data-action='per-edit-attrs' data-id='${escapeHtml(p.avatar_id)}' title='编辑人设属性'>${ICONS.sliders}</button>
          <button type='button' class='td-btn sm warn' data-action='per-ai-edit' data-id='${escapeHtml(p.avatar_id)}' title='AI 编辑人设'>${ICONS.sparkles} AI</button>
          ${hasChar ? `<button type='button' class='td-btn sm ${p.boundToCurChar ? 'primary' : ''}' data-action='per-bind-char' data-id='${escapeHtml(p.avatar_id)}' title='绑定或解绑到当前角色卡'>${p.boundToCurChar ? '解绑角色' : '绑角色'}</button>` : ''}
          ${inChat ? `<button type='button' class='td-btn sm ${p.boundToCurChat ? 'warn' : ''}' data-action='per-bind-chat' data-id='${escapeHtml(p.avatar_id)}' data-name='${escapeHtml(p.name)}' title='锁定或解绑到当前聊天'>${p.boundToCurChat ? '解绑聊天' : '绑聊天'}</button>` : ''}
          <button type='button' class='td-btn sm icon-only' data-action='per-dup' data-id='${escapeHtml(p.avatar_id)}' title='复制人设'>${ICONS.copy}</button>
          <button type='button' class='td-btn sm icon-only danger' data-action='per-del' data-id='${escapeHtml(p.avatar_id)}' data-name='${escapeHtml(p.name)}' title='删除人设'>${ICONS.trash}</button>
        </div>
      </div>`).join('');

    modalLayerEl.innerHTML = `
      <div class='td-modal td-modal-tall'>
        <div class='td-modal-head'>
          <div class='td-modal-title'>${ICONS.user} User 人设管理 (${list.length})</div>
          <div class='td-modal-head-actions'>
            <button class='td-icon-btn' data-action='open-help' data-help-key='personaManager' title='功能说明'>${ICONS.help}</button>
            <button class='td-icon-btn' data-action='close-modal'>${ICONS.close}</button>
          </div>
        </div>
        <div class='td-modal-body td-picker-body' style='gap:7px;'>
          <div class='td-compact-bar'>
            <input class='td-input' id='td-per-search' type='text' placeholder='搜索人设名称、头衔或描述...' value='${escapeHtml(m.query || '')}' style='flex:1;min-width:110px;height:30px;font-size:12.5px;border-radius:8px;' />
            <button type='button' class='td-btn sm primary' data-action='per-create' style='min-height:30px;'>${ICONS.plus} 新建人设</button>
            <button type='button' class='td-btn sm warn' data-action='per-ai-create' style='min-height:30px;'>${ICONS.sparkles} AI 生成人设</button>
          </div>
          <div class='td-picker-list td-scroll'>${rowsHtml || "<div class='td-group-empty'>未找到匹配的 User 人设</div>"}</div>
        </div>
        <div class='td-modal-foot'><button class='td-btn primary' data-action='close-modal'>完成</button></div>
      </div>`;
    uiCtx.syncOverlayBounds();
    return true;
  },

  renderPreview(previewLayerEl) {
    const pc = state.previewCtx;
    if (!pc) return false;

    if (pc.type === 'personaContentEdit') {
      const p = pc.persona;
      const draftBanner = renderEntryDraftBannerHtml(makeEntryDraftKey('personaContent', p.avatar_id));
      previewLayerEl.classList.add('is-open');
      previewLayerEl.innerHTML = `
        <div class='td-modal td-modal-tall'>
          <div class='td-modal-head'>
            <div class='td-modal-title'>编辑人设内容 · ${escapeHtml(p.name || p.avatar_id)}</div>
            <div class='td-modal-head-actions'>
              <button class='td-icon-btn' data-action='preview-undo' title='撤销 (后退)' disabled>${ICONS.undo}</button>
              <button class='td-icon-btn' data-action='preview-redo' title='重做 (前进)' disabled>${ICONS.redo}</button>
              <button class='td-icon-btn' data-action='copy-preview' title='复制描述'>${ICONS.copy}</button>
              <button class='td-icon-btn' data-action='close-preview'>${ICONS.close}</button>
            </div>
          </div>
          <div class='td-modal-body'>
            ${draftBanner}
            <div class='td-field'>
              <label class='td-label'>人设名称 (Name)</label>
              <input class='td-input' id='td-edit-name' type='text' value='${escapeHtml(p.name || '')}' />
            </div>
            <div class='td-field' style='flex:1;display:flex;flex-direction:column;min-height:190px;'>
              <label class='td-label'>人设描述正文（支持撤销/重做）</label>
              ${renderQuickInsertHtml('td-edit-content')}
              ${renderSearchableTextareaHtml({ id: 'td-edit-content', value: p.description || '', minHeight: '190px' })}
            </div>
          </div>
          <div class='td-modal-foot'>
            <button type='button' class='td-btn warn' data-action='per-open-ai-from-edit' style='margin-right:auto;'>${ICONS.sparkles} AI 编辑</button>
            <button type='button' class='td-btn' data-action='close-preview'>取消</button>
            <button type='button' class='td-btn primary' data-action='per-save-content'>${ICONS.save} 保存内容</button>
          </div>
        </div>`;
      bindEditorSearchEvents(previewLayerEl);
      editHistory.stack = [readPreviewSnapshot()];
      editHistory.index = 0;
      updatePreviewHistoryButtons();
      uiCtx.syncOverlayBounds();
      return true;
    }

    if (pc.type === 'personaAttrEdit') {
      const p = pc.persona;
      const isNew = !!pc.isNew;
      const books = hasTH('getWorldbookNames') ? (callTH('getWorldbookNames') || []) : [];
      const bookOpts = [
        `<option value=''>（不关联世界书）</option>`,
        ...books.map((b) => `<option value='${escapeHtml(b)}' ${b === (p.lorebook || '') ? 'selected' : ''}>${escapeHtml(b)}</option>`),
      ].join('');
      const posOpts = PERSONA_POS_OPTIONS.map((o) => `<option value='${o.v}' ${Number(p.position) === o.v ? 'selected' : ''}>${escapeHtml(o.t)}</option>`).join('');

      previewLayerEl.classList.add('is-open');
      previewLayerEl.innerHTML = `
        <div class='td-modal ${isNew ? 'td-modal-tall' : ''}'>
          <div class='td-modal-head'>
            <div class='td-modal-title'>${isNew ? '新建 User 人设' : `人设属性 · ${escapeHtml(p.name || p.avatar_id)}`}</div>
            <div class='td-modal-head-actions'>
              ${isNew ? `<button class='td-icon-btn' data-action='preview-undo' title='撤销 (后退)' disabled>${ICONS.undo}</button><button class='td-icon-btn' data-action='preview-redo' title='重做 (前进)' disabled>${ICONS.redo}</button>` : ''}
              <button class='td-icon-btn' data-action='close-preview'>${ICONS.close}</button>
            </div>
          </div>
          <div class='td-modal-body'>
            <div style='display:flex;gap:8px;align-items:center;'>
              <div class='td-field' style='flex:1;'>
                <label class='td-label'>人设名称 (Name)</label>
                <input class='td-input' id='td-edit-name' type='text' value='${escapeHtml(p.name || '')}' />
              </div>
              <div style='display:inline-flex;align-items:center;gap:6px;font-size:12.5px;font-weight:600;padding-top:18px;flex-shrink:0;'>
                <input type='checkbox' class='td-checkbox' id='td-per-default' ${p.is_default ? 'checked' : ''} /><span>设为默认</span>
              </div>
            </div>
            <div class='td-form-grid'>
              <div class='td-field'>
                <label class='td-label'>头衔 / 备注 (Title)</label>
                <input class='td-input' id='td-per-title' type='text' placeholder='用于区分同名或不同场景' value='${escapeHtml(p.title || '')}' />
              </div>
              <div class='td-field'>
                <label class='td-label'>关联世界书 (Lorebook)</label>
                <select class='td-select' id='td-per-lorebook'>${bookOpts}</select>
              </div>
              <div class='td-field'>
                <label class='td-label'>注入位置</label>
                <select class='td-select' id='td-per-position'>${posOpts}</select>
              </div>
              <div class='td-field'>
                <label class='td-label'>深度 (@D) / 身份 (Role)</label>
                <div style='display:grid;grid-template-columns:1fr 1.2fr;gap:6px;'>
                  <input class='td-input' id='td-per-depth' type='number' value='${escapeHtml(p.depth ?? 2)}' />
                  <select class='td-select' id='td-per-role'>
                    <option value='0' ${Number(p.role) === 0 ? 'selected' : ''}>System</option>
                    <option value='1' ${Number(p.role) === 1 ? 'selected' : ''}>User</option>
                    <option value='2' ${Number(p.role) === 2 ? 'selected' : ''}>Assistant</option>
                  </select>
                </div>
              </div>
            </div>
            ${isNew ? `
              <div class='td-field' style='flex:1;display:flex;flex-direction:column;min-height:170px;'>
                <label class='td-label'>人设描述正文（支持撤销/重做）</label>
                ${renderQuickInsertHtml('td-edit-content')}
                ${renderSearchableTextareaHtml({ id: 'td-edit-content', value: p.description || '', minHeight: '150px' })}
              </div>` : ''}
          </div>
          <div class='td-modal-foot'>
            <button type='button' class='td-btn' data-action='close-preview'>取消</button>
            <button type='button' class='td-btn primary' data-action='per-save-attrs'>${ICONS.save} 保存${isNew ? '人设' : '属性'}</button>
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

    if (pc.type === 'personaAiEdit') {
      const ai = pc;
      if (ai.step === 'review' && ai.result) {
        const res = ai.result;
        const oldDesc = ai.persona ? (ai.persona.description || '') : '';
        const diffLines = computeLineDiff(oldDesc, res.description || '');
        previewLayerEl.classList.add('is-open');
        previewLayerEl.innerHTML = `
          <div class='td-modal td-modal-tall'>
            <div class='td-modal-head'>
              <div class='td-modal-title'>检视 AI 生成的 User 人设</div>
              <div class='td-modal-head-actions'>
                <button class='td-icon-btn' data-action='open-help' data-help-key='personaAiEdit' title='功能说明'>${ICONS.help}</button>
                <button class='td-icon-btn' data-action='close-preview'>${ICONS.close}</button>
              </div>
            </div>
            <div class='td-modal-body'>
              ${ai.summary ? `<div class='td-ai-note-box'><div class='td-ai-note-text'><strong class='td-ai-note-label'>AI 说明：</strong>${escapeHtml(ai.summary)}</div></div>` : ''}
              <div class='td-form-grid'>
                <div class='td-field'>
                  <label class='td-label'>人设名称</label>
                  <input class='td-input' id='td-per-ai-res-name' type='text' value='${escapeHtml(res.name || '')}' />
                </div>
                <div class='td-field'>
                  <label class='td-label'>头衔 / 备注</label>
                  <input class='td-input' id='td-per-ai-res-title' type='text' value='${escapeHtml(res.title || '')}' />
                </div>
              </div>
              <div class='td-field'>
                <label class='td-label'>描述正文（可直接微调）</label>
                <textarea class='td-textarea td-scroll' id='td-per-ai-res-desc' style='min-height:150px;'>${escapeHtml(res.description || '')}</textarea>
              </div>
              <div class='td-field' style='flex:1;min-height:110px;display:flex;flex-direction:column;'>
                <div class='td-ai-sec-row'>
                  <label class='td-label' style='margin:0;'>与原人设对比</label>
                  <button type='button' class='td-chip sm ${ai.onlyChanges !== false ? 'active' : ''}' data-action='per-ai-toggle-diff-only'>${ai.onlyChanges !== false ? '仅看改动' : '完整全文'}</button>
                </div>
                <div class='td-diff-box td-scroll' style='flex:1;max-height:none;'>${renderDiffLinesHtml(diffLines, { onlyChanges: ai.onlyChanges !== false })}</div>
              </div>
            </div>
            <div class='td-modal-foot'>
              <button type='button' class='td-btn' data-action='per-ai-back-setup'>返回修改需求</button>
              ${ai.persona ? `<button type='button' class='td-btn' data-action='per-ai-apply' data-mode='new'>另存为新人设</button><button type='button' class='td-btn primary' data-action='per-ai-apply' data-mode='overwrite'>${ICONS.check} 覆盖保存</button>` : `<button type='button' class='td-btn primary' data-action='per-ai-apply' data-mode='new'>${ICONS.check} 创建为人设</button>`}
            </div>
          </div>`;
        uiCtx.syncOverlayBounds();
        return true;
      }

      const templates = getPersonaTemplates();
      const hasChar = hasTH('getCurrentCharacterName') && !!callTH('getCurrentCharacterName');
      previewLayerEl.classList.add('is-open');
      previewLayerEl.innerHTML = `
        <div class='td-modal td-modal-tall'>
          <div class='td-modal-head'>
            <div class='td-modal-title'>AI ${ai.persona ? `编辑 User 人设 · ${escapeHtml(ai.persona.name)}` : '生成新 User 人设'}</div>
            <div class='td-modal-head-actions'>
              <button type='button' class='td-btn xs warn' data-action='per-ai-clear-all' title='一键清空参考条目、外部参考、模板与指令'>全部清空</button>
              <button class='td-icon-btn' data-action='open-help' data-help-key='personaAiEdit' title='功能说明'>${ICONS.help}</button>
              <button class='td-icon-btn' data-action='close-preview'>${ICONS.close}</button>
            </div>
          </div>
          <div class='td-modal-body' style='gap:8px;'>
            ${renderCollapsibleAiApiBoxHtml(ai)}
            ${renderPersonaAiTemplatesHtml(ai, templates)}
            ${renderReferencePickerHtml(ai)}
            <div class='td-field' style='gap:5px;'>
              <label class='td-label'>参考上下文</label>
              <div style='display:flex;gap:12px;flex-wrap:wrap;'>
                ${ai.persona ? `<span style='display:inline-flex;align-items:center;gap:5px;font-size:12px;'><input type='checkbox' class='td-checkbox sm' id='td-per-ai-inc-cur' ${ai.includeCurrentPersona !== false ? 'checked' : ''} /><span>附带当前人设内容</span></span>` : ''}
                ${hasChar ? `<span style='display:inline-flex;align-items:center;gap:5px;font-size:12px;'><input type='checkbox' class='td-checkbox sm' id='td-per-ai-inc-char' ${ai.includeCharContext ? 'checked' : ''} /><span>附带当前角色卡背景（贴合世界观）</span></span>` : ''}
              </div>
            </div>
            <div class='td-field' style='flex:1;display:flex;flex-direction:column;min-height:130px;'>
              <div class='td-ai-sec-row'>
                <label class='td-label' style='margin:0;'>生成 / 修改指令</label>
                <button type='button' class='td-chip sm' data-action='per-ai-clear-instruction' ${ai.instruction ? '' : 'disabled'} title='清除指令文本'>清除</button>
              </div>
              <textarea class='td-textarea' id='td-per-ai-instruction' style='flex:1;min-height:130px;font-family:inherit;font-size:13px;' placeholder='输入对人设的要求，例如：根据所选模板，生成一个冷静腹黑的调查员人设；或：按模板格式整理并扩写当前人设的性格与背景...'>${escapeHtml(ai.instruction || '')}</textarea>
            </div>
          </div>
          ${ai.lastError && !ai.loading ? `
            <div class='td-ai-error-bar'>
              <span class='td-ai-error-msg' title='${escapeHtml(ai.lastError.message)}'>上次请求失败：${escapeHtml(ai.lastError.message)}</span>
              <div class='td-ai-error-btns'>
                <button type='button' class='td-btn xs danger' data-action='ai-view-error'>查看报错与返回</button>
                <button type='button' class='td-btn xs' data-action='ai-copy-error'>复制</button>
                <button type='button' class='td-icon-btn' data-action='ai-clear-error' title='清除错误提示' style='width:22px;height:22px;'>${ICONS.close}</button>
              </div>
            </div>` : ''}
          <div class='td-modal-foot'>
            <button type='button' class='td-btn' data-action='close-preview'>取消</button>
            ${ai.result ? `<button type='button' class='td-btn warn' data-action='per-ai-goto-review' ${ai.loading ? 'disabled' : ''}>返回检视</button>` : ''}
            <button type='button' class='td-btn ${ai.loading ? 'danger' : 'primary'}' data-action='per-ai-run'>${escapeHtml(getPersonaAiRunLabel(ai))}</button>
          </div>
        </div>`;
      uiCtx.syncOverlayBounds();
      return true;
    }

    return false;
  },

  handleClick(e, actionEl, action) {
    const previewLayerEl = uiCtx.getPreviewLayer();

    if (action === 'open-persona-manager') {
      withBtnLoading(actionEl, () => {
        state.modal = { type: 'personaManager', query: '' };
        uiCtx.renderModal();
      }, '加载中...');
      return true;
    }

    if (action === 'per-switch' && state.modal?.type === 'personaManager') {
      const id = actionEl.getAttribute('data-id');
      const name = actionEl.getAttribute('data-name') || '';
      withBtnLoading(actionEl, () => switchPersonaSafe(id, name).then(() => {
        uiCtx.renderModal();
        notify('success', `已切换到 User 人设「${name || id}」`);
      }).catch((err) => { logError('切换人设失败', err); notify('error', err.message || String(err)); }));
      return true;
    }

    if (action === 'per-bind-char' && state.modal?.type === 'personaManager') {
      const id = actionEl.getAttribute('data-id');
      withBtnLoading(actionEl, () => toggleBindPersonaToCurrentChar(id).then(() => uiCtx.renderModal())
        .catch((err) => { logError('绑定角色卡人设失败', err); notify('error', err.message || String(err)); }));
      return true;
    }

    if (action === 'per-bind-chat' && state.modal?.type === 'personaManager') {
      const id = actionEl.getAttribute('data-id');
      const name = actionEl.getAttribute('data-name') || '';
      withBtnLoading(actionEl, () => toggleBindPersonaToCurrentChat(id, name).then(() => uiCtx.renderModal())
        .catch((err) => { logError('绑定聊天人设失败', err); notify('error', err.message || String(err)); }));
      return true;
    }

    if (action === 'per-create' && state.modal?.type === 'personaManager') {
      state.previewKey = null;
      state.snapshotDetailId = null;
      state.previewCtx = {
        type: 'personaAttrEdit',
        isNew: true,
        persona: {
          avatar_id: '',
          name: '',
          title: '',
          description: '',
          position: 0,
          depth: 2,
          role: 0,
          lorebook: '',
          connections: [],
          is_default: false,
        },
      };
      uiCtx.renderPreviewModal();
      return true;
    }

    if (action === 'per-edit-content' && state.modal?.type === 'personaManager') {
      const id = actionEl.getAttribute('data-id');
      try {
        const p = callTH('getPersona', id);
        state.previewKey = null;
        state.snapshotDetailId = null;
        state.previewCtx = { type: 'personaContentEdit', persona: JSON.parse(JSON.stringify(p)) };
        uiCtx.renderPreviewModal();
      } catch (err) {
        logError('读取人设失败', err);
        notify('error', err.message || String(err));
      }
      return true;
    }

    if (action === 'per-edit-attrs' && state.modal?.type === 'personaManager') {
      const id = actionEl.getAttribute('data-id');
      try {
        const p = callTH('getPersona', id);
        state.previewKey = null;
        state.snapshotDetailId = null;
        state.previewCtx = { type: 'personaAttrEdit', isNew: false, persona: JSON.parse(JSON.stringify(p)) };
        uiCtx.renderPreviewModal();
      } catch (err) {
        logError('读取人设属性失败', err);
        notify('error', err.message || String(err));
      }
      return true;
    }

    if (action === 'per-save-content' && state.previewCtx?.type === 'personaContentEdit') {
      pushEditSnapshot(true);
      const snap = readPreviewSnapshot();
      const name = (snap?.name || '').trim();
      if (!name) { notify('warning', '请输入人设名称'); return true; }
      const description = snap?.content ?? '';
      const pc = state.previewCtx;
      withBtnLoading(actionEl, async () => {
        await callTH('updatePersonaWith', pc.persona.avatar_id, (p) => {
          p.name = name;
          p.description = description;
          return p;
        }, { render: 'immediate' });
        syncNativePersonaDescription(pc.persona.avatar_id, description);
        clearEntryEditDraft(makeEntryDraftKey('personaContent', pc.persona.avatar_id));
        notify('success', `已保存 User 人设内容「${name}」`);
        state.previewCtx = null;
        uiCtx.renderPreviewModal();
        uiCtx.renderModal();
      }, '保存中...').catch((err) => { logError('保存人设内容失败', err); notify('error', err.message || String(err)); });
      return true;
    }

    if (action === 'per-save-attrs' && state.previewCtx?.type === 'personaAttrEdit') {
      const pc = state.previewCtx;
      if (pc.isNew) pushEditSnapshot(true);
      const snap = readPreviewSnapshot();
      const name = (snap?.name || '').trim();
      if (!name) { notify('warning', '请输入人设名称'); return true; }
      const title = (previewLayerEl?.querySelector('#td-per-title')?.value || '').trim();
      const lorebook = previewLayerEl?.querySelector('#td-per-lorebook')?.value || '';
      const position = Number(previewLayerEl?.querySelector('#td-per-position')?.value ?? 0);
      const depth = Number(previewLayerEl?.querySelector('#td-per-depth')?.value ?? 2);
      const role = Number(previewLayerEl?.querySelector('#td-per-role')?.value ?? 0);
      const isDefault = !!previewLayerEl?.querySelector('#td-per-default')?.checked;
      const description = pc.isNew ? (snap?.content ?? '') : (pc.persona.description || '');

      withBtnLoading(actionEl, async () => {
        if (pc.isNew) {
          await callTH('createPersona', name, {
            name,
            title,
            description,
            position,
            depth,
            role,
            lorebook,
            is_default: isDefault,
          }, { render: 'debounced' });
          notify('success', `已创建 User 人设「${name}」`);
        } else {
          await callTH('updatePersonaWith', pc.persona.avatar_id, (p) => {
            p.name = name;
            p.title = title;
            p.position = position;
            p.depth = depth;
            p.role = role;
            p.lorebook = lorebook;
            p.is_default = isDefault;
            return p;
          }, { render: 'debounced' });
          notify('success', `已保存 User 人设属性「${name}」`);
        }
        state.previewCtx = null;
        uiCtx.renderPreviewModal();
        uiCtx.renderModal();
      }, '保存中...').catch((err) => { logError('保存人设属性失败', err); notify('error', err.message || String(err)); });
      return true;
    }

    if (action === 'per-dup' && state.modal?.type === 'personaManager') {
      const id = actionEl.getAttribute('data-id');
      try {
        const src = callTH('getPersona', id);
        openPrompt({
          title: `复制人设 · ${src.name}`,
          placeholder: '请输入新人设名称',
          defaultValue: `${src.name}-副本`,
          confirmText: '复制',
          onConfirm: (rawName) => {
            const newName = (rawName || '').trim();
            if (!newName) return;
            withBtnLoading(actionEl, () => callTH('createPersona', newName, {
              name: newName,
              title: src.title || '',
              description: src.description || '',
              position: src.position ?? 0,
              depth: src.depth ?? 2,
              role: src.role ?? 0,
              lorebook: src.lorebook || '',
            }, { render: 'debounced' }).then(() => {
              uiCtx.renderModal();
              notify('success', `已复制人设「${newName}」`);
            }).catch((err) => { logError('复制人设失败', err); notify('error', err.message || String(err)); }));
          },
        });
      } catch (err) {
        notify('error', err.message || String(err));
      }
      return true;
    }

    if (action === 'per-del' && state.modal?.type === 'personaManager') {
      const id = actionEl.getAttribute('data-id');
      const name = actionEl.getAttribute('data-name') || id;
      confirmBySetting('deleteData', {
        title: '删除 User 人设确认',
        message: `确定要永久删除 User 人设「${name}」吗？`,
        confirmText: '确认删除',
        onConfirm: () => {
          callTH('deletePersona', id).then(() => {
            uiCtx.renderModal();
            notify('info', `已删除 User 人设「${name}」`);
          }).catch((err) => { logError('删除人设失败', err); notify('error', err.message || String(err)); });
        },
      });
      return true;
    }

    if ((action === 'per-ai-edit' || action === 'per-ai-create' || action === 'per-open-ai-from-edit') && state.modal?.type === 'personaManager') {
      let targetPersona = null;
      if (action === 'per-open-ai-from-edit' && state.previewCtx?.type === 'personaContentEdit') {
        targetPersona = JSON.parse(JSON.stringify(state.previewCtx.persona));
        const snap = readPreviewSnapshot();
        if (snap) {
          if (snap.name.trim()) targetPersona.name = snap.name.trim();
          targetPersona.description = snap.content;
        }
      } else if (action === 'per-ai-edit') {
        const id = actionEl.getAttribute('data-id');
        try { targetPersona = JSON.parse(JSON.stringify(callTH('getPersona', id))); } catch (e) {}
      }
      state.previewKey = null;
      state.snapshotDetailId = null;
      state.previewCtx = createPersonaAiPreviewCtx(targetPersona);
      uiCtx.renderPreviewModal();
      return true;
    }

    if (state.previewCtx?.type === 'personaAiEdit') {
      const ai = state.previewCtx;
      if (handleAiRefClick(e, actionEl, action, {
        previewLayerEl,
        syncDraftInputs: syncAiPreviewDraftInputs,
        persistDraft: persistPersonaAiDraft,
      })) {
        return true;
      }
      if (action === 'per-ai-clear-all') {
        confirmBySetting('clearAiInputs', {
          title: '全部清空确认',
          message: '确定要一键清空参考条目、外部参考粘贴内容、已选人设模板与指令吗？',
          confirmText: '全部清空',
          confirmClass: 'warn',
          onConfirm: () => {
            ai.refSelectedKeys?.clear();
            ai.refSelectedData?.clear();
            ai.refExternalText = '';
            ai.selectedTemplateId = '';
            ai.templateText = '';
            ai.instruction = '';
            persistPersonaAiDraft(ai);
            uiCtx.renderPreviewModal();
          },
        });
        return true;
      }
      if (action === 'per-ai-clear-instruction') {
        confirmBySetting('clearAiInputs', {
          title: '清空指令确认',
          message: '确定要清空当前的人设生成/修改指令吗？',
          confirmText: '确认清空',
          confirmClass: 'warn',
          onConfirm: () => {
            syncAiPreviewDraftInputs(previewLayerEl);
            ai.instruction = '';
            const ta = previewLayerEl?.querySelector('#td-per-ai-instruction');
            if (ta) { ta.value = ''; ta.focus(); }
            actionEl.disabled = true;
            persistPersonaAiDraft(ai);
          },
        });
        return true;
      }
      if (action === 'per-ai-toggle-tpl-box') {
        syncAiPreviewDraftInputs(previewLayerEl);
        ai.tplExpanded = ai.tplExpanded === false;
        uiCtx.renderPreviewModal();
        return true;
      }
      if (action === 'per-ai-toggle-tpl-add') {
        ai.tplAddOpen = !ai.tplAddOpen;
        uiCtx.renderPreviewModal();
        return true;
      }
      if (action === 'per-ai-use-tpl') {
        const tid = actionEl.getAttribute('data-tpl-id');
        const tpl = getPersonaTemplates().find((x) => x.id === tid);
        if (tpl) {
          ai.selectedTemplateId = tpl.id;
          ai.templateText = tpl.content;
          persistPersonaAiDraft(ai);
          uiCtx.renderPreviewModal();
        }
        return true;
      }
      if (action === 'per-ai-clear-tpl') {
        ai.selectedTemplateId = '';
        ai.templateText = '';
        persistPersonaAiDraft(ai);
        uiCtx.renderPreviewModal();
        return true;
      }
      if (action === 'per-ai-save-tpl') {
        const name = (previewLayerEl?.querySelector('#td-per-tpl-name')?.value || '').trim();
        const content = (previewLayerEl?.querySelector('#td-per-tpl-content')?.value || '').trim();
        if (!name) { notify('warning', '请输入人设模板名称'); return true; }
        if (!content) { notify('warning', '请输入人设模板内容'); return true; }
        const list = getPersonaTemplates().slice();
        const newTpl = { id: genId(), name, content };
        list.unshift(newTpl);
        savePersonaTemplates(list);
        ai.tplAddOpen = false;
        ai.tplDraftName = '';
        ai.tplDraftContent = '';
        ai.selectedTemplateId = newTpl.id;
        ai.templateText = newTpl.content;
        persistPersonaAiDraft(ai);
        uiCtx.renderPreviewModal();
        notify('success', `已保存人设模板「${name}」`);
        return true;
      }
      if (action === 'per-ai-del-tpl') {
        e.stopPropagation();
        const tid = actionEl.getAttribute('data-tpl-id');
        const tpl = getPersonaTemplates().find((x) => x.id === tid);
        if (!tpl) return true;
        confirmBySetting('deleteData', {
          title: '删除人设模板确认',
          message: `确定要删除人设参考模板「${tpl.name}」吗？`,
          confirmText: '确认删除',
          onConfirm: () => {
            savePersonaTemplates(getPersonaTemplates().filter((x) => x.id !== tid));
            if (ai.selectedTemplateId === tid) {
              ai.selectedTemplateId = '';
              ai.templateText = '';
              persistPersonaAiDraft(ai);
            }
            uiCtx.renderPreviewModal();
            notify('info', `已删除模板「${tpl.name}」`);
          },
        });
        return true;
      }
      if (action === 'per-ai-run') {
        if (ai.loading) {
          if (Date.now() - (ai.startedAt || 0) < 350) return true;
          const job = getPersonaAiJobsMap().get(ai.draftKey);
          if (job) job.cancelled = true;
          ai.loading = false;
          try { ai._abortController?.abort(); } catch (err) {}
          if (ai._generationId) stopAiGenerationRequest(ai._generationId);
          ai._abortController = null;
          ai._generationId = '';
          if (ai._timerId) { clearInterval(ai._timerId); ai._timerId = null; }
          uiCtx.renderPreviewModal();
          notify('info', '已手动终止 AI 生成');
          return true;
        }
        const cfg = saveSharedAiApiFieldsFromPreview(previewLayerEl);
        ai.instruction = previewLayerEl?.querySelector('#td-per-ai-instruction')?.value ?? ai.instruction;
        const tplPreviewEl = previewLayerEl?.querySelector('#td-per-ai-tpl-preview');
        if (tplPreviewEl) ai.templateText = tplPreviewEl.value;
        const incCurEl = previewLayerEl?.querySelector('#td-per-ai-inc-cur');
        if (incCurEl) ai.includeCurrentPersona = !!incCurEl.checked;
        const incCharEl = previewLayerEl?.querySelector('#td-per-ai-inc-char');
        if (incCharEl) ai.includeCharContext = !!incCharEl.checked;
        persistPersonaAiDraft(ai);

        const draftKey = ai.draftKey || getPersonaAiDraftKey(ai.persona?.avatar_id);
        ai.draftKey = draftKey;
        ai.lastError = null;
        ai.loading = true;
        ai.startedAt = Date.now();
        ai._abortController = typeof AbortController !== 'undefined' ? new AbortController() : null;
        ai._generationId = `td_per_${Date.now().toString(36)}`;
        if (ai._timerId) clearInterval(ai._timerId);
        const job = { draftKey, aiCtx: ai, cancelled: false };
        getPersonaAiJobsMap().set(draftKey, job);

        ai._timerId = setInterval(() => {
          if (!ai.loading) { clearInterval(ai._timerId); ai._timerId = null; return; }
          if (state.panelOpen && state.previewCtx === ai) {
            const btn = uiCtx.getPreviewLayer()?.querySelector("[data-action='per-ai-run']");
            if (btn) btn.textContent = getPersonaAiRunLabel(ai);
          }
        }, 1000);
        uiCtx.renderPreviewModal();

        resolveAllSelectedReferenceItems(ai)
          .then((referenceItems) => {
            if (job.cancelled) throw Object.assign(new Error('已手动终止 AI 生成'), { isAiAborted: true });
            return runAiPersonaEdit({
              persona: ai.persona,
              templateText: ai.selectedTemplateId ? ai.templateText : '',
              referenceItems,
              externalRefText: ai.refExternalText || '',
              characterContext: ai.includeCharContext ? getCurrentCharContextText() : '',
              includeCurrentPersona: ai.includeCurrentPersona !== false,
              instruction: ai.instruction,
              apiCfg: cfg,
              generationId: ai._generationId,
              signal: ai._abortController?.signal,
            });
          })
          .then(({ result, summary, rawReply }) => {
            if (ai._timerId) { clearInterval(ai._timerId); ai._timerId = null; }
            if (job.cancelled) return;
            ai.loading = false;
            ai._abortController = null;
            ai._generationId = '';
            ai.lastError = null;
            ai.result = result;
            ai.summary = summary || '';
            ai.rawReply = rawReply || '';
            ai.step = 'review';
            presentCompletedPersonaAiJob(job);
            notify('success', 'AI 人设生成完成，请检视');
          }).catch((err) => {
            if (ai._timerId) { clearInterval(ai._timerId); ai._timerId = null; }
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
            logError('AI 编辑人设失败', err);
            notify('error', ai.lastError.message);
          });
        return true;
      }
      if (action === 'per-ai-toggle-diff-only') {
        ai.onlyChanges = ai.onlyChanges === false;
        uiCtx.renderPreviewModal();
        return true;
      }
      if (action === 'per-ai-back-setup') {
        ai.step = 'setup';
        uiCtx.renderPreviewModal();
        return true;
      }
      if (action === 'per-ai-goto-review' && ai.result) {
        ai.step = 'review';
        uiCtx.renderPreviewModal();
        return true;
      }
      if (action === 'per-ai-apply' && ai.result) {
        const mode = actionEl.getAttribute('data-mode') || 'overwrite';
        const nameVal = (previewLayerEl?.querySelector('#td-per-ai-res-name')?.value || ai.result.name || '').trim();
        const titleVal = (previewLayerEl?.querySelector('#td-per-ai-res-title')?.value || '').trim();
        const descVal = previewLayerEl?.querySelector('#td-per-ai-res-desc')?.value ?? ai.result.description ?? '';
        if (!nameVal) { notify('warning', '请输入人设名称'); return true; }

        withBtnLoading(actionEl, async () => {
          if (mode === 'new' || !ai.persona) {
            await callTH('createPersona', nameVal, {
              name: nameVal,
              title: titleVal,
              description: descVal,
              position: ai.persona?.position ?? 0,
              depth: ai.persona?.depth ?? 2,
              role: ai.persona?.role ?? 0,
              lorebook: ai.persona?.lorebook || '',
            }, { render: 'debounced' });
            notify('success', `已创建新 User 人设「${nameVal}」`);
          } else {
            await callTH('updatePersonaWith', ai.persona.avatar_id, (p) => {
              p.name = nameVal;
              p.title = titleVal;
              p.description = descVal;
              return p;
            }, { render: 'immediate' });
            syncNativePersonaDescription(ai.persona.avatar_id, descVal);
            notify('success', `已更新 User 人设「${nameVal}」`);
          }
          if (ai.draftKey) getPersonaAiJobsMap().delete(ai.draftKey);
          state.previewCtx = null;
          uiCtx.renderPreviewModal();
          uiCtx.renderModal();
        }, '保存中...').catch((err) => { logError('写回 AI 人设失败', err); notify('error', err.message || String(err)); });
        return true;
      }
    }

    return false;
  },

  handleInput(e) {
    const target = e.target;
    if (!target) return false;
    const id = target.id || '';
    if (id === 'td-per-search' && state.modal?.type === 'personaManager') {
      state.modal.query = target.value;
      schedulePerModalRender();
      return true;
    }
    if (state.previewCtx?.type === 'personaAiEdit') {
      if (id === 'td-per-ai-instruction') {
        state.previewCtx.instruction = target.value;
        const clrBtn = uiCtx.getPreviewLayer()?.querySelector("[data-action='per-ai-clear-instruction']");
        if (clrBtn) clrBtn.disabled = !target.value;
        scheduleSavePersonaAiDraft(state.previewCtx);
        return true;
      }
      if (id === 'td-ai-ref-external-text') {
        state.previewCtx.refExternalText = target.value;
        scheduleSavePersonaAiDraft(state.previewCtx);
        return true;
      }
      if (id === 'td-per-ai-tpl-preview') {
        state.previewCtx.templateText = target.value;
        scheduleSavePersonaAiDraft(state.previewCtx);
        return true;
      }
      if (id === 'td-per-tpl-name') { state.previewCtx.tplDraftName = target.value; return true; }
      if (id === 'td-per-tpl-content') { state.previewCtx.tplDraftContent = target.value; return true; }
      if (state.previewCtx.result) {
        if (id === 'td-per-ai-res-name') { state.previewCtx.result.name = target.value; return true; }
        if (id === 'td-per-ai-res-title') { state.previewCtx.result.title = target.value; return true; }
        if (id === 'td-per-ai-res-desc') { state.previewCtx.result.description = target.value; return true; }
      }
    }
    return false;
  },

  handleChange(e) {
    const target = e.target;
    if (!target || state.previewCtx?.type !== 'personaAiEdit') return false;
    if (handleAiRefChange(target, { syncDraftInputs: syncAiPreviewDraftInputs })) {
      return true;
    }
    const id = target.id || '';
    if (id === 'td-per-ai-inc-cur') {
      state.previewCtx.includeCurrentPersona = !!target.checked;
      persistPersonaAiDraft(state.previewCtx);
      return true;
    }
    if (id === 'td-per-ai-inc-char') {
      state.previewCtx.includeCharContext = !!target.checked;
      persistPersonaAiDraft(state.previewCtx);
      return true;
    }
    return false;
  },
};
