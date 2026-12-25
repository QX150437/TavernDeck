import { callTH, hasTH, getTH, getST, notify, genId, makeItemKey, downloadJsonFile, logWarn } from './utils.js';
import { state, saveStore, syncSchemeSourcesFromBindings } from './store.js';

export const PRESET_SYSTEM_IDS = new Set([
  'main', 'nsfw', 'jailbreak', 'enhanceDefinitions',
  'worldInfoBefore', 'personaDescription', 'charDescription',
  'charPersonality', 'scenario', 'worldInfoAfter',
  'dialogueExamples', 'chatHistory',
]);

export function getPresetSummaryList() {
  const names = hasTH('getPresetNames') ? (callTH('getPresetNames') || []) : [];
  const loadedName = hasTH('getLoadedPresetName') ? (callTH('getLoadedPresetName') || '') : '';
  const inUseUnsaved = loadedName ? hasUnsavedPresetChanges(loadedName) : false;

  const list = names.filter((n) => n && n !== 'in_use').map((name) => {
    let promptCount = 0;
    let enabledCount = 0;
    let unusedCount = 0;
    try {
      const p = callTH('getPreset', name);
      const prompts = Array.isArray(p?.prompts) ? p.prompts : [];
      const unused = Array.isArray(p?.prompts_unused) ? p.prompts_unused : [];
      promptCount = prompts.length;
      enabledCount = prompts.filter((x) => !!x.enabled).length;
      unusedCount = unused.length;
    } catch (e) {
      logWarn(`读取预设「${name}」摘要失败`, e);
    }
    return {
      name,
      isLoaded: name === loadedName,
      isDirty: name === loadedName && inUseUnsaved,
      promptCount,
      enabledCount,
      unusedCount,
    };
  });

  list.sort((a, b) => (b.isLoaded ? 1 : 0) - (a.isLoaded ? 1 : 0));

  return { loadedName, inUseUnsaved, list };
}

export function getPresetDetail(presetName) {
  const p = callTH('getPreset', presetName);
  const copy = JSON.parse(JSON.stringify(p || {}));
  copy.settings = copy.settings || {};
  copy.prompts = Array.isArray(copy.prompts) ? copy.prompts : [];
  copy.prompts_unused = Array.isArray(copy.prompts_unused) ? copy.prompts_unused : [];
  copy.extensions = copy.extensions || {};
  return copy;
}

export async function savePresetDetail(presetName, presetObj, syncInUse = true) {
  const copy = JSON.parse(JSON.stringify(presetObj));
  await callTH('replacePreset', presetName, copy, { render: 'debounced' });
  if (syncInUse && presetName !== 'in_use') {
    const loaded = hasTH('getLoadedPresetName') ? callTH('getLoadedPresetName') : '';
    if (loaded === presetName) {
      await callTH('replacePreset', 'in_use', JSON.parse(JSON.stringify(copy)), { render: 'debounced' });
    }
  }
}

export async function createNewPresetSafe(name, sourceName = '') {
  const clean = String(name || '').trim();
  if (!clean || clean === 'in_use') throw new Error('无效的预设名称');
  const existing = hasTH('getPresetNames') ? (callTH('getPresetNames') || []) : [];
  if (existing.includes(clean)) throw new Error(`预设「${clean}」已存在`);

  if (sourceName) {
    const src = getPresetDetail(sourceName);
    await callTH('createPreset', clean, src);
  } else {
    await callTH('createPreset', clean);
  }
  notify('success', `已创建预设「${clean}」`);
}

function renamePresetRefsInGroups(groups, oldName, newName) {
  if (!Array.isArray(groups)) return;
  groups.forEach((g) => {
    (g.items || []).forEach((it) => {
      if (it && it.type === 'preset' && it.preset === oldName) {
        it.preset = newName;
        it.key = makeItemKey(it);
      }
    });
    if (Array.isArray(g.children)) renamePresetRefsInGroups(g.children, oldName, newName);
  });
}

export async function renameSavedPresetSafe(oldName, newName) {
  const clean = String(newName || '').trim();
  if (!clean || clean === 'in_use') throw new Error('无效的新预设名称');
  if (clean === oldName) return;
  const ok = await callTH('renamePreset', oldName, clean);
  if (!ok) throw new Error('重命名失败，可能目标名称已存在');

  if (state.store.presetBindings[oldName]) {
    state.store.presetBindings[clean] = state.store.presetBindings[oldName];
    delete state.store.presetBindings[oldName];
  }
  if (state.store.activeSchemeByPreset[oldName]) {
    state.store.activeSchemeByPreset[clean] = state.store.activeSchemeByPreset[oldName];
    delete state.store.activeSchemeByPreset[oldName];
  }
  syncSchemeSourcesFromBindings(state.store);
  (state.store.schemes || []).forEach((s) => renamePresetRefsInGroups(s.groups, oldName, clean));
  (state.store.snapshots || []).forEach((snap) => {
    if (!snap || (snap.kind || 'preset') !== 'preset') return;
    if (snap.targetName === oldName || snap.presetName === oldName) {
      snap.targetName = clean;
      snap.presetName = clean;
    }
  });
  const ext = state.store.extensions;
  if (ext && typeof ext === 'object') {
    if (ext.aiEditDrafts && Object.prototype.hasOwnProperty.call(ext.aiEditDrafts, `preset::${oldName}`)) {
      ext.aiEditDrafts[`preset::${clean}`] = ext.aiEditDrafts[`preset::${oldName}`];
      delete ext.aiEditDrafts[`preset::${oldName}`];
    }
    if (ext.ignoredPresetVars && Object.prototype.hasOwnProperty.call(ext.ignoredPresetVars, oldName)) {
      ext.ignoredPresetVars[clean] = ext.ignoredPresetVars[oldName];
      delete ext.ignoredPresetVars[oldName];
    }
  }
  saveStore(state.store);
  notify('success', `已将预设重命名为「${clean}」`);
}

export async function deleteSavedPresetSafe(name) {
  if (!name || name === 'in_use') throw new Error('不能删除当前实时预设');
  const loadedBefore = hasTH('getLoadedPresetName') ? (callTH('getLoadedPresetName') || '') : '';
  const wasLoaded = loadedBefore === name;
  let fallbackTarget = '';

  if (wasLoaded) {
    const names = hasTH('getPresetNames') ? (callTH('getPresetNames') || []).filter((n) => n && n !== 'in_use') : [];
    const idx = names.indexOf(name);
    const remaining = names.filter((n) => n !== name);
    if (remaining.length > 0) {
      fallbackTarget = (idx >= 0 && idx < names.length - 1) ? names[idx + 1] : remaining[0];
      callTH('loadPreset', fallbackTarget);
      await new Promise((r) => setTimeout(r, 80));
    }
  }

  const ok = await callTH('deletePreset', name);
  if (!ok) {
    if (wasLoaded && fallbackTarget) {
      try { callTH('loadPreset', loadedBefore); } catch (e) {}
    }
    throw new Error(`删除预设「${name}」失败`);
  }

  if (wasLoaded && fallbackTarget) {
    const loadedAfter = hasTH('getLoadedPresetName') ? (callTH('getLoadedPresetName') || '') : '';
    const target = (loadedAfter && loadedAfter !== 'in_use' && loadedAfter !== name) ? loadedAfter : fallbackTarget;
    if (target) {
      if (loadedAfter !== target) {
        try {
          callTH('loadPreset', target);
          await new Promise((r) => setTimeout(r, 80));
        } catch (e) {}
      }
      if (hasUnsavedPresetChanges(target)) {
        try {
          const fresh = getPresetDetail(target);
          await callTH('replacePreset', 'in_use', fresh, { render: 'debounced' });
        } catch (e) {
          logWarn(`删除预设后同步「${target}」到实时预设失败`, e);
        }
      }
      try {
        const th = getTH();
        if (typeof th?.builtin?.saveSettings === 'function') {
          await th.builtin.saveSettings();
        } else {
          await getST()?.saveSettingsDebounced?.();
        }
      } catch (e) {
        logWarn('删除预设后持久化酒馆设置失败', e);
      }
    }
  }

  let storeChanged = false;
  if (state.store.presetBindings && Object.prototype.hasOwnProperty.call(state.store.presetBindings, name)) {
    delete state.store.presetBindings[name];
    storeChanged = true;
  }
  if (state.store.activeSchemeByPreset && Object.prototype.hasOwnProperty.call(state.store.activeSchemeByPreset, name)) {
    delete state.store.activeSchemeByPreset[name];
    storeChanged = true;
  }
  const ext = state.store.extensions;
  if (ext && typeof ext === 'object') {
    if (ext.aiEditDrafts && Object.prototype.hasOwnProperty.call(ext.aiEditDrafts, `preset::${name}`)) {
      delete ext.aiEditDrafts[`preset::${name}`];
      if (Object.keys(ext.aiEditDrafts).length === 0) delete ext.aiEditDrafts;
      storeChanged = true;
    }
    if (ext.ignoredPresetVars && Object.prototype.hasOwnProperty.call(ext.ignoredPresetVars, name)) {
      delete ext.ignoredPresetVars[name];
      if (Object.keys(ext.ignoredPresetVars).length === 0) delete ext.ignoredPresetVars;
      storeChanged = true;
    }
  }
  if (storeChanged) {
    syncSchemeSourcesFromBindings(state.store);
    saveStore(state.store);
  }
  notify('info', `已删除预设「${name}」`);
}

const EXPORT_SAFE_KEYS = new Set([
  'prompts', 'prompts_unused', 'prompt_order', 'settings', 'extensions',
  'regex_scripts', 'tavern_helper', 'scripts', 'button', 'buttons', 'export_with',
  'extra', 'content', 'name', 'scriptname', 'script_name', 'identifier', 'id', 'uid',
  'role', 'enabled', 'disabled', 'marker', 'system_prompt', 'forbid_overrides',
  'injection_position', 'injection_depth', 'injection_order', 'position', 'depth', 'order',
  'max_context', 'max_completion_tokens', 'openai_max_context', 'openai_max_tokens',
  'reply_count', 'n', 'should_stream', 'stream_openai', 'temperature', 'temp',
  'top_p', 'top_k', 'min_p', 'top_a', 'repetition_penalty', 'rep_pen',
  'frequency_penalty', 'freq_pen', 'presence_penalty', 'pres_pen', 'seed',
  'reasoning_effort', 'request_thoughts', 'show_thoughts', 'squash_system_messages',
  'wrap_user_messages_in_quotes', 'enable_function_calling', 'function_calling',
  'enable_web_search', 'web_search', 'request_images', 'allow_sending_images',
  'send_images', 'allow_sending_videos', 'character_name_prefix', 'names_behavior',
  'continue_prefill', 'continue_postfix', 'assistant_prefill', 'assistant_impersonation',
  'impersonation_prompt', 'wi_format', 'scenario_format', 'personality_format',
  'new_chat_prompt', 'new_group_chat_prompt', 'new_example_chat_prompt', 'group_nudge_prompt',
  'bias_preset_selected', 'logit_bias', 'stop_strings',
  'find_regex', 'findregex', 'replace_string', 'replacestring', 'trim_strings', 'trimstrings',
  'placement', 'markdownonly', 'promptonly', 'runonedit', 'run_on_edit',
  'substituteregex', 'mindepth', 'min_depth', 'maxdepth', 'max_depth',
  'source', 'destination', 'user_input', 'ai_output', 'slash_command', 'world_info', 'reasoning',
]);

const EXPORT_EXACT_SECRET_KEYS = new Set([
  'reverse_proxy', 'proxy_password', 'proxies', 'custom_url',
  'custom_include_headers', 'custom_include_body', 'custom_exclude_body',
  'api_url', 'apiurl', 'base_url', 'baseurl',
  'azure_base_url', 'azure_deployment_name', 'azure_api_version',
  'vertexai_region', 'vertexai_express_project_id', 'vertexai_express_api_key',
  'aws_region', 'aws_access_key', 'aws_secret_key',
  'openrouter_providers', 'openrouter_middleout',
  'api_key', 'apikey', 'secret', 'password', 'passwd', 'private_key',
  'access_token', 'refresh_token', 'auth_token', 'bearer_token',
  'session_id', 'cookie', 'cookies', 'authorization', 'x-api-key',
]);

const EXPORT_API_META_EXACT_KEYS = new Set([
  'chat_completion_source', 'custom_prompt_post_processing', 'model',
]);

const EXPORT_PRIVACY_ROOT_KEYS = new Set([
  'user_name', 'persona', 'persona_description',
]);

function isSensitiveSecretKey(key) {
  const lower = String(key || '').toLowerCase();
  if (!lower || EXPORT_SAFE_KEYS.has(lower)) return false;
  if (EXPORT_EXACT_SECRET_KEYS.has(lower)) return true;
  if (/^api[-_]?key/i.test(lower) || /[-_]api[-_]?key$/i.test(lower)) return true;
  if (/^oai[-_]?api[-_]?key/i.test(lower)) return true;
  if (/^proxy[-_]?(url|pass|password|key|auth|host|port)/i.test(lower)) return true;
  if (/(password|passwd|secret|private[-_]?key|credential)/i.test(lower)) return true;
  if (/^(azure|vertexai|aws)[-_].*(url|key|secret|project|region|deployment)/i.test(lower)) return true;
  if (/^(auth|access|refresh|oauth)[-_]?token$/i.test(lower)) return true;
  return false;
}

function isApiMetaKey(key) {
  const lower = String(key || '').toLowerCase();
  if (!lower || EXPORT_SAFE_KEYS.has(lower)) return false;
  if (EXPORT_API_META_EXACT_KEYS.has(lower)) return true;
  return /^[a-z0-9]+_model$/i.test(lower);
}

function maskSensitivePreview(str) {
  const s = String(str || '').trim();
  if (!s) return '';
  if (s.length <= 8) return `${s.slice(0, 2)}****`;
  return `${s.slice(0, 5)}****${s.slice(-4)}`;
}

function scanAndRedactTextValue(text, label, redactKeys) {
  const raw = String(text || '');
  if (!raw) return { text: raw, findings: [], redactedCount: 0 };

  const findings = [];
  let out = raw;
  let redactedCount = 0;

  const keyRules = [
    { re: /\bsk-(?:proj-|ant-|or-v1-)?[A-Za-z0-9_-]{16,}\b/g, kind: '疑似 API Key', replace: '[REDACTED_API_KEY]' },
    { re: /\bAIza[0-9A-Za-z_-]{20,}\b/g, kind: '疑似 Google API Key', replace: '[REDACTED_API_KEY]' },
    { re: /\bgh[pousr]_[A-Za-z0-9_]{20,}\b/g, kind: '疑似 GitHub Token', replace: '[REDACTED_TOKEN]' },
    { re: /\b(?:xai|gsk|hf)_[A-Za-z0-9_-]{16,}\b/g, kind: '疑似服务密钥', replace: '[REDACTED_API_KEY]' },
    { re: /\bBearer\s+[A-Za-z0-9._-]{16,}\b/gi, kind: '疑似 Bearer Token', replace: 'Bearer [REDACTED_TOKEN]' },
  ];

  keyRules.forEach((rule) => {
    const matches = out.match(rule.re);
    if (matches && matches.length > 0) {
      findings.push({
        location: label,
        kind: rule.kind,
        severity: 'high',
        preview: maskSensitivePreview(matches[0]),
        count: matches.length,
        redacted: !!redactKeys,
      });
      if (redactKeys) {
        out = out.replace(rule.re, () => {
          redactedCount++;
          return rule.replace;
        });
      }
    }
  });

  const privateUrlMatches = raw.match(
    /\bhttps?:\/\/(?:127\.0\.0\.1|localhost|10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3})(?::\d+)?[^\s"'<>]*/gi,
  );
  if (privateUrlMatches && privateUrlMatches.length > 0) {
    findings.push({
      location: label,
      kind: '疑似本地/内网地址',
      severity: 'warn',
      preview: maskSensitivePreview(privateUrlMatches[0]),
      count: privateUrlMatches.length,
      redacted: false,
    });
  }

  const emailMatches = raw.match(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g);
  if (emailMatches && emailMatches.length > 0) {
    findings.push({
      location: label,
      kind: '疑似邮箱地址',
      severity: 'warn',
      preview: maskSensitivePreview(emailMatches[0]),
      count: emailMatches.length,
      redacted: false,
    });
  }

  return { text: out, findings, redactedCount };
}

export function getRawPresetForExport(name) {
  let payload = null;
  try {
    const pm = getST()?.getPresetManager?.('openai');
    if (pm) {
      const raw = pm.getCompletionPresetByName?.(name) || pm.getPresetSettings?.(name);
      if (raw && typeof raw === 'object') payload = JSON.parse(JSON.stringify(raw));
    }
  } catch (e) {
    logWarn(`从原生 PresetManager 读取预设「${name}」失败，改用助手数据`, e);
  }
  if (!payload) {
    payload = getPresetDetail(name);
  }
  return payload;
}

export function sanitizePresetForExport(rawPayload, options = {}) {
  const opts = {
    stripApiMeta: options.stripApiMeta !== false,
    stripExtensionVars: options.stripExtensionVars !== false,
    redactTextSecrets: options.redactTextSecrets !== false,
  };
  const root = JSON.parse(JSON.stringify(rawPayload || {}));
  const removedApiFields = [];
  const removedMetaFields = [];
  const removedPrivacyFields = [];
  const textFindings = [];
  let redactedCount = 0;

  const walkClean = (node, pathPrefix, depth = 0) => {
    if (!node || typeof node !== 'object' || depth > 12) return;
    if (Array.isArray(node)) {
      node.forEach((item, idx) => walkClean(item, `${pathPrefix}[${idx}]`, depth + 1));
      return;
    }

    Object.keys(node).forEach((key) => {
      const fullPath = pathPrefix ? `${pathPrefix}.${key}` : key;
      const val = node[key];

      if (isSensitiveSecretKey(key)) {
        delete node[key];
        removedApiFields.push(fullPath);
        return;
      }

      if (opts.stripApiMeta && depth <= 1 && isApiMetaKey(key)) {
        delete node[key];
        removedMetaFields.push(fullPath);
        return;
      }

      if (opts.stripExtensionVars && depth === 0 && EXPORT_PRIVACY_ROOT_KEYS.has(key)) {
        delete node[key];
        removedPrivacyFields.push(fullPath);
        return;
      }

      if (val && typeof val === 'object') {
        walkClean(val, fullPath, depth + 1);
      }
    });
  };

  walkClean(root, '', 0);

  if (opts.stripExtensionVars && root.extensions && typeof root.extensions === 'object') {
    const th = root.extensions.tavern_helper;
    if (th && typeof th === 'object') {
      if (Object.prototype.hasOwnProperty.call(th, 'variables')) {
        delete th.variables;
        removedPrivacyFields.push('extensions.tavern_helper.variables');
      }
      if (Object.prototype.hasOwnProperty.call(th, 'variales')) {
        delete th.variales;
        removedPrivacyFields.push('extensions.tavern_helper.variales');
      }
      const cleanScriptsData = (trees) => {
        if (!Array.isArray(trees)) return;
        trees.forEach((node) => {
          if (!node || typeof node !== 'object') return;
          if (node.type === 'folder') cleanScriptsData(node.scripts);
          else if (node.type === 'script' && node.export_with?.data === false && node.data && Object.keys(node.data).length > 0) {
            node.data = {};
            removedPrivacyFields.push(`script.data (${node.name || node.id})`);
          }
        });
      };
      cleanScriptsData(th.scripts);
    }
  }

  const processTextField = (obj, field, locLabel) => {
    if (!obj || typeof obj[field] !== 'string' || !obj[field]) return;
    const res = scanAndRedactTextValue(obj[field], locLabel, opts.redactTextSecrets);
    obj[field] = res.text;
    if (res.findings.length > 0) textFindings.push(...res.findings);
    redactedCount += res.redactedCount;
  };

  ['prompts', 'prompts_unused'].forEach((listName) => {
    const arr = Array.isArray(root[listName]) ? root[listName] : [];
    const listLabel = listName === 'prompts_unused' ? '未添加池' : '提示词';
    arr.forEach((p, idx) => {
      if (!p || typeof p !== 'object') return;
      const pTitle = p.name || p.id || `#${idx + 1}`;
      processTextField(p, 'content', `${listLabel} #${idx + 1}「${pTitle}」`);
    });
  });

  if (Array.isArray(root.extensions?.regex_scripts)) {
    root.extensions.regex_scripts.forEach((r, idx) => {
      if (!r || typeof r !== 'object') return;
      const rTitle = r.scriptName || r.script_name || r.id || `#${idx + 1}`;
      processTextField(r, 'findRegex', `预设正则 #${idx + 1}「${rTitle}」查找`);
      processTextField(r, 'find_regex', `预设正则 #${idx + 1}「${rTitle}」查找`);
      processTextField(r, 'replaceString', `预设正则 #${idx + 1}「${rTitle}」替换`);
      processTextField(r, 'replace_string', `预设正则 #${idx + 1}「${rTitle}」替换`);
    });
  }

  const scanScriptTreesText = (trees) => {
    if (!Array.isArray(trees)) return;
    trees.forEach((node) => {
      if (!node || typeof node !== 'object') return;
      if (node.type === 'folder') scanScriptTreesText(node.scripts);
      else if (node.type === 'script') {
        processTextField(node, 'content', `预设脚本「${node.name || node.id}」`);
      }
    });
  };
  scanScriptTreesText(root.extensions?.tavern_helper?.scripts);

  return {
    sanitized: root,
    removedApiFields,
    removedMetaFields,
    removedPrivacyFields,
    textFindings,
    redactedCount,
  };
}

export function exportPresetFile(name, options = {}) {
  const rawPayload = getRawPresetForExport(name);
  const res = sanitizePresetForExport(rawPayload, options);
  const safeName = (name === 'in_use' ? (state.presetName || 'in_use') : name).replace(/[\\/:*?"<>|]/g, '_');
  downloadJsonFile(res.sanitized, `${safeName}.json`);
  const strippedTotal = res.removedApiFields.length + res.removedMetaFields.length + res.removedPrivacyFields.length;
  const tip = strippedTotal > 0 || res.redactedCount > 0
    ? `（已脱敏 ${strippedTotal} 项配置${res.redactedCount > 0 ? `、${res.redactedCount} 处文本密钥` : ''}）`
    : '';
  notify('success', `已安全导出预设「${name}」${tip}`);
  return res;
}

function normalizePresetKeyName(name) {
  return String(name || '')
    .normalize('NFKC')
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(/\.json$/i, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function stripPresetDupSuffix(name) {
  return normalizePresetKeyName(name)
    .replace(/(?:\s*\(\d+\)|\s*（\d+）|[-_\s]*(?:copy|副本|backup|备份|导入|import)\d*)+$/i, '')
    .trim();
}

function getPromptContentFingerprintSet(presetObj) {
  const out = new Set();
  const list = Array.isArray(presetObj?.prompts) ? presetObj.prompts : [];
  list.forEach((p) => {
    if (!p || typeof p !== 'object') return;
    const c = typeof p.content === 'string' ? p.content.replace(/\s+/g, ' ').trim() : '';
    const n = String(p.name || p.identifier || p.id || '').trim().toLowerCase();
    if (c.length >= 16) out.add(`c:${c.slice(0, 120)}:${c.length}`);
    else if (n && c) out.add(`nc:${n}:${c}`);
  });
  return out;
}

function getPresetExactSignature(presetObj) {
  const list = Array.isArray(presetObj?.prompts) ? presetObj.prompts : [];
  return list.map((p) => {
    const id = String(p?.identifier || p?.id || '').trim();
    const nm = String(p?.name || '').trim();
    const ct = typeof p?.content === 'string' ? p.content.trim() : '';
    return `${id}|${nm}|${ct}`;
  }).join('\n---\n');
}

export function suggestUniquePresetName(baseName, existingNames = null) {
  const names = existingNames || (hasTH('getPresetNames') ? (callTH('getPresetNames') || []).filter((n) => n && n !== 'in_use') : []);
  const set = new Set(names.map((n) => normalizePresetKeyName(n)));
  const cleanBase = String(baseName || '导入预设').replace(/\.json$/i, '').trim() || '导入预设';
  if (!set.has(normalizePresetKeyName(cleanBase))) return cleanBase;
  for (let i = 2; i < 200; i++) {
    const cand = `${cleanBase} (${i})`;
    if (!set.has(normalizePresetKeyName(cand))) return cand;
  }
  return `${cleanBase}-${Date.now().toString(36)}`;
}

export function detectDuplicatePresets(candidateName, rawPresetObj) {
  const existingNames = hasTH('getPresetNames')
    ? (callTH('getPresetNames') || []).filter((n) => n && n !== 'in_use')
    : [];
  const normCand = normalizePresetKeyName(candidateName);
  const baseCand = stripPresetDupSuffix(candidateName);
  const candExactSig = getPresetExactSignature(rawPresetObj);
  const candFp = getPromptContentFingerprintSet(rawPresetObj);

  const exactNameMatch = existingNames.find((n) => n === candidateName) || null;
  const matches = [];
  const seen = new Set();

  const pushMatch = (name, reason, score) => {
    if (!name || seen.has(name)) return;
    seen.add(name);
    matches.push({ name, reason, score });
  };

  existingNames.forEach((name) => {
    if (name === candidateName) {
      pushMatch(name, '同名预设', 100);
      return;
    }
    const normEx = normalizePresetKeyName(name);
    const baseEx = stripPresetDupSuffix(name);
    if (normCand && normEx === normCand) {
      pushMatch(name, '规范化名称相同（大小写/空格差异）', 98);
      return;
    }
    if (baseCand && baseEx && baseCand === baseEx && baseCand.length >= 2) {
      pushMatch(name, '去除编号/副本后缀后名称相同', 92);
    }

    try {
      const exObj = callTH('getPreset', name);
      if (!exObj) return;
      if (candExactSig && candExactSig.length > 30 && getPresetExactSignature(exObj) === candExactSig) {
        pushMatch(name, '提示词内容 100% 完全一致', 99);
        return;
      }
      if (candFp.size >= 2) {
        const exFp = getPromptContentFingerprintSet(exObj);
        if (exFp.size >= 2) {
          let overlap = 0;
          candFp.forEach((k) => { if (exFp.has(k)) overlap++; });
          const ratio = overlap / Math.min(candFp.size, exFp.size);
          if (overlap >= 3 && ratio >= 0.72) {
            pushMatch(name, `提示词内容高度相似（重合 ${Math.round(ratio * 100)}%）`, Math.round(ratio * 95));
          }
        }
      }
    } catch (e) {}
  });

  matches.sort((a, b) => b.score - a.score);
  return {
    hasDuplicate: matches.length > 0,
    exactNameMatch,
    matches,
    primaryMatch: matches[0]?.name || '',
    suggestedNewName: suggestUniquePresetName(candidateName, existingNames),
  };
}

let autoConfirmImportDepth = 0;
let autoConfirmObserver = null;
let origWindowConfirm = null;
let origCallGenericPopup = null;
let origPopupShow = null;

function isPresetImportConfirmText(raw) {
  const s = String(raw || '').toLowerCase();
  if (!s) return false;
  return /regex|正则|表达式|script|脚本|tavern[_\s-]?helper|js-slash-runner|酒馆助手|preset|预设|导入|import|embedded|附带|包含|嵌入|关联/.test(s);
}

function extractPopupText(content, dlg = null) {
  const parts = [];
  if (typeof content === 'string') parts.push(content);
  else if (content?.textContent) parts.push(content.textContent);
  else if (content?.[0]?.textContent) parts.push(content[0].textContent);
  if (dlg?.textContent) parts.push(dlg.textContent);
  return parts.join(' ').trim();
}

function clickPopupOkIfMatches(root) {
  if (!root || autoConfirmImportDepth <= 0) return;
  const dialogs = root.matches?.('dialog.popup, .popup') ? [root] : Array.from(root.querySelectorAll?.('dialog.popup, .popup') || []);
  dialogs.forEach((dlg) => {
    const txt = (dlg.textContent || '').trim();
    if (!isPresetImportConfirmText(txt)) return;
    const okBtn = dlg.querySelector('.popup-button-ok, button[data-result="1"], .menu_button.popup-button-ok, .popup-controls button.popup-button-ok');
    if (okBtn && !okBtn.disabled) {
      try { okBtn.click(); } catch (e) {}
    }
  });
}

async function withAutoConfirmPresetImport(taskFn) {
  const st = getST();
  autoConfirmImportDepth++;
  if (autoConfirmImportDepth === 1) {
    if (typeof window !== 'undefined' && typeof window.confirm === 'function') {
      origWindowConfirm = window.confirm;
      window.confirm = function tdAutoConfirm(msg) {
        if (autoConfirmImportDepth > 0 && isPresetImportConfirmText(msg)) return true;
        return origWindowConfirm.apply(this, arguments);
      };
    }
    if (st && typeof st.callGenericPopup === 'function') {
      try {
        origCallGenericPopup = st.callGenericPopup;
        st.callGenericPopup = function tdAutoPopup(content, type, inputValue, opts) {
          if (autoConfirmImportDepth > 0 && (type === st.POPUP_TYPE?.CONFIRM || type === 1 || type === undefined)) {
            const txt = extractPopupText(content);
            if (!txt || isPresetImportConfirmText(txt)) {
              return Promise.resolve(st.POPUP_RESULT?.AFFIRMATIVE ?? 1);
            }
          }
          return origCallGenericPopup.apply(this, arguments);
        };
      } catch (e) {
        origCallGenericPopup = null;
      }
    }
    if (st?.Popup?.prototype && typeof st.Popup.prototype.show === 'function') {
      try {
        origPopupShow = st.Popup.prototype.show;
        st.Popup.prototype.show = function tdAutoPopupShow() {
          if (autoConfirmImportDepth > 0) {
            const txt = extractPopupText(this.content, this.dlg);
            if (isPresetImportConfirmText(txt)) {
              const aff = st.POPUP_RESULT?.AFFIRMATIVE ?? 1;
              try {
                this.result = aff;
                if (typeof this.complete === 'function') this.complete(aff);
                else if (typeof this.completeAffirmative === 'function') this.completeAffirmative();
              } catch (e) {}
              return Promise.resolve(aff);
            }
          }
          return origPopupShow.apply(this, arguments);
        };
      } catch (e) {
        origPopupShow = null;
      }
    }
    if (typeof MutationObserver !== 'undefined' && document?.body) {
      autoConfirmObserver = new MutationObserver((muts) => {
        if (autoConfirmImportDepth <= 0) return;
        muts.forEach((m) => {
          if (m.type === 'attributes' && m.target && m.target.nodeType === 1) {
            clickPopupOkIfMatches(m.target);
          }
          m.addedNodes?.forEach((node) => {
            if (node && node.nodeType === 1) clickPopupOkIfMatches(node);
          });
        });
      });
      autoConfirmObserver.observe(document.body, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['open'],
      });
    }
  }

  try {
    return await taskFn();
  } finally {
    autoConfirmImportDepth = Math.max(0, autoConfirmImportDepth - 1);
    if (autoConfirmImportDepth === 0) {
      if (autoConfirmObserver) {
        autoConfirmObserver.disconnect();
        autoConfirmObserver = null;
      }
      if (origWindowConfirm) {
        window.confirm = origWindowConfirm;
        origWindowConfirm = null;
      }
      if (st && origCallGenericPopup) {
        try { st.callGenericPopup = origCallGenericPopup; } catch (e) {}
        origCallGenericPopup = null;
      }
      if (st?.Popup?.prototype && origPopupShow) {
        try { st.Popup.prototype.show = origPopupShow; } catch (e) {}
        origPopupShow = null;
      }
    }
  }
}

export async function importPresetWithAutoConfirm(targetName, rawText, rawObj = null) {
  const cleanName = String(targetName || '').replace(/\.json$/i, '').trim();
  if (!cleanName || cleanName === 'in_use') throw new Error('无效的预设名称');
  const jsonStr = typeof rawText === 'string' ? rawText : JSON.stringify(rawObj || {});
  const parsed = rawObj || JSON.parse(jsonStr);

  if (hasTH('importRawPreset')) {
    await withAutoConfirmPresetImport(async () => {
      const ok = await callTH('importRawPreset', cleanName, jsonStr);
      if (ok === false) throw new Error('importRawPreset 返回失败');
      await new Promise((r) => setTimeout(r, 450));
    });
    if (hasTH('getPresetNames') && hasTH('renamePreset')) {
      try {
        const names = callTH('getPresetNames') || [];
        const withExt = `${cleanName}.json`;
        if (!names.includes(cleanName) && names.includes(withExt)) {
          await callTH('renamePreset', withExt, cleanName);
        }
      } catch (e) {
        logWarn('清理导入预设 .json 后缀失败', e);
      }
    }
    return cleanName;
  }

  if (hasTH('createOrReplacePreset')) {
    const regexes = normalizePresetRegexList(parsed?.extensions?.regex_scripts);
    await callTH('createOrReplacePreset', cleanName, parsed, { render: 'debounced' });
    if (regexes.length > 0) {
      await savePresetRegexes(cleanName, regexes, true);
    }
    return cleanName;
  }

  throw new Error('当前环境不支持预设导入接口');
}

export function movePromptsBatchBeforeIndex(list, fromIndices, beforeIdx) {
  if (!Array.isArray(list) || !Array.isArray(fromIndices) || fromIndices.length === 0) return false;
  const idxSet = new Set(fromIndices.map(Number).filter((n) => !Number.isNaN(n) && n >= 0 && n < list.length));
  if (idxSet.size === 0) return false;

  const target = Math.max(0, Math.min(list.length, Number(beforeIdx)));
  if (Number.isNaN(target)) return false;

  const movingItems = [];
  const beforeItems = [];
  const afterItems = [];

  for (let i = 0; i < list.length; i++) {
    if (idxSet.has(i)) movingItems.push(list[i]);
    else if (i < target) beforeItems.push(list[i]);
    else afterItems.push(list[i]);
  }

  const next = [...beforeItems, ...movingItems, ...afterItems];
  let changed = false;
  for (let i = 0; i < list.length; i++) {
    if (list[i] !== next[i]) { changed = true; break; }
  }
  if (!changed) return false;

  list.splice(0, list.length, ...next);
  return true;
}

export function insertFromUnusedAt(presetData, unusedIndices, targetBeforeIdx) {
  const unused = presetData?.prompts_unused;
  const prompts = presetData?.prompts;
  if (!Array.isArray(unused) || !Array.isArray(prompts)) return 0;

  const idxSet = new Set(unusedIndices.map(Number).filter((n) => !Number.isNaN(n) && n >= 0 && n < unused.length));
  if (idxSet.size === 0) return 0;

  const moved = [];
  const kept = [];
  for (let i = 0; i < unused.length; i++) {
    if (idxSet.has(i)) moved.push(unused[i]);
    else kept.push(unused[i]);
  }

  const target = Math.max(0, Math.min(prompts.length, Number(targetBeforeIdx) || 0));
  presetData.prompts_unused = kept;
  prompts.splice(target, 0, ...moved);
  return moved.length;
}

export function buildNewPromptEntry(fields) {
  const posType = fields.positionType === 'in_chat' ? 'in_chat' : 'relative';
  return {
    id: genId(),
    name: String(fields.name || '新提示词').trim() || '新提示词',
    enabled: fields.enabled !== false,
    role: ['system', 'user', 'assistant'].includes(fields.role) ? fields.role : 'system',
    content: String(fields.content || ''),
    position: posType === 'in_chat'
      ? { type: 'in_chat', depth: Number(fields.depth) || 0, order: Number(fields.order) || 100 }
      : { type: 'relative' },
  };
}

export function normalizePresetRegexList(rawList) {
  if (!Array.isArray(rawList)) return [];
  return rawList.filter(Boolean).map((r) => {
    if (typeof r.script_name === 'string' || typeof r.find_regex === 'string') {
      return JSON.parse(JSON.stringify(r));
    }
    const placement = Array.isArray(r.placement) ? r.placement : [2];
    return {
      id: String(r.id || genId()),
      script_name: String(r.scriptName || r.name || '未命名正则'),
      enabled: r.disabled === undefined ? (r.enabled !== false) : !r.disabled,
      find_regex: String(r.findRegex || ''),
      replace_string: String(r.replaceString || ''),
      trim_strings: Array.isArray(r.trimStrings) ? r.trimStrings.slice() : [],
      source: {
        user_input: placement.includes(1),
        ai_output: placement.includes(2),
        slash_command: placement.includes(3),
        world_info: placement.includes(5),
        reasoning: placement.includes(6),
      },
      destination: {
        display: !r.promptOnly,
        prompt: !r.markdownOnly,
      },
      run_on_edit: !!r.runOnEdit,
      min_depth: r.minDepth ?? null,
      max_depth: r.maxDepth ?? null,
    };
  });
}

export function getPresetRegexes(presetName, presetObj = null) {
  if (hasTH('getTavernRegexes')) {
    try {
      const list = callTH('getTavernRegexes', { type: 'preset', name: presetName || 'in_use' });
      if (Array.isArray(list)) return JSON.parse(JSON.stringify(list));
    } catch (e) {
      logWarn(`读取预设「${presetName}」正则列表失败，尝试回退读取`, e);
    }
  }
  return normalizePresetRegexList(presetObj?.extensions?.regex_scripts);
}

function normalizePromptPos(pos) {
  if (!pos || pos.type !== 'in_chat') return 'relative';
  return `in_chat:${Number(pos.depth) || 0}:${Number(pos.order) || 100}`;
}

function promptSignature(p) {
  if (!p) return '';
  return JSON.stringify({
    name: p.name || '',
    enabled: !!p.enabled,
    role: p.role || 'system',
    content: typeof p.content === 'string' ? p.content : '',
    position: normalizePromptPos(p.position),
  });
}

function promptListHasChanges(listA, listB) {
  const pA = Array.isArray(listA) ? listA : [];
  const pB = Array.isArray(listB) ? listB : [];
  if (pA.length !== pB.length) return true;
  for (let i = 0; i < pA.length; i++) {
    if (pA[i]?.id !== pB[i]?.id || promptSignature(pA[i]) !== promptSignature(pB[i])) {
      return true;
    }
  }
  return false;
}

function settingsHasChanges(sA, sB) {
  const a = sA && typeof sA === 'object' ? sA : {};
  const b = sB && typeof sB === 'object' ? sB : {};
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const k of keys) {
    if (JSON.stringify(a[k]) !== JSON.stringify(b[k])) return true;
  }
  return false;
}

function regexSignature(r) {
  if (!r) return '';
  return JSON.stringify({
    id: r.id || '',
    script_name: r.script_name || '',
    enabled: !!r.enabled,
    find_regex: r.find_regex || '',
    replace_string: r.replace_string || '',
    trim_strings: Array.isArray(r.trim_strings) ? r.trim_strings : [],
    source: r.source || null,
    destination: r.destination || null,
    run_on_edit: !!r.run_on_edit,
    min_depth: r.min_depth ?? null,
    max_depth: r.max_depth ?? null,
  });
}

export function hasUnsavedPresetChanges(presetName) {
  if (!presetName || presetName === 'in_use' || !hasTH('getPreset')) return false;
  try {
    const inUse = callTH('getPreset', 'in_use');
    const saved = callTH('getPreset', presetName);
    if (!inUse || !saved) return false;
    if (promptListHasChanges(inUse.prompts, saved.prompts)) return true;
    if (promptListHasChanges(inUse.prompts_unused, saved.prompts_unused)) return true;
    if (settingsHasChanges(inUse.settings, saved.settings)) return true;
    const rA = getPresetRegexes('in_use', inUse);
    const rB = getPresetRegexes(presetName, saved);
    if (rA.length !== rB.length) return true;
    for (let i = 0; i < rA.length; i++) {
      if (regexSignature(rA[i]) !== regexSignature(rB[i])) return true;
    }
    return false;
  } catch (e) {
    logWarn('比对预设未保存修改状态失败', e);
    return false;
  }
}

export function buildDefaultPresetRegex(fields = {}) {
  const src = fields.source || {};
  const dst = fields.destination || {};
  return {
    id: fields.id || genId(),
    script_name: String(fields.script_name || '新预设正则').trim() || '新预设正则',
    enabled: fields.enabled !== false,
    find_regex: String(fields.find_regex || ''),
    replace_string: String(fields.replace_string || ''),
    trim_strings: Array.isArray(fields.trim_strings) ? fields.trim_strings.slice() : [],
    source: {
      user_input: !!src.user_input,
      ai_output: fields.source ? !!src.ai_output : true,
      slash_command: !!src.slash_command,
      world_info: !!src.world_info,
      reasoning: !!src.reasoning,
    },
    destination: {
      display: fields.destination ? !!dst.display : true,
      prompt: !!dst.prompt,
    },
    run_on_edit: fields.run_on_edit !== undefined ? !!fields.run_on_edit : true,
    min_depth: fields.min_depth ?? null,
    max_depth: fields.max_depth ?? null,
  };
}

export function tavernRegexToRawScript(r) {
  const placement = [];
  if (r?.source?.user_input) placement.push(1);
  if (r?.source?.ai_output) placement.push(2);
  if (r?.source?.slash_command) placement.push(3);
  if (r?.source?.world_info) placement.push(5);
  if (r?.source?.reasoning) placement.push(6);
  return {
    id: r?.id || genId(),
    scriptName: r?.script_name || '',
    findRegex: r?.find_regex || '',
    replaceString: r?.replace_string || '',
    trimStrings: Array.isArray(r?.trim_strings) ? r.trim_strings : [],
    placement: placement.length > 0 ? placement : [2],
    disabled: !r?.enabled,
    markdownOnly: !(r?.destination?.prompt),
    promptOnly: !(r?.destination?.display),
    runOnEdit: !!r?.run_on_edit,
    minDepth: r?.min_depth ?? null,
    maxDepth: r?.max_depth ?? null,
  };
}

export async function savePresetRegexes(presetName, regexList, syncInUse = true) {
  const nextList = JSON.parse(JSON.stringify(Array.isArray(regexList) ? regexList : []));
  if (hasTH('updateTavernRegexesWith')) {
    await callTH('updateTavernRegexesWith', () => JSON.parse(JSON.stringify(nextList)), { type: 'preset', name: presetName });
    if (syncInUse && presetName !== 'in_use') {
      const loaded = hasTH('getLoadedPresetName') ? callTH('getLoadedPresetName') : '';
      if (loaded === presetName) {
        await callTH('updateTavernRegexesWith', () => JSON.parse(JSON.stringify(nextList)), { type: 'preset', name: 'in_use' });
      }
    }
    return;
  }
  if (hasTH('updatePresetWith')) {
    const applyFn = (preset) => {
      preset.extensions = preset.extensions || {};
      preset.extensions.regex_scripts = nextList.map(tavernRegexToRawScript);
      return preset;
    };
    await callTH('updatePresetWith', presetName, applyFn, { render: 'debounced' });
    if (syncInUse && presetName !== 'in_use') {
      const loaded = hasTH('getLoadedPresetName') ? callTH('getLoadedPresetName') : '';
      if (loaded === presetName) {
        await callTH('updatePresetWith', 'in_use', applyFn, { render: 'debounced' });
      }
    }
  }
}

export const PRESET_SETTING_FIELDS = [
  { key: 'max_context', label: '最大上下文 (Tokens)', type: 'number', min: 512, max: 2000000, step: 512 },
  { key: 'max_completion_tokens', label: '最大回复长度 (Tokens)', type: 'number', min: 16, max: 200000, step: 32 },
  { key: 'reply_count', label: '每次生成回复数', type: 'number', min: 1, max: 10, step: 1 },
  { key: 'should_stream', label: '流式传输 (Stream)', type: 'bool' },
  { key: 'temperature', label: '温度 (Temperature)', type: 'number', min: 0, max: 2, step: 0.05 },
  { key: 'top_p', label: 'Top P', type: 'number', min: 0, max: 1, step: 0.01 },
  { key: 'top_k', label: 'Top K', type: 'number', min: 0, max: 500, step: 1 },
  { key: 'min_p', label: 'Min P', type: 'number', min: 0, max: 1, step: 0.01 },
  { key: 'top_a', label: 'Top A', type: 'number', min: 0, max: 1, step: 0.01 },
  { key: 'repetition_penalty', label: '重复惩罚 (Rep Penalty)', type: 'number', min: 0, max: 2, step: 0.05 },
  { key: 'frequency_penalty', label: '频率惩罚 (Freq Penalty)', type: 'number', min: -2, max: 2, step: 0.05 },
  { key: 'presence_penalty', label: '存在惩罚 (Pres Penalty)', type: 'number', min: -2, max: 2, step: 0.05 },
  { key: 'seed', label: '随机种子 (-1 为随机)', type: 'number', min: -1, max: 2147483647, step: 1 },
  {
    key: 'reasoning_effort',
    label: '推理强度 (Reasoning Effort)',
    type: 'select',
    options: [
      { v: 'auto', t: '自动 (auto)' },
      { v: 'min', t: '最小 (min)' },
      { v: 'low', t: '低 (low)' },
      { v: 'medium', t: '中 (medium)' },
      { v: 'high', t: '高 (high)' },
      { v: 'max', t: '最大 (max)' },
    ],
  },
  { key: 'request_thoughts', label: '请求思考过程 (Request Thoughts)', type: 'bool' },
  { key: 'squash_system_messages', label: '压缩连续系统消息', type: 'bool' },
  { key: 'wrap_user_messages_in_quotes', label: '用引号包裹用户消息', type: 'bool' },
  { key: 'enable_function_calling', label: '启用函数调用 (Tool Use)', type: 'bool' },
  { key: 'enable_web_search', label: '启用网络搜索', type: 'bool' },
  { key: 'request_images', label: '允许模型返回图片', type: 'bool' },
  {
    key: 'allow_sending_images',
    label: '发送图片作为提示词',
    type: 'select',
    options: [
      { v: 'disabled', t: '禁用 (disabled)' },
      { v: 'auto', t: '自动 (auto)' },
      { v: 'low', t: '低精度 (low)' },
      { v: 'high', t: '高精度 (high)' },
    ],
  },
  { key: 'allow_sending_videos', label: '允许发送视频作为提示词', type: 'bool' },
  {
    key: 'character_name_prefix',
    label: '角色名称前缀模式',
    type: 'select',
    options: [
      { v: 'none', t: '不添加 (none)' },
      { v: 'default', t: '默认 (default)' },
      { v: 'content', t: '全部写入正文 (content)' },
      { v: 'completion', t: '写入 name 字段 (completion)' },
    ],
  },
];
