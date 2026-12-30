/**
 * Dependency-free self test. Run with:
 *   ELECTRON_RUN_AS_NODE=1 "<DSH executable>" test/run.mjs
 * Every test uses a throwaway directory under the OS temp folder; the real
 * workspace library is never modified by this script.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath, pathToFileURL } from 'node:url';

const pluginDir = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-workspace-library-test-'));
const { SkillLibrary, createWorkspaceSkillProvider } = await import(pathToFileURL(path.join(pluginDir, 'src', 'skill-library.js')).href);
const { KnowledgeLibrary } = await import(pathToFileURL(path.join(pluginDir, 'src', 'knowledge-library.js')).href);
const { createWorkspaceSkillTool, createWorkspaceKnowledgeTool, createWorkspaceIngestTool } = await import(pathToFileURL(path.join(pluginDir, 'src', 'tools.js')).href);
const frontmatter = await import(pathToFileURL(path.join(pluginDir, 'src', 'frontmatter.js')).href);
const plugin = await import(pathToFileURL(path.join(pluginDir, 'index.js')).href);
const { KnowledgeBrowser, registerKnowledgeBrowser, runtimeFromStatus, failedRuntimeStatus } = await import(pathToFileURL(path.join(pluginDir, 'src', 'knowledge-browser.js')).href);
const { DocumentManager } = await import(pathToFileURL(path.join(pluginDir, 'src', 'document-manager.js')).href);
const { EmbeddingIndex, selectBalancedShortlist, chunkMarkdown } = await import(pathToFileURL(path.join(pluginDir, 'src', 'embedding-index.js')).href);
const { IngestService } = await import(pathToFileURL(path.join(pluginDir, 'src', 'ingest-service.js')).href);
const { SourcePicker, decodePickerStderr } = await import(pathToFileURL(path.join(pluginDir, 'src', 'source-picker.js')).href);
const { pythonWorkerEnv } = await import(pathToFileURL(path.join(pluginDir, 'src', 'worker-env.js')).href);
const { expandQuery } = await import(pathToFileURL(path.join(pluginDir, 'src', 'query-expansion.js')).href);
const { buildBrowserCache } = await import(pathToFileURL(path.join(pluginDir, 'scripts', 'build-knowledge-browser-cache.mjs')).href);
const { extractCitedClaims, checkCitations, diagnoseKnowledgeIndex, matchEvidenceSpans, checkArithmeticClaims, numericEvidenceConflicts, evidenceConflicts, conditionMismatches } = await import(pathToFileURL(path.join(pluginDir, 'src', 'knowledge-quality.js')).href);
const {
  BIBLIOGRAPHIC_FIELDS, emptyMetadataStore, normalizeAuthors, normalizeManualField,
  applyBibliographicRecord, bibliographicDetail, readMetadataStore, writeMetadataStore,
} = await import(pathToFileURL(path.join(pluginDir, 'src', 'bibliographic-store.js')).href);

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
function tempDir(label) {
  return fs.mkdtempSync(path.join(tmpRoot, `${label}-`));
}
function textOf(blocks) {
  return blocks.map((block) => block.text).join('\n');
}

await check('frontmatter: folded, quoted and nested metadata survive partial edits', () => {
  const raw = [
    '---',
    'name: demo-skill',
    "description: 'A quoted: description'",
    'metadata:',
    '  owner: workspace',
    'allowed-tools: Read',
    '---',
    '',
    'Body line.',
  ].join('\n');
  const parsed = frontmatter.splitFrontmatter(raw);
  assert.equal(parsed.yaml.includes('owner: workspace'), true);
  const fields = frontmatter.parseTopLevelFields(parsed.yaml);
  assert.equal(fields.name, 'demo-skill');
  assert.equal(fields.description, 'A quoted: description');
  assert.equal(frontmatter.parseTopLevelFields('description: >-\n  folded one\n  folded two\nnext: x\n').description, 'folded one folded two');
  const edited = frontmatter.setTopLevelField(parsed.yaml, 'description', 'new: value');
  assert.match(edited, /^description: 'new: value'$/m);
  assert.equal(edited.includes('owner: workspace'), true);
  assert.equal(edited.includes("description: 'A quoted: description'"), false);
  assert.equal(frontmatter.splitFrontmatter('---\nname: x\n---\n').body, '');
});

await check('skills: list, create, versioned update, validation and confirmed delete', async () => {
  const root = tempDir('skills');
  let changed = 0;
  const library = new SkillLibrary(root, { onChange() { changed++; } });
  const initial = library.list();
  assert.equal(initial.skills.length, 0);

  assert.throws(() => library.create({ name: 'Bad_Name', description: 'x', content: 'body' }), /kebab-case/);
  assert.throws(() => library.create({ name: '../escape', description: 'x', content: 'body' }));
  const created = library.create({
    name: 'alpha-guide',
    description: 'Alpha guide: use when testing.\nSecond line.',
    when_to_use: 'unit tests',
    content: 'Step one.\n',
  });
  assert.equal(created.name, 'alpha-guide');
  assert.equal(fs.existsSync(path.join(root, 'alpha-guide', 'SKILL.md')), true);
  assert.equal(changed, 1);
  assert.throws(() => library.create({ name: 'alpha-guide', description: 'x', content: 'y' }), /已存在|exist/i);

  const read = library.read('alpha-guide');
  assert.equal(read.description, 'Alpha guide: use when testing. Second line.');
  assert.equal(read.whenToUse, 'unit tests');
  assert.equal(read.content, 'Step one.');
  const listed = library.list({ query: 'unit' });
  assert.equal(listed.skills.length, 1);
  assert.equal(listed.skills[0].name, 'alpha-guide');
  assert.deepEqual(listed.problems, []);

  const before = fs.readFileSync(path.join(root, 'alpha-guide', 'SKILL.md'), 'utf8');
  const updated = library.update({ name: 'alpha-guide', content: 'Step one revised.\n' });
  assert.equal(updated.action, 'updated');
  assert.equal(library.read('alpha-guide').content, 'Step one revised.');
  assert.equal(library.read('alpha-guide').description, read.description);
  assert.equal(library.read('alpha-guide').whenToUse, 'unit tests');
  assert.notEqual(fs.readFileSync(path.join(root, 'alpha-guide', 'SKILL.md'), 'utf8'), before);
  library.update({ name: 'alpha-guide', when_to_use: 'integration tests' });
  assert.equal(library.read('alpha-guide').whenToUse, 'integration tests');
  assert.equal(library.validate('alpha-guide').ok, true);

  fs.mkdirSync(path.join(root, 'broken-skill'));
  fs.writeFileSync(path.join(root, 'broken-skill', 'SKILL.md'), '---\nname: broken-skill\n---\n\nNo description.');
  const withProblem = library.list();
  assert.equal(withProblem.skills.length, 1);
  assert.equal(withProblem.problems.length, 1);
  assert.equal(library.validate('broken-skill').ok, false);
  assert.equal(library.validate('alpha-guide').ok, true);
  assert.throws(() => library.delete('alpha-guide'), /confirm|确认/i);
  assert.equal(fs.existsSync(path.join(root, 'alpha-guide')), true);
  library.delete('alpha-guide', { confirm: true });
  assert.equal(fs.existsSync(path.join(root, 'alpha-guide')), false);
  assert.equal(library.status().count, 0);
  await assert.rejects(async () => library.read('alpha-guide'), /不存在|not found/i);
  assert.equal(changed >= 4, true);
});

await check('skills provider: candidates are custom/rank 300 and cache invalidates on edits', async () => {
  const root = tempDir('provider2');
  let invalidations = 0;
  let provider;
  const library = new SkillLibrary(root, { onChange() { invalidations++; provider?.invalidate?.(); } });
  provider = createWorkspaceSkillProvider(library);
  assert.equal(provider.name, 'workspace-library');
  assert.deepEqual(await provider.list({}), []);
  library.create({ name: 'provider-skill', description: 'Provider test skill', content: 'Provider body.' });
  assert.equal(invalidations >= 1, true);
  const candidates = await provider.list({});
  assert.equal(candidates.length, 1);
  const candidate = candidates[0];
  assert.equal(candidate.name, 'provider-skill');
  assert.equal(candidate.description, 'Provider test skill');
  assert.equal(candidate.source, 'custom');
  assert.equal(candidate.rank, 300);
  assert.equal(candidate.invocation.modelInvocable, true);
  assert.equal(candidate.invocation.userInvocable, true);
  assert.equal(candidate.resourceBase.kind, 'directory');
  assert.equal(candidate.path, path.join(root, 'provider-skill', 'SKILL.md'));
  const definition = await provider.get(candidate, {});
  assert.equal(definition.name, 'provider-skill');
  assert.equal(definition.content, 'Provider body.');
  assert.equal(await provider.get({ ...candidate, name: 'missing-skill' }, {}), undefined);
});

await check('knowledge: CRUD, pagination, refresh, collections and safe paths', async () => {
  const root = tempDir('knowledge');
  const library = new KnowledgeLibrary(root);
  assert.equal((await library.status()).documents, 0);
  await assert.rejects(async () => library.create({ title: '', content: 'x' }), /title|标题/i);
  await assert.rejects(async () => library.create({ title: 'escape', content: 'x', path: '../escape.md' }));
  await assert.rejects(async () => library.create({ title: 'escape', content: 'x', path: 'C:\\escape.md' }));
  await assert.rejects(async () => library.create({ title: 'escape', content: 'x', path: '/escape.md' }));

  const created = await library.create({
    title: 'LS-DYNA 接触入门',
    collection: 'DYNA分享',
    content: '第一段：LS-DYNA 的接触定义。\n\n第二段：*CONTACT_AUTOMATIC_SURFACE_TO_SURFACE 说明。\n',
  });
  assert.equal(created.action, 'created');
  assert.equal(created.path, 'DYNA分享/LS-DYNA 接触入门.md');
  assert.equal(fs.readFileSync(path.join(root, 'DYNA分享', 'LS-DYNA 接触入门.md'), 'utf8').startsWith('# LS-DYNA 接触入门'), true);
  await assert.rejects(async () => library.create({ title: 'LS-DYNA 接触入门', collection: 'DYNA分享', content: 'dup' }), /已存在|exist/i);
  await library.create({ title: 'Airbag notes', collection: '安全', content: 'Airbag deployment and airbag contact setup.\nSecond line.' });
  await library.create({ title: '无集合', content: '默认集合里的正文。' });

  const status = await library.status();
  assert.equal(status.documents, 3);
  assert.equal(status.collections.length, 3);
  assert.equal((await library.collections()).collections.some((item) => item.name === '通用'), true);
  const docs = await library.documents({ collection: '安全', limit: 1 });
  assert.equal(docs.total, 1);
  assert.equal(docs.documents[0].path, '安全/Airbag notes.md');

  const searched = await library.search({ query: 'airbag 接触', limit: 3 });
  assert.equal(searched.total_matches >= 1, true);
  assert.equal(searched.results[0].path, '安全/Airbag notes.md');
  assert.equal(typeof searched.results[0].matched_terms, 'number');
  assert.equal(searched.results[0].matched_terms >= 1, true);
  assert.equal(typeof searched.results[0].snippet, 'string');
  const phrase = await library.search({ query: 'AUTOMATIC_SURFACE_TO_SURFACE', collection: 'DYNA分享' });
  assert.equal(phrase.results.length, 1);
  assert.equal(phrase.results[0].exact_phrase, true);
  assert.equal((await library.search({ query: 'the and of' })).terms_used.length, 0);

  const page = await library.read('DYNA分享/LS-DYNA 接触入门.md', { offset: 1, limit: 2 });
  assert.equal(page.offset, 1);
  assert.equal(page.total_lines >= 4, true);
  assert.equal(page.truncated, true);
  assert.equal(typeof page.next_offset, 'number');
  const page2 = await library.read('DYNA分享/LS-DYNA 接触入门.md', { offset: page.next_offset, limit: 10 });
  assert.equal(page2.truncated, false);
  assert.equal(page2.text.includes('*CONTACT_AUTOMATIC_SURFACE_TO_SURFACE'), true);
  await assert.rejects(async () => library.read('missing.md'), /不存在|not found/i);
  await assert.rejects(async () => library.read('../outside.md'));

  await library.update({ path: '安全/Airbag notes.md', content: 'Airbag notes rewritten with occupant restraint.' });
  assert.equal((await library.search({ query: 'occupant restraint' })).results[0].path, '安全/Airbag notes.md');
  const appended = await library.append({ path: '安全/Airbag notes.md', content: 'Appended paragraph about gas.' });
  assert.equal(appended.action, 'appended');
  const afterAppend = await library.read('安全/Airbag notes.md');
  assert.equal(afterAppend.text.includes('Appended paragraph about gas.'), true);
  assert.equal(afterAppend.text.includes('rewritten with occupant restraint.'), true);

  // External edits must become visible after a refresh.
  fs.writeFileSync(path.join(root, '安全', 'Airbag notes.md'), '# Airbag notes\n\nFresh external airbag wording.\n');
  await library.refresh();
  assert.equal((await library.search({ query: 'Fresh external' })).results[0].path, '安全/Airbag notes.md');
  assert.equal((await library.status()).documents, 3);

  await assert.rejects(async () => library.delete('安全/Airbag notes.md'), /confirm|确认/i);
  await library.delete('安全/Airbag notes.md', { confirm: true });
  assert.equal(fs.existsSync(path.join(root, '安全', 'Airbag notes.md')), false);
  assert.equal((await library.status()).documents, 2);
  // Unrelated files outside the knowledge root are never touched.
  fs.writeFileSync(path.join(tmpRoot, 'outside.md'), 'outside');
  await assert.rejects(async () => library.delete('../outside.md', { confirm: true }));
  assert.equal(fs.existsSync(path.join(tmpRoot, 'outside.md')), true);
  const rebuilt = await library.rebuild();
  assert.equal(rebuilt.documents, 2);
});

await check('tools: schemas, dispatch, output validation shape and readable renders', async () => {
  const root = tempDir('tools');
  const skills = new SkillLibrary(path.join(root, 'skills'));
  const knowledge = new KnowledgeLibrary(path.join(root, 'knowledge'));
  const skillTool = createWorkspaceSkillTool(skills);
  const knowledgeTool = createWorkspaceKnowledgeTool(knowledge);
  assert.equal(skillTool.name, 'workspace_skill');
  assert.equal(knowledgeTool.name, 'workspace_knowledge');
  for (const tool of [skillTool, knowledgeTool]) {
    assert.equal(tool.parameters.type, 'object');
    assert.equal(tool.parameters.additionalProperties, false);
    assert.equal(tool.parameters.required.includes('action'), true);
    assert.equal(tool.output.schema.type, 'object');
    assert.equal(typeof tool.execute, 'function');
    assert.equal(typeof tool.output.render, 'function');
  }
  const skillActions = skillTool.parameters.properties.action.enum;
  for (const action of ['list', 'status', 'read', 'validate', 'create', 'update', 'delete']) assert.equal(skillActions.includes(action), true);
  const knowledgeActions = knowledgeTool.parameters.properties.action.enum;
  for (const action of ['status', 'collections', 'documents', 'search', 'read', 'create', 'update', 'append', 'delete', 'rebuild']) assert.equal(knowledgeActions.includes(action), true);

  let value = await skillTool.execute({ action: 'list' }, {});
  assert.equal(value.count, 0);
  assert.equal(textOf(skillTool.output.render({ action: 'list' }, value)).includes('DSH'), false);
  value = await skillTool.execute({ action: 'create', name: 'tool-skill', description: 'Tool created skill', content: 'Tool body.' }, {});
  assert.equal(value.action, 'created');
  assert.equal((await skillTool.execute({ action: 'status' }, {})).names[0], 'tool-skill');
  value = await skillTool.execute({ action: 'read', name: 'tool-skill' }, {});
  assert.equal(textOf(skillTool.output.render({ action: 'read' }, value)).includes('Tool body.'), true);
  value = await skillTool.execute({ action: 'status' }, {});
  assert.equal(value.count, 1);
  assert.equal(typeof textOf(skillTool.output.render({ action: 'status' }, value)), 'string');
  value = await skillTool.execute({ action: 'validate', name: 'tool-skill' }, {});
  assert.equal(value.ok, true);
  value = await skillTool.execute({ action: 'update', name: 'tool-skill', content: 'Tool body v2.' }, {});
  assert.equal(value.action, 'updated');
  assert.equal((await skillTool.execute({ action: 'read', name: 'tool-skill' }, {})).content, 'Tool body v2.');
  await assert.rejects(async () => skillTool.execute({ action: 'delete', name: 'tool-skill' }, {}));
  value = await skillTool.execute({ action: 'delete', name: 'tool-skill', confirm: true }, {});
  assert.equal(value.action, 'deleted');
  assert.equal(value.name, 'tool-skill');

  value = await knowledgeTool.execute({ action: 'create', title: '工具文档', collection: '测试', content: '第一段 airbag 接触。\n\n第二段 气囊 标定。' }, {});
  const docPath = value.path;
  assert.equal(docPath, '测试/工具文档.md');
  value = await knowledgeTool.execute({ action: 'status' }, {});
  assert.equal(value.documents, 1);
  value = await knowledgeTool.execute({ action: 'collections' }, {});
  assert.equal(value.collections.length, 1);
  value = await knowledgeTool.execute({ action: 'documents', collection: '测试' }, {});
  assert.equal(value.total, 1);
  value = await knowledgeTool.execute({ action: 'search', query: 'airbag 接触' }, {});
  assert.equal(value.results[0].path, docPath);
  assert.equal(textOf(knowledgeTool.output.render({ action: 'search' }, value)).includes(docPath), true);
  value = await knowledgeTool.execute({ action: 'read', path: docPath }, {});
  assert.equal(textOf(knowledgeTool.output.render({ action: 'read' }, value)).includes('第二段'), true);
  value = await knowledgeTool.execute({ action: 'append', path: docPath, content: '第三段。' }, {});
  assert.equal(value.action, 'appended');
  value = await knowledgeTool.execute({ action: 'update', path: docPath, content: '替换后的正文。' }, {});
  assert.equal(value.action, 'updated');
  value = await knowledgeTool.execute({ action: 'rebuild' }, {});
  assert.equal(value.documents, 1);
  await assert.rejects(async () => knowledgeTool.execute({ action: 'delete', path: docPath }, {}));
  value = await knowledgeTool.execute({ action: 'delete', path: docPath, confirm: true }, {});
  assert.equal(value.action, 'deleted');
  assert.equal(value.path, docPath);
  assert.equal((await knowledgeTool.execute({ action: 'status' }, {})).documents, 0);
});

await check('chat search: workspace_knowledge defaults to unified bilingual hybrid; keyword and ingest stay available', async () => {
  const root = tempDir('chat-search');
  const knowledge = new KnowledgeLibrary(path.join(root, 'knowledge'));
  const created = await knowledge.create({ title: '统一检索文档', collection: '统一检索', content: 'airbag calibration 接触 气囊 标定。' });
  const calls = [];
  const embedding = {
    async search(options) {
      calls.push(options);
      return {
        action: 'search', query: options.query, mode: options.mode, returned: options.limit,
        lexical_matches: 1, semantic_chunks: 3, took_ms: 12, warning: null,
        query_expansion: { matched: true, direction: 'zh-en', query: `${options.query} airbag calibration` },
        language_balance: { selected: 1, rerank_candidates: 1, quota: 5, languages: { zh: 1, en: 0, other: 0 }, shortlist_languages: { zh: 1, en: 0, other: 0 } },
        results: [{ path: created.path, line: 1, title: created.title, snippet: 'airbag calibration 接触 气囊 标定', score: 0.03, lexical_rank: 1, semantic_rank: 1, semantic_score: 0.91, rerank_rank: 1, rerank_logit: 2.4, rerank_prob: 0.92 }],
        reranked: true, rerank_candidates: 1,
      };
    },
  };
  const tool = createWorkspaceKnowledgeTool(knowledge, embedding);
  const ingestTool = createWorkspaceIngestTool({ embedding, knowledgeRoot: knowledge.root });
  assert.deepEqual(tool.parameters.properties.mode.enum, ['hybrid', 'semantic', 'lexical']);
  assert.equal(tool.parameters.properties.rerank.type, 'boolean');
  assert.equal(tool.parameters.properties.rerank_candidates.type, 'integer');
  assert.equal(tool.parameters.properties.supporting_windows.type, 'integer');
  assert.equal(ingestTool.parameters.properties.supporting_windows.type, 'integer');

  const hybrid = await tool.execute({ action: 'search', query: 'airbag calibration' }, {});
  assert.deepEqual(calls.at(-1), { query: 'airbag calibration', collection: undefined, mode: 'hybrid', limit: 20, rerank: undefined, rerank_candidates: undefined, supporting_windows: undefined });
  assert.equal(hybrid.mode, 'hybrid');
  assert.equal(hybrid.returned, 20);
  const hybridText = textOf(tool.output.render({ action: 'search' }, hybrid));
  assert.match(hybridText, /知识库混合检索（hybrid）/);
  assert.match(hybridText, /返回 20 篇/);
  assert.match(hybridText, /本地双语扩展：zh-en/);
  assert.match(hybridText, /复排候选语言均衡：中文 1 篇 \/ 英文 0 篇 \/ 其他 0 篇/);
  assert.match(hybridText, /点击定位原文：\[1\]\(<[^>]+\.md#L1>\)/);
  assert.equal(hybridText.includes('不要只写裸 [1]'), true);

  const beforeLexical = calls.length;
  const lexical = await tool.execute({ action: 'search', query: 'airbag 接触', collection: '统一检索', mode: 'lexical', context_chars: 180 }, {});
  assert.equal(calls.length, beforeLexical);
  assert.equal(lexical.results[0].path, created.path);
  assert.match(textOf(tool.output.render({ action: 'search' }, lexical)), /知识库检索/);

  const semantic = await tool.execute({ action: 'search', query: 'airbag calibration', mode: 'semantic', limit: 7, rerank: false, rerank_candidates: 12 }, {});
  assert.deepEqual(calls.at(-1), { query: 'airbag calibration', collection: undefined, mode: 'semantic', limit: 7, rerank: false, rerank_candidates: 12, supporting_windows: undefined });
  assert.equal(semantic.mode, 'semantic');

  await assert.rejects(async () => tool.execute({ action: 'search', query: 'x', mode: 'bm25' }, {}), /mode 只能是 hybrid、semantic 或 lexical/);
  const ingestDefault = await ingestTool.execute({ action: 'search', query: 'airbag calibration' }, {});
  assert.deepEqual(calls.at(-1), { query: 'airbag calibration', collection: undefined, mode: 'hybrid', limit: 20, rerank: undefined, rerank_candidates: undefined, supporting_windows: undefined });
  assert.match(textOf(ingestTool.output.render({ action: 'search' }, ingestDefault)), /知识库混合检索（hybrid）/);
  assert.match(textOf(ingestTool.output.render({ action: 'search' }, ingestDefault)), /点击定位原文：\[1\]\(<[^>]+\.md#L1>\)/);
  await ingestTool.execute({ action: 'search', query: 'airbag calibration', collection: '统一检索', mode: 'lexical', limit: 3, rerank: false }, {});
  assert.deepEqual(calls.at(-1), { query: 'airbag calibration', collection: '统一检索', mode: 'lexical', limit: 3, rerank: false, rerank_candidates: undefined, supporting_windows: undefined });
});

await check('plugin entry: injects provider, tools and policy against a temp workspace root', async () => {
  const root = tempDir('plugin');
  let injectedDependencies = null;
  let installBrowserRoutes = null;
  const ctx = {
    skills: { registerProvider(create) { this.create = create; } },
    systemPrompt: { section(section) { this.section = section; } },
    tools: { list: [], register(tool) { this.list.push(tool); } },
    inject(dependencies, callback) { injectedDependencies = dependencies; installBrowserRoutes = callback; },
  };
  plugin.apply(ctx, { root });
  assert.equal(plugin.name, 'workspace-library');
  assert.deepEqual(plugin.inject, ['tools', 'skills', 'systemPrompt']);
  // Cold start: `apply` runs before webServer is published. Registration must
  // be deferred through inject instead of silently seeing ctx.get=>undefined.
  assert.deepEqual(injectedDependencies, ['webServer']);
  assert.equal(typeof installBrowserRoutes, 'function');
  const registeredRoutes = [];
  const routeDisposers = [];
  const effectDisposers = [];
  installBrowserRoutes({
    logger: console,
    webServer: { register(route) { registeredRoutes.push(route); return () => { routeDisposers.push(route.path); }; } },
    effect(starter) { const dispose = starter(); effectDisposers.push(dispose); return dispose; },
  });
  const routePaths = registeredRoutes.map((route) => route.path);
  for (const path of ['/api/workspace-library/overview', '/api/workspace-library/runtime', '/api/workspace-library/search', '/api/workspace-library/document']) {
    assert.equal(routePaths.includes(path), true, `deferred route missing: ${path}`);
  }
  assert.equal(effectDisposers.length, 1);
  assert.equal(typeof effectDisposers[0], 'function');
  effectDisposers[0]();
  assert.equal(routeDisposers.length, registeredRoutes.length);
  assert.equal(typeof ctx.skills.create, 'function');
  assert.equal(ctx.tools.list.map((tool) => tool.name).sort().join(','), 'workspace_ingest,workspace_knowledge,workspace_skill');
  const ingestTool = ctx.tools.list.find((tool) => tool.name === 'workspace_ingest');
  assert.deepEqual(ingestTool.parameters.properties.action.enum, ['status', 'convert', 'embed', 'search']);
  assert.equal(ingestTool.parameters.required.includes('action'), true);
  assert.equal(ctx.systemPrompt.section.order, 850);
  assert.equal(ctx.systemPrompt.section.interpolate, false);
  const skillRoot = path.join(root, 'DSHSkills', 'skills');
  const knowledgeRoot = path.join(root, 'DSHKnowledge', 'knowledge');
  assert.equal(ctx.systemPrompt.section.text.includes(skillRoot), true);
  assert.equal(ctx.systemPrompt.section.text.includes(knowledgeRoot), true);
  assert.equal(fs.existsSync(skillRoot), true);
  assert.equal(fs.existsSync(knowledgeRoot), true);
  let invalidations = 0;
  const provider = ctx.skills.create({ invalidate() { invalidations++; } });
  const created = await ctx.tools.list.find((tool) => tool.name === 'workspace_skill').execute({ action: 'create', name: 'live-skill', description: 'Live skill', content: 'Live body.' }, {});
  assert.equal(created.name, 'live-skill');
  assert.equal(invalidations, 1);
  const candidates = await provider.list({});
  assert.equal(candidates.length, 1);
  assert.equal(candidates[0].name, 'live-skill');
  const definition = await provider.get(candidates[0], {});
  assert.equal(definition.content, 'Live body.');
  const kb = await ctx.tools.list.find((tool) => tool.name === 'workspace_knowledge').execute({ action: 'create', title: 'Live KB', content: 'Live knowledge body.' }, {});
  assert.equal(kb.path, '通用/Live KB.md');
  assert.equal(fs.readFileSync(path.join(knowledgeRoot, '通用', 'Live KB.md'), 'utf8').includes('Live knowledge body.'), true);
});

await check('worker environment: Python/model workers get a writable private temp directory instead of relying on ambient TEMP', () => {
  const state = tempDir('worker-env');
  const inherited = { TEMP: 'Z:\\unusable-temp', TMP: 'Z:\\unusable-temp', TMPDIR: 'Z:\\unusable-temp', KEEP_ME: 'yes' };
  const env = pythonWorkerEnv(state, { PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' }, inherited);
  const expected = path.join(state, 'tmp', 'python-workers');
  assert.equal(env.TEMP, expected);
  assert.equal(env.TMP, expected);
  assert.equal(env.TMPDIR, expected);
  assert.equal(env.KEEP_ME, 'yes');
  assert.equal(env.PYTHONUTF8, '1');
  assert.equal(fs.existsSync(expected), true);
  assert.equal(fs.statSync(expected).isDirectory(), true);
  assert.throws(() => pythonWorkerEnv(''), /stateDir/);
  const runtimeCode = fs.readFileSync(path.join(pluginDir, 'src', 'model-runtime.js'), 'utf8');
  const ingestCode = fs.readFileSync(path.join(pluginDir, 'src', 'ingest-service.js'), 'utf8');
  assert.equal(runtimeCode.includes("env: pythonWorkerEnv(this.ingest.stateDir, { PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' })"), true);
  assert.equal(ingestCode.includes("env: pythonWorkerEnv(this.stateDir, { PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' })"), true);
});

await check('knowledge browser: runtime status distinguishes ready, degraded and failed services', () => {
  const embedding = {
    model: { id: 'TestEmbed', dim: 2048, maxLength: 2048 }, backend: 'nemotron',
    provider: 'torch-cuda-bf16', indexed_provider: 'torch-cuda-bf16', ready: true,
    model_available: true, python_available: true, documents: 10, chunks: 30, vector_bytes: 100,
    reranker: { enabled: true, available: true, model_id: 'TestReranker', max_length: 4096, candidates: 20 },
  };
  const ok = runtimeFromStatus({ embedding, ocr: { enabled: true, available: true, engine: 'MinerU local' }, issues: [] });
  assert.equal(ok.status, 'ready');
  assert.equal(ok.embedding.state, 'ready');
  assert.equal(ok.embedding.available, true);
  assert.equal(ok.reranker.state, 'ready');
  assert.equal(ok.ocr.state, 'ready');
  const emptyIndex = runtimeFromStatus({ embedding: { ...embedding, ready: false }, ocr: { enabled: true, available: true } });
  assert.equal(emptyIndex.status, 'degraded');
  assert.equal(emptyIndex.embedding.state, 'unavailable');
  assert.equal(emptyIndex.embedding.available, false);
  assert.match(emptyIndex.embedding.reason, /向量索引/);
  const noModel = runtimeFromStatus({ embedding: { ...embedding, model_available: false }, ocr: { enabled: true, available: false } });
  assert.match(noModel.embedding.reason, /模型或运行环境/);
  assert.equal(noModel.ocr.state, 'unavailable');
  assert.match(noModel.ocr.reason, /MinerU/);
  const mismatch = runtimeFromStatus({ embedding: { ...embedding, indexed_provider: 'cpu' }, ocr: { enabled: true, available: true } });
  assert.equal(mismatch.embedding.state, 'unavailable');
  assert.match(mismatch.embedding.reason, /不一致/);
  const degraded = runtimeFromStatus({ embedding: { ...embedding, reranker: { enabled: true, available: false } }, ocr: { enabled: true, available: true } });
  assert.equal(degraded.status, 'degraded');
  assert.equal(degraded.reranker.state, 'unavailable');
  assert.match(degraded.reranker.reason, /重排模型或运行环境/);
  const off = runtimeFromStatus({ embedding: { ...embedding, reranker: { enabled: false, available: false } }, ocr: { enabled: false, available: false } });
  assert.equal(off.reranker.state, 'disabled');
  assert.equal(off.ocr.state, 'disabled');
  assert.equal(off.status, 'ready');
  const live = runtimeFromStatus({
    embedding: {
      ...embedding, lifecycle: { state: 'loading' },
      reranker: { ...embedding.reranker, lifecycle: { state: 'unloaded' } },
    },
    ocr: { enabled: true, available: true, engine: 'MinerU local', lifecycle: { state: 'stopping' } },
  });
  assert.equal(live.embedding.state, 'loading');
  assert.equal(live.reranker.state, 'unloaded');
  assert.equal(live.ocr.state, 'stopping');
  const failedLoad = runtimeFromStatus({
    embedding: {
      ...embedding, lifecycle: { state: 'error', error: 'CUDA insufficient memory' },
      reranker: { ...embedding.reranker, lifecycle: { state: 'stopped' } },
    },
    ocr: { enabled: true, available: true, engine: 'MinerU local', lifecycle: { state: 'stopped' } },
  });
  assert.equal(failedLoad.embedding.state, 'error');
  assert.match(failedLoad.embedding.reason, /CUDA insufficient memory/);
  assert.equal(failedLoad.reranker.state, 'unloaded');
  assert.equal(failedLoad.ocr.state, 'stopped');
  const failed = failedRuntimeStatus(new Error('probe failed'));
  assert.equal(failed.status, 'error');
  assert.equal(failed.error, 'probe failed');
  for (const key of ['embedding', 'reranker', 'ocr']) {
    assert.equal(failed[key].state, 'error');
    assert.equal(failed[key].available, false);
    assert.match(failed[key].reason, /状态检测失败：probe failed/);
  }
});

await check('knowledge browser: cached overview, excerpts, traversal guard and safe route surface', async () => {
  const root = tempDir('browser');
  const rel = '文献/01_爆炸力学与冲击波/样例文档.md';
  const state = path.join(root, 'DSHKnowledge', '.workspace-library');
  const target = path.join(root, 'DSHKnowledge', 'knowledge', ...rel.split('/'));
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.mkdirSync(path.join(state, 'embedding-nemotron'), { recursive: true });
  fs.writeFileSync(target, '# 样例文档\n\nAbstract: A short extractive preview about shock-wave propagation.\n\nBody with **Markdown** text and more detail.\n', 'utf8');
  fs.writeFileSync(path.join(root, 'DSHKnowledge', '文献分类清单.json'), JSON.stringify({
    source_root: 'D:\\文献', categories: [{ name: '01_爆炸力学与冲击波', total: 1, legacy: 1, new: 0 }],
    items: [{ rel, pages: 2, chars: 100, kind: 'legacy' }],
  }), 'utf8');
  fs.writeFileSync(path.join(state, 'import-manifest.json'), JSON.stringify({ sources: {} }), 'utf8');
  fs.writeFileSync(path.join(state, 'embedding-nemotron', 'manifest.json'), JSON.stringify({
    model: { id: 'TestEmbed', dim: 2048, maxLength: 2048 }, provider: 'test-provider', updatedAt: new Date().toISOString(), docs: { [rel]: { chunks: 3 } },
  }), 'utf8');
  let refreshed = 0;
  const browser = new KnowledgeBrowser({
    workspaceRoot: root,
    knowledge: { refresh: async () => { refreshed++; } },
    ingest: { status: async () => ({
      embedding: {
        model: { id: 'TestEmbed', dim: 2048, maxLength: 2048 }, indexed_provider: 'test-provider', ready: true,
        model_available: true, python_available: true, documents: 1, chunks: 3, vector_bytes: 24576,
        updated_at: new Date().toISOString(), reranker: { enabled: true, available: true, model_id: 'TestReranker', max_length: 4096, candidates: 20 },
      }, ocr: { available: true, engine: 'test-ocr' }, issues: [],
    }) },
  });
  const overview = await browser.overview();
  assert.equal(overview.totals.documents, 1);
  assert.equal(overview.index.indexedChunks, 3);
  assert.equal(overview.runtime.embedding.model, 'TestEmbed');
  assert.equal(overview.runtime.reranker.model, 'TestReranker');
  assert.equal(overview.runtime.status, 'ready');
  assert.equal(overview.runtime.embedding.state, 'ready');
  assert.equal(overview.runtime.reranker.state, 'ready');
  assert.equal(overview.runtime.ocr.state, 'ready');
  assert.deepEqual(overview.preferences, { view: 'card' });
  assert.equal(overview.version, JSON.parse(fs.readFileSync(path.join(pluginDir, 'package.json'), 'utf8')).version);
  assert.equal(refreshed, 0);
  assert.equal(fs.existsSync(path.join(state, 'knowledge-browser-cache.json')), true);
  const detail = await browser.document(rel);
  assert.equal(detail.title, '样例文档');
  assert.match(detail.abstract, /extractive preview/i);
  assert.equal(detail.truncated, false);
  assert.equal(detail.chars, fs.readFileSync(target, 'utf8').length);
  await assert.rejects(() => browser.document('../../outside.md'), (error) => error.status === 404);
  await assert.rejects(() => browser.openSource(rel), (error) => error.status === 409);
  await browser.overview(true);
  assert.equal(refreshed, 1);
  let routes = [];
  const dispose = registerKnowledgeBrowser({ register(route) { routes.push(route); return () => {}; } }, browser, console);
  assert.deepEqual(routes.map((route) => `${route.path}:${route.auth}`), [
    '/api/workspace-library/overview:required', '/api/workspace-library/refresh:required',
    '/api/workspace-library/runtime:required', '/api/workspace-library/leave:required',
    '/api/workspace-library/document:required', '/api/workspace-library/open:required',
    '/api/workspace-library/pick:required', '/api/workspace-library/import:required',
    '/api/workspace-library/import-status:required', '/api/workspace-library/import-current:required',
    '/api/workspace-library/auto-classification-status:required', '/api/workspace-library/auto-classification-run:required',
    '/api/workspace-library/metadata-status:required', '/api/workspace-library/metadata-run:required',
    '/api/workspace-library/metadata-save:required', '/api/workspace-library/metadata-reset:required',
    '/api/workspace-library/classification-create:required', '/api/workspace-library/classification-rename:required',
    '/api/workspace-library/classification-delete:required', '/api/workspace-library/classification-assign:required',
    '/api/workspace-library/classification-reset:required',
    '/api/workspace-library/move:required',
    '/api/workspace-library/delete:required', '/api/workspace-library/preference:required',
    '/api/workspace-library/search:required',
    '/api/workspace-library/quality:required',
    '/api/workspace-library/quality-risk:required', '/api/workspace-library/quality-pending-detail:required',
    '/api/workspace-library/quality-preview:required',
    '/api/workspace-library/quality-apply:required', '/api/workspace-library/quality-rollback:required',
    '/api/workspace-library/quality-pending-all:required',
    '/api/workspace-library/quality-status:required', '/api/workspace-library/quality-current:required',
    '/api/workspace-library/quality-pending:required',
  ]);
  const routeFor = (name) => routes.find((route) => route.path === `/api/workspace-library/${name}`);
  assert.equal(Boolean(routeFor('import-current')), true);
  const listed = await routes[0].resource(new Request('http://local/api/workspace-library/overview'));
  assert.equal(listed.status, 200);
  assert.equal(listed.headers.get('cache-control'), 'no-store');
  assert.equal((await listed.json()).runtime.embedding.model, 'TestEmbed');
  const runtimeSnapshot = await routes[2].resource(new Request('http://local/api/workspace-library/runtime'));
  assert.equal(runtimeSnapshot.status, 200);
  assert.equal((await runtimeSnapshot.json()).runtime, null);
  const callHandler = (route, method, body = '') => new Promise((resolve, reject) => {
    const req = Readable.from(body ? [Buffer.from(body)] : []);
    req.method = method;
    req.url = 'http://local/api/workspace-library/open';
    let status = 0;
    let headers = {};
    const chunks = [];
    const res = {
      writeHead(nextStatus, nextHeaders) { status = nextStatus; headers = nextHeaders; },
      end(chunk) { if (chunk) chunks.push(Buffer.from(chunk)); resolve({ status, headers, text: Buffer.concat(chunks).toString('utf8') }); },
    };
    Promise.resolve(route.handler(req, res)).catch(reject);
  });
  assert.equal(typeof routes[1].handler, 'function');
  assert.equal(typeof routes[3].handler, 'function');
  assert.equal(typeof routes[5].handler, 'function');
  for (const route of routes) assert.equal(typeof (route.handler || route.resource), 'function');
  const refreshedAgain = await callHandler(routes[1], 'POST');
  assert.equal(refreshedAgain.status, 200);
  assert.equal(refreshed, 2);
  const wrongMethod = await callHandler(routes[5], 'GET');
  assert.equal(wrongMethod.status, 405);
  assert.equal(wrongMethod.headers.allow, 'POST');
  const missingBody = await callHandler(routes[5], 'POST', 'nope');
  assert.equal(missingBody.status, 400);
  const leave = await callHandler(routes[3], 'POST');
  assert.equal(leave.status, 200);
  assert.equal((await callHandler(routes[3], 'GET')).status, 405);
  // A remounted or refreshed client can recover the in-memory task state
  // without resuming any import: idle, busy, and terminal all share one
  // read-only snapshot (the shape is also covered in the lifecycle test).
  const currentEmpty = await routeFor('import-current').resource(new Request('http://local/api/workspace-library/import-current'));
  assert.equal(currentEmpty.status, 200);
  assert.deepEqual(await currentEmpty.json(), { job: null });
  const currentWrongMethod = await routeFor('import-current').resource(new Request('http://local/api/workspace-library/import-current', { method: 'POST' }));
  assert.equal(currentWrongMethod.status, 405);
  assert.equal(currentWrongMethod.headers.get('allow'), 'GET');
  const savedView = await callHandler(routeFor('preference'), 'POST', JSON.stringify({ view: 'list' }));
  assert.equal(savedView.status, 200);
  assert.deepEqual(JSON.parse(savedView.text), { ok: true, preferences: { view: 'list' } });
  assert.equal(fs.existsSync(path.join(state, 'browser-preferences.json')), true);
  assert.equal((await browser.overview()).preferences.view, 'list');
  const savedMinimal = await callHandler(routeFor('preference'), 'POST', JSON.stringify({ view: 'minimal' }));
  assert.equal(savedMinimal.status, 200);
  assert.deepEqual(JSON.parse(savedMinimal.text), { ok: true, preferences: { view: 'minimal' } });
  assert.equal(fs.readFileSync(path.join(state, 'browser-preferences.json'), 'utf8').includes('"view": "minimal"'), true);
  assert.equal((await browser.overview()).preferences.view, 'minimal');
  const badView = await callHandler(routeFor('preference'), 'POST', JSON.stringify({ view: 'grid' }));
  assert.equal(badView.status, 400);
  assert.equal((await callHandler(routeFor('preference'), 'GET')).status, 405);
  assert.equal((await callHandler(routeFor('preference'), 'POST', 'nope')).status, 400);
  fs.writeFileSync(path.join(state, 'browser-preferences.json'), JSON.stringify({ view: 'grid' }));
  assert.deepEqual(await browser.getPreferences(), { view: 'card' }, 'unknown persisted view falls back to card');
  const semanticCalls = [];
  browser.ingest.embedding = { async search(options) {
    semanticCalls.push(options);
    return {
      action: 'searched', mode: options.mode, results: [{ path: rel, title: 'stub result', snippet: '向量命中的正文', score: 0.25 }],
      semantic_chunks: 3, semantic_candidates: 1, lexical_matches: 0, reranked: false, rerank_candidates: 0, took_ms: 7,
    };
  } };
  const ranked = await browser.search({ query: ' 示例向量问题 ', mode: 'semantic', collection: '文献', domain: 'all', format: 'all', limit: 2 });
  assert.equal(ranked.returned, 1);
  assert.equal(ranked.mode, 'semantic');
  assert.equal(ranked.results[0].id, rel);
  assert.equal(ranked.results[0].snippet, '向量命中的正文');
  // Search hits use the same accepted display title as cards and details;
  // an engine-supplied title from stale chunks cannot split one document in two.
  assert.equal(ranked.results[0].title, '样例文档');
  assert.equal(ranked.scope_documents, 1);
  assert.equal(semanticCalls.length, 1);
  assert.equal(semanticCalls[0].query, '示例向量问题');
  assert.equal(semanticCalls[0].mode, 'semantic');
  assert.equal(semanticCalls[0].limit, 2);
  assert.equal(semanticCalls[0].collection, '文献');
  assert.deepEqual([...semanticCalls[0].allowed_paths], [rel]);
  const routeRanked = await callHandler(routeFor('search'), 'POST', JSON.stringify({ query: '示例向量问题', mode: 'hybrid', limit: 1 }));
  assert.equal(routeRanked.status, 200);
  assert.equal(JSON.parse(routeRanked.text).returned, 1);
  assert.equal((await callHandler(routeFor('search'), 'GET')).status, 405);
  assert.equal((await callHandler(routeFor('search'), 'POST', JSON.stringify({ query: '示例', mode: 'rag' }))).status, 400);
  assert.equal((await callHandler(routeFor('search'), 'POST', JSON.stringify({ query: '示例', limit: 21 }))).status, 400);
  const noScope = await browser.search({ query: '示例', mode: 'hybrid', collection: '不存在的集合' });
  assert.equal(noScope.returned, 0);
  assert.match(noScope.warning, /当前筛选范围内没有/);
  assert.equal(semanticCalls.length, 2);
  assert.equal(typeof dispose, 'function');
  dispose();
});

await check('document manager: move keeps provenance and catalog; delete preserves the original source', async () => {
  const root = tempDir('manage');
  const kbroot = path.join(root, 'DSHKnowledge', 'knowledge');
  const state = path.join(root, 'DSHKnowledge', '.workspace-library');
  const rel = '文献/01_爆炸力学与冲击波/paper-a.md';
  const original = '# Paper A\n\n> - 知识集合：文献\n\nBody.\n';
  const originalAbs = path.join(kbroot, ...rel.split('/'));
  const catalogFile = path.join(root, 'DSHKnowledge', '文献分类清单.json');
  const manifestFile = path.join(state, 'import-manifest.json');
  fs.mkdirSync(path.dirname(originalAbs), { recursive: true });
  fs.mkdirSync(state, { recursive: true });
  fs.writeFileSync(originalAbs, original, 'utf8');
  fs.writeFileSync(path.join(root, 'source-a.pdf'), 'source sentinel');
  fs.writeFileSync(catalogFile, JSON.stringify({
    categories: [{ key: 'explosion', name: '01_爆炸力学与冲击波', new: 1, legacy: 0, total: 1 }],
    items: [{ rel, title: 'Paper A', label_name: '01_爆炸力学与冲击波', kind: 'imported' }],
    total_documents: 1, new_documents: 1, legacy_documents: 0,
  }), 'utf8');
  fs.writeFileSync(manifestFile, JSON.stringify({
    sources: {
      s1: { sourcePath: path.join(root, 'source-a.pdf'), docRel: rel, outputSha256: 'old' },
      s2: { sourcePath: path.join(root, 'duplicate.pdf'), duplicate_of: rel },
    },
    issues: { i1: { docRel: rel, message: 'old warning' } },
  }), 'utf8');
  const knowledge = new KnowledgeLibrary(kbroot);
  const embedCalls = [];
  const forgotten = [];
  const ingest = {
    stateDir: state,
    embedding: {
      async embed(options) { embedCalls.push(options); return { documents_embedded: 1, chunks_embedded: 2 }; },
      async forget(id) { forgotten.push(id); return { removed: true }; },
    },
  };
  const manager = new DocumentManager({ workspaceRoot: root, knowledge, ingest });

  const moved = await manager.move(rel, 'DYNA');
  assert.equal(moved.ok, true);
  assert.equal(moved.id, 'DYNA/paper-a.md');
  assert.equal(moved.index.updated, true);
  assert.equal(fs.existsSync(originalAbs), false);
  assert.equal(fs.readFileSync(path.join(kbroot, 'DYNA', 'paper-a.md'), 'utf8').includes('> - 知识集合：DYNA'), true);
  assert.deepEqual(embedCalls[0], { collection: 'DYNA', path: 'DYNA/paper-a.md', limit: 5000 });
  let manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
  assert.equal(manifest.sources.s1.docRel, 'DYNA/paper-a.md');
  assert.match(manifest.sources.s1.outputSha256, /^[0-9a-f]{64}$/);
  assert.equal(manifest.sources.s2.duplicate_of, 'DYNA/paper-a.md');
  assert.equal(manifest.issues.i1.docRel, 'DYNA/paper-a.md');
  let catalog = JSON.parse(fs.readFileSync(catalogFile, 'utf8'));
  assert.equal(catalog.items[0].rel, 'DYNA/paper-a.md');
  assert.equal(catalog.total_documents, 0);

  // Moving into a populated name must fail without deleting or overwriting either file.
  fs.writeFileSync(originalAbs, 'occupant');
  await assert.rejects(() => manager.move('DYNA/paper-a.md', '文献'), (error) => error.status === 409);
  assert.equal(fs.existsSync(path.join(kbroot, 'DYNA', 'paper-a.md')), true);
  assert.equal(fs.readFileSync(originalAbs, 'utf8'), 'occupant');
  fs.rmSync(originalAbs, { force: true });

  const back = await manager.move('DYNA/paper-a.md', '文献');
  assert.equal(back.id, rel);
  assert.equal(embedCalls[1].collection, '文献');
  assert.equal(embedCalls[1].path, rel);
  assert.equal(fs.readFileSync(originalAbs, 'utf8'), original);
  manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
  assert.equal(manifest.sources.s1.docRel, rel);

  const deleted = await manager.remove(rel);
  assert.equal(deleted.ok, true);
  assert.equal(deleted.originalPreserved, true);
  assert.equal(fs.existsSync(originalAbs), false);
  assert.equal(fs.existsSync(path.join(root, 'source-a.pdf')), true);
  assert.deepEqual(forgotten, [rel]);
  assert.equal(knowledge.docs.has(rel), false);
  manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
  assert.deepEqual(manifest.sources, {});
  assert.deepEqual(manifest.issues, {});
  catalog = JSON.parse(fs.readFileSync(catalogFile, 'utf8'));
  assert.equal(catalog.items.length, 0);
  assert.equal(catalog.total_documents, 0);
  await assert.rejects(() => manager.remove(rel), (error) => error.status === 404);
});

await check('embedding index: forget compacts surviving vectors and updates offsets deterministically', async () => {
  const root = tempDir('forget');
  const dir = path.join(root, 'embedding');
  fs.mkdirSync(dir, { recursive: true });
  const vector = (values) => Buffer.from(new Float32Array(values).buffer);
  fs.writeFileSync(path.join(dir, 'vectors.f32'), Buffer.concat([vector([1, 2]), vector([3, 4])]));
  fs.writeFileSync(path.join(dir, 'chunks.json'), JSON.stringify([
    { path: 'A/a.md', title: 'A', collection: 'A', startLine: 1, endLine: 1, text: 'a', offset: 0, index: 0 },
    { path: 'B/b.md', title: 'B', collection: 'B', startLine: 1, endLine: 1, text: 'b', offset: 1, index: 0 },
  ]));
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({
    version: 1, model: { id: 'Tiny', dim: 2, maxLength: 2 }, provider: 'test', nextOffset: 2,
    docs: { 'A/a.md': { chunks: 1 }, 'B/b.md': { chunks: 1 } },
  }));
  const index = new EmbeddingIndex({}, { dir, dim: 2, modelId: 'Tiny', maxLength: 2, provider: 'test', embedTexts: async () => Buffer.alloc(0) });
  const result = await index.forget('A/a.md');
  assert.deepEqual({ removed: result.removed, chunks_removed: result.chunks_removed, total_chunks: result.total_chunks }, { removed: true, chunks_removed: 1, total_chunks: 1 });
  const chunks = JSON.parse(fs.readFileSync(path.join(dir, 'chunks.json'), 'utf8'));
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
  assert.equal(chunks.length, 1);
  assert.equal(chunks[0].path, 'B/b.md');
  assert.equal(chunks[0].offset, 0);
  assert.equal(manifest.nextOffset, 1);
  assert.deepEqual(Object.keys(manifest.docs), ['B/b.md']);
  const rawVectors = fs.readFileSync(path.join(dir, 'vectors.f32'));
  const floats = [...new Float32Array(rawVectors.buffer, rawVectors.byteOffset, rawVectors.byteLength / 4)];
  assert.deepEqual(floats, [3, 4]);
  assert.equal((await index.forget('missing.md')).removed, false);
});

await check('bilingual query expansion: domain terms work both ways, unknown queries are unchanged', () => {
  const zh = expandQuery('活性破片毁伤机理');
  assert.equal(zh.direction, 'zh-en');
  assert.match(zh.text, /reactive fragment/);
  assert.match(zh.text, /damage mechanism/);
  assert.deepEqual(zh.matched, ['活性破片', '毁伤机理']);
  const en = expandQuery('Reactive fragment warhead damage mechanism research progress');
  assert.equal(en.direction, 'en-zh');
  for (const word of ['活性破片战斗部', '毁伤机理', '研究进展']) assert.equal(en.text.includes(word), true);
  assert.equal(expandQuery('unlistedwordunlistedword'), null);
  assert.equal(expandQuery('   '), null);
  const mixed = expandQuery('活性破片 LS-DYNA 仿真');
  assert.equal(mixed.direction, 'zh-en');
  assert.match(mixed.text, /reactive fragment/);
  assert.match(mixed.text, /LS-DYNA/);
  const pool = [
    ...Array.from({ length: 20 }, (_, i) => ({ path: `zh${i}.md`, title: `中文文献 ${i}` })),
    ...Array.from({ length: 5 }, (_, i) => ({ path: `en${i}.md`, title: `English paper ${i}` })),
  ];
  const picked = selectBalancedShortlist(pool, 10);
  assert.equal(picked.length, 10);
  assert.equal(new Set(picked).size, 10);
  assert.equal(picked.filter((item) => /English/.test(item.title)).length, 5);
  assert.equal(picked.filter((item) => /中文/.test(item.title)).length, 5);
});

await check('embedding index: bilingual expansion mixes languages and rerank results are unique', async () => {
  const root = tempDir('bilingual-search');
  const kbroot = path.join(root, 'DSHKnowledge', 'knowledge');
  fs.mkdirSync(path.join(kbroot, '文献'), { recursive: true });
  const dir = path.join(root, 'embedding');
  fs.mkdirSync(dir, { recursive: true });
  const rows = [];
  for (let i = 0; i < 40; i++) {
    const rel = `文献/zh${String(i).padStart(2, '0')}.md`;
    rows.push({ rel, title: `活性破片毁伤响应 ${i}`, raw: `# 活性破片毁伤响应 ${i}\n\n活性破片侵彻与毁伤响应正文。\n`, vector: [1, 0.95] });
  }
  for (let i = 0; i < 5; i++) {
    const rel = `文献/en${String(i).padStart(2, '0')}.md`;
    rows.push({ rel, title: `Reactive fragment damage response ${i}`, raw: `# Reactive fragment damage response ${i}\n\nReactive fragment penetration and damage response.\n`, vector: [0.05, 1] });
  }
  for (const row of rows) fs.writeFileSync(path.join(kbroot, ...row.rel.split('/')), row.raw, 'utf8');
  const knowledge = new KnowledgeLibrary(kbroot);
  await knowledge.refresh();
  const digest = (value) => createHash('sha256').update(value, 'utf8').digest('hex');
  fs.writeFileSync(path.join(dir, 'chunks.json'), JSON.stringify(rows.map((row, offset) => ({
    path: row.rel, title: row.title, collection: '文献', startLine: 1, endLine: 3, text: row.raw, offset, index: 0,
  }))));
  fs.writeFileSync(path.join(dir, 'vectors.f32'), Buffer.concat(rows.map((row) => Buffer.from(new Float32Array(row.vector).buffer))));
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({
    version: 1, model: { id: 'Tiny', dim: 2, maxLength: 2 }, provider: 'test', nextOffset: rows.length,
    docs: Object.fromEntries(rows.map((row) => [row.rel, { chunks: 1, sha256: digest(row.raw) }])),
  }));
  const seenQueries = [];
  const index = new EmbeddingIndex(knowledge, {
    dir, dim: 2, modelId: 'Tiny', maxLength: 2, provider: 'test', rerankCandidates: 10,
    embedTexts: async (items) => {
      seenQueries.push(items);
      return items.length === 1
        ? Buffer.from(new Float32Array([1, 0]).buffer)
        : Buffer.concat([Buffer.from(new Float32Array([1, 0]).buffer), Buffer.from(new Float32Array([0, 1]).buffer)]);
    },
    formatQuery: (query) => query,
    rerank: async (query, documents) => {
      assert.equal(query, '活性破片毁伤机理');
      assert.equal(documents.length, 10);
      assert.equal(documents.filter((item) => /^Reactive fragment/.test(item.text)).length, 5);
      return documents.map((item) => ({ id: item.id, logit: -Number(item.id), prob: 1 / (1 + Number(item.id)), truncated: false }));
    },
  });
  const result = await index.search({ query: '活性破片毁伤机理', mode: 'semantic', limit: 10 });
  assert.equal(seenQueries.length, 1);
  assert.equal(seenQueries[0].length, 2);
  assert.equal(seenQueries[0][0].text, '活性破片毁伤机理');
  assert.match(seenQueries[0][1].text, /reactive fragment/);
  assert.equal(result.query_expansion.direction, 'zh-en');
  assert.equal(result.language_balance.languages.zh, 5);
  assert.equal(result.language_balance.languages.en, 5);
  assert.equal(result.language_balance.quota, 5);
  assert.equal(result.reranked, true);
  assert.equal(result.results.length, 10);
  assert.equal(new Set(result.results.map((hit) => hit.path)).size, 10);
  assert.equal(result.results.filter((hit) => hit.title.startsWith('Reactive')).length, 5);
  assert.equal(result.results.every((hit) => hit.retrieval_sources.includes('semantic:original') || hit.retrieval_sources.includes('semantic:expanded')), true);
  const disabled = await index.search({ query: '活性破片毁伤机理', mode: 'semantic', rerank: false, expand_query: false, language_balance: false });
  assert.equal(disabled.query_expansion, undefined);
  assert.equal(disabled.language_balance, undefined);
});

await check('embedding index: default rerank window protects strong dual-retrieval candidates with RRF prior', async () => {
  const root = tempDir('rerank-fusion');
  const kbroot = path.join(root, 'DSHKnowledge', 'knowledge');
  fs.mkdirSync(path.join(kbroot, '文献'), { recursive: true });
  const dir = path.join(root, 'embedding');
  fs.mkdirSync(dir, { recursive: true });
  const digest = (value) => createHash('sha256').update(value, 'utf8').digest('hex');
  const rawA = '# Alpha 活性破片\n\n活性破片 活性破片 冲击 响应 正文记录甲。\n';
  const rawB = '# Beta 一般记录\n\n一般 普通 背景 记录 正文乙。\n';
  fs.writeFileSync(path.join(kbroot, '文献', 'alpha.md'), rawA, 'utf8');
  fs.writeFileSync(path.join(kbroot, '文献', 'beta.md'), rawB, 'utf8');
  const knowledge = new KnowledgeLibrary(kbroot);
  await knowledge.refresh();
  fs.writeFileSync(path.join(dir, 'chunks.json'), JSON.stringify([
    { path: '文献/alpha.md', title: 'Alpha 活性破片', collection: '文献', startLine: 1, endLine: 3, text: rawA, offset: 0, index: 0 },
    { path: '文献/beta.md', title: 'Beta 一般记录', collection: '文献', startLine: 1, endLine: 3, text: rawB, offset: 1, index: 0 },
  ]));
  fs.writeFileSync(path.join(dir, 'vectors.f32'), Buffer.concat([
    Buffer.from(new Float32Array([1, 0]).buffer),
    Buffer.from(new Float32Array([0.8, 0.6]).buffer),
  ]));
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({
    version: 1, model: { id: 'Tiny', dim: 2, maxLength: 2 }, provider: 'test', nextOffset: 2,
    docs: {
      '文献/alpha.md': { chunks: 1, sha256: digest(rawA) },
      '文献/beta.md': { chunks: 1, sha256: digest(rawB) },
    },
  }));
  const options = {
    dir, dim: 2, modelId: 'Tiny', maxLength: 2, provider: 'test',
    embedTexts: async () => Buffer.from(new Float32Array([1, 0]).buffer),
    formatQuery: (query) => query,
    rerank: async (query, documents) => documents.map((item) => ({
      id: item.id,
      // Beta has a slightly higher cross-encoder logit. Alpha is the only
      // lexical hit and is also the closest vector, so its RRF prior should win.
      logit: item.text.includes('Beta') ? 5.2 : 5.0,
      prob: item.text.includes('Beta') ? 0.9 : 0.8,
      truncated: false,
    })),
  };
  const index = new EmbeddingIndex(knowledge, options);
  assert.equal(index.rerankCandidates, 50);
  assert.equal(index.rerankRrfWeight, 30);
  const searchOptions = {
    query: '活性破片', mode: 'hybrid', rerank: true, limit: 5,
    expand_query: false, language_balance: false,
  };
  const blended = await index.search(searchOptions);
  assert.equal(blended.reranked, true);
  assert.equal(blended.rerank_candidates, 2);
  assert.deepEqual(blended.results.map((hit) => hit.path), ['文献/alpha.md', '文献/beta.md']);
  assert.equal(blended.results[0].rerank_logit, 5);
  assert.equal(blended.results[1].rerank_logit, 5.2);
  const pureLogit = await new EmbeddingIndex(knowledge, { ...options, rerankRrfWeight: 0 }).search(searchOptions);
  assert.deepEqual(pureLogit.results.map((hit) => hit.path), ['文献/beta.md', '文献/alpha.md']);

  // The shared service defaults to the full supported reranker window and
  // propagates the fixed RRF prior to its index. Bad overrides fail loudly.
  const service = new IngestService(knowledge, { workspaceRoot: root, packageDir: pluginDir });
  assert.equal(service.rerankCandidates, 50);
  assert.equal(service.embedding.rerankCandidates, 50);
  assert.equal(service.embedding.rerankRrfWeight, 30);
  assert.throws(() => new IngestService(knowledge, {
    workspaceRoot: root, packageDir: pluginDir, reranker: { rrfWeight: -1 },
  }), /rrfWeight/);
});

await check('embedding index: semantic and hybrid search respect allowed scope and warn on degraded modes', async () => {
  const root = tempDir('semantic-search');
  const kbroot = path.join(root, 'DSHKnowledge', 'knowledge');
  fs.mkdirSync(path.join(kbroot, '文献'), { recursive: true });
  fs.mkdirSync(path.join(kbroot, 'DYNA'), { recursive: true });
  const rawByPath = {
    '文献/a.md': '# 冲击波响应 Alpha\n\nGranite shock response research alpha.\n',
    '文献/b.md': '# 爆炸响应 Beta\n\nGranite shock response research beta.\n',
    'DYNA/c.md': '# 结构响应 Gamma\n\nGranite shock response research gamma.\n',
  };
  for (const [rel, raw] of Object.entries(rawByPath)) fs.writeFileSync(path.join(kbroot, ...rel.split('/')), raw, 'utf8');
  const knowledge = new KnowledgeLibrary(kbroot);
  await knowledge.refresh();
  const unscopedLexical = await knowledge.search({ query: 'granite', limit: 10 });
  assert.equal(unscopedLexical.total_matches, 3);
  const allowedA = new Set(['文献/a.md']);
  const scopedLexical = await knowledge.search({ query: 'granite', limit: 10, allowed_paths: allowedA });
  assert.deepEqual(scopedLexical.results.map((hit) => hit.path), ['文献/a.md']);
  assert.equal(scopedLexical.total_matches, 1);
  await assert.rejects(() => knowledge.search({ query: 'granite', allowed_paths: ['文献/a.md'] }), /allowed_paths 必须是 Set/);

  const dir = path.join(root, 'embedding');
  fs.mkdirSync(dir, { recursive: true });
  const digest = (value) => createHash('sha256').update(value, 'utf8').digest('hex');
  const rows = [
    ['文献/a.md', '冲击波响应 Alpha', '文献', [1, 0]],
    ['文献/b.md', '爆炸响应 Beta', '文献', [0.8, 0.6]],
    ['DYNA/c.md', '结构响应 Gamma', 'DYNA', [0, 1]],
  ];
  const chunks = rows.map(([rel, title, collection, vector], offset) => ({
    path: rel, title, collection, startLine: 1, endLine: 3, text: rawByPath[rel], offset, index: 0,
  }));
  fs.writeFileSync(path.join(dir, 'chunks.json'), JSON.stringify(chunks));
  fs.writeFileSync(path.join(dir, 'vectors.f32'), Buffer.concat(rows.map(([, , , vector]) => Buffer.from(new Float32Array(vector).buffer))));
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({
    version: 1, model: { id: 'Tiny', dim: 2, maxLength: 2 }, provider: 'test', nextOffset: rows.length,
    docs: Object.fromEntries(rows.map(([rel]) => [rel, { chunks: 1, sha256: digest(rawByPath[rel]) }])),
  }));
  const embedTexts = async (items) => {
    assert.deepEqual(items, [{ id: 'query', text: 'granite shock' }]);
    return Buffer.from(new Float32Array([1, 0]).buffer);
  };
  const makeIndex = (provider = 'test') => new EmbeddingIndex(knowledge, {
    dir, dim: 2, modelId: 'Tiny', maxLength: 2, provider, embedTexts, formatQuery: (query) => query, rerank: null,
  });
  const index = makeIndex();
  const semantic = await index.search({ query: 'granite shock', mode: 'semantic', limit: 10 });
  assert.equal(semantic.mode, 'semantic');
  assert.equal(semantic.semantic_chunks, 3);
  assert.deepEqual(semantic.results.map((hit) => hit.path), ['文献/a.md', '文献/b.md', 'DYNA/c.md']);
  assert.equal(semantic.results[0].semantic_rank, 1);
  assert.equal(typeof semantic.results[0].score, 'number');
  assert.equal(semantic.requested_mode, 'semantic');
  assert.equal(semantic.degraded, false);
  const ev = semantic.results[0].evidence;
  assert.equal(ev.schema, 'workspace-evidence-v1');
  assert.match(ev.document_id, /^whl-doc:[0-9a-f]{64}$/);
  assert.equal(ev.path, '文献/a.md');
  assert.equal(ev.start_line, 1);
  assert.equal(ev.end_line, 3);
  assert.equal(ev.text, rawByPath['文献/a.md']);
  assert.equal(ev.source_sha256, digest(rawByPath['文献/a.md']));
  assert.equal(ev.chunk_sha256, digest(ev.text));
  assert.equal(ev.truncated, false);
  const scopedSemantic = await index.search({ query: 'granite shock', mode: 'semantic', limit: 10, allowed_paths: new Set(['DYNA/c.md']) });
  assert.equal(scopedSemantic.semantic_chunks, 1);
  assert.deepEqual(scopedSemantic.results.map((hit) => hit.path), ['DYNA/c.md']);
  const scopedHybrid = await index.search({ query: 'granite shock', mode: 'hybrid', limit: 2, allowed_paths: new Set(['DYNA/c.md']) });
  assert.equal(scopedHybrid.mode, 'hybrid');
  assert.deepEqual(scopedHybrid.results.map((hit) => hit.path), ['DYNA/c.md']);
  const lexical = await index.search({ query: 'granite shock', mode: 'lexical', limit: 2, allowed_paths: allowedA });
  assert.equal(lexical.mode, 'lexical');
  assert.deepEqual(lexical.results.map((hit) => hit.path), ['文献/a.md']);
  const mismatch = await makeIndex('other-provider').search({ query: 'granite shock', mode: 'hybrid', limit: 1 });
  assert.equal(mismatch.mode, 'lexical-fallback');
  assert.match(mismatch.warning, /不同后端|重建/);
  assert.equal(mismatch.results.length, 1);
  const semanticMismatch = await makeIndex('other-provider').search({ query: 'granite shock', mode: 'semantic', limit: 1 });
  assert.equal(semanticMismatch.returned, 0);
  assert.match(semanticMismatch.warning, /不同后端|重建/);
  // A workspace with no vector sidecar at all still returns keyword evidence:
  // snapshots are derived in memory from the Markdown, without writing an index.
  const noIndex = new EmbeddingIndex(knowledge, {
    dir: path.join(root, 'missing-index'), dim: 2, modelId: 'Tiny', maxLength: 2, provider: 'test',
    embedTexts: async () => { throw new Error('must not call the embedding worker when the index is missing'); },
    formatQuery: (query) => query, rerank: null,
  });
  const fallback = await noIndex.search({ query: 'granite', mode: 'hybrid', limit: 2 });
  assert.equal(fallback.mode, 'lexical-fallback');
  assert.equal(fallback.degraded, true);
  assert.equal(fallback.results.length, 2);
  assert.equal(fallback.results.every((hit) => hit.evidence?.schema === 'workspace-evidence-v1' && hit.evidence.chunk_sha256 === digest(hit.evidence.text) && hit.evidence.source_sha256 === digest(rawByPath[hit.path]) && Array.isArray(hit.evidence_context)), true);
  assert.equal(fs.existsSync(path.join(root, 'missing-index', 'manifest.json')), false);
});

await check('evidence context: adjacent same-document chunks are verifiable snapshots on lexical and semantic results', async () => {
  const root = tempDir('evidence-context');
  const kbroot = path.join(root, 'DSHKnowledge', 'knowledge');
  fs.mkdirSync(path.join(kbroot, '文献'), { recursive: true });
  const rel = '文献/context.md';
  const raw = '# 冲击证据\n\nALPHA 起始段\n\nBETA 中间段\n\nGAMMA 末段\n';
  fs.writeFileSync(path.join(kbroot, ...rel.split('/')), raw, 'utf8');
  const knowledge = new KnowledgeLibrary(kbroot);
  await knowledge.refresh();
  const digest = (value) => createHash('sha256').update(value, 'utf8').digest('hex');
  const dir = path.join(root, 'embedding');
  fs.mkdirSync(dir, { recursive: true });
  const texts = ['# 冲击证据\n\nALPHA 起始段', 'BETA 中间段', 'GAMMA 末段'];
  const vectors = [[0.4, 0.1], [1, 0], [0.1, 0.9]];
  const chunks = texts.map((text, index) => ({
    path: rel, title: '冲击证据', collection: '文献', startLine: [1, 5, 7][index], endLine: [3, 5, 7][index],
    text, offset: index, index,
  }));
  fs.writeFileSync(path.join(dir, 'chunks.json'), JSON.stringify(chunks));
  fs.writeFileSync(path.join(dir, 'vectors.f32'), Buffer.concat(vectors.map((vector) => Buffer.from(new Float32Array(vector).buffer))));
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({
    version: 1, model: { id: 'Tiny', dim: 2, maxLength: 2 }, provider: 'test', nextOffset: 3,
    docs: { [rel]: { chunks: 3, sha256: digest(raw) } },
  }));
  const index = new EmbeddingIndex(knowledge, {
    dir, dim: 2, modelId: 'Tiny', maxLength: 2, provider: 'test', rerank: null,
    embedTexts: async () => Buffer.from(new Float32Array([1, 0]).buffer),
    formatQuery: (query) => query,
  });
  const semantic = await index.search({ query: 'BETA', mode: 'semantic', limit: 3, expand_query: false });
  const hit = semantic.results[0];
  assert.equal(hit.evidence.chunk_index, 1);
  assert.equal(hit.evidence.text, texts[1]);
  assert.equal(hit.evidence.chunk_sha256, digest(texts[1]));
  assert.equal(hit.evidence.source_sha256, digest(raw));
  assert.deepEqual(hit.evidence_context.map((item) => item.chunk_index), [0, 2]);
  assert.deepEqual(hit.evidence_context.map((item) => item.text), [texts[0], texts[2]]);
  for (const snapshot of hit.evidence_context) {
    assert.equal(snapshot.schema, 'workspace-evidence-v1');
    assert.equal(snapshot.path, rel);
    assert.equal(snapshot.source_sha256, digest(raw));
    assert.equal(snapshot.chunk_sha256, digest(snapshot.text));
    assert.equal(snapshot.truncated, false);
  }
  const lexical = await index.search({ query: 'GAMMA', mode: 'lexical', limit: 3 });
  assert.equal(lexical.results[0].evidence.path, rel);
  const primary = lexical.results.find((item) => item.evidence.chunk_index === 2);
  assert.ok(primary, 'the final chunk should carry lexical evidence');
  assert.deepEqual(primary.evidence_context.map((item) => item.chunk_index), [1]);
  const hybrid = await index.search({ query: 'GAMMA', mode: 'hybrid', limit: 3, expand_query: false });
  assert.equal(hybrid.results.every((item) => item.evidence?.schema === 'workspace-evidence-v1'), true);
  assert.equal(hybrid.results.every((item) => Array.isArray(item.evidence_context)), true);
});

await check('evidence provenance: unindexed and stale documents use current text; old snapshots stay updated', async () => {
  const { verifyEvidenceSnapshot } = await import(pathToFileURL(path.join(pluginDir, 'src', 'evidence-version.js')).href);
  const root = tempDir('evidence-provenance');
  const kbroot = path.join(root, 'DSHKnowledge', 'knowledge');
  fs.mkdirSync(path.join(kbroot, '文献'), { recursive: true });
  const rel = '文献/orchard.md';
  const oldRaw = '# Orchard\n\napple harvest notes\n';
  const newRaw = '# Blueberry garden\n\nblueberry harvest notes\n';
  const digest = (value) => createHash('sha256').update(value, 'utf8').digest('hex');
  const profile = { algorithm: 'line-window', version: 1, maxChars: 900, overlap: 120 };
  fs.writeFileSync(path.join(kbroot, ...rel.split('/')), oldRaw, 'utf8');
  const knowledge = new KnowledgeLibrary(kbroot);
  await knowledge.refresh();
  const dir = path.join(root, 'embedding');
  fs.mkdirSync(dir, { recursive: true });
  const oldChunks = chunkMarkdown(oldRaw).map((chunk, offset) => ({
    ...chunk, path: rel, title: 'Orchard', collection: '文献', offset,
  }));
  fs.writeFileSync(path.join(dir, 'chunks.json'), JSON.stringify(oldChunks));
  fs.writeFileSync(path.join(dir, 'vectors.f32'), Buffer.concat(oldChunks.map(() => Buffer.from(new Float32Array([1, 0]).buffer))));
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({
    version: 1, model: { id: 'Tiny', dim: 2, maxLength: 2 }, provider: 'test', nextOffset: oldChunks.length,
    docs: { [rel]: { chunks: oldChunks.length, sha256: digest(oldRaw), maxChars: 900 } },
  }));
  const options = {
    dir, dim: 2, modelId: 'Tiny', maxLength: 2, provider: 'test', rerank: null,
    embedTexts: async (items) => Buffer.concat(items.map(() => Buffer.from(new Float32Array([1, 0]).buffer))),
    formatQuery: (query) => query,
  };
  const index = new EmbeddingIndex(knowledge, options);

  const oldHit = (await index.search({ query: 'apple', mode: 'lexical', limit: 3 })).results.find((hit) => hit.path === rel);
  assert.deepEqual(oldHit.evidence.chunking, profile);
  assert.equal(oldHit.evidence.chunk_source, 'index');
  assert.equal(oldHit.evidence.text, oldChunks[0].text);
  const oldEvidence = oldHit.evidence;
  assert.equal(verifyEvidenceSnapshot(oldEvidence, knowledge.docs, oldChunks).status, 'unchanged');

  // A document that was never indexed must still round-trip: both lexical
  // search and hybrid lexical fallback derive and label chunks from memory.
  const unindexedRel = '文献/unindexed.md';
  const unindexedRaw = '# Fresh\n\nzephyr unindexed note\n';
  fs.writeFileSync(path.join(kbroot, ...unindexedRel.split('/')), unindexedRaw, 'utf8');
  await knowledge.refresh();
  const noIndex = new EmbeddingIndex(knowledge, {
    ...options, dir: path.join(root, 'no-index'),
    embedTexts: async () => { throw new Error('no model should be needed for lexical fallback'); },
  });
  const unindexedLexical = (await index.search({ query: 'zephyr', mode: 'lexical', limit: 3 }))
    .results.find((hit) => hit.path === unindexedRel);
  assert.equal(unindexedLexical.evidence.chunk_source, 'current');
  assert.deepEqual(unindexedLexical.evidence.chunking, profile);
  assert.match(unindexedLexical.evidence.text, /zephyr unindexed note/);
  assert.equal(verifyEvidenceSnapshot(unindexedLexical.evidence, knowledge.docs, oldChunks).status, 'unchanged');
  const unindexedFallback = await noIndex.search({ query: 'zephyr', mode: 'hybrid', limit: 3, expand_query: false });
  assert.equal(unindexedFallback.mode, 'lexical-fallback');
  const fallbackHit = unindexedFallback.results.find((hit) => hit.path === unindexedRel);
  assert.equal(fallbackHit.evidence.chunk_source, 'current');
  assert.equal(verifyEvidenceSnapshot(fallbackHit.evidence, knowledge.docs, []).status, 'unchanged');

  // Rewrite the embedded document without re-embedding. Persisted chunks and
  // the manifest still describe the old text, but search evidence must never
  // use them as the current source.
  fs.writeFileSync(path.join(kbroot, ...rel.split('/')), newRaw, 'utf8');
  await knowledge.refresh();
  const newHit = (await index.search({ query: 'blueberry', mode: 'lexical', limit: 3 })).results.find((hit) => hit.path === rel);
  assert.equal(newHit.evidence.chunk_source, 'current');
  assert.deepEqual(newHit.evidence.chunking, profile);
  assert.match(newHit.evidence.text, /blueberry harvest notes/);
  assert.doesNotMatch(newHit.evidence.text, /apple harvest/);
  assert.equal(newHit.evidence.source_sha256, digest(newRaw));
  assert.equal(verifyEvidenceSnapshot(oldEvidence, knowledge.docs, oldChunks).status, 'updated');
  assert.equal(verifyEvidenceSnapshot(newHit.evidence, knowledge.docs, oldChunks).status, 'unchanged');
  const hybridFallback = await index.search({ query: 'blueberry', mode: 'hybrid', limit: 3, expand_query: false });
  assert.equal(hybridFallback.mode, 'lexical-fallback');
  const hybridHit = hybridFallback.results.find((hit) => hit.path === rel);
  assert.equal(hybridHit.evidence.text, newHit.evidence.text);
  assert.equal(verifyEvidenceSnapshot(hybridHit.evidence, knowledge.docs, oldChunks).status, 'unchanged');
  // The vector sidecar is read-only during search; the stale entries remain
  // untouched until an explicit embed replaces them.
  assert.match(fs.readFileSync(path.join(dir, 'chunks.json'), 'utf8'), /apple harvest notes/);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')).docs[rel].sha256, digest(oldRaw));
});

await check('embedding index: records chunking provenance and re-embeds when profile or overlap changes', async () => {
  const { verifyEvidenceSnapshot } = await import(pathToFileURL(path.join(pluginDir, 'src', 'evidence-version.js')).href);
  const root = tempDir('chunking-provenance');
  const kbroot = path.join(root, 'DSHKnowledge', 'knowledge');
  fs.mkdirSync(path.join(kbroot, '文献'), { recursive: true });
  const rel = '文献/chunking.md';
  const raw = '# Chunking\n\n' + 'chunk provenance paragraph. '.repeat(45);
  fs.writeFileSync(path.join(kbroot, ...rel.split('/')), raw, 'utf8');
  const knowledge = new KnowledgeLibrary(kbroot);
  await knowledge.refresh();
  const dir = path.join(root, 'embedding');
  let embedCalls = 0;
  const make = (extra = {}) => new EmbeddingIndex(knowledge, {
    dir, dim: 2, modelId: 'Tiny', maxLength: 2, provider: 'test', rerank: null,
    embedTexts: async (items) => {
      embedCalls++;
      return Buffer.concat(items.map(() => Buffer.from(new Float32Array([1, 0]).buffer)));
    },
    formatQuery: (query) => query,
    ...extra,
  });
  const readManifest = () => JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
  const first = await make().embed();
  assert.equal(first.documents_embedded, 1);
  assert.deepEqual(readManifest().docs[rel].chunking, { algorithm: 'line-window', version: 1, maxChars: 900, overlap: 120 });
  assert.equal(embedCalls, 1);
  const skipped = await make().embed();
  assert.equal(skipped.documents_embedded, 0);
  assert.equal(skipped.documents_unchanged, 1);
  assert.equal(embedCalls, 1);
  const indexed = await make().search({ query: 'provenance', mode: 'semantic', limit: 1, expand_query: false });
  assert.equal(indexed.results[0].evidence.chunk_source, 'index');
  assert.deepEqual(indexed.results[0].evidence.chunking, readManifest().docs[rel].chunking);
  assert.equal(verifyEvidenceSnapshot(indexed.results[0].evidence, knowledge.docs, []).status, 'unchanged');
  // Count only ingestion embeddings: the semantic query legitimately adds one.
  const callsAfterSearch = embedCalls;
  assert.equal(callsAfterSearch, 2);
  // A pre-provenance manifest (v2.1.0 shape) is accepted only through the
  // documented legacy defaults; it is skipped only for that same profile.
  const legacy = readManifest();
  delete legacy.docs[rel].chunking;
  delete legacy.docs[rel].maxChars;
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(legacy));
  assert.equal((await make().embed()).documents_embedded, 0);
  assert.equal(embedCalls, callsAfterSearch);
  const widened = await make({ maxChars: 300, overlap: 80 }).embed();
  assert.equal(widened.documents_embedded, 1);
  assert.deepEqual(readManifest().docs[rel].chunking, { algorithm: 'line-window', version: 1, maxChars: 300, overlap: 80 });
  assert.equal(embedCalls, callsAfterSearch + 1);
  const overlapChanged = await make({ maxChars: 300, overlap: 40 }).embed();
  assert.equal(overlapChanged.documents_embedded, 1);
  assert.deepEqual(readManifest().docs[rel].chunking, { algorithm: 'line-window', version: 1, maxChars: 300, overlap: 40 });
  assert.equal(embedCalls, callsAfterSearch + 2);
});

await check('embedding index: supporting evidence adds dense same-document windows without changing ranking', async () => {
  const root = tempDir('supporting-windows');
  const kbroot = path.join(root, 'DSHKnowledge', 'knowledge');
  fs.mkdirSync(path.join(kbroot, '文献'), { recursive: true });
  const dir = path.join(root, 'embedding');
  fs.mkdirSync(dir, { recursive: true });
  const digest = (value) => createHash('sha256').update(value, 'utf8').digest('hex');
  const specs = [
    { file: 'alpha.md', title: 'Alpha', texts: ['甲零 背景开头', '甲一 主证据', '甲二 主证据邻句', '甲三 补充条件', '甲四 补充结论'], vectors: [[0.99, 0], [1, 0], [0.98, 0], [0.6, 0], [0.3, 0]] },
    { file: 'beta.md', title: 'Beta', texts: ['乙零 主证据', '乙一 邻句', '乙二 补充条件', '乙三 补充结果'], vectors: [[0.9, 0], [0.8, 0], [0.5, 0], [0.6, 0]] },
    { file: 'gamma.md', title: 'Gamma', texts: ['丙零 主证据', '丙一 邻句', '丙二 唯一剩余窗口'], vectors: [[0.8, 0], [0.7, 0], [0.4, 0]] },
    { file: 'delta.md', title: 'Delta', texts: ['丁零 主证据', '丁一 邻句', '丁二 超出前3篇范围'], vectors: [[0.7, 0], [0.6, 0], [0.3, 0]] },
  ];
  const chunks = [];
  const vectors = [];
  const manifestDocs = {};
  for (const spec of specs) {
    const rel = `文献/${spec.file}`;
    const raw = `# ${spec.title}\n\n${spec.texts.join('\n\n')}\n`;
    fs.writeFileSync(path.join(kbroot, ...rel.split('/')), raw, 'utf8');
    manifestDocs[rel] = { chunks: spec.texts.length, sha256: digest(raw) };
    spec.texts.forEach((text, index) => {
      chunks.push({ path: rel, title: spec.title, collection: '文献', startLine: 1 + index * 2, endLine: 1 + index * 2, text, offset: chunks.length, index });
      vectors.push(...spec.vectors[index]);
    });
  }
  const knowledge = new KnowledgeLibrary(kbroot);
  await knowledge.refresh();
  fs.writeFileSync(path.join(dir, 'chunks.json'), JSON.stringify(chunks));
  fs.writeFileSync(path.join(dir, 'vectors.f32'), Buffer.from(new Float32Array(vectors).buffer));
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({
    version: 1, model: { id: 'Tiny', dim: 2, maxLength: 2 }, provider: 'test', nextOffset: chunks.length,
    docs: manifestDocs,
  }));
  const baseOptions = {
    dir, dim: 2, modelId: 'Tiny', maxLength: 2, provider: 'test', rerank: null,
    embedTexts: async (items) => {
      assert.equal(items.length, 1);
      return Buffer.from(new Float32Array([1, 0]).buffer);
    },
    formatQuery: (query) => query,
  };
  const index = new EmbeddingIndex(knowledge, baseOptions);
  assert.equal(index.supportingEvidenceWindows, 2);
  assert.equal(index.supportingEvidenceScope, 3);
  const options = { query: '主证据与补充条件', mode: 'semantic', limit: 4, expand_query: false };
  const defaultResult = await index.search(options);
  assert.equal(defaultResult.supporting_windows, 2);
  assert.equal(defaultResult.supporting_scope, 3);
  assert.equal(defaultResult.supporting_returned, 5);
  assert.deepEqual(defaultResult.results.map((hit) => hit.path), ['文献/alpha.md', '文献/beta.md', '文献/gamma.md', '文献/delta.md']);
  const alpha = defaultResult.results[0];
  assert.deepEqual(alpha.evidence_context.map((item) => item.chunk_index), [0, 2]);
  assert.deepEqual(alpha.supporting_evidence.map((item) => item.chunk_index), [3, 4]);
  assert.deepEqual(alpha.supporting_evidence.map((item) => item.supporting_rank), [1, 2]);
  assert.deepEqual(alpha.supporting_evidence.map((item) => item.supporting_score), [0.6, 0.3]);
  assert.deepEqual(defaultResult.results[1].supporting_evidence.map((item) => item.chunk_index), [3, 2]);
  assert.deepEqual(defaultResult.results[1].supporting_evidence.map((item) => item.supporting_score), [0.6, 0.5]);
  assert.deepEqual(defaultResult.results[2].supporting_evidence.map((item) => item.chunk_index), [2]);
  assert.equal(Object.prototype.hasOwnProperty.call(defaultResult.results[3], 'supporting_evidence'), false);
  const allSupporting = defaultResult.results.flatMap((hit) => hit.supporting_evidence ?? []);
  assert.equal(allSupporting.length, 5);
  for (const item of allSupporting) {
    assert.equal(item.schema, 'workspace-evidence-v1');
    assert.equal(item.path, defaultResult.results.find((hit) => hit.supporting_evidence?.includes(item)).path);
    assert.equal(item.supporting_method, 'same_document_dense_complement');
    assert.equal(item.chunk_sha256, digest(item.text));
    assert.equal(item.source_sha256, digest(knowledge.docs.get(item.path).raw));
    assert.equal(item.truncated, false);
  }
  const noWindows = await index.search({ ...options, supporting_windows: 0 });
  assert.deepEqual(noWindows.results.map((hit) => hit.path), ['文献/alpha.md', '文献/beta.md', '文献/gamma.md', '文献/delta.md']);
  assert.equal(noWindows.supporting_returned, 0);
  assert.equal(noWindows.results.every((hit) => !Object.prototype.hasOwnProperty.call(hit, 'supporting_evidence')), true);
  const oneWindow = await index.search({ ...options, supporting_windows: 1 });
  assert.equal(oneWindow.supporting_returned, 3);
  assert.deepEqual(oneWindow.results.slice(0, 3).map((hit) => hit.supporting_evidence.map((item) => item.chunk_index)), [[3], [3], [2]]);
  await assert.rejects(() => index.search({ ...options, supporting_windows: 4 }), /supporting_windows/);
  assert.throws(() => new EmbeddingIndex(knowledge, { ...baseOptions, supportingEvidenceWindows: 4 }), /supportingEvidenceWindows/);
  assert.throws(() => new EmbeddingIndex(knowledge, { ...baseOptions, supportingEvidenceScope: 0 }), /supportingEvidenceScope/);
  const service = new IngestService(knowledge, { workspaceRoot: root, packageDir: pluginDir });
  assert.equal(service.embedding.supportingEvidenceWindows, 2);
  assert.equal(service.embedding.supportingEvidenceScope, 3);
  assert.throws(() => new IngestService(knowledge, { workspaceRoot: root, packageDir: pluginDir, reranker: { supportingWindows: 4 } }), /supportingWindows/);
});

await check('source picker: dialog script keeps UTF-8 BOM, readable labels, and valid file filters under Windows PowerShell 5.1', async () => {
  const scriptPath = path.join(pluginDir, 'scripts', 'pick-sources.ps1');
  const bytes = fs.readFileSync(scriptPath);
  // Windows PowerShell 5.1 treats a BOM-less .ps1 as the ANSI code page (GBK
  // on Chinese Windows). That garbled the dialog title AND swallowed `|`
  // separators in Filter, leaving a pattern that matched no files.
  assert.deepEqual([...bytes.subarray(0, 3)], [0xef, 0xbb, 0xbf]);
  const script = bytes.toString('utf8').replace(/^\uFEFF/, '');
  assert.ok(script.includes("$dialog.Title = '选择要加入知识库的文献（可多选）'"));
  assert.ok(script.includes("$dialog.Description = '选择要加入知识库的文献文件夹（会递归读取其中支持的文档）'"));
  const filter = script.match(/\$dialog\.Filter = '([^']+)'/)?.[1];
  assert.ok(filter);
  const parts = filter.split('|');
  assert.equal(parts.length, 4);
  assert.equal(parts[0], '支持的文献');
  assert.equal(parts[2], '所有文件');
  assert.equal(parts[3], '*.*');
  for (const extension of ['pdf', 'docx', 'pptx', 'xlsx', 'xlsm', 'html', 'htm', 'csv', 'tsv', 'txt', 'md']) {
    assert.ok(parts[1].split(';').includes(`*.${extension}`), `missing *.${extension}`);
  }
});

await check('source picker: PowerShell stderr decodes to readable Chinese and failed picks keep the reason', async () => {
  const gbk = Buffer.from([0xca, 0xb9, 0xd3, 0xc3]); // “使用” in GBK
  assert.equal(decodePickerStderr(gbk), '使用');
  assert.equal(decodePickerStderr(Buffer.from('测试错误', 'utf8')), '测试错误');
  assert.equal(decodePickerStderr(Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('测试错误', 'utf16le')])), '测试错误');
  const root = tempDir('picker');
  fs.mkdirSync(path.join(root, 'DSHKnowledge', 'knowledge'), { recursive: true });
  const seen = [];
  const picker = new SourcePicker({
    workspaceRoot: root,
    runner(command, args, options) {
      seen.push({ command, args, options });
      const child = new EventEmitter();
      const dataHandlers = [];
      child.stderr = { on(event, handler) { if (event === 'data') dataHandlers.push(handler); } };
      child.kill = () => {};
      process.nextTick(() => {
        // GBK bytes for “文件选择器失败”: Windows PowerShell 5.1's native
        // stderr encoding. A UTF-8-only decode used to show replacement glyphs.
        for (const handler of dataHandlers) handler(Buffer.from([0xce, 0xc4, 0xbc, 0xfe, 0xd1, 0xa1, 0xd4, 0xf1, 0xc6, 0xf7, 0xca, 0xa7, 0xb0, 0xdc]));
        child.emit('close', 1);
      });
      return child;
    },
  });
  await assert.rejects(() => picker.pick('files'), (error) => {
    assert.match(error.message, /^文件选择器未正常完成：文件选择器失败/);
    assert.equal(error.message.includes('\uFFFD'), false);
    return true;
  });
  assert.equal(seen.length, 1);
  assert.equal(seen[0].command, 'powershell.exe');
  assert.deepEqual(seen[0].args.slice(seen[0].args.indexOf('-Mode'), seen[0].args.indexOf('-Mode') + 2), ['-Mode', 'Files']);
});

await check('knowledge browser: local import job reports progress and indexes only when documents changed', async () => {
  const root = tempDir('import-job');
  fs.mkdirSync(path.join(root, 'DSHKnowledge', 'knowledge'), { recursive: true });
  fs.mkdirSync(path.join(root, 'DSHKnowledge', '.workspace-library'), { recursive: true });
  const good = path.join(root, 'good.pdf');
  const dup = path.join(root, 'dup.pdf');
  const bad = path.join(root, 'bad.pdf');
  for (const file of [good, dup, bad]) fs.writeFileSync(file, 'dummy fixture');
  const embedCalls = [];
  const status = async () => ({
    embedding: { model: { id: 'TestEmbed', dim: 2048, maxLength: 2048 }, indexed_provider: 'test', ready: true, model_available: true, python_available: true, documents: 0, chunks: 0, vector_bytes: 0, reranker: { enabled: false } },
    ocr: { available: false }, issues: [],
  });
  const ingest = {
    status,
    async convert({ source, collection }) {
      assert.equal(collection, '新集合');
      const name = path.basename(source);
      const base = { action: 'converted', source, collection, scanned: 1, processed: 1 };
      if (name === 'good.pdf') return { ...base, imported: 1, updated: 0, unchanged: 0, duplicates: 0, conflicts: 0, failed: 0, results: [{ source, action: 'imported', path: '新集合/good.md', title: 'Good' }] };
      if (name === 'dup.pdf') return { ...base, imported: 0, updated: 0, unchanged: 0, duplicates: 1, conflicts: 0, failed: 0, results: [{ source, action: 'duplicate', duplicate_of: '文献/a.md', title: 'Dup' }] };
      return { ...base, imported: 0, updated: 0, unchanged: 0, duplicates: 0, conflicts: 0, failed: 1, results: [{ source, action: 'failed', reason: '解析失败' }] };
    },
    embedding: { async embed(options) { embedCalls.push(options); return { documents_embedded: 1, chunks_embedded: 2 }; } },
  };
  const browser = new KnowledgeBrowser({
    workspaceRoot: root, knowledge: { refresh: async () => {}, docs: new Map() }, ingest,
    picker: { pick: async (mode) => ({ paths: ['C:\\chosen\\one.pdf'], mode }) },
  });
  assert.deepEqual(await browser.pickSources({ mode: 'folder' }), { paths: ['C:\\chosen\\one.pdf'], mode: 'folder' });
  await assert.rejects(() => browser.pickSources({ mode: 'wat' }), (error) => error.status === 400);
  await assert.rejects(() => browser.startImport({ paths: [], collection: '新集合' }), (error) => error.status === 400);
  await assert.rejects(() => browser.startImport({ paths: [good], collection: '../bad' }), (error) => error.status === 400);
  const started = await browser.startImport({ paths: [good, good, dup, bad], collection: '新集合' });
  assert.equal(started.state, 'running');
  assert.equal(started.totalPaths, 3);
  for (let i = 0; i < 200 && browser.importStatus(started.id).state === 'running'; i++) await new Promise((resolve) => setTimeout(resolve, 10));
  const done = browser.importStatus(started.id);
  assert.equal(done.state, 'done');
  assert.deepEqual(done.totals, { scanned: 3, processed: 3, imported: 1, updated: 0, unchanged: 0, duplicates: 1, conflicts: 0, failed: 1 });
  assert.equal(done.items.length, 3);
  assert.equal(done.items[1].duplicate_of, '文献/a.md');
  assert.equal(done.items[2].reason, '解析失败');
  assert.deepEqual(embedCalls, [{ collection: '新集合', limit: 5000 }]);
  await assert.rejects(async () => browser.importStatus('not-a-job'), (error) => error.status === 404);
});

await check('knowledge browser: import-current survives remount, rejects overlap, and cleanup failure cannot discard a finished import', async () => {
  const root = tempDir('import-reattach');
  fs.mkdirSync(path.join(root, 'DSHKnowledge', 'knowledge'), { recursive: true });
  fs.mkdirSync(path.join(root, 'DSHKnowledge', '.workspace-library'), { recursive: true });
  const file = path.join(root, 'reattach.pdf');
  fs.writeFileSync(file, 'dummy fixture');
  let markEntered;
  const entered = new Promise((resolve) => { markEntered = resolve; });
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  let convertCalls = 0;
  let embedCalls = 0;
  let finishCalls = 0;
  const ingest = {
    async convert({ source, collection }) {
      convertCalls++;
      markEntered();
      await gate;
      return {
        action: 'converted', source, collection, scanned: 1, processed: 1, imported: 1, updated: 0,
        unchanged: 0, duplicates: 0, conflicts: 0, failed: 0,
        results: [{ source, action: 'imported', path: '新集合/reattach.md', title: 'Reattach' }],
      };
    },
    embedding: { async embed() { embedCalls++; return { documents_embedded: 1, chunks_embedded: 2 }; } },
    modelRuntime: {
      async beginImport() {},
      async endExtraction() {},
      async finishImport() { finishCalls++; throw new Error('cleanup unavailable'); },
    },
  };
  const browser = new KnowledgeBrowser({
    workspaceRoot: root, knowledge: { refresh: async () => {}, docs: new Map() }, ingest,
  });
  assert.equal(browser.currentImport(), null);
  // Two POSTs issued in the same turn must not both pass the running check
  // while the first is still awaiting its async path validation.
  const firstPending = browser.startImport({ paths: [file], collection: '新集合' });
  const overlapping = assert.rejects(() => browser.startImport({ paths: [file], collection: '新集合' }), (error) => error.status === 409);
  const started = await firstPending;
  await overlapping;
  await entered;
  assert.equal(started.state, 'running');
  assert.equal(browser.currentImport().id, started.id);
  assert.equal(browser.currentImport().state, 'running');
  await assert.rejects(() => browser.startImport({ paths: [file], collection: '新集合' }), (error) => error.status === 409);
  // A poller receives an isolated snapshot: mutating its progress cannot corrupt the job.
  const snapshot = browser.currentImport();
  snapshot.totals.imported = 999;
  assert.equal(browser.currentImport().totals.imported, 0);
  release();
  for (let i = 0; i < 400 && browser.currentImport().state === 'running'; i++) await new Promise((resolve) => setTimeout(resolve, 10));
  // Let the finally block settle. A throwing finishImport must be contained,
  // not become an unhandled rejection that can take down the host process.
  await new Promise((resolve) => setTimeout(resolve, 0));
  const done = browser.currentImport();
  assert.equal(done.id, started.id);
  assert.equal(done.state, 'done');
  assert.equal(done.totals.imported, 1);
  assert.equal(done.message, '新增知识处理完成');
  assert.equal(done.error, '本地模型收尾清理未完成：cleanup unavailable');
  assert.equal(convertCalls, 1);
  assert.equal(embedCalls, 1);
  assert.equal(finishCalls, 1);
});

await check('knowledge browser: forced refresh waits for an older rebuild and includes files written after it began', async () => {
  const root = tempDir('cache-refresh-race');
  const state = path.join(root, 'DSHKnowledge', '.workspace-library');
  fs.mkdirSync(path.join(root, 'DSHKnowledge', 'knowledge', '测试'), { recursive: true });
  fs.mkdirSync(path.join(state, 'embedding-nemotron'), { recursive: true });
  fs.writeFileSync(path.join(root, 'DSHKnowledge', '文献分类清单.json'), JSON.stringify({ categories: [], items: [] }), 'utf8');
  fs.writeFileSync(path.join(state, 'import-manifest.json'), JSON.stringify({ sources: {} }), 'utf8');
  fs.writeFileSync(path.join(state, 'embedding-nemotron', 'manifest.json'), JSON.stringify({ model: { id: 'TestEmbed', dim: 2048, maxLength: 2048 }, provider: 'test', docs: {} }), 'utf8');
  const browser = new KnowledgeBrowser({ workspaceRoot: root, knowledge: { refresh: async () => {} }, ingest: {} });
  let releaseOlder;
  let rejectOlder = false;
  browser.rebuilding = new Promise((resolve, reject) => { releaseOlder = () => rejectOlder ? reject(new Error('older rebuild failed')) : resolve(); });
  let settled = false;
  const forced = browser.ensureCache(true);
  forced.then(() => { settled = true; }, () => { settled = true; });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(settled, false, 'a forced refresh must not overlap an older rebuild');
  // The file lands while the older rebuild is still in flight. Waiting for it
  // and then starting a new build is what makes the returned cache include it.
  fs.writeFileSync(path.join(root, 'DSHKnowledge', 'knowledge', '测试', '后写文档.md'), '# 后写文档\n\n在旧重建进行时写入的正文。\n', 'utf8');
  rejectOlder = true;
  releaseOlder();
  const cache = await forced;
  assert.equal(settled, true);
  assert.equal(Object.values(cache.docs).some((doc) => doc.title === '后写文档'), true);
  assert.equal(browser.rebuilding, null);
  assert.equal(browser.cached, cache);
});

await check('knowledge browser: import scopes MinerU to extraction and still finishes when OCR cannot start', async () => {
  const makeFixture = async (beginError = null) => {
    const root = tempDir('import-lifecycle');
    fs.mkdirSync(path.join(root, 'DSHKnowledge', 'knowledge'), { recursive: true });
    fs.mkdirSync(path.join(root, 'DSHKnowledge', '.workspace-library'), { recursive: true });
    const first = path.join(root, 'first.pdf');
    const second = path.join(root, 'second.docx');
    fs.writeFileSync(first, 'dummy');
    fs.writeFileSync(second, 'dummy');
    const events = [];
    const ingest = {
      status: async () => ({ embedding: { ready: true, reranker: { enabled: false } }, ocr: { available: true }, issues: [] }),
      async convert({ source, collection }) {
        events.push(`convert:${path.basename(source)}`);
        assert.equal(collection, '测试集合');
        return {
          imported: 1, updated: 0, unchanged: 0, duplicates: 0, conflicts: 0, failed: 0,
          results: [{ source, action: 'imported', title: path.basename(source), path: `测试集合/${path.basename(source)}.md` }],
        };
      },
      embedding: { async embed(options) { events.push('embed'); assert.equal(options.collection, '测试集合'); return { documents_embedded: 2, chunks_embedded: 2 }; } },
      modelRuntime: {
        async beginImport() { events.push('beginImport'); if (beginError) throw beginError; },
        async endExtraction() { events.push('endExtraction'); },
        async finishImport() { events.push('finishImport'); },
      },
    };
    const browser = new KnowledgeBrowser({ workspaceRoot: root, knowledge: { refresh: async () => {}, docs: new Map() }, ingest });
    const started = await browser.startImport({ paths: [first, second], collection: '测试集合' });
    for (let i = 0; i < 200 && browser.importStatus(started.id).state === 'running'; i++) await new Promise((resolve) => setTimeout(resolve, 10));
    return { done: browser.importStatus(started.id), events };
  };

  const happy = await makeFixture();
  assert.deepEqual(happy.events, ['beginImport', 'convert:first.pdf', 'convert:second.docx', 'endExtraction', 'embed', 'finishImport']);
  assert.equal(happy.done.state, 'done');
  assert.equal(happy.done.ocrError, null);

  const noMineru = await makeFixture(new Error('MinerU OCR unavailable'));
  assert.deepEqual(noMineru.events, ['beginImport', 'convert:first.pdf', 'convert:second.docx', 'endExtraction', 'embed', 'finishImport']);
  assert.equal(noMineru.done.state, 'done');
  assert.match(noMineru.done.ocrError, /MinerU OCR unavailable/);
  assert.equal(noMineru.done.totals.imported, 2);
});

await check('browser client: ModuleLoader factory registers sidebar entry and main panel without a build step', () => {
  const code = fs.readFileSync(path.join(pluginDir, 'client.js'), 'utf8');
  // The bundle is a classic script evaluated by DSH's ModuleLoader.
  // It receives React through the factory's `require`, not via ESM syntax.
  assert.equal(/^\s*(?:import|export)\s/m.test(code), false);
  assert.equal(code.includes('onDoubleClick'), false);
  assert.equal(code.includes("const [view, setView] = useState('card')"), true);
  assert.equal(code.includes("request('/preference'"), true);
  assert.equal(code.includes("className: 'wl-layoutswitcher'"), true);
  assert.equal(code.includes("'aria-pressed': view === 'card'"), true);
  assert.equal(code.includes("'aria-pressed': view === 'list'"), true);
  assert.equal(code.includes('function ListRow('), true);
  assert.equal(code.includes("className: view === 'minimal' ? 'wl-list wl-list-minimal' : 'wl-list'"), true);
  assert.equal(code.includes("`wl-layoutbtn${view === 'list' ? ' active' : ''}`"), true);
  assert.equal(code.includes('function MinimalViewIcon('), true);
  assert.equal(code.includes("'aria-pressed': view === 'minimal'"), true);
  assert.equal(code.includes("`wl-layoutbtn${view === 'minimal' ? ' active' : ''}`"), true);
  assert.equal(code.includes("h(MinimalViewIcon, { size: 14 }), h('span', null, '极简')"), true);
  assert.equal(code.includes("['card', 'list', 'minimal'].includes(result?.preferences?.view)"), true);
  assert.equal(code.includes('.wl-list.wl-list-minimal{gap:6px}'), true);
  assert.equal(code.includes('.wl-row.wl-row-minimal{grid-template-columns:minmax(0,1fr) auto;gap:12px;min-height:44px;padding:7px 12px 7px 16px;border-radius:12px;align-items:center}'), true);
  assert.equal(code.includes('.wl-row.wl-row-minimal .wl-row-title{margin:0;font-size:15px;line-height:1.45;display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}'), true);
  assert.equal(code.includes("view === 'list' || view === 'minimal' ? h('div', { className: view === 'minimal' ? 'wl-list wl-list-minimal' : 'wl-list'"), true);
  assert.equal(code.includes('.wl-row{display:grid;grid-template-columns:minmax(0,1fr) auto'), true);
  assert.equal(code.includes('.wl-card{display:flex;flex-direction:column;min-height:222px'), true);
  const listStart = code.indexOf('function ListRow(');
  const listEnd = code.indexOf('function KnowledgeBrowser', listStart);
  const listCode = code.slice(listStart, listEnd);
  const minimalStart = listCode.indexOf('if (minimal)');
  const minimalEnd = listCode.indexOf('const tags = keywordTags(doc, 5);');
  assert.equal(minimalStart > 0 && minimalEnd > minimalStart, true, 'ListRow has a dedicated early minimal branch');
  const minimalCode = listCode.slice(minimalStart, minimalEnd);
  for (const token of ['wl-row-minimal', "className: 'wl-row-title', title: doc.title", 'renderHighlightedText(doc.title, terms)', 'onOpenSource(doc)', "'aria-label': `打开原始文件：${doc.title}`", 'disabled: openingId === doc.id']) {
    assert.equal(minimalCode.includes(token), true, `minimal row keeps needed control: ${token}`);
  }
  for (const forbidden of ['wl-row-top', 'wl-row-abstract', 'wl-row-meta', 'bibliographicSummary', 'EvidenceDetails', 'wl-badge', 'keywordTags']) {
    assert.equal(minimalCode.includes(forbidden), false, `minimal row must not render list-only content: ${forbidden}`);
  }
  for (const token of ['onOpen(doc.id)', 'onOpenSource(doc)', 'onTag(doc)', 'onCollection(doc.collection)', '文档标签', 'role: \'listitem\'']) {
    assert.equal(listCode.includes(token), true, `list row must retain existing function: ${token}`);
  }
  assert.equal(listCode.includes('onOpenSource(doc)'), true);
  assert.equal(listCode.includes('onDoubleClick'), false);
  assert.equal(listCode.includes("h('h3', { className: 'wl-row-title' }, renderHighlightedText(doc.title, terms))"), true);
  assert.equal(listCode.includes('event.stopPropagation(); onOpen(doc.id)'), false);
  assert.equal(listCode.includes("type: 'button', className: 'wl-arrow'"), true);
  assert.equal(listCode.includes("'aria-label': `打开原始文件：${doc.title}`"), true);
  assert.equal(listCode.includes('disabled: openingId === doc.id'), true);
  assert.equal(listCode.includes('event.stopPropagation(); onOpenSource(doc);'), true);
  assert.equal(listCode.includes("doc.hasSource ? h('button'"), true);
  assert.equal(code.includes("h('h3', null, renderHighlightedText(doc.title, highlightTerms))"), true);
  assert.equal(code.includes('event.stopPropagation(); openFromCard(doc);'), true);
  assert.equal(code.includes('onDoubleClick'), false);
  assert.equal(code.includes('const backdropReadyAt = useRef(Date.now() + 500);'), true);
  assert.equal(code.includes('Date.now() >= backdropReadyAt.current) onClose();'), true);
  assert.equal(code.includes("className: 'wl-tags'"), true);
  assert.equal(code.includes('function keywordTags(doc, limit = Infinity)'), true);
  assert.equal(code.includes("const tags = keywordTags(doc, 5);"), true);
  assert.equal(code.includes("keywordTags(detail).join(' · ')"), true);
  assert.equal(code.includes("const typeParts = new Set(['PDF', 'CAJ', 'Word', 'Excel', 'PowerPoint', 'Markdown', 'TXT', 'HTML', 'OCR', '旧库', '原文']);"), true);
  assert.equal((code.match(/doc\.ocr \? h\(React\.Fragment/g) || []).length, 0);
  assert.equal(code.includes("打开原始文件失败："), true);
  assert.equal(code.includes('--wl-accent:var(--dsw-alias-state-business-primary,#4f46e5)'), true);
  assert.equal(code.includes('--wl-accent:#4f46e5'), false);
  assert.equal(code.includes("className: 'wl-navbtn'"), false);
  assert.equal(code.includes("className: 'wl-badge wl-badge-btn'"), true);
  assert.equal(code.includes("className: 'wl-badge neutral wl-badge-btn'"), true);
  assert.equal(code.includes('event.stopPropagation(); browseByTag(doc);'), true);
  assert.equal(code.includes('event.stopPropagation(); browseByCollection(doc.collection);'), true);
  assert.equal(code.includes("domain !== 'all' && collection === 'all'"), true);
  assert.equal(code.includes('清除标签筛选'), true);
  assert.equal(code.includes('.wl-badge-btn{appearance:none;border:0;font-family:inherit;cursor:pointer}'), true);
  assert.equal(code.includes('.wl-badge-btn:hover'), false);
  assert.equal(code.includes('.wl-badge-btn.neutral:hover'), false);
  assert.equal(code.includes('.wl-card .wl-badge{font-size:11.5px;line-height:1.2;font-weight:650}'), true);
  assert.equal(code.includes('.wl-card h3{font-size:16px'), true);
  assert.equal(code.includes("onClick: () => { if (importJob?.state === 'running') setTaskOpen(true); else setImportOpen(true); }"), true);
  assert.equal(code.includes("'新增知识'"), true);
  assert.equal(code.includes('function runtimePills('), true);
  assert.equal(code.includes('function RuntimeStatus('), true);
  assert.equal(code.includes("['embedding', '嵌入模型'], ['reranker', '重排模型'], ['ocr', 'OCR']"), true);
  assert.equal(code.includes('`${name} · ${modelNames[key]}`'), true);
  assert.equal(code.includes("status: '已停用'"), true);
  assert.equal(code.includes("status: '未运行'"), true);
  assert.equal(code.includes("className: 'wl-runtime wl-runtime-top'"), true);
  assert.equal(code.includes('MinerU OCR 就绪'), false);
  assert.equal(code.includes("embedding.ready === false ? ' bad'"), false);
  assert.equal(code.includes('title: pill.detail'), false);
  assert.equal(code.includes("className: 'wl-runtime-pop'"), true);
  assert.equal(code.includes('onMouseEnter: (event) => setPopup(place(event, pill.key))'), true);
  assert.equal(code.includes('onMouseMove: (event) => setPopup((current) => current && current.key === pill.key ? place(event, pill.key) : current)'), true);
  assert.equal(code.includes('onMouseLeave: () => setPopup((current) => current && current.key === pill.key ? null : current)'), true);
  assert.equal(code.includes("let createPortal = null;"), true);
  assert.equal(code.includes("createPortal = require('react-dom').createPortal"), true);
  assert.equal(code.includes("const portalRoot = document.querySelector('.wl-root');"), true);
  assert.equal(code.includes('return createPortal && portalRoot ? createPortal(tip, portalRoot) : tip;'), true);
  assert.equal(code.includes('.wl-runtime-pop{--wl-line:rgba(124,137,163,.23);--wl-card:var(--dsw-alias-bg-layer-1,#ffffff);--wl-text:var(--dsw-alias-label-primary,#172033);--wl-sub:var(--dsw-alias-label-secondary,#687386);position:fixed;z-index:50000;'), true);
  assert.equal(code.includes('@keyframes wlBlink{'), true);
  assert.equal(code.includes(".wl-dot.loading{"), false);
  assert.equal(code.includes("'开始后台处理'"), true);
  assert.equal(code.includes("'本地文件加入知识库'"), true);
  assert.equal(code.includes("'选择本地文件或整个文件夹'"), true);
  assert.equal(code.includes("'1. 选择文件来源'"), true);
  assert.equal(code.includes("'选择文件夹'"), true);
  assert.equal(code.includes("'选择文件'"), true);
  assert.equal(code.includes("'选择文献来源'"), false);
  assert.equal(code.includes("'选择文献文件夹'"), false);
  assert.equal(code.includes("'选择文献文件'"), false);
  assert.equal(code.includes("'把本地文献加入知识库'"), false);
  assert.equal(code.includes("'选择文献文件夹…'"), false);
  assert.equal(code.includes("'选择文献文件…'"), false);
  assert.equal(code.includes("'移动到该集合'"), true);
  assert.equal(code.includes("'确认删除'"), true);
  assert.equal(code.includes('function ImportDialog('), true);
  assert.equal(code.includes("className: 'wl-modal wl-import'"), true);
  assert.equal(code.includes('onImported(overview, next)'), false);
  assert.equal(code.includes('onStart({ paths, collection: collectionName })'), true);
  assert.equal(code.includes('const handleManaged = (result, action) =>'), true);
  assert.equal(code.includes('刷新目录'), false);
  assert.equal(code.includes('点击右侧按钮将在系统默认应用中打开原始文件'), false);
  assert.equal(code.includes('原始文件只会在本地读取，不会被修改或上传'), false);
  // Document management lives inline in the footer; there is no second dialog/drawer.
  assert.equal(code.includes("}, '管理文档'),"), false);
  assert.equal(code.includes("'管理', h(ChevronRightIcon, { size: 14, className: 'wl-manage-caret', 'aria-hidden': 'true' })"), true);
  assert.equal(code.includes("function ChevronRightIcon(props) { return h(Icon, props, h('path', { d: 'm9 6 6 6-6 6' })); }"), true);
  assert.equal(code.includes("ChevronDownIcon, { size: 12, className: 'wl-manage-caret'"), false);
  assert.equal(code.includes("'wl-manage-drawer'"), false);
  assert.equal(code.includes("'wl-drawer-layer'"), false);
  assert.equal(code.includes("className: 'wl-drawer-close'"), false);
  assert.equal(code.includes("'aria-haspopup': 'dialog'"), false);
  assert.equal(code.includes("'aria-controls': 'wl-manage-inline'"), true);
  assert.equal(code.includes("id: 'wl-manage-inline'"), true);
  assert.equal(code.includes("className: 'wl-foot-manage'"), true);
  const documentModalCode = code.slice(code.indexOf('function DocumentModal'), code.indexOf('function ImportDialog', code.indexOf('function DocumentModal')));
  assert.equal(documentModalCode.includes("h('button', { type: 'button', className: 'wl-btn ghost', onClick: onClose }, '关闭')"), false);
  // Knowledge details are collapsed by default and live under the add-knowledge action.
  assert.equal(code.includes('const [detailsOpen, setDetailsOpen] = useState(false)'), true);
  assert.equal(code.includes("'aria-label': '知识详情'"), true);
  assert.equal(code.includes("'aria-expanded': detailsOpen"), true);
  assert.equal(code.includes("'aria-controls': 'wl-knowledge-details'"), true);
  assert.equal(code.includes('onClick: () => setDetailsOpen((open) => !open)'), true);
  assert.equal(code.includes("detailsOpen ? h('section', { id: 'wl-knowledge-details', className: 'wl-stats wl-details', 'aria-label': '知识库概览' }"), true);
  assert.equal(code.includes("h('section', { className: 'wl-stats', 'aria-label': '知识库概览' }"), false);
  const heroActionsStart = code.indexOf("h('div', { className: 'wl-hero-actions' }");
  const addKnowledgeAt = code.indexOf("className: 'wl-btn primary wl-refresh wl-hero-action'", heroActionsStart);
  const classificationAt = code.indexOf("className: 'wl-btn ghost wl-classification-manage wl-hero-action'", heroActionsStart);
  const qualityAt = code.indexOf("className: 'wl-btn ghost wl-quality-open wl-hero-action'", heroActionsStart);
  const detailsAt = code.indexOf("className: 'wl-btn ghost wl-detailstoggle wl-hero-action'", heroActionsStart);
  assert.equal(heroActionsStart > 0 && addKnowledgeAt > heroActionsStart && classificationAt > addKnowledgeAt && qualityAt > classificationAt && detailsAt > qualityAt, true);
  for (const label of ['正文规模', '原文可打开', '向量占用', '复排候选']) assert.equal(code.includes(`label: '${label}'`), true);
  assert.equal(code.includes('value: compactNumber(totals.chars)'), true);
  assert.equal(code.includes('value: formatBytes(embedding.vectorBytes)'), true);
  assert.equal(code.includes('.wl-hero-actions{display:grid;grid-template-columns:repeat(4,minmax(124px,1fr));align-items:stretch;gap:8px;flex:none}'), true);
  assert.equal(code.includes('.wl-hero-action{height:40px;min-height:40px;padding:0 12px;justify-content:center;gap:7px;min-width:0}'), true);
  assert.equal(code.includes('.wl-hero-action .wl-action-trail'), false);
  assert.equal(code.includes('.wl-details-chevron'), false);
  assert.equal(code.includes('.wl-modal-foot .wl-btn{height:36px;min-height:36px;padding:0 14px;border-radius:12px;font-size:13px;line-height:1.25}'), true);
  assert.equal(code.includes('.wl-modal-foot .wl-foot-manage{display:flex;align-items:center;gap:8px;flex:1 1 auto;min-width:0;flex-wrap:nowrap}'), true);
  assert.equal(code.includes('.wl-foot-manage .wl-manage-trigger{gap:6px;height:36px;min-height:36px;padding:0 14px;border-radius:12px;font-size:13px;line-height:1.25;flex:none}'), true);
  assert.equal(code.includes('.wl-manage-trigger[aria-expanded="false"] .wl-manage-caret{transform:rotate(0deg)}'), true);
  assert.equal(code.includes('.wl-manage-trigger[aria-expanded="true"] .wl-manage-caret{transform:rotate(180deg)}'), true);
  assert.equal(code.includes('.wl-manage-inline{display:flex;align-items:center;gap:8px;flex:1 1 320px;min-width:0;flex-wrap:wrap}'), true);
  assert.equal(code.includes('.wl-manage-inline .wl-select{height:36px;flex:1 1 150px;min-width:120px;max-width:230px;border-radius:12px;font-size:13px}'), true);
  assert.equal(code.includes('.wl-manage-inline .wl-btn{height:36px;min-height:36px;padding:0 14px;border-radius:12px;font-size:13px;line-height:1.25;flex:none}'), true);
  assert.equal(code.includes('.wl-stats.wl-details{animation:wlDetailsIn .18s ease}'), true);
  // Semantic search is a separate, explicit mode; keyword filtering remains the default.
  assert.equal(code.includes("const [searchMode, setSearchMode] = useState('keyword')"), true);
  assert.equal(code.includes("request('/search'"), true);
  assert.equal(code.includes('mode: searchMode, collection, domain, format, limit: 20'), true);
  assert.equal(code.includes("['keyword', '关键词', '本地全文筛选，随输入即时生效'],"), true);
  assert.equal(code.includes("['semantic', '语义', '本地向量语义检索，自动进行中英双语扩展，输入问题后按回车'],"), true);
  assert.equal(code.includes("['hybrid', '混合', '关键词、语义与重排融合，自动进行中英双语扩展，输入问题后按回车']"), true);
  assert.equal(code.includes("searchResult.mode !== 'lexical-fallback' && searchResult.query_expansion ? ' · 中英双语' : ''"), true);
  assert.equal(code.includes("'aria-pressed': searchMode === value"), true);
  assert.equal(code.includes("const isRemoteMode = searchMode !== 'keyword'"), true);
  assert.equal(code.includes('const shown = isRemoteMode ? remoteRows : filtered.slice(0, limit)'), true);
  assert.equal(code.includes("searchResult.mode === 'lexical-fallback' ? '关键词降级'"), true);
  assert.equal(code.includes("searchResult && searchResult.warning ? h('div', { className: 'wl-searchwarning', role: 'status' }"), true);
  assert.equal(code.includes("h('div', { className: 'wl-searchwait', role: 'status', 'aria-live': 'polite' }"), true);
  assert.equal(code.includes("className: 'wl-searchwait wl-searchfail', role: 'alert'"), true);
  assert.equal(code.includes('const allCss = CSS + LIST_CSS + SEARCH_CSS + TASK_CSS;'), true);
  assert.equal(code.includes('function EvidenceDetails({ evidence, context, match, supporting })'), true);
  assert.equal(code.includes('相邻上下文 ${adjacent.length} 片'), true);
  assert.equal((code.match(/h\(EvidenceDetails, \{ evidence: doc\.evidence, context: doc\.evidence_context, match: doc\.evidence_match, supporting: doc\.supporting_evidence \}\)/g) || []).length, 2);
  assert.equal(code.includes("className: 'wl-evidence-hit'"), true);
  assert.equal(code.includes("className: 'wl-evidence-caveat'"), true);
  assert.equal(code.includes('不是语义蕴含或事实成立的证明'), true);
  assert.equal(code.includes("matched && matched.source === 'context' && item.chunk_index === matched.chunk_index"), true);
  assert.equal(code.includes("matched && matched.source === 'supporting' && item.chunk_index === matched.chunk_index"), true);
  assert.equal(code.includes("'data-supporting-rank': item.supporting_rank"), true);
  assert.equal(/RAG|AI 问答|生成答案/.test(code), false);
  const loaded = [];
  const doc = { getElementById() { return null; }, createElement() { return { textContent: '' }; }, head: { appendChild() {} } };
  new Function('window', 'document', 'console', code)({ __ModuleLoader__: { load(definition) { loaded.push(definition); } } }, doc, console);
  assert.equal(loaded.length, 1);
  assert.equal(loaded[0].id, 'dsh-workspace-library');
  const fakeReact = { createElement(type, props, ...children) { return { type, props, children }; }, Fragment: 'Fragment', useState: (v) => [v, () => {}], useEffect() {}, useMemo: (f) => f(), useRef: (v) => ({ current: v }), useCallback: (f) => f };
  const client = loaded[0].factory((name) => { if (name === 'react') return fakeReact; throw new Error(name); });
  assert.equal(client.name, 'dsh-workspace-library');
  assert.deepEqual(client.inject, ['slots']);
  const resting = {
    error: null,
    embedding: { state: 'unloaded', available: true, backend: 'nemotron', model: 'TestEmbed', provider: 'torch-cuda-bf16', documents: 10, chunks: 30 },
    reranker: { state: 'unloaded', enabled: true, available: true, model: 'TestReranker', candidates: 20, maxLength: 4096 },
    ocr: { state: 'stopped', enabled: true, available: true, engine: 'MinerU local' },
  };
  const restingPills = client.__test.runtimePills(resting);
  assert.deepEqual(restingPills.map((pill) => pill.label), ['嵌入模型 · TestEmbed', '重排模型 · TestReranker', 'OCR · MinerU']);
  assert.deepEqual(restingPills.map((pill) => pill.tone), ['gray', 'gray', 'gray']);
  assert.deepEqual(restingPills.map((pill) => pill.status), ['未运行', '未运行', '未运行']);
  const busyPills = client.__test.runtimePills({
    ...resting,
    embedding: { ...resting.embedding, state: 'loading' },
    reranker: { ...resting.reranker, state: 'loading' },
    ocr: { ...resting.ocr, state: 'loading' },
  });
  assert.deepEqual(busyPills.map((pill) => pill.label), restingPills.map((pill) => pill.label));
  assert.deepEqual(busyPills.map((pill) => pill.tone), ['yellow', 'yellow', 'yellow']);
  assert.deepEqual(busyPills.map((pill) => pill.status), ['正在加载…', '正在加载…', '正在加载…']);
  assert.deepEqual(busyPills.map((pill) => pill.state), ['loading', 'loading', 'loading']);
  const failedPills = client.__test.runtimePills({
    ...resting,
    embedding: { ...resting.embedding, state: 'error', lifecycleError: 'CUDA OOM' },
    reranker: { ...resting.reranker, state: 'error', lifecycleError: 'model missing' },
    ocr: { ...resting.ocr, state: 'error', lifecycleError: 'server crashed' },
  });
  assert.deepEqual(failedPills.map((pill) => pill.label), restingPills.map((pill) => pill.label));
  assert.deepEqual(failedPills.map((pill) => pill.tone), ['red', 'red', 'red']);
  assert.deepEqual(failedPills.map((pill) => pill.status), ['加载失败', '加载失败', '运行异常']);
  assert.match(failedPills[0].detail, /CUDA OOM/);
  const disabledPills = client.__test.runtimePills({
    ...resting,
    embedding: { ...resting.embedding, state: 'disabled' },
    reranker: { ...resting.reranker, state: 'disabled' },
    ocr: { ...resting.ocr, state: 'disabled' },
  });
  assert.deepEqual(disabledPills.map((pill) => pill.label), restingPills.map((pill) => pill.label));
  assert.deepEqual(disabledPills.map((pill) => pill.tone), ['orange', 'orange', 'orange']);
  assert.deepEqual(disabledPills.map((pill) => pill.status), ['已停用', '已停用', '已停用']);
  const detectingPills = client.__test.runtimePills(null, true);
  assert.deepEqual(detectingPills.map((pill) => pill.label), ['嵌入模型 · Nemotron-3-Embed-1B-BF16', '重排模型 · Qwen3-Reranker-0.6B', 'OCR · MinerU 4.4.6']);
  assert.deepEqual(detectingPills.map((pill) => pill.tone), ['yellow', 'yellow', 'yellow']);
  assert.deepEqual(detectingPills.map((pill) => pill.status), ['正在检测…', '正在检测…', '正在检测…']);
  const requestFailedPills = client.__test.runtimePills(resting, false, 'gateway down');
  assert.deepEqual(requestFailedPills.map((pill) => pill.label), restingPills.map((pill) => pill.label));
  assert.deepEqual(requestFailedPills.map((pill) => pill.tone), ['red', 'red', 'red']);
  assert.match(requestFailedPills[0].detail, /gateway down/);
  const merged = client.__test.applyRuntimeHeartbeat(resting, {
    embedding: { state: 'ready', readyAt: '2026-12-23T00:00:00.000Z', loadMs: 123 },
    reranker: { state: 'loading' },
    ocr: { state: 'starting' },
  });
  assert.equal(merged.embedding.state, 'ready');
  assert.equal(merged.reranker.state, 'loading');
  assert.equal(merged.ocr.state, 'loading');
  assert.equal(merged.error, null);
  // Background import summaries distinguish a clean result from partial work.
  const importTotals = { imported: 3, updated: 1, duplicates: 2, unchanged: 4, conflicts: 1, failed: 2 };
  assert.deepEqual(client.__test.importSummaryParts({ state: 'done', totals: importTotals }),
    ['新增 3 篇', '更新 1 篇', '重复跳过 2 篇', '未变化 4 篇', '冲突 1 篇', '失败 2 项']);
  assert.deepEqual(client.__test.importSummaryParts({ state: 'interrupted' }), []);
  assert.deepEqual(client.__test.importSummaryParts({ state: 'done', totals: { imported: 0 } }), ['新增 0 篇']);
  const cleanJob = { state: 'done', totals: { imported: 1, updated: 0, duplicates: 0, unchanged: 0, conflicts: 0, failed: 0 } };
  assert.equal(client.__test.importOutcome({ state: 'running', totals: {} }), 'running');
  assert.equal(client.__test.importOutcome(cleanJob), 'done');
  assert.equal(client.__test.importOutcome({ state: 'done', totals: { ...cleanJob.totals, conflicts: 1 } }), 'warning');
  assert.equal(client.__test.importOutcome({ state: 'done', totals: { ...cleanJob.totals, failed: 1 } }), 'warning');
  assert.equal(client.__test.importOutcome({ ...cleanJob, error: 'cleanup failed' }), 'warning');
  assert.equal(client.__test.importOutcome({ ...cleanJob, embeddingError: 'index down' }), 'warning');
  assert.equal(client.__test.importOutcome({ ...cleanJob, ocrError: 'OCR unavailable' }), 'warning');
  assert.equal(client.__test.importOutcome({ state: 'error', totals: {} }), 'error');
  assert.equal(client.__test.importOutcome({ state: 'interrupted', totals: {} }), 'error');
  assert.equal(client.__test.importProgress(null), 0);
  assert.equal(client.__test.importProgress(cleanJob), 100);
  assert.equal(client.__test.importProgress({ state: 'error' }), 0);
  assert.equal(client.__test.importProgress({ state: 'interrupted' }), 0);
  assert.equal(client.__test.importProgress({ state: 'running', phase: 'indexing' }), 92);
  assert.equal(client.__test.importProgress({ state: 'running', phase: 'extracting', current: { index: 1, total: 4 } }), 4);
  assert.equal(client.__test.importProgress({ state: 'running', phase: 'extracting', current: { index: 2, total: 4 } }), 22);
  assert.equal(client.__test.importProgress({ state: 'running', phase: 'extracting', current: { index: 4, total: 4 } }), 66);
  assert.equal(client.__test.importProgress({ state: 'running', phase: 'extracting', totalPaths: 4 }), 6);
  const highlight = client.__test;
  assert.deepEqual(highlight.queryHighlightTerms('   '), []);
  const zhTerms = highlight.queryHighlightTerms('活性破片高速冲击混凝土的毁伤机理是什么？');
  assert.equal(zhTerms.includes('活性'), true);
  assert.equal(zhTerms.includes('破片'), true);
  assert.equal(zhTerms.includes('混凝土'), true);
  assert.equal(zhTerms.includes('毁伤机理'), true);
  assert.equal(zhTerms.includes('的'), false);
  assert.equal(zhTerms.includes('什么'), false);
  assert.equal(zhTerms.includes('毁'), false);
  const enTerms = highlight.queryHighlightTerms('Aluminum alloy 的 Hugoniot 参数');
  assert.equal(enTerms.includes('aluminum'), true);
  assert.equal(enTerms.includes('hugoniot'), true);
  assert.equal(enTerms.includes('参数'), true);
  const enParts = highlight.highlightSegments('Aluminum alloy 的 Hugoniot 参数', enTerms);
  assert.equal(enParts.filter((part) => part.match).map((part) => part.text).join('|'), 'Aluminum|alloy|Hugoniot|参数');
  assert.equal(highlight.highlightSegments('燃烧波自持传播', enTerms).some((part) => part.match), false);
  const specialTerms = highlight.queryHighlightTerms('C++ / LS-DYNA 的 3.5% (MPa)');
  const specialText = '用 C++ 分析 LS-DYNA 中的 3.5% (MPa) 结果';
  const specialMarks = highlight.highlightSegments(specialText, specialTerms).filter((part) => part.match).map((part) => part.text);
  assert.deepEqual(specialMarks, ['C++', 'LS-DYNA', '3.5', 'MPa']);
  assert.equal(highlight.highlightSegments('C++17 与 XLS-DYNA', specialTerms).filter((part) => part.match).map((part) => part.text).join('|'), 'C++');
  const overlapping = highlight.queryHighlightTerms('活性 活性破片');
  const overlapParts = highlight.highlightSegments('活性破片机制', overlapping);
  assert.deepEqual(overlapParts.filter((part) => part.match).map((part) => part.text), ['活性破片']);
  const painted = highlight.renderHighlightedText('Aluminum alloy 的 Hugoniot 参数', enTerms);
  assert.equal(painted.type, 'Fragment');
  const marks = painted.children.filter((child) => child && child.type === 'mark');
  assert.equal(marks.length, 4);
  assert.equal(marks.every((mark) => mark.props.className === 'wl-term-hit' && mark.props.dangerouslySetInnerHTML === undefined), true);
  assert.equal(highlight.renderHighlightedText('语义相近但无共同词', enTerms), '语义相近但无共同词');
  assert.equal(highlight.matchKindForDoc({ title: 'Aluminum alloy 的性能', abstract: '含 Hugoniot 参数' }, enTerms), 'lexical');
  assert.equal(highlight.matchKindForDoc({ title: '另一种材料的高压行为', abstract: '与查询没有字面共同词' }, enTerms), 'semantic');
  assert.equal(code.includes('dangerouslySetInnerHTML'), false);
  assert.equal(code.includes('function MatchKindBadge({ kind })'), true);
  assert.equal(code.includes('h(MatchKindBadge, { kind: doc._match_kind })'), true);
  assert.equal(code.includes("h('div', { className: 'wl-card-badges' }"), true);
  assert.equal(code.includes('function renderHighlightedText(text, terms)'), true);
  assert.equal(code.includes('className: \'wl-version\''), true);
  assert.equal(code.includes("data.version ? h('span', { className: 'wl-version'"), true);
  const registrations = [];
  let opened = null;
  client.apply({
    slots: { inject(slot, create) { create(); }, register(spec, component) { registrations.push({ spec, component }); return () => {}; } },
    layout: { selectPanel(id) { opened = id; } },
  });
  assert.equal(registrations[0].spec.name, 'sidebar.panellist');
  assert.equal(registrations[0].spec.id, 'workspace-library');
  assert.equal(registrations[0].spec.label(), '知识库');
  assert.equal(typeof registrations[0].component, 'function');
  const sidebarGlyph = registrations[0].component({ size: 16, active: false });
  assert.equal(typeof sidebarGlyph.type, 'function');
  const sidebarSvg = sidebarGlyph.type(sidebarGlyph.props);
  assert.equal(sidebarSvg.type, 'svg');
  assert.equal(sidebarSvg.props.width, 16);
  assert.equal(sidebarSvg.props.height, 16);
  assert.equal(sidebarSvg.props['aria-hidden'], 'true');
  assert.equal(sidebarSvg.props.stroke, 'currentColor');
  assert.equal(registrations[1].spec.name, 'main');
  assert.equal(registrations[1].spec.key, 'workspace-library');
  assert.equal(typeof registrations[1].component, 'function');
});

await check('browser client: background import keeps polling outside the modal, reports progress accessibly, and never resets filters on refresh', () => {
  const code = fs.readFileSync(path.join(pluginDir, 'client.js'), 'utf8');
  const dialogStart = code.indexOf('function ImportDialog(');
  const dialogEnd = code.indexOf('function EvidenceDetails(', dialogStart);
  assert.equal(dialogStart > 0 && dialogEnd > dialogStart, true);
  const dialog = code.slice(dialogStart, dialogEnd);
  // The dialog only gathers input and submits. The parent owns the task and
  // closes the dialog after the start request returns; no full-import await.
  assert.equal(dialog.includes('await onStart({ paths, collection: collectionName })'), true);
  assert.equal(dialog.includes("starting ? '正在开始…' : '开始后台处理'"), true);
  assert.equal(dialog.includes('提交后弹窗会自动关闭，任务在后台继续'), true);
  assert.equal(dialog.includes('disabled: busy || paths.length === 0 || !collectionValid'), true);
  for (const forbidden of ['/import-status', '/import-current', "'/refresh'", 'setInterval', 'onImported', '正在解析']) {
    assert.equal(dialog.includes(forbidden), false, `submission dialog must not own: ${forbidden}`);
  }
  const dockStart = code.indexOf('function ImportTaskDock(');
  const dockEnd = code.indexOf('function KnowledgeBrowser(', dockStart);
  assert.equal(dockStart > 0 && dockEnd > dockStart, true);
  const dock = code.slice(dockStart, dockEnd);
  for (const token of [
    "role: 'region', 'aria-label': '后台导入任务'",
    "'aria-expanded': open ? 'true' : 'false'",
    "'aria-controls': open ? 'wl-taskpanel' : undefined",
    "id: 'wl-taskpanel', className: 'wl-taskpanel', role: 'status', 'aria-live': 'polite'",
    "'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': progress",
    '可继续浏览、搜索或切换页面；收起卡片不会取消任务。',
    '收起卡片不会取消任务',
    '收起后台任务',
    '关闭后台任务提示',
    "onClick: running ? onCollapse : onDismiss",
    '关闭提示（列表仍在后台更新）',
    "refreshFailed ? '后台完成 · 当前列表刷新失败'",
    "onClick: () => onView(job) }, '查看新增')",
    "onClick: onRetry }, '重试刷新')",
    '这次不会自动重试刷新。',
  ]) assert.equal(dock.includes(token), true, `task dock is missing: ${token}`);
  // importOutcome returns 'warning', so its visual state and progress bar
  // must use the same class name (the older '.warn' rule matched nothing).
  for (const token of ['.wl-task-status-icon.warning{', '.wl-taskbar.warning>i{']) {
    assert.equal(code.includes(token), true, `task warning style is missing: ${token}`);
  }
  assert.equal(code.includes('.wl-task-status-icon.warn{'), false);
  assert.equal(code.includes('.wl-taskbar.warn>i{'), false);
  const parent = code.slice(dockEnd);
  for (const token of [
    "const result = await request('/import-current');",
    "const next = await request(`/import-status?id=${encodeURIComponent(job.id)}`);",
    "const overview = await request('/refresh', { method: 'POST' });",
    'setData(overview);',
    "if (err?.status === 404) {",
    "setImportNotice(`暂时无法读取任务进度：${err?.message || err}。正在重试…`);",
    "timer = setTimeout(tick, 1500);",
    "if (err?.status === 409) {",
    "adoptImportJob(attached); setTaskOpen(true); setImportNotice('');",
    "timeoutMs: 20000",
    "const pendingId = `pending:${Date.now()}`;",
    "if (importOutcome(job) === 'done' && !String(job.id).startsWith('interrupted:')) writeImportMarker(IMPORT_DISMISSED_KEY, job.id);",
    'renderImportDock()',
    'adoptImportJob(started);',
    'setImportOpen(false);',
    "const clearImportTask = useCallback((job) => {",
    'onClose: () => setImportOpen(false), onStart: beginImport',
  ]) assert.equal(parent.includes(token), true, `import lifecycle is missing: ${token}`);
  // Closing an old task notification must not close a newly opened import dialog.
  const clearStart = parent.indexOf('const clearImportTask = useCallback((job) => {');
  const clearEnd = parent.indexOf('}, []);', clearStart);
  assert.equal(clearStart > 0 && clearEnd > clearStart, true);
  assert.equal(parent.slice(clearStart, clearEnd).includes('setImportOpen'), false);
  // Only the explicit "view imported" action changes the reader's query or
  // filters; background polling and automatic refresh must not.
  const refreshStart = parent.indexOf('const refreshAfterImport = useCallback(async (job) => {');
  const refreshEnd = parent.indexOf('}, []);', refreshStart);
  assert.equal(refreshStart > 0 && refreshEnd > refreshStart, true);
  const refresh = parent.slice(refreshStart, refreshEnd);
  for (const forbidden of ['setQuery(', 'setCollection(', 'setDomain(', 'setFormat(', 'setSearchMode(', 'setSearchResult(', 'cancelRemoteSearch(']) {
    assert.equal(refresh.includes(forbidden), false, `automatic refresh must not change reader state: ${forbidden}`);
  }
  const viewStart = parent.indexOf('const viewImported = (job) => {');
  const viewEnd = parent.indexOf('};', viewStart);
  const view = parent.slice(viewStart, viewEnd);
  for (const token of ['cancelRemoteSearch();', "setSearchMode('keyword');", "setQuery('');", "setSort('newest');", 'clearImportTask(job);']) {
    assert.equal(view.includes(token), true, `explicit view-imported action is missing: ${token}`);
  }
  assert.equal(code.includes("className: 'wl-btn primary wl-refresh wl-hero-action'"), true);
});

await check('browser task dock: renders non-blocking running, completed, warning, refresh-error and interrupted states', () => {
  const code = fs.readFileSync(path.join(pluginDir, 'client.js'), 'utf8');
  const loaded = [];
  const doc = { getElementById() { return null; }, createElement() { return { textContent: '' }; }, head: { appendChild() {} } };
  new Function('window', 'document', 'console', code)({ __ModuleLoader__: { load(definition) { loaded.push(definition); } } }, doc, console);
  const fakeReact = {
    createElement(type, props, ...children) { return { type, props: props || {}, children }; },
    Fragment: 'Fragment', useState: (v) => [v, () => {}], useEffect() {}, useMemo: (f) => f(),
    useRef: (v) => ({ current: v }), useCallback: (f) => f,
  };
  const client = loaded[0].factory((name) => { if (name === 'react') return fakeReact; throw new Error(name); });
  const Dock = client.__test.ImportTaskDock;
  const treeText = (node) => typeof node === 'string' ? node : Array.isArray(node) ? node.map(treeText).join('') : node && typeof node === 'object' ? treeText(node.children || []) : '';
  const nodes = (node, out = []) => {
    if (!node || typeof node !== 'object') return out;
    if (Array.isArray(node)) { for (const child of node) nodes(child, out); return out; }
    out.push(node);
    if (node.children) nodes(node.children, out);
    return out;
  };
  const byClass = (tree, className) => {
    const wanted = className.split(/\s+/);
    return nodes(tree).find((node) => {
      const actual = String(node.props?.className || '').split(/\s+/);
      return wanted.every((token) => actual.includes(token));
    });
  };
  const button = (tree, label) => nodes(tree).find((node) => node.type === 'button' && treeText(node.children).includes(label));
  const aria = (node, name) => node.props[name];
  const click = (node) => node.props.onClick?.({ stopPropagation() {} });
  const base = { id: 'job-1', state: 'done', phase: 'done', collection: '新集合', message: '处理结束', items: [], totals: { imported: 2, updated: 1, duplicates: 0, unchanged: 1, conflicts: 0, failed: 0 } };
  assert.equal(Dock({ job: null }), null);

  // Running: only dismiss-to-tray / collapse controls, with a live progress bar.
  const running = { ...base, state: 'running', phase: 'extracting', message: '', totals: { imported: 0, updated: 0, duplicates: 0, unchanged: 0, conflicts: 0, failed: 0 }, current: { index: 2, total: 4, name: 'paper.pdf' } };
  for (const node of nodes(Dock({ job: running, open: true })).filter((n) => n.props.disabled)) {
    assert.fail(`running dock must not disable ${treeText(node.children)}`);
  }
  let tree = Dock({ job: running, open: true });
  assert.equal(['wl-taskdock', 'expanded'].every((name) => String(byClass(tree, 'wl-taskdock').props.className).includes(name)), true);
  assert.equal(String(byClass(tree, 'wl-taskpill').props['aria-expanded']), 'true');
  assert.equal(treeText(byClass(tree, 'wl-task-pill-label').children), '后台处理中 · 2/4');
  assert.equal(treeText(byClass(tree, 'wl-taskbody')), '2/4 paper.pdf新增 0 篇更新 0 篇重复跳过 0 篇未变化 0 篇收起');
  assert.equal(/可继续浏览、搜索或切换页面；收起卡片不会取消任务。/.test(treeText(tree)), true);
  assert.equal(byClass(tree, 'wl-taskbar').props['aria-valuenow'], 22);
  assert.equal(byClass(tree, 'wl-spin') !== undefined, true);
  assert.equal(button(tree, '收起') !== undefined, true);
  assert.equal(button(tree, '关闭'), undefined);
  let calls = [];
  const callbacks = { onToggle: () => calls.push('toggle'), onCollapse: () => calls.push('collapse'), onDismiss: () => calls.push('dismiss'), onView: () => calls.push('view'), onRetry: () => calls.push('retry') };
  tree = Dock({ job: running, open: true, ...callbacks });
  click(button(tree, '收起'));
  click(byClass(tree, 'wl-task-x'));
  assert.deepEqual(calls, ['collapse', 'collapse']);
  // A collapsed running task remains visible as a pill, without a modal overlay.
  tree = Dock({ job: running, open: false, ...callbacks });
  calls = [];
  assert.equal(String(byClass(tree, 'wl-taskdock').props.className).includes('collapsed'), true);
  assert.equal(String(byClass(tree, 'wl-taskpill').props['aria-expanded']), 'false');
  assert.equal(byClass(tree, 'wl-taskpanel'), undefined);
  assert.equal(byClass(tree, 'wl-overlay'), undefined);
  click(byClass(tree, 'wl-taskpill'));
  assert.deepEqual(calls, ['toggle']);

  // Completed: the current list is already refreshed, with explicit actions.
  tree = Dock({ job: base, open: true, refresh: 'done', ...callbacks });
  calls = [];
  assert.equal(treeText(byClass(tree, 'wl-task-pill-label').children), '后台完成 · 新增 2 篇 · 更新 1 篇');
  assert.equal(treeText(byClass(tree, 'wl-task-title').children), '后台任务完成');
  assert.equal(/当前列表已自动更新，你的搜索与筛选保持不变。/.test(treeText(tree)), true);
  assert.equal(byClass(tree, 'wl-taskbar').props['aria-valuenow'], 100);
  assert.equal(byClass(tree, 'wl-task-status-icon done') !== undefined, true);
  assert.equal(byClass(tree, 'wl-taskbar done') !== undefined, true);
  click(button(tree, '查看新增'));
  click(button(tree, '关闭'));
  assert.deepEqual(calls, ['view', 'dismiss']);

  // While the current list is refreshing, the refresh action is disabled but
  // the reader can dismiss the notice and keep using the app. The tray is not modal.
  tree = Dock({ job: base, open: true, refresh: 'refreshing', ...callbacks });
  calls = [];
  assert.equal(button(tree, '关闭').props.disabled, undefined);
  assert.equal(byClass(tree, 'wl-task-x').props.disabled, undefined);
  assert.equal(treeText(byClass(tree, 'wl-task-pill-label').children), '后台完成 · 正在更新当前列表');
  click(button(tree, '关闭'));
  click(byClass(tree, 'wl-task-x'));
  assert.deepEqual(calls, ['dismiss', 'dismiss']);
  assert.equal(button(tree, '查看新增'), undefined);
  assert.equal(button(tree, '正在更新知识库…').props.disabled, true);
  assert.equal(byClass(tree, 'wl-overlay'), undefined);

  // Partial failures, conflicts, an OCR preload warning, a stale index and a
  // cleanup warning are reported explicitly without hiding successful writes.
  const warning = {
    ...base, totals: { imported: 1, updated: 0, duplicates: 1, unchanged: 0, conflicts: 1, failed: 1 },
    embeddingError: 'index offline', ocrError: 'OCR warm-up failed', error: '本地模型收尾清理未完成',
    items: [
      { source: 'bad.docx', action: 'failed', reason: '无法读取' },
      { source: 'same.md', action: 'conflict', reason: '内容冲突' },
      ...Array.from({ length: 9 }, (_, i) => ({ source: `other-${i}.md`, action: 'skipped' })),
    ],
  };
  tree = Dock({ job: warning, open: true, refresh: 'done', ...callbacks });
  assert.equal(byClass(tree, 'wl-task-status-icon warning') !== undefined, true);
  assert.equal(byClass(tree, 'wl-taskbar warning') !== undefined, true);
  assert.equal(treeText(byClass(tree, 'wl-task-title').children), '后台任务完成，请留意提示');
  assert.equal(treeText(byClass(tree, 'wl-task-pill-label').children), '后台完成，请留意提示 · 新增 1 篇');
  assert.equal(/部分条目需要处理；已写入的文件仍可查看。/.test(treeText(tree)), true);
  for (const expected of ['语义索引未更新', 'index offline', 'OCR 服务预加载失败', 'OCR warm-up failed', '任务提示', '本地模型收尾清理未完成', 'bad.docx：无法读取', 'same.md：内容冲突', '内容完全相同的文件已跳过']) {
    assert.equal(treeText(tree).includes(expected), true, `warning dock is missing: ${expected}`);
  }
  assert.equal(treeText(tree).includes('other-0.md'), false);
  assert.equal(button(tree, '查看新增') !== undefined, true);

  // A failed refresh leaves written files alone, is visible on the collapsed
  // pill too, and offers one explicit retry. It stays a warning, not a green done.
  tree = Dock({ job: base, open: true, refresh: 'error', refreshError: '网关超时', ...callbacks });
  calls = [];
  assert.equal(byClass(tree, 'wl-task-status-icon warning') !== undefined, true);
  assert.equal(treeText(byClass(tree, 'wl-task-pill-label').children), '后台完成 · 当前列表刷新失败');
  assert.equal(treeText(tree).includes('当前列表自动刷新失败网关超时'), true);
  assert.equal(/文件已保存在本地知识库中；请点“重试刷新”更新列表/.test(treeText(tree)), true);
  assert.equal(treeText(tree).includes('这次不会自动重试刷新。'), true);
  assert.equal(button(tree, '查看新增'), undefined);
  assert.equal(button(tree, '关闭').props.disabled, undefined);
  click(button(tree, '重试刷新'));
  assert.deepEqual(calls, ['retry']);
  tree = Dock({ job: { ...base, totals: { imported: 1, updated: 0, conflicts: 1 } }, open: true, refresh: 'done', ...callbacks });
  assert.equal(treeText(byClass(tree, 'wl-task-pill-label').children), '后台完成，请留意提示 · 新增 1 篇');

  // A lost task has no totals, progress or view action; it is not presented as done.
  const interrupted = { id: 'interrupted:job-9', state: 'interrupted', phase: 'interrupted', collection: '', totals: null, message: '后台任务状态已丢失，无法确认这次处理的结果。', error: 'DSH 服务可能已重启，或任务在页面离开期间结束。请关闭提示后重新打开知识库，检查已写入的文件；这次导入不会自动重试。' };
  tree = Dock({ job: interrupted, open: true, refresh: 'done', ...callbacks });
  assert.equal(treeText(byClass(tree, 'wl-task-title').children), '后台任务状态已丢失');
  assert.equal(byClass(tree, 'wl-task-status-icon error') !== undefined, true);
  assert.equal(byClass(tree, 'wl-taskbar error') !== undefined, true);
  assert.equal(byClass(tree, 'wl-taskbar').props['aria-valuenow'], 0);
  assert.equal(treeText(tree).includes('这次导入不会自动重试'), true);
  assert.equal(button(tree, '查看新增'), undefined);
});

await check('browser modal: runtime heartbeat props do not reload an open document or reset its preview scroll', () => {
  const code = fs.readFileSync(path.join(pluginDir, 'client.js'), 'utf8');
  const start = code.indexOf('function DocumentModal(');
  const end = code.indexOf('function ImportDialog(', start);
  assert.equal(start > 0 && end > start, true);
  const modalCode = code.slice(start, end);
  // Document fetching/reset must only react to a different document id.
  assert.equal(modalCode.includes("const names = collections.map((item) => item.name)"), false);
  assert.equal(modalCode.includes('latestDialogProps.current.collections.map((item) => item.name)'), true);
  assert.equal((modalCode.match(/\}, \[id\]\);/g) || []).length, 1);
  assert.equal(modalCode.includes('}, [id, collections]);'), false);
  // The keyboard/body-lock effect also stays mounted for the dialog lifetime.
  assert.equal(modalCode.includes('}, [onClose]);'), false);
  assert.equal(modalCode.includes('latestDialogProps.current.onClose()'), true);
  assert.equal(modalCode.includes('setDetail(null); setError(\'\'); setMessage(null);'), true);
});

await check('knowledge browser: imported docs keep originals from their own source_root', async () => {
  const root = tempDir('source-root');
  const rel = '文献/05_活性材料与含能结构/外部导入样例.md';
  const rootRel = '文献/一篇尚未归类的论文.md';
  const unknownFolderRel = '文献/自定义目录/另一篇尚未归类的论文.md';
  const state = path.join(root, 'DSHKnowledge', '.workspace-library');
  const target = path.join(root, 'DSHKnowledge', 'knowledge', ...rel.split('/'));
  const rootTarget = path.join(root, 'DSHKnowledge', 'knowledge', ...rootRel.split('/'));
  const unknownTarget = path.join(root, 'DSHKnowledge', 'knowledge', ...unknownFolderRel.split('/'));
  const sourceRoot = path.join(root, '其他来源', '附录');
  const sourceFile = path.join(sourceRoot, '外部导入样例.pdf');
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.mkdirSync(path.dirname(unknownTarget), { recursive: true });
  fs.mkdirSync(sourceRoot, { recursive: true });
  fs.mkdirSync(path.join(state, 'embedding-nemotron'), { recursive: true });
  fs.writeFileSync(target, '# 外部导入样例\n\nAbstract: An imported paper stored outside D:\\Docs.\n', 'utf8');
  fs.writeFileSync(rootTarget, '# 一篇尚未归类的论文\n\n正文没有可用的领域目录。\n', 'utf8');
  fs.writeFileSync(unknownTarget, '# 另一篇尚未归类的论文\n\n自定义目录也不在策划分类中。\n', 'utf8');
  fs.writeFileSync(sourceFile, '%PDF-test-only', 'utf8');
  fs.writeFileSync(path.join(root, 'DSHKnowledge', '文献分类清单.json'), JSON.stringify({
    source_root: 'D:\\Docs',
    categories: [{ name: '05_活性材料与含能结构', total: 1, legacy: 0, new: 1 }],
    items: [{
      rel, pages: 8, chars: 9000, kind: 'imported', source_kind: 'pdf',
      source_root: sourceRoot, source_rel: '外部导入样例.pdf', batch: 'test-import-batch',
    }],
  }), 'utf8');
  fs.writeFileSync(path.join(state, 'import-manifest.json'), JSON.stringify({ sources: {} }), 'utf8');
  fs.writeFileSync(path.join(state, 'embedding-nemotron', 'manifest.json'), JSON.stringify({
    model: { id: 'TestEmbed', dim: 2048, maxLength: 2048 }, provider: 'test-provider', updatedAt: new Date().toISOString(), docs: { [rel]: { chunks: 2 } },
  }), 'utf8');
  const cache = await buildBrowserCache(root);
  const doc = cache.docs[rel];
  const rootDoc = cache.docs[rootRel];
  const unknownDoc = cache.docs[unknownFolderRel];
  assert.equal(doc.hasSource, true);
  assert.equal(doc.sourcePath, sourceFile);
  assert.equal(doc.format, 'PDF');
  assert.equal(cache.totals.withSource, 1);
  assert.equal(doc.category, '05_活性材料与含能结构');
  assert.equal(doc.domain, '活性材料与含能结构');
  // 导入器把新文献放在文献根目录。文件名不能被当作领域，否则每篇新文献
  // 都会在界面上长出一个新的“领域”筛选；未知的二级目录也不能自创领域。
  assert.equal(rootDoc.category, undefined);
  assert.equal(rootDoc.domain, '未分类');
  assert.equal(rootDoc.tags.includes('未分类'), true);
  assert.equal(rootDoc.tags.some((tag) => tag.includes('一篇尚未归类的论文')), false);
  assert.equal(unknownDoc.category, undefined);
  assert.equal(unknownDoc.domain, '未分类');
  const literature = cache.collections.find((item) => item.name === '文献');
  assert.deepEqual(literature.categories.map((item) => item.key), ['05_活性材料与含能结构']);
  assert.equal(literature.categories[0].count, 1);
  assert.equal(cache.totals.literature, 3);
  assert.equal(cache.totals.literatureCategories, 1);
});

await check('knowledge browser: lab thesis tags use the degree registry and fall back safely', async () => {
  const root = tempDir('lab-thesis-labels');
  const stateRel = 'DSHKnowledge/.workspace-library';
  const state = path.join(root, stateRel);
  const knowledge = path.join(root, 'DSHKnowledge', 'knowledge', '实验室毕业论文');
  fs.mkdirSync(knowledge, { recursive: true });
  fs.mkdirSync(path.join(state, 'embedding-nemotron'), { recursive: true });
  fs.writeFileSync(path.join(root, 'DSHKnowledge', '文献分类清单.json'), JSON.stringify({ source_root: 'D:\\Docs', categories: [], items: [] }), 'utf8');
  fs.writeFileSync(path.join(state, 'import-manifest.json'), JSON.stringify({ sources: {} }), 'utf8');
  fs.writeFileSync(path.join(state, 'embedding-nemotron', 'manifest.json'), JSON.stringify({
    model: { id: 'TestEmbed', dim: 2048, maxLength: 2048 },
    provider: 'test-provider',
    updatedAt: new Date().toISOString(),
    docs: {},
  }), 'utf8');
  const files = {
    '00_论文索引与主题归纳.md': '# 索引与主题归纳\n\n导航页。\n',
    '本科论文.md': '# 本科论文\n\n本科生毕业设计(论文)\n',
    '硕士论文.md': '# 硕士论文\n\n申请学位工学硕士\n',
    '博士论文.md': '# 博士论文\n\n申请学位工学博士\n',
    '未登记.md': '# 未登记\n\n没有登记信息的旧文档。\n',
  };
  for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(knowledge, name), text, 'utf8');
  const registryPath = path.join(state, 'lab-thesis-labels.json');
  fs.writeFileSync(registryPath, JSON.stringify({
    version: 1,
    collection: '实验室毕业论文',
    entries: {
      '实验室毕业论文/00_论文索引与主题归纳.md': { label: '论文索引', tags: ['专题索引', '实验室'] },
      '实验室毕业论文/本科论文.md': { label: '本科毕业论文' },
      '实验室毕业论文/硕士论文.md': { label: '硕士毕业论文' },
      '实验室毕业论文/博士论文.md': { label: '博士毕业论文' },
    },
  }), 'utf8');
  const cache = await buildBrowserCache(root);
  assert.equal(cache.docs['实验室毕业论文/00_论文索引与主题归纳.md'].domain, '论文索引');
  assert.equal(cache.docs['实验室毕业论文/00_论文索引与主题归纳.md'].tags.includes('专题索引'), true);
  assert.equal(cache.docs['实验室毕业论文/00_论文索引与主题归纳.md'].tags.includes('学位论文'), false);
  assert.equal(cache.docs['实验室毕业论文/本科论文.md'].domain, '本科毕业论文');
  assert.equal(cache.docs['实验室毕业论文/硕士论文.md'].domain, '硕士毕业论文');
  assert.equal(cache.docs['实验室毕业论文/博士论文.md'].domain, '博士毕业论文');
  assert.deepEqual(cache.docs['实验室毕业论文/硕士论文.md'].tags.slice(0, 2), ['学位论文', '实验室']);
  // A document absent from the registry stays visible under the old neutral label.
  assert.equal(cache.docs['实验室毕业论文/未登记.md'].domain, '实验室学位论文');
  assert.equal(cache.docs['实验室毕业论文/未登记.md'].tags.includes('学位论文'), true);
  // A broken optional overlay must never block the browser or lose documents.
  fs.writeFileSync(registryPath, '{not-json', 'utf8');
  const fallback = await buildBrowserCache(root);
  assert.equal(Object.keys(fallback.docs).length, 5);
  assert.equal(fallback.docs['实验室毕业论文/本科论文.md'].domain, '实验室学位论文');
});

await check('knowledge browser: DYNA R14 slices carry manual tags and matched chapter PDF paths', async () => {
  const root = tempDir('dyna-source-maps');
  const state = path.join(root, 'DSHKnowledge', '.workspace-library');
  const knowledgeRoot = path.join(root, 'DSHKnowledge', 'knowledge');
  const sourceRoot = path.join(root, 'R14 sources');
  fs.mkdirSync(path.join(state, 'embedding-nemotron'), { recursive: true });
  fs.writeFileSync(path.join(root, 'DSHKnowledge', '文献分类清单.json'), JSON.stringify({
    source_root: 'D:\\Docs', categories: [], items: [],
  }), 'utf8');
  fs.writeFileSync(path.join(state, 'import-manifest.json'), JSON.stringify({ sources: {} }), 'utf8');
  fs.writeFileSync(path.join(state, 'embedding-nemotron', 'manifest.json'), JSON.stringify({
    model: { id: 'TestEmbed', dim: 2048, maxLength: 2048 }, provider: 'test-provider', docs: {},
  }), 'utf8');
  const manuals = [
    ['LS-DYNA_Manual_Volume_I_R14_processed.pdf', 'dyna-manual-volume-i-r14', 'LS-DYNA Manual Volume I (R14)'],
    ['LS-DYNA_Manual_Volume_II_R14_processed.pdf', 'dyna-manual-volume-ii-r14', 'LS-DYNA Manual Volume II (R14)'],
    ['LS-DYNA_Manual_Volume_III_R14_processed.pdf', 'dyna-manual-volume-iii-r14', 'LS-DYNA Manual Volume III (R14)'],
    ['LS-DYNA_Users_Guide_processed.pdf', 'dyna-users-guide-r14', 'LS-DYNA Users Guide (R14)'],
    ['LS-DYNA_Implicit_Analysis_Guide_processed.pdf', 'dyna-implicit-analysis-guide-r14', 'LS-DYNA Implicit Analysis Guide (R14)'],
    ['LS-DYNA_LS-PrePost_Tutorials_processed.pdf', 'dyna-ls-prepost-tutorials-r14', 'LS-DYNA LS-PrePost Tutorials (R14)'],
  ];
  const expected = manuals.map(([dir, id, title]) => {
    const mdRel = `DYNA/R14/${dir}/fixture-chapter.md`;
    const mdPath = path.join(knowledgeRoot, ...mdRel.split('/'));
    const pdfPath = path.join(sourceRoot, dir, 'fixture-chapter.pdf');
    fs.mkdirSync(path.dirname(mdPath), { recursive: true });
    fs.mkdirSync(path.dirname(pdfPath), { recursive: true });
    fs.writeFileSync(mdPath, `# Fixture ${dir}\n\nA chapter slice for ${title}.\n`, 'utf8');
    fs.writeFileSync(pdfPath, '%PDF-fixture', 'utf8');
    return { mdRel, pdfPath, id, title };
  });
  // Independent notes and an unknown manual directory must not receive a manual
  // tag or a guessed source path.
  fs.writeFileSync(path.join(knowledgeRoot, 'DYNA', '常用材料参数.md'), '# 常用材料参数\n\n独立笔记。\n', 'utf8');
  const unknownMd = path.join(knowledgeRoot, 'DYNA', 'R14', 'LS-DYNA_Unknown_processed.pdf', 'unknown.md');
  fs.mkdirSync(path.dirname(unknownMd), { recursive: true });
  fs.writeFileSync(unknownMd, '# Unknown manual\n\nNo mapping.\n', 'utf8');

  const previousRoot = process.env.DSH_DYNA_SOURCE_ROOT;
  process.env.DSH_DYNA_SOURCE_ROOT = sourceRoot;
  let cache;
  try {
    cache = await buildBrowserCache(root);
  } finally {
    if (previousRoot === undefined) delete process.env.DSH_DYNA_SOURCE_ROOT;
    else process.env.DSH_DYNA_SOURCE_ROOT = previousRoot;
  }
  assert.equal(cache.totals.documents, 8);
  assert.equal(cache.totals.withSource, 6);
  for (const item of expected) {
    const doc = cache.docs[item.mdRel];
    assert.equal(doc.hasSource, true);
    assert.equal(doc.sourcePath, item.pdfPath);
    assert.equal(doc.format, 'PDF');
    assert.equal(doc.sourceGroup, item.id);
    assert.equal(doc.manualTitle, item.title);
    assert.equal(doc.tags[0], 'LS-DYNA');
    assert.equal(doc.tags.includes(item.title), true);
  }
  const note = cache.docs['DYNA/常用材料参数.md'];
  assert.equal(note.hasSource, false);
  assert.equal(note.sourcePath, null);
  assert.equal(note.sourceGroup, undefined);
  assert.equal(note.manualTitle, undefined);
  assert.equal(note.tags.includes('材料参数'), true);
  const unknown = cache.docs['DYNA/R14/LS-DYNA_Unknown_processed.pdf/unknown.md'];
  assert.equal(unknown.hasSource, false);
  assert.equal(unknown.sourceGroup, undefined);

  // Without a source root, the manual tag remains useful but the open-original
  // button is omitted (never a broken path).
  delete process.env.DSH_DYNA_SOURCE_ROOT;
  const noRoot = await buildBrowserCache(root);
  const noRootDoc = noRoot.docs[expected[0].mdRel];
  assert.equal(noRootDoc.hasSource, false);
  assert.equal(noRootDoc.sourcePath, null);
  assert.equal(noRootDoc.manualTitle, expected[0].title);
  assert.equal(noRootDoc.tags.includes(expected[0].title), true);
});

await check('bibliographic store: manual values win, suggestions stay separate, and source is out of scope', async () => {
  assert.deepEqual(BIBLIOGRAPHIC_FIELDS, ['title', 'authors', 'year', 'doi']);
  assert.equal(normalizeManualField('title', '  人工题名  '), '人工题名');
  assert.deepEqual(normalizeManualField('authors', [' 甲 ', '甲', '乙']), ['甲', '乙']);
  assert.equal(normalizeManualField('year', '2022'), 2022);
  assert.equal(normalizeManualField('year', ''), null);
  assert.equal(normalizeManualField('doi', 'https://doi.org/10.1234/ABC.1'), '10.1234/ABC.1');
  assert.equal(normalizeManualField('doi', ''), null);
  for (const [field, value] of [['source', '某刊'], ['title', '   '], ['year', '202'], ['doi', 'not-a-doi'], ['authors', ['a\nb']]]) {
    assert.throws(() => normalizeManualField(field, value), (error) => error.status === 400);
  }
  assert.deepEqual(emptyMetadataStore(), { version: 1, updatedAt: null, records: {} });

  const base = { title: '目录原题', authors: ['目录作者'], category: '01_爆炸力学与冲击波', domain: '爆炸力学与冲击波' };
  const record = {
    docId: '文献/01_爆炸力学与冲击波/a.md', originalTitle: '目录原题', originalAuthors: ['目录作者'],
    titlePolicy: 'suggest', autoVersion: 'local-rules-0.3',
    auto: {
      title: { value: '识别的新题名', status: 'accepted', confidence: 'high', warnings: [], evidence: [{ page: 1, text: '题名原文' }] },
      authors: { value: ['新作者甲', '新作者乙'], status: 'accepted', confidence: 'high', warnings: [], evidence: [] },
      year: { value: 2022, status: 'accepted', confidence: 'high', warnings: [], evidence: [] },
      doi: { value: '10.1234/new', status: 'accepted', confidence: 'high', warnings: [], evidence: [] },
    },
    manual: {},
  };
  let shown = applyBibliographicRecord(base, record);
  // A curated directory record is never silently replaced by any automatic
  // field; all accepted values stay as suggestions until explicitly saved.
  assert.equal(shown.title, '目录原题');
  assert.equal(shown.originalTitle, '目录原题');
  assert.equal(shown.metadata.suggested.title, '识别的新题名');
  assert.deepEqual(shown.metadata.suggested.authors, ['新作者甲', '新作者乙']);
  assert.equal(shown.metadata.suggested.year, 2022);
  assert.equal(shown.metadata.suggested.doi, '10.1234/new');
  assert.deepEqual(shown.authors, ['目录作者']);
  assert.equal(shown.year, null);
  assert.equal(shown.doi, null);
  assert.deepEqual(shown.metadata.autoAppliedFields, []);
  assert.equal(shown.metadata.manualFields.length, 0);

  record.manual.title = { value: '人工核准题名', updatedAt: '2026-12-24T10:00:00.000Z' };
  record.manual.year = { value: null, updatedAt: '2026-12-24T10:00:00.000Z' };
  shown = applyBibliographicRecord(base, record);
  assert.equal(shown.title, '人工核准题名');
  assert.equal(shown.originalTitle, '目录原题');
  assert.equal(shown.year, null);
  assert.deepEqual(shown.metadata.manualFields, ['title', 'year']);
  assert.equal(shown.metadata.unresolvedFields.includes('year'), false);
  const detail = bibliographicDetail(base, record);
  assert.equal(detail.fields.title.origin, 'manual');
  assert.equal(detail.fields.title.value, '人工核准题名');
  assert.equal(detail.fields.title.suggestion, '识别的新题名');
  assert.equal(detail.fields.title.auto.evidence[0].text, '题名原文');
  assert.equal(detail.fields.year.manual.value, null);
  assert.equal(detail.fields.authors.origin, 'none');
  assert.deepEqual(detail.fields.authors.value, ['目录作者']);
  assert.deepEqual(detail.fields.authors.suggestion, ['新作者甲', '新作者乙']);
  assert.equal(detail.fields.year.value, null);
  assert.equal(detail.fields.year.manual.value, null);
  assert.equal(detail.fields.doi.suggestion, '10.1234/new');
  assert.equal(Object.prototype.hasOwnProperty.call(detail.fields, 'source'), false);
  // Automatic choices still apply directly to unclassified/root literature.
  const autoShown = applyBibliographicRecord({ title: '旧题名', authors: [] }, { ...record, manual: {}, titlePolicy: 'auto' });
  assert.equal(autoShown.title, '识别的新题名');
  assert.deepEqual(autoShown.authors, ['新作者甲', '新作者乙']);
  assert.equal(autoShown.year, 2022);
  assert.equal(autoShown.doi, '10.1234/new');
  assert.deepEqual(autoShown.metadata.autoAppliedFields, ['title', 'authors', 'year', 'doi']);
  // Unresolved fields leave the old card title/authors intact and leave unknown year/DOI blank.
  const unresolved = bibliographicDetail({ title: '旧题名', authors: ['旧作者'] }, {
    docId: '文献/x.md', originalTitle: '旧题名', originalAuthors: ['旧作者'], titlePolicy: 'auto',
    auto: { title: { status: 'abstained', value: null }, authors: { status: 'abstained' }, year: { status: 'abstained' }, doi: { status: 'abstained' } },
    manual: {},
  });
  assert.equal(unresolved.fields.title.value, '旧题名');
  assert.equal(unresolved.fields.authors.value.join(','), '旧作者');
  assert.equal(unresolved.fields.year.value, null);
  assert.equal(unresolved.fields.doi.value, null);
  assert.deepEqual(unresolved.unresolvedFields, ['title', 'authors', 'year', 'doi']);
});

await check('knowledge browser: local bibliographic recognition batches, keeps manual edits, and updates every display without touching originals', async () => {
  const root = tempDir('biblio-browser');
  const state = path.join(root, 'DSHKnowledge', '.workspace-library');
  const sources = path.join(root, '原始文献');
  fs.mkdirSync(sources, { recursive: true });
  fs.mkdirSync(path.join(state, 'embedding-nemotron'), { recursive: true });
  const ids = [];
  for (let i = 0; i < 25; i += 1) {
    ids.push(i === 1 ? '文献/01_爆炸力学与冲击波/doc-01.md' : `文献/doc-${String(i).padStart(2, '0')}.md`);
  }
  for (let i = 0; i < ids.length; i += 1) {
    const target = path.join(root, 'DSHKnowledge', 'knowledge', ...ids[i].split('/'));
    fs.mkdirSync(path.dirname(target), { recursive: true });
    const oldTitle = i === 1 ? '旧目录题名' : `原题-${String(i).padStart(2, '0')}`;
    fs.writeFileSync(target, `# ${oldTitle}\n\n正文内容不参与显示覆盖，也绝不被修改。\n`, 'utf8');
    fs.writeFileSync(path.join(sources, `${i}.pdf`), `%PDF-test-original-${i}`, 'utf8');
  }
  const catalog = {
    source_root: sources,
    categories: [{ name: '01_爆炸力学与冲击波', total: 1, legacy: 0, new: 1 }],
    items: ids.map((rel, i) => ({
      rel, pages: 2, chars: 40, kind: 'imported', source_kind: 'pdf',
      source_root: sources, source_rel: `${i}.pdf`, batch: 'test-metadata-batch',
    })),
  };
  fs.writeFileSync(path.join(root, 'DSHKnowledge', '文献分类清单.json'), JSON.stringify(catalog), 'utf8');
  fs.writeFileSync(path.join(state, 'import-manifest.json'), JSON.stringify({ sources: {} }), 'utf8');
  const embeddingManifest = JSON.stringify({
    model: { id: 'TestEmbed', dim: 2048, maxLength: 2048 }, provider: 'test-provider', updatedAt: new Date().toISOString(),
    docs: Object.fromEntries(ids.map((rel) => [rel, { chunks: 1 }])),
  });
  fs.writeFileSync(path.join(state, 'embedding-nemotron', 'manifest.json'), embeddingManifest, 'utf8');
  const digest = (value) => createHash('sha256').update(value).digest('hex');
  const beforeDocs = new Map(ids.map((rel) => [rel, digest(fs.readFileSync(path.join(root, 'DSHKnowledge', 'knowledge', ...rel.split('/'))))]));
  const beforeSources = new Map(ids.map((_, i) => [i, digest(fs.readFileSync(path.join(sources, `${i}.pdf`)))]));

  let releaseFirst;
  const firstGate = new Promise((resolve) => { releaseFirst = resolve; });
  let signalEntered;
  const entered = new Promise((resolve) => { signalEntered = resolve; });
  const workerCalls = [];
  let failSecondOnce = true;
  let callNumber = 0;
  const makeResult = (job) => {
    const i = Number(job.id.match(/doc-(\d+)/u)[1]);
    const curated = job.id.includes('01_爆炸力学与冲击波');
    const value = curated ? '建议题名-人工核对' : `新题名-${String(i).padStart(2, '0')}`;
    return {
      title: { value, status: 'accepted', confidence: 'high', warnings: [], evidence: [{ page: 1, bbox: [10, 20, 100, 40], text: `印刷题名：${value}` }] },
      authors: { value: ['新作者甲', '新作者乙'], status: 'accepted', confidence: 'high', warnings: [], evidence: [] },
      year: { value: 2024, status: 'accepted', confidence: 'high', warnings: [], evidence: [] },
      doi: { value: `10.1234/test.${i}`, status: 'accepted', confidence: 'high', warnings: [], evidence: [] },
      source: { value: '不应保存的刊名', status: 'accepted', confidence: 'high', warnings: [], evidence: [] },
    };
  };
  const browser = new KnowledgeBrowser({
    workspaceRoot: root,
    knowledge: { refresh: async () => {} },
    ingest: {
      status: async () => ({
        embedding: {
          model: { id: 'TestEmbed', dim: 2048, maxLength: 2048 }, indexed_provider: 'test-provider', ready: true,
          model_available: true, python_available: true, documents: 25, chunks: 25, vector_bytes: 1000,
          updated_at: new Date().toISOString(), reranker: { enabled: false, available: false, model_id: null, max_length: null, candidates: 20 },
        }, ocr: { available: true, engine: 'test-ocr' }, issues: [],
      }),
      runWorker: async (worker, args) => {
        assert.equal(worker, 'metadata_worker.py');
        assert.equal(args[0], '--jobs');
        const jobs = JSON.parse(fs.readFileSync(args[1], 'utf8')).jobs;
        workerCalls.push(jobs.map((job) => job.id));
        callNumber += 1;
        if (callNumber === 1) { signalEntered(); await firstGate; }
        if (callNumber === 2 && failSecondOnce) { failSecondOnce = false; throw new Error('模拟第二批识别失败'); }
        const results = Object.fromEntries(jobs.map((job) => [job.id, makeResult(job)]));
        fs.writeFileSync(args[3], JSON.stringify({ version: 'local-rules-0.3', results }), 'utf8');
      },
    },
  });

  // Merely opening the overview starts local recognition in the background.
  const firstOverview = await browser.overview();
  assert.equal(firstOverview.metadata.total, 25);
  assert.equal(firstOverview.metadata.pending, 25);
  await entered;
  const running = browser.metadataPromise;
  assert.equal(Boolean(running), true);
  const whileRunning = await browser.metadataStatus();
  assert.equal(whileRunning.running, true);
  assert.equal(whileRunning.total, 25);
  assert.equal(whileRunning.processed, 0);
  assert.equal(workerCalls.length, 1);
  assert.equal(workerCalls[0].length, 24);

  // A human edit arrives while the first batch is still running. It must win
  // after the worker saves its own result, and its confirmed-empty year stays null.
  const saved = await browser.saveMetadata({ id: ids[0], fields: { title: '人工核准题名', year: '' } });
  assert.equal(saved.document.title, '人工核准题名');
  assert.equal(saved.document.year, null);
  assert.equal(saved.document.metadata.fields.title.origin, 'manual');
  assert.equal(saved.document.metadata.fields.year.manual.value, null);
  releaseFirst();
  const failed = await running;
  assert.match(failed.error, /模拟第二批识别失败/u);
  assert.equal(failed.running, false);
  assert.equal(failed.total, 25);
  assert.equal(failed.pending, 1);
  assert.equal(failed.processed, 24);
  assert.deepEqual(workerCalls.map((batch) => batch.length), [24, 1]);
  assert.deepEqual(workerCalls[1], [ids[24]]);
  assert.match(browser.metadataState.error, /模拟第二批识别失败/u);
  // Earlier batches were saved before the failure; their display values are
  // applied immediately rather than hidden until a retry succeeds.
  assert.equal(browser.cached.docs[ids[2]].title, '新题名-02');
  assert.deepEqual(browser.cached.docs[ids[2]].authors, ['新作者甲', '新作者乙']);
  assert.equal(browser.cached.docs[ids[24]].title, '原题-24');

  // The first 24 results survive a later batch failure; the manual title was
  // not overwritten, and the worker's source field was deliberately dropped.
  let store = await readMetadataStore(state);
  assert.equal(Object.keys(store.records).length, 24);
  assert.equal(store.records[ids[0]].manual.title.value, '人工核准题名');
  assert.equal(store.records[ids[0]].auto.title.value, '新题名-00');
  assert.equal(store.records[ids[0]].manual.year.value, null);
  assert.equal(Object.prototype.hasOwnProperty.call(store.records[ids[0]].auto, 'source'), false);
  assert.equal(store.records[ids[1]].titlePolicy, 'suggest');
  assert.equal(store.records[ids[1]].auto.title.value, '建议题名-人工核对');
  assert.equal(Object.prototype.hasOwnProperty.call(store.records[ids[24]] || {}, 'docId'), false);

  // Retrying through the same run endpoint only processes the one pending PDF.
  const retried = await browser.metadataRun({ force: false });
  assert.equal(retried.ok, true);
  assert.equal(retried.metadata.error, null);
  assert.equal(retried.metadata.running, false);
  assert.equal(retried.metadata.total, 25);
  assert.equal(retried.metadata.processed, 25);
  assert.equal(retried.metadata.pending, 0);
  assert.deepEqual(workerCalls.map((batch) => batch.length), [24, 1, 1]);
  assert.deepEqual(workerCalls[2], [ids[24]]);
  assert.equal((await browser.metadataStatus()).pending, 0);

  // Cards/cache, detail, and remote-search hits all use the same display value.
  const manualDoc = browser.cached.docs[ids[0]];
  assert.equal(manualDoc.title, '人工核准题名');
  assert.equal(manualDoc.originalTitle, '原题-00');
  assert.deepEqual(manualDoc.authors, ['新作者甲', '新作者乙']);
  assert.equal(manualDoc.year, null);
  assert.equal(manualDoc.doi, '10.1234/test.0');
  const curatedDoc = browser.cached.docs[ids[1]];
  assert.equal(curatedDoc.title, '旧目录题名');
  assert.equal(curatedDoc.originalTitle, '旧目录题名');
  assert.equal(curatedDoc.metadata.suggested.title, '建议题名-人工核对');
  assert.equal(curatedDoc.metadata.autoAppliedFields.includes('title'), false);
  assert.equal(curatedDoc.metadata.autoAppliedFields.length, 0);
  assert.deepEqual(curatedDoc.authors, []);
  assert.equal(curatedDoc.year, null);
  assert.equal(curatedDoc.doi, null);
  assert.deepEqual(curatedDoc.metadata.suggested.authors, ['新作者甲', '新作者乙']);
  assert.equal(curatedDoc.metadata.suggested.year, 2024);
  assert.equal(curatedDoc.metadata.suggested.doi, '10.1234/test.1');
  assert.equal(browser.cached.docs[ids[24]].title, '新题名-24');
  const manualDetail = await browser.document(ids[0]);
  assert.equal(manualDetail.title, '人工核准题名');
  assert.equal(manualDetail.metadata.fields.title.origin, 'manual');
  assert.equal(manualDetail.metadata.fields.title.auto.evidence[0].text, '印刷题名：新题名-00');
  assert.equal(Object.prototype.hasOwnProperty.call(manualDetail.metadata.fields, 'source'), false);
  const curatedDetail = await browser.document(ids[1]);
  assert.equal(curatedDetail.title, '旧目录题名');
  assert.equal(curatedDetail.metadata.fields.title.origin, 'original');
  assert.equal(curatedDetail.metadata.fields.title.suggestion, '建议题名-人工核对');
  assert.equal(curatedDetail.metadata.fields.title.auto.evidence[0].text, '印刷题名：建议题名-人工核对');
  assert.deepEqual(curatedDetail.metadata.fields.authors.suggestion, ['新作者甲', '新作者乙']);
  assert.equal(curatedDetail.metadata.fields.year.suggestion, 2024);
  assert.equal(curatedDetail.metadata.fields.doi.suggestion, '10.1234/test.1');
  // A person can adopt a curated suggestion; only that explicit save makes
  // it a confirmed display value.
  const adoptedCurated = await browser.saveMetadata({ id: ids[1], fields: {
    title: '建议题名-人工核对', authors: ['新作者甲', '新作者乙'], year: '2024', doi: '10.1234/test.1',
  } });
  assert.equal(adoptedCurated.document.title, '建议题名-人工核对');
  assert.deepEqual(adoptedCurated.document.authors, ['新作者甲', '新作者乙']);
  assert.equal(adoptedCurated.document.year, 2024);
  assert.equal(adoptedCurated.document.doi, '10.1234/test.1');
  assert.deepEqual(adoptedCurated.overview.docs[ids[1]].metadata.manualFields, ['title', 'authors', 'year', 'doi']);
  browser.ingest.embedding = { async search(options) {
    return {
      action: 'searched', mode: options.mode, results: [{ path: ids[0], title: '旧向量块里的题名', snippet: '命中正文', score: 0.3 }],
      semantic_chunks: 1, semantic_candidates: 1, lexical_matches: 0, reranked: false, rerank_candidates: 0, took_ms: 1,
    };
  } };
  const searched = await browser.search({ query: '命中正文', mode: 'semantic', collection: '文献', limit: 2 });
  assert.equal(searched.results[0].title, '人工核准题名');
  assert.equal(searched.results[0].originalTitle, '原题-00');
  assert.deepEqual(searched.results[0].authors, ['新作者甲', '新作者乙']);

  // Undo is per explicit fields and returns to the automatic suggestion (or
  // the directory original for a curated title), never to a blindly cleared card.
  const resetAll = await browser.resetMetadata({ id: ids[1], fields: ['title'] });
  assert.equal(resetAll.document.title, '旧目录题名'); // title was never manually adopted
  const resetManual = await browser.resetMetadata({ id: ids[0], fields: ['title', 'year'] });
  assert.equal(resetManual.document.title, '新题名-00');
  assert.equal(resetManual.document.year, 2024);
  assert.deepEqual(resetManual.document.metadata.manualFields, []);
  assert.equal(resetManual.document.metadata.fields.title.origin, 'auto');
  const afterReset = await readMetadataStore(state);
  assert.equal(afterReset.records[ids[0]].auto.title.value, '新题名-00');
  assert.equal(Object.keys(afterReset.records[ids[0]].manual).length, 0);

  // Unsupported fields, invalid values, and missing targets are rejected.
  await assert.rejects(() => browser.saveMetadata({ id: ids[0], fields: { source: '某刊' } }), (error) => error.status === 400);
  await assert.rejects(() => browser.saveMetadata({ id: ids[0], fields: { title: '   ' } }), (error) => error.status === 400);
  await assert.rejects(() => browser.saveMetadata({ id: ids[0], fields: { year: '20x4' } }), (error) => error.status === 400);
  await assert.rejects(() => browser.resetMetadata({ id: '文献/not-found.md', fields: ['title'] }), (error) => error.status === 404);

  // Both metadata-status and the underlying route surface report the same state.
  const routes = [];
  registerKnowledgeBrowser({ register(route) { routes.push(route); return () => {}; } }, browser, console);
  const statusRoute = routes.find((route) => route.path === '/api/workspace-library/metadata-status');
  const statusResponse = await statusRoute.resource(new Request('http://local/api/workspace-library/metadata-status'));
  assert.equal(statusResponse.status, 200);
  const statusBody = await statusResponse.json();
  assert.equal(statusBody.total, 25);
  assert.equal(statusBody.pending, 0);
  assert.equal(statusBody.processed, 25);
  assert.equal(statusBody.rulesVersion, 'local-rules-0.3');

  // Source PDFs, Markdown bodies and the vector manifest/weights are untouched.
  for (const rel of ids) {
    assert.equal(digest(fs.readFileSync(path.join(root, 'DSHKnowledge', 'knowledge', ...rel.split('/')))), beforeDocs.get(rel));
  }
  for (let i = 0; i < ids.length; i += 1) {
    assert.equal(digest(fs.readFileSync(path.join(sources, `${i}.pdf`))), beforeSources.get(i));
  }
  assert.equal(fs.readFileSync(path.join(state, 'embedding-nemotron', 'manifest.json'), 'utf8'), embeddingManifest);
  assert.equal(fs.existsSync(path.join(state, 'embedding-nemotron', 'vectors.f32')), false);
});

await check('extractor: OCR inline image payloads are discarded before text is trimmed', () => {
  const code = fs.readFileSync(path.join(pluginDir, 'py', 'extract_worker.py'), 'utf8');
  assert.equal(code.includes('!\\[[^\\]]*\\]\\(data:image/[^)]*\\)'), true);
  assert.equal(code.includes('data:image/[A-Za-z0-9.+-]+;base64,[A-Za-z0-9+/=]+'), true);
  // Exercise the Python helper with the bundled runtime that ships with DSH;
  // the rest of the suite remains dependency-free.
  const python = path.resolve(path.dirname(process.execPath), '..', '..', 'python', 'python.exe');
  if (fs.existsSync(python)) {
    const script = [
      `import sys; sys.path.insert(0, ${JSON.stringify(path.join(pluginDir, 'py'))})`,
      'import extract_worker as worker',
      "text = worker.clean_text('前文\\n\\n![](data:image/webp;base64,QUJDRA==)\\n\\n后文')",
      "assert '前文' in text and '后文' in text and 'data:image' not in text",
      "assert 'OCR 识别到的图像已省略' in text",
      "print('ok')",
    ].join('\n');
    const result = spawnSync(python, ['-X', 'utf8', '-c', script], { encoding: 'utf8', env: { ...process.env, PYTHONIOENCODING: 'utf-8' } });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout.trim(), 'ok');
  }
});

await check('MinerU lifecycle: import uses a plugin-owned API server with preloaded models and forwards its URL to extraction', () => {
  const runtime = fs.readFileSync(path.join(pluginDir, 'src', 'model-runtime.js'), 'utf8');
  const ingest = fs.readFileSync(path.join(pluginDir, 'src', 'ingest-service.js'), 'utf8');
  const extractor = fs.readFileSync(path.join(pluginDir, 'py', 'extract_worker.py'), 'utf8');
  assert.equal(runtime.includes("'api-server', '--host', '127.0.0.1', '--port', String(port)"), true);
  assert.equal(runtime.includes("'--preload-models'"), true);
  assert.equal(runtime.includes('${apiUrl}/v1/health'), true);
  assert.equal(runtime.includes('taskkill.exe'), true);
  assert.equal(runtime.includes("['server', 'start']"), false);
  assert.equal(ingest.includes('mineruApiUrl: this.modelRuntime?.mineruUrl ?? null'), true);
  assert.equal(extractor.includes('command.extend(["--remote-url", str(api_url)])'), true);
  assert.equal(extractor.includes('mineru_api_url=job.get("mineruApiUrl")'), true);
});

await check('citation quality: numeric citations are mapped to claims, ignore code, and screen evidence overlap', async () => {
  const answer = '结论一[1]。结论二[2,3]。\n```js\nconst ignored = [9];\n```\n这段不受事实支持[1-2]。';
  const claims = extractCitedClaims(answer);
  assert.deepEqual(claims.map((item) => item.source), [1, 2, 3, 1, 2]);
  assert.equal(claims[0].claim.startsWith('结论一'), true);
  assert.equal(claims.some((item) => item.source === 9), false);
  const trailing = extractCitedClaims('第一句已经结束。[2]\n\n第二句紧贴引用[1]。\n\n第三句。[9]');
  assert.deepEqual(trailing.map((item) => item.source), [2, 1, 9]);
  assert.deepEqual(trailing.map((item) => item.claim.startsWith('第一句') || item.claim.startsWith('第二句') || item.claim.startsWith('第三句')), [true, true, true]);
  const linked = '结论一[1](<D:/知识库/证据一.md#L3>)。结论二[2,3](<D:/知识库/证据二.md#L8>)，引用范围[1-2](<D:/知识库/证据一.md#L3>)。';
  const linkedClaims = extractCitedClaims(linked);
  assert.deepEqual(linkedClaims.map((item) => item.source), [1, 2, 3, 1, 2]);
  assert.deepEqual(linkedClaims.map((item) => item.claim), ['结论一', '结论二', '结论二', '引用范围', '引用范围']);
  const attribution = extractCitedClaims('文献[1]表明，抗拉强度由 100 MPa 增至 300 MPa，增长了 300%。');
  assert.equal(attribution.length, 1);
  assert.equal(attribution[0].claim, '文献表明,抗拉强度由 100 MPa 增至 300 MPa,增长了 300%。');
  const attributionCheck = await checkCitations({
    answer: '文献[1]表明，抗拉强度由 100 MPa 增至 300 MPa，增长了 300%。', query: '抗拉强度', requestedMode: 'lexical',
    results: [{ path: 'a.md', title: '甲', line: 5, snippet: '文献表明，抗拉强度由 100 MPa 增至 300 MPa，增长了 200%。' }],
  });
  assert.equal(attributionCheck.citations[0].arithmetic_check.checks.length, 1);
  assert.equal(attributionCheck.citations[0].arithmetic_check.checks[0].status, 'mismatch');
  assert.equal(attributionCheck.trust_checks.status, 'manual_review_required');
  const alloySeries = await checkCitations({
    answer: '该合金属于 7 系铝合金。[1]', query: '铝合金系别', requestedMode: 'lexical',
    results: [{ path: 'a.md', title: '甲', line: 1, snippet: '该合金属于 7075 铝合金。' }],
  });
  assert.equal(alloySeries.citations[0].evidence_match.numeric_consistent, null);
  assert.equal(alloySeries.citations[0].match_warning, undefined);
  assert.equal(alloySeries.citations[0].assessment, 'strong_overlap');
  const results = [
    { path: '测试/证据一.md', title: '证据一', line: 3, snippet: '结论一 说明对象的主要性能与实验结果。' },
    { path: '测试/证据二.md', title: '证据二', line: 8, snippet: '无关的天气记录。' },
  ];
  const checked = await checkCitations({ answer, query: '测试问题', results, requestedMode: 'lexical' });
  assert.equal(checked.citations_found, 5);
  assert.equal(checked.summary.strong_overlap + checked.summary.partial_overlap + checked.summary.weak_or_unsupported + checked.summary.citation_out_of_range, 5);
  assert.equal(checked.citations.find((item) => item.source === 3).assessment, 'citation_out_of_range');
  assert.equal(checked.citations.some((item) => item.assessment === 'strong_overlap' || item.assessment === 'partial_overlap'), true);
  assert.equal(checked.citations[0].evidence.path, '测试/证据一.md');
  const linkedChecked = await checkCitations({ answer: linked, query: '测试问题', results, requestedMode: 'lexical' });
  assert.equal(linkedChecked.citations_found, 5);
  assert.equal(linkedChecked.citations[0].evidence.path, '测试/证据一.md');
  const generic = await checkCitations({
    answer: '活性破片全部采用3D打印工艺制造。[1]',
    query: '测试问题', requestedMode: 'lexical',
    results: [{ path: '测试/背景.md', title: '背景', line: 1, snippet: '研究表明，活性破片的配方与制备是主要方向，活性破片撞击目标后具有动能侵彻作用，但该段没有提到增材制造。'.repeat(2) }],
  });
  assert.equal(generic.citations[0].assessment, 'weak_or_unsupported', 'shared topic words alone must not count as support for a specific unsupported claim');
  const fakeEmbedding = {
    dim: 2, formatQuery: (query) => query,
    embedTexts: async () => Buffer.from(new Float32Array([1, 0, 1, 0]).buffer),
  };
  const semantic = await checkCitations({
    answer: '语义近似结果[1]。', query: '语义测试', requestedMode: 'hybrid', embedding: fakeEmbedding,
    results: [{ path: '测试/语义.md', title: '语义', line: 1, snippet: '材料试验显示出明显变化。' }],
  });
  assert.equal(semantic.citations[0].semantic_similarity, 1);
  assert.equal(semantic.citations[0].assessment, 'strong_overlap');
  await assert.rejects(() => checkCitations({ answer: '   ', query: 'x', results }), /answer/);
});

await check('evidence sentence locator: exact quotes and line offsets, context support, numeric and polarity guards', async () => {
  const primaryText = '前言介绍材料的背景。\n活性破片在高速撞击下发生化学反应并释放能量。\n该活性破片的射速可调节至每分钟1200发，在同类试验中表现稳定。';
  const evidence = {
    schema: 'workspace-evidence-v1', path: '测试/材料.md', chunk_index: 2, start_line: 10, end_line: 12, text: primaryText,
  };
  const contextText = '玄武岩纤维增强铝基复合材料界面的结合机理主要包括机械啮合与化学键合。下一段讨论其他工艺。';
  const context = {
    schema: 'workspace-evidence-v1', path: '测试/材料.md', chunk_index: 3, start_line: 44, end_line: 44, text: contextText,
  };
  const result = { path: '测试/材料.md', title: '材料', line: 11, snippet: primaryText, evidence, evidence_context: [context] };
  const grounded = matchEvidenceSpans('活性破片高速撞击是否发生化学反应', result);
  assert.equal(grounded.status, 'matched');
  assert.equal(grounded.source, 'primary');
  assert.equal(grounded.quote, '活性破片在高速撞击下发生化学反应并释放能量。');
  assert.equal(grounded.start_line, 11);
  assert.equal(grounded.end_line, 11);
  assert.equal(primaryText.slice(grounded.start_char, grounded.end_char), grounded.quote);
  assert.equal(grounded.numeric_consistent, null);
  assert.equal(grounded.negation_conflict, null);
  const adjacent = matchEvidenceSpans('玄武岩纤维增强铝基复合材料的界面结合机理是什么', result);
  assert.equal(adjacent.source, 'context');
  assert.equal(adjacent.chunk_index, 3);
  assert.equal(adjacent.start_line, 44);
  assert.equal(adjacent.end_line, 44);
  assert.equal(contextText.slice(adjacent.start_char, adjacent.end_char), adjacent.quote);
  assert.equal(adjacent.quote.startsWith('玄武岩纤维增强铝基复合材料界面的结合机理'), true);
  const supportingText = '另一段补充证据指出石墨烯涂层耐蚀温度达到650摄氏度。后续试验仍在进行。';
  const supporting = {
    schema: 'workspace-evidence-v1', path: '测试/材料.md', chunk_index: 8, start_line: 88, end_line: 89, text: supportingText,
  };
  const supplemented = { ...result, supporting_evidence: [supporting] };
  const supportMatch = matchEvidenceSpans('石墨烯涂层耐蚀温度是否达到650摄氏度', supplemented);
  assert.equal(supportMatch.status, 'matched');
  assert.equal(supportMatch.source, 'supporting');
  assert.equal(supportMatch.chunk_index, 8);
  assert.equal(supportMatch.start_line, 88);
  assert.equal(supportMatch.end_line, 88);
  assert.equal(supportingText.slice(supportMatch.start_char, supportMatch.end_char), supportMatch.quote);
  assert.equal(supportMatch.numeric_consistent, true);
  const supportingChecked = await checkCitations({
    answer: '石墨烯涂层的耐蚀温度达到650摄氏度。[1]', query: '石墨烯涂层耐蚀温度达到650摄氏度',
    requestedMode: 'lexical', results: [supplemented],
  });
  assert.equal(supportingChecked.citations[0].evidence_match.source, 'supporting');
  assert.equal(supportingChecked.citations[0].evidence_match.numeric_consistent, true);
  assert.equal(supportingChecked.citations[0].assessment, 'strong_overlap');
  const polarity = await checkCitations({
    answer: '活性破片在低速撞击下不会发生反应并保持稳定。[1]', query: '测试', requestedMode: 'lexical', results: [result],
  });
  assert.equal(polarity.citations[0].evidence_match.negation_conflict, true);
  assert.equal(polarity.citations[0].evidence_match.query_negated, true);
  assert.equal(polarity.citations[0].evidence_match.evidence_negated, false);
  assert.equal(polarity.citations[0].assessment, 'weak_or_unsupported');
  assert.match(polarity.citations[0].match_warning, /肯定\/否定/);
  const wrongNumber = await checkCitations({
    answer: '活性破片以每分钟3500发的射速发射。[1]', query: '测试', requestedMode: 'lexical', results: [result],
  });
  assert.equal(wrongNumber.citations[0].evidence_match.numeric_consistent, false);
  assert.deepEqual(wrongNumber.citations[0].evidence_match.missing_numbers, ['3500']);
  assert.equal(wrongNumber.citations[0].assessment, 'weak_or_unsupported');
  assert.match(wrongNumber.citations[0].match_warning, /3500/);
  assert.equal(wrongNumber.trust_checks.status, 'manual_review_required');
  assert.match(wrongNumber.trust_checks.guidance, /数字缺失/);
  const rightNumber = await checkCitations({
    answer: '活性破片的射速可调节至每分钟1200发。[1]', query: '活性破片的射速可调节至每分钟1200发', requestedMode: 'lexical', results: [result],
  });
  assert.equal(rightNumber.citations[0].evidence_match.numeric_consistent, true);
  assert.equal(rightNumber.citations[0].evidence_match.quote.includes('1200'), true);
  assert.equal(rightNumber.citations[0].assessment, 'strong_overlap');
  assert.equal(rightNumber.trust_checks.status, 'no_rule_triggered');
  const fallback = await checkCitations({
    answer: '结论一[1]。', query: '结论一', requestedMode: 'lexical',
    results: [{ path: '测试/旧证据.md', snippet: '结论一' }],
  });
  assert.equal(fallback.citations[0].evidence_match.source, 'snippet');
  assert.equal(fallback.citations[0].evidence_match.quote, '结论一');
});

await check('citation quality: distinguish explicit abstention from an apparently confident uncited answer', async () => {
  const evidence = [{ path: '测试/材料.md', title: '测试', line: 2, snippet: '本报告仅统计了实验室耗材采购清单。' }];
  const abstained = await checkCitations({
    answer: '现有证据不足，无法确认该指标。', query: '该指标 数据', requestedMode: 'lexical', results: evidence,
  });
  assert.equal(abstained.citations_found, 0);
  assert.equal(abstained.trust_checks.status, 'no_rule_triggered');
  assert.equal(abstained.trust_checks.abstention_check.abstention_detected, true);
  assert.equal(abstained.trust_checks.abstention_check.warning, '');
  assert.match(abstained.trust_checks.guidance, /拒答/);
  const uncited = await checkCitations({
    answer: '该合金在 600℃ 下仍保持 900 MPa 的屈服强度。', query: '合金高温屈服强度', requestedMode: 'lexical', results: evidence,
  });
  assert.equal(uncited.citations_found, 0);
  assert.equal(uncited.trust_checks.status, 'manual_review_required');
  assert.equal(uncited.trust_checks.abstention_check.abstention_detected, false);
  assert.match(uncited.trust_checks.abstention_check.warning, /未审查任何陈述/);
  assert.match(uncited.trust_checks.guidance, /没有可核对/);
});

await check('trust guards: recompute explicit percentages and flag cross-source numeric disagreement', async () => {
  const wrong = checkArithmeticClaims('原文称孔径由 30.73 mm 增至 36.89 mm，增大 28.0%。');
  assert.equal(wrong.checked, 1);
  assert.equal(wrong.mismatches, 1);
  assert.equal(wrong.checks[0].computed_percent, 20.0456);
  assert.equal(wrong.checks[0].status, 'mismatch');
  assert.equal(checkArithmeticClaims('从 200 mm 增至 220 mm，增大 10.0%。').mismatches, 0);
  assert.equal(checkArithmeticClaims('由 100 mm 降至 80 mm，降低 20%。').mismatches, 0);
  assert.equal(checkArithmeticClaims('温度从 25°C 升至 30°C，提高 20%。').mismatches, 0);
  assert.equal(checkArithmeticClaims('数值从 100 增至 120，却称降低 16.7%。').checks[0].direction_conflict, true);
  assert.equal(checkArithmeticClaims('该材料导热系数提高 20%，但未给出前后数值。').checked, 0);

  const sentence = '10 mm 厚 UHMWPE 板的弹道极限约为 330 m/s。';
  const alternative = '相同 10 mm 厚 UHMWPE 板的弹道极限约为 820 m/s。';
  const first = { path: '测试/计算.md', title: '计算', line: 5, snippet: sentence, evidence: { schema: 'workspace-evidence-v1', path: '测试/计算.md', chunk_index: 0, start_line: 5, end_line: 5, text: sentence } };
  const second = { path: '测试/实验.md', title: '实验', line: 9, snippet: alternative, evidence: { schema: 'workspace-evidence-v1', path: '测试/实验.md', chunk_index: 0, start_line: 9, end_line: 9, text: alternative } };
  const conflictResult = await checkCitations({
    answer: '10 mm 厚 UHMWPE 板的弹道极限约为 330 m/s。[1]', query: '10 mm UHMWPE 板弹道极限',
    results: [first, second], requestedMode: 'lexical',
  });
  assert.equal(conflictResult.citations[0].numeric_source_conflicts.length, 1);
  assert.equal(conflictResult.citations[0].numeric_source_conflicts[0].other_source, 2);
  assert.match(conflictResult.citations[0].numeric_source_conflicts[0].other_value, /820/);
  assert.equal(conflictResult.citations[0].assessment, 'partial_overlap');
  assert.equal(conflictResult.trust_checks.status, 'manual_review_required');
  assert.equal(conflictResult.trust_checks.arithmetic.mismatches, 0);
  assert.equal(numericEvidenceConflicts('无数字的陈述', 1, [first, second]).length, 0);
  assert.equal(numericEvidenceConflicts('板弹道极限约为 330 m/s', 1, [{ ...first, snippet: '板弹道极限约为 330 m/s。', evidence: undefined }, { ...second, snippet: '板弹道极限约为 330 m/s，误差范围内一致。', evidence: undefined }]).length, 0);

  const arithmeticResult = await checkCitations({
    answer: '原文称孔径由 30.73 mm 增至 36.89 mm，增大 28.0%。[1]', query: '孔径 30.73 36.89',
    results: [{ path: '测试/原文.md', title: '原文', line: 7, snippet: '原文称孔径由 30.73 mm 增至 36.89 mm，增大 28.0%。' }], requestedMode: 'lexical',
  });
  assert.equal(arithmeticResult.trust_checks.arithmetic.mismatches, 1);
  assert.match(arithmeticResult.citations[0].arithmetic_warning, /20\.0456|20\.05/);
  assert.equal(arithmeticResult.trust_checks.status, 'manual_review_required');

  // Regressions found by the independent v1.19.0-rc.1 guard audit.
  const unitMismatch = checkArithmeticClaims('试样长度由 100 cm 增至 120 mm，增长了 20%。');
  assert.equal(unitMismatch.mismatches, 1);
  assert.equal(unitMismatch.checks[0].reason, 'unit_mismatch');
  assert.equal(unitMismatch.checks[0].status, 'mismatch');
  const negativeBase = checkArithmeticClaims('温度由 -10℃ 升至 20℃，升高了 100%。');
  assert.equal(negativeBase.checks[0].from, -10);
  assert.equal(negativeBase.checks[0].reason, 'non_positive_base');
  assert.equal(negativeBase.checks[0].status, 'mismatch');
  assert.equal(checkArithmeticClaims('产量由 0 增至 20，增长了 20%。').checked, 0);

  const rangeClaim = '该批次合格率为 20%–30%。[1]';
  const rangeResult = await checkCitations({
    answer: rangeClaim, query: '该批次合格率', requestedMode: 'lexical',
    results: [
      { path: '测试/区间甲.md', line: 1, snippet: '该批次合格率为 20%–30%。' },
      { path: '测试/区间乙.md', line: 2, snippet: '另一报告给出该批次合格率为 25%。' },
    ],
  });
  assert.equal(rangeResult.trust_checks.numeric_source_conflicts.length, 0);
  assert.equal(rangeResult.citations[0].assessment, 'strong_overlap');

  const tempSources = [
    { path: '测试/负温.md', line: 1, snippet: '试验温度控制在 -40℃。' },
    { path: '测试/正温.md', line: 2, snippet: '另一实验室将试验温度控制在 40℃。' },
  ];
  const tempResult = await checkCitations({ answer: '试验温度控制在 -40℃。[1]', query: '试验温度', results: tempSources, requestedMode: 'lexical' });
  assert.equal(tempResult.trust_checks.numeric_source_conflicts[0].other_value, '40℃');
  assert.equal(tempResult.trust_checks.status, 'manual_review_required');

  // v2.1.0 review regression: tolerance must expand both ends of an interval
  // by magnitude, never multiply a negative endpoint by 1.02/0.98. Equal
  // negative temperatures are agreement, not a conflict; opposite signs and
  // out-of-tolerance values still conflict.
  const cold = (path, snippet) => ({ path, line: 1, snippet });
  const sameCold = [cold('测试/冷库甲.md', '冷库样品储存温度为 -20 ℃。'), cold('测试/冷库乙.md', '冷库样品储存温度为 -20 ℃。')];
  assert.equal(numericEvidenceConflicts('冷库样品储存温度为 -20 ℃。', 1, sameCold).length, 0);
  assert.equal(numericEvidenceConflicts('冷库样品储存温度为 -20 ℃。', 1,
    [sameCold[0], cold('测试/冷库乙.md', '冷库样品储存温度为 20 ℃。')]).length, 1);
  assert.equal(numericEvidenceConflicts('冷库样品储存温度为 -2 ℃。', 1,
    [cold('测试/冷库甲.md', '冷库样品储存温度为 -2 ℃。'), cold('测试/冷库乙.md', '冷库样品储存温度为 2 ℃。')]).length, 1);
  assert.equal(numericEvidenceConflicts('冷库样品储存温度为 -100 ℃。', 1,
    [cold('测试/冷库甲.md', '冷库样品储存温度为 -100 ℃。'), cold('测试/冷库乙.md', '冷库样品储存温度为 -98 ℃。')]).length, 0);
  assert.equal(numericEvidenceConflicts('冷库样品储存温度为 -100 ℃。', 1,
    [cold('测试/冷库甲.md', '冷库样品储存温度为 -100 ℃。'), cold('测试/冷库乙.md', '冷库样品储存温度为 -97.9 ℃。')]).length, 1);
  assert.equal(numericEvidenceConflicts('试样强度为 100 MPa。', 1,
    [cold('测试/强度甲.md', '试样强度为 100 MPa。'), cold('测试/强度乙.md', '试样强度为 98 MPa。')]).length, 0);
  assert.equal(numericEvidenceConflicts('试样强度为 100 MPa。', 1,
    [cold('测试/强度甲.md', '试样强度为 100 MPa。'), cold('测试/强度乙.md', '试样强度为 97.9 MPa。')]).length, 1);
  assert.equal(numericEvidenceConflicts('试样强度为 100 MPa。', 1,
    [cold('测试/强度甲.md', '试样强度为 100 MPa。'), cold('测试/强度乙.md', '试样强度为 102 MPa。')]).length, 0);
  assert.equal(numericEvidenceConflicts('试样强度为 100 MPa。', 1,
    [cold('测试/强度甲.md', '试样强度为 100 MPa。'), cold('测试/强度乙.md', '试样强度为 102.1 MPa。')]).length, 1);
  // Overlapping negative ranges agree; ranges of the same magnitude but
  // opposite sign do not.
  assert.equal(numericEvidenceConflicts('试验温度控制在 -40–-30 ℃。', 1,
    [cold('测试/区间甲.md', '试验温度控制在 -40–-30 ℃。'), cold('测试/区间乙.md', '试验温度控制在 -38–-28 ℃。')]).length, 0);
  assert.equal(numericEvidenceConflicts('试验温度控制在 -40–-30 ℃。', 1,
    [cold('测试/区间甲.md', '试验温度控制在 -40–-30 ℃。'), cold('测试/区间乙.md', '试验温度控制在 30–40 ℃。')]).length, 1);
  // A tolerance band that crosses zero expands symmetrically on both sides.
  // At the 2% margin around -5–5 ℃ the boundary is ±5.1 ℃.
  const zeroSpan = [cold('测试/跨界甲.md', '试验温度控制在 -5–5 ℃。')];
  assert.equal(numericEvidenceConflicts('试验温度控制在 -5–5 ℃。', 1,
    [zeroSpan[0], cold('测试/跨界乙.md', '试验温度控制在 -6–-5.05 ℃。')]).length, 0);
  assert.equal(numericEvidenceConflicts('试验温度控制在 -5–5 ℃。', 1,
    [zeroSpan[0], cold('测试/跨界乙.md', '试验温度控制在 5.05–6 ℃。')]).length, 0);
  assert.equal(numericEvidenceConflicts('试验温度控制在 -5–5 ℃。', 1,
    [zeroSpan[0], cold('测试/跨界乙.md', '试验温度控制在 -6–-5.2 ℃。')]).length, 1);
  assert.equal(numericEvidenceConflicts('试验温度控制在 -5–5 ℃。', 1,
    [zeroSpan[0], cold('测试/跨界乙.md', '试验温度控制在 5.2–6 ℃。')]).length, 1);

  const stale = [
    { path: '测试/甲.md', line: 1, snippet: '6061 铝合金的屈服强度为 275 MPa。6061 铝合金的抗拉强度为 310 MPa。' },
    { path: '测试/乙.md', line: 2, snippet: '6061 铝合金的抗拉强度为 340 MPa。', evidence_match: { status: 'matched', coverage: 1, matched_terms: ['抗拉', '强度', '310'], quote: '屈服强度 310 MPa' } },
  ];
  const staleResult = await checkCitations({ answer: '6061 铝合金的抗拉强度为 310 MPa。[1]', query: '6061 铝合金抗拉强度', results: stale, requestedMode: 'lexical' });
  assert.equal(staleResult.trust_checks.numeric_source_conflicts[0].other_value, '340 MPa');

  const area = await checkCitations({ answer: '该催化剂的比表面积为 120 m2/g。[1]', query: '该催化剂比表面积', results: [{ path: '测试/面积.md', line: 3, snippet: '该催化剂的比表面积为 120 平方米/克。' }], requestedMode: 'lexical' });
  assert.equal(area.citations[0].evidence_match.numeric_consistent, true);
  assert.deepEqual(area.citations[0].evidence_match.claimed_numbers, ['120']);

  const densityResult = await checkCitations({
    answer: '该材料的密度为 2.81 g/cm³。[1]', query: '该材料的密度', requestedMode: 'lexical',
    results: [
      { path: '测试/密度甲.md', line: 1, snippet: '该材料的密度为 2.81 g/cm³。' },
      { path: '测试/密度乙.md', line: 2, snippet: '另一报告测得该材料的密度为 2.95 g/cm³。' },
    ],
  });
  assert.equal(densityResult.trust_checks.numeric_source_conflicts[0].unit, 'g/cm3');
  const thermalResult = await checkCitations({
    answer: '该材料的热导率为 120 W/(m·K)。[1]', query: '该材料的热导率', requestedMode: 'lexical',
    results: [
      { path: '测试/导热甲.md', line: 1, snippet: '该材料的热导率为 120 W/(m·K)。' },
      { path: '测试/导热乙.md', line: 2, snippet: '另一报告测得该材料的热导率为 85 W/(m·K)。' },
    ],
  });
  assert.equal(thermalResult.trust_checks.numeric_source_conflicts[0].unit, 'W/(m·K)');
  const positiveWord = await checkCitations({
    answer: '该涂层的耐磨性不错，磨损量仅为 0.2 mg。[1]', query: '涂层耐磨性 磨损量', requestedMode: 'lexical',
    results: [{ path: '测试/耐磨.md', line: 4, snippet: '该涂层的耐磨性良好，磨损量仅为 0.2 mg。' }],
  });
  assert.equal(positiveWord.citations[0].assessment, 'strong_overlap');
  assert.equal(positiveWord.citations[0].evidence_match.negation_conflict, null);
});

await check('answer-before evidence checks: flag same-unit cross-source differences without pretending to resolve them', () => {
  const sentence = '10 mm 厚 UHMWPE 板的弹道极限约为 330 m/s。';
  const alternative = '相同 10 mm 厚 UHMWPE 板的弹道极限约为 820 m/s。';
  const first = { path: '测试/计算.md', title: '计算', line: 5, snippet: sentence };
  const second = { path: '测试/实验.md', title: '实验', line: 9, snippet: alternative };
  const checks = evidenceConflicts('10 mm UHMWPE 板弹道极限', [first, second]);
  assert.equal(checks.schema, 'workspace-evidence-conflict-summary-v1');
  assert.equal(checks.checked_results, 2);
  assert.equal(checks.eligible_results, 2);
  assert.equal(checks.conflicts.length, 1);
  const conflict = checks.conflicts[0];
  assert.equal(conflict.unit, 'm/s');
  assert.deepEqual([conflict.left.source, conflict.left.value, conflict.right.source, conflict.right.value], [1, '330 m/s', 2, '820 m/s']);
  assert.equal(conflict.left.path, '测试/计算.md');
  assert.match(conflict.left.quote, /330 m\/s/);
  assert.match(conflict.right.quote, /820 m\/s/);

  // A pair is a prompt, not a verdict: tolerance, different units, percentages,
  // unrelated results and a single matching result must not be flagged.
  assert.equal(evidenceConflicts('10 mm UHMWPE 板弹道极限', [first, { ...second, snippet: '相同 10 mm 厚 UHMWPE 板的弹道极限约为 336 m/s。' }]).conflicts.length, 0);
  assert.equal(evidenceConflicts('10 mm UHMWPE 板弹道极限', [first, { ...second, snippet: '相同 10 mm 厚 UHMWPE 板的弹道极限约为 340 m/s。' }]).conflicts.length, 1);
  assert.equal(evidenceConflicts('10 mm UHMWPE 板弹道极限', [first, { ...second, snippet: '相同 10 mm 厚 UHMWPE 板的弹道极限约为 820 km/h。' }]).conflicts.length, 0);
  assert.equal(evidenceConflicts('该批次合格率', [
    { path: '测试/甲.md', line: 1, snippet: '该批次合格率为 20%。' },
    { path: '测试/乙.md', line: 2, snippet: '另一报告给出该批次合格率为 25%。' },
  ]).conflicts.length, 0, 'percentages are left to the explicit arithmetic guard');
  assert.equal(evidenceConflicts('10 mm UHMWPE 板弹道极限', [first, { path: '测试/无关.md', line: 1, snippet: '今天的天气记录。' }]).conflicts.length, 0);
  assert.equal(evidenceConflicts('完全不同的问题', [first, second]).conflicts.length, 0);
  assert.equal(evidenceConflicts('', [first, second]).conflicts.length, 0);

  const conditionCases = [
    ['高温下该合金的抗拉强度为 500 MPa。', '该合金的抗拉强度为 500 MPa。', 'missing_dimension'],
    ['室温下该合金的抗拉强度为 500 MPa。', '高温下该合金的抗拉强度为 500 MPa。', 'different_condition'],
    ['该合金经过退火处理，抗拉强度为 500 MPa。', '该合金经过淬火处理，抗拉强度为 500 MPa。', 'different_condition'],
    ['拉伸试验中该合金的强度为 500 MPa。', '压缩试验中该合金的强度为 500 MPa。', 'different_condition'],
  ];
  for (const [claim, quote, reason] of conditionCases) {
    const issues = conditionMismatches(claim, quote);
    assert.equal(issues.length, 1, `${claim} -> ${quote}`);
    assert.equal(issues[0].reason, reason);
  }
  assert.equal(conditionMismatches('高温下该合金的抗拉强度为 500 MPa。', '600 ℃ 下该合金的抗拉强度为 500 MPa。').length, 0, 'a numeric temperature is a generic temperature token');
  assert.equal(conditionMismatches('室温下该合金的抗拉强度为 500 MPa。', '25 ℃ 下该合金的抗拉强度为 500 MPa。').length, 0);
  assert.equal(conditionMismatches('拉伸试验中该合金的强度为 500 MPa。', '该合金在拉伸试验中的强度为 500 MPa。').length, 0);
  assert.equal(conditionMismatches('该合金的强度为 500 MPa。', '该合金的强度为 500 MPa。').length, 0);
});

await check('citation guards: weak/out-of-range, condition mismatch, unaddressed conflicts and possible under-refusal', async () => {
  const sentence = '10 mm 厚 UHMWPE 板的弹道极限约为 330 m/s。';
  const alternative = '相同 10 mm 厚 UHMWPE 板的弹道极限约为 820 m/s。';
  const first = { path: '测试/计算.md', title: '计算', line: 5, snippet: sentence, evidence: { schema: 'workspace-evidence-v1', path: '测试/计算.md', chunk_index: 0, start_line: 5, end_line: 5, text: sentence } };
  const second = { path: '测试/实验.md', title: '实验', line: 9, snippet: alternative, evidence: { schema: 'workspace-evidence-v1', path: '测试/实验.md', chunk_index: 0, start_line: 9, end_line: 9, text: alternative } };
  const unaddressed = await checkCitations({
    answer: '10 mm 厚 UHMWPE 板的弹道极限约为 330 m/s。[1]', query: '10 mm UHMWPE 板弹道极限',
    results: [first, second], requestedMode: 'lexical',
  });
  assert.equal(unaddressed.evidence_checks.conflicts.length, 1);
  assert.equal(unaddressed.trust_checks.evidence_pack_conflicts.conflicts.length, 1);
  assert.equal(unaddressed.trust_checks.evidence_pack_conflicts.unaddressed.length, 1);
  assert.equal(unaddressed.trust_checks.status, 'manual_review_required');
  assert.match(unaddressed.trust_checks.evidence_pack_conflicts.warning, /820|并列/);
  assert.match(unaddressed.trust_checks.guidance, /820|并列/);
  const addressed = await checkCitations({
    answer: '10 mm 厚 UHMWPE 板的弹道极限约为 330 m/s。[1] 另有报告给出 820 m/s。[2]', query: '10 mm UHMWPE 板弹道极限',
    results: [first, second], requestedMode: 'lexical',
  });
  assert.equal(addressed.evidence_checks.conflicts.length, 1);
  assert.equal(addressed.trust_checks.evidence_pack_conflicts.unaddressed.length, 0, 'both values appearing in the answer removes only the "unaddressed" warning');
  assert.equal(addressed.trust_checks.evidence_pack_conflicts.warning, '');
  assert.equal(addressed.trust_checks.status, 'manual_review_required', 'citing both numbers still leaves per-claim cross-source conflicts for manual review');

  const weak = await checkCitations({
    answer: '今日天气晴朗。[1]', query: '测试问题', requestedMode: 'lexical',
    results: [{ path: '测试/无关.md', title: '无关', line: 1, snippet: '无关的天气记录。' }],
  });
  assert.equal(weak.citations[0].assessment, 'weak_or_unsupported');
  assert.equal(weak.trust_checks.coverage.weak, 1);
  assert.match(weak.trust_checks.coverage.warning, /弱重合|词面/);
  assert.equal(weak.trust_checks.status, 'manual_review_required');

  const outOfRange = await checkCitations({
    answer: '结论[9]。', query: '测试问题', requestedMode: 'lexical',
    results: [{ path: '测试/无关.md', title: '无关', line: 1, snippet: '无关的天气记录。' }],
  });
  assert.equal(outOfRange.citations[0].assessment, 'citation_out_of_range');
  assert.equal(outOfRange.trust_checks.coverage.out_of_range, 1);
  assert.match(outOfRange.trust_checks.coverage.warning, /越界|超出/);
  assert.equal(outOfRange.trust_checks.status, 'manual_review_required');

  const conditionResult = await checkCitations({
    answer: '室温下该合金的抗拉强度为 500 MPa。[1]', query: '该合金抗拉强度', requestedMode: 'lexical',
    results: [{ path: '测试/温度.md', title: '温度', line: 6, snippet: '高温下该合金的抗拉强度为 500 MPa。' }],
  });
  assert.equal(conditionResult.citations[0].condition_mismatches.length, 1);
  assert.equal(conditionResult.citations[0].condition_mismatches[0].reason, 'different_condition');
  assert.equal(conditionResult.citations[0].assessment, 'partial_overlap');
  assert.match(conditionResult.citations[0].condition_warning, /室温|高温/);
  assert.equal(conditionResult.trust_checks.condition_checks.warnings, 1);
  assert.equal(conditionResult.trust_checks.status, 'manual_review_required');

  const undercall = await checkCitations({
    answer: '现有证据不足，无法确认。', query: '活性破片的射速', requestedMode: 'lexical',
    results: [{ path: '测试/材料.md', title: '材料', line: 9, snippet: '该活性破片的射速可调节至每分钟1200发，在同类试验中表现稳定。' }],
  });
  assert.equal(undercall.citations_found, 0);
  assert.equal(undercall.trust_checks.abstention_check.abstention_detected, true);
  assert.equal(undercall.trust_checks.abstention_check.possible_undercall, true);
  assert.equal(undercall.trust_checks.abstention_check.strongest_evidence.source, 1);
  assert.match(undercall.trust_checks.abstention_check.warning, /漏读|弃答/);
  assert.equal(undercall.trust_checks.status, 'manual_review_required');

  const genuineAbstention = await checkCitations({
    answer: '现有证据不足，无法确认。', query: '该指标 数据', requestedMode: 'lexical',
    results: [{ path: '测试/材料.md', title: '材料', line: 9, snippet: '该文档记录无关的天气内容。' }],
  });
  assert.equal(genuineAbstention.trust_checks.abstention_check.abstention_detected, true);
  assert.equal(genuineAbstention.trust_checks.abstention_check.possible_undercall, false);
  assert.equal(genuineAbstention.trust_checks.abstention_check.warning, '');
  assert.equal(genuineAbstention.trust_checks.status, 'no_rule_triggered');
});

await check('index diagnostics: validates vectors and detects stale and duplicate chunks without mutation', async () => {
  const root = tempDir('quality-index');
  const knowledge = new KnowledgeLibrary(root);
  await knowledge.create({ title: '诊断测试', collection: '测试', content: '# 诊断测试\n\n' + '正文内容。'.repeat(30) });
  await knowledge.refresh();
  const doc = [...knowledge.docs.values()][0];
  const vectorsFile = path.join(tempDir('quality-vectors'), 'vectors.f32');
  fs.writeFileSync(vectorsFile, Buffer.alloc(2 * 2 * 4));
  const manifest = { version: 1, model: { id: 'test-embed', dim: 2, maxLength: 8 }, provider: 'fake', nextOffset: 2, docs: { [doc.rel]: { sha256: createHash('sha256').update(doc.raw).digest('hex') } } };
  const chunks = [
    { path: doc.rel, title: doc.title, index: 0, startLine: 1, text: 'alpha '.repeat(20), offset: 0 },
    { path: doc.rel, title: doc.title, index: 1, startLine: 4, text: 'beta '.repeat(20), offset: 1 },
  ];
  const embedding = { dir: path.dirname(vectorsFile), vectorsFile, dim: 2, modelId: 'test-embed', provider: 'fake', _manifest: () => manifest, _chunks: () => chunks, status: () => ({ ready: true }) };
  const healthy = await diagnoseKnowledgeIndex(knowledge, embedding);
  assert.equal(healthy.summary.status, 'healthy');
  assert.equal(healthy.summary.chunks, 2);
  assert.equal(healthy.summary.vector_bytes, 16);
  manifest.docs[doc.rel].sha256 = createHash('sha1').update(doc.raw).digest('hex');
  assert.equal((await diagnoseKnowledgeIndex(knowledge, embedding)).summary.stale_documents, 1, 'manifest SHA-256 must not be compared with a SHA-1 digest');
  manifest.docs[doc.rel].sha256 = createHash('sha256').update(doc.raw).digest('hex');
  manifest.docs[doc.rel].sha256 = 'changed';
  chunks[1].offset = 0;
  const bad = await diagnoseKnowledgeIndex(knowledge, embedding);
  assert.equal(bad.summary.status, 'error');
  assert.equal(bad.summary.stale_documents, 1);
  assert.equal(bad.summary.invalid_offsets, 1);
  assert.equal(bad.issues.some((item) => item.code === 'invalid_offsets'), true);
  await assert.rejects(() => diagnoseKnowledgeIndex(knowledge, embedding, { maxDuplicateGroups: 31 }), /limit/);
});

await check('quality tools: workspace_knowledge exposes cite_check and diagnose and routes them to the active index', async () => {
  const root = tempDir('quality-route');
  const knowledge = new KnowledgeLibrary(root);
  await knowledge.create({ title: '路由测试', collection: '测试', content: '# 路由测试\n\n' + '知识库测试内容。'.repeat(20) });
  const plain = createWorkspaceKnowledgeTool(knowledge);
  for (const action of ['cite_check', 'diagnose']) assert.equal(plain.parameters.properties.action.enum.includes(action), true);
  assert.equal(plain.parameters.properties.answer.type, 'string');
  await assert.rejects(() => plain.execute({ action: 'cite_check', query: '测试' }, {}), /answer/);
  await assert.rejects(() => plain.execute({ action: 'diagnose' }, {}), /向量索引/);
  const embedding = {
    dim: 2, formatQuery: (query) => query, embedTexts: async () => Buffer.from(new Float32Array([1, 0, 1, 0]).buffer),
    async search() { return { action: 'searched', mode: 'semantic', query: '路由测试', results: [{ path: [...knowledge.docs.keys()][0], title: '路由测试', line: 1, snippet: '知识库测试内容。知识库测试内容。', score: 1 }], returned: 1, took_ms: 1 }; },
  };
  const tool = createWorkspaceKnowledgeTool(knowledge, embedding);
  const checked = await tool.execute({ action: 'cite_check', query: '路由测试', answer: '存在该测试文档[1]。' }, {});
  assert.equal(checked.action, 'cited');
  assert.equal(checked.citations_found, 1);
  assert.equal(typeof textOf(tool.output.render({ action: 'cite_check' }, checked)), 'string');
  assert.equal(typeof textOf(tool.output.render({ action: 'diagnose' }, { action: 'diagnosed', summary: { status: 'healthy', errors: 0, warnings: 0, documents: 0, indexed_documents: 0, chunks: 0, vector_bytes: 0, indexed_ready: false, stale_documents: 0, unindexed_documents: 0, missing_documents: 0, orphan_chunks: 0, duplicate_groups: 0, invalid_offsets: 0 }, chunks: { count: 0 }, issues: [], samples: { duplicate_groups: [] }, notes: [] })), 'string');
});

await check('answer-before evidence checks reach search, ingest search and cite_check output and rendered guidance', async () => {
  const sentence = '10 mm 厚 UHMWPE 板的弹道极限约为 330 m/s。';
  const alternative = '相同 10 mm 厚 UHMWPE 板的弹道极限约为 820 m/s。';
  const results = [
    { path: '测试/计算.md', title: '计算', line: 5, score: 1, snippet: sentence },
    { path: '测试/实验.md', title: '实验', line: 9, score: 0.9, snippet: alternative },
  ];
  const query = '10 mm UHMWPE 板弹道极限';
  const fakeEmbedding = {
    dim: 2, formatQuery: (value) => value, embedTexts: async () => Buffer.from(new Float32Array([1, 0, 1, 0]).buffer),
    async search() { return { action: 'searched', mode: 'semantic', query, returned: results.length, took_ms: 1, results }; },
  };
  const libraryStub = {
    root: '',
    async search() {
      return { query, total_matches: 2, returned: 2, took_ms: 1, terms_used: ['UHMWPE'], results: results.map((r) => ({ ...r, matched_terms: 1 })) };
    },
  };
  const tool = createWorkspaceKnowledgeTool(libraryStub, fakeEmbedding);
  const semantic = await tool.execute({ action: 'search', query, mode: 'semantic' }, {});
  assert.equal(semantic.evidence_checks.conflicts.length, 1);
  const semanticText = textOf(tool.output.render({ action: 'search', mode: 'semantic' }, semantic));
  assert.match(semanticText, /证据包提示/);
  assert.match(semanticText, /330/);
  assert.match(semanticText, /820/);
  assert.match(semanticText, /不能直接当作已确认矛盾/);
  const lexical = await tool.execute({ action: 'search', query, mode: 'lexical' }, {});
  assert.equal(lexical.evidence_checks.conflicts.length, 1);
  const lexicalText = textOf(tool.output.render({ action: 'search', mode: 'lexical' }, lexical));
  assert.match(lexicalText, /证据包提示/);
  const checked = await tool.execute({ action: 'cite_check', query, mode: 'semantic', answer: '10 mm 厚 UHMWPE 板的弹道极限约为 330 m/s。[1]' }, {});
  assert.equal(checked.evidence_checks.conflicts.length, 1);
  assert.equal(checked.trust_checks.evidence_pack_conflicts.unaddressed.length, 1);
  const checkedText = textOf(tool.output.render({ action: 'cite_check' }, checked));
  assert.match(checkedText, /证据包提示/);
  assert.match(checkedText, /未并列 1 处/);
  assert.match(checkedText, /manual_review_required/);

  const ingestService = {
    knowledgeRoot: '',
    embedding: {
      async search() { return { action: 'searched', mode: 'hybrid', query, returned: 2, took_ms: 1, results: results.map((r) => ({ ...r, semantic_rank: 1, lexical_rank: 1, semantic_score: 0.9 })) }; },
    },
  };
  const ingest = createWorkspaceIngestTool(ingestService);
  const found = await ingest.execute({ action: 'search', query, mode: 'hybrid' }, {});
  assert.equal(found.evidence_checks.conflicts.length, 1);
  const foundText = textOf(ingest.output.render({ action: 'search', mode: 'hybrid' }, found));
  assert.match(foundText, /证据包提示/);
  assert.match(foundText, /820/);
});

await check('evidence snapshots: rebuild from source with provenance; stale chunks and unknown versions cannot pass as unchanged', async () => {
  const { verifyEvidenceSnapshot } = await import(pathToFileURL(path.join(pluginDir, 'src', 'evidence-version.js')).href);
  const digest = (value) => createHash('sha256').update(value).digest('hex');
  const profile = { algorithm: 'line-window', version: 1, maxChars: 900, overlap: 120 };
  const raw = '# Alpha\n\n' + Array.from({ length: 12 }, (_, i) => `Paragraph ${i}: ${'evidence-alpha '.repeat(12)}`).join('\n\n') + '\n';
  const rebuilt = chunkMarkdown(raw, profile);
  assert.ok(rebuilt.length >= 2, 'fixture must span multiple chunks');
  const chunk = rebuilt[1];
  const evidence = {
    schema: 'workspace-evidence-v1', path: '文献/a.md', source_sha256: digest(raw),
    chunk_sha256: digest(chunk.text), chunk_index: chunk.index, start_line: chunk.startLine, end_line: chunk.endLine,
    text: chunk.text, truncated: false, chunk_source: 'index', chunking: { ...profile },
  };
  const docsA = new Map([['文献/a.md', { rel: '文献/a.md', raw }]]);
  // Deliberately stale/corrupt persisted chunks: verification must rebuild from
  // the immutable source digest and never trust these as the other side of a check.
  const staleChunks = [{ path: '文献/a.md', index: chunk.index, text: 'OLD TEXT FROM ANOTHER VERSION', startLine: 1, endLine: 2 }];
  const unchanged = verifyEvidenceSnapshot(evidence, docsA, staleChunks);
  assert.equal(unchanged.status, 'unchanged');
  assert.equal(unchanged.restorable, true);
  assert.equal(unchanged.snapshot.text, chunk.text);
  assert.equal(unchanged.verification.provenance, 'recorded');
  const legacy = { ...evidence };
  delete legacy.chunking;
  delete legacy.chunk_source;
  const legacyResult = verifyEvidenceSnapshot(legacy, docsA, staleChunks);
  assert.equal(legacyResult.status, 'unchanged');
  assert.equal(legacyResult.snapshot.text, chunk.text);
  assert.equal(legacyResult.verification.provenance, 'legacy-default');
  assert.equal(verifyEvidenceSnapshot(legacy, docsA, []).status, 'unchanged');

  // Unknown versions/algorithms or impossible profiles are not guessed into a
  // pass. A non-default old layout is likewise unverifiable, never unchanged.
  for (const bad of [{ ...profile, version: 2 }, { ...profile, algorithm: 'sentence-window' },
    { ...profile, overlap: 400 }, { ...profile, maxChars: 0 }, null]) {
    const verdict = verifyEvidenceSnapshot({ ...evidence, chunking: bad }, docsA, staleChunks);
    assert.equal(verdict.status, 'unverifiable');
    assert.equal(verdict.restorable, false);
  }
  const customText = 'custom layout not produced by the default chunker';
  const custom = {
    ...legacy, path: '文献/custom.md', source_sha256: digest(customText), text: customText, chunk_sha256: digest(customText),
    chunk_index: 0, start_line: 1, end_line: 3,
  };
  const docsCustom = new Map([['文献/custom.md', { rel: '文献/custom.md', raw: customText }]]);
  const customVerdict = verifyEvidenceSnapshot(custom, docsCustom, [{ path: '文献/custom.md', index: 0, text: customText }]);
  assert.equal(customVerdict.status, 'unverifiable');
  assert.equal(customVerdict.restorable, false);
  assert.equal(verifyEvidenceSnapshot(legacy, docsA, staleChunks).status, 'unchanged');

  // With a supported recorded profile the rebuild is authoritative: a snapshot
  // that does not reproduce is evidence_changed. For an old snapshot without
  // provenance the same mismatch is only unverifiable.
  const alteredText = chunk.text + '\nEXTRA';
  const altered = { ...evidence, text: alteredText, chunk_sha256: digest(alteredText) };
  assert.equal(verifyEvidenceSnapshot(altered, docsA, staleChunks).status, 'evidence_changed');
  assert.equal(verifyEvidenceSnapshot({ ...altered, chunking: undefined }, docsA, staleChunks).status, 'unverifiable');
  const shifted = { ...evidence, start_line: chunk.startLine + 1, end_line: chunk.endLine + 1 };
  assert.equal(verifyEvidenceSnapshot(shifted, docsA, staleChunks).status, 'evidence_changed');
  assert.equal(verifyEvidenceSnapshot({ ...evidence, chunk_index: rebuilt.length }, docsA, staleChunks).status, 'evidence_changed');

  // Malformed or internally inconsistent snapshots are invalid, not "changed".
  assert.equal(verifyEvidenceSnapshot({ ...evidence, text: chunk.text + 'x' }, docsA, staleChunks).status, 'invalid');
  assert.equal(verifyEvidenceSnapshot({ ...evidence, start_line: 0 }, docsA, staleChunks).status, 'invalid');
  assert.equal(verifyEvidenceSnapshot({ ...evidence, chunk_index: -1 }, docsA, staleChunks).status, 'invalid');
  assert.equal(verifyEvidenceSnapshot({ ...evidence, chunk_source: 'guess' }, docsA, staleChunks).status, 'invalid');
  assert.equal(verifyEvidenceSnapshot({ schema: 'wrong' }, docsA, staleChunks).status, 'invalid');

  const updated = verifyEvidenceSnapshot(evidence, new Map([['文献/a.md', { rel: '文献/a.md', raw: raw + '! ' }]]), staleChunks);
  assert.equal(updated.status, 'updated');
  assert.equal(updated.restorable, false);
  const moved = verifyEvidenceSnapshot(evidence, new Map([['文献/renamed.md', { rel: '文献/renamed.md', raw }]]), staleChunks);
  assert.equal(moved.status, 'moved');
  assert.equal(moved.restorable, true);
  assert.deepEqual(moved.moved_to, ['文献/renamed.md']);
  assert.equal(verifyEvidenceSnapshot(evidence, new Map(), staleChunks).status, 'removed');
});

await check('runtime guidance: optional dependency hints explain cause, remaining capability and next step in workspace_ingest status', async () => {
  const { runtimeHints } = await import(pathToFileURL(path.join(pluginDir, 'src', 'runtime-hints.js')).href);
  const embedding = {
    python_available: false, model_available: false, model_dir: 'D:/模型/nemotron', backend: 'nemotron',
    documents: 0, chunks: 0, ready: false,
    reranker: { enabled: true, available: false, model_dir: 'D:/模型/qwen', candidates: 50 },
  };
  const degraded = runtimeHints({
    embedding,
    ocr: { available: false, directory: 'D:/ocr' },
    issues: [{ kind: 'failed', source: 'D:/扫描.pdf', reason: 'OCR 不可用' }],
  });
  assert.equal(degraded.schema, 'workspace-runtime-guidance-v1');
  assert.equal(degraded.ok, false);
  assert.deepEqual(degraded.issues.map((item) => item.id), [
    'local-python-missing', 'embedding-model-missing', 'reranker-missing', 'ocr-missing', 'ingest-issues',
  ]);
  for (const item of degraded.issues) {
    assert.equal(typeof item.component, 'string');
    assert.ok(item.reason.length > 0 && item.impact.length > 0 && item.next_step.length > 0);
  }
  assert.match(degraded.issues[0].impact, /关键词检索仍可用/);
  assert.match(degraded.issues[1].next_step, /embed/);
  assert.match(degraded.issues[2].next_step, /rerankerEnabled/);
  assert.match(degraded.issues[3].impact, /不会伪造正文/);
  const clean = runtimeHints({
    embedding: { python_available: true, model_available: true, ready: true, reranker: { enabled: false, available: false } },
    ocr: { available: true },
    issues: [],
  });
  assert.equal(clean.ok, true);
  assert.equal(clean.issues.length, 0);

  // The status renderer prints the same three parts; values come from status,
  // not from a model call or a machine probe during rendering.
  const status = {
    action: 'status', imported_documents: 0, duplicate_source_files: 0, state_dir: tmpRoot,
    missing_documents: [], modified_documents: [], issues: [{ kind: 'failed', source: 'D:/扫描.pdf', reason: 'OCR 不可用' }],
    last_run: null, embedding, supported_extensions: ['.md'],
    ocr: { enabled: true, available: false, directory: 'D:/ocr' },
    runtime_guidance: degraded,
  };
  const tool = createWorkspaceIngestTool({ knowledgeRoot: path.join(tmpRoot, 'knowledge') });
  const rendered = textOf(tool.output.render({ action: 'status' }, status));
  assert.match(rendered, /运行提示（5 项/);
  assert.match(rendered, /仍可用：/);
  assert.match(rendered, /下一步：/);
  assert.match(rendered, /D:\/模型\/qwen/);
  assert.match(rendered, /OCR 不可用/);

  const { IngestService } = await import(pathToFileURL(path.join(pluginDir, 'src', 'ingest-service.js')).href);
  const wiringRoot = tempDir('runtime-guidance-wiring');
  const library = new KnowledgeLibrary(path.join(wiringRoot, 'DSHKnowledge', 'knowledge'));
  const service = new IngestService(library, { workspaceRoot: wiringRoot, packageDir: pluginDir });
  const realStatus = await service.status();
  assert.equal(realStatus.runtime_guidance.schema, 'workspace-runtime-guidance-v1');
  assert.equal(typeof realStatus.runtime_guidance.summary, 'string');
  assert.equal(realStatus.runtime_guidance.ok, realStatus.runtime_guidance.issues.length === 0);
  assert.equal(typeof realStatus.embedding.model_dir, 'string');
});

try {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
} catch { /* best-effort cleanup of throwaway test data */ }
console.log(`\n${passed} passed, ${failures.length} failed`);
if (failures.length > 0) {
  console.error(`Failed: ${failures.join('; ')}`);
  process.exitCode = 1;
}
