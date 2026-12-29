import { escapeHtml, notify, logWarn } from './utils.js';
import {
  state, saveStore, writeBackendBinaryBlob, readBackendBinaryBlob, deleteBackendBinaryBlob,
} from './store.js';
import { ICONS, confirmBySetting, withBtnLoading } from './ui-common.js';

export const SUCCESS_SOUND_PRESETS = [
  { id: 'dingdong', name: '清脆叮咚（明快双音）' },
  { id: 'marimba', name: '柔和木琴（上升四音）' },
  { id: 'chime', name: '琉璃钟声（亮丽和弦）' },
  { id: 'tech_dual', name: '科技提示（清晰三音）' },
  { id: 'harp', name: '暖心竖琴（琶音上行）' },
  { id: 'droplet', name: '轻快水滴（双重滑音）' },
];

export const ERROR_SOUND_PRESETS = [
  { id: 'low_alert', name: '低沉警示（醒目双响）' },
  { id: 'double_buzz', name: '双短嗡鸣（强提醒）' },
  { id: 'soft_sigh', name: '下降三音（温和醒目）' },
  { id: 'crisp_err', name: '清脆错音（游戏警报）' },
  { id: 'radar', name: '雷达提醒（三拍警讯）' },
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
    volume: 85,
    onlyWhenHidden: false,
    repeatTwice: false,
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
    volume: (!Number.isNaN(vol) && vol >= 0 && vol <= 100) ? Math.round(vol) : 85,
    onlyWhenHidden: !!raw.onlyWhenHidden,
    repeatTwice: !!raw.repeatTwice,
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

function scheduleTone(ctx, dest, freq, startOffset, duration, type = 'sine', peak = 0.85, slideTo = 0) {
  const t0 = ctx.currentTime + startOffset;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, t0);
  if (slideTo > 0) {
    osc.frequency.exponentialRampToValueAtTime(Math.max(40, slideTo), t0 + duration);
  }
  const atk = Math.min(0.012, duration * 0.15);
  const holdEnd = t0 + Math.min(duration * 0.55, duration - 0.04);
  gain.gain.setValueAtTime(0.0001, t0);
  gain.gain.linearRampToValueAtTime(Math.max(0.001, peak), t0 + atk);
  if (holdEnd > t0 + atk) {
    gain.gain.exponentialRampToValueAtTime(Math.max(0.001, peak * 0.58), holdEnd);
  }
  gain.gain.exponentialRampToValueAtTime(0.0001, t0 + duration);
  osc.connect(gain);
  gain.connect(dest);
  osc.start(t0);
  osc.stop(t0 + duration + 0.04);
}

function playSynthOnce(ctx, dest, kind, presetId) {
  if (kind === 'success') {
    if (presetId === 'marimba') {
      // 明快上升四音木琴 + 泛音，穿透力强
      [523.25, 659.25, 783.99, 1046.5].forEach((f, i) => {
        const off = i * 0.095;
        scheduleTone(ctx, dest, f, off, 0.24, 'triangle', 0.92);
        scheduleTone(ctx, dest, f * 2, off, 0.16, 'sine', 0.34);
      });
    } else if (presetId === 'chime') {
      // 亮丽琉璃钟声和弦
      const chord = [
        [880, 0, 0.72, 0.72],
        [1760, 0, 0.45, 0.38],
        [1108.73, 0.09, 0.68, 0.68],
        [1318.51, 0.18, 0.78, 0.72],
        [2637.02, 0.18, 0.42, 0.24],
      ];
      chord.forEach(([f, off, dur, p]) => scheduleTone(ctx, dest, f, off, dur, 'sine', p));
    } else if (presetId === 'tech_dual') {
      // 清晰三音科技提示
      scheduleTone(ctx, dest, 740, 0, 0.12, 'triangle', 0.85);
      scheduleTone(ctx, dest, 987.77, 0.11, 0.12, 'triangle', 0.88);
      scheduleTone(ctx, dest, 1479.98, 0.22, 0.28, 'sine', 0.92);
      scheduleTone(ctx, dest, 739.99, 0.22, 0.26, 'triangle', 0.45);
    } else if (presetId === 'harp') {
      // 宽音域暖心竖琴琶音
      [523.25, 659.25, 783.99, 987.77, 1318.51].forEach((f, i) => {
        const off = i * 0.075;
        scheduleTone(ctx, dest, f, off, 0.56, 'triangle', 0.72);
        scheduleTone(ctx, dest, f * 2, off, 0.32, 'sine', 0.28);
      });
    } else if (presetId === 'droplet') {
      // 双重清亮水滴滑音
      scheduleTone(ctx, dest, 520, 0, 0.16, 'sine', 0.95, 1180);
      scheduleTone(ctx, dest, 780, 0.15, 0.24, 'sine', 0.95, 1560);
      scheduleTone(ctx, dest, 1560, 0.2, 0.22, 'triangle', 0.35);
    } else {
      // dingdong：响亮经典的叮-咚双音 + 高八度泛音
      scheduleTone(ctx, dest, 659.25, 0, 0.28, 'triangle', 0.95);
      scheduleTone(ctx, dest, 1318.51, 0, 0.22, 'sine', 0.42);
      scheduleTone(ctx, dest, 987.77, 0.16, 0.48, 'triangle', 0.92);
      scheduleTone(ctx, dest, 1975.53, 0.16, 0.36, 'sine', 0.38);
    }
  } else {
    if (presetId === 'double_buzz') {
      // 醒目双短蜂鸣（含低频与中频谐波，手机外放也能听清）
      [0, 0.21].forEach((off) => {
        scheduleTone(ctx, dest, 220, off, 0.15, 'sawtooth', 0.55, 195);
        scheduleTone(ctx, dest, 440, off, 0.14, 'square', 0.28, 390);
      });
    } else if (presetId === 'soft_sigh') {
      // 清晰的下降三音警示
      scheduleTone(ctx, dest, 587.33, 0, 0.22, 'triangle', 0.85, 554.37);
      scheduleTone(ctx, dest, 466.16, 0.18, 0.24, 'triangle', 0.85, 440);
      scheduleTone(ctx, dest, 349.23, 0.36, 0.38, 'triangle', 0.88, 311.13);
    } else if (presetId === 'crisp_err') {
      // 利落的游戏错音警报
      scheduleTone(ctx, dest, 523.25, 0, 0.12, 'square', 0.42);
      scheduleTone(ctx, dest, 392.0, 0.13, 0.12, 'square', 0.42);
      scheduleTone(ctx, dest, 293.66, 0.26, 0.28, 'sawtooth', 0.45);
    } else if (presetId === 'radar') {
      // 清晰三拍雷达警讯
      [
        [880, 0, 0.16],
        [659.25, 0.2, 0.16],
        [440, 0.4, 0.32],
      ].forEach(([f, off, dur]) => {
        scheduleTone(ctx, dest, f, off, dur, 'triangle', 0.88);
        scheduleTone(ctx, dest, f * 1.5, off, dur * 0.7, 'sine', 0.26);
      });
    } else {
      // low_alert：醒目低沉双脉冲警示
      scheduleTone(ctx, dest, 370, 0, 0.22, 'triangle', 0.92, 277.18);
      scheduleTone(ctx, dest, 740, 0, 0.16, 'sine', 0.36, 554.37);
      scheduleTone(ctx, dest, 277.18, 0.22, 0.34, 'sawtooth', 0.48, 207.65);
      scheduleTone(ctx, dest, 277.18, 0.22, 0.34, 'triangle', 0.82, 207.65);
    }
  }
}

function playSynthPreset(kind, presetId, volume01, repeatTwice = false) {
  const ctx = getOrCreateAudioCtx();
  if (!ctx) throw new Error('当前环境不支持 Web Audio API');
  if (ctx.state === 'suspended') {
    ctx.resume().catch(() => {});
  }

  // 使用压缩器提高感知响度并防止破音，再经主音量平滑缩放
  const compressor = ctx.createDynamicsCompressor();
  compressor.threshold.setValueAtTime(-16, ctx.currentTime);
  compressor.knee.setValueAtTime(14, ctx.currentTime);
  compressor.ratio.setValueAtTime(6, ctx.currentTime);
  compressor.attack.setValueAtTime(0.004, ctx.currentTime);
  compressor.release.setValueAtTime(0.14, ctx.currentTime);

  const master = ctx.createGain();
  master.gain.setValueAtTime(Math.max(0.02, Math.min(1.25, volume01 * 1.15)), ctx.currentTime);
  compressor.connect(master);
  master.connect(ctx.destination);

  playSynthOnce(ctx, compressor, kind, presetId);
  if (repeatTwice) {
    setTimeout(() => {
      try {
        if (ctx.state === 'closed') return;
        playSynthOnce(ctx, compressor, kind, presetId);
      } catch (e) {}
    }, 680);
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

  const vol01 = Math.max(0.03, Math.min(1, (cfg.volume ?? 85) / 100));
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
        if (cfg.repeatTwice) {
          audio.addEventListener('ended', () => {
            if (activeHtmlAudio === audio) {
              const again = new Audio(url);
              again.volume = vol01;
              activeHtmlAudio = again;
              again.play().catch(() => {});
            }
          }, { once: true });
        }
        return true;
      }
      if (forcePreview) notify('warning', '未读取到自定义音频文件，已改用内置提示音试听');
    }
    playSynthPreset(k, presetId, vol01, !!cfg.repeatTwice);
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
          <div style='display:flex;flex-wrap:wrap;gap:8px 14px;font-size:12px;'>
            <label style='display:inline-flex;align-items:center;gap:5px;'>
              <input type='checkbox' class='td-checkbox sm' data-action='sound-toggle-repeat' ${cfg.repeatTwice ? 'checked' : ''} />
              <span>强调提醒（连响 2 次）</span>
            </label>
            <label style='display:inline-flex;align-items:center;gap:5px;'>
              <input type='checkbox' class='td-checkbox sm' data-action='sound-toggle-hidden-only' ${cfg.onlyWhenHidden ? 'checked' : ''} />
              <span>仅页面在后台 / 失焦时播放</span>
            </label>
          </div>
          <div style='font-size:11px;color:var(--td-text-muted);line-height:1.4;'>内置提示音已增强谐波与动态压缩（更响亮清晰），零依赖适配 ST 与 TT；自定义音频（≤5MB）保存至后端文件 / TT 扩展存储。</div>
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
  if (action === 'sound-toggle-repeat') {
    cfg.repeatTwice = !!actionEl.checked;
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
  const vol = Math.max(5, Math.min(100, Math.round(Number(t.value) || 85)));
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
