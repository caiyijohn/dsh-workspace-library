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
    let claim = /[\p{L}\p{N}]/u.test(before) ? before : previousClaim;
    // “文献[1]表明，……” is an inline attribution, not a claim that the
    // source is merely called “文献”. Keep the clause that follows the
    // citation so numbers and arithmetic in that clause are actually checked.
    const attributionTail = visible.slice(match.index + match[0].length)
      .match(/^\s*(?:等)?(?:研究|结果|数据|报道|报告)?\s*(?:表明|显示|指出|说明|认为|发现|报告|称|提出|证明|证实|强调|提醒|介绍)(?:[，,、：:]|\s)[^\n。！？!?]*[。！？!?]?/u);
    if (attributionTail) claim = `${before}${attributionTail[0]}`;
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

const sentenceSegmenter = new Intl.Segmenter(undefined, { granularity: 'sentence' });

/** Sentence-like units with exact UTF-16 offsets in the original snapshot. */
function sentenceUnits(text) {
  const units = [];
  let lineOffset = 0;
  for (const line of String(text).split('\n')) {
    if (line.trim() !== '') {
      for (const part of sentenceSegmenter.segment(line)) {
        const trimmed = part.segment.trim();
        if (trimmed.length < 2) continue;
        const leading = part.segment.length - part.segment.trimStart().length;
        const start = lineOffset + part.index + leading;
        units.push({ text: trimmed, start, end: start + trimmed.length });
      }
    }
    lineOffset += line.length + 1;
  }
  return units;
}

function lineAtOffset(text, offset) {
  let line = 0;
  for (let i = 0; i < offset && i < text.length; i++) if (text.charCodeAt(i) === 10) line++;
  return line;
}

function numericValues(text) {
  const cleaned = String(text ?? '').normalize('NFKC')
    // NFKC turns m²/g into m2/g. The exponent belongs to the unit, not to
    // the numerical claim (otherwise "120 m2/g" is checked for a stray 2).
    .replace(/\b(km|mm|cm|dm|m|kg|g|s|min|h|L|Pa|kPa|MPa|GPa|J|kJ|W|kW|N|A|mol|K|Hz)\s*[23]\b/gu, '$1')
    // "7 系铝合金" is an alloy-series designation, not a measured quantity
    // that evidence must repeat as the standalone token "7"; "7075 铝合金"
    // already expresses that series. Do not turn this naming difference into
    // a numeric-mismatch warning.
    .replace(/\b\d{1,4}\s*系(?=\s*(?:铝|合金|硬铝|超硬铝|镁|铜|钛|钢))/gu, ' ')
    .replace(/^\s*(?:[-*+]\s+|\d{1,2}[.)、]\s*|[（(]\d+[）)]\s*)/u, '');
  return [...new Set((cleaned.match(/\d+(?:\.\d+)?/g) ?? []).map((value) => value.replace(/^0+(?=\d)/, '')))];
}

const INCREASE_WORDS = /(?:增大|增加|增长|提高|升高|上升|提升|增至|增加到|增大到|提高到|上升到|升至)/u;
const DECREASE_WORDS = /(?:降低|减少|下降|减小|缩小|缩短|降至|降低到|减少到|下降到)/u;

/**
 * Check explicit before→after percent-change statements against the two
 * numbers in the same sentence. This is deliberately narrow: it does not
 * interpret statistical models, error propagation or ambiguous comparisons.
 */
export function checkArithmeticClaims(text) {
  const input = String(text ?? '').normalize('NFKC').replace(/\s+/g, ' ');
  const checks = [];
  const pattern = /(-?\d+(?:\.\d+)?)\s*([A-Za-zμ°℃%/]+)?\s*(?:→|->|=>|增至|增加到|增大到|提高到|上升到|升至|降低至|降至|降到|降低到|减少到|下降到|变为)\s*(-?\d+(?:\.\d+)?)\s*([A-Za-zμ°℃%/]+)?[^。；;\n]{0,24}?(增大|增加|增长|提高|升高|上升|提升|降低|减少|下降|减小|缩小|缩短)(?:了|约|幅度为|幅度)?\s*(?:约|为)?\s*(\d+(?:\.\d+)?)\s*%/gu;
  for (const match of input.matchAll(pattern)) {
    const from = Number(match[1]); const to = Number(match[3]); const reported = Number(match[6]);
    if (!Number.isFinite(from) || !Number.isFinite(to) || !Number.isFinite(reported)) continue;
    const fromUnit = (match[2] ?? '').trim();
    const toUnit = (match[4] ?? '').trim();
    const canonicalUnit = (unit) => unit.replace('℃', '°C').toLowerCase();
    if (from === 0) continue;
    if (fromUnit && toUnit && canonicalUnit(fromUnit) !== canonicalUnit(toUnit)) {
      checks.push({
        kind: 'percent_change', text: match[0], from, to, unit: toUnit, from_unit: fromUnit,
        reported_percent: reported, computed_percent: null, difference_points: null,
        stated_direction: INCREASE_WORDS.test(match[5]) ? 'increase' : DECREASE_WORDS.test(match[5]) ? 'decrease' : 'other',
        actual_direction: to > from ? 'increase' : to < from ? 'decrease' : 'unchanged',
        tolerance_points: null, status: 'mismatch', reason: 'unit_mismatch',
      });
      continue;
    }
    if (!(from > 0)) {
      checks.push({
        kind: 'percent_change', text: match[0], from, to, unit: toUnit, from_unit: fromUnit || toUnit,
        reported_percent: reported, computed_percent: null, difference_points: null,
        stated_direction: INCREASE_WORDS.test(match[5]) ? 'increase' : DECREASE_WORDS.test(match[5]) ? 'decrease' : 'other',
        actual_direction: to > from ? 'increase' : to < from ? 'decrease' : 'unchanged',
        tolerance_points: null, status: 'mismatch', reason: 'non_positive_base',
      });
      continue;
    }
    const actualDirection = to > from ? 'increase' : to < from ? 'decrease' : 'unchanged';
    const statedIncrease = INCREASE_WORDS.test(match[5]);
    const statedDecrease = DECREASE_WORDS.test(match[5]);
    const statedDirection = statedIncrease ? 'increase' : statedDecrease ? 'decrease' : 'other';
    const computed = Math.abs(to - from) / from * 100;
    const decimals = (match[6].split('.')[1] ?? '').length;
    const roundingTolerance = Math.max(0.15, 0.5 * 10 ** -decimals);
    const difference = Math.abs(reported - computed);
    const directionConflict = actualDirection !== statedDirection;
    checks.push({
      kind: 'percent_change', text: match[0], from, to, unit: toUnit, ...(fromUnit ? { from_unit: fromUnit } : {}), reported_percent: reported,
      computed_percent: round(computed), difference_points: round(difference), stated_direction: statedDirection,
      actual_direction: actualDirection, tolerance_points: round(roundingTolerance),
      status: difference <= roundingTolerance ? (directionConflict ? 'mismatch' : 'consistent') : 'mismatch',
      ...(directionConflict ? { direction_conflict: true } : {}),
    });
  }
  return {
    schema: 'workspace-arithmetic-check-v1', checked: checks.length,
    mismatches: checks.filter((item) => item.status === 'mismatch').length, checks,
    note: '仅复算同一句中“变化前数值→变化后数值，增大/降低百分比”的明示算式；不判断统计显著性，也不代表其他数值结论已验证。',
  };
}

const QUANTITY_UNITS = '(?:m\\/s|km\\/s|g\\/cm(?:3|³)?|W\\/\\(?m[·・.]K\\)?|mm|cm|m|μm|µm|°C|℃|GPa|MPa|kPa|HRC|%|kg)';
function quantities(text) {
  const s = String(text ?? '').normalize('NFKC');
  const found = [];
  const range = new RegExp(`(-?\\d+(?:\\.\\d+)?)\\s*(${QUANTITY_UNITS})?\\s*(?:[-–—~～至])\\s*(-?\\d+(?:\\.\\d+)?)\\s*(${QUANTITY_UNITS})(?![A-Za-z])`, 'gi');
  const occupied = [];
  for (const m of s.matchAll(range)) {
    found.push({ min: Math.min(Number(m[1]), Number(m[3])), max: Math.max(Number(m[1]), Number(m[3])), unit: m[4].trim().replace('°C', '℃'), raw: m[0].replace(/°C/g, '℃') });
    occupied.push([m.index, m.index + m[0].length]);
  }
  const single = new RegExp(`(?<![A-Za-z0-9.])(-?\\d+(?:\\.\\d+)?)\\s*(${QUANTITY_UNITS})(?![A-Za-z])`, 'gi');
  for (const m of s.matchAll(single)) {
    if (occupied.some(([a, b]) => m.index < b && m.index + m[0].length > a)) continue;
    found.push({ min: Number(m[1]), max: Number(m[1]), unit: m[2].trim().replace('°C', '℃'), raw: m[0].replace(/°C/g, '℃') });
  }
  return found;
}

function valueWithin(quantity, other) {
  // Ranges overlap directly. Otherwise allow a symmetric 2% heuristic margin
  // sized by the claimed interval's magnitude... NOT by its sign. Multiplying a
  // negative endpoint by 1.02/0.98 reverses the interval and made -20 °C
  // appear to "match" +20 °C.
  if (other.min <= quantity.max && other.max >= quantity.min) return true;
  const tolerance = 0.02 * Math.max(Math.abs(quantity.min), Math.abs(quantity.max)) + 1e-9;
  return other.min <= quantity.max + tolerance && other.max >= quantity.min - tolerance;
}

/** Find different reported values for the same claim and unit across returned evidence. */
export function numericEvidenceConflicts(claim, source, results) {
  if (!String(claim ?? '').trim() || !Array.isArray(results) || results.length < 2
    || !Number.isInteger(source) || source < 1 || source > results.length) return [];
  // Only compare numbers the answer actually asserts. Other quantities in the
  // cited snippet (sample size, thickness, etc.) are not claims about a result.
  const own = quantities(claim);
  if (own.length === 0) return [];
  const conflicts = [];
  for (let index = 0; index < results.length; index++) {
    if (index === source - 1) continue;
    const other = results[index];
    // Always recompute for the current claim. Cached evidence_match values
    // may belong to an older question or evidence snapshot.
    const match = matchEvidenceSpans(claim, other);
    if (match.status !== 'matched' || match.coverage < 0.35 || match.matched_terms.length < 2) continue;
    const values = quantities(match.quote || other.snippet);
    for (const quantity of own) {
      const unitKey = (unit) => unit.replace('℃', '°C').toLowerCase();
      const alternatives = values.filter((candidate) => unitKey(candidate.unit) === unitKey(quantity.unit) && !valueWithin(quantity, candidate));
      if (alternatives.length === 0) continue;
      conflicts.push({
        unit: quantity.unit, cited_value: quantity.raw, source, other_source: index + 1,
        other_path: other.path ?? null, other_line: other.line ?? null, other_value: alternatives[0].raw,
        other_quote: String(match.quote || '').slice(0, 320), coverage: match.coverage,
      });
      break;
    }
  }
  return conflicts;
}

const unitKey = (unit) => String(unit ?? '').replace(/℃/g, '°C').toLowerCase();
const quoteExcerpt = (text, max = 320) => {
  const clean = String(text ?? '').replace(/\s+/g, ' ').trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
};

/**
 * Pre-answer evidence-pack screening. Look for different values reported in
 * the same unit across returned documents whose best matching sentence
 * overlaps the question. A flagged pair is a prompt to compare material,
 * thickness, temperature, definition or source; it is NOT proof of a
 * contradiction, and two genuinely different quantities may share a unit.
 * Percentages are left to the explicit before→after arithmetic guard.
 */
export function evidenceConflicts(query, results, options = {}) {
  const cleanQuery = String(query ?? '').trim();
  const maxResults = Number.isInteger(options.max_results) ? Math.max(2, options.max_results) : 10;
  const maxConflicts = Number.isInteger(options.max_conflicts) ? Math.max(1, options.max_conflicts) : 8;
  const summary = {
    schema: 'workspace-evidence-conflict-summary-v1', query: cleanQuery,
    checked_results: 0, eligible_results: 0, conflicts: [],
    note: '仅在问题与证据句的词面重合达到启发式门槛时，比较同一单位的不同数值；不考虑条件、来源可信度或统计误差，也可能把同单位的不同指标并列。只作回答前的核对提示，不是事实矛盾裁决。',
  };
  if (cleanQuery === '' || !Array.isArray(results) || results.length < 2) return summary;
  const examined = [];
  const top = results.slice(0, maxResults);
  for (let index = 0; index < top.length; index++) {
    const result = top[index];
    if (!result) continue;
    summary.checked_results += 1;
    const match = matchEvidenceSpans(cleanQuery, result);
    if (match.status !== 'matched' || match.coverage < 0.35 || match.matched_terms.length < 2) continue;
    const values = quantities(match.quote || result.snippet || '').filter((item) => item.unit !== '%');
    if (values.length === 0) continue;
    examined.push({ source: index + 1, result, match, values });
  }
  summary.eligible_results = examined.length;
  const seen = new Set();
  for (let i = 0; i < examined.length && summary.conflicts.length < maxConflicts; i++) {
    for (let j = i + 1; j < examined.length && summary.conflicts.length < maxConflicts; j++) {
      const left = examined[i];
      const right = examined[j];
      let emitted = false;
      for (const a of left.values) {
        for (const b of right.values) {
          if (unitKey(a.unit) !== unitKey(b.unit) || valueWithin(a, b)) continue;
          const key = `${unitKey(a.unit)}|${left.source}|${right.source}|${a.raw}|${b.raw}`;
          if (seen.has(key)) continue;
          seen.add(key);
          summary.conflicts.push({
            schema: 'workspace-evidence-conflict-v1', unit: a.unit,
            left: { source: left.source, path: left.result.path ?? null, title: left.result.title ?? '', line: left.result.line ?? null, value: a.raw, quote: quoteExcerpt(left.match.quote), coverage: left.match.coverage },
            right: { source: right.source, path: right.result.path ?? null, title: right.result.title ?? '', line: right.result.line ?? null, value: b.raw, quote: quoteExcerpt(right.match.quote), coverage: right.match.coverage },
          });
          emitted = true;
          if (summary.conflicts.length >= maxConflicts) break;
        }
        if (emitted || summary.conflicts.length >= maxConflicts) break;
      }
    }
  }
  return summary;
}

// Small, explicitly incomplete heuristic for condition/scope words. It only
// notices when a claimed condition dimension is absent from the best matching
// evidence sentence, or when both sides name incompatible alternatives from
// the same dimension. It does not understand equivalent wording or numbers.
const CONDITION_UNITS = [
  {
    key: 'temperature', label: '温度条件',
    groups: [
      { label: '室温', pattern: /室温|常温|ambient/giu },
      { label: '高温', pattern: /高温|加热|elevated temperature/giu },
      { label: '低温', pattern: /低温|冷冻|冷藏|cryogenic/giu },
      { label: '温度量', pattern: /℃|°C|摄氏度/gmiu, generic: true },
    ],
  },
  {
    key: 'loading', label: '加载/应变率条件',
    groups: [
      { label: '拉伸', pattern: /拉伸|tensile/giu },
      { label: '压缩', pattern: /压缩|compression/giu },
      { label: '弯曲', pattern: /弯曲|bending/giu },
      { label: '剪切', pattern: /剪切|shear/giu },
      { label: '冲击', pattern: /冲击|impact/giu },
      { label: '疲劳', pattern: /疲劳|fatigue/giu },
      { label: '扭转', pattern: /扭转|torsion/giu },
      { label: '准静态', pattern: /准静态|quasi-static/giu },
      { label: '动态/应变率', pattern: /动态|高应变率|低应变率|应变率|dynamic|strain.?rate/giu },
    ],
  },
  {
    key: 'environment', label: '环境条件',
    groups: [
      { label: '真空', pattern: /真空|vacuum/giu },
      { label: '空气/大气', pattern: /空气|大气|air/giu },
      { label: '惰性气氛', pattern: /惰性气氛|氩气|氮气|argon|nitrogen|inert/giu },
      { label: '盐雾/腐蚀介质', pattern: /盐雾|腐蚀介质|salt spray|corrosive/giu },
      { label: '氧化/还原气氛', pattern: /氧化性|还原性|oxidizing|reducing/giu },
      { label: '潮湿/湿热', pattern: /潮湿|湿热|humid/giu },
    ],
  },
  {
    key: 'state', label: '材料状态/工艺',
    groups: [
      { label: '退火', pattern: /退火|anneal/giu },
      { label: '淬火', pattern: /淬火|quench/giu },
      { label: '正火', pattern: /正火|normaliz/giu },
      { label: '时效', pattern: /时效|aging/giu },
      { label: '固溶', pattern: /固溶|solution treat/giu },
      { label: '轧制', pattern: /轧制|rolled/giu },
      { label: '锻造', pattern: /锻造|forged/giu },
      { label: '铸造', pattern: /铸造|cast/giu },
      { label: '焊接', pattern: /焊接|weld/giu },
      { label: '热处理', pattern: /热处理|heat treat/giu },
      { label: '增材制造', pattern: /增材制造|3D\s*打印|打印态|沉积态|additive manufactur|3D print/giu },
      { label: '烧结', pattern: /烧结|sinter/giu },
    ],
  },
];

function conditionGroups(text) {
  const input = String(text ?? '').normalize('NFKC');
  const found = {};
  for (const unit of CONDITION_UNITS) {
    const labels = [];
    for (const group of unit.groups) {
      group.pattern.lastIndex = 0;
      if (group.pattern.test(input)) labels.push({ label: group.label, generic: Boolean(group.generic) });
      group.pattern.lastIndex = 0;
    }
    if (labels.length > 0) found[unit.key] = { unit, labels };
  }
  return found;
}

/** Flag only explicit, literal condition/scope mismatches between a claim and its matched sentence. */
export function conditionMismatches(claim, quote) {
  const claimed = conditionGroups(claim);
  const source = conditionGroups(quote);
  const issues = [];
  for (const [key, own] of Object.entries(claimed)) {
    const other = source[key];
    const ownReal = own.labels.filter((item) => !item.generic);
    if (ownReal.length === 0) continue; // a bare unit (e.g. ℃) is not a condition claim
    if (!other) {
      issues.push({ dimension: key, label: own.unit.label, claimed: ownReal.map((item) => item.label), evidence: [], reason: 'missing_dimension' });
      continue;
    }
    const sourceReal = other.labels.filter((item) => !item.generic);
    const sourceGeneric = other.labels.some((item) => item.generic);
    if (sourceReal.length === 0) {
      // e.g. claim says "高温" and evidence says only "600 ℃": compatible at this screen.
      if (sourceGeneric) continue;
      issues.push({ dimension: key, label: own.unit.label, claimed: ownReal.map((item) => item.label), evidence: [], reason: 'missing_dimension' });
      continue;
    }
    const names = new Set(sourceReal.map((item) => item.label));
    const missing = ownReal.filter((item) => !names.has(item.label));
    if (missing.length > 0) {
      issues.push({ dimension: key, label: own.unit.label, claimed: ownReal.map((item) => item.label), evidence: [...names], reason: 'different_condition' });
    }
  }
  return issues;
}

/** A deliberately small polarity screen, not a grammar or an entailment model. */
function hasNegation(text) {
  const cleaned = norm(text)
    .replace(/是否|能否|可否|有无|与否|否则|不错|不仅|不但|不论|无论|不断|不久|不同|不少|不锈|不定形|无定形|无疑|无需质疑|非常/g, ' ');
  return /(?:不会|不能|无法|未能|尚未|没有|没发现|未见|未发现|未检测到|未观察到|不存在|并非|不是|不具有|不具备|不得|不应|禁止|排除|避免|缺乏|缺少|不包含|不包括|不受|未受|[不未没无否勿非])/u.test(cleaned)
    || /\b(?:no|not|never|neither|nor|without|cannot|unable|fail(?:s|ed)?\s+to)\b|\b(?:can|do|does|did|is|are|was|were|will|would|could|should|has|have|had)n['’]?t\b/i.test(String(text ?? ''));
}

/**
 * Find the original sentence window that best supports a query or claim.
 * The return value always contains exact offsets into ONE supplied snapshot,
 * so a client can mark the matching text without re-tokenizing or guessing.
 * Shared topic words are only an overlap signal; numeric agreement is reported
 * separately and never treated as proof of entailment.
 */
export function matchEvidenceSpans(query, result) {
  const cleanQuery = String(query ?? '').trim();
  let terms = [];
  try { terms = [...new Set(tokenizeQuery(cleanQuery).terms.map(norm).filter(Boolean))]; } catch { terms = []; }
  const claimedNumbers = numericValues(cleanQuery);
  const empty = {
    schema: 'workspace-evidence-match-v1', query: cleanQuery, status: 'no_match',
    terms_total: terms.length, coverage: 0, matched_terms: [], missing_terms: terms.slice(0, 24),
    numeric_consistent: null, claimed_numbers: claimedNumbers, missing_numbers: [], candidate_count: 0,
    negation_conflict: null, query_negated: hasNegation(cleanQuery), evidence_negated: null,
    source: null, chunk_index: null, start_line: null, end_line: null, start_char: null, end_char: null,
    quote: '',
  };
  if (!result || terms.length === 0) return empty;
  const queryNegated = hasNegation(cleanQuery);
  const snapshots = [];
  if (typeof result.evidence?.text === 'string') snapshots.push({ source: 'primary', ...result.evidence });
  if (Array.isArray(result.evidence_context)) {
    for (const context of result.evidence_context) {
      if (typeof context?.text === 'string') snapshots.push({ source: 'context', ...context });
    }
  }
  if (Array.isArray(result.supporting_evidence)) {
    for (const supporting of result.supporting_evidence) {
      if (typeof supporting?.text === 'string') snapshots.push({ source: 'supporting', ...supporting });
    }
  }
  if (snapshots.length === 0 && typeof result.snippet === 'string' && result.snippet.trim() !== '') {
    snapshots.push({ source: 'snippet', text: result.snippet, start_line: Number.isInteger(result.line) ? result.line : null, chunk_index: null });
  }
  if (snapshots.length === 0) return { ...empty, status: 'no_evidence' };
  const candidates = [];
  for (const snapshot of snapshots) {
    const units = sentenceUnits(snapshot.text);
    for (let i = 0; i < units.length; i++) {
      for (let count = 1; count <= 3 && i + count <= units.length; count++) {
        const start = units[i].start;
        const end = units[i + count - 1].end;
        const quote = snapshot.text.slice(start, end);
        if (count > 1 && quote.length > 600) break;
        const compact = norm(quote).replace(/\s+/g, '');
        const matched = terms.filter((term) => compact.includes(term));
        const coverage = round(matched.length / terms.length);
        const candidateNumbers = numericValues(quote);
        const missingNumbers = claimedNumbers.filter((value) => !candidateNumbers.includes(value));
        const numericConsistent = claimedNumbers.length === 0 ? null : missingNumbers.length === 0;
        const quoteNegated = hasNegation(quote);
        const negationConflict = quoteNegated === queryNegated ? null : true;
        const rank = coverage - (numericConsistent === false ? 0.25 : 0) - (negationConflict ? 0.15 : 0);
        const baseLine = Number.isInteger(snapshot.start_line) ? snapshot.start_line : null;
        const startLine = baseLine === null ? null : baseLine + lineAtOffset(snapshot.text, start);
        const endLine = baseLine === null ? null : baseLine + lineAtOffset(snapshot.text, Math.max(start, end - 1));
        candidates.push({
          source: snapshot.source, chunk_index: Number.isInteger(snapshot.chunk_index) ? snapshot.chunk_index : null,
          start_line: startLine, end_line: endLine, start_char: start, end_char: end, quote,
          coverage, matched_terms: matched, missing_terms: terms.filter((term) => !matched.includes(term)).slice(0, 24),
          matched_count: matched.length, terms_total: terms.length,
          numeric_consistent: numericConsistent, missing_numbers: missingNumbers,
          negation_conflict: negationConflict, evidence_negated: quoteNegated, rank: round(rank),
        });
      }
    }
  }
  if (candidates.length === 0) return empty;
  // Prefer the highest adjusted coverage: missing numbers and a different
  // polarity are penalties, not verdicts. Then prefer the shorter span and
  // original order (primary chunk before an identical context match).
  const order = new Map(candidates.map((candidate, index) => [candidate, index]));
  candidates.sort((a, b) => (b.rank - a.rank) || (b.coverage - a.coverage) || ((a.end_char - a.start_char) - (b.end_char - b.start_char)) || (order.get(a) - order.get(b)));
  const best = candidates[0];
  return {
    schema: 'workspace-evidence-match-v1', query: cleanQuery, status: best.coverage > 0 ? 'matched' : 'no_match',
    terms_total: terms.length, coverage: best.coverage, matched_terms: best.matched_terms, missing_terms: best.missing_terms,
    numeric_consistent: best.numeric_consistent, claimed_numbers: claimedNumbers, missing_numbers: best.missing_numbers,
    negation_conflict: best.negation_conflict, query_negated: queryNegated, evidence_negated: best.evidence_negated,
    candidate_count: candidates.length, source: best.source, chunk_index: best.chunk_index,
    start_line: best.start_line, end_line: best.end_line, start_char: best.start_char, end_char: best.end_char, quote: best.quote,
  };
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
  const allConflicts = [];
  const packChecks = evidenceConflicts(query, results);
  let semanticWarning = '';
  for (const item of claims) {
    const result = Number.isInteger(item.source) && item.source >= 1 ? results[item.source - 1] : null;
    if (!result) {
      citations.push({ ...item, assessment: 'citation_out_of_range', reason: `正文引用 [${item.source}]，但本次仅返回 ${results.length} 条证据`, evidence: null });
      continue;
    }
    const text = String(result.snippet ?? '').trim();
    const match = matchEvidenceSpans(item.claim, result);
    const supportText = match.status === 'matched' ? match.quote : text;
    const coverage = match.status === 'matched'
      ? { ratio: match.coverage, matched: match.matched_terms.length, total: match.terms_total, terms: match.matched_terms.slice(0, 20) }
      : lexicalCoverage(item.claim, text);
    let semantic = null;
    if (!semanticWarning && requestedMode !== 'lexical' && embedding) {
      try { semantic = await semanticSimilarity(embedding, item.claim, supportText); }
      catch (error) { semanticWarning = `语义复核未完成（保留关键词覆盖结果）：${error?.message ?? error}`; }
    }
    if (semanticWarning === '' && requestedMode !== 'lexical' && embedding && semantic === null) {
      semanticWarning = '当前嵌入接口未产生可用的语义相似度，仅报告关键词覆盖。';
    }
    const coverageRatio = coverage?.ratio ?? null;
    const numericConflict = match.numeric_consistent === false;
    const negationConflict = match.negation_conflict === true;
    const arithmetic = checkArithmeticClaims(item.claim);
    const derivationConflict = arithmetic.mismatches > 0;
    const sourceConflicts = numericEvidenceConflicts(item.claim, item.source, results);
    allConflicts.push(...sourceConflicts);
    const conditionIssues = conditionMismatches(item.claim, match.status === 'matched' ? match.quote : text);
    const conditionWarning = conditionIssues.length > 0
      ? `陈述中的条件/范围词（${[...new Set(conditionIssues.flatMap((issue) => issue.claimed))].join('、')}）与匹配证据句不一致或未在句中出现（证据：${conditionIssues.map((issue) => issue.evidence.length ? issue.evidence.join('/') : '未出现').join('；')}），已降级；请对照原文核对材料、温度、加载方式、环境或工艺等条件。`
      : '';
    let assessment = 'weak_or_unsupported';
    if (!numericConflict && !negationConflict && ((coverageRatio !== null && coverageRatio >= 0.75) || (semantic !== null && semantic >= 0.72))) assessment = 'strong_overlap';
    else if (!numericConflict && !negationConflict && ((coverageRatio !== null && coverageRatio >= 0.45) || (semantic !== null && semantic >= 0.58))) assessment = 'partial_overlap';
    if ((derivationConflict || sourceConflicts.length > 0 || conditionIssues.length > 0) && assessment === 'strong_overlap') assessment = 'partial_overlap';
    citations.push({
      ...item, assessment,
      lexical_coverage: coverageRatio, semantic_similarity: round(semantic),
      evidence_match: match,
      ...(numericConflict ? { match_warning: `陈述中的数字 ${match.missing_numbers.join('、')} 未出现在匹配出的证据句中，已降级，请对照原句核对。` } : {}),
      ...(negationConflict ? { match_warning: '陈述与匹配句的肯定/否定方向可能不一致，已降级，请人工对照原句核对。' } : {}),
      ...(conditionWarning ? { condition_warning: conditionWarning, condition_mismatches: conditionIssues } : {}),
      ...(derivationConflict ? { arithmetic_warning: arithmetic.checks.filter((check) => check.status === 'mismatch').map((check) => `原文数字 ${check.from}→${check.to} 按所列口径复算约 ${check.computed_percent}%，陈述写 ${check.reported_percent}%；不能直接照抄为该增幅。`).join(' ') } : {}),
      ...(sourceConflicts.length ? { source_conflict_warning: `另有 ${sourceConflicts.length} 条匹配证据给出不同数值（${sourceConflicts.map((conflict) => `[${conflict.other_source}] ${conflict.other_value}`).join('、')}），请核对条件并分别归属来源，不能据此断言单一取值。` } : {}),
      arithmetic_check: arithmetic,
      numeric_source_conflicts: sourceConflicts,
      evidence: { path: result.path, title: result.title, line: result.line, snippet: text },
    });
  }
  const counts = {};
  for (const c of citations) counts[c.assessment] = (counts[c.assessment] ?? 0) + 1;
  const uniqueSources = new Set(citations.map((c) => c.source)).size;
  const arithmeticChecks = citations.flatMap((c) => c.arithmetic_check?.checks ?? []);
  const arithmeticWarnings = arithmeticChecks.filter((check) => check.status === 'mismatch');
  // A missing number or a possibly reversed polarity is a match warning, not a
  // harmless detail. Do not let a citation be downgraded to weak while the
  // aggregate report still says that no review rule was triggered.
  const matchWarnings = citations.filter((c) => c.match_warning);
  const conditionWarnings = citations.filter((c) => c.condition_warning);
  const weakCitations = citations.filter((c) => c.assessment === 'weak_or_unsupported');
  const outOfRangeCitations = citations.filter((c) => c.assessment === 'citation_out_of_range');
  const weakWarning = weakCitations.length > 0
    ? `有 ${weakCitations.length} 条陈述在对应引用中只有弱重合或没有词面重合（${weakCitations.map((c) => `[${c.source}]`).join('、')}）；这不证明引用错误，但请对照原始句核实是否引错来源或由语义复核兜底。`
    : '';
  const outOfRangeWarning = outOfRangeCitations.length > 0
    ? `有 ${outOfRangeCitations.length} 条引用编号超出本次返回的 ${results.length} 条证据（${outOfRangeCitations.map((c) => `[${c.source}]`).join('、')}），无法核验，请修正编号或重新检索核对。`
    : '';
  // cite_check normally audits claims that already carry [n] markers. A confident
  // answer with no markers at all would otherwise receive a zero-warning report,
  // which looks like a pass even though none of its statements was checked.
  // This is deliberately only a wording heuristic: it distinguishes an explicit
  // evidence-gap/refusal statement from an apparently confident uncited answer;
  // it cannot decide whether a refusal was warranted or whether a claim is true.
  const noCitations = citations.length === 0;
  const abstentionPattern = /(?:证据|资料|信息).{0,8}(?:不足|不够|有限)|(?:无法|不能).{0,4}(?:确认|确定|判断|核实|断言|回答)|不足以|缺少.{0,8}(?:证据|资料|信息)|(?:不知道|无法回答|不能回答)|请.{0,8}(?:补充|限定|明确|提供).{0,8}(?:信息|资料|范围|条件|问题)/u;
  const abstentionDetected = noCitations && abstentionPattern.test(answer);
  const uncitedWarning = noCitations && !abstentionDetected
    ? '回答没有可核对的 [n] 引用；cite_check 未审查任何陈述，因此不能视为通过。请补充可定位的引用，或若证据不足则明确说明缺项并弃答/请求限定。'
    : '';
  let strongestEvidence = null;
  let undercallWarning = '';
  if (abstentionDetected) {
    let best = null;
    for (let index = 0; index < results.length; index++) {
      const match = matchEvidenceSpans(query, results[index]);
      if (match.status !== 'matched') continue;
      if (!best || match.coverage > best.coverage || (match.coverage === best.coverage && match.matched_terms.length > best.matched_terms.length)) best = { ...match, source: index + 1, path: results[index].path ?? null, line: results[index].line ?? null };
    }
    if (best) {
      strongestEvidence = { source: best.source, path: best.path, line: best.line, coverage: best.coverage, matched_terms: best.matched_terms, quote: quoteExcerpt(best.quote) };
      if (best.coverage >= 0.75 && best.matched_terms.length >= 2) {
        undercallWarning = `回答被识别为弃答/请求限定，但 [${best.source}] 的匹配句与问题词面重合度 ${Math.round(best.coverage * 100)}%（命中 ${best.matched_terms.length} 个关键词）；请核对是否漏读了可用证据，或是否因缺少关键条件而确需拒答。`;
      }
    }
  }
  const answerMentions = (side) => {
    const numbers = String(side.value ?? '').normalize('NFKC').match(/-?\d+(?:\.\d+)?/g) ?? [];
    if (numbers.length === 0) return true;
    const normalized = answer.normalize('NFKC');
    return numbers.every((number) => {
      const escaped = number.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      return new RegExp(`(?<![\\d.\\-])${escaped}(?![\\d.])`, 'u').test(normalized);
    });
  };
  const unaddressedConflicts = packChecks.conflicts.filter((conflict) => !(answerMentions(conflict.left) && answerMentions(conflict.right)));
  const unaddressedWarning = unaddressedConflicts.length > 0
    ? `证据包中有 ${unaddressedConflicts.length} 处同单位数值差异没有在回答中并列说明（${unaddressedConflicts.map((conflict) => `[${conflict.left.source}] ${conflict.left.value} 与 [${conflict.right.source}] ${conflict.right.value} ${conflict.unit}`).join('；')}）；请并列来源与适用条件，或说明为何只采用其中一个，不能把单一取值当作已确认结论。`
    : '';
  const reviewNeeded = arithmeticWarnings.length > 0 || allConflicts.length > 0 || matchWarnings.length > 0 || Boolean(uncitedWarning) || weakCitations.length > 0 || outOfRangeCitations.length > 0 || conditionWarnings.length > 0 || Boolean(undercallWarning) || unaddressedConflicts.length > 0;
  const reviewGuidance = '规则触发只表示不能直接给出无条件结论：请核对原始来源/条件；对数字缺失或肯定/否定方向不一致的警告，请对照匹配原句并补足限定，不能把相似当成已核实；对算术错误同时写出原文数值与正确复算或明确说明源文不自洽；对来源数值冲突并列来源，不擅自择一。证据仍不足时只说明缺项，不编造理由。';
  const noTriggerGuidance = '未触发算术/跨来源数值规则不等于事实已核实；仍需对照原文，关键证据缺失时明确拒答或请求限定。';
  return {
    action: 'cited', query, query_length: query.length, answer_chars: answer.length,
    requested_mode: requestedMode, returned_evidence: results.length,
    citations_found: citations.length, unique_sources: uniqueSources,
    summary: { ...counts, strong_overlap: counts.strong_overlap ?? 0, partial_overlap: counts.partial_overlap ?? 0, weak_or_unsupported: counts.weak_or_unsupported ?? 0, citation_out_of_range: counts.citation_out_of_range ?? 0 },
    ...(semanticWarning ? { semantic_warning: semanticWarning } : {}),
    evidence_checks: packChecks,
    trust_checks: {
      schema: 'workspace-citation-trust-checks-v1',
      arithmetic: { checked: arithmeticChecks.length, mismatches: arithmeticWarnings.length, items: arithmeticChecks },
      numeric_source_conflicts: allConflicts,
      condition_checks: {
        checked_with_citations: citations.length,
        warnings: conditionWarnings.length,
        items: conditionWarnings.map((c) => ({ source: c.source, claim: c.claim, issues: c.condition_mismatches })),
        note: '仅对带引用陈述做中英文条件/范围词的词面比对；不识别同义改写、数值范围或隐含条件，误报和漏报都可能存在。',
      },
      coverage: {
        schema: 'workspace-citation-coverage-v1', weak: weakCitations.length, out_of_range: outOfRangeCitations.length,
        warning: [weakWarning, outOfRangeWarning].filter(Boolean).join(' '),
      },
      evidence_pack_conflicts: {
        ...packChecks,
        unaddressed: unaddressedConflicts,
        warning: unaddressedWarning,
        note: `${packChecks.note} 回答级判断只检查冲突两侧数值是否都出现，不等于回答已解释冲突或处理正确。`,
      },
      abstention_check: {
        citations_found: citations.length,
        abstention_detected: abstentionDetected,
        possible_undercall: Boolean(undercallWarning),
        strongest_evidence: strongestEvidence,
        warning: [uncitedWarning, undercallWarning].filter(Boolean).join(' '),
        note: '仅用措辞区分显式弃答与无引用断言，并以问题与返回证据句的词面重合提示可能漏读；不判断弃答是否必要或答案是否事实正确。',
      },
      status: reviewNeeded ? 'manual_review_required' : 'no_rule_triggered',
      guidance: [uncitedWarning, weakWarning, outOfRangeWarning, undercallWarning, unaddressedWarning, reviewNeeded ? reviewGuidance : noTriggerGuidance].filter(Boolean).join(' '),
    },
    citations,
    notes: [
      '编号对应当前重新检索返回的证据；回答复用时请保留同一查询、范围与检索模式，否则编号可能指向不同文档。',
      '优先在 evidence、evidence_context 与同文档补充证据的原始句中定位最匹配句段；返回 quote、行号及字符偏移，数字缺失或肯定/否定方向可能相反时会降级。',
      'strong/partial/weak 只是关键词重合与向量相似度的筛查，不是事实核验、蕴含判断或引用正确性的证明。',
      'citation_out_of_range 表示编号没有对应证据；被标为 weak 仍可能成立，请读取原文核对。',
      '没有 [n] 引用的答案不会被判为通过：显式说明证据不足/请补充限定时可被识别为弃答；看似确定的无引用断言会触发人工复核。此判断仅基于措辞。',
      'weak_overlap、引用越界、条件词不一致或证据包内的同单位数值差异都会触发人工复核；这些只是筛查，可能误报或漏报，不能替代原文核对、统计判断或事实裁决。',
      'evidence_checks / evidence_pack_conflicts 在作答前列出返回证据中与问题词面较匹配句子的同单位异值；它不知道指标定义、材料/温度/厚度等条件，不判断哪一方正确。只有回答同时写出两侧数值时才不算“未并列”，写完也不代表冲突已解决。',
      '弃答提示会用问题与返回证据最佳匹配句的词面重合判断是否可能漏读；高重合不等于证据已足以回答，低重合也不等于确实没有可用证据。',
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
