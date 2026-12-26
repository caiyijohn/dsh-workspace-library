# Security and privacy

## Supported versions

安全修复只保证应用于最新发布版本；当前最新公开版本为 **2.4.7**（2026-12-26 正式发布）。后续版本从 2.4.8 起。

## Reporting a vulnerability

请不要在公开 issue 中附带真实文献、私有路径、令牌或可识别个人身份的数据。
请在 [GitHub 仓库](https://github.com/caiyijohn/dsh-workspace-library/security/advisories/new) 的私密漏洞报告渠道联系维护者；维护者会在确认问题后
协调修复与披露时间。

## Local data model

- 技能、Markdown 知识库、向量、导入状态和可选模型都位于用户配置的工作区根目录或插件
  安装目录，不上传到任何服务。
- 插件本身不包含遥测、云端 OCR、云端嵌入或云端重排代码。可选择安装的 MinerU、PyTorch、
  Transformers 等依赖可能访问网络，但本插件只调用其本地模型/离线 worker。
- 知识库浏览器由 DSH 已有的已鉴权 Web 服务托管；接口使用缓存文档 ID，不接受调用方提供的
  任意打开路径。原始文件只能通过缓存中映射的路径和扩展名白名单打开。
- 「新增知识」使用主机上的 Windows PowerShell/WinForms 文件选择框，浏览器不能直接读取
  任意服务器文件系统路径。
- 「移动」和「删除」只操作工作区内的知识库副本及相应状态；不会修改或删除导入时记录的
  原始文献。删除需要显式确认。
- 语义/混合检索只在本机调用嵌入与重排模型；原 queries、命中文档和向量不会上传。
  OCR 在导入阶段也仅使用工作区配置的本地 MinerU。浏览器搜索接口与其它路由一样经 DSH
  已有鉴权，不提供跨域开放访问。
- 常驻模型 worker 仅由插件本机生命周期管理；关闭/离开后按空闲阈值回收。MinerU 只在导入
  阶段启动。可选的模型目录与 Python 环境应由用户从可信来源准备。
- `scripts/standalone-search.mjs` 是显式启动的只读本地 MVP，默认只绑定 `127.0.0.1` 随机
  端口，没有鉴权层、写入端点或跨设备监听；同一系统上可访问该回环端口的进程可以查询或
  请求退出。不要把端口暴露到不可信网络，不需要时不要启动。

## Trust boundaries and limitations

- 本插件依赖运行它的 DSH profile、操作系统账户以及工作区目录的访问控制；能修改该工作区
  或插件目录的用户可修改知识库内容和本地 worker 输出。
- `scripts/pick-sources.ps1` 会启动本机 `powershell.exe`；Python worker、MinerU 和模型
  属于本机可执行代码，应与 DSH 一样只从可信来源安装和更新。
- 当前发布版本仅面向 Windows，不支持把此发布包当作跨平台库使用。
- 不要把令牌、密码或私人密钥写入知识库、Markdown frontmatter、配置提交或问题报告。

## Third-party components

许可证与可选的本地依赖见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。这些可选组件
不随 npm 发布包重新分发。
