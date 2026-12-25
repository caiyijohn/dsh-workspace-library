# 工作区技能与知识库 · dsh-workspace-library

一个面向 **DeepSeek Harness（DSH）** 的本地优先插件：把全局技能、Markdown 知识库、文献导入和本地检索放在可配置的工作区中，并提供原生知识库浏览器。

> 最新公开正式发布：**v2.4.0（2026-12-25）**。这是用户明确批准「将当前版本打包成 2.4.0 并发布」后发布的 MINOR 正式版，汇总 v2.3.1 之后两批已交付的本地候选：**v2.3.2** 为未分类文献加入保守的本地自动归类（关键词 + 既有本地文档向量双信号；人工优先、低置信留建议、可撤销）并完成三项分类界面修正；**v2.3.3** 补齐可信作答提示（`evidence_checks` 与 `cite_check.trust_checks` 新规则）、`workspace_ingest status` 运行引导与离线 `scripts/delivery-check.mjs`。此前 v2.3.1 修复 Windows 文件选择器编码与文件列表为空的问题；v2.3.0 汇总后台自动导入、本地四字段书目信息与人工确认、文献分类覆盖层与人工管理等 2.1.0 之后的改进，详见下方说明与 [CHANGELOG](CHANGELOG.md)。
>
> `2.3.2`、`2.3.3` 是保留的未单独发布历史候选版本号，其内容均已并入 `2.4.0` 正式版；旧提交、旧包与旧证据保留不覆盖。升级到 2.4.0 不需要重新导入文献、重新训练模型或重建向量索引。
> 可选模型、Python 环境和用户知识库**不包含**在发布包中。本版本通过 GitHub 公开分享，尚未发布到 npm registry 或 DSH 插件市场索引。

## 它能做什么

- **工作区技能库**：`workspace_skill` 让所有会话浏览、校验、新建、修改和删除 `<root>/DSHSkills/skills/<name>/SKILL.md`。
- **文件/文件夹选择器乱码与文件列表为空修复（v2.3.1）**：Windows 自带的 PowerShell 5.1 对无 BOM UTF-8 脚本按系统代码页解码，曾使「新增知识」点「选择文件…」后对话框上方标题/说明/筛选标签乱码，并把 `pick-sources.ps1` 的筛选器分隔符吃掉、类型失效、目标文件夹中看不到可导入文件。现在 `scripts/pick-sources.ps1` 以 UTF-8 BOM 保存（正文与类型不变），PowerShell 5.1 实测解析 0 错误且 WinForms 接受四段筛选器：`支持的文献`（pdf/docx/pptx/xlsx/xlsm/html/htm/csv/tsv/txt/md）与 `所有文件`（`*.*`）。该脚本每次点选都会由新进程读取，所以修复对当前运行中的 DSH 会话即时生效，无需重启；`src/source-picker.js` 另外把 PowerShell 5.1 原生 stderr（GBK）正确解码，失败提示不再乱码（只影响错误路径，需重载才采用新 JS）。没有改变选择结果、起始目录、取消行为或导入流程，没有写用户文件或知识库。
- **工作区知识库**：`workspace_knowledge` 管理 `<root>/DSHKnowledge/knowledge/<collection>/*.md`，支持跨会话检索、阅读和保存新知识。
- **本地文献导入**：`workspace_ingest` 在本机把 PDF、Word、PowerPoint、Excel、HTML、CSV/TSV、TXT、Markdown 转为 Markdown；源文件只读，支持增量、冲突保护、去重和问题清单。
- **原生知识库浏览器**：侧栏「知识库」提供集合、分类、格式与全文筛选、卡片/列表视图、摘要、详情和打开原始文件。「新增知识」支持选文件或整个文件夹；详情「管理」可移动或确认删除知识库副本。
- **检索词高亮与匹配徽标（v2.1.0）**：关键词搜索以及已提交的语义/混合结果会在标题、摘要中高亮真实字面查询词；保留 `LS-DYNA`、`C++`、`Al/PTFE`、`3.5` 等符号/数字，中文按词与短语、不逐字、不点亮停用词。纯语义召回不伪造高亮。结果标为「词面命中」或「语义召回」，说明字面命中只是文字定位、语义召回只是候选，不是证据充分或事实成立的证明。页首显示取自安装包的插件版本号（当前正式版为 `v2.4.0`），展开证据时可看到“检索筛查只定位原文、不是语义蕴含或事实证明”的常驻提示。
- **冷启动自动加载修复（v2.0.1，已纳入 v2.3.0）**：浏览器路由不再在插件 `apply` 时用 `ctx.get('webServer')` 抢跑注册，而是通过 `ctx.inject(['webServer'], ...)` 等 WebServer 服务就绪后注册，并在服务被替换时重注册。修复了 DSH 客户端每次冷启动后知识库界面显示 404、必须手动禁用再启用插件才恢复的问题；工具和能力不依赖 HTTP 服务器的部分仍独立可用。
- **后台自动导入（v2.2.0，已纳入 v2.3.0 正式版）**：「新增知识」的选择阶段仍使用普通对话框；选好文件/文件夹和目标集合后点「开始后台处理」，任务被后端接受即自动关闭弹窗并释放页面，不再用全屏遮罩或锁滚动占住 DSH。非模态任务胶囊固定在右下角，可展开查看阶段、当前文件、新增/更新/重复/未变化/冲突/失败数量、OCR/嵌入错误及问题条目，也可收起继续搜索、筛选、打开详情或切到其他主页面；任务在后端继续。完成后仅就地刷新目录数据，保留当前搜索词、集合、领域、格式、排序与卡片/列表视图，不取消正在查看的语义/混合结果；只有点「查看新增」才切回关键词、清空筛选并定位到该集合按最近更新排序。任务状态通过同源的 `GET /import-current` 在页面重挂载时接回；轮询断线显示重试中，恢复后继续，状态确已丢失时明确提示无法确认结果、不会自动重试。一次只处理一个任务，处理中再次提交返回 409 并接上现有任务。部分失败、冲突、OCR 预加载或嵌入索引更新失败、`finishImport` 收尾失败、目录自动刷新失败都会留在可重试/可关闭的提示中，不自动标为已读、不改变“文件已写入”的事实。**边界**：后台执行依赖 DSH 与插件进程保持运行；退出 DSH 后任务不会继续，重启时旧任务按状态丢失提示，不会自动重跑。活动源码热重载曾见新弹窗文案与后台任务状态；本次 2.3.0 发布前用户已确认真实界面测试 2.2.4 未发现问题。仍未完成干净安装或冷启动自动验收，不把自动化或局部界面观察当作逐项实机验收。
- **本地书目信息与人工确认（v2.2.1–2.2.2，已纳入 v2.3.0 正式版）**：纯本地规则器读取已有 PDF 前三页的文本与版面，为题名、作者、年份、DOI 给出候选；**来源/期刊字段不在交付范围**，不调用任何模型 API，也不使用文件名、旧卡片题名、Markdown 或 PDF 元数据作抽取依据。新导入的根目录/未分类文献自动采用通过的题名；已有人工分类目录保留原显示值，把四字段结果作为详情建议供核对采用。卡片、列表与详情展示已采用/人工确认的作者、年份、DOI；检索可用作者、年份、DOI 及题名变体。详情「书目信息（卡片显示值）」可编辑四字段并「保存并确认修改」，也可撤销当前页人工修改、查看规则读取的原页片段/页码/边界框依据。人工确认优先，自动建议可撤回；独立覆盖层保存在 `DSHKnowledge/.workspace-library/bibliographic-metadata.json`（测试或手动配置的工作区根目录下同名状态目录），不改原 PDF、Markdown、导入清单、证据快照或向量索引。低置信、文本层乱码、疑似摘要长句、作者名单像单位/地名集合时留空待核；在印稿（ARTICLE IN PRESS）不猜出版年。自动识别失败不阻塞导入或刷新，状态条可重试；识别完成且没有待处理或失败时，页顶不保留常驻提示条，结果直接体现在卡片、列表和详情中。**边界**：仅对带文字层的 PDF 做了小样本验证（12 篇开发诊断 + 10 篇随机留出，留出四字段题名/作者/DOI 全对、年份 9 对 + 1 正确留空，但盲标为独立 AI 读图后经人工复核纠正两处笔误，不是人工金标）；真实工作区 777 篇有本机 PDF 的文献完成识别，其中旧 721 篇人工目录只给建议、未自动覆盖显示字段；覆盖率不等于准确率，旧 PDF 仍有文字层缺字、化学式下标丢失、作者分隔误读等风险，无真实扫描/OCR 对照实绩。完整细节与已知限制见 [CHANGELOG](CHANGELOG.md) 与验收证据。
- **文献分类覆盖层与人工管理（v2.2.4，已随 v2.3.0 正式发布）**：在保留原 11 个策划目录（作为「旧目录」回退来源）的基础上，新增独立覆盖层 `DSHKnowledge/.workspace-library/literature-classifications.json` 和界面「分类管理」。可新建自定义分类、改名（保留已有归类，旧目录自动归类继续生效）、删除并归档（合并到另一个有效分类或移入「未分类」）；详情可为单篇文献人工应用分类、改回未分类或撤销人工修改。重名、空名、过长、斜杠、保留名与 `NN_` 目录前缀的冲突会被拒绝；删除分类只归档定义，不删文献。人工指定优先于旧目录；卡片、列表、详情、本地关键词筛选及语义/混合搜索结果统一显示和筛选同一有效分类。**本批只交付人工管理与可回退覆盖层，不启用自动归类**，不调用付费 API；不移动或重命名原始 PDF、不移动/重写 Markdown、不改向量索引，只写覆盖层与派生缓存。迁移真实工作区前先备份旧缓存，再从旧目录一次性生成 11 个旧目录分类（0 条人工分配，813 篇目录归类，63 篇未分类）；重建后共 2,507 篇文档、876 篇文献。自动化与真实数据迁移之外，用户发布前已确认在真实界面测试 2.2.4 未发现问题；阿澈未独立逐步点击验收。
- **未分类文献的保守自动归类（v2.3.2 历史候选引入，已并入 v2.4.0 正式版）**：只处理当前有效分类为「未分类」或「自动采用」的文献；同时读取作者关键词与**既有**本地文档向量，两路各自给出首类。只有两路首选类别一致、关键词差距 ≥ 0.45 且内容向量置信度 ≥ 0.93，才把该分类记为自动采用；其余保留未分类，一致但未达门槛或只有一路可用时保留最高候选为详情建议等待人工确认，无可用信号不建议。旧目录分类、人工归类与迁移回退不由自动结果覆盖；人工可改归其他分类、改回未分类或撤销人工修改，人工选择优先且不会被自动队列重新覆盖。只写 `literature-classifications.json` 的 `auto` 记录与派生缓存，不改 PDF/Markdown，不重训、不改写向量索引，不调用付费 API。新导入在嵌入完成后自动运行；既有未分类文献在打开知识库时后台每批 32 篇处理，失败保留已成功批次且不阻断浏览/导入，显式重试不受 60 秒后台冷却限制。规则版本 `local-auto-0.1`，关键词模型 `keyword-rules-1.0`、内容模型 `content-v1.0/dropmeta`。自动判断只在训练时的 11 个旧目录类别内进行，人工新建的自定义分类不会被自动归入；归档或不存在的类别结果不生效。详见 [CHANGELOG](CHANGELOG.md) 与 [MIGRATION-2.3](docs/MIGRATION-2.3.md)。**边界**：这是本地自动分类第一版；阈值/规则在同一批本地研究数据上比较后选定，测试折参与候选比较，不是独立盲测或上线准确率承诺，真实自动采用的 29 篇未经逐篇人工金标。
- **可信作答提示补全（v2.3.3 历史候选引入，已并入 v2.4.0 正式版）**：`workspace_knowledge search`、`workspace_ingest search` 与 `cite_check` 都会返回 `evidence_checks`（作答前的证据包提示）：从与问题词面较匹配的返回证据句子中抽取同单位数值，列出不同来源之间的差异与各自片段；不比较百分比或不同物理量，不判断哪一方正确，差异可能来自材料、温度、厚度或指标口径不同。`cite_check.trust_checks` 新增弱词面重合引用、越界引用编号、条件/范围词不一致或缺失、回答未并列作答前已提示的跨证据数值差异（回答同时写出两侧数值只消除“未并列”提示，差异本身仍保留），以及无引用显式弃答但存在高词面重合证据时提示可能漏读。任一规则触发时 `status` 为 `manual_review_required`。**边界**：全部是词面/数值/条件词启发式，可能误报或漏报，不证明事实、不解析条件语义、也不代裁判冲突；命中时需人工核对原文条件或如实说明缺项，规则未触发也不等于事实已核实。
- **运行提示与交付自检（v2.3.3 历史候选引入，已并入 v2.4.0 正式版）**：`workspace_ingest status` 新增 `runtime_guidance`（`schema: workspace-runtime-guidance-v1`）：本地 Python、嵌入模型、向量索引、重排模型或 OCR 不可用/未就绪，或已有导入问题时，逐项给出原因、影响、仍可用的能力和下一步；`workspace_ingest` 文本输出同样列出。它只描述 `status` 报告的事实，不启动模型、不改文件、不把缺失能力伪装成正常。新增离线脚本 `scripts/delivery-check.mjs`，按 `pack-manifest.json` 核对 release 镜像或解包目录及 `.tgz` 的大小/清单/SHA-256、必需文件、禁止随包项与 JS 语法，并可用 `--run-tests` 运行五套回归、输出 JSON 报告；不检查真实知识库、不下载模型、不访问网络。
- **后台任务胶囊箭头方向修复（v2.2.3，已纳入 v2.3.0 正式版）**：右下角后台任务胶囊收起时箭头朝上（提示可向上展开任务卡片），展开时箭头朝下（提示可向下收起）；点击展开/收起、`aria-expanded`、任务轮询与导入行为均未改。仅调整该箭头旋转方向与对应 UI 测试，没有改识别规则、覆盖层、缓存、原件或索引。
- **导入文献的领域归属（v2.2.0，已纳入 v2.3.0 正式版）**：v2.2.0 当次交付没有自动归类；「文献」领域仍由 `文献/<二级目录>/` 决定。直接放在 `文献/` 根目录或未知子目录的导入文档统一显示为「未分类」，不再用论文文件名冒充领域；原有 11 个策划分类及其计数保持不变。根目录/未知目录论文仍会进入检索和向量索引；v2.4.0 起可通过保守自动归类建议或人工分类管理归入领域，也可把文件放入对应分类目录，但不能把未分类误称为自动识别成功。
- **证据版本可信度与负数容差（v2.1.1 修复，已并入 v2.3.0 正式版）**：证据与实际展示摘要统一从当前原文取得；检索/混合降级/语义命中均附可重建的 `chunk_source` 与（复用索引块时）切块 provenance。`verifyEvidenceSnapshot` 按声明规则重建并核对块序号、行区间、正文与摘要，不再拿旧块配新哈希，也不把来源哈希匹配但从旧块读出的孤本/损坏快照判为未变；不确定版本返回 `unverifiable`，显式声明规则但证据已变返回 `evidence_changed`，旧版无规则字段的快照按历史默认规则只读兼容。数值冲突筛查先判区间重叠，再按声明区间最大绝对量级对称扩展两端 2%：同值负数和跨零边界不再误报，异号与超容差仍报告。仍为启发式提示，不替代原文核对。
- **迁移无需重建数据**：2.3.x 的覆盖层/自动归类字段均为向后兼容的附加字段，2.3.3 的提示只作只读附加字段；没有索引、Markdown、缓存、配置或证据 schema 的破坏性变化，升级到 2.4.0 不需要重新导入或重建；新增 overview `version` 为只读附加字段，旧端可忽略，新前端在旧端缺字段时不猜测版本号。细节见 [2.0.0 迁移说明（历史）](docs/MIGRATION-2.0.md)，以及 [2.3.0 迁移与行为说明](docs/MIGRATION-2.3.md)。
- **从徽标直接筛选**：点击卡片或列表中的分类标签、集合徽标，查看全部同标签或同集合文档；不误触发详情或原文打开。
- **多种检索入口**：浏览器支持本地关键词、真实语义与混合检索；聊天工具默认共用中英双语的混合检索栈，并根据索引状态如实提示结果或降级。
- **可点击本地引用**：`workspace_knowledge search` 与 `workspace_ingest search` 的每个命中直接附带 `点击定位原文` 的 DSH 本地 Markdown 链接（带 `#L行号`），在回答中复制它即可点击并在 DSH 右侧预览原文；裸 `[n]` 不会自动变成链接。
- **引用核验与索引诊断**：`cite_check` 把回答里的数字引用重新映射到当前检索证据并显示关键词覆盖、语义相似度和越界编号；`diagnose` 只读检查向量索引一致性、陈旧或未索引文档、索引缺失与重复文本块。
- **v1.19.0-rc.2 质量守卫（启发式，不是事实裁决）**：`cite_check.trust_checks` 复算同一句中可明确解析的“前值→后值，增大/降低百分比”，并提示同单位的跨来源数字差异。命中后必须人工核对：算术错误写明原文数值和正确复算或源文不自洽；来源差异并列归属；证据不足时说明缺项、请求限定或弃答，不得编造。规则可能误报或漏报，不能代替原文与条件核查。
- **可校验证据快照（v1.18.0）**：检索引擎的有效命中附 `evidence`（`schema: "workspace-evidence-v1"`），保存稳定文档 ID、相对路径、原文与片段 SHA-256、块序号、起止行号及完整片段文本。核验可区分原件未变、文档改名或移动、原文已更新、证据片段已变、已删除和无效快照；不会拿当前正文悄悄替换旧证据。DSH 聊天工具仍返回摘要和可点击引用，完整证据对象供浏览器核验面板和独立本地接口使用。
- **相邻上下文（v1.18.0）**：在保留主命中 `evidence` 不变的前提下，附同文档相邻的前后片段 `evidence_context`，每片都是独立可校验的快照。只追加结果上下文，不改变检索排序、分数、知识文档或向量索引。
- **可选只读本地检索 MVP（v1.18.0）**：`scripts/standalone-search.mjs` 复用现有知识库与检索栈，只为本地客户端提供显式启动的只读接口，不是默认常驻服务，不提供写入或 LLM 问答。
- **可选本地 AI**：MinerU 扫描 PDF OCR、Nemotron 嵌入和 Qwen3 复排；旧的 Qwen3-Embedding ONNX/DirectML 栈仍可切换。未准备可选运行时，技能、知识管理、导入、关键词检索和浏览器仍可使用。

## 平台与兼容性

| 项目 | 要求 |
| --- | --- |
| 操作系统 | Windows 10/11（`os: ["win32"]`）；原生文件选择、OCR 和本地运行时依赖 Windows |
| DSH | `engines.dsh: ^0.3.0-rc.4`；2.1.0 在 `0.3.0-rc.5` 重载验收。2.4.0 发布前，活动源码、release 镜像与最终解包 tarball 各自复测：核心 **46/46**、真实 `client.js` 状态机 UI **11/11**、分类覆盖层 **3/3**、自动归类 **4/4**、可选 ingest **8/8 且 0 skipped**；release 镜像与解包 tarball 另通过离线交付自检各 **26 项检查、0 失败**；独立合成守卫对照 14 例：2.3.3 基线 **14/14**、2.3.2 解包基线 **8/14**（确定性守卫，不是答案准确率）。2.4.0 发布前用户已确认 2.3.2 的三项界面修正并批准将 2.3.3 直接升为 2.4.0 发布；2.3.0 发布前用户已确认真实界面测试 2.2.4 未发现问题。阿澈未独立在真实 DSH 页面逐项鼠标验收原生文件选择器、分类管理、书目编辑器、任务箭头外观、自动归类交互或 2.3.3 提示文案/运行指引外观，也未完成干净安装/冷启动验收 |
| Node.js | 核心 JS 不依赖 npm 运行时包；开发验证使用 Node 24 |
| 可选 Python | 仅完整文档抽取、嵌入、重排、OCR 需要；模型和依赖需单独准备 |

若 DSH 升级到不满足此范围的新版本，请先确认兼容性再升级。

## 安装与首次配置

公开安装请从 [GitHub Releases](https://github.com/caiyijohn/dsh-workspace-library/releases/tag/v2.4.0) 下载 `dsh-workspace-library-2.4.0.tgz`。这是 2026-12-25 发布的 MINOR 正式版，汇总 v2.3.1 之后的保守自动归类、分类界面修正与可信作答提示/运行引导；在已安装 DSH 的终端中安装时可将 `web` 换成你自己的 profile：

```powershell
# 方式一：直接安装 GitHub 源码（跟随默认分支）
dsh plugin --profile web add github:caiyijohn/dsh-workspace-library

# 方式二：安装下载好的 Release 包，路径按实际位置替换
dsh plugin --profile web add D:\Downloads\dsh-workspace-library-2.4.0.tgz
```

插件市场索引不是 DSH 内置功能，因此目前不能在官方发现页直接搜索安装；`npm` 上也可能尚无同名包。

安装后请在插件配置中显式提供专用且可写的工作区根目录：

```yaml
- id: workspace-library
  name: dsh-workspace-library
  config:
    root: D:\MyWorkspace
```

未配置 `root` 时会兼容性回退到插件目录相邻位置，不适合发布后的全局安装，也不建议用来保存个人知识库。

启用后会自动建立：

```text
<root>/
├─ DSHSkills/
│  └─ skills/<技能名>/SKILL.md
└─ DSHKnowledge/
   ├─ knowledge/                 # Markdown 知识库，按集合分目录
   └─ .workspace-library/        # 清单、占位/导入状态、向量索引和浏览器偏好
```

可选模型权重、Python 依赖与 OCR 运行时放在插件目录或 `<root>/mineru-ocr`，不要放进 `knowledge`。详见 [docs/OPTIONAL_RUNTIME.md](docs/OPTIONAL_RUNTIME.md)。

## 工具参考

### `workspace_skill`

| action | 用途 |
| --- | --- |
| `list` / `status` | 列出、搜索或查看技能库状态 |
| `read` / `validate` | 读取技能全文 / 校验格式 |
| `create` / `update` | 新建或修改技能 |
| `delete` | 显式 `confirm: true` 后删除整个技能 |

技能也保存在普通 Markdown 目录中，可用文件工具编辑；修改后由 DSH 的 `skill` 工具加载执行。

### `workspace_knowledge`

- `status`、`collections`、`documents` 浏览知识库。
- `search` **默认 hybrid**（与浏览器语义/混合检索共用引擎）：本地双语扩展、BM25 + Nemotron 向量 RRF 融合、Qwen3 复排，默认 `limit=20`、`rerank=true`、`rerank_candidates=50`，结果最多 30 篇。可选 `mode: "semantic"`、`rerank: false`、`rerank_candidates`（2–50）、`collection`；显式 **`mode: "lexical"`** 才是不加载模型的本地关键词检索，可用 `context_chars`（≤800）调整片段。
- `read` 按相对 `path` 读取上下文；`create`、`update`、`append` 写入当前工作区；`delete` 需要 `confirm: true`，只删除知识库副本。
- `cite_check` 对已写好的回答执行同一检索并解析 `[n]`、`[n,m]`、`[n-m]`（忽略代码块和行内代码），把每条陈述映射到检索证据并给出关键词覆盖、语义相似度、`strong_overlap` / `partial_overlap` / `weak_or_unsupported` 或 `citation_out_of_range`。这是可复核的启发式筛查，**不是事实核验或蕴含证明**，仍须打开原文核对。它也接受带数字标签的本地 Markdown 文件链接（指向工作区绝对路径并带 `#L12` 行号），因此可以直接核验按推荐格式写成的回答。
- `diagnose` 只读检查当前索引：向量维度与类型、文件偏移、清单/SHA-256 陈旧或未索引文档、缺失向量、孤儿块及完全重复文本块，不重建、不修复、不删除索引或知识文档。

模型不可用或索引缺失时，混合/语义检索会按实际结果与 warning 说明降级，不把关键词回退伪装成正常语义结果。`query_expansion` 与 `language_balance` 返回实际扩展词和候选语言计数。引用结果时直接复制每条证据给出的 Markdown 链接（数字标签 + 绝对路径 + `#L行号`），不要只写裸 `[n]`；不要把不同检索批次的编号混用。

`cite_check` 的阈值是保守的经验规则：例如只共享“活性破片”等主题词并不能支持具体工艺断言。弱重合只表示证据不足，不等于原陈述为假；越界编号表示本次证据集里没有对应来源。回答经编辑或重新检索后，编号可能指向不同证据，应再次核验。

### `workspace_ingest`

| action | 关键参数 | 用途 |
| --- | --- | --- |
| `status` | — | 导入/嵌入状态、失败或冲突项、可选模型与 OCR 是否可用 |
| `convert` | `source`（文件或目录绝对路径）、`collection` | 本地抽取为 Markdown；`force`、`overwrite`、`ocr`、`limit` 可选 |
| `embed` | `collection` 或 `path`、`limit`（默认 500，最大 5000）、`force` | 为知识库文档增量建立或更新 Nemotron 向量索引 |
| `search` | `query`、`mode=hybrid/semantic/lexical` | 与 `workspace_knowledge search` 共用检索引擎；默认 hybrid、20 篇、双语扩展、语言均衡与 Qwen3 复排；`rerank`、`rerank_candidates`、`limit` 可选 |

`convert` 只读取原始文献，不调用云模型。相同来源/内容默认跳过；若目标 Markdown 被手动修改，默认保护用户内容，除非明确 `overwrite: true`。PDF 先读文本层，提取不足 20 字符时回退本地 MinerU OCR；`ocr: true` 可强制所有 PDF 走 OCR。`.caj` 仍不是支持的转换输入格式。

浏览器「新增知识」使用同一导入服务。网页不能直接选择任意主机路径；文件选择由主机端 Windows PowerShell/WinForms 对话框完成。

## 原生知识库浏览器

侧栏「知识库」打开主区域面板，使用 DSH 已有鉴权的 Web 服务，不另起端口：

- 顶部显示真实的嵌入、重排与 OCR 状态灯。绿色为运行中，红色为故障或不可用，灰色为未加载，黄色为加载/检测中，橙色仅表示主动停用；悬停查看原因、模型、维度和索引明细。状态文字在无障碍标签和浮层中提供。
- 搜索框支持「关键词 / 语义 / 混合」三态。**默认关键词**，输入即时在本地过滤，不调用模型；选择语义或混合后需按回车或点击搜索才发请求。检索范围为当前集合、领域、格式与排序，最多返回 20 篇；显示真实命中片段、实际返回篇数、用时及语言均衡/双语标注。加载中可取消旧请求，空范围或降级会给出提示。
- 结果可在 **卡片 / 列表** 间切换，偏好保存在工作区状态目录；工具栏历史卡片/列表和全部筛选仍可用。默认隐藏容量统计，点击「知识详情」展开、再次点击收起。
- 点击卡片或列表的标题、正文及其他非操作区一律打开详情（聚焦后按 Enter 也一样）；**双击标题不再打开原文，也不会吞掉首次单击或刚打开的详情**。原文入口是明确的箭头按钮——列表每行右侧、卡片右下角——以及详情中的「打开原始文件」；箭头只对有来源映射的原件显示，支持键盘焦点和打开中的禁用态，点击时不冒泡触发详情。没有可用来源时不会伪装可用。
- 「新增知识」选择文件（可多选）或文件夹、目标已有/新集合；提交被接受后弹窗自动关闭，任务在后台继续并显示在可收起的右下角任务胶囊中，逐项汇报扫描、导入、重复、冲突、失败、嵌入与收尾状态；完成后自动刷新当前目录、缓存与计数，但**不重置**用户正在用的搜索与筛选。只有点击「查看新增」才定位新增内容；部分失败等警告保留到用户关闭。切页或刷新后在同一次 DSH 运行中重新接回当前任务；网络中断显示重试中，状态丢失则明确提示不会自动重试。退出 DSH 不会让后台任务继续运行。
- 「管理」可把当前文档移动到另一个集合并同步清单、目录和索引，或确认删除知识库副本；不会删除原始文献，也不覆盖已有目标文件。
- 浏览器缓存构建优先使用每篇文献自己的来源根；普通浏览和检索不改 Markdown、原文或向量索引。

### 语义与混合检索细节

- **向量模型**：`Nemotron-3-Embed-1B-BF16`，2048 维，最长 2048 tokens，CUDA/BF16；查询与文档分别加 `query:` / `passage:` 前缀，用余弦相似度召回。
- **混合召回**：BM25 与向量候选经 Reciprocal Rank Fusion 合并。**重排**：`Qwen3-Reranker-0.6B` 处理候选，返回排序、logit、概率与截断标记；默认候选 50（2–50），可关闭。
- **中英双语扩展**：内置只读领域词表为中文问题补充英文术语式、为英文问题补充中文术语式；不调用在线翻译，不扩大用户选择的集合、领域或格式。
- **语言均衡**：在复排前对可用候选按语言均衡取样，复排输出仍按相关性排序；不是硬性保证每条查询 50/50。属于无需训练的轻量初版，未收录的词汇保持原查询。
- **按需常驻**：打开知识库或发起真实的语义/混合查询时按需加载嵌入与重排 worker；普通关键词浏览不调用模型。离开知识库后默认空闲 300000 ms 回收（`DSH_WORKSPACE_MODEL_IDLE_MS` 或配置 `modelIdleMs`，最小 10000 ms）。聊天工具直接调用时可独立按需预热。MinerU 只在导入抽取阶段启动，抽取结束后立即回收，不与整个嵌入/重排流程同时常驻。
- **向量索引**：默认在 `DSHKnowledge/.workspace-library/embedding-nemotron/`，只使用源哈希仍匹配且成功嵌入的文档。旧的 `embeddingBackend: "qwen"` 栈（`embedding/`、1024 维 ONNX）保持可用，二者不会混用。嵌入或复排失败不会写入半批向量或伪造分数。

### 可选：本地只读检索 MVP（v1.18.0）

这是面向本地检索客户端的最小 HTTP 接口，不是默认启动的服务，也不需要另建知识库或第二套索引：

```powershell
node scripts\standalone-search.mjs --port 0
```

- 默认仅绑定 `127.0.0.1` 的随机端口；`--port` 或 `DSH_LIBRARY_PORT` 可指定端口（`0` 表示随机）。`DSH_LIBRARY_WORKSPACE` / `DSH_LIBRARY_KNOWLEDGE` 可指定工作区或知识库目录。
- `GET /health`：只读状态、索引可用性和模型实际状态。OCR 不在该 MVP 中启用。
- `POST /v1/search`：JSON `{ "query": "...", "mode": "hybrid", "limit": 5 }`；`mode` 可为 `hybrid`（默认）、`semantic`、`lexical`，`limit` 为 1–20。响应包含结果证据与相邻上下文、实际模式、降级标识、warning 和耗时。
- `POST /v1/evidence/verify`：JSON `{ "evidence": { ... } }`，只读返回 `unchanged`、`moved`、`updated`、`evidence_changed`、`removed`、`unverifiable` 或 `invalid` 及可用定位。`unverifiable` 表示切块规则未知/非法、来源声明无法确认或旧快照无法按历史默认规则重建，不等同于未变。
- `POST /v1/shutdown`、Ctrl+C 或普通终止信号：关闭监听端口、回收常驻模型并退出。
- 没有向量索引时，语义查询会说明降级；混合查询可返回明确标注 `lexical-fallback` 的关键词结果，不伪装成正常语义检索。服务无写入、导入、重排模型管理或跨设备访问端点。

## 配置参考

| 配置键 | 作用 |
| --- | --- |
| `root` | 工作区根目录，强烈建议显式设置 |
| `python` | 可选 Python 解释器；也可用 `DSH_WORKSPACE_PYTHON` |
| `embeddingBackend` | `nemotron`（默认）或 `qwen`（旧 ONNX 栈） |
| `embeddingModel` / `embeddingModelId` | 覆盖嵌入模型目录 / 模型标识 |
| `embeddingMaxLength`、`embeddingBatchSize`、`embeddingThreads`、`embeddingChunkChars`、`embeddingOverlap`、`embeddingProvider` | 嵌入长度、批大小、线程、分块和旧后端 CPU/DirectML provider |
| `rerankerEnabled`、`rerankerModel`、`rerankerMaxLength`、`rerankCandidates`、`rerankerBatchSize` | 重排开关、模型、长度、候选数（2–50）和批大小 |
| `modelIdleMs` | 常驻嵌入/重排空闲回收毫秒数，默认 300000，最小 10000 |

环境变量：`DSH_WORKSPACE_PYTHON`、`DSH_WORKSPACE_TORCH_PYTHON`、`DSH_WORKSPACE_EMBEDDING_BACKEND`、`DSH_WORKSPACE_EMBEDDING_MODEL`、`DSH_WORKSPACE_RERANKER_MODEL`、`DSH_WORKSPACE_MINERU_DIR`、`DSH_WORKSPACE_MODEL_IDLE_MS`。更完整的准备与排错见 [docs/OPTIONAL_RUNTIME.md](docs/OPTIONAL_RUNTIME.md)。

可选资产路径：`.pydeps`、`.pydeps-dml`、`.venv-nemotron`、`models` 位于插件目录；OCR 默认位于 `<root>/mineru-ocr`。发布包不包含这些文件。更新或卸载插件前请备份模型/环境和独立的知识库。

## 工作流示例

1. **保存生成的笔记**：通过 `workspace_knowledge.create` 存入 `<root>/DSHKnowledge/knowledge`，不写到 C 盘用户目录；技能由 `workspace_skill` 保存到 `<root>/DSHSkills/skills`。
2. **导入文献**：在浏览器「新增知识」选择文件或文件夹，或让代理调用 `workspace_ingest.convert`。确认 `status` 无意外失败项后，为新增 Markdown 调用 `embed`。浏览器负责展示；导入不会伪造 OCR 或向量成功。
3. **普通提问**：直接调用 `workspace_knowledge.search`（或备用 `workspace_ingest.search`），默认返回最多 20 篇真实双语混合检索结果与可核验路径；需要精确快速查词时显式 `mode: "lexical"`。浏览器用户仍可默认关键词筛选，或主动选择语义/混合。
4. **整理**：点分类/集合徽标直达筛选；在详情「管理」移动或删除副本；需要新增文档时直接由浏览器或工具保存到工作区。

## 数据、隐私与限制

- 本地优先：无遥测、无云端 OCR/嵌入/重排；查询、Markdown、清单、缓存和向量保存在本机工作区/插件状态目录，不随发布包分发。
- 独立只读 MVP 仅显式启动，默认绑定 `127.0.0.1` 随机端口，无写入或模型下载端点；它是本机工具，不应把端口转发到不可信网络。启用后同一系统上能访问该回环端口的进程可执行只读检索或请求退出。
- 不修改或删除原始文献；移动/删除仅影响工作区知识库副本，删除需要显式确认。
- 仅支持 Windows。需要可选 Python、CUDA/GPU 或 DirectML 的能力在环境缺失时不可用或明确降级；纯关键词与已有 Markdown 仍可用。
- 模型权重、Python 运行时、MinerU、发布包内不包含的依赖以及知识库数据不随包发布；请从上游合法获取并自行核对许可。PyMuPDF 为 AGPL/商业双许可，详见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
- 新索引依赖真实模型与索引质量；双语词表覆盖有限，对普通查询不保证语言比例或相关性。已验证 GitHub 上的源码/发布包与隔离 tarball 测试；没有发布到 npm registry 或 DSH 插件市场索引，也未在自动化的全新机器上做安装验收。

## 测试与打包

开发环境安装 Node 后：

```text
npm test
npm run test:ui
npm run test:classification
npm run test:auto-classification
npm run test:ingest
```

测试在系统临时目录中创建自己的知识和数据根，不接触运行中的个人知识库。`test:ingest` 需要可用的 Python 抽取环境，并可通过 `DSH_WORKSPACE_PYTHON` 指定；缺少可选模型时相应用例会如实跳过。交付候选还可用离线脚本核对包：对解包目录运行 `node scripts/delivery-check.mjs --root <package-dir> --version 2.4.0 --manifest <pack-manifest.json> --tarball <tgz> --expected-files 59`；加 `--run-tests` 会依次运行上述五套回归，`--report <file>` 写出 JSON 报告。该脚本只做本地静态与哈希检查，不替代真实 DSH 窗口验收。维护者发布检查表、tarball 清单与验收规范见 [docs/PUBLISHING.md](docs/PUBLISHING.md)。

核心回归包含证据快照、哈希版本校验、相邻上下文、独立只读服务的输入边界、可信作答提示/条件与弃答启发式及运行状态提示；`test:ui` 以真实客户端源码、轻量 React 挂载器和真实 `KnowledgeBrowser` 验证后台导入生命周期与恢复，不驱动真实鼠标或原生文件选择器。独立服务还可用隔离工作区手工验证；其真实检索会按需加载本地模型，不需要常驻 DSH。

## 许可证与文档

- 项目原创代码与文档：[MIT](LICENSE)
- 第三方依赖与可选模型：[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)
- 变更记录：[CHANGELOG.md](CHANGELOG.md)
- 安全模型与报告方式：[SECURITY.md](SECURITY.md)
- 可选运行时：[docs/OPTIONAL_RUNTIME.md](docs/OPTIONAL_RUNTIME.md)
- 2.3.x–2.4.0 迁移与行为说明：[docs/MIGRATION-2.3.md](docs/MIGRATION-2.3.md)
- 发布检查表：[docs/PUBLISHING.md](docs/PUBLISHING.md)

> 以下为各批次历史验收记录；2.0.1–2.2.4 条目中的“本地候选/未发布”是当时状态，其内容现已并入 2.3.0 正式版；2.3.2、2.3.3 条目中的“本地候选/尚未发布”也是当时状态，其内容现已并入 2.4.0 正式版（2.3.2 与 2.3.3 不单独公开发布，旧提交/包/证据保留）。

**v1.19.0-rc.2 弃答/无引用质量守卫（2026-12-24，Asia/Shanghai）：** `cite_check` 在 `citations_found=0` 时不再简单等同于“未触发规则”：显式证据不足、无法确认或请求补充限定的弃答句记录 `abstention_detected=true` 且不误报；看似确定的完全无引用断言会 `manual_review_required`，警告“cite_check 未审查任何陈述”。这只是措辞启发式，不证明答案正确、弃答必要或事实蕴含。独立 54 用例复跑 47 通过、7 边界、0 疑似缺陷；`test/run.mjs` **31 passed / 0 failed**。未推送、未打标签、未正式发布。

**v2.0.1 本地发布候选验收记录（2026-12-24，Asia/Shanghai）：** client.js 新增真实查询词字面高亮（React 文本节点与 <mark>，不使用 dangerouslySetInnerHTML）、远程结果的「词面命中 / 语义召回」徽标及说明、证据区常驻筛查提示，并在 eyebrow 显示来自安装包 overview 的版本号 v2.0.1。src/knowledge-browser.js 的 overview 只读新增 version；没有改动文档、缓存、证据 schema、索引或检索排序。node --check client.js 及 node test/run.mjs **31 passed / 0 failed**。活动插件禁用→启用重载后 UIA 实测页面版本徽章为 v2.0.1，关键词「活性破片」筛选出30篇并以列表显示，详情可打开并用 UIA Invoke.Invoke 关闭。CUA 截屏返回 WINDOW_CHANGED，GDI 截屏未取得 DSH 候选页面；像素级高亮外观、鼠标走查与发布包仍未验收，因此当前状态是本地候选而非正式版。发布包 `dsh-workspace-library-2.0.1.tgz` 已构建并做隔离解包验证（203,887 bytes；SHA-256 `8E37DD554B607FCC19D18BB927EACF39FA436BF776E777FD7296E4B66124294E`；解包核心31项、可选8项全部通过）。是否公开发布由用户决定。
**v2.0.1 冷启动自动加载修复（2026-12-24，Asia/Shanghai）：** DSH 重启后打开「知识库」显示「知识库暂时无法加载 / 请求失败（HTTP 404）」；插件状态已是 active、页面能渲染，但 `/api/workspace-library/*` 路由未注册。根因是 `index.js` 在 `apply` 时仅调用一次 `ctx.get('webServer')`，冷启动中插件早于可选的 WebServer 服务发布时拿到 `undefined` 后永久跳过；在插件管理里禁用/启用时 WebServer 已就绪，所以能恢复。现改为 `ctx.inject(['webServer'], scope => scope.effect(() => registerKnowledgeBrowser(scope.webServer, browser, scope.logger ?? ctx.logger)))`，服务就绪后注册、被替换时重注册；工具等非 HTTP 能力独立启动。新增延迟注入回归（模拟 apply 时 webServer 尚未到达、之后注入，验证 overview/runtime/search/document 等路由和 disposer）。活动源码与发布镜像 `node --check index.js` 通过、`test/run.mjs` 31/31；解包 tarball 核心31/31、`run-ingest.mjs` 8/8。本地热重载后重新打开知识库已恢复（2,437 篇、无404；热重载 UI 版本受已缓存模块影响仍显示 v2.0.0，真正冷启动后应显示 v2.0.1，待下一次完整重启确认）。新候选 tarball 已构建并解包验收（大小与 SHA-256 见发布仓库 _evidence/candidate-v2.0.1/validation.md）；2.0.0 tgz 已由本候选取代。未公开推送/打标签/发布。
**v2.0.2 嵌入/重排模型启动修复（2026-12-24，Asia/Shanghai）：** 重启后知识库 UI 先报嵌入模型加载失败。现场 UIA 错误为 `嵌入模型进程已退出（code=1）：... FileNotFoundError: [Errno 2] No usable temporary directory found in [%TEMP%, ..., 不可写的 profile 工作目录]`；模型文件本身完整、`workspace_ingest status` 报告可用。复现发现从 DSH 启动的 Python 模型解释器写继承的 `%TEMP%` 得到 `PermissionError: [Errno 13] Permission denied`，`tempfile.gettempdir()` 只能回退到工作目录/不可写的 profile cwd，最终无可用临时目录。修复：新增 `src/worker-env.js` 的 `pythonWorkerEnv(stateDir, extra, base)`，自动创建并强制设置 `TEMP`/`TMP`/`TMPDIR` 到工作区状态目录下的 `DSHKnowledge/.workspace-library/tmp/python-workers`；`src/model-runtime.js` 的嵌入/重排常驻 worker 与 `src/ingest-service.js` 的 `runWorker` 一次性 worker 全部改用该 helper。真实热重载后 UIA 显示嵌入模型「运行中 · 已加载常驻 · torch-cuda-bf16 · 2,437 篇 / 78,871 块」、重排模型「运行中 · 已加载常驻 · 候选前 50 条 · 最长 4,096 tokens」，GPU 使用约 6.5 GiB；真实 `workspace_knowledge search` semantic 查询（limit 1, rerank false）成功返回 1 篇、参与语义计算 78,871 块、用时 2,110 ms。核心回归（活动/发布镜像/解包 tarball）各 **32 passed / 0 failed**；ingest 各 **8 passed / 0 failed / 0 skipped**。新候选 `dsh-workspace-library-2.0.2.tgz` 已构建（哈希见 `_evidence/candidate-v2.0.2/validation.md`），2.0.1 tgz 已由本候选取代；未公开推送/标签/发布。完整冷启动（含 v2.0.1 的自动路由修复）仍需下次重启确认。
**v2.1.0 正式发布（2026-12-24，Asia/Shanghai）：** 用户检查确认本地候选后批准打包为 2.1.0 并发布到 GitHub。此正式版汇总自 1.18.0 公开基线以来的全部可用改进：搜索结果标题/摘要字面高亮与「词面命中 / 语义召回」说明、证据区启发式筛查边界提示与包版本徽章、`cite_check` 算术复算/跨来源数值冲突/数字与极性警告聚合/显式弃答与行内引用覆盖、冷启动通过 `ctx.inject(['webServer'], ...)` 延迟注册知识库路由、嵌入/重排 Python worker 使用工作区私有 `TEMP/TMP/TMPDIR`。发布前验证：活动与发布源码及解包 tarball 的核心回归均为 **32 passed / 0 failed**，可选 ingest 为 **8 passed / 0 failed / 0 skipped**；真实语义检索、MinerU 图像 PDF 强制 OCR 与插件自有 API 服务启动/回收均通过。发布物为 `dsh-workspace-library-2.1.0.tgz`（GitHub Release 附件，哈希见 Release 页面与本地 `_evidence/candidate-v2.1.0/validation.md`）。先前 `1.19.0-rc.*` 与 `2.0.0`–`2.0.2` 本地候选不单独公开发布，其内容全部纳入本版。
**v2.1.1 首轮评审修复候选（2026-12-24，Asia/Shanghai，仅本地未发布）：** 按 v2.1.0 的首轮独立评审，只修复第（一）项证据版本可信度与第（四）项负数/跨零容差；第（二）项分块参数与索引证据范围、第（三）项结构边缘解析仍留待讨论，本次没有改检索排序、分块阈值、向量索引、知识正文或发布授权。新增统一 `src/chunking.js`；`evidence` 按当前原文重建并带切块 provenance，验证按声明规则复核，不匹配明确返 `unverifiable`/`evidence_changed`，旧快照只读兼容；`numericEvidenceConflicts` 按声明区间最大绝对量级对称扩展容差，修复同值负数误报且保留异号/超容差冲突提示。活动与解包候选核心 **34 passed / 0 failed**、可选 ingest **8 passed / 0 failed / 0 skipped**；独立修复前后对照、最终大小/SHA-256 与本地 commit 见 `_evidence/candidate-v2.1.1/validation.md`。未公开推送、打标签或发布；最新公开版仍为 2.1.0。

**v2.2.0 后台自动导入与领域显示修复本地功能候选（2026-12-24，Asia/Shanghai，仅本地候选未发布）：** 在并入未单独发布的 2.1.1 修复之上，「新增知识」改为非阻塞后台任务：提交被接受即关弹窗，抽取/写入/可选嵌入/目录刷新在后端继续；右下角可收起任务胶囊显示进度、当前文件、各项数量与警告/错误。`KnowledgeBrowser` 统一管理任务和轮询；`GET /import-current` 供切页/刷新后接回；轮询断线重试，`404`/状态丢失明确提示 `interrupted` 且不自动重跑；并发 `409` 接上既有任务，提交超时保留弹窗重试。完成后原位刷新目录、保留搜索/筛选/排序/视图与当前远程结果，只有点「查看新增」才清筛选并定位；部分失败、冲突、OCR/嵌入/收尾/刷新异常保留提示，可重试；完成后的自动刷新期间禁用关闭，避免丢失结果提示。活动源码已验证核心 **38 passed / 0 failed**、UI **4 passed / 0 failed**、ingest **8 passed / 0 failed / 0 skipped**；release 镜像与解包 tarball 复测、大小/SHA-256、commit 见 `_evidence/candidate-v2.2.0/validation.md`。菜菜随后从真实界面导入「安安文献」目录：60 个来源中新增 56 篇、重复 3 篇、1 个源 PDF 无法打开；新文档均入库并已建入向量索引。阿澈仅初检热重载后的新弹窗文案/提交前禁用态；自动化工具的原生文件选择器进程提前退出，未由阿澈逐步观察关闭时延、后台进度、切页恢复或刷新，也未做干净安装/冷启动验收。用户导入后出现大量伪领域标签，已修复缓存生成：`文献/` 根目录或未知子目录归「未分类」，不再把文件名认作领域；真实缓存 2500 篇、83,081 块，11 个策划分类均保留，56 篇归未分类，索引无缺失。未推送、未打标签、未发布；公开 Release 仍为 v2.1.0，退出 DSH 后任务不会继续。

**v2.2.1 本地书目识别与人工确认候选（2026-12-24，Asia/Shanghai，仅本地候选未发布）：** 在 2.2.0 之上为题名、作者、年份、DOI 新增纯本地规则识别和独立可编辑覆盖层；来源字段不在交付范围，不调用付费 API，不改原 PDF、Markdown、证据或向量索引。新导入未分类文献自动采用接受的题名；已有人工目录保留原展示值，四字段建议在详情供核对采用。人工值优先、可撤销，卡片/列表/详情/关键词与远程搜索统一显示。规则器最终版本 `local-rules-0.3`：随机留出 10 篇四字段题名/作者/DOI 全对、年份 9 对 + 1 在印稿正确留空，旧题名修复 5/5；盲标为独立 AI 读图，经阿澈看图复核纠正 P29/P06 两处盲标笔误，非人工金标。真实工作区识别 777 篇有本机 PDF 的文献（59.3 秒 + 缓存重建约 7 分钟）：56 篇未分类自动采用、显示题名变化 31 篇全部属未分类；721 篇人工目录仅建议、不自动覆盖显示；覆盖层 777 条、审计无 `source` 泄漏或显示不一致，92 篇无本机 PDF 来源不参与。活动源码、release 镜像与解包 tarball 的核心 **40 passed / 0 failed**、真实 client 状态机 UI **7 passed / 0 failed**、可选 ingest **8 passed / 0 failed / 0 skipped**；大小/SHA-256/本地 commit 见 `_evidence/candidate-v2.2.1/validation.md`。已知边界：没有真实扫描/OCR 对照实绩；旧 PDF 可能文字层缺字、化学式下标丢失或作者间隔误读；未在真实 DSH 页面逐步鼠标验收编辑器，也未做干净安装或冷启动验收。候选未 push、未打标签、未发布；公开版本仍为 v2.1.0。

**v2.2.2 移除书目识别完成态常驻提示条（2026-12-24，Asia/Shanghai，仅本地候选未发布）：** 仅调整 `client.js` 的页顶状态条显示条件与对应 UI 测试：识别完成且 `pending=0`、无错误时不再渲染 `.wl-metabanner`，原先“本地书目信息已覆盖 N 篇文献；识别有误可在文献详情中核对、修正或撤销。”的常驻成功文案已从界面移除。运行中的进度、待处理/开始识别、失败/重试仍保留；没有改规则器、覆盖层、API、真实缓存或原始文件。活动源码、release 镜像与解包 tarball 核心 **40 passed / 0 failed**、真实 client 状态机 UI **7 passed / 0 failed**、可选 ingest **8 passed / 0 failed / 0 skipped**；UI 测试验证运行中可见、轮询完成后消失、查询词保留，以及失败提示/重试成功后同样消失。详见 `_evidence/candidate-v2.2.2/validation.md`。未推送、未打标签、未发布；公开版本仍为 v2.1.0。阿澈未做真实浏览器逐步视觉验收，不把自动化测试当作真实界面验收。

**v2.2.4 文献分类覆盖层与人工管理本地功能候选（2026-12-24，Asia/Shanghai，仅本地候选未发布）：** 在 2.2.3 之上新增独立分类覆盖层和管理界面。分类定义与人工分配保存于 `DSHKnowledge/.workspace-library/literature-classifications.json`；原 11 个策划目录保留为旧目录来源，首次写入时 materialize 为 legacy 分类。支持新建自定义分类、改名、删除并归档（同次操作可合并到其它有效分类或移入未分类）、单篇文献人工应用分类/改回未分类/撤销人工修改；人工指定优先，旧目录只作回退。卡片、列表、详情、关键词过滤与语义/混合搜索和计数使用同一有效分类。删除仅归档分类定义，不删文献；不移动或改名原文/Markdown，不改向量索引，只写覆盖层与派生缓存。真实迁移先备份旧缓存，生成 11 个旧目录分类、0 条人工分配、813 篇目录归类与 63 篇未分类，重建缓存后总量 2,507 篇（文献 876 篇、4 个集合），原目录计数保持不变。活动源码、release 镜像与解包 tarball 复测核心 **40 passed / 0 failed**、真实 client 状态机 UI **8 passed / 0 failed**、分类覆盖层 **3 passed / 0 failed**、可选 ingest **8 passed / 0 failed / 0 skipped**；大小/SHA-256/本地 commit 见 `_evidence/candidate-v2.2.4/validation.md`。**本批不启用自动归类、未调用付费 API；未在真实浏览器逐项鼠标验收分类管理、未做干净安装/冷启动验收。** 未推送、未打标签、未发布；公开版本仍为 v2.1.0。

**v2.3.0 正式发布（2026-12-24，Asia/Shanghai）：** 用户实测本地 2.2.4 后确认“暂时没发现问题”，明确批准升级为 2.3.0 并发布到 GitHub。本正式版汇总 2.1.0 之后全部已交付改进：非阻塞后台导入与领域归属修复（2.2.0，含并入的 2.1.1 修复）、本地四字段书目信息与人工确认（2.2.1–2.2.2）、任务胶囊箭头方向修复（2.2.3）、文献分类覆盖层与人工分类管理（2.2.4）。发布前活动源码、release 镜像与解包 tarball 各自复测核心 **40/40**、真实 client 状态机 UI **8/8**、分类覆盖层 **3/3**、可选 ingest **8/8 且 0 skipped**；真实工作区保持 2,507 篇文档（876 篇文献：813 旧目录 + 63 未分类），书目覆盖层 777 条、分类覆盖层 11 个旧目录分类，原 PDF/Markdown/向量索引未变。自动归类不在此版；小样本书目规则、无 OCR 对照、未独立逐项目视验收等边界见 [CHANGELOG](CHANGELOG.md) 与 [2.3.0 迁移说明](docs/MIGRATION-2.3.md)。发布物与哈希见 [v2.3.0 Release](https://github.com/caiyijohn/dsh-workspace-library/releases/tag/v2.3.0) 和本机 `_evidence/candidate-v2.3.0/validation.md`。

**v2.3.1 正式发布（2026-12-24，Asia/Shanghai）：** 用户报告「新增知识」点「选择文件…」时原生对话框标题/说明/筛选标签乱码、目标文件夹看不到文件后，在 2.3.0 上完成修复，并明确要求「打包成 2.3.1 并发布到 GitHub」。根因是 Windows PowerShell 5.1 把无 BOM 的 UTF-8 `scripts/pick-sources.ps1` 按系统代码页（本机 GBK）解码，决定性的 `|` 分隔符被多字节字符吞掉。脚本改为 UTF-8 BOM（1640 bytes，正文与类型不变），PowerShell 5.1 解析 0 错误、标题/说明/中文 Filter 精确、四个筛选段有效；目标文献文件夹中匹配文件 60 个。`src/source-picker.js` 新增 `decodePickerStderr` 正确解码 PowerShell 5.1 的 GBK 错误输出，失败提示不再乱码（仅错误路径）；`test/run.mjs` 增加 BOM、中文 Filter 与 GBK stderr 回归（核心 40→42）。主修复对当前运行中的 DSH 会话即时生效、无需重启；JS 错误显示需重载。活动源码复测核心 **42/42**、真实 client UI **8/8**、分类 **3/3**、真实 Python worker ingest **8/8 且 0 skipped**；release 镜像与最终解包 tarball 同套复测全过。产物 `dist/dsh-workspace-library-2.3.1.tgz`（53 文件；大小与 SHA-256 见 [v2.3.1 Release](https://github.com/caiyijohn/dsh-workspace-library/releases/tag/v2.3.1) 与本机 `_evidence/release-v2.3.1/validation.md`）。**验证边界**：用 PowerShell 5.1 + WinForms 复现修复前乱码/无效 Filter，并验证修复后的字节、解析、Filter 与枚举；未完成修复后真实窗口的逐步鼠标/截图目视验收，未做干净安装/冷启动。本版仅改文件选择器编码与错误提示，不改知识库、覆盖层、缓存、向量索引或原始文件。

**v2.3.2 未分类自动归类本地功能候选（2026-12-25，Asia/Shanghai，历史候选；已并入 v2.4.0 正式版）：** 在 v2.3.1 正式版之上新增本地保守自动归类。关键词规则 `keyword-rules-1.0` 与内容模型 `content-v1.0/dropmeta` 分别读取作者关键词与既有本地文档向量；仅当两路首选类别一致、关键词领先差距 ≥ 0.45 且内容置信度 ≥ 0.93 时自动采用，其余保留未分类并以一致首选（或唯一可用一路首选）作建议，无可用信号不建议。只写 `literature-classifications.json` 的 `auto` 记录与派生缓存；旧目录、人工分配与迁移回退优先，人工可确认、改归、改回未分类或恢复自动决定。新导入嵌入完成后自动运行；既有未分类文献打开知识库后后台每批 32 篇处理，失败保留已成功批次、不阻断导入/浏览，显式重试绕过 60 秒后台冷却。规则/API/迁移与回退见 CHANGELOG、MIGRATION-2.3；未修改 PDF、Markdown、导入清单、证据快照或向量索引，不调用付费 API。

- **真实数据**：2026-12-25 工作区共 2,525 篇文档、894 篇文献；813 篇旧目录、1 篇人工、自动采用 29 篇、保留未分类 51 篇（其中 22 篇有建议、18 篇仅弱候选、11 篇无关键词）。自动采用分布：05 活性材料与含能结构 25、04 穿甲与侵彻 2、03 聚能装药与 EFP 1、11 材料动态力学与工程测试 1。覆盖层写入 80 条自动结果，原始 PDF/Markdown/向量索引未改。
- **模型验证边界**：冻结按作品分组 653 篇训练 / 161 篇测试；训练 OOF 自动采用 166/653、测试折自动采用 41/161，两组自动部分均未发现错分。**测试折参与规则/阈值比较，非预注册独立盲测，不能当作上线真实准确率**；真实自动采用 29 篇也未做逐篇人工金标。两路信号均来自同一批旧目录人工分类，存在分布偏差与类别不均衡；自动归类只在原有 11 个训练类别内判断，用户新建自定义分类不会被自动归入，归档类别结果不生效。
- **用户实测后的界面修正（2026-12-25）**：用户实际测试后未报功能阻塞，指出三处分类界面细节：文献详情下拉框过窄、分类标题显示不全；应用/撤销按钮比下拉框高；自动采用标为“待核对”却缺少直观的核对确认按钮。已在 `client.js` 加宽详情下拉框（同排共享宽度、不设 190px 上限），将应用/撤销按钮与下拉框统一为 36px 高；自动结果未改选时主按钮变为 **「核对无误，确认分类」**，建议卡片增加 **「确认采用建议」**；“填入建议分类”仍只填草稿不保存，两种确认都写入人工归类、优先于自动结果且可撤销恢复自动/建议。增加 CSS 尺寸规则断言和真实 client 状态机交互回归（UI 10→11）。
- **自动化**：活动源码、release 镜像与最终解包 tarball 各自复测核心 **42/42**、真实 `client.js` 状态机 UI **11/11**、分类覆盖层 **3/3**、自动归类 **4/4**、可选 Python ingest **8/8 且 0 skipped**。测试覆盖双信号门槛与拒识、建议不自动归架、人工/旧目录不被覆盖、自动撤销与人工选未分类、导入后自动归类及失败不丢导入、后台批处理与状态条、不覆盖人工已保存值、原文/索引哈希不变；界面回归覆盖选择框宽度/按钮高度 CSS 规则、自动确认、建议确认与撤销恢复。
- **验证边界**：本候选完成真实后端迁移与自动化，不等同于真实 DSH 页面逐项鼠标/视觉验收，也未完成干净安装或冷启动自动验收；用户已实际测试前一轮候选并反馈上述三处界面细节，修正后的控件后经用户确认真实界面测试通过；阿澈只做了自动化与静态样式校验。2.3.2 当时未推送、未打标签、未创建 Release；其内容已并入 v2.4.0 正式版。

**v2.3.3 可信作答提示补全与运行提示/交付自检本地功能候选（2026-12-25，Asia/Shanghai，历史候选；已并入 v2.4.0 正式版）：** 在当时未发布的 v2.3.2 之上，按用户批准“先做 A 和 C”补齐两类能力，未改动 2.3.2 的自动归类与界面修正。A：`workspace_knowledge search`、`workspace_ingest search` 与 `cite_check` 返回 `evidence_checks`（`schema: workspace-evidence-conflict-summary-v1`），在作答前列出与问题词面较匹配的返回证据句子中同单位的跨来源数值差异及各自片段，不比较百分比或不同物理量、不判断哪一方正确；`cite_check.trust_checks` 新增弱词面重合引用计数、越界引用编号计数、条件/范围词不一致或缺失、回答未并列证据包已提示的数值差异、以及无引用显式弃答但存在高词面重合证据时提示可能漏读（`coverage`、`condition_checks`、`evidence_pack_conflicts.unaddressed`、`abstention_check.possible_undercall` 等字段），任一触发即 `status=manual_review_required`。C：`workspace_ingest status` 新增 `runtime_guidance`（`schema: workspace-runtime-guidance-v1`），逐项说明本地 Python、嵌入模型、向量索引、重排模型、OCR 或导入问题的原因、影响、仍可用的能力与下一步，只描述 status 探测结果、不启动模型、不改文件；新增 `scripts/delivery-check.mjs`，离线核对发布目录/tarball 的 manifest、大小、SHA-256、必需/禁止文件与 JS 语法，可运行五套回归并输出 JSON。验证：活动源码、release 镜像、最终解包 tarball 核心 **46/46**、UI **11/11**、分类 **3/3**、自动归类 **4/4**、ingest **8/8 且 0 skipped**；镜像与 tarball 的 delivery-check 各 **26 项检查、0 失败**；独立合成守卫对照 14 例：2.3.3 **14/14**、2.3.2 解包基线 **8/14**（合成证据守卫，不是答案准确率、盲测或人工金标）。最终产物为 `dist/dsh-workspace-library-2.3.3.tgz`（59 files；大小与 SHA-256 由本机构建写入 `_evidence/candidate-v2.3.3/validation.md`，不随包声明自身哈希）。**边界**：新增规则均为词面/数值/条件词启发式，可能误报或漏报，不证明事实、不解析条件语义、也不代裁判冲突；未做真实 DSH 窗口目视/鼠标验收，未触碰真实知识库；本候选当时未推送、未打标签、未创建 Release，公开版本当时仍为 v2.3.1；其内容后并入 v2.4.0 正式版。详见本机 `_evidence/candidate-v2.3.3/validation.md`。

**v2.4.0 正式发布（2026-12-25，Asia/Shanghai）：** 用户明确要求「行，将当前版本打包成2.4.0并发布」后，将 v2.3.1 之后的两批本地候选并入本 MINOR 正式版。版本号升为 2.4.0 由用户当次明确指定；v2.3.2、v2.3.3 的提交、包、证据作为历史保留，不覆盖、也不单独打标签。内容包括：保守本地自动归类（关键词规则 `keyword-rules-1.0` + 内容模型 `content-v1.0/dropmeta`，双路首选一致、关键词领先差 ≥0.45 且内容置信度 ≥0.93 才自动采用，否则只建议或留空；只写独立分类覆盖层与派生缓存，不覆盖旧目录/人工/迁移回退，不修改原始 PDF/Markdown、导入清单或向量索引）；三项分类界面修正（下拉框完整显示标题、按钮与下拉框同为 36px 高、「核对无误，确认分类」与「确认采用建议」均可撤销）；可信作答提示（`evidence_checks`，以及 `cite_check.trust_checks` 的弱词面重合引用、越界引用编号、条件/范围词不一致或缺失、回答未并列证据包数值差异、无引用显式弃答但存在高词面重合证据时提示可能漏读）；运行引导（`workspace_ingest status` 的 `runtime_guidance`）与离线交付自检（`scripts/delivery-check.mjs`）。

- **发布前验证：** 活动源码、release 镜像、最终解包 tarball 各自复测核心 `test/run.mjs` **46/46**、真实 `client.js` 状态机 `test/run-ui.mjs` **11/11**、分类覆盖层 `test/run-classification.mjs` **3/3**、自动归类 `test/run-auto-classification.mjs` **4/4**、真实 Python worker `test/run-ingest.mjs` **8/8 且 0 skipped**；release 镜像与解包 tarball 另通过离线 `scripts/delivery-check.mjs` 各 **26 项检查、0 失败**；独立合成守卫对照 14 例：2.3.3 基线 **14/14**、2.3.2 解包基线 **8/14**（6 条失败对应当时缺失的新规则；是确定性守卫回归，**不是**答案准确率、独立盲测或人工金标）。
- **真实数据与边界：** 发布前只读复核仍为 2,525 篇文档 / 894 篇文献（旧目录 813、人工 5、自动采用 29、未分类 47，其中 20 有建议、16 弱候选、11 无关键词）；书目覆盖层 777 条（`local-rules-0.3`，无 `source`）；本次发布未对真实知识库执行迁移、重算嵌入或改写原文/索引/覆盖层。自动归类只在训练时已有的 11 个旧目录类别内判断；653 训练 / 161 测试的模型数字来自同一研究数据上比较选定的规则（测试折参与规则比较，**不是**预注册盲测或上线真实准确率），真实自动采用 29 篇未逐篇人工金标。提示规则为词面/数值/条件词启发式，可能误报或漏报。用户已确认真实界面测试 2.3.2 三项修正通过，但阿澈未独立完成真实 DSH 窗口逐项鼠标/视觉验收、干净安装或冷启动验收。
- **发布物：** 产物 `dist/dsh-workspace-library-2.4.0.tgz`、哈希、最终提交/标签/Release 与匿名下载复核结果见 GitHub Release v2.4.0 及本机 `_evidence/release-v2.4.0/validation.md`（按 v2.3.3 惯例，本包不包含自身哈希）。
