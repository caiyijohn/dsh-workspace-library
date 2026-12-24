/** Deterministic line-window chunking shared by indexing and evidence verification. */

export const CHUNKER_ALGORITHM = 'line-window';
export const CHUNKER_VERSION = 1;

/** The effective overlap is capped at one third of the chunk width. */
export function chunkingProfile(options = {}) {
  const maxChars = options.maxChars ?? 900;
  const overlap = Math.min(options.overlap ?? 120, Math.floor(maxChars / 3));
  return { algorithm: CHUNKER_ALGORITHM, version: CHUNKER_VERSION, maxChars, overlap };
}

/**
 * Return a canonical supported chunking profile, or null when the value does
 * not identify a reproducible algorithm version. Reject non-canonical values
 * instead of silently repairing provenance saved in an evidence snapshot.
 */
export function normalizeChunking(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || value.algorithm !== CHUNKER_ALGORITHM || value.version !== CHUNKER_VERSION
    || !Number.isInteger(value.maxChars) || value.maxChars < 1
    || !Number.isInteger(value.overlap) || value.overlap < 0
    || value.overlap > Math.floor(value.maxChars / 3)) return null;
  return { algorithm: value.algorithm, version: value.version, maxChars: value.maxChars, overlap: value.overlap };
}

/** Read the profile recorded on an index document, including v2.0/v2.1 legacy entries. */
export function manifestChunking(entry) {
  if (!entry || typeof entry !== 'object') return null;
  if (entry.chunking !== undefined) return normalizeChunking(entry.chunking);
  // Manifests written before chunking provenance was recorded only stored
  // maxChars. They were produced by v1 with the default 120-character cap;
  // callers that need to trust such an entry must also compare its saved
  // chunks with a deterministic rebuild (see EmbeddingIndex.search).
  const maxChars = Number.isInteger(entry.maxChars) && entry.maxChars > 0 ? entry.maxChars : 900;
  return chunkingProfile({ maxChars, overlap: 120 });
}

export function sameChunking(left, right) {
  return Boolean(left && right && left.algorithm === right.algorithm && left.version === right.version
    && left.maxChars === right.maxChars && left.overlap === right.overlap);
}

/** Split Markdown into line-addressed chunks of about maxChars characters with overlap. */
export function chunkMarkdown(raw, options = {}) {
  const { maxChars, overlap } = chunkingProfile(options);
  const minChars = Math.floor(maxChars * 0.62);
  const lines = String(raw).replace(/\r\n?/g, '\n').split('\n');
  const chunks = [];
  let start = 0;
  while (start < lines.length) {
    while (start < lines.length && lines[start].trim() === '') start++;
    if (start >= lines.length) break;
    let end = start;
    let length = 0;
    while (end < lines.length) {
      const lineLength = lines[end].length + 1;
      if (end > start && length + lineLength > maxChars) break;
      length += lineLength;
      end++;
      if (length >= minChars && lines[end - 1].trim() === '') break;
      if (length >= maxChars) break;
    }
    let trimmedEnd = end;
    while (trimmedEnd > start && lines[trimmedEnd - 1].trim() === '') trimmedEnd--;
    const text = lines.slice(start, trimmedEnd).join('\n').trim();
    if (text !== '') {
      chunks.push({ index: chunks.length, startLine: start + 1, endLine: trimmedEnd, text });
    }
    if (end >= lines.length) break;
    let next = end;
    if (overlap > 0) {
      let candidate = trimmedEnd - 1;
      let covered = 0;
      while (candidate > start) {
        covered += lines[candidate].length + 1;
        if (covered >= overlap) break;
        candidate--;
      }
      // Always advance, even when the final paragraph itself is larger than overlap.
      if (candidate > start && candidate < end) next = candidate;
    }
    if (next <= start) next = end;
    start = next;
  }
  return chunks;
}
