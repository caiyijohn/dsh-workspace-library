/**
 * Quality ledger, safe normalization, import preflight and rollback tests.
 * Uses throwaway fixtures and an isolated workspace; never touches the real
 * knowledge base, real source PDFs or real model runtimes.
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const pluginDir = path.dirname(here);
const load = (rel) => import(pathToFileURL(path.join(pluginDir, rel)).href);
const {
  RULES, SAFE_RULE_IDS, QUALITY_RULES_VERSION, scanText, normalizeText, preflightText, diffNormalized,
} = await load('src/library-quality.js');
const { QualityService } = await load('src/quality-service.js');
const { KnowledgeLibrary } = await load('src/knowledge-library.js');
const { IngestService } = await load('src/ingest-service.js');
const { buildBrowserCache } = await load('scripts/build-knowledge-browser-cache.mjs');
const { KnowledgeBrowser } = await load('src/knowledge-browser.js');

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
const sha = (value) => crypto.createHash('sha256').update(value).digest('hex');
const read = (file) => fs.readFileSync(file);
const readText = (file) => fs.readFileSync(file, 'utf8');
const tempDir = (label) => fs.mkdtempSync(path.join(os.tmpdir(), `dsh-workspace-quality-${label}-`));
const python = process.env.DSH_WORKSPACE_PYTHON
  || path.join(process.env.DSH_HOME || path.join(os.homedir(), '.dsh'), 'dsh-runtimes', 'dsh-primary-runtime', 'dependencies', 'python', 'python.exe');

const TEMPLATE = '\uE5CC';
const PUA_PRIVATE = '\uE000';
const alphaRel = '文献/01_爆炸力学与冲击波/alpha.md';
const betaRel = '文献/01_爆炸力学与冲击波/beta.md';
const gammaRel = '实验室/gamma.md';
const fiRel = '通用/fi.md';
const alphaOriginal = ['# Alpha 文档', '', '这是 一篇 中文 文档。', '', `控制${String.fromCharCode(7)}字符与零宽\u200B符以及模板${TEMPLATE}字符。`, '', '结尾。', ''].join('\r\n');
const alphaNormalized = '# Alpha 文档\n\n这是一篇中文文档。\n\n控制字符与零宽符以及模板字符。\n\n结尾。\n';
const gammaOriginal = '# Gamma\n\n中文 文本 段落。\n';
const gammaNormalized = '# Gamma\n\n中文文本段落。\n';
const betaOriginal = '# Beta\n\n没有问题的文本。\n';
const fiOriginal = '# \uFB01le\n\nA short English note about fibre.\n';

async function makeQualityWorld(label) {
  const root = tempDir(label);
  const knowledgeRoot = path.join(root, 'DSHKnowledge', 'knowledge');
  const stateDir = path.join(root, 'DSHKnowledge', '.workspace-library');
  fs.mkdirSync(path.join(stateDir, 'embedding-nemotron'), { recursive: true });
  const docs = { [alphaRel]: alphaOriginal, [betaRel]: betaOriginal, [gammaRel]: gammaOriginal, [fiRel]: fiOriginal };
  const files = {};
  for (const [rel, text] of Object.entries(docs)) {
    const file = path.join(knowledgeRoot, ...rel.split('/'));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text, 'utf8');
    files[rel] = file;
  }
  fs.writeFileSync(path.join(root, 'DSHKnowledge', '文献分类清单.json'), JSON.stringify({
    source_root: 'D:\\文献',
    categories: [{ name: '01_爆炸力学与冲击波', total: 2, legacy: 2, new: 0 }],
    items: [{ rel: alphaRel, pages: 2, chars: 1, kind: 'legacy' }, { rel: betaRel, pages: 2, chars: 1, kind: 'legacy' }],
  }), 'utf8');
  fs.writeFileSync(path.join(stateDir, 'import-manifest.json'), JSON.stringify({ sources: {} }), 'utf8');
  const embeddingManifest = path.join(stateDir, 'embedding-nemotron', 'manifest.json');
  fs.writeFileSync(path.join(stateDir, 'embedding-nemotron', 'manifest.json'), JSON.stringify({
    model: { id: 'TestEmbed', dim: 2048, maxLength: 2048 }, provider: 'test-provider', updatedAt: new Date().toISOString(),
    docs: Object.fromEntries(Object.entries(docs).map(([rel, text]) => [rel, { chunks: 1, sha256: sha(text.normalize('NFKC')) }])),
  }), 'utf8');
  const cache = await buildBrowserCache(root);
  fs.writeFileSync(path.join(stateDir, 'knowledge-browser-cache.json'), `${JSON.stringify(cache)}\n`, 'utf8');
  const knowledge = new KnowledgeLibrary(knowledgeRoot);
  await knowledge.refresh({ force: true });
  const embedCalls = [];
  const ingest = { embedding: { async embed({ collection }) {
    embedCalls.push(collection);
    const list = [...knowledge.docs.values()].filter((doc) => doc.collection === collection);
    // Emulate EmbeddingService: the manifest records the processed text digest
    // and chunk count so the ledger can tell fresh vectors from stale ones.
    const manifest = JSON.parse(readText(embeddingManifest));
    manifest.docs = manifest.docs || {};
    for (const doc of list) manifest.docs[doc.rel] = { chunks: 1, sha256: sha(doc.raw) };
    manifest.updatedAt = new Date().toISOString();
    fs.writeFileSync(embeddingManifest, JSON.stringify(manifest), 'utf8');
    return { documents_embedded: list.length, chunks_embedded: list.length, total_documents: knowledge.docs.size, total_chunks: knowledge.docs.size };
  } } };
  const service = new QualityService({ workspaceRoot: root, knowledge, ingest });
  return { root, knowledgeRoot, stateDir, knowledge, service, embedCalls, files, docs, cache };
}

await check('quality rules: scanText counts deterministic text defects and separates template PUA', () => {
  assert.deepEqual(SAFE_RULE_IDS, ['control_chars', 'zero_width', 'template_pua', 'cjk_spaces', 'crlf']);
  assert.equal(QUALITY_RULES_VERSION, 'quality-rules-1.0');
  assert.equal(RULES.length, 5);
  const sample = `中文 空格\r\n控制${String.fromCharCode(7)}符\u200B零宽${TEMPLATE}模板${PUA_PRIVATE}私有\n重复重复\n`;
  const result = scanText(sample);
  assert.equal(result.counts.control_chars, 1);
  assert.equal(result.counts.zero_width, 1);
  assert.equal(result.counts.template_pua, 1);
  assert.equal(result.counts.cjk_char_spacing, 1);
  assert.equal(result.counts.crlf, 1);
  assert.equal(result.counts.repeated_cjk, 1);
  assert.equal(result.counts.private_use, 1);
  assert.equal(result.counts.angle_markup, 0);
  assert.deepEqual(result.pua.codepoints, [{ codepoint: 'U+E000', count: 1 }]);
  assert.equal(result.flags.private_use, true);
  assert.equal(result.flags.template_pua, true);
  assert.equal(result.flags.replacement, false);
  assert.equal(result.samples.private_use.length, 1);
});

await check('quality rules: normalizeText applies only chosen safe rules, preserves code fences and line-end spaces', () => {
  const input = `中文 空格\r\n控制${String.fromCharCode(7)}符\u200B零宽${TEMPLATE}模板${PUA_PRIVATE}私有\n\`\`\`js\nconst a = "中文 空格";\n\`\`\`\n行尾两空格  \n`;
  const full = normalizeText(input, SAFE_RULE_IDS);
  assert.equal(full.changed, true);
  assert.equal(full.text, `中文空格\n控制符零宽模板${PUA_PRIVATE}私有\n\`\`\`js\nconst a = "中文 空格";\n\`\`\`\n行尾两空格  \n`);
  assert.deepEqual(full.applied.filter((item) => item.count > 0).map((item) => item.id), ['control_chars', 'zero_width', 'template_pua', 'cjk_spaces', 'crlf']);
  assert.equal(full.totalChanges, 5);
  const cjkOnly = normalizeText(input, ['cjk_spaces']);
  assert.equal(cjkOnly.text.includes(`控制${String.fromCharCode(7)}符`), true);
  assert.equal(cjkOnly.text.includes(`${TEMPLATE}模板`), true);
  assert.equal(cjkOnly.text.includes('\r\n'), true);
  assert.equal(cjkOnly.text.includes('中文空格'), true);
  assert.equal(normalizeText('无变化。', SAFE_RULE_IDS).changed, false);
  assert.throws(() => normalizeText('x', ['bogus_rule']), /未知的规范化规则/);
  assert.throws(() => normalizeText('x', 'cjk_spaces'), /规则列表必须是数组/);
});

await check('quality rules: diffNormalized and preflight verdicts cover pass, warning, blocked and auto-fixable', () => {
  const diff = diffNormalized('a \nb\n', 'a\nb\n', 5);
  assert.equal(diff.totalChangedLines, 1);
  assert.equal(diff.changedLines[0].line, 1);
  assert.equal(diff.changedLines[0].before, 'a ');
  assert.equal(diff.changedLines[0].after, 'a');
  const clean = preflightText('# Clean\n\n这是一段正常的中文文本。\n', { pages: 1, extractor: 'test' });
  assert.equal(clean.verdict, 'pass');
  const notice = preflightText('# 空格\n\n中文 空格 测试\n', {});
  assert.equal(notice.verdict, 'pass');
  assert.equal(notice.issues.some((item) => item.code === 'cjk_spaces' && item.severity === 'low' && item.autoFixable === true), true);
  assert.deepEqual(notice.autoFixableRules, ['cjk_spaces']);
  const warning = preflightText(`# 有点问题\n\n${'这是一段正常的中文正文，用来让私有字符占比低于百分之一。'.repeat(4)}这里有一个私有字符 \uE000。\n`, {});
  assert.equal(warning.verdict, 'warning');
  assert.equal(warning.issues.some((item) => item.code === 'private_use' && item.severity === 'medium'), true);
  const blockedPua = preflightText(`# 大量私有字符\n\n${'\uE000'.repeat(60)}\n`, {});
  assert.equal(blockedPua.verdict, 'blocked');
  assert.equal(blockedPua.issues.some((item) => item.code === 'private_use' && item.severity === 'high' && item.count === 60), true);
  const blockedFox = preflightText('# 测试\n\nthe quick brown fox jumps over the lazy dog\n', {});
  assert.equal(blockedFox.verdict, 'blocked');
  assert.equal(blockedFox.issues.some((item) => item.code === 'ocr_boilerplate' && item.severity === 'high'), true);
  const lowYield = preflightText('# 空页\n\n短\n', { pages: 10, extractor: 'test' });
  assert.equal(lowYield.verdict, 'blocked');
  assert.equal(lowYield.issues.some((item) => item.code === 'low_text_yield'), true);
});

await check('browser cache: totals.chars uses NFKC-normalized document text, not stale catalog chars', async () => {
  const world = await makeQualityWorld('cache-nfkc');
  const rawSum = [...world.knowledge.docs.values()].reduce((sum, doc) => sum + readText(world.files[doc.rel]).length, 0);
  const normalizedSum = [...world.knowledge.docs.values()].reduce((sum, doc) => sum + doc.raw.length, 0);
  assert.ok(normalizedSum > rawSum, 'fixture must contain an NFKC-expanding character');
  assert.equal(world.knowledge.docs.get(fiRel).raw.length, world.docs[fiRel].length + 1);
  assert.equal(world.cache.totals.chars, normalizedSum);
  assert.notEqual(world.cache.totals.chars, 2, 'stale catalog chars=1 for the two literature docs must not be used');
  const overview = await world.service.getOverview({ refresh: true });
  assert.equal(overview.totals.documents, 4);
  assert.equal(overview.totals.chars, normalizedSum);
  assert.equal(overview.checks.length, 8);
  assert.deepEqual(overview.checks.map((entry) => entry.ok), Array(8).fill(true));
  assert.equal(overview.checks.find((entry) => entry.id === 'indexFresh').expected, 0);
  assert.equal(overview.totals.cleanDocuments, 2);
  assert.equal(overview.totals.noticeDocuments, 2);
  assert.equal(overview.totals.reviewDocuments, 0);
  assert.equal(overview.totals.puaDocuments, 0);
  assert.equal(overview.documents[alphaRel].level, 'notice');
  assert.equal(overview.documents[alphaRel].counts.cjk_char_spacing, 3);
  assert.equal(overview.documents[alphaRel].flags.template_pua, true);
  assert.equal(overview.documents[betaRel].level, 'clean');
  assert.equal(overview.rulesVersion, QUALITY_RULES_VERSION);
  assert.equal(overview.ruleIds, undefined);
});

await check('quality ledger: preview normalizes only selected docs and never writes', async () => {
  const world = await makeQualityWorld('preview');
  const before = read(world.files[gammaRel]);
  const result = await world.service.preview({ ruleIds: ['cjk_spaces'], paths: [gammaRel], includeDiff: true, diffLimit: 5 });
  assert.equal(result.scannedDocuments, 1);
  assert.equal(result.changedDocuments, 1);
  assert.equal(result.totalChanges, 2);
  assert.equal(result.countsByRule.cjk_spaces, 2);
  assert.equal(result.documents[0].rel, gammaRel);
  assert.equal(result.documents[0].applied.length, 1);
  assert.equal(result.documents[0].diff.totalChangedLines, 1);
  assert.equal(result.documents[0].diff.changedLines[0].before.includes('中文 文本'), true);
  assert.equal(result.documents[0].diff.changedLines[0].after.includes('中文文本'), true);
  assert.equal(sha(read(world.files[gammaRel])), sha(before));
  const all = await world.service.preview({ ruleIds: ['cjk_spaces'] });
  assert.equal(all.scannedDocuments, 4);
  assert.equal(all.changedDocuments, 2);
  assert.equal(all.totalChanges, 5);
  await assert.rejects(() => world.service.preview({ ruleIds: ['not-a-rule'] }), (error) => error.status === 400);
  await assert.rejects(() => world.service.preview({ ruleIds: ['cjk_spaces'], paths: ['不存在.md'] }), (error) => error.status === 404);
});

await check('quality ledger: apply backs up, rewrites only changed docs, re-embeds affected collections and keeps checks green', async () => {
  const world = await makeQualityWorld('apply');
  const before = { alpha: read(world.files[alphaRel]), beta: read(world.files[betaRel]), gamma: read(world.files[gammaRel]), fi: read(world.files[fiRel]) };
  const result = await world.service.apply({ ruleIds: SAFE_RULE_IDS, paths: [alphaRel, gammaRel], operationId: 'test-apply-op' });
  assert.equal(result.applied, true);
  assert.equal(result.operationId, 'test-apply-op');
  assert.equal(result.changedDocuments, 2);
  assert.equal(result.files.length, 2);
  assert.equal(readText(world.files[alphaRel]), alphaNormalized);
  assert.equal(readText(world.files[gammaRel]), gammaNormalized);
  assert.equal(sha(read(world.files[betaRel])), sha(before.beta));
  assert.equal(sha(read(world.files[fiRel])), sha(before.fi));
  const backup = path.join(world.root, '_review-work', 'plugin-quality-backup', 'test-apply-op');
  assert.deepEqual(read(path.join(backup, 'docs-before', ...alphaRel.split('/'))), before.alpha);
  assert.deepEqual(read(path.join(backup, 'docs-before', ...gammaRel.split('/'))), before.gamma);
  assert.equal(readText(path.join(backup, 'docs-after', ...alphaRel.split('/'))), alphaNormalized);
  assert.equal(readText(path.join(backup, 'docs-after', ...gammaRel.split('/'))), gammaNormalized);
  const operation = JSON.parse(readText(path.join(backup, 'operation.json')));
  assert.equal(operation.status, 'applied');
  assert.equal(operation.files.length, 2);
  assert.equal(operation.files.find((file) => file.rel === alphaRel).beforeSha256, sha(before.alpha));
  assert.deepEqual([...new Set(world.embedCalls)].sort(), ['实验室', '文献'].sort());
  assert.equal(world.embedCalls.length, 2);
  const state = JSON.parse(readText(path.join(world.stateDir, 'library-state.json')));
  assert.equal(state.operations.length, 1);
  assert.equal(state.operations[0].status, 'applied');
  assert.equal(state.operations[0].id, 'test-apply-op');
  assert.equal(state.totals.bytes, [...world.knowledge.docs.values()].reduce((sum, doc) => sum + doc.size, 0));
  assert.ok(state.totals.bytes > 0);
  assert.equal(state.totals.chars, [...world.knowledge.docs.values()].reduce((sum, doc) => sum + doc.raw.length, 0));
  assert.equal(result.overview.latestAppliedOperation.id, 'test-apply-op');
  assert.equal(result.overview.checks.every((entry) => entry.ok), true);
  assert.equal(result.overview.totals.cleanDocuments, 4);
  assert.equal(result.overview.documents[alphaRel].level, 'clean');
});

await check('quality ledger: rollback restores exact original bytes and marks the latest operation rolled_back', async () => {
  const world = await makeQualityWorld('rollback');
  const before = { alpha: read(world.files[alphaRel]), gamma: read(world.files[gammaRel]) };
  const result = await world.service.apply({ ruleIds: SAFE_RULE_IDS, paths: [alphaRel, gammaRel] });
  assert.equal(result.applied, true);
  const rolled = await world.service.rollback({ operationId: result.operationId });
  assert.equal(rolled.rolledBack, true);
  assert.equal(rolled.operationId, result.operationId);
  assert.equal(rolled.restoredDocuments, 2);
  assert.deepEqual(read(world.files[alphaRel]), before.alpha);
  assert.deepEqual(read(world.files[gammaRel]), before.gamma);
  assert.equal(rolled.overview.latestAppliedOperation, null);
  assert.equal(rolled.overview.operations.at(-1).status, 'rolled_back');
  assert.equal(rolled.overview.checks.every((entry) => entry.ok), true);
  assert.equal(rolled.overview.totals.noticeDocuments, 2);
  assert.equal(world.embedCalls.length, 4);
  const state = JSON.parse(readText(path.join(world.stateDir, 'library-state.json')));
  assert.equal(state.operations.at(-1).status, 'rolled_back');
  await assert.rejects(() => world.service.rollback(), (error) => error.status === 409);
});

await check('quality ledger: rollback refuses to overwrite a manual edit made after apply', async () => {
  const world = await makeQualityWorld('conflict');
  const result = await world.service.apply({ ruleIds: ['cjk_spaces'], paths: [gammaRel] });
  assert.equal(result.applied, true);
  const manual = readText(world.files[gammaRel]) + '\n人工追加的行，回滚不得覆盖。\n';
  fs.writeFileSync(world.files[gammaRel], manual, 'utf8');
  await assert.rejects(() => world.service.rollback(), (error) => error.status === 409 && /又被修改/.test(error.message));
  assert.equal(readText(world.files[gammaRel]), manual);
  await assert.rejects(() => world.service.rollback({ operationId: 'not-the-latest' }), (error) => error.status === 409);
});

await check('quality ledger: applying with no matching changes is a no-op; rejected paths/rules do not mutate', async () => {
  const world = await makeQualityWorld('noop');
  const before = { alpha: sha(read(world.files[alphaRel])), beta: sha(read(world.files[betaRel])) };
  const none = await world.service.apply({ ruleIds: ['cjk_spaces'], paths: [betaRel] });
  assert.equal(none.applied, false);
  assert.equal(none.changedDocuments, 0);
  assert.equal(none.operationId, null);
  assert.equal(world.embedCalls.length, 0);
  assert.equal(sha(read(world.files[alphaRel])), before.alpha);
  await assert.rejects(() => world.service.apply({ ruleIds: ['bogus'] }), (error) => error.status === 400);
  await assert.rejects(() => world.service.apply({ ruleIds: ['cjk_spaces'], paths: ['missing.md'] }), (error) => error.status === 404);
  assert.equal(sha(read(world.files[alphaRel])), before.alpha);
});

await check('ingest preflight: blocked imports stay unwritten, accept/retry/discard resolve pending correctly', async () => {
  const root = tempDir('ingest-gate');
  const source = path.join(root, 'source');
  const knowledgeRoot = path.join(root, 'DSHKnowledge', 'knowledge');
  const stateDir = path.join(root, 'DSHKnowledge', '.workspace-library');
  fs.mkdirSync(source, { recursive: true });
  fs.writeFileSync(path.join(source, 'blocked-a.txt'), `私有字符样例\n\n${PUA_PRIVATE.repeat(60)}\n`, 'utf8');
  fs.writeFileSync(path.join(source, 'blocked-b.txt'), 'OCR 测试句样例\n\nthe quick brown fox jumps over the lazy dog\n', 'utf8');
  fs.writeFileSync(path.join(source, 'clean.txt'), '正常文本样例\n\n这是一段干净的文本，包含足够的有效字数和中文内容，可以直接导入。\n', 'utf8');
  const knowledge = new KnowledgeLibrary(knowledgeRoot);
  const ingest = new IngestService(knowledge, {
    workspaceRoot: root, packageDir: pluginDir, stateDir, python,
    mineruDir: path.join(root, 'no-mineru'),
    embedding: { backend: 'qwen', provider: 'cpu', threads: 2, batchSize: 4, maxLength: 256, maxChars: 250, overlap: 30 },
  });
  const quality = new QualityService({ workspaceRoot: root, knowledge, ingest });
  ingest.quality = quality;
  const first = await ingest.convert({ source, collection: '质检测试' });
  assert.equal(first.scanned, 3);
  assert.equal(first.imported, 1);
  assert.equal(first.updated, 0);
  assert.equal(first.blocked, 2);
  assert.equal(first.failed, 0);
  assert.equal(first.results.filter((row) => row.action === 'blocked').length, 2);
  assert.equal(first.summary?.blocked ?? 2, 2);
  assert.equal(knowledge.docs.size, 1);
  let pending = await quality.pendingList();
  assert.equal(pending.length, 2);
  const pendingA = pending.find((row) => row.source.endsWith('blocked-a.txt'));
  const pendingB = pending.find((row) => row.source.endsWith('blocked-b.txt'));
  assert.ok(pendingA && pendingB);
  assert.equal(pendingA.issues.some((issue) => issue.code === 'private_use' && issue.severity === 'high'), true);
  assert.equal(pendingB.issues.some((issue) => issue.code === 'ocr_boilerplate' && issue.severity === 'high'), true);
  const manifestBefore = JSON.parse(readText(path.join(stateDir, 'import-manifest.json')));
  assert.equal(Object.values(manifestBefore.issues).filter((issue) => issue.kind === 'blocked').length, 2);
  assert.equal([...knowledge.docs.values()].some((doc) => doc.rel.includes('私有字符样例') || doc.rel.includes('OCR')), false);
  const reviewFile = path.join(stateDir, 'quality-import-reviews.json');
  assert.equal(fs.existsSync(reviewFile), true);
  let reviews = Object.values(JSON.parse(readText(reviewFile)));
  assert.equal(reviews.length, 1);
  assert.equal(reviews[0].verdict, 'pass');

  const accepted = await ingest.acceptQualityPending(pendingA.id);
  assert.equal(accepted.imported, 1);
  assert.equal(accepted.results[0].action, 'imported');
  assert.equal(accepted.results[0].quality.verdict, 'blocked');
  assert.equal(accepted.results[0].quality.acceptedRisk, true);
  assert.equal(knowledge.docs.size, 2);
  pending = await quality.pendingList();
  assert.equal(pending.length, 1);
  assert.equal(pending[0].id, pendingB.id);
  const acceptedRel = accepted.results[0].path;
  assert.equal(readText(path.join(knowledgeRoot, ...acceptedRel.split('/'))).includes(PUA_PRIVATE.repeat(60)), true);
  reviews = Object.values(JSON.parse(readText(path.join(stateDir, 'quality-import-reviews.json'))));
  assert.equal(reviews.length, 2);
  assert.equal(reviews.some((row) => row.acceptedRisk === true && row.verdict === 'blocked'), true);

  const retried = await ingest.retryQualityPending(pendingB.id);
  assert.equal(retried.blocked, 1);
  assert.equal(retried.imported, 0);
  assert.equal(knowledge.docs.size, 2);
  assert.equal((await quality.pendingList()).length, 1);

  const discarded = await ingest.discardQualityPending(pendingB.id);
  assert.equal(discarded.discarded, true);
  assert.equal((await quality.pendingList()).length, 0);
  const manifestAfter = JSON.parse(readText(path.join(stateDir, 'import-manifest.json')));
  assert.equal(Object.values(manifestAfter.issues).filter((issue) => issue.kind === 'blocked').length, 0);
  assert.equal(manifestAfter.issues[pendingB.id]?.kind !== 'blocked', true);
  assert.equal([...knowledge.docs.values()].some((doc) => doc.rel.includes('OCR 测试句样例')), false);

  const cleanOnly = await ingest.convert({ source, collection: '质检测试' });
  assert.equal(cleanOnly.unchanged, 2);
  assert.equal(cleanOnly.blocked, 1);
  assert.equal(cleanOnly.imported, 0);
});

await check('quality ledger: a stale vector digest fails indexFresh even when the cache agrees with the manifest', async () => {
  const world = await makeQualityWorld('stale-index');
  const manifestFile = path.join(world.stateDir, 'embedding-nemotron', 'manifest.json');
  const manifest = JSON.parse(readText(manifestFile));
  manifest.docs[gammaRel].sha256 = '0'.repeat(64);
  fs.writeFileSync(manifestFile, JSON.stringify(manifest), 'utf8');
  const cache = await buildBrowserCache(world.root);
  fs.writeFileSync(path.join(world.stateDir, 'knowledge-browser-cache.json'), `${JSON.stringify(cache)}\n`, 'utf8');
  const overview = await world.service.getOverview({ refresh: true });
  const freshness = overview.checks.find((entry) => entry.id === 'indexFresh');
  assert.equal(freshness.ok, false);
  assert.equal(freshness.expected, 0);
  assert.equal(freshness.actual, 1);
  assert.equal(overview.totals.staleContentDocuments, 1);
  assert.equal(overview.checks.filter((entry) => !entry.ok).map((entry) => entry.id).join(','), 'indexFresh');
});

await check('quality jobs: background apply exposes status/result and refuses a concurrent operation', async () => {
  const world = await makeQualityWorld('job-apply');
  const started = world.service.startApply({ ruleIds: SAFE_RULE_IDS, paths: [alphaRel, gammaRel] });
  assert.equal(started.kind, 'apply');
  assert.equal(started.status, 'running');
  assert.equal(typeof started.id, 'string');
  assert.equal(world.service.currentJob().id, started.id);
  assert.throws(() => world.service.startApply({ ruleIds: SAFE_RULE_IDS }), (error) => error.status === 409);
  let job = world.service.jobStatus(started.id);
  for (let i = 0; i < 500 && job.status === 'running'; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 5));
    job = world.service.jobStatus(started.id);
  }
  assert.equal(job.status, 'done');
  assert.equal(job.phase, 'done');
  assert.equal(job.progress, 100);
  assert.equal(job.operationId, started.id);
  assert.equal(job.changedDocuments, 2);
  assert.equal(job.result.applied, true);
  assert.equal(job.result.operationId, started.id);
  assert.equal(job.result.changedDocuments, 2);
  assert.equal(job.result.overview.checks.every((entry) => entry.ok), true);
  assert.equal(readText(world.files[alphaRel]), alphaNormalized);
  const operation = JSON.parse(readText(path.join(world.root, '_review-work', 'plugin-quality-backup', started.id, 'operation.json')));
  assert.equal(operation.status, 'applied');
  assert.equal(operation.files.length, 2);
  assert.equal(world.service.currentJob().status, 'done');
  assert.throws(() => world.service.jobStatus('not-this-job'), (error) => error.status === 404);
  assert.throws(() => world.service.jobStatus(''), (error) => error.status === 400);
});

await check('quality jobs: background rollback restores files and exposes the latest operation result', async () => {
  const world = await makeQualityWorld('job-rollback');
  const applied = await world.service.apply({ ruleIds: SAFE_RULE_IDS, paths: [alphaRel, gammaRel] });
  assert.equal(applied.applied, true);
  const started = world.service.startRollback({ operationId: applied.operationId });
  assert.equal(started.kind, 'rollback');
  assert.equal(started.status, 'running');
  let job = world.service.jobStatus(started.id);
  for (let i = 0; i < 500 && job.status === 'running'; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 5));
    job = world.service.jobStatus(started.id);
  }
  assert.equal(job.status, 'done');
  assert.equal(job.operationId, applied.operationId);
  assert.equal(job.restoredDocuments, 2);
  assert.equal(job.result.rolledBack, true);
  assert.equal(job.result.overview.checks.every((entry) => entry.ok), true);
  assert.equal(job.result.overview.latestAppliedOperation, null);
  assert.equal(readText(world.files[alphaRel]), alphaOriginal);
  assert.equal(readText(world.files[gammaRel]), gammaOriginal);
  assert.equal(world.service.currentJob().kind, 'rollback');
});

await check('quality jobs: re-OCR runs as one idempotent tracked job, restores runtime in finally, and refuses concurrent operations', async () => {
  const world = await makeQualityWorld('job-ocr-retry');
  const retryCalls = [];
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const runtime = {
    events: [],
    async beginImport() { this.events.push('begin'); },
    async endExtraction() { this.events.push('endExtraction'); },
    async finishImport() { this.events.push('finish'); },
  };
  world.service.ingest.modelRuntime = runtime;
  world.service.ingest.retryQualityPending = async (id) => {
    retryCalls.push(id);
    await gate;
    return { imported: 1, updated: 0, duplicates: 0, blocked: 0, failed: 0, results: [{ action: 'imported' }], warnings: [] };
  };
  let cacheRebuilds = 0;
  world.service.browser = { async ensureCache(force) { cacheRebuilds += 1; assert.equal(force, true); return {}; } };
  world.service.readPending = async (id) => (id === 'pending-1'
    ? { id, source: 'D:\\待审\\bad.pdf', collection: '文献', title: '待审样本文档' } : null);

  const started = await world.service.startOcrRetry('pending-1');
  assert.equal(started.kind, 'ocr_retry');
  assert.equal(started.status, 'running');
  assert.equal(started.pendingId, 'pending-1');
  for (let i = 0; i < 200 && retryCalls.length === 0; i += 1) await new Promise((resolve) => setTimeout(resolve, 5));
  assert.deepEqual(retryCalls, ['pending-1']);
  // Duplicate start requests for the same pending record reuse the running job.
  for (let i = 0; i < 4; i += 1) {
    const again = await world.service.startOcrRetry('pending-1');
    assert.equal(again.id, started.id);
  }
  assert.equal(retryCalls.length, 1, 'duplicate starts must not trigger extra OCR');
  assert.throws(() => world.service.startApply({ ruleIds: SAFE_RULE_IDS }), (error) => error.status === 409);
  assert.throws(() => world.service.startRollback({}), (error) => error.status === 409);
  await assert.rejects(() => world.service.startOcrRetry('pending-2'), (error) => error.status === 409);
  await assert.rejects(() => world.service.startOcrRetry(''), (error) => error.status === 400);

  let job = world.service.jobStatus(started.id);
  for (let i = 0; i < 200 && job.phase !== 'ocr'; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 5));
    job = world.service.jobStatus(started.id);
  }
  assert.equal(job.phase, 'ocr');
  assert.ok(job.message.includes('关闭窗口或收起任务卡不会中止任务'));
  assert.deepEqual(runtime.events, ['begin']);

  release();
  for (let i = 0; i < 500 && job.status === 'running'; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 5));
    job = world.service.jobStatus(started.id);
  }
  assert.equal(job.status, 'done');
  assert.equal(job.kind, 'ocr_retry');
  assert.equal(job.pendingId, 'pending-1');
  assert.equal(job.changedDocuments, 1);
  assert.equal(job.result.pendingId, 'pending-1');
  assert.equal(job.result.changedDocuments, 1);
  assert.ok(job.message.includes('OCR 重试完成'));
  assert.ok(job.message.includes('索引与缓存已更新'));
  assert.deepEqual(runtime.events, ['begin', 'endExtraction', 'finish'], 'OCR runtime is released before embedding and finalized once');
  assert.equal(cacheRebuilds, 1);
  assert.ok(world.embedCalls.includes('文献'));

  // If the OCR still fails preflight, the job succeeds as a tracked result but
  // keeps the pending record and does not claim that the document was written.
  runtime.events.length = 0;
  world.service.readPending = async (id) => ({ id, source: 'D:\\待审\\still-bad.pdf', collection: '文献', title: '仍被阻塞的样本' });
  world.service.ingest.retryQualityPending = async () => ({ imported: 0, updated: 0, duplicates: 0, blocked: 1, failed: 0, results: [{ action: 'blocked' }], warnings: [] });
  const blockedStart = await world.service.startOcrRetry('pending-blocked');
  let blockedJob = world.service.jobStatus(blockedStart.id);
  for (let i = 0; i < 500 && blockedJob.status === 'running'; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 5));
    blockedJob = world.service.jobStatus(blockedStart.id);
  }
  assert.equal(blockedJob.status, 'done');
  assert.equal(blockedJob.changedDocuments, 0);
  assert.ok(blockedJob.message.includes('仍未通过质量预检'));
  assert.deepEqual(runtime.events, ['begin', 'endExtraction', 'finish']);
  assert.equal(cacheRebuilds, 1, 'a still-blocked retry must not rebuild the browser cache');

  // A thrown extraction error is surfaced as an error job and still clears the runtime flag.
  runtime.events.length = 0;
  world.service.readPending = async (id) => ({ id, source: 'D:\\待审\\crash.pdf', collection: '文献', title: '模拟失败样本' });
  world.service.ingest.retryQualityPending = async () => { throw new Error('模拟 OCR worker 失败'); };
  const failedStart = await world.service.startOcrRetry('pending-crash');
  let failedJob = world.service.jobStatus(failedStart.id);
  for (let i = 0; i < 500 && failedJob.status === 'running'; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 5));
    failedJob = world.service.jobStatus(failedStart.id);
  }
  assert.equal(failedJob.status, 'error');
  assert.ok(failedJob.error.includes('模拟 OCR worker 失败'));
  assert.deepEqual(runtime.events, ['begin', 'finish'], 'a failed extraction still calls finishImport to release the runtime');
  world.service.readPending = async () => null;
  await assert.rejects(() => world.service.startOcrRetry('not-this-pending'), (error) => error.status === 404);
});

await check('quality jobs: browser resolves retry_ocr as a job and blocks accept/discard while a job is running', async () => {
  const browser = Object.create(KnowledgeBrowser.prototype);
  let current = null;
  browser.quality = {
    currentJob: () => current,
    readPending: async () => null,
    startOcrRetry: async (id) => {
      if (id !== 'pending-1') throw Object.assign(new Error('待审导入记录不存在或已被处理'), { status: 404 });
      return { id: 'job-ocr-browser-1', kind: 'ocr_retry', status: 'running', pendingId: id };
    },
  };
  const started = await browser.resolveQualityPending({ id: 'pending-1', action: 'retry_ocr' });
  assert.equal(started.id, 'job-ocr-browser-1');
  assert.equal(started.kind, 'ocr_retry');
  current = started;
  await assert.rejects(() => browser.resolveQualityPending({ id: 'pending-1', action: 'accept' }), (error) => error.status === 409);
  await assert.rejects(() => browser.resolveQualityPending({ id: 'pending-1', action: 'discard' }), (error) => error.status === 409);
  current = null;
  await assert.rejects(() => browser.resolveQualityPending({ id: 'missing', action: 'retry_ocr' }), (error) => error.status === 404);
});

await check('quality jobs: re-OCR all starts the OCR runtime once, embeds changed docs while OCR continues, and finishes once', async () => {
  const world = await makeQualityWorld('job-ocr-retry-all');
  world.service.getOverview = async () => ({ generatedAt: '2026-12-29T05:00:00.000Z' });
  const order = [];
  const runtime = {
    events: [],
    async beginImport() { this.events.push('begin'); order.push('begin'); },
    async endExtraction() { this.events.push('endExtraction'); order.push('endExtraction'); },
    async finishImport() { this.events.push('finish'); order.push('finish'); },
  };
  world.service.ingest.modelRuntime = runtime;
  let cacheRebuilds = 0;
  world.service.browser = { async ensureCache(force) { cacheRebuilds += 1; assert.equal(force, true); return {}; } };
  await assert.rejects(() => world.service.startOcrRetryAll(), (error) => error.status === 400);

  const pending = new Map([
    ['pending-1', { id: 'pending-1', source: 'D:\\待审\\one.pdf', collection: '文献', title: '第一篇' }],
    ['pending-2', { id: 'pending-2', source: 'D:\\待审\\two.pdf', collection: '文献', title: '第二篇' }],
    ['pending-3', { id: 'pending-3', source: 'D:\\待审\\three.pdf', collection: '文献', title: '第三篇' }],
  ]);
  world.service.pendingList = async () => [...pending.values()].map((item) => ({ ...item, verdict: 'blocked' }));
  world.service.readPending = async (id) => pending.get(id) || null;
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  let embedStartedResolve;
  const embedStarted = new Promise((resolve) => { embedStartedResolve = resolve; });
  const embedOptions = [];
  world.service.ingest.embedding.embed = async (options) => {
    embedOptions.push(options);
    order.push(`embed:${options.path || options.collection}`);
    embedStartedResolve(options);
    return { documents_embedded: 1, chunks_embedded: 1 };
  };
  let releaseEmbedding;
  const embeddingGate = new Promise((resolve) => { releaseEmbedding = resolve; });
  const retryCalls = [];
  let active = 0;
  let maxActive = 0;
  world.service.ingest.retryQualityPending = async (id) => {
    active += 1;
    maxActive = Math.max(maxActive, active);
    retryCalls.push(id);
    order.push(`ocr:${id}`);
    try {
      if (id === 'pending-1') {
        await gate;
        pending.delete(id);
        return { imported: 1, updated: 0, duplicates: 0, blocked: 0, failed: 0, results: [{ action: 'imported', path: '文献/第一篇.md' }], warnings: [] };
      }
      if (id === 'pending-2') {
        // The second OCR may only finish after the first document has already
        // entered the embedding worker; this proves the pipeline overlaps.
        await Promise.race([embedStarted, new Promise((_, reject) => setTimeout(() => reject(new Error('embedding did not start while OCR continued')), 1500))]);
        await embeddingGate;
        return { imported: 0, updated: 0, duplicates: 0, blocked: 1, failed: 0, results: [{ action: 'blocked' }], warnings: ['仍被预检阻塞'] };
      }
      throw new Error('模拟第三篇 OCR worker 失败');
    } finally {
      active -= 1;
    }
  };

  const started = await world.service.startOcrRetryAll();
  assert.equal(started.kind, 'ocr_retry_all');
  assert.equal(started.total, 3);
  assert.equal(started.phase, 'starting_ocr');
  assert.equal(started.ocrTotal, 3);
  assert.deepEqual(started.pendingIds, ['pending-1', 'pending-2', 'pending-3']);
  for (let i = 0; i < 200 && retryCalls.length === 0; i += 1) await new Promise((resolve) => setTimeout(resolve, 5));
  assert.deepEqual(retryCalls, ['pending-1']);
  // Calling again while the batch is running reuses the same job and never
  // queues another pass over the pending list.
  for (let i = 0; i < 3; i += 1) {
    const again = await world.service.startOcrRetryAll();
    assert.equal(again.id, started.id);
  }
  assert.equal(retryCalls.length, 1, 'duplicate batch starts must not enqueue extra OCR work');
  assert.throws(() => world.service.startApply({ ruleIds: SAFE_RULE_IDS }), (error) => error.status === 409);
  assert.throws(() => world.service.startRollback({}), (error) => error.status === 409);
  await assert.rejects(() => world.service.startOcrRetry('pending-2'), (error) => error.status === 409);
  assert.equal(cacheRebuilds, 0, 'the first item is still gated, so no cache rebuild has happened yet');

  let job = world.service.jobStatus(started.id);
  for (let i = 0; i < 200 && job.phase !== 'ocr'; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 5));
    job = world.service.jobStatus(started.id);
  }
  assert.equal(job.phase, 'ocr');
  assert.equal(job.total, 3);
  assert.equal(job.processed, 0);
  assert.equal(job.ocrProcessed, 0);
  assert.ok(job.message.includes('第 1 / 3 篇'), 'running message names the current item');
  assert.deepEqual(runtime.events, ['begin'], 'the OCR service is started once for the whole batch');

  release();
  // Wait until the first document has entered embedding while the second OCR
  // is held at its post-embedding gate.
  for (let i = 0; i < 200 && embedOptions.length === 0; i += 1) await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(embedOptions.length, 1, 'the first changed document starts embedding before all OCR is done');
  assert.deepEqual(embedOptions[0], { collection: '文献', path: '文献/第一篇.md', limit: 5000 }, 'embedding uses the exact written path');
  assert.deepEqual(runtime.events, ['begin'], 'OCR service stays up while earlier documents embed');
  job = world.service.jobStatus(started.id);
  assert.equal(job.embedTotal, 1);
  assert.equal(job.ocrProcessed, 1, 'OCR progress reflects only the first completed document');
  releaseEmbedding();

  for (let i = 0; i < 800 && job.status === 'running'; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 5));
    job = world.service.jobStatus(started.id);
  }
  assert.equal(job.status, 'done');
  assert.equal(job.kind, 'ocr_retry_all');
  assert.equal(job.total, 3);
  assert.equal(job.processed, 3);
  assert.equal(job.changedDocuments, 1);
  assert.equal(job.ocrSucceeded, 1);
  assert.equal(job.ocrFailed, 1);
  assert.equal(job.embedTotal, 1);
  assert.equal(job.embedDone, 1);
  assert.equal(job.embedFailed, 0);
  assert.equal(job.embedPending, 0);
  assert.deepEqual(retryCalls, ['pending-1', 'pending-2', 'pending-3'], 'every snapshot item is attempted in order');
  assert.equal(maxActive, 1, 'the batch must process one pending OCR at a time');
  assert.deepEqual(runtime.events, ['begin', 'finish'], 'one OCR startup and one shutdown for the whole batch, with no per-document stop or restart');
  assert.equal(order.includes('endExtraction'), false, 'batch mode never stops OCR between documents');
  assert.ok(order.indexOf('embed:文献/第一篇.md') < order.indexOf('ocr:pending-3'), 'embedding starts while later OCR work is still pending');
  assert.equal(cacheRebuilds, 1, 'the browser cache is rebuilt once at the end of the batch');
  assert.deepEqual(job.result.items.map((item) => item.status), ['changed', 'blocked', 'failed']);
  assert.equal(job.result.items[0].embedding, 'updated');
  assert.equal(job.result.items[1].embedding, 'skipped');
  assert.equal(job.result.items[2].embedding, 'skipped');
  assert.equal(job.result.remainingPending, 2);
  assert.equal(job.result.embedDone, 1);
  assert.ok(job.message.includes('写入 1 篇'));
  assert.ok(job.message.includes('仍待审 1 篇'));
  assert.ok(job.message.includes('失败 1 篇'));
  assert.ok(job.message.includes('语义索引更新 1 篇'));
  assert.ok(job.warnings.some((line) => line.includes('《第二篇》') && line.includes('仍被预检阻塞')));
  assert.ok(job.warnings.some((line) => line.includes('《第三篇》') && line.includes('模拟第三篇 OCR worker 失败')));
  assert.equal(job.error, null);
});

await check('quality jobs: a failed batch embedding is isolated and never stops later OCR work', async () => {
  const world = await makeQualityWorld('job-ocr-retry-all-embed-fail');
  world.service.getOverview = async () => ({ generatedAt: '2026-12-29T05:10:00.000Z' });
  const runtime = {
    events: [],
    async beginImport() { this.events.push('begin'); },
    async endExtraction() { this.events.push('endExtraction'); },
    async finishImport() { this.events.push('finish'); },
  };
  world.service.ingest.modelRuntime = runtime;
  let cacheRebuilds = 0;
  world.service.browser = { async ensureCache() { cacheRebuilds += 1; return {}; } };
  const pending = new Map([
    ['pending-a', { id: 'pending-a', source: 'D:\\待审\\a.pdf', collection: '文献', title: '甲文档' }],
    ['pending-b', { id: 'pending-b', source: 'D:\\待审\\b.pdf', collection: '文献', title: '乙文档' }],
  ]);
  world.service.pendingList = async () => [...pending.values()];
  world.service.readPending = async (id) => pending.get(id) || null;
  const calls = [];
  world.service.ingest.embedding.embed = async (options) => {
    calls.push(options);
    if (options.path === '文献/甲.md') throw new Error('模拟向量服务不可用');
    return { documents_embedded: 1, chunks_embedded: 1 };
  };
  world.service.ingest.retryQualityPending = async (id) => {
    pending.delete(id);
    const title = id === 'pending-a' ? '甲' : '乙';
    return { imported: 1, updated: 0, duplicates: 0, blocked: 0, failed: 0, results: [{ action: 'imported', path: `文献/${title}.md` }], warnings: [] };
  };
  const started = await world.service.startOcrRetryAll();
  let job = world.service.jobStatus(started.id);
  for (let i = 0; i < 800 && job.status === 'running'; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 5));
    job = world.service.jobStatus(started.id);
  }
  assert.equal(job.status, 'done');
  assert.equal(job.changedDocuments, 2);
  assert.deepEqual(runtime.events, ['begin', 'finish']);
  assert.equal(cacheRebuilds, 1, 'cache still rebuilds once after the OCR phase');
  assert.deepEqual(calls.map((row) => row.path), ['文献/甲.md', '文献/乙.md']);
  assert.equal(job.embedTotal, 2);
  assert.equal(job.embedDone, 1);
  assert.equal(job.embedFailed, 1);
  assert.equal(job.result.items[0].embedding, 'failed');
  assert.equal(job.result.items[1].embedding, 'updated');
  assert.ok(job.warnings.some((line) => line.includes('《甲文档》') && line.includes('语义索引更新失败')));
  assert.ok(job.message.includes('语义索引更新 1 篇'));
  assert.ok(job.message.includes('语义索引失败 1 篇'));
  assert.equal(job.error, null);
});

await check('quality jobs: browser exposes the all-pending re-OCR delegate', async () => {
  const browser = Object.create(KnowledgeBrowser.prototype);
  let calls = 0;
  browser.quality = {
    startOcrRetryAll: async () => {
      calls += 1;
      return { id: 'job-ocr-all-browser-1', kind: 'ocr_retry_all', status: 'running', total: 2 };
    },
  };
  const started = await browser.qualityRetryAllPending();
  assert.equal(started.id, 'job-ocr-all-browser-1');
  assert.equal(started.kind, 'ocr_retry_all');
  assert.equal(calls, 1);
});

await check('quality detail: riskDetail paginates flagged documents and rejects malformed flags and paging', async () => {
  const world = await makeQualityWorld('risk-detail');
  const additions = {
    '文献/01_爆炸力学与冲击波/delta.md': '# Delta\n\n重复重复，重复重复，重复重复。\n',
    '实验室/epsilon.md': '# Epsilon\n\n这里也有重复重复。\n',
    '通用/zeta.md': '# Zeta\n\n这里有一个私有字符\uE000。\n',
  };
  for (const [rel, text] of Object.entries(additions)) {
    const file = path.join(world.knowledgeRoot, ...rel.split('/'));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text, 'utf8');
  }
  await world.knowledge.refresh({ force: true });
  await world.service.scan();
  const first = await world.service.riskDetail('repeated_cjk', { limit: 1, offset: 0 });
  assert.equal(first.flag, 'repeated_cjk');
  assert.equal(first.severity, 'review');
  assert.equal(first.total, 2);
  assert.equal(first.documents.length, 1);
  assert.equal(first.documents[0].rel, '文献/01_爆炸力学与冲击波/delta.md');
  assert.equal(first.documents[0].count, 3);
  assert.ok(first.documents[0].samples.length >= 1);
  assert.ok(first.documents[0].samples[0].context.includes('重复重复'));
  assert.ok(first.note.includes('不是内容对错结论'));
  const second = await world.service.riskDetail('repeated_cjk', { limit: 1, offset: 1 });
  assert.equal(second.documents.length, 1);
  assert.equal(second.documents[0].rel, '实验室/epsilon.md');
  assert.equal(second.documents[0].count, 1);
  const pua = await world.service.riskDetail('private_use');
  assert.equal(pua.total, 1);
  assert.equal(pua.documents[0].rel, '通用/zeta.md');
  assert.ok(pua.documents[0].samples[0].context.includes('私有'));
  await assert.rejects(() => world.service.riskDetail('no_such_flag'), (error) => error.status === 400);
  await assert.rejects(() => world.service.riskDetail('repeated_cjk', { limit: 0 }), (error) => error.status === 400);
  await assert.rejects(() => world.service.riskDetail('repeated_cjk', { limit: 101 }), (error) => error.status === 400);
  await assert.rejects(() => world.service.riskDetail('repeated_cjk', { offset: -1 }), (error) => error.status === 400);
  await assert.rejects(() => world.service.riskDetail('repeated_cjk', { limit: 1.5 }), (error) => error.status === 400);
});

await check('quality detail: KnowledgeBrowser validates risk/pending-detail requests and summarizes only changed risks', async () => {
  const world = await makeQualityWorld('detail-routes');
  const browser = Object.create(KnowledgeBrowser.prototype);
  browser.quality = world.service;
  await world.service.scan();
  await assert.rejects(() => browser.qualityRisk(null), (error) => error.status === 400);
  await assert.rejects(() => browser.qualityRisk({ flag: '  ' }), (error) => error.status === 400);
  const risk = await browser.qualityRisk({ flag: 'cjk_char_spacing' });
  assert.equal(risk.flag, 'cjk_char_spacing');
  assert.ok(risk.total >= 1);
  await assert.rejects(() => browser.qualityPendingDetail(''), (error) => error.status === 400);
  await assert.rejects(() => browser.qualityPendingDetail('not-this-pending'), (error) => error.status === 404);

  const review = (counts = {}) => ({ level: 'review', title: 'x', collection: '文献', counts });
  const after = {
    generatedAt: '2026-12-27T00:00:00Z',
    totals: { documents: 5, reviewDocuments: 4, noticeDocuments: 0 },
    documents: {
      'old-still.md': review({ repeated_cjk: 2 }),
      'old-clean-now-risk.md': review({ repeated_cjk: 1 }),
      'new-risk.md': review({ repeated_cjk: 4, private_use: 2 }),
      'new-clean.md': { level: 'clean', counts: {} },
      'unrelated-drift.md': review({ angle_markup: 3 }),
    },
  };
  const before = { documents: {
    'old-still.md': review({ repeated_cjk: 2 }),
    'old-clean-now-risk.md': { level: 'clean', counts: {} },
    'unrelated-drift.md': { level: 'clean', counts: {} },
  } };
  const summary = browser._importQualitySummary(after, before, ['old-still.md', 'old-clean-now-risk.md', 'new-risk.md', 'new-clean.md']);
  assert.equal(summary.baselineAvailable, true);
  assert.equal(summary.changedReviewDocuments, 3, 'changed review docs are old-still + old-clean-now-risk + new-risk');
  assert.equal(summary.newRiskDocuments, 2, 'old-clean-now-risk and new-risk are new; old-still was already flagged; unrelated drift was not changed');
  assert.equal(summary.priorRiskDocuments, 1);
  assert.deepEqual(summary.newRisks.map((row) => row.rel).sort(), ['new-risk.md', 'old-clean-now-risk.md']);
  assert.deepEqual(summary.priorRisks.map((row) => row.rel), ['old-still.md']);
  const newRisk = summary.newRisks.find((row) => row.rel === 'new-risk.md');
  assert.deepEqual(newRisk.reasons.map((row) => row.id).sort(), ['private_use', 'repeated_cjk']);
  assert.equal(summary.truncated, false);
  const noBaseline = browser._importQualitySummary(after, null, ['old-still.md', 'new-clean.md', 'new-risk.md']);
  assert.equal(noBaseline.baselineAvailable, false);
  assert.deepEqual(noBaseline.newRisks.map((row) => row.rel).sort(), ['new-risk.md', 'old-still.md']);
  assert.equal(noBaseline.newRiskDocuments, 2);
  assert.equal(noBaseline.priorRiskDocuments, 0);
  const many = {
    generatedAt: 't', totals: { documents: 36, reviewDocuments: 35, noticeDocuments: 0 },
    documents: Object.fromEntries(Array.from({ length: 35 }, (_, i) => [`many-${i}.md`, review({ repeated_cjk: 1 })])),
  };
  const truncated = browser._importQualitySummary(many, null, Object.keys(many.documents));
  assert.equal(truncated.newRiskDocuments, 35);
  assert.equal(truncated.newRisks.length, 30);
  assert.equal(truncated.truncated, true);
});

await check('quality detail: pendingDetail returns bounded preflight metadata without persisting raw text', async () => {
  const root = tempDir('pending-detail');
  const source = path.join(root, 'source');
  const knowledgeRoot = path.join(root, 'DSHKnowledge', 'knowledge');
  const stateDir = path.join(root, 'DSHKnowledge', '.workspace-library');
  fs.mkdirSync(source, { recursive: true });
  fs.writeFileSync(path.join(source, 'blocked-a.txt'), `私有字符样例\n\n${PUA_PRIVATE.repeat(60)}\n`, 'utf8');
  const knowledge = new KnowledgeLibrary(knowledgeRoot);
  const ingest = new IngestService(knowledge, {
    workspaceRoot: root, packageDir: pluginDir, stateDir, python,
    mineruDir: path.join(root, 'no-mineru'),
    embedding: { backend: 'qwen', provider: 'cpu', threads: 2, batchSize: 4, maxLength: 256, maxChars: 250, overlap: 30 },
  });
  const quality = new QualityService({ workspaceRoot: root, knowledge, ingest });
  ingest.quality = quality;
  const first = await ingest.convert({ source, collection: '质检测试' });
  assert.equal(first.blocked, 1);
  const pending = await quality.pendingList();
  assert.equal(pending.length, 1);
  const detail = await quality.pendingDetail(pending[0].id);
  assert.equal(detail.id, pending[0].id);
  assert.equal(detail.source, path.join(source, 'blocked-a.txt'));
  assert.equal(detail.collection, '质检测试');
  assert.equal(detail.verdict, 'blocked');
  assert.equal(detail.title, '私有字符样例');
  assert.ok(detail.issues.some((issue) => issue.code === 'private_use' && issue.severity === 'high'));
  assert.ok(detail.highlights.effectiveChars > 0);
  assert.equal(typeof detail.highlights.pua.total, 'number');
  assert.ok(detail.counts.private_use >= 60);
  assert.ok(Array.isArray(detail.samples.private_use));
  assert.ok(detail.note.includes('不提供原文全文'));
  const pendingDir = path.join(stateDir, 'quality-pending');
  const pendingFiles = fs.readdirSync(pendingDir).filter((name) => name.endsWith('.json'));
  assert.equal(pendingFiles.length, 1);
  const raw = pendingFiles.map((name) => readText(path.join(pendingDir, name))).join('\n');
  assert.ok(!raw.includes(PUA_PRIVATE.repeat(30)), 'pending file must not contain the full extracted text');
  await assert.rejects(() => quality.pendingDetail('not-this-pending'), (error) => error.status === 404);
});

console.log(`\n${passed} passed, ${failures.length} failed`);
if (failures.length) {
  console.log(`Failed: ${failures.join('; ')}`);
  process.exitCode = 1;
}
