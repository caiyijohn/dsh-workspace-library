/** Verify a v1 evidence snapshot against the current text and chunk store. */
import crypto from 'node:crypto';
const sha = (value) => crypto.createHash('sha256').update(value).digest('hex');

/**
 * Pure comparison: never changes the snapshot. Possible states are
 * unchanged | moved | updated | evidence_changed | removed | invalid.
 */
export function verifyEvidenceSnapshot(evidence, docs, chunks) {
  if (!evidence || evidence.schema !== 'workspace-evidence-v1'
    || typeof evidence.path !== 'string' || !/^[0-9a-f]{64}$/.test(evidence.source_sha256 || '')
    || !/^[0-9a-f]{64}$/.test(evidence.chunk_sha256 || '') || typeof evidence.text !== 'string') {
    return { status: 'invalid', restorable: false };
  }
  const current = docs.get(evidence.path);
  if (!current) {
    const matches = [...docs.values()].filter((doc) => sha(doc.raw) === evidence.source_sha256).map((doc) => doc.rel);
    if (matches.length) return { status: 'moved', restorable: true, moved_to: matches };
    return { status: 'removed', restorable: false };
  }
  if (sha(current.raw) !== evidence.source_sha256) return { status: 'updated', restorable: false };
  const chunk = chunks.find((item) => item.path === evidence.path && item.index === evidence.chunk_index);
  if (!chunk || sha(chunk.text) !== evidence.chunk_sha256) return { status: 'evidence_changed', restorable: false };
  // The snapshot itself is returned to the caller, never silently replaced by current text.
  return {
    status: 'unchanged', restorable: true,
    snapshot: { path: evidence.path, start_line: evidence.start_line, end_line: evidence.end_line, text: evidence.text, chunk_sha256: evidence.chunk_sha256 },
  };
}
