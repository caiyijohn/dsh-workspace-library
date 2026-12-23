/**
 * Local ingest + hybrid retrieval integration test. Uses throwaway synthetic
 * files and a throwaway workspace; the real library and real source documents
 * are never modified. Run:
 *   <DSH bundled node.exe> test/run-ingest.mjs
 * The actual Qwen3 embedding checks run when Cherry Studio's local model is
 * present; extraction, CRUD and keyword checks never need the model.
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
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-workspace-ingest-test-'));
const source = path.join(tmpRoot, 'source');
const knowledgeRoot = path.join(tmpRoot, 'knowledge');
const stateDir = path.join(tmpRoot, '.state');
const python = process.env.DSH_WORKSPACE_PYTHON
  || path.join(process.env.DSH_HOME || path.join(os.homedir(), '.dsh'), 'dsh-runtimes', 'dsh-primary-runtime', 'dependencies', 'python', 'python.exe');
const { IngestService } = await import(pathToFileURL(path.join(pluginDir, 'src', 'ingest-service.js')).href);
const { chunkMarkdown } = await import(pathToFileURL(path.join(pluginDir, 'src', 'embedding-index.js')).href);
const { KnowledgeLibrary } = await import(pathToFileURL(path.join(pluginDir, 'src', 'knowledge-library.js')).href);
const { createWorkspaceIngestTool } = await import(pathToFileURL(path.join(pluginDir, 'src', 'tools.js')).href);

let passed = 0;
const failures = [];
let skipped = 0;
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
function hash(file) { return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex'); }
function walk(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(p));
    else out.push(p);
  }
  return out;
}

const made = spawnSync(python, ['-X', 'utf8', path.join(here, 'make-fixtures.py'), source, pluginDir], { encoding: 'utf8' });
if (made.status !== 0) {
  console.error(made.stdout, made.stderr);
  throw new Error('Unable to generate synthetic fixtures');
}

const knowledge = new KnowledgeLibrary(knowledgeRoot);
const service = new IngestService(knowledge, {
  workspaceRoot: tmpRoot,
  packageDir: pluginDir,
  stateDir,
  python,
  // This deterministic regression keeps OCR out of its throwaway workspace:
  // the synthetic scan must exercise the explicit "OCR unavailable" failure.
  // The real MinerU OCR path is covered by the separate workspace smoke test.
  mineruDir: path.join(tmpRoot, 'no-mineru'),
  // Keep this legacy ONNX/CPU regression on its original backend; the
  // production default (Nemotron + Qwen3 reranker) is tested separately.
  embedding: { backend: 'qwen', provider: 'cpu', threads: 2, batchSize: 4, maxLength: 256, maxChars: 250, overlap: 30 },
});
const tool = createWorkspaceIngestTool(service);
const state = {};
const text = (blocks) => blocks.map((block) => block.text).join('\n');

try {
  await check('chunkMarkdown: line ranges progress, respect max size and keep overlap', () => {
    const raw = Array.from({ length: 40 }, (_, i) => `line ${i} ${'x'.repeat(i % 17)}`).join('\n') + '\n\n' + 'z'.repeat(800);
    const chunks = chunkMarkdown(raw, { maxChars: 200, overlap: 40 });
    assert.ok(chunks.length > 2);
    for (let i = 0; i < chunks.length; i++) {
      assert.ok(chunks[i].text.length > 0);
      assert.ok(chunks[i].text.length <= 810);
      assert.ok(chunks[i].startLine >= 1 && chunks[i].endLine >= chunks[i].startLine);
      if (i > 0) assert.ok(chunks[i].startLine > chunks[i - 1].startLine);
    }
    assert.equal(chunks.at(-1).text.includes('z'.repeat(50)), true);
  });

  await check('convert: local PDF/DOCX/PPTX/XLSX/HTML/CSV/TXT/MD -> Markdown, skip duplicate, report scan failure', async () => {
    const originalHashes = Object.fromEntries(walk(source).filter((f) => !f.includes(`${path.sep}ignore${path.sep}`)).map((f) => [f, hash(f)]));
    const status0 = await tool.execute({ action: 'status' }, {});
    assert.equal(status0.imported_documents, 0);
    assert.equal(status0.embedding.python_available, true);
    assert.match(text(tool.output.render({ action: 'status' }, status0)), /工作区文档导入状态/);

    const result = await tool.execute({ action: 'convert', source, collection: '导入测试' }, {});
    state.firstRun = result;
    assert.equal(result.scanned, 10);
    assert.equal(result.processed, 10);
    assert.equal(result.imported, 8);
    assert.equal(result.updated, 0);
    assert.equal(result.unchanged, 0);
    assert.equal(result.duplicates, 1);
    assert.equal(result.conflicts, 0);
    assert.equal(result.failed, 1);
    assert.equal(result.not_processed_due_to_limit, 0);
    assert.equal(result.unsupported_files_skipped, 1);
    assert.deepEqual(result.unsupported_examples, ['ignore/readme.xyz']);
    assert.equal(result.results.find((r) => r.action === 'failed').reason.includes('OCR'), true);
    state.contactDoc = result.results.find((r) => r.action === 'imported' && r.path.includes('Airbag calibration note')).path;
    state.guideDoc = result.results.find((r) => r.action === 'imported' && r.path.includes('操作指南')).path;
    state.pdfDoc = result.results.find((r) => r.action === 'imported' && r.path.includes('Airbag Calibration PDF')).path;
    const dup = result.results.find((r) => r.action === 'duplicate');
    assert.equal(dup.duplicate_of, state.contactDoc);
    assert.equal(dup.source, path.join(source, 'zdup', 'copy.txt'));
    const converted = walk(knowledgeRoot);
    assert.equal(converted.length, 8);
    assert.equal(converted.every((f) => f.endsWith('.md')), true);
    assert.equal(fs.existsSync(path.join(knowledgeRoot, '导入测试', 'scan.md')), false);
    assert.equal(fs.existsSync(path.join(knowledgeRoot, '导入测试', 'readme.md')), false);
    assert.equal(fs.existsSync(path.join(knowledgeRoot, '导入测试', '.hidden.md')), false);

    const contactText = fs.readFileSync(path.join(knowledgeRoot, ...state.contactDoc.split('/')), 'utf8');
    assert.match(contactText, /^# Airbag calibration note/);
    assert.match(contactText, /本文件由 dsh-workspace-library 从本地原文自动转换/);
    assert.match(contactText, /原始路径.*notes[\\/]contact\.txt/);
    assert.match(contactText, /airbagz signal/);
    assert.equal(contactText.includes('MANUAL'), false);
    const guideText = fs.readFileSync(path.join(knowledgeRoot, ...state.guideDoc.split('/')), 'utf8');
    assert.equal((guideText.match(/^# 操作指南/gm) ?? []).length, 1);
    const all = (await knowledge.documents({ collection: '导入测试', limit: 30 })).documents;
    const byPath = new Map(all.map((d) => [d.path, fs.readFileSync(path.join(knowledgeRoot, ...d.path.split('/')), 'utf8')]));
    assert.match(byPath.get(result.results.find((r) => r.path?.includes('Blast Test Report')).path), /\| P1 \| 42 kPa \|/);
    assert.match(byPath.get(result.results.find((r) => r.path?.includes('Deployment Overview')).path), /Speaker note: verify folded-wing release/);
    assert.match(byPath.get(result.results.find((r) => r.path?.includes('data.md')).path), /\| friction \| 0\.2 \|/);
    assert.match(byPath.get(result.results.find((r) => r.path?.includes('Range Safety')).path), /downrange marker/);
    assert.equal(byPath.get(result.results.find((r) => r.path?.includes('Range Safety')).path).includes('DO_NOT_INDEX'), false);
    assert.match(byPath.get(state.pdfDoc), /<!-- 第 1 页 -->/);
    assert.match(byPath.get(state.pdfDoc), /<!-- 第 2 页 -->/);
    for (const [file, digest] of Object.entries(originalHashes)) assert.equal(hash(file), digest, `source was modified: ${file}`);
    assert.match(text(tool.output.render({ action: 'convert' }, result)), /本地文档导入/);
  });

  await check('convert: second pass is idempotent; status exposes failure without a fake document', async () => {
    const result = await tool.execute({ action: 'convert', source, collection: '导入测试' }, {});
    assert.equal(result.imported, 0);
    assert.equal(result.updated, 0);
    assert.equal(result.unchanged, 9);
    assert.equal(result.failed, 1);
    assert.equal(result.duplicates, 0);
    const status = await tool.execute({ action: 'status' }, {});
    assert.equal(status.imported_documents, 8);
    assert.equal(status.duplicate_source_files, 1);
    assert.deepEqual(status.missing_documents, []);
    assert.deepEqual(status.modified_documents, []);
    assert.equal(status.issues.length, 1);
    assert.equal(status.issues[0].kind, 'failed');
    assert.equal(status.issues[0].source, path.join(source, 'papers', 'scan.pdf'));
    assert.equal((await knowledge.status()).documents, 8);
    assert.match(text(tool.output.render({ action: 'status' }, status)), /最近的?问题|最近问题/);
    assert.equal((await knowledge.search({ query: 'airbagz', collection: '导入测试', limit: 5 })).results.some((r) => r.path === state.contactDoc), true);
    assert.equal((await knowledge.search({ query: '中文段落 冲击波', collection: '导入测试', limit: 5 })).results.some((r) => r.path.includes('Blast Test Report')), true);
  });

  await check('sync: source change updates, manual edits conflict by default and are overwritten only explicitly', async () => {
    const sourceFile = path.join(source, 'notes', 'contact.txt');
    const targetFile = path.join(knowledgeRoot, ...state.contactDoc.split('/'));
    fs.appendFileSync(sourceFile, '\nUPDATED SOURCE TOKEN V2\n', 'utf8');
    let result = await service.convert({ source, collection: '导入测试' });
    assert.equal(result.updated, 1);
    assert.equal(result.conflicts, 0);
    assert.equal(fs.readFileSync(targetFile, 'utf8').includes('UPDATED SOURCE TOKEN V2'), true);
    assert.equal(result.results.find((r) => r.action === 'updated').path, state.contactDoc);

    fs.appendFileSync(targetFile, '\nMANUAL EDIT MUST SURVIVE\n', 'utf8');
    let status = await tool.execute({ action: 'status' }, {});
    assert.ok(status.modified_documents.includes(state.contactDoc));
    fs.appendFileSync(sourceFile, '\nSOURCE TOKEN V3\n', 'utf8');
    result = await service.convert({ source, collection: '导入测试' });
    assert.equal(result.conflicts, 1);
    assert.equal(result.updated, 0);
    const conflicted = fs.readFileSync(targetFile, 'utf8');
    assert.match(conflicted, /MANUAL EDIT MUST SURVIVE/);
    assert.equal(conflicted.includes('SOURCE TOKEN V3'), false);
    status = await tool.execute({ action: 'status' }, {});
    assert.equal(status.issues.some((i) => i.kind === 'conflict' && i.path === state.contactDoc), true);
    assert.ok(status.modified_documents.includes(state.contactDoc));

    result = await service.convert({ source, collection: '导入测试', overwrite: true });
    assert.equal(result.updated, 1);
    assert.equal(result.conflicts, 0);
    const overwritten = fs.readFileSync(targetFile, 'utf8');
    assert.match(overwritten, /SOURCE TOKEN V3/);
    assert.equal(overwritten.includes('MANUAL EDIT MUST SURVIVE'), false);
    status = await service.status();
    assert.deepEqual(status.modified_documents, []);
    assert.equal(status.issues.some((i) => i.kind === 'conflict'), false);
  });

  await check('status: a deleted imported document is missing and is restored by the next sync', async () => {
    const targetFile = path.join(knowledgeRoot, ...state.guideDoc.split('/'));
    fs.rmSync(targetFile);
    let status = await service.status();
    assert.ok(status.missing_documents.includes(state.guideDoc));
    let result = await service.convert({ source, collection: '导入测试' });
    assert.equal(result.updated, 1);
    assert.equal(fs.existsSync(targetFile), true);
    assert.match(fs.readFileSync(targetFile, 'utf8'), /点击|Markdown 输入样例/);
    status = await service.status();
    assert.deepEqual(status.missing_documents, []);
  });

  await check('safety: invalid limits, knowledge-internal sources and relative path traversal are rejected', async () => {
    await assert.rejects(() => service.convert({ source: path.join(knowledgeRoot, '导入测试') }), /不能位于知识库/);
    await assert.rejects(() => service.convert({ source, limit: 0 }), /limit/);
    await assert.rejects(() => service.convert({ source, limit: 999999 }), /limit/);
    await assert.rejects(() => service.convert({ source: path.join(source, 'does-not-exist.pdf') }), /源路径不存在/);
    await assert.rejects(() => service.convert({ source: ' ' }), /source/);
    await assert.rejects(() => service.embedding.search({ query: ' ' }), /query/);
    await assert.rejects(() => service.embedding.search({ query: 'x', limit: 999 }), /limit/);
    await assert.rejects(() => service.embedding.search({ query: 'x', mode: 'bogus' }), /mode/);
    // Without an index the lexical fallback must still honor the requested count.
    const lexicalBeforeIndex = await service.embedding.search({ query: '导入测试', collection: '导入测试', mode: 'lexical', limit: 2 });
    assert.equal(lexicalBeforeIndex.returned, 2);
    assert.equal(lexicalBeforeIndex.results.length, 2);
    const fallbackBeforeIndex = await service.embedding.search({ query: '导入测试', collection: '导入测试', mode: 'hybrid', limit: 2 });
    assert.equal(fallbackBeforeIndex.mode, 'lexical-fallback');
    assert.equal(fallbackBeforeIndex.returned, 2);
    assert.equal(fallbackBeforeIndex.results.length, 2);
  });

  if (!service.modelAvailable()) {
    skipped++;
    console.log('skip - local Qwen3 embedding checks (model files not available at configured modelDir)');
  } else {
    await check('embedding: Qwen3 indexes chunks incrementally, hybrid/semantic/lexical search are labelled correctly', async () => {
      const first = await tool.execute({ action: 'embed', collection: '导入测试' }, {});
      state.embedFirst = first;
      assert.equal(first.documents_selected, 8);
      assert.equal(first.documents_embedded, 8);
      assert.equal(first.documents_unchanged, 0);
      assert.ok(first.chunks_embedded >= 8);
      assert.equal(first.total_documents, 8);
      assert.equal(first.model.dim, 1024);
      assert.equal(first.model.maxLength, 256);
      assert.equal(first.provider, 'cpu');
      assert.equal(service.embedding.status().provider, 'cpu');
      assert.equal(service.embedding.status().indexed_provider, 'cpu');
      const vectorBytes = fs.statSync(path.join(stateDir, 'embedding', 'vectors.f32')).size;
      assert.equal(vectorBytes, first.total_chunks * 1024 * 4);
      assert.match(text(tool.output.render({ action: 'embed' }, first)), /本地向量索引/);
      const again = await service.embedding.embed({ collection: '导入测试' });
      assert.equal(again.documents_embedded, 0);
      assert.equal(again.documents_unchanged, 8);
      assert.equal(again.chunks_embedded, 0);
      assert.equal(again.total_chunks, first.total_chunks);

      const hybrid = await tool.execute({ action: 'search', query: 'airbag calibration', collection: '导入测试', mode: 'hybrid', limit: 5 }, {});
      assert.equal(hybrid.mode, 'hybrid');
      assert.equal(hybrid.returned, 5);
      // Both synthetic airbag documents are legitimate top hits. BM25 puts the
      // note first; the real Qwen3 model may put the PDF first semantically.
      // Check the fused ranking itself rather than depending on which of those
      // two near-ties the quantized model happens to prefer on a given machine.
      const noteHit = hybrid.results.find((r) => r.path === state.contactDoc);
      const pdfHit = hybrid.results.find((r) => r.path === state.pdfDoc);
      assert.ok(noteHit && pdfHit, 'both matching airbag documents should be in the fused top results');
      assert.equal(noteHit.lexical_rank, 1);
      assert.deepEqual(new Set(hybrid.results.slice(0, 2).map((r) => r.path)), new Set([state.contactDoc, state.pdfDoc]));
      assert.ok(hybrid.results[0].lexical_rank !== null && hybrid.results[0].semantic_rank !== null);
      assert.ok(hybrid.results[0].score >= hybrid.results[1].score);
      for (const item of hybrid.results) {
        const rrf = (item.lexical_rank ? 1 / (60 + item.lexical_rank) : 0)
          + (item.semantic_rank ? 1 / (60 + item.semantic_rank) : 0);
        assert.equal(item.score, Number(rrf.toFixed(6)));
      }
      assert.equal(typeof hybrid.lexical_matches, 'number');
      assert.equal(hybrid.semantic_chunks, first.total_chunks);
      for (const hit of [noteHit, pdfHit]) {
        assert.equal(hit.snippet.includes('本文件由 dsh-workspace-library'), false);
        assert.equal(hit.snippet.includes('原始路径'), false);
        assert.match(hit.snippet, /airbagz/);
      }
      assert.match(text(tool.output.render({ action: 'search' }, hybrid)), /知识库混合检索（hybrid）/);

      const semantic = await tool.execute({ action: 'search', query: 'airbag calibration', collection: '导入测试', mode: 'semantic', limit: 4 }, {});
      assert.equal(semantic.mode, 'semantic');
      assert.equal(semantic.lexical_matches, 0);
      assert.equal(semantic.results[0].semantic_rank, 1);
      assert.ok([state.contactDoc, state.pdfDoc].includes(semantic.results[0].path));
      assert.deepEqual(new Set(semantic.results.slice(0, 2).map((r) => r.path)), new Set([state.contactDoc, state.pdfDoc]));
      for (let i = 1; i < semantic.results.length; i++) {
        assert.ok(semantic.results[i - 1].semantic_score >= semantic.results[i].semantic_score);
      }
      assert.equal(semantic.results[0].lexical_rank, null);
      assert.equal(typeof semantic.results[0].semantic_score, 'number');
      assert.ok(semantic.results.every((r) => r.semantic_rank !== null));

      const lexical = await tool.execute({ action: 'search', query: 'airbag calibration', collection: '导入测试', mode: 'lexical', limit: 5 }, {});
      assert.equal(lexical.mode, 'lexical');
      assert.equal(lexical.results[0].path, state.contactDoc);
      assert.equal(typeof lexical.results[0].score, 'number');
      assert.equal(lexical.results.some((r) => r.semantic_rank !== undefined), false);
    });

    await check('embedding: stale/deleted documents are excluded from semantic hits and an edit re-embeds only that document', async () => {
      const targetFile = path.join(knowledgeRoot, ...state.contactDoc.split('/'));
      fs.appendFileSync(targetFile, '\nSTALE EDIT BEFORE REEMBEDDING\n', 'utf8');
      await knowledge.refresh();
      const hybrid = await service.embedding.search({ query: 'occupant restraint', collection: '导入测试', limit: 5 });
      const contactHit = hybrid.results.find((r) => r.path === state.contactDoc);
      assert.ok(contactHit, 'edited document should still be keyword-searchable');
      assert.equal(contactHit.semantic_rank, null);
      const semanticWhileStale = await service.embedding.search({ query: 'airbag calibration', collection: '导入测试', mode: 'semantic', limit: 6 });
      assert.equal(semanticWhileStale.results.some((r) => r.path === state.contactDoc), false);
      const reembedded = await service.embedding.embed({ collection: '导入测试' });
      assert.equal(reembedded.documents_embedded, 1);
      assert.equal(reembedded.documents_unchanged, 7);
      assert.ok(reembedded.chunks_embedded >= 1);
      assert.equal(
        fs.statSync(path.join(stateDir, 'embedding', 'vectors.f32')).size,
        reembedded.total_chunks * 1024 * 4,
        'replacing embedded chunks must compact vectors to the live chunk count',
      );
      const fresh = await service.embedding.search({ query: 'occupant restraint', collection: '导入测试', limit: 5 });
      const freshHit = fresh.results.find((r) => r.path === state.contactDoc);
      assert.ok(freshHit.semantic_rank !== null);

      await knowledge.delete(state.contactDoc, { confirm: true });
      const pruned = await service.embedding.embed({ collection: '导入测试' });
      assert.equal(pruned.documents_selected, 7);
      assert.equal(pruned.documents_embedded, 0);
      assert.equal(pruned.documents_unchanged, 7);
      assert.equal(pruned.total_documents, 7);
      assert.equal(
        fs.statSync(path.join(stateDir, 'embedding', 'vectors.f32')).size,
        pruned.total_chunks * 1024 * 4,
        'deleting an embedded document must compact vectors to the live chunk count',
      );
      const manifest = JSON.parse(fs.readFileSync(path.join(stateDir, 'embedding', 'manifest.json'), 'utf8'));
      assert.equal(manifest.docs[state.contactDoc], undefined);
      assert.equal(Object.keys(manifest.docs).length, 7);
      const afterDelete = await service.embedding.search({ query: 'airbag calibration', collection: '导入测试', mode: 'semantic', limit: 10 });
      assert.equal(afterDelete.results.some((r) => r.path === state.contactDoc), false);
    });
  }
} finally {
  try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch { /* best-effort test cleanup */ }
}
console.log(`\n${passed} passed, ${failures.length} failed, ${skipped} skipped`);
if (failures.length > 0) {
  console.error(`Failed: ${failures.join('; ')}`);
  process.exitCode = 1;
}
