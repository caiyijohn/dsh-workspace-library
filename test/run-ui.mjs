// Runtime regression harness for the background-import client lifecycle.
// It executes the real client.js in a small deterministic hook renderer with
// a mocked fetch API; no browser, React package, or real workspace is touched.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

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

const failed = results.filter((item) => !item.ok);
console.log(`\n${results.length - failed.length} passed, ${failed.length} failed`);
if (failed.length) process.exitCode = 1;
