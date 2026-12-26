import { escapeHtml, notify, copyToClipboard, logError, callTH, hasTH } from './utils.js';
import { state, saveStore, serializeRegExpDeep } from './store.js';
import {
  CUSTOM_API_PREFIX,
  getCustomApiList,
  getCustomApiById,
  getApiSecurityConfig,
  isApiSecretsEncrypted,
  isApiSecretsLocked,
  ensureApiSecretsLoaded,
  getApiKeyValue,
  saveCustomApiItem,
  deleteCustomApiItem,
  unlockApiSecretsWithPassword,
  lockApiSecretsNow,
  enableApiMasterPassword,
  changeApiMasterPassword,
  disableApiMasterPassword,
  setKeepUnlockedOnReload,
  resetAllApiSecrets,
  fetchModelsByEndpoint,
} from './api-manager.js';
import {
  ensureAiHistoryLoaded, getAiHistoryListSync,
  getChannelQuotaConfig, saveChannelQuotaConfig, saveModelQuotaConfig,
  getChannelTodayStats, getAllTodayChannelStats,
  deleteAiHistoryItem, deleteAiHistoryItemsBatch, clearAiHistoryErrors, clearAllAiHistory,
} from './ai-usage-store.js';
import { getPresetDetail, savePresetDetail, savePresetRegexes } from './preset-manager.js';
import { cloneWorldbookEntry, getST } from './utils.js';
import { ICONS, uiCtx, confirmBySetting, withBtnLoading } from './ui-common.js';

const AI_SOURCE_LABELS = {
  preset: '预设编辑',
  worldbook: '世界书编辑',
  regex: '正则编辑',
  persona: 'User人设',
  mvu: 'MVU更新',
  tagRepair: '标签修复',
  alias: '短别名',
  companion: '陪伴助手',
};

async function revertRecordOriginalData(rec) {
  const rp = rec?.recoveryPayload;
  if (!rp || typeof rp !== 'object') throw new Error('该记录未包含可还原的原数据');

  if (rp.type === 'tagRepair') {
    const floorId = rp.floorId;
    const orig = String(rp.originalText ?? '');
    if (typeof floorId !== 'number' || floorId < 0) throw new Error('目标楼层无效');
    let ok = false;
    if (hasTH('setChatMessages')) {
      try {
        await callTH('setChatMessages', [{ message_id: floorId, message: orig }], { refresh: 'affected' });
        ok = true;
      } catch (e) {}
    }
    if (!ok) {
      const st = getST();
      const msgObj = st?.chat?.[floorId];
      if (!msgObj) throw new Error(`未找到楼层 #${floorId}`);
      msgObj.mes = orig;
      if (Array.isArray(msgObj.swipes) && typeof msgObj.swipe_id === 'number' && msgObj.swipes[msgObj.swipe_id] !== undefined) {
        msgObj.swipes[msgObj.swipe_id] = orig;
      }
      if (typeof st.saveChat === 'function') await st.saveChat();
    }
    if (hasTH('refreshOneMessage')) {
      try { await callTH('refreshOneMessage', floorId); } catch (e) {}
    }
    return `已还原楼层 #${floorId} 的修复前原文`;
  }

  if (rp.type === 'mvuAiUpdate') {
    const floorId = rp.targetFloor;
    if (typeof floorId !== 'number' || floorId < 0 || !rp.oldMvuData) throw new Error('缺少可还原的 MVU 原数据');
    const opt = { type: 'message', message_id: floorId };
    const nextData = JSON.parse(JSON.stringify(rp.oldMvuData));
    if (typeof window !== 'undefined' && window.Mvu?.replaceMvuData) await window.Mvu.replaceMvuData(nextData, opt);
    else if (hasTH('replaceVariables')) callTH('replaceVariables', nextData, opt);
    else throw new Error('当前环境不支持还原 MVU 变量');
    if (hasTH('refreshOneMessage')) {
      try { await callTH('refreshOneMessage', floorId); } catch (e) {}
    }
    return `已还原楼层 #${floorId} 的修改前 MVU 变量`;
  }

  if (rp.type === 'personaAiEdit') {
    if (!rp.avatarId || !rp.oldPersona) throw new Error('该记录为新建人设，无原人设可还原');
    await callTH('updatePersonaWith', rp.avatarId, (p) => {
      p.name = rp.oldPersona.name;
      p.title = rp.oldPersona.title;
      p.description = rp.oldPersona.description;
      return p;
    }, { render: 'immediate' });
    return `已还原 User 人设「${rp.oldPersona.name || rp.avatarId}」`;
  }

  if (rp.type === 'pmAiEdit') {
    const targetName = rp.presetName || state.presetName || 'in_use';
    const detail = getPresetDetail(targetName);
    let cnt = 0;
    (rp.results || []).forEach((r) => {
      if (r.isAiNew || !r.oldPrompt) return;
      const list = detail[r.listName || 'prompts'] || [];
      const idx = r.oldPrompt.id ? list.findIndex((x) => x && x.id === r.oldPrompt.id) : r.index;
      if (idx >= 0 && idx < list.length) {
        list[idx] = JSON.parse(JSON.stringify(r.oldPrompt));
        cnt++;
      }
    });
    if (cnt === 0) throw new Error('未匹配到可还原的原预设条目');
    await savePresetDetail(targetName, detail);
    return `已还原预设「${targetName}」中的 ${cnt} 个条目`;
  }

  if (rp.type === 'wbAiEdit') {
    const bookName = rp.bookName;
    if (!bookName || !hasTH('replaceWorldbook')) throw new Error('当前环境不支持还原世界书');
    const entries = (await callTH('getWorldbook', bookName) || []).map(cloneWorldbookEntry);
    let cnt = 0;
    (rp.results || []).forEach((r) => {
      if (r.isAiNew) return;
      const target = (r.uid !== undefined && r.uid !== null && r.uid !== -1)
        ? entries.find((x) => x && Number(x.uid) === Number(r.uid))
        : entries[r.index];
      if (!target) return;
      target.content = r.oldContent ?? target.content;
      target.strategy = target.strategy || { type: 'selective', keys: [], keys_secondary: { logic: 'and_any', keys: [] }, scan_depth: 'same_as_global' };
      if (r.oldStrategyType) target.strategy.type = r.oldStrategyType;
      if (typeof r.oldKeys === 'string') {
        target.strategy.keys = r.oldKeys.split(/[\n,，]+/).map((s) => s.trim()).filter(Boolean);
      }
      cnt++;
    });
    if (cnt === 0) throw new Error('未匹配到可还原的原世界书条目');
    await callTH('replaceWorldbook', bookName, entries);
    return `已还原世界书「${bookName}」中的 ${cnt} 个条目`;
  }

  if (rp.type === 'regexAiEdit') {
    const scopeType = rp.scopeType || 'global';
    const presetName = rp.presetName || state.presetName || 'in_use';
    const target = scopeType === 'global'
      ? { type: 'global' }
      : (scopeType === 'character' ? { type: 'character', name: 'current' } : { type: 'preset', name: presetName });
    const list = hasTH('getTavernRegexes') ? JSON.parse(JSON.stringify(callTH('getTavernRegexes', target) || [])) : [];
    let cnt = 0;
    (rp.results || []).forEach((r) => {
      if (r.isAiNew || !r.oldRegex) return;
      const idx = r.oldRegex.id ? list.findIndex((x) => x && x.id === r.oldRegex.id) : r.index;
      if (idx >= 0 && idx < list.length) {
        list[idx] = JSON.parse(JSON.stringify(r.oldRegex));
        cnt++;
      }
    });
    if (cnt === 0) throw new Error('未匹配到可还原的原正则条目');
    if (scopeType === 'preset') await savePresetRegexes(presetName, list, true);
    else await callTH('updateTavernRegexesWith', () => JSON.parse(JSON.stringify(list)), target);
    return `已还原 ${cnt} 条正则`;
  }

  throw new Error('暂不支持还原该类型的记录');
}

function formatRecTime(ts) {
  const d = new Date(Number(ts) || Date.now());
  const pad = (n) => (n < 10 ? `0${n}` : String(n));
  return `${d.getMonth() + 1}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function formatCompactTokens(n) {
  const num = Number(n) || 0;
  if (num >= 10000) return `${(num / 1000).toFixed(1)}k`;
  return String(num);
}

function renderApiRecordsTabHtml(m) {
  const channelStats = getAllTodayChannelStats();
  const all = getAiHistoryListSync();
  const srcFilter = m.recSource || 'all';
  const statusFilter = m.recStatus || 'all';
  const q = (m.recQuery || '').trim().toLowerCase();
  const limit = Number(m.recLimit) || 25;

  const filtered = all.filter((r) => {
    if (srcFilter !== 'all' && r.source !== srcFilter) return false;
    if (statusFilter === 'recoverable' && !r.recoverable) return false;
    if (statusFilter === 'ok' && r.status !== 'ok') return false;
    if (!q) return true;
    return `${r.targetName} ${r.apiName} ${r.model} ${r.summary} ${r.errorText}`.toLowerCase().includes(q);
  });

  const shown = filtered.slice(0, limit);
  m._lastShownRecIds = shown.map((x) => x.id);
  const batchMode = !!m.recBatchMode;
  const selSet = m.recSelectedIds instanceof Set ? m.recSelectedIds : (m.recSelectedIds = new Set());
  const rowsHtml = shown.length === 0
    ? "<div class='td-group-empty'>暂无匹配的调用记录</div>"
    : shown.map((r) => {
        const badge = r.status === 'ok'
          ? "<span class='td-mode-tag ok'>成功</span>"
          : (r.status === 'abort' ? "<span class='td-mode-tag is-ignored'>已停止</span>" : "<span class='td-mode-tag del'>失败</span>");
        const srcLabel = AI_SOURCE_LABELS[r.source] || r.source;
        const checked = batchMode && selSet.has(r.id);
        return `
          <div class='td-mgr-row ${checked ? 'is-active' : ''}' style='padding:8px 10px;gap:5px;'>
            <div class='td-mgr-row-head is-wrap-head'>
              <div class='td-mgr-row-left' style='flex-wrap:wrap;gap:5px;align-items:center;'>
                ${batchMode ? `<input type='checkbox' class='td-checkbox' data-action='api-rec-batch-check' data-id='${escapeHtml(r.id)}' ${checked ? 'checked' : ''} />` : ''}
                ${badge}
                <span class='td-mode-tag multi'>${escapeHtml(srcLabel)}</span>
                ${r.recoverable ? "<span class='td-mode-tag single'>可恢复</span>" : ''}
                <span class='td-mgr-row-title is-wrap' style='font-size:12.5px;'>${escapeHtml(r.targetName || srcLabel)}</span>
              </div>
              <span class='td-src-badge'>${escapeHtml(formatRecTime(r.ts))}</span>
            </div>
            <div class='td-mgr-row-sub' style='gap:6px;'>
              <span>${escapeHtml(r.apiName)}${r.model ? ` · ${escapeHtml(r.model)}` : ''}</span>
              <span>· ${Math.round((r.durationMs || 0) / 1000)}s</span>
              <span>· ~${r.totalTokens || 0} tok</span>
              ${r.resultCount > 0 ? `<span>· ${r.resultCount} 条结果</span>` : ''}
            </div>
            ${r.errorText ? `<div style='font-size:11px;color:var(--td-danger);word-break:break-word;'>${escapeHtml(r.errorText)}</div>` : ''}
            ${batchMode ? '' : `
              <div class='td-mgr-row-actions'>
                ${r.recoverable ? `<button type='button' class='td-btn xs warn' data-action='api-rec-revert' data-id='${escapeHtml(r.id)}'>${ICONS.undo} 还原原数据</button>` : ''}
                ${r.recoverable && Array.isArray(r.recoveryPayload?.results) ? `<button type='button' class='td-btn xs primary' data-action='api-rec-restore' data-id='${escapeHtml(r.id)}'>恢复检视</button>` : ''}
                <button type='button' class='td-btn xs' data-action='api-rec-view' data-id='${escapeHtml(r.id)}'>${ICONS.eye} 详情</button>
                <button type='button' class='td-btn xs danger icon-only' data-action='api-rec-del' data-id='${escapeHtml(r.id)}' title='删除记录'>${ICONS.trash}</button>
              </div>`}
          </div>`;
      }).join('');

  const totalCycleCalls = channelStats.reduce((s, ch) => s + (Number(ch.calls) || 0), 0);
  const channelSummaryHtml = channelStats.length === 0
    ? "<div style='font-size:11.5px;color:var(--td-text-muted);'>当前周期暂无渠道调用记录</div>"
    : channelStats.map((ch) => {
        const qCfg = ch.quota || { dailyCallLimit: 0, dailyTokenLimit: 0, resetHour: 0, warnPercent: 0 };
        const overCall = qCfg.dailyCallLimit > 0 && ch.calls >= qCfg.dailyCallLimit;
        const overTok = qCfg.dailyTokenLimit > 0 && ch.tokens >= qCfg.dailyTokenLimit;
        const isOver = overCall || overTok;
        const isWarn = !isOver && qCfg.warnPercent > 0 && (
          (qCfg.dailyCallLimit > 0 && ch.calls >= Math.ceil((qCfg.dailyCallLimit * qCfg.warnPercent) / 100))
          || (qCfg.dailyTokenLimit > 0 && ch.tokens >= Math.ceil((qCfg.dailyTokenLimit * qCfg.warnPercent) / 100))
        );
        const parts = [];
        if (ch.pluginCalls > 0) parts.push(`插件 ${ch.pluginCalls}`);
        if (ch.hostCalls > 0) parts.push(`酒馆 ${ch.hostCalls}`);
        if (ch.extCalls > 0) parts.push(`外部 ${ch.extCalls}`);
        const modelsHtml = Array.isArray(ch.models) && ch.models.length > 0
          ? `<div style='display:flex;flex-direction:column;gap:3px;padding-top:4px;margin-top:2px;border-top:1px dashed var(--td-border);'>
              ${ch.models.map((ms) => {
                const mq = ms.quota || {};
                const mOver = (mq.dailyCallLimit > 0 && ms.calls >= mq.dailyCallLimit)
                  || (mq.dailyTokenLimit > 0 && ms.tokens >= mq.dailyTokenLimit);
                const mWarn = !mOver && mq.warnPercent > 0 && (
                  (mq.dailyCallLimit > 0 && ms.calls >= Math.ceil((mq.dailyCallLimit * mq.warnPercent) / 100))
                  || (mq.dailyTokenLimit > 0 && ms.tokens >= Math.ceil((mq.dailyTokenLimit * mq.warnPercent) / 100))
                );
                return `
                  <div style='display:flex;align-items:center;justify-content:space-between;gap:6px;font-size:10.5px;color:var(--td-text-muted);'>
                    <span style='min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1;' title='${escapeHtml(ms.displayModel)}'>↳ ${escapeHtml(ms.displayModel)}</span>
                    <span style='flex-shrink:0;white-space:nowrap;'>
                      ${ms.calls}${mq.dailyCallLimit > 0 ? `/${mq.dailyCallLimit}` : ''} 次 · ~${formatCompactTokens(ms.tokens)}${mq.dailyTokenLimit > 0 ? `/${formatCompactTokens(mq.dailyTokenLimit)}` : ''} tok
                      ${mq.resetHourOverride !== null && mq.resetHourOverride !== undefined ? ` · ${mq.resetHour}:00` : ''}
                      ${mOver ? " <span class='td-mode-tag del' style='font-size:9px;padding:0 4px;'>超</span>" : (mWarn ? " <span class='td-mode-tag single' style='font-size:9px;padding:0 4px;'>警</span>" : '')}
                    </span>
                  </div>`;
              }).join('')}
             </div>`
          : '';
        return `
          <div style='display:flex;flex-direction:column;gap:2px;padding:6px 8px;border-radius:8px;background:var(--td-bg-solid);border:1px solid ${isOver ? 'rgba(239,68,68,0.5)' : (isWarn ? 'rgba(245,158,11,0.48)' : 'var(--td-border)')};'>
            <div style='display:flex;align-items:center;gap:5px;flex-wrap:wrap;'>
              <span style='font-size:12px;font-weight:700;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;'>${escapeHtml(ch.label)}</span>
              <span class='td-src-badge'>${qCfg.resetHour}:00 重置</span>
              ${qCfg.warnPercent > 0 ? `<span class='td-src-badge'>预警 ${qCfg.warnPercent}%</span>` : ''}
              ${isOver ? "<span class='td-mode-tag del'>已超额</span>" : (isWarn ? "<span class='td-mode-tag single'>预警</span>" : '')}
            </div>
            <div style='font-size:11px;color:var(--td-text-muted);'>
              ${ch.calls}${qCfg.dailyCallLimit > 0 ? `/${qCfg.dailyCallLimit}` : ''} 次 · ~${formatCompactTokens(ch.tokens)}${qCfg.dailyTokenLimit > 0 ? `/${formatCompactTokens(qCfg.dailyTokenLimit)}` : ''} tok${parts.length ? ` (${parts.join(' · ')})` : ''}
            </div>
            ${modelsHtml}
          </div>`;
      }).join('');

  return `
    <details class='td-storage-card td-storage-module' ${m.recQuotaStatsOpen ? 'open' : ''} style='padding:8px 10px;flex-shrink:0;'>
      <summary class='td-storage-card-head td-storage-module-head' data-action='api-rec-toggle-stats' style='font-size:12.5px;flex-wrap:wrap;gap:6px;'>
        <span class='td-storage-module-title'>今日各渠道用量（纯统计）</span>
        <span class='td-src-badge'>${channelStats.length} 渠道 · ${totalCycleCalls} 次 · 记录 ${all.length}</span>
      </summary>
      <div class='td-storage-module-body'>
        <div class='td-scroll' style='display:flex;flex-direction:column;gap:5px;max-height:150px;overflow-y:auto;'>${channelSummaryHtml}</div>
      </div>
    </details>
    <div class='td-compact-bar'>
      <input class='td-input' id='td-api-rec-search' type='text' placeholder='搜索目标/模型/错误...' value='${escapeHtml(m.recQuery || '')}' style='flex:1;min-width:105px;height:30px;font-size:12px;' />
      <button type='button' class='td-btn xs' data-action='api-open-quota-mgr' title='管理各渠道的每日额度阈值与重置时间'>${ICONS.sliders} 额度管理</button>
      <button type='button' class='td-btn xs ${batchMode ? 'primary' : ''}' data-action='api-rec-toggle-batch'>${batchMode ? '退出批量' : '批量'}</button>
      <button type='button' class='td-btn xs warn' data-action='api-rec-clear-err'>清失败</button>
      <button type='button' class='td-btn xs danger' data-action='api-rec-clear-all'>清空全部</button>
    </div>
    ${batchMode ? `
      <div class='td-char-batch-bar'>
        <div style='display:flex;align-items:center;gap:5px;flex-wrap:wrap;'>
          <span class='td-mode-tag multi' data-role='api-rec-batch-count'>已选 ${selSet.size}</span>
          <button type='button' class='td-chip sm' data-action='api-rec-batch-all'>全选可见 (${shown.length})</button>
          <button type='button' class='td-chip sm' data-action='api-rec-batch-none'>清空</button>
          <button type='button' class='td-btn xs danger' data-action='api-rec-batch-del' data-role='api-rec-batch-del-btn' style='margin-left:auto;' ${selSet.size === 0 ? 'disabled' : ''}>${ICONS.trash} 批量删除 (${selSet.size})</button>
        </div>
      </div>` : ''}
    <div class='td-filter-bar' style='flex-wrap:nowrap;overflow-x:auto;scrollbar-width:none;'>
      ${[['all', '全部'], ['recoverable', '可恢复'], ['preset', '预设'], ['worldbook', '世界书'], ['regex', '正则'], ['persona', '人设'], ['mvu', '变量'], ['tagRepair', '标签'], ['companion', '陪伴']].map(([v, label]) => {
        const isStatus = v === 'recoverable';
        const active = isStatus ? statusFilter === v : (srcFilter === v && statusFilter === 'all');
        return `<button type='button' class='td-chip sm ${active ? 'active' : ''}' data-action='api-rec-filter' data-kind='${isStatus ? 'status' : 'source'}' data-val='${v}'>${label}</button>`;
      }).join('')}
    </div>
    <div class='td-picker-list td-scroll'>
      ${rowsHtml}
      ${filtered.length > shown.length ? `<button type='button' class='td-btn sm' data-action='api-rec-more' style='width:100%;flex-shrink:0;'>加载更多（剩余 ${filtered.length - shown.length} 条）</button>` : ''}
    </div>`;
}

function renderApiManagerModal(modalLayerEl) {
  const m = state.modal || {};
  const tab = m.tab === 'records' ? 'records' : 'configs';
  const list = getCustomApiList();
  const secCfg = getApiSecurityConfig();
  const encrypted = isApiSecretsEncrypted();
  const locked = isApiSecretsLocked();
  const curTarget = String(state.store?.settings?.aiEditConfig?.proxyPreset || '');
  const metaCount = Number(state.store?.extensions?.aiHistoryMeta?.count) || getAiHistoryListSync().length;

  const secBadgeHtml = encrypted
    ? (locked ? "<span class='td-mode-tag del'>已锁定</span>" : "<span class='td-mode-tag ok'>已解锁</span>")
    : "<span class='td-mode-tag single'>未设主密码</span>";

  const rowsHtml = list.length === 0
    ? `<div class='td-group-empty'>暂未添加插件 API。<br>点击右上角「新增 API」即可添加（此处仅管理插件自身保存的 API，不读取或修改酒馆连接）。</div>`
    : list.map((api) => {
        const val = `${CUSTOM_API_PREFIX}${api.id}`;
        const isActive = curTarget === val;
        const isSession = api.keyStorage === 'session';
        const chStats = getChannelTodayStats(val);
        const chQuota = getChannelQuotaConfig(val);
        const isOver = (chQuota.dailyCallLimit > 0 && chStats.calls >= chQuota.dailyCallLimit)
          || (chQuota.dailyTokenLimit > 0 && chStats.tokens >= chQuota.dailyTokenLimit);
        return `
          <div class='td-mgr-row ${isActive ? 'is-active' : ''}'>
            <div class='td-mgr-row-head is-wrap-head'>
              <div class='td-mgr-row-left' style='flex-wrap:wrap;gap:5px;'>
                ${isActive ? "<span class='td-mode-tag ok'>当前默认</span>" : ''}
                ${isOver ? "<span class='td-mode-tag del'>已超额</span>" : ''}
                <span class='td-mode-tag ${isSession ? 'single' : 'multi'}'>${isSession ? '临时会话' : '独立文件'}</span>
                <span class='td-mgr-row-title is-wrap'>${escapeHtml(api.name)}</span>
              </div>
              <span class='td-src-badge'>${locked && !isSession ? '已锁定' : escapeHtml(api.keyMask || '未填 Key')}</span>
            </div>
            <div class='td-mgr-row-sub' style='flex-wrap:wrap;gap:6px;'>
              <span style='word-break:break-all;'>${escapeHtml(api.baseUrl)}</span>
              ${api.model ? `<span>· 模型: ${escapeHtml(api.model)}</span>` : '<span>· 未设默认模型</span>'}
              <span>· 今日 ${chStats.calls}${chQuota.dailyCallLimit > 0 ? `/${chQuota.dailyCallLimit}` : ''} 次 / ~${formatCompactTokens(chStats.tokens)}${chQuota.dailyTokenLimit > 0 ? `/${formatCompactTokens(chQuota.dailyTokenLimit)}` : ''} tok</span>
            </div>
            <div class='td-mgr-row-actions'>
              <button type='button' class='td-btn sm ${isActive ? 'warn' : 'primary'}' data-action='api-set-default' data-id='${escapeHtml(api.id)}'>${isActive ? '切回酒馆' : '设为默认'}</button>
              <button type='button' class='td-btn sm' data-action='api-edit' data-id='${escapeHtml(api.id)}'>${ICONS.edit} 编辑</button>
              <button type='button' class='td-btn sm icon-only danger' data-action='api-delete' data-id='${escapeHtml(api.id)}' data-name='${escapeHtml(api.name)}' title='删除此 API'>${ICONS.trash}</button>
            </div>
          </div>`;
      }).join('');

  modalLayerEl.innerHTML = `
    <div class='td-modal td-modal-tall'>
      <div class='td-modal-head'>
        <div class='td-modal-title'>${ICONS.link} 插件 API 管理 (${list.length})</div>
        <div class='td-modal-head-actions'>
          ${tab === 'configs' ? `<button type='button' class='td-btn sm primary' data-action='api-add'>${ICONS.plus} 新增 API</button>` : ''}
          <button type='button' class='td-icon-btn' data-action='open-help' data-help-key='apiManager' title='功能说明'>${ICONS.help}</button>
          <button type='button' class='td-icon-btn' data-action='close-modal'>${ICONS.close}</button>
        </div>
      </div>
      <div class='td-modal-body td-picker-body' style='gap:8px;'>
        <div class='td-source-tabs' style='grid-template-columns:1fr 1fr;'>
          <button type='button' class='td-source-tab ${tab === 'configs' ? 'active' : ''}' data-action='api-set-tab' data-tab='configs'>API 配置 (${list.length})</button>
          <button type='button' class='td-source-tab ${tab === 'records' ? 'active' : ''}' data-action='api-set-tab' data-tab='records'>额度与记录 (${metaCount})</button>
        </div>
        ${tab === 'records' ? renderApiRecordsTabHtml(m) : `
          <div class='td-storage-card' style='padding:8px 10px;gap:6px;flex-shrink:0;'>
            <div class='td-storage-card-head' style='font-size:12.5px;flex-wrap:wrap;gap:6px;'>
              <div style='display:flex;align-items:center;gap:6px;flex-wrap:wrap;'>
                <span>密钥安全保护</span>
                ${secBadgeHtml}
              </div>
              <div style='display:flex;align-items:center;gap:5px;flex-wrap:wrap;'>
                ${encrypted && locked ? `<button type='button' class='td-btn xs primary' data-action='api-open-unlock'>输入密码解锁</button>` : ''}
                ${encrypted && !locked ? `<button type='button' class='td-btn xs warn' data-action='api-lock-now'>立即锁定</button>` : ''}
                <button type='button' class='td-btn xs' data-action='api-open-security'>${ICONS.settings} 安全设置</button>
              </div>
            </div>
            <div style='font-size:11.5px;color:var(--td-text-muted);line-height:1.45;'>
              密钥独立于主配置保存（导出备份不含密钥，运行日志与报错自动脱敏）。${encrypted ? (secCfg.keepUnlockedOnReload ? '已开启刷新后保持解锁，仅关闭当前标签页或浏览器时失效。' : '当前为纯内存解锁模式，刷新页面后需重新输入主密码。') : '如需防文件泄露，可在「安全设置」中启用可选主密码加密。'}
            </div>
          </div>
          <div class='td-picker-list td-scroll'>${rowsHtml}</div>`}
      </div>
      <div class='td-modal-foot'>
        <span style='margin-right:auto;font-size:11.5px;color:var(--td-text-muted);'>当前默认：${curTarget.startsWith(CUSTOM_API_PREFIX) ? escapeHtml(getCustomApiById(curTarget.slice(CUSTOM_API_PREFIX.length))?.name || '插件 API') : '跟随酒馆当前连接'}</span>
        <button type='button' class='td-btn primary' data-action='close-modal'>完成</button>
      </div>
    </div>`;
  uiCtx.syncOverlayBounds();
}

function renderApiEditPopup(sp, selectLayerEl) {
  const isEdit = !!sp.id;
  const models = Array.isArray(sp.fetchedModels) ? sp.fetchedModels : [];
  const lockedBackend = sp.keyStorage !== 'session' && isApiSecretsLocked();
  const modelPickerHtml = models.length > 0
    ? `<select class='td-select' id='td-api-model-pick' style='width:100%;height:32px;font-size:12px;margin-top:4px;'>
         <option value=''>— 从已拉取的 ${models.length} 个模型中选择 —</option>
         ${models.map((m) => `<option value='${escapeHtml(m)}' ${m === sp.model ? 'selected' : ''}>${escapeHtml(m)}</option>`).join('')}
       </select>`
    : '';

  selectLayerEl.innerHTML = `
    <div class='td-modal td-modal-sm'>
      <div class='td-modal-head'>
        <div class='td-modal-title'>${isEdit ? '编辑 API 配置' : '新增 API 配置'}</div>
        <button type='button' class='td-icon-btn' data-action='close-select-popup'>${ICONS.close}</button>
      </div>
      <div class='td-modal-body' style='gap:8px;'>
        ${lockedBackend ? `<div class='td-attr-warn-banner' style='font-size:11.5px;'>后端密钥库已锁定，若需保存或修改持久密钥，请先解锁；或改为「仅本次会话记住」。</div>` : ''}
        <div class='td-field'>
          <label class='td-label'>配置名称</label>
          <input class='td-input' id='td-api-name' type='text' placeholder='例如：DeepSeek 官转 / Claude 备用' value='${escapeHtml(sp.name || '')}' />
        </div>
        <div class='td-field'>
          <label class='td-label'>Base URL（OpenAI 兼容接口）</label>
          <input class='td-input' id='td-api-url' type='text' placeholder='例如：https://api.openai.com/v1' value='${escapeHtml(sp.baseUrl || '')}' />
        </div>
        <div class='td-field'>
          <label class='td-label'>API Key ${isEdit && !sp.keyTouched ? `<span style='font-weight:400;color:var(--td-text-muted);'>（留空则保留原 Key：${escapeHtml(sp.origMask || '无')}）</span>` : ''}</label>
          <div style='display:flex;gap:5px;align-items:center;'>
            <input class='td-input' id='td-api-key' type='${sp.showKey ? 'text' : 'password'}' autocomplete='off' placeholder='${isEdit && !sp.keyTouched ? '留空不修改原有 API Key' : '输入 API Key...'}' value='${escapeHtml(sp.apiKey || '')}' style='flex:1;min-width:0;' />
            <button type='button' class='td-btn sm icon-only' data-action='api-form-toggle-show-key' title='${sp.showKey ? '隐藏' : '临时明文显示'}'>${sp.showKey ? ICONS.eyeOff : ICONS.eye}</button>
          </div>
        </div>
        <div class='td-field'>
          <label class='td-label'>默认模型名</label>
          <div style='display:flex;gap:5px;align-items:center;'>
            <input class='td-input' id='td-api-model' type='text' placeholder='例如：gpt-4o-mini / claude-sonnet-4' value='${escapeHtml(sp.model || '')}' style='flex:1;min-width:0;' />
            <button type='button' class='td-btn sm' data-action='api-form-fetch-models' style='flex-shrink:0;'>拉取</button>
          </div>
          ${modelPickerHtml}
        </div>
        <div class='td-field'>
          <label class='td-label'>密钥存储方式</label>
          <select class='td-select' id='td-api-storage'>
            <option value='backend' ${sp.keyStorage !== 'session' ? 'selected' : ''}>持久保存（独立后端文件，与主配置分离）</option>
            <option value='session' ${sp.keyStorage === 'session' ? 'selected' : ''}>仅本次会话记住（关闭标签页/浏览器自动销毁）</option>
          </select>
        </div>
        <div class='td-form-grid'>
          <div class='td-field'>
            <label class='td-label'>每日次数上限 (0不限)</label>
            <input class='td-input' id='td-api-limit-calls' type='number' min='0' value='${Number(sp.dailyCallLimit) || 0}' />
          </div>
          <div class='td-field'>
            <label class='td-label'>每日 Token 软上限 (0不限)</label>
            <input class='td-input' id='td-api-limit-tokens' type='number' min='0' value='${Number(sp.dailyTokenLimit) || 0}' />
          </div>
        </div>
        <div class='td-form-grid'>
          <div class='td-field'>
            <label class='td-label'>每日额度重置时间 (0 ~ 23 点)</label>
            <input class='td-input' id='td-api-reset-hour' type='number' min='0' max='23' value='${Number(sp.resetHour) || 0}' />
          </div>
          <div class='td-field'>
            <label class='td-label'>预警阈值 % (可选，0关闭)</label>
            <input class='td-input' id='td-api-warn-percent' type='number' min='0' max='99' value='${Number(sp.warnPercent) || 0}' />
          </div>
        </div>
      </div>
      <div class='td-modal-foot'>
        <button type='button' class='td-btn' data-action='close-select-popup'>取消</button>
        <button type='button' class='td-btn primary' data-action='api-form-save'>${ICONS.save} 保存 API</button>
      </div>
    </div>`;
  uiCtx.syncOverlayBounds();
}

function renderApiUnlockPopup(sp, selectLayerEl) {
  selectLayerEl.innerHTML = `
    <div class='td-modal td-modal-sm'>
      <div class='td-modal-head'>
        <div class='td-modal-title'>解锁 API 密钥库</div>
        <button type='button' class='td-icon-btn' data-action='close-select-popup'>${ICONS.close}</button>
      </div>
      <div class='td-modal-body' style='gap:8px;'>
        <div style='font-size:12px;color:var(--td-text-muted);line-height:1.5;'>当前插件后端 API 密钥已使用主密码加密保护，输入主密码后即可解锁使用。</div>
        <div class='td-field'>
          <label class='td-label'>主密码</label>
          <input class='td-input' id='td-api-unlock-pwd' type='password' autocomplete='current-password' placeholder='请输入主密码...' />
        </div>
        ${sp.errorMsg ? `<div class='td-attr-warn-banner' style='font-size:11.5px;'>${escapeHtml(sp.errorMsg)}</div>` : ''}
      </div>
      <div class='td-modal-foot'>
        <button type='button' class='td-btn' data-action='close-select-popup'>取消</button>
        <button type='button' class='td-btn primary' data-action='api-unlock-submit'>解锁</button>
      </div>
    </div>`;
  uiCtx.syncOverlayBounds();
}

function renderApiSecurityPopup(sp, selectLayerEl) {
  const secCfg = getApiSecurityConfig();
  const encrypted = isApiSecretsEncrypted();
  const locked = isApiSecretsLocked();

  const bodyHtml = !encrypted
    ? `
      <div style='font-size:12px;color:var(--td-text-muted);line-height:1.5;'>
        启用主密码后，持久保存在后端文件 <code>taverndeck_api_secrets.json</code> 中的所有 API Key 将使用 <strong>PBKDF2 + AES-GCM</strong> 加密。忘记密码只能重置清空密钥。
      </div>
      <div class='td-field'>
        <label class='td-label'>设置主密码（至少 4 位）</label>
        <input class='td-input' id='td-api-sec-new-pwd' type='password' autocomplete='new-password' placeholder='输入主密码...' />
      </div>
      <div class='td-field'>
        <label class='td-label'>确认主密码</label>
        <input class='td-input' id='td-api-sec-confirm-pwd' type='password' autocomplete='new-password' placeholder='再次输入主密码...' />
      </div>
      <div class='td-setting-row' style='padding:7px 9px;'>
        <div>
          <div class='td-setting-title' style='font-size:12.5px;'>刷新页面后保持解锁</div>
          <div class='td-setting-desc'>通过 sessionStorage 保存派生密钥：刷新酒馆不失效，关闭标签页或浏览器自动失效</div>
        </div>
        <input type='checkbox' class='td-checkbox' id='td-api-sec-keep-reload' ${secCfg.keepUnlockedOnReload ? 'checked' : ''} />
      </div>
      <button type='button' class='td-btn primary' data-action='api-sec-enable' style='width:100%;'>启用主密码加密</button>`
    : `
      <div class='td-setting-row' style='padding:7px 9px;'>
        <div>
          <div class='td-setting-title' style='font-size:12.5px;'>刷新页面后保持解锁</div>
          <div class='td-setting-desc'>开启时刷新页面无需重输密码，仅关闭当前标签页或浏览器时失效</div>
        </div>
        <input type='checkbox' class='td-checkbox' id='td-api-sec-keep-reload' ${secCfg.keepUnlockedOnReload ? 'checked' : ''} />
      </div>
      <div class='td-field'>
        <label class='td-label'>原主密码（修改或关闭加密必填）</label>
        <input class='td-input' id='td-api-sec-old-pwd' type='password' autocomplete='current-password' placeholder='输入当前主密码...' />
      </div>
      <div class='td-field'>
        <label class='td-label'>新主密码（仅修改密码时填写）</label>
        <input class='td-input' id='td-api-sec-new-pwd' type='password' autocomplete='new-password' placeholder='至少 4 位...' />
      </div>
      <div class='td-dual-btn-row'>
        <button type='button' class='td-btn sm primary' data-action='api-sec-change'>修改主密码</button>
        <button type='button' class='td-btn sm warn' data-action='api-sec-disable'>关闭加密</button>
      </div>
      <div style='font-size:11.5px;color:var(--td-text-muted);'>当前状态：${locked ? '已锁定' : '已解锁'}</div>`;

  selectLayerEl.innerHTML = `
    <div class='td-modal td-modal-sm'>
      <div class='td-modal-head'>
        <div class='td-modal-title'>${ICONS.settings} API 密钥安全设置</div>
        <button type='button' class='td-icon-btn' data-action='close-select-popup'>${ICONS.close}</button>
      </div>
      <div class='td-modal-body' style='gap:9px;'>
        ${bodyHtml}
        <div style='border-top:1px dashed var(--td-border-strong);padding-top:8px;display:flex;justify-content:space-between;align-items:center;gap:8px;'>
          <span style='font-size:11.5px;color:var(--td-text-muted);'>忘记主密码？可清空全部已存密钥后重填。</span>
          <button type='button' class='td-btn xs danger' data-action='api-sec-reset-all' style='flex-shrink:0;'>重置密钥</button>
        </div>
      </div>
      <div class='td-modal-foot'>
        <button type='button' class='td-btn primary' data-action='close-select-popup'>完成</button>
      </div>
    </div>`;
  uiCtx.syncOverlayBounds();
}

function syncFormFromDom(sp, selectLayerEl) {
  if (!sp || !selectLayerEl) return;
  const q = (sel) => selectLayerEl.querySelector(sel);
  if (q('#td-api-name')) sp.name = q('#td-api-name').value;
  if (q('#td-api-url')) sp.baseUrl = q('#td-api-url').value;
  if (q('#td-api-key')) {
    const val = q('#td-api-key').value;
    if (val !== sp.apiKey) sp.keyTouched = true;
    sp.apiKey = val;
  }
  if (q('#td-api-model')) sp.model = q('#td-api-model').value;
  if (q('#td-api-storage')) sp.keyStorage = q('#td-api-storage').value === 'session' ? 'session' : 'backend';
  if (q('#td-api-limit-calls')) sp.dailyCallLimit = Math.max(0, Math.round(Number(q('#td-api-limit-calls').value) || 0));
  if (q('#td-api-limit-tokens')) sp.dailyTokenLimit = Math.max(0, Math.round(Number(q('#td-api-limit-tokens').value) || 0));
  if (q('#td-api-reset-hour')) sp.resetHour = Math.max(0, Math.min(23, Math.floor(Number(q('#td-api-reset-hour').value) || 0)));
  if (q('#td-api-warn-percent')) {
    const wp = Number(q('#td-api-warn-percent').value);
    sp.warnPercent = (!Number.isNaN(wp) && wp > 0) ? Math.max(1, Math.min(99, Math.round(wp))) : 0;
  }
}

export const apiManagerUiModule = {
  renderModal(m, modalLayerEl) {
    if (m.type === 'apiManager') {
      renderApiManagerModal(modalLayerEl);
      return true;
    }
    return false;
  },

  renderSelectPopup(sp, selectLayerEl) {
    if (sp.type === 'apiQuotaManager') {
      const stats = getAllTodayChannelStats();
      const expandedMap = (sp.expandedChannels && typeof sp.expandedChannels === 'object')
        ? sp.expandedChannels
        : (sp.expandedChannels = {});
      const rows = stats.length === 0
        ? "<div class='td-group-empty'>暂无可配置的渠道（请先新增插件 API 或发起过一次请求）</div>"
        : stats.map((ch) => {
            const q = ch.quota || { dailyCallLimit: 0, dailyTokenLimit: 0, resetHour: 0, warnPercent: 0, models: {} };
            const isOpen = !!expandedMap[ch.channelKey];
            const modelStats = Array.isArray(ch.models) ? ch.models : [];
            const modelRowsHtml = modelStats.map((ms) => {
              const mq = ms.quota || {};
              const hasOverride = mq.dailyCallLimit > 0 || mq.dailyTokenLimit > 0 || mq.resetHourOverride !== null || mq.warnPercentOverride !== null;
              return `
                <div class='td-storage-row' data-mq-row='1' data-key='${escapeHtml(ch.channelKey)}' data-model='${escapeHtml(ms.model)}' style='padding:6px 8px;gap:5px;flex-direction:column;align-items:stretch;'>
                  <div style='display:flex;align-items:center;justify-content:space-between;gap:6px;'>
                    <span style='font-size:11.5px;font-weight:700;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;' title='${escapeHtml(ms.displayModel)}'>${escapeHtml(ms.displayModel)}</span>
                    <span class='td-src-badge'>今日 ${ms.calls} 次 / ~${formatCompactTokens(ms.tokens)} tok</span>
                  </div>
                  <div style='display:grid;grid-template-columns:1fr 1fr 0.78fr 0.78fr auto auto;gap:4px;align-items:end;'>
                    <div class='td-field' style='gap:2px;'>
                      <span class='td-label' style='font-size:10px;'>次数</span>
                      <input class='td-input' data-mq-field='calls' type='number' min='0' value='${mq.dailyCallLimit || 0}' style='height:27px;font-size:11.5px;padding:0 5px;' />
                    </div>
                    <div class='td-field' style='gap:2px;'>
                      <span class='td-label' style='font-size:10px;'>Token</span>
                      <input class='td-input' data-mq-field='tokens' type='number' min='0' value='${mq.dailyTokenLimit || 0}' style='height:27px;font-size:11.5px;padding:0 5px;' />
                    </div>
                    <div class='td-field' style='gap:2px;'>
                      <span class='td-label' style='font-size:10px;'>重置点</span>
                      <input class='td-input' data-mq-field='resetHour' type='number' min='0' max='23' placeholder='继承' value='${mq.resetHourOverride !== null && mq.resetHourOverride !== undefined ? mq.resetHourOverride : ''}' style='height:27px;font-size:11.5px;padding:0 5px;' />
                    </div>
                    <div class='td-field' style='gap:2px;'>
                      <span class='td-label' style='font-size:10px;'>预警%</span>
                      <input class='td-input' data-mq-field='warnPercent' type='number' min='0' max='99' placeholder='继承' value='${mq.warnPercentOverride !== null && mq.warnPercentOverride !== undefined ? mq.warnPercentOverride : ''}' style='height:27px;font-size:11.5px;padding:0 5px;' />
                    </div>
                    <button type='button' class='td-btn xs primary' data-action='api-mq-save' data-key='${escapeHtml(ch.channelKey)}' data-model='${escapeHtml(ms.model)}' style='height:27px;'>保存</button>
                    ${hasOverride ? `<button type='button' class='td-btn xs danger icon-only' data-action='api-mq-del' data-key='${escapeHtml(ch.channelKey)}' data-model='${escapeHtml(ms.model)}' title='清除模型独立限制' style='height:27px;width:27px;'>${ICONS.trash}</button>` : ''}
                  </div>
                </div>`;
            }).join('');

            return `
              <div class='td-mgr-row' style='padding:8px 10px;gap:6px;'>
                <div class='td-mgr-row-head is-wrap-head'>
                  <div class='td-mgr-row-left' style='flex-wrap:wrap;gap:5px;align-items:center;'>
                    <span class='td-mgr-row-title is-wrap'>${escapeHtml(ch.label)}</span>
                    <span class='td-src-badge'>周期 ${ch.cycleKey || ''} · ${q.resetHour}:00 重置</span>
                  </div>
                  <button type='button' class='td-chip sm ${isOpen ? 'active' : ''}' data-action='api-chq-toggle-models' data-key='${escapeHtml(ch.channelKey)}'>模型额度 (${modelStats.length}) ${isOpen ? '▴' : '▾'}</button>
                </div>
                <div style='display:grid;grid-template-columns:1fr 1fr 0.78fr 0.78fr auto;gap:5px;align-items:end;'>
                  <div class='td-field' style='gap:3px;'>
                    <span class='td-label' style='font-size:10.5px;'>次数上限</span>
                    <input class='td-input' data-chq-field='calls' data-key='${escapeHtml(ch.channelKey)}' type='number' min='0' value='${q.dailyCallLimit}' style='height:29px;font-size:12px;padding:0 6px;' />
                  </div>
                  <div class='td-field' style='gap:3px;'>
                    <span class='td-label' style='font-size:10.5px;'>Token 上限</span>
                    <input class='td-input' data-chq-field='tokens' data-key='${escapeHtml(ch.channelKey)}' type='number' min='0' value='${q.dailyTokenLimit}' style='height:29px;font-size:12px;padding:0 6px;' />
                  </div>
                  <div class='td-field' style='gap:3px;'>
                    <span class='td-label' style='font-size:10.5px;'>重置(0-23)</span>
                    <input class='td-input' data-chq-field='resetHour' data-key='${escapeHtml(ch.channelKey)}' type='number' min='0' max='23' value='${q.resetHour}' style='height:29px;font-size:12px;padding:0 6px;' />
                  </div>
                  <div class='td-field' style='gap:3px;'>
                    <span class='td-label' style='font-size:10.5px;'>预警%(可选)</span>
                    <input class='td-input' data-chq-field='warnPercent' data-key='${escapeHtml(ch.channelKey)}' type='number' min='0' max='99' value='${q.warnPercent || 0}' style='height:29px;font-size:12px;padding:0 6px;' />
                  </div>
                  <button type='button' class='td-btn sm primary' data-action='api-chq-row-save' data-key='${escapeHtml(ch.channelKey)}' data-label='${escapeHtml(ch.label)}' style='height:29px;'>保存</button>
                </div>
                ${isOpen ? `
                  <div style='display:flex;flex-direction:column;gap:5px;padding-top:6px;border-top:1px dashed var(--td-border-strong);'>
                    <div style='display:flex;gap:5px;align-items:center;'>
                      <input class='td-input' data-mq-add-input='1' data-key='${escapeHtml(ch.channelKey)}' type='text' placeholder='手动添加模型名（如 gemini-2.5-pro）...' style='flex:1;height:28px;font-size:12px;' />
                      <button type='button' class='td-btn xs primary' data-action='api-mq-add' data-key='${escapeHtml(ch.channelKey)}' style='height:28px;'>+ 添加模型</button>
                    </div>
                    ${modelRowsHtml || "<div style='font-size:11px;color:var(--td-text-dim);padding:2px 4px;'>暂无已统计或已配置的模型，可手动添加或在发起请求后自动出现</div>"}
                  </div>` : ''}
              </div>`;
          }).join('');
      selectLayerEl.innerHTML = `
        <div class='td-modal td-modal-tall'>
          <div class='td-modal-head'>
            <div class='td-modal-title'>${ICONS.sliders} 渠道与模型额度管理</div>
            <button type='button' class='td-icon-btn' data-action='close-select-popup'>${ICONS.close}</button>
          </div>
          <div class='td-modal-body td-picker-body' style='gap:8px;'>
            <div class='td-setting-desc'>支持渠道总上限 + 各模型独立上限。<strong>重置点</strong>：0~23（如 16 表示每天 16:00 自动重置）。<strong>预警%（可选）</strong>：0 为关闭提前预警，填如 80 表示达到上限 80% 时提醒一次。模型的重置点/预警%留空表示继承渠道设置。</div>
            <div class='td-picker-list td-scroll'>${rows}</div>
          </div>
          <div class='td-modal-foot'>
            <button type='button' class='td-btn primary' data-action='close-select-popup'>完成</button>
          </div>
        </div>`;
      uiCtx.syncOverlayBounds();
      return true;
    }
    if (sp.type === 'apiRecDetail' && sp.record) {
      const r = sp.record;
      selectLayerEl.innerHTML = `
        <div class='td-modal td-modal-tall'>
          <div class='td-modal-head'>
            <div class='td-modal-title'>调用记录详情 · ${escapeHtml(AI_SOURCE_LABELS[r.source] || r.source)}</div>
            <div class='td-modal-head-actions'>
              <button type='button' class='td-icon-btn' data-action='api-rec-copy-raw' title='复制原始内容'>${ICONS.copy}</button>
              <button type='button' class='td-icon-btn' data-action='close-select-popup'>${ICONS.close}</button>
            </div>
          </div>
          <div class='td-modal-body'>
            <div class='td-code-block'>${escapeHtml([
              `时间：${formatRecTime(r.ts)}`,
              `来源：${AI_SOURCE_LABELS[r.source] || r.source} · ${r.targetName || '-'}`,
              `接口：${r.apiName}${r.model ? ` / ${r.model}` : ''}`,
              `状态：${r.status} · 耗时 ${Math.round((r.durationMs || 0) / 1000)}s · 估算 ${r.totalTokens || 0} tok`,
            ].join('\n'))}</div>
            ${r.errorText ? `<div class='td-code-block' style='border-color:rgba(239,68,68,0.45);'>${escapeHtml(r.errorText)}</div>` : ''}
            ${r.summary ? `<div class='td-code-block'>整体说明：${escapeHtml(r.summary)}</div>` : ''}
            <div class='td-field' style='flex:1;display:flex;flex-direction:column;min-height:150px;'>
              <label class='td-label'>原始返回内容</label>
              <textarea class='td-textarea td-scroll' readonly style='flex:1;min-height:150px;'>${escapeHtml(r.rawReply || '（无返回正文）')}</textarea>
            </div>
          </div>
          <div class='td-modal-foot'>
            ${r.recoverable ? `<button type='button' class='td-btn warn' data-action='api-rec-revert' data-id='${escapeHtml(r.id)}'>${ICONS.undo} 还原原数据</button>` : ''}
            ${r.recoverable && Array.isArray(r.recoveryPayload?.results) ? `<button type='button' class='td-btn primary' data-action='api-rec-restore' data-id='${escapeHtml(r.id)}'>恢复到检视弹窗</button>` : ''}
            <button type='button' class='td-btn' data-action='close-select-popup'>关闭</button>
          </div>
        </div>`;
      uiCtx.syncOverlayBounds();
      return true;
    }
    if (sp.type === 'apiEditForm') {
      renderApiEditPopup(sp, selectLayerEl);
      return true;
    }
    if (sp.type === 'apiUnlock') {
      renderApiUnlockPopup(sp, selectLayerEl);
      return true;
    }
    if (sp.type === 'apiSecurity') {
      renderApiSecurityPopup(sp, selectLayerEl);
      return true;
    }
    return false;
  },

  handleClick(e, actionEl, action) {
    const selectLayerEl = uiCtx.getSelectLayer();

    if (action === 'open-api-manager') {
      withBtnLoading(actionEl, async () => {
        await ensureApiSecretsLoaded(false);
        await ensureAiHistoryLoaded(false);
        state.modal = { type: 'apiManager', tab: 'configs', recSource: 'all', recStatus: 'all', recQuery: '', recLimit: 25 };
        uiCtx.renderModal();
      }, '加载中...');
      return true;
    }
    if (action === 'api-set-tab' && state.modal?.type === 'apiManager') {
      state.modal.tab = actionEl.getAttribute('data-tab') === 'records' ? 'records' : 'configs';
      if (state.modal.tab === 'records') {
        ensureAiHistoryLoaded(false).then(() => { if (state.modal?.type === 'apiManager') uiCtx.renderModal(); });
      }
      uiCtx.renderModal();
      return true;
    }
    if (action === 'api-rec-toggle-stats' && state.modal?.type === 'apiManager') {
      state.modal.recQuotaStatsOpen = !state.modal.recQuotaStatsOpen;
      return true;
    }
    if (action === 'api-open-quota-mgr') {
      state.selectPopup = { type: 'apiQuotaManager' };
      uiCtx.renderSelectPopup();
      return true;
    }
    if (action === 'api-chq-toggle-models' && state.selectPopup?.type === 'apiQuotaManager') {
      const key = actionEl.getAttribute('data-key') || '';
      if (!key) return true;
      state.selectPopup.expandedChannels = state.selectPopup.expandedChannels || {};
      state.selectPopup.expandedChannels[key] = !state.selectPopup.expandedChannels[key];
      uiCtx.renderSelectPopup();
      return true;
    }
    if (action === 'api-chq-row-save' && state.selectPopup?.type === 'apiQuotaManager') {
      const key = actionEl.getAttribute('data-key') || '';
      const label = actionEl.getAttribute('data-label') || key;
      const row = actionEl.closest('.td-mgr-row');
      if (!key || !row) return true;
      const calls = Number(row.querySelector("[data-chq-field='calls']")?.value) || 0;
      const tokens = Number(row.querySelector("[data-chq-field='tokens']")?.value) || 0;
      const resetHour = Math.max(0, Math.min(23, Math.floor(Number(row.querySelector("[data-chq-field='resetHour']")?.value) || 0)));
      const wpRaw = Number(row.querySelector("[data-chq-field='warnPercent']")?.value);
      const warnPercent = (!Number.isNaN(wpRaw) && wpRaw > 0) ? Math.max(1, Math.min(99, Math.round(wpRaw))) : 0;
      saveChannelQuotaConfig(key, { dailyCallLimit: calls, dailyTokenLimit: tokens, resetHour, warnPercent });
      uiCtx.renderSelectPopup();
      if (state.modal?.type === 'apiManager') uiCtx.renderModal();
      notify('success', `已保存「${label}」渠道设置（${resetHour}:00 重置${warnPercent > 0 ? ` · 预警 ${warnPercent}%` : ' · 预警关闭'}）`);
      return true;
    }
    if (action === 'api-mq-add' && state.selectPopup?.type === 'apiQuotaManager') {
      const key = actionEl.getAttribute('data-key') || '';
      const inp = actionEl.parentElement?.querySelector("[data-mq-add-input='1']");
      const modelName = String(inp?.value || '').trim();
      if (!key || !modelName) { notify('warning', '请输入要配置额度的模型名称'); inp?.focus(); return true; }
      saveModelQuotaConfig(key, modelName, { dailyCallLimit: 0, dailyTokenLimit: 0, resetHour: null, warnPercent: null });
      // 确保空覆写也能先出现在列表里供编辑
      const chCfg = getChannelQuotaConfig(key);
      if (!chCfg.models[modelName]) {
        const nextModels = Object.assign({}, chCfg.models, {
          [modelName]: { dailyCallLimit: 100, dailyTokenLimit: 0, resetHour: null, warnPercent: null },
        });
        saveChannelQuotaConfig(key, { models: nextModels });
      }
      state.selectPopup.expandedChannels = state.selectPopup.expandedChannels || {};
      state.selectPopup.expandedChannels[key] = true;
      uiCtx.renderSelectPopup();
      if (state.modal?.type === 'apiManager') uiCtx.renderModal();
      notify('success', `已添加模型「${modelName}」，请调整后点击保存`);
      return true;
    }
    if (action === 'api-mq-save' && state.selectPopup?.type === 'apiQuotaManager') {
      const key = actionEl.getAttribute('data-key') || '';
      const model = actionEl.getAttribute('data-model') || '';
      const row = actionEl.closest("[data-mq-row='1']");
      if (!key || !model || !row) return true;
      const calls = Number(row.querySelector("[data-mq-field='calls']")?.value) || 0;
      const tokens = Number(row.querySelector("[data-mq-field='tokens']")?.value) || 0;
      const rhRaw = String(row.querySelector("[data-mq-field='resetHour']")?.value ?? '').trim();
      const wpRaw = String(row.querySelector("[data-mq-field='warnPercent']")?.value ?? '').trim();
      saveModelQuotaConfig(key, model, {
        dailyCallLimit: calls,
        dailyTokenLimit: tokens,
        resetHour: rhRaw === '' ? null : rhRaw,
        warnPercent: wpRaw === '' ? null : wpRaw,
      });
      uiCtx.renderSelectPopup();
      if (state.modal?.type === 'apiManager') uiCtx.renderModal();
      notify('success', `已保存模型「${model}」额度设置`);
      return true;
    }
    if (action === 'api-mq-del' && state.selectPopup?.type === 'apiQuotaManager') {
      const key = actionEl.getAttribute('data-key') || '';
      const model = actionEl.getAttribute('data-model') || '';
      if (!key || !model) return true;
      saveModelQuotaConfig(key, model, null);
      uiCtx.renderSelectPopup();
      if (state.modal?.type === 'apiManager') uiCtx.renderModal();
      notify('info', `已移除模型「${model}」的独立额度设置`);
      return true;
    }
    if (action === 'api-rec-revert') {
      const id = actionEl.getAttribute('data-id');
      const rec = getAiHistoryListSync().find((x) => x.id === id);
      if (!rec?.recoverable) { notify('warning', '该记录不包含可还原的原数据'); return true; }
      confirmBySetting('saveAndApply', {
        title: '还原修改前原数据确认',
        message: `确定要将「${rec.targetName || AI_SOURCE_LABELS[rec.source] || rec.source}」还原为此次 AI 修改之前的原数据吗？`,
        confirmText: '确认还原',
        confirmClass: 'warn',
        onConfirm: () => {
          withBtnLoading(actionEl, () => revertRecordOriginalData(rec).then((msg) => {
            notify('success', msg);
          }).catch((err) => {
            logError('还原原数据失败', err);
            notify('error', err?.message || String(err));
          }), '还原中...');
        },
      });
      return true;
    }
    if (action === 'api-rec-filter' && state.modal?.type === 'apiManager') {
      const kind = actionEl.getAttribute('data-kind');
      const val = actionEl.getAttribute('data-val') || 'all';
      if (kind === 'status') {
        state.modal.recStatus = val;
        state.modal.recSource = 'all';
      } else {
        state.modal.recSource = val;
        state.modal.recStatus = 'all';
      }
      state.modal.recLimit = 25;
      uiCtx.renderModal();
      return true;
    }
    if (action === 'api-rec-more' && state.modal?.type === 'apiManager') {
      state.modal.recLimit = (Number(state.modal.recLimit) || 25) + 25;
      uiCtx.renderModal();
      return true;
    }
    if (action === 'api-rec-toggle-batch' && state.modal?.type === 'apiManager') {
      state.modal.recBatchMode = !state.modal.recBatchMode;
      state.modal.recSelectedIds = new Set();
      uiCtx.renderModal();
      return true;
    }
    if (action === 'api-rec-batch-check' && state.modal?.type === 'apiManager') {
      const id = actionEl.getAttribute('data-id') || '';
      if (!id) return true;
      const selSet = state.modal.recSelectedIds instanceof Set ? state.modal.recSelectedIds : (state.modal.recSelectedIds = new Set());
      if (selSet.has(id)) selSet.delete(id);
      else selSet.add(id);
      actionEl.closest('.td-mgr-row')?.classList.toggle('is-active', selSet.has(id));
      const modalEl = uiCtx.getModalLayer();
      const cntEl = modalEl?.querySelector("[data-role='api-rec-batch-count']");
      if (cntEl) cntEl.textContent = `已选 ${selSet.size}`;
      const delBtn = modalEl?.querySelector("[data-role='api-rec-batch-del-btn']");
      if (delBtn) {
        delBtn.disabled = selSet.size === 0;
        delBtn.innerHTML = `${ICONS.trash} 批量删除 (${selSet.size})`;
      }
      return true;
    }
    if (action === 'api-rec-batch-all' && state.modal?.type === 'apiManager') {
      const selSet = state.modal.recSelectedIds instanceof Set ? state.modal.recSelectedIds : (state.modal.recSelectedIds = new Set());
      (state.modal._lastShownRecIds || []).forEach((id) => selSet.add(id));
      uiCtx.renderModal();
      return true;
    }
    if (action === 'api-rec-batch-none' && state.modal?.type === 'apiManager') {
      state.modal.recSelectedIds = new Set();
      uiCtx.renderModal();
      return true;
    }
    if (action === 'api-rec-batch-del' && state.modal?.type === 'apiManager') {
      const ids = Array.from(state.modal.recSelectedIds instanceof Set ? state.modal.recSelectedIds : []);
      if (ids.length === 0) return true;
      confirmBySetting('deleteData', {
        title: `批量删除调用记录 (${ids.length} 条)`,
        message: `确定要删除选中的 ${ids.length} 条 AI 调用记录及对应的可恢复结果吗？此操作不可撤销。`,
        confirmText: '确认删除',
        confirmClass: 'danger',
        onConfirm: () => {
          deleteAiHistoryItemsBatch(ids).then((cnt) => {
            state.modal.recSelectedIds = new Set();
            state.modal.recBatchMode = false;
            if (state.modal?.type === 'apiManager') uiCtx.renderModal();
            notify('info', `已批量删除 ${cnt} 条调用记录`);
          });
        },
      });
      return true;
    }
    if (action === 'api-rec-view') {
      const id = actionEl.getAttribute('data-id');
      const rec = getAiHistoryListSync().find((x) => x.id === id);
      if (rec) {
        state.selectPopup = { type: 'apiRecDetail', record: rec };
        uiCtx.renderSelectPopup();
      }
      return true;
    }
    if (action === 'api-rec-copy-raw' && state.selectPopup?.type === 'apiRecDetail') {
      copyToClipboard(state.selectPopup.record?.rawReply || '')
        .then(() => notify('success', '原始内容已复制'))
        .catch(() => notify('error', '复制失败'));
      return true;
    }
    if (action === 'api-rec-del') {
      const id = actionEl.getAttribute('data-id');
      confirmBySetting('deleteData', {
        title: '删除调用记录确认',
        message: '确定删除这条 AI 调用记录及对应的可恢复结果吗？',
        confirmText: '确认删除',
        confirmClass: 'danger',
        onConfirm: () => {
          deleteAiHistoryItem(id).then(() => {
            if (state.modal?.type === 'apiManager') uiCtx.renderModal();
          });
        },
      });
      return true;
    }
    if (action === 'api-rec-clear-err') {
      confirmBySetting('clearAndTrash', {
        title: '清理失败记录确认',
        message: '确定删除所有失败 / 中止的调用记录吗？（成功的记录与可恢复结果会保留）',
        confirmText: '确认清理',
        onConfirm: () => {
          clearAiHistoryErrors().then((cnt) => {
            if (state.modal?.type === 'apiManager') uiCtx.renderModal();
            notify('info', `已清理 ${cnt} 条失败记录`);
          });
        },
      });
      return true;
    }
    if (action === 'api-rec-clear-all') {
      confirmBySetting('clearAndTrash', {
        title: '清空全部调用记录确认',
        message: '确定清空下方所有插件 AI 调用记录吗？（上方各渠道用量统计会保留，并按各渠道重置时间自动清零）',
        confirmText: '确认清空',
        confirmClass: 'danger',
        onConfirm: () => {
          clearAllAiHistory().then(() => {
            if (state.modal?.type === 'apiManager') uiCtx.renderModal();
            notify('info', '已清空全部调用记录（渠道用量已保留）');
          });
        },
      });
      return true;
    }
    if (action === 'api-rec-restore') {
      const id = actionEl.getAttribute('data-id');
      const rec = getAiHistoryListSync().find((x) => x.id === id);
      const rp = rec?.recoveryPayload;
      if (!rec || !rp || !Array.isArray(rp.results) || rp.results.length === 0) {
        notify('warning', '该记录没有可恢复的检视结果');
        return true;
      }
      const clonedResults = JSON.parse(JSON.stringify(rp.results));
      withBtnLoading(actionEl, async () => {
        if (rp.type === 'pmAiEdit') {
          const targetName = rp.presetName || state.presetName || 'in_use';
          const detailData = getPresetDetail(targetName);
          state.selectPopup = null;
          state.modal = {
            type: 'presetDetail', presetName: targetName, data: detailData,
            savedSnapshot: JSON.stringify(detailData), tab: 'prompts', query: '', dirty: false,
          };
          state.previewCtx = {
            type: 'pmAiEdit', draftKey: `preset::${targetName}`, step: 'review',
            selectedKeys: new Set(), refSelectedKeys: new Set(), refSelectedData: new Map(),
            results: clonedResults, summary: rp.summary || '', rawReply: rp.rawReply || '', loading: false,
          };
        } else if (rp.type === 'wbAiEdit') {
          const bookName = rp.bookName;
          const entries = (await callTH('getWorldbook', bookName) || []).map(cloneWorldbookEntry);
          state.selectPopup = null;
          state.modal = {
            type: 'worldbookDetail', bookName, entries,
            savedSnapshot: JSON.stringify(serializeRegExpDeep(entries)), query: '', dirty: false,
          };
          state.previewCtx = {
            type: 'wbAiEdit', draftKey: `worldbook::${bookName}`, step: 'review',
            selectedKeys: new Set(), refSelectedKeys: new Set(), refSelectedData: new Map(),
            results: clonedResults, summary: rp.summary || '', rawReply: rp.rawReply || '', loading: false,
          };
        } else if (rp.type === 'regexAiEdit') {
          const scopeType = rp.scopeType || 'global';
          const presetName = rp.presetName || state.presetName || 'in_use';
          const target = scopeType === 'global'
            ? { type: 'global' }
            : (scopeType === 'character' ? { type: 'character', name: 'current' } : { type: 'preset', name: presetName });
          const regexes = hasTH('getTavernRegexes') ? JSON.parse(JSON.stringify(callTH('getTavernRegexes', target) || [])) : [];
          state.selectPopup = null;
          state.modal = { type: 'regexManager', scopeType, presetName, query: '', regexes, _loadedKey: '' };
          state.previewCtx = {
            type: 'regexAiEdit', draftKey: `regex::${scopeType}`, scopeLabel: rp.scopeLabel || '', step: 'review',
            selectedKeys: new Set(), refSelectedKeys: new Set(), refSelectedData: new Map(),
            results: clonedResults, summary: rp.summary || '', rawReply: rp.rawReply || '', loading: false,
          };
        }
        uiCtx.renderSelectPopup();
        uiCtx.renderModal();
        uiCtx.renderPreviewModal();
        notify('success', `已恢复 ${clonedResults.length} 条结果到检视弹窗`);
      }, '恢复中...').catch((err) => { logError('恢复 AI 结果失败', err); notify('error', err?.message || String(err)); });
      return true;
    }

    if (action === 'api-open-unlock') {
      state.selectPopup = { type: 'apiUnlock', errorMsg: '' };
      uiCtx.renderSelectPopup();
      return true;
    }

    if (action === 'api-unlock-submit' && state.selectPopup?.type === 'apiUnlock') {
      const pwd = selectLayerEl?.querySelector('#td-api-unlock-pwd')?.value || '';
      withBtnLoading(actionEl, async () => {
        await unlockApiSecretsWithPassword(pwd);
        state.selectPopup = null;
        uiCtx.renderSelectPopup();
        if (state.modal?.type === 'apiManager') uiCtx.renderModal();
        if (state.previewCtx) uiCtx.renderPreviewModal();
        notify('success', 'API 密钥库已解锁');
      }, '解锁中...').catch((err) => {
        if (state.selectPopup?.type === 'apiUnlock') {
          state.selectPopup.errorMsg = err?.message || '解锁失败';
          uiCtx.renderSelectPopup();
        }
      });
      return true;
    }

    if (action === 'api-lock-now') {
      lockApiSecretsNow();
      if (state.modal?.type === 'apiManager') uiCtx.renderModal();
      if (state.previewCtx) uiCtx.renderPreviewModal();
      notify('info', 'API 密钥库已锁定');
      return true;
    }

    if (action === 'api-open-security') {
      state.selectPopup = { type: 'apiSecurity' };
      uiCtx.renderSelectPopup();
      return true;
    }

    if (state.selectPopup?.type === 'apiSecurity') {
      if (action === 'api-sec-enable') {
        const p1 = selectLayerEl?.querySelector('#td-api-sec-new-pwd')?.value || '';
        const p2 = selectLayerEl?.querySelector('#td-api-sec-confirm-pwd')?.value || '';
        const keep = !!selectLayerEl?.querySelector('#td-api-sec-keep-reload')?.checked;
        if (p1 !== p2) { notify('warning', '两次输入的主密码不一致'); return true; }
        withBtnLoading(actionEl, async () => {
          await enableApiMasterPassword(p1, keep);
          state.selectPopup = null;
          uiCtx.renderSelectPopup();
          if (state.modal?.type === 'apiManager') uiCtx.renderModal();
          notify('success', '已启用主密码加密保护');
        }, '加密中...').catch((err) => { logError('启用主密码失败', err); notify('error', err.message || String(err)); });
        return true;
      }
      if (action === 'api-sec-change') {
        const oldP = selectLayerEl?.querySelector('#td-api-sec-old-pwd')?.value || '';
        const newP = selectLayerEl?.querySelector('#td-api-sec-new-pwd')?.value || '';
        const keep = !!selectLayerEl?.querySelector('#td-api-sec-keep-reload')?.checked;
        withBtnLoading(actionEl, async () => {
          await changeApiMasterPassword(oldP, newP, keep);
          state.selectPopup = null;
          uiCtx.renderSelectPopup();
          if (state.modal?.type === 'apiManager') uiCtx.renderModal();
          notify('success', '主密码已更新');
        }, '更新中...').catch((err) => { logError('修改主密码失败', err); notify('error', err.message || String(err)); });
        return true;
      }
      if (action === 'api-sec-disable') {
        const oldP = selectLayerEl?.querySelector('#td-api-sec-old-pwd')?.value || '';
        withBtnLoading(actionEl, async () => {
          await disableApiMasterPassword(oldP);
          state.selectPopup = null;
          uiCtx.renderSelectPopup();
          if (state.modal?.type === 'apiManager') uiCtx.renderModal();
          notify('info', '已关闭主密码加密（密钥仍独立于主配置保存）');
        }, '解密中...').catch((err) => { logError('关闭加密失败', err); notify('error', err.message || String(err)); });
        return true;
      }
      if (action === 'api-sec-reset-all') {
        confirmBySetting('deleteData', {
          title: '重置全部 API 密钥确认',
          message: '确定要清空后端与当前会话中保存的所有 API Key 并解除主密码锁定吗？此操作不可撤销（API 名称与 URL 会保留）。',
          confirmText: '确认重置',
          confirmClass: 'danger',
          onConfirm: () => {
            withBtnLoading(actionEl, async () => {
              await resetAllApiSecrets();
              state.selectPopup = null;
              uiCtx.renderSelectPopup();
              if (state.modal?.type === 'apiManager') uiCtx.renderModal();
              if (state.previewCtx) uiCtx.renderPreviewModal();
              notify('info', '已重置全部 API 密钥与主密码');
            }, '重置中...').catch((err) => { logError('重置密钥失败', err); notify('error', err.message || String(err)); });
          },
        });
        return true;
      }
    }

    if (state.modal?.type === 'apiManager') {
      if (action === 'api-add') {
        state.selectPopup = {
          type: 'apiEditForm',
          id: '',
          name: '',
          baseUrl: '',
          model: '',
          apiKey: '',
          origMask: '',
          keyTouched: false,
          showKey: false,
          keyStorage: isApiSecretsLocked() ? 'session' : 'backend',
          dailyCallLimit: 0,
          dailyTokenLimit: 0,
          resetHour: 0,
          warnPercent: 0,
          fetchedModels: [],
        };
        uiCtx.renderSelectPopup();
        return true;
      }
      if (action === 'api-edit') {
        const id = actionEl.getAttribute('data-id') || '';
        const api = getCustomApiById(id);
        if (!api) return true;
        const qCfg = getChannelQuotaConfig(`${CUSTOM_API_PREFIX}${api.id}`);
        state.selectPopup = {
          type: 'apiEditForm',
          id: api.id,
          name: api.name,
          baseUrl: api.baseUrl,
          model: api.model,
          apiKey: '',
          origMask: api.keyMask,
          keyTouched: false,
          showKey: false,
          keyStorage: api.keyStorage,
          dailyCallLimit: qCfg.dailyCallLimit,
          dailyTokenLimit: qCfg.dailyTokenLimit,
          resetHour: qCfg.resetHour || 0,
          warnPercent: qCfg.warnPercent || 0,
          fetchedModels: [],
        };
        uiCtx.renderSelectPopup();
        return true;
      }
      if (action === 'api-set-default') {
        const id = actionEl.getAttribute('data-id') || '';
        const targetVal = `${CUSTOM_API_PREFIX}${id}`;
        const cfg = state.store.settings.aiEditConfig || (state.store.settings.aiEditConfig = { proxyPreset: '', jailbreakPreset: '', model: '' });
        const nextVal = cfg.proxyPreset === targetVal ? '' : targetVal;
        cfg.proxyPreset = nextVal;
        cfg.model = '';
        state.aiFetchedModels = [];
        saveStore(state.store);
        uiCtx.renderModal();
        notify('success', nextVal ? '已设为默认 AI 编辑 API' : '已切回「跟随酒馆当前连接」');
        return true;
      }
      if (action === 'api-delete') {
        const id = actionEl.getAttribute('data-id') || '';
        const name = actionEl.getAttribute('data-name') || id;
        confirmBySetting('deleteData', {
          title: '删除 API 配置确认',
          message: `确定要删除插件 API 配置「${name}」及其保存的密钥吗？`,
          confirmText: '确认删除',
          confirmClass: 'danger',
          onConfirm: () => {
            deleteCustomApiItem(id)
              .then(() => {
                uiCtx.renderModal();
                notify('info', `已删除 API 配置「${name}」`);
              })
              .catch((err) => { logError('删除 API 配置失败', err); notify('error', err.message || String(err)); });
          },
        });
        return true;
      }
    }

    if (state.selectPopup?.type === 'apiEditForm') {
      const sp = state.selectPopup;
      if (action === 'api-form-toggle-show-key') {
        syncFormFromDom(sp, selectLayerEl);
        sp.showKey = !sp.showKey;
        uiCtx.renderSelectPopup();
        return true;
      }
      if (action === 'api-form-fetch-models') {
        syncFormFromDom(sp, selectLayerEl);
        if (sp.id && !sp.keyTouched && sp.keyStorage !== 'session' && isApiSecretsLocked()) {
          notify('warning', '后端密钥库已锁定，请先解锁后再拉取模型（或重新填写 API Key）');
          return true;
        }
        const keyToUse = sp.keyTouched ? sp.apiKey : (sp.id ? getApiKeyValue(sp.id) : sp.apiKey);
        withBtnLoading(actionEl, async () => {
          const models = await fetchModelsByEndpoint(sp.baseUrl, keyToUse);
          sp.fetchedModels = models;
          if (!sp.model && models.length > 0) sp.model = models[0];
          uiCtx.renderSelectPopup();
          notify('success', `已拉取 ${models.length} 个可用模型`);
        }, '拉取中...').catch((err) => { logError('拉取 API 模型列表失败', err); notify('error', err.message || String(err)); });
        return true;
      }
      if (action === 'api-form-save') {
        syncFormFromDom(sp, selectLayerEl);
        const keepOldKey = !!sp.id && !sp.keyTouched;
        withBtnLoading(actionEl, async () => {
          const saved = await saveCustomApiItem({
            id: sp.id,
            name: sp.name,
            baseUrl: sp.baseUrl,
            model: sp.model,
            apiKey: sp.apiKey,
            keyStorage: sp.keyStorage,
            keepOldKey,
          });
          saveChannelQuotaConfig(`${CUSTOM_API_PREFIX}${saved.id}`, {
            dailyCallLimit: sp.dailyCallLimit,
            dailyTokenLimit: sp.dailyTokenLimit,
            resetHour: sp.resetHour,
            warnPercent: sp.warnPercent,
          });
          state.selectPopup = null;
          uiCtx.renderSelectPopup();
          if (state.modal?.type === 'apiManager') uiCtx.renderModal();
          notify('success', `已保存 API 配置「${saved.name}」`);
        }, '保存中...').catch((err) => { logError('保存 API 配置失败', err); notify('error', err.message || String(err)); });
        return true;
      }
    }

    return false;
  },

  handleInput(e) {
    const target = e.target;
    if (!target) return false;
    if (target.id === 'td-api-rec-search' && state.modal?.type === 'apiManager') {
      state.modal.recQuery = target.value;
      uiCtx.renderModal();
      return true;
    }
    if (state.selectPopup?.type !== 'apiEditForm') return false;
    const sp = state.selectPopup;
    if (target.id === 'td-api-key') {
      sp.apiKey = target.value;
      sp.keyTouched = true;
      return true;
    }
    if (target.id === 'td-api-name') { sp.name = target.value; return true; }
    if (target.id === 'td-api-url') { sp.baseUrl = target.value; return true; }
    if (target.id === 'td-api-model') { sp.model = target.value; return true; }
    return false;
  },

  handleChange(e) {
    const target = e.target;
    if (!target) return false;
    if (target.id === 'td-api-model-pick' && state.selectPopup?.type === 'apiEditForm') {
      const picked = String(target.value || '').trim();
      if (picked) {
        const sp = state.selectPopup;
        syncFormFromDom(sp, uiCtx.getSelectLayer());
        sp.model = picked;
        const inp = uiCtx.getSelectLayer()?.querySelector('#td-api-model');
        if (inp) inp.value = picked;
      }
      return true;
    }
    if (target.id === 'td-api-storage' && state.selectPopup?.type === 'apiEditForm') {
      syncFormFromDom(state.selectPopup, uiCtx.getSelectLayer());
      uiCtx.renderSelectPopup();
      return true;
    }
    if (target.id === 'td-api-sec-keep-reload' && state.selectPopup?.type === 'apiSecurity' && isApiSecretsEncrypted()) {
      setKeepUnlockedOnReload(!!target.checked)
        .then(() => notify('info', target.checked ? '已开启刷新后保持解锁' : '已改为纯内存解锁模式（刷新后需重输密码）'))
        .catch(() => {});
      return true;
    }
    return false;
  },
};
