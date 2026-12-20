import { escapeHtml, hasTH, callTH, notify, computeLineDiff, readFileTextSafe, logError } from './utils.js';
import { state } from './store.js';
import { refreshAllCatalogs } from './catalog.js';
import { hasUnsavedPresetChanges, saveInUseToPreset, describePresetChanges } from './preset-merge.js';
import {
  PRESET_SYSTEM_IDS, PRESET_SETTING_FIELDS, getPresetSummaryList, getPresetDetail,
  savePresetDetail, createNewPresetSafe, renameSavedPresetSafe, deleteSavedPresetSafe,
  getRawPresetForExport, sanitizePresetForExport, exportPresetFile, importPresetFromJsonText, buildNewPromptEntry,
  getPresetRegexes, savePresetRegexes, buildDefaultPresetRegex,
} from './preset-manager.js';
import {
  ICONS, uiCtx, openConfirm, openPrompt, withBtnLoading, confirmDiscardDirtyModal,
  editHistory, readPreviewSnapshot, updatePreviewHistoryButtons, pushEditSnapshot,
} from './ui-common.js';
import { renderQuickInsertHtml } from './ui-snippets.js';
import { renderSearchableTextareaHtml, bindEditorSearchEvents, setEditorSearchQuery } from './ui-editor-search.js';
import {
  makeEntryDraftKey, renderEntryDraftBannerHtml, clearEntryEditDraft,
  scheduleDetailEditDraftSave, getDetailEditDraftsByKind, getDetailEditDraft, clearDetailEditDraft,
} from './edit-draft.js';
import { createAiEditPreviewCtx } from './ui-ai-assistant.js';
import {
  buildRegexAttrFieldsHtml, readRegexAttrFields, formatRegexAttrTags, openRegexTestPreview,
} from './ui-regex-test.js';

let presetSearchRenderTimer = null;

function schedulePresetRender(renderFn) {
  if (presetSearchRenderTimer) clearTimeout(presetSearchRenderTimer);
  presetSearchRenderTimer = setTimeout(() => {
    presetSearchRenderTimer = null;
    renderFn();
  }, 120);
}

function normalizePresetCompareKey(name) {
  return String(name || '').trim().normalize('NFC').toLowerCase();
}

function suggestUniquePresetName(baseName, existingNormSet) {
  let cand = `${baseName}-副本`;
  let i = 2;
  while (existingNormSet.has(normalizePresetCompareKey(cand))) cand = `${baseName}-副本${i++}`;
  return cand;
}

function handlePresetImportFlow(targetName, rawText, actionBtn) {
  const rawNames = hasTH('getPresetNames') ? (callTH('getPresetNames') || []) : [];
  const existingNames = Array.from(new Set([
    ...rawNames,
    ...(Array.isArray(state.presetNames) ? state.presetNames : []),
  ])).filter((n) => n && n !== 'in_use');
  const existingNormMap = new Map(existingNames.map((n) => [normalizePresetCompareKey(n), n]));
  const existingNormSet = new Set(existingNormMap.keys());
  const matchedExisting = existingNormMap.get(normalizePresetCompareKey(targetName)) || '';

  const doImport = (name) => withBtnLoading(actionBtn, () => {
    const rootEl = uiCtx.getRootEl?.();
    rootEl?.classList.add('is-yielding');
    return importPresetFromJsonText(name, rawText)
      .then(() => refreshAllCatalogs())
      .then(() => {
        uiCtx.renderMain();
        if (state.modal?.type === 'presetManager') uiCtx.renderModal();
      })
      .catch((err) => {
        logError('导入预设失败', err);
        notify('error', `导入预设失败: ${err.message || err}`);
      })
      .finally(() => {
        rootEl?.classList.remove('is-yielding');
      });
  }, '导入中...');

  if (matchedExisting) {
    openConfirm({
      title: '重复导入预设提醒',
      message: `已存在同名预设「${matchedExisting}」，继续覆盖导入将替换现有预设内容。请选择处理方式：`,
      confirmText: '覆盖导入',
      confirmClass: 'danger',
      extraButton: {
        text: '重命名导入',
        className: 'primary',
        onClick: () => {
          openPrompt({
            title: '重命名导入预设',
            message: `预设「${matchedExisting}」已存在，请输入新的预设名称：`,
            placeholder: '请输入新预设名称',
            defaultValue: suggestUniquePresetName(targetName, existingNormSet),
            confirmText: '确认导入',
            onConfirm: (rawName) => {
              const nextName = (rawName || '').trim().replace(/\.json$/i, '');
              if (!nextName || nextName === 'in_use') {
                notify('warning', '请输入有效的预设名称');
                return;
              }
              handlePresetImportFlow(nextName, rawText, actionBtn);
            },
          });
        },
      },
      onConfirm: () => doImport(matchedExisting),
    });
    return;
  }

  doImport(targetName);
}

function syncPresetDetailDirty(m) {
  if (!m || m.type !== 'presetDetail') return false;
  const dataChanged = typeof m.savedSnapshot === 'string' && JSON.stringify(m.data) !== m.savedSnapshot;
  const regexChanged = typeof m.savedRegexSnapshot === 'string' && JSON.stringify(m.regexes || []) !== m.savedRegexSnapshot;
  if (typeof m.savedSnapshot === 'string') {
    m.dirty = dataChanged || regexChanged;
  }
  if (m.dirty) {
    scheduleDetailEditDraftSave('preset', m.presetName, { data: m.data, regexes: m.regexes });
  }
  return !!m.dirty;
}

async function persistPresetDetailChanges(m) {
  const dataChanged = typeof m.savedSnapshot !== 'string' || JSON.stringify(m.data) !== m.savedSnapshot;
  const regexChanged = typeof m.savedRegexSnapshot === 'string' && JSON.stringify(m.regexes || []) !== m.savedRegexSnapshot;
  if (dataChanged || !regexChanged) {
    await savePresetDetail(m.presetName, m.data, true);
  }
  if (regexChanged) {
    await savePresetRegexes(m.presetName, m.regexes || [], true);
    try {
      const refreshed = getPresetDetail(m.presetName);
      if (refreshed?.extensions) m.data.extensions = refreshed.extensions;
    } catch (e) {}
  }
  m.savedSnapshot = JSON.stringify(m.data);
  m.savedRegexSnapshot = JSON.stringify(m.regexes || []);
  m.dirty = false;
  clearDetailEditDraft('preset', m.presetName);
}

export const presetsUiModule = {
  renderSelectPopup(sp, selectLayerEl) {
    if (sp.type !== 'presetExport') return false;
    const res = sanitizePresetForExport(sp.rawPayload, {
      stripApiMeta: !!sp.stripApiMeta,
      stripExtensionVars: !!sp.stripExtensionVars,
      redactTextSecrets: !!sp.redactTextSecrets,
    });
    const autoStripped = res.removedApiFields;
    const allRemoved = [...res.removedApiFields, ...res.removedMetaFields, ...res.removedPrivacyFields];
    const highTextFindings = res.textFindings.filter((f) => f.severity === 'high');
    const warnTextFindings = res.textFindings.filter((f) => f.severity !== 'high');

    const removedSummaryHtml = allRemoved.length > 0
      ? `<details class='td-attr-diff-box'>
           <summary class='td-attr-diff-head'>
             <span>已自动剥离 ${allRemoved.length} 项连接 / 隐私字段（原预设不受影响）</span>
             ${autoStripped.length > 0 ? `<span class='td-mode-tag ok'>高危 ${autoStripped.length}</span>` : ''}
           </summary>
           <div class='td-attr-diff-list'>
             ${allRemoved.map((p) => `<div style='font-size:11.5px;font-family:ui-monospace,monospace;color:var(--td-text-muted);'>• ${escapeHtml(p)}</div>`).join('')}
           </div>
         </details>`
      : `<div class='td-setting-row' style='padding:8px 10px;'>
           <span style='font-size:12px;color:var(--td-success);font-weight:600;'>✓ 未检测到代理网址、API Key 或私有连接配置字段</span>
         </div>`;

    const findingsHtml = res.textFindings.length > 0
      ? `<div class='td-attr-warn-banner' style='display:flex;flex-direction:column;gap:4px;'>
           <div>${highTextFindings.length > 0
             ? `⚠️ 正文/脚本中检测到 ${highTextFindings.length} 处疑似密钥或 Token${sp.redactTextSecrets ? '（导出时将自动替换为 [REDACTED]）' : '（当前未启用自动脱敏，请注意风险！）'}`
             : `ℹ️ 正文/脚本中检测到 ${warnTextFindings.length} 处疑似隐私信息（内网地址/邮箱，请确认是否可公开）`}</div>
           <div style='display:flex;flex-direction:column;gap:2px;font-size:11.5px;font-weight:500;'>
             ${res.textFindings.slice(0, 8).map((f) => `<div>• ${escapeHtml(f.location)} · ${escapeHtml(f.kind)} (${escapeHtml(f.preview)})${f.redacted ? ' → 已脱敏' : ''}</div>`).join('')}
             ${res.textFindings.length > 8 ? `<div>...等共 ${res.textFindings.length} 处</div>` : ''}
           </div>
         </div>`
      : '';

    const jsonPreviewHtml = sp.showPreview
      ? `<div class='td-field' style='flex:1;min-height:140px;display:flex;flex-direction:column;'>
           <label class='td-label'>脱敏后导出 JSON 预览</label>
           <textarea class='td-textarea td-scroll' readonly style='flex:1;min-height:140px;font-size:11.5px;'>${escapeHtml(JSON.stringify(res.sanitized, null, 2))}</textarea>
         </div>`
      : '';

    selectLayerEl.innerHTML = `
      <div class='td-modal ${sp.showPreview ? 'td-modal-tall' : ''}'>
        <div class='td-modal-head'>
          <div class='td-modal-title'>安全导出预设 · ${escapeHtml(sp.presetName)}</div>
          <button type='button' class='td-icon-btn' data-action='close-select-popup'>${ICONS.close}</button>
        </div>
        <div class='td-modal-body'>
          <div style='font-size:12px;color:var(--td-text-muted);line-height:1.5;'>导出前已自动强制移除反向代理地址、代理密码、自定义接口地址/请求头与各类密钥字段，仅保留脱敏副本用于导出，不会改动酒馆内原预设。</div>
          ${removedSummaryHtml}
          ${findingsHtml}
          <div class='td-field'>
            <label class='td-label'>隐私脱敏选项</label>
            <div class='td-setting-row'>
              <div>
                <div class='td-setting-title'>移除 API 来源与模型名</div>
                <div class='td-setting-desc'>剥离 chat_completion_source 及各类 *_model 字段</div>
              </div>
              <input type='checkbox' class='td-checkbox' id='td-pm-exp-api-meta' ${sp.stripApiMeta ? 'checked' : ''} />
            </div>
            <div class='td-setting-row'>
              <div>
                <div class='td-setting-title'>清理预设脚本变量与个人字段</div>
                <div class='td-setting-desc'>剥离 tavern_helper.variables 及未允许导出的脚本 data</div>
              </div>
              <input type='checkbox' class='td-checkbox' id='td-pm-exp-ext-vars' ${sp.stripExtensionVars ? 'checked' : ''} />
            </div>
            <div class='td-setting-row'>
              <div>
                <div class='td-setting-title'>自动脱敏正文中的疑似密钥</div>
                <div class='td-setting-desc'>将提示词/正则/脚本正文内的 sk-、AIza、Bearer 等替换为 [REDACTED]</div>
              </div>
              <input type='checkbox' class='td-checkbox' id='td-pm-exp-redact-text' ${sp.redactTextSecrets ? 'checked' : ''} />
            </div>
          </div>
          ${jsonPreviewHtml}
        </div>
        <div class='td-modal-foot'>
          <button type='button' class='td-btn' style='margin-right:auto;' data-action='pm-exp-toggle-preview'>${sp.showPreview ? '收起 JSON' : '预览 JSON'}</button>
          <button type='button' class='td-btn' data-action='close-select-popup'>取消</button>
          <button type='button' class='td-btn primary' data-action='pm-exp-confirm'>${ICONS.download} 确认安全导出</button>
        </div>
      </div>`;
    uiCtx.syncOverlayBounds();
    return true;
  },

  confirmDirty(onProceed) {
    const m = state.modal;
    if (!m || m.type !== 'presetDetail' || !syncPresetDetailDirty(m)) return false;
    const targetName = m.presetName === 'in_use' ? `实时预设 (${state.presetName})` : m.presetName;
    let diffDetails = [];
    try {
      const baseData = m.savedSnapshot ? JSON.parse(m.savedSnapshot) : getPresetDetail(m.presetName);
      const baseRegexes = m.savedRegexSnapshot ? JSON.parse(m.savedRegexSnapshot) : [];
      diffDetails = describePresetChanges(baseData, m.data, baseRegexes, m.regexes || []).lines;
    } catch (err) {}
    openConfirm({
      title: '未保存修改确认',
      message: `预设「${targetName}」有以下未保存变动，关闭后将会丢失，是否保存？`,
      details: diffDetails,
      confirmText: '放弃修改',
      confirmClass: 'danger',
      extraButton: {
        text: '保存并关闭',
        className: 'primary',
        onClick: () => {
          persistPresetDetailChanges(m)
            .then(() => {
              notify('success', `已保存预设「${m.presetName}」`);
              return refreshAllCatalogs();
            })
            .then(() => {
              uiCtx.renderMain();
              onProceed();
            })
            .catch((err) => {
              logError('保存预设详情失败', err);
              notify('error', `保存失败: ${err.message || err}`);
            });
        },
      },
      onConfirm: () => {
        clearDetailEditDraft('preset', m.presetName);
        onProceed();
      },
    });
    return true;
  },

  renderModal(m, modalLayerEl) {
    if (m.type === 'presetManager') {
      const info = getPresetSummaryList();
      const q = (m.query || '').trim().toLowerCase();
      const filtered = info.list.filter((p) => !q || p.name.toLowerCase().includes(q));
      const rowsHtml = filtered.map((p) => `
        <div class='td-mgr-row ${p.isLoaded ? 'is-active' : ''}'>
          <div class='td-mgr-row-head'>
            <div class='td-mgr-row-title' title='${escapeHtml(p.name)}'>${escapeHtml(p.name)}</div>
            <div style='display:flex;gap:4px;flex-shrink:0;'>
              ${p.isLoaded ? "<span class='td-mode-tag ok'>使用中</span>" : ''}
              ${p.isDirty ? "<span class='td-mode-tag single'>有未保存修改</span>" : ''}
            </div>
          </div>
          <div class='td-mgr-row-sub'><span>启用 ${p.enabledCount}/${p.promptCount} 条</span>${p.unusedCount > 0 ? `<span>· 未添加池 ${p.unusedCount} 条</span>` : ''}</div>
          <div class='td-mgr-row-actions'>
            ${!p.isLoaded ? `<button class='td-btn sm primary' data-action='pm-load' data-name='${escapeHtml(p.name)}' title='加载并启用此预设'>${ICONS.play} 加载</button>` : ''}
            ${p.isDirty ? `<button class='td-btn sm warn' data-action='pm-save-inuse-back' data-name='${escapeHtml(p.name)}' title='将当前实时修改保存回此预设'>${ICONS.save} 保存</button>` : ''}
            <button class='td-btn sm' data-action='pm-open-detail' data-name='${escapeHtml(p.name)}' title='编辑条目、正则与生成参数'>${ICONS.list} 条目</button>
            <button class='td-btn sm icon-only' data-action='pm-duplicate' data-name='${escapeHtml(p.name)}' title='复制预设'>${ICONS.copy}</button>
            <button class='td-btn sm icon-only' data-action='pm-rename' data-name='${escapeHtml(p.name)}' title='重命名预设'>${ICONS.edit}</button>
            <button class='td-btn sm icon-only' data-action='pm-export' data-name='${escapeHtml(p.name)}' title='安全导出预设'>${ICONS.download}</button>
            <button class='td-btn sm icon-only danger' data-action='pm-delete' data-name='${escapeHtml(p.name)}' title='删除预设'>${ICONS.trash}</button>
          </div>
        </div>`).join('');

      const detailDrafts = getDetailEditDraftsByKind('preset');
      const draftsBannerHtml = detailDrafts.map((d) => `
        <div class='td-attr-warn-banner' style='display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;'>
          <span style='flex:1;min-width:140px;'>未保存编辑草稿：${escapeHtml(d.name === 'in_use' ? `实时预设 (${state.presetName})` : d.name)}</span>
          <span style='display:flex;gap:5px;flex-shrink:0;'>
            <button type='button' class='td-btn xs primary' data-action='pm-resume-detail-draft' data-name='${escapeHtml(d.name)}'>继续编辑</button>
            <button type='button' class='td-btn xs' data-action='pm-discard-detail-draft' data-name='${escapeHtml(d.name)}'>丢弃</button>
          </span>
        </div>`).join('');

      modalLayerEl.innerHTML = `
        <div class='td-modal td-modal-tall'>
          <div class='td-modal-head'><div class='td-modal-title'>${ICONS.layers} 预设管理 (${info.list.length})</div><div class='td-modal-head-actions'><button class='td-icon-btn' data-action='open-help' data-help-key='presetManager' title='功能说明'>${ICONS.help}</button><button class='td-icon-btn' data-action='close-modal'>${ICONS.close}</button></div></div>
          <div class='td-modal-body td-picker-body' style='gap:7px;'>
            ${draftsBannerHtml}
            <div class='td-mgr-topbar'>
              <input class='td-input' id='td-pm-search' type='text' placeholder='搜索预设名称...' value='${escapeHtml(m.query || '')}' />
              <button type='button' class='td-btn sm primary' data-action='pm-import' style='height:34px;flex-shrink:0;'>${ICONS.upload} 导入</button>
              <input type='file' id='td-pm-import-file' accept='.json,application/json' style='display:none;' />
            </div>
            <div class='td-dual-btn-row'>
              <button class='td-btn sm' data-action='pm-open-detail' data-name='in_use'>${ICONS.sliders} 编辑实时预设</button>
              <button class='td-btn sm' data-action='pm-save-inuse-as'>${ICONS.save} 另存实时预设</button>
            </div>
            <div class='td-picker-list td-scroll'>${rowsHtml || "<div class='td-group-empty'>未找到匹配的预设</div>"}</div>
          </div>
          <div class='td-modal-foot'><button class='td-btn primary' data-action='close-modal'>完成</button></div>
        </div>`;
      uiCtx.syncOverlayBounds();
      const pendingTop = Number(m._pendingScrollTop) || 0;
      m._pendingScrollTop = 0;
      if (pendingTop > 0) {
        const box = modalLayerEl.querySelector('.td-picker-list');
        if (box) {
          box.scrollTop = pendingTop;
          requestAnimationFrame(() => { box.scrollTop = pendingTop; });
        }
      }
      return true;
    }

    if (m.type === 'presetDetail') {
      const data = m.data, tab = m.tab || 'prompts', q = (m.query || '').trim().toLowerCase();
      const regexes = Array.isArray(m.regexes) ? m.regexes : (m.regexes = []);
      const listName = tab === 'unused' ? 'prompts_unused' : 'prompts';
      const list = Array.isArray(data[listName]) ? data[listName] : [];
      const batchMode = !!m.batchMode;
      const selectedSet = m.selectedIdx instanceof Set ? m.selectedIdx : (m.selectedIdx = new Set());

      let bodyHtml = '';
      if (tab === 'regex') {
        const indexedReg = regexes.map((r, idx) => ({ r, idx })).filter(({ r, idx }) => {
          if (!q) return true;
          return `#${idx + 1}`.includes(q)
            || (r.script_name || '').toLowerCase().includes(q)
            || (r.find_regex || '').toLowerCase().includes(q)
            || (r.replace_string || '').toLowerCase().includes(q);
        });
        const regRows = indexedReg.map(({ r, idx }) => {
          const checked = selectedSet.has(idx);
          const attrTags = formatRegexAttrTags(r);
          return `
            <div class='td-mgr-row ${batchMode && checked ? 'is-active' : ''}' data-idx='${idx}'>
              <div class='td-mgr-row-head is-wrap-head'>
                <div class='td-mgr-row-left'>
                  ${batchMode ? `<input type='checkbox' class='td-checkbox' data-action='pm-batch-check' data-idx='${idx}' ${checked ? 'checked' : ''} />` : ''}
                  <span class='td-idx-badge'>#${idx + 1}</span>
                  <span class='td-mgr-row-title is-wrap' title='${escapeHtml(r.script_name || r.id)}'>${escapeHtml(r.script_name || r.id)}</span>
                </div>
                <div style='display:flex;align-items:center;gap:7px;flex-shrink:0;'>
                  <button type='button' class='td-switch sm ${r.enabled ? 'on' : ''}' data-action='pm-toggle-regex' data-idx='${idx}'></button>
                </div>
              </div>
              ${(r.find_regex || attrTags.length > 0) ? `
                <div class='td-mgr-row-sub' style='gap:4px;'>
                  ${attrTags.map((t) => `<span class='td-src-badge'>${escapeHtml(t)}</span>`).join('')}
                  ${r.find_regex ? `<span style='overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1;min-width:120px;'>查找: ${escapeHtml(r.find_regex)}</span>` : ''}
                </div>` : ''}
              <div class='td-mgr-row-actions'>
                <button class='td-btn sm primary' data-action='pm-edit-regex-content' data-idx='${idx}' title='编辑查找与替换正文'>${ICONS.fileText} 内容</button>
                <button class='td-btn sm icon-only' data-action='pm-edit-regex' data-idx='${idx}' title='编辑正则属性'>${ICONS.sliders}</button>
                <button class='td-btn sm icon-only' data-action='pm-test-regex' data-idx='${idx}' title='实时测试正则'>${ICONS.play}</button>
                <button class='td-btn sm icon-only' data-action='pm-move-before' data-list='regex' data-idx='${idx}' title='移动到指定位置'>${ICONS.move}</button>
                <button class='td-btn sm icon-only danger' data-action='pm-del-regex' data-idx='${idx}' title='删除正则'>${ICONS.trash}</button>
              </div>
            </div>`;
        }).join('');
        bodyHtml = `
          <div class='td-compact-bar'>
            <div class='td-search-input-wrap' style='flex:1;min-width:105px;'>
              <input class='td-input' id='td-pm-detail-search' type='text' placeholder='搜索序号/名称/查找/替换...' value='${escapeHtml(m.query || '')}' style='height:30px;font-size:12.5px;padding:0 ${m.query ? '24px' : '9px'} 0 9px;border-radius:8px;' />
              ${m.query ? `<button type='button' class='td-search-clear' data-action='pm-clear-detail-search' title='清空搜索' style='width:22px;height:22px;right:3px;'>${ICONS.close}</button>` : ''}
            </div>
            <div class='td-jump-group'>
              <input class='td-input' id='td-pm-jump-idx' type='number' min='1' max='${Math.max(1, regexes.length)}' placeholder='#序号' value='${escapeHtml(m.jumpVal || '')}' />
              <button type='button' class='td-btn xs' data-action='pm-jump-idx' title='跳转到指定序号'>跳转</button>
            </div>
            <button type='button' class='td-btn sm primary' data-action='pm-add-regex' style='min-height:30px;'>${ICONS.plus} 新增</button>
          </div>
          <div class='td-compact-actions'>
            <button type='button' class='td-btn xs ${batchMode ? 'primary' : ''}' data-action='pm-toggle-batch'>${batchMode ? `退出批量 (${selectedSet.size})` : '批量移动'}</button>
            ${batchMode ? `<button type='button' class='td-btn xs warn' data-action='pm-batch-move'>移动所选</button>` : ''}
            <button type='button' class='td-btn xs' data-action='pm-open-diff-compare'>${ICONS.gitMerge} Diff 比对</button>
            <button type='button' class='td-btn xs' data-action='pm-open-var-check'>${ICONS.code} 变量检测</button>
            <button type='button' class='td-btn xs warn' data-action='pm-open-ai-edit'>${ICONS.sparkles} AI 编辑</button>
          </div>
          <div class='td-picker-list td-scroll'>${regRows || "<div class='td-group-empty'>当前预设暂无正则条目</div>"}</div>`;
      } else if (tab === 'settings') {
        const s = data.settings || {};
        const fieldsHtml = PRESET_SETTING_FIELDS.map((f) => {
          const val = s[f.key];
          if (f.type === 'bool') return `<div class='td-setting-row'><div class='td-setting-title' style='font-size:12.5px;'>${escapeHtml(f.label)}</div><input type='checkbox' class='td-checkbox' data-pm-setting='${escapeHtml(f.key)}' data-ftype='bool' ${val ? 'checked' : ''} /></div>`;
          if (f.type === 'select') {
            const opts = f.options.map((o) => `<option value='${escapeHtml(o.v)}' ${String(val) === o.v ? 'selected' : ''}>${escapeHtml(o.t)}</option>`).join('');
            return `<div class='td-field'><label class='td-label'>${escapeHtml(f.label)}</label><select class='td-select' data-pm-setting='${escapeHtml(f.key)}' data-ftype='select'>${opts}</select></div>`;
          }
          return `<div class='td-field'><label class='td-label'>${escapeHtml(f.label)}</label><input class='td-input' type='number' step='${f.step || 1}' min='${f.min ?? ''}' max='${f.max ?? ''}' data-pm-setting='${escapeHtml(f.key)}' data-ftype='number' value='${escapeHtml(val ?? '')}' /></div>`;
        }).join('');
        bodyHtml = `<div class='td-picker-list td-scroll'><div class='td-form-grid'>${fieldsHtml}</div></div>`;
      } else {
        const indexed = list.map((p, idx) => ({ p, idx })).filter(({ p, idx }) => {
          if (!q) return true;
          return `#${idx + 1}`.includes(q)
            || (p.name || '').toLowerCase().includes(q)
            || (p.id || '').toLowerCase().includes(q)
            || (p.content || '').toLowerCase().includes(q);
        });
        const rows = indexed.map(({ p, idx }) => {
          const isSys = PRESET_SYSTEM_IDS.has(p.id);
          const checked = selectedSet.has(idx);
          return `
            <div class='td-mgr-row ${batchMode && checked ? 'is-active' : ''}' data-idx='${idx}'>
              <div class='td-mgr-row-head is-wrap-head'>
                <div class='td-mgr-row-left'>
                  ${batchMode ? `<input type='checkbox' class='td-checkbox' data-action='pm-batch-check' data-idx='${idx}' ${checked ? 'checked' : ''} />` : ''}
                  <span class='td-idx-badge'>#${idx + 1}</span>
                  ${p.extra?.tdAiTag ? `<span class='td-mode-tag ok'>${escapeHtml(p.extra.tdAiTag)}</span>` : ''}
                  <span class='td-mgr-row-title is-wrap' title='${escapeHtml(p.name || p.id)}'>${escapeHtml(p.name || p.id)}</span>
                </div>
                <div style='display:flex;align-items:center;gap:7px;flex-shrink:0;'>
                  <button type='button' class='td-switch sm ${p.enabled ? 'on' : ''}' data-action='pm-toggle-prompt' data-list='${listName}' data-idx='${idx}'></button>
                </div>
              </div>
              <div class='td-mgr-row-actions'>
                <button class='td-btn sm primary' data-action='pm-edit-content' data-list='${listName}' data-idx='${idx}' title='编辑提示词正文'>${ICONS.fileText} 内容</button>
                <button class='td-btn sm icon-only' data-action='pm-edit-prompt' data-list='${listName}' data-idx='${idx}' title='编辑条目属性'>${ICONS.sliders}</button>
                <button class='td-btn sm icon-only' data-action='pm-move-before' data-list='${listName}' data-idx='${idx}' title='移动到指定位置'>${ICONS.move}</button>
                ${!isSys ? `<button class='td-btn sm icon-only' data-action='pm-swap-pool' data-list='${listName}' data-idx='${idx}' title='${tab === 'prompts' ? '移入未添加池' : '加入主列表'}'>${ICONS.arrowRightLeft}</button>` : ''}
                ${!isSys ? `<button class='td-btn sm icon-only danger' data-action='pm-del-prompt' data-list='${listName}' data-idx='${idx}' title='删除条目'>${ICONS.trash}</button>` : ''}
              </div>
            </div>`;
        }).join('');
        bodyHtml = `
          <div class='td-compact-bar'>
            <div class='td-search-input-wrap' style='flex:1;min-width:105px;'>
              <input class='td-input' id='td-pm-detail-search' type='text' placeholder='搜索序号/名称/正文...' value='${escapeHtml(m.query || '')}' style='height:30px;font-size:12.5px;padding:0 ${m.query ? '24px' : '9px'} 0 9px;border-radius:8px;' />
              ${m.query ? `<button type='button' class='td-search-clear' data-action='pm-clear-detail-search' title='清空搜索' style='width:22px;height:22px;right:3px;'>${ICONS.close}</button>` : ''}
            </div>
            <div class='td-jump-group'>
              <input class='td-input' id='td-pm-jump-idx' type='number' min='1' max='${Math.max(1, list.length)}' placeholder='#序号' value='${escapeHtml(m.jumpVal || '')}' />
              <button type='button' class='td-btn xs' data-action='pm-jump-idx' title='跳转到指定序号'>跳转</button>
            </div>
            <button type='button' class='td-btn sm primary' data-action='pm-add-prompt' data-list='${listName}' style='min-height:30px;'>${ICONS.plus} 新增</button>
          </div>
          <div class='td-compact-actions'>
            <button type='button' class='td-btn xs ${batchMode ? 'primary' : ''}' data-action='pm-toggle-batch'>${batchMode ? `退出批量 (${selectedSet.size})` : '批量移动'}</button>
            ${batchMode ? `<button type='button' class='td-btn xs warn' data-action='pm-batch-move'>移动所选</button>` : ''}
            ${batchMode && tab === 'unused' ? `<button type='button' class='td-btn xs primary' data-action='pm-batch-join'>加入主列表</button>` : ''}
            <button type='button' class='td-btn xs' data-action='pm-open-diff-compare'>${ICONS.gitMerge} Diff 比对${batchMode && selectedSet.size >= 2 ? ` (${selectedSet.size})` : ''}</button>
            <button type='button' class='td-btn xs' data-action='pm-open-var-check'>${ICONS.code} 变量检测</button>
            <button type='button' class='td-btn xs warn' data-action='pm-open-ai-edit'>${ICONS.sparkles} AI 编辑</button>
          </div>
          <div class='td-picker-list td-scroll'>${rows || "<div class='td-group-empty'>暂无匹配条目</div>"}</div>`;
      }

      const isDirty = syncPresetDetailDirty(m);
      const detailTitle = `预设编辑 · ${m.presetName === 'in_use' ? `实时预设 (${state.presetName})` : m.presetName}`;
      modalLayerEl.innerHTML = `
        <div class='td-modal td-modal-tall'>
          <div class='td-modal-head'>
            <div class='td-modal-title' title='${escapeHtml(detailTitle)}'>${escapeHtml(detailTitle)}</div>
            <div class='td-modal-head-actions'><button class='td-btn sm' data-action='pm-open-snapshots'>${ICONS.camera} 快照</button><button class='td-btn sm' data-action='pm-back-list'>返回</button><button class='td-icon-btn' data-action='open-help' data-help-key='presetDetail' title='功能说明'>${ICONS.help}</button><button class='td-icon-btn' data-action='close-modal'>${ICONS.close}</button></div>
          </div>
          <div class='td-modal-body td-picker-body'>
            <div class='td-source-tabs'>
              <button class='td-source-tab ${tab === 'prompts' ? 'active' : ''}' data-action='pm-detail-tab' data-tab='prompts'>提示词 (${data.prompts.length})</button>
              <button class='td-source-tab ${tab === 'unused' ? 'active' : ''}' data-action='pm-detail-tab' data-tab='unused'>未添加 (${data.prompts_unused.length})</button>
              <button class='td-source-tab ${tab === 'regex' ? 'active' : ''}' data-action='pm-detail-tab' data-tab='regex'>正则 (${regexes.length})</button>
              <button class='td-source-tab ${tab === 'settings' ? 'active' : ''}' data-action='pm-detail-tab' data-tab='settings'>生成参数</button>
            </div>
            ${bodyHtml}
          </div>
          <div class='td-modal-foot'><span data-role='pm-dirty-label' style='margin-right:auto;font-size:11.5px;color:var(--td-text-muted);'>${isDirty ? '有未保存修改' : '已同步'}</span><button class='td-btn' data-action='pm-back-list'>返回</button><button class='td-btn primary' data-action='pm-save-detail'>${ICONS.save} 保存预设</button></div>
        </div>`;
      uiCtx.syncOverlayBounds();
      return true;
    }

    return false;
  },

  renderPreview(previewLayerEl) {
    if (state.previewCtx?.type === 'pmRegexContentEdit' && state.modal?.type === 'presetDetail') {
      const r = state.previewCtx.regex;
      const draftBanner = renderEntryDraftBannerHtml(makeEntryDraftKey('pmRegexContent', state.modal.presetName, r.id || state.previewCtx.idx));
      previewLayerEl.classList.add('is-open');
      previewLayerEl.innerHTML = `
        <div class='td-modal td-modal-tall'>
          <div class='td-modal-head'>
            <div class='td-modal-title'>编辑正则内容 · #${state.previewCtx.idx + 1} ${escapeHtml(r.script_name || r.id)}</div>
            <div class='td-modal-head-actions'>
              <button class='td-icon-btn' data-action='preview-undo' title='撤销 (后退)' disabled>${ICONS.undo}</button>
              <button class='td-icon-btn' data-action='preview-redo' title='重做 (前进)' disabled>${ICONS.redo}</button>
              <button class='td-icon-btn' data-action='copy-preview' title='复制替换文本'>${ICONS.copy}</button>
              <button class='td-icon-btn' data-action='close-preview'>${ICONS.close}</button>
            </div>
          </div>
          <div class='td-modal-body'>
            ${draftBanner}
            <div class='td-field'><label class='td-label'>正则名称</label><input class='td-input' id='td-edit-name' type='text' value='${escapeHtml(r.script_name || '')}' /></div>
            <div class='td-field'><label class='td-label'>查找正则 (Find Regex)</label><input class='td-input' id='td-edit-find-regex' type='text' value='${escapeHtml(r.find_regex || '')}' /></div>
            <div class='td-field' style='flex:1;display:flex;flex-direction:column;min-height:0;'>
              <label class='td-label'>替换为 (Replace String · 支持撤销/重做)</label>
              ${renderQuickInsertHtml('td-edit-replace-string')}
              ${renderSearchableTextareaHtml({ id: 'td-edit-replace-string', value: r.replace_string || '', minHeight: '180px' })}
            </div>
          </div>
          <div class='td-modal-foot'>
            <button type='button' class='td-btn' data-action='pm-test-cur-regex' style='margin-right:auto;'>测试正则</button>
            <button class='td-btn' data-action='close-preview'>取消</button>
            <button class='td-btn primary' data-action='pm-save-regex-content'>${ICONS.save} 应用到预设</button>
          </div>
        </div>`;
      bindEditorSearchEvents(previewLayerEl);
      editHistory.stack = [readPreviewSnapshot()];
      editHistory.index = 0;
      updatePreviewHistoryButtons();
      uiCtx.syncOverlayBounds();
      const pendingBodyTop = Number(state.previewCtx._pendingBodyTop) || 0;
      const pendingTextTop = Number(state.previewCtx._pendingTextTop) || 0;
      state.previewCtx._pendingBodyTop = 0;
      state.previewCtx._pendingTextTop = 0;
      if (pendingBodyTop > 0 || pendingTextTop > 0) {
        const bodyEl = previewLayerEl.querySelector('.td-modal-body');
        const textEl = previewLayerEl.querySelector('#td-edit-replace-string');
        if (bodyEl && pendingBodyTop > 0) bodyEl.scrollTop = pendingBodyTop;
        if (textEl && pendingTextTop > 0) textEl.scrollTop = pendingTextTop;
        requestAnimationFrame(() => {
          if (bodyEl && pendingBodyTop > 0) bodyEl.scrollTop = pendingBodyTop;
          if (textEl && pendingTextTop > 0) textEl.scrollTop = pendingTextTop;
        });
      }
      return true;
    }

    if (state.previewCtx?.type === 'pmRegexEdit' && state.modal?.type === 'presetDetail') {
      const r = state.previewCtx.regex;
      const isNew = !!state.previewCtx.isNew;
      previewLayerEl.classList.add('is-open');
      previewLayerEl.innerHTML = `
        <div class='td-modal td-modal-tall'>
          <div class='td-modal-head'>
            <div class='td-modal-title'>${isNew ? '新增预设正则' : `正则属性 · ${escapeHtml(r.script_name || r.id)}`}</div>
            <div class='td-modal-head-actions'>
              ${isNew ? `<button class='td-icon-btn' data-action='preview-undo' title='撤销 (后退)' disabled>${ICONS.undo}</button><button class='td-icon-btn' data-action='preview-redo' title='重做 (前进)' disabled>${ICONS.redo}</button>` : ''}
              <button class='td-icon-btn' data-action='close-preview'>${ICONS.close}</button>
            </div>
          </div>
          <div class='td-modal-body'>
            <div style='display:flex;gap:8px;align-items:center;'>
              <div class='td-field' style='flex:1;'><label class='td-label'>正则名称</label><input class='td-input' id='td-edit-name' type='text' value='${escapeHtml(r.script_name || '')}' /></div>
              <div style='display:inline-flex;align-items:center;gap:6px;font-size:12.5px;font-weight:600;padding-top:18px;flex-shrink:0;'><input type='checkbox' class='td-checkbox' id='td-pm-r-enabled' ${r.enabled ? 'checked' : ''} /><span>启用</span></div>
            </div>
            ${buildRegexAttrFieldsHtml(r, 'td-pm-r')}
            ${isNew ? `
              <div class='td-field'><label class='td-label'>查找正则 (Find Regex)</label><input class='td-input' id='td-edit-find-regex' type='text' value='${escapeHtml(r.find_regex || '')}' /></div>
              <div class='td-field' style='flex:1;display:flex;flex-direction:column;min-height:140px;'>
                <label class='td-label'>替换为 (Replace String)</label>
                ${renderQuickInsertHtml('td-edit-replace-string')}
                ${renderSearchableTextareaHtml({ id: 'td-edit-replace-string', value: r.replace_string || '', minHeight: '120px' })}
              </div>` : ''}
          </div>
          <div class='td-modal-foot'><button class='td-btn' data-action='close-preview'>取消</button><button class='td-btn primary' data-action='pm-save-regex'>${ICONS.save} 确认</button></div>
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

    if (state.previewCtx?.type === 'pmContentEdit' && state.modal?.type === 'presetDetail') {
      const p = state.previewCtx.prompt;
      const draftBanner = renderEntryDraftBannerHtml(makeEntryDraftKey('pmContent', state.modal.presetName, state.previewCtx.listName, p.id || state.previewCtx.idx));
      previewLayerEl.classList.add('is-open');
      previewLayerEl.innerHTML = `
        <div class='td-modal td-modal-tall'>
          <div class='td-modal-head'>
            <div class='td-modal-title'>编辑条目内容 · #${state.previewCtx.idx + 1} ${escapeHtml(p.name || p.id)}</div>
            <div style='display:flex;gap:4px;'><button class='td-icon-btn' data-action='preview-undo' title='撤销 (后退)' disabled>${ICONS.undo}</button><button class='td-icon-btn' data-action='preview-redo' title='重做 (前进)' disabled>${ICONS.redo}</button><button class='td-icon-btn' data-action='close-preview'>${ICONS.close}</button></div>
          </div>
          <div class='td-modal-body'>
            ${draftBanner}
            <div class='td-field'><label class='td-label'>条目名称</label><input class='td-input' id='td-edit-name' type='text' value='${escapeHtml(p.name || '')}' /></div>
            <div class='td-field' style='flex:1;display:flex;flex-direction:column;min-height:0;'><label class='td-label'>提示词正文（支持撤销/重做）</label>${renderQuickInsertHtml('td-edit-content')}${renderSearchableTextareaHtml({ id: 'td-edit-content', value: typeof p.content === 'string' ? p.content : '', minHeight: '200px' })}</div>
          </div>
          <div class='td-modal-foot'><button class='td-btn' data-action='close-preview'>取消</button><button class='td-btn primary' data-action='pm-save-content'>${ICONS.save} 应用到预设</button></div>
        </div>`;
      bindEditorSearchEvents(previewLayerEl);
      editHistory.stack = [readPreviewSnapshot()];
      editHistory.index = 0;
      updatePreviewHistoryButtons();
      uiCtx.syncOverlayBounds();
      if (state.previewCtx.initialSearchQuery) {
        const initQ = state.previewCtx.initialSearchQuery;
        const initOff = state.previewCtx.initialSearchOffset;
        delete state.previewCtx.initialSearchQuery;
        delete state.previewCtx.initialSearchOffset;
        setEditorSearchQuery('td-edit-content', initQ, previewLayerEl, {
          preferredOffset: initOff,
          scrollToActive: true,
        });
      }
      return true;
    }

    if (state.previewCtx?.type === 'pmPromptEdit') {
      const p = state.previewCtx.prompt, isInChat = p.position?.type === 'in_chat';
      const isNew = !!state.previewCtx.isNew;
      const isPlaceholder = PRESET_SYSTEM_IDS.has(p.id) && typeof p.content !== 'string';
      previewLayerEl.classList.add('is-open');
      previewLayerEl.innerHTML = `
        <div class='td-modal ${isNew ? 'td-modal-tall' : ''}'>
          <div class='td-modal-head'>
            <div class='td-modal-title'>${isNew ? '新增预设条目' : `条目属性 · ${escapeHtml(p.name || p.id)}`}</div>
            <div class='td-modal-head-actions'>
              ${isNew ? `<button class='td-icon-btn' data-action='preview-undo' title='撤销 (后退)' disabled>${ICONS.undo}</button><button class='td-icon-btn' data-action='preview-redo' title='重做 (前进)' disabled>${ICONS.redo}</button>` : ''}
              <button class='td-icon-btn' data-action='open-help' data-help-key='pmPromptEdit' title='功能说明'>${ICONS.help}</button>
              <button class='td-icon-btn' data-action='close-preview'>${ICONS.close}</button>
            </div>
          </div>
          <div class='td-modal-body'>
            <div style='display:flex;gap:8px;align-items:center;'><div class='td-field' style='flex:1;'><label class='td-label'>条目名称</label><input class='td-input' id='td-edit-name' type='text' value='${escapeHtml(p.name || '')}' /></div><div style='display:inline-flex;align-items:center;gap:6px;font-size:12.5px;font-weight:600;padding-top:18px;flex-shrink:0;'><input type='checkbox' class='td-checkbox' id='td-pm-p-enabled' ${p.enabled ? 'checked' : ''} /><span>启用</span></div></div>
            <div class='td-form-grid'>
              <div class='td-field'><label class='td-label'>角色身份 (Role)</label><select class='td-select' id='td-pm-p-role'><option value='system' ${p.role === 'system' ? 'selected' : ''}>System</option><option value='user' ${p.role === 'user' ? 'selected' : ''}>User</option><option value='assistant' ${p.role === 'assistant' ? 'selected' : ''}>Assistant</option></select></div>
              <div class='td-field'><label class='td-label'>插入位置</label><select class='td-select' id='td-pm-p-postype'><option value='relative' ${!isInChat ? 'selected' : ''}>相对位置 (Relative)</option><option value='in_chat' ${isInChat ? 'selected' : ''}>聊天深度 (In-Chat @D)</option></select></div>
              <div class='td-field'><label class='td-label'>深度 (Depth, @D有效)</label><input class='td-input' id='td-pm-p-depth' type='number' value='${escapeHtml(p.position?.depth ?? 4)}' /></div>
              <div class='td-field'><label class='td-label'>顺序 (Order, @D有效)</label><input class='td-input' id='td-pm-p-order' type='number' value='${escapeHtml(p.position?.order ?? 100)}' /></div>
            </div>
            ${isNew ? `<div class='td-field' style='flex:1;display:flex;flex-direction:column;min-height:180px;'><label class='td-label'>提示词正文 ${isPlaceholder ? '（占位符条目一般留空）' : '（支持撤销/重做）'}</label>${renderQuickInsertHtml('td-edit-content')}${renderSearchableTextareaHtml({ id: 'td-edit-content', value: typeof p.content === 'string' ? p.content : '', minHeight: '150px' })}</div>` : ''}
          </div>
          <div class='td-modal-foot'><button class='td-btn' data-action='close-preview'>取消</button><button class='td-btn primary' data-action='pm-save-prompt'>${ICONS.save} 确认</button></div>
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

    if (state.previewCtx?.type === 'pmDiffCompare' && state.modal?.type === 'presetDetail') {
      const dc = state.previewCtx;
      const allEntries = [];
      ['prompts', 'prompts_unused'].forEach((ln) => {
        (state.modal.data[ln] || []).forEach((p, idx) => {
          const key = `${ln}::${idx}`;
          const prefix = ln === 'prompts_unused' ? '池' : '主';
          allEntries.push({
            key,
            listName: ln,
            idx,
            prompt: p,
            badge: `${prefix}#${idx + 1}`,
            name: p.name || p.id || `条目 #${idx + 1}`,
            label: `[${prefix}#${idx + 1}] ${p.name || p.id || `条目 #${idx + 1}`}`,
            content: typeof p.content === 'string' ? p.content : '',
          });
        });
      });
      const entryByKey = new Map(allEntries.map((x) => [x.key, x]));
      dc.selectedKeys = (dc.selectedKeys || []).filter((k) => entryByKey.has(k));
      const selectedSet = new Set(dc.selectedKeys);

      if (dc.step === 'compare' && dc.selectedKeys.length >= 2) {
        const selectedItems = dc.selectedKeys.map((k) => entryByKey.get(k)).filter(Boolean);
        if (!selectedSet.has(dc.baseKey)) dc.baseKey = selectedItems[0].key;
        if (!selectedSet.has(dc.pairKeyA)) dc.pairKeyA = selectedItems[0].key;
        if (!selectedSet.has(dc.pairKeyB) || dc.pairKeyB === dc.pairKeyA) {
          dc.pairKeyB = (selectedItems.find((x) => x.key !== dc.pairKeyA) || selectedItems[1]).key;
        }
        const compareMode = selectedItems.length > 2 && dc.compareMode === 'pair' ? 'pair' : 'base';
        const onlyDiff = !!dc.onlyDiffLines;
        if (!(dc.collapsedKeys instanceof Set)) dc.collapsedKeys = new Set();

        let pairs = [];
        let topBarHtml = '';
        if (selectedItems.length === 2) {
          const baseItem = entryByKey.get(dc.baseKey) || selectedItems[0];
          const targetItem = selectedItems.find((x) => x.key !== baseItem.key) || selectedItems[1];
          pairs = [{ base: baseItem, target: targetItem }];
          const opts = selectedItems.map((it) => `<option value='${escapeHtml(it.key)}' ${it.key === baseItem.key ? 'selected' : ''}>${escapeHtml(it.label)}</option>`).join('');
          topBarHtml = `
            <div class='td-diff-ctl-row'>
              <span class='td-bar-label' style='width:auto;'>基准(A)</span>
              <select class='td-select' id='td-pm-diff-base-sel' style='height:30px;font-size:12px;'>${opts}</select>
              <button type='button' class='td-btn sm' data-action='pm-diff-swap-ab'>${ICONS.swap} 互换 A/B</button>
            </div>`;
        } else if (compareMode === 'pair') {
          const itemA = entryByKey.get(dc.pairKeyA) || selectedItems[0];
          const itemB = entryByKey.get(dc.pairKeyB) || selectedItems[1];
          pairs = [{ base: itemA, target: itemB }];
          const optsA = selectedItems.map((it) => `<option value='${escapeHtml(it.key)}' ${it.key === itemA.key ? 'selected' : ''}>${escapeHtml(it.label)}</option>`).join('');
          const optsB = selectedItems.map((it) => `<option value='${escapeHtml(it.key)}' ${it.key === itemB.key ? 'selected' : ''}>${escapeHtml(it.label)}</option>`).join('');
          topBarHtml = `
            <div class='td-form-grid' style='gap:6px;'>
              <div class='td-field' style='gap:3px;'><span class='td-label' style='font-size:11px;'>基准条目 (A · -)</span><select class='td-select' id='td-pm-diff-pair-a' style='height:30px;font-size:12px;'>${optsA}</select></div>
              <div class='td-field' style='gap:3px;'><span class='td-label' style='font-size:11px;'>对比条目 (B · +)</span><select class='td-select' id='td-pm-diff-pair-b' style='height:30px;font-size:12px;'>${optsB}</select></div>
            </div>`;
        } else {
          const baseItem = entryByKey.get(dc.baseKey) || selectedItems[0];
          pairs = selectedItems.filter((x) => x.key !== baseItem.key).map((target) => ({ base: baseItem, target }));
          const opts = selectedItems.map((it) => `<option value='${escapeHtml(it.key)}' ${it.key === baseItem.key ? 'selected' : ''}>${escapeHtml(it.label)}</option>`).join('');
          topBarHtml = `
            <div class='td-diff-ctl-row'>
              <span class='td-bar-label' style='width:auto;'>基准(-)</span>
              <select class='td-select' id='td-pm-diff-base-sel' style='height:30px;font-size:12px;'>${opts}</select>
            </div>`;
        }

        const cardsHtml = pairs.map(({ base, target }) => {
          const isSame = base.content === target.content;
          const allLines = isSame ? [] : computeLineDiff(base.content, target.content);
          const delCnt = allLines.filter((l) => l.type === 'del').length;
          const addCnt = allLines.filter((l) => l.type === 'add').length;
          const showLines = onlyDiff ? allLines.filter((l) => l.type !== 'ctx') : allLines;
          const isCollapsed = pairs.length > 1 && dc.collapsedKeys.has(target.key);
          return `
            <div class='td-merge-card'>
              <div class='td-merge-head' data-action='pm-diff-toggle-card' data-key='${escapeHtml(target.key)}'>
                <span class='td-idx-badge'>${escapeHtml(target.badge)}</span>
                <span class='td-merge-title' title='${escapeHtml(target.name)}'>${escapeHtml(target.name)}</span>
                ${isSame
                  ? "<span class='td-mode-tag ok'>正文一致</span>"
                  : `<span class='td-mode-tag single'>-${delCnt} / +${addCnt}</span>`}
                ${selectedItems.length > 2 && compareMode === 'base'
                  ? `<button type='button' class='td-btn xs' data-action='pm-diff-set-base' data-key='${escapeHtml(target.key)}' title='以此条目作为基准'>设为基准</button>`
                  : ''}
              </div>
              ${!isCollapsed ? `
                <div class='td-merge-body'>
                  <div style='font-size:11px;color:var(--td-text-muted);'>对比基准：${escapeHtml(base.label)} → ${escapeHtml(target.label)}（仅正文）</div>
                  ${isSame
                    ? "<div class='td-group-empty' style='padding:10px;'>两条目提示词正文完全一致</div>"
                    : `<div class='td-diff-box td-scroll' style='max-height:${pairs.length === 1 ? 'none' : '240px'};flex:1;'>${showLines.map((l) => `<div class='td-diff-line ${l.type}'>${l.type === 'add' ? '+ ' : (l.type === 'del' ? '- ' : '  ')}${escapeHtml(l.text)}</div>`).join('')}</div>`}
                </div>` : ''}
            </div>`;
        }).join('');

        previewLayerEl.classList.add('is-open');
        previewLayerEl.innerHTML = `
          <div class='td-modal td-modal-tall'>
            <div class='td-modal-head'>
              <div class='td-modal-title'>正文 Diff 比对 (已选 ${selectedItems.length} 项)</div>
              <div class='td-modal-head-actions'>
                <button type='button' class='td-icon-btn' data-action='open-help' data-help-key='pmDiffCompare' title='功能说明'>${ICONS.help}</button>
                <button type='button' class='td-icon-btn' data-action='close-preview' title='关闭'>${ICONS.close}</button>
              </div>
            </div>
            <div class='td-modal-body td-picker-body' style='gap:7px;'>
              <div style='font-size:11.5px;color:var(--td-text-muted);flex-shrink:0;'>仅比对提示词正文（<span style='color:#f87171;'>- 基准条目</span> / <span style='color:#34d399;'>+ 对比条目</span>）</div>
              ${topBarHtml}
              <div class='td-filter-bar'>
                ${selectedItems.length > 2 ? `
                  <button type='button' class='td-chip ${compareMode === 'base' ? 'active' : ''}' data-action='pm-diff-set-mode' data-mode='base'>基准对照全部 (${selectedItems.length - 1})</button>
                  <button type='button' class='td-chip ${compareMode === 'pair' ? 'active' : ''}' data-action='pm-diff-set-mode' data-mode='pair'>任意两条互比</button>` : ''}
                <button type='button' class='td-chip ${onlyDiff ? 'active' : ''}' data-action='pm-diff-toggle-only-diff'>${onlyDiff ? '✓ 仅看差异行' : '仅看差异行'}</button>
                <button type='button' class='td-chip' data-action='pm-diff-back-select'>重选条目 (${selectedItems.length})</button>
              </div>
              <div class='td-picker-list td-scroll'>${cardsHtml}</div>
            </div>
            <div class='td-modal-foot'>
              <button type='button' class='td-btn' data-action='pm-diff-back-select'>修改选择</button>
              <button type='button' class='td-btn primary' data-action='close-preview'>完成</button>
            </div>
          </div>`;
        uiCtx.syncOverlayBounds();
        return true;
      }

      dc.step = 'select';
      const scope = dc.scopeFilter || 'all';
      const q = (dc.search || '').trim().toLowerCase();
      const visible = allEntries.filter((it) => {
        if (scope === 'prompts' && it.listName !== 'prompts') return false;
        if (scope === 'unused' && it.listName !== 'prompts_unused') return false;
        if (scope === 'selected' && !selectedSet.has(it.key)) return false;
        if (!q) return true;
        return it.badge.toLowerCase().includes(q) || it.name.toLowerCase().includes(q) || it.content.toLowerCase().includes(q);
      });

      const rowsHtml = visible.map((it) => {
        const checked = selectedSet.has(it.key);
        const orderIdx = checked ? dc.selectedKeys.indexOf(it.key) + 1 : 0;
        const isBase = checked && (dc.baseKey ? dc.baseKey === it.key : orderIdx === 1);
        return `
          <div class='td-picker-row ${checked ? 'checked' : ''}' style='min-height:40px;padding:7px 10px;'>
            <div class='td-picker-left'>
              <input type='checkbox' class='td-checkbox' data-action='pm-diff-toggle-key' data-key='${escapeHtml(it.key)}' ${checked ? 'checked' : ''} />
              <span class='td-idx-badge'>${escapeHtml(it.badge)}</span>
              <span class='td-item-name' style='font-size:13px;' title='${escapeHtml(it.name)}'>${escapeHtml(it.name)}</span>
            </div>
            <div style='display:flex;align-items:center;gap:5px;flex-shrink:0;'>
              ${isBase ? "<span class='td-mode-tag single'>基准</span>" : (checked ? `<button type='button' class='td-btn xs' data-action='pm-diff-set-base' data-key='${escapeHtml(it.key)}'>设为基准</button>` : '')}
              <span class='td-src-badge'>${it.prompt.enabled ? '开' : '关'} · ${it.content.length}字</span>
            </div>
          </div>`;
      }).join('') || "<div class='td-group-empty'>无匹配条目</div>";

      previewLayerEl.classList.add('is-open');
      previewLayerEl.innerHTML = `
        <div class='td-modal td-modal-tall'>
          <div class='td-modal-head'>
            <div class='td-modal-title'>自由 Diff 比对 · 选择条目（仅正文）</div>
            <div class='td-modal-head-actions'>
              <button type='button' class='td-icon-btn' data-action='open-help' data-help-key='pmDiffCompare' title='功能说明'>${ICONS.help}</button>
              <button type='button' class='td-icon-btn' data-action='close-preview'>${ICONS.close}</button>
            </div>
          </div>
          <div class='td-modal-body td-picker-body' style='gap:7px;'>
            <div style='font-size:12px;color:var(--td-text-muted);flex-shrink:0;'>自由勾选 2 个或更多条目（可跨主列表与未添加池），仅比对条目提示词正文。</div>
            <input class='td-input' id='td-pm-diff-search' type='text' placeholder='搜索序号、条目名称或正文内容...' value='${escapeHtml(dc.search || '')}' style='height:34px;font-size:13px;' />
            <div class='td-filter-bar'>
              <button type='button' class='td-chip ${scope === 'all' ? 'active' : ''}' data-action='pm-diff-set-scope' data-scope='all'>全部</button>
              <button type='button' class='td-chip ${scope === 'prompts' ? 'active' : ''}' data-action='pm-diff-set-scope' data-scope='prompts'>主列表</button>
              <button type='button' class='td-chip ${scope === 'unused' ? 'active' : ''}' data-action='pm-diff-set-scope' data-scope='unused'>未添加池</button>
              <button type='button' class='td-chip ${scope === 'selected' ? 'active' : ''}' data-action='pm-diff-set-scope' data-scope='selected'>已选 (${dc.selectedKeys.length})</button>
              ${dc.selectedKeys.length > 0 ? `<button type='button' class='td-chip' data-action='pm-diff-clear-sel'>清空已选</button>` : ''}
            </div>
            <div class='td-picker-list td-scroll'>${rowsHtml}</div>
          </div>
          <div class='td-modal-foot'>
            <span style='margin-right:auto;font-size:12px;color:var(--td-text-muted);'>已选 ${dc.selectedKeys.length} 项（至少选 2 项）</span>
            <button type='button' class='td-btn' data-action='close-preview'>取消</button>
            <button type='button' class='td-btn primary' data-action='pm-diff-start' ${dc.selectedKeys.length < 2 ? 'disabled' : ''}>开始比对 (${dc.selectedKeys.length})</button>
          </div>
        </div>`;
      uiCtx.syncOverlayBounds();
      return true;
    }

    return false;
  },

  handleClick(e, actionEl, action) {
    const modalLayerEl = uiCtx.getModalLayer();
    const previewLayerEl = uiCtx.getPreviewLayer();

    if (action === 'open-preset-manager') {
      withBtnLoading(actionEl, () => { state.modal = { type: 'presetManager', query: '' }; uiCtx.renderModal(); }, '加载中...');
      return true;
    }
    if (action === 'pm-import' && state.modal?.type === 'presetManager') {
      modalLayerEl?.querySelector('#td-pm-import-file')?.click();
      return true;
    }
    if (action === 'pm-discard-detail-draft') {
      const name = actionEl.getAttribute('data-name') || '';
      clearDetailEditDraft('preset', name);
      uiCtx.renderModal();
      notify('info', '已丢弃预设编辑草稿');
      return true;
    }
    if (action === 'pm-resume-detail-draft') {
      const name = actionEl.getAttribute('data-name') || '';
      const draft = getDetailEditDraft('preset', name);
      if (!draft) { notify('warning', '未找到对应草稿'); return true; }
      withBtnLoading(actionEl, () => {
        try {
          const liveData = getPresetDetail(name);
          const liveRegexes = getPresetRegexes(name, liveData);
          state.modal = {
            type: 'presetDetail',
            presetName: name,
            data: draft.data || liveData,
            regexes: Array.isArray(draft.regexes) ? draft.regexes : liveRegexes,
            savedSnapshot: JSON.stringify(liveData),
            savedRegexSnapshot: JSON.stringify(liveRegexes),
            tab: 'prompts',
            query: '',
            dirty: true,
            toolsOpen: false,
            batchMode: false,
            selectedIdx: new Set(),
            prevManagerState: state.modal?.type === 'presetManager' ? { query: state.modal.query || '' } : null,
          };
          uiCtx.renderModal();
          notify('info', '已恢复上次未保存的预设编辑草稿');
        } catch (err) {
          logError('恢复预设草稿失败', err);
          notify('error', err.message || String(err));
        }
      }, '恢复中...');
      return true;
    }
    if (action === 'pm-load') {
      const nextPreset = actionEl.getAttribute('data-name');
      if (!nextPreset) return true;
      const doSwitch = () => withBtnLoading(actionEl, () => {
        uiCtx.performSwitchPreset(nextPreset);
        return new Promise((r) => setTimeout(r, 180)).then(() => { if (state.modal?.type === 'presetManager') uiCtx.renderModal(); });
      }, '加载中...');
      const prevName = state.presetName;
      if (prevName && prevName !== nextPreset && hasUnsavedPresetChanges(prevName)) {
        let diffDetails = [];
        try {
          const prevDetail = getPresetDetail(prevName);
          const inUseDetail = getPresetDetail('in_use');
          diffDetails = describePresetChanges(
            prevDetail,
            inUseDetail,
            getPresetRegexes(prevName, prevDetail),
            getPresetRegexes('in_use', inUseDetail),
          ).lines;
        } catch (err) {}
        openConfirm({
          title: '检测到未保存的预设修改',
          message: `当前预设「${prevName}」与原预设文件存在以下变动，切换至「${nextPreset}」前是否保存？`,
          details: diffDetails,
          confirmText: '保存并切换',
          confirmClass: 'primary',
          extraButton: { text: '仅切换', className: 'warn', onClick: doSwitch },
          onConfirm: () => {
            withBtnLoading(actionEl, () => saveInUseToPreset(prevName).then(() => {
              uiCtx.performSwitchPreset(nextPreset);
              return new Promise((r) => setTimeout(r, 180)).then(() => { if (state.modal?.type === 'presetManager') uiCtx.renderModal(); });
            }).catch((err) => {
              logError('保存预设修改失败', err);
              notify('error', `保存失败: ${err.message || err}`);
            }), '保存中...');
          },
        });
        return true;
      }
      doSwitch();
      return true;
    }
    if (action === 'pm-save-inuse-back') {
      const name = actionEl.getAttribute('data-name');
      let diffRes = { hasChanges: false, count: 0, lines: [] };
      try {
        const savedDetail = getPresetDetail(name);
        const inUseDetail = getPresetDetail('in_use');
        diffRes = describePresetChanges(
          savedDetail,
          inUseDetail,
          getPresetRegexes(name, savedDetail),
          getPresetRegexes('in_use', inUseDetail),
        );
      } catch (err) {}
      openConfirm({
        title: `保存实时修改确认 · ${name}`,
        message: diffRes.hasChanges
          ? `确定要将以下 ${diffRes.count} 项实时变动保存回预设「${name}」吗？`
          : `确定要将当前实时预设保存回「${name}」吗？`,
        details: diffRes.lines,
        confirmText: '确认保存',
        confirmClass: 'primary',
        onConfirm: () => saveInUseToPreset(name)
          .then(() => refreshAllCatalogs())
          .then(() => {
            uiCtx.renderMain();
            if (state.modal?.type === 'presetManager') uiCtx.renderModal();
          })
          .catch((err) => { logError('保存实时修改回预设失败', err); notify('error', err.message || String(err)); }),
      });
      return true;
    }
    if (action === 'pm-save-inuse-as') {
      openPrompt({
        title: '另存实时预设',
        placeholder: '请输入新预设名称',
        defaultValue: `${state.presetName || '预设'}-副本`,
        confirmText: '保存',
        onConfirm: (rawName) => {
          const name = (rawName || '').trim();
          if (!name) return;
          createNewPresetSafe(name, 'in_use').then(() => refreshAllCatalogs()).then(() => { uiCtx.renderMain(); uiCtx.renderModal(); }).catch((err) => { logError('另存预设失败', err); notify('error', err.message || String(err)); });
        },
      });
      return true;
    }
    if (action === 'pm-duplicate') {
      const src = actionEl.getAttribute('data-name');
      openPrompt({
        title: `复制预设 · ${src}`,
        placeholder: '请输入副本预设名称',
        defaultValue: `${src}-副本`,
        confirmText: '复制',
        onConfirm: (rawName) => {
          const name = (rawName || '').trim();
          if (!name) return;
          withBtnLoading(actionEl, () => createNewPresetSafe(name, src).then(() => refreshAllCatalogs()).then(() => { uiCtx.renderMain(); uiCtx.renderModal(); }).catch((err) => { logError('复制预设失败', err); notify('error', err.message || String(err)); }));
        },
      });
      return true;
    }
    if (action === 'pm-rename') {
      const oldName = actionEl.getAttribute('data-name');
      openPrompt({
        title: `重命名预设 · ${oldName}`,
        placeholder: '请输入新预设名称',
        defaultValue: oldName,
        confirmText: '重命名',
        onConfirm: (rawName) => {
          const newName = (rawName || '').trim();
          if (!newName || newName === oldName) return;
          withBtnLoading(actionEl, () => renameSavedPresetSafe(oldName, newName).then(() => refreshAllCatalogs()).then(() => { uiCtx.renderMain(); uiCtx.renderModal(); }).catch((err) => { logError('重命名预设失败', err); notify('error', err.message || String(err)); }));
        },
      });
      return true;
    }
    if (action === 'pm-export') {
      const name = actionEl.getAttribute('data-name');
      withBtnLoading(actionEl, () => {
        try {
          const rawPayload = getRawPresetForExport(name);
          state.selectPopup = {
            type: 'presetExport',
            presetName: name,
            rawPayload,
            stripApiMeta: true,
            stripExtensionVars: true,
            redactTextSecrets: true,
            showPreview: false,
          };
          uiCtx.renderSelectPopup();
        } catch (err) {
          logError('读取待导出预设失败', err);
          notify('error', err.message || String(err));
        }
      });
      return true;
    }
    if (action === 'pm-exp-toggle-preview' && state.selectPopup?.type === 'presetExport') {
      state.selectPopup.showPreview = !state.selectPopup.showPreview;
      uiCtx.renderSelectPopup();
      return true;
    }
    if (action === 'pm-exp-confirm' && state.selectPopup?.type === 'presetExport') {
      const sp = state.selectPopup;
      withBtnLoading(actionEl, () => {
        try {
          exportPresetFile(sp.presetName, {
            stripApiMeta: !!sp.stripApiMeta,
            stripExtensionVars: !!sp.stripExtensionVars,
            redactTextSecrets: !!sp.redactTextSecrets,
          });
          state.selectPopup = null;
          uiCtx.renderSelectPopup();
        } catch (err) {
          logError('导出预设失败', err);
          notify('error', err.message || String(err));
        }
      }, '导出中...');
      return true;
    }
    if (action === 'pm-delete') {
      const name = actionEl.getAttribute('data-name');
      openConfirm({
        title: '删除预设确认', message: `确定要永久删除预设「${name}」吗？`, confirmText: '确认删除',
        onConfirm: () => deleteSavedPresetSafe(name).then(() => refreshAllCatalogs()).then(() => { uiCtx.renderMain(); uiCtx.renderModal(); }).catch((err) => { logError('删除预设失败', err); notify('error', err.message || String(err)); }),
      });
      return true;
    }
    if (action === 'pm-open-detail') {
      const name = actionEl.getAttribute('data-name');
      const prevManagerState = state.modal?.type === 'presetManager'
        ? {
            query: state.modal.query || '',
            scrollTop: modalLayerEl?.querySelector('.td-picker-list')?.scrollTop || 0,
          }
        : null;
      withBtnLoading(actionEl, () => {
        try {
          const detailData = getPresetDetail(name);
          const regexes = getPresetRegexes(name, detailData);
          state.modal = {
            type: 'presetDetail',
            presetName: name,
            data: detailData,
            regexes,
            savedSnapshot: JSON.stringify(detailData),
            savedRegexSnapshot: JSON.stringify(regexes),
            tab: 'prompts',
            query: '',
            dirty: false,
            toolsOpen: false,
            batchMode: false,
            selectedIdx: new Set(),
            prevManagerState,
          };
          uiCtx.renderModal();
        } catch (err) { logError('读取预设详情失败', err); notify('error', err.message || String(err)); }
      }, '读取中...');
      return true;
    }
    if (action === 'pm-open-snapshots' && state.modal?.type === 'presetDetail') {
      const targetPreset = state.modal.presetName === 'in_use' ? state.presetName : state.modal.presetName;
      state.selectPopup = {
        type: 'quickSnapshot',
        kind: 'preset',
        targetName: targetPreset,
        mode: 'state',
        name: '',
        note: '',
      };
      uiCtx.renderSelectPopup();
      return true;
    }
    if (action === 'pm-back-list' && state.modal?.type === 'presetDetail') {
      const prev = state.modal.prevManagerState;
      confirmDiscardDirtyModal(() => {
        state.modal = {
          type: 'presetManager',
          query: prev?.query || '',
          toolsOpen: false,
          _pendingScrollTop: prev?.scrollTop || 0,
        };
        uiCtx.renderModal();
      });
      return true;
    }
    if (action === 'pm-detail-tab' && state.modal?.type === 'presetDetail') { state.modal.tab = actionEl.getAttribute('data-tab') || 'prompts'; state.modal.selectedIdx = new Set(); uiCtx.renderModal(); return true; }
    if (action === 'pm-clear-detail-search' && state.modal?.type === 'presetDetail') { state.modal.query = ''; uiCtx.renderModal(); return true; }
    if (action === 'pm-jump-idx' && state.modal?.type === 'presetDetail') {
      const list = state.modal.tab === 'regex'
        ? (state.modal.regexes || [])
        : (state.modal.data[state.modal.tab === 'unused' ? 'prompts_unused' : 'prompts'] || []);
      const num = Number(modalLayerEl?.querySelector('#td-pm-jump-idx')?.value);
      if (Number.isNaN(num) || num < 1 || num > list.length) {
        notify('warning', `请输入 1 ~ ${list.length} 之间的有效序号`);
        return true;
      }
      const targetIdx = Math.floor(num) - 1;
      const scrollToRow = () => {
        const box = modalLayerEl?.querySelector('.td-picker-list');
        const row = box?.querySelector(`.td-mgr-row[data-idx='${targetIdx}']`);
        if (!box || !row) return;
        const boxRect = box.getBoundingClientRect();
        const rowRect = row.getBoundingClientRect();
        box.scrollTo({ top: box.scrollTop + (rowRect.top - boxRect.top) - 8, behavior: 'smooth' });
        row.style.transition = 'box-shadow 0.25s ease';
        row.style.boxShadow = '0 0 0 2px var(--td-accent)';
        setTimeout(() => { if (row.isConnected) row.style.boxShadow = ''; }, 1600);
      };
      if (!modalLayerEl?.querySelector(`.td-mgr-row[data-idx='${targetIdx}']`) && (state.modal.query || '').trim()) {
        state.modal.query = '';
        uiCtx.renderModal();
        requestAnimationFrame(scrollToRow);
      } else {
        scrollToRow();
      }
      return true;
    }
    if (action === 'pm-toggle-batch' && state.modal?.type === 'presetDetail') {
      state.modal.batchMode = !state.modal.batchMode; state.modal.selectedIdx = new Set(); uiCtx.renderModal(); return true;
    }
    if (action === 'pm-batch-check' && state.modal?.type === 'presetDetail') {
      const idx = Number(actionEl.getAttribute('data-idx'));
      if (state.modal.selectedIdx.has(idx)) state.modal.selectedIdx.delete(idx);
      else state.modal.selectedIdx.add(idx);
      actionEl.closest('.td-mgr-row')?.classList.toggle('is-active', state.modal.selectedIdx.has(idx));
      const batchBtn = modalLayerEl?.querySelector("[data-action='pm-toggle-batch']");
      if (batchBtn) batchBtn.textContent = `退出批量 (已选 ${state.modal.selectedIdx.size})`;
      return true;
    }
    if (action === 'pm-batch-move' && state.modal?.type === 'presetDetail') {
      const indices = Array.from(state.modal.selectedIdx || []);
      if (indices.length === 0) { notify('warning', '请先勾选要移动的条目'); return true; }
      const listName = state.modal.tab === 'regex'
        ? 'regex'
        : (state.modal.tab === 'unused' ? 'prompts_unused' : 'prompts');
      state.selectPopup = { type: 'movePromptTarget', mode: 'move', listName, fromIndices: indices };
      uiCtx.renderSelectPopup();
      return true;
    }
    if (action === 'pm-batch-join' && state.modal?.type === 'presetDetail' && state.modal.tab === 'unused') {
      const indices = Array.from(state.modal.selectedIdx || []);
      if (indices.length === 0) { notify('warning', '请先勾选要加入主列表的条目'); return true; }
      state.selectPopup = { type: 'movePromptTarget', mode: 'insertFromUnused', listName: 'prompts', fromIndices: indices };
      uiCtx.renderSelectPopup();
      return true;
    }
    if (action === 'pm-toggle-prompt' && state.modal?.type === 'presetDetail') {
      const list = state.modal.data[actionEl.getAttribute('data-list')], idx = Number(actionEl.getAttribute('data-idx'));
      if (list && list[idx]) {
        list[idx].enabled = !list[idx].enabled;
        const isDirty = syncPresetDetailDirty(state.modal);
        actionEl.classList.toggle('on', !!list[idx].enabled);
        const dirtyEl = modalLayerEl?.querySelector("[data-role='pm-dirty-label']");
        if (dirtyEl) dirtyEl.textContent = isDirty ? '有未保存修改' : '已同步';
      }
      return true;
    }
    if (action === 'pm-toggle-regex' && state.modal?.type === 'presetDetail') {
      const idx = Number(actionEl.getAttribute('data-idx'));
      const r = state.modal.regexes?.[idx];
      if (r) {
        r.enabled = !r.enabled;
        const isDirty = syncPresetDetailDirty(state.modal);
        actionEl.classList.toggle('on', !!r.enabled);
        const dirtyEl = modalLayerEl?.querySelector("[data-role='pm-dirty-label']");
        if (dirtyEl) dirtyEl.textContent = isDirty ? '有未保存修改' : '已同步';
      }
      return true;
    }
    if (action === 'pm-add-regex' && state.modal?.type === 'presetDetail') {
      state.previewKey = null; state.snapshotDetailId = null;
      state.previewCtx = { type: 'pmRegexEdit', idx: -1, isNew: true, regex: buildDefaultPresetRegex({}) };
      uiCtx.renderPreviewModal();
      return true;
    }
    if (action === 'pm-edit-regex' && state.modal?.type === 'presetDetail') {
      const idx = Number(actionEl.getAttribute('data-idx'));
      const r = state.modal.regexes?.[idx];
      if (!r) return true;
      state.previewKey = null; state.snapshotDetailId = null;
      state.previewCtx = { type: 'pmRegexEdit', idx, isNew: false, regex: JSON.parse(JSON.stringify(r)) };
      uiCtx.renderPreviewModal();
      return true;
    }
    if (action === 'pm-edit-regex-content' && state.modal?.type === 'presetDetail') {
      const idx = Number(actionEl.getAttribute('data-idx'));
      const r = state.modal.regexes?.[idx];
      if (!r) return true;
      state.previewKey = null; state.snapshotDetailId = null;
      state.previewCtx = { type: 'pmRegexContentEdit', idx, regex: JSON.parse(JSON.stringify(r)) };
      uiCtx.renderPreviewModal();
      return true;
    }
    if (action === 'pm-save-regex-content' && state.previewCtx?.type === 'pmRegexContentEdit' && state.modal?.type === 'presetDetail') {
      pushEditSnapshot(true);
      const snap = readPreviewSnapshot();
      const target = state.modal.regexes?.[state.previewCtx.idx];
      if (target && snap) {
        if (snap.name.trim()) target.script_name = snap.name.trim();
        target.find_regex = snap.find_regex ?? '';
        target.replace_string = snap.replace_string ?? '';
        state.modal.dirty = true;
      }
      clearEntryEditDraft(makeEntryDraftKey('pmRegexContent', state.modal.presetName, state.previewCtx.regex?.id || state.previewCtx.idx));
      state.previewCtx = null;
      uiCtx.renderPreviewModal();
      uiCtx.renderModal();
      return true;
    }
    if (action === 'pm-test-regex' && state.modal?.type === 'presetDetail') {
      const idx = Number(actionEl.getAttribute('data-idx'));
      const r = state.modal.regexes?.[idx];
      if (!r) return true;
      openRegexTestPreview({
        title: `#${idx + 1} ${r.script_name || r.id}`,
        findRegex: r.find_regex || '',
        replaceString: r.replace_string || '',
        trimStrings: r.trim_strings || [],
        onApplyBack: (next) => {
          const target = state.modal?.regexes?.[idx];
          if (target) {
            target.find_regex = next.find_regex;
            target.replace_string = next.replace_string;
            state.modal.dirty = true;
            uiCtx.renderModal();
          }
        },
      });
      return true;
    }
    if (action === 'pm-test-cur-regex' && state.previewCtx?.type === 'pmRegexContentEdit' && state.modal?.type === 'presetDetail') {
      const curCtx = state.previewCtx;
      curCtx._pendingBodyTop = previewLayerEl?.querySelector('.td-modal-body')?.scrollTop || 0;
      curCtx._pendingTextTop = previewLayerEl?.querySelector('#td-edit-replace-string')?.scrollTop || 0;
      const snap = readPreviewSnapshot();
      curCtx.regex.script_name = (snap?.name || '').trim() || curCtx.regex.script_name;
      curCtx.regex.find_regex = snap?.find_regex ?? '';
      curCtx.regex.replace_string = snap?.replace_string ?? '';
      openRegexTestPreview({
        title: curCtx.regex.script_name || `正则 #${curCtx.idx + 1}`,
        findRegex: curCtx.regex.find_regex,
        replaceString: curCtx.regex.replace_string,
        trimStrings: curCtx.regex.trim_strings || [],
        returnPreviewCtx: curCtx,
        onApplyBack: (next) => {
          curCtx.regex.find_regex = next.find_regex;
          curCtx.regex.replace_string = next.replace_string;
        },
      });
      return true;
    }
    if (action === 'pm-save-regex' && state.previewCtx?.type === 'pmRegexEdit' && state.modal?.type === 'presetDetail') {
      if (state.previewCtx.isNew) pushEditSnapshot(true);
      const snap = readPreviewSnapshot();
      const r = JSON.parse(JSON.stringify(state.previewCtx.regex));
      r.script_name = (snap?.name || '').trim() || r.script_name || '未命名正则';
      r.enabled = !!previewLayerEl?.querySelector('#td-pm-r-enabled')?.checked;
      Object.assign(r, readRegexAttrFields(previewLayerEl, 'td-pm-r'));
      if (state.previewCtx.isNew || previewLayerEl?.querySelector('#td-edit-find-regex')) {
        r.find_regex = snap?.find_regex ?? '';
      }
      if (state.previewCtx.isNew || previewLayerEl?.querySelector('#td-edit-replace-string')) {
        r.replace_string = snap?.replace_string ?? '';
      }
      state.modal.regexes = Array.isArray(state.modal.regexes) ? state.modal.regexes : [];
      if (state.previewCtx.isNew) {
        state.modal.regexes.push(r);
        clearEntryEditDraft(makeEntryDraftKey('pmNewRegex', state.modal.presetName));
      } else {
        state.modal.regexes[state.previewCtx.idx] = r;
      }
      state.modal.dirty = true;
      state.previewCtx = null;
      uiCtx.renderPreviewModal();
      uiCtx.renderModal();
      return true;
    }
    if (action === 'pm-del-regex' && state.modal?.type === 'presetDetail') {
      const idx = Number(actionEl.getAttribute('data-idx'));
      const r = state.modal.regexes?.[idx];
      if (!r) return true;
      openConfirm({
        title: '删除预设正则确认',
        message: `确定要从当前预设中永久删除正则 #${idx + 1}「${r.script_name || r.id}」吗？`,
        confirmText: '确认删除',
        onConfirm: () => { state.modal.regexes.splice(idx, 1); state.modal.dirty = true; uiCtx.renderModal(); },
      });
      return true;
    }
    if (action === 'pm-move-before' && state.modal?.type === 'presetDetail') {
      state.selectPopup = { type: 'movePromptTarget', mode: 'move', listName: actionEl.getAttribute('data-list'), fromIndices: [Number(actionEl.getAttribute('data-idx'))] };
      uiCtx.renderSelectPopup();
      return true;
    }
    if (action === 'pm-swap-pool' && state.modal?.type === 'presetDetail') {
      const listName = actionEl.getAttribute('data-list'), idx = Number(actionEl.getAttribute('data-idx'));
      const p = state.modal.data[listName]?.[idx]; if (!p) return true;
      if (listName === 'prompts_unused') {
        state.selectPopup = { type: 'movePromptTarget', mode: 'insertFromUnused', listName: 'prompts', fromIndices: [idx] };
        uiCtx.renderSelectPopup();
        return true;
      }
      openConfirm({
        title: '移入未添加池确认', message: `确定要将条目 #${idx + 1}「${p.name || p.id}」移入未添加池吗？`, confirmText: '确认移动', confirmClass: 'warn',
        onConfirm: () => {
          const [moved] = state.modal.data.prompts.splice(idx, 1);
          if (moved) { state.modal.data.prompts_unused.push(moved); state.modal.dirty = true; uiCtx.renderModal(); }
        },
      });
      return true;
    }
    if (action === 'pm-del-prompt' && state.modal?.type === 'presetDetail') {
      const listName = actionEl.getAttribute('data-list'), idx = Number(actionEl.getAttribute('data-idx'));
      const p = state.modal.data[listName]?.[idx]; if (!p) return true;
      openConfirm({
        title: '删除预设条目确认', message: `确定要从当前预设中永久删除条目 #${idx + 1}「${p.name || p.id}」吗？`, confirmText: '确认删除',
        onConfirm: () => { state.modal.data[listName].splice(idx, 1); state.modal.dirty = true; uiCtx.renderModal(); },
      });
      return true;
    }
    if (action === 'pm-edit-content' && state.modal?.type === 'presetDetail') {
      const listName = actionEl.getAttribute('data-list') || 'prompts', idx = Number(actionEl.getAttribute('data-idx'));
      const p = state.modal.data[listName]?.[idx]; if (!p) return true;
      state.previewKey = null; state.snapshotDetailId = null;
      state.previewCtx = { type: 'pmContentEdit', listName, idx, prompt: JSON.parse(JSON.stringify(p)) };
      uiCtx.renderPreviewModal();
      return true;
    }
    if (action === 'pm-save-content' && state.previewCtx?.type === 'pmContentEdit' && state.modal?.type === 'presetDetail') {
      pushEditSnapshot(true);
      const snap = readPreviewSnapshot(), target = state.modal.data[state.previewCtx.listName]?.[state.previewCtx.idx];
      if (target && snap) {
        if (snap.name.trim()) target.name = snap.name.trim();
        if (typeof target.content === 'string' || snap.content.length > 0 || !PRESET_SYSTEM_IDS.has(target.id)) target.content = snap.content;
        state.modal.dirty = true;
      }
      clearEntryEditDraft(makeEntryDraftKey('pmContent', state.modal.presetName, state.previewCtx.listName, state.previewCtx.prompt?.id || state.previewCtx.idx));
      state.previewCtx = state.previewCtx.returnPreviewCtx || null;
      uiCtx.renderPreviewModal();
      uiCtx.renderModal();
      return true;
    }
    if (action === 'pm-add-prompt' && state.modal?.type === 'presetDetail') {
      const listName = actionEl.getAttribute('data-list') || 'prompts';
      state.previewKey = null; state.snapshotDetailId = null;
      state.previewCtx = { type: 'pmPromptEdit', listName, idx: -1, isNew: true, prompt: buildNewPromptEntry({}) };
      uiCtx.renderPreviewModal();
      return true;
    }
    if (action === 'pm-edit-prompt' && state.modal?.type === 'presetDetail') {
      const listName = actionEl.getAttribute('data-list') || 'prompts', idx = Number(actionEl.getAttribute('data-idx'));
      const p = state.modal.data[listName]?.[idx]; if (!p) return true;
      state.previewKey = null; state.snapshotDetailId = null;
      state.previewCtx = { type: 'pmPromptEdit', listName, idx, isNew: false, prompt: JSON.parse(JSON.stringify(p)) };
      uiCtx.renderPreviewModal();
      return true;
    }
    if (action === 'pm-save-prompt' && state.previewCtx?.type === 'pmPromptEdit' && state.modal?.type === 'presetDetail') {
      if (state.previewCtx.isNew) pushEditSnapshot(true);
      const snap = readPreviewSnapshot(), p = JSON.parse(JSON.stringify(state.previewCtx.prompt));
      p.name = (snap?.name || '').trim() || p.name || '未命名条目';
      p.enabled = !!previewLayerEl?.querySelector('#td-pm-p-enabled')?.checked;
      p.role = previewLayerEl?.querySelector('#td-pm-p-role')?.value || 'system';
      const posType = previewLayerEl?.querySelector('#td-pm-p-postype')?.value || 'relative';
      if (!PRESET_SYSTEM_IDS.has(p.id) || p.position) {
        p.position = posType === 'in_chat'
          ? { type: 'in_chat', depth: Number(previewLayerEl?.querySelector('#td-pm-p-depth')?.value) || 0, order: Number(previewLayerEl?.querySelector('#td-pm-p-order')?.value) || 100 }
          : { type: 'relative' };
      }
      if (previewLayerEl?.querySelector('#td-edit-content')) {
        const contentVal = snap?.content ?? '';
        if (typeof p.content === 'string' || contentVal.length > 0 || !PRESET_SYSTEM_IDS.has(p.id)) p.content = contentVal;
      }
      const targetList = state.modal.data[state.previewCtx.listName];
      if (state.previewCtx.isNew) {
        targetList.push(p);
        clearEntryEditDraft(makeEntryDraftKey('pmNewPrompt', state.modal.presetName, state.previewCtx.listName));
      } else {
        targetList[state.previewCtx.idx] = p;
      }
      state.modal.dirty = true; state.previewCtx = null; uiCtx.renderPreviewModal(); uiCtx.renderModal();
      return true;
    }
    if (action === 'pm-save-detail' && state.modal?.type === 'presetDetail') {
      const m = state.modal;
      let diffRes = { hasChanges: false, count: 0, lines: [] };
      try {
        const baseData = m.savedSnapshot ? JSON.parse(m.savedSnapshot) : getPresetDetail(m.presetName);
        const baseRegexes = m.savedRegexSnapshot ? JSON.parse(m.savedRegexSnapshot) : [];
        diffRes = describePresetChanges(baseData, m.data, baseRegexes, m.regexes || []);
      } catch (err) {}
      const targetLabel = m.presetName === 'in_use' ? `实时预设 (${state.presetName})` : m.presetName;
      openConfirm({
        title: `保存预设确认 · ${targetLabel}`,
        message: diffRes.hasChanges
          ? `检测到以下 ${diffRes.count} 项变动，确定要保存并持久化到预设「${targetLabel}」吗？`
          : `当前未检测到预设「${targetLabel}」有变动，确定仍要重新保存吗？`,
        details: diffRes.lines,
        confirmText: '确认保存',
        confirmClass: 'primary',
        onConfirm: () => {
          persistPresetDetailChanges(m).then(() => {
            notify('success', `已保存预设「${m.presetName}」`);
            return refreshAllCatalogs();
          }).then(() => { uiCtx.renderMain(); uiCtx.renderModal(); }).catch((err) => { logError('保存预设详情失败', err); notify('error', `保存失败: ${err.message || err}`); });
        },
      });
      return true;
    }
    if (action === 'pm-open-var-check' && state.modal?.type === 'presetDetail') {
      withBtnLoading(actionEl, () => {
        state.previewKey = null; state.snapshotDetailId = null;
        state.previewCtx = { type: 'pmVarCheck', tab: 'vars', filter: 'all', query: '', targetSpec: '' };
        uiCtx.renderPreviewModal();
      }, '检测中...');
      return true;
    }
    if (action === 'pm-open-ai-edit' && state.modal?.type === 'presetDetail') {
      state.previewKey = null; state.snapshotDetailId = null;
      state.previewCtx = createAiEditPreviewCtx('pmAiEdit');
      uiCtx.renderPreviewModal();
      return true;
    }
    if (action === 'pm-open-diff-compare' && state.modal?.type === 'presetDetail') {
      state.previewKey = null; state.snapshotDetailId = null;
      const listName = state.modal.tab === 'unused' ? 'prompts_unused' : 'prompts';
      const batchKeys = state.modal.batchMode && state.modal.selectedIdx?.size >= 2
        ? Array.from(state.modal.selectedIdx).sort((a, b) => a - b).map((i) => `${listName}::${i}`)
        : [];
      withBtnLoading(actionEl, () => {
        state.previewCtx = {
          type: 'pmDiffCompare',
          step: batchKeys.length >= 2 ? 'compare' : 'select',
          selectedKeys: batchKeys,
          baseKey: batchKeys[0] || '',
          pairKeyA: batchKeys[0] || '',
          pairKeyB: batchKeys[1] || '',
          compareMode: 'base',
          scopeFilter: 'all',
          search: '',
          onlyDiffLines: false,
          collapsedKeys: new Set(),
        };
        uiCtx.renderPreviewModal();
      }, '比对中...');
      return true;
    }
    if (state.previewCtx?.type === 'pmDiffCompare' && state.modal?.type === 'presetDetail') {
      const dc = state.previewCtx;
      if (action === 'pm-diff-set-base') {
        e.stopPropagation();
        const k = actionEl.getAttribute('data-key');
        if (k) {
          if (!dc.selectedKeys.includes(k)) dc.selectedKeys.push(k);
          dc.baseKey = k;
          uiCtx.renderPreviewModal();
        }
        return true;
      }
      if (action === 'pm-diff-toggle-key') {
        const k = actionEl.getAttribute('data-key');
        if (!k) return true;
        const idx = dc.selectedKeys.indexOf(k);
        if (idx >= 0) {
          dc.selectedKeys.splice(idx, 1);
          if (dc.baseKey === k) dc.baseKey = dc.selectedKeys[0] || '';
        } else {
          dc.selectedKeys.push(k);
          if (!dc.baseKey) dc.baseKey = k;
        }
        uiCtx.renderPreviewModal();
        return true;
      }
      if (action === 'pm-diff-set-scope') { dc.scopeFilter = actionEl.getAttribute('data-scope') || 'all'; uiCtx.renderPreviewModal(); return true; }
      if (action === 'pm-diff-clear-sel') { dc.selectedKeys = []; dc.baseKey = ''; uiCtx.renderPreviewModal(); return true; }
      if (action === 'pm-diff-start') {
        if (dc.selectedKeys.length < 2) { notify('warning', '请至少选择 2 个条目进行比对'); return true; }
        dc.step = 'compare';
        if (!dc.selectedKeys.includes(dc.baseKey)) dc.baseKey = dc.selectedKeys[0];
        dc.pairKeyA = dc.baseKey;
        dc.pairKeyB = dc.selectedKeys.find((k) => k !== dc.pairKeyA) || dc.selectedKeys[1];
        uiCtx.renderPreviewModal();
        return true;
      }
      if (action === 'pm-diff-back-select') { dc.step = 'select'; uiCtx.renderPreviewModal(); return true; }
      if (action === 'pm-diff-set-mode') { dc.compareMode = actionEl.getAttribute('data-mode') === 'pair' ? 'pair' : 'base'; uiCtx.renderPreviewModal(); return true; }
      if (action === 'pm-diff-swap-ab') {
        const other = dc.selectedKeys.find((k) => k !== dc.baseKey);
        if (other) { dc.baseKey = other; uiCtx.renderPreviewModal(); }
        return true;
      }
      if (action === 'pm-diff-toggle-only-diff') { dc.onlyDiffLines = !dc.onlyDiffLines; uiCtx.renderPreviewModal(); return true; }
      if (action === 'pm-diff-toggle-card') {
        if (e.target.closest("[data-action='pm-diff-set-base']")) return true;
        const k = actionEl.getAttribute('data-key');
        if (!k) return true;
        if (!(dc.collapsedKeys instanceof Set)) dc.collapsedKeys = new Set();
        if (dc.collapsedKeys.has(k)) dc.collapsedKeys.delete(k);
        else dc.collapsedKeys.add(k);
        uiCtx.renderPreviewModal();
        return true;
      }
    }

    return false;
  },

  handleInput(e) {
    const target = e.target;
    if (!target) return false;
    const id = target.id || '';
    if (id === 'td-pm-search' && state.modal?.type === 'presetManager') { state.modal.query = target.value; schedulePresetRender(uiCtx.renderModal); return true; }
    if (id === 'td-pm-detail-search' && state.modal?.type === 'presetDetail') { state.modal.query = target.value; schedulePresetRender(uiCtx.renderModal); return true; }
    if (id === 'td-pm-jump-idx' && state.modal?.type === 'presetDetail') { state.modal.jumpVal = target.value; return true; }
    if (id === 'td-pm-diff-search' && state.previewCtx?.type === 'pmDiffCompare') { state.previewCtx.search = target.value; schedulePresetRender(uiCtx.renderPreviewModal); return true; }
    return false;
  },

  handleChange(e) {
    const target = e.target;
    if (!target) return false;
    const id = target.id || '';

    if (id === 'td-pm-import-file' && state.modal?.type === 'presetManager') {
      const file = target.files?.[0];
      if (!file) return true;
      const baseName = file.name.replace(/\.json$/i, '').trim() || '导入预设';
      const importBtn = uiCtx.getModalLayer()?.querySelector("[data-action='pm-import']");
      readFileTextSafe(file).then((rawText) => {
        const cleanText = String(rawText || '').replace(/^\uFEFF/, '');
        if (!cleanText.trim()) {
          throw new Error('文件内容为空，请确认文件已下载到本地');
        }
        const parsed = JSON.parse(cleanText);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          throw new Error('无效的预设 JSON 文件格式');
        }
        handlePresetImportFlow(baseName, cleanText, importBtn);
      }).catch((err) => {
        logError('读取导入预设文件失败', err);
        notify('error', `读取导入文件失败: ${err.message || err}`);
      }).finally(() => {
        target.value = '';
      });
      return true;
    }

    if (state.selectPopup?.type === 'presetExport') {
      if (id === 'td-pm-exp-api-meta') { state.selectPopup.stripApiMeta = !!target.checked; uiCtx.renderSelectPopup(); return true; }
      if (id === 'td-pm-exp-ext-vars') { state.selectPopup.stripExtensionVars = !!target.checked; uiCtx.renderSelectPopup(); return true; }
      if (id === 'td-pm-exp-redact-text') { state.selectPopup.redactTextSecrets = !!target.checked; uiCtx.renderSelectPopup(); return true; }
    }

    if (target.hasAttribute('data-pm-setting') && state.modal?.type === 'presetDetail') {
      const key = target.getAttribute('data-pm-setting'), ftype = target.getAttribute('data-ftype');
      if (ftype === 'bool') state.modal.data.settings[key] = !!target.checked;
      else if (ftype === 'number') state.modal.data.settings[key] = Number(target.value);
      else state.modal.data.settings[key] = target.value;
      const isDirty = syncPresetDetailDirty(state.modal);
      const dirtyEl = uiCtx.getModalLayer()?.querySelector("[data-role='pm-dirty-label']");
      if (dirtyEl) dirtyEl.textContent = isDirty ? '有未保存修改' : '已同步';
      return true;
    }

    if (state.previewCtx?.type === 'pmDiffCompare') {
      const dc = state.previewCtx;
      if (id === 'td-pm-diff-base-sel') { dc.baseKey = target.value; uiCtx.renderPreviewModal(); return true; }
      if (id === 'td-pm-diff-pair-a') { dc.pairKeyA = target.value; uiCtx.renderPreviewModal(); return true; }
      if (id === 'td-pm-diff-pair-b') { dc.pairKeyB = target.value; uiCtx.renderPreviewModal(); return true; }
    }

    return false;
  },
};
