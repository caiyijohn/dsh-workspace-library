/**
 * Verify a v1 evidence snapshot against the current immutable source text.
 *
 * This is a provenance check, not a fact check or a semantic comparison:
 * unchanged means the snapshot is internally consistent and is reproduced
 * exactly by the recorded chunker profile (or, for old snapshots without a
 * profile, by a documented compatibility attempt using the legacy defaults).
 * It does not mean the quote is relevant, faithful to its source's meaning,
 * or sufficient as evidence.
 */
import crypto from 'node:crypto';
import { chunkMarkdown, chunkingProfile, normalizeChunking } from './chunking.js';
const sha = (value) => crypto.createHash('sha256').update(value).digest('hex');

/**
 * Pure comparison: never changes the snapshot or the index. Persisted chunks
 * are intentionally not trusted here; they may be stale or from a different
 * chunker. States:
 * - unchanged: current source + known/legacy-compatible profile reproduce it.
 * - moved: the source exists at another path and the snapshot is reproduced.
 * - updated: the path's current source has a different digest.
 * - evidence_changed: the snapshot declares valid provenance but does not
 *   match a deterministic rebuild of that exact source version.
 * - unverifiable: the chunking version/profile is unknown, or an old snapshot
 *   without provenance does not match the legacy default; do not treat it as
 *   unchanged or silently substitute newer chunks.
 * - removed / invalid: no source with that digest exists / malformed snapshot.
 *
 * The legacy third argument (persisted chunks) is accepted for compatibility
 * and deliberately ignored.
 */
export function verifyEvidenceSnapshot(evidence, docs, _chunks = []) {
  if (!evidence || evidence.schema !== 'workspace-evidence-v1'
    || typeof evidence.path !== 'string' || !/^[0-9a-f]{64}$/.test(evidence.source_sha256 || '')
    || !/^[0-9a-f]{64}$/.test(evidence.chunk_sha256 || '') || typeof evidence.text !== 'string'
    || !Number.isInteger(evidence.chunk_index) || evidence.chunk_index < 0
    || !Number.isInteger(evidence.start_line) || evidence.start_line < 1
    || !Number.isInteger(evidence.end_line) || evidence.end_line < evidence.start_line
    || (evidence.chunk_source !== undefined && !['index', 'current'].includes(evidence.chunk_source))
    || sha(evidence.text) !== evidence.chunk_sha256) {
    return { status: 'invalid', restorable: false };
  }
  const recorded = evidence.chunking !== undefined;
  // A missing profile is a legacy snapshot, not a wildcard. Supported current
  // and legacy indexes both use these defaults; a match is still checked on
  // the full text and line range below. Unknown/malformed explicit provenance
  // must never be "repaired" into a guess.
  const profile = recorded ? normalizeChunking(evidence.chunking) : chunkingProfile();
  if (!profile) return { status: 'unverifiable', restorable: false, reason: 'chunking_provenance_unknown' };
  const verification = { ...profile, provenance: recorded ? 'recorded' : 'legacy-default' };
  const reproduces = (raw) => {
    const rebuilt = chunkMarkdown(raw, profile);
    return rebuilt.find((item) => item.index === evidence.chunk_index
      && item.startLine === evidence.start_line && item.endLine === evidence.end_line
      && sha(item.text) === evidence.chunk_sha256 && item.text === evidence.text) ?? null;
  };
  const mismatch = () => recorded
    ? { status: 'evidence_changed', restorable: false, reason: 'snapshot_chunk_mismatch' }
    : { status: 'unverifiable', restorable: false, reason: 'legacy_snapshot_not_reproducible' };
  const current = docs.get(evidence.path);
  if (!current) {
    const matches = [...docs.values()].filter((doc) => sha(doc.raw) === evidence.source_sha256).map((doc) => doc.rel);
    if (matches.length) {
      const target = [...docs.values()].find((doc) => doc.rel === matches[0]);
      if (!reproduces(target.raw)) return mismatch();
      return { status: 'moved', restorable: true, moved_to: matches, verification };
    }
    return { status: 'removed', restorable: false };
  }
  if (sha(current.raw) !== evidence.source_sha256) return { status: 'updated', restorable: false };
  if (!reproduces(current.raw)) return mismatch();
  // The snapshot itself is returned to the caller, never silently replaced by current text.
  return {
    status: 'unchanged', restorable: true,
    verification,
    snapshot: { path: evidence.path, start_line: evidence.start_line, end_line: evidence.end_line, text: evidence.text, chunk_sha256: evidence.chunk_sha256 },
  };
}
