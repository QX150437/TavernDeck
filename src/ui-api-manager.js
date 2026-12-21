import { escapeHtml, notify, logError } from './utils.js';
import { state, saveStore } from './store.js';
import { fetchModelsForApiTarget } from './ai-preset-edit.js';
import {
  NATIVE_SECRET_SLOTS,
  getConnectionProfilesSafe,
  getProxyPresetsSafe,
  getCurrentHostApiSummary,
  getApiTargetLabel,
  switchConnectionProfileSafe,
  openNativeApiSettingsDrawer,
  readNativeSecretsState,
  writeNativeSecretSafe,
  deleteNativeSecretSafe,
  testApiTargetConnection,
} from './api-manager.js';
import { ICONS, uiCtx, openConfirm, withBtnLoading } from './ui-common.js';

function getAiEditCfg() {
  state.store.settings.aiEditConfig = state.store.settings.aiEditConfig || {
    proxyPreset: '',
    jailbreakPreset: '',
    model: '',
  };
  return state.store.settings.aiEditConfig;
}

function setDefaultAiEditTarget(targetVal) {
  const cfg = getAiEditCfg();
  cfg.proxyPreset = targetVal || '';
  state.aiFetchedModels = [];
  saveStore(state.store);
}

function renderProfilesTabHtml(m) {
  const profiles = getConnectionProfilesSafe();
  const proxies = getProxyPresetsSafe();
  const host = getCurrentHostApiSummary();
  const aiCfg = getAiEditCfg();
  const curAiTarget = aiCfg.proxyPreset || '';
  const q = (m.query || '').trim().toLowerCase();

  const filteredProfiles = profiles.filter((p) => !q
    || p.name.toLowerCase().includes(q)
    || p.api.toLowerCase().includes(q)
    || p.model.toLowerCase().includes(q));
  const filteredProxies = proxies.filter((px) => !q
    || px.name.toLowerCase().includes(q)
    || px.url.toLowerCase().includes(q));

  const profileRows = filteredProfiles.map((p) => {
    const isAiDefault = curAiTarget === p.value;
    const testRes = m.testResults?.[p.value];
    return `
      <div class='td-mgr-row ${p.isActive || isAiDefault ? 'is-active' : ''}'>
        <div class='td-mgr-row-head is-wrap-head'>
          <div class='td-mgr-row-left' style='flex-wrap:wrap;gap:4px;align-items:center;'>
            ${p.isActive ? "<span class='td-mode-tag ok'>酒馆当前</span>" : ''}
            ${isAiDefault ? "<span class='td-mode-tag multi'>AI编辑默认</span>" : ''}
            <span class='td-mgr-row-title is-wrap' style='flex:1 1 110px;'>${escapeHtml(p.name)}</span>
          </div>
          ${p.api ? `<span class='td-src-badge'>${escapeHtml(p.api)}</span>` : ''}
        </div>
        ${(p.model || p.proxy || p.apiUrl) ? `
          <div class='td-mgr-row-sub'>
            ${p.model ? `<span>模型: ${escapeHtml(p.model)}</span>` : ''}
            ${p.proxy ? `<span>代理: ${escapeHtml(p.proxy)}</span>` : ''}
            ${p.apiUrl ? `<span style='word-break:break-all;'>${escapeHtml(p.apiUrl)}</span>` : ''}
          </div>` : ''}
        ${testRes ? `<div style='font-size:11.5px;color:${testRes.ok ? 'var(--td-success)' : 'var(--td-danger)'};'>${testRes.ok ? `✓ 连通正常 · ${testRes.latencyMs}ms · ${escapeHtml(testRes.replyPreview)}` : `✕ 测试失败: ${escapeHtml(testRes.error)}`}</div>` : ''}
        <div class='td-mgr-row-actions'>
          ${!p.isActive ? `<button type='button' class='td-btn sm primary' data-action='apim-switch-profile' data-id='${escapeHtml(p.id)}'>${ICONS.play} 切换</button>` : ''}
          <button type='button' class='td-btn sm ${isAiDefault ? 'warn' : ''}' data-action='apim-set-ai-target' data-target='${escapeHtml(p.value)}'>${isAiDefault ? '取消AI默认' : '设为AI默认'}</button>
          <button type='button' class='td-btn sm' data-action='apim-test-target' data-target='${escapeHtml(p.value)}'>测试</button>
          <button type='button' class='td-btn sm' data-action='apim-fetch-models' data-target='${escapeHtml(p.value)}'>拉取模型</button>
        </div>
      </div>`;
  }).join('');

  const proxyRows = filteredProxies.map((px) => {
    const isAiDefault = curAiTarget === px.value;
    const testRes = m.testResults?.[px.value];
    return `
      <div class='td-mgr-row ${px.isActive || isAiDefault ? 'is-active' : ''}'>
        <div class='td-mgr-row-head is-wrap-head'>
          <div class='td-mgr-row-left' style='flex-wrap:wrap;gap:4px;align-items:center;'>
            ${px.isActive ? "<span class='td-mode-tag ok'>酒馆当前</span>" : ''}
            ${isAiDefault ? "<span class='td-mode-tag multi'>AI编辑默认</span>" : ''}
            <span class='td-mgr-row-title is-wrap' style='flex:1 1 110px;'>${escapeHtml(px.name)}</span>
          </div>
          <span class='td-src-badge'>${px.hasPassword ? '已设密码' : '无密码'}</span>
        </div>
        ${px.url ? `<div class='td-mgr-row-sub' style='word-break:break-all;'>${escapeHtml(px.url)}</div>` : ''}
        ${testRes ? `<div style='font-size:11.5px;color:${testRes.ok ? 'var(--td-success)' : 'var(--td-danger)'};'>${testRes.ok ? `✓ 连通正常 · ${testRes.latencyMs}ms · ${escapeHtml(testRes.replyPreview)}` : `✕ 测试失败: ${escapeHtml(testRes.error)}`}</div>` : ''}
        <div class='td-mgr-row-actions'>
          <button type='button' class='td-btn sm ${isAiDefault ? 'warn' : ''}' data-action='apim-set-ai-target' data-target='${escapeHtml(px.value)}'>${isAiDefault ? '取消AI默认' : '设为AI默认'}</button>
          <button type='button' class='td-btn sm' data-action='apim-test-target' data-target='${escapeHtml(px.value)}'>测试</button>
          <button type='button' class='td-btn sm' data-action='apim-fetch-models' data-target='${escapeHtml(px.value)}'>拉取模型</button>
        </div>
      </div>`;
  }).join('');

  const curTestRes = m.testResults?.[''];
  return `
    <div class='td-storage-card' style='padding:9px 11px;gap:6px;'>
      <div class='td-storage-card-head' style='font-size:12.5px;'>
        <span>当前酒馆连接：${escapeHtml(host.activeProfileName || host.source)}</span>
        <span class='td-mode-tag ok'>零明文托管</span>
      </div>
      <div class='td-mgr-row-sub'>
        <span>模型: ${escapeHtml(host.model)}</span>
        <span>· AI 编辑默认: ${escapeHtml(getApiTargetLabel(curAiTarget))}</span>
      </div>
      ${curTestRes ? `<div style='font-size:11.5px;color:${curTestRes.ok ? 'var(--td-success)' : 'var(--td-danger)'};'>${curTestRes.ok ? `✓ 当前连接正常 · ${curTestRes.latencyMs}ms · ${escapeHtml(curTestRes.replyPreview)}` : `✕ 测试失败: ${escapeHtml(curTestRes.error)}`}</div>` : ''}
      <div class='td-mgr-row-actions'>
        <button type='button' class='td-btn sm' data-action='apim-test-target' data-target=''>测试当前连接</button>
        ${curAiTarget ? `<button type='button' class='td-btn sm' data-action='apim-set-ai-target' data-target=''>AI默认改回跟随酒馆</button>` : ''}
        <button type='button' class='td-btn sm' data-action='apim-open-native-ui'>打开酒馆 API 设置</button>
      </div>
    </div>
    <input class='td-input' id='td-apim-search' type='text' placeholder='筛选连接配置或代理预设...' value='${escapeHtml(m.query || '')}' style='height:32px;font-size:12.5px;' />
    <div class='td-picker-list td-scroll'>
      <div class='td-scope-head'><span>连接配置 (${filteredProfiles.length})</span></div>
      ${profileRows || "<div class='td-group-empty'>未找到连接配置，可在酒馆原生「API 连接」中创建</div>"}
      <div class='td-scope-head'><span>代理预设 (${filteredProxies.length})</span></div>
      ${proxyRows || "<div class='td-group-empty'>未找到代理预设</div>"}
    </div>`;
}

function renderSecretsTabHtml(m) {
  const sec = m.secrets || { loading: false, supported: null, state: {} };
  const rows = NATIVE_SECRET_SLOTS.map((slot) => {
    const rawVal = sec.state?.[slot.key];
    const configured = !!rawVal;
    const maskedHint = typeof rawVal === 'string' && rawVal.trim() ? rawVal.trim() : (configured ? '已配置' : '未配置');
    return `
      <div class='td-storage-row'>
        <div class='td-storage-info'>
          <div class='td-storage-head-row'>
            <span class='td-storage-title'>${escapeHtml(slot.label)}</span>
            <span class='td-mode-tag ${configured ? 'ok' : 'is-ignored'}'>${configured ? escapeHtml(maskedHint) : '未配置'}</span>
          </div>
          <div class='td-storage-sub' style='font-family:ui-monospace,monospace;'>${escapeHtml(slot.key)}</div>
        </div>
        <div class='td-storage-actions'>
          <button type='button' class='td-btn sm primary' data-action='apim-pick-secret' data-key='${escapeHtml(slot.key)}'>${configured ? '更新' : '设置'}</button>
          ${configured ? `<button type='button' class='td-btn sm danger' data-action='apim-del-secret' data-key='${escapeHtml(slot.key)}' data-label='${escapeHtml(slot.label)}'>删除</button>` : ''}
        </div>
      </div>`;
  }).join('');

  return `
    <div class='td-attr-warn-banner' style='font-weight:500;'>
      密钥直接提交至酒馆后端原生 Secrets 接口保管，本插件不写入全局变量、localStorage 或导出备份。提交后输入框立即清空。
    </div>
    <div class='td-storage-card' style='padding:9px 11px;gap:7px;'>
      <div class='td-field' style='gap:4px;'>
        <label class='td-label'>1. 选择原生密钥槽位</label>
        <select class='td-select' id='td-apim-secret-key' style='height:34px;font-size:12.5px;'>
          ${NATIVE_SECRET_SLOTS.map((s) => `<option value='${escapeHtml(s.key)}' ${m.selectedSecretKey === s.key ? 'selected' : ''}>${escapeHtml(s.label)} (${escapeHtml(s.key)})</option>`).join('')}
        </select>
      </div>
      <div class='td-field' style='gap:4px;'>
        <label class='td-label'>2. 输入 API Key（仅直传酒馆后端，不留存）</label>
        <div style='display:flex;gap:6px;align-items:center;'>
          <input class='td-input' id='td-apim-secret-val' type='password' autocomplete='off' autocapitalize='off' spellcheck='false' placeholder='sk-...' style='flex:1;height:34px;font-size:13px;' />
          <button type='button' class='td-btn sm primary' data-action='apim-write-secret' style='height:34px;flex-shrink:0;'>${ICONS.save} 写入</button>
        </div>
      </div>
    </div>
    <div class='td-picker-list td-scroll'>
      ${sec.loading
        ? "<div class='td-group-empty'>正在读取酒馆原生 Secrets 状态...</div>"
        : (sec.supported === false
          ? "<div class='td-group-empty'>当前酒馆版本暂不支持直接读取 /api/secrets/read 状态（仍可直接写入或打开酒馆原生 API 设置管理）</div>"
          : rows)}
    </div>`;
}

function loadSecretsAsync(m) {
  m.secrets = Object.assign({}, m.secrets || {}, { loading: true });
  readNativeSecretsState().then((res) => {
    if (state.modal?.type === 'apiManager') {
      state.modal.secrets = { loading: false, supported: res.supported, state: res.state };
      uiCtx.renderModal();
    }
  });
}

export const apiManagerUiModule = {
  renderModal(m, modalLayerEl) {
    if (m.type !== 'apiManager') return false;
    const tab = m.tab === 'secrets' ? 'secrets' : 'profiles';
    const profilesCount = getConnectionProfilesSafe().length;
    const proxiesCount = getProxyPresetsSafe().length;

    modalLayerEl.innerHTML = `
      <div class='td-modal td-modal-tall'>
        <div class='td-modal-head'>
          <div class='td-modal-title'>${ICONS.sliders} API 配置管理</div>
          <div class='td-modal-head-actions'>
            <button type='button' class='td-icon-btn' data-action='apim-refresh' title='刷新状态'>${ICONS.refresh}</button>
            <button type='button' class='td-icon-btn' data-action='open-help' data-help-key='apiManager' title='功能说明'>${ICONS.help}</button>
            <button type='button' class='td-icon-btn' data-action='close-modal'>${ICONS.close}</button>
          </div>
        </div>
        <div class='td-modal-body td-picker-body' style='gap:7px;'>
          <div class='td-dual-btn-row'>
            <button type='button' class='td-source-tab ${tab === 'profiles' ? 'active' : ''}' data-action='apim-set-tab' data-tab='profiles'>连接与代理 (${profilesCount + proxiesCount})</button>
            <button type='button' class='td-source-tab ${tab === 'secrets' ? 'active' : ''}' data-action='apim-set-tab' data-tab='secrets'>原生密钥 (Secrets)</button>
          </div>
          ${tab === 'secrets' ? renderSecretsTabHtml(m) : renderProfilesTabHtml(m)}
        </div>
        <div class='td-modal-foot'>
          <button type='button' class='td-btn' style='margin-right:auto;' data-action='apim-open-native-ui'>酒馆 API 面板</button>
          <button type='button' class='td-btn primary' data-action='close-modal'>完成</button>
        </div>
      </div>`;
    uiCtx.syncOverlayBounds();
    return true;
  },

  handleClick(e, actionEl, action) {
    if (action === 'open-api-manager') {
      state.modal = {
        type: 'apiManager',
        tab: 'profiles',
        query: '',
        selectedSecretKey: NATIVE_SECRET_SLOTS[0].key,
        testResults: {},
        secrets: { loading: false, supported: null, state: {} },
      };
      uiCtx.renderModal();
      return true;
    }

    if (state.modal?.type !== 'apiManager') return false;
    const m = state.modal;
    const modalLayerEl = uiCtx.getModalLayer();

    if (action === 'apim-set-tab') {
      m.tab = actionEl.getAttribute('data-tab') === 'secrets' ? 'secrets' : 'profiles';
      if (m.tab === 'secrets' && m.secrets?.supported === null && !m.secrets?.loading) {
        loadSecretsAsync(m);
      }
      uiCtx.renderModal();
      return true;
    }

    if (action === 'apim-refresh') {
      if (m.tab === 'secrets') loadSecretsAsync(m);
      uiCtx.renderModal();
      notify('success', '已刷新 API 配置状态');
      return true;
    }

    if (action === 'apim-open-native-ui') {
      const ok = openNativeApiSettingsDrawer();
      if (ok) {
        uiCtx.setPanelOpen(false, true);
        notify('info', '已打开酒馆原生 API 设置面板');
      } else {
        notify('warning', '未找到酒馆原生 API 设置按钮');
      }
      return true;
    }

    if (action === 'apim-switch-profile') {
      const pid = actionEl.getAttribute('data-id') || '';
      withBtnLoading(actionEl, async () => {
        await switchConnectionProfileSafe(pid);
        await new Promise((r) => setTimeout(r, 120));
        if (state.modal?.type === 'apiManager') uiCtx.renderModal();
        notify('success', '已切换酒馆连接配置');
      }, '切换中...').catch((err) => {
        logError('切换连接配置失败', err);
        notify('error', err.message || String(err));
      });
      return true;
    }

    if (action === 'apim-set-ai-target') {
      const targetVal = actionEl.getAttribute('data-target') || '';
      const cur = getAiEditCfg().proxyPreset || '';
      const next = cur === targetVal ? '' : targetVal;
      setDefaultAiEditTarget(next);
      uiCtx.renderModal();
      notify('success', next ? `AI 编辑默认连接已设为「${getApiTargetLabel(next)}」` : 'AI 编辑默认连接已恢复为跟随酒馆');
      return true;
    }

    if (action === 'apim-test-target') {
      const targetVal = actionEl.getAttribute('data-target') || '';
      withBtnLoading(actionEl, async () => {
        try {
          const res = await testApiTargetConnection(targetVal);
          m.testResults[targetVal] = res;
          if (state.modal?.type === 'apiManager') uiCtx.renderModal();
          notify('success', `连通测试成功 (${res.latencyMs}ms)`);
        } catch (err) {
          m.testResults[targetVal] = { ok: false, error: err?.message || String(err) };
          if (state.modal?.type === 'apiManager') uiCtx.renderModal();
          logError('API 连通性测试失败', err);
          notify('error', `测试失败: ${err?.message || err}`);
        }
      }, '测试中...');
      return true;
    }

    if (action === 'apim-fetch-models') {
      const targetVal = actionEl.getAttribute('data-target') || '';
      withBtnLoading(actionEl, async () => {
        const { models, fetchedRemote } = await fetchModelsForApiTarget(targetVal);
        if (models.length === 0) {
          notify('warning', '未获取到可用模型列表');
          return;
        }
        state.aiFetchedModels = models;
        notify('success', `已${fetchedRemote ? '拉取' : '读取'} ${models.length} 个模型（可在 AI 编辑弹窗中选择）`);
      }, '拉取中...').catch((err) => {
        logError('拉取模型列表失败', err);
        notify('error', `拉取失败: ${err?.message || err}`);
      });
      return true;
    }

    if (action === 'apim-pick-secret') {
      m.selectedSecretKey = actionEl.getAttribute('data-key') || NATIVE_SECRET_SLOTS[0].key;
      uiCtx.renderModal();
      modalLayerEl?.querySelector('#td-apim-secret-val')?.focus();
      return true;
    }

    if (action === 'apim-write-secret') {
      const key = modalLayerEl?.querySelector('#td-apim-secret-key')?.value || m.selectedSecretKey;
      const valInp = modalLayerEl?.querySelector('#td-apim-secret-val');
      const rawVal = String(valInp?.value || '').trim();
      if (!rawVal) {
        notify('warning', '请输入要写入的 API Key');
        valInp?.focus();
        return true;
      }
      if (valInp) valInp.value = '';
      withBtnLoading(actionEl, async () => {
        await writeNativeSecretSafe(key, rawVal);
        notify('success', `已安全写入酒馆原生密钥「${key}」`);
        loadSecretsAsync(m);
      }, '写入中...').catch((err) => {
        logError('写入酒馆原生密钥失败', err);
        notify('error', `写入失败: ${err?.message || err}`);
      });
      return true;
    }

    if (action === 'apim-del-secret') {
      const key = actionEl.getAttribute('data-key') || '';
      const label = actionEl.getAttribute('data-label') || key;
      openConfirm({
        title: '删除原生密钥确认',
        message: `确定要从酒馆后端删除密钥「${label} (${key})」吗？`,
        confirmText: '确认删除',
        confirmClass: 'danger',
        onConfirm: () => {
          deleteNativeSecretSafe(key)
            .then(() => {
              notify('info', `已删除原生密钥「${key}」`);
              loadSecretsAsync(m);
            })
            .catch((err) => {
              logError('删除原生密钥失败', err);
              notify('error', `删除失败: ${err?.message || err}`);
            });
        },
      });
      return true;
    }

    return false;
  },

  handleInput(e) {
    if (state.modal?.type !== 'apiManager') return false;
    if (e.target?.id === 'td-apim-search') {
      state.modal.query = e.target.value;
      uiCtx.renderModal();
      return true;
    }
    return false;
  },

  handleChange(e) {
    if (state.modal?.type !== 'apiManager') return false;
    if (e.target?.id === 'td-apim-secret-key') {
      state.modal.selectedSecretKey = e.target.value;
      return true;
    }
    return false;
  },
};
