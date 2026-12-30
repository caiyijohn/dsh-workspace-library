#!/usr/bin/env node
/**
 * Build the read-only payload for the workspace knowledge browser.
 *
 * This only reads Markdown and existing provenance metadata. It never edits a
 * knowledge document. The short Chinese/English "abstract" is an extractive
 * preview (the source abstract when one is recognizable, otherwise opening
 * body text) and is labelled accordingly in the browser.
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { readMetadataStore, applyBibliographicRecord } from '../src/bibliographic-store.js';
import {
  CLASSIFICATION_STORE_VERSION, emptyClassificationStore, readClassificationStore,
  materializeLegacyCategories, resolveEffectiveCategory, categoryShortName, UNCATEGORIZED_LABEL,
  AUTO_CLASSIFICATION_RULES_VERSION,
} from '../src/classification-store.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WORKSPACE_DEFAULT = path.resolve(__dirname, '..', '..');
const CJK_RE = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/u;

// R14 was delivered as per-chapter PDFs, one directory per manual. Each DYNA
// slice is a Markdown conversion of the chapter PDF with the same relative
// path (`.md` -> `.pdf`), so opening the source needs no page mapping.
export const DYNA_SOURCE_ROOT_DEFAULT = 'D:\\PDF cut\\R14\\R14';
export const DYNA_MANUAL_SOURCES = Object.freeze([
  { dir: 'LS-DYNA_Manual_Volume_I_R14_processed.pdf', id: 'dyna-manual-volume-i-r14', title: 'LS-DYNA Manual Volume I (R14)' },
  { dir: 'LS-DYNA_Manual_Volume_II_R14_processed.pdf', id: 'dyna-manual-volume-ii-r14', title: 'LS-DYNA Manual Volume II (R14)' },
  { dir: 'LS-DYNA_Manual_Volume_III_R14_processed.pdf', id: 'dyna-manual-volume-iii-r14', title: 'LS-DYNA Manual Volume III (R14)' },
  { dir: 'LS-DYNA_Users_Guide_processed.pdf', id: 'dyna-users-guide-r14', title: 'LS-DYNA Users Guide (R14)' },
  { dir: 'LS-DYNA_Implicit_Analysis_Guide_processed.pdf', id: 'dyna-implicit-analysis-guide-r14', title: 'LS-DYNA Implicit Analysis Guide (R14)' },
  { dir: 'LS-DYNA_LS-PrePost_Tutorials_processed.pdf', id: 'dyna-ls-prepost-tutorials-r14', title: 'LS-DYNA LS-PrePost Tutorials (R14)' },
]);
const DYNA_MANUAL_BY_DIR = new Map(DYNA_MANUAL_SOURCES.map((source) => [source.dir, source]));

export function resolveDynaSourceRoot() {
  const override = process.env.DSH_DYNA_SOURCE_ROOT;
  return override && override.trim() ? path.resolve(override.trim()) : DYNA_SOURCE_ROOT_DEFAULT;
}

function dynaManualForRel(rel) {
  const parts = String(rel || '').split('/');
  if (parts.length < 4 || parts[1] !== 'R14') return null;
  const manual = DYNA_MANUAL_BY_DIR.get(parts[2]);
  if (!manual) return null;
  return { ...manual, docRel: parts.slice(3).join('/') };
}

function dynaSliceSourcePath(rel, sourceRoot) {
  const manual = dynaManualForRel(rel);
  if (!manual) return '';
  const pdfRel = manual.docRel.replace(/\.md$/i, '') + '.pdf';
  const candidate = path.resolve(sourceRoot, manual.dir, ...pdfRel.split('/'));
  try {
    if (fs.statSync(candidate).isFile()) return candidate;
  } catch {
    // The source root can be absent on another machine; keep the tag and omit
    // the button instead of inventing a path.
  }
  return '';
}

function parseArgs(argv) {
  const result = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--workspace') result.workspace = argv[++i];
    else if (argv[i] === '--out') result.out = argv[++i];
    else if (argv[i] === '--quiet') result.quiet = true;
    else throw new Error(`未知参数：${argv[i]}`);
  }
  return result;
}

function stripNumericPrefix(text) {
  return String(text).replace(/^\d{2}_/, '').replace(/_/g, ' ');
}

function clipText(text, limit) {
  const chars = Array.from(text.trim());
  if (chars.length <= limit) return chars.join('');
  return `${chars.slice(0, limit).join('').replace(/[\s,;:，；：、.-]+$/u, '')}…`;
}

function cleanMarkdownLine(line) {
  let s = line.trim();
  if (s === '' || s.startsWith('<!--') || s.startsWith('![')) return '';
  if (/^\|?\s*:?-{2,}/.test(s) && s.includes('|')) return '';
  s = s.replace(/^#{1,6}\s+/u, '').replace(/^>+\s?/u, '').replace(/^[-*+]\s+/u, '');
  s = s.replace(/!\[[^\]]*\]\([^)]*\)/g, ' ').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1');
  s = s.replace(/<[^>]+>/g, ' ').replace(/[*_`~]/g, '');
  return s.replace(/\s+/g, ' ').trim();
}

const METADATA_LINE = /^(?:分类|来源|原始路径|知识集合|原始文件|原始 PDF|原始 CAJ|页数|抽取[器字]|导入时间|作者（原文元数据）|OCR：|补录分类|分类方式|本文件由|收录|DOI)/u;
const STOP_LINE = /^(?:key\s*words?|key\s+words|index\s+terms|关键词|关键字|ccs\s*concepts?|ams\s*(?:subject)?|引\s*言|introduction|(?:[ivx]+|\d+)[.、\s])/iu;
const ABSTRACT_LINE = /^(?:(?:abstract|summary)\b[\s:：—–.\-]*|摘\s*要[\s:：—–.\-]*)/iu;

/**
 * Return { text, source } where source is "source-abstract" or "opening".
 * The function is deliberately conservative: it never fabricates prose, it
 * only selects visible sentences from the Markdown itself.
 */
export function extractAbstract(raw) {
  const original = raw.replace(/^\uFEFF/u, '').replace(/\r\n?/g, '\n');
  const lines = original
    .replace(/```[\s\S]*?```/g, '\n')
    .replace(/<!--[\s\S]*?-->/g, '\n')
    .split('\n')
    .map(cleanMarkdownLine)
    .filter((line) => line !== '' && !METADATA_LINE.test(line));

  const limit = Math.min(lines.length, 220);
  let start = -1;
  let inline = '';
  for (let i = 0; i < limit; i++) {
    const match = ABSTRACT_LINE.exec(lines[i]);
    if (match) {
      const rest = lines[i].slice(match[0].length).trim();
      // Do not treat a table-of-contents entry ("Abstract ... 3") as the abstract.
      if (/^\d+\s*$/.test(rest) && i < 12) continue;
      start = i;
      inline = rest.length >= 24 ? rest : '';
      break;
    }
  }

  let parts = [];
  if (start >= 0) {
    if (inline) parts.push(inline);
    for (let i = start + 1; i < lines.length && parts.join(' ').length < 520; i++) {
      const line = lines[i];
      if (STOP_LINE.test(line)) break;
      if (line.startsWith('|')) continue;
      if (line.length < 12 && !CJK_RE.test(line)) continue;
      parts.push(line);
    }
  }
  let source = parts.join(' ').length >= 70 ? 'source-abstract' : 'opening';

  if (source === 'opening') {
    // Many conference papers have an unlabelled abstract. Prefer the first
    // paragraph that reads like a purpose/aim statement over title/author/
    // affiliation front matter. This is still an extract, not a summary.
    const cue = /\b(?:this (?:paper|study|work|article|research)|the (?:goal|aim|objective|purpose) of (?:this|the present)|in (?:this|the present) (?:paper|study|work)|we (?:present|propose|report|investigate|explore|examine)|herein|a (?:novel|new) (?:method|model|approach|study))\b|(?:本文|本研究|该研究|针对|为了(?:解决|研究|探究)|提出了一?种|采用.{0,12}(?:方法|技术))/iu;
    let picked = -1;
    for (let i = 0; i < limit; i++) {
      const line = lines[i];
      if (line.length < 56 || line.startsWith('|') || STOP_LINE.test(line)) continue;
      if (cue.test(line)) { picked = i; break; }
    }
    if (picked >= 0) {
      for (let i = picked; i < lines.length && parts.join(' ').length < 520; i++) {
        const line = lines[i];
        if (i > picked && STOP_LINE.test(line)) break;
        if (line.startsWith('|')) continue;
        if (i > picked && line === line.toUpperCase() && /[A-Z]{4}/.test(line)) break;
        parts.push(line);
      }
    } else {
      parts = [];
      let seen = 0;
      const rawTitle = cleanMarkdownLine(original.split('\n').find((x) => /^#\s+/.test(x.trim())) || '');
      const norm = (s) => s.replace(/[^a-z0-9\u4e00-\u9fff]+/gi, '').toLowerCase();
      const titleKey = norm(rawTitle).slice(0, 45);
      for (const line of lines) {
        if (STOP_LINE.test(line) || line.startsWith('|') || line.length < 36) continue;
        if (line === line.toUpperCase() && /[A-Z]/.test(line)) continue;
        if (titleKey.length > 15 && norm(line).startsWith(titleKey)) continue;
        if (/^(?:doi|https?:\/\/|www\.)/i.test(line)) continue;
        parts.push(line);
        seen++;
        if (parts.join(' ').length >= 300 || seen >= 3) break;
      }
    }
  }

  return { text: clipText(parts.join(' ').replace(/\s+/g, ' ').trim(), 430), source };
}

function titleFromDoc(doc, rel) {
  return doc.title || path.posix.basename(rel).replace(/\.md$/i, '');
}

function sourceFormat(item, manifestEntry, sourcePath) {
  const kind = item?.source_kind;
  if (kind === 'pdf') return 'PDF';
  if (kind === 'pdf-ocr') return 'PDF · OCR';
  if (kind === 'caj') return 'CAJ';
  if (kind === 'caj-ocr') return 'CAJ · OCR';
  if (kind === 'docx') return 'Word';
  if (kind === 'xlsx') return 'Excel';
  if (kind === 'pptx') return 'PowerPoint';
  const ext = path.extname(sourcePath || '').toLowerCase();
  if (ext === '.pdf') return 'PDF';
  if (ext === '.caj') return 'CAJ';
  if (ext === '.docx') return 'Word';
  if (ext === '.xlsx') return 'Excel';
  if (ext === '.pptx') return 'PowerPoint';
  if (item?.kind === 'legacy') return 'Markdown · 旧库';
  if (manifestEntry?.ocr) return '原文 · OCR';
  return 'Markdown';
}

function normalizeSourcePath(docRel, item, manifestEntry, literatureRoot) {
  const candidates = [];
  if (item && typeof item.source_rel === 'string' && item.source_rel.trim() !== '') {
    // Imported documents added after classification can live outside the
    // original literature root. Prefer their own recorded source root.
    const sourceRoot = typeof item.source_root === 'string' && item.source_root.trim() !== ''
      ? item.source_root
      : literatureRoot;
    candidates.push(path.resolve(sourceRoot, ...item.source_rel.replace(/\\/g, '/').split('/')));
  }
  if (manifestEntry && typeof manifestEntry.sourcePath === 'string' && manifestEntry.sourcePath.trim() !== '') {
    candidates.push(path.resolve(manifestEntry.sourcePath));
  }
  // The browser only sees canonical source paths that exist at build time.
  for (const candidate of candidates) {
    try {
      if (fs.statSync(candidate).isFile()) return candidate;
    } catch {
      // Try the next recorded location.
    }
  }
  return '';
}

function describeNonLiterature(collection, rel, labThesisLabels = null) {
  if (collection === '实验室毕业论文') {
    // The collection mixes bachelor's, master's and doctoral theses. Display
    // and filter them by the degree recorded in the evidence-backed registry,
    // rather than putting every document under one meaningless label. A
    // missing/malformed registry keeps the prior generic label so an older
    // workspace never loses its documents.
    const entry = labThesisLabels && typeof labThesisLabels[rel] === 'object' ? labThesisLabels[rel] : null;
    const label = entry && typeof entry.label === 'string' && entry.label.trim()
      ? entry.label.trim() : '实验室学位论文';
    const tags = entry && Array.isArray(entry.tags) && entry.tags.length
      ? entry.tags.filter((tag) => typeof tag === 'string' && tag.trim())
      : ['学位论文', '实验室'];
    return { domain: label, tags };
  }
  if (collection === 'DYNA' || collection === 'DYNA2') {
    const lower = rel.toLowerCase();
    const tags = ['LS-DYNA'];
    const manual = dynaManualForRel(rel);
    if (manual) tags.push(manual.title);
    if (/manual|guide|手册|tutorial|教程/.test(lower)) tags.push('手册 / 教程');
    if (/keyword|control|contact|material|card|关键字|卡片/.test(lower)) tags.push('关键字');
    if (/常用材料参数|材料参数/.test(rel)) tags.push('材料参数');
    return {
      domain: 'LS-DYNA 资料库',
      tags,
      ...(manual ? { sourceGroup: manual.id, manualTitle: manual.title } : {}),
    };
  }
  return { domain: collection, tags: [collection] };
}

export async function buildBrowserCache(workspace = WORKSPACE_DEFAULT) {
  workspace = path.resolve(workspace);
  const knowledgeRoot = path.join(workspace, 'DSHKnowledge', 'knowledge');
  const stateDir = path.join(workspace, 'DSHKnowledge', '.workspace-library');
  const catalogPath = path.join(workspace, 'DSHKnowledge', '文献分类清单.json');
  const manifestPath = path.join(stateDir, 'import-manifest.json');
  const embeddingPath = path.join(stateDir, 'embedding-nemotron', 'manifest.json');
  const { KnowledgeLibrary } = await import(pathToFileURL(path.join(__dirname, '..', 'src', 'knowledge-library.js')));
  const knowledge = new KnowledgeLibrary(knowledgeRoot);
  await knowledge.refresh({ force: true });
  const catalog = JSON.parse(await fsp.readFile(catalogPath, 'utf8'));
  const literatureRoot = catalog.source_root || 'D:\\文献';
  const dynaRoot = resolveDynaSourceRoot();
  const catalogMap = new Map(catalog.items.map((item) => [item.rel, item]));
  const manifest = JSON.parse(await fsp.readFile(manifestPath, 'utf8'));
  const manifestMap = new Map();
  for (const entry of Object.values(manifest.sources || {})) {
    if (entry && typeof entry.docRel === 'string') manifestMap.set(entry.docRel, entry);
  }
  const embedding = JSON.parse(await fsp.readFile(embeddingPath, 'utf8'));
  const indexed = embedding.docs || {};
  let bibliographic = { records: {} };
  try { bibliographic = await readMetadataStore(stateDir); } catch { /* a damaged optional overlay must not hide documents */ }
  let classificationStore = emptyClassificationStore();
  try { classificationStore = await readClassificationStore(stateDir); } catch { /* optional overlay: fall back to legacy directories */ }
  let labThesisLabels = null;
  try {
    const registry = JSON.parse(await fsp.readFile(path.join(stateDir, 'lab-thesis-labels.json'), 'utf8'));
    if (registry && registry.collection === '实验室毕业论文' && registry.entries && typeof registry.entries === 'object') {
      labThesisLabels = registry.entries;
    }
  } catch { /* optional overlay: missing or damaged labels fall back to the generic label */ }
  const legacyCatalog = new Map((catalog.categories || []).filter((c) => c && typeof c.name === 'string').map((c) => [c.name, c]));
  classificationStore = materializeLegacyCategories(classificationStore, [...legacyCatalog.keys()]);
  // Only active categories are offered to readers. Archived categories stay in
  // the JSON store for audit, while their documents are explicitly carried to
  // the chosen target (or 未分类) when they are deleted.
  const activeCategories = classificationStore.categories
    .filter((c) => c.status === 'active')
    .sort((a, b) => (Number(a.order) || 0) - (Number(b.order) || 0) || a.name.localeCompare(b.name, 'zh-CN'));
  const allCategories = activeCategories.map((c) => {
    const source = c.legacyName ? legacyCatalog.get(c.legacyName) : null;
    return {
      key: c.id,
      id: c.id,
      name: c.name,
      shortName: c.shortName || categoryShortName(c),
      count: 0,
      bytes: 0,
      legacy: Boolean(c.legacyName),
      custom: !c.legacyName,
      newDocuments: Number(source?.new || 0),
    };
  });
  const categoryById = new Map(allCategories.map((c) => [c.id, c]));

  const items = [];
  for (const doc of [...knowledge.docs.values()].sort((a, b) => a.rel.localeCompare(b.rel))) {
    const rel = doc.rel;
    const collection = doc.collection;
    const item = catalogMap.get(rel) || null;
    const entry = manifestMap.get(rel) || null;
    const sourcePath = normalizeSourcePath(rel, item, entry, literatureRoot)
      || ((collection === 'DYNA' || collection === 'DYNA2') ? dynaSliceSourcePath(rel, dynaRoot) : '');
    const abstract = extractAbstract(doc.raw);
    const pageParts = rel.split('/');
    const pages = item?.pages ?? entry?.pages ?? null;
    // Single source of truth for text length: the Markdown actually loaded by
    // KnowledgeLibrary (NFKC-normalized chars), not the often-stale catalog
    // snapshot copied from legacy repair metadata.
    const chars = doc.raw.length;
    let domain = '';
    let tags = [];
    let category = null;
    let classification = null;
    let sourceGroup = null;
    let manualTitle = null;
    if (collection === '文献') {
      // 领域来自人工维护的二级目录。导入器会把新文献放在文献根目录，
      // 那里第二段是文件名，不是领域；未知目录同样不能伪装成新领域。
      const directory = pageParts.length > 2 ? pageParts[1] : '';
      const legacyName = directory && legacyCatalog.has(directory) ? directory : null;
      const legacyCategory = legacyName
        ? classificationStore.categories.find((c) => c.legacyName === legacyName) || null
        : null;
      const legacyCategoryId = legacyCategory ? legacyCategory.id : null;
      const effective = resolveEffectiveCategory(classificationStore, rel, legacyCategoryId);
      const effectiveCategory = effective.categoryId ? categoryById.get(effective.categoryId) : null;
      const rawAuto = classificationStore.assignments?.[rel]?.auto;
      const autoClassification = rawAuto && rawAuto.ruleVersion === AUTO_CLASSIFICATION_RULES_VERSION
        && ['accepted', 'abstained'].includes(rawAuto.status) ? rawAuto : null;
      const autoSummary = autoClassification ? {
        status: autoClassification.status,
        confidence: autoClassification.confidence,
        margin: autoClassification.margin,
        tier: autoClassification.tier,
        categoryId: autoClassification.categoryId || null,
        categoryName: autoClassification.categoryId && categoryById.get(autoClassification.categoryId)
          ? categoryById.get(autoClassification.categoryId).name : null,
        suggestedCategoryId: autoClassification.suggestedCategoryId || null,
        suggestedCategoryName: autoClassification.suggestedCategoryId && categoryById.get(autoClassification.suggestedCategoryId)
          ? categoryById.get(autoClassification.suggestedCategoryId).name : null,
        top: Array.isArray(autoClassification.top) ? autoClassification.top : [],
        signals: autoClassification.signals || null,
        reasons: Array.isArray(autoClassification.reasons) ? autoClassification.reasons : [],
        ruleVersion: autoClassification.ruleVersion,
        modelVersion: autoClassification.modelVersion || null,
        autoAt: autoClassification.autoAt || null,
        dismissed: Boolean(autoClassification.dismissed),
      } : null;
      category = effectiveCategory ? effectiveCategory.id : null;
      domain = effectiveCategory ? effectiveCategory.shortName : UNCATEGORIZED_LABEL;
      tags = [domain];
      classification = {
        categoryId: category,
        categoryName: effectiveCategory ? effectiveCategory.name : null,
        origin: effective.origin,
        legacyCategoryId,
        legacyCategoryName: legacyName,
        auto: autoSummary,
        automatic: autoClassification && autoClassification.status === 'accepted' && autoClassification.categoryId === category
          ? autoSummary : null,
        canUndo: Boolean(classificationStore.assignments?.[rel]?.manual
          && Object.prototype.hasOwnProperty.call(classificationStore.assignments[rel].manual, 'categoryId')),
      };
    } else {
      const described = describeNonLiterature(collection, rel, labThesisLabels);
      domain = described.domain;
      tags = described.tags;
      sourceGroup = described.sourceGroup || null;
      manualTitle = described.manualTitle || null;
    }
    const format = sourceFormat(item, entry, sourcePath);
    if (!tags.includes(format)) tags.push(format);
    if ((item?.source_kind || '').includes('ocr') || entry?.ocr) {
      if (!tags.includes('OCR')) tags.push('OCR');
    }
    if (item?.kind === 'legacy') {
      tags.push('旧版整理');
    }
    const isNewThisRepair = item?.batch === 'repair-2026-12-22'
      || (item?.batch || '').startsWith('repair-2026-12-22-');
    let browserItem = {
      id: rel,
      title: titleFromDoc(doc, rel),
      collection,
      ...(category ? { category } : {}),
      ...(classification ? { classification } : {}),
      domain,
      tags: [...new Set(tags)],
      ...(sourceGroup ? { sourceGroup, manualTitle } : {}),
      abstract: abstract.text,
      abstractSource: abstract.source,
      pages,
      chars,
      bytes: doc.size,
      format,
      sourcePath: sourcePath || null,
      hasSource: Boolean(sourcePath),
      ocr: Boolean((item?.source_kind || '').includes('ocr') || entry?.ocr),
      legacy: item?.kind === 'legacy',
      newThisRepair: Boolean(isNewThisRepair),
      updatedAt: new Date(doc.mtimeMs).toISOString(),
      indexed: Object.prototype.hasOwnProperty.call(indexed, rel),
      chunks: indexed[rel]?.chunks ?? null,
    };
    if (collection === '文献') {
      const record = bibliographic.records?.[rel];
      if (record) browserItem = applyBibliographicRecord(browserItem, record);
    }
    items.push(browserItem);
  }

  // Categories are the curated literature domains only. Root-level or
  // unrecognised documents stay in the 未分类 domain instead of each creating
  // a pseudo-domain named after its Markdown filename.
  const literatureItems = items.filter((x) => x.collection === '文献');
  for (const category of allCategories) {
    const docs = literatureItems.filter((x) => x.category === category.key);
    category.count = docs.length;
    category.bytes = docs.reduce((sum, x) => sum + x.bytes, 0);
  }
  const unclassifiedItems = literatureItems.filter((x) => !x.category);
  const autoSuggestedItems = literatureItems.filter((x) => x.classification?.origin === 'none'
    && x.classification?.auto?.ruleVersion === AUTO_CLASSIFICATION_RULES_VERSION);
  const classificationSummary = {
    version: CLASSIFICATION_STORE_VERSION,
    updatedAt: classificationStore.updatedAt || null,
    categories: allCategories,
    legacyNames: [...legacyCatalog.keys()],
    archivedCount: classificationStore.categories.filter((c) => c.status === 'archived').length,
    manualCount: literatureItems.filter((x) => x.classification?.origin === 'manual').length,
    unclassified: {
      count: unclassifiedItems.length,
      bytes: unclassifiedItems.reduce((sum, x) => sum + x.bytes, 0),
      label: UNCATEGORIZED_LABEL,
      autoAbstained: autoSuggestedItems.length,
    },
  };
  const byCollection = new Map();
  for (const item of items) {
    const c = byCollection.get(item.collection) || { name: item.collection, documents: 0, bytes: 0 };
    c.documents++;
    c.bytes += item.bytes;
    byCollection.set(item.collection, c);
  }
  const collections = [...byCollection.values()].sort((a, b) => b.documents - a.documents || a.name.localeCompare(b.name)).map((c) => ({
    ...c,
    description: c.name === '文献'
      ? '研究文献与方法资料'
      : c.name === '实验室毕业论文'
        ? '学位论文与专题索引'
        : c.name === 'DYNA' || c.name === 'DYNA2'
          ? 'LS-DYNA 手册、关键字与材料资料'
          : '工作区知识集合',
    ...(c.name === '文献' ? { categories: allCategories } : {}),
  }));

  const indexedCount = Object.keys(indexed).length;
  const drift = items.filter((x) => !x.indexed).length;
  const staleContent = [...knowledge.docs.values()].filter((doc) => {
    const entry = indexed[doc.rel];
    return entry && entry.sha256 !== createHash('sha256').update(doc.raw).digest('hex');
  }).length;
  const totalBytes = items.reduce((sum, x) => sum + x.bytes, 0);
  const totalChars = items.reduce((sum, x) => sum + x.chars, 0);
  return {
    version: 1,
    generatedAt: new Date().toISOString(),
    workspace,
    knowledgeRoot,
    totals: {
      documents: items.length,
      bytes: totalBytes,
      chars: totalChars,
      collections: collections.length,
      literature: literatureItems.length,
      literatureCategories: allCategories.length,
      withSource: items.filter((x) => x.hasSource).length,
      indexed: items.filter((x) => x.indexed).length,
      indexMissing: drift,
    },
    collections,
    classification: classificationSummary,
    index: {
      model: embedding.model?.id || 'Nemotron-3-Embed-1B-BF16',
      dimension: embedding.model?.dim || 2048,
      maxLength: embedding.model?.maxLength || 2048,
      provider: embedding.provider || 'torch-cuda-bf16',
      indexedDocuments: indexedCount,
      indexedChunks: Object.values(indexed).reduce((sum, x) => sum + (x.chunks || 0), 0),
      currentDocuments: items.length,
      missingCurrentDocuments: drift,
      staleIndexDocuments: Object.keys(indexed).filter((rel) => !knowledge.docs.has(rel)).length,
      staleContentDocuments: staleContent,
      updatedAt: embedding.updatedAt || null,
    },
    docs: Object.fromEntries(items.map((item) => [item.id, item])),
  };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const workspace = path.resolve(args.workspace || WORKSPACE_DEFAULT);
  const cache = await buildBrowserCache(workspace);
  const output = path.resolve(args.out || path.join(workspace, 'DSHKnowledge', '.workspace-library', 'knowledge-browser-cache.json'));
  fs.mkdirSync(path.dirname(output), { recursive: true });
  await fsp.writeFile(output, `${JSON.stringify(cache)}\n`, 'utf8');
  if (!args.quiet) {
    console.log(JSON.stringify({ output, bytes: Buffer.byteLength(JSON.stringify(cache)), generatedAt: cache.generatedAt, totals: cache.totals, index: cache.index }, null, 2));
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => { console.error(error); process.exitCode = 1; });
}
