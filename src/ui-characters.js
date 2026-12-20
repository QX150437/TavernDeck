import {
  escapeHtml, formatTime, getST, hasTH, callTH, notify,
  copyToClipboard, downloadJsonFile, logWarn, logError,
} from './utils.js';
import { state } from './store.js';
import { refreshAllCatalogs } from './catalog.js';
import { ICONS, uiCtx, openConfirm, openPrompt, withBtnLoading } from './ui-common.js';
import { renderQuickInsertHtml } from './ui-snippets.js';
import { renderSearchableTextareaHtml, bindEditorSearchEvents } from './ui-editor-search.js';

let charSearchTimer = null;

function scheduleCharRender() {
  if (charSearchTimer) clearTimeout(charSearchTimer);
  charSearchTimer = setTimeout(() => {
    charSearchTimer = null;
    uiCtx.renderModal();
  }, 120);
}

function isFavFlag(val) {
  return val === true || val === 'true' || val === 1;
}

function getAvatarThumbUrl(st, avatar) {
  if (!avatar) return '';
  try {
    if (typeof st?.getThumbnailUrl === 'function') {
      return st.getThumbnailUrl('avatar', avatar) || '';
    }
  } catch (e) {}
  try {
    if (hasTH('getCharAvatarPath')) {
      return callTH('getCharAvatarPath', avatar) || '';
    }
  } catch (e) {}
  return `/characters/${encodeURIComponent(avatar)}`;
}

function parseTagsStr(raw) {
  return Array.from(new Set(
    String(raw || '').split(/[\n,，、]+/).map((s) => s.trim()).filter(Boolean),
  ));
}

function collectCharacters() {
  const st = getST();
  const list = Array.isArray(st?.characters) ? st.characters : [];
  const curAvatar = hasTH('getCurrentCharacterId') ? (callTH('getCurrentCharacterId') || '') : '';
  const curIdx = st?.characterId !== undefined && st?.characterId !== '' ? Number(st.characterId) : -1;

  const items = list.map((ch, idx) => {
    if (!ch || !ch.avatar) return null;
    const v2 = ch.data || {};
    const exts = v2.extensions || {};
    const tags = Array.isArray(ch.tags) ? ch.tags : (Array.isArray(v2.tags) ? v2.tags : []);
    const worldbook = String(exts.world || v2.character_book?.name || '').trim();
    const isCurrent = (curAvatar && ch.avatar === curAvatar) || (curIdx >= 0 && idx === curIdx);
    const fav = isFavFlag(ch.fav) || isFavFlag(exts.fav);
    const desc = String(ch.description || v2.description || '');
    const creator = String(v2.creator || '');
    const creatorNotes = String(ch.creatorcomment || v2.creator_notes || '');
    const version = String(v2.character_version || '');
    return {
      idx,
      avatar: String(ch.avatar),
      name: String(ch.name || v2.name || ch.avatar.replace(/\.png$/i, '')),
      thumbUrl: getAvatarThumbUrl(st, ch.avatar),
      isCurrent,
      fav,
      worldbook,
      tags: tags.filter(Boolean).map(String),
      desc,
      creator,
      creatorNotes,
      version,
      lastChat: String(ch.chat || ''),
      createDate: String(ch.create_date || ''),
      dateLastChat: Number(ch.date_last_chat) || 0,
      raw: ch,
    };
  }).filter(Boolean);

  return items;
}

async function mergeCharAttributes(payload) {
  const st = getST();
  const headers = typeof st?.getRequestHeaders === 'function'
    ? st.getRequestHeaders()
    : { 'Content-Type': 'application/json' };
  const res = await fetch('/api/characters/merge-attributes', {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const txt = await res.text().catch(() => '');
    throw new Error(txt || `HTTP ${res.status}`);
  }
  return true;
}

async function refreshHostCharacters() {
  const st = getST();
  if (typeof st?.getCharacters === 'function') {
    await st.getCharacters();
  }
  await refreshAllCatalogs();
}

async function openCharByAvatar(avatar) {
  const st = getST();
  const list = Array.isArray(st?.characters) ? st.characters : [];
  const idx = list.findIndex((c) => c && c.avatar === avatar);
  if (idx < 0) throw new Error('未找到对应角色卡');
  if (typeof st?.selectCharacterById === 'function') {
    await st.selectCharacterById(idx, { switchMenu: false });
  } else {
    throw new Error('当前酒馆版本不支持 selectCharacterById 接口');
  }
}

function buildV2ExportCard(item, thChar) {
  const raw = item.raw || {};
  const v2 = raw.data || {};
  const firstMsgs = Array.isArray(thChar?.first_messages) && thChar.first_messages.length > 0
    ? thChar.first_messages
    : [raw.first_mes || v2.first_mes || '', ...(Array.isArray(v2.alternate_greetings) ? v2.alternate_greetings : [])];

  return {
    spec: 'chara_card_v2',
    spec_version: '2.0',
    data: {
      name: item.name,
      description: thChar?.description ?? raw.description ?? v2.description ?? '',
      personality: raw.personality ?? v2.personality ?? '',
      scenario: raw.scenario ?? v2.scenario ?? '',
      first_mes: firstMsgs[0] || '',
      mes_example: raw.mes_example ?? v2.mes_example ?? '',
      creator_notes: thChar?.creator_notes ?? raw.creatorcomment ?? v2.creator_notes ?? '',
      system_prompt: v2.system_prompt || '',
      post_history_instructions: v2.post_history_instructions || '',
      alternate_greetings: firstMsgs.slice(1),
      tags: item.tags.slice(),
      creator: thChar?.creator ?? v2.creator ?? '',
      character_version: thChar?.version ?? v2.character_version ?? '',
      extensions: thChar?.extensions ? JSON.parse(JSON.stringify(thChar.extensions)) : JSON.parse(JSON.stringify(v2.extensions || {})),
      ...(v2.character_book ? { character_book: JSON.parse(JSON.stringify(v2.character_book)) } : {}),
    },
  };
}

function renderCharacterListModal(m, modalLayerEl) {
  const all = collectCharacters();
  const prevTagScroll = modalLayerEl.querySelector('.td-folder-bar')?.scrollLeft || 0;
  const filter = m.filter || 'all';
  const tagFilter = m.tagFilter || '';
  const sortMode = m.sortMode || 'default';
  const q = (m.query || '').trim().toLowerCase();

  const tagCounts = new Map();
  all.forEach((c) => c.tags.forEach((t) => tagCounts.set(t, (tagCounts.get(t) || 0) + 1)));
  const topTags = Array.from(tagCounts.entries()).sort((a, b) => b[1] - a[1]).slice(0, 20);

  const favCount = all.filter((c) => c.fav).length;
  const wbCount = all.filter((c) => !!c.worldbook).length;

  let filtered = all.filter((c) => {
    if (filter === 'fav' && !c.fav) return false;
    if (filter === 'wb' && !c.worldbook) return false;
    if (filter === 'untagged' && c.tags.length > 0) return false;
    if (tagFilter && !c.tags.includes(tagFilter)) return false;
    if (!q) return true;
    return c.name.toLowerCase().includes(q)
      || c.creator.toLowerCase().includes(q)
      || c.creatorNotes.toLowerCase().includes(q)
      || c.worldbook.toLowerCase().includes(q)
      || c.desc.toLowerCase().includes(q)
      || c.tags.some((t) => t.toLowerCase().includes(q));
  });

  filtered = filtered.slice().sort((a, b) => {
    if (a.isCurrent !== b.isCurrent) return a.isCurrent ? -1 : 1;
    if (sortMode === 'name') return a.name.localeCompare(b.name, 'zh-CN');
    if (sortMode === 'recent') return (b.dateLastChat || 0) - (a.dateLastChat || 0);
    if (sortMode === 'fav') return (!!b.fav - !!a.fav) || a.name.localeCompare(b.name, 'zh-CN');
    return a.idx - b.idx;
  });

  const rowsHtml = filtered.map((c) => {
    const initial = escapeHtml((c.name || '?').slice(0, 1).toUpperCase());
    const avatarHtml = c.thumbUrl
      ? `<img class='td-char-avatar' src='${escapeHtml(c.thumbUrl)}' alt='${initial}' loading='lazy' />`
      : `<div class='td-char-avatar td-char-avatar-ph'>${initial}</div>`;
    const summaryText = (c.creatorNotes || c.desc || '').replace(/\s+/g, ' ').trim();
    const shownTags = c.tags.slice(0, 3);
    const moreTagCount = c.tags.length - shownTags.length;

    return `
      <div class='td-char-card ${c.isCurrent ? 'is-active' : ''}'>
        <div class='td-char-card-top'>
          ${avatarHtml}
          <div class='td-char-main'>
            <div class='td-mgr-row-head is-wrap-head' style='gap:6px;'>
              <div class='td-mgr-row-left' style='flex-wrap:wrap;gap:4px;align-items:center;'>
                ${c.isCurrent ? "<span class='td-mode-tag ok'>使用中</span>" : ''}
                ${c.fav ? "<span class='td-mode-tag single'>★</span>" : ''}
                <span class='td-mgr-row-title is-wrap' style='flex:1 1 110px;' title='${escapeHtml(c.name)}'>${escapeHtml(c.name)}</span>
              </div>
              <button type='button' class='td-icon-btn td-char-fav-btn ${c.fav ? 'is-fav' : ''}' data-action='char-toggle-fav' data-avatar='${escapeHtml(c.avatar)}' title='${c.fav ? '取消收藏' : '收藏角色卡'}'>${c.fav ? '★' : '☆'}</button>
            </div>
            <div class='td-char-meta-bar'>
              ${c.version ? `<span class='td-src-badge'>v${escapeHtml(c.version)}</span>` : ''}
              ${c.creator ? `<span class='td-src-badge'>by ${escapeHtml(c.creator)}</span>` : ''}
              ${c.worldbook ? `<span class='td-src-badge' title='绑定世界书'>📖 ${escapeHtml(c.worldbook)}</span>` : ''}
              ${shownTags.map((t) => `<span class='td-mode-tag multi'>${escapeHtml(t)}</span>`).join('')}
              ${moreTagCount > 0 ? `<span class='td-src-badge'>+${moreTagCount}</span>` : ''}
            </div>
            ${summaryText ? `<div class='td-char-desc'>${escapeHtml(summaryText.slice(0, 120))}</div>` : ''}
          </div>
        </div>
        <div class='td-mgr-row-actions'>
          <button type='button' class='td-btn sm primary' data-action='char-enter-chat' data-avatar='${escapeHtml(c.avatar)}'>${ICONS.play} ${c.isCurrent ? '打开' : '切换'}</button>
          <button type='button' class='td-btn sm' data-action='char-open-detail' data-avatar='${escapeHtml(c.avatar)}'>${ICONS.edit} 编辑</button>
          <button type='button' class='td-btn sm' data-action='char-open-chats' data-avatar='${escapeHtml(c.avatar)}' title='查看并切换历史对话'>${ICONS.messageSquare} 对话</button>
          <button type='button' class='td-btn sm icon-only' data-action='char-dup' data-avatar='${escapeHtml(c.avatar)}' title='复制角色卡'>${ICONS.copy}</button>
          <button type='button' class='td-btn sm icon-only' data-action='char-export' data-avatar='${escapeHtml(c.avatar)}' title='导出 V2 JSON'>${ICONS.download}</button>
          <button type='button' class='td-btn sm icon-only danger' data-action='char-del' data-avatar='${escapeHtml(c.avatar)}' data-name='${escapeHtml(c.name)}' title='删除角色卡'>${ICONS.trash}</button>
        </div>
      </div>`;
  }).join('');

  const tagBarHtml = topTags.length > 0 ? `
    <div class='td-filter-bar td-folder-bar' style='gap:4px;'>
      <button type='button' class='td-chip sm ${!tagFilter ? 'active' : ''}' data-action='char-set-tag' data-tag=''>全部标签</button>
      ${topTags.map(([t, cnt]) => `<button type='button' class='td-chip sm ${tagFilter === t ? 'active' : ''}' data-action='char-set-tag' data-tag='${escapeHtml(t)}'>${escapeHtml(t)} (${cnt})</button>`).join('')}
    </div>` : '';

  modalLayerEl.innerHTML = `
    <div class='td-modal td-modal-tall'>
      <div class='td-modal-head'>
        <div class='td-modal-title'>${ICONS.idCard} 角色卡管理 (${all.length})</div>
        <div class='td-modal-head-actions'>
          <button type='button' class='td-btn sm primary' data-action='char-open-create'>${ICONS.plus} 新建</button>
          <button type='button' class='td-icon-btn' data-action='char-refresh' title='刷新列表'>${ICONS.refresh}</button>
          <button class='td-icon-btn' data-action='open-help' data-help-key='characterManager' title='功能说明'>${ICONS.help}</button>
          <button class='td-icon-btn' data-action='close-modal'>${ICONS.close}</button>
        </div>
      </div>
      <div class='td-modal-body td-picker-body' style='gap:7px;'>
        <div class='td-compact-bar'>
          <div class='td-search-input-wrap' style='flex:1;min-width:120px;'>
            <input class='td-input' id='td-char-search' type='text' placeholder='搜索名称、作者、标签、世界书或设定...' value='${escapeHtml(m.query || '')}' style='height:30px;font-size:12.5px;border-radius:8px;padding:0 ${m.query ? '24px' : '9px'} 0 9px;' />
            ${m.query ? `<button type='button' class='td-search-clear' data-action='char-clear-search' title='清空' style='width:22px;height:22px;right:3px;'>${ICONS.close}</button>` : ''}
          </div>
          <select class='td-select' id='td-char-sort' style='width:auto;flex:0 0 auto;height:30px;font-size:12px;'>
            <option value='default' ${sortMode === 'default' ? 'selected' : ''}>默认排序</option>
            <option value='recent' ${sortMode === 'recent' ? 'selected' : ''}>最近对话</option>
            <option value='fav' ${sortMode === 'fav' ? 'selected' : ''}>收藏优先</option>
            <option value='name' ${sortMode === 'name' ? 'selected' : ''}>名称 A-Z</option>
          </select>
        </div>
        <div class='td-filter-bar'>
          <button type='button' class='td-chip sm ${filter === 'all' ? 'active' : ''}' data-action='char-set-filter' data-filter='all'>全部 (${all.length})</button>
          <button type='button' class='td-chip sm ${filter === 'fav' ? 'active' : ''}' data-action='char-set-filter' data-filter='fav'>收藏 (${favCount})</button>
          <button type='button' class='td-chip sm ${filter === 'wb' ? 'active' : ''}' data-action='char-set-filter' data-filter='wb'>已绑世界书 (${wbCount})</button>
          <button type='button' class='td-chip sm ${filter === 'untagged' ? 'active' : ''}' data-action='char-set-filter' data-filter='untagged'>无标签</button>
        </div>
        ${tagBarHtml}
        <div class='td-picker-list td-scroll'>${rowsHtml || "<div class='td-group-empty'>未找到匹配的角色卡</div>"}</div>
      </div>
      <div class='td-modal-foot'>
        <button type='button' class='td-btn primary' data-action='close-modal'>完成</button>
      </div>
    </div>`;
  uiCtx.syncOverlayBounds();
  if (prevTagScroll > 0) {
    const nb = modalLayerEl.querySelector('.td-folder-bar');
    if (nb) nb.scrollLeft = prevTagScroll;
  }
}

function renderCharDetailPreview(pc, previewLayerEl) {
  const d = pc.draft;
  const tab = pc.tab || 'basic';
  const books = hasTH('getWorldbookNames') ? (callTH('getWorldbookNames') || []) : [];
  const bookOpts = [
    `<option value=''>（不绑定世界书）</option>`,
    ...books.map((b) => `<option value='${escapeHtml(b)}' ${b === d.worldbook ? 'selected' : ''}>${escapeHtml(b)}</option>`),
  ].join('');

  let bodyHtml = '';
  if (tab === 'basic') {
    bodyHtml = `
      <div style='display:flex;gap:8px;align-items:center;'>
        <div class='td-field' style='flex:1;'>
          <label class='td-label'>角色名称</label>
          <input class='td-input' id='td-cd-name' type='text' value='${escapeHtml(d.name)}' />
        </div>
        <div style='display:inline-flex;align-items:center;gap:6px;font-size:12.5px;font-weight:600;padding-top:18px;flex-shrink:0;'>
          <input type='checkbox' class='td-checkbox' id='td-cd-fav' ${d.fav ? 'checked' : ''} /><span>收藏</span>
        </div>
      </div>
      <div class='td-form-grid'>
        <div class='td-field'>
          <label class='td-label'>作者 (Creator)</label>
          <input class='td-input' id='td-cd-creator' type='text' value='${escapeHtml(d.creator)}' />
        </div>
        <div class='td-field'>
          <label class='td-label'>版本 (Version)</label>
          <input class='td-input' id='td-cd-version' type='text' value='${escapeHtml(d.version)}' />
        </div>
      </div>
      <div class='td-field'>
        <label class='td-label'>绑定主世界书</label>
        <select class='td-select' id='td-cd-worldbook'>${bookOpts}</select>
      </div>
      <div class='td-field'>
        <label class='td-label'>标签（逗号分隔）</label>
        <input class='td-input' id='td-cd-tags' type='text' placeholder='例如：奇幻, 剧情向, 女主' value='${escapeHtml(d.tagsText)}' />
      </div>
      <div class='td-field' style='flex:1;display:flex;flex-direction:column;min-height:110px;'>
        <label class='td-label'>作者注释 (Creator Notes)</label>
        <textarea class='td-textarea td-scroll' id='td-cd-notes' style='flex:1;min-height:110px;font-family:inherit;'>${escapeHtml(d.creatorNotes)}</textarea>
      </div>`;
  } else if (tab === 'core') {
    bodyHtml = `
      <div class='td-field' style='flex:1;display:flex;flex-direction:column;min-height:180px;'>
        <label class='td-label'>角色描述 (Description)</label>
        ${renderQuickInsertHtml('td-cd-desc')}
        ${renderSearchableTextareaHtml({ id: 'td-cd-desc', value: d.description, minHeight: '160px' })}
      </div>
      <div class='td-field'>
        <label class='td-label'>性格摘要 (Personality)</label>
        <textarea class='td-textarea td-scroll' id='td-cd-personality' style='min-height:70px;height:80px;font-family:inherit;'>${escapeHtml(d.personality)}</textarea>
      </div>
      <div class='td-field'>
        <label class='td-label'>场景背景 (Scenario)</label>
        <textarea class='td-textarea td-scroll' id='td-cd-scenario' style='min-height:70px;height:80px;font-family:inherit;'>${escapeHtml(d.scenario)}</textarea>
      </div>
      <div class='td-field'>
        <label class='td-label'>对话示例 (Mes Example)</label>
        <textarea class='td-textarea td-scroll' id='td-cd-example' style='min-height:80px;height:95px;font-family:inherit;'>${escapeHtml(d.mesExample)}</textarea>
      </div>`;
  } else {
    const msgs = Array.isArray(d.firstMessages) ? d.firstMessages : [];
    const cardsHtml = msgs.map((txt, idx) => `
      <div class='td-mgr-row'>
        <div class='td-mgr-row-head'>
          <span class='td-idx-badge'>${idx === 0 ? '默认开场白' : `备选 #${idx}`}</span>
          <div style='display:flex;gap:4px;'>
            ${idx > 0 ? `<button type='button' class='td-btn xs' data-action='char-fm-move' data-idx='${idx}' data-dir='-1'>↑</button>` : ''}
            ${idx < msgs.length - 1 ? `<button type='button' class='td-btn xs' data-action='char-fm-move' data-idx='${idx}' data-dir='1'>↓</button>` : ''}
            <button type='button' class='td-btn xs icon-only' data-action='char-fm-copy' data-idx='${idx}' title='复制'>${ICONS.copy}</button>
            ${msgs.length > 1 ? `<button type='button' class='td-btn xs icon-only danger' data-action='char-fm-del' data-idx='${idx}' title='删除'>${ICONS.trash}</button>` : ''}
          </div>
        </div>
        <textarea class='td-textarea td-scroll' data-role='char-fm-ta' data-idx='${idx}' style='min-height:110px;height:125px;font-family:inherit;font-size:13px;'>${escapeHtml(txt)}</textarea>
      </div>`).join('');
    bodyHtml = `
      <div style='display:flex;justify-content:space-between;align-items:center;'>
        <span class='td-label'>开场白列表 (${msgs.length})</span>
        <button type='button' class='td-btn sm primary' data-action='char-fm-add'>${ICONS.plus} 新增开场白</button>
      </div>
      <div class='td-picker-list td-scroll' style='gap:8px;'>${cardsHtml}</div>`;
  }

  previewLayerEl.classList.add('is-open');
  previewLayerEl.innerHTML = `
    <div class='td-modal td-modal-tall'>
      <div class='td-modal-head'>
        <div class='td-modal-title'>编辑角色卡 · ${escapeHtml(d.name || pc.avatar)}</div>
        <div class='td-modal-head-actions'>
          <button type='button' class='td-btn sm' data-action='char-enter-chat' data-avatar='${escapeHtml(pc.avatar)}'>${ICONS.play} 打开</button>
          <button type='button' class='td-icon-btn' data-action='close-preview'>${ICONS.close}</button>
        </div>
      </div>
      <div class='td-modal-body ${tab === 'greetings' ? 'td-picker-body' : ''}' style='gap:8px;'>
        <div class='td-source-tabs cols-3'>
          <button type='button' class='td-source-tab ${tab === 'basic' ? 'active' : ''}' data-action='char-det-tab' data-tab='basic'>基础信息</button>
          <button type='button' class='td-source-tab ${tab === 'core' ? 'active' : ''}' data-action='char-det-tab' data-tab='core'>核心设定</button>
          <button type='button' class='td-source-tab ${tab === 'greetings' ? 'active' : ''}' data-action='char-det-tab' data-tab='greetings'>开场白 (${(d.firstMessages || []).length})</button>
        </div>
        ${bodyHtml}
      </div>
      <div class='td-modal-foot'>
        <button type='button' class='td-btn' data-action='close-preview'>取消</button>
        <button type='button' class='td-btn primary' data-action='char-save-detail'>${ICONS.save} 保存修改</button>
      </div>
    </div>`;
  if (tab === 'core') bindEditorSearchEvents(previewLayerEl);
  uiCtx.syncOverlayBounds();
}

function syncDetailDraftFromDom(pc, previewLayerEl) {
  if (!pc || pc.type !== 'charDetail' || !previewLayerEl) return;
  const d = pc.draft;
  const q = (sel) => previewLayerEl.querySelector(sel);
  if (q('#td-cd-name')) d.name = q('#td-cd-name').value;
  if (q('#td-cd-fav')) d.fav = !!q('#td-cd-fav').checked;
  if (q('#td-cd-creator')) d.creator = q('#td-cd-creator').value;
  if (q('#td-cd-version')) d.version = q('#td-cd-version').value;
  if (q('#td-cd-worldbook')) d.worldbook = q('#td-cd-worldbook').value;
  if (q('#td-cd-tags')) d.tagsText = q('#td-cd-tags').value;
  if (q('#td-cd-notes')) d.creatorNotes = q('#td-cd-notes').value;
  if (q('#td-cd-desc')) d.description = q('#td-cd-desc').value;
  if (q('#td-cd-personality')) d.personality = q('#td-cd-personality').value;
  if (q('#td-cd-scenario')) d.scenario = q('#td-cd-scenario').value;
  if (q('#td-cd-example')) d.mesExample = q('#td-cd-example').value;
  previewLayerEl.querySelectorAll("textarea[data-role='char-fm-ta']").forEach((ta) => {
    const idx = Number(ta.getAttribute('data-idx'));
    if (!Number.isNaN(idx) && d.firstMessages) d.firstMessages[idx] = ta.value;
  });
}

function renderCharChatsPreview(pc, previewLayerEl) {
  const chats = Array.isArray(pc.chats) ? pc.chats : [];
  const rowsHtml = pc.loading
    ? "<div class='td-group-empty'>正在读取历史对话列表...</div>"
    : (chats.length === 0
      ? "<div class='td-group-empty'>该角色卡暂无历史对话记录</div>"
      : chats.map((c) => {
          const fname = String(c.file_name || c.name || '');
          const label = fname.replace(/\.jsonl$/i, '');
          const count = c.chat_items ?? c.message_count ?? '?';
          const lastMes = String(c.mes || c.preview || '').replace(/\s+/g, ' ').trim();
          const lastDate = c.last_mes || c.date || '';
          return `
            <div class='td-mgr-row'>
              <div class='td-mgr-row-head is-wrap-head'>
                <span class='td-mgr-row-title is-wrap'>${escapeHtml(label)}</span>
                <span class='td-src-badge'>${escapeHtml(String(count))} 条</span>
              </div>
              ${lastDate ? `<div style='font-size:11px;color:var(--td-text-dim);'>${escapeHtml(String(lastDate))}</div>` : ''}
              ${lastMes ? `<div class='td-jrn-excerpt'>${escapeHtml(lastMes.slice(0, 140))}</div>` : ''}
              <div class='td-mgr-row-actions'>
                <button type='button' class='td-btn sm primary' data-action='char-switch-chat' data-avatar='${escapeHtml(pc.avatar)}' data-file='${escapeHtml(fname)}'>${ICONS.play} 打开对话</button>
              </div>
            </div>`;
        }).join(''));

  previewLayerEl.classList.add('is-open');
  previewLayerEl.innerHTML = `
    <div class='td-modal td-modal-tall'>
      <div class='td-modal-head'>
        <div class='td-modal-title'>${ICONS.messageSquare} 历史对话 · ${escapeHtml(pc.name)} (${chats.length})</div>
        <button type='button' class='td-icon-btn' data-action='close-preview'>${ICONS.close}</button>
      </div>
      <div class='td-modal-body td-picker-body'>
        <div class='td-picker-list td-scroll'>${rowsHtml}</div>
      </div>
      <div class='td-modal-foot'>
        <button type='button' class='td-btn primary' data-action='close-preview'>关闭</button>
      </div>
    </div>`;
  uiCtx.syncOverlayBounds();
}

export const charactersUiModule = {
  renderModal(m, modalLayerEl) {
    if (m.type === 'characterManager') {
      renderCharacterListModal(m, modalLayerEl);
      return true;
    }
    return false;
  },

  renderPreview(previewLayerEl) {
    const pc = state.previewCtx;
    if (!pc) return false;
    if (pc.type === 'charDetail') {
      renderCharDetailPreview(pc, previewLayerEl);
      return true;
    }
    if (pc.type === 'charChats') {
      renderCharChatsPreview(pc, previewLayerEl);
      return true;
    }
    return false;
  },

  handleClick(e, actionEl, action) {
    const previewLayerEl = uiCtx.getPreviewLayer();

    if (action === 'open-character-manager') {
      withBtnLoading(actionEl, () => {
        state.modal = { type: 'characterManager', query: '', filter: 'all', tagFilter: '', sortMode: 'default' };
        uiCtx.renderModal();
      }, '加载中...');
      return true;
    }

    if (state.modal?.type === 'characterManager') {
      const m = state.modal;
      if (action === 'char-refresh') {
        withBtnLoading(actionEl, () => refreshHostCharacters().then(() => {
          uiCtx.renderModal();
          notify('success', '角色卡列表已刷新');
        }).catch((err) => { logError('刷新角色卡列表失败', err); notify('error', err.message || String(err)); }));
        return true;
      }
      if (action === 'char-clear-search') { m.query = ''; uiCtx.renderModal(); return true; }
      if (action === 'char-set-filter') { m.filter = actionEl.getAttribute('data-filter') || 'all'; uiCtx.renderModal(); return true; }
      if (action === 'char-set-tag') { m.tagFilter = actionEl.getAttribute('data-tag') || ''; uiCtx.renderModal(); return true; }
      if (action === 'char-open-create') {
        openPrompt({
          title: '新建角色卡',
          placeholder: '请输入新角色卡名称',
          defaultValue: '',
          confirmText: '创建',
          onConfirm: (rawName) => {
            const name = String(rawName || '').trim();
            if (!name) return;
            if (!hasTH('createCharacter')) { notify('warning', '当前环境不支持 createCharacter 接口'); return; }
            callTH('createCharacter', name, { description: '', first_messages: [''] })
              .then((ok) => {
                if (!ok) throw new Error('创建失败，可能已存在同名角色卡');
                return refreshHostCharacters();
              })
              .then(() => { uiCtx.renderModal(); notify('success', `已创建角色卡「${name}」`); })
              .catch((err) => { logError('新建角色卡失败', err); notify('error', err.message || String(err)); });
          },
        });
        return true;
      }
      if (action === 'char-toggle-fav') {
        const avatar = actionEl.getAttribute('data-avatar') || '';
        const item = collectCharacters().find((c) => c.avatar === avatar);
        if (!item) return true;
        const nextFav = !item.fav;
        withBtnLoading(actionEl, () => mergeCharAttributes({ avatar, fav: String(nextFav) })
          .then(() => refreshHostCharacters())
          .then(() => {
            uiCtx.renderModal();
            notify('success', nextFav ? `已收藏「${item.name}」` : `已取消收藏「${item.name}」`);
          })
          .catch((err) => { logError('切换收藏状态失败', err); notify('error', err.message || String(err)); }));
        return true;
      }
      if (action === 'char-enter-chat') {
        const avatar = actionEl.getAttribute('data-avatar') || '';
        withBtnLoading(actionEl, () => openCharByAvatar(avatar)
          .then(() => refreshAllCatalogs())
          .then(() => {
            uiCtx.setPanelOpen(false, true);
            notify('success', '已切换角色卡');
          })
          .catch((err) => { logError('切换角色卡失败', err); notify('error', err.message || String(err)); }), '切换中...');
        return true;
      }
      if (action === 'char-open-detail') {
        const avatar = actionEl.getAttribute('data-avatar') || '';
        const item = collectCharacters().find((c) => c.avatar === avatar);
        if (!item) return true;
        withBtnLoading(actionEl, async () => {
          let thChar = null;
          if (hasTH('getCharacter')) {
            try { thChar = await callTH('getCharacter', avatar); } catch (err) { logWarn('读取角色卡详情失败', err); }
          }
          const raw = item.raw || {};
          const v2 = raw.data || {};
          const firstMessages = Array.isArray(thChar?.first_messages) && thChar.first_messages.length > 0
            ? thChar.first_messages.slice()
            : [String(raw.first_mes || v2.first_mes || ''), ...(Array.isArray(v2.alternate_greetings) ? v2.alternate_greetings.map(String) : [])];
          if (firstMessages.length === 0) firstMessages.push('');

          state.previewKey = null;
          state.snapshotDetailId = null;
          state.previewCtx = {
            type: 'charDetail',
            avatar,
            tab: 'basic',
            draft: {
              name: item.name,
              fav: item.fav,
              creator: thChar?.creator ?? item.creator,
              version: thChar?.version ?? item.version,
              worldbook: thChar?.worldbook ?? item.worldbook,
              tagsText: item.tags.join(', '),
              creatorNotes: thChar?.creator_notes ?? item.creatorNotes,
              description: thChar?.description ?? item.desc,
              personality: String(raw.personality || v2.personality || ''),
              scenario: String(raw.scenario || v2.scenario || ''),
              mesExample: String(raw.mes_example || v2.mes_example || ''),
              firstMessages,
            },
          };
          uiCtx.renderPreviewModal();
        }, '读取中...');
        return true;
      }
      if (action === 'char-open-chats') {
        const avatar = actionEl.getAttribute('data-avatar') || '';
        const item = collectCharacters().find((c) => c.avatar === avatar);
        if (!item) return true;
        state.previewKey = null;
        state.snapshotDetailId = null;
        state.previewCtx = { type: 'charChats', avatar, name: item.name, loading: true, chats: [] };
        uiCtx.renderPreviewModal();
        if (hasTH('getChatHistoryBrief')) {
          callTH('getChatHistoryBrief', avatar, true)
            .then((arr) => {
              if (state.previewCtx?.type === 'charChats' && state.previewCtx.avatar === avatar) {
                state.previewCtx.loading = false;
                state.previewCtx.chats = Array.isArray(arr) ? arr : [];
                uiCtx.renderPreviewModal();
              }
            })
            .catch((err) => {
              logWarn('读取角色历史对话失败', err);
              if (state.previewCtx?.type === 'charChats' && state.previewCtx.avatar === avatar) {
                state.previewCtx.loading = false;
                state.previewCtx.chats = [];
                uiCtx.renderPreviewModal();
              }
            });
        } else {
          state.previewCtx.loading = false;
          uiCtx.renderPreviewModal();
        }
        return true;
      }
      if (action === 'char-dup') {
        const avatar = actionEl.getAttribute('data-avatar') || '';
        const item = collectCharacters().find((c) => c.avatar === avatar);
        if (!item) return true;
        openPrompt({
          title: `复制角色卡 · ${item.name}`,
          placeholder: '请输入副本名称',
          defaultValue: `${item.name} (副本)`,
          confirmText: '复制',
          onConfirm: (rawName) => {
            const newName = String(rawName || '').trim();
            if (!newName) return;
            withBtnLoading(actionEl, async () => {
              const src = hasTH('getCharacter') ? await callTH('getCharacter', avatar) : null;
              await callTH('createCharacter', newName, {
                version: src?.version ?? item.version,
                creator: src?.creator ?? item.creator,
                creator_notes: src?.creator_notes ?? item.creatorNotes,
                worldbook: src?.worldbook ?? (item.worldbook || null),
                description: src?.description ?? item.desc,
                first_messages: Array.isArray(src?.first_messages) ? src.first_messages.slice() : [String(item.raw?.first_mes || '')],
                extensions: src?.extensions ? JSON.parse(JSON.stringify(src.extensions)) : undefined,
              });
              await refreshHostCharacters();
              uiCtx.renderModal();
              notify('success', `已复制角色卡「${newName}」`);
            }).catch((err) => { logError('复制角色卡失败', err); notify('error', err.message || String(err)); });
          },
        });
        return true;
      }
      if (action === 'char-export') {
        const avatar = actionEl.getAttribute('data-avatar') || '';
        const item = collectCharacters().find((c) => c.avatar === avatar);
        if (!item) return true;
        withBtnLoading(actionEl, async () => {
          const thChar = hasTH('getCharacter') ? await callTH('getCharacter', avatar).catch(() => null) : null;
          const cardObj = buildV2ExportCard(item, thChar);
          const safe = item.name.replace(/[\\/:*?"<>|]/g, '_');
          downloadJsonFile(cardObj, `${safe}.json`);
          notify('success', `已导出角色卡「${item.name}」`);
        }).catch((err) => { logError('导出角色卡失败', err); notify('error', err.message || String(err)); });
        return true;
      }
      if (action === 'char-del') {
        const avatar = actionEl.getAttribute('data-avatar') || '';
        const name = actionEl.getAttribute('data-name') || avatar;
        openConfirm({
          title: `删除角色卡 · ${name}`,
          message: `确定要删除角色卡「${name}」吗？\n你可以选择仅删除卡片（保留聊天记录）或连同聊天记录一起删除。`,
          confirmText: '仅删卡片',
          confirmClass: 'warn',
          extraButton: {
            text: '连同聊天删除',
            className: 'danger',
            onClick: () => {
              callTH('deleteCharacter', avatar, { delete_chats: true })
                .then(() => refreshHostCharacters())
                .then(() => { uiCtx.renderModal(); notify('info', `已删除角色卡「${name}」及聊天记录`); })
                .catch((err) => { logError('删除角色卡失败', err); notify('error', err.message || String(err)); });
            },
          },
          onConfirm: () => {
            callTH('deleteCharacter', avatar, { delete_chats: false })
              .then(() => refreshHostCharacters())
              .then(() => { uiCtx.renderModal(); notify('info', `已删除角色卡「${name}」`); })
              .catch((err) => { logError('删除角色卡失败', err); notify('error', err.message || String(err)); });
          },
        });
        return true;
      }
    }

    if (state.previewCtx?.type === 'charChats' && action === 'char-switch-chat') {
      const avatar = actionEl.getAttribute('data-avatar') || '';
      const fname = actionEl.getAttribute('data-file') || '';
      if (!fname) return true;
      const st = getST();
      withBtnLoading(actionEl, async () => {
        const curAvatar = hasTH('getCurrentCharacterId') ? (callTH('getCurrentCharacterId') || '') : '';
        if (avatar && avatar !== curAvatar) {
          await openCharByAvatar(avatar);
        }
        const chatName = fname.replace(/\.jsonl$/i, '');
        if (typeof st?.openCharacterChat === 'function') {
          await st.openCharacterChat(chatName);
        } else {
          throw new Error('当前酒馆版本不支持 openCharacterChat 接口');
        }
        state.previewCtx = null;
        uiCtx.setPanelOpen(false, true);
        notify('success', `已打开对话：${chatName}`);
      }, '打开中...').catch((err) => { logError('打开历史对话失败', err); notify('error', err.message || String(err)); });
      return true;
    }

    if (state.previewCtx?.type === 'charDetail') {
      const pc = state.previewCtx;
      if (action === 'char-det-tab') {
        syncDetailDraftFromDom(pc, previewLayerEl);
        pc.tab = actionEl.getAttribute('data-tab') || 'basic';
        uiCtx.renderPreviewModal();
        return true;
      }
      if (action === 'char-fm-add') {
        syncDetailDraftFromDom(pc, previewLayerEl);
        pc.draft.firstMessages.push('');
        uiCtx.renderPreviewModal();
        return true;
      }
      if (action === 'char-fm-del') {
        syncDetailDraftFromDom(pc, previewLayerEl);
        const idx = Number(actionEl.getAttribute('data-idx'));
        if (pc.draft.firstMessages.length > 1 && idx >= 0 && idx < pc.draft.firstMessages.length) {
          pc.draft.firstMessages.splice(idx, 1);
          uiCtx.renderPreviewModal();
        }
        return true;
      }
      if (action === 'char-fm-move') {
        syncDetailDraftFromDom(pc, previewLayerEl);
        const idx = Number(actionEl.getAttribute('data-idx'));
        const dir = Number(actionEl.getAttribute('data-dir')) || 0;
        const target = idx + dir;
        const arr = pc.draft.firstMessages;
        if (idx >= 0 && idx < arr.length && target >= 0 && target < arr.length) {
          [arr[idx], arr[target]] = [arr[target], arr[idx]];
          uiCtx.renderPreviewModal();
        }
        return true;
      }
      if (action === 'char-fm-copy') {
        syncDetailDraftFromDom(pc, previewLayerEl);
        const txt = pc.draft.firstMessages[Number(actionEl.getAttribute('data-idx'))] || '';
        copyToClipboard(txt).then(() => notify('success', '开场白已复制')).catch(() => notify('error', '复制失败'));
        return true;
      }
      if (action === 'char-save-detail') {
        syncDetailDraftFromDom(pc, previewLayerEl);
        const d = pc.draft;
        const cleanName = String(d.name || '').trim();
        if (!cleanName) { notify('warning', '角色名称不能为空'); return true; }
        const tags = parseTagsStr(d.tagsText);

        withBtnLoading(actionEl, async () => {
          if (hasTH('updateCharacterWith')) {
            await callTH('updateCharacterWith', pc.avatar, (ch) => {
              ch.version = String(d.version || '');
              ch.creator = String(d.creator || '');
              ch.creator_notes = String(d.creatorNotes || '');
              ch.worldbook = d.worldbook ? String(d.worldbook) : null;
              ch.description = String(d.description || '');
              ch.first_messages = Array.isArray(d.firstMessages) && d.firstMessages.length > 0 ? d.firstMessages.slice() : [''];
              return ch;
            });
          }
          await mergeCharAttributes({
            avatar: pc.avatar,
            name: cleanName,
            fav: String(!!d.fav),
            personality: String(d.personality || ''),
            scenario: String(d.scenario || ''),
            mes_example: String(d.mesExample || ''),
            tags,
          });
          await refreshHostCharacters();
          state.previewCtx = null;
          uiCtx.renderPreviewModal();
          uiCtx.renderModal();
          notify('success', `已保存角色卡「${cleanName}」`);
        }, '保存中...').catch((err) => { logError('保存角色卡失败', err); notify('error', err.message || String(err)); });
        return true;
      }
    }

    return false;
  },

  handleInput(e) {
    const target = e.target;
    if (!target) return false;
    if (target.id === 'td-char-search' && state.modal?.type === 'characterManager') {
      state.modal.query = target.value;
      scheduleCharRender();
      return true;
    }
    return false;
  },

  handleChange(e) {
    const target = e.target;
    if (!target) return false;
    if (target.id === 'td-char-sort' && state.modal?.type === 'characterManager') {
      state.modal.sortMode = target.value || 'default';
      uiCtx.renderModal();
      return true;
    }
    return false;
  },
};
