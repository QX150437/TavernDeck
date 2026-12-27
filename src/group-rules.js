import {
  TYPE_LABELS, genId, makeItemKey, cloneItemRef, getST, hasTH, callTH, notify, logWarn,
} from './utils.js';
import {
  state, saveStore, ensureSchemesPool, getActiveScheme, setActiveSchemeId,
  getSharedGroups, findGroupNode, findGroupPath, normalizeGroupNode,
  getEntryAlias,
} from './store.js';
import { resolveGroupItemStatus, applyItemMutations } from './catalog.js';

let lastAutoMatchContextKey = '';
let manualSchemeLockUntil = 0;

export function markManualSchemeSwitch() {
  manualSchemeLockUntil = Date.now() + 8000;
}

export function isSharedGroupId(groupId) {
  if (!groupId) return false;
  return !!findGroupNode(getSharedGroups(), groupId);
}

export function getDisplayGroups(scheme = getActiveScheme()) {
  const shared = getSharedGroups();
  const own = Array.isArray(scheme?.groups) ? scheme.groups : [];
  return [...shared, ...own];
}

export function findAnyGroupNode(scheme, targetId) {
  const shared = getSharedGroups();
  const sHit = findGroupNode(shared, targetId);
  if (sHit) return { ...sHit, isShared: true };
  const own = Array.isArray(scheme?.groups) ? scheme.groups : [];
  const oHit = findGroupNode(own, targetId);
  if (oHit) return { ...oHit, isShared: false };
  return null;
}

export function findAnyGroupPath(scheme, targetId) {
  const shared = getSharedGroups();
  const sPath = findGroupPath(shared, targetId);
  if (sPath) return sPath;
  const own = Array.isArray(scheme?.groups) ? scheme.groups : [];
  return findGroupPath(own, targetId);
}

export function getGroupRule(group) {
  const r = group?.meta?.rule;
  if (!r || typeof r !== 'object') return null;
  return {
    enabled: !!r.enabled,
    source: ['all', 'preset', 'worldbook', 'script', 'regex'].includes(r.source) ? r.source : 'all',
    book: typeof r.book === 'string' ? r.book.trim() : '',
    keyword: typeof r.keyword === 'string' ? r.keyword : '',
    isRegex: !!r.isRegex,
    onlyEnabled: !!r.onlyEnabled,
    excludeKeys: Array.isArray(r.excludeKeys) ? r.excludeKeys.filter(Boolean).map(String) : [],
  };
}

export function listAllCatalogEntries() {
  const out = [];
  (state.catalog?.preset || []).forEach((it) => out.push(it));
  (state.catalog?.worldbook?.groups || []).forEach((g) => (g.items || []).forEach((it) => out.push(it)));
  (state.catalog?.script || []).forEach((g) => (g.items || []).forEach((it) => out.push(it)));
  (state.catalog?.regex || []).forEach((g) => (g.items || []).forEach((it) => out.push(it)));
  return out;
}

export function compileRuleMatcher(rule) {
  const kw = String(rule?.keyword || '').trim();
  if (!kw) return () => true;
  if (rule.isRegex) {
    try {
      const m = kw.match(/^\/(.+)\/([gimsuy]*)$/);
      const re = m ? new RegExp(m[1], m[2].replace(/g/g, '') || 'i') : new RegExp(kw, 'i');
      return (text) => re.test(String(text || ''));
    } catch (e) {
      return () => false;
    }
  }
  const tokens = kw.toLowerCase().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return () => true;
  return (text) => {
    const low = String(text || '').toLowerCase();
    return tokens.every((tk) => low.includes(tk));
  };
}

export function evaluateRuleItems(group, ruleOverride = null) {
  const rule = ruleOverride || getGroupRule(group);
  if (!rule || !rule.enabled) return [];
  const hasFilter = rule.source !== 'all' || !!rule.book || !!String(rule.keyword || '').trim() || rule.onlyEnabled;
  if (!hasFilter) return [];
  const excludeSet = new Set(rule.excludeKeys || []);
  const matchName = compileRuleMatcher(rule);
  const results = [];
  listAllCatalogEntries().forEach((item) => {
    if (!item || !item.key) return;
    if (excludeSet.has(item.key) || (item.legacyKey && excludeSet.has(item.legacyKey))) return;
    if (rule.source !== 'all' && item.type !== rule.source) return;
    if (rule.book && (item.type !== 'worldbook' || item.book !== rule.book)) return;
    if (rule.onlyEnabled && !item.enabled) return;
    const matchTarget = `${item.name || ''} ${item.folder || ''} ${item.book || ''}`;
    if (!matchName(matchTarget)) return;
    results.push({
      key: item.key,
      ref: cloneItemRef(item.ref) || { ...item.ref, key: item.key },
      entry: item,
      _fromRule: true,
    });
  });
  return results;
}

export function resolveEffectiveGroupItems(group, scheme = getActiveScheme()) {
  const seen = new Set();
  const out = [];
  (group?.items || []).forEach((ref) => {
    const st = resolveGroupItemStatus(ref, scheme);
    const k = st.key;
    if (!k || seen.has(k)) return;
    seen.add(k);
    out.push({
      key: k,
      ref,
      entry: st.entry,
      blockedReason: st.blockedReason,
      blockedBadge: st.blockedBadge,
      _fromRule: false,
    });
  });
  const ruleItems = evaluateRuleItems(group);
  ruleItems.forEach((ri) => {
    if (seen.has(ri.key) || (ri.entry?.legacyKey && seen.has(ri.entry.legacyKey))) return;
    seen.add(ri.key);
    out.push({
      key: ri.key,
      ref: ri.ref,
      entry: ri.entry,
      blockedReason: '',
      blockedBadge: '',
      _fromRule: true,
    });
  });
  return out;
}

export function getGroupCategories(scheme = getActiveScheme()) {
  const set = new Set();
  const walk = (groups) => {
    (groups || []).forEach((g) => {
      const cat = String(g?.meta?.category || '').trim();
      if (cat) set.add(cat);
      if (Array.isArray(g?.children)) walk(g.children);
    });
  };
  walk(getDisplayGroups(scheme));
  return Array.from(set).sort((a, b) => a.localeCompare(b, 'zh-CN'));
}

export function collectGroupSummaryText(group, scheme = getActiveScheme()) {
  if (group?.meta?.collapsedSummary === false) return '';
  const rows = resolveEffectiveGroupItems(group, scheme);
  const activeRows = rows.filter((r) => !!r.entry?.enabled);
  if (activeRows.length === 0) return '';
  const names = activeRows.map((r) => getEntryAlias(r.key) || r.entry?.name || r.ref?.name || r.key);
  if (group.mode === 'single') {
    return names.length === 1 ? names[0] : `${names[0]} +${names.length - 1}`;
  }
  const head = names.slice(0, 2).join(' · ');
  return names.length > 2 ? `${head} · +${names.length - 2}` : head;
}

export function collectReferencedKeys(scheme = getActiveScheme()) {
  const set = new Set();
  const walk = (groups) => {
    (groups || []).forEach((g) => {
      resolveEffectiveGroupItems(g, scheme).forEach((r) => {
        set.add(r.key);
        if (r.entry?.key) set.add(r.entry.key);
        if (r.entry?.legacyKey) set.add(r.entry.legacyKey);
      });
      if (Array.isArray(g?.children)) walk(g.children);
    });
  };
  walk(getDisplayGroups(scheme));
  return set;
}

export function collectAllEnabledItems() {
  return listAllCatalogEntries().filter((it) => !!it.enabled);
}

export function collectUngroupedItems(scheme = getActiveScheme()) {
  const refSet = collectReferencedKeys(scheme);
  return listAllCatalogEntries().filter(
    (it) => !refSet.has(it.key) && (!it.legacyKey || !refSet.has(it.legacyKey)),
  );
}

export function findMissingGroupItems(groups = null, scheme = getActiveScheme()) {
  const list = groups || getDisplayGroups(scheme);
  const out = [];
  const walk = (nodes) => {
    (nodes || []).forEach((g) => {
      (g.items || []).forEach((ref) => {
        const st = resolveGroupItemStatus(ref, scheme);
        if (!st.entry && !st.blockedReason) {
          out.push({
            groupId: g.id,
            groupName: g.name,
            isShared: isSharedGroupId(g.id),
            key: st.key,
            ref,
          });
        }
      });
      if (Array.isArray(g.children)) walk(g.children);
    });
  };
  walk(list);
  return out;
}

function normNameForScore(s) {
  return String(s || '').toLowerCase().replace(/[\s_\-—·[\]()（）【】]/g, '');
}

export function suggestRebindCandidates(ref) {
  const targetName = normNameForScore(ref?.name || ref?.id || ref?.uid || '');
  const all = listAllCatalogEntries();
  const scored = all.map((it) => {
    let score = 0;
    if (it.type === ref?.type) score += 20;
    if (ref?.type === 'worldbook' && it.book === ref?.book) score += 25;
    if (ref?.type === 'script' && it.scope === ref?.scope) score += 10;
    if (ref?.type === 'regex' && it.scope === ref?.scope) score += 10;
    const cand = normNameForScore(it.name);
    if (targetName && cand) {
      if (cand === targetName) score += 100;
      else if (cand.includes(targetName) || targetName.includes(cand)) score += 55;
      else {
        let common = 0;
        const used = new Set(targetName.split(''));
        for (let i = 0; i < cand.length; i++) {
          if (used.has(cand[i])) common++;
        }
        score += Math.round((common / Math.max(targetName.length, cand.length)) * 30);
      }
    }
    return { item: it, score };
  });
  return scored
    .filter((x) => x.score >= 25)
    .sort((a, b) => b.score - a.score)
    .slice(0, 6)
    .map((x) => x.item);
}

export function replaceGroupItemRef(groupId, oldKey, newEntry) {
  const scheme = getActiveScheme();
  const found = findAnyGroupNode(scheme, groupId);
  if (!found || !newEntry) return false;
  const items = found.group.items || [];
  const idx = items.findIndex((it) => (it.key || makeItemKey(it)) === oldKey);
  if (idx < 0) return false;
  const cloned = cloneItemRef(newEntry.ref);
  if (!cloned) return false;
  const dup = items.findIndex((it, i) => i !== idx && (it.key || makeItemKey(it)) === cloned.key);
  if (dup >= 0) items.splice(idx, 1);
  else items[idx] = cloned;
  saveStore(state.store);
  return true;
}

export function cleanupMissingItems(groupId = '') {
  const scheme = getActiveScheme();
  let removed = 0;
  const cleanNode = (g) => {
    const before = (g.items || []).length;
    g.items = (g.items || []).filter((ref) => {
      const st = resolveGroupItemStatus(ref, scheme);
      return !!st.entry || !!st.blockedReason;
    });
    removed += before - g.items.length;
    if (Array.isArray(g.children)) g.children.forEach(cleanNode);
  };
  if (groupId) {
    const found = findAnyGroupNode(scheme, groupId);
    if (found) cleanNode(found.group);
  } else {
    getDisplayGroups(scheme).forEach(cleanNode);
  }
  if (removed > 0) saveStore(state.store);
  return removed;
}

export function excludeRuleItemInGroup(groupId, itemKey) {
  const found = findAnyGroupNode(getActiveScheme(), groupId);
  if (!found) return false;
  found.group.meta = found.group.meta || {};
  const rule = found.group.meta.rule || (found.group.meta.rule = {});
  const arr = Array.isArray(rule.excludeKeys) ? rule.excludeKeys : [];
  if (!arr.includes(itemKey)) arr.push(itemKey);
  rule.excludeKeys = arr;
  saveStore(state.store);
  return true;
}

export function sortGroupItems(groupId, mode) {
  const scheme = getActiveScheme();
  const found = findAnyGroupNode(scheme, groupId);
  if (!found || !Array.isArray(found.group.items) || found.group.items.length < 2) return false;
  const catalogIdx = new Map();
  listAllCatalogEntries().forEach((it, idx) => catalogIdx.set(it.key, idx));
  const typeOrder = { preset: 0, worldbook: 1, script: 2, regex: 3 };
  found.group.items.sort((a, b) => {
    const sa = resolveGroupItemStatus(a, scheme);
    const sb = resolveGroupItemStatus(b, scheme);
    const na = String(sa.entry?.name || a.name || a.id || sa.key);
    const nb = String(sb.entry?.name || b.name || b.id || sb.key);
    if (mode === 'enabled') {
      const ea = sa.entry?.enabled ? 0 : 1;
      const eb = sb.entry?.enabled ? 0 : 1;
      if (ea !== eb) return ea - eb;
      return na.localeCompare(nb, 'zh-CN');
    }
    if (mode === 'type') {
      const ta = typeOrder[a.type] ?? 9;
      const tb = typeOrder[b.type] ?? 9;
      if (ta !== tb) return ta - tb;
      return na.localeCompare(nb, 'zh-CN');
    }
    if (mode === 'catalog') {
      const ia = catalogIdx.get(sa.entry?.key || sa.key) ?? 999999;
      const ib = catalogIdx.get(sb.entry?.key || sb.key) ?? 999999;
      return ia - ib;
    }
    return na.localeCompare(nb, 'zh-CN');
  });
  saveStore(state.store);
  return true;
}

function cloneGroupDeep(node) {
  const copy = JSON.parse(JSON.stringify(node));
  const reId = (g) => {
    g.id = genId();
    g.children = Array.isArray(g.children) ? g.children.map(reId) : [];
    return g;
  };
  return reId(copy);
}

export function duplicateGroupInPlace(groupId) {
  const found = findAnyGroupNode(getActiveScheme(), groupId);
  if (!found) return null;
  const copy = cloneGroupDeep(found.group);
  copy.name = `${copy.name} (副本)`;
  found.list.splice(found.index + 1, 0, copy);
  saveStore(state.store);
  return copy;
}

export function transferGroupToTarget(groupId, targetSchemeId, op = 'copy') {
  const active = getActiveScheme();
  const found = findAnyGroupNode(active, groupId);
  if (!found) return false;
  const isToShared = targetSchemeId === '__shared__';
  if (op === 'move' && isToShared && found.isShared) return false;
  if (op === 'move' && !isToShared && !found.isShared && targetSchemeId === active.id) return false;

  const targetList = isToShared
    ? getSharedGroups(true)
    : ensureSchemesPool().find((s) => s.id === targetSchemeId)?.groups;
  if (!Array.isArray(targetList)) return false;

  const node = op === 'move' ? found.list.splice(found.index, 1)[0] : cloneGroupDeep(found.group);
  if (op === 'copy' && !found.isShared && !isToShared && targetSchemeId === active.id) {
    node.name = `${node.name} (副本)`;
  }
  targetList.push(node);
  saveStore(state.store);
  return true;
}

export function packItemsIntoNewGroup(name, items, opts = {}) {
  const cleanName = String(name || '').trim();
  if (!cleanName) return null;
  const refs = [];
  const seen = new Set();
  (items || []).forEach((it) => {
    const cloned = cloneItemRef(it?.ref || it);
    if (cloned && !seen.has(cloned.key)) {
      seen.add(cloned.key);
      refs.push(cloned);
    }
  });
  const newGroup = normalizeGroupNode({
    id: genId(),
    name: cleanName,
    mode: opts.mode === 'single' ? 'single' : 'multi',
    collapsed: false,
    items: refs,
    children: [],
    meta: {
      memoryToggle: opts.mode !== 'single' && !!opts.memoryToggle,
      category: String(opts.category || '').trim(),
      viewMode: opts.viewMode || 'list',
    },
  });
  if (opts.shared) {
    getSharedGroups(true).push(newGroup);
  } else {
    getActiveScheme().groups.push(newGroup);
  }
  saveStore(state.store);
  return newGroup;
}

export function getSchemeScenes(scheme = getActiveScheme()) {
  if (!scheme) return [];
  if (!Array.isArray(scheme.scenes)) scheme.scenes = [];
  return scheme.scenes;
}

export function captureCurrentSceneItems(scheme = getActiveScheme(), onlyEnabled = false) {
  const map = new Map();
  const walk = (groups) => {
    (groups || []).forEach((g) => {
      resolveEffectiveGroupItems(g, scheme).forEach((r) => {
        if (!r.entry) return;
        if (onlyEnabled && !r.entry.enabled) return;
        map.set(r.entry.key, {
          key: r.entry.key,
          ref: cloneItemRef(r.entry.ref) || r.entry.ref,
          enabled: !!r.entry.enabled,
        });
      });
      if (Array.isArray(g.children)) walk(g.children);
    });
  };
  walk(getDisplayGroups(scheme));
  return Array.from(map.values());
}

export function saveSchemeScene(name, existingId = '', opts = {}) {
  const scheme = getActiveScheme();
  const scenes = getSchemeScenes(scheme);
  const cleanName = String(name || '').trim();
  if (!cleanName) return null;
  const items = captureCurrentSceneItems(scheme, !!opts.onlyEnabled);
  if (existingId) {
    const target = scenes.find((s) => s.id === existingId);
    if (target) {
      target.name = cleanName;
      if (opts.updateItems !== false) target.items = items;
      target.updatedAt = Date.now();
      saveStore(state.store);
      return target;
    }
  }
  const scene = {
    id: genId(),
    name: cleanName,
    items,
    updatedAt: Date.now(),
  };
  scenes.push(scene);
  saveStore(state.store);
  return scene;
}

export function deleteSchemeScene(sceneId) {
  const scheme = getActiveScheme();
  const scenes = getSchemeScenes(scheme);
  const idx = scenes.findIndex((s) => s.id === sceneId);
  if (idx < 0) return false;
  scenes.splice(idx, 1);
  saveStore(state.store);
  return true;
}

export async function applySchemeScene(sceneId) {
  const scheme = getActiveScheme();
  const scene = getSchemeScenes(scheme).find((s) => s.id === sceneId);
  if (!scene) return { ok: false, count: 0 };
  const muts = [];
  let missingCount = 0;
  (scene.items || []).forEach((it) => {
    const st = resolveGroupItemStatus(it.ref || { key: it.key }, scheme);
    if (!st.entry) { missingCount++; return; }
    if (!!st.entry.enabled !== !!it.enabled) {
      muts.push({ ref: st.entry.ref, enabled: !!it.enabled });
    }
  });
  state.activeSceneId = scene.id;
  if (muts.length > 0) {
    const ok = await applyItemMutations(muts);
    if (ok) {
      notify('success', `已切换场景「${scene.name}」（变更 ${muts.length} 项${missingCount ? `，跳过失效 ${missingCount} 项` : ''}）`);
    }
    return { ok, count: muts.length };
  }
  notify('info', `当前已处于场景「${scene.name}」状态`);
  return { ok: true, count: 0 };
}

export function getCurrentChatContext() {
  let charName = '';
  let chatId = '';
  try {
    if (hasTH('getCurrentCharacterName')) charName = String(callTH('getCurrentCharacterName') || '').trim();
  } catch (e) {}
  try {
    const st = getST();
    chatId = String(st?.getCurrentChatId?.() || st?.chatId || '').trim();
  } catch (e) {}
  return { charName, chatId };
}

export function maybeAutoSwitchScheme() {
  if (state.store?.extensions?.autoSwitchScheme === false) return null;
  if (Date.now() < manualSchemeLockUntil) return null;
  const { charName, chatId } = getCurrentChatContext();
  if (!charName && !chatId) return null;
  const ctxKey = `${charName}::${chatId}`;
  if (ctxKey === lastAutoMatchContextKey) return null;
  lastAutoMatchContextKey = ctxKey;

  const pool = ensureSchemesPool();
  let matched = null;
  if (chatId) {
    matched = pool.find((s) => Array.isArray(s.autoMatch?.chatIds) && s.autoMatch.chatIds.includes(chatId));
  }
  if (!matched && charName) {
    matched = pool.find((s) => Array.isArray(s.autoMatch?.charNames) && s.autoMatch.charNames.includes(charName));
  }
  if (!matched) return null;
  const cur = getActiveScheme();
  if (cur.id === matched.id) return null;
  try {
    setActiveSchemeId(matched.id);
    notify('info', `已按${chatId && matched.autoMatch?.chatIds?.includes(chatId) ? '当前聊天' : '角色卡'}自动切换方案：「${matched.name}」`);
    return matched;
  } catch (e) {
    logWarn('自动切换方案失败', e);
    return null;
  }
}

export function collectGroupExportSummary(group) {
  const modeLabel = group.mode === 'single' ? '单选' : '多选';
  const tags = [modeLabel];
  if (group.meta?.viewMode === 'chips') tags.push('胶囊');
  if (group.meta?.viewMode === 'select') tags.push('下拉');
  if (group.meta?.locked) tags.push('已锁');
  if (group.meta?.required) tags.push('必选');
  if (group.meta?.mutexChannel) tags.push(`互斥:${group.meta.mutexChannel}`);
  if (group.meta?.rule?.enabled) tags.push('动态规则');
  return tags;
}

export function getTypeLabelSafe(type) {
  return TYPE_LABELS[type] || type || '条目';
}
