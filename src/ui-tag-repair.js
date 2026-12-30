import {
  escapeHtml, notify, computeLineDiff, renderDiffLinesHtml, hasTH, callTH, getST,
  copyToClipboard, logWarn, logError,
} from './utils.js';
import { state, saveStore } from './store.js';
import { runAiTagRepair, stopAiGenerationRequest } from './ai-preset-edit.js';
import { redactSecrets } from './api-manager.js';
import {
  renderCollapsibleAiApiBoxHtml, saveSharedAiApiFieldsFromPreview,
  syncAiPreviewDraftInputs,
} from './ui-ai-assistant.js';
import {
  ICONS, uiCtx, withBtnLoading, openConfirm, confirmBySetting,
} from './ui-common.js';
import { notifyBgAiJobBubble, registerTagRepairTrigger } from './ui-api-monitor.js';

let trSearchTimer = null;
let trDraftSaveTimer = null;

export function getTagRepairConfig() {
  state.store.extensions = state.store.extensions || {};
  const raw = state.store.extensions.tagRepairConfig;
  const cfg = (raw && typeof raw === 'object') ? raw : {};
  const selectedRuleKeys = Array.isArray(cfg.selectedRuleKeys)
    ? Array.from(new Set(cfg.selectedRuleKeys.map((k) => String(k || '').trim()).filter(Boolean)))
    : [];
  const extraInstruction = typeof cfg.extraInstruction === 'string' ? cfg.extraInstruction : '';
  const includePrevAiReply = !!cfg.includePrevAiReply;
  return { selectedRuleKeys, extraInstruction, includePrevAiReply };
}

function saveTagRepairConfig(nextCfg) {
  const cur = getTagRepairConfig();
  state.store.extensions = state.store.extensions || {};
  state.store.extensions.tagRepairConfig = {
    selectedRuleKeys: Array.isArray(nextCfg?.selectedRuleKeys)
      ? Array.from(new Set(nextCfg.selectedRuleKeys.map((k) => String(k || '').trim()).filter(Boolean)))
      : cur.selectedRuleKeys,
    extraInstruction: typeof nextCfg?.extraInstruction === 'string' ? nextCfg.extraInstruction : cur.extraInstruction,
    includePrevAiReply: typeof nextCfg?.includePrevAiReply === 'boolean' ? nextCfg.includePrevAiReply : cur.includePrevAiReply,
  };
  saveStore(state.store);
}

function scheduleSaveExtraInstruction(text) {
  if (trDraftSaveTimer) clearTimeout(trDraftSaveTimer);
  trDraftSaveTimer = setTimeout(() => {
    trDraftSaveTimer = null;
    saveTagRepairConfig({ extraInstruction: typeof text === 'string' ? text : '' });
  }, 260);
}

export function flushTagRepairDraft(previewLayerEl) {
  const pc = state.previewCtx;
  if (!pc || pc.type !== 'tagRepair') return;
  const extraEl = previewLayerEl?.querySelector('#td-tr-extra-instr');
  if (extraEl) pc.extraInstruction = extraEl.value;
  if (trDraftSaveTimer) {
    clearTimeout(trDraftSaveTimer);
    trDraftSaveTimer = null;
    saveTagRepairConfig({ extraInstruction: pc.extraInstruction || '' });
  }
}

function makePresetPromptKey(p, idx) {
  if (p?.id) return `prompt::id::${p.id}`;
  const nm = String(p?.name || '').trim();
  return nm ? `prompt::name::${nm}` : `prompt::idx::${idx}`;
}

function makeRegexRuleKey(prefix, r, idx) {
  if (r?.id) return `${prefix}::id::${r.id}`;
  const nm = String(r?.script_name || '').trim();
  return nm ? `${prefix}::name::${nm}` : `${prefix}::idx::${idx}`;
}

function readRegexesSafe(target) {
  if (!hasTH('getTavernRegexes')) return [];
  try {
    const arr = callTH('getTavernRegexes', target);
    return Array.isArray(arr) ? arr : [];
  } catch (e) {
    if (target?.type === 'character' && target.name !== 'current') {
      try {
        const arr = callTH('getTavernRegexes', { type: 'character', name: 'current' });
        return Array.isArray(arr) ? arr : [];
      } catch (e2) {}
    }
    logWarn('读取标签修复正则规则失败', e);
    return [];
  }
}

export function collectTagRepairRuleCandidates() {
  const candidates = [];

  // 1. 当前预设正则
  let presetRegexes = readRegexesSafe({ type: 'preset', name: 'in_use' });
  if (presetRegexes.length === 0 && state.presetName && state.presetName !== 'in_use') {
    presetRegexes = readRegexesSafe({ type: 'preset', name: state.presetName });
  }
  presetRegexes.forEach((r, idx) => {
    if (!r) return;
    candidates.push({
      key: makeRegexRuleKey('pregex', r, idx),
      source: 'presetRegex',
      sourceLabel: '预设正则',
      name: r.script_name || r.id || `预设正则 #${idx + 1}`,
      enabled: !!r.enabled,
      findRegex: typeof r.find_regex === 'string' ? r.find_regex : '',
      replaceString: typeof r.replace_string === 'string' ? r.replace_string : '',
      content: '',
      previewText: [
        r.find_regex ? `查找正则: ${r.find_regex}` : '',
        r.replace_string ? `替换模板: ${r.replace_string}` : '',
      ].filter(Boolean).join('\n\n') || '（无内容）',
    });
  });

  // 2. 当前角色卡正则
  let hasChar = false;
  try {
    hasChar = !!(
      (hasTH('getCurrentCharacterId') && callTH('getCurrentCharacterId'))
      || (hasTH('getCurrentCharacterName') && callTH('getCurrentCharacterName'))
    );
  } catch (e) {}
  if (hasChar) {
    const charRegexes = readRegexesSafe({ type: 'character', name: 'current' });
    charRegexes.forEach((r, idx) => {
      if (!r) return;
      candidates.push({
        key: makeRegexRuleKey('cregex', r, idx),
        source: 'charRegex',
        sourceLabel: '角色卡正则',
        name: r.script_name || r.id || `角色卡正则 #${idx + 1}`,
        enabled: !!r.enabled,
        findRegex: typeof r.find_regex === 'string' ? r.find_regex : '',
        replaceString: typeof r.replace_string === 'string' ? r.replace_string : '',
        content: '',
        previewText: [
          r.find_regex ? `查找正则: ${r.find_regex}` : '',
          r.replace_string ? `替换模板: ${r.replace_string}` : '',
        ].filter(Boolean).join('\n\n') || '（无内容）',
      });
    });
  }

  // 3. 当前预设条目
  let prompts = [];
  if (hasTH('getPreset')) {
    try {
      const preset = callTH('getPreset', 'in_use');
      prompts = Array.isArray(preset?.prompts) ? preset.prompts : [];
    } catch (e) {
      logWarn('读取当前预设条目失败', e);
    }
  }
  prompts.forEach((p, idx) => {
    if (!p) return;
    const content = typeof p.content === 'string' ? p.content : '';
    candidates.push({
      key: makePresetPromptKey(p, idx),
      source: 'presetPrompt',
      sourceLabel: '预设条目',
      name: p.name || p.id || `条目 #${idx + 1}`,
      enabled: !!p.enabled,
      findRegex: '',
      replaceString: '',
      content,
      previewText: content || '（此条目为内置占位符，无正文内容）',
    });
  });

  return candidates;
}

function getRecentAiMessagesSafe() {
  if (!hasTH('getLastMessageId') || !hasTH('getChatMessages')) return { latest: null, prev: null };
  try {
    const lastId = Number(callTH('getLastMessageId'));
    if (Number.isNaN(lastId) || lastId < 0) return { latest: null, prev: null };
    const msgs = callTH('getChatMessages', `0-${lastId}`) || [];
    let latest = null;
    let prev = null;
    for (let i = msgs.length - 1; i >= 0; i--) {
      const m = msgs[i];
      if (m && m.role === 'assistant') {
        if (!latest) latest = m;
        else { prev = m; break; }
      }
    }
    return { latest, prev };
  } catch (e) {
    logWarn('读取最新 AI 楼层失败', e);
    return { latest: null, prev: null };
  }
}

async function applyRepairedMessageToFloor(floorId, nextText) {
  const cleanText = String(nextText ?? '');
  let updated = false;
  if (hasTH('setChatMessages')) {
    try {
      await callTH('setChatMessages', [{ message_id: floorId, message: cleanText }], { refresh: 'affected' });
      updated = true;
    } catch (e) {
      logWarn('setChatMessages 写回失败，尝试降级写入', e);
    }
  }
  if (!updated) {
    const st = getST();
    const msgObj = st?.chat?.[floorId];
    if (!msgObj) throw new Error(`未能找到楼层 #${floorId} 的消息对象`);
    msgObj.mes = cleanText;
    if (Array.isArray(msgObj.swipes) && typeof msgObj.swipe_id === 'number' && msgObj.swipes[msgObj.swipe_id] !== undefined) {
      msgObj.swipes[msgObj.swipe_id] = cleanText;
    }
    if (typeof st.saveChat === 'function') await st.saveChat();
    if (hasTH('refreshOneMessage')) {
      try { await callTH('refreshOneMessage', floorId); } catch (e) { logWarn('刷新楼层显示失败', e); }
    }
  } else if (hasTH('refreshOneMessage')) {
    try { await callTH('refreshOneMessage', floorId); } catch (e) {}
  }
}

function getTrRunLabel(ctx) {
  if (!ctx?.loading) return '修复最新 AI 楼层';
  const sec = Math.max(0, Math.floor((Date.now() - (ctx.startedAt || Date.now())) / 1000));
  return `停止修复 (${sec}s)`;
}

function stopTagRepairJobTimer(job) {
  if (job?.timerId) {
    clearInterval(job.timerId);
    job.timerId = null;
  }
}

function stopTagRepairJob(ctx) {
  if (!ctx || !ctx.loading) return;
  const job = state.tagRepairJob?.ctx === ctx ? state.tagRepairJob : null;
  if (job) {
    job.cancelled = true;
    stopTagRepairJobTimer(job);
    state.tagRepairJob = null;
  }
  ctx._cancelled = true;
  ctx.loading = false;
  if (ctx._timerId) { clearInterval(ctx._timerId); ctx._timerId = null; }
  try { ctx._abortController?.abort(); } catch (e) {}
  if (ctx._generationId) stopAiGenerationRequest(ctx._generationId);
  ctx._abortController = null;
  ctx._generationId = '';
  if (state.panelOpen && state.previewCtx === ctx) {
    uiCtx.renderPreviewModal();
  }
  notify('info', '已手动终止标签修复请求');
}

function syncTrRunButtonDom(ctx) {
  const btn = uiCtx.getPreviewLayer()?.querySelector("[data-action='tr-run']");
  if (!btn || !ctx) return;
  btn.textContent = getTrRunLabel(ctx);
}

function isOtherModalDirtyForTagRepair() {
  const m = state.modal;
  if (!m) return false;
  if (m.type === 'presetDetail' || m.type === 'worldbookDetail') return !!m.dirty;
  if ((m.type === 'presetMerge' || m.type === 'wbMerge') && m.session?.dirty) return true;
  return false;
}

function presentCompletedTagRepairJob(job) {
  const ctx = job.ctx;
  const openReviewNow = () => {
    state.previewKey = null;
    state.snapshotDetailId = null;
    state.selectPopup = null;
    state.previewCtx = ctx;
    if (!state.panelOpen) {
      uiCtx.setPanelOpen(true);
    } else {
      uiCtx.renderPreviewModal();
    }
  };

  if (!state.panelOpen || state.previewCtx === ctx || !isOtherModalDirtyForTagRepair()) {
    openReviewNow();
    return;
  }

  openConfirm({
    title: '标签修复结果已返回',
    message: `楼层 #${ctx.floorId ?? '-'} 的标签修复已完成，当前正在编辑其他未保存内容，是否立即打开检视界面？`,
    confirmText: '打开检视',
    confirmClass: 'primary',
    onConfirm: openReviewNow,
  });
}

function startTagRepairExecution(ctx) {
  const { latest: latestMsg, prev: prevMsg } = getRecentAiMessagesSafe();
  if (!latestMsg || typeof latestMsg.message !== 'string' || !latestMsg.message.trim()) {
    notify('warning', '当前聊天中未找到可修复的 AI 回复楼层');
    return false;
  }
  const cfg = getTagRepairConfig();
  const candidates = collectTagRepairRuleCandidates();
  ctx.candidates = candidates;
  const selectedSet = ctx.selectedKeys instanceof Set ? ctx.selectedKeys : new Set(cfg.selectedRuleKeys);
  const chosenRules = candidates.filter((c) => selectedSet.has(c.key));
  if (chosenRules.length === 0) {
    notify('warning', '请至少勾选一条标签规则（预设正则 / 角色卡正则 / 预设条目）');
    return false;
  }

  const usePrev = typeof ctx.includePrevAiReply === 'boolean' ? ctx.includePrevAiReply : cfg.includePrevAiReply;
  const apiCfg = Object.assign({ proxyPreset: '', jailbreakPreset: '', model: '' }, state.store.settings.aiEditConfig || {});
  ctx.floorId = latestMsg.message_id;
  ctx.speaker = latestMsg.name || 'AI';
  ctx.originalText = latestMsg.message;
  ctx.prevFloorId = prevMsg ? prevMsg.message_id : null;
  ctx.prevAiText = prevMsg && typeof prevMsg.message === 'string' ? prevMsg.message : '';
  ctx.repairedText = '';
  ctx.lastError = null;
  ctx._cancelled = false;
  ctx.loading = true;
  ctx.startedAt = Date.now();
  ctx._abortController = typeof AbortController !== 'undefined' ? new AbortController() : null;
  ctx._generationId = `td_tagfix_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;

  const job = {
    ctx,
    cancelled: false,
    timerId: null,
  };
  state.tagRepairJob = job;
  job.timerId = setInterval(() => {
    if (!ctx.loading) { stopTagRepairJobTimer(job); return; }
    if (state.panelOpen && state.previewCtx === ctx) syncTrRunButtonDom(ctx);
  }, 1000);
  if (state.panelOpen && state.previewCtx === ctx) {
    uiCtx.renderPreviewModal();
  }

  runAiTagRepair({
    originalText: ctx.originalText,
    prevAiText: usePrev ? ctx.prevAiText : '',
    floorId: ctx.floorId,
    speaker: ctx.speaker,
    rules: chosenRules,
    extraInstruction: ctx.extraInstruction || cfg.extraInstruction || '',
    apiCfg,
    generationId: ctx._generationId,
    signal: ctx._abortController?.signal,
  }).then(({ repairedText }) => {
    stopTagRepairJobTimer(job);
    if (job.cancelled || ctx._cancelled) return;
    ctx.loading = false;
    ctx._abortController = null;
    ctx._generationId = '';
    ctx.lastError = null;
    ctx.repairedText = repairedText;
    ctx.replyHistory = [repairedText];
    ctx.replyHistoryIdx = 0;
    ctx.step = 'review';
    if (!state.panelOpen || state.previewCtx !== ctx) {
      notifyBgAiJobBubble({
        level: 'ok',
        title: '后台标签修复完成',
        message: `楼层 #${ctx.floorId} 修复结果已返回，请检视后写回。`,
      }, 6500);
    }
    presentCompletedTagRepairJob(job);
    notify('success', `楼层 #${ctx.floorId} 标签修复完成，请检视后写回`);
  }).catch((err) => {
    stopTagRepairJobTimer(job);
    ctx.loading = false;
    ctx._abortController = null;
    ctx._generationId = '';
    if (job.cancelled || ctx._cancelled || err?.isAiAborted) {
      if (state.panelOpen && state.previewCtx === ctx) uiCtx.renderPreviewModal();
      return;
    }
    const d = new Date();
    const pad = (n) => (n < 10 ? `0${n}` : String(n));
    ctx.lastError = {
      message: redactSecrets(err?.message || String(err)),
      rawReply: typeof err?.rawReply === 'string' ? redactSecrets(err.rawReply) : '',
      time: `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`,
    };
    if (state.panelOpen && state.previewCtx === ctx) uiCtx.renderPreviewModal();
    else {
      notifyBgAiJobBubble({
        level: 'error',
        title: '后台标签修复失败',
        message: ctx.lastError.message,
      }, 9000);
    }
    logError('AI 标签修复失败', err);
    notify('error', ctx.lastError.message);
  });
  return true;
}

function createTagRepairCtx() {
  const cfg = getTagRepairConfig();
  const candidates = collectTagRepairRuleCandidates();
  const { latest: latestMsg, prev: prevMsg } = getRecentAiMessagesSafe();
  return {
    type: 'tagRepair',
    step: 'setup',
    sourceFilter: 'all',
    search: '',
    candidates,
    selectedKeys: new Set(cfg.selectedRuleKeys),
    extraInstruction: cfg.extraInstruction || '',
    includePrevAiReply: !!cfg.includePrevAiReply,
    floorId: latestMsg ? latestMsg.message_id : null,
    speaker: latestMsg ? (latestMsg.name || 'AI') : '',
    originalText: latestMsg ? (latestMsg.message || '') : '',
    prevFloorId: prevMsg ? prevMsg.message_id : null,
    prevAiText: prevMsg && typeof prevMsg.message === 'string' ? prevMsg.message : '',
    repairedText: '',
    loading: false,
    lastError: null,
  };
}

export function openTagRepairSetup() {
  state.previewKey = null;
  state.snapshotDetailId = null;
  const existingCtx = state.tagRepairJob?.ctx;
  const ctx = (existingCtx && (existingCtx.loading || existingCtx.lastError || existingCtx.repairedText))
    ? existingCtx
    : createTagRepairCtx();
  state.previewCtx = ctx;
  if (!state.panelOpen) uiCtx.setPanelOpen(true);
  else uiCtx.renderPreviewModal();
}

export function triggerQuickTagRepairLatestAi() {
  const existingCtx = state.tagRepairJob?.ctx;
  if (existingCtx?.loading) {
    notify('info', '已有标签修复任务正在后台运行，可在「辅助中心 → 正文标签修复」中查看或停止');
    return;
  }
  const { latest: latestMsg } = getRecentAiMessagesSafe();
  if (!latestMsg || !String(latestMsg.message || '').trim()) {
    notify('warning', '当前聊天中未找到可修复的 AI 回复楼层');
    return;
  }
  const ctx = createTagRepairCtx();
  const validSelected = ctx.candidates.filter((c) => ctx.selectedKeys.has(c.key));

  if (validSelected.length === 0) {
    state.previewKey = null;
    state.snapshotDetailId = null;
    state.previewCtx = ctx;
    if (!state.panelOpen) uiCtx.setPanelOpen(true);
    else uiCtx.renderPreviewModal();
    notify('warning', '尚未勾选当前场景可用的标签规则，请先勾选并保存规则');
    return;
  }
  if (startTagRepairExecution(ctx)) {
    notify('info', `已后台发起楼层 #${latestMsg.message_id} 标签修复，完成后自动弹出检视`);
  }
}

registerTagRepairTrigger(triggerQuickTagRepairLatestAi);

export function renderAssistTagRepairSectionHtml(m) {
  const cfg = getTagRepairConfig();
  const selectedCnt = cfg.selectedRuleKeys.length;
  return `
    <details class='td-storage-card td-storage-module' ${m.secTagRepairOpen ? 'open' : ''}>
      <summary class='td-storage-card-head td-storage-module-head' data-action='assist-toggle-sec' data-sec='secTagRepairOpen'>
        <span class='td-storage-module-title'>正文标签修复</span>
        <span class='td-mode-tag ${selectedCnt > 0 ? 'ok' : 'is-ignored'}' data-role='assist-tr-badge'>已选 ${selectedCnt} 条规则</span>
      </summary>
      <div class='td-storage-module-body'>
        <div class='td-setting-desc' style='margin:0;'>
          使用低价/快速模型仅补全或修正最新 AI 楼层漏掉的标签（如思维链、正文、状态栏等），严格保留原文不动。勾选的规则会自动持久化，聊天划线浮条中的「修标签」将直接按当前规则触发修复。
        </div>
        <div class='td-dual-btn-row'>
          <button type='button' class='td-btn sm' data-action='tr-open-setup'>${ICONS.sliders} 规则与 API 配置</button>
          <button type='button' class='td-btn sm primary' data-action='tr-quick-run'>${ICONS.sparkles} 修复最新 AI 楼层</button>
        </div>
      </div>
    </details>`;
}

function updateAssistTagRepairBadge() {
  const badge = uiCtx.getModalLayer()?.querySelector("[data-role='assist-tr-badge']");
  if (!badge) return;
  const cnt = getTagRepairConfig().selectedRuleKeys.length;
  badge.textContent = `已选 ${cnt} 条规则`;
  badge.className = `td-mode-tag ${cnt > 0 ? 'ok' : 'is-ignored'}`;
}

function renderTagRepairPreview(ctx, previewLayerEl) {
  if (ctx.step === 'review') {
    const diffLines = computeLineDiff(ctx.originalText || '', ctx.repairedText || '');
    const unchanged = ctx.originalText === ctx.repairedText;
    previewLayerEl.classList.add('is-open');
    previewLayerEl.innerHTML = `
      <div class='td-modal td-modal-tall'>
        <div class='td-modal-head'>
          <div class='td-modal-title'>${ICONS.sparkles} 检视标签修复结果 · 楼层 #${ctx.floorId ?? '-'}</div>
          <div class='td-modal-head-actions'>
            <button type='button' class='td-icon-btn' data-action='tr-copy-result' title='复制修复后全文'>${ICONS.copy}</button>
            <button type='button' class='td-icon-btn' data-action='close-preview'>${ICONS.close}</button>
          </div>
        </div>
        <div class='td-modal-body' style='gap:8px;'>
          <div class='td-preview-meta'>
            <span class='td-meta-tag'>目标：${escapeHtml(ctx.speaker || 'AI')} #${ctx.floorId ?? '-'}</span>
            <span class='td-meta-tag'>${unchanged ? '未检测到需要改动的内容' : '已生成差异，请确认未误改原文'}</span>
          </div>
          <div class='td-field'>
            <div class='td-ai-sec-row'>
              <label class='td-label' style='margin:0;'>原文 vs 修复后差异对比</label>
              <button type='button' class='td-chip sm ${ctx.onlyChanges !== false ? 'active' : ''}' data-action='tr-toggle-diff-only'>${ctx.onlyChanges !== false ? '仅看改动' : '完整全文'}</button>
            </div>
            <div class='td-diff-box td-scroll' style='max-height:220px;'>${renderDiffLinesHtml(diffLines, { onlyChanges: ctx.onlyChanges !== false })}</div>
          </div>
          <div class='td-field' style='flex:1;display:flex;flex-direction:column;min-height:140px;'>
            <div class='td-ai-sec-row'>
              <label class='td-label' style='margin:0;'>修复后全文（可直接微调）</label>
              <div style='display:flex;gap:4px;'>
                <button type='button' class='td-icon-btn' data-action='tr-reply-undo' title='撤销' ${(ctx.replyHistoryIdx ?? 0) <= 0 ? 'disabled' : ''}>${ICONS.undo}</button>
                <button type='button' class='td-icon-btn' data-action='tr-reply-redo' title='重做' ${!ctx.replyHistory || (ctx.replyHistoryIdx ?? 0) >= ctx.replyHistory.length - 1 ? 'disabled' : ''}>${ICONS.redo}</button>
              </div>
            </div>
            <textarea class='td-textarea td-scroll' id='td-tr-result-text' style='flex:1;min-height:140px;'>${escapeHtml(ctx.repairedText || '')}</textarea>
          </div>
        </div>
        <div class='td-modal-foot'>
          <button type='button' class='td-btn' data-action='tr-back-setup'>返回规则配置</button>
          <button type='button' class='td-btn warn' data-action='tr-retry'>重新修复</button>
          <button type='button' class='td-btn primary' data-action='tr-apply'>${ICONS.check} 写回楼层 #${ctx.floorId ?? '-'}</button>
        </div>
      </div>`;
    uiCtx.syncOverlayBounds();
    return;
  }

  const allCands = Array.isArray(ctx.candidates) ? ctx.candidates : [];
  const selectedSet = ctx.selectedKeys instanceof Set ? ctx.selectedKeys : new Set();
  const sFilter = ctx.sourceFilter || 'all';
  const q = (ctx.search || '').trim().toLowerCase();

  const pRegCnt = allCands.filter((c) => c.source === 'presetRegex').length;
  const cRegCnt = allCands.filter((c) => c.source === 'charRegex').length;
  const pEntCnt = allCands.filter((c) => c.source === 'presetPrompt').length;
  const curValidSelCnt = allCands.filter((c) => selectedSet.has(c.key)).length;

  const visible = allCands.filter((c) => {
    if (sFilter === 'selected' && !selectedSet.has(c.key)) return false;
    if (sFilter !== 'all' && sFilter !== 'selected' && c.source !== sFilter) return false;
    if (!q) return true;
    return c.name.toLowerCase().includes(q)
      || c.sourceLabel.toLowerCase().includes(q)
      || c.previewText.toLowerCase().includes(q);
  });

  const rowsHtml = visible.map((c) => {
    const chk = selectedSet.has(c.key);
    return `
      <div class='td-picker-row ${chk ? 'checked' : ''}' style='min-height:36px;padding:5px 8px;'>
        <div class='td-picker-left'>
          <input type='checkbox' class='td-checkbox' data-action='tr-toggle-rule' data-key='${escapeHtml(c.key)}' ${chk ? 'checked' : ''} />
          <span class='td-src-badge'>${escapeHtml(c.sourceLabel)}</span>
          <span class='td-item-name' style='font-size:12.5px;' title='${escapeHtml(c.name)}'>${escapeHtml(c.name)}</span>
        </div>
        <div style='display:flex;align-items:center;gap:4px;flex-shrink:0;'>
          ${c.enabled ? "<span class='td-mode-tag ok'>开</span>" : "<span class='td-src-badge'>关</span>"}
          <button type='button' class='td-icon-btn' data-action='tr-preview-rule' data-key='${escapeHtml(c.key)}' title='预览规则内容'>${ICONS.eye}</button>
        </div>
      </div>`;
  }).join('');

  const anySubExpanded = !!ctx.apiExpanded;
  previewLayerEl.classList.add('is-open');
  previewLayerEl.innerHTML = `
    <div class='td-modal td-modal-tall'>
      <div class='td-modal-head'>
        <div class='td-modal-title'>${ICONS.sparkles} 正文标签修复 · ${ctx.floorId !== null ? `最新 AI 楼层 #${ctx.floorId}` : '未检测到 AI 楼层'}</div>
        <div class='td-modal-head-actions'>
          <button type='button' class='td-icon-btn' data-action='tr-refresh' title='刷新规则与最新楼层'>${ICONS.refresh}</button>
          <button type='button' class='td-icon-btn' data-action='close-preview'>${ICONS.close}</button>
        </div>
      </div>
      <div class='td-modal-body ${anySubExpanded ? '' : 'td-picker-body'}' style='gap:7px;'>
        ${renderCollapsibleAiApiBoxHtml(ctx)}
        <div style='display:flex;align-items:center;gap:6px;padding:6px 9px;border-radius:9px;background:var(--td-surface);border:1px solid var(--td-border);flex-shrink:0;font-size:12px;'>
          <input type='checkbox' class='td-checkbox' id='td-tr-include-prev' data-action='tr-toggle-prev' ${ctx.includePrevAiReply ? 'checked' : ''} />
          <span style='flex:1;min-width:0;color:var(--td-text);'>将上一轮 AI 回复作为格式参考${ctx.prevFloorId !== null ? ` <span style='color:var(--td-text-muted);'>(#${ctx.prevFloorId})</span>` : " <span style='color:var(--td-text-dim);'>(当前无上一轮 AI 回复)</span>"}</span>
        </div>
        <div class='td-field' style='flex-shrink:0;gap:4px;'>
          <label class='td-label' style='margin:0;'>补充修复要求（可选，自动保存）</label>
          <textarea class='td-textarea td-scroll' id='td-tr-extra-instr' style='min-height:56px;height:66px;padding:7px 9px;font-size:12.5px;font-family:inherit;' placeholder='例如：优先保证 &lt;thinking&gt; 和 &lt;content&gt; 成对闭合，严禁修改任何对话与描写正文...'>${escapeHtml(ctx.extraInstruction || '')}</textarea>
        </div>
        <div class='td-field' style='flex:1;min-height:${anySubExpanded ? '180px' : '0'};display:flex;flex-direction:column;gap:5px;'>
          <div class='td-ai-sec-row'>
            <div style='display:flex;align-items:center;gap:5px;min-width:0;'>
              <label class='td-label' data-role='tr-sel-label' style='margin:0;white-space:nowrap;'>标签规则 (当前有效 ${curValidSelCnt} / 总计 ${selectedSet.size})</label>
              <button type='button' class='td-chip sm' data-action='tr-select-visible'>全选可见</button>
              <button type='button' class='td-chip sm' data-action='tr-clear-selected' ${selectedSet.size > 0 ? '' : 'disabled'}>清空</button>
            </div>
          </div>
          <div class='td-search-input-wrap' style='width:100%;flex-shrink:0;'>
            <input class='td-input' id='td-tr-rule-search' type='text' placeholder='筛选规则...' value='${escapeHtml(ctx.search || '')}' style='height:30px;font-size:12px;padding:0 ${ctx.search ? '26px' : '9px'} 0 9px;border-radius:8px;' />
            ${ctx.search ? `<button type='button' class='td-search-clear' data-action='tr-clear-search' title='清空' style='width:22px;height:22px;right:4px;'>${ICONS.close}</button>` : ''}
          </div>
          <div class='td-filter-bar'>
            <button type='button' class='td-chip sm ${sFilter === 'all' ? 'active' : ''}' data-action='tr-set-filter' data-filter='all'>全部 (${allCands.length})</button>
            <button type='button' class='td-chip sm ${sFilter === 'presetRegex' ? 'active' : ''}' data-action='tr-set-filter' data-filter='presetRegex'>预设正则 (${pRegCnt})</button>
            <button type='button' class='td-chip sm ${sFilter === 'charRegex' ? 'active' : ''}' data-action='tr-set-filter' data-filter='charRegex'>角色卡正则 (${cRegCnt})</button>
            <button type='button' class='td-chip sm ${sFilter === 'presetPrompt' ? 'active' : ''}' data-action='tr-set-filter' data-filter='presetPrompt'>预设条目 (${pEntCnt})</button>
            <button type='button' class='td-chip sm ${sFilter === 'selected' ? 'active' : ''}' data-action='tr-set-filter' data-filter='selected' data-role='tr-filter-sel-chip'>已选 (${curValidSelCnt})</button>
          </div>
          <div class='td-picker-list td-scroll' style='border:1px solid var(--td-border);border-radius:10px;padding:5px;min-height:130px;'>
            ${rowsHtml || "<div class='td-group-empty'>无匹配规则条目</div>"}
          </div>
        </div>
      </div>
      ${ctx.lastError && !ctx.loading ? `
        <div class='td-ai-error-bar'>
          <span class='td-ai-error-msg' title='${escapeHtml(ctx.lastError.message)}'>上次修复失败：${escapeHtml(ctx.lastError.message)}</span>
          <div class='td-ai-error-btns'>
            <button type='button' class='td-btn xs danger' data-action='ai-view-error'>查看报错与返回</button>
            <button type='button' class='td-btn xs' data-action='ai-copy-error'>复制</button>
            <button type='button' class='td-icon-btn' data-action='ai-clear-error' title='清除' style='width:22px;height:22px;'>${ICONS.close}</button>
          </div>
        </div>` : ''}
      <div class='td-modal-foot'>
        <button type='button' class='td-btn' data-action='close-preview'>关闭</button>
        ${ctx.repairedText ? `<button type='button' class='td-btn warn' data-action='tr-goto-review' ${ctx.loading ? 'disabled' : ''}>返回检视</button>` : ''}
        <button type='button' class='td-btn ${ctx.loading ? 'danger' : 'primary'}' data-action='tr-run'>${escapeHtml(getTrRunLabel(ctx))}</button>
      </div>
    </div>`;
  uiCtx.syncOverlayBounds();
}

export const tagRepairUiModule = {
  renderPreview(previewLayerEl) {
    if (state.previewCtx?.type === 'tagRepair') {
      renderTagRepairPreview(state.previewCtx, previewLayerEl);
      return true;
    }
    return false;
  },

  handleClick(e, actionEl, action) {
    const previewLayerEl = uiCtx.getPreviewLayer();

    if (action === 'tr-open-setup') {
      openTagRepairSetup();
      return true;
    }
    if (action === 'tr-quick-run') {
      triggerQuickTagRepairLatestAi();
      return true;
    }

    if (state.previewCtx?.type !== 'tagRepair') return false;
    const ctx = state.previewCtx;

    if (action === 'tr-refresh') {
      const { latest: latestMsg, prev: prevMsg } = getRecentAiMessagesSafe();
      ctx.candidates = collectTagRepairRuleCandidates();
      ctx.floorId = latestMsg ? latestMsg.message_id : null;
      ctx.speaker = latestMsg ? (latestMsg.name || 'AI') : '';
      ctx.originalText = latestMsg ? (latestMsg.message || '') : '';
      ctx.prevFloorId = prevMsg ? prevMsg.message_id : null;
      ctx.prevAiText = prevMsg && typeof prevMsg.message === 'string' ? prevMsg.message : '';
      uiCtx.renderPreviewModal();
      notify('success', '已刷新规则与最新 AI 楼层');
      return true;
    }
    if (action === 'tr-toggle-prev') {
      ctx.includePrevAiReply = !!actionEl.checked;
      saveTagRepairConfig({ includePrevAiReply: ctx.includePrevAiReply });
      return true;
    }
    if (action === 'tr-set-filter') {
      ctx.sourceFilter = actionEl.getAttribute('data-filter') || 'all';
      uiCtx.renderPreviewModal();
      return true;
    }
    if (action === 'tr-clear-search') {
      ctx.search = '';
      uiCtx.renderPreviewModal();
      return true;
    }
    if (action === 'tr-preview-rule') {
      e.stopPropagation();
      const k = actionEl.getAttribute('data-key') || '';
      const cand = (ctx.candidates || []).find((c) => c.key === k);
      if (!cand) return true;
      state.selectPopup = {
        type: 'aiItemPreview',
        title: cand.name,
        metas: [cand.sourceLabel, `状态: ${cand.enabled ? '开启' : '关闭'}`],
        content: cand.previewText || '',
      };
      uiCtx.renderSelectPopup();
      return true;
    }
    if (action === 'tr-toggle-rule') {
      const k = actionEl.getAttribute('data-key') || '';
      if (!k) return true;
      if (!(ctx.selectedKeys instanceof Set)) ctx.selectedKeys = new Set();
      if (ctx.selectedKeys.has(k)) ctx.selectedKeys.delete(k);
      else ctx.selectedKeys.add(k);
      saveTagRepairConfig({
        selectedRuleKeys: Array.from(ctx.selectedKeys),
        extraInstruction: ctx.extraInstruction || '',
      });
      updateAssistTagRepairBadge();
      if (ctx.sourceFilter === 'selected') {
        uiCtx.renderPreviewModal();
        return true;
      }
      const curValid = (ctx.candidates || []).filter((c) => ctx.selectedKeys.has(c.key)).length;
      const lbl = previewLayerEl?.querySelector("[data-role='tr-sel-label']");
      if (lbl) lbl.textContent = `标签规则 (当前有效 ${curValid} / 总计 ${ctx.selectedKeys.size})`;
      const chip = previewLayerEl?.querySelector("[data-role='tr-filter-sel-chip']");
      if (chip) chip.textContent = `已选 (${curValid})`;
      const clrBtn = previewLayerEl?.querySelector("[data-action='tr-clear-selected']");
      if (clrBtn) clrBtn.disabled = ctx.selectedKeys.size === 0;
      actionEl.closest('.td-picker-row')?.classList.toggle('checked', ctx.selectedKeys.has(k));
      return true;
    }
    if (action === 'tr-select-visible') {
      if (!(ctx.selectedKeys instanceof Set)) ctx.selectedKeys = new Set();
      let added = 0;
      previewLayerEl?.querySelectorAll("[data-action='tr-toggle-rule'][data-key]").forEach((el) => {
        const k = el.getAttribute('data-key');
        if (k && !ctx.selectedKeys.has(k)) {
          ctx.selectedKeys.add(k);
          added++;
        }
      });
      if (added > 0) {
        saveTagRepairConfig({
          selectedRuleKeys: Array.from(ctx.selectedKeys),
          extraInstruction: ctx.extraInstruction || '',
        });
        updateAssistTagRepairBadge();
        uiCtx.renderPreviewModal();
      }
      return true;
    }
    if (action === 'tr-clear-selected') {
      confirmBySetting('clearAiInputs', {
        title: '清空已选标签规则',
        message: '确定要清空所有已勾选的标签修复规则吗？（含其他角色卡已保存的规则）',
        confirmText: '确认清空',
        confirmClass: 'warn',
        onConfirm: () => {
          ctx.selectedKeys = new Set();
          saveTagRepairConfig({ selectedRuleKeys: [], extraInstruction: ctx.extraInstruction || '' });
          updateAssistTagRepairBadge();
          uiCtx.renderPreviewModal();
        },
      });
      return true;
    }
    if (action === 'tr-run') {
      if (ctx.loading) {
        if (Date.now() - (ctx.startedAt || 0) < 350) return true;
        stopTagRepairJob(ctx);
        return true;
      }
      saveSharedAiApiFieldsFromPreview(previewLayerEl);
      syncAiPreviewDraftInputs(previewLayerEl);
      const extraEl = previewLayerEl?.querySelector('#td-tr-extra-instr');
      if (extraEl) ctx.extraInstruction = extraEl.value;
      saveTagRepairConfig({
        selectedRuleKeys: Array.from(ctx.selectedKeys || []),
        extraInstruction: ctx.extraInstruction || '',
      });
      startTagRepairExecution(ctx);
      return true;
    }
    if (action === 'tr-goto-review' && ctx.repairedText) {
      saveSharedAiApiFieldsFromPreview(previewLayerEl);
      ctx.step = 'review';
      uiCtx.renderPreviewModal();
      return true;
    }
    if (action === 'tr-toggle-diff-only') {
      ctx.onlyChanges = ctx.onlyChanges === false;
      uiCtx.renderPreviewModal();
      return true;
    }
    if (action === 'tr-back-setup') {
      ctx.step = 'setup';
      uiCtx.renderPreviewModal();
      return true;
    }
    if (action === 'tr-retry') {
      startTagRepairExecution(ctx);
      return true;
    }
    if (action === 'tr-copy-result') {
      const txt = previewLayerEl?.querySelector('#td-tr-result-text')?.value ?? ctx.repairedText ?? '';
      copyToClipboard(txt).then(() => notify('success', '已复制修复后全文')).catch(() => notify('error', '复制失败'));
      return true;
    }
    if (action === 'tr-reply-undo') {
      const ta = previewLayerEl?.querySelector('#td-tr-result-text');
      if (ta && Array.isArray(ctx.replyHistory) && ctx.replyHistory[ctx.replyHistoryIdx] !== ta.value) {
        ctx.replyHistory = ctx.replyHistory.slice(0, ctx.replyHistoryIdx + 1);
        ctx.replyHistory.push(ta.value);
        ctx.replyHistoryIdx = ctx.replyHistory.length - 1;
      }
      if (Array.isArray(ctx.replyHistory) && ctx.replyHistoryIdx > 0) {
        ctx.replyHistoryIdx--;
        const val = ctx.replyHistory[ctx.replyHistoryIdx];
        ctx.repairedText = val;
        if (ta) ta.value = val;
        const uBtn = previewLayerEl?.querySelector("[data-action='tr-reply-undo']");
        const rBtn = previewLayerEl?.querySelector("[data-action='tr-reply-redo']");
        if (uBtn) uBtn.disabled = ctx.replyHistoryIdx <= 0;
        if (rBtn) rBtn.disabled = ctx.replyHistoryIdx >= ctx.replyHistory.length - 1;
      }
      return true;
    }
    if (action === 'tr-reply-redo') {
      const ta = previewLayerEl?.querySelector('#td-tr-result-text');
      if (Array.isArray(ctx.replyHistory) && ctx.replyHistoryIdx < ctx.replyHistory.length - 1) {
        ctx.replyHistoryIdx++;
        const val = ctx.replyHistory[ctx.replyHistoryIdx];
        ctx.repairedText = val;
        if (ta) ta.value = val;
        const uBtn = previewLayerEl?.querySelector("[data-action='tr-reply-undo']");
        const rBtn = previewLayerEl?.querySelector("[data-action='tr-reply-redo']");
        if (uBtn) uBtn.disabled = ctx.replyHistoryIdx <= 0;
        if (rBtn) rBtn.disabled = ctx.replyHistoryIdx >= ctx.replyHistory.length - 1;
      }
      return true;
    }
    if (action === 'tr-apply') {
      const finalText = previewLayerEl?.querySelector('#td-tr-result-text')?.value ?? ctx.repairedText ?? '';
      if (!finalText.trim()) {
        notify('warning', '修复结果为空，已阻止写回');
        return true;
      }
      if (typeof ctx.floorId !== 'number' || ctx.floorId < 0) {
        notify('warning', '目标楼层无效');
        return true;
      }
      withBtnLoading(actionEl, () => applyRepairedMessageToFloor(ctx.floorId, finalText).then(() => {
        if (state.tagRepairJob?.ctx === ctx) state.tagRepairJob = null;
        state.previewCtx = null;
        uiCtx.renderPreviewModal();
        notify('success', `已写回并刷新楼层 #${ctx.floorId}`);
      }).catch((err) => {
        logError('写回标签修复结果失败', err);
        notify('error', `写回失败: ${err?.message || err}`);
      }), '写回中...');
      return true;
    }

    return false;
  },

  handleInput(e) {
    const target = e.target;
    if (!target || state.previewCtx?.type !== 'tagRepair') return false;
    const ctx = state.previewCtx;
    if (target.id === 'td-tr-rule-search') {
      ctx.search = target.value;
      if (trSearchTimer) clearTimeout(trSearchTimer);
      trSearchTimer = setTimeout(() => {
        trSearchTimer = null;
        uiCtx.renderPreviewModal();
      }, 120);
      return true;
    }
    if (target.id === 'td-tr-extra-instr') {
      ctx.extraInstruction = target.value;
      scheduleSaveExtraInstruction(target.value);
      return true;
    }
    if (target.id === 'td-tr-result-text') {
      const val = target.value;
      ctx.repairedText = val;
      if (!Array.isArray(ctx.replyHistory)) {
        ctx.replyHistory = [val];
        ctx.replyHistoryIdx = 0;
      } else if (ctx.replyHistory[ctx.replyHistoryIdx] !== val) {
        ctx.replyHistory = ctx.replyHistory.slice(0, ctx.replyHistoryIdx + 1);
        ctx.replyHistory.push(val);
        if (ctx.replyHistory.length > 60) ctx.replyHistory.shift();
        ctx.replyHistoryIdx = ctx.replyHistory.length - 1;
      }
      const pl = uiCtx.getPreviewLayer();
      const uBtn = pl?.querySelector("[data-action='tr-reply-undo']");
      const rBtn = pl?.querySelector("[data-action='tr-reply-redo']");
      if (uBtn) uBtn.disabled = ctx.replyHistoryIdx <= 0;
      if (rBtn) rBtn.disabled = ctx.replyHistoryIdx >= ctx.replyHistory.length - 1;
      return true;
    }
    return false;
  },

  handleChange() {
    return false;
  },
};
