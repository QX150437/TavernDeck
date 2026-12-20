import { escapeHtml, formatTime, notify, logWarn } from './utils.js';
import { state, serializeRegExpDeep, reviveRegExpDeep } from './store.js';

export const EDIT_DRAFTS_STORAGE_KEY = 'TavernDeck_editDrafts_v1';

let editDraftTimer = null;
const detailDraftTimers = new Map();

function readAllEditDrafts() {
  try {
    if (typeof localStorage === 'undefined') return { entries: {}, details: {} };
    const raw = localStorage.getItem(EDIT_DRAFTS_STORAGE_KEY);
    if (!raw) return { entries: {}, details: {} };
    const parsed = JSON.parse(raw);
    return {
      entries: parsed?.entries && typeof parsed.entries === 'object' ? parsed.entries : {},
      details: parsed?.details && typeof parsed.details === 'object' ? parsed.details : {},
    };
  } catch (e) {
    logWarn('读取内容编辑草稿失败', e);
    return { entries: {}, details: {} };
  }
}

function writeAllEditDrafts(doc) {
  try {
    if (typeof localStorage === 'undefined') return;
    const entries = doc?.entries || {};
    const details = doc?.details || {};
    if (Object.keys(entries).length === 0 && Object.keys(details).length === 0) {
      localStorage.removeItem(EDIT_DRAFTS_STORAGE_KEY);
    } else {
      localStorage.setItem(EDIT_DRAFTS_STORAGE_KEY, JSON.stringify({ entries, details }));
    }
  } catch (e) {
    logWarn('保存内容编辑草稿失败（可能超出浏览器存储配额）', e);
  }
}

export function makeEntryDraftKey(kind, ...parts) {
  return [kind, ...parts.map((p) => String(p ?? ''))].join('::');
}

export function getEntryEditDraft(draftKey) {
  if (!draftKey) return null;
  const doc = readAllEditDrafts();
  return doc.entries[draftKey] || null;
}

export function saveEntryEditDraft(draftKey, payload) {
  if (!draftKey || !payload) return;
  const doc = readAllEditDrafts();
  doc.entries[draftKey] = {
    draftKey,
    kind: payload.kind || 'entry',
    title: String(payload.title || ''),
    savedAt: Date.now(),
    data: payload.data || {},
  };
  const keys = Object.keys(doc.entries);
  if (keys.length > 30) {
    keys.sort((a, b) => (doc.entries[a].savedAt || 0) - (doc.entries[b].savedAt || 0));
    keys.slice(0, keys.length - 30).forEach((k) => { delete doc.entries[k]; });
  }
  writeAllEditDrafts(doc);
}

export function clearEntryEditDraft(draftKey) {
  if (!draftKey) return;
  const doc = readAllEditDrafts();
  if (Object.prototype.hasOwnProperty.call(doc.entries, draftKey)) {
    delete doc.entries[draftKey];
    writeAllEditDrafts(doc);
  }
}

export function saveDetailEditDraft(kind, name, payload) {
  if (!kind || !name || !payload) return;
  const dKey = `${kind}::${name}`;
  const doc = readAllEditDrafts();
  try {
    const serialized = kind === 'worldbook'
      ? { entries: serializeRegExpDeep(payload.entries || []) }
      : {
          data: JSON.parse(JSON.stringify(payload.data || {})),
          regexes: JSON.parse(JSON.stringify(payload.regexes || [])),
        };
    doc.details[dKey] = {
      draftKey: dKey,
      kind,
      name,
      savedAt: Date.now(),
      ...serialized,
    };
    writeAllEditDrafts(doc);
  } catch (e) {
    logWarn('保存详情编辑草稿失败', e);
  }
}

export function getDetailEditDraftsByKind(kind) {
  const doc = readAllEditDrafts();
  return Object.values(doc.details)
    .filter((d) => d && d.kind === kind)
    .sort((a, b) => (b.savedAt || 0) - (a.savedAt || 0));
}

export function getDetailEditDraft(kind, name) {
  if (!kind || !name) return null;
  const doc = readAllEditDrafts();
  const raw = doc.details[`${kind}::${name}`];
  if (!raw) return null;
  if (kind === 'worldbook' && Array.isArray(raw.entries)) {
    return Object.assign({}, raw, { entries: reviveRegExpDeep(raw.entries) });
  }
  return raw;
}

export function scheduleDetailEditDraftSave(kind, name, payload, delayMs = 600) {
  if (!kind || !name || !payload) return;
  const dKey = `${kind}::${name}`;
  const prev = detailDraftTimers.get(dKey);
  if (prev) clearTimeout(prev);
  const timer = setTimeout(() => {
    detailDraftTimers.delete(dKey);
    saveDetailEditDraft(kind, name, payload);
  }, delayMs);
  detailDraftTimers.set(dKey, timer);
}

export function clearDetailEditDraft(kind, name) {
  if (!kind || !name) return;
  const dKey = `${kind}::${name}`;
  const prev = detailDraftTimers.get(dKey);
  if (prev) {
    clearTimeout(prev);
    detailDraftTimers.delete(dKey);
  }
  const doc = readAllEditDrafts();
  if (Object.prototype.hasOwnProperty.call(doc.details, dKey)) {
    delete doc.details[dKey];
    writeAllEditDrafts(doc);
  }
}

export function renderEntryDraftBannerHtml(draftKey) {
  const draft = getEntryEditDraft(draftKey);
  if (!draft) return '';
  return `
    <div class='td-attr-warn-banner' data-role='edit-draft-banner' data-draft-key='${escapeHtml(draftKey)}' style='display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;'>
      <span style='flex:1;min-width:140px;'>检测到上次未保存的编辑草稿 (${escapeHtml(formatTime(draft.savedAt))})</span>
      <span style='display:flex;gap:5px;flex-shrink:0;'>
        <button type='button' class='td-btn xs primary' data-action='edit-draft-restore' data-draft-key='${escapeHtml(draftKey)}'>恢复草稿</button>
        <button type='button' class='td-btn xs' data-action='edit-draft-discard' data-draft-key='${escapeHtml(draftKey)}'>丢弃</button>
      </span>
    </div>`;
}

function getActiveEntryEditorSnapshot(previewLayerEl, selectLayerEl) {
  const sp = state.selectPopup;
  if (sp?.type === 'aiResultContentEdit' && selectLayerEl) {
    const draftKey = makeEntryDraftKey('aiResult', state.previewCtx?.draftKey || 'tmp', sp.rIdx);
    const nameEl = selectLayerEl.querySelector('#td-aire-name');
    const findEl = selectLayerEl.querySelector('#td-aire-find-regex');
    const contentEl = selectLayerEl.querySelector('#td-aire-content');
    if (!contentEl && !nameEl) return null;
    return {
      draftKey,
      kind: 'aiResult',
      title: nameEl?.value || `AI 结果 #${sp.rIdx + 1}`,
      data: {
        name: nameEl?.value ?? '',
        find_regex: findEl ? findEl.value : undefined,
        content: contentEl?.value ?? '',
      },
    };
  }

  if (!previewLayerEl) return null;
  const pc = state.previewCtx;
  if (pc) {
    const nameEl = previewLayerEl.querySelector('#td-edit-name');
    const contentEl = previewLayerEl.querySelector('#td-edit-content');
    const findEl = previewLayerEl.querySelector('#td-edit-find-regex');
    const repEl = previewLayerEl.querySelector('#td-edit-replace-string');

    if (pc.type === 'pmContentEdit' && state.modal?.type === 'presetDetail') {
      const pId = pc.prompt?.id || pc.idx;
      return {
        draftKey: makeEntryDraftKey('pmContent', state.modal.presetName, pc.listName, pId),
        kind: 'pmContent',
        title: nameEl?.value || pc.prompt?.name || '预设条目',
        data: { name: nameEl?.value ?? '', content: contentEl?.value ?? '' },
      };
    }
    if (pc.type === 'pmRegexContentEdit' && state.modal?.type === 'presetDetail') {
      const rId = pc.regex?.id || pc.idx;
      return {
        draftKey: makeEntryDraftKey('pmRegexContent', state.modal.presetName, rId),
        kind: 'pmRegexContent',
        title: nameEl?.value || pc.regex?.script_name || '预设正则',
        data: { name: nameEl?.value ?? '', find_regex: findEl?.value ?? '', replace_string: repEl?.value ?? '' },
      };
    }
    if (pc.type === 'pmPromptEdit' && pc.isNew && state.modal?.type === 'presetDetail') {
      return {
        draftKey: makeEntryDraftKey('pmNewPrompt', state.modal.presetName, pc.listName),
        kind: 'pmNewPrompt',
        title: nameEl?.value || '新增预设条目',
        data: { name: nameEl?.value ?? '', content: contentEl?.value ?? '' },
      };
    }
    if (pc.type === 'pmRegexEdit' && pc.isNew && state.modal?.type === 'presetDetail') {
      return {
        draftKey: makeEntryDraftKey('pmNewRegex', state.modal.presetName),
        kind: 'pmNewRegex',
        title: nameEl?.value || '新增预设正则',
        data: { name: nameEl?.value ?? '', find_regex: findEl?.value ?? '', replace_string: repEl?.value ?? '' },
      };
    }
    if (pc.type === 'wbContentEdit' && state.modal?.type === 'worldbookDetail') {
      const uid = pc.entry?.uid ?? pc.idx;
      return {
        draftKey: makeEntryDraftKey('wbContent', state.modal.bookName, uid),
        kind: 'wbContent',
        title: nameEl?.value || pc.entry?.name || '世界书条目',
        data: { name: nameEl?.value ?? '', content: contentEl?.value ?? '' },
      };
    }
    if (pc.type === 'wbEntryEdit' && pc.isNew && state.modal?.type === 'worldbookDetail') {
      return {
        draftKey: makeEntryDraftKey('wbNewEntry', state.modal.bookName),
        kind: 'wbNewEntry',
        title: nameEl?.value || '新增世界书条目',
        data: { name: nameEl?.value ?? '', content: contentEl?.value ?? '' },
      };
    }
    if (pc.type === 'personaContentEdit' && pc.persona?.avatar_id) {
      return {
        draftKey: makeEntryDraftKey('personaContent', pc.persona.avatar_id),
        kind: 'personaContent',
        title: nameEl?.value || pc.persona.name || 'User 人设',
        data: { name: nameEl?.value ?? '', content: contentEl?.value ?? '' },
      };
    }
    if (pc.type === 'mvuJsonEdit') {
      return {
        draftKey: makeEntryDraftKey('mvuJson', pc.floorId),
        kind: 'mvuJson',
        title: `MVU JSON #${pc.floorId}`,
        data: { content: contentEl?.value ?? '' },
      };
    }
    if (pc.type === 'mvuCmdEdit') {
      const cmdEl = previewLayerEl.querySelector('#td-mvu-cmd-text');
      return {
        draftKey: makeEntryDraftKey('mvuCmd', pc.floorId),
        kind: 'mvuCmd',
        title: `MVU 命令 #${pc.floorId}`,
        data: { content: cmdEl?.value ?? '' },
      };
    }
    return null;
  }

  if (state.previewKey) {
    const nameEl = previewLayerEl.querySelector('#td-edit-name');
    const contentEl = previewLayerEl.querySelector('#td-edit-content');
    const findEl = previewLayerEl.querySelector('#td-edit-find-regex');
    const repEl = previewLayerEl.querySelector('#td-edit-replace-string');
    if (!nameEl && !contentEl && !repEl) return null;
    return {
      draftKey: makeEntryDraftKey('preview', state.previewKey),
      kind: 'preview',
      title: nameEl?.value || state.previewKey,
      data: {
        name: nameEl?.value ?? '',
        content: contentEl ? contentEl.value : undefined,
        find_regex: findEl ? findEl.value : undefined,
        replace_string: repEl ? repEl.value : undefined,
      },
    };
  }

  return null;
}

export function flushActiveEditDraft(previewLayerEl, selectLayerEl) {
  if (editDraftTimer) {
    clearTimeout(editDraftTimer);
    editDraftTimer = null;
  }
  const snap = getActiveEntryEditorSnapshot(previewLayerEl, selectLayerEl);
  if (snap && snap.draftKey) {
    saveEntryEditDraft(snap.draftKey, snap);
  }
}

export function scheduleActiveEditDraftSave(previewLayerEl, selectLayerEl) {
  if (editDraftTimer) clearTimeout(editDraftTimer);
  editDraftTimer = setTimeout(() => {
    editDraftTimer = null;
    flushActiveEditDraft(previewLayerEl, selectLayerEl);
  }, 350);
}

export function clearActiveEditDraftOnCancel(previewLayerEl, selectLayerEl) {
  if (editDraftTimer) {
    clearTimeout(editDraftTimer);
    editDraftTimer = null;
  }
  const snap = getActiveEntryEditorSnapshot(previewLayerEl, selectLayerEl);
  if (snap && snap.draftKey) {
    clearEntryEditDraft(snap.draftKey);
  }
}

export function restoreEntryDraftToDom(draftKey, containerEl) {
  const draft = getEntryEditDraft(draftKey);
  if (!draft || !containerEl) return false;
  const d = draft.data || {};
  const setVal = (sel, val) => {
    if (val === undefined) return;
    const el = containerEl.querySelector(sel);
    if (el) el.value = val;
  };
  if (draft.kind === 'aiResult') {
    setVal('#td-aire-name', d.name);
    setVal('#td-aire-find-regex', d.find_regex);
    setVal('#td-aire-content', d.content);
  } else if (draft.kind === 'mvuCmd') {
    setVal('#td-mvu-cmd-text', d.content);
  } else {
    setVal('#td-edit-name', d.name);
    setVal('#td-edit-content', d.content);
    setVal('#td-edit-find-regex', d.find_regex);
    setVal('#td-edit-replace-string', d.replace_string);
  }
  containerEl.querySelector("[data-role='edit-draft-banner']")?.remove();
  notify('success', '已恢复上次未保存的编辑草稿');
  return true;
}
