# 发布与维护检查表

本文件面向维护者。公开源码仓库和发布包包含运行时 JS、Python 源码、配置、文档与许可证；**不包含**用户知识库、模型权重、虚拟环境、本机验证证据或测试临时文件。

## 公开发布身份

| 项 | 值 |
| --- | --- |
| 源码仓库 | <https://github.com/caiyijohn/dsh-workspace-library> |
| 作者 | CaiCai |
| 包名 | `dsh-workspace-library` |
| 最新已发布版本 | `2.3.1`（标签 `v2.3.1`） |
| 当前工作树候选 | `2.3.3`（**尚未发布**；无公开标签/Release；基于未发布的 `2.3.2`） |
| 许可证 | MIT（第三方依赖不随包分发） |
| DSH 兼容范围 | `engines.dsh: ^0.3.0-rc.4` |
| 已验证 DSH | `0.3.0-rc.5` |
| 当前发布渠道 | GitHub 源码与 GitHub Release 的 `.tgz` 附件（最新正式版 `v2.3.1`） |
| 尚未发布到 | npm registry、DSH 插件市场索引 |

`private: false` 和 `publishConfig.access: "public"` 只表示包允许公开分发，不等于已经出现在 npm 或插件市场中。npm 上目前不能保证有同名包；插件市场也不会自动出现本仓库。

> 当前正式发布为 **2.3.1 / v2.3.1**（2026-12-24）。用户明确要求以 2.3.1 打包并发布到 GitHub；本 PATCH 在 2.3.0 基础上仅修复 Windows 导入文件选择器的中文乱码与文件列表为空问题，并修正旧式 PowerShell 错误输出的解码。2.3.0 的功能与兼容性说明、升级与回退见 [MIGRATION-2.3.md](MIGRATION-2.3.md) 及 [CHANGELOG.md](../CHANGELOG.md)。不发布到 npm 或插件市场。
>
> 隔离工作树中已有 **2.3.3 本地功能候选**（在未发布的 2.3.2 自动归类候选之上，补齐可信作答提示、运行状态引导与交付自检；见 CHANGELOG 顶部、README 与 `_evidence/candidate-v2.3.3/validation.md`）。2.3.2 仍是未发布的中间候选，只完成了本机自动化与真实数据迁移验证；2.3.3 只完成了本机自动化与离线交付自检。两者均未获本轮发布授权；不得把工作树的 2.3.2/2.3.3 描述为已公开版本，也不得推送、打标签或创建 Release。

## 从 GitHub 安装

在带 DSH CLI 的终端中，将 `web` 换成自己的 profile：

```powershell
# 跟随仓库默认分支
dsh plugin --profile web add github:caiyijohn/dsh-workspace-library

# 或者先下载 Release 的 tarball，再安装本地路径
dsh plugin --profile web add <path-to-dsh-workspace-library-2.3.1.tgz>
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

2. 交付候选时运行 `node scripts/delivery-check.mjs --root <release 镜像或解包目录> --version 2.3.3 --manifest <pack-manifest.json> --tarball <tgz> --expected-files 59 --run-tests --report <json>`；它离线核对文件清单/大小/SHA-256、必需与禁止随包文件、JS 语法，并运行五套回归。活动开发目录不含公开发布文档，清单核对只针对 release 镜像或解包 tarball。维护者仍可运行 `node _evidence/verify-release.mjs` 检查 Markdown 相对链接和发布源码中的私有标记；`_evidence/` 只做本机证据，不进 Git，也不进 tarball。自动化之外，发布前还须做与改动相称的真实 DSH 界面验收；若原生文件选择器无法自动操作，应如实记为未验收，不能以 UI 状态机测试冒充实机。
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
- 已发布的版本 tag 为 `v2.3.1`，对应公开 release 附件 `dist/dsh-workspace-library-2.3.1.tgz`。2.3.2 是从未发布的中间候选，保留其提交/包/证据；若今后用户明确批准正式发布 2.3.3 本地候选，再按用户批准的新版本号使用对应 tag，并附加新构建的 `dist/dsh-workspace-library-<version>.tgz`；在此之前不推送、不打标签、不创建 Release；任何发布都不要只推 tag 不留可下载包。
- 验证匿名访问：`https://api.github.com/repos/caiyijohn/dsh-workspace-library` 的 `private` 为 `false`；默认分支可读；Release 附件可下载且 SHA-256 与本地相同；GitHub 仓库内容不含 tarball、证据目录或个人数据。
- 用 GitHub 的私密漏洞报告渠道处理安全问题；不要在公开 issue 中附真实文献、凭据、许可证密钥或私人路径。

## 版本与回滚

- 版本规则按用户 2026-12-24 约定：本地日常迭代无论修复、优化、新增功能或文档都只升第三位 PATCH；一个完成并交付的批次升一次，同批调试不单独升。**已交付、尤其用户已实测的候选版本号即被占用**，后续每一批新交付都必须再升第三位 PATCH，不覆盖旧提交/旧包/旧证据。只有用户明确批准正式发布时才升第二位 MINOR（此前本地 2.2.x 累计改进经用户批准升为 `2.3.0`；2.3.1 是经用户授权发布的 PATCH）；MAJOR 只由用户决定。已经公开的版本不应悄悄替换成不同内容；上一个正式公开版本为 `2.3.0`，最新公开正式版为 `2.3.1`，未发布的本地候选为 `2.3.3`（2.3.2 是保留的上一未发布候选）。默认不推送、不打标签、不创建 Release、不上传包；正式发布必须另行获得用户明确批准，并在发布后同步本地根 `VERSION`、根 README、活动插件 `package.json`/README 与真实页面版本徽章。
- 本发布副本来自隔离目录。直接修改或解压本目录**不会**自动替换正在运行的 DSH 插件；只有安装或链接到指定 profile 才会影响该 profile。
- 回滚时恢复上一份 profile 插件或重新安装先前版本即可；独立 `root` 下的知识库不随插件升级自动删除。公开发布是持久的，若误推私有内容应立即移除仓库/Release 并按 GitHub 与凭据轮换流程处理，不能只依赖本地备份。
