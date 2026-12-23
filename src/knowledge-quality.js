/** Evidence-citation checks and read-only embedding-index diagnostics. */
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { tokenizeQuery } from './knowledge-library.js';

function round(value, digits = 4) {
  return Number.isFinite(value) ? Number(value.toFixed(digits)) : null;
}
function norm(text) {
  return String(text ?? '').normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
}
function sha1(text) {
  return createHash('sha1').update(text).digest('hex');
}
function sha256(text) {
  return createHash('sha256').update(text).digest('hex');
}

/** Extract claims and their numeric [n] citations. Only brackets outside code are considered. */
export function extractCitedClaims(answer) {
  if (typeof answer !== 'string' || answer.trim() === '') throw new Error('answer 必须是非空字符串');
  if (answer.length > 30000) throw new Error('answer 过长（最多 30000 字符）');
  const visible = answer.normalize('NFKC').replace(/```[\s\S]*?```/g, ' ').replace(/`[^`\n]*`/g, ' ')
    // DSH renders a numeric Markdown link as a clickable local file link. Keep
    // its visible citation label for checking, but never accept code as above.
    .replace(/\[([0-9][0-9\s,，、;；~～\-–—]*)\]\(\s*(?:<[^>\n]+>|[^\s)]+)(?:\s+["'][^"'\n]*["'])?\s*\)/g, '[$1]');
  const citation = /\[([0-9][0-9\s,，、;；~～\-–—]*)\]/g;
  const claims = [];
  let previousClaim = '';
  let ordinal = 0;
  let cursor = 0;
  for (const match of visible.matchAll(citation)) {
    // Both “结论[1]。” and “结论。[1]” attach the bracket to the preceding
    // statement. Looking at the text since the previous bracket also keeps a
    // citation-only line or adjacent [1][2] attached to the same claim.
    const before = visible.slice(cursor, match.index).replace(/^[\s。！？!?;；，,、:：>*#+–—-]+/u, '').trim();
    cursor = match.index + match[0].length;
    const claim = /[\p{L}\p{N}]/u.test(before) ? before : previousClaim;
    if (!/[\p{L}\p{N}]/u.test(claim)) continue;
    previousClaim = claim;
    const matches = [match];
    const numbers = [];
    for (const part of matches.map((m) => m[1]).join(',').split(/[,，、;；]+/u)) {
      const range = part.trim().match(/^(\d+)\s*[-–—~～]\s*(\d+)$/);
      if (range) {
        const a = Number(range[1]); const b = Number(range[2]);
        if (b >= a && b - a <= 50) for (let n = a; n <= b; n++) numbers.push(n);
      } else if (/^\d+$/.test(part.trim())) numbers.push(Number(part.trim()));
    }
    for (const source of [...new Set(numbers)]) {
      ordinal += 1;
      claims.push({ ordinal, marker: `[${source}]`, source, claim });
    }
  }
  return claims;
}

function lexicalCoverage(claim, evidence) {
  let terms;
  try { terms = [...new Set(tokenizeQuery(claim).terms)]; } catch { return null; }
  if (terms.length === 0) return null;
  const haystack = norm(evidence);
  const matched = terms.filter((term) => haystack.includes(term));
  return { ratio: round(matched.length / terms.length), matched: matched.length, total: terms.length, terms: matched.slice(0, 20) };
}

async function semanticSimilarity(embedding, claim, evidence) {
  if (!embedding || typeof embedding.embedTexts !== 'function') return null;
  const query = typeof embedding.formatQuery === 'function' ? embedding.formatQuery(claim) : claim;
  const values = await embedding.embedTexts([{ id: 'query', text: query }, { id: 'evidence', text: evidence }]);
  const dim = embedding.dim;
  if (!values || values.length !== dim * 8 || !Number.isInteger(dim)) throw new Error('claim/evidence 嵌入向量大小异常');
  const copy = values.buffer.slice(values.byteOffset, values.byteOffset + values.byteLength);
  const vectors = [new Float32Array(copy, 0, dim), new Float32Array(copy, dim * 4, dim)];
  let dot = 0; let aa = 0; let bb = 0;
  for (let i = 0; i < dim; i++) {
    dot += vectors[0][i] * vectors[1][i];
    aa += vectors[0][i] * vectors[0][i];
    bb += vectors[1][i] * vectors[1][i];
  }
  return aa > 0 && bb > 0 ? Math.max(-1, Math.min(1, dot / Math.sqrt(aa * bb))) : null;
}

/**
 * Check whether each [n] citation points to returned evidence and how much
 * lexical/semantic support that evidence has for the attached sentence.
 * Scores are screening aids, not an entailment or truth verdict.
 */
export async function checkCitations({ answer, query = '', results, requestedMode = 'hybrid', embedding = null }) {
  const claims = extractCitedClaims(answer);
  const citations = [];
  let semanticWarning = '';
  for (const item of claims) {
    const result = Number.isInteger(item.source) && item.source >= 1 ? results[item.source - 1] : null;
    if (!result) {
      citations.push({ ...item, assessment: 'citation_out_of_range', reason: `正文引用 [${item.source}]，但本次仅返回 ${results.length} 条证据`, evidence: null });
      continue;
    }
    const text = String(result.snippet ?? '').trim();
    const coverage = lexicalCoverage(item.claim, text);
    let semantic = null;
    if (!semanticWarning && requestedMode !== 'lexical' && embedding) {
      try { semantic = await semanticSimilarity(embedding, item.claim, text); }
      catch (error) { semanticWarning = `语义复核未完成（保留关键词覆盖结果）：${error?.message ?? error}`; }
    }
    if (semanticWarning === '' && requestedMode !== 'lexical' && embedding && semantic === null) {
      semanticWarning = '当前嵌入接口未产生可用的语义相似度，仅报告关键词覆盖。';
    }
    const coverageRatio = coverage?.ratio ?? null;
    let assessment = 'weak_or_unsupported';
    if ((coverageRatio !== null && coverageRatio >= 0.75) || (semantic !== null && semantic >= 0.72)) assessment = 'strong_overlap';
    else if ((coverageRatio !== null && coverageRatio >= 0.45) || (semantic !== null && semantic >= 0.58)) assessment = 'partial_overlap';
    citations.push({
      ...item, assessment,
      lexical_coverage: coverageRatio, semantic_similarity: round(semantic),
      evidence: { path: result.path, title: result.title, line: result.line, snippet: text },
    });
  }
  const counts = {};
  for (const c of citations) counts[c.assessment] = (counts[c.assessment] ?? 0) + 1;
  const uniqueSources = new Set(citations.map((c) => c.source)).size;
  return {
    action: 'cited', query, query_length: query.length, answer_chars: answer.length,
    requested_mode: requestedMode, returned_evidence: results.length,
    citations_found: citations.length, unique_sources: uniqueSources,
    summary: { ...counts, strong_overlap: counts.strong_overlap ?? 0, partial_overlap: counts.partial_overlap ?? 0, weak_or_unsupported: counts.weak_or_unsupported ?? 0, citation_out_of_range: counts.citation_out_of_range ?? 0 },
    ...(semanticWarning ? { semantic_warning: semanticWarning } : {}),
    citations,
    notes: [
      '编号对应当前重新检索返回的证据；回答复用时请保留同一查询、范围与检索模式，否则编号可能指向不同文档。',
      'strong/partial/weak 只是关键词重合与向量相似度的筛查，不是事实核验、蕴含判断或引用正确性的证明。',
      'citation_out_of_range 表示编号没有对应证据；被标为 weak 仍可能成立，请读取原文核对。',
    ],
  };
}

function quantile(sorted, fraction) {
  if (sorted.length === 0) return null;
  return sorted[Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * fraction))];
}

/** Read-only index health check. Never rebuilds, repairs or edits any document. */
export async function diagnoseKnowledgeIndex(knowledge, embedding, options = {}) {
  const started = Date.now();
  await knowledge.refresh();
  if (!embedding) throw new Error('diagnose 需要已配置的本地向量索引');
  const maxDuplicateGroups = options.maxDuplicateGroups ?? 10;
  if (!Number.isInteger(maxDuplicateGroups) || maxDuplicateGroups < 1 || maxDuplicateGroups > 30) throw new Error('limit 必须是 1–30 的整数');
  const manifest = embedding._manifest();
  const chunks = embedding._chunks();
  const status = embedding.status();
  const width = embedding.dim * 4;
  let vectorBytes = 0;
  try { vectorBytes = fs.statSync(embedding.vectorsFile).size; } catch { /* missing is reported below */ }
  const offsets = new Set();
  let invalidOffsets = 0;
  for (const chunk of chunks) {
    if (!Number.isInteger(chunk.offset) || chunk.offset < 0 || (chunk.offset + 1) * width > vectorBytes || offsets.has(chunk.offset)) invalidOffsets++;
    else offsets.add(chunk.offset);
  }
  const manifestDocs = manifest.docs ?? {};
  const docs = [...knowledge.docs.values()];
  const current = new Map(docs.map((doc) => [doc.rel, doc]));
  const staleDocuments = []; const missingDocuments = []; const unindexedDocuments = []; const missingChunks = [];
  for (const [rel, entry] of Object.entries(manifestDocs)) {
    const doc = current.get(rel);
    if (!doc) missingDocuments.push(rel);
    else if (entry.sha256 !== sha256(doc.raw)) staleDocuments.push(rel);
    if (!chunks.some((chunk) => chunk.path === rel)) missingChunks.push(rel);
  }
  for (const doc of docs) if (!manifestDocs[doc.rel]) unindexedDocuments.push(doc.rel);
  const manifestPaths = new Set(Object.keys(manifestDocs));
  const orphanChunks = chunks.filter((chunk) => !manifestPaths.has(chunk.path)).length;
  const chunkCounts = new Map();
  for (const chunk of chunks) chunkCounts.set(chunk.path, (chunkCounts.get(chunk.path) ?? 0) + 1);
  const duplicateMap = new Map();
  for (const chunk of chunks) {
    const normalized = norm(chunk.text);
    if (normalized.length < 40) continue;
    const key = sha1(normalized);
    let group = duplicateMap.get(key);
    if (!group) { group = { hash: key, count: 0, chars: normalized.length, preview: normalized.slice(0, 160), samples: [] }; duplicateMap.set(key, group); }
    group.count += 1;
    if (group.samples.length < 4) group.samples.push({ path: chunk.path, index: chunk.index, startLine: chunk.startLine });
  }
  const duplicateGroups = [...duplicateMap.values()].filter((group) => group.count > 1).sort((a, b) => b.count - a.count);
  const lengths = chunks.map((chunk) => String(chunk.text ?? '').length).sort((a, b) => a - b);
  const issues = [];
  const add = (code, severity, message) => issues.push({ code, severity, message });
  if (chunks.length === 0) add('empty_index', 'warning', '当前没有可诊断的向量片段；请先为相应范围执行 embed。');
  if (manifest.model?.id !== embedding.modelId || manifest.model?.dim !== embedding.dim) add('model_mismatch', 'error', `索引模型 ${manifest.model?.id}/${manifest.model?.dim} 与当前配置 ${embedding.modelId}/${embedding.dim} 不一致`);
  if ((manifest.provider ?? 'cpu') !== embedding.provider) add('provider_mismatch', 'error', `索引 provider=${manifest.provider ?? 'cpu'}，当前配置 provider=${embedding.provider}`);
  if (manifest.nextOffset !== chunks.length) add('next_offset_mismatch', 'error', `manifest.nextOffset=${manifest.nextOffset}，chunks=${chunks.length}`);
  if (vectorBytes !== chunks.length * width) add('vector_size_mismatch', 'error', `vectors.f32=${vectorBytes} bytes，按 ${chunks.length}×${width} 应为 ${chunks.length * width} bytes`);
  if (invalidOffsets > 0) add('invalid_offsets', 'error', `${invalidOffsets} 个片段的向量槽位无效或重复`);
  if (staleDocuments.length > 0) add('stale_documents', 'warning', `${staleDocuments.length} 篇文档在嵌入后发生修改，旧向量不参与当前语义检索；请 re-embed`);
  if (unindexedDocuments.length > 0) add('unindexed_documents', 'warning', `${unindexedDocuments.length} 篇当前文档没有对应 manifest 条目；请 embed`);
  if (missingDocuments.length > 0) add('missing_documents', 'warning', `${missingDocuments.length} 个 manifest 条目已找不到对应文档`);
  if (orphanChunks > 0) add('orphan_chunks', 'warning', `${orphanChunks} 个片段不属于当前 manifest`);
  if (missingChunks.length > 0) add('manifest_entries_without_chunks', 'warning', `${missingChunks.length} 个 manifest 条目没有片段`);
  if (duplicateGroups.length > 0) add('duplicate_chunks', 'warning', `${duplicateGroups.length} 组片段文本完全相同（忽略大小写与空白），共涉及 ${duplicateGroups.reduce((sum, group) => sum + group.count, 0)} 个片段`);
  const errors = issues.filter((item) => item.severity === 'error').length;
  const warnings = issues.filter((item) => item.severity === 'warning').length;
  return {
    action: 'diagnosed', generated_at: new Date().toISOString(), took_ms: Date.now() - started,
    summary: {
      status: errors > 0 ? 'error' : warnings > 0 ? 'warning' : 'healthy',
      errors, warnings, documents: docs.length, indexed_documents: Object.keys(manifestDocs).length,
      chunks: chunks.length, vector_bytes: vectorBytes, indexed_ready: Boolean(status.ready),
      stale_documents: staleDocuments.length, unindexed_documents: unindexedDocuments.length,
      missing_documents: missingDocuments.length, orphan_chunks: orphanChunks,
      duplicate_groups: duplicateGroups.length, invalid_offsets: invalidOffsets,
    },
    index: { dir: embedding.dir, model: manifest.model, provider: manifest.provider ?? 'cpu', configured_provider: embedding.provider, next_offset: manifest.nextOffset, vector_capacity: Math.floor(vectorBytes / width), used_slots: offsets.size, updated_at: manifest.updatedAt ?? null },
    chunks: { count: chunks.length, empty: lengths.filter((n) => n === 0).length, under_50_chars: lengths.filter((n) => n < 50).length, min_chars: lengths[0] ?? null, p50_chars: quantile(lengths, 0.5), p90_chars: quantile(lengths, 0.9), max_chars: lengths.at(-1) ?? null, average_chars: lengths.length ? Math.round(lengths.reduce((a, b) => a + b, 0) / lengths.length) : null },
    issues,
    samples: {
      stale_documents: staleDocuments.slice(0, 20), unindexed_documents: unindexedDocuments.slice(0, 20),
      missing_documents: missingDocuments.slice(0, 20), manifest_entries_without_chunks: missingChunks.slice(0, 20),
      duplicate_groups: duplicateGroups.slice(0, maxDuplicateGroups).map((group) => ({ count: group.count, chars: group.chars, preview: group.preview, samples: group.samples })),
      duplicate_groups_not_shown: Math.max(0, duplicateGroups.length - maxDuplicateGroups),
    },
    notes: ['只读诊断，不会重建、删除或修改索引、文档或源文件。', '重复检查为规范化后的完全重复（忽略大小写和空白），不包含语义近重复。', 'warning 不等于文档损坏；error 表示索引结构不一致，建议备份后 force re-embed 对应范围。'],
  };
}
