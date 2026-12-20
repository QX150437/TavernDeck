import { escapeHtml, notify } from './utils.js';

const searchStates = new Map();

function getSearchState(targetId) {
  let st = searchStates.get(targetId);
  if (!st) {
    st = { query: '', replaceText: '', replaceOpen: false, caseSensitive: false, activeIdx: 0, matches: [] };
    searchStates.set(targetId, st);
  }
  return st;
}

export function resetEditorSearch(targetId = 'td-edit-content') {
  searchStates.set(targetId, { query: '', replaceText: '', replaceOpen: false, caseSensitive: false, activeIdx: 0, matches: [] });
}

export function setEditorSearchQuery(targetId, query, containerEl, opts = {}) {
  const root = containerEl || document;
  const ta = root.querySelector(`#${targetId}`);
  const inp = root.querySelector(`[data-role='editor-search-input'][data-target='${targetId}']`);
  const st = getSearchState(targetId);
  st.query = String(query || '');
  st.caseSensitive = !!opts.caseSensitive;
  st.activeIdx = 0;

  if (inp) inp.value = st.query;
  const caseBtn = root.querySelector(`[data-action='es-case'][data-target='${targetId}']`);
  if (caseBtn) caseBtn.classList.toggle('active', st.caseSensitive);

  if (ta && st.query) {
    const matches = findMatches(ta.value || '', st.query, st.caseSensitive);
    st.matches = matches;
    if (typeof opts.preferredOffset === 'number' && opts.preferredOffset >= 0 && matches.length > 0) {
      let bestIdx = matches.findIndex((m) => m.start === opts.preferredOffset);
      if (bestIdx < 0) bestIdx = matches.findIndex((m) => m.start >= opts.preferredOffset);
      if (bestIdx >= 0) st.activeIdx = bestIdx;
    }
  }

  syncEditorSearchHighlights(targetId, root, false);
  if (opts.scrollToActive !== false) {
    requestAnimationFrame(() => syncEditorSearchHighlights(targetId, root, true));
  }
}

function findMatches(text, query, caseSensitive) {
  if (!query) return [];
  const hay = caseSensitive ? text : text.toLowerCase();
  const needle = caseSensitive ? query : query.toLowerCase();
  if (!needle) return [];
  const matches = [];
  let pos = 0;
  while (pos <= hay.length - needle.length) {
    const idx = hay.indexOf(needle, pos);
    if (idx < 0) break;
    matches.push({ start: idx, end: idx + needle.length });
    pos = idx + needle.length;
    if (matches.length >= 2000) break;
  }
  return matches;
}

export function renderSearchableTextareaHtml({
  id = 'td-edit-content',
  value = '',
  placeholder = '',
  minHeight = '160px',
  readonly = false,
} = {}) {
  resetEditorSearch(id);
  const roAttr = readonly ? 'readonly' : '';
  const phAttr = placeholder ? `placeholder='${escapeHtml(placeholder)}'` : '';
  return `
    <div class='td-hl-wrap td-editor-hl-wrap' data-search-wrap='${escapeHtml(id)}' style='min-height:${escapeHtml(minHeight)};'>
      <div class='td-hl-backdrop' id='${escapeHtml(id)}-bd' aria-hidden='true'></div>
      <textarea class='td-textarea td-hl-textarea td-scroll' id='${escapeHtml(id)}' ${phAttr} ${roAttr}>${escapeHtml(value)}</textarea>
    </div>
    <div class='td-editor-search-bar' data-search-bar='${escapeHtml(id)}'>
      <div class='td-search-input-wrap' style='flex:1;min-width:110px;'>
        <input class='td-search-input td-editor-search-input' data-role='editor-search-input' data-target='${escapeHtml(id)}' type='text' placeholder='搜索正文关键词并高亮...' value='' />
      </div>
      <span class='td-editor-search-count' data-role='editor-search-count' data-target='${escapeHtml(id)}'>0/0</span>
      <button type='button' class='td-btn sm' data-action='es-prev' data-target='${escapeHtml(id)}' title='上一个匹配 (Shift+Enter)'>↑</button>
      <button type='button' class='td-btn sm' data-action='es-next' data-target='${escapeHtml(id)}' title='下一个匹配 (Enter)'>↓</button>
      <button type='button' class='td-chip' data-action='es-case' data-target='${escapeHtml(id)}' title='区分大小写'>Aa</button>
      ${readonly ? '' : `<button type='button' class='td-btn sm' data-action='es-toggle-replace' data-target='${escapeHtml(id)}' title='展开/收起替换栏'>替换</button>`}
      <button type='button' class='td-btn sm' data-action='es-clear' data-target='${escapeHtml(id)}' title='清空搜索'>清空</button>
    </div>
    ${readonly ? '' : `
      <div class='td-editor-replace-bar' data-replace-bar='${escapeHtml(id)}'>
        <div class='td-search-input-wrap' style='flex:1;min-width:110px;'>
          <input class='td-search-input td-editor-search-input' data-role='editor-replace-input' data-target='${escapeHtml(id)}' type='text' placeholder='替换为（留空即删除）...' value='' />
        </div>
        <button type='button' class='td-btn sm' data-action='es-replace-one' data-target='${escapeHtml(id)}' title='替换当前匹配 (Enter)'>替换</button>
        <button type='button' class='td-btn sm primary' data-action='es-replace-all' data-target='${escapeHtml(id)}' title='替换全部匹配'>全部替换</button>
      </div>`}`;
}

export function syncEditorSearchHighlights(targetId, containerEl, scrollToActive = false) {
  const root = containerEl || document;
  const ta = root.querySelector(`#${targetId}`);
  const wrap = root.querySelector(`[data-search-wrap='${targetId}']`);
  const bd = root.querySelector(`#${targetId}-bd`);
  const countEl = root.querySelector(`[data-role='editor-search-count'][data-target='${targetId}']`);
  if (!ta || !wrap || !bd) return;

  const st = getSearchState(targetId);
  const query = st.query || '';
  const text = ta.value || '';

  if (!query) {
    st.matches = [];
    st.activeIdx = 0;
    wrap.classList.remove('has-search');
    bd.innerHTML = '';
    if (countEl) countEl.textContent = '0/0';
    return;
  }

  const matches = findMatches(text, query, st.caseSensitive);
  st.matches = matches;
  if (matches.length === 0) st.activeIdx = 0;
  else if (st.activeIdx >= matches.length || st.activeIdx < 0) st.activeIdx = 0;

  wrap.classList.add('has-search');

  let html = '';
  let last = 0;
  for (let i = 0; i < matches.length; i++) {
    const m = matches[i];
    if (m.start > last) html += escapeHtml(text.slice(last, m.start));
    const cls = i === st.activeIdx ? 'td-es-hit is-current' : 'td-es-hit';
    html += `<mark class='${cls}' data-hit-idx='${i}'>${escapeHtml(text.slice(m.start, m.end))}</mark>`;
    last = m.end;
  }
  if (last < text.length) html += escapeHtml(text.slice(last));
  if (text.endsWith('\n') || text === '') html += '\u200b';
  bd.innerHTML = html;

  if (countEl) {
    countEl.textContent = matches.length > 0 ? `${st.activeIdx + 1}/${matches.length}` : '0/0';
  }

  if (scrollToActive && matches.length > 0) {
    const curMark = bd.querySelector(`mark[data-hit-idx='${st.activeIdx}']`);
    if (curMark) {
      const targetTop = Math.max(0, curMark.offsetTop - Math.floor(ta.clientHeight * 0.4));
      ta.scrollTop = targetTop;
    }
  }
  bd.scrollTop = ta.scrollTop;
  bd.scrollLeft = ta.scrollLeft;
}

export function bindEditorSearchEvents(containerEl) {
  if (!containerEl) return;
  containerEl.querySelectorAll('.td-editor-hl-wrap .td-hl-textarea').forEach((ta) => {
    if (ta.dataset.tdEsScrollBound) return;
    ta.dataset.tdEsScrollBound = '1';
    const targetId = ta.id;
    const bd = containerEl.querySelector(`#${targetId}-bd`);
    if (!bd) return;
    ta.addEventListener('scroll', () => {
      bd.scrollTop = ta.scrollTop;
      bd.scrollLeft = ta.scrollLeft;
    }, { passive: true });
  });
}

function stepSearchMatch(targetId, containerEl, delta) {
  const st = getSearchState(targetId);
  if (!st.query || st.matches.length === 0) {
    syncEditorSearchHighlights(targetId, containerEl, true);
    return;
  }
  const len = st.matches.length;
  st.activeIdx = ((st.activeIdx + delta) % len + len) % len;
  syncEditorSearchHighlights(targetId, containerEl, true);
}

function performEditorReplace(targetId, containerEl, replaceAll, onAfterReplace) {
  const root = containerEl || document;
  const ta = root.querySelector(`#${targetId}`);
  if (!ta || ta.readOnly) return;

  const st = getSearchState(targetId);
  if (!st.query) {
    notify('warning', '请先输入要搜索的关键词');
    root.querySelector(`[data-role='editor-search-input'][data-target='${targetId}']`)?.focus();
    return;
  }

  const text = ta.value || '';
  const matches = findMatches(text, st.query, st.caseSensitive);
  if (matches.length === 0) {
    syncEditorSearchHighlights(targetId, root, false);
    notify('info', '未找到匹配内容');
    return;
  }

  const rep = st.replaceText ?? '';
  if (replaceAll) {
    let out = '';
    let last = 0;
    for (let i = 0; i < matches.length; i++) {
      out += text.slice(last, matches[i].start) + rep;
      last = matches[i].end;
    }
    out += text.slice(last);
    ta.value = out;
    st.activeIdx = 0;
    syncEditorSearchHighlights(targetId, root, false);
    if (typeof onAfterReplace === 'function') onAfterReplace();
    notify('success', `已替换 ${matches.length} 处匹配内容`);
    return;
  }

  if (st.activeIdx >= matches.length || st.activeIdx < 0) st.activeIdx = 0;
  const m = matches[st.activeIdx];
  const nextText = text.slice(0, m.start) + rep + text.slice(m.end);
  ta.value = nextText;

  const nextMatches = findMatches(nextText, st.query, st.caseSensitive);
  if (nextMatches.length === 0) {
    st.activeIdx = 0;
  } else {
    const afterOffset = m.start + rep.length;
    const nextIdx = nextMatches.findIndex((item) => item.start >= afterOffset);
    st.activeIdx = nextIdx >= 0 ? nextIdx : 0;
  }
  syncEditorSearchHighlights(targetId, root, true);
  if (typeof onAfterReplace === 'function') onAfterReplace();
}

export function handleEditorSearchClick(e, actionEl, action, containerEl, opts = {}) {
  const targetId = actionEl.getAttribute('data-target');
  if (!targetId) return false;
  const root = containerEl || document;
  if (action === 'es-prev') {
    stepSearchMatch(targetId, root, -1);
    return true;
  }
  if (action === 'es-next') {
    stepSearchMatch(targetId, root, 1);
    return true;
  }
  if (action === 'es-case') {
    const st = getSearchState(targetId);
    st.caseSensitive = !st.caseSensitive;
    st.activeIdx = 0;
    actionEl.classList.toggle('active', st.caseSensitive);
    syncEditorSearchHighlights(targetId, root, true);
    return true;
  }
  if (action === 'es-toggle-replace') {
    const st = getSearchState(targetId);
    st.replaceOpen = !st.replaceOpen;
    actionEl.classList.toggle('primary', st.replaceOpen);
    const bar = root.querySelector(`[data-replace-bar='${targetId}']`);
    if (bar) {
      bar.classList.toggle('is-open', st.replaceOpen);
      if (st.replaceOpen) {
        bar.querySelector(`[data-role='editor-replace-input'][data-target='${targetId}']`)?.focus();
      }
    }
    return true;
  }
  if (action === 'es-replace-one') {
    performEditorReplace(targetId, root, false, opts.onAfterReplace);
    return true;
  }
  if (action === 'es-replace-all') {
    performEditorReplace(targetId, root, true, opts.onAfterReplace);
    return true;
  }
  if (action === 'es-clear') {
    const st = getSearchState(targetId);
    st.query = '';
    st.activeIdx = 0;
    st.matches = [];
    const inp = root.querySelector(`[data-role='editor-search-input'][data-target='${targetId}']`);
    if (inp) { inp.value = ''; inp.focus(); }
    syncEditorSearchHighlights(targetId, root, false);
    return true;
  }
  return false;
}

export function handleEditorSearchInput(e, containerEl) {
  const target = e.target;
  if (!target) return false;
  const role = target.getAttribute('data-role');
  if (role === 'editor-search-input') {
    const targetId = target.getAttribute('data-target');
    if (!targetId) return false;
    const st = getSearchState(targetId);
    st.query = target.value || '';
    st.activeIdx = 0;
    syncEditorSearchHighlights(targetId, containerEl, true);
    return true;
  }
  if (role === 'editor-replace-input') {
    const targetId = target.getAttribute('data-target');
    if (!targetId) return false;
    const st = getSearchState(targetId);
    st.replaceText = target.value || '';
    return true;
  }
  if (target.id && (containerEl || document).querySelector(`[data-search-wrap='${target.id}']`)) {
    syncEditorSearchHighlights(target.id, containerEl, false);
  }
  return false;
}

export function handleEditorSearchKeydown(e, containerEl, opts = {}) {
  const target = e.target;
  if (!target || e.key !== 'Enter' || e.isComposing) return false;
  const role = target.getAttribute('data-role');
  if (role === 'editor-search-input') {
    e.preventDefault();
    const targetId = target.getAttribute('data-target');
    if (targetId) stepSearchMatch(targetId, containerEl, e.shiftKey ? -1 : 1);
    return true;
  }
  if (role === 'editor-replace-input') {
    e.preventDefault();
    const targetId = target.getAttribute('data-target');
    if (targetId) performEditorReplace(targetId, containerEl, false, opts.onAfterReplace);
    return true;
  }
  return false;
}
