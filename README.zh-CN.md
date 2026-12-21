# EasyOffice

**EasyOffice 是一款开源的 AI 原生桌面办公套件**，运行于 Windows、macOS 和 Linux：文档、表格、演示、PDF、Markdown、HTML 和图片编辑统一在一个多标签页应用中，每个编辑器旁都有一个可审阅的 AI 助手。它打开并保存真正的 Office 格式（`.docx`、`.xlsx`、`.pptx`），在本地编辑 PDF 与图片，文件始终留在你的电脑上。

EasyOffice 是 **[GenOffice](https://github.com/genspark-ai/genoffice)**（Apache-2.0，Copyright 2026 Mainfunc, Inc.）的衍生版本，重新品牌化、重新打包并做了扩展。本项目与 Mainfunc, Inc. 或 Genspark 无隶属或背书关系。

[English](README.md) | 简体中文

## 继承自 GenOffice 的能力

EasyOffice 基于 GenOffice 代码库，沿用其核心架构 —— Electron、React、TypeScript、纯 TypeScript 引擎层以及 Rust `.xlsx` 侧边进程 —— 以及：

- **原生、尽量字节保持的 Office 编辑。** 文档（`.docx`、ODT 导入、旧版 `.doc`/`.dot`）、表格（`.xlsx`、ODS 导入、旧版 `.xls`）、演示（`.pptx`、ODP 导入、旧版 `.ppt`）只重写被修改的部分，未触及的文件内容按字节保留。旧版 Hancom `.hwp`/`.hwpx` 以转换副本方式打开。
- **PDF、Markdown 与 HTML。** 页内 PDF 文字编辑、本地 PDF → Word/Excel/PowerPoint 转换、Markdown 与 HTML 编辑器及导出 Word。
- **每个编辑器内置 AI 智能体。** 通过工具调用读取当前文件，并经与界面相同的命令管道执行修改，展示具体改动；支持修订、快照与一键回退。
- **本地搜索与收藏问答。** 本地 SQLite 全文索引（支持 CJK）、可选的 TypeSafe Jev 重排，以及带来源引用的收藏文件问答。
- **技能、命令行与 MCP。** `SKILL.md` 技能、无界面的 `easyoffice` 命令行和 MCP 服务，把文档引擎开放给编码智能体。
- **主题、多语言与安全基线。** 基于语义变量的浅色/深色/跟随系统主题、多语言界面，以及 [SECURITY.md](SECURITY.md) 记录的 Electron 沙箱与 IPC 校验。

## EasyOffice 增加和修改的内容

### 1. 品牌与分发

- 包作用域 `@easyoffice/*`、产品名 **EasyOffice**、应用标识 `com.easyoffice.app`、命令行与协议名 `easyoffice`、`EASYOFFICE_*` 环境变量。
- EasyOffice 图标、安装包资源、界面标识与文案。
- 仓库检查、许可证/声明文件和发布打包文档（`docs/build.md`、`docs/updates.md`、`docs/signing.md`、`docs/legal.md`）。

### 2. 仅 BYOK 的 AI

- 移除了托管 Genspark AI 服务商、其模型代理和内置的 `gsk` 客户端。
- AI 仅支持**自带密钥（BYOK）**：在 **设置 → AI** 中配置 Claude、OpenAI、Gemini、DeepSeek 等商业服务商、任意 OpenAI 兼容接口或本地服务；网页搜索默认使用免密钥的 Parallel Search MCP。
- 登录界面仅保留给运营方自己的身份后端（通过 `EASYOFFICE_AUTH_BASE_URL` 配置）。
- 自动更新已编译进程序但默认**关闭**，只有构建时设置 `EASYOFFICE_UPDATE_URL` 才启用；见 [docs/updates.md](docs/updates.md)。

### 3. 本地模型管理与决策路由（新增）

- **本地 GGUF 模型：** 浏览模型目录，从 Hugging Face / ModelScope / 自定义镜像断点续传下载，或导入已有 `.gguf` 文件；支持启动、停止、测试、日志查看和启动参数设置。
- **硬件感知运行时：** 探测 GPU/CPU 与内存，显存不足时回退 CPU，超出内存预算时拒绝启动，并根据机器条件自动选择上下文窗口（GPU 与 CPU 均支持）。
- **独立的对话槽位与决策槽位：** 本地对话模型服务于各编辑器和主页 AI；本地**决策模型**通过 System One 协议做结构化的技能/工具路由，不可用时自动回退主模型。
- **技能路由与提示预算：** 由本地决策模型选择技能或操作，能力包（capability packs）让提示词适配较小的本地上下文窗口。
- **统一的本地决策链路：** 各编辑器使用同一套本地路由规则——简单纯文本请求本地预路由，主模型也可显式调用 `decide`，shadow 模式只记录不执行；1 秒超时共享 60 秒冷却，并在主进程取消尚未返回的请求。决策候选保持轻量，各编辑器系统提示词（含语言后缀）保持在 3,000 字符以内。
- **端点同步：** 本地模型启动后自动把端点写入 AI 设置，各编辑器与主页 AI 无需手工配置即可使用；自动启动状态在重启后保留。
- **本地图片抠图运行时：** 通过内置 ONNX Runtime 与便携 U2Net 模型（约 4.4 MB，按需下载并做 sha256 校验）在本地去背景，低内存机器走 CPU worker。

### 4. 全新图片编辑器（新增应用）

- 画布编辑：缩放、裁剪、旋转、调整大小、按 px/mm/cm/in 与 DPI 新建画布、调整与滤镜预设、EXIF 面板。
- 图层与蒙版：图层树与分组、可见性/锁定、添加/复制/合并/排序，图层蒙版（画笔显示/隐藏）、合并图像、图层操作可撤销。
- 标记与批注：画笔、荧光笔、橡皮、马赛克、形状、可拖动文字、矢量贴纸、签名板、吸管取色抠图与 AI 去背景。
- 批量转换（压缩/格式转换/调整尺寸）、按原尺寸导出为 PNG/JPEG/WebP/PDF（单页 PDF 按 96 DPI 适配图像）、带编辑工具的 AI 面板，以及面向图层、画布和功能区命令的智能体工具。

### 5. 编辑器、AI 与工作流改进

- 文档、表格、演示、PDF、HTML、Markdown 和图片统一支持 `run_command` / `list_commands`、`find_replace`、`print_document`、`save_as`，并有仓库级覆盖率检查。
- **图片文档 → 可编辑 Word（本地 OCR）：** 把图片拖入或粘贴到 Docs 的 AI 对话面板后，`image_to_document` 使用内置平台 OCR 助手与 `pdf2docx` 将其转为 `.docx`——无需额外 OCR 模型，也不上传云端；可打开新标签或直接写入当前文档。照片、图表、签名会作为页面底层图片保留在可编辑文字下方，`crop_image` 可裁取指定区域，`insert_image` / `insert_picture` 可按附件索引插入图片；应用内置推荐技能 `image-to-document`。`create_document` 可在初始内容后追加附件图片与原生图表；Docs 的详细规则按需从能力指南加载。
- 文档：按单元格坐标写入的表格公式（`tableFormula`）、跨表格书签公式、更多导入格式、宏技能决策与参数、自动保存和打印入口。
- 演示：结构化 LLM 决策路由、工作流指南、样式预设、演示生成与评测测试。
- 稳定性：Markdown 与 HTML 崩溃恢复、恢复活动标签页的会话恢复、未保存新文档恢复、图片关闭保护与恢复副本。
- 细节完善：各功能区新增“文件”页签、可见的打印按钮、图片操作面板与其它编辑器对齐、主题变量与多语言同步更新。

## 本地模型：在本机运行 AI

EasyOffice 把本地推理作为一等 AI 后端集成，而不是要求用户手工搭服务器。**设置 → 本地模型** 列出所有本地模型类型（语言、图片、决策、语音、抠图）及共享的存储和下载设置；语言模型的完整生命周期——硬件探测、模型推荐、运行时安装、GGUF 下载/导入、启动/停止、测试、日志和端点登记——位于 **设置 → 大语言模型 → 本地模型 / 本地决策模型**。

### 使用步骤

1. 打开 **设置 → 大语言模型 → 本地模型**。机器卡片会探测 CPU、内存、GPU/显存和模型盘剩余空间，并显示内存预算适合的运行方式（显存、统一内存、混合或 CPU）。
2. 查看推荐：EasyOffice 先判断模型能否运行，再按预计速度和参数质量排序，并给出具体理由与备选。可以直接下载推荐模型，或**导入已有的 `.gguf`** 文件（原文件保留在原路径）。
3. 如果内置的 llama.cpp 运行时尚未准备，可在页面下载（或指定自己的运行时可执行文件）。运行时版本固定并带 sha256 校验。
4. 启动模型。就绪后 EasyOffice 会自动把本机回环端点登记到 AI 设置中，各编辑器和主页 AI 无需手工填写地址或密钥即可使用。

常用开关：**本地优先（默认）**表示本地模型就绪时优先本地，否则使用已配置的云服务商，且不会替换你显式选过的服务商；**仅本地**可保持完全离线。**自动启动**会在应用启动时拉起已配置的模型。可单独启用一个**决策模型**槽位做结构化路由；内存紧张时，启动对话模型可以停止自动启动的决策模型以释放内存，两个槽位也可以分别测试。

### 便捷性与条件

- **无需手工搭服务：** 应用在回环地址以临时 API Key 管理 llama.cpp 子进程，自动生成启动参数，清晰提示内存/上下文问题，展示日志，并在超出预算时拒绝启动而不是让进程崩溃。
- **按机器自动适配上下文：** 可用内存按硬件估算（独显：VRAM × 0.85 + RAM × 0.35；Apple Silicon 统一内存：RAM × 0.65；纯 CPU：RAM × 0.55）。上下文窗口按 8k/16k/24k/32k 档自动适配，使权重 + KV 缓存 + 约 0.8 GB 运行时开销不超过预算；低内存机器也能以更小窗口运行。有实测速度时优先用实测值校准推荐。
- **下载简单：** 可选 ModelScope、Hugging Face、自动（优先国内源，失败回退）或自定义 HTTPS 镜像。下载支持断点续传、sha256 校验、全局单任务队列、进度显示，并在开始前检查磁盘剩余空间（权重 × 1.2 + 1 GB）。网络源暂时不可用不会阻止启动已下载的模型。
- **模型目录：** 首批 Q4_K_M 目录覆盖 1.1 GB–18 GB 模型（Qwen3 4B/8B/14B/30B-A3B、Phi-3.5 mini、Phi-4 mini、Gemma 4 E4B/12B、DeepSeek-R1 Distill 1.5B/7B），每个模型标注许可证和工具调用能力。文档智能体建议选择支持工具调用的模型；未标注工具调用的模型仍可用于普通对话/推理。
- **磁盘与系统：** 权重保存在用户数据目录，**不随安装包分发**。模型体积加上下文/KV 需要足够的剩余磁盘。`tools/llama-runtime.json` 固定列出 Windows x64/arm64、macOS arm64/x64、Linux x64/arm64 的 llama.cpp 构建；本地模型页会显示当前平台运行时是否可用，并提供应用内下载或自定义可执行路径。
- **下载后可离线：** 本地推理只在本机进行，只有下载模型/运行时需要联网。云服务商仍可作为回退，且不会在用户不知情时自动切换服务商。
- **图片抠图：** 去背景使用内置 ONNX Runtime 和便携 **U2Net** 模型（约 4.4 MB），按需从镜像/Hugging Face 下载并做 sha256 校验；权重不打包进安装包。

## 面向本地模型的提示词结构

本地模型可用的上下文窗口通常远小于云端模型，而每一轮都要重复支付系统指令和工具 schema 的开销。EasyOffice 因此把 AI 提示词重构为“紧凑核心 + 按需加载的阶段指南”，并把简单确定性请求交给独立的轻量决策模型，而不是把整本手册都发给主模型。

### 1. 紧凑的常驻系统核心

每个编辑器的系统提示词只保留角色、安全/纪律规则、工具概览和简短路由说明，详细规则书不再放进系统提示词。核心提示词有预算约束和测试，**连同运行时前缀和语言后缀不超过 3,000 字符**（例如 Docs 核心 ≤ 2,800，Sheets 基础提示约 2,070 字符）。

### 2. 阶段指南按需加载

- 大块手册（格式、表格、图表、透视表、附件、宏、知识库、HTML 片段、演示工作流等）拆成有名字的指南或能力包（capability packs）。
- `load_guide` / `load_capabilities` 只加载当前任务需要的指南。意图信号可以把指南自动附带到这一轮或先暴露相关工具；猜错只需多一次工具调用，不会丢失能力。
- 已加载指南用一条轻量提醒保持粘性，并在新对话时重置；已加载的指南不会重复注入。工具列表按能力过滤（`toolsFor`），无关工具保持隐藏。
- 各编辑器覆盖情况：Docs 使用能力包（`apps/docs/src/renderer/ai/prompt-packs.ts`）；Sheets 使用 `prompts/base.md` 加 `apps/sheets/src/renderer/ai/guides.ts` 中的 15 个指南；HTML/Markdown/PDF 使用 `guides.ts`；Image 保持紧凑固定提示；Slides 使用结构化 LLM 设置和工作流指南。

### 3. 上下文与指令分离

文档结构、当前选区、附件、已加载指南提醒和工具结果作为当轮上下文传入，不再塞进系统提示词。选区在单次运行内冻结，引用使用稳定的块/工作表/页面锚点；旧长提示只作为指南的源材料保留，并由测试确保规则没有丢失（例如 `apps/docs/tests/prompt-packs.test.ts`、`apps/sheets/tests/prompt-budget.test.ts`）。

### 4. 本地决策模型路由

- 可选的本地决策模型使用 System One 协议（带概率和置信度的 choice/score 结构化问题），不负责写内容，也不负责生成操作参数。
- 技能是声明式条目（名称、触发说明、风险、所需状态、执行器）。决策提示只看到简短的标签/触发说明和少量按应用裁剪的候选技能，看不到完整参数 schema，因此功能增加时提示词不会线性膨胀。
- 主模型可以调用唯一的 `decide(intent=…)` 工具，简单的纯文本请求也可以在主模型前预路由。两种路径共用同一个可用性门：关闭、未就绪、低置信度、需要追问、超时或传输错误都会回退到普通 LLM 路径；shadow 模式只记录不执行；自动预路由等待 1 秒，超时后共享 60 秒冷却并取消主进程中尚未返回的请求。
- 参数由编辑器自己的执行器解析（单位、中文字号名称、相对调整、歧义消解），而不是让决策模型凭空生成；因此被路由的操作仍走与手工编辑相同的原子命令管道。
- 设置页会展示提示预算对比（完整技能目录 vs 单个路由技能；字符按约 4 字符/token 估算，仅作为规划参考）。

### 5. 为什么对本地小模型更友好

小模型不再每一轮都背 8k 字符级别的指令，而是只拿紧凑核心、当前任务相关的指南和更少的工具；启用决策模型后，简单确定性编辑甚至可以不经主模型完成。配合按机器自动适配的 8k–32k 上下文窗口，能留出更多空间给真正的文档内容和对话。
## 应用组成

| 应用 | 说明 |
| --- | --- |
| **Docs** | Word 文档（`.docx`、ODT 与旧版导入），排版、样式、表格、邮件合并、修订和 AI 面板。 |
| **Sheets** | Excel 工作簿（`.xlsx`、ODS 与旧版导入），实时公式、图表、透视表、条件格式和 AI 面板。 |
| **Slides** | PowerPoint 演示（`.pptx`、ODP 与旧版导入），画布编辑、提示词生成和 AI 面板。 |
| **PDF** | 页内文字编辑、批注、本地转换为 Word/Excel/PowerPoint、打印与导出。 |
| **Markdown** | 基于块编辑器的 `.md` 编辑器，支持预览、导出与问答。 |
| **HTML** | 实时页面/UI 编辑器与生成器，支持预览、改版和导出 Word。 |
| **Image** | 基于图层的图片编辑器，支持调整、标记、抠图、批量转换和 AI 工具。 |
| **Shell** | 多标签窗口、主页、搜索、收藏问答、设置、本地模型面板和集成设置。 |
| **CLI / MCP** | 无界面 `easyoffice` 命令行、智能体技能与 stdio/HTTP MCP 服务。 |

## 从源码构建

环境要求：

- Node.js **22.12+** 与 npm **10+**
- Rust stable（`cargo` 在 `PATH` 中），用于 Sheets 的本地 `.xlsx` 侧边进程
- 用于 Electron 打包的平台构建工具

```bash
npm ci                 # 安装依赖（同时下载 Electron）
npm run dev            # 启动各编辑器与 shell 的开发服务器
npm run build:all      # 构建全部应用、CLI 与 shell
npm run shell          # 构建全部并启动 Electron
npm test               # 各工作区单元测试
npm run typecheck      # 各工作区 TypeScript 类型检查
npm run lint           # ESLint
```

可选打包命令（会先生成第三方声明）：

```bash
npm run notices        # 生成 THIRD-PARTY-NOTICES.txt
npm run dist:win       # Windows 安装包
npm run dist:mac       # macOS dmg（同时构建通用原生侧边进程）
npm run dist:linux     # Linux AppImage、deb、rpm
```

常用环境变量：

- `EASYOFFICE_UPDATE_URL` —— 打包时写入的 HTTPS 更新源；不设置则关闭自动更新检查。
- `EASYOFFICE_AUTH_BASE_URL` —— 保留的登录界面所使用的身份后端。
- `EASYOFFICE_USER_DATA`、`EASYOFFICE_LANG`、`EASYOFFICE_DEVTOOLS` —— 可选用户数据目录、界面语言和 DevTools 开关。

平台构建细节见 [docs/build.md](docs/build.md)，每次改动必须通过的检查见 [CONTRIBUTING.md](CONTRIBUTING.md)。

## 开源与许可

- **Code signing policy（代码签名策略）：** Free code signing provided by [SignPath.io](https://signpath.io/), certificate by [SignPath Foundation](https://signpath.org/)。作者、审查者和批准者：[jjkllll](https://github.com/jjkllll)；每次签名请求均需人工批准。详见 [CODE_SIGNING.md](CODE_SIGNING.md) 与 [PRIVACY.md](PRIVACY.md)。
- **许可证：** [Apache License 2.0](LICENSE)。上游 GenOffice 代码保持 Apache-2.0（Copyright 2026 Mainfunc, Inc.）；EasyOffice 的修改部分为 Copyright 2026 jjkllll。详见 [NOTICE](NOTICE)。
- **开源内容与引用说明：** [docs/open-source-and-attribution.md](docs/open-source-and-attribution.md) 说明继承来源、第三方组件、内嵌资产、引用规范与风险控制。
- **第三方组件：** 内置依赖列于生成的 `THIRD-PARTY-NOTICES.txt`；字体、Unicode 数据与 WordNet 声明见 `LICENSE-UNICODE.txt`、`LICENSE-WORDNET.txt` 及 `docs/` 与各应用资源目录内的说明文件。许可证白名单在 CI 中检查。
- **商标：** GenOffice 与 Genspark 名称和标识归 Mainfunc, Inc. 所有；EasyOffice 使用自己的品牌，不授予上游商标使用权。
- **贡献：** [CONTRIBUTING.md](CONTRIBUTING.md) 说明开发环境、检查项和约定；[CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) 适用于所有社区空间。
- **安全：** 请通过本仓库 GitHub 的私密漏洞报告渠道提交漏洞；见 [SECURITY.md](SECURITY.md)。
- **隐私：** 文档默认保留在本机；见 [PRIVACY.md](PRIVACY.md)。
- **下载：** 仓库不附带预编译安装包，可自行从源码构建，或用 `.github/workflows/` 中的工作流发布自己的发布产物。
