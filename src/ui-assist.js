import {
  escapeHtml, notify, syncNotifyRuntimeConfig, showToastElement, logWarn,
} from './utils.js';
import { state, saveStore } from './store.js';
import { syncNativePresetCollapse, syncNativeToastHook } from './native-ui.js';
import {
  ICONS, TOAST_THEME_OPTIONS, NATIVE_TOAST_THEME_OPTIONS, NATIVE_TOAST_POS_OPTIONS, uiCtx,
} from './ui-common.js';
import { CUSTOM_API_PREFIX, getCustomApiList } from './api-manager.js';
import {
  COMPANION_PERSONAS, getCompanionConfig, getActivePersonaPrompt, getProactiveAiTodayCount,
  initCompanion, destroyCompanion, triggerProactiveCompanionNow,
} from './ui-companion.js';
import { renderAssistTagRepairSectionHtml } from './ui-tag-repair.js';

let compModelSaveTimer = null;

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

async function toggleBrowserFullscreen() {
  const fsEl = getBrowserFullscreenEl();
  if (fsEl) {
    if (typeof document.exitFullscreen === 'function') await document.exitFullscreen();
    else if (typeof document.webkitExitFullscreen === 'function') await document.webkitExitFullscreen();
    else if (typeof document.msExitFullscreen === 'function') await document.msExitFullscreen();
    return false;
  }
  const el = document.documentElement;
  if (typeof el.requestFullscreen === 'function') await el.requestFullscreen();
  else if (typeof el.webkitRequestFullscreen === 'function') await el.webkitRequestFullscreen();
  else if (typeof el.msRequestFullscreen === 'function') await el.msRequestFullscreen();
  else throw new Error('当前浏览器不支持网页全屏 API（iOS Safari 可尝试“添加到主屏幕”使用）');
  return true;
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
    toastEl.textContent = s.tdSilentToast ? '静默' : tdToastThemeObj.name;
    toastEl.className = `td-mode-tag ${s.tdSilentToast ? 'single' : 'ok'}`;
  }
}

export const assistUiModule = {
  renderModal(m, modalLayerEl) {
    if (m.type !== 'assistCenter') return false;
    const prevScroll = modalLayerEl.querySelector('.td-modal-body')?.scrollTop || 0;
    const s = state.store.settings;
    const comp = getCompanionConfig();
    const curPersona = COMPANION_PERSONAS.find((p) => p.id === comp.personaId) || COMPANION_PERSONAS[0];

    const collapseNative = !!s.collapseNativePresetSettings;
    const renderNativeOnToggle = !!s.renderNativeOnToggle;
    const autoScrollBottom = !!s.autoScrollToBottomOnChatOpen;
    const autoScrollNewTop = !!s.autoScrollToNewMessageTop;
    const enableSelQuickBar = s.enableSelectionQuickBar !== false;
    const takeoverNativeToast = !!s.takeoverNativeToast;
    const nativeToastThemeObj = NATIVE_TOAST_THEME_OPTIONS.find((o) => o.id === (s.nativeToastTheme || 'glass')) || NATIVE_TOAST_THEME_OPTIONS[0];
    const nativeToastPosObj = NATIVE_TOAST_POS_OPTIONS.find((o) => o.id === (s.nativeToastPosition || 'top-right')) || NATIVE_TOAST_POS_OPTIONS[0];
    const tdToastThemeObj = TOAST_THEME_OPTIONS.find((o) => o.id === (s.tdToastTheme || 'panel')) || TOAST_THEME_OPTIONS[0];
    const tdSilentToast = !!s.tdSilentToast;
    const nativeCount = (collapseNative ? 1 : 0) + (renderNativeOnToggle ? 1 : 0) + (autoScrollBottom ? 1 : 0) + (autoScrollNewTop ? 1 : 0) + (enableSelQuickBar ? 1 : 0) + (takeoverNativeToast ? 1 : 0);
    const isBrowserFs = !!getBrowserFullscreenEl();

    const apiMonOn = s.enableApiMonitorBubble !== false;
    const apiMonRingOn = s.enableApiMonitorRing !== false;
    const apiMonSlow = Number(s.apiMonitorSlowSec) || 45;
    const apiMonStall = Number(s.apiMonitorStallSec) || 30;

    modalLayerEl.innerHTML = `
      <div class='td-modal td-modal-tall'>
        <div class='td-modal-head'>
          <div class='td-modal-title'>${ICONS.sparkles} 辅助中心</div>
          <div class='td-modal-head-actions'>
            <button type='button' class='td-icon-btn' data-action='close-modal'>${ICONS.close}</button>
          </div>
        </div>
        <div class='td-modal-body' style='overflow-anchor:none;'>
          <details class='td-storage-card td-storage-module' ${m.secCompanionOpen ? 'open' : ''}>
            <summary class='td-storage-card-head td-storage-module-head' data-action='assist-toggle-sec' data-sec='secCompanionOpen'>
              <span class='td-storage-module-title'>陪伴助手</span>
              <span class='td-mode-tag ${comp.enabled ? 'ok' : 'is-ignored'}' data-role='assist-comp-badge'>${comp.enabled ? `${comp.mode === 'ai' ? 'AI' : '本地'} · ${escapeHtml(comp.nickname)}` : '已关闭'}</span>
            </summary>
            <div class='td-storage-module-body'>
              <div class='td-dual-btn-row'>
                <button type='button' class='td-btn sm primary' data-action='comp-open-chat'>${ICONS.messageSquare} 和 ${escapeHtml(comp.nickname)} 聊天</button>
                <button type='button' class='td-btn sm' data-action='comp-open-memory'>${ICONS.database} 记忆管理</button>
              </div>
              <div class='td-setting-row'>
                <div>
                  <div class='td-setting-title'>启用陪伴助手</div>
                  <div class='td-setting-desc'>长按悬浮球可快速唤起问候或对话（API 报错气泡优先，互不遮挡）</div>
                </div>
                <button type='button' class='td-switch ${comp.enabled ? 'on' : ''}' data-action='assist-comp-toggle'></button>
              </div>
              <div class='td-setting-row'>
                <div style='flex:1;min-width:0;'>
                  <div class='td-setting-title'>运行模式</div>
                  <div class='td-setting-desc'>本地模式零消耗；AI 模式支持自由对话、持久压缩记忆与插件联动</div>
                </div>
                <div class='td-pv-seg'>
                  <button type='button' class='td-pv-seg-btn ${comp.mode === 'local' ? 'active' : ''}' data-action='assist-comp-mode' data-mode='local'>本地</button>
                  <button type='button' class='td-pv-seg-btn ${comp.mode === 'ai' ? 'active' : ''}' data-action='assist-comp-mode' data-mode='ai'>AI 驱动</button>
                </div>
              </div>
              <div class='td-form-grid'>
                <div class='td-field'>
                  <label class='td-label'>助手昵称</label>
                  <input class='td-input' id='td-assist-comp-nick' type='text' value='${escapeHtml(comp.nickname)}' style='height:34px;font-size:13px;' />
                </div>
                <div class='td-field'>
                  <label class='td-label'>内置人格</label>
                  <select class='td-select' id='td-assist-comp-persona' style='height:34px;font-size:13px;'>
                    ${COMPANION_PERSONAS.map((p) => `<option value='${escapeHtml(p.id)}' ${p.id === comp.personaId ? 'selected' : ''}>${escapeHtml(p.name)}（${escapeHtml(p.desc)}）</option>`).join('')}
                  </select>
                </div>
              </div>
              <div class='td-field'>
                <div class='td-ai-sec-row'>
                  <label class='td-label' style='margin:0;'>${curPersona.id === 'custom' ? '自定义人格设定（AI 模式生效）' : `${escapeHtml(curPersona.name)} · 人格提示词（可自定义）`}</label>
                  ${curPersona.id !== 'custom' && comp.personaOverrides?.[curPersona.id]
                    ? `<button type='button' class='td-chip sm' data-action='assist-comp-reset-persona'>恢复默认</button>`
                    : ''}
                </div>
                <textarea class='td-textarea td-scroll' id='td-assist-comp-persona-prompt' style='min-height:76px;height:88px;font-family:inherit;font-size:12.5px;' placeholder='描述TA的性格、说话方式、对你的称呼...'>${escapeHtml(curPersona.id === 'custom' ? comp.customPersona : getActivePersonaPrompt(comp))}</textarea>
              </div>
              <div class='td-dual-btn-row'>
                <button type='button' class='td-btn sm' data-action='comp-open-lines'>自定义本地台词 (${comp.customLines.length})</button>
                <button type='button' class='td-btn sm primary' data-action='assist-comp-save'>${ICONS.save} 保存助手设定</button>
              </div>
              <div class='td-setting-row'>
                <div>
                  <div class='td-setting-title'>时段问候与久玩提醒</div>
                  <div class='td-setting-desc'>打开时轻声问候，连续活跃 ${comp.careLongPlayMin} 分钟提醒休息</div>
                </div>
                <div style='display:flex;gap:8px;align-items:center;'>
                  <button type='button' class='td-switch ${comp.greetOnOpen ? 'on' : ''}' data-action='assist-comp-flag' data-key='greetOnOpen' title='时段问候'></button>
                  <button type='button' class='td-switch ${comp.careLongPlay ? 'on' : ''}' data-action='assist-comp-flag' data-key='careLongPlay' title='久玩提醒'></button>
                </div>
              </div>
              <div class='td-setting-row'>
                <div>
                  <div class='td-setting-title'>主动互动（主动搭话）</div>
                  <div class='td-setting-desc'>开启后会在安静时按频率主动探头搭话（AI 模式将结合记忆生成）</div>
                </div>
                <button type='button' class='td-switch ${comp.proactive ? 'on' : ''}' data-action='assist-comp-flag' data-key='proactive'></button>
              </div>
              <div class='td-size-box' data-role='assist-comp-proactive-box' style='display:${comp.proactive ? 'flex' : 'none'};'>
                <div class='td-size-box-head'>
                  <span class='td-setting-title'>主动意愿（随机节律 · 深夜自动放缓）</span>
                  <button type='button' class='td-chip sm' data-action='assist-comp-test-proactive'>试一句</button>
                </div>
                <div class='td-pv-seg' style='width:100%;display:grid;grid-template-columns:1fr 1fr 1fr;'>
                  <button type='button' class='td-pv-seg-btn ${comp.proactiveLevel === 'soft' ? 'active' : ''}' data-action='assist-comp-proactive-level' data-level='soft'>轻柔</button>
                  <button type='button' class='td-pv-seg-btn ${(comp.proactiveLevel || 'normal') === 'normal' ? 'active' : ''}' data-action='assist-comp-proactive-level' data-level='normal'>适中</button>
                  <button type='button' class='td-pv-seg-btn ${comp.proactiveLevel === 'lively' ? 'active' : ''}' data-action='assist-comp-proactive-level' data-level='lively'>活跃</button>
                </div>
                <div class='td-setting-row' style='padding:6px 8px;'>
                  <div>
                    <div class='td-setting-title' style='font-size:12px;'>允许主动搭话调用 AI（双闸门）</div>
                    <div class='td-setting-desc'>默认关闭仅走本地台词；今日主动 AI：${getProactiveAiTodayCount()}${comp.proactiveAiDailyLimit > 0 ? ` / ${comp.proactiveAiDailyLimit}` : ''} 次</div>
                  </div>
                  <button type='button' class='td-switch sm ${comp.proactiveAllowAi ? 'on' : ''}' data-action='assist-comp-flag' data-key='proactiveAllowAi'></button>
                </div>
                ${comp.proactiveAllowAi ? `
                  <div class='td-size-inputs'>
                    <div class='td-size-input-col'>
                      <span class='td-label' style='font-size:11px;'>每日主动 AI 上限 (0不限)</span>
                      <input class='td-input' id='td-assist-comp-proactive-limit' type='number' min='0' max='50' value='${comp.proactiveAiDailyLimit}' style='height:32px;font-size:12.5px;' />
                    </div>
                    <button type='button' class='td-btn sm primary' data-action='assist-comp-save' style='height:32px;align-self:flex-end;'>保存</button>
                  </div>` : ''}
              </div>
              <div class='td-form-grid'>
                <div class='td-field'>
                  <label class='td-label'>独立轻量 API（可选）</label>
                  <select class='td-select' id='td-assist-comp-api-target' style='height:34px;font-size:12.5px;'>
                    <option value='' ${!comp.apiTarget ? 'selected' : ''}>跟随 AI 编辑配置</option>
                    <option value='host' ${comp.apiTarget === 'host' ? 'selected' : ''}>跟随酒馆当前连接</option>
                    ${getCustomApiList().map((api) => {
                      const val = `${CUSTOM_API_PREFIX}${api.id}`;
                      return `<option value='${escapeHtml(val)}' ${comp.apiTarget === val ? 'selected' : ''}>${escapeHtml(api.name)}</option>`;
                    }).join('')}
                  </select>
                </div>
                <div class='td-field'>
                  <label class='td-label'>轻量模型覆写（可选）</label>
                  <input class='td-input' id='td-assist-comp-model' type='text' placeholder='留空使用默认模型' value='${escapeHtml(comp.model || '')}' style='height:34px;font-size:12.5px;' />
                </div>
              </div>
              <div class='td-setting-row'>
                <div>
                  <div class='td-setting-title'>免打扰时段</div>
                  <div class='td-setting-desc'>时段内不自动问候、提醒或主动搭话（不影响长按互动与 API 报错气泡）</div>
                </div>
                <button type='button' class='td-switch ${comp.dndEnabled ? 'on' : ''}' data-action='assist-comp-flag' data-key='dndEnabled'></button>
              </div>
              <div class='td-size-box' data-role='assist-comp-dnd-box' style='display:${comp.dndEnabled ? 'flex' : 'none'};'>
                <div class='td-size-inputs'>
                  <div class='td-size-input-col'>
                    <span class='td-label'>开始 (0~23点)</span>
                    <input class='td-input' id='td-assist-comp-dnd-start' type='number' min='0' max='23' value='${comp.dndStartHour}' style='height:34px;' />
                  </div>
                  <div class='td-size-input-col'>
                    <span class='td-label'>结束 (0~23点)</span>
                    <input class='td-input' id='td-assist-comp-dnd-end' type='number' min='0' max='23' value='${comp.dndEndHour}' style='height:34px;' />
                  </div>
                  <button type='button' class='td-btn sm primary' data-action='assist-comp-apply-dnd' style='height:34px;align-self:flex-end;'>应用</button>
                </div>
              </div>
            </div>
          </details>

          <details class='td-storage-card td-storage-module' ${m.secNativeOpen ? 'open' : ''}>
            <summary class='td-storage-card-head td-storage-module-head' data-action='assist-toggle-sec' data-sec='secNativeOpen'>
              <span class='td-storage-module-title'>酒馆原生界面辅助</span>
              <span class='td-src-badge' data-role='assist-native-badge'>已开 ${nativeCount}/6</span>
            </summary>
            <div class='td-storage-module-body'>
              <div class='td-setting-row'>
                <div>
                  <div class='td-setting-title'>浏览器网页全屏</div>
                  <div class='td-setting-desc'>隐藏浏览器地址栏与标签页（部分移动端浏览器可能不支持）</div>
                </div>
                <button type='button' class='td-btn sm ${isBrowserFs ? 'primary' : ''}' data-action='toggle-browser-fullscreen' data-role='browser-fs-btn'>${isBrowserFs ? `${ICONS.minimize} 退出全屏` : `${ICONS.maximize} 进入全屏`}</button>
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
            </div>
          </details>

          <details class='td-storage-card td-storage-module' ${m.secToastOpen ? 'open' : ''}>
            <summary class='td-storage-card-head td-storage-module-head' data-action='assist-toggle-sec' data-sec='secToastOpen'>
              <span class='td-storage-module-title'>插件通知优化（徽标：TD）</span>
              <span class='td-mode-tag ${tdSilentToast ? 'single' : 'ok'}' data-role='assist-toast-badge'>${tdSilentToast ? '静默' : escapeHtml(tdToastThemeObj.name)}</span>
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
            </div>
          </details>

          <details class='td-storage-card td-storage-module' ${m.secApiMonOpen ? 'open' : ''}>
            <summary class='td-storage-card-head td-storage-module-head' data-action='assist-toggle-sec' data-sec='secApiMonOpen'>
              <span class='td-storage-module-title'>API 监控与悬浮球气泡</span>
              <span class='td-mode-tag ${apiMonOn ? 'ok' : 'is-ignored'}' data-role='settings-apimon-badge'>${apiMonOn ? `${apiMonSlow}s / ${apiMonStall}s` : '已关闭'}</span>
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
              </div>
            </div>
          </details>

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
      const detailsEl = actionEl.closest('details');
      if (sec) {
        if (detailsEl) {
          e.preventDefault();
          const nextOpen = !detailsEl.open;
          detailsEl.open = nextOpen;
          state.modal[sec] = nextOpen;
          const bodyEl = modalLayerEl?.querySelector('.td-modal-body');
          if (bodyEl) {
            bodyEl.style.overflowY = 'hidden';
            void bodyEl.offsetHeight;
            bodyEl.style.overflowY = '';
            const maxScroll = Math.max(0, bodyEl.scrollHeight - bodyEl.clientHeight);
            if (bodyEl.scrollTop > maxScroll) bodyEl.scrollTop = maxScroll;
          }
          requestAnimationFrame(() => uiCtx.syncOverlayBounds());
        } else {
          state.modal[sec] = !state.modal[sec];
        }
      }
      return true;
    }
    if (action === 'assist-comp-toggle') {
      const cfg = getCompanionConfig();
      const next = !cfg.enabled;
      state.store.settings.companionConfig = Object.assign({}, cfg, { enabled: next });
      saveStore(state.store);
      if (next) initCompanion();
      else destroyCompanion();
      uiCtx.renderModal();
      return true;
    }
    if (action === 'assist-comp-mode') {
      const mode = actionEl.getAttribute('data-mode') === 'ai' ? 'ai' : 'local';
      const cfg = getCompanionConfig();
      state.store.settings.companionConfig = Object.assign({}, cfg, { mode });
      saveStore(state.store);
      uiCtx.renderModal();
      notify('success', mode === 'ai' ? '已切换为 AI 驱动陪伴模式' : '已切换为纯本地陪伴模式');
      return true;
    }
    if (action === 'assist-comp-flag') {
      const key = actionEl.getAttribute('data-key');
      if (key === 'greetOnOpen' || key === 'careLongPlay' || key === 'proactive' || key === 'dndEnabled' || key === 'proactiveAllowAi') {
        const cfg = getCompanionConfig();
        const nextVal = !cfg[key];
        state.store.settings.companionConfig = Object.assign({}, cfg, { [key]: nextVal });
        saveStore(state.store);
        actionEl.classList.toggle('on', nextVal);
        if (key === 'proactive') {
          const box = modalLayerEl?.querySelector("[data-role='assist-comp-proactive-box']");
          if (box) box.style.display = nextVal ? 'flex' : 'none';
          notify('info', nextVal ? '已开启自然主动搭话' : '已关闭主动搭话');
        }
        if (key === 'proactiveAllowAi') {
          uiCtx.renderModal();
          notify('info', nextVal ? '已允许主动搭话调用 AI（受每日上限保护）' : '已切换为主动搭话仅走本地台词');
        }
        if (key === 'dndEnabled') {
          const box = modalLayerEl?.querySelector("[data-role='assist-comp-dnd-box']");
          if (box) box.style.display = nextVal ? 'flex' : 'none';
          notify('info', nextVal ? `已开启免打扰（${cfg.dndStartHour}:00 ~ ${cfg.dndEndHour}:00）` : '已关闭免打扰时段');
        }
        initCompanion();
      }
      return true;
    }
    if (action === 'assist-comp-apply-dnd') {
      const sRaw = Math.max(0, Math.min(23, Math.floor(Number(modalLayerEl?.querySelector('#td-assist-comp-dnd-start')?.value) || 0)));
      const eRaw = Math.max(0, Math.min(23, Math.floor(Number(modalLayerEl?.querySelector('#td-assist-comp-dnd-end')?.value) || 0)));
      const cfg = getCompanionConfig();
      state.store.settings.companionConfig = Object.assign({}, cfg, { dndStartHour: sRaw, dndEndHour: eRaw });
      saveStore(state.store);
      notify('success', `已更新免打扰时段：${sRaw}:00 ~ ${eRaw}:00`);
      return true;
    }
    if (action === 'assist-comp-proactive-level') {
      const rawLevel = actionEl.getAttribute('data-level');
      const level = ['soft', 'normal', 'lively'].includes(rawLevel) ? rawLevel : 'normal';
      const cfg = getCompanionConfig();
      state.store.settings.companionConfig = Object.assign({}, cfg, { proactiveLevel: level });
      saveStore(state.store);
      initCompanion();
      uiCtx.renderModal();
      return true;
    }
    if (action === 'assist-comp-test-proactive') {
      triggerProactiveCompanionNow();
      return true;
    }
    if (action === 'assist-comp-reset-persona') {
      const cfg = getCompanionConfig();
      if (cfg.personaId === 'custom') return true;
      const nextOverrides = Object.assign({}, cfg.personaOverrides || {});
      delete nextOverrides[cfg.personaId];
      state.store.settings.companionConfig = Object.assign({}, cfg, { personaOverrides: nextOverrides });
      saveStore(state.store);
      uiCtx.renderModal();
      notify('info', '已恢复该内置人格的默认设定');
      return true;
    }
    if (action === 'assist-comp-save') {
      const cfg = getCompanionConfig();
      const nick = (modalLayerEl?.querySelector('#td-assist-comp-nick')?.value || '').trim() || '小酒';
      const personaId = modalLayerEl?.querySelector('#td-assist-comp-persona')?.value || cfg.personaId;
      const promptEl = modalLayerEl?.querySelector('#td-assist-comp-persona-prompt');
      const promptVal = promptEl ? promptEl.value.trim() : '';
      const apiTarget = modalLayerEl?.querySelector('#td-assist-comp-api-target')?.value ?? cfg.apiTarget;
      const model = (modalLayerEl?.querySelector('#td-assist-comp-model')?.value ?? cfg.model).trim();
      const limitEl = modalLayerEl?.querySelector('#td-assist-comp-proactive-limit');
      const proactiveAiDailyLimit = limitEl ? Math.max(0, Math.min(50, Math.floor(Number(limitEl.value) || 0))) : cfg.proactiveAiDailyLimit;
      let customPersona = cfg.customPersona;
      const personaOverrides = Object.assign({}, cfg.personaOverrides || {});
      if (personaId === 'custom') {
        customPersona = promptVal;
      } else {
        const defPrompt = (COMPANION_PERSONAS.find((p) => p.id === personaId)?.prompt || '').trim();
        if (!promptVal || promptVal === defPrompt) delete personaOverrides[personaId];
        else personaOverrides[personaId] = promptVal;
      }
      state.store.settings.companionConfig = Object.assign({}, cfg, {
        nickname: nick, personaId, customPersona, personaOverrides,
        apiTarget, model, proactiveAiDailyLimit,
      });
      saveStore(state.store);
      uiCtx.renderModal();
      notify('success', `已保存「${nick}」的陪伴设定`);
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
    if (action === 'preview-td-toast') {
      notify('success', '这是一条 TavernDeck 插件通知预览', { forceShow: true });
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
      if (themeRow) themeRow.style.display = nextVal ? 'flex' : 'none';
      if (posRow) posRow.style.display = nextVal ? 'flex' : 'none';
      if (nextVal) {
        const t = (typeof toastr !== 'undefined' ? toastr : null) || window.toastr;
        if (t && typeof t.info === 'function') t.info('酒馆原生通知已由 TavernDeck 接管美化', 'SillyTavern');
        else showToastElement({ channel: 'native', kind: 'info', title: 'SillyTavern', message: '酒馆原生通知已由 TavernDeck 接管美化', sourceBadge: 'ST' });
      } else {
        notify('info', '已恢复酒馆原生通知样式');
      }
      return true;
    }
    if (action === 'preview-native-toast') {
      const t = (typeof toastr !== 'undefined' ? toastr : null) || window.toastr;
      if (t && typeof t.info === 'function' && state.store.settings.takeoverNativeToast) {
        t.info('这是一条模拟的酒馆原生 UI 通知预览', 'SillyTavern');
      } else {
        showToastElement({ channel: 'native', kind: 'info', title: 'SillyTavern', message: '这是一条模拟的酒馆原生 UI 通知预览', sourceBadge: 'ST' });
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
      const badge = modalLayerEl?.querySelector("[data-role='settings-apimon-badge']");
      if (badge) {
        badge.textContent = nextVal ? `${Number(state.store.settings.apiMonitorSlowSec) || 45}s / ${Number(state.store.settings.apiMonitorStallSec) || 30}s` : '已关闭';
        badge.className = `td-mode-tag ${nextVal ? 'ok' : 'is-ignored'}`;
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
      const badge = modalLayerEl?.querySelector("[data-role='settings-apimon-badge']");
      if (badge && state.store.settings.enableApiMonitorBubble !== false) {
        badge.textContent = `${slowSec}s / ${stallSec}s`;
      }
      notify('success', `已更新预警阈值：首响 ${slowSec}s / 停滞 ${stallSec}s`);
      return true;
    }
    if (action === 'test-api-monitor-bubble') {
      const kind = actionEl.getAttribute('data-kind') === 'warn' ? 'warn' : 'error';
      uiCtx.triggerTestApiBubble?.(kind);
      return true;
    }
    return false;
  },

  handleInput(e) {
    const target = e.target;
    if (!target || state.modal?.type !== 'assistCenter') return false;
    if (target.id === 'td-assist-comp-model') {
      const nextModel = String(target.value || '').trim();
      if (compModelSaveTimer) clearTimeout(compModelSaveTimer);
      compModelSaveTimer = setTimeout(() => {
        compModelSaveTimer = null;
        const cfg = getCompanionConfig();
        if (cfg.model !== nextModel) {
          state.store.settings.companionConfig = Object.assign({}, cfg, { model: nextModel });
          saveStore(state.store);
        }
      }, 300);
      return true;
    }
    return false;
  },

  handleChange(e) {
    const target = e.target;
    if (!target || state.modal?.type !== 'assistCenter') return false;
    if (target.id === 'td-assist-comp-persona') {
      const cfg = getCompanionConfig();
      state.store.settings.companionConfig = Object.assign({}, cfg, { personaId: target.value });
      saveStore(state.store);
      uiCtx.renderModal();
      return true;
    }
    if (target.id === 'td-assist-comp-api-target') {
      const cfg = getCompanionConfig();
      const apiTarget = String(target.value || '').trim();
      state.store.settings.companionConfig = Object.assign({}, cfg, { apiTarget });
      saveStore(state.store);
      return true;
    }
    if (target.id === 'td-assist-comp-model') {
      if (compModelSaveTimer) {
        clearTimeout(compModelSaveTimer);
        compModelSaveTimer = null;
      }
      const cfg = getCompanionConfig();
      const nextModel = String(target.value || '').trim();
      if (cfg.model !== nextModel) {
        state.store.settings.companionConfig = Object.assign({}, cfg, { model: nextModel });
        saveStore(state.store);
      }
      return true;
    }
    return false;
  },
};
