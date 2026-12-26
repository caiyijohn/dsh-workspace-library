/**
 * Pure quality rules for the workspace library (v2.4.1, first version).
 *
 * Everything in this module is deterministic and side-effect free. It only
 * describes text and proposes safe edits; it never reads or writes the
 * knowledge base, the original PDFs, the import manifest or the vector index.
 * Callers persist an explicit before/after backup before applying anything.
 */

export const QUALITY_RULES_VERSION = 'quality-rules-1.0';
export const QUALITY_FLAGS_VERSION = 'quality-flags-1.0';
export const QUALITY_RECORD_VERSION = 1;
export const LIBRARY_STATE_VERSION = 1;

/** Rules that are deterministic enough to be offered in the normalizer. */
export const RULES = [
  {
    id: 'control_chars',
    label: '移除 C0/C1 控制字符',
    description: '删除不可见的 C0/C1 控制码（NUL 等），保留换行、回车与制表符。',
  },
  {
    id: 'zero_width',
    label: '移除零宽与软连字符',
    description: '删除 U+00AD、U+200B–U+200F、U+2060、U+FEFF 等不可见字符。',
  },
  {
    id: 'template_pua',
    label: '移除模板装饰 PUA',
    description: '只删除已确认的版式装饰字符 U+E5CC、U+E5CE、U+E5CF、U+E5D2、U+E5E5；不猜公式符号。',
  },
  {
    id: 'cjk_spaces',
    countKey: 'cjk_char_spacing',
    label: '清理中文之间的多余空格',
    description: '删除两个中文字符或全角标点之间的半角/全角空格；不改英文与数字之间的空格，跳过代码围栏。',
  },
  {
    id: 'crlf',
    label: '统一换行为 LF',
    description: '把 CRLF 与孤立 CR 换成 LF；不删除 Markdown 行尾的两个空格。',
  },
];

export const SAFE_RULE_IDS = RULES.map((rule) => rule.id);

const CONTROL_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/gu;
const ZERO_WIDTH_RE = /[\u00AD\u200B-\u200F\u202A-\u202E\u2060\u2066-\u2069\uFEFF]/gu;
const TEMPLATE_PUA_RE = /[\uE5CC\uE5CE\uE5CF\uE5D2\uE5E5]/gu;
const PUA_RE = /[\uE000-\uF8FF]/gu;
const REPLACEMENT_RE = /\uFFFD/gu;
const ANGLE_RE = /<\/?[A-Za-z][A-Za-z0-9_.:-]*(?:\s[^<>]{0,120})?\/?>/gu;
const HTML_TAG_RE = /<\/?(?:table|thead|tbody|tr|td|th|span|small|sup|sub|div|p|br|u|i|b)\b[^>]{0,160}>/giu;
const REPEATED_CJK_RE = /([\u3400-\u4dbf\u4e00-\u9fff]{2,8})\1+/gu;
const EFFECTIVE_RE = /[A-Za-z0-9\u3400-\u4dbf\u4e00-\u9fff]/gu;

// Characters across which a formatting space in Chinese prose is an artifact.
const CJK_CLASS = '\\u3400-\\u4dbf\\u4e00-\\u9fff\\uf900-\\ufaff，。、；：？！（）【】《》〈〉「」『』“”‘’…—～·';
const CJK_GAP_RE = new RegExp(`(?<=[${CJK_CLASS}])[ \\t\\u3000]+(?=[${CJK_CLASS}])`, 'gu');

function countMatches(re, text) {
  re.lastIndex = 0;
  const matches = text.match(re);
  return matches ? matches.length : 0;
}

function collectMatches(re, text, limit = 3, span = 24) {
  re.lastIndex = 0;
  const out = [];
  let match;
  while ((match = re.exec(text)) && out.length < limit) {
    const start = Math.max(0, match.index - span);
    const end = Math.min(text.length, match.index + match[0].length + span);
    out.push({
      value: match[0],
      index: match.index,
      context: text.slice(start, end).replace(/\s+/g, ' '),
    });
    if (match[0].length === 0) re.lastIndex += 1;
  }
  return out;
}

function mapOutsideFences(text, fn) {
  const lines = text.split('\n');
  let fence = null;
  let changed = 0;
  const out = lines.map((line) => {
    const marker = /^\s*(```|~~~)/.exec(line);
    if (marker) {
      if (fence === null) fence = marker[1];
      else if (marker[1] === fence) fence = null;
      return line;
    }
    if (fence !== null) return line;
    return fn(line);
  });
  return { text: out.join('\n'), changed };
}

function countCjkSpaces(text) {
  let count = 0;
  mapOutsideFences(text, (line) => {
    const matches = line.match(CJK_GAP_RE);
    if (matches) count += matches.length;
    return line;
  });
  return count;
}

function pageMarkerInfo(text) {
  const ocr = [...text.matchAll(/<!--\s*page\s+(\d+)\s+of\s+(\d+)\s*-->/giu)].map((m) => ({ page: Number(m[1]), total: Number(m[2]) }));
  const plain = [...text.matchAll(/<!--\s*第\s*(\d+)\s*页\s*-->/gu)].map((m) => ({ page: Number(m[1]), total: null }));
  const markers = [...ocr, ...plain].sort((a, b) => a.page - b.page);
  const declared = [...new Set(ocr.map((m) => m.total).filter(Number.isFinite))];
  const numbers = markers.map((m) => m.page);
  const unique = [...new Set(numbers)];
  const missing = [];
  if (declared.length === 1) {
    for (let i = 1; i <= declared[0]; i += 1) if (!unique.includes(i)) missing.push(i);
  } else if (unique.length > 1) {
    for (let i = 1; i <= Math.max(...unique); i += 1) if (!unique.includes(i)) missing.push(i);
  }
  return { count: unique.length, declared: declared[0] ?? null, max: unique.length ? Math.max(...unique) : 0, missing, firstPage: unique[0] ?? null };
}

/**
 * Describe a Markdown text without changing it. Counts are deliberately
 * conservative (spacing runs, adjacent repeated CJK chunks, etc.) and are
 * indicators for review, not proof that a document is wrong.
 */
export function scanText(text) {
  const source = String(text ?? '');
  const controlMatches = [...source.matchAll(CONTROL_RE)];
  const zeroMatches = [...source.matchAll(ZERO_WIDTH_RE)];
  const templateMatches = [...source.matchAll(TEMPLATE_PUA_RE)];
  const puaMatches = [...source.matchAll(PUA_RE)]
    .filter((match) => !['\uE5CC', '\uE5CE', '\uE5CF', '\uE5D2', '\uE5E5'].includes(match[0]));
  const puaByCodepoint = new Map();
  for (const match of puaMatches) {
    const key = `U+${match[0].codePointAt(0).toString(16).toUpperCase().padStart(4, '0')}`;
    puaByCodepoint.set(key, (puaByCodepoint.get(key) || 0) + 1);
  }
  const puaCodepoints = [...puaByCodepoint.entries()].sort((a, b) => b[1] - a[1]).map(([codepoint, count]) => ({ codepoint, count }));
  const repeatedMatches = [...source.matchAll(REPEATED_CJK_RE)];
  const pageMarkers = pageMarkerInfo(source);
  const counts = {
    control_chars: controlMatches.length,
    zero_width: zeroMatches.length,
    template_pua: templateMatches.length,
    private_use: puaMatches.length,
    replacement: countMatches(REPLACEMENT_RE, source),
    cjk_char_spacing: countCjkSpaces(source),
    repeated_cjk: repeatedMatches.length,
    angle_markup: countMatches(ANGLE_RE, source),
    html_tags: countMatches(HTML_TAG_RE, source),
    crlf: countMatches(/\r\n|\r/g, source),
  };
  const flags = {
    control_chars: counts.control_chars > 0,
    zero_width: counts.zero_width > 0,
    template_pua: counts.template_pua > 0,
    private_use: counts.private_use > 0,
    replacement: counts.replacement > 0,
    cjk_char_spacing: counts.cjk_char_spacing > 0,
    repeated_cjk: counts.repeated_cjk > 0,
    angle_markup: counts.angle_markup > 0,
    html_tags: counts.html_tags > 0,
    crlf: counts.crlf > 0,
  };
  return {
    version: QUALITY_FLAGS_VERSION,
    chars: source.length,
    bytes: Buffer.byteLength(source, 'utf8'),
    lines: source ? source.split('\n').length : 0,
    counts,
    flags,
    pua: { total: puaMatches.length, codepoints: puaCodepoints.slice(0, 20), more: Math.max(0, puaCodepoints.length - 20) },
    pageMarkers,
    samples: {
      private_use: collectMatches(/[\uE000-\uE5CB\uE5CD\uE5D0\uE5D1\uE5D3-\uE5E4\uE5E6-\uF8FF]/gu, source, 3),
      replacement: collectMatches(REPLACEMENT_RE, source, 3),
      repeated_cjk: collectMatches(REPEATED_CJK_RE, source, 5),
      cjk_char_spacing: collectMatches(CJK_GAP_RE, source, 3),
      angle_markup: collectMatches(ANGLE_RE, source, 3),
    },
  };
}

/**
 * Apply the chosen deterministic rules. Unsupported rule ids are rejected so
 * callers cannot mistake a typo for a no-op.
 */
export function normalizeText(text, ruleIds = SAFE_RULE_IDS) {
  if (!Array.isArray(ruleIds)) throw new Error('规则列表必须是数组');
  const known = new Map(RULES.map((rule) => [rule.id, rule]));
  const selected = [];
  for (const id of ruleIds) {
    if (!known.has(id)) throw new Error(`未知的规范化规则：${id}`);
    if (!selected.includes(id)) selected.push(id);
  }
  let current = String(text ?? '');
  const original = current;
  const applied = [];
  const applyGlobal = (id, re, replacer = '') => {
    re.lastIndex = 0;
    const before = current;
    const matches = current.match(re);
    current = current.replace(re, replacer);
    applied.push({ id, label: known.get(id).label, count: matches ? matches.length : 0, charsBefore: before.length, charsAfter: current.length });
  };
  if (selected.includes('crlf')) {
    const matches = current.match(/\r\n|\r/g);
    current = current.replace(/\r\n?/g, '\n');
    applied.push({ id: 'crlf', label: known.get('crlf').label, count: matches ? matches.length : 0, charsBefore: original.length, charsAfter: current.length });
  }
  if (selected.includes('control_chars')) applyGlobal('control_chars', CONTROL_RE);
  if (selected.includes('zero_width')) applyGlobal('zero_width', ZERO_WIDTH_RE);
  if (selected.includes('template_pua')) applyGlobal('template_pua', TEMPLATE_PUA_RE);
  if (selected.includes('cjk_spaces')) {
    let gaps = 0;
    const mapped = mapOutsideFences(current, (line) => {
      const matches = line.match(CJK_GAP_RE);
      if (matches) gaps += matches.length;
      return line.replace(CJK_GAP_RE, '');
    });
    current = mapped.text;
    applied.push({ id: 'cjk_spaces', label: known.get('cjk_spaces').label, count: gaps, charsBefore: original.length, charsAfter: current.length });
  }
  applied.sort((a, b) => SAFE_RULE_IDS.indexOf(a.id) - SAFE_RULE_IDS.indexOf(b.id));
  const totalChanges = applied.reduce((sum, item) => sum + item.count, 0);
  return {
    version: QUALITY_RULES_VERSION,
    text: current,
    changed: current !== original,
    totalChanges,
    applied,
    bytesBefore: Buffer.byteLength(original, 'utf8'),
    bytesAfter: Buffer.byteLength(current, 'utf8'),
  };
}

/**
 * Lightweight line preview for the normalizer. Safe rules do not add or remove
 * lines, so changed lines are aligned by index; a defensive fallback covers
 * CR-only inputs that become more lines after normalization.
 */
export function diffNormalized(before, after, limit = 60) {
  const a = String(before ?? '').split('\n');
  const b = String(after ?? '').split('\n');
  const changed = [];
  const total = Math.max(a.length, b.length);
  for (let i = 0; i < total; i += 1) {
    if (a[i] !== b[i]) changed.push({ line: i + 1, before: a[i] ?? '', after: b[i] ?? '' });
  }
  const shown = changed.slice(0, limit);
  return {
    changedLines: shown.map((row) => ({
      line: row.line,
      before: row.before.length > 240 ? `${row.before.slice(0, 240)}…` : row.before,
      after: row.after.length > 240 ? `${row.after.slice(0, 240)}…` : row.after,
    })),
    totalChangedLines: changed.length,
    truncated: changed.length > shown.length,
  };
}

/**
 * Preflight gate for a freshly extracted raw document.
 *
 * verdict:
 *   pass    — no medium/high issue (low-risk cleanups may still be listed)
 *   warning — write, but mark for proofreading
 *   blocked — do not write until the user chooses OCR retry / accept risk / cancel
 *
 * A block is based on observable extraction failure signals only. Nothing here
 * asserts that the document's scientific content is correct.
 */
export function preflightText(raw, context = {}) {
  const source = String(raw ?? '');
  const metrics = scanText(source);
  const pages = Number.isInteger(context.pages) && context.pages > 0 ? context.pages : null;
  const extractor = String(context.extractor ?? '');
  const withoutComments = source.replace(/<!--[\s\S]*?-->/g, '');
  const effectiveChars = countMatches(EFFECTIVE_RE, withoutComments);
  const issues = [];
  const add = (code, severity, title, detail, count, autoFixable = false) => {
    issues.push({ code, severity, title, detail, count, autoFixable });
  };
  const autoIds = [];
  for (const rule of RULES) {
    const count = metrics.counts[rule.countKey ?? rule.id];
    if (!count) continue;
    autoIds.push(rule.id);
    add(rule.id, 'low', rule.label, `预检发现 ${count} 处；导入时自动应用，并记入清理摘要。`, count, true);
  }
  const ratio = (count) => (metrics.chars ? count / metrics.chars : 0);
  if (metrics.counts.replacement >= 10 || ratio(metrics.counts.replacement) >= 0.001) {
    add('replacement_chars', 'high', '疑似大面积乱码（替换字符）', `发现 ${metrics.counts.replacement} 个 U+FFFD。建议重试本地 OCR，或核对原 PDF 后再决定。`, metrics.counts.replacement);
  } else if (metrics.counts.replacement > 0) {
    add('replacement_chars', 'medium', '少量乱码替换字符', `发现 ${metrics.counts.replacement} 个 U+FFFD，请校对。`, metrics.counts.replacement);
  }
  if (metrics.counts.private_use >= 50 || ratio(metrics.counts.private_use) >= 0.01) {
    add('private_use', 'high', '公式/符号区存在大量私有区字符', `发现 ${metrics.counts.private_use} 个 PUA（${metrics.pua.codepoints.slice(0, 4).map((p) => `${p.codepoint}×${p.count}`).join('、') || '见明细'}）。自动规则不会猜公式符号，请人工核对或用字体映射。`, metrics.counts.private_use);
  } else if (metrics.counts.private_use > 0) {
    add('private_use', 'medium', '存在私有区字符', `发现 ${metrics.counts.private_use} 个 PUA，可能是公式字体编码残留，请校对。`, metrics.counts.private_use);
  }
  if (metrics.counts.repeated_cjk >= 20) {
    add('repeated_cjk', 'high', '疑似大段识别重复', `发现 ${metrics.counts.repeated_cjk} 处相邻中文片段重复。建议改用本地 OCR 或核对原 PDF。`, metrics.counts.repeated_cjk);
  } else if (metrics.counts.repeated_cjk >= 3) {
    add('repeated_cjk', 'medium', '疑似重复字词', `发现 ${metrics.counts.repeated_cjk} 处相邻中文片段重复，请校对。`, metrics.counts.repeated_cjk);
  }
  if (metrics.counts.html_tags > 0) {
    add('html_residue', 'medium', 'HTML 结构残留', `发现 ${metrics.counts.html_tags} 个 HTML 标签，可能在界面里显示成源码或表格不完整。`, metrics.counts.html_tags);
  }
  if (pages && pages >= 3 && effectiveChars < Math.max(120, pages * 40)) {
    add('low_text_yield', 'high', '按页数看有效文字过少', `PDF 共 ${pages} 页，但只抽到约 ${effectiveChars} 个有效字符（阈值 ${Math.max(120, pages * 40)}）。很可能是扫描件未成功 OCR 或文字层缺失。`, effectiveChars);
  }
  if (pages && pages >= 2 && metrics.pageMarkers.count === 0) {
    add('missing_page_markers', 'medium', '缺少页标记', `共 ${pages} 页，但未找到可识别的页标记，分页定位可能不可靠。`, pages);
  } else if (pages && metrics.pageMarkers.missing.length > 0) {
    add('page_gap', 'medium', '页标记不连续', `共 ${pages} 页，缺少第 ${metrics.pageMarkers.missing.slice(0, 8).join('、')}${metrics.pageMarkers.missing.length > 8 ? ' 等' : ''} 页标记。`, metrics.pageMarkers.missing.length);
  }
  if (/the quick brown fox jumps over the lazy dog/i.test(source)) {
    add('ocr_boilerplate', 'high', '检测到 OCR 测试句', '识别结果里出现没有意义的 OCR 测试句（"quick brown fox"），该段不能当作正文采信。', 1);
  }
  const high = issues.filter((issue) => issue.severity === 'high');
  const medium = issues.filter((issue) => issue.severity === 'medium');
  const verdict = high.length ? 'blocked' : medium.length ? 'warning' : 'pass';
  return {
    version: QUALITY_FLAGS_VERSION,
    verdict,
    issues,
    counts: metrics.counts,
    highlights: {
      effectiveChars,
      pages,
      extractor: extractor || null,
      pageMarkers: metrics.pageMarkers,
      pua: { total: metrics.pua.total, codepoints: metrics.pua.codepoints.slice(0, 6) },
    },
    autoFixableRules: autoIds,
    samples: metrics.samples,
    metrics,
  };
}

export function ruleById(id) {
  return RULES.find((rule) => rule.id === id) || null;
}

export function compactIssue(issue) {
  return `${issue.title}${issue.count ? `（${issue.count}）` : ''}`;
}
