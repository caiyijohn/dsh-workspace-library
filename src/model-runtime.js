/**
 * Session-scoped model lifecycles for the local knowledge stack.
 *
 * Embedding and reranker workers stay warm while the Knowledge Browser is in
 * use and are stopped after it has been absent for `modelIdleMs`. MinerU is
 * different: its server is started only for an import job and stopped in a
 * finally block. All processes are local children of this plugin; no data is
 * sent anywhere. A small state machine is exposed to the UI so it never shows
 * a loaded indicator for a model that is merely installed on disk.
 */
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';

import { pythonWorkerEnv } from './worker-env.js';

const DEFAULT_IDLE_MS = 5 * 60 * 1000;
const WORKER_READY_TIMEOUT_MS = 3 * 60 * 1000;
const MINERU_READY_TIMEOUT_MS = 3 * 60 * 1000;

function localPort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close((error) => (error ? reject(error) : resolve(port)));
    });
  });
}

function errorText(error) {
  return String(error?.message || error || '未知错误');
}

function stateFor(status) {
  return {
    state: 'unloaded', pid: null, error: null, startedAt: null, readyAt: null,
    lastUsedAt: null, loadMs: null, ...status,
  };
}

export class ModelRuntime {
  constructor(ingest, options = {}) {
    this.ingest = ingest;
    this.idleMs = Number(options.idleMs ?? process.env.DSH_WORKSPACE_MODEL_IDLE_MS ?? DEFAULT_IDLE_MS);
    if (!Number.isFinite(this.idleMs) || this.idleMs < 10000) this.idleMs = DEFAULT_IDLE_MS;
    this.browserPresent = false;
    this.lastBrowserAt = 0;
    this.importActive = false;
    this.disposed = false;
    this._warmPromise = null;
    this._stopPromise = null;
    this._mineruOp = null;
    this._mineruChild = null;
    this._mineruStopPromise = null;
    this.mineruUrl = null;
    this._readyTimeout = WORKER_READY_TIMEOUT_MS;
    this.workers = {
      embedding: this._blankWorker('embedding'),
      reranker: this._blankWorker('reranker'),
    };
    this.mineru = { state: 'stopped', running: false, pid: null, error: null, startedAt: null, readyAt: null };
    this._heartbeat = setInterval(() => { void this._tick(); }, Math.min(15000, Math.max(1000, Math.floor(this.idleMs / 3))));
    this._heartbeat.unref?.();
  }

  _blankWorker(kind) {
    return {
      kind, state: 'unloaded', child: null, pid: null, error: null, startedAt: null, readyAt: null,
      lastUsedAt: null, loadMs: null, pending: new Map(), startPromise: null,
    };
  }

  snapshot(kind) {
    const value = kind === 'ocr' || kind === 'mineru' ? this.mineru : this.workers[kind];
    return {
      state: value.state, pid: value.pid ?? null, error: value.error ?? null,
      startedAt: value.startedAt ?? null, readyAt: value.readyAt ?? null,
      lastUsedAt: value.lastUsedAt ? new Date(value.lastUsedAt).toISOString() : null,
      loadMs: value.loadMs ?? null, idleMs: this.idleMs,
    };
  }

  lifecycleEnabled() {
    return this.ingest.embeddingBackend === 'nemotron';
  }

  async initialize() {
    // MinerU is deliberately stopped at startup. The previous plugin version
    // used a detached global MinerU service; this session owns only children
    // it starts itself, so it does not stop unrelated user processes.
    this.mineru.state = 'stopped'; this.mineru.running = false;
    this.mineru.pid = null; this.mineru.error = null; this.mineruUrl = null;
  }

  _mineruEnv() {
    const root = this.ingest.mineruDir;
    const join = (...parts) => path.join(root, ...parts);
    const dirs = [join('config'), join('.cache', 'modelscope'), join('.cache', 'huggingface'), join('.cache', 'tmp')];
    for (const dir of dirs) { try { fs.mkdirSync(dir, { recursive: true }); } catch { /* the CLI reports real errors */ } }
    const env = {
      ...process.env,
      MINERU_HOME: join('config'), MINERU_CONFIG: join('config', 'config.yaml'),
      MINERU_MODEL_BASE_DIR: join('models'), MINERU_MODEL_SOURCE: 'modelscope', MINERU_TELEMETRY_DISABLED: '1',
      PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8', MODELSCOPE_CACHE: join('.cache', 'modelscope'),
      HF_HOME: join('.cache', 'huggingface'), XDG_CACHE_HOME: join('.cache'), TORCH_HOME: join('.cache', 'torch'),
      UV_CACHE_DIR: join('.cache', 'uv'), UV_PYTHON_INSTALL_DIR: join('python'), UV_PYTHON_BIN_DIR: join('bin'),
      TEMP: join('.cache', 'tmp'), TMP: join('.cache', 'tmp'),
      PATH: `${join('.venv', 'Scripts')};${process.env.PATH || ''}`,
    };
    return env;
  }

  _mineruArgs(port) {
    const root = this.ingest.mineruDir;
    const uploads = path.join(root, '.cache', 'tmp', 'api-uploads');
    fs.mkdirSync(uploads, { recursive: true });
    return [
      'api-server', '--host', '127.0.0.1', '--port', String(port),
      '--tier', 'standard', '--disable-image-analysis', '--preload-models',
      '--concurrency', '1', '--task-timeout', '3600', '--retention-seconds', '60', '--upload-dir', uploads,
    ];
  }

  async _mineruHealth(apiUrl) {
    try {
      const response = await fetch(`${apiUrl}/v1/health`, { signal: AbortSignal.timeout(2000) });
      if (!response.ok) return null;
      const body = await response.json();
      return body?.status === 'ok' ? body : null;
    } catch {
      return null;
    }
  }

  async _killMineruTree(child) {
    if (!child || child.exitCode !== null) return;
    const exited = new Promise((resolve) => {
      let done = false;
      const finish = () => { if (done) return; done = true; clearTimeout(timer); resolve(); };
      child.once('exit', finish);
      const timer = setTimeout(finish, 10000);
      timer.unref?.();
    });
    if (process.platform === 'win32' && child.pid) {
      await new Promise((resolve) => {
        let killer;
        try {
          killer = spawn('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
        } catch { resolve(); return; }
        killer.once('error', resolve);
        killer.once('exit', resolve);
      });
    }
    if (child.exitCode === null) { try { child.kill(); } catch { /* already gone */ } }
    await exited;
  }

  async _tick() {
    if (this.disposed) return;
    if (this.browserPresent && Date.now() - this.lastBrowserAt >= this.idleMs) this.browserPresent = false;
    const lastWorkerUse = Math.max(0, ...Object.values(this.workers).map((worker) => worker.lastUsedAt || 0));
    const lastActivity = Math.max(this.lastBrowserAt || 0, lastWorkerUse);
    const idle = !this.importActive && lastActivity > 0 && Date.now() - lastActivity >= this.idleMs
      && Object.values(this.workers).every((worker) => worker.pending.size === 0);
    if (idle) {
      this._warmPromise = null;
      if (Object.values(this.workers).some((worker) => worker.child)) await this._stopResident('idle-timeout');
    }
    // A worker launch can fail transiently; browser polling retries only while
    // the user is still present, never forever in the background.
  }

  touchBrowser() {
    this.lastBrowserAt = Date.now();
    this.browserPresent = true;
    if (!this.importActive) this.warmBrowser().catch(() => { /* exposed by lifecycle state */ });
  }

  heartbeat() {
    this.lastBrowserAt = Date.now();
    this.browserPresent = true;
    return this.snapshotAll();
  }

  leaveBrowser() {
    this.browserPresent = false;
    this.lastBrowserAt = Date.now();
    void this._tick();
    return this.snapshotAll();
  }

  warmBrowser() {
    this.browserPresent = true;
    this.lastBrowserAt = Date.now();
    if (this.disposed || this.importActive) return Promise.resolve();
    if (this._warmPromise) return this._warmPromise;
    if (this._stopPromise) {
      const waiting = this._stopPromise.then(() => {
        if (this._warmPromise === waiting) this._warmPromise = null;
        return this.warmBrowser();
      });
      this._warmPromise = waiting;
      waiting.catch(() => { if (this._warmPromise === waiting) this._warmPromise = null; });
      return waiting;
    }
    const work = (async () => {
      if (!this.lifecycleEnabled() || !this.ingest.modelAvailable()) return;
      await this._startWorker('embedding');
      if (this.importActive || this.disposed) return;
      if (!this.ingest.rerankerEnabled || !this.ingest.rerankerAvailable()) return;
      await this._startWorker('reranker');
    })();
    this._warmPromise = work;
    work.then(() => { if (this._warmPromise === work) this._warmPromise = null; }, () => { if (this._warmPromise === work) this._warmPromise = null; });
    return work;
  }

  /** Lazily start a resident worker for a CLI/tool request, sharing the same
   * process and idle policy with browser-triggered warm-up. */
  async ensureWorker(kind) {
    if (!['embedding', 'reranker'].includes(kind)) throw new Error(`未知的模型类型：${kind}`);
    return this._startWorker(kind);
  }

  async _startWorker(kind) {
    const worker = this.workers[kind];
    if (worker.state === 'ready' && worker.child) return worker;
    if (worker.startPromise) return worker.startPromise;
    const embed = kind === 'embedding';
    if (embed ? !this.ingest.modelAvailable() : !this.ingest.rerankerAvailable()) {
      worker.state = 'error'; worker.error = embed ? '本地嵌入模型或运行环境不可用' : '本地重排模型或运行环境不可用';
      throw new Error(worker.error);
    }
    worker.state = 'loading'; worker.error = null; worker.startedAt = new Date().toISOString(); worker.readyAt = null;
    const script = path.join(this.ingest.workerDir, embed ? 'nemotron_embed_service.py' : 'nemotron_rerank_service.py');
    const python = embed ? this.ingest.torchPython : this.ingest.rerankerPython;
    const args = embed
      ? ['--model-dir', this.ingest.modelDir, '--max-length', String(this.ingest.maxLength), '--batch-size', String(this.ingest.embeddingOptions.batchSize ?? 2)]
      : ['--model-dir', this.ingest.rerankerModelDir, '--max-length', String(this.ingest.rerankerMaxLength), '--batch-size', String(this.ingest.rerankBatchSize)];
    const start = new Promise((resolve, reject) => {
      let child;
      try {
        child = spawn(python, ['-X', 'utf8', script, ...args], {
          windowsHide: true,
          env: pythonWorkerEnv(this.ingest.stateDir, { PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' }),
          stdio: ['pipe', 'pipe', 'pipe'],
        });
      } catch (error) { worker.state = 'error'; worker.error = errorText(error); reject(error); return; }
      worker.child = child; worker.pid = child.pid;
      // A worker that dies between ready checks can make stdin emit EPIPE.
      // Consume that stream error; the pending requests are rejected by exit.
      child.stdin.on('error', () => { /* handled through child exit */ });
      let stdoutBuffer = '';
      let stderr = '';
      let finished = false;
      const finishStart = (error, value = null) => {
        if (finished) return; finished = true; clearTimeout(timer);
        if (error) { reject(error); } else resolve(value);
      };
      const timer = setTimeout(() => {
        const error = new Error(`${embed ? '嵌入' : '重排'}模型加载超时`);
        worker.state = 'error'; worker.error = error.message;
        try { child.kill(); } catch { /* gone */ }
        finishStart(error);
      }, this._readyTimeout);
      timer.unref?.();
      child.stderr.on('data', (chunk) => { if (stderr.length < 16384) stderr += chunk.toString('utf8'); });
      child.stdout.on('data', (chunk) => {
        stdoutBuffer += chunk.toString('utf8');
        while (true) {
          const nl = stdoutBuffer.indexOf('\n');
          if (nl < 0) break;
          const line = stdoutBuffer.slice(0, nl).trim(); stdoutBuffer = stdoutBuffer.slice(nl + 1);
          if (!line.startsWith('{')) continue;
          let message;
          try { message = JSON.parse(line); } catch { continue; }
          if (message.type === 'ready' && !finished) {
            worker.state = 'ready'; worker.pid = message.pid ?? child.pid; worker.readyAt = new Date().toISOString(); worker.loadMs = message.load_ms ?? null;
            finishStart(null, worker);
          } else if (message.type === 'fatal') {
            const error = new Error(message.error || `${kind} 模型服务启动失败`);
            if (worker.state !== 'error') { worker.state = 'error'; worker.error = error.message; }
            finishStart(error);
          } else if (message.type === 'result' && message.id !== undefined) {
            const pending = worker.pending.get(message.id); if (!pending) continue;
            worker.pending.delete(message.id); clearTimeout(pending.timer);
            if (message.ok) pending.resolve(message);
            else pending.reject(new Error(message.error || '本地模型请求失败'));
          }
        }
      });
      child.once('error', (error) => {
        if (worker.child === child) { worker.child = null; worker.pid = null; worker.state = 'error'; worker.error = `无法启动本地模型：${errorText(error)}`; }
        for (const pending of worker.pending.values()) { clearTimeout(pending.timer); pending.reject(new Error(worker.error)); }
        worker.pending.clear();
        finishStart(new Error(worker.error));
      });
      child.once('exit', (code, signal) => {
        if (worker.child !== child) return;
        const wasStopping = worker.state === 'stopping';
        worker.child = null; worker.pid = null;
        if (wasStopping) { worker.state = 'unloaded'; worker.error = null; }
        else {
          const message = `${embed ? '嵌入' : '重排'}模型进程已退出（code=${code ?? 'null'}${signal ? `, signal=${signal}` : ''}）${stderr.trim() ? `：${stderr.trim().slice(-500)}` : ''}`;
          worker.state = 'error'; worker.error = message;
        }
        for (const pending of worker.pending.values()) { clearTimeout(pending.timer); pending.reject(new Error(worker.error || '模型进程已退出')); }
        worker.pending.clear();
        finishStart(new Error(worker.error || '模型进程在加载完成前退出'));
      });
    });
    worker.startPromise = start;
    start.then(() => { if (worker.startPromise === start) worker.startPromise = null; }, () => { if (worker.startPromise === start) worker.startPromise = null; });
    return start;
  }

  async request(kind, payload, timeoutMs = 60 * 60 * 1000) {
    const worker = this.workers[kind];
    if (worker.state !== 'ready' || !worker.child) throw new Error(`${kind === 'embedding' ? '嵌入' : '重排'}模型服务未就绪`);
    const id = crypto.randomUUID();
    worker.lastUsedAt = Date.now();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { worker.pending.delete(id); reject(new Error(`${kind === 'embedding' ? '嵌入' : '重排'}请求超时`)); }, Math.max(1000, timeoutMs));
      timer.unref?.();
      worker.pending.set(id, { resolve, reject, timer });
      try {
        worker.child.stdin.write(`${JSON.stringify({ id, ...payload })}\n`, (error) => {
          if (!error) return;
          const pending = worker.pending.get(id);
          if (!pending) return;
          worker.pending.delete(id); clearTimeout(pending.timer);
          pending.reject(new Error(`无法向本地模型发送请求：${errorText(error)}`));
        });
      }
      catch (error) { worker.pending.delete(id); clearTimeout(timer); reject(new Error(`无法向本地模型发送请求：${errorText(error)}`)); }
    });
  }

  async _stopWorker(kind) {
    const worker = this.workers[kind];
    if (!worker) return;
    const child = worker.child;
    if (!child) {
      if (worker.state !== 'error') worker.state = 'unloaded';
      worker.pid = null;
      return;
    }
    const previous = worker.state;
    worker.state = 'stopping';
    for (const pending of worker.pending.values()) { clearTimeout(pending.timer); pending.reject(new Error('本地模型正在卸载')); }
    worker.pending.clear();
    await new Promise((resolve) => {
      let done = false;
      const finish = () => { if (done) return; done = true; clearTimeout(soft); clearTimeout(hard); resolve(); };
      child.once('exit', finish);
      try { child.stdin.end(); } catch { /* fall through to kill */ }
      // A short graceful exit lets Python close CUDA cleanly. If it is busy,
      // terminate after a short grace period rather than wait for an inference.
      const soft = setTimeout(() => { if (!done) { try { child.kill(); } catch { /* gone */ } } }, 1800);
      const hard = setTimeout(() => { try { child.kill(); } catch { /* gone */ } finish(); }, 5000);
      soft.unref?.(); hard.unref?.();
    });
    if (worker.child === child) { worker.child = null; worker.pid = null; }
    worker.state = worker.state === 'error' ? 'error' : 'unloaded';
    if (previous !== 'error') worker.error = null;
    worker.lastUsedAt = 0;
  }

  async _stopResident() {
    if (this._stopPromise) return this._stopPromise;
    this._stopPromise = (async () => {
      await this._stopWorker('reranker');
      await this._stopWorker('embedding');
      this._warmPromise = null;
    })();
    try { await this._stopPromise; } finally { this._stopPromise = null; }
  }

  async beginImport() {
    this.importActive = true;
    await this._stopWorker('reranker');
    await this._startMineru();
  }

  async endExtraction() {
    await this._stopMineru();
  }

  async finishImport() {
    try { await this._stopMineru(); }
    finally {
      this.importActive = false;
      if (this.browserPresent && Date.now() - this.lastBrowserAt < this.idleMs) {
        this.warmBrowser().catch(() => { /* surfaced through lifecycle state */ });
      }
    }
  }

  /** Accumulate OCR-busy time; safely restart MinerU between documents after 20 minutes. */
  async noteOcrBusy(elapsedMs) {
    const ms = Number(elapsedMs);
    if (!Number.isFinite(ms) || ms <= 0) return { restarted: false, busyMs: Number(this.ocrBusyMs || 0) };
    this.ocrBusyMs = Number(this.ocrBusyMs || 0) + ms;
    const limit = 20 * 60 * 1000;
    if (!this.importActive || this.ocrBusyMs < limit) return { restarted: false, busyMs: this.ocrBusyMs };
    await this._stopMineruInternal('busy-restart');
    this.ocrBusyMs = 0;
    await this._startMineru();
    return { restarted: true, busyMs: 0 };
  }

  async _startMineru() {
    if (this._mineruStopPromise) await this._mineruStopPromise;
    if (this._mineruOp) return this._mineruOp;
    this._mineruOp = (async () => {
      if (!this.ingest.mineruAvailable()) throw new Error('本地 MinerU 程序或模型不完整');
      if (this._mineruChild) {
        if (this.mineru.state === 'ready') return;
        if (this.mineru.state === 'starting') throw new Error('MinerU 服务正在启动');
      }
      const port = await localPort();
      const apiUrl = `http://127.0.0.1:${port}`;
      const executable = path.join(this.ingest.mineruDir, '.venv', 'Scripts', 'mineru-kit.exe');
      const started = Date.now();
      this.mineru.state = 'starting'; this.mineru.error = null; this.mineru.startedAt = new Date().toISOString();
      this.mineru.readyAt = null; this.mineru.pid = null; this.mineru.running = true; this.mineruUrl = null;
      let tail = '';
      let child;
      try {
        child = spawn(executable, this._mineruArgs(port), {
          cwd: this.ingest.mineruDir, env: this._mineruEnv(), windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
        });
      } catch (error) {
        this.mineru.running = false;
        throw new Error(`无法启动 MinerU 服务：${errorText(error)}`);
      }
      this._mineruChild = child; this.mineru.pid = child.pid;
      const remember = (chunk) => { tail = (tail + chunk.toString('utf8')).slice(-12000); };
      child.stdout.on('data', remember);
      child.stderr.on('data', remember);
      child.once('error', (error) => {
        if (this._mineruChild !== child) return;
        tail = `${tail}\n${errorText(error)}`.slice(-12000);
      });
      child.once('exit', (code, signal) => {
        if (this._mineruChild !== child) return;
        this._mineruChild = null; this.mineruUrl = null; this.mineru.pid = null; this.mineru.running = false;
        if (this.mineru.state === 'stopping') {
          this.mineru.state = 'stopped'; this.mineru.error = null;
        } else {
          this.mineru.state = 'error';
          this.mineru.error = `MinerU 服务进程已退出（code=${code ?? 'null'}${signal ? `, signal=${signal}` : ''}）${tail.trim() ? `：${tail.trim().slice(-800)}` : ''}`;
        }
      });
      const deadline = Date.now() + MINERU_READY_TIMEOUT_MS;
      try {
        while (Date.now() < deadline) {
          if (this._mineruChild !== child || child.exitCode !== null) {
            throw new Error(this.mineru.error || `MinerU 服务在加载完成前退出${tail.trim() ? `：${tail.trim().slice(-800)}` : ''}`);
          }
          if (await this._mineruHealth(apiUrl)) {
            if (this._mineruChild !== child) throw new Error('MinerU 服务在就绪前退出');
            this.mineru.state = 'ready'; this.mineru.running = true; this.mineru.pid = child.pid;
            this.mineru.loadMs = Date.now() - started; this.mineru.readyAt = new Date().toISOString();
            this.mineruUrl = apiUrl;
            return;
          }
          await new Promise((resolve) => setTimeout(resolve, 500));
        }
        throw new Error('MinerU 服务启动超时');
      } catch (error) {
        if (this._mineruChild === child) await this._killMineruTree(child);
        throw error;
      }
    })();
    try { return await this._mineruOp; }
    catch (error) {
      this.mineru.state = 'error'; this.mineru.running = false; this.mineru.error = errorText(error);
      this.mineru.pid = null; this.mineruUrl = null; throw error;
    }
    finally { this._mineruOp = null; }
  }

  async _stopMineruInternal(reason) {
    if (this._mineruStopPromise) return this._mineruStopPromise;
    this._mineruStopPromise = (async () => {
      const child = this._mineruChild;
      this.mineruUrl = null;
      if (!child) {
        this.mineru.state = 'stopped'; this.mineru.running = false; this.mineru.pid = null; this.mineru.error = null;
        return;
      }
      this.mineru.state = 'stopping'; this.mineru.running = true;
      try { await this._killMineruTree(child); }
      catch (error) { this.mineru.state = 'error'; this.mineru.error = errorText(error); this.mineru.running = false; throw error; }
      if (this._mineruChild === child) this._mineruChild = null;
      this.mineru.state = 'stopped'; this.mineru.running = false; this.mineru.pid = null; this.mineru.error = null;
    })();
    try { return await this._mineruStopPromise; }
    finally { this._mineruStopPromise = null; }
  }

  async _stopMineru() {
    try { await this._stopMineruInternal('import-finished'); }
    catch { /* state already exposes the failure; import results are not discarded */ }
  }

  snapshotAll() {
    return { embedding: this.snapshot('embedding'), reranker: this.snapshot('reranker'), ocr: this.snapshot('ocr') };
  }

  dispose() {
    this.disposed = true; clearInterval(this._heartbeat);
    for (const worker of Object.values(this.workers)) {
      if (worker.child) { try { worker.child.kill(); } catch { /* gone */ } }
      for (const pending of worker.pending.values()) { clearTimeout(pending.timer); pending.reject(new Error('插件正在重新加载')); }
      worker.pending.clear();
    }
    if (this.mineru.running || this.mineru.state === 'ready') void this._stopMineruInternal('plugin-disposed').catch(() => {});
  }
}
