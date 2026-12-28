import {
  escapeHtml, notify, syncNotifyRuntimeConfig, showToastElement, logWarn,
  normToastSec, normToastMaxCount, normToastDedupeMode,
} from './utils.js';
import { state, saveStore } from './store.js';
import { syncNativePresetCollapse, syncNativeToastHook } from './native-ui.js';
import { cancelAutoRetry } from './api-auto-retry.js';
import {
  ICONS, TOAST_THEME_OPTIONS, NATIVE_TOAST_THEME_OPTIONS, NATIVE_TOAST_POS_OPTIONS, uiCtx,
} from './ui-common.js';
import { renderAssistTagRepairSectionHtml } from './ui-tag-repair.js';
import {
  getAlertMediaSettings, formatAudioSize, saveCustomAlertAudio, deleteCustomAlertAudio,
  playAlertSound, getSystemNotifyEnvStatus, requestSystemNotifyPermission, sendSystemNotification,
} from './alert-media.js';

let fsGuardBound = false;
let origViewportContent = null;
let fsLockStatusMsg = '';
let lastLockWarnAt = 0;
let fsPendingExitOnResume = false;

function getBrowserFullscreenEl() {
  if (typeof document === 'undefined') return null;
  return document.fullscreenElement || document.webkitFullscreenElement || document.msFullscreenElement || null;
}

function isBrowserFullscreenSupported() {
  if (typeof document === 'undefined') return false;
  const root = document.documentElement;
  return !!(
    document.fullscreenEnabled
    || document.webkitFullscreenEnabled
    || root?.requestFullscreen
    || root?.webkitRequestFullscreen
    || root?.msRequestFullscreen
  );
}

function syncFsLockStatusDom() {
  const el = uiCtx.getModalLayer()?.querySelector("[data-role='browser-fs-lock-status']");
  if (!el) return;
  if (fsLockStatusMsg) {
    el.textContent = fsLockStatusMsg;
    el.style.display = 'block';
  } else {
    el.textContent = '';
    el.style.display = 'none';
  }
}

function setFsLockStatus(msg) {
  fsLockStatusMsg = String(msg || '');
  syncFsLockStatusDom();
}

function tryLockPortraitOrientation() {
  if (typeof screen === 'undefined') return;
  if (state.store?.settings?.browserFullscreenLockPortrait === false) {
    setFsLockStatus('');
    return;
  }
  const onFail = (err) => {
    const msg = `当前浏览器拒绝或不支持竖屏锁定（${err?.name || err?.message || '未知限制'}），建议开启系统竖屏锁定`;
    setFsLockStatus(msg);
    if (Date.now() - lastLockWarnAt > 15000) {
      lastLockWarnAt = Date.now();
      logWarn('网页全屏竖屏锁定未生效', err);
    }
  };
  try {
    if (screen.orientation && typeof screen.orientation.lock === 'function') {
      Promise.resolve(screen.orientation.lock('portrait'))
        .then(() => setFsLockStatus(''))
        .catch(() => {
          try {
            Promise.resolve(screen.orientation.lock('portrait-primary'))
              .then(() => setFsLockStatus(''))
              .catch(onFail);
          } catch (e2) {
            onFail(e2);
          }
        });
      return;
    }
    const legacyLock = screen.lockOrientation || screen.mozLockOrientation || screen.msLockOrientation;
    if (typeof legacyLock === 'function') {
      const ok = legacyLock.call(screen, 'portrait');
      if (ok) setFsLockStatus('');
      else onFail(new Error('lockOrientation returned false'));
      return;
    }
    onFail(new Error('不支持 ScreenOrientation.lock'));
  } catch (e) {
    onFail(e);
  }
}

function tryUnlockOrientation() {
  setFsLockStatus('');
  try {
    if (typeof screen !== 'undefined') {
      if (screen.orientation && typeof screen.orientation.unlock === 'function') {
        screen.orientation.unlock();
      } else if (typeof screen.unlockOrientation === 'function') {
        screen.unlockOrientation();
      }
    }
  } catch (e) {}
}

function syncViewportFitCover(enabled) {
  if (typeof document === 'undefined') return;
  let meta = document.querySelector('meta[name="viewport"]');
  if (enabled) {
    if (!meta) {
      meta = document.createElement('meta');
      meta.setAttribute('name', 'viewport');
      meta.setAttribute('content', 'width=device-width, initial-scale=1, viewport-fit=cover');
      document.head?.appendChild(meta);
      origViewportContent = '';
      return;
    }
    if (origViewportContent === null) origViewportContent = meta.getAttribute('content') || '';
    const cur = meta.getAttribute('content') || '';
    if (/viewport-fit\s*=\s*[^,\s]+/i.test(cur)) {
      meta.setAttribute('content', cur.replace(/viewport-fit\s*=\s*[^,\s]+/i, 'viewport-fit=cover'));
    } else {
      meta.setAttribute('content', cur ? `${cur}, viewport-fit=cover` : 'width=device-width, initial-scale=1, viewport-fit=cover');
    }
  } else if (meta && origViewportContent !== null) {
    meta.setAttribute('content', origViewportContent);
    origViewportContent = null;
  }
}

function syncBrowserFullscreenEffects() {
  if (typeof document === 'undefined') return;
  const s = state.store?.settings || {};
  const inFs = !!getBrowserFullscreenEl();
  const notchSafe = !!s.browserFullscreenNotchSafe;
  const applyNotch = inFs && notchSafe;
  const docEl = document.documentElement;
  docEl.classList.toggle('td-browser-fs-notch-safe', applyNotch);
  if (applyNotch) {
    const topPx = Math.max(0, Math.min(80, Math.round(Number(s.browserFullscreenNotchTop ?? 28))));
    const botPx = Math.max(0, Math.min(60, Math.round(Number(s.browserFullscreenNotchBottom ?? 12))));
    const sidePx = Math.max(0, Math.min(60, Math.round(Number(s.browserFullscreenNotchSide ?? 0))));
    docEl.style.setProperty('--td-fs-notch-top', `${topPx}px`);
    docEl.style.setProperty('--td-fs-notch-bottom', `${botPx}px`);
    docEl.style.setProperty('--td-fs-notch-side', `${sidePx}px`);
  } else {
    docEl.style.removeProperty('--td-fs-notch-top');
    docEl.style.removeProperty('--td-fs-notch-bottom');
    docEl.style.removeProperty('--td-fs-notch-side');
  }
  syncViewportFitCover(applyNotch);
  if (inFs) {
    tryLockPortraitOrientation();
  } else {
    tryUnlockOrientation();
  }
}

function schedulePortraitRelock() {
  if (!getBrowserFullscreenEl()) return;
  syncBrowserFullscreenEffects();
  [0, 80, 220, 500, 900].forEach((ms) => {
    setTimeout(() => {
      if (!getBrowserFullscreenEl()) return;
      if (state.store?.settings?.browserFullscreenLockPortrait !== false) {
        tryLockPortraitOrientation();
      }
      uiCtx.repositionUI?.();
    }, ms);
  });
}

function onBrowserFsChange() {
  syncBrowserFullscreenEffects();
  const btn = uiCtx.getModalLayer()?.querySelector("[data-role='browser-fs-btn']");
  if (btn) {
    const inFs = !!getBrowserFullscreenEl();
    btn.classList.toggle('primary', inFs);
    btn.innerHTML = inFs ? `${ICONS.minimize} 退出全屏` : `${ICONS.maximize} 进入全屏`;
  }
  if (getBrowserFullscreenEl()) schedulePortraitRelock();
  else setTimeout(() => uiCtx.repositionUI?.(), 100);
}

function exitBrowserFullscreenQuietly() {
  if (!getBrowserFullscreenEl()) return false;
  tryUnlockOrientation();
  try {
    if (typeof document.exitFullscreen === 'function') {
      Promise.resolve(document.exitFullscreen()).catch(() => {});
    } else if (typeof document.webkitExitFullscreen === 'function') {
      Promise.resolve(document.webkitExitFullscreen()).catch(() => {});
    } else if (typeof document.msExitFullscreen === 'function') {
      Promise.resolve(document.msExitFullscreen()).catch(() => {});
    }
  } catch (e) {}
  return true;
}

function onBrowserFsHide() {
  if (state.store?.settings?.browserFullscreenExitOnHide === false) return;
  if (!getBrowserFullscreenEl()) return;
  fsPendingExitOnResume = true;
  exitBrowserFullscreenQuietly();
}

function onBrowserFsResume() {
  if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
    onBrowserFsHide();
    return;
  }
  if (!getBrowserFullscreenEl()) {
    fsPendingExitOnResume = false;
    return;
  }
  if (fsPendingExitOnResume && state.store?.settings?.browserFullscreenExitOnHide !== false) {
    fsPendingExitOnResume = false;
    exitBrowserFullscreenQuietly();
    setTimeout(() => uiCtx.repositionUI?.(), 120);
    return;
  }
  fsPendingExitOnResume = false;
  schedulePortraitRelock();
}

function onOrientationChanged() {
  if (!getBrowserFullscreenEl()) return;
  if (state.store?.settings?.browserFullscreenLockPortrait === false) return;
  const isLand = typeof window !== 'undefined' && window.innerWidth > window.innerHeight;
  const typeIsLand = typeof screen !== 'undefined' && screen.orientation?.type?.startsWith('landscape');
  if (isLand || typeIsLand) {
    tryLockPortraitOrientation();
  }
  setTimeout(() => uiCtx.repositionUI?.(), 120);
}

export function initBrowserFullscreenGuard() {
  if (fsGuardBound || typeof document === 'undefined') return;
  fsGuardBound = true;
  document.addEventListener('fullscreenchange', onBrowserFsChange);
  document.addEventListener('webkitfullscreenchange', onBrowserFsChange);
  document.addEventListener('visibilitychange', onBrowserFsResume);
  if (typeof window !== 'undefined') {
    window.addEventListener('pagehide', onBrowserFsHide);
    window.addEventListener('focus', onBrowserFsResume);
    window.addEventListener('pageshow', onBrowserFsResume);
    window.addEventListener('orientationchange', onOrientationChanged);
  }
  try {
    screen?.orientation?.addEventListener?.('change', onOrientationChanged);
  } catch (e) {}
}

export function destroyBrowserFullscreenGuard() {
  if (!fsGuardBound || typeof document === 'undefined') return;
  fsGuardBound = false;
  document.removeEventListener('fullscreenchange', onBrowserFsChange);
  document.removeEventListener('webkitfullscreenchange', onBrowserFsChange);
  document.removeEventListener('visibilitychange', onBrowserFsResume);
  if (typeof window !== 'undefined') {
    window.removeEventListener('pagehide', onBrowserFsHide);
    window.removeEventListener('focus', onBrowserFsResume);
    window.removeEventListener('pageshow', onBrowserFsResume);
    window.removeEventListener('orientationchange', onOrientationChanged);
  }
  try {
    screen?.orientation?.removeEventListener?.('change', onOrientationChanged);
  } catch (e) {}
  tryUnlockOrientation();
  const docEl = document.documentElement;
  docEl.classList.remove('td-browser-fs-notch-safe');
  docEl.style.removeProperty('--td-fs-notch-top');
  docEl.style.removeProperty('--td-fs-notch-bottom');
  docEl.style.removeProperty('--td-fs-notch-side');
  syncViewportFitCover(false);
}

async function toggleBrowserFullscreen() {
  const fsEl = getBrowserFullscreenEl();
  if (fsEl) {
    tryUnlockOrientation();
    if (typeof document.exitFullscreen === 'function') await document.exitFullscreen();
    else if (typeof document.webkitExitFullscreen === 'function') await document.webkitExitFullscreen();
    else if (typeof document.msExitFullscreen === 'function') await document.msExitFullscreen();
    syncBrowserFullscreenEffects();
    return false;
  }
  const el = document.documentElement;
  if (typeof el.requestFullscreen === 'function') {
    try {
      await el.requestFullscreen({ navigationUI: 'hide' });
    } catch (e) {
      await el.requestFullscreen();
    }
  } else if (typeof el.webkitRequestFullscreen === 'function') {
    await el.webkitRequestFullscreen();
  } else if (typeof el.msRequestFullscreen === 'function') {
    await el.msRequestFullscreen();
  } else {
    throw new Error('当前浏览器不支持网页全屏 API（iOS Safari 可尝试“添加到主屏幕”使用）');
  }
  schedulePortraitRelock();
  return true;
}

function formatApiMonBadge(s) {
  const apiMonOn = s.enableApiMonitorBubble !== false;
  const retryOn = !!s.apiAutoRetryEnabled;
  const slow = Number(s.apiMonitorSlowSec) || 45;
  const stall = Number(s.apiMonitorStallSec) || 30;
  if (apiMonOn) return retryOn ? `${slow}s / ${stall}s · 自动重试` : `${slow}s / ${stall}s`;
  return retryOn ? '已关闭 · 自动重试' : '已关闭';
}

function formatTimeoutRetryRuleText(s) {
  const apiMonOn = s.enableApiMonitorBubble !== false;
  const slow = Number(s.apiMonitorSlowSec) || 45;
  const stall = Number(s.apiMonitorStallSec) || 30;
  const base = `超时/停滞规则：首响 ${slow}s（非流式自动放宽至 ${slow * 2}s）· 流式停滞 ${stall}s（每 2s 巡检，点“再等60s”会暂停）`;
  return apiMonOn ? base : `${base}；当前已关闭上方监控气泡，“超时 / 停滞”重试暂不会生效`;
}

function syncTimeoutRetryRuleDom(modalLayerEl, s) {
  const slow = Number(s.apiMonitorSlowSec) || 45;
  const stall = Number(s.apiMonitorStallSec) || 30;
  const apiMonOn = s.enableApiMonitorBubble !== false;
  const tip = modalLayerEl?.querySelector("[data-role='apimon-retry-mon-tip']");
  if (tip) {
    tip.textContent = formatTimeoutRetryRuleText(s);
    tip.style.color = apiMonOn ? 'var(--td-text-muted)' : 'var(--td-single)';
  }
  const lbl = modalLayerEl?.querySelector("[data-role='apimon-retry-timeout-label']");
  if (lbl) lbl.textContent = `超时 / 停滞（${slow}s / ${stall}s）`;
}

function formatAlertMediaBadge() {
  const cfg = getAlertMediaSettings();
  const parts = [];
  if (cfg.successMode !== 'off' || cfg.errorMode !== 'off') parts.push('提示音');
  if (cfg.sysNotifyEnabled) parts.push('系统弹窗');
  return parts.length > 0 ? parts.join(' · ') : '未开启';
}

function renderAlertMediaSectionHtml(m) {
  const cfg = getAlertMediaSettings();
  const env = getSystemNotifyEnvStatus();
  const permBadge = !env.supported
    ? { cls: 'is-ignored', text: '不支持' }
    : (env.permission === 'granted'
      ? { cls: 'ok', text: '已授权' }
      : (env.permission === 'denied' ? { cls: 'del', text: '已拒绝' } : { cls: 'single', text: '未授权' }));
  const badgeText = formatAlertMediaBadge();

  return `
    <details class='td-storage-card td-storage-module' ${m.secAlertMediaOpen ? 'open' : ''}>
      <summary class='td-storage-card-head td-storage-module-head' data-action='assist-toggle-sec' data-sec='secAlertMediaOpen'>
        <span class='td-storage-module-title'>提示音与手机系统通知</span>
        <span class='td-mode-tag ${badgeText === '未开启' ? 'is-ignored' : 'ok'}' data-role='assist-media-badge'>${escapeHtml(badgeText)}</span>
      </summary>
      <div class='td-storage-module-body'>
        <div class='td-size-box'>
          <div class='td-size-box-head'>
            <span class='td-setting-title'>请求成功 / 失败提示音</span>
            <span class='td-src-badge' data-role='alert-vol-val'>音量 ${cfg.volume}%</span>
          </div>
          <div class='td-form-grid'>
            <div class='td-field' style='gap:4px;'>
              <span class='td-label' style='font-size:11.5px;'>成功提示音</span>
              <select class='td-select' data-action='alert-sound-mode' data-kind='success'>
                <option value='off' ${cfg.successMode === 'off' ? 'selected' : ''}>关闭</option>
                <option value='builtin' ${cfg.successMode === 'builtin' ? 'selected' : ''}>内置提示音（清脆和弦）</option>
                <option value='custom' ${cfg.successMode === 'custom' ? 'selected' : ''}>自定义本地音频</option>
              </select>
              <div style='display:flex;align-items:center;gap:4px;flex-wrap:wrap;'>
                <button type='button' class='td-btn xs' data-action='alert-sound-test' data-kind='success'>试听</button>
                <button type='button' class='td-btn xs' data-action='alert-sound-upload' data-kind='success'>上传音频</button>
                ${cfg.successName ? `<button type='button' class='td-btn xs danger' data-action='alert-sound-clear' data-kind='success'>清除</button>` : ''}
                <input type='file' id='td-alert-file-success' accept='audio/*' style='display:none;' />
              </div>
              <div style='font-size:10.5px;color:var(--td-text-muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;' title='${escapeHtml(cfg.successName || '')}'>${cfg.successName ? `已传：${escapeHtml(cfg.successName)} (${formatAudioSize(cfg.successSize)})` : '未上传自定义音频（≤ 2MB，存本地 IndexedDB）'}</div>
            </div>
            <div class='td-field' style='gap:4px;'>
              <span class='td-label' style='font-size:11.5px;'>失败提示音</span>
              <select class='td-select' data-action='alert-sound-mode' data-kind='error'>
                <option value='off' ${cfg.errorMode === 'off' ? 'selected' : ''}>关闭</option>
                <option value='builtin' ${cfg.errorMode === 'builtin' ? 'selected' : ''}>内置提示音（低沉警示）</option>
                <option value='custom' ${cfg.errorMode === 'custom' ? 'selected' : ''}>自定义本地音频</option>
              </select>
              <div style='display:flex;align-items:center;gap:4px;flex-wrap:wrap;'>
                <button type='button' class='td-btn xs' data-action='alert-sound-test' data-kind='error'>试听</button>
                <button type='button' class='td-btn xs' data-action='alert-sound-upload' data-kind='error'>上传音频</button>
                ${cfg.errorName ? `<button type='button' class='td-btn xs danger' data-action='alert-sound-clear' data-kind='error'>清除</button>` : ''}
                <input type='file' id='td-alert-file-error' accept='audio/*' style='display:none;' />
              </div>
              <div style='font-size:10.5px;color:var(--td-text-muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;' title='${escapeHtml(cfg.errorName || '')}'>${cfg.errorName ? `已传：${escapeHtml(cfg.errorName)} (${formatAudioSize(cfg.errorSize)})` : '未上传自定义音频（≤ 2MB，存本地 IndexedDB）'}</div>
            </div>
          </div>
          <input type='range' class='td-range' id='td-alert-vol-range' min='0' max='100' step='5' value='${cfg.volume}' />
          <div style='font-size:11px;color:var(--td-text-muted);'>提示：浏览器策略要求页面有点击交互后才能发声，上传后建议点一次「试听」激活音频。</div>
        </div>

        <div class='td-setting-row' style='flex-direction:column;align-items:stretch;gap:7px;'>
          <div style='display:flex;align-items:center;justify-content:space-between;gap:12px;'>
            <div>
              <div class='td-setting-title'>手机 / 系统级通知弹窗</div>
              <div class='td-setting-desc'>切换至视频 App 或后台标签页时尝试弹出系统通知栏提醒</div>
            </div>
            <button type='button' class='td-switch ${cfg.sysNotifyEnabled ? 'on' : ''}' data-action='toggle-system-notify'></button>
          </div>
          <div style='display:flex;align-items:center;gap:6px;flex-wrap:wrap;padding-top:6px;border-top:1px dashed var(--td-border);'>
            <span class='td-mode-tag ${permBadge.cls}' data-role='sys-notify-perm-badge'>权限：${permBadge.text}</span>
            <button type='button' class='td-btn xs primary' data-action='req-system-notify-perm' ${!env.supported || env.permission === 'granted' ? 'disabled' : ''}>申请权限</button>
            <button type='button' class='td-btn xs' data-action='test-system-notify' ${!env.supported ? 'disabled' : ''}>发送测试通知</button>
          </div>
          <div style='font-size:11px;color:var(--td-text-muted);line-height:1.45;'>${escapeHtml(env.hint)}</div>
          <div style='display:flex;align-items:center;gap:14px;flex-wrap:wrap;font-size:12px;'>
            <span style='display:inline-flex;align-items:center;gap:5px;'>
              <input type='checkbox' class='td-checkbox sm' data-action='toggle-alert-media-flag' data-key='systemNotifyOnlyHidden' ${cfg.sysNotifyOnlyHidden ? 'checked' : ''} />
              <span>仅切后台时弹系统通知</span>
            </span>
            <span style='display:inline-flex;align-items:center;gap:5px;'>
              <input type='checkbox' class='td-checkbox sm' data-action='toggle-alert-media-flag' data-key='systemNotifyVibrate' ${cfg.sysNotifyVibrate ? 'checked' : ''} />
              <span>附带手机震动</span>
            </span>
            <span style='display:inline-flex;align-items:center;gap:5px;'>
              <input type='checkbox' class='td-checkbox sm' data-action='toggle-alert-media-flag' data-key='apiAlertIncludeBgAi' ${cfg.includeBgAi ? 'checked' : ''} />
              <span>含插件后台 AI 任务</span>
            </span>
          </div>
        </div>
      </div>
    </details>`;
}

function syncAssistBadges(modalLayerEl) {
  if (!modalLayerEl) return;
  const s = state.store.settings;
  const nativeCount = (s.collapseNativePresetSettings ? 1 : 0)
    + (s.renderNativeOnToggle ? 1 : 0)
    + (s.autoScrollToBottomOnChatOpen ? 1 : 0)
    + (s.autoScrollToNewMessageTop ? 1 : 0)
    + (s.enableSelectionQuickBar !== false ? 1 : 0)
    + (s.takeoverNativeToast ? 1 : 0);
  const nativeEl = modalLayerEl.querySelector("[data-role='assist-native-badge']");
  if (nativeEl) nativeEl.textContent = `已开 ${nativeCount}/6`;

  const tdToastThemeObj = TOAST_THEME_OPTIONS.find((o) => o.id === (s.tdToastTheme || 'panel')) || TOAST_THEME_OPTIONS[0];
  const toastEl = modalLayerEl.querySelector("[data-role='assist-toast-badge']");
  if (toastEl) {
    if (s.tdSilentToast) {
      toastEl.textContent = '静默';
      toastEl.className = 'td-mode-tag single';
    } else {
      const parts = [tdToastThemeObj.name];
      if (s.tdCompactToast) parts.push('简洁');
      if (s.tdToastErrorSticky) parts.push('报错常驻');
      toastEl.textContent = parts.join(' · ');
      toastEl.className = 'td-mode-tag ok';
    }
  }
}

function formatTdToastBadgeText(s, themeName) {
  if (s.tdSilentToast) return '静默';
  const parts = [themeName];
  if (s.tdCompactToast) parts.push('简洁');
  if (s.tdToastErrorSticky) parts.push('报错常驻');
  return parts.join(' · ');
}

function renderToastRulesBoxHtml(ch, s, visible = true) {
  const isNative = ch === 'native';
  const p = isNative ? 'native' : 'td';
  const infoSec = normToastSec(s[`${p}ToastInfoSec`]);
  const warnSec = normToastSec(s[`${p}ToastWarnSec`]);
  const errSec = normToastSec(s[`${p}ToastErrorSec`]);
  const maxCnt = normToastMaxCount(s[`${p}ToastMaxCount`]);
  const errSticky = !!s[`${p}ToastErrorSticky`];
  const dedupe = normToastDedupeMode(s[`${p}ToastDedupe`]);
  const defTip = isNative
    ? '停留填 0=自动（正常 3.2/4/5s，简洁 1.8/2.8/4.2s）；同屏填 0=自动（正常 5 条 / 简洁 2 条）'
    : '停留填 0=自动（正常 2.6/3.6/4.6s，简洁 1.8/2.8/4.2s）；同屏填 0=自动（正常 4 条 / 简洁 2 条）';

  return `
    <div class='td-size-box' data-role='${p}-toast-rules-box' style='display:${visible ? 'flex' : 'none'};'>
      <div class='td-size-box-head'>
        <span class='td-setting-title'>${isNative ? '酒馆通知自定义规则' : '插件通知自定义规则'}</span>
        <div style='display:flex;gap:4px;flex-wrap:wrap;'>
          <button type='button' class='td-chip sm' data-action='preview-error-toast' data-channel='${p}'>测报错</button>
          <button type='button' class='td-chip sm' data-action='reset-toast-rules' data-channel='${p}'>恢复默认</button>
        </div>
      </div>
      <div style='font-size:11px;color:var(--td-text-muted);line-height:1.4;'>${defTip}</div>
      <div class='td-toast-rules-grid'>
        <div class='td-field' style='gap:3px;'>
          <span class='td-label' style='font-size:10.5px;'>普通/成功 (s)</span>
          <input class='td-input' id='td-${p}-toast-info-sec' type='number' min='0' max='60' step='0.5' value='${infoSec}' style='height:32px;font-size:12.5px;padding:0 7px;' />
        </div>
        <div class='td-field' style='gap:3px;'>
          <span class='td-label' style='font-size:10.5px;'>警告 (s)</span>
          <input class='td-input' id='td-${p}-toast-warn-sec' type='number' min='0' max='60' step='0.5' value='${warnSec}' style='height:32px;font-size:12.5px;padding:0 7px;' />
        </div>
        <div class='td-field' data-role='${p}-toast-err-sec-wrap' style='gap:3px;opacity:${errSticky ? '0.52' : '1'};'>
          <span class='td-label' style='font-size:10.5px;'>报错 (s)</span>
          <input class='td-input' id='td-${p}-toast-err-sec' type='number' min='0' max='60' step='0.5' value='${errSec}' ${errSticky ? 'disabled' : ''} style='height:32px;font-size:12.5px;padding:0 7px;' />
        </div>
      </div>
      <div class='td-toast-rules-foot'>
        <div class='td-field' style='gap:3px;min-width:0;'>
          <span class='td-label' style='font-size:10.5px;'>同屏上限 (条, 0=自动)</span>
          <input class='td-input' id='td-${p}-toast-max-count' type='number' min='0' max='10' step='1' value='${maxCnt}' style='height:30px;font-size:12px;padding:0 7px;' />
        </div>
        <div class='td-field' style='gap:3px;min-width:0;'>
          <span class='td-label' style='font-size:10.5px;'>合并重复通知</span>
          <select class='td-select' data-action='change-toast-dedupe' data-channel='${p}' style='padding:0 6px;'>
            <option value='compact' ${dedupe === 'compact' ? 'selected' : ''}>仅简洁模式</option>
            <option value='on' ${dedupe === 'on' ? 'selected' : ''}>始终合并</option>
            <option value='off' ${dedupe === 'off' ? 'selected' : ''}>关闭合并</option>
          </select>
        </div>
        <button type='button' class='td-btn sm primary' data-action='apply-toast-rules' data-channel='${p}' style='height:30px;align-self:flex-end;'>应用</button>
      </div>
      <div style='display:flex;align-items:center;gap:6px;padding-top:5px;border-top:1px dashed var(--td-border);font-size:12px;'>
        <input type='checkbox' class='td-checkbox sm' data-action='toggle-toast-error-sticky' data-channel='${p}' ${errSticky ? 'checked' : ''} />
        <span>报错（error）不自动消失，仅点击 × 关闭（防误关、不被新通知挤掉）</span>
      </div>
    </div>`;
}

function syncToastRulesDom(modalLayerEl, p, s) {
  if (!modalLayerEl) return;
  const infoEl = modalLayerEl.querySelector(`#td-${p}-toast-info-sec`);
  const warnEl = modalLayerEl.querySelector(`#td-${p}-toast-warn-sec`);
  const errEl = modalLayerEl.querySelector(`#td-${p}-toast-err-sec`);
  const errWrap = modalLayerEl.querySelector(`[data-role='${p}-toast-err-sec-wrap']`);
  const maxEl = modalLayerEl.querySelector(`#td-${p}-toast-max-count`);
  const stickyEl = modalLayerEl.querySelector(`[data-action='toggle-toast-error-sticky'][data-channel='${p}']`);
  const dedupeEl = modalLayerEl.querySelector(`[data-action='change-toast-dedupe'][data-channel='${p}']`);
  const isSticky = !!s[`${p}ToastErrorSticky`];
  if (infoEl) infoEl.value = String(normToastSec(s[`${p}ToastInfoSec`]));
  if (warnEl) warnEl.value = String(normToastSec(s[`${p}ToastWarnSec`]));
  if (errEl) {
    errEl.value = String(normToastSec(s[`${p}ToastErrorSec`]));
    errEl.disabled = isSticky;
  }
  if (errWrap) errWrap.style.opacity = isSticky ? '0.52' : '1';
  if (maxEl) maxEl.value = String(normToastMaxCount(s[`${p}ToastMaxCount`]));
  if (stickyEl) stickyEl.checked = isSticky;
  if (dedupeEl) dedupeEl.value = normToastDedupeMode(s[`${p}ToastDedupe`]);
}

export const assistUiModule = {
  renderModal(m, modalLayerEl) {
    if (m.type !== 'assistCenter') return false;
    const prevScroll = modalLayerEl.querySelector('.td-modal-body')?.scrollTop || 0;
    const s = state.store.settings;

    const collapseNative = !!s.collapseNativePresetSettings;
    const renderNativeOnToggle = !!s.renderNativeOnToggle;
    const autoScrollBottom = !!s.autoScrollToBottomOnChatOpen;
    const autoScrollNewTop = !!s.autoScrollToNewMessageTop;
    const enableSelQuickBar = s.enableSelectionQuickBar !== false;
    const lockPortrait = s.browserFullscreenLockPortrait !== false;
    const exitOnHide = s.browserFullscreenExitOnHide !== false;
    const notchSafe = !!s.browserFullscreenNotchSafe;
    const notchTop = Number(s.browserFullscreenNotchTop ?? 28);
    const notchBottom = Number(s.browserFullscreenNotchBottom ?? 12);
    const notchSide = Number(s.browserFullscreenNotchSide ?? 0);
    const takeoverNativeToast = !!s.takeoverNativeToast;
    const nativeCompactToast = !!s.nativeCompactToast;
    const nativeToastThemeObj = NATIVE_TOAST_THEME_OPTIONS.find((o) => o.id === (s.nativeToastTheme || 'glass')) || NATIVE_TOAST_THEME_OPTIONS[0];
    const nativeToastPosObj = NATIVE_TOAST_POS_OPTIONS.find((o) => o.id === (s.nativeToastPosition || 'top-right')) || NATIVE_TOAST_POS_OPTIONS[0];
    const tdToastThemeObj = TOAST_THEME_OPTIONS.find((o) => o.id === (s.tdToastTheme || 'panel')) || TOAST_THEME_OPTIONS[0];
    const tdSilentToast = !!s.tdSilentToast;
    const tdCompactToast = !!s.tdCompactToast;
    const nativeCount = (collapseNative ? 1 : 0) + (renderNativeOnToggle ? 1 : 0) + (autoScrollBottom ? 1 : 0) + (autoScrollNewTop ? 1 : 0) + (enableSelQuickBar ? 1 : 0) + (takeoverNativeToast ? 1 : 0);
    const isBrowserFs = !!getBrowserFullscreenEl();

    const apiMonOn = s.enableApiMonitorBubble !== false;
    const apiMonRingOn = s.enableApiMonitorRing !== false;
    const apiMonSlow = Number(s.apiMonitorSlowSec) || 45;
    const apiMonStall = Number(s.apiMonitorStallSec) || 30;
    const apiMonTitleOn = s.enableApiMonitorTitleAlert !== false;
    const tagRepairHintOn = s.enableTagRepairHint !== false;
    const autoRetryOn = !!s.apiAutoRetryEnabled;
    const autoRetryMax = Number(s.apiAutoRetryMax) || 2;
    const autoRetryDelay = Number(s.apiAutoRetryDelaySec) || 4;
    const minCharsRaw = Number(s.apiAutoRetryMinChars);
    const autoRetryMinChars = (!Number.isNaN(minCharsRaw) && minCharsRaw >= 1 && minCharsRaw <= 2000) ? Math.round(minCharsRaw) : 50;
    const retryOnNet = s.apiAutoRetryOnNetwork !== false;
    const retryOnEmpty = s.apiAutoRetryOnEmpty !== false;
    const retryOnShort = !!s.apiAutoRetryOnShort;
    const retryOn429 = !!s.apiAutoRetryOn429;
    const retryOnTimeout = !!s.apiAutoRetryOnTimeout;

    modalLayerEl.innerHTML = `
      <div class='td-modal td-modal-tall'>
        <div class='td-modal-head'>
          <div class='td-modal-title'>${ICONS.sparkles} 辅助中心</div>
          <div class='td-modal-head-actions'>
            <button type='button' class='td-icon-btn' data-action='close-modal'>${ICONS.close}</button>
          </div>
        </div>
        <div class='td-modal-body' style='overflow-anchor:none;'>
          <details class='td-storage-card td-storage-module' ${m.secNativeOpen ? 'open' : ''}>
            <summary class='td-storage-card-head td-storage-module-head' data-action='assist-toggle-sec' data-sec='secNativeOpen'>
              <span class='td-storage-module-title'>酒馆原生界面辅助</span>
              <span class='td-src-badge' data-role='assist-native-badge'>已开 ${nativeCount}/6</span>
            </summary>
            <div class='td-storage-module-body'>
              <div class='td-setting-row' style='flex-direction:column;align-items:stretch;gap:8px;'>
                <div style='display:flex;align-items:center;justify-content:space-between;gap:12px;'>
                  <div>
                    <div class='td-setting-title'>浏览器网页全屏</div>
                    <div class='td-setting-desc'>隐藏浏览器地址栏与标签页（部分移动端浏览器可能不支持）</div>
                  </div>
                  <button type='button' class='td-btn sm ${isBrowserFs ? 'primary' : ''}' data-action='toggle-browser-fullscreen' data-role='browser-fs-btn'>${isBrowserFs ? `${ICONS.minimize} 退出全屏` : `${ICONS.maximize} 进入全屏`}</button>
                </div>
                <div style='display:flex;align-items:center;gap:14px;flex-wrap:wrap;padding-top:6px;border-top:1px dashed var(--td-border);font-size:12px;'>
                  <span style='display:inline-flex;align-items:center;gap:5px;'>
                    <input type='checkbox' class='td-checkbox sm' data-action='toggle-browser-fs-lock-portrait' ${lockPortrait ? 'checked' : ''} />
                    <span>锁定竖屏防切后台变横屏</span>
                  </span>
                  <span style='display:inline-flex;align-items:center;gap:5px;'>
                    <input type='checkbox' class='td-checkbox sm' data-action='toggle-browser-fs-exit-on-hide' ${exitOnHide ? 'checked' : ''} />
                    <span>切后台自动退出全屏</span>
                  </span>
                  <span style='display:inline-flex;align-items:center;gap:5px;'>
                    <input type='checkbox' class='td-checkbox sm' data-action='toggle-browser-fs-notch-safe' ${notchSafe ? 'checked' : ''} />
                    <span>刘海屏 / 安全区留白适配</span>
                  </span>
                </div>
                <div data-role='browser-fs-lock-status' style='display:${fsLockStatusMsg ? 'block' : 'none'};font-size:11px;color:var(--td-single);line-height:1.4;'>${escapeHtml(fsLockStatusMsg)}</div>
                <div data-role='browser-fs-notch-box' style='display:${notchSafe ? 'flex' : 'none'};flex-direction:column;gap:5px;padding-top:4px;'>
                  <div style='font-size:11px;color:var(--td-text-muted);'>安卓部分浏览器全屏下返回 0px 安全区，可按机身刘海/手势条手动微调最小留白 (px)：</div>
                  <div style='display:grid;grid-template-columns:1fr 1fr 1fr auto;gap:5px;align-items:end;'>
                    <div class='td-field' style='gap:2px;'>
                      <span class='td-label' style='font-size:10.5px;'>顶部</span>
                      <input class='td-input' id='td-fs-notch-top' type='number' min='0' max='80' value='${notchTop}' style='height:30px;font-size:12px;padding:0 6px;' />
                    </div>
                    <div class='td-field' style='gap:2px;'>
                      <span class='td-label' style='font-size:10.5px;'>底部</span>
                      <input class='td-input' id='td-fs-notch-bottom' type='number' min='0' max='60' value='${notchBottom}' style='height:30px;font-size:12px;padding:0 6px;' />
                    </div>
                    <div class='td-field' style='gap:2px;'>
                      <span class='td-label' style='font-size:10.5px;'>左右</span>
                      <input class='td-input' id='td-fs-notch-side' type='number' min='0' max='60' value='${notchSide}' style='height:30px;font-size:12px;padding:0 6px;' />
                    </div>
                    <button type='button' class='td-btn sm primary' data-action='apply-browser-fs-notch' style='height:30px;'>应用</button>
                  </div>
                </div>
              </div>
              <div class='td-setting-row'>
                <div>
                  <div class='td-setting-title'>折叠酒馆原生预设设定区域</div>
                  <div class='td-setting-desc'>将预设下拉框下方的原生设定区折叠，可随时点横条原样展开</div>
                </div>
                <button type='button' class='td-switch ${collapseNative ? 'on' : ''}' data-action='toggle-native-preset-collapse'></button>
              </div>
              <div class='td-setting-row'>
                <div>
                  <div class='td-setting-title'>开关条目时重绘酒馆原生预设列表</div>
                  <div class='td-setting-desc'>关闭后可显著减少大型预设开关卡顿（状态仍实时生效）</div>
                </div>
                <button type='button' class='td-switch ${renderNativeOnToggle ? 'on' : ''}' data-action='toggle-render-native-on-toggle'></button>
              </div>
              <div class='td-setting-row'>
                <div>
                  <div class='td-setting-title'>打开对话自动跳到底部</div>
                  <div class='td-setting-desc'>进入或切换对话时自动滚到底部查看最新消息</div>
                </div>
                <button type='button' class='td-switch ${autoScrollBottom ? 'on' : ''}' data-action='toggle-auto-scroll-bottom'></button>
              </div>
              <div class='td-setting-row'>
                <div>
                  <div class='td-setting-title'>自动滚动到新消息开头</div>
                  <div class='td-setting-desc'>收到新回复后自动将该消息滚动到视口顶部</div>
                </div>
                <button type='button' class='td-switch ${autoScrollNewTop ? 'on' : ''}' data-action='toggle-auto-scroll-new-msg-top'></button>
              </div>
              <div class='td-setting-row'>
                <div>
                  <div class='td-setting-title'>聊天划线快捷收藏/记笔记浮条</div>
                  <div class='td-setting-desc'>选中正文时弹出快捷浮条，一键收藏或记为笔记</div>
                </div>
                <button type='button' class='td-switch ${enableSelQuickBar ? 'on' : ''}' data-action='toggle-selection-quick-bar'></button>
              </div>
              <div class='td-setting-row'>
                <div>
                  <div class='td-setting-title'>接管酒馆全部 UI 通知</div>
                  <div class='td-setting-desc'>替换酒馆原生通知弹窗（徽标：ST，默认右上角）</div>
                </div>
                <button type='button' class='td-switch ${takeoverNativeToast ? 'on' : ''}' data-action='toggle-native-toast-takeover'></button>
              </div>
              <div class='td-setting-row' data-role='native-toast-sub' style='display:${takeoverNativeToast ? 'flex' : 'none'};'>
                <div style='display:flex;align-items:center;gap:10px;min-width:0;flex:1;'>
                  <span class='td-swatch' style='background:${escapeHtml(nativeToastThemeObj.swatch)};'></span>
                  <div>
                    <div class='td-setting-title'>酒馆通知 UI 主题</div>
                    <div class='td-setting-desc'>当前：${escapeHtml(nativeToastThemeObj.name)}</div>
                  </div>
                </div>
                <div style='display:flex;gap:5px;flex-shrink:0;'>
                  <button type='button' class='td-btn sm' data-action='preview-native-toast'>测试</button>
                  <button type='button' class='td-btn sm' data-action='open-select-popup' data-select-type='nativeToastTheme'>选择</button>
                </div>
              </div>
              <div class='td-setting-row' data-role='native-toast-pos-sub' style='display:${takeoverNativeToast ? 'flex' : 'none'};'>
                <div>
                  <div class='td-setting-title'>酒馆通知显示位置</div>
                  <div class='td-setting-desc'>当前：${escapeHtml(nativeToastPosObj.name)}</div>
                </div>
                <button type='button' class='td-btn sm' data-action='open-select-popup' data-select-type='nativeToastPosition'>选择位置</button>
              </div>
              <div class='td-setting-row' data-role='native-toast-compact-sub' style='display:${takeoverNativeToast ? 'flex' : 'none'};'>
                <div>
                  <div class='td-setting-title'>酒馆通知简洁模式</div>
                  <div class='td-setting-desc'>单行紧凑胶囊、已自动隐藏冗余 SillyTavern 标题；长文点击可展开</div>
                </div>
                <button type='button' class='td-switch ${nativeCompactToast ? 'on' : ''}' data-action='toggle-native-toast-compact'></button>
              </div>
              ${renderToastRulesBoxHtml('native', s, takeoverNativeToast)}
            </div>
          </details>

          <details class='td-storage-card td-storage-module' ${m.secToastOpen ? 'open' : ''}>
            <summary class='td-storage-card-head td-storage-module-head' data-action='assist-toggle-sec' data-sec='secToastOpen'>
              <span class='td-storage-module-title'>插件通知优化（徽标：TD）</span>
              <span class='td-mode-tag ${tdSilentToast ? 'single' : 'ok'}' data-role='assist-toast-badge'>${escapeHtml(formatTdToastBadgeText(s, tdToastThemeObj.name))}</span>
            </summary>
            <div class='td-storage-module-body'>
              <div class='td-setting-row'>
                <div style='display:flex;align-items:center;gap:10px;min-width:0;flex:1;'>
                  <span class='td-swatch' style='background:${escapeHtml(tdToastThemeObj.swatch)};'></span>
                  <div>
                    <div class='td-setting-title'>插件通知 UI 主题</div>
                    <div class='td-setting-desc'>当前：${escapeHtml(tdToastThemeObj.name)}</div>
                  </div>
                </div>
                <div style='display:flex;gap:5px;flex-shrink:0;'>
                  <button type='button' class='td-btn sm' data-action='preview-td-toast'>测试</button>
                  <button type='button' class='td-btn sm' data-action='open-select-popup' data-select-type='tdToastTheme'>选择</button>
                </div>
              </div>
              <div class='td-setting-row'>
                <div>
                  <div class='td-setting-title'>静默通知</div>
                  <div class='td-setting-desc'>开启后仅警告和报错弹窗，普通/成功提示仅记入日志</div>
                </div>
                <button type='button' class='td-switch ${tdSilentToast ? 'on' : ''}' data-action='toggle-td-silent-toast'></button>
              </div>
              <div class='td-setting-row'>
                <div>
                  <div class='td-setting-title'>简洁通知模式</div>
                  <div class='td-setting-desc'>单行紧凑胶囊、缩短停留并默认限制同屏 2 条；长文点击可展开</div>
                </div>
                <button type='button' class='td-switch ${tdCompactToast ? 'on' : ''}' data-action='toggle-td-compact-toast'></button>
              </div>
              ${renderToastRulesBoxHtml('td', s, true)}
            </div>
          </details>

          <details class='td-storage-card td-storage-module' ${m.secApiMonOpen ? 'open' : ''}>
            <summary class='td-storage-card-head td-storage-module-head' data-action='assist-toggle-sec' data-sec='secApiMonOpen'>
              <span class='td-storage-module-title'>API 监控与悬浮球气泡</span>
              <span class='td-mode-tag ${apiMonOn ? 'ok' : (autoRetryOn ? 'single' : 'is-ignored')}' data-role='settings-apimon-badge'>${escapeHtml(formatApiMonBadge(s))}</span>
            </summary>
            <div class='td-storage-module-body'>
              <div class='td-setting-row'>
                <div>
                  <div class='td-setting-title'>启用悬浮球 API 监控气泡</div>
                  <div class='td-setting-desc'>报错、假 200 空回、截断、断网、慢响或停滞时由悬浮球及时预警</div>
                </div>
                <button type='button' class='td-switch ${apiMonOn ? 'on' : ''}' data-action='toggle-api-monitor-bubble'></button>
              </div>
              <div class='td-setting-row' data-role='apimon-ring-row' style='display:${apiMonOn ? 'flex' : 'none'};'>
                <div>
                  <div class='td-setting-title'>悬浮球状态指示环</div>
                  <div class='td-setting-desc'>外圈呼吸光环（等待=蓝 / 流式=绿 / 预警=琥珀 / 报错=红）</div>
                </div>
                <button type='button' class='td-switch ${apiMonRingOn ? 'on' : ''}' data-action='toggle-api-monitor-ring'></button>
              </div>
              <div class='td-size-box' data-role='apimon-cfg-box' style='display:${apiMonOn ? 'flex' : 'none'};'>
                <div class='td-size-box-head'>
                  <span class='td-setting-title'>预警阈值设置 (秒)</span>
                  <div style='display:flex;gap:5px;flex-wrap:wrap;'>
                    <button type='button' class='td-chip sm' data-action='apimon-open-history'>查看记录</button>
                    <button type='button' class='td-chip sm' data-action='test-api-monitor-bubble' data-kind='warn'>测卡顿</button>
                    <button type='button' class='td-chip sm' data-action='test-api-monitor-bubble' data-kind='error'>测报错</button>
                  </div>
                </div>
                <div class='td-size-inputs'>
                  <div class='td-size-input-col'>
                    <span class='td-label'>首响超时 (10 ~ 300s)</span>
                    <input class='td-input' id='td-apimon-slow-input' type='number' min='10' max='300' value='${apiMonSlow}' />
                  </div>
                  <div class='td-size-input-col'>
                    <span class='td-label'>流式停滞 (10 ~ 300s)</span>
                    <input class='td-input' id='td-apimon-stall-input' type='number' min='10' max='300' value='${apiMonStall}' />
                  </div>
                  <button type='button' class='td-btn primary' data-action='apply-api-monitor-thresholds' style='height:38px;align-self:flex-end;'>应用</button>
                </div>
                <div style='display:flex;flex-wrap:wrap;gap:8px 14px;padding-top:6px;border-top:1px dashed var(--td-border);font-size:12px;'>
                  <span style='display:inline-flex;align-items:center;gap:5px;'>
                    <input type='checkbox' class='td-checkbox sm' data-action='toggle-api-monitor-opt' data-key='enableApiMonitorTitleAlert' ${apiMonTitleOn ? 'checked' : ''} />
                    <span>后台标签页标题提醒</span>
                  </span>
                  <span style='display:inline-flex;align-items:center;gap:5px;'>
                    <input type='checkbox' class='td-checkbox sm' data-action='toggle-api-monitor-opt' data-key='enableTagRepairHint' ${tagRepairHintOn ? 'checked' : ''} />
                    <span>未闭合标签轻检测提示</span>
                  </span>
                </div>
              </div>
              <div class='td-setting-row'>
                <div>
                  <div class='td-setting-title'>正文请求错误自动重试</div>
                  <div class='td-setting-desc'>仅作用于酒馆主对话；触发前弹倒计时气泡（可随时取消），400/401/403/404/413 与风控拦截绝不重试</div>
                </div>
                <button type='button' class='td-switch ${autoRetryOn ? 'on' : ''}' data-action='toggle-api-auto-retry'></button>
              </div>
              <div class='td-size-box' data-role='apimon-retry-cfg-box' style='display:${autoRetryOn ? 'flex' : 'none'};'>
                <div data-role='apimon-retry-mon-tip' style='font-size:11px;color:${apiMonOn ? 'var(--td-text-muted)' : 'var(--td-single)'};line-height:1.45;'>${escapeHtml(formatTimeoutRetryRuleText(s))}</div>
                <div style='display:flex;flex-wrap:wrap;gap:8px 12px;font-size:12px;'>
                  <span style='display:inline-flex;align-items:center;gap:5px;'>
                    <input type='checkbox' class='td-checkbox sm' data-action='toggle-api-auto-retry-flag' data-key='apiAutoRetryOnNetwork' ${retryOnNet ? 'checked' : ''} />
                    <span>5xx / 断网 / 流式中断</span>
                  </span>
                  <span style='display:inline-flex;align-items:center;gap:5px;'>
                    <input type='checkbox' class='td-checkbox sm' data-action='toggle-api-auto-retry-flag' data-key='apiAutoRetryOnEmpty' ${retryOnEmpty ? 'checked' : ''} />
                    <span>空回复 (假200)</span>
                  </span>
                  <span style='display:inline-flex;align-items:center;gap:5px;'>
                    <input type='checkbox' class='td-checkbox sm' data-action='toggle-api-auto-retry-flag' data-key='apiAutoRetryOnShort' ${retryOnShort ? 'checked' : ''} />
                    <span data-role='apimon-retry-short-label'>回复过短（&lt; ${autoRetryMinChars} 字）</span>
                  </span>
                  <span style='display:inline-flex;align-items:center;gap:5px;'>
                    <input type='checkbox' class='td-checkbox sm' data-action='toggle-api-auto-retry-flag' data-key='apiAutoRetryOn429' ${retryOn429 ? 'checked' : ''} />
                    <span>429 限流（至少等10s）</span>
                  </span>
                  <span style='display:inline-flex;align-items:center;gap:5px;'>
                    <input type='checkbox' class='td-checkbox sm' data-action='toggle-api-auto-retry-flag' data-key='apiAutoRetryOnTimeout' ${retryOnTimeout ? 'checked' : ''} />
                    <span data-role='apimon-retry-timeout-label'>超时 / 停滞（${apiMonSlow}s / ${apiMonStall}s）</span>
                  </span>
                </div>
                <div class='td-size-inputs'>
                  <div class='td-size-input-col'>
                    <span class='td-label'>最大次数 (1 ~ 5)</span>
                    <input class='td-input' id='td-apimon-retry-max' type='number' min='1' max='5' value='${autoRetryMax}' />
                  </div>
                  <div class='td-size-input-col'>
                    <span class='td-label'>基础间隔 (2 ~ 60s)</span>
                    <input class='td-input' id='td-apimon-retry-delay' type='number' min='2' max='60' value='${autoRetryDelay}' />
                  </div>
                  <div class='td-size-input-col'>
                    <span class='td-label'>过短字数 (1 ~ 2000字)</span>
                    <input class='td-input' id='td-apimon-retry-min-chars' type='number' min='1' max='2000' value='${autoRetryMinChars}' />
                  </div>
                  <button type='button' class='td-btn primary' data-action='apply-api-auto-retry-cfg' style='height:38px;align-self:flex-end;'>应用</button>
                </div>
              </div>
            </div>
          </details>

          ${renderAlertMediaSectionHtml(m)}

          ${renderAssistTagRepairSectionHtml(m)}

          <div class='td-setting-row' style='background:var(--td-surface);border-color:var(--td-border-strong);'>
            <div>
              <div class='td-setting-title'>插件深度健康自检 / 诊断</div>
              <div class='td-setting-desc'>检测宿主接口、后端文件可读性、快照载荷、方案引用、API 额度与近期报错</div>
            </div>
            <button type='button' class='td-btn sm primary' data-action='open-health-check'>${ICONS.database} 开始自检</button>
          </div>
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

  handleClick(e, actionEl, action) {
    const panelMainEl = uiCtx.getPanelMainEl();
    const modalLayerEl = uiCtx.getModalLayer();

    if (action === 'open-assist-center') {
      state.modal = { type: 'assistCenter' };
      uiCtx.renderModal();
      return true;
    }
    if (action === 'assist-toggle-sec' && state.modal?.type === 'assistCenter') {
      const sec = actionEl.getAttribute('data-sec');
      if (sec) state.modal[sec] = !state.modal[sec];
      return true;
    }
    if (action === 'toggle-browser-fs-lock-portrait') {
      const nextVal = !!actionEl.checked;
      state.store.settings.browserFullscreenLockPortrait = nextVal;
      saveStore(state.store);
      if (getBrowserFullscreenEl()) {
        if (nextVal) tryLockPortraitOrientation();
        else tryUnlockOrientation();
      }
      notify('info', nextVal ? '已开启：网页全屏锁定竖屏方向' : '已关闭：网页全屏方向锁定');
      return true;
    }
    if (action === 'toggle-browser-fs-exit-on-hide') {
      const nextVal = !!actionEl.checked;
      state.store.settings.browserFullscreenExitOnHide = nextVal;
      saveStore(state.store);
      notify('info', nextVal ? '已开启：切后台自动退出全屏' : '已关闭：切后台自动退出全屏');
      return true;
    }
    if (action === 'toggle-browser-fs-notch-safe') {
      const nextVal = !!actionEl.checked;
      state.store.settings.browserFullscreenNotchSafe = nextVal;
      saveStore(state.store);
      const box = modalLayerEl?.querySelector("[data-role='browser-fs-notch-box']");
      if (box) box.style.display = nextVal ? 'flex' : 'none';
      syncBrowserFullscreenEffects();
      notify('info', nextVal ? '已开启：全屏刘海屏安全区留白适配' : '已关闭：全屏刘海屏安全区留白适配');
      return true;
    }
    if (action === 'apply-browser-fs-notch') {
      const topPx = Math.max(0, Math.min(80, Math.round(Number(modalLayerEl?.querySelector('#td-fs-notch-top')?.value) || 0)));
      const botPx = Math.max(0, Math.min(60, Math.round(Number(modalLayerEl?.querySelector('#td-fs-notch-bottom')?.value) || 0)));
      const sidePx = Math.max(0, Math.min(60, Math.round(Number(modalLayerEl?.querySelector('#td-fs-notch-side')?.value) || 0)));
      state.store.settings.browserFullscreenNotchTop = topPx;
      state.store.settings.browserFullscreenNotchBottom = botPx;
      state.store.settings.browserFullscreenNotchSide = sidePx;
      saveStore(state.store);
      syncBrowserFullscreenEffects();
      notify('success', `已更新安全区最小留白：顶 ${topPx}px / 底 ${botPx}px / 侧 ${sidePx}px`);
      return true;
    }
    if (action === 'toggle-td-silent-toast') {
      const nextVal = !state.store.settings.tdSilentToast;
      state.store.settings.tdSilentToast = nextVal;
      saveStore(state.store);
      syncNotifyRuntimeConfig(state.store.settings);
      actionEl.classList.toggle('on', nextVal);
      syncAssistBadges(modalLayerEl);
      notify(nextVal ? 'warning' : 'info', nextVal ? '已开启静默通知：仅警告和报错弹窗' : '已关闭静默通知：恢复全部插件弹窗', { forceShow: true });
      return true;
    }
    if (action === 'toggle-td-compact-toast') {
      const nextVal = !state.store.settings.tdCompactToast;
      state.store.settings.tdCompactToast = nextVal;
      saveStore(state.store);
      syncNotifyRuntimeConfig(state.store.settings);
      actionEl.classList.toggle('on', nextVal);
      syncAssistBadges(modalLayerEl);
      notify('info', nextVal ? '已开启简洁通知模式：单行紧凑展示，长文点击可展开查看完整内容' : '已关闭简洁通知模式：恢复完整插件通知样式', { forceShow: true });
      return true;
    }
    if (action === 'toggle-toast-error-sticky') {
      const p = actionEl.getAttribute('data-channel') === 'native' ? 'native' : 'td';
      const nextVal = !!actionEl.checked;
      state.store.settings[`${p}ToastErrorSticky`] = nextVal;
      saveStore(state.store);
      syncNotifyRuntimeConfig(state.store.settings);
      syncToastRulesDom(modalLayerEl, p, state.store.settings);
      if (p === 'td') syncAssistBadges(modalLayerEl);
      const label = p === 'native' ? '酒馆通知' : '插件通知';
      notify('info', nextVal ? `已开启${label}报错常驻：仅点击 × 关闭` : `已关闭${label}报错常驻：按设定时长自动消失`, { forceShow: true });
      return true;
    }
    if (action === 'apply-toast-rules') {
      const p = actionEl.getAttribute('data-channel') === 'native' ? 'native' : 'td';
      const rawInfo = Number(modalLayerEl?.querySelector(`#td-${p}-toast-info-sec`)?.value);
      const rawWarn = Number(modalLayerEl?.querySelector(`#td-${p}-toast-warn-sec`)?.value);
      const rawErr = Number(modalLayerEl?.querySelector(`#td-${p}-toast-err-sec`)?.value);
      const rawMax = Number(modalLayerEl?.querySelector(`#td-${p}-toast-max-count`)?.value);
      if ([rawInfo, rawWarn, rawErr, rawMax].some((n) => Number.isNaN(n))) {
        notify('warning', '请输入有效的数字');
        return true;
      }
      state.store.settings[`${p}ToastInfoSec`] = normToastSec(rawInfo);
      state.store.settings[`${p}ToastWarnSec`] = normToastSec(rawWarn);
      state.store.settings[`${p}ToastErrorSec`] = normToastSec(rawErr);
      state.store.settings[`${p}ToastMaxCount`] = normToastMaxCount(rawMax);
      saveStore(state.store);
      syncNotifyRuntimeConfig(state.store.settings);
      syncToastRulesDom(modalLayerEl, p, state.store.settings);
      const s = state.store.settings;
      const fmtSec = (v) => (v > 0 ? `${v}s` : '自动');
      const maxTxt = s[`${p}ToastMaxCount`] > 0 ? `${s[`${p}ToastMaxCount`]}条` : '自动';
      notify('success', `已更新${p === 'native' ? '酒馆' : '插件'}通知规则：普通 ${fmtSec(s[`${p}ToastInfoSec`])} / 警告 ${fmtSec(s[`${p}ToastWarnSec`])} / 报错 ${s[`${p}ToastErrorSticky`] ? '常驻' : fmtSec(s[`${p}ToastErrorSec`])} · 同屏 ${maxTxt}`, { forceShow: true });
      return true;
    }
    if (action === 'reset-toast-rules') {
      const p = actionEl.getAttribute('data-channel') === 'native' ? 'native' : 'td';
      state.store.settings[`${p}ToastInfoSec`] = 0;
      state.store.settings[`${p}ToastWarnSec`] = 0;
      state.store.settings[`${p}ToastErrorSec`] = 0;
      state.store.settings[`${p}ToastMaxCount`] = 0;
      state.store.settings[`${p}ToastErrorSticky`] = false;
      state.store.settings[`${p}ToastDedupe`] = 'compact';
      saveStore(state.store);
      syncNotifyRuntimeConfig(state.store.settings);
      syncToastRulesDom(modalLayerEl, p, state.store.settings);
      if (p === 'td') syncAssistBadges(modalLayerEl);
      notify('info', `已恢复${p === 'native' ? '酒馆' : '插件'}通知自定义规则为默认`, { forceShow: true });
      return true;
    }
    if (action === 'preview-td-toast') {
      notify('success', '这是一条 TavernDeck 插件通知预览', { forceShow: true });
      return true;
    }
    if (action === 'preview-error-toast') {
      const p = actionEl.getAttribute('data-channel') === 'native' ? 'native' : 'td';
      const isSticky = !!state.store.settings[`${p}ToastErrorSticky`];
      const msg = isSticky
        ? `这是一条${p === 'native' ? '酒馆' : '插件'}报错测试通知（已开启报错常驻，点击右侧 × 才会关闭；简洁模式下点击正文可展开/收起全文）`
        : `这是一条${p === 'native' ? '酒馆' : '插件'}报错测试通知（按当前报错停留时长自动消失）`;
      if (p === 'native') {
        showToastElement({ channel: 'native', kind: 'error', title: 'SillyTavern', message: msg, sourceBadge: 'ST' });
      } else {
        notify('error', msg, { forceShow: true, skipLog: true });
      }
      return true;
    }
    if (action === 'toggle-browser-fullscreen') {
      if (!isBrowserFullscreenSupported()) {
        notify('warning', '当前浏览器不支持网页全屏 API（iOS Safari 可尝试“添加到主屏幕”获得全屏体验）');
        return true;
      }
      toggleBrowserFullscreen()
        .then((entered) => {
          const btn = modalLayerEl?.querySelector("[data-role='browser-fs-btn']");
          if (btn) {
            btn.classList.toggle('primary', entered);
            btn.innerHTML = entered ? `${ICONS.minimize} 退出全屏` : `${ICONS.maximize} 进入全屏`;
          }
          setTimeout(() => uiCtx.repositionUI(), 80);
          notify('success', entered ? '已进入浏览器全屏模式' : '已退出浏览器全屏模式');
        })
        .catch((err) => {
          logWarn('切换浏览器全屏失败', err);
          notify('warning', `切换全屏失败: ${err?.message || err}`);
        });
      return true;
    }
    if (action === 'toggle-native-preset-collapse') {
      const nextVal = !state.store.settings.collapseNativePresetSettings;
      state.store.settings.collapseNativePresetSettings = nextVal;
      saveStore(state.store); actionEl.classList.toggle('on', nextVal); syncNativePresetCollapse();
      syncAssistBadges(modalLayerEl);
      notify('info', nextVal ? '已折叠酒馆原生预设设定区域' : '已展开酒馆原生预设设定区域');
      return true;
    }
    if (action === 'toggle-render-native-on-toggle') {
      const nextVal = !state.store.settings.renderNativeOnToggle;
      state.store.settings.renderNativeOnToggle = nextVal;
      saveStore(state.store);
      panelMainEl?.querySelectorAll("[data-action='toggle-render-native-on-toggle']").forEach((el) => el.classList.toggle('on', nextVal));
      modalLayerEl?.querySelectorAll("[data-action='toggle-render-native-on-toggle']").forEach((el) => el.classList.toggle('on', nextVal));
      syncAssistBadges(modalLayerEl);
      notify('info', nextVal ? '已开启：开关条目时同步重绘酒馆原生预设列表' : '已关闭原生重绘：分组开关条目将跳过后台列表重绘以减少卡顿');
      return true;
    }
    if (action === 'toggle-auto-scroll-bottom') {
      const nextVal = !state.store.settings.autoScrollToBottomOnChatOpen;
      state.store.settings.autoScrollToBottomOnChatOpen = nextVal;
      saveStore(state.store); actionEl.classList.toggle('on', nextVal); syncAssistBadges(modalLayerEl);
      notify('info', nextVal ? '已开启：打开对话自动跳到底部' : '已关闭：打开对话自动跳到底部');
      return true;
    }
    if (action === 'toggle-auto-scroll-new-msg-top') {
      const nextVal = !state.store.settings.autoScrollToNewMessageTop;
      state.store.settings.autoScrollToNewMessageTop = nextVal;
      saveStore(state.store); actionEl.classList.toggle('on', nextVal); syncAssistBadges(modalLayerEl);
      notify('info', nextVal ? '已开启：自动滚动到新消息开头' : '已关闭：自动滚动到新消息开头');
      return true;
    }
    if (action === 'toggle-selection-quick-bar') {
      const nextVal = !(state.store.settings.enableSelectionQuickBar !== false);
      state.store.settings.enableSelectionQuickBar = nextVal;
      saveStore(state.store); actionEl.classList.toggle('on', nextVal); syncAssistBadges(modalLayerEl);
      notify('info', nextVal ? '已开启：聊天划线快捷浮条' : '已关闭：聊天划线快捷浮条');
      return true;
    }
    if (action === 'toggle-native-toast-takeover') {
      const nextVal = !state.store.settings.takeoverNativeToast;
      state.store.settings.takeoverNativeToast = nextVal;
      saveStore(state.store);
      actionEl.classList.toggle('on', nextVal);
      syncAssistBadges(modalLayerEl);
      syncNativeToastHook();
      const themeRow = modalLayerEl?.querySelector("[data-role='native-toast-sub']");
      const posRow = modalLayerEl?.querySelector("[data-role='native-toast-pos-sub']");
      const compactRow = modalLayerEl?.querySelector("[data-role='native-toast-compact-sub']");
      const rulesBox = modalLayerEl?.querySelector("[data-role='native-toast-rules-box']");
      if (themeRow) themeRow.style.display = nextVal ? 'flex' : 'none';
      if (posRow) posRow.style.display = nextVal ? 'flex' : 'none';
      if (compactRow) compactRow.style.display = nextVal ? 'flex' : 'none';
      if (rulesBox) rulesBox.style.display = nextVal ? 'flex' : 'none';
      if (nextVal) {
        const t = (typeof toastr !== 'undefined' ? toastr : null) || window.toastr;
        if (t && typeof t.info === 'function') t.info('酒馆原生通知已由 TavernDeck 接管美化', 'SillyTavern');
        else showToastElement({ channel: 'native', kind: 'info', message: '酒馆原生通知已由 TavernDeck 接管美化', sourceBadge: 'ST' });
      } else {
        notify('info', '已恢复酒馆原生通知样式');
      }
      return true;
    }
    if (action === 'toggle-native-toast-compact') {
      const nextVal = !state.store.settings.nativeCompactToast;
      state.store.settings.nativeCompactToast = nextVal;
      saveStore(state.store);
      syncNotifyRuntimeConfig(state.store.settings);
      actionEl.classList.toggle('on', nextVal);
      showToastElement({
        channel: 'native',
        kind: 'info',
        message: nextVal ? '已开启酒馆通知简洁模式：单行紧凑展示，长文点击可展开查看完整内容' : '已关闭酒馆通知简洁模式：恢复完整样式',
        sourceBadge: 'ST',
      });
      return true;
    }
    if (action === 'preview-native-toast') {
      const t = (typeof toastr !== 'undefined' ? toastr : null) || window.toastr;
      if (t && typeof t.info === 'function' && state.store.settings.takeoverNativeToast) {
        t.info('这是一条模拟的酒馆原生 UI 通知预览', 'SillyTavern');
      } else {
        showToastElement({ channel: 'native', kind: 'info', message: '这是一条模拟的酒馆原生 UI 通知预览', sourceBadge: 'ST' });
      }
      return true;
    }
    if (action === 'toggle-api-monitor-bubble') {
      const nextVal = !(state.store.settings.enableApiMonitorBubble !== false);
      state.store.settings.enableApiMonitorBubble = nextVal;
      saveStore(state.store);
      actionEl.classList.toggle('on', nextVal);
      const box = modalLayerEl?.querySelector("[data-role='apimon-cfg-box']");
      if (box) box.style.display = nextVal ? 'flex' : 'none';
      const ringRow = modalLayerEl?.querySelector("[data-role='apimon-ring-row']");
      if (ringRow) ringRow.style.display = nextVal ? 'flex' : 'none';
      uiCtx.syncOrbStatusRing?.();
      syncTimeoutRetryRuleDom(modalLayerEl, state.store.settings);
      const badge = modalLayerEl?.querySelector("[data-role='settings-apimon-badge']");
      if (badge) {
        badge.textContent = formatApiMonBadge(state.store.settings);
        badge.className = `td-mode-tag ${nextVal ? 'ok' : (state.store.settings.apiAutoRetryEnabled ? 'single' : 'is-ignored')}`;
      }
      notify('info', nextVal ? '已开启悬浮球 API 监控气泡' : '已关闭悬浮球 API 监控气泡');
      return true;
    }
    if (action === 'toggle-api-monitor-ring') {
      const nextVal = !(state.store.settings.enableApiMonitorRing !== false);
      state.store.settings.enableApiMonitorRing = nextVal;
      saveStore(state.store);
      actionEl.classList.toggle('on', nextVal);
      uiCtx.syncOrbStatusRing?.();
      notify('info', nextVal ? '已开启悬浮球状态指示环' : '已关闭悬浮球状态指示环');
      return true;
    }
    if (action === 'toggle-api-monitor-opt') {
      const key = actionEl.getAttribute('data-key');
      if (key === 'enableApiMonitorTitleAlert' || key === 'enableTagRepairHint') {
        state.store.settings[key] = !!actionEl.checked;
        saveStore(state.store);
      }
      return true;
    }
    if (action === 'apply-api-monitor-thresholds') {
      const slowRaw = Number(modalLayerEl?.querySelector('#td-apimon-slow-input')?.value);
      const stallRaw = Number(modalLayerEl?.querySelector('#td-apimon-stall-input')?.value);
      if (Number.isNaN(slowRaw) || Number.isNaN(stallRaw)) {
        notify('warning', '请输入有效的秒数');
        return true;
      }
      const slowSec = Math.max(10, Math.min(300, Math.round(slowRaw)));
      const stallSec = Math.max(10, Math.min(300, Math.round(stallRaw)));
      state.store.settings.apiMonitorSlowSec = slowSec;
      state.store.settings.apiMonitorStallSec = stallSec;
      saveStore(state.store);
      const slowEl = modalLayerEl?.querySelector('#td-apimon-slow-input');
      const stallEl = modalLayerEl?.querySelector('#td-apimon-stall-input');
      if (slowEl) slowEl.value = String(slowSec);
      if (stallEl) stallEl.value = String(stallSec);
      syncTimeoutRetryRuleDom(modalLayerEl, state.store.settings);
      const badge = modalLayerEl?.querySelector("[data-role='settings-apimon-badge']");
      if (badge) {
        badge.textContent = formatApiMonBadge(state.store.settings);
      }
      notify('success', `已更新预警阈值：首响 ${slowSec}s / 停滞 ${stallSec}s`);
      return true;
    }
    if (action === 'test-api-monitor-bubble') {
      const kind = actionEl.getAttribute('data-kind') === 'warn' ? 'warn' : 'error';
      uiCtx.triggerTestApiBubble?.(kind);
      return true;
    }
    if (action === 'toggle-api-auto-retry') {
      const nextVal = !state.store.settings.apiAutoRetryEnabled;
      state.store.settings.apiAutoRetryEnabled = nextVal;
      if (!nextVal) cancelAutoRetry(true);
      saveStore(state.store);
      actionEl.classList.toggle('on', nextVal);
      const box = modalLayerEl?.querySelector("[data-role='apimon-retry-cfg-box']");
      if (box) box.style.display = nextVal ? 'flex' : 'none';
      const badge = modalLayerEl?.querySelector("[data-role='settings-apimon-badge']");
      if (badge) {
        badge.textContent = formatApiMonBadge(state.store.settings);
        badge.className = `td-mode-tag ${state.store.settings.enableApiMonitorBubble !== false ? 'ok' : (nextVal ? 'single' : 'is-ignored')}`;
      }
      notify('info', nextVal ? '已开启酒馆正文请求智能自动重试' : '已关闭正文请求自动重试');
      return true;
    }
    if (action === 'toggle-api-auto-retry-flag') {
      const key = actionEl.getAttribute('data-key');
      if (['apiAutoRetryOnNetwork', 'apiAutoRetryOnEmpty', 'apiAutoRetryOnShort', 'apiAutoRetryOn429', 'apiAutoRetryOnTimeout'].includes(key)) {
        state.store.settings[key] = !!actionEl.checked;
        saveStore(state.store);
      }
      return true;
    }
    if (action === 'apply-api-auto-retry-cfg') {
      const maxRaw = Number(modalLayerEl?.querySelector('#td-apimon-retry-max')?.value);
      const delayRaw = Number(modalLayerEl?.querySelector('#td-apimon-retry-delay')?.value);
      const minCharsRaw = Number(modalLayerEl?.querySelector('#td-apimon-retry-min-chars')?.value);
      if (Number.isNaN(maxRaw) || Number.isNaN(delayRaw) || Number.isNaN(minCharsRaw)) {
        notify('warning', '请输入有效的数值');
        return true;
      }
      const maxRetries = Math.max(1, Math.min(5, Math.round(maxRaw)));
      const baseDelaySec = Math.max(2, Math.min(60, Math.round(delayRaw)));
      const minChars = Math.max(1, Math.min(2000, Math.round(minCharsRaw)));
      state.store.settings.apiAutoRetryMax = maxRetries;
      state.store.settings.apiAutoRetryDelaySec = baseDelaySec;
      state.store.settings.apiAutoRetryMinChars = minChars;
      saveStore(state.store);
      const maxEl = modalLayerEl?.querySelector('#td-apimon-retry-max');
      const delayEl = modalLayerEl?.querySelector('#td-apimon-retry-delay');
      const minCharsEl = modalLayerEl?.querySelector('#td-apimon-retry-min-chars');
      const shortLbl = modalLayerEl?.querySelector("[data-role='apimon-retry-short-label']");
      if (maxEl) maxEl.value = String(maxRetries);
      if (delayEl) delayEl.value = String(baseDelaySec);
      if (minCharsEl) minCharsEl.value = String(minChars);
      if (shortLbl) shortLbl.textContent = `回复过短（< ${minChars} 字）`;
      notify('success', `已更新自动重试参数：最多 ${maxRetries} 次 / 基础间隔 ${baseDelaySec}s / 过短阈值 ${minChars} 字`);
      return true;
    }
    if (action === 'alert-sound-test') {
      const k = actionEl.getAttribute('data-kind') === 'error' ? 'error' : 'success';
      playAlertSound(k, { force: true }).then((ok) => {
        if (!ok) notify('warning', '播放未生效，请检查音量或浏览器静音设置');
      });
      return true;
    }
    if (action === 'alert-sound-upload') {
      const k = actionEl.getAttribute('data-kind') === 'error' ? 'error' : 'success';
      modalLayerEl?.querySelector(`#td-alert-file-${k}`)?.click();
      return true;
    }
    if (action === 'alert-sound-clear') {
      const k = actionEl.getAttribute('data-kind') === 'error' ? 'error' : 'success';
      const cap = k === 'error' ? 'Error' : 'Success';
      deleteCustomAlertAudio(k).then(() => {
        delete state.store.settings[`apiAlertSound${cap}Name`];
        delete state.store.settings[`apiAlertSound${cap}Size`];
        if (state.store.settings[`apiAlertSound${cap}`] === 'custom') {
          state.store.settings[`apiAlertSound${cap}`] = 'builtin';
        }
        saveStore(state.store);
        uiCtx.renderModal();
        notify('info', `已清除自定义${k === 'error' ? '失败' : '成功'}提示音，已切回内置提示音`);
      });
      return true;
    }
    if (action === 'toggle-system-notify') {
      const nextVal = !state.store.settings.enableSystemNotify;
      state.store.settings.enableSystemNotify = nextVal;
      saveStore(state.store);
      actionEl.classList.toggle('on', nextVal);
      const badge = modalLayerEl?.querySelector("[data-role='assist-media-badge']");
      if (badge) {
        const txt = formatAlertMediaBadge();
        badge.textContent = txt;
        badge.className = `td-mode-tag ${txt === '未开启' ? 'is-ignored' : 'ok'}`;
      }
      if (nextVal && getSystemNotifyEnvStatus().permission === 'default') {
        requestSystemNotifyPermission()
          .then((perm) => {
            uiCtx.renderModal();
            notify(perm === 'granted' ? 'success' : 'warning', perm === 'granted' ? '系统通知已开启并授权成功' : '未获得系统通知授权');
          })
          .catch((err) => notify('warning', err?.message || String(err)));
        return true;
      }
      notify('info', nextVal ? '已开启手机/系统级通知弹窗' : '已关闭手机/系统级通知弹窗');
      return true;
    }
    if (action === 'toggle-alert-media-flag') {
      const key = actionEl.getAttribute('data-key');
      if (['systemNotifyOnlyHidden', 'systemNotifyVibrate', 'apiAlertIncludeBgAi'].includes(key)) {
        state.store.settings[key] = !!actionEl.checked;
        saveStore(state.store);
      }
      return true;
    }
    if (action === 'req-system-notify-perm') {
      requestSystemNotifyPermission()
        .then((perm) => {
          uiCtx.renderModal();
          notify(perm === 'granted' ? 'success' : 'warning', perm === 'granted' ? '已成功获取通知权限！' : `通知权限状态：${perm}`);
        })
        .catch((err) => notify('warning', err?.message || String(err)));
      return true;
    }
    if (action === 'test-system-notify') {
      const env = getSystemNotifyEnvStatus();
      const send = () => sendSystemNotification({
        title: 'TavernDeck · 测试系统通知',
        body: '如果你在手机通知栏看到这条消息，说明后台提醒已可用！',
        tag: 'td-sys-test',
        vibrate: state.store.settings.systemNotifyVibrate !== false,
      }).then((ok) => notify(ok ? 'success' : 'warning', ok ? '已发送测试系统通知，请查看通知栏' : '系统通知发送失败，请检查系统/浏览器权限'));
      if (env.permission === 'default') {
        requestSystemNotifyPermission().then((p) => { uiCtx.renderModal(); if (p === 'granted') send(); else notify('warning', '未授予通知权限'); }).catch((err) => notify('warning', err?.message || String(err)));
      } else if (env.permission === 'granted') {
        send();
      } else {
        notify('warning', env.hint || '当前无法发送系统通知');
      }
      return true;
    }
    return false;
  },

  handleInput(e) {
    if (e?.target?.id === 'td-alert-vol-range') {
      const vol = Math.max(0, Math.min(100, Math.round(Number(e.target.value) || 0)));
      state.store.settings.apiAlertSoundVolume = vol;
      const lbl = uiCtx.getModalLayer()?.querySelector("[data-role='alert-vol-val']");
      if (lbl) lbl.textContent = `音量 ${vol}%`;
      return true;
    }
    return false;
  },

  handleChange(e) {
    const t = e?.target;
    if (!t) return false;
    if (t.id === 'td-alert-vol-range') {
      saveStore(state.store);
      return true;
    }
    if (t.id === 'td-alert-file-success' || t.id === 'td-alert-file-error') {
      const k = t.id.endsWith('error') ? 'error' : 'success';
      const cap = k === 'error' ? 'Error' : 'Success';
      const file = t.files?.[0];
      t.value = '';
      if (!file) return true;
      saveCustomAlertAudio(k, file)
        .then((meta) => {
          state.store.settings[`apiAlertSound${cap}Name`] = meta.name;
          state.store.settings[`apiAlertSound${cap}Size`] = meta.size;
          state.store.settings[`apiAlertSound${cap}`] = 'custom';
          saveStore(state.store);
          uiCtx.renderModal();
          notify('success', `已保存自定义${k === 'error' ? '失败' : '成功'}提示音：${meta.name}`);
        })
        .catch((err) => notify('error', err?.message || String(err)));
      return true;
    }
    const modeSel = t.closest?.("[data-action='alert-sound-mode']");
    if (modeSel) {
      const k = modeSel.getAttribute('data-kind') === 'error' ? 'error' : 'success';
      const cap = k === 'error' ? 'Error' : 'Success';
      state.store.settings[`apiAlertSound${cap}`] = ['off', 'builtin', 'custom'].includes(modeSel.value) ? modeSel.value : 'off';
      saveStore(state.store);
      const badge = uiCtx.getModalLayer()?.querySelector("[data-role='assist-media-badge']");
      if (badge) {
        const txt = formatAlertMediaBadge();
        badge.textContent = txt;
        badge.className = `td-mode-tag ${txt === '未开启' ? 'is-ignored' : 'ok'}`;
      }
      return true;
    }
    const el = t.closest?.("[data-action='change-toast-dedupe']");
    if (el) {
      const p = el.getAttribute('data-channel') === 'native' ? 'native' : 'td';
      const mode = normToastDedupeMode(el.value);
      state.store.settings[`${p}ToastDedupe`] = mode;
      saveStore(state.store);
      syncNotifyRuntimeConfig(state.store.settings);
      return true;
    }
    return false;
  },
};
