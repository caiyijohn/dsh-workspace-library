# 发布与维护检查表

本文件面向维护者。公开源码仓库和发布包包含运行时 JS、Python 源码、配置、文档与许可证；**不包含**用户知识库、模型权重、虚拟环境、本机验证证据或测试临时文件。

## 公开发布身份

| 项 | 值 |
| --- | --- |
| 源码仓库 | <https://github.com/caiyijohn/dsh-workspace-library> |
| 作者 | CaiCai |
| 包名 | `dsh-workspace-library` |
| 最新已发布版本 | `2.4.8`（标签 `v2.4.8`） |
| 当前工作树 | `2.4.8`（**2026-12-27 正式发布、已提交/推送**；合并 `2.4.8 beta1` 质量账本可读性与导入回执 + `2.4.8 beta2` DSH 0.4.0-rc.1 兼容适配；上一正式版 `2.4.7`） |
| 许可证 | MIT（第三方依赖不随包分发） |
| DSH 兼容范围 | `engines.dsh: ^0.3.0-rc.4 \|\| ^0.4.0-rc.1` |
| 已验证 DSH | `0.4.0-rc.1`（2.4.8 只读入口、质量账本、workspace_knowledge status 实测；用户实测 2.4.8 beta2 正常）；`0.3.0-rc.5`（2.1.0 重载验收） |
| 当前发布渠道 | GitHub 源码与 GitHub Release 的 `.tgz` 附件（最新正式版 `v2.4.8`） |
| 尚未发布到 | npm registry（DSH 社区插件列表 awesome-dsh-plugin 的更新 PR 已提交，状态以 PR 为准） |

`private: false` 和 `publishConfig.access: "public"` 只表示包允许公开分发，不等于已经出现在 npm 或插件市场中。npm 上目前不能保证有同名包；插件市场也不会自动出现本仓库。

> 当前正式发布为 **2.4.8 / v2.4.8**（2026-12-27）。这是用户 m25861 明确批准发布后的 PATCH 正式版，汇总本轮 `2.4.8 beta1`（质量账本可读性与导入回执）与 `2.4.8 beta2`（DSH 0.4.0-rc.1 兼容适配）；发布说明与资产见根目录 [CHANGELOG.md](../CHANGELOG.md) 与 GitHub Release。
>
> 上一正式发布为 **2.4.0 / v2.4.0**（2026-12-25）。用户明确要求「将当前版本打包成 2.4.0 并发布」；本 MINOR 正式版汇总 v2.3.1 之后两批已交付候选：v2.3.2 的未分类文献保守本地自动归类与三项分类界面修正，以及 v2.3.3 的可信作答提示、运行状态引导与离线交付自检。2.3.2、2.3.3 作为历史候选版本号保留，其内容已全部并入 2.4.0；生效功能、升级与回退见 [MIGRATION-2.3.md](MIGRATION-2.3.md)、[CHANGELOG.md](../CHANGELOG.md)、[README.md](../README.md) 与本机 `_evidence/release-v2.4.0/validation.md`。不发布到 npm 或插件市场。

## 从 GitHub 安装

在带 DSH CLI 的终端中，将 `web` 换成自己的 profile：

```powershell
# 跟随仓库默认分支
dsh plugin --profile web add github:caiyijohn/dsh-workspace-library

# 或者先下载 Release 的 tarball，再安装本地路径
dsh plugin --profile web add <path-to-dsh-workspace-library-2.4.7.tgz>
```

安装后显式配置可写的专用工作区根目录 `root`，不要指向模型目录或别的插件目录。公开仓库不携带接口凭据、个人路径、用户知识或模型权重。

## 发布前检查

1. 在发布副本目录运行核心测试、UI 行为测试、分类覆盖层、自动归类与可选摄取测试（需要本地 Python 抽取环境）。自动归类测试需要本机 `py/classification-model` 和已有向量/嵌入环境；`test/run-ingest.mjs` 还需要 PyMuPDF 等可选运行时依赖：

   ```powershell
   node test/run.mjs
   node test/run-ui.mjs
   node test/run-classification.mjs
   node test/run-auto-classification.mjs
   node test/run-ingest.mjs
   ```

2. 交付候选时运行 `node scripts/delivery-check.mjs --root <release 镜像或解包目录> --version 2.4.8 --manifest <pack-manifest.json> --tarball <tgz> --expected-files 62 --run-tests --report <json>`；它离线核对文件清单/大小/SHA-256、必需与禁止随包文件、JS 语法，并运行五套回归。活动开发目录不含公开发布文档，清单核对只针对 release 镜像或解包 tarball。维护者仍可运行 `node _evidence/verify-release.mjs` 检查 Markdown 相对链接和发布源码中的私有标记；`_evidence/` 只做本机证据，不进 Git，也不进 tarball。自动化之外，发布前还须做与改动相称的真实 DSH 界面验收；若原生文件选择器无法自动操作，应如实记为未验收，不能以 UI 状态机测试冒充实机。
3. 构建缓存回退不得硬编码个人目录：优先使用每篇文献自己的 `source_root`，其次使用 manifest 的 `sourcePath`。测试夹具使用临时目录和中性文件名。
4. 检查依赖与许可：`package.json` 的 `files` 白名单必须包含本地派生模型 `py/classification-model/`（约 11 MB，`keyword-model.npz` 与 `content-model-ridge.npz`），同时核对 `.gitignore`、`THIRD_PARTY_NOTICES.md`。不要把 `DSHKnowledge/`、`DSHSkills/`、`.pydeps*`、`.venv-nemotron/`、`models/`、`mineru-ocr/`、`dist/`、`_evidence/`、日志或 `.tgz` 提交到源码仓库。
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
- 已发布的版本 tag 为 `v2.4.8`（2026-12-27 正式发布），对应公开 release 附件 `dist/dsh-workspace-library-2.4.8.tgz`；上一正式版本 tag 为 `v2.4.7`（2026-12-26），对应 `dist/dsh-workspace-library-2.4.7.tgz`；此前正式 tag 为 `v2.4.0`、`v2.3.1`、`v2.3.0` 等。`2.3.2` 与 `2.3.3` 是保留的未单独发布历史候选版本号，提交/包/证据均保留、不覆盖；两者内容已并入 `2.4.0`，不另外打 `v2.3.2`/`v2.3.3` 标签。任何发布都不要只推 tag 不留可下载包；发布须用户明确批准。
- 验证匿名访问：`https://api.github.com/repos/caiyijohn/dsh-workspace-library` 的 `private` 为 `false`；默认分支可读；Release 附件可下载且 SHA-256 与本地相同；GitHub 仓库内容不含 tarball、证据目录或个人数据。
- 用 GitHub 的私密漏洞报告渠道处理安全问题；不要在公开 issue 中附真实文献、凭据、许可证密钥或私人路径。

## 版本与回滚

- 版本规则按用户 2026-12-26 22:31（m16242）新规：从当前正式版起，每一次完成并交付的本地修改批次在第三位 PATCH 上加 1 并带 `betaN` 后缀，如 `2.4.7` 之后为 `2.4.8 beta1`、`2.4.8 beta2`、`2.4.8 beta3`……；正式上线时直接去掉 `betaN` 发布为 `2.4.8`（2026-12-27 已发布；`2.4.8 beta1`、`2.4.8 beta2` 均已并入），之后下一轮从 `2.4.9 beta1` 开始。用户可见版本写 `2.4.8 beta1`，`package.json` 用等价 SemVer `2.4.8-beta1`；同批尚未交付的调试沿用编号，**已交付的 beta 编号不得复用**，旧提交/旧包/旧证据保留、不覆盖。仅规则/说明文档更新且不改交付物时不占用新 beta。只有在用户明确批准正式发布时才上线；MAJOR 只由用户决定，用户当次明确指定版本号时以当次为准。默认不推送、不打标签、不创建 Release、不上传包；发布时逐项执行维护者本机的发布检查单，并在发布后同步本地根 `VERSION`、根 README、活动插件 `package.json`/README 与真实页面版本徽章。此前本地 2.2.x 累计改进经用户批准升为 `2.3.0`、2.3.1 经授权发布、2.4.0 经批准将 2.3.2/2.3.3 合并发布、2.4.7 经批准发布为正式版，均为历史记录；最新公开正式版为 `2.4.7`。
- 本发布副本来自隔离目录。直接修改或解压本目录**不会**自动替换正在运行的 DSH 插件；只有安装或链接到指定 profile 才会影响该 profile。
- 回滚时恢复上一份 profile 插件或重新安装先前版本即可；独立 `root` 下的知识库不随插件升级自动删除。公开发布是持久的，若误推私有内容应立即移除仓库/Release 并按 GitHub 与凭据轮换流程处理，不能只依赖本地备份。
