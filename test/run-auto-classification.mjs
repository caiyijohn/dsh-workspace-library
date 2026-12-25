/**
 * Dependency-free tests for tentative automatic literature classification.
 * Everything runs in a throwaway workspace with a fake local worker: no model
 * is loaded, no network is used, and the real workspace is never touched.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath, pathToFileURL } from 'node:url';

const pluginDir = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-workspace-library-auto-classification-test-'));
const load = (rel) => import(pathToFileURL(path.join(pluginDir, rel)).href);
const storeApi = await load('src/classification-store.js');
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
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const CAT_A = '01_爆炸力学与冲击波';
const CAT_B = '02_弹药与战斗部';
const MODEL_VERSION = 'keyword-rules-1.0 + content-v1.0/dropmeta';

function embeddingStatus() {
  return {
    embedding: {
      model: { id: 'TestEmbed', dim: 2048, maxLength: 2048 }, indexed_provider: 'test-provider', ready: true,
      model_available: true, python_available: true, documents: 0, chunks: 0, vector_bytes: 1000,
      updated_at: new Date().toISOString(),
      reranker: { enabled: false, available: false, model_id: null, max_length: null, candidates: 20 },
    },
    ocr: { available: true, engine: 'test-ocr' }, issues: [],
  };
}

function makeWorkspace(label, docs) {
  const root = fs.mkdtempSync(path.join(tmpRoot, `${label}-`));
  const knowledgeRoot = path.join(root, 'DSHKnowledge', 'knowledge');
  const state = path.join(root, 'DSHKnowledge', '.workspace-library');
  fs.mkdirSync(knowledgeRoot, { recursive: true });
  fs.mkdirSync(path.join(state, 'embedding-nemotron'), { recursive: true });
  for (const doc of docs) {
    const file = path.join(knowledgeRoot, ...doc.id.split('/'));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `# ${doc.title}\n\nAbstract: ${doc.body || doc.body || '测试摘要。'}\n\n正文内容保持只读。\n`, 'utf8');
  }
  const catalog = {
    source_root: path.join(root, '原始文献'),
    categories: [CAT_A, CAT_B].map((name) => ({ name, total: 1, legacy: 1, new: 0 })),
    items: docs.map((doc) => doc.category
      ? { rel: doc.id, pages: 2, chars: 80, kind: 'legacy' }
      : { rel: doc.id, pages: 2, chars: 80, kind: 'imported', source_kind: 'markdown' }),
  };
  fs.writeFileSync(path.join(root, 'DSHKnowledge', '文献分类清单.json'), JSON.stringify(catalog), 'utf8');
  fs.writeFileSync(path.join(state, 'import-manifest.json'), JSON.stringify({ sources: {} }), 'utf8');
  const embedding = JSON.stringify({
    model: { id: 'TestEmbed', dim: 2048, maxLength: 2048 }, provider: 'test-provider', updatedAt: '2026-12-25T00:00:00.000Z',
    docs: Object.fromEntries(docs.map((doc) => [doc.id, { chunks: 1 }])),
  });
  fs.writeFileSync(path.join(state, 'embedding-nemotron', 'manifest.json'), embedding, 'utf8');
  return {
    root, knowledgeRoot, state, docs,
    hashes: new Map(docs.map((doc) => [doc.id, digest(fs.readFileSync(path.join(knowledgeRoot, ...doc.id.split('/'))))])),
    embeddingDigest: digest(embedding),
  };
}

function accepted(docId, categoryId = CAT_A) {
  return {
    version: 'local-auto-0.1', ruleVersion: 'local-auto-0.1', modelVersion: MODEL_VERSION,
    status: 'accepted', categoryId, tier: 'strong', confidence: 0.97, margin: 0.64,
    top: [
      { categoryId, name: categoryId, probability: 0.97 },
      { categoryId: CAT_B, name: CAT_B, probability: 0.03 },
    ],
    signals: {
      keyword: {
        available: true, source: 'pdf_layout', gap: 0.5,
        top: [{ categoryId, name: categoryId, score: 0.62, matched: ['冲击波', '爆炸'] }, { categoryId: CAT_B, name: CAT_B, score: 0.12 }],
        terms: ['冲击波', '爆炸'],
      },
      content: {
        available: true, confidence: 0.97, margin: 0.64,
        top: [{ categoryId, name: categoryId, score: 0.97 }, { categoryId: CAT_B, name: CAT_B, score: 0.03 }],
      },
    },
    reasons: ['关键词信号首选一致且领先。', '内容向量信号首选一致且达到门槛。', '两条独立信号一致且均达到门槛，自动采用该类别。'],
  };
}

function abstained(categoryId = CAT_B) {
  return {
    version: 'local-auto-0.1', ruleVersion: 'local-auto-0.1', modelVersion: MODEL_VERSION,
    status: 'abstained', categoryId, tier: 'weak', confidence: 0.71, margin: 0.12,
    top: [{ categoryId, name: categoryId, probability: 0.71 }, { categoryId: CAT_A, name: CAT_A, probability: 0.29 }],
    signals: {
      keyword: { available: true, source: 'markdown', gap: 0.08, top: [{ categoryId, name: categoryId, score: 0.1 }, { categoryId: CAT_A, name: CAT_A, score: 0.02 }], terms: ['冲击'] },
      content: { available: true, confidence: 0.71, margin: 0.12, top: [{ categoryId, name: categoryId, score: 0.71 }, { categoryId: CAT_A, name: CAT_A, score: 0.29 }] },
    },
    reasons: ['关键词信号领先优势不足，仅保留候选。', '内容向量信号置信度不足，仅保留候选。'],
  };
}

function fakeWorker(modeRef, calls) {
  return async (script, args, timeoutMs) => {
    const at = (flag) => args[args.indexOf(flag) + 1];
    if (script === 'metadata_worker.py') {
      // Overview may opportunistically start bibliographic recognition for a
      // fresh import. It is unrelated to these assertions; return an honest
      // all-abstained result instead of rejecting in the background.
      const metaJobs = JSON.parse(fs.readFileSync(at('--jobs'), 'utf8')).jobs;
      const results = {};
      const field = (value = null) => ({ value, status: 'abstained', confidence: 0, warnings: ['test_abstained'], evidence: [] });
      for (const job of metaJobs) results[job.id] = {
        version: 'local-rules-0.3', title: field(), authors: field([]), year: field(), doi: field(),
        flags: [], warnings: ['test_abstained'],
      };
      fs.writeFileSync(at('--out'), JSON.stringify({ version: 'local-rules-0.3', results }), 'utf8');
      return { stdout: '', stderr: '' };
    }
    assert.equal(script, 'auto_classification_worker.py');
    assert.equal(timeoutMs, 30 * 60 * 1000);
    const jobs = JSON.parse(fs.readFileSync(at('--jobs'), 'utf8')).jobs;
    calls.push({ ids: jobs.map((job) => job.id), embeddingDir: at('--embedding-dir'), jobs });
    if (modeRef.mode === 'throw') throw new Error('本地模型加载失败');
    const results = {};
    for (const job of jobs) {
      results[job.id] = job.id.includes('abstain') ? abstained(CAT_B) : accepted(job.id, CAT_A);
    }
    fs.writeFileSync(at('--out'), JSON.stringify({
      version: 'local-auto-0.1', modelVersion: MODEL_VERSION, elapsedSeconds: 0.01, results,
    }), 'utf8');
    return { stdout: '', stderr: '' };
  };
}

function routeHarness(browser) {
  const routes = [];
  registerKnowledgeBrowser({ register(route) { routes.push(route); return () => {}; } }, browser, console);
  const call = (name, method, body = null) => new Promise((resolve, reject) => {
    const route = routes.find((item) => item.path === `/api/workspace-library/${name}`);
    if (!route) { reject(new Error(`missing route ${name}`)); return; }
    const payload = body === null ? '' : JSON.stringify(body);
    const req = Readable.from(payload ? [Buffer.from(payload)] : []);
    req.method = method;
    req.url = `http://local${route.path}`;
    let status = 0;
    let headers = {};
    const chunks = [];
    const res = {
      writeHead(nextStatus, nextHeaders) { status = nextStatus; headers = nextHeaders; },
      setHeader(key, value) { headers[key] = value; },
      end(chunk) { if (chunk) chunks.push(Buffer.from(chunk)); resolve({ status, headers, text: Buffer.concat(chunks).toString('utf8') }); },
    };
    Promise.resolve(route.handler(req, res)).catch(reject);
  });
  return { call };
}

await check('auto classification: two signals accept or abstain, manual decisions win, force skips manual and legacy docs, originals stay untouched', async () => {
  const ws = makeWorkspace('auto-flow', [
    { id: `文献/${CAT_A}/legacy-a.md`, title: '旧目录·冲击波文献', category: CAT_A },
    { id: `文献/${CAT_B}/legacy-b.md`, title: '旧目录·战斗部文献', category: CAT_B },
    { id: '文献/fresh-accept.md', title: '未归类·反应材料冲击诱发', body: '冲击波作用下材料发生反应。' },
    { id: '文献/fresh-abstain.md', title: '未归类·线索不足', body: '内容提到冲击，但证据不足。' },
  ]);
  const mode = { mode: 'success' };
  const calls = [];
  const browser = new KnowledgeBrowser({
    workspaceRoot: ws.root, knowledge: { refresh: async () => {} },
    ingest: { status: async () => embeddingStatus(), runWorker: fakeWorker(mode, calls) },
  });
  const routes = routeHarness(browser);
  await browser.ensureCache(true);

  const before = await browser.autoClassificationStatus();
  assert.equal(before.rulesVersion, storeApi.AUTO_CLASSIFICATION_RULES_VERSION);
  assert.equal(before.available, true);
  assert.equal(before.pending, 2, 'only the two root-level unclassified docs are candidates');
  assert.equal(before.total, 2);
  assert.equal(before.processed, 0);
  assert.equal(before.accepted, 0);
  assert.equal(before.abstained, 0);

  const started = await routes.call('auto-classification-run', 'POST', {});
  assert.equal(started.status, 200, started.text);
  const startedBody = JSON.parse(started.text);
  assert.equal(startedBody.ok, true);
  assert.equal(startedBody.autoClassification.accepted, 1);
  assert.equal(startedBody.autoClassification.abstained, 1);
  assert.equal(startedBody.autoClassification.pending, 0);
  assert.equal(startedBody.autoClassification.processed, 2);
  assert.equal(startedBody.autoClassification.running, false);
  assert.equal(startedBody.autoClassification.error, null);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].ids.slice().sort(), ['文献/fresh-abstain.md', '文献/fresh-accept.md']);
  assert.equal(calls[0].embeddingDir, path.join(ws.state, 'embedding-nemotron'));

  assert.deepEqual(await browser.autoClassificationStatus(), startedBody.autoClassification);

  const ov = await browser.overview(false);
  const acceptedDoc = ov.docs['文献/fresh-accept.md'];
  assert.equal(acceptedDoc.category, CAT_A);
  assert.equal(acceptedDoc.domain, '爆炸力学与冲击波');
  assert.equal(acceptedDoc.classification.origin, 'auto');
  assert.equal(acceptedDoc.classification.canUndo, false, 'automatic adoption is not a manual decision');
  assert.equal(acceptedDoc.classification.automatic.status, 'accepted');
  assert.equal(acceptedDoc.classification.automatic.categoryId, CAT_A);
  assert.equal(acceptedDoc.classification.automatic.signals.keyword.available, true);
  assert.equal(acceptedDoc.classification.automatic.signals.content.confidence, 0.97);
  assert.ok(acceptedDoc.classification.auto.reasons.length >= 2);
  assert.equal(acceptedDoc.classification.auto.modelVersion, MODEL_VERSION);
  const abstainedDoc = ov.docs['文献/fresh-abstain.md'];
  assert.equal(abstainedDoc.category, undefined);
  assert.equal(abstainedDoc.domain, '未分类');
  assert.equal(abstainedDoc.classification.origin, 'none');
  assert.equal(abstainedDoc.classification.auto.status, 'abstained');
  assert.equal(abstainedDoc.classification.auto.suggestedCategoryId, CAT_B);
  assert.equal(abstainedDoc.classification.auto.tier, 'weak');
  assert.equal(abstainedDoc.classification.top, undefined, 'overview exposes candidates inside auto, not as an effective category');
  assert.equal(ov.docs[`文献/${CAT_A}/legacy-a.md`].classification.origin, 'directory');
  assert.equal(ov.docs[`文献/${CAT_B}/legacy-b.md`].classification.origin, 'directory');
  assert.equal(ov.classification.unclassified.count, 1);
  assert.equal(ov.classification.unclassified.autoAbstained, 1);
  assert.equal(ov.classification.categories.find((c) => c.id === CAT_A).count, 2, 'legacy directory document + auto-accepted document');

  let raw = await storeApi.readClassificationStore(ws.state);
  assert.equal(raw.assignments[`文献/${CAT_A}/legacy-a.md`], undefined, 'legacy-directory documents are never queued or rewritten');
  assert.equal(raw.assignments[`文献/${CAT_B}/legacy-b.md`], undefined);
  assert.equal(raw.assignments['文献/fresh-accept.md'].auto.status, 'accepted');
  assert.equal(raw.assignments['文献/fresh-abstain.md'].auto.status, 'abstained');
  assert.equal(raw.assignments['文献/fresh-abstain.md'].manual, undefined, 'abstention is advice, not a manual category');
  assert.equal(raw.assignments['文献/fresh-abstain.md'].auto.suggestedCategoryId, CAT_B);

  // A human decision beats the automatic category and cannot be overwritten by
  // a forced rerun. Since the auto-accepted document is now manual, it is not
  // a candidate; the previously abstained unclassified document is.
  const assigned = await browser.assignClassification({ id: '文献/fresh-accept.md', categoryId: CAT_B });
  assert.equal(assigned.document.category, CAT_B);
  assert.equal(assigned.document.domain, '弹药与战斗部');
  assert.equal(assigned.document.classification.origin, 'manual');
  assert.equal(assigned.document.classification.canUndo, true);
  assert.equal(assigned.overview.docs['文献/fresh-accept.md'].category, CAT_B);
  assert.equal(assigned.overview.docs['文献/fresh-accept.md'].classification.origin, 'manual');
  calls.length = 0;
  const forced = await browser.runAutoClassification({ force: true });
  assert.equal(forced.accepted, 0);
  assert.equal(forced.abstained, 1);
  assert.equal(forced.pending, 0);
  assert.equal(forced.total, 1, 'manual origin is outside the automatic universe');
  assert.deepEqual(calls[0].ids, ['文献/fresh-abstain.md']);
  raw = await storeApi.readClassificationStore(ws.state);
  assert.equal(raw.assignments['文献/fresh-accept.md'].manual.categoryId, CAT_B);
  assert.equal(raw.assignments['文献/fresh-accept.md'].auto.categoryId, CAT_A, 'the earlier advice is retained for undo, never applied while manual exists');
  assert.equal((await browser.document('文献/fresh-accept.md')).domain, '弹药与战斗部');

  const reset = await browser.resetClassification({ id: '文献/fresh-accept.md' });
  assert.equal(reset.document.category, CAT_A);
  assert.equal(reset.document.domain, '爆炸力学与冲击波');
  assert.equal(reset.document.classification.origin, 'auto');
  assert.equal(reset.overview.docs['文献/fresh-accept.md'].classification.automatic.categoryId, CAT_A);
  assert.equal(reset.overview.classification.categories.find((c) => c.id === CAT_B).count, 1, 'only the legacy directory document remains in B');
  assert.equal(reset.overview.classification.categories.find((c) => c.id === CAT_A).count, 2, 'legacy directory document + restored automatic document');

  // A human can reject an automatically accepted category without pretending
  // the document was manually classified. It returns to 未分类, keeps no active
  // suggestion, and the background refresher must not silently reapply it.
  calls.length = 0;
  const dismissed = await browser.resetClassification({ id: '文献/fresh-accept.md' });
  assert.equal(dismissed.ok, true);
  assert.equal(dismissed.changed, true);
  assert.equal(dismissed.document.category ?? null, null);
  assert.equal(dismissed.document.domain, '未分类');
  assert.equal(dismissed.document.classification.origin, 'none');
  assert.equal(dismissed.document.classification.automatic, null);
  assert.equal(dismissed.document.classification.auto.status, 'abstained');
  assert.equal(dismissed.document.classification.auto.dismissed, true);
  assert.equal(dismissed.document.classification.auto.suggestedCategoryId, null, 'a rejected automatic suggestion must not return as advice');
  assert.equal(dismissed.document.classification.canUndo, false, 'dismissal is not a manual category assignment');
  assert.equal(dismissed.overview.classification.categories.find((c) => c.id === CAT_A).count, 1, 'only the legacy directory document remains in A');
  raw = await storeApi.readClassificationStore(ws.state);
  assert.equal(raw.assignments['文献/fresh-accept.md'].manual, undefined);
  assert.equal(raw.assignments['文献/fresh-accept.md'].auto.dismissed, true);
  assert.equal(raw.assignments['文献/fresh-accept.md'].auto.suggestedCategoryId, null);
  const afterDismiss = await browser.autoClassificationStatus();
  assert.equal(afterDismiss.pending, 0);
  assert.equal(afterDismiss.dismissed, 1);
  await browser.overview(false);
  assert.equal(calls.length, 0, 'an explicit dismissal is not queued for automatic classification again');

  // Explicitly leaving a document unclassified is also a manual decision: the
  // candidate becomes an abstention and a rerun must not auto-assign it.
  const left = await browser.assignClassification({ id: '文献/fresh-abstain.md', categoryId: null });
  assert.equal(left.document.classification.origin, 'manual');
  assert.equal(left.document.category ?? null, null);
  calls.length = 0;
  const forcedAgain = await browser.runAutoClassification({ force: true });
  assert.equal(forcedAgain.accepted, 1, 'manual abstention stays outside the automatic run');
  assert.equal(forcedAgain.total, 1);
  assert.deepEqual(calls[0].ids, ['文献/fresh-accept.md']);
  raw = await storeApi.readClassificationStore(ws.state);
  assert.equal(raw.assignments['文献/fresh-abstain.md'].manual.categoryId, null);
  assert.equal(raw.assignments['文献/fresh-abstain.md'].auto.suggestedCategoryId, CAT_B);
  const undoBlank = await browser.resetClassification({ id: '文献/fresh-abstain.md' });
  assert.equal(undoBlank.document.classification.origin, 'none');
  assert.equal(undoBlank.document.classification.auto.status, 'abstained');
  assert.equal(undoBlank.document.classification.auto.suggestedCategoryId, CAT_B);

  for (const [id, hash] of ws.hashes) {
    assert.equal(digest(fs.readFileSync(path.join(ws.knowledgeRoot, ...id.split('/')))), hash, `original markdown changed: ${id}`);
  }
  assert.equal(digest(fs.readFileSync(path.join(ws.state, 'embedding-nemotron', 'manifest.json'))), ws.embeddingDigest);
  const temporary = path.join(ws.state, 'tmp');
  if (fs.existsSync(temporary)) assert.deepEqual(fs.readdirSync(temporary).filter((name) => name.startsWith('auto-classification-')), []);
});

await check('auto classification: an accepted automatic result does not change legacy-directory or migration-fallback ownership', async () => {
  // The cache layer already enforces the precedence. This case guards the
  // subtle point that an automatic record stored for a document that later
  // gains a manual directory/fallback never changes that effective origin.
  const ws = makeWorkspace('auto-precedence', [
    { id: `文献/${CAT_A}/legacy-a.md`, title: '旧目录·冲击波文献', category: CAT_A },
    { id: '文献/fresh.md', title: '未归类·新材料', body: '冲击波与材料。' },
  ]);
  const calls = [];
  const browser = new KnowledgeBrowser({
    workspaceRoot: ws.root, knowledge: { refresh: async () => {} },
    ingest: { status: async () => embeddingStatus(), runWorker: fakeWorker({ mode: 'success' }, calls) },
  });
  await browser.ensureCache(true);
  const result = await browser.runAutoClassification();
  assert.equal(result.accepted, 1);
  // Manually writing an automatic result for the legacy document (as an old
  // or corrupt worker might) must still leave directory priority in charge.
  const s = storeApi.readClassificationStore ? await storeApi.readClassificationStore(ws.state) : null;
  storeApi.recordAutomaticClassification(s, `文献/${CAT_A}/legacy-a.md`, accepted(`文献/${CAT_A}/legacy-a.md`, CAT_B));
  await storeApi.writeClassificationStore(ws.state, s);
  const ov = await browser.overview(true);
  assert.equal(ov.docs[`文献/${CAT_A}/legacy-a.md`].category, CAT_A);
  assert.equal(ov.docs[`文献/${CAT_A}/legacy-a.md`].classification.origin, 'directory');
  assert.equal(ov.docs[`文献/${CAT_A}/legacy-a.md`].classification.automatic, null);
  assert.equal(ov.docs['文献/fresh.md'].classification.origin, 'auto');
  assert.equal(ov.docs['文献/fresh.md'].category, CAT_A);
});

await check('auto classification: a successful import runs classification before done and exposes one consistent auto-assigned category', async () => {
  const ws = makeWorkspace('auto-import-ok', []);
  const catalogPath = path.join(ws.root, 'DSHKnowledge', '文献分类清单.json');
  const source = path.join(ws.root, '新文献.pdf');
  fs.writeFileSync(source, 'dummy fixture', 'utf8');
  const calls = [];
  const newId = '文献/新自动分类文献.md';
  const newFile = path.join(ws.knowledgeRoot, ...newId.split('/'));
  let embedded = 0;
  const ingest = {
    status: async () => embeddingStatus(),
    async convert({ source: sourcePath, collection }) {
      fs.mkdirSync(path.dirname(newFile), { recursive: true });
      fs.writeFileSync(newFile, '# 新自动分类文献\n\nAbstract: 冲击波与反应材料。\n', 'utf8');
      const catalog = JSON.parse(fs.readFileSync(catalogPath, 'utf8'));
      catalog.items.push({ rel: newId, pages: 1, chars: 35, kind: 'imported', source_kind: 'markdown' });
      fs.writeFileSync(catalogPath, JSON.stringify(catalog), 'utf8');
      return {
        action: 'converted', source: sourcePath, collection, scanned: 1, processed: 1, imported: 1,
        updated: 0, unchanged: 0, duplicates: 0, conflicts: 0, failed: 0,
        results: [{ source: sourcePath, action: 'imported', path: newId, title: '新自动分类文献' }],
      };
    },
    embedding: { async embed(options) {
      embedded += 1;
      assert.deepEqual(options, { collection: '文献', limit: 5000 });
      const manifestFile = path.join(ws.state, 'embedding-nemotron', 'manifest.json');
      const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
      manifest.docs[newId] = { chunks: 2 };
      fs.writeFileSync(manifestFile, JSON.stringify(manifest), 'utf8');
      return { documents_embedded: 1, chunks_embedded: 2 };
    } },
    runWorker: fakeWorker({ mode: 'success' }, calls),
  };
  const browser = new KnowledgeBrowser({ workspaceRoot: ws.root, knowledge: { refresh: async () => {} }, ingest });
  const started = await browser.startImport({ paths: [source], collection: '文献' });
  for (let i = 0; i < 800 && browser.importStatus(started.id).state === 'running'; i++) await sleep(5);
  const done = browser.importStatus(started.id);
  assert.equal(done.state, 'done', JSON.stringify(done));
  assert.equal(done.phase, 'done');
  assert.equal(done.totals.imported, 1);
  assert.equal(done.embeddingError, null);
  assert.equal(done.classificationError, null, 'classification must finish cleanly for a fresh unclassified import');
  assert.equal(embedded, 1);
  assert.deepEqual(done.classification, { processed: 1, total: 1, pending: 0, accepted: 1, abstained: 0 });
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].ids, [newId]);
  const newHash = digest(fs.readFileSync(newFile));
  const ov = await browser.overview(false);
  const doc = ov.docs[newId];
  assert.equal(doc.category, CAT_A);
  assert.equal(doc.domain, '爆炸力学与冲击波');
  assert.equal(doc.classification.origin, 'auto');
  assert.equal(doc.classification.automatic.categoryId, CAT_A);
  assert.equal(doc.classification.auto.status, 'accepted');
  assert.deepEqual(ov.autoClassification.pending, 0);
  assert.equal(ov.autoClassification.accepted, 1);
  assert.equal(digest(fs.readFileSync(newFile)), newHash, 'classification never edits the imported Markdown');
});

await check('auto classification: a failed worker never discards a successful import, is reported on the job, and a later retry assigns it', async () => {
  const ws = makeWorkspace('auto-import-fail', []);
  const catalogPath = path.join(ws.root, 'DSHKnowledge', '文献分类清单.json');
  const source = path.join(ws.root, '将失败的自动分类.pdf');
  fs.writeFileSync(source, 'dummy fixture', 'utf8');
  const mode = { mode: 'throw' };
  const calls = [];
  const newId = '文献/导入成功但分类待重试.md';
  const newFile = path.join(ws.knowledgeRoot, ...newId.split('/'));
  let embedded = 0;
  const ingest = {
    status: async () => embeddingStatus(),
    async convert({ source: sourcePath, collection }) {
      fs.mkdirSync(path.dirname(newFile), { recursive: true });
      fs.writeFileSync(newFile, '# 导入成功但分类待重试\n\nAbstract: 内容已经写入，分类器暂时失效。\n', 'utf8');
      const catalog = JSON.parse(fs.readFileSync(catalogPath, 'utf8'));
      catalog.items.push({ rel: newId, pages: 1, chars: 42, kind: 'imported', source_kind: 'markdown' });
      fs.writeFileSync(catalogPath, JSON.stringify(catalog), 'utf8');
      return {
        action: 'converted', source: sourcePath, collection, scanned: 1, processed: 1, imported: 1,
        updated: 0, unchanged: 0, duplicates: 0, conflicts: 0, failed: 0,
        results: [{ source: sourcePath, action: 'imported', path: newId, title: '导入成功但分类待重试' }],
      };
    },
    embedding: { async embed() {
      embedded += 1;
      const manifestFile = path.join(ws.state, 'embedding-nemotron', 'manifest.json');
      const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
      manifest.docs[newId] = { chunks: 2 };
      fs.writeFileSync(manifestFile, JSON.stringify(manifest), 'utf8');
      return { documents_embedded: 1, chunks_embedded: 2 };
    } },
    runWorker: fakeWorker(mode, calls),
  };
  const browser = new KnowledgeBrowser({ workspaceRoot: ws.root, knowledge: { refresh: async () => {} }, ingest });
  const started = await browser.startImport({ paths: [source], collection: '文献' });
  for (let i = 0; i < 800 && browser.importStatus(started.id).state === 'running'; i++) await sleep(5);
  const done = browser.importStatus(started.id);
  assert.equal(done.state, 'done', 'classification is assistive and cannot fail the import');
  assert.equal(done.phase, 'done');
  assert.equal(done.totals.imported, 1);
  assert.equal(embedded, 1);
  assert.match(done.message, /本地自动分类暂未完成/u);
  assert.match(done.classificationError, /本地模型加载失败/u);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].ids, [newId]);
  const newHash = digest(fs.readFileSync(newFile));
  assert.ok(fs.existsSync(newFile), 'the successfully imported Markdown stays on disk');
  // While the retry cooldown is active, overview must neither hide the error
  // nor spin the failing worker again.
  const failedOverview = await browser.overview(false);
  assert.match(failedOverview.autoClassification.error, /本地模型加载失败/u);
  assert.equal(failedOverview.docs[newId].classification.origin, 'none');
  assert.equal(failedOverview.docs[newId].category, undefined);
  assert.equal(calls.length, 1);
  const suppressed = await browser.runAutoClassification({ background: true });
  assert.equal(suppressed.error, '本地模型加载失败');
  assert.equal(suppressed.pending, 1);
  assert.equal(calls.length, 1);

  // After the cooldown the same explicit run the UI button uses succeeds;
  // the imported original is still byte-identical.
  mode.mode = 'success';
  browser.autoClassificationRetryAfter = 0;
  const retried = await browser.autoClassificationRun({ force: false });
  assert.equal(retried.ok, true);
  assert.equal(retried.autoClassification.accepted, 1);
  assert.equal(retried.autoClassification.abstained, 0);
  assert.equal(retried.autoClassification.error, null);
  assert.equal(calls.length, 2);
  const ov = await browser.overview(false);
  assert.equal(ov.docs[newId].category, CAT_A);
  assert.equal(ov.docs[newId].classification.origin, 'auto');
  assert.equal(digest(fs.readFileSync(newFile)), newHash, 'retry classification never edits Markdown');
  assert.equal(browser.importStatus(started.id).state, 'done');
});

console.log(`\n${passed} passed, ${failures.length} failed`);
if (failures.length) {
  console.error(`failed: ${failures.join(' | ')}`);
  process.exit(1);
}
