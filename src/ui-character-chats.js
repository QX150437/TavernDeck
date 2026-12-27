import {
  escapeHtml, getST, hasTH, callTH, notify, logWarn, logError,
} from './utils.js';
import { state, saveStore } from './store.js';
import { captureHistoryChatSnapshotData } from './snapshot.js';
import {
  loadCharacterChatMessages, deleteCharacterChat, openCharByAvatar,
} from './character-manager.js';
import {
  ICONS, uiCtx, confirmBySetting, openPrompt, withBtnLoading,
} from './ui-common.js';

let charChatSearchTimer = null;

export function renderCharChatsPreview(pc, previewLayerEl) {
  const chats = Array.isArray(pc.chats) ? pc.chats : [];
  const q = (pc.query || '').trim().toLowerCase();
  const visible = chats.filter((c) => {
    if (!q) return true;
    return String(c.file_name || c.name || '').toLowerCase().includes(q)
      || String(c.mes || c.preview || '').toLowerCase().includes(q);
  });

  const rowsHtml = pc.loading
    ? "<div class='td-group-empty'>正在读取历史对话列表...</div>"
    : (visible.length === 0
      ? "<div class='td-group-empty'>暂无匹配的历史对话记录</div>"
      : visible.map((c) => {
          const fname = String(c.file_name || c.name || '');
          const label = fname.replace(/\.jsonl$/i, '');
          const count = c.chat_items ?? c.message_count ?? '?';
          const lastMes = String(c.mes || c.preview || '').replace(/\s+/g, ' ').trim();
          const lastDate = c.last_mes || c.date || '';
          const snapCount = (state.store?.snapshots || []).filter((s) => (
            s && s.kind === 'chat' && String(s.chatId || s.targetName || '').replace(/\.jsonl$/i, '') === label
          )).length;
          return `
            <div class='td-mgr-row'>
              <div class='td-mgr-row-head is-wrap-head'>
                <span class='td-mgr-row-title is-wrap'>${escapeHtml(label)}</span>
                <div style='display:flex;align-items:center;gap:4px;flex-shrink:0;'>
                  ${snapCount > 0 ? `<span class='td-mode-tag multi'>快照 ${snapCount}</span>` : ''}
                  <span class='td-src-badge'>${escapeHtml(String(count))} 条</span>
                </div>
              </div>
              ${lastDate ? `<div style='font-size:11px;color:var(--td-text-dim);'>${escapeHtml(String(lastDate))}</div>` : ''}
              ${lastMes ? `<div class='td-jrn-excerpt'>${escapeHtml(lastMes.slice(0, 140))}</div>` : ''}
              <div class='td-mgr-row-actions'>
                <button type='button' class='td-btn sm primary' data-action='char-switch-chat' data-avatar='${escapeHtml(pc.avatar)}' data-file='${escapeHtml(fname)}'>${ICONS.play} 打开对话</button>
                <button type='button' class='td-btn sm' data-action='char-snap-chat' data-avatar='${escapeHtml(pc.avatar)}' data-file='${escapeHtml(fname)}' title='为该对话创建快照'>${ICONS.camera} 快照</button>
                <button type='button' class='td-btn sm icon-only danger' data-action='char-del-chat' data-avatar='${escapeHtml(pc.avatar)}' data-file='${escapeHtml(fname)}' title='删除此对话'>${ICONS.trash}</button>
              </div>
            </div>`;
        }).join(''));

  previewLayerEl.classList.add('is-open');
  previewLayerEl.innerHTML = `
    <div class='td-modal td-modal-tall'>
      <div class='td-modal-head'>
        <div class='td-modal-title'>${ICONS.messageSquare} 历史对话 · ${escapeHtml(pc.name)} (${chats.length})</div>
        <div class='td-modal-head-actions'>
          <button type='button' class='td-btn sm' data-action='char-open-chat-snapshots' title='查看聊天快照中心'>${ICONS.camera} 快照中心</button>
          <button type='button' class='td-icon-btn' data-action='close-preview'>${ICONS.close}</button>
        </div>
      </div>
      <div class='td-modal-body td-picker-body' style='gap:7px;'>
        ${chats.length > 0 ? `<input class='td-input' id='td-char-chat-search' type='text' placeholder='搜索对话名称或最新内容...' value='${escapeHtml(pc.query || '')}' style='height:32px;font-size:12.5px;' />` : ''}
        <div class='td-picker-list td-scroll'>${rowsHtml}</div>
      </div>
      <div class='td-modal-foot'>
        <button type='button' class='td-btn primary' data-action='close-preview'>关闭</button>
      </div>
    </div>`;
  uiCtx.syncOverlayBounds();
}

export function openCharacterChatsPreview(avatar, name) {
  state.previewKey = null;
  state.snapshotDetailId = null;
  state.previewCtx = { type: 'charChats', avatar, name, query: '', loading: true, chats: [] };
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
}

export function handleCharChatsClick(e, actionEl, action) {
  if (state.previewCtx?.type !== 'charChats') return false;
  const pc = state.previewCtx;
  if (action === 'char-switch-chat') {
    const avatar = actionEl.getAttribute('data-avatar') || '';
    const fname = actionEl.getAttribute('data-file') || '';
    if (!fname) return true;
    const st = getST();
    withBtnLoading(actionEl, async () => {
      const curAvatar = hasTH('getCurrentCharacterId') ? (callTH('getCurrentCharacterId') || '') : '';
      if (avatar && avatar !== curAvatar) await openCharByAvatar(avatar);
      const chatName = fname.replace(/\.jsonl$/i, '');
      if (typeof st?.openCharacterChat === 'function') await st.openCharacterChat(chatName);
      else throw new Error('当前酒馆版本不支持 openCharacterChat 接口');
      state.previewCtx = null;
      uiCtx.setPanelOpen(false, true);
      notify('success', `已打开对话：${chatName}`);
    }, '打开中...').catch((err) => { logError('打开历史对话失败', err); notify('error', err.message || String(err)); });
    return true;
  }
  if (action === 'char-open-chat-snapshots') {
    state.previewCtx = null;
    state.modal = {
      type: 'snapshots',
      kind: 'chat',
      targetBook: '',
      createMode: 'full',
      filter: 'all',
      search: pc.name || '',
      draftName: '',
      draftNote: '',
      createOpen: false,
      expandedCardId: null,
      compareBaseId: null,
    };
    uiCtx.renderPreviewModal();
    uiCtx.renderModal();
    return true;
  }
  if (action === 'char-snap-chat') {
    const avatar = actionEl.getAttribute('data-avatar') || pc.avatar || '';
    const fname = actionEl.getAttribute('data-file') || '';
    if (!fname) return true;
    const label = fname.replace(/\.jsonl$/i, '');
    const chatEntry = (pc.chats || []).find((c) => String(c.file_name || c.name || '') === fname) || { file_name: fname };
    openPrompt({
      title: '创建聊天记录快照',
      message: `为对话「${label}」创建完整快照（留空自动命名）：`,
      placeholder: `${pc.name} · ${label}`,
      defaultValue: '',
      confirmText: '保存快照',
      confirmClass: 'primary',
      onConfirm: (rawName) => {
        const customName = String(rawName || '').trim();
        withBtnLoading(actionEl, async () => {
          const loaded = await loadCharacterChatMessages(avatar, chatEntry, pc.name || '');
          const snap = await captureHistoryChatSnapshotData(
            {
              charId: avatar,
              charName: pc.name || '',
              chatId: loaded.chatId,
              chatMetadata: loaded.chatMetadata,
            },
            loaded.messages,
            customName,
          );
          state.store.snapshots = state.store.snapshots || [];
          state.store.snapshots.unshift(snap);
          saveStore(state.store);
          uiCtx.renderPreviewModal();
          uiCtx.renderMain();
          notify('success', `已保存聊天快照「${snap.name}」（${snap.stats?.msgCount ?? 0} 楼）`);
        }, '保存中...').catch((err) => {
          logError('创建历史对话快照失败', err);
          notify('error', err.message || String(err));
        });
      },
    });
    return true;
  }
  if (action === 'char-del-chat') {
    const avatar = actionEl.getAttribute('data-avatar') || pc.avatar || '';
    const fname = actionEl.getAttribute('data-file') || '';
    if (!fname) return true;
    const label = fname.replace(/\.jsonl$/i, '');
    confirmBySetting('deleteData', {
      title: '删除历史对话确认',
      message: `确定要永久删除对话「${label}」吗？此操作不可撤销。`,
      confirmText: '确认删除',
      confirmClass: 'danger',
      onConfirm: () => {
        deleteCharacterChat(avatar, fname)
          .then(({ isCurrentChat } = {}) => {
            pc.chats = (pc.chats || []).filter((c) => String(c.file_name || c.name || '') !== fname);
            uiCtx.renderPreviewModal();
            notify('info', isCurrentChat ? `已删除当前对话「${label}」并清空聊天窗口` : `已删除对话「${label}」`);
          })
          .catch((err) => { logError('删除历史对话失败', err); notify('error', err.message || String(err)); });
      },
    });
    return true;
  }
  return false;
}

export function handleCharChatsInput(target) {
  if (target?.id === 'td-char-chat-search' && state.previewCtx?.type === 'charChats') {
    state.previewCtx.query = target.value;
    if (charChatSearchTimer) clearTimeout(charChatSearchTimer);
    charChatSearchTimer = setTimeout(() => {
      charChatSearchTimer = null;
      uiCtx.renderPreviewModal();
    }, 120);
    return true;
  }
  return false;
}
