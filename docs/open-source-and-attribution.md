# EasyOffice 开源内容与引用说明

> 适用范围：本仓库源码、文档、构建脚本、随附字体/图标/数据、发布安装包，以及应用运行时下载的模型与运行时。  
> 基线：2026-12-21 对 `main` 分支（当时 HEAD 为 `f080561`）的检查结果；依赖和文件会变化，发布前以实际构建重新生成的 `THIRD-PARTY-NOTICES.txt` 为准。  
> 性质：面向维护者、贡献者与再分发者的开源合规和引用指引，**不构成法律意见**。涉及商业分发、商标争议或诉讼时请咨询专业律师。

## 1. 项目许可与上游继承

- **EasyOffice 项目许可证：** [Apache License 2.0](LICENSE)。
- **上游项目：** EasyOffice 是 [GenOffice](https://github.com/genspark-ai/genoffice) 的衍生版本（fork）。GenOffice 采用 Apache-2.0，Copyright 2026 Mainfunc, Inc.。
- **修改声明：** [NOTICE](NOTICE) 保留上游 GenOffice 的版权与声明，并说明 EasyOffice 修改了品牌与包元数据、默认 AI 服务提供方、更新源和打包方式等内容。EasyOffice 的修改部分版权为 Copyright 2026 jjkllll。
- **商标隔离：** Apache-2.0 第 6 条不授予商标权。GenOffice、Genspark 的名称和标识归 Mainfunc, Inc. 所有；EasyOffice 不是 Mainfunc, Inc. 或 Genspark 的官方产品，也不受其背书。不要使用上游名称、标识或域名作为 EasyOffice 的产品身份。
- **再分发义务（Apache-2.0）：** 分发二进制或源码时应当：
  1. 附上 `LICENSE` 与 `NOTICE`（含上游版权声明和修改声明），并随构建附上 `THIRD-PARTY-NOTICES.txt`。
  2. 继续以 Apache-2.0 提供上游部分的源码，不得把上游 Apache-2.0 文件改以更严格许可证再许可；EasyOffice 自有新增部分可用于保持 Apache-2.0，也可另行选择兼容许可证，但不应破坏上游部分。
  3. 保留文件中的版权、专利、商标和归属声明；如修改了上游文件，应保留修改说明（Git 历史、NOTICE、README 均可作为说明）。
  4. 不得附加限制他人行使 Apache-2.0 权利的条款。
  5. 如上游项目有单独的 `NOTICE` 文件，必须随衍生作品一并分发，不能删除其中内容。
- **其他平台/第三方服务：** 通过用户自己的密钥访问 AI、搜索、模型宿主等服务时，还受对应服务条款和隐私政策约束，不能把对 EasyOffice 的 Apache-2.0 授权误解为对第三方服务的授权。

## 2. 仓库内容的来源划分

| 类别 | 主要内容 | 归属/许可 | 注意事项 |
| --- | --- | --- | --- |
| 继承自 GenOffice 的代码与文档 | 各编辑器、文档引擎、基础界面、AI 框架、上游翻译文档和截图资产等 | Apache-2.0，Copyright 2026 Mainfunc, Inc. | 不得宣称全部为本项目原创；保留 `NOTICE` 与上游声明 |
| EasyOffice 修改与新增 | 品牌/打包、BYOK AI、本地模型管理、决策路由、图片编辑器、AI 覆盖与恢复能力等 | Apache-2.0，修改部分 Copyright 2026 jjkllll | 以 Git 历史中基线提交 `cf4888e` 之后的变更为准 |
| 第三方 npm/Rust 依赖 | `package-lock.json`、`apps/sheets/native/xlsx-engine/Cargo.lock` 及工作区 package 依赖 | 各依赖自身许可证（见第 3 节） | 每次发布前重新生成 `THIRD-PARTY-NOTICES.txt` |
| 内嵌/派生资产 | 字体、图标库、WordNet 词表、Unicode 映射、连字符断词表、OOXML 测试用 schema | 各自许可证（见第 4 节） | 保留许可与版权声明；部分不是 npm 包，需手动登记 |
| 复制/改写的外部代码 | `packages/pptx-engine/src/vendor/mtx/`（libeot 的 TypeScript 移植，MPL-2.0）；`packages/ui/src/provider-logos.tsx`（改编自 MIT 的 `@lobehub/icons`） | MPL-2.0 / MIT | MPL 部分修改后需按文件级要求公开对应源码；MIT 部分需保留许可声明 |
| 运行时下载的模型/运行时 | U2Net ONNX 抠图权重、本地 GGUF 模型、llama.cpp 运行时、sherpa-onnx 语音模型等 | 各自上游许可，未随安装包分发权重（见第 4 节） | 下载前后核实许可；不要把权重重新打包进安装包或再分发 |
| 仅本地的材料（不在公开仓库） | `ruanzhu/` 软著申请材料、`reference/` 上游对照、`.task/`、日志、构建产物、`apps/shell/release/` 等 | 不适用公开许可 | 不得提交到公开仓库；软著材料须按第 5 节处理 |

## 3. 第三方组件与许可（按类别）

完整逐包清单由 `npm run notices` 生成到 `apps/shell/build/THIRD-PARTY-NOTICES.txt`（该文件不提交到 Git，随安装包发布）。2026-12-21 本机生成结果示例为 **619 个 npm 包、111 个 Rust crate**，并包含 Chromium、字体、Unicode 等章节；数字会随依赖变化。

| 类别 | 主要组件（非穷尽） | 许可证示例 | 引用/保留要求 |
| --- | --- | --- | --- |
| 桌面运行时 | Electron、Chromium、electron-updater | MIT / BSD-style 等 | 随包保留 `LICENSE.electron.txt`、`LICENSES.chromium.html` 和生成的总声明 |
| 表格与文档编辑 | Univer（`@univerjs/*`）、React、Tiptap / ProseMirror、CodeMirror、Konva、Mermaid、KaTeX、zod、rxjs 等 | Apache-2.0 / MIT 等 | 由生成的 npm 声明覆盖；不得删除版权行 |
| PDF 与格式引擎 | PDFium（`@embedpdf/pdfium`）、pdf.js（`pdfjs-dist`）、pdf-lib、JSZip（MIT/GPL 双许可，按 MIT 使用）、fast-xml-parser、opentype.js、HarfBuzz | BSD-3-Clause / Apache-2.0 / MIT 等 | 生成器会强制检查 PDFium 声明；发布前检查完整性 |
| Rust `.xlsx` 侧边进程与转换 | `apps/sheets/native/xlsx-engine` 的 Cargo crates、rhwp（WASM，MIT）等 | 许可白名单内（见 `deny.toml` 与生成声明） | 保留 Cargo 依赖许可文本；`@rhwp/core` 的 Rust crate 与 BSD-3-Clause 移植声明见 [tools/notices/rhwp-core.txt](tools/notices/rhwp-core.txt) |
| 本地 AI / 图像与语音运行时 | `onnxruntime-node`、`sherpa-onnx-node`、llama.cpp 运行时 | MIT / Apache-2.0 / MIT | 有些 npm 包未随包发布 LICENSE 文件，生成器会打印 `no license file published:` 列表；这些包仍需人工核实并补入上游许可文本 |
| MCP / 搜索 / 工具库 | `@modelcontextprotocol/sdk`、搜索/抓取库等 | 见生成声明 | 生成声明覆盖 |
| 上游 Genspark 兼容逻辑（源码残留） | `@genspark/cli` 依赖已从 `packages/ai-search/package.json`/`package-lock.json` 移除；`packages/ai-search/src/gsk.ts`、登录逻辑及部分旧 UI 文案仍在源码中，仅通过外部 `GSK_CLI_PATH`/用户登录配置才会启用 | MIT（不再随包安装）；上游服务本身受其自身条款约束 | 打包配置继续不携带 Genspark CLI；不得把上游服务当作 EasyOffice 能力宣传。根 README 和 `docs/legal.md` 说明 BYOK-only 行为；残留旧文案/默认认证地址将在后续大版本清理 |

### 3.1 许可门禁与生成机制

- `tools/check-licenses.mjs`（`npm run licenses`）读取 `package-lock.json`，只允许 MIT、Apache-2.0、ISC、BSD、OFL、Unicode 等宽松许可证白名单中的依赖；CI 中执行。Rust 侧边进程由 `cargo-deny` 在 CI 中检查 `apps/sheets/native/xlsx-engine/deny.toml`。
- `tools/gen-third-party-notices.mjs`（`npm run notices`）按实际源码 import 闭包收集随包发布的依赖，并合并 Chromium、字体、Unicode、WordNet、Lobe Icons、libeot、U-2-Net 等声明；打包前由 `electron-builder.cjs` 检查 PDFium/WordNet 等必要条款并按需重新生成。任一必需条款缺失时生成器会直接抛错，打包失败。
- 生成器对有特殊声明需求或 npm 包未携带许可文件的组件做了人工补充：`tools/notices/rhwp-core.txt`、`tools/notices/hyphen-patterns.txt`、`tools/notices/lobehub-icons.txt`、`tools/notices/u2net.txt`、`tools/notices/npm-fallback/`（21 个缺失 LICENSE 文件的包，含 GitHub 拉取的原文与按包元数据补齐的 MIT/ISC 文本）、部分 npm 包（如 `@fluentui/*`）以及双许可选择说明（JSZip 按 MIT 使用）。`tools/license-text.mjs` 现可识别 `LICENSE-MIT.txt` 等带后缀文件名。
- **注意：** 白名单检查和自动生成只能降低风险，不等于法律审查；新增依赖、字体、模型或外部代码后，必须重新运行并检查生成结果。

## 4. 字体、图标、数据与模型

### 4.1 字体

- 字体来源、派生关系和 Reserved Font Name 说明见 [apps/docs/src/renderer/fonts/README.md](apps/docs/src/renderer/fonts/README.md)，完整 OFL 1.1 文本和版权声明在 [apps/docs/src/renderer/fonts/LICENSE-OFL.txt](apps/docs/src/renderer/fonts/LICENSE-OFL.txt)。
- 随包字体主要包括：Liberation 系列、Carlito（含 Carlito GO）、Caladea、Cambria Math GO / Cambria Math 派生、Aptos GO 系列、Bookman Old Style GO、Century Gothic GO、Noto Sans/Serif CJK SC 子集、韩文与日文派生字体（EasyOffice Sans/Serif KR、Gothic KR、UI Kana JP、PMincho Kana JP）、Poppins、DM Sans、Barlow、Tamil 等；许可以 OFL 1.1 和 Apache-2.0 为主。
- 派生字体按 OFL 要求更名（例如不使用上游 Reserved Font Name），并在 `LICENSE-OFL.txt` 和生成的字体声明中保留版权；**不得删改这些声明，不得把 OFL 字体以受限名称重新发布**。
- 设置中按需下载的字体（`packages/electron-utils/src/font-catalog.ts`）均为 OFL 1.1，带 sha256 校验；下载后同样受 OFL 约束。
- 文档度量中提到的 Microsoft Word/Office 字体名称仅用于兼容性和排版度量参考；仓库不包含 Microsoft 字体轮廓，不得暗示与 Microsoft 的关联或背书。

### 4.2 图标、词表与数据

- **Fluent UI System Icons：** [apps/docs/src/renderer/icon-library/icons.json](apps/docs/src/renderer/icon-library/icons.json) 由 `@fluentui/svg-icons`（MIT，Copyright Microsoft Corporation）生成；在 [NOTICE](NOTICE) 和生成声明中保留许可。其他 `@fluentui/react-icons` 通过 npm 声明覆盖。
- **WordNet：** [apps/slides/src/renderer/assets/thesaurus-en.txt](apps/slides/src/renderer/assets/thesaurus-en.txt) 由 WordNet 3.0（npm `wordnet-db`）派生；WordNet 许可完整文本见 [LICENSE-WORDNET.txt](LICENSE-WORDNET.txt)，版权归 Princeton University。生成的总声明第 5 节已包含 WordNet，随包 `resources/licenses/LICENSE-WORDNET.txt` 也已携带。
- **Unicode 数据：** [apps/pdf/src/shared/radicals.ts](apps/pdf/src/shared/radicals.ts) 派生自 Unicode Character Database 17.0.0 `EquivalentUnifiedIdeograph.txt`；许可文本见 [LICENSE-UNICODE.txt](LICENSE-UNICODE.txt)，生成声明中已包含。
- **OOXML schema：** `tools/ooxml-validate/schemas` 为 ISO/IEC 29500-4:2016 / ECMA-376 Transitional 的测试用 schema（来自 python-docx 仓库分发，含一处本地修订说明），只用于测试和开发工具，不随应用发布；参见 [tools/ooxml-validate/README.md](tools/ooxml-validate/README.md)。
- **连字符断词模式：** 由 `hyphen` 相关 npm 包提供，许可声明已补入 [tools/notices/hyphen-patterns.txt](tools/notices/hyphen-patterns.txt)。
- **加密 Office 测试样本：** `apps/docs/tests/encrypted-fixtures` 附带的测试文件说明与 `LICENSE-msoffcrypto-tool.txt` 随仓库保留，不随应用分发。

### 4.3 第三方品牌标识与 AI 服务提供商

- [packages/ui/src/provider-logos.tsx](packages/ui/src/provider-logos.tsx) 中的 AI 服务商图标是各品牌商标/标识，仅用于在设置中标识可配置的服务提供商，**不表示合作、认可或赞助**，也不得作为 EasyOffice 自身商标使用；品牌名称和标识归各自权利人所有。
- 该文件部分矢量标识改编自 MIT 许可的 `@lobehub/icons`，其 MIT 许可、版权声明（Copyright (c) 2023 LobeHub）和商标说明已写入 [NOTICE](NOTICE)、[tools/notices/lobehub-icons.txt](tools/notices/lobehub-icons.txt) 以及生成的总声明第 6 节。
- 原手绘 Genspark 商标标识已从提供商图标表中移除，传统 `genspark` 兼容 id 现在使用通用图标；编辑器 AI 入口的图标函数已由 `GensparkMark` 更名为 `EasyOfficeMark`，不再使用上游品牌标识。

### 4.4 模型与运行时（运行时下载，不在安装包内）

- **图像抠图模型：** [apps/image/src/shared/ai-model.ts](apps/image/src/shared/ai-model.ts) 默认下载 `u2netp.onnx`（来源标注 `Heliosoph/u2net-onnx`，带 sha256、HuggingFace 与 hf-mirror 等来源）。模型权重不随安装包分发；上游 U-2-Net（https://github.com/xuebinqin/U-2-Net）为 Apache-2.0，版权归 Xuebin Qin，该归属已写入 [NOTICE](NOTICE)、[tools/notices/u2net.txt](tools/notices/u2net.txt) 和生成声明的第 6 节。ONNX 转换仓库 `Heliosoph/u2net-onnx` 的模型卡条款仍需在每次发布前复核；若无法确认其再分发条件，应先关闭默认下载或更换许可明确的模型。
- **本地 GGUF 模型：** `packages/local-models/src/catalog.ts` 列出模型目录及 `license` 字段（示例为 Apache-2.0 / MIT）；权重由用户从 ModelScope/HuggingFace/镜像下载或自行导入，各模型许可证不同，用户和分发者需遵守对应模型许可，**不得把模型权重打包进仓库或安装包**。
- **llama.cpp 本地运行时：** `tools/llama-runtime.json` 固定版本与 sha256，`tools/fetch-llama-runtime.mjs` 和运行时下载器校验摘要；上游为 MIT，打包的运行时还携带 LLVM OpenMP 许可文件（如 `LICENSE-LLVM-OpenMP`），随包分发时需保留。
- **语音运行时与模型：** `sherpa-onnx-node`（Apache-2.0）与从 `k2-fsa/sherpa-onnx` 发布资源下载的权重（见 [packages/ai-provider/src/voice-settings.ts](packages/ai-provider/src/voice-settings.ts)）各有许可/发布说明，发布前核实并在下载页面保留来源与许可链接。
- **模型输出：** AI 生成内容可能受服务商条款和第三方版权影响；用户应自行确认输出的使用范围和权利，不能把 EasyOffice 的 Apache-2.0 许可视为对模型权重、模型输出或外部服务内容的授权。

## 5. 引用规范、商标与软著注意事项

### 5.1 如何引用上游和第三方

- 在文档、发布说明和再分发包中使用以下上游署名，并保留 `NOTICE` 中的原始段落：
  > EasyOffice is a fork of GenOffice (https://github.com/genspark-ai/genoffice), Copyright 2026 Mainfunc, Inc., distributed under the Apache License 2.0. EasyOffice modifications are Copyright 2026 jjkllll.
- 在代码中新增/复制第三方代码时，至少在文件头或提交说明中注明：来源 URL、作者/版权方、许可证（SPDX 标识）、是否修改；一次性片段同样应注明，不要仅凭记忆或 AI 生成内容引入不明来源代码。
- 新增依赖必须通过 `npm run licenses`/CI 白名单；新增 Rust crate 必须通过 `cargo-deny`；新增字体、图标、数据、模型等非 npm 资产要手动补入 `NOTICE` 或生成器声明，并保存原始许可文本。
- 优先使用 MIT、Apache-2.0、BSD、ISC、OFL、Unicode 等宽松许可；不要引入 GPL/AGPL/SSPL 或商业限制性代码到随包组件，除非经过明确审查并满足相应义务。对 MPL-2.0 文件级 copyleft（如 `packages/pptx-engine/src/vendor/mtx/` 中 libeot 移植），如修改这些文件，分发时需提供对应修改后的 MPL 文件源码并保留许可声明。
- 引用第三方教程、文章、图片、数据或 AI 输出时，应确认授权和引用格式；不要把他人内容伪称原创，也不要删除原文中的版权和许可声明。
- 营销与文档中避免使用暗示官方关联、独家合作或绝对化排名的表述；使用他方商标应限于指示性/兼容性说明。

### 5.2 软著申请材料（`ruanzhu/`，仅本地）

- `ruanzhu/` 已在 `.gitignore` 和本地 ignore 中排除，**不得推送到 GitHub**；其内容包含申请材料、可执行脚本与上游对比数据，需与公开源码仓库分离管理。
- EasyOffice 是 GenOffice 的修改版本，软著申报中“软件作品说明”不能选纯原创；应按修改/合成软件申报，说明基于 GenOffice（Apache-2.0，Copyright 2026 Mainfunc, Inc.）修改，并保留原 LICENSE/NOTICE 等证明文件。
- 源程序统计只应计入基线 `cf4888e` 之后 EasyOffice 新增或修改的代码，不要将上游完整代码、第三方依赖、`node_modules`、构建产物、日志、字体生成 CSS 等充作本项目原创源程序。
- 本说明编写时，本地 `ruanzhu/` 中的统计和许可证副本可能早于后续代码修改；正式提交前应重新运行 `ruanzhu/tools/build-materials.mjs` 核对行数/页眉/版本号，并把 `ruanzhu/许可证与声明/NOTICE` 中的旧占位符同步为实际著作权人，同时保留下方 GenOffice 声明。
- 不要在软著材料或公开仓库中放入 API Key、个人隐私文件、用户文档样张或未获授权的第三方素材。

### 5.3 代码签名与发布

- 代码签名策略见 [CODE_SIGNING.md](CODE_SIGNING.md) 和 [docs/signing.md](docs/signing.md)；SignPath Foundation 要求首页/仓库保留：
  > Free code signing provided by SignPath.io, certificate by SignPath Foundation
- SignPath Foundation 证书的发布者为 `SignPath Foundation`，不是 EasyOffice；不得在宣传中把签名描述为 EasyOffice 自有 CA 签发或官方认证。
- 签名不改变许可证义务；发布包仍需保留许可证与第三方声明。未启用签名前不要开启自动更新源，避免用户遇到过期的未签名更新。

## 6. 当前已落实的机制与待整改风险

### 6.1 已落实

- 根目录保留 [LICENSE](LICENSE)、[NOTICE](NOTICE)（含上游声明与修改声明）、[LICENSE-UNICODE.txt](LICENSE-UNICODE.txt)、[LICENSE-WORDNET.txt](LICENSE-WORDNET.txt)、[CODE_SIGNING.md](CODE_SIGNING.md)、[PRIVACY.md](PRIVACY.md)、[SECURITY.md](SECURITY.md)、[CONTRIBUTING.md](CONTRIBUTING.md)。
- 依赖许可白名单、Rust `cargo-deny`、第三方声明生成器与 PDFium 条款断言已接入 CI/构建流程。
- 字体衍生与命名、特殊声明文件（rhwp、连字符）、源码中相对明确的上游/第三方标识已有 README/代码注释。
- 本地模型下载采用摘要校验、权重不随安装包分发；EasyOffice 不运营托管 AI 代理，API Key 存在本机用户目录。
- `.gitignore` 和本地 exclude 已排除软著材料、日志、构建产物和本地规划文档；此前核查确认本地 MiMo API Key 未进入仓库或已推送历史。

### 6.2 整改状态与残余风险

| 优先级 | 风险与证据 | 建议处理 |
| --- | --- | --- |
| 已完成 | **安装包未携带根许可证/声明** | 已在 `extraResources` 增加 `licenses/LICENSE`、`licenses/NOTICE`、`licenses/LICENSE-UNICODE.txt`、`licenses/LICENSE-WORDNET.txt`、`licenses/LICENSE-OFL.txt`、`licenses/LICENSE-libeot-MPL-2.0.txt`，并加入 `assertExtraResourceSources` 构建前检查；已核对构建配置输出 |
| 已完成 | **WordNet 声明未进入总声明** | 生成器新增第 5 节并读取 `LICENSE-WORDNET.txt`，同时加断言检查；WordNet 许可文件随包分发 |
| 已完成 | **`@lobehub/icons` MIT 归属缺失与 Genspark 手绘标识** | 已将 Lobe Icons MIT 许可/版权/商标说明写入 `NOTICE`、`tools/notices/lobehub-icons.txt` 和生成声明第 6 节；移除提供商图标表中的 Genspark 标识，兼容 id 回退通用图标；`GensparkMark` 更名为 `EasyOfficeMark` |
| 已完成（待复核） | **U2Net 抠图模型许可未记录** | 已在 `NOTICE`、`tools/notices/u2net.txt` 和生成声明中记录 U-2-Net 原项目 Apache-2.0（Copyright Xuebin Qin）、来源与“权重随运行下载、不随包分发”；`Heliosoph/u2net-onnx` 转换仓库模型卡仍需发布前复核 |
| 部分完成 | **上游 Genspark 残留** | 已从 `packages/ai-search` 的依赖与 `package-lock.json` 移除 `@genspark/cli`；打包配置保持不携带；`docs/i18n` 旧翻译与 `docs/assets/readme` 上游截图已删除。剩余源码中的 legacy `gsk`/登录/默认认证地址（`packages/ai-search/src/easyoffice-auth.ts` 默认 `https://www.genspark.ai`）与旧 UI 文案仍保留，需后续大版本清理或显式要求 `EASYOFFICE_AUTH_BASE_URL` |
| 已完成 | **部分随包原生 npm 包未发布 LICENSE 文件** | 修复 `tools/license-text.mjs` 对 `LICENSE-MIT.txt` 等后缀文件的识别；为 21 个无 LICENSE 文件的包补充 `tools/notices/npm-fallback/` 文本（13 个取自 GitHub 上游仓库，8 个按包元数据补齐 MIT/ISC 文本）；生成器已无 `no license file published` 警告 |
| 已完成 | **截图与翻译资产来源/品牌** | 已删除未使用的 `docs/assets/readme`（29 个 `.webp`）与 `docs/i18n/README.*.md`（22 个上游翻译文档）；根 README（英文/中文）为现行说明 |
| 已加强 | **MPL-2.0 文件规则** | `tools/gen-third-party-notices.mjs` 第 6 节加入 libeot 归属与 MPL-2.0 全文及“修改后须公开对应源码”说明；安装包额外携带 `licenses/LICENSE-libeot-MPL-2.0.txt`；保留文件头声明 |
| 残余 | **AI/外部服务条款与生成内容**：BYOK 服务商、搜索服务、模型下载站点、网页抓取/搜索工具各有 ToS 与隐私规则；AI 输出可能含第三方内容或错误信息 | 在应用/文档保留用户自担服务条款的提示；不要默认上传用户文档；对 AI 输出增加“需人工核验”的说明，引用时标注来源 |
| 残余 | **生成声明未提交但构建依赖它**：`THIRD-PARTY-NOTICES.txt` 被 Git 忽略，由打包时生成；若 CI/离线构建缺少依赖或生成器失败，可能发出不完整声明 | 发布流水线保留 `npm run notices` 输出产物并检查警告；存档每次发布的声明文件以追溯 |

## 7. 发布前检查清单

- [ ] 运行 `npm run licenses`、Rust `cargo-deny` 与 `npm run notices`，确认无新增非白名单/未知许可组件。
- [ ] 复核 `THIRD-PARTY-NOTICES.txt` 包含所有随包第三方软件/字体/数据/原生组件，并解决 `no license file published:` 项。
- [ ] 打包后确认 `resources/licenses/` 内包含 `LICENSE`、`NOTICE`、`LICENSE-UNICODE.txt`、`LICENSE-WORDNET.txt`、`LICENSE-OFL.txt`、`LICENSE-libeot-MPL-2.0.txt`，以及 `THIRD-PARTY-NOTICES.txt`、`LICENSES.chromium.html`。
- [ ] 确认产物中没有 `@genspark/cli` 或其他不应随包的第三方客户端；复核 `Heliosoph/u2net-onnx` 模型卡条款与 `docs/open-source-and-attribution.md` 中的残余风险。
- [ ] 检查仓库与 Git 历史中没有 API Key、`.env`、`ruanzhu/`、日志、安装包、用户样张或未授权素材。
- [ ] 新增代码/资源已在 `NOTICE`、生成器或源文件中注明来源、许可证和修改；没有来源不明的复制代码。
- [ ] 文档、截图、翻译和 UI 不再使用 Genspark/GenOffice 作为产品身份；第三方商标仅用于指示性说明。
- [ ] 发布包中模型权重未被打包（除非单独核实许可并履行再分发义务）；运行时下载均校验摘要并保留许可链接。
- [ ] 软著材料单独存放并按第 5.2 节重新统计、更新版本号与许可证副本。
- [ ] 代码签名启用前保留 SignPath 归属声明，发布已签名产物时同步重算校验和。

## 8. 相关文件索引

- 许可与上游声明：[LICENSE](LICENSE)、[NOTICE](NOTICE)、[docs/legal.md](docs/legal.md)、[CODE_SIGNING.md](CODE_SIGNING.md)
- 第三方组件生成：[tools/gen-third-party-notices.mjs](tools/gen-third-party-notices.mjs)、[tools/check-licenses.mjs](tools/check-licenses.mjs)、[tools/license-text.mjs](tools/license-text.mjs)、[tools/notices/rhwp-core.txt](tools/notices/rhwp-core.txt)、[tools/notices/hyphen-patterns.txt](tools/notices/hyphen-patterns.txt)、[tools/notices/lobehub-icons.txt](tools/notices/lobehub-icons.txt)、[tools/notices/u2net.txt](tools/notices/u2net.txt)、`tools/notices/npm-fallback/`
- 字体与数据：[apps/docs/src/renderer/fonts/README.md](apps/docs/src/renderer/fonts/README.md)、[apps/docs/src/renderer/fonts/LICENSE-OFL.txt](apps/docs/src/renderer/fonts/LICENSE-OFL.txt)、[LICENSE-UNICODE.txt](LICENSE-UNICODE.txt)、[LICENSE-WORDNET.txt](LICENSE-WORDNET.txt)
- 特殊来源与运行时：[packages/pptx-engine/src/vendor/mtx/README.md](packages/pptx-engine/src/vendor/mtx/README.md)、[packages/ui/src/provider-logos.tsx](packages/ui/src/provider-logos.tsx)、[apps/image/src/shared/ai-model.ts](apps/image/src/shared/ai-model.ts)、[packages/local-models/src/catalog.ts](packages/local-models/src/catalog.ts)、[tools/llama-runtime.json](tools/llama-runtime.json)、[packages/ai-provider/src/voice-settings.ts](packages/ai-provider/src/voice-settings.ts)
- 构建与签名：[apps/shell/electron-builder.cjs](apps/shell/electron-builder.cjs)、[.github/workflows/release.yml](.github/workflows/release.yml)、[docs/signing.md](docs/signing.md)、[PRIVACY.md](PRIVACY.md)

## 9. 参考链接

- Apache License 2.0: https://www.apache.org/licenses/LICENSE-2.0
- GenOffice 上游: https://github.com/genspark-ai/genoffice
- OSI 许可证列表: https://opensource.org/licenses
- SPDX 许可证标识: https://spdx.org/licenses/
- SIL Open Font License 1.1: https://openfontlicense.org/
- Unicode License v3: https://www.unicode.org/license.txt
- WordNet: https://wordnet.princeton.edu/
- Fluent UI System Icons: https://github.com/microsoft/fluentui-system-icons
- Lobe Icons: https://github.com/lobehub/lobe-icons
- libeot: https://github.com/umanwizard/libeot
- rhwp: https://github.com/edwardkim/rhwp
- llama.cpp: https://github.com/ggml-org/llama.cpp
- sherpa-onnx: https://github.com/k2-fsa/sherpa-onnx
- SignPath Foundation 条款: https://signpath.org/terms.html

本说明会随项目依赖和资产变化而过时；每次发布前请按第 7 节检查清单复核并在必要时更新本文件。
