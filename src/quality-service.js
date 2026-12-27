/**
 * Stateful side of the workspace library quality ledger (v2.4.1).
 *
 * This service is the only component that may write documents during a
 * quality operation. Every write is preceded by a byte-for-byte backup under
 * `_review-work/plugin-quality-backup/<operationId>/docs-before/` and can be
 * rolled back. Original source PDFs are never opened for writing.
 */

import fsp from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import {
  RULES, SAFE_RULE_IDS, QUALITY_RULES_VERSION, QUALITY_RECORD_VERSION, LIBRARY_STATE_VERSION,
  scanText, normalizeText, diffNormalized,
} from './library-quality.js';

const AUTO_FIX_FLAGS = ['control_chars', 'zero_width', 'template_pua', 'cjk_char_spacing', 'crlf'];
const REVIEW_FLAGS = ['private_use', 'replacement', 'repeated_cjk', 'angle_markup', 'html_tags'];

const FLAG_GROUPS = [
  { id: 'private_use', label: '公式/符号区私有字符（PUA）', severity: 'review', hint: '多为公式字体编码残留；自动规则不会猜符号，需按字体或原 PDF 核对。' },
  { id: 'repeated_cjk', label: '疑似重复字词', severity: 'review', hint: '可能是叠词、OCR 重复或排版残留；先看上下文，不自动合并。' },
  { id: 'replacement', label: '替换字符（乱码）', severity: 'review', hint: 'U+FFFD 表示抽取时已丢失字符；建议核对原文或重做 OCR。' },
  { id: 'angle_markup', label: '尖括号标记残留', severity: 'review', hint: '可能是未转换的 HTML/模板标记，也可能是有意保留的占位符。' },
  { id: 'html_tags', label: 'HTML 标签残留', severity: 'review', hint: '界面中可能显示源码；是否转换要逐篇判断。' },
  { id: 'cjk_char_spacing', label: '中文之间多余空格', severity: 'notice', hint: '可由“清理中文之间的多余空格”规则处理。' },
  { id: 'template_pua', label: '模板装饰 PUA', severity: 'notice', hint: '确认过的版式字符，可由规范化规则移除。' },
  { id: 'control_chars', label: 'C0/C1 控制字符', severity: 'notice', hint: '不可见控制码，可由规范化规则移除。' },
  { id: 'zero_width', label: '零宽/软连字符', severity: 'notice', hint: '不可见字符，可由规范化规则移除。' },
  { id: 'crlf', label: 'CRLF 换行', severity: 'notice', hint: '可统一为 LF；不删除 Markdown 行尾空格。' },
];

function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}

async function readJson(file, fallback = null) {
  try { return JSON.parse(await fsp.readFile(file, 'utf8')); } catch { return fallback; }
}

async function writeJsonAtomic(file, value, pretty = true) {
  await fsp.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  await fsp.writeFile(tmp, `${JSON.stringify(value, null, pretty ? 2 : 0)}\n`, 'utf8');
  await fsp.rename(tmp, file);
}

async function writeTextAtomic(file, text) {
  await fsp.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  await fsp.writeFile(tmp, text, 'utf8');
  await fsp.rename(tmp, file);
}

function safeId(value) {
  return String(value).replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 48) || 'op';
}

function newOperationId() {
  return `q-${new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14)}-${Math.random().toString(36).slice(2, 7)}`;
}

function docLevel(flags) {
  if (REVIEW_FLAGS.some((flag) => flags[flag])) return 'review';
  if (AUTO_FIX_FLAGS.some((flag) => flags[flag])) return 'notice';
  return 'clean';
}

function decodeUtf8(buffer) {
  try {
    return { text: new TextDecoder('utf-8', { fatal: true }).decode(buffer), valid: true };
  } catch {
    return { text: buffer.toString('utf8'), valid: false };
  }
}

export class QualityService {
  constructor({ workspaceRoot, knowledge, ingest }) {
    this.workspaceRoot = path.resolve(workspaceRoot);
    this.knowledgeRoot = path.join(this.workspaceRoot, 'DSHKnowledge', 'knowledge');
    this.stateDir = path.join(this.workspaceRoot, 'DSHKnowledge', '.workspace-library');
    this.stateFile = path.join(this.stateDir, 'library-state.json');
    this.pendingDir = path.join(this.stateDir, 'quality-pending');
    this.embeddingFile = path.join(this.stateDir, 'embedding-nemotron', 'manifest.json');
    this.cacheFile = path.join(this.stateDir, 'knowledge-browser-cache.json');
    this.backupRoot = path.join(this.workspaceRoot, '_review-work', 'plugin-quality-backup');
    this.knowledge = knowledge;
    this.ingest = ingest;
    this.browser = null;
    this.scanning = null;
    this.operating = null;
    this.job = null;
  }

  // ---- background jobs -------------------------------------------------

  _jobSnapshot(job) {
    if (!job) return null;
    return { ...job, result: job.result ? { ...job.result } : null };
  }

  currentJob() {
    return this._jobSnapshot(this.job);
  }

  jobStatus(id) {
    if (typeof id !== 'string' || id.trim() === '') {
      throw Object.assign(new Error('缺少质量任务 id'), { status: 400 });
    }
    if (!this.job || this.job.id !== id) {
      throw Object.assign(new Error('找不到该质量任务，可能已过期'), { status: 404 });
    }
    return this._jobSnapshot(this.job);
  }

  _startJob(kind, runner, initial = {}) {
    const job = {
      id: newOperationId(),
      kind,
      status: 'running',
      phase: 'preparing',
      progress: 0,
      total: 0,
      processed: 0,
      changedDocuments: 0,
      restoredDocuments: 0,
      operationId: null,
      startedAt: new Date().toISOString(),
      finishedAt: null,
      message: kind === 'apply' ? '正在准备应用规范化…' : '正在准备回滚…',
      error: null,
      warnings: [],
      result: null,
      ...initial,
    };
    this.job = job;
    const report = (patch) => {
      if (this.job !== job || job.status !== 'running') return;
      Object.assign(job, patch);
    };
    const run = (async () => {
      try {
        const result = await runner(report);
        job.result = result;
        job.operationId = result?.operationId ?? job.operationId;
        if (kind === 'apply') job.changedDocuments = Number(result?.changedDocuments ?? job.changedDocuments);
        if (kind === 'rollback') job.restoredDocuments = Number(result?.restoredDocuments ?? job.restoredDocuments);
        if (Array.isArray(result?.warnings)) job.warnings = result.warnings;
        job.status = 'done';
        job.phase = 'done';
        job.progress = 100;
        job.finishedAt = new Date().toISOString();
        job.message = kind === 'apply'
          ? (result?.applied ? `规范化完成：${job.changedDocuments} 篇已写入，索引与缓存已更新` : (result?.message || '没有需要修改的文档'))
          : `回滚完成：已从备份恢复 ${job.restoredDocuments} 篇`;
        return result;
      } catch (error) {
        job.status = 'error';
        job.phase = 'error';
        job.finishedAt = new Date().toISOString();
        job.error = String(error?.message || error);
        job.message = kind === 'apply' ? '规范化未完成' : '回滚未完成';
        throw error;
      } finally {
        if (this.operating === run) this.operating = null;
      }
    })();
    this.operating = run;
    run.catch(() => {});
    return this._jobSnapshot(job);
  }

  startApply({ ruleIds, paths } = {}) {
    if (this.operating || this.scanning) throw Object.assign(new Error('另一项质量操作正在进行，请稍后再试'), { status: 409 });
    const ids = this._ruleIds(ruleIds);
    if (ids.length === 0) throw Object.assign(new Error('请至少选择一条规范化规则'), { status: 400 });
    return this._startJob('apply', (report) => this._apply({ ruleIds: ids, paths, operationId: this.job.id, progress: report }), { operationId: null });
  }

  startRollback({ operationId } = {}) {
    if (this.operating || this.scanning) throw Object.assign(new Error('另一项质量操作正在进行，请稍后再试'), { status: 409 });
    return this._startJob('rollback', (report) => this._rollback({ operationId, progress: report }));
  }

  // ---- state ------------------------------------------------------------

  async readState() {
    const state = await readJson(this.stateFile);
    return state && state.version === LIBRARY_STATE_VERSION ? state : null;
  }

  async badge() {
    const state = await this.readState();
    const pending = await this.pendingList();
    if (!state) {
      return { available: false, pending: pending.length, rulesVersion: QUALITY_RULES_VERSION };
    }
    return {
      available: true,
      generatedAt: state.generatedAt,
      documents: state.totals.documents,
      bytes: state.totals.bytes,
      chars: state.totals.chars,
      puaDocuments: state.totals.puaDocuments || 0,
      reviewDocuments: state.totals.reviewDocuments || 0,
      noticeDocuments: state.totals.noticeDocuments || 0,
      cleanDocuments: state.totals.cleanDocuments || 0,
      checksOk: state.checks.every((check) => check.ok),
      checksFailed: state.checks.filter((check) => !check.ok).length,
      pending: pending.length,
    };
  }

  async pendingList() {
    let names = [];
    try { names = await fsp.readdir(this.pendingDir); } catch { return []; }
    const out = [];
    for (const name of names.filter((item) => item.endsWith('.json')).sort()) {
      const record = await readJson(path.join(this.pendingDir, name));
      if (!record || !record.id) continue;
      out.push({
        id: record.id, createdAt: record.createdAt, source: record.source, collection: record.collection,
        title: record.title, issues: record.issues || [], verdict: 'blocked',
      });
    }
    return out;
  }

  async readPending(id) {
    if (!/^[a-zA-Z0-9_-]+$/.test(String(id))) return null;
    return readJson(path.join(this.pendingDir, `${id}.json`));
  }

  /**
   * Read-only detail for one quality flag: the ledger rows that carry it,
   * their counts and the example snippets already stored by scanText.
   * This never re-reads source PDFs and never exposes full document text.
   */
  async riskDetail(flag, { limit = 40, offset = 0 } = {}) {
    const group = FLAG_GROUPS.find((item) => item.id === flag);
    if (!group) throw Object.assign(new Error('未知的质量分组'), { status: 400 });
    const state = await this.readState();
    if (!state) throw Object.assign(new Error('还没有质量账本，请先重新扫描'), { status: 409 });
    const safeLimit = Number(limit);
    const safeOffset = Number(offset);
    if (!Number.isInteger(safeLimit) || safeLimit < 1 || safeLimit > 100) {
      throw Object.assign(new Error('limit 必须是 1–100 的整数'), { status: 400 });
    }
    if (!Number.isInteger(safeOffset) || safeOffset < 0) {
      throw Object.assign(new Error('offset 必须是非负整数'), { status: 400 });
    }
    const rows = Object.values(state.documents || {})
      .filter((doc) => Number(doc?.counts?.[flag] || 0) > 0)
      .sort((a, b) => Number(b.counts[flag]) - Number(a.counts[flag]) || String(a.rel).localeCompare(String(b.rel), 'zh-CN'));
    const documents = rows.slice(safeOffset, safeOffset + safeLimit).map((doc) => ({
      rel: doc.rel,
      title: doc.title || doc.rel,
      collection: doc.collection || '',
      level: doc.level || 'review',
      count: Number(doc.counts[flag] || 0),
      counts: doc.counts || {},
      flags: doc.flags || {},
      pua: doc.pua || null,
      pageMarkers: doc.pageMarkers || null,
      samples: Array.isArray(doc.samples?.[flag]) ? doc.samples[flag] : [],
    }));
    return {
      flag, label: group.label, hint: group.hint, severity: group.severity,
      generatedAt: state.generatedAt || null,
      total: rows.length, offset: safeOffset, limit: safeLimit,
      documents,
      note: '只展示质量账本中的计数与抽样片段，供定位原文；不是内容对错结论。',
    };
  }

  /**
   * Read-only detail for one blocked import-pending record. The pending file
   * contains only preflight metadata and bounded samples; the raw extracted
   * text was never persisted there.
   */
  async pendingDetail(id) {
    const record = await this.readPending(id);
    if (!record) throw Object.assign(new Error('待审导入记录不存在或已被处理'), { status: 404 });
    const preflight = record.preflight || {};
    const issues = (record.issues || preflight.issues || []).map((issue) => ({
      code: issue.code, severity: issue.severity, title: issue.title,
      detail: issue.detail || '', count: Number(issue.count || 0),
      autoFixable: issue.autoFixable === true,
    }));
    return {
      id: record.id, createdAt: record.createdAt || null, updatedAt: record.updatedAt || null,
      source: record.source || '', collection: record.collection || '',
      title: record.title || '', pages: record.pages ?? preflight.highlights?.pages ?? null,
      extractor: record.extractor || preflight.highlights?.extractor || '',
      verdict: 'blocked', issues,
      highlights: preflight.highlights || null,
      autoFixableRules: Array.isArray(preflight.autoFixableRules) ? preflight.autoFixableRules : [],
      samples: preflight.samples || {},
      counts: preflight.counts || null,
      note: '这里只显示导入预检的计数与有限片段，不提供原文全文；请据原 PDF 决定是否接受风险、重做 OCR 或舍弃。',
    };
  }

  async getOverview({ refresh = false } = {}) {
    let state = await this.readState();
    if (!state || refresh) state = await this.scan();
    return this.presentState(state);
  }

  presentState(state) {
    return {
      ...state,
      pendingList: state.pendingList || [],
      rules: RULES,
      safeRuleIds: SAFE_RULE_IDS,
      flagGroups: FLAG_GROUPS,
      latestAppliedOperation: [...(state.operations || [])].reverse().find((op) => op.status === 'applied') || null,
    };
  }

  // ---- scanning / ledger ------------------------------------------------

  async scan() {
    if (this.scanning) throw Object.assign(new Error('质量账本正在计算，请稍后再试'), { status: 409 });
    this.scanning = this._scan();
    try { return await this.scanning; } finally { this.scanning = null; }
  }

  async _scan() {
    await this.knowledge.refresh({ force: true });
    const previous = await readJson(this.stateFile, {});
    const fallbackReviews = await readJson(path.join(this.stateDir, 'quality-import-reviews.json'), {});
    const embedding = await readJson(this.embeddingFile, { docs: {} });
    const indexed = embedding.docs || {};
    const docs = [...this.knowledge.docs.values()].sort((a, b) => a.rel.localeCompare(b.rel));
    const livePaths = new Set(docs.map((doc) => doc.rel));
    const documents = {};
    const flagStats = {};
    for (const flag of [...REVIEW_FLAGS, ...AUTO_FIX_FLAGS]) flagStats[flag] = { docs: 0, occurrences: 0 };
    let totalBytes = 0;
    let totalChars = 0;
    let totalRawChars = 0;
    let puaDocuments = 0;
    let puaChars = 0;
    let reviewDocuments = 0;
    let noticeDocuments = 0;
    let cleanDocuments = 0;
    const collectionMap = new Map();
    let missingIndex = 0;
    let indexChunks = 0;
    let staleContentCount = 0;
    const indexedDocsCount = Object.keys(indexed).filter((rel) => livePaths.has(rel)).length;
    for (const doc of docs) {
      const abs = path.join(this.knowledgeRoot, ...doc.rel.split('/'));
      let buffer;
      try { buffer = await fsp.readFile(abs); } catch { continue; }
      const decoded = decodeUtf8(buffer);
      const text = decoded.text;
      const normalized = text.normalize('NFKC');
      const metrics = scanText(text);
      const chars = normalized.length;
      const bytes = buffer.length;
      totalBytes += bytes;
      totalChars += chars;
      totalRawChars += text.length;
      const hasIndex = Object.prototype.hasOwnProperty.call(indexed, doc.rel);
      if (!hasIndex) missingIndex += 1;
      if (hasIndex && indexed[doc.rel]?.sha256 !== sha256(doc.raw)) staleContentCount += 1;
      const chunks = Number(indexed[doc.rel]?.chunks || 0);
      if (hasIndex) indexChunks += chunks;
      const level = docLevel(metrics.flags);
      if (level === 'review') reviewDocuments += 1;
      else if (level === 'notice') noticeDocuments += 1;
      else cleanDocuments += 1;
      if (metrics.counts.private_use > 0) {
        puaDocuments += 1;
        puaChars += metrics.counts.private_use;
      }
      for (const [flag, info] of Object.entries(flagStats)) {
        if (metrics.counts[flag] > 0) {
          info.docs += 1;
          info.occurrences += metrics.counts[flag];
        }
      }
      const collection = doc.collection;
      if (!collectionMap.has(collection)) collectionMap.set(collection, { name: collection, documents: 0, bytes: 0, chars: 0 });
      const c = collectionMap.get(collection);
      c.documents += 1; c.bytes += bytes; c.chars += chars;
      documents[doc.rel] = {
        rel: doc.rel,
        title: doc.title || doc.rel,
        collection,
        bytes,
        chars,
        rawChars: text.length,
        validUtf8: decoded.valid,
        sha256: sha256(buffer),
        indexed: hasIndex,
        chunks: Number.isFinite(chunks) ? chunks : 0,
        flags: metrics.flags,
        counts: metrics.counts,
        pua: { total: metrics.pua.total, codepoints: metrics.pua.codepoints.slice(0, 6), more: metrics.pua.more },
        level,
        pageMarkers: metrics.pageMarkers,
        samples: metrics.samples,
      };
    }
    const cache = await readJson(this.cacheFile, null);
    let cacheMeta = null;
    if (cache) {
      let cacheBytes = null;
      try { cacheBytes = (await fsp.stat(this.cacheFile)).size; } catch { /* optional */ }
      cacheMeta = {
        generatedAt: cache.generatedAt || null,
        fileBytes: cacheBytes,
        totals: cache.totals || null,
        index: cache.index || null,
        indexedDocuments: cache.index?.indexedDocuments ?? null,
        indexedChunks: cache.index?.indexedChunks ?? null,
        updatedAt: cache.index?.updatedAt || null,
      };
    }
    const staleDocs = Object.keys(indexed).filter((rel) => !livePaths.has(rel));
    const checks = [
      { id: 'documents', label: '文档数', ok: Boolean(cache && Number(cache.totals?.documents) === docs.length), expected: docs.length, actual: cache?.totals?.documents ?? null },
      { id: 'bytes', label: 'Markdown 字节数', ok: Boolean(cache && Number(cache.totals?.bytes) === totalBytes), expected: totalBytes, actual: cache?.totals?.bytes ?? null },
      { id: 'chars', label: '正文字符数（NFKC）', ok: Boolean(cache && Number(cache.totals?.chars) === totalChars), expected: totalChars, actual: cache?.totals?.chars ?? null },
      { id: 'indexed', label: '已索引文档数', ok: Boolean(cache && Number(cache.totals?.indexed) === indexedDocsCount && Number(cache.index?.indexedDocuments) === indexedDocsCount), expected: indexedDocsCount, actual: cache ? `${cache.totals?.indexed ?? '—'} / ${cache.index?.indexedDocuments ?? '—'}` : null },
      { id: 'indexChunks', label: '索引块总数', ok: Boolean(cache && Number(cache.index?.indexedChunks) === indexChunks), expected: indexChunks, actual: cache?.index?.indexedChunks ?? null },
      { id: 'indexMissing', label: '缺失索引文档', ok: Boolean(cache && Number(cache.totals?.indexMissing) === missingIndex && Number(cache.index?.missingCurrentDocuments) === missingIndex), expected: missingIndex, actual: cache ? `${cache.totals?.indexMissing ?? '—'} / ${cache.index?.missingCurrentDocuments ?? '—'}` : null },
      { id: 'staleIndex', label: '索引中的陈旧文档', ok: Boolean(cache && Number(cache.index?.staleIndexDocuments) === staleDocs.length), expected: staleDocs.length, actual: cache?.index?.staleIndexDocuments ?? null },
      // A stale vector is never healthy merely because the cache agrees with
      // the ledger: both would be computed from the same outdated embedding
      // manifest after an interrupted or failed re-embed. Require zero stale
      // documents from BOTH the independent ledger check and the cache.
      { id: 'indexFresh', label: '索引正文摘要过期文档', ok: Boolean(cache && staleContentCount === 0 && Number(cache.index?.staleContentDocuments) === 0), expected: 0, actual: staleContentCount },
    ];
    const generatedAt = new Date().toISOString();
    const state = {
      version: LIBRARY_STATE_VERSION,
      rulesVersion: QUALITY_RULES_VERSION,
      generatedAt,
      workspaceRoot: this.workspaceRoot,
      knowledgeRoot: this.knowledgeRoot,
      totals: {
        documents: docs.length,
        bytes: totalBytes,
        chars: totalChars,
        rawChars: totalRawChars,
        collections: collectionMap.size,
        indexedDocuments: indexedDocsCount,
        indexChunks,
        missingIndex,
        staleIndexDocuments: staleDocs.length,
        staleContentDocuments: staleContentCount,
        puaDocuments,
        puaChars,
        reviewDocuments,
        noticeDocuments,
        cleanDocuments,
        flagDocs: Object.fromEntries(Object.entries(flagStats).map(([flag, info]) => [flag, info.docs])),
        flagOccurrences: Object.fromEntries(Object.entries(flagStats).map(([flag, info]) => [flag, info.occurrences])),
      },
      embedding: {
        model: embedding.model || null,
        provider: embedding.provider || null,
        updatedAt: embedding.updatedAt || null,
        documents: indexedDocsCount,
        chunks: indexChunks,
        staleDocuments: staleDocs.length,
        staleContentDocuments: staleContentCount,
      },
      cache: cacheMeta,
      checks,
      collections: [...collectionMap.values()].sort((a, b) => b.documents - a.documents || a.name.localeCompare(b.name)),
      documents,
      issueGroups: FLAG_GROUPS.map((group) => {
        const info = flagStats[group.id] || { docs: 0, occurrences: 0 };
        return { ...group, documents: info.docs, occurrences: info.occurrences };
      }),
      operations: Array.isArray(previous.operations) ? previous.operations : [],
      importReviews: { ...(fallbackReviews && typeof fallbackReviews === 'object' ? fallbackReviews : {}), ...(previous.importReviews && typeof previous.importReviews === 'object' ? previous.importReviews : {}) },
      pendingList: await this.pendingList(),
    };
    await writeJsonAtomic(this.stateFile, state);
    return state;
  }

  // ---- preview / apply / rollback --------------------------------------

  _resolveDocs(paths) {
    const all = [...this.knowledge.docs.values()];
    if (paths === undefined || paths === null) return all;
    if (!Array.isArray(paths)) throw Object.assign(new Error('paths 必须是文档路径数组'), { status: 400 });
    const out = [];
    for (const input of paths) {
      const rel = String(input || '').replace(/\\/g, '/');
      const doc = this.knowledge.docs.get(rel);
      if (!doc) throw Object.assign(new Error(`文档不存在：${input}`), { status: 404 });
      out.push(doc);
    }
    return out;
  }

  _ruleIds(value) {
    const ids = value === undefined || value === null ? [...SAFE_RULE_IDS] : value;
    if (!Array.isArray(ids) || ids.some((id) => !SAFE_RULE_IDS.includes(id))) {
      throw Object.assign(new Error('规则列表包含未支持或不安全的规则'), { status: 400 });
    }
    return ids;
  }

  async preview({ ruleIds, paths, includeDiff = false, diffLimit = 25 } = {}) {
    const ids = this._ruleIds(ruleIds);
    if (ids.length === 0) throw Object.assign(new Error('请至少选择一条规范化规则'), { status: 400 });
    await this.knowledge.refresh({ force: true });
    const docs = this._resolveDocs(paths).sort((a, b) => a.rel.localeCompare(b.rel));
    const changed = [];
    let totalChanges = 0;
    const countsByRule = Object.fromEntries(ids.map((id) => [id, 0]));
    let truncated = false;
    for (const doc of docs) {
      let buffer;
      try { buffer = await fsp.readFile(path.join(this.knowledgeRoot, ...doc.rel.split('/'))); } catch { continue; }
      const { text } = decodeUtf8(buffer);
      const result = normalizeText(text, ids);
      if (!result.changed) continue;
      totalChanges += result.totalChanges;
      for (const item of result.applied) countsByRule[item.id] += item.count;
      const includeThis = includeDiff && changed.length < diffLimit;
      const row = {
        rel: doc.rel, title: doc.title || doc.rel, collection: doc.collection,
        bytesBefore: buffer.length, bytesAfter: Buffer.byteLength(result.text, 'utf8'),
        charsBefore: text.length, charsAfter: result.text.length,
        totalChanges: result.totalChanges,
        applied: result.applied.filter((item) => item.count > 0),
      };
      if (includeThis) row.diff = diffNormalized(text, result.text, 80);
      changed.push(row);
    }
    const summarized = changed.slice(0, 200).map((row) => {
      const { diff, ...rest } = row;
      return includeDiff && diff ? { ...rest, diff } : rest;
    });
    if (changed.length > 200) truncated = true;
    return {
      ruleIds: ids, rulesVersion: QUALITY_RULES_VERSION,
      scannedDocuments: docs.length, changedDocuments: changed.length, totalChanges,
      countsByRule: Object.fromEntries(Object.entries(countsByRule).filter(([, value]) => value > 0)),
      documents: summarized, truncated,
    };
  }

  async apply({ ruleIds, paths, operationId } = {}) {
    if (this.operating || this.scanning) throw Object.assign(new Error('另一项质量操作正在进行，请稍后再试'), { status: 409 });
    this.operating = this._apply({ ruleIds, paths, operationId });
    try { return await this.operating; } finally { this.operating = null; }
  }

  async _apply({ ruleIds, paths, operationId, progress } = {}) {
    const report = typeof progress === 'function' ? progress : () => {};
    const ids = this._ruleIds(ruleIds);
    if (ids.length === 0) throw Object.assign(new Error('请至少选择一条规范化规则'), { status: 400 });
    report({ phase: 'preparing', progress: 1, message: '正在读取并检查待规范化的文档…' });
    await this.knowledge.refresh({ force: true });
    const docs = this._resolveDocs(paths).sort((a, b) => a.rel.localeCompare(b.rel));
    const id = operationId ? safeId(operationId) : newOperationId();
    const startedAt = new Date().toISOString();
    const backupDir = path.join(this.backupRoot, id);
    const beforeDir = path.join(backupDir, 'docs-before');
    const afterDir = path.join(backupDir, 'docs-after');
    const planned = [];
    for (const doc of docs) {
      let buffer;
      try { buffer = await fsp.readFile(path.join(this.knowledgeRoot, ...doc.rel.split('/'))); } catch { continue; }
      const { text } = decodeUtf8(buffer);
      const result = normalizeText(text, ids);
      if (!result.changed) continue;
      planned.push({ doc, rel: doc.rel, beforeText: text, afterText: result.text, beforeBuffer: buffer, beforeSha: sha256(buffer), afterSha: sha256(Buffer.from(result.text, 'utf8')), applied: result.applied.filter((item) => item.count > 0) });
    }
    if (planned.length === 0) {
      return { applied: false, operationId: null, changedDocuments: 0, message: '按当前规则没有需要修改的文档。' };
    }
    report({ phase: 'backing_up', progress: 3, total: planned.length, processed: 0, changedDocuments: planned.length, message: `正在备份 ${planned.length} 篇文档…` });
    const operation = {
      id, status: 'applying', startedAt, ruleIds: ids, rulesVersion: QUALITY_RULES_VERSION,
      changedDocuments: planned.length, files: [],
    };
    // 1) full backups first, verified against the bytes we are about to replace.
    await fsp.mkdir(beforeDir, { recursive: true });
    await fsp.mkdir(afterDir, { recursive: true });
    for (let i = 0; i < planned.length; i += 1) {
      const item = planned[i];
      const beforePath = path.join(beforeDir, ...item.rel.split('/'));
      const afterPath = path.join(afterDir, ...item.rel.split('/'));
      await fsp.mkdir(path.dirname(beforePath), { recursive: true });
      await fsp.mkdir(path.dirname(afterPath), { recursive: true });
      await fsp.writeFile(beforePath, item.beforeBuffer);
      await fsp.writeFile(afterPath, item.afterText, 'utf8');
      const verify = await fsp.readFile(beforePath);
      if (sha256(verify) !== item.beforeSha) throw Object.assign(new Error(`备份校验失败：${item.rel}`), { status: 500 });
      report({ phase: 'backing_up', progress: 3 + 12 * ((i + 1) / planned.length), processed: i + 1, message: `正在备份 ${i + 1}/${planned.length}：${item.rel}` });
    }
    const operationPath = path.join(backupDir, 'operation.json');
    await writeJsonAtomic(operationPath, operation);
    // 2) write changed documents atomically.
    try {
      for (let i = 0; i < planned.length; i += 1) {
        const item = planned[i];
        const target = path.join(this.knowledgeRoot, ...item.rel.split('/'));
        await writeTextAtomic(target, item.afterText);
        const written = await fsp.readFile(target);
        if (sha256(written) !== item.afterSha) throw new Error(`写入后校验失败：${item.rel}`);
        this.knowledge.invalidate(item.rel);
        operation.files.push({
          rel: item.rel, beforeSha256: item.beforeSha, afterSha256: item.afterSha,
          bytesBefore: item.beforeBuffer.length, bytesAfter: Buffer.byteLength(item.afterText, 'utf8'),
          charsBefore: item.beforeText.length, charsAfter: item.afterText.length,
          applied: item.applied,
        });
        // Persist the growing list while writing so an interrupted process
        // still leaves enough evidence for a safe recovery / rollback.
        await writeJsonAtomic(operationPath, operation);
        report({ phase: 'writing', progress: 15 + 55 * ((i + 1) / planned.length), processed: i + 1, message: `正在写入 ${i + 1}/${planned.length}：${item.rel}` });
      }
    } catch (error) {
      // Best-effort automatic restore of whatever was already replaced.
      for (const file of operation.files) {
        const before = await fsp.readFile(path.join(beforeDir, ...file.rel.split('/')));
        await writeTextAtomic(path.join(this.knowledgeRoot, ...file.rel.split('/')), before.toString('utf8'));
        this.knowledge.invalidate(file.rel);
      }
      await this.knowledge.refresh({ force: true });
      operation.status = 'failed';
      operation.error = String(error?.message || error);
      await writeJsonAtomic(operationPath, operation).catch(() => {});
      throw Object.assign(new Error(`规范化写入失败，已尝试恢复：${error.message}`), { status: 500 });
    }
    await this.knowledge.refresh({ force: true });
    report({ phase: 'embedding', progress: 72, message: '文档已写入，正在更新本地语义索引…' });
    // 3) only the changed documents need fresh vectors. embed() skips unchanged
    // digests, so calling it per affected collection is safe.
    let embeddingResult = null;
    const warnings = [];
    const collections = [...new Set(planned.map((item) => item.doc.collection))];
    if (this.ingest?.embedding && typeof this.ingest.embedding.embed === 'function') {
      embeddingResult = { collections: [] };
      for (let i = 0; i < collections.length; i += 1) {
        const collection = collections[i];
        report({ phase: 'embedding', progress: 72 + 16 * (i / collections.length), message: `正在更新语义索引：${collection}（${i + 1}/${collections.length}）…` });
        try {
          const result = await this.ingest.embedding.embed({ collection, limit: 5000 });
          embeddingResult.collections.push({ collection, ...result });
        } catch (error) {
          warnings.push(`语义索引更新（${collection}）失败：${String(error?.message || error)}`);
        }
      }
      report({ phase: 'embedding', progress: 88, message: '语义索引更新阶段结束，正在重建浏览缓存…' });
    }
    // 4) rebuild cache + ledger.
    report({ phase: 'cache', progress: 90, message: '正在重建知识库浏览缓存…' });
    let cacheResult = null;
    try {
      if (this.browser && typeof this.browser.ensureCache === 'function') cacheResult = await this.browser.ensureCache(true);
      else {
        const { buildBrowserCache } = await import('../scripts/build-knowledge-browser-cache.mjs');
        cacheResult = await buildBrowserCache(this.workspaceRoot);
        await writeTextAtomic(this.cacheFile, `${JSON.stringify(cacheResult)}\n`);
      }
    } catch (error) {
      operation.cacheError = error.message;
    }
    if (operation.embeddingError) warnings.push(operation.embeddingError);
    if (operation.cacheError) warnings.push(`浏览缓存重建失败：${operation.cacheError}`);
    const appliedAt = new Date().toISOString();
    operation.status = 'applied';
    operation.appliedAt = appliedAt;
    operation.embedding = embeddingResult ? {
      collections: embeddingResult.collections.map((item) => ({
        collection: item.collection, documents_embedded: item.documents_embedded, chunks_embedded: item.chunks_embedded, total_documents: item.total_documents, total_chunks: item.total_chunks,
      })),
      ...(warnings.length ? { warnings } : {}),
    } : null;
    operation.cache = cacheResult ? { generatedAt: cacheResult.generatedAt, totals: cacheResult.totals, index: cacheResult.index } : null;
    await writeJsonAtomic(operationPath, operation);
    report({ phase: 'scanning', progress: 96, message: '正在重新扫描质量账本与一致性检查…' });
    let state;
    try { state = await this.scan(); } catch (error) { state = await this.readState(); operation.ledgerError = error.message; }
    if (state) {
      state.operations = [...(state.operations || []).filter((entry) => entry.id !== operation.id), operation];
      await writeJsonAtomic(this.stateFile, state);
    }
    return {
      applied: true, operationId: id, changedDocuments: planned.length,
      files: operation.files, embedding: operation.embedding, operation, warnings,
      overview: state ? await this.presentState(state) : null,
    };
  }

  async rollback({ operationId } = {}) {
    if (this.operating || this.scanning) throw Object.assign(new Error('另一项质量操作正在进行，请稍后再试'), { status: 409 });
    this.operating = this._rollback({ operationId });
    try { return await this.operating; } finally { this.operating = null; }
  }

  async _rollback({ operationId, progress } = {}) {
    const report = typeof progress === 'function' ? progress : () => {};
    report({ phase: 'preparing', progress: 1, message: '正在检查回滚备份…' });
    const state = await this.readState();
    if (!state) throw Object.assign(new Error('尚未生成质量账本，无法回滚'), { status: 409 });
    const operations = state.operations || [];
    const latest = [...operations].reverse().find((op) => op.status === 'applied');
    if (!latest) throw Object.assign(new Error('没有可回滚的规范化操作'), { status: 409 });
    if (operationId && operationId !== latest.id) throw Object.assign(new Error('只能回滚最近一次已应用的规范化；请按倒序回滚'), { status: 409 });
    await this.knowledge.refresh({ force: true });
    const backupDir = path.join(this.backupRoot, latest.id);
    const beforeDir = path.join(backupDir, 'docs-before');
    const files = Array.isArray(latest.files) ? latest.files : [];
    if (files.length === 0) throw Object.assign(new Error('回滚备份记录为空'), { status: 409 });
    for (const file of files) {
      const target = path.join(this.knowledgeRoot, ...file.rel.split('/'));
      let current;
      try { current = await fsp.readFile(target); } catch { throw Object.assign(new Error(`回滚目标已不存在：${file.rel}`), { status: 409 }); }
      // Accept a file that already matches docs-before as well: this makes a
      // rollback interrupted halfway safe to retry without overwriting manual
      // edits or any third state.
      if (sha256(current) !== file.afterSha256 && sha256(current) !== file.beforeSha256) {
        throw Object.assign(new Error(`文档在规范化之后又被修改，不能自动回滚：${file.rel}`), { status: 409 });
      }
      const backup = await fsp.readFile(path.join(beforeDir, ...file.rel.split('/')));
      if (sha256(backup) !== file.beforeSha256) throw Object.assign(new Error(`回滚备份校验失败：${file.rel}`), { status: 409 });
    }
    report({ phase: 'restoring', progress: 10, total: files.length, processed: 0, message: `正在恢复 ${files.length} 篇文档…` });
    const restored = [];
    for (let i = 0; i < files.length; i += 1) {
      const file = files[i];
      const target = path.join(this.knowledgeRoot, ...file.rel.split('/'));
      const backup = await fsp.readFile(path.join(beforeDir, ...file.rel.split('/')));
      await writeTextAtomic(target, backup.toString('utf8'));
      const written = await fsp.readFile(target);
      if (sha256(written) !== file.beforeSha256) throw Object.assign(new Error(`回滚写入校验失败：${file.rel}`), { status: 500 });
      this.knowledge.invalidate(file.rel);
      restored.push(file.rel);
      report({ phase: 'restoring', progress: 10 + 55 * ((i + 1) / files.length), processed: i + 1, message: `正在恢复 ${i + 1}/${files.length}：${file.rel}` });
    }
    await this.knowledge.refresh({ force: true });
    let embeddingResult = null;
    const warnings = [];
    if (this.ingest?.embedding && typeof this.ingest.embedding.embed === 'function') {
      const cols = [...new Set(files.map((file) => this.knowledge.docs.get(file.rel)?.collection).filter(Boolean))];
      embeddingResult = [];
      for (let i = 0; i < cols.length; i += 1) {
        const collection = cols[i];
        report({ phase: 'embedding', progress: 70 + 18 * (i / cols.length), message: `正在更新语义索引：${collection}（${i + 1}/${cols.length}）…` });
        try {
          embeddingResult.push({ collection, ...(await this.ingest.embedding.embed({ collection, limit: 5000 })) });
        } catch (error) {
          warnings.push(`语义索引更新（${collection}）失败：${String(error?.message || error)}`);
        }
      }
    }
    report({ phase: 'cache', progress: 90, message: '正在重建知识库浏览缓存…' });
    let cacheResult = null;
    try {
      if (this.browser && typeof this.browser.ensureCache === 'function') cacheResult = await this.browser.ensureCache(true);
      else {
        const { buildBrowserCache } = await import('../scripts/build-knowledge-browser-cache.mjs');
        cacheResult = await buildBrowserCache(this.workspaceRoot);
        await writeTextAtomic(this.cacheFile, `${JSON.stringify(cacheResult)}\n`);
      }
    } catch (error) { /* reported below by ledger checks */ }
    const rolledAt = new Date().toISOString();
    const rolled = { ...latest, status: 'rolled_back', rolledBackAt: rolledAt, rollbackEmbedding: embeddingResult ? embeddingResult.map((item) => ({ collection: item.collection, documents_embedded: item.documents_embedded, chunks_embedded: item.chunks_embedded })) : null };
    if (warnings.length) rolled.warnings = warnings;
    report({ phase: 'scanning', progress: 96, message: '正在重新扫描质量账本与一致性检查…' });
    let fresh;
    try { fresh = await this.scan(); } catch { fresh = await this.readState(); }
    if (fresh) {
      fresh.operations = [...(fresh.operations || []).map((op) => (op.id === latest.id ? rolled : op))];
      await writeJsonAtomic(this.stateFile, fresh);
    }
    return { rolledBack: true, operationId: latest.id, restoredDocuments: restored.length, files: restored, warnings, overview: fresh ? await this.presentState(fresh) : null };
  }

  // ---- import preflight records ----------------------------------------

  async recordImport(rel, preflight, meta = {}) {
    const state = (await this.readState()) || { operations: [], importReviews: {} };
    const record = {
      rel, at: new Date().toISOString(),
      verdict: preflight.verdict,
      acceptedRisk: meta.acceptedRisk === true,
      issues: (preflight.issues || []).map((issue) => ({ code: issue.code, severity: issue.severity, title: issue.title, count: issue.count || 0 })),
      cleaned: meta.cleaned || [],
      source: meta.source || null,
    };
    const reviews = { ...(state.importReviews || {}), [rel]: record };
    if (state.documents) state.importReviews = reviews;
    // If a ledger exists, persist the import review without rescanning. The
    // document's level is refreshed by the next scan; the review is immediate.
    if (state.documents) await writeJsonAtomic(this.stateFile, state);
    else {
      const file = path.join(this.stateDir, 'quality-import-reviews.json');
      const existing = (await readJson(file)) || {};
      await writeJsonAtomic(file, { ...existing, [rel]: record });
    }
  }

  async pendingSummary() {
    return this.pendingList();
  }
}

export { FLAG_GROUPS };
