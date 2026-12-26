import {
  APP_NAME, APP_CN, APP_VERSION, STORAGE_KEY, SCHEMA_VERSION,
  escapeHtml, genId, notify, copyToClipboard, normalizeColorInput, logWarn, logError,
} from './utils.js';
import { state, saveStore, DEFAULT_CONFIRM_OPTIONS } from './store.js';
import { getTopBarPositionOptions } from './native-ui.js';
import { insertFromUnusedAt, movePromptsBatchBeforeIndex } from './preset-manager.js';
import { moveWorldbookEntriesBatchBeforeIndex } from './worldbook-manager.js';
import {
  ICONS, THEME_OPTIONS, ORB_STYLE_OPTIONS, TEXT_COLOR_PRESETS,
  TOAST_THEME_OPTIONS, NATIVE_TOAST_THEME_OPTIONS, NATIVE_TOAST_POS_OPTIONS,
  uiCtx, getOrbSize, openPrompt, confirmBySetting,
} from './ui-common.js';
import { clearActiveEditDraftOnCancel } from './edit-draft.js';

let cropDrag = null;

export const ORB_SHAPE_OPTIONS = [
  { id: 'circle', name: '经典圆球', svg: '' },
  {
    id: 'cat',
    name: '软萌猫耳',
    svg: `<svg viewBox='0 0 64 64' class='td-orb-shape-svg'><path d='M14 26 L10 9 L26 19 A22 20 0 0 1 38 19 L54 9 L50 26 A22 21 0 1 1 14 26 Z' fill='var(--td-orb-bg)'/><circle cx='24' cy='34' r='3' fill='var(--td-orb-color)'/><circle cx='40' cy='34' r='3' fill='var(--td-orb-color)'/><path d='M29 40 Q32 43 35 40' fill='none' stroke='var(--td-orb-color)' stroke-width='2.4' stroke-linecap='round'/></svg>`,
  },
  {
    id: 'bunny',
    name: '长耳兔兔',
    svg: `<svg viewBox='0 0 64 64' class='td-orb-shape-svg'><ellipse cx='22' cy='16' rx='6.5' ry='13' transform='rotate(-10 22 16)' fill='var(--td-orb-bg)'/><ellipse cx='42' cy='16' rx='6.5' ry='13' transform='rotate(10 42 16)' fill='var(--td-orb-bg)'/><circle cx='32' cy='39' r='20' fill='var(--td-orb-bg)'/><circle cx='24' cy='38' r='2.8' fill='var(--td-orb-color)'/><circle cx='40' cy='38' r='2.8' fill='var(--td-orb-color)'/><path d='M29 44 Q32 47 35 44' fill='none' stroke='var(--td-orb-color)' stroke-width='2.3' stroke-linecap='round'/></svg>`,
  },
  {
    id: 'bear',
    name: '圆耳小熊',
    svg: `<svg viewBox='0 0 64 64' class='td-orb-shape-svg'><circle cx='16' cy='18' r='9' fill='var(--td-orb-bg)'/><circle cx='48' cy='18' r='9' fill='var(--td-orb-bg)'/><circle cx='32' cy='36' r='22' fill='var(--td-orb-bg)'/><circle cx='24' cy='33' r='2.8' fill='var(--td-orb-color)'/><circle cx='40' cy='33' r='2.8' fill='var(--td-orb-color)'/><ellipse cx='32' cy='40' rx='3.2' ry='2.4' fill='var(--td-orb-color)'/></svg>`,
  },
  {
    id: 'cloud',
    name: '蓬蓬云朵',
    svg: `<svg viewBox='0 0 64 64' class='td-orb-shape-svg'><path d='M18 48 H47 A11 11 0 0 0 47 26 A14 14 0 0 0 21 21 A12 12 0 0 0 18 48 Z' fill='var(--td-orb-bg)'/><circle cx='25' cy='35' r='2.6' fill='var(--td-orb-color)'/><circle cx='39' cy='35' r='2.6' fill='var(--td-orb-color)'/><path d='M29 41 Q32 43.5 35 41' fill='none' stroke='var(--td-orb-color)' stroke-width='2.2' stroke-linecap='round'/></svg>`,
  },
  {
    id: 'heart',
    name: '甜心爱心',
    svg: `<svg viewBox='0 0 64 64' class='td-orb-shape-svg'><path d='M32 56 C10 42 6 28 6 20 A14 14 0 0 1 32 16 A14 14 0 0 1 58 20 C58 28 54 42 32 56 Z' fill='var(--td-orb-bg)'/><circle cx='24' cy='27' r='2.5' fill='var(--td-orb-color)'/><circle cx='40' cy='27' r='2.5' fill='var(--td-orb-color)'/></svg>`,
  },
  {
    id: 'star',
    name: '闪耀星星',
    svg: `<svg viewBox='0 0 64 64' class='td-orb-shape-svg'><path d='M32 6 L39.8 22.2 L57.6 24.6 L44.6 37 L47.8 54.8 L32 46.2 L16.2 54.8 L19.4 37 L6.4 24.6 L24.2 22.2 Z' fill='var(--td-orb-bg)' stroke='var(--td-orb-bg)' stroke-width='3' stroke-linejoin='round'/><circle cx='26' cy='33' r='2.5' fill='var(--td-orb-color)'/><circle cx='38' cy='33' r='2.5' fill='var(--td-orb-color)'/></svg>`,
  },
  {
    id: 'paw',
    name: '肉垫猫爪',
    svg: `<svg viewBox='0 0 64 64' class='td-orb-shape-svg'><circle cx='16' cy='25' r='6.5' fill='var(--td-orb-bg)'/><circle cx='26.5' cy='15' r='6.5' fill='var(--td-orb-bg)'/><circle cx='39.5' cy='15' r='6.5' fill='var(--td-orb-bg)'/><circle cx='49' cy='25' r='6.5' fill='var(--td-orb-bg)'/><path d='M32 28 C41 28 49 36 47 45 C45 53 38 55 32 52 C26 55 19 53 17 45 C15 36 23 28 32 28 Z' fill='var(--td-orb-bg)'/></svg>`,
  },
  {
    id: 'ghost',
    name: '小幽灵',
    svg: `<svg viewBox='0 0 64 64' class='td-orb-shape-svg'><path d='M12 52 V28 A20 20 0 0 1 52 28 V52 L45 46 L38 52 L32 46 L26 52 L19 46 Z' fill='var(--td-orb-bg)'/><circle cx='25' cy='30' r='3' fill='var(--td-orb-color)'/><circle cx='39' cy='30' r='3' fill='var(--td-orb-color)'/></svg>`,
  },
];

const THEME_EDIT_FIELDS = [
  { key: '--td-accent', label: '主强调色' },
  { key: '--td-bg-solid', label: '弹窗背景色' },
  { key: '--td-surface', label: '卡片底色' },
  { key: '--td-text', label: '主文字色' },
  { key: '--td-text-muted', label: '次要文字色' },
  { key: '--td-border-strong', label: '边框颜色' },
];

function sanitizeThemeJsonInput(rawObj) {
  const src = rawObj?.theme && typeof rawObj.theme === 'object' ? rawObj.theme : rawObj;
  if (!src || typeof src !== 'object' || !src.vars || typeof src.vars !== 'object') return null;
  const allowed = [
    '--td-accent', '--td-accent-hover', '--td-accent-soft',
    '--td-single', '--td-single-soft',
    '--td-bg', '--td-bg-solid', '--td-surface', '--td-surface-hover',
    '--td-border', '--td-border-strong',
    '--td-text', '--td-text-muted', '--td-text-dim',
    '--td-switch-off', '--td-code-bg',
  ];
  const vars = {};
  allowed.forEach((k) => {
    const v = String(src.vars[k] || '').trim();
    if (v && !/[;{}<>]|url\s*\(/i.test(v)) vars[k] = v;
  });
  if (Object.keys(vars).length < 2) return null;
  return {
    id: `ct_${genId().slice(0, 8)}`,
    name: String(src.name || '导入主题').trim().slice(0, 18) || '导入主题',
    base: src.base === 'light' ? 'light' : 'dark',
    vars,
  };
}

const CONFIRM_OPT_META = {
  deleteData: {
    title: '删除数据与内容（高风险）',
    defaultOn: true,
    items: [
      '主面板：删除方案、删除分组（含清空分组选项）',
      '预设管理：删除预设、预设条目',
      '正则管理：删除全局/预设/角色卡正则',
      '世界书管理：删除世界书、世界书条目',
      '双栏对比缝合：删除单条或批量移除条目',
      '角色卡管理：删除角色卡（单删/批删）、历史对话、开场白、标签（单删/批删）',
      'User 人设管理：删除人设、人设参考模板',
      '收藏夹：删除收藏（单删/批删）、标签（单删/批删）、文件夹（单删/批删）、高亮与批注（单删/批删）、正文提取规则',
      '聊天笔记：删除笔记（单删/批删）、标签（单删/批删）、文件夹（单删/批删）',
      'API 管理：删除 API 配置、重置全部 API 密钥',
      '快照中心 / 存储管理：删除快照、批量删除存储项、后端日志文件（单天）',
      'AI 编辑 / 编辑器：删除 AI 指令模板、快捷插入模板、单条 localStorage 记录',
    ],
  },
  clearAndTrash: {
    title: '清空集合与重置（高风险）',
    defaultOn: true,
    items: [
      '设置：重置全部方案数据',
      '短别名管理：清空当前方案短别名',
      '存储管理：清空全部后端日志（总控台 / 酒馆扩展）',
      '存储管理：清空 MVU 加精记录 / AI 指令模板 / 快捷插入模板 / AI 编辑草稿 / 变量检测忽略记录',
      '存储管理：清理自动备份快照 / 孤儿载荷',
      '本地存储管理：一键清理建议项、清空回收站、彻底删除回收站批次',
    ],
  },
  discardDraft: {
    title: '丢弃草稿与关闭未保存（高风险）',
    defaultOn: true,
    items: [
      '预设 / 世界书 / 角色卡详情：关闭有未保存修改的编辑窗',
      '预设 / 世界书对比缝合：关闭未保存的缝合窗、丢弃缝合草稿',
      'AI 智能编辑 / 正则 AI / 人设 AI / MVU AI：关闭未写回的检视窗口、结果返回时切换未保存编辑',
      '角色卡编辑：带未保存修改跳转世界书管理',
      '单条目编辑器草稿横幅：丢弃未保存草稿',
      '设置：清除自定义悬浮球图标并恢复默认',
    ],
  },
  saveAndApply: {
    title: '保存、覆盖与恢复（中风险）',
    defaultOn: true,
    items: [
      '主面板条目编辑：保存更改确认',
      '预设管理 / 方案栏：切换预设或保存实时修改确认、保存预设详情确认、重复预设导入确认',
      '世界书管理：保存世界书详情确认、重复世界书导入确认',
      '双栏对比缝合：覆盖保存 A / B 侧确认、单条 Diff 覆盖确认',
      '快照中心：恢复快照（预设/世界书/聊天/收藏/笔记）、撤回上次恢复、局部恢复差异、覆盖快照',
      '存储管理 / 导入导出中心：迁移本地快照至后端、执行配置导入',
    ],
  },
  unbindAndRemove: {
    title: '解绑来源与移除关联（中风险）',
    defaultOn: false,
    items: [
      '主面板：从分组移除条目',
      '方案管理 / 方案绑定弹窗：解除方案来源预设绑定、全部不选（解绑）',
      '预设详情：移入未添加池',
      '角色卡编辑「基础」栏：移除已选的附加世界书',
    ],
  },
  clearCacheAndLogs: {
    title: '清空日志、缓存与忽略记录（中风险）',
    defaultOn: false,
    items: [
      '运行日志：清空总控台或酒馆/扩展日志显示缓冲',
      '变量初始化检测：全部取消忽略',
    ],
  },
  clearAiInputs: {
    title: '清空 AI 输入与勾选（低风险）',
    defaultOn: false,
    items: [
      'AI 智能编辑预设 / 世界书：清空修改/生成指令文本、已勾选待编辑条目',
      'AI 编辑（通用参考条目）：清空已选参考条目',
      'AI 编辑 / 生成 User 人设：清空人设指令文本',
    ],
  },
};

function drawOrbCropCanvas() {
  const previewLayerEl = uiCtx.getPreviewLayer();
  if (!previewLayerEl || state.previewCtx?.type !== 'orbCrop') return;
  const canvas = previewLayerEl.querySelector('#td-crop-canvas');
  const crop = state.previewCtx;
  if (!canvas || !crop.img) return;

  const size = 240;
  const ctx2d = canvas.getContext('2d');
  ctx2d.clearRect(0, 0, size, size);

  const img = crop.img;
  const baseScale = Math.max(size / (img.width || size), size / (img.height || size));
  const scale = baseScale * (crop.zoom || 1);
  const drawW = img.width * scale;
  const drawH = img.height * scale;
  const dx = (size - drawW) / 2 + (crop.offsetX || 0);
  const dy = (size - drawH) / 2 + (crop.offsetY || 0);

  ctx2d.drawImage(img, dx, dy, drawW, drawH);

  ctx2d.save();
  ctx2d.fillStyle = 'rgba(0, 0, 0, 0.45)';
  ctx2d.beginPath();
  ctx2d.rect(0, 0, size, size);
  ctx2d.arc(size / 2, size / 2, size / 2 - 8, 0, Math.PI * 2, true);
  ctx2d.fill('evenodd');
  ctx2d.strokeStyle = 'rgba(255, 255, 255, 0.88)';
  ctx2d.lineWidth = 2;
  ctx2d.beginPath();
  ctx2d.arc(size / 2, size / 2, size / 2 - 8, 0, Math.PI * 2);
  ctx2d.stroke();
  ctx2d.restore();
}

function exportCroppedOrbDataUrl(crop) {
  const outSize = 180;
  const stageSize = 240;
  const radiusRatio = (stageSize / 2 - 8) / (stageSize / 2);
  const canvas = document.createElement('canvas');
  canvas.width = outSize;
  canvas.height = outSize;
  const ctx2d = canvas.getContext('2d');

  ctx2d.beginPath();
  ctx2d.arc(outSize / 2, outSize / 2, outSize / 2, 0, Math.PI * 2);
  ctx2d.clip();

  const img = crop.img;
  const baseScale = Math.max(stageSize / (img.width || stageSize), stageSize / (img.height || stageSize));
  const scale = baseScale * (crop.zoom || 1);
  const factor = (outSize / stageSize) / radiusRatio;

  const drawW = img.width * scale * factor;
  const drawH = img.height * scale * factor;
  const dx = (outSize - drawW) / 2 + (crop.offsetX || 0) * factor;
  const dy = (outSize - drawH) / 2 + (crop.offsetY || 0) * factor;

  ctx2d.drawImage(img, dx, dy, drawW, drawH);
  try {
    const webp = canvas.toDataURL('image/webp', 0.9);
    return webp.startsWith('data:image/webp') ? webp : canvas.toDataURL('image/png');
  } catch (e) {
    logWarn('转换 WebP 头像失败，降级使用 PNG', e);
    return canvas.toDataURL('image/png');
  }
}

function bindOrbCropPointerEvents(previewLayerEl) {
  const stage = previewLayerEl?.querySelector('#td-crop-stage');
  if (!stage || stage.dataset.tdBound) return;
  stage.dataset.tdBound = '1';

  stage.addEventListener('pointerdown', (e) => {
    if (state.previewCtx?.type !== 'orbCrop') return;
    e.preventDefault();
    cropDrag = {
      x: e.clientX,
      y: e.clientY,
      ox: state.previewCtx.offsetX || 0,
      oy: state.previewCtx.offsetY || 0,
    };
    try { stage.setPointerCapture(e.pointerId); } catch (err) {}
  });
  stage.addEventListener('pointermove', (e) => {
    if (!cropDrag || state.previewCtx?.type !== 'orbCrop') return;
    state.previewCtx.offsetX = cropDrag.ox + (e.clientX - cropDrag.x);
    state.previewCtx.offsetY = cropDrag.oy + (e.clientY - cropDrag.y);
    drawOrbCropCanvas();
  });
  const endDrag = () => { cropDrag = null; };
  stage.addEventListener('pointerup', endDrag);
  stage.addEventListener('pointercancel', endDrag);
}

function loadOrbImageForCrop(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('读取图片失败'));
    reader.onload = () => {
      const rawUrl = String(reader.result || '');
      if (file.type === 'image/gif' && file.size <= 400 * 1024) {
        resolve({ isGif: true, rawUrl });
        return;
      }
      const img = new Image();
      img.onerror = () => reject(new Error('解析图片失败'));
      img.onload = () => resolve({ isGif: false, img });
      img.src = rawUrl;
    };
    reader.readAsDataURL(file);
  });
}

function syncSettingsBadges(modalLayerEl) {
  if (!modalLayerEl) return;
  const s = state.store.settings;
  const entryCount = (s.showOrb !== false ? 1 : 0)
    + (s.enableTopBarButton ? 1 : 0)
    + (s.enableExtButton ? 1 : 0);
  const entryEl = modalLayerEl.querySelector("[data-role='settings-entry-badge']");
  if (entryEl) entryEl.textContent = `已开 ${entryCount}/3`;

  const collapseEl = modalLayerEl.querySelector("[data-role='settings-collapse-badge']");
  if (collapseEl) {
    collapseEl.textContent = (s.collapseGroupActions !== false || s.collapseEntryActions !== false) ? '已开启' : '未开启';
  }

  const cOpts = Object.assign({}, DEFAULT_CONFIRM_OPTIONS, s.confirmOptions || {});
  const confirmOnCount = Object.keys(DEFAULT_CONFIRM_OPTIONS).filter((k) => !!cOpts[k]).length;
  const confirmEl = modalLayerEl.querySelector("[data-role='settings-confirm-badge']");
  if (confirmEl) {
    confirmEl.textContent = `已开 ${confirmOnCount}/${Object.keys(DEFAULT_CONFIRM_OPTIONS).length}`;
  }
}

function calcMovedFocusIndex(fromIndices, beforeIdx, listLen) {
  if (!listLen || listLen <= 0) return -1;
  const clampedBefore = Math.max(0, Math.min(listLen, Math.floor(beforeIdx)));
  const unique = Array.from(new Set(
    (Array.isArray(fromIndices) ? fromIndices : [])
      .map((i) => Number(i))
      .filter((i) => Number.isInteger(i) && i >= 0 && i < listLen),
  ));
  const removedBefore = unique.filter((i) => i < clampedBefore).length;
  return Math.max(0, Math.min(listLen - 1, clampedBefore - removedBefore));
}

function applyMoveTargetPick(sp, rawIdx) {
  const m = state.modal;
  const beforeIdx = Number(rawIdx);
  if (!m || Number.isNaN(beforeIdx)) return;

  if (sp.type === 'moveRegexTarget' && m.type === 'regexManager') {
    const focusIdx = calcMovedFocusIndex(sp.fromIndices, beforeIdx, m.regexes?.length || 0);
    if (movePromptsBatchBeforeIndex(m.regexes, sp.fromIndices, beforeIdx)) {
      m._pendingFocusIdx = focusIdx;
      state.selectPopup = null;
      renderSelectPopup();
      if (typeof sp.onAfterMove === 'function') sp.onAfterMove();
      else uiCtx.renderModal();
    } else {
      notify('info', '正则位置未发生变化');
      state.selectPopup = null;
      renderSelectPopup();
    }
    return;
  }

  if (sp.type === 'moveWbTarget' && m.type === 'worldbookDetail') {
    const focusIdx = calcMovedFocusIndex(sp.fromIndices, beforeIdx, m.entries?.length || 0);
    if (moveWorldbookEntriesBatchBeforeIndex(m.entries, sp.fromIndices, beforeIdx)) {
      m.dirty = true;
      m._pendingFocusIdx = focusIdx;
      notify('success', '已调整世界书条目顺序');
    } else {
      notify('info', '条目位置未发生变化');
    }
    state.selectPopup = null;
    renderSelectPopup();
    uiCtx.renderModal();
    return;
  }

  if (m.type !== 'presetDetail') return;
  if (sp.mode === 'insertFromUnused') {
    const prevLen = Array.isArray(m.data?.prompts) ? m.data.prompts.length : 0;
    const focusIdx = Math.max(0, Math.min(prevLen, Math.floor(beforeIdx)));
    const cnt = insertFromUnusedAt(m.data, sp.fromIndices, beforeIdx);
    if (cnt > 0) {
      m.dirty = true;
      m.tab = 'prompts';
      m.query = '';
      m._pendingFocusIdx = Math.min(focusIdx, m.data.prompts.length - 1);
      notify('success', `已将 ${cnt} 个条目加入主列表`);
    }
  } else {
    const list = m.data[sp.listName];
    const focusIdx = calcMovedFocusIndex(sp.fromIndices, beforeIdx, list?.length || 0);
    if (movePromptsBatchBeforeIndex(list, sp.fromIndices, beforeIdx)) {
      m.dirty = true;
      m._pendingFocusIdx = focusIdx;
      notify('success', '已调整条目顺序');
    } else {
      notify('info', '条目位置未发生变化');
    }
  }
  state.selectPopup = null;
  renderSelectPopup();
  uiCtx.renderModal();
}

export function renderSelectPopup() {
  const layer = uiCtx.getSelectLayer();
  if (!layer) return;
  const sp = state.selectPopup;
  if (!sp || (!state.panelOpen && !state.liteOpen && sp.type !== 'apiMonitorDetail' && sp.type !== 'companionMemory' && sp.type !== 'companionLines')) {
    layer.classList.remove('is-open');
    layer.innerHTML = '';
    return;
  }
  layer.classList.add('is-open');

  const modules = uiCtx.getModules ? uiCtx.getModules() : [];
  for (let i = 0; i < modules.length; i++) {
    const mod = modules[i];
    if (mod && typeof mod.renderSelectPopup === 'function' && mod.renderSelectPopup(sp, layer)) {
      return;
    }
  }

  if (sp.type === 'confirmOptDetail') {
    const meta = CONFIRM_OPT_META[sp.key];
    if (!meta) return;
    const isOn = state.store?.settings?.confirmOptions?.[sp.key] ?? meta.defaultOn;
    const listHtml = meta.items.map((txt) => `<li style='font-size:12.5px;line-height:1.55;color:var(--td-text);'>${escapeHtml(txt)}</li>`).join('');
    layer.innerHTML = `
      <div class='td-modal td-modal-sm'>
        <div class='td-modal-head'>
          <div class='td-modal-title'>${ICONS.help} ${escapeHtml(meta.title)}</div>
          <button type='button' class='td-icon-btn' data-action='close-select-popup'>${ICONS.close}</button>
        </div>
        <div class='td-modal-body' style='gap:9px;'>
          <div style='display:flex;align-items:center;gap:6px;flex-wrap:wrap;'>
            <span class='td-mode-tag ${isOn ? 'ok' : 'is-ignored'}'>当前：${isOn ? '已开启' : '已关闭'}</span>
            <span class='td-src-badge'>默认：${meta.defaultOn ? '开启' : '关闭'}</span>
          </div>
          <div class='td-help-sec'>
            <div class='td-help-sec-title'>受影响的功能（共 ${meta.items.length} 项）</div>
            <ul class='td-help-list'>${listHtml}</ul>
          </div>
        </div>
        <div class='td-modal-foot'>
          <button type='button' class='td-btn primary' data-action='close-select-popup'>知道了</button>
        </div>
      </div>`;
    uiCtx.syncOverlayBounds();
    return;
  }

  if (sp.type === 'aiItemPreview') {
    const metaTags = (sp.metas || []).filter(Boolean)
      .map((t) => `<span class='td-meta-tag'>${escapeHtml(t)}</span>`)
      .join('');
    layer.innerHTML = `
      <div class='td-modal td-modal-tall'>
        <div class='td-modal-head'>
          <div class='td-modal-title'>内容预览 · ${escapeHtml(sp.title || '')}</div>
          <button class='td-icon-btn' data-action='close-select-popup'>${ICONS.close}</button>
        </div>
        <div class='td-modal-body'>
          ${metaTags ? `<div class='td-preview-meta'>${metaTags}</div>` : ''}
          <div class='td-field' style='flex:1;display:flex;flex-direction:column;'>
            <label class='td-label'>条目正文内容</label>
            <textarea class='td-textarea td-scroll' readonly style='flex:1;min-height:240px;'>${escapeHtml(sp.content || '')}</textarea>
          </div>
        </div>
        <div class='td-modal-foot'>
          <button class='td-btn primary' data-action='close-select-popup'>关闭</button>
        </div>
      </div>`;
    uiCtx.syncOverlayBounds();
    return;
  }

  if (sp.type === 'tdToastTheme' || sp.type === 'nativeToastTheme') {
    const isNative = sp.type === 'nativeToastTheme';
    const opts = isNative ? NATIVE_TOAST_THEME_OPTIONS : TOAST_THEME_OPTIONS;
    const curVal = isNative
      ? (state.store.settings.nativeToastTheme || 'glass')
      : (state.store.settings.tdToastTheme || 'panel');
    const itemsHtml = opts.map((o) => `
      <button type='button' class='td-select-option ${o.id === curVal ? 'active' : ''}' data-action='select-popup-pick' data-value='${escapeHtml(o.id)}'>
        <span class='td-select-option-left'>
          <span class='td-swatch' style='background:${escapeHtml(o.swatch)};'></span>
          <span style='min-width:0;display:flex;flex-direction:column;gap:2px;'>
            <span class='td-select-option-name'>${escapeHtml(o.name)}</span>
            <span style='font-size:11px;color:var(--td-text-muted);'>${escapeHtml(o.desc || '')}</span>
          </span>
        </span>
        ${o.id === curVal ? "<span class='td-mode-tag multi'>当前</span>" : ''}
      </button>`).join('');

    layer.innerHTML = `
      <div class='td-modal td-modal-sm'>
        <div class='td-modal-head'><div class='td-modal-title'>${isNative ? '选择酒馆通知主题' : '选择插件通知主题'}</div><button class='td-icon-btn' data-action='close-select-popup'>${ICONS.close}</button></div>
        <div class='td-modal-body'><div class='td-select-list td-scroll' style='max-height:380px;overflow-y:auto;'>${itemsHtml}</div></div>
      </div>`;
    uiCtx.syncOverlayBounds();
    return;
  }

  if (sp.type === 'nativeToastPosition') {
    const curVal = state.store.settings.nativeToastPosition || 'top-right';
    const itemsHtml = NATIVE_TOAST_POS_OPTIONS.map((o) => `
      <button type='button' class='td-select-option ${o.id === curVal ? 'active' : ''}' data-action='select-popup-pick' data-value='${escapeHtml(o.id)}'>
        <span class='td-select-option-left'><span class='td-select-option-name'>${escapeHtml(o.name)}</span></span>
        ${o.id === curVal ? "<span class='td-mode-tag multi'>当前</span>" : ''}
      </button>`).join('');

    layer.innerHTML = `
      <div class='td-modal td-modal-sm'>
        <div class='td-modal-head'><div class='td-modal-title'>选择酒馆通知显示位置</div><button class='td-icon-btn' data-action='close-select-popup'>${ICONS.close}</button></div>
        <div class='td-modal-body'><div class='td-select-list'>${itemsHtml}</div></div>
      </div>`;
    uiCtx.syncOverlayBounds();
    return;
  }

  if (sp.type === 'customThemeEdit') {
    const t = (state.store.settings.customThemes || []).find((x) => x && x.id === sp.themeId);
    if (!t) return;
    const fieldsHtml = THEME_EDIT_FIELDS.map((f) => {
      const val = String(t.vars?.[f.key] || '');
      const hex = /^#[0-9a-fA-F]{6}$/.test(val) ? val : '#6366f1';
      return `
        <div class='td-field' style='gap:3px;'>
          <label class='td-label' style='font-size:11.5px;'>${escapeHtml(f.label)} (${escapeHtml(f.key)})</label>
          <div style='display:flex;align-items:center;gap:6px;'>
            <input type='color' class='td-color-native' data-ct-native='${escapeHtml(f.key)}' value='${escapeHtml(hex)}' style='width:30px;height:30px;' />
            <input type='text' class='td-input' data-ct-var='${escapeHtml(f.key)}' value='${escapeHtml(val)}' style='flex:1;height:32px;font-size:12px;font-family:ui-monospace,monospace;' />
          </div>
        </div>`;
    }).join('');
    layer.innerHTML = `
      <div class='td-modal td-modal-sm'>
        <div class='td-modal-head'>
          <div class='td-modal-title'>微调主题 · ${escapeHtml(t.name)}</div>
          <button type='button' class='td-icon-btn' data-action='close-select-popup'>${ICONS.close}</button>
        </div>
        <div class='td-modal-body' style='gap:8px;'>
          <div class='td-form-grid'>
            <div class='td-field'><label class='td-label'>主题名称</label><input class='td-input' id='td-ct-edit-name' type='text' value='${escapeHtml(t.name)}' style='height:34px;' /></div>
            <div class='td-field'><label class='td-label'>底色基准</label><select class='td-select' id='td-ct-edit-base' style='height:34px;'><option value='dark' ${t.base !== 'light' ? 'selected' : ''}>深色基准</option><option value='light' ${t.base === 'light' ? 'selected' : ''}>浅色基准</option></select></div>
          </div>
          ${fieldsHtml}
        </div>
        <div class='td-modal-foot'>
          <button type='button' class='td-btn' data-action='open-select-popup' data-select-type='theme'>返回</button>
          <button type='button' class='td-btn primary' data-action='save-custom-theme-edit' data-id='${escapeHtml(t.id)}'>${ICONS.save} 保存并应用</button>
        </div>
      </div>`;
    uiCtx.syncOverlayBounds();
    return;
  }

  if (sp.type === 'theme') {
    const curVal = state.store.settings.theme || 'dark';
    const customThemes = Array.isArray(state.store.settings.customThemes) ? state.store.settings.customThemes : [];
    const customHtml = customThemes.map((t) => `
      <div style='display:flex;gap:4px;align-items:center;'>
        <button type='button' class='td-select-option ${t.id === curVal ? 'active' : ''}' data-action='select-popup-pick' data-value='${escapeHtml(t.id)}' style='flex:1;min-width:0;'>
          <span class='td-select-option-left'><span class='td-swatch' style='background:${escapeHtml(t.vars?.['--td-accent'] || '#6366f1')};'></span><span class='td-select-option-name'>${escapeHtml(t.name || '自定义主题')}</span></span>
          <span class='td-mode-tag ${t.id === curVal ? 'multi' : 'ok'}'>${t.id === curVal ? '当前' : '自定义'}</span>
        </button>
        <button type='button' class='td-btn sm icon-only' data-action='edit-custom-theme' data-id='${escapeHtml(t.id)}' title='微调主题颜色'>${ICONS.edit}</button>
        <button type='button' class='td-btn sm icon-only' data-action='export-custom-theme' data-id='${escapeHtml(t.id)}' title='复制主题 JSON 分享'>${ICONS.copy}</button>
        <button type='button' class='td-btn sm icon-only danger' data-action='delete-custom-theme' data-id='${escapeHtml(t.id)}' title='删除自定义主题'>${ICONS.trash}</button>
      </div>`).join('');
    const itemsHtml = THEME_OPTIONS.map((o) => `
      <button type='button' class='td-select-option ${o.id === curVal ? 'active' : ''}' data-action='select-popup-pick' data-value='${escapeHtml(o.id)}'>
        <span class='td-select-option-left'><span class='td-swatch' style='background:${escapeHtml(o.swatch)};'></span><span class='td-select-option-name'>${escapeHtml(o.name)}</span></span>
        ${o.id === curVal ? "<span class='td-mode-tag multi'>当前</span>" : ''}
      </button>`).join('');

    layer.innerHTML = `
      <div class='td-modal td-modal-sm'>
        <div class='td-modal-head'><div class='td-modal-title'>选择界面主题</div><button class='td-icon-btn' data-action='close-select-popup'>${ICONS.close}</button></div>
        <div class='td-modal-body' style='gap:8px;'>
          <div class='td-dual-btn-row'>
            <button type='button' class='td-btn sm primary' data-action='comp-gen-theme'>${ICONS.sparkles} 助手生成主题</button>
            <button type='button' class='td-btn sm' data-action='import-custom-theme'>${ICONS.upload} 导入主题 JSON</button>
          </div>
          <div class='td-select-list td-scroll' style='max-height:360px;overflow-y:auto;'>${customHtml}${itemsHtml}</div>
        </div>
      </div>`;
    uiCtx.syncOverlayBounds();
    return;
  }

  if (sp.type === 'orbStyle') {
    const curVal = state.store.settings.orbStyle || 'indigo';
    const curShape = state.store.settings.orbShape || 'circle';
    const customOrbs = Array.isArray(state.store.settings.customOrbStyles) ? state.store.settings.customOrbStyles : [];
    const customShapes = Array.isArray(state.store.settings.customOrbShapes) ? state.store.settings.customOrbShapes : [];
    const isPreset = ORB_STYLE_OPTIONS.some((o) => o.id === curVal);
    const isCustomOrb = customOrbs.some((o) => o.id === curVal);
    const customVal = (isPreset || isCustomOrb) ? '' : curVal;
    const nativeVal = /^#[0-9a-fA-F]{6}$/.test(customVal) ? customVal : '#6366f1';

    const shapeChipsHtml = [
      ...ORB_SHAPE_OPTIONS.map((sh) => `<button type='button' class='td-chip sm ${sh.id === curShape ? 'active' : ''}' data-action='pick-orb-shape' data-shape='${escapeHtml(sh.id)}'>${escapeHtml(sh.name)}</button>`),
      ...customShapes.map((sh) => `
        <span class='td-qi-tpl-chip'>
          <button type='button' class='td-qi-tpl-btn' data-action='pick-orb-shape' data-shape='${escapeHtml(sh.id)}'>${sh.id === curShape ? '✓ ' : ''}${escapeHtml(sh.name)}</button>
          <button type='button' class='td-qi-tpl-del' data-action='delete-custom-orb-shape' data-id='${escapeHtml(sh.id)}' title='删除形象'>×</button>
        </span>`),
    ].join('');

    const customHtml = customOrbs.map((o) => `
      <div style='display:flex;gap:5px;align-items:center;'>
        <button type='button' class='td-select-option ${o.id === curVal ? 'active' : ''}' data-action='select-popup-pick' data-value='${escapeHtml(o.id)}' style='flex:1;min-width:0;'>
          <span class='td-select-option-left'><span class='td-swatch' style='background:${escapeHtml(o.bg || '#6366f1')};'></span><span class='td-select-option-name'>${escapeHtml(o.name || '自定义悬浮球')}</span></span>
          <span class='td-mode-tag ${o.id === curVal ? 'multi' : 'ok'}'>${o.id === curVal ? '当前' : 'AI生成'}</span>
        </button>
        <button type='button' class='td-btn sm icon-only danger' data-action='delete-custom-orb' data-id='${escapeHtml(o.id)}' title='删除自定义样式'>${ICONS.trash}</button>
      </div>`).join('');
    const itemsHtml = ORB_STYLE_OPTIONS.map((o) => `
      <button type='button' class='td-select-option ${o.id === curVal ? 'active' : ''}' data-action='select-popup-pick' data-value='${escapeHtml(o.id)}'>
        <span class='td-select-option-left'><span class='td-swatch' style='background:${escapeHtml(o.swatch)};'></span><span class='td-select-option-name'>${escapeHtml(o.name)}</span></span>
        ${o.id === curVal ? "<span class='td-mode-tag multi'>当前</span>" : ''}
      </button>`).join('');

    layer.innerHTML = `
      <div class='td-modal td-modal-sm'>
        <div class='td-modal-head'><div class='td-modal-title'>悬浮球颜色与可爱形象</div><button class='td-icon-btn' data-action='close-select-popup'>${ICONS.close}</button></div>
        <div class='td-modal-body' style='gap:8px;'>
          <div class='td-dual-btn-row'>
            <button type='button' class='td-btn sm primary' data-action='comp-gen-orb'>${ICONS.sparkles} 生成配色样式</button>
            <button type='button' class='td-btn sm primary' data-action='comp-gen-orb-shape'>${ICONS.sparkles} 生成可爱形象</button>
          </div>
          <div class='td-field' style='padding:8px 10px;border-radius:11px;background:var(--td-surface);border:1px solid var(--td-border-strong);gap:6px;'>
            <label class='td-label' style='margin:0;'>可爱形象（无自定义图片时生效）</label>
            <div style='display:flex;flex-wrap:wrap;gap:5px;'>${shapeChipsHtml}</div>
          </div>
          <div class='td-field' style='padding:10px;border-radius:11px;background:var(--td-surface);border:1px solid var(--td-border-strong);'>
            <label class='td-label'>自定义颜色（支持粘贴 #RRGGBB / rgb(...) / 颜色名）</label>
            <div style='display:flex;align-items:center;gap:6px;'>
              <input type='color' class='td-color-native' id='td-sp-color-native' value='${escapeHtml(nativeVal)}' />
              <input type='text' class='td-input' id='td-sp-color-input' placeholder='粘贴颜色值，留空恢复默认' value='${escapeHtml(customVal)}' style='flex:1;font-family:ui-monospace,monospace;font-size:13.5px;' />
              <button type='button' class='td-btn primary' data-action='select-popup-apply-color'>应用</button>
            </div>
          </div>
          <div class='td-select-list td-scroll' style='max-height:240px;overflow-y:auto;'>${customHtml}${itemsHtml}</div>
        </div>
      </div>`;
    uiCtx.syncOverlayBounds();
    return;
  }

  if (sp.type === 'topBarPosition') {
    const opts = getTopBarPositionOptions();
    const curVal = state.store.settings.topBarPosition || 'after_extensions';
    const itemsHtml = opts.map((o) => `
      <button type='button' class='td-select-option ${o.id === curVal ? 'active' : ''}' data-action='select-popup-pick' data-value='${escapeHtml(o.id)}'>
        <span class='td-select-option-left'><span class='td-select-option-name'>${escapeHtml(o.name)}</span></span>
        ${o.id === curVal ? "<span class='td-mode-tag multi'>当前</span>" : ''}
      </button>`).join('');

    layer.innerHTML = `
      <div class='td-modal td-modal-sm'>
        <div class='td-modal-head'><div class='td-modal-title'>选择顶部栏嵌入位置</div><button class='td-icon-btn' data-action='close-select-popup'>${ICONS.close}</button></div>
        <div class='td-modal-body'><div class='td-select-list td-scroll' style='max-height:360px;overflow-y:auto;'>${itemsHtml}</div></div>
      </div>`;
    uiCtx.syncOverlayBounds();
    return;
  }

  if ((sp.type === 'movePromptTarget' && state.modal?.type === 'presetDetail')
    || (sp.type === 'moveWbTarget' && state.modal?.type === 'worldbookDetail')
    || (sp.type === 'moveRegexTarget' && state.modal?.type === 'regexManager')) {
    const isWb = sp.type === 'moveWbTarget';
    const isRm = sp.type === 'moveRegexTarget';
    const isInsert = !isWb && !isRm && sp.mode === 'insertFromUnused';
    const sourceList = isWb
      ? (state.modal.entries || [])
      : (isRm
        ? (state.modal.regexes || [])
        : (isInsert
          ? (state.modal.data.prompts_unused || [])
          : (state.modal.data[sp.listName] || [])));
    const targetList = isWb
      ? (state.modal.entries || [])
      : (isRm
        ? (state.modal.regexes || [])
        : (isInsert
          ? (state.modal.data.prompts || [])
          : (state.modal.data[sp.listName] || [])));
    const fromSet = new Set(sp.fromIndices || []);
    const itemLabel = (item) => isWb ? (item.name || `条目 #${item.uid}`) : (item.script_name || item.name || item.id);
    const unitWord = isRm ? '正则' : '条目';

    if (sp.batchSelect) {
      const selRowsHtml = sourceList.map((item, idx) => {
        const chk = fromSet.has(idx);
        return `
          <div class='td-picker-row ${chk ? 'checked' : ''}' style='min-height:38px;padding:6px 10px;'>
            <div class='td-picker-left'>
              <input type='checkbox' class='td-checkbox' data-action='move-batch-check' data-idx='${idx}' ${chk ? 'checked' : ''} />
              <span class='td-idx-badge'>#${idx + 1}</span>
              <span class='td-item-name' style='font-size:12.5px;' title='${escapeHtml(itemLabel(item))}'>${escapeHtml(itemLabel(item))}</span>
            </div>
          </div>`;
      }).join('');

      layer.innerHTML = `
        <div class='td-modal td-modal-sm'>
          <div class='td-modal-head'>
            <div class='td-modal-title'>批量移动 · 勾选要移动的${unitWord}</div>
            <div class='td-modal-head-actions'>
              <button type='button' class='td-btn xs' data-action='move-toggle-batch'>返回单条</button>
              <button type='button' class='td-icon-btn' data-action='close-select-popup'>${ICONS.close}</button>
            </div>
          </div>
          <div class='td-modal-body'>
            <div style='display:flex;align-items:center;gap:5px;flex-wrap:wrap;'>
              <span class='td-mode-tag multi' data-role='move-batch-count'>已选 ${fromSet.size}</span>
              <button type='button' class='td-chip sm' data-action='move-batch-all'>全选 (${sourceList.length})</button>
              <button type='button' class='td-chip sm' data-action='move-batch-none'>清空</button>
            </div>
            <div class='td-select-list td-scroll' style='max-height:320px;overflow-y:auto;'>
              ${selRowsHtml || `<div class='td-group-empty'>暂无可选${unitWord}</div>`}
            </div>
          </div>
          <div class='td-modal-foot'>
            <button type='button' class='td-btn' data-action='close-select-popup'>取消</button>
            <button type='button' class='td-btn primary' data-action='move-batch-next' data-role='move-batch-next-btn' ${fromSet.size === 0 ? 'disabled' : ''}>选择目标位置 (${fromSet.size})</button>
          </div>
        </div>`;
      uiCtx.syncOverlayBounds();
      return;
    }

    const title = isInsert
      ? `加入主列表（${fromSet.size} 项）· 选择插入位置`
      : (fromSet.size > 1 ? `批量移动 ${fromSet.size} 个${unitWord}` : `移动 #${(sp.fromIndices?.[0] ?? 0) + 1} ${unitWord}`);

    const itemsHtml = targetList.map((item, idx) => {
      const isSelf = !isInsert && fromSet.has(idx);
      const label = itemLabel(item);
      return `
        <button type='button' class='td-select-option ${isSelf ? 'active' : ''}' data-action='select-popup-pick' data-value='${idx + 1}'>
          <span class='td-select-option-left'>
            <span class='td-idx-badge'>#${idx + 1}</span>
            <span class='td-select-option-name'>放在「${escapeHtml(label)}」之后</span>
          </span>
          ${isSelf ? "<span class='td-mode-tag single'>已选</span>" : ''}
        </button>`;
    }).join('');

    layer.innerHTML = `
      <div class='td-modal td-modal-sm'>
        <div class='td-modal-head'>
          <div class='td-modal-title'>${escapeHtml(title)}</div>
          <div class='td-modal-head-actions'>
            <button type='button' class='td-btn xs ${fromSet.size > 1 ? 'warn' : 'primary'}' data-action='move-toggle-batch' title='切换为多选批量移动'>${fromSet.size > 1 ? `重选 (${fromSet.size})` : '批量移动'}</button>
            <button type='button' class='td-icon-btn' data-action='close-select-popup'>${ICONS.close}</button>
          </div>
        </div>
        <div class='td-modal-body'>
          <div style='display:grid;grid-template-columns:1fr 1fr;gap:6px;'>
            <button type='button' class='td-btn primary' data-action='select-popup-pick' data-value='0'>移到最头部 (#1前)</button>
            <button type='button' class='td-btn primary' data-action='select-popup-pick' data-value='${targetList.length}'>移到最尾部 (末尾)</button>
          </div>
          <div style='display:flex;gap:6px;align-items:center;'>
            <input type='number' class='td-input' id='td-move-idx-input' min='1' max='${Math.max(1, targetList.length)}' placeholder='输入目标序号 (1-${Math.max(1, targetList.length)})' style='flex:1;height:34px;font-size:13.5px;' />
            <button type='button' class='td-btn sm' data-action='move-by-number'>移到此序号后</button>
          </div>
          <div class='td-select-list td-scroll' style='max-height:300px;overflow-y:auto;'>
            ${itemsHtml || "<div class='td-group-empty'>主列表暂无条目</div>"}
          </div>
        </div>
      </div>`;
    uiCtx.syncOverlayBounds();
    return;
  }

  if (sp.type === 'groupTextColor' || sp.type === 'entryTextColor') {
    const isGroup = sp.type === 'groupTextColor';
    const curColor = isGroup ? (state.store.settings.groupTextColor || '') : (state.store.settings.entryTextColor || '');
    const title = isGroup ? '选择分组文字颜色' : '选择条目文字颜色';
    const nativeVal = /^#[0-9a-fA-F]{6}$/.test(curColor) ? curColor : '#6366f1';

    const itemsHtml = TEXT_COLOR_PRESETS.map((c) => {
      const active = curColor.toLowerCase() === c.value.toLowerCase();
      return `
        <button type='button' class='td-select-option ${active ? 'active' : ''}' data-action='select-popup-pick' data-value='${escapeHtml(c.value)}'>
          <span class='td-select-option-left'><span class='td-swatch' style='background:${escapeHtml(c.value || 'var(--td-text)')};'></span><span class='td-select-option-name'>${escapeHtml(c.name)}</span></span>
          <span class='td-select-option-code'>${escapeHtml(c.value || '跟随主题')}</span>
        </button>`;
    }).join('');

    layer.innerHTML = `
      <div class='td-modal td-modal-sm'>
        <div class='td-modal-head'><div class='td-modal-title'>${title}</div><button class='td-icon-btn' data-action='close-select-popup'>${ICONS.close}</button></div>
        <div class='td-modal-body'>
          <div class='td-field' style='padding:10px;border-radius:11px;background:var(--td-surface);border:1px solid var(--td-border-strong);'>
            <label class='td-label'>自定义颜色（支持粘贴 #RRGGBB / rgb(...) / 颜色名）</label>
            <div style='display:flex;align-items:center;gap:6px;'>
              <input type='color' class='td-color-native' id='td-sp-color-native' value='${escapeHtml(nativeVal)}' />
              <input type='text' class='td-input' id='td-sp-color-input' placeholder='粘贴颜色值，留空恢复默认' value='${escapeHtml(curColor)}' style='flex:1;font-family:ui-monospace,monospace;font-size:13.5px;' />
              <button type='button' class='td-btn primary' data-action='select-popup-apply-color'>应用</button>
            </div>
          </div>
          <div class='td-select-list td-scroll' style='max-height:310px;overflow-y:auto;'>${itemsHtml}</div>
        </div>
      </div>`;
    uiCtx.syncOverlayBounds();
  }
}

export const settingsUiModule = {
  renderModal(m, modalLayerEl) {
    if (m.type !== 'settings') return false;
    const prevScroll = modalLayerEl.querySelector('.td-modal-body')?.scrollTop || 0;
    const s = state.store.settings;
    const customThemeHit = (Array.isArray(s.customThemes) ? s.customThemes : []).find((t) => t && t.id === s.theme);
    const themeObj = customThemeHit
      ? { name: `${customThemeHit.name} (AI)`, swatch: customThemeHit.vars?.['--td-accent'] || '#6366f1' }
      : (THEME_OPTIONS.find((t) => t.id === (s.theme || 'dark')) || THEME_OPTIONS[0]);
    const orbStyleVal = s.orbStyle || 'indigo';
    const orbStylePreset = ORB_STYLE_OPTIONS.find((o) => o.id === orbStyleVal);
    const customOrbHit = (Array.isArray(s.customOrbStyles) ? s.customOrbStyles : []).find((o) => o && o.id === orbStyleVal);
    const orbSwatch = orbStylePreset ? orbStylePreset.swatch : (customOrbHit ? customOrbHit.bg : orbStyleVal);
    const orbStyleLabel = orbStylePreset ? orbStylePreset.name : (customOrbHit ? `${customOrbHit.name} (AI)` : `自定义 (${orbStyleVal})`);
    const topPosOpts = getTopBarPositionOptions();
    const topPosName = (topPosOpts.find((o) => o.id === (s.topBarPosition || 'after_extensions')) || topPosOpts[0]).name;
    const gColor = s.groupTextColor || '';
    const eColor = s.entryTextColor || '';
    const orbImg = s.orbImage || '';
    const orbFit = s.orbImageFit === 'contain' ? 'contain' : 'cover';
    const opacity = s.orbOpacity ?? 0.96, orbSize = getOrbSize();
    const unlockOrb = !!s.unlockOrbSliders;
    const showOrb = s.showOrb !== false, enableExt = !!s.enableExtButton, enableTopBar = !!s.enableTopBarButton;
    const enablePanelDrag = !!s.enablePanelDrag;
    const enableDrag = !!s.enableDragSort;
    const collapseGrp = s.collapseGroupActions !== false, grpCfg = s.collapsedGroupItems || {};
    const collapseEntry = s.collapseEntryActions !== false, entryCfg = s.collapsedEntryItems || {};

    const vp = uiCtx.getViewportRect();
    const curPanelSize = uiCtx.getPanelSize();
    const defPanelSize = uiCtx.getDefaultPanelSize();
    const maxW = Math.max(280, Math.round(vp.w - 8));
    const maxH = Math.max(280, Math.round(vp.h - 8));
    const liteMaxW = Math.max(200, Math.round(vp.w - 16));
    const liteMaxH = Math.max(160, Math.round(vp.h - 16));

    const entryCount = (showOrb ? 1 : 0) + (enableTopBar ? 1 : 0) + (enableExt ? 1 : 0);
    const confirmOpts = Object.assign({}, DEFAULT_CONFIRM_OPTIONS, s.confirmOptions || {});
    const confirmKeys = Object.keys(DEFAULT_CONFIRM_OPTIONS);
    const confirmOnCount = confirmKeys.filter((k) => !!confirmOpts[k]).length;

    modalLayerEl.innerHTML = `
      <div class='td-modal td-modal-tall'>
        <div class='td-modal-head'><div class='td-modal-title'>设置 · ${APP_NAME} (${APP_CN}) ${APP_VERSION}</div><div class='td-modal-head-actions'><button class='td-icon-btn' data-action='open-help' data-help-key='settings' title='功能说明'>${ICONS.help}</button><button class='td-icon-btn' data-action='close-modal'>${ICONS.close}</button></div></div>
        <div class='td-modal-body' style='overflow-anchor:none;'>
          <details class='td-storage-card td-storage-module' ${m.secAppearanceOpen ? 'open' : ''}>
            <summary class='td-storage-card-head td-storage-module-head' data-action='settings-toggle-sec' data-sec='secAppearanceOpen'>
              <span class='td-storage-module-title'>外观与文字颜色</span>
              <span class='td-mode-tag multi'>${escapeHtml(themeObj.name)}</span>
            </summary>
            <div class='td-storage-module-body'>
              <div class='td-setting-row'><div style='display:flex;align-items:center;gap:10px;'><span class='td-swatch' style='background:${themeObj.swatch};'></span><div><div class='td-setting-title'>界面主题</div><div class='td-setting-desc'>当前：${escapeHtml(themeObj.name)}</div></div></div><button type='button' class='td-btn sm' data-action='open-select-popup' data-select-type='theme'>选择</button></div>
              <div class='td-setting-row'><div style='display:flex;align-items:center;gap:10px;'><span class='td-swatch' style='background:${escapeHtml(orbSwatch)};'></span><div><div class='td-setting-title'>悬浮球颜色样式</div><div class='td-setting-desc'>当前：${escapeHtml(orbStyleLabel)}</div></div></div><button type='button' class='td-btn sm' data-action='open-select-popup' data-select-type='orbStyle'>选择</button></div>
              <div class='td-setting-row'><div style='display:flex;align-items:center;gap:10px;'><span class='td-swatch' style='background:${escapeHtml(gColor || 'var(--td-text)')};'></span><div><div class='td-setting-title'>分组文字颜色</div><div class='td-setting-desc'>当前：${escapeHtml(gColor || '跟随主题默认')}</div></div></div><button type='button' class='td-btn sm' data-action='open-select-popup' data-select-type='groupTextColor'>选择</button></div>
              <div class='td-setting-row'><div style='display:flex;align-items:center;gap:10px;'><span class='td-swatch' style='background:${escapeHtml(eColor || 'var(--td-text)')};'></span><div><div class='td-setting-title'>条目文字颜色</div><div class='td-setting-desc'>当前：${escapeHtml(eColor || '跟随主题默认')}</div></div></div><button type='button' class='td-btn sm' data-action='open-select-popup' data-select-type='entryTextColor'>选择</button></div>
            </div>
          </details>

          <details class='td-storage-card td-storage-module' ${m.secOrbIconOpen ? 'open' : ''}>
            <summary class='td-storage-card-head td-storage-module-head' data-action='settings-toggle-sec' data-sec='secOrbIconOpen'>
              <span class='td-storage-module-title'>悬浮球图标</span>
              <span class='td-src-badge'>${orbImg ? '自定义' : '默认'}</span>
            </summary>
            <div class='td-storage-module-body'>
              <div class='td-setting-row'>
                <div style='display:flex;align-items:center;gap:10px;min-width:0;flex:1;'>
                  <div class='td-orb-preview-box'>${orbImg ? `<img class='td-orb-img ${orbFit === 'contain' ? 'fit-contain' : 'fit-cover'}' src='${escapeHtml(orbImg)}' />` : ICONS.deck}</div>
                  <div class='td-setting-title'>${orbImg ? '自定义图标' : '默认图标'}</div>
                </div>
                <div style='display:flex;gap:5px;flex-wrap:wrap;flex-shrink:0;'>
                  <button type='button' class='td-btn sm' data-action='trigger-orb-upload'>${ICONS.upload} 上传并裁剪</button>
                  <input type='file' id='td-orb-img-input' accept='image/*' style='display:none;' />
                  ${orbImg ? `<button type='button' class='td-btn sm danger' data-action='clear-orb-image'>恢复</button>` : ''}
                </div>
              </div>
            </div>
          </details>

          <details class='td-storage-card td-storage-module' ${m.secEntryOpen ? 'open' : ''}>
            <summary class='td-storage-card-head td-storage-module-head' data-action='settings-toggle-sec' data-sec='secEntryOpen'>
              <span class='td-storage-module-title'>触发入口设置</span>
              <span class='td-src-badge' data-role='settings-entry-badge'>已开 ${entryCount}/3</span>
            </summary>
            <div class='td-storage-module-body'>
              <div class='td-setting-row'><div><div class='td-setting-title'>悬浮球入口</div><div class='td-setting-desc'>无操作自动缩小变淡</div></div><button type='button' class='td-switch ${showOrb ? 'on' : ''}' data-action='toggle-entry-switch' data-key='showOrb'></button></div>
              <div class='td-setting-row' data-role='orb-auto-edge-row' style='display:${showOrb ? 'flex' : 'none'};'><div><div class='td-setting-title'>悬浮球自动贴边</div><div class='td-setting-desc'>开启后闲置时向屏幕边缘缩入并逆时针旋转 90° 探出头像；关闭后仅原地缩小变淡</div></div><button type='button' class='td-switch ${s.orbAutoEdge !== false ? 'on' : ''}' data-action='toggle-orb-auto-edge'></button></div>
              <div class='td-setting-row'><div><div class='td-setting-title'>轻量模式（悬浮球快捷开关）</div><div class='td-setting-desc'>开启后点击悬浮球弹出跟随移动的极简开关浮窗（仅分组与条目开关；顶部栏/魔法棒仍打开完整版）</div></div><button type='button' class='td-switch ${s.liteMode ? 'on' : ''}' data-action='toggle-lite-mode'></button></div>
              <div class='td-size-box' data-role='lite-size-row' style='display:${s.liteMode ? 'flex' : 'none'};'>
                <div class='td-size-box-head'>
                  <span class='td-setting-title'>轻量面板自定义尺寸 (px)</span>
                  <button type='button' class='td-chip' data-action='apply-lite-preset-default'>恢复自动</button>
                </div>
                <div class='td-size-inputs'>
                  <div class='td-size-input-col'>
                    <span class='td-label'>宽度 (200 ~ ${liteMaxW})</span>
                    <input class='td-input' id='td-lite-width-input' type='number' min='200' max='${liteMaxW}' placeholder='自动' value='${escapeHtml(s.litePanelSize?.w ?? '')}' />
                  </div>
                  <div class='td-size-input-col'>
                    <span class='td-label'>最大高度 (160 ~ ${liteMaxH})</span>
                    <input class='td-input' id='td-lite-height-input' type='number' min='160' max='${liteMaxH}' placeholder='自动' value='${escapeHtml(s.litePanelSize?.h ?? '')}' />
                  </div>
                  <button type='button' class='td-btn primary' data-action='apply-lite-size' style='height:38px;align-self:flex-end;'>应用</button>
                </div>
                <div class='td-setting-desc'>留空并应用或点击「恢复自动」即可按屏幕尺寸自适应（仍会自动避开悬浮球防遮挡）。</div>
              </div>
              <div class='td-setting-row'><div><div class='td-setting-title'>嵌入酒馆顶部导航栏</div><div class='td-setting-desc'>在酒馆最顶部图标栏中插入总控台快捷按钮</div></div><button type='button' class='td-switch ${enableTopBar ? 'on' : ''}' data-action='toggle-entry-switch' data-key='enableTopBarButton'></button></div>
              <div class='td-setting-row' data-role='topbar-pos-row' style='display:${enableTopBar ? 'flex' : 'none'};'><div><div class='td-setting-title'>顶部栏嵌入位置</div><div class='td-setting-desc'>当前：${escapeHtml(topPosName)}</div></div><button type='button' class='td-btn sm' data-action='open-select-popup' data-select-type='topBarPosition'>选择位置</button></div>
              <div class='td-setting-row'><div><div class='td-setting-title'>左下角魔法棒拓展按钮</div><div class='td-setting-desc'>在魔法棒菜单中添加「总控台」快捷入口</div></div><button type='button' class='td-switch ${enableExt ? 'on' : ''}' data-action='toggle-entry-switch' data-key='enableExtButton'></button></div>
            </div>
          </details>

          <details class='td-storage-card td-storage-module' ${m.secCollapseOpen ? 'open' : ''}>
            <summary class='td-storage-card-head td-storage-module-head' data-action='settings-toggle-sec' data-sec='secCollapseOpen'>
              <span class='td-storage-module-title'>按钮收纳分类设置</span>
              <span class='td-src-badge' data-role='settings-collapse-badge'>${collapseGrp || collapseEntry ? '已开启' : '未开启'}</span>
            </summary>
            <div class='td-storage-module-body'>
              <div class='td-setting-row'><div><div class='td-setting-title'>分组按钮收纳</div><div class='td-setting-desc'>默认常驻「一键开关」，其余按钮收进分组「⋯」</div></div><button type='button' class='td-switch ${collapseGrp ? 'on' : ''}' data-action='toggle-collapse-group'></button></div>
              <div class='td-field' data-role='collapse-group-sub' style='display:${collapseGrp ? 'flex' : 'none'};padding:8px 10px;border-radius:10px;background:var(--td-bg-solid);border:1px solid var(--td-border);'><span class='td-label'>勾选要收纳进分组「⋯」的按钮（未勾选则常驻显示）：</span><div class='td-check-pills'><button type='button' class='td-check-pill ${grpCfg.quickToggle ? 'on' : ''}' data-action='toggle-collapsed-group-item' data-item='quickToggle'>一键开关</button><button type='button' class='td-check-pill ${grpCfg.add ? 'on' : ''}' data-action='toggle-collapsed-group-item' data-item='add'>添加条目</button><button type='button' class='td-check-pill ${grpCfg.subgroup ? 'on' : ''}' data-action='toggle-collapsed-group-item' data-item='subgroup'>添加子分组</button><button type='button' class='td-check-pill ${grpCfg.edit ? 'on' : ''}' data-action='toggle-collapsed-group-item' data-item='edit'>编辑分组</button><button type='button' class='td-check-pill ${grpCfg.delete ? 'on' : ''}' data-action='toggle-collapsed-group-item' data-item='delete'>删除分组</button></div></div>
              <div class='td-setting-row'><div><div class='td-setting-title'>条目按钮收纳</div><div class='td-setting-desc'>默认常驻「预览」，其余元素收进条目「⋯」</div></div><button type='button' class='td-switch ${collapseEntry ? 'on' : ''}' data-action='toggle-collapse-entry'></button></div>
              <div class='td-field' data-role='collapse-entry-sub' style='display:${collapseEntry ? 'flex' : 'none'};padding:8px 10px;border-radius:10px;background:var(--td-bg-solid);border:1px solid var(--td-border);'><span class='td-label'>勾选要收纳进条目「⋯」的元素（未勾选则常驻显示）：</span><div class='td-check-pills'><button type='button' class='td-check-pill ${entryCfg.badge ? 'on' : ''}' data-action='toggle-collapsed-entry-item' data-item='badge'>来源标签</button><button type='button' class='td-check-pill ${entryCfg.preview ? 'on' : ''}' data-action='toggle-collapsed-entry-item' data-item='preview'>预览与编辑</button><button type='button' class='td-check-pill ${entryCfg.remove ? 'on' : ''}' data-action='toggle-collapsed-entry-item' data-item='remove'>移除按钮</button></div></div>
            </div>
          </details>

          <details class='td-storage-card td-storage-module' ${m.secLayoutOpen ? 'open' : ''}>
            <summary class='td-storage-card-head td-storage-module-head' data-action='settings-toggle-sec' data-sec='secLayoutOpen'>
              <span class='td-storage-module-title'>交互、控制台尺寸与悬浮球</span>
              <span class='td-src-badge'>${curPanelSize.w}×${curPanelSize.h}</span>
            </summary>
            <div class='td-storage-module-body'>
              <div class='td-setting-row'><div><div class='td-setting-title'>启用控制台顶部拖拽移动</div><div class='td-setting-desc'>开启后可通过按住控制台顶部标题栏拖动窗口位置（默认关闭，防止移动端滑动误触）</div></div><button type='button' class='td-switch ${enablePanelDrag ? 'on' : ''}' data-action='toggle-panel-drag'></button></div>
              <div class='td-setting-row'><div><div class='td-setting-title'>启用拖拽排序与嵌套</div><div class='td-setting-desc'>开启后显示左侧拖拽手柄，可拖动调序、跨组、嵌套子分组及调整工具箱分区模块</div></div><button type='button' class='td-switch ${enableDrag ? 'on' : ''}' data-action='toggle-drag-sort'></button></div>

              <div class='td-size-box'>
                <div class='td-size-box-head'>
                  <span class='td-setting-title'>控制台窗口自定义尺寸 (px)</span>
                  <button type='button' class='td-chip' data-action='apply-panel-preset-default'>填入推荐值</button>
                </div>
                <div class='td-size-inputs'>
                  <div class='td-size-input-col'>
                    <span class='td-label'>宽度 (280 ~ ${maxW})</span>
                    <input class='td-input' id='td-panel-width-input' type='number' min='280' max='${maxW}' value='${curPanelSize.w}' />
                  </div>
                  <div class='td-size-input-col'>
                    <span class='td-label'>高度 (280 ~ ${maxH})</span>
                    <input class='td-input' id='td-panel-height-input' type='number' min='280' max='${maxH}' value='${curPanelSize.h}' />
                  </div>
                  <button type='button' class='td-btn primary' data-action='apply-panel-size' style='height:38px;align-self:flex-end;'>应用</button>
                </div>
                <div class='td-setting-desc'>参考：当前屏幕 ${Math.round(vp.w)} × ${Math.round(vp.h)} px · 默认推荐 ${defPanelSize.w} × ${defPanelSize.h} px（手机建议宽度 330~380，电脑建议 460~620）</div>
              </div>

              <div class='td-setting-row'>
                <div>
                  <div class='td-setting-title'>解锁悬浮球大小/透明度拖动</div>
                  <div class='td-setting-desc'>防止滑动设置页时误触滑块，仅开启后允许拖动调节</div>
                </div>
                <button type='button' class='td-switch ${unlockOrb ? 'on' : ''}' data-action='toggle-orb-sliders-lock'></button>
              </div>
              <div class='td-slider-lock-box ${unlockOrb ? '' : 'is-locked'}' data-role='orb-sliders-box'>
                <label class='td-label' data-role='orb-size-label'>悬浮球大小 (${orbSize}px)${unlockOrb ? '' : ' · 已锁定'}</label>
                <input class='td-range' id='td-size-range' type='range' min='34' max='72' value='${orbSize}' ${unlockOrb ? '' : 'disabled'} />
                <label class='td-label' data-role='opacity-label'>悬浮球透明度 (${Math.round(opacity * 100)}%)${unlockOrb ? '' : ' · 已锁定'}</label>
                <input class='td-range' id='td-opacity-range' type='range' min='35' max='100' value='${Math.round(opacity * 100)}' ${unlockOrb ? '' : 'disabled'} />
              </div>
            </div>
          </details>

          <details class='td-storage-card td-storage-module' ${m.secConfirmOpen ? 'open' : ''}>
            <summary class='td-storage-card-head td-storage-module-head' data-action='settings-toggle-sec' data-sec='secConfirmOpen'>
              <span class='td-storage-module-title'>二次确认设置</span>
              <span class='td-src-badge' data-role='settings-confirm-badge'>已开 ${confirmOnCount}/${confirmKeys.length}</span>
            </summary>
            <div class='td-storage-module-body'>
              <div style='display:grid;grid-template-columns:1fr 1fr 1fr;gap:6px;'>
                <button type='button' class='td-btn sm primary' data-action='confirm-opts-all-on'>全部启用</button>
                <button type='button' class='td-btn sm' data-action='confirm-opts-all-off'>全部关闭</button>
                <button type='button' class='td-btn sm warn' data-action='confirm-opts-reset'>恢复默认</button>
              </div>
              <div class='td-setting-row'>
                <div class='td-setting-title' style='flex:1;min-width:0;'>删除数据与内容（高风险）</div>
                <div style='display:flex;align-items:center;gap:8px;flex-shrink:0;'>
                  <button type='button' class='td-btn xs' data-action='confirm-opt-info' data-key='deleteData'>详情</button>
                  <button type='button' class='td-switch ${confirmOpts.deleteData ? 'on' : ''}' data-action='toggle-confirm-opt' data-key='deleteData'></button>
                </div>
              </div>
              <div class='td-setting-row'>
                <div class='td-setting-title' style='flex:1;min-width:0;'>清空集合与彻底删除（高风险）</div>
                <div style='display:flex;align-items:center;gap:8px;flex-shrink:0;'>
                  <button type='button' class='td-btn xs' data-action='confirm-opt-info' data-key='clearAndTrash'>详情</button>
                  <button type='button' class='td-switch ${confirmOpts.clearAndTrash ? 'on' : ''}' data-action='toggle-confirm-opt' data-key='clearAndTrash'></button>
                </div>
              </div>
              <div class='td-setting-row'>
                <div class='td-setting-title' style='flex:1;min-width:0;'>丢弃草稿与关闭未保存（高风险）</div>
                <div style='display:flex;align-items:center;gap:8px;flex-shrink:0;'>
                  <button type='button' class='td-btn xs' data-action='confirm-opt-info' data-key='discardDraft'>详情</button>
                  <button type='button' class='td-switch ${confirmOpts.discardDraft ? 'on' : ''}' data-action='toggle-confirm-opt' data-key='discardDraft'></button>
                </div>
              </div>
              <div class='td-setting-row'>
                <div class='td-setting-title' style='flex:1;min-width:0;'>保存、覆盖与恢复（中风险）</div>
                <div style='display:flex;align-items:center;gap:8px;flex-shrink:0;'>
                  <button type='button' class='td-btn xs' data-action='confirm-opt-info' data-key='saveAndApply'>详情</button>
                  <button type='button' class='td-switch ${confirmOpts.saveAndApply ? 'on' : ''}' data-action='toggle-confirm-opt' data-key='saveAndApply'></button>
                </div>
              </div>
              <div class='td-setting-row'>
                <div class='td-setting-title' style='flex:1;min-width:0;'>解绑来源与移除关联（中风险）</div>
                <div style='display:flex;align-items:center;gap:8px;flex-shrink:0;'>
                  <button type='button' class='td-btn xs' data-action='confirm-opt-info' data-key='unbindAndRemove'>详情</button>
                  <button type='button' class='td-switch ${confirmOpts.unbindAndRemove ? 'on' : ''}' data-action='toggle-confirm-opt' data-key='unbindAndRemove'></button>
                </div>
              </div>
              <div class='td-setting-row'>
                <div class='td-setting-title' style='flex:1;min-width:0;'>清空日志、缓存与忽略记录（中风险）</div>
                <div style='display:flex;align-items:center;gap:8px;flex-shrink:0;'>
                  <button type='button' class='td-btn xs' data-action='confirm-opt-info' data-key='clearCacheAndLogs'>详情</button>
                  <button type='button' class='td-switch ${confirmOpts.clearCacheAndLogs ? 'on' : ''}' data-action='toggle-confirm-opt' data-key='clearCacheAndLogs'></button>
                </div>
              </div>
              <div class='td-setting-row'>
                <div class='td-setting-title' style='flex:1;min-width:0;'>清空 AI 输入与勾选（低风险）</div>
                <div style='display:flex;align-items:center;gap:8px;flex-shrink:0;'>
                  <button type='button' class='td-btn xs' data-action='confirm-opt-info' data-key='clearAiInputs'>详情</button>
                  <button type='button' class='td-switch ${confirmOpts.clearAiInputs ? 'on' : ''}' data-action='toggle-confirm-opt' data-key='clearAiInputs'></button>
                </div>
              </div>
            </div>
          </details>

          <details class='td-storage-card td-storage-module' ${m.secDataOpen ? 'open' : ''}>
            <summary class='td-storage-card-head td-storage-module-head' data-action='settings-toggle-sec' data-sec='secDataOpen'>
              <span class='td-storage-module-title'>数据备份、日志与维护</span>
              <span class='td-src-badge'>Schema v${SCHEMA_VERSION}</span>
            </summary>
            <div class='td-storage-module-body'>
              <div class='td-dual-btn-row'>
                <button class='td-btn sm primary' data-action='open-io-center'>${ICONS.download} 导入 / 导出配置</button>
                <button class='td-btn sm' data-action='open-logs'>${ICONS.code} 查看运行日志</button>
                <button class='td-btn sm' data-action='reset-layout'>重置窗口与悬浮球</button>
                <button class='td-btn sm danger' data-action='clear-all-data'>重置全部方案数据</button>
              </div>
            </div>
          </details>

          <div style='font-size:12px;color:var(--td-text-dim);padding-top:6px;border-top:1px solid var(--td-border);'>当前预设：${escapeHtml(state.presetName)}<br />数据持久化：酒馆全局变量 (${STORAGE_KEY} · Schema v${SCHEMA_VERSION})</div>
        </div>
        <div class='td-modal-foot'><button class='td-btn primary' data-action='close-modal'>完成</button></div>
      </div>`;

    if (prevScroll > 0) {
      const nextBody = modalLayerEl.querySelector('.td-modal-body');
      if (nextBody) {
        nextBody.scrollTop = prevScroll;
        requestAnimationFrame(() => { nextBody.scrollTop = prevScroll; });
      }
    }
    uiCtx.syncOverlayBounds();
    return true;
  },

  renderPreview(previewLayerEl) {
    if (state.previewCtx?.type !== 'orbCrop') return false;
    const crop = state.previewCtx;
    previewLayerEl.classList.add('is-open');
    previewLayerEl.innerHTML = `
      <div class='td-modal td-modal-sm'>
        <div class='td-modal-head'><div class='td-modal-title'>裁剪悬浮球图片</div><button class='td-icon-btn' data-action='close-preview'>${ICONS.close}</button></div>
        <div class='td-modal-body' style='align-items:center;'>
          <div style='font-size:12px;color:var(--td-text-muted);text-align:center;'>拖动图片调整中心位置，滑动下方滑块缩放大小</div>
          <div class='td-crop-stage' id='td-crop-stage'><canvas class='td-crop-canvas' id='td-crop-canvas' width='240' height='240'></canvas></div>
          <div style='width:100%;'>
            <label class='td-label' data-role='crop-zoom-label'>缩放倍数 (${Math.round((crop.zoom || 1) * 100)}%)</label>
            <input class='td-range' id='td-crop-zoom' type='range' min='50' max='300' value='${Math.round((crop.zoom || 1) * 100)}' />
          </div>
        </div>
        <div class='td-modal-foot'>
          <button class='td-btn' data-action='orb-crop-reset'>重置居中</button>
          <button class='td-btn' data-action='close-preview'>取消</button>
          <button class='td-btn primary' data-action='orb-crop-confirm'>${ICONS.check} 保存头像</button>
        </div>
      </div>`;
    uiCtx.syncOverlayBounds();
    bindOrbCropPointerEvents(previewLayerEl);
    drawOrbCropCanvas();
    return true;
  },

  handleClick(e, actionEl, action) {
    const panelMainEl = uiCtx.getPanelMainEl();
    const modalLayerEl = uiCtx.getModalLayer();
    const previewLayerEl = uiCtx.getPreviewLayer();
    const selectLayerEl = uiCtx.getSelectLayer();

    if (action === 'open-settings') { state.modal = { type: 'settings' }; uiCtx.renderModal(); return true; }
    if (action === 'settings-toggle-sec' && state.modal?.type === 'settings') {
      const sec = actionEl.getAttribute('data-sec');
      if (sec) state.modal[sec] = !state.modal[sec];
      return true;
    }
    if (action === 'edit-custom-theme') {
      const tid = actionEl.getAttribute('data-id') || '';
      if (tid) { state.selectPopup = { type: 'customThemeEdit', themeId: tid }; renderSelectPopup(); }
      return true;
    }
    if (action === 'save-custom-theme-edit') {
      const tid = actionEl.getAttribute('data-id') || '';
      const t = (state.store.settings.customThemes || []).find((x) => x && x.id === tid);
      if (!t) return true;
      const nextName = (selectLayerEl?.querySelector('#td-ct-edit-name')?.value || '').trim() || t.name;
      const nextBase = selectLayerEl?.querySelector('#td-ct-edit-base')?.value === 'light' ? 'light' : 'dark';
      t.name = nextName;
      t.base = nextBase;
      t.vars = t.vars || {};
      selectLayerEl?.querySelectorAll('[data-ct-var]').forEach((inp) => {
        const k = inp.getAttribute('data-ct-var');
        const v = String(inp.value || '').trim();
        if (k && v && !/[;{}<>]|url\s*\(/i.test(v)) t.vars[k] = v;
      });
      state.store.settings.theme = t.id;
      saveStore(state.store);
      uiCtx.applyThemeAttributes();
      state.selectPopup = { type: 'theme' };
      renderSelectPopup();
      if (state.modal?.type === 'settings') uiCtx.renderModal();
      notify('success', `已更新并应用主题「${t.name}」`);
      return true;
    }
    if (action === 'export-custom-theme') {
      const tid = actionEl.getAttribute('data-id') || '';
      const t = (state.store.settings.customThemes || []).find((x) => x && x.id === tid);
      if (!t) return true;
      copyToClipboard(JSON.stringify({ app: APP_NAME, type: 'customTheme', version: 1, theme: t }, null, 2))
        .then(() => notify('success', `已复制主题「${t.name}」JSON，可直接分享或导入`))
        .catch(() => notify('error', '复制失败'));
      return true;
    }
    if (action === 'import-custom-theme') {
      openPrompt({
        title: '导入自定义主题 JSON',
        placeholder: '粘贴分享的主题 JSON...',
        defaultValue: '',
        confirmText: '导入并应用',
        onConfirm: (rawText) => {
          try {
            const parsed = JSON.parse(String(rawText || '').trim());
            const cleanTheme = sanitizeThemeJsonInput(parsed);
            if (!cleanTheme) throw new Error('JSON 中缺少有效的主题配色变量 vars');
            state.store.settings.customThemes = Array.isArray(state.store.settings.customThemes) ? state.store.settings.customThemes : [];
            state.store.settings.customThemes.unshift(cleanTheme);
            state.store.settings.theme = cleanTheme.id;
            saveStore(state.store);
            uiCtx.applyThemeAttributes();
            renderSelectPopup();
            if (state.modal?.type === 'settings') uiCtx.renderModal();
            notify('success', `已导入并应用主题「${cleanTheme.name}」`);
          } catch (err) {
            notify('error', `导入失败：${err?.message || err}`);
          }
        },
      });
      return true;
    }
    if (action === 'pick-orb-shape') {
      const shape = actionEl.getAttribute('data-shape') || 'circle';
      state.store.settings.orbShape = shape;
      saveStore(state.store);
      uiCtx.renderOrb();
      renderSelectPopup();
      return true;
    }
    if (action === 'delete-custom-orb-shape') {
      const sid = actionEl.getAttribute('data-id') || '';
      const target = (state.store.settings.customOrbShapes || []).find((x) => x && x.id === sid);
      if (!target) return true;
      confirmBySetting('deleteData', {
        title: '删除自定义悬浮球形象',
        message: `确定删除形象「${target.name}」吗？`,
        confirmText: '确认删除',
        onConfirm: () => {
          state.store.settings.customOrbShapes = (state.store.settings.customOrbShapes || []).filter((x) => x && x.id !== sid);
          if (state.store.settings.orbShape === sid) state.store.settings.orbShape = 'circle';
          saveStore(state.store);
          uiCtx.renderOrb();
          renderSelectPopup();
          notify('info', `已删除形象「${target.name}」`);
        },
      });
      return true;
    }
    if (action === 'delete-custom-theme') {
      const tid = actionEl.getAttribute('data-id') || '';
      const target = (state.store.settings.customThemes || []).find((t) => t && t.id === tid);
      if (!target) return true;
      confirmBySetting('deleteData', {
        title: '删除自定义主题确认',
        message: `确定要删除主题「${target.name}」吗？`,
        confirmText: '确认删除',
        onConfirm: () => {
          state.store.settings.customThemes = (state.store.settings.customThemes || []).filter((t) => t && t.id !== tid);
          if (state.store.settings.theme === tid) state.store.settings.theme = 'dark';
          saveStore(state.store);
          uiCtx.applyThemeAttributes();
          renderSelectPopup();
          if (state.modal?.type === 'settings') uiCtx.renderModal();
          notify('info', `已删除自定义主题「${target.name}」`);
        },
      });
      return true;
    }
    if (action === 'delete-custom-orb') {
      const oid = actionEl.getAttribute('data-id') || '';
      const target = (state.store.settings.customOrbStyles || []).find((o) => o && o.id === oid);
      if (!target) return true;
      confirmBySetting('deleteData', {
        title: '删除自定义悬浮球样式确认',
        message: `确定要删除悬浮球样式「${target.name}」吗？`,
        confirmText: '确认删除',
        onConfirm: () => {
          state.store.settings.customOrbStyles = (state.store.settings.customOrbStyles || []).filter((o) => o && o.id !== oid);
          if (state.store.settings.orbStyle === oid) state.store.settings.orbStyle = 'indigo';
          saveStore(state.store);
          uiCtx.applyThemeAttributes();
          renderSelectPopup();
          if (state.modal?.type === 'settings') uiCtx.renderModal();
          notify('info', `已删除悬浮球样式「${target.name}」`);
        },
      });
      return true;
    }
    if (action === 'trigger-orb-upload') { modalLayerEl?.querySelector('#td-orb-img-input')?.click(); return true; }
    if (action === 'clear-orb-image') {
      confirmBySetting('discardDraft', {
        title: '清除悬浮球图标确认',
        message: '确定要清除自定义悬浮球图标并恢复默认图标吗？',
        confirmText: '确认清除',
        onConfirm: () => {
          state.store.settings.orbImage = '';
          saveStore(state.store);
          uiCtx.renderOrb();
          uiCtx.renderModal();
          notify('info', '已恢复默认悬浮球图标');
        },
      });
      return true;
    }
    if (action === 'confirm-opt-info') {
      const key = actionEl.getAttribute('data-key');
      if (key && CONFIRM_OPT_META[key]) {
        state.selectPopup = { type: 'confirmOptDetail', key };
        renderSelectPopup();
      }
      return true;
    }
    if (action === 'toggle-confirm-opt') {
      const key = actionEl.getAttribute('data-key');
      if (!key || !Object.prototype.hasOwnProperty.call(DEFAULT_CONFIRM_OPTIONS, key)) return true;
      const opts = state.store.settings.confirmOptions = Object.assign({}, DEFAULT_CONFIRM_OPTIONS, state.store.settings.confirmOptions || {});
      opts[key] = !opts[key];
      saveStore(state.store);
      actionEl.classList.toggle('on', !!opts[key]);
      syncSettingsBadges(modalLayerEl);
      return true;
    }
    if (action === 'confirm-opts-all-on' || action === 'confirm-opts-all-off' || action === 'confirm-opts-reset') {
      const next = Object.assign({}, DEFAULT_CONFIRM_OPTIONS);
      if (action === 'confirm-opts-all-on') {
        Object.keys(next).forEach((k) => { next[k] = true; });
      } else if (action === 'confirm-opts-all-off') {
        Object.keys(next).forEach((k) => { next[k] = false; });
      }
      state.store.settings.confirmOptions = next;
      saveStore(state.store);
      modalLayerEl?.querySelectorAll("[data-action='toggle-confirm-opt']").forEach((el) => {
        const k = el.getAttribute('data-key');
        if (k) el.classList.toggle('on', !!next[k]);
      });
      syncSettingsBadges(modalLayerEl);
      notify('success', action === 'confirm-opts-all-on' ? '已启用全部二次确认' : (action === 'confirm-opts-all-off' ? '已关闭全部二次确认' : '已恢复默认二次确认设置'));
      return true;
    }

    if (action === 'orb-crop-reset' && state.previewCtx?.type === 'orbCrop') {
      state.previewCtx.zoom = 1;
      state.previewCtx.offsetX = 0;
      state.previewCtx.offsetY = 0;
      const zr = previewLayerEl?.querySelector('#td-crop-zoom');
      if (zr) zr.value = '100';
      const zl = previewLayerEl?.querySelector("[data-role='crop-zoom-label']");
      if (zl) zl.textContent = '缩放倍数 (100%)';
      drawOrbCropCanvas();
      return true;
    }
    if (action === 'orb-crop-confirm' && state.previewCtx?.type === 'orbCrop') {
      try {
        const dataUrl = exportCroppedOrbDataUrl(state.previewCtx);
        state.store.settings.orbImage = dataUrl;
        state.store.settings.orbImageFit = 'cover';
        saveStore(state.store);
        state.previewCtx = null;
        uiCtx.renderPreviewModal();
        uiCtx.renderOrb();
        if (state.modal?.type === 'settings') uiCtx.renderModal();
        notify('success', '悬浮球图片已裁剪并应用');
      } catch (err) {
        logError('裁剪悬浮球图片失败', err);
        notify('error', `裁剪失败: ${err.message || err}`);
      }
      return true;
    }

    if (action === 'open-select-popup') { state.selectPopup = { type: actionEl.getAttribute('data-select-type') }; renderSelectPopup(); return true; }
    if (action === 'close-select-popup') {
      if (state.selectPopup?.timer) clearTimeout(state.selectPopup.timer);
      if (state.selectPopup?.type === 'aiResultContentEdit') {
        clearActiveEditDraftOnCancel(uiCtx.getPreviewLayer(), uiCtx.getSelectLayer());
      }
      state.selectPopup = null;
      renderSelectPopup();
      return true;
    }
    if (action === 'move-toggle-batch'
      && (state.selectPopup?.type === 'movePromptTarget' || state.selectPopup?.type === 'moveWbTarget' || state.selectPopup?.type === 'moveRegexTarget')) {
      const sp = state.selectPopup;
      sp.batchSelect = !sp.batchSelect;
      if (!Array.isArray(sp.fromIndices)) sp.fromIndices = [];
      renderSelectPopup();
      return true;
    }
    if (action === 'move-batch-check'
      && (state.selectPopup?.type === 'movePromptTarget' || state.selectPopup?.type === 'moveWbTarget' || state.selectPopup?.type === 'moveRegexTarget')) {
      const sp = state.selectPopup;
      const idx = Number(actionEl.getAttribute('data-idx'));
      if (Number.isNaN(idx)) return true;
      const set = new Set(Array.isArray(sp.fromIndices) ? sp.fromIndices : []);
      if (set.has(idx)) set.delete(idx);
      else set.add(idx);
      sp.fromIndices = Array.from(set).sort((a, b) => a - b);
      actionEl.closest('.td-picker-row')?.classList.toggle('checked', set.has(idx));
      const cntEl = selectLayerEl?.querySelector("[data-role='move-batch-count']");
      if (cntEl) cntEl.textContent = `已选 ${sp.fromIndices.length}`;
      const nextBtn = selectLayerEl?.querySelector("[data-role='move-batch-next-btn']");
      if (nextBtn) {
        nextBtn.disabled = sp.fromIndices.length === 0;
        nextBtn.textContent = `选择目标位置 (${sp.fromIndices.length})`;
      }
      return true;
    }
    if (action === 'move-batch-all'
      && (state.selectPopup?.type === 'movePromptTarget' || state.selectPopup?.type === 'moveWbTarget' || state.selectPopup?.type === 'moveRegexTarget')) {
      const sp = state.selectPopup;
      const isWb = sp.type === 'moveWbTarget';
      const isRm = sp.type === 'moveRegexTarget';
      const isInsert = !isWb && !isRm && sp.mode === 'insertFromUnused';
      const src = isWb
        ? (state.modal?.entries || [])
        : (isRm
          ? (state.modal?.regexes || [])
          : (isInsert
            ? (state.modal?.data?.prompts_unused || [])
            : (state.modal?.data?.[sp.listName] || [])));
      sp.fromIndices = src.map((_, i) => i);
      renderSelectPopup();
      return true;
    }
    if (action === 'move-batch-none'
      && (state.selectPopup?.type === 'movePromptTarget' || state.selectPopup?.type === 'moveWbTarget' || state.selectPopup?.type === 'moveRegexTarget')) {
      state.selectPopup.fromIndices = [];
      renderSelectPopup();
      return true;
    }
    if (action === 'move-batch-next'
      && (state.selectPopup?.type === 'movePromptTarget' || state.selectPopup?.type === 'moveWbTarget' || state.selectPopup?.type === 'moveRegexTarget')) {
      const sp = state.selectPopup;
      if (!Array.isArray(sp.fromIndices) || sp.fromIndices.length === 0) {
        notify('warning', '请先勾选至少一项');
        return true;
      }
      sp.batchSelect = false;
      renderSelectPopup();
      return true;
    }
    if (action === 'move-by-number'
      && (state.selectPopup?.type === 'movePromptTarget' || state.selectPopup?.type === 'moveWbTarget' || state.selectPopup?.type === 'moveRegexTarget')) {
      const val = Number(selectLayerEl?.querySelector('#td-move-idx-input')?.value);
      if (Number.isNaN(val) || val < 1) { notify('warning', '请输入有效序号（>= 1）'); return true; }
      applyMoveTargetPick(state.selectPopup, Math.floor(val));
      return true;
    }
    if (action === 'select-popup-pick' && state.selectPopup) {
      const val = actionEl.getAttribute('data-value') || '', t = state.selectPopup.type;
      if (t === 'movePromptTarget' || t === 'moveWbTarget' || t === 'moveRegexTarget') { applyMoveTargetPick(state.selectPopup, val); return true; }
      if (t === 'theme') state.store.settings.theme = val || 'dark';
      else if (t === 'orbStyle') state.store.settings.orbStyle = val || 'indigo';
      else if (t === 'groupTextColor') state.store.settings.groupTextColor = val;
      else if (t === 'entryTextColor') state.store.settings.entryTextColor = val;
      else if (t === 'topBarPosition') state.store.settings.topBarPosition = val || 'after_extensions';
      else if (t === 'tdToastTheme') state.store.settings.tdToastTheme = val || 'panel';
      else if (t === 'nativeToastTheme') state.store.settings.nativeToastTheme = val || 'glass';
      else if (t === 'nativeToastPosition') state.store.settings.nativeToastPosition = val || 'top-right';
      saveStore(state.store); uiCtx.applyThemeAttributes(); uiCtx.syncTopBarUI();
      state.selectPopup = null; renderSelectPopup();
      if (state.modal?.type === 'settings' || state.modal?.type === 'assistCenter') uiCtx.renderModal();
      return true;
    }
    if (action === 'select-popup-apply-color' && state.selectPopup) {
      const inp = selectLayerEl?.querySelector('#td-sp-color-input'), parsed = normalizeColorInput(inp ? inp.value : '');
      if (!parsed.ok) { notify('warning', '颜色格式无效，支持 #RRGGBB、rgb(...) 或标准颜色名'); return true; }
      if (state.selectPopup.type === 'groupTextColor') state.store.settings.groupTextColor = parsed.value;
      else if (state.selectPopup.type === 'orbStyle') state.store.settings.orbStyle = parsed.value || 'indigo';
      else state.store.settings.entryTextColor = parsed.value;
      saveStore(state.store); uiCtx.applyThemeAttributes();
      state.selectPopup = null; renderSelectPopup();
      if (state.modal?.type === 'settings') uiCtx.renderModal();
      notify('success', parsed.value ? `已应用颜色 ${parsed.value}` : '已恢复默认颜色');
      return true;
    }

    if (action === 'toggle-entry-switch') {
      const key = actionEl.getAttribute('data-key'), s = state.store.settings;
      const cur = (key === 'enableExtButton' || key === 'enableTopBarButton') ? !!s[key] : s[key] !== false;
      const nextVal = !cur;
      if (!nextVal) {
        const nextOrb = key === 'showOrb' ? false : s.showOrb !== false;
        const nextExt = key === 'enableExtButton' ? false : !!s.enableExtButton;
        const nextTop = key === 'enableTopBarButton' ? false : !!s.enableTopBarButton;
        if (!nextOrb && !nextExt && !nextTop) { notify('warning', '悬浮球、顶部栏按钮与魔法棒拓展按钮至少需保留一项开启'); return true; }
      }
      s[key] = nextVal; saveStore(state.store);
      actionEl.classList.toggle('on', nextVal);
      syncSettingsBadges(modalLayerEl);
      if (key === 'showOrb') {
        uiCtx.applyOrbVisualState();
        const edgeRow = modalLayerEl?.querySelector("[data-role='orb-auto-edge-row']");
        if (edgeRow) edgeRow.style.display = nextVal ? 'flex' : 'none';
      }
      if (key === 'enableExtButton') uiCtx.syncExtensionButton();
      if (key === 'enableTopBarButton') {
        uiCtx.syncTopBarUI();
        const posRow = modalLayerEl?.querySelector("[data-role='topbar-pos-row']");
        if (posRow) posRow.style.display = nextVal ? 'flex' : 'none';
      }
      return true;
    }
    if (action === 'toggle-orb-auto-edge') {
      const nextVal = !(state.store.settings.orbAutoEdge !== false);
      state.store.settings.orbAutoEdge = nextVal;
      saveStore(state.store);
      actionEl.classList.toggle('on', nextVal);
      uiCtx.applyOrbVisualState();
      notify('info', nextVal ? '已开启悬浮球自动贴边（闲置缩入并旋转 90°）' : '已关闭自动贴边（闲置仅原地缩小变淡）');
      return true;
    }
    if (action === 'toggle-lite-mode') {
      const nextVal = !state.store.settings.liteMode;
      state.store.settings.liteMode = nextVal;
      saveStore(state.store);
      actionEl.classList.toggle('on', nextVal);
      const sizeRow = modalLayerEl?.querySelector("[data-role='lite-size-row']");
      if (sizeRow) sizeRow.style.display = nextVal ? 'flex' : 'none';
      if (!nextVal && state.liteOpen) uiCtx.setLiteOpen(false);
      notify('info', nextVal ? '已开启轻量模式：点击悬浮球将弹出快捷开关浮窗' : '已关闭轻量模式：点击悬浮球将打开完整控制台');
      return true;
    }
    if (action === 'apply-lite-preset-default') {
      const wEl = modalLayerEl?.querySelector('#td-lite-width-input');
      const hEl = modalLayerEl?.querySelector('#td-lite-height-input');
      if (wEl) wEl.value = '';
      if (hEl) hEl.value = '';
      state.store.settings.litePanelSize = null;
      saveStore(state.store);
      if (state.liteOpen && typeof uiCtx.positionLitePanel === 'function') uiCtx.positionLitePanel();
      notify('success', '轻量面板已恢复为自动自适应尺寸');
      return true;
    }
    if (action === 'apply-lite-size') {
      const vp = uiCtx.getViewportRect();
      const maxW = Math.max(200, Math.round(vp.w - 16));
      const maxH = Math.max(160, Math.round(vp.h - 16));
      const wRaw = String(modalLayerEl?.querySelector('#td-lite-width-input')?.value ?? '').trim();
      const hRaw = String(modalLayerEl?.querySelector('#td-lite-height-input')?.value ?? '').trim();
      if (!wRaw && !hRaw) {
        state.store.settings.litePanelSize = null;
        saveStore(state.store);
        if (state.liteOpen && typeof uiCtx.positionLitePanel === 'function') uiCtx.positionLitePanel();
        notify('success', '轻量面板已恢复为自动自适应尺寸');
        return true;
      }
      const wNum = wRaw ? Number(wRaw) : NaN;
      const hNum = hRaw ? Number(hRaw) : NaN;
      if ((wRaw && Number.isNaN(wNum)) || (hRaw && Number.isNaN(hNum))) {
        notify('warning', '请输入有效的长宽数字');
        return true;
      }
      const next = {};
      if (!Number.isNaN(wNum)) next.w = Math.max(200, Math.min(maxW, Math.round(wNum)));
      if (!Number.isNaN(hNum)) next.h = Math.max(160, Math.min(maxH, Math.round(hNum)));
      state.store.settings.litePanelSize = next;
      saveStore(state.store);
      const wEl = modalLayerEl?.querySelector('#td-lite-width-input');
      const hEl = modalLayerEl?.querySelector('#td-lite-height-input');
      if (wEl && next.w !== undefined) wEl.value = String(next.w);
      if (hEl && next.h !== undefined) hEl.value = String(next.h);
      if (state.liteOpen && typeof uiCtx.positionLitePanel === 'function') uiCtx.positionLitePanel();
      notify('success', `已应用轻量面板尺寸：${next.w ?? '自动'} × ${next.h ?? '自动'} px`);
      return true;
    }
    if (action === 'toggle-panel-drag') {
      const nextVal = !state.store.settings.enablePanelDrag;
      state.store.settings.enablePanelDrag = nextVal;
      saveStore(state.store);
      actionEl.classList.toggle('on', nextVal);
      uiCtx.getPanelEl()?.classList.toggle('is-panel-drag', nextVal);
      notify('info', nextVal ? '已开启控制台顶部拖拽移动' : '已关闭控制台顶部拖拽移动');
      return true;
    }
    if (action === 'toggle-drag-sort') {
      const nextVal = !state.store.settings.enableDragSort;
      state.store.settings.enableDragSort = nextVal;
      saveStore(state.store); actionEl.classList.toggle('on', nextVal); uiCtx.renderMain();
      return true;
    }
    if (action === 'toggle-orb-sliders-lock') {
      const nextVal = !state.store.settings.unlockOrbSliders;
      state.store.settings.unlockOrbSliders = nextVal;
      saveStore(state.store);
      actionEl.classList.toggle('on', nextVal);
      const box = modalLayerEl?.querySelector("[data-role='orb-sliders-box']");
      const szRange = modalLayerEl?.querySelector('#td-size-range');
      const opRange = modalLayerEl?.querySelector('#td-opacity-range');
      const szLbl = modalLayerEl?.querySelector("[data-role='orb-size-label']");
      const opLbl = modalLayerEl?.querySelector("[data-role='opacity-label']");
      if (box) box.classList.toggle('is-locked', !nextVal);
      if (szRange) szRange.disabled = !nextVal;
      if (opRange) opRange.disabled = !nextVal;
      const sz = getOrbSize();
      const op = Math.round((state.store.settings.orbOpacity ?? 0.96) * 100);
      if (szLbl) szLbl.textContent = `悬浮球大小 (${sz}px)${nextVal ? '' : ' · 已锁定'}`;
      if (opLbl) opLbl.textContent = `悬浮球透明度 (${op}%)${nextVal ? '' : ' · 已锁定'}`;
      return true;
    }
    if (action === 'apply-panel-preset-default') {
      const def = uiCtx.getDefaultPanelSize();
      const wEl = modalLayerEl?.querySelector('#td-panel-width-input');
      const hEl = modalLayerEl?.querySelector('#td-panel-height-input');
      if (wEl) wEl.value = String(def.w);
      if (hEl) hEl.value = String(def.h);
      return true;
    }
    if (action === 'apply-panel-size') {
      const vp = uiCtx.getViewportRect();
      const maxW = Math.max(280, Math.round(vp.w - 8));
      const maxH = Math.max(280, Math.round(vp.h - 8));
      const rawW = Number(modalLayerEl?.querySelector('#td-panel-width-input')?.value);
      const rawH = Number(modalLayerEl?.querySelector('#td-panel-height-input')?.value);
      if (Number.isNaN(rawW) || Number.isNaN(rawH)) {
        notify('warning', '请输入有效的长宽数字');
        return true;
      }
      const nw = Math.max(280, Math.min(maxW, Math.round(rawW)));
      const nh = Math.max(280, Math.min(maxH, Math.round(rawH)));
      state.store.settings.fullscreen = false;
      state.store.settings.panelSize = { w: nw, h: nh };
      saveStore(state.store);
      uiCtx.repositionUI();
      const wEl = modalLayerEl?.querySelector('#td-panel-width-input');
      const hEl = modalLayerEl?.querySelector('#td-panel-height-input');
      if (wEl) wEl.value = String(nw);
      if (hEl) hEl.value = String(nh);
      const fsBtn = panelMainEl?.querySelector("[data-action='toggle-fullscreen']");
      if (fsBtn) { fsBtn.innerHTML = ICONS.maximize; fsBtn.title = '全屏显示'; }
      notify('success', `已将控制台调整为 ${nw} × ${nh} px`);
      return true;
    }
    if (action === 'toggle-collapse-group') {
      const nextVal = !(state.store.settings.collapseGroupActions !== false);
      state.store.settings.collapseGroupActions = nextVal;
      state.activeGroupMenuId = null; saveStore(state.store);
      syncSettingsBadges(modalLayerEl);
      actionEl.classList.toggle('on', nextVal);
      const sub = modalLayerEl?.querySelector("[data-role='collapse-group-sub']");
      if (sub) sub.style.display = nextVal ? 'flex' : 'none';
      uiCtx.renderMainBodyOnly();
      return true;
    }
    if (action === 'toggle-collapsed-group-item') {
      const name = actionEl.getAttribute('data-item'); if (!name) return true;
      const cfg = state.store.settings.collapsedGroupItems || { quickToggle: false, add: true, subgroup: true, edit: true, delete: true };
      cfg[name] = !cfg[name]; state.store.settings.collapsedGroupItems = cfg;
      saveStore(state.store); actionEl.classList.toggle('on', !!cfg[name]); uiCtx.renderMainBodyOnly();
      return true;
    }
    if (action === 'toggle-collapse-entry') {
      const nextVal = !(state.store.settings.collapseEntryActions !== false);
      state.store.settings.collapseEntryActions = nextVal;
      state.activeItemDrawerId = null; saveStore(state.store);
      syncSettingsBadges(modalLayerEl);
      actionEl.classList.toggle('on', nextVal);
      const sub = modalLayerEl?.querySelector("[data-role='collapse-entry-sub']");
      if (sub) sub.style.display = nextVal ? 'flex' : 'none';
      uiCtx.renderMainBodyOnly();
      return true;
    }
    if (action === 'toggle-collapsed-entry-item') {
      const name = actionEl.getAttribute('data-item'); if (!name) return true;
      const cfg = state.store.settings.collapsedEntryItems || { badge: true, preview: false, remove: true };
      cfg[name] = !cfg[name]; state.store.settings.collapsedEntryItems = cfg; state.activeItemDrawerId = null;
      saveStore(state.store); actionEl.classList.toggle('on', !!cfg[name]); uiCtx.renderMainBodyOnly();
      return true;
    }
    if (action === 'reset-layout') {
      state.store.settings.orbPosition = null; state.store.settings.panelPosition = null; state.store.settings.panelSize = null;
      state.store.settings.fullscreen = false; state.store.settings.orbSize = 50;
      saveStore(state.store); uiCtx.repositionUI(); uiCtx.renderMain();
      if (state.modal?.type === 'settings') uiCtx.renderModal();
      notify('success', '窗口与悬浮球已重置');
      return true;
    }
    if (action === 'clear-all-data') {
      confirmBySetting('clearAndTrash', {
        title: '重置方案数据确认', message: '确定要清空全部方案、分组与预设绑定关系吗？（预设快照将保留）此操作不可撤销。', confirmText: '确认重置',
        onConfirm: () => {
          const defId = genId();
          state.store.schemes = [{ id: defId, name: '默认方案', groups: [] }];
          state.store.presetBindings = {}; state.store.activeSchemeByPreset = {}; state.store.activeSchemeId = defId;
          saveStore(state.store); state.modal = null; uiCtx.renderModal(); uiCtx.renderMain(); notify('info', '已重置全部方案数据');
        },
      });
      return true;
    }

    return false;
  },

  handleInput(e) {
    const target = e.target;
    if (!target) return false;
    const id = target.id || '';
    const modalLayerEl = uiCtx.getModalLayer();
    const orbEl = uiCtx.getOrbEl();

    if (id === 'td-crop-zoom' && state.previewCtx?.type === 'orbCrop') {
      const z = Math.max(50, Math.min(300, Number(target.value) || 100));
      state.previewCtx.zoom = z / 100;
      const lbl = uiCtx.getPreviewLayer()?.querySelector("[data-role='crop-zoom-label']");
      if (lbl) lbl.textContent = `缩放倍数 (${z}%)`;
      drawOrbCropCanvas();
      return true;
    }
    if (target.hasAttribute('data-ct-native')) {
      const k = target.getAttribute('data-ct-native');
      const txt = uiCtx.getSelectLayer()?.querySelector(`[data-ct-var='${k}']`);
      if (txt) txt.value = target.value;
      return true;
    }
    if (target.hasAttribute('data-ct-var')) {
      const k = target.getAttribute('data-ct-var');
      const nat = uiCtx.getSelectLayer()?.querySelector(`[data-ct-native='${k}']`);
      if (nat && /^#[0-9a-fA-F]{6}$/.test(target.value.trim())) nat.value = target.value.trim();
      return true;
    }
    if (id === 'td-sp-color-native') { const txt = uiCtx.getSelectLayer()?.querySelector('#td-sp-color-input'); if (txt) txt.value = target.value; return true; }
    if (id === 'td-sp-color-input') { const nat = uiCtx.getSelectLayer()?.querySelector('#td-sp-color-native'); if (nat && /^#[0-9a-fA-F]{6}$/.test(target.value.trim())) nat.value = target.value.trim(); return true; }
    if (id === 'td-size-range') {
      if (!state.store.settings.unlockOrbSliders) return true;
      const sz = Math.max(34, Math.min(72, Number(target.value) || 50));
      state.store.settings.orbSize = sz; uiCtx.applyOrbVisualState();
      const label = modalLayerEl?.querySelector("[data-role='orb-size-label']"); if (label) label.textContent = `悬浮球大小 (${sz}px)`;
      return true;
    }
    if (id === 'td-opacity-range') {
      if (!state.store.settings.unlockOrbSliders) return true;
      const val = Math.max(35, Math.min(100, Number(target.value) || 96)) / 100;
      state.store.settings.orbOpacity = val; if (orbEl) orbEl.style.opacity = String(val);
      const label = modalLayerEl?.querySelector("[data-role='opacity-label']"); if (label) label.textContent = `悬浮球透明度 (${Math.round(val * 100)}%)`;
      return true;
    }
    return false;
  },

  handleChange(e) {
    const target = e.target;
    if (!target) return false;
    const id = target.id || '';
    if (id === 'td-orb-img-input') {
      const file = target.files?.[0];
      target.value = '';
      if (!file) return true;
      loadOrbImageForCrop(file).then((res) => {
        if (res.isGif) {
          state.store.settings.orbImage = res.rawUrl;
          state.store.settings.orbImageFit = 'cover';
          saveStore(state.store); uiCtx.renderOrb(); uiCtx.renderModal(); notify('success', 'GIF 悬浮球图片已应用');
        } else {
          state.previewKey = null;
          state.snapshotDetailId = null;
          state.previewCtx = { type: 'orbCrop', img: res.img, zoom: 1, offsetX: 0, offsetY: 0 };
          uiCtx.renderPreviewModal();
        }
      }).catch((err) => { logError('加载悬浮球图片失败', err); notify('error', err.message || '图片加载失败'); });
      return true;
    }
    if (id === 'td-opacity-range' || id === 'td-size-range') { saveStore(state.store); return true; }
    return false;
  },
};
