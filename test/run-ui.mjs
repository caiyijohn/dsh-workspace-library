// Runtime regression harness for the background-import client lifecycle.
// It executes the real client.js in a small deterministic hook renderer with
// a mocked fetch API; no browser, React package, or real workspace is touched.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { applyBibliographicRecord, bibliographicDetail } from '../src/bibliographic-store.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const pluginDir = path.resolve(here, '..');
const code = fs.readFileSync(path.join(pluginDir, 'client.js'), 'utf8');
const API = '/api/workspace-library';
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function jsonResponse(status, body) {
  return {
    ok: status >= 200 && status < 300, status,
    headers: { get(name) { return String(name).toLowerCase() === 'content-type' ? 'application/json; charset=utf-8' : ''; } },
    async json() { return body; }, async text() { return JSON.stringify(body); },
  };
}

function overview(revision, docs = []) {
  const entries = {};
  for (const doc of docs) entries[doc.id] = doc;
  return {
    revision, version: '2.2.0-ui-test', generatedAt: '2026-12-24T08:00:00.000Z',
    collections: [{ name: '文献', count: docs.length }, { name: '测试集合', count: 0 }],
    docs: entries,
    totals: { documents: docs.length, collections: 2, bytes: 1000, chars: 3000, withSource: docs.length, indexed: docs.length, literature: docs.length },
    index: { indexedChunks: docs.length, dimension: 2048, maxLength: 2048, currentDocuments: docs.length, missingCurrentDocuments: 0 },
    runtime: { embedding: { state: 'unloaded', model: 'TestEmbed' }, reranker: { state: 'unloaded' }, ocr: { state: 'stopped' } },
    preferences: { view: 'card' },
  };
}

const oldDoc = { id: '文献/orchard.md', path: '文献/orchard.md', title: 'Orchard notes', abstract: 'Apple orchard', collection: '文献', domain: '农业', format: 'Markdown', updatedAt: '2026-12-24T07:00:00Z', hasSource: true };
const newDoc = { id: '文献/blueberry.md', path: '文献/blueberry.md', title: 'Blueberry garden notes', abstract: 'Blueberry garden', collection: '文献', domain: '农业', format: 'Markdown', updatedAt: '2026-12-24T08:30:00Z', hasSource: true };

function runningJob(overrides = {}) {
  return {
    id: 'job-1', state: 'running', phase: 'preparing', collection: '测试集合', startedAt: '2026-12-24T08:00:00Z',
    current: null, totals: null, items: [], ...overrides,
  };
}

function doneJob(overrides = {}) {
  return {
    id: 'job-1', state: 'done', phase: 'done', collection: '测试集合', startedAt: '2026-12-24T08:00:00Z', finishedAt: '2026-12-24T08:01:00Z',
    current: null, totals: { imported: 2, updated: 1, duplicates: 0, unchanged: 0, conflicts: 0, failed: 0 }, items: [], ...overrides,
  };
}

function createHarness(initialOverview, routes = {}) {
  const storage = new Map();
  const requests = [];
  const listeners = new Map();
  const doc = {
    visibilityState: 'visible', body: { style: {} }, head: { appendChild() {} }, getElementById() { return null; },
    createElement() { return { style: {}, textContent: '', id: '', setAttribute() {} }; },
    addEventListener(type, fn) { listeners.set(type, fn); }, removeEventListener(type) { listeners.delete(type); },
  };
  const win = {
    __ModuleLoader__: { load(definition) { win.definition = definition; } },
    localStorage: { getItem(key) { return storage.has(key) ? storage.get(key) : null; }, setItem(key, value) { storage.set(key, String(value)); }, removeItem(key) { storage.delete(key); } },
    addEventListener(type, fn) { listeners.set(type, fn); }, removeEventListener(type) { listeners.delete(type); },
  };
  let now = 1000000;
  let timerId = 0;
  const timers = new Map();
  function fakeSetTimeout(fn, delay = 0, ...args) {
    const id = ++timerId;
    timers.set(id, { id, due: now + Math.max(0, Number(delay) || 0), run: () => fn(...args) });
    return id;
  }
  function fakeClearTimeout(id) { timers.delete(id); }
  const fetchMock = async (url, options = {}) => {
    const relative = url.startsWith(API) ? url.slice(API.length) : url;
    const parsed = new URL(relative, 'http://local.test');
    const entry = { method: options.method || 'GET', path: parsed.pathname, query: parsed.search, body: options.body ? JSON.parse(options.body) : null };
    requests.push(entry);
    let handler = routes[entry.path];
    if (Array.isArray(handler)) handler = handler.shift();
    if (typeof handler === 'function') handler = await handler(entry, options);
    if (handler instanceof Error) throw handler;
    if (handler === undefined) {
      if (entry.path === '/overview') return jsonResponse(200, initialOverview);
      if (entry.path === '/runtime') return jsonResponse(200, { runtime: { embedding: { state: 'unloaded' }, reranker: { state: 'unloaded' }, ocr: { state: 'stopped' } } });
      if (entry.path === '/refresh') return jsonResponse(200, initialOverview);
      if (entry.path === '/leave') return jsonResponse(200, { ok: true });
      if (entry.path === '/import-current') return jsonResponse(200, { job: null });
      if (entry.path === '/import-status') return jsonResponse(404, { error: '任务不存在' });
      throw new Error(`unexpected mock request: ${entry.method} ${entry.path}`);
    }
    return handler;
  };

  let currentInst = null;
  let rootInstance = null;
  const instances = new Map();
  let touched = new Set();
  let renderQueued = false;
  let unmounted = false;
  const rt = { error: null, instance: null, requests, storage, timers };

  const hooks = {
    useState(initial) {
      const inst = currentInst; const i = inst.index++;
      if (!inst.hooks[i]) inst.hooks[i] = { kind: 'state', value: typeof initial === 'function' ? initial() : initial };
      const slot = inst.hooks[i];
      assert.equal(slot.kind, 'state');
      return [slot.value, (next) => {
        if (!inst.mounted) return;
        const value = typeof next === 'function' ? next(slot.value) : next;
        if (Object.is(value, slot.value)) return;
        slot.value = value; scheduleRender();
      }];
    },
    useRef(initial) {
      const inst = currentInst; const i = inst.index++;
      if (!inst.hooks[i]) inst.hooks[i] = { kind: 'ref', current: initial };
      const slot = inst.hooks[i]; assert.equal(slot.kind, 'ref'); return slot;
    },
    useMemo(factory, deps) {
      const inst = currentInst; const i = inst.index++;
      let slot = inst.hooks[i];
      const changed = !slot || !deps || !slot.deps || deps.length !== slot.deps.length || deps.some((d, j) => !Object.is(d, slot.deps[j]));
      if (changed) {
        if (slot) { assert.equal(slot.kind, 'memo'); slot.deps = deps; slot.value = factory(); } else { slot = inst.hooks[i] = { kind: 'memo', deps, value: factory() }; }
      }
      return slot.value;
    },
    useCallback(fn, deps) { return hooks.useMemo(() => fn, deps); },
    useEffect(effect, deps) {
      const inst = currentInst; const i = inst.index++;
      let slot = inst.hooks[i];
      if (!slot) slot = inst.hooks[i] = { kind: 'effect', deps: undefined, cleanup: null };
      assert.equal(slot.kind, 'effect');
      const changed = !deps || !slot.deps || deps.length !== slot.deps.length || deps.some((d, j) => !Object.is(d, slot.deps[j]));
      if (changed && !slot.queued) { slot.queued = { effect, deps }; inst.nextEffects.push(slot); }
    },
  };
  const react = {
    Fragment: 'Fragment',
    createElement(type, props, ...children) { return { type, props: props || {}, children: children.flat(Infinity) }; },
    useState: (...args) => hooks.useState(...args), useRef: (...args) => hooks.useRef(...args),
    useMemo: (...args) => hooks.useMemo(...args), useCallback: (...args) => hooks.useCallback(...args), useEffect: (...args) => hooks.useEffect(...args),
  };

  function scheduleRender() {
    if (unmounted || renderQueued) return;
    renderQueued = true;
    queueMicrotask(() => { if (unmounted) return; renderQueued = false; try { renderRoot(); } catch (error) { rt.error = error; } });
  }
  function cleanupInstance(inst) {
    inst.mounted = false;
    for (const slot of inst.hooks) {
      if (slot && slot.kind === 'effect' && typeof slot.cleanup === 'function') {
        try { slot.cleanup(); } catch (error) { rt.error = error; }
        slot.cleanup = null;
      }
    }
  }
  function runEffects(inst) {
    for (const slot of inst.nextEffects) {
      const next = slot.queued; slot.queued = null;
      if (!next) continue;
      if (typeof slot.cleanup === 'function') { const old = slot.cleanup; slot.cleanup = null; old(); }
      slot.deps = next.deps;
      const result = next.effect();
      slot.cleanup = typeof result === 'function' ? result : null;
    }
    inst.nextEffects = [];
  }
  function expand(node, parent, key) {
    if (node == null || typeof node !== 'object') return node;
    if (Array.isArray(node)) return node.map((child, index) => expand(child, parent, `${key}.${index}`));
    if (typeof node.type === 'function') {
      const instanceKey = `${parent.key}/${key}`;
      let inst = instances.get(instanceKey);
      if (inst && inst.type !== node.type) { cleanupInstance(inst); instances.delete(instanceKey); inst = null; }
      if (!inst) { inst = { key: instanceKey, type: node.type, props: node.props, hooks: [], nextEffects: [], mounted: true }; instances.set(instanceKey, inst); }
      inst.props = node.props; touched.add(inst);
      const prevInst = currentInst; const prevIndex = prevInst?.index; currentInst = inst; inst.index = 0;
      let raw;
      try { raw = inst.type(inst.props); } finally { currentInst = prevInst; if (prevInst) prevInst.index = prevIndex; }
      inst.rendered = expand(raw, inst, 'out');
      return { __instance: inst };
    }
    return { ...node, children: (node.children || []).map((child, index) => expand(child, parent, `${key}.${index}`)) };
  }
  function renderRoot() {
    touched = new Set();
    if (!rootInstance) rootInstance = { key: 'root', type: rt.component, props: {}, hooks: [], nextEffects: [], mounted: true };
    rootInstance.index = 0; rootInstance.nextEffects = []; touched.add(rootInstance);
    const prevInst = currentInst; currentInst = rootInstance;
    let raw;
    try { raw = rootInstance.type(rootInstance.props); } finally { currentInst = prevInst; }
    rootInstance.rendered = expand(raw, rootInstance, 'out');
    for (const inst of touched) runEffects(inst);
    for (const [key, inst] of [...instances]) if (!touched.has(inst)) { cleanupInstance(inst); instances.delete(key); }
  }
  async function settle(turns = 30) { for (let i = 0; i < turns; i += 1) await Promise.resolve(); }
  async function advance(ms) {
    const target = now + ms;
    for (let guard = 0; guard < 1000; guard += 1) {
      await settle();
      const due = [...timers.values()].filter((timer) => timer.due <= target).sort((a, b) => a.due - b.due || a.id - b.id)[0];
      if (!due) break;
      timers.delete(due.id); now = due.due;
      try { due.run(); } catch (error) { rt.error = error; }
    }
    now = target; await settle();
  }
  async function waitFor(predicate, label = 'condition', maxTicks = 1200) {
    for (let i = 0; i <= maxTicks; i += 1) {
      await settle();
      if (rt.error) throw rt.error;
      if (predicate()) return;
      await advance(1);
    }
    throw new Error(`timed out waiting for ${label}\nvisible: ${textOf(rt.tree).slice(-1400)}`);
  }

  new Function('window', 'document', 'console', 'fetch', 'setTimeout', 'clearTimeout', code)(win, doc, console, fetchMock, fakeSetTimeout, fakeClearTimeout);
  assert.ok(win.definition, 'client module did not register');
  const client = win.definition.factory((name) => { if (name === 'react') return react; throw new Error(`unexpected require ${name}`); });
  rt.client = client;
  const registrations = [];
  client.apply({ slots: { inject(slot, create) { create(); }, register(spec, component) { registrations.push({ spec, component }); return () => {}; } }, layout: { selectPanel() {} } });
  rt.component = registrations.find((item) => item.spec.name === 'main').component;
  rt.mount = async () => {
    unmounted = false; renderQueued = false; instances.clear(); rootInstance = null;
    renderRoot(); await settle();
  };
  rt.unmount = async () => {
    unmounted = true;
    for (const inst of [...instances.values()]) cleanupInstance(inst);
    instances.clear();
    if (rootInstance) cleanupInstance(rootInstance);
    rootInstance = null; renderQueued = false;
    await settle();
  };
  rt.advance = advance; rt.waitFor = waitFor;
  Object.defineProperty(rt, 'tree', { get() { return rootInstance?.rendered; } });
  return rt;
}

function walk(node, output = []) {
  if (node == null || typeof node !== 'object') return output;
  if (node.__instance) { walk(node.__instance.rendered, output); return output; }
  if (Array.isArray(node)) { for (const item of node) walk(item, output); return output; }
  output.push(node);
  for (const child of node.children || []) walk(child, output);
  return output;
}
function textOf(node) {
  if (node == null || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (node.__instance) return textOf(node.__instance.rendered);
  return (node.children || []).map(textOf).join('');
}
function byClass(root, name) { return walk(root).find((node) => node.props && String(node.props.className || '').split(/\s+/).includes(name)); }
function allByClass(root, name) { return walk(root).filter((node) => node.props && String(node.props.className || '').split(/\s+/).includes(name)); }
function button(root, label) { return walk(root).find((node) => node.type === 'button' && textOf(node).trim() === label); }
function byId(root, id) { return walk(root).find((node) => node.props && node.props.id === id); }
function searchInput(root) { return walk(root).find((node) => node.type === 'input' && node.props && node.props.type === 'search'); }
function sortSelect(root) { return walk(root).find((node) => node.type === 'select' && node.props && node.props['aria-label'] === '排序方式'); }

const results = [];
async function check(name, fn) {
  try { await fn(); results.push({ name, ok: true }); console.log(`ok - ${name}`); }
  catch (error) { results.push({ name, ok: false, error }); console.log(`not ok - ${name}\n  ${error.stack || error}`); }
}

await check('background import closes the dialog on acceptance, survives remount, keeps reader filters, and lets the user dismiss a slow refresh', async () => {
  let resolveStart;
  const startRequest = new Promise((resolve) => { resolveStart = resolve; });
  let resolveRefresh;
  const refreshRequest = new Promise((resolve) => { resolveRefresh = resolve; });
  let statusCalls = 0;
  let currentJob = null;
  const routes = {
    '/overview': () => jsonResponse(200, overview('old', [oldDoc])),
    '/pick': () => jsonResponse(200, { paths: ['D:\\fixtures\\paper.pdf'] }),
    '/import': () => startRequest,
    '/import-status': () => {
      statusCalls += 1;
      currentJob = statusCalls === 1 ? runningJob({ current: { index: 1, total: 2, name: 'paper.pdf' } }) : doneJob();
      return jsonResponse(200, currentJob);
    },
    '/import-current': () => jsonResponse(200, { job: currentJob }),
    '/refresh': () => refreshRequest,
  };
  const rt = createHarness(overview('old', [oldDoc]), routes);
  try {
    await rt.mount();
    await rt.waitFor(() => searchInput(rt.tree), 'initial catalogue');

    // Reader has an active keyword filter and a non-default sort before importing.
    searchInput(rt.tree).props.onChange({ target: { value: 'Blueberry' } });
    sortSelect(rt.tree).props.onChange({ target: { value: 'newest' } });
    await rt.advance(10);
    assert.equal(searchInput(rt.tree).props.value, 'Blueberry');
    assert.equal(sortSelect(rt.tree).props.value, 'newest');

    button(rt.tree, '新增知识').props.onClick();
    await rt.advance(1);
    assert.ok(byClass(rt.tree, 'wl-overlay'), 'preparation dialog should open');
    assert.equal(rt.storage.get('dsh-workspace-library.import.active'), undefined);
    button(rt.tree, '选择文件…').props.onClick();
    await rt.waitFor(() => byClass(rt.tree, 'wl-pick-list'), 'picked path');
    assert.ok(textOf(rt.tree).includes('paper.pdf'));

    button(rt.tree, '开始后台处理').props.onClick();
    await rt.advance(1);
    assert.ok(byClass(rt.tree, 'wl-overlay'), 'dialog stays while POST is in flight');
    assert.ok(String(rt.storage.get('dsh-workspace-library.import.active')).startsWith('pending:'), 'pending marker is written before the start response');
    assert.equal(startRequest instanceof Promise, true);
    currentJob = runningJob();
    resolveStart(jsonResponse(200, currentJob));
    await rt.waitFor(() => !byClass(rt.tree, 'wl-overlay') && byClass(rt.tree, 'wl-taskpill'), 'dialog closure and background pill');
    assert.equal(rt.storage.get('dsh-workspace-library.import.active'), 'job-1');
    assert.equal(rt.storage.get('dsh-workspace-library.import.dismissed'), undefined);
    assert.equal(rt.error, null);
    assert.equal(searchInput(rt.tree).props.value, 'Blueberry', 'accepted task does not clear the query');
    assert.equal(sortSelect(rt.tree).props.value, 'newest', 'accepted task does not change sort');
    assert.ok(byClass(rt.tree, 'wl-taskpanel'), 'accepted task shows its dock, not a modal');
    assert.ok(!byClass(rt.tree, 'wl-overlay'), 'no blocking overlay while the job runs');
    assert.ok(textOf(byClass(rt.tree, 'wl-taskpill')).includes('后台处理中'));
    assert.equal(byClass(rt.tree, 'wl-task-pill-chevron').props.style.transform, 'rotate(0deg)', 'expanded bottom dock points down to collapse');

    // The reader can keep searching while processing is underway.
    searchInput(rt.tree).props.onChange({ target: { value: 'Blueberry garden' } });
    await rt.advance(1);
    assert.equal(searchInput(rt.tree).props.value, 'Blueberry garden');
    assert.ok(!textOf(rt.tree).includes('Orchard notes'), 'local filtering hides non-matching documents during the job');
    searchInput(rt.tree).props.onChange({ target: { value: 'Orchard' } });
    await rt.advance(1);
    assert.equal(searchInput(rt.tree).props.value, 'Orchard');
    assert.ok(textOf(rt.tree).includes('Orchard notes'), 'local filtering still works during the job');

    await rt.advance(500);
    await rt.waitFor(() => textOf(byClass(rt.tree, 'wl-task-pill-label')).includes('1/2'), 'polled progress');
    assert.ok(textOf(rt.tree).includes('paper.pdf'));
    assert.ok(statusCalls >= 1);

    // Switching the main page unmounts the client, but the backend task survives.
    currentJob = runningJob({ current: { index: 2, total: 2, name: 'second.pdf' } });
    await rt.unmount();
    rt.unmount = async () => {}; // already unmounted
    rt.storage.set('dsh-workspace-library.import.active', 'job-1');
    await rt.mount();
    await rt.waitFor(() => byClass(rt.tree, 'wl-taskpill') && textOf(byClass(rt.tree, 'wl-taskpill')).includes('2/2'), 'recovered background task');
    assert.equal(byClass(rt.tree, 'wl-taskpanel'), undefined, 'recovered running task starts collapsed');
    assert.equal(byClass(rt.tree, 'wl-task-pill-chevron').props.style.transform, 'rotate(180deg)', 'collapsed bottom dock points up to expand');
    assert.equal(byClass(rt.tree, 'wl-overlay'), undefined);
    assert.equal(rt.storage.get('dsh-workspace-library.import.active'), 'job-1');
    searchInput(rt.tree).props.onChange({ target: { value: 'Blueberry garden' } });
    sortSelect(rt.tree).props.onChange({ target: { value: 'newest' } });
    await rt.advance(1);

    await rt.advance(500);
    await rt.waitFor(() => textOf(byClass(rt.tree, 'wl-taskpill')).includes('正在更新当前列表'), 'terminal polling and pending refresh');
    assert.equal(rt.storage.get('dsh-workspace-library.import.active'), undefined);
    assert.equal(rt.storage.get('dsh-workspace-library.import.dismissed'), undefined);

    // Expanding and closing while /refresh is still pending stays responsive.
    byClass(rt.tree, 'wl-taskpill').props.onClick();
    await rt.advance(1);
    assert.ok(byClass(rt.tree, 'wl-taskpanel'));
    assert.equal(byClass(rt.tree, 'wl-task-pill-chevron').props.style.transform, 'rotate(0deg)', 're-expanded dock returns to the down chevron');
    assert.equal(button(rt.tree, '正在更新知识库…').props.disabled, true);
    assert.equal(button(rt.tree, '关闭').props.disabled, undefined);
    assert.equal(byClass(rt.tree, 'wl-task-x').props.disabled, undefined);
    button(rt.tree, '关闭').props.onClick();
    await rt.advance(1);
    assert.equal(byClass(rt.tree, 'wl-taskpill'), undefined, 'closing the notice is immediate even while refresh is pending');
    assert.equal(rt.storage.get('dsh-workspace-library.import.dismissed'), 'job-1');

    resolveRefresh(jsonResponse(200, overview('new', [oldDoc, newDoc])));
    await rt.advance(10);
    assert.equal(rt.error, null);
    assert.equal(searchInput(rt.tree).props.value, 'Blueberry garden', 'completion refresh keeps the current query');
    assert.equal(sortSelect(rt.tree).props.value, 'newest', 'completion refresh keeps the current sort');
    assert.equal(byClass(rt.tree, 'wl-taskpill'), undefined, 'a dismissed task does not pop back up when refresh resolves');
    assert.ok(textOf(rt.tree).includes('Blueberry garden notes'), 'fresh overview data is rendered');

    // A completed task the reader already saw is not replayed on the next visit.
    await rt.unmount();
    await rt.mount();
    await rt.advance(250);
    assert.equal(byClass(rt.tree, 'wl-taskpill'), undefined);
    assert.equal(rt.error, null);
  } finally { await rt.unmount(); }
});

await check('warning reports stay unacknowledged after refresh, survive switching back, and the retry button recovers', async () => {
  const warningJob = doneJob({
    id: 'job-warning', collection: '文献',
    totals: { imported: 1, updated: 0, duplicates: 0, unchanged: 0, conflicts: 1, failed: 1 },
    items: [{ source: 'bad.pdf', action: 'failed', reason: '无法读取' }, { source: 'same.md', action: 'conflict', reason: '内容冲突' }],
  });
  let refreshes = 0;
  let retryFails = true;
  const routes = {
    '/overview': () => jsonResponse(200, overview('old', [oldDoc])),
    '/import-current': () => jsonResponse(200, { job: warningJob }),
    '/refresh': () => {
      refreshes += 1;
      if (refreshes === 2 && retryFails) return jsonResponse(503, { error: '网关超时' });
      return jsonResponse(200, overview(`new-${refreshes}`, [oldDoc, newDoc]));
    },
  };
  const rt = createHarness(overview('old', [oldDoc]), routes);
  try {
    await rt.mount();
    await rt.waitFor(() => byClass(rt.tree, 'wl-taskpanel'), 'recovered warning dock');
    await rt.waitFor(() => button(rt.tree, '查看新增') && button(rt.tree, '关闭'), 'warning actions after refresh');
    assert.ok(textOf(rt.tree).includes('bad.pdf：无法读取'));
    assert.ok(textOf(rt.tree).includes('same.md：内容冲突'));
    assert.equal(rt.storage.get('dsh-workspace-library.import.dismissed'), undefined);
    assert.equal(rt.storage.get('dsh-workspace-library.import.active'), undefined);
    assert.ok(textOf(byClass(rt.tree, 'wl-task-pill-label')).includes('请留意提示'));

    // An unacknowledged warning reappears after page switch. This mount's first
    // refresh fails; Retry then succeeds and leaves the warning visible until
    // the reader explicitly closes or views it.
    await rt.unmount();
    await rt.mount();
    await rt.waitFor(() => button(rt.tree, '重试刷新'), 'refresh error action');
    assert.ok(textOf(byClass(rt.tree, 'wl-task-pill-label')).includes('当前列表刷新失败'));
    assert.ok(textOf(rt.tree).includes('当前列表自动刷新失败'));
    button(rt.tree, '重试刷新').props.onClick();
    await rt.waitFor(() => button(rt.tree, '查看新增') && !button(rt.tree, '重试刷新'), 'successful retry');
    assert.equal(rt.error, null);
    assert.equal(rt.storage.get('dsh-workspace-library.import.dismissed'), undefined);
    assert.ok(byClass(rt.tree, 'wl-taskpanel'), 'warning remains until the reader acknowledges it');
    button(rt.tree, '关闭').props.onClick();
    await rt.advance(1);
    assert.equal(byClass(rt.tree, 'wl-taskpill'), undefined);
    assert.equal(rt.storage.get('dsh-workspace-library.import.dismissed'), 'job-warning');
  } finally { await rt.unmount(); }
});

await check('a poll transport error keeps the task and shows retry progress; a 404 becomes an explicit interrupted notice', async () => {
  let polls = 0;
  const routes = {
    '/overview': () => jsonResponse(200, overview('old', [oldDoc])),
    '/import-current': () => jsonResponse(200, { job: runningJob({ id: 'job-net' }) }),
    '/import-status': () => {
      polls += 1;
      if (polls === 1) return new Error('socket reset');
      return jsonResponse(200, doneJob({ id: 'job-net' }));
    },
    '/refresh': () => jsonResponse(200, overview('new', [oldDoc, newDoc])),
  };
  const rt = createHarness(overview('old', [oldDoc]), routes);
  try {
    await rt.mount();
    await rt.waitFor(() => textOf(byClass(rt.tree, 'wl-taskpill')).includes('后台处理中'), 'recovered running task');
    await rt.advance(500);
    await rt.waitFor(() => textOf(byClass(rt.tree, 'wl-taskpill')).includes('进度暂不可用，重试中'), 'retry state on the collapsed pill');
    byClass(rt.tree, 'wl-taskpill').props.onClick();
    await rt.advance(1);
    assert.ok(textOf(rt.tree).includes('暂时无法读取任务进度'), 'expanded dock explains the transport retry');
    assert.ok(textOf(rt.tree).includes('无法连接到 DSH 服务，请确认桌面端仍在运行'));
    assert.equal(byClass(rt.tree, 'wl-taskpill') !== undefined, true, 'task remains visible after a transient poll failure');
    await rt.advance(1500);
    await rt.waitFor(() => button(rt.tree, '查看新增'), 'successful poll after retry');
    assert.equal(rt.error, null);
  } finally { await rt.unmount(); }

  const lost = createHarness(overview('old', [oldDoc]), {
    '/overview': () => jsonResponse(200, overview('old', [oldDoc])),
    '/import-current': () => jsonResponse(200, { job: runningJob({ id: 'job-lost' }) }),
    '/import-status': () => jsonResponse(404, { error: '任务不存在' }),
    '/refresh': () => jsonResponse(200, overview('old', [oldDoc])),
  });
  try {
    await lost.mount();
    await lost.waitFor(() => textOf(byClass(lost.tree, 'wl-taskpill')).includes('后台处理中'), 'running before loss');
    await lost.advance(500);
    await lost.waitFor(() => textOf(lost.tree).includes('后台任务状态已丢失'), 'interrupted state');
    assert.ok(textOf(lost.tree).includes('这次导入不会自动重试'));
    assert.equal(lost.storage.get('dsh-workspace-library.import.active'), 'job-lost', 'lost-task marker survives until explicit acknowledgement');
    button(lost.tree, '关闭').props.onClick();
    await lost.advance(1);
    assert.equal(lost.storage.get('dsh-workspace-library.import.active'), undefined);
    assert.equal(lost.storage.get('dsh-workspace-library.import.dismissed'), 'interrupted:job-lost');
    assert.equal(lost.error, null);
  } finally { await lost.unmount(); }
});

await check('a hung start request times out, restores the dialog, and clears the pending marker', async () => {
  const routes = {
    '/overview': () => jsonResponse(200, overview('old', [oldDoc])),
    '/pick': () => jsonResponse(200, { paths: ['D:\\fixtures\\slow.pdf'] }),
    '/import': (_entry, options) => new Promise((resolve, reject) => {
      const abort = () => { const error = new Error('aborted'); error.name = 'AbortError'; reject(error); };
      if (options.signal?.aborted) abort(); else options.signal?.addEventListener('abort', abort);
    }),
  };
  const rt = createHarness(overview('old', [oldDoc]), routes);
  try {
    await rt.mount();
    await rt.waitFor(() => searchInput(rt.tree), 'catalogue');
    button(rt.tree, '新增知识').props.onClick();
    await rt.advance(1);
    button(rt.tree, '选择文件…').props.onClick();
    await rt.waitFor(() => byClass(rt.tree, 'wl-pick-list'), 'picked slow file');
    button(rt.tree, '开始后台处理').props.onClick();
    await rt.advance(100);
    assert.ok(byClass(rt.tree, 'wl-overlay'), 'dialog is still present during a slow start');
    assert.ok(String(rt.storage.get('dsh-workspace-library.import.active')).startsWith('pending:'));
    await rt.advance(19900);
    assert.ok(byClass(rt.tree, 'wl-overlay'), 'not timed out early');
    await rt.advance(200);
    await rt.waitFor(() => textOf(rt.tree).includes('请求超时'), 'timeout message');
    assert.equal(rt.storage.get('dsh-workspace-library.import.active'), undefined, 'pending marker cleared after timeout');
    assert.ok(byClass(rt.tree, 'wl-overlay'), 'dialog remains usable after timeout');
    assert.ok(button(rt.tree, '开始后台处理'), 'submit button is enabled again');
    assert.equal(rt.error, null);
  } finally { await rt.unmount(); }
});

await check('bibliographic banner polls to completion without clearing the reader query, disappears on completion, and a failed run retries explicitly', async () => {
  let overviewCalls = 0;
  let statusCalls = 0;
  const before = {
    ...overview('v1', [{ ...oldDoc, title: '识别前题名', authors: [], metadata: undefined }]),
    metadata: { total: 2, processed: 1, pending: 1, running: true, error: null, rulesVersion: 'local-rules-0.3' },
  };
  const after = {
    ...overview('v2', [{ ...oldDoc, title: '识别后题名', authors: ['自动作者'], year: 2024 }]),
    metadata: { total: 2, processed: 2, pending: 0, running: false, error: null, rulesVersion: 'local-rules-0.3' },
  };
  const routes = {
    '/overview': () => jsonResponse(200, ++overviewCalls === 1 ? before : after),
    '/metadata-status': () => {
      statusCalls += 1;
      return jsonResponse(200, after.metadata);
    },
  };
  const rt = createHarness(before, routes);
  try {
    await rt.mount();
    await rt.waitFor(() => byClass(rt.tree, 'wl-metabanner'), 'metadata progress banner');
    assert.match(textOf(byClass(rt.tree, 'wl-metabanner')), /正在本地识别书目信息：1 \/ 2 篇/u);
    assert.ok(textOf(byClass(rt.tree, 'wl-metabanner')).includes('可继续浏览、搜索和切换页面'));
    assert.equal(button(rt.tree, '开始识别'), undefined, 'a running recognition does not offer a misleading start button');
    assert.equal(statusCalls, 0, 'the first poll waits for its timer');

    // Recognition does not block local reading; the query is preserved when the
    // completed run refreshes the catalogue.
    searchInput(rt.tree).props.onChange({ target: { value: '识别' } });
    await rt.advance(10);
    assert.equal(searchInput(rt.tree).props.value, '识别');
    assert.ok(textOf(rt.tree).includes('识别前题名'));
    await rt.advance(800);
    await rt.waitFor(() => textOf(rt.tree).includes('识别后题名'), 'catalogue refresh after recognition');
    assert.ok(statusCalls >= 1);
    assert.equal(searchInput(rt.tree).props.value, '识别', 'poll completion does not clear the reader query');
    assert.equal(byClass(rt.tree, 'wl-metabanner'), undefined, 'the completion notice leaves no banner behind');
    assert.ok(!textOf(rt.tree).includes('本地书目信息已覆盖'), 'the old completion sentence is not rendered in any other element');
    assert.equal(rt.error, null);
  } finally { await rt.unmount(); }

  const failure = {
    ...overview('v1', [{ ...oldDoc, title: '识别前题名', authors: [] }]),
    metadata: { total: 2, processed: 1, pending: 1, running: false, error: '本地识别进程异常', rulesVersion: 'local-rules-0.3' },
  };
  let retried = 0;
  let runBody = null;
  let failOverviewCalls = 0;
  const failRoutes = {
    '/overview': () => jsonResponse(200, ++failOverviewCalls === 1 ? failure : after),
    '/metadata-run': (entry) => {
      runBody = entry.body;
      retried += 1;
      return jsonResponse(200, { ok: true, metadata: after.metadata });
    },
  };
  const retry = createHarness(failure, failRoutes);
  try {
    await retry.mount();
    await retry.waitFor(() => byClass(retry.tree, 'wl-metabanner'), 'failure banner');
    assert.ok(byClass(retry.tree, 'wl-metabanner').props.className.includes('err'));
    assert.ok(textOf(retry.tree).includes('书目信息识别失败：本地识别进程异常'));
    assert.ok(textOf(retry.tree).includes('已保存的显示值和原始资料未受影响'));
    button(retry.tree, '重试识别').props.onClick();
    await retry.waitFor(() => textOf(retry.tree).includes('识别后题名'), 'retry completion');
    assert.equal(retried, 1);
    assert.deepEqual(runBody, { force: true }, 'an error retry asks the backend to rerun unresolved PDFs');
    assert.equal(byClass(retry.tree, 'wl-metabanner'), undefined, 'the success notice is removed after a retry succeeds');
    assert.ok(!textOf(retry.tree).includes('本地书目信息已覆盖'));
    assert.equal(retry.error, null);
  } finally { await retry.unmount(); }
});

await check('bibliographic editor saves human-confirmed fields, keeps a failed draft, resets to automatic values, and updates the card', async () => {
  const base = {
    id: '文献/orchard.md', path: '文献/orchard.md', title: 'Orchard notes', authors: ['旧作者'], collection: '文献', domain: '农业',
    format: 'PDF', updatedAt: '2026-12-24T07:00:00Z', hasSource: true, sourcePath: 'D:\\fixtures\\orchard.pdf',
    abstract: 'Abstract', abstractSource: 'source-abstract', text: 'Preview body', chars: 120, pages: 2, chunks: 1, indexed: true,
    truncated: false, previewChars: 120,
  };
  let manual = {};
  let failNextSave = false;
  let overviewVersion = 1;
  const auto = {
    title: { value: '自动识别题名', status: 'accepted', confidence: 'high', warnings: [], evidence: [{ page: 1, bbox: [10, 20, 100, 40], text: '题名原文 Evidence' }] },
    authors: { value: ['自动作者甲', '自动作者乙'], status: 'accepted', confidence: 'high', warnings: [], evidence: [] },
    year: { value: 2022, status: 'accepted', confidence: 'high', warnings: [], evidence: [{ page: 1, text: '网络首发 2022' }] },
    doi: { value: '10.1234/auto.1', status: 'accepted', confidence: 'high', warnings: [], evidence: [{ page: 1, text: 'DOI: 10.1234/auto.1' }] },
  };
  const record = () => ({
    docId: base.id, originalTitle: base.title, originalAuthors: base.authors, titlePolicy: 'auto',
    autoVersion: 'local-rules-0.3', autoAt: '2026-12-24T10:00:00Z', auto, manual,
  });
  const detail = () => ({ ...base, ...applyBibliographicRecord(base, record()), metadata: bibliographicDetail(base, record()) });
  const finished = { total: 1, processed: 1, pending: 0, running: false, error: null, rulesVersion: 'local-rules-0.3' };
  const currentOverview = () => {
    const displayed = applyBibliographicRecord(base, record());
    return { ...overview(`v${overviewVersion}`, [{ ...base, title: displayed.title, authors: displayed.authors, year: displayed.year, doi: displayed.doi }]), metadata: finished };
  };
  const savedBodies = [];
  const routes = {
    '/overview': () => jsonResponse(200, currentOverview()),
    '/document': () => jsonResponse(200, detail()),
    '/metadata-save': (entry) => {
      savedBodies.push(entry.body);
      if (failNextSave) {
        failNextSave = false;
        return jsonResponse(503, { error: '本地存储暂时不可用' });
      }
      for (const [key, raw] of Object.entries(entry.body.fields)) {
        let value = raw;
        if (key === 'authors') value = (Array.isArray(raw) ? raw : String(raw).split(/\r?\n/)).map((item) => item.trim()).filter(Boolean);
        if (key === 'year') value = String(raw || '').trim() === '' ? null : Number(raw);
        if (key === 'doi') value = raw ? String(raw).trim() : null;
        manual = { ...manual, [key]: { value, updatedAt: '2026-12-24T10:01:00Z' } };
      }
      overviewVersion += 1;
      return jsonResponse(200, { ok: true, document: detail(), overview: currentOverview() });
    },
    '/metadata-reset': (entry) => {
      manual = { ...manual };
      for (const key of entry.body.fields) delete manual[key];
      overviewVersion += 1;
      return jsonResponse(200, { ok: true, document: detail(), overview: currentOverview() });
    },
  };
  const rt = createHarness(currentOverview(), routes);
  const openCard = async () => {
    byClass(rt.tree, 'wl-card').props.onClick();
    await rt.waitFor(() => byClass(rt.tree, 'wl-biblio'), 'bibliographic editor');
  };
  try {
    await rt.mount();
    await rt.waitFor(() => byClass(rt.tree, 'wl-card'), 'catalogue card');
    assert.match(textOf(byClass(rt.tree, 'wl-card')), /自动识别题名/u);
    await openCard();
    assert.ok(textOf(rt.tree).includes('书目信息（卡片显示值）'));
    assert.ok(textOf(rt.tree).includes('本地规则 + 人工确认'));
    assert.ok(textOf(rt.tree).includes('本地规则自动识别 · 可修正'), textOf(rt.tree).slice(-1600));
    assert.ok(textOf(rt.tree).includes('查看原页依据（1 段）'));
    assert.ok(textOf(rt.tree).includes('题名原文 Evidence'));
    assert.equal(byId(rt.tree, 'wl-biblio-title').props.value, '自动识别题名');
    assert.equal(byId(rt.tree, 'wl-biblio-authors').props.value, '自动作者甲\n自动作者乙');
    assert.equal(byId(rt.tree, 'wl-biblio-year').props.value, '2022');
    assert.equal(byId(rt.tree, 'wl-biblio-doi').props.value, '10.1234/auto.1');
    assert.equal(button(rt.tree, '保存并确认修改（4 项）'), undefined, 'unchanged fields do not offer a save');

    byId(rt.tree, 'wl-biblio-title').props.onChange({ target: { value: '人工核准题名' } });
    byId(rt.tree, 'wl-biblio-authors').props.onChange({ target: { value: '人工作者甲\n人工作者乙' } });
    byId(rt.tree, 'wl-biblio-year').props.onChange({ target: { value: '2023' } });
    byId(rt.tree, 'wl-biblio-doi').props.onChange({ target: { value: '10.1234/manual.2' } });
    await rt.advance(1);
    const saveAll = button(rt.tree, '保存并确认修改（4 项）');
    assert.ok(saveAll, 'all changed fields are counted before saving');
    saveAll.props.onClick();
    await rt.waitFor(() => textOf(rt.tree).includes('已保存。卡片、关键词检索和详情现在使用同一套显示值'), 'save confirmation');
    assert.deepEqual(savedBodies[0].fields, {
      title: '人工核准题名', authors: ['人工作者甲', '人工作者乙'], year: '2023', doi: '10.1234/manual.2',
    });
    assert.equal(savedBodies[0].id, base.id);
    assert.equal(byId(rt.tree, 'wl-biblio-title').props.value, '人工核准题名');
    assert.equal(byId(rt.tree, 'wl-biblio-year').props.value, '2023');
    assert.ok(textOf(rt.tree).includes('已人工确认 · 用于卡片和搜索'));
    assert.equal(button(rt.tree, '撤销本页人工修改') !== undefined, true);
    assert.ok(button(rt.tree, '已保存'));
    assert.equal(button(rt.tree, '已保存').props.disabled, true);

    // A transient save failure must not discard the draft, and must be retryable.
    byId(rt.tree, 'wl-biblio-title').props.onChange({ target: { value: '保存失败后保留的题名' } });
    await rt.advance(1);
    failNextSave = true;
    button(rt.tree, '保存并确认修改（1 项）').props.onClick();
    await rt.waitFor(() => textOf(rt.tree).includes('保存失败：本地存储暂时不可用'), 'save error alert');
    assert.equal(byId(rt.tree, 'wl-biblio-title').props.value, '保存失败后保留的题名');
    assert.equal(button(rt.tree, '保存并确认修改（1 项）') !== undefined, true, 'the failed save can be retried');
    assert.equal(savedBodies.length, 2);
    button(rt.tree, '保存并确认修改（1 项）').props.onClick();
    await rt.waitFor(() => textOf(rt.tree).includes('已保存。卡片、关键词检索和详情现在使用同一套显示值'), 'retry save confirmation');
    assert.equal(savedBodies.length, 3);
    assert.equal(savedBodies[2].fields.title, '保存失败后保留的题名');
    assert.ok(!textOf(rt.tree).includes('保存失败：'));

    // The modal heading and card use the new display title after saving.
    assert.equal(walk(rt.tree).find((node) => node.type === 'h2').children[0], '保存失败后保留的题名');
    const closeDetails = () => walk(rt.tree).find((node) => node.type === 'button' && node.props && node.props['aria-label'] === '关闭详情');
    closeDetails().props.onClick();
    await rt.advance(5);
    assert.match(textOf(byClass(rt.tree, 'wl-card')), /保存失败后保留的题名/u);
    assert.ok(!textOf(byClass(rt.tree, 'wl-card')).includes('自动识别题名'));

    // Local filtering reads the overridden display title, and reopening the
    // modal still shows the stored manual value and its original evidence.
    searchInput(rt.tree).props.onChange({ target: { value: '保存失败后保留' } });
    await rt.advance(5);
    assert.equal(allByClass(rt.tree, 'wl-card').length, 1);
    searchInput(rt.tree).props.onChange({ target: { value: '自动识别题名' } });
    await rt.advance(5);
    assert.equal(allByClass(rt.tree, 'wl-card').length, 0, 'the replaced automatic title is no longer the card display value');
    searchInput(rt.tree).props.onChange({ target: { value: '' } });
    await rt.advance(5);
    await openCard();
    assert.equal(byId(rt.tree, 'wl-biblio-title').props.value, '保存失败后保留的题名');
    assert.ok(textOf(rt.tree).includes('已人工确认 · 用于卡片和搜索'));
    assert.ok(textOf(rt.tree).includes('题名原文 Evidence'));
    button(rt.tree, '撤销本页人工修改').props.onClick();
    await rt.waitFor(() => textOf(rt.tree).includes('已撤销本页人工修改'), 'reset confirmation');
    assert.equal(byId(rt.tree, 'wl-biblio-title').props.value, '自动识别题名');
    assert.equal(byId(rt.tree, 'wl-biblio-authors').props.value, '自动作者甲\n自动作者乙');
    assert.equal(byId(rt.tree, 'wl-biblio-year').props.value, '2022');
    assert.equal(byId(rt.tree, 'wl-biblio-doi').props.value, '10.1234/auto.1');
    assert.ok(textOf(rt.tree).includes('本地规则自动识别 · 可修正'));
    assert.equal(button(rt.tree, '撤销本页人工修改'), undefined);
    closeDetails().props.onClick();
    await rt.advance(5);
    assert.match(textOf(byClass(rt.tree, 'wl-card')), /自动识别题名/u);
    assert.equal(rt.error, null);
  } finally { await rt.unmount(); }
});

await check('a curated directory title is suggested, adopted only on request, and saved as a confirmed override', async () => {
  const base = {
    id: '文献/01_爆炸力学与冲击波/curated.md', path: '文献/01_爆炸力学与冲击波/curated.md', title: '目录原题名', authors: ['目录作者'], collection: '文献',
    domain: '爆炸力学与冲击波', format: 'PDF', updatedAt: '2026-12-24T07:00:00Z', hasSource: false, abstract: '', text: '预览', chars: 2,
    pages: 1, chunks: 1, indexed: true, truncated: false, previewChars: 2,
  };
  const auto = {
    title: { value: '原页识别建议题名', status: 'accepted', confidence: 'high', warnings: [], evidence: [{ page: 1, text: '建议题名原文' }] },
    authors: { value: ['建议作者甲'], status: 'accepted', confidence: 'high', warnings: [], evidence: [] },
    year: { value: null, status: 'abstained', confidence: null, warnings: [], evidence: [] },
    doi: { value: null, status: 'abstained', confidence: null, warnings: [], evidence: [] },
  };
  let manual = {};
  const record = () => ({
    docId: base.id, originalTitle: base.title, originalAuthors: base.authors, titlePolicy: 'suggest',
    autoVersion: 'local-rules-0.3', auto, manual,
  });
  const detail = () => ({ ...base, ...applyBibliographicRecord(base, record()), metadata: bibliographicDetail(base, record()) });
  const finished = { total: 1, processed: 1, pending: 0, running: false, error: null, rulesVersion: 'local-rules-0.3' };
  const display = () => applyBibliographicRecord(base, record());
  const currentOverview = () => ({ ...overview('v1', [{ ...base, ...display(), metadata: finished }]), metadata: finished });
  let saved = null;
  const routes = {
    '/overview': () => jsonResponse(200, currentOverview()),
    '/document': () => jsonResponse(200, detail()),
    '/metadata-save': (entry) => {
      saved = entry.body;
      for (const [key, value] of Object.entries(entry.body.fields)) manual = { ...manual, [key]: { value, updatedAt: '2026-12-24T10:02:00Z' } };
      return jsonResponse(200, { ok: true, document: detail(), overview: currentOverview() });
    },
  };
  const rt = createHarness(currentOverview(), routes);
  try {
    await rt.mount();
    await rt.waitFor(() => byClass(rt.tree, 'wl-card'), 'curated card');
    assert.match(textOf(byClass(rt.tree, 'wl-card')), /目录原题名/u);
    assert.ok(textOf(byClass(rt.tree, 'wl-card')).includes('目录作者'));
    assert.ok(!textOf(byClass(rt.tree, 'wl-card')).includes('原页识别建议题名'));
    assert.ok(!textOf(byClass(rt.tree, 'wl-card')).includes('建议作者甲'), 'curated automatic authors are not applied before confirmation');
    byClass(rt.tree, 'wl-card').props.onClick();
    await rt.waitFor(() => byClass(rt.tree, 'wl-biblio'), 'curated editor');
    assert.equal(byId(rt.tree, 'wl-biblio-title').props.value, '目录原题名');
    assert.ok(textOf(rt.tree).includes('识别建议：原页识别建议题名'), textOf(rt.tree).slice(-1600));
    assert.ok(textOf(rt.tree).includes('人工分类目录的原题名已保留；自动建议未覆盖，请核对后采用。'));
    assert.ok(textOf(rt.tree).includes('未可靠识别 · 留空待核对'));
    assert.equal(byId(rt.tree, 'wl-biblio-year').props.value, '');
    assert.equal(byId(rt.tree, 'wl-biblio-doi').props.value, '');
    assert.equal(byId(rt.tree, 'wl-biblio-authors').props.value, '目录作者', 'a curated record does not adopt auto authors without confirmation');
    assert.ok(textOf(rt.tree).includes('本地有识别建议，尚未采用；请核对原页后填入并保存。'));
    button(rt.tree, '填入').props.onClick();
    await rt.advance(1);
    assert.equal(byId(rt.tree, 'wl-biblio-title').props.value, '原页识别建议题名');
    const authorAdopt = walk(rt.tree).find((node) => node.type === 'button' && textOf(node).trim() === '填入');
    assert.ok(authorAdopt, 'the author suggestion can be adopted separately');
    authorAdopt.props.onClick();
    await rt.advance(1);
    assert.equal(byId(rt.tree, 'wl-biblio-authors').props.value, '建议作者甲');
    button(rt.tree, '保存并确认修改（2 项）').props.onClick();
    await rt.waitFor(() => textOf(rt.tree).includes('已保存。卡片、关键词检索和详情现在使用同一套显示值'), 'curated save');
    assert.deepEqual(saved.fields, { title: '原页识别建议题名', authors: ['建议作者甲'] });
    assert.ok(textOf(rt.tree).includes('已人工确认 · 用于卡片和搜索'));
    walk(rt.tree).find((node) => node.type === 'button' && node.props && node.props['aria-label'] === '关闭详情').props.onClick();
    await rt.advance(5);
    assert.match(textOf(byClass(rt.tree, 'wl-card')), /原页识别建议题名/u);
    assert.ok(textOf(byClass(rt.tree, 'wl-card')).includes('建议作者甲'), 'confirmed authors follow the saved card display');
    assert.ok(!textOf(byClass(rt.tree, 'wl-card')).includes('目录原题名'));
    assert.equal(rt.error, null);
  } finally { await rt.unmount(); }
});

const failed = results.filter((item) => !item.ok);
console.log(`\n${results.length - failed.length} passed, ${failed.length} failed`);
if (failed.length) process.exitCode = 1;
