import {
  APP_NAME, APP_VERSION, escapeHtml, notify, copyToClipboard,
  hasTH, getST, logError,
} from './utils.js';
import {
  state, getStorageDiagnostics, isBackendStorageAvailable,
  readBackendJsonFile, cleanOrphanSnapshotPayloads, repairMissingSnapshotPayloads,
  cleanAutoBackupSnapshots,
} from './store.js';
import { getCustomApiList, isApiSecretsLocked, redactSecrets } from './api-manager.js';
import { getAllTodayChannelStats } from './ai-usage-store.js';
import { getDevLogs } from './dev-tools.js';
import { ICONS, uiCtx, formatByteSize, confirmBySetting, withBtnLoading } from './ui-common.js';

function statusBadge(level) {
  if (level === 'error') return "<span class='td-mode-tag del'>异常</span>";
  if (level === 'warn') return "<span class='td-mode-tag single'>注意</span>";
  return "<span class='td-mode-tag ok'>正常</span>";
}

function walkGroupsCollectStats(groups, byKey, stats) {
  if (!Array.isArray(groups)) return;
  groups.forEach((g) => {
    if (!g || typeof g !== 'object') return;
    stats.groupCount++;
    if (stats.seenGroupIds.has(g.id)) stats.dupGroupIds.push(g.id);
    else stats.seenGroupIds.add(g.id);
    const items = Array.isArray(g.items) ? g.items : [];
    const children = Array.isArray(g.children) ? g.children : [];
    if (items.length === 0 && children.length === 0) stats.emptyGroups++;
    items.forEach((it) => {
      stats.itemCount++;
      const k = it?.key || '';
      if (k && !byKey.has(k)) stats.missingItems++;
    });
    if (children.length > 0) walkGroupsCollectStats(children, byKey, stats);
  });
}

async function runDeepHealthCheck() {
  const results = [];
  const push = (category, level, title, detail, fixAction = '', fixLabel = '') => {
    results.push({ category, level, title, detail, fixAction, fixLabel });
  };

  const diag = getStorageDiagnostics();
  const ls = diag.localStorage;
  const backendOk = isBackendStorageAvailable();

  // 1. 宿主接口与运行环境
  push('环境与接口', hasTH('getPreset') ? 'ok' : 'error', 'TavernHelper 桥接', hasTH('getPreset') ? '已连接，核心读写接口可用' : '未检测到 TavernHelper 核心接口');
  push('环境与接口', getST()?.eventSource ? 'ok' : 'warn', 'SillyTavern 上下文', getST()?.eventSource ? '事件源与酒馆上下文正常' : '未检测到 SillyTavern.eventSource');
  push('环境与接口', backendOk ? 'ok' : 'warn', '酒馆后端文件存储', backendOk ? '可用（快照/收藏/笔记/记忆/账本均支持后端持久化）' : '不可用，部分大数据将降级至 localStorage');
  const cryptoOk = !!(typeof window !== 'undefined' && window.crypto && window.crypto.subtle);
  push('环境与接口', cryptoOk ? 'ok' : 'warn', 'Web Crypto 主密码加密', cryptoOk ? '支持 PBKDF2 + AES-GCM 加密' : '当前环境非 HTTPS/localhost，无法使用主密码加密');

  // 2. 存储与配额
  const lsPct = Math.round((ls.originTotalBytes / ls.quotaEstimateBytes) * 100);
  push(
    '存储空间',
    lsPct >= 85 ? 'error' : (lsPct >= 65 ? 'warn' : 'ok'),
    `localStorage 配额占用 (${lsPct}%)`,
    `总计 ${formatByteSize(ls.originTotalBytes)} / ~5MB（本插件 ${formatByteSize(ls.tdTotalBytes)}，草稿 ${formatByteSize(ls.draftsTotalBytes)}）`,
  );

  // 3. 后端元数据文件实测可读性
  const ext = state.store?.extensions || {};
  const metaChecks = [
    { key: 'favoritesMeta', file: 'taverndeck_favorites.json', label: '收藏夹文件' },
    { key: 'notesMeta', file: 'taverndeck_notes.json', label: '聊天笔记文件' },
    { key: 'companionMeta', file: 'taverndeck_companion_memory.json', label: '陪伴助手记忆文件' },
    { key: 'aiHistoryMeta', file: 'taverndeck_ai_history.json', label: 'AI 调用账本文件' },
    { key: 'apiSecretsMeta', file: 'taverndeck_api_secrets.json', label: 'API 密钥库文件' },
  ];
  for (const mc of metaChecks) {
    const meta = ext[mc.key];
    if (!meta) continue;
    try {
      const doc = await readBackendJsonFile(mc.file, meta.fileName || '', { throwOnError: true });
      if (!doc || typeof doc !== 'object') {
        push('后端文件', 'error', `${mc.label}缺失`, `索引记录了 ${meta.fileName || mc.file}，但后端未读取到有效内容`);
      } else {
        push('后端文件', 'ok', `${mc.label}正常`, `${meta.fileName || mc.file}（${formatByteSize(meta.bytes || 0)}）`);
      }
    } catch (e) {
      push('后端文件', 'error', `${mc.label}读取失败`, String(e?.message || e));
    }
  }

  // 4. 快照完整性
  const qc = diag.quickCounts;
  if (qc.orphanCount > 0) {
    push('快照完整性', 'warn', `存在 ${qc.orphanCount} 条孤儿快照载荷`, '未关联任何快照索引，建议清理释放空间', 'hc-clean-orphans', '清理孤儿');
  }
  if (qc.missingPayloadCount > 0) {
    push('快照完整性', 'error', `存在 ${qc.missingPayloadCount} 条快照缺失载荷`, '索引标记为完整快照但找不到对应数据文件', 'hc-repair-missing', '修复索引');
  }
  if (qc.autoUnpinnedCount > 0) {
    push('快照完整性', 'ok', `未置顶自动备份 (${qc.autoUnpinnedCount} 条)`, '若需释放后端空间可按需清理', 'hc-clean-auto', '清理备份');
  }
  if (qc.orphanCount === 0 && qc.missingPayloadCount === 0) {
    push('快照完整性', 'ok', `快照索引健康（共 ${diag.globalVar.snapshotCount} 条）`, '未发现孤儿载荷或缺失索引');
  }

  // 5. 方案与条目引用
  const gStats = { groupCount: 0, itemCount: 0, emptyGroups: 0, missingItems: 0, dupGroupIds: [], seenGroupIds: new Set() };
  (state.store?.schemes || []).forEach((s) => walkGroupsCollectStats(s.groups, state.catalog?.byKey || new Map(), gStats));
  push(
    '方案结构',
    gStats.dupGroupIds.length > 0 ? 'error' : (gStats.missingItems > 0 ? 'warn' : 'ok'),
    `方案 ${(state.store?.schemes || []).length} 个 · 分组 ${gStats.groupCount} 个 · 引用 ${gStats.itemCount} 项`,
    `空分组 ${gStats.emptyGroups} 个 · 当前目录未匹配引用 ${gStats.missingItems} 项（跨预设条目属正常）${gStats.dupGroupIds.length ? ` · 重复分组ID ${gStats.dupGroupIds.length}` : ''}`,
  );

  // 6. API 与额度健康
  const apis = getCustomApiList();
  const locked = isApiSecretsLocked();
  const badUrls = apis.filter((a) => !/^https?:\/\//i.test(a.baseUrl || ''));
  const noModel = apis.filter((a) => !(a.model || '').trim());
  const overQuotaLabels = [];
  const warnQuotaLabels = [];
  getAllTodayChannelStats().forEach((c) => {
    const cq = c.quota || {};
    const cOver = (cq.dailyCallLimit > 0 && c.calls >= cq.dailyCallLimit)
      || (cq.dailyTokenLimit > 0 && c.tokens >= cq.dailyTokenLimit);
    if (cOver) overQuotaLabels.push(c.label);
    else if (cq.warnPercent > 0 && (
      (cq.dailyCallLimit > 0 && c.calls >= Math.ceil((cq.dailyCallLimit * cq.warnPercent) / 100))
      || (cq.dailyTokenLimit > 0 && c.tokens >= Math.ceil((cq.dailyTokenLimit * cq.warnPercent) / 100))
    )) {
      warnQuotaLabels.push(c.label);
    }
    (c.models || []).forEach((ms) => {
      const mq = ms.quota || {};
      const mOver = (mq.dailyCallLimit > 0 && ms.calls >= mq.dailyCallLimit)
        || (mq.dailyTokenLimit > 0 && ms.tokens >= mq.dailyTokenLimit);
      if (mOver) overQuotaLabels.push(`${c.label}/${ms.displayModel}`);
      else if (mq.warnPercent > 0 && (
        (mq.dailyCallLimit > 0 && ms.calls >= Math.ceil((mq.dailyCallLimit * mq.warnPercent) / 100))
        || (mq.dailyTokenLimit > 0 && ms.tokens >= Math.ceil((mq.dailyTokenLimit * mq.warnPercent) / 100))
      )) {
        warnQuotaLabels.push(`${c.label}/${ms.displayModel}`);
      }
    });
  });
  if (locked) push('API 与额度', 'warn', '后端 API 密钥库已锁定', '使用插件自有 API 前需在 API 管理中输入主密码解锁');
  if (badUrls.length > 0) push('API 与额度', 'error', `${badUrls.length} 个 API 地址格式异常`, badUrls.map((x) => x.name).join('、'));
  if (noModel.length > 0) push('API 与额度', 'warn', `${noModel.length} 个 API 未设默认模型`, noModel.map((x) => x.name).join('、'));
  if (overQuotaLabels.length > 0) push('API 与额度', 'warn', `${overQuotaLabels.length} 项渠道/模型已达额度上限`, overQuotaLabels.join('、'));
  else if (warnQuotaLabels.length > 0) push('API 与额度', 'warn', `${warnQuotaLabels.length} 项渠道/模型已达预警阈值`, warnQuotaLabels.join('、'));
  if (!locked && badUrls.length === 0 && noModel.length === 0 && overQuotaLabels.length === 0 && warnQuotaLabels.length === 0) {
    push('API 与额度', 'ok', `插件 API 健康（${apis.length} 个配置）`, 'URL 格式与渠道/模型额度状态均正常');
  }

  // 7. 近期错误日志
  const errs = getDevLogs('ERR');
  push(
    '运行日志',
    errs.length >= 5 ? 'warn' : 'ok',
    `内存缓冲错误日志 ${errs.length} 条`,
    errs.length > 0 ? `最新：${errs[0].message}` : '近期未捕获插件级错误',
  );

  return { checkedAt: Date.now(), results };
}

function formatHealthReport(ctx) {
  const lines = [`=== ${APP_NAME} ${APP_VERSION} 深度健康诊断报告 ===`];
  (ctx.results || []).forEach((r) => {
    lines.push(`[${r.level.toUpperCase()}][${r.category}] ${r.title} - ${r.detail}`);
  });
  return redactSecrets(lines.join('\n'));
}

export const diagnosticsUiModule = {
  renderPreview(previewLayerEl) {
    const pc = state.previewCtx;
    if (!pc || pc.type !== 'healthCheck') return false;
    const results = Array.isArray(pc.results) ? pc.results : [];
    const errCnt = results.filter((r) => r.level === 'error').length;
    const warnCnt = results.filter((r) => r.level === 'warn').length;
    const okCnt = results.filter((r) => r.level === 'ok').length;

    const rowsHtml = pc.loading
      ? "<div class='td-group-empty'>正在执行深度健康自检，请稍候...</div>"
      : results.map((r) => `
          <div class='td-mgr-row' style='padding:8px 10px;gap:4px;'>
            <div class='td-mgr-row-head is-wrap-head'>
              <div class='td-mgr-row-left' style='gap:6px;flex-wrap:wrap;align-items:center;'>
                ${statusBadge(r.level)}
                <span class='td-src-badge'>${escapeHtml(r.category)}</span>
                <span class='td-mgr-row-title is-wrap' style='font-size:12.5px;'>${escapeHtml(r.title)}</span>
              </div>
              ${r.fixAction ? `<button type='button' class='td-btn xs primary' data-action='${escapeHtml(r.fixAction)}'>${escapeHtml(r.fixLabel)}</button>` : ''}
            </div>
            <div style='font-size:11.5px;color:var(--td-text-muted);line-height:1.45;word-break:break-word;'>${escapeHtml(r.detail)}</div>
          </div>`).join('');

    previewLayerEl.classList.add('is-open');
    previewLayerEl.innerHTML = `
      <div class='td-modal td-modal-tall'>
        <div class='td-modal-head'>
          <div class='td-modal-title'>${ICONS.database} 插件深度健康自检</div>
          <div class='td-modal-head-actions'>
            <button type='button' class='td-icon-btn' data-action='hc-copy-report' title='复制诊断报告'>${ICONS.copy}</button>
            <button type='button' class='td-icon-btn' data-action='hc-rerun' title='重新扫描'>${ICONS.refresh}</button>
            <button type='button' class='td-icon-btn' data-action='close-preview'>${ICONS.close}</button>
          </div>
        </div>
        <div class='td-modal-body td-picker-body' style='gap:8px;'>
          <div class='td-preview-meta'>
            <span class='td-mode-tag ok'>正常 ${okCnt}</span>
            <span class='td-mode-tag single'>注意 ${warnCnt}</span>
            <span class='td-mode-tag del'>异常 ${errCnt}</span>
          </div>
          <div class='td-picker-list td-scroll'>${rowsHtml}</div>
        </div>
        <div class='td-modal-foot'>
          <button type='button' class='td-btn' data-action='hc-rerun'>${ICONS.refresh} 重新自检</button>
          <button type='button' class='td-btn primary' data-action='close-preview'>完成</button>
        </div>
      </div>`;
    uiCtx.syncOverlayBounds();
    return true;
  },

  handleClick(e, actionEl, action) {
    const startCheck = () => {
      state.previewKey = null;
      state.snapshotDetailId = null;
      const ctx = { type: 'healthCheck', loading: true, results: [] };
      state.previewCtx = ctx;
      uiCtx.renderPreviewModal();
      runDeepHealthCheck()
        .then((res) => {
          if (state.previewCtx === ctx) {
            ctx.loading = false;
            ctx.results = res.results;
            uiCtx.renderPreviewModal();
          }
        })
        .catch((err) => {
          logError('健康自检失败', err);
          if (state.previewCtx === ctx) {
            ctx.loading = false;
            ctx.results = [{ category: '系统', level: 'error', title: '自检执行异常', detail: err?.message || String(err) }];
            uiCtx.renderPreviewModal();
          }
        });
    };

    if (action === 'open-health-check' || action === 'hc-rerun') {
      startCheck();
      return true;
    }
    if (action === 'hc-copy-report' && state.previewCtx?.type === 'healthCheck') {
      copyToClipboard(formatHealthReport(state.previewCtx))
        .then(() => notify('success', '诊断报告已复制（已脱敏）'))
        .catch(() => notify('error', '复制失败'));
      return true;
    }
    if (action === 'hc-clean-orphans') {
      const cnt = cleanOrphanSnapshotPayloads();
      notify('success', `已清理 ${cnt} 条孤儿快照载荷`);
      startCheck();
      return true;
    }
    if (action === 'hc-repair-missing') {
      const cnt = repairMissingSnapshotPayloads();
      notify('success', `已修复 ${cnt} 条缺失载荷的快照索引`);
      startCheck();
      return true;
    }
    if (action === 'hc-clean-auto') {
      confirmBySetting('clearAndTrash', {
        title: '清理自动备份确认',
        message: '确定要删除所有未置顶的自动备份快照吗？',
        confirmText: '确认清理',
        onConfirm: () => {
          withBtnLoading(actionEl, () => cleanAutoBackupSnapshots().then((cnt) => {
            notify('success', `已清理 ${cnt} 条自动备份快照`);
            startCheck();
          }));
        },
      });
      return true;
    }
    return false;
  },
};
