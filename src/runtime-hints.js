/**
 * Read-only explanations for optional local dependencies.
 *
 * These hints turn the low-level availability fields returned by
 * workspace_ingest.status into three plain-language answers: why a capability
 * is unavailable, what still works, and what the user can do next. They never
 * probe the machine, modify state or pretend a fallback is a full recovery.
 */

function text(value, fallback = '未配置') {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : fallback;
}

/**
 * @param {object} status a workspace_ingest status result (or a synthetic
 *   object with the same optional fields)
 * @returns {{schema:string, ok:boolean, summary:string, issues:Array<object>}}
 */
export function runtimeHints(status = {}) {
  const embedding = status?.embedding ?? {};
  const reranker = embedding.reranker ?? {};
  const ocr = status?.ocr ?? {};
  const issues = [];

  if (embedding.python_available === false) {
    issues.push({
      id: 'local-python-missing',
      component: '本地抽取 Python',
      reason: '未找到可用的本地抽取 Python 运行环境。',
      impact: '本地文档抽取、向量嵌入与重排暂不可用；已有 Markdown 的浏览、技能管理，以及已经建好索引上的本地关键词检索仍可用。',
      next_step: '检查工作区 .venv-nemotron 是否存在且完整，或在插件配置中用 python 指向可用的解释器；只浏览和关键词检索可以先不处理。',
    });
  }

  if (embedding.model_available === false) {
    issues.push({
      id: 'embedding-model-missing',
      component: '本地嵌入模型',
      reason: `模型文件不可用（配置路径：${text(embedding.model_dir)}）。`,
      impact: '语义检索不可用；混合检索会按实际返回标注降级为关键词检索。新文档仍可抽取为 Markdown，但不会自动获得向量索引。',
      next_step: '按 README 的「本地可选模型」准备 Nemotron 模型，或在插件配置中用 embeddingModel 指向已有模型目录；准备好后调用 workspace_ingest 的 action=embed。',
    });
  } else if (embedding.model_available === true) {
    const ready = embedding.ready === true;
    if (!ready) {
      issues.push({
        id: 'vector-index-not-ready',
        component: '向量索引',
        reason: `当前索引记录 ${Number(embedding.documents ?? 0)} 篇 / ${Number(embedding.chunks ?? 0)} 块，尚未就绪（ready=${String(Boolean(embedding.ready))}）。`,
        impact: '语义检索尚不能正常使用，混合检索可能按实际返回降级；已有 Markdown 和关键词检索不受影响。',
        next_step: '对目标 collection 调用 workspace_ingest 的 action=embed；随后用 action=status 查看 embedding.ready 是否变为 true。',
      });
    }
  }

  if (reranker.enabled === true && reranker.available !== true) {
    issues.push({
      id: 'reranker-missing',
      component: '重排模型 Qwen3-Reranker-0.6B',
      reason: `已启用重排，但模型或运行环境不可用（配置路径：${text(reranker.model_dir)}）。`,
      impact: '检索仍可返回关键词与向量候选，但不会获得 Qwen3 重排；实际降级或禁用原因以检索结果的 warning 与所用 mode 为准。',
      next_step: '按 README 准备重排模型，或在插件配置中用 rerankerModel 指向已有目录；不需要重排时也可把 rerankerEnabled 设为 false，本地关键词检索始终可用。',
    });
  }

  if (ocr.available !== true) {
    issues.push({
      id: 'ocr-missing',
      component: '本地 OCR（MinerU）',
      reason: `扫描 PDF 的 OCR 运行环境不可用（配置目录：${text(ocr.directory)}）。`,
      impact: '有文字层的 PDF、Office、HTML、CSV/TSV、TXT 与 Markdown 仍可导入；无文字层的扫描 PDF 会进入失败清单，不会伪造正文。',
      next_step: '准备工作区的 mineru-ocr 运行环境；先处理其他格式或有文字层的文件，扫描件等环境就绪后再重新 convert。',
    });
  }

  const unresolved = Array.isArray(status?.issues) ? status.issues : [];
  if (unresolved.length > 0) {
    issues.push({
      id: 'ingest-issues',
      component: '导入失败 / 冲突清单',
      reason: `未解决事项 ${unresolved.length} 项。`,
      impact: '相关文件未完成导入或等待冲突确认；已经写入的文档不受影响，也不会用自动结果覆盖手工修改。',
      next_step: '查看 status 输出的「最近问题」，按原因修正源文件、编码、权限或 OCR 环境后重试 convert；手改冲突需要显式 overwrite 才会覆盖。',
    });
  }

  return {
    schema: 'workspace-runtime-guidance-v1',
    ok: issues.length === 0,
    summary: issues.length === 0
      ? '本地可选依赖与导入状态没有需要处理的告警；仍请以各组件可用字段为准。'
      : `发现 ${issues.length} 项运行提示；每项都说明原因、仍可用的能力与下一步。`,
    issues,
    notes: [
      '可用性只反映本次 status 探测时的状态；模型加载失败、显存不足或运行中退出仍以实际查询返回为准。',
      '工作区根目录、模型目录、OCR 目录、Python 与端口等可通过插件配置或独立检索脚本参数覆盖，默认值不是写死的唯一位置。',
    ],
  };
}
