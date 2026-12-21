import {
  escapeHtml, formatTime, genId, getST, hasTH, callTH,
  notify, copyToClipboard, downloadTextFile, logWarn,
} from './utils.js';
import {
  state, saveStore, readBackendJsonFile, writeBackendJsonFile,
} from './store.js';
import { isInActiveChat } from './worldbook-manager.js';
import { ICONS, uiCtx, openConfirm, openPrompt } from './ui-common.js';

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
    String(raw || '').split(/[\n,，、\s]+/).map((s) => s.trim()).filter(Boolean).slice(0, 8),
  ));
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
      if (tagFilter !== 'all' && it.tag !== tagFilter) return false;
      if (!q) return true;
      return (it.content || '').toLowerCase().includes(q)
        || (it.title || '').toLowerCase().includes(q)
        || (it.note || '').toLowerCase().includes(q)
        || (it.tag || '').toLowerCase().includes(q)
        || (it.tags || []).some((t) => String(t).toLowerCase().includes(q))
        || (it.charName || '').toLowerCase().includes(q);
    })
    .slice()
    .sort((a, b) => (!!b.pinned - !!a.pinned) || ((b.updatedAt || b.createdAt || 0) - (a.updatedAt || a.createdAt || 0)));
}

function addNoteItem({ content, tag = '', folderId = '', meta = null }) {
  const clean = String(content || '').trim();
  if (!clean) return null;
  const ctxMeta = meta || getCurrentChatMeta();
  const note = {
    id: genId(),
    content: clean,
    tag: String(tag || '').trim(),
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
      const meta = [fName, it.tag, (it.tags || []).join('、'), it.charName, formatTime(it.updatedAt || it.createdAt)].filter(Boolean).join(' · ');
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
      const extraTags = (it.tags || []).map((t) => `\`${t}\``).join(' ');
      const tags = [fName ? `📁 ${fName}` : '', it.tag ? `\`${it.tag}\`` : '', extraTags, it.charName || '', formatTime(it.updatedAt || it.createdAt)].filter(Boolean).join(' · ');
      return `### ${it.title ? `${it.title}\n` : ''}${tags || '笔记'}\n\n${it.content || ''}${it.note ? `\n\n> **备注**：${it.note}` : ''}`;
    }),
  ].join('\n\n---\n\n');
  downloadTextFile(md, `${safeBase}-${dateStr}.md`, 'text/markdown;charset=utf-8');
  notify('success', `已导出 Markdown 笔记本（${items.length} 条）`);
}

function renderNotesModal(m, modalLayerEl) {
  const prevFolderScrollLeft = modalLayerEl.querySelector('.td-folder-bar')?.scrollLeft || 0;
  const meta = getCurrentChatMeta();
  const allNotes = noteStore.items;
  const folders = noteStore.folders;
  const folderById = new Map(folders.map((f) => [f.id, f.name]));
  const categories = noteStore.categories;
  const scope = m.scope || (meta.chatId ? 'chat' : 'all');
  const folderFilter = m.folderFilter || 'all';
  const tagFilter = m.tagFilter || 'all';
  const draftTag = m.draftTag || '';
  const catMgrOpen = !!m.catMgrOpen;
  const folderMgrOpen = !!m.folderMgrOpen;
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
        <button type='button' class='td-btn xs danger' data-action='note-batch-del' style='margin-left:auto;' ${selectedSet.size === 0 ? 'disabled' : ''}>${ICONS.trash} 批量删除</button>
      </div>
    </div>` : '';

  const folderChipsHtml = `
    <div class='td-filter-bar td-folder-bar' style='gap:4px;'>
      <button type='button' class='td-chip sm ${folderFilter === 'all' ? 'active' : ''}' data-action='note-set-folder' data-folder='all'>全部 (${scopedNotes.length})</button>
      <button type='button' class='td-chip sm ${folderFilter === 'unfiled' ? 'active' : ''}' data-action='note-set-folder' data-folder='unfiled'>未归类 (${unfiledCount})</button>
      ${folders.map((f) => {
        const cnt = scopedNotes.filter((it) => it.folderId === f.id).length;
        return `<button type='button' class='td-chip sm ${folderFilter === f.id ? 'active' : ''}' data-action='note-set-folder' data-folder='${escapeHtml(f.id)}'>📁 ${escapeHtml(f.name)} (${cnt})</button>`;
      }).join('')}
      <button type='button' class='td-chip sm ${folderMgrOpen ? 'active' : ''}' data-action='note-toggle-folder-mgr' style='margin-left:auto;'>${ICONS.folderPlus} 文件夹</button>
    </div>`;

  const folderMgrHtml = folderMgrOpen ? `
    <div class='td-note-cat-mgr'>
      <div style='display:flex;gap:6px;align-items:center;'>
        <input class='td-input' id='td-note-folder-new-input' type='text' placeholder='新文件夹名称（回车创建）...' style='flex:1;height:28px;font-size:12px;border-radius:8px;' />
        <button type='button' class='td-btn sm primary' data-action='note-folder-add' style='height:28px;'>${ICONS.plus} 新建</button>
      </div>
      <div class='td-note-cat-list'>
        ${folders.length > 0
          ? folders.map((f) => `
              <span class='td-note-cat-chip'>
                <span class='td-note-cat-name'>📁 ${escapeHtml(f.name)}</span>
                <button type='button' class='td-note-cat-op' data-action='note-folder-rename' data-id='${escapeHtml(f.id)}' title='重命名'>${ICONS.edit}</button>
                <button type='button' class='td-note-cat-op del' data-action='note-folder-del' data-id='${escapeHtml(f.id)}' title='删除文件夹'>×</button>
              </span>`).join('')
          : `<span style='font-size:11.5px;color:var(--td-text-dim);'>暂无文件夹，请在上方新建</span>`}
      </div>
    </div>` : '';

  const draftTagChips = categories.map((t) => (
    `<button type='button' class='td-chip sm ${draftTag === t ? 'active' : ''}' data-action='note-pick-draft-tag' data-tag='${escapeHtml(t)}'>${escapeHtml(t)}</button>`
  )).join('');

  const filterTagChips = categories.map((t) => (
    `<button type='button' class='td-chip sm ${tagFilter === t ? 'active' : ''}' data-action='note-set-tag-filter' data-tag='${escapeHtml(t)}'>${escapeHtml(t)}</button>`
  )).join('');

  const catMgrHtml = catMgrOpen ? `
    <div class='td-note-cat-mgr'>
      <div style='display:flex;gap:6px;align-items:center;'>
        <input class='td-input' id='td-note-cat-new-input' type='text' placeholder='新分类名称（回车添加）...' style='flex:1;height:28px;font-size:12px;border-radius:8px;' />
        <button type='button' class='td-btn sm primary' data-action='note-cat-add' style='height:28px;'>${ICONS.plus} 添加</button>
        <button type='button' class='td-btn sm' data-action='note-cat-reset' style='height:28px;' title='恢复默认分类'>默认</button>
      </div>
      <div class='td-note-cat-list'>
        ${categories.length > 0
          ? categories.map((t) => `
              <span class='td-note-cat-chip'>
                <span class='td-note-cat-name'>${escapeHtml(t)}</span>
                <button type='button' class='td-note-cat-op' data-action='note-cat-rename' data-tag='${escapeHtml(t)}' title='重命名'>${ICONS.edit}</button>
                <button type='button' class='td-note-cat-op del' data-action='note-cat-del' data-tag='${escapeHtml(t)}' title='删除分类'>×</button>
              </span>`).join('')
          : `<span style='font-size:11.5px;color:var(--td-text-dim);'>暂无自定义分类，请在上方添加</span>`}
      </div>
    </div>` : '';

  const rowsHtml = noteStore.loading
    ? `<div class='td-group-empty'>正在从酒馆后端读取聊天笔记...</div>`
    : filtered.map((it) => {
      const isEditing = m.editingId === it.id;
      const fName = it.folderId ? folderById.get(it.folderId) : '';
      const metaText = [it.charName || '', formatTime(it.updatedAt || it.createdAt)].filter(Boolean).join(' · ');
      if (isEditing) {
        const editTags = categories.includes(m.editTag) || !m.editTag ? categories : [m.editTag, ...categories];
        return `
          <div class='td-mgr-row is-active'>
            <div class='td-filter-bar' style='gap:4px;'>
              ${editTags.map((t) => `<button type='button' class='td-chip sm ${m.editTag === t ? 'active' : ''}' data-action='note-pick-edit-tag' data-tag='${escapeHtml(t)}'>${escapeHtml(t)}</button>`).join('')}
            </div>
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
              ${it.tag ? `<span class='td-mode-tag multi'>${escapeHtml(it.tag)}</span>` : ''}
              ${(it.tags || []).map((t) => `<span class='td-src-badge'>${escapeHtml(t)}</span>`).join('')}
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
              <button type='button' class='td-btn sm icon-only' data-action='note-quick-edit' data-id='${escapeHtml(it.id)}' title='编辑标题、文件夹、分类、标签与备注'>${ICONS.sliders}</button>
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
          <input class='td-input' id='td-note-search' type='text' placeholder='搜索笔记内容或标签...' value='${escapeHtml(m.query || '')}' style='height:30px;font-size:12.5px;border-radius:8px;padding:0 ${m.query ? '26px' : '10px'} 0 10px;' />
          ${m.query ? `<button type='button' class='td-search-clear' data-action='note-clear-search' title='清空'>${ICONS.close}</button>` : ''}
        </div>
        <div class='td-filter-bar' style='gap:4px;'>
          <button type='button' class='td-chip sm ${scope === 'chat' ? 'active' : ''}' data-action='note-set-scope' data-scope='chat'>当前聊天</button>
          <button type='button' class='td-chip sm ${scope === 'char' ? 'active' : ''}' data-action='note-set-scope' data-scope='char'>当前角色</button>
          <button type='button' class='td-chip sm ${scope === 'all' ? 'active' : ''}' data-action='note-set-scope' data-scope='all'>全部</button>
          <span style='opacity:0.35;'>|</span>
          <button type='button' class='td-chip sm ${tagFilter === 'all' ? 'active' : ''}' data-action='note-set-tag-filter' data-tag='all'>全部标签</button>
          ${filterTagChips}
          <button type='button' class='td-chip sm ${catMgrOpen ? 'active' : ''}' data-action='note-toggle-cat-mgr' style='margin-left:auto;'>${ICONS.sliders} 分类</button>
        </div>
        ${catMgrHtml}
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
  if (prevFolderScrollLeft > 0) {
    const nextBar = modalLayerEl.querySelector('.td-folder-bar');
    if (nextBar) {
      nextBar.scrollLeft = prevFolderScrollLeft;
      requestAnimationFrame(() => { nextBar.scrollLeft = prevFolderScrollLeft; });
    }
  }
}

export const notesUiModule = {
  renderSelectPopup(sp, selectLayerEl) {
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

    if (sp.type === 'noteQuickEdit') {
      const note = noteStore.items.find((x) => x.id === sp.noteId);
      if (!note) return false;
      const folders = noteStore.folders;
      const categories = noteStore.categories;
      const catOpts = [
        `<option value='' ${!note.tag ? 'selected' : ''}>未分类</option>`,
        ...categories.map((t) => `<option value='${escapeHtml(t)}' ${note.tag === t ? 'selected' : ''}>${escapeHtml(t)}</option>`),
      ].join('');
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
            <div class='td-form-grid'>
              <div class='td-field'>
                <label class='td-label'>所属文件夹</label>
                <select class='td-select' id='td-note-qe-folder' style='flex:none;width:100%;height:36px;'>
                  <option value='' ${!note.folderId ? 'selected' : ''}>未归类</option>
                  ${folders.map((f) => `<option value='${escapeHtml(f.id)}' ${note.folderId === f.id ? 'selected' : ''}>${escapeHtml(f.name)}</option>`).join('')}
                </select>
              </div>
              <div class='td-field'>
                <label class='td-label'>分类</label>
                <select class='td-select' id='td-note-qe-tag' style='flex:none;width:100%;height:36px;'>${catOpts}</select>
              </div>
            </div>
            <div class='td-field'>
              <label class='td-label'>标签（空格或逗号分隔）</label>
              <input class='td-input' id='td-note-qe-tags' type='text' value='${escapeHtml((note.tags || []).join(' '))}' placeholder='例如：线索 伏笔 重要' />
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
                ${note.tag ? `<span class='td-meta-tag'>${escapeHtml(note.tag)}</span>` : ''}
                ${(note.tags || []).map((t) => `<span class='td-meta-tag'>${escapeHtml(t)}</span>`).join('')}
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
              <summary class='td-attr-diff-head' data-action='note-detail-toggle-meta'><span>编辑标题、文件夹、分类、标签与备注</span></summary>
              <div style='padding:8px 10px;display:flex;flex-direction:column;gap:7px;border-top:1px solid var(--td-border);'>
                <div class='td-form-grid'>
                  <div class='td-field'><label class='td-label'>标题（可选）</label><input class='td-input' id='td-note-det-title' type='text' value='${escapeHtml(note.title || '')}' style='height:32px;font-size:12.5px;' /></div>
                  <div class='td-field'><label class='td-label'>所属文件夹</label><select class='td-select' id='td-note-det-folder' style='flex:none;width:100%;height:32px;font-size:12.5px;'><option value='' ${!note.folderId ? 'selected' : ''}>未归类</option>${noteStore.folders.map((f) => `<option value='${escapeHtml(f.id)}' ${note.folderId === f.id ? 'selected' : ''}>${escapeHtml(f.name)}</option>`).join('')}</select></div>
                </div>
                <div class='td-form-grid'>
                  <div class='td-field'><label class='td-label'>分类</label><select class='td-select' id='td-note-det-tag' style='flex:none;width:100%;height:32px;font-size:12.5px;'><option value='' ${!note.tag ? 'selected' : ''}>未分类</option>${noteStore.categories.map((t) => `<option value='${escapeHtml(t)}' ${note.tag === t ? 'selected' : ''}>${escapeHtml(t)}</option>`).join('')}</select></div>
                  <div class='td-field'><label class='td-label'>标签（空格或逗号分隔）</label><input class='td-input' id='td-note-det-tags' type='text' value='${escapeHtml((note.tags || []).join(' '))}' style='height:32px;font-size:12.5px;' /></div>
                </div>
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
      state.modal = { type: 'notes', scope: meta.chatId ? 'chat' : 'all', folderFilter: 'all', tagFilter: 'all', draftTag: '', draftContent: '', query: '', editingId: null, folderMgrOpen: false, catMgrOpen: false };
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

    if (state.selectPopup?.type === 'noteQuickEdit' && action === 'note-qe-save') {
      const note = noteStore.items.find((x) => x.id === state.selectPopup.noteId);
      const selectLayerEl = uiCtx.getSelectLayer();
      if (note && selectLayerEl) {
        note.title = (selectLayerEl.querySelector('#td-note-qe-title')?.value || '').trim();
        note.folderId = selectLayerEl.querySelector('#td-note-qe-folder')?.value || '';
        note.tag = selectLayerEl.querySelector('#td-note-qe-tag')?.value || '';
        note.tags = parseNoteTagsInput(selectLayerEl.querySelector('#td-note-qe-tags')?.value || '');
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
      if (action === 'note-detail-save-meta') {
        const note = noteStore.items.find((x) => x.id === pc.noteId);
        const pl = uiCtx.getPreviewLayer();
        if (note && pl) {
          note.title = (pl.querySelector('#td-note-det-title')?.value || '').trim();
          note.folderId = pl.querySelector('#td-note-det-folder')?.value || '';
          note.tag = pl.querySelector('#td-note-det-tag')?.value || '';
          note.tags = parseNoteTagsInput(pl.querySelector('#td-note-det-tags')?.value || '');
          note.note = (pl.querySelector('#td-note-det-note')?.value || '').trim();
          note.updatedAt = Date.now();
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

    if (action === 'note-open-export') { state.selectPopup = { type: 'noteExport', scope: 'visible' }; uiCtx.renderSelectPopup(); return true; }
    if (action === 'note-set-folder') { m.folderFilter = actionEl.getAttribute('data-folder') || 'all'; uiCtx.renderModal(); return true; }
    if (action === 'note-toggle-folder-mgr') { m.folderMgrOpen = !m.folderMgrOpen; uiCtx.renderModal(); if (m.folderMgrOpen) modalLayerEl?.querySelector('#td-note-folder-new-input')?.focus(); return true; }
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
      m.draftTag = m.draftTag === t ? '' : t;
      modalLayerEl?.querySelectorAll("[data-action='note-pick-draft-tag']").forEach((btn) => btn.classList.toggle('active', btn.getAttribute('data-tag') === m.draftTag));
      return true;
    }
    if (action === 'note-quick-save') {
      const inp = modalLayerEl?.querySelector('#td-note-quick-input');
      const text = (inp ? inp.value : m.draftContent || '').trim();
      if (!text) { notify('warning', '请输入要记录的笔记内容'); inp?.focus(); return true; }
      const targetFolderId = (m.folderFilter && m.folderFilter !== 'all' && m.folderFilter !== 'unfiled') ? m.folderFilter : '';
      addNoteItem({ content: text, tag: m.draftTag || '', folderId: targetFolderId });
      m.draftContent = '';
      uiCtx.renderModal();
      modalLayerEl?.querySelector('#td-note-quick-input')?.focus();
      notify('success', '已记录笔记');
      return true;
    }
    if (action === 'note-set-scope') { m.scope = actionEl.getAttribute('data-scope') || 'all'; uiCtx.renderModal(); return true; }
    if (action === 'note-set-tag-filter') { m.tagFilter = actionEl.getAttribute('data-tag') || 'all'; uiCtx.renderModal(); return true; }
    if (action === 'note-toggle-cat-mgr') { m.catMgrOpen = !m.catMgrOpen; uiCtx.renderModal(); if (m.catMgrOpen) modalLayerEl?.querySelector('#td-note-cat-new-input')?.focus(); return true; }
    if (action === 'note-cat-add') {
      const inp = modalLayerEl?.querySelector('#td-note-cat-new-input');
      const name = (inp?.value || '').trim();
      if (!name) { notify('warning', '请输入分类名称'); inp?.focus(); return true; }
      if (noteStore.categories.includes(name)) { notify('info', `分类「${name}」已存在`); return true; }
      saveNoteCategories([...noteStore.categories, name]);
      uiCtx.renderModal();
      modalLayerEl?.querySelector('#td-note-cat-new-input')?.focus();
      notify('success', `已添加分类「${name}」`);
      return true;
    }
    if (action === 'note-cat-rename') {
      const oldTag = actionEl.getAttribute('data-tag') || '';
      if (!oldTag) return true;
      openPrompt({
        title: `重命名分类 · ${oldTag}`, placeholder: '请输入新分类名称', defaultValue: oldTag, confirmText: '保存',
        onConfirm: (rawName) => {
          const newTag = String(rawName || '').trim();
          if (!newTag || newTag === oldTag) return;
          noteStore.items.forEach((n) => { if (n && n.tag === oldTag) n.tag = newTag; });
          saveNoteCategories(noteStore.categories.map((c) => (c === oldTag ? newTag : c)));
          if (m.draftTag === oldTag) m.draftTag = newTag;
          if (m.tagFilter === oldTag) m.tagFilter = newTag;
          if (m.editTag === oldTag) m.editTag = newTag;
          uiCtx.renderModal();
          notify('success', `已将分类重命名为「${newTag}」`);
        },
      });
      return true;
    }
    if (action === 'note-cat-del') {
      const tag = actionEl.getAttribute('data-tag') || '';
      if (!tag) return true;
      const usedCnt = noteStore.items.filter((n) => n && n.tag === tag).length;
      openConfirm({
        title: '删除分类确认',
        message: usedCnt > 0 ? `确定要删除分类「${tag}」吗？已有 ${usedCnt} 条笔记使用该分类，删除后这些笔记将变为未分类（内容不会丢失）。` : `确定要删除分类「${tag}」吗？`,
        confirmText: '确认删除',
        onConfirm: () => {
          if (usedCnt > 0) noteStore.items.forEach((n) => { if (n && n.tag === tag) n.tag = ''; });
          saveNoteCategories(noteStore.categories.filter((c) => c !== tag));
          if (m.draftTag === tag) m.draftTag = '';
          if (m.tagFilter === tag) m.tagFilter = 'all';
          if (m.editTag === tag) m.editTag = '';
          uiCtx.renderModal();
          notify('info', `已删除分类「${tag}」`);
        },
      });
      return true;
    }
    if (action === 'note-cat-reset') { saveNoteCategories(DEFAULT_NOTE_TAGS.slice()); uiCtx.renderModal(); notify('success', '已恢复默认笔记分类'); return true; }
    if (action === 'note-clear-search') { m.query = ''; uiCtx.renderModal(); return true; }
    if (action === 'note-start-edit') {
      const note = noteStore.items.find((x) => x.id === actionEl.getAttribute('data-id'));
      if (note) { m.editingId = note.id; m.editContent = note.content; m.editTag = note.tag || ''; uiCtx.renderModal(); modalLayerEl?.querySelector('#td-note-edit-text')?.focus(); }
      return true;
    }
    if (action === 'note-pick-edit-tag') {
      const t = actionEl.getAttribute('data-tag') || '';
      m.editTag = m.editTag === t ? '' : t;
      modalLayerEl?.querySelectorAll("[data-action='note-pick-edit-tag']").forEach((btn) => btn.classList.toggle('active', btn.getAttribute('data-tag') === m.editTag));
      return true;
    }
    if (action === 'note-cancel-edit') { m.editingId = null; uiCtx.renderModal(); return true; }
    if (action === 'note-save-edit') {
      const note = noteStore.items.find((x) => x.id === actionEl.getAttribute('data-id'));
      const text = (modalLayerEl?.querySelector('#td-note-edit-text')?.value ?? m.editContent ?? '').trim();
      if (!text) { notify('warning', '笔记内容不能为空'); return true; }
      if (note) { note.content = text; note.tag = m.editTag || ''; note.updatedAt = Date.now(); persistNotesToBackend(); }
      m.editingId = null; uiCtx.renderModal(); notify('success', '笔记已更新');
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
