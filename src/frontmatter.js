/**
 * Small, dependency-free helpers for the subset of YAML frontmatter used by
 * workspace SKILL.md files. The plugin runs from a user-workspace directory,
 * outside DSH's own node_modules, so it must not depend on internal packages.
 */

/** Split a SKILL.md document into its YAML frontmatter and Markdown body. */
export function splitFrontmatter(text) {
  const raw = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const opening = /^---[ \t]*\r?\n/.exec(raw);
  if (opening === null) return null;
  const yamlStart = opening[0].length;
  let lineStart = yamlStart;
  while (lineStart <= raw.length) {
    const nl = raw.indexOf('\n', lineStart);
    const lineEnd = nl < 0 ? raw.length : nl;
    const line = raw.slice(lineStart, lineEnd).replace(/\r$/, '');
    if (line === '---') {
      return {
        yaml: raw.slice(yamlStart, lineStart),
        body: raw.slice(nl < 0 ? raw.length : nl + 1),
      };
    }
    if (nl < 0) break;
    lineStart = nl + 1;
  }
  return null;
}

/** YAML single-quoted scalar (safe for colons, quotes and long Chinese text). */
export function quoteYamlScalar(value) {
  const flat = String(value).replace(/\r?\n/g, ' ').replace(/[ \t]+/g, ' ').trim();
  return `'${flat.replace(/'/g, "''")}'`;
}

function stripPlainComment(value) {
  return value.replace(/[ \t]+#.*$/u, '');
}

function hasClosingSingle(value) {
  // value starts after the opening single quote
  for (let i = 0; i < value.length; i++) {
    if (value[i] !== "'") continue;
    if (value[i + 1] === "'") { i++; continue; }
    return true;
  }
  return false;
}

function decodeSingleQuoted(value) {
  let body = value.slice(1);
  let out = '';
  for (let i = 0; i < body.length; i++) {
    if (body[i] !== "'") { out += body[i]; continue; }
    if (body[i + 1] === "'") { out += "'"; i++; continue; }
    break;
  }
  return out.replace(/\r?\n[ \t]*/g, ' ').replace(/[ \t]+/g, ' ').trim();
}

function findDoubleQuoteEnd(value) {
  for (let i = 1; i < value.length; i++) {
    if (value[i] === '\\') { i++; continue; }
    if (value[i] === '"') return i;
  }
  return -1;
}

function decodeDoubleQuoted(value) {
  const end = findDoubleQuoteEnd(value);
  const quoted = end >= 0 ? value.slice(0, end + 1) : value;
  try {
    return JSON.parse(quoted);
  } catch {
    const body = quoted.slice(1, quoted.length - 1);
    return body.replace(/\\(["\\nrt])/g, (_, c) => (c === 'n' ? '\n' : c === 'r' ? '\r' : c === 't' ? '\t' : c));
  }
}

/**
 * Parse the top-level scalar fields we need. Nested mappings, lists and anchors
 * are intentionally ignored; they remain untouched in the original text.
 */
export function parseTopLevelFields(yamlText) {
  const lines = String(yamlText).replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
  const out = {};
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (line.trim() === '' || /^[ \t]/.test(line) || line.trimStart().startsWith('#')) { i++; continue; }
    const m = /^([^\s:#][^:]*?)[ \t]*:(?:[ \t]*(.*))?$/.exec(line);
    if (m === null) { i++; continue; }
    const key = m[1].trim();
    const rest = (m[2] ?? '').trim();
    i++;
    if (rest === '') {
      // Nested mapping/list or an empty scalar. Consume its indented block.
      while (i < lines.length && (lines[i].trim() === '' || /^[ \t]/.test(lines[i]))) i++;
      continue;
    }
    if (/^[|>]/.test(rest)) {
      const indicator = /^([|>])([+-]?)([0-9]?)/.exec(rest);
      const block = [];
      while (i < lines.length && (lines[i].trim() === '' || /^[ \t]/.test(lines[i]))) {
        block.push(lines[i]);
        i++;
      }
      let trailing = 0;
      while (block.length > 0 && block[block.length - 1].trim() === '') { block.pop(); trailing++; }
      let indent = -1;
      for (const l of block) {
        if (l.trim() !== '') { indent = /^[ \t]*/.exec(l)[0].length; break; }
      }
      const trimmed = block.map((l) => (l.trim() === '' ? '' : l.slice(Math.min(Math.max(indent, 0), l.length))));
      let value;
      if (indicator[1] === '|') {
        value = trimmed.join('\n');
      } else {
        value = '';
        for (const l of trimmed) {
          if (l === '') { value += '\n'; continue; }
          if (value !== '' && !value.endsWith('\n')) value += ' ';
          value += l;
        }
      }
      const chomp = indicator[2];
      if (chomp === '-') value = value.replace(/\n+$/u, '');
      else if (chomp === '+') value = value.replace(/\n+$/u, '') + '\n'.repeat(trailing);
      else value = value.replace(/\n+$/u, '') + '\n';
      out[key] = value;
      continue;
    }
    if (rest.startsWith("'")) {
      let collected = rest;
      while (!hasClosingSingle(collected.slice(1)) && i < lines.length) {
        collected += '\n' + lines[i].trim();
        i++;
      }
      out[key] = decodeSingleQuoted(collected);
      continue;
    }
    if (rest.startsWith('"')) {
      let collected = rest;
      while (findDoubleQuoteEnd(collected) < 0 && i < lines.length) {
        collected += '\n' + lines[i].trim();
        i++;
      }
      out[key] = decodeDoubleQuoted(collected);
      continue;
    }
    const parts = [rest];
    while (i < lines.length && lines[i].trim() !== '' && /^[ \t]/.test(lines[i])) {
      parts.push(lines[i].trim());
      i++;
    }
    out[key] = stripPlainComment(parts.join(' ')).trim();
  }
  return out;
}

/**
 * Replace (or append) one top-level field while preserving all other
 * frontmatter lines byte-for-byte apart from line endings.
 */
export function setTopLevelField(yamlText, key, value) {
  const lines = String(yamlText).replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
  const keyRe = new RegExp('^' + key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '[ \\t]*:');
  const replacement = `${key}: ${quoteYamlScalar(value)}`;
  let start = -1;
  for (let i = 0; i < lines.length; i++) {
    if (keyRe.test(lines[i])) { start = i; break; }
  }
  if (start >= 0) {
    let end = start + 1;
    while (end < lines.length) {
      const l = lines[end];
      const topLevel = l.trim() !== '' && !/^[ \t]/.test(l) && !l.trimStart().startsWith('#');
      if (topLevel) break;
      end++;
    }
    lines.splice(start, end - start, replacement);
  } else {
    let at = lines.length;
    for (let i = 0; i < lines.length; i++) {
      if (/^[A-Za-z0-9_-]+[ \t]*:/.test(lines[i])) { at = i; break; }
    }
    if (at === 0) at = lines.length;
    lines.splice(at, 0, replacement);
  }
  return lines.join('\n');
}
