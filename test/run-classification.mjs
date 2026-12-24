/**
 * Dependency-free classification-overlay tests.
 * All knowledge documents live in a throwaway directory; the real workspace
 * library, its overlays and its vector index are never touched.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath, pathToFileURL } from 'node:url';

const pluginDir = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-workspace-library-classification-test-'));
const load = (rel) => import(pathToFileURL(path.join(pluginDir, rel)).href);
const store = await load('src/classification-store.js');
const { KnowledgeBrowser, registerKnowledgeBrowser } = await load('src/knowledge-browser.js');

let passed = 0;
const failures = [];
async function check(title, fn) {
  try {
    await fn();
    passed++;
    console.log(`ok ${passed} - ${title}`);
  } catch (error) {
    failures.push(title);
    console.error(`not ok - ${title}\n${error && error.stack ? error.stack : error}`);
  }
}
const digest = (value) => createHash('sha256').update(value).digest('hex');

await check('classification store: legacy directories, stable ids, manual priority, reset, rename and validation', async () => {
  const legacyNames = ['01_爆炸力学与冲击波', '02_弹药与战斗部'];
  const s = store.materializeLegacyCategories(store.emptyClassificationStore(), legacyNames);
  assert.deepEqual(s.categories.map((c) => c.id), legacyNames);
  assert.equal(s.categories[0].shortName, '爆炸力学与冲击波');
  assert.equal(store.categoryShortName(s.categories[1]), '弹药与战斗部');

  const legacyDoc = '文献/01_爆炸力学与冲击波/legacy.md';
  assert.deepEqual(store.resolveEffectiveCategory(s, legacyDoc, legacyNames[0]), { categoryId: legacyNames[0], origin: 'directory' });
  assert.deepEqual(store.resolveEffectiveCategory(s, '文献/root.md', null), { categoryId: null, origin: 'none' });
  const a = store.createCategory(s, '反应材料与冲击引发');
  const b = store.createCategory(s, '终点毁伤与弹药');
  assert.match(a.id, /^cat-[0-9a-f]+$/u);
  assert.notEqual(a.id, b.id);
  assert.equal(a.custom, true);
  assert.equal(a.status, 'active');
  assert.equal(a.shortName, a.name);

  for (const [bad, status, pattern] of [
    ['   ', 400, /不能为空/u], ['含/斜杠', 400, /斜杠/u], ['x'.repeat(41), 400, /过长/u],
    ['全部', 400, /保留/u], ['未分类', 400, /保留/u], ['06_反应材料', 400, /两位数字_/u],
    ['反应材料与冲击引发', 409, /已有同名/u], ['爆炸力学与冲击波', 409, /已有同名/u],
  ]) {
    assert.throws(() => store.createCategory(s, bad), (error) => error.status === status && pattern.test(error.message));
  }

  // Renames preserve ids and every assignment; duplicate display names fail.
  store.assignDocumentCategory(s, legacyDoc, legacyNames[0], a.id);
  assert.deepEqual(store.resolveEffectiveCategory(s, legacyDoc, legacyNames[0]), { categoryId: a.id, origin: 'manual' });
  store.renameCategory(s, a.id, '反应材料与冲击');
  assert.equal(s.categories.find((c) => c.id === a.id).name, '反应材料与冲击');
  assert.equal(store.resolveEffectiveCategory(s, legacyDoc, legacyNames[0]).categoryId, a.id);
  assert.throws(() => store.renameCategory(s, a.id, '终点毁伤与弹药'), (error) => error.status === 409);
  assert.throws(() => store.renameCategory(s, a.id, '   '), (error) => error.status === 400);
  assert.throws(() => store.renameCategory(s, 'cat-missing', '不存在'), (error) => error.status === 404);
  assert.throws(() => store.assignDocumentCategory(s, legacyDoc, legacyNames[0], 'cat-missing'), (error) => error.status === 400);
  assert.throws(() => store.assignDocumentCategory(s, '   ', null, b.id), (error) => error.status === 400);

  // Removing a manual override returns to the human-curated legacy directory.
  assert.equal(store.resetDocumentCategory(s, legacyDoc), true);
  assert.deepEqual(store.resolveEffectiveCategory(s, legacyDoc, legacyNames[0]), { categoryId: legacyNames[0], origin: 'directory' });
  assert.equal(store.resetDocumentCategory(s, legacyDoc), false);

  // Persisting and reading the overlay keeps stable ids and explicit assignments.
  const dir = fs.mkdtempSync(path.join(tmpRoot, 'store-'));
  store.assignDocumentCategory(s, legacyDoc, legacyNames[0], b.id);
  const written = await store.writeClassificationStore(dir, s);
  assert.equal(written.version, 1);
  assert.equal(fs.existsSync(path.join(dir, store.CLASSIFICATION_FILE)), true);
  const reread = await store.readClassificationStore(dir);
  assert.equal(reread.categories.find((c) => c.id === a.id).name, '反应材料与冲击');
  assert.deepEqual(reread.assignments[legacyDoc].manual.categoryId, b.id);
  const emptyDir = fs.mkdtempSync(path.join(tmpRoot, 'store-empty-'));
  assert.deepEqual(await store.readClassificationStore(emptyDir), store.emptyClassificationStore());
});

await check('classification store: archiving moves affected documents to a target or 未分类 without mutating the originals', () => {
  const legacyNames = ['01_爆炸力学与冲击波', '02_弹药与战斗部'];
  const s = store.materializeLegacyCategories(store.emptyClassificationStore(), legacyNames);
  const a = store.createCategory(s, '反应材料与冲击引发');
  const b = store.createCategory(s, '终点毁伤与弹药');
  const docs = [
    { id: '文献/01_爆炸力学与冲击波/legacy-a.md', legacyCategoryId: legacyNames[0] },
    { id: '文献/02_弹药与战斗部/legacy-b.md', legacyCategoryId: legacyNames[1] },
    { id: '文献/root-and-custom.md', legacyCategoryId: null },
  ];
  store.assignDocumentCategory(s, docs[0].id, legacyNames[0], a.id);
  store.assignDocumentCategory(s, docs[2].id, null, a.id);
  store.assignDocumentCategory(s, docs[1].id, legacyNames[1], a.id);

  // Delete a custom category into another active category: both manual and
  // legacy-backed manual documents follow the explicit choice.
  const first = store.deleteCategory(s, a.id, b.id, docs);
  assert.equal(first.moved, 3);
  assert.equal(first.moveTo, b.id);
  assert.equal(s.categories.find((c) => c.id === a.id).status, 'archived');
  for (const id of docs.map((d) => d.id)) {
    assert.deepEqual(store.resolveEffectiveCategory(s, id, docs.find((d) => d.id === id).legacyCategoryId), { categoryId: b.id, origin: 'manual' });
  }
  assert.throws(() => store.deleteCategory(s, a.id, null, docs), (error) => error.status === 409);
  assert.throws(() => store.renameCategory(s, a.id, '不许改名'), (error) => error.status === 409);
  assert.throws(() => store.assignDocumentCategory(s, docs[0].id, legacyNames[0], a.id), (error) => error.status === 400);

  // Archiving a legacy directory is explicit and durable: documents fall back
  // to the chosen target rather than silently returning through the old folder.
  const second = store.deleteCategory(s, legacyNames[1], b.id, docs);
  assert.equal(second.moved, 0); // docs[1] already followed a manual assignment into b
  assert.equal(s.categories.find((c) => c.id === legacyNames[1]).status, 'archived');
  const plainLegacy = '文献/02_弹药与战斗部/not-yet-manual.md';
  const allDocs = [...docs, { id: plainLegacy, legacyCategoryId: legacyNames[1] }];
  assert.throws(() => store.deleteCategory(s, b.id, legacyNames[1], allDocs), (error) => error.status === 400);
  store.deleteCategory(s, legacyNames[0], null, allDocs);
  assert.deepEqual(store.resolveEffectiveCategory(s, plainLegacy, legacyNames[1]), { categoryId: null, origin: 'none' });
  assert.deepEqual(store.resolveEffectiveCategory(s, '文献/01_爆炸力学与冲击波/carry-over.md', legacyNames[0]), { categoryId: null, origin: 'none' });

  // A previously legacy-managed document that has no manual override gets a
  // durable fallback when its legacy directory is deleted.
  const t = store.materializeLegacyCategories(store.emptyClassificationStore(), legacyNames);
  const target = store.createCategory(t, '终点毁伤与弹药');
  const remaining = [
    { id: '文献/01_爆炸力学与冲击波/carry-over.md', legacyCategoryId: legacyNames[0] },
    { id: '文献/02_弹药与战斗部/still-here.md', legacyCategoryId: legacyNames[1] },
  ];
  store.assignDocumentCategory(t, remaining[1].id, legacyNames[1], target.id);
  const migrated = store.deleteCategory(t, legacyNames[0], target.id, remaining);
  assert.equal(migrated.moved, 1);
  assert.deepEqual(store.resolveEffectiveCategory(t, remaining[0].id, legacyNames[0]), { categoryId: target.id, origin: 'fallback' });
  assert.equal(t.assignments[remaining[0].id].fallback.fromCategoryId, legacyNames[0]);
  assert.equal(store.resetDocumentCategory(t, remaining[0].id), false);
  assert.deepEqual(store.resolveEffectiveCategory(t, remaining[0].id, legacyNames[0]), { categoryId: target.id, origin: 'fallback' });

  // Finally archive the target into 未分类. A manual assignment stays an
  // explicit manual-null (so reset can reveal its original directory/fallback),
  // while a fallback is updated in place.
  const emptied = store.deleteCategory(t, target.id, null, remaining);
  assert.equal(emptied.moved, 2);
  assert.equal(emptied.moveTo, null);
  assert.deepEqual(store.resolveEffectiveCategory(t, remaining[0].id, legacyNames[0]), { categoryId: null, origin: 'fallback' });
  assert.deepEqual(store.resolveEffectiveCategory(t, remaining[1].id, legacyNames[1]), { categoryId: null, origin: 'manual' });
  assert.equal(store.resetDocumentCategory(t, remaining[1].id), true);
  assert.deepEqual(store.resolveEffectiveCategory(t, remaining[1].id, legacyNames[1]), { categoryId: legacyNames[1], origin: 'directory' });
  assert.deepEqual(t.categories.filter((c) => c.status === 'active').map((c) => c.id), [legacyNames[1]]);
});

await check('knowledge browser: category CRUD, merge migration, single-document assignment and undo update cards, filters and search consistently', async () => {
  const root = fs.mkdtempSync(path.join(tmpRoot, 'browser-'));
  const knowledgeRoot = path.join(root, 'DSHKnowledge', 'knowledge');
  const state = path.join(root, 'DSHKnowledge', '.workspace-library');
  const legacy01 = '01_爆炸力学与冲击波';
  const legacy02 = '02_弹药与战斗部';
  const docs = [
    { id: `文献/${legacy01}/legacy-a.md`, title: '旧目录·冲击波文献', body: '冲击波在介质中的传播。', category: legacy01, kind: 'legacy' },
    { id: `文献/${legacy02}/legacy-b.md`, title: '旧目录·战斗部文献', body: '战斗部终点效应与毁伤。', category: legacy02, kind: 'legacy' },
    { id: '文献/fresh.md', title: '新导入书目标题', body: '反应材料的冲击诱发反应。', category: null, kind: 'imported' },
  ];
  const nonLit = { id: '测试集合/note.md', title: '非文献笔记', body: '不属于文献集合。', category: null, kind: 'imported' };
  for (const doc of docs) {
    const file = path.join(knowledgeRoot, ...doc.id.split('/'));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `# ${doc.title}\n\nAbstract: ${doc.body}\n\n正文内容保持只读。\n`, 'utf8');
  }
  const nonLitFile = path.join(knowledgeRoot, ...nonLit.id.split('/'));
  fs.mkdirSync(path.dirname(nonLitFile), { recursive: true });
  fs.writeFileSync(nonLitFile, `# ${nonLit.title}\n\n${nonLit.body}\n`, 'utf8');
  fs.mkdirSync(path.join(state, 'embedding-nemotron'), { recursive: true });
  const catalog = {
    source_root: path.join(root, '原始文献'),
    categories: [{ name: legacy01, total: 1, legacy: 1, new: 0 }, { name: legacy02, total: 1, legacy: 1, new: 0 }],
    items: [...docs, nonLit].map((doc) => doc.kind === 'legacy'
      ? { rel: doc.id, pages: 2, chars: 80, kind: 'legacy' }
      : { rel: doc.id, pages: 2, chars: 80, kind: 'imported', source_kind: 'markdown' }),
  };
  fs.writeFileSync(path.join(root, 'DSHKnowledge', '文献分类清单.json'), JSON.stringify(catalog), 'utf8');
  fs.writeFileSync(path.join(state, 'import-manifest.json'), JSON.stringify({ sources: {} }), 'utf8');
  const embeddingManifest = JSON.stringify({
    model: { id: 'TestEmbed', dim: 2048, maxLength: 2048 }, provider: 'test-provider', updatedAt: new Date().toISOString(),
    docs: Object.fromEntries([...docs, nonLit].map((doc) => [doc.id, { chunks: 1 }])),
  });
  fs.writeFileSync(path.join(state, 'embedding-nemotron', 'manifest.json'), embeddingManifest, 'utf8');
  const before = new Map([...docs, nonLit].map((doc) => [doc.id, digest(fs.readFileSync(path.join(knowledgeRoot, ...doc.id.split('/'))))]));
  const legacy1 = docs[0].id;
  const legacy2 = docs[1].id;
  const fresh = docs[2].id;

  const browser = new KnowledgeBrowser({
    workspaceRoot: root,
    knowledge: { refresh: async () => {} },
    ingest: {
      status: async () => ({
        embedding: {
          model: { id: 'TestEmbed', dim: 2048, maxLength: 2048 }, indexed_provider: 'test-provider', ready: true,
          model_available: true, python_available: true, documents: docs.length + 1, chunks: docs.length + 1, vector_bytes: 1000,
          updated_at: new Date().toISOString(), reranker: { enabled: false, available: false, model_id: null, max_length: null, candidates: 20 },
        }, ocr: { available: true, engine: 'test-ocr' }, issues: [],
      }),
    },
  });
  const initial = await browser.overview();
  assert.equal(initial.totals.literature, 3);
  assert.equal(initial.docs[legacy1].domain, '爆炸力学与冲击波');
  assert.equal(initial.docs[legacy1].classification.origin, 'directory');
  assert.equal(initial.docs[fresh].category ?? null, null);
  assert.equal(initial.docs[fresh].domain, '未分类');
  assert.deepEqual(initial.classification.categories.map((c) => c.id), [legacy01, legacy02]);
  assert.equal(initial.classification.unclassified.count, 1);
  assert.equal(initial.classification.manualCount, 0);

  const routes = [];
  registerKnowledgeBrowser({ register(route) { routes.push(route); return () => {}; } }, browser, console);
  const routeFor = (name) => routes.find((route) => route.path === `/api/workspace-library/${name}`);
  const call = (route, method, body = '') => new Promise((resolve, reject) => {
    const req = Readable.from(body ? [Buffer.from(body)] : []);
    req.method = method;
    req.url = `http://local${route.path}`;
    let status = 0;
    let headers = {};
    const chunks = [];
    const res = {
      writeHead(nextStatus, nextHeaders) { status = nextStatus; headers = nextHeaders; },
      end(chunk) { if (chunk) chunks.push(Buffer.from(chunk)); resolve({ status, headers, text: Buffer.concat(chunks).toString('utf8') }); },
    };
    Promise.resolve(route.handler(req, res)).catch(reject);
  });
  const api = async (name, body) => {
    const response = await call(routeFor(`classification-${name}`), 'POST', JSON.stringify(body));
    assert.equal(response.status, 200, `${name} -> ${response.status} ${response.text}`);
    return JSON.parse(response.text);
  };

  // Create through the authenticated API route and through the backend method.
  const createdA = await api('create', { name: ' 反应材料与冲击引发 ' });
  const catA = createdA.categoryId;
  assert.match(catA, /^cat-/u);
  assert.equal(createdA.overview.classification.categories.find((c) => c.id === catA).name, '反应材料与冲击引发');
  const createdB = await browser.createClassification({ name: '终点毁伤与弹药' });
  const catB = createdB.categoryId;
  assert.equal((await call(routeFor('classification-create'), 'GET')).status, 405);
  const badBody = await call(routeFor('classification-create'), 'POST', '{nope');
  assert.equal(badBody.status, 400);
  const duplicate = await call(routeFor('classification-create'), 'POST', JSON.stringify({ name: '反应材料与冲击引发' }));
  assert.equal(duplicate.status, 409);
  const badName = await call(routeFor('classification-create'), 'POST', JSON.stringify({ name: '06_不能新建的旧式名称' }));
  assert.equal(badName.status, 400);

  // Assign the unclassified import to A through the API route.
  const assigned = await api('assign', { id: fresh, categoryId: catA });
  assert.equal(assigned.document.category, catA);
  assert.equal(assigned.document.domain, '反应材料与冲击引发');
  assert.equal(assigned.document.classification.origin, 'manual');
  assert.equal(assigned.document.classification.canUndo, true);
  assert.equal(assigned.document.tags.includes('反应材料与冲击引发'), true);
  assert.equal(assigned.document.tags.includes('未分类'), false);
  assert.equal(assigned.overview.docs[fresh].category, catA);
  assert.equal(assigned.overview.docs[fresh].domain, '反应材料与冲击引发');
  assert.equal(assigned.overview.classification.categories.find((c) => c.id === catA).count, 1);
  assert.equal(assigned.overview.classification.unclassified.count, 0);
  assert.equal(assigned.overview.classification.manualCount, 1);

  // Move a legacy-directory document manually to A, then undo: it returns to
  // its directory category, not to blank.
  await api('assign', { id: legacy1, categoryId: catA });
  assert.equal((await browser.document(legacy1)).category, catA);
  const undoLegacy = await api('reset', { id: legacy1 });
  assert.equal(undoLegacy.changed, true);
  assert.equal(undoLegacy.document.category, legacy01);
  assert.equal(undoLegacy.document.domain, '爆炸力学与冲击波');
  assert.equal(undoLegacy.document.classification.origin, 'directory');
  assert.equal(undoLegacy.overview.docs[legacy1].category, legacy01);
  assert.equal(undoLegacy.overview.classification.categories.find((c) => c.id === catA).count, 1);

  // Reject unknown targets, non-literature documents and malformed bodies.
  for (const [name, body, status] of [
    ['assign', { id: fresh }, 400], ['assign', { id: fresh, categoryId: 'cat-missing' }, 400],
    ['assign', { id: '文献/不存在.md', categoryId: catA }, 404], ['assign', { id: nonLit.id, categoryId: catA }, 409],
    ['reset', { id: '文献/不存在.md' }, 404], ['rename', { id: catA, name: '全部' }, 400],
    ['delete', { id: catA, moveTo: catA }, 400],
  ]) {
    const response = await call(routeFor(`classification-${name}`), 'POST', JSON.stringify(body));
    assert.equal(response.status, status, `${name} ${JSON.stringify(body)} -> ${response.status} ${response.text}`);
  }

  // Archiving A merges its one affected document into B. The id of B stays
  // stable and the legacy category name disappears from active filters.
  const merged = await api('delete', { id: catA, moveTo: catB });
  assert.equal(merged.moved, 1);
  assert.equal(merged.moveTo, catB);
  assert.equal(merged.overview.docs[fresh].category, catB);
  assert.equal(merged.overview.docs[fresh].classification.origin, 'manual');
  assert.deepEqual(merged.overview.classification.categories.map((c) => c.id).sort(), [catB, legacy01, legacy02].sort());
  assert.equal(merged.overview.classification.archivedCount, 1);
  assert.equal(merged.overview.classification.categories.find((c) => c.id === catB).count, 1);
  await assert.rejects(() => browser.deleteClassification({ id: catA }), (error) => error.status === 409);

  // Archiving a legacy directory migrates its only document as fallback.
  await api('delete', { id: legacy02, moveTo: catB });
  let afterMerge = await browser.overview();
  assert.equal(afterMerge.docs[legacy2].category, catB);
  assert.equal(afterMerge.docs[legacy2].classification.origin, 'fallback');
  assert.equal(afterMerge.docs[legacy2].classification.legacyCategoryName, legacy02);
  assert.equal(afterMerge.docs[fresh].classification.origin, 'manual');
  assert.equal(afterMerge.classification.categories.find((c) => c.id === catB).count, 2);
  assert.equal(afterMerge.classification.archivedCount, 2);
  assert.equal(afterMerge.classification.categories.some((c) => c.id === legacy02), false);

  // Renaming B changes the shared display/filter/tag domain for every member
  // while preserving category ids and explicit/manual provenance.
  const renamed = await api('rename', { id: catB, name: '终点毁伤效应' });
  assert.equal(renamed.categoryId, catB);
  assert.equal(renamed.overview.docs[fresh].category, catB);
  assert.equal(renamed.overview.docs[fresh].domain, '终点毁伤效应');
  assert.equal(renamed.overview.docs[fresh].classification.origin, 'manual');
  assert.equal(renamed.overview.docs[legacy2].domain, '终点毁伤效应');
  assert.equal(renamed.overview.docs[legacy2].classification.origin, 'fallback');
  assert.equal(renamed.overview.docs[legacy2].tags.includes('终点毁伤效应'), true);
  assert.equal(renamed.overview.docs[legacy2].tags.includes('未分类'), false);
  assert.equal(renamed.overview.docs[legacy1].domain, '爆炸力学与冲击波');
  assert.equal(renamed.overview.classification.categories.find((c) => c.id === catB).name, '终点毁伤效应');
  const dupRename = await call(routeFor('classification-rename'), 'POST', JSON.stringify({ id: catB, name: '爆炸力学与冲击波' }));
  assert.equal(dupRename.status, 409);

  // Detail, search and cache all carry the renamed category and original metadata.
  browser.ingest.embedding = { async search() {
    return {
      action: 'searched', mode: 'semantic', results: [{ path: fresh, title: '旧向量块题名', snippet: '反应材料的冲击诱发反应', score: 0.4 }],
      semantic_chunks: 1, semantic_candidates: 1, lexical_matches: 0, reranked: false, rerank_candidates: 0, took_ms: 1,
    };
  } };
  const searched = await browser.search({ query: '反应材料 冲击', mode: 'semantic', collection: '文献', limit: 2 });
  assert.equal(searched.results.length, 1);
  assert.equal(searched.results[0].id, fresh);
  assert.equal(searched.results[0].title, '新导入书目标题');
  assert.equal(searched.results[0].category, catB);
  assert.equal(searched.results[0].domain, '终点毁伤效应');
  assert.equal(searched.results[0].classification.origin, 'manual');
  assert.equal(searched.results[0].tags.includes('终点毁伤效应'), true);
  assert.equal(searched.results[0].tags.includes('未分类'), false);
  const detail = await browser.document(fresh);
  assert.equal(detail.category, catB);
  assert.equal(detail.domain, '终点毁伤效应');
  assert.equal(detail.classification.origin, 'manual');
  assert.equal(detail.originalTitle, '新导入书目标题');

  // Deleting B to 未分类 moves manual and fallback members explicitly.
  const toUnclassified = await api('delete', { id: catB, moveTo: null });
  assert.equal(toUnclassified.moved, 2);
  assert.equal(toUnclassified.overview.docs[fresh].category ?? null, null);
  assert.equal(toUnclassified.overview.docs[fresh].domain, '未分类');
  assert.equal(toUnclassified.overview.docs[fresh].classification.origin, 'manual');
  assert.equal(toUnclassified.overview.docs[fresh].classification.canUndo, true);
  assert.equal(toUnclassified.overview.docs[legacy2].category ?? null, null);
  assert.equal(toUnclassified.overview.docs[legacy2].classification.origin, 'fallback');
  assert.equal(toUnclassified.overview.docs[legacy1].category, legacy01);
  assert.equal(toUnclassified.overview.classification.categories.length, 1);
  assert.equal(toUnclassified.overview.classification.categories[0].id, legacy01);
  assert.equal(toUnclassified.overview.classification.archivedCount, 3);

  // Undo on the manual-null member returns it to "none" (root); the fallback
  // member has no manual override and keeps its durable archived-category link.
  const undoFresh = await api('reset', { id: fresh });
  assert.equal(undoFresh.changed, true);
  assert.equal(undoFresh.document.category, null);
  assert.equal(undoFresh.document.classification.origin, 'none');
  assert.equal(undoFresh.document.classification.canUndo, false);
  const undoFallback = await api('reset', { id: legacy2 });
  assert.equal(undoFallback.changed, false);
  assert.equal(undoFallback.document.category, null);
  assert.equal(undoFallback.document.classification.origin, 'fallback');
  assert.equal(undoFallback.overview.classification.categories[0].id, legacy01);

  // Only the overlay and the browser's derived cache changed. Source Markdown,
  // the import manifest and the vector manifest/weights are byte-identical.
  for (const doc of [...docs, nonLit]) {
    assert.equal(digest(fs.readFileSync(path.join(knowledgeRoot, ...doc.id.split('/')))), before.get(doc.id));
  }
  assert.equal(fs.readFileSync(path.join(state, 'embedding-nemotron', 'manifest.json'), 'utf8'), embeddingManifest);
  assert.equal(fs.existsSync(path.join(state, 'embedding-nemotron', 'vectors.f32')), false);
  const persisted = await store.readClassificationStore(state);
  assert.equal(persisted.categories.filter((c) => c.status === 'archived').length, 3);
  assert.equal(persisted.categories.filter((c) => c.status === 'active').length, 1);
});

if (failures.length) {
  console.error(`\n${failures.length} failed, ${passed} passed`);
  process.exitCode = 1;
} else {
  console.log(`\n${passed} passed, 0 failed`);
}
