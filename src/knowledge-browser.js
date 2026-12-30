/**
 * Read-only browser API for the workspace knowledge base.
 *
 * The browser only receives metadata and bounded excerpts. Opening a source
 * file is a POST keyed by a document id: the path is resolved from the cache
 * that this plugin built, never accepted from the request body.
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

import { buildBrowserCache } from '../scripts/build-knowledge-browser-cache.mjs';
import { sanitizeCollectionName } from './knowledge-library.js';
import { matchEvidenceSpans } from './knowledge-quality.js';
import { SourcePicker } from './source-picker.js';
import { DocumentManager } from './document-manager.js';
import {
  BIBLIOGRAPHIC_FIELDS, METADATA_STORE_VERSION, readMetadataStore, writeMetadataStore,
  normalizeManualField, bibliographicDetail, normalizeAuthors,
} from './bibliographic-store.js';
import {
  readClassificationStore, writeClassificationStore, materializeLegacyCategories,
  createCategory, renameCategory, deleteCategory, assignDocumentCategory, resetDocumentCategory,
  recordAutomaticClassification, AUTO_CLASSIFICATION_RULES_VERSION,
} from './classification-store.js';
import { FLAG_GROUPS } from './quality-service.js';

export const API_PREFIX = '/api/workspace-library';
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PREVIEW_CHARS = 20000;
const METADATA_RULES_VERSION = 'local-rules-0.3';
let PLUGIN_VERSION = '';
try {
  PLUGIN_VERSION = String(JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8')).version || '');
} catch {}

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    },
  });
}

function fail(message, status = 400) {
  const error = new Error(message);
  error.status = status;
  throw error;
}

/**
 * Turn the local service's raw probes into the status contract consumed by
 * the browser. `ready` on an index only means its files are internally
 * consistent; semantic search also needs the model/runtime and a matching
 * vector space. Keep those checks separate so the header never shows a
 * misleading green light.
 */
export function runtimeFromStatus(status) {
  const e = status?.embedding ?? {};
  const configuredProvider = e.provider ?? null;
  const indexedProvider = e.indexed_provider ?? null;
  const embeddingProblems = [];
  if (!e.ready) embeddingProblems.push('向量索引尚未就绪或文件不完整');
  if (!e.model_available) embeddingProblems.push('本地嵌入模型或运行环境不可用');
  if (e.backend === 'qwen' && !e.python_available) embeddingProblems.push('本地 Python 环境不可用');
  if (configuredProvider && indexedProvider && configuredProvider !== indexedProvider) {
    embeddingProblems.push(`索引后端 ${indexedProvider} 与当前配置 ${configuredProvider} 不一致`);
  }
  const embeddingReady = embeddingProblems.length === 0;
  const lifeState = (lifecycle) => lifecycle && typeof lifecycle.state === 'string' ? lifecycle.state : null;
  const eLife = lifeState(e.lifecycle);
  let eState = embeddingReady ? 'ready' : 'unavailable';
  let eReason = embeddingReady ? null : embeddingProblems.join('；');
  // Nemotron is a per-session resident process. Its installed/valid files do
  // not mean that the model is currently loaded; report the live phase and any
  // startup error separately from the index integrity checks.
  if (embeddingReady && eLife && e.backend === 'nemotron') {
    eState = ['loading', 'error', 'unloaded', 'stopping'].includes(eLife) ? eLife : eLife === 'ready' ? 'ready' : 'unloaded';
    if (eState === 'error') eReason = `常驻模型加载失败：${e.lifecycle?.error || '未知错误'}`;
  }
  const embedding = {
    state: eState,
    available: embeddingReady,
    reason: eReason,
    lifecycle: eLife ?? null,
    lifecycleError: e.lifecycle?.error ?? null,
    loadedAt: e.lifecycle?.readyAt ?? null,
    loadMs: e.lifecycle?.loadMs ?? null,
    model: e.model?.id ?? e.model ?? 'Nemotron-3-Embed-1B-BF16',
    backend: e.backend ?? null,
    provider: indexedProvider ?? configuredProvider ?? 'torch-cuda-bf16',
    configuredProvider,
    indexedProvider,
    ready: Boolean(e.ready),
    modelAvailable: Boolean(e.model_available),
    pythonAvailable: Boolean(e.python_available),
    documents: e.documents ?? null,
    chunks: e.chunks ?? null,
    vectorBytes: e.vector_bytes ?? null,
    updatedAt: e.updated_at ?? null,
    dimension: e.model?.dim ?? null,
    maxLength: e.model?.maxLength ?? null,
  };

  const rr = e.reranker ?? {};
  const rerankerEnabled = Boolean(rr.enabled);
  const rerankerReady = rerankerEnabled && Boolean(rr.available);
  const rLife = lifeState(rr.lifecycle);
  let rerankerState = !rerankerEnabled ? 'disabled' : rerankerReady ? 'ready' : 'unavailable';
  let rerankerReason = rerankerState === 'unavailable' ? '已启用，但本地重排模型或运行环境不可用' : null;
  if (rerankerEnabled && rerankerReady && rLife) {
    rerankerState = ['loading', 'error', 'unloaded', 'stopping'].includes(rLife) ? rLife : rLife === 'ready' ? 'ready' : 'unloaded';
    if (rerankerState === 'error') rerankerReason = `常驻模型加载失败：${rr.lifecycle?.error || '未知错误'}`;
  }
  const reranker = {
    state: rerankerState,
    available: rerankerReady,
    enabled: rerankerEnabled,
    reason: rerankerReason,
    lifecycle: rLife ?? null,
    lifecycleError: rr.lifecycle?.error ?? null,
    loadedAt: rr.lifecycle?.readyAt ?? null,
    loadMs: rr.lifecycle?.loadMs ?? null,
    model: rr.model_id ?? 'Qwen3-Reranker-0.6B',
    maxLength: rr.max_length ?? null,
    candidates: rr.candidates ?? null,
  };

  const ocrStatus = status?.ocr ?? {};
  const ocrEnabled = ocrStatus.enabled !== false;
  const ocrReady = ocrEnabled && Boolean(ocrStatus.available);
  const oLife = lifeState(ocrStatus.lifecycle);
  let ocrState = !ocrEnabled ? 'disabled' : ocrReady ? 'ready' : 'unavailable';
  let ocrReason = ocrState === 'unavailable' ? '已启用，但本地 MinerU 程序或模型不完整' : null;
  if (ocrEnabled && ocrReady && oLife) {
    // MinerU is on demand: stopped/stopped-idle are its normal resting states,
    // not an error. starting/stopping are transitions; error carries detail.
    const ocrMap = { ready: 'ready', starting: 'loading', stopping: 'stopping', error: 'error' };
    ocrState = ocrMap[oLife] || 'stopped';
    if (ocrState === 'error') ocrReason = `本地 OCR 服务异常：${ocrStatus.lifecycle?.error || '未知错误'}`;
  }
  const ocr = {
    state: ocrState,
    available: ocrReady,
    enabled: ocrEnabled,
    reason: ocrReason,
    lifecycle: oLife ?? null,
    lifecycleError: ocrStatus.lifecycle?.error ?? null,
    engine: ocrStatus.engine ?? null,
  };

  return {
    checkedAt: new Date().toISOString(),
    status: embeddingReady && !['unavailable', 'error'].includes(rerankerState) && !['unavailable', 'error'].includes(ocrState) ? 'ready' : 'degraded',
    error: null,
    embedding,
    reranker,
    ocr,
    issues: Array.isArray(status?.issues) ? status.issues.length : 0,
  };
}

export function failedRuntimeStatus(error) {
  const message = String(error?.message || error || '未知错误');
  const reason = `状态检测失败：${message}`;
  const unavailable = { state: 'error', available: false, enabled: true, reason };
  return {
    checkedAt: new Date().toISOString(),
    status: 'error',
    error: message,
    embedding: { ...unavailable, model: null, backend: null, provider: null, configuredProvider: null, indexedProvider: null, ready: false, modelAvailable: false, pythonAvailable: false, documents: null, chunks: null, vectorBytes: null, updatedAt: null, dimension: null, maxLength: null },
    reranker: { ...unavailable, model: null, maxLength: null, candidates: null },
    ocr: { ...unavailable, engine: null },
    issues: 0,
  };
}

export class KnowledgeBrowser {
  constructor({ workspaceRoot, knowledge, ingest, picker, manager }) {
    this.workspaceRoot = path.resolve(workspaceRoot);
    this.knowledgeRoot = path.join(this.workspaceRoot, 'DSHKnowledge', 'knowledge');
    this.cachePath = path.join(this.workspaceRoot, 'DSHKnowledge', '.workspace-library', 'knowledge-browser-cache.json');
    this.preferencesPath = path.join(this.workspaceRoot, 'DSHKnowledge', '.workspace-library', 'browser-preferences.json');
    this.stateDir = path.dirname(this.cachePath);
    this.metadataState = { running: false, processed: 0, total: 0, error: null, startedAt: null, finishedAt: null };
    this.metadataPromise = null;
    this.metadataRetryAfter = 0;
    this.autoClassificationState = { running: false, error: null, startedAt: null, finishedAt: null };
    this.autoClassificationPromise = null;
    this.autoClassificationRetryAfter = 0;
    this.classificationQueue = Promise.resolve();
    this.knowledge = knowledge;
    this.ingest = ingest;
    this.cached = null;
    this.rebuilding = null;
    this.importJob = null;
    this.picker = picker ?? new SourcePicker({ workspaceRoot: this.workspaceRoot });
    this.manager = manager ?? new DocumentManager({ workspaceRoot: this.workspaceRoot, knowledge, ingest });
  }

  async getPreferences() {
    try {
      const saved = JSON.parse(await fsp.readFile(this.preferencesPath, 'utf8'));
      return { view: ['card', 'list', 'minimal'].includes(saved?.view) ? saved.view : 'card' };
    } catch { return { view: 'card' }; }
  }

  async setViewPreference(view) {
    if (!['card', 'list', 'minimal'].includes(view)) fail('布局偏好必须是 card、list 或 minimal', 400);
    const preferences = { view };
    await fsp.mkdir(path.dirname(this.preferencesPath), { recursive: true });
    const tmp = `${this.preferencesPath}.tmp-${process.pid}-${Date.now()}`;
    await fsp.writeFile(tmp, `${JSON.stringify({ ...preferences, updatedAt: new Date().toISOString() }, null, 2)}\n`, 'utf8');
    await fsp.rename(tmp, this.preferencesPath);
    return { ok: true, preferences };
  }

  _metadataCandidates(cache) {
    return Object.values(cache?.docs || {}).filter((doc) =>
      doc?.collection === '文献' && typeof doc.id === 'string' && typeof doc.sourcePath === 'string'
      && /\.pdf$/i.test(doc.sourcePath) && doc.hasSource !== false);
  }

  _metadataPending(cache, records = null, force = false) {
    const saved = records || {};
    return this._metadataCandidates(cache).filter((doc) => {
      if (force) return true;
      const record = saved[doc.id];
      return !record?.autoVersion || record.autoVersion !== METADATA_RULES_VERSION;
    });
  }

  _metadataStatus(cache, records) {
    const candidates = this._metadataCandidates(cache);
    const pending = this._metadataPending(cache, records, false).length;
    return {
      version: METADATA_STORE_VERSION,
      rulesVersion: METADATA_RULES_VERSION,
      running: Boolean(this.metadataState.running),
      processed: this.metadataState.running ? this.metadataState.processed : Math.max(0, candidates.length - pending),
      total: candidates.length,
      pending,
      error: this.metadataState.error || null,
      startedAt: this.metadataState.startedAt || null,
      finishedAt: this.metadataState.finishedAt || null,
    };
  }

  /**
   * Extract local suggestions for pending literature PDFs. The worker only
   * reads printed PDF text/layout; it runs in the background after overview and
   * may also be invoked explicitly. Manual edits are never overwritten.
   */
  async runMetadata({ force = false, id = null, background = false, cache = null } = {}) {
    if (this.metadataPromise) return this.metadataPromise;
    if (typeof this.ingest?.runWorker !== 'function') {
      if (background) return null;
      fail('本地元数据识别运行时不可用（缺少 Python 文本抽取器）', 503);
    }
    if (this.metadataState.running) return this.metadataState;
    const run = async () => {
      const currentCache = cache || await this.ensureCache(false);
      const store = await readMetadataStore(this.stateDir);
      let targets;
      if (id !== null) {
        if (typeof id !== 'string' || !id.trim()) fail('缺少文档 id', 400);
        const doc = currentCache.docs?.[id];
        if (!doc) fail('文档不存在或缓存已过期，请刷新', 404);
        if (doc.collection !== '文献') fail('当前仅对文献集合进行书目识别', 409);
        if (!doc.sourcePath || !/\.pdf$/i.test(doc.sourcePath)) fail('这篇文献没有可读取的本地 PDF', 409);
        targets = [doc];
      } else {
        targets = this._metadataPending(currentCache, store.records, force);
      }
      if (targets.length === 0) {
      this.metadataState = { ...this.metadataState, running: false, processed: 0, total: 0, error: null, finishedAt: new Date().toISOString() };
      return this._metadataStatus(currentCache, store.records);
      }
      this.metadataState = { running: true, processed: 0, total: targets.length, error: null, startedAt: new Date().toISOString(), finishedAt: null };
      const tmpDir = path.join(this.stateDir, 'tmp');
      const token = `${process.pid}-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
      const jobsPath = path.join(tmpDir, `metadata-jobs-${token}.json`);
      const outPath = path.join(tmpDir, `metadata-out-${token}.json`);
      let latest = store;
      let rulesVersion = METADATA_RULES_VERSION;
      try {
        await fsp.mkdir(tmpDir, { recursive: true });
        // Work in bounded batches: progress becomes visible, partial results
        // survive a later batch failure, and each worker call stays well below
        // its timeout even when hundreds of PDFs need recognition.
        const BATCH_SIZE = 24;
        for (let offset = 0; offset < targets.length; offset += BATCH_SIZE) {
          const batch = targets.slice(offset, offset + BATCH_SIZE);
          const jobs = batch.map((doc) => ({ id: doc.id, path: doc.sourcePath }));
          await fsp.writeFile(jobsPath, JSON.stringify({ jobs }), 'utf8');
          await this.ingest.runWorker('metadata_worker.py', ['--jobs', jobsPath, '--out', outPath], 30 * 60 * 1000);
          let output;
          try { output = JSON.parse(await fsp.readFile(outPath, 'utf8')); } catch { fail('本地识别器没有返回有效结果', 500); }
          if (!output || typeof output.results !== 'object' || Array.isArray(output.results)) fail('本地识别结果格式无效', 500);
          rulesVersion = String(output.version || METADATA_RULES_VERSION);
          // Re-read before saving each batch so a manual correction made while
          // the worker runs is never overwritten by an older store snapshot.
          latest = await readMetadataStore(this.stateDir);
          const now = new Date().toISOString();
          for (const doc of batch) {
            const result = output.results[doc.id];
            if (!result || typeof result !== 'object') continue;
            const previous = latest.records[doc.id] || null;
            const auto = {};
            for (const field of BIBLIOGRAPHIC_FIELDS) {
              const raw = result[field];
              if (!raw || typeof raw !== 'object') { auto[field] = { value: null, status: 'abstained', confidence: 'low', warnings: ['no_result'], evidence: [] }; continue; }
              // Store only known, bounded fields; never keep arbitrary worker output.
              auto[field] = {
                value: raw.value ?? null, status: raw.status === 'accepted' ? 'accepted' : 'abstained',
                confidence: raw.confidence || 'low', warnings: Array.isArray(raw.warnings) ? raw.warnings.slice(0, 20).map(String) : [],
                evidence: Array.isArray(raw.evidence) ? raw.evidence.slice(0, 8) : [],
              };
            }
            latest.records[doc.id] = {
              docId: doc.id,
              sourcePath: doc.sourcePath,
              originalTitle: previous?.originalTitle || doc.originalTitle || doc.title || '',
              originalAuthors: previous?.originalAuthors || normalizeAuthors(doc.authors),
              titlePolicy: doc.category ? 'suggest' : 'auto',
              auto, autoVersion: rulesVersion, autoAt: now,
              manual: previous?.manual || {},
              updatedAt: now,
            };
          }
          latest = await writeMetadataStore(this.stateDir, latest);
          this.metadataState = { ...this.metadataState, processed: offset + batch.length };
        }
        // Rebuild the read-only display cache so cards and searches share the
        // exact same values. Source files and vectors remain untouched.
        await this.ensureCache(true);
        this.metadataState = { ...this.metadataState, running: false, error: null, finishedAt: new Date().toISOString() };
        return this._metadataStatus(this.cached, latest.records);
      } catch (error) {
        this.metadataState = { ...this.metadataState, running: false, error: String(error?.message || error), finishedAt: new Date().toISOString() };
        this.metadataRetryAfter = Date.now() + 60000;
        // A later batch may fail after earlier batches were already written.
        // Rebuild the read-only cache so those saved suggestions are visible
        // immediately, without waiting for the user to retry the failed batch.
        try { await this.ensureCache(true); } catch { /* keep the worker error as the primary status */ }
        if (background) return this._metadataStatus(this.cached, latest.records);
        throw error;
      } finally {
        await fsp.rm(jobsPath, { force: true }).catch(() => {});
        await fsp.rm(outPath, { force: true }).catch(() => {});
      }
    };
    this.metadataPromise = run().finally(() => { this.metadataPromise = null; });
    return this.metadataPromise;
  }

  _maybeAutoMetadata(cache, records) {
    if (!this.metadataPromise && typeof this.ingest?.runWorker === 'function'
      && Date.now() >= this.metadataRetryAfter && this._metadataPending(cache, records).length > 0) {
      // Start asynchronously; overview must remain fast. Errors are surfaced
      // in metadata.status and can be retried from the UI.
      void this.runMetadata({ background: true, cache }).catch(() => {});
    }
  }

  _autoClassificationPending(cache, force = false) {
    const docs = Object.values(cache?.docs || {}).filter((doc) =>
      doc?.collection === '文献' && typeof doc.id === 'string' && doc.indexed !== false);
    if (force) return docs.filter((doc) => ['none', 'auto'].includes(doc.classification?.origin));
    // Only unclassified documents without a current automatic decision are
    // pending. Manual decisions (including an explicit "未分类") never enter
    // this queue; legacy directories and migration fallbacks are left alone.
    return docs.filter((doc) => doc.classification?.origin === 'none'
      && doc.classification?.auto?.ruleVersion !== AUTO_CLASSIFICATION_RULES_VERSION);
  }

  _autoClassificationStatus(cache) {
    const docs = Object.values(cache?.docs || {}).filter((doc) =>
      doc?.collection === '文献' && typeof doc.id === 'string' && (doc.indexed !== false || doc.classification?.origin === 'auto'));
    const universe = docs.filter((doc) => ['none', 'auto'].includes(doc.classification?.origin));
    const pending = this._autoClassificationPending(cache, false).length;
    return {
      version: 1,
      rulesVersion: AUTO_CLASSIFICATION_RULES_VERSION,
      available: typeof this.ingest?.runWorker === 'function',
      running: Boolean(this.autoClassificationState.running),
      processed: Math.max(0, universe.length - pending),
      total: universe.length,
      pending,
      accepted: docs.filter((doc) => doc.classification?.origin === 'auto').length,
      abstained: docs.filter((doc) => doc.classification?.origin === 'none'
        && doc.classification?.auto?.ruleVersion === AUTO_CLASSIFICATION_RULES_VERSION
        && !doc.classification?.auto?.dismissed).length,
      dismissed: docs.filter((doc) => doc.classification?.origin === 'none'
        && doc.classification?.auto?.ruleVersion === AUTO_CLASSIFICATION_RULES_VERSION
        && doc.classification?.auto?.dismissed).length,
      error: this.autoClassificationState.error || null,
      startedAt: this.autoClassificationState.startedAt || null,
      finishedAt: this.autoClassificationState.finishedAt || null,
    };
  }

  /**
   * Classify unclassified literature with two local, independent signals.
   * The worker only reads the PDF/Markdown and the resident local content
   * embedding; the backend writes an automatic overlay and never overwrites a
   * manual choice, original file, Markdown body or vector. Work is processed
   * in batches so progress is visible and an interrupted run keeps the
   * decisions already written.
   */
  async runAutoClassification({ force = false, background = false, cache = null } = {}) {
    if (this.autoClassificationPromise) return this.autoClassificationPromise;
    if (typeof this.ingest?.runWorker !== 'function') {
      if (background) return null;
      fail('本地自动分类运行时不可用（缺少本地关键词与内容模型）', 503);
    }
    // A background opportunity (overview refresh, window focus, etc.) must not
    // hammer a classifier that just failed. Explicit user/import runs bypass
    // this cooldown; only background callers are suppressed.
    if (background && Date.now() < this.autoClassificationRetryAfter) {
      return this._autoClassificationStatus(cache || await this.ensureCache(false));
    }
    if (this.autoClassificationState.running) return this._autoClassificationStatus(this.cached);
    const run = async () => {
      const currentCache = cache || await this.ensureCache(false);
      const targets = this._autoClassificationPending(currentCache, force);
      if (targets.length === 0) {
        this.autoClassificationState = { running: false, error: null, startedAt: this.autoClassificationState.startedAt || null, finishedAt: new Date().toISOString() };
        return this._autoClassificationStatus(currentCache);
      }
      this.autoClassificationState = { running: true, error: null, startedAt: new Date().toISOString(), finishedAt: null };
      const tmpDir = path.join(this.stateDir, 'tmp');
      const token = `${process.pid}-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
      const jobsPath = path.join(tmpDir, `auto-classification-jobs-${token}.json`);
      const outPath = path.join(tmpDir, `auto-classification-out-${token}.json`);
      const embeddingDir = path.join(this.stateDir, 'embedding-nemotron');
      try {
        await fsp.mkdir(tmpDir, { recursive: true });
        // The worker loads the content model per call. A modest batch size
        // keeps progress responsive while avoiding dozens of cold starts.
        const BATCH_SIZE = 32;
        for (let offset = 0; offset < targets.length; offset += BATCH_SIZE) {
          const batch = targets.slice(offset, offset + BATCH_SIZE);
          const jobs = batch.map((doc) => ({
            id: doc.id,
            markdownPath: path.join(this.knowledgeRoot, ...doc.id.split('/')),
            sourcePath: doc.sourcePath || null,
          }));
          await fsp.writeFile(jobsPath, JSON.stringify({ jobs }), 'utf8');
          await this.ingest.runWorker('auto_classification_worker.py',
            ['--jobs', jobsPath, '--out', outPath, '--embedding-dir', embeddingDir], 30 * 60 * 1000);
          let output;
          try { output = JSON.parse(await fsp.readFile(outPath, 'utf8')); } catch { fail('本地自动分类器没有返回有效结果', 500); }
          if (!output || typeof output.results !== 'object' || Array.isArray(output.results)) fail('本地自动分类结果格式无效', 500);
          await this._mutateClassification((store) => {
            for (const doc of batch) {
              const raw = output.results[doc.id];
              // recordAutomaticClassification keeps only bounded known fields,
              // preserves manual/fallback, and rejects an archived category.
              if (raw && typeof raw === 'object' && !Array.isArray(raw)) recordAutomaticClassification(store, doc.id, raw);
            }
          });
        }
        this.autoClassificationState = { ...this.autoClassificationState, running: false, error: null, finishedAt: new Date().toISOString() };
        return this._autoClassificationStatus(this.cached);
      } catch (error) {
        this.autoClassificationState = { ...this.autoClassificationState, running: false, error: String(error?.message || error), finishedAt: new Date().toISOString() };
        this.autoClassificationRetryAfter = Date.now() + 60000;
        // Earlier batches may already be stored; publish them even when a
        // later batch failed so the reader is never left with stale display.
        try { await this.ensureCache(true); } catch { /* keep the classifier error as the primary status */ }
        if (background) return this._autoClassificationStatus(this.cached);
        throw error;
      } finally {
        await fsp.rm(jobsPath, { force: true }).catch(() => {});
        await fsp.rm(outPath, { force: true }).catch(() => {});
      }
    };
    this.autoClassificationPromise = run().finally(() => { this.autoClassificationPromise = null; });
    return this.autoClassificationPromise;
  }

  _maybeAutoClassification(cache) {
    if (!this.autoClassificationPromise && typeof this.ingest?.runWorker === 'function'
      && Date.now() >= this.autoClassificationRetryAfter
      && this._autoClassificationPending(cache, false).length > 0) {
      // Start in the background; overview stays fast and the UI polls status.
      void this.runAutoClassification({ background: true, cache }).catch(() => {});
    }
  }

  async _readDiskCache() {
    try {
      const text = await fsp.readFile(this.cachePath, 'utf8');
      const cache = JSON.parse(text);
      if (cache && cache.version === 1 && cache.docs) return cache;
    } catch { /* the first request or Refresh rebuilds it */ }
    return null;
  }

  async ensureCache(force = false) {
    if (force) {
      // A forced read is used after an import finishes. If an older rebuild is
      // still in flight it may have started before the last file was written;
      // let it settle, then rebuild once more so the response includes it.
      if (this.rebuilding) {
        try { await this.rebuilding; } catch { /* a fresh rebuild gets its own chance */ }
      }
      this.rebuilding = (async () => {
        try {
          const cache = await buildBrowserCache(this.workspaceRoot);
          await fsp.mkdir(path.dirname(this.cachePath), { recursive: true });
          const tmp = `${this.cachePath}.tmp-${process.pid}-${Date.now()}`;
          await fsp.writeFile(tmp, `${JSON.stringify(cache)}\n`, 'utf8');
          await fsp.rename(tmp, this.cachePath);
          this.cached = cache;
          return cache;
        } finally {
          this.rebuilding = null;
        }
      })();
      return this.rebuilding;
    }
    if (this.cached) return this.cached;
    this.cached = await this._readDiskCache();
    if (this.cached) return this.cached;
    return this.ensureCache(true);
  }

  async overview(force = false) {
    if (force === true) await this.knowledge.refresh();
    const cache = await this.ensureCache(force === true);
    let runtime;
    try {
      // Calling overview is the browser-panel entry point. Touching it starts
      // the resident workloads once, or refreshes their idle deadline.
      this.ingest.modelRuntime?.touchBrowser?.();
      runtime = runtimeFromStatus(await this.ingest.status());
    } catch (error) {
      runtime = failedRuntimeStatus(error);
    }
    let metadataRecords = {};
    try { metadataRecords = (await readMetadataStore(this.stateDir)).records || {}; } catch { /* optional overlay */ }
    this._maybeAutoMetadata(cache, metadataRecords);
    this._maybeAutoClassification(cache);
    let quality = null;
    try { quality = this.quality ? await this.quality.badge() : null; } catch { quality = { available: false, pending: 0 }; }
    return {
      ...cache, version: PLUGIN_VERSION, runtime, preferences: await this.getPreferences(),
      metadata: this._metadataStatus(cache, metadataRecords),
      autoClassification: this._autoClassificationStatus(cache),
      quality,
    };
  }

  // ---- quality ledger / safe normalizer / import gate ---------------------

  _requireQuality() {
    if (!this.quality) fail('质量账本服务不可用', 503);
    return this.quality;
  }

  async qualityOverview(body = {}) {
    return this._requireQuality().getOverview({ refresh: body.refresh === true });
  }

  async qualityPreview(body = {}) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) fail('请求必须是 JSON 对象', 400);
    return this._requireQuality().preview({ ruleIds: body.ruleIds, paths: body.paths, includeDiff: body.includeDiff === true, diffLimit: body.diffLimit });
  }

  async qualityApply(body = {}) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) fail('请求必须是 JSON 对象', 400);
    return this._requireQuality().startApply({ ruleIds: body.ruleIds, paths: body.paths });
  }

  async qualityRollback(body = {}) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) fail('请求必须是 JSON 对象', 400);
    return this._requireQuality().startRollback({ operationId: body.operationId });
  }

  async qualityRetryAllPending() {
    return this._requireQuality().startOcrRetryAll();
  }

  qualityJobStatus(id) {
    return this._requireQuality().jobStatus(id);
  }

  currentQualityJob() {
    return this._requireQuality().currentJob();
  }

  async qualityRisk(body = {}) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) fail('请求必须是 JSON 对象', 400);
    const flag = typeof body.flag === 'string' ? body.flag.trim() : '';
    if (!flag) fail('缺少质量分组 flag', 400);
    const limit = body.limit === undefined ? 40 : body.limit;
    const offset = body.offset === undefined ? 0 : body.offset;
    return this._requireQuality().riskDetail(flag, { limit, offset });
  }

  async qualityPendingDetail(id) {
    if (typeof id !== 'string' || id.trim() === '') fail('缺少待审导入记录 id', 400);
    return this._requireQuality().pendingDetail(id.trim());
  }

  _qualityReasons(doc) {
    const counts = doc?.counts || {};
    return FLAG_GROUPS
      .filter((group) => group.severity === 'review' && Number(counts[group.id] || 0) > 0)
      .map((group) => ({ id: group.id, label: group.label, count: Number(counts[group.id] || 0) }));
  }

  /**
   * Summarize the quality scan that runs after an import job. "New" means
   * newly flagged as review compared with the ledger before this job; when no
   * earlier ledger exists, only the documents changed by this job are used as
   * the baseline. Already-known risks in changed docs are reported separately.
   */
  _importQualitySummary(after, before, changedRels = []) {
    const currentDocs = after?.documents || {};
    const beforeDocs = before && before.documents && typeof before.documents === 'object' ? before.documents : null;
    const beforeReview = new Set(beforeDocs
      ? Object.keys(beforeDocs).filter((rel) => beforeDocs[rel]?.level === 'review')
      : []);
    const changed = new Set(changedRels);
    // "New" always means a document touched by this import job. Comparing
    // every doc in the ledger would blame this job for older drift (for
    // example a manually edited file that had not been scanned yet).
    const newRels = Object.keys(currentDocs).filter((rel) => changed.has(rel)
      && currentDocs[rel]?.level === 'review' && !beforeReview.has(rel));
    const changedReviewRels = [...changed].filter((rel) => currentDocs[rel]?.level === 'review');
    const newSet = new Set(newRels);
    const priorChangedReviewRels = changedReviewRels.filter((rel) => !newSet.has(rel));
    const row = (rel) => {
      const doc = currentDocs[rel] || {};
      return {
        rel,
        title: doc.title || rel,
        collection: doc.collection || '',
        reasons: this._qualityReasons(doc),
      };
    };
    const maxListed = 30;
    return {
      generatedAt: after?.generatedAt || null,
      documents: Number(after?.totals?.documents || 0),
      reviewDocuments: Number(after?.totals?.reviewDocuments || 0),
      noticeDocuments: Number(after?.totals?.noticeDocuments || 0),
      baselineAvailable: Boolean(beforeDocs),
      changedReviewDocuments: changedReviewRels.length,
      newRiskDocuments: newRels.length,
      newRisks: newRels.slice(0, maxListed).map(row),
      priorRiskDocuments: priorChangedReviewRels.length,
      priorRisks: priorChangedReviewRels.slice(0, maxListed).map(row),
      truncated: newRels.length > maxListed || priorChangedReviewRels.length > maxListed,
    };
  }

  async resolveQualityPending(body = {}) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) fail('请求必须是 JSON 对象', 400);
    const id = typeof body.id === 'string' ? body.id.trim() : '';
    const action = body.action;
    if (!id) fail('缺少待审导入记录 id', 400);
    if (!['accept', 'retry_ocr', 'discard'].includes(action)) fail('action 只能是 accept、retry_ocr 或 discard', 400);
    if (action === 'retry_ocr') {
      // Re-OCR may take minutes: it is a tracked background job with its own
      // status endpoint, so the dialog can close without losing the task.
      return await this.quality.startOcrRetry(id);
    }
    if (this.quality.currentJob()?.status === 'running') fail('后台质量任务正在进行，请等待完成后再处理待审导入', 409);
    const pending = await this.quality.readPending(id);
    if (!pending) fail('待审导入记录不存在或已被处理', 404);
    let result;
    if (action === 'discard') result = await this.ingest.discardQualityPending(id);
    if (action === 'accept') result = await this.ingest.acceptQualityPending(id);
    if (action !== 'discard' && result && ((result.imported || 0) + (result.updated || 0) + (result.duplicates || 0)) > 0) {
      if (this.ingest?.embedding && typeof this.ingest.embedding.embed === 'function') {
        await this.ingest.embedding.embed({ collection: pending.collection, limit: 5000 });
      }
      await this.ensureCache(true);
    }
    let overview = null;
    try { overview = await this.quality.getOverview({ refresh: true }); } catch { /* badge stays usable */ }
    return { ok: true, action, result, overview };
  }

  /**
   * Search inside the browser's current collection/domain/format scope.
   * `keyword` stays client-side; this endpoint is used for semantic/hybrid
   * ranking and deliberately returns only the top `limit` scored documents,
   * never an invented corpus-wide hit count.
   */
  async search(body = {}) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) fail('搜索请求必须是 JSON 对象', 400);
    const query = typeof body.query === 'string' ? body.query.trim() : '';
    if (query === '') fail('请输入要检索的内容', 400);
    if (query.length > 1000) fail('检索内容最多 1000 个字符', 400);
    const requested = body.mode === undefined ? 'hybrid' : body.mode;
    const modes = { keyword: 'lexical', semantic: 'semantic', hybrid: 'hybrid' };
    if (typeof requested !== 'string' || !Object.prototype.hasOwnProperty.call(modes, requested)) {
      fail('检索模式只能是 keyword、semantic 或 hybrid', 400);
    }
    const mode = modes[requested];
    const limit = body.limit === undefined ? 20 : body.limit;
    if (!Number.isInteger(limit) || limit < 1 || limit > 20) fail('limit 必须是 1–20 的整数', 400);
    const sort = body.sort === undefined ? 'relevance' : body.sort;
    if (!['relevance', 'newest', 'oldest', 'title', 'title_desc'].includes(sort)) fail('排序方式无效', 400);
    const readFilter = (key, label) => {
      const raw = body[key];
      if (raw === undefined || raw === null) return 'all';
      if (typeof raw !== 'string' || raw.length > 100) fail(`${label}筛选条件无效`, 400);
      const value = raw.trim();
      if (value === '' || value === 'all') return 'all';
      return value;
    };
    const collection = readFilter('collection', '集合');
    const domain = readFilter('domain', '领域标签');
    const format = readFilter('format', '格式');
    const cache = await this.ensureCache(false);
    const docs = Object.values(cache.docs || {});
    const allowedPaths = new Set(docs.filter((doc) =>
      (collection === 'all' || doc.collection === collection)
      && (domain === 'all' || (doc.domain || '未分类') === domain)
      && (format === 'all' || doc.format === format)
      && typeof doc.id === 'string').map((doc) => doc.id));
    const meta = { query, requested_mode: requested, filters: { collection, domain, format }, sort, limit };
    if (allowedPaths.size === 0) {
      return {
        ...meta, action: 'searched', mode, returned: 0, total_matches: 0, results: [],
        took_ms: 0, scope_documents: 0, warning: '当前筛选范围内没有可检索的文档。',
      };
    }
    const embedding = this.ingest?.embedding;
    if (!embedding || typeof embedding.search !== 'function') fail('语义检索服务暂时不可用', 503);
    let searched;
    try {
      searched = await embedding.search({
        query, mode, limit, allowed_paths: allowedPaths,
        ...(collection === 'all' ? {} : { collection }),
      });
    } catch (error) {
      const wrapped = new Error(String(error?.message || '检索失败，请稍后重试'));
      wrapped.status = Number.isInteger(error?.status) ? error.status : 503;
      throw wrapped;
    }
    const compareText = (a, b) => String(a || '').localeCompare(String(b || ''), 'zh-CN');
    const compareDate = (a, b, newest) => {
      const left = String(a.updatedAt || '');
      const right = String(b.updatedAt || '');
      if (left === '' && right === '') return compareText(a.title, b.title);
      if (left === '') return 1;
      if (right === '') return -1;
      return (newest ? right.localeCompare(left) : left.localeCompare(right)) || compareText(a.title, b.title);
    };
    const results = (searched.results || []).map((hit) => {
      const doc = cache.docs[hit.path] || {};
      const evidenceMatch = matchEvidenceSpans(query, hit);
      return {
        ...hit,
        id: hit.path,
        title: doc.title || hit.title || hit.path,
        originalTitle: doc.originalTitle || null,
        authors: Array.isArray(doc.authors) ? doc.authors : [],
        source: doc.source || null,
        year: doc.year ?? null,
        doi: doc.doi || null,
        collection: hit.collection || doc.collection || '',
        category: doc.category || null,
        domain: doc.domain || '',
        classification: doc.classification || null,
        tags: Array.isArray(doc.tags) ? doc.tags : [],
        format: doc.format || '',
        hasSource: Boolean(doc.hasSource),
        pages: doc.pages ?? null,
        updatedAt: doc.updatedAt || '',
        abstract: doc.abstract || '',
        evidence_match: evidenceMatch,
      };
    });
    const sorted = sort === 'relevance' ? results : [...results].sort((a, b) => {
      if (sort === 'title') return compareText(a.title, b.title);
      if (sort === 'title_desc') return compareText(b.title, a.title);
      if (sort === 'newest') return compareDate(a, b, true);
      return compareDate(a, b, false);
    });
    return {
      ...meta,
      ...searched,
      results: sorted,
      returned: sorted.length,
      total_matches: Number.isFinite(searched.total_matches) ? searched.total_matches : null,
      requested_mode: requested,
      mode: searched.mode || mode,
      scope_documents: allowedPaths.size,
      filters: { collection, domain, format },
      sort,
      limit,
    };
  }

  _entry(id) {
    if (typeof id !== 'string' || id.trim() === '') fail('缺少文档 id', 400);
    const cache = this.cached;
    if (!cache?.docs || !Object.prototype.hasOwnProperty.call(cache.docs, id)) fail('文档不存在或缓存已过期，请刷新', 404);
    return cache.docs[id];
  }

  async document(id) {
    const entry = this._entry(id);
    const absolute = path.resolve(this.knowledgeRoot, ...entry.id.split('/'));
    const relative = path.relative(this.knowledgeRoot, absolute);
    if (relative === '' || relative.startsWith('..') || path.isAbsolute(relative)) fail('文档路径无效', 400);
    let text;
    try { text = await fsp.readFile(absolute, 'utf8'); } catch { fail('读取文档失败，可能已被移动；请刷新目录', 404); }
    let record = null;
    try { record = (await readMetadataStore(this.stateDir)).records?.[entry.id] || null; } catch { /* optional overlay */ }
    return {
      id: entry.id, title: entry.title, collection: entry.collection, domain: entry.domain,
      category: entry.category || null, classification: entry.classification || null,
      tags: entry.tags, abstract: entry.abstract, abstractSource: entry.abstractSource,
      pages: entry.pages, chars: text.length, format: entry.format, sourcePath: entry.sourcePath,
      updatedAt: entry.updatedAt, indexed: entry.indexed, chunks: entry.chunks,
      text: text.slice(0, PREVIEW_CHARS), truncated: text.length > PREVIEW_CHARS, previewChars: PREVIEW_CHARS,
      authors: entry.authors || [], source: entry.source || null, year: entry.year ?? null, doi: entry.doi || null,
      originalTitle: entry.originalTitle || entry.title, metadata: bibliographicDetail(entry, record),
    };
  }

  async openSource(id) {
    const entry = this._entry(id);
    if (!entry.sourcePath) fail('该文档没有记录可打开的原始文件（部分早期整理文档只保留了 Markdown）', 409);
    const source = path.resolve(entry.sourcePath);
    let stat;
    try { stat = await fsp.stat(source); } catch { fail('原始文件不存在，可能已被移动或删除', 410); }
    if (!stat.isFile()) fail('记录的原始路径不是文件', 409);
    if (!/\.(?:pdf|caj|docx?|pptx?|xlsx?|xlsm|html?|csv|tsv|txt|md)$/i.test(source)) fail('该原始文件类型不允许由浏览器打开', 409);
    const command = process.platform === 'win32' ? 'explorer.exe' : process.platform === 'darwin' ? 'open' : 'xdg-open';
    await new Promise((resolve, reject) => {
      let child;
      try { child = spawn(command, [source], { detached: true, stdio: 'ignore' }); }
      catch (error) { reject(error); return; }
      child.once('error', reject);
      child.once('spawn', () => { child.unref(); resolve(); });
    });
    return { ok: true, id: entry.id, opened: path.basename(source) };
  }

  /** Open the native picker. The browser receives only paths the user selected. */
  async pickSources(body = {}) {
    const mode = body.mode === undefined ? 'files' : body.mode;
    if (mode !== 'files' && mode !== 'folder') fail('选择模式只能是 files 或 folder', 400);
    return this.picker.pick(mode, typeof body.initialPath === 'string' ? body.initialPath : this.workspaceRoot);
  }

  async metadataStatus() {
    const cache = await this.ensureCache(false);
    let records = {};
    try { records = (await readMetadataStore(this.stateDir)).records || {}; } catch { /* optional overlay */ }
    return this._metadataStatus(cache, records);
  }

  async metadataRun(body = {}) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) fail('请求必须是 JSON 对象', 400);
    const id = typeof body.id === 'string' && body.id.trim() ? body.id : null;
    if (body.id !== undefined && id === null) fail('文档 id 无效', 400);
    const status = await this.runMetadata({ force: body.force === true, id });
    return { ok: true, metadata: status };
  }

  async autoClassificationStatus() {
    const cache = await this.ensureCache(false);
    return this._autoClassificationStatus(cache);
  }

  async autoClassificationRun(body = {}) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) fail('请求必须是 JSON 对象', 400);
    const status = await this.runAutoClassification({ force: body.force === true });
    return { ok: true, autoClassification: status };
  }

  async saveMetadata(body = {}) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) fail('请求必须是 JSON 对象', 400);
    const id = body.id;
    if (typeof id !== 'string' || !id.trim()) fail('缺少文档 id', 400);
    const entry = this._entry(id);
    if (entry.collection !== '文献') fail('当前仅支持文献集合的书目信息', 409);
    const incoming = body.fields;
    if (!incoming || typeof incoming !== 'object' || Array.isArray(incoming)) fail('缺少要保存的字段', 400);
    const keys = Object.keys(incoming);
    if (keys.length === 0) fail('没有要保存的字段', 400);
    for (const key of keys) if (!BIBLIOGRAPHIC_FIELDS.includes(key)) fail(`不支持的字段：${key}`, 400);
    const values = Object.fromEntries(keys.map((key) => [key, normalizeManualField(key, incoming[key])]));
    const store = await readMetadataStore(this.stateDir);
    const previous = store.records[id] || null;
    const now = new Date().toISOString();
    const record = previous || {
      docId: id, sourcePath: entry.sourcePath || null,
      originalTitle: entry.originalTitle || entry.title || '',
      originalAuthors: normalizeAuthors(entry.authors),
      titlePolicy: entry.category ? 'suggest' : 'auto',
      auto: {}, autoVersion: null, autoAt: null, manual: {},
    };
    record.manual = { ...(record.manual || {}) };
    for (const key of keys) record.manual[key] = { value: values[key], updatedAt: now };
    record.updatedAt = now;
    store.records[id] = record;
    await writeMetadataStore(this.stateDir, store);
    await this.ensureCache(true);
    return { ok: true, document: await this.document(id), overview: await this.overview(false) };
  }

  async resetMetadata(body = {}) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) fail('请求必须是 JSON 对象', 400);
    const id = body.id;
    if (typeof id !== 'string' || !id.trim()) fail('缺少文档 id', 400);
    if (!this.cached?.docs?.[id]) fail('文档不存在或缓存已过期，请刷新', 404);
    const requested = body.fields === undefined ? [...BIBLIOGRAPHIC_FIELDS] : body.fields;
    if (!Array.isArray(requested) || requested.length === 0) fail('没有要恢复的字段', 400);
    for (const key of requested) if (!BIBLIOGRAPHIC_FIELDS.includes(key)) fail(`不支持的字段：${key}`, 400);
    const store = await readMetadataStore(this.stateDir);
    const record = store.records[id];
    if (record?.manual) {
      for (const key of requested) delete record.manual[key];
      record.updatedAt = new Date().toISOString();
      await writeMetadataStore(this.stateDir, store);
      await this.ensureCache(true);
    }
    return { ok: true, document: await this.document(id), overview: await this.overview(false) };
  }

  _classificationDocuments(cache) {
    return Object.values(cache?.docs || {}).filter((doc) => doc?.collection === '文献' && typeof doc.id === 'string')
      .map((doc) => ({ id: doc.id, legacyCategoryId: doc.classification?.legacyCategoryId || null }));
  }

  /**
   * Serialize classification mutations, write the independent overlay, then
   * rebuild the browser cache so every view sees the same effective category.
   */
  async _mutateClassification(mutator) {
    const previous = this.classificationQueue || Promise.resolve();
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    this.classificationQueue = previous.then(() => gate, () => gate);
    await previous;
    try {
      const cache = await this.ensureCache(false);
      let store = await readClassificationStore(this.stateDir);
      store = materializeLegacyCategories(store, cache.classification?.legacyNames || []);
      const result = await mutator(store, cache);
      await writeClassificationStore(this.stateDir, store);
      await this.ensureCache(true);
      return result;
    } finally {
      release();
    }
  }

  _requireObject(body) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) fail('请求必须是 JSON 对象', 400);
  }

  async createClassification(body = {}) {
    this._requireObject(body);
    let categoryId = null;
    await this._mutateClassification((store) => {
      const created = createCategory(store, body.name);
      categoryId = created.id;
    });
    return { ok: true, categoryId, overview: await this.overview(false) };
  }

  async renameClassification(body = {}) {
    this._requireObject(body);
    if (typeof body.id !== 'string' || !body.id.trim()) fail('缺少分类 id', 400);
    const id = body.id;
    await this._mutateClassification((store) => { renameCategory(store, id, body.name); });
    return { ok: true, categoryId: id, overview: await this.overview(false) };
  }

  async deleteClassification(body = {}) {
    this._requireObject(body);
    if (typeof body.id !== 'string' || !body.id.trim()) fail('缺少分类 id', 400);
    const id = body.id;
    let outcome = null;
    await this._mutateClassification((store, cache) => {
      outcome = deleteCategory(store, id, body.moveTo === undefined ? null : body.moveTo, this._classificationDocuments(cache));
    });
    return {
      ok: true, categoryId: id, moved: outcome?.moved || 0, moveTo: outcome?.moveTo ?? null,
      overview: await this.overview(false),
    };
  }

  async assignClassification(body = {}) {
    this._requireObject(body);
    const id = body.id;
    if (typeof id !== 'string' || !id.trim()) fail('缺少文档 id', 400);
    if (!Object.prototype.hasOwnProperty.call(body, 'categoryId')) fail('缺少目标分类（未分类请传 null）', 400);
    const target = body.categoryId === '' ? null : body.categoryId;
    if (target !== null && typeof target !== 'string') fail('目标分类 id 无效', 400);
    await this.ensureCache(false);
    const entry = this._entry(id);
    if (entry.collection !== '文献') fail('当前仅支持给文献集合分类', 409);
    await this._mutateClassification((store) => {
      assignDocumentCategory(store, id, entry.classification?.legacyCategoryId || null, target);
    });
    return { ok: true, document: await this.document(id), overview: await this.overview(false) };
  }

  async resetClassification(body = {}) {
    this._requireObject(body);
    const id = body.id;
    if (typeof id !== 'string' || !id.trim()) fail('缺少文档 id', 400);
    await this.ensureCache(false);
    const entry = this._entry(id);
    if (entry.collection !== '文献') fail('当前仅支持撤销文献集合的分类修改', 409);
    let changed = false;
    await this._mutateClassification((store) => {
      changed = resetDocumentCategory(store, id);
    });
    return { ok: true, changed, document: await this.document(id), overview: await this.overview(false) };
  }

  _importSnapshot(job) {
    return {
      id: job.id, state: job.state, phase: job.phase, collection: job.collection,
      startedAt: job.startedAt, finishedAt: job.finishedAt, current: job.current,
      totalPaths: job.totalPaths, totals: { ...job.totals },
      items: job.items.slice(-120), index: job.index ? { ...job.index } : null,
      embeddingError: job.embeddingError || null, ocrError: job.ocrError || null,
      classificationError: job.classificationError || null, classification: job.classification ? { ...job.classification } : null,
      qualityError: job.qualityError || null,
      quality: job.quality ? { ...job.quality, newRisks: (job.quality.newRisks || []).map((risk) => ({ ...risk, reasons: (risk.reasons || []).map((reason) => ({ ...reason })) })), priorRisks: (job.quality.priorRisks || []).map((risk) => ({ ...risk, reasons: (risk.reasons || []).map((reason) => ({ ...reason })) })) } : null,
      error: job.error || null, message: job.message,
    };
  }

  /** Lightweight heartbeat: refreshes the idle deadline without rescanning or
   * hashing the entire Markdown knowledge base. */
  runtimeHeartbeat() {
    return this.ingest?.modelRuntime?.heartbeat?.() ?? null;
  }

  leaveRuntime() {
    return this.ingest?.modelRuntime?.leaveBrowser?.() ?? null;
  }

  /** Start an asynchronous local-only import and return its polling descriptor. */
  async startImport(body = {}) {
    // Reserve the single task slot before the first await. Path validation
    // yields to the event loop; two simultaneous POSTs must not both get in.
    if (this.importStarting || this.importJob?.state === 'running') fail('已有一项新增知识任务正在运行，请等待完成', 409);
    this.importStarting = true;
    try {
    let collection;
    try { collection = sanitizeCollectionName(body.collection ?? '文献'); }
    catch (error) { fail(error.message || String(error), 400); }
    if (!Array.isArray(body.paths) || body.paths.length === 0) fail('请先选择要导入的文献文件或文件夹', 400);
    if (body.paths.length > 500) fail('一次选择的路径过多（最多 500 个）', 400);
    const paths = [];
    const seen = new Set();
    for (const input of body.paths) {
      if (typeof input !== 'string' || input.trim() === '' || !path.isAbsolute(input.trim())) fail('选择结果包含无效路径', 400);
      const resolved = path.resolve(input.trim());
      const key = process.platform === 'win32' ? resolved.toLowerCase() : resolved;
      if (seen.has(key)) continue;
      let stat;
      try { stat = await fsp.stat(resolved); } catch { fail(`所选路径不存在：${resolved}`, 400); }
      if (!stat.isFile() && !stat.isDirectory()) fail(`所选路径不是普通文件或文件夹：${resolved}`, 400);
      seen.add(key); paths.push(resolved);
    }
    if (paths.length === 0) fail('请先选择要导入的文献文件或文件夹', 400);
    const job = {
      id: crypto.randomUUID(), state: 'running', phase: 'extracting', collection,
      startedAt: new Date().toISOString(), finishedAt: null, current: null, totalPaths: paths.length,
      totals: { scanned: 0, processed: 0, imported: 0, updated: 0, unchanged: 0, duplicates: 0, conflicts: 0, failed: 0 },
      items: [], index: null, embeddingError: null, ocrError: null, error: null,
      classificationError: null, classification: null,
      qualityError: null, quality: null,
      message: `准备处理 ${paths.length} 项选择…`,
    };
    const details = { paths };
    this.importJob = job;
    void this._runImport(job, details);
    return this._importSnapshot(job);
    } finally {
      this.importStarting = false;
    }
  }

  async _runImport(job, details) {
    const modelRuntime = this.ingest?.modelRuntime;
    const changedRels = new Set();
    let qualityBefore = null;
    try {
      // MinerU is intentionally not kept around between imports: it is the
      // largest local model, so bring its server up only for extraction and
      // shut it down before semantic indexing/delivery. A missing OCR runtime
      // must not prevent text-layer PDFs or Office files from importing.
      if (modelRuntime) {
        job.phase = 'preparing';
        job.message = '正在按需加载本地 OCR 服务…';
        try { await modelRuntime.beginImport(); }
        catch (error) { job.ocrError = String(error?.message || error); }
      }
      try {
        if (this.quality && typeof this.quality.readState === 'function') qualityBefore = await this.quality.readState();
      } catch { /* a missing/unreadable prior ledger is treated as no baseline */ }
      for (let index = 0; index < details.paths.length; index++) {
        const source = details.paths[index];
        if (!['running'].includes(job.state)) return;
        job.phase = 'extracting';
        job.current = { index: index + 1, total: details.paths.length, path: source, name: path.basename(source) };
        job.message = `正在处理 ${index + 1}/${details.paths.length}：${path.basename(source)}`;
        try {
          const result = await this.ingest.convert({ source, collection: job.collection });
          for (const key of Object.keys(job.totals)) job.totals[key] += Number(result[key] || 0);
          for (const item of result.results || []) {
            job.items.push({
              source: item.source || source, action: item.action, title: item.title || null,
              path: item.path || null, duplicate_of: item.duplicate_of || null, reason: item.reason || null,
            });
            if ((item.action === 'imported' || item.action === 'updated') && typeof item.path === 'string' && item.path) changedRels.add(item.path);
          }
          if (job.items.length > 300) job.items = job.items.slice(-300);
        } catch (error) {
          job.totals.failed++;
          job.items.push({ source, action: 'failed', reason: String(error?.message || error) });
        }
      }
      job.current = null;
      // Extraction is over. Stop MinerU immediately, even when indexing below
      // fails or there happens to be nothing new to embed.
      if (modelRuntime) await modelRuntime.endExtraction();
      if (job.totals.imported + job.totals.updated > 0) {
        job.phase = 'indexing';
        job.message = '文献已写入，正在更新本地语义索引…';
        try {
          const embedding = this.ingest?.embedding;
          if (!embedding || typeof embedding.embed !== 'function') throw new Error('向量索引不可用');
          job.index = await embedding.embed({ collection: job.collection, limit: 5000 });
        } catch (error) {
          job.embeddingError = String(error?.message || error);
        }
      }
      if (job.collection === '文献' && job.totals.imported + job.totals.updated > 0 && !job.embeddingError) {
        job.phase = 'classifying';
        job.message = '文献已写入，正在本地识别分类…';
        try {
          // Rebuild once so the freshly imported documents have effective
          // classification states and cached source paths before queueing.
          await this.ensureCache(true);
          let status = null;
          for (let attempt = 0; attempt < 2; attempt++) {
            if (this._autoClassificationPending(this.cached, false).length === 0) break;
            status = await this.runAutoClassification({ cache: this.cached });
            if (status?.error) break;
          }
          const finalStatus = status || this._autoClassificationStatus(this.cached);
          if (finalStatus?.error) job.classificationError = finalStatus.error;
          job.classification = {
            processed: Number(finalStatus?.processed || 0), total: Number(finalStatus?.total || 0),
            pending: Number(finalStatus?.pending || 0), accepted: Number(finalStatus?.accepted || 0),
            abstained: Number(finalStatus?.abstained || 0),
          };
        } catch (error) {
          // Classification is an assistive overlay, never a reason to mark a
          // successfully written document as a failed import.
          job.classificationError = String(error?.message || error);
        }
      }
      if (this.quality && changedRels.size > 0) {
        job.phase = 'scanning';
        job.message = '文献已写入，正在核对质量账本与本次导入的新增风险…';
        try {
          // The quality ledger's checks compare against the browser cache, so
          // rebuild it once after all writes (and classification overlay work)
          // before scanning. This never changes document text or originals.
          await this.ensureCache(true);
          const fresh = await this.quality.scan();
          job.quality = this._importQualitySummary(fresh, qualityBefore, [...changedRels]);
        } catch (error) {
          // A failed quality scan must never make a written import look failed.
          job.qualityError = String(error?.message || error);
        }
      }
      job.phase = 'done';
      job.state = 'done';
      job.finishedAt = new Date().toISOString();
      job.message = job.embeddingError ? '文献已写入知识库，但语义索引更新失败（仍可关键词检索）'
        : job.classificationError ? '文献已写入知识库，但本地自动分类暂未完成（不影响原文和检索）'
          : job.qualityError ? '文献已写入知识库，但质量扫描暂未完成（不影响原文和检索）'
          : '新增知识处理完成';
    } catch (error) {
      job.state = 'error';
      job.phase = 'error';
      job.error = String(error?.message || error);
      job.finishedAt = new Date().toISOString();
      job.message = '导入任务失败';
    } finally {
      if (modelRuntime) {
        try { await modelRuntime.finishImport(); }
        catch (error) {
          // The job outcome is already recorded. A failed cleanup must not turn
          // into an unhandled rejection or erase a completed import.
          if (job.state === 'done' && !job.error) job.error = `本地模型收尾清理未完成：${String(error?.message || error)}`;
        }
      }
    }
  }

  importStatus(id) {
    if (typeof id !== 'string' || id.trim() === '') fail('缺少任务 id', 400);
    if (!this.importJob || this.importJob.id !== id) fail('找不到该导入任务，可能已过期', 404);
    return this._importSnapshot(this.importJob);
  }

  /** Read-only discovery used by the browser to reattach after remount/refresh.
   * The host keeps only the latest job in memory; null means there is none. */
  currentImport() {
    return this.importJob ? this._importSnapshot(this.importJob) : null;
  }

  async moveDocument(id, target) {
    if (typeof id !== 'string' || id.trim() === '') fail('缺少文档 id', 400);
    const result = await this.manager.move(id, target);
    return { ...result, overview: await this.overview(true) };
  }

  async deleteDocument(id) {
    if (typeof id !== 'string' || id.trim() === '') fail('缺少文档 id', 400);
    const result = await this.manager.remove(id);
    return { ...result, overview: await this.overview(true) };
  }
}

function methodAllowed(request, allowed) {
  if (!allowed.includes(request.method)) return new Response(JSON.stringify({ error: `Method ${request.method} not allowed` }), {
    status: 405, headers: { 'content-type': 'application/json; charset=utf-8', allow: allowed.join(', '), 'cache-control': 'no-store' },
  });
  return null;
}

async function nodeJsonBody(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.length;
    if (size > 1024 * 1024) fail('请求体过大', 413);
    chunks.push(buffer);
  }
  try {
    const data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (data && typeof data === 'object' && !Array.isArray(data)) return data;
  } catch { /* reported below */ }
  fail('请求体必须是 JSON 对象', 400);
}

async function sendHttpResponse(response, reply) {
  const headers = {};
  response.headers.forEach((value, key) => { headers[key] = value; });
  reply.writeHead(response.status, headers);
  reply.end(Buffer.from(await response.arrayBuffer()));
}

/** Register exact, authenticated routes on the DSH web carrier. */
export function registerKnowledgeBrowser(webServer, browser, logger) {
  const routes = [
    {
      kind: 'exact', path: `${API_PREFIX}/overview`, auth: 'required',
      resource: async (request) => {
        const bad = methodAllowed(request, ['GET']); if (bad) return bad;
        return json(await browser.overview(false));
      },
    },
    {
      kind: 'exact', path: `${API_PREFIX}/refresh`, auth: 'required',
      // WebServer resources only receive GET/HEAD. These two actions use
      // ordinary Node handlers so their POST semantics remain explicit.
      handler: async (request, reply) => {
        const bad = methodAllowed(request, ['POST']);
        if (bad) { await sendHttpResponse(bad, reply); return; }
        await sendHttpResponse(json(await browser.overview(true)), reply);
      },
    },
    {
      kind: 'exact', path: `${API_PREFIX}/runtime`, auth: 'required',
      resource: async (request) => {
        const bad = methodAllowed(request, ['GET']); if (bad) return bad;
        return json({ runtime: browser.runtimeHeartbeat() });
      },
    },
    {
      kind: 'exact', path: `${API_PREFIX}/leave`, auth: 'required',
      handler: async (request, reply) => {
        const bad = methodAllowed(request, ['POST']);
        if (bad) { await sendHttpResponse(bad, reply); return; }
        await sendHttpResponse(json({ runtime: browser.leaveRuntime() }), reply);
      },
    },
    {
      kind: 'exact', path: `${API_PREFIX}/document`, auth: 'required',
      resource: async (request) => {
        const bad = methodAllowed(request, ['GET']); if (bad) return bad;
        return json(await browser.document(new URL(request.url).searchParams.get('id') || ''));
      },
    },
    {
      kind: 'exact', path: `${API_PREFIX}/open`, auth: 'required',
      handler: async (request, reply) => {
        const bad = methodAllowed(request, ['POST']);
        if (bad) { await sendHttpResponse(bad, reply); return; }
        const body = await nodeJsonBody(request);
        await sendHttpResponse(json(await browser.openSource(body.id)), reply);
      },
    },
    {
      kind: 'exact', path: `${API_PREFIX}/pick`, auth: 'required',
      handler: async (request, reply) => {
        const bad = methodAllowed(request, ['POST']);
        if (bad) { await sendHttpResponse(bad, reply); return; }
        const body = await nodeJsonBody(request);
        await sendHttpResponse(json(await browser.pickSources(body)), reply);
      },
    },
    {
      kind: 'exact', path: `${API_PREFIX}/import`, auth: 'required',
      handler: async (request, reply) => {
        const bad = methodAllowed(request, ['POST']);
        if (bad) { await sendHttpResponse(bad, reply); return; }
        const body = await nodeJsonBody(request);
        await sendHttpResponse(json(await browser.startImport(body)), reply);
      },
    },
    {
      kind: 'exact', path: `${API_PREFIX}/import-status`, auth: 'required',
      resource: async (request) => {
        const bad = methodAllowed(request, ['GET']); if (bad) return bad;
        return json(browser.importStatus(new URL(request.url).searchParams.get('id') || ''));
      },
    },
    {
      kind: 'exact', path: `${API_PREFIX}/import-current`, auth: 'required',
      resource: async (request) => {
        const bad = methodAllowed(request, ['GET']); if (bad) return bad;
        return json({ job: browser.currentImport() });
      },
    },
    {
      kind: 'exact', path: `${API_PREFIX}/auto-classification-status`, auth: 'required',
      resource: async (request) => {
        const bad = methodAllowed(request, ['GET']); if (bad) return bad;
        return json(await browser.autoClassificationStatus());
      },
    },
    {
      kind: 'exact', path: `${API_PREFIX}/auto-classification-run`, auth: 'required',
      handler: async (request, reply) => {
        const bad = methodAllowed(request, ['POST']);
        if (bad) { await sendHttpResponse(bad, reply); return; }
        const body = await nodeJsonBody(request);
        await sendHttpResponse(json(await browser.autoClassificationRun(body)), reply);
      },
    },
    {
      kind: 'exact', path: `${API_PREFIX}/metadata-status`, auth: 'required',
      resource: async (request) => {
        const bad = methodAllowed(request, ['GET']); if (bad) return bad;
        return json(await browser.metadataStatus());
      },
    },
    {
      kind: 'exact', path: `${API_PREFIX}/metadata-run`, auth: 'required',
      handler: async (request, reply) => {
        const bad = methodAllowed(request, ['POST']);
        if (bad) { await sendHttpResponse(bad, reply); return; }
        const body = await nodeJsonBody(request);
        await sendHttpResponse(json(await browser.metadataRun(body)), reply);
      },
    },
    {
      kind: 'exact', path: `${API_PREFIX}/metadata-save`, auth: 'required',
      handler: async (request, reply) => {
        const bad = methodAllowed(request, ['POST']);
        if (bad) { await sendHttpResponse(bad, reply); return; }
        const body = await nodeJsonBody(request);
        await sendHttpResponse(json(await browser.saveMetadata(body)), reply);
      },
    },
    {
      kind: 'exact', path: `${API_PREFIX}/metadata-reset`, auth: 'required',
      handler: async (request, reply) => {
        const bad = methodAllowed(request, ['POST']);
        if (bad) { await sendHttpResponse(bad, reply); return; }
        const body = await nodeJsonBody(request);
        await sendHttpResponse(json(await browser.resetMetadata(body)), reply);
      },
    },
    {
      kind: 'exact', path: `${API_PREFIX}/classification-create`, auth: 'required',
      handler: async (request, reply) => {
        const bad = methodAllowed(request, ['POST']);
        if (bad) { await sendHttpResponse(bad, reply); return; }
        const body = await nodeJsonBody(request);
        await sendHttpResponse(json(await browser.createClassification(body)), reply);
      },
    },
    {
      kind: 'exact', path: `${API_PREFIX}/classification-rename`, auth: 'required',
      handler: async (request, reply) => {
        const bad = methodAllowed(request, ['POST']);
        if (bad) { await sendHttpResponse(bad, reply); return; }
        const body = await nodeJsonBody(request);
        await sendHttpResponse(json(await browser.renameClassification(body)), reply);
      },
    },
    {
      kind: 'exact', path: `${API_PREFIX}/classification-delete`, auth: 'required',
      handler: async (request, reply) => {
        const bad = methodAllowed(request, ['POST']);
        if (bad) { await sendHttpResponse(bad, reply); return; }
        const body = await nodeJsonBody(request);
        await sendHttpResponse(json(await browser.deleteClassification(body)), reply);
      },
    },
    {
      kind: 'exact', path: `${API_PREFIX}/classification-assign`, auth: 'required',
      handler: async (request, reply) => {
        const bad = methodAllowed(request, ['POST']);
        if (bad) { await sendHttpResponse(bad, reply); return; }
        const body = await nodeJsonBody(request);
        await sendHttpResponse(json(await browser.assignClassification(body)), reply);
      },
    },
    {
      kind: 'exact', path: `${API_PREFIX}/classification-reset`, auth: 'required',
      handler: async (request, reply) => {
        const bad = methodAllowed(request, ['POST']);
        if (bad) { await sendHttpResponse(bad, reply); return; }
        const body = await nodeJsonBody(request);
        await sendHttpResponse(json(await browser.resetClassification(body)), reply);
      },
    },
    {
      kind: 'exact', path: `${API_PREFIX}/move`, auth: 'required',
      handler: async (request, reply) => {
        const bad = methodAllowed(request, ['POST']);
        if (bad) { await sendHttpResponse(bad, reply); return; }
        const body = await nodeJsonBody(request);
        await sendHttpResponse(json(await browser.moveDocument(body.id, body.target)), reply);
      },
    },
    {
      kind: 'exact', path: `${API_PREFIX}/delete`, auth: 'required',
      handler: async (request, reply) => {
        const bad = methodAllowed(request, ['POST']);
        if (bad) { await sendHttpResponse(bad, reply); return; }
        const body = await nodeJsonBody(request);
        await sendHttpResponse(json(await browser.deleteDocument(body.id)), reply);
      },
    },
    {
      kind: 'exact', path: `${API_PREFIX}/preference`, auth: 'required',
      handler: async (request, reply) => {
        const bad = methodAllowed(request, ['POST']);
        if (bad) { await sendHttpResponse(bad, reply); return; }
        const body = await nodeJsonBody(request);
        await sendHttpResponse(json(await browser.setViewPreference(body.view)), reply);
      },
    },
    {
      kind: 'exact', path: `${API_PREFIX}/search`, auth: 'required',
      handler: async (request, reply) => {
        const bad = methodAllowed(request, ['POST']);
        if (bad) { await sendHttpResponse(bad, reply); return; }
        const body = await nodeJsonBody(request);
        await sendHttpResponse(json(await browser.search(body)), reply);
      },
    },
    {
      kind: 'exact', path: `${API_PREFIX}/quality`, auth: 'required',
      resource: async (request) => {
        const bad = methodAllowed(request, ['GET']); if (bad) return bad;
        const refresh = new URL(request.url).searchParams.get('refresh') === '1';
        return json(await browser.qualityOverview({ refresh }));
      },
    },
    {
      kind: 'exact', path: `${API_PREFIX}/quality-risk`, auth: 'required',
      resource: async (request) => {
        const bad = methodAllowed(request, ['GET']); if (bad) return bad;
        const params = new URL(request.url).searchParams;
        return json(await browser.qualityRisk({
          flag: params.get('flag') || '',
          limit: params.has('limit') ? Number(params.get('limit')) : undefined,
          offset: params.has('offset') ? Number(params.get('offset')) : undefined,
        }));
      },
    },
    {
      kind: 'exact', path: `${API_PREFIX}/quality-pending-detail`, auth: 'required',
      resource: async (request) => {
        const bad = methodAllowed(request, ['GET']); if (bad) return bad;
        return json(await browser.qualityPendingDetail(new URL(request.url).searchParams.get('id') || ''));
      },
    },
    {
      kind: 'exact', path: `${API_PREFIX}/quality-preview`, auth: 'required',
      handler: async (request, reply) => {
        const bad = methodAllowed(request, ['POST']); if (bad) { await sendHttpResponse(bad, reply); return; }
        const body = await nodeJsonBody(request);
        await sendHttpResponse(json(await browser.qualityPreview(body)), reply);
      },
    },
    {
      kind: 'exact', path: `${API_PREFIX}/quality-apply`, auth: 'required',
      handler: async (request, reply) => {
        const bad = methodAllowed(request, ['POST']); if (bad) { await sendHttpResponse(bad, reply); return; }
        const body = await nodeJsonBody(request);
        await sendHttpResponse(json(await browser.qualityApply(body)), reply);
      },
    },
    {
      kind: 'exact', path: `${API_PREFIX}/quality-rollback`, auth: 'required',
      handler: async (request, reply) => {
        const bad = methodAllowed(request, ['POST']); if (bad) { await sendHttpResponse(bad, reply); return; }
        const body = await nodeJsonBody(request);
        await sendHttpResponse(json(await browser.qualityRollback(body)), reply);
      },
    },
    {
      kind: 'exact', path: `${API_PREFIX}/quality-pending-all`, auth: 'required',
      handler: async (request, reply) => {
        const bad = methodAllowed(request, ['POST']); if (bad) { await sendHttpResponse(bad, reply); return; }
        const body = await nodeJsonBody(request);
        if (!body || typeof body !== 'object' || Array.isArray(body)) throw Object.assign(new Error('请求必须是 JSON 对象'), { status: 400 });
        await sendHttpResponse(json(await browser.qualityRetryAllPending()), reply);
      },
    },
    {
      kind: 'exact', path: `${API_PREFIX}/quality-status`, auth: 'required',
      resource: async (request) => {
        const bad = methodAllowed(request, ['GET']); if (bad) return bad;
        return json(browser.qualityJobStatus(new URL(request.url).searchParams.get('id') || ''));
      },
    },
    {
      kind: 'exact', path: `${API_PREFIX}/quality-current`, auth: 'required',
      resource: async (request) => {
        const bad = methodAllowed(request, ['GET']); if (bad) return bad;
        return json({ job: browser.currentQualityJob() });
      },
    },
    {
      kind: 'exact', path: `${API_PREFIX}/quality-pending`, auth: 'required',
      handler: async (request, reply) => {
        const bad = methodAllowed(request, ['POST']); if (bad) { await sendHttpResponse(bad, reply); return; }
        const body = await nodeJsonBody(request);
        await sendHttpResponse(json(await browser.resolveQualityPending(body)), reply);
      },
    },
  ];
  const errorResponse = (error) => {
    const status = Number.isInteger(error?.status) ? error.status : 500;
    if (status >= 500) logger?.warn?.(`[workspace-library browser] ${error?.stack || error}`);
    return json({ error: String(error?.message || '服务暂时不可用') }, status);
  };
  const wrapped = routes.map((route) => {
    if (typeof route.resource === 'function') {
      return { ...route, resource: async (request, peer) => {
        try { return await route.resource(request, peer); }
        catch (error) { return errorResponse(error); }
      } };
    }
    return { ...route, handler: async (request, reply) => {
      try { await route.handler(request, reply); }
      catch (error) { await sendHttpResponse(errorResponse(error), reply); }
    } };
  });
  const disposers = wrapped.map((route) => webServer.register(route));
  return () => { for (const dispose of disposers) { try { dispose(); } catch { /* disposed with the app */ } } };
}
