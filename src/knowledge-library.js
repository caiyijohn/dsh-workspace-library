import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';

const CJK_CLASS = '\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff';
const CJK_RE = new RegExp(`[${CJK_CLASS}]`, 'u');
const CJK_RUN_RE = new RegExp(`[${CJK_CLASS}]+`, 'gu');
const EN_STOP = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'by', 'can', 'could', 'did', 'do', 'does', 'for',
  'from', 'how', 'i', 'in', 'is', 'it', 'me', 'my', 'of', 'on', 'or', 'please', 'should',
  'that', 'the', 'their', 'them', 'there', 'these', 'they', 'this', 'those', 'to', 'was',
  'we', 'were', 'what', 'when', 'where', 'which', 'who', 'why', 'will', 'with', 'would',
  'you', 'your',
]);
const CN_QUESTION_PHRASES = [
  '帮我找找', '帮我查找', '帮我找', '帮我查', '请问一下', '告诉我', '有哪些', '是什么', '什么是',
  '为什么', '为何', '怎么样', '怎么', '怎样', '如何', '哪些', '哪个', '哪里', '哪种', '是否',
  '能否', '可以', '请问', '一下', '关于', '有关', '以及', '或者', '还是', '这个', '那个',
  '这些', '那些', '其中', '里面', '我们', '你们', '他们', '它们', '自己', '什么',
];
const CN_SINGLE_STOP = new Set([...'的是了有和与在中吗呢吧啊好能要请你我他它这那为对把被太也都很就']);
const CN_PARTICLE = new Set([...'的了是吗呢吧啊呀嘛之其']);
const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

function fail(message) {
  throw new Error(message);
}

/** Canonical KB-relative path (forward slashes, .md extension, no traversal). */
export function normalizeRelPath(input) {
  if (typeof input !== 'string') fail('path 必须是字符串');
  let s = input.trim().replace(/\\/g, '/');
  if (s === '') fail('path 不能为空');
  if (/^[a-zA-Z]:/.test(s) || s.startsWith('/')) {
    fail('path 必须是相对知识库根目录的路径（例如 DYNA2/xxx.md），不能是绝对路径');
  }
  const parts = [];
  for (const segment of s.split('/')) {
    if (segment === '' || segment === '.') continue;
    if (segment === '..') fail('path 不能包含 ..（禁止越出知识库目录）');
    if (/[\u0000-\u001f<>:"|?*]/.test(segment)) fail('path 包含非法字符（<>:"|?* 或控制字符）');
    if (/[ .]$/.test(segment)) fail('path 的目录名/文件名不能以空格或点结尾');
    parts.push(segment);
  }
  if (parts.length === 0) fail('path 不能为空');
  let rel = parts.join('/');
  if (!rel.toLowerCase().endsWith('.md')) {
    if (path.posix.basename(rel).includes('.')) fail('知识库文件必须是 Markdown（.md）');
    rel += '.md';
  }
  return rel;
}

export function sanitizeCollectionName(input) {
  if (typeof input !== 'string') fail('collection 必须是字符串');
  const name = input.trim();
  if (name === '') fail('collection 不能为空');
  if (name === '.' || name === '..' || name.startsWith('.')) fail('collection 不能以点开头');
  if (/[\\/:*?"<>|\u0000-\u001f]/.test(name)) fail('collection 不能包含 \\ / : * ? " < > | 等字符');
  if (/[ .]$/.test(name)) fail('collection 不能以空格或点结尾');
  if (WINDOWS_RESERVED.test(name)) fail('collection 不能使用 Windows 保留名');
  if (Array.from(name).length > 80) fail('collection 名称过长（最多 80 字符）');
  return name;
}

export function sanitizeDocFilename(title) {
  let base = String(title).trim().replace(/\.md$/i, '');
  base = base.replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim();
  base = base.replace(/[ .]+$/g, '');
  if (base === '') base = '未命名';
  if (WINDOWS_RESERVED.test(base)) base = `doc-${base}`;
  const chars = Array.from(base);
  if (chars.length > 96) base = chars.slice(0, 96).join('').replace(/[ .]+$/g, '') || '未命名';
  return `${base}.md`;
}

function extractTitle(raw, rel) {
  if (/^---[ \t]*\r?\n/.test(raw)) {
    const fm = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(raw);
    if (fm !== null) {
      const m = /^title[ \t]*:[ \t]*(.+?)[ \t]*$/m.exec(fm[1]);
      if (m !== null) {
        const value = m[1].replace(/^['"]|['"]$/g, '').trim();
        if (value !== '') return value;
      }
    }
  }
  let fence = false;
  const lines = raw.split(/\r?\n/);
  const max = Math.min(lines.length, 160);
  for (let i = 0; i < max; i++) {
    const line = lines[i];
    if (/^\s*(```|~~~)/.test(line)) { fence = !fence; continue; }
    if (fence) continue;
    const heading = /^#\s+(.+?)\s*#*\s*$/.exec(line.trim());
    if (heading !== null) return heading[1].trim();
  }
  return rel.split('/').pop().replace(/\.md$/i, '');
}

/** Turn a question or keyword query into CJK bigrams and stemmed ASCII words. */
export function tokenizeQuery(query) {
  if (typeof query !== 'string') fail('query 必须是字符串');
  if (query.length > 1000) fail('query 过长（最多 1000 字符）');
  const normalized = query.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
  if (normalized === '') fail('query 不能为空');
  const phrase = normalized.length >= 2 && normalized.length <= 100 ? normalized : '';
  let cleaned = normalized;
  for (const stop of CN_QUESTION_PHRASES) cleaned = cleaned.split(stop).join(' ');
  const terms = new Set();
  const cjkRuns = cleaned.match(CJK_RUN_RE) ?? [];
  for (const run of cjkRuns) {
    if (run.length === 1) {
      if (!CN_SINGLE_STOP.has(run)) terms.add(run);
      continue;
    }
    for (let i = 0; i < run.length - 1; i++) {
      const bigram = run.slice(i, i + 2);
      if (CN_PARTICLE.has(bigram[0]) || CN_PARTICLE.has(bigram[1])) continue;
      terms.add(bigram);
    }
  }
  const latinSource = cleaned.replace(CJK_RUN_RE, ' ');
  for (const token of latinSource.match(/[a-z0-9]+/g) ?? []) {
    if (token.length < 2 || EN_STOP.has(token)) continue;
    terms.add(token);
    if (token.endsWith('ies') && token.length > 4) terms.add(`${token.slice(0, -3)}y`);
    if (token.endsWith('ing') && token.length > 5) terms.add(token.slice(0, -3));
    if (token.endsWith('ed') && token.length > 4) terms.add(token.slice(0, -2));
    if (token.endsWith('es') && token.length > 4) terms.add(token.slice(0, -2));
    if (token.endsWith('s') && !token.endsWith('ss') && token.length > 3) terms.add(token.slice(0, -1));
  }
  return { phrase, terms: [...terms] };
}

function makeDoc(rel, raw, stat) {
  const clean = raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw;
  const rawNormalized = clean.normalize('NFKC');
  const title = extractTitle(clean, rel);
  const collection = rel.includes('/') ? rel.split('/')[0] : '未分类';
  return {
    rel,
    raw: rawNormalized,
    text: rawNormalized.toLowerCase(),
    title,
    titleLower: title.toLowerCase(),
    relLower: rel.toLowerCase(),
    collection,
    collectionLower: collection.toLowerCase(),
    size: stat.size,
    mtimeMs: stat.mtimeMs,
  };
}

function countOccurrences(text, term, max) {
  let count = 0;
  let first = -1;
  if (/^[a-z0-9]+$/.test(term)) {
    // Treat underscore as a word separator: users naturally search words that
    // occur inside identifiers such as LS-DYNA card names (*CONTACT_...).
    const re = new RegExp(`(?<![a-z0-9])${term}`, 'g');
    let match;
    while (count < max && (match = re.exec(text)) !== null) {
      if (first < 0) first = match.index;
      count++;
    }
    return { count, first };
  }
  let from = 0;
  while (count < max) {
    const index = text.indexOf(term, from);
    if (index < 0) break;
    if (first < 0) first = index;
    count++;
    from = index + 1;
  }
  return { count, first };
}

function makeSnippet(doc, index, contextChars) {
  const start = Math.max(0, index - Math.floor(contextChars / 3));
  const end = Math.min(doc.raw.length, start + contextChars);
  let snippet = doc.raw.slice(start, end).replace(/\s+/g, ' ').trim();
  if (start > 0) snippet = `…${snippet}`;
  if (end < doc.raw.length) snippet = `${snippet}…`;
  return snippet;
}

async function walkMarkdown(root) {
  const found = [];
  async function visit(dir) {
    let entries;
    try { entries = await fsp.readdir(dir, { withFileTypes: true }); } catch (error) {
      if (error && error.code === 'ENOENT') return;
      throw error;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue;
      const absolute = path.join(dir, entry.name);
      if (entry.isDirectory()) await visit(absolute);
      else if (entry.isFile() && entry.name.toLowerCase().endsWith('.md')) found.push(absolute);
    }
  }
  await visit(root);
  return found;
}

function requirePositiveInteger(value, name, fallback, max) {
  if (value === undefined || value === null) return fallback;
  if (!Number.isInteger(value) || value < 1) fail(`${name} 必须是正整数`);
  if (max !== undefined && value > max) fail(`${name} 不能超过 ${max}`);
  return value;
}

export class KnowledgeLibrary {
  constructor(root) {
    this.root = path.resolve(root);
    this.docs = new Map();
    this.scannedAt = 0;
    this.version = 0;
  }

  ensureRoot() {
    fs.mkdirSync(this.root, { recursive: true });
  }

  async refresh(options = {}) {
    this.ensureRoot();
    if (options.force === true) this.docs.clear();
    const files = await walkMarkdown(this.root);
    const seen = new Set();
    for (const file of files) {
      const rel = path.relative(this.root, file).split(path.sep).join('/');
      let stat;
      try { stat = await fsp.stat(file); } catch (error) {
        if (error && error.code === 'ENOENT') continue;
        throw error;
      }
      if (!stat.isFile()) continue;
      seen.add(rel);
      const existing = this.docs.get(rel);
      if (existing === undefined || existing.mtimeMs !== stat.mtimeMs || existing.size !== stat.size) {
        try {
          const raw = await fsp.readFile(file, 'utf8');
          this.docs.set(rel, makeDoc(rel, raw, stat));
        } catch (error) {
          if (error && error.code === 'ENOENT') { seen.delete(rel); continue; }
          throw error;
        }
      }
    }
    for (const rel of [...this.docs.keys()]) if (!seen.has(rel)) this.docs.delete(rel);
    this.scannedAt = Date.now();
    this.version++;
    return this.docs.size;
  }

  invalidate(rel) {
    if (typeof rel === 'string') this.docs.delete(rel);
    else this.docs.clear();
  }

  resolveExisting(relInput) {
    const rel = normalizeRelPath(relInput);
    const absolute = path.resolve(this.root, ...rel.split('/'));
    const back = path.relative(this.root, absolute);
    if (back === '' || back.startsWith('..') || path.isAbsolute(back)) fail('path 越出知识库根目录');
    let stat;
    try { stat = fs.lstatSync(absolute); } catch { fail(`文档不存在：${rel}`); }
    if (stat.isSymbolicLink() || !stat.isFile()) fail(`不是普通文件：${rel}`);
    return { rel, absolute };
  }

  async status() {
    await this.refresh();
    const collections = this.collectionStats();
    return {
      root: this.root,
      documents: this.docs.size,
      bytes: [...this.docs.values()].reduce((sum, doc) => sum + doc.size, 0),
      collections,
      scanned_at: new Date(this.scannedAt).toISOString(),
    };
  }

  collectionStats() {
    const byCollection = new Map();
    for (const doc of this.docs.values()) {
      const entry = byCollection.get(doc.collection) ?? { name: doc.collection, documents: 0, bytes: 0 };
      entry.documents++;
      entry.bytes += doc.size;
      byCollection.set(doc.collection, entry);
    }
    return [...byCollection.values()].sort((a, b) => b.documents - a.documents || a.name.localeCompare(b.name));
  }

  async collections() {
    await this.refresh();
    return { root: this.root, total_documents: this.docs.size, collections: this.collectionStats() };
  }

  async documents(options = {}) {
    await this.refresh();
    const limit = requirePositiveInteger(options.limit, 'limit', 50, 500);
    const offset = options.offset === undefined ? 0 : options.offset;
    if (!Number.isInteger(offset) || offset < 0) fail('offset 必须是非负整数');
    const collection = typeof options.collection === 'string' ? options.collection.trim().toLowerCase() : '';
    const query = typeof options.query === 'string' ? options.query.trim().toLowerCase() : '';
    const filtered = [...this.docs.values()].filter((doc) => {
      if (collection !== '' && doc.collectionLower !== collection) return false;
      if (query !== '' && !doc.titleLower.includes(query) && !doc.relLower.includes(query)) return false;
      return true;
    }).sort((a, b) => a.rel.localeCompare(b.rel));
    const items = filtered.slice(offset, offset + limit).map((doc) => ({
      path: doc.rel,
      title: doc.title,
      collection: doc.collection,
      bytes: doc.size,
      lines: doc.raw.split('\n').length,
    }));
    return { total: filtered.length, offset, returned: items.length, documents: items };
  }

  async search(options = {}) {
    const query = typeof options.query === 'string' ? options.query.trim() : '';
    if (query === '') fail('query 不能为空');
    const limit = requirePositiveInteger(options.limit, 'limit', 8, 30);
    const contextChars = requirePositiveInteger(options.context_chars, 'context_chars', 260, 800);
    const collection = typeof options.collection === 'string' ? options.collection.trim().toLowerCase() : '';
    // Internal pre-filter used by the browser's semantic/hybrid path. Keep the
    // public tool interface unchanged: this option is only passed by trusted
    // in-process callers and never serialized from MCP tool arguments.
    const allowedPaths = options.allowed_paths;
    if (allowedPaths !== undefined && !(allowedPaths instanceof Set)) fail('allowed_paths 必须是 Set');
    await this.refresh();
    const docs = [...this.docs.values()].filter((doc) => (collection === '' || doc.collectionLower === collection)
      && (allowedPaths === undefined || allowedPaths.has(doc.rel)));
    const started = Date.now();
    const tokenized = tokenizeQuery(query);
    let { terms, phrase } = tokenized;
    if (terms.length === 0) {
      // Pure generic question (for example just "请问一下") or punctuation only.
      const chars = [...new Set([...query.normalize('NFKC').toLowerCase()].filter((ch) => CJK_RE.test(ch) && !CN_SINGLE_STOP.has(ch)))];
      terms = chars;
    }
    if (terms.length === 0) return { query, terms_used: [], total_matches: 0, returned: 0, took_ms: 0, results: [] };
    const N = docs.length;
    if (N === 0) return { query, terms_used: terms, total_matches: 0, returned: 0, took_ms: 0, results: [] };
    const df = new Map();
    const termsWithData = terms.map((term) => {
      let count = 0;
      for (const doc of docs) if (doc.text.includes(term)) count++;
      df.set(term, count);
      return term;
    }).filter((term) => df.get(term) > 0);
    if (termsWithData.length === 0) {
      return { query, terms_used: terms, total_matches: 0, returned: 0, took_ms: Date.now() - started, results: [] };
    }
    let totalLength = 0;
    for (const doc of docs) totalLength += doc.text.length;
    const avgdl = Math.max(1, totalLength / N);
    const k1 = 1.2;
    const b = 0.75;
    const scored = [];
    for (const doc of docs) {
      let score = 0;
      let matched = 0;
      let best = null;
      let titleHits = 0;
      for (const term of termsWithData) {
        const { count, first } = countOccurrences(doc.text, term, 64);
        if (count === 0) continue;
        matched++;
        const dfv = df.get(term);
        const idf = Math.log(1 + (N - dfv + 0.5) / (dfv + 0.5));
        const tf = (count * (k1 + 1)) / (count + k1 * (1 - b + (b * doc.text.length) / avgdl));
        const value = idf * tf;
        score += value;
        if (best === null || value > best.value) best = { value, term, first };
        if (doc.titleLower.includes(term) || doc.relLower.includes(term)) titleHits++;
      }
      if (matched === 0) continue;
      score *= 0.5 + 0.5 * (matched / termsWithData.length);
      score += titleHits * 0.8;
      let pos = best.first;
      let exact = false;
      if (phrase !== '' && phrase.length <= 100) {
        const direct = doc.text.indexOf(phrase);
        if (direct >= 0) { score += 2.5; pos = direct; exact = true; }
      }
      scored.push({ doc, score, matched, exact, pos });
    }
    scored.sort((a, b2) => b2.score - a.score || b2.matched - a.matched || a.doc.rel.localeCompare(b2.doc.rel));
    const results = scored.slice(0, limit).map((item) => {
      const line = item.doc.text.slice(0, item.pos).split('\n').length;
      return {
        path: item.doc.rel,
        title: item.doc.title,
        collection: item.doc.collection,
        score: Number(item.score.toFixed(4)),
        matched_terms: item.matched,
        exact_phrase: item.exact,
        line,
        snippet: makeSnippet(item.doc, item.pos, contextChars),
      };
    });
    return {
      query,
      terms_used: termsWithData,
      total_matches: scored.length,
      returned: results.length,
      took_ms: Date.now() - started,
      results,
    };
  }

  async read(relInput, options = {}) {
    const { rel, absolute } = this.resolveExisting(relInput);
    const raw = (await fsp.readFile(absolute, 'utf8')).replace(/^\uFEFF/u, '');
    const lines = raw.split(/\r?\n/);
    if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop();
    const totalLines = lines.length;
    const offset = requirePositiveInteger(options.offset, 'offset', 1);
    const limit = requirePositiveInteger(options.limit, 'limit', 200, 1000);
    if (offset > totalLines) fail(`offset ${offset} 超出文档总行数 ${totalLines}`);
    const end = Math.min(totalLines, offset + limit - 1);
    const truncated = end < totalLines;
    return {
      path: rel,
      title: extractTitle(raw, rel),
      offset,
      end_line: end,
      total_lines: totalLines,
      truncated,
      ...(truncated ? { next_offset: end + 1 } : {}),
      text: lines.slice(offset - 1, end).join('\n'),
    };
  }

  async create(input) {
    const title = typeof input.title === 'string' ? input.title.trim() : '';
    if (title === '') fail('title 必须是非空字符串（文档标题）');
    if (typeof input.content !== 'string' || input.content.trim() === '') fail('content 必须是非空 Markdown 内容');
    this.ensureRoot();
    let rel;
    if (input.path !== undefined && input.path !== null && input.path !== '') {
      rel = normalizeRelPath(input.path);
    } else {
      const collection = input.collection === undefined ? '通用' : sanitizeCollectionName(input.collection);
      rel = `${collection}/${sanitizeDocFilename(title)}`;
    }
    const absolute = path.resolve(this.root, ...rel.split('/'));
    if (fs.existsSync(absolute)) fail(`文档已存在：${rel}。请使用 update 或 append，或换一个 title/path。`);
    let body = input.content.replace(/^\uFEFF/u, '').replace(/\r\n?/g, '\n').trim();
    const firstNonBlank = body.split('\n').find((line) => line.trim() !== '');
    if (firstNonBlank === undefined || !/^#\s+\S/.test(firstNonBlank.trim())) body = `# ${title}\n\n${body}`;
    body += '\n';
    fs.mkdirSync(path.dirname(absolute), { recursive: true });
    fs.writeFileSync(absolute, body, { encoding: 'utf8', flag: 'wx' });
    this.invalidate(rel);
    return { action: 'created', path: rel, absolute_path: absolute, bytes: Buffer.byteLength(body, 'utf8'), lines: body.split('\n').length - 1 };
  }

  async update(input) {
    const { rel, absolute } = this.resolveExisting(input.path);
    if (typeof input.content !== 'string' || input.content.trim() === '') fail('content 必须是非空 Markdown 内容（update 是整体替换正文）');
    let body = input.content.replace(/^\uFEFF/u, '').replace(/\r\n?/g, '\n').trim();
    if (!body.endsWith('\n')) body += '\n';
    fs.writeFileSync(absolute, body, 'utf8');
    this.invalidate(rel);
    return { action: 'updated', path: rel, absolute_path: absolute, bytes: Buffer.byteLength(body, 'utf8'), lines: body.split('\n').length - 1 };
  }

  async append(input) {
    const { rel, absolute } = this.resolveExisting(input.path);
    if (typeof input.content !== 'string' || input.content.trim() === '') fail('content 必须是非空 Markdown 内容');
    const addition = input.content.replace(/^\uFEFF/u, '').replace(/\r\n?/g, '\n').trim();
    const previous = fs.readFileSync(absolute, 'utf8').replace(/\r?\n/g, '\n');
    const base = previous.replace(/\s+$/u, '');
    const body = `${base}${base === '' ? '' : '\n\n'}${addition}\n`;
    fs.writeFileSync(absolute, body, 'utf8');
    this.invalidate(rel);
    return { action: 'appended', path: rel, absolute_path: absolute, bytes: Buffer.byteLength(body, 'utf8'), added_chars: addition.length };
  }

  async delete(relInput, options = {}) {
    const { rel, absolute } = this.resolveExisting(relInput);
    if (options.confirm !== true) fail('删除文档不可恢复；请显式传入 confirm:true 确认');
    fs.unlinkSync(absolute);
    this.invalidate(rel);
    return { action: 'deleted', path: rel, absolute_path: absolute };
  }

  async rebuild() {
    const count = await this.refresh({ force: true });
    return { action: 'rebuilt', documents: count, took: new Date(this.scannedAt).toISOString(), bytes: [...this.docs.values()].reduce((sum, doc) => sum + doc.size, 0) };
  }
}
