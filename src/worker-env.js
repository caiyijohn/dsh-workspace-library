/**
 * Python/model workers are local child processes, but some Windows launches
 * deny Python write access to the inherited system TEMP even though Node can
 * write there. Torch/document libraries then fail with "No usable temporary
 * directory". Give every worker a private, writable directory inside this
 * plugin's workspace state instead of relying on the ambient TEMP.
 */
import fs from 'node:fs';
import path from 'node:path';

export function pythonWorkerEnv(stateDir, extra = {}, base = process.env) {
  if (typeof stateDir !== 'string' || stateDir.trim() === '') throw new Error('worker stateDir 不能为空');
  const tempDir = path.resolve(stateDir, 'tmp', 'python-workers');
  fs.mkdirSync(tempDir, { recursive: true });
  return {
    ...base,
    ...extra,
    TEMP: tempDir,
    TMP: tempDir,
    TMPDIR: tempDir,
  };
}
