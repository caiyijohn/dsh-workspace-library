/** Incremental local chunk embeddings and hybrid (BM25 + vector) retrieval. */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { expandQuery, textLanguage } from './query-expansion.js';
import { chunkMarkdown, chunkingProfile, manifestChunking, sameChunking } from './chunking.js';
import { evidenceConflicts } from './knowledge-quality.js';

// Kept as a named export for callers and tests that imported the chunker here.
export { chunkMarkdown } from './chunking.js';

export const QUERY_INSTRUCTION = 'Instruct: Given a web search query, retrieve relevant passages that answer the query\nQuery: ';

function fail(message) { throw new Error(message); }

function sha256(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function atomicJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, JSON.stringify(value), 'utf8');
  fs.renameSync(tmp, file);
}

const IMPORT_META_PREFIXES = [
  '> 本文件由 dsh-workspace-library',
  // KnowledgeLibrary normalizes full-width punctuation (NFKC), so match the
  // stable label prefixes without depending on the colon/parenthesis form.
  '> - 原始路径',
  '> - 知识集合',
  '> - 原始文件 SHA-256',
  '> - 抽取器',
  '> - 导入时间',
  '> - 作者',
  '> - 提取提示',
];

function stripImportMetadata(text) {
  // Imported Markdown starts with provenance blockquotes. They are useful in
  // the document itself, but showing a result whose snippet consists only of
  // our own import metadata hides the evidence the user searched for.
  return String(text).split(/\r?\n/)
    .filter((line) => !IMPORT_META_PREFIXES.some((prefix) => line.startsWith(prefix)))
    .join('\n');
}

function makeSnippet(text, contextChars = 360) {
  const visible = stripImportMetadata(text);
  const oneLine = visible.replace(/\s+/g, ' ').trim();
  return oneLine.length <= contextChars ? oneLine : `${oneLine.slice(0, contextChars)}…`;
}

function reciprocalRank(rank) {
  return rank === null || rank === undefined ? 0 : 1 / (60 + rank);
}

/**
 * Keep the strongest fused candidates while guaranteeing a reasonable share
 * for each major script cohort. A Chinese query can otherwise fill every
 * reranker slot with Chinese documents because BM25 and the vector model both
 * favour the query's own language.
 */
export function selectBalancedShortlist(combined, count, minimumShare = 0.5) {
  if (!Array.isArray(combined) || combined.length <= count || count < 2) return combined.slice(0, count);
  const zh = combined.filter((item) => textLanguage(item.title ?? item.path) === 'zh');
  const en = combined.filter((item) => textLanguage(item.title ?? item.path) === 'en');
  if (zh.length < 2 || en.length < 2) return combined.slice(0, count);
  const quota = Math.min(Math.floor(count * minimumShare), Math.floor(count / 2));
  if (quota < 1) return combined.slice(0, count);
  const picked = new Set();
  for (const group of [zh, en]) {
    for (const item of group.slice(0, quota)) picked.add(item);
  }
  for (const item of combined) {
    if (picked.size >= count) break;
    picked.add(item);
  }
  return combined.filter((item) => picked.has(item)).slice(0, count);
}

export class EmbeddingIndex {
  /**
   * @param knowledge KnowledgeLibrary instance
   * @param options.dir sidecar directory for manifest/chunks/vectors
   * @param options.embedTexts async (items: {id,text}[]) => Buffer of float32 LE vectors
   */
  constructor(knowledge, options) {
    this.knowledge = knowledge;
    this.dir = path.resolve(options.dir);
    this.embedTexts = options.embedTexts;
    this.modelId = options.modelId ?? 'Qwen3-Embedding-0.6B-ONNX';
    this.dim = options.dim ?? 1024;
    this.maxLength = options.maxLength ?? 768;
    this.maxChars = options.maxChars ?? 900;
    this.overlap = options.overlap ?? 120;
    // CPU and DirectML produce close but not interchangeable vectors. Record
    // the backend in the sidecar and never mix vector spaces.
    this.provider = options.provider ?? 'cpu';
    this.formatQuery = options.formatQuery ?? ((query) => QUERY_INSTRUCTION + query);
    this.rerank = options.rerank ?? null;
    this.rerankCandidates = options.rerankCandidates ?? 50;
    // The cross-encoder logit is the primary score; this small RRF prior
    // keeps candidates that were strong in both retrieval arms from being
    // pushed below a narrowly higher neural score. This is a fixed fusion
    // score, not a calibrated probability.
    this.rerankRrfWeight = options.rerankRrfWeight ?? 30;
    if (!Number.isFinite(this.rerankRrfWeight) || this.rerankRrfWeight < 0 || this.rerankRrfWeight > 1000) {
      fail('rerankRrfWeight 必须是 0–1000 的数字');
    }
    // P0 same-document supporting evidence. The primary result and its
    // immediate neighbours stay untouched; these are additional, separately
    // verifiable chunks for the highest-ranked documents only. They never
    // participate in document ranking.
    this.supportingEvidenceWindows = options.supportingEvidenceWindows ?? 2;
    this.supportingEvidenceScope = options.supportingEvidenceScope ?? 3;
    if (!Number.isInteger(this.supportingEvidenceWindows) || this.supportingEvidenceWindows < 0 || this.supportingEvidenceWindows > 3) {
      fail('supportingEvidenceWindows 必须是 0–3 的整数');
    }
    if (!Number.isInteger(this.supportingEvidenceScope) || this.supportingEvidenceScope < 1 || this.supportingEvidenceScope > 10) {
      fail('supportingEvidenceScope 必须是 1–10 的整数');
    }
    this.vectorsFile = path.join(this.dir, 'vectors.f32');
    this.manifestFile = path.join(this.dir, 'manifest.json');
    this.chunksFile = path.join(this.dir, 'chunks.json');
  }

  _chunkingProfile() {
    return chunkingProfile({ maxChars: this.maxChars, overlap: this.overlap });
  }

  _manifest() {
    try {
      const value = JSON.parse(fs.readFileSync(this.manifestFile, 'utf8'));
      if (value && value.version === 1 && Number.isInteger(value.nextOffset)) return value;
    } catch (error) {
      if (error?.code !== 'ENOENT') {
        // A corrupt sidecar must not block lexical search. Re-indexing repairs it.
      }
    }
    return {
      version: 1,
      model: { id: this.modelId, dim: this.dim, maxLength: this.maxLength },
      provider: this.provider,
      nextOffset: 0,
      docs: {},
      updatedAt: null,
    };
  }

  _chunks() {
    try {
      const value = JSON.parse(fs.readFileSync(this.chunksFile, 'utf8'));
      if (Array.isArray(value)) return value;
    } catch { /* absent or damaged: treat as empty */ }
    return [];
  }

  _checkManifest(manifest) {
    if (manifest.model?.dim !== this.dim) {
      fail(`向量索引维度 ${manifest.model?.dim} 与当前模型 ${this.dim} 不一致；请 force 重建`);
    }
  }

  _compactVectors(chunks) {
    // Replacing or deleting an embedded document leaves its old vector slots
    // unused. Copy only the vectors still referenced by chunks, rewrite their
    // offsets densely, then atomically replace vectors.f32.
    const width = this.dim * 4;
    const source = fs.existsSync(this.vectorsFile) ? fs.readFileSync(this.vectorsFile) : Buffer.alloc(0);
    const capacity = Math.floor(source.length / width);
    const target = Buffer.allocUnsafe(chunks.length * width);
    for (let index = 0; index < chunks.length; index++) {
      const chunk = chunks[index];
      if (!Number.isInteger(chunk.offset) || chunk.offset < 0 || chunk.offset >= capacity) {
        fail(`向量文件缺少第 ${index} 个有效块的向量，无法压缩；请 force 重建索引`);
      }
      source.copy(target, index * width, chunk.offset * width, (chunk.offset + 1) * width);
      chunk.offset = index;
    }
    const tmp = `${this.vectorsFile}.tmp-${process.pid}-${Date.now()}`;
    try {
      fs.mkdirSync(this.dir, { recursive: true });
      fs.writeFileSync(tmp, target);
      fs.renameSync(tmp, this.vectorsFile);
    } catch (error) {
      try { fs.rmSync(tmp, { force: true }); } catch { /* best-effort */ }
      throw error;
    }
  }

  status() {
    const manifest = this._manifest();
    const chunks = this._chunks();
    let vectorBytes = 0;
    try { vectorBytes = fs.statSync(this.vectorsFile).size; } catch { /* no vectors yet */ }
    return {
      dir: this.dir,
      model: manifest.model,
      provider: this.provider,
      indexed_provider: manifest.provider ?? 'cpu',
      documents: Object.keys(manifest.docs ?? {}).length,
      chunks: chunks.length,
      vector_bytes: vectorBytes,
      updated_at: manifest.updatedAt,
      ready: chunks.length > 0
        && manifest.nextOffset === chunks.length
        && vectorBytes === chunks.length * this.dim * 4,
    };
  }

  async embed(options = {}) {
    await this.knowledge.refresh();
    const collection = typeof options.collection === 'string' ? options.collection.trim().toLowerCase() : '';
    const force = options.force === true;
    let limit = 500;
    if (options.limit !== undefined) {
      if (!Number.isInteger(options.limit) || options.limit < 1 || options.limit > 5000) fail('limit 必须是 1–5000 的整数');
      limit = options.limit;
    }
    const liveDocs = [...this.knowledge.docs.values()];
    const livePaths = new Set(liveDocs.map((doc) => doc.rel));
    let docs = liveDocs.filter((doc) => collection === '' || doc.collectionLower === collection);
    if (typeof options.path === 'string' && options.path.trim() !== '') {
      const { rel } = this.knowledge.resolveExisting(options.path);
      docs = docs.filter((doc) => doc.rel === rel);
      if (docs.length === 0) fail('path 不在指定的 collection 范围内，或其文档不存在');
    }
    docs.sort((a, b) => a.rel.localeCompare(b.rel));
    let manifest = this._manifest();
    this._checkManifest(manifest);
    let chunks = this._chunks();
    let pruned = false;
    if ((manifest.provider ?? 'cpu') !== this.provider) {
      // A model with the same dimensions can still have a different numeric
      // space under another backend. Old vectors are unusable here; start a
      // new-generation index atomically before asking the worker for vectors.
      manifest = {
        version: 1,
        model: { id: this.modelId, dim: this.dim, maxLength: this.maxLength },
        provider: this.provider,
        nextOffset: 0,
        docs: {},
        updatedAt: null,
      };
      chunks = [];
      fs.mkdirSync(this.dir, { recursive: true });
      fs.writeFileSync(this.vectorsFile, Buffer.alloc(0));
      atomicJson(this.chunksFile, chunks);
      atomicJson(this.manifestFile, manifest);
    }
    for (const docPath of Object.keys(manifest.docs)) {
      if (!livePaths.has(docPath)) { delete manifest.docs[docPath]; pruned = true; }
    }
    if (pruned) chunks = chunks.filter((chunk) => livePaths.has(chunk.path));
    const pending = [];
    const skipped = [];
    const currentChunking = this._chunkingProfile();
    for (const doc of docs) {
      const digest = sha256(doc.raw);
      const previous = manifest.docs[doc.rel];
      if (!force && previous && previous.sha256 === digest
        && sameChunking(manifestChunking(previous), currentChunking)) {
        skipped.push(doc.rel);
        continue;
      }
      if (pending.length >= limit) break;
      const docChunks = chunkMarkdown(doc.raw, currentChunking);
      pending.push({ doc, digest, docChunks });
    }
    const pendingPaths = new Set(pending.map((item) => item.doc.rel));
    const retainedChunks = chunks.filter((chunk) => !pendingPaths.has(chunk.path));
    const replacedEmbedded = pending.some((item) => Object.prototype.hasOwnProperty.call(manifest.docs, item.doc.rel));
    const needsCompaction = pruned || replacedEmbedded || retainedChunks.length !== manifest.nextOffset;
    if (pending.length === 0) {
      if (needsCompaction) {
        this._compactVectors(retainedChunks);
        chunks = retainedChunks;
        manifest.nextOffset = chunks.length;
        manifest.updatedAt = new Date().toISOString();
        atomicJson(this.chunksFile, chunks);
        atomicJson(this.manifestFile, manifest);
      }
      return {
        action: 'embedded', collection: collection || null,
        documents_selected: docs.length, documents_embedded: 0, documents_unchanged: skipped.length,
        chunks_embedded: 0, total_documents: Object.keys(manifest.docs ?? {}).length,
        total_chunks: chunks.length, model: manifest.model, provider: manifest.provider ?? this.provider, took_ms: 0,
      };
    }
    const started = Date.now();
    const items = [];
    for (const item of pending) {
      for (const chunk of item.docChunks) {
        items.push({
          id: `${item.doc.rel}::${chunk.index}`,
          text: `${item.doc.title}\n${chunk.text}`,
        });
      }
    }
    if (items.length === 0) fail('待嵌入文档没有可用的文本块');
    const buffer = await this.embedTexts(items);
    const expected = items.length * this.dim * 4;
    if (!Buffer.isBuffer(buffer) || buffer.length !== expected) {
      fail(`嵌入 worker 返回的向量大小异常：期望 ${expected} 字节，实际 ${buffer?.length ?? 0}`);
    }
    const width = this.dim * 4;
    let nextChunks = retainedChunks;
    let vectorIndex;
    let appendedOnly = false;
    let appendRollbackSize = 0;
    if (needsCompaction) {
      const source = fs.existsSync(this.vectorsFile) ? fs.readFileSync(this.vectorsFile) : Buffer.alloc(0);
      const capacity = Math.floor(source.length / width);
      const output = Buffer.allocUnsafe(nextChunks.length * width + buffer.length);
      for (let index = 0; index < nextChunks.length; index++) {
        const chunk = nextChunks[index];
        if (!Number.isInteger(chunk.offset) || chunk.offset < 0 || chunk.offset >= capacity) {
          fail(`向量文件缺少第 ${index} 个保留块的向量，无法压缩；请 force 重建索引`);
        }
        source.copy(output, index * width, chunk.offset * width, (chunk.offset + 1) * width);
        chunk.offset = index;
      }
      buffer.copy(output, nextChunks.length * width);
      const tmp = `${this.vectorsFile}.tmp-${process.pid}-${Date.now()}`;
      try {
        fs.mkdirSync(this.dir, { recursive: true });
        fs.writeFileSync(tmp, output);
        fs.renameSync(tmp, this.vectorsFile);
      } catch (error) {
        try { fs.rmSync(tmp, { force: true }); } catch { /* best-effort */ }
        throw error;
      }
      vectorIndex = nextChunks.length;
    } else {
      fs.mkdirSync(this.dir, { recursive: true });
      const oldNext = manifest.nextOffset;
      const previousSize = fs.existsSync(this.vectorsFile) ? fs.statSync(this.vectorsFile).size : 0;
      if (previousSize !== oldNext * width) {
        // A previously interrupted append leaves an untracked tail. Drop it.
        if (previousSize > oldNext * width) fs.truncateSync(this.vectorsFile, oldNext * width);
        else fail(`向量文件长度 ${previousSize} 小于清单记录 ${oldNext * width}；请 force 重建索引`);
      }
      try {
        fs.appendFileSync(this.vectorsFile, buffer);
      } catch (error) {
        try { if (fs.existsSync(this.vectorsFile)) fs.truncateSync(this.vectorsFile, previousSize); } catch { /* best-effort */ }
        throw error;
      }
      appendedOnly = true;
      appendRollbackSize = previousSize;
      vectorIndex = oldNext;
    }
    const now = new Date().toISOString();
    for (const item of pending) {
      for (const chunk of item.docChunks) {
        nextChunks.push({
          path: item.doc.rel, title: item.doc.title, collection: item.doc.collection,
          startLine: chunk.startLine, endLine: chunk.endLine, text: chunk.text,
          offset: vectorIndex++, index: chunk.index,
        });
      }
      manifest.docs[item.doc.rel] = {
        sha256: item.digest, title: item.doc.title, chunks: item.docChunks.length,
        maxChars: this.maxChars, chunking: { ...currentChunking }, embeddedAt: now,
      };
    }
    manifest.nextOffset = vectorIndex;
    manifest.model = { id: this.modelId, dim: this.dim, maxLength: this.maxLength };
    manifest.provider = this.provider;
    manifest.updatedAt = now;
    try {
      atomicJson(this.chunksFile, nextChunks);
      atomicJson(this.manifestFile, manifest);
    } catch (error) {
      if (appendedOnly) {
        try { fs.truncateSync(this.vectorsFile, appendRollbackSize); } catch { /* best-effort */ }
      }
      throw error;
    }
    return {
      action: 'embedded', collection: collection || null,
      documents_selected: docs.length, documents_embedded: pending.length, documents_unchanged: skipped.length,
      chunks_embedded: items.length, total_documents: Object.keys(manifest.docs).length,
      total_chunks: nextChunks.length, model: manifest.model, provider: manifest.provider, took_ms: Date.now() - started,
    };
  }

  /**
   * Remove one deleted document without calling the embedding model.
   * Surviving vectors are compacted and offsets in chunks.json rewritten.
   */
  async forget(rel) {
    if (typeof rel !== 'string' || rel.trim() === '') fail('rel 必须是非空文档路径');
    const chunks = this._chunks();
    const manifest = this._manifest();
    const hadDocument = Object.prototype.hasOwnProperty.call(manifest.docs ?? {}, rel);
    const retained = chunks.filter((chunk) => chunk.path !== rel);
    if (!hadDocument && retained.length === chunks.length) {
      return { removed: false, document: rel, chunks_removed: 0, total_chunks: chunks.length, total_documents: Object.keys(manifest.docs ?? {}).length };
    }
    this._compactVectors(retained);
    delete manifest.docs[rel];
    manifest.nextOffset = retained.length;
    manifest.updatedAt = new Date().toISOString();
    atomicJson(this.chunksFile, retained);
    atomicJson(this.manifestFile, manifest);
    return {
      removed: true, document: rel, chunks_removed: chunks.length - retained.length,
      total_chunks: retained.length, total_documents: Object.keys(manifest.docs ?? {}).length,
    };
  }

  async search(options = {}) {
    const started = Date.now();
    const query = typeof options.query === 'string' ? options.query.trim() : '';
    if (query === '') fail('query 不能为空');
    if (query.length > 1000) fail('query 过长（最多 1000 字符）');
    let limit = 5;
    if (options.limit !== undefined) {
      if (!Number.isInteger(options.limit) || options.limit < 1 || options.limit > 30) fail('limit 必须是 1–30 的整数');
      limit = options.limit;
    }
    const mode = options.mode ?? 'hybrid';
    if (!['hybrid', 'semantic', 'lexical'].includes(mode)) fail('mode 只能是 hybrid、semantic 或 lexical');
    if (options.rerank !== undefined && typeof options.rerank !== 'boolean') fail('rerank 必须是布尔值');
    if (options.expand_query !== undefined && typeof options.expand_query !== 'boolean') fail('expand_query 必须是布尔值');
    if (options.language_balance !== undefined && typeof options.language_balance !== 'boolean') fail('language_balance 必须是布尔值');
    let supportingWindows = this.supportingEvidenceWindows;
    if (options.supporting_windows !== undefined) {
      if (!Number.isInteger(options.supporting_windows) || options.supporting_windows < 0 || options.supporting_windows > 3) {
        fail('supporting_windows 必须是 0–3 的整数');
      }
      supportingWindows = options.supporting_windows;
    }
    const supportingScope = this.supportingEvidenceScope;
    let rerank = Boolean(this.rerank) && options.rerank !== false && mode !== 'lexical';
    let rerankCandidates = this.rerankCandidates;
    if (options.rerank_candidates !== undefined) {
      if (!Number.isInteger(options.rerank_candidates) || options.rerank_candidates < 2 || options.rerank_candidates > 50) {
        fail('rerank_candidates 必须是 2–50 的整数');
      }
      rerankCandidates = options.rerank_candidates;
    }
    const collection = typeof options.collection === 'string' ? options.collection.trim().toLowerCase() : '';
    // Browser semantic search first scopes candidates to the visible collection,
    // domain and format. Keep this lexical too: the BM25 half of hybrid search
    // must not reintroduce documents outside the user's current filter.
    const allowedPaths = options.allowed_paths;
    if (allowedPaths !== undefined && !(allowedPaths instanceof Set)) fail('allowed_paths 必须是 Set');
    await this.knowledge.refresh();
    const allChunks = this._chunks();
    const manifest = this._manifest();
    const chunksByPath = new Map();
    for (const chunk of allChunks) {
      const list = chunksByPath.get(chunk.path);
      if (list) list.push(chunk); else chunksByPath.set(chunk.path, [chunk]);
    }
    for (const list of chunksByPath.values()) list.sort((a, b) => a.index - b.index);
    const chunkAtLine = (list, line) => {
      const at = Number.isInteger(line) ? line : 1;
      return list.find((chunk) => chunk.startLine <= at && chunk.endLine >= at) ?? list[0] ?? null;
    };
    const sameChunkList = (left, right) => left.length === right.length
      && left.every((chunk, index) => right[index]
        && chunk.index === right[index].index && chunk.startLine === right[index].startLine
        && chunk.endLine === right[index].endLine && chunk.text === right[index].text);
    const resolveChunks = (() => {
      const cache = new Map();
      const currentProfile = this._chunkingProfile();
      return (docPath) => {
        if (cache.has(docPath)) return cache.get(docPath);
        const doc = this.knowledge.docs.get(docPath);
        const saved = chunksByPath.get(docPath) ?? [];
        let resolved;
        if (!doc) {
          // No current source is available to rebuild or verify against.
          resolved = { source: 'index', chunks: saved, chunking: null };
        } else if (manifest.docs?.[docPath]?.sha256 === sha256(doc.raw) && saved.length > 0) {
          // The manifest digest ties these persisted chunks to the current text.
          // Their provenance is only known if they still match a deterministic
          // rebuild under the recorded (or legacy) profile. A custom/unknown
          // persisted layout may be displayed, but is never labeled reproducible.
          const profile = manifestChunking(manifest.docs[docPath]);
          const reproducible = profile ? sameChunkList(saved, chunkMarkdown(doc.raw, profile)) : false;
          resolved = { source: 'index', chunks: saved, chunking: reproducible ? profile : null };
        } else {
          // Missing, changed since embedding, or no saved chunks: never reuse
          // stale text. Rebuild deterministically from the current document.
          resolved = { source: 'current', chunks: chunkMarkdown(doc.raw, currentProfile), chunking: { ...currentProfile } };
        }
        cache.set(docPath, resolved);
        return resolved;
      };
    })();
    const evidenceForChunk = (docPath, chunk, resolution = resolveChunks(docPath)) => {
      const doc = this.knowledge.docs.get(docPath);
      return {
        schema: 'workspace-evidence-v1', document_id: `whl-doc:${sha256(docPath)}`,
        path: docPath, source_sha256: doc ? sha256(doc.raw) : null, chunk_index: chunk.index,
        chunk_sha256: sha256(chunk.text), start_line: chunk.startLine, end_line: chunk.endLine,
        text: chunk.text, truncated: false,
        chunk_source: resolution.source,
        ...(resolution.chunking ? { chunking: { ...resolution.chunking } } : {}),
      };
    };
    // A single 900-character chunk can end in the middle of an explanation.
    // Attach the immediately adjacent chunks from the SAME document as
    // separately verifiable snapshots. evidence.text remains the exact primary
    // chunk (and its hash verifies as before); the neighbors only provide read-
    // only context and never change ranking, indexing, or source documents.
    const evidenceContext = (docPath, primary, resolution = resolveChunks(docPath)) => {
      const list = resolution.chunks;
      const position = list.findIndex((chunk) => chunk.index === primary.index);
      if (position < 0) return [];
      return [list[position - 1], list[position + 1]].filter(Boolean).map((chunk) => evidenceForChunk(docPath, chunk, resolution));
    };
    const bm25Limit = mode === 'lexical' ? limit : Math.min(30, Math.max(limit * 3, 12));
    const lexicalOptions = {
      collection: collection || undefined,
      // Hybrid search needs spare candidates to fuse before cutting to `limit`.
      // A pure lexical search is already the final result and must honor `limit`.
      limit: bm25Limit,
      context_chars: 500,
      ...(allowedPaths !== undefined ? { allowed_paths: allowedPaths } : {}),
    };
    const bm25 = mode === 'semantic' ? null : await this.knowledge.search({ query, ...lexicalOptions });
    const attachLexicalEvidence = (entries) => {
      return entries.map((hit) => {
        const doc = this.knowledge.docs.get(hit.path);
        // Missing index sidecars and documents edited since embedding are
        // derived from the current text. This also keeps lexical search usable
        // without an embedding model; nothing ephemeral is written to disk.
        const resolution = resolveChunks(hit.path);
        const chunk = chunkAtLine(resolution.chunks, hit.line);
        if (!doc || !chunk) return hit;
        return {
          ...hit, document_id: `whl-doc:${sha256(hit.path)}`,
          evidence: evidenceForChunk(hit.path, chunk, resolution),
          evidence_context: evidenceContext(hit.path, chunk, resolution),
        };
      });
    };
    if (mode === 'lexical') {
      const results = attachLexicalEvidence(bm25.results);
      return { ...bm25, results, action: 'searched', mode: 'lexical', requested_mode: 'lexical', effective_mode: 'lexical', degraded: false, took_ms: Date.now() - started };
    }
    // Lexical search keeps its exact existing contract. Semantic and hybrid
    // queries can add a second, English-expanded query so cross-language
    // documents get their own chance to compete. The UI is never asked to
    // choose a language.
    const expansion = options.expand_query === false ? null : expandQuery(query);
    const bm25Expanded = expansion && mode === 'hybrid'
      ? await this.knowledge.search({ query: expansion.text, ...lexicalOptions })
      : null;
    this._checkManifest(manifest);
    const providerMismatch = (manifest.provider ?? 'cpu') !== this.provider;
    // Only vectors for the current document text take part in semantic ranking.
    // Edited/deleted documents remain keyword-searchable until re-embedded.
    const eligiblePaths = new Set(!providerMismatch ? [...this.knowledge.docs.values()]
      .filter((doc) => collection === '' || doc.collectionLower === collection)
      .filter((doc) => allowedPaths === undefined || allowedPaths.has(doc.rel))
      .filter((doc) => manifest.docs[doc.rel]?.sha256 === sha256(doc.raw))
      .map((doc) => doc.rel) : []);
    const chunks = this._chunks().filter((chunk) => eligiblePaths.has(chunk.path));
    let lexicalWarning = '';
    if (providerMismatch || chunks.length === 0 || !fs.existsSync(this.vectorsFile)) {
      lexicalWarning = providerMismatch
        ? `向量索引由 ${manifest.provider ?? 'cpu'} 后端生成，当前配置为 ${this.provider}；不同后端的向量不能混用，请先调用 workspace_ingest 的 embed 重建。`
        : '尚未为该范围建立语义向量索引；已退回 workspace_knowledge 的关键词检索。请先调用 workspace_ingest 的 embed。';
      if (bm25) {
        // bm25 asked for extra candidates for hybrid fusion; a fallback is
        // lexical-only, so trim it to the caller's requested result count.
        const results = attachLexicalEvidence(bm25.results.slice(0, limit));
        return {
          ...bm25, results, returned: results.length,
          action: 'searched', mode: 'lexical-fallback', requested_mode: options.mode ?? 'hybrid', effective_mode: 'lexical-fallback', degraded: true, warning: lexicalWarning, took_ms: Date.now() - started,
        };
      }
      return { action: 'searched', mode: 'semantic', requested_mode: 'semantic', effective_mode: 'semantic', degraded: true, query, returned: 0, results: [], total_matches: 0, warning: lexicalWarning, took_ms: Date.now() - started };
    }
    const queryInputs = [{ id: 'query', text: this.formatQuery(query) }];
    if (expansion) queryInputs.push({ id: 'expanded_query', text: this.formatQuery(expansion.text) });
    const vectorBuffer = await this.embedTexts(queryInputs);
    if (!Buffer.isBuffer(vectorBuffer) || vectorBuffer.length !== this.dim * 4 * queryInputs.length) fail('query 嵌入向量大小异常');
    // Copy into aligned ArrayBuffers: Buffer.allocUnsafe/readFile may hand us a
    // pooled Buffer whose byteOffset is not divisible by four.
    const queryCopy = vectorBuffer.buffer.slice(vectorBuffer.byteOffset, vectorBuffer.byteOffset + vectorBuffer.byteLength);
    const queryVectors = queryInputs.map((_, index) => new Float32Array(queryCopy, index * this.dim * 4, this.dim));
    const vectorData = fs.readFileSync(this.vectorsFile);
    const vectorCopy = vectorData.buffer.slice(vectorData.byteOffset, vectorData.byteOffset + vectorData.byteLength);
    const floats = new Float32Array(vectorCopy, 0, Math.floor(vectorCopy.byteLength / 4));
    // chunksByPath was built from allChunks while the ranking loop walks the
    // filtered chunks array. Those arrays hold distinct parsed objects, so key
    // dense scores by stable path/index instead of object identity.
    const chunkScoreKey = (chunk) => `${chunk.path}\u0000${chunk.index}`;
    const rankVector = (queryVector) => {
      const best = new Map();
      const scoresByChunk = new Map();
      for (const chunk of chunks) {
        if (!Number.isInteger(chunk.offset) || (chunk.offset + 1) * this.dim > floats.length) continue;
        let dot = 0;
        const base = chunk.offset * this.dim;
        for (let k = 0; k < this.dim; k++) dot += floats[base + k] * queryVector[k];
        scoresByChunk.set(chunkScoreKey(chunk), dot);
        const previous = best.get(chunk.path);
        if (!previous || dot > previous.score) best.set(chunk.path, { score: dot, chunk });
      }
      return {
        ranked: [...best.entries()].sort((a, b) => b[1].score - a[1].score),
        scoresByChunk,
      };
    };
    const semanticOriginal = rankVector(queryVectors[0]);
    const semanticExpanded = expansion ? rankVector(queryVectors[1]) : null;
    const semanticRanked = semanticOriginal.ranked;
    const semanticExpandedRanked = semanticExpanded?.ranked ?? [];
    // Choose extra windows strictly inside the same document and outside the
    // evidence already returned (primary + immediate neighbours). Dense
    // dot-products were computed above for ranking, so this adds no model
    // inference. The original and expanded query vectors each contribute
    // their best score for a candidate chunk.
    const selectSupportingChunks = (docPath, primary, adjacent) => {
      if (supportingWindows === 0 || !primary) return [];
      const resolution = resolveChunks(docPath);
      const excluded = new Set([primary.index, ...adjacent.map((item) => item.chunk_index)]);
      const candidates = [];
      for (const chunk of resolution.chunks) {
        if (excluded.has(chunk.index)) continue;
        const originalScore = semanticOriginal.scoresByChunk.get(chunkScoreKey(chunk));
        const expandedScore = semanticExpanded?.scoresByChunk.get(chunkScoreKey(chunk));
        const score = Math.max(originalScore ?? -Infinity, expandedScore ?? -Infinity);
        if (Number.isFinite(score)) candidates.push({ chunk, score });
      }
      candidates.sort((a, b) => b.score - a.score || a.chunk.index - b.chunk.index);
      return candidates.slice(0, supportingWindows).map(({ chunk, score }, index) => ({
        ...evidenceForChunk(docPath, chunk, resolution),
        supporting_rank: index + 1,
        supporting_score: Number(score.toFixed(6)),
        supporting_method: 'same_document_dense_complement',
      }));
    };
    const candidates = new Map();
    const ensureCandidate = (docPath, title) => {
      let item = candidates.get(docPath);
      if (!item) {
        item = {
          path: docPath, title: title ?? '', rrf: 0,
          lexical_original: null, semantic_original: null,
          lexical_expanded: null, semantic_expanded: null,
        };
        candidates.set(docPath, item);
      } else if (item.title === '' && title) {
        item.title = title;
      }
      return item;
    };
    for (const [entryList, key] of [[bm25?.results ?? [], 'lexical_original'], [bm25Expanded?.results ?? [], 'lexical_expanded']]) {
      entryList.forEach((entry, index) => {
        const item = ensureCandidate(entry.path, entry.title);
        item[key] = { rank: index + 1, entry };
      });
    }
    const semanticLimit = Math.max(limit * 4, 20);
    for (const [ranked, key] of [[semanticRanked, 'semantic_original'], [semanticExpandedRanked, 'semantic_expanded']]) {
      ranked.slice(0, semanticLimit).forEach(([docPath, item], index) => {
        const candidate = ensureCandidate(docPath, item.chunk.title);
        candidate[key] = { rank: index + 1, score: item.score, chunk: item.chunk };
      });
    }
    const combined = [...candidates.values()].map((item) => {
      const rrf = reciprocalRank(item.lexical_original?.rank) + reciprocalRank(item.semantic_original?.rank)
        + reciprocalRank(item.lexical_expanded?.rank) + reciprocalRank(item.semantic_expanded?.rank);
      const bestSemantic = Math.max(
        item.semantic_original?.score ?? -Infinity,
        item.semantic_expanded?.score ?? -Infinity,
      );
      return { ...item, rrf, bestSemantic };
    }).sort((a, b) => b.rrf - a.rrf
      || b.bestSemantic - a.bestSemantic
      || a.path.localeCompare(b.path));
    // Cross-encoder reranking operates on the best fused candidates. Each
    // candidate uses the semantic body chunk that was actually embedded; for
    // a lexical-only candidate we fall back to its best vector chunk or its
    // lexical snippet. Qwen scores independent query/passages, so the ordering
    // after this point combines the reranker's log-odds with a small RRF
    // prior that protects genuinely strong dual-retrieval candidates.
    let ordered = combined;
    let reranked = false;
    let rerankWarning = '';
    let rerankedCount = 0;
    let balanceSummary = null;
    if (rerank && combined.length > 0) {
      const shortlistSize = Math.min(rerankCandidates, combined.length);
      // Balance whenever both scripts are present, even without a glossary
      // expansion: the embedding model itself can retrieve cross-language
      // candidates for arbitrary queries, and they should not be crowded out
      // of the cross-encoder shortlist by the query's own language.
      const shortlist = options.language_balance !== false
        ? selectBalancedShortlist(combined, shortlistSize)
        : combined.slice(0, shortlistSize);
      if (options.language_balance !== false) {
        const languages = { zh: 0, en: 0, other: 0 };
        for (const item of shortlist) languages[textLanguage(item.title ?? item.path)] += 1;
        balanceSummary = { quota: Math.min(Math.floor(shortlistSize * 0.5), Math.floor(shortlistSize / 2)), languages };
      }
      const documents = shortlist.map((item, position) => {
        const semanticChunk = item.semantic_original?.chunk ?? item.semantic_expanded?.chunk;
        const body = semanticChunk ? `${semanticChunk.title}\n${semanticChunk.text}` : (item.lexical_original?.entry?.snippet ?? item.lexical_expanded?.entry?.snippet ?? '');
        return { id: String(position), text: body };
      });
      if (documents.length < 2 || documents.some((document) => document.text.trim() === '')) {
        rerank = false;
      } else {
        try {
          const scored = await this.rerank(query, documents);
          const byId = new Map((scored ?? []).map((score) => [String(score.id), score]));
          if (byId.size !== documents.length) fail('reranker 未返回全部候选的分数');
          for (let position = 0; position < shortlist.length; position++) {
            const score = byId.get(String(position));
            if (!score || !Number.isFinite(score.logit) || !Number.isFinite(score.prob)) fail('reranker 返回了无效分数');
            shortlist[position] = {
              ...shortlist[position],
              rerank: { rank: 0, logit: score.logit, prob: score.prob, truncated: Boolean(score.truncated) },
            };
          }
          shortlist.sort((a, b) => (b.rerank.logit + this.rerankRrfWeight * b.rrf)
            - (a.rerank.logit + this.rerankRrfWeight * a.rrf)
            || b.rerank.prob - a.rerank.prob
            || a.path.localeCompare(b.path));
          shortlist.forEach((item, position) => { item.rerank.rank = position + 1; });
          const selectedPaths = new Set(shortlist.map((item) => item.path));
          ordered = [...shortlist, ...combined.filter((item) => !selectedPaths.has(item.path))];
          reranked = true;
          rerankedCount = shortlist.length;
        } catch (error) {
          // A missing/overcommitted reranker must not hide the embedding
          // results. Keep the retrieval order and make the degradation visible.
          rerankWarning = `重排不可用，已按向量/混合检索顺序返回：${error?.message ?? error}`;
        }
      }
    }
    const results = ordered.slice(0, limit).map((item, position) => {
      const lexicalEntry = item.lexical_original?.entry ?? item.lexical_expanded?.entry ?? null;
      const semantic = item.semantic_original ?? item.semantic_expanded ?? null;
      const title = lexicalEntry?.title ?? semantic?.chunk.title ?? item.path.split('/').pop().replace(/\.md$/i, '');
      // Prefer the semantic body chunk for display when it exists: BM25's
      // snippet often lands on the imported metadata blockquote or heading.
      const line = semantic?.chunk.startLine ?? lexicalEntry?.line ?? 1;
      let snippet = semantic ? makeSnippet(semantic.chunk.text, 360) : (lexicalEntry?.snippet ?? '');
      if (semantic && snippet.length < 100) {
        // The first chunks of an imported file can be almost entirely heading
        // and provenance metadata. Continue until visible body text appears
        // rather than returning a title-only snippet.
        let combined = semantic.chunk.text;
        for (let nextIndex = semantic.chunk.index + 1; snippet.length < 100; nextIndex++) {
          const nextChunk = chunks.find((candidate) => candidate.path === item.path
            && candidate.index === nextIndex);
          if (!nextChunk) break;
          combined += `\n${nextChunk.text}`;
          snippet = makeSnippet(combined, 360);
        }
      }
      const sourceDoc = this.knowledge.docs.get(item.path);
      const sourceSha256 = sourceDoc ? sha256(sourceDoc.raw) : null;
      const resolution = resolveChunks(item.path);
      const lexicalChunk = lexicalEntry ? chunkAtLine(resolution.chunks, lexicalEntry.line) : null;
      const primaryChunk = semantic?.chunk ?? lexicalChunk;
      const evidence = primaryChunk ? {
        ...evidenceForChunk(item.path, primaryChunk, resolution),
        // Keep the source digest available even if the document metadata map
        // changed between the initial refresh and result assembly.
        source_sha256: sourceSha256,
      } : null;
      const context = evidence ? evidenceContext(item.path, primaryChunk, resolution) : [];
      const supporting = evidence && position < supportingScope
        ? selectSupportingChunks(item.path, primaryChunk, context)
        : [];
      return {
        path: item.path,
        document_id: `whl-doc:${sha256(item.path)}`,
        title,
        collection: item.path.includes('/') ? item.path.split('/')[0] : '未分类',
        score: Number(item.rrf.toFixed(6)),
        lexical_rank: item.lexical_original?.rank ?? item.lexical_expanded?.rank ?? null,
        lexical_score: lexicalEntry?.score ?? null,
        semantic_rank: item.semantic_original?.rank ?? item.semantic_expanded?.rank ?? null,
        semantic_score: semantic ? Number(semantic.score.toFixed(4)) : null,
        rerank_rank: item.rerank?.rank ?? null,
        rerank_logit: item.rerank ? Number(item.rerank.logit.toFixed(4)) : null,
        rerank_prob: item.rerank ? Number(item.rerank.prob.toFixed(6)) : null,
        rerank_truncated: item.rerank?.truncated ?? null,
        lexical_rank_original: item.lexical_original?.rank ?? null,
        lexical_rank_expanded: item.lexical_expanded?.rank ?? null,
        semantic_rank_original: item.semantic_original?.rank ?? null,
        semantic_rank_expanded: item.semantic_expanded?.rank ?? null,
        semantic_score_original: item.semantic_original ? Number(item.semantic_original.score.toFixed(4)) : null,
        semantic_score_expanded: item.semantic_expanded ? Number(item.semantic_expanded.score.toFixed(4)) : null,
        retrieval_sources: [
          item.lexical_original ? 'lexical:original' : null,
          item.semantic_original ? 'semantic:original' : null,
          item.lexical_expanded ? 'lexical:expanded' : null,
          item.semantic_expanded ? 'semantic:expanded' : null,
        ].filter(Boolean),
        line,
        snippet,
        ...(evidence ? { evidence } : {}),
        evidence_context: context,
        ...(supporting.length > 0 ? { supporting_evidence: supporting } : {}),
      };
    });
    const effectiveMode = rerankWarning ? 'hybrid-degraded-rerank' : mode;
    return {
      action: 'searched', query, mode, requested_mode: mode, effective_mode: effectiveMode,
      degraded: Boolean(rerankWarning), returned: results.length,
      semantic_chunks: chunks.length, semantic_candidates: semanticRanked.length,
      lexical_matches: bm25?.total_matches ?? 0, reranked, rerank_candidates: rerankedCount,
      ...(expansion ? {
        query_expansion: { direction: expansion.direction, query: expansion.text, matched: expansion.matched },
        expanded_lexical_matches: bm25Expanded?.total_matches ?? 0,
        expanded_semantic_candidates: semanticExpandedRanked.length,
      } : {}),
      ...(balanceSummary ? { language_balance: balanceSummary } : {}),
      ...(rerankWarning ? { warning: rerankWarning } : {}),
      supporting_windows: supportingWindows, supporting_scope: supportingScope,
      supporting_returned: results.reduce((count, hit) => count + (hit.supporting_evidence?.length ?? 0), 0),
      evidence_checks: evidenceConflicts(query, results),
      results, took_ms: Date.now() - started,
    };
  }
}
