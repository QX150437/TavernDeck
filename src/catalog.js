import {
  SCOPE_LABELS,
  getST, hasTH, callTH, notify, genId, makeItemKey, cloneItemRef, logInfo, logWarn, logError,
} from './utils.js';
import { recordOpStep } from './dev-tools.js';
import { state, saveStore, getActiveScheme, getSchemeSources, getDividerRules, findGroupNode, findGroupPath } from './store.js';

let mutationQueue = Promise.resolve();
let pendingMutationOps = 0;
let pendingIncludeAllWorldbooks = false;
let pendingRefreshPreset = false;
let pendingRefreshWb = false;
let pendingRefreshScript = false;
let pendingRefreshRegex = false;

const toggleUndoStack = [];
const MAX_TOGGLE_UNDO = 10;

export function getToggleUndoInfo() {
  if (toggleUndoStack.length === 0) return null;
  const top = toggleUndoStack[toggleUndoStack.length - 1];
  return { label: top.label, count: top.prevStates.length, depth: toggleUndoStack.length };
}

export function clearToggleUndo() {
  toggleUndoStack.length = 0;
}

function recordUndoFromMutations(label, mutations) {
  if (!Array.isArray(mutations) || mutations.length === 0) return;
  const prevStates = [];
  const seen = new Set();
  mutations.forEach((m) => {
    const k = makeItemKey(m.ref);
    if (seen.has(k)) return;
    const item = state.catalog.byKey.get(k);
    if (!item) return;
    const prevEnabled = !!item.enabled;
    const nextEnabled = !!m.enabled;
    if (prevEnabled === nextEnabled) return;
    seen.add(k);
    prevStates.push({ ref: cloneItemRef(item.ref) || m.ref, enabled: prevEnabled });
  });
  if (prevStates.length === 0) return;
  toggleUndoStack.push({ label: String(label || '开关变更'), prevStates, ts: Date.now() });
  if (toggleUndoStack.length > MAX_TOGGLE_UNDO) toggleUndoStack.shift();
}

export function undoLastToggleMutation() {
  if (toggleUndoStack.length === 0) {
    notify('info', '暂无可撤销的开关操作');
    return Promise.resolve(false);
  }
  const top = toggleUndoStack.pop();
  const muts = top.prevStates.map((p) => ({ ref: p.ref, enabled: p.enabled }));
  return applyItemMutations(muts).then((ok) => {
    if (ok) notify('success', `已撤销「${top.label}」（恢复 ${muts.length} 项）`);
    else toggleUndoStack.push(top);
    return ok;
  });
}

function collectWorldbooksFromGroups(groups, set) {
  if (!Array.isArray(groups)) return;
  groups.forEach((g) => {
    (g.items || []).forEach((it) => {
      if (it && it.type === 'worldbook' && it.book) set.add(it.book);
    });
    if (g.meta?.rule?.source === 'worldbook' && g.meta.rule.book) set.add(g.meta.rule.book);
    (g.meta?.combos || []).forEach((cb) => {
      (cb.refs || []).forEach((it) => {
        if (it && it.type === 'worldbook' && it.book) set.add(it.book);
      });
    });
    if (Array.isArray(g.children)) collectWorldbooksFromGroups(g.children, set);
  });
}

function flattenScripts(trees, scope, folderPath, out) {
  if (!Array.isArray(trees)) return;
  trees.forEach((node) => {
    if (!node) return;
    if (node.type === 'folder') {
      const nextPath = folderPath ? `${folderPath} / ${node.name || '文件夹'}` : (node.name || '文件夹');
      flattenScripts(node.scripts, scope, nextPath, out);
    } else if (node.type === 'script') {
      const ref = { type: 'script', scope, id: node.id };
      out.push({
        key: makeItemKey(ref),
        ref,
        type: 'script',
        scope,
        scopeTitle: `${SCOPE_LABELS[scope]}脚本`,
        folder: folderPath || '',
        name: node.name || node.id,
        enabled: !!node.enabled,
        raw: node,
      });
    }
  });
}

function updateScriptInTrees(trees, targetId, updater) {
  if (!Array.isArray(trees)) return false;
  let changed = false;
  for (let i = 0; i < trees.length; i++) {
    const node = trees[i];
    if (!node) continue;
    if (node.type === 'folder') {
      if (updateScriptInTrees(node.scripts, targetId, updater)) changed = true;
    } else if (node.type === 'script' && node.id === targetId) {
      updater(node);
      changed = true;
    }
  }
  return changed;
}

export function rebuildCatalogIndex() {
  const byKey = new Map();
  state.catalog.preset.forEach((item) => {
    byKey.set(item.key, item);
    if (item.legacyKey && item.legacyKey !== item.key) {
      byKey.set(item.legacyKey, item);
    }
  });
  state.catalog.worldbook.groups.forEach((g) => {
    g.items.forEach((item) => byKey.set(item.key, item));
  });
  state.catalog.script.forEach((g) => {
    g.items.forEach((item) => byKey.set(item.key, item));
  });
  state.catalog.regex.forEach((g) => {
    g.items.forEach((item) => byKey.set(item.key, item));
  });
  state.catalog.byKey = byKey;
}

function buildPresetCatalogItems(prompts) {
  const curPreset = state.presetName && state.presetName !== 'in_use' ? state.presetName : '';
  return (prompts || []).map((p) => {
    const ref = {
      type: 'preset',
      ...(curPreset ? { preset: curPreset } : {}),
      id: p.id,
      name: p.name || p.id,
    };
    return {
      key: makeItemKey(ref),
      legacyKey: `preset::${p.id}`,
      ref,
      type: 'preset',
      preset: curPreset,
      name: p.name || p.id,
      enabled: !!p.enabled,
      raw: p,
    };
  });
}

function syncPresetCatalogFromPrompts(prompts) {
  state.catalog.preset = buildPresetCatalogItems(prompts);
  rebuildCatalogIndex();
}

export function refreshSyncSources() {
  try {
    state.presetName = hasTH('getLoadedPresetName') ? (callTH('getLoadedPresetName') || '当前预设') : '当前预设';
  } catch (e) {
    logWarn('获取当前预设名称失败', e);
    state.presetName = state.presetName || '当前预设';
  }

  try {
    const rawNames = hasTH('getPresetNames') ? (callTH('getPresetNames') || []) : [];
    state.presetNames = rawNames.filter((n) => n && n !== 'in_use');
  } catch (e) {
    logWarn('获取预设列表失败', e);
    state.presetNames = [];
  }

  try {
    state.hasCharacter = hasTH('getCurrentCharacterName') ? !!callTH('getCurrentCharacterName') : false;
  } catch (e) {
    logWarn('检测当前角色卡状态失败', e);
    state.hasCharacter = false;
  }

  let currentPresetObj = null;
  try {
    if (hasTH('getPreset')) {
      currentPresetObj = callTH('getPreset', 'in_use');
    }
    const prompts = currentPresetObj && Array.isArray(currentPresetObj.prompts) ? currentPresetObj.prompts : [];
    state.catalog.preset = buildPresetCatalogItems(prompts);
  } catch (e) {
    logWarn('读取当前预设条目失败', e);
    state.catalog.preset = [];
  }

  const scriptGroups = [];
  if (hasTH('getScriptTrees')) {
    const scopes = state.hasCharacter ? ['global', 'preset', 'character'] : ['global', 'preset'];
    scopes.forEach((scope) => {
      try {
        const trees = callTH('getScriptTrees', { type: scope }) || [];
        const items = [];
        flattenScripts(trees, scope, '', items);
        scriptGroups.push({ scopeKey: `script-${scope}`, title: `${SCOPE_LABELS[scope]}脚本`, items });
      } catch (e) {
        logWarn(`读取 ${scope} 脚本失败`, e);
      }
    });
  } else if (currentPresetObj && currentPresetObj.extensions && currentPresetObj.extensions.tavern_helper) {
    const trees = currentPresetObj.extensions.tavern_helper.scripts || [];
    const items = [];
    flattenScripts(trees, 'preset', '', items);
    scriptGroups.push({ scopeKey: 'script-preset', title: '预设脚本', items });
  }
  state.catalog.script = scriptGroups;

  const regexGroups = [];
  if (hasTH('getTavernRegexes')) {
    const regexOpts = [
      { scope: 'global', title: '全局正则', opt: { type: 'global' } },
      { scope: 'preset', title: `预设正则 (${state.presetName})`, opt: { type: 'preset', name: 'in_use' } },
    ];
    if (state.hasCharacter) {
      regexOpts.push({ scope: 'character', title: '角色卡局部正则', opt: { type: 'character', name: 'current' } });
    }
    regexOpts.forEach((cfg) => {
      try {
        const list = callTH('getTavernRegexes', cfg.opt) || [];
        const items = list.map((r) => {
          const ref = { type: 'regex', scope: cfg.scope, id: r.id };
          return {
            key: makeItemKey(ref),
            ref,
            type: 'regex',
            scope: cfg.scope,
            scopeTitle: cfg.title,
            name: r.script_name || r.id,
            enabled: !!r.enabled,
            raw: r,
          };
        });
        regexGroups.push({ scopeKey: `regex-${cfg.scope}`, title: cfg.title, items });
      } catch (e) {
        logWarn(`读取 ${cfg.title} 失败`, e);
      }
    });
  }
  state.catalog.regex = regexGroups;
  rebuildCatalogIndex();
}

async function refreshCharacterScriptsFallback() {
  if (hasTH('getScriptTrees') || !state.hasCharacter || !hasTH('getCharacter')) return;
  try {
    const charObj = await callTH('getCharacter', 'current');
    const trees = (charObj && charObj.extensions && charObj.extensions.tavern_helper && charObj.extensions.tavern_helper.scripts) || [];
    const items = [];
    flattenScripts(trees, 'character', '', items);
    const others = state.catalog.script.filter((g) => g.scopeKey !== 'script-character');
    others.push({ scopeKey: 'script-character', title: '角色卡脚本', items });
    state.catalog.script = others;
    rebuildCatalogIndex();
  } catch (e) {
    logWarn('回退读取角色卡脚本失败', e);
  }
}

function getNeededExtraBooksFromStore() {
  const set = new Set(Object.keys(state.extraLoadedBooks));
  try {
    collectWorldbooksFromGroups(getActiveScheme().groups, set);
  } catch (e) {
    logWarn('扫描方案引用世界书失败', e);
  }
  return set;
}

export async function refreshWorldbookCatalog(includeAllBooks = false) {
  if (state.loadingWorldbooks) {
    if (includeAllBooks) pendingIncludeAllWorldbooks = true;
    return;
  }
  state.loadingWorldbooks = true;
  try {
    const allBooks = hasTH('getWorldbookNames') ? (callTH('getWorldbookNames') || []) : [];
    const allBooksSet = new Set(allBooks);
    const globalSet = new Set(hasTH('getGlobalWorldbookNames') ? (callTH('getGlobalWorldbookNames') || []) : []);
    let charPrimary = null;
    const charAddSet = new Set();
    if (state.hasCharacter && hasTH('getCharWorldbookNames')) {
      try {
        const cw = callTH('getCharWorldbookNames', 'current');
        if (cw) {
          charPrimary = cw.primary || null;
          (cw.additional || []).forEach((n) => charAddSet.add(n));
        }
      } catch (e) {
        logWarn('读取角色卡绑定世界书失败', e);
      }
    }

    const st = getST();
    const hasActiveChat = !!(st?.getCurrentChatId?.() || st?.chatId);
    let chatBook = null;
    if (hasActiveChat && hasTH('getChatWorldbookName')) {
      try {
        chatBook = callTH('getChatWorldbookName', 'current');
      } catch (e) {
        logWarn('读取聊天绑定世界书失败', e);
      }
    }

    const neededExtra = getNeededExtraBooksFromStore();
    const bookMetaList = [];
    const seen = new Set();
    const pushBook = (name, scopeLabel, bound) => {
      if (!name || seen.has(name) || !allBooksSet.has(name)) return;
      seen.add(name);
      const tags = [];
      if (globalSet.has(name)) tags.push('全局世界书');
      if (charPrimary === name) tags.push('角色卡主世界书');
      if (charAddSet.has(name)) tags.push('角色卡附加世界书');
      if (chatBook === name) tags.push('聊天世界书');
      if (tags.length === 0) tags.push(scopeLabel || '未绑定世界书');
      bookMetaList.push({ name, bound, title: `${tags.join(' / ')} · ${name}` });
    };

    allBooks.forEach((n) => { if (globalSet.has(n)) pushBook(n, '全局世界书', true); });
    if (charPrimary) pushBook(charPrimary, '角色卡主世界书', true);
    charAddSet.forEach((n) => pushBook(n, '角色卡附加世界书', true));
    if (chatBook) pushBook(chatBook, '聊天世界书', true);
    allBooks.forEach((n) => {
      if (!seen.has(n) && (includeAllBooks || neededExtra.has(n))) {
        if (includeAllBooks) state.extraLoadedBooks[n] = true;
        pushBook(n, '其他世界书', false);
      }
    });

    const unloadedBooks = allBooks.filter((n) => !seen.has(n));
    const groups = [];
    if (hasTH('getWorldbook')) {
      await Promise.all(bookMetaList.map(async (meta) => {
        try {
          const entries = await callTH('getWorldbook', meta.name);
          const items = (entries || []).map((entry) => {
            const ref = { type: 'worldbook', book: meta.name, uid: entry.uid };
            return {
              key: makeItemKey(ref),
              ref,
              type: 'worldbook',
              book: meta.name,
              uid: entry.uid,
              scopeTitle: meta.title,
              name: entry.name || `条目 #${entry.uid}`,
              enabled: !!entry.enabled,
              raw: entry,
            };
          });
          groups.push({ scopeKey: `wb-${meta.name}`, bookName: meta.name, title: meta.title, items });
        } catch (e) {
          logWarn(`加载世界书「${meta.name}」条目失败`, e);
        }
      }));
    }

    const orderMap = new Map();
    bookMetaList.forEach((m, idx) => orderMap.set(m.name, idx));
    groups.sort((a, b) => (orderMap.get(a.bookName) || 0) - (orderMap.get(b.bookName) || 0));
    state.catalog.worldbook = { groups, unloadedBooks };
    rebuildCatalogIndex();
  } finally {
    state.loadingWorldbooks = false;
    if (pendingIncludeAllWorldbooks) {
      pendingIncludeAllWorldbooks = false;
      await refreshWorldbookCatalog(true);
    }
  }
}

export async function refreshAllCatalogs() {
  refreshSyncSources();
  await Promise.all([
    refreshWorldbookCatalog(false),
    refreshCharacterScriptsFallback(),
  ]);
}

async function mutateScriptsByScope(scope, idMap, fieldUpdater) {
  if (hasTH('updateScriptTreesWith')) {
    await Promise.resolve(callTH('updateScriptTreesWith', (trees) => {
      idMap.forEach((val, id) => {
        updateScriptInTrees(trees, id, (node) => fieldUpdater(node, val));
      });
      return trees;
    }, { type: scope }));
    return;
  }
  if (scope === 'preset' && hasTH('updatePresetWith')) {
    await callTH('updatePresetWith', 'in_use', (preset) => {
      const trees = preset?.extensions?.tavern_helper?.scripts;
      if (Array.isArray(trees)) {
        idMap.forEach((val, id) => {
          updateScriptInTrees(trees, id, (node) => fieldUpdater(node, val));
        });
      }
      return preset;
    }, { render: 'debounced' });
  } else if (scope === 'character' && hasTH('updateCharacterWith')) {
    await callTH('updateCharacterWith', 'current', (ch) => {
      const trees = ch?.extensions?.tavern_helper?.scripts;
      if (Array.isArray(trees)) {
        idMap.forEach((val, id) => {
          updateScriptInTrees(trees, id, (node) => fieldUpdater(node, val));
        });
      }
      return ch;
    });
  }
}

export function applyItemMutations(mutations) {
  if (!mutations || mutations.length === 0) return Promise.resolve(false);

  const presetMut = new Map();
  const wbMut = new Map();
  const scriptMut = new Map();
  const regexMut = new Map();
  const rollbacks = [];
  let changedCount = 0;

  mutations.forEach((m) => {
    const ref = m.ref;
    const key = makeItemKey(ref);
    const existing = state.catalog.byKey.get(key);
    const nextEnabled = !!m.enabled;
    if (existing && existing.enabled === nextEnabled) return;

    changedCount++;
    if (existing) {
      rollbacks.push({ item: existing, prevEnabled: existing.enabled });
      existing.enabled = nextEnabled;
      if (existing.raw && typeof existing.raw === 'object') {
        existing.raw.enabled = nextEnabled;
      }
    }

    if (ref.type === 'preset') {
      presetMut.set(ref.id, nextEnabled);
    } else if (ref.type === 'worldbook') {
      if (!wbMut.has(ref.book)) wbMut.set(ref.book, new Map());
      wbMut.get(ref.book).set(ref.uid, nextEnabled);
    } else if (ref.type === 'script') {
      if (!scriptMut.has(ref.scope)) scriptMut.set(ref.scope, new Map());
      scriptMut.get(ref.scope).set(ref.id, nextEnabled);
    } else if (ref.type === 'regex') {
      if (!regexMut.has(ref.scope)) regexMut.set(ref.scope, new Map());
      regexMut.get(ref.scope).set(ref.id, nextEnabled);
    }
  });

  if (presetMut.size === 0 && wbMut.size === 0 && scriptMut.size === 0 && regexMut.size === 0) {
    return Promise.resolve(true);
  }

  recordOpStep('提交条目开关队列', `变更 ${changedCount} 项`);
  pendingMutationOps++;
  if (presetMut.size > 0) pendingRefreshPreset = true;
  if (wbMut.size > 0) pendingRefreshWb = true;
  if (scriptMut.size > 0) pendingRefreshScript = true;
  if (regexMut.size > 0) pendingRefreshRegex = true;

  const task = mutationQueue.then(async () => {
    try {
      let latestPreset = null;
      if (presetMut.size > 0 && hasTH('updatePresetWith')) {
        const renderMode = state.store?.settings?.renderNativeOnToggle !== false ? 'debounced' : 'none';
        latestPreset = await callTH('updatePresetWith', 'in_use', (preset) => {
          if (preset && Array.isArray(preset.prompts)) {
            preset.prompts.forEach((p) => {
              if (presetMut.has(p.id)) p.enabled = presetMut.get(p.id);
            });
          }
          return preset;
        }, { render: renderMode });
      }

      for (const [bookName, uidMap] of wbMut.entries()) {
        if (hasTH('updateWorldbookWith')) {
          await callTH('updateWorldbookWith', bookName, (entries) =>
            (entries || []).map((e) => {
              if (uidMap.has(e.uid)) e.enabled = uidMap.get(e.uid);
              return e;
            }),
          );
        }
      }

      for (const [scope, idMap] of scriptMut.entries()) {
        await mutateScriptsByScope(scope, idMap, (node, val) => {
          node.enabled = val;
        });
      }

      for (const [scope, idMap] of regexMut.entries()) {
        if (hasTH('updateTavernRegexesWith')) {
          const opt = scope === 'global'
            ? { type: 'global' }
            : (scope === 'preset' ? { type: 'preset', name: 'in_use' } : { type: 'character', name: 'current' });
          await callTH('updateTavernRegexesWith', (regexes) => {
            (regexes || []).forEach((r) => {
              if (idMap.has(r.id)) r.enabled = idMap.get(r.id);
            });
            return regexes;
          }, opt);
        }
      }

      if (changedCount > 1) {
        logInfo(`批量更新 ${changedCount} 个条目开关状态完成`);
      }

      pendingMutationOps--;
      if (pendingMutationOps === 0) {
        const doPreset = pendingRefreshPreset;
        const doWb = pendingRefreshWb;
        const doScript = pendingRefreshScript;
        const doRegex = pendingRefreshRegex;
        pendingRefreshPreset = false;
        pendingRefreshWb = false;
        pendingRefreshScript = false;
        pendingRefreshRegex = false;
        if (latestPreset && Array.isArray(latestPreset.prompts) && !doWb && !doScript && !doRegex) {
          syncPresetCatalogFromPrompts(latestPreset.prompts);
        } else {
          if (doWb) await refreshWorldbookCatalog(false);
          if (doPreset || doScript || doRegex) refreshSyncSources();
        }
      }
      return true;
    } catch (e) {
      pendingMutationOps = Math.max(0, pendingMutationOps - 1);
      rollbacks.forEach((rb) => {
        rb.item.enabled = rb.prevEnabled;
        if (rb.item.raw && typeof rb.item.raw === 'object') {
          rb.item.raw.enabled = rb.prevEnabled;
        }
      });
      logError('批量应用开关失败', e);
      notify('error', `操作失败: ${e && e.message ? e.message : e}`);
      return false;
    }
  });

  mutationQueue = task.catch((err) => {
    logError('状态队列执行异常', err);
    return false;
  });
  return task;
}

export function resolveGroupItemStatus(ref, scheme = getActiveScheme()) {
  const k = ref?.key || makeItemKey(ref);
  const directItem = state.catalog.byKey.get(k) || null;
  if (!ref || ref.type !== 'preset') {
    return {
      key: k,
      entry: directItem,
      blockedReason: '',
      blockedBadge: '',
    };
  }

  const curPreset = state.presetName || '';
  const sources = getSchemeSources(scheme);

  if (sources.length > 0) {
    if (curPreset && sources.includes(curPreset)) {
      const entry = directItem || state.catalog.byKey.get(`preset::${ref.id}`) || null;
      return {
        key: k,
        entry,
        blockedReason: '',
        blockedBadge: '',
      };
    }
    return {
      key: k,
      entry: null,
      blockedReason: `该方案的来源为「${sources.join('、')}」，未绑定当前预设「${curPreset || '未知'}」`,
      blockedBadge: `源:${sources.length > 1 ? `${sources[0]}+${sources.length - 1}` : sources[0]}`,
    };
  }

  if (ref.preset && curPreset && ref.preset !== curPreset) {
    return {
      key: k,
      entry: null,
      blockedReason: `该条目属于预设「${ref.preset}」，当前方案未绑定来源且当前预设「${curPreset}」不可控制`,
      blockedBadge: `预设:${ref.preset}`,
    };
  }

  const entry = directItem || (!ref.preset ? state.catalog.byKey.get(`preset::${ref.id}`) : null) || null;
  return {
    key: k,
    entry,
    blockedReason: '',
    blockedBadge: '',
  };
}

export function isItemLockedInGroup(group, itemKey) {
  return !!(group?.meta?.lockedKeys && Array.isArray(group.meta.lockedKeys) && group.meta.lockedKeys.includes(itemKey));
}

function buildRuleSearchHaystack(it, matchField) {
  const parts = [it.name || '', it.folder || ''];
  if (matchField === 'keys' || matchField === 'content') {
    if (Array.isArray(it.raw?.strategy?.keys)) parts.push(it.raw.strategy.keys.join(' '));
    if (Array.isArray(it.raw?.strategy?.keys_secondary?.keys)) parts.push(it.raw.strategy.keys_secondary.keys.join(' '));
  }
  if (matchField === 'content') {
    if (typeof it.raw?.content === 'string') parts.push(it.raw.content);
    if (typeof it.raw?.find_regex === 'string') parts.push(it.raw.find_regex);
  }
  return parts.join(' ');
}

export function analyzeDynamicRule(rule) {
  if (!rule || typeof rule !== 'object' || !rule.source) {
    return { items: [], allItems: [], error: '', keywords: [], matchedCount: 0, excludedCount: 0 };
  }
  let candidates = [];
  if (rule.source === 'preset') {
    candidates = (state.catalog.preset || []).slice();
  } else if (rule.source === 'worldbook') {
    (state.catalog.worldbook.groups || []).forEach((g) => {
      if (rule.book && g.bookName !== rule.book) return;
      (g.items || []).forEach((it) => candidates.push(it));
    });
    if (rule.strategy) {
      candidates = candidates.filter((it) => {
        const strat = it.raw?.strategy?.type || (it.raw?.constant ? 'constant' : (it.raw?.vectorized ? 'vectorized' : 'selective'));
        return strat === rule.strategy;
      });
    }
  } else if (rule.source === 'script') {
    (state.catalog.script || []).forEach((g) => {
      (g.items || []).forEach((it) => {
        if (rule.scope && it.scope !== rule.scope) return;
        candidates.push(it);
      });
    });
  } else if (rule.source === 'regex') {
    (state.catalog.regex || []).forEach((g) => {
      (g.items || []).forEach((it) => {
        if (rule.scope && it.scope !== rule.scope) return;
        candidates.push(it);
      });
    });
  }

  const matchField = ['name', 'keys', 'content'].includes(rule.matchField) ? rule.matchField : 'name';
  const matchMode = rule.matchMode === 'all' ? 'all' : 'any';
  const keywords = String(rule.keyword || '')
    .split(/[\s,，]+/)
    .map((s) => s.trim())
    .filter(Boolean);

  if (keywords.length > 0) {
    const kwLower = keywords.map((k) => k.toLowerCase());
    candidates = candidates.filter((it) => {
      const hay = buildRuleSearchHaystack(it, matchField).toLowerCase();
      return matchMode === 'all'
        ? kwLower.every((k) => hay.includes(k))
        : kwLower.some((k) => hay.includes(k));
    });
  }

  let error = '';
  const rxStr = String(rule.regex || '').trim();
  if (rxStr) {
    let re = null;
    try { re = new RegExp(rxStr, 'i'); } catch (e) { error = `正则语法错误: ${e.message}`; }
    if (error) {
      return { items: [], allItems: [], error, keywords, matchedCount: 0, excludedCount: 0 };
    }
    candidates = candidates.filter((it) => re.test(buildRuleSearchHaystack(it, matchField)));
  }

  const excludeSet = new Set(Array.isArray(rule.excludeKeys) ? rule.excludeKeys : []);
  const items = excludeSet.size > 0
    ? candidates.filter((it) => !excludeSet.has(it.key))
    : candidates;
  return {
    items,
    allItems: candidates,
    error: '',
    keywords,
    matchedCount: items.length,
    excludedCount: candidates.length - items.length,
  };
}

export function resolveDynamicRuleItems(rule, opts = {}) {
  const res = analyzeDynamicRule(rule);
  return opts?.includeExcluded ? res.allItems : res.items;
}

export function getGroupEffectiveRefs(group) {
  const seen = new Set();
  const out = [];
  (group?.items || []).forEach((ref) => {
    const k = ref?.key || makeItemKey(ref);
    if (!k || seen.has(k)) return;
    seen.add(k);
    out.push({ ref, key: k, isRule: false });
  });
  if (group?.meta?.rule) {
    resolveDynamicRuleItems(group.meta.rule).forEach((it) => {
      if (!it || seen.has(it.key)) return;
      seen.add(it.key);
      out.push({ ref: it.ref, key: it.key, isRule: true });
    });
  }
  return out;
}

export function getGroupSubtreeStats(group, activeScheme = getActiveScheme()) {
  let directTotal = 0;
  let directValid = 0;
  let directActive = 0;
  let directIssues = 0;

  if (group && group.meta?.kind !== 'divider') {
    const refs = getGroupEffectiveRefs(group);
    directTotal = refs.length;
    refs.forEach(({ ref }) => {
      const st = resolveGroupItemStatus(ref, activeScheme);
      if (st.entry) {
        directValid++;
        if (st.entry.enabled) directActive++;
      } else {
        directIssues++;
      }
    });
  }

  let childTotal = 0;
  let childValid = 0;
  let childActive = 0;
  let childIssues = 0;
  const children = group?.children || [];
  children.forEach((cg) => {
    const sub = getGroupSubtreeStats(cg, activeScheme);
    childTotal += sub.total;
    childValid += sub.valid;
    childActive += sub.active;
    childIssues += sub.issues;
  });

  return {
    directTotal,
    directValid,
    directActive,
    directIssues,
    childTotal,
    childValid,
    childActive,
    childIssues,
    total: directTotal + childTotal,
    valid: directValid + childValid,
    active: directActive + childActive,
    issues: directIssues + childIssues,
    hasChildren: children.length > 0,
  };
}

export function getComboStatus(combo, activeScheme = getActiveScheme()) {
  const refs = combo?.refs || [];
  let valid = 0;
  let active = 0;
  refs.forEach((ref) => {
    const st = resolveGroupItemStatus(ref, activeScheme);
    if (st.entry) {
      valid++;
      if (st.entry.enabled) active++;
    }
  });
  const stateLabel = valid === 0 ? 'empty' : (active === valid ? 'on' : (active > 0 ? 'partial' : 'off'));
  return { total: refs.length, valid, active, state: stateLabel };
}

function collectLockedKeySetInScheme(groups, out = new Set()) {
  (groups || []).forEach((g) => {
    (g.meta?.lockedKeys || []).forEach((k) => out.add(k));
    if (Array.isArray(g.children)) collectLockedKeySetInScheme(g.children, out);
  });
  return out;
}

function collectSubtreeDisableMutations(node, mutationMap, activeScheme = getActiveScheme()) {
  if (!node) return false;
  let storeChanged = false;
  const validRows = getGroupEffectiveRefs(node)
    .map(({ ref }) => {
      const st = resolveGroupItemStatus(ref, activeScheme);
      return st.entry ? { refKey: st.key, entry: st.entry, locked: isItemLockedInGroup(node, st.key) } : null;
    })
    .filter(Boolean);

  if (node.mode === 'multi' && node.meta?.memoryToggle) {
    const activeKeys = validRows.filter((r) => !!r.entry.enabled).map((r) => r.refKey);
    if (activeKeys.length > 0) {
      node.meta = node.meta || {};
      node.meta.lastActiveKeys = activeKeys;
      storeChanged = true;
    }
  }

  validRows.forEach((r) => {
    if (r.locked) return;
    if (!mutationMap.has(r.entry.key)) {
      mutationMap.set(r.entry.key, { ref: r.entry.ref, enabled: false });
    }
  });

  if (Array.isArray(node.children)) {
    node.children.forEach((child) => {
      if (collectSubtreeDisableMutations(child, mutationMap, activeScheme)) storeChanged = true;
    });
  }
  return storeChanged;
}

function collectExclusiveSiblingDisableMutations(path, mutationMap, activeScheme = getActiveScheme()) {
  if (!Array.isArray(path) || path.length < 2) return false;
  let storeChanged = false;
  for (let i = path.length - 2; i >= 0; i--) {
    const parent = path[i];
    const activeChild = path[i + 1];
    if (!parent?.meta?.exclusiveChildren) continue;
    (parent.children || []).forEach((sibling) => {
      if (sibling && sibling.id !== activeChild.id) {
        if (collectSubtreeDisableMutations(sibling, mutationMap, activeScheme)) storeChanged = true;
      }
    });
  }
  return storeChanged;
}

export function toggleEntryInGroup(groupId, itemKey) {
  const activeScheme = getActiveScheme();
  const path = findGroupPath(activeScheme.groups, groupId);
  if (!path) return Promise.resolve(false);
  const group = path[path.length - 1];
  if (isItemLockedInGroup(group, itemKey)) {
    notify('warning', '该条目已锁定防误触，请先在菜单中解锁后再切换');
    return Promise.resolve(false);
  }
  const refs = getGroupEffectiveRefs(group);
  const refObj = refs.find((r) => r.key === itemKey);
  const resolved = resolveGroupItemStatus(refObj ? refObj.ref : { key: itemKey }, activeScheme);
  if (resolved.blockedReason) {
    notify('warning', resolved.blockedReason);
    return Promise.resolve(false);
  }
  const targetItem = resolved.entry;
  if (!targetItem) {
    notify('warning', '该条目当前未加载或已不存在');
    return Promise.resolve(false);
  }
  const nextEnabled = !targetItem.enabled;
  if (!nextEnabled && group.mode === 'single' && group.meta?.required) {
    const defKey = group.meta?.defaultKey;
    if (defKey && defKey !== itemKey) {
      const defRef = refs.find((r) => r.key === defKey);
      const defSt = defRef ? resolveGroupItemStatus(defRef.ref, activeScheme) : null;
      if (defSt?.entry) {
        const muts = [];
        refs.forEach((r) => {
          const st = resolveGroupItemStatus(r.ref, activeScheme);
          if (!st.entry) return;
          if (r.key !== defKey && isItemLockedInGroup(group, r.key)) return;
          muts.push({ ref: st.entry.ref, enabled: r.key === defKey });
        });
        recordUndoFromMutations(`回落默认 · ${group.name}`, muts);
        return applyItemMutations(muts);
      }
    }
    notify('warning', `单选分组「${group.name}」已开启“至少保留一项”，请直接点选其他选项`);
    return Promise.resolve(false);
  }

  const mutationMap = new Map();
  if (nextEnabled && collectExclusiveSiblingDisableMutations(path, mutationMap, activeScheme)) {
    saveStore(state.store);
  }
  if (group.mode === 'single') {
    refs.forEach((r) => {
      const st = resolveGroupItemStatus(r.ref, activeScheme);
      if (!st.entry) return;
      if (st.key !== itemKey && isItemLockedInGroup(group, st.key)) return;
      mutationMap.set(st.entry.key, { ref: st.entry.ref, enabled: st.key === itemKey ? nextEnabled : false });
    });
  } else {
    mutationMap.set(targetItem.key, { ref: targetItem.ref, enabled: nextEnabled });
  }
  const mutList = Array.from(mutationMap.values());
  recordUndoFromMutations(`${nextEnabled ? '开启' : '关闭'}「${targetItem.name}」`, mutList);
  return applyItemMutations(mutList);
}

function collectGroupCascadeRows(node, out, activeScheme, includeChildren) {
  getGroupEffectiveRefs(node).forEach(({ ref, key }) => {
    const st = resolveGroupItemStatus(ref, activeScheme);
    if (st.entry) {
      out.push({ refKey: key, entry: st.entry, locked: isItemLockedInGroup(node, key) });
    }
  });
  if (includeChildren && Array.isArray(node.children)) {
    node.children.forEach((cg) => collectGroupCascadeRows(cg, out, activeScheme, true));
  }
}

export function toggleMultiGroupAll(groupId) {
  const activeScheme = getActiveScheme();
  const path = findGroupPath(activeScheme.groups, groupId);
  if (!path) return Promise.resolve(false);
  const group = path[path.length - 1];
  if (group.mode !== 'multi') return Promise.resolve(false);

  const cascade = !!group.meta?.cascadeChildren;
  const rawRows = [];
  collectGroupCascadeRows(group, rawRows, activeScheme, cascade);
  const byEntryKey = new Map();
  rawRows.forEach((r) => {
    const prev = byEntryKey.get(r.entry.key);
    if (!prev) byEntryKey.set(r.entry.key, r);
    else if (r.locked) prev.locked = true;
  });
  const validRows = Array.from(byEntryKey.values());
  if (validRows.length === 0) {
    notify('info', cascade ? '该分组及子分组暂无可直接控制的条目' : '该分组暂无可直接控制的条目');
    return Promise.resolve(false);
  }

  const isMemory = !!group.meta?.memoryToggle;
  const unlockedRows = validRows.filter((r) => !r.locked);
  const activeRows = validRows.filter((r) => !!r.entry.enabled);
  const activeUnlocked = unlockedRows.filter((r) => !!r.entry.enabled);
  const targetState = isMemory
    ? activeUnlocked.length === 0
    : !unlockedRows.every((r) => !!r.entry.enabled) && unlockedRows.length > 0;

  const mutationMap = new Map();
  let storeChanged = false;

  if (targetState) {
    if (collectExclusiveSiblingDisableMutations(path, mutationMap, activeScheme)) {
      storeChanged = true;
    }
    const savedSet = isMemory && Array.isArray(group.meta?.lastActiveKeys)
      ? new Set(group.meta.lastActiveKeys)
      : null;
    const hasValidSaved = !!savedSet && validRows.some((r) => savedSet.has(r.refKey) || savedSet.has(r.entry.key));
    validRows.forEach((r) => {
      if (r.locked) return;
      mutationMap.set(r.entry.key, {
        ref: r.entry.ref,
        enabled: hasValidSaved ? (savedSet.has(r.refKey) || savedSet.has(r.entry.key)) : true,
      });
    });
  } else {
    if (isMemory && activeRows.length > 0) {
      group.meta = group.meta || {};
      group.meta.lastActiveKeys = activeRows.map((r) => r.refKey);
      storeChanged = true;
    }
    validRows.forEach((r) => {
      if (r.locked) return;
      mutationMap.set(r.entry.key, { ref: r.entry.ref, enabled: false });
    });
  }

  if (unlockedRows.length === 0) {
    notify('info', `分组「${group.name}」内全部条目已锁定，请先解锁后再一键切换`);
    return Promise.resolve(false);
  }
  if (storeChanged) saveStore(state.store);
  const mutList = Array.from(mutationMap.values());
  const lockedSkipped = validRows.length - unlockedRows.length;
  recordUndoFromMutations(`${targetState ? '开启' : '关闭'}组「${group.name}」`, mutList);
  return applyItemMutations(mutList).then((ok) => {
    if (ok && !targetState && lockedSkipped > 0) {
      notify('info', `已跳过 ${lockedSkipped} 个已锁定条目`);
    }
    return ok;
  });
}

export function toggleComboInGroup(groupId, comboId) {
  const activeScheme = getActiveScheme();
  const path = findGroupPath(activeScheme.groups, groupId);
  if (!path) return Promise.resolve(false);
  const group = path[path.length - 1];
  const combo = (group.meta?.combos || []).find((c) => c.id === comboId);
  if (!combo) return Promise.resolve(false);
  const validEntries = (combo.refs || [])
    .map((ref) => resolveGroupItemStatus(ref, activeScheme).entry)
    .filter(Boolean);
  if (validEntries.length === 0) {
    notify('warning', `复合开关「${combo.name}」暂无可用条目`);
    return Promise.resolve(false);
  }
  const allOn = validEntries.every((e) => !!e.enabled);
  const targetState = !allOn;
  const mutationMap = new Map();
  if (targetState && collectExclusiveSiblingDisableMutations(path, mutationMap, activeScheme)) {
    saveStore(state.store);
  }
  validEntries.forEach((entry) => {
    if (!targetState && isItemLockedInGroup(group, entry.key)) return;
    mutationMap.set(entry.key, { ref: entry.ref, enabled: targetState });
  });
  const mutList = Array.from(mutationMap.values());
  recordUndoFromMutations(`复合「${combo.name}」`, mutList);
  return applyItemMutations(mutList);
}

export function captureStatesForScope(groupId = null, includeChildren = true) {
  const scheme = getActiveScheme();
  const states = {};
  const collectNode = (node) => {
    if (!node || node.meta?.kind === 'divider') return;
    getGroupEffectiveRefs(node).forEach(({ ref, key }) => {
      const st = resolveGroupItemStatus(ref, scheme);
      if (st.entry) states[key] = !!st.entry.enabled;
    });
    (node.meta?.combos || []).forEach((cb) => {
      (cb.refs || []).forEach((ref) => {
        const st = resolveGroupItemStatus(ref, scheme);
        if (st.entry) states[st.key] = !!st.entry.enabled;
      });
    });
    if (includeChildren && Array.isArray(node.children)) {
      node.children.forEach(collectNode);
    }
  };
  if (groupId) {
    const found = findGroupNode(scheme.groups, groupId);
    if (found) collectNode(found.group);
  } else {
    (scheme.groups || []).forEach(collectNode);
  }
  return states;
}

export function getSceneMatchStatus(scene, activeScheme = getActiveScheme()) {
  const entries = Object.entries(scene?.states || {});
  if (entries.length === 0) return 'empty';
  let valid = 0;
  let matched = 0;
  entries.forEach(([key, targetOn]) => {
    const st = resolveGroupItemStatus({ key }, activeScheme);
    if (!st.entry) {
      const direct = state.catalog.byKey.get(key);
      if (!direct) return;
      valid++;
      if (!!direct.enabled === !!targetOn) matched++;
      return;
    }
    valid++;
    if (!!st.entry.enabled === !!targetOn) matched++;
  });
  if (valid === 0) return 'empty';
  if (matched === valid) return 'exact';
  return matched > 0 ? 'partial' : 'none';
}

export function applySceneStates(scene, scopeGroupId = null, opts = {}) {
  if (!scene || typeof scene.states !== 'object') return Promise.resolve(false);
  const scheme = getActiveScheme();
  const lockedSet = collectLockedKeySetInScheme(scheme.groups);
  const muts = [];
  let missing = 0;
  let skippedLocked = 0;
  Object.entries(scene.states).forEach(([key, targetOn]) => {
    const entry = state.catalog.byKey.get(key);
    if (!entry) { missing++; return; }
    if (!targetOn && (lockedSet.has(key) || lockedSet.has(entry.key))) {
      skippedLocked++;
      return;
    }
    muts.push({ ref: entry.ref, enabled: !!targetOn });
  });
  if (muts.length === 0) {
    if (!opts?.silentSuccess) notify('warning', `场景「${scene.name}」没有可应用的有效条目`);
    return Promise.resolve(false);
  }
  recordUndoFromMutations(`场景「${scene.name}」`, muts);
  return applyItemMutations(muts).then((ok) => {
    if (ok && !opts?.silentSuccess) {
      const extras = [];
      if (skippedLocked > 0) extras.push(`跳过锁定 ${skippedLocked} 项`);
      if (missing > 0) extras.push(`未找到 ${missing} 项`);
      notify('success', `已切换${scopeGroupId ? '组内' : ''}场景「${scene.name}」${extras.length ? `（${extras.join('，')}）` : ''}`);
    }
    return ok;
  });
}

let lastAutoSceneContextKey = '';

export function getCurrentChatSceneContext() {
  const st = getST();
  const chars = Array.isArray(st?.characters) ? st.characters : [];
  const ch = (st && st.characterId !== undefined && st.characterId !== null) ? chars[st.characterId] : null;
  const fallbackName = hasTH('getCurrentCharacterName') ? String(callTH('getCurrentCharacterName') || '').trim() : '';
  const charName = String(ch?.name || fallbackName || '').trim();
  const charKey = String(ch?.avatar || charName || '').trim();
  const chatId = String(st?.getCurrentChatId?.() || st?.chatId || '').trim();
  return {
    charKey,
    charName,
    chatId,
    contextKey: (charKey || chatId) ? `${charKey}::${chatId}` : '',
  };
}

export function resetAutoSceneTracking() {
  lastAutoSceneContextKey = '';
}

export function applyAutoBoundSceneOnChatChange(force = false) {
  const ctx = getCurrentChatSceneContext();
  if (!ctx.contextKey) return Promise.resolve(false);
  if (!force && ctx.contextKey === lastAutoSceneContextKey) return Promise.resolve(false);
  lastAutoSceneContextKey = ctx.contextKey;

  const scheme = getActiveScheme();
  if (!scheme) return Promise.resolve(false);

  const matchKind = (sc) => {
    const b = sc?.bindings;
    if (!b) return '';
    if (ctx.chatId && Array.isArray(b.chats) && b.chats.some((c) => c.id === ctx.chatId)) return 'chat';
    if ((ctx.charKey || ctx.charName) && Array.isArray(b.chars) && b.chars.some((c) => (
      (ctx.charKey && c.key === ctx.charKey) || (ctx.charName && (c.name === ctx.charName || c.key === ctx.charName))
    ))) return 'char';
    return '';
  };

  let chatHit = null;
  let charHit = null;
  const checkList = (list, groupId) => {
    (list || []).forEach((sc) => {
      const k = matchKind(sc);
      if (k === 'chat' && !chatHit) chatHit = { sc, groupId, kind: k };
      else if (k === 'char' && !charHit) charHit = { sc, groupId, kind: k };
    });
  };
  checkList(scheme.scenes || [], null);
  const walkGroups = (groups) => {
    (groups || []).forEach((g) => {
      if (Array.isArray(g.meta?.scenes) && g.meta.scenes.length > 0) checkList(g.meta.scenes, g.id);
      if (Array.isArray(g.children) && g.children.length > 0) walkGroups(g.children);
    });
  };
  walkGroups(scheme.groups || []);

  const target = chatHit || charHit;
  if (!target) return Promise.resolve(false);
  if (getSceneMatchStatus(target.sc, scheme) === 'exact') return Promise.resolve(false);
  const reason = target.kind === 'chat' ? '当前聊天' : `角色「${ctx.charName || ctx.charKey}」`;
  return applySceneStates(target.sc, target.groupId, { silentSuccess: true }).then((ok) => {
    if (ok) notify('info', `已按${reason}绑定自动切换场景「${target.sc.name}」`);
    return ok;
  });
}

function normalizeFuzzyName(str) {
  return String(str || '').toLowerCase().replace(/[\s_\-—·【】[\]()（）:：.,，。!！?？]/g, '');
}

function findFuzzyCandidatesForMissingRef(ref) {
  const targetName = String(ref?.name || ref?.id || '');
  const normT = normalizeFuzzyName(targetName);
  if (!normT) return [];
  let pool = [];
  if (ref.type === 'preset') pool = state.catalog.preset || [];
  else if (ref.type === 'worldbook') {
    (state.catalog.worldbook.groups || []).forEach((g) => {
      if (!ref.book || g.bookName === ref.book) pool.push(...(g.items || []));
    });
    if (pool.length === 0) (state.catalog.worldbook.groups || []).forEach((g) => pool.push(...(g.items || [])));
  } else if (ref.type === 'script') {
    (state.catalog.script || []).forEach((g) => pool.push(...(g.items || [])));
  } else if (ref.type === 'regex') {
    (state.catalog.regex || []).forEach((g) => pool.push(...(g.items || [])));
  }

  const scored = [];
  pool.forEach((item) => {
    const normC = normalizeFuzzyName(item.name || item.key);
    if (!normC) return;
    let score = 0;
    if (normC === normT) score = 100;
    else if (normC.includes(normT) || normT.includes(normC)) {
      score = Math.round(70 + (Math.min(normC.length, normT.length) / Math.max(normC.length, normT.length)) * 25);
    } else {
      const setA = new Set(normT.split(''));
      let hit = 0;
      normC.split('').forEach((ch) => { if (setA.has(ch)) hit++; });
      const ratio = hit / Math.max(1, Math.max(normT.length, normC.length));
      if (ratio >= 0.45) score = Math.round(ratio * 65);
    }
    if (score >= 30) scored.push({ item, score });
  });
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, 3);
}

export function scanSchemeIssues(scheme = getActiveScheme(), includeSuggestions = true) {
  const issues = [];
  const walk = (groups) => {
    (groups || []).forEach((g) => {
      if (g.meta?.kind !== 'divider') {
        (g.items || []).forEach((ref) => {
          const st = resolveGroupItemStatus(ref, scheme);
          if (st.entry) return;
          const isBlocked = !!st.blockedReason;
          issues.push({
            groupId: g.id,
            groupName: g.name,
            itemKey: st.key,
            ref,
            kind: isBlocked ? 'blocked' : 'missing',
            reason: st.blockedReason || '未在当前目录中找到该条目',
            suggestions: (isBlocked || !includeSuggestions) ? [] : findFuzzyCandidatesForMissingRef(ref),
          });
        });
      }
      if (Array.isArray(g.children)) walk(g.children);
    });
  };
  walk(scheme?.groups || []);
  return issues;
}

export function isPresetDividerName(name, rules = getDividerRules()) {
  const s = String(name || '').trim();
  if (!s) return false;
  for (let i = 0; i < (rules || []).length; i++) {
    const r = rules[i];
    if (!r || !r.enabled || !r.pattern) continue;
    if (r.type === 'prefix') {
      if (s.startsWith(r.pattern)) return true;
    } else if (r.type === 'contains') {
      if (s.includes(r.pattern)) return true;
    } else if (r.type === 'regex') {
      try {
        if (new RegExp(r.pattern).test(s)) return true;
      } catch (e) {}
    }
  }
  return false;
}

export function countPresetDividerMatches(rules = getDividerRules()) {
  return (state.catalog.preset || []).filter((it) => isPresetDividerName(it.name, rules)).length;
}

function cleanDividerTitle(name) {
  return String(name || '')
    .replace(/^[=═\-─━*_~#◆◇●○★☆■□✦✧▶▷▸►•\s【[]+/, '')
    .replace(/[=═\-─━*_~#◆◇●○★☆■□✦✧\s】\]]+$/, '')
    .trim() || String(name || '').trim();
}

export function buildSmartGroupsFromPreset(rules = getDividerRules()) {
  const list = state.catalog.preset || [];
  if (list.length === 0) return [];
  const drafts = [];
  let cur = null;
  list.forEach((it) => {
    if (isPresetDividerName(it.name, rules)) {
      cur = {
        id: genId(),
        name: cleanDividerTitle(it.name),
        mode: 'multi',
        collapsed: false,
        items: [],
        children: [],
        meta: {},
      };
      drafts.push(cur);
    } else {
      if (!cur) {
        cur = {
          id: genId(),
          name: '未分段条目',
          mode: 'multi',
          collapsed: false,
          items: [],
          children: [],
          meta: {},
        };
        drafts.push(cur);
      }
      cur.items.push(cloneItemRef(it.ref));
    }
  });
  return drafts.filter((g) => g.items.length > 0);
}

export function buildSmartGroupsFromScripts() {
  const drafts = [];
  const folderMap = new Map();
  (state.catalog.script || []).forEach((sec) => {
    const scopeGroup = {
      id: genId(),
      name: sec.title,
      mode: 'multi',
      collapsed: false,
      items: [],
      children: [],
      meta: {},
    };
    (sec.items || []).forEach((it) => {
      if (!it.folder) {
        scopeGroup.items.push(cloneItemRef(it.ref));
        return;
      }
      const fk = `${sec.scopeKey}::${it.folder}`;
      if (!folderMap.has(fk)) {
        const fg = {
          id: genId(),
          name: it.folder,
          mode: 'multi',
          collapsed: false,
          items: [],
          children: [],
          meta: {},
        };
        folderMap.set(fk, fg);
        scopeGroup.children.push(fg);
      }
      folderMap.get(fk).items.push(cloneItemRef(it.ref));
    });
    if (scopeGroup.items.length > 0 || scopeGroup.children.length > 0) drafts.push(scopeGroup);
  });
  return drafts;
}

export function buildSmartGroupsFromWorldbooks() {
  return (state.catalog.worldbook.groups || [])
    .filter((g) => (g.items || []).length > 0)
    .map((g) => ({
      id: genId(),
      name: g.bookName || g.title,
      mode: 'multi',
      collapsed: false,
      items: g.items.map((it) => cloneItemRef(it.ref)).filter(Boolean),
      children: [],
      meta: { note: g.title },
    }));
}

export function buildSmartGroupsFromRegex() {
  return (state.catalog.regex || [])
    .filter((g) => (g.items || []).length > 0)
    .map((g) => ({
      id: genId(),
      name: g.title,
      mode: 'multi',
      collapsed: false,
      items: g.items.map((it) => cloneItemRef(it.ref)).filter(Boolean),
      children: [],
      meta: {},
    }));
}

export async function saveEditedEntry(itemKey, fields) {
  const item = state.catalog.byKey.get(itemKey);
  if (!item || state.isBusy) return false;
  recordOpStep('持久化保存条目编辑', fields?.name || item.name);
  state.isBusy = true;
  try {
    const ref = item.ref;
    if (ref.type === 'preset') {
      const applyPresetEdit = (preset) => {
        if (preset && Array.isArray(preset.prompts)) {
          const target = preset.prompts.find((p) => p.id === ref.id);
          if (target) {
            if (typeof fields.name === 'string') target.name = fields.name;
            if (typeof fields.content === 'string' && (typeof target.content === 'string' || fields.allowContent)) {
              target.content = fields.content;
            }
          }
        }
        return preset;
      };
      await callTH('updatePresetWith', 'in_use', applyPresetEdit, { render: 'debounced' });
      try {
        const loadedName = callTH('getLoadedPresetName');
        if (loadedName && loadedName !== 'in_use') {
          await callTH('updatePresetWith', loadedName, applyPresetEdit);
        }
      } catch (err) {
        logWarn('同步更新已保存预设文件失败', err);
      }
    } else if (ref.type === 'worldbook') {
      await callTH('updateWorldbookWith', ref.book, (entries) =>
        (entries || []).map((e) => {
          if (e.uid === ref.uid) {
            if (typeof fields.name === 'string') e.name = fields.name;
            if (typeof fields.content === 'string') e.content = fields.content;
          }
          return e;
        }),
      );
    } else if (ref.type === 'script') {
      const idMap = new Map([[ref.id, fields]]);
      await mutateScriptsByScope(ref.scope, idMap, (node, f) => {
        if (typeof f.name === 'string') node.name = f.name;
        if (typeof f.content === 'string') node.content = f.content;
      });
    } else if (ref.type === 'regex') {
      const opt = ref.scope === 'global'
        ? { type: 'global' }
        : (ref.scope === 'preset' ? { type: 'preset', name: 'in_use' } : { type: 'character', name: 'current' });
      await callTH('updateTavernRegexesWith', (regexes) => {
        (regexes || []).forEach((r) => {
          if (r.id === ref.id) {
            if (typeof fields.name === 'string') r.script_name = fields.name;
            if (typeof fields.find_regex === 'string') r.find_regex = fields.find_regex;
            if (typeof fields.replace_string === 'string') r.replace_string = fields.replace_string;
          }
        });
        return regexes;
      }, opt);
    }

    await refreshAllCatalogs();
    notify('success', `已保存并持久化「${fields.name || item.name}」`);
    return true;
  } catch (e) {
    logError('保存条目失败', e);
    notify('error', `保存失败: ${e && e.message ? e.message : e}`);
    return false;
  } finally {
    state.isBusy = false;
  }
}
