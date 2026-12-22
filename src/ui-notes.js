import {
  escapeHtml, formatTime, genId, getST, hasTH, callTH,
  notify, copyToClipboard, downloadTextFile, logWarn,
} from './utils.js';
import {
  state, saveStore, readBackendJsonFile, writeBackendJsonFile,
  getSnapshotPayload, setSnapshotPayload, deleteSnapshotPayload,
} from './store.js';
import { isInActiveChat } from './worldbook-manager.js';
import {
  ICONS, uiCtx, openConfirm, openPrompt, withBtnLoading,
  renderTagCheckboxesHtml, renderTagManagerPopupHtml,
} from './ui-common.js';

const NOTE_FILE_NAME = 'taverndeck_notes.json';
const DEFAULT_NOTE_TAGS = ['约定', '生日', '喜好', '设定', '重要', '待办'];

function getPreviewFontSize() {
  const n = Number(state.store?.settings?.previewFontSize);
  return (!Number.isNaN(n) && n >= 11 && n <= 24) ? Math.round(n) : 13;
}

const noteStore = {
  loaded: false,
  loading: false,
  metaTs: -1,
  items: [],
  folders: [],
  categories: DEFAULT_NOTE_TAGS.slice(),
};
let noteWriteChain = Promise.resolve();
let noteSearchTimer = null;

function scheduleNotesRender() {
  if (noteSearchTimer) clearTimeout(noteSearchTimer);
  noteSearchTimer = setTimeout(() => {
    noteSearchTimer = null;
    uiCtx.renderModal();
  }, 120);
}

function getCurrentChatMeta() {
  const st = getST();
  const charName = hasTH('getCurrentCharacterName') ? (callTH('getCurrentCharacterName') || '') : '';
  let charId = '';
  try {
    if (hasTH('getCurrentCharacterId')) charId = String(callTH('getCurrentCharacterId') || '');
  } catch (e) {}
  if (!charId) charId = charName || '';
  const chatId = String(st?.getCurrentChatId?.() || st?.chatId || '').trim();
  return { inChat: isInActiveChat(), charName, charId, chatId };
}

function getNotesMeta() {
  return state.store?.extensions?.notesMeta || null;
}

async function ensureNotesLoaded(force = false) {
  const meta = getNotesMeta();
  const curMetaTs = Number(meta?.updatedAt) || 0;
  if (!force && noteStore.loaded && noteStore.metaTs === curMetaTs) return noteStore;
  if (noteStore.loading) return noteStore;
  noteStore.loading = true;
  try {
    const doc = await readBackendJsonFile(NOTE_FILE_NAME, meta?.fileName || '');
    noteStore.items = Array.isArray(doc?.items) ? doc.items : [];
    noteStore.folders = Array.isArray(doc?.folders) ? doc.folders : [];
    noteStore.categories = Array.isArray(doc?.categories)
      ? doc.categories.filter((x) => typeof x === 'string' && x.trim())
      : DEFAULT_NOTE_TAGS.slice();
    noteStore.loaded = true;
    noteStore.metaTs = curMetaTs;
  } catch (e) {
    logWarn('读取后端笔记文件失败', e);
    noteStore.items = [];
    noteStore.folders = [];
    noteStore.categories = DEFAULT_NOTE_TAGS.slice();
    noteStore.loaded = true;
  } finally {
    noteStore.loading = false;
  }
  return noteStore;
}

function persistNotesToBackend() {
  const snapshot = {
    app: 'TavernDeck',
    updatedAt: Date.now(),
    folders: JSON.parse(JSON.stringify(noteStore.folders)),
    categories: noteStore.categories.slice(),
    items: JSON.parse(JSON.stringify(noteStore.items)),
  };
  noteWriteChain = noteWriteChain.then(async () => {
    const prevMeta = getNotesMeta();
    const res = await writeBackendJsonFile(NOTE_FILE_NAME, snapshot, { prevFileName: prevMeta?.fileName || '' });
    state.store.extensions = state.store.extensions || {};
    state.store.extensions.notesMeta = {
      fileName: res.fileName || NOTE_FILE_NAME,
      count: snapshot.items.length,
      folderCount: snapshot.folders.length,
      bytes: res.bytes,
      updatedAt: snapshot.updatedAt,
    };
    noteStore.metaTs = snapshot.updatedAt;
    saveStore(state.store, { silent: true });
  }).catch((err) => {
    logWarn('写入后端笔记文件失败', err);
    notify('warning', `笔记写入后端失败：${err?.message || err}`);
  });
  return noteWriteChain;
}

function saveNoteCategories(list) {
  noteStore.categories = Array.from(new Set(
    (Array.isArray(list) ? list : []).map((s) => String(s || '').trim()).filter(Boolean),
  ));
  persistNotesToBackend();
  return noteStore.categories;
}

function matchScope(item, scope, meta) {
  if (scope === 'chat') return meta.chatId ? item.chatId === meta.chatId : !item.chatId;
  if (scope === 'char') return meta.charId ? item.charId === meta.charId : !item.charId;
  return true;
}

function parseNoteTagsInput(raw) {
  return Array.from(new Set(
    String(raw || '').split(/[\n,，、\s]+/).map((s) => s.trim()).filter(Boolean),
  ));
}

function getNoteTags(it) {
  const arr = [];
  if (Array.isArray(it?.tags)) it.tags.forEach((t) => { const s = String(t || '').trim(); if (s) arr.push(s); });
  if (typeof it?.tag === 'string' && it.tag.trim()) arr.push(it.tag.trim());
  return Array.from(new Set(arr));
}

function setNoteTags(it, tagsArr) {
  const clean = Array.from(new Set((Array.isArray(tagsArr) ? tagsArr : []).map((s) => String(s || '').trim()).filter(Boolean)));
  it.tags = clean;
  it.tag = clean[0] || '';
  return clean;
}

function getAllNoteTagsSummary(items) {
  const map = new Map();
  (noteStore.categories || []).forEach((t) => {
    const clean = String(t || '').trim();
    if (clean && !map.has(clean)) map.set(clean, 0);
  });
  (items || []).forEach((it) => {
    getNoteTags(it).forEach((t) => {
      map.set(t, (map.get(t) || 0) + 1);
    });
  });
  return Array.from(map.entries())
    .map(([tag, count]) => ({ tag, count }))
    .sort((a, b) => (b.count - a.count) || a.tag.localeCompare(b.tag, 'zh-CN'));
}

function getFilteredNotes(m, meta) {
  const scope = m.scope || (meta.chatId ? 'chat' : 'all');
  const folderFilter = m.folderFilter || 'all';
  const tagFilter = m.tagFilter || 'all';
  const q = (m.query || '').trim().toLowerCase();
  const folderById = new Map(noteStore.folders.map((f) => [f.id, f.name]));

  return noteStore.items
    .filter((it) => {
      if (!matchScope(it, scope, meta)) return false;
      const fid = it.folderId || '';
      if (folderFilter === 'unfiled' && fid && folderById.has(fid)) return false;
      if (folderFilter !== 'all' && folderFilter !== 'unfiled' && fid !== folderFilter) return false;
      const itemTags = getNoteTags(it);
      if (tagFilter !== 'all' && !itemTags.includes(tagFilter)) return false;
      if (!q) return true;
      return (it.content || '').toLowerCase().includes(q)
        || (it.title || '').toLowerCase().includes(q)
        || (it.note || '').toLowerCase().includes(q)
        || itemTags.some((t) => t.toLowerCase().includes(q))
        || (it.charName || '').toLowerCase().includes(q);
    })
    .slice()
    .sort((a, b) => (!!b.pinned - !!a.pinned) || ((b.updatedAt || b.createdAt || 0) - (a.updatedAt || a.createdAt || 0)));
}

function addNoteItem({ content, tags = [], folderId = '', meta = null }) {
  const clean = String(content || '').trim();
  if (!clean) return null;
  const ctxMeta = meta || getCurrentChatMeta();
  const cleanTags = Array.from(new Set((Array.isArray(tags) ? tags : []).map((s) => String(s || '').trim()).filter(Boolean)));
  const note = {
    id: genId(),
    content: clean,
    tag: cleanTags[0] || '',
    tags: cleanTags,
    folderId: String(folderId || ''),
    pinned: false,
    charId: ctxMeta.charId || '',
    charName: ctxMeta.charName || '',
    chatId: ctxMeta.chatId || '',
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };
  noteStore.items.unshift(note);
  persistNotesToBackend();
  return note;
}

function exportNotesNotebook(items, format, titleLabel = '聊天笔记本') {
  if (!Array.isArray(items) || items.length === 0) {
    notify('warning', '当前范围没有可导出的笔记');
    return;
  }
  const folderById = new Map(noteStore.folders.map((f) => [f.id, f.name]));
  const safeBase = String(titleLabel).replace(/[\\/:*?"<>|]/g, '_');
  const dateStr = new Date().toISOString().slice(0, 10);
  if (format === 'txt') {
    const body = items.map((it, i) => {
      const fName = it.folderId ? (folderById.get(it.folderId) || '') : '';
      const head = it.title ? `[${i + 1}] ${it.title}` : `[${i + 1}]`;
      const itTags = getNoteTags(it);
      const meta = [fName, itTags.join('、'), it.charName, formatTime(it.updatedAt || it.createdAt)].filter(Boolean).join(' · ');
      return `${head}${meta ? `\n来源：${meta}` : ''}\n${it.content || ''}${it.note ? `\n\n备注：${it.note}` : ''}`;
    }).join('\n\n' + '-'.repeat(32) + '\n\n');
    downloadTextFile(`${titleLabel}（共 ${items.length} 条）\n导出时间：${dateStr}\n\n${body}\n`, `${safeBase}-${dateStr}.txt`);
    notify('success', `已导出 TXT 笔记本（${items.length} 条）`);
    return;
  }
  const md = [
    `# ${titleLabel}`,
    `> 共 ${items.length} 条 · 导出时间：${dateStr}`,
    '',
    ...items.map((it) => {
      const fName = it.folderId ? (folderById.get(it.folderId) || '') : '';
      const itTags = getNoteTags(it).map((t) => `\`${t}\``).join(' ');
      const tags = [fName ? `📁 ${fName}` : '', itTags, it.charName || '', formatTime(it.updatedAt || it.createdAt)].filter(Boolean).join(' · ');
      return `### ${it.title ? `${it.title}\n` : ''}${tags || '笔记'}\n\n${it.content || ''}${it.note ? `\n\n> **备注**：${it.note}` : ''}`;
    }),
  ].join('\n\n---\n\n');
  downloadTextFile(md, `${safeBase}-${dateStr}.md`, 'text/markdown;charset=utf-8');
  notify('success', `已导出 Markdown 笔记本（${items.length} 条）`);
}

function renderNotesModal(m, modalLayerEl) {
  const savedScrolls = {};
  modalLayerEl.querySelectorAll('[data-scroll-bar]').forEach((el) => {
    savedScrolls[el.getAttribute('data-scroll-bar')] = el.scrollLeft || 0;
  });
  const meta = getCurrentChatMeta();
  const allNotes = noteStore.items;
  const folders = noteStore.folders;
  const folderById = new Map(folders.map((f) => [f.id, f.name]));
  const categories = noteStore.categories;
  const scope = m.scope || (meta.chatId ? 'chat' : 'all');
  const folderFilter = m.folderFilter || 'all';
  const tagFilter = m.tagFilter || 'all';
  const draftTags = Array.isArray(m.draftTags) ? m.draftTags : (m.draftTags = []);
  const batchMode = !!m.batchMode;
  const selectedSet = m.selectedIds instanceof Set ? m.selectedIds : (m.selectedIds = new Set());

  const scopedNotes = allNotes.filter((it) => matchScope(it, scope, meta));
  const unfiledCount = scopedNotes.filter((it) => !it.folderId || !folderById.has(it.folderId)).length;
  const filtered = getFilteredNotes(m, meta);
  m._lastVisibleIds = filtered.map((x) => x.id);

  const batchBarHtml = batchMode ? `
    <div class='td-char-batch-bar'>
      <div style='display:flex;align-items:center;gap:5px;flex-wrap:wrap;'>
        <span class='td-mode-tag multi' data-role='note-batch-count'>已选 ${selectedSet.size}</span>
        <button type='button' class='td-chip sm' data-action='note-batch-all'>全选可见 (${filtered.length})</button>
        <button type='button' class='td-chip sm' data-action='note-batch-none'>清空</button>
        <button type='button' class='td-btn xs' data-action='note-batch-tags' ${selectedSet.size === 0 ? 'disabled' : ''}>批量标签</button>
        <button type='button' class='td-btn xs danger' data-action='note-batch-del' style='margin-left:auto;' ${selectedSet.size === 0 ? 'disabled' : ''}>${ICONS.trash} 批量删除</button>
      </div>
    </div>` : '';

  const folderChipsHtml = `
    <div class='td-chip-bar-wrap'>
      <div class='td-filter-bar td-folder-bar' data-scroll-bar='note-folders' style='gap:4px;'>
        <button type='button' class='td-chip sm ${folderFilter === 'all' ? 'active' : ''}' data-action='note-set-folder' data-folder='all'>全部 (${scopedNotes.length})</button>
        <button type='button' class='td-chip sm ${folderFilter === 'unfiled' ? 'active' : ''}' data-action='note-set-folder' data-folder='unfiled'>未归类 (${unfiledCount})</button>
        ${folders.map((f) => {
          const cnt = scopedNotes.filter((it) => it.folderId === f.id).length;
          return `<button type='button' class='td-chip sm ${folderFilter === f.id ? 'active' : ''}' data-action='note-set-folder' data-folder='${escapeHtml(f.id)}'>📁 ${escapeHtml(f.name)} (${cnt})</button>`;
        }).join('')}
      </div>
      <button type='button' class='td-chip sm td-bar-fixed-btn' data-action='note-open-folder-mgr'>${ICONS.folderPlus} 管理文件夹</button>
    </div>`;

  const folderMgrHtml = '';

  const noteTagSummary = getAllNoteTagsSummary(scopedNotes);
  const allNoteTagNames = noteTagSummary.map((x) => x.tag);

  const draftTagChips = categories.map((t) => (
    `<button type='button' class='td-chip sm ${draftTags.includes(t) ? 'active' : ''}' data-action='note-pick-draft-tag' data-tag='${escapeHtml(t)}'>${escapeHtml(t)}</button>`
  )).join('');

  const filterTagChips = noteTagSummary.slice(0, 24).map(({ tag, count }) => (
    `<button type='button' class='td-chip sm ${tagFilter === tag ? 'active' : ''}' data-action='note-set-tag-filter' data-tag='${escapeHtml(tag)}'>${escapeHtml(tag)} (${count})</button>`
  )).join('');

  const rowsHtml = noteStore.loading
    ? `<div class='td-group-empty'>正在从酒馆后端读取聊天笔记...</div>`
    : filtered.map((it) => {
      const isEditing = m.editingId === it.id;
      const fName = it.folderId ? folderById.get(it.folderId) : '';
      const itTags = getNoteTags(it);
      const metaText = [it.charName || '', formatTime(it.updatedAt || it.createdAt)].filter(Boolean).join(' · ');
      if (isEditing) {
        if (!Array.isArray(m.editTags)) m.editTags = itTags.slice();
        return `
          <div class='td-mgr-row is-active'>
            ${renderTagCheckboxesHtml({
              allTags: allNoteTagNames,
              selectedTags: m.editTags,
              action: 'note-edit-toggle-tag',
              emptyHint: '暂无可选标签',
            })}
            <textarea class='td-textarea td-scroll' id='td-note-edit-text' style='min-height:76px;height:84px;font-size:13px;font-family:inherit;'>${escapeHtml(m.editContent ?? it.content)}</textarea>
            <div class='td-mgr-row-actions' style='justify-content:flex-end;'>
              <button type='button' class='td-btn sm' data-action='note-cancel-edit'>取消</button>
              <button type='button' class='td-btn sm primary' data-action='note-save-edit' data-id='${escapeHtml(it.id)}'>${ICONS.save} 保存</button>
            </div>
          </div>`;
      }
      const checked = batchMode && selectedSet.has(it.id);
      return `
        <div class='td-mgr-row ${it.pinned || checked ? 'is-active' : ''}'>
          <div class='td-mgr-row-head is-wrap-head'>
            <div class='td-mgr-row-left' style='flex-wrap:wrap;gap:5px;align-items:center;'>
              ${batchMode ? `<input type='checkbox' class='td-checkbox' data-action='note-batch-check' data-id='${escapeHtml(it.id)}' ${checked ? 'checked' : ''} />` : ''}
              ${it.pinned ? "<span class='td-mode-tag ok'>置顶</span>" : ''}
              ${fName ? `<span class='td-src-badge'>📁 ${escapeHtml(fName)}</span>` : ''}
              ${itTags.map((t) => `<span class='td-mode-tag multi'>${escapeHtml(t)}</span>`).join('')}
              ${it.title ? `<span class='td-mgr-row-title is-wrap' style='flex:1 1 110px;'>${escapeHtml(it.title)}</span>` : ''}
            </div>
            <span class='td-src-badge' style='flex-shrink:0;'>${escapeHtml(metaText)}</span>
          </div>
          <div class='td-jrn-note-body'>${escapeHtml(it.content)}</div>
          ${it.note ? `<div class='td-jrn-note-line'>备注：${escapeHtml(it.note)}</div>` : ''}
          ${batchMode ? '' : `
            <div class='td-mgr-row-actions'>
              <button type='button' class='td-btn sm primary' data-action='note-open-detail' data-id='${escapeHtml(it.id)}'>${ICONS.eye} 预览</button>
              <button type='button' class='td-btn sm' data-action='note-start-edit' data-id='${escapeHtml(it.id)}'>${ICONS.edit} 编辑</button>
              <button type='button' class='td-btn sm icon-only' data-action='note-quick-edit' data-id='${escapeHtml(it.id)}' title='编辑标题、文件夹、标签与备注'>${ICONS.sliders}</button>
              <button type='button' class='td-btn sm icon-only' data-action='note-move-folder' data-id='${escapeHtml(it.id)}' title='移动到文件夹'>${ICONS.folderPlus}</button>
              <button type='button' class='td-btn sm icon-only ${it.pinned ? 'primary' : ''}' data-action='note-pin' data-id='${escapeHtml(it.id)}' title='${it.pinned ? '取消置顶' : '置顶'}'>${ICONS.pin}</button>
              <button type='button' class='td-btn sm icon-only' data-action='note-copy' data-id='${escapeHtml(it.id)}' title='复制笔记'>${ICONS.copy}</button>
              <button type='button' class='td-btn sm icon-only danger' data-action='note-del' data-id='${escapeHtml(it.id)}' title='删除笔记'>${ICONS.trash}</button>
            </div>`}
        </div>`;
    }).join('');

  modalLayerEl.innerHTML = `
    <div class='td-modal td-modal-tall'>
      <div class='td-modal-head'>
        <div class='td-modal-title'>${ICONS.note} 聊天笔记${meta.charName ? ` · ${escapeHtml(meta.charName)}` : ''} (${allNotes.length})</div>
        <div class='td-modal-head-actions'>
          <button type='button' class='td-btn sm' data-action='open-favorites' title='跳转到收藏夹'>${ICONS.bookmark} 收藏</button>
          <button type='button' class='td-btn sm ${batchMode ? 'warn' : ''}' data-action='note-toggle-batch'>${batchMode ? '退出' : '批量'}</button>
          <button type='button' class='td-icon-btn' data-action='note-open-snapshots' title='笔记快照'>${ICONS.camera}</button>
          <button type='button' class='td-icon-btn' data-action='note-open-export' title='导出笔记本'>${ICONS.download}</button>
          <button class='td-icon-btn' data-action='open-help' data-help-key='notes' title='功能说明'>${ICONS.help}</button>
          <button class='td-icon-btn' data-action='close-modal'>${ICONS.close}</button>
        </div>
      </div>
      <div class='td-modal-body td-picker-body' style='gap:7px;'>
        ${folderChipsHtml}
        ${folderMgrHtml}
        <div class='td-jrn-quick-box'>
          <div style='display:flex;gap:6px;align-items:flex-end;'>
            <textarea class='td-textarea td-scroll' id='td-note-quick-input' style='flex:1;min-height:50px;height:56px;padding:7px 9px;font-size:13px;font-family:inherit;' placeholder='随手记下角色生日、喜好、约定...（Ctrl+Enter 快捷保存）'>${escapeHtml(m.draftContent || '')}</textarea>
            <button type='button' class='td-btn primary' data-action='note-quick-save' style='height:56px;padding:0 13px;flex-shrink:0;'>记下</button>
          </div>
          <div class='td-filter-bar' style='gap:4px;'>${draftTagChips}</div>
        </div>
        <div class='td-search-input-wrap'>
          <input class='td-input' id='td-note-search' type='text' placeholder='搜索笔记内容、标题、备注或标签...' value='${escapeHtml(m.query || '')}' style='height:30px;font-size:12.5px;border-radius:8px;padding:0 ${m.query ? '26px' : '10px'} 0 10px;' />
          ${m.query ? `<button type='button' class='td-search-clear' data-action='note-clear-search' title='清空'>${ICONS.close}</button>` : ''}
        </div>
        <div class='td-filter-bar' style='gap:4px;'>
          <button type='button' class='td-chip sm ${scope === 'chat' ? 'active' : ''}' data-action='note-set-scope' data-scope='chat'>当前聊天</button>
          <button type='button' class='td-chip sm ${scope === 'char' ? 'active' : ''}' data-action='note-set-scope' data-scope='char'>当前角色</button>
          <button type='button' class='td-chip sm ${scope === 'all' ? 'active' : ''}' data-action='note-set-scope' data-scope='all'>全部</button>
        </div>
        <div class='td-chip-bar-wrap'>
          <div class='td-filter-bar td-folder-bar' data-scroll-bar='note-tags' style='gap:4px;'>
            <button type='button' class='td-chip sm ${tagFilter === 'all' ? 'active' : ''}' data-action='note-set-tag-filter' data-tag='all'>全部标签</button>
            ${filterTagChips}
          </div>
          <button type='button' class='td-chip sm td-bar-fixed-btn' data-action='note-open-tag-mgr'>${ICONS.sliders} 管理标签</button>
        </div>
        ${batchBarHtml}
        <div class='td-picker-list td-scroll'>
          ${rowsHtml || "<div class='td-group-empty'>暂无笔记，在上方输入即可快速记录</div>"}
        </div>
      </div>
      <div class='td-modal-foot'>
        <button type='button' class='td-btn primary' data-action='close-modal'>完成</button>
      </div>
    </div>`;
  uiCtx.syncOverlayBounds();
  const restoreBars = () => {
    Object.keys(savedScrolls).forEach((key) => {
      const left = savedScrolls[key];
      if (left > 0) {
        const el = modalLayerEl.querySelector(`[data-scroll-bar='${key}']`);
        if (el) el.scrollLeft = left;
      }
    });
  };
  restoreBars();
  requestAnimationFrame(restoreBars);
}

export const notesUiModule = {
  renderSelectPopup(sp, selectLayerEl) {
    if (sp.type === 'noteSnapshots') {
      const snaps = (state.store?.snapshots || [])
        .filter((s) => s && s.kind === 'notes')
        .slice()
        .sort((a, b) => (b.updatedAt || b.createdAt || 0) - (a.updatedAt || a.createdAt || 0));
      const rowsHtml = snaps.length === 0
        ? "<div class='td-group-empty'>暂无聊天笔记快照，可在上方输入名称创建</div>"
        : snaps.map((s) => `
            <div class='td-storage-row' style='padding:8px 10px;'>
              <div class='td-storage-info'>
                <div class='td-storage-head-row'>
                  <span class='td-storage-title'>${escapeHtml(s.name)}</span>
                  ${s.auto ? "<span class='td-mode-tag single'>自动备份</span>" : ''}
                  <span class='td-src-badge'>${s.stats?.totalCount ?? 0} 条 · ${s.stats?.folderCount ?? 0} 文件夹</span>
                </div>
                <div class='td-storage-sub'>${escapeHtml(formatTime(s.updatedAt || s.createdAt))}</div>
              </div>
              <div class='td-storage-actions'>
                <button type='button' class='td-btn xs primary' data-action='note-snap-restore' data-snap-id='${escapeHtml(s.id)}'>恢复</button>
                <button type='button' class='td-btn xs danger' data-action='note-snap-del' data-snap-id='${escapeHtml(s.id)}'>删除</button>
              </div>
            </div>`).join('');
      selectLayerEl.innerHTML = `
        <div class='td-modal td-modal-tall'>
          <div class='td-modal-head'>
            <div class='td-modal-title'>${ICONS.camera} 聊天笔记快照 (${snaps.length})</div>
            <button type='button' class='td-icon-btn' data-action='close-select-popup'>${ICONS.close}</button>
          </div>
          <div class='td-modal-body td-picker-body' style='gap:8px;'>
            <div style='display:flex;gap:6px;align-items:center;flex-shrink:0;'>
              <input class='td-input' id='td-note-snap-name' type='text' placeholder='快照名称（留空自动命名）...' style='flex:1;height:32px;font-size:12.5px;border-radius:8px;' />
              <button type='button' class='td-btn sm primary' data-action='note-snap-create' style='height:32px;flex-shrink:0;'>${ICONS.camera} 创建快照</button>
            </div>
            <div style='font-size:11.5px;color:var(--td-text-muted);flex-shrink:0;'>当前笔记：${noteStore.items.length} 条 · ${noteStore.folders.length} 个文件夹 · ${noteStore.categories.length} 个标签。恢复前会自动留存一份备份。</div>
            <div class='td-picker-list td-scroll'>${rowsHtml}</div>
          </div>
          <div class='td-modal-foot'>
            <button type='button' class='td-btn primary' data-action='close-select-popup'>完成</button>
          </div>
        </div>`;
      uiCtx.syncOverlayBounds();
      return true;
    }

    if (sp.type === 'noteBatchTags' && state.modal?.type === 'notes') {
      const allTagNames = getAllNoteTagsSummary(noteStore.items).map((x) => x.tag);
      sp.addTags = Array.isArray(sp.addTags) ? sp.addTags : [];
      sp.remTags = Array.isArray(sp.remTags) ? sp.remTags : [];
      selectLayerEl.innerHTML = `
        <div class='td-modal td-modal-sm'>
          <div class='td-modal-head'>
            <div class='td-modal-title'>批量管理标签 (${sp.count} 条)</div>
            <button type='button' class='td-icon-btn' data-action='close-select-popup'>${ICONS.close}</button>
          </div>
          <div class='td-modal-body' style='gap:9px;'>
            <div class='td-field'>
              <label class='td-label'>添加标签（可多选）</label>
              ${renderTagCheckboxesHtml({
                allTags: allTagNames,
                selectedTags: sp.addTags,
                action: 'note-bt-toggle-add',
                addInputId: 'td-note-bt-add-input',
                addAction: 'note-bt-add-new',
              })}
            </div>
            <div class='td-field'>
              <label class='td-label'>移除标签（可多选）</label>
              ${renderTagCheckboxesHtml({
                allTags: allTagNames,
                selectedTags: sp.remTags,
                action: 'note-bt-toggle-rem',
                emptyHint: '暂无可移除的标签',
              })}
            </div>
          </div>
          <div class='td-modal-foot'>
            <button type='button' class='td-btn' data-action='close-select-popup'>取消</button>
            <button type='button' class='td-btn primary' data-action='note-batch-tags-confirm'>应用</button>
          </div>
        </div>`;
      uiCtx.syncOverlayBounds();
      return true;
    }

    if (sp.type === 'noteExport') {
      const m = state.modal?.type === 'notes' ? state.modal : null;
      const scope = sp.scope || 'visible';
      const curCount = m ? (m._lastVisibleIds?.length || 0) : 0;
      selectLayerEl.innerHTML = `
        <div class='td-modal td-modal-sm'>
          <div class='td-modal-head'><div class='td-modal-title'>${ICONS.download} 导出笔记本</div><button type='button' class='td-icon-btn' data-action='close-select-popup'>${ICONS.close}</button></div>
          <div class='td-modal-body' style='gap:10px;'>
            <div class='td-field'>
              <label class='td-label'>导出范围</label>
              <div class='td-seg-grid'>
                <button type='button' class='td-seg-card ${scope === 'visible' ? 'active' : ''}' data-action='note-exp-scope' data-scope='visible'><div class='td-seg-title'>当前筛选 (${curCount})</div><div class='td-seg-desc'>仅导出当前文件夹/搜索结果</div></button>
                <button type='button' class='td-seg-card ${scope === 'all' ? 'active' : ''}' data-action='note-exp-scope' data-scope='all'><div class='td-seg-title'>全部笔记 (${noteStore.items.length})</div><div class='td-seg-desc'>导出全部角色与文件夹笔记</div></button>
              </div>
            </div>
            <div class='td-field'>
              <label class='td-label'>选择导出格式</label>
              <div class='td-dual-btn-row'>
                <button type='button' class='td-btn sm primary' data-action='note-exp-do' data-fmt='md'>Markdown (.md)</button>
                <button type='button' class='td-btn sm' data-action='note-exp-do' data-fmt='txt'>纯文本 (.txt)</button>
              </div>
            </div>
          </div>
        </div>`;
      uiCtx.syncOverlayBounds();
      return true;
    }

    if (sp.type === 'noteTagManager') {
      const tags = getAllNoteTagsSummary(noteStore.items);
      if (!(sp.selected instanceof Set)) sp.selected = new Set();
      selectLayerEl.innerHTML = renderTagManagerPopupHtml({
        title: '笔记标签管理',
        tags,
        unitLabel: '条',
        filterAction: 'note-tm-filter',
        renameAction: 'note-tm-rename',
        delAction: 'note-tm-del',
        addInputId: 'td-note-tag-new-input',
        addAction: 'note-tm-add',
        resetAction: 'note-tm-reset',
        batchMode: !!sp.batchMode,
        selectedSet: sp.selected,
        batchToggleAction: 'note-tm-toggle-batch',
        batchCheckAction: 'note-tm-batch-check',
        batchAllAction: 'note-tm-batch-all',
        batchNoneAction: 'note-tm-batch-none',
        batchDelAction: 'note-tm-batch-del',
        emptyHint: '当前没有任何笔记标签，可在上方新增',
      });
      uiCtx.syncOverlayBounds();
      return true;
    }

    if (sp.type === 'noteFolderManager') {
      if (!(sp.selected instanceof Set)) sp.selected = new Set();
      const items = noteStore.folders.map((f) => ({
        value: f.id,
        label: f.name,
        count: noteStore.items.filter((x) => x && x.folderId === f.id).length,
      }));
      selectLayerEl.innerHTML = renderTagManagerPopupHtml({
        title: '笔记文件夹管理',
        tags: items,
        unitLabel: '条',
        itemAttr: 'data-id',
        badgePrefix: '📁 ',
        addPlaceholder: '新文件夹名称（回车创建）...',
        filterAction: 'note-fm-filter',
        renameAction: 'note-fm-rename',
        delAction: 'note-fm-del',
        addInputId: 'td-note-folder-new-input',
        addAction: 'note-fm-add',
        batchMode: !!sp.batchMode,
        selectedSet: sp.selected,
        batchToggleAction: 'note-fm-toggle-batch',
        batchCheckAction: 'note-fm-batch-check',
        batchAllAction: 'note-fm-batch-all',
        batchNoneAction: 'note-fm-batch-none',
        batchDelAction: 'note-fm-batch-del',
        emptyHint: '当前没有任何文件夹，可在上方新建',
      });
      uiCtx.syncOverlayBounds();
      return true;
    }

    if (sp.type === 'noteQuickEdit') {
      const note = noteStore.items.find((x) => x.id === sp.noteId);
      if (!note) return false;
      const folders = noteStore.folders;
      if (!Array.isArray(sp.tags)) sp.tags = getNoteTags(note);
      const allNoteTagNames = getAllNoteTagsSummary(noteStore.items).map((x) => x.tag);
      selectLayerEl.innerHTML = `
        <div class='td-modal td-modal-sm'>
          <div class='td-modal-head'>
            <div class='td-modal-title'>${ICONS.sliders} 编辑笔记信息</div>
            <button type='button' class='td-icon-btn' data-action='close-select-popup'>${ICONS.close}</button>
          </div>
          <div class='td-modal-body' style='gap:8px;'>
            <div class='td-field'>
              <label class='td-label'>标题（可选）</label>
              <input class='td-input' id='td-note-qe-title' type='text' value='${escapeHtml(note.title || '')}' placeholder='输入笔记标题...' />
            </div>
            <div class='td-field'>
              <label class='td-label'>所属文件夹</label>
              <select class='td-select' id='td-note-qe-folder' style='flex:none;width:100%;height:36px;'>
                <option value='' ${!note.folderId ? 'selected' : ''}>未归类</option>
                ${folders.map((f) => `<option value='${escapeHtml(f.id)}' ${note.folderId === f.id ? 'selected' : ''}>${escapeHtml(f.name)}</option>`).join('')}
              </select>
            </div>
            <div class='td-field'>
              <label class='td-label'>标签（可多选）</label>
              ${renderTagCheckboxesHtml({
                allTags: allNoteTagNames,
                selectedTags: sp.tags,
                action: 'note-qe-toggle-tag',
                addInputId: 'td-note-qe-tag-add',
                addAction: 'note-qe-add-tag',
              })}
            </div>
            <div class='td-field'>
              <label class='td-label'>备注 / 批注</label>
              <textarea class='td-textarea td-scroll' id='td-note-qe-note' style='min-height:66px;height:78px;font-family:inherit;font-size:13px;'>${escapeHtml(note.note || '')}</textarea>
            </div>
          </div>
          <div class='td-modal-foot'>
            <button type='button' class='td-btn' data-action='close-select-popup'>取消</button>
            <button type='button' class='td-btn primary' data-action='note-qe-save'>${ICONS.save} 保存信息</button>
          </div>
        </div>`;
      uiCtx.syncOverlayBounds();
      return true;
    }

    if (sp.type !== 'noteMoveFolder') return false;
    const note = noteStore.items.find((x) => x.id === sp.noteId);
    if (!note) return false;
    const folders = noteStore.folders;
    const curFolderId = note.folderId || '';

    const optsHtml = [
      `<button type='button' class='td-select-option ${!curFolderId ? 'active' : ''}' data-action='note-move-pick' data-folder-id=''><span class='td-select-option-left'><span class='td-select-option-name'>未归类</span></span>${!curFolderId ? "<span class='td-mode-tag multi'>当前</span>" : ''}</button>`,
      ...folders.map((f) => `<button type='button' class='td-select-option ${curFolderId === f.id ? 'active' : ''}' data-action='note-move-pick' data-folder-id='${escapeHtml(f.id)}'><span class='td-select-option-left'><span class='td-select-option-name'>📁 ${escapeHtml(f.name)}</span></span>${curFolderId === f.id ? "<span class='td-mode-tag multi'>当前</span>" : ''}</button>`),
    ].join('');

    selectLayerEl.innerHTML = `
      <div class='td-modal td-modal-sm'>
        <div class='td-modal-head'><div class='td-modal-title'>移动笔记到文件夹</div><button type='button' class='td-icon-btn' data-action='close-select-popup'>${ICONS.close}</button></div>
        <div class='td-modal-body'><div class='td-select-list td-scroll' style='max-height:340px;overflow-y:auto;'>${optsHtml}</div></div>
      </div>`;
    uiCtx.syncOverlayBounds();
    return true;
  },

  renderModal(m, modalLayerEl) {
    if (m.type === 'notes') { renderNotesModal(m, modalLayerEl); return true; }
    return false;
  },

  renderPreview(previewLayerEl) {
    const pc = state.previewCtx;
    if (!pc || pc.type !== 'noteDetail') return false;
    const note = noteStore.items.find((x) => x.id === pc.noteId);
    if (!note) { state.previewCtx = null; return false; }
    const fName = note.folderId ? (noteStore.folders.find((f) => f.id === note.folderId)?.name || '') : '';
    if (pc._draftNoteId !== note.id) {
      pc._draftNoteId = note.id;
      pc.draftTags = getNoteTags(note);
    }
    const allNoteTagNames = getAllNoteTagsSummary(noteStore.items).map((x) => x.tag);
    const noteTags = getNoteTags(note);
    const navIds = Array.isArray(pc.navIds) ? pc.navIds : [note.id];
    const navIdx = navIds.indexOf(note.id);
    const hasPrev = navIdx > 0;
    const hasNext = navIdx >= 0 && navIdx < navIds.length - 1;
    const isFs = !!pc.isFullscreen;
    const fontSize = getPreviewFontSize();

    previewLayerEl.classList.add('is-open');
    previewLayerEl.innerHTML = isFs
      ? `
        <div class='td-modal td-modal-tall td-preview-fullscreen'>
          <div class='td-modal-body'>
            <div class='td-jrn-note-detail-box td-scroll' style='font-size:${fontSize}px;'>${escapeHtml(note.content)}</div>
          </div>
          <div class='td-fs-float-bar'>
            <button type='button' class='td-btn xs' data-action='note-detail-step' data-dir='-1' ${hasPrev ? '' : 'disabled'} title='上一条'>‹</button>
            <span class='td-src-badge'>${navIdx >= 0 ? `${navIdx + 1}/${navIds.length}` : '1/1'}</span>
            <button type='button' class='td-btn xs' data-action='note-detail-step' data-dir='1' ${hasNext ? '' : 'disabled'} title='下一条'>›</button>
            <button type='button' class='td-btn xs' data-action='note-font-step' data-step='-1' title='减小字号'>A-</button>
            <button type='button' class='td-btn xs' data-action='note-font-step' data-step='1' title='增大字号'>A+</button>
            <button type='button' class='td-btn xs primary' data-action='note-detail-fullscreen'>${ICONS.minimize} 退出</button>
          </div>
        </div>`
      : `
        <div class='td-modal td-modal-tall'>
          <div class='td-modal-head'>
            <div class='td-modal-title'>${ICONS.note} ${escapeHtml(note.title || (fName ? `笔记预览 · ${fName}` : '笔记预览'))}</div>
            <div class='td-modal-head-actions'>
              <button type='button' class='td-icon-btn' data-action='note-detail-copy' title='复制笔记'>${ICONS.copy}</button>
              <button type='button' class='td-icon-btn' data-action='note-detail-fullscreen' title='内容全屏'>${ICONS.maximize}</button>
              <button type='button' class='td-icon-btn' data-action='close-preview'>${ICONS.close}</button>
            </div>
          </div>
          <div class='td-modal-body' style='gap:8px;'>
            <div style='display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;flex-shrink:0;'>
              <div class='td-preview-meta'>
                ${note.pinned ? "<span class='td-meta-tag'>置顶</span>" : ''}
                ${fName ? `<span class='td-meta-tag'>📁 ${escapeHtml(fName)}</span>` : "<span class='td-meta-tag'>未归类</span>"}
                ${noteTags.map((t) => `<span class='td-meta-tag'>${escapeHtml(t)}</span>`).join('')}
                ${note.charName ? `<span class='td-meta-tag'>${escapeHtml(note.charName)}</span>` : ''}
                <span class='td-meta-tag'>${escapeHtml(formatTime(note.updatedAt || note.createdAt))}</span>
              </div>
              <div class='td-font-ctl'>
                <button type='button' class='td-btn xs' data-action='note-font-step' data-step='-1' title='减小字号'>A-</button>
                <span class='td-font-val' data-role='note-font-val'>${fontSize}px</span>
                <button type='button' class='td-btn xs' data-action='note-font-step' data-step='1' title='增大字号'>A+</button>
              </div>
            </div>
            <div class='td-jrn-note-detail-box td-scroll' style='font-size:${fontSize}px;'>${escapeHtml(note.content)}</div>
            <details class='td-attr-diff-box' ${pc.editMetaOpen ? 'open' : ''}>
              <summary class='td-attr-diff-head' data-action='note-detail-toggle-meta'><span>编辑标题、文件夹、标签与备注</span></summary>
              <div style='padding:8px 10px;display:flex;flex-direction:column;gap:7px;border-top:1px solid var(--td-border);'>
                <div class='td-form-grid'>
                  <div class='td-field'><label class='td-label'>标题（可选）</label><input class='td-input' id='td-note-det-title' type='text' value='${escapeHtml(note.title || '')}' style='height:32px;font-size:12.5px;' /></div>
                  <div class='td-field'><label class='td-label'>所属文件夹</label><select class='td-select' id='td-note-det-folder' style='flex:none;width:100%;height:32px;font-size:12.5px;'><option value='' ${!note.folderId ? 'selected' : ''}>未归类</option>${noteStore.folders.map((f) => `<option value='${escapeHtml(f.id)}' ${note.folderId === f.id ? 'selected' : ''}>${escapeHtml(f.name)}</option>`).join('')}</select></div>
                </div>
                <div class='td-field'><label class='td-label'>标签（可多选）</label>${renderTagCheckboxesHtml({
                  allTags: allNoteTagNames,
                  selectedTags: pc.draftTags || [],
                  action: 'note-det-toggle-tag',
                  addInputId: 'td-note-det-tag-add',
                  addAction: 'note-det-add-tag',
                })}</div>
                <div class='td-field'><label class='td-label'>笔记备注 / 批注</label><textarea class='td-textarea td-scroll' id='td-note-det-note' style='min-height:54px;height:62px;font-size:12.5px;font-family:inherit;'>${escapeHtml(note.note || '')}</textarea></div>
                <div style='display:flex;justify-content:flex-end;'><button type='button' class='td-btn sm primary' data-action='note-detail-save-meta'>${ICONS.save} 保存信息</button></div>
              </div>
            </details>
          </div>
          <div class='td-modal-foot' style='justify-content:space-between;'>
            <div class='td-jrn-nav-bar'>
              <button type='button' class='td-btn sm' data-action='note-detail-step' data-dir='-1' ${hasPrev ? '' : 'disabled'}>‹ 上一条</button>
              <span class='td-src-badge'>${navIdx >= 0 ? `${navIdx + 1}/${navIds.length}` : '1/1'}</span>
              <button type='button' class='td-btn sm' data-action='note-detail-step' data-dir='1' ${hasNext ? '' : 'disabled'}>下一条 ›</button>
            </div>
            <button type='button' class='td-btn primary' data-action='close-preview'>关闭</button>
          </div>
        </div>`;
    uiCtx.syncOverlayBounds();
    return true;
  },

  handleClick(e, actionEl, action) {
    const modalLayerEl = uiCtx.getModalLayer();

    if (action === 'open-notes') {
      const meta = getCurrentChatMeta();
      state.modal = { type: 'notes', scope: meta.chatId ? 'chat' : 'all', folderFilter: 'all', tagFilter: 'all', draftTags: [], draftContent: '', query: '', editingId: null, folderMgrOpen: false };
      uiCtx.renderModal();
      ensureNotesLoaded().then(() => { if (state.modal?.type === 'notes') uiCtx.renderModal(); });
      return true;
    }

    if (state.selectPopup?.type === 'noteExport') {
      if (action === 'note-exp-scope') { state.selectPopup.scope = actionEl.getAttribute('data-scope') === 'all' ? 'all' : 'visible'; uiCtx.renderSelectPopup(); return true; }
      if (action === 'note-exp-do') {
        const fmt = actionEl.getAttribute('data-fmt') || 'md';
        const scope = state.selectPopup.scope || 'visible';
        const m = state.modal?.type === 'notes' ? state.modal : null;
        const meta = getCurrentChatMeta();
        const items = scope === 'all'
          ? noteStore.items.slice().sort((a, b) => (!!b.pinned - !!a.pinned) || ((b.updatedAt || b.createdAt || 0) - (a.updatedAt || a.createdAt || 0)))
          : (m ? getFilteredNotes(m, meta) : noteStore.items);
        const fName = m && m.folderFilter && m.folderFilter !== 'all' && m.folderFilter !== 'unfiled' ? (noteStore.folders.find((f) => f.id === m.folderFilter)?.name || '') : '';
        const titleLabel = scope === 'all' ? 'TavernDeck-笔记本' : (fName ? `笔记本-${fName}` : (meta.charName ? `笔记本-${meta.charName}` : '笔记本'));
        exportNotesNotebook(items, fmt, titleLabel);
        state.selectPopup = null;
        uiCtx.renderSelectPopup();
        return true;
      }
    }

    if (state.selectPopup?.type === 'noteTagManager') {
      const selectLayerEl = uiCtx.getSelectLayer();
      if (action === 'note-tm-add') {
        const inp = selectLayerEl?.querySelector('#td-note-tag-new-input');
        const names = parseNoteTagsInput(inp?.value || '');
        if (names.length === 0) { notify('warning', '请输入标签名称'); inp?.focus(); return true; }
        const added = names.filter((n) => !noteStore.categories.includes(n));
        if (added.length === 0) { notify('info', '标签已存在'); return true; }
        saveNoteCategories([...noteStore.categories, ...added]);
        uiCtx.renderSelectPopup();
        uiCtx.renderModal();
        selectLayerEl?.querySelector('#td-note-tag-new-input')?.focus();
        notify('success', `已新增标签「${added.join('、')}」`);
        return true;
      }
      if (action === 'note-tm-filter') {
        if (state.modal?.type === 'notes') {
          state.modal.tagFilter = actionEl.getAttribute('data-tag') || 'all';
        }
        state.selectPopup = null;
        uiCtx.renderSelectPopup();
        uiCtx.renderModal();
        return true;
      }
      if (action === 'note-tm-rename') {
        const oldTag = actionEl.getAttribute('data-tag') || '';
        openPrompt({
          title: `重命名标签 · ${oldTag}`, placeholder: '请输入新标签名称', defaultValue: oldTag, confirmText: '应用',
          onConfirm: (rawName) => {
            const newTag = String(rawName || '').trim();
            if (!newTag || newTag === oldTag) return;
            noteStore.items.forEach((n) => {
              const t = getNoteTags(n);
              if (t.includes(oldTag)) setNoteTags(n, t.map((x) => (x === oldTag ? newTag : x)));
            });
            saveNoteCategories(noteStore.categories.map((c) => (c === oldTag ? newTag : c)));
            if (state.modal?.type === 'notes') {
              if (Array.isArray(state.modal.draftTags)) state.modal.draftTags = Array.from(new Set(state.modal.draftTags.map((x) => (x === oldTag ? newTag : x))));
              if (state.modal.tagFilter === oldTag) state.modal.tagFilter = newTag;
              if (Array.isArray(state.modal.editTags)) state.modal.editTags = Array.from(new Set(state.modal.editTags.map((x) => (x === oldTag ? newTag : x))));
            }
            uiCtx.renderSelectPopup();
            uiCtx.renderModal();
            notify('success', `已将标签「${oldTag}」重命名为「${newTag}」`);
          },
        });
        return true;
      }
      if (action === 'note-tm-del') {
        const tag = actionEl.getAttribute('data-tag') || '';
        openConfirm({
          title: `删除标签 · ${tag}`,
          message: `确定要删除标签「${tag}」并从所有笔记中移除吗？`,
          confirmText: '确认删除',
          confirmClass: 'danger',
          onConfirm: () => {
            noteStore.items.forEach((n) => {
              const t = getNoteTags(n);
              if (t.includes(tag)) setNoteTags(n, t.filter((x) => x !== tag));
            });
            saveNoteCategories(noteStore.categories.filter((c) => c !== tag));
            if (state.modal?.type === 'notes') {
              if (Array.isArray(state.modal.draftTags)) state.modal.draftTags = state.modal.draftTags.filter((x) => x !== tag);
              if (state.modal.tagFilter === tag) state.modal.tagFilter = 'all';
              if (Array.isArray(state.modal.editTags)) state.modal.editTags = state.modal.editTags.filter((x) => x !== tag);
            }
            uiCtx.renderSelectPopup();
            uiCtx.renderModal();
            notify('info', `已删除标签「${tag}」`);
          },
        });
        return true;
      }
      if (action === 'note-tm-toggle-batch') {
        const sp = state.selectPopup;
        sp.batchMode = !sp.batchMode;
        if (!sp.batchMode) sp.selected = new Set();
        uiCtx.renderSelectPopup();
        return true;
      }
      if (action === 'note-tm-batch-check') {
        const sp = state.selectPopup;
        const t = actionEl.getAttribute('data-tag') || '';
        if (!(sp.selected instanceof Set)) sp.selected = new Set();
        if (sp.selected.has(t)) sp.selected.delete(t);
        else sp.selected.add(t);
        uiCtx.renderSelectPopup();
        return true;
      }
      if (action === 'note-tm-batch-all') {
        state.selectPopup.selected = new Set(getAllNoteTagsSummary(noteStore.items).map((x) => x.tag));
        uiCtx.renderSelectPopup();
        return true;
      }
      if (action === 'note-tm-batch-none') {
        state.selectPopup.selected = new Set();
        uiCtx.renderSelectPopup();
        return true;
      }
      if (action === 'note-tm-batch-del') {
        const sp = state.selectPopup;
        const arr = Array.from(sp.selected instanceof Set ? sp.selected : []);
        if (arr.length === 0) return true;
        openConfirm({
          title: `批量删除标签 (${arr.length} 个)`,
          message: `确定要删除选中的 ${arr.length} 个标签并从所有笔记中移除吗？`,
          confirmText: '确认删除',
          confirmClass: 'danger',
          onConfirm: () => {
            const delSet = new Set(arr);
            noteStore.items.forEach((n) => {
              const t = getNoteTags(n);
              if (t.some((x) => delSet.has(x))) setNoteTags(n, t.filter((x) => !delSet.has(x)));
            });
            saveNoteCategories(noteStore.categories.filter((c) => !delSet.has(c)));
            if (state.modal?.type === 'notes') {
              if (Array.isArray(state.modal.draftTags)) state.modal.draftTags = state.modal.draftTags.filter((x) => !delSet.has(x));
              if (delSet.has(state.modal.tagFilter)) state.modal.tagFilter = 'all';
              if (Array.isArray(state.modal.editTags)) state.modal.editTags = state.modal.editTags.filter((x) => !delSet.has(x));
            }
            sp.selected = new Set();
            sp.batchMode = false;
            uiCtx.renderSelectPopup();
            uiCtx.renderModal();
            notify('info', `已批量删除 ${arr.length} 个标签`);
          },
        });
        return true;
      }
      if (action === 'note-tm-reset') {
        saveNoteCategories(DEFAULT_NOTE_TAGS.slice());
        uiCtx.renderSelectPopup();
        uiCtx.renderModal();
        notify('success', '已恢复默认笔记标签');
        return true;
      }
    }

    if (state.selectPopup?.type === 'noteFolderManager') {
      const sp = state.selectPopup;
      const selectLayerEl = uiCtx.getSelectLayer();
      if (action === 'note-fm-add') {
        const inp = selectLayerEl?.querySelector('#td-note-folder-new-input');
        const name = (inp?.value || '').trim();
        if (!name) { notify('warning', '请输入文件夹名称'); inp?.focus(); return true; }
        if (noteStore.folders.some((f) => f.name === name)) { notify('info', `文件夹「${name}」已存在`); return true; }
        noteStore.folders.push({ id: genId(), name, createdAt: Date.now() });
        persistNotesToBackend();
        uiCtx.renderSelectPopup();
        uiCtx.renderModal();
        selectLayerEl?.querySelector('#td-note-folder-new-input')?.focus();
        notify('success', `已创建文件夹「${name}」`);
        return true;
      }
      if (action === 'note-fm-filter') {
        if (state.modal?.type === 'notes') state.modal.folderFilter = actionEl.getAttribute('data-id') || 'all';
        state.selectPopup = null;
        uiCtx.renderSelectPopup();
        uiCtx.renderModal();
        return true;
      }
      if (action === 'note-fm-rename') {
        const fid = actionEl.getAttribute('data-id') || '';
        const folder = noteStore.folders.find((f) => f.id === fid);
        if (!folder) return true;
        openPrompt({
          title: `重命名文件夹 · ${folder.name}`, placeholder: '请输入新文件夹名称', defaultValue: folder.name, confirmText: '保存',
          onConfirm: (rawName) => {
            const nextName = String(rawName || '').trim();
            if (!nextName || nextName === folder.name) return;
            folder.name = nextName;
            persistNotesToBackend();
            uiCtx.renderSelectPopup();
            uiCtx.renderModal();
            notify('success', `已重命名为「${nextName}」`);
          },
        });
        return true;
      }
      if (action === 'note-fm-del') {
        const fid = actionEl.getAttribute('data-id') || '';
        const folder = noteStore.folders.find((f) => f.id === fid);
        if (!folder) return true;
        const usedCnt = noteStore.items.filter((n) => n && n.folderId === fid).length;
        openConfirm({
          title: '删除文件夹确认',
          message: usedCnt > 0 ? `确定要删除文件夹「${folder.name}」吗？其中的 ${usedCnt} 条笔记将移回「未归类」，内容不会丢失。` : `确定要删除文件夹「${folder.name}」吗？`,
          confirmText: '确认删除',
          confirmClass: 'danger',
          onConfirm: () => {
            noteStore.folders = noteStore.folders.filter((f) => f.id !== fid);
            if (usedCnt > 0) noteStore.items.forEach((n) => { if (n && n.folderId === fid) n.folderId = ''; });
            if (state.modal?.type === 'notes' && state.modal.folderFilter === fid) state.modal.folderFilter = 'all';
            persistNotesToBackend();
            uiCtx.renderSelectPopup();
            uiCtx.renderModal();
            notify('info', `已删除文件夹「${folder.name}」`);
          },
        });
        return true;
      }
      if (action === 'note-fm-toggle-batch') {
        sp.batchMode = !sp.batchMode;
        if (!sp.batchMode) sp.selected = new Set();
        uiCtx.renderSelectPopup();
        return true;
      }
      if (action === 'note-fm-batch-check') {
        const fid = actionEl.getAttribute('data-id') || '';
        if (!(sp.selected instanceof Set)) sp.selected = new Set();
        if (sp.selected.has(fid)) sp.selected.delete(fid);
        else sp.selected.add(fid);
        uiCtx.renderSelectPopup();
        return true;
      }
      if (action === 'note-fm-batch-all') {
        sp.selected = new Set(noteStore.folders.map((f) => f.id));
        uiCtx.renderSelectPopup();
        return true;
      }
      if (action === 'note-fm-batch-none') {
        sp.selected = new Set();
        uiCtx.renderSelectPopup();
        return true;
      }
      if (action === 'note-fm-batch-del') {
        const ids = Array.from(sp.selected instanceof Set ? sp.selected : []);
        if (ids.length === 0) return true;
        openConfirm({
          title: `批量删除文件夹 (${ids.length} 个)`,
          message: `确定要删除选中的 ${ids.length} 个文件夹吗？其中的笔记将移回「未归类」，内容不会丢失。`,
          confirmText: '确认删除',
          confirmClass: 'danger',
          onConfirm: () => {
            const delSet = new Set(ids);
            noteStore.folders = noteStore.folders.filter((f) => !delSet.has(f.id));
            noteStore.items.forEach((n) => { if (n && delSet.has(n.folderId)) n.folderId = ''; });
            if (state.modal?.type === 'notes' && delSet.has(state.modal.folderFilter)) state.modal.folderFilter = 'all';
            sp.selected = new Set();
            sp.batchMode = false;
            persistNotesToBackend();
            uiCtx.renderSelectPopup();
            uiCtx.renderModal();
            notify('info', `已批量删除 ${ids.length} 个文件夹`);
          },
        });
        return true;
      }
    }

    if (state.selectPopup?.type === 'noteQuickEdit') {
      const sp = state.selectPopup;
      const selectLayerEl = uiCtx.getSelectLayer();
      if (action === 'note-qe-toggle-tag') {
        const tag = actionEl.getAttribute('data-tag') || '';
        if (!tag) return true;
        sp.tags = Array.isArray(sp.tags) ? sp.tags : [];
        const idx = sp.tags.indexOf(tag);
        if (idx >= 0) sp.tags.splice(idx, 1);
        else sp.tags.push(tag);
        actionEl.closest('.td-tag-check-item')?.classList.toggle('checked', idx < 0);
        return true;
      }
      if (action === 'note-qe-add-tag') {
        const inp = selectLayerEl?.querySelector('#td-note-qe-tag-add');
        const names = parseNoteTagsInput(inp?.value || '');
        if (names.length === 0) return true;
        saveNoteCategories([...noteStore.categories, ...names]);
        sp.tags = Array.from(new Set([...(sp.tags || []), ...names]));
        uiCtx.renderSelectPopup();
        return true;
      }
      if (action === 'note-qe-save') {
        const note = noteStore.items.find((x) => x.id === sp.noteId);
        if (note && selectLayerEl) {
          const pending = parseNoteTagsInput(selectLayerEl.querySelector('#td-note-qe-tag-add')?.value || '');
          const finalTags = Array.from(new Set([...(sp.tags || []), ...pending]));
          if (pending.length > 0) saveNoteCategories([...noteStore.categories, ...pending]);
          note.title = (selectLayerEl.querySelector('#td-note-qe-title')?.value || '').trim();
          note.folderId = selectLayerEl.querySelector('#td-note-qe-folder')?.value || '';
          setNoteTags(note, finalTags);
          note.note = (selectLayerEl.querySelector('#td-note-qe-note')?.value || '').trim();
          note.updatedAt = Date.now();
          persistNotesToBackend();
          notify('success', '已保存笔记信息');
        }
        state.selectPopup = null;
        uiCtx.renderSelectPopup();
        if (state.modal?.type === 'notes') uiCtx.renderModal();
        return true;
      }
    }

    if (state.selectPopup?.type === 'noteSnapshots') {
      const selectLayerEl = uiCtx.getSelectLayer();
      if (action === 'note-snap-create') {
        const rawName = String(selectLayerEl?.querySelector('#td-note-snap-name')?.value || '').trim();
        const snapId = genId();
        const payload = {
          notesData: {
            folders: JSON.parse(JSON.stringify(noteStore.folders)),
            categories: noteStore.categories.slice(),
            items: JSON.parse(JSON.stringify(noteStore.items)),
          },
        };
        withBtnLoading(actionEl, async () => {
          const saved = await setSnapshotPayload(snapId, payload);
          const snap = {
            id: snapId,
            kind: 'notes',
            name: rawName || `聊天笔记 · ${formatTime(Date.now())}`,
            note: '',
            pinned: false,
            auto: false,
            targetName: '聊天笔记',
            presetName: '聊天笔记',
            mode: 'full',
            createdAt: Date.now(),
            updatedAt: Date.now(),
            payloadBytes: saved.bytes,
            ...(saved.fileName ? { payloadFile: saved.fileName } : {}),
            stats: {
              enabledCount: noteStore.items.length,
              totalCount: noteStore.items.length,
              folderCount: noteStore.folders.length,
            },
          };
          state.store.snapshots = state.store.snapshots || [];
          state.store.snapshots.unshift(snap);
          saveStore(state.store);
          uiCtx.renderSelectPopup();
          uiCtx.renderMain();
          notify('success', `已创建笔记快照「${snap.name}」`);
        }, '保存中...');
        return true;
      }
      if (action === 'note-snap-restore') {
        const sid = actionEl.getAttribute('data-snap-id');
        const snap = (state.store?.snapshots || []).find((s) => s.id === sid && s.kind === 'notes');
        if (!snap) return true;
        openConfirm({
          title: '恢复笔记快照确认',
          message: `确定要将聊天笔记恢复为快照「${snap.name}」（共 ${snap.stats?.totalCount ?? 0} 条）吗？恢复前会自动创建一份当前状态的备份。`,
          confirmText: '确认恢复',
          confirmClass: 'danger',
          onConfirm: () => {
            withBtnLoading(actionEl, async () => {
              const payload = await getSnapshotPayload(snap);
              const nd = payload?.notesData;
              if (!nd || !Array.isArray(nd.items)) throw new Error('快照载荷缺失或已损坏');
              const backupId = genId();
              const backupSaved = await setSnapshotPayload(backupId, {
                notesData: {
                  folders: JSON.parse(JSON.stringify(noteStore.folders)),
                  categories: noteStore.categories.slice(),
                  items: JSON.parse(JSON.stringify(noteStore.items)),
                },
              });
              state.store.snapshots.unshift({
                id: backupId,
                kind: 'notes',
                name: `[自动·恢复前] 聊天笔记 · ${formatTime(Date.now())}`,
                note: '',
                pinned: false,
                auto: true,
                targetName: '聊天笔记',
                presetName: '聊天笔记',
                mode: 'full',
                createdAt: Date.now(),
                updatedAt: Date.now(),
                payloadBytes: backupSaved.bytes,
                ...(backupSaved.fileName ? { payloadFile: backupSaved.fileName } : {}),
                stats: { enabledCount: noteStore.items.length, totalCount: noteStore.items.length, folderCount: noteStore.folders.length },
              });
              noteStore.items = JSON.parse(JSON.stringify(nd.items));
              noteStore.folders = Array.isArray(nd.folders) ? JSON.parse(JSON.stringify(nd.folders)) : [];
              noteStore.categories = Array.isArray(nd.categories) ? nd.categories.slice() : DEFAULT_NOTE_TAGS.slice();
              await persistNotesToBackend();
              saveStore(state.store);
              uiCtx.renderSelectPopup();
              if (state.modal?.type === 'notes') uiCtx.renderModal();
              uiCtx.renderMain();
              notify('success', `已恢复笔记快照「${snap.name}」`);
            }, '恢复中...').catch((err) => notify('error', err.message || String(err)));
          },
        });
        return true;
      }
      if (action === 'note-snap-del') {
        const sid = actionEl.getAttribute('data-snap-id');
        const snap = (state.store?.snapshots || []).find((s) => s.id === sid && s.kind === 'notes');
        if (!snap) return true;
        openConfirm({
          title: '删除快照确认',
          message: `确定要删除笔记快照「${snap.name}」吗？`,
          confirmText: '确认删除',
          onConfirm: () => {
            deleteSnapshotPayload(snap).then(() => {
              state.store.snapshots = (state.store.snapshots || []).filter((s) => s.id !== sid);
              saveStore(state.store);
              uiCtx.renderSelectPopup();
              uiCtx.renderMain();
              notify('info', '已删除笔记快照');
            });
          },
        });
        return true;
      }
    }

    if (state.selectPopup?.type === 'noteBatchTags' && state.modal?.type === 'notes') {
      const sp = state.selectPopup;
      const selectLayerEl = uiCtx.getSelectLayer();
      if (action === 'note-bt-toggle-add' || action === 'note-bt-toggle-rem') {
        const tag = actionEl.getAttribute('data-tag') || '';
        const key = action === 'note-bt-toggle-add' ? 'addTags' : 'remTags';
        const list = Array.isArray(sp[key]) ? sp[key] : (sp[key] = []);
        const idx = list.indexOf(tag);
        if (idx >= 0) list.splice(idx, 1); else list.push(tag);
        actionEl.closest('.td-tag-check-item')?.classList.toggle('checked', idx < 0);
        return true;
      }
      if (action === 'note-bt-add-new') {
        const inp = selectLayerEl?.querySelector('#td-note-bt-add-input');
        const names = parseNoteTagsInput(inp?.value || '');
        if (names.length === 0) return true;
        saveNoteCategories([...noteStore.categories, ...names]);
        sp.addTags = Array.from(new Set([...(sp.addTags || []), ...names]));
        uiCtx.renderSelectPopup();
        return true;
      }
      if (action === 'note-batch-tags-confirm') {
        const pending = parseNoteTagsInput(selectLayerEl?.querySelector('#td-note-bt-add-input')?.value || '');
        const addTags = Array.from(new Set([...(sp.addTags || []), ...pending]));
        const remSet = new Set(Array.isArray(sp.remTags) ? sp.remTags : []);
        if (addTags.length > 0) saveNoteCategories([...noteStore.categories, ...addTags]);
        const selSet = state.modal.selectedIds instanceof Set ? state.modal.selectedIds : new Set();
        let cnt = 0;
        noteStore.items.forEach((it) => {
          if (!selSet.has(it.id)) return;
          const prev = getNoteTags(it);
          setNoteTags(it, [...prev.filter((t) => !remSet.has(t)), ...addTags]);
          it.updatedAt = Date.now();
          cnt++;
        });
        persistNotesToBackend();
        state.selectPopup = null;
        uiCtx.renderSelectPopup();
        uiCtx.renderModal();
        notify('success', `已批量更新 ${cnt} 条笔记的标签`);
        return true;
      }
    }

    if (state.selectPopup?.type === 'noteMoveFolder' && action === 'note-move-pick') {
      const note = noteStore.items.find((x) => x.id === state.selectPopup.noteId);
      const nextFid = actionEl.getAttribute('data-folder-id') || '';
      if (note) {
        note.folderId = nextFid;
        note.updatedAt = Date.now();
        persistNotesToBackend();
        const fName = nextFid ? (noteStore.folders.find((f) => f.id === nextFid)?.name || '') : '未归类';
        notify('success', `已移动到「${fName}」`);
      }
      state.selectPopup = null;
      uiCtx.renderSelectPopup();
      if (state.modal?.type === 'notes') uiCtx.renderModal();
      return true;
    }

    if (state.previewCtx?.type === 'noteDetail') {
      const pc = state.previewCtx;
      if (action === 'note-font-step') {
        const step = Number(actionEl.getAttribute('data-step')) || 0;
        const nextSz = Math.max(11, Math.min(24, getPreviewFontSize() + step));
        state.store.settings.previewFontSize = nextSz;
        saveStore(state.store);
        const pl = uiCtx.getPreviewLayer();
        const box = pl?.querySelector('.td-jrn-note-detail-box');
        if (box) box.style.fontSize = `${nextSz}px`;
        const valEl = pl?.querySelector("[data-role='note-font-val']");
        if (valEl) valEl.textContent = `${nextSz}px`;
        return true;
      }
      if (action === 'note-detail-fullscreen') { pc.isFullscreen = !pc.isFullscreen; uiCtx.renderPreviewModal(); return true; }
      if (action === 'note-detail-step') {
        const dir = Number(actionEl.getAttribute('data-dir')) || 0;
        const navIds = Array.isArray(pc.navIds) ? pc.navIds : [];
        const nextIdx = navIds.indexOf(pc.noteId) + dir;
        if (nextIdx >= 0 && nextIdx < navIds.length) { pc.noteId = navIds[nextIdx]; uiCtx.renderPreviewModal(); }
        return true;
      }
      if (action === 'note-detail-toggle-meta') {
        pc.editMetaOpen = !pc.editMetaOpen;
        return true;
      }
      if (action === 'note-det-toggle-tag') {
        const tag = actionEl.getAttribute('data-tag') || '';
        if (!tag) return true;
        pc.draftTags = Array.isArray(pc.draftTags) ? pc.draftTags : [];
        const idx = pc.draftTags.indexOf(tag);
        if (idx >= 0) pc.draftTags.splice(idx, 1);
        else pc.draftTags.push(tag);
        actionEl.closest('.td-tag-check-item')?.classList.toggle('checked', idx < 0);
        return true;
      }
      if (action === 'note-det-add-tag') {
        const pl = uiCtx.getPreviewLayer();
        const inp = pl?.querySelector('#td-note-det-tag-add');
        const names = parseNoteTagsInput(inp?.value || '');
        if (names.length === 0) return true;
        saveNoteCategories([...noteStore.categories, ...names]);
        pc.draftTags = Array.from(new Set([...(pc.draftTags || []), ...names]));
        uiCtx.renderPreviewModal();
        return true;
      }
      if (action === 'note-detail-save-meta') {
        const note = noteStore.items.find((x) => x.id === pc.noteId);
        const pl = uiCtx.getPreviewLayer();
        if (note && pl) {
          const pending = parseNoteTagsInput(pl.querySelector('#td-note-det-tag-add')?.value || '');
          const finalTags = Array.from(new Set([...(pc.draftTags || []), ...pending]));
          if (pending.length > 0) saveNoteCategories([...noteStore.categories, ...pending]);
          note.title = (pl.querySelector('#td-note-det-title')?.value || '').trim();
          note.folderId = pl.querySelector('#td-note-det-folder')?.value || '';
          setNoteTags(note, finalTags);
          note.note = (pl.querySelector('#td-note-det-note')?.value || '').trim();
          note.updatedAt = Date.now();
          pc.draftTags = finalTags.slice();
          persistNotesToBackend();
          uiCtx.renderPreviewModal();
          if (state.modal?.type === 'notes') uiCtx.renderModal();
          notify('success', '已保存笔记信息');
        }
        return true;
      }
      if (action === 'note-detail-copy') {
        const note = noteStore.items.find((x) => x.id === pc.noteId);
        if (note) copyToClipboard(note.content || '').then(() => notify('success', '笔记已复制')).catch(() => notify('error', '复制失败'));
        return true;
      }
    }

    if (state.modal?.type !== 'notes') return false;
    const m = state.modal;

    if (action === 'note-open-snapshots') { state.selectPopup = { type: 'noteSnapshots' }; uiCtx.renderSelectPopup(); return true; }
    if (action === 'note-batch-tags') {
      const selSize = m.selectedIds instanceof Set ? m.selectedIds.size : 0;
      if (selSize === 0) return true;
      state.selectPopup = { type: 'noteBatchTags', count: selSize, addTags: [], remTags: [] };
      uiCtx.renderSelectPopup();
      return true;
    }
    if (action === 'note-open-export') { state.selectPopup = { type: 'noteExport', scope: 'visible' }; uiCtx.renderSelectPopup(); return true; }
    if (action === 'note-set-folder') { m.folderFilter = actionEl.getAttribute('data-folder') || 'all'; uiCtx.renderModal(); return true; }
    if (action === 'note-open-folder-mgr') { state.selectPopup = { type: 'noteFolderManager', batchMode: false, selected: new Set() }; uiCtx.renderSelectPopup(); return true; }
    if (action === 'note-folder-add') {
      const inp = modalLayerEl?.querySelector('#td-note-folder-new-input');
      const name = (inp?.value || '').trim();
      if (!name) { notify('warning', '请输入文件夹名称'); inp?.focus(); return true; }
      if (noteStore.folders.some((f) => f.name === name)) { notify('info', `文件夹「${name}」已存在`); return true; }
      noteStore.folders.push({ id: genId(), name, createdAt: Date.now() });
      persistNotesToBackend();
      uiCtx.renderModal();
      modalLayerEl?.querySelector('#td-note-folder-new-input')?.focus();
      notify('success', `已创建文件夹「${name}」`);
      return true;
    }
    if (action === 'note-folder-rename') {
      const fid = actionEl.getAttribute('data-id') || '';
      const folder = noteStore.folders.find((f) => f.id === fid);
      if (!folder) return true;
      openPrompt({
        title: `重命名文件夹 · ${folder.name}`, placeholder: '请输入新文件夹名称', defaultValue: folder.name, confirmText: '保存',
        onConfirm: (rawName) => {
          const nextName = String(rawName || '').trim();
          if (!nextName || nextName === folder.name) return;
          folder.name = nextName;
          persistNotesToBackend();
          uiCtx.renderModal();
          notify('success', `已重命名为「${nextName}」`);
        },
      });
      return true;
    }
    if (action === 'note-folder-del') {
      const fid = actionEl.getAttribute('data-id') || '';
      const folder = noteStore.folders.find((f) => f.id === fid);
      if (!folder) return true;
      const usedCnt = noteStore.items.filter((n) => n && n.folderId === fid).length;
      openConfirm({
        title: '删除文件夹确认',
        message: usedCnt > 0 ? `确定要删除文件夹「${folder.name}」吗？其中的 ${usedCnt} 条笔记将移回「未归类」，内容不会丢失。` : `确定要删除文件夹「${folder.name}」吗？`,
        confirmText: '确认删除',
        onConfirm: () => {
          noteStore.folders = noteStore.folders.filter((f) => f.id !== fid);
          if (usedCnt > 0) noteStore.items.forEach((n) => { if (n && n.folderId === fid) n.folderId = ''; });
          if (m.folderFilter === fid) m.folderFilter = 'all';
          persistNotesToBackend();
          uiCtx.renderModal();
          notify('info', `已删除文件夹「${folder.name}」`);
        },
      });
      return true;
    }
    if (action === 'note-toggle-batch') {
      m.batchMode = !m.batchMode;
      if (!m.batchMode) m.selectedIds = new Set();
      uiCtx.renderModal();
      return true;
    }
    if (action === 'note-batch-check') {
      const id = actionEl.getAttribute('data-id') || '';
      if (!id) return true;
      if (!(m.selectedIds instanceof Set)) m.selectedIds = new Set();
      if (m.selectedIds.has(id)) m.selectedIds.delete(id);
      else m.selectedIds.add(id);
      uiCtx.renderModal();
      return true;
    }
    if (action === 'note-batch-all') {
      if (!(m.selectedIds instanceof Set)) m.selectedIds = new Set();
      (m._lastVisibleIds || []).forEach((id) => m.selectedIds.add(id));
      uiCtx.renderModal();
      return true;
    }
    if (action === 'note-batch-none') {
      m.selectedIds = new Set();
      uiCtx.renderModal();
      return true;
    }
    if (action === 'note-batch-del') {
      const ids = Array.from(m.selectedIds instanceof Set ? m.selectedIds : []);
      if (ids.length === 0) return true;
      openConfirm({
        title: `批量删除笔记 (${ids.length} 条)`,
        message: `确定要永久删除选中的 ${ids.length} 条笔记吗？此操作不可撤销。`,
        confirmText: '确认删除',
        confirmClass: 'danger',
        onConfirm: () => {
          const delSet = new Set(ids);
          noteStore.items = noteStore.items.filter((x) => !delSet.has(x.id));
          if (m.editingId && delSet.has(m.editingId)) m.editingId = null;
          m.selectedIds = new Set();
          m.batchMode = false;
          persistNotesToBackend();
          uiCtx.renderModal();
          notify('info', `已批量删除 ${ids.length} 条笔记`);
        },
      });
      return true;
    }
    if (action === 'note-quick-edit') {
      state.selectPopup = { type: 'noteQuickEdit', noteId: actionEl.getAttribute('data-id') || '' };
      uiCtx.renderSelectPopup();
      return true;
    }
    if (action === 'note-move-folder') { state.selectPopup = { type: 'noteMoveFolder', noteId: actionEl.getAttribute('data-id') || '' }; uiCtx.renderSelectPopup(); return true; }
    if (action === 'note-open-detail') {
      const id = actionEl.getAttribute('data-id') || '';
      const navIds = Array.isArray(m._lastVisibleIds) && m._lastVisibleIds.includes(id) ? m._lastVisibleIds.slice() : [id];
      state.previewKey = null; state.snapshotDetailId = null;
      state.previewCtx = { type: 'noteDetail', noteId: id, navIds, isFullscreen: false };
      uiCtx.renderPreviewModal();
      return true;
    }
    if (action === 'note-pick-draft-tag') {
      const t = actionEl.getAttribute('data-tag') || '';
      m.draftTags = Array.isArray(m.draftTags) ? m.draftTags : [];
      const idx = m.draftTags.indexOf(t);
      if (idx >= 0) m.draftTags.splice(idx, 1);
      else m.draftTags.push(t);
      actionEl.classList.toggle('active', idx < 0);
      return true;
    }
    if (action === 'note-quick-save') {
      const inp = modalLayerEl?.querySelector('#td-note-quick-input');
      const text = (inp ? inp.value : m.draftContent || '').trim();
      if (!text) { notify('warning', '请输入要记录的笔记内容'); inp?.focus(); return true; }
      const targetFolderId = (m.folderFilter && m.folderFilter !== 'all' && m.folderFilter !== 'unfiled') ? m.folderFilter : '';
      addNoteItem({ content: text, tags: Array.isArray(m.draftTags) ? m.draftTags : [], folderId: targetFolderId });
      m.draftContent = '';
      uiCtx.renderModal();
      modalLayerEl?.querySelector('#td-note-quick-input')?.focus();
      notify('success', '已记录笔记');
      return true;
    }
    if (action === 'note-set-scope') { m.scope = actionEl.getAttribute('data-scope') || 'all'; uiCtx.renderModal(); return true; }
    if (action === 'note-set-tag-filter') { m.tagFilter = actionEl.getAttribute('data-tag') || 'all'; uiCtx.renderModal(); return true; }
    if (action === 'note-open-tag-mgr') { state.selectPopup = { type: 'noteTagManager', batchMode: false, selected: new Set() }; uiCtx.renderSelectPopup(); return true; }
    if (action === 'note-clear-search') { m.query = ''; uiCtx.renderModal(); return true; }
    if (action === 'note-start-edit') {
      const note = noteStore.items.find((x) => x.id === actionEl.getAttribute('data-id'));
      if (note) { m.editingId = note.id; m.editContent = note.content; m.editTags = getNoteTags(note); uiCtx.renderModal(); modalLayerEl?.querySelector('#td-note-edit-text')?.focus(); }
      return true;
    }
    if (action === 'note-edit-toggle-tag') {
      const t = actionEl.getAttribute('data-tag') || '';
      if (!t) return true;
      m.editTags = Array.isArray(m.editTags) ? m.editTags : [];
      const idx = m.editTags.indexOf(t);
      if (idx >= 0) m.editTags.splice(idx, 1);
      else m.editTags.push(t);
      actionEl.closest('.td-tag-check-item')?.classList.toggle('checked', idx < 0);
      return true;
    }
    if (action === 'note-cancel-edit') { m.editingId = null; m.editTags = null; uiCtx.renderModal(); return true; }
    if (action === 'note-save-edit') {
      const note = noteStore.items.find((x) => x.id === actionEl.getAttribute('data-id'));
      const text = (modalLayerEl?.querySelector('#td-note-edit-text')?.value ?? m.editContent ?? '').trim();
      if (!text) { notify('warning', '笔记内容不能为空'); return true; }
      if (note) { note.content = text; setNoteTags(note, Array.isArray(m.editTags) ? m.editTags : []); note.updatedAt = Date.now(); persistNotesToBackend(); }
      m.editingId = null; m.editTags = null; uiCtx.renderModal(); notify('success', '笔记已更新');
      return true;
    }
    if (action === 'note-pin') {
      const note = noteStore.items.find((x) => x.id === actionEl.getAttribute('data-id'));
      if (note) { note.pinned = !note.pinned; persistNotesToBackend(); uiCtx.renderModal(); }
      return true;
    }
    if (action === 'note-copy') {
      const note = noteStore.items.find((x) => x.id === actionEl.getAttribute('data-id'));
      if (note) copyToClipboard(note.content || '').then(() => notify('success', '笔记已复制')).catch(() => notify('error', '复制失败'));
      return true;
    }
    if (action === 'note-del') {
      const id = actionEl.getAttribute('data-id');
      openConfirm({
        title: '删除笔记确认', message: '确定要删除这条笔记吗？', confirmText: '确认删除',
        onConfirm: () => { noteStore.items = noteStore.items.filter((x) => x.id !== id); if (m.editingId === id) m.editingId = null; persistNotesToBackend(); uiCtx.renderModal(); notify('info', '笔记已删除'); },
      });
      return true;
    }

    return false;
  },

  handleInput(e) {
    const target = e.target;
    if (!target || state.modal?.type !== 'notes') return false;
    const id = target.id || '';
    if (id === 'td-note-search') { state.modal.query = target.value; scheduleNotesRender(); return true; }
    if (id === 'td-note-quick-input') { state.modal.draftContent = target.value; return true; }
    if (id === 'td-note-edit-text') { state.modal.editContent = target.value; return true; }
    return false;
  },

  handleChange() {
    return false;
  },
};
