import {
  escapeHtml, notify, cloneWorldbookEntry, formatKeysInput, parseKeysInput,
  callTH, logError,
} from './utils.js';
import { state, serializeRegExpDeep, reviveRegExpDeep } from './store.js';
import { refreshWorldbookCatalog } from './catalog.js';
import { describeWorldbookChanges } from './worldbook-merge.js';
import {
  WB_POSITION_OPTIONS, getWorldbookBindingsSnapshot, toggleGlobalWorldbook,
  toggleCharPrimaryWorldbook, toggleCharAdditionalWorldbook, bindChatWorldbookSafe,
  createWorldbookSafe, renameWorldbookSafe,
  deleteWorldbookSafe, exportWorldbookFile,
  detectDuplicateWorldbooks, importWorldbookDataSafe,
  buildDefaultWorldbookEntry, disableAllRecursionInEntries,
} from './worldbook-manager.js';
import {
  ICONS, uiCtx, openConfirm, confirmBySetting, openPrompt, withBtnLoading, confirmDiscardDirtyModal, focusListRow,
  editHistory, readPreviewSnapshot, updatePreviewHistoryButtons, pushEditSnapshot,
} from './ui-common.js';
import { renderQuickInsertHtml } from './ui-snippets.js';
import { renderSearchableTextareaHtml, bindEditorSearchEvents } from './ui-editor-search.js';
import {
  makeEntryDraftKey, renderEntryDraftBannerHtml, clearEntryEditDraft,
  scheduleDetailEditDraftSave, getDetailEditDraftsByKind, getDetailEditDraft, clearDetailEditDraft,
} from './edit-draft.js';
import { createAiEditPreviewCtx } from './ui-ai-assistant.js';

let wbSearchRenderTimer = null;

function scheduleWbRender(renderFn) {
  if (wbSearchRenderTimer) clearTimeout(wbSearchRenderTimer);
  wbSearchRenderTimer = setTimeout(() => {
    wbSearchRenderTimer = null;
    renderFn();
  }, 120);
}

function serializeWbEntries(entries) {
  return JSON.stringify(serializeRegExpDeep(entries || []));
}

function syncWbDetailDirty(m) {
  if (!m || m.type !== 'worldbookDetail') return false;
  if (typeof m.savedSnapshot === 'string') {
    m.dirty = serializeWbEntries(m.entries) !== m.savedSnapshot;
  }
  if (m.dirty) {
    scheduleDetailEditDraftSave('worldbook', m.bookName, { entries: m.entries });
  }
  return !!m.dirty;
}

function escapeRegExpLiteral(str) {
  return String(str || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function buildWbBatchMatcher(findText, useRegex, caseSensitive) {
  const raw = String(findText || '');
  if (!raw) return { regex: null, error: '' };
  if (!useRegex) {
    return { regex: new RegExp(escapeRegExpLiteral(raw), caseSensitive ? 'g' : 'gi'), error: '' };
  }
  try {
    const m = raw.match(/^\/([\s\S]*)\/([gimsuydv]*)$/);
    let pattern = m ? m[1] : raw;
    let flags = m ? m[2] : '';
    if (!flags.includes('g')) flags += 'g';
    if (!caseSensitive && !flags.includes('i')) flags += 'i';
    return { regex: new RegExp(pattern, flags), error: '' };
  } catch (err) {
    return { regex: null, error: err?.message || String(err) };
  }
}

function countAndReplaceText(text, matcher, replaceText, useRegex) {
  const src = String(text ?? '');
  if (!src || !matcher) return { count: 0, next: src };
  let count = 0;
  const re = new RegExp(matcher.source, matcher.flags);
  const next = src.replace(re, (...args) => {
    count++;
    if (!useRegex) return replaceText;
    const full = args[0];
    const hasGroupsObj = typeof args[args.length - 1] === 'object' && args[args.length - 1] !== null;
    const offset = Number(hasGroupsObj ? args[args.length - 3] : args[args.length - 2]) || 0;
    const captures = hasGroupsObj ? args.slice(1, -3) : args.slice(1, -2);
    const groupsObj = hasGroupsObj ? args[args.length - 1] : null;
    return String(replaceText).replace(/\$([1-9]\d*|&|\$|`|'|<([^>]+)>)/g, (tok, key, gName) => {
      if (key === '$') return '$';
      if (key === '&') return full;
      if (key === '`') return src.slice(0, offset);
      if (key === "'") return src.slice(offset + full.length);
      if (gName) return (groupsObj && groupsObj[gName] !== undefined) ? String(groupsObj[gName]) : '';
      const idx = Number(key) - 1;
      return (idx >= 0 && idx < captures.length) ? String(captures[idx] ?? '') : tok;
    });
  });
  return { count, next };
}

function computeWbBatchReplacePreview(m, ctx) {
  const entries = m?.entries || [];
  const q = (m?.query || '').trim().toLowerCase();
  const selectedSet = m?.selectedIdx instanceof Set ? m.selectedIdx : new Set();
  const scope = ctx.scope || 'all';
  const fields = ctx.fields || { content: true, name: true, keys: true, secKeys: false };
  const { regex, error } = buildWbBatchMatcher(ctx.findText, ctx.useRegex, ctx.caseSensitive);
  if (error) return { valid: false, error, matches: [], totalHits: 0 };
  if (!regex) return { valid: true, error: '', matches: [], totalHits: 0 };

  const matches = [];
  let totalHits = 0;

  entries.forEach((entry, idx) => {
    if (scope === 'selected' && !selectedSet.has(idx)) return;
    if (scope === 'visible' && q) {
      const hitQ = `#${idx + 1}`.includes(q)
        || (entry.name || '').toLowerCase().includes(q)
        || (entry.content || '').toLowerCase().includes(q)
        || formatKeysInput(entry.strategy?.keys).toLowerCase().includes(q);
      if (!hitQ) return;
    }

    const fieldTags = [];
    let entryHits = 0;
    let snippet = '';

    if (fields.name && typeof entry.name === 'string') {
      const r = countAndReplaceText(entry.name, regex, ctx.replaceText, ctx.useRegex);
      if (r.count > 0) {
        entryHits += r.count;
        fieldTags.push(`标题×${r.count}`);
        if (!snippet) snippet = `${entry.name} → ${r.next}`;
      }
    }
    if (fields.content && typeof entry.content === 'string') {
      const r = countAndReplaceText(entry.content, regex, ctx.replaceText, ctx.useRegex);
      if (r.count > 0) {
        entryHits += r.count;
        fieldTags.push(`正文×${r.count}`);
        if (!snippet) {
          const line = entry.content.split('\n').find((ln) => new RegExp(regex.source, regex.flags.replace('g', '')).test(ln)) || '';
          snippet = line.trim().slice(0, 80);
        }
      }
    }
    if (fields.keys && Array.isArray(entry.strategy?.keys)) {
      let keyHits = 0;
      entry.strategy.keys.forEach((k) => {
        if (typeof k === 'string') {
          keyHits += countAndReplaceText(k, regex, ctx.replaceText, ctx.useRegex).count;
        }
      });
      if (keyHits > 0) {
        entryHits += keyHits;
        fieldTags.push(`主关键词×${keyHits}`);
      }
    }
    if (fields.secKeys && Array.isArray(entry.strategy?.keys_secondary?.keys)) {
      let secHits = 0;
      entry.strategy.keys_secondary.keys.forEach((k) => {
        if (typeof k === 'string') {
          secHits += countAndReplaceText(k, regex, ctx.replaceText, ctx.useRegex).count;
        }
      });
      if (secHits > 0) {
        entryHits += secHits;
        fieldTags.push(`次关键词×${secHits}`);
      }
    }

    if (entryHits > 0) {
      if (!ctx.excludedIndices?.has(idx)) totalHits += entryHits;
      matches.push({ idx, entry, entryHits, fieldTags, snippet });
    }
  });

  return { valid: true, error: '', matches, totalHits };
}

export const worldbooksUiModule = {
  confirmDirty(onProceed) {
    const m = state.modal;
    if (!m || m.type !== 'worldbookDetail' || !syncWbDetailDirty(m)) return false;
    let diffDetails = [];
    try {
      const baseEntries = m.savedSnapshot ? reviveRegExpDeep(JSON.parse(m.savedSnapshot)) : [];
      diffDetails = describeWorldbookChanges(baseEntries, m.entries).lines;
    } catch (err) {}
    confirmBySetting('discardDraft', {
      title: '未保存修改确认',
      message: `世界书「${m.bookName}」有以下未保存变动，关闭后将会丢失，是否保存？`,
      details: diffDetails,
      confirmText: '放弃修改',
      confirmClass: 'danger',
      extraButton: {
        text: '保存并关闭',
        className: 'primary',
        onClick: () => {
          callTH('replaceWorldbook', m.bookName, m.entries, { render: 'debounced' })
            .then(() => {
              m.savedSnapshot = serializeWbEntries(m.entries);
              m.dirty = false;
              clearDetailEditDraft('worldbook', m.bookName);
              notify('success', `已保存世界书「${m.bookName}」`);
              return refreshWorldbookCatalog(false);
            })
            .then(() => {
              uiCtx.renderMain();
              onProceed();
            })
            .catch((err) => {
              logError('保存世界书失败', err);
              notify('error', `保存世界书失败: ${err.message || err}`);
            });
        },
      },
      onConfirm: () => {
        clearDetailEditDraft('worldbook', m.bookName);
        onProceed();
      },
    });
    return true;
  },

  renderModal(m, modalLayerEl) {
    if (m.type === 'worldbookManager') {
      const snap = getWorldbookBindingsSnapshot(), filter = m.filter || 'all', q = (m.query || '').trim().toLowerCase();
      const books = snap.allBooks.filter((name) => {
        if (q && !name.toLowerCase().includes(q)) return false;
        if (filter === 'global') return snap.globalSet.has(name);
        if (filter === 'char') return snap.charPrimary === name || snap.charAdditionalSet.has(name);
        if (filter === 'chat') return snap.chatBook === name;
        return true;
      });

      const rowsHtml = books.map((name) => {
        const isGlobal = snap.globalSet.has(name), isCharPri = snap.charPrimary === name, isCharAdd = snap.charAdditionalSet.has(name), isChat = snap.chatBook === name;
        const isBound = isGlobal || isCharPri || isCharAdd || isChat;
        return `
          <div class='td-mgr-row ${isBound ? 'is-active' : ''}'>
            <div class='td-mgr-row-head'>
              <div class='td-mgr-row-title' title='${escapeHtml(name)}'>${escapeHtml(name)}</div>
              <div style='display:flex;gap:4px;flex-wrap:wrap;flex-shrink:0;'>
                ${isGlobal ? "<span class='td-mode-tag ok'>全局</span>" : ''}
                ${isCharPri ? "<span class='td-mode-tag multi'>角色主</span>" : ''}
                ${isCharAdd ? "<span class='td-mode-tag multi'>角色附加</span>" : ''}
                ${isChat ? "<span class='td-mode-tag single'>聊天</span>" : ''}
              </div>
            </div>
            <div class='td-mgr-row-actions'>
              <button class='td-btn sm ${isGlobal ? 'primary' : ''}' data-action='wbm-toggle-global' data-name='${escapeHtml(name)}'>${isGlobal ? '取消全局' : '全局启用'}</button>
              ${snap.hasCharacter ? `<button class='td-btn sm ${isCharPri ? 'primary' : ''}' data-action='wbm-toggle-char-pri' data-name='${escapeHtml(name)}'>${isCharPri ? '取消主书' : '角色主书'}</button>` : ''}
              ${snap.hasCharacter ? `<button class='td-btn sm ${isCharAdd ? 'primary' : ''}' data-action='wbm-toggle-char-add' data-name='${escapeHtml(name)}'>${isCharAdd ? '移除附加' : '角色附加'}</button>` : ''}
              <button class='td-btn sm ${isChat ? 'warn' : ''}' data-action='wbm-toggle-chat' data-name='${escapeHtml(name)}' ${!snap.inChat ? 'title="需先进入角色卡聊天"' : ''}>${isChat ? '解绑聊天' : '绑定聊天'}</button>
              <button class='td-btn sm' data-action='wbm-open-detail' data-name='${escapeHtml(name)}' title='编辑世界书条目'>${ICONS.list} 条目</button>
              <button class='td-btn sm icon-only' data-action='wbm-duplicate' data-name='${escapeHtml(name)}' title='复制世界书'>${ICONS.copy}</button>
              <button class='td-btn sm icon-only' data-action='wbm-rename' data-name='${escapeHtml(name)}' title='重命名世界书'>${ICONS.edit}</button>
              <button class='td-btn sm icon-only' data-action='wbm-export' data-name='${escapeHtml(name)}' title='导出世界书'>${ICONS.download}</button>
              <button class='td-btn sm icon-only danger' data-action='wbm-delete' data-name='${escapeHtml(name)}' title='删除世界书'>${ICONS.trash}</button>
            </div>
          </div>`;
      }).join('');

      const detailDrafts = getDetailEditDraftsByKind('worldbook');
      const draftsBannerHtml = detailDrafts.map((d) => `
        <div class='td-attr-warn-banner' style='display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;'>
          <span style='flex:1;min-width:140px;'>未保存编辑草稿：${escapeHtml(d.name)}</span>
          <span style='display:flex;gap:5px;flex-shrink:0;'>
            <button type='button' class='td-btn xs primary' data-action='wbm-resume-detail-draft' data-name='${escapeHtml(d.name)}'>继续编辑</button>
            <button type='button' class='td-btn xs' data-action='wbm-discard-detail-draft' data-name='${escapeHtml(d.name)}'>丢弃</button>
          </span>
        </div>`).join('');

      modalLayerEl.innerHTML = `
        <div class='td-modal td-modal-tall'>
          <div class='td-modal-head'><div class='td-modal-title'>${ICONS.layers} 世界书管理 (${snap.allBooks.length})</div><div class='td-modal-head-actions'><button class='td-icon-btn' data-action='open-help' data-help-key='worldbookManager' title='功能说明'>${ICONS.help}</button><button class='td-icon-btn' data-action='close-modal'>${ICONS.close}</button></div></div>
          <div class='td-modal-body td-picker-body' style='gap:7px;'>
            ${draftsBannerHtml}
            <div class='td-compact-bar'>
              <input class='td-input' id='td-wbm-search' type='text' placeholder='搜索世界书名称...' value='${escapeHtml(m.query || '')}' style='flex:1;min-width:110px;height:30px;font-size:12.5px;border-radius:8px;' />
              <button type='button' class='td-btn sm' data-action='wbm-trigger-import' style='min-height:30px;'>${ICONS.upload} 导入</button>
              <input type='file' id='td-wbm-import-input' accept='.json,application/json' style='display:none;' />
              <button class='td-btn sm primary' data-action='wbm-create' style='min-height:30px;'>${ICONS.plus} 新建</button>
            </div>
            <div class='td-filter-bar td-snap-filter-bar'>
              <button class='td-chip ${filter === 'all' ? 'active' : ''}' data-action='wbm-set-filter' data-filter='all'>全部 (${snap.allBooks.length})</button>
              <button class='td-chip ${filter === 'global' ? 'active' : ''}' data-action='wbm-set-filter' data-filter='global'>全局 (${snap.globalList.length})</button>
              <button class='td-chip ${filter === 'char' ? 'active' : ''}' data-action='wbm-set-filter' data-filter='char'>当前角色 (${(snap.charPrimary ? 1 : 0) + snap.charAdditional.length})</button>
              <button class='td-chip ${filter === 'chat' ? 'active' : ''}' data-action='wbm-set-filter' data-filter='chat'>当前聊天 (${snap.chatBook ? 1 : 0})</button>
            </div>
            <div class='td-picker-list td-scroll'>${rowsHtml || "<div class='td-group-empty'>未找到匹配的世界书</div>"}</div>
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

    if (m.type === 'worldbookDetail') {
      const entries = m.entries || [], q = (m.query || '').trim().toLowerCase();
      const batchMode = !!m.batchMode;
      const selectedSet = m.selectedIdx instanceof Set ? m.selectedIdx : (m.selectedIdx = new Set());
      const indexed = entries.map((e, idx) => ({ e, idx })).filter(({ e, idx }) => {
        if (!q) return true;
        return `#${idx + 1}`.includes(q)
          || (e.name || '').toLowerCase().includes(q)
          || (e.content || '').toLowerCase().includes(q)
          || formatKeysInput(e.strategy?.keys).toLowerCase().includes(q);
      });

      const rows = indexed.map(({ e, idx }) => {
        const stype = e.strategy?.type || 'selective';
        const stMeta = stype === 'constant'
          ? { cls: 'is-constant', label: '蓝灯 (常驻)' }
          : (stype === 'vectorized'
            ? { cls: 'is-vectorized', label: '向量化' }
            : { cls: 'is-selective', label: '绿灯 (关键词)' });
        const keysText = formatKeysInput(e.strategy?.keys);
        const checked = selectedSet.has(idx);
        return `
          <div class='td-mgr-row ${batchMode && checked ? 'is-active' : ''}' data-idx='${idx}'>
            <div class='td-mgr-row-head is-wrap-head'>
              <div class='td-mgr-row-left'>
                ${batchMode ? `<input type='checkbox' class='td-checkbox' data-action='wbd-batch-check' data-idx='${idx}' ${checked ? 'checked' : ''} />` : ''}
                <span class='td-idx-badge'>#${idx + 1}</span>
                ${e.extra?.tdAiTag ? `<span class='td-mode-tag ok'>${escapeHtml(e.extra.tdAiTag)}</span>` : ''}
                <span class='td-mgr-row-title is-wrap' title='${escapeHtml(e.name || `条目 #${e.uid}`)}'>${escapeHtml(e.name || `条目 #${e.uid}`)}</span>
              </div>
              <div style='display:flex;align-items:center;gap:7px;flex-shrink:0;'>
                <span class='td-src-badge td-wb-badge' title='${escapeHtml(stMeta.label)}'><span class='td-wb-led ${stMeta.cls}' aria-label='${escapeHtml(stMeta.label)}'></span><span>顺${e.position?.order ?? 100}</span></span>
                <button type='button' class='td-switch sm ${e.enabled ? 'on' : ''}' data-action='wbd-toggle-entry' data-idx='${idx}'></button>
              </div>
            </div>
            ${keysText ? `<div class='td-mgr-row-sub' style='overflow:hidden;text-overflow:ellipsis;white-space:nowrap;'>关键词: ${escapeHtml(keysText)}</div>` : ''}
            <div class='td-mgr-row-actions'>
              <button class='td-btn sm primary' data-action='wbd-edit-content' data-idx='${idx}' title='编辑条目正文'>${ICONS.fileText} 内容</button>
              <button class='td-btn sm icon-only' data-action='wbd-edit-entry' data-idx='${idx}' title='编辑完整属性'>${ICONS.sliders}</button>
              <button class='td-btn sm icon-only' data-action='wbd-move-before' data-idx='${idx}' title='移动到指定位置'>${ICONS.move}</button>
              <button class='td-btn sm icon-only' data-action='wbd-dup-entry' data-idx='${idx}' title='复制条目'>${ICONS.copy}</button>
              <button class='td-btn sm icon-only danger' data-action='wbd-del-entry' data-idx='${idx}' title='删除条目'>${ICONS.trash}</button>
            </div>
          </div>`;
      }).join('');

      const isDirty = syncWbDetailDirty(m);
      const wbDetailTitle = `世界书条目 · ${m.bookName} (${entries.length})`;
      modalLayerEl.innerHTML = `
        <div class='td-modal td-modal-tall'>
          <div class='td-modal-head'>
            <div class='td-modal-title' title='${escapeHtml(wbDetailTitle)}'>${escapeHtml(wbDetailTitle)}</div>
            <div class='td-modal-head-actions'><button class='td-btn sm' data-action='wbd-open-snapshots'>${ICONS.camera} 快照</button><button class='td-btn sm' data-action='wbd-back-list'${m.returnLabel ? ` title='${escapeHtml(m.returnLabel)}'` : ''}>返回</button><button class='td-icon-btn' data-action='open-help' data-help-key='worldbookDetail' title='功能说明'>${ICONS.help}</button><button class='td-icon-btn' data-action='close-modal'>${ICONS.close}</button></div>
          </div>
          <div class='td-modal-body td-picker-body'>
            <div class='td-compact-bar'>
              <div class='td-search-input-wrap' style='flex:1;min-width:105px;'>
                <input class='td-input' id='td-wbd-search' type='text' placeholder='搜索序号/标题/关键词...' value='${escapeHtml(m.query || '')}' style='height:30px;font-size:12.5px;padding:0 ${m.query ? '24px' : '9px'} 0 9px;border-radius:8px;' />
                ${m.query ? `<button type='button' class='td-search-clear' data-action='wbd-clear-search' title='清空搜索' style='width:22px;height:22px;right:3px;'>${ICONS.close}</button>` : ''}
              </div>
              <div class='td-jump-group'>
                <input class='td-input' id='td-wbd-jump-idx' type='number' min='1' max='${Math.max(1, entries.length)}' placeholder='#序号' value='${escapeHtml(m.jumpVal || '')}' />
                <button type='button' class='td-btn xs' data-action='wbd-jump-idx' title='跳转到指定序号'>跳转</button>
              </div>
              <button type='button' class='td-btn sm primary' data-action='wbd-add-entry' style='min-height:30px;'>${ICONS.plus} 新增</button>
            </div>
            <div class='td-compact-actions'>
              <button type='button' class='td-btn xs ${batchMode ? 'primary' : ''}' data-action='wbd-toggle-batch'>${batchMode ? `退出批量 (${selectedSet.size})` : '批量移动'}</button>
              ${batchMode ? `<button type='button' class='td-btn xs warn' data-action='wbd-batch-move'>移动所选</button>` : ''}
              <button type='button' class='td-btn xs' data-action='wbd-batch-enable' data-val='1' title='开启当前筛选可见条目'>全开</button>
              <button type='button' class='td-btn xs' data-action='wbd-batch-enable' data-val='0' title='关闭当前筛选可见条目'>全关</button>
              <button type='button' class='td-btn xs warn' data-action='wbd-disable-recursion' title='一键禁止全部条目递归'>${ICONS.ban} 禁递归</button>
              <button type='button' class='td-btn xs' data-action='wbd-open-batch-replace' title='批量查找并替换多个条目的名称、正文或关键词'>${ICONS.replace} 批量替换</button>
              <button type='button' class='td-btn xs warn' data-action='wbd-open-ai-edit'>${ICONS.sparkles} AI 编辑</button>
            </div>
            <div class='td-picker-list td-scroll'>${rows || "<div class='td-group-empty'>暂无匹配的世界书条目</div>"}</div>
          </div>
          <div class='td-modal-foot'><span data-role='wbd-dirty-label' style='margin-right:auto;font-size:11.5px;color:var(--td-text-muted);'>${isDirty ? '有未保存修改' : '已同步'}</span><button class='td-btn' data-action='wbd-back-list'${m.returnLabel ? ` title='${escapeHtml(m.returnLabel)}'` : ''}>返回</button><button class='td-btn primary' data-action='wbd-save-book'>${ICONS.save} 保存世界书</button></div>
        </div>`;
      uiCtx.syncOverlayBounds();
      if (typeof m._pendingFocusIdx === 'number' && m._pendingFocusIdx >= 0) {
        const focusIdx = m._pendingFocusIdx;
        m._pendingFocusIdx = -1;
        focusListRow(modalLayerEl, `.td-mgr-row[data-idx='${focusIdx}']`);
      }
      return true;
    }

    return false;
  },

  renderPreview(previewLayerEl) {
    if (state.previewCtx?.type === 'wbContentEdit' && state.modal?.type === 'worldbookDetail') {
      const e = state.previewCtx.entry;
      const draftBanner = renderEntryDraftBannerHtml(makeEntryDraftKey('wbContent', state.modal.bookName, e.uid ?? state.previewCtx.idx));
      previewLayerEl.classList.add('is-open');
      previewLayerEl.innerHTML = `
        <div class='td-modal td-modal-tall'>
          <div class='td-modal-head'>
            <div class='td-modal-title'>编辑世界书内容 · ${escapeHtml(e.name || `#${e.uid}`)}</div>
            <div style='display:flex;gap:4px;'><button class='td-icon-btn' data-action='preview-undo' title='撤销 (后退)' disabled>${ICONS.undo}</button><button class='td-icon-btn' data-action='preview-redo' title='重做 (前进)' disabled>${ICONS.redo}</button><button class='td-icon-btn' data-action='close-preview'>${ICONS.close}</button></div>
          </div>
          <div class='td-modal-body'>
            ${draftBanner}
            <div class='td-field'><label class='td-label'>条目标题</label><input class='td-input' id='td-edit-name' type='text' value='${escapeHtml(e.name || '')}' /></div>
            <div class='td-field' style='flex:1;display:flex;flex-direction:column;min-height:0;'><label class='td-label'>条目正文（支持撤销/重做）</label>${renderQuickInsertHtml('td-edit-content')}${renderSearchableTextareaHtml({ id: 'td-edit-content', value: e.content || '', minHeight: '200px' })}</div>
          </div>
          <div class='td-modal-foot'><button class='td-btn' data-action='close-preview'>取消</button><button class='td-btn primary' data-action='wb-save-content'>${ICONS.save} 应用到世界书</button></div>
        </div>`;
      bindEditorSearchEvents(previewLayerEl);
      editHistory.stack = [readPreviewSnapshot()];
      editHistory.index = 0;
      updatePreviewHistoryButtons();
      uiCtx.syncOverlayBounds();
      return true;
    }

    if (state.previewCtx?.type === 'wbEntryEdit') {
      const e = state.previewCtx.entry, stype = e.strategy?.type || 'selective', secLogic = e.strategy?.keys_secondary?.logic || 'and_any';
      const isNew = !!state.previewCtx.isNew;
      const posType = e.position?.type || 'after_character_definition', posRole = e.position?.role || 'system';
      const scanDepthVal = e.strategy?.scan_depth === 'same_as_global' || e.strategy?.scan_depth === undefined ? '' : String(e.strategy.scan_depth);
      const posOpts = WB_POSITION_OPTIONS.map((o) => `<option value='${o.v}' ${posType === o.v ? 'selected' : ''}>${o.t}</option>`).join('');
      previewLayerEl.classList.add('is-open');
      previewLayerEl.innerHTML = `
        <div class='td-modal td-modal-tall'>
          <div class='td-modal-head'>
            <div class='td-modal-title'>${isNew ? '新增世界书条目' : `世界书属性 · ${escapeHtml(e.name || `#${e.uid}`)}`}</div>
            <div class='td-modal-head-actions'>${isNew ? `<button class='td-icon-btn' data-action='preview-undo' title='撤销 (后退)' disabled>${ICONS.undo}</button><button class='td-icon-btn' data-action='preview-redo' title='重做 (前进)' disabled>${ICONS.redo}</button>` : ''}<button class='td-icon-btn' data-action='open-help' data-help-key='wbEntryEdit' title='功能说明'>${ICONS.help}</button><button class='td-icon-btn' data-action='close-preview'>${ICONS.close}</button></div>
          </div>
          <div class='td-modal-body'>
            <div style='display:flex;gap:8px;align-items:center;'><div class='td-field' style='flex:1;'><label class='td-label'>条目标题</label><input class='td-input' id='td-edit-name' type='text' value='${escapeHtml(e.name || '')}' /></div><div style='display:inline-flex;align-items:center;gap:6px;font-size:12.5px;font-weight:600;padding-top:18px;flex-shrink:0;'><input type='checkbox' class='td-checkbox' id='td-wbe-enabled' ${e.enabled ? 'checked' : ''} /><span>启用</span></div></div>
            <div class='td-form-grid'>
              <div class='td-field'><label class='td-label'>触发策略</label><select class='td-select' id='td-wbe-stype'><option value='selective' ${stype === 'selective' ? 'selected' : ''}>绿灯 (关键词)</option><option value='constant' ${stype === 'constant' ? 'selected' : ''}>蓝灯 (常驻)</option><option value='vectorized' ${stype === 'vectorized' ? 'selected' : ''}>向量化</option></select></div>
              <div class='td-field'><label class='td-label'>插入位置</label><select class='td-select' id='td-wbe-postype'>${posOpts}</select></div>
              <div class='td-field'><label class='td-label'>插入深度 (@D 时有效)</label><input class='td-input' id='td-wbe-depth' type='number' value='${escapeHtml(e.position?.depth ?? 4)}' /></div>
              <div class='td-field'><label class='td-label'>深度身份 (@D 时有效)</label><select class='td-select' id='td-wbe-role'><option value='system' ${posRole === 'system' ? 'selected' : ''}>System</option><option value='user' ${posRole === 'user' ? 'selected' : ''}>User</option><option value='assistant' ${posRole === 'assistant' ? 'selected' : ''}>Assistant</option></select></div>
              <div class='td-field'><label class='td-label'>插入顺序 (Order)</label><input class='td-input' id='td-wbe-order' type='number' value='${escapeHtml(e.position?.order ?? 100)}' /></div>
              <div class='td-field'><label class='td-label'>触发概率 (%)</label><input class='td-input' id='td-wbe-prob' type='number' min='0' max='100' value='${escapeHtml(e.probability ?? 100)}' /></div>
            </div>
            <div class='td-field'><label class='td-label'>主要关键词（逗号或换行分隔，支持 /正则/i）</label><input class='td-input' id='td-wbe-keys' type='text' value='${escapeHtml(formatKeysInput(e.strategy?.keys))}' /></div>
            <div class='td-form-grid'>
              <div class='td-field'><label class='td-label'>次要关键词逻辑</label><select class='td-select' id='td-wbe-seclogic'><option value='and_any' ${secLogic === 'and_any' ? 'selected' : ''}>任一包含</option><option value='and_all' ${secLogic === 'and_all' ? 'selected' : ''}>全部包含</option><option value='not_any' ${secLogic === 'not_any' ? 'selected' : ''}>全部不含</option><option value='not_all' ${secLogic === 'not_all' ? 'selected' : ''}>非全含</option></select></div>
              <div class='td-field'><label class='td-label'>次要关键词</label><input class='td-input' id='td-wbe-seckeys' type='text' value='${escapeHtml(formatKeysInput(e.strategy?.keys_secondary?.keys))}' /></div>
            </div>
            <div class='td-form-grid'>
              <div class='td-field'><label class='td-label'>扫描深度（留空跟随全局）</label><input class='td-input' id='td-wbe-scandepth' type='number' placeholder='全局' value='${escapeHtml(scanDepthVal)}' /></div>
              <div class='td-field'><label class='td-label'>黏性 / 冷却 / 延迟</label><div style='display:grid;grid-template-columns:1fr 1fr 1fr;gap:4px;'><input class='td-input' id='td-wbe-sticky' type='number' placeholder='黏' value='${escapeHtml(e.effect?.sticky ?? '')}' /><input class='td-input' id='td-wbe-cooldown' type='number' placeholder='冷' value='${escapeHtml(e.effect?.cooldown ?? '')}' /><input class='td-input' id='td-wbe-delay' type='number' placeholder='延' value='${escapeHtml(e.effect?.delay ?? '')}' /></div></div>
            </div>
            <div style='display:flex;gap:12px;flex-wrap:wrap;'>
              <span style='display:inline-flex;align-items:center;gap:5px;font-size:12px;'><input type='checkbox' class='td-checkbox' id='td-wbe-previn' ${e.recursion?.prevent_incoming ? 'checked' : ''} /> 禁止被递归激活</span>
              <span style='display:inline-flex;align-items:center;gap:5px;font-size:12px;'><input type='checkbox' class='td-checkbox' id='td-wbe-prevout' ${e.recursion?.prevent_outgoing ? 'checked' : ''} /> 禁止递归激活其他</span>
            </div>
            ${isNew ? `<div class='td-field' style='flex:1;display:flex;flex-direction:column;min-height:180px;'><label class='td-label'>条目正文（支持撤销/重做）</label>${renderQuickInsertHtml('td-edit-content')}${renderSearchableTextareaHtml({ id: 'td-edit-content', value: e.content || '', minHeight: '140px' })}</div>` : ''}
          </div>
          <div class='td-modal-foot'><button class='td-btn' data-action='close-preview'>取消</button><button class='td-btn primary' data-action='wb-save-entry'>${ICONS.save} 确认</button></div>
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

    if (state.previewCtx?.type === 'wbBatchReplace' && state.modal?.type === 'worldbookDetail') {
      const ctx = state.previewCtx;
      const m = state.modal;
      const preview = computeWbBatchReplacePreview(m, ctx);
      const selectedCount = m.selectedIdx instanceof Set ? m.selectedIdx.size : 0;
      const activeMatches = preview.matches.filter((x) => !ctx.excludedIndices.has(x.idx));

      const rowsHtml = !preview.valid
        ? `<div class='td-attr-warn-banner'>正则表达式语法错误：${escapeHtml(preview.error)}</div>`
        : (!ctx.findText
          ? "<div class='td-group-empty'>请输入要查找的文本或正则表达式，即可实时预览命中条目</div>"
          : (preview.matches.length === 0
            ? "<div class='td-group-empty'>当前范围内未匹配到包含目标文本的条目</div>"
            : preview.matches.map((mt) => {
                const checked = !ctx.excludedIndices.has(mt.idx);
                return `
                  <div class='td-picker-row ${checked ? 'checked' : ''}' style='min-height:42px;padding:7px 10px;align-items:flex-start;'>
                    <div class='td-picker-left' style='align-items:flex-start;'>
                      <input type='checkbox' class='td-checkbox' data-action='wbr-toggle-entry' data-idx='${mt.idx}' ${checked ? 'checked' : ''} style='margin-top:2px;' />
                      <div style='min-width:0;flex:1;display:flex;flex-direction:column;gap:3px;'>
                        <div style='display:flex;align-items:center;gap:5px;flex-wrap:wrap;'>
                          <span class='td-idx-badge'>#${mt.idx + 1}</span>
                          <span class='td-item-name' style='font-size:13px;font-weight:700;'>${escapeHtml(mt.entry.name || `条目 #${mt.entry.uid}`)}</span>
                        </div>
                        ${mt.snippet ? `<div style='font-size:11.5px;color:var(--td-text-muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;'>${escapeHtml(mt.snippet)}</div>` : ''}
                      </div>
                    </div>
                    <div style='display:flex;gap:4px;flex-wrap:wrap;flex-shrink:0;'>
                      ${mt.fieldTags.map((t) => `<span class='td-mode-tag multi'>${escapeHtml(t)}</span>`).join('')}
                    </div>
                  </div>`;
              }).join('')));

      previewLayerEl.classList.add('is-open');
      previewLayerEl.innerHTML = `
        <div class='td-modal td-modal-tall'>
          <div class='td-modal-head'>
            <div class='td-modal-title'>批量查找与替换 · ${escapeHtml(m.bookName)}</div>
            <button type='button' class='td-icon-btn' data-action='close-preview'>${ICONS.close}</button>
          </div>
          <div class='td-modal-body td-picker-body' style='gap:7px;'>
            <div class='td-form-grid' style='gap:7px;flex-shrink:0;'>
              <div class='td-field' style='gap:3px;'>
                <label class='td-label'>查找内容</label>
                <input class='td-input' id='td-wbr-find' type='text' placeholder='例如：张三' value='${escapeHtml(ctx.findText)}' style='height:34px;font-size:13.5px;' />
              </div>
              <div class='td-field' style='gap:3px;'>
                <label class='td-label'>替换为（留空即删除）</label>
                <input class='td-input' id='td-wbr-replace' type='text' placeholder='例如：李四' value='${escapeHtml(ctx.replaceText)}' style='height:34px;font-size:13.5px;' />
              </div>
            </div>
            <div class='td-filter-bar'>
              <button type='button' class='td-chip ${ctx.caseSensitive ? 'active' : ''}' data-action='wbr-toggle-opt' data-opt='caseSensitive'>区分大小写</button>
              <button type='button' class='td-chip ${ctx.useRegex ? 'active' : ''}' data-action='wbr-toggle-opt' data-opt='useRegex'>正则表达式</button>
              <button type='button' class='td-chip ${ctx.scope === 'all' ? 'active' : ''}' data-action='wbr-set-scope' data-scope='all'>全部 (${m.entries.length})</button>
              <button type='button' class='td-chip ${ctx.scope === 'visible' ? 'active' : ''}' data-action='wbr-set-scope' data-scope='visible'>当前可见</button>
              ${selectedCount > 0 ? `<button type='button' class='td-chip ${ctx.scope === 'selected' ? 'active' : ''}' data-action='wbr-set-scope' data-scope='selected'>已勾选 (${selectedCount})</button>` : ''}
            </div>
            <div class='td-filter-bar'>
              <span class='td-bar-label' style='width:auto;font-size:11.5px;'>替换范围：</span>
              <button type='button' class='td-chip sm ${ctx.fields.content ? 'active' : ''}' data-action='wbr-toggle-field' data-field='content'>正文</button>
              <button type='button' class='td-chip sm ${ctx.fields.name ? 'active' : ''}' data-action='wbr-toggle-field' data-field='name'>标题</button>
              <button type='button' class='td-chip sm ${ctx.fields.keys ? 'active' : ''}' data-action='wbr-toggle-field' data-field='keys'>主关键词</button>
              <button type='button' class='td-chip sm ${ctx.fields.secKeys ? 'active' : ''}' data-action='wbr-toggle-field' data-field='secKeys'>次关键词</button>
            </div>
            <div class='td-picker-list td-scroll' style='border:1px solid var(--td-border);border-radius:10px;padding:6px;'>${rowsHtml}</div>
          </div>
          <div class='td-modal-foot'>
            <span style='margin-right:auto;font-size:12px;color:var(--td-text-muted);'>将替换 ${activeMatches.length} 个条目（共 ${preview.totalHits} 处）</span>
            <button type='button' class='td-btn' data-action='close-preview'>取消</button>
            <button type='button' class='td-btn primary' data-action='wbd-exec-batch-replace' ${!preview.valid || activeMatches.length === 0 ? 'disabled' : ''}>${ICONS.check} 执行替换 (${activeMatches.length})</button>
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

    if (action === 'wbd-open-snapshots' && state.modal?.type === 'worldbookDetail') {
      state.selectPopup = {
        type: 'quickSnapshot',
        kind: 'worldbook',
        targetName: state.modal.bookName,
        mode: 'state',
        name: '',
        note: '',
      };
      uiCtx.renderSelectPopup();
      return true;
    }
    if (action === 'open-worldbook-manager') {
      withBtnLoading(actionEl, () => { state.modal = { type: 'worldbookManager', filter: 'all', query: '' }; uiCtx.renderModal(); }, '加载中...');
      return true;
    }
    if (action === 'wbm-discard-detail-draft') {
      const name = actionEl.getAttribute('data-name') || '';
      confirmBySetting('discardDraft', {
        title: '丢弃世界书编辑草稿确认',
        message: `确定要丢弃世界书「${name}」未保存的编辑草稿吗？`,
        confirmText: '确认丢弃',
        onConfirm: () => {
          clearDetailEditDraft('worldbook', name);
          uiCtx.renderModal();
          notify('info', '已丢弃世界书编辑草稿');
        },
      });
      return true;
    }
    if (action === 'wbm-resume-detail-draft') {
      const name = actionEl.getAttribute('data-name') || '';
      const draft = getDetailEditDraft('worldbook', name);
      if (!draft) { notify('warning', '未找到对应草稿'); return true; }
      withBtnLoading(actionEl, () => callTH('getWorldbook', name).then((liveEntries) => {
        const clonedLive = (liveEntries || []).map(cloneWorldbookEntry);
        state.modal = {
          type: 'worldbookDetail',
          bookName: name,
          entries: draft.entries || clonedLive,
          savedSnapshot: serializeWbEntries(clonedLive),
          query: '',
          dirty: true,
          toolsOpen: false,
          batchMode: false,
          selectedIdx: new Set(),
          prevManagerState: state.modal?.type === 'worldbookManager' ? { filter: state.modal.filter || 'all', query: state.modal.query || '' } : null,
        };
        uiCtx.renderModal();
        notify('info', '已恢复上次未保存的世界书编辑草稿');
      }).catch((err) => { logError('恢复世界书草稿失败', err); notify('error', err.message || String(err)); }), '恢复中...');
      return true;
    }
    if (action === 'wbm-set-filter' && state.modal?.type === 'worldbookManager') { state.modal.filter = actionEl.getAttribute('data-filter') || 'all'; uiCtx.renderModal(); return true; }
    if (action === 'wbm-toggle-global') { withBtnLoading(actionEl, () => toggleGlobalWorldbook(actionEl.getAttribute('data-name')).then(() => refreshWorldbookCatalog(false)).then(() => { uiCtx.renderMain(); uiCtx.renderModal(); }).catch((err) => { logError('切换全局世界书失败', err); notify('error', err.message || String(err)); })); return true; }
    if (action === 'wbm-toggle-char-pri') { withBtnLoading(actionEl, () => toggleCharPrimaryWorldbook(actionEl.getAttribute('data-name')).then(() => refreshWorldbookCatalog(false)).then(() => { uiCtx.renderMain(); uiCtx.renderModal(); }).catch((err) => { logError('切换角色卡主世界书失败', err); notify('error', err.message || String(err)); })); return true; }
    if (action === 'wbm-toggle-char-add') { withBtnLoading(actionEl, () => toggleCharAdditionalWorldbook(actionEl.getAttribute('data-name')).then(() => refreshWorldbookCatalog(false)).then(() => { uiCtx.renderMain(); uiCtx.renderModal(); }).catch((err) => { logError('切换角色卡附加世界书失败', err); notify('error', err.message || String(err)); })); return true; }
    if (action === 'wbm-toggle-chat') {
      const name = actionEl.getAttribute('data-name'), snap = getWorldbookBindingsSnapshot();
      withBtnLoading(actionEl, () => bindChatWorldbookSafe(snap.chatBook === name ? '' : name).then(() => refreshWorldbookCatalog(false)).then(() => { uiCtx.renderMain(); uiCtx.renderModal(); }).catch((err) => { logError('绑定/解绑聊天世界书失败', err); notify('error', err.message || String(err)); }));
      return true;
    }
    if (action === 'wbm-trigger-import') {
      modalLayerEl?.querySelector('#td-wbm-import-input')?.click();
      return true;
    }
    if (action === 'wbm-create') {
      openPrompt({
        title: '新建世界书',
        placeholder: '请输入新建世界书名称',
        defaultValue: '',
        confirmText: '创建',
        onConfirm: (rawName) => {
          const name = (rawName || '').trim();
          if (!name) return;
          withBtnLoading(actionEl, () => createWorldbookSafe(name).then(() => refreshWorldbookCatalog(false)).then(() => { uiCtx.renderMain(); uiCtx.renderModal(); }).catch((err) => { logError('新建世界书失败', err); notify('error', err.message || String(err)); }), '创建中...');
        },
      });
      return true;
    }
    if (action === 'wbm-duplicate') {
      const src = actionEl.getAttribute('data-name');
      openPrompt({
        title: `复制世界书 · ${src}`,
        placeholder: '请输入副本世界书名称',
        defaultValue: `${src}-副本`,
        confirmText: '复制',
        onConfirm: (rawName) => {
          const name = (rawName || '').trim();
          if (!name) return;
          withBtnLoading(actionEl, () => createWorldbookSafe(name, src).then(() => refreshWorldbookCatalog(false)).then(() => { uiCtx.renderMain(); uiCtx.renderModal(); }).catch((err) => { logError('复制世界书失败', err); notify('error', err.message || String(err)); }));
        },
      });
      return true;
    }
    if (action === 'wbm-rename') {
      const oldName = actionEl.getAttribute('data-name');
      openPrompt({
        title: `重命名世界书 · ${oldName}`,
        placeholder: '请输入新世界书名称',
        defaultValue: oldName,
        confirmText: '重命名',
        onConfirm: (rawName) => {
          const newName = (rawName || '').trim();
          if (!newName || newName === oldName) return;
          withBtnLoading(actionEl, () => renameWorldbookSafe(oldName, newName).then(() => refreshWorldbookCatalog(false)).then(() => { uiCtx.renderMain(); uiCtx.renderModal(); }).catch((err) => { logError('重命名世界书失败', err); notify('error', err.message || String(err)); }));
        },
      });
      return true;
    }
    if (action === 'wbm-export') { withBtnLoading(actionEl, () => exportWorldbookFile(actionEl.getAttribute('data-name')).catch((err) => { logError('导出世界书失败', err); notify('error', err.message || String(err)); })); return true; }
    if (action === 'wbm-delete') {
      const name = actionEl.getAttribute('data-name');
      confirmBySetting('deleteData', {
        title: '删除世界书确认', message: `确定要永久删除世界书「${name}」吗？`, confirmText: '确认删除',
        onConfirm: () => deleteWorldbookSafe(name).then(() => refreshWorldbookCatalog(false)).then(() => { uiCtx.renderMain(); uiCtx.renderModal(); }).catch((err) => { logError('删除世界书失败', err); notify('error', err.message || String(err)); }),
      });
      return true;
    }
    if (action === 'wbm-open-detail') {
      const name = actionEl.getAttribute('data-name');
      const prevManagerState = state.modal?.type === 'worldbookManager'
        ? {
            filter: state.modal.filter || 'all',
            query: state.modal.query || '',
            scrollTop: modalLayerEl?.querySelector('.td-picker-list')?.scrollTop || 0,
          }
        : null;
      withBtnLoading(actionEl, () => callTH('getWorldbook', name).then((entries) => {
        const clonedEntries = (entries || []).map(cloneWorldbookEntry);
        state.modal = { type: 'worldbookDetail', bookName: name, entries: clonedEntries, savedSnapshot: serializeWbEntries(clonedEntries), query: '', dirty: false, toolsOpen: false, batchMode: false, selectedIdx: new Set(), prevManagerState };
        uiCtx.renderModal();
      }).catch((err) => { logError(`读取世界书「${name}」失败`, err); notify('error', err.message || String(err)); }), '读取中...');
      return true;
    }
    if (action === 'wbd-clear-search' && state.modal?.type === 'worldbookDetail') { state.modal.query = ''; uiCtx.renderModal(); return true; }
    if (action === 'wbd-jump-idx' && state.modal?.type === 'worldbookDetail') {
      const list = state.modal.entries || [];
      const num = Number(modalLayerEl?.querySelector('#td-wbd-jump-idx')?.value);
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
    if (action === 'wbd-toggle-batch' && state.modal?.type === 'worldbookDetail') {
      state.modal.batchMode = !state.modal.batchMode; state.modal.selectedIdx = new Set(); uiCtx.renderModal(); return true;
    }
    if (action === 'wbd-batch-check' && state.modal?.type === 'worldbookDetail') {
      const idx = Number(actionEl.getAttribute('data-idx'));
      if (state.modal.selectedIdx.has(idx)) state.modal.selectedIdx.delete(idx);
      else state.modal.selectedIdx.add(idx);
      actionEl.closest('.td-mgr-row')?.classList.toggle('is-active', state.modal.selectedIdx.has(idx));
      const batchBtn = modalLayerEl?.querySelector("[data-action='wbd-toggle-batch']");
      if (batchBtn) batchBtn.textContent = `退出批量 (已选 ${state.modal.selectedIdx.size})`;
      return true;
    }
    if (action === 'wbd-batch-move' && state.modal?.type === 'worldbookDetail') {
      const indices = Array.from(state.modal.selectedIdx || []);
      if (indices.length === 0) { notify('warning', '请先勾选要移动的条目'); return true; }
      state.selectPopup = { type: 'moveWbTarget', fromIndices: indices };
      uiCtx.renderSelectPopup();
      return true;
    }
    if (action === 'wbd-move-before' && state.modal?.type === 'worldbookDetail') {
      state.selectPopup = { type: 'moveWbTarget', fromIndices: [Number(actionEl.getAttribute('data-idx'))] };
      uiCtx.renderSelectPopup();
      return true;
    }
    if (action === 'wbd-back-list' && state.modal?.type === 'worldbookDetail') {
      const prev = state.modal.prevManagerState;
      const returnModal = state.modal.returnModal;
      const returnPreviewCtx = state.modal.returnPreviewCtx;
      confirmDiscardDirtyModal(() => {
        if (returnModal) {
          state.modal = returnModal;
          if (returnPreviewCtx) {
            state.previewCtx = returnPreviewCtx;
            uiCtx.renderPreviewModal();
          }
          uiCtx.renderModal();
          return;
        }
        state.modal = {
          type: 'worldbookManager',
          filter: prev?.filter || 'all',
          query: prev?.query || '',
          toolsOpen: false,
          _pendingScrollTop: prev?.scrollTop || 0,
        };
        uiCtx.renderModal();
      });
      return true;
    }
    if (action === 'wbd-toggle-entry' && state.modal?.type === 'worldbookDetail') {
      const idx = Number(actionEl.getAttribute('data-idx'));
      if (state.modal.entries[idx]) {
        state.modal.entries[idx].enabled = !state.modal.entries[idx].enabled;
        const isDirty = syncWbDetailDirty(state.modal);
        actionEl.classList.toggle('on', !!state.modal.entries[idx].enabled);
        const dirtyEl = modalLayerEl?.querySelector("[data-role='wbd-dirty-label']");
        if (dirtyEl) dirtyEl.textContent = isDirty ? '有未保存修改' : '已同步';
      }
      return true;
    }
    if (action === 'wbd-batch-enable' && state.modal?.type === 'worldbookDetail') {
      const val = actionEl.getAttribute('data-val') === '1', q = (state.modal.query || '').trim().toLowerCase();
      state.modal.entries.forEach((entry) => {
        if (!q || (entry.name || '').toLowerCase().includes(q) || (entry.content || '').toLowerCase().includes(q) || formatKeysInput(entry.strategy?.keys).toLowerCase().includes(q)) entry.enabled = val;
      });
      state.modal.dirty = true; uiCtx.renderModal();
      return true;
    }
    if (action === 'wbd-disable-recursion' && state.modal?.type === 'worldbookDetail') {
      const changed = disableAllRecursionInEntries(state.modal.entries);
      if (changed > 0) state.modal.dirty = true;
      uiCtx.renderModal();
      notify('success', changed > 0 ? `已将 ${changed} 个条目的递归全部禁止（请点击「保存世界书」生效）` : '所有条目已处于禁止递归状态');
      return true;
    }
    if (action === 'wbd-dup-entry' && state.modal?.type === 'worldbookDetail') {
      const idx = Number(actionEl.getAttribute('data-idx')), src = state.modal.entries[idx];
      if (src) {
        const copy = cloneWorldbookEntry(src);
        copy.uid = state.modal.entries.reduce((mx, x) => Math.max(mx, Number(x.uid) || 0), 0) + 1;
        copy.name = `${copy.name || '条目'} (副本)`;
        state.modal.entries.splice(idx + 1, 0, copy); state.modal.dirty = true;
        state.modal.query = '';
        state.modal._pendingFocusIdx = idx + 1;
        if (state.modal.selectedIdx instanceof Set) state.modal.selectedIdx.clear();
        uiCtx.renderModal();
      }
      return true;
    }
    if (action === 'wbd-del-entry' && state.modal?.type === 'worldbookDetail') {
      const idx = Number(actionEl.getAttribute('data-idx')), entry = state.modal.entries[idx]; if (!entry) return true;
      confirmBySetting('deleteData', {
        title: '删除世界书条目确认', message: `确定要删除条目「${entry.name || `#${entry.uid}`}」吗？`, confirmText: '确认删除',
        onConfirm: () => {
          state.modal.entries.splice(idx, 1); state.modal.dirty = true;
          if (state.modal.selectedIdx instanceof Set) state.modal.selectedIdx.clear();
          uiCtx.renderModal();
        },
      });
      return true;
    }
    if (action === 'wbd-edit-content' && state.modal?.type === 'worldbookDetail') {
      const idx = Number(actionEl.getAttribute('data-idx')), eObj = state.modal.entries[idx]; if (!eObj) return true;
      state.previewKey = null; state.snapshotDetailId = null;
      state.previewCtx = { type: 'wbContentEdit', idx, entry: cloneWorldbookEntry(eObj) };
      uiCtx.renderPreviewModal();
      return true;
    }
    if (action === 'wb-save-content' && state.previewCtx?.type === 'wbContentEdit' && state.modal?.type === 'worldbookDetail') {
      pushEditSnapshot(true);
      const snap = readPreviewSnapshot(), target = state.modal.entries[state.previewCtx.idx];
      if (target && snap) { if (snap.name.trim()) target.name = snap.name.trim(); target.content = snap.content; state.modal.dirty = true; }
      clearEntryEditDraft(makeEntryDraftKey('wbContent', state.modal.bookName, state.previewCtx.entry?.uid ?? state.previewCtx.idx));
      state.previewCtx = null; uiCtx.renderPreviewModal(); uiCtx.renderModal();
      return true;
    }
    if (action === 'wbd-add-entry' && state.modal?.type === 'worldbookDetail') {
      const nextUid = state.modal.entries.reduce((mx, x) => Math.max(mx, Number(x.uid) || 0), 0) + 1;
      const entry = buildDefaultWorldbookEntry({}); entry.uid = nextUid;
      state.previewKey = null; state.snapshotDetailId = null;
      state.previewCtx = { type: 'wbEntryEdit', idx: -1, isNew: true, entry };
      uiCtx.renderPreviewModal();
      return true;
    }
    if (action === 'wbd-edit-entry' && state.modal?.type === 'worldbookDetail') {
      const idx = Number(actionEl.getAttribute('data-idx')), eObj = state.modal.entries[idx]; if (!eObj) return true;
      state.previewKey = null; state.snapshotDetailId = null;
      state.previewCtx = { type: 'wbEntryEdit', idx, isNew: false, entry: cloneWorldbookEntry(eObj) };
      uiCtx.renderPreviewModal();
      return true;
    }
    if (action === 'wb-save-entry' && state.previewCtx?.type === 'wbEntryEdit' && state.modal?.type === 'worldbookDetail') {
      if (state.previewCtx.isNew) pushEditSnapshot(true);
      const snap = readPreviewSnapshot(), eObj = cloneWorldbookEntry(state.previewCtx.entry);
      eObj.name = (snap?.name || '').trim() || '未命名条目';
      eObj.enabled = !!previewLayerEl?.querySelector('#td-wbe-enabled')?.checked;
      eObj.strategy = {
        type: previewLayerEl?.querySelector('#td-wbe-stype')?.value || 'selective',
        keys: parseKeysInput(previewLayerEl?.querySelector('#td-wbe-keys')?.value || ''),
        keys_secondary: { logic: previewLayerEl?.querySelector('#td-wbe-seclogic')?.value || 'and_any', keys: parseKeysInput(previewLayerEl?.querySelector('#td-wbe-seckeys')?.value || '') },
        scan_depth: (() => { const raw = (previewLayerEl?.querySelector('#td-wbe-scandepth')?.value || '').trim(); return raw === '' ? 'same_as_global' : (Number(raw) || 0); })(),
      };
      eObj.position = {
        type: previewLayerEl?.querySelector('#td-wbe-postype')?.value || 'after_character_definition',
        role: previewLayerEl?.querySelector('#td-wbe-role')?.value || 'system',
        depth: Number(previewLayerEl?.querySelector('#td-wbe-depth')?.value) || 4,
        order: Number(previewLayerEl?.querySelector('#td-wbe-order')?.value) || 100,
      };
      eObj.probability = Number(previewLayerEl?.querySelector('#td-wbe-prob')?.value ?? 100);
      const numOrNull = (sel) => { const v = (previewLayerEl?.querySelector(sel)?.value || '').trim(); return v === '' ? null : Number(v); };
      eObj.effect = { sticky: numOrNull('#td-wbe-sticky'), cooldown: numOrNull('#td-wbe-cooldown'), delay: numOrNull('#td-wbe-delay') };
      eObj.recursion = Object.assign({}, eObj.recursion || { delay_until: null }, {
        prevent_incoming: !!previewLayerEl?.querySelector('#td-wbe-previn')?.checked,
        prevent_outgoing: !!previewLayerEl?.querySelector('#td-wbe-prevout')?.checked,
      });
      if (previewLayerEl?.querySelector('#td-edit-content')) eObj.content = snap?.content ?? '';
      if (state.previewCtx.isNew) {
        state.modal.entries.push(eObj);
        state.modal.query = '';
        state.modal._pendingFocusIdx = state.modal.entries.length - 1;
        clearEntryEditDraft(makeEntryDraftKey('wbNewEntry', state.modal.bookName));
      } else {
        state.modal.entries[state.previewCtx.idx] = eObj;
      }
      state.modal.dirty = true; state.previewCtx = null; uiCtx.renderPreviewModal(); uiCtx.renderModal();
      return true;
    }
    if (action === 'wbd-save-book' && state.modal?.type === 'worldbookDetail') {
      const m = state.modal;
      let diffRes = { hasChanges: false, count: 0, lines: [] };
      try {
        const baseEntries = m.savedSnapshot ? reviveRegExpDeep(JSON.parse(m.savedSnapshot)) : [];
        diffRes = describeWorldbookChanges(baseEntries, m.entries);
      } catch (err) {}
      confirmBySetting('saveAndApply', {
        title: `保存世界书确认 · ${m.bookName}`,
        message: diffRes.hasChanges
          ? `检测到以下 ${diffRes.count} 项变动，确定要保存并持久化到世界书「${m.bookName}」吗？`
          : `当前未检测到世界书「${m.bookName}」有变动，确定仍要重新保存吗？`,
        details: diffRes.lines,
        confirmText: '确认保存',
        confirmClass: 'primary',
        onConfirm: () => {
          callTH('replaceWorldbook', m.bookName, m.entries, { render: 'debounced' }).then(() => {
            m.savedSnapshot = serializeWbEntries(m.entries);
            m.dirty = false; clearDetailEditDraft('worldbook', m.bookName); notify('success', `已保存世界书「${m.bookName}」`); return refreshWorldbookCatalog(false);
          }).then(() => { uiCtx.renderMain(); uiCtx.renderModal(); }).catch((err) => { logError('保存世界书失败', err); notify('error', `保存世界书失败: ${err.message || err}`); });
        },
      });
      return true;
    }
    if (action === 'wbd-open-batch-replace' && state.modal?.type === 'worldbookDetail') {
      const m = state.modal;
      state.previewKey = null; state.snapshotDetailId = null;
      state.previewCtx = {
        type: 'wbBatchReplace',
        findText: '',
        replaceText: '',
        useRegex: false,
        caseSensitive: true,
        scope: (m.batchMode && m.selectedIdx?.size > 0) ? 'selected' : ((m.query || '').trim() ? 'visible' : 'all'),
        fields: { content: true, name: true, keys: true, secKeys: false },
        excludedIndices: new Set(),
      };
      uiCtx.renderPreviewModal();
      return true;
    }
    if (state.previewCtx?.type === 'wbBatchReplace' && state.modal?.type === 'worldbookDetail') {
      const ctx = state.previewCtx;
      if (action === 'wbr-toggle-opt') {
        const opt = actionEl.getAttribute('data-opt');
        if (opt === 'useRegex' || opt === 'caseSensitive') {
          ctx[opt] = !ctx[opt];
          uiCtx.renderPreviewModal();
        }
        return true;
      }
      if (action === 'wbr-set-scope') {
        ctx.scope = actionEl.getAttribute('data-scope') || 'all';
        ctx.excludedIndices.clear();
        uiCtx.renderPreviewModal();
        return true;
      }
      if (action === 'wbr-toggle-field') {
        const f = actionEl.getAttribute('data-field');
        if (f && Object.prototype.hasOwnProperty.call(ctx.fields, f)) {
          ctx.fields[f] = !ctx.fields[f];
          uiCtx.renderPreviewModal();
        }
        return true;
      }
      if (action === 'wbr-toggle-entry') {
        const idx = Number(actionEl.getAttribute('data-idx'));
        if (ctx.excludedIndices.has(idx)) ctx.excludedIndices.delete(idx);
        else ctx.excludedIndices.add(idx);
        uiCtx.renderPreviewModal();
        return true;
      }
      if (action === 'wbd-exec-batch-replace') {
        const preview = computeWbBatchReplacePreview(state.modal, ctx);
        if (!preview.valid) { notify('warning', preview.error || '正则表达式无效'); return true; }
        const { regex } = buildWbBatchMatcher(ctx.findText, ctx.useRegex, ctx.caseSensitive);
        if (!regex) return true;
        const activeMatches = preview.matches.filter((mt) => !ctx.excludedIndices.has(mt.idx));
        if (activeMatches.length === 0) { notify('info', '没有可替换的条目'); return true; }

        let changedEntries = 0;
        let replacedHits = 0;
        activeMatches.forEach(({ idx }) => {
          const entry = state.modal.entries[idx];
          if (!entry) return;
          let entryChanged = false;
          if (ctx.fields.name && typeof entry.name === 'string') {
            const r = countAndReplaceText(entry.name, regex, ctx.replaceText, ctx.useRegex);
            if (r.count > 0) { entry.name = r.next; replacedHits += r.count; entryChanged = true; }
          }
          if (ctx.fields.content && typeof entry.content === 'string') {
            const r = countAndReplaceText(entry.content, regex, ctx.replaceText, ctx.useRegex);
            if (r.count > 0) { entry.content = r.next; replacedHits += r.count; entryChanged = true; }
          }
          if (ctx.fields.keys && Array.isArray(entry.strategy?.keys)) {
            entry.strategy.keys = entry.strategy.keys.map((k) => {
              if (typeof k !== 'string') return k;
              const r = countAndReplaceText(k, regex, ctx.replaceText, ctx.useRegex);
              if (r.count > 0) { replacedHits += r.count; entryChanged = true; }
              return r.next;
            }).filter((k) => typeof k !== 'string' || k.trim() !== '');
          }
          if (ctx.fields.secKeys && Array.isArray(entry.strategy?.keys_secondary?.keys)) {
            entry.strategy.keys_secondary.keys = entry.strategy.keys_secondary.keys.map((k) => {
              if (typeof k !== 'string') return k;
              const r = countAndReplaceText(k, regex, ctx.replaceText, ctx.useRegex);
              if (r.count > 0) { replacedHits += r.count; entryChanged = true; }
              return r.next;
            }).filter((k) => typeof k !== 'string' || k.trim() !== '');
          }
          if (entryChanged) changedEntries++;
        });

        if (changedEntries > 0) state.modal.dirty = true;
        state.previewCtx = null;
        uiCtx.renderPreviewModal();
        uiCtx.renderModal();
        notify('success', `已批量替换 ${changedEntries} 个条目（共 ${replacedHits} 处），请点击「保存世界书」持久化`);
        return true;
      }
    }
    if (action === 'wbd-open-ai-edit' && state.modal?.type === 'worldbookDetail') {
      state.previewKey = null; state.snapshotDetailId = null;
      state.previewCtx = createAiEditPreviewCtx('wbAiEdit');
      uiCtx.renderPreviewModal();
      return true;
    }

    return false;
  },

  handleInput(e) {
    const target = e.target;
    if (!target) return false;
    const id = target.id || '';
    if (id === 'td-wbm-search' && state.modal?.type === 'worldbookManager') { state.modal.query = target.value; scheduleWbRender(uiCtx.renderModal); return true; }
    if (id === 'td-wbd-search' && state.modal?.type === 'worldbookDetail') { state.modal.query = target.value; scheduleWbRender(uiCtx.renderModal); return true; }
    if (id === 'td-wbd-jump-idx' && state.modal?.type === 'worldbookDetail') { state.modal.jumpVal = target.value; return true; }
    if (state.previewCtx?.type === 'wbBatchReplace') {
      if (id === 'td-wbr-find') { state.previewCtx.findText = target.value; scheduleWbRender(uiCtx.renderPreviewModal); return true; }
      if (id === 'td-wbr-replace') { state.previewCtx.replaceText = target.value; scheduleWbRender(uiCtx.renderPreviewModal); return true; }
    }
    return false;
  },

  handleChange(e) {
    const target = e.target;
    if (!target || target.id !== 'td-wbm-import-input') return false;
    const file = target.files?.[0];
    target.value = '';
    if (!file) return true;
    const importBtn = uiCtx.getModalLayer()?.querySelector("[data-action='wbm-trigger-import']");
    withBtnLoading(importBtn, async () => {
      const rawText = await file.text();
      let parsed;
      try { parsed = JSON.parse(rawText); } catch (err) { throw new Error('JSON 文件解析失败'); }
      const rawName = (parsed && !Array.isArray(parsed) && typeof parsed.name === 'string' && parsed.name.trim())
        ? parsed.name.trim()
        : String(file.name || '导入世界书').replace(/\.json$/i, '').trim() || '导入世界书';
      const doImport = async (finalName) => {
        await importWorldbookDataSafe(finalName, rawText, parsed);
        await refreshWorldbookCatalog(false);
        uiCtx.renderMain();
        if (state.modal?.type === 'worldbookManager') uiCtx.renderModal();
        notify('success', `已导入世界书「${finalName}」`);
      };
      const dup = detectDuplicateWorldbooks(rawName);
      if (!dup.hasDuplicate) {
        await doImport(rawName);
        return;
      }
      confirmBySetting('saveAndApply', {
        title: '检测到重复世界书',
        message: `导入「${rawName}」时检测到以下同名或相似世界书，请选择处理方式：`,
        details: dup.matches.map((mt) => `${mt.name}（${mt.reason}）`),
        confirmText: `覆盖「${dup.primaryMatch}」`,
        confirmClass: 'danger',
        extraButton: {
          text: '重命名另存',
          className: 'primary',
          onClick: () => {
            openPrompt({
              title: '重命名导入世界书',
              placeholder: '请输入新世界书名称',
              defaultValue: dup.suggestedNewName,
              confirmText: '导入',
              onConfirm: (nextRaw) => {
                const nextName = String(nextRaw || '').trim();
                if (!nextName) return;
                const curBtn = uiCtx.getModalLayer()?.querySelector("[data-action='wbm-trigger-import']");
                withBtnLoading(curBtn, () => doImport(nextName), '导入中...')
                  .catch((err) => { logError('导入世界书失败', err); notify('error', err.message || String(err)); });
              },
            });
          },
        },
        onConfirm: () => {
          const curBtn = uiCtx.getModalLayer()?.querySelector("[data-action='wbm-trigger-import']");
          withBtnLoading(curBtn, () => doImport(dup.primaryMatch), '导入中...')
            .catch((err) => { logError('覆盖导入世界书失败', err); notify('error', err.message || String(err)); });
        },
      });
    }, '导入中...').catch((err) => { logError('导入世界书失败', err); notify('error', err.message || String(err)); });
    return true;
  },
};
