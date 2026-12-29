import { callTH, hasTH, getST, logWarn, notify, formatKeysInput } from './utils.js';
import { recordOpStep } from './dev-tools.js';
import { state } from './store.js';
import { CUSTOM_API_PREFIX, getCustomApiById, fetchCustomApiModels, sendCustomApiRequest } from './api-manager.js';
import { estimateTokens, resolveChannelInfo, getChannelQuotaWarningText, recordAiCall, recordChannelUsage } from './ai-usage-store.js';

function resolveApiMetaForLog(apiCfg) {
  const apiVal = String(apiCfg?.proxyPreset || '').trim();
  const customId = apiVal.startsWith(CUSTOM_API_PREFIX) ? apiVal.slice(CUSTOM_API_PREFIX.length) : '';
  const custom = customId ? getCustomApiById(customId) : null;
  let model = String(apiCfg?.model || '').trim();
  if (!model) {
    if (custom) model = String(custom.model || '').trim();
    else { try { model = String(getST()?.getChatCompletionModel?.() || '').trim(); } catch (e) {} }
  }
  const stSrc = !custom ? String(getST()?.chatCompletionSettings?.chat_completion_source || '').trim().toLowerCase() : '';
  const ch = resolveChannelInfo({
    apiId: customId,
    url: custom ? custom.baseUrl : '',
    bodyMeta: !custom ? { source: stSrc || 'tavern' } : null,
    isMainChat: !custom,
  });
  return {
    channelKey: ch.channelKey,
    apiName: custom ? custom.name : ch.label,
    model: model || '',
  };
}

export async function fetchModelsForApiTarget(apiValue) {
  const raw = String(apiValue || '').trim();
  recordOpStep('拉取 AI 模型列表', raw.startsWith(CUSTOM_API_PREFIX) ? raw : '跟随当前连接');
  if (raw.startsWith(CUSTOM_API_PREFIX)) {
    const models = await fetchCustomApiModels(raw.slice(CUSTOM_API_PREFIX.length));
    return { models, fetchedRemote: true };
  }
  const st = getST();
  const cc = st?.chatCompletionSettings;
  const src = String(cc?.chat_completion_source || '').toLowerCase();
  const stProxies = Array.isArray(cc?.proxies) ? cc.proxies : [];
  const activePx = !cc?.reverse_proxy && cc?.proxy_preset && cc.proxy_preset.toLowerCase() !== 'none'
    ? stProxies.find((p) => p?.name === cc.proxy_preset)
    : null;
  const models = [];
  const addModels = (list) => {
    (list || []).forEach((m) => {
      const v = String(m || '').trim();
      if (v && !models.includes(v)) models.push(v);
    });
  };
  try {
    const curM = st?.getChatCompletionModel?.();
    if (curM) addModels([curM]);
  } catch (e) {}

  let fetchedRemote = false;
  let lastErr = null;
  const remoteTarget = cc?.reverse_proxy
    ? { apiurl: cc.reverse_proxy, key: String(cc.proxy_password || '').trim() }
    : (activePx?.url
      ? { apiurl: activePx.url, key: String(activePx.password || '').trim() }
      : (src === 'custom' && cc?.custom_url
        ? { apiurl: cc.custom_url, key: '' }
        : null));

  if (remoteTarget?.apiurl && hasTH('getModelList') && (remoteTarget.key || models.length === 0)) {
    try {
      addModels(await callTH('getModelList', remoteTarget));
      fetchedRemote = true;
    } catch (e) { lastErr = e; }
  }
  if (models.length === 0 && lastErr) throw lastErr;
  return { models, fetchedRemote };
}

function createAiAbortError() {
  const err = new Error('已手动终止 AI 生成');
  err.isAiAborted = true;
  return err;
}

export function stopAiGenerationRequest(generationId) {
  if (!generationId || !hasTH('stopGenerationById')) return false;
  try {
    return !!callTH('stopGenerationById', generationId);
  } catch (e) {
    return false;
  }
}

function raceWithAbortSignal(promise, signal, onAbort) {
  if (!signal) return promise;
  if (signal.aborted) {
    if (typeof onAbort === 'function') {
      try { onAbort(); } catch (e) {}
    }
    return Promise.reject(createAiAbortError());
  }
  return new Promise((resolve, reject) => {
    const cleanup = () => signal.removeEventListener('abort', handleAbort);
    const handleAbort = () => {
      cleanup();
      if (typeof onAbort === 'function') {
        try { onAbort(); } catch (e) {}
      }
      reject(createAiAbortError());
    };
    signal.addEventListener('abort', handleAbort, { once: true });
    Promise.resolve(promise).then(
      (val) => { cleanup(); resolve(val); },
      (err) => { cleanup(); reject(err); },
    );
  });
}

async function runConfiguredAiRequest({ jbPrompts, systemPrompt, userPrompt, apiCfg, generationId, signal }) {
  if (signal?.aborted) throw createAiAbortError();
  const apiVal = String(apiCfg?.proxyPreset || '').trim();
  const overrideModel = String(apiCfg?.model || '').trim();

  if (apiVal.startsWith(CUSTOM_API_PREFIX)) {
    const st = getST();
    const messages = [
      ...(jbPrompts || []),
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userPrompt },
    ];
    const maxTokens = Number(st?.chatCompletionSettings?.openai_max_tokens) || 8192;
    return await raceWithAbortSignal(
      sendCustomApiRequest({
        apiId: apiVal.slice(CUSTOM_API_PREFIX.length),
        messages,
        modelOverride: overrideModel,
        maxTokens,
        signal,
      }),
      signal,
    );
  }

  if (!hasTH('generateRaw')) {
    throw new Error('当前酒馆助手版本不支持 generateRaw 接口');
  }
  const rawPromise = callTH('generateRaw', {
    user_input: userPrompt,
    should_stream: false,
    should_silence: true,
    max_chat_history: 0,
    ...(generationId ? { generation_id: generationId } : {}),
    custom_api: overrideModel ? { model: overrideModel } : undefined,
    ordered_prompts: [
      ...(jbPrompts || []),
      { role: 'system', content: systemPrompt },
      'user_input',
    ],
  });
  const rawResult = await raceWithAbortSignal(rawPromise, signal, () => {
    if (generationId) stopAiGenerationRequest(generationId);
  });
  return typeof rawResult === 'string' ? rawResult : (rawResult?.content || '');
}

export function extractJailbreakPrompts(jailbreakPresetName) {
  const name = String(jailbreakPresetName || '').trim();
  if (!name || !hasTH('getPreset')) return [];
  try {
    const preset = callTH('getPreset', name);
    const list = Array.isArray(preset?.prompts) ? preset.prompts : [];
    const out = [];
    list.forEach((p) => {
      if (!p || !p.enabled) return;
      const content = typeof p.content === 'string' ? p.content.trim() : '';
      if (!content) return;
      const role = ['system', 'user', 'assistant'].includes(p.role) ? p.role : 'system';
      out.push({ role, content });
    });
    return out;
  } catch (e) {
    logWarn(`加载破甲预设「${name}」失败，已忽略`, e);
    return [];
  }
}

function sanitizeJsonText(raw) {
  const s = String(raw || '');
  let out = '';
  let inString = false;
  let escaped = false;

  const peekNextNonWs = (fromIdx) => {
    let k = fromIdx;
    while (k < s.length) {
      const c = s[k];
      if (c === ' ' || c === '\t' || c === '\n' || c === '\r') { k++; continue; }
      if (c === '/' && s[k + 1] === '/') {
        k += 2;
        while (k < s.length && s[k] !== '\n') k++;
        continue;
      }
      if (c === '/' && s[k + 1] === '*') {
        const endIdx = s.indexOf('*/', k + 2);
        k = endIdx >= 0 ? endIdx + 2 : s.length;
        continue;
      }
      return c;
    }
    return '';
  };

  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (inString) {
      if (escaped) {
        const isValidEscape = ch === '"' || ch === '\\' || ch === '/'
          || ch === 'b' || ch === 'f' || ch === 'n' || ch === 'r' || ch === 't'
          || (ch === 'u' && /^[0-9a-fA-F]{4}$/.test(s.slice(i + 1, i + 5)));
        out += isValidEscape ? ch : `\\${ch}`;
        escaped = false;
        continue;
      }
      if (ch === '\\') {
        out += ch;
        escaped = true;
        continue;
      }
      if (ch === '"') {
        inString = false;
        out += ch;
        continue;
      }
      if (ch === '\n') { out += '\\n'; continue; }
      if (ch === '\r') {
        if (s[i + 1] === '\n') i++;
        out += '\\n';
        continue;
      }
      if (ch === '\t') { out += '\\t'; continue; }
      if (ch.charCodeAt(0) < 0x20) { out += ' '; continue; }
      out += ch;
      continue;
    }

    if (ch === '"') {
      inString = true;
      out += ch;
      continue;
    }
    if (ch === '/' && s[i + 1] === '/') {
      i += 2;
      while (i < s.length && s[i] !== '\n') i++;
      if (i < s.length) out += '\n';
      continue;
    }
    if (ch === '/' && s[i + 1] === '*') {
      const endIdx = s.indexOf('*/', i + 2);
      i = endIdx >= 0 ? endIdx + 1 : s.length;
      continue;
    }
    if (ch === ',') {
      const nextCh = peekNextNonWs(i + 1);
      if (nextCh === '}' || nextCh === ']') continue;
    }
    out += ch;
  }
  return out;
}

function recoverTruncatedEntriesJson(sanitized) {
  const arrMatch = sanitized.match(/"(?:entries|prompts|items|results|changes|edits|worldbook|regexes)"\s*:\s*\[/i);
  const startIdx = arrMatch
    ? (arrMatch.index + arrMatch[0].length)
    : (sanitized.trimStart().startsWith('[') ? sanitized.indexOf('[') + 1 : -1);
  if (startIdx <= 0) return null;

  const recovered = [];
  let inString = false;
  let escaped = false;
  let depth = 0;
  let objStart = -1;

  for (let i = startIdx; i < sanitized.length; i++) {
    const ch = sanitized[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') { inString = true; continue; }
    if (ch === '{') {
      if (depth === 0) objStart = i;
      depth++;
    } else if (ch === '}') {
      if (depth > 0) {
        depth--;
        if (depth === 0 && objStart >= 0) {
          try {
            const obj = JSON.parse(sanitized.slice(objStart, i + 1));
            if (obj && typeof obj === 'object') recovered.push(obj);
          } catch (e) {}
          objStart = -1;
        }
      }
    } else if (ch === ']' && depth === 0) {
      break;
    }
  }

  if (recovered.length === 0) return null;
  let summary = '';
  const sumMatch = sanitized.match(/"(?:summary|guide|explanation|instructions|note)"\s*:\s*"((?:[^"\\]|\\.)*)"/i);
  if (sumMatch) {
    try { summary = JSON.parse(`"${sumMatch[1]}"`); } catch (e) {}
  }
  return { summary, entries: recovered, _partialRecovered: true };
}

function tryParseFlexibleJson(raw) {
  const s = String(raw || '').trim();
  if (!s) return null;
  try {
    const v = JSON.parse(s);
    if (v && typeof v === 'object') return v;
  } catch (e) {}

  const sanitized = sanitizeJsonText(s);
  try {
    const v = JSON.parse(sanitized);
    if (v && typeof v === 'object') return v;
  } catch (e) {}

  return recoverTruncatedEntriesJson(sanitized);
}

function looksLikeAiEntry(obj) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return false;
  return typeof obj.content === 'string'
    || typeof obj.find_regex === 'string'
    || typeof obj.findRegex === 'string'
    || typeof obj.replace_string === 'string'
    || typeof obj.replaceString === 'string'
    || typeof obj.uidKey === 'string'
    || typeof obj.script_name === 'string'
    || (typeof obj.action === 'string' && (typeof obj.name === 'string' || typeof obj.script_name === 'string'))
    || (typeof obj.name === 'string' && (obj.keys !== undefined || obj.role !== undefined || obj.enabled !== undefined));
}

function extractEntriesFromParsed(parsed, depth = 0) {
  if (!parsed || typeof parsed !== 'object' || depth > 2) return null;
  if (Array.isArray(parsed)) {
    const items = parsed.filter((x) => x && typeof x === 'object');
    return items;
  }
  const preferredKeys = [
    'entries', 'prompts', 'items', 'results', 'changes',
    'edits', 'worldbook', 'regexes', 'list', 'output',
  ];
  for (let i = 0; i < preferredKeys.length; i++) {
    const val = parsed[preferredKeys[i]];
    if (Array.isArray(val)) return val.filter((x) => x && typeof x === 'object');
    if (val && typeof val === 'object') {
      const vals = Object.values(val).filter((x) => x && typeof x === 'object');
      if (vals.length > 0 && vals.every((x) => looksLikeAiEntry(x))) return vals;
    }
  }
  if (parsed.data !== undefined) {
    const nested = extractEntriesFromParsed(parsed.data, depth + 1);
    if (nested) return nested;
  }
  const anyEntryArray = Object.values(parsed).find(
    (v) => Array.isArray(v) && v.length > 0 && v.some((x) => looksLikeAiEntry(x)),
  );
  if (anyEntryArray) return anyEntryArray.filter((x) => x && typeof x === 'object');
  if (looksLikeAiEntry(parsed)) return [parsed];
  return null;
}

function scanBalancedJsonSpans(str) {
  const spans = [];
  let inString = false;
  let escaped = false;
  let depth = 0;
  let start = -1;
  let openCh = '';
  let closeCh = '';

  for (let i = 0; i < str.length; i++) {
    const ch = str[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      if (depth > 0) inString = true;
      continue;
    }
    if (depth === 0 && (ch === '{' || ch === '[')) {
      openCh = ch;
      closeCh = ch === '{' ? '}' : ']';
      start = i;
      depth = 1;
    } else if (depth > 0) {
      if (ch === openCh) depth++;
      else if (ch === closeCh) {
        depth--;
        if (depth === 0 && start >= 0) {
          spans.push({ start, end: i + 1, text: str.slice(start, i + 1) });
          start = -1;
        }
      }
    }
  }
  if (depth > 0 && start >= 0) {
    spans.push({ start, end: str.length, text: str.slice(start) });
  }
  return spans;
}

function extractEntryObjectsByKeyScan(raw) {
  const sanitized = sanitizeJsonText(raw);
  const found = [];
  const startRe = /\{\s*"(?:action|uidKey|script_name|name|index|id)"\s*:/g;
  let m;
  let minNextIdx = 0;
  while ((m = startRe.exec(sanitized)) !== null) {
    if (m.index < minNextIdx) continue;
    let inString = false;
    let escaped = false;
    let depth = 0;
    let endIdx = -1;
    for (let i = m.index; i < sanitized.length; i++) {
      const ch = sanitized[i];
      if (inString) {
        if (escaped) escaped = false;
        else if (ch === '\\') escaped = true;
        else if (ch === '"') inString = false;
        continue;
      }
      if (ch === '"') { inString = true; continue; }
      if (ch === '{') depth++;
      else if (ch === '}') {
        depth--;
        if (depth === 0) {
          endIdx = i + 1;
          break;
        }
      }
    }
    if (endIdx > m.index) {
      try {
        const obj = JSON.parse(sanitized.slice(m.index, endIdx));
        if (looksLikeAiEntry(obj)) {
          found.push(obj);
          minNextIdx = endIdx;
        }
      } catch (e) {}
    }
  }
  return found;
}

function extractSummaryFromRawJson(raw) {
  const sumMatch = sanitizeJsonText(raw).match(/"(?:summary|guide|explanation|instructions|note)"\s*:\s*"((?:[^"\\]|\\.)*)"/i);
  if (!sumMatch) return '';
  try { return JSON.parse(`"${sumMatch[1]}"`); } catch (e) { return ''; }
}

export function extractAiEditResponse(rawText) {
  const text = String(rawText || '').trim();
  if (!text) throw new Error('AI 返回内容为空');

  const stripped = text.replace(/<(think|thinking|thought)>[\s\S]*?<\/\1>/ig, '').trim();
  const scanSources = stripped && stripped !== text ? [stripped, text] : [text];

  let best = null;
  const consider = (parsed, spanStart, spanEnd, srcText) => {
    if (!parsed || typeof parsed !== 'object') return;
    const entries = extractEntriesFromParsed(parsed);
    let score = 1;
    if (Array.isArray(entries)) {
      if (entries.length > 0) {
        score = entries.some((x) => looksLikeAiEntry(x)) ? 100 + entries.length : 50 + entries.length;
      } else {
        score = 10;
      }
      if (parsed._partialRecovered) score -= 5;
    }
    if (!best || score > best.score) {
      best = { parsed, entries, spanStart, spanEnd, srcText, score };
    }
  };

  for (let si = 0; si < scanSources.length; si++) {
    const src = scanSources[si];
    const direct = tryParseFlexibleJson(src);
    if (direct) consider(direct, 0, src.length, src);

    const fenceRe = /```(?:json)?\s*([\s\S]*?)```/ig;
    let m;
    while ((m = fenceRe.exec(src)) !== null) {
      const cand = tryParseFlexibleJson(m[1]);
      if (cand) consider(cand, m.index, m.index + m[0].length, src);
    }

    if (!best || best.score < 50) {
      const unclosedFence = src.match(/```(?:json)?\s*([\s\S]*)$/i);
      if (unclosedFence && !/```/.test(unclosedFence[1])) {
        const cand = tryParseFlexibleJson(unclosedFence[1]);
        if (cand) consider(cand, unclosedFence.index, src.length, src);
      }
    }

    if (!best || best.score < 50) {
      const spans = scanBalancedJsonSpans(src);
      const collectedEntries = [];
      for (let k = 0; k < spans.length; k++) {
        const sp = spans[k];
        if (sp.text.length < 4) continue;
        const cand = tryParseFlexibleJson(sp.text);
        if (!cand) continue;
        if (looksLikeAiEntry(cand) && !Array.isArray(cand)) {
          collectedEntries.push(cand);
        } else {
          consider(cand, sp.start, sp.end, src);
        }
      }
      if (collectedEntries.length > 0) {
        consider({
          summary: extractSummaryFromRawJson(src),
          entries: collectedEntries,
          _partialRecovered: true,
        }, -1, -1, src);
      }
    }

    if (!best || !Array.isArray(best.entries) || best.entries.length <= 1) {
      const scannedEntries = extractEntryObjectsByKeyScan(src);
      if (scannedEntries.length > (best?.entries?.length || 0)) {
        consider({
          summary: extractSummaryFromRawJson(src),
          entries: scannedEntries,
          _partialRecovered: true,
        }, -1, -1, src);
      }
    }

    if (best && best.score >= 50) break;
  }

  if (!best) {
    throw new Error('AI 未返回有效的 JSON 结构，请尝试调整提示词或模型');
  }

  const { parsed, entries, spanStart, spanEnd, srcText } = best;
  const summaryParts = [];
  if (!Array.isArray(parsed)) {
    const jsonSummary = parsed.summary ?? parsed.guide ?? parsed.explanation ?? parsed.instructions ?? parsed.note ?? '';
    if (typeof jsonSummary === 'string' && jsonSummary.trim()) {
      summaryParts.push(jsonSummary.trim());
    }
  }
  if (parsed._partialRecovered) {
    summaryParts.push('（提示：AI 响应存在局部格式异常或被截断，已自动恢复全部完整生成的条目）');
  }
  if (!parsed._partialRecovered && spanStart >= 0 && spanEnd > spanStart && srcText) {
    const outside = `${srcText.slice(0, spanStart)}\n${srcText.slice(spanEnd)}`.replace(/```(?:json)?|```/ig, '').trim();
    if (outside && !summaryParts.some((p) => p === outside)) {
      summaryParts.push(outside);
    }
  }

  return {
    entries,
    summary: summaryParts.join('\n\n').trim(),
  };
}

export async function runAiPresetEdit({ selectedItems = [], referenceItems = [], externalRefText = '', instruction, apiCfg, generationId, signal }) {
  const hasTargets = Array.isArray(selectedItems) && selectedItems.length > 0;
  const hasRefs = Array.isArray(referenceItems) && referenceItems.length > 0;
  if (!hasTargets && !hasRefs) {
    throw new Error('请至少勾选一个待编辑条目或参考条目');
  }
  const cleanInstruction = String(instruction || '').trim();
  if (!cleanInstruction) {
    throw new Error('请输入对条目的修改或生成指令');
  }

  const inputPayload = (selectedItems || []).map((it) => ({
    uidKey: it.uidKey,
    index: it.index + 1,
    id: it.prompt.id,
    name: it.prompt.name || it.prompt.id,
    role: it.prompt.role || 'system',
    enabled: !!it.prompt.enabled,
    content: typeof it.prompt.content === 'string' ? it.prompt.content : '',
  }));

  const refPayload = (referenceItems || []).map((it) => {
    if (it.kind === 'chatFloor' || it.message) {
      const msg = it.message || it;
      return {
        sourceType: 'chat_floor',
        floorId: it.floorId ?? msg.message_id,
        role: it.role || msg.role || 'assistant',
        speaker: it.speaker || msg.name || '',
        content: typeof msg.message === 'string' ? msg.message : '',
      };
    }
    if (it.kind === 'persona' || it.persona) {
      const per = it.persona || it;
      return {
        sourceType: 'user_persona',
        name: per.name || it.sourceName || '',
        title: per.title || '',
        isCurrent: !!it.isCurrent,
        description: typeof per.description === 'string' ? per.description : '',
      };
    }
    if (it.kind === 'regex' || it.regex) {
      const r = it.regex || it;
      return {
        sourceType: 'preset_regex',
        sourceName: it.sourceName || '',
        index: typeof it.index === 'number' ? it.index + 1 : undefined,
        script_name: r.script_name || r.id,
        enabled: !!r.enabled,
        find_regex: typeof r.find_regex === 'string' ? r.find_regex : '',
        replace_string: typeof r.replace_string === 'string' ? r.replace_string : '',
      };
    }
    if (it.kind === 'worldbook' || it.entry) {
      const e = it.entry || it;
      return {
        sourceType: 'worldbook',
        sourceName: it.sourceName || it.bookName || '',
        index: typeof it.index === 'number' ? it.index + 1 : undefined,
        name: e.name || `条目 #${e.uid}`,
        keys: formatKeysInput(e.strategy?.keys),
        enabled: !!e.enabled,
        content: typeof e.content === 'string' ? e.content : '',
      };
    }
    const p = it.prompt || it;
    return {
      sourceType: 'preset',
      sourceName: it.sourceName || '',
      index: typeof it.index === 'number' ? it.index + 1 : undefined,
      listName: it.listName || 'prompts',
      name: p.name || p.id,
      role: p.role || 'system',
      enabled: !!p.enabled,
      content: typeof p.content === 'string' ? p.content : '',
    };
  });

  const systemPrompt = [
    '你是一个专业的 SillyTavern (酒馆) 预设提示词工程助手。',
    '用户会提供修改/编写指令、待编辑预设提示词条目（可选）以及供上下文参考的条目（可选）。',
    '你可以修改待编辑条目（action: "update"），也可以根据用户指令新增提示词条目（action: "add"）。',
    '输出要求（必须严格遵守）：',
    '1. 必须输出一个合法的 JSON 对象（推荐置于 ```json ... ``` 代码块中），根结构严格为：{"summary": "整体说明与配置指导（可选）", "entries": [条目对象1, 条目对象2, ...]}。即使只有 1 个条目也必须放入 "entries" 数组中，切勿省略 "entries" 键。',
    '2. 提示词条目对象格式：{"action": "update"|"add", "uidKey": "修改时填原样uidKey；新增时留空", "listName": "prompts"|"prompts_unused", "name": "条目名", "role": "system|user|assistant", "enabled": true, "content": "完整正文", "note": "说明"}',
    '3. 保持 JSON 语法绝对合法：字符串内的换行必须转义为 \\n、双引号转义为 \\"，不得出现尾部多余逗号；修改原条目时必须完整保留 uidKey，不要把只读参考条目当作原条目输出为 update。',
  ].join('\n');

  const blocks = [`【指令需求】\n${cleanInstruction}`];
  if (String(externalRefText || '').trim()) {
    blocks.push(`【外部粘贴参考信息】\n${String(externalRefText).trim()}`);
  }
  if (refPayload.length > 0) {
    blocks.push(`【参考条目（仅作上下文/风格/结构参考，请勿直接修改）】\n${JSON.stringify(refPayload, null, 2)}`);
  }
  if (inputPayload.length > 0) {
    blocks.push(`【待编辑条目列表 JSON】\n${JSON.stringify(inputPayload, null, 2)}`);
  } else {
    blocks.push('【待编辑条目列表 JSON】\n[]（未勾选待修改的原条目，请根据指令需求与参考条目生成 action: "add" 的新条目）');
  }
  const userPrompt = blocks.join('\n\n');

  const apiMeta = resolveApiMetaForLog(apiCfg);
  const quotaWarn = getChannelQuotaWarningText(apiMeta.channelKey, apiMeta.apiName, { consume: true });
  if (quotaWarn) notify('warning', `${quotaWarn}（本次仍继续执行，可在 API 管理调整）`);
  recordOpStep('发送 AI 预设编辑请求', `待编辑 ${inputPayload.length} 项 / 参考 ${refPayload.length} 项`);
  const jbPrompts = extractJailbreakPrompts(apiCfg?.jailbreakPreset);
  const targetName = state.modal?.type === 'presetDetail' ? (state.modal.presetName || '') : '';
  const startedAt = Date.now();
  const promptTokens = estimateTokens(`${systemPrompt}\n${userPrompt}`);
  let replyText = '';
  try {
    replyText = await runConfiguredAiRequest({ jbPrompts, systemPrompt, userPrompt, apiCfg, generationId, signal });
  } catch (err) {
    if (err?.isAiAborted || err?.name === 'AbortError') {
      recordChannelUsage({ channelKey: apiMeta.channelKey, label: apiMeta.apiName, originKind: 'plugin', status: 'abort', totalTokens: promptTokens });
    } else {
      recordAiCall({
        source: 'preset', targetName, channelKey: apiMeta.channelKey, apiName: apiMeta.apiName, model: apiMeta.model,
        durationMs: Date.now() - startedAt, status: 'error', promptTokens,
        errorText: err?.message || String(err), rawReply: err?.rawReply || '',
      });
    }
    throw err;
  }

  try {
    const { entries: list, summary } = extractAiEditResponse(replyText);
    if (!list || list.length === 0) {
      throw new Error('AI 返回的 entries 数组为空或格式不符合要求');
    }

    const byUidKey = new Map((selectedItems || []).map((it) => [it.uidKey, it]));
    const results = [];
    list.forEach((out) => {
      if (!out || typeof out !== 'object') return;
      const explicitAdd = out.action === 'add' || out.isNew === true;
      const outName = (typeof out.name === 'string' ? out.name : '').trim();
      const idxCands = (!explicitAdd && out.index !== undefined && !Number.isNaN(Number(out.index)))
        ? (selectedItems || []).filter((x) => (x.index + 1) === Number(out.index))
        : [];
      const nameCands = (!explicitAdd && outName)
        ? (selectedItems || []).filter((x) => (x.prompt?.name || x.prompt?.id) === outName)
        : [];
      const match = !explicitAdd
        ? (byUidKey.get(out.uidKey)
          || (selectedItems || []).find((x) => out.id && x.prompt?.id === out.id && (x.index + 1) === Number(out.index))
          || (selectedItems || []).find((x) => out.id && x.prompt?.id === out.id)
          || (idxCands.length === 1 ? idxCands[0] : null)
          || (nameCands.length === 1 ? nameCands[0] : null))
        : null;

    if (!match) {
      results.push({
        itemType: 'prompt',
        uidKey: `ai_new::${results.length}`,
        isAiNew: true,
        writeMode: 'add',
        targetList: out.listName === 'prompts_unused' ? 'prompts_unused' : 'prompts',
        listName: out.listName === 'prompts_unused' ? 'prompts_unused' : 'prompts',
        index: -1,
        oldPrompt: null,
        newName: typeof out.name === 'string' && out.name.trim() ? out.name.trim() : `AI 新增条目 #${results.length + 1}`,
        newRole: ['system', 'user', 'assistant'].includes(out.role) ? out.role : 'system',
        newEnabled: typeof out.enabled === 'boolean' ? out.enabled : true,
        newContent: typeof out.content === 'string' ? out.content : '',
        note: typeof out.note === 'string' ? out.note : '',
        accepted: true,
      });
      return;
    }

    results.push({
      itemType: 'prompt',
      uidKey: match.uidKey,
      isAiNew: false,
      writeMode: 'overwrite',
      targetList: match.listName,
      listName: match.listName,
      index: match.index,
      oldPrompt: JSON.parse(JSON.stringify(match.prompt)),
      newName: typeof out.name === 'string' && out.name.trim() ? out.name.trim() : (match.prompt.name || match.prompt.id),
      newRole: ['system', 'user', 'assistant'].includes(out.role) ? out.role : (match.prompt.role || 'system'),
      newEnabled: typeof out.enabled === 'boolean' ? out.enabled : !!match.prompt.enabled,
      newContent: typeof out.content === 'string' ? out.content : (match.prompt.content || ''),
      note: typeof out.note === 'string' ? out.note : '',
      accepted: true,
    });
  });

    if (results.length === 0) {
      throw new Error('AI 未返回有效条目结果，请重试');
    }
    recordAiCall({
      source: 'preset', targetName, channelKey: apiMeta.channelKey, apiName: apiMeta.apiName, model: apiMeta.model,
      durationMs: Date.now() - startedAt, status: 'ok',
      promptTokens, completionTokens: estimateTokens(replyText),
      resultCount: results.length, summary, rawReply: replyText,
      recoverable: true,
      recoveryPayload: { type: 'pmAiEdit', presetName: targetName, summary, rawReply: replyText, results },
    });
    return { rawReply: replyText, summary, results };
  } catch (err) {
    if (err && typeof err === 'object' && !err.rawReply) err.rawReply = replyText;
    recordAiCall({
      source: 'preset', targetName, channelKey: apiMeta.channelKey, apiName: apiMeta.apiName, model: apiMeta.model,
      durationMs: Date.now() - startedAt, status: 'error',
      promptTokens, completionTokens: estimateTokens(replyText),
      errorText: err?.message || String(err), rawReply: replyText,
    });
    throw err;
  }
}

export async function runAiWorldbookEdit({ selectedItems = [], referenceItems = [], externalRefText = '', instruction, apiCfg, generationId, signal }) {
  const hasTargets = Array.isArray(selectedItems) && selectedItems.length > 0;
  const hasRefs = Array.isArray(referenceItems) && referenceItems.length > 0;
  if (!hasTargets && !hasRefs) {
    throw new Error('请至少勾选一个待编辑世界书条目或参考条目');
  }
  const cleanInstruction = String(instruction || '').trim();
  if (!cleanInstruction) {
    throw new Error('请输入对世界书条目的修改或生成指令');
  }

  const inputPayload = (selectedItems || []).map((it) => ({
    index: it.index,
    uid: it.entry.uid,
    name: it.entry.name || `条目 #${it.entry.uid}`,
    enabled: !!it.entry.enabled,
    strategyType: it.entry.strategy?.type || 'selective',
    keys: formatKeysInput(it.entry.strategy?.keys),
    content: typeof it.entry.content === 'string' ? it.entry.content : '',
  }));

  const refPayload = (referenceItems || []).map((it) => {
    if (it.kind === 'chatFloor' || it.message) {
      const msg = it.message || it;
      return {
        sourceType: 'chat_floor',
        floorId: it.floorId ?? msg.message_id,
        role: it.role || msg.role || 'assistant',
        speaker: it.speaker || msg.name || '',
        content: typeof msg.message === 'string' ? msg.message : '',
      };
    }
    if (it.kind === 'persona' || it.persona) {
      const per = it.persona || it;
      return {
        sourceType: 'user_persona',
        name: per.name || it.sourceName || '',
        title: per.title || '',
        isCurrent: !!it.isCurrent,
        description: typeof per.description === 'string' ? per.description : '',
      };
    }
    if (it.kind === 'regex' || it.regex) {
      const r = it.regex || it;
      return {
        sourceType: 'preset_regex',
        sourceName: it.sourceName || '',
        index: typeof it.index === 'number' ? it.index + 1 : undefined,
        script_name: r.script_name || r.id,
        enabled: !!r.enabled,
        find_regex: typeof r.find_regex === 'string' ? r.find_regex : '',
        replace_string: typeof r.replace_string === 'string' ? r.replace_string : '',
      };
    }
    if (it.kind === 'preset' || it.prompt) {
      const p = it.prompt || it;
      return {
        sourceType: 'preset',
        sourceName: it.sourceName || '',
        index: typeof it.index === 'number' ? it.index + 1 : undefined,
        listName: it.listName || 'prompts',
        name: p.name || p.id,
        role: p.role || 'system',
        enabled: !!p.enabled,
        content: typeof p.content === 'string' ? p.content : '',
      };
    }
    const e = it.entry || it;
    return {
      sourceType: 'worldbook',
      sourceName: it.sourceName || it.bookName || '',
      index: it.index,
      name: e.name || `条目 #${e.uid}`,
      strategyType: e.strategy?.type || 'selective',
      keys: formatKeysInput(e.strategy?.keys),
      enabled: !!e.enabled,
      content: typeof e.content === 'string' ? e.content : '',
    };
  });

  const systemPrompt = [
    '你是一个专业的 SillyTavern (酒馆) 世界书 (Lorebook / World Info) 编写与编辑助手。',
    '用户会提供修改/编写指令、待编辑世界书条目（可选）以及参考条目（可选）。',
    '你可以修改待编辑条目（action: "update"），也可以根据需求新增世界书条目（action: "add"）。',
    '输出要求（必须严格遵守）：',
    '1. 必须输出一个合法的 JSON 对象（推荐置于 ```json ... ``` 代码块中），根结构严格包含 "entries" 数组；如需提供整体修改说明、触发策略建议、使用/配置指导信息或注意事项，请写入根字段 "summary"。',
    '2. 格式为：{"summary": "整体说明与指导信息（可选）", "entries": [{"action": "update"|"add", "index": 原样数字index(新增填-1), "uid": 原样数字uid(新增填-1), "name": "条目标题", "enabled": true, "strategyType": "selective"|"constant"|"vectorized", "keys": "逗号分隔的关键词字符串", "content": "完整正文", "note": "本条目的修改说明或指导"}]}',
    '3. strategyType 说明："selective" 为绿灯（关键词触发，默认），"constant" 为蓝灯（常驻激活，无需关键词），"vectorized" 为向量化；若需要创建或改为蓝灯/常驻条目，请将 strategyType 设为 "constant"。',
    '4. 修改原条目时必须完整保留 index 与 uid；若不需更改触发策略或关键词，请原样保留 strategyType 与 keys 字段。',
    '5. 保持 JSON 语法绝对合法：字符串内的换行必须转义为 \\n、双引号转义为 \\"，不得出现尾部多余逗号。',
  ].join('\n');

  const blocks = [`【指令需求】\n${cleanInstruction}`];
  if (String(externalRefText || '').trim()) {
    blocks.push(`【外部粘贴参考信息】\n${String(externalRefText).trim()}`);
  }
  if (refPayload.length > 0) {
    blocks.push(`【参考条目（仅作上下文/世界观/格式参考，请勿直接修改）】\n${JSON.stringify(refPayload, null, 2)}`);
  }
  if (inputPayload.length > 0) {
    blocks.push(`【待编辑世界书条目 JSON】\n${JSON.stringify(inputPayload, null, 2)}`);
  } else {
    blocks.push('【待编辑世界书条目 JSON】\n[]（未勾选待修改的原条目，请根据指令需求与参考条目生成 action: "add" 的新条目）');
  }
  const userPrompt = blocks.join('\n\n');

  const apiMeta = resolveApiMetaForLog(apiCfg);
  const quotaWarn = getChannelQuotaWarningText(apiMeta.channelKey, apiMeta.apiName, { consume: true });
  if (quotaWarn) notify('warning', `${quotaWarn}（本次仍继续执行，可在 API 管理调整）`);
  recordOpStep('发送 AI 世界书编辑请求', `待编辑 ${inputPayload.length} 项 / 参考 ${refPayload.length} 项`);
  const jbPrompts = extractJailbreakPrompts(apiCfg?.jailbreakPreset);
  const targetName = state.modal?.type === 'worldbookDetail' ? (state.modal.bookName || '') : '';
  const startedAt = Date.now();
  const promptTokens = estimateTokens(`${systemPrompt}\n${userPrompt}`);
  let replyText = '';
  try {
    replyText = await runConfiguredAiRequest({ jbPrompts, systemPrompt, userPrompt, apiCfg, generationId, signal });
  } catch (err) {
    if (err?.isAiAborted || err?.name === 'AbortError') {
      recordChannelUsage({ channelKey: apiMeta.channelKey, label: apiMeta.apiName, originKind: 'plugin', status: 'abort', totalTokens: promptTokens });
    } else {
      recordAiCall({
        source: 'worldbook', targetName, channelKey: apiMeta.channelKey, apiName: apiMeta.apiName, model: apiMeta.model,
        durationMs: Date.now() - startedAt, status: 'error', promptTokens,
        errorText: err?.message || String(err), rawReply: err?.rawReply || '',
      });
    }
    throw err;
  }

  try {
    const { entries: list, summary } = extractAiEditResponse(replyText);
    if (!list || list.length === 0) {
      throw new Error('AI 返回的 entries 数组为空或格式不符合要求');
    }

    const byIndex = new Map((selectedItems || []).map((it) => [it.index, it]));
    const byUid = new Map((selectedItems || []).map((it) => [it.entry.uid, it]));
    const results = [];
    list.forEach((out) => {
      if (!out || typeof out !== 'object') return;
      const explicitAdd = out.action === 'add' || out.isNew === true;
      const outName = typeof out.name === 'string' ? out.name.trim() : '';
      const nameCands = (!explicitAdd && outName)
        ? (selectedItems || []).filter((x) => (x.entry?.name || '') === outName)
        : [];
      const match = !explicitAdd
        ? (byIndex.get(Number(out.index)) || byUid.get(Number(out.uid)) || (nameCands.length === 1 ? nameCands[0] : null))
        : null;

    const parseStrategyType = (rawVal, fallback = 'selective') => {
      const s = String(rawVal || '').trim().toLowerCase();
      if (!s) return fallback;
      if (s === 'constant' || s === 'blue' || s === '蓝灯' || s === '常驻') return 'constant';
      if (s === 'selective' || s === 'green' || s === '绿灯' || s === '关键词') return 'selective';
      if (s === 'vectorized' || s === 'vector' || s === '向量' || s === '向量化') return 'vectorized';
      return fallback;
    };
    const rawStrategyType = out.strategyType ?? out.strategy_type ?? out.type ?? out.strategy?.type;

    if (!match) {
      results.push({
        index: -1,
        uid: -1,
        isAiNew: true,
        writeMode: 'add',
        oldContent: '',
        oldKeys: '',
        oldStrategyType: '',
        newName: typeof out.name === 'string' && out.name.trim() ? out.name.trim() : `AI 新增世界书条目 #${results.length + 1}`,
        newEnabled: typeof out.enabled === 'boolean' ? out.enabled : true,
        newStrategyType: parseStrategyType(rawStrategyType, 'selective'),
        newKeys: typeof out.keys === 'string' ? out.keys : '',
        newContent: typeof out.content === 'string' ? out.content : '',
        note: typeof out.note === 'string' ? out.note : '',
        accepted: true,
      });
      return;
    }

    const oldStype = match.entry.strategy?.type || 'selective';
    results.push({
      index: match.index,
      uid: match.entry.uid,
      isAiNew: false,
      writeMode: 'overwrite',
      oldContent: match.entry.content || '',
      oldKeys: formatKeysInput(match.entry.strategy?.keys),
      oldStrategyType: oldStype,
      newName: typeof out.name === 'string' && out.name.trim() ? out.name.trim() : (match.entry.name || `条目 #${match.entry.uid}`),
      newEnabled: typeof out.enabled === 'boolean' ? out.enabled : !!match.entry.enabled,
      newStrategyType: parseStrategyType(rawStrategyType, oldStype),
      newKeys: typeof out.keys === 'string' ? out.keys : formatKeysInput(match.entry.strategy?.keys),
      newContent: typeof out.content === 'string' ? out.content : (match.entry.content || ''),
      note: typeof out.note === 'string' ? out.note : '',
      accepted: true,
    });
  });

    if (results.length === 0) {
      throw new Error('AI 未返回有效世界书条目结果，请重试');
    }
    recordAiCall({
      source: 'worldbook', targetName, channelKey: apiMeta.channelKey, apiName: apiMeta.apiName, model: apiMeta.model,
      durationMs: Date.now() - startedAt, status: 'ok',
      promptTokens, completionTokens: estimateTokens(replyText),
      resultCount: results.length, summary, rawReply: replyText,
      recoverable: true,
      recoveryPayload: { type: 'wbAiEdit', bookName: targetName, summary, rawReply: replyText, results },
    });
    return { rawReply: replyText, summary, results };
  } catch (err) {
    if (err && typeof err === 'object' && !err.rawReply) err.rawReply = replyText;
    recordAiCall({
      source: 'worldbook', targetName, channelKey: apiMeta.channelKey, apiName: apiMeta.apiName, model: apiMeta.model,
      durationMs: Date.now() - startedAt, status: 'error',
      promptTokens, completionTokens: estimateTokens(replyText),
      errorText: err?.message || String(err), rawReply: replyText,
    });
    throw err;
  }
}

export async function runAiMvuUpdate({
  currentStatData,
  oldMvuData = null,
  targetFloor = null,
  charName = '',
  messages,
  truncatedSnippet,
  ruleEntries,
  instruction,
  apiCfg,
  generationId,
  signal,
}) {
  const systemPrompt = [
    '你是一个专业的 SillyTavern (酒馆) MVU (MagVarUpdate) 变量状态更新助手。',
    '请根据当前变量状态、变量规则、近期剧情正文以及用户的补充要求，输出需要执行的变量更新命令。',
    '输出规范：',
    '1. 仅输出包装在 <UpdateVariable>...</UpdateVariable> 标签内的更新命令，不要输出多余闲聊或剧情正文。',
    '2. 可用命令格式（路径直接写 stat_data 下的字段路径，不要带 stat_data. 前缀）：',
    '   - _.set(\'路径\', 新值); // 或 _.set(\'路径\', 旧值, 新值);',
    '   - _.add(\'路径\', 增减数值);',
    '   - _.insert(\'路径\', 新元素); // 或 _.insert(\'路径\', \'键或索引\', 值);',
    '   - _.delete(\'路径\'); // 或 _.delete(\'路径\', \'键或索引\');',
    '   - _.move(\'原路径\', \'新路径\');',
    '3. 严格遵守原变量的数据类型与结构；若原变量是 [值, "说明"] 格式，请使用 _.set(\'路径\', 新值) 或 _.add(\'路径\', 增量) 以保留说明。',
    '4. 若提供了被截断的更新片段，请承接该片段修复并补全剩余变更，避免重复已写完且无需重复累加的 _.add 操作。',
  ].join('\n');

  const blocks = [
    `【当前变量状态 (stat_data)】\n${JSON.stringify(currentStatData || {}, null, 2)}`,
  ];

  if (Array.isArray(ruleEntries) && ruleEntries.length > 0) {
    const rulesText = ruleEntries
      .map((r) => `--- ${r.bookName} / ${r.name} ---\n${r.content}`)
      .join('\n\n');
    blocks.push(`【变量更新规则参考】\n${rulesText}`);
  }

  if (Array.isArray(messages) && messages.length > 0) {
    const msgText = messages.map((msg) => {
      const cleaned = String(msg.message || '').replace(/<UpdateVariable[\s\S]*$/i, '').trim();
      return `[#${msg.message_id} ${msg.role}${msg.name ? ` (${msg.name})` : ''}]\n${cleaned || msg.message || ''}`;
    }).join('\n\n');
    blocks.push(`【近期剧情正文】\n${msgText}`);
  }

  if (String(truncatedSnippet || '').trim()) {
    blocks.push(`【正文中的更新命令/截断片段（请检查并补全）】\n${truncatedSnippet.trim()}`);
  }

  if (String(instruction || '').trim()) {
    blocks.push(`【用户补充要求】\n${instruction.trim()}`);
  }

  const apiMeta = resolveApiMetaForLog(apiCfg);
  const quotaWarn = getChannelQuotaWarningText(apiMeta.channelKey, apiMeta.apiName, { consume: true });
  if (quotaWarn) notify('warning', `${quotaWarn}（本次仍继续执行，可在 API 管理调整）`);
  const userPromptStr = blocks.join('\n\n');
  recordOpStep('发送 AI MVU 更新请求', `消息 ${messages?.length || 0} 条 / 规则 ${ruleEntries?.length || 0} 条`);
  const jbPrompts = extractJailbreakPrompts(apiCfg?.jailbreakPreset);
  const startedAt = Date.now();
  const promptTokens = estimateTokens(`${systemPrompt}\n${userPromptStr}`);
  const targetLabel = `${charName ? `${charName} ` : ''}#${targetFloor ?? '-'}`;
  let replyText = '';
  try {
    replyText = await runConfiguredAiRequest({
      jbPrompts,
      systemPrompt,
      userPrompt: userPromptStr,
      apiCfg,
      generationId,
      signal,
    });
  } catch (err) {
    if (err?.isAiAborted || err?.name === 'AbortError') {
      recordChannelUsage({ channelKey: apiMeta.channelKey, label: apiMeta.apiName, originKind: 'plugin', status: 'abort', totalTokens: promptTokens });
    } else {
      recordAiCall({
        source: 'mvu', targetName: targetLabel, channelKey: apiMeta.channelKey, apiName: apiMeta.apiName, model: apiMeta.model,
        durationMs: Date.now() - startedAt, status: 'error', promptTokens,
        errorText: err?.message || String(err), rawReply: err?.rawReply || '',
      });
    }
    throw err;
  }
  if (!String(replyText).trim()) {
    throw new Error('AI 返回内容为空');
  }
  recordAiCall({
    source: 'mvu', targetName: targetLabel, channelKey: apiMeta.channelKey, apiName: apiMeta.apiName, model: apiMeta.model,
    durationMs: Date.now() - startedAt, status: 'ok',
    promptTokens, completionTokens: estimateTokens(replyText),
    resultCount: 1, rawReply: replyText,
    recoverable: typeof targetFloor === 'number' && targetFloor >= 0 && !!oldMvuData,
    recoveryPayload: (typeof targetFloor === 'number' && targetFloor >= 0 && oldMvuData) ? {
      type: 'mvuAiUpdate',
      targetFloor,
      charName,
      oldMvuData: JSON.parse(JSON.stringify(oldMvuData)),
      rawReply: replyText,
    } : null,
  });
  return { rawReply: replyText };
}

export async function runAiPersonaEdit({
  persona = null,
  templateText = '',
  referenceItems = [],
  externalRefText = '',
  characterContext = '',
  includeCurrentPersona = true,
  instruction,
  apiCfg,
  generationId,
  signal,
}) {
  const cleanInstruction = String(instruction || '').trim();
  const cleanTpl = String(templateText || '').trim();
  if (!cleanInstruction && !cleanTpl) {
    throw new Error('请输入人设生成/修改指令，或选择一个人设参考模板');
  }

  const systemPrompt = [
    '你是一个专业的 SillyTavern (酒馆) 用户人设 (User Persona) 编写与优化助手。',
    '你会根据用户的指令、可选的「人设参考模板」格式规范、可选的参考条目（如世界书设定、预设或其他人设）与当前人设/角色卡背景信息，生成或改写一个高质量、可直接使用的 User 人设。',
    '输出要求（必须严格遵守）：',
    '1. 必须输出一个合法的 JSON 对象（推荐置于 ```json ... ``` 代码块中），格式严格为：',
    '   {"summary": "本次人设调整说明（可选）", "name": "人设显示名称", "title": "人设头衔/备注（可选）", "description": "完整人设描述正文"}',
    '2. 若用户指定了「人设参考模板」，请严格遵循模板的栏目结构、排版格式与风格来组织 description 内容。',
    '3. 若是修改现有人设，请保留原人设中未要求改动的核心信息与名称；若用户要求新建或重写，可根据需求完善。',
    '4. 保持 JSON 语法绝对合法：字符串内的换行必须转义为 \\n、双引号转义为 \\"，不得出现尾部多余逗号。',
  ].join('\n');

  const blocks = [];
  if (cleanInstruction) {
    blocks.push(`【修改 / 生成指令】\n${cleanInstruction}`);
  } else {
    blocks.push('【修改 / 生成指令】\n请严格按照下方提供的人设参考模板结构，整理、补全并生成清晰完整的人设信息。');
  }

  if (cleanTpl) {
    blocks.push(`【人设参考模板（请按此结构/风格组织正文）】\n${cleanTpl}`);
  }
  if (String(externalRefText || '').trim()) {
    blocks.push(`【外部粘贴参考信息】\n${String(externalRefText).trim()}`);
  }

  const refPayload = (referenceItems || []).map((it) => {
    if (it.kind === 'worldbook' || it.entry) {
      const e = it.entry || it;
      return {
        sourceType: 'worldbook',
        sourceName: it.sourceName || it.bookName || '',
        name: e.name || `条目 #${e.uid}`,
        keys: formatKeysInput(e.strategy?.keys),
        content: typeof e.content === 'string' ? e.content : '',
      };
    }
    if (it.kind === 'persona' || it.persona) {
      const per = it.persona || it;
      return {
        sourceType: 'user_persona',
        name: per.name || it.sourceName || '',
        title: per.title || '',
        description: typeof per.description === 'string' ? per.description : '',
      };
    }
    if (it.kind === 'regex' || it.regex) {
      const r = it.regex || it;
      return {
        sourceType: 'preset_regex',
        sourceName: it.sourceName || '',
        script_name: r.script_name || r.id,
        find_regex: typeof r.find_regex === 'string' ? r.find_regex : '',
        replace_string: typeof r.replace_string === 'string' ? r.replace_string : '',
      };
    }
    const p = it.prompt || it;
    return {
      sourceType: 'preset',
      sourceName: it.sourceName || '',
      name: p.name || p.id,
      content: typeof p.content === 'string' ? p.content : '',
    };
  });
  if (refPayload.length > 0) {
    blocks.push(`【参考条目（仅作世界观/设定/风格参考，请勿照抄无关字段）】\n${JSON.stringify(refPayload, null, 2)}`);
  }

  if (includeCurrentPersona && persona) {
    blocks.push(`【当前待编辑人设】\n${JSON.stringify({
      name: persona.name || '',
      title: persona.title || '',
      description: persona.description || '',
    }, null, 2)}`);
  }

  if (String(characterContext || '').trim()) {
    blocks.push(`【当前角色卡背景参考（仅作世界观契合参考）】\n${characterContext.trim()}`);
  }

  const userPrompt = blocks.join('\n\n');
  const apiMeta = resolveApiMetaForLog(apiCfg);
  const quotaWarn = getChannelQuotaWarningText(apiMeta.channelKey, apiMeta.apiName, { consume: true });
  if (quotaWarn) notify('warning', `${quotaWarn}（本次仍继续执行，可在 API 管理调整）`);
  const targetLabel = persona?.name || '新建/生成人设';
  recordOpStep('发送 AI User人设编辑请求', targetLabel);
  const jbPrompts = extractJailbreakPrompts(apiCfg?.jailbreakPreset);
  const startedAt = Date.now();
  const promptTokens = estimateTokens(`${systemPrompt}\n${userPrompt}`);
  let replyText = '';
  try {
    replyText = await runConfiguredAiRequest({ jbPrompts, systemPrompt, userPrompt, apiCfg, generationId, signal });
  } catch (err) {
    if (err?.isAiAborted || err?.name === 'AbortError') {
      recordChannelUsage({ channelKey: apiMeta.channelKey, label: apiMeta.apiName, originKind: 'plugin', status: 'abort', totalTokens: promptTokens });
    } else {
      recordAiCall({
        source: 'persona', targetName: targetLabel, channelKey: apiMeta.channelKey, apiName: apiMeta.apiName, model: apiMeta.model,
        durationMs: Date.now() - startedAt, status: 'error', promptTokens,
        errorText: err?.message || String(err), rawReply: err?.rawReply || '',
      });
    }
    throw err;
  }

  try {
    const stripped = String(replyText || '').replace(/<(think|thinking|thought)>[\s\S]*?<\/\1>/ig, '').trim();
    if (!stripped) throw new Error('AI 返回内容为空');

    let parsed = tryParseFlexibleJson(stripped);
    if (!parsed) {
      const fence = stripped.match(/```(?:json)?\s*([\s\S]*?)```/i);
      if (fence) parsed = tryParseFlexibleJson(fence[1]);
    }
    if (!parsed) {
      const spans = scanBalancedJsonSpans(stripped);
      for (let i = 0; i < spans.length; i++) {
        const cand = tryParseFlexibleJson(spans[i].text);
        if (cand && (typeof cand.description === 'string' || typeof cand.name === 'string')) {
          parsed = cand;
          break;
        }
      }
    }

    let resultObj;
    let summaryStr = '';
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const desc = typeof parsed.description === 'string'
        ? parsed.description
        : (typeof parsed.content === 'string' ? parsed.content : '');
      summaryStr = typeof parsed.summary === 'string' ? parsed.summary.trim() : '';
      resultObj = {
        name: typeof parsed.name === 'string' && parsed.name.trim() ? parsed.name.trim() : (persona?.name || '新User人设'),
        title: typeof parsed.title === 'string' ? parsed.title.trim() : (persona?.title || ''),
        description: desc || stripped,
      };
    } else {
      summaryStr = 'AI 未返回 JSON 格式，已自动提取正文作为人设描述。';
      resultObj = {
        name: persona?.name || '新User人设',
        title: persona?.title || '',
        description: stripped,
      };
    }
    recordAiCall({
      source: 'persona', targetName: targetLabel, channelKey: apiMeta.channelKey, apiName: apiMeta.apiName, model: apiMeta.model,
      durationMs: Date.now() - startedAt, status: 'ok',
      promptTokens, completionTokens: estimateTokens(replyText),
      resultCount: 1, summary: summaryStr, rawReply: replyText,
      recoverable: true,
      recoveryPayload: {
        type: 'personaAiEdit',
        avatarId: persona?.avatar_id || '',
        personaName: persona?.name || '',
        oldPersona: persona ? { name: persona.name || '', title: persona.title || '', description: persona.description || '' } : null,
        result: resultObj,
        summary: summaryStr,
        rawReply: replyText,
      },
    });
    return { rawReply: replyText, summary: summaryStr, result: resultObj };
  } catch (err) {
    if (err && typeof err === 'object' && !err.rawReply) err.rawReply = replyText;
    recordAiCall({
      source: 'persona', targetName: targetLabel, channelKey: apiMeta.channelKey, apiName: apiMeta.apiName, model: apiMeta.model,
      durationMs: Date.now() - startedAt, status: 'error',
      promptTokens, completionTokens: estimateTokens(replyText),
      errorText: err?.message || String(err), rawReply: replyText,
    });
    throw err;
  }
}

export async function runAiRegexEdit({
  selectedItems = [],
  referenceItems = [],
  externalRefText = '',
  instruction,
  scopeLabel = '',
  apiCfg,
  generationId,
  signal,
}) {
  const cleanInstruction = String(instruction || '').trim();
  if (!cleanInstruction) throw new Error('请输入正则修改或生成指令');

  const inputPayload = (selectedItems || []).map((it) => ({
    uidKey: it.uidKey,
    index: it.index + 1,
    id: it.regex.id,
    script_name: it.regex.script_name || it.regex.id,
    enabled: !!it.regex.enabled,
    find_regex: typeof it.regex.find_regex === 'string' ? it.regex.find_regex : '',
    replace_string: typeof it.regex.replace_string === 'string' ? it.regex.replace_string : '',
    source: it.regex.source || { user_input: false, ai_output: true, slash_command: false, world_info: false, reasoning: false },
    destination: it.regex.destination || { display: true, prompt: false },
    run_on_edit: it.regex.run_on_edit !== undefined ? !!it.regex.run_on_edit : true,
    min_depth: it.regex.min_depth ?? null,
    max_depth: it.regex.max_depth ?? null,
    trim_strings: Array.isArray(it.regex.trim_strings) ? it.regex.trim_strings : [],
  }));

  const refPayload = (referenceItems || []).map((it) => {
    if (it.kind === 'chatFloor' || it.message) {
      const msg = it.message || it;
      return {
        sourceType: 'chat_floor',
        floorId: it.floorId ?? msg.message_id,
        role: it.role || msg.role || 'assistant',
        speaker: it.speaker || msg.name || '',
        content: typeof msg.message === 'string' ? msg.message : '',
      };
    }
    if (it.kind === 'regex' || it.regex) {
      const r = it.regex || it;
      return {
        sourceType: 'regex',
        sourceName: it.sourceName || '',
        script_name: r.script_name || r.id,
        find_regex: typeof r.find_regex === 'string' ? r.find_regex : '',
        replace_string: typeof r.replace_string === 'string' ? r.replace_string : '',
      };
    }
    if (it.kind === 'worldbook' || it.entry) {
      const e = it.entry || it;
      return { sourceType: 'worldbook', sourceName: it.sourceName || '', name: e.name || '', content: e.content || '' };
    }
    if (it.kind === 'persona' || it.persona) {
      const per = it.persona || it;
      return { sourceType: 'persona', name: per.name || '', description: per.description || '' };
    }
    const p = it.prompt || it;
    return { sourceType: 'preset', sourceName: it.sourceName || '', name: p.name || '', content: p.content || '' };
  });

  const systemPrompt = [
    `你是一个专业的 SillyTavern (酒馆) 正则表达式与前端美化卡片助手。当前作用域：${scopeLabel || '正则管理'}。`,
    '你可以修改待编辑正则（action: "update"），也可以根据用户需求新增正则（action: "add"）。',
    '输出要求（必须严格遵守）：',
    '1. 必须输出合法 JSON 对象（推荐置于 ```json ... ``` 代码块中），根结构严格为：{"summary": "整体说明（可选）", "entries": [正则对象1, 正则对象2, ...]}。即使只有 1 条正则也必须放入 "entries" 数组中。',
    '2. 需要新增或修改多条正则时，每条正则必须是 "entries" 数组中独立的一个对象，严禁把多条正则合并塞进同一个对象的 find_regex 或 replace_string 中。',
    '3. 正则对象格式：{"action": "update"|"add", "uidKey": "修改时填原样uidKey；新增留空", "script_name": "正则名称", "enabled": true, "find_regex": "查找正则表达式", "replace_string": "替换文本/HTML", "source": {"user_input": false, "ai_output": true, "slash_command": false, "world_info": false, "reasoning": false}, "destination": {"display": true, "prompt": false}, "run_on_edit": true, "min_depth": null, "max_depth": null, "trim_strings": [], "note": "说明"}。',
    '4. destination 语义：display=true 表示格式化前端显示（对应酒馆 markdownOnly=true），prompt=true 表示格式化发送给模型的提示词（对应酒馆 promptOnly=true）；两者均为 true 表示同时生效。min_depth / max_depth 为整数或 null（不限制深度）。',
    '5. 确保 JSON 转义合法：find_regex 中的反斜杠必须双写转义（如 \\\\s、\\\\d、\\\\w、\\\\.），换行转义为 \\n，双引号转义为 \\"，不得有多余尾逗号。',
    '6. 修改原条目时必须完整保留 uidKey，不要把只读参考条目当作原条目输出为 update。',
  ].join('\n');

  const blocks = [`【指令需求】\n${cleanInstruction}`];
  if (String(externalRefText || '').trim()) {
    blocks.push(`【外部粘贴参考信息】\n${String(externalRefText).trim()}`);
  }
  if (refPayload.length > 0) {
    blocks.push(`【参考条目（仅作上下文参考）】\n${JSON.stringify(refPayload, null, 2)}`);
  }
  blocks.push(inputPayload.length > 0
    ? `【待编辑正则列表 JSON】\n${JSON.stringify(inputPayload, null, 2)}`
    : '【待编辑正则列表 JSON】\n[]（请根据需求生成 action: "add" 的新正则）');

  const apiMeta = resolveApiMetaForLog(apiCfg);
  const quotaWarn = getChannelQuotaWarningText(apiMeta.channelKey, apiMeta.apiName, { consume: true });
  if (quotaWarn) notify('warning', `${quotaWarn}（本次仍继续执行，可在 API 管理调整）`);
  const userPromptStr = blocks.join('\n\n');
  recordOpStep('发送 AI 正则编辑请求', `待编辑 ${inputPayload.length} 项 / 参考 ${refPayload.length} 项`);
  const jbPrompts = extractJailbreakPrompts(apiCfg?.jailbreakPreset);
  const scopeType = state.modal?.type === 'regexManager' ? (state.modal.scopeType || 'global') : 'global';
  const presetName = state.modal?.type === 'regexManager' ? (state.modal.presetName || '') : '';
  const startedAt = Date.now();
  const promptTokens = estimateTokens(`${systemPrompt}\n${userPromptStr}`);
  let replyText = '';
  try {
    replyText = await runConfiguredAiRequest({
      jbPrompts,
      systemPrompt,
      userPrompt: userPromptStr,
      apiCfg,
      generationId,
      signal,
    });
  } catch (err) {
    if (err?.isAiAborted || err?.name === 'AbortError') {
      recordChannelUsage({ channelKey: apiMeta.channelKey, label: apiMeta.apiName, originKind: 'plugin', status: 'abort', totalTokens: promptTokens });
    } else {
      recordAiCall({
        source: 'regex', targetName: scopeLabel || scopeType, scopeType, channelKey: apiMeta.channelKey, apiName: apiMeta.apiName, model: apiMeta.model,
        durationMs: Date.now() - startedAt, status: 'error', promptTokens,
        errorText: err?.message || String(err), rawReply: err?.rawReply || '',
      });
    }
    throw err;
  }

  try {
    const { entries: list, summary } = extractAiEditResponse(replyText);
    if (!list || list.length === 0) throw new Error('AI 未返回有效的正则结果');
    const parseNullableDepth = (rawVal, fallback = null) => {
      if (rawVal === undefined) return fallback;
      if (rawVal === null || rawVal === '') return null;
      const n = Number(rawVal);
      return Number.isFinite(n) ? Math.floor(n) : fallback;
    };
    const parseRegexSource = (out, fallback) => {
      const base = Object.assign({ user_input: false, ai_output: true, slash_command: false, world_info: false, reasoning: false }, fallback || {});
      if (out.source && typeof out.source === 'object') {
        ['user_input', 'ai_output', 'slash_command', 'world_info', 'reasoning'].forEach((k) => {
          if (typeof out.source[k] === 'boolean') base[k] = out.source[k];
        });
        return base;
      }
      if (Array.isArray(out.placement)) {
        const ps = out.placement.map(Number);
        return {
          user_input: ps.includes(1),
          ai_output: ps.includes(2),
          slash_command: ps.includes(3),
          world_info: ps.includes(5),
          reasoning: ps.includes(6),
        };
      }
      return base;
    };
    const parseRegexDestination = (out, fallback) => {
      const base = Object.assign({ display: true, prompt: false }, fallback || {});
      if (out.destination && typeof out.destination === 'object') {
        if (typeof out.destination.display === 'boolean') base.display = out.destination.display;
        if (typeof out.destination.prompt === 'boolean') base.prompt = out.destination.prompt;
        return base;
      }
      const hasMd = typeof out.markdownOnly === 'boolean' || typeof out.markdown_only === 'boolean';
      const hasPr = typeof out.promptOnly === 'boolean' || typeof out.prompt_only === 'boolean';
      if (hasMd || hasPr) {
        const md = typeof out.markdownOnly === 'boolean' ? out.markdownOnly : !!out.markdown_only;
        const pr = typeof out.promptOnly === 'boolean' ? out.promptOnly : !!out.prompt_only;
        return {
          display: !pr,
          prompt: !md,
        };
      }
      return base;
    };
    const parseTrimStrings = (out, fallback = []) => {
      const raw = out.trim_strings ?? out.trimStrings;
      if (Array.isArray(raw)) return raw.map((s) => String(s ?? '')).filter((s) => s.length > 0);
      return Array.isArray(fallback) ? fallback.slice() : [];
    };

    const byUidKey = new Map((selectedItems || []).map((it) => [it.uidKey, it]));
    const results = [];
    list.forEach((out) => {
      if (!out || typeof out !== 'object') return;
      const explicitAdd = out.action === 'add' || out.isNew === true;
      const match = !explicitAdd
        ? (byUidKey.get(out.uidKey) || (selectedItems || []).find((x) => out.id && x.regex?.id === out.id))
        : null;
      const rawName = typeof out.script_name === 'string' ? out.script_name : (typeof out.name === 'string' ? out.name : '');
      const rawFind = out.find_regex ?? out.findRegex;
      const rawRep = out.replace_string ?? out.replaceString;
      const rawMinDepth = out.min_depth !== undefined ? out.min_depth : out.minDepth;
      const rawMaxDepth = out.max_depth !== undefined ? out.max_depth : out.maxDepth;
      const rawRunOnEdit = out.run_on_edit !== undefined ? out.run_on_edit : out.runOnEdit;
      if (!match) {
        results.push({
          itemType: 'regex',
          uidKey: `ai_new::${results.length}`,
          isAiNew: true,
          writeMode: 'add',
          index: -1,
          oldRegex: null,
          newName: rawName.trim() || `AI 新增正则 #${results.length + 1}`,
          newEnabled: typeof out.enabled === 'boolean' ? out.enabled : true,
          newFindRegex: typeof rawFind === 'string' ? rawFind : '',
          newReplaceString: typeof rawRep === 'string' ? rawRep : '',
          newSource: parseRegexSource(out, null),
          newDestination: parseRegexDestination(out, null),
          newRunOnEdit: typeof rawRunOnEdit === 'boolean' ? rawRunOnEdit : true,
          newMinDepth: parseNullableDepth(rawMinDepth, null),
          newMaxDepth: parseNullableDepth(rawMaxDepth, null),
          newTrimStrings: parseTrimStrings(out, []),
          note: typeof out.note === 'string' ? out.note : '',
          accepted: true,
        });
      } else {
        const mr = match.regex;
        results.push({
          itemType: 'regex',
          uidKey: match.uidKey,
          isAiNew: false,
          writeMode: 'overwrite',
          index: match.index,
          oldRegex: JSON.parse(JSON.stringify(mr)),
          newName: rawName.trim() || (mr.script_name || mr.id),
          newEnabled: typeof out.enabled === 'boolean' ? out.enabled : !!mr.enabled,
          newFindRegex: typeof rawFind === 'string' ? rawFind : (mr.find_regex || ''),
          newReplaceString: typeof rawRep === 'string' ? rawRep : (mr.replace_string || ''),
          newSource: parseRegexSource(out, mr.source),
          newDestination: parseRegexDestination(out, mr.destination),
          newRunOnEdit: typeof rawRunOnEdit === 'boolean' ? rawRunOnEdit : (mr.run_on_edit !== undefined ? !!mr.run_on_edit : true),
          newMinDepth: parseNullableDepth(rawMinDepth, mr.min_depth ?? null),
          newMaxDepth: parseNullableDepth(rawMaxDepth, mr.max_depth ?? null),
          newTrimStrings: parseTrimStrings(out, mr.trim_strings),
          note: typeof out.note === 'string' ? out.note : '',
          accepted: true,
        });
      }
    });
    if (results.length === 0) throw new Error('AI 未返回有效正则条目');
    recordAiCall({
      source: 'regex', targetName: scopeLabel || scopeType, scopeType, channelKey: apiMeta.channelKey, apiName: apiMeta.apiName, model: apiMeta.model,
      durationMs: Date.now() - startedAt, status: 'ok',
      promptTokens, completionTokens: estimateTokens(replyText),
      resultCount: results.length, summary, rawReply: replyText,
      recoverable: true,
      recoveryPayload: { type: 'regexAiEdit', scopeType, presetName, scopeLabel, summary, rawReply: replyText, results },
    });
    return { rawReply: replyText, summary, results };
  } catch (err) {
    if (err && typeof err === 'object' && !err.rawReply) err.rawReply = replyText;
    recordAiCall({
      source: 'regex', targetName: scopeLabel || scopeType, scopeType, channelKey: apiMeta.channelKey, apiName: apiMeta.apiName, model: apiMeta.model,
      durationMs: Date.now() - startedAt, status: 'error',
      promptTokens, completionTokens: estimateTokens(replyText),
      errorText: err?.message || String(err), rawReply: replyText,
    });
    throw err;
  }
}

export async function runAiGenerateAliases({ items = [], apiCfg, generationId, signal }) {
  const validItems = (Array.isArray(items) ? items : [])
    .filter((it) => it && it.key && String(it.name || '').trim())
    .map((it, idx) => ({ idx, key: it.key, name: String(it.name).trim() }));
  if (validItems.length === 0) throw new Error('当前方案没有可生成别名的条目');
  const cleanItems = validItems.map(({ idx, name }) => ({ idx, name }));

  const systemPrompt = [
    '你是一个界面文案精简助手。请将下列酒馆条目名称精简为适合窄浮窗展示的中文短别名。',
    '要求：',
    '1. 每条别名控制在 2~8 个汉字或等效短词，保留核心语义，去掉序号、版本号、装饰符号、括号说明与冗余前缀。',
    '2. 仅输出合法 JSON 对象：{"aliases": [{"idx": 0, "alias": "短别名"}, ...]}，不要输出任何多余解释。',
    '3. 确保 idx 与输入完全一致，且每条都要有结果。',
  ].join('\n');

  const userPrompt = JSON.stringify(cleanItems, null, 2);
  const apiMeta = resolveApiMetaForLog(apiCfg);
  const quotaWarn = getChannelQuotaWarningText(apiMeta.channelKey, apiMeta.apiName, { consume: true });
  if (quotaWarn) notify('warning', `${quotaWarn}（本次仍继续执行，可在 API 管理调整）`);
  recordOpStep('发送 AI 短别名精简请求', `条目 ${cleanItems.length} 个（仅名称）`);
  const jbPrompts = extractJailbreakPrompts(apiCfg?.jailbreakPreset);
  const startedAt = Date.now();
  const promptTokens = estimateTokens(`${systemPrompt}\n${userPrompt}`);
  const targetName = `批量短别名 (${cleanItems.length})`;
  let replyText = '';
  try {
    replyText = await runConfiguredAiRequest({
      jbPrompts,
      systemPrompt,
      userPrompt,
      apiCfg,
      generationId,
      signal,
    });
  } catch (err) {
    if (err?.isAiAborted || err?.name === 'AbortError') {
      recordChannelUsage({ channelKey: apiMeta.channelKey, label: apiMeta.apiName, originKind: 'plugin', status: 'abort', totalTokens: promptTokens });
    } else {
      recordAiCall({
        source: 'alias', targetName, channelKey: apiMeta.channelKey, apiName: apiMeta.apiName, model: apiMeta.model,
        durationMs: Date.now() - startedAt, status: 'error', promptTokens,
        errorText: err?.message || String(err), rawReply: err?.rawReply || '',
      });
    }
    throw err;
  }

  try {
    const stripped = String(replyText || '').replace(/<(think|thinking|thought)>[\s\S]*?<\/\1>/ig, '').trim();
    let parsed = tryParseFlexibleJson(stripped);
    if (!parsed) {
      const fence = stripped.match(/```(?:json)?\s*([\s\S]*?)```/i);
      if (fence) parsed = tryParseFlexibleJson(fence[1]);
    }
    if (!parsed) {
      const spans = scanBalancedJsonSpans(stripped);
      for (let i = 0; i < spans.length; i++) {
        const cand = tryParseFlexibleJson(spans[i].text);
        if (cand && (Array.isArray(cand) || Array.isArray(cand.aliases))) {
          parsed = cand;
          break;
        }
      }
    }
    const arr = Array.isArray(parsed) ? parsed : (Array.isArray(parsed?.aliases) ? parsed.aliases : (Array.isArray(parsed?.entries) ? parsed.entries : null));
    if (!arr || arr.length === 0) throw new Error('AI 未返回有效的别名 JSON');

    const aliasMap = {};
    arr.forEach((entry) => {
      if (!entry || typeof entry !== 'object') return;
      const idx = Number(entry.idx);
      const alias = String(entry.alias || '').trim().slice(0, 18);
      if (!Number.isNaN(idx) && validItems[idx]?.key && alias) {
        aliasMap[validItems[idx].key] = alias;
      }
    });
    if (Object.keys(aliasMap).length === 0) throw new Error('未能解析出任何有效短别名');
    recordAiCall({
      source: 'alias', targetName, channelKey: apiMeta.channelKey, apiName: apiMeta.apiName, model: apiMeta.model,
      durationMs: Date.now() - startedAt, status: 'ok',
      promptTokens, completionTokens: estimateTokens(replyText),
      resultCount: Object.keys(aliasMap).length, rawReply: replyText,
    });
    return aliasMap;
  } catch (err) {
    if (err && typeof err === 'object' && !err.rawReply) err.rawReply = replyText;
    recordAiCall({
      source: 'alias', targetName, channelKey: apiMeta.channelKey, apiName: apiMeta.apiName, model: apiMeta.model,
      durationMs: Date.now() - startedAt, status: 'error',
      promptTokens, completionTokens: estimateTokens(replyText),
      errorText: err?.message || String(err), rawReply: replyText,
    });
    throw err;
  }
}

export async function runAiTagRepair({
  originalText,
  prevAiText = '',
  floorId = null,
  speaker = '',
  rules = [],
  extraInstruction = '',
  apiCfg,
  generationId,
  signal,
}) {
  const srcText = String(originalText || '');
  if (!srcText.trim()) throw new Error('待修复的正文为空');
  const ruleList = Array.isArray(rules) ? rules : [];
  if (ruleList.length === 0) throw new Error('请至少勾选一条标签规则');

  const ruleText = ruleList.map((r, idx) => {
    const head = `[${idx + 1}] (${r.sourceLabel || r.source || '规则'}) ${r.name || '未命名'}`;
    if (r.source === 'presetRegex' || r.source === 'charRegex') {
      const parts = [];
      if (r.findRegex) parts.push(`查找正则: ${r.findRegex}`);
      if (r.replaceString) parts.push(`替换参考: ${r.replaceString}`);
      return `${head}\n${parts.join('\n') || '（空）'}`;
    }
    return `${head}\n${r.content || '（空）'}`;
  }).join('\n\n');

  const systemPrompt = [
    '你是一个精准的 SillyTavern (酒馆) AI 回复标签修复助手。',
    '你的唯一任务是：对照用户提供的「标签规则（正则与预设条目）」以及可选的「上一轮 AI 回复参考」，补全或修正【待修复 AI 回复原文】中缺失、未闭合、拼写错误或格式不规范的结构标签（如思维链、正文、状态栏等 XML/自定义标签）。',
    '必须严格遵守以下铁律：',
    '1. 绝对不要改动、重写、润色、扩写、删减、翻译或重排任何原文正文内容与标点符号！仅允许插入、补全或修正标签本身。',
    '2. 若提供了上一轮 AI 回复，仅将其作为标签结构、顺序与命名格式的参考，严禁把上一轮的任何正文内容混入本次输出。',
    '3. 若原文中的标签已经完整规范且无需修复，请原样输出原文。',
    '4. 直接输出修复后的完整回复文本，不要添加任何解释、前缀、后缀或多余的 Markdown 代码块包裹。',
  ].join('\n');

  const blocks = [
    `【标签规则参考】\n${ruleText}`,
  ];
  const prevTrim = String(prevAiText || '').trim();
  if (prevTrim) {
    blocks.push(`【上一轮 AI 回复参考（仅参考标签结构与格式，严禁混入其正文）】\n${prevTrim}`);
  }
  if (String(extraInstruction || '').trim()) {
    blocks.push(`【补充修复要求】\n${String(extraInstruction).trim()}`);
  }
  blocks.push(`【待修复 AI 回复原文】\n${srcText}`);
  const userPrompt = blocks.join('\n\n');

  const apiMeta = resolveApiMetaForLog(apiCfg);
  const quotaWarn = getChannelQuotaWarningText(apiMeta.channelKey, apiMeta.apiName, { consume: true });
  if (quotaWarn) notify('warning', `${quotaWarn}（本次仍继续执行，可在 API 管理调整）`);
  recordOpStep('发送 AI 正文标签修复请求', `规则 ${ruleList.length} 条`);
  const jbPrompts = extractJailbreakPrompts(apiCfg?.jailbreakPreset);
  const startedAt = Date.now();
  const promptTokens = estimateTokens(`${systemPrompt}\n${userPrompt}`);
  let replyText = '';
  try {
    replyText = await runConfiguredAiRequest({
      jbPrompts,
      systemPrompt,
      userPrompt,
      apiCfg,
      generationId,
      signal,
    });
  } catch (err) {
    if (err?.isAiAborted || err?.name === 'AbortError') {
      recordChannelUsage({ channelKey: apiMeta.channelKey, label: apiMeta.apiName, originKind: 'plugin', status: 'abort', totalTokens: promptTokens });
    } else {
      recordAiCall({
        source: 'tagRepair', targetName: floorId !== null ? `楼层 #${floorId}` : '最新 AI 楼层', channelKey: apiMeta.channelKey, apiName: apiMeta.apiName, model: apiMeta.model,
        durationMs: Date.now() - startedAt, status: 'error', promptTokens,
        errorText: err?.message || String(err), rawReply: err?.rawReply || '',
      });
    }
    throw err;
  }

  let repairedText = String(replyText || '');
  // 若原文没有外层代码围栏但模型误包了一层，自动剥离
  const srcTrim = srcText.trim();
  if (!srcTrim.startsWith('```')) {
    const fenced = repairedText.trim().match(/^```(?:[a-zA-Z0-9_-]*)\n([\s\S]*?)\n```$/);
    if (fenced) repairedText = fenced[1];
  }
  if (!repairedText.trim()) {
    const err = new Error('AI 返回的修复结果为空');
    err.rawReply = replyText;
    throw err;
  }

  recordAiCall({
    source: 'tagRepair', targetName: floorId !== null ? `楼层 #${floorId}` : '最新 AI 楼层', channelKey: apiMeta.channelKey, apiName: apiMeta.apiName, model: apiMeta.model,
    durationMs: Date.now() - startedAt, status: 'ok',
    promptTokens, completionTokens: estimateTokens(replyText),
    resultCount: 1, rawReply: replyText,
    recoverable: typeof floorId === 'number' && floorId >= 0,
    recoveryPayload: (typeof floorId === 'number' && floorId >= 0) ? {
      type: 'tagRepair',
      floorId,
      speaker: speaker || 'AI',
      originalText: srcText,
      repairedText,
    } : null,
  });
  return { rawReply: replyText, repairedText };
}

export async function runAiGenerateGroups({
  items = [],
  instruction = '',
  includeSummary = false,
  generateAliases = false,
  apiCfg,
  generationId,
  signal,
}) {
  const validItems = (Array.isArray(items) ? items : [])
    .filter((it) => it && it.key && it.ref)
    .map((it, idx) => ({
      idx,
      key: it.key,
      ref: it.ref,
      type: it.type || it.ref.type || 'preset',
      name: String(it.name || it.key).trim(),
      enabled: !!it.enabled,
      folder: String(it.folder || '').trim(),
      brief: includeSummary ? String(it.brief || '').trim().slice(0, 80) : '',
    }));
  if (validItems.length === 0) throw new Error('所选来源下没有可用于规划分组的条目');

  const compactInput = validItems.map((it) => {
    const row = { idx: it.idx, name: it.name, type: it.type, on: it.enabled ? 1 : 0 };
    if (it.folder) row.folder = it.folder;
    if (includeSummary && it.brief) row.brief = it.brief;
    return row;
  });

  const cleanInst = String(instruction || '').trim();
  const systemPrompt = [
    '你是一个专业的 SillyTavern (酒馆) 控制台分组架构规划助手。',
    '你会收到一份条目清单（仅含 idx、name、type、on 及可选 folder/brief），请结合用户偏好将其科学地归类为易用的控制分组。',
    '输出要求（必须严格遵守）：',
    '1. 仅输出合法 JSON 对象（推荐置于 ```json ... ``` 代码块中），格式严格为：',
    generateAliases
      ? '   {"summary": "整体分组思路（1~2句）", "groups": [{"name": "分组名", "mode": "multi"|"single", "layout": "list"|"chips"|"segmented", "color": "#6366f1"|"#10b981"|"#f59e0b"|"#ef4444"|"#ec4899"|"#06b6d4"|"#8b5cf6"|"", "note": "简短说明(可选)", "items": [idx1, idx2]}], "aliases": [{"idx": 0, "alias": "2~8字短别名"}]}'
      : '   {"summary": "整体分组思路（1~2句）", "groups": [{"name": "分组名", "mode": "multi"|"single", "layout": "list"|"chips"|"segmented", "color": "#6366f1"|"#10b981"|"#f59e0b"|"#ef4444"|"#ec4899"|"#06b6d4"|"#8b5cf6"|"", "note": "简短说明(可选)", "items": [idx1, idx2]}]}',
    '2. mode 建议：互斥切换（如文风/字数/视角/难度）用 "single"，可叠加开关用 "multi"。',
    '3. layout 建议：2~4 个互斥项用 "segmented"，高频短名开关用 "chips"，条目较多或名称较长用 "list"。',
    '4. items 数组只能填写输入清单中真实存在的整数 idx，严禁编造或修改索引；尽量过滤掉纯装饰分隔行，把功能条目合理归组；每组条目不要为空。',
    ...(generateAliases ? ['5. aliases 要求：为归入分组的条目同步生成 2~8 字精简中文短别名，去除序号、版本与装饰符号；保持 JSON 语法绝对合法，不得出现尾逗号。'] : ['5. 保持 JSON 语法绝对合法，不得出现尾逗号。']),
  ].join('\n');

  const userPrompt = [
    cleanInst ? `【用户分组偏好】\n${cleanInst}` : '【用户分组偏好】\n按功能语义自动合理归类，兼顾手机端快捷操作体验。',
    `【条目清单 (${compactInput.length} 项)】\n${JSON.stringify(compactInput)}`,
  ].join('\n\n');

  const apiMeta = resolveApiMetaForLog(apiCfg);
  const quotaWarn = getChannelQuotaWarningText(apiMeta.channelKey, apiMeta.apiName, { consume: true });
  if (quotaWarn) notify('warning', `${quotaWarn}（本次仍继续执行，可在 API 管理调整）`);
  recordOpStep('发送 AI 智能分组请求', `条目 ${compactInput.length} 个`);
  const jbPrompts = extractJailbreakPrompts(apiCfg?.jailbreakPreset);
  const startedAt = Date.now();
  const promptTokens = estimateTokens(`${systemPrompt}\n${userPrompt}`);
  const targetName = `AI 智能分组 (${compactInput.length})`;
  let replyText = '';
  try {
    replyText = await runConfiguredAiRequest({
      jbPrompts,
      systemPrompt,
      userPrompt,
      apiCfg,
      generationId,
      signal,
    });
  } catch (err) {
    if (err?.isAiAborted || err?.name === 'AbortError') {
      recordChannelUsage({ channelKey: apiMeta.channelKey, label: apiMeta.apiName, originKind: 'plugin', status: 'abort', totalTokens: promptTokens });
    } else {
      recordAiCall({
        source: 'groupPlan', targetName, channelKey: apiMeta.channelKey, apiName: apiMeta.apiName, model: apiMeta.model,
        durationMs: Date.now() - startedAt, status: 'error', promptTokens,
        errorText: err?.message || String(err), rawReply: err?.rawReply || '',
      });
    }
    throw err;
  }

  try {
    const stripped = String(replyText || '').replace(/<(think|thinking|thought)>[\s\S]*?<\/\1>/ig, '').trim();
    let parsed = tryParseFlexibleJson(stripped);
    if (!parsed) {
      const fence = stripped.match(/```(?:json)?\s*([\s\S]*?)```/i);
      if (fence) parsed = tryParseFlexibleJson(fence[1]);
    }
    if (!parsed) {
      const spans = scanBalancedJsonSpans(stripped);
      for (let i = 0; i < spans.length; i++) {
        const cand = tryParseFlexibleJson(spans[i].text);
        if (cand && (Array.isArray(cand.groups) || Array.isArray(cand))) {
          parsed = cand;
          break;
        }
      }
    }
    const rawGroups = Array.isArray(parsed) ? parsed : (Array.isArray(parsed?.groups) ? parsed.groups : null);
    if (!rawGroups || rawGroups.length === 0) throw new Error('AI 未返回有效的 groups 分组 JSON');

    const allowedColors = new Set(['#6366f1', '#10b981', '#f59e0b', '#ef4444', '#ec4899', '#06b6d4', '#8b5cf6']);
    const assigned = new Set();
    const groups = [];
    rawGroups.forEach((rg, gi) => {
      if (!rg || typeof rg !== 'object') return;
      const seenInGroup = new Set();
      const refs = [];
      (Array.isArray(rg.items) ? rg.items : []).forEach((rawIdx) => {
        const idx = Number(rawIdx);
        const hit = !Number.isNaN(idx) ? validItems[idx] : null;
        if (!hit || seenInGroup.has(hit.key)) return;
        seenInGroup.add(hit.key);
        assigned.add(hit.key);
        refs.push(JSON.parse(JSON.stringify(hit.ref)));
      });
      if (refs.length === 0) return;
      const mode = rg.mode === 'single' ? 'single' : 'multi';
      const layout = ['list', 'chips', 'segmented'].includes(rg.layout) ? rg.layout : 'list';
      const rawColor = String(rg.color || '').trim().toLowerCase();
      const color = allowedColors.has(rawColor) ? rawColor : '';
      const note = typeof rg.note === 'string' ? rg.note.trim().slice(0, 80) : '';
      groups.push({
        id: `aig_${Date.now().toString(36)}_${gi}`,
        name: String(rg.name || `智能分组 ${gi + 1}`).trim().slice(0, 32),
        mode,
        collapsed: false,
        items: refs,
        children: [],
        meta: {
          memoryToggle: mode === 'multi' ? false : false,
          exclusiveChildren: false,
          ...(layout !== 'list' ? { layout } : {}),
          ...(color ? { color } : {}),
          ...(note ? { note } : {}),
        },
      });
    });

    if (groups.length === 0) throw new Error('AI 返回的分组中未匹配到任何有效条目');
    const aliasMap = {};
    if (generateAliases && !Array.isArray(parsed)) {
      if (Array.isArray(parsed?.aliases)) {
        parsed.aliases.forEach((a) => {
          if (!a || typeof a !== 'object') return;
          const idx = Number(a.idx);
          const alias = String(a.alias || '').trim().slice(0, 18);
          if (!Number.isNaN(idx) && validItems[idx]?.key && alias) aliasMap[validItems[idx].key] = alias;
        });
      } else if (parsed?.aliases && typeof parsed.aliases === 'object') {
        Object.keys(parsed.aliases).forEach((k) => {
          const idx = Number(k);
          const alias = String(parsed.aliases[k] || '').trim().slice(0, 18);
          if (!Number.isNaN(idx) && validItems[idx]?.key && alias) aliasMap[validItems[idx].key] = alias;
        });
      }
    }
    const summary = typeof parsed?.summary === 'string' ? parsed.summary.trim() : '';
    const unassignedCount = Math.max(0, validItems.length - assigned.size);

    recordAiCall({
      source: 'groupPlan', targetName, channelKey: apiMeta.channelKey, apiName: apiMeta.apiName, model: apiMeta.model,
      durationMs: Date.now() - startedAt, status: 'ok',
      promptTokens, completionTokens: estimateTokens(replyText),
      resultCount: groups.length, summary, rawReply: replyText,
      recoverable: true,
      recoveryPayload: { type: 'aiGroupPlan', summary, rawReply: replyText, groups, aliasMap },
    });
    return { rawReply: replyText, summary, groups, unassignedCount, aliasMap };
  } catch (err) {
    if (err && typeof err === 'object' && !err.rawReply) err.rawReply = replyText;
    recordAiCall({
      source: 'groupPlan', targetName, channelKey: apiMeta.channelKey, apiName: apiMeta.apiName, model: apiMeta.model,
      durationMs: Date.now() - startedAt, status: 'error',
      promptTokens, completionTokens: estimateTokens(replyText),
      errorText: err?.message || String(err), rawReply: replyText,
    });
    throw err;
  }
}
