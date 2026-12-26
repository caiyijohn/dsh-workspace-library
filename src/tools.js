/** DSH native tool definitions for the workspace skill and knowledge libraries. */

import { checkCitations, diagnoseKnowledgeIndex, evidenceConflicts } from './knowledge-quality.js';
import path from 'node:path';

const SKILL_ACTIONS = ['list', 'status', 'read', 'validate', 'create', 'update', 'delete'];
const KNOWLEDGE_ACTIONS = ['status', 'collections', 'documents', 'search', 'cite_check', 'diagnose', 'read', 'create', 'update', 'append', 'delete', 'rebuild'];
const INGEST_ACTIONS = ['status', 'convert', 'embed', 'search'];
const SEARCH_MODES = ['hybrid', 'semantic', 'lexical'];
const DEFAULT_CHAT_SEARCH_LIMIT = 20;

function chatSearchMode(value) {
  const mode = value ?? 'hybrid';
  if (!SEARCH_MODES.includes(mode)) throw new Error('mode 只能是 hybrid、semantic 或 lexical');
  return mode;
}

function jsonText(value) {
  return [{ type: 'text', text: JSON.stringify(value, null, 2) }];
}

function citationLink(root, relativePath, line, label) {
  const absolute = path.resolve(root, ...String(relativePath).split('/')).replace(/\\/g, '/');
  const destination = encodeURI(absolute).replace(/#/g, '%23').replace(/\?/g, '%3F');
  const suffix = Number.isInteger(line) && line > 0 ? `#L${line}` : '';
  return `[${label}](<${destination}${suffix}>)`;
}

function citationHint(root, result, index) {
  return `点击定位原文：${citationLink(root, result.path, result.line, index)}。在回答中引用这条证据时，直接使用这个 Markdown 链接；不要只写裸 [${index}]。`;
}

function evidenceCheckLines(checks) {
  const conflicts = Array.isArray(checks?.conflicts) ? checks.conflicts : [];
  if (conflicts.length === 0) return [];
  const lines = [`证据包提示（回答前核对）：在 ${checks.checked_results ?? '本次'} 条返回证据中，${checks.eligible_results ?? '—'} 条与问题词面较匹配；发现 ${conflicts.length} 处同单位数值差异：`];
  for (const conflict of conflicts.slice(0, 8)) {
    const left = conflict.left; const right = conflict.right;
    const where = (side) => `${side.path ?? '未知来源'}${Number.isInteger(side.line) ? ` 第 ${side.line} 行` : ''}`;
    lines.push(`- ${conflict.unit}：[${left.source}] ${left.value}（${where(left)}）与 [${right.source}] ${right.value}（${where(right)}）`);
  }
  if (conflicts.length > 8) lines.push(`- 另有 ${conflicts.length - 8} 处见 JSON 返回值。`);
  lines.push('这些差异可能是材料、温度、厚度、口径或来源不同，不能直接当作已确认矛盾；回答前请读原文核对条件，必要时并列来源，不要只取一个。');
  return lines;
}

function prettyCollections(value) {
  const lines = [`知识库根目录：${value.root}`, `文档总数：${value.total_documents}`, '', '集合（collection）：'];
  for (const c of value.collections) lines.push(`- ${c.name}: ${c.documents} 篇, ${c.bytes} bytes`);
  return [{ type: 'text', text: lines.join('\n') }];
}

function prettyDocuments(value) {
  const lines = [`共 ${value.total} 篇匹配文档；本页从偏移 ${value.offset} 开始显示 ${value.returned} 篇：`];
  for (const d of value.documents) {
    lines.push(`- ${d.path} — ${d.title}（${d.bytes} bytes，${d.lines} 行）`);
  }
  if (value.returned === 0) lines.push('（没有匹配文档）');
  return [{ type: 'text', text: lines.join('\n') }];
}

function prettySearch(value, root = '') {
  const lines = [
    `知识库检索：${value.query}`,
    `命中 ${value.total_matches} 篇，返回前 ${value.returned} 篇；用时 ${value.took_ms} ms。`,
    `检索词：${value.terms_used.join(', ') || '（无）'}`,
  ];
  if (value.results.length === 0) {
    lines.push('', '没有命中。可换更短的关键词（中文两字词或英文术语），或用 documents 浏览文件清单。');
  }
  value.results.forEach((r, i) => {
    lines.push('', `[${i + 1}] ${r.path}（第 ${r.line} 行，score ${r.score}，命中 ${r.matched_terms} 个检索词）`, `标题：${r.title}`, r.snippet, citationHint(root, r, i + 1));
  });
  if (value.evidence_checks) {
    const packLines = evidenceCheckLines(value.evidence_checks);
    if (packLines.length > 0) lines.push('', ...packLines);
  }
  if (value.returned < value.total_matches) lines.push('', '只显示了部分结果；可以缩小查询或增大 limit。');
  lines.push('', '需要原文上下文时，对上面的 path 调用 workspace_knowledge 的 read（可带 offset/limit）。引用证据时请复制上面对应的可点击 Markdown 链接，例如 `[1](<D:/…/文档.md#L行号>)`；DSH 不会把裸 [1] 变成链接。');
  return [{ type: 'text', text: lines.join('\n') }];
}

function prettyReading(value) {
  const head = `${value.path} — 第 ${value.offset}–${value.end_line} 行 / 共 ${value.total_lines} 行${value.truncated ? `（已截断，继续读取请传 offset=${value.next_offset}）` : '（已读完）'}`;
  return [{ type: 'text', text: `${head}\n标题：${value.title}\n\n${value.text}` }];
}

function prettyCitations(value) {
  const s = value.summary;
  const lines = [
    `引用核验（启发式）：共识别 ${value.citations_found} 条正文引用，涉及 ${value.unique_sources} 个来源；本次返回 ${value.returned_evidence} 条证据。`,
    `强重合 ${s.strong_overlap}，部分重合 ${s.partial_overlap}，弱或无重合 ${s.weak_or_unsupported}，编号越界 ${s.citation_out_of_range}。`,
  ];
  if (value.semantic_warning) lines.push(`提示：${value.semantic_warning}`);
  for (const c of value.citations) {
    const score = `关键词覆盖 ${c.lexical_coverage ?? '—'}${c.semantic_similarity !== null && c.semantic_similarity !== undefined ? `，语义相似度 ${c.semantic_similarity}` : ''}`;
    lines.push('', `[${c.source}] ${c.assessment}（${score}）`, c.evidence ? `来源：${c.evidence.path} 第 ${c.evidence.line} 行 — ${c.evidence.title}\n${c.evidence.snippet}` : c.reason);
    lines.push(`所支持的陈述：${c.claim}`);
    if (c.match_warning) lines.push(`注意：${c.match_warning}`);
    if (c.condition_warning) lines.push(`条件核对：${c.condition_warning}`);
    if (c.arithmetic_warning) lines.push(`算术复核：${c.arithmetic_warning}`);
    if (c.source_conflict_warning) lines.push(`来源差异：${c.source_conflict_warning}`);
  }
  if (value.evidence_checks) {
    const packLines = evidenceCheckLines(value.evidence_checks);
    if (packLines.length > 0) lines.push('', ...packLines);
  }
  if (value.trust_checks) {
    const checks = value.trust_checks;
    const coverage = checks.coverage ?? {}; const condition = checks.condition_checks ?? {}; const pack = checks.evidence_pack_conflicts ?? {};
    lines.push('', `可信作答提示：${checks.status}；算术复算 ${checks.arithmetic.checked} 条，发现 ${checks.arithmetic.mismatches} 条不一致；跨来源数字差异 ${checks.numeric_source_conflicts.length} 条；弱/无词面重合 ${coverage.weak ?? '—'} 条，引用越界 ${coverage.out_of_range ?? '—'} 条；条件词警告 ${condition.warnings ?? '—'} 条；证据包数值差异 ${(pack.conflicts ?? []).length} 处，其中回答未并列 ${(pack.unaddressed ?? []).length} 处。`);
    if (checks.abstention_check?.possible_undercall) lines.push(`弃答复核：${checks.abstention_check.warning}`);
    lines.push(checks.guidance);
  }
  lines.push('', ...value.notes.map((note) => `- ${note}`));
  return [{ type: 'text', text: lines.join('\n') }];
}

function prettyDiagnosis(value) {
  const s = value.summary;
  const lines = [
    `向量索引诊断：${s.status}（${s.errors} 个错误，${s.warnings} 个警告）`,
    `文档 ${s.documents} 篇；manifest ${s.indexed_documents} 篇；片段 ${s.chunks} 块；向量文件 ${s.vector_bytes} bytes；就绪=${s.indexed_ready}。`,
    `陈旧 ${s.stale_documents} 篇；未索引 ${s.unindexed_documents} 篇；丢失 ${s.missing_documents} 篇；孤立片段 ${s.orphan_chunks} 块；完全重复组 ${s.duplicate_groups} 组；无效槽位 ${s.invalid_offsets}。`,
  ];
  const c = value.chunks;
  if (c.count > 0) lines.push(`片段字符数：最短 ${c.min_chars}，中位 ${c.p50_chars}，P90 ${c.p90_chars}，最长 ${c.max_chars}，均值 ${c.average_chars}。`);
  lines.push('', '问题列表：');
  if (value.issues.length === 0) lines.push('未发现索引结构、文档哈希或片段重复问题。');
  for (const issue of value.issues) lines.push(`- [${issue.severity}] ${issue.code}：${issue.message}`);
  if (value.samples.duplicate_groups.length > 0) {
    lines.push('', '重复片段样例：');
    for (const group of value.samples.duplicate_groups) lines.push(`- ${group.count} 次 × ${group.chars} 字符：${group.preview}`);
  }
  if (s.stale_documents + s.unindexed_documents > 0) {
    lines.push('', '未纳入语义检索的文档样例：', ...value.samples.stale_documents.slice(0, 10).map((p) => `- 已修改：${p}`), ...value.samples.unindexed_documents.slice(0, 10).map((p) => `- 未索引：${p}`));
  }
  lines.push('', ...value.notes.map((note) => `- ${note}`));
  return [{ type: 'text', text: lines.join('\n') }];
}

export function createWorkspaceSkillTool(library) {
  return {
    name: 'workspace_skill',
    description: '管理工作目录中的全局 DSH 技能库（所有会话共享，实际目录见 workspace status）。可用 action：list（列出/按 query 过滤已有技能）、status、read（读取某个技能的正文与说明）、validate（校验）、create（新建，写入 <技能名>/SKILL.md）、update（修改正文 content 和/或 description、when_to_use，保留其余 frontmatter）、delete（删除，必须 confirm:true）。新建、保存、修改任何全局 skill 都必须使用本工具或直接写入此技能库，不要写到 C 盘用户目录。要执行或加载技能全文时用内置 skill 工具；写入后技能会立即进入全局技能库。',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: SKILL_ACTIONS, description: '要执行的操作。' },
        name: { type: 'string', description: '技能名称，kebab-case（小写字母、数字、连字符）；read/validate/create/update/delete 需要。也是技能目录名。' },
        description: { type: 'string', description: '技能的说明：做什么、何时触发/使用。create 必填；update 可选。尽量包含用户可能使用的关键词。' },
        content: { type: 'string', description: '技能的 Markdown 指令正文（不要包含 YAML frontmatter）。create 必填；update 可选，表示整体替换正文。' },
        when_to_use: { type: 'string', description: '可选，额外的触发时机说明（写入 frontmatter 的 whenToUse）。' },
        query: { type: 'string', description: '仅 list：可选，按技能名/描述/触发说明子串过滤。' },
        confirm: { type: 'boolean', description: '仅 delete：必须显式传 true 才会删除整个技能目录（不可恢复）。' },
      },
      required: ['action'],
      additionalProperties: false,
    },
    output: {
      schema: { type: 'object' },
      render(args, value) {
        if (args.action === 'read' && value && typeof value.content === 'string') {
          const lines = [`${value.name} — ${value.path}`, `description: ${value.description}`];
          if (value.whenToUse) lines.push(`whenToUse: ${value.whenToUse}`);
          lines.push('', value.content);
          return [{ type: 'text', text: lines.join('\n') }];
        }
        if (args.action === 'list' && value && Array.isArray(value.skills)) {
          const lines = [`工作区全局技能库：${value.root}`, `共 ${value.count} 个技能：`];
          for (const s of value.skills) {
            lines.push('', `### ${s.name}`, s.description);
            if (s.whenToUse) lines.push(`何时使用：${s.whenToUse}`);
          }
          if (value.problems && value.problems.length > 0) lines.push('', `有 ${value.problems.length} 个无效技能目录，见 problems。`);
          return [{ type: 'text', text: lines.join('\n') }];
        }
        return jsonText(value);
      },
    },
    async execute(args) {
      const action = args.action;
      if (!SKILL_ACTIONS.includes(action)) throw new Error(`未知的 action: ${action}`);
      if (action === 'list') return library.list({ query: args.query });
      if (action === 'status') return library.status();
      if (action === 'read') return library.read(args.name);
      if (action === 'validate') return library.validate(args.name);
      if (action === 'create') {
        return library.create({ name: args.name, description: args.description, content: args.content, when_to_use: args.when_to_use });
      }
      if (action === 'update') {
        return library.update({ name: args.name, description: args.description, content: args.content, when_to_use: args.when_to_use });
      }
      if (action === 'delete') return library.delete(args.name, { confirm: args.confirm });
      throw new Error('unreachable');
    },
  };
}

export function createWorkspaceKnowledgeTool(library, embedding = null) {
  return {
    name: 'workspace_knowledge',
    description: '检索并维护工作目录中的全局 Markdown 知识库（本机所有 DSH 会话共享，不依赖云端）。回答技术、工程或文献类问题前，先用 search 检索已有知识：默认 hybrid，与知识库浏览器共用本地 Nemotron 语义+BM25 混合检索、中英双语扩展、复排候选语言均衡和 Qwen3 复排，默认返回 20 篇；再 read 相关段落，documents 可浏览目录。只有快速精确关键词查询才显式传 mode:"lexical"（不调用模型）；mode 还可选 "semantic" 或传 rerank:false。每个命中含可点击的本地 Markdown 引用链接；向用户作答时必须用链接标签形式 [n](<绝对路径.md#L行号>) 标注证据，让读者点击定位到工作区原文，不要只写裸 [n]（DSH 不会自动链接裸编号）。search（尤其 hybrid/semantic）及 workspace_ingest search 返回 evidence_checks：在作答前列出与问题词面较匹配的返回证据之间同单位数值差异（可能源于材料/温度/厚度/口径不同，不是矛盾裁决），回答前应读原文核对条件，必要时并列来源，不能只取一个。cite_check 对已经写好的回答做引用核验：重新执行同一检索，解析裸数字引用[n]（支持 [1,2] 与 [1-3]）及上述数字 Markdown 链接，将每条陈述映射到返回证据，报告关键词覆盖、语义相似度、越界编号、条件/范围词不一致、弱重合、未并列的证据包数值差异，以及无引用显式弃答是否可能漏读高词面重合证据；同时复算明示百分比并提示跨来源数值差异。trust_checks.status=manual_review_required 时必须核对原句与条件：数字缺失或否定方向不一致要补足限定，算术错误写原文数值和正确复算/来源不自洽，来源冲突并列归属，不能硬选一个；证据不足时只说明缺项、请求限定或弃答，不编造理由；回答完全无 [n] 引用时，显式证据不足弃答不误报，看似确定的无引用断言会触发人工复核，因为未审查任何陈述。以上均为启发式筛查，可能误报或漏报，不是事实核验。diagnose 只读检查向量索引一致性、陈旧/未索引文档、片段长度和完全重复块，不改动索引。新生成、总结或导入的知识用 create / update / append 保存到这个工作区知识库（不要写到 C 盘）。path 是相对知识库根目录的 .md 路径，可带子目录；search/documents 返回的 path 可直接用作 read/update/append/delete 的 path。delete 必须显式 confirm:true。',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: KNOWLEDGE_ACTIONS, description: '状态/浏览：status、collections、documents、rebuild；检索：search、read；核验/诊断：cite_check、diagnose；写入：create、update、append、delete。' },
        query: { type: 'string', description: 'search/cite_check 必填：要查的问题或关键词（中文两字词、LS-DYNA 术语、英文单词均可，支持多词）。cite_check 会用同一 query、collection、mode 重新检索。documents 可选：按标题/路径子串过滤。' },
        answer: { type: 'string', description: '仅 cite_check 必填：要核验的 Markdown 回答正文，最多 30000 字符；其中的 [1]、[1,2]、[1-3] 及数字 Markdown 本地链接（如 [1](<文档.md#L3>)）按本次检索结果从 1 开始编号，代码块/行内代码中的方括号不参与。' },
        path: { type: 'string', description: '文档的相对路径（如 DYNA2/xxx.md 或 通用/笔记.md）。read/update/append/delete 必填；create 可选，省略时保存到 collection/标题.md。' },
        collection: { type: 'string', description: '可选：集合目录名（如 DYNA、DYNA2、文献、通用）。documents/search 用它限定范围；create 省略 path 时用它决定保存目录（默认 通用）。' },
        mode: { type: 'string', enum: SEARCH_MODES, description: 'search/cite_check：默认 hybrid（BM25+本地 Nemotron 语义，带中英扩展、语言均衡与 Qwen3 复排）；semantic 只用语义；lexical 只用本地关键词，不调用模型。' },
        rerank: { type: 'boolean', description: '仅 search/cite_check 的 hybrid/semantic：默认 true，用 Qwen3-Reranker-0.6B 复排；false 只看融合/向量顺序。' },
    rerank_candidates: { type: 'integer', description: '仅 search/cite_check 的 hybrid/semantic：复排候选数，默认 50，范围 2–50，仅影响本次临时排序。' },
    supporting_windows: { type: 'integer', description: '仅 search/cite_check 的 hybrid/semantic：为最终排名前 3 篇各附加多少块同文档互补证据，默认 2，范围 0–3；0 关闭。补充窗口不改变文档排序。' },
        title: { type: 'string', description: 'create 必填：文档标题；正文没有一级标题时会自动加上 "# 标题"。' },
        content: { type: 'string', description: 'Markdown 正文。create/update/append 必填；update 是整体替换，append 是追加到文末。' },
        limit: { type: 'integer', description: '数量上限：documents 默认 50（最大 500）；search/cite_check 默认 20（最大 30）；diagnose 可选重复组样例数 1–30（默认 10）；read 默认 200 行（最大 1000）。' },
        offset: { type: 'integer', description: 'read 的起始行号（从 1 开始，默认 1）；documents 的起始偏移（从 0 开始，默认 0）。' },
        context_chars: { type: 'integer', description: '仅 search 的 lexical 模式：每个关键词命中片段的大致字符数，默认 260，最大 800。' },
        confirm: { type: 'boolean', description: 'delete 必须显式传 true，才会删除对应 Markdown 文档（不可恢复）。' },
      },
      required: ['action'],
      additionalProperties: false,
    },
    output: {
      schema: { type: 'object' },
      render(args, value) {
        if (args.action === 'search' && value && Array.isArray(value.results)) {
          if (value.mode === undefined || value.mode === 'lexical') return prettySearch(value, library.root);
          return prettyIngest(args, value, library.root);
        }
        if (args.action === 'read' && value && typeof value.text === 'string') return prettyReading(value);
        if (args.action === 'documents' && value && Array.isArray(value.documents)) return prettyDocuments(value);
        if (args.action === 'collections' && value && Array.isArray(value.collections)) return prettyCollections(value);
        if (args.action === 'cite_check' && value && Array.isArray(value.citations)) return prettyCitations(value);
        if (args.action === 'diagnose' && value && value.summary) return prettyDiagnosis(value);
        return jsonText(value);
      },
    },
    async execute(args) {
      const action = args.action;
      if (!KNOWLEDGE_ACTIONS.includes(action)) throw new Error(`未知的 action: ${action}`);
      const runSearch = async () => {
        const mode = chatSearchMode(args.mode);
        const limit = args.limit ?? DEFAULT_CHAT_SEARCH_LIMIT;
        if (mode === 'lexical' || !embedding || typeof embedding.search !== 'function') {
          const result = await library.search({ query: args.query, collection: args.collection, limit, context_chars: args.context_chars });
          return { ...result, requested_mode: mode, evidence_checks: result.evidence_checks ?? evidenceConflicts(args.query, result.results ?? []) };
        }
        const result = await embedding.search({
          query: args.query, collection: args.collection, mode, limit,
          rerank: args.rerank, rerank_candidates: args.rerank_candidates, supporting_windows: args.supporting_windows,
        });
        return { ...result, requested_mode: mode, evidence_checks: result.evidence_checks ?? evidenceConflicts(args.query, result.results ?? []) };
      };
      if (action === 'status') return library.status();
      if (action === 'collections') return library.collections();
      if (action === 'documents') {
        return library.documents({ collection: args.collection, query: args.query, limit: args.limit, offset: args.offset });
      }
      if (action === 'search') {
        return runSearch();
      }
      if (action === 'cite_check') {
        if (typeof args.answer !== 'string' || args.answer.trim() === '') throw new Error('cite_check 必填：answer');
        if (typeof args.query !== 'string' || args.query.trim() === '') throw new Error('cite_check 必填：query');
        const searched = await runSearch();
        return checkCitations({
          answer: args.answer, query: args.query, results: searched.results ?? [],
          requestedMode: searched.mode ?? searched.requested_mode ?? 'hybrid',
          embedding: searched.mode === 'lexical-fallback' ? null : embedding,
        });
      }
      if (action === 'diagnose') {
        return diagnoseKnowledgeIndex(library, embedding, { maxDuplicateGroups: args.limit ?? 10 });
      }
      if (action === 'read') return library.read(args.path, { offset: args.offset, limit: args.limit });
      if (action === 'create') {
        return library.create({ title: args.title, content: args.content, collection: args.collection, path: args.path });
      }
      if (action === 'update') return library.update({ path: args.path, content: args.content });
      if (action === 'append') return library.append({ path: args.path, content: args.content });
      if (action === 'delete') return library.delete(args.path, { confirm: args.confirm });
      if (action === 'rebuild') return library.rebuild();
      throw new Error('unreachable');
    },
  };
}

function prettyIngest(args, value, root = '') {
  if (args.action === 'convert') {
    const lines = [
      `本地文档导入：${value.source} → 知识集合「${value.collection}」`,
      `扫描 ${value.scanned} 篇，处理 ${value.processed} 篇：导入 ${value.imported}，更新 ${value.updated}，未变化 ${value.unchanged}，内容重复 ${value.duplicates}，冲突 ${value.conflicts}，失败 ${value.failed}，预检拦截 ${value.blocked ?? 0}。`,
      `PDF OCR：${value.ocr === 'force' ? '已指定 ocr:true，强制使用本地 MinerU' : '仅对缺少文字层的扫描 PDF 自动回退本地 MinerU'}。`,
    ];
    if (value.not_processed_due_to_limit > 0) lines.push(`因 limit 还有 ${value.not_processed_due_to_limit} 篇未处理。`);
    if (value.unsupported_files_skipped > 0) lines.push(`跳过 ${value.unsupported_files_skipped} 个不支持的文件${value.unsupported_examples?.length ? `（例如：${value.unsupported_examples.slice(0, 5).join('、')}）` : ''}。`);
    lines.push('');
    const labels = { imported: '已导入', updated: '已更新', unchanged: '未变化', duplicate: '重复跳过', conflict: '冲突', failed: '失败', blocked: '预检拦截' };
    for (const item of value.results.slice(0, 100)) {
      let line = `- [${labels[item.action] ?? item.action}] ${item.path ?? item.source}`;
      if (item.title) line += ` — ${item.title}`;
      if (item.chars !== undefined) line += `（${item.chars} 字符${item.pages ? `，${item.pages} 页/张` : ''}）`;
      if (item.ocr === true) line += '；MinerU OCR';
      if (item.duplicate_of) line += `；与 ${item.duplicate_of} 内容相同`;
      if (Array.isArray(item.cleaned) && item.cleaned.length > 0) line += `；安全规范化 ${item.cleaned.map((r) => `${r.id}×${r.count}`).join('、')}`;
      if (item.reason) line += `：${item.reason}`;
      lines.push(line);
    }
    if (value.results.length > 100) lines.push(`……其余 ${value.results.length - 100} 项见 JSON 返回值。`);
    if (value.failed + value.conflicts > 0) lines.push('', '失败/冲突项未破坏既有文档；修正后可重试，冲突覆盖需显式传 overwrite:true。');
    if ((value.blocked ?? 0) > 0) lines.push('', `有 ${value.blocked} 篇在写入前被质量预检拦截（疑似乱码/抽取异常），目标文档未写入。请在知识库页面的“质量账本”待审列表里核对；确认可接受的，可用 accept_quality:true 重试，或先修源/换 OCR 重试。`);
    lines.push('', '现在可直接用 workspace_knowledge 的 search/documents 检索新文档；语义混合检索需先对目标 collection 调 workspace_ingest 的 embed。');
    return [{ type: 'text', text: lines.join('\n') }];
  }
  if (args.action === 'embed') {
    return [{ type: 'text', text: [
      `本地向量索引：处理 ${value.documents_selected} 篇，嵌入/更新 ${value.documents_embedded} 篇，未变化 ${value.documents_unchanged} 篇；写入 ${value.chunks_embedded} 个文本块，累计 ${value.total_documents} 篇 / ${value.total_chunks} 块；用时 ${value.took_ms} ms。`,
      `模型：${value.model?.id ?? ''}（${value.model?.dim ?? ''} 维，最长 ${value.model?.maxLength ?? ''} tokens）。`,
      '索引位于 DSHKnowledge/.workspace-library/embedding（不在知识库正文内）。之后可用 workspace_ingest 的 search（mode 默认 hybrid）做 BM25+语义混合检索。',
    ].join('\n') }];
  }
  if (args.action === 'search') {
    const lines = [
      `知识库混合检索（${value.mode}）：${value.query}`,
      `返回 ${value.returned ?? 0} 篇${value.lexical_matches !== undefined ? `；关键词命中 ${value.lexical_matches} 篇` : ''}${value.semantic_chunks !== undefined ? `；参与语义计算的块 ${value.semantic_chunks}` : ''}；用时 ${value.took_ms ?? 0} ms。`,
    ];
    if (value.warning) lines.push(`提示：${value.warning}`);
    if (value.query_expansion?.matched) lines.push(`本地双语扩展：${value.query_expansion.direction}，检索式「${value.query_expansion.query}」。`);
    if (value.language_balance) lines.push(`复排候选语言均衡：中文 ${value.language_balance.languages.zh} 篇 / 英文 ${value.language_balance.languages.en} 篇 / 其他 ${value.language_balance.languages.other} 篇。`);
    if (value.supporting_windows > 0) lines.push(`同文档补充证据：前 ${value.supporting_scope} 篇每篇最多 ${value.supporting_windows} 片，共 ${value.supporting_returned ?? 0} 片；只补充证据，不参与文档排序。`);
    if ((value.results ?? []).length === 0) lines.push('', '没有命中。可以换更短的查询、换一种 mode，或先给目标 collection 调 embed。');
    (value.results ?? []).forEach((r, i) => {
      const signal = r.semantic_rank !== null && r.semantic_rank !== undefined
        ? `；关键词名次 ${r.lexical_rank ?? '—'}，语义名次 ${r.semantic_rank}，语义相似度 ${r.semantic_score}`
        : '；仅关键词命中';
      const rerankSignal = r.rerank_rank !== null && r.rerank_rank !== undefined
        ? `；重排名次 ${r.rerank_rank}，rerank_logit ${r.rerank_logit}，rerank_prob ${r.rerank_prob}`
        : '';
      lines.push('', `[${i + 1}] ${r.path}（第 ${r.line} 行，融合分 ${r.score}${signal}${rerankSignal}）`, `标题：${r.title}`, r.snippet, citationHint(root, r, i + 1));
      const supporting = Array.isArray(r.supporting_evidence) ? r.supporting_evidence : [];
      if (supporting.length > 0) {
        lines.push(`同文档补充证据（${supporting.length} 片；未参与排序）：`);
        supporting.forEach((item, j) => {
          lines.push(`补充 ${j + 1} · 第 ${item.start_line}–${item.end_line} 行 · 相似分 ${item.supporting_score}`, item.text,
            `点击定位补充证据：${citationLink(root, r.path, item.start_line, `补充${j + 1}`)}`);
        });
      }
    });
    if (value.evidence_checks) {
      const packLines = evidenceCheckLines(value.evidence_checks);
      if (packLines.length > 0) lines.push('', ...packLines);
    }
    if (value.reranked === true) lines.push('', `已用 Qwen3-Reranker-0.6B 对融合检索候选的前 ${value.rerank_candidates} 篇做交叉重排；最终顺序综合 rerank_logit 与 RRF 排名先验（保护关键词与语义双路都强的候选）。`);
    lines.push('', '命中结果仍需用 workspace_knowledge 的 read 读取上下文并核对来源；documents 可按 collection 浏览导入文档。引用证据时请复制上面对应的可点击 Markdown 链接（如 `[1](<D:/…/文档.md#L行号>)`）；DSH 不会把裸 [1] 变成链接。');
    return [{ type: 'text', text: lines.join('\n') }];
  }
  const value0 = value;
  const lines = [
    `工作区文档导入状态：已跟踪 ${value0.imported_documents} 篇导入文档，另有 ${value0.duplicate_source_files} 个重复来源。`,
    `状态目录：${value0.state_dir}`,
    `缺失目标文档 ${value0.missing_documents.length} 篇；被手动修改（与上次导入不同）${value0.modified_documents.length} 篇；未解决失败/冲突 ${value0.issues.length} 项。`,
    `本地抽取 Python：${value0.embedding.python_available ? '可用' : '不可用'}；本地嵌入模型：${value0.embedding.model_available ? '可用' : '不可用'}（${value0.embedding.backend ?? 'qwen'}：${value0.embedding.model_dir}）；向量索引 ${value0.embedding.documents} 篇 / ${value0.embedding.chunks} 块。`,
    `重排模型 Qwen3-Reranker-0.6B：${value0.embedding.reranker?.available ? '可用' : '不可用'}（启用：${value0.embedding.reranker?.enabled ? '是' : '否'}；候选 ${value0.embedding.reranker?.candidates ?? '—'} 篇；最长 ${value0.embedding.reranker?.max_length ?? '—'} tokens）。`,
    `OCR：MinerU 本地识别${value0.ocr?.available ? '可用' : '不可用'}；默认仅对无文字层的扫描 PDF 自动回退，convert 传 ocr:true 可强制 OCR 所有 PDF；目录 ${value0.ocr?.directory ?? '—'}。`,
    `支持：${value0.supported_extensions.join(' ')}（无法识别时进入失败清单而不是伪造正文）。`,
  ];
  if (value0.last_run) lines.push(`上次导入：${value0.last_run.at}，来源 ${value0.last_run.source}，导入 ${value0.last_run.imported} / 更新 ${value0.last_run.updated} / 未变化 ${value0.last_run.unchanged} / 失败 ${value0.last_run.failed}。`);
  if (value0.issues.length > 0) {
    lines.push('', '最近问题：');
    for (const issue of value0.issues.slice(-15)) lines.push(`- [${issue.kind}] ${issue.source}${issue.path ? ` → ${issue.path}` : ''}：${issue.reason}`);
  }
  const guidance = value0.runtime_guidance;
  if (guidance && Array.isArray(guidance.issues) && guidance.issues.length > 0) {
    lines.push('', `运行提示（${guidance.issues.length} 项；每项说明原因、仍可用的能力与下一步）：`);
    for (const item of guidance.issues) {
      lines.push(`- [${item.component}] ${item.reason}`, `  仍可用：${item.impact}`, `  下一步：${item.next_step}`);
    }
  }
  return [{ type: 'text', text: lines.join('\n') }];
}

/**
 * Ingest tool. `service` is an IngestService; its embedding index shares the
 * same KnowledgeLibrary instance as workspace_knowledge.
 */
export function createWorkspaceIngestTool(service) {
  return {
    name: 'workspace_ingest',
    description: '把本机文献（PDF、DOCX、PPTX、XLSX/XLSM、HTML、CSV/TSV、TXT、Markdown）在本地抽取成 Markdown，分类保存到工作区全局知识库 collection，并支持增量同步与冲突保护；不把原文发送给模型或上传云端。PDF 默认用 PyMuPDF 读文字层；无文字层的扫描 PDF 自动回退到工作区本地 MinerU OCR，convert 传 ocr:true 可强制所有 PDF 走 MinerU；OCR 不可用或识别失败会如实进入 issues。v2.4.1 起 convert 在写入前做质量预检：疑似乱码/抽取异常会进入 blocked 待审清单且不写文档，确认可接受可传 accept_quality:true；安全规范化规则只处理控制字符、零宽、模板 PUA、中文间空格和 CRLF。action=convert：source 为本地文件或文件夹绝对路径，collection 默认“导入”；源未变化跳过，手工修改冲突默认不覆盖。action=status：查看文档、失败清单、本地 Nemotron 嵌入模型、Qwen3 reranker 与 MinerU OCR 是否可用。action=embed：为 collection 或 path 的 Markdown 建立/更新本地 Nemotron-3-Embed-1B-BF16 向量索引（独立新索引；耗时且占磁盘，支持 force 重建）。action=search：与 workspace_knowledge search 共用同一套检索栈，默认 hybrid（BM25+本地 Nemotron 语义）、semantic 或 lexical，默认返回20篇；默认带中英双语扩展、复排候选语言均衡，并用 Qwen3-Reranker-0.6B 对前50个融合候选重排，最终综合 rerank_logit 与 RRF 先验排序，rerank:false 可关闭；无索引时回退关键词。普通问答优先用 workspace_knowledge search；workspace_ingest 主要用于导入、索引维护和备用检索。导入后用 workspace_knowledge 的 read/search 浏览和引用，原始文件绝不会被修改。',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: INGEST_ACTIONS, description: 'status：状态/问题清单；convert：本地文档转 Markdown 导入或同步；embed：建立向量索引；search：混合或语义检索。' },
        source: { type: 'string', description: 'convert 必填：本机文献文件或目录的绝对路径（只读，不改原文）。目录会递归扫描支持的格式。' },
        collection: { type: 'string', description: '知识库集合目录名：convert 的目标（默认“导入”），embed 的选择范围，search 的过滤范围。不含斜杠。' },
        query: { type: 'string', description: 'search 必填：自然语言问题或关键词。' },
        mode: { type: 'string', enum: ['hybrid', 'semantic', 'lexical'], description: 'search 可选：hybrid（默认，RRF融合关键词与语义）、semantic（仅向量）、lexical（走原 workspace_knowledge 关键词）。' },
        rerank: { type: 'boolean', description: 'search 可选：默认 true。对融合检索的前 rerank_candidates 个候选使用本地 Qwen3-Reranker-0.6B 复排；false 时只返回向量/混合排序。lexical 模式不重排。' },
        rerank_candidates: { type: 'integer', description: 'search 可选：重排候选数，默认50，范围2–50。仅影响检索时的临时打分，不修改向量索引。' },
        supporting_windows: { type: 'integer', description: 'search 可选：语义/混合检索为最终前3篇各附加的同文档互补证据窗口数，默认2，范围0–3；0关闭。不影响文档排序。' },
        path: { type: 'string', description: 'embed 可选：只嵌入知识库内某篇相对路径（如 文献/xxx.md）；不给则处理该 collection 全部文档。' },
        limit: { type: 'integer', description: 'convert：本次最多处理的源文件数（默认/最大5000）；embed：本次最多嵌入的文档数（默认500，最大5000）；search：返回条数（默认20，最大30）。' },
        force: { type: 'boolean', description: 'convert/embed 可选：忽略“源/内容未变化”的缓存，强制重新抽取或重新嵌入。' },
        overwrite: { type: 'boolean', description: 'convert 可选：显式允许覆盖已被手动修改的目标文档，或在同名冲突时覆盖；默认 false，优先保护手改内容。' },
        ocr: { type: 'boolean', description: 'convert 可选：仅影响 PDF。默认 false=先用 PyMuPDF 读取文字层，无文字层的扫描件自动回退本地 MinerU OCR；true=强制所有 PDF 使用 MinerU OCR（也可用于文字层质量差的 PDF）。' },
        accept_quality: { type: 'boolean', description: 'convert 可选：仅当质量预检将某篇判为 blocked（疑似乱码/抽取异常）时，显式确认接受风险并继续写入；不要在不核对原文的情况下批量开启。默认 false。' },
      },
      required: ['action'],
      additionalProperties: false,
    },
    output: {
      schema: { type: 'object' },
      render(args, value) { return prettyIngest(args, value, service.knowledgeRoot ?? service.knowledge?.root ?? ''); },
    },
    async execute(args) {
      const action = args.action;
      if (!INGEST_ACTIONS.includes(action)) throw new Error(`未知的 action: ${action}`);
      if (action === 'status') return service.status();
      if (action === 'convert') return service.convert({ source: args.source, collection: args.collection, limit: args.limit, force: args.force, overwrite: args.overwrite, ocr: args.ocr, acceptQuality: args.accept_quality });
      if (action === 'embed') return service.embedding.embed({ collection: args.collection, path: args.path, limit: args.limit, force: args.force });
      if (action === 'search') {
        const result = await service.embedding.search({
          query: args.query, collection: args.collection, mode: chatSearchMode(args.mode),
          limit: args.limit ?? DEFAULT_CHAT_SEARCH_LIMIT,
          rerank: args.rerank, rerank_candidates: args.rerank_candidates, supporting_windows: args.supporting_windows,
        });
        return { ...result, evidence_checks: result.evidence_checks ?? evidenceConflicts(args.query, result.results ?? []) };
      }
      throw new Error('unreachable');
    },
  };
}
