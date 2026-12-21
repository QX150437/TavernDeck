import { escapeHtml, getST, hasTH, callTH, logWarn } from './utils.js';
import { getAvailableApiTargets, normalizeApiTargetValue, buildCurrentApiOverride } from './ai-preset-edit.js';

export const NATIVE_SECRET_SLOTS = [
  { key: 'api_key_openai', label: 'OpenAI API Key' },
  { key: 'api_key_claude', label: 'Claude (Anthropic) API Key' },
  { key: 'api_key_makersuite', label: 'Google AI Studio (Gemini) Key' },
  { key: 'api_key_deepseek', label: 'DeepSeek API Key' },
  { key: 'api_key_openrouter', label: 'OpenRouter API Key' },
  { key: 'api_key_xai', label: 'xAI (Grok) API Key' },
  { key: 'api_key_mistralai', label: 'Mistral AI API Key' },
  { key: 'api_key_groq', label: 'Groq API Key' },
  { key: 'api_key_cohere', label: 'Cohere API Key' },
  { key: 'api_key_perplexity', label: 'Perplexity API Key' },
  { key: 'api_key_aimlapi', label: 'AI/ML API Key' },
  { key: 'api_key_custom', label: '自定义 (Custom OpenAI 兼容) Key' },
];

export function getActiveConnectionProfileId() {
  const st = getST();
  const fromSettings = st?.extensionSettings?.connectionManager?.selectedProfile;
  if (typeof fromSettings === 'string' && fromSettings && fromSettings.toLowerCase() !== 'none') {
    return fromSettings;
  }
  if (typeof document !== 'undefined') {
    const sel = document.getElementById('connection_profiles');
    const val = String(sel?.value || '').trim();
    if (val && val.toLowerCase() !== 'none' && val !== '<None>') return val;
  }
  return '';
}

export function getActiveProxyPresetName() {
  const st = getST();
  const fromSettings = String(st?.chatCompletionSettings?.proxy_preset || '').trim();
  if (fromSettings && fromSettings.toLowerCase() !== 'none') return fromSettings;
  if (typeof document !== 'undefined') {
    const sel = document.getElementById('proxies_preset') || document.getElementById('openai_proxy_preset');
    const val = String(sel?.value || '').trim();
    if (val && val.toLowerCase() !== 'none') return val;
  }
  return '';
}

export function getConnectionProfilesSafe() {
  const { profiles } = getAvailableApiTargets();
  const activeId = getActiveConnectionProfileId();
  return profiles.map((p) => ({
    value: p.value,
    id: p.id,
    name: p.name,
    api: p.api,
    model: p.model,
    proxy: p.proxy,
    apiUrl: p.apiUrl,
    mode: p.mode,
    isActive: !!activeId && p.id === activeId,
  }));
}

export function getProxyPresetsSafe() {
  const { proxies } = getAvailableApiTargets();
  const activeName = getActiveProxyPresetName();
  return proxies.map((px) => ({
    value: px.value,
    name: px.name,
    url: px.url || '',
    hasPassword: !!px.password,
    isActive: !!activeName && px.name === activeName,
  }));
}

export function getCurrentHostApiSummary() {
  const st = getST();
  const cc = st?.chatCompletionSettings || {};
  let model = '';
  try { model = String(st?.getChatCompletionModel?.() || '').trim(); } catch (e) {}
  const activeProfileId = getActiveConnectionProfileId();
  const profiles = getConnectionProfilesSafe();
  const activeProfile = activeProfileId ? profiles.find((p) => p.id === activeProfileId) : null;
  const activeProxyName = getActiveProxyPresetName();
  return {
    source: String(cc.chat_completion_source || st?.mainApi || '未知'),
    model: model || '未选择',
    activeProfileId,
    activeProfileName: activeProfile?.name || '',
    activeProxyName,
    hasReverseProxy: !!String(cc.reverse_proxy || '').trim(),
  };
}

export function getApiTargetLabel(rawValue) {
  const val = normalizeApiTargetValue(rawValue);
  if (!val) return '跟随酒馆';
  if (val.startsWith('profile:')) {
    const pid = val.slice(8);
    const prof = getConnectionProfilesSafe().find((p) => p.id === pid);
    return prof ? `配置: ${prof.name}` : `配置: ${pid}`;
  }
  if (val.startsWith('proxy:')) {
    return `代理: ${val.slice(6)}`;
  }
  return '跟随酒馆';
}

export function buildApiTargetSelectOptionsHtml(selectedRawValue) {
  const selected = normalizeApiTargetValue(selectedRawValue);
  const profiles = getConnectionProfilesSafe();
  const proxies = getProxyPresetsSafe();
  const host = getCurrentHostApiSummary();
  const followLabel = host.activeProfileName
    ? `跟随酒馆 (${host.activeProfileName})`
    : '跟随酒馆当前连接';

  const parts = [`<option value='' ${!selected ? 'selected' : ''}>${escapeHtml(followLabel)}</option>`];

  if (profiles.length > 0) {
    parts.push(`<optgroup label='连接配置 (Connection Manager)'>${profiles.map((p) => {
      const sub = [p.api, p.model].filter(Boolean).join(' · ');
      const label = sub ? `${p.name} (${sub})` : p.name;
      return `<option value='${escapeHtml(p.value)}' ${selected === p.value ? 'selected' : ''}>${escapeHtml(label)}</option>`;
    }).join('')}</optgroup>`);
  }

  if (proxies.length > 0) {
    parts.push(`<optgroup label='代理预设 (Proxy Presets)'>${proxies.map((px) => (
      `<option value='${escapeHtml(px.value)}' ${selected === px.value ? 'selected' : ''}>${escapeHtml(px.name)}${px.hasPassword ? ' [已设密码]' : ''}</option>`
    )).join('')}</optgroup>`);
  }

  if (selected && !profiles.some((p) => p.value === selected) && !proxies.some((px) => px.value === selected)) {
    parts.push(`<option value='${escapeHtml(selected)}' selected>${escapeHtml(getApiTargetLabel(selected))} (未找到)</option>`);
  }

  return parts.join('');
}

export async function switchConnectionProfileSafe(profileId) {
  const id = String(profileId || '').trim();
  if (!id) throw new Error('无效的连接配置 ID');

  if (typeof document !== 'undefined') {
    const sel = document.getElementById('connection_profiles');
    if (sel && Array.from(sel.options || []).some((opt) => opt.value === id)) {
      sel.value = id;
      sel.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    }
  }

  const st = getST();
  const prof = getConnectionProfilesSafe().find((p) => p.id === id);
  if (prof?.name && typeof st?.executeSlashCommandsWithOptions === 'function') {
    const safeName = prof.name.replace(/"/g, '\\"');
    await st.executeSlashCommandsWithOptions(`/profile "${safeName}"`);
    return true;
  }

  throw new Error('未找到酒馆原生连接配置选择器 (#connection_profiles)');
}

export function openNativeApiSettingsDrawer() {
  if (typeof document === 'undefined') return false;
  const btn = document.querySelector('#sys-settings-button .drawer-toggle')
    || document.getElementById('sys-settings-button');
  if (btn && typeof btn.click === 'function') {
    btn.click();
    return true;
  }
  return false;
}

export async function readNativeSecretsState() {
  const st = getST();
  const headers = typeof st?.getRequestHeaders === 'function'
    ? st.getRequestHeaders()
    : { 'Content-Type': 'application/json' };
  try {
    const res = await fetch('/api/secrets/read', {
      method: 'POST',
      headers,
      body: JSON.stringify({}),
    });
    if (!res.ok) return { supported: false, state: {} };
    const data = await res.json();
    return {
      supported: true,
      state: data && typeof data === 'object' ? data : {},
    };
  } catch (e) {
    logWarn('读取酒馆原生 Secrets 状态失败', e);
    return { supported: false, state: {} };
  }
}

export async function writeNativeSecretSafe(secretKey, rawValue) {
  const key = String(secretKey || '').trim();
  const value = String(rawValue || '').trim();
  if (!key) throw new Error('请选择密钥槽位');
  if (!value) throw new Error('请输入要写入的 API Key');

  const st = getST();
  const headers = typeof st?.getRequestHeaders === 'function'
    ? st.getRequestHeaders()
    : { 'Content-Type': 'application/json' };
  const res = await fetch('/api/secrets/write', {
    method: 'POST',
    headers,
    body: JSON.stringify({ key, value }),
  });
  if (!res.ok) {
    const txt = await res.text().catch(() => '');
    throw new Error(txt || `写入失败 (HTTP ${res.status})`);
  }
  return true;
}

export async function deleteNativeSecretSafe(secretKey) {
  const key = String(secretKey || '').trim();
  if (!key) throw new Error('缺少密钥标识');
  const st = getST();
  const headers = typeof st?.getRequestHeaders === 'function'
    ? st.getRequestHeaders()
    : { 'Content-Type': 'application/json' };
  const res = await fetch('/api/secrets/delete', {
    method: 'POST',
    headers,
    body: JSON.stringify({ key }),
  });
  if (!res.ok) {
    const txt = await res.text().catch(() => '');
    throw new Error(txt || `删除失败 (HTTP ${res.status})`);
  }
  return true;
}

export async function testApiTargetConnection(apiTargetValue, overrideModel = '') {
  const normalized = normalizeApiTargetValue(apiTargetValue);
  const model = String(overrideModel || '').trim();
  const startAt = Date.now();
  const promptText = 'Connectivity check. Reply with exactly: OK';

  if (normalized.startsWith('profile:')) {
    const profileId = normalized.slice(8);
    const st = getST();
    const svc = st?.ConnectionManagerRequestService;
    if (!svc || typeof svc.sendRequest !== 'function') {
      throw new Error('当前酒馆版本不支持 ConnectionManagerRequestService');
    }
    const rawProfiles = st?.extensionSettings?.connectionManager?.profiles;
    const targetProfile = Array.isArray(rawProfiles)
      ? rawProfiles.find((p) => p && String(p.id) === profileId)
      : null;
    const prevModel = targetProfile ? targetProfile.model : undefined;
    if (targetProfile && model) targetProfile.model = model;
    try {
      const res = await svc.sendRequest(
        profileId,
        [{ role: 'user', content: promptText }],
        64,
        { stream: false, extractData: true },
      );
      const reply = typeof res === 'string' ? res : (res?.content || res?.result || '');
      return {
        ok: true,
        latencyMs: Math.max(1, Date.now() - startAt),
        replyPreview: String(reply || '').trim().slice(0, 60) || '(空响应)',
      };
    } finally {
      if (targetProfile && model) targetProfile.model = prevModel;
    }
  }

  if (!hasTH('generateRaw')) {
    throw new Error('当前环境不支持 generateRaw 接口');
  }
  const res = await callTH('generateRaw', {
    user_input: promptText,
    should_stream: false,
    should_silence: true,
    max_chat_history: 0,
    custom_api: buildCurrentApiOverride({ proxyPreset: normalized, model }),
    ordered_prompts: ['user_input'],
  });
  const reply = typeof res === 'string' ? res : (res?.content || '');
  return {
    ok: true,
    latencyMs: Math.max(1, Date.now() - startAt),
    replyPreview: String(reply || '').trim().slice(0, 60) || '(空响应)',
  };
}
