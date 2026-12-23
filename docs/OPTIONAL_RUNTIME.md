# 可选本地 AI 运行时

本文说明如何启用本插件的可选本地 OCR、嵌入和重排。它们是**可选项**，不是 `npm install` 的依赖，也**没有打进 npm 包**。

## 1. 基础能力与完整能力的差别

安装发布包后无需安装任何 Python/模型，就可以使用：

- `workspace_skill` 管理工作区技能；
- `workspace_knowledge` 管理已有 Markdown 知识库；
- 原生知识库浏览器（浏览、筛选、摘要、详情、打开已有原文、新增/移动/删除知识库文档）；
- 知识库浏览器的本地关键词筛选，以及显式 `mode: "lexical"` 的 Markdown/文本关键词检索（不调用模型）；
- 已有的嵌入索引与已装好的模型仍可用于语义/混合检索；缺少对应运行时或索引时，新文档的嵌入和语义/重排不可用，混合请求会明确提示实际降级结果。

下列能力需要额外安装运行时和模型：

1. **文档导入/抽取**：需要 Python 以及 `.pydeps` 里的 PyMuPDF 等包；否则 `workspace_ingest.convert` 的新文件抽取不可用。
2. **OCR**：需要独立的 MinerU 本地运行环境；没有时扫描件可能抽取失败或没有可用文本。MinerU 只在导入抽取阶段启动，结束后回收。
3. **NVIDIA Nemotron 语义嵌入**：需要 PyTorch/Transformers 虚拟环境和模型权重；用于建索引、语义检索，以及混合检索的向量召回。
4. **Qwen3-Reranker 重排**：需要上述 PyTorch 环境以及 reranker 权重；混合/语义检索默认重排，可配置关闭。
5. **旧 Qwen ONNX 语义嵌入**：需要 ONNX Runtime（CPU 或 DirectML）和 Qwen3-Embedding-0.6B-ONNX 模型目录。

## 2. 可选资产放在哪里

以下 `<plugin>` 指插件安装目录，或你想运行完整能力的本地源码目录。发布包不包含这些文件，且 npm/pnpm 更新时可能替换安装目录，因此升级前请保留自己的可选运行时备份或按下面的路径重新准备。

```text
<plugin>/
├─ .pydeps/                         # CPU Python 抽取 + 旧 Qwen ONNX worker
├─ .pydeps-dml/                     # 可选，Windows DirectML GPU 运行时（独立，不覆盖 .pydeps）
├─ .venv-nemotron/                  # 可选，PyTorch/Transformers/NVIDIA/reranker（CUDA 构建）
└─ models/
   ├─ Nemotron-3-Embed-1B-BF16/     # 默认嵌入，2048 维
   ├─ Qwen3-Reranker-0.6B/          # 默认重排
   └─ Qwen3-Embedding-0.6B-ONNX/    # 可选旧版嵌入
```

OCR 运行时单独放在工作区：

```text
<root>/mineru-ocr/                  # 默认位置
├─ .venv/Scripts/mineru-kit.exe     # 插件会探测的本地入口
└─ models/                          # MinerU 本地模型
```

可以用环境变量 `DSH_WORKSPACE_MINERU_DIR` 指向另一个本地 MinerU 目录；也可以将该目录整体放在 `<root>` 之外，但不要把模型放进 Markdown 的 `knowledge` 集合。

> `.pydeps*`、默认 `models` 和 `.venv-nemotron` 在代码中相对**插件目录**定位，不能通过配置键移走；OCR 目录相对工作区或用环境变量。若你不希望这些大文件位于 DSH 的插件安装目录内，请使用完整本地副本/便携目录来运行插件，并把 DSH 的 bundle 来源指向该副本。

## 3. Python 解释器如何选择

Python 顺序大致为：

1. 插件配置的 `python` 字段；
2. 环境变量 `DSH_WORKSPACE_PYTHON`；
3. DSH 自带运行时的 Python（存在时，例如 `<DSH_HOME>/dsh-runtimes/dsh-primary-runtime/dependencies/python/python.exe`）。

Nemotron、reranker 使用 `DSH_WORKSPACE_TORCH_PYTHON` 或默认 `<plugin>/.venv-nemotron/Scripts/python.exe`。`embeddingBackend` 为 `nemotron` 时请在 PyTorch 虚拟环境中准备所需 CUDA 构建；该功能在带 CUDA 的 Windows 上验证。若机器没有合适 GPU/显存，可继续用浏览器关键词筛选或显式 `mode: "lexical"`，或配置 `embeddingBackend: qwen` 走较小的 ONNX 后端（需另装可选依赖）。

## 4. 安装 CPU 抽取环境（`.pydeps`）

先准备 Python 3.12 和 pip。以下命令只是依赖安装示例，不包含发布包以外的任何东西，也不会自动下载模型：

```powershell
$plugin = "<你的插件源码或安装目录>"
& <python.exe> -m pip install --target "$plugin\.pydeps" -r "$plugin\requirements.txt"
```

`requirements.txt` 固定了撰写时验证过的版本：PyMuPDF、CPU ONNX Runtime、tokenizers、numpy。**PyMuPDF 是 AGPL-3.0/商业双许可**；重新分发或商业用途请先核对项目的许可证义务，见 [THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md)。若只想使用 Word/Markdown/文本能力，也仍需要其它抽取依赖；不安装则可继续用已有的 Markdown 知识库和浏览器。

验证：启动 DSH 后调用 `workspace_ingest status`，确认 extraction/Python 可用且没有导入失败项；用一篇文本型 PDF 做 `convert` 试导入，再 `workspace_knowledge search` 确认内容存在。

## 5. 可选旧 Qwen ONNX / DirectML 嵌入

如需 CPU：

```powershell
& <python.exe> -m pip install --target "$plugin\.pydeps" -r "$plugin\requirements.txt"
```

如需 Windows DirectML GPU，把 DirectML 依赖装到**单独的**目录，切勿覆盖 CPU 版本：

```powershell
& <python.exe> -m pip install --target "$plugin\.pydeps-dml" -r "$plugin\requirements-dml.txt"
```

配置 `embeddingBackend: "qwen"` 可切换到旧版 Qwen3-Embedding-0.6B-ONNX。`embeddingProvider: "auto"` 默认在 `.pydeps-dml` 存在时用 DirectML，否则用 CPU；也可显式 `cpu` 或 `dml`。CPU/DirectML 的向量生成目录分别由后端和 provider 保护，不能混用同一份索引。模型目录放在 `<plugin>/models/Qwen3-Embedding-0.6B-ONNX`（或用 `embeddingModel` 指向别处）。

## 6. 可选 Nemotron 嵌入与 Qwen3 重排

默认后端是 `nemotron`：

- 嵌入：`Nemotron-3-Embed-1B-BF16`，2048 维，最大 2048 tokens。
- 重排：`Qwen3-Reranker-0.6B`，默认对被融合检索的前 20 个候选重排，候选数范围 2–50。
- 默认聊天检索：`workspace_knowledge search` 与 `workspace_ingest search` 默认共用双语混合引擎（`mode: "hybrid"`、`limit: 20`、复排开启）；`mode: "lexical"` 是明确的本地降级入口。浏览器默认仍为关键词筛选，只有用户主动提交语义/混合检索时才会经过模型。
- 查询扩展：本地只读词表为中英文查询补充对应语言的领域术语，不调用在线翻译，不扩大到用户所选筛选范围之外；它是轻量初版，未覆盖词汇会保持原查询。
- 语言均衡：在复排之前尽量从真实候选中兼顾中英文，输出仍按相关性排序，不保证每条查询严格对半；响应中的 `language_balance` 如实记录候选/结果语言计数。

准备 PyTorch 虚拟环境（在 `<plugin>/.venv-nemotron` 或任意环境并用 `DSH_WORKSPACE_TORCH_PYTHON` 指向其 Python）：

```powershell
$plugin = "<你的插件源码或安装目录>"
& <python.exe> -m venv "$plugin\.venv-nemotron"
& "$plugin\.venv-nemotron\Scripts\python.exe" -m pip install -r "$plugin\requirements-nemotron.txt"
```

`requirements-nemotron.txt` 使用撰写时的 CUDA 12.6 / Python 3.12 版本固定组合。若你的 GPU 驱动、CUDA 或 Python 版本不同，请使用该环境官方兼容的 PyTorch 构建；不要在不清楚兼容性的情况下混装 `.pydeps` 与 `.venv-nemotron`。模型权重需从上游合法下载后放到 `<plugin>/models/Nemotron-3-Embed-1B-BF16` 与 `<plugin>/models/Qwen3-Reranker-0.6B`。权重很大，不在 npm 包、Git 仓库或发布 tarball 中。`DSH_WORKSPACE_EMBEDDING_MODEL`、`DSH_WORKSPACE_RERANKER_MODEL` 可分别覆盖模型目录；`rerankerEnabled: false` 可关闭重排。

首次为集合建立或更新语义索引时，调用 `workspace_ingest.embed`（指定 `collection`，也可指定相对 `path`）。嵌入按内容增量计算；有大量新文档时可能需要较长时间和明显磁盘空间。没有可用嵌入模型时不要误报为成功；关键词搜索、已有知识库管理和浏览器仍可工作。

### 按需加载与回收

- 只有实际的语义/混合检索、索引嵌入或重排才会触发对应模型；查看浏览器、关键词筛选不加载模型。
- 为避免每次查询冷启动，插件在当前本机生命周期内使用常驻的 Nemotron 嵌入和 Qwen3 重排 worker。离开知识库或没有活动请求超过空闲阈值后回收；默认 **300000 ms**，可由 `DSH_WORKSPACE_MODEL_IDLE_MS` 或配置 `modelIdleMs` 覆盖（下限 10000 ms）。
- 浏览器「新增知识」及插件导入流程会先停止重排 worker、利用嵌入 worker 为新增内容增量建索引；MinerU 仅负责抽取阶段。聊天工具直接调用检索服务时也会按需预热，不要求浏览器处于打开状态。
- 状态灯和 `workspace_ingest status` 反映真实运行时状态；无可用模型或索引时请勿把混合降级结果当作正常语义结果。复排可设 `rerankerEnabled: false`；向量/重排批大小等见插件配置与源码默认值。

## 7. 可选 MinerU OCR

仅对扫描/低文本层 PDF 使用。需要一个独立本地 MinerU 运行时，其入口位于 `<root>/mineru-ocr/.venv/Scripts/mineru-kit.exe`，并带有 `models` 目录；或设置 `DSH_WORKSPACE_MINERU_DIR` 指向同等结构。可按 MinerU 的上游文档准备，但本发布包不安装、不捆绑 MinerU、不提供云端 OCR。

默认流程是先用 PyMuPDF 读取 PDF 文本层；文本不足时才尝试 MinerU。需要强制 OCR 时在调用 `workspace_ingest.convert` 时传 `ocr: true`。如果运行时不可用或识别失败，错误会记录在 `workspace_ingest status` 的 issues/问题清单里，不会假装导入成功。

**已知问题与已修复：** MinerU 可能输出大量内嵌 data-URI 图片（`![...](data:image/...)`）。1.6.2 起在截断前清除这些图片数据并替换为简短标记，避免正文在 1.5M 字符上限之前被 base64 膨胀挤掉。若你用自定义 OCR worker，请保留该处理；普通 PDF 文本层不走这一分支。

## 8. 运行时环境变量速查

| 变量 | 作用 |
| --- | --- |
| `DSH_WORKSPACE_PYTHON` | 覆盖普通 Python 抽取/旧后端解释器 |
| `DSH_WORKSPACE_EMBEDDING_BACKEND` | `nemotron`（默认）或 `qwen` |
| `DSH_WORKSPACE_EMBEDDING_MODEL` | 嵌入模型目录或标识优先级请参考源码 |
| `DSH_WORKSPACE_TORCH_PYTHON` | 指向 PyTorch 虚拟环境的 `python.exe` |
| `DSH_WORKSPACE_RERANKER_MODEL` | reranker 模型目录 |
| `DSH_WORKSPACE_MINERU_DIR` | MinerU 运行时目录 |
| `DSH_WORKSPACE_MODEL_IDLE_MS` | 嵌入/重排常驻 worker 空闲回收毫秒数（默认 300000，最小 10000） |

修改环境变量后请重启/重载 DSH 和插件。配置优先级以源码为准：`index.js` 把插件配置传给 `IngestService`，`IngestService` 再读取上述环境变量。工作区根目录 `root` 目前只从插件配置读取，没有对应的根目录环境变量。

## 9. 快速验收命令流

1. `workspace_ingest status`：确认各项能力、运行目录和 issues。
2. 导入一篇文本型 PDF 到测试集合：`workspace_ingest convert { source, collection }`。
3. `workspace_knowledge read`/`search`：确认生成的 Markdown 与默认双语混合检索；也可用 `mode: "lexical"` 验证不依赖模型的基础检索。
4. 语义后端已备好时：`workspace_ingest embed { collection }`，再 `workspace_ingest search { query, mode: "hybrid" }`；核对 `query_expansion`、`language_balance` 与用时。
5. 扫描件：用 `ocr: true` 对一份已经备份的测试文件重试，确认 `status` 的 issues 为空且正文完整。
6. DSH 知识库侧栏：确认浏览器显示相应集合与卡片，类型/语义/混合筛选可用；运行状态与 `status` 一致，并在离开后确认按空闲阈值回收 worker。

若疑难未解，请从 `workspace_ingest status` 获取 issues；不要用删除整个知识库来“修复”可选运行时问题。
