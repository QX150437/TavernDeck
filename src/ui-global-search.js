import { escapeHtml, hasTH, callTH, notify, copyToClipboard, logError } from './utils.js';
import { state } from './store.js';
import { getPresetDetail, getPresetRegexes } from './preset-manager.js';
import { cloneWorldbookEntry } from './utils.js';
import { ICONS, uiCtx, withBtnLoading } from './ui-common.js';

let gsSearchTimer = null;

function makeSnippet(text, query) {
  const s = String(text || '');
  if (!s) return '';
  const idx = s.toLowerCase().indexOf(query);
  if (idx < 0) return s.replace(/\s+/g, ' ').trim().slice(0, 90);
  const start = Math.max(0, idx - 26);
  const end = Math.min(s.length, idx + query.length + 54);
  return `${start > 0 ? '…' : ''}${s.slice(start, end).replace(/\s+/g, ' ')}${end < s.length ? '…' : ''}`;
}

function collectPresetMatches(presetName, query, results) {
  let detail = null;
  try { detail = getPresetDetail(presetName); } catch (e) { return; }
  ['prompts', 'prompts_unused'].forEach((listName) => {
    const arr = Array.isArray(detail[listName]) ? detail[listName] : [];
    arr.forEach((p, idx) => {
      if (!p) return;
      const name = String(p.name || p.id || '');
      const content = typeof p.content === 'string' ? p.content : '';
      const hitName = name.toLowerCase().includes(query);
      const hitBody = content.toLowerCase().includes(query);
      if (hitName || hitBody) {
        results.push({
          kind: 'preset',
          presetName,
          listName,
          idx,
          title: name || `条目 #${idx + 1}`,
          meta: `${presetName === 'in_use' ? '实时预设' : presetName} · ${listName === 'prompts_unused' ? '未添加池' : '主列表'} #${idx + 1}`,
          snippet: hitBody ? makeSnippet(content, query) : (content.slice(0, 80).replace(/\s+/g, ' ') || '（无正文）'),
        });
      }
    });
  });
}

function collectRegexMatches(scopeType, presetName, scopeLabel, query, results) {
  let arr = [];
  try {
    if (scopeType === 'preset') {
      arr = getPresetRegexes(presetName);
    } else if (hasTH('getTavernRegexes')) {
      const target = scopeType === 'global' ? { type: 'global' } : { type: 'character', name: 'current' };
      arr = callTH('getTavernRegexes', target) || [];
    }
  } catch (e) { return; }
  (Array.isArray(arr) ? arr : []).forEach((r, idx) => {
    if (!r) return;
    const name = String(r.script_name || r.id || '');
    const find = String(r.find_regex || '');
    const rep = String(r.replace_string || '');
    if (name.toLowerCase().includes(query) || find.toLowerCase().includes(query) || rep.toLowerCase().includes(query)) {
      results.push({
        kind: 'regex',
        scopeType,
        presetName,
        idx,
        title: name || `正则 #${idx + 1}`,
        meta: `${scopeLabel} #${idx + 1}`,
        snippet: find.toLowerCase().includes(query) ? `查找: ${makeSnippet(find, query)}` : makeSnippet(rep || find, query),
      });
    }
  });
}

function renderGlobalSearchModal(m, modalLayerEl) {
  const scope = m.scope || 'all';
  const q = (m.query || '').trim();
  const qLower = q.toLowerCase();
  const results = [];

  if (qLower.length >= 1) {
    if (scope === 'all' || scope === 'preset') {
      const presetNames = m.allPresets
        ? (hasTH('getPresetNames') ? (callTH('getPresetNames') || []).filter((n) => n && n !== 'in_use') : [])
        : [state.presetName || 'in_use'];
      presetNames.forEach((pn) => collectPresetMatches(pn, qLower, results));
    }
    if (scope === 'all' || scope === 'regex') {
      collectRegexMatches('global', '', '全局正则', qLower, results);
      if (state.hasCharacter) collectRegexMatches('character', '', '角色卡正则', qLower, results);
      if (state.presetName) collectRegexMatches('preset', state.presetName, `预设正则(${state.presetName})`, qLower, results);
    }
    if (scope === 'all' || scope === 'worldbook') {
      const wbGroups = state.catalog?.worldbook?.groups || [];
      wbGroups.forEach((g) => {
        (g.items || []).forEach((it, idx) => {
          const name = String(it.name || '');
          const content = String(it.raw?.content || '');
          const keys = Array.isArray(it.raw?.strategy?.keys) ? it.raw.strategy.keys.join(' ') : '';
          if (name.toLowerCase().includes(qLower) || content.toLowerCase().includes(qLower) || keys.toLowerCase().includes(qLower)) {
            results.push({
              kind: 'worldbook',
              bookName: g.bookName,
              idx,
              uid: it.uid,
              title: name || `条目 #${it.uid}`,
              meta: `世界书「${g.bookName}」 #${idx + 1}`,
              snippet: content.toLowerCase().includes(qLower) ? makeSnippet(content, qLower) : (keys ? `关键词: ${keys}` : makeSnippet(content, qLower)),
            });
          }
        });
      });
    }
  }

  m._lastResults = results.slice(0, 150);
  const shown = m._lastResults;
  const rowsHtml = !q
    ? "<div class='td-group-empty'>输入关键词、变量名或标签，即可跨预设 / 世界书 / 正则全局检索</div>"
    : (shown.length === 0
      ? "<div class='td-group-empty'>未找到匹配内容（如需搜全部预设，可勾选上方「全部预设」）</div>"
      : shown.map((r, i) => {
          const tagCls = r.kind === 'preset' ? 'multi' : (r.kind === 'worldbook' ? 'ok' : 'single');
          const tagLabel = r.kind === 'preset' ? '预设' : (r.kind === 'worldbook' ? '世界书' : '正则');
          return `
            <div class='td-mgr-row' style='padding:8px 10px;gap:4px;'>
              <div class='td-mgr-row-head is-wrap-head'>
                <div class='td-mgr-row-left' style='gap:5px;flex-wrap:wrap;align-items:center;'>
                  <span class='td-mode-tag ${tagCls}'>${tagLabel}</span>
                  <span class='td-mgr-row-title is-wrap' style='font-size:12.5px;'>${escapeHtml(r.title)}</span>
                </div>
                <span class='td-src-badge'>${escapeHtml(r.meta)}</span>
              </div>
              <div style='font-size:11.5px;color:var(--td-text-muted);line-height:1.45;word-break:break-word;'>${escapeHtml(r.snippet)}</div>
              <div class='td-mgr-row-actions'>
                <button type='button' class='td-btn xs primary' data-action='gs-open-item' data-ridx='${i}'>定位编辑</button>
                <button type='button' class='td-btn xs' data-action='gs-copy-snippet' data-ridx='${i}'>复制片段</button>
              </div>
            </div>`;
        }).join(''));

  modalLayerEl.innerHTML = `
    <div class='td-modal td-modal-tall'>
      <div class='td-modal-head'>
        <div class='td-modal-title'>${ICONS.code} 全局搜索（预设 / 世界书 / 正则）</div>
        <div class='td-modal-head-actions'>
          <button type='button' class='td-icon-btn' data-action='close-modal'>${ICONS.close}</button>
        </div>
      </div>
      <div class='td-modal-body td-picker-body' style='gap:7px;'>
        <div class='td-search-input-wrap'>
          <input class='td-input' id='td-gs-input' type='text' placeholder='搜索提示词、变量名、标签或正则...' value='${escapeHtml(m.query || '')}' style='height:34px;font-size:13px;padding:0 ${m.query ? '26px' : '10px'} 0 10px;' />
          ${m.query ? `<button type='button' class='td-search-clear' data-action='gs-clear'>${ICONS.close}</button>` : ''}
        </div>
        <div class='td-filter-bar' style='justify-content:space-between;'>
          <div style='display:flex;gap:5px;flex-wrap:wrap;'>
            ${[['all', '全部'], ['preset', '预设'], ['worldbook', '世界书'], ['regex', '正则']].map(([v, label]) => (
              `<button type='button' class='td-chip sm ${scope === v ? 'active' : ''}' data-action='gs-set-scope' data-scope='${v}'>${label}</button>`
            )).join('')}
          </div>
          <span style='display:inline-flex;align-items:center;gap:4px;font-size:11.5px;color:var(--td-text-muted);'>
            <input type='checkbox' class='td-checkbox sm' id='td-gs-all-presets' ${m.allPresets ? 'checked' : ''} />
            <span>含全部预设</span>
          </span>
        </div>
        ${q ? `<div style='font-size:11.5px;color:var(--td-text-muted);flex-shrink:0;'>找到 ${results.length} 条结果${results.length > 150 ? '（仅显示前 150 条）' : ''}</div>` : ''}
        <div class='td-picker-list td-scroll'>${rowsHtml}</div>
      </div>
      <div class='td-modal-foot'><button type='button' class='td-btn primary' data-action='close-modal'>完成</button></div>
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
}

export const globalSearchUiModule = {
  renderModal(m, modalLayerEl) {
    if (m.type === 'globalSearch') {
      renderGlobalSearchModal(m, modalLayerEl);
      return true;
    }
    return false;
  },

  handleClick(e, actionEl, action) {
    if (action === 'open-global-search') {
      state.modal = { type: 'globalSearch', scope: 'all', query: '', allPresets: false, _lastResults: [] };
      uiCtx.renderModal();
      setTimeout(() => uiCtx.getModalLayer()?.querySelector('#td-gs-input')?.focus(), 40);
      return true;
    }
    if (state.modal?.type !== 'globalSearch') return false;
    const m = state.modal;

    if (action === 'gs-clear') { m.query = ''; uiCtx.renderModal(); return true; }
    if (action === 'gs-set-scope') { m.scope = actionEl.getAttribute('data-scope') || 'all'; uiCtx.renderModal(); return true; }
    if (action === 'gs-copy-snippet') {
      const item = m._lastResults?.[Number(actionEl.getAttribute('data-ridx'))];
      if (item) {
        copyToClipboard(item.snippet || item.title)
          .then(() => notify('success', '片段已复制'))
          .catch(() => notify('error', '复制失败'));
      }
      return true;
    }
    if (action === 'gs-open-item') {
      const item = m._lastResults?.[Number(actionEl.getAttribute('data-ridx'))];
      if (!item) return true;
      const returnModal = Object.assign({}, m, {
        _pendingScrollTop: uiCtx.getModalLayer()?.querySelector('.td-picker-list')?.scrollTop || 0,
      });
      const returnLabel = '返回全局搜索';
      if (item.kind === 'preset') {
        try {
          const detailData = getPresetDetail(item.presetName);
          state.modal = {
            type: 'presetDetail',
            presetName: item.presetName,
            data: detailData,
            savedSnapshot: JSON.stringify(detailData),
            tab: item.listName === 'prompts_unused' ? 'unused' : 'prompts',
            query: '',
            dirty: false,
            _pendingFocusIdx: item.idx,
            returnModal,
            returnLabel,
          };
          uiCtx.renderModal();
        } catch (err) { logError('打开预设条目失败', err); notify('error', err?.message || String(err)); }
        return true;
      }
      if (item.kind === 'worldbook') {
        withBtnLoading(actionEl, () => callTH('getWorldbook', item.bookName).then((entries) => {
          const cloned = (entries || []).map(cloneWorldbookEntry);
          const targetIdx = cloned.findIndex((x) => Number(x.uid) === Number(item.uid));
          state.modal = {
            type: 'worldbookDetail',
            bookName: item.bookName,
            entries: cloned,
            savedSnapshot: JSON.stringify(cloned),
            query: '',
            dirty: false,
            _pendingFocusIdx: targetIdx >= 0 ? targetIdx : item.idx,
            returnModal,
            returnLabel,
          };
          uiCtx.renderModal();
        }).catch((err) => { logError('打开世界书条目失败', err); notify('error', err?.message || String(err)); }));
        return true;
      }
      if (item.kind === 'regex') {
        state.modal = {
          type: 'regexManager',
          scopeType: item.scopeType,
          presetName: item.presetName || state.presetName || 'in_use',
          query: '',
          regexes: null,
          _loadedKey: '',
          _pendingFocusIdx: item.idx,
          returnModal,
          returnLabel,
        };
        uiCtx.renderModal();
        return true;
      }
    }
    return false;
  },

  handleInput(e) {
    if (e.target?.id === 'td-gs-input' && state.modal?.type === 'globalSearch') {
      state.modal.query = e.target.value;
      if (gsSearchTimer) clearTimeout(gsSearchTimer);
      gsSearchTimer = setTimeout(() => { gsSearchTimer = null; uiCtx.renderModal(); }, 150);
      return true;
    }
    return false;
  },

  handleChange(e) {
    if (e.target?.id === 'td-gs-all-presets' && state.modal?.type === 'globalSearch') {
      state.modal.allPresets = !!e.target.checked;
      uiCtx.renderModal();
      return true;
    }
    return false;
  },
};
