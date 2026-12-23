#!/usr/bin/env node
/**
 * Opt-in read-only localhost retrieval MVP. It reuses the same KnowledgeLibrary
 * and EmbeddingIndex as DSH; it does not start a second index or offer writes.
 * Usage: node scripts/standalone-search.mjs [--port 0]
 */
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { KnowledgeLibrary } from '../src/knowledge-library.js';
import { IngestService } from '../src/ingest-service.js';
import { verifyEvidenceSnapshot } from '../src/evidence-version.js';

const packageDir = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const workspaceRoot = process.env.DSH_LIBRARY_WORKSPACE || path.dirname(packageDir);
const knowledgeRoot = process.env.DSH_LIBRARY_KNOWLEDGE || path.join(workspaceRoot, 'DSHKnowledge', 'knowledge');
const stateDir = path.join(path.dirname(knowledgeRoot), '.workspace-library');
const args = process.argv.slice(2);
const portArg = args.includes('--port') ? Number(args[args.indexOf('--port') + 1]) : Number(process.env.DSH_LIBRARY_PORT || 0);
if (!Number.isInteger(portArg) || portArg < 0 || portArg > 65535) throw new Error('invalid port');

const knowledge = new KnowledgeLibrary(knowledgeRoot);
const ingest = new IngestService(knowledge, { workspaceRoot, packageDir, stateDir });
const runtime = ingest.modelRuntime;
const json = (res, status, value) => {
  const body = JSON.stringify(value);
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(body), 'cache-control': 'no-store' });
  res.end(body);
};
const health = async () => {
  await knowledge.refresh();
  let indexReadable = false;
  try { const s = await ingest.embedding.status(); indexReadable = Boolean(s?.ready); } catch { /* reported below via states */ }
  const states = runtime?.snapshotAll?.() || {};
  const ready = (kind) => states[kind]?.state === 'ready';
  return {
    schema: 'dsh-library-standalone-health-v1', service: 'ok', read_only: true,
    index: indexReadable ? 'ready' : 'unavailable', documents: knowledge.docs.size,
    embedding: ready('embedding') ? 'ready' : (states.embedding?.state || 'unloaded'),
    reranker: ready('reranker') ? 'ready' : (states.reranker?.state || 'unloaded'),
    ocr: 'not-enabled-in-standalone-mvp',
  };
};
const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (req.method === 'GET' && url.pathname === '/health') return json(res, 200, await health());
    if (req.method !== 'POST' || !['/v1/search', '/v1/evidence/verify', '/v1/shutdown'].includes(url.pathname)) return json(res, 404, { error: 'not_found' });
    if (!String(req.headers['content-type'] || '').toLowerCase().startsWith('application/json')) return json(res, 415, { error: 'application/json required' });
    let size = 0; const chunks = [];
    for await (const chunk of req) { size += chunk.length; if (size > 65536) return json(res, 413, { error: 'body_too_large' }); chunks.push(chunk); }
    let body; try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return json(res, 400, { error: 'invalid_json' }); }
    if (url.pathname === '/v1/shutdown') {
      json(res, 202, { schema: 'dsh-library-standalone-shutdown-v1', stopping: true });
      setImmediate(() => { void shutdown('shutdown-endpoint'); });
      return;
    }
    if (url.pathname === '/v1/evidence/verify') {
      await knowledge.refresh();
      const verdict = verifyEvidenceSnapshot(body.evidence, knowledge.docs, ingest.embedding._chunks?.() || []);
      return json(res, 200, { schema: 'dsh-library-evidence-version-v1', ...verdict });
    }
    if (url.pathname !== '/v1/search') return json(res, 404, { error: 'not_found' });
    const requested = body.mode ?? 'hybrid';
    if (!['hybrid', 'semantic', 'lexical'].includes(requested)) return json(res, 400, { error: 'invalid_mode' });
    const limit = body.limit ?? 5;
    if (!Number.isInteger(limit) || limit < 1 || limit > 20) return json(res, 400, { error: 'invalid_limit' });
    if (typeof body.query !== 'string' || !body.query.trim() || body.query.length > 1000) return json(res, 400, { error: 'invalid_query' });
    runtime?.touchBrowser?.();
    const result = await ingest.embedding.search({ query: body.query.trim(), mode: requested, limit });
    const degraded = Boolean(result.degraded || result.warning || result.mode !== requested);
    return json(res, 200, {
      schema: 'dsh-library-search-v1', query: body.query.trim(), requested_mode: requested,
      effective_mode: result.effective_mode || result.mode || requested, degraded,
      warning: result.warning || null, took_ms: result.took_ms, results: result.results || [],
    });
  } catch (error) {
    return json(res, 503, { error: 'search_unavailable', detail: String(error?.message || error) });
  }
});
await new Promise((resolve, reject) => { server.once('error', reject); server.listen(portArg, '127.0.0.1', resolve); });
console.log(JSON.stringify({ event: 'listening', url: `http://127.0.0.1:${server.address().port}`, pid: process.pid, read_only: true }));
let closing = false;
async function shutdown(signal) {
  if (closing) return; closing = true;
  console.error(JSON.stringify({ event: 'shutdown', signal }));
  server.close();
  try { await runtime?._stopResident?.(); } catch { /* best effort */ }
  runtime?.dispose?.();
  process.exit(0);
}
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => { void shutdown(signal); });
