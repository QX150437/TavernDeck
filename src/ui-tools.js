import {
  APP_NAME, escapeHtml, notify, copyToClipboard, downloadTextFile,
  downloadJsonFile, logWarn, logError,
} from './utils.js';
import {
  state, saveStore, clearMergeDraft, clearAllMergeDrafts, ensureSchemesPool,
  exportStoreData, importStoreData, deleteSnapshotPayload,
  getStorageDiagnostics, cleanOrphanSnapshotPayloads, repairMissingSnapshotPayloads,
  clearMvuStarredChat, clearAllMvuStarred, cleanAutoBackupSnapshots,
  clearAiEditDraftItem, clearAllAiEditDrafts,
  deleteAiInstructionTemplate, clearAiInstructionTemplates,
  deleteQuickTemplate, clearQuickTemplates,
  clearIgnoredPresetVarsItem, clearAllIgnoredPresetVars,
  clearAllFavorites, clearAllNotes,
  isBackendStorageAvailable,
  migrateLocalSnapshotsToBackend,
  getLocalStorageEntriesDiagnostics, getLocalStorageItemPreview, deleteLocalStorageKey, cleanSafeLocalStorageKeys,
  loadLsTrashFromBackendIfNeeded, getLsTrashBatches, getLsTrashTotalCount,
  restoreLsTrashItem, restoreLsTrashBatch, deleteLsTrashBatch, clearLsTrash,
  flushBackendLogQueue, getBackendLogDayDetail, deleteBackendLogDay, clearAllBackendLogDays,
  flushBackendHostLogQueue, getBackendHostLogDayDetail, deleteBackendHostLogDay, clearAllBackendHostLogDays,
} from './store.js';
import { formatTime } from './utils.js';
import { syncNativePresetCollapse, syncNativeToastHook } from './native-ui.js';
import {
  getDevLogs, clearDevLogs, formatLogsReport, formatSingleLogReport, formatDayLogsReport,
  getHostLogs, clearHostLogs, formatHostLogsReport, formatSingleHostLogReport, setHostLogCaptureEnabled,
} from './dev-tools.js';
import { resetAllApiSecrets } from './api-manager.js';
import { ICONS, uiCtx, formatByteSize, openConfirm, confirmBySetting, withBtnLoading } from './ui-common.js';

const LOG_REMIND_INTERVAL_MS = 7 * 24 * 60 * 60 * 1000;

function parseLogDateTs(dateStr, fallbackTs = 0) {
  const m = String(dateStr || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (m) {
    const t = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).getTime();
    if (!Number.isNaN(t)) return t;
  }
  return Number(fallbackTs) || 0;
}

function getBackendLogCleanupReminderHtml(context = 'storage') {
  const ext = state.store?.extensions || {};
  const tdMap = ext.backendLogDays && typeof ext.backendLogDays === 'object' ? ext.backendLogDays : {};
  const hostMap = ext.backendHostLogDays && typeof ext.backendHostLogDays === 'object' ? ext.backendHostLogDays : {};
  const allEntries = [...Object.values(tdMap), ...Object.values(hostMap)].filter((x) => x && x.date);
  if (allEntries.length === 0) return '';

  let oldestTs = Infinity;
  let totalBytes = 0;
  allEntries.forEach((it) => {
    const ts = parseLogDateTs(it.date, it.updatedAt);
    if (ts > 0 && ts < oldestTs) oldestTs = ts;
    totalBytes += Number(it.bytes) || 0;
  });
  if (!Number.isFinite(oldestTs)) return '';

  const ackAt = Number(ext.backendLogRemindAckAt) || 0;
  const refTs = ackAt > 0 ? Math.max(oldestTs, ackAt) : oldestTs;
  const elapsed = Date.now() - refTs;
  if (elapsed < LOG_REMIND_INTERVAL_MS) return '';

  const daysOld = Math.max(7, Math.floor((Date.now() - oldestTs) / (24 * 60 * 60 * 1000)));
  const actionBtn = context === 'logs'
    ? `<button type='button' class='td-btn xs primary' data-action='storage-log-remind-goto'>前往清理</button>`
    : `<button type='button' class='td-btn xs primary' data-action='storage-log-remind-open'>展开后端日志</button>`;

  return `
    <div class='td-attr-warn-banner' data-role='backend-log-remind' style='display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;'>
      <span style='flex:1;min-width:160px;'>后端警告/错误日志已累计 ${allEntries.length} 天（${formatByteSize(totalBytes)}），最早距今约 ${daysOld} 天未清理。</span>
      <span style='display:flex;gap:5px;flex-shrink:0;'>
        ${actionBtn}
        <button type='button' class='td-btn xs' data-action='storage-log-remind-ignore'>忽略 (7天后再提醒)</button>
      </span>
    </div>`;
}

let lsSearchTimer = null;

function scheduleLsPreviewRender() {
  if (lsSearchTimer) clearTimeout(lsSearchTimer);
  lsSearchTimer = setTimeout(() => {
    lsSearchTimer = null;
    uiCtx.renderPreviewModal();
  }, 120);
}

function getIgnoredLsKeysSet() {
  const arr = state.store?.extensions?.ignoredLocalStorageKeys;
  return new Set(Array.isArray(arr) ? arr : []);
}

function saveIgnoredLsKeysSet(set) {
  state.store.extensions = state.store.extensions || {};
  if (!set || set.size === 0) {
    delete state.store.extensions.ignoredLocalStorageKeys;
  } else {
    state.store.extensions.ignoredLocalStorageKeys = Array.from(set);
  }
  saveStore(state.store);
}

export const toolsUiModule = {
  renderSelectPopup(sp, selectLayerEl) {
    if (sp.type === 'backendLogsBatchClean') {
      const isHost = sp.logKind === 'host';
      const ext = state.store?.extensions || {};
      const mapObj = (isHost ? ext.backendHostLogDays : ext.backendLogDays) || {};
      const days = Object.values(mapObj)
        .filter((it) => it && it.date)
        .sort((a, b) => String(b.date).localeCompare(String(a.date)));
      if (!(sp.selectedDates instanceof Set)) sp.selectedDates = new Set();
      const selSize = sp.selectedDates.size;

      const rowsHtml = days.length === 0
        ? "<div class='td-group-empty'>暂无可清理的日志存档</div>"
        : days.map((it) => {
            const chk = sp.selectedDates.has(it.date);
            return `
              <div class='td-storage-row ${chk ? 'checked' : ''}' style='padding:7px 10px;'>
                <div class='td-picker-left' style='gap:8px;'>
                  <input type='checkbox' class='td-checkbox' data-action='storage-lb-check' data-date='${escapeHtml(it.date)}' ${chk ? 'checked' : ''} />
                  <div style='min-width:0;flex:1;'>
                    <div style='display:flex;align-items:center;gap:5px;flex-wrap:wrap;'>
                      <span class='td-storage-title'>${escapeHtml(it.date)}</span>
                      ${it.errCount > 0 ? `<span class='td-mode-tag del'>错误 ${Number(it.errCount) || 0}</span>` : ''}
                      ${it.warnCount > 0 ? `<span class='td-mode-tag single'>警告 ${Number(it.warnCount) || 0}</span>` : ''}
                      <span class='td-src-badge'>共 ${Number(it.count) || 0} 条${it.bytes > 0 ? ` · ${formatByteSize(it.bytes)}` : ''}</span>
                    </div>
                  </div>
                </div>
              </div>`;
          }).join('');

      selectLayerEl.innerHTML = `
        <div class='td-modal td-modal-sm'>
          <div class='td-modal-head'>
            <div class='td-modal-title'>批量清理${isHost ? '酒馆/扩展' : '总控台'}日志 (${days.length} 天)</div>
            <button type='button' class='td-icon-btn' data-action='close-select-popup'>${ICONS.close}</button>
          </div>
          <div class='td-modal-body' style='gap:8px;'>
            <div style='display:flex;align-items:center;gap:5px;flex-wrap:wrap;'>
              <span class='td-mode-tag multi' data-role='lb-sel-count'>已选 ${selSize}</span>
              <button type='button' class='td-chip sm' data-action='storage-lb-all'>全选 (${days.length})</button>
              <button type='button' class='td-chip sm' data-action='storage-lb-none'>清空选择</button>
            </div>
            <div class='td-picker-list td-scroll' style='max-height:300px;min-height:120px;'>${rowsHtml}</div>
          </div>
          <div class='td-modal-foot' style='justify-content:space-between;'>
            <button type='button' class='td-btn danger' data-action='storage-lb-del-all' ${days.length === 0 ? 'disabled' : ''}>清空全部</button>
            <div style='display:flex;gap:6px;'>
              <button type='button' class='td-btn' data-action='close-select-popup'>取消</button>
              <button type='button' class='td-btn primary' data-action='storage-lb-del-selected' data-role='lb-del-sel-btn' ${selSize === 0 ? 'disabled' : ''}>删除所选 (${selSize})</button>
            </div>
          </div>
        </div>`;
      uiCtx.syncOverlayBounds();
      return true;
    }
    if (sp.type !== 'lsValuePreview') return false;
    const info = getLocalStorageItemPreview(sp.key);
    selectLayerEl.innerHTML = `
      <div class='td-modal td-modal-tall'>
        <div class='td-modal-head'>
          <div class='td-modal-title'>本地存储键值预览 · ${escapeHtml(sp.friendlyName || sp.key)}</div>
          <button type='button' class='td-icon-btn' data-action='close-select-popup'>${ICONS.close}</button>
        </div>
        <div class='td-modal-body'>
          <div class='td-preview-meta'>
            <span class='td-meta-tag'>键名: ${escapeHtml(sp.key)}</span>
            <span class='td-meta-tag'>占用: ${formatByteSize(info.bytes)}</span>
            ${info.truncated ? `<span class='td-meta-tag'>仅显示前 8000 / ${info.totalChars} 字符</span>` : ''}
          </div>
          <div class='td-field' style='flex:1;display:flex;flex-direction:column;min-height:200px;'>
            <label class='td-label'>存储内容（只读）</label>
            <textarea class='td-textarea td-scroll' readonly style='flex:1;min-height:220px;font-size:12px;'>${escapeHtml(info.exists ? info.text : '（该键值已不存在）')}</textarea>
          </div>
        </div>
        <div class='td-modal-foot'>
          <button type='button' class='td-btn primary' data-action='close-select-popup'>关闭</button>
        </div>
      </div>`;
    uiCtx.syncOverlayBounds();
    return true;
  },

  renderModal(m, modalLayerEl) {
    if (m.type === 'storageManager') {
      const devLogCount = getDevLogs('ALL').length;
      const d = getStorageDiagnostics(devLogCount);
      const ls = d.localStorage;
      const bk = d.backend;
      const gv = d.globalVar;
      const mem = d.memory;
      const qc = d.quickCounts;
      const originPct = Math.min(100, Math.round((ls.originTotalBytes / ls.quotaEstimateBytes) * 100));
      const tdLsPct = Math.min(100, Math.round((ls.tdTotalBytes / ls.quotaEstimateBytes) * 100));

      const backendRowsHtml = bk.items.length === 0
        ? "<div class='td-group-empty'>暂无酒馆后端快照文件</div>"
        : bk.items.map((it) => `
            <div class='td-storage-row'>
              <div style='min-width:0;flex:1;'>
                <div style='display:flex;align-items:center;gap:5px;flex-wrap:wrap;'>
                  <span style='font-weight:700;font-size:12.5px;word-break:break-word;'>${escapeHtml(it.name)}</span>
                  <span class='td-src-badge'>${it.kind === 'worldbook' ? '世界书' : '预设'}</span>
                  ${it.auto ? "<span class='td-mode-tag single'>自动</span>" : ''}
                  ${it.pinned ? "<span class='td-mode-tag ok'>置顶</span>" : ''}
                </div>
                <div style='font-size:11px;color:var(--td-text-muted);margin-top:2px;word-break:break-all;'>${escapeHtml(it.fileName)}${it.bytes > 0 ? ` · ${formatByteSize(it.bytes)}` : ''}</div>
              </div>
              <div style='display:flex;gap:4px;flex-shrink:0;'>
                <button type='button' class='td-btn sm danger' data-action='storage-del-snap' data-snap-id='${escapeHtml(it.id)}' data-orphan='0' title='删除后端文件与快照记录'>删除</button>
              </div>
            </div>`).join('');

      const backendLogRowsHtml = bk.logItems.length === 0
        ? "<div class='td-group-empty'>暂无警告/错误日志存档</div>"
        : bk.logItems.map((it) => `
            <div class='td-storage-row'>
              <div class='td-storage-info'>
                <div class='td-storage-head-row'>
                  <span class='td-storage-title'>${escapeHtml(it.date)}</span>
                  ${it.errCount > 0 ? `<span class='td-mode-tag del'>错误 ${it.errCount}</span>` : ''}
                  ${it.warnCount > 0 ? `<span class='td-mode-tag single'>警告 ${it.warnCount}</span>` : ''}
                  <span class='td-src-badge'>共 ${it.count} 条${it.bytes > 0 ? ` · ${formatByteSize(it.bytes)}` : ''}</span>
                </div>
                <div class='td-storage-sub'>${escapeHtml(it.fileName)}</div>
              </div>
              <div class='td-storage-actions'>
                <button type='button' class='td-btn sm primary' data-action='storage-view-log-day' data-kind='td' data-date='${escapeHtml(it.date)}'>查看</button>
                <button type='button' class='td-btn sm danger' data-action='storage-del-log-day' data-kind='td' data-date='${escapeHtml(it.date)}'>删除</button>
              </div>
            </div>`).join('');

      const hostLogItems = Array.isArray(bk.hostLogItems) ? bk.hostLogItems : [];
      const backendHostLogRowsHtml = hostLogItems.length === 0
        ? "<div class='td-group-empty'>暂无酒馆/扩展警告/错误日志存档</div>"
        : hostLogItems.map((it) => `
            <div class='td-storage-row'>
              <div class='td-storage-info'>
                <div class='td-storage-head-row'>
                  <span class='td-storage-title'>${escapeHtml(it.date)}</span>
                  ${it.errCount > 0 ? `<span class='td-mode-tag del'>错误 ${it.errCount}</span>` : ''}
                  ${it.warnCount > 0 ? `<span class='td-mode-tag single'>警告 ${it.warnCount}</span>` : ''}
                  <span class='td-src-badge'>共 ${it.count} 条${it.bytes > 0 ? ` · ${formatByteSize(it.bytes)}` : ''}</span>
                </div>
                <div class='td-storage-sub'>${escapeHtml(it.fileName)}</div>
              </div>
              <div class='td-storage-actions'>
                <button type='button' class='td-btn sm primary' data-action='storage-view-log-day' data-kind='host' data-date='${escapeHtml(it.date)}'>查看</button>
                <button type='button' class='td-btn sm danger' data-action='storage-del-log-day' data-kind='host' data-date='${escapeHtml(it.date)}'>删除</button>
              </div>
            </div>`).join('');
      const logRemindHtml = getBackendLogCleanupReminderHtml('storage');

      const mvuRowsHtml = gv.mvuItems.length === 0
        ? "<div style='font-size:11.5px;color:var(--td-text-dim);padding:4px 2px;'>暂无 MVU 加精记录</div>"
        : gv.mvuItems.map((it) => `
            <div class='td-storage-row'>
              <span style='flex:1;min-width:0;font-size:11.5px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;' title='${escapeHtml(it.chatKey)}'>${escapeHtml(it.chatKey)} (${it.count} 项 · ${formatByteSize(it.bytes)})</span>
              <button type='button' class='td-btn sm danger' data-action='storage-clear-mvu-chat' data-chat-key='${escapeHtml(it.chatKey)}'>清除</button>
            </div>`).join('');

      const aiDraftRowsHtml = gv.aiDraftItems.length === 0
        ? "<div style='font-size:11.5px;color:var(--td-text-dim);padding:4px 2px;'>暂无 AI 编辑指令草稿</div>"
        : gv.aiDraftItems.map((it) => `
            <div class='td-storage-row'>
              <div class='td-storage-info'>
                <div class='td-storage-title'>${escapeHtml(it.label)}</div>
                <div class='td-storage-sub'>指令 ${it.instructionLen} 字 · 待编辑 ${it.selectedCount} 项 · 参考 ${it.refCount} 项 · ${formatByteSize(it.bytes)}</div>
              </div>
              <button type='button' class='td-btn sm danger' data-action='storage-clear-ai-draft' data-draft-key='${escapeHtml(it.draftKey)}'>清除</button>
            </div>`).join('');

      const aiTplRowsHtml = gv.aiTplsItems.length === 0
        ? "<div style='font-size:11.5px;color:var(--td-text-dim);padding:4px 2px;'>暂无 AI 指令模板</div>"
        : gv.aiTplsItems.map((it) => `
            <div class='td-storage-row'>
              <div class='td-storage-info'>
                <div class='td-storage-title'>${escapeHtml(it.name)}</div>
                <div class='td-storage-sub'>${escapeHtml(it.contentPreview || '（空内容）')} · ${formatByteSize(it.bytes)}</div>
              </div>
              <button type='button' class='td-btn sm danger' data-action='storage-del-ai-tpl' data-tpl-id='${escapeHtml(it.id)}'>删除</button>
            </div>`).join('');

      const quickTplRowsHtml = gv.quickTplsItems.length === 0
        ? "<div style='font-size:11.5px;color:var(--td-text-dim);padding:4px 2px;'>暂无快捷插入自定义模板</div>"
        : gv.quickTplsItems.map((it) => `
            <div class='td-storage-row'>
              <div class='td-storage-info'>
                <div class='td-storage-title'>${escapeHtml(it.name)}</div>
                <div class='td-storage-sub'>${escapeHtml(it.contentPreview || '（空内容）')} · ${formatByteSize(it.bytes)}</div>
              </div>
              <button type='button' class='td-btn sm danger' data-action='storage-del-quick-tpl' data-tpl-id='${escapeHtml(it.id)}'>删除</button>
            </div>`).join('');

      const ignoredVarRowsHtml = gv.ignoredVarItems.length === 0
        ? "<div style='font-size:11.5px;color:var(--td-text-dim);padding:4px 2px;'>暂无变量检测忽略记录</div>"
        : gv.ignoredVarItems.map((it) => `
            <div class='td-storage-row'>
              <span style='flex:1;min-width:0;font-size:11.5px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;' title='${escapeHtml(it.presetKey)}'>${escapeHtml(it.presetKey)} (${it.varCount} 变量 / ${it.entryCount} 条目 · ${formatByteSize(it.bytes)})</span>
              <button type='button' class='td-btn sm danger' data-action='storage-clear-ignored-var' data-preset-key='${escapeHtml(it.presetKey)}'>清除</button>
            </div>`).join('');

      const extraBookRowsHtml = mem.extraLoadedBooks.length === 0
        ? "<div style='font-size:11.5px;color:var(--td-text-dim);padding:4px 2px;'>暂无已临时加载的未绑定世界书</div>"
        : mem.extraLoadedBooks.map((bookName) => `
            <div class='td-storage-row'>
              <span style='flex:1;min-width:0;font-size:11.5px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;' title='${escapeHtml(bookName)}'>${escapeHtml(bookName)}</span>
              <button type='button' class='td-btn sm danger' data-action='storage-del-extra-book' data-book-name='${escapeHtml(bookName)}'>移除</button>
            </div>`).join('');

      modalLayerEl.innerHTML = `
        <div class='td-modal td-modal-tall'>
          <div class='td-modal-head'>
            <div class='td-modal-title'>${ICONS.database} 存储空间管理</div>
            <div class='td-modal-head-actions'>
              <button class='td-icon-btn' data-action='storage-refresh' title='刷新统计'>${ICONS.refresh}</button>
              <button class='td-icon-btn' data-action='open-help' data-help-key='storageManager' title='功能说明'>${ICONS.help}</button>
              <button class='td-icon-btn' data-action='close-modal'>${ICONS.close}</button>
            </div>
          </div>
          <div class='td-modal-body'>
            ${logRemindHtml}
            <div class='td-storage-card'>
              <div class='td-storage-card-head'>
                <span>脚本持久化总占用：<strong>${formatByteSize(d.grandTotalBytes)}</strong></span>
                <button type='button' class='td-btn sm primary' data-action='storage-export-backup'>${ICONS.download} 清理前备份</button>
              </div>
              <div class='td-storage-desc'>
                浏览器本地存储总计：${formatByteSize(ls.originTotalBytes)} / ~5MB（本插件占 ${formatByteSize(ls.tdTotalBytes)}，${tdLsPct}%；酒馆与其他扩展占 ${formatByteSize(ls.otherBytes)}）
              </div>
              <div class='td-storage-bar' title='源站 localStorage 占用比例 ${originPct}%'>
                <div class='td-storage-bar-fill is-td' style='width:${tdLsPct}%;'></div>
                <div class='td-storage-bar-fill is-other' style='width:${Math.max(0, originPct - tdLsPct)}%;'></div>
              </div>
              <div style='display:flex;gap:6px;flex-wrap:wrap;margin-top:4px;'>
                ${qc.orphanCount > 0 ? `<button type='button' class='td-btn sm warn' data-action='storage-clean-orphans'>清理孤儿载荷 (${qc.orphanCount})</button>` : ''}
                ${qc.missingPayloadCount > 0 ? `<button type='button' class='td-btn sm warn' data-action='storage-repair-missing'>修复缺失载荷索引 (${qc.missingPayloadCount})</button>` : ''}
                ${qc.autoUnpinnedCount > 0 ? `<button type='button' class='td-btn sm warn' data-action='storage-clean-auto'>清理自动备份 (${qc.autoUnpinnedCount})</button>` : ''}
              </div>
            </div>

            <details class='td-storage-card td-storage-module' ${m.sec1Open ? 'open' : ''}>
              <summary class='td-storage-card-head td-storage-module-head' data-action='storage-toggle-sec' data-sec='sec1Open'>
                <span class='td-storage-module-title'>1. 酒馆全局变量 (${escapeHtml(gv.key)})</span>
                <span class='td-mode-tag multi'>${formatByteSize(gv.totalBytes)}</span>
              </summary>
              <div class='td-storage-module-body'>
              <div class='td-storage-desc'>保存于酒馆后端全局配置中，会随配置导出同步。</div>
              <div class='td-storage-sublist'>
                <div class='td-storage-row'>
                  <span style='flex:1;font-size:12.5px;'>方案与分组配置 (${gv.schemeCount} 个方案)</span>
                  <span class='td-src-badge'>${formatByteSize(gv.schemesBytes)}</span>
                </div>
                <div class='td-storage-row'>
                  <span style='flex:1;font-size:12.5px;'>外观与界面设置${gv.hasOrbImage ? `（含悬浮球图标 ${formatByteSize(gv.orbImageBytes)}）` : ''}</span>
                  <span class='td-src-badge'>${formatByteSize(gv.settingsBytes)}</span>
                  ${gv.hasOrbImage ? `<button type='button' class='td-btn sm danger' data-action='storage-clear-orb-img'>清除图标</button>` : ''}
                </div>
                <div class='td-storage-row'>
                  <span style='flex:1;font-size:12.5px;'>快照轻量索引元数据 (${gv.snapshotCount} 条)</span>
                  <span class='td-src-badge'>${formatByteSize(gv.snapshotsMetaBytes)}</span>
                </div>
                <div class='td-storage-row'>
                  <span style='flex:1;font-size:12.5px;'>后端日志按天索引 (${gv.backendLogMetaCount} 天)</span>
                  <span class='td-src-badge'>${formatByteSize(gv.backendLogMetaBytes)}</span>
                </div>
                <details class='td-attr-diff-box' ${m.aiTplsOpen ? 'open' : ''}>
                  <summary class='td-attr-diff-head' data-action='storage-toggle-sec' data-sec='aiTplsOpen'>
                    <span>AI 指令模板 (${gv.aiTplsCount} 条 · ${formatByteSize(gv.aiTplsBytes)})</span>
                    ${gv.aiTplsCount > 0 ? `<button type='button' class='td-btn sm danger' data-action='storage-clear-ai-tpls'>清空全部</button>` : ''}
                  </summary>
                  <div class='td-storage-sublist' style='padding:6px;max-height:200px;overflow-y:auto;border-top:1px solid var(--td-border);'>${aiTplRowsHtml}</div>
                </details>
                <details class='td-attr-diff-box' ${m.quickTplsOpen ? 'open' : ''}>
                  <summary class='td-attr-diff-head' data-action='storage-toggle-sec' data-sec='quickTplsOpen'>
                    <span>快捷插入自定义模板 (${gv.quickTplsCount} 条 · ${formatByteSize(gv.quickTplsBytes)})</span>
                    ${gv.quickTplsCount > 0 ? `<button type='button' class='td-btn sm danger' data-action='storage-clear-quick-tpls'>清空全部</button>` : ''}
                  </summary>
                  <div class='td-storage-sublist' style='padding:6px;max-height:200px;overflow-y:auto;border-top:1px solid var(--td-border);'>${quickTplRowsHtml}</div>
                </details>
                <details class='td-attr-diff-box' ${m.aiDraftsOpen ? 'open' : ''}>
                  <summary class='td-attr-diff-head' data-action='storage-toggle-sec' data-sec='aiDraftsOpen'>
                    <span>AI 编辑指令与勾选草稿 (${gv.aiDraftItems.length} 项 · ${formatByteSize(gv.aiDraftsBytes)})</span>
                    ${gv.aiDraftItems.length > 0 ? `<button type='button' class='td-btn sm danger' data-action='storage-clear-ai-drafts-all'>清空全部</button>` : ''}
                  </summary>
                  <div class='td-storage-sublist' style='padding:6px;max-height:200px;overflow-y:auto;border-top:1px solid var(--td-border);'>${aiDraftRowsHtml}</div>
                </details>
                <details class='td-attr-diff-box' ${m.ignoredVarsOpen ? 'open' : ''}>
                  <summary class='td-attr-diff-head' data-action='storage-toggle-sec' data-sec='ignoredVarsOpen'>
                    <span>变量检测忽略记录 (${gv.ignoredVarItems.length} 个预设 · ${formatByteSize(gv.ignoredVarsBytes)})</span>
                    ${gv.ignoredVarItems.length > 0 ? `<button type='button' class='td-btn sm danger' data-action='storage-clear-ignored-vars-all'>清空全部</button>` : ''}
                  </summary>
                  <div class='td-storage-sublist' style='padding:6px;max-height:180px;overflow-y:auto;border-top:1px solid var(--td-border);'>${ignoredVarRowsHtml}</div>
                </details>
                <details class='td-attr-diff-box' ${m.mvuOpen ? 'open' : ''}>
                  <summary class='td-attr-diff-head' data-action='storage-toggle-sec' data-sec='mvuOpen'>
                    <span>MVU 加精记录 (${gv.mvuItems.length} 个聊天 · ${formatByteSize(gv.mvuBytes)})</span>
                    ${gv.mvuItems.length > 0 ? `<button type='button' class='td-btn sm danger' data-action='storage-clear-mvu-all'>清空全部</button>` : ''}
                  </summary>
                  <div class='td-storage-sublist' style='padding:6px;border-top:1px solid var(--td-border);'>${mvuRowsHtml}</div>
                </details>
                ${gv.otherExtBytes > 0 ? `
                  <div class='td-storage-row'>
                    <span style='flex:1;font-size:12.5px;'>其他扩展字段 (${escapeHtml(gv.otherExtKeys.join(', '))})</span>
                    <span class='td-src-badge'>${formatByteSize(gv.otherExtBytes)}</span>
                  </div>` : ''}
              </div>
              </div>
            </details>

            <details class='td-storage-card td-storage-module' ${m.sec2Open ? 'open' : ''}>
              <summary class='td-storage-card-head td-storage-module-head' data-action='storage-toggle-sec' data-sec='sec2Open'>
                <span class='td-storage-module-title'>2. 酒馆后端文件 (users/files/)</span>
                <span class='td-mode-tag ok'>${formatByteSize(bk.totalBytes)}</span>
              </summary>
              <div class='td-storage-module-body'>
              <div class='td-storage-desc'>完整快照与按天分类的警告/错误日志保存于酒馆服务端文件夹，不占浏览器配额。</div>
              <div class='td-storage-sublist'>
                <details class='td-attr-diff-box' ${m.backendOpen ? 'open' : ''}>
                  <summary class='td-attr-diff-head' data-action='storage-toggle-sec' data-sec='backendOpen'>
                    <span>快照文件列表 (${bk.items.length} 个 · ${formatByteSize(bk.snapTotalBytes)})</span>
                  </summary>
                  <div class='td-storage-sublist' style='padding:6px;max-height:220px;overflow-y:auto;border-top:1px solid var(--td-border);'>${backendRowsHtml}</div>
                </details>
                <details class='td-attr-diff-box' ${m.logsOpen ? 'open' : ''}>
                  <summary class='td-attr-diff-head' data-action='storage-toggle-sec' data-sec='logsOpen'>
                    <span>总控台警告/错误日志存档 (${bk.logItems.length} 天 · ${formatByteSize(bk.logTotalBytes)})</span>
                    ${bk.logItems.length > 0 ? `<button type='button' class='td-btn sm warn' data-action='storage-open-logs-batch' data-kind='td'>批量清理</button>` : ''}
                  </summary>
                  <div class='td-storage-sublist' style='padding:6px;max-height:220px;overflow-y:auto;border-top:1px solid var(--td-border);'>${backendLogRowsHtml}</div>
                </details>
                <details class='td-attr-diff-box' ${m.hostLogsOpen ? 'open' : ''}>
                  <summary class='td-attr-diff-head' data-action='storage-toggle-sec' data-sec='hostLogsOpen'>
                    <span>酒馆/扩展警告/错误日志存档 (${hostLogItems.length} 天 · ${formatByteSize(bk.hostLogTotalBytes || 0)})</span>
                    ${hostLogItems.length > 0 ? `<button type='button' class='td-btn sm warn' data-action='storage-open-logs-batch' data-kind='host'>批量清理</button>` : ''}
                  </summary>
                  <div class='td-storage-sublist' style='padding:6px;max-height:220px;overflow-y:auto;border-top:1px solid var(--td-border);'>${backendHostLogRowsHtml}</div>
                </details>
                <div class='td-storage-row'>
                  <div class='td-storage-info'>
                    <div class='td-storage-title'>收藏夹 (${bk.favoritesMeta ? `${bk.favoritesMeta.count} 条 · ${bk.favoritesMeta.folderCount} 文件夹` : '暂无'})</div>
                    <div class='td-storage-sub'>${escapeHtml(bk.favoritesMeta?.fileName || 'taverndeck_favorites.json')}${bk.favoritesMeta?.bytes ? ` · ${formatByteSize(bk.favoritesMeta.bytes)}` : ''}</div>
                  </div>
                  ${bk.favoritesMeta ? `<button type='button' class='td-btn sm danger' data-action='storage-clear-favorites'>清空</button>` : ''}
                </div>
                <div class='td-storage-row'>
                  <div class='td-storage-info'>
                    <div class='td-storage-title'>聊天笔记 (${bk.notesMeta ? `${bk.notesMeta.count} 条 · ${bk.notesMeta.folderCount} 文件夹` : '暂无'})</div>
                    <div class='td-storage-sub'>${escapeHtml(bk.notesMeta?.fileName || 'taverndeck_notes.json')}${bk.notesMeta?.bytes ? ` · ${formatByteSize(bk.notesMeta.bytes)}` : ''}</div>
                  </div>
                  ${bk.notesMeta ? `<button type='button' class='td-btn sm danger' data-action='storage-clear-notes'>清空</button>` : ''}
                </div>
                <div class='td-storage-row'>
                  <div class='td-storage-info'>
                    <div class='td-storage-title'>插件 API 密钥 (${bk.apiSecretsMeta ? (bk.apiSecretsMeta.encrypted ? '已加密' : '未加密') : '暂无'})</div>
                    <div class='td-storage-sub'>${escapeHtml(bk.apiSecretsMeta?.fileName || 'taverndeck_api_secrets.json')}${bk.apiSecretsMeta?.bytes ? ` · ${formatByteSize(bk.apiSecretsMeta.bytes)}` : ''}</div>
                  </div>
                  ${bk.apiSecretsMeta ? `<button type='button' class='td-btn sm danger' data-action='storage-clear-api-secrets'>清空</button>` : ''}
                </div>
              </div>
              </div>
            </details>

            <details class='td-storage-card td-storage-module' ${m.sec3Open ? 'open' : ''}>
              <summary class='td-storage-card-head td-storage-module-head' data-action='storage-toggle-sec' data-sec='sec3Open'>
                <span class='td-storage-module-title'>3. 浏览器本地存储 (localStorage)</span>
                <div style='display:flex;align-items:center;gap:6px;'>
                  <span class='td-mode-tag single'>${formatByteSize(ls.tdTotalBytes)}</span>
                  <button type='button' class='td-btn sm primary' data-action='storage-open-ls-manager'>管理 / 清理</button>
                </div>
              </summary>
              <div class='td-storage-module-body'>
              <div class='td-storage-sublist'>
                <div class='td-storage-row'>
                  <div class='td-storage-info'>
                    <div class='td-storage-title'>本插件</div>
                    <div class='td-storage-sub'>TavernDeck 草稿与本地数据（共 ${ls.tdKeyCount || 0} 项）</div>
                  </div>
                  <div class='td-storage-actions'>
                    <span class='td-src-badge'>${formatByteSize(ls.tdTotalBytes)}</span>
                  </div>
                </div>

                <div class='td-storage-row'>
                  <div class='td-storage-info'>
                    <div class='td-storage-title' style='font-weight:600;color:var(--td-text-muted);'>同源其他数据</div>
                    <div class='td-storage-sub'>酒馆与其他扩展（共 ${ls.otherKeyCount} 项）</div>
                  </div>
                  <div class='td-storage-actions'>
                    <span class='td-src-badge'>${formatByteSize(ls.otherBytes)}</span>
                  </div>
                </div>
              </div>
              </div>
            </details>

            <details class='td-storage-card td-storage-module' ${m.sec4Open ? 'open' : ''}>
              <summary class='td-storage-card-head td-storage-module-head' data-action='storage-toggle-sec' data-sec='sec4Open'>
                <span class='td-storage-module-title'>4. 运行时内存缓存 (Memory)</span>
                <span class='td-mode-tag ok'>临时</span>
              </summary>
              <div class='td-storage-module-body'>
              <div class='td-storage-sublist'>
                <div class='td-storage-row'>
                  <span style='flex:1;font-size:12.5px;'>运行日志与操作轨迹 (${mem.devLogCount} / 200 条 · ${mem.opStepCount} 步 · ${formatByteSize(mem.devLogBytes)})</span>
                  <button type='button' class='td-btn sm' data-action='open-logs'>查看</button>
                  <button type='button' class='td-btn sm danger' data-action='storage-clear-logs'>清空</button>
                </div>
                ${mem.pendingBackendLogCount > 0 ? `
                  <div class='td-storage-row'>
                    <span style='flex:1;font-size:12.5px;'>待写入后端日志队列 (${mem.pendingBackendLogCount} 条)</span>
                    <button type='button' class='td-btn sm primary' data-action='storage-refresh'>立即写入</button>
                  </div>` : ''}
                <details class='td-attr-diff-box' ${m.extraBooksOpen ? 'open' : ''}>
                  <summary class='td-attr-diff-head' data-action='storage-toggle-sec' data-sec='extraBooksOpen'>
                    <span>已临时加载未绑定世界书索引 (${mem.extraLoadedBooksCount} 本)</span>
                    ${mem.extraLoadedBooksCount > 0 ? `<button type='button' class='td-btn sm danger' data-action='storage-clear-extra-books'>清空全部</button>` : ''}
                  </summary>
                  <div class='td-storage-sublist' style='padding:6px;max-height:180px;overflow-y:auto;border-top:1px solid var(--td-border);'>${extraBookRowsHtml}</div>
                </details>
              </div>
              </div>
            </details>
          </div>
          <div class='td-modal-foot'><button class='td-btn primary' data-action='close-modal'>关闭</button></div>
        </div>`;
      uiCtx.syncOverlayBounds();
      return true;
    }

    if (m.type === 'logs') {
      const tab = m.tab === 'host' ? 'host' : 'td';
      const isHost = tab === 'host';
      const levelFilter = m.filter || 'ALL';
      const allTdLogs = getDevLogs('ALL');
      const allHostLogs = getHostLogs('ALL');
      const allLogs = isHost ? allHostLogs : allTdLogs;
      const errCount = allLogs.filter((l) => l.level === 'ERR').length;
      const warnCount = allLogs.filter((l) => l.level === 'WARN').length;
      const infoCount = allLogs.filter((l) => l.level === 'INFO').length;
      const logs = isHost ? getHostLogs(levelFilter) : getDevLogs(levelFilter);
      const captureOn = state.store?.settings?.captureHostLogs !== false;

      modalLayerEl.innerHTML = `
        <div class='td-modal td-modal-tall'>
          <div class='td-modal-head'><div class='td-modal-title'>${ICONS.code} 运行日志 (${allTdLogs.length}/${allHostLogs.length})</div><div class='td-modal-head-actions'><button class='td-icon-btn' data-action='open-help' data-help-key='logs' title='功能说明'>${ICONS.help}</button><button class='td-icon-btn' data-action='close-modal'>${ICONS.close}</button></div></div>
          <div class='td-modal-body td-picker-body' style='gap:7px;'>
            ${getBackendLogCleanupReminderHtml('logs')}
            <div class='td-source-tabs' style='grid-template-columns:1fr 1fr;'>
              <button type='button' class='td-source-tab ${!isHost ? 'active' : ''}' data-action='logs-set-tab' data-tab='td'>总控台 (${allTdLogs.length})</button>
              <button type='button' class='td-source-tab ${isHost ? 'active' : ''}' data-action='logs-set-tab' data-tab='host'>酒馆 / 扩展 (${allHostLogs.length})</button>
            </div>
            ${isHost ? `
              <div class='td-setting-row' style='padding:6px 10px;'>
                <div style='min-width:0;'>
                  <div style='font-size:12px;font-weight:700;'>监控酒馆前端日志（最多 300 条）</div>
                  <div style='font-size:11px;color:var(--td-text-muted);'>捕获浏览器 console 警告/报错/信息及未捕获异常</div>
                </div>
                <button type='button' class='td-switch sm ${captureOn ? 'on' : ''}' data-action='logs-toggle-host-capture'></button>
              </div>` : ''}
            <div class='td-filter-bar'>
              <button class='td-chip ${levelFilter === 'ALL' ? 'active' : ''}' data-action='logs-set-filter' data-filter='ALL'>全部 (${allLogs.length})</button>
              <button class='td-chip ${levelFilter === 'ERR' ? 'active' : ''}' data-action='logs-set-filter' data-filter='ERR'>错误 (${errCount})</button>
              <button class='td-chip ${levelFilter === 'WARN' ? 'active' : ''}' data-action='logs-set-filter' data-filter='WARN'>警告 (${warnCount})</button>
              <button class='td-chip ${levelFilter === 'INFO' ? 'active' : ''}' data-action='logs-set-filter' data-filter='INFO'>信息 (${infoCount})</button>
            </div>
            <div style='display:flex;gap:6px;flex-wrap:wrap;flex-shrink:0;'>
              <button class='td-btn sm' data-action='logs-refresh'>${ICONS.refresh} 刷新</button>
              <button class='td-btn sm' data-action='logs-copy'>${ICONS.copy} 复制</button>
              <button class='td-btn sm primary' data-action='logs-export'>${ICONS.download} 导出 (.txt)</button>
              <button class='td-btn sm danger' data-action='logs-clear'>清空</button>
            </div>
            <div class='td-picker-list td-scroll'>
              ${logs.length === 0
                ? `<div class='td-group-empty'>${isHost && !captureOn ? '已暂停监控酒馆前端日志' : '当前筛选下暂无日志记录'}</div>`
                : logs.map((l, idx) => {
                    const cls = l.level === 'ERR' ? 'is-err' : (l.level === 'WARN' ? 'is-warn' : 'is-info');
                    if (isHost) {
                      return `
                        <div class='td-log-row ${cls}'>
                          <div class='td-log-head'>
                            <span class='td-log-badge'>${escapeHtml(l.level)}</span>
                            ${l.source ? `<span class='td-src-badge'>${escapeHtml(l.source)}</span>` : ''}
                            <span class='td-log-main'>[${escapeHtml(l.time)}] ${escapeHtml(l.message)}</span>
                            <button type='button' class='td-btn xs icon-only' data-action='logs-copy-one' data-lidx='${idx}' title='复制本条日志'>${ICONS.copy}</button>
                          </div>
                          ${l.stack ? `
                            <details class='td-log-details'>
                              <summary>查看调用堆栈</summary>
                              <div class='td-log-detail-body'>${escapeHtml(l.stack)}</div>
                            </details>` : ''}
                        </div>`;
                    }
                    const hasExtra = !!(l.step || l.uiContext || l.trail || l.stack);
                    return `
                      <div class='td-log-row ${cls}'>
                        <div class='td-log-head'>
                          <span class='td-log-badge'>${escapeHtml(l.level)}</span>
                          <span class='td-log-main'>[${escapeHtml(l.time)}] ${escapeHtml(l.message)}</span>
                          <button type='button' class='td-btn xs icon-only' data-action='logs-copy-one' data-lidx='${idx}' title='复制本条日志'>${ICONS.copy}</button>
                        </div>
                        ${(l.uiContext || l.step) ? `<div class='td-log-meta'>${l.uiContext ? `界面：${escapeHtml(l.uiContext)}` : ''}${l.uiContext && l.step ? ' · ' : ''}${l.step ? `步骤：${escapeHtml(l.step)}` : ''}</div>` : ''}
                        ${hasExtra && (l.trail || l.stack) ? `
                          <details class='td-log-details'>
                            <summary>查看操作轨迹与堆栈</summary>
                            <div class='td-log-detail-body'>${l.trail ? `<div><strong>近期步骤：</strong>\n${escapeHtml(l.trail)}</div>` : ''}${l.stack ? `<div style='margin-top:4px;'><strong>调用位置：</strong>\n${escapeHtml(l.stack)}</div>` : ''}</div>
                          </details>` : ''}
                      </div>`;
                  }).join('')}
            </div>
          </div>
          <div class='td-modal-foot'><button class='td-btn primary' data-action='close-modal'>关闭</button></div>
        </div>`;
      uiCtx.syncOverlayBounds();
      return true;
    }

    if (m.type === 'ioCenter') {
      const pool = ensureSchemesPool(), snaps = state.store.snapshots || [];
      const schemeChecks = pool.map((s) => `<button type='button' class='td-check-pill ${m.selectedSchemeIds.has(s.id) ? 'on' : ''}' data-action='toggle-io-scheme' data-scheme-id='${escapeHtml(s.id)}'>${escapeHtml(s.name)}</button>`).join('');
      const imp = m.importPreview;
      const importBoxHtml = imp ? `
        <div class='td-field' style='padding:10px;border-radius:11px;background:var(--td-surface);border:1px solid var(--td-accent);'>
          <div style='font-size:13px;font-weight:700;'>解析成功：${Array.isArray(imp.schemes) ? imp.schemes.length : 0} 个方案 · ${Array.isArray(imp.snapshots) ? imp.snapshots.length : 0} 个快照 · ${imp.settings ? '含外观设置' : '不含设置'}</div>
          <div class='td-check-pills'>
            ${Array.isArray(imp.schemes) ? `<button type='button' class='td-check-pill ${m.impSchemes ? 'on' : ''}' data-action='toggle-io-imp-opt' data-key='impSchemes'>导入方案</button>` : ''}
            ${Array.isArray(imp.snapshots) ? `<button type='button' class='td-check-pill ${m.impSnapshots ? 'on' : ''}' data-action='toggle-io-imp-opt' data-key='impSnapshots'>导入快照</button>` : ''}
            ${imp.settings ? `<button type='button' class='td-check-pill ${m.impSettings ? 'on' : ''}' data-action='toggle-io-imp-opt' data-key='impSettings'>导入设置</button>` : ''}
          </div>
          <div class='td-seg-grid'>
            <button type='button' class='td-seg-card ${m.impMode === 'merge' ? 'active' : ''}' data-action='set-io-imp-mode' data-mode='merge'><div class='td-seg-title'>合并导入</div><div class='td-seg-desc'>保留现有数据并追加</div></button>
            <button type='button' class='td-seg-card single-card ${m.impMode === 'overwrite' ? 'active' : ''}' data-action='set-io-imp-mode' data-mode='overwrite'><div class='td-seg-title'>覆盖导入</div><div class='td-seg-desc'>替换所选分类旧数据</div></button>
          </div>
          <button type='button' class='td-btn primary' data-action='confirm-io-import'>执行导入</button>
        </div>` : '';

      modalLayerEl.innerHTML = `
        <div class='td-modal td-modal-tall'>
          <div class='td-modal-head'><div class='td-modal-title'>导入与导出中心</div><div class='td-modal-head-actions'><button class='td-icon-btn' data-action='open-help' data-help-key='ioCenter' title='功能说明'>${ICONS.help}</button><button class='td-icon-btn' data-action='close-modal'>${ICONS.close}</button></div></div>
          <div class='td-modal-body'>
            <div class='td-field' style='padding:11px;border-radius:12px;background:var(--td-surface);border:1px solid var(--td-border-strong);'>
              <label class='td-label'>导出备份（全部或局部勾选）</label>
              <div style='display:flex;gap:8px;flex-wrap:wrap;'><button type='button' class='td-btn primary' data-action='export-all-json'>${ICONS.download} 导出全部数据 (.json)</button></div>
              <span class='td-label' style='margin-top:4px;'>局部导出勾选方案：</span>
              <div class='td-check-pills'>${schemeChecks}</div>
              <div class='td-check-pills'><button type='button' class='td-check-pill ${m.expSnapshots ? 'on' : ''}' data-action='toggle-io-exp-opt' data-key='expSnapshots'>包含快照 (${snaps.length})</button><button type='button' class='td-check-pill ${m.expSettings ? 'on' : ''}' data-action='toggle-io-exp-opt' data-key='expSettings'>包含外观与习惯设置</button></div>
              <button type='button' class='td-btn' data-action='export-partial-json'>${ICONS.download} 导出所选局部数据</button>
            </div>
            <div class='td-field' style='padding:11px;border-radius:12px;background:var(--td-surface);border:1px solid var(--td-border-strong);'>
              <label class='td-label'>从文件或 JSON 文本导入</label>
              <div style='display:flex;gap:8px;flex-wrap:wrap;'><button type='button' class='td-btn' data-action='trigger-io-file'>${ICONS.upload} 选择 JSON 文件</button><input type='file' id='td-io-file-input' accept='.json,application/json' style='display:none;' /><button type='button' class='td-btn' data-action='parse-io-text'>解析下方粘贴文本</button></div>
              <textarea class='td-textarea' id='td-io-text-input' style='min-height:90px;' placeholder='也可以直接粘贴备份 JSON 文本后点击「解析」...'>${escapeHtml(m.rawText || '')}</textarea>
            </div>
            ${importBoxHtml}
          </div>
          <div class='td-modal-foot'><button class='td-btn primary' data-action='close-modal'>完成</button></div>
        </div>`;
      uiCtx.syncOverlayBounds();
      return true;
    }

    return false;
  },

  renderPreview(previewLayerEl) {
    const pc = state.previewCtx;
    if (!pc) return false;

    if (pc.type === 'localStorageManager') {
      const diag = getLocalStorageEntriesDiagnostics();
      const ignoredSet = getIgnoredLsKeysSet();
      const filter = pc.filter || 'all';
      const catFilter = pc.catFilter || 'all';
      const q = (pc.query || '').trim().toLowerCase();
      const batchMode = !!pc.batchMode;
      const selectedSet = pc.selectedKeys instanceof Set ? pc.selectedKeys : (pc.selectedKeys = new Set());
      const usedPct = Math.min(100, Math.round((diag.totalBytes / diag.quotaEstimateBytes) * 100));
      const tdPct = Math.min(100, Math.round((diag.tdBytes / diag.quotaEstimateBytes) * 100));
      const freeBytes = Math.max(0, diag.quotaEstimateBytes - diag.totalBytes);
      const backendAvail = isBackendStorageAvailable();

      const activeItems = diag.items.filter((it) => !ignoredSet.has(it.key));
      const ignoredItems = diag.items.filter((it) => ignoredSet.has(it.key));
      const trashBatches = getLsTrashBatches();
      const trashCount = getLsTrashTotalCount();
      const activeSafeItems = activeItems.filter((it) => it.safety === 'safe');
      const activeSafeBytes = activeSafeItems.reduce((sum, it) => sum + it.bytes, 0);
      const activeCautionCount = activeItems.filter((it) => it.safety === 'caution').length;
      const catBaseItems = filter === 'ignored' ? ignoredItems : activeItems;
      const catCounts = {
        st: catBaseItems.filter((it) => it.category === 'st').length,
        th: catBaseItems.filter((it) => it.category === 'th').length,
        td: catBaseItems.filter((it) => it.category === 'td').length,
        ext: catBaseItems.filter((it) => it.category === 'ext').length,
        cache: catBaseItems.filter((it) => it.category === 'cache').length,
      };

      const filtered = diag.items.filter((it) => {
        const isIgnored = ignoredSet.has(it.key);
        if (filter === 'ignored') {
          if (!isIgnored) return false;
        } else {
          if (isIgnored) return false;
          if (filter === 'safe' && it.safety !== 'safe') return false;
          if (filter === 'caution' && it.safety !== 'caution') return false;
        }
        if (catFilter !== 'all' && it.category !== catFilter) return false;
        if (!q) return true;
        return it.key.toLowerCase().includes(q)
          || it.friendlyName.toLowerCase().includes(q)
          || (it.categoryLabel || '').toLowerCase().includes(q)
          || it.description.toLowerCase().includes(q);
      });

      let rowsHtml = '';
      if (filter === 'trash') {
        const filteredBatches = trashBatches.map((b) => {
          const ents = (b.entries || []).filter((ent) => !q
            || ent.key.toLowerCase().includes(q)
            || (ent.friendlyName || '').toLowerCase().includes(q)
            || (ent.categoryLabel || '').toLowerCase().includes(q));
          return { ...b, entries: ents };
        }).filter((b) => b.entries.length > 0);

        rowsHtml = filteredBatches.length === 0
          ? "<div class='td-group-empty'>回收站为空（清理本地存储后可在此找回）</div>"
          : filteredBatches.map((b) => `
              <div class='td-storage-card' style='padding:8px 10px;gap:6px;'>
                <div class='td-storage-card-head' style='font-size:12px;'>
                  <span style='flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;'>${escapeHtml(b.label)} · ${escapeHtml(formatTime(b.deletedAt))} (${formatByteSize(b.totalBytes)})</span>
                  <div style='display:flex;gap:4px;flex-shrink:0;'>
                    <button type='button' class='td-btn xs primary' data-action='storage-ls-restore-batch' data-batch-id='${escapeHtml(b.id)}'>${ICONS.undo} 恢复整批</button>
                    <button type='button' class='td-btn xs danger' data-action='storage-ls-del-trash-batch' data-batch-id='${escapeHtml(b.id)}'>彻底删除</button>
                  </div>
                </div>
                <div class='td-storage-sublist'>
                  ${b.entries.map((ent) => `
                    <div class='td-storage-row' style='padding:6px 8px;'>
                      <div class='td-storage-info'>
                        <div class='td-storage-head-row'>
                          <span class='td-storage-title'>${escapeHtml(ent.friendlyName || ent.key)}</span>
                          ${ent.categoryLabel ? `<span class='td-src-badge'>${escapeHtml(ent.categoryLabel)}</span>` : ''}
                          <span class='td-src-badge'>${formatByteSize(ent.bytes)}</span>
                        </div>
                        ${ent.friendlyName !== ent.key ? `<div class='td-storage-sub' style='font-family:ui-monospace,monospace;'>${escapeHtml(ent.key)}</div>` : ''}
                      </div>
                      <button type='button' class='td-btn xs' data-action='storage-ls-restore-item' data-batch-id='${escapeHtml(b.id)}' data-ls-key='${escapeHtml(ent.key)}'>${ICONS.undo} 恢复</button>
                    </div>`).join('')}
                </div>
              </div>`).join('');
      } else {
      rowsHtml = filtered.length === 0
        ? `<div class='td-group-empty'>${filter === 'ignored' ? '暂无已忽略的本地存储记录' : '当前筛选下暂无本地存储记录'}</div>`
        : filtered.map((it) => {
            const isIgnored = ignoredSet.has(it.key);
            const isChecked = batchMode && selectedSet.has(it.key);
            const safetyBadge = it.safety === 'safe'
              ? "<span class='td-mode-tag ok'>建议可清理</span>"
              : "<span class='td-mode-tag single'>谨慎清理</span>";
            const catTagCls = it.category === 'td' || it.category === 'th' ? 'multi' : (it.category === 'cache' ? 'ok' : '');
            const catBadge = it.categoryLabel
              ? (catTagCls ? `<span class='td-mode-tag ${catTagCls}'>${escapeHtml(it.categoryLabel)}</span>` : `<span class='td-src-badge'>${escapeHtml(it.categoryLabel)}</span>`)
              : '';
            const ignoredBadge = isIgnored ? "<span class='td-mode-tag is-ignored'>已忽略</span>" : '';
            const showSubKey = it.friendlyName !== it.key;
            const canMigrate = it.key === 'TavernDeck_snapshotPayloads_v1' && backendAvail;
            return `
              <div class='td-storage-row ${isIgnored ? 'is-ignored' : ''} ${isChecked ? 'checked' : ''}'>
                <div class='td-storage-info'>
                  <div class='td-storage-head-row'>
                    ${batchMode ? `<input type='checkbox' class='td-checkbox' data-action='storage-ls-batch-check' data-ls-key='${escapeHtml(it.key)}' ${isChecked ? 'checked' : ''} />` : ''}
                    <span class='td-storage-title'>${escapeHtml(it.friendlyName)}</span>
                    ${ignoredBadge}
                    ${catBadge}
                    ${safetyBadge}
                    <span class='td-src-badge'>${formatByteSize(it.bytes)}</span>
                  </div>
                  <div class='td-storage-sub'>
                    ${showSubKey ? `<div style='font-family:ui-monospace,monospace;'>键名：${escapeHtml(it.key)}</div>` : ''}
                    <div>${escapeHtml(it.description)}</div>
                  </div>
                </div>
                <div class='td-storage-actions'>
                  <button type='button' class='td-btn sm icon-only' data-action='storage-ls-preview' data-ls-key='${escapeHtml(it.key)}' data-ls-name='${escapeHtml(it.friendlyName)}' title='预览存储内容'>${ICONS.eye}</button>
                  <button type='button' class='td-btn sm icon-only ${isIgnored ? 'warn' : ''}' data-action='storage-ls-toggle-ignore' data-ls-key='${escapeHtml(it.key)}' data-ls-name='${escapeHtml(it.friendlyName)}' title='${isIgnored ? '取消忽略' : '忽略此项'}'>${isIgnored ? ICONS.eye : ICONS.eyeOff}</button>
                  ${canMigrate ? `<button type='button' class='td-btn sm icon-only primary' data-action='storage-migrate-local' title='迁移到酒馆后端'>${ICONS.upload}</button>` : ''}
                  <button type='button' class='td-btn sm icon-only danger' data-action='storage-ls-delete' data-ls-key='${escapeHtml(it.key)}' data-ls-name='${escapeHtml(it.friendlyName)}' data-ls-safety='${it.safety}' title='清除此项'>${ICONS.trash}</button>
                </div>
              </div>`;
          }).join('');
      }

      previewLayerEl.classList.add('is-open');
      previewLayerEl.innerHTML = `
        <div class='td-modal td-modal-tall'>
          <div class='td-modal-head'>
            <div class='td-modal-title'>${ICONS.database} 本地存储管理 (localStorage)</div>
            <div class='td-modal-head-actions'>
              <button type='button' class='td-icon-btn' data-action='storage-ls-refresh' title='刷新列表'>${ICONS.refresh}</button>
              <button type='button' class='td-icon-btn' data-action='open-help' data-help-key='localStorageManager' title='功能说明'>${ICONS.help}</button>
              <button type='button' class='td-icon-btn' data-action='close-preview' title='关闭'>${ICONS.close}</button>
            </div>
          </div>
          <div class='td-modal-body td-picker-body' style='gap:6px;'>
            <div class='td-storage-card' style='padding:6px 9px;gap:4px;'>
              <div class='td-storage-card-head' style='font-size:12px;'>
                <span>已用 <strong>${formatByteSize(diag.totalBytes)}</strong> / ~5MB（余 ${formatByteSize(freeBytes)}）</span>
                <span class='td-src-badge'>本插件 ${formatByteSize(diag.tdBytes)} · 其他 ${formatByteSize(diag.otherBytes)}</span>
              </div>
              <div class='td-storage-bar' style='height:6px;'>
                <div class='td-storage-bar-fill is-td' style='width:${tdPct}%;'></div>
                <div class='td-storage-bar-fill is-other' style='width:${Math.max(0, usedPct - tdPct)}%;'></div>
              </div>
            </div>
            <div class='td-compact-bar'>
              <input class='td-input' id='td-ls-search' type='text' placeholder='搜索键名、归属或说明...' value='${escapeHtml(pc.query || '')}' style='flex:1;min-width:105px;height:28px;font-size:12.5px;border-radius:8px;' />
              <button type='button' class='td-btn xs ${batchMode ? 'primary' : ''}' data-action='storage-ls-toggle-batch' style='height:28px;min-height:28px;'>${batchMode ? `退出批量 (${selectedSet.size})` : '批量忽略'}</button>
            </div>
            <div class='td-filter-bar'>
              <button type='button' class='td-chip sm ${filter === 'all' ? 'active' : ''}' data-action='storage-ls-filter' data-filter='all'>全部 (${activeItems.length})</button>
              <button type='button' class='td-chip sm ${filter === 'safe' ? 'active' : ''}' data-action='storage-ls-filter' data-filter='safe'>建议可清理 (${activeSafeItems.length})</button>
              <button type='button' class='td-chip sm ${filter === 'caution' ? 'active' : ''}' data-action='storage-ls-filter' data-filter='caution'>谨慎清理 (${activeCautionCount})</button>
              <button type='button' class='td-chip sm ${filter === 'ignored' ? 'active' : ''}' data-action='storage-ls-filter' data-filter='ignored'>已忽略 (${ignoredItems.length})</button>
              <button type='button' class='td-chip sm ${filter === 'trash' ? 'active' : ''}' data-action='storage-ls-filter' data-filter='trash'>回收站 (${trashCount})</button>
            </div>
            ${filter !== 'trash' ? `
              <div class='td-filter-bar'>
                <button type='button' class='td-chip sm ${catFilter === 'all' ? 'active' : ''}' data-action='storage-ls-cat-filter' data-cat='all'>全部分类</button>
                <button type='button' class='td-chip sm ${catFilter === 'st' ? 'active' : ''}' data-action='storage-ls-cat-filter' data-cat='st'>酒馆核心 (${catCounts.st})</button>
                <button type='button' class='td-chip sm ${catFilter === 'th' ? 'active' : ''}' data-action='storage-ls-cat-filter' data-cat='th'>酒馆助手 (${catCounts.th})</button>
                <button type='button' class='td-chip sm ${catFilter === 'td' ? 'active' : ''}' data-action='storage-ls-cat-filter' data-cat='td'>本插件 (${catCounts.td})</button>
                <button type='button' class='td-chip sm ${catFilter === 'ext' ? 'active' : ''}' data-action='storage-ls-cat-filter' data-cat='ext'>其他扩展 (${catCounts.ext})</button>
                <button type='button' class='td-chip sm ${catFilter === 'cache' ? 'active' : ''}' data-action='storage-ls-cat-filter' data-cat='cache'>缓存/临时 (${catCounts.cache})</button>
              </div>` : ''}
            ${batchMode && filter !== 'trash' ? `
              <div class='td-compact-actions'>
                <button type='button' class='td-chip sm' data-action='storage-ls-batch-all'>全选当前 (${filtered.length})</button>
                <button type='button' class='td-chip sm' data-action='storage-ls-batch-none'>清空</button>
                ${filter === 'ignored'
                  ? `<button type='button' class='td-btn xs warn' data-action='storage-ls-batch-unignore' data-role='ls-batch-exec-btn' ${selectedSet.size === 0 ? 'disabled' : ''}>批量取消忽略 (${selectedSet.size})</button>`
                  : `<button type='button' class='td-btn xs primary' data-action='storage-ls-batch-ignore' data-role='ls-batch-exec-btn' ${selectedSet.size === 0 ? 'disabled' : ''}>批量忽略 (${selectedSet.size})</button>`}
              </div>` : ''}
            <div class='td-picker-list td-scroll'>${rowsHtml}</div>
          </div>
          <div class='td-modal-foot'>
            ${filter === 'trash'
              ? `<button type='button' class='td-btn danger' style='margin-right:auto;' data-action='storage-ls-clear-trash' ${trashBatches.length === 0 ? 'disabled' : ''}>清空回收站</button>`
              : `<button type='button' class='td-btn warn' style='margin-right:auto;' data-action='storage-ls-clean-safe' ${activeSafeItems.length === 0 ? 'disabled' : ''}>一键清理建议项 (${activeSafeItems.length} 项 · ${formatByteSize(activeSafeBytes)})</button>`}
            <button type='button' class='td-btn primary' data-action='close-preview'>完成</button>
          </div>
        </div>`;
      uiCtx.syncOverlayBounds();
      return true;
    }

    if (pc.type !== 'backendLogDay') return false;
    const isHostKind = pc.logKind === 'host';
    const allLogs = Array.isArray(pc.logs) ? pc.logs.slice().reverse() : [];
    const filter = pc.filter || 'ALL';
    const logs = filter === 'ALL' ? allLogs : allLogs.filter((l) => l.level === filter);
    const errCount = allLogs.filter((l) => l.level === 'ERR').length;
    const warnCount = allLogs.filter((l) => l.level === 'WARN').length;

    previewLayerEl.classList.add('is-open');
    previewLayerEl.innerHTML = `
      <div class='td-modal td-modal-tall'>
        <div class='td-modal-head'>
          <div class='td-modal-title'>${ICONS.code} ${isHostKind ? '酒馆/扩展日志存档' : '后端日志存档'} · ${escapeHtml(pc.date)} (${allLogs.length})</div>
          <div class='td-modal-head-actions'>
            <button class='td-icon-btn' data-action='close-preview'>${ICONS.close}</button>
          </div>
        </div>
        <div class='td-modal-body td-picker-body'>
          <div class='td-filter-bar'>
            <button class='td-chip ${filter === 'ALL' ? 'active' : ''}' data-action='storage-log-filter' data-filter='ALL'>全部 (${allLogs.length})</button>
            <button class='td-chip ${filter === 'ERR' ? 'active' : ''}' data-action='storage-log-filter' data-filter='ERR'>错误 (${errCount})</button>
            <button class='td-chip ${filter === 'WARN' ? 'active' : ''}' data-action='storage-log-filter' data-filter='WARN'>警告 (${warnCount})</button>
          </div>
          <div style='display:flex;gap:6px;flex-wrap:wrap;flex-shrink:0;'>
            <button class='td-btn sm' data-action='storage-log-copy'>${ICONS.copy} 复制</button>
            <button class='td-btn sm primary' data-action='storage-log-export'>${ICONS.download} 导出 (.txt)</button>
            <button class='td-btn sm danger' data-action='storage-del-log-day' data-kind='${isHostKind ? 'host' : 'td'}' data-date='${escapeHtml(pc.date)}' style='margin-left:auto;'>${ICONS.trash} 删除当日</button>
          </div>
          <div class='td-picker-list td-scroll'>
            ${pc.missing && allLogs.length === 0
              ? "<div class='td-group-empty'>未找到该日期的后端日志文件（可能已被手动删除）</div>"
              : (logs.length === 0
                ? "<div class='td-group-empty'>当前筛选下暂无日志记录</div>"
                : logs.map((l, idx) => {
                    const cls = l.level === 'ERR' ? 'is-err' : 'is-warn';
                    if (isHostKind) {
                      return `
                        <div class='td-log-row ${cls}'>
                          <div class='td-log-head'>
                            <span class='td-log-badge'>${escapeHtml(l.level)}</span>
                            ${l.source ? `<span class='td-src-badge'>${escapeHtml(l.source)}</span>` : ''}
                            <span class='td-log-main'>[${escapeHtml(l.time || '')}] ${escapeHtml(l.message)}</span>
                            <button type='button' class='td-btn xs icon-only' data-action='storage-log-copy-one' data-lidx='${idx}' title='复制本条日志'>${ICONS.copy}</button>
                          </div>
                          ${l.stack ? `
                            <details class='td-log-details'>
                              <summary>查看调用堆栈</summary>
                              <div class='td-log-detail-body'>${escapeHtml(l.stack)}</div>
                            </details>` : ''}
                        </div>`;
                    }
                    const hasExtra = !!(l.trail || l.stack);
                    return `
                      <div class='td-log-row ${cls}'>
                        <div class='td-log-head'>
                          <span class='td-log-badge'>${escapeHtml(l.level)}</span>
                          <span class='td-log-main'>[${escapeHtml(l.time || '')}] ${escapeHtml(l.message)}</span>
                          <button type='button' class='td-btn xs icon-only' data-action='storage-log-copy-one' data-lidx='${idx}' title='复制本条日志'>${ICONS.copy}</button>
                        </div>
                        ${(l.uiContext || l.step) ? `<div class='td-log-meta'>${l.uiContext ? `界面：${escapeHtml(l.uiContext)}` : ''}${l.uiContext && l.step ? ' · ' : ''}${l.step ? `步骤：${escapeHtml(l.step)}` : ''}</div>` : ''}
                        ${hasExtra ? `
                          <details class='td-log-details'>
                            <summary>查看操作轨迹与堆栈</summary>
                            <div class='td-log-detail-body'>${l.trail ? `<div><strong>近期步骤：</strong>\n${escapeHtml(l.trail)}</div>` : ''}${l.stack ? `<div style='margin-top:4px;'><strong>调用位置：</strong>\n${escapeHtml(l.stack)}</div>` : ''}</div>
                          </details>` : ''}
                      </div>`;
                  }).join(''))}
          </div>
        </div>
        <div class='td-modal-foot'><button class='td-btn primary' data-action='close-preview'>关闭</button></div>
      </div>`;
    uiCtx.syncOverlayBounds();
    return true;
  },

  handleClick(e, actionEl, action) {
    const modalLayerEl = uiCtx.getModalLayer();

    if (action.startsWith('storage-') && action !== 'storage-toggle-sec' && actionEl.closest('summary')) {
      e.preventDefault();
    }
    if (action === 'open-storage-manager') {
      withBtnLoading(actionEl, () => {
        state.modal = {
          type: 'storageManager',
          sec1Open: false,
          sec2Open: false,
          sec3Open: false,
          sec4Open: false,
          backendOpen: false,
          logsOpen: false,
          hostLogsOpen: false,
          payloadsOpen: false,
          aiTplsOpen: false,
          quickTplsOpen: false,
          mvuOpen: false,
          aiDraftsOpen: false,
          ignoredVarsOpen: false,
          extraBooksOpen: false,
        };
        uiCtx.renderModal();
        return Promise.all([flushBackendLogQueue(), flushBackendHostLogQueue()])
          .then(() => { if (state.modal?.type === 'storageManager') uiCtx.renderModal(); });
      }, '统计中...');
      return true;
    }
    if (action === 'storage-log-remind-ignore') {
      state.store.extensions = state.store.extensions || {};
      state.store.extensions.backendLogRemindAckAt = Date.now();
      saveStore(state.store);
      uiCtx.renderModal();
      notify('info', '已忽略本次提醒，7 天后重新检查');
      return true;
    }
    if (action === 'storage-log-remind-goto') {
      state.modal = {
        type: 'storageManager',
        sec1Open: false,
        sec2Open: true,
        sec3Open: false,
        sec4Open: false,
        backendOpen: false,
        logsOpen: true,
        hostLogsOpen: true,
      };
      uiCtx.renderModal();
      return true;
    }
    if (action === 'storage-log-remind-open' && state.modal?.type === 'storageManager') {
      state.modal.sec2Open = true;
      state.modal.logsOpen = true;
      state.modal.hostLogsOpen = true;
      uiCtx.renderModal();
      return true;
    }
    if (action === 'storage-refresh' && state.modal?.type === 'storageManager') {
      withBtnLoading(actionEl, () => Promise.all([flushBackendLogQueue(), flushBackendHostLogQueue()])
        .then(() => { if (state.modal?.type === 'storageManager') uiCtx.renderModal(); }));
      return true;
    }
    if (action === 'storage-toggle-sec' && state.modal?.type === 'storageManager') {
      const sec = actionEl.getAttribute('data-sec');
      if (sec === 'sec1Open') state.modal.sec1Open = !state.modal.sec1Open;
      else if (sec === 'sec2Open') state.modal.sec2Open = !state.modal.sec2Open;
      else if (sec === 'sec3Open') state.modal.sec3Open = !state.modal.sec3Open;
      else if (sec === 'sec4Open') state.modal.sec4Open = !state.modal.sec4Open;
      else if (sec === 'backendOpen') state.modal.backendOpen = !state.modal.backendOpen;
      else if (sec === 'logsOpen') state.modal.logsOpen = !state.modal.logsOpen;
      else if (sec === 'hostLogsOpen') state.modal.hostLogsOpen = !state.modal.hostLogsOpen;
      else if (sec === 'payloadsOpen') state.modal.payloadsOpen = !state.modal.payloadsOpen;
      else if (sec === 'aiTplsOpen') state.modal.aiTplsOpen = !state.modal.aiTplsOpen;
      else if (sec === 'quickTplsOpen') state.modal.quickTplsOpen = !state.modal.quickTplsOpen;
      else if (sec === 'aiDraftsOpen') state.modal.aiDraftsOpen = !state.modal.aiDraftsOpen;
      else if (sec === 'ignoredVarsOpen') state.modal.ignoredVarsOpen = !state.modal.ignoredVarsOpen;
      else if (sec === 'mvuOpen') state.modal.mvuOpen = !state.modal.mvuOpen;
      else if (sec === 'extraBooksOpen') state.modal.extraBooksOpen = !state.modal.extraBooksOpen;
      return true;
    }
    if (action === 'storage-view-log-day') {
      const date = actionEl.getAttribute('data-date');
      const logKind = actionEl.getAttribute('data-kind') === 'host' ? 'host' : 'td';
      if (!date) return true;
      const loader = logKind === 'host' ? getBackendHostLogDayDetail(date) : getBackendLogDayDetail(date);
      withBtnLoading(actionEl, () => loader.then((res) => {
        state.previewKey = null;
        state.snapshotDetailId = null;
        state.previewCtx = { type: 'backendLogDay', logKind, date: res.date, fileName: res.fileName, logs: res.logs, missing: res.missing, filter: 'ALL' };
        uiCtx.renderPreviewModal();
      }).catch((err) => { logError('读取后端日志文件失败', err); notify('error', err.message || String(err)); }), '读取中...');
      return true;
    }
    if (action === 'storage-del-log-day') {
      const date = actionEl.getAttribute('data-date');
      const logKind = actionEl.getAttribute('data-kind') === 'host' ? 'host' : 'td';
      if (!date) return true;
      confirmBySetting('deleteData', {
        title: `删除${logKind === 'host' ? '酒馆/扩展' : '后端'}日志存档确认`,
        message: `确定要永久删除 ${date} 的${logKind === 'host' ? '酒馆/扩展' : ''}警告/错误后端日志文件吗？`,
        confirmText: '确认删除',
        onConfirm: () => {
          const task = logKind === 'host' ? deleteBackendHostLogDay(date) : deleteBackendLogDay(date);
          task.then(() => {
            if (state.previewCtx?.type === 'backendLogDay' && state.previewCtx.date === date && (state.previewCtx.logKind || 'td') === logKind) {
              state.previewCtx = null;
              uiCtx.renderPreviewModal();
            }
            if (state.modal?.type === 'storageManager') uiCtx.renderModal();
            notify('info', `已删除 ${date} 的日志存档`);
          }).catch((err) => { logError('删除后端日志文件失败', err); notify('error', err.message || String(err)); });
        },
      });
      return true;
    }
    if (action === 'storage-clear-all-logs-backend') {
      confirmBySetting('clearAndTrash', {
        title: '清空全部后端日志确认',
        message: '确定要永久删除总控台保存的所有按天分类警告/错误日志文件吗？此操作不可撤销。',
        confirmText: '确认清空',
        onConfirm: () => {
          clearAllBackendLogDays().then((cnt) => {
            if (state.store?.extensions && !state.store.extensions.backendHostLogDays) {
              delete state.store.extensions.backendLogRemindAckAt;
              saveStore(state.store);
            }
            if (state.previewCtx?.type === 'backendLogDay' && (state.previewCtx.logKind || 'td') === 'td') {
              state.previewCtx = null;
              uiCtx.renderPreviewModal();
            }
            if (state.modal?.type === 'storageManager') uiCtx.renderModal();
            notify('info', `已清空 ${cnt} 天的总控台后端日志存档`);
          }).catch((err) => { logError('清空后端日志失败', err); notify('error', err.message || String(err)); });
        },
      });
      return true;
    }
    if (action === 'storage-clear-all-host-logs-backend') {
      confirmBySetting('clearAndTrash', {
        title: '清空全部酒馆/扩展日志确认',
        message: '确定要永久删除保存的所有酒馆/扩展警告/错误后端日志文件吗？此操作不可撤销。',
        confirmText: '确认清空',
        onConfirm: () => {
          clearAllBackendHostLogDays().then((cnt) => {
            if (state.store?.extensions && !state.store.extensions.backendLogDays) {
              delete state.store.extensions.backendLogRemindAckAt;
              saveStore(state.store);
            }
            if (state.previewCtx?.type === 'backendLogDay' && state.previewCtx.logKind === 'host') {
              state.previewCtx = null;
              uiCtx.renderPreviewModal();
            }
            if (state.modal?.type === 'storageManager') uiCtx.renderModal();
            notify('info', `已清空 ${cnt} 天的酒馆/扩展后端日志存档`);
          }).catch((err) => { logError('清空酒馆/扩展后端日志失败', err); notify('error', err.message || String(err)); });
        },
      });
      return true;
    }
    if (action === 'storage-open-logs-batch') {
      const logKind = actionEl.getAttribute('data-kind') === 'host' ? 'host' : 'td';
      state.selectPopup = { type: 'backendLogsBatchClean', logKind, selectedDates: new Set() };
      uiCtx.renderSelectPopup();
      return true;
    }
    if (state.selectPopup?.type === 'backendLogsBatchClean') {
      const sp = state.selectPopup;
      const isHost = sp.logKind === 'host';
      const selectLayerEl = uiCtx.getSelectLayer();
      const mapObj = (isHost ? state.store?.extensions?.backendHostLogDays : state.store?.extensions?.backendLogDays) || {};
      const allDates = Object.keys(mapObj);
      if (!(sp.selectedDates instanceof Set)) sp.selectedDates = new Set();

      if (action === 'storage-lb-check') {
        const dt = actionEl.getAttribute('data-date') || '';
        if (!dt) return true;
        if (sp.selectedDates.has(dt)) sp.selectedDates.delete(dt);
        else sp.selectedDates.add(dt);
        actionEl.closest('.td-storage-row')?.classList.toggle('checked', sp.selectedDates.has(dt));
        const cntEl = selectLayerEl?.querySelector("[data-role='lb-sel-count']");
        if (cntEl) cntEl.textContent = `已选 ${sp.selectedDates.size}`;
        const delBtn = selectLayerEl?.querySelector("[data-role='lb-del-sel-btn']");
        if (delBtn) {
          delBtn.disabled = sp.selectedDates.size === 0;
          delBtn.textContent = `删除所选 (${sp.selectedDates.size})`;
        }
        return true;
      }
      if (action === 'storage-lb-all') {
        sp.selectedDates = new Set(allDates);
        uiCtx.renderSelectPopup();
        return true;
      }
      if (action === 'storage-lb-none') {
        sp.selectedDates = new Set();
        uiCtx.renderSelectPopup();
        return true;
      }
      if (action === 'storage-lb-del-selected') {
        const dates = Array.from(sp.selectedDates);
        if (dates.length === 0) return true;
        confirmBySetting('deleteData', {
          title: `批量删除${isHost ? '酒馆/扩展' : '总控台'}日志 (${dates.length} 天)`,
          message: `确定要永久删除选中的 ${dates.length} 天日志存档吗？此操作不可撤销。`,
          details: dates.sort((a, b) => b.localeCompare(a)),
          confirmText: '确认删除',
          confirmClass: 'danger',
          onConfirm: () => {
            const delFn = isHost ? deleteBackendHostLogDay : deleteBackendLogDay;
            withBtnLoading(actionEl, async () => {
              for (const dt of dates) await delFn(dt);
              if (state.previewCtx?.type === 'backendLogDay' && (state.previewCtx.logKind || 'td') === sp.logKind && dates.includes(state.previewCtx.date)) {
                state.previewCtx = null;
                uiCtx.renderPreviewModal();
              }
              state.selectPopup = null;
              uiCtx.renderSelectPopup();
              if (state.modal?.type === 'storageManager') uiCtx.renderModal();
              notify('info', `已删除 ${dates.length} 天的${isHost ? '酒馆/扩展' : '总控台'}日志存档`);
            }, '删除中...').catch((err) => { logError('批量删除后端日志失败', err); notify('error', err.message || String(err)); });
          },
        });
        return true;
      }
      if (action === 'storage-lb-del-all') {
        confirmBySetting('clearAndTrash', {
          title: `清空全部${isHost ? '酒馆/扩展' : '总控台'}日志确认`,
          message: `确定要永久删除保存的所有${isHost ? '酒馆/扩展' : '总控台'}警告/错误后端日志文件吗？此操作不可撤销。`,
          confirmText: '确认清空',
          confirmClass: 'danger',
          onConfirm: () => {
            const clearFn = isHost ? clearAllBackendHostLogDays : clearAllBackendLogDays;
            clearFn().then((cnt) => {
              const otherKey = isHost ? 'backendLogDays' : 'backendHostLogDays';
              if (state.store?.extensions && !state.store.extensions[otherKey]) {
                delete state.store.extensions.backendLogRemindAckAt;
                saveStore(state.store);
              }
              if (state.previewCtx?.type === 'backendLogDay' && (state.previewCtx.logKind || 'td') === sp.logKind) {
                state.previewCtx = null;
                uiCtx.renderPreviewModal();
              }
              state.selectPopup = null;
              uiCtx.renderSelectPopup();
              if (state.modal?.type === 'storageManager') uiCtx.renderModal();
              notify('info', `已清空 ${cnt} 天的${isHost ? '酒馆/扩展' : '总控台'}后端日志存档`);
            }).catch((err) => { logError('清空后端日志失败', err); notify('error', err.message || String(err)); });
          },
        });
        return true;
      }
    }
    if (action === 'storage-log-filter' && state.previewCtx?.type === 'backendLogDay') {
      state.previewCtx.filter = actionEl.getAttribute('data-filter') || 'ALL';
      uiCtx.renderPreviewModal();
      return true;
    }
    if (action === 'storage-log-copy' && state.previewCtx?.type === 'backendLogDay') {
      const pc = state.previewCtx;
      const ordered = Array.isArray(pc.logs) ? pc.logs.slice().reverse() : [];
      const txt = pc.logKind === 'host'
        ? ordered.filter((l) => !pc.filter || pc.filter === 'ALL' || l.level === pc.filter).map(formatSingleHostLogReport).join('\n')
        : formatDayLogsReport(pc.date, ordered, pc.filter || 'ALL');
      copyToClipboard(txt)
        .then(() => notify('success', `${pc.date} 日志已复制到剪贴板`))
        .catch(() => notify('error', '复制失败'));
      return true;
    }
    if (action === 'storage-log-copy-one' && state.previewCtx?.type === 'backendLogDay') {
      const pc = state.previewCtx;
      const all = Array.isArray(pc.logs) ? pc.logs.slice().reverse() : [];
      const filter = pc.filter || 'ALL';
      const list = filter === 'ALL' ? all : all.filter((l) => l.level === filter);
      const item = list[Number(actionEl.getAttribute('data-lidx'))];
      if (!item) return true;
      copyToClipboard(pc.logKind === 'host' ? formatSingleHostLogReport(item) : formatSingleLogReport(item))
        .then(() => notify('success', '该条日志已复制'))
        .catch(() => notify('error', '复制失败'));
      return true;
    }
    if (action === 'storage-log-export' && state.previewCtx?.type === 'backendLogDay') {
      const pc = state.previewCtx;
      const ordered = Array.isArray(pc.logs) ? pc.logs.slice().reverse() : [];
      const txt = pc.logKind === 'host'
        ? [`=== SillyTavern 前端日志存档 [${pc.date}] ===`, ...ordered.filter((l) => !pc.filter || pc.filter === 'ALL' || l.level === pc.filter).map(formatSingleHostLogReport)].join('\n')
        : formatDayLogsReport(pc.date, ordered, pc.filter || 'ALL');
      const fname = `${pc.logKind === 'host' ? 'SillyTavern-host-logs' : 'TavernDeck-logs'}-${pc.date}.txt`;
      downloadTextFile(txt, fname);
      notify('success', `已导出 ${pc.date} 日志 (.txt)`);
      return true;
    }
    if (action === 'storage-migrate-local') {
      confirmBySetting('saveAndApply', {
        title: '迁移本地快照至后端确认',
        message: '确定要将旧版 localStorage 中的完整快照全部上传保存至酒馆后端 (users/files/) 并释放本地 5MB 配额吗？',
        confirmText: '开始迁移',
        confirmClass: 'primary',
        onConfirm: () => {
          migrateLocalSnapshotsToBackend().then(({ migrated, orphansRemoved }) => {
            uiCtx.renderModal();
            notify('success', `迁移完成：已转移 ${migrated} 条快照到后端${orphansRemoved > 0 ? `，清理 ${orphansRemoved} 条孤儿` : ''}`);
          }).catch((err) => { logError('迁移本地快照失败', err); notify('error', err.message || String(err)); });
        },
      });
      return true;
    }
    if (action === 'storage-export-backup') {
      withBtnLoading(actionEl, () => exportStoreData({ includeAll: true }).then((payload) => {
        downloadJsonFile(payload, `TavernDeck-全量备份-${new Date().toISOString().slice(0, 10)}.json`);
        notify('success', '已导出全量配置与快照备份');
      }).catch((err) => { logError('导出备份失败', err); notify('error', err.message || String(err)); }), '打包中...');
      return true;
    }
    if (action === 'storage-clear-orb-img') {
      confirmBySetting('discardDraft', {
        title: '清除悬浮球图标确认',
        message: '确定要清除已上传的自定义悬浮球图标并恢复默认图标吗？',
        confirmText: '确认清除',
        onConfirm: () => {
          state.store.settings.orbImage = '';
          saveStore(state.store);
          uiCtx.renderOrb();
          uiCtx.renderModal();
          notify('info', '已清除自定义悬浮球图标');
        },
      });
      return true;
    }
    if (action === 'storage-clear-mvu-chat') {
      const chatKey = actionEl.getAttribute('data-chat-key');
      if (!chatKey) return true;
      confirmBySetting('clearAndTrash', {
        title: '清除 MVU 加精记录确认',
        message: `确定要清除聊天「${chatKey}」的 MVU 加精记录吗？`,
        confirmText: '确认清除',
        onConfirm: () => {
          if (clearMvuStarredChat(chatKey)) {
            uiCtx.renderModal();
            notify('info', '已清除该聊天的 MVU 加精记录');
          }
        },
      });
      return true;
    }
    if (action === 'storage-clear-mvu-all') {
      confirmBySetting('clearAndTrash', {
        title: '清空 MVU 加精记录确认',
        message: '确定要清空所有角色与聊天的 MVU 变量加精记录吗？',
        confirmText: '确认清空',
        onConfirm: () => {
          const cnt = clearAllMvuStarred();
          uiCtx.renderModal();
          notify('info', `已清空 ${cnt} 个聊天的 MVU 加精记录`);
        },
      });
      return true;
    }
    if (action === 'storage-clean-orphans') {
      confirmBySetting('clearAndTrash', {
        title: '清理孤儿载荷确认',
        message: '确定要清理未关联任何快照索引的孤儿载荷数据吗？',
        confirmText: '确认清理',
        onConfirm: () => {
          const cnt = cleanOrphanSnapshotPayloads();
          uiCtx.renderModal();
          notify('success', cnt > 0 ? `已清理 ${cnt} 条孤儿快照载荷` : '没有需要清理的孤儿载荷');
        },
      });
      return true;
    }
    if (action === 'storage-repair-missing') {
      const cnt = repairMissingSnapshotPayloads();
      uiCtx.renderModal();
      notify('success', cnt > 0 ? `已修复 ${cnt} 条缺失载荷的快照索引` : '无需修复');
      return true;
    }
    if (action === 'storage-clean-auto') {
      confirmBySetting('clearAndTrash', {
        title: '清理自动备份确认',
        message: '确定要删除所有未置顶的自动备份快照及对应酒馆后端文件吗？（手动创建的快照和已置顶快照不受影响）',
        confirmText: '确认清理',
        onConfirm: () => {
          cleanAutoBackupSnapshots().then((cnt) => {
            uiCtx.renderMain();
            uiCtx.renderModal();
            notify('success', `已清理 ${cnt} 条自动备份快照及后端文件`);
          }).catch((err) => { logError('清理自动备份失败', err); notify('error', err.message || String(err)); });
        },
      });
      return true;
    }
    if (action === 'storage-del-snap') {
      const sid = actionEl.getAttribute('data-snap-id');
      const isOrphan = actionEl.getAttribute('data-orphan') === '1';
      if (!sid) return true;
      const snap = !isOrphan ? (state.store.snapshots || []).find((s) => s.id === sid) : null;
      confirmBySetting('deleteData', {
        title: '删除后端文件与快照确认',
        message: isOrphan
          ? '确定要删除这条未关联的孤儿载荷吗？'
          : `确定要永久删除快照「${snap?.name || sid}」${snap?.payloadFile ? `及其酒馆后端文件（${snap.payloadFile}）` : ''}吗？此操作不可撤销。`,
        confirmText: '确认删除',
        onConfirm: () => {
          deleteSnapshotPayload(isOrphan ? sid : (snap || sid)).then(() => {
            if (!isOrphan) {
              state.store.snapshots = (state.store.snapshots || []).filter((s) => s.id !== sid);
              if (state.lastUndoSnapshotId === sid) state.lastUndoSnapshotId = null;
              saveStore(state.store);
              uiCtx.renderMain();
            }
            uiCtx.renderModal();
            notify('info', '已删除快照及对应文件');
          });
        },
      });
      return true;
    }
    if (action === 'storage-clear-draft') {
      const kind = actionEl.getAttribute('data-kind');
      if (kind === 'preset' || kind === 'worldbook') {
        confirmBySetting('discardDraft', {
          title: '清除缝合草稿确认',
          message: `确定要清除${kind === 'preset' ? '预设' : '世界书'}未保存的对比缝合草稿吗？`,
          confirmText: '确认清除',
          onConfirm: () => {
            clearMergeDraft(kind);
            uiCtx.renderModal();
            notify('info', `已清除${kind === 'preset' ? '预设' : '世界书'}缝合草稿`);
          },
        });
      }
      return true;
    }
    if (action === 'storage-clear-all-drafts') {
      confirmBySetting('discardDraft', {
        title: '清除全部缝合草稿确认',
        message: '确定要清除全部未保存的对比缝合草稿吗？',
        confirmText: '确认清除',
        onConfirm: () => {
          clearAllMergeDrafts();
          uiCtx.renderModal();
          notify('info', '已清除全部对比缝合草稿');
        },
      });
      return true;
    }
    if (action === 'storage-open-ls-manager') {
      withBtnLoading(actionEl, () => {
        state.previewKey = null;
        state.snapshotDetailId = null;
        state.previewCtx = { type: 'localStorageManager', filter: 'all', catFilter: 'all', query: '', batchMode: false, selectedKeys: new Set() };
        uiCtx.renderPreviewModal();
        return loadLsTrashFromBackendIfNeeded().then(() => {
          if (state.previewCtx?.type === 'localStorageManager') uiCtx.renderPreviewModal();
        });
      }, '扫描中...');
      return true;
    }
    if (action === 'storage-ls-restore-item' && state.previewCtx?.type === 'localStorageManager') {
      const bid = actionEl.getAttribute('data-batch-id') || '';
      const key = actionEl.getAttribute('data-ls-key') || '';
      const res = restoreLsTrashItem(bid, key);
      if (!res.ok) { notify('error', res.error || '恢复失败'); return true; }
      uiCtx.renderPreviewModal();
      if (state.modal?.type === 'storageManager') uiCtx.renderModal();
      notify('success', `已恢复「${res.friendlyName}」`);
      return true;
    }
    if (action === 'storage-ls-restore-batch' && state.previewCtx?.type === 'localStorageManager') {
      const bid = actionEl.getAttribute('data-batch-id') || '';
      const res = restoreLsTrashBatch(bid);
      if (!res.ok) { notify('error', res.error || '恢复失败'); return true; }
      uiCtx.renderPreviewModal();
      if (state.modal?.type === 'storageManager') uiCtx.renderModal();
      notify(res.error ? 'warning' : 'success', res.error || `已恢复该批次共 ${res.restoredCount} 项本地存储`);
      return true;
    }
    if (action === 'storage-ls-del-trash-batch' && state.previewCtx?.type === 'localStorageManager') {
      const bid = actionEl.getAttribute('data-batch-id') || '';
      confirmBySetting('clearAndTrash', {
        title: '彻底删除回收站批次确认',
        message: '确定要彻底删除该回收站批次吗？删除后将无法恢复。',
        confirmText: '彻底删除',
        onConfirm: () => {
          deleteLsTrashBatch(bid);
          uiCtx.renderPreviewModal();
          notify('info', '已彻底删除该回收站批次');
        },
      });
      return true;
    }
    if (action === 'storage-ls-clear-trash' && state.previewCtx?.type === 'localStorageManager') {
      confirmBySetting('clearAndTrash', {
        title: '清空回收站确认',
        message: '确定要永久清空 localStorage 回收站吗？清空后将无法再找回已清理的项目。',
        confirmText: '确认清空',
        onConfirm: () => {
          clearLsTrash();
          uiCtx.renderPreviewModal();
          notify('info', '回收站已清空');
        },
      });
      return true;
    }
    if (action === 'storage-ls-refresh' && state.previewCtx?.type === 'localStorageManager') {
      uiCtx.renderPreviewModal();
      return true;
    }
    if (action === 'storage-ls-filter' && state.previewCtx?.type === 'localStorageManager') {
      state.previewCtx.filter = actionEl.getAttribute('data-filter') || 'all';
      if (state.previewCtx.selectedKeys instanceof Set) state.previewCtx.selectedKeys.clear();
      uiCtx.renderPreviewModal();
      return true;
    }
    if (action === 'storage-ls-cat-filter' && state.previewCtx?.type === 'localStorageManager') {
      state.previewCtx.catFilter = actionEl.getAttribute('data-cat') || 'all';
      if (state.previewCtx.selectedKeys instanceof Set) state.previewCtx.selectedKeys.clear();
      uiCtx.renderPreviewModal();
      return true;
    }
    if (action === 'storage-ls-toggle-batch' && state.previewCtx?.type === 'localStorageManager') {
      state.previewCtx.batchMode = !state.previewCtx.batchMode;
      state.previewCtx.selectedKeys = new Set();
      uiCtx.renderPreviewModal();
      return true;
    }
    if (action === 'storage-ls-batch-check' && state.previewCtx?.type === 'localStorageManager') {
      const pc = state.previewCtx;
      const key = actionEl.getAttribute('data-ls-key') || '';
      if (!key) return true;
      if (!(pc.selectedKeys instanceof Set)) pc.selectedKeys = new Set();
      if (pc.selectedKeys.has(key)) pc.selectedKeys.delete(key);
      else pc.selectedKeys.add(key);
      actionEl.closest('.td-storage-row')?.classList.toggle('checked', pc.selectedKeys.has(key));
      const previewLayerEl = uiCtx.getPreviewLayer();
      const batchBtn = previewLayerEl?.querySelector("[data-action='storage-ls-toggle-batch']");
      if (batchBtn) batchBtn.textContent = `退出批量 (${pc.selectedKeys.size})`;
      const execBtn = previewLayerEl?.querySelector("[data-role='ls-batch-exec-btn']");
      if (execBtn) {
        execBtn.disabled = pc.selectedKeys.size === 0;
        execBtn.textContent = pc.filter === 'ignored'
          ? `批量取消忽略 (${pc.selectedKeys.size})`
          : `批量忽略 (${pc.selectedKeys.size})`;
      }
      return true;
    }
    if (action === 'storage-ls-batch-all' && state.previewCtx?.type === 'localStorageManager') {
      const pc = state.previewCtx;
      if (!(pc.selectedKeys instanceof Set)) pc.selectedKeys = new Set();
      uiCtx.getPreviewLayer()?.querySelectorAll("[data-action='storage-ls-batch-check']").forEach((cb) => {
        const k = cb.getAttribute('data-ls-key');
        if (k) pc.selectedKeys.add(k);
      });
      uiCtx.renderPreviewModal();
      return true;
    }
    if (action === 'storage-ls-batch-none' && state.previewCtx?.type === 'localStorageManager') {
      if (state.previewCtx.selectedKeys instanceof Set) state.previewCtx.selectedKeys.clear();
      uiCtx.renderPreviewModal();
      return true;
    }
    if (action === 'storage-ls-toggle-ignore' && state.previewCtx?.type === 'localStorageManager') {
      const pc = state.previewCtx;
      const key = actionEl.getAttribute('data-ls-key') || '';
      const name = actionEl.getAttribute('data-ls-name') || key;
      if (!key) return true;
      const set = getIgnoredLsKeysSet();
      let ignored = false;
      if (set.has(key)) {
        set.delete(key);
      } else {
        set.add(key);
        ignored = true;
      }
      saveIgnoredLsKeysSet(set);
      if (pc.selectedKeys instanceof Set) pc.selectedKeys.delete(key);
      uiCtx.renderPreviewModal();
      notify('info', ignored ? `已忽略「${name}」（可在「已忽略」分类中恢复）` : `已取消忽略「${name}」`);
      return true;
    }
    if (action === 'storage-ls-batch-ignore' && state.previewCtx?.type === 'localStorageManager') {
      const pc = state.previewCtx;
      const keys = Array.from(pc.selectedKeys || []);
      if (keys.length === 0) { notify('warning', '请先勾选要忽略的条目'); return true; }
      const set = getIgnoredLsKeysSet();
      keys.forEach((k) => set.add(k));
      saveIgnoredLsKeysSet(set);
      pc.selectedKeys.clear();
      pc.batchMode = false;
      uiCtx.renderPreviewModal();
      notify('success', `已批量忽略 ${keys.length} 项本地存储记录`);
      return true;
    }
    if (action === 'storage-ls-batch-unignore' && state.previewCtx?.type === 'localStorageManager') {
      const pc = state.previewCtx;
      const keys = Array.from(pc.selectedKeys || []);
      if (keys.length === 0) { notify('warning', '请先勾选要取消忽略的条目'); return true; }
      const set = getIgnoredLsKeysSet();
      keys.forEach((k) => set.delete(k));
      saveIgnoredLsKeysSet(set);
      pc.selectedKeys.clear();
      pc.batchMode = false;
      uiCtx.renderPreviewModal();
      notify('success', `已批量取消忽略 ${keys.length} 项本地存储记录`);
      return true;
    }
    if (action === 'storage-ls-preview' && state.previewCtx?.type === 'localStorageManager') {
      const key = actionEl.getAttribute('data-ls-key') || '';
      const friendlyName = actionEl.getAttribute('data-ls-name') || key;
      if (!key) return true;
      state.selectPopup = { type: 'lsValuePreview', key, friendlyName };
      uiCtx.renderSelectPopup();
      return true;
    }
    if (action === 'storage-ls-delete' && state.previewCtx?.type === 'localStorageManager') {
      const key = actionEl.getAttribute('data-ls-key') || '';
      const name = actionEl.getAttribute('data-ls-name') || key;
      const safety = actionEl.getAttribute('data-ls-safety') || 'caution';
      if (!key) return true;
      confirmBySetting('deleteData', {
        title: '清除本地存储确认',
        message: safety === 'safe'
          ? `确定要清除「${name}」吗？该项为可安全清理的缓存或草稿数据。`
          : `⚠️ 注意：「${name}」可能包含酒馆或其他扩展的设置/状态，清除后可能导致对应配置重置。确定仍要清除吗？`,
        confirmText: '确认清除',
        confirmClass: 'danger',
        onConfirm: () => {
          const freed = deleteLocalStorageKey(key);
          uiCtx.renderPreviewModal();
          if (state.modal?.type === 'storageManager') uiCtx.renderModal();
          notify('success', `已清除「${name}」（释放 ${formatByteSize(freed)}）`);
        },
      });
      return true;
    }
    if (action === 'storage-ls-clean-safe' && state.previewCtx?.type === 'localStorageManager') {
      const diag = getLocalStorageEntriesDiagnostics();
      const ignoredSet = getIgnoredLsKeysSet();
      const safeItems = diag.items.filter((it) => it.safety === 'safe' && !ignoredSet.has(it.key));
      if (safeItems.length === 0) { notify('info', '当前没有可安全清理的建议项'); return true; }
      const safeBytes = safeItems.reduce((sum, it) => sum + it.bytes, 0);
      confirmBySetting('clearAndTrash', {
        title: '一键清理建议项确认',
        message: `确定要清除以下 ${safeItems.length} 项可安全清理的数据吗？预计释放 ${formatByteSize(safeBytes)} 空间（已自动跳过被忽略项，不会影响重要配置）：`,
        details: safeItems.map((it) => `${it.friendlyName} (${formatByteSize(it.bytes)})`),
        confirmText: '确认清理',
        confirmClass: 'warn',
        onConfirm: () => {
          const res = cleanSafeLocalStorageKeys(safeItems.map((it) => it.key));
          uiCtx.renderPreviewModal();
          if (state.modal?.type === 'storageManager') uiCtx.renderModal();
          notify('success', `已清理 ${res.count} 项建议数据，释放 ${formatByteSize(res.freedBytes)}`);
        },
      });
      return true;
    }
    if (action === 'storage-clear-logs') {
      confirmBySetting('clearCacheAndLogs', {
        title: '清空运行日志确认',
        message: '确定要清空当前会话的运行日志显示缓冲吗？（后端按天存档不受影响）',
        confirmText: '确认清空',
        confirmClass: 'warn',
        onConfirm: () => {
          clearDevLogs();
          uiCtx.renderModal();
          notify('info', '运行日志已清空', { skipLog: true });
        },
      });
      return true;
    }
    if (action === 'storage-del-extra-book') {
      const bookName = actionEl.getAttribute('data-book-name');
      if (bookName && state.extraLoadedBooks && Object.prototype.hasOwnProperty.call(state.extraLoadedBooks, bookName)) {
        confirmBySetting('clearCacheAndLogs', {
          title: '移除缓存索引确认',
          message: `确定要移除未绑定世界书「${bookName}」的临时加载索引吗？`,
          confirmText: '确认移除',
          confirmClass: 'warn',
          onConfirm: () => {
            delete state.extraLoadedBooks[bookName];
            uiCtx.renderModal();
            notify('info', `已移除未绑定世界书缓存「${bookName}」`);
          },
        });
      }
      return true;
    }
    if (action === 'storage-clear-extra-books') {
      confirmBySetting('clearCacheAndLogs', {
        title: '清空缓存索引确认',
        message: '确定要清空全部已临时加载的未绑定世界书索引吗？',
        confirmText: '确认清空',
        confirmClass: 'warn',
        onConfirm: () => {
          state.extraLoadedBooks = {};
          uiCtx.renderModal();
          notify('info', '已清空未绑定世界书缓存索引');
        },
      });
      return true;
    }
    if (action === 'storage-clear-ai-draft') {
      const dk = actionEl.getAttribute('data-draft-key');
      if (!dk) return true;
      confirmBySetting('discardDraft', {
        title: '清除 AI 编辑草稿确认',
        message: `确定要清除「${dk}」的 AI 编辑指令与勾选草稿吗？`,
        confirmText: '确认清除',
        onConfirm: () => {
          if (clearAiEditDraftItem(dk)) {
            uiCtx.renderModal();
            notify('info', '已清除该条目的 AI 编辑草稿');
          }
        },
      });
      return true;
    }
    if (action === 'storage-clear-ai-drafts-all') {
      confirmBySetting('discardDraft', {
        title: '清空 AI 编辑草稿确认',
        message: '确定要清空所有预设与世界书的 AI 编辑指令及勾选草稿吗？',
        confirmText: '确认清空',
        onConfirm: () => {
          const cnt = clearAllAiEditDrafts();
          uiCtx.renderModal();
          notify('info', `已清空 ${cnt} 项 AI 编辑草稿`);
        },
      });
      return true;
    }
    if (action === 'storage-clear-ai-tpls') {
      confirmBySetting('clearAndTrash', {
        title: '清空 AI 指令模板确认',
        message: '确定要清空所有 AI 编辑常用指令模板吗？',
        confirmText: '确认清空',
        onConfirm: () => {
          const cnt = clearAiInstructionTemplates();
          uiCtx.renderModal();
          notify('info', `已清空 ${cnt} 条 AI 指令模板`);
        },
      });
      return true;
    }
    if (action === 'storage-del-ai-tpl') {
      const tid = actionEl.getAttribute('data-tpl-id');
      if (!tid) return true;
      const tpl = (state.store?.extensions?.aiInstructionTemplates || []).find((t, idx) => String(t?.id || `idx:${idx}`) === tid);
      confirmBySetting('deleteData', {
        title: '删除 AI 指令模板确认',
        message: `确定要删除 AI 指令模板「${tpl?.name || tid}」吗？`,
        confirmText: '确认删除',
        onConfirm: () => {
          if (deleteAiInstructionTemplate(tid)) {
            uiCtx.renderModal();
            notify('info', `已删除 AI 指令模板「${tpl?.name || tid}」`);
          }
        },
      });
      return true;
    }
    if (action === 'storage-clear-quick-tpls') {
      confirmBySetting('clearAndTrash', {
        title: '清空快捷插入模板确认',
        message: '确定要清空所有「我的模板」快捷插入自定义模板吗？',
        confirmText: '确认清空',
        onConfirm: () => {
          const cnt = clearQuickTemplates();
          uiCtx.renderModal();
          notify('info', `已清空 ${cnt} 条快捷插入模板`);
        },
      });
      return true;
    }
    if (action === 'storage-del-quick-tpl') {
      const tid = actionEl.getAttribute('data-tpl-id');
      if (!tid) return true;
      const tpl = (state.store?.extensions?.quickTemplates || []).find((t, idx) => String(t?.id || `idx:${idx}`) === tid);
      confirmBySetting('deleteData', {
        title: '删除快捷插入模板确认',
        message: `确定要删除快捷插入模板「${tpl?.name || tid}」吗？`,
        confirmText: '确认删除',
        onConfirm: () => {
          if (deleteQuickTemplate(tid)) {
            uiCtx.renderModal();
            notify('info', `已删除快捷插入模板「${tpl?.name || tid}」`);
          }
        },
      });
      return true;
    }
    if (action === 'storage-clear-ignored-var') {
      const pk = actionEl.getAttribute('data-preset-key');
      if (!pk) return true;
      confirmBySetting('clearCacheAndLogs', {
        title: '清除变量忽略记录确认',
        message: `确定要清除预设「${pk}」的变量检测忽略记录吗？`,
        confirmText: '确认清除',
        confirmClass: 'warn',
        onConfirm: () => {
          if (clearIgnoredPresetVarsItem(pk)) {
            uiCtx.renderModal();
            notify('info', `已清除预设「${pk}」的变量忽略记录`);
          }
        },
      });
      return true;
    }
    if (action === 'storage-clear-ignored-vars-all') {
      confirmBySetting('clearCacheAndLogs', {
        title: '清空变量忽略记录确认',
        message: '确定要清空所有预设的变量初始化检测忽略记录吗？',
        confirmText: '确认清空',
        onConfirm: () => {
          const cnt = clearAllIgnoredPresetVars();
          uiCtx.renderModal();
          notify('info', `已清空 ${cnt} 个预设的变量忽略记录`);
        },
      });
      return true;
    }
    if (action === 'storage-clear-favorites') {
      confirmBySetting('clearAndTrash', {
        title: '清空收藏夹确认',
        message: '确定要删除酒馆后端保存的全部收藏内容与文件夹吗？此操作不可撤销。',
        confirmText: '确认清空',
        onConfirm: () => {
          clearAllFavorites().then((cnt) => {
            uiCtx.renderModal();
            notify('info', `已清空 ${cnt} 条收藏记录`);
          }).catch((err) => { logError('清空收藏夹失败', err); notify('error', err.message || String(err)); });
        },
      });
      return true;
    }
    if (action === 'storage-clear-notes') {
      confirmBySetting('clearAndTrash', {
        title: '清空聊天笔记确认',
        message: '确定要删除酒馆后端保存的全部聊天笔记、文件夹与分类吗？此操作不可撤销。',
        confirmText: '确认清空',
        onConfirm: () => {
          clearAllNotes().then((cnt) => {
            uiCtx.renderModal();
            notify('info', `已清空 ${cnt} 条聊天笔记`);
          }).catch((err) => { logError('清空聊天笔记失败', err); notify('error', err.message || String(err)); });
        },
      });
      return true;
    }
    if (action === 'storage-clear-api-secrets') {
      confirmBySetting('clearAndTrash', {
        title: '清空插件 API 密钥确认',
        message: '确定要删除酒馆后端保存的 taverndeck_api_secrets.json 密钥文件，并同时清空当前会话密钥与主密码锁定吗？此操作不可撤销（API 名称与 URL 会保留）。',
        confirmText: '确认清空',
        confirmClass: 'danger',
        onConfirm: () => {
          resetAllApiSecrets().then(() => {
            uiCtx.renderModal();
            if (state.previewCtx) uiCtx.renderPreviewModal();
            notify('info', '已清空插件 API 密钥文件与主密码');
          }).catch((err) => { logError('清空插件 API 密钥失败', err); notify('error', err.message || String(err)); });
        },
      });
      return true;
    }

    if (action === 'open-logs') { state.modal = { type: 'logs', tab: 'td', filter: 'ALL' }; uiCtx.renderModal(); return true; }
    if (action === 'logs-set-tab' && state.modal?.type === 'logs') {
      state.modal.tab = actionEl.getAttribute('data-tab') === 'host' ? 'host' : 'td';
      uiCtx.renderModal();
      return true;
    }
    if (action === 'logs-toggle-host-capture' && state.modal?.type === 'logs') {
      const next = !(state.store?.settings?.captureHostLogs !== false);
      state.store.settings.captureHostLogs = next;
      saveStore(state.store);
      setHostLogCaptureEnabled(next);
      uiCtx.renderModal();
      notify('info', next ? '已开启酒馆前端日志监控' : '已暂停酒馆前端日志监控');
      return true;
    }
    if (action === 'logs-set-filter' && state.modal?.type === 'logs') { state.modal.filter = actionEl.getAttribute('data-filter') || 'ALL'; uiCtx.renderModal(); return true; }
    if (action === 'logs-refresh' && state.modal?.type === 'logs') { uiCtx.renderModal(); return true; }
    if (action === 'logs-clear' && state.modal?.type === 'logs') {
      const isHost = state.modal.tab === 'host';
      confirmBySetting('clearCacheAndLogs', {
        title: isHost ? '清空酒馆/扩展日志确认' : '清空运行日志确认',
        message: isHost ? '确定要清空当前缓冲的酒馆/扩展前端日志吗？' : '确定要清空当前运行日志界面显示吗？（后端按天存档不受影响）',
        confirmText: '确认清空',
        confirmClass: 'warn',
        onConfirm: () => {
          if (isHost) clearHostLogs();
          else clearDevLogs();
          uiCtx.renderModal();
        },
      });
      return true;
    }
    if (action === 'logs-copy' && state.modal?.type === 'logs') {
      const isHost = state.modal.tab === 'host';
      const txt = isHost ? formatHostLogsReport(state.modal.filter || 'ALL') : formatLogsReport(state.modal.filter || 'ALL');
      copyToClipboard(txt).then(() => notify('success', '日志已复制到剪贴板')).catch((err) => { logError('复制日志失败', err); notify('error', '复制失败'); });
      return true;
    }
    if (action === 'logs-copy-one' && state.modal?.type === 'logs') {
      const isHost = state.modal.tab === 'host';
      const list = isHost ? getHostLogs(state.modal.filter || 'ALL') : getDevLogs(state.modal.filter || 'ALL');
      const item = list[Number(actionEl.getAttribute('data-lidx'))];
      if (!item) return true;
      const txt = isHost ? formatSingleHostLogReport(item) : formatSingleLogReport(item);
      copyToClipboard(txt).then(() => notify('success', '该条日志已复制')).catch((err) => { logError('复制单条日志失败', err); notify('error', '复制失败'); });
      return true;
    }
    if (action === 'logs-export' && state.modal?.type === 'logs') {
      const isHost = state.modal.tab === 'host';
      const filter = state.modal.filter || 'ALL';
      const txt = isHost ? formatHostLogsReport(filter) : formatLogsReport(filter);
      const fname = `${isHost ? 'SillyTavern-host-logs' : 'TavernDeck-logs'}-${new Date().toISOString().slice(0, 10)}.txt`;
      downloadTextFile(txt, fname);
      notify('success', '已导出运行日志 (.txt)');
      return true;
    }

    if (action === 'open-io-center') {
      const pool = ensureSchemesPool();
      state.modal = { type: 'ioCenter', selectedSchemeIds: new Set(pool.map((s) => s.id)), expSnapshots: true, expSettings: true, rawText: '', importPreview: null, impSchemes: true, impSnapshots: true, impSettings: true, impMode: 'merge' };
      uiCtx.renderModal();
      return true;
    }
    if (action === 'toggle-io-scheme' && state.modal?.type === 'ioCenter') {
      const sid = actionEl.getAttribute('data-scheme-id'), set = state.modal.selectedSchemeIds;
      if (set.has(sid)) set.delete(sid); else set.add(sid);
      actionEl.classList.toggle('on', set.has(sid));
      return true;
    }
    if (action === 'toggle-io-exp-opt' && state.modal?.type === 'ioCenter') { const k = actionEl.getAttribute('data-key'); state.modal[k] = !state.modal[k]; actionEl.classList.toggle('on', !!state.modal[k]); return true; }
    if (action === 'export-all-json') {
      withBtnLoading(actionEl, () => exportStoreData({ includeAll: true }).then((payload) => {
        downloadJsonFile(payload, `TavernDeck-全量备份-${new Date().toISOString().slice(0, 10)}.json`);
        notify('success', '已导出全量配置备份');
      }).catch((err) => { logError('导出全部配置失败', err); notify('error', err.message || String(err)); }), '导出中...');
      return true;
    }
    if (action === 'export-partial-json' && state.modal?.type === 'ioCenter') {
      const ids = Array.from(state.modal.selectedSchemeIds);
      if (ids.length === 0 && !state.modal.expSnapshots && !state.modal.expSettings) { notify('warning', '请至少勾选一项要导出的内容'); return true; }
      withBtnLoading(actionEl, () => exportStoreData({ schemeIds: ids, includeSnapshots: !!state.modal.expSnapshots, includeSettings: !!state.modal.expSettings }).then((payload) => {
        downloadJsonFile(payload, `TavernDeck-局部备份-${new Date().toISOString().slice(0, 10)}.json`);
        notify('success', '已导出局部配置备份');
      }).catch((err) => { logError('导出局部配置失败', err); notify('error', err.message || String(err)); }), '导出中...');
      return true;
    }
    if (action === 'trigger-io-file' && state.modal?.type === 'ioCenter') { modalLayerEl?.querySelector('#td-io-file-input')?.click(); return true; }
    if (action === 'parse-io-text' && state.modal?.type === 'ioCenter') {
      const ta = modalLayerEl?.querySelector('#td-io-text-input'), txt = ta ? ta.value : state.modal.rawText;
      state.modal.rawText = txt;
      try {
        const parsed = JSON.parse(txt);
        if (!parsed || parsed.app !== APP_NAME) throw new Error('非 TavernDeck 备份格式');
        state.modal.importPreview = parsed; state.modal.impSchemes = Array.isArray(parsed.schemes);
        state.modal.impSnapshots = Array.isArray(parsed.snapshots); state.modal.impSettings = !!parsed.settings;
        uiCtx.renderModal();
      } catch (err) { logWarn('解析导入文本失败', err); notify('error', `JSON 解析失败: ${err.message || err}`); }
      return true;
    }
    if (action === 'toggle-io-imp-opt' && state.modal?.type === 'ioCenter') { const k = actionEl.getAttribute('data-key'); state.modal[k] = !state.modal[k]; actionEl.classList.toggle('on', !!state.modal[k]); return true; }
    if (action === 'set-io-imp-mode' && state.modal?.type === 'ioCenter') { state.modal.impMode = actionEl.getAttribute('data-mode') === 'overwrite' ? 'overwrite' : 'merge'; uiCtx.renderModal(); return true; }
    if (action === 'confirm-io-import' && state.modal?.type === 'ioCenter') {
      const m = state.modal; if (!m.importPreview) return true;
      confirmBySetting('saveAndApply', {
        title: '确认导入配置', message: `将以「${m.impMode === 'overwrite' ? '覆盖模式' : '合并模式'}」导入所选配置数据，是否继续？`,
        confirmText: '确认导入', confirmClass: m.impMode === 'overwrite' ? 'danger' : 'primary',
        onConfirm: () => {
          withBtnLoading(actionEl, () => importStoreData(m.importPreview, { mode: m.impMode, importSchemes: !!m.impSchemes, importSnapshots: !!m.impSnapshots, importSettings: !!m.impSettings })
            .then(() => {
              state.modal = null; uiCtx.renderModal(); uiCtx.renderOrb(); uiCtx.syncExtensionButton(); uiCtx.syncTopBarUI(); syncNativePresetCollapse(); syncNativeToastHook(); uiCtx.renderMain(); notify('success', '配置导入成功');
            }), '导入中...')
            .catch((err) => { logError('执行导入配置失败', err); notify('error', `导入失败: ${err.message || err}`); });
        },
      });
      return true;
    }

    return false;
  },

  handleInput(e) {
    const target = e.target;
    if (!target) return false;
    if (target.id === 'td-io-text-input' && state.modal?.type === 'ioCenter') {
      state.modal.rawText = target.value;
      return true;
    }
    if (target.id === 'td-ls-search' && state.previewCtx?.type === 'localStorageManager') {
      state.previewCtx.query = target.value;
      scheduleLsPreviewRender();
      return true;
    }
    return false;
  },

  handleChange(e) {
    const target = e.target;
    if (!target) return false;
    if (target.id === 'td-io-file-input' && state.modal?.type === 'ioCenter') {
      const file = target.files?.[0];
      target.value = '';
      if (!file) return true;
      const pickBtn = uiCtx.getModalLayer()?.querySelector("[data-action='trigger-io-file']");
      withBtnLoading(pickBtn, async () => {
        const txt = await file.text();
        state.modal.rawText = txt;
        const parsed = JSON.parse(txt);
        if (!parsed || parsed.app !== APP_NAME) throw new Error('非 TavernDeck 备份文件');
        state.modal.importPreview = parsed; state.modal.impSchemes = Array.isArray(parsed.schemes);
        state.modal.impSnapshots = Array.isArray(parsed.snapshots); state.modal.impSettings = !!parsed.settings;
        uiCtx.renderModal();
      }, '读取中...').catch((err) => { logError('读取导入文件失败', err); notify('error', `读取文件失败: ${err.message || err}`); });
      return true;
    }
    return false;
  },
};
