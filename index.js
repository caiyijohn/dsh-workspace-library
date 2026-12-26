/**
 * dsh-workspace-library
 *
 * Keeps DSH's globally reusable skills and Markdown knowledge base inside the
 * user's workspace instead of the C: user profile:
 *   <workspace>/DSHSkills/skills/<name>/SKILL.md
 *   <workspace>/DSHKnowledge/knowledge/<collection>/<document>.md
 *
 * The plugin is host-global (not bound to one preset): it adds a skill
 * provider, three native tools, a system-prompt policy section and (v1.7.0)
 * a native sidebar Knowledge Browser backed by authenticated web routes, with
 * local-only literature import and document move/delete management. The
 * ingest tool can also turn local literature into Markdown and build a local
 * Nemotron-3-Embed + Qwen3-Reranker hybrid-search index without changing the
 * originals. The legacy Qwen ONNX embedding backend remains selectable.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { SkillLibrary, createWorkspaceSkillProvider } from './src/skill-library.js';
import { KnowledgeLibrary } from './src/knowledge-library.js';
import { IngestService } from './src/ingest-service.js';
import { KnowledgeBrowser, registerKnowledgeBrowser } from './src/knowledge-browser.js';
import { QualityService } from './src/quality-service.js';
import { createWorkspaceSkillTool, createWorkspaceKnowledgeTool, createWorkspaceIngestTool } from './src/tools.js';

export const name = 'workspace-library';
export const inject = ['tools', 'skills', 'systemPrompt'];

function guidance(skillsRoot, knowledgeRoot) {
  return [
    '## 工作区全局技能与知识库（强制约定）',
    '本机所有 DSH 会话的全局 skill 和知识库统一存放在工作目录中。以后新建、导入或修改的 skill 与知识文档都写入下面的工作区目录，不要写入 C 盘的任何用户目录（不要放到 ~\\.dsh\\skills、~\\.agents\\skills 等默认位置）。',
    `- 全局技能库（唯一可写的技能根目录）：\`${skillsRoot}\`。每个技能是 \`<name>/SKILL.md\`，name 必须是 kebab-case；YAML frontmatter 至少有 name 与 description。创建或修改技能用 \`workspace_skill\`（create/update/delete 等，list/read 可先浏览）；也可直接编辑该目录下的文件，但最终位置必须在这里。用内置 \`skill\` 工具加载技能全文来执行任务；新建技能时遵循 skill-creator 的写作规范。`,
    `- 可写知识库根目录：\`${knowledgeRoot}\`（按 \`<collection>/<name>.md\` 组织的 Markdown 文档）。回答技术、工程、文献等问题前，先用 \`workspace_knowledge\` 的 search 检索已有知识：默认 hybrid，与知识库浏览器共用本地 Nemotron 语义+BM25 混合检索、中英双语领域扩展、复排候选语言均衡和 Qwen3 复排，默认返回 20 篇；再用返回的 path 调 read 读取相关段落，documents 可浏览目录。只有明确需要快速精确的关键词查询时，才显式传 mode:"lexical"（不加载模型）；mode 也可选 "semantic"，或传 rerank:false。新生成、总结或导入的知识用 create/update/append 保存到这里。若用文件工具或脚本生成知识文档，也必须把目标路径设为本知识库根目录或其子目录下的 .md 文件，不要写到 C 盘。`,
    '- 把本机文献转为知识库：用 `workspace_ingest` 的 convert（source=本机文件/目录绝对路径，collection=知识集合名，默认“导入”）。PDF/DOCX/PPTX/XLSX/HTML/CSV/TSV/TXT/MD 在本地抽取为 Markdown 并写入上述知识库，原文只读、不调用云端模型。PDF 先用 PyMuPDF 取文字层；无文字层的扫描件默认自动回退工作区本地 MinerU OCR（ONNX 版面/文字识别 + llama.cpp 视觉语言模型），convert 传 ocr:true 可强制所有 PDF 走 MinerU；OCR 不可用或失败会如实进入 issues。source 未变化会跳过；目标被手动修改时报告冲突而不覆盖，确需覆盖传 overwrite:true。先 status 查看导入、缺失或失败清单及 OCR 可用性；普通问答统一用 workspace_knowledge 的 search（默认 hybrid、双语、20篇），workspace_ingest 的 search 保留为维护/备用入口并共享同一检索栈。需要为新增或修改的 Markdown 更新本地 Nemotron-3-Embed-1B-BF16 向量索引（最长2048 tokens）时，对相应 collection 或 path 调 embed；旧 Qwen3-Embedding-0.6B-ONNX 向量索引已按用户授权清理，当前只保留 Nemotron 索引。',
    '- 统一规则：技能与知识库只维护在上述两个根目录内。技能可通过 `workspace_skill` 查看适用说明。知识库检索结果中的每个命中都附有「点击定位原文」的本地 Markdown 链接；回答中引用证据时，必须复制那种链接格式，例如 `[1](<D:/…/DSHKnowledge/knowledge/集合/文档.md#L行号>)`，让读者可以直接点击跳到工作区 Markdown 原句。不要只写裸 `[1]`：DSH 不会把裸数字编号渲染成链接。',
    '- 上述规则优先于旧习惯：除非用户明确指定其他位置，任何之后全局生成或修改的 skill 与知识库内容都保存到上述工作区路径。',
  ].join('\n');
}

export function apply(ctx, config = {}) {
  const packageDir = path.dirname(fileURLToPath(import.meta.url));
  const workspaceRoot = config && typeof config.root === 'string' && config.root.trim() !== ''
    ? path.resolve(config.root)
    : path.resolve(packageDir, '..');
  const skillsRoot = path.join(workspaceRoot, 'DSHSkills', 'skills');
  const knowledgeRoot = path.join(workspaceRoot, 'DSHKnowledge', 'knowledge');

  // Make sure the canonical workspace layout exists even on a fresh checkout.
  fs.mkdirSync(skillsRoot, { recursive: true });
  fs.mkdirSync(knowledgeRoot, { recursive: true });

  let providerControl = null;
  const skills = new SkillLibrary(skillsRoot, {
    onChange() {
      try { providerControl?.invalidate?.(); } catch { /* invalidation is best-effort */ }
    },
  });
  const knowledge = new KnowledgeLibrary(knowledgeRoot);
  const ingest = new IngestService(knowledge, {
    workspaceRoot,
    packageDir,
    python: config.python,
    embedding: {
      backend: config.embeddingBackend,
      modelDir: config.embeddingModel,
      modelId: config.embeddingModelId,
      maxLength: config.embeddingMaxLength,
      batchSize: config.embeddingBatchSize,
      threads: config.embeddingThreads,
      maxChars: config.embeddingChunkChars,
      overlap: config.embeddingOverlap,
      provider: config.embeddingProvider,
    },
    reranker: {
      enabled: config.rerankerEnabled,
      modelDir: config.rerankerModel,
      maxLength: config.rerankerMaxLength,
      candidates: config.rerankCandidates,
      batchSize: config.rerankerBatchSize,
      rrfWeight: config.rerankRrfWeight,
      supportingWindows: config.supportingEvidenceWindows,
      supportingScope: config.supportingEvidenceScope,
    },
    modelIdleMs: config.modelIdleMs,
  });
  const browser = new KnowledgeBrowser({ workspaceRoot, knowledge, ingest });
  const quality = new QualityService({ workspaceRoot, knowledge, ingest });
  ingest.quality = quality;
  browser.quality = quality;
  quality.browser = browser;
  // The browser heartbeat controls the idle deadline for embedding/reranker.
  // MinerU is a plugin-owned child process started only by beginImport and
  // stopped by endExtraction/finishImport; initialize marks it unloaded.
  if (typeof ctx.effect === 'function') {
    ctx.effect(() => {
      void ingest.modelRuntime.initialize();
      return () => ingest.modelRuntime.dispose();
    }, 'workspace-library: local model lifecycles');
  }
  // `apply` can run before the optional webServer is published during a cold
  // DSH start. Look it up once with ctx.get and the routes are lost forever:
  // the client renders, but /api/workspace-library/* returns 404 until the
  // plugin is manually reloaded. Let Cordis inject webServer when it becomes
  // available (and re-run if the service is replaced), keeping tools usable
  // in contexts without an HTTP server.
  const attachBrowserRoutes = (scope) => {
    scope.effect(() => registerKnowledgeBrowser(scope.webServer, browser, scope.logger ?? ctx.logger), 'workspace-library: browser routes');
  };
  if (typeof ctx.inject === 'function') {
    ctx.inject(['webServer'], attachBrowserRoutes);
  } else {
    // Compatibility for lightweight test/embedding contexts predating
    // ctx.inject which already provide an eager webServer.
    const webServer = typeof ctx.get === 'function' ? ctx.get('webServer') : undefined;
    if (webServer && typeof webServer.register === 'function' && typeof ctx.effect === 'function') {
      ctx.effect(() => registerKnowledgeBrowser(webServer, browser, ctx.logger), 'workspace-library: browser routes');
    }
  }

  // Host-global layer: visible to every preset and every session. The profile's
  // skill-filesystem already points at the same directory; this provider is a
  // fallback so the workspace skills remain visible even without that override.
  ctx.skills.registerProvider((control) => {
    providerControl = control;
    return createWorkspaceSkillProvider(skills);
  });

  ctx.systemPrompt.section({
    name: 'workspace-library:paths',
    order: 850,
    interpolate: false,
    text: guidance(skillsRoot, knowledgeRoot),
  });

  ctx.tools.register(createWorkspaceSkillTool(skills));
  ctx.tools.register(createWorkspaceKnowledgeTool(knowledge, ingest.embedding));
  ctx.tools.register(createWorkspaceIngestTool(ingest));
}
