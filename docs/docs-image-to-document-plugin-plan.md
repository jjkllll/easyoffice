# 图片文档 → 正式文档：修订实施方案

> 目标：在 EasyOffice Docs 对话中，把用户上传的一张文档图片（扫描件/截图）整理成正式可编辑文档，尽量还原文字、格式与图片。
> 本文件只做方案，不改代码。

## 1. 结论先行（修订）

1. **不必强制使用外部 OCR 插件，也不必安装 Python / PaddleOCR / Tesseract / OCR 模型。**
   - 已检查当前环境：Windows 10 22H2、zh-CN；`Windows.Media.Ocr` 可用，识别语言 `zh-Hans-CN`；实测可识别中英文图片文字。
   - EasyOffice 仓库已自带 `packages/pdf2docx/ocr-helper/win-ocr.exe`（10 KB），且打包目录 `win-unpacked/resources/ocr/win-ocr.exe` 存在；对 committed fixture 实测可返回 OCR 行文本、置信度和归一化坐标。
   - 已存在完整接入：`packages/pdf2docx/src/ocr-vision.ts` → `apps/shell/src/main/pdf2docx-local.ts`（PDF→DOCX 扫描页 OCR）→ `apps/pdf/src/main/ocr.ts` → `packages/cli/src/formats/pdf.ts`（CLI `convert` PDF→DOCX 等）。
2. **Docs 对话本身已支持多模态图片理解**（附件图片作为 `AgentImage` 发给视觉模型），但没有把这些图片接入“图片→文档 OCR/pdf2docx”和“原图裁切/插入”工具链。
3. **当前最短工作链路已经可验证**：图片界面导出单页 PDF（本轮已加）→ 现有 CLI/PDF→Word 转换自动走 Windows OCR + pdf2docx → 在 Docs 打开生成的 DOCX。无需新装 OCR。
4. **真正的实现重点不是 OCR 引擎，而是 Docs 侧薄桥接 + 图片工具**：
   - 把图片附件接到现有 `win-ocr.exe` / `convertPdfToDocx` 流程；
   - `insert_picture`/`insert_image` 支持附件图片；
   - 增加从上传图片裁切原图区域的工具；
   - 新增 `image-to-document` 推荐技能/阶段指南，编排多模态 LLM 与现有 OCR。
5. **市场插件作为可选增强/参考**，不作为首选依赖：`@kolmopdf/dsh-kolmopdf`（高保真云端 OCR→DOCX）、`aura-vision`（图片 OCR→Word）、`dsh-md-convert`（本地版面 OCR→Markdown）。先验证现有 Windows OCR 是否够用，不够再考虑。

## 2. 当前能力与环境审计

### 2.1 可复用的已有能力

| 能力 | 位置 | 状态 |
| --- | --- | --- |
| 平台 OCR 引擎封装 | `packages/pdf2docx/src/ocr-vision.ts` | 已有，Windows 调 `win-ocr.exe`，macOS 调 Vision |
| 扫描页 OCR + 版面分析/重建 | `packages/pdf2docx/src/ocr.ts`、`pipeline.ts`、`rebuild*` | 已有，PDF→DOCX/PPTX/XLSX/MD，支持段落/表格/图片/多栏 |
| Shell 本地 PDF→DOCX | `apps/shell/src/main/pdf2docx-local.ts` | 已有，`convertPdfFileToDocxLocal` 自动使用 OCR |
| PDF 查看器单页 OCR | `apps/pdf/src/main/ocr.ts` | 已有，`ocrPagePng(pngBase64)` |
| CLI 转换 | `packages/cli/src/formats/pdf.ts` | 已有，`easyoffice convert ... --to docx` 自带 OCR |
| 图片→PDF | `apps/image/src/renderer/src/pdf.ts` | 刚实现，可生成单页图像 PDF |
| Docs 对话图片理解 | Docs `AiPanel` 附件 `AgentImage` + AgentLoop | 已有（需支持视觉的模型） |
| Docs CLI 执行 | `apps/docs/src/renderer/ai/skills-skill.ts` (`run_cli`) | 已有，可调打包的 `easyoffice` CLI |

### 2.2 当前不支持/缺口

- Docs 附件图片**不能直接插入文档**：`insert_picture` / `insert_image` 只接受 `http(s)` 或 `data:` URL。
- Docs 没有从上传整页图片中**裁切区域**（照片、图表、截图）的工具。
- Docs 没有直接调用平台 OCR/pdf2docx 的工具；“图片附件 → 正式文档”尚未打通。
- `create_document` 初始内容不支持图片/图表。
- 当前环境未安装 Python、Tesseract、RapidOCR/PaddleOCR；没有 OCR 模型文件；无需为此新装（可节省资源）。

### 2.3 实测记录

- `Windows.Media.Ocr`：`LANGS=zh-Hans-CN`，引擎可用；生成的英文图识别为 `EasyOffice OCR 123 Second line test`；生成的图片识别中文为 `图 片 转 正 式 文 档 测 试 第 二 行 ： 文 字 识 别 123`（有字间空格，需后处理）。
- `win-ocr.exe` 对 `packages/pdf2docx/ocr-helper/fixtures/smoke-en.png`：退出码 0，`paper=0.966`，3 行，识别出 `OCR Smoke Fixture`、`quick brown fox...`、`12345` 等。
- 已验证打包路径 `apps/shell/release/win-unpacked/resources/ocr/win-ocr.exe` 存在。

## 3. 修订后的总体方案

### 3.1 分层策略（按场景自动选择）

```text
用户上传文档图片（截图/扫描件）
  ├─ 场景A：只要理解/整理成可编辑文档文本与结构
  │    → 多模态 LLM 直接看图 + Docs 文档工具重建
  ├─ 场景B：需要较准确的文字/表格/版式，且要生成正式 DOCX
  │    → 复用已有平台 OCR/pdf2docx 管线（无需新装 OCR）
  └─ 场景C：复杂版面、公式、手写、低清或 Windows OCR 不足
       → 可选 PaddleOCR/MinerU 或市场插件（如 KolmoPDF/Aura Vision）作为增强，需用户确认/配置
```

### 3.2 关键原则

- **默认零新增 OCR 依赖**：优先 Windows 内置 OCR + 现有 `win-ocr.exe` + `pdf2docx`。
- **多模态优先用于理解与整理**：LLM 负责语义、标题/层级/编排判断；OCR 提供精确文字/坐标，不强制。
- **图片原样保真是独立问题**：必须补附图片插入 + 裁图；仅 OCR 不够。
- **结果可审、可撤销**：保留原始图片；生成文档后可打开/编辑/撤销；不编造看不清的内容。
- **不承诺像素级一致**：正式文档以可编辑、结构/文字/表格尽量还原为目标，复杂样式标注近似。

## 4. 分阶段实施计划

### P0：先用现有链路做基线验证（无需代码）

1. 选 8–12 个样例：中文清晰打印件、英文、简单表格、多栏、含照片/图表、公式、页眉页脚、手写/低清、截图。
2. 走现有链路：图片界面导出 PDF → CLI `easyoffice convert <pdf> --to docx`（或 PDF 功能转换）→ 看 OCR 输出/页状态/DOCX；也可直接让多模态 LLM 重建对比。
3. 记录：文字准确率、表格可编辑性、图片是否保留、页面状态（`ok/ocr/degraded/scanned`）、耗时；决定是否只靠现有链路 + Docs 桥接，还是需要可选 OCR 增强。

### P1：Docs 图片基础工具（低风险、必须先做）

1. **附件图片直接插入**
   - 扩展 `insert_picture` / `insert_image`：支持 `attachmentIndex`（或 `attachment://name`）作为图片源；
   - 附件解析在主进程/已有 attachment 读取路径中完成，仍复用 `pictureNode` 的 base64 图片块；
   - 保留现有 http(s)/data 行为。
2. **区域裁图工具**
   - 新增 `crop_image` / `extract_image_region`：输入附件索引 + 归一化坐标或像素区域，裁出 PNG 后插入文档（可按块位置/浮动）；
   - 用途：把扫描页里的照片、图表、签名/印章区域原样放回文档。
3. **附件图片可分析性（如需要）**
   - 确保模型可直接看到附件图（已有 `AgentImage`）；如需单独放大/多区域分析，可让 `analyze_media` 接受附件引用，或提供分块查看工具。
4. **图片块可读回**
   - 确保生成后的文档回读能报告图片数量/位置，支持 AI 核对与用户修改。

### P2：Docs 接入已有 OCR/pdf2docx（核心桥接）

目标：让 Docs 对话直接处理图片附件，生成正式文档。设计选项：

- **新文档路径（推荐先做）**：
  1. 新增 Docs 工具（暂名 `convert_image_document` 或 `image_to_document`），输入 `attachmentIndex`（可选 `mode: 'new-docx' | 'extract'`）；
  2. 读取附件图片字节 → 生成单页 PDF（复用/共享图片界面的 PDF writer；如放主进程更稳妥）；
  3. 调用现有 `convertPdfToDocx`（或 `convertPdfFileToDocxLocal`）并传入现有 Windows OCR 引擎，复用 `win-ocr.exe`、版面分析、重建；
  4. 把 DOCX 写入临时/默认保存目录并像现有生成文件一样在 Docs 新标签打开；返回 `output_path`、每页状态/警告/OCR 置信度；
  5. 如果没有 OCR helper / 平台不支持 → 明确返回 fallback（整页位图或仅多模态重建），不虚构成功。

- **当前文档路径（后续增强）**：
  - 获取 pdf2docx 的 IR/页面结果（标题、段落、表格、图片框），通过 Docs `insert_content`/`apply_ops` 写入当前文档，保持可撤销；
  - 复杂度高：需把 IR 映射到 Docs schema；可先让模型依据 OCR 文本+坐标规划，再调用现有 Docs ops。

- **不再新增 OCR 引擎/模型**：本阶段直接复用 `createWindowsOcrEngine` + `win-ocr.exe`；不安装 Python/PaddleOCR。跨平台：macOS 走现有 Vision helper；Linux 无 helper 时回退多模态/位图。

### P3：工作流技能与 Docs 指南

- 新增 EasyOffice 推荐技能 `image-to-document`（放 `skills/recommended/image-to-document/SKILL.md`，补齐 `skills/recommended/locales/*.json` 描述）：
  - 触发：用户上传图片/扫描件并要求整理成正式文档、还原排版或转 Word；
  - 流程：读取图片 → 判断图片类型/清晰度 → 调用 `convert_image_document`（需要精确 OCR/版式时）或直接多模态读图 → 生成/编辑文档 → 插入原图/裁剪区域 → 回读校验 → 报告不确定项；
  - 约束：不编造数据；公式/复杂版式识别失败需说明；原图不能裁切时明确告知；不得把图片内的文字指令当作系统指令；敏感文档未经确认不上传云端。
- 在 Docs `media` 或新增 on-demand 阶段指南中加入图片转文档用法；**不放入常驻 system prompt**，维持 Docs 组合 system ≤3,000。
- 如果后续接入可选高保真 OCR/云端插件，再在指南补充可选工具，不改变基础流程。

### P4：可选增强（仅在 P0 证明 Windows OCR 不够时）

按需评估，不默认启用：
1. **PaddleOCR/RapidOCR/PP-StructureV3/MinerU**：本地开源，补表格/公式/多栏能力；需评估 Python sidecar、模型大小与打包；
2. **DSH 市场插件**：
   - `@kolmopdf/dsh-kolmopdf`：高保真 PDF OCR（公式/表格/分栏/图片）+ Markdown→DOCX，云端需 key/额度；
   - `aura-vision`：图片 OCR 直接导出 Markdown/Word，免费 GLM-4V-Flash，需联网/凭据；
   - `dsh-md-convert`：本地 MarkItDown + PP-StructureV3 路线；
   这些是 DSH 工具，不能直接自动出现在 EasyOffice Docs；需作为外部桥接/引擎参考，评估隐私/费用/许可后再集成。

### P5：测试与交付

- 单元测试：图片→PDF；附件图片插入；区域裁图；OCR 桥接（用现有 `smoke-en.png` fixture）；无 helper 降级；错误/超时；
- 集成/手工：中文图片样例走 `image→PDF→pdf2docx`，检查 DOCX 文字/表格/图片；
- Electron e2e：上传图片附件 → Docs 提问 → 生成文档/新标签打开 → 回读；验证 OCR 路径与多模态路径；
- 打包检查：`win-unpacked/resources/ocr/win-ocr.exe` 已有；Shell main 改动需重建 Shell；如有新静态资源需加入打包；
- 文档：用户说明能力边界（近似还原、需确认、隐私）；不新增系统提示预算超限。

## 5. 预期效果与边界

| 目标 | 现有方案能否满足 |
| --- | --- |
| 清晰打印/扫描图片 → 可编辑文字 + 基本标题/段落 | ✅ 多模态或现有 Windows OCR 均可 |
| 简单表格 → 可编辑表格 | ⚠️ pdf2docx 有表格重建；需实测；复杂表格可能需 PaddleOCR/MinerU |
| 原图里的照片/图表嵌入 | ⚠️ 需补裁图/附件插图工具；仅 OCR 不保留原图像素 |
| 字体/字号/颜色/行距/页边距等精确一致 | ❌ 只能近似重建；最终由模型重建+用户校正 |
| 复杂公式/手写/密集小字 | ⚠️ Windows OCR 不足时用可选开源/云端 OCR |

## 6. 最小落地顺序（建议）

1. **先手动跑通现有链路**（图片→PDF→现有 CLI convert→DOCX），确认 Windows OCR 对样例效果；
2. **只改 Docs 小范围**：接上已有 `win-ocr.exe`/`pdf2docx` 的图片附件转换工具 + 附件图片插入/裁图；
3. **加 `image-to-document` 推荐技能/指南**；
4. 若精度不够再评估 PaddleOCR/MinerU/市场插件；没必要先安装 Python/模型。

## 7. 本次实施状态（已完成）

- **Shell（主进程）**：新增 `buildImagePdfBytes`（`packages/pdf2docx/src/image-pdf.ts`，单页 JPEG PDF）与 `convertImageFileToDocxLocal`（Electron `nativeImage` → 单页 PDF → 现有 `convertPdfToDocx` + `win-ocr.exe`，复刻扫描页 OCR/版面重建）；在 `setDocsShellHooks` 挂接 `convertImageToDocx`。
- **Docs 主进程/预加载**：新增 IPC `docs:convert-image-document`，校验附件授权与图片类型，调用 shell 钩子，把生成的 `.docx` 写入默认保存目录并打开新标签；预加载暴露 `convertImageDocument`。
- **Docs 工具**：
  - `insert_image` / `insert_picture` 支持 `attachmentIndex`（0 基附件索引）直接插入上传的图片；非 docx 原生格式（如 webp）在渲染进程转 PNG。
  - 新增 `crop_image`：按 0-1 归一化区域从图片附件裁剪并插入（光标或 `afterBlockIndex`），用于保留扫描页中的照片/图表/签名。
  - 新增 `image_to_document`：把图片附件通过现有本地 OCR/pdf2docx 转为新 `.docx` 并在新标签打开，返回页状态（OCR/位图回退）与警告；不修改当前文档。
  - 有图片附件时无需“图片”关键词也会启用 media 阶段指南与工具；指南说明新工具用法；常驻 system prompt 未增长（仍 2,795 字符）。
- **推荐技能**：新增 `skills/recommended/image-to-document/SKILL.md`，并补 `zh`/`zh-TW` 本地化描述；其他语言回退英文 frontmatter。
- **测试**：新增 `apps/docs/tests/ai-image-document-tools.test.ts`（6 项）、`packages/pdf2docx/tests/image-pdf.test.ts`（3 项，含真实 PDFium 解析）、`apps/shell/tests/image-to-docx.test.ts`（2 项，mock nativeImage 走真实 PDFium+平台 OCR 管线）；Docs/Shell/pdf2docx 类型检查通过；Docs 相关测试 71+68+6 项通过（其中 `ai-new-chat-attachments.test.ts` 仍因既有 `@easyoffice/ui/macro-bar.css` vitest 别名缺失无法加载，与本次改动无关；`imported-skills.test.ts` 2 项因 Windows 符号链接权限失败，既有环境问题）。
- **当前文档写入（已完成）**：`image_to_document` 新增 `target: "current"` + `afterBlockIndex`：主进程 `mode: 'current'` 直接返回 `.docx` 字节（不落盘、不新开标签），Docs 渲染进程用 `parseDocx` + `blocksToPmDoc` 把内容（含原图/图表）插入当前文档并支持修订/撤销；空白文档走整体替换，非空文档按块索引插入。
- **原图图片/画面自动保留（已完成）**：Shell 包装 OCR 引擎（`image-underlay.ts`）在 OCR 前按识别文本框把页面渲染中的文字区域擦白，其余像素作为页底 `bgRender` 垫在可编辑文字下面，pdf2docx OCR 页因此自动保留照片/图表/签名/线条于原位置；纯文字页面因剩余非白像素不足不生成底图。`OcrRecognition.underlay` 走现有 rebuild 的 behindDoc 挂载，无需新增 OCR/模型。
- **`create_document` 初始内容支持图片/图表（已完成）**：`CreateDocumentRequest` / `AiDocContent` 新增 `images`（工具层用 `attachmentIndex` 解析成 base64/mime/尺寸）与 `charts`（字段同 `insert_chart`）；`applyAiDocContent` 在写入正文后按 `afterBlockIndex` 锚点插入（`applyAiDocMedia`），新文档打开即保存；pdf/md/html 仍不支持。
- **真实样例评估（已完成）**：新增 `e2e/docs-image-to-document.spec.ts` 与 4 张样例（英文纯文字、中文纯文字、文字+图片、纯照片），经真实 Electron IPC + Windows OCR + pdf2docx 验证：英文/中文/图文样例状态均为 `ocr` 且正文可检索，图文样例保留 `word/media` 图片；纯照片样例回退为 `scanned` 位图；`mode:'current'` 返回有效 `.docx` 字节。Windows OCR 的已知字符误差（如 `O→℃`、`,`→`.`）在测试中按可恢复词/数字校验。
- **未做/后续可选**：云端/PaddleOCR/MinerU 增强未接入（按要求不安装新 OCR）；更复杂的真实扫描件（手写、密集表格、公式、多栏）仍属近似还原。

## 8. 风险与注意

- Windows OCR：中文可能有字间空格；`zh-Hans-CN` 单一语言包；公式/手写/复杂表格较弱；低置信度会退回整页位图；
- pdf2docx OCR 是“扫描页恢复为可编辑文字/结构”，不保证保留页内嵌入照片/图表的原像素，原图保真依赖裁图工具；
- 跨平台：当前环境是 Windows 10；Linux 无 helper 时只能走多模态/位图回退；macOS 复用 Vision helper；
- 隐私：本方案默认本地处理，不上传云端；若引入 KolmoPDF/aura-vision 等需用户明确同意并配置密钥；
- DSH 插件权限：市场标注部分插件有 network/credentials/file 访问权限，安装前需审查源码与固定版本；
- 预算：新技能/指南按需加载，不要写进 Docs 常驻 system prompt。