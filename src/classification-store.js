/**
 * Reviewable literature classification overlay.
 *
 * The legacy domain is a human-curated directory. New imports live at the
 * literature root and start unclassified. This store keeps the category
 * registry and explicit human assignments in a separate JSON file so moving a
 * document between categories never rewrites Markdown, original PDFs or the
 * embedding index.
 */
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';

export const CLASSIFICATION_FILE = 'literature-classifications.json';
export const CLASSIFICATION_STORE_VERSION = 1;
export const UNCATEGORIZED_LABEL = '未分类';
// Must match the `version` emitted by py/auto_classification.py and frozen in
// the local model artifact. Older automatic results stay in the overlay for
// audit but are not displayed once the rules change; they become pending.
export const AUTO_CLASSIFICATION_RULES_VERSION = 'local-auto-0.1';

export function emptyClassificationStore() {
  return { version: CLASSIFICATION_STORE_VERSION, updatedAt: null, categories: [], assignments: {} };
}

export function classificationStorePath(stateDir) {
  return path.join(stateDir, CLASSIFICATION_FILE);
}

function hasOwn(object, key) {
  return Boolean(object) && Object.prototype.hasOwnProperty.call(object, key);
}

function bad(message, status = 400) {
  return Object.assign(new Error(message), { status });
}

export async function readClassificationStore(stateDir) {
  try {
    const raw = JSON.parse(await fsp.readFile(classificationStorePath(stateDir), 'utf8'));
    if (raw && raw.version === CLASSIFICATION_STORE_VERSION && Array.isArray(raw.categories)
      && raw.assignments && typeof raw.assignments === 'object' && !Array.isArray(raw.assignments)) {
      return {
        version: CLASSIFICATION_STORE_VERSION,
        updatedAt: raw.updatedAt || null,
        categories: raw.categories.filter((item) => item && typeof item.id === 'string' && typeof item.name === 'string'),
        assignments: raw.assignments,
      };
    }
    throw new Error('分类记录文件格式无效');
  } catch (error) {
    if (error?.code === 'ENOENT') return emptyClassificationStore();
    throw error;
  }
}

export async function writeClassificationStore(stateDir, store) {
  const file = classificationStorePath(stateDir);
  await fsp.mkdir(path.dirname(file), { recursive: true });
  const next = {
    version: CLASSIFICATION_STORE_VERSION,
    updatedAt: new Date().toISOString(),
    categories: store.categories || [],
    assignments: store.assignments || {},
  };
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  await fsp.writeFile(tmp, `${JSON.stringify(next, null, 2)}\n`, 'utf8');
  await fsp.rename(tmp, file);
  return next;
}

export function stripNumericPrefix(text) {
  return String(text).replace(/^\d{2}_/, '').replace(/_/g, ' ');
}

export function categoryShortName(category) {
  return category.legacyName ? stripNumericPrefix(category.name) : category.name;
}

function normalizeName(value, { allowLegacyPrefix = false } = {}) {
  if (typeof value !== 'string') throw bad('分类名称必须是文本', 400);
  const name = value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!name) throw bad('分类名称不能为空', 400);
  const length = Array.from(name).length;
  if (length > 40) throw bad('分类名称过长（最多 40 个字符）', 400);
  if (/[\\/]/u.test(name)) throw bad('分类名称不能包含斜杠', 400);
  if (name === UNCATEGORIZED_LABEL || name === '全部' || name.toLowerCase() === 'all') {
    throw bad(`“${name}”是保留的筛选名称，请换一个分类名称`, 400);
  }
  if (!allowLegacyPrefix && /^\d{2}_/.test(name)) {
    throw bad('新分类不能以“两位数字_”开头，以免与旧目录自动分类混淆', 400);
  }
  return name;
}

function ensureUniqueName(categories, name, shortName, exceptId = null) {
  const key = name.toLowerCase();
  const shortKey = shortName.toLowerCase();
  for (const item of categories) {
    if (item.id === exceptId) continue;
    const existing = [item.name, item.shortName || categoryShortName(item)];
    if (existing.some((value) => String(value).toLowerCase() === key || String(value).toLowerCase() === shortKey)) {
      throw bad(`已有同名或显示名相同的分类：${item.name}`, 409);
    }
  }
}

/**
 * Add the catalog's legacy directory categories as stable in-memory entries.
 * They are materialized into the JSON store the first time it is written.
 * Existing entries (including renamed or archived legacy categories) win.
 */
export function materializeLegacyCategories(store, legacyNames = []) {
  const next = {
    version: CLASSIFICATION_STORE_VERSION,
    updatedAt: store.updatedAt || null,
    categories: (store.categories || []).map((item) => ({ ...item })),
    assignments: store.assignments || {},
  };
  const now = new Date().toISOString();
  let order = next.categories.reduce((max, item) => Math.max(max, Number.isFinite(item.order) ? item.order : -1), -1) + 1;
  const seen = new Set();
  for (const raw of legacyNames) {
    if (typeof raw !== 'string' || !raw.trim() || seen.has(raw)) continue;
    seen.add(raw);
    if (next.categories.some((item) => item.legacyName === raw || item.id === raw)) continue;
    next.categories.push({
      id: raw, name: raw, shortName: stripNumericPrefix(raw), legacyName: raw,
      order: order++, status: 'active', custom: false, createdAt: now, updatedAt: now,
    });
  }
  return next;
}

function activeCategory(store, id) {
  if (typeof id !== 'string') return null;
  return store.categories.find((item) => item.id === id && item.status === 'active') || null;
}

/**
 * Resolve the effective category for one literature item.
 * Priority: explicit human assignment > migration fallback > legacy directory
 * > accepted automatic suggestion. Manual assignments (including "leave in
 * 未分类") always win; low-confidence automatic results have no categoryId and
 * therefore never change the displayed category.
 */
export function resolveEffectiveCategory(store, docId, legacyCategoryId = null) {
  const assignment = store.assignments?.[docId] || null;
  const manual = assignment?.manual;
  if (manual && hasOwn(manual, 'categoryId')) {
    if (manual.categoryId === null || manual.categoryId === '') return { categoryId: null, origin: 'manual' };
    return activeCategory(store, manual.categoryId)
      ? { categoryId: manual.categoryId, origin: 'manual' }
      : { categoryId: null, origin: 'manual' };
  }
  const fallback = assignment?.fallback;
  if (fallback && hasOwn(fallback, 'categoryId')) {
    if (fallback.categoryId === null || fallback.categoryId === '') return { categoryId: null, origin: 'fallback' };
    return activeCategory(store, fallback.categoryId)
      ? { categoryId: fallback.categoryId, origin: 'fallback' }
      : { categoryId: null, origin: 'fallback' };
  }
  if (legacyCategoryId && activeCategory(store, legacyCategoryId)) {
    return { categoryId: legacyCategoryId, origin: 'directory' };
  }
  const auto = assignment?.auto;
  if (auto && auto.ruleVersion === AUTO_CLASSIFICATION_RULES_VERSION
    && auto.status === 'accepted' && typeof auto.categoryId === 'string'
    && activeCategory(store, auto.categoryId)) {
    return { categoryId: auto.categoryId, origin: 'auto' };
  }
  return { categoryId: null, origin: 'none' };
}

/**
 * Store one bounded automatic-classification result on a document. It only
 * writes to the overlay; it never touches manual/fallback assignments, source
 * files, Markdown or vectors. A result for an archived category is kept as an
 * abstention with no categoryId so it cannot display as an active category.
 */
export function recordAutomaticClassification(store, docId, raw) {
  if (typeof docId !== 'string' || !docId.trim()) throw bad('缺少文档 id', 400);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw bad('自动分类结果格式无效', 400);
  const ruleVersion = typeof raw.ruleVersion === 'string' && raw.ruleVersion.trim()
    ? raw.ruleVersion.trim().slice(0, 80) : AUTO_CLASSIFICATION_RULES_VERSION;
  let categoryId = typeof raw.categoryId === 'string' && raw.categoryId ? raw.categoryId : null;
  if (categoryId && !activeCategory(store, categoryId)) categoryId = null;
  const top = Array.isArray(raw.top)
    ? raw.top.slice(0, 3).map((item) => ({
      categoryId: typeof item?.categoryId === 'string' ? item.categoryId : null,
      name: String(item?.name || '').slice(0, 80),
      probability: Number.isFinite(Number(item?.probability)) ? Math.round(Number(item.probability) * 10000) / 10000 : null,
    })).filter((item) => item.categoryId)
    : [];
  const accepted = raw.status === 'accepted' && Boolean(categoryId);
  const now = new Date().toISOString();
  const auto = {
    categoryId: accepted ? categoryId : null,
    suggestedCategoryId: categoryId,
    status: accepted ? 'accepted' : 'abstained',
    confidence: Number.isFinite(Number(raw.confidence)) ? Math.round(Number(raw.confidence) * 10000) / 10000 : null,
    margin: Number.isFinite(Number(raw.margin)) ? Math.round(Number(raw.margin) * 10000) / 10000 : null,
    tier: ['strong', 'maybe', 'weak', 'none', 'no_keywords'].includes(raw.tier) ? raw.tier : 'none',
    top,
    signals: raw.signals && typeof raw.signals === 'object' ? raw.signals : null,
    reasons: Array.isArray(raw.reasons) ? raw.reasons.slice(0, 8).map((x) => String(x).slice(0, 160)) : [],
    ruleVersion,
    modelVersion: typeof raw.modelVersion === 'string' ? raw.modelVersion.slice(0, 80) : null,
    autoAt: now,
  };
  // The signals object comes from our own worker; keep only bounded, known
  // shapes so an invalid worker cannot bloat or pollute the overlay.
  if (auto.signals) {
    const source = auto.signals;
    auto.signals = {
      keyword: source.keyword && typeof source.keyword === 'object' ? {
        available: Boolean(source.keyword.available),
        top: Array.isArray(source.keyword.top) ? source.keyword.top.slice(0, 3).map((x) => ({
          categoryId: typeof x?.categoryId === 'string' ? x.categoryId : null,
          name: String(x?.name || '').slice(0, 80), score: Number.isFinite(Number(x?.score)) ? Number(x.score) : null,
          matched: Array.isArray(x?.matched) ? x.matched.slice(0, 8).map((t) => String(t).slice(0, 80)) : [],
        })) : [],
        gap: Number.isFinite(Number(source.keyword.gap)) ? Math.round(Number(source.keyword.gap) * 10000) / 10000 : null,
        terms: Array.isArray(source.keyword.terms) ? source.keyword.terms.slice(0, 16).map((t) => String(t).slice(0, 80)) : [],
        source: typeof source.keyword.source === 'string' ? source.keyword.source.slice(0, 40) : null,
      } : null,
      content: source.content && typeof source.content === 'object' ? {
        available: Boolean(source.content.available),
        top: Array.isArray(source.content.top) ? source.content.top.slice(0, 3).map((x) => ({
          categoryId: typeof x?.categoryId === 'string' ? x.categoryId : null,
          name: String(x?.name || '').slice(0, 80), score: Number.isFinite(Number(x?.score)) ? Number(x.score) : null,
        })) : [],
        confidence: Number.isFinite(Number(source.content.confidence)) ? Math.round(Number(source.content.confidence) * 10000) / 10000 : null,
        margin: Number.isFinite(Number(source.content.margin)) ? Math.round(Number(source.content.margin) * 10000) / 10000 : null,
      } : null,
    };
  }
  const assignment = store.assignments[docId] || {};
  assignment.auto = auto;
  store.assignments[docId] = assignment;
  return auto;
}

/** Create a new active category with a stable opaque id. Mutates `store`. */
export function createCategory(store, rawName) {
  const name = normalizeName(rawName);
  const shortName = name;
  ensureUniqueName(store.categories, name, shortName);
  let id;
  do {
    id = `cat-${crypto.randomBytes(6).toString('hex')}`;
  } while (store.categories.some((item) => item.id === id));
  const now = new Date().toISOString();
  const order = store.categories.reduce((max, item) => Math.max(max, Number.isFinite(item.order) ? item.order : -1), -1) + 1;
  const category = {
    id, name, shortName, legacyName: null, order, status: 'active', custom: true, createdAt: now, updatedAt: now,
  };
  store.categories.push(category);
  return category;
}

/** Rename an active category; its id and every assignment stay stable. */
export function renameCategory(store, id, rawName) {
  const category = store.categories.find((item) => item.id === id);
  if (!category) throw bad('分类不存在或已被删除', 404);
  if (category.status !== 'active') throw bad('已删除的分类不能重命名', 409);
  const allowLegacyPrefix = Boolean(category.legacyName);
  const name = normalizeName(rawName, { allowLegacyPrefix });
  const shortName = allowLegacyPrefix ? stripNumericPrefix(name) : name;
  ensureUniqueName(store.categories, name, shortName, id);
  category.name = name;
  category.shortName = shortName;
  category.updatedAt = new Date().toISOString();
  return category;
}

/**
 * Archive a category and explicitly carry its documents forward.
 * `moveTo` is an active category id or null for 未分类. Documents previously
 * categorized by the legacy directory get a fallback assignment so archiving a
 * legacy category does not silently resurrect via its old directory. Mutates
 * `store`.
 */
export function deleteCategory(store, id, moveTo = null, documents = []) {
  const category = store.categories.find((item) => item.id === id);
  if (!category) throw bad('分类不存在或已被删除', 404);
  if (category.status !== 'active') throw bad('分类已经删除', 409);
  let targetId = moveTo === undefined ? null : moveTo;
  if (targetId === '') targetId = null;
  if (targetId !== null) {
    if (typeof targetId !== 'string' || targetId === id || !activeCategory(store, targetId)) {
      throw bad('目标分类不存在、已删除，或就是当前分类', 400);
    }
  }
  const serializedDocs = Array.isArray(documents) ? documents : [];
  const affected = serializedDocs
    .filter((doc) => doc && typeof doc.id === 'string'
      && resolveEffectiveCategory(store, doc.id, doc.legacyCategoryId || null).categoryId === id)
    .map((doc) => doc.id);
  const now = new Date().toISOString();
  category.status = 'archived';
  category.archivedAt = now;
  category.updatedAt = now;
  const affectedSet = new Set(affected);
  for (const docId of affected) {
    const assignment = store.assignments[docId] || {};
    if (assignment.manual && hasOwn(assignment.manual, 'categoryId')) {
      assignment.manual = { ...assignment.manual, categoryId: targetId, updatedAt: now };
    } else if (assignment.auto && assignment.auto.categoryId === id) {
      // Automatic suggestions are not human moves: drop the stale suggestion
      // so the document becomes eligible for a fresh classification instead of
      // silently inheriting a fallback that would outrank future suggestions.
      delete assignment.auto;
    } else {
      assignment.fallback = { categoryId: targetId, updatedAt: now, fromCategoryId: id };
    }
    store.assignments[docId] = assignment;
  }
  // Clean up assignments that point at this category for documents no longer
  // present in the cache (or already migrated).
  for (const [docId, assignment] of Object.entries(store.assignments)) {
    if (affectedSet.has(docId)) continue;
    if (assignment?.manual && hasOwn(assignment.manual, 'categoryId') && assignment.manual.categoryId === id) {
      assignment.manual = { ...assignment.manual, categoryId: targetId, updatedAt: now };
    }
    if (assignment?.fallback && hasOwn(assignment.fallback, 'categoryId') && assignment.fallback.categoryId === id) {
      assignment.fallback = { categoryId: targetId, updatedAt: now, fromCategoryId: id };
    }
    if (assignment?.auto && assignment.auto.categoryId === id) delete assignment.auto;
    if (!assignment?.manual && !assignment?.fallback && !assignment?.auto) delete store.assignments[docId];
  }
  return { category, moved: affected.length, moveTo: targetId };
}

/** Explicitly assign one literature document. `categoryId = null` means 未分类. */
export function assignDocumentCategory(store, docId, legacyCategoryId, rawCategoryId) {
  if (typeof docId !== 'string' || !docId.trim()) throw bad('缺少文档 id', 400);
  let targetId = rawCategoryId === undefined || rawCategoryId === '' ? null : rawCategoryId;
  if (targetId !== null) {
    if (typeof targetId !== 'string' || !activeCategory(store, targetId)) throw bad('目标分类不存在或已删除', 400);
  }
  const now = new Date().toISOString();
  const assignment = store.assignments[docId] || {};
  assignment.manual = { categoryId: targetId, updatedAt: now };
  store.assignments[docId] = assignment;
  return { categoryId: targetId, legacyCategoryId: legacyCategoryId || null, origin: 'manual' };
}

/**
 * Undo the human override first; fallback or legacy directory comes back.
 * With no human override, an accepted automatic decision can be explicitly
 * dismissed: it returns to 未分类, keeps no active suggestion, and stays a
 * processed decision until the user runs automatic classification again.
 */
export function resetDocumentCategory(store, docId) {
  const assignment = store.assignments?.[docId];
  if (assignment?.manual) {
    delete assignment.manual;
    if (!assignment.fallback && !assignment.auto) delete store.assignments[docId];
    return true;
  }
  if (assignment?.auto?.status === 'accepted' && assignment.auto.ruleVersion === AUTO_CLASSIFICATION_RULES_VERSION) {
    assignment.auto = {
      ...assignment.auto,
      categoryId: null,
      suggestedCategoryId: null,
      status: 'abstained',
      dismissed: true,
      dismissedAt: new Date().toISOString(),
    };
    return true;
  }
  return false;
}
