import fs from 'node:fs';
import path from 'node:path';
import {
  parseTopLevelFields,
  quoteYamlScalar,
  setTopLevelField,
  splitFrontmatter,
} from './frontmatter.js';

export const SKILL_NAME_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const WORKSPACE_SKILL_PROVIDER = 'workspace-library';
const SKILL_FILE = 'SKILL.md';

function fail(message) {
  throw new Error(message);
}

function normalizeNewlines(text) {
  return String(text).replace(/^\uFEFF/u, '').replace(/\r\n?/g, '\n');
}

function frontmatterBoolean(value) {
  if (value === undefined) return undefined;
  if (value === true || value === 1) return true;
  if (value === false || value === 0) return false;
  if (typeof value === 'string') {
    const lowered = value.trim().toLowerCase();
    if (lowered === 'true' || lowered === '1') return true;
    if (lowered === 'false' || lowered === '0') return false;
  }
  return undefined;
}

/** Inspect one SKILL.md text. Returns validation errors instead of throwing. */
export function inspectSkillDocument(raw, absolutePath) {
  const fm = splitFrontmatter(raw);
  if (fm === null) {
    return {
      errors: ['缺少 YAML frontmatter（文件第一行必须是 ---，并以单独一行 --- 结束）'],
      path: absolutePath,
    };
  }
  const fields = parseTopLevelFields(fm.yaml);
  const errors = [];
  const name = typeof fields.name === 'string' ? fields.name.trim() : '';
  const description = typeof fields.description === 'string' ? fields.description.trim() : '';
  if (name === '') errors.push('frontmatter 缺少非空字符串 name');
  else if (!SKILL_NAME_PATTERN.test(name)) errors.push(`name "${name}" 不是 kebab-case（只允许小写字母、数字和单个连字符）`);
  if (description === '') errors.push('frontmatter 缺少非空字符串 description');
  for (const legacy of ['disableModelInvocation', 'modelInvocable', 'userInvocable']) {
    if (Object.hasOwn(fields, legacy)) {
      errors.push(`frontmatter 字段 "${legacy}" 不受支持；请使用 disable-model-invocation / user-invocable`);
    }
  }
  const disabled = frontmatterBoolean(fields['disable-model-invocation']);
  const userInvocable = frontmatterBoolean(fields['user-invocable']);
  const whenToUse = typeof fields.whenToUse === 'string' && fields.whenToUse.trim() !== ''
    ? fields.whenToUse.trim()
    : undefined;
  return {
    errors,
    path: absolutePath,
    name,
    description,
    whenToUse,
    invocation: { modelInvocable: disabled !== true, userInvocable: userInvocable !== false },
    content: fm.body.trim(),
    bodyRaw: fm.body,
    yaml: fm.yaml,
  };
}

export class SkillLibrary {
  constructor(root, options = {}) {
    this.root = path.resolve(root);
    this.onChange = typeof options.onChange === 'function' ? options.onChange : () => {};
  }

  ensureRoot() {
    fs.mkdirSync(this.root, { recursive: true });
  }

  validateName(name) {
    if (typeof name !== 'string' || !SKILL_NAME_PATTERN.test(name)) {
      fail('技能 name 必须是非空 kebab-case 字符串（只允许小写字母、数字和连字符，例如 my-skill）');
    }
    return name;
  }

  skillDir(name) {
    this.validateName(name);
    return path.join(this.root, name);
  }

  skillFile(name) {
    return path.join(this.skillDir(name), SKILL_FILE);
  }

  _inspectFile(file, dirName) {
    const raw = fs.readFileSync(file, 'utf8');
    const info = inspectSkillDocument(raw, file);
    const problems = [...info.errors];
    if (info.name && info.name !== dirName) {
      problems.push(`frontmatter name "${info.name}" 与目录名 "${dirName}" 不一致`);
    }
    return { ...info, problems, raw, directory: path.dirname(file), dirName };
  }

  _readValid(name) {
    const dir = this.skillDir(name);
    const file = path.join(dir, SKILL_FILE);
    if (!fs.existsSync(file)) fail(`技能 "${name}" 不存在（找不到 ${file}）`);
    const info = this._inspectFile(file, name);
    if (info.problems.length > 0) fail(`技能 "${name}" 无效：${info.problems.join('；')}`);
    return info;
  }

  /** Read-only scan. Invalid skill folders are reported, not hidden. */
  list(options = {}) {
    const query = typeof options.query === 'string' ? options.query.trim().toLowerCase() : '';
    const skills = [];
    const problems = [];
    if (!fs.existsSync(this.root)) return { root: this.root, count: 0, skills, problems };
    const entries = fs.readdirSync(this.root, { withFileTypes: true })
      .slice()
      .sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
      const dir = path.join(this.root, entry.name);
      const file = path.join(dir, SKILL_FILE);
      let stat;
      try { stat = fs.statSync(file); } catch { continue; }
      if (!stat.isFile()) continue;
      try {
        const info = this._inspectFile(file, entry.name);
        if (info.problems.length > 0) {
          problems.push({ directory: entry.name, path: file, errors: info.problems });
          continue;
        }
        const skill = {
          name: info.name,
          description: info.description,
          ...(info.whenToUse ? { whenToUse: info.whenToUse } : {}),
          invocation: info.invocation,
          path: file,
          directory: dir,
          bytes: Buffer.byteLength(info.raw, 'utf8'),
          updatedAt: stat.mtime.toISOString(),
        };
        if (query !== '') {
          const hay = `${skill.name}\n${skill.description}\n${skill.whenToUse ?? ''}`.toLowerCase();
          if (!hay.includes(query)) continue;
        }
        skills.push(skill);
      } catch (error) {
        problems.push({ directory: entry.name, path: file, errors: [error.message] });
      }
    }
    skills.sort((a, b) => a.name.localeCompare(b.name));
    return { root: this.root, count: skills.length, skills, problems };
  }

  read(name) {
    const info = this._readValid(name);
    return {
      name: info.name,
      description: info.description,
      ...(info.whenToUse ? { whenToUse: info.whenToUse } : {}),
      invocation: info.invocation,
      path: info.path,
      directory: info.directory,
      content: info.content,
      bytes: Buffer.byteLength(info.raw, 'utf8'),
    };
  }

  validate(name) {
    const dir = this.skillDir(name);
    const file = path.join(dir, SKILL_FILE);
    if (!fs.existsSync(file)) fail(`技能 "${name}" 不存在（找不到 ${file}）`);
    const info = this._inspectFile(file, name);
    return {
      ok: info.problems.length === 0,
      name: info.name || name,
      path: file,
      errors: info.problems,
      description: info.description,
      bytes: Buffer.byteLength(info.raw, 'utf8'),
    };
  }

  create({ name, description, content, when_to_use: whenToUse }) {
    this.ensureRoot();
    this.validateName(name);
    if (typeof description !== 'string' || description.trim() === '') fail('description 必须是非空字符串：写清何时应使用这个技能');
    if (typeof content !== 'string' || content.trim() === '') fail('content 必须是非空 Markdown 指令正文（不要包含 YAML frontmatter）');
    const body = normalizeNewlines(content);
    if (splitFrontmatter(body) !== null) fail('content 只填写 Markdown 正文；name/description 由工具生成 frontmatter');
    if (description.length > 12000) fail('description 过长（最多 12000 字符）');
    const dir = this.skillDir(name);
    const file = path.join(dir, SKILL_FILE);
    if (fs.existsSync(dir)) fail(`技能 "${name}" 已存在；请使用 action=update 或换一个 name`);
    const lines = ['---', `name: ${name}`, `description: ${quoteYamlScalar(description)}`];
    if (whenToUse !== undefined) {
      if (typeof whenToUse !== 'string' || whenToUse.trim() === '') fail('when_to_use 若提供必须是非空字符串');
      lines.push(`whenToUse: ${quoteYamlScalar(whenToUse)}`);
    }
    lines.push('---', '', body.trim(), '');
    fs.mkdirSync(dir);
    try {
      fs.writeFileSync(file, lines.join('\n'), { encoding: 'utf8', flag: 'wx' });
    } catch (error) {
      try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
      throw error;
    }
    this.onChange(name, 'create');
    return { action: 'created', name, path: file, bytes: Buffer.byteLength(lines.join('\n'), 'utf8') };
  }

  update({ name, description, content, when_to_use: whenToUse }) {
    const info = this._readValid(name);
    if (description === undefined && content === undefined && whenToUse === undefined) {
      fail('update 至少需要 content、description 或 when_to_use 之一');
    }
    if (description !== undefined && (typeof description !== 'string' || description.trim() === '')) {
      fail('description 必须是非空字符串');
    }
    if (whenToUse !== undefined && (typeof whenToUse !== 'string' || whenToUse.trim() === '')) {
      fail('when_to_use 必须是非空字符串');
    }
    let body = info.bodyRaw;
    if (content !== undefined) {
      if (typeof content !== 'string' || content.trim() === '') fail('content 必须是非空 Markdown 正文');
      const normalized = normalizeNewlines(content);
      if (splitFrontmatter(normalized) !== null) fail('content 只填写 Markdown 正文，不要包含 frontmatter；description 请用独立参数修改');
      body = '\n' + normalized.trim() + '\n';
    } else {
      body = '\n' + info.content + '\n';
    }
    let yaml = info.yaml;
    if (description !== undefined) yaml = setTopLevelField(yaml, 'description', description);
    if (whenToUse !== undefined) yaml = setTopLevelField(yaml, 'whenToUse', whenToUse);
    yaml = yaml.replace(/\r\n?/g, '\n').replace(/\n+$/u, '');
    const next = `---\n${yaml}\n---\n${body}`;
    const tmp = path.join(info.directory, `.SKILL.md.tmp-${process.pid}-${Date.now()}`);
    try {
      fs.writeFileSync(tmp, next, 'utf8');
      fs.renameSync(tmp, info.path);
    } catch (error) {
      try { fs.rmSync(tmp, { force: true }); } catch {}
      throw error;
    }
    this.onChange(name, 'update');
    return {
      action: 'updated',
      name,
      path: info.path,
      bytes: Buffer.byteLength(next, 'utf8'),
      changed: [
        ...(description !== undefined ? ['description'] : []),
        ...(whenToUse !== undefined ? ['whenToUse'] : []),
        ...(content !== undefined ? ['content'] : []),
      ],
    };
  }

  delete(name, options = {}) {
    const dir = this.skillDir(name);
    const file = path.join(dir, SKILL_FILE);
    if (!fs.existsSync(file)) fail(`技能 "${name}" 不存在（找不到 ${file}）`);
    if (options.confirm !== true) fail('删除技能不可恢复；请显式传入 confirm:true 确认');
    fs.rmSync(dir, { recursive: true, force: true });
    this.onChange(name, 'delete');
    return { action: 'deleted', name, path: dir };
  }

  status() {
    const listed = this.list();
    return {
      root: this.root,
      count: listed.skills.length,
      names: listed.skills.map((s) => s.name),
      problems: listed.problems,
    };
  }
}

export function createWorkspaceSkillProvider(library) {
  const provider = {
    name: WORKSPACE_SKILL_PROVIDER,
    async list() {
      try {
        return library.list().skills.map((skill) => ({
          name: skill.name,
          description: skill.description,
          ...(skill.whenToUse ? { whenToUse: skill.whenToUse } : {}),
          invocation: skill.invocation,
          source: 'custom',
          provider: WORKSPACE_SKILL_PROVIDER,
          path: skill.path,
          resourceBase: { kind: 'directory', path: skill.directory },
          rank: 300,
          locator: { path: skill.path, name: skill.name },
        }));
      } catch {
        return [];
      }
    },
    async get(candidate) {
      try {
        if (candidate === null || typeof candidate !== 'object' || typeof candidate.name !== 'string') return undefined;
        const info = library.read(candidate.name);
        return {
          name: info.name,
          description: info.description,
          ...(info.whenToUse ? { whenToUse: info.whenToUse } : {}),
          invocation: info.invocation,
          source: 'custom',
          provider: WORKSPACE_SKILL_PROVIDER,
          path: info.path,
          resourceBase: { kind: 'directory', path: info.directory },
          content: info.content,
        };
      } catch {
        return undefined;
      }
    },
  };
  return provider;
}
