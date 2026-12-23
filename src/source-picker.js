/** Native Windows pickers used by the local Knowledge Browser import dialog. */
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'pick-sources.ps1');
const PICK_TIMEOUT_MS = 15 * 60 * 1000;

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
        let stderr = '';
        let settled = false;
        const done = (fn, value) => { if (!settled) { settled = true; clearTimeout(timer); fn(value); } };
        const timer = setTimeout(() => {
          try { child.kill(); } catch { /* best effort */ }
          done(reject, new Error('文件选择对话框等待超时'));
        }, PICK_TIMEOUT_MS);
        child.stderr?.on('data', (chunk) => { if (stderr.length < 8000) stderr += chunk.toString('utf8'); });
        child.once('error', (error) => done(reject, new Error(`无法启动 Windows 文件选择器：${error.message}`)));
        child.once('close', (code) => {
          if (code === 0) done(resolve);
          else done(reject, new Error(`文件选择器未正常完成${stderr.trim() ? `：${stderr.trim().slice(-1600)}` : `（退出码 ${code}）`}`));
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
