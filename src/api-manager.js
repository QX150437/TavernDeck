import { genId, logWarn, notify } from './utils.js';
import { setDevSecretRedactor } from './dev-tools.js';
import {
  state, saveStore, readBackendJsonFile, writeBackendJsonFile, deleteBackendJsonFile,
} from './store.js';

export const CUSTOM_API_PREFIX = 'custom:';
const API_SECRETS_FILE = 'taverndeck_api_secrets.json';
const SESSION_KEYS_STORAGE = 'TavernDeck_apiSessionKeys_v1';
const SESSION_UNLOCK_STORAGE = 'TavernDeck_apiMasterUnlock_v1';
const PBKDF2_ITERATIONS = 150000;

let memBackendKeys = {};
let memMasterKey = null;
let memEncryptedDoc = null;
let secretsLoaded = false;
let secretsLoading = null;
let secretsMetaTs = -1;
let secretsWriteChain = Promise.resolve();

function getCryptoSubtle() {
  return (typeof window !== 'undefined' && window.crypto && window.crypto.subtle) ? window.crypto.subtle : null;
}

function bytesToBase64(bytes) {
  let bin = '';
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  for (let i = 0; i < arr.length; i++) bin += String.fromCharCode(arr[i]);
  return btoa(bin);
}

function base64ToBytes(b64) {
  const bin = atob(String(b64 || ''));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function readSessionKeysMap() {
  try {
    if (typeof sessionStorage === 'undefined') return {};
    const raw = sessionStorage.getItem(SESSION_KEYS_STORAGE);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch (e) {
    return {};
  }
}

function writeSessionKeysMap(map) {
  try {
    if (typeof sessionStorage === 'undefined') return;
    if (!map || Object.keys(map).length === 0) {
      sessionStorage.removeItem(SESSION_KEYS_STORAGE);
    } else {
      sessionStorage.setItem(SESSION_KEYS_STORAGE, JSON.stringify(map));
    }
  } catch (e) {
    logWarn('写入会话 API 密钥失败', e);
  }
}

function readSessionUnlockCache() {
  try {
    if (typeof sessionStorage === 'undefined') return null;
    const raw = sessionStorage.getItem(SESSION_UNLOCK_STORAGE);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed.salt === 'string' && typeof parsed.keyB64 === 'string') {
      return parsed;
    }
  } catch (e) {}
  return null;
}

async function saveSessionUnlockCache(cryptoKey, saltB64) {
  try {
    if (typeof sessionStorage === 'undefined') return;
    const subtle = getCryptoSubtle();
    if (!subtle || !cryptoKey || !saltB64) return;
    const raw = await subtle.exportKey('raw', cryptoKey);
    sessionStorage.setItem(SESSION_UNLOCK_STORAGE, JSON.stringify({
      salt: saltB64,
      keyB64: bytesToBase64(new Uint8Array(raw)),
    }));
  } catch (e) {
    logWarn('保存会话解锁状态失败', e);
  }
}

function clearSessionUnlockCache() {
  try {
    if (typeof sessionStorage !== 'undefined') {
      sessionStorage.removeItem(SESSION_UNLOCK_STORAGE);
    }
  } catch (e) {}
}

async function deriveAesKeyFromPassword(password, saltBytes) {
  const subtle = getCryptoSubtle();
  if (!subtle) throw new Error('当前环境不支持 Web Crypto 加密接口（需 HTTPS 或 localhost）');
  const enc = new TextEncoder();
  const baseKey = await subtle.importKey(
    'raw',
    enc.encode(String(password || '')),
    { name: 'PBKDF2' },
    false,
    ['deriveKey'],
  );
  return subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt: saltBytes,
      iterations: PBKDF2_ITERATIONS,
      hash: 'SHA-256',
    },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    true,
    ['encrypt', 'decrypt'],
  );
}

async function encryptKeysPayload(keysObj, cryptoKey, saltB64) {
  const subtle = getCryptoSubtle();
  if (!subtle || !cryptoKey) throw new Error('加密密钥不可用');
  const iv = window.crypto.getRandomValues(new Uint8Array(12));
  const encoded = new TextEncoder().encode(JSON.stringify(keysObj || {}));
  const cipherBuf = await subtle.encrypt({ name: 'AES-GCM', iv }, cryptoKey, encoded);
  return {
    app: 'TavernDeck',
    type: 'api_secrets',
    version: 1,
    encrypted: true,
    kdf: 'PBKDF2-SHA256',
    iter: PBKDF2_ITERATIONS,
    salt: saltB64,
    iv: bytesToBase64(iv),
    cipher: bytesToBase64(new Uint8Array(cipherBuf)),
    updatedAt: Date.now(),
  };
}

async function decryptKeysPayload(doc, cryptoKey) {
  const subtle = getCryptoSubtle();
  if (!subtle || !cryptoKey) throw new Error('解密密钥不可用');
  const iv = base64ToBytes(doc.iv);
  const cipher = base64ToBytes(doc.cipher);
  const plainBuf = await subtle.decrypt({ name: 'AES-GCM', iv }, cryptoKey, cipher);
  const text = new TextDecoder().decode(plainBuf);
  const parsed = JSON.parse(text);
  return parsed && typeof parsed === 'object' ? parsed : {};
}

export function maskApiKey(rawKey) {
  const k = String(rawKey || '').trim();
  if (!k) return '（未填写）';
  if (k.length <= 8) return '****';
  if (k.startsWith('sk-') && k.length > 10) return `sk-****${k.slice(-4)}`;
  return `${k.slice(0, 3)}****${k.slice(-4)}`;
}

export function redactSecrets(input) {
  let text = String(input ?? '');
  if (!text) return text;
  const known = new Set();
  Object.values(memBackendKeys || {}).forEach((k) => {
    const s = String(k || '').trim();
    if (s.length >= 6) known.add(s);
  });
  Object.values(readSessionKeysMap()).forEach((k) => {
    const s = String(k || '').trim();
    if (s.length >= 6) known.add(s);
  });
  known.forEach((secret) => {
    if (text.includes(secret)) text = text.split(secret).join('[REDACTED]');
  });
  text = text.replace(/(Bearer\s+)[A-Za-z0-9\-._~+/]+=*/gi, '$1[REDACTED]');
  text = text.replace(/\bsk-[A-Za-z0-9\-_]{12,}\b/g, '[REDACTED]');
  text = text.replace(/\bAIza[0-9A-Za-z\-_]{20,}\b/g, '[REDACTED]');
  return text;
}

setDevSecretRedactor(redactSecrets);

export function getApiSecurityConfig() {
  const raw = state.store?.extensions?.apiSecurity;
  return {
    lockEnabled: !!raw?.lockEnabled,
    keepUnlockedOnReload: raw?.keepUnlockedOnReload !== false,
  };
}

function saveApiSecurityConfig(next) {
  state.store.extensions = state.store.extensions || {};
  state.store.extensions.apiSecurity = {
    lockEnabled: !!next?.lockEnabled,
    keepUnlockedOnReload: next?.keepUnlockedOnReload !== false,
  };
  saveStore(state.store, { silent: true });
}

export function getCustomApiList() {
  const raw = state.store?.extensions?.customApis;
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((x) => x && typeof x === 'object' && x.id)
    .map((x) => ({
      id: String(x.id),
      name: String(x.name || x.id),
      baseUrl: String(x.baseUrl || ''),
      model: String(x.model || ''),
      keyMask: String(x.keyMask || ''),
      keyStorage: x.keyStorage === 'session' ? 'session' : 'backend',
      createdAt: Number(x.createdAt) || 0,
      updatedAt: Number(x.updatedAt) || 0,
    }));
}

export function getCustomApiById(id) {
  const clean = String(id || '').trim();
  if (!clean) return null;
  return getCustomApiList().find((x) => x.id === clean) || null;
}

function saveCustomApiList(list) {
  state.store.extensions = state.store.extensions || {};
  state.store.extensions.customApis = list;
  saveStore(state.store);
}

export function isApiSecretsEncrypted() {
  if (secretsLoaded) {
    return !!(memEncryptedDoc?.encrypted || state.store?.extensions?.apiSecurity?.lockEnabled);
  }
  return !!(memEncryptedDoc?.encrypted || state.store?.extensions?.apiSecretsMeta?.encrypted || state.store?.extensions?.apiSecurity?.lockEnabled);
}

export function isApiSecretsLocked() {
  if (secretsLoaded) {
    return !!(memEncryptedDoc?.encrypted && !memMasterKey);
  }
  if (!memEncryptedDoc?.encrypted) {
    return !!state.store?.extensions?.apiSecretsMeta?.encrypted && !memMasterKey;
  }
  return !memMasterKey;
}

export function getApiKeyValue(apiId) {
  const id = String(apiId || '').trim();
  if (!id) return '';
  const sess = readSessionKeysMap();
  if (sess[id]) return String(sess[id]);
  if (memBackendKeys && memBackendKeys[id]) return String(memBackendKeys[id]);
  return '';
}

export async function ensureApiSecretsLoaded(force = false) {
  const meta = state.store?.extensions?.apiSecretsMeta || null;
  const curMetaTs = Number(meta?.updatedAt) || 0;
  if (!force && secretsLoaded && secretsMetaTs === curMetaTs) {
    return { locked: isApiSecretsLocked(), encrypted: isApiSecretsEncrypted() };
  }
  if (secretsLoading && !force) return secretsLoading;

  secretsLoading = (async () => {
    try {
      const doc = await readBackendJsonFile(API_SECRETS_FILE, meta?.fileName || '', { throwOnError: true });
      if (!doc || typeof doc !== 'object') {
        if (meta?.encrypted || state.store?.extensions?.apiSecurity?.lockEnabled) {
          logWarn('检测到加密密钥库元数据，但未读取到后端密钥文件，已保留锁定状态防止明文覆写（如需重建请在安全设置中重置密钥）');
          secretsLoaded = false;
          return { locked: true, encrypted: true, missing: true };
        }
        memBackendKeys = {};
        memEncryptedDoc = null;
        memMasterKey = null;
        secretsLoaded = true;
        secretsMetaTs = curMetaTs;
        return { locked: false, encrypted: false };
      }
      if (doc.encrypted && doc.salt && doc.iv && doc.cipher) {
        memEncryptedDoc = doc;
        const secCfg = getApiSecurityConfig();
        if (secCfg.keepUnlockedOnReload) {
          const cached = readSessionUnlockCache();
          const subtle = getCryptoSubtle();
          if (subtle && cached && cached.salt === doc.salt) {
            try {
              const key = await subtle.importKey(
                'raw',
                base64ToBytes(cached.keyB64),
                { name: 'AES-GCM', length: 256 },
                true,
                ['encrypt', 'decrypt'],
              );
              const decrypted = await decryptKeysPayload(doc, key);
              memMasterKey = key;
              memBackendKeys = decrypted;
              secretsLoaded = true;
              secretsMetaTs = curMetaTs;
              return { locked: false, encrypted: true };
            } catch (e) {
              clearSessionUnlockCache();
            }
          }
        }
        memMasterKey = null;
        memBackendKeys = {};
        secretsLoaded = true;
        secretsMetaTs = curMetaTs;
        return { locked: true, encrypted: true };
      }
      memEncryptedDoc = null;
      memMasterKey = null;
      memBackendKeys = doc.keys && typeof doc.keys === 'object' ? Object.assign({}, doc.keys) : {};
      secretsLoaded = true;
      secretsMetaTs = curMetaTs;
      return { locked: false, encrypted: false };
    } catch (e) {
      logWarn('读取后端 API 密钥文件失败', e);
      secretsLoaded = false;
      return { locked: isApiSecretsLocked(), encrypted: isApiSecretsEncrypted(), error: e?.message || String(e) };
    } finally {
      secretsLoading = null;
    }
  })();
  return secretsLoading;
}

async function persistBackendKeys(forceEncMode = undefined) {
  const keysCopy = Object.assign({}, memBackendKeys);
  const encMode = forceEncMode !== undefined ? !!forceEncMode : isApiSecretsEncrypted();
  if (encMode && !memMasterKey) {
    throw new Error('密钥库已锁定，请先输入主密码解锁后再保存');
  }
  const saltB64 = memEncryptedDoc?.salt || '';
  const task = secretsWriteChain.then(async () => {
    const ext = (state.store.extensions = state.store.extensions || {});
    const prevMeta = ext.apiSecretsMeta || null;
    const payload = (encMode && memMasterKey)
      ? await encryptKeysPayload(keysCopy, memMasterKey, saltB64 || bytesToBase64(window.crypto.getRandomValues(new Uint8Array(16))))
      : {
          app: 'TavernDeck',
          type: 'api_secrets',
          version: 1,
          encrypted: false,
          keys: keysCopy,
          updatedAt: Date.now(),
        };
    const res = await writeBackendJsonFile(API_SECRETS_FILE, payload, { prevFileName: prevMeta?.fileName || '' });
    memEncryptedDoc = payload.encrypted ? payload : null;
    ext.apiSecretsMeta = {
      fileName: res.fileName || API_SECRETS_FILE,
      bytes: res.bytes,
      encrypted: !!payload.encrypted,
      updatedAt: payload.updatedAt,
    };
    secretsMetaTs = payload.updatedAt;
    saveStore(state.store, { silent: true });
  });
  secretsWriteChain = task.catch((err) => {
    logWarn('写入后端 API 密钥队列异常', err);
  });
  return task;
}

export async function unlockApiSecretsWithPassword(password) {
  const pwd = String(password || '');
  if (!pwd) throw new Error('请输入主密码');
  if (!memEncryptedDoc?.encrypted) {
    await ensureApiSecretsLoaded(true);
  }
  if (!memEncryptedDoc?.encrypted) {
    throw new Error('当前未启用主密码加密');
  }
  const saltBytes = base64ToBytes(memEncryptedDoc.salt);
  const key = await deriveAesKeyFromPassword(pwd, saltBytes);
  let decrypted;
  try {
    decrypted = await decryptKeysPayload(memEncryptedDoc, key);
  } catch (e) {
    throw new Error('主密码不正确，解密失败');
  }
  memMasterKey = key;
  memBackendKeys = decrypted;
  if (getApiSecurityConfig().keepUnlockedOnReload) {
    await saveSessionUnlockCache(key, memEncryptedDoc.salt);
  } else {
    clearSessionUnlockCache();
  }
  return true;
}

export function lockApiSecretsNow() {
  memMasterKey = null;
  memBackendKeys = {};
  clearSessionUnlockCache();
}

export async function enableApiMasterPassword(password, keepUnlockedOnReload = true) {
  const pwd = String(password || '');
  if (pwd.length < 4) throw new Error('主密码至少需要 4 个字符');
  if (!getCryptoSubtle()) throw new Error('当前环境不支持 Web Crypto 加密（需 HTTPS 或 localhost）');
  await ensureApiSecretsLoaded(false);
  if (isApiSecretsLocked()) throw new Error('当前已存在主密码，请先解锁或使用修改主密码');
  const prevMasterKey = memMasterKey;
  const prevEncryptedDoc = memEncryptedDoc;
  const prevSecCfg = getApiSecurityConfig();
  const saltBytes = window.crypto.getRandomValues(new Uint8Array(16));
  const saltB64 = bytesToBase64(saltBytes);
  const key = await deriveAesKeyFromPassword(pwd, saltBytes);
  memMasterKey = key;
  memEncryptedDoc = { encrypted: true, salt: saltB64 };
  saveApiSecurityConfig({ lockEnabled: true, keepUnlockedOnReload: !!keepUnlockedOnReload });
  try {
    await persistBackendKeys();
  } catch (err) {
    memMasterKey = prevMasterKey;
    memEncryptedDoc = prevEncryptedDoc;
    saveApiSecurityConfig(prevSecCfg);
    throw err;
  }
  if (keepUnlockedOnReload) {
    await saveSessionUnlockCache(key, saltB64);
  } else {
    clearSessionUnlockCache();
  }
  return true;
}

export async function changeApiMasterPassword(oldPassword, newPassword, keepUnlockedOnReload = true) {
  const nextPwd = String(newPassword || '');
  if (nextPwd.length < 4) throw new Error('新主密码至少需要 4 个字符');
  await unlockApiSecretsWithPassword(oldPassword);
  const prevMasterKey = memMasterKey;
  const prevEncryptedDoc = memEncryptedDoc;
  const prevSecCfg = getApiSecurityConfig();
  const saltBytes = window.crypto.getRandomValues(new Uint8Array(16));
  const saltB64 = bytesToBase64(saltBytes);
  const nextKey = await deriveAesKeyFromPassword(nextPwd, saltBytes);
  memMasterKey = nextKey;
  memEncryptedDoc = { encrypted: true, salt: saltB64 };
  saveApiSecurityConfig({ lockEnabled: true, keepUnlockedOnReload: !!keepUnlockedOnReload });
  try {
    await persistBackendKeys();
  } catch (err) {
    memMasterKey = prevMasterKey;
    memEncryptedDoc = prevEncryptedDoc;
    saveApiSecurityConfig(prevSecCfg);
    throw err;
  }
  if (keepUnlockedOnReload) {
    await saveSessionUnlockCache(nextKey, saltB64);
  } else {
    clearSessionUnlockCache();
  }
  return true;
}

export async function disableApiMasterPassword(password) {
  await unlockApiSecretsWithPassword(password);
  const prevMasterKey = memMasterKey;
  const prevEncryptedDoc = memEncryptedDoc;
  const prevSecCfg = getApiSecurityConfig();
  memEncryptedDoc = null;
  memMasterKey = null;
  saveApiSecurityConfig({ lockEnabled: false, keepUnlockedOnReload: prevSecCfg.keepUnlockedOnReload });
  try {
    await persistBackendKeys(false);
  } catch (err) {
    memMasterKey = prevMasterKey;
    memEncryptedDoc = prevEncryptedDoc;
    saveApiSecurityConfig(prevSecCfg);
    throw err;
  }
  clearSessionUnlockCache();
  return true;
}

export async function setKeepUnlockedOnReload(enabled) {
  const cfg = getApiSecurityConfig();
  saveApiSecurityConfig({ lockEnabled: cfg.lockEnabled, keepUnlockedOnReload: !!enabled });
  if (!enabled) {
    clearSessionUnlockCache();
  } else if (memMasterKey && memEncryptedDoc?.salt) {
    await saveSessionUnlockCache(memMasterKey, memEncryptedDoc.salt);
  }
}

export async function resetAllApiSecrets() {
  const ext = (state.store.extensions = state.store.extensions || {});
  const prevMeta = ext.apiSecretsMeta || null;
  memBackendKeys = {};
  memMasterKey = null;
  memEncryptedDoc = null;
  clearSessionUnlockCache();
  writeSessionKeysMap({});
  await deleteBackendJsonFile(API_SECRETS_FILE, prevMeta?.fileName || '').catch(() => {});
  delete ext.apiSecretsMeta;
  saveApiSecurityConfig({ lockEnabled: false, keepUnlockedOnReload: true });
  const list = getCustomApiList().map((item) => Object.assign({}, item, { keyMask: '（未填写）' }));
  saveCustomApiList(list);
  return true;
}

export async function saveCustomApiItem({
  id = '',
  name,
  baseUrl,
  model = '',
  apiKey = '',
  keyStorage = 'backend',
  keepOldKey = false,
}) {
  const cleanName = String(name || '').trim();
  const cleanUrl = normalizeBaseUrl(baseUrl);
  if (!cleanName) throw new Error('请输入 API 名称');
  if (!cleanUrl) throw new Error('请输入 Base URL');
  if (!/^https?:\/\//i.test(cleanUrl)) throw new Error('Base URL 必须以 http:// 或 https:// 开头');

  const storageMode = keyStorage === 'session' ? 'session' : 'backend';
  await ensureApiSecretsLoaded(false);
  if (storageMode === 'backend' && !keepOldKey && isApiSecretsLocked()) {
    throw new Error('后端密钥库当前已锁定，请先解锁或切换为「仅本次会话记住」');
  }

  const list = getCustomApiList().slice();
  const targetId = id || genId();
  const existingIdx = list.findIndex((x) => x.id === targetId);
  const existing = existingIdx >= 0 ? list[existingIdx] : null;

  let nextKey = '';
  let backendDirty = false;
  const sessMap = readSessionKeysMap();
  let sessDirty = false;

  if (keepOldKey && existing) {
    if (storageMode === 'session' && existing.keyStorage !== 'session') {
      if (isApiSecretsLocked()) {
        throw new Error('后端密钥库当前已锁定，请先解锁后再将持久密钥转为仅本次会话记住');
      }
      nextKey = getApiKeyValue(targetId);
      if (nextKey) { sessMap[targetId] = nextKey; sessDirty = true; }
      if (memBackendKeys[targetId]) {
        delete memBackendKeys[targetId];
        backendDirty = true;
      }
    } else if (storageMode === 'backend' && existing.keyStorage === 'session') {
      nextKey = getApiKeyValue(targetId);
      if (isApiSecretsLocked()) throw new Error('后端密钥库已锁定，无法将临时密钥转为持久保存');
      if (nextKey) { memBackendKeys[targetId] = nextKey; backendDirty = true; }
      if (sessMap[targetId]) { delete sessMap[targetId]; sessDirty = true; }
    } else {
      nextKey = getApiKeyValue(targetId);
    }
  } else {
    nextKey = String(apiKey || '').trim();
    if (storageMode === 'session') {
      if (nextKey) sessMap[targetId] = nextKey;
      else delete sessMap[targetId];
      sessDirty = true;
      if (memBackendKeys[targetId] && !isApiSecretsLocked()) {
        delete memBackendKeys[targetId];
        backendDirty = true;
      }
    } else {
      if (nextKey) memBackendKeys[targetId] = nextKey;
      else delete memBackendKeys[targetId];
      backendDirty = true;
      if (sessMap[targetId]) {
        delete sessMap[targetId];
        sessDirty = true;
      }
    }
  }

  const prevBackendExists = Object.prototype.hasOwnProperty.call(memBackendKeys, targetId);
  const prevBackendVal = memBackendKeys[targetId];
  const prevSessMap = sessDirty ? readSessionKeysMap() : null;
  if (sessDirty) writeSessionKeysMap(sessMap);
  if (backendDirty) {
    try {
      await persistBackendKeys();
    } catch (err) {
      if (prevBackendExists) memBackendKeys[targetId] = prevBackendVal;
      else delete memBackendKeys[targetId];
      if (prevSessMap) writeSessionKeysMap(prevSessMap);
      throw err;
    }
  }

  const now = Date.now();
  const nextEntry = {
    id: targetId,
    name: cleanName,
    baseUrl: cleanUrl,
    model: String(model || '').trim(),
    keyMask: (keepOldKey && existing && !nextKey) ? existing.keyMask : maskApiKey(nextKey),
    keyStorage: storageMode,
    createdAt: existing?.createdAt || now,
    updatedAt: now,
  };
  if (existingIdx >= 0) list[existingIdx] = nextEntry;
  else list.push(nextEntry);
  saveCustomApiList(list);
  return nextEntry;
}

export async function deleteCustomApiItem(id) {
  const clean = String(id || '').trim();
  if (!clean) return false;
  await ensureApiSecretsLoaded(false);

  const sessMap = readSessionKeysMap();
  if (sessMap[clean]) {
    delete sessMap[clean];
    writeSessionKeysMap(sessMap);
  }
  let orphanBackendKey = false;
  if (memBackendKeys[clean] && !isApiSecretsLocked()) {
    delete memBackendKeys[clean];
    await persistBackendKeys();
  } else if (isApiSecretsLocked() && getCustomApiById(clean)?.keyStorage === 'backend') {
    orphanBackendKey = true;
  }
  if (orphanBackendKey) {
    notify('warning', '已删除配置项；因密钥库处于锁定状态，加密文件中的原 Key 暂未清理，解锁后不会再生效');
  }
  const list = getCustomApiList().filter((x) => x.id !== clean);
  saveCustomApiList(list);

  const aiCfg = state.store?.settings?.aiEditConfig;
  if (aiCfg && aiCfg.proxyPreset === `${CUSTOM_API_PREFIX}${clean}`) {
    aiCfg.proxyPreset = '';
    saveStore(state.store);
  }
  return true;
}

export function normalizeBaseUrl(rawUrl) {
  return String(rawUrl || '').trim().replace(/\/+$/, '');
}

export function buildChatCompletionsUrl(baseUrl) {
  const u = normalizeBaseUrl(baseUrl);
  if (!u) return '';
  if (/\/chat\/completions$/i.test(u)) return u;
  if (/\/v\d+(?:beta)?$/i.test(u) || /\/openai$/i.test(u)) return `${u}/chat/completions`;
  return `${u}/v1/chat/completions`;
}

export function buildModelsUrl(baseUrl) {
  const u = normalizeBaseUrl(baseUrl);
  if (!u) return '';
  if (/\/models$/i.test(u)) return u;
  if (/\/chat\/completions$/i.test(u)) return u.replace(/\/chat\/completions$/i, '/models');
  if (/\/v\d+(?:beta)?$/i.test(u) || /\/openai$/i.test(u)) return `${u}/models`;
  return `${u}/v1/models`;
}

export async function fetchModelsByEndpoint(baseUrl, apiKey = '') {
  const url = buildModelsUrl(baseUrl);
  if (!url) throw new Error('请先填写 Base URL');
  const headers = { Accept: 'application/json' };
  const key = String(apiKey || '').trim();
  if (key) headers.Authorization = `Bearer ${key}`;

  const res = await fetch(url, { method: 'GET', headers });
  const rawText = await res.text().catch(() => '');
  if (!res.ok) {
    throw new Error(redactSecrets(rawText || `HTTP ${res.status}`).slice(0, 300));
  }
  let parsed = null;
  try { parsed = JSON.parse(rawText); } catch (e) {
    throw new Error('模型接口返回的不是有效 JSON');
  }
  const arr = Array.isArray(parsed?.data) ? parsed.data : (Array.isArray(parsed) ? parsed : []);
  const models = Array.from(new Set(
    arr
      .map((item) => (typeof item === 'string' ? item : String(item?.id || item?.name || '').trim()))
      .filter(Boolean),
  )).sort((a, b) => a.localeCompare(b));
  return models;
}

export async function fetchCustomApiModels(apiId) {
  const api = getCustomApiById(apiId);
  if (!api) throw new Error('未找到指定的插件 API 配置');
  await ensureApiSecretsLoaded(false);
  if (api.keyStorage === 'backend' && isApiSecretsLocked()) {
    throw new Error('API 密钥库已锁定，请先前往工具箱「API 管理」解锁');
  }
  const key = getApiKeyValue(api.id);
  return fetchModelsByEndpoint(api.baseUrl, key);
}

function extractChoiceText(obj) {
  const choice = obj?.choices?.[0];
  if (!choice) return '';
  const content = choice.delta?.content ?? choice.message?.content;
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content.map((part) => (typeof part === 'string' ? part : (part?.text || ''))).join('');
  }
  return typeof choice.text === 'string' ? choice.text : '';
}

function parseSseTextToContent(rawText) {
  let content = '';
  let streamErr = '';
  let sawChunk = false;
  const lines = String(rawText || '').split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line.startsWith('data:')) continue;
    const dataStr = line.slice(5).trim();
    if (!dataStr || dataStr === '[DONE]') continue;
    try {
      const parsed = JSON.parse(dataStr);
      if (parsed?.error?.message || (typeof parsed?.error === 'string' && parsed.error)) {
        streamErr = parsed.error?.message || parsed.error;
        continue;
      }
      sawChunk = true;
      content += extractChoiceText(parsed);
    } catch (e) {}
  }
  if (!content && streamErr) {
    const err = new Error(redactSecrets(`API 流式返回错误: ${streamErr}`).slice(0, 600));
    err.rawReply = redactSecrets(rawText);
    throw err;
  }
  return { content, sawChunk };
}

export async function sendCustomApiRequest({ apiId, messages, modelOverride = '', maxTokens = 8192, signal = null }) {
  const api = getCustomApiById(apiId);
  if (!api) throw new Error('未找到指定的插件 API 配置');
  await ensureApiSecretsLoaded(false);
  if (api.keyStorage === 'backend' && isApiSecretsLocked()) {
    throw new Error('API 密钥库已锁定，请先输入主密码解锁');
  }
  const key = getApiKeyValue(api.id);
  const url = buildChatCompletionsUrl(api.baseUrl);
  if (!url) throw new Error('该 API 配置缺少有效的 Base URL');
  const model = String(modelOverride || api.model || '').trim();
  if (!model) throw new Error(`API「${api.name}」未设置默认模型，请先拉取或指定模型`);

  const headers = {
    'Content-Type': 'application/json',
    Accept: 'text/event-stream, application/json',
  };
  if (key) headers.Authorization = `Bearer ${key}`;

  const startedAt = Date.now();
  let res;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers,
      _tdPluginManaged: true,
      ...(signal ? { signal } : {}),
      body: JSON.stringify({
        model,
        messages: Array.isArray(messages) ? messages : [],
        max_tokens: Number(maxTokens) || 8192,
        stream: true,
      }),
    });
  } catch (err) {
    if (err?.isAiAborted || err?.name === 'AbortError' || signal?.aborted) throw err;
    const elapsedSec = Math.max(0, Math.round((Date.now() - startedAt) / 1000));
    const hint = elapsedSec >= 30
      ? `连接在 ${elapsedSec}s 后中断（可能是网关/反代超时或网络波动）`
      : `请求在 ${elapsedSec}s 内失败（可能是跨域 CORS 拦截、HTTPS/HTTP 混合内容或接口地址不可达）`;
    const wrapped = new Error(redactSecrets(`网络请求失败：${err?.message || err}。${hint}`));
    wrapped.cause = err;
    throw wrapped;
  }

  if (!res.ok) {
    const rawText = await res.text().catch(() => '');
    let errMsg = rawText || `HTTP ${res.status}`;
    try {
      const errJson = JSON.parse(rawText);
      errMsg = errJson?.error?.message || errJson?.message || errMsg;
    } catch (e) {}
    const err = new Error(redactSecrets(`API 请求失败 (${res.status}): ${errMsg}`).slice(0, 600));
    err.rawReply = redactSecrets(rawText);
    throw err;
  }

  const contentType = String(res.headers?.get?.('content-type') || '').toLowerCase();
  if (contentType.includes('text/event-stream') && res.body && typeof res.body.getReader === 'function') {
    const reader = res.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let buffer = '';
    let content = '';
    let rawDump = '';
    let streamErr = '';
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        const chunkText = decoder.decode(value, { stream: true });
        rawDump += chunkText;
        buffer += chunkText;
        const parts = buffer.split(/\r?\n/);
        buffer = parts.pop() || '';
        for (let i = 0; i < parts.length; i++) {
          const line = parts[i].trim();
          if (!line.startsWith('data:')) continue;
          const dataStr = line.slice(5).trim();
          if (!dataStr || dataStr === '[DONE]') continue;
          try {
            const parsed = JSON.parse(dataStr);
            if (parsed?.error?.message || (typeof parsed?.error === 'string' && parsed.error)) {
              streamErr = parsed.error?.message || parsed.error;
              continue;
            }
            content += extractChoiceText(parsed);
          } catch (e) {}
        }
      }
      const tail = decoder.decode();
      if (tail) {
        rawDump += tail;
        buffer += tail;
      }
      const lastLine = buffer.trim();
      if (lastLine.startsWith('data:')) {
        const dataStr = lastLine.slice(5).trim();
        if (dataStr && dataStr !== '[DONE]') {
          try {
            const parsed = JSON.parse(dataStr);
            if (parsed?.error?.message || (typeof parsed?.error === 'string' && parsed.error)) {
              streamErr = parsed.error?.message || parsed.error;
            } else {
              content += extractChoiceText(parsed);
            }
          } catch (e) {}
        }
      }
    } catch (err) {
      if (err?.isAiAborted || err?.name === 'AbortError' || signal?.aborted) throw err;
      const elapsedSec = Math.max(0, Math.round((Date.now() - startedAt) / 1000));
      const wrapped = new Error(redactSecrets(`流式接收在 ${elapsedSec}s 后中断：${err?.message || err}`));
      if (content || rawDump) wrapped.rawReply = redactSecrets(content || rawDump);
      throw wrapped;
    }
    if (!content && streamErr) {
      const err = new Error(redactSecrets(`API 流式返回错误: ${streamErr}`).slice(0, 600));
      err.rawReply = redactSecrets(rawDump);
      throw err;
    }
    return content;
  }

  const rawText = await res.text().catch(() => '');
  if (/^\s*data:/m.test(rawText)) {
    const sse = parseSseTextToContent(rawText);
    if (sse.sawChunk || sse.content) return sse.content;
  }
  let parsed = null;
  try { parsed = JSON.parse(rawText); } catch (e) {
    const err = new Error('API 返回内容不是有效 JSON');
    err.rawReply = redactSecrets(rawText);
    throw err;
  }
  return extractChoiceText(parsed);
}
