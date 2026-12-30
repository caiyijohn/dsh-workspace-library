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
      if (entry.path === '/quality-current') return jsonResponse(200, { job: null });
      if (entry.path === '/quality-status') return jsonResponse(404, { error: '任务不存在' });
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
  rt.fireKey = (key) => { const handler = listeners.get('keydown'); if (handler) handler({ key, preventDefault() {}, stopPropagation() {} }); };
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
    const importDock = byClass(rt.tree, 'wl-taskdock');
    const importPill = byClass(rt.tree, 'wl-taskpill');
    const importPanel = byClass(rt.tree, 'wl-taskpanel');
    assert.ok(importDock.children.includes(importPill) && importDock.children.includes(importPanel), 'the expanded import panel is a sibling of the pill, not nested inside its button');
    assert.ok(!walk(importPill).includes(importPanel), 'the expanded task panel is never a descendant of the pill button');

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

await check('classification manager creates, renames, rejects duplicates, merges a category, and the detail editor assigns and undoes with cards and filters following', async () => {
  const legacyId = '01_爆炸力学与冲击波';
  const catAId = 'cat-a';
  const newId = 'cat-ui-new';
  const legacy = { id: legacyId, name: legacyId, shortName: '爆炸力学与冲击波', count: 1, custom: false, legacy: true };
  const catA = { id: catAId, name: '反应材料与冲击引发', shortName: '反应材料与冲击引发', count: 1, custom: true, legacy: false };
  let categories = [legacy, catA];
  let archivedCount = 0;
  let overviewVersion = 0;
  let failAssignOnce = false;
  const fixedDomain = '爆炸力学与冲击波';
  const makeDoc = (id, title, state) => ({
    id, path: id, title, authors: ['作者甲'], year: 2024, doi: '10.1234/ui.1', abstract: '', collection: '文献',
    format: 'PDF', updatedAt: '2026-12-24T07:00:00Z', hasSource: true, category: null, categoryName: null, domain: '未分类', origin: 'none', ...state,
  });
  const rootDoc = makeDoc('文献/root.md', '未归类根目录文献', { origin: 'none' });
  const legacyDoc = makeDoc('文献/01_爆炸力学与冲击波/legacy.md', '旧目录冲击波文献', { category: legacyId, categoryName: legacy.name, domain: fixedDomain, origin: 'directory' });
  const manualDoc = makeDoc('文献/manual.md', '人工归架文献', { category: catAId, categoryName: catA.name, domain: catA.name, origin: 'manual' });
  const docs = new Map([rootDoc, legacyDoc, manualDoc].map((doc) => [doc.id, doc]));
  const defaults = new Map([
    [rootDoc.id, { categoryId: null, categoryName: null, domain: '未分类', origin: 'none' }],
    [legacyDoc.id, { categoryId: legacyId, categoryName: legacy.name, domain: fixedDomain, origin: 'directory' }],
    [manualDoc.id, { categoryId: null, categoryName: null, domain: '未分类', origin: 'none' }],
  ]);
  const applyClass = (doc, { categoryId, categoryName, domain, origin }) => {
    doc.category = categoryId || null; doc.categoryName = categoryName || null; doc.domain = domain || '未分类'; doc.origin = origin;
  };
  const categoryDomain = (item) => item.custom ? item.name : item.shortName;
  const classificationView = (doc) => ({
    categoryId: doc.category || null, categoryName: doc.categoryName || null,
    origin: doc.origin, canUndo: doc.origin === 'manual',
  });
  const snapshot = () => {
    const liveDocs = [...docs.values()];
    for (const item of categories) item.count = liveDocs.filter((doc) => doc.category === item.id).length;
    const rendered = liveDocs.map((doc) => {
      const copy = {
        ...doc, domain: doc.domain || '未分类', tags: [doc.domain || '未分类', 'PDF'],
        classification: classificationView(doc), format: doc.format || 'PDF',
      };
      if (!copy.category) delete copy.category;
      delete copy.categoryName; delete copy.origin;
      return copy;
    });
    const base = overview(`v${overviewVersion}`, rendered);
    return {
      ...base,
      classification: {
        version: 1, categories: categories.map((item) => ({ ...item })),
        archivedCount, manualCount: liveDocs.filter((doc) => doc.origin === 'manual').length,
        unclassified: { count: liveDocs.filter((doc) => !doc.category).length, label: '未分类' },
      },
    };
  };
  const detailFor = (id) => {
    const doc = docs.get(id);
    if (!doc) return null;
    const entry = snapshot().docs[id];
    return { ...entry, metadata: bibliographicDetail(entry, null) };
  };
  const mutations = [];
  const routes = {
    '/overview': () => jsonResponse(200, snapshot()),
    '/document': (entry) => {
      const id = new URLSearchParams(entry.query).get('id');
      const detail = detailFor(id);
      return detail ? jsonResponse(200, detail) : jsonResponse(404, { error: '文档不存在' });
    },
    '/classification-create': (entry) => {
      mutations.push({ path: entry.path, body: entry.body });
      const name = String(entry.body.name || '').trim();
      if (categories.some((item) => item.name === name || item.shortName === name)) {
        return jsonResponse(409, { error: `已有同名或显示名相同的分类：${name}` });
      }
      const item = { id: newId, name, shortName: name, count: 0, custom: true, legacy: false };
      categories = [...categories, item];
      overviewVersion += 1;
      return jsonResponse(200, { ok: true, categoryId: newId, overview: snapshot() });
    },
    '/classification-rename': (entry) => {
      mutations.push({ path: entry.path, body: entry.body });
      const item = categories.find((row) => row.id === entry.body.id);
      if (!item) return jsonResponse(404, { error: '分类不存在，可能已被删除，请重新打开分类管理' });
      const name = String(entry.body.name || '').trim();
      if (categories.some((row) => row.id !== item.id && (row.name === name || row.shortName === name))) {
        return jsonResponse(409, { error: `已有同名或显示名相同的分类：${name}` });
      }
      item.name = name; item.shortName = item.custom ? name : fixedDomain;
      for (const doc of docs.values()) {
        if (doc.category === item.id) { doc.categoryName = item.name; doc.domain = categoryDomain(item); }
      }
      overviewVersion += 1;
      return jsonResponse(200, { ok: true, categoryId: item.id, name: item.name, overview: snapshot() });
    },
    '/classification-delete': (entry) => {
      mutations.push({ path: entry.path, body: entry.body });
      const index = categories.findIndex((row) => row.id === entry.body.id);
      if (index < 0) return jsonResponse(404, { error: '分类不存在，可能已被删除，请重新打开分类管理' });
      const [removed] = categories.splice(index, 1);
      archivedCount += 1;
      const moveTo = entry.body.moveTo || null;
      const target = moveTo ? categories.find((row) => row.id === moveTo) : null;
      let moved = 0;
      for (const doc of docs.values()) {
        if (doc.category !== removed.id) continue;
        moved += 1;
        const manual = doc.origin === 'manual';
        if (target) {
          applyClass(doc, {
            categoryId: target.id, categoryName: target.name, domain: categoryDomain(target), origin: manual ? 'manual' : 'fallback',
          });
        } else {
          applyClass(doc, { categoryId: null, categoryName: null, domain: '未分类', origin: manual ? 'manual' : 'fallback' });
        }
      }
      overviewVersion += 1;
      return jsonResponse(200, { ok: true, categoryId: removed.id, moved, moveTo, overview: snapshot() });
    },
    '/classification-assign': (entry) => {
      mutations.push({ path: entry.path, body: entry.body });
      if (failAssignOnce) {
        failAssignOnce = false;
        return jsonResponse(503, { error: '模拟分类服务不可用' });
      }
      const doc = docs.get(entry.body.id);
      if (!doc) return jsonResponse(404, { error: '文档不存在或尚未进入本地知识库缓存' });
      const target = entry.body.categoryId ? categories.find((row) => row.id === entry.body.categoryId) : null;
      if (entry.body.categoryId && !target) return jsonResponse(400, { error: '目标分类不存在或已归档' });
      applyClass(doc, target
        ? { categoryId: target.id, categoryName: target.name, domain: categoryDomain(target), origin: 'manual' }
        : { categoryId: null, categoryName: null, domain: '未分类', origin: 'manual' });
      overviewVersion += 1;
      return jsonResponse(200, { ok: true, document: detailFor(entry.body.id), overview: snapshot() });
    },
    '/classification-reset': (entry) => {
      mutations.push({ path: entry.path, body: entry.body });
      const doc = docs.get(entry.body.id);
      if (!doc) return jsonResponse(404, { error: '文档不存在或尚未进入本地知识库缓存' });
      const changed = doc.origin === 'manual';
      if (changed) applyClass(doc, defaults.get(doc.id));
      overviewVersion += 1;
      return jsonResponse(200, { ok: true, changed, document: detailFor(doc.id), overview: snapshot() });
    },
  };
  const rt = createHarness(snapshot(), routes);
  const catRow = (id) => walk(rt.tree).find((node) => node.props && node.props['data-category-id'] === id);
  const errAlert = () => walk(rt.tree).find((node) => String(node.props?.className || '').split(/\s+/).includes('err'));
  const cardByTitle = (title) => allByClass(rt.tree, 'wl-card').find((card) => textOf(card).includes(title));
  const closeDetails = () => walk(rt.tree).find((node) => node.type === 'button' && node.props && node.props['aria-label'] === '关闭详情');
  const editInputFor = (name) => walk(rt.tree).find((node) => node.type === 'input' && node.props && node.props['aria-label'] === `分类新名称：${name}`);
  try {
    await rt.mount();
    await rt.waitFor(() => byClass(rt.tree, 'wl-card'), 'classification fixture cards');
    assert.equal(allByClass(rt.tree, 'wl-card').length, 3);

    // The manager lists existing classes, creates one with auto-trimmed whitespace,
    // and rejects a duplicate while preserving the pending edit.
    button(rt.tree, '分类管理').props.onClick();
    await rt.waitFor(() => byClass(rt.tree, 'wl-catmodal'), 'classification manager');
    assert.equal(byClass(rt.tree, 'wl-catmodal').props['aria-label'], '文献分类管理');
    assert.equal(allByClass(rt.tree, 'wl-cat-row').length, 2);
    assert.ok(textOf(byClass(rt.tree, 'wl-catmodal')).includes('在用分类 2 个'));
    assert.ok(textOf(byClass(rt.tree, 'wl-catmodal')).includes('未分类 1 篇'));
    byId(rt.tree, 'wl-cat-new-name').props.onChange({ target: { value: '  终点毁伤与弹药  ' } });
    await rt.advance(1);
    assert.equal(button(rt.tree, '新建分类').props.disabled, false);
    walk(rt.tree).find((node) => node.type === 'form' && String(node.props?.className || '').split(/\s+/).includes('wl-cat-create')).props.onSubmit({ preventDefault() {} });
    await rt.waitFor(() => textOf(rt.tree).includes('已新建分类「终点毁伤与弹药」'), 'create confirmation');
    assert.deepEqual(mutations[0], { path: '/classification-create', body: { name: '终点毁伤与弹药' } });
    assert.equal(allByClass(rt.tree, 'wl-cat-row').length, 3);
    assert.ok(catRow(newId));
    assert.equal(byId(rt.tree, 'wl-cat-new-name').props.value, '');

    button(catRow(newId), '改名').props.onClick();
    await rt.advance(1);
    assert.equal(editInputFor('终点毁伤与弹药').props.value, '终点毁伤与弹药');
    editInputFor('终点毁伤与弹药').props.onChange({ target: { value: '终点毁伤效应' } });
    await rt.advance(1);
    button(rt.tree, '保存名称').props.onClick();
    await rt.waitFor(() => textOf(rt.tree).includes('已把分类显示名改为「终点毁伤效应」'), 'rename confirmation');
    assert.deepEqual(mutations.at(-1), { path: '/classification-rename', body: { id: newId, name: '终点毁伤效应' } });
    assert.match(textOf(catRow(newId)), /终点毁伤效应.*0 篇/u);

    button(catRow(newId), '改名').props.onClick();
    await rt.advance(1);
    editInputFor('终点毁伤效应').props.onChange({ target: { value: legacyId } });
    await rt.advance(1);
    button(rt.tree, '保存名称').props.onClick();
    await rt.waitFor(() => {
      const alert = errAlert();
      return alert && textOf(alert).includes(`分类操作失败：已有同名或显示名相同的分类：${legacyId}`);
    }, 'duplicate name alert');
    assert.equal(mutations.at(-1).path, '/classification-rename');
    assert.equal(editInputFor('终点毁伤效应').props.value, legacyId, 'the rejected name stays editable');
    assert.match(textOf(catRow(newId)), /终点毁伤效应/u, 'the saved name is unchanged after the rejected rename');
    button(catRow(newId), '取消').props.onClick();
    await rt.advance(1);
    assert.equal(editInputFor('终点毁伤效应'), undefined);
    assert.equal(errAlert(), undefined);

    // Deleting a category merges its manual member into the chosen custom class.
    button(catRow(catAId), '删除 / 合并…').props.onClick();
    await rt.advance(1);
    const mergeSelect = walk(rt.tree).find((node) => node.type === 'select' && node.props && node.props['aria-label'] === '删除「反应材料与冲击引发」后文献的去向');
    assert.ok(mergeSelect);
    assert.ok(button(rt.tree, '确认删除并移到未分类'), 'the default destination is 未分类');
    mergeSelect.props.onChange({ target: { value: newId } });
    await rt.advance(1);
    button(rt.tree, '确认删除并合并').props.onClick();
    await rt.waitFor(() => textOf(rt.tree).includes('已删除分类「反应材料与冲击引发」，1 篇文献并入「终点毁伤效应」'), 'merge confirmation');
    assert.deepEqual(mutations.at(-1), { path: '/classification-delete', body: { id: catAId, moveTo: newId } });
    assert.equal(catRow(catAId), undefined);
    assert.match(textOf(catRow(newId)), /1 篇/u);
    assert.equal(allByClass(rt.tree, 'wl-cat-row').length, 2);
    assert.equal(snapshot().docs[manualDoc.id].domain, '终点毁伤效应');
    walk(rt.tree).find((node) => node.props && node.props['aria-label'] === '关闭分类管理').props.onClick();
    await rt.advance(2);
    assert.equal(byClass(rt.tree, 'wl-catmodal'), undefined);

    // Local keyword filtering follows the migrated domain/tag without clearing the reader query.
    searchInput(rt.tree).props.onChange({ target: { value: '终点毁伤效应' } });
    await rt.advance(3);
    assert.equal(allByClass(rt.tree, 'wl-card').length, 1);
    assert.ok(textOf(byClass(rt.tree, 'wl-card')).includes('人工归架文献'));
    searchInput(rt.tree).props.onChange({ target: { value: '反应材料与冲击引发' } });
    await rt.advance(3);
    assert.equal(allByClass(rt.tree, 'wl-card').length, 0, 'the deleted category name no longer matches its migrated member');
    searchInput(rt.tree).props.onChange({ target: { value: '' } });
    await rt.advance(2);

    // Single-document assignment: a failed request keeps the chosen option for retry.
    cardByTitle('旧目录冲击波文献').props.onClick();
    await rt.waitFor(() => byId(rt.tree, 'wl-classify-target'), 'classification editor');
    assert.equal(byId(rt.tree, 'wl-classify-target').props.value, legacyId);
    assert.ok(textOf(byClass(rt.tree, 'wl-classify-panel')).includes('按原有人工目录归类 · 可调整'));
    assert.equal(button(rt.tree, '撤销分类修改'), undefined);
    assert.equal(button(rt.tree, '应用分类').props.disabled, true);
    byId(rt.tree, 'wl-classify-target').props.onChange({ target: { value: newId } });
    await rt.advance(1);
    assert.equal(button(rt.tree, '应用分类').props.disabled, false);
    failAssignOnce = true;
    button(rt.tree, '应用分类').props.onClick();
    await rt.waitFor(() => textOf(rt.tree).includes('分类修改失败：模拟分类服务不可用'), 'assign failure alert');
    assert.equal(byId(rt.tree, 'wl-classify-target').props.value, newId, 'the failed choice remains selected');
    assert.equal(button(rt.tree, '应用分类').props.disabled, false, 'the failed assignment can be retried');
    assert.equal(snapshot().docs[legacyDoc.id].domain, fixedDomain, 'the failed request did not change the catalogue');
    button(rt.tree, '应用分类').props.onClick();
    await rt.waitFor(() => textOf(rt.tree).includes('已更新归类。领域标签、筛选、卡片和检索结果现在使用同一套显示值'), 'assign confirmation');
    const assignCalls = mutations.filter((item) => item.path === '/classification-assign');
    assert.equal(assignCalls.length, 2);
    assert.deepEqual(assignCalls[0].body, { id: legacyDoc.id, categoryId: newId });
    assert.deepEqual(assignCalls[1].body, { id: legacyDoc.id, categoryId: newId });
    assert.equal(byId(rt.tree, 'wl-classify-target').props.value, newId);
    assert.ok(textOf(byClass(rt.tree, 'wl-classify-panel')).includes('已人工归类 · 用于领域标签、筛选和卡片显示；可撤销'));
    assert.ok(button(rt.tree, '撤销分类修改'));
    closeDetails().props.onClick();
    await rt.advance(2);
    searchInput(rt.tree).props.onChange({ target: { value: '终点毁伤效应' } });
    await rt.advance(3);
    assert.equal(allByClass(rt.tree, 'wl-card').length, 2, 'both manually assigned cards now match the domain');
    assert.ok(cardByTitle('人工归架文献'));
    assert.ok(cardByTitle('旧目录冲击波文献'));
    searchInput(rt.tree).props.onChange({ target: { value: '' } });
    await rt.advance(2);

    // Undo returns the directory-classified document to its original directory and
    // leaves the other manual member in the custom category.
    cardByTitle('旧目录冲击波文献').props.onClick();
    await rt.waitFor(() => byId(rt.tree, 'wl-classify-target'), 'reopened classification editor');
    assert.equal(byId(rt.tree, 'wl-classify-target').props.value, newId);
    assert.ok(textOf(byClass(rt.tree, 'wl-classify-panel')).includes('已人工归类'));
    button(rt.tree, '撤销分类修改').props.onClick();
    await rt.waitFor(() => textOf(rt.tree).includes('已撤销本页人工归类，恢复为原有目录、迁移后的归类或未分类。'), 'reset confirmation');
    assert.deepEqual(mutations.at(-1), { path: '/classification-reset', body: { id: legacyDoc.id } });
    assert.equal(byId(rt.tree, 'wl-classify-target').props.value, legacyId);
    assert.ok(textOf(byClass(rt.tree, 'wl-classify-panel')).includes('按原有人工目录归类 · 可调整'));
    assert.equal(button(rt.tree, '撤销分类修改'), undefined);
    closeDetails().props.onClick();
    await rt.advance(2);
    searchInput(rt.tree).props.onChange({ target: { value: '终点毁伤效应' } });
    await rt.advance(3);
    assert.equal(allByClass(rt.tree, 'wl-card').length, 1);
    assert.ok(cardByTitle('人工归架文献'));
    assert.equal(cardByTitle('旧目录冲击波文献'), undefined);
    searchInput(rt.tree).props.onChange({ target: { value: '' } });
    await rt.advance(2);
    assert.equal(allByClass(rt.tree, 'wl-card').length, 3);
    assert.equal(rt.error, null);
  } finally { await rt.unmount(); }
});

await check('classification editor sizing keeps full category titles visible and the action buttons at the select control height', async () => {
  const rule = (selector) => {
    const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const match = code.match(new RegExp(escaped + '\\{([^}]*)\\}'));
    assert.ok(match, `missing CSS rule: ${selector}`);
    return match[1];
  };
  const select = rule('.wl-classify-panel .wl-manage-row .wl-select');
  assert.ok(select.includes('max-width:none'), 'classification select is no longer capped at the narrow global max-width');
  assert.ok(/flex:1 1 \d+px/.test(select), 'classification select shares the available row width so long category names fit');
  assert.ok(select.includes('height:36px'), 'classification select has an explicit shared control height');
  const button = rule('.wl-classify-panel .wl-manage-row .wl-btn');
  assert.ok(button.includes('height:36px') && button.includes('line-height:1'), 'action buttons match the select height instead of inheriting tall padding');
  assert.ok(button.includes('flex:none'), 'the buttons keep their intrinsic width while the select expands');
});

await check('automatic classification shows accepted and suggested badges, lets a human confirm or revoke an automatic decision, and adopts a suggestion only through manual confirmation', async () => {
  const catA = { id: 'cat-auto-a', name: '反应材料与冲击引发', shortName: '反应材料与冲击引发', count: 0, custom: true, legacy: false };
  const catB = { id: 'cat-auto-b', name: '02_弹药与战斗部', shortName: '弹药与战斗部', count: 0, custom: false, legacy: true };
  const categories = [catA, catB];
  const autoEvidence = (status, targetId, suggestedId, confidence, keywordGap, contentConfidence) => ({
    status, categoryId: targetId, suggestedCategoryId: suggestedId,
    confidence, margin: 0.31, tier: status === 'accepted' ? 'strong' : 'weak',
    top: [{ categoryId: suggestedId, name: suggestedId === catA.id ? catA.name : catB.name, probability: confidence }],
    signals: {
      keyword: {
        available: true, gap: keywordGap, source: 'author',
        top: [{ categoryId: suggestedId, name: suggestedId === catA.id ? catA.name : catB.name, score: 0.9, matched: ['冲击波', '爆轰'] }],
        terms: ['冲击波', '爆轰'],
      },
      content: { available: true, confidence: contentConfidence, margin: 0.22 },
    },
    reasons: ['作者关键词首选「' + (suggestedId === catA.id ? catA.name : catB.name) + '」', '全文内容向量复核达到门槛'],
    ruleVersion: 'local-auto-0.1', modelVersion: 'test-dual-signal-1.0', autoAt: '2026-12-25T04:10:00Z',
  });
  const acceptedAuto = autoEvidence('accepted', catA.id, catA.id, 0.96, 0.71, 0.97);
  const suggestedAuto = autoEvidence('abstained', null, catB.id, 0.72, 0.21, 0.74);
  const docs = new Map([
    ['文献/auto-accepted.md', {
      title: '自动接受文献', category: catA.id, origin: 'auto', domain: catA.shortName, auto: acceptedAuto,
    }],
    ['文献/root-suggested.md', {
      title: '仅有建议文献', category: null, origin: 'none', domain: '未分类', auto: suggestedAuto,
    }],
  ]);
  let version = 0;
  const mutations = [];
  const clone = (value) => JSON.parse(JSON.stringify(value));
  const categoryFor = (id) => categories.find((item) => item.id === id) || null;
  const snapshot = () => {
    for (const item of categories) item.count = [...docs.values()].filter((doc) => doc.category === item.id).length;
    const rendered = [...docs.entries()].map(([id, doc]) => {
      const category = categoryFor(doc.category);
      const entry = {
        id, path: id, title: doc.title, authors: ['作者甲'], year: 2024, doi: '10.1234/ui.auto', abstract: '',
        collection: '文献', format: 'PDF', updatedAt: '2026-12-25T04:00:00Z', hasSource: true, domain: doc.domain,
        tags: [doc.domain, 'PDF'],
        classification: {
          categoryId: doc.category || null, categoryName: category ? category.name : null, origin: doc.origin,
          canUndo: doc.origin === 'manual', auto: doc.auto ? clone(doc.auto) : null,
          automatic: doc.origin === 'auto' && doc.auto?.status === 'accepted' ? clone(doc.auto) : null,
        },
      };
      if (doc.category) entry.category = doc.category;
      return entry;
    });
    return {
      ...overview(`auto-${version}`, rendered),
      classification: {
        version: 1, categories: categories.map((item) => ({ ...item })), archivedCount: 0,
        manualCount: [...docs.values()].filter((doc) => doc.origin === 'manual').length,
        unclassified: { count: [...docs.values()].filter((doc) => !doc.category).length, label: '未分类' },
      },
    };
  };
  const detailFor = (id) => {
    const entry = snapshot().docs[id];
    return entry ? { ...entry, metadata: bibliographicDetail(entry, null) } : null;
  };
  const routes = {
    '/overview': () => jsonResponse(200, snapshot()),
    '/document': (entry) => {
      const detail = detailFor(new URLSearchParams(entry.query).get('id'));
      return detail ? jsonResponse(200, detail) : jsonResponse(404, { error: '文档不存在' });
    },
    '/classification-assign': (entry) => {
      mutations.push({ path: entry.path, body: entry.body });
      const doc = docs.get(entry.body.id);
      if (!doc) return jsonResponse(404, { error: '文档不存在' });
      if (!doc.manualBaseline) doc.manualBaseline = { category: doc.category, origin: doc.origin, domain: doc.domain, auto: clone(doc.auto) };
      const target = entry.body.categoryId ? categoryFor(entry.body.categoryId) : null;
      if (entry.body.categoryId && !target) return jsonResponse(400, { error: '目标分类不存在或已归档' });
      doc.category = target ? target.id : null;
      doc.origin = 'manual';
      doc.domain = target ? target.shortName : '未分类';
      version += 1;
      return jsonResponse(200, { ok: true, document: detailFor(entry.body.id), overview: snapshot() });
    },
    '/classification-reset': (entry) => {
      mutations.push({ path: entry.path, body: entry.body });
      const doc = docs.get(entry.body.id);
      if (!doc) return jsonResponse(404, { error: '文档不存在' });
      let changed = false;
      if (doc.origin === 'manual' && doc.manualBaseline) {
        Object.assign(doc, doc.manualBaseline);
        delete doc.manualBaseline;
        changed = true;
      } else if (doc.origin === 'auto') {
        // Mirror the production store: revocation is not a manual decision; it
        // clears the applied category and the suggestion and records dismissal.
        doc.origin = 'none';
        doc.category = null;
        doc.domain = '未分类';
        doc.auto = { ...doc.auto, status: 'abstained', categoryId: null, suggestedCategoryId: null, dismissed: true };
        changed = true;
      }
      version += 1;
      return jsonResponse(200, { ok: true, changed, document: detailFor(entry.body.id), overview: snapshot() });
    },
  };
  const rt = createHarness(snapshot(), routes);
  const cardByTitle = (title) => allByClass(rt.tree, 'wl-card').find((card) => textOf(card).includes(title));
  const panel = () => byClass(rt.tree, 'wl-classify-panel');
  const closeDetails = () => walk(rt.tree).find((node) => node.type === 'button' && node.props && node.props['aria-label'] === '关闭详情');
  try {
    await rt.mount();
    await rt.waitFor(() => allByClass(rt.tree, 'wl-card').length === 2, 'automatic classification cards');
    assert.ok(textOf(cardByTitle('自动接受文献')).includes('自动归类 · 待核对'));
    assert.ok(textOf(cardByTitle('仅有建议文献')).includes('建议：弹药与战斗部 · 待确认'));
    assert.equal(allByClass(rt.tree, 'wl-auto-badge').length, 2);

    // Local filtering follows the accepted automatic category; a pending
    // suggestion is not an assigned category and does not match its tag.
    searchInput(rt.tree).props.onChange({ target: { value: '反应材料与冲击引发' } });
    await rt.advance(3);
    assert.equal(allByClass(rt.tree, 'wl-card').length, 1);
    assert.ok(cardByTitle('自动接受文献'));
    searchInput(rt.tree).props.onChange({ target: { value: '弹药与战斗部' } });
    await rt.advance(3);
    assert.equal(allByClass(rt.tree, 'wl-card').length, 0, 'an abstained suggestion does not masquerade as a classification');
    searchInput(rt.tree).props.onChange({ target: { value: '' } });
    await rt.advance(2);

    cardByTitle('自动接受文献').props.onClick();
    await rt.waitFor(() => byId(rt.tree, 'wl-classify-target'), 'automatic document detail');
    assert.equal(byId(rt.tree, 'wl-classify-target').props.value, catA.id);
    assert.ok(textOf(panel()).includes('本地自动归类 · 两条独立信号一致且达到门槛，自动采用；如不正确可改选或撤销'));
    assert.ok(textOf(panel()).includes('命中的作者关键词：冲击波、爆轰'));
    assert.ok(textOf(panel()).includes('全文内容向量复核达到门槛'));
    assert.ok(button(rt.tree, '撤销自动归类'));
    assert.equal(button(rt.tree, '撤销分类修改'), undefined);
    // The accepted result is marked 待核对. The detail panel must offer a
    // prominent explicit confirmation, not only a disabled 应用分类 button.
    assert.ok(button(rt.tree, '核对无误，确认分类'), 'an automatic accepted result has a visible confirmation button');
    assert.equal(button(rt.tree, '应用分类'), undefined);
    button(rt.tree, '核对无误，确认分类').props.onClick();
    await rt.waitFor(() => textOf(panel()).includes('已核对并确认此分类为人工确认归类'), 'explicit confirmation of an automatic category');
    assert.deepEqual(mutations.at(-1), { path: '/classification-assign', body: { id: '文献/auto-accepted.md', categoryId: catA.id } });
    assert.ok(textOf(panel()).includes('已人工归类 · 用于领域标签、筛选和卡片显示；可撤销'));
    assert.ok(button(rt.tree, '撤销分类修改'));
    assert.equal(button(rt.tree, '核对无误，确认分类'), undefined);
    assert.equal(button(rt.tree, '撤销自动归类'), undefined);
    assert.equal(allByClass(cardByTitle('自动接受文献'), 'wl-auto-badge').length, 0, 'confirmed classification no longer asks for review');
    button(rt.tree, '撤销分类修改').props.onClick();
    await rt.waitFor(() => textOf(panel()).includes('已撤销本页人工归类，恢复为本地自动识别结果'), 'restore the automatic result after undoing confirmation');
    assert.ok(button(rt.tree, '核对无误，确认分类'), 'the restored automatic result can be confirmed again');
    assert.ok(button(rt.tree, '撤销自动归类'));
    assert.equal(button(rt.tree, '撤销分类修改'), undefined);
    assert.ok(textOf(cardByTitle('自动接受文献')).includes('自动归类 · 待核对'));
    button(rt.tree, '撤销自动归类').props.onClick();
    await rt.waitFor(() => textOf(panel()).includes('已撤销自动归类，保留为未分类；没有改动原文、目录或向量'), 'automatic classification revocation');
    assert.deepEqual(mutations.at(-1), { path: '/classification-reset', body: { id: '文献/auto-accepted.md' } });
    assert.equal(byId(rt.tree, 'wl-classify-target').props.value, '');
    assert.ok(textOf(panel()).includes('已撤销自动归类 · 保留未分类，上次识别结果不再作为分类或建议显示'));
    assert.ok(textOf(panel()).includes('上次本地自动识别的依据（已撤销，不再自动采用）'));
    assert.equal(button(rt.tree, '撤销自动归类'), undefined, 'a revoked result cannot be revoked a second time');
    assert.equal(button(rt.tree, '填入建议分类'), undefined, 'revocation does not leave the rejected suggestion active');
    assert.equal(allByClass(cardByTitle('自动接受文献'), 'wl-auto-badge').length, 0, 'the revoked automatic badge no longer appears on the card');
    assert.equal(allByClass(rt.tree, 'wl-auto-badge').length, 1, 'the unrelated suggestion badge remains visible for its own document');
    assert.ok(cardByTitle('自动接受文献'));
    closeDetails().props.onClick();
    await rt.advance(2);

    // A suggestion is filled into the draft, but nothing changes until the
    // reader presses 应用分类; only then does it become a manual assignment.
    cardByTitle('仅有建议文献').props.onClick();
    await rt.waitFor(() => byId(rt.tree, 'wl-classify-target'), 'suggested document detail');
    assert.equal(byId(rt.tree, 'wl-classify-target').props.value, '');
    assert.ok(textOf(panel()).includes('未自动归类 · 两条信号未同时过门槛，只保留候选，等待人工确认'));
    assert.ok(textOf(panel()).includes('本地识别建议归入「02_弹药与战斗部」。这只是候选，尚未作为确定分类显示'));
    assert.equal(button(rt.tree, '撤销自动归类'), undefined);
    assert.ok(button(rt.tree, '填入建议分类'));
    button(rt.tree, '填入建议分类').props.onClick();
    await rt.advance(2);
    assert.equal(byId(rt.tree, 'wl-classify-target').props.value, catB.id);
    assert.ok(textOf(panel()).includes('已填入识别建议，请核对后点“应用分类”人工确认。'));
    assert.equal(button(rt.tree, '应用分类').props.disabled, false);
    const assignsBeforeSuggestion = mutations.filter((item) => item.path === '/classification-assign').length;
    assert.equal(assignsBeforeSuggestion, 1, 'only the earlier automatic-confirmation click has written an assignment');
    assert.ok(button(rt.tree, '确认采用建议'), 'a suggestion also has a direct confirmation action');
    assert.equal(mutations.filter((item) => item.path === '/classification-assign').length, assignsBeforeSuggestion, 'filling a suggestion must not save or auto-apply it');
    assert.ok(textOf(cardByTitle('仅有建议文献')).includes('建议：弹药与战斗部 · 待确认'));
    button(rt.tree, '应用分类').props.onClick();
    await rt.waitFor(() => textOf(panel()).includes('已更新归类。'), 'manual confirmation of suggestion');
    assert.deepEqual(mutations.at(-1), { path: '/classification-assign', body: { id: '文献/root-suggested.md', categoryId: catB.id } });
    assert.ok(textOf(panel()).includes('已人工归类 · 用于领域标签、筛选和卡片显示；可撤销'));
    assert.ok(button(rt.tree, '撤销分类修改'));
    assert.equal(button(rt.tree, '撤销自动归类'), undefined);
    assert.ok(textOf(cardByTitle('仅有建议文献')).includes('弹药与战斗部'));
    assert.ok(!textOf(cardByTitle('仅有建议文献')).includes('建议：'));
    assert.equal(allByClass(rt.tree, 'wl-auto-badge').length, 0);

    // Undoing the human confirmation restores the earlier non-binding suggestion,
    // not an automatically assigned category.
    button(rt.tree, '撤销分类修改').props.onClick();
    await rt.waitFor(() => textOf(panel()).includes('已撤销本页人工归类，恢复为原有目录、迁移后的归类或未分类。'), 'manual confirmation undo');
    assert.equal(byId(rt.tree, 'wl-classify-target').props.value, '');
    assert.ok(textOf(panel()).includes('未自动归类 · 两条信号未同时过门槛，只保留候选，等待人工确认'));
    assert.ok(button(rt.tree, '填入建议分类'));
    assert.ok(textOf(cardByTitle('仅有建议文献')).includes('建议：弹药与战斗部 · 待确认'));
    // A reader who does not want to edit first can confirm the suggestion in
    // one click. It is still a manual assignment, never an implicit adoption.
    assert.ok(button(rt.tree, '确认采用建议').props.disabled === false);
    button(rt.tree, '确认采用建议').props.onClick();
    await rt.waitFor(() => textOf(panel()).includes('已确认采用本地建议分类，并作为人工确认归类保存'), 'one-click manual confirmation of a suggestion');
    assert.deepEqual(mutations.at(-1), { path: '/classification-assign', body: { id: '文献/root-suggested.md', categoryId: catB.id } });
    assert.ok(textOf(panel()).includes('已人工归类 · 用于领域标签、筛选和卡片显示；可撤销'));
    assert.ok(button(rt.tree, '撤销分类修改'));
    assert.ok(!textOf(cardByTitle('仅有建议文献')).includes('建议：'));
    button(rt.tree, '撤销分类修改').props.onClick();
    await rt.waitFor(() => textOf(panel()).includes('已撤销本页人工归类，恢复为原有目录、迁移后的归类或未分类。'), 'undo one-click suggestion confirmation');
    assert.ok(button(rt.tree, '确认采用建议'), 'the suggestion is available again after undo');
    assert.ok(textOf(cardByTitle('仅有建议文献')).includes('建议：弹药与战斗部 · 待确认'));
    assert.equal(rt.error, null);
  } finally { await rt.unmount(); }
});

await check('automatic classification progress polls to completion without clearing the reader query, and a failed run retries explicitly', async () => {
  let overviewCalls = 0;
  let statusCalls = 0;
  const running = { version: 1, rulesVersion: 'local-auto-0.1', available: true, running: true, processed: 1, total: 3, pending: 2, accepted: 1, abstained: 0, dismissed: 0, error: null };
  const halfway = { ...running, processed: 2, pending: 1, abstained: 1 };
  const terminal = { ...running, running: false, processed: 3, total: 3, pending: 0, accepted: 1, abstained: 2 };
  const before = { ...overview('v1', [{ ...oldDoc, title: '自动分类前旧卡' }]), autoClassification: running };
  const after = { ...overview('v2', [{ ...oldDoc, title: '自动分类后新卡' }]), autoClassification: terminal };
  const routes = {
    '/overview': () => jsonResponse(200, ++overviewCalls === 1 ? before : after),
    '/auto-classification-status': () => {
      statusCalls += 1;
      return jsonResponse(200, statusCalls === 1 ? halfway : terminal);
    },
  };
  const rt = createHarness(before, routes);
  try {
    await rt.mount();
    await rt.waitFor(() => byClass(rt.tree, 'wl-autobanner'), 'automatic classification progress banner');
    assert.ok(textOf(byClass(rt.tree, 'wl-autobanner')).includes('正在本地自动分类未归类文献：已处理 1 / 3 篇'));
    assert.ok(textOf(byClass(rt.tree, 'wl-autobanner')).includes('目前自动采用 1 篇，把握不够的只保留建议'));
    assert.ok(textOf(byClass(rt.tree, 'wl-autobanner')).includes('可继续浏览、搜索和切换页面'));
    assert.equal(button(rt.tree, '开始自动分类'), undefined, 'a running classification does not offer a misleading start button');
    assert.equal(statusCalls, 0, 'the first poll waits for its timer');

    searchInput(rt.tree).props.onChange({ target: { value: '自动分类' } });
    await rt.advance(10);
    assert.ok(textOf(rt.tree).includes('自动分类前旧卡'));
    await rt.advance(800);
    assert.ok(statusCalls >= 1);
    await rt.waitFor(() => textOf(byClass(rt.tree, 'wl-autobanner') || rt.tree).includes('已处理 2 / 3 篇'), 'mid-run automatic classification progress');
    await rt.advance(1200);
    await rt.waitFor(() => textOf(rt.tree).includes('自动分类后新卡'), 'catalogue refresh after automatic classification');
    assert.equal(searchInput(rt.tree).props.value, '自动分类', 'poll completion does not clear the reader query');
    assert.equal(byClass(rt.tree, 'wl-autobanner'), undefined, 'the completed automatic classification leaves no banner behind');
    assert.equal(rt.error, null);
  } finally { await rt.unmount(); }

  const failure = {
    ...overview('v1', [{ ...oldDoc, title: '自动分类前旧卡' }]),
    autoClassification: { ...running, running: false, processed: 1, pending: 2, accepted: 0, error: '本地分类进程异常' },
  };
  let retried = 0;
  let runBody = null;
  let failOverviewCalls = 0;
  const failRoutes = {
    '/overview': () => jsonResponse(200, ++failOverviewCalls === 1 ? failure : after),
    '/auto-classification-status': () => jsonResponse(200, failure.autoClassification),
    '/auto-classification-run': (entry) => {
      runBody = entry.body;
      retried += 1;
      return jsonResponse(200, { ok: true, autoClassification: terminal });
    },
  };
  const retry = createHarness(failure, failRoutes);
  try {
    await retry.mount();
    await retry.waitFor(() => byClass(retry.tree, 'wl-autobanner'), 'automatic classification failure banner');
    assert.ok(byClass(retry.tree, 'wl-autobanner').props.className.includes('err'));
    assert.ok(textOf(retry.tree).includes('本地自动分类暂未完成：本地分类进程异常'));
    assert.ok(textOf(retry.tree).includes('已保存的归类、原文和检索不受影响'));
    assert.ok(button(retry.tree, '重试自动分类'));
    button(retry.tree, '重试自动分类').props.onClick();
    await retry.waitFor(() => textOf(retry.tree).includes('自动分类后新卡'), 'automatic classification retry completion');
    assert.equal(retried, 1);
    assert.deepEqual(runBody, { force: true }, 'an error retry explicitly asks to rerun unresolved documents');
    assert.equal(byClass(retry.tree, 'wl-autobanner'), undefined, 'the success banner is removed after a retry succeeds');
    assert.equal(retry.error, null);
  } finally { await retry.unmount(); }
});

await check('quality ledger runs apply and rollback in a non-blocking background dock and keeps reader state', async () => {
  const rules = [
    { id: 'control_chars', label: '移除 C0/C1 控制字符', description: '删除不可见控制码' },
    { id: 'zero_width', label: '移除零宽与软连字符', description: '删除零宽等不可见字符' },
    { id: 'template_pua', label: '移除模板装饰 PUA', description: '只删除已确认的模板字符' },
    { id: 'cjk_spaces', label: '清理中文之间的多余空格', description: '跳过代码围栏' },
    { id: 'crlf', label: '统一换行为 LF', description: '保留行尾两空格' },
  ];
  const safeRuleIds = rules.map((rule) => rule.id);
  const makeQuality = (overrides = {}) => ({
    generatedAt: '2026-12-26T15:20:00.000Z', rulesVersion: 'quality-rules-1.0', rules, safeRuleIds,
    totals: { documents: 30, cleanDocuments: 24, noticeDocuments: 4, reviewDocuments: 2, pending: 1 },
    checks: [
      { id: 'documents', label: 'Markdown 文档数', ok: true, expected: 30, actual: 30 },
      { id: 'bytes', label: 'Markdown 字节数', ok: true, expected: 1000, actual: 1000 },
    ],
    issueGroups: [
      { id: 'cjk_spaces', label: '中文之间多余空格', hint: '提示项', severity: 'notice', documents: 3, occurrences: 7 },
      { id: 'private_use', label: '私有区字符', hint: '需要核对', severity: 'review', documents: 2, occurrences: 12 },
    ],
    pendingList: [{
      id: 'pending-1', source: 'D:\\\\待审\\\\bad.txt', collection: '测试集合', title: '待审样本文档',
      issues: [{ code: 'private_use', severity: 'high', title: '公式/符号区存在大量私有区字符', count: 60 }],
    }],
    latestAppliedOperation: null, operations: [],
    ...overrides,
  });
  const q1 = makeQuality();
  const q2 = makeQuality({ totals: { documents: 30, cleanDocuments: 23, noticeDocuments: 5, reviewDocuments: 2, pending: 0 }, pendingList: [] });
  const q3 = makeQuality({
    totals: { documents: 30, cleanDocuments: 24, noticeDocuments: 5, reviewDocuments: 1, pending: 0 }, pendingList: [],
    latestAppliedOperation: { id: 'op-quality-1', appliedAt: '2026-12-26T15:21:00.000Z', changedDocuments: 1, rulesVersion: 'quality-rules-1.0' },
  });
  const q4 = makeQuality({ totals: q3.totals, pendingList: [], latestAppliedOperation: null });
  const preview = {
    ruleIds: safeRuleIds, scannedDocuments: 30, changedDocuments: 1, totalChanges: 2, countsByRule: { cjk_spaces: 2 },
    documents: [{
      rel: '文献/alpha.md', totalChanges: 2, bytesBefore: 40, bytesAfter: 38,
      applied: [{ id: 'cjk_spaces', label: '清理中文之间的多余空格', count: 2 }],
      diff: { changedLines: [{ line: 3, before: '中文 空格 示例', after: '中文空格示例' }], totalChangedLines: 1, truncated: false },
    }],
    truncated: false,
  };
  let quality = q1;
  const pendingCalls = [];
  const previewCalls = [];
  const applyCalls = [];
  const rollbackBodies = [];
  const refreshCalls = [];
  const applyJobId = 'job-quality-apply-1';
  const rollbackJobId = 'job-quality-rollback-1';
  const makeJob = (id, kind, overrides = {}) => ({
    id, kind, status: 'running', phase: kind === 'rollback' ? 'restoring' : 'writing',
    progress: 10, total: 30, processed: 3, changedDocuments: 0, restoredDocuments: 0,
    operationId: null, message: '', warnings: [], ...overrides,
  });
  const startApplyJob = makeJob(applyJobId, 'apply', { message: '正在写入规范化结果' });
  const progressApplyOne = { ...startApplyJob, progress: 40, processed: 12 };
  const progressApplyTwo = { ...startApplyJob, progress: 70, processed: 21 };
  const doneApplyJob = {
    ...startApplyJob, status: 'done', phase: 'done', progress: 100, processed: 30,
    changedDocuments: 1, operationId: 'op-quality-1', message: '规范化完成：1 篇文档已更新',
  };
  const startRollbackJob = makeJob(rollbackJobId, 'rollback', { progress: 35, processed: 10, operationId: 'op-quality-1', message: '正在恢复备份文档' });
  const progressRollbackOne = { ...startRollbackJob, phase: 'embedding', progress: 55, processed: 16, message: '正在更新语义索引' };
  const doneRollbackJob = {
    ...startRollbackJob, status: 'done', phase: 'done', progress: 100, processed: 30,
    restoredDocuments: 1, message: '回滚完成：1 篇文档已恢复',
  };
  let applyPolls = 0;
  let rollbackPolls = 0;
  const base = { ...overview('base', [{ ...oldDoc }, { ...newDoc }]), quality: { pending: 1 } };
  const refreshed = overview('after-quality', [{ ...oldDoc }, { ...newDoc }]);
  const routes = {
    '/quality': () => jsonResponse(200, quality),
    '/quality-preview': (entry) => { previewCalls.push(entry.body); return jsonResponse(200, { ...preview, ruleIds: entry.body.ruleIds }); },
    '/quality-pending': (entry) => {
      pendingCalls.push(entry.body); quality = q2;
      return jsonResponse(200, { pendingId: entry.body.id, discarded: false, overview: q2 });
    },
    '/quality-apply': (entry) => {
      applyCalls.push(entry.body); quality = q3;
      return jsonResponse(200, startApplyJob);
    },
    '/quality-rollback': (entry) => {
      rollbackBodies.push(entry.body); quality = q4;
      return jsonResponse(200, startRollbackJob);
    },
    '/quality-status': (entry) => {
      const id = new URLSearchParams(entry.query).get('id');
      if (id === applyJobId) {
        applyPolls += 1;
        return jsonResponse(200, applyPolls === 1 ? progressApplyOne : applyPolls === 2 ? progressApplyTwo : doneApplyJob);
      }
      if (id === rollbackJobId) {
        rollbackPolls += 1;
        return jsonResponse(200, rollbackPolls === 1 ? progressRollbackOne : doneRollbackJob);
      }
      return jsonResponse(404, { error: '任务不存在' });
    },
    '/refresh': () => { refreshCalls.push(1); return jsonResponse(200, refreshed); },
  };
  const rt = createHarness(base, routes);
  const panel = () => byClass(rt.tree, 'wl-quality');
  const dock = () => byClass(rt.tree, 'wl-taskdock');
  const btn = (label) => button(panel(), label);
  try {
    await rt.mount();
    await rt.waitFor(() => searchInput(rt.tree), 'initial catalogue');
    await rt.waitFor(() => walk(rt.tree).some((node) => node.type === 'button' && textOf(node).includes('质量账本')), 'quality trigger');
    const trigger = walk(rt.tree).find((node) => node.type === 'button' && textOf(node).includes('质量账本'));
    assert.ok(textOf(trigger).includes('1'), 'the hero button shows the pending-import count');
    trigger.props.onClick();
    await rt.waitFor(() => panel() && textOf(panel()).includes('待审导入（1）'), 'quality panel with pending import');
    assert.ok(textOf(panel()).includes('规则 quality-rules-1.0'));
    assert.ok(textOf(panel()).includes('一致性检查 2/2 通过'));
    assert.ok(textOf(panel()).includes('中文之间多余空格'));
    assert.ok(textOf(panel()).includes('3 篇 · 7 处'));
    assert.ok(textOf(panel()).includes('公式/符号区存在大量私有区字符'), 'pending reasons prefer the human-readable issue title');
    assert.ok(!textOf(panel()).includes('原因：private_use'));
    const ruleInputs = walk(panel()).filter((node) => node.type === 'input' && node.props && node.props.type === 'checkbox');
    assert.equal(ruleInputs.length, 5);
    assert.ok(ruleInputs.every((input) => input.props.checked === true), 'safe rules are selected by default');
    assert.equal(btn('应用规范化').props.disabled, true, 'apply is disabled until a preview exists');
    assert.equal(btn('回滚最近一次规范化'), undefined);

    btn('接受风险并入库').props.onClick();
    await rt.waitFor(() => textOf(panel()).includes('已接受风险并入库《待审样本文档》'), 'pending accept confirmation');
    assert.deepEqual(pendingCalls, [{ id: 'pending-1', action: 'accept' }]);
    assert.ok(!textOf(panel()).includes('待审导入（'), 'the pending section disappears after it is resolved');

    btn('预览修改').props.onClick();
    await rt.waitFor(() => textOf(panel()).includes('预览：1 篇将改动，共 2 处'), 'preview summary');
    assert.deepEqual(previewCalls.at(-1), { ruleIds: safeRuleIds, includeDiff: true, diffLimit: 8 });
    assert.ok(textOf(panel()).includes('文献/alpha.md'));
    assert.equal(btn('应用规范化').props.disabled, false);
    btn('展开逐行差异（最多前 8 篇）').props.onClick();
    await rt.waitFor(() => textOf(panel()).includes('− 中文 空格 示例') && textOf(panel()).includes('+ 中文空格示例'), 'expanded line diff');

    const crlfLabel = allByClass(panel(), 'wl-quality-rule').find((node) => textOf(node).includes('统一换行为 LF'));
    const crlfInput = walk(crlfLabel).find((node) => node.type === 'input');
    crlfInput.props.onChange({ target: { checked: false } });
    await rt.waitFor(() => !textOf(panel()).includes('预览：1 篇将改动'), 'preview cleared after rule toggle');
    assert.equal(btn('应用规范化').props.disabled, true, 'changing rules invalidates the old preview');
    btn('预览修改').props.onClick();
    await rt.waitFor(() => textOf(panel()).includes('预览：1 篇将改动，共 2 处'), 'second preview after rule toggle');
    assert.deepEqual(previewCalls.at(-1).ruleIds, ['control_chars', 'zero_width', 'template_pua', 'cjk_spaces']);

    // Apply returns a running job immediately. The modal closes and the page
    // stays usable while the polled task advances in the bottom-right dock.
    btn('应用规范化').props.onClick();
    await rt.waitFor(() => !panel() && dock(), 'quality modal closes and background dock opens');
    assert.equal(byClass(rt.tree, 'wl-overlay'), undefined, 'no modal overlay remains while applying');
    assert.deepEqual(applyCalls, [{ ruleIds: ['control_chars', 'zero_width', 'template_pua', 'cjk_spaces'] }]);
    assert.equal(rt.storage.get('dsh-workspace-library.quality.active'), applyJobId);
    assert.ok(textOf(dock()).includes('后台处理中 · 正在写入规范化结果'));
    assert.ok(textOf(byClass(rt.tree, 'wl-taskpill')).includes('后台规范化中 · 3/30'));
    assert.ok(textOf(dock()).includes('10%'));
    assert.ok(textOf(dock()).includes('已处理 3 / 30 篇'));

    searchInput(rt.tree).props.onChange({ target: { value: 'Blueberry' } });
    await rt.advance(10);
    assert.equal(searchInput(rt.tree).props.value, 'Blueberry', 'search remains usable while the quality task runs');
    assert.ok(textOf(rt.tree).includes('Blueberry garden notes'));
    assert.ok(!textOf(rt.tree).includes('Orchard notes'));

    await rt.advance(500);
    await rt.waitFor(() => textOf(byClass(rt.tree, 'wl-taskpill')).includes('12/30'), 'first quality progress poll');
    assert.ok(textOf(dock()).includes('40%'));

    await rt.advance(800);
    await rt.waitFor(() => textOf(byClass(rt.tree, 'wl-taskpill')).includes('21/30'), 'second quality progress poll');
    assert.ok(textOf(dock()).includes('70%'));

    button(dock(), '收起').props.onClick();
    await rt.advance(1);
    assert.equal(byClass(rt.tree, 'wl-taskpanel'), undefined, 'running dock can be collapsed');
    assert.ok(byClass(rt.tree, 'wl-taskpill'));
    assert.equal(rt.storage.get('dsh-workspace-library.quality.active'), applyJobId, 'collapsing the dock does not cancel the task');

    await rt.advance(800);
    await rt.waitFor(() => textOf(byClass(rt.tree, 'wl-taskpill')).includes('后台规范化完成 · 1 篇'), 'completed quality pill after refresh');
    assert.ok(refreshCalls.length === 1, 'a completed quality task refreshes the catalogue once');
    assert.equal(byClass(rt.tree, 'wl-taskpanel'), undefined, 'completion does not pop the collapsed card open');
    assert.equal(rt.storage.get('dsh-workspace-library.quality.active'), undefined);
    assert.equal(searchInput(rt.tree).props.value, 'Blueberry', 'completion refresh keeps the reader query');
    assert.ok(!textOf(rt.tree).includes('Orchard notes'), 'the active filter still applies after refresh');

    byClass(rt.tree, 'wl-taskpill').props.onClick();
    await rt.waitFor(() => textOf(dock()).includes('已应用规范化，1 篇文档有改动'), 'completed quality dock');
    assert.ok(textOf(dock()).includes('操作编号 op-quality-1'));
    assert.equal(byClass(rt.tree, 'wl-task-pill-chevron').props.style.transform, 'rotate(0deg)');
    searchInput(rt.tree).props.onChange({ target: { value: '' } });
    await rt.advance(10);
    assert.ok(textOf(rt.tree).includes('Orchard notes'));

    button(dock(), '查看质量账本').props.onClick();
    await rt.waitFor(() => panel() && textOf(panel()).includes('最近一次已应用的规范化'), 'quality panel after background completion');
    assert.ok(textOf(panel()).includes('操作 op-quality-1'));
    assert.equal(dock(), undefined, 'the completed dock hands off to the quality ledger');
    assert.equal(btn('回滚最近一次规范化').props.disabled, false);

    btn('回滚最近一次规范化').props.onClick();
    await rt.waitFor(() => !panel() && dock(), 'rollback dock opens and quality modal closes');
    assert.deepEqual(rollbackBodies, [{}]);
    assert.ok(textOf(dock()).includes('后台处理中 · 正在恢复备份文档'));
    assert.ok(textOf(byClass(rt.tree, 'wl-taskpill')).includes('后台回滚中 · 10/30'));
    assert.ok(textOf(dock()).includes('35%'));

    await rt.advance(500);
    await rt.waitFor(() => textOf(byClass(rt.tree, 'wl-taskpill')).includes('16/30'), 'rollback progress poll');
    assert.ok(textOf(dock()).includes('正在更新语义索引'));

    await rt.advance(800);
    await rt.waitFor(() => textOf(byClass(rt.tree, 'wl-taskpill')).includes('后台回滚完成 · 1 篇'), 'completed rollback pill after refresh');
    assert.ok(refreshCalls.length === 2, 'rollback completion refreshes the catalogue once');
    assert.ok(textOf(dock()).includes('已回滚最近一次规范化，恢复 1 篇文档的原字节'));
    assert.ok(textOf(dock()).includes('操作编号 op-quality-1'));

    button(dock(), '查看质量账本').props.onClick();
    await rt.waitFor(() => panel() && textOf(panel()).includes('尚未应用过规范化操作。'), 'quality panel after rollback');
    assert.equal(btn('回滚最近一次规范化'), undefined, 'rollback button disappears when no applied operation remains');
    assert.equal(dock(), undefined);
    assert.equal(rt.error, null);
  } finally { await rt.unmount(); }
});

await check('import task dock reports post-import quality risks and opens the quality ledger', async () => {
  const qualitySummary = {
    generatedAt: '2026-12-27T02:00:00.000Z', documents: 30, reviewDocuments: 3, noticeDocuments: 2,
    baselineAvailable: true, changedReviewDocuments: 2, newRiskDocuments: 2,
    newRisks: [
      { rel: '文献/01_爆炸力学与冲击波/alpha.md', title: 'Alpha 文档', collection: '文献', reasons: [{ id: 'repeated_cjk', label: '中文叠字/重复', count: 4 }] },
      { rel: '文献/02_破片与壳体破碎/beta.md', title: 'Beta 文档', collection: '文献', reasons: [{ id: 'private_use', label: '私有区字符', count: 2 }] },
    ],
    priorRiskDocuments: 1, priorRisks: [{ rel: '文献/old.md', title: 'Old 文档', collection: '文献', reasons: [{ id: 'angle_markup', label: '尖括号/HTML 残留', count: 2 }] }],
    truncated: false,
  };
  const running = runningJob({ id: 'job-quality-summary', phase: 'scanning', collection: '文献', totals: { imported: 2, updated: 0, duplicates: 0, unchanged: 0, conflicts: 0, failed: 0 } });
  const done = doneJob({ id: 'job-quality-summary', collection: '文献', totals: { imported: 2, updated: 0, duplicates: 0, unchanged: 0, conflicts: 0, failed: 0 }, quality: qualitySummary });
  let currentJob = running;
  const rules = [{ id: 'cjk_spaces', label: '清理中文之间的多余空格', description: '跳过代码围栏' }];
  const qualityOverview = {
    generatedAt: '2026-12-27T02:00:00.000Z', rulesVersion: 'quality-rules-1.0', rules, safeRuleIds: ['cjk_spaces'],
    totals: { documents: 30, cleanDocuments: 24, noticeDocuments: 2, reviewDocuments: 3, pending: 0 },
    checks: [{ id: 'documents', label: 'Markdown 文档数', ok: true, expected: 30, actual: 30 }],
    issueGroups: [{ id: 'repeated_cjk', label: '中文叠字/重复', hint: '可能来自 OCR 重复，也可能是正常叠词', severity: 'review', documents: 2, occurrences: 5 }],
    pendingList: [], latestAppliedOperation: null, operations: [],
  };
  const routes = {
    '/import-current': () => jsonResponse(200, { job: currentJob }),
    '/import-status': () => jsonResponse(200, currentJob),
    '/refresh': () => jsonResponse(200, overview('after', [oldDoc, newDoc])),
    '/quality': () => jsonResponse(200, qualityOverview),
  };
  const rt = createHarness(overview('base', [oldDoc]), routes);
  try {
    await rt.mount();
    await rt.waitFor(() => textOf(byClass(rt.tree, 'wl-taskpill')).includes('正在核对质量账本'), 'scanning phase in the pill');
    byClass(rt.tree, 'wl-taskpill').props.onClick();
    await rt.advance(1);
    assert.ok(textOf(byClass(rt.tree, 'wl-taskdock')).includes('正在核对全库质量账本并标出本次新增的需复核风险'));
    assert.ok(textOf(byClass(rt.tree, 'wl-taskdock')).includes('正在核对质量账本'));
    currentJob = done;
    await rt.advance(500);
    await rt.waitFor(() => textOf(byClass(rt.tree, 'wl-taskpill')).includes('请留意提示'), 'quality-risk warning pill');
    assert.ok(textOf(byClass(rt.tree, 'wl-taskpill')).includes('后台完成，请留意提示 · 新增 2 篇'));
    const dockText = textOf(byClass(rt.tree, 'wl-taskdock'));
    assert.ok(dockText.includes('后台任务完成，请留意提示'));
    assert.ok(dockText.includes('本次导入新增 2 篇需复核'), 'the post-import quality summary is shown in the task dock');
    assert.ok(dockText.includes('质量账本需复核 3 篇 · 仅提示 2 篇'));
    assert.ok(dockText.includes('与导入前的质量账本相比，本次新进入“需人工复核”的文档。这是文本层提示，不代表内容对错。'));
    assert.ok(dockText.includes('Alpha 文档'));
    assert.ok(dockText.includes('中文叠字/重复 4 处'));
    assert.ok(dockText.includes('私有区字符 2 处'));
    assert.ok(dockText.includes('另有 1 篇本次更新文档在导入前就已被标记需复核，不属于本次新增。'));
    assert.ok(button(byClass(rt.tree, 'wl-taskdock'), '查看新增风险'), 'the dock links to the full risk ledger');
    button(byClass(rt.tree, 'wl-taskdock'), '查看新增风险').props.onClick();
    await rt.waitFor(() => byClass(rt.tree, 'wl-quality') && textOf(byClass(rt.tree, 'wl-quality')).includes('中文叠字/重复'), 'quality ledger opened from the import dock');
    assert.ok(textOf(byClass(rt.tree, 'wl-quality')).includes('需人工复核'));
    assert.equal(rt.error, null);
  } finally { await rt.unmount(); }
});

await check('quality ledger expands risk groups with samples and shows bounded pending preflight detail', async () => {
  const rules = [
    { id: 'control_chars', label: '移除 C0/C1 控制字符', description: '删除不可见控制码' },
    { id: 'cjk_spaces', label: '清理中文之间的多余空格', description: '跳过代码围栏' },
  ];
  const quality = {
    generatedAt: '2026-12-27T02:10:00.000Z', rulesVersion: 'quality-rules-1.0', rules, safeRuleIds: rules.map((rule) => rule.id),
    totals: { documents: 30, cleanDocuments: 26, noticeDocuments: 1, reviewDocuments: 3, pending: 1 },
    checks: [{ id: 'documents', label: 'Markdown 文档数', ok: true, expected: 30, actual: 30 }],
    issueGroups: [
      { id: 'repeated_cjk', label: '中文叠字/重复', hint: '可能来自 OCR 重复，也可能是正常叠词', severity: 'review', documents: 2, occurrences: 5 },
      { id: 'private_use', label: '私有区字符', hint: '公式或模板符号', severity: 'review', documents: 1, occurrences: 60 },
    ],
    pendingList: [{
      id: 'pending-1', source: 'D:\\tmp\\bad.txt', collection: '测试集合', title: '待审样本文档',
      issues: [{ code: 'private_use', severity: 'high', title: '公式/符号区存在大量私有区字符', count: 60 }],
    }],
    latestAppliedOperation: null, operations: [],
  };
  const riskBody = {
    flag: 'repeated_cjk', label: '中文叠字/重复', hint: '可能来自 OCR 重复，也可能是正常叠词', severity: 'review',
    generatedAt: '2026-12-27T02:10:00.000Z', total: 2, offset: 0, limit: 40,
    documents: [
      { rel: '文献/01_爆炸力学与冲击波/alpha.md', title: 'Alpha 文档', collection: '文献', level: 'review', count: 4, counts: { repeated_cjk: 4 }, samples: [{ context: '这里出现重复重复的文本' }] },
      { rel: '文献/02_破片与壳体破碎/beta.md', title: 'Beta 文档', collection: '文献', level: 'review', count: 1, counts: { repeated_cjk: 1 }, samples: [{ context: '另一处重复重复' }] },
    ],
    note: '只展示质量账本中的计数与抽样片段，供定位原文；不是内容对错结论。',
  };
  const pendingBody = {
    id: 'pending-1', createdAt: '2026-12-27T01:00:00.000Z', updatedAt: '2026-12-27T01:00:00.000Z',
    source: 'D:\\tmp\\bad.txt', collection: '测试集合', title: '待审样本文档', pages: 8, extractor: 'MinerU 4.4.6 local OCR', verdict: 'blocked',
    issues: [{ code: 'private_use', severity: 'high', title: '公式/符号区存在大量私有区字符', detail: '检测到大量私有区字符', count: 60, autoFixable: false }],
    highlights: { effectiveChars: 1234, pages: 8, extractor: 'MinerU 4.4.6 local OCR', pageMarkers: { count: 7, declared: 8, missing: [5] }, pua: { total: 60 } },
    autoFixableRules: ['cjk_spaces'], samples: { private_use: [{ context: '私有字符重复示例…' }] },
    counts: { private_use: 60 },
    note: '这里只显示导入预检的计数与有限片段，不提供原文全文；请据原 PDF 决定是否接受风险、重做 OCR 或舍弃。',
  };
  const riskRequests = [];
  const pendingRequests = [];
  const routes = {
    '/quality': () => jsonResponse(200, quality),
    '/quality-risk': (entry) => {
      const query = new URLSearchParams(entry.query);
      riskRequests.push({ flag: query.get('flag'), limit: query.get('limit'), offset: query.get('offset') });
      if (query.get('flag') === 'repeated_cjk') return jsonResponse(200, riskBody);
      return jsonResponse(500, { error: '模拟的风险详情读取失败' });
    },
    '/quality-pending-detail': (entry) => {
      pendingRequests.push(new URLSearchParams(entry.query).get('id'));
      return jsonResponse(200, pendingBody);
    },
  };
  const rt = createHarness(overview('base', [oldDoc, newDoc]), routes);
  const panel = () => byClass(rt.tree, 'wl-quality');
  try {
    await rt.mount();
    await rt.waitFor(() => walk(rt.tree).some((node) => node.type === 'button' && textOf(node).includes('质量账本')), 'quality trigger');
    walk(rt.tree).find((node) => node.type === 'button' && textOf(node).includes('质量账本')).props.onClick();
    await rt.waitFor(() => panel() && textOf(panel()).includes('待审导入（1）'), 'quality panel');

    button(panel(), '查看详情').props.onClick();
    await rt.waitFor(() => textOf(panel()).includes('来源：D:\\tmp\\bad.txt · 集合：测试集合 · 抽取器：MinerU 4.4.6 local OCR · 8 页'), 'pending detail metadata');
    assert.deepEqual(pendingRequests, ['pending-1']);
    const pendingText = textOf(byClass(panel(), 'wl-pending-detail'));
    assert.ok(pendingText.includes('有效字符约 1,234 · 页标记 7 / 8 · 缺第 5 页 · PUA 60'), 'pending detail shows bounded preflight highlights');
    assert.ok(pendingText.includes('自动可修复规则：清理中文之间的多余空格'));
    assert.ok(pendingText.includes('公式/符号区存在大量私有区字符'));
    assert.ok(pendingText.includes('高风险 · 60 处'));
    assert.ok(pendingText.includes('私有字符重复示例…'));
    assert.ok(pendingText.includes('不提供原文全文'));
    assert.ok(button(panel(), '收起详情'));
    button(panel(), '收起详情').props.onClick();
    await rt.waitFor(() => !byClass(panel(), 'wl-pending-detail'), 'pending detail collapsed');

    const riskRow = allByClass(panel(), 'wl-quality-row-toggle').find((node) => textOf(node).includes('中文叠字/重复'));
    assert.ok(riskRow, 'risk group row is a button');
    riskRow.props.onClick();
    await rt.waitFor(() => byClass(panel(), 'wl-risk-detail') && textOf(byClass(panel(), 'wl-risk-detail')).includes('Alpha 文档'), 'risk detail expanded');
    assert.deepEqual(riskRequests, [{ flag: 'repeated_cjk', limit: '40', offset: '0' }]);
    const riskText = textOf(byClass(panel(), 'wl-risk-detail'));
    assert.ok(riskText.includes('中文叠字/重复'));
    assert.ok(riskText.includes('共 2 篇 · 仅显示前 2 篇'));
    assert.ok(riskText.includes('Alpha 文档'));
    assert.ok(riskText.includes('中文叠字/重复 4 处'));
    assert.ok(riskText.includes('这里出现重复重复的文本'));
    assert.ok(riskText.includes('文献/02_破片与壳体破碎/beta.md'));
    assert.ok(riskText.includes('不是内容对错结论'));
    const collapseRow = allByClass(panel(), 'wl-quality-row-toggle').find((node) => textOf(node).includes('中文叠字/重复'));
    collapseRow.props.onClick();
    await rt.waitFor(() => !byClass(panel(), 'wl-risk-detail'), 'risk detail collapsed');

    const errorRow = allByClass(panel(), 'wl-quality-row-toggle').find((node) => textOf(node).includes('私有区字符'));
    errorRow.props.onClick();
    await rt.waitFor(() => textOf(panel()).includes('风险详情读取失败：模拟的风险详情读取失败'), 'risk detail error is shown in place');
    const detailAlert = byClass(panel(), 'wl-msg');
    assert.ok(detailAlert && String(detailAlert.props.className).includes('err'), 'detail error uses an alert style');
    assert.equal(rt.error, null);
  } finally { await rt.unmount(); }
});

await check('re-OCR pending import runs in the background: closing the ledger does not cancel it, progress is visible, and the ledger locks during retry', async () => {
  const rules = [
    { id: 'control_chars', label: '移除 C0/C1 控制字符', description: '删除不可见控制码' },
    { id: 'cjk_spaces', label: '清理中文之间的多余空格', description: '跳过代码围栏' },
  ];
  const quality = {
    generatedAt: '2026-12-27T02:10:00.000Z', rulesVersion: 'quality-rules-1.0', rules, safeRuleIds: rules.map((rule) => rule.id),
    totals: { documents: 30, cleanDocuments: 26, noticeDocuments: 1, reviewDocuments: 3, pending: 1 },
    checks: [{ id: 'documents', label: 'Markdown 文档数', ok: true, expected: 30, actual: 30 }],
    issueGroups: [],
    pendingList: [{
      id: 'pending-1', source: 'D:\\tmp\\bad.pdf', collection: '测试集合', title: '待审样本文档',
      issues: [{ code: 'private_use', severity: 'high', title: '公式/符号区存在大量私有区字符', count: 60 }],
    }],
    latestAppliedOperation: null, operations: [],
  };
  const startJob = {
    id: 'job-ocr-retry-1', kind: 'ocr_retry', status: 'running', phase: 'preparing', progress: 4, total: 0, processed: 0,
    pendingId: 'pending-1', changedDocuments: 0, restoredDocuments: 0, operationId: null,
    message: '正在启动本地 OCR 服务…', warnings: [], error: null, result: null,
  };
  const progressJob = {
    ...startJob, phase: 'ocr', progress: 40,
    message: '正在重新 OCR《待审样本文档》…关闭窗口或收起任务卡不会中止任务',
  };
  const doneJob = {
    ...startJob, status: 'done', phase: 'done', progress: 100,
    changedDocuments: 1, message: 'OCR 重试完成：1 篇文档已重新写入，索引与缓存已更新',
    result: { pendingId: 'pending-1', changedDocuments: 1, duplicates: 0, blocked: 0, warnings: [], checkedAt: '2026-12-29T04:00:00.000Z' },
  };
  const pendingCalls = [];
  let statusCalls = 0;
  let refreshCalls = 0;
  let finishJob = false;
  let embeddingPhase = false;
  const routes = {
    '/quality': () => jsonResponse(200, quality),
    '/quality-pending': (entry) => {
      pendingCalls.push(entry.body);
      return jsonResponse(200, startJob);
    },
    '/quality-status': (entry) => {
      assert.ok(String(entry.query).includes('job-ocr-retry-1'));
      statusCalls += 1;
      return jsonResponse(200, finishJob ? doneJob : embeddingPhase ? embeddingJob : progressJob);
    },
    '/refresh': () => { refreshCalls += 1; return jsonResponse(200, overview(`ocr-retry-${refreshCalls}`, [oldDoc, newDoc])); },
  };
  const rt = createHarness(overview('base', [oldDoc, newDoc]), routes);
  const panel = () => byClass(rt.tree, 'wl-quality');
  const dock = () => byClass(rt.tree, 'wl-taskdock');
  const trigger = () => walk(rt.tree).find((node) => node.type === 'button' && textOf(node).includes('质量账本'));
  try {
    await rt.mount();
    await rt.waitFor(() => trigger(), 'quality trigger');
    trigger().props.onClick();
    await rt.waitFor(() => panel() && textOf(panel()).includes('待审导入（1）'), 'quality panel with pending import');
    const retryButton = button(panel(), '重新 OCR');
    assert.ok(retryButton, 'pending row exposes a re-OCR action');
    assert.equal(retryButton.props.disabled, false);
    retryButton.props.onClick();
    await rt.waitFor(() => !panel() && dock(), 'clicking re-OCR returns to the page with a background task dock');
    assert.deepEqual(pendingCalls, [{ id: 'pending-1', action: 'retry_ocr' }], 'the pending endpoint only starts one background job');
    assert.equal(rt.storage.get('dsh-workspace-library.quality.active'), startJob.id);
    assert.ok(textOf(dock()).includes('后台处理中'), 'the task dock is visible immediately after the dialog closes');
    assert.ok(textOf(byClass(rt.tree, 'wl-taskpill')).includes('后台OCR 重试中'), 'the collapsed pill shows the OCR retry job');

    // Reopening the ledger while the job runs must show the live state and lock
    // every pending action, instead of offering a second retry.
    trigger().props.onClick();
    await rt.waitFor(() => panel() && textOf(panel()).includes('待审导入（1）'), 'quality ledger reopened while OCR retry runs');
    assert.ok(textOf(panel()).includes('后台OCR 重试正在进行'), 'the reopened ledger reports the background retry');
    assert.ok(textOf(panel()).includes('关闭本窗口不会中止任务'));
    assert.equal(button(panel(), '重新 OCR').props.disabled, true, 're-OCR is disabled while a background job runs');
    assert.equal(button(panel(), '接受风险并入库').props.disabled, true);
    assert.equal(button(panel(), '舍弃').props.disabled, true);
    byClass(panel(), 'wl-close').props.onClick();
    await rt.advance(20);
    await rt.waitFor(() => !panel(), 'closing the reopened ledger');

    // The background poll keeps running after the modal is gone.
    await rt.advance(500);
    await rt.waitFor(() => textOf(byClass(rt.tree, 'wl-taskpill')).includes('后台OCR 重试中 · 40%'), 'OCR retry progress is visible');
    assert.ok(textOf(dock()).includes('正在重新 OCR 识别文档'));
    assert.ok(textOf(dock()).includes('关闭窗口或收起任务卡不会中止任务'));
    assert.equal(pendingCalls.length, 1, 'reopening and closing the ledger never issues a second retry');
    button(dock(), '收起').props.onClick();
    await rt.advance(1);
    assert.equal(byClass(rt.tree, 'wl-taskpanel'), undefined, 'the running OCR task card can be collapsed');
    assert.equal(rt.storage.get('dsh-workspace-library.quality.active'), startJob.id, 'collapsing the task card does not cancel OCR');

    finishJob = true;
    await rt.advance(800);
    await rt.waitFor(() => textOf(byClass(rt.tree, 'wl-taskpill')).includes('后台OCR 重试完成 · 1 篇'), 'completed OCR retry pill');
    assert.equal(statusCalls >= 2, true);
    assert.equal(refreshCalls, 1, 'completion refreshes the catalogue once');
    assert.equal(rt.storage.get('dsh-workspace-library.quality.active'), undefined);
    byClass(rt.tree, 'wl-taskpill').props.onClick();
    await rt.waitFor(() => dock() && textOf(dock()).includes('OCR 重试完成，1 篇文档已重新写入'), 'completed OCR retry dock summary');
    assert.ok(textOf(dock()).includes('后台OCR 重试完成'));
    assert.ok(textOf(dock()).includes('查看质量账本'));
    assert.equal(rt.error, null);
  } finally { await rt.unmount(); }
});

await check('batch re-OCR starts one background job for every pending import and reports per-item progress', async () => {
  const quality = {
    generatedAt: '2026-12-29T07:10:00.000Z', rulesVersion: 'quality-rules-1.0', rules: [], safeRuleIds: [],
    totals: { documents: 30, cleanDocuments: 26, noticeDocuments: 1, reviewDocuments: 3, pending: 2 },
    checks: [], issueGroups: [],
    pendingList: [
      { id: 'pending-1', source: 'D:\\tmp\\one.pdf', collection: '测试集合', title: '第一篇待审文档', issues: [{ code: 'private_use', severity: 'high', title: '公式/符号区存在大量私有区字符', count: 60 }] },
      { id: 'pending-2', source: 'D:\\tmp\\two.pdf', collection: '测试集合', title: '第二篇待审文档', issues: [{ code: 'private_use', severity: 'high', title: '公式/符号区存在大量私有区字符', count: 61 }] },
    ],
    latestAppliedOperation: null, operations: [],
  };
  const startJob = {
    id: 'job-ocr-retry-all-1', kind: 'ocr_retry_all', status: 'running', phase: 'preparing', progress: 0, total: 2, processed: 0,
    pendingIds: ['pending-1', 'pending-2'], changedDocuments: 0, restoredDocuments: 0, operationId: null,
    message: '正在准备全部重新 OCR…', warnings: [], error: null, result: null,
  };
  const progressJob = {
    ...startJob, phase: 'ocr', progress: 50, processed: 1,
    ocrProcessed: 1, ocrTotal: 2, ocrSucceeded: 1, ocrFailed: 0,
    embedTotal: 1, embedDone: 1, embedFailed: 0, embedPending: 0,
    message: '（第 2 / 2 篇）正在重新 OCR《第二篇待审文档》…关闭窗口或收起任务卡不会中止任务',
  };
  const embeddingJob = {
    ...progressJob, phase: 'embedding', progress: 86, processed: 2,
    ocrProcessed: 2, ocrTotal: 2, ocrSucceeded: 1, ocrFailed: 1,
    embedTotal: 1, embedDone: 0, embedFailed: 0, embedPending: 1,
    message: '正在更新语义索引（1 篇）…',
  };
  const doneJob = {
    ...startJob, status: 'done', phase: 'done', progress: 100, processed: 2, changedDocuments: 1,
    message: '全部重新 OCR 完成：写入 1 篇，仍待审 1 篇',
    result: {
      total: 2, processed: 2, changedDocuments: 1, duplicates: 0, blocked: 1, failed: 0, missing: 0, remainingPending: 1,
      items: [{ pendingId: 'pending-1', title: '第一篇待审文档', status: 'changed', changedDocuments: 1 }, { pendingId: 'pending-2', title: '第二篇待审文档', status: 'blocked', changedDocuments: 0 }],
      warnings: [], checkedAt: '2026-12-29T07:12:00.000Z',
    },
  };
  const batchCalls = [];
  const singleCalls = [];
  let statusCalls = 0;
  let refreshCalls = 0;
  let finishJob = false;
  let embeddingPhase = false;
  const routes = {
    '/quality': () => jsonResponse(200, quality),
    '/quality-pending-all': (entry) => {
      batchCalls.push(entry.body);
      return jsonResponse(200, startJob);
    },
    '/quality-pending': (entry) => {
      singleCalls.push(entry.body);
      return jsonResponse(200, startJob);
    },
    '/quality-status': (entry) => {
      assert.ok(String(entry.query).includes('job-ocr-retry-all-1'));
      statusCalls += 1;
      return jsonResponse(200, finishJob ? doneJob : embeddingPhase ? embeddingJob : progressJob);
    },
    '/refresh': () => { refreshCalls += 1; return jsonResponse(200, overview(`ocr-retry-all-${refreshCalls}`, [oldDoc, newDoc])); },
  };
  const rt = createHarness(overview('base', [oldDoc, newDoc]), routes);
  const panel = () => byClass(rt.tree, 'wl-quality');
  const dock = () => byClass(rt.tree, 'wl-taskdock');
  const trigger = () => walk(rt.tree).find((node) => node.type === 'button' && textOf(node).includes('质量账本'));
  try {
    await rt.mount();
    await rt.waitFor(() => trigger(), 'quality trigger');
    trigger().props.onClick();
    await rt.waitFor(() => panel() && textOf(panel()).includes('待审导入（2）'), 'quality panel with two pending imports');
    const batchButton = button(panel(), '一键全部重新 OCR');
    assert.ok(batchButton, 'pending section exposes the one-click all-pending re-OCR action');
    assert.equal(batchButton.props.disabled, false);
    batchButton.props.onClick();
    await rt.waitFor(() => !panel() && dock(), 'clicking batch re-OCR returns to the page with a background task dock');
    assert.deepEqual(batchCalls, [{}], 'the batch endpoint starts one background job without per-item ids');
    assert.equal(singleCalls.length, 0, 'the batch button must not call the single-item retry endpoint');
    assert.equal(rt.storage.get('dsh-workspace-library.quality.active'), startJob.id);
    assert.ok(textOf(byClass(rt.tree, 'wl-taskpill')).includes('后台全部 OCR 重试中'), 'the collapsed pill names the batch OCR retry job');

    trigger().props.onClick();
    await rt.waitFor(() => panel() && textOf(panel()).includes('待审导入（2）'), 'quality ledger reopened while batch retry runs');
    assert.ok(textOf(panel()).includes('后台全部 OCR 重试正在进行'));
    assert.equal(button(panel(), '一键全部重新 OCR').props.disabled, true, 'the batch action is disabled while the batch runs');
    assert.equal(button(panel(), '重新 OCR').props.disabled, true);
    byClass(panel(), 'wl-close').props.onClick();
    await rt.advance(20);
    await rt.waitFor(() => !panel(), 'closing the reopened ledger');

    await rt.advance(500);
    await rt.waitFor(() => textOf(byClass(rt.tree, 'wl-taskpill')).includes('后台全部 OCR 重试中 · 1/2'), 'batch progress is visible in the pill');
    assert.ok(textOf(dock()).includes('第 2 / 2 篇'));
    assert.ok(textOf(dock()).includes('OCR 1 / 2 篇 · 语义索引 1 / 1 篇'), 'batch dock shows OCR and embedding progress together');
    assert.ok(textOf(dock()).includes('OCR 服务在本批全部识别完成后统一关闭'));
    assert.ok(textOf(dock()).includes('关闭窗口或收起任务卡不会中止任务'));
    assert.equal(batchCalls.length, 1);
    embeddingPhase = true;
    await rt.advance(600);
    await rt.waitFor(() => textOf(byClass(rt.tree, 'wl-taskpill')).includes('后台全部 OCR 重试中 · 嵌入 0/1'), 'embedding phase has its own progress pill');
    assert.ok(textOf(dock()).includes('OCR 2 / 2 篇 · 语义索引 0 / 1 篇 · 待嵌入 1 篇'), 'embedding backlog is visible in the dock');
    button(dock(), '收起').props.onClick();
    await rt.advance(1);
    assert.equal(byClass(rt.tree, 'wl-taskpanel'), undefined, 'the running batch task card can be collapsed');
    assert.equal(rt.storage.get('dsh-workspace-library.quality.active'), startJob.id, 'collapsing the task card does not cancel OCR');

    finishJob = true;
    await rt.advance(800);
    await rt.waitFor(() => textOf(byClass(rt.tree, 'wl-taskpill')).includes('后台全部 OCR 重试完成 · 1 篇'), 'completed batch OCR retry pill');
    assert.equal(statusCalls >= 2, true);
    assert.equal(refreshCalls, 1, 'batch completion refreshes the catalogue once');
    assert.equal(rt.storage.get('dsh-workspace-library.quality.active'), undefined);
    byClass(rt.tree, 'wl-taskpill').props.onClick();
    await rt.waitFor(() => dock() && textOf(dock()).includes('全部重新 OCR 完成：写入 1 篇，仍待审 1 篇'), 'completed batch OCR retry dock summary');
    assert.ok(textOf(dock()).includes('后台全部 OCR 重试完成'));
    assert.ok(textOf(dock()).includes('查看质量账本'));
    assert.equal(rt.error, null);
  } finally { await rt.unmount(); }
});

await check('a running quality task reattaches after a page remount and stays dismissed once closed', async () => {
  let statusCalls = 0;
  let refreshes = 0;
  let currentJob = {
    id: 'job-resume', kind: 'apply', status: 'running', phase: 'backing_up', progress: 20, total: 30,
    processed: 6, changedDocuments: 0, operationId: null, message: '正在备份待修改文档', warnings: [],
  };
  const routes = {
    '/quality-current': () => jsonResponse(200, { job: currentJob }),
    '/quality-status': () => {
      statusCalls += 1;
      if (statusCalls === 1) return jsonResponse(200, { ...currentJob, phase: 'scanning', progress: 80, processed: 24, message: '正在重新核对一致性' });
      currentJob = { ...currentJob, status: 'done', phase: 'done', progress: 100, processed: 30, changedDocuments: 1, operationId: 'op-resume-1', message: '规范化完成：1 篇文档已更新' };
      return jsonResponse(200, currentJob);
    },
    '/refresh': () => { refreshes += 1; return jsonResponse(200, overview(`resume-${refreshes}`, [oldDoc, newDoc])); },
  };
  const rt = createHarness(overview('old', [oldDoc]), routes);
  try {
    await rt.mount();
    await rt.waitFor(() => byClass(rt.tree, 'wl-taskpill'), 'reattached quality pill');
    assert.equal(byClass(rt.tree, 'wl-taskpanel'), undefined, 'reattached running task starts collapsed');
    assert.ok(textOf(byClass(rt.tree, 'wl-taskpill')).includes('后台规范化中 · 6/30'));
    assert.equal(rt.storage.get('dsh-workspace-library.quality.active'), 'job-resume');

    byClass(rt.tree, 'wl-taskpill').props.onClick();
    await rt.advance(1);
    assert.ok(byClass(rt.tree, 'wl-taskpanel'));
    assert.ok(textOf(byClass(rt.tree, 'wl-taskpanel')).includes('后台处理中 · 正在备份待修改文档'));
    byClass(rt.tree, 'wl-task-x').props.onClick();
    await rt.advance(1);
    assert.equal(byClass(rt.tree, 'wl-taskpanel'), undefined, 'a running task can be collapsed from its card');
    assert.equal(rt.storage.get('dsh-workspace-library.quality.active'), 'job-resume');

    await rt.advance(500);
    await rt.waitFor(() => textOf(byClass(rt.tree, 'wl-taskpill')).includes('24/30'), 'recovered quality progress');
    assert.ok(textOf(byClass(rt.tree, 'wl-taskpill')).includes('后台规范化中'));
    await rt.advance(800);
    await rt.waitFor(() => textOf(byClass(rt.tree, 'wl-taskpill')).includes('后台规范化完成 · 1 篇'), 'recovered quality completion');
    assert.equal(refreshes, 1);
    assert.equal(byClass(rt.tree, 'wl-task-pill-chevron').props.style.transform, 'rotate(180deg)', 'collapsed after completion');
    byClass(rt.tree, 'wl-taskpill').props.onClick();
    await rt.waitFor(() => textOf(byClass(rt.tree, 'wl-taskpanel')).includes('已应用规范化'), 'expanded completed dock');
    button(rt.tree, '关闭').props.onClick();
    await rt.advance(1);
    assert.equal(byClass(rt.tree, 'wl-taskdock'), undefined, 'closing terminal dock hides it');
    assert.equal(rt.storage.get('dsh-workspace-library.quality.dismissed'), 'job-resume');

    await rt.unmount();
    await rt.mount();
    await rt.advance(250);
    assert.equal(byClass(rt.tree, 'wl-taskdock'), undefined, 'a dismissed quality result is not replayed on the next visit');
    assert.equal(rt.error, null);
  } finally { await rt.unmount(); }
});

await check('a missing quality job status becomes an explicit interrupted notice and never fakes success', async () => {
  let refreshes = 0;
  const running = {
    id: 'job-gone', kind: 'apply', status: 'running', phase: 'writing', progress: 60, total: 30,
    processed: 18, changedDocuments: 0, operationId: null, message: '正在写入规范化结果', warnings: [],
  };
  const routes = {
    '/quality-current': () => jsonResponse(200, { job: running }),
    '/quality-status': () => jsonResponse(404, { error: '任务不存在' }),
    '/refresh': () => { refreshes += 1; return jsonResponse(200, overview('interrupted', [oldDoc, newDoc])); },
  };
  const rt = createHarness(overview('old', [oldDoc]), routes);
  try {
    await rt.mount();
    await rt.waitFor(() => byClass(rt.tree, 'wl-taskpill'), 'quality pill before status loss');
    await rt.advance(500);
    await rt.waitFor(() => textOf(rt.tree).includes('后台规范化未完成'), 'interrupted quality dock');
    const dock = byClass(rt.tree, 'wl-taskdock');
    assert.ok(dock);
    assert.ok(textOf(dock).includes('任务状态已丢失，无法确认这次处理的结果。'));
    assert.ok(textOf(dock).includes('不会自动重试'));
    assert.ok(!textOf(dock).includes('已应用规范化'));
    assert.equal(refreshes, 1, 'an interrupted job still refreshes the catalogue to show actual disk state');
    assert.equal(rt.storage.get('dsh-workspace-library.quality.active'), undefined);
    searchInput(rt.tree).props.onChange({ target: { value: 'Orchard' } });
    await rt.advance(10);
    assert.equal(searchInput(rt.tree).props.value, 'Orchard', 'page stays interactive after an interrupted task');
    assert.ok(textOf(rt.tree).includes('Orchard notes'));
    assert.equal(rt.error, null);
  } finally { await rt.unmount(); }
});

await check('document management is an inline footer area: no second dialog, no drawer, Escape closes only the panel', async () => {
  const base = {
    id: '文献/orchard.md', path: '文献/orchard.md', title: 'Orchard notes', authors: ['旧作者'],
    collection: '测试集合', domain: '农业', format: 'PDF', updatedAt: '2026-12-24T07:00:00Z', hasSource: true,
    sourcePath: 'D:\\fixtures\\orchard.pdf', abstract: 'Abstract', abstractSource: 'source-abstract',
    text: 'Preview body', chars: 120, pages: 2, chunks: 1, indexed: true, truncated: false, previewChars: 120,
  };
  const detail = () => ({ ...base, metadata: { fields: {}, manualFields: [], available: false } });
  const routes = { '/document': () => jsonResponse(200, detail()) };
  const rt = createHarness(overview('inline', [base]), routes);
  try {
    await rt.mount();
    await rt.waitFor(() => byClass(rt.tree, 'wl-card'), 'catalogue card');
    byClass(rt.tree, 'wl-card').props.onClick();
    await rt.waitFor(() => byClass(rt.tree, 'wl-biblio') && button(rt.tree, '管理'), 'document detail modal');
    assert.equal(byClass(rt.tree, 'wl-drawer-layer'), undefined);
    assert.equal(byId(rt.tree, 'wl-manage-inline'), undefined);
    assert.equal(button(rt.tree, '管理文档'), undefined);
    assert.equal(button(rt.tree, '关闭'), undefined, 'the footer close button is removed; the header close icon remains');
    assert.ok(byClass(rt.tree, 'wl-close'), 'the header close icon remains available');
    let trigger = button(rt.tree, '管理');
    assert.ok(trigger, 'a compact 管理 button replaces 管理文档');
    assert.equal(trigger.props['aria-expanded'], 'false');
    assert.equal(trigger.props['aria-controls'], 'wl-manage-inline');
    assert.equal(trigger.props['aria-haspopup'], undefined);

    trigger.props.onClick();
    await rt.advance(20);
    const foot = byClass(rt.tree, 'wl-modal-foot');
    const modal = byClass(rt.tree, 'wl-modal');
    const inline = byId(rt.tree, 'wl-manage-inline');
    assert.ok(inline, 'inline management area opens');
    assert.ok(walk(foot).includes(inline), 'management controls live inside the modal footer in normal flow');
    assert.ok(walk(modal).includes(inline), 'management controls stay inside the one existing dialog');
    assert.equal(byClass(rt.tree, 'wl-drawer-layer'), undefined, 'no drawer backdrop is rendered');
    assert.equal(byId(rt.tree, 'wl-manage-drawer'), undefined, 'no management drawer is rendered');
    const dialogs = walk(rt.tree).filter((node) => node.props && node.props.role === 'dialog');
    assert.equal(dialogs.length, 1, 'opening 管理 never creates a second dialog');
    assert.equal(button(rt.tree, '管理').props['aria-expanded'], 'true');
    const select = byId(rt.tree, 'wl-move-target');
    assert.ok(select, 'destination selector is inline');
    assert.deepEqual(select.children.map((option) => textOf(option)), ['文献'], 'the other collection is offered');
    assert.ok(button(rt.tree, '移动到该集合'));
    assert.ok(button(rt.tree, '删除'));
    assert.ok(button(rt.tree, '打开原始文件'));
    const order = textOf(foot).replace(/\s+/g, '');
    assert.ok(order.indexOf('管理') < order.indexOf('移动到该集合') && order.indexOf('移动到该集合') < order.indexOf('删除') && order.indexOf('删除') < order.indexOf('打开原始文件'), 'visual order: 管理 -> move/delete controls -> 打开原始文件');
    assert.equal(rt.requests.filter((item) => ['/move', '/delete'].includes(item.path)).length, 0, 'opening the inline area never mutates data');

    // Escape closes only the inline area; the document detail modal stays open.
    rt.fireKey('Escape');
    await rt.advance(20);
    assert.equal(byId(rt.tree, 'wl-manage-inline'), undefined, 'Escape closes the inline management area');
    assert.ok(byClass(rt.tree, 'wl-modal'), 'Escape must not close the document detail modal too');
    assert.equal(button(rt.tree, '管理').props['aria-expanded'], 'false');
    assert.equal(rt.requests.filter((item) => item.path === '/document').length, 1, 'closing the inline area does not reload detail');

    // The same button toggles the area closed and keeps the document open.
    button(rt.tree, '管理').props.onClick();
    await rt.advance(20);
    assert.ok(byId(rt.tree, 'wl-manage-inline'));
    button(rt.tree, '管理').props.onClick();
    await rt.advance(20);
    assert.equal(byId(rt.tree, 'wl-manage-inline'), undefined);
    assert.ok(byClass(rt.tree, 'wl-modal'));

    // Delete asks for an inline second confirmation; cancel never calls /delete.
    button(rt.tree, '管理').props.onClick();
    await rt.advance(20);
    button(rt.tree, '删除').props.onClick();
    await rt.advance(20);
    assert.ok(textOf(byId(rt.tree, 'wl-manage-inline')).includes('确认从知识库删除《Orchard notes》并移除向量索引？原始文件保留。'));
    assert.ok(button(rt.tree, '确认删除'));
    assert.ok(button(rt.tree, '取消'));
    assert.equal(button(rt.tree, '移动到该集合'), undefined, 'move controls give way to the inline delete confirmation');
    assert.equal(rt.requests.filter((item) => item.path === '/delete').length, 0);
    button(rt.tree, '取消').props.onClick();
    await rt.advance(20);
    assert.ok(button(rt.tree, '删除'));
    assert.equal(button(rt.tree, '确认删除'), undefined);
    assert.equal(rt.requests.filter((item) => ['/move', '/delete'].includes(item.path)).length, 0);
    assert.equal(rt.error, null);
  } finally { await rt.unmount(); }
});

await check('inline footer move action calls /move with the chosen collection and closes the document through onManaged', async () => {
  const base = {
    id: '文献/orchard.md', path: '文献/orchard.md', title: 'Orchard notes', authors: [],
    collection: '测试集合', domain: '农业', format: 'PDF', updatedAt: '2026-12-24T07:00:00Z', hasSource: true,
    sourcePath: 'D:\\fixtures\\orchard.pdf', text: 'Preview body', chars: 120, pages: 2, chunks: 1, indexed: true, truncated: false, previewChars: 120,
  };
  const detail = () => ({ ...base, abstract: 'Abstract', abstractSource: 'source-abstract', metadata: { fields: {}, manualFields: [], available: false } });
  const movedDoc = { ...base, collection: '文献' };
  const routes = {
    '/document': () => jsonResponse(200, detail()),
    '/move': () => jsonResponse(200, { overview: overview('after-move', [movedDoc]), from: '测试集合', to: '文献', title: base.title, index: { updated: true } }),
  };
  const rt = createHarness(overview('before-move', [base]), routes);
  try {
    await rt.mount();
    await rt.waitFor(() => byClass(rt.tree, 'wl-card'), 'catalogue card');
    byClass(rt.tree, 'wl-card').props.onClick();
    await rt.waitFor(() => byClass(rt.tree, 'wl-biblio') && button(rt.tree, '管理'), 'document detail modal');
    button(rt.tree, '管理').props.onClick();
    await rt.advance(20);
    byId(rt.tree, 'wl-move-target').props.onChange({ target: { value: '文献' } });
    await rt.advance(20);
    button(rt.tree, '移动到该集合').props.onClick();
    await rt.waitFor(() => !byClass(rt.tree, 'wl-modal'), 'document modal closes after a successful move');
    assert.equal(rt.requests.filter((item) => item.path === '/move').length, 1);
    const moved = rt.requests.find((item) => item.path === '/move');
    assert.deepEqual(moved.body, { id: '文献/orchard.md', target: '文献' });
    assert.equal(rt.requests.filter((item) => item.path === '/delete').length, 0);
    assert.ok(textOf(rt.tree).includes('已将《Orchard notes》移动到集合「文献」'));
    assert.equal(rt.error, null);
  } finally { await rt.unmount(); }
});

await check('inline footer delete confirms then calls /delete once and closes the document through onManaged', async () => {
  const base = {
    id: '文献/orchard.md', path: '文献/orchard.md', title: 'Orchard notes', authors: [],
    collection: '测试集合', domain: '农业', format: 'PDF', updatedAt: '2026-12-24T07:00:00Z', hasSource: true,
    sourcePath: 'D:\\fixtures\\orchard.pdf', text: 'Preview body', chars: 120, pages: 2, chunks: 1, indexed: true, truncated: false, previewChars: 120,
  };
  const detail = () => ({ ...base, abstract: 'Abstract', abstractSource: 'source-abstract', metadata: { fields: {}, manualFields: [], available: false } });
  const routes = {
    '/document': () => jsonResponse(200, detail()),
    '/delete': () => jsonResponse(200, { overview: overview('after-delete', []), from: '测试集合', title: base.title, index: { removed: true } }),
  };
  const rt = createHarness(overview('before-delete', [base]), routes);
  try {
    await rt.mount();
    await rt.waitFor(() => byClass(rt.tree, 'wl-card'), 'catalogue card');
    byClass(rt.tree, 'wl-card').props.onClick();
    await rt.waitFor(() => byClass(rt.tree, 'wl-biblio') && button(rt.tree, '管理'), 'document detail modal');
    button(rt.tree, '管理').props.onClick();
    await rt.advance(20);
    button(rt.tree, '删除').props.onClick();
    await rt.advance(20);
    assert.equal(rt.requests.filter((item) => item.path === '/delete').length, 0, 'first click only opens the inline confirmation');
    button(rt.tree, '确认删除').props.onClick();
    await rt.waitFor(() => !byClass(rt.tree, 'wl-modal'), 'document modal closes after a successful delete');
    assert.equal(rt.requests.filter((item) => item.path === '/delete').length, 1);
    assert.deepEqual(rt.requests.find((item) => item.path === '/delete').body, { id: '文献/orchard.md' });
    assert.equal(rt.requests.filter((item) => item.path === '/move').length, 0);
    assert.ok(textOf(rt.tree).includes('已从知识库删除《Orchard notes》，原始文件仍保留'));
    assert.equal(rt.error, null);
  } finally { await rt.unmount(); }
});

await check('visual contract: hero/search controls share size and tokens; task panels are full-width siblings, not nested in pills', async () => {
  for (const token of [
    '.wl-title-row{display:flex;align-items:flex-start;justify-content:space-between;gap:25px;margin-top:13px}',
    '.wl-hero-actions{display:grid;grid-template-columns:repeat(4,minmax(124px,1fr));align-items:stretch;gap:8px;flex:none}',
    '.wl-hero-action{height:40px;min-height:40px;padding:0 12px;justify-content:center;gap:7px;min-width:0}',
    '.wl-hero-action .wl-action-icon{display:inline-flex;width:16px;height:16px;align-items:center;justify-content:center;flex:none}',
    '.wl-hero-action .wl-action-label{flex:none;line-height:1.2}',
    '.wl-modal-foot .wl-btn{height:36px;min-height:36px;padding:0 14px;border-radius:12px;font-size:13px;line-height:1.25}',
    '.wl-modal-foot .wl-foot-manage{display:flex;align-items:center;gap:8px;flex:1 1 auto;min-width:0;flex-wrap:nowrap}',
    '.wl-foot-manage .wl-manage-trigger{gap:6px;height:36px;min-height:36px;padding:0 14px;border-radius:12px;font-size:13px;line-height:1.25;flex:none}',
    '.wl-manage-trigger .wl-manage-caret{flex:none;transition:transform .18s ease}',
    '.wl-manage-trigger[aria-expanded="false"] .wl-manage-caret{transform:rotate(0deg)}',
    '.wl-manage-trigger[aria-expanded="true"] .wl-manage-caret{transform:rotate(180deg)}',
    '.wl-manage-inline .wl-btn{height:36px;min-height:36px;padding:0 14px;border-radius:12px;font-size:13px;line-height:1.25;flex:none}',
    '.wl-manage-inline{display:flex;align-items:center;gap:8px;flex:1 1 320px;min-width:0;flex-wrap:wrap}',
    '.wl-manage-confirm{display:flex;align-items:center;gap:8px;flex:1 1 100%;min-width:0;flex-wrap:wrap}',
    '.wl-searchbox input{width:100%;height:48px;padding:0 15px 0 43px;color:var(--wl-text);background:var(--wl-card);border:1px solid var(--wl-line);border-radius:12px;outline:none;font-size:14px;transition:border-color .15s,box-shadow .15s}',
    '.wl-searchbox input:focus{border-color:var(--wl-focus-border);box-shadow:var(--wl-focus-shadow);background:var(--wl-card)}',
    '.wl-searchmodes{display:inline-flex;align-items:center;gap:3px;height:48px;padding:3px;border:1px solid var(--wl-line);border-radius:12px;background:var(--wl-card);flex:none}',
    '.wl-searchmode{height:40px;border:1px solid transparent;border-radius:9px;background:transparent;color:var(--wl-sub);padding:0 11px;font-size:12px;line-height:1.35;font-weight:600;white-space:nowrap;transition:background .15s,color .15s,border-color .15s}',
    '.wl-searchrow .wl-select{height:48px;border-radius:12px;background:var(--wl-card)}',
    '.wl-searchbtn{height:48px;min-width:86px;flex:none;border-radius:12px;padding-left:15px;padding-right:15px}',
    '.wl-btn:focus-visible{outline:2px solid var(--wl-accent);outline-offset:2px}',
    '.wl-select:focus{border-color:var(--wl-focus-border);box-shadow:var(--wl-focus-shadow)}',
    '--wl-danger:#d14559', '--wl-danger-strong:#b83247', '--wl-success:#137a53', '--wl-warning:#b7791f',
    '.wl-card .wl-badge{font-size:11.5px;line-height:1.2;font-weight:650}',
    '.wl-taskstack{position:fixed;right:24px;bottom:22px;z-index:28000;display:flex;flex-direction:column;align-items:flex-end;gap:9px;width:min(408px,calc(100vw - 28px));max-height:calc(100vh - 24px);pointer-events:none}',
    '.wl-taskstack .wl-taskdock{position:static;right:auto;bottom:auto;z-index:auto;width:100%;max-height:none}',
    '.wl-taskstack .wl-taskdock.expanded{width:100%}',
  ]) assert.equal(code.includes(token), true, `missing visual contract: ${token.slice(0, 90)}`);
  for (const forbidden of [
    '.wl-hero-actions{display:flex;flex-direction:column',
    '.wl-card .wl-badge{font-size:14px',
    '.wl-badge-btn:hover',
    '.wl-hero-action .wl-action-trail',
    '.wl-detailstoggle .wl-details-chevron',
    '.wl-drawer-layer{',
    "className: 'wl-drawer-close'",
  ]) assert.equal(code.includes(forbidden), false, `old visual rule must be removed: ${forbidden}`);
  assert.equal((code.match(/className: 'wl-btn (?:primary|ghost) [^']*wl-hero-action'/g) || []).length, 4, 'all four hero actions use the shared layout class');
  const labelOrder = ['新增知识', '分类管理', '质量账本', '知识详情'].map((label) => code.indexOf(`h('span', { className: 'wl-action-label' }, '${label}')`));
  assert.equal(labelOrder.every((position, index) => position > 0 && (index === 0 || position > labelOrder[index - 1])), true, 'hero order: 新增知识 -> 分类管理 -> 质量账本 -> 知识详情 last');
  for (const label of ['新增知识', '分类管理', '知识详情', '质量账本']) {
    assert.equal(code.includes(`h('span', { className: 'wl-action-label' }, '${label}')`), true, `hero action label is wrapped consistently: ${label}`);
  }
  assert.equal(code.includes("h('span', { className: 'wl-action-trail'"), false, 'no hero action renders a trailing spacer or chevron');
  assert.equal(code.includes('ChevronDownIcon, { size: 14'), false, 'the details chevron is removed');
  assert.equal(code.includes("'管理', h(ChevronRightIcon, { size: 14, className: 'wl-manage-caret', 'aria-hidden': 'true' })"), true, '管理 uses a horizontal disclosure caret');
  assert.equal(code.includes("function ChevronRightIcon(props) { return h(Icon, props, h('path', { d: 'm9 6 6 6-6 6' })); }"), true, 'the caret points right when collapsed');
  assert.equal(code.includes("ChevronDownIcon, { size: 12, className: 'wl-manage-caret'"), false, '管理 must not use a vertical caret');
  assert.equal(code.includes('.wl-manage-inline .wl-select{height:36px;flex:1 1 150px;min-width:120px;max-width:230px;border-radius:12px;font-size:13px}'), true, 'popup select matches the footer button height and font');

  // Render a running background import to prove that the expanded panel is
  // a sibling of the pill button inside one full-width stack, not a child of
  // the button (a nested section inside button makes that card narrower).
  let current = runningJob({ current: { index: 1, total: 2, name: 'paper.pdf' } });
  const routes = {
    '/overview': () => jsonResponse(200, overview('old', [oldDoc])),
    '/import-current': () => jsonResponse(200, { job: current }),
    '/import-status': () => jsonResponse(200, current),
  };
  const rt = createHarness(overview('old', [oldDoc]), routes);
  try {
    await rt.mount();
    await rt.waitFor(() => byClass(rt.tree, 'wl-taskdock'), 'import task dock');
    if (!byClass(rt.tree, 'wl-taskpanel')) {
      byClass(rt.tree, 'wl-taskpill').props.onClick();
      await rt.advance(1);
    }
    const dock = byClass(rt.tree, 'wl-taskdock');
    const pill = byClass(dock, 'wl-taskpill');
    const panel = byClass(dock, 'wl-taskpanel');
    assert.ok(dock && pill && panel, 'expanded dock renders pill and panel');
    assert.equal(pill.type, 'button');
    assert.equal(panel.type, 'section');
    assert.equal(walk(pill).some((node) => node.props && (node.props.id === 'wl-taskpanel' || String(node.props.className || '').split(/\s+/).includes('wl-taskpanel'))), false, 'task panel must never be nested inside its pill button');
    assert.equal(dock.children.includes(panel), true, 'task panel is a direct sibling of the pill inside the full-width dock');
    assert.equal(rt.error, null);
  } finally { await rt.unmount(); }
});

await check('minimal layout: switching shows only title and source button in compact rows; row still opens detail and source opens file', async () => {
  const withSource = { ...oldDoc, abstract: 'Apple orchard abstract', sourcePath: 'D:\\\\fixtures\\\\orchard.pdf' };
  const withoutSource = { ...newDoc, title: 'Blueberry note', abstract: 'Blueberry abstract', hasSource: false, sourcePath: undefined };
  const detail = () => ({
    ...withSource, abstract: 'Abstract', abstractSource: 'source-abstract',
    metadata: { fields: {}, manualFields: [], available: false }, text: 'Preview body',
    chars: 120, pages: 2, chunks: 1, indexed: true, truncated: false, previewChars: 120,
  });
  const routes = {
    '/preference': (entry) => {
      assert.equal(entry.method, 'POST');
      return jsonResponse(200, { ok: true, preferences: { view: entry.body.view } });
    },
    '/document': () => jsonResponse(200, detail()),
    '/open': () => jsonResponse(200, { opened: 'orchard.pdf' }),
  };
  const rt = createHarness(overview('minimal-before', [withSource, withoutSource]), routes);
  try {
    await rt.mount();
    await rt.waitFor(() => byClass(rt.tree, 'wl-card'), 'initial card view');
    const layoutButtons = allByClass(rt.tree, 'wl-layoutbtn');
    assert.equal(layoutButtons.length, 3, 'there are three layout choices: card, list, minimal');
    assert.deepEqual(layoutButtons.map((node) => textOf(node).trim()), ['卡片', '列表', '极简']);
    layoutButtons[2].props.onClick();
    await rt.waitFor(() => byClass(rt.tree, 'wl-row-minimal'), 'minimal rows after switching preference');

    const preferences = rt.requests.filter((entry) => entry.path === '/preference');
    assert.equal(preferences.length, 1, 'switching to minimal persists the preference once');
    assert.deepEqual(preferences[0].body, { view: 'minimal' });
    const afterButtons = allByClass(rt.tree, 'wl-layoutbtn');
    assert.deepEqual(afterButtons.map((node) => node.props['aria-pressed']), [false, false, true]);
    assert.equal(afterButtons[2].props.className.includes('active'), true);
    const list = byClass(rt.tree, 'wl-list-minimal');
    assert.ok(list, 'minimal mode uses the list container with the minimal modifier');
    assert.equal(list.props['aria-label'], '极简文档列表');

    const rows = allByClass(rt.tree, 'wl-row-minimal');
    assert.equal(rows.length, 2, 'all matching documents use compact minimal rows');
    const first = rows.find((row) => textOf(byClass(row, 'wl-row-title')).trim() === 'Orchard notes');
    const second = rows.find((row) => textOf(byClass(row, 'wl-row-title')).trim() === 'Blueberry note');
    assert.ok(first && second, 'both fixture rows render in minimal mode');
    assert.equal(first.type, 'article');
    assert.equal(first.props.role, 'button');
    const title = byClass(first, 'wl-row-title');
    assert.ok(title && title.type === 'h3');
    assert.equal(textOf(title).trim(), 'Orchard notes');
    assert.equal(title.props.title, 'Orchard notes');
    assert.equal(byClass(first, 'wl-badge'), undefined, 'minimal row has no badge');
    assert.equal(byClass(first, 'wl-row-abstract'), undefined, 'minimal row has no abstract');
    assert.equal(byClass(first, 'wl-row-meta'), undefined, 'minimal row has no metadata line');
    const sourceButton = walk(first).find((node) => node.type === 'button');
    assert.ok(sourceButton, 'minimal row with a source keeps the source button');
    assert.equal(sourceButton.props['aria-label'], '打开原始文件：Orchard notes');
    assert.equal(textOf(first).trim(), 'Orchard notes', 'only the title contributes visible text to the row');
    assert.equal(textOf(second).trim(), 'Blueberry note');
    assert.equal(walk(second).some((node) => node.type === 'button'), false, 'minimal row without a source shows no button');

    let stopped = false;
    sourceButton.props.onClick({ stopPropagation() { stopped = true; } });
    await rt.waitFor(() => rt.requests.some((entry) => entry.path === '/open'), 'source button opens the original file');
    assert.equal(stopped, true, 'source click does not bubble to the row detail action');
    assert.deepEqual(rt.requests.find((entry) => entry.path === '/open').body, { id: withSource.id });
    assert.equal(rt.requests.some((entry) => entry.path === '/document'), false, 'source click does not open document detail');

    first.props.onClick();
    await rt.waitFor(() => byClass(rt.tree, 'wl-modal'), 'minimal row click still opens document detail');
    assert.ok(rt.requests.some((entry) => entry.path === '/document'));
    assert.equal(rt.error, null);
  } finally { await rt.unmount(); }
});

await check('minimal layout: a saved minimal preference is restored on mount without writing it back', async () => {
  const initial = overview('minimal-restored', [oldDoc]);
  initial.preferences = { view: 'minimal' };
  const rt = createHarness(initial);
  try {
    await rt.mount();
    await rt.waitFor(() => byClass(rt.tree, 'wl-row-minimal'), 'minimal view restored from overview.preferences');
    assert.equal(rt.requests.some((entry) => entry.method === 'POST' && entry.path === '/preference'), false, 'restoring a saved preference is read-only');
    assert.equal(allByClass(rt.tree, 'wl-row-minimal').length, 1);
    assert.equal(byClass(rt.tree, 'wl-layoutbtn').props['aria-pressed'], false);
    assert.equal(allByClass(rt.tree, 'wl-layoutbtn')[2].props['aria-pressed'], true);
    assert.equal(rt.error, null);
  } finally { await rt.unmount(); }
});

const failed = results.filter((item) => !item.ok);
console.log(`\n${results.length - failed.length} passed, ${failed.length} failed`);
if (failed.length) process.exitCode = 1;
