/**
 * Local, reviewable bibliographic metadata. This store is deliberately separate
 * from the imported Markdown, original PDFs and the embedding index: saving a
 * display correction never rewrites source evidence or vectors.
 */
import fsp from 'node:fs/promises';
import path from 'node:path';

export const METADATA_FILE = 'bibliographic-metadata.json';
export const METADATA_STORE_VERSION = 1;
export const BIBLIOGRAPHIC_FIELDS = ['title', 'authors', 'year', 'doi'];
export const BIBLIOGRAPHIC_FIELD_LABELS = {
  title: '题名', authors: '作者', year: '年份', doi: 'DOI',
};

export function emptyMetadataStore() {
  return { version: METADATA_STORE_VERSION, updatedAt: null, records: {} };
}

export function metadataStorePath(stateDir) {
  return path.join(stateDir, METADATA_FILE);
}

export async function readMetadataStore(stateDir) {
  try {
    const raw = JSON.parse(await fsp.readFile(metadataStorePath(stateDir), 'utf8'));
    if (raw && raw.version === METADATA_STORE_VERSION && raw.records && typeof raw.records === 'object' && !Array.isArray(raw.records)) {
      return raw;
    }
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
  }
  return emptyMetadataStore();
}

export async function writeMetadataStore(stateDir, store) {
  const file = metadataStorePath(stateDir);
  await fsp.mkdir(path.dirname(file), { recursive: true });
  const next = { version: METADATA_STORE_VERSION, updatedAt: new Date().toISOString(), records: store.records || {} };
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  await fsp.writeFile(tmp, `${JSON.stringify(next, null, 2)}\n`, 'utf8');
  await fsp.rename(tmp, file);
  return next;
}

function hasOwn(object, key) {
  return Boolean(object) && Object.prototype.hasOwnProperty.call(object, key);
}

export function normalizeAuthors(value) {
  const list = Array.isArray(value) ? value : (typeof value === 'string' ? value.split(/[，,；;]/u) : []);
  return list.map((item) => String(item ?? '').trim()).filter(Boolean);
}

/**
 * Validate an explicit human edit. An empty string / null is an intentional
 * "confirmed empty" value, distinct from an omitted field.
 */
export function normalizeManualField(field, value) {
  if (!BIBLIOGRAPHIC_FIELDS.includes(field)) throw Object.assign(new Error(`不支持的字段：${field}`), { status: 400 });
  if (field === 'title') {
    if (typeof value !== 'string') throw Object.assign(new Error('题名必须是文本'), { status: 400 });
    const text = value.trim();
    if (!text) throw Object.assign(new Error('题名不能为空'), { status: 400 });
    if (text.length > 1000) throw Object.assign(new Error('题名过长（最多 1000 字）'), { status: 400 });
    return text;
  }
  if (field === 'authors') {
    if (!Array.isArray(value)) throw Object.assign(new Error('作者必须是姓名数组'), { status: 400 });
    if (value.length > 100) throw Object.assign(new Error('作者人数过多'), { status: 400 });
    const authors = value.map((item) => {
      if (typeof item !== 'string') throw Object.assign(new Error('作者姓名必须是文本'), { status: 400 });
      const name = item.trim();
      if (!name || name.length > 200 || /[\r\n]/.test(name)) throw Object.assign(new Error('作者姓名格式无效'), { status: 400 });
      return name;
    }).filter(Boolean);
    return [...new Set(authors)];
  }
  if (field === 'year') {
    if (value === null || value === undefined || value === '') return null;
    const text = String(value).trim();
    if (!/^(?:1[4-9]\d{2}|20\d{2}|21\d{2})$/.test(text)) throw Object.assign(new Error('年份须为四位数字，例如 2022；不确定请留空'), { status: 400 });
    return Number(text);
  }
  if (field === 'doi') {
    if (value === null || value === undefined) return null;
    if (typeof value !== 'string') throw Object.assign(new Error('DOI 必须是文本'), { status: 400 });
    const text = value.trim().replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, '').replace(/^doi:\s*/i, '');
    if (!text) return null;
    if (text.length > 300 || /\s/.test(text) || !/^10\.\d{4,9}\/\S+$/i.test(text)) throw Object.assign(new Error('DOI 格式无效'), { status: 400 });
    return text;
  }
  throw Object.assign(new Error(`不支持的字段：${field}`), { status: 400 });
}

function pick(field, record, fallback, applyAuto) {
  const auto = record?.auto || {};
  const manual = record?.manual || {};
  if (hasOwn(manual, field)) {
    return { value: manual[field].value ?? null, origin: 'manual', status: 'confirmed', updatedAt: manual[field].updatedAt || null };
  }
  const suggestion = auto[field] || null;
  if (field === 'title' && !applyAuto) {
    return { value: fallback || '', origin: 'original', status: 'original', suggestion: suggestion?.status === 'accepted' ? suggestion.value : null };
  }
  if (applyAuto && suggestion?.status === 'accepted') {
    return { value: suggestion.value ?? null, origin: 'auto', status: 'accepted', suggestion: suggestion.value ?? null };
  }
  if (field === 'authors') return { value: normalizeAuthors(fallback), origin: 'original', status: 'unresolved' };
  if (field === 'year' || field === 'doi') return { value: null, origin: 'none', status: 'unresolved' };
  return { value: fallback || '', origin: 'original', status: 'unresolved' };
}

/** Effective display values for a literature item. Curated directory records
 * keep every field under human control: accepted auto values stay suggestions
 * until explicitly saved. Only root/unclassified imports adopt accepted auto
 * values directly. This also keeps older curated PDFs with noisy text layers
 * from replacing their trusted catalogue display with weak author/year data. */
export function applyBibliographicRecord(base, record, state = {}) {
  if (!record) return base;
  const titlePolicy = record.titlePolicy === 'suggest' ? 'suggest' : 'auto';
  const applyAuto = titlePolicy === 'auto';
  const title = pick('title', record, record.originalTitle || base.title || '', applyAuto);
  const authors = pick('authors', record, record.originalAuthors || base.authors || [], applyAuto);
  const year = pick('year', record, record.originalYear ?? null, applyAuto);
  const doi = pick('doi', record, record.originalDoi || null, applyAuto);
  const fields = { title, authors, year, doi };
  const manual = Object.keys(fields).filter((field) => fields[field].origin === 'manual');
  const unresolved = BIBLIOGRAPHIC_FIELDS.filter((field) => !manual.includes(field) && fields[field].status === 'unresolved');
  const autoApplied = BIBLIOGRAPHIC_FIELDS.filter((field) => fields[field].origin === 'auto');
  const suggested = {};
  for (const field of BIBLIOGRAPHIC_FIELDS) {
    const a = record.auto?.[field];
    if (a?.status === 'accepted') suggested[field] = a.value;
  }
  return {
    ...base,
    title: title.value || base.title || '',
    originalTitle: record.originalTitle || base.title || '',
    authors: normalizeAuthors(authors.value),
    year: year.value ?? null,
    doi: doi.value || null,
    metadata: {
      available: true,
      storeVersion: METADATA_STORE_VERSION,
      autoVersion: record.autoVersion || null,
      autoAt: record.autoAt || null,
      titlePolicy,
      manualFields: manual,
      autoAppliedFields: autoApplied,
      unresolvedFields: unresolved,
      suggested,
      updatedAt: record.updatedAt || null,
      state: state.running ? 'running' : null,
    },
  };
}

/** Rich detail payload for the editor, including unfiltered evidence snippets. */
export function bibliographicDetail(base, record) {
  if (!record) {
    return {
      available: false, storeVersion: METADATA_STORE_VERSION, originalTitle: base.title || '',
      fields: Object.fromEntries(BIBLIOGRAPHIC_FIELDS.map((field) => [field, {
        value: field === 'authors' ? [] : field === 'title' ? (base.title || '') : null,
        origin: field === 'title' ? 'original' : 'none', status: field === 'title' ? 'original' : 'unresolved',
        suggestion: null, auto: null, manual: null,
      }])),
    };
  }
  const display = applyBibliographicRecord(base, record);
  const fields = {};
  for (const field of BIBLIOGRAPHIC_FIELDS) {
    const auto = record.auto?.[field] || null;
    const manual = hasOwn(record.manual, field) ? record.manual[field] : null;
    fields[field] = {
      value: display[field],
      origin: manual ? 'manual' : (display.metadata.autoAppliedFields.includes(field) ? 'auto' : (field === 'title' ? 'original' : 'none')),
      status: manual ? 'confirmed' : (auto?.status || 'unresolved'),
      suggestion: auto?.status === 'accepted' ? auto.value : null,
      auto: auto ? {
        value: auto.value ?? null, status: auto.status, confidence: auto.confidence || null,
        warnings: auto.warnings || [], evidence: (auto.evidence || []).slice(0, 4),
      } : null,
      manual: manual ? { value: manual.value, updatedAt: manual.updatedAt || null } : null,
    };
  }
  return {
    available: true, storeVersion: METADATA_STORE_VERSION,
    originalTitle: record.originalTitle || base.title || '',
    originalAuthors: normalizeAuthors(record.originalAuthors || base.authors || []),
    autoVersion: record.autoVersion || null, autoAt: record.autoAt || null,
    titlePolicy: record.titlePolicy === 'suggest' ? 'suggest' : 'auto',
    manualFields: display.metadata.manualFields, autoAppliedFields: display.metadata.autoAppliedFields,
    unresolvedFields: display.metadata.unresolvedFields, fields,
  };
}
