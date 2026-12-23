# Third-party notices

`dsh-workspace-library` 的原创源代码和文档以 MIT 许可证发布，见 [LICENSE](LICENSE)。

**此 npm 包不包含也不重新分发第三方源代码、虚拟环境、Python wheel 或模型权重。**
下面列出的是用户可选择另行安装的运行时依赖及其上游识别的许可证信息，供安装前核对。
完整且具有约束力的文本以各项目及模型仓库为准。

## Python extraction / import packages (`requirements.txt`)

| Package | Tested version | Upstream license notice |
| --- | --- | --- |
| PyMuPDF (`pymupdf`) | 2.3 | Dual-licensed: GNU AGPL-3.0 or Artifex commercial license |
| onnxruntime | 1.32.0 | MIT |
| tokenizers | 0.23.3 | Apache-2.0 |
| numpy | 2.5.5 | BSD-3-Clause and other compatible notices |

PyMuPDF 不是 MIT 代码。如果要将它和插件一起对外分发，或其 AGPL 条款不适用于你的用途，
请先取得合适的商业许可或改用符合你分发方式的 PDF 抽取组件。仅安装依赖的用户也应遵守
上游许可证。

## Optional legacy ONNX / DirectML packages (`requirements-dml.txt`)

| Package | Tested version | Upstream license notice |
| --- | --- | --- |
| onnxruntime-directml | 1.24.4 | MIT |
| numpy | 2.5.5 | BSD-3-Clause and other compatible notices |
| protobuf | 7.37.1 | BSD-3-Clause |
| flatbuffers | 26.12.11 | Apache-2.0 |
| packaging | 26.4 | Apache-2.0 OR BSD-2-Clause |
| sympy | 1.14.0 | BSD |
| mpmath | 1.3.0 | BSD |

安装 DirectML 运行时时请放在独立的 `.pydeps-dml` 目录，不要覆盖 CPU 的 `.pydeps`。

## Optional PyTorch / Transformers packages (`requirements-nemotron.txt`)

| Package | Tested version | Upstream license notice |
| --- | --- | --- |
| torch | 2.14.1+cu126 | Apache-2.0 and compatible component licenses |
| transformers | 5.27.1 | Apache-2.0 |
| tokenizers | 0.23.3 | Apache-2.0 |
| safetensors | 0.8.0 | Apache-2.0 |
| huggingface-hub | 2.8.0 | Apache-2.0 |
| numpy | 2.5.5 | BSD-3-Clause and other compatible notices |
| packaging | 26.4 | Apache-2.0 OR BSD-2-Clause |
| sympy | 1.14.0 | BSD |
| mpmath | 1.3.0 | BSD |

PyTorch 的完整二进制分发包还包含其各自许可证所列的组件；上表是安装元数据中的摘要。

## Optional model weights and MinerU

- **Nemotron-3-Embed-1B-BF16**：本地模型元数据标注许可证为 `other`，发布 npm 包不含权重。
- **Qwen3-Reranker-0.6B**：本地模型元数据标注 Apache-2.0，发布 npm 包不含权重。
- **Qwen3-Embedding-0.6B-ONNX**：可选的旧向量后端，发布 npm 包不含权重。
- **MinerU 4.4.6** 及其 ONNX/GGUF 模型：仅作为独立可选运行时安装到工作区，不在 npm 包内。

若要另外提供模型包、Docker 镜像或预装环境，请分别核对并随附每个上游仓库的 LICENSE、
NOTICE 和模型使用条款；MIT 许可证仅覆盖本项目的原创部分。
