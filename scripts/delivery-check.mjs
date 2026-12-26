#!/usr/bin/env node
/**
 * Offline delivery check for a packaged dsh-workspace-library release tree
 * (release mirror or unpacked tarball) against its pack-manifest.json.
 *
 * It never calls the network, installs anything, or touches a real workspace:
 * it only hashes local files, reads an optional pack manifest/tarball, and
 * optionally runs the bundled self tests in throwaway temporary directories.
 * The active development tree has extra local dependencies and lacks public
 * release docs, so run the bundled tests directly there; manifest checks are
 * intended for the release mirror or the unpacked tarball.
 *
 * Usage:
 *   node scripts/delivery-check.mjs --root <dir> [--version 2.3.3]
 *     [--manifest <pack-manifest.json>] [--tarball <dist/*.tgz>]
 *     [--expected-files <n>] [--run-tests] [--report <file.json>]
 */
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const REQUIRED = [
  'package.json', 'index.js', 'client.js', 'cordis.patch.yml', 'README.md',
  'src/tools.js', 'src/knowledge-quality.js', 'src/library-quality.js', 'src/quality-service.js', 'src/runtime-hints.js',
  'test/run-quality.mjs',
  'src/ingest-service.js', 'scripts/standalone-search.mjs', 'scripts/delivery-check.mjs',
];
const FORBIDDEN_DIRS = new Set(['.git', 'dist', '_evidence', 'node_modules', '.venv-nemotron', '.pydeps', '.pydeps-dml', '__pycache__', 'models', 'DSHKnowledge', 'DSHSkills']);
const FORBIDDEN_EXT = new Set(['.log', '.tmp', '.pyc', '.tgz', '.key', '.pem', '.p12']);
const TEST_SUITES = [
  ['core', 'test/run.mjs'],
  ['ui', 'test/run-ui.mjs'],
  ['classification', 'test/run-classification.mjs'],
  ['auto-classification', 'test/run-auto-classification.mjs'],
  ['ingest', 'test/run-ingest.mjs'],
  ['quality', 'test/run-quality.mjs'],
];

function parseArgs(argv) {
  const options = { root: process.cwd(), version: null, manifest: null, tarball: null, expectedFiles: null, runTests: false, report: null };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = () => {
      if (i + 1 >= argv.length) throw new Error(`missing value for ${arg}`);
      i += 1;
      return argv[i];
    };
    if (arg === '--root') options.root = next();
    else if (arg === '--version') options.version = next();
    else if (arg === '--manifest') options.manifest = next();
    else if (arg === '--tarball') options.tarball = next();
    else if (arg === '--expected-files') options.expectedFiles = Number(next());
    else if (arg === '--report') options.report = next();
    else if (arg === '--run-tests') options.runTests = true;
    else if (arg === '--help' || arg === '-h') {
      console.log('Usage: node scripts/delivery-check.mjs --root <dir> [--version x] [--manifest file] [--tarball tgz] [--expected-files n] [--run-tests] [--report file]');
      process.exit(0);
    } else throw new Error(`unknown argument: ${arg}`);
  }
  options.root = path.resolve(options.root);
  if (options.manifest) options.manifest = path.resolve(options.manifest);
  if (options.tarball) options.tarball = path.resolve(options.tarball);
  if (options.report) options.report = path.resolve(options.report);
  if (options.expectedFiles !== null && (!Number.isInteger(options.expectedFiles) || options.expectedFiles < 1)) throw new Error('--expected-files must be a positive integer');
  return options;
}

function sha256(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function posix(value) {
  return value.split(path.sep).join('/');
}

function walk(root) {
  const output = [];
  const visit = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const absolute = path.join(dir, entry.name);
      if (entry.isDirectory()) visit(absolute);
      else if (entry.isFile()) output.push(posix(path.relative(root, absolute)));
    }
  };
  visit(root);
  return output.sort();
}

function forbiddenReason(relative) {
  const segments = relative.split('/');
  for (let i = 0; i < segments.length - 1; i += 1) {
    if (FORBIDDEN_DIRS.has(segments[i]) || segments[i].startsWith('.venv')) return `forbidden directory ${segments[i]}`;
  }
  const name = segments.at(-1);
  if (name === '.DS_Store' || name === 'Thumbs.db') return 'OS metadata file';
  if (FORBIDDEN_EXT.has(path.extname(name).toLowerCase())) return `forbidden extension ${path.extname(name)}`;
  if (name.endsWith('.npz') && !relative.startsWith('py/classification-model/')) return 'model weights outside py/classification-model';
  return null;
}

function run(command, args, options = {}) {
  return spawnSync(command, args, { encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024, ...options });
}

function parsePassed(text) {
  const matches = [...String(text ?? '').matchAll(/(\d+)\s+passed,\s+(\d+)\s+failed/g)];
  return matches.length > 0 ? { passed: Number(matches.at(-1)[1]), failed: Number(matches.at(-1)[2]) } : null;
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  const checks = [];
  const record = (name, ok, detail = '') => {
    checks.push({ name, ok: Boolean(ok), detail: String(detail) });
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
  };
  const root = options.root;
  if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) throw new Error(`root is not a directory: ${root}`);
  const pkgPath = path.join(root, 'package.json');
  if (!fs.existsSync(pkgPath)) throw new Error(`missing package.json in ${root}`);
  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
  let manifest = null;
  if (options.manifest) {
    if (!fs.existsSync(options.manifest)) throw new Error(`manifest not found: ${options.manifest}`);
    manifest = JSON.parse(fs.readFileSync(options.manifest, 'utf8'));
  }
  const expectedVersion = options.version ?? manifest?.version ?? pkg.version;
  record('package version', pkg.version === expectedVersion, `package=${pkg.version} expected=${expectedVersion}`);
  record('package name/type', pkg.name === 'dsh-workspace-library' && pkg.type === 'module', `${pkg.name} type=${pkg.type}`);

  let manifestFiles = null;
  if (manifest) {
    record('manifest version', manifest.version === expectedVersion, `manifest=${manifest.version} expected=${expectedVersion}`);
    manifestFiles = Array.isArray(manifest.files) ? manifest.files : [];
    const seen = new Set();
    let missing = 0;
    let mismatched = 0;
    const bad = [];
    for (const item of manifestFiles) {
      if (!item || typeof item.path !== 'string' || seen.has(item.path)) { bad.push(`invalid/duplicate entry ${JSON.stringify(item?.path)}`); continue; }
      seen.add(item.path);
      const target = path.join(root, ...item.path.split('/'));
      if (!fs.existsSync(target) || !fs.statSync(target).isFile()) { missing += 1; bad.push(`missing ${item.path}`); continue; }
      const stat = fs.statSync(target);
      if (stat.size !== item.bytes || sha256(target) !== item.sha256) { mismatched += 1; bad.push(`hash/size mismatch ${item.path}`); }
    }
    record('manifest files present with matching size+SHA-256', missing === 0 && mismatched === 0 && bad.length === 0,
      `${manifestFiles.length} files, missing=${missing}, mismatched=${mismatched}${bad.length ? ` (${bad.slice(0, 5).join('; ')})` : ''}`);
    if (options.expectedFiles !== null) record('manifest file count', manifestFiles.length === options.expectedFiles, `${manifestFiles.length} vs expected ${options.expectedFiles}`);
    if (manifest.tarball) {
      const tb = typeof manifest.tarball === 'string' ? manifest.tarball : manifest.tarball.path;
      if (tb && options.tarball) record('manifest tarball basename', path.basename(tb) === path.basename(options.tarball), `${path.basename(options.tarball)} vs manifest ${path.basename(tb)}`);
    }
    for (const required of REQUIRED) record(`required shipped file ${required}`, seen.has(required));
    const forbidden = manifestFiles.map((item) => [item.path, forbiddenReason(item.path)]).filter(([, reason]) => reason);
    record('manifest contains no forbidden entries', forbidden.length === 0, forbidden.slice(0, 5).map(([file, reason]) => `${file}: ${reason}`).join('; '));
  } else {
    const files = walk(root);
    for (const required of REQUIRED) record(`required file ${required}`, fs.existsSync(path.join(root, ...required.split('/'))));
    const forbidden = files.map((file) => [file, forbiddenReason(file)]).filter(([, reason]) => reason);
    record('tree contains no forbidden entries', forbidden.length === 0, forbidden.slice(0, 5).map(([file, reason]) => `${file}: ${reason}`).join('; '));
  }

  // Syntax check every shipped JS module (manifest files when available).
  const jsFiles = (manifestFiles ? manifestFiles.map((item) => item.path) : walk(root)).filter((file) => /\.(?:js|mjs|cjs)$/.test(file));
  const syntaxErrors = [];
  for (const file of jsFiles) {
    const result = run(process.execPath, ['--check', path.join(root, ...file.split('/'))]);
    if (result.status !== 0) syntaxErrors.push(`${file}: ${String(result.stderr || result.stdout).split(/\r?\n/).find((line) => line.trim()) ?? `exit ${result.status}`}`);
  }
  record('JavaScript syntax (node --check)', syntaxErrors.length === 0, `${jsFiles.length} files checked${syntaxErrors.length ? `; ${syntaxErrors.slice(0, 5).join(' | ')}` : ''}`);

  // Optional tarball verification: hash, extract to temp, compare every file
  // against the manifest (or against root when no manifest is supplied).
  if (options.tarball) {
    if (!fs.existsSync(options.tarball)) record('tarball exists', false, options.tarball);
    else {
      const bytes = fs.statSync(options.tarball).size;
      const digest = sha256(options.tarball);
      console.log(`INFO  tarball ${options.tarball}`);
      console.log(`INFO  tarball bytes=${bytes} sha256=${digest}`);
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-delivery-check-'));
      try {
        const extracted = run('tar', ['-xzf', options.tarball, '-C', tmp]);
        if (extracted.status !== 0) record('tarball extract', false, String(extracted.stderr || extracted.stdout).trim());
        else {
          const packageDir = fs.existsSync(path.join(tmp, 'package')) ? path.join(tmp, 'package') : tmp;
          const tarFiles = walk(packageDir);
          const expected = manifestFiles
            ? new Map(manifestFiles.map((item) => [item.path, { bytes: item.bytes, sha256: item.sha256 }]))
            : new Map(walk(root).map((file) => [file, { bytes: fs.statSync(path.join(root, ...file.split('/'))).size, sha256: sha256(path.join(root, ...file.split('/'))) }]));
          const differences = [];
          for (const file of tarFiles) {
            const item = expected.get(file);
            if (!item) { differences.push(`unexpected ${file}`); continue; }
            const target = path.join(packageDir, ...file.split('/'));
            if (fs.statSync(target).size !== item.bytes || sha256(target) !== item.sha256) differences.push(`content differs ${file}`);
          }
          for (const file of expected.keys()) if (!tarFiles.includes(file)) differences.push(`missing ${file}`);
          record('tarball files match manifest/root (size+SHA-256)', differences.length === 0,
            `${tarFiles.length} files in tar, ${expected.size} expected${differences.length ? `; ${differences.slice(0, 5).join('; ')}` : ''}`);
          const forbiddenTar = tarFiles.map((file) => [file, forbiddenReason(file)]).filter(([, reason]) => reason);
          record('tarball contains no forbidden entries', forbiddenTar.length === 0, forbiddenTar.slice(0, 5).map(([file, reason]) => `${file}: ${reason}`).join('; '));
        }
      } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
      }
    }
  }

  const testResults = [];
  if (options.runTests) {
    for (const [name, script] of TEST_SUITES) {
      const file = path.join(root, ...script.split('/'));
      if (!fs.existsSync(file)) { record(`test ${name}`, false, `missing ${script}`); continue; }
      const started = Date.now();
      const result = run(process.execPath, [file], { cwd: root, timeout: 30 * 60 * 1000 });
      const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
      const parsed = parsePassed(output);
      const ok = result.status === 0 && parsed !== null && parsed.failed === 0 && parsed.passed > 0;
      testResults.push({ name, ok, exit: result.status, passed: parsed?.passed ?? null, failed: parsed?.failed ?? null, ms: Date.now() - started });
      record(`test ${name}`, ok, parsed ? `${parsed.passed} passed, ${parsed.failed} failed, ${Date.now() - started} ms` : `exit ${result.status}; no summary found${output.trim() ? `: ${output.trim().split(/\r?\n/).at(-1)}` : ''}`);
    }
  }

  const failed = checks.filter((check) => !check.ok);
  const report = {
    action: 'delivery-check', schema: 'workspace-delivery-check-v1', at: new Date().toISOString(),
    root, expectedVersion, manifest: options.manifest, tarball: options.tarball,
    checks, tests: testResults, ok: failed.length === 0, failed: failed.map((check) => check.name),
  };
  if (options.report) {
    fs.mkdirSync(path.dirname(options.report), { recursive: true });
    fs.writeFileSync(options.report, JSON.stringify(report, null, 2), 'utf8');
    console.log(`INFO  report written: ${options.report}`);
  }
  console.log(`\nDELIVERY CHECK: ${failed.length === 0 ? 'PASS' : 'FAIL'} (${checks.length} checks, ${failed.length} failed)`);
  process.exitCode = failed.length === 0 ? 0 : 1;
}

try {
  main();
} catch (error) {
  console.error(`DELIVERY CHECK: ERROR — ${error?.message ?? error}`);
  process.exitCode = 1;
}
