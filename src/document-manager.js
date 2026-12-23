/** Safe move/delete operations for Markdown documents in the workspace-only knowledge base. */
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';

import { sanitizeCollectionName } from './knowledge-library.js';

function httpError(message, status = 400) {
  const error = new Error(message);
  error.status = status;
  return error;
}

function sha256(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

async function readJson(file) {
  try { return JSON.parse(await fsp.readFile(file, 'utf8')); }
  catch (error) { if (error?.code === 'ENOENT') return null; throw error; }
}

async function writeJsonAtomic(file, value) {
  await fsp.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
  try {
    await fsp.writeFile(tmp, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
    await fsp.rename(tmp, file);
  } catch (error) {
    try { await fsp.rm(tmp, { force: true }); } catch { /* best effort */ }
    throw error;
  }
}

function inside(root, target) {
  const rel = path.relative(root, target);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

function withCollectionLine(raw, collection) {
  const line = `> - 知识集合：${collection}`;
  if (/^> - 知识集合：.*$/m.test(raw)) return raw.replace(/^> - 知识集合：.*$/m, line);
  return raw;
}

export class DocumentManager {
  constructor({ workspaceRoot, knowledge, ingest } = {}) {
    if (!workspaceRoot || !knowledge) throw new Error('DocumentManager 缺少 workspaceRoot 或 knowledge');
    this.workspaceRoot = path.resolve(workspaceRoot);
    this.knowledge = knowledge;
    this.ingest = ingest || null;
    this.knowledgeRoot = path.resolve(knowledge.root || path.join(this.workspaceRoot, 'DSHKnowledge', 'knowledge'));
    this.stateDir = path.resolve(ingest?.stateDir || path.join(this.workspaceRoot, 'DSHKnowledge', '.workspace-library'));
    this.manifestFile = path.join(this.stateDir, 'import-manifest.json');
    this.catalogFile = path.join(this.workspaceRoot, 'DSHKnowledge', '文献分类清单.json');
  }

  _recountCatalog(catalog) {
    const previous = Array.isArray(catalog.categories) ? catalog.categories : [];
    const groups = new Map(previous.map((category) => [category.name, { ...category, legacy: 0, new: 0, total: 0 }]));
    let total = 0;
    let legacy = 0;
    let added = 0;
    for (const item of catalog.items || []) {
      if (typeof item.rel !== 'string' || !item.rel.startsWith('文献/')) continue;
      total++;
      const isLegacy = item.kind === 'legacy';
      if (isLegacy) legacy++;
      else added++;
      const name = item.rel.split('/')[1];
      if (!name) continue;
      if (!groups.has(name)) groups.set(name, { name, legacy: 0, new: 0, total: 0 });
      const group = groups.get(name);
      group.total++;
      if (isLegacy) group.legacy++;
      else group.new++;
    }
    catalog.categories = [...groups.values()];
    catalog.total_documents = total;
    catalog.legacy_documents = legacy;
    catalog.new_documents = added;
    catalog.updated_at = new Date().toISOString();
  }

  async _readManifest() {
    const value = await readJson(this.manifestFile);
    if (!value || typeof value !== 'object') return null;
    if (!value.sources || typeof value.sources !== 'object') value.sources = {};
    if (!value.issues || typeof value.issues !== 'object') value.issues = {};
    return value;
  }

  async move(id, targetInput) {
    await this.knowledge.refresh();
    const doc = this.knowledge.docs.get(id);
    if (!doc) throw httpError('文档不存在或已变化，请刷新后重试', 404);
    let target;
    try { target = sanitizeCollectionName(targetInput); }
    catch (error) { throw httpError(error.message || String(error), 400); }
    if (doc.collection === target) throw httpError(`文档已经在集合「${target}」中`, 400);

    const catalog = await readJson(this.catalogFile);
    const item = Array.isArray(catalog?.items) ? catalog.items.find((entry) => entry.rel === id) : null;
    const base = path.posix.basename(id);
    if (!base.endsWith('.md')) throw httpError('只能管理知识库中的 Markdown 文档', 400);
    let destRel = `${target}/${base}`;
    if (target === '文献' && item && typeof item.label_name === 'string' && item.label_name.trim() !== '') {
      destRel = `文献/${item.label_name}/${base}`;
    } else if (target === '文献' && !item) {
      destRel = `文献/其他资料/${base}`;
    }
    const oldAbs = path.resolve(this.knowledgeRoot, ...id.split('/'));
    const destAbs = path.resolve(this.knowledgeRoot, ...destRel.split('/'));
    if (!inside(this.knowledgeRoot, oldAbs) || !inside(this.knowledgeRoot, destAbs)) throw httpError('文档路径无效', 400);
    if (fs.existsSync(destAbs)) throw httpError(`目标集合中已存在同名文档：${base}`, 409);
    if (!fs.existsSync(oldAbs)) throw httpError('文档文件已不存在，请刷新后重试', 404);

    const original = await fsp.readFile(oldAbs, 'utf8');
    const updated = withCollectionLine(original, target);
    const outputSha256 = sha256(Buffer.from(updated, 'utf8'));
    await fsp.mkdir(path.dirname(destAbs), { recursive: true });
    try {
      await fsp.writeFile(destAbs, updated, { encoding: 'utf8', flag: 'wx' });
      await fsp.unlink(oldAbs);
    } catch (error) {
      try { await fsp.rm(destAbs, { force: true }); } catch { /* best effort */ }
      throw error;
    }
    this.knowledge.invalidate(id);
    await this.knowledge.refresh();

    // Keep source provenance attached to the moved Markdown.
    const manifest = await this._readManifest();
    if (manifest) {
      let touched = false;
      for (const entry of Object.values(manifest.sources)) {
        if (entry.docRel === id) { entry.docRel = destRel; entry.outputSha256 = outputSha256; touched = true; }
        if (entry.duplicate_of === id) { entry.duplicate_of = destRel; touched = true; }
      }
      for (const issue of Object.values(manifest.issues)) {
        if (issue.docRel === id) { issue.docRel = destRel; touched = true; }
      }
      if (touched) {
        manifest.updatedAt = new Date().toISOString();
        await writeJsonAtomic(this.manifestFile, manifest);
      }
    }

    // Preserve the catalog metadata (notably the original literature domain)
    // so a document moved out and back can return to its categorized folder.
    if (catalog && Array.isArray(catalog.items)) {
      if (item) {
        item.rel = destRel;
        item.markdown_sha256 = outputSha256;
        item.relocated_at = new Date().toISOString();
      }
      this._recountCatalog(catalog);
      await writeJsonAtomic(this.catalogFile, catalog);
    }

    let index = { updated: false };
    const embedding = this.ingest?.embedding;
    if (embedding && typeof embedding.embed === 'function') {
      try {
        const result = await embedding.embed({ collection: target, path: destRel, limit: 5000 });
        index = { updated: true, documents: result.documents_embedded, chunks: result.chunks_embedded };
      } catch (error) {
        index = { updated: false, error: String(error?.message || error) };
        try { if (typeof embedding.forget === 'function') await embedding.forget(id); } catch { /* stale entries are pruned on the next embed */ }
      }
    }
    return {
      ok: true, action: 'moved', id: destRel, previousId: id, title: doc.title,
      from: doc.collection, to: target, index,
    };
  }

  async remove(id) {
    await this.knowledge.refresh();
    const doc = this.knowledge.docs.get(id);
    if (!doc) throw httpError('文档不存在或已变化，请刷新后重试', 404);
    const removed = await this.knowledge.delete(id, { confirm: true });

    const manifest = await this._readManifest();
    if (manifest) {
      let touched = false;
      for (const [key, entry] of Object.entries(manifest.sources)) {
        if (entry.docRel === id || entry.duplicate_of === id) {
          delete manifest.sources[key];
          touched = true;
        }
      }
      for (const [key, issue] of Object.entries(manifest.issues)) {
        if (issue.docRel === id) { delete manifest.issues[key]; touched = true; }
      }
      if (touched) {
        manifest.updatedAt = new Date().toISOString();
        await writeJsonAtomic(this.manifestFile, manifest);
      }
    }

    const catalog = await readJson(this.catalogFile);
    if (catalog && Array.isArray(catalog.items)) {
      const before = catalog.items.length;
      catalog.items = catalog.items.filter((entry) => entry.rel !== id);
      if (catalog.items.length !== before) {
        this._recountCatalog(catalog);
        await writeJsonAtomic(this.catalogFile, catalog);
      }
    }

    let index = { removed: false };
    const embedding = this.ingest?.embedding;
    if (embedding && typeof embedding.forget === 'function') {
      try { index = await embedding.forget(id); }
      catch (error) { index = { removed: false, error: String(error?.message || error) }; }
    }
    await this.knowledge.refresh();
    return {
      ok: true, action: 'deleted', id, title: doc.title, from: doc.collection,
      originalPreserved: true, path: removed.path, index,
    };
  }
}
