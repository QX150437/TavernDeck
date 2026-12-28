import { logWarn } from './utils.js';
import { state } from './store.js';

const IDB_NAME = 'TavernDeck_AlertMedia';
const IDB_STORE = 'sounds';
const IDB_VERSION = 1;
export const MAX_CUSTOM_AUDIO_BYTES = 2 * 1024 * 1024;

let dbPromise = null;
let audioCtx = null;
const memoryCache = {
  success: null,
  error: null,
};

function openMediaDb() {
  if (typeof indexedDB === 'undefined') {
    return Promise.reject(new Error('当前浏览器不支持 IndexedDB'));
  }
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(IDB_NAME, IDB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(IDB_STORE)) {
        db.createObjectStore(IDB_STORE);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => {
      dbPromise = null;
      reject(req.error || new Error('打开本地音频数据库失败'));
    };
  });
  return dbPromise;
}

export function getAlertMediaSettings() {
  const s = state.store?.settings || {};
  const volRaw = Number(s.apiAlertSoundVolume);
  return {
    successMode: ['off', 'builtin', 'custom'].includes(s.apiAlertSoundSuccess) ? s.apiAlertSoundSuccess : 'off',
    errorMode: ['off', 'builtin', 'custom'].includes(s.apiAlertSoundError) ? s.apiAlertSoundError : 'off',
    volume: (!Number.isNaN(volRaw) && volRaw >= 0 && volRaw <= 100) ? Math.round(volRaw) : 70,
    successName: typeof s.apiAlertSoundSuccessName === 'string' ? s.apiAlertSoundSuccessName : '',
    successSize: Number(s.apiAlertSoundSuccessSize) || 0,
    errorName: typeof s.apiAlertSoundErrorName === 'string' ? s.apiAlertSoundErrorName : '',
    errorSize: Number(s.apiAlertSoundErrorSize) || 0,
    includeBgAi: s.apiAlertIncludeBgAi !== false,
    sysNotifyEnabled: !!s.enableSystemNotify,
    sysNotifyOnlyHidden: s.systemNotifyOnlyHidden !== false,
    sysNotifyVibrate: s.systemNotifyVibrate !== false,
  };
}

export function formatAudioSize(bytes) {
  const n = Number(bytes) || 0;
  if (n <= 0) return '';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

export async function saveCustomAlertAudio(kind, file) {
  const k = kind === 'error' ? 'error' : 'success';
  if (!file) throw new Error('未选择音频文件');
  if (file.size > MAX_CUSTOM_AUDIO_BYTES) {
    throw new Error(`音频文件过大（当前 ${formatAudioSize(file.size)}，请控制在 2MB 以内）`);
  }
  const db = await openMediaDb();
  const record = {
    blob: file,
    name: String(file.name || `${k}.audio`),
    type: String(file.type || 'audio/mpeg'),
    size: Number(file.size) || 0,
    updatedAt: Date.now(),
  };
  await new Promise((resolve, reject) => {
    const tx = db.transaction(IDB_STORE, 'readwrite');
    tx.objectStore(IDB_STORE).put(record, k);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('写入音频失败'));
  });
  memoryCache[k] = record;
  return { name: record.name, size: record.size, type: record.type };
}

export async function getCustomAlertAudio(kind) {
  const k = kind === 'error' ? 'error' : 'success';
  if (memoryCache[k]?.blob) return memoryCache[k];
  try {
    const db = await openMediaDb();
    const record = await new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const req = tx.objectStore(IDB_STORE).get(k);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error);
    });
    if (record?.blob) memoryCache[k] = record;
    return record || null;
  } catch (e) {
    return null;
  }
}

export async function deleteCustomAlertAudio(kind) {
  const k = kind === 'error' ? 'error' : 'success';
  memoryCache[k] = null;
  try {
    const db = await openMediaDb();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).delete(k);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch (e) {
    logWarn('删除自定义提示音失败', e);
  }
}

function ensureAudioContext() {
  if (typeof window === 'undefined') return null;
  const Ctx = window.AudioContext || window.webkitAudioContext;
  if (!Ctx) return null;
  if (!audioCtx || audioCtx.state === 'closed') {
    audioCtx = new Ctx();
  }
  if (audioCtx.state === 'suspended') {
    audioCtx.resume().catch(() => {});
  }
  return audioCtx;
}

export function playBuiltinTone(kind = 'success', volumePct = 70) {
  try {
    const ctx = ensureAudioContext();
    if (!ctx) return false;
    const gainBase = Math.max(0.02, Math.min(1, (Number(volumePct) || 70) / 100)) * 0.28;
    const now = ctx.currentTime;
    const notes = kind === 'error'
      ? [
          { freq: 440, start: 0, dur: 0.14, type: 'triangle' },
          { freq: 311.13, start: 0.14, dur: 0.26, type: 'triangle' },
        ]
      : [
          { freq: 523.25, start: 0, dur: 0.11, type: 'sine' },
          { freq: 659.25, start: 0.10, dur: 0.12, type: 'sine' },
          { freq: 783.99, start: 0.20, dur: 0.24, type: 'sine' },
        ];

    notes.forEach((n) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = n.type;
      osc.frequency.setValueAtTime(n.freq, now + n.start);
      gain.gain.setValueAtTime(0.0001, now + n.start);
      gain.gain.exponentialRampToValueAtTime(gainBase, now + n.start + 0.018);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + n.start + n.dur);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + n.start);
      osc.stop(now + n.start + n.dur + 0.02);
    });
    return true;
  } catch (e) {
    return false;
  }
}

export async function playAlertSound(kind = 'success', { force = false } = {}) {
  const k = kind === 'error' ? 'error' : 'success';
  const cfg = getAlertMediaSettings();
  const mode = k === 'error' ? cfg.errorMode : cfg.successMode;
  if (!force && mode === 'off') return false;
  if (cfg.volume <= 0) return false;

  if (mode === 'custom' || (force && mode === 'custom')) {
    const rec = await getCustomAlertAudio(k);
    if (rec?.blob && typeof Audio !== 'undefined') {
      try {
        const objUrl = URL.createObjectURL(rec.blob);
        const audio = new Audio(objUrl);
        audio.volume = Math.max(0, Math.min(1, cfg.volume / 100));
        const cleanup = () => {
          try { URL.revokeObjectURL(objUrl); } catch (e) {}
        };
        audio.addEventListener('ended', cleanup, { once: true });
        audio.addEventListener('error', cleanup, { once: true });
        await audio.play();
        setTimeout(cleanup, 15000);
        return true;
      } catch (e) {
        return playBuiltinTone(k, cfg.volume);
      }
    }
    return playBuiltinTone(k, cfg.volume);
  }

  return playBuiltinTone(k, cfg.volume);
}

export function getSystemNotifyEnvStatus() {
  const hasApi = typeof window !== 'undefined' && 'Notification' in window;
  const isSecure = typeof window === 'undefined' ? true : (window.isSecureContext !== false);
  const ua = typeof navigator !== 'undefined' ? String(navigator.userAgent || '') : '';
  const isIos = /iPad|iPhone|iPod/i.test(ua);
  const isStandalone = typeof window !== 'undefined' && (
    window.matchMedia?.('(display-mode: standalone)')?.matches
    || window.navigator?.standalone === true
  );
  const permission = hasApi ? Notification.permission : 'unsupported';

  let hint = '';
  if (!hasApi) {
    hint = isIos && !isStandalone
      ? 'iOS Safari 普通网页不支持系统通知，需「添加到主屏幕 (PWA) + iOS 16.4+」后才能使用。'
      : (!isSecure
        ? '当前为非安全 HTTP 地址（如局域网 IP），多数手机浏览器会禁用系统通知；需改用 HTTPS 或 localhost 访问。'
        : '当前浏览器/WebView 不支持 Notification 系统通知 API。');
  } else if (!isSecure) {
    hint = '当前为非安全 HTTP 地址，浏览器可能拦截系统通知弹窗（建议使用 HTTPS 或 localhost）。';
  } else if (permission === 'denied') {
    hint = '通知权限已被浏览器拒绝，请到浏览器/系统「站点设置 → 通知」中手动改为允许。';
  } else if (permission === 'default') {
    hint = '尚未授权通知权限，点击下方「申请权限」后即可测试弹窗。';
  } else {
    hint = '已授权。注意：手机切换到视频 App 后若系统冻结后台网页，可能需要切回时才会弹出。';
  }
  return { supported: hasApi, isSecure, isIos, isStandalone, permission, hint };
}

export async function requestSystemNotifyPermission() {
  if (typeof window === 'undefined' || !('Notification' in window)) {
    throw new Error('当前环境不支持 Notification 系统通知 API');
  }
  if (Notification.permission === 'granted') return 'granted';
  const res = await Notification.requestPermission();
  return res;
}

export async function sendSystemNotification({ title, body, tag = 'taverndeck-api', vibrate = true } = {}) {
  if (typeof window === 'undefined' || !('Notification' in window)) return false;
  if (Notification.permission !== 'granted') return false;
  const cleanTitle = String(title || 'TavernDeck 提醒');
  const cleanBody = String(body || '').replace(/\s+/g, ' ').trim().slice(0, 180);
  const opts = {
    body: cleanBody,
    tag,
    renotify: true,
    silent: false,
  };
  if (vibrate && typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
    opts.vibrate = [140, 60, 140];
  }
  try {
    if (navigator.serviceWorker?.getRegistration) {
      const reg = await navigator.serviceWorker.getRegistration();
      if (reg && typeof reg.showNotification === 'function') {
        await reg.showNotification(cleanTitle, opts);
        return true;
      }
    }
  } catch (e) {}
  try {
    const n = new Notification(cleanTitle, opts);
    n.onclick = () => {
      try { window.focus(); } catch (e) {}
      try { n.close(); } catch (e) {}
    };
    setTimeout(() => { try { n.close(); } catch (e) {} }, 12000);
    return true;
  } catch (e) {
    return false;
  }
}

export function triggerAlertFeedback(kind = 'success', { title = '', body = '', isMainChat = true, tag = '' } = {}) {
  const k = kind === 'error' ? 'error' : 'success';
  const cfg = getAlertMediaSettings();
  if (!isMainChat && !cfg.includeBgAi) return;

  playAlertSound(k).catch(() => {});

  const isHidden = typeof document !== 'undefined' ? !!document.hidden : false;
  if (cfg.sysNotifyEnabled && (!cfg.sysNotifyOnlyHidden || isHidden)) {
    if (cfg.sysNotifyVibrate && typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      try {
        navigator.vibrate(k === 'error' ? [220, 80, 220, 80, 220] : [140, 60, 140]);
      } catch (e) {}
    }
    sendSystemNotification({
      title: title || (k === 'error' ? 'TavernDeck · 请求失败' : 'TavernDeck · 回复已完成'),
      body: body || (k === 'error' ? 'AI 请求发生异常，点击切回查看详情。' : '内容已生成完毕，点击切回查看。'),
      tag: tag || (k === 'error' ? 'taverndeck-err' : 'taverndeck-ok'),
      vibrate: cfg.sysNotifyVibrate,
    }).catch(() => {});
  }
}
