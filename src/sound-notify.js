import { escapeHtml, notify, logWarn } from './utils.js';
import {
  state, saveStore, DEFAULT_CHAT_SOUND_CONFIG,
  readBackendJsonFile, writeBackendJsonFile, deleteBackendJsonFile, isBackendStorageAvailable,
} from './store.js';
import { ICONS, confirmBySetting } from './ui-common.js';

const MAX_AUDIO_BYTES = 2 * 1024 * 1024;
const SOUND_FILE_NAMES = {
  success: 'taverndeck_sound_success.json',
  error: 'taverndeck_sound_error.json',
};

export const SUCCESS_SOUND_PRESETS = [
  { id: 'dingdong', name: '清脆叮咚' },
  { id: 'marimba', name: '柔和木琴' },
  { id: 'glass', name: '琉璃钟声' },
  { id: 'tech', name: '科技双音' },
  { id: 'harp', name: '暖心竖琴' },
  { id: 'bubble', name: '轻快水滴' },
];

export const ERROR_SOUND_PRESETS = [
  { id: 'alert', name: '低沉警示' },
  { id: 'buzz', name: '双短嗡鸣' },
  { id: 'sigh', name: '柔和叹息' },
  { id: 'wrong', name: '清脆错音' },
  { id: 'radar', name: '雷达提醒' },
];

let audioCtx = null;
let unlockBound = false;
const customAudioCache = { success: null, error: null };
const customAudioLoaded = { success: false, error: false };

export function getChatSoundConfig() {
  const raw = state.store?.settings?.chatSound;
  return Object.assign({}, DEFAULT_CHAT_SOUND_CONFIG, raw && typeof raw === 'object' ? raw : {});
}

function ensureChatSoundConfig() {
  state.store.settings.chatSound = getChatSoundConfig();
  return state.store.settings.chatSound;
}

function getSoundMeta(kind) {
  const meta = state.store?.extensions?.chatSoundMeta?.[kind];
  return meta && typeof meta === 'object' ? meta : null;
}

function setSoundMeta(kind, info) {
  state.store.extensions = state.store.extensions || {};
  const map = (state.store.extensions.chatSoundMeta = state.store.extensions.chatSoundMeta && typeof state.store.extensions.chatSoundMeta === 'object'
    ? state.store.extensions.chatSoundMeta
    : {});
  if (info) map[kind] = info;
  else delete map[kind];
  if (Object.keys(map).length === 0) delete state.store.extensions.chatSoundMeta;
  saveStore(state.store);
}

function getOrCreateAudioCtx() {
  if (typeof window === 'undefined') return null;
  const Ctx = window.AudioContext || window.webkitAudioContext;
  if (!Ctx) return null;
  if (!audioCtx) {
    try { audioCtx = new Ctx(); } catch (e) { return null; }
  }
  if (audioCtx.state === 'suspended') {
    audioCtx.resume().catch(() => {});
  }
  return audioCtx;
}

export function initSoundNotify() {
  if (unlockBound || typeof document === 'undefined') return;
  unlockBound = true;
  const unlock = () => {
    const ctx = getOrCreateAudioCtx();
    if (ctx && ctx.state === 'running') {
      document.removeEventListener('pointerdown', unlock, true);
      document.removeEventListener('keydown', unlock, true);
    }
  };
  document.addEventListener('pointerdown', unlock, true);
  document.addEventListener('keydown', unlock, true);
}

function playTone(ctx, { freq, endFreq = null, type = 'sine', start = 0, dur = 0.2, gain = 0.25, attack = 0.012 }) {
  const now = ctx.currentTime + start;
  const osc = ctx.createOscillator();
  const g = ctx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(Math.max(40, freq), now);
  if (endFreq !== null) {
    osc.frequency.exponentialRampToValueAtTime(Math.max(40, endFreq), now + dur);
  }
  g.gain.setValueAtTime(0.0001, now);
  g.gain.linearRampToValueAtTime(Math.max(0.001, gain), now + Math.min(attack, dur * 0.4));
  g.gain.exponentialRampToValueAtTime(0.0001, now + dur);
  osc.connect(g);
  g.connect(ctx.destination);
  osc.start(now);
  osc.stop(now + dur + 0.03);
}

function playBuiltinPreset(presetId, vol = 0.65) {
  const ctx = getOrCreateAudioCtx();
  if (!ctx) return false;
  const v = Math.max(0.02, Math.min(1, Number(vol) || 0.65));

  switch (presetId) {
    case 'dingdong':
      playTone(ctx, { freq: 587.33, type: 'sine', start: 0, dur: 0.24, gain: 0.26 * v });
      playTone(ctx, { freq: 880, type: 'sine', start: 0.12, dur: 0.42, gain: 0.24 * v });
      break;
    case 'marimba':
      playTone(ctx, { freq: 523.25, type: 'triangle', start: 0, dur: 0.14, gain: 0.30 * v, attack: 0.005 });
      playTone(ctx, { freq: 659.25, type: 'triangle', start: 0.09, dur: 0.16, gain: 0.28 * v, attack: 0.005 });
      playTone(ctx, { freq: 783.99, type: 'triangle', start: 0.18, dur: 0.28, gain: 0.26 * v, attack: 0.005 });
      break;
    case 'glass':
      playTone(ctx, { freq: 1046.5, type: 'sine', start: 0, dur: 0.55, gain: 0.20 * v });
      playTone(ctx, { freq: 2093, type: 'sine', start: 0, dur: 0.35, gain: 0.09 * v });
      playTone(ctx, { freq: 1318.5, type: 'sine', start: 0.10, dur: 0.52, gain: 0.16 * v });
      break;
    case 'tech':
      playTone(ctx, { freq: 660, endFreq: 740, type: 'triangle', start: 0, dur: 0.09, gain: 0.22 * v });
      playTone(ctx, { freq: 990, type: 'sine', start: 0.08, dur: 0.18, gain: 0.22 * v });
      break;
    case 'harp':
      [523.25, 659.25, 783.99, 1046.5].forEach((f, i) => {
        playTone(ctx, { freq: f, type: 'sine', start: i * 0.065, dur: 0.45, gain: (0.20 - i * 0.02) * v });
      });
      break;
    case 'bubble':
      playTone(ctx, { freq: 420, endFreq: 980, type: 'sine', start: 0, dur: 0.14, gain: 0.26 * v, attack: 0.008 });
      playTone(ctx, { freq: 680, endFreq: 1240, type: 'sine', start: 0.11, dur: 0.13, gain: 0.18 * v, attack: 0.008 });
      break;
    case 'alert':
      playTone(ctx, { freq: 392, endFreq: 261.63, type: 'triangle', start: 0, dur: 0.22, gain: 0.30 * v });
      playTone(ctx, { freq: 246.94, endFreq: 196, type: 'triangle', start: 0.18, dur: 0.30, gain: 0.28 * v });
      break;
    case 'buzz':
      playTone(ctx, { freq: 185, type: 'sawtooth', start: 0, dur: 0.11, gain: 0.16 * v, attack: 0.006 });
      playTone(ctx, { freq: 165, type: 'sawtooth', start: 0.16, dur: 0.14, gain: 0.16 * v, attack: 0.006 });
      break;
    case 'sigh':
      playTone(ctx, { freq: 520, endFreq: 220, type: 'sine', start: 0, dur: 0.38, gain: 0.24 * v });
      break;
    case 'wrong':
      playTone(ctx, { freq: 349.23, type: 'square', start: 0, dur: 0.10, gain: 0.12 * v, attack: 0.005 });
      playTone(ctx, { freq: 233.08, type: 'square', start: 0.11, dur: 0.22, gain: 0.12 * v, attack: 0.005 });
      break;
    case 'radar':
      [0, 0.14, 0.28].forEach((t) => {
        playTone(ctx, { freq: 720, endFreq: 600, type: 'sine', start: t, dur: 0.09, gain: 0.20 * v, attack: 0.005 });
      });
      break;
    default:
      playTone(ctx, { freq: 660, type: 'sine', start: 0, dur: 0.22, gain: 0.22 * v });
      break;
  }
  return true;
}

async function ensureCustomAudioDataUrl(kind) {
  if (customAudioCache[kind]) return customAudioCache[kind];
  const meta = getSoundMeta(kind);
  if (!meta) return '';
  if (customAudioLoaded[kind] && !meta.fileName) return '';
  customAudioLoaded[kind] = true;
  try {
    const doc = await readBackendJsonFile(SOUND_FILE_NAMES[kind], meta.fileName || '');
    if (doc && typeof doc.dataUrl === 'string' && doc.dataUrl.startsWith('data:audio/')) {
      customAudioCache[kind] = doc.dataUrl;
      return doc.dataUrl;
    }
  } catch (e) {
    logWarn(`读取自定义${kind === 'success' ? '成功' : '失败'}提示音失败`, e);
  }
  return '';
}

async function playDataUrlAudio(dataUrl, volume = 0.7) {
  const v = Math.max(0, Math.min(1, Number(volume) ?? 0.7));
  if (typeof Audio !== 'undefined') {
    try {
      const audio = new Audio(dataUrl);
      audio.volume = v;
      await audio.play();
      return true;
    } catch (e) {
      // Fall through to Web Audio decodeAudioData for strict WebViews
    }
  }
  const ctx = getOrCreateAudioCtx();
  if (!ctx) return false;
  const res = await fetch(dataUrl);
  const arrBuf = await res.arrayBuffer();
  const decoded = await ctx.decodeAudioData(arrBuf);
  const src = ctx.createBufferSource();
  const gain = ctx.createGain();
  src.buffer = decoded;
  gain.gain.value = v;
  src.connect(gain);
  gain.connect(ctx.destination);
  src.start(0);
  return true;
}

export async function previewChatSound(kind, presetOverride = null) {
  const cfg = getChatSoundConfig();
  const isSuccess = kind !== 'error';
  const presetId = presetOverride || (isSuccess ? cfg.successPreset : cfg.errorPreset);
  const vol = isSuccess ? cfg.successVolume : cfg.errorVolume;
  if (presetId === 'custom') {
    const dataUrl = await ensureCustomAudioDataUrl(isSuccess ? 'success' : 'error');
    if (!dataUrl) {
      notify('warning', '尚未上传自定义音频，已回退试听内置提示音');
      playBuiltinPreset(isSuccess ? 'dingdong' : 'alert', vol);
      return false;
    }
    try {
      return await playDataUrlAudio(dataUrl, vol);
    } catch (e) {
      notify('warning', `播放自定义音频失败（可能被浏览器自动播放策略拦截）: ${e?.message || e}`);
      return false;
    }
  }
  return playBuiltinPreset(presetId, vol);
}

export function playChatSound(kind, opts = {}) {
  const cfg = getChatSoundConfig();
  const isSuccess = kind !== 'error';
  if (isSuccess && !cfg.enableSuccess) return false;
  if (!isSuccess && !cfg.enableError) return false;
  if (cfg.onlyWhenHidden && typeof document !== 'undefined' && !document.hidden) return false;
  previewChatSound(isSuccess ? 'success' : 'error').catch(() => {});
  return true;
}

function fileToDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('读取音频文件失败'));
    reader.readAsDataURL(file);
  });
}

function formatSize(bytes) {
  const b = Number(bytes) || 0;
  if (b < 1024) return `${b} B`;
  if (b < 1024 * 1024) return `${(b / 1024).toFixed(1)} KB`;
  return `${(b / (1024 * 1024)).toFixed(2)} MB`;
}

export async function uploadCustomChatSound(kind, file) {
  if (!file) return false;
  const k = kind === 'error' ? 'error' : 'success';
  if (file.size > MAX_AUDIO_BYTES) {
    throw new Error(`音频文件过大（${formatSize(file.size)}），请控制在 2 MB 以内`);
  }
  if (!isBackendStorageAvailable()) {
    throw new Error('当前环境不支持后端文件存储（ST / TT 扩展存储均不可用）');
  }
  const rawDataUrl = await fileToDataUrl(file);
  let mime = file.type || '';
  if (!mime.startsWith('audio/')) {
    const ext = String(file.name || '').split('.').pop()?.toLowerCase() || '';
    const extMap = { mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', m4a: 'audio/mp4', webm: 'audio/webm', aac: 'audio/aac', flac: 'audio/flac' };
    mime = extMap[ext] || 'audio/mpeg';
  }
  const dataUrl = rawDataUrl.startsWith('data:audio/')
    ? rawDataUrl
    : rawDataUrl.replace(/^data:[^;]*;/, `data:${mime};`);

  const prevMeta = getSoundMeta(k);
  const doc = {
    app: 'TavernDeckSound',
    kind: k,
    origName: String(file.name || 'custom-sound'),
    mime,
    size: file.size,
    dataUrl,
    updatedAt: Date.now(),
  };
  const saved = await writeBackendJsonFile(SOUND_FILE_NAMES[k], doc, { prevFileName: prevMeta?.fileName || '' });
  customAudioCache[k] = dataUrl;
  customAudioLoaded[k] = true;
  setSoundMeta(k, {
    fileName: saved.fileName,
    origName: doc.origName,
    mime,
    bytes: file.size,
    updatedAt: doc.updatedAt,
  });
  const cfg = ensureChatSoundConfig();
  if (k === 'success') cfg.successPreset = 'custom';
  else cfg.errorPreset = 'custom';
  saveStore(state.store);
  return doc;
}

export async function clearCustomChatSound(kind) {
  const k = kind === 'error' ? 'error' : 'success';
  const prevMeta = getSoundMeta(k);
  customAudioCache[k] = null;
  customAudioLoaded[k] = false;
  await deleteBackendJsonFile(SOUND_FILE_NAMES[k], prevMeta?.fileName || '');
  setSoundMeta(k, null);
  const cfg = ensureChatSoundConfig();
  if (k === 'success' && cfg.successPreset === 'custom') cfg.successPreset = 'dingdong';
  if (k === 'error' && cfg.errorPreset === 'custom') cfg.errorPreset = 'alert';
  saveStore(state.store);
}

export function formatSoundBadgeText() {
  const cfg = getChatSoundConfig();
  if (cfg.enableSuccess && cfg.enableError) return '成功 + 失败';
  if (cfg.enableSuccess) return '仅成功';
  if (cfg.enableError) return '仅失败';
  return '已关闭';
}

function renderSoundChannelBlockHtml(kind, cfg) {
  const isSuccess = kind !== 'error';
  const enabled = isSuccess ? cfg.enableSuccess : cfg.enableError;
  const preset = isSuccess ? cfg.successPreset : cfg.errorPreset;
  const vol = Math.round((isSuccess ? cfg.successVolume : cfg.errorVolume) * 100);
  const presets = isSuccess ? SUCCESS_SOUND_PRESETS : ERROR_SOUND_PRESETS;
  const meta = getSoundMeta(kind);
  const hasCustom = !!meta?.fileName;
  const opts = [
    ...presets.map((p) => `<option value='${escapeHtml(p.id)}' ${preset === p.id ? 'selected' : ''}>${escapeHtml(p.name)}</option>`),
    `<option value='custom' ${preset === 'custom' ? 'selected' : ''} ${hasCustom ? '' : 'disabled'}>自定义音频${hasCustom ? ` (${escapeHtml(meta.origName || '已上传')})` : ' (未上传)'}</option>`,
  ].join('');

  return `
    <div class='td-size-box' style='gap:7px;'>
      <div class='td-size-box-head'>
        <span class='td-setting-title'>${isSuccess ? '正文生成成功提示音' : '正文生成失败提示音'}</span>
        <button type='button' class='td-switch sm ${enabled ? 'on' : ''}' data-action='snd-toggle-enable' data-kind='${kind}'></button>
      </div>
      <div style='display:flex;align-items:center;gap:6px;'>
        <select class='td-select' data-action='snd-change-preset' data-kind='${kind}' style='flex:1 1 0;width:auto;'>${opts}</select>
        <button type='button' class='td-btn sm' data-action='snd-preview' data-kind='${kind}' style='height:30px;'>试听</button>
      </div>
      <div style='display:flex;align-items:center;gap:8px;'>
        <span class='td-label' style='font-size:11px;flex-shrink:0;'>音量</span>
        <input type='range' class='td-range' min='5' max='100' step='5' value='${vol}' data-action='snd-change-vol' data-kind='${kind}' style='flex:1;height:22px;' />
        <span class='td-font-val' data-role='snd-vol-val-${kind}'>${vol}%</span>
      </div>
      <div style='display:flex;align-items:center;gap:6px;flex-wrap:wrap;padding-top:4px;border-top:1px dashed var(--td-border);'>
        <button type='button' class='td-btn xs' data-action='snd-pick-file' data-kind='${kind}'>${ICONS.upload} 上传音频 (≤2MB)</button>
        <input type='file' accept='audio/*,.mp3,.wav,.ogg,.m4a,.webm' data-role='snd-file-${kind}' data-kind='${kind}' style='display:none;' />
        ${hasCustom ? `
          <span style='font-size:11px;color:var(--td-text-muted);flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;' title='${escapeHtml(meta.origName || '')}'>${escapeHtml(meta.origName || '自定义音频')} (${formatSize(meta.bytes)})</span>
          <button type='button' class='td-btn xs danger' data-action='snd-del-custom' data-kind='${kind}'>${ICONS.trash} 清除</button>`
          : `<span style='font-size:11px;color:var(--td-text-dim);'>存后端独立文件，ST / TT 双端通用</span>`}
      </div>
    </div>`;
}

export function renderAssistSoundSectionHtml(m) {
  const cfg = getChatSoundConfig();
  const hasAny = cfg.enableSuccess || cfg.enableError;
  return `
    <details class='td-storage-card td-storage-module' ${m.secSoundOpen ? 'open' : ''}>
      <summary class='td-storage-card-head td-storage-module-head' data-action='assist-toggle-sec' data-sec='secSoundOpen'>
        <span class='td-storage-module-title'>酒馆正文提示音（成功 / 失败）</span>
        <span class='td-mode-tag ${hasAny ? 'ok' : 'is-ignored'}' data-role='assist-sound-badge'>${escapeHtml(formatSoundBadgeText())}</span>
      </summary>
      <div class='td-storage-module-body'>
        ${renderSoundChannelBlockHtml('success', cfg)}
        ${renderSoundChannelBlockHtml('error', cfg)}
        <div style='display:flex;align-items:center;gap:14px;flex-wrap:wrap;padding:2px 2px 0;font-size:12px;'>
          <label class='td-regex-chk'><input type='checkbox' class='td-checkbox sm' data-action='snd-toggle-opt' data-key='onlyWhenHidden' ${cfg.onlyWhenHidden ? 'checked' : ''} /><span>仅后台 / 切出页面时播放</span></label>
          <label class='td-regex-chk'><input type='checkbox' class='td-checkbox sm' data-action='snd-toggle-opt' data-key='muteOnAutoRetry' ${cfg.muteOnAutoRetry !== false ? 'checked' : ''} /><span>自动重试期间不响失败音</span></label>
        </div>
        <div style='font-size:11px;color:var(--td-text-muted);line-height:1.4;'>内置提示音采用 Web Audio 实时合成（零外链，ST/TT 离线立即可用）；手动点击「停止生成」不会触发失败提示音。</div>
      </div>
    </details>`;
}

export function handleAssistSoundClick(actionEl, action, uiCtx) {
  if (!action.startsWith('snd-')) return false;
  const kind = actionEl.getAttribute('data-kind') === 'error' ? 'error' : 'success';
  const modalLayerEl = uiCtx.getModalLayer();

  if (action === 'snd-toggle-enable') {
    const cfg = ensureChatSoundConfig();
    const field = kind === 'success' ? 'enableSuccess' : 'enableError';
    cfg[field] = !cfg[field];
    saveStore(state.store);
    actionEl.classList.toggle('on', cfg[field]);
    const badge = modalLayerEl?.querySelector("[data-role='assist-sound-badge']");
    if (badge) {
      badge.textContent = formatSoundBadgeText();
      badge.className = `td-mode-tag ${(cfg.enableSuccess || cfg.enableError) ? 'ok' : 'is-ignored'}`;
    }
    if (cfg[field]) previewChatSound(kind).catch(() => {});
    return true;
  }
  if (action === 'snd-preview') {
    previewChatSound(kind).catch(() => {});
    return true;
  }
  if (action === 'snd-pick-file') {
    modalLayerEl?.querySelector(`[data-role='snd-file-${kind}']`)?.click();
    return true;
  }
  if (action === 'snd-del-custom') {
    confirmBySetting('deleteData', {
      title: '清除自定义音频确认',
      message: `确定删除已上传的${kind === 'success' ? '成功' : '失败'}自定义提示音并恢复内置音频吗？`,
      confirmText: '确认清除',
      onConfirm: () => {
        clearCustomChatSound(kind)
          .then(() => { uiCtx.renderModal(); notify('info', '已清除自定义提示音'); })
          .catch((err) => notify('error', `清除失败: ${err?.message || err}`));
      },
    });
    return true;
  }
  if (action === 'snd-toggle-opt') {
    const key = actionEl.getAttribute('data-key');
    if (key === 'onlyWhenHidden' || key === 'muteOnAutoRetry') {
      const cfg = ensureChatSoundConfig();
      cfg[key] = !!actionEl.checked;
      saveStore(state.store);
    }
    return true;
  }
  return false;
}

export function handleAssistSoundInput(e) {
  const el = e?.target?.closest?.("[data-action='snd-change-vol']");
  if (!el) return false;
  const kind = el.getAttribute('data-kind') === 'error' ? 'error' : 'success';
  const pct = Math.max(0, Math.min(100, Number(el.value) || 0));
  const cfg = ensureChatSoundConfig();
  if (kind === 'success') cfg.successVolume = Number((pct / 100).toFixed(2));
  else cfg.errorVolume = Number((pct / 100).toFixed(2));
  saveStore(state.store);
  const valEl = el.parentElement?.querySelector(`[data-role='snd-vol-val-${kind}']`);
  if (valEl) valEl.textContent = `${pct}%`;
  return true;
}

export function handleAssistSoundChange(e, uiCtx) {
  const target = e?.target;
  if (!target) return false;
  if (target.matches("[data-action='snd-change-preset']")) {
    const kind = target.getAttribute('data-kind') === 'error' ? 'error' : 'success';
    const cfg = ensureChatSoundConfig();
    if (kind === 'success') cfg.successPreset = target.value;
    else cfg.errorPreset = target.value;
    saveStore(state.store);
    previewChatSound(kind, target.value).catch(() => {});
    return true;
  }
  if (target.matches("input[type='file'][data-role^='snd-file-']")) {
    const kind = target.getAttribute('data-kind') === 'error' ? 'error' : 'success';
    const file = target.files?.[0];
    target.value = '';
    if (!file) return true;
    notify('info', `正在上传并保存「${file.name}」...`);
    uploadCustomChatSound(kind, file)
      .then(() => {
        uiCtx.renderModal();
        notify('success', `已保存并启用自定义${kind === 'success' ? '成功' : '失败'}提示音`);
        previewChatSound(kind, 'custom').catch(() => {});
      })
      .catch((err) => notify('error', `上传失败: ${err?.message || err}`));
    return true;
  }
  return false;
}
