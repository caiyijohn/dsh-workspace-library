/** Native Windows pickers used by the local Knowledge Browser import dialog. */
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'pick-sources.ps1');
const PICK_TIMEOUT_MS = 15 * 60 * 1000;
const STDERR_LIMIT_BYTES = 8000;

/**
 * Windows PowerShell 5.1 writes redirected stderr in the console code page
 * (GBK on Chinese Windows), not UTF-8. Decode UTF-8 first, then fall back to
 * GB18030 so a picker failure is readable instead of showing mojibake in the
 * import dialog. UTF-16LE with a BOM is also accepted for other shell hosts.
 */
export function decodePickerStderr(input) {
  const buffer = Buffer.isBuffer(input) ? input : Buffer.from(input || '');
  if (buffer.length === 0) return '';
  if (buffer.length >= 2 && buffer[0] === 0xff && buffer[1] === 0xfe) {
    try { return new TextDecoder('utf-16le').decode(buffer.subarray(2)); } catch { /* fall through */ }
  }
  try { return new TextDecoder('utf-8', { fatal: true }).decode(buffer); } catch { /* not UTF-8 */ }
  for (const encoding of ['gb18030', 'windows-1252']) {
    try { return new TextDecoder(encoding).decode(buffer); } catch { /* try next code page */ }
  }
  return buffer.toString('utf8');
}

function fail(message, status = 500) {
  const error = new Error(message);
  error.status = status;
  throw error;
}

export class SourcePicker {
  constructor({ workspaceRoot, runner } = {}) {
    if (!workspaceRoot) fail('SourcePicker 缺少 workspaceRoot');
    this.workspaceRoot = path.resolve(workspaceRoot);
    this.stateDir = path.join(this.workspaceRoot, 'DSHKnowledge', '.workspace-library');
    this.runner = runner ?? spawn;
  }

  async pick(mode = 'files', initialPath = '') {
    if (!['files', 'folder'].includes(mode)) fail('mode 只能是 files 或 folder', 400);
    if (process.platform !== 'win32') fail('当前系统不支持 Windows 原生文件选择对话框', 501);
    await fsp.mkdir(this.stateDir, { recursive: true });
    const output = path.join(this.stateDir, `picker-${process.pid}-${Date.now()}-${crypto.randomBytes(5).toString('hex')}.json`);
    const args = [
      '-NoLogo', '-NoProfile', '-NonInteractive', '-STA', '-WindowStyle', 'Hidden',
      '-ExecutionPolicy', 'Bypass', '-File', SCRIPT,
      '-Mode', mode === 'folder' ? 'Folder' : 'Files', '-OutputFile', output,
    ];
    if (typeof initialPath === 'string' && initialPath.trim() !== '' && path.isAbsolute(initialPath)) {
      args.push('-InitialPath', path.resolve(initialPath));
    }
    try {
      await new Promise((resolve, reject) => {
        let child;
        try {
          child = this.runner('powershell.exe', args, { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
        } catch (error) { reject(error); return; }
        const stderrChunks = [];
        let stderrBytes = 0;
        let settled = false;
        const done = (fn, value) => { if (!settled) { settled = true; clearTimeout(timer); fn(value); } };
        const timer = setTimeout(() => {
          try { child.kill(); } catch { /* best effort */ }
          done(reject, new Error('文件选择对话框等待超时'));
        }, PICK_TIMEOUT_MS);
        child.stderr?.on('data', (chunk) => {
          if (stderrBytes >= STDERR_LIMIT_BYTES) return;
          const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          const piece = buffer.subarray(0, STDERR_LIMIT_BYTES - stderrBytes);
          stderrChunks.push(piece);
          stderrBytes += piece.length;
        });
        child.once('error', (error) => done(reject, new Error(`无法启动 Windows 文件选择器：${error.message}`)));
        child.once('close', (code) => {
          if (code === 0) done(resolve);
          else {
            const stderr = decodePickerStderr(Buffer.concat(stderrChunks)).trim();
            done(reject, new Error(`文件选择器未正常完成${stderr ? `：${stderr.slice(-1600)}` : `（退出码 ${code}）`}`));
          }
        });
      });
      let parsed;
      try { parsed = JSON.parse(await fsp.readFile(output, 'utf8')); }
      catch { fail('文件选择器没有返回选择结果'); }
      const paths = Array.isArray(parsed?.paths) ? parsed.paths.filter((item) => typeof item === 'string' && item.trim() !== '') : [];
      return { paths, mode };
    } finally {
      try { await fsp.rm(output, { force: true }); } catch { /* best effort */ }
    }
  }
}
