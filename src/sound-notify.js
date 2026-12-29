import { escapeHtml, notify, genId, logWarn } from './utils.js';
import {
  state, saveStore, writeBackendBinaryBlob, readBackendBinaryBlob, deleteBackendBinaryBlob,
} from './store.js';
import { ICONS, confirmBySetting, withBtnLoading } from './ui-common.js';

export const SUCCESS_SOUND_PRESETS = [
  { id: 'dingdong', name: '柔和叮咚（双音）' },
  { id: 'marimba', name: '温润木琴（上行）' },
  { id: 'chime', name: '暖铃微风（和弦）' },
  { id: 'tech_dual', name: '轻柔双音（清澈）' },
  { id: 'harp', name: '静谧竖琴（琶音）' },
  { id: 'droplet', name: '柔和雨滴（轻滑）' },
];

export const ERROR_SOUND_PRESETS = [
  { id: 'low_alert', name: '温和低音（双响）' },
  { id: 'double_buzz', name: '轻柔双叩（木质）' },
  { id: 'soft_sigh', name: '轻降三音（缓和）' },
  { id: 'crisp_err', name: '圆润错音（低沉）' },
  { id: 'radar', name: '静谧回响（三拍）' },
];

const MAX_AUDIO_BYTES = 5 * 1024 * 1024;
const COOLDOWN_MS = 1200;

let sharedAudioCtx = null;
let unlockBound = false;
let lastPlayAt = { success: 0, error: 0 };
const customAudioUrlCache = new Map();
let activeHtmlAudio = null;
let renderAssistCb = null;

export function registerSoundAssistRenderer(fn) {
  renderAssistCb = typeof fn === 'function' ? fn : null;
}

function getPresetsByKind(kind) {
  return kind === 'error' ? ERROR_SOUND_PRESETS : SUCCESS_SOUND_PRESETS;
}

function getDefaultPresetId(kind) {
  return kind === 'error' ? 'low_alert' : 'dingdong';
}

function normalizeCustomList(rawList, legacySingle) {
  const out = [];
  const seen = new Set();
  const pushItem = (it) => {
    if (!it || typeof it !== 'object' || !it.fileName) return;
    if (seen.has(it.fileName)) return;
    seen.add(it.fileName);
    out.push({
      id: String(it.id || `ca_${genId()}`),
      fileName: String(it.fileName),
      name: String(it.name || '自定义音频'),
      mime: String(it.mime || 'audio/mpeg'),
      bytes: Math.max(0, Number(it.bytes) || 0),
      storage: String(it.storage || 'file'),
      updatedAt: Number(it.updatedAt) || Date.now(),
    });
  };
  if (Array.isArray(rawList)) rawList.forEach(pushItem);
  if (legacySingle && legacySingle.fileName) pushItem(legacySingle);
  return out;
}

function normalizeActiveRef(rawActive, rawPreset, customs, kind) {
  const defRef = `preset:${getDefaultPresetId(kind)}`;
  const presets = getPresetsByKind(kind);
  const s = String(rawActive || '').trim();
  if (s.startsWith('preset:')) {
    const pid = s.slice(7);
    if (presets.some((p) => p.id === pid)) return `preset:${pid}`;
  }
  if (s.startsWith('custom:')) {
    const cid = s.slice(7);
    if (customs.some((c) => c.id === cid)) return `custom:${cid}`;
  }
  if (rawPreset && presets.some((p) => p.id === rawPreset)) return `preset:${rawPreset}`;
  return defRef;
}

function getDefaultSoundCfg() {
  return {
    successEnabled: false,
    successPreset: 'dingdong',
    successCustoms: [],
    successActive: 'preset:dingdong',
    errorEnabled: false,
    errorPreset: 'low_alert',
    errorCustoms: [],
    errorActive: 'preset:low_alert',
    volume: 70,
    onlyWhenHidden: false,
    repeatTwice: false,
  };
}

export function getChatSoundConfig() {
  const raw = state.store?.settings?.chatSound;
  const def = getDefaultSoundCfg();
  if (!raw || typeof raw !== 'object') return def;

  const successCustoms = normalizeCustomList(raw.successCustoms, raw.successCustom);
  const errorCustoms = normalizeCustomList(raw.errorCustoms, raw.errorCustom);
  const successActive = normalizeActiveRef(
    raw.successActive || (!raw.successCustoms && raw.successCustom && successCustoms[0] ? `custom:${successCustoms[0].id}` : ''),
    raw.successPreset,
    successCustoms,
    'success',
  );
  const errorActive = normalizeActiveRef(
    raw.errorActive || (!raw.errorCustoms && raw.errorCustom && errorCustoms[0] ? `custom:${errorCustoms[0].id}` : ''),
    raw.errorPreset,
    errorCustoms,
    'error',
  );
  const vol = Number(raw.volume);
  return {
    successEnabled: !!raw.successEnabled,
    successPreset: successActive.startsWith('preset:') ? successActive.slice(7) : (SUCCESS_SOUND_PRESETS.some((p) => p.id === raw.successPreset) ? raw.successPreset : 'dingdong'),
    successCustoms,
    successActive,
    errorEnabled: !!raw.errorEnabled,
    errorPreset: errorActive.startsWith('preset:') ? errorActive.slice(7) : (ERROR_SOUND_PRESETS.some((p) => p.id === raw.errorPreset) ? raw.errorPreset : 'low_alert'),
    errorCustoms,
    errorActive,
    volume: (!Number.isNaN(vol) && vol >= 0 && vol <= 100) ? Math.round(vol) : 70,
    onlyWhenHidden: !!raw.onlyWhenHidden,
    repeatTwice: !!raw.repeatTwice,
  };
}

function saveChatSoundConfig(next) {
  const merged = Object.assign(getDefaultSoundCfg(), next);
  delete merged.successCustom;
  delete merged.errorCustom;
  state.store.settings.chatSound = merged;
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
      if (ctx && ctx.state === 'suspended') ctx.resume().catch(() => {});
    } catch (e) {}
    document.removeEventListener('pointerdown', unlock, true);
    document.removeEventListener('keydown', unlock, true);
  };
  document.addEventListener('pointerdown', unlock, true);
  document.addEventListener('keydown', unlock, true);
}

function scheduleSoftTone(ctx, dest, freq, startOffset, duration, type = 'sine', peak = 0.55, slideTo = 0) {
  const t0 = ctx.currentTime + startOffset;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, t0);
  if (slideTo > 0) {
    osc.frequency.exponentialRampToValueAtTime(Math.max(60, slideTo), t0 + duration);
  }
  const atk = Math.min(0.028, duration * 0.22);
  gain.gain.setValueAtTime(0.0001, t0);
  gain.gain.linearRampToValueAtTime(Math.max(0.001, peak), t0 + atk);
  gain.gain.exponentialRampToValueAtTime(0.0001, t0 + duration);
  osc.connect(gain);
  gain.connect(dest);
  osc.start(t0);
  osc.stop(t0 + duration + 0.05);
}

function playSynthOnce(ctx, dest, kind, presetId) {
  if (kind === 'success') {
    if (presetId === 'marimba') {
      // 温润木琴上行（F大调四音，无高频毛刺）
      [349.23, 440.0, 523.25, 698.46].forEach((f, i) => {
        const off = i * 0.1;
        scheduleSoftTone(ctx, dest, f, off, 0.34, 'sine', 0.62);
        scheduleSoftTone(ctx, dest, f * 2, off, 0.14, 'sine', 0.1);
      });
    } else if (presetId === 'chime') {
      // 暖铃微风和弦
      [
        [392.0, 0, 0.75, 0.42],
        [587.33, 0.08, 0.72, 0.38],
        [783.99, 0.16, 0.85, 0.32],
        [987.77, 0.24, 0.8, 0.18],
      ].forEach(([f, off, dur, p]) => scheduleSoftTone(ctx, dest, f, off, dur, 'sine', p));
    } else if (presetId === 'tech_dual') {
      // 轻柔清澈双音
      scheduleSoftTone(ctx, dest, 587.33, 0, 0.22, 'sine', 0.56);
      scheduleSoftTone(ctx, dest, 880.0, 0.13, 0.4, 'sine', 0.5);
    } else if (presetId === 'harp') {
      // 静谧竖琴 Major 9 琶音
      [261.63, 329.63, 392.0, 493.88, 587.33].forEach((f, i) => {
        scheduleSoftTone(ctx, dest, f, i * 0.085, 0.68, 'sine', 0.44);
      });
    } else if (presetId === 'droplet') {
      // 柔和雨滴滑音
      scheduleSoftTone(ctx, dest, 392, 0, 0.22, 'sine', 0.56, 620);
      scheduleSoftTone(ctx, dest, 523.25, 0.16, 0.3, 'sine', 0.5, 784);
    } else {
      // dingdong：温暖圆润的叮-咚双音
      scheduleSoftTone(ctx, dest, 523.25, 0, 0.38, 'sine', 0.58);
      scheduleSoftTone(ctx, dest, 783.99, 0.16, 0.56, 'sine', 0.52);
      scheduleSoftTone(ctx, dest, 1046.5, 0.16, 0.32, 'sine', 0.11);
    }
  } else {
    // 全部错误音仅用柔和 sine / 轻 filtered triangle，醒目不刺耳
    if (presetId === 'double_buzz') {
      // 轻柔木质双叩
      scheduleSoftTone(ctx, dest, 250, 0, 0.18, 'triangle', 0.48, 185);
      scheduleSoftTone(ctx, dest, 230, 0.22, 0.24, 'triangle', 0.46, 170);
    } else if (presetId === 'soft_sigh') {
      // 轻降三音（缓和提醒）
      scheduleSoftTone(ctx, dest, 392.0, 0, 0.28, 'sine', 0.52, 370);
      scheduleSoftTone(ctx, dest, 329.63, 0.2, 0.3, 'sine', 0.5, 311);
      scheduleSoftTone(ctx, dest, 261.63, 0.4, 0.48, 'sine', 0.52, 246.94);
    } else if (presetId === 'crisp_err') {
      // 圆润低沉小三度错音
      scheduleSoftTone(ctx, dest, 311.13, 0, 0.22, 'sine', 0.56);
      scheduleSoftTone(ctx, dest, 261.63, 0.16, 0.38, 'triangle', 0.46);
    } else if (presetId === 'radar') {
      // 静谧低频三拍回响
      [
        [349.23, 0, 0.2],
        [293.66, 0.22, 0.22],
        [220.0, 0.44, 0.42],
      ].forEach(([f, off, dur]) => scheduleSoftTone(ctx, dest, f, off, dur, 'sine', 0.52));
    } else {
      // low_alert：温和低音双响
      scheduleSoftTone(ctx, dest, 293.66, 0, 0.28, 'sine', 0.58, 220);
      scheduleSoftTone(ctx, dest, 220.0, 0.24, 0.44, 'sine', 0.58, 196);
    }
  }
}

function playSynthPreset(kind, presetId, volume01, repeatTwice = false) {
  const ctx = getOrCreateAudioCtx();
  if (!ctx) throw new Error('当前环境不支持 Web Audio API');
  if (ctx.state === 'suspended') ctx.resume().catch(() => {});

  const filter = ctx.createBiquadFilter();
  filter.type = 'lowpass';
  filter.frequency.setValueAtTime(kind === 'error' ? 1050 : 2100, ctx.currentTime);
  filter.Q.setValueAtTime(0.65, ctx.currentTime);

  const master = ctx.createGain();
  master.gain.setValueAtTime(Math.max(0.02, Math.min(0.85, volume01 * 0.78)), ctx.currentTime);

  filter.connect(master);
  master.connect(ctx.destination);

  playSynthOnce(ctx, filter, kind, presetId);
  if (repeatTwice) {
    setTimeout(() => {
      try {
        if (ctx.state === 'closed') return;
        playSynthOnce(ctx, filter, kind, presetId);
      } catch (e) {}
    }, 760);
  }
}

async function resolveCustomAudioUrl(customMeta) {
  if (!customMeta?.fileName) return '';
  if (customAudioUrlCache.has(customMeta.fileName)) {
    return customAudioUrlCache.get(customMeta.fileName);
  }
  const blob = await readBackendBinaryBlob(customMeta.fileName, customMeta.mime || '');
  if (!blob) return '';
  const url = URL.createObjectURL(blob);
  customAudioUrlCache.set(customMeta.fileName, url);
  return url;
}

function clearCustomAudioCacheFile(fileName) {
  if (fileName && customAudioUrlCache.has(fileName)) {
    try { URL.revokeObjectURL(customAudioUrlCache.get(fileName)); } catch (e) {}
    customAudioUrlCache.delete(fileName);
  }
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

  const vol01 = Math.max(0.03, Math.min(1, (cfg.volume ?? 70) / 100));
  const customs = k === 'success' ? cfg.successCustoms : cfg.errorCustoms;
  const activeRef = opts.ref || (k === 'success' ? cfg.successActive : cfg.errorActive);
  const presetId = activeRef.startsWith('preset:') ? activeRef.slice(7) : getDefaultPresetId(k);
  const customMeta = activeRef.startsWith('custom:') ? customs.find((c) => c.id === activeRef.slice(7)) : null;

  try {
    if (customMeta?.fileName) {
      const url = await resolveCustomAudioUrl(customMeta);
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
      if (forcePreview) notify('warning', '未读取到该自定义音频文件，已改用内置提示音试听');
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
  const activeRef = isOk ? cfg.successActive : cfg.errorActive;
  const customs = isOk ? cfg.successCustoms : cfg.errorCustoms;
  const presets = getPresetsByKind(kind);

  const builtInOpts = presets.map((p) => (
    `<option value='preset:${escapeHtml(p.id)}' ${activeRef === `preset:${p.id}` ? 'selected' : ''}>${escapeHtml(p.name)}</option>`
  )).join('');
  const customOpts = customs.map((c) => (
    `<option value='custom:${escapeHtml(c.id)}' ${activeRef === `custom:${c.id}` ? 'selected' : ''}>${escapeHtml(c.name)}</option>`
  )).join('');

  const selectHtml = `
    <select class='td-select' data-action='sound-select' data-kind='${kind}' style='flex:1 1 140px;width:auto;'>
      <optgroup label='内置柔和提示音'>${builtInOpts}</optgroup>
      ${customs.length > 0 ? `<optgroup label='自定义音频 (${customs.length})'>${customOpts}</optgroup>` : ''}
    </select>`;

  const customListHtml = customs.length > 0 ? `
    <div style='display:flex;flex-direction:column;gap:4px;padding-top:3px;border-top:1px dashed var(--td-border);'>
      <div style='font-size:11px;color:var(--td-text-muted);'>已上传音频 (${customs.length}) · 与内置音共存可随时切换</div>
      ${customs.map((c) => {
        const isActive = activeRef === `custom:${c.id}`;
        const sizeKb = c.bytes ? `${Math.max(1, Math.round(c.bytes / 1024))} KB` : '';
        return `
          <div style='display:flex;align-items:center;gap:5px;padding:4px 7px;border-radius:7px;background:var(--td-bg-solid);border:1px solid ${isActive ? 'var(--td-accent)' : 'var(--td-border)'};font-size:11.5px;'>
            <span style='flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;' title='${escapeHtml(c.name)}'>${isActive ? '● ' : ''}${escapeHtml(c.name)}${sizeKb ? ` <span style='color:var(--td-text-dim);'>(${sizeKb})</span>` : ''}</span>
            ${!isActive ? `<button type='button' class='td-btn xs' data-action='sound-use-custom' data-kind='${kind}' data-id='${escapeHtml(c.id)}'>选用</button>` : `<span class='td-mode-tag ok'>使用中</span>`}
            <button type='button' class='td-btn xs icon-only' data-action='sound-test-custom' data-kind='${kind}' data-id='${escapeHtml(c.id)}' title='试听'>${ICONS.play}</button>
            <button type='button' class='td-btn xs danger icon-only' data-action='sound-del-custom' data-kind='${kind}' data-id='${escapeHtml(c.id)}' title='删除'>${ICONS.trash}</button>
          </div>`;
      }).join('')}
    </div>` : '';

  return `
    <div class='td-size-box' style='gap:7px;'>
      <div class='td-size-box-head'>
        <div>
          <div class='td-setting-title'>${isOk ? '正文成功提示音' : '正文失败提示音'}</div>
          <div class='td-setting-desc'>${isOk ? '酒馆主对话正常完成回复时播放' : '报错、空回或超时时播放（手动停止不响）'}</div>
        </div>
        <button type='button' class='td-switch ${enabled ? 'on' : ''}' data-action='sound-toggle' data-kind='${kind}'></button>
      </div>
      <div style='display:flex;align-items:center;gap:6px;flex-wrap:wrap;'>
        ${selectHtml}
        <button type='button' class='td-btn sm' data-action='sound-test' data-kind='${kind}' style='height:30px;'>${ICONS.play} 试听</button>
        <button type='button' class='td-btn sm' data-action='sound-upload-trigger' data-kind='${kind}' style='height:30px;'>${ICONS.upload} 上传音频</button>
        <input type='file' id='td-sound-file-${kind}' accept='audio/*,.mp3,.wav,.ogg,.m4a,.webm' data-kind='${kind}' style='display:none;' />
      </div>
      ${customListHtml}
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
              <span>柔和连响 2 次</span>
            </label>
            <label style='display:inline-flex;align-items:center;gap:5px;'>
              <input type='checkbox' class='td-checkbox sm' data-action='sound-toggle-hidden-only' ${cfg.onlyWhenHidden ? 'checked' : ''} />
              <span>仅页面在后台 / 失焦时播放</span>
            </label>
          </div>
          <div style='font-size:11px;color:var(--td-text-muted);line-height:1.4;'>内置提示音已重调为柔和低通滤波音色（不刺耳），零依赖适配 ST 与 TT；可上传多个自定义音频（≤5MB/个）与内置音自由切换。</div>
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
  if (action === 'sound-test-custom') {
    const k = actionEl.getAttribute('data-kind') === 'error' ? 'error' : 'success';
    const cid = actionEl.getAttribute('data-id');
    unlockAudioContextOnce();
    playChatSound(k, { preview: true, ref: `custom:${cid}` });
    return true;
  }
  if (action === 'sound-use-custom') {
    const k = actionEl.getAttribute('data-kind') === 'error' ? 'error' : 'success';
    const cid = actionEl.getAttribute('data-id');
    if (k === 'success') cfg.successActive = `custom:${cid}`;
    else cfg.errorActive = `custom:${cid}`;
    saveChatSoundConfig(cfg);
    if (renderAssistCb) renderAssistCb();
    unlockAudioContextOnce();
    playChatSound(k, { preview: true });
    return true;
  }
  if (action === 'sound-upload-trigger') {
    const k = actionEl.getAttribute('data-kind') === 'error' ? 'error' : 'success';
    modalLayerEl?.querySelector(`#td-sound-file-${k}`)?.click();
    return true;
  }
  if (action === 'sound-del-custom') {
    const k = actionEl.getAttribute('data-kind') === 'error' ? 'error' : 'success';
    const cid = actionEl.getAttribute('data-id');
    const listKey = k === 'success' ? 'successCustoms' : 'errorCustoms';
    const activeKey = k === 'success' ? 'successActive' : 'errorActive';
    const target = (cfg[listKey] || []).find((c) => c.id === cid);
    if (!target) return true;
    confirmBySetting('deleteData', {
      title: '删除自定义提示音',
      message: `确定删除自定义${k === 'success' ? '成功' : '失败'}提示音「${target.name}」吗？`,
      confirmText: '确认删除',
      onConfirm: () => {
        deleteBackendBinaryBlob(target.fileName).catch(() => {});
        clearCustomAudioCacheFile(target.fileName);
        cfg[listKey] = (cfg[listKey] || []).filter((c) => c.id !== cid);
        if (cfg[activeKey] === `custom:${cid}`) {
          cfg[activeKey] = `preset:${getDefaultPresetId(k)}`;
        }
        saveChatSoundConfig(cfg);
        if (renderAssistCb) renderAssistCb();
        notify('info', `已删除自定义音频「${target.name}」`);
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

export function handleSoundAssistInput(e, modalLayerEl) {
  const t = e?.target;
  if (!t || t.id !== 'td-sound-volume') return false;
  const vol = Math.max(5, Math.min(100, Math.round(Number(t.value) || 70)));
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
  if (t.matches?.("[data-action='sound-select']")) {
    const k = t.getAttribute('data-kind') === 'error' ? 'error' : 'success';
    const val = String(t.value || '');
    const cfg = getChatSoundConfig();
    if (k === 'success') {
      cfg.successActive = val;
      if (val.startsWith('preset:')) cfg.successPreset = val.slice(7);
    } else {
      cfg.errorActive = val;
      if (val.startsWith('preset:')) cfg.errorPreset = val.slice(7);
    }
    saveChatSoundConfig(cfg);
    if (renderAssistCb) renderAssistCb();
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
    const newId = `ca_${genId()}`;
    const cfg = getChatSoundConfig();
    const listKey = k === 'success' ? 'successCustoms' : 'errorCustoms';
    const activeKey = k === 'success' ? 'successActive' : 'errorActive';
    const btn = modalLayerEl?.querySelector(`[data-action='sound-upload-trigger'][data-kind='${k}']`);
    const doUpload = () => writeBackendBinaryBlob(`chat_${k}_${newId}`, file, { mime: file.type || 'audio/mpeg', ext })
      .then((res) => {
        cfg[listKey] = Array.isArray(cfg[listKey]) ? cfg[listKey].slice() : [];
        cfg[listKey].push({
          id: newId,
          fileName: res.fileName,
          name: file.name,
          mime: res.mime,
          bytes: res.bytes,
          storage: res.storage,
          updatedAt: Date.now(),
        });
        cfg[activeKey] = `custom:${newId}`;
        if (k === 'success') cfg.successEnabled = true;
        else cfg.errorEnabled = true;
        saveChatSoundConfig(cfg);
        if (renderAssistCb) renderAssistCb();
        notify('success', `已添加并选用自定义${k === 'success' ? '成功' : '失败'}提示音「${file.name}」`);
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
