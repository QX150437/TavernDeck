import { escapeHtml, notify, logWarn } from './utils.js';
import {
  state, saveStore, writeBackendBinaryBlob, readBackendBinaryBlob, deleteBackendBinaryBlob,
} from './store.js';
import { ICONS, confirmBySetting, withBtnLoading } from './ui-common.js';

export const SUCCESS_SOUND_PRESETS = [
  { id: 'dingdong', name: '清脆叮咚' },
  { id: 'marimba', name: '柔和木琴' },
  { id: 'chime', name: '琉璃钟声' },
  { id: 'tech_dual', name: '科技双音' },
  { id: 'harp', name: '暖心竖琴' },
  { id: 'droplet', name: '轻快水滴' },
];

export const ERROR_SOUND_PRESETS = [
  { id: 'low_alert', name: '低沉警示' },
  { id: 'double_buzz', name: '双短嗡鸣' },
  { id: 'soft_sigh', name: '柔和叹息' },
  { id: 'crisp_err', name: '清脆错音' },
  { id: 'radar', name: '雷达提醒' },
];

const MAX_AUDIO_BYTES = 5 * 1024 * 1024;
const COOLDOWN_MS = 1200;

let sharedAudioCtx = null;
let unlockBound = false;
let lastPlayAt = { success: 0, error: 0 };
const customAudioUrlCache = { success: '', error: '' };
const customAudioFileCache = { success: '', error: '' };
let activeHtmlAudio = null;

function getDefaultSoundCfg() {
  return {
    successEnabled: false,
    successPreset: 'dingdong',
    successCustom: null,
    errorEnabled: false,
    errorPreset: 'low_alert',
    errorCustom: null,
    volume: 65,
    onlyWhenHidden: false,
  };
}

export function getChatSoundConfig() {
  const raw = state.store?.settings?.chatSound;
  const def = getDefaultSoundCfg();
  if (!raw || typeof raw !== 'object') return def;
  const vol = Number(raw.volume);
  return {
    successEnabled: !!raw.successEnabled,
    successPreset: SUCCESS_SOUND_PRESETS.some((p) => p.id === raw.successPreset) ? raw.successPreset : 'dingdong',
    successCustom: raw.successCustom && raw.successCustom.fileName ? raw.successCustom : null,
    errorEnabled: !!raw.errorEnabled,
    errorPreset: ERROR_SOUND_PRESETS.some((p) => p.id === raw.errorPreset) ? raw.errorPreset : 'low_alert',
    errorCustom: raw.errorCustom && raw.errorCustom.fileName ? raw.errorCustom : null,
    volume: (!Number.isNaN(vol) && vol >= 0 && vol <= 100) ? Math.round(vol) : 65,
    onlyWhenHidden: !!raw.onlyWhenHidden,
  };
}

function saveChatSoundConfig(next) {
  state.store.settings.chatSound = Object.assign(getDefaultSoundCfg(), next);
  saveStore(state.store);
}

function getOrCreateAudioCtx() {
  if (typeof window === 'undefined') return null;
  const Ctx = window.AudioContext || window.webkitAudioContext;
  if (!Ctx) return null;
  if (!sharedAudioCtx || sharedAudioCtx.state === 'closed') {
    sharedAudioCtx = new Ctx();
  }
  return sharedAudioCtx;
}

export function unlockAudioContextOnce() {
  if (unlockBound || typeof document === 'undefined') return;
  unlockBound = true;
  const unlock = () => {
    try {
      const ctx = getOrCreateAudioCtx();
      if (ctx && ctx.state === 'suspended') {
        ctx.resume().catch(() => {});
      }
    } catch (e) {}
    document.removeEventListener('pointerdown', unlock, true);
    document.removeEventListener('keydown', unlock, true);
  };
  document.addEventListener('pointerdown', unlock, true);
  document.addEventListener('keydown', unlock, true);
}

function scheduleTone(ctx, masterGain, freq, startOffset, duration, type = 'sine', peak = 0.85, slideTo = 0) {
  const t0 = ctx.currentTime + startOffset;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, t0);
  if (slideTo > 0) {
    osc.frequency.exponentialRampToValueAtTime(Math.max(40, slideTo), t0 + duration);
  }
  gain.gain.setValueAtTime(0.0001, t0);
  gain.gain.linearRampToValueAtTime(Math.max(0.001, peak), t0 + Math.min(0.02, duration * 0.25));
  gain.gain.exponentialRampToValueAtTime(0.0001, t0 + duration);
  osc.connect(gain);
  gain.connect(masterGain);
  osc.start(t0);
  osc.stop(t0 + duration + 0.03);
}

function playSynthPreset(kind, presetId, volume01) {
  const ctx = getOrCreateAudioCtx();
  if (!ctx) throw new Error('当前环境不支持 Web Audio API');
  if (ctx.state === 'suspended') {
    ctx.resume().catch(() => {});
  }
  const master = ctx.createGain();
  master.gain.setValueAtTime(Math.max(0.01, Math.min(1, volume01)), ctx.currentTime);
  master.connect(ctx.destination);

  if (kind === 'success') {
    if (presetId === 'marimba') {
      scheduleTone(ctx, master, 523.25, 0, 0.16, 'triangle', 0.8);
      scheduleTone(ctx, master, 659.25, 0.09, 0.18, 'triangle', 0.78);
      scheduleTone(ctx, master, 783.99, 0.18, 0.26, 'triangle', 0.72);
    } else if (presetId === 'chime') {
      scheduleTone(ctx, master, 880, 0, 0.55, 'sine', 0.65);
      scheduleTone(ctx, master, 1760, 0, 0.35, 'sine', 0.25);
      scheduleTone(ctx, master, 1318.51, 0.11, 0.6, 'sine', 0.55);
    } else if (presetId === 'tech_dual') {
      scheduleTone(ctx, master, 740, 0, 0.09, 'sine', 0.7);
      scheduleTone(ctx, master, 1108.73, 0.1, 0.16, 'sine', 0.8);
    } else if (presetId === 'harp') {
      [523.25, 659.25, 783.99, 1046.5].forEach((f, i) => {
        scheduleTone(ctx, master, f, i * 0.065, 0.42, 'triangle', 0.48);
      });
    } else if (presetId === 'droplet') {
      scheduleTone(ctx, master, 420, 0, 0.12, 'sine', 0.75, 980);
      scheduleTone(ctx, master, 660, 0.11, 0.18, 'sine', 0.6, 1320);
    } else {
      scheduleTone(ctx, master, 659.25, 0, 0.18, 'sine', 0.78);
      scheduleTone(ctx, master, 987.77, 0.11, 0.34, 'sine', 0.7);
    }
  } else {
    if (presetId === 'double_buzz') {
      scheduleTone(ctx, master, 220, 0, 0.12, 'sawtooth', 0.38, 195);
      scheduleTone(ctx, master, 185, 0.17, 0.18, 'sawtooth', 0.42, 160);
    } else if (presetId === 'soft_sigh') {
      scheduleTone(ctx, master, 440, 0, 0.24, 'triangle', 0.55, 290);
      scheduleTone(ctx, master, 290, 0.2, 0.32, 'sine', 0.48, 210);
    } else if (presetId === 'crisp_err') {
      scheduleTone(ctx, master, 520, 0, 0.1, 'square', 0.28);
      scheduleTone(ctx, master, 310, 0.11, 0.2, 'square', 0.32);
    } else if (presetId === 'radar') {
      scheduleTone(ctx, master, 780, 0, 0.14, 'triangle', 0.52);
      scheduleTone(ctx, master, 580, 0.18, 0.18, 'triangle', 0.52);
      scheduleTone(ctx, master, 420, 0.38, 0.24, 'triangle', 0.5);
    } else {
      scheduleTone(ctx, master, 320, 0, 0.18, 'triangle', 0.72, 240);
      scheduleTone(ctx, master, 240, 0.16, 0.28, 'triangle', 0.68, 175);
    }
  }
}

async function resolveCustomAudioUrl(kind, customMeta) {
  if (!customMeta?.fileName) return '';
  if (customAudioFileCache[kind] === customMeta.fileName && customAudioUrlCache[kind]) {
    return customAudioUrlCache[kind];
  }
  const blob = await readBackendBinaryBlob(customMeta.fileName, customMeta.mime || '');
  if (!blob) return '';
  if (customAudioUrlCache[kind]) {
    try { URL.revokeObjectURL(customAudioUrlCache[kind]); } catch (e) {}
  }
  customAudioFileCache[kind] = customMeta.fileName;
  customAudioUrlCache[kind] = URL.createObjectURL(blob);
  return customAudioUrlCache[kind];
}

function clearCustomAudioCache(kind) {
  if (customAudioUrlCache[kind]) {
    try { URL.revokeObjectURL(customAudioUrlCache[kind]); } catch (e) {}
  }
  customAudioUrlCache[kind] = '';
  customAudioFileCache[kind] = '';
}

export async function playChatSound(kind, opts = {}) {
  const k = kind === 'error' ? 'error' : 'success';
  const cfg = getChatSoundConfig();
  const forcePreview = !!opts.preview;
  if (!forcePreview) {
    if (k === 'success' && !cfg.successEnabled) return false;
    if (k === 'error' && !cfg.errorEnabled) return false;
    if (cfg.onlyWhenHidden && typeof document !== 'undefined' && !document.hidden) return false;
    const now = Date.now();
    if (now - (lastPlayAt[k] || 0) < COOLDOWN_MS) return false;
    lastPlayAt[k] = now;
  }

  const vol01 = Math.max(0.02, Math.min(1, (cfg.volume ?? 65) / 100));
  const customMeta = k === 'success' ? cfg.successCustom : cfg.errorCustom;
  const presetId = k === 'success' ? cfg.successPreset : cfg.errorPreset;

  try {
    if (customMeta?.fileName) {
      const url = await resolveCustomAudioUrl(k, customMeta);
      if (url) {
        if (activeHtmlAudio) {
          try { activeHtmlAudio.pause(); } catch (e) {}
        }
        const audio = new Audio(url);
        audio.volume = vol01;
        activeHtmlAudio = audio;
        await audio.play();
        return true;
      }
      if (forcePreview) notify('warning', '未读取到自定义音频文件，已改用内置提示音试听');
    }
    playSynthPreset(k, presetId, vol01);
    return true;
  } catch (err) {
    logWarn(`播放${k === 'success' ? '成功' : '失败'}提示音失败`, err);
    if (forcePreview) {
      notify('warning', `无法播放音频：${err?.message || '请检查浏览器自动播放或静音设置'}`);
    }
    return false;
  }
}

function formatSoundBadge(cfg) {
  if (cfg.successEnabled && cfg.errorEnabled) return `成功+失败 · ${cfg.volume}%`;
  if (cfg.successEnabled) return `仅成功 · ${cfg.volume}%`;
  if (cfg.errorEnabled) return `仅失败 · ${cfg.volume}%`;
  return '已关闭';
}

function renderSoundRowHtml(kind, cfg) {
  const isOk = kind === 'success';
  const enabled = isOk ? cfg.successEnabled : cfg.errorEnabled;
  const preset = isOk ? cfg.successPreset : cfg.errorPreset;
  const custom = isOk ? cfg.successCustom : cfg.errorCustom;
  const presets = isOk ? SUCCESS_SOUND_PRESETS : ERROR_SOUND_PRESETS;
  const optsHtml = presets.map((p) => `<option value='${escapeHtml(p.id)}' ${p.id === preset ? 'selected' : ''}>${escapeHtml(p.name)}</option>`).join('');
  const sizeKb = custom?.bytes ? ` (${Math.max(1, Math.round(custom.bytes / 1024))} KB)` : '';

  return `
    <div class='td-size-box' style='gap:7px;'>
      <div class='td-size-box-head'>
        <div>
          <div class='td-setting-title'>${isOk ? '正文成功提示音' : '正文失败提示音'}</div>
          <div class='td-setting-desc'>${isOk ? '酒馆主对话正常完成回复时播放' : '网络断开、报错、空回或超时时播放（手动停止不响）'}</div>
        </div>
        <button type='button' class='td-switch ${enabled ? 'on' : ''}' data-action='sound-toggle' data-kind='${kind}'></button>
      </div>
      <div style='display:flex;align-items:center;gap:6px;flex-wrap:wrap;'>
        <select class='td-select' data-action='sound-preset' data-kind='${kind}' style='flex:1 1 130px;width:auto;' ${custom ? 'disabled' : ''}>${optsHtml}</select>
        <button type='button' class='td-btn sm' data-action='sound-test' data-kind='${kind}' style='height:30px;'>${ICONS.play} 试听</button>
        <button type='button' class='td-btn sm' data-action='sound-upload-trigger' data-kind='${kind}' style='height:30px;'>${ICONS.upload} 上传音频</button>
        <input type='file' id='td-sound-file-${kind}' accept='audio/*,.mp3,.wav,.ogg,.m4a,.webm' data-kind='${kind}' style='display:none;' />
      </div>
      ${custom ? `
        <div style='display:flex;align-items:center;justify-content:space-between;gap:6px;padding:5px 8px;border-radius:8px;background:var(--td-bg-solid);border:1px dashed var(--td-accent);font-size:11.5px;'>
          <span style='overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1;' title='${escapeHtml(custom.name || custom.fileName)}'>当前自定义：${escapeHtml(custom.name || '自定义音频')}${sizeKb}</span>
          <button type='button' class='td-btn xs danger' data-action='sound-clear-custom' data-kind='${kind}'>移除并用内置</button>
        </div>` : ''}
    </div>`;
}

export function renderAssistSoundSectionHtml(m) {
  const cfg = getChatSoundConfig();
  const anyOn = cfg.successEnabled || cfg.errorEnabled;
  return `
    <details class='td-storage-card td-storage-module' ${m.secSoundOpen ? 'open' : ''}>
      <summary class='td-storage-card-head td-storage-module-head' data-action='assist-toggle-sec' data-sec='secSoundOpen'>
        <span class='td-storage-module-title'>酒馆正文提示音（成功 / 失败）</span>
        <span class='td-mode-tag ${anyOn ? 'ok' : 'is-ignored'}' data-role='assist-sound-badge'>${escapeHtml(formatSoundBadge(cfg))}</span>
      </summary>
      <div class='td-storage-module-body'>
        ${renderSoundRowHtml('success', cfg)}
        ${renderSoundRowHtml('error', cfg)}
        <div class='td-size-box' style='gap:6px;'>
          <div style='display:flex;align-items:center;justify-content:space-between;gap:8px;'>
            <span class='td-setting-title'>提示音音量</span>
            <span class='td-count-tag' data-role='sound-vol-val'>${cfg.volume}%</span>
          </div>
          <input type='range' class='td-range' id='td-sound-volume' min='5' max='100' step='1' value='${cfg.volume}' />
          <div style='display:flex;align-items:center;gap:6px;font-size:12px;'>
            <input type='checkbox' class='td-checkbox sm' data-action='sound-toggle-hidden-only' ${cfg.onlyWhenHidden ? 'checked' : ''} />
            <span>仅在页面切到后台 / 失焦时播放提示音</span>
          </div>
          <div style='font-size:11px;color:var(--td-text-muted);line-height:1.4;'>内置提示音由浏览器本地合成，零依赖适配 ST 与 TT；自定义音频（≤5MB）保存至后端文件 / TT 扩展存储。自动重试期间不会重复响失败音。</div>
        </div>
      </div>
    </details>`;
}

function syncSoundBadgeDom(modalLayerEl) {
  const cfg = getChatSoundConfig();
  const badge = modalLayerEl?.querySelector("[data-role='assist-sound-badge']");
  if (badge) {
    badge.textContent = formatSoundBadge(cfg);
    badge.className = `td-mode-tag ${(cfg.successEnabled || cfg.errorEnabled) ? 'ok' : 'is-ignored'}`;
  }
}

export function handleSoundAssistClick(e, actionEl, action, modalLayerEl) {
  if (!action.startsWith('sound-')) return false;
  const cfg = getChatSoundConfig();

  if (action === 'sound-toggle') {
    const k = actionEl.getAttribute('data-kind') === 'error' ? 'error' : 'success';
    const key = k === 'success' ? 'successEnabled' : 'errorEnabled';
    cfg[key] = !cfg[key];
    saveChatSoundConfig(cfg);
    actionEl.classList.toggle('on', !!cfg[key]);
    syncSoundBadgeDom(modalLayerEl);
    if (cfg[key]) unlockAudioContextOnce();
    notify('info', `已${cfg[key] ? '开启' : '关闭'}酒馆正文${k === 'success' ? '成功' : '失败'}提示音`);
    return true;
  }
  if (action === 'sound-test') {
    const k = actionEl.getAttribute('data-kind') === 'error' ? 'error' : 'success';
    unlockAudioContextOnce();
    withBtnLoading(actionEl, () => playChatSound(k, { preview: true }), '播放中');
    return true;
  }
  if (action === 'sound-upload-trigger') {
    const k = actionEl.getAttribute('data-kind') === 'error' ? 'error' : 'success';
    modalLayerEl?.querySelector(`#td-sound-file-${k}`)?.click();
    return true;
  }
  if (action === 'sound-clear-custom') {
    const k = actionEl.getAttribute('data-kind') === 'error' ? 'error' : 'success';
    const customKey = k === 'success' ? 'successCustom' : 'errorCustom';
    const oldMeta = cfg[customKey];
    if (!oldMeta) return true;
    confirmBySetting('deleteData', {
      title: '移除自定义提示音',
      message: `确定移除自定义${k === 'success' ? '成功' : '失败'}提示音「${oldMeta.name || '自定义音频'}」并恢复使用内置提示音吗？`,
      confirmText: '确认移除',
      onConfirm: () => {
        deleteBackendBinaryBlob(oldMeta.fileName).catch(() => {});
        clearCustomAudioCache(k);
        cfg[customKey] = null;
        saveChatSoundConfig(cfg);
        uiCtxRefRenderAssist();
        notify('info', '已移除自定义音频并恢复内置提示音');
      },
    });
    return true;
  }
  if (action === 'sound-toggle-hidden-only') {
    cfg.onlyWhenHidden = !!actionEl.checked;
    saveChatSoundConfig(cfg);
    return true;
  }
  return false;
}

let renderAssistCb = null;
export function registerSoundAssistRenderer(fn) {
  renderAssistCb = typeof fn === 'function' ? fn : null;
}
function uiCtxRefRenderAssist() {
  if (renderAssistCb) renderAssistCb();
}

export function handleSoundAssistInput(e, modalLayerEl) {
  const t = e?.target;
  if (!t || t.id !== 'td-sound-volume') return false;
  const vol = Math.max(5, Math.min(100, Math.round(Number(t.value) || 65)));
  const cfg = getChatSoundConfig();
  cfg.volume = vol;
  saveChatSoundConfig(cfg);
  const valEl = modalLayerEl?.querySelector("[data-role='sound-vol-val']");
  if (valEl) valEl.textContent = `${vol}%`;
  syncSoundBadgeDom(modalLayerEl);
  return true;
}

export function handleSoundAssistChange(e, modalLayerEl) {
  const t = e?.target;
  if (!t) return false;
  if (t.matches?.("[data-action='sound-preset']")) {
    const k = t.getAttribute('data-kind') === 'error' ? 'error' : 'success';
    const cfg = getChatSoundConfig();
    if (k === 'success') cfg.successPreset = t.value;
    else cfg.errorPreset = t.value;
    saveChatSoundConfig(cfg);
    unlockAudioContextOnce();
    playChatSound(k, { preview: true });
    return true;
  }
  if (t.id === 'td-sound-file-success' || t.id === 'td-sound-file-error') {
    const k = t.id.endsWith('error') ? 'error' : 'success';
    const file = t.files?.[0];
    t.value = '';
    if (!file) return true;
    if (file.size > MAX_AUDIO_BYTES) {
      notify('warning', `音频文件过大（${(file.size / 1024 / 1024).toFixed(1)}MB），请选择 5MB 以内的短提示音`);
      return true;
    }
    const extMatch = String(file.name || '').match(/\.([a-zA-Z0-9]+)$/);
    const ext = extMatch ? extMatch[1].toLowerCase() : '';
    const cfg = getChatSoundConfig();
    const customKey = k === 'success' ? 'successCustom' : 'errorCustom';
    const prevFileName = cfg[customKey]?.fileName || '';
    const btn = modalLayerEl?.querySelector(`[data-action='sound-upload-trigger'][data-kind='${k}']`);
    const doUpload = () => writeBackendBinaryBlob(`chat_${k}`, file, { mime: file.type || 'audio/mpeg', ext, prevFileName })
      .then((res) => {
        clearCustomAudioCache(k);
        cfg[customKey] = {
          fileName: res.fileName,
          name: file.name,
          mime: res.mime,
          bytes: res.bytes,
          storage: res.storage,
          updatedAt: Date.now(),
        };
        if (k === 'success') cfg.successEnabled = true;
        else cfg.errorEnabled = true;
        saveChatSoundConfig(cfg);
        uiCtxRefRenderAssist();
        notify('success', `已保存自定义${k === 'success' ? '成功' : '失败'}提示音「${file.name}」`);
        playChatSound(k, { preview: true });
      })
      .catch((err) => {
        logWarn('上传自定义提示音失败', err);
        notify('error', `上传提示音失败: ${err?.message || err}`);
      });
    if (btn) withBtnLoading(btn, doUpload, '上传中...');
    else doUpload();
    return true;
  }
  return false;
}
