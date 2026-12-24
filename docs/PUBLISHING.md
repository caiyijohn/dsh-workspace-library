# 发布与维护检查表

本文件面向维护者。公开源码仓库和发布包包含运行时 JS、Python 源码、配置、文档与许可证；**不包含**用户知识库、模型权重、虚拟环境、本机验证证据或测试临时文件。

## 公开发布身份

| 项 | 值 |
| --- | --- |
| 源码仓库 | <https://github.com/caiyijohn/dsh-workspace-library> |
| 作者 | CaiCai |
| 包名 | `dsh-workspace-library` |
| 版本 | `2.1.0` |
| 发布标签 | `v2.1.0` |
| 许可证 | MIT（第三方依赖不随包分发） |
| DSH 兼容范围 | `engines.dsh: ^0.3.0-rc.4` |
| 已验证 DSH | `0.3.0-rc.5` |
| 当前发布渠道 | GitHub 源码与 GitHub Release 的 `.tgz` 附件 |
| 尚未发布到 | npm registry、DSH 插件市场索引 |

`private: false` 和 `publishConfig.access: "public"` 只表示包允许公开分发，不等于已经出现在 npm 或插件市场中。npm 上目前不能保证有同名包；插件市场也不会自动出现本仓库。

> 当前本地候选为 **2.2.4（新增独立文献分类覆盖层与人工管理：新建/改名/删除归档/合并或移入未分类、单篇归架与撤销；保留 11 个旧目录为回退来源，不启用自动归类、不移动原件、不改 Markdown 或向量索引；仍包含 2.2.3 任务胶囊箭头修复、2.2.2 移除完成态书目汇总条、2.2.1 四字段书目识别与人工确认、2.2.0 后台自动导入/领域显示修复与并入未单独发布的 2.1.1 修复）**，尚未推送、打标签或发布。本表的公开发布身份仍指已公开的 **2.1.0 / v2.1.0**；本地 `dist/dsh-workspace-library-2.2.4.tgz` 只用于候选验收，不是公开下载，也不代表已获发布批准。

## 从 GitHub 安装

在带 DSH CLI 的终端中，将 `web` 换成自己的 profile：

```powershell
# 跟随仓库默认分支
dsh plugin --profile web add github:caiyijohn/dsh-workspace-library

# 或者先下载 Release 的 tarball，再安装本地路径
dsh plugin --profile web add <path-to-dsh-workspace-library-2.1.0.tgz>
```

安装后显式配置可写的专用工作区根目录 `root`，不要指向模型目录或别的插件目录。公开仓库不携带接口凭据、个人路径、用户知识或模型权重。

## 发布前检查

1. 在发布副本目录运行核心测试、UI 行为测试与可选摄取测试（需要本地 Python 抽取环境）：

   ```powershell
   node test/run.mjs
   node test/run-ui.mjs
   node test/run-ingest.mjs
   ```

2. 运行 `node _evidence/verify-release.mjs`；它检查 JS 语法、JSON、Markdown 相对链接和发布源码中的私有标记。`_evidence/` 只做本机证据，不进 Git，也不进 tarball。自动化之外，发布前还须做与改动相称的真实 DSH 界面验收；若原生文件选择器无法自动操作，应如实记为未验收，不能以 UI 状态机测试冒充实机。
3. 构建缓存回退不得硬编码个人目录：优先使用每篇文献自己的 `source_root`，其次使用 manifest 的 `sourcePath`。测试夹具使用临时目录和中性文件名。
4. 检查依赖与许可：`package.json` 的 `files` 白名单、`.gitignore`、`THIRD_PARTY_NOTICES.md`。不要把 `DSHKnowledge/`、`DSHSkills/`、`.pydeps*`、`.venv-nemotron/`、`models/`、`mineru-ocr/`、`dist/`、`_evidence/`、日志或 `.tgz` 提交到源码仓库。
5. 仅当确有 npm 发布计划且维护者已登录并确认 registry 名称归属时，另行执行 `npm pack --dry-run` / `npm publish --access public`。不要把 npm 当作 GitHub 发布的前置条件。

## 打包与证据

```powershell
# 生成 npm 兼容的 tarball（不发布到 registry）
pnpm pack --pack-destination dist

# 解包到独立目录，确认清单、哈希和 tarball 内测试
node _evidence/build-evidence.mjs
```

验收记录保存在本机 `_evidence/validation-report.md`、`pack-manifest.json`、`tarball.sha256` 等文件；这些证据不随源码或包公开。实际发布后，在 GitHub Release 中附上 tarball，并记录 SHA-256；Release 说明引用 `CHANGELOG.md` 对应条目。

## Git 与 GitHub 发布

- 首次：创建公开仓库 `caiyijohn/dsh-workspace-library`，默认分支 `main`，推送不含本机证据/产物/模型/知识库的提交。
- 版本 tag 使用 `v2.1.0`。在 GitHub Releases 创建对应的公开 release，附加 `dist/dsh-workspace-library-2.1.0.tgz`，不要只推 tag 不留可下载包。
- 验证匿名访问：`https://api.github.com/repos/caiyijohn/dsh-workspace-library` 的 `private` 为 `false`；默认分支可读；Release 附件可下载且 SHA-256 与本地相同；GitHub 仓库内容不含 tarball、证据目录或个人数据。
- 用 GitHub 的私密漏洞报告渠道处理安全问题；不要在公开 issue 中附真实文献、凭据、许可证密钥或私人路径。

## 版本与回滚

- Semantic Versioning：新功能 minor，纯修复 patch，破坏性改动 major。已经公开的版本不应悄悄替换成不同内容；上一个公开版本为 `1.18.0`，最新公开版本为 `2.1.0`。本地后续候选依次为并入 2.1.1 修复的 2.2.0（后台导入、领域显示修复）、2.2.1（本地四字段书目识别与人工确认）、2.2.2（移除识别完成后的常驻书目汇总提示条）、2.2.3（修复后台任务胶囊箭头方向）与 2.2.4（本地文献分类覆盖层与人工管理）；按当前约定本地批次只升 PATCH。是否、何时将其公开（以及公开时是否按 MINOR 升为 2.3.0）仍须用户明确批准，不能因本地已打包或测试通过而自行推送。
- 本发布副本来自隔离目录。直接修改或解压本目录**不会**自动替换正在运行的 DSH 插件；只有安装或链接到指定 profile 才会影响该 profile。
- 回滚时恢复上一份 profile 插件或重新安装先前版本即可；独立 `root` 下的知识库不随插件升级自动删除。公开发布是持久的，若误推私有内容应立即移除仓库/Release 并按 GitHub 与凭据轮换流程处理，不能只依赖本地备份。
