/** Local document import, incremental sync, and optional semantic retrieval. */
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { sanitizeCollectionName, sanitizeDocFilename } from './knowledge-library.js';
import { EmbeddingIndex, QUERY_INSTRUCTION } from './embedding-index.js';
import { ModelRuntime } from './model-runtime.js';
import { runtimeHints } from './runtime-hints.js';
import { pythonWorkerEnv } from './worker-env.js';
import { preflightText, normalizeText, SAFE_RULE_IDS } from './library-quality.js';

export const INGEST_VERSION = 'extract-v2';
export const SUPPORTED_EXTENSIONS = ['.pdf', '.docx', '.pptx', '.xlsx', '.xlsm', '.html', '.htm', '.xhtml', '.csv', '.tsv', '.txt', '.text', '.log', '.md'];

function fail(message) { throw new Error(message); }
function isInside(parent, child) {
  const rel = path.relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}
function sha256(value) { return crypto.createHash('sha256').update(value).digest('hex'); }
function fileSha256(file) { return sha256(fs.readFileSync(file)); }
function atomicJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}
function cleanTitle(value, fallback) {
  const title = String(value ?? '').replace(/\s+/g, ' ').trim().replace(/^#+\s*/, '');
  return title || fallback || '未命名文档';
}
function quotePath(value) { return String(value).replace(/`/g, "'").replace(/\r?\n/g, ' '); }

function importedMarkdown({ title, raw, sourcePath, collection, sourceSha, result, importedAt }) {
  let heading = title;
  let body = raw.replace(/\r\n?/g, '\n').trim();
  const first = /^#\s+([^\n]+)\n?/.exec(body);
  if (first) {
    heading = cleanTitle(first[1], title);
    body = body.slice(first[0].length).trim();
  }
  heading = heading.replace(/[\r\n]+/g, ' ').trim();
  const meta = [
    '> 本文件由 dsh-workspace-library 从本地原文自动转换；原文未被修改。',
    `> - 原始路径：\`${quotePath(sourcePath)}\``,
    `> - 知识集合：${collection}`,
    `> - 原始文件 SHA-256：\`${sourceSha}\``,
    `> - 抽取器：${result.extractor || 'unknown'}；抽取字符：${result.text_chars ?? body.length}${result.pages ? `；页/幻灯片/工作表：${result.pages}` : ''}`,
    `> - 导入时间：${importedAt}`,
  ];
  if (result.author) meta.push(`> - 作者（原文元数据）：${String(result.author).replace(/[\r\n]+/g, ' ').slice(0, 300)}`);
  for (const warning of result.warnings ?? []) meta.push(`> - 提取提示：${String(warning).replace(/[\r\n]+/g, ' ')}`);
  return `# ${heading}\n\n${meta.join('\n')}\n\n${body}\n`;
}

export class IngestService {
  constructor(knowledge, options = {}) {
    this.knowledge = knowledge;
    this.knowledgeRoot = path.resolve(knowledge.root);
    this.workspaceRoot = path.resolve(options.workspaceRoot ?? path.dirname(path.dirname(this.knowledgeRoot)));
    this.packageDir = path.resolve(options.packageDir ?? path.join(this.workspaceRoot, 'dsh-workspace-library'));
    this.stateDir = path.resolve(options.stateDir ?? path.join(path.dirname(this.knowledgeRoot), '.workspace-library'));
    this.workerDir = path.join(this.packageDir, 'py');
    this.manifestFile = path.join(this.stateDir, 'import-manifest.json');
    this.pythonOption = options.python ?? '';
    this.embeddingOptions = options.embedding ?? {};
    this.mineruDir = path.resolve(options.mineruDir ?? process.env.DSH_WORKSPACE_MINERU_DIR ?? path.join(this.workspaceRoot, 'mineru-ocr'));
    // Scanned PDFs can legitimately take much longer than text extraction.
    // The worker caps each MinerU call itself; this is the outer job budget.
    this.extractTimeoutMs = options.extractTimeoutMs ?? 24 * 60 * 60 * 1000;

    // The default production stack is Nemotron-3-Embed-1B-BF16 (2048-d,
    // CUDA/bf16) followed by Qwen3-Reranker-0.6B. The old local ONNX Qwen
    // embedding backend remains available as `qwen` for explicit fallback and
    // for installations that have not copied the larger Transformers runtime.
    const requestedBackend = String(this.embeddingOptions.backend ?? process.env.DSH_WORKSPACE_EMBEDDING_BACKEND ?? 'nemotron').trim().toLowerCase();
    this.embeddingBackend = ['nemotron', 'nemotron-3-embed-1b-bf16'].includes(requestedBackend)
      ? 'nemotron'
      : (['qwen', 'onnx', 'legacy'].includes(requestedBackend) ? 'qwen' : null);
    if (!this.embeddingBackend) fail('embeddingBackend 只能是 nemotron 或 qwen');
    if (this.embeddingBackend === 'nemotron') {
      this.modelDir = path.resolve(this.embeddingOptions.modelDir ?? process.env.DSH_WORKSPACE_EMBEDDING_MODEL ?? path.join(this.packageDir, 'models', 'Nemotron-3-Embed-1B-BF16'));
      this.dim = this.embeddingOptions.dim ?? 2048;
      this.maxLength = this.embeddingOptions.maxLength ?? 2048;
      this.embeddingProvider = 'torch-cuda-bf16';
      this.torchPython = path.resolve(this.embeddingOptions.python ?? process.env.DSH_WORKSPACE_TORCH_PYTHON ?? path.join(this.packageDir, '.venv-nemotron', 'Scripts', 'python.exe'));
      this.embeddingIndexDir = path.join(this.stateDir, 'embedding-nemotron');
      this.formatQuery = (query) => `query: ${query}`;
    } else {
      this.modelDir = path.resolve(this.embeddingOptions.modelDir ?? process.env.DSH_WORKSPACE_EMBEDDING_MODEL ?? this.defaultModelDir());
      this.dim = this.embeddingOptions.dim ?? 1024;
      this.maxLength = this.embeddingOptions.maxLength ?? 768;
      const requestedProvider = String(this.embeddingOptions.provider ?? 'auto').trim().toLowerCase();
      if (requestedProvider === 'auto') {
        // Use the faster DirectML runtime when its optional dependency folder is
        // present; a plain installation (or a non-Windows machine) stays on CPU.
        this.embeddingProvider = fs.existsSync(path.join(this.packageDir, '.pydeps-dml')) ? 'dml' : 'cpu';
      } else if (requestedProvider === 'cpu' || requestedProvider === 'dml') {
        this.embeddingProvider = requestedProvider;
      } else {
        fail('embeddingProvider 只能是 auto、cpu 或 dml');
      }
      this.embeddingIndexDir = path.join(this.stateDir, 'embedding');
      this.formatQuery = (query) => QUERY_INSTRUCTION + query;
    }

    this.rerankerOptions = options.reranker ?? {};
    // Reranking is on by default for the Nemotron stack. It can be disabled
    // for a search or globally, and a missing reranker degrades gracefully to
    // the retrieval order with an explicit warning instead of failing search.
    this.rerankerEnabled = this.rerankerOptions.enabled ?? (this.embeddingBackend === 'nemotron');
    this.rerankerModelDir = path.resolve(this.rerankerOptions.modelDir ?? process.env.DSH_WORKSPACE_RERANKER_MODEL ?? path.join(this.packageDir, 'models', 'Qwen3-Reranker-0.6B'));
    this.rerankerMaxLength = this.rerankerOptions.maxLength ?? 4096;
    // Use the full supported reranker window by default: narrower shortlists
    // can miss the correct source before the cross-encoder sees it.
    this.rerankCandidates = this.rerankerOptions.candidates ?? 50;
    this.rerankRrfWeight = this.rerankerOptions.rrfWeight ?? 30;
    this.supportingEvidenceWindows = this.rerankerOptions.supportingWindows ?? 2;
    this.supportingEvidenceScope = this.rerankerOptions.supportingScope ?? 3;
    this.rerankBatchSize = this.rerankerOptions.batchSize ?? 8;
    this.rerankerPython = path.resolve(this.rerankerOptions.python ?? process.env.DSH_WORKSPACE_TORCH_PYTHON ?? this.torchPython ?? path.join(this.packageDir, '.venv-nemotron', 'Scripts', 'python.exe'));
    if (!Number.isInteger(this.rerankCandidates) || this.rerankCandidates < 2 || this.rerankCandidates > 50) {
      fail('reranker.candidates 必须是 2–50 的整数');
    }
    if (!Number.isFinite(this.rerankRrfWeight) || this.rerankRrfWeight < 0 || this.rerankRrfWeight > 1000) {
      fail('reranker.rrfWeight 必须是 0–1000 的数字');
    }
    if (!Number.isInteger(this.supportingEvidenceWindows) || this.supportingEvidenceWindows < 0 || this.supportingEvidenceWindows > 3) {
      fail('reranker.supportingWindows 必须是 0–3 的整数');
    }
    if (!Number.isInteger(this.supportingEvidenceScope) || this.supportingEvidenceScope < 1 || this.supportingEvidenceScope > 10) {
      fail('reranker.supportingScope 必须是 1–10 的整数');
    }
    this.embedding = new EmbeddingIndex(knowledge, {
      // A new model gets a fresh generation directory. The old Qwen ONNX
      // vectors stay untouched and can still be used by switching backends.
      dir: this.embeddingIndexDir,
      embedTexts: (items) => this.embedTexts(items),
      modelId: this.embeddingOptions.modelId ?? (this.embeddingBackend === 'nemotron' ? 'Nemotron-3-Embed-1B-BF16' : 'Qwen3-Embedding-0.6B-ONNX'),
      dim: this.dim,
      maxLength: this.maxLength,
      maxChars: this.embeddingOptions.maxChars ?? 900,
      overlap: this.embeddingOptions.overlap ?? 120,
      provider: this.embeddingProvider,
      formatQuery: this.formatQuery,
      rerank: this.rerankerEnabled ? (query, documents) => this.rerankTexts(query, documents) : null,
      rerankCandidates: this.rerankCandidates,
      rerankRrfWeight: this.rerankRrfWeight,
      supportingEvidenceWindows: this.supportingEvidenceWindows,
      supportingEvidenceScope: this.supportingEvidenceScope,
    });
    // Keep the local Transformer runtimes warm during a browser session. The
    // manager is owned by this service so every embedding/rerank caller shares
    // the same resident process; one-shot workers remain the cold fallback.
    this.modelRuntime = new ModelRuntime(this, {
      idleMs: options.modelIdleMs ?? this.embeddingOptions?.modelIdleMs,
    });
  }

  defaultModelDir() {
    // Prefer the model copied into the workspace: the plugin must not depend
    // on CherryStudio staying installed. Keep the old CherryStudio path as a
    // compatibility fallback for installations that have not copied it yet.
    const local = path.join(this.packageDir, 'models', 'Qwen3-Embedding-0.6B-ONNX');
    const complete = (dir) => fs.existsSync(path.join(dir, 'tokenizer.json'))
      && fs.existsSync(path.join(dir, 'onnx', 'model_quantized.onnx'));
    if (complete(local)) return local;
    const base = process.env.APPDATA || process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
    const legacy = path.join(base, 'CherryStudio', 'Runtime', 'models', 'qwen3-embedding', 'onnx-community', 'Qwen3-Embedding-0.6B-ONNX');
    return complete(legacy) ? legacy : local;
  }

  modelAvailable() {
    if (this.embeddingBackend === 'nemotron') {
      return fs.existsSync(this.torchPython)
        && fs.existsSync(path.join(this.modelDir, 'config.json'))
        && fs.existsSync(path.join(this.modelDir, 'tokenizer.json'))
        && fs.existsSync(path.join(this.modelDir, 'model.safetensors'));
    }
    return fs.existsSync(path.join(this.modelDir, 'tokenizer.json')) && fs.existsSync(path.join(this.modelDir, 'onnx', 'model_quantized.onnx'));
  }

  rerankerAvailable() {
    return fs.existsSync(this.rerankerPython)
      && fs.existsSync(path.join(this.rerankerModelDir, 'config.json'))
      && fs.existsSync(path.join(this.rerankerModelDir, 'model.safetensors'))
      && fs.existsSync(path.join(this.rerankerModelDir, '1_LogitScore', 'config.json'));
  }

  mineruAvailable() {
    try {
      const executable = path.join(this.mineruDir, '.venv', 'Scripts', 'mineru-kit.exe');
      const models = path.join(this.mineruDir, 'models');
      const onnx = path.join(models, 'MinerU-4_models_onnx');
      if (!fs.statSync(executable).isFile() || !fs.statSync(onnx).isDirectory()) return false;
      if (!fs.readdirSync(onnx, { recursive: true }).some((name) => String(name).endsWith('.onnx'))) return false;
      return fs.readdirSync(models, { withFileTypes: true }).some((entry) => entry.isDirectory()
        && /^MinerU2\.5-Pro-.*-GGUF$/i.test(entry.name)
        && fs.readdirSync(path.join(models, entry.name), { recursive: true }).some((name) => String(name).endsWith('.gguf')));
    } catch {
      return false;
    }
  }

  resolvePython() {
    const dshHome = process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
    const candidates = [
      this.pythonOption,
      process.env.DSH_WORKSPACE_PYTHON,
      path.join(dshHome, 'dsh-runtimes', 'dsh-primary-runtime', 'dependencies', 'python', 'python.exe'),
    ].filter((item) => typeof item === 'string' && item.trim() !== '');
    for (const candidate of candidates) {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
    }
    fail('未找到可用的 Python 运行时。请设置 DSH_WORKSPACE_PYTHON 或插件配置中的 python 路径。');
  }

  runWorker(scriptName, args, timeoutMs = 3600000, pythonExecutable = null) {
    const script = path.join(this.workerDir, scriptName);
    const python = pythonExecutable ?? this.resolvePython();
    if (!fs.existsSync(script)) fail(`缺少 worker 脚本：${script}`);
    return new Promise((resolve, reject) => {
      let stdout = '';
      let stderr = '';
      let timedOut = false;
      const child = spawn(python, ['-X', 'utf8', script, ...args], {
        windowsHide: true,
        env: pythonWorkerEnv(this.stateDir, { PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' }),
      });
      const timer = setTimeout(() => { timedOut = true; try { child.kill(); } catch { /* already gone */ } }, timeoutMs);
      child.stdout.on('data', (chunk) => { if (stdout.length < 2000000) stdout += chunk.toString('utf8'); });
      child.stderr.on('data', (chunk) => { if (stderr.length < 2000000) stderr += chunk.toString('utf8'); });
      child.on('error', (error) => { clearTimeout(timer); reject(new Error(`无法启动本地 worker：${error.message}`)); });
      child.on('close', (code) => {
        clearTimeout(timer);
        if (code === 0) return resolve({ stdout, stderr });
        const error = new Error(`${timedOut ? '本地 worker 超时' : `本地 worker 失败（退出码 ${code}）`}：${(stderr || stdout).trim().slice(-1800)}`);
        error.stdout = stdout;
        error.stderr = stderr;
        error.code = code;
        reject(error);
      });
    });
  }

  async embedTexts(items) {
    if (this.embeddingBackend === 'nemotron') return this.embedTextsNemotron(items);
    return this.embedTextsQwen(items);
  }

  async embedTextsNemotron(items) {
    if (!this.modelAvailable()) {
      fail(`未找到本地 Nemotron 嵌入环境或模型（需要 .venv-nemotron 与完整模型文件）：${this.modelDir}。可使用 workspace_ingest 的 status 查看；模型不可用时导入与关键词检索仍可使用。`);
    }
    const dir = path.join(this.stateDir, 'embedding-nemotron');
    const tmp = path.join(dir, 'tmp');
    fs.mkdirSync(tmp, { recursive: true });
    const tag = `${process.pid}-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
    const input = path.join(tmp, `embed-${tag}.jsonl`);
    const output = path.join(tmp, `embed-${tag}.f32`);
    // Query strings are already prefixed by EmbeddingIndex.formatQuery.
    // Document chunks get the official Nemotron passage prefix here.
    const lines = items.map((item) => JSON.stringify({
      id: String(item.id),
      text: (String(item.id) === 'query' ? '' : 'passage: ') + item.text,
    }));
    fs.writeFileSync(input, lines.join('\n') + '\n', 'utf8');
    try {
      if (this.modelRuntime) {
        try {
          await this.modelRuntime.ensureWorker('embedding');
          await this.modelRuntime.request('embedding', { input, output }, this.embeddingOptions.timeoutMs ?? 6 * 60 * 60 * 1000);
          return fs.readFileSync(output);
        } catch (error) {
          // The resident path is an optimisation. Keep the one-shot worker
          // as the compatibility fallback after a lifecycle/transport error;
          // lifecycle state remains visible so a partial failure is not hidden.
          this.lastResidentEmbeddingError = String(error?.message || error);
        }
      }
      await this.runWorker('nemotron_embed_worker.py', [
        '--input', input, '--output', output, '--model-dir', this.modelDir,
        '--max-length', String(this.maxLength),
        '--batch-size', String(this.embeddingOptions.batchSize ?? 2),
      ], this.embeddingOptions.timeoutMs ?? 6 * 60 * 60 * 1000, this.torchPython);
      return fs.readFileSync(output);
    } finally {
      for (const file of [input, output]) { try { fs.rmSync(file, { force: true }); } catch { /* best-effort */ } }
    }
  }

  async embedTextsQwen(items) {
    if (!this.modelAvailable()) {
      fail(`未找到本地 Qwen3 Embedding 模型（需要 tokenizer.json 与 onnx/model_quantized.onnx）：${this.modelDir}。可使用 workspace_ingest 的 status 查看；模型不可用时 convert 导入与关键词检索仍可使用。`);
    }
    const dir = path.join(this.stateDir, 'embedding');
    const tmp = path.join(dir, 'tmp');
    fs.mkdirSync(tmp, { recursive: true });
    const tag = `${process.pid}-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
    const input = path.join(tmp, `embed-${tag}.jsonl`);
    const output = path.join(tmp, `embed-${tag}.f32`);
    fs.writeFileSync(input, items.map((item) => JSON.stringify({ id: String(item.id), text: item.text })).join('\n') + '\n', 'utf8');
    try {
      await this.runWorker('embed_worker.py', [
        '--input', input, '--output', output, '--model-dir', this.modelDir,
        '--max-length', String(this.maxLength),
        // DirectML is fastest at batches of eight on the tested GPU; keep CPU
        // defaults conservative. Both can still be overridden by config.
        '--batch-size', String(this.embeddingOptions.batchSize ?? (this.embeddingProvider === 'dml' ? 8 : 4)),
        '--threads', String(this.embeddingOptions.threads ?? (this.embeddingProvider === 'dml' ? 8 : 4)),
        '--provider', this.embeddingProvider,
      ]);
      return fs.readFileSync(output);
    } finally {
      for (const file of [input, output]) { try { fs.rmSync(file, { force: true }); } catch { /* best-effort */ } }
    }
  }

  _manifest() {
    try {
      const value = JSON.parse(fs.readFileSync(this.manifestFile, 'utf8'));
      if (value && value.version === 1 && value.sources && typeof value.sources === 'object') {
        if (!value.issues || typeof value.issues !== 'object') value.issues = {};
        return value;
      }
    } catch (error) {
      if (error?.code !== 'ENOENT') {
        const backup = `${this.manifestFile}.corrupt-${Date.now()}`;
        try { fs.copyFileSync(this.manifestFile, backup); } catch { /* best-effort */ }
      }
    }
    return { version: 1, updatedAt: null, sources: {}, issues: {}, lastRun: null };
  }

  _saveManifest(manifest) {
    manifest.updatedAt = new Date().toISOString();
    atomicJson(this.manifestFile, manifest);
  }

  _scanSource(source) {
    const absolute = path.resolve(source);
    let stat;
    try { stat = fs.statSync(absolute); } catch { fail(`源路径不存在：${source}`); }
    if (isInside(this.knowledgeRoot, absolute) || isInside(this.stateDir, absolute)) {
      fail('源路径不能位于知识库或导入状态目录内（避免循环导入）');
    }
    if (stat.isFile()) {
      const ext = path.extname(absolute).toLowerCase();
      if (!SUPPORTED_EXTENSIONS.includes(ext)) fail(`暂不支持的文件类型：${ext || '（无扩展名）'}。支持：${SUPPORTED_EXTENSIONS.join(' ')}`);
      return { files: [absolute], unsupported: [], directories: 1 };
    }
    if (!stat.isDirectory()) fail('source 必须是普通文件或目录');
    const files = [];
    const unsupported = [];
    let directories = 0;
    const visit = (dir) => {
      directories++;
      let entries;
      try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (error) { fail(`无法读取目录 ${dir}：${error.message}`); }
      entries.sort((a, b) => a.name.localeCompare(b.name));
      for (const entry of entries) {
        if (entry.name.startsWith('.') || entry.name.startsWith('~$') || entry.name.toLowerCase() === 'thumbs.db') continue;
        const absoluteEntry = path.join(dir, entry.name);
        if (entry.isSymbolicLink()) continue;
        if (entry.isDirectory()) {
          if (isInside(this.knowledgeRoot, absoluteEntry) || isInside(this.stateDir, absoluteEntry)) continue;
          visit(absoluteEntry);
        } else if (entry.isFile()) {
          const ext = path.extname(entry.name).toLowerCase();
          if (SUPPORTED_EXTENSIONS.includes(ext)) files.push(absoluteEntry);
          else if (unsupported.length < 200) unsupported.push(path.relative(absolute, absoluteEntry).split(path.sep).join('/'));
        }
      }
    };
    visit(absolute);
    if (files.length === 0) fail(`目录中没有支持的文档（扩展名：${SUPPORTED_EXTENSIONS.join(' ')}）`);
    return { files, unsupported, directories };
  }

  _sourceKey(source) {
    const absolute = path.resolve(source);
    return process.platform === 'win32' ? absolute.toLowerCase() : absolute;
  }

  _uniqueRel(manifest, collection, title, sourceSha, ownerKey) {
    const filename = sanitizeDocFilename(title);
    const stem = filename.slice(0, -3);
    const owned = new Set(Object.entries(manifest.sources)
      .filter(([key, entry]) => key !== ownerKey && entry.docRel)
      .map(([, entry]) => entry.docRel.toLowerCase()));
    const available = (candidate) => {
      if (owned.has(candidate.toLowerCase())) return false;
      return !fs.existsSync(path.resolve(this.knowledgeRoot, ...candidate.split('/')));
    };
    let candidate = `${collection}/${filename}`;
    if (available(candidate)) return candidate;
    candidate = `${collection}/${stem} (${sourceSha.slice(0, 8)}).md`;
    if (available(candidate)) return candidate;
    for (let n = 2; n < 10000; n++) {
      candidate = `${collection}/${stem} (${sourceSha.slice(0, 8)}-${n}).md`;
      if (available(candidate)) return candidate;
    }
    fail('无法为导入文档分配唯一文件名');
  }

  _writeTarget(rel, content) {
    const target = path.resolve(this.knowledgeRoot, ...rel.split('/'));
    if (!isInside(this.knowledgeRoot, target)) fail('目标路径越出知识库根目录');
    fs.mkdirSync(path.dirname(target), { recursive: true });
    const tmp = path.join(path.dirname(target), `.workspace-import-${process.pid}-${Date.now()}-${crypto.randomBytes(3).toString('hex')}.tmp`);
    try {
      fs.writeFileSync(tmp, content, 'utf8');
      fs.renameSync(tmp, target);
    } finally {
      try { fs.rmSync(tmp, { force: true }); } catch { /* best-effort */ }
    }
  }

  async convert(options = {}) {
    const started = Date.now();
    if (typeof options.source !== 'string' || options.source.trim() === '') fail('source 必须是非空字符串（本地文件或目录的绝对路径）');
    const sourceInput = options.source.trim();
    const collection = sanitizeCollectionName(options.collection ?? '导入');
    const force = options.force === true;
    const overwrite = options.overwrite === true;
    const ocr = options.ocr === true;
    const acceptQuality = options.acceptQuality === true;
    let limit = 5000;
    if (options.limit !== undefined) {
      if (!Number.isInteger(options.limit) || options.limit < 1 || options.limit > 5000) fail('limit 必须是 1–5000 的整数');
      limit = options.limit;
    }
    if (!fs.existsSync(path.join(this.workerDir, 'extract_worker.py'))) fail('插件缺少 py/extract_worker.py');
    this.resolvePython();
    const scanned = this._scanSource(sourceInput);
    const planned = scanned.files.slice(0, limit);
    const manifest = this._manifest();
    const summary = {
      action: 'converted', source: path.resolve(sourceInput), collection, scanned: scanned.files.length,
      ocr: ocr ? 'force' : 'auto',
      processed: planned.length, unchanged: 0, imported: 0, updated: 0, duplicates: 0, conflicts: 0, failed: 0, blocked: 0,
      not_processed_due_to_limit: scanned.files.length - planned.length,
      unsupported_files_skipped: scanned.unsupported.length, unsupported_examples: scanned.unsupported.slice(0, 20),
      results: [], issues: [],
    };
    const needExtract = [];
    const staging = path.join(this.stateDir, 'tmp', `convert-${process.pid}-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`);
    for (const file of planned) {
      const key = this._sourceKey(file);
      const extension = path.extname(file).toLowerCase();
      const existing = manifest.sources[key];
      let sourceSha;
      try { sourceSha = fileSha256(file); } catch (error) {
        summary.failed++;
        const reason = `无法读取源文件：${error.message}`;
        summary.issues.push({ source: file, action: 'failed', reason });
        manifest.issues[key] = { kind: 'failed', sourcePath: file, reason, at: new Date().toISOString() };
        continue;
      }
      if (existing && !force && existing.sourceSha256 === sourceSha && existing.extractorVersion === INGEST_VERSION) {
        if (existing.duplicate_of) {
          if (fs.existsSync(path.resolve(this.knowledgeRoot, ...existing.duplicate_of.split('/')))) {
            summary.unchanged++;
            summary.results.push({ source: file, action: 'unchanged', duplicate_of: existing.duplicate_of });
            delete manifest.issues[key];
            continue;
          }
        } else if (existing.docRel) {
          const target = path.resolve(this.knowledgeRoot, ...existing.docRel.split('/'));
          if (fs.existsSync(target)) {
            const currentSha = fileSha256(target);
            if (currentSha === existing.outputSha256) {
              summary.unchanged++;
              summary.results.push({ source: file, action: 'unchanged', path: existing.docRel });
              delete manifest.issues[key];
              continue;
            }
            if (!overwrite) {
              summary.conflicts++;
              const reason = '源文件未变化，但知识库中的目标文档已被手动修改；未覆盖。确需覆盖请传 force:true 或 overwrite:true。';
              summary.results.push({ source: file, action: 'conflict', path: existing.docRel, reason });
              summary.issues.push({ source: file, action: 'conflict', path: existing.docRel, reason });
              manifest.issues[key] = { kind: 'conflict', sourcePath: file, docRel: existing.docRel, reason, at: new Date().toISOString() };
              continue;
            }
          }
        }
      }
      if (existing && !existing.duplicate_of && existing.docRel && fs.existsSync(path.resolve(this.knowledgeRoot, ...existing.docRel.split('/')))
        && existing.outputSha256 !== fileSha256(path.resolve(this.knowledgeRoot, ...existing.docRel.split('/'))) && !force && !overwrite) {
        summary.conflicts++;
        const reason = '源文件已变化，但目标文档有手动修改；未自动覆盖。确需覆盖请传 overwrite:true。';
        summary.results.push({ source: file, action: 'conflict', path: existing.docRel, reason });
        summary.issues.push({ source: file, action: 'conflict', path: existing.docRel, reason });
        manifest.issues[key] = { kind: 'conflict', sourcePath: file, docRel: existing.docRel, reason, at: new Date().toISOString() };
        continue;
      }
      needExtract.push({ file, key, extension, existing, sourceSha });
    }
    try {
      if (needExtract.length > 0) {
        fs.mkdirSync(staging, { recursive: true });
        const jobsFile = path.join(staging, 'jobs.jsonl');
        const resultsFile = path.join(staging, 'results.jsonl');
        fs.writeFileSync(jobsFile, needExtract.map((item, index) => JSON.stringify({
          id: String(index), sourcePath: item.file, extension: item.extension,
          outPath: path.join(staging, `raw-${index}.txt`),
          ocr, mineruDir: this.mineruDir, mineruApiUrl: this.modelRuntime?.mineruUrl ?? null,
        })).join('\n') + '\n', 'utf8');
        let workerError = null;
        try {
          await this.runWorker('extract_worker.py', ['--input', jobsFile, '--output', resultsFile], this.extractTimeoutMs);
        } catch (error) { workerError = error; }
        const byId = new Map();
        if (fs.existsSync(resultsFile)) {
          for (const line of fs.readFileSync(resultsFile, 'utf8').split('\n')) {
            if (!line.trim()) continue;
            try { const parsed = JSON.parse(line); byId.set(String(parsed.id), parsed); } catch { /* incomplete trailing line */ }
          }
        }
        for (let index = 0; index < needExtract.length; index++) {
          const item = needExtract[index];
          const { file, key, existing } = item;
          const now = new Date().toISOString();
          const result = byId.get(String(index));
          const rawPath = path.join(staging, `raw-${index}.txt`);
          if (!result || result.ok !== true || !fs.existsSync(rawPath)) {
            summary.failed++;
            const reason = result?.error || workerError?.message || '提取 worker 未返回该文件的结果';
            summary.results.push({ source: file, action: 'failed', reason });
            summary.issues.push({ source: file, action: 'failed', reason });
            manifest.issues[key] = { kind: 'failed', sourcePath: file, reason, at: now };
            this._saveManifest(manifest);
            continue;
          }
          try {
            const rawExtracted = fs.readFileSync(rawPath, 'utf8');
            if (rawExtracted.trim() === '') throw new Error('提取结果为空');
            const fallback = path.basename(file).replace(/\.[^.]+$/, '').replace(/_/g, ' ');
            const title = cleanTitle(result.title, fallback);
            // --- quality preflight before any target is written -----------------
            const preflight = preflightText(rawExtracted, { pages: result.pages, extractor: result.extractor });
            if (preflight.verdict === 'blocked' && !acceptQuality) {
              const pendingId = this._pendingId(key);
              const pending = {
                id: pendingId, createdAt: now, updatedAt: now, key, source: path.resolve(file), collection, title,
                pages: result.pages ?? null, extractor: result.extractor || '',
                issues: preflight.issues, preflight,
              };
              atomicJson(path.join(this.stateDir, 'quality-pending', `${pendingId}.json`), pending);
              const reason = `入库前质量预检未通过：${preflight.issues.filter((issue) => issue.severity === 'high').map((issue) => issue.title).join('；') || '疑似抽取内容异常'}`;
              summary.blocked++;
              summary.results.push({ source: file, action: 'blocked', title, pendingId, issues: preflight.issues, reason });
              summary.issues.push({ source: file, action: 'blocked', pendingId, reason });
              manifest.issues[key] = { kind: 'blocked', sourcePath: file, pendingId, reason, at: now };
              this._saveManifest(manifest);
              continue;
            }
            // Normalize only the five confirmed-safe rules; keep a record of what changed.
            const normalized = normalizeText(rawExtracted, SAFE_RULE_IDS);
            const cleaned = normalized.applied.filter((item) => item.count > 0).map((item) => ({ id: item.id, count: item.count }));
            const raw = normalized.text;
            const bodySha = sha256(raw);
            // Exact content duplicates that came from a different source file.
            let duplicateOf = null;
            for (const [otherKey, other] of Object.entries(manifest.sources)) {
              if (otherKey === key || other.duplicate_of || !other.docRel || other.bodySha256 !== bodySha) continue;
              if (fs.existsSync(path.resolve(this.knowledgeRoot, ...other.docRel.split('/')))) { duplicateOf = other.docRel; break; }
            }
            if (duplicateOf) {
              manifest.sources[key] = {
                sourcePath: path.resolve(file), sourceSha256: item.sourceSha, extractorVersion: INGEST_VERSION,
                duplicate_of: duplicateOf, bodySha256: bodySha, title, checkedAt: now,
              };
              delete manifest.issues[key];
              this._saveManifest(manifest);
              summary.duplicates++;
              summary.results.push({ source: file, action: 'duplicate', duplicate_of: duplicateOf, title });
              try { fs.rmSync(path.join(this.stateDir, 'quality-pending', `${this._pendingId(key)}.json`), { force: true }); } catch { /* best-effort */ }
              continue;
            }
            let rel;
            if (existing?.docRel && !existing.duplicate_of) rel = existing.docRel;
            else rel = this._uniqueRel(manifest, collection, title, item.sourceSha, key);
            const doc = importedMarkdown({ title, raw, sourcePath: path.resolve(file), collection, sourceSha: item.sourceSha, result, importedAt: now });
            this._writeTarget(rel, doc);
            const finalSha = sha256(doc);
            const wasExisting = Boolean(existing?.docRel && !existing.duplicate_of);
            manifest.sources[key] = {
              sourcePath: path.resolve(file), sourceSha256: item.sourceSha, sourceBytes: fs.statSync(file).size,
              extractorVersion: INGEST_VERSION, docRel: rel, title, chars: raw.length, pages: result.pages ?? null,
              author: result.author || '', extractor: result.extractor || '', bodySha256: bodySha,
              outputSha256: finalSha, importedAt: existing?.importedAt ?? now, updatedAt: now,
              warnings: result.warnings ?? [],
            };
            delete manifest.issues[key];
            this._saveManifest(manifest);
            this.knowledge.invalidate(rel);
            if (existing?.docRel && existing.docRel !== rel) this.knowledge.invalidate(existing.docRel);
            try { fs.rmSync(path.join(this.stateDir, 'quality-pending', `${this._pendingId(key)}.json`), { force: true }); } catch { /* best-effort */ }
            if (this.quality && typeof this.quality.recordImport === 'function') {
              try {
                await this.quality.recordImport(rel, preflight, { source: path.resolve(file), cleaned, acceptedRisk: acceptQuality });
              } catch { /* the review record must never block an already-written document */ }
            }
            const action = wasExisting ? 'updated' : 'imported';
            summary[action === 'updated' ? 'updated' : 'imported']++;
            summary.results.push({ source: file, action, path: rel, title, chars: raw.length, pages: result.pages ?? null,
              extractor: result.extractor || '', ocr: result.ocr === true, warnings: result.warnings ?? [], cleaned,
              quality: { verdict: preflight.verdict, acceptedRisk: acceptQuality } });
          } catch (error) {
            summary.failed++;
            const reason = `${typeName(error)}: ${error.message}`;
            summary.results.push({ source: file, action: 'failed', reason });
            summary.issues.push({ source: file, action: 'failed', reason });
            manifest.issues[key] = { kind: 'failed', sourcePath: file, reason, at: now };
            this._saveManifest(manifest);
          }
        }
      }
    } finally {
      try { fs.rmSync(staging, { recursive: true, force: true }); } catch { /* best-effort */ }
    }
    summary.took_ms = Date.now() - started;
    manifest.lastRun = {
      at: new Date().toISOString(), source: summary.source, collection,
      ocr: summary.ocr,
      scanned: summary.scanned, imported: summary.imported, updated: summary.updated,
      unchanged: summary.unchanged, duplicates: summary.duplicates, conflicts: summary.conflicts, failed: summary.failed,
      blocked: summary.blocked,
    };
    this._saveManifest(manifest);
    await this.knowledge.refresh();
    return summary;
  }

  // ---- quality gate: pending blocked imports ------------------------------

  _pendingId(key) { return `pending-${sha256(key).slice(0, 12)}`; }

  _readQualityPending(id) {
    if (!/^[a-zA-Z0-9_-]+$/.test(String(id))) return null;
    const file = path.join(this.stateDir, 'quality-pending', `${id}.json`);
    try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
  }

  /** Accept the preflight risk for one blocked import and re-run the ordinary import. */
  async acceptQualityPending(id) {
    const pending = this._readQualityPending(id);
    if (!pending) fail('待审导入记录不存在或已被处理');
    return this.convert({ source: pending.source, collection: pending.collection, acceptQuality: true });
  }

  /** Retry extraction with forced OCR; remains pending if the new text is still blocked. */
  async retryQualityPending(id) {
    const pending = this._readQualityPending(id);
    if (!pending) fail('待审导入记录不存在或已被处理');
    return this.convert({ source: pending.source, collection: pending.collection, ocr: true });
  }

  /** Discard a blocked import without touching the knowledge base; clear its manifest issue. */
  async discardQualityPending(id) {
    const pending = this._readQualityPending(id);
    if (!pending) fail('待审导入记录不存在或已被处理');
    const manifest = this._manifest();
    const issue = manifest.issues?.[pending.key];
    if (issue && issue.kind === 'blocked' && issue.pendingId === id) {
      delete manifest.issues[pending.key];
      this._saveManifest(manifest);
    }
    try { fs.rmSync(path.join(this.stateDir, 'quality-pending', `${id}.json`), { force: true }); } catch { /* best-effort */ }
    return { discarded: true, pendingId: id, source: pending.source };
  }

  async rerankTexts(query, documents) {
    if (!this.rerankerAvailable()) {
      fail(`未找到本地 Qwen3-Reranker-0.6B 环境或模型：${this.rerankerModelDir}。可使用 workspace_ingest 的 status 查看。`);
    }
    const dir = path.join(this.stateDir, 'rerank-tmp');
    fs.mkdirSync(dir, { recursive: true });
    const tag = `${process.pid}-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
    const input = path.join(dir, `rerank-${tag}.json`);
    const output = path.join(dir, `rerank-${tag}.out.json`);
    fs.writeFileSync(input, JSON.stringify({ query, documents }), 'utf8');
    try {
      if (this.modelRuntime && this.rerankerEnabled) {
        try {
          await this.modelRuntime.ensureWorker('reranker');
          await this.modelRuntime.request('reranker', { input, output }, this.embeddingOptions.rerankTimeoutMs ?? 60 * 60 * 1000);
          const result = JSON.parse(fs.readFileSync(output, 'utf8'));
          if (!result?.ok || !Array.isArray(result.scores) || result.scores.length !== documents.length) {
            fail('Qwen3 reranker 返回的分数数量或格式异常');
          }
          return result.scores;
        } catch (error) {
          this.lastResidentRerankError = String(error?.message || error);
        }
      }
      await this.runWorker('nemotron_rerank_worker.py', [
        '--input', input, '--output', output, '--model-dir', this.rerankerModelDir,
        '--max-length', String(this.rerankerMaxLength),
        '--batch-size', String(this.rerankBatchSize),
      ], this.embeddingOptions.rerankTimeoutMs ?? 60 * 60 * 1000, this.rerankerPython);
      const result = JSON.parse(fs.readFileSync(output, 'utf8'));
      if (!result?.ok || !Array.isArray(result.scores) || result.scores.length !== documents.length) {
        fail('Qwen3 reranker 返回的分数数量或格式异常');
      }
      return result.scores;
    } finally {
      for (const file of [input, output]) { try { fs.rmSync(file, { force: true }); } catch { /* best-effort */ } }
    }
  }

  async status() {
    const manifest = this._manifest();
    const entries = Object.entries(manifest.sources ?? {});
    const unique = entries.filter(([, entry]) => entry.docRel && !entry.duplicate_of);
    const missing = [];
    const modified = [];
    for (const [, entry] of unique) {
      const target = path.resolve(this.knowledgeRoot, ...entry.docRel.split('/'));
      if (!fs.existsSync(target)) { missing.push(entry.docRel); continue; }
      try { if (fileSha256(target) !== entry.outputSha256) modified.push(entry.docRel); } catch { modified.push(entry.docRel); }
    }
    let pythonAvailable = false;
    try { pythonAvailable = Boolean(this.resolvePython()); } catch { pythonAvailable = false; }
    const embedding = this.embedding.status();
    embedding.python_available = pythonAvailable;
    embedding.model_available = this.modelAvailable();
    embedding.model_dir = this.modelDir;
    embedding.backend = this.embeddingBackend;
    embedding.lifecycle = this.modelRuntime?.snapshot('embedding') ?? null;
    embedding.reranker = {
      enabled: this.rerankerEnabled,
      available: this.rerankerAvailable(),
      model_id: 'Qwen3-Reranker-0.6B',
      model_dir: this.rerankerModelDir,
      max_length: this.rerankerMaxLength,
      candidates: this.rerankCandidates,
      rrf_weight: this.rerankRrfWeight,
      supporting_windows: this.supportingEvidenceWindows,
      supporting_scope: this.supportingEvidenceScope,
      lifecycle: this.modelRuntime?.snapshot('reranker') ?? null,
    };
    const ocrAvailable = this.mineruAvailable();
    const issues = Object.values(manifest.issues ?? {}).slice(-100).map((issue) => ({
      kind: issue.kind, source: issue.sourcePath, path: issue.docRel ?? null, reason: issue.reason, at: issue.at,
    }));
    const ocr = {
      enabled: true,
      available: ocrAvailable,
      engine: 'MinerU 4.4.6 local (ONNX + llama.cpp VLM)',
      tier: 'standard',
      directory: this.mineruDir,
      executable: path.join(this.mineruDir, '.venv', 'Scripts', 'mineru-kit.exe'),
      default_mode: 'auto-fallback-on-scanned-pdf',
      force_option: 'ocr:true',
      lifecycle: this.modelRuntime?.snapshot('ocr') ?? null,
    };
    return {
      action: 'status', root: this.knowledgeRoot, state_dir: this.stateDir, extractor_version: INGEST_VERSION,
      supported_extensions: SUPPORTED_EXTENSIONS,
      imported_documents: unique.length,
      duplicate_source_files: entries.filter(([, entry]) => entry.duplicate_of).length,
      missing_documents: missing.slice(0, 100), modified_documents: modified.slice(0, 100),
      issues,
      last_run: manifest.lastRun ?? null, embedding, updated_at: manifest.updatedAt ?? null,
      ocr,
      runtime_guidance: runtimeHints({ embedding, ocr, issues }),
    };
  }
}

function typeName(error) {
  return error?.name && error.name !== 'Error' ? error.name : 'Error';
}
