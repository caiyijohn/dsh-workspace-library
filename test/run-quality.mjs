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

console.log(`\n${passed} passed, ${failures.length} failed`);
if (failures.length) {
  console.log(`Failed: ${failures.join('; ')}`);
  process.exitCode = 1;
}
