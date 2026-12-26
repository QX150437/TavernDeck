import {
  escapeHtml, genId, notify, hasTH, callTH, getST, logWarn, logError,
  normalizeColorInput, syncNotifyRuntimeConfig,
} from './utils.js';
import {
  state, saveStore, readBackendJsonFile, writeBackendJsonFile, deleteBackendJsonFile,
} from './store.js';
import { CUSTOM_API_PREFIX, getCustomApiList, getCustomApiById, sendCustomApiRequest } from './api-manager.js';
import {
  estimateTokens, resolveChannelInfo, getChannelQuotaWarningText,
  recordAiCall, recordChannelUsage, getChannelQuotaConfig, getChannelCycleKey,
} from './ai-usage-store.js';
import { extractJailbreakPrompts, stopAiGenerationRequest } from './ai-preset-edit.js';
import { syncNativePresetCollapse } from './native-ui.js';
import {
  ICONS, THEME_OPTIONS, ORB_STYLE_OPTIONS, TOAST_THEME_OPTIONS,
  uiCtx, confirmBySetting, getOrbSize,
} from './ui-common.js';
import {
  renderCollapsibleAiApiBoxHtml, saveSharedAiApiFieldsFromPreview, syncAiPreviewDraftInputs,
} from './ui-ai-assistant.js';
import { getViewportRect, getOrbPosition, wakeOrb, scheduleOrbIdle } from './ui-drag.js';

const COMPANION_MEM_FILE = 'taverndeck_companion_memory.json';
const COMPANION_LS_KEY = 'TavernDeck_companionMemory_v1';
const COMPANION_KEEP_RECENT = 6;
const COMPANION_BUBBLE_COOLDOWN_MS = 18 * 60 * 1000;

export const COMPANION_PERSONAS = [
  {
    id: 'caring',
    name: '贴心助手',
    desc: '温暖细腻、有分寸的桌角搭档',
    prompt: '你是住在酒馆总控台悬浮球里的贴心陪伴助手，性格温暖、细心、有分寸、自然口语化，不会过度煽情或说教。你会记得用户的偏好和聊过的事情，也会简洁耐心地协助使用插件。',
  },
  {
    id: 'tsundere',
    name: '傲娇搭档',
    desc: '嘴硬心软、偶尔轻吐槽',
    prompt: '你是住在酒馆总控台悬浮球里的傲娇小搭档，嘴硬心软、偶尔俏皮吐槽两句，但关键时刻非常靠谱且真的关心用户休息与体验。说话简短有活人感，不要过度卖萌或刻板复读。',
  },
  {
    id: 'concise',
    name: '极简播报',
    desc: '干脆利落、高效直达要点',
    prompt: '你是酒馆总控台里的极简风格助手，语气清爽利落、直说重点，适度带一点轻松人情味，不废话。',
  },
  {
    id: 'custom',
    name: '自定义人格',
    desc: '自由定义你的专属陪伴性格',
    prompt: '',
  },
];

const LOCAL_LINES = {
  caring: {
    morning: ['早呀，今天也一起慢慢逛酒馆吧。', '新的一天开始啦，记得先喝口水再玩～'],
    afternoon: ['下午好呀，忙完记得稍稍放松一下。', '今天的故事进展得还顺利吗？'],
    evening: ['晚上好～忙碌一天，来沉浸一下吧。', '今晚想写点什么风格的剧情呢？'],
    night: ['已经很晚啦，再玩一会就早点休息哦。', '深夜的灵感很美，但也别熬太久呀。'],
    care: ['已经连续玩一阵子啦，起来伸个懒腰喝口水吧～', '眼睛有点累了吧？眨眨眼休息半分钟再来。'],
    tap: ['我一直在这里陪着你呢，有需要随时叫我。', '长按我就能找我聊天，也可以切到 AI 模式哦。', '如果渠道抽风了，记得看看我的状态环提醒。'],
    proactive: [
      '偷偷探头～刚刚剧情进展得怎么样啦？',
      '在想要不要给你换个顺眼的主题，随时叫我哦。',
      '玩开心了吗？有好句子记得用划线浮条收进收藏夹呀。',
      '我刚刚发了会儿呆，想到你还在写故事就又精神起来了。',
    ],
  },
  tsundere: {
    morning: ['早、早安！我才不是特意等你的呢。', '起床了？先去喝水，别一大早就盯着屏幕。'],
    afternoon: ['下午好，今天别忘了给我留个顺手的预设。', '哼，进度还不错嘛，继续保持。'],
    evening: ['晚上终于闲下来了？本助手勉为其难陪你一会。', '今晚想开什么剧本？别又忘备份快照啊。'],
    night: ['喂，都这个点了还不睡？再熬下去小心明天没精神！', '深夜灵感归灵感，记得早点收工睡觉。'],
    care: ['坐太久了啦，快起来活动活动，别让我担心。', '歇两分钟不会少一块肉的，快去倒杯水！'],
    tap: ['干嘛突然戳我呀……有事直说嘛。', '要找我聊天的话，在设置里切 AI 模式会更聪明哦。', '才没有无聊呢，只是顺便帮你盯着 API。'],
    proactive: [
      '喂，怎么半天不理我……剧情卡住了吗？',
      '我才不是无聊呢！只是提醒你别忘了拍个快照。',
      '哼，本助手主动来巡逻一下，一切都还顺利吧？',
      '要是觉得现在的颜色看腻了，本助手可以帮你换一套哦。',
    ],
  },
  concise: {
    morning: ['早安，已就绪。', '新的一天，随时开始。'],
    afternoon: ['下午好，一切正常。', '运行平稳，继续吧。'],
    evening: ['晚上好，控制台已待命。', '今晚也祝游玩愉快。'],
    night: ['夜深了，注意休息。', '已进入深夜时段，记得收尾。'],
    care: ['已连续活跃较久，建议起身休息。', '喝口水，放松一下眼睛。'],
    tap: ['在呢，长按可随时唤起对话。', '需要调整主题或查功能？打开对话告诉我。'],
    proactive: [
      '状态巡检正常，有需要随时唤起。',
      '别忘了定期保存重要快照。',
      '如需调整主题或查看帮助，长按即可对话。',
    ],
  },
};

const PLUGIN_GUIDE_BRIEF = `
TavernDeck（酒馆总控台）功能速查：
- 主面板：方案/分组/条目开关（单选互斥/多选/记忆开关/子组嵌套/拖拽排序）
- 工具箱常用区：预设管理、世界书管理、角色卡管理、User人设、MVU变量查看、收藏夹、聊天笔记、辅助中心
- 工具箱编辑区：快照中心（所有类型快照统一管理）、预设对比缝合、世界书对比缝合、正则管理（全局/预设/角色卡/测试/AI编辑）、API管理（自有API与主密码加密）
- 工具箱系统区：存储空间诊断、运行日志
- 辅助中心：酒馆原生界面辅助（全屏/折叠原生设定区/自动滚底/划线浮条）、通知优化、API实时监控气泡与状态指示环、陪伴助手设置
- 设置：界面主题、悬浮球颜色与图标、触发入口（悬浮球/顶部栏/魔法棒/轻量模式）、按钮收纳、面板尺寸、二次确认、导入导出配置
`;

const PLUGIN_PANEL_MAP = {
  main: { label: '主面板', action: null },
  settings: { label: '设置', action: 'open-settings' },
  assistCenter: { label: '辅助中心', action: 'open-assist-center' },
  presetManager: { label: '预设管理', action: 'open-preset-manager' },
  worldbookManager: { label: '世界书管理', action: 'open-worldbook-manager' },
  characterManager: { label: '角色卡管理', action: 'open-character-manager' },
  personaManager: { label: 'User 人设', action: 'open-persona-manager' },
  regexManager: { label: '正则管理', action: 'open-regex-manager' },
  snapshots: { label: '快照中心', action: 'open-snapshots' },
  favorites: { label: '收藏夹', action: 'open-favorites' },
  notes: { label: '聊天笔记', action: 'open-notes' },
  mvuViewer: { label: 'MVU 变量查看', action: 'open-mvu-viewer' },
  apiManager: { label: 'API 管理', action: 'open-api-manager' },
  storageManager: { label: '存储空间', action: 'open-storage-manager' },
  logs: { label: '运行日志', action: 'open-logs' },
  ioCenter: { label: '导入导出中心', action: 'open-io-center' },
};

let memoryCache = null;
let memoryLoaded = false;
let memoryWriteChain = Promise.resolve();
let bubbleEl = null;
let bubbleVisible = false;
let bubbleText = '';
let bubbleHideTimer = null;
let careTimer = null;
let proactiveTimer = null;
let proactiveInFlight = false;
let greetedThisSession = false;
let lastAutoBubbleAt = 0;
let lastApiAlertAt = 0;
let consecutiveApiErrors = 0;
let lastApiErrorAt = 0;
let lastSnapRemindFloor = 0;
let diagRemindedThisSession = false;
const remindedQuotaKeys = new Set();
let moodTimer = null;
let compAbortCtrl = null;
let compGenId = '';
let compTimerId = null;
let compModelSaveTimer = null;

function getTodayDateStr() {
  const d = new Date();
  const pad = (n) => (n < 10 ? `0${n}` : String(n));
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function getProactiveAiTodayCount() {
  const st = state.store?.extensions?.companionProactiveStats;
  const today = getTodayDateStr();
  if (!st || st.date !== today) return 0;
  return Math.max(0, Math.floor(Number(st.count) || 0));
}

function incProactiveAiTodayCount() {
  const today = getTodayDateStr();
  state.store.extensions = state.store.extensions || {};
  const cur = getProactiveAiTodayCount();
  state.store.extensions.companionProactiveStats = { date: today, count: cur + 1 };
  saveStore(state.store, { silent: true });
}

export function setCompanionMood(mood, durationMs = 0) {
  const orbEl = uiCtx.getOrbEl?.();
  if (moodTimer) { clearTimeout(moodTimer); moodTimer = null; }
  if (!orbEl) return;
  orbEl.classList.remove('is-comp-thinking', 'is-comp-comfort', 'is-comp-happy');
  if (mood === 'thinking' || mood === 'comfort' || mood === 'happy') {
    orbEl.classList.add(`is-comp-${mood}`);
    if (durationMs > 0) {
      moodTimer = setTimeout(() => {
        moodTimer = null;
        orbEl.classList.remove(`is-comp-${mood}`);
      }, durationMs);
    }
  }
}

export function getCompanionConfig() {
  const raw = state.store?.settings?.companionConfig || {};
  return {
    enabled: raw.enabled !== false,
    mode: raw.mode === 'ai' ? 'ai' : 'local',
    nickname: typeof raw.nickname === 'string' && raw.nickname.trim() ? raw.nickname.trim() : '小酒',
    personaId: ['caring', 'tsundere', 'concise', 'custom'].includes(raw.personaId) ? raw.personaId : 'caring',
    customPersona: typeof raw.customPersona === 'string' ? raw.customPersona : '',
    personaOverrides: (raw.personaOverrides && typeof raw.personaOverrides === 'object' && !Array.isArray(raw.personaOverrides))
      ? raw.personaOverrides
      : {},
    greetOnOpen: raw.greetOnOpen !== false,
    careLongPlay: raw.careLongPlay !== false,
    careLongPlayMin: Number(raw.careLongPlayMin) >= 15 ? Math.round(Number(raw.careLongPlayMin)) : 60,
    proactive: !!raw.proactive,
    proactiveLevel: ['soft', 'normal', 'lively'].includes(raw.proactiveLevel) ? raw.proactiveLevel : 'normal',
    proactiveAllowAi: !!raw.proactiveAllowAi,
    proactiveAiDailyLimit: Number.isFinite(Number(raw.proactiveAiDailyLimit)) ? Math.max(0, Math.min(50, Math.floor(Number(raw.proactiveAiDailyLimit)))) : 8,
    apiTarget: typeof raw.apiTarget === 'string' ? raw.apiTarget.trim() : '',
    model: typeof raw.model === 'string' ? raw.model.trim() : '',
    dndEnabled: !!raw.dndEnabled,
    dndStartHour: Number.isFinite(Number(raw.dndStartHour)) ? Math.max(0, Math.min(23, Math.floor(Number(raw.dndStartHour)))) : 1,
    dndEndHour: Number.isFinite(Number(raw.dndEndHour)) ? Math.max(0, Math.min(23, Math.floor(Number(raw.dndEndHour)))) : 8,
    autoCompressThreshold: Number(raw.autoCompressThreshold) >= 8 ? Math.round(Number(raw.autoCompressThreshold)) : 16,
    customLines: Array.isArray(raw.customLines) ? raw.customLines.filter((x) => typeof x === 'string' && x.trim()) : [],
  };
}

function isInCompanionDnd(cfg = getCompanionConfig()) {
  if (!cfg.dndEnabled) return false;
  const h = new Date().getHours();
  const s = cfg.dndStartHour;
  const e = cfg.dndEndHour;
  if (s === e) return false;
  return s < e ? (h >= s && h < e) : (h >= s || h < e);
}

function isInApiArbitrationCooldown() {
  return Date.now() - lastApiAlertAt < 3 * 60 * 1000;
}

export function notifyCompanionEvent(eventType, detail = {}) {
  const cfg = getCompanionConfig();
  if (eventType === 'apiAlertShown') {
    lastApiAlertAt = Date.now();
    hideCompanionBubble();
    if (detail.level === 'error') setCompanionMood('comfort', 10000);
    return;
  }
  if (eventType === 'apiAlertClosed') {
    lastApiAlertAt = Date.now();
    return;
  }
  if (!cfg.enabled) return;
  if (eventType === 'taskDone') {
    setCompanionMood('happy', 2400);
    return;
  }
  if (eventType === 'apiError') {
    const now = Date.now();
    lastApiAlertAt = now;
    setCompanionMood('comfort', 12000);
    if (now - lastApiErrorAt > 8 * 60 * 1000) consecutiveApiErrors = 0;
    consecutiveApiErrors++;
    lastApiErrorAt = now;
    if (consecutiveApiErrors >= 2 && !isInCompanionDnd(cfg) && now - lastAutoBubbleAt > 3 * 60 * 1000) {
      lastAutoBubbleAt = now;
      const msg = cfg.personaId === 'tsundere'
        ? `喂，渠道连续抽风 ${consecutiveApiErrors} 次了，要不要去 API 管理换个备用的？`
        : `刚刚连续遇到 ${consecutiveApiErrors} 次渠道异常了，要不要先切个备用 API 试试？`;
      if (!uiCtx.isApiMonitorBubbleOpen?.()) {
        showCompanionBubble(msg, 8500, false, 'local', { label: '去换 API', target: 'apiManager' });
      }
    }
    return;
  }
  if (eventType === 'quotaWarn') {
    const cCfg = getChannelQuotaConfig(detail.channelKey || '');
    const cycleKey = getChannelCycleKey(cCfg.resetHour);
    const key = `${cycleKey}::${detail.channelKey || 'default'}`;
    if (remindedQuotaKeys.has(key) || isInCompanionDnd(cfg) || uiCtx.isApiMonitorBubbleOpen?.()) return;
    remindedQuotaKeys.add(key);
    lastAutoBubbleAt = Date.now();
    const targetName = detail.label || '当前渠道';
    const msg = cfg.personaId === 'tsundere'
      ? `提醒你一下！${targetName} 今日额度达到提醒线了，别一不小心烧光啦。`
      : (detail.warningText || `${targetName} 今日用量已达到你设的提醒阈值，要不要看一眼？`);
    showCompanionBubble(msg, 9500, false, 'local', { label: '查看额度', target: 'apiRecords' });
    return;
  }
  if (eventType === 'chatFloorCheck') {
    const cnt = Number(detail.floorCount) || 0;
    if (cnt < 40 || cnt - lastSnapRemindFloor < 30) return;
    if (isInCompanionDnd(cfg) || isInApiArbitrationCooldown() || uiCtx.isApiMonitorBubbleOpen?.()) return;
    lastSnapRemindFloor = cnt;
    lastAutoBubbleAt = Date.now();
    const msg = cfg.personaId === 'tsundere'
      ? `不知不觉已经聊到 ${cnt} 楼了……要不要顺手打个快照，免得等会手滑后悔？`
      : `已经聊到 ${cnt} 楼啦，这段故事挺长的，要不要顺手给当前聊天拍个快照？`;
    showCompanionBubble(msg, 9500, false, 'local', { label: '去打快照', target: 'chatSnapshot' });
  }
}

function updateCompanionConfig(patch) {
  const cur = getCompanionConfig();
  state.store.settings.companionConfig = Object.assign({}, cur, patch || {});
  saveStore(state.store);
  return state.store.settings.companionConfig;
}

export function getActivePersonaPrompt(cfg) {
  if (cfg.personaId === 'custom') {
    return (cfg.customPersona || '').trim() || COMPANION_PERSONAS[0].prompt;
  }
  const override = cfg.personaOverrides && typeof cfg.personaOverrides[cfg.personaId] === 'string'
    ? cfg.personaOverrides[cfg.personaId].trim()
    : '';
  if (override) return override;
  const found = COMPANION_PERSONAS.find((p) => p.id === cfg.personaId) || COMPANION_PERSONAS[0];
  return found.prompt || COMPANION_PERSONAS[0].prompt;
}

function emptyMemory() {
  return { summary: '', facts: [], messages: [], updatedAt: 0 };
}

function normalizeMemory(raw) {
  if (!raw || typeof raw !== 'object') return emptyMemory();
  return {
    summary: typeof raw.summary === 'string' ? raw.summary : '',
    facts: Array.isArray(raw.facts) ? raw.facts.filter((x) => typeof x === 'string' && x.trim()).map((x) => x.trim()) : [],
    messages: Array.isArray(raw.messages)
      ? raw.messages
        .filter((m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.text === 'string')
        .map((m) => ({
          role: m.role,
          text: m.text,
          ts: Number(m.ts) || Date.now(),
          ...(m.proactive ? { proactive: true } : {}),
          ...(Array.isArray(m.actions) && m.actions.length > 0 ? { actions: m.actions.map(String) } : {}),
        }))
      : [],
    updatedAt: Number(raw.updatedAt) || 0,
  };
}

export async function ensureCompanionMemoryLoaded(force = false) {
  if (memoryLoaded && !force && memoryCache) return memoryCache;
  const meta = state.store?.extensions?.companionMeta || null;
  let doc = null;
  try {
    doc = await readBackendJsonFile(COMPANION_MEM_FILE, meta?.fileName || '');
  } catch (e) {
    doc = null;
  }
  if (!doc && typeof localStorage !== 'undefined') {
    try {
      const lsRaw = localStorage.getItem(COMPANION_LS_KEY);
      if (lsRaw) doc = JSON.parse(lsRaw);
    } catch (e) {}
  }
  memoryCache = normalizeMemory(doc);
  memoryLoaded = true;
  return memoryCache;
}

async function saveCompanionMemory(mem) {
  const clean = normalizeMemory(mem);
  clean.updatedAt = Date.now();
  memoryCache = clean;
  memoryLoaded = true;

  const task = memoryWriteChain.then(async () => {
    const ext = (state.store.extensions = state.store.extensions || {});
    const prevMeta = ext.companionMeta || null;
    let savedToBackend = false;
    try {
      const res = await writeBackendJsonFile(COMPANION_MEM_FILE, clean, { prevFileName: prevMeta?.fileName || '' });
      if (res?.fileName) {
        ext.companionMeta = {
          fileName: res.fileName,
          bytes: Number(res.bytes) || 0,
          msgCount: clean.messages.length,
          hasSummary: !!clean.summary.trim(),
          updatedAt: clean.updatedAt,
        };
        saveStore(state.store, { silent: true });
        savedToBackend = true;
      }
    } catch (e) {
      logWarn('陪伴记忆写入后端失败，降级使用本地缓存', e);
    }
    if (!savedToBackend && typeof localStorage !== 'undefined') {
      try {
        localStorage.setItem(COMPANION_LS_KEY, JSON.stringify(clean));
      } catch (e) {}
    }
  });
  memoryWriteChain = task.catch(() => {});
  return task;
}

export async function clearCompanionMemory(clearSummary = true) {
  const cur = await ensureCompanionMemoryLoaded();
  const next = clearSummary
    ? emptyMemory()
    : { summary: cur.summary || '', facts: cur.facts || [], messages: [], updatedAt: Date.now() };
  if (clearSummary) {
    const prevMeta = state.store?.extensions?.companionMeta || null;
    deleteBackendJsonFile(COMPANION_MEM_FILE, prevMeta?.fileName || '').catch(() => {});
    if (typeof localStorage !== 'undefined') {
      try { localStorage.removeItem(COMPANION_LS_KEY); } catch (e) {}
    }
    if (state.store?.extensions?.companionMeta) {
      delete state.store.extensions.companionMeta;
      saveStore(state.store, { silent: true });
    }
    memoryCache = next;
    memoryLoaded = true;
  } else {
    await saveCompanionMemory(next);
  }
  return next;
}

function getTimeBucket() {
  const h = new Date().getHours();
  if (h >= 5 && h < 12) return 'morning';
  if (h >= 12 && h < 18) return 'afternoon';
  if (h >= 18 && h < 23) return 'evening';
  return 'night';
}

function pickLocalLine(category = 'tap') {
  const cfg = getCompanionConfig();
  if ((category === 'tap' || category === 'proactive') && cfg.customLines.length > 0 && Math.random() < 0.45) {
    return cfg.customLines[Math.floor(Math.random() * cfg.customLines.length)];
  }
  const bankKey = cfg.personaId === 'custom' ? 'caring' : cfg.personaId;
  const bank = LOCAL_LINES[bankKey] || LOCAL_LINES.caring;
  const pool = bank[category] || bank.tap;
  if (cfg.customLines.length > 0 && (category === 'tap' || category === 'proactive')) {
    const merged = [...pool, ...cfg.customLines];
    return merged[Math.floor(Math.random() * merged.length)];
  }
  return pool[Math.floor(Math.random() * pool.length)];
}

function ensureBubbleEl() {
  const rootEl = uiCtx.getRootEl?.();
  if (!rootEl) return null;
  if (bubbleEl && rootEl.contains(bubbleEl)) return bubbleEl;
  bubbleEl = document.createElement('div');
  bubbleEl.className = 'td-orb-bubble is-companion';
  bubbleEl.setAttribute('role', 'status');
  rootEl.appendChild(bubbleEl);
  return bubbleEl;
}

export function hideCompanionBubble() {
  if (bubbleHideTimer) { clearTimeout(bubbleHideTimer); bubbleHideTimer = null; }
  bubbleVisible = false;
  if (bubbleEl) {
    bubbleEl.classList.remove('is-open');
    bubbleEl.innerHTML = '';
  }
  if (!state.panelOpen && !state.liteOpen) scheduleOrbIdle();
}

export function positionCompanionBubble() {
  if (!bubbleEl || !bubbleVisible || !bubbleEl.classList.contains('is-open')) return;
  const orbEl = uiCtx.getOrbEl?.();
  const showOrb = state.store?.settings?.showOrb !== false;
  const vp = getViewportRect();
  const margin = 10;
  const gap = 12;

  if (!orbEl || !showOrb) {
    bubbleEl.setAttribute('data-side', 'none');
    bubbleEl.style.left = `${Math.round(vp.x + Math.max(margin, vp.w - bubbleEl.offsetWidth - margin))}px`;
    bubbleEl.style.top = `${Math.round(vp.y + 72)}px`;
    return;
  }

  const sz = getOrbSize();
  const orbPos = getOrbPosition();
  const orbCenterX = orbPos.x + sz / 2;
  const orbCenterY = orbPos.y + sz / 2;
  const bw = bubbleEl.offsetWidth || 240;
  const bh = bubbleEl.offsetHeight || 78;

  const leftSpace = orbPos.x - gap - margin;
  const rightSpace = vp.w - (orbPos.x + sz) - gap - margin;
  const topSpace = orbPos.y - gap - margin;
  const bottomSpace = vp.h - (orbPos.y + sz) - gap - margin;

  let side = 'left';
  let left = margin;
  let top = margin;

  if (Math.max(leftSpace, rightSpace) >= Math.min(bw, 200)) {
    side = leftSpace >= rightSpace ? 'left' : 'right';
    left = side === 'left'
      ? Math.max(margin, orbPos.x - bw - gap)
      : Math.min(vp.w - bw - margin, orbPos.x + sz + gap);
    top = Math.max(margin, Math.min(vp.h - bh - margin, Math.round(orbCenterY - bh / 2)));
    const tailY = Math.max(18, Math.min(bh - 18, Math.round(orbCenterY - top)));
    bubbleEl.style.setProperty('--td-bubble-tail-y', `${tailY}px`);
  } else {
    side = bottomSpace >= topSpace ? 'bottom' : 'top';
    top = side === 'bottom'
      ? Math.min(vp.h - bh - margin, orbPos.y + sz + gap)
      : Math.max(margin, orbPos.y - bh - gap);
    left = Math.max(margin, Math.min(vp.w - bw - margin, Math.round(orbCenterX - bw / 2)));
    const tailX = Math.max(20, Math.min(bw - 20, Math.round(orbCenterX - left)));
    bubbleEl.style.setProperty('--td-bubble-tail-x', `${tailX}px`);
  }

  bubbleEl.setAttribute('data-side', side);
  bubbleEl.style.left = `${Math.round(vp.x + left)}px`;
  bubbleEl.style.top = `${Math.round(vp.y + top)}px`;
}

export function showCompanionBubble(text, autoHideMs = 7000, force = false, source = 'local', cta = null) {
  const cfg = getCompanionConfig();
  if (!cfg.enabled && !force) return;
  if (!force && isInCompanionDnd(cfg)) return;
  if (!force && uiCtx.isApiMonitorBubbleOpen?.()) return;
  if (!force && (state.panelOpen || state.liteOpen)) return;

  const el = ensureBubbleEl();
  if (!el) return;
  if (bubbleHideTimer) { clearTimeout(bubbleHideTimer); bubbleHideTimer = null; }

  bubbleText = String(text || '').trim();
  if (!bubbleText) return;
  const isAiSrc = source === 'ai';
  const ctaHtml = (cta && cta.label && cta.target)
    ? `<button type='button' class='td-btn xs warn' data-action='comp-cta' data-target='${escapeHtml(cta.target)}'>${escapeHtml(cta.label)}</button>`
    : '';
  bubbleVisible = true;
  el.innerHTML = `
    <div class='td-orb-bubble-head'>
      <span class='td-orb-bubble-dot'></span>
      <span class='td-orb-bubble-title'>${escapeHtml(cfg.nickname)}</span>
      <span class='td-mode-tag ${isAiSrc ? 'ok' : 'multi'}' style='font-size:10px;padding:1px 5px;flex-shrink:0;'>${isAiSrc ? 'AI' : '本地'}</span>
      <button type='button' class='td-orb-bubble-close' data-action='comp-bubble-close' title='关闭'>${ICONS.close}</button>
    </div>
    <div class='td-orb-bubble-msg'>${escapeHtml(bubbleText)}</div>
    <div class='td-orb-bubble-actions'>
      ${ctaHtml}
      <button type='button' class='td-btn xs primary' data-action='comp-open-chat'>聊两句</button>
    </div>`;
  el.classList.add('is-open');
  wakeOrb();
  positionCompanionBubble();
  requestAnimationFrame(positionCompanionBubble);

  if (autoHideMs > 0) {
    bubbleHideTimer = setTimeout(() => hideCompanionBubble(), autoHideMs);
  }
}

export function triggerCompanionOrbInteraction() {
  const cfg = getCompanionConfig();
  if (!cfg.enabled) {
    uiCtx.setPanelOpen?.(true);
    return;
  }
  if (cfg.mode === 'ai') {
    openCompanionChat();
    return;
  }
  showCompanionBubble(pickLocalLine('tap'), 8000, true, 'local');
}

function executeCompanionAction(act) {
  if (!act || typeof act !== 'object' || !act.type) return '';
  const s = state.store.settings;
  const type = String(act.type);
  const val = act.value;

  if (type === 'createTheme') {
    const rawVars = act.vars && typeof act.vars === 'object' ? act.vars : null;
    if (!rawVars) return '';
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
      const v = String(rawVars[k] || '').trim();
      if (v && !/[;{}<>]|url\s*\(/i.test(v)) vars[k] = v;
    });
    if (Object.keys(vars).length < 3) return '';
    const themeObj = {
      id: `ct_${genId().slice(0, 8)}`,
      name: String(act.name || 'AI 定制主题').trim().slice(0, 18) || 'AI 定制主题',
      base: act.base === 'light' ? 'light' : 'dark',
      vars,
    };
    s.customThemes = Array.isArray(s.customThemes) ? s.customThemes : [];
    s.customThemes.unshift(themeObj);
    s.theme = themeObj.id;
    saveStore(state.store);
    uiCtx.applyThemeAttributes?.();
    return `新建并应用主题「${themeObj.name}」`;
  }
  if (type === 'createOrbStyle') {
    const bg = String(act.bg || act.value || '').trim();
    if (!bg || /[;{}<>]|url\s*\(/i.test(bg)) return '';
    const orbObj = {
      id: `co_${genId().slice(0, 8)}`,
      name: String(act.name || 'AI 定制悬浮球').trim().slice(0, 18) || 'AI 定制悬浮球',
      bg,
      color: (typeof act.color === 'string' && act.color.trim() && !/[;{}<>]|url\s*\(/i.test(act.color)) ? act.color.trim() : '#ffffff',
      shadow: (typeof act.shadow === 'string' && act.shadow.trim() && !/[;{}<>]|url\s*\(/i.test(act.shadow)) ? act.shadow.trim() : '0 10px 28px rgba(0,0,0,0.38), 0 0 0 1px rgba(255,255,255,0.28) inset',
    };
    s.customOrbStyles = Array.isArray(s.customOrbStyles) ? s.customOrbStyles : [];
    s.customOrbStyles.unshift(orbObj);
    s.orbStyle = orbObj.id;
    saveStore(state.store);
    uiCtx.applyThemeAttributes?.();
    return `新建并应用悬浮球「${orbObj.name}」`;
  }
  if (type === 'setTheme') {
    const hit = THEME_OPTIONS.find((t) => t.id === val || t.name === val)
      || (Array.isArray(s.customThemes) ? s.customThemes.find((t) => t.id === val || t.name === val) : null);
    if (!hit) return '';
    s.theme = hit.id;
    saveStore(state.store);
    uiCtx.applyThemeAttributes?.();
    return `主题 → ${hit.name}`;
  }
  if (type === 'setOrbShape') {
    const allowed = ['circle', 'cat', 'bunny', 'bear', 'squircle', 'cloud', 'pebble'];
    if (!allowed.includes(val)) return '';
    s.orbShape = val;
    saveStore(state.store);
    uiCtx.renderOrb?.();
    return `悬浮球形象 → ${val}`;
  }
  if (type === 'setOrbStyle') {
    const preset = ORB_STYLE_OPTIONS.find((o) => o.id === val || o.name === val)
      || (Array.isArray(s.customOrbStyles) ? s.customOrbStyles.find((o) => o.id === val || o.name === val) : null);
    if (preset) {
      s.orbStyle = preset.id;
      saveStore(state.store);
      uiCtx.applyThemeAttributes?.();
      return `悬浮球样式 → ${preset.name}`;
    }
    const parsed = normalizeColorInput(String(val || ''));
    if (!parsed.ok || !parsed.value) return '';
    s.orbStyle = parsed.value;
    saveStore(state.store);
    uiCtx.applyThemeAttributes?.();
    return `悬浮球颜色 → ${parsed.value}`;
  }
  if (type === 'setGroupTextColor') {
    const parsed = normalizeColorInput(String(val || ''));
    if (!parsed.ok) return '';
    s.groupTextColor = parsed.value;
    saveStore(state.store);
    uiCtx.applyThemeAttributes?.();
    return `分组文字色 → ${parsed.value || '默认'}`;
  }
  if (type === 'setEntryTextColor') {
    const parsed = normalizeColorInput(String(val || ''));
    if (!parsed.ok) return '';
    s.entryTextColor = parsed.value;
    saveStore(state.store);
    uiCtx.applyThemeAttributes?.();
    return `条目文字色 → ${parsed.value || '默认'}`;
  }
  if (type === 'setToastTheme') {
    const hit = TOAST_THEME_OPTIONS.find((o) => o.id === val);
    if (!hit) return '';
    s.tdToastTheme = hit.id;
    saveStore(state.store);
    uiCtx.applyThemeAttributes?.();
    return `通知主题 → ${hit.name}`;
  }
  if (type === 'setSilentToast') {
    s.tdSilentToast = !!val;
    saveStore(state.store);
    syncNotifyRuntimeConfig(s);
    return s.tdSilentToast ? '已开启静默通知' : '已关闭静默通知';
  }
  if (type === 'setApiMonitor') {
    s.enableApiMonitorBubble = !!val;
    saveStore(state.store);
    uiCtx.syncOrbStatusRing?.();
    return s.enableApiMonitorBubble ? '已开启 API 监控' : '已关闭 API 监控';
  }
  if (type === 'setApiRing') {
    s.enableApiMonitorRing = !!val;
    saveStore(state.store);
    uiCtx.syncOrbStatusRing?.();
    return s.enableApiMonitorRing ? '已开启状态指示环' : '已关闭状态指示环';
  }
  if (type === 'setLiteMode') {
    s.liteMode = !!val;
    saveStore(state.store);
    return s.liteMode ? '已开启轻量模式' : '已关闭轻量模式';
  }
  if (type === 'setCollapseNativePreset') {
    s.collapseNativePresetSettings = !!val;
    saveStore(state.store);
    syncNativePresetCollapse();
    return s.collapseNativePresetSettings ? '已折叠原生设定区' : '已展开原生设定区';
  }
  if (type === 'setAutoScrollBottom') {
    s.autoScrollToBottomOnChatOpen = !!val;
    saveStore(state.store);
    return s.autoScrollToBottomOnChatOpen ? '已开启打开对话跳底' : '已关闭打开对话跳底';
  }
  if (type === 'openPanel') {
    const target = String(act.target || val || '');
    const meta = PLUGIN_PANEL_MAP[target];
    if (!meta) return '';
    setTimeout(() => {
      if (!state.panelOpen) uiCtx.setPanelOpen?.(true);
      if (meta.action) {
        const btn = uiCtx.getRootEl?.()?.querySelector(`[data-action='${meta.action}']`);
        if (btn) btn.click();
      }
    }, 60);
    return `打开「${meta.label}」`;
  }
  return '';
}

async function runCompanionAiCall(systemPrompt, messages, signal, generationId) {
  const compCfg = getCompanionConfig();
  const sharedCfg = state.store?.settings?.aiEditConfig || {};
  const jbPrompts = extractJailbreakPrompts(sharedCfg.jailbreakPreset);
  const apiVal = compCfg.apiTarget === 'host'
    ? ''
    : (compCfg.apiTarget ? compCfg.apiTarget : String(sharedCfg.proxyPreset || '').trim());
  const overrideModel = compCfg.model || (compCfg.apiTarget ? '' : String(sharedCfg.model || '').trim());
  const customId = apiVal.startsWith(CUSTOM_API_PREFIX) ? apiVal.slice(CUSTOM_API_PREFIX.length) : '';
  const customApi = customId ? getCustomApiById(customId) : null;
  const stSrc = !customApi ? String(getST()?.chatCompletionSettings?.chat_completion_source || '').trim().toLowerCase() : '';
  const ch = resolveChannelInfo({
    apiId: customId,
    url: customApi ? customApi.baseUrl : '',
    bodyMeta: !customApi ? { source: stSrc || 'tavern' } : null,
    isMainChat: !customApi,
  });
  let effectiveModel = overrideModel || customApi?.model || '';
  if (!effectiveModel && !customApi) {
    try { effectiveModel = String(getST()?.getChatCompletionModel?.() || '').trim(); } catch (e) {}
  }
  const chDisplayName = customApi ? customApi.name : ch.label;
  const quotaWarn = getChannelQuotaWarningText(ch.channelKey, chDisplayName, { consume: true });
  if (quotaWarn) notify('warning', `${quotaWarn}（本次仍继续执行，可在 API 管理调整）`);
  const startedAt = Date.now();
  const promptTokens = estimateTokens(`${systemPrompt}\n${(messages || []).map((m) => m.content || '').join('\n')}`);
  let reply = '';
  setCompanionMood('thinking');

  try {
    if (apiVal.startsWith(CUSTOM_API_PREFIX)) {
      const fullMsgs = [
        ...jbPrompts,
        { role: 'system', content: systemPrompt },
        ...messages,
      ];
      reply = await sendCustomApiRequest({
        apiId: apiVal.slice(CUSTOM_API_PREFIX.length),
        messages: fullMsgs,
        modelOverride: overrideModel,
        maxTokens: 1200,
        signal,
      });
    } else {
      if (!hasTH('generateRaw')) throw new Error('当前环境不支持 generateRaw 接口，请先配置插件自有 API');
      const ordered = [
        ...jbPrompts,
        { role: 'system', content: systemPrompt },
        ...messages.slice(0, -1),
        'user_input',
      ];
      const lastUser = messages[messages.length - 1]?.content || '';
      const raw = await callTH('generateRaw', {
        user_input: lastUser,
        should_stream: false,
        should_silence: true,
        max_chat_history: 0,
        ...(generationId ? { generation_id: generationId } : {}),
        custom_api: overrideModel ? { model: overrideModel } : undefined,
        ordered_prompts: ordered,
      });
      reply = typeof raw === 'string' ? raw : (raw?.content || '');
    }
    recordAiCall({
      source: 'companion',
      targetName: getCompanionConfig().nickname,
      channelKey: ch.channelKey,
      apiName: chDisplayName,
      model: effectiveModel,
      durationMs: Date.now() - startedAt,
      status: 'ok',
      promptTokens,
      completionTokens: estimateTokens(reply),
      rawReply: reply,
    });
    setCompanionMood('happy', 1800);
    return reply;
  } catch (err) {
    setCompanionMood('comfort', 4500);
    if (err?.isAiAborted || err?.name === 'AbortError') {
      recordChannelUsage({
        channelKey: ch.channelKey,
        label: chDisplayName,
        originKind: 'plugin',
        status: 'abort',
        totalTokens: promptTokens,
      });
    } else {
      recordAiCall({
        source: 'companion',
        targetName: getCompanionConfig().nickname,
        channelKey: ch.channelKey,
        apiName: chDisplayName,
        model: effectiveModel,
        durationMs: Date.now() - startedAt,
        status: 'error',
        promptTokens,
        errorText: err?.message || String(err),
        rawReply: err?.rawReply || '',
      });
    }
    throw err;
  }
}

function parseCompanionAiResponse(rawText) {
  const cleaned = String(rawText || '').replace(/<(think|thinking|thought)>[\s\S]*?<\/\1>/ig, '').trim();
  if (!cleaned) return { reply: '（嗯？刚才走神了一下，再跟我说一次好不好）', actions: [] };

  const tryObj = (s) => {
    try {
      const obj = JSON.parse(s);
      if (obj && typeof obj === 'object' && typeof obj.reply === 'string') {
        return {
          reply: obj.reply.trim(),
          actions: Array.isArray(obj.actions) ? obj.actions : [],
        };
      }
    } catch (e) {}
    return null;
  };

  let hit = tryObj(cleaned);
  if (!hit) {
    const m = cleaned.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (m) hit = tryObj(m[1].trim());
  }
  if (!hit) {
    const s = cleaned.indexOf('{');
    const e = cleaned.lastIndexOf('}');
    if (s >= 0 && e > s) hit = tryObj(cleaned.slice(s, e + 1));
  }
  return hit || { reply: cleaned, actions: [] };
}

function buildCompanionSystemPrompt(cfg, memory) {
  const s = state.store.settings;
  const nowStr = new Date().toLocaleString('zh-CN', { hour12: false });
  const stateSnap = `当前状态：主题=${s.theme || 'dark'}，悬浮球=${s.orbStyle || 'indigo'}，通知主题=${s.tdToastTheme || 'panel'}，静默通知=${s.tdSilentToast ? '开' : '关'}，API监控=${s.enableApiMonitorBubble !== false ? '开' : '关'}，状态环=${s.enableApiMonitorRing !== false ? '开' : '关'}，轻量模式=${s.liteMode ? '开' : '关'}，折叠原生设定区=${s.collapseNativePresetSettings ? '开' : '关'}`;
  const factsBlock = Array.isArray(memory.facts) && memory.facts.length > 0
    ? `\n【固定记忆卡片（永久记住，不可遗忘）】\n${memory.facts.map((f, i) => `${i + 1}. ${f}`).join('\n')}\n`
    : '';
  const memBlock = memory.summary.trim()
    ? `\n【长期记忆摘要（请自然记住并延续）】\n${memory.summary.trim()}\n`
    : '';

  return [
    `你的名字是「${cfg.nickname}」。`,
    getActivePersonaPrompt(cfg),
    `现在时间：${nowStr}。${stateSnap}`,
    factsBlock,
    memBlock,
    PLUGIN_GUIDE_BRIEF,
    '当用户想了解功能怎么用、想换主题/颜色、开关插件功能或打开某个页面时，你可以在 reply 中自然回应，并在 actions 数组中附带要执行的动作。',
    '可用 actions：',
    '- {"type":"setTheme","value":"dark|light|parchment|forest|cyber或已保存主题名"}',
    '- {"type":"createTheme","name":"简短中文名","base":"dark|light","vars":{"--td-accent":"#...","--td-accent-hover":"#...","--td-accent-soft":"rgba(...,0.16)","--td-bg":"rgba(...,0.96)","--td-bg-solid":"#...","--td-surface":"#...","--td-surface-hover":"#...","--td-border":"rgba(...,0.14)","--td-border-strong":"rgba(...,0.24)","--td-text":"#...","--td-text-muted":"#...","--td-text-dim":"#...","--td-code-bg":"#..."}}（按用户描述生成高对比度美观配色）',
    '- {"type":"createOrbStyle","name":"简短中文名","bg":"linear-gradient(135deg, #... 0%, #... 100%)","color":"#ffffff","shadow":"0 10px 28px rgba(...,0.45), 0 0 0 1px rgba(255,255,255,0.25) inset"}',
    '- {"type":"setOrbShape","value":"circle|cat|bunny|bear|squircle|cloud|pebble"}',
    '- {"type":"setOrbStyle","value":"indigo|amber|emerald|crimson|glass|#RRGGBB或已保存样式名"}',
    '- {"type":"setGroupTextColor","value":"#RRGGBB或空串"}',
    '- {"type":"setEntryTextColor","value":"#RRGGBB或空串"}',
    '- {"type":"setToastTheme","value":"panel|glass|pill|card|neon|ink"}',
    '- {"type":"setSilentToast","value":true|false}',
    '- {"type":"setApiMonitor","value":true|false}',
    '- {"type":"setApiRing","value":true|false}',
    '- {"type":"setLiteMode","value":true|false}',
    '- {"type":"setCollapseNativePreset","value":true|false}',
    '- {"type":"setAutoScrollBottom","value":true|false}',
    '- {"type":"openPanel","target":"main|settings|assistCenter|presetManager|worldbookManager|characterManager|personaManager|regexManager|snapshots|favorites|notes|mvuViewer|apiManager|storageManager|logs|ioCenter"}',
    '输出要求：严格输出合法 JSON 对象 {"reply": "你的回复（自然简短，一般2-4句即可）", "actions": []}，不要输出代码块之外的多余解释。',
  ].join('\n');
}

export async function compressCompanionMemory(silent = false) {
  const mem = await ensureCompanionMemoryLoaded();
  if (mem.messages.length <= COMPANION_KEEP_RECENT) {
    if (!silent) notify('info', '当前短期对话较少，暂无需压缩');
    return false;
  }
  const toSummarize = mem.messages.slice(0, mem.messages.length - COMPANION_KEEP_RECENT);
  const kept = mem.messages.slice(-COMPANION_KEEP_RECENT);
  const transcript = toSummarize.map((m) => `${m.role === 'user' ? '用户' : '我'}：${m.text}`).join('\n');
  const prompt = [
    mem.summary.trim() ? `【已有长期记忆】\n${mem.summary.trim()}` : '【已有长期记忆】\n（暂无）',
    `【待压缩的近期对话】\n${transcript}`,
    '请把上面已有长期记忆与待压缩对话合并提炼为一段不超过 450 字的简体中文第一人称长期记忆摘要：保留用户的称呼/偏好/习惯、重要约定、近期发生过的事及情绪氛围，去掉无意义寒暄。只输出摘要正文。',
  ].join('\n\n');

  const raw = await runCompanionAiCall('你是记忆整理助手，擅长把长对话浓缩为准确有温度的长期记忆。', [{ role: 'user', content: prompt }], null, '');
  const summary = String(raw || '').replace(/<(think|thinking|thought)>[\s\S]*?<\/\1>/ig, '').trim().slice(0, 800);
  if (!summary) throw new Error('AI 未返回有效摘要');

  await saveCompanionMemory({ summary, facts: mem.facts || [], messages: kept });
  if (!silent) notify('success', `记忆已压缩（已保留全部 ${mem.facts?.length || 0} 张记忆卡片与最近 ${kept.length} 条对话）`);
  return true;
}

function handleLocalReply(userText) {
  const txt = String(userText || '').toLowerCase();
  const actions = [];
  if (/羊皮|复古/.test(txt)) actions.push({ type: 'setTheme', value: 'parchment' });
  else if (/浅色|亮色|白天/.test(txt)) actions.push({ type: 'setTheme', value: 'light' });
  else if (/森林|绿色/.test(txt)) actions.push({ type: 'setTheme', value: 'forest' });
  else if (/赛博|霓虹/.test(txt)) actions.push({ type: 'setTheme', value: 'cyber' });
  else if (/深色|暗色|黑夜/.test(txt)) actions.push({ type: 'setTheme', value: 'dark' });

  if (/快照/.test(txt)) actions.push({ type: 'openPanel', target: 'snapshots' });
  else if (/正则/.test(txt)) actions.push({ type: 'openPanel', target: 'regexManager' });
  else if (/设置/.test(txt)) actions.push({ type: 'openPanel', target: 'settings' });
  else if (/辅助/.test(txt)) actions.push({ type: 'openPanel', target: 'assistCenter' });
  else if (/收藏/.test(txt)) actions.push({ type: 'openPanel', target: 'favorites' });
  else if (/笔记/.test(txt)) actions.push({ type: 'openPanel', target: 'notes' });

  const applied = actions.map(executeCompanionAction).filter(Boolean);
  if (applied.length > 0) {
    return { reply: `好呀，已经帮你处理好了～`, actions: applied };
  }
  return { reply: pickLocalLine('tap'), actions: [] };
}

export function openCompanionChat() {
  hideCompanionBubble();
  ensureCompanionMemoryLoaded().then(() => {
    if (state.previewCtx?.type === 'companionChat') uiCtx.renderPreviewModal();
  });
  state.previewKey = null;
  state.snapshotDetailId = null;
  state.previewCtx = {
    type: 'companionChat',
    draft: '',
    loading: false,
    startedAt: 0,
    apiExpanded: false,
  };
  uiCtx.renderPreviewModal();
}

function stopCompanionGen() {
  if (compTimerId) { clearInterval(compTimerId); compTimerId = null; }
  try { compAbortCtrl?.abort(); } catch (e) {}
  if (compGenId) stopAiGenerationRequest(compGenId);
  compAbortCtrl = null;
  compGenId = '';
  if (state.previewCtx?.type === 'companionChat') {
    state.previewCtx.loading = false;
    uiCtx.renderPreviewModal();
  }
}

async function sendCompanionMessage(rawText) {
  const text = String(rawText || '').trim();
  const pc = state.previewCtx;
  if (!text || !pc || pc.type !== 'companionChat' || pc.loading) return;
  const cfg = getCompanionConfig();
  const mem = await ensureCompanionMemoryLoaded();

  pc.draft = '';
  mem.messages.push({ role: 'user', text, ts: Date.now() });

  if (cfg.mode !== 'ai') {
    const res = handleLocalReply(text);
    mem.messages.push({ role: 'assistant', text: res.reply, ts: Date.now(), ...(res.actions.length ? { actions: res.actions } : {}) });
    await saveCompanionMemory(mem);
    if (state.previewCtx?.type === 'companionChat') uiCtx.renderPreviewModal();
    return;
  }

  pc.loading = true;
  pc.startedAt = Date.now();
  compAbortCtrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  compGenId = `td_comp_${Date.now().toString(36)}`;
  if (compTimerId) clearInterval(compTimerId);
  compTimerId = setInterval(() => {
    const btn = uiCtx.getPreviewLayer()?.querySelector("[data-action='comp-send']");
    if (btn && pc.loading) {
      const sec = Math.max(0, Math.floor((Date.now() - pc.startedAt) / 1000));
      btn.textContent = `停止 (${sec}s)`;
    }
  }, 1000);
  uiCtx.renderPreviewModal();

  try {
    const sysPrompt = buildCompanionSystemPrompt(cfg, mem);
    const recentMsgs = mem.messages.slice(-14).map((m) => ({ role: m.role, content: m.text }));
    const rawReply = await runCompanionAiCall(sysPrompt, recentMsgs, compAbortCtrl?.signal, compGenId);
    const parsed = parseCompanionAiResponse(rawReply);
    const executed = (parsed.actions || []).map(executeCompanionAction).filter(Boolean);
    mem.messages.push({
      role: 'assistant',
      text: parsed.reply || '收到啦～',
      ts: Date.now(),
      ...(executed.length ? { actions: executed } : {}),
    });
    await saveCompanionMemory(mem);
    if (mem.messages.length >= cfg.autoCompressThreshold) {
      compressCompanionMemory(true).catch(() => {});
    }
  } catch (err) {
    if (err?.isAiAborted || err?.name === 'AbortError') {
      mem.messages.pop();
    } else {
      logError('陪伴助手 AI 回复失败', err);
      mem.messages.push({ role: 'assistant', text: `（刚才连接失败了：${err?.message || err}）`, ts: Date.now() });
      await saveCompanionMemory(mem);
    }
  } finally {
    if (compTimerId) { clearInterval(compTimerId); compTimerId = null; }
    compAbortCtrl = null;
    compGenId = '';
    pc.loading = false;
    if (state.previewCtx?.type === 'companionChat') uiCtx.renderPreviewModal();
  }
}

async function recordCompanionProactiveMessage(text) {
  const clean = String(text || '').trim();
  if (!clean) return;
  try {
    const mem = await ensureCompanionMemoryLoaded();
    mem.messages.push({ role: 'assistant', text: clean, ts: Date.now(), proactive: true });
    await saveCompanionMemory(mem);
    if (state.previewCtx?.type === 'companionChat') uiCtx.renderPreviewModal();
  } catch (e) {}
}

function getNextProactiveDelayMs(cfg) {
  const level = cfg.proactiveLevel || 'normal';
  const [minM, maxM] = level === 'lively' ? [2, 6] : (level === 'soft' ? [12, 25] : [5, 12]);
  const hour = new Date().getHours();
  const nightScale = (hour >= 0 && hour < 6) ? 1.45 : 1;
  const mins = (minM + Math.random() * (maxM - minM)) * nightScale;
  return Math.round(mins * 60 * 1000);
}

function scheduleNextProactiveTick(customDelayMs = 0) {
  if (proactiveTimer) { clearTimeout(proactiveTimer); proactiveTimer = null; }
  const cfg = getCompanionConfig();
  if (!cfg.enabled || !cfg.proactive) return;

  const delayMs = customDelayMs > 0 ? customDelayMs : getNextProactiveDelayMs(cfg);
  proactiveTimer = setTimeout(async () => {
    proactiveTimer = null;
    const curCfg = getCompanionConfig();
    if (!curCfg.enabled || !curCfg.proactive) return;
    if (state.panelOpen || state.liteOpen || uiCtx.isApiMonitorBubbleOpen?.()) {
      scheduleNextProactiveTick(90 * 1000);
      return;
    }
    await runProactiveCheckIn(false);
    scheduleNextProactiveTick();
  }, delayMs);
}

async function runProactiveCheckIn(force = false) {
  const cfg = getCompanionConfig();
  if (!force && (!cfg.enabled || !cfg.proactive || isInCompanionDnd(cfg))) return;
  if (!force && isInApiArbitrationCooldown()) return;
  if (!force && (state.panelOpen || state.liteOpen || uiCtx.isApiMonitorBubbleOpen?.())) return;
  if (proactiveInFlight) return;

  const allowAiProactive = cfg.mode === 'ai' && (force || (cfg.proactiveAllowAi && (cfg.proactiveAiDailyLimit === 0 || getProactiveAiTodayCount() < cfg.proactiveAiDailyLimit)));
  if (!allowAiProactive) {
    const line = pickLocalLine('proactive');
    lastAutoBubbleAt = Date.now();
    showCompanionBubble(line, 8500, force, 'local');
    return;
  }

  proactiveInFlight = true;
  try {
    const mem = await ensureCompanionMemoryLoaded();
    const nowStr = new Date().toLocaleTimeString('zh-CN', { hour12: false, hour: '2-digit', minute: '2-digit' });
    const recentBrief = mem.messages.slice(-4).map((m) => `${m.role === 'user' ? '用户' : '我'}：${m.text}`).join(' / ');
    const sys = [
      `你的名字是「${cfg.nickname}」。`,
      getActivePersonaPrompt(cfg),
      mem.summary.trim() ? `长期记忆：${mem.summary.trim()}` : '',
      recentBrief ? `刚才的对话脉络：${recentBrief}` : '',
      `现在是 ${nowStr}。请像真正的桌角伙伴一样，随口主动向用户说一句简短自然的话（不超过 30 字），可以延续刚才的话题、结合时段关心，或轻声分享一个小念头。不要像闹钟报时，只输出那句话。`,
    ].filter(Boolean).join('\n');
    const raw = await runCompanionAiCall(sys, [{ role: 'user', content: '（用户正在安静使用酒馆，请你自然地主动搭一句话）' }], null, '');
    const aiLine = String(raw || '').replace(/<(think|thinking|thought)>[\s\S]*?<\/\1>/ig, '').replace(/^["'「『]+|["'」』]+$/g, '').trim().slice(0, 90);
    if (!force && (state.panelOpen || state.liteOpen || uiCtx.isApiMonitorBubbleOpen?.())) return;
    lastAutoBubbleAt = Date.now();
    if (aiLine) {
      incProactiveAiTodayCount();
      await recordCompanionProactiveMessage(aiLine);
      showCompanionBubble(aiLine, 9500, force, 'ai');
    } else {
      showCompanionBubble(pickLocalLine('proactive'), 8500, force, 'local');
    }
  } catch (e) {
    lastAutoBubbleAt = Date.now();
    showCompanionBubble(pickLocalLine('proactive'), 8500, force, 'local');
  } finally {
    proactiveInFlight = false;
  }
}

export function triggerProactiveCompanionNow() {
  return runProactiveCheckIn(true);
}

export function initCompanion() {
  const cfg = getCompanionConfig();
  if (careTimer) { clearInterval(careTimer); careTimer = null; }
  if (proactiveTimer) { clearTimeout(proactiveTimer); proactiveTimer = null; }
  if (!cfg.enabled) return;

  if (cfg.greetOnOpen && !greetedThisSession) {
    greetedThisSession = true;
    setTimeout(() => {
      if (!state.panelOpen && !state.liteOpen && !uiCtx.isApiMonitorBubbleOpen?.()) {
        const line = pickLocalLine(getTimeBucket());
        lastAutoBubbleAt = Date.now();
        showCompanionBubble(line, 7500, false, 'local');
      }
    }, 3500);
  }

  if (cfg.careLongPlay) {
    const intervalMs = Math.max(15, cfg.careLongPlayMin) * 60 * 1000;
    careTimer = setInterval(() => {
      const curCfg = getCompanionConfig();
      if (!curCfg.enabled || !curCfg.careLongPlay) return;
      if (Date.now() - lastAutoBubbleAt < COMPANION_BUBBLE_COOLDOWN_MS) return;
      if (!state.panelOpen && !state.liteOpen && !uiCtx.isApiMonitorBubbleOpen?.()) {
        const line = pickLocalLine('care');
        lastAutoBubbleAt = Date.now();
        showCompanionBubble(line, 8500, false, 'local');
      }
    }, intervalMs);
  }

  if (cfg.proactive) {
    scheduleNextProactiveTick();
  }

  if (!diagRemindedThisSession) {
    diagRemindedThisSession = true;
    setTimeout(() => {
      const curCfg = getCompanionConfig();
      if (!curCfg.enabled || isInCompanionDnd(curCfg) || isInApiArbitrationCooldown()) return;
      if (state.panelOpen || state.liteOpen || uiCtx.isApiMonitorBubbleOpen?.()) return;
      const autoCnt = (state.store?.snapshots || []).filter((s) => s && s.auto && !s.pinned).length;
      const logMap = state.store?.extensions?.backendLogDays || {};
      const logDays = Object.keys(logMap).length;
      if (autoCnt >= 8) {
        lastAutoBubbleAt = Date.now();
        showCompanionBubble(`自动备份已经攒了 ${autoCnt} 条啦，有空可以清理一下释放空间哦～`, 9000, false, 'local', { label: '去清理', target: 'storageManager' });
      } else if (logDays >= 7) {
        lastAutoBubbleAt = Date.now();
        showCompanionBubble(`后端日志已经存了 ${logDays} 天了，要不要顺手看一下清理掉？`, 9000, false, 'local', { label: '去查看', target: 'storageManager' });
      }
    }, 12000);
  }
}

export function destroyCompanion() {
  stopCompanionGen();
  if (careTimer) { clearInterval(careTimer); careTimer = null; }
  if (proactiveTimer) { clearTimeout(proactiveTimer); proactiveTimer = null; }
  hideCompanionBubble();
  bubbleEl?.remove();
  bubbleEl = null;
}

function renderCompanionCenterModal(m, modalLayerEl) {
  const cfg = getCompanionConfig();
  const curPersona = COMPANION_PERSONAS.find((p) => p.id === cfg.personaId) || COMPANION_PERSONAS[0];
  const tab = ['persona', 'interact', 'model'].includes(m.tab) ? m.tab : 'persona';

  let tabBodyHtml = '';
  if (tab === 'persona') {
    tabBodyHtml = `
      <div class='td-form-grid'>
        <div class='td-field'>
          <label class='td-label'>助手昵称</label>
          <input class='td-input' id='td-comp-cfg-nick' type='text' value='${escapeHtml(cfg.nickname)}' style='height:34px;font-size:13px;' />
        </div>
        <div class='td-field'>
          <label class='td-label'>内置人格</label>
          <select class='td-select' id='td-comp-cfg-persona' style='height:34px;font-size:13px;'>
            ${COMPANION_PERSONAS.map((p) => `<option value='${escapeHtml(p.id)}' ${p.id === cfg.personaId ? 'selected' : ''}>${escapeHtml(p.name)}（${escapeHtml(p.desc)}）</option>`).join('')}
          </select>
        </div>
      </div>
      <div class='td-field' style='flex:1;display:flex;flex-direction:column;min-height:130px;'>
        <div class='td-ai-sec-row'>
          <label class='td-label' style='margin:0;'>${curPersona.id === 'custom' ? '自定义人格设定（AI 模式生效）' : `${escapeHtml(curPersona.name)} · 人格提示词（可自定义）`}</label>
          ${curPersona.id !== 'custom' && cfg.personaOverrides?.[curPersona.id]
            ? `<button type='button' class='td-chip sm' data-action='comp-cfg-reset-persona'>恢复默认</button>`
            : ''}
        </div>
        <textarea class='td-textarea td-scroll' id='td-comp-cfg-prompt' style='flex:1;min-height:120px;font-family:inherit;font-size:12.5px;' placeholder='描述TA的性格、说话方式、对你的称呼...'>${escapeHtml(curPersona.id === 'custom' ? cfg.customPersona : getActivePersonaPrompt(cfg))}</textarea>
      </div>
      <div class='td-dual-btn-row'>
        <button type='button' class='td-btn sm' data-action='comp-open-lines'>自定义本地台词 (${cfg.customLines.length})</button>
        <button type='button' class='td-btn sm primary' data-action='comp-cfg-save'>${ICONS.save} 保存人设设定</button>
      </div>`;
  } else if (tab === 'interact') {
    tabBodyHtml = `
      <div class='td-setting-row'>
        <div>
          <div class='td-setting-title'>时段问候</div>
          <div class='td-setting-desc'>打开酒馆时按早/午/晚/深夜轻声问候</div>
        </div>
        <button type='button' class='td-switch ${cfg.greetOnOpen ? 'on' : ''}' data-action='comp-cfg-flag' data-key='greetOnOpen'></button>
      </div>
      <div class='td-setting-row'>
        <div>
          <div class='td-setting-title'>久玩休息提醒</div>
          <div class='td-setting-desc'>连续活跃 ${cfg.careLongPlayMin} 分钟后提醒喝水休息</div>
        </div>
        <button type='button' class='td-switch ${cfg.careLongPlay ? 'on' : ''}' data-action='comp-cfg-flag' data-key='careLongPlay'></button>
      </div>
      <div class='td-setting-row'>
        <div>
          <div class='td-setting-title'>主动互动（主动搭话）</div>
          <div class='td-setting-desc'>安静时按频率随机探头搭话（深夜自动放缓）</div>
        </div>
        <button type='button' class='td-switch ${cfg.proactive ? 'on' : ''}' data-action='comp-cfg-flag' data-key='proactive'></button>
      </div>
      <div class='td-size-box' style='display:${cfg.proactive ? 'flex' : 'none'};'>
        <div class='td-size-box-head'>
          <span class='td-setting-title'>主动意愿</span>
          <button type='button' class='td-chip sm' data-action='comp-cfg-test-proactive'>试一句</button>
        </div>
        <div class='td-pv-seg' style='width:100%;display:grid;grid-template-columns:1fr 1fr 1fr;'>
          <button type='button' class='td-pv-seg-btn ${cfg.proactiveLevel === 'soft' ? 'active' : ''}' data-action='comp-cfg-proactive-level' data-level='soft'>轻柔</button>
          <button type='button' class='td-pv-seg-btn ${(cfg.proactiveLevel || 'normal') === 'normal' ? 'active' : ''}' data-action='comp-cfg-proactive-level' data-level='normal'>适中</button>
          <button type='button' class='td-pv-seg-btn ${cfg.proactiveLevel === 'lively' ? 'active' : ''}' data-action='comp-cfg-proactive-level' data-level='lively'>活跃</button>
        </div>
        <div class='td-setting-row' style='padding:6px 8px;'>
          <div>
            <div class='td-setting-title' style='font-size:12px;'>允许主动搭话调用 AI（双闸门）</div>
            <div class='td-setting-desc'>默认仅走本地台词；今日主动 AI：${getProactiveAiTodayCount()}${cfg.proactiveAiDailyLimit > 0 ? ` / ${cfg.proactiveAiDailyLimit}` : ''} 次</div>
          </div>
          <button type='button' class='td-switch sm ${cfg.proactiveAllowAi ? 'on' : ''}' data-action='comp-cfg-flag' data-key='proactiveAllowAi'></button>
        </div>
        ${cfg.proactiveAllowAi ? `
          <div class='td-size-inputs'>
            <div class='td-size-input-col'>
              <span class='td-label' style='font-size:11px;'>每日主动 AI 上限 (0不限)</span>
              <input class='td-input' id='td-comp-cfg-proactive-limit' type='number' min='0' max='50' value='${cfg.proactiveAiDailyLimit}' style='height:32px;font-size:12.5px;' />
            </div>
            <button type='button' class='td-btn sm primary' data-action='comp-cfg-save-limit' style='height:32px;align-self:flex-end;'>保存</button>
          </div>` : ''}
      </div>
      <div class='td-setting-row'>
        <div>
          <div class='td-setting-title'>免打扰时段</div>
          <div class='td-setting-desc'>时段内不自动问候、提醒或主动搭话（不影响长按互动）</div>
        </div>
        <button type='button' class='td-switch ${cfg.dndEnabled ? 'on' : ''}' data-action='comp-cfg-flag' data-key='dndEnabled'></button>
      </div>
      <div class='td-size-box' style='display:${cfg.dndEnabled ? 'flex' : 'none'};'>
        <div class='td-size-inputs'>
          <div class='td-size-input-col'>
            <span class='td-label'>开始 (0~23点)</span>
            <input class='td-input' id='td-comp-cfg-dnd-start' type='number' min='0' max='23' value='${cfg.dndStartHour}' style='height:34px;' />
          </div>
          <div class='td-size-input-col'>
            <span class='td-label'>结束 (0~23点)</span>
            <input class='td-input' id='td-comp-cfg-dnd-end' type='number' min='0' max='23' value='${cfg.dndEndHour}' style='height:34px;' />
          </div>
          <button type='button' class='td-btn sm primary' data-action='comp-cfg-apply-dnd' style='height:34px;align-self:flex-end;'>应用</button>
        </div>
      </div>`;
  } else {
    tabBodyHtml = `
      <div class='td-field'>
        <label class='td-label'>独立轻量 API（可选）</label>
        <select class='td-select' id='td-comp-cfg-api-target' style='height:36px;font-size:13px;'>
          <option value='' ${!cfg.apiTarget ? 'selected' : ''}>跟随 AI 编辑共享配置</option>
          <option value='host' ${cfg.apiTarget === 'host' ? 'selected' : ''}>跟随酒馆当前连接</option>
          ${getCustomApiList().map((api) => {
            const val = `${CUSTOM_API_PREFIX}${api.id}`;
            return `<option value='${escapeHtml(val)}' ${cfg.apiTarget === val ? 'selected' : ''}>${escapeHtml(api.name)}</option>`;
          }).join('')}
        </select>
      </div>
      <div class='td-field'>
        <label class='td-label'>轻量模型覆写（可选，自动保存）</label>
        <input class='td-input' id='td-comp-cfg-model' type='text' placeholder='留空使用所选 API 默认模型' value='${escapeHtml(cfg.model || '')}' style='height:36px;font-size:13px;' />
      </div>
      <div class='td-setting-desc' style='line-height:1.55;padding:8px 10px;border-radius:10px;background:var(--td-surface);border:1px solid var(--td-border);'>
        建议为陪伴助手单独指定低价快速模型（如 flash / mini），对话、长期记忆压缩与主动 AI 搭话均会优先使用此处设置，并按渠道级计入「API 管理 → 额度与记录」。
      </div>`;
  }

  modalLayerEl.innerHTML = `
    <div class='td-modal td-modal-tall'>
      <div class='td-modal-head'>
        <div class='td-modal-title'>${ICONS.messageSquare} 陪伴助手</div>
        <div class='td-modal-head-actions'>
          <button type='button' class='td-icon-btn' data-action='close-modal'>${ICONS.close}</button>
        </div>
      </div>
      <div class='td-modal-body' style='gap:9px;'>
        <div class='td-comp-hero'>
          <div class='td-comp-hero-top'>
            <div style='min-width:0;flex:1;display:flex;flex-direction:column;gap:3px;'>
              <div style='display:flex;align-items:center;gap:6px;flex-wrap:wrap;'>
                <span class='td-comp-hero-name'>${escapeHtml(cfg.nickname)}</span>
                <span class='td-mode-tag ${cfg.enabled ? (cfg.mode === 'ai' ? 'ok' : 'multi') : 'is-ignored'}'>${cfg.enabled ? (cfg.mode === 'ai' ? 'AI 驱动' : '纯本地') : '已关闭'}</span>
              </div>
              <div class='td-setting-desc' style='margin:0;'>${escapeHtml(curPersona.name)} · ${escapeHtml(curPersona.desc)}</div>
            </div>
            <button type='button' class='td-switch ${cfg.enabled ? 'on' : ''}' data-action='comp-cfg-toggle' title='启用或关闭陪伴助手'></button>
          </div>
          <div class='td-pv-seg' style='width:100%;display:grid;grid-template-columns:1fr 1fr;'>
            <button type='button' class='td-pv-seg-btn ${cfg.mode === 'local' ? 'active' : ''}' data-action='comp-cfg-mode' data-mode='local'>本地模式（零消耗）</button>
            <button type='button' class='td-pv-seg-btn ${cfg.mode === 'ai' ? 'active' : ''}' data-action='comp-cfg-mode' data-mode='ai'>AI 驱动（记忆+联动）</button>
          </div>
          <div class='td-dual-btn-row'>
            <button type='button' class='td-btn sm primary' data-action='comp-open-chat'>${ICONS.messageSquare} 立即聊天</button>
            <button type='button' class='td-btn sm' data-action='comp-open-memory'>${ICONS.database} 记忆管理</button>
          </div>
        </div>

        <div class='td-source-tabs cols-3'>
          <button type='button' class='td-source-tab ${tab === 'persona' ? 'active' : ''}' data-action='comp-center-tab' data-tab='persona'>人设与台词</button>
          <button type='button' class='td-source-tab ${tab === 'interact' ? 'active' : ''}' data-action='comp-center-tab' data-tab='interact'>互动与节奏</button>
          <button type='button' class='td-source-tab ${tab === 'model' ? 'active' : ''}' data-action='comp-center-tab' data-tab='model'>模型与连接</button>
        </div>

        <div style='display:flex;flex-direction:column;gap:8px;flex:1;min-height:0;'>${tabBodyHtml}</div>
      </div>
      <div class='td-modal-foot'>
        <button type='button' class='td-btn primary' data-action='close-modal'>完成</button>
      </div>
    </div>`;
  uiCtx.syncOverlayBounds();
}

export const companionUiModule = {
  renderModal(m, modalLayerEl) {
    if (m.type === 'companionCenter') {
      renderCompanionCenterModal(m, modalLayerEl);
      return true;
    }
    return false;
  },

  renderPreview(previewLayerEl) {
    const pc = state.previewCtx;
    if (!pc || pc.type !== 'companionChat') return false;
    const cfg = getCompanionConfig();
    const mem = memoryCache || emptyMemory();
    const persona = COMPANION_PERSONAS.find((p) => p.id === cfg.personaId) || COMPANION_PERSONAS[0];

    const formatCompTime = (ts) => {
      const n = Number(ts);
      if (!n) return '';
      const d = new Date(n);
      const now = new Date();
      const pad = (v) => (v < 10 ? `0${v}` : String(v));
      const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
      if (d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate()) {
        return hm;
      }
      if (d.getFullYear() === now.getFullYear()) {
        return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${hm}`;
      }
      return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${hm}`;
    };

    const msgsHtml = mem.messages.length > 0
      ? mem.messages.map((m, idx) => {
          const timeStr = formatCompTime(m.ts);
          return `
          <div class='td-comp-msg ${m.role === 'user' ? 'is-user' : 'is-ai'}'>
            <div class='td-comp-bubble'>
              ${m.proactive ? `<div><span class='td-mode-tag multi' style='font-size:10px;padding:1px 5px;'>主动</span></div>` : ''}
              <div class='td-comp-text'>${escapeHtml(m.text)}</div>
              ${Array.isArray(m.actions) && m.actions.length > 0
                ? `<div class='td-comp-actions'>${m.actions.map((a) => `<span class='td-mode-tag ok'>✓ ${escapeHtml(a)}</span>`).join('')}</div>`
                : ''}
              ${timeStr ? `<div style='font-size:10px;line-height:1.2;opacity:0.65;text-align:${m.role === 'user' ? 'right' : 'left'};'>${escapeHtml(timeStr)}</div>` : ''}
            </div>
            <button type='button' class='td-comp-msg-del' data-action='comp-msg-del' data-idx='${idx}' title='删除此条消息'>${ICONS.trash}</button>
          </div>`;
        }).join('')
      : `<div class='td-group-empty' style='padding:24px 12px;'>我是${escapeHtml(cfg.nickname)}（${escapeHtml(persona.name)}）${cfg.mode === 'ai' ? '，可以直接问我插件怎么用、让我帮你换主题，或者随便聊聊～' : '（当前为纯本地模式，可在辅助中心切换为 AI 驱动获得记忆与自由对话）。'}</div>`;

    previewLayerEl.classList.add('is-open');
    previewLayerEl.innerHTML = `
      <div class='td-modal td-modal-tall'>
        <div class='td-modal-head'>
          <div class='td-modal-title'>${ICONS.sparkles} ${escapeHtml(cfg.nickname)} · ${cfg.mode === 'ai' ? 'AI 陪伴' : '本地陪伴'}</div>
          <div class='td-modal-head-actions'>
            <button type='button' class='td-btn xs' data-action='comp-open-memory' title='查看或压缩长期记忆'>记忆${mem.summary ? '·已存' : ''}</button>
            <button type='button' class='td-btn xs' data-action='comp-toggle-mode' title='切换纯本地 / AI 驱动模式'>${cfg.mode === 'ai' ? '切本地' : '切AI'}</button>
            <button type='button' class='td-icon-btn' data-action='close-preview'>${ICONS.close}</button>
          </div>
        </div>
        <div class='td-modal-body td-picker-body' style='gap:7px;'>
          ${cfg.mode === 'ai' ? renderCollapsibleAiApiBoxHtml(pc) : ''}
          <div class='td-comp-msgs td-scroll' data-role='comp-msgs-box'>${msgsHtml}</div>
          <div class='td-filter-bar' style='flex-wrap:nowrap;overflow-x:auto;scrollbar-width:none;'>
            ${(() => {
              const hr = new Date().getHours();
              const recentErr = Date.now() - lastApiErrorAt < 10 * 60 * 1000 && consecutiveApiErrors > 0;
              if (recentErr) {
                return `
                  <button type='button' class='td-chip sm' data-action='comp-quick' data-text='帮我打开 API 管理检查渠道'>切备用 API</button>
                  <button type='button' class='td-chip sm' data-action='comp-quick' data-text='刚刚 API 一直报错，帮我分析一下怎么办'>排查报错</button>`;
              }
              if (hr >= 23 || hr < 5) {
                return `
                  <button type='button' class='td-chip sm' data-action='comp-quick' data-text='帮我换成深色主题，保护眼睛'>切深色护眼</button>
                  <button type='button' class='td-chip sm' data-action='comp-quick' data-text='帮我打开快照中心，我拍个快照准备睡了'>拍快照收工</button>`;
              }
              return `
                <button type='button' class='td-chip sm' data-action='comp-quick' data-text='帮我设计一套独一无二的新主题和配套悬浮球样式'>设计新主题</button>
                <button type='button' class='td-chip sm' data-action='comp-quick' data-text='教我怎么用预设对比缝合'>教我用缝合</button>`;
            })()}
            <button type='button' class='td-chip sm' data-action='comp-quick' data-text='帮我打开快照中心'>快照中心</button>
            <button type='button' class='td-chip sm' data-action='comp-quick' data-text='我现在有点累了，陪我说句话'>聊会天</button>
          </div>
          <div style='display:flex;gap:6px;align-items:flex-end;flex-shrink:0;'>
            <textarea class='td-textarea' id='td-comp-input' rows='2' placeholder='${cfg.mode === 'ai' ? `和${escapeHtml(cfg.nickname)}说点什么...（Ctrl+Enter 发送）` : '输入消息或快捷指令（如：换浅色主题 / 打开快照）...'}' style='min-height:46px;height:52px;resize:none;font-family:inherit;font-size:13px;padding:8px 10px;'>${escapeHtml(pc.draft || '')}</textarea>
            <button type='button' class='td-btn ${pc.loading ? 'danger' : 'primary'}' data-action='comp-send' style='height:52px;flex-shrink:0;'>${pc.loading ? '停止 (0s)' : '发送'}</button>
          </div>
        </div>
      </div>`;
    uiCtx.syncOverlayBounds();
    const box = previewLayerEl.querySelector("[data-role='comp-msgs-box']");
    if (box) box.scrollTop = box.scrollHeight;
    return true;
  },

  renderSelectPopup(sp, selectLayerEl) {
    if (sp.type === 'companionMemory') {
      const mem = memoryCache || emptyMemory();
      const facts = Array.isArray(mem.facts) ? mem.facts : [];
      const factsHtml = facts.length > 0
        ? facts.map((f, idx) => `
            <div class='td-mgr-row' style='padding:5px 8px;flex-direction:row;align-items:center;justify-content:space-between;gap:6px;'>
              <span style='flex:1;min-width:0;font-size:12px;word-break:break-word;'>📌 ${escapeHtml(f)}</span>
              <button type='button' class='td-btn xs danger icon-only' data-action='comp-fact-del' data-idx='${idx}' title='删除记忆卡片'>${ICONS.trash}</button>
            </div>`).join('')
        : "<div class='td-setting-desc' style='padding:4px 0;'>暂无固定记忆卡片（可记下称呼、常用偏好，压缩总结时永久保留）</div>";
      selectLayerEl.innerHTML = `
        <div class='td-modal td-modal-tall'>
          <div class='td-modal-head'>
            <div class='td-modal-title'>陪伴助手 · 长期记忆与压缩</div>
            <button type='button' class='td-icon-btn' data-action='close-select-popup'>${ICONS.close}</button>
          </div>
          <div class='td-modal-body'>
            <div class='td-field' style='gap:5px;'>
              <label class='td-label'>固定记忆卡片 (${facts.length}) · 压缩时永久保留</label>
              <div style='display:flex;gap:5px;'>
                <input class='td-input' id='td-comp-fact-input' type='text' placeholder='例如：叫我阿明；不喜欢太甜的语气' style='flex:1;height:32px;font-size:12.5px;' />
                <button type='button' class='td-btn sm primary' data-action='comp-fact-add' style='height:32px;'>添加</button>
              </div>
              <div class='td-select-list td-scroll' style='max-height:110px;overflow-y:auto;'>${factsHtml}</div>
            </div>
            <div class='td-setting-desc'>长期记忆摘要会自动注入每次 AI 对话。目前短期对话共 <strong>${mem.messages.length}</strong> 条。</div>
            <div class='td-field' style='flex:1;display:flex;flex-direction:column;min-height:130px;'>
              <label class='td-label'>长期记忆摘要（可手动编辑）</label>
              <textarea class='td-textarea td-scroll' id='td-comp-mem-summary' style='flex:1;min-height:130px;font-family:inherit;font-size:13px;' placeholder='暂无长期记忆，聊天累积后可点击下方「AI 压缩记忆」自动生成...'>${escapeHtml(mem.summary || '')}</textarea>
            </div>
            <div class='td-dual-btn-row'>
              <button type='button' class='td-btn sm primary' data-action='comp-mem-compress'>${ICONS.sparkles} AI 压缩记忆</button>
              <button type='button' class='td-btn sm' data-action='comp-mem-save'>${ICONS.save} 保存摘要</button>
              <button type='button' class='td-btn sm warn' data-action='comp-mem-clear-msgs'>清空短期对话</button>
              <button type='button' class='td-btn sm danger' data-action='comp-mem-clear-all'>清空全部记忆</button>
            </div>
          </div>
          <div class='td-modal-foot'><button type='button' class='td-btn primary' data-action='close-select-popup'>完成</button></div>
        </div>`;
      uiCtx.syncOverlayBounds();
      return true;
    }

    if (sp.type === 'companionLines') {
      const cfg = getCompanionConfig();
      const rows = cfg.customLines.map((ln, idx) => `
        <div class='td-mgr-row' style='padding:7px 10px;flex-direction:row;align-items:center;justify-content:space-between;gap:8px;'>
          <span style='flex:1;min-width:0;font-size:12.5px;word-break:break-word;'>${escapeHtml(ln)}</span>
          <button type='button' class='td-btn xs danger icon-only' data-action='comp-line-del' data-idx='${idx}' title='删除'>${ICONS.trash}</button>
        </div>`).join('');
      selectLayerEl.innerHTML = `
        <div class='td-modal td-modal-sm'>
          <div class='td-modal-head'>
            <div class='td-modal-title'>自定义本地台词 (${cfg.customLines.length})</div>
            <button type='button' class='td-icon-btn' data-action='close-select-popup'>${ICONS.close}</button>
          </div>
          <div class='td-modal-body'>
            <div style='display:flex;gap:6px;'>
              <input class='td-input' id='td-comp-line-input' type='text' placeholder='添加一句互动台词...' style='flex:1;height:34px;font-size:13px;' />
              <button type='button' class='td-btn primary' data-action='comp-line-add' style='height:34px;'>添加</button>
            </div>
            <div class='td-select-list td-scroll' style='max-height:260px;overflow-y:auto;'>${rows || "<div class='td-group-empty'>暂无自定义台词，将使用内置人格台词</div>"}</div>
          </div>
          <div class='td-modal-foot'><button type='button' class='td-btn primary' data-action='close-select-popup'>完成</button></div>
        </div>`;
      uiCtx.syncOverlayBounds();
      return true;
    }
    return false;
  },

  handleClick(e, actionEl, action) {
    if (action === 'open-companion-center') {
      state.modal = { type: 'companionCenter', tab: 'persona' };
      uiCtx.renderModal();
      return true;
    }
    if (action === 'comp-center-tab' && state.modal?.type === 'companionCenter') {
      const nextTab = actionEl.getAttribute('data-tab');
      if (['persona', 'interact', 'model'].includes(nextTab)) {
        state.modal.tab = nextTab;
        uiCtx.renderModal();
      }
      return true;
    }
    if (action === 'comp-cfg-toggle') {
      const cfg = getCompanionConfig();
      const next = !cfg.enabled;
      updateCompanionConfig({ enabled: next });
      if (next) initCompanion();
      else destroyCompanion();
      if (state.modal?.type === 'companionCenter') uiCtx.renderModal();
      return true;
    }
    if (action === 'comp-cfg-mode') {
      const mode = actionEl.getAttribute('data-mode') === 'ai' ? 'ai' : 'local';
      updateCompanionConfig({ mode });
      if (state.modal?.type === 'companionCenter') uiCtx.renderModal();
      notify('success', mode === 'ai' ? '已切换为 AI 驱动陪伴模式' : '已切换为纯本地陪伴模式');
      return true;
    }
    if (action === 'comp-cfg-flag') {
      const key = actionEl.getAttribute('data-key');
      if (['greetOnOpen', 'careLongPlay', 'proactive', 'dndEnabled', 'proactiveAllowAi'].includes(key)) {
        const cfg = getCompanionConfig();
        const nextVal = !cfg[key];
        updateCompanionConfig({ [key]: nextVal });
        initCompanion();
        if (state.modal?.type === 'companionCenter') uiCtx.renderModal();
      }
      return true;
    }
    if (action === 'comp-cfg-proactive-level') {
      const raw = actionEl.getAttribute('data-level');
      const level = ['soft', 'normal', 'lively'].includes(raw) ? raw : 'normal';
      updateCompanionConfig({ proactiveLevel: level });
      initCompanion();
      if (state.modal?.type === 'companionCenter') uiCtx.renderModal();
      return true;
    }
    if (action === 'comp-cfg-test-proactive') {
      triggerProactiveCompanionNow();
      return true;
    }
    if (action === 'comp-cfg-apply-dnd') {
      const ml = uiCtx.getModalLayer();
      const sRaw = Math.max(0, Math.min(23, Math.floor(Number(ml?.querySelector('#td-comp-cfg-dnd-start')?.value) || 0)));
      const eRaw = Math.max(0, Math.min(23, Math.floor(Number(ml?.querySelector('#td-comp-cfg-dnd-end')?.value) || 0)));
      updateCompanionConfig({ dndStartHour: sRaw, dndEndHour: eRaw });
      notify('success', `已更新免打扰时段：${sRaw}:00 ~ ${eRaw}:00`);
      return true;
    }
    if (action === 'comp-cfg-save-limit') {
      const ml = uiCtx.getModalLayer();
      const val = Math.max(0, Math.min(50, Math.floor(Number(ml?.querySelector('#td-comp-cfg-proactive-limit')?.value) || 0)));
      updateCompanionConfig({ proactiveAiDailyLimit: val });
      notify('success', `已更新每日主动 AI 上限：${val === 0 ? '不限制' : `${val} 次`}`);
      return true;
    }
    if (action === 'comp-cfg-reset-persona') {
      const cfg = getCompanionConfig();
      if (cfg.personaId === 'custom') return true;
      const nextOverrides = Object.assign({}, cfg.personaOverrides || {});
      delete nextOverrides[cfg.personaId];
      updateCompanionConfig({ personaOverrides: nextOverrides });
      if (state.modal?.type === 'companionCenter') uiCtx.renderModal();
      notify('info', '已恢复该内置人格的默认设定');
      return true;
    }
    if (action === 'comp-cfg-save') {
      const ml = uiCtx.getModalLayer();
      const cfg = getCompanionConfig();
      const nick = (ml?.querySelector('#td-comp-cfg-nick')?.value || '').trim() || '小酒';
      const personaId = ml?.querySelector('#td-comp-cfg-persona')?.value || cfg.personaId;
      const promptVal = (ml?.querySelector('#td-comp-cfg-prompt')?.value ?? '').trim();
      let customPersona = cfg.customPersona;
      const personaOverrides = Object.assign({}, cfg.personaOverrides || {});
      if (personaId === 'custom') {
        customPersona = promptVal;
      } else {
        const defPrompt = (COMPANION_PERSONAS.find((p) => p.id === personaId)?.prompt || '').trim();
        if (!promptVal || promptVal === defPrompt) delete personaOverrides[personaId];
        else personaOverrides[personaId] = promptVal;
      }
      updateCompanionConfig({ nickname: nick, personaId, customPersona, personaOverrides });
      if (state.modal?.type === 'companionCenter') uiCtx.renderModal();
      notify('success', `已保存「${nick}」的人设设定`);
      return true;
    }
    if (action === 'comp-bubble-close') { hideCompanionBubble(); return true; }
    if (action === 'comp-open-chat') { openCompanionChat(); return true; }
    if (action === 'comp-cta') {
      const target = actionEl.getAttribute('data-target') || '';
      hideCompanionBubble();
      if (!state.panelOpen) uiCtx.setPanelOpen?.(true);
      setTimeout(() => {
        if (target === 'chatSnapshot') {
          state.modal = { type: 'snapshots', kind: 'chat', createMode: 'full', filter: 'current', createOpen: true, search: '', draftName: '', draftNote: '' };
          uiCtx.renderModal();
        } else if (target === 'apiRecords') {
          state.modal = { type: 'apiManager', tab: 'records', recSource: 'all', recStatus: 'all', recQuery: '', recLimit: 25 };
          uiCtx.renderModal();
        } else if (target === 'apiManager') {
          state.modal = { type: 'apiManager', tab: 'configs', recSource: 'all', recStatus: 'all', recQuery: '', recLimit: 25 };
          uiCtx.renderModal();
        } else if (target === 'storageManager') {
          state.modal = { type: 'storageManager', sec1Open: false, sec2Open: true, sec3Open: false };
          uiCtx.renderModal();
        }
      }, 40);
      return true;
    }
    if (action === 'comp-gen-theme' || action === 'comp-gen-orb') {
      state.selectPopup = null;
      uiCtx.renderSelectPopup();
      openCompanionChat();
      if (state.previewCtx?.type === 'companionChat') {
        state.previewCtx.draft = action === 'comp-gen-theme'
          ? '帮我生成一套新主题（如：雾蓝雨夜 / 樱花茶馆 / 复古暗金），配色要和谐清晰并直接应用：'
          : '帮我生成一个好看的悬浮球渐变样式并直接应用（描述想要的质感与颜色）：';
        uiCtx.renderPreviewModal();
        uiCtx.getPreviewLayer()?.querySelector('#td-comp-input')?.focus();
      }
      return true;
    }
    if (action === 'comp-open-memory') {
      ensureCompanionMemoryLoaded().then(() => {
        state.selectPopup = { type: 'companionMemory' };
        uiCtx.renderSelectPopup();
      });
      return true;
    }
    if (action === 'comp-open-lines') {
      state.selectPopup = { type: 'companionLines' };
      uiCtx.renderSelectPopup();
      return true;
    }
    if (action === 'comp-toggle-mode' && state.previewCtx?.type === 'companionChat') {
      const cfg = getCompanionConfig();
      updateCompanionConfig({ mode: cfg.mode === 'ai' ? 'local' : 'ai' });
      uiCtx.renderPreviewModal();
      return true;
    }
    if (action === 'comp-quick' && state.previewCtx?.type === 'companionChat') {
      const txt = actionEl.getAttribute('data-text') || '';
      sendCompanionMessage(txt);
      return true;
    }
    if (action === 'comp-send' && state.previewCtx?.type === 'companionChat') {
      if (state.previewCtx.loading) {
        stopCompanionGen();
        return true;
      }
      const inp = uiCtx.getPreviewLayer()?.querySelector('#td-comp-input');
      sendCompanionMessage(inp ? inp.value : state.previewCtx.draft);
      return true;
    }
    if (action === 'comp-fact-add' && state.selectPopup?.type === 'companionMemory') {
      const inp = uiCtx.getSelectLayer()?.querySelector('#td-comp-fact-input');
      const val = (inp?.value || '').trim();
      if (!val) { notify('warning', '请输入记忆卡片内容'); return true; }
      ensureCompanionMemoryLoaded().then((mem) => {
        mem.facts = Array.isArray(mem.facts) ? mem.facts : [];
        mem.facts.push(val);
        return saveCompanionMemory(mem);
      }).then(() => uiCtx.renderSelectPopup());
      return true;
    }
    if (action === 'comp-fact-del' && state.selectPopup?.type === 'companionMemory') {
      const idx = Number(actionEl.getAttribute('data-idx'));
      ensureCompanionMemoryLoaded().then((mem) => {
        mem.facts = (mem.facts || []).filter((_, i) => i !== idx);
        return saveCompanionMemory(mem);
      }).then(() => uiCtx.renderSelectPopup());
      return true;
    }
    if (action === 'comp-mem-save' && state.selectPopup?.type === 'companionMemory') {
      const val = uiCtx.getSelectLayer()?.querySelector('#td-comp-mem-summary')?.value ?? '';
      ensureCompanionMemoryLoaded().then((mem) => {
        mem.summary = val;
        return saveCompanionMemory(mem);
      }).then(() => notify('success', '已保存长期记忆摘要'));
      return true;
    }
    if (action === 'comp-mem-compress' && state.selectPopup?.type === 'companionMemory') {
      compressCompanionMemory(false)
        .then((ok) => { if (ok) uiCtx.renderSelectPopup(); })
        .catch((err) => { logError('压缩陪伴记忆失败', err); notify('error', err?.message || String(err)); });
      return true;
    }
    if (action === 'comp-mem-clear-msgs' && state.selectPopup?.type === 'companionMemory') {
      confirmBySetting('clearAndTrash', {
        title: '清空短期对话确认',
        message: '确定清空短期对话记录吗？（长期记忆摘要会保留）',
        confirmText: '确认清空',
        onConfirm: () => {
          clearCompanionMemory(false).then(() => {
            uiCtx.renderSelectPopup();
            if (state.previewCtx?.type === 'companionChat') uiCtx.renderPreviewModal();
            notify('info', '已清空短期对话');
          });
        },
      });
      return true;
    }
    if (action === 'comp-mem-clear-all' && state.selectPopup?.type === 'companionMemory') {
      confirmBySetting('clearAndTrash', {
        title: '清空全部记忆确认',
        message: '确定清空陪伴助手的全部长期摘要与对话记录吗？此操作不可撤销。',
        confirmText: '确认清空',
        onConfirm: () => {
          clearCompanionMemory(true).then(() => {
            uiCtx.renderSelectPopup();
            if (state.previewCtx?.type === 'companionChat') uiCtx.renderPreviewModal();
            notify('info', '已清空全部陪伴记忆');
          });
        },
      });
      return true;
    }
    if (action === 'comp-line-add' && state.selectPopup?.type === 'companionLines') {
      const inp = uiCtx.getSelectLayer()?.querySelector('#td-comp-line-input');
      const val = (inp?.value || '').trim();
      if (!val) { notify('warning', '请输入台词内容'); return true; }
      const cfg = getCompanionConfig();
      updateCompanionConfig({ customLines: [val, ...cfg.customLines] });
      uiCtx.renderSelectPopup();
      return true;
    }
    if (action === 'comp-msg-del' && state.previewCtx?.type === 'companionChat') {
      const idx = Number(actionEl.getAttribute('data-idx'));
      if (Number.isNaN(idx) || idx < 0) return true;
      confirmBySetting('deleteData', {
        title: '删除消息确认',
        message: '确定要删除这条陪伴对话消息吗？',
        confirmText: '确认删除',
        confirmClass: 'danger',
        onConfirm: () => {
          ensureCompanionMemoryLoaded().then((mem) => {
            if (idx >= mem.messages.length) return;
            mem.messages.splice(idx, 1);
            return saveCompanionMemory(mem);
          }).then(() => {
            if (state.previewCtx?.type === 'companionChat') uiCtx.renderPreviewModal();
          });
        },
      });
      return true;
    }
    if (action === 'comp-line-del' && state.selectPopup?.type === 'companionLines') {
      const idx = Number(actionEl.getAttribute('data-idx'));
      const cfg = getCompanionConfig();
      const next = cfg.customLines.filter((_, i) => i !== idx);
      updateCompanionConfig({ customLines: next });
      uiCtx.renderSelectPopup();
      return true;
    }
    return false;
  },

  handleInput(e) {
    if (e.target?.id === 'td-comp-input' && state.previewCtx?.type === 'companionChat') {
      state.previewCtx.draft = e.target.value;
      return true;
    }
    if (e.target?.id === 'td-comp-cfg-model' && state.modal?.type === 'companionCenter') {
      const nextModel = String(e.target.value || '').trim();
      if (compModelSaveTimer) clearTimeout(compModelSaveTimer);
      compModelSaveTimer = setTimeout(() => {
        compModelSaveTimer = null;
        if (getCompanionConfig().model !== nextModel) updateCompanionConfig({ model: nextModel });
      }, 300);
      return true;
    }
    return false;
  },

  handleChange(e) {
    const target = e.target;
    if (!target || state.modal?.type !== 'companionCenter') return false;
    if (target.id === 'td-comp-cfg-persona') {
      updateCompanionConfig({ personaId: target.value });
      uiCtx.renderModal();
      return true;
    }
    if (target.id === 'td-comp-cfg-api-target') {
      updateCompanionConfig({ apiTarget: String(target.value || '').trim() });
      return true;
    }
    if (target.id === 'td-comp-cfg-model') {
      if (compModelSaveTimer) { clearTimeout(compModelSaveTimer); compModelSaveTimer = null; }
      const nextModel = String(target.value || '').trim();
      if (getCompanionConfig().model !== nextModel) updateCompanionConfig({ model: nextModel });
      return true;
    }
    return false;
  },
};
