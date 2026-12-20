import { STORAGE_KEY, genId, hasTH, callTH, getTTStore, logWarn } from './utils.js';
import {
  SNAPSHOT_PAYLOADS_STORAGE_KEY,
  getUtf8ByteLength, jsonToBlob, utf8ToBase64, makeTTStoreRef,
  normalizeBackendFileName, readAllSnapshotPayloads,
  deleteBackendFileByName, readBackendLogJson,
} from './storage-backend.js';

export const MERGE_DRAFTS_STORAGE_KEY = 'TavernDeck_mergeDrafts_v1';
export const EDIT_DRAFTS_STORAGE_KEY = 'TavernDeck_editDrafts_v1';
const LS_TRASH_FILE = 'taverndeck_ls_trash.json';
const MAX_LS_TRASH_BATCHES = 15;

let diagCtx = {
  getStore: () => null,
  saveStore: () => {},
  onKeyRestored: () => {},
  onKeyDeleted: () => {},
};

export function configureStorageDiag(ctx) {
  if (ctx && typeof ctx === 'object') {
    diagCtx = Object.assign({}, diagCtx, ctx);
  }
}

function inspectLocalStorageValueHint(key, val) {
  const raw = String(val || '');
  const trimmed = raw.trim();
  if (!trimmed) {
    return {
      category: 'cache',
      categoryLabel: '缓存/临时',
      safety: 'safe',
      friendlyName: `空值记录 (${key})`,
      description: '存储内容为空字符串，可安全清理。',
    };
  }
  if (trimmed === 'true' || trimmed === 'false') {
    return {
      category: 'ext',
      categoryLabel: '其他扩展',
      safety: 'caution',
      friendlyName: key,
      description: `布尔开关状态标记（当前值：${trimmed}），可能属于某个扩展或界面选项。`,
    };
  }
  if (/^-?\d+(?:\.\d+)?$/.test(trimmed)) {
    return {
      category: 'ext',
      categoryLabel: '其他扩展',
      safety: 'caution',
      friendlyName: key,
      description: `数值状态记录（当前值：${trimmed}），可能属于某个扩展、计数或界面尺寸参数。`,
    };
  }
  if ((trimmed.startsWith('{') || trimmed.startsWith('[')) && trimmed.length <= 200000) {
    try {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed)) {
        return {
          category: 'ext',
          categoryLabel: '其他扩展',
          safety: 'caution',
          friendlyName: key,
          description: `JSON 列表数据（共 ${parsed.length} 项），建议点「预览」确认来源后再决定是否清理。`,
        };
      }
      if (parsed && typeof parsed === 'object') {
        const keys = Object.keys(parsed);
        const keySet = new Set(keys);
        if (keySet.has('stat_data') || keySet.has('initialized_lorebooks')) {
          return {
            category: 'th',
            categoryLabel: '酒馆助手',
            safety: 'caution',
            friendlyName: `MVU 变量数据 (${key})`,
            description: '检测到 stat_data / initialized_lorebooks 结构，属于 MVU 变量框架数据或缓存。',
          };
        }
        if (keySet.has('prompts') || (keySet.has('temperature') && keySet.has('max_context'))) {
          return {
            category: 'st',
            categoryLabel: '酒馆核心',
            safety: 'caution',
            friendlyName: `预设数据缓存 (${key})`,
            description: '检测到预设提示词或生成参数结构，可能为酒馆预设本地备份或草稿。',
          };
        }
        if (keySet.has('entries') && (keySet.has('scan_depth') || keySet.has('name'))) {
          return {
            category: 'st',
            categoryLabel: '酒馆核心',
            safety: 'caution',
            friendlyName: `世界书数据缓存 (${key})`,
            description: '检测到世界书条目结构，可能为世界书本地缓存或草稿。',
          };
        }
        const posKeys = ['x', 'y', 'left', 'top', 'width', 'height', 'collapsed', 'open'];
        if (keys.length > 0 && keys.length <= 8 && keys.every((k) => posKeys.includes(k))) {
          return {
            category: 'cache',
            categoryLabel: '缓存/临时',
            safety: 'safe',
            friendlyName: `窗口位置/尺寸 (${key})`,
            description: '记录某个悬浮窗或面板的坐标、尺寸与折叠状态，清除后通常仅恢复默认布局。',
          };
        }
        const previewKeys = keys.slice(0, 4).join('、');
        return {
          category: 'ext',
          categoryLabel: '其他扩展',
          safety: 'caution',
          friendlyName: key,
          description: keys.length > 0
            ? `JSON 配置对象（含 ${previewKeys}${keys.length > 4 ? ' 等' : ''} 共 ${keys.length} 个字段），可点「预览」查看详情。`
            : '空 JSON 对象（{}），可点「预览」确认后清理。',
        };
      }
    } catch (e) {}
  }
  return {
    category: 'ext',
    categoryLabel: '其他扩展',
    safety: 'caution',
    friendlyName: key,
    description: `其他扩展或网页存储的文本数据（${raw.length} 字符），建议点「预览」确认归属后再清理。`,
  };
}

function classifyLocalStorageEntry(key, val, snapIds) {
  if (key === MERGE_DRAFTS_STORAGE_KEY) {
    return {
      isTd: true,
      safety: 'safe',
      category: 'td',
      categoryLabel: '本插件',
      friendlyName: 'TavernDeck 对比缝合草稿',
      description: '未保存的预设/世界书对比缝合临时进度，清除后不影响已保存的预设和世界书。',
    };
  }
  if (key === EDIT_DRAFTS_STORAGE_KEY) {
    return {
      isTd: true,
      safety: 'safe',
      category: 'td',
      categoryLabel: '本插件',
      friendlyName: 'TavernDeck 内容编辑草稿',
      description: '未保存的预设/世界书/条目正文编辑草稿，防止意外刷新丢失，可安全清理。',
    };
  }
  if (key === SNAPSHOT_PAYLOADS_STORAGE_KEY) {
    const map = readAllSnapshotPayloads();
    const mapKeys = Object.keys(map);
    const allOrphans = mapKeys.length === 0 || mapKeys.every((id) => !snapIds.has(id));
    return {
      isTd: true,
      safety: allOrphans ? 'safe' : 'caution',
      category: 'td',
      categoryLabel: '本插件',
      friendlyName: 'TavernDeck 旧版快照载荷',
      description: allOrphans
        ? '仅包含未关联任何快照的孤儿遗留数据，可安全清除释放配额。'
        : '旧版浏览器本地完整快照数据，建议优先点击「迁至后端」，或确认无需保留后再清除。',
    };
  }
  if (/^taverndeck/i.test(key)) {
    return {
      isTd: true,
      safety: 'caution',
      category: 'td',
      categoryLabel: '本插件',
      friendlyName: `TavernDeck 数据 (${key})`,
      description: '本插件关联的本地存储数据。',
    };
  }

  if (/(?:tavern[-_]?helper|js[-_]?slash[-_]?runner|^jsr[-_.]|^th[-_.])/i.test(key)) {
    const isCache = /log|cache|temp|tmp|debug|history/i.test(key);
    const isAudio = /audio|bgm|ambient/i.test(key);
    return {
      isTd: false,
      safety: isCache ? 'safe' : 'caution',
      category: 'th',
      categoryLabel: '酒馆助手',
      friendlyName: isCache ? '酒馆助手缓存/日志' : (isAudio ? '酒馆助手音频设置' : '酒馆助手配置/状态'),
      description: isCache
        ? '酒馆助手 (TavernHelper) 产生的临时缓存或调试日志，可安全清理。'
        : (isAudio
          ? '酒馆助手背景音乐 (BGM) / 音效播放列表或音量设置。'
          : '酒馆助手 (TavernHelper / JS-Slash-Runner) 的本地配置或脚本运行状态。'),
    };
  }
  if (/(?:ejs[-_]?template|st[-_]?prompt[-_]?template|prompt[-_]?template)/i.test(key)) {
    const isCache = /cache|compile/i.test(key);
    return {
      isTd: false,
      safety: isCache ? 'safe' : 'caution',
      category: 'th',
      categoryLabel: '酒馆助手',
      friendlyName: isCache ? '提示词模板编译缓存' : '提示词模板语法配置',
      description: isCache
        ? 'ST-Prompt-Template (EJS) 的模板编译缓存，清除后会自动重建。'
        : 'ST-Prompt-Template (EJS) 插件的功能开关或编译设置。',
    };
  }
  if (/(?:^mvu[-_.]|mag[-_]?var[-_]?update)/i.test(key)) {
    const isCache = /cache|temp|draft/i.test(key);
    return {
      isTd: false,
      safety: isCache ? 'safe' : 'caution',
      category: 'th',
      categoryLabel: '酒馆助手',
      friendlyName: 'MVU 变量框架本地数据',
      description: 'MagVarUpdate (MVU) 变量框架的本地状态或缓存记录。',
    };
  }

  if (/^(?:account|st[-_]?account|user[-_]?account|csrf|session|auth[-_]?token)/i.test(key) || /accountstorage/i.test(key)) {
    return {
      isTd: false,
      safety: 'caution',
      category: 'st',
      categoryLabel: '酒馆核心',
      friendlyName: '酒馆账号/会话状态',
      description: 'SillyTavern 登录账号或会话标识（accountStorage），清除后可能需要重新选择用户或登录。',
    };
  }
  if (/movingui|movable[-_]?panels?|nav[-_]?bar|top[-_]?settings|drawer[-_]?state|panel[-_]?(?:pos|size|rect|state)|sidebar|left[-_]?nav|right[-_]?nav/i.test(key)) {
    return {
      isTd: false,
      safety: 'safe',
      category: 'st',
      categoryLabel: '酒馆核心',
      friendlyName: '酒馆界面布局与面板位置',
      description: '记录酒馆可移动面板、侧边栏或抽屉的展开/位置状态，清除后仅恢复默认窗口布局。',
    };
  }
  if (/^(?:st[-_.]|sillytavern[-_.])?(?:theme|custom[-_]?css|css[-_]?var|background|bg[-_]|font[-_]|ui[-_]?theme|blur|opacity)/i.test(key) || /^power_user/i.test(key)) {
    return {
      isTd: false,
      safety: 'caution',
      category: 'st',
      categoryLabel: '酒馆核心',
      friendlyName: '酒馆外观与主题设置',
      description: 'SillyTavern 的界面主题、字体、背景或视觉外观本地设置。',
    };
  }
  if (/^(?:language|locale|i18next|st[-_]?lang)/i.test(key)) {
    return {
      isTd: false,
      safety: 'caution',
      category: 'st',
      categoryLabel: '酒馆核心',
      friendlyName: '酒馆界面语言设置',
      description: '记录当前选择的界面语言或 i18n 本地化翻译缓存，清除后将恢复默认语言。',
    };
  }
  if (/^(?:selected[-_]|last[-_]?(?:char|chat|group|preset)|active[-_]?(?:char|preset)|character[-_]?sort|character[-_]?filter|world[-_]?info|worldinfo|chat[-_]?completion|text[-_]?completion|oai[-_]|kobold|novelai|openai|claude|anthropic|google|makersuite|openrouter|deepseek|proxy[-_]|connection[-_]?profile|sillytavern|st[-_.])/i.test(key)) {
    const isUiState = /(?:sort|filter|scroll|collapsed|expanded|last[-_]|selected[-_])/i.test(key);
    return {
      isTd: false,
      safety: isUiState ? 'safe' : 'caution',
      category: 'st',
      categoryLabel: '酒馆核心',
      friendlyName: isUiState ? '酒馆列表排序/选中状态' : '酒馆核心配置状态',
      description: isUiState
        ? '记录酒馆角色/聊天/世界书的排序、筛选或最近选中项，清除后仅恢复默认视图。'
        : 'SillyTavern 原生功能的本地配置或连接状态记录。',
    };
  }

  if (/eruda|vconsole/i.test(key)) {
    return {
      isTd: false,
      safety: 'safe',
      category: 'ext',
      categoryLabel: '其他扩展',
      friendlyName: '移动端调试控制台 (Eruda/vConsole)',
      description: '移动端网页调试工具的面板位置与开关状态，可安全清理。',
    };
  }
  if (/codemirror|monaco|ace[-_]?editor/i.test(key)) {
    return {
      isTd: false,
      safety: 'safe',
      category: 'ext',
      categoryLabel: '其他扩展',
      friendlyName: '代码编辑器本地状态',
      description: '网页代码编辑器记录的光标、折叠或历史状态，可安全清理。',
    };
  }
  if (/^(?:qr[-_.]|quick[-_]?reply)/i.test(key)) {
    return {
      isTd: false,
      safety: 'caution',
      category: 'ext',
      categoryLabel: '其他扩展',
      friendlyName: '快速回复 (Quick Reply) 状态',
      description: '酒馆快速回复扩展的本地配置或按钮栏状态。',
    };
  }
  if (/(?:tts|sovits|vits|silero|elevenlabs|edge[-_]?tts)/i.test(key)) {
    return {
      isTd: false,
      safety: 'caution',
      category: 'ext',
      categoryLabel: '其他扩展',
      friendlyName: '语音合成 (TTS) 扩展设置',
      description: '语音合成扩展的音色、语速或接口本地配置。',
    };
  }
  if (/(?:memory|summary|vector|rag|embedding|chromadb|vectra)/i.test(key)) {
    const isCache = /cache|index|embed/i.test(key);
    return {
      isTd: false,
      safety: isCache ? 'safe' : 'caution',
      category: 'ext',
      categoryLabel: '其他扩展',
      friendlyName: isCache ? '记忆/向量索引缓存' : '记忆/总结扩展配置',
      description: isCache
        ? '记忆增强或向量检索扩展的本地缓存数据，清除后通常可重新生成。'
        : '记忆增强、聊天总结或向量检索扩展的本地设置。',
    };
  }
  if (/(?:^sd[-_.]|stable[-_]?diffusion|comfy|expression|sprite|live2d|vrm)/i.test(key)) {
    return {
      isTd: false,
      safety: 'caution',
      category: 'ext',
      categoryLabel: '其他扩展',
      friendlyName: '立绘/生图扩展配置',
      description: '角色立绘、Live2D 或 AI 生图扩展的本地配置或位置状态。',
    };
  }
  if (/(?:translate|immersive|bing[-_]?trans|deepl)/i.test(key)) {
    const isCache = /cache/i.test(key);
    return {
      isTd: false,
      safety: isCache ? 'safe' : 'caution',
      category: 'ext',
      categoryLabel: '其他扩展',
      friendlyName: isCache ? '翻译扩展译文缓存' : '翻译扩展本地配置',
      description: isCache
        ? '聊天翻译扩展缓存的译文数据，清除后可重新翻译。'
        : '聊天翻译扩展的本地接口或偏好设置。',
    };
  }

  if (/(?:^|[_\-.])(cache|temp|tmp|log|logs|history|draft|drafts|backup|debug|toast|scroll|recent|search|telemetry|analytics|collapsed|expanded)(?:$|[_\-.])/i.test(key)
    || /cache|temp|draft|history/i.test(key)) {
    return {
      isTd: false,
      safety: 'safe',
      category: 'cache',
      categoryLabel: '缓存/临时',
      friendlyName: key,
      description: '疑似缓存、折叠状态、历史记录或临时状态数据，清除后通常会自动重建，可安全释放空间。',
    };
  }

  return Object.assign({ isTd: false }, inspectLocalStorageValueHint(key, val));
}

export function getLocalStorageEntriesDiagnostics() {
  const quotaEstimateBytes = 5 * 1024 * 1024;
  const items = [];
  let totalBytes = 0;
  let tdBytes = 0;
  let safeBytes = 0;
  let safeCount = 0;
  let cautionCount = 0;
  let tdCount = 0;

  try {
    if (typeof localStorage !== 'undefined') {
      const store = diagCtx.getStore();
      const snapIds = new Set((store?.snapshots || []).map((s) => s.id));
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (!key) continue;
        const val = localStorage.getItem(key) || '';
        const bytes = getUtf8ByteLength(key) + getUtf8ByteLength(val);
        totalBytes += bytes;

        const info = classifyLocalStorageEntry(key, val, snapIds);
        if (info.isTd) {
          tdBytes += bytes;
          tdCount++;
        }
        if (info.safety === 'safe') {
          safeBytes += bytes;
          safeCount++;
        } else {
          cautionCount++;
        }

        items.push({
          key,
          friendlyName: info.friendlyName,
          description: info.description,
          safety: info.safety,
          category: info.category,
          categoryLabel: info.categoryLabel,
          isTd: info.isTd,
          bytes,
        });
      }
    }
  } catch (e) {
    logWarn('读取 localStorage 诊断列表失败', e);
  }

  items.sort((a, b) => b.bytes - a.bytes);
  return {
    quotaEstimateBytes,
    totalBytes,
    tdBytes,
    otherBytes: Math.max(0, totalBytes - tdBytes),
    safeBytes,
    safeCount,
    cautionCount,
    tdCount,
    items,
  };
}

export function getLocalStorageItemPreview(key, maxLen = 8000) {
  try {
    if (typeof localStorage === 'undefined' || !key) return { exists: false, text: '', truncated: false, totalChars: 0, bytes: 0 };
    const raw = localStorage.getItem(key);
    if (raw === null) return { exists: false, text: '', truncated: false, totalChars: 0, bytes: 0 };
    const bytes = getUtf8ByteLength(key) + getUtf8ByteLength(raw);
    const truncated = raw.length > maxLen;
    return {
      exists: true,
      text: truncated ? raw.slice(0, maxLen) : raw,
      truncated,
      totalChars: raw.length,
      bytes,
    };
  } catch (e) {
    return { exists: false, text: '', truncated: false, totalChars: 0, bytes: 0 };
  }
}

let lsRecycleBin = [];
let lsTrashLoadedFromBackend = false;

function syncLsTrashToBackend() {
  const ttStore = getTTStore();
  if (!hasTH('uploadTavernFile') && !ttStore) return Promise.resolve();
  const store = diagCtx.getStore();
  try {
    if (lsRecycleBin.length === 0) {
      const prevFile = store?.extensions?.lsTrashMeta?.fileName;
      if (store?.extensions?.lsTrashMeta) {
        delete store.extensions.lsTrashMeta;
        diagCtx.saveStore(store, { silent: true });
      }
      if (prevFile) return deleteBackendFileByName(prevFile, { silent: true });
      return Promise.resolve();
    }
    const jsonStr = JSON.stringify({ app: 'TavernDeck', updatedAt: Date.now(), batches: lsRecycleBin });
    const bytes = getUtf8ByteLength(jsonStr);
    const prevFile = store?.extensions?.lsTrashMeta?.fileName || '';
    const uploadTask = ttStore
      ? ttStore.setBlob({ namespace: STORAGE_KEY, table: 'trash', key: LS_TRASH_FILE, data: jsonToBlob(jsonStr) })
          .then(() => makeTTStoreRef('trash', LS_TRASH_FILE))
      : callTH('uploadTavernFile', LS_TRASH_FILE, utf8ToBase64(jsonStr));
    return uploadTask.then((actualName) => {
      const fileName = normalizeBackendFileName(actualName) || LS_TRASH_FILE;
      if (prevFile && prevFile !== fileName) {
        deleteBackendFileByName(prevFile, { silent: true });
      }
      if (store) {
        store.extensions = store.extensions || {};
        store.extensions.lsTrashMeta = { fileName, bytes, updatedAt: Date.now() };
        diagCtx.saveStore(store, { silent: true });
      }
    }).catch((err) => {
      logWarn('同步 localStorage 回收站到后端失败', err);
    });
  } catch (e) {
    return Promise.resolve();
  }
}

export async function loadLsTrashFromBackendIfNeeded() {
  if (lsTrashLoadedFromBackend) return lsRecycleBin;
  lsTrashLoadedFromBackend = true;
  const store = diagCtx.getStore();
  const metaFile = store?.extensions?.lsTrashMeta?.fileName;
  const ttStore = getTTStore();
  if (!metaFile && !hasTH('getTavernFile') && !ttStore) return lsRecycleBin;
  try {
    const doc = await readBackendLogJson([metaFile, ttStore ? makeTTStoreRef('trash', LS_TRASH_FILE) : '', LS_TRASH_FILE]);
    if (doc && Array.isArray(doc.batches) && lsRecycleBin.length === 0) {
      lsRecycleBin = doc.batches.slice(0, MAX_LS_TRASH_BATCHES);
    }
  } catch (e) {}
  return lsRecycleBin;
}

export function getLsTrashBatches() {
  return lsRecycleBin.slice();
}

export function getLsTrashTotalCount() {
  return lsRecycleBin.reduce((sum, b) => sum + (Array.isArray(b.entries) ? b.entries.length : 0), 0);
}

function recordLsTrashBatch(entries, label) {
  if (!Array.isArray(entries) || entries.length === 0) return;
  const totalBytes = entries.reduce((sum, it) => sum + (it.bytes || 0), 0);
  lsRecycleBin.unshift({
    id: genId(),
    deletedAt: Date.now(),
    label: label || `清理 ${entries.length} 项`,
    totalBytes,
    entries,
  });
  if (lsRecycleBin.length > MAX_LS_TRASH_BATCHES) {
    lsRecycleBin.length = MAX_LS_TRASH_BATCHES;
  }
  lsTrashLoadedFromBackend = true;
  syncLsTrashToBackend();
}

export function restoreLsTrashItem(batchId, key) {
  const batch = lsRecycleBin.find((b) => b.id === batchId);
  if (!batch) return { ok: false, error: '未找到该回收站批次' };
  const idx = (batch.entries || []).findIndex((e) => e.key === key);
  if (idx < 0) return { ok: false, error: '未找到该条目' };
  const ent = batch.entries[idx];
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(ent.key, ent.value);
    }
  } catch (e) {
    return { ok: false, error: '浏览器本地存储空间不足，无法恢复该项，请先清理其他项目' };
  }
  diagCtx.onKeyRestored(ent.key);
  batch.entries.splice(idx, 1);
  if (batch.entries.length === 0) {
    lsRecycleBin = lsRecycleBin.filter((b) => b.id !== batchId);
  } else {
    batch.totalBytes = batch.entries.reduce((s, x) => s + (x.bytes || 0), 0);
  }
  syncLsTrashToBackend();
  return { ok: true, restoredCount: 1, key: ent.key, friendlyName: ent.friendlyName || ent.key };
}

export function restoreLsTrashBatch(batchId) {
  const batch = lsRecycleBin.find((b) => b.id === batchId);
  if (!batch) return { ok: false, restoredCount: 0, error: '未找到该回收站批次' };
  let restoredCount = 0;
  const kept = [];
  let lastErr = '';
  (batch.entries || []).forEach((ent) => {
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(ent.key, ent.value);
      }
      diagCtx.onKeyRestored(ent.key);
      restoredCount++;
    } catch (e) {
      lastErr = '浏览器本地存储空间不足，部分条目未能恢复';
      kept.push(ent);
    }
  });
  if (kept.length === 0) {
    lsRecycleBin = lsRecycleBin.filter((b) => b.id !== batchId);
  } else {
    batch.entries = kept;
    batch.totalBytes = kept.reduce((s, x) => s + (x.bytes || 0), 0);
  }
  if (restoredCount > 0) syncLsTrashToBackend();
  return { ok: restoredCount > 0, restoredCount, error: lastErr };
}

export function deleteLsTrashBatch(batchId) {
  const prevLen = lsRecycleBin.length;
  lsRecycleBin = lsRecycleBin.filter((b) => b.id !== batchId);
  if (lsRecycleBin.length !== prevLen) syncLsTrashToBackend();
}

export function clearLsTrash() {
  lsRecycleBin = [];
  lsTrashLoadedFromBackend = true;
  syncLsTrashToBackend();
}

export function deleteLocalStorageKey(key, opts = {}) {
  if (typeof localStorage === 'undefined' || !key) return 0;
  const raw = localStorage.getItem(key);
  if (raw === null) return 0;
  const bytes = getUtf8ByteLength(key) + getUtf8ByteLength(raw);

  if (!opts.skipTrash) {
    const store = diagCtx.getStore();
    const snapIds = new Set((store?.snapshots || []).map((s) => s.id));
    const info = classifyLocalStorageEntry(key, raw, snapIds);
    recordLsTrashBatch([{
      key,
      value: raw,
      bytes,
      friendlyName: info.friendlyName,
      categoryLabel: info.categoryLabel,
    }], `清除「${info.friendlyName}」`);
  }

  localStorage.removeItem(key);
  diagCtx.onKeyDeleted(key);
  return bytes;
}

export function cleanSafeLocalStorageKeys(keys) {
  const list = Array.isArray(keys) ? keys : [];
  const store = diagCtx.getStore();
  const snapIds = new Set((store?.snapshots || []).map((s) => s.id));
  const trashEntries = [];
  list.forEach((k) => {
    if (typeof localStorage === 'undefined' || !k) return;
    const raw = localStorage.getItem(k);
    if (raw === null) return;
    const bytes = getUtf8ByteLength(k) + getUtf8ByteLength(raw);
    const info = classifyLocalStorageEntry(k, raw, snapIds);
    trashEntries.push({
      key: k,
      value: raw,
      bytes,
      friendlyName: info.friendlyName,
      categoryLabel: info.categoryLabel,
    });
  });
  if (trashEntries.length > 0) {
    recordLsTrashBatch(trashEntries, `一键清理建议项 (${trashEntries.length} 项)`);
  }

  let count = 0;
  let freedBytes = 0;
  list.forEach((k) => {
    const freed = deleteLocalStorageKey(k, { skipTrash: true });
    if (freed > 0) {
      count++;
      freedBytes += freed;
    }
  });
  return { count, freedBytes };
}
