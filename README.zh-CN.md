<h1 align="center"><a href="https://easyoffice.top">EasyOffice</a></h1>

<h1 align="center"><a href="https://easyoffice.top"><strong>官网 · https://easyoffice.top</strong></a></h1>

<p align="center">
  <a href="https://github.com/jjkllll/easyoffice"><img src="https://img.shields.io/badge/GitHub-jjkllll%2Feasyoffice-181717?style=for-the-badge&logo=github" alt="GitHub repository"></a>
  <a href="https://github.com/jjkllll/easyoffice/releases/latest"><img src="https://img.shields.io/github/v/release/jjkllll/easyoffice?style=for-the-badge&label=Latest%20Release" alt="Latest GitHub release"></a>
</p>

**EasyOffice 是一款开源、AI 原生的跨平台桌面办公套件，致力于尽可能降低办公软件使用 AI 的成本。它以便捷易用为设计核心，将文档、表格、演示、PDF、Markdown、HTML 与图片编辑整合在一个应用中，让个人和团队以更低门槛、更少配置、更加简单直观的方式完成日常工作。**

支持 Windows、macOS 和 Linux，直接打开并保存真实的 Office 格式（`.docx`、`.xlsx`、`.pptx`），在本地编辑 PDF 与图片，文件始终留在你的电脑上。

EasyOffice 是 **[GenOffice](https://github.com/genspark-ai/genoffice)**（Apache-2.0，Copyright 2026 Mainfunc, Inc.）的衍生版本，重新品牌化、重新打包并做了扩展。本项目与 Mainfunc, Inc. 或 Genspark 无隶属或背书关系。

[English](README.md) | 简体中文 | [官网](https://easyoffice.top) | [GitHub 仓库](https://github.com/jjkllll/easyoffice) | [最新 Release](https://github.com/jjkllll/easyoffice/releases/latest) | [★ 点星支持](https://github.com/jjkllll/easyoffice)

## 核心亮点

- **端到端集成本地模型。** EasyOffice 自动探测本机 CPU、内存、GPU/显存与模型盘可用空间，按能否运行和预计速度/质量给出带理由的推荐与备选，支持 GGUF 断点续传下载或本地导入（sha256 校验）、按内存预算自适应上下文窗口、固定版本 llama.cpp 运行时管理，并自动把本地端点登记到 AI 设置中。另有独立的本地决策模型槽位用于轻量路由，默认服务商优先级为本地优先。
- **免费 Token 目录。** 主页侧边栏的**免费 Token** 页面汇总多家服务商的官方免费层模型 API（如硅基流动、智谱、ModelScope、Google AI Studio、Groq 等；目录由服务端动态更新），展示官方领取入口、领取步骤、免费额度说明与模型列表。用户在服务商官方页面自行领取密钥并粘贴到本地；密钥仅保存在本机、权限仅限当前用户（Electron safeStorage 可用时使用系统安全存储加密），不会上传服务器。已接入来源统一暴露为**免费模型（自动）**端点，按候选顺序尝试，遇到限流、鉴权、服务端或网络错误自动切换下一来源。
- **围绕本地 LLM 上下文窗口设计的提示词与智能体循环（核心优势）。** 整个 loop 采用预算优先而非堆叠提示词的设计：常驻系统核心保持紧凑（连同运行时前缀与语言后缀不超过 3,000 字符），详细规则作为能力指南按需加载，工具按能力裁剪，文档上下文与指令分离，并可选用本地 System One 决策模型做预路由。这样每一轮都只发送当前任务真正需要的内容，显著降低 token 消耗与云端 API 成本，让 8k–32k 上下文的小型本地模型也能稳定完成编辑任务，并把更多上下文留给真实文档内容。
## 继承自 GenOffice 的能力

EasyOffice 基于 GenOffice 代码库，沿用其核心架构 —— Electron、React、TypeScript、纯 TypeScript 引擎层以及 Rust `.xlsx` 侧边进程 —— 以及：

- **原生、尽量字节保持的 Office 编辑。** 文档（`.docx`、ODT 导入、旧版 `.doc`/`.dot`）、表格（`.xlsx`、ODS 导入、旧版 `.xls`）、演示（`.pptx`、ODP 导入、旧版 `.ppt`）只重写被修改的部分，未触及的文件内容按字节保留。旧版 Hancom `.hwp`/`.hwpx` 以转换副本方式打开。
- **PDF、Markdown 与 HTML。** 页内 PDF 文字编辑、本地 PDF → Word/Excel/PowerPoint 转换、Markdown 与 HTML 编辑器及导出 Word。
- **每个编辑器内置 AI 智能体。** 通过工具调用读取当前文件，并经与界面相同的命令管道执行修改，展示具体改动；支持修订、快照与一键回退。
- **本地搜索。** 本地 SQLite 全文索引（支持 CJK）与可选的 TypeSafe Jev 重排。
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

### 6. 本地私有知识库与局域网共享（新增）

- **显式来源与自动收录：** 知识库不再以「星标文件」为语料；在主页「知识库」管理页添加目录或文件来源即可。目录来源默认递归自动收录，忽略临时/锁/系统文件，启动时增量同步，文本抽取在独立 worker_threads 中执行（堆上限、超时与空闲回收），不阻塞主进程。
- **嵌入语义检索：** 默认内置本地嵌入模型 `qwen3-embedding-0.6b-q8`（Qwen3-Embedding 0.6B Q8_0，1024 维、32k 上下文、sha256 校验），复用应用随包的 llama.cpp 运行时；也可配置 OpenAI 兼容 `/v1/embeddings` 端点。文档按 600–1000 字、约 120 字重叠切块，向量检索与 FTS5 关键词检索以 RRF 融合，嵌入未就绪或模型画像不匹配时自动降级为关键词检索。
- **去重与近似自动合并：** 字节或规范化正文相同的文件只保留一个逻辑文档并关联多个位置（改名/复制不重复解析与嵌入）；内容修订超过相似度阈值的近似重复文档自动合并为同一文档，保留最新版本为正文、旧版本保留为位置别名，阈值可在管理页调整。
- **AI 问答与引用：** 知识库工具 `search_knowledge_base`（支持 `auto / local / lan` 范围）与 `read_knowledge_file`（按搜索返回路径分页读取）；每轮只注入知识库摘要而非完整文件清单；引用白名单只接受搜索/读取结果实际返回的 `cite` 链接，Home 问知识库与 Docs AI 面板均已接入。
- **管理页面：** 主界面侧边栏新增「知识库」页，展示来源、文档/位置/分块/嵌入进度与在线节点，管理来源、嵌入模型（内置模型下载、连接测试或自定义端点）、检索与合并阈值，支持 JSON 导出/导入（导出不含 API Key），并提供知识库维度与工作方式说明。
- **局域网对等共享：** 复用现有 UDP 45991 公告（签名 HMAC、模型画像、probe/goodbye），任一终端开启共享后在本机内嵌只读 `/kb/v1` HTTP 服务（默认端口 8473，Bearer 团队密钥鉴权）；其他节点先查本地，向量相似度不足时才并行查询同密钥节点，按 RRF 合并并按 `contentHash` 去重；远程文档读取与引用打开按需缓存到本地 `kb-cache`。支持手工种子地址、节点模型兼容提示与防火墙提示。当前版本共享库只读，局域网传输为团队密钥保护的 HTTP 明文，后续可接入工作区 TLS/设备身份。
- **设计与验证文档：** 架构与实现边界见 [docs/lan-knowledge-base-architecture.md](docs/lan-knowledge-base-architecture.md)，默认嵌入模型与阈值标定见 [docs/kb-m0-embedding-benchmark.md](docs/kb-m0-embedding-benchmark.md)。

### 7. 媒体识别、会议纪要与扫描 PDF 导入（新增）

- **表格媒体 → 可编辑工作簿（本地 OCR）：** Sheets 的 AI 功能区「图片/PDF 转表格」按钮通过内置平台 OCR 助手与 `pdf2xlsx` 将图片或扫描 PDF 转为新的 `.xlsx` —— 不新增 OCR 模型，也不上传云端。
- **会议录音 → 纪要与行动项：** Sheets 与 Docs 的「会议纪要」按钮用平台 AudioContext 将录音解码为 16 kHz 单声道 PCM，在每个不超过 4 分钟的窗口内取能量最低处（静音点）切分（带 `MM:SS–MM:SS` 时间范围），再用已配置的本地语音模型（`paraformer-stream-zh-en`，经 `voiceTranscribe`）转写。转写稿保存为 `.txt` 附件；LLM 按转写稿分段提取结构化 JSON（每段约 6,000 字符，并发 2 个请求，仅当返回非法 JSON 时重试一次），再由应用本地合并去重。若所有分段都失败，转写稿仍保留为附件供继续处理，不会丢失。
- **按编辑器确定性落盘：** Sheets 写入「行动项」工作表（原生 Excel 表格，列为序号 / 行动项 / 负责人 / 截止时间 / 优先级 / 讲话人 / 状态 / 来源片段与时间）并生成新的纪要 `.docx`。Docs 将纪要（标题、列表与行动项表格）直接插入**当前打开的文档**末尾，保留已有内容。LLM 只负责提取 JSON，表格、工作表与文档均由应用自身构建。
- **讲话人标签与声音记录：** 未说明姓名的讲话人默认记为 讲话人1/2/3；转写稿中明确给出的姓名（自我介绍、被称呼等）会直接使用并列入 `speakers`。对每个命名讲话人，应用会把包含该姓名的转写片段保存为 16 位单声道 WAV，存放到 `userData/voice-records/<姓名>/`（Sheets 与 Docs 均新增 IPC）；Docs 还会把该文件加入知识库星标语料。当前没有专门的说话人分离模型：归属由 LLM 根据转写稿推断，样本是姓名出现的片段。
- **扫描 PDF 按界面输出对应格式：** 本地 OCR 管线按应用重建目标格式 —— Docs 通过本地 `pdf2docx` 加平台 OCR 导入为 `.docx`，Sheets 转为 `.xlsx`，Slides 的打开对话框接受 PDF 并转为带 OCR 的可编辑 `.pptx`（由 Shell 提供转换钩子）。
- **LLM 后端：** 会议提取通过现有 `aiChat` 单次调用接口使用已配置的 LLM API（BYOK 或本地 OpenAI 兼容端点）；图片、图表、手写识别回退到对话中已附加的多模态聊天模型。无 Genspark 依赖，也未新增 OCR、ASR 或多模态模型。

### 8. 主页 AI 助手（新增）

- **基于能力的提示词架构（新增）：** 首页 AI 助手的系统提示词按 DSH 风格构造（`home-prompt.ts`）：按顺序排列、带名称的分段——`identity` → `policy` → 各能力段 → `runtime context`，不再是以知识库为中心的大段提示。能力段（计划、记忆、文件、文档文件、Office 构建、知识库、网页、媒体、本地模型、交互、提醒、本地命令、MCP、技能）只在当前轮该能力可用时渲染；旧的各技能独立提示块（`## Creating documents`、`## Building documents with easyoffice` 等）在首页助手内被抑制，但它们的工具、上下文、执行与“已保存”声明校验保持不变。知识库只是其中一个有条件的能力段；详细规则仍按需通过 `load_guide` / `load_skill` 加载。
- **工具：** 知识库检索/读取（仅在请求依赖已存来源时使用）；复用各编辑器搜索服务商链路的 `web_search` 与带 SSRF 防护的 `web_fetch`（可读文本上限 20,000 字符、原始响应上限 20 MB，HTML 转纯文本；PDF 文本/OCR 与 Office 文档在本地提取；图片先做本地 OCR，并可交给已配置的多模态模型按可选提取要求分析；音频与视频 URL 在模型支持时也由该多模态模型分析）；对主页文件树可见文件的 `search_files` 与分页 `read_file`；通过 `create_document` 或受限的 `run_easyoffice` 生成文档；以及用于多步任务的 `update_plan`。
- **已安装技能自动发现：** 能力索引列出允许模型调用的已安装 SKILL.md 名称与描述（有长度上限，完整目录用 `list_skills`），并明确指示模型在行动前对匹配技能调用 `load_skill`，附带资源用 `read_skill_resource` 读取。带 `disable-model-invocation: true` 的技能不会出现在模型能力索引、`list_skills` 与 `load_skill` 中，但用户仍可在 `user-invocable` 允许时通过输入框技能标签使用；`user-invocable: false` 的技能不会出现在输入框技能标签中。技能标签仍可强制附加技能到请求。
- **技能兼容性提示（新增）：** 加载技能时会扫描正文中引用的工具名，并与助手实际可用工具（含已连接 MCP 工具与已开启的本地命令工具）比对，在工具结果末尾追加简洁的 `[Skill compatibility]` 说明：直接可用的工具、映射到 EasyOffice 工具的外部名称（`todo_write → update_plan`、`document_render/convert/recalculate → run_easyoffice`、开启本地命令时的 `bash/run_command → run_local_command`），以及无法在此运行的工具（`comfy_*`、`canvas_*`、`extract_frame`、未连接的 `mcp__*`），让助手如实告知用户而不是假装执行。 引用了不可用工具的技能也会在设置 → 技能列表中显示对应列表。
- **更聪明的助手闭环（新增）：** 本地长期记忆（`remember_memory` / `recall_memory` / `forget_memory`，自动召回相关记忆并支持用户要求遗忘），安全的工作区文本文件工具（`write_file` / `edit_file` / `copy_file`，限定在助手工作目录/输出目录，绝不覆盖已有文件），兼容 DSH 的 SKILL.md 解析（YAML 多行块、`whenToUse`、调用控制字段），技能自带资源清单与受限的 `read_skill_resource`，以及把这些写入工具计入的“已保存”声明校验。
- **外部 MCP 工具（新增）：** 设置 → 集成 → 外部 MCP 工具中配置用户提供的 stdio 或 Streamable HTTP MCP 服务器（保存于 `userData/mcp-servers.json`）。已连接服务器的工具以 `mcp__<server>__<tool>` 出现在首页 AI 助手中；只读工具（`readOnlyHint`）直接执行，其他工具每次调用都弹出允许/拒绝确认框。EasyOffice 不会安装服务器或执行市场安装；设置页会显示已禁用的服务器与连接错误。输出上限 20,000 字符，图片字节不会进入上下文。
- **本地媒体、文档与交互（新增）：** `view_document` 通过各编辑器的无头 PDF 路径把本地 PDF/Word/Excel/PowerPoint 的选定页面（最多 6 页）渲染成图片，交给已配置的多模态模型阅读，视觉分析不可用时回退到本地文本提取；`transcribe_audio_file` 在本地解码音频，优先用已配置的本地语音引擎转写，失败时回退多模态模型；`run_js` 在独立 V8 上下文中运行 JSON 进/JSON 出的小型计算（2 秒超时，无文件系统/网络/进程访问），用于精确计算和数据变换；`ask_user_question` 显示交互卡片（最多 6 个选项、自定义回答、取消），并阻塞该轮直到用户回答。本地文件读取仍受文件树可见性校验。
- **计划与记忆管理界面（新增）：** `update_plan` 现在按对话持久化最新计划（`userData/assistant-plans/`），首页在输入框上方显示进度、清除按钮，以及让助手从第一个未完成步骤继续的「继续执行」按钮。设置 → AI 记忆 可查看、编辑、添加和删除已保存的长期记忆。
- **本地命令工具（新增）：** 设置 → 集成 → 本地命令工具 控制 `run_local_command`（默认开启，可在设置中关闭，保存于 `userData/assistant-settings.json`）。助手可从对话工作目录启动 shell 命令；命令内可使用绝对路径（例如把 GitHub 项目 `git clone` 并安装到指定文件夹）。每次执行都会显示命令与工作目录并要求「仅本次允许/拒绝」确认，最长 10 分钟（默认 120 秒），输出超过 20,000 字符时只保留开头和结尾，不再因此终止命令；仅在超时时终止整棵进程树。输出按不可信数据处理；Office 任务仍优先走 `run_easyoffice` 与 `run_js`。
- **提醒（新增）：** 助手可从能力索引的 `Now (local)` 获取当前本地时间，并使用 `create_reminder` / `list_reminders` / `cancel_reminder`。提醒持久化在 `userData/assistant-reminders.json`（最多 100 条），EasyOffice 运行时到期发送一次系统通知，错过的会在下次启动时补发。`create_reminder` 可选 `repeat`（`daily`、`weekdays`、`weekly`），在每次通知后按同一本地时间重新排期；仍然不会在后台运行模型。待办提醒显示在首页输入框上方并可直接取消。
- **DSH npm 插件兼容（新增）：** 首页 AI 助手提供 `install_dsh_plugin`、`list_dsh_plugins`、`uninstall_dsh_plugin`。插件 npm 包自动安装到 `userData/dsh-plugins`（npm 或 pnpm，允许安装脚本执行；命令使用 `--legacy-peer-deps` 并附带 `@deepseek-ai/schemastery` 运行时）。内置小型 Cordis 兼容垫片加载插件的 `apply(ctx, config)`，提供 `ctx.tools.register`、`ctx.settings`、`ctx.systemPrompt`、`ctx.skills`、logger 与 effect 等兼容接口；注册的工具会加入助手工具集（与 EasyOffice 现有工具重名时以 `dsh__<plugin>__<name>` 暴露），包内 `skills/*/SKILL.md` 会自动导入为 EasyOffice 技能，并合并插件 patch 配置与可选安装配置。每次调用插件工具仍会弹出“仅本次允许/拒绝”确认。兼容性是部分的：使用常见 `ctx.tools` 接口的工具类插件可用（已用 `dsh-hindsight` 验证）；宿主 UI/LLM 类插件和 MCP-client 包装插件会在 `list_dsh_plugins` 中报告兼容错误（MCP 类插件请直接配置到集成 → MCP 工具）。
- **DSH 插件管理界面（新增）：** 设置 → 集成 → DSH 插件 会列出已安装包及其版本、状态、工具、内置技能与兼容错误；支持安装（npm/pnpm）、更新/重装、启用/停用、JSON 配置编辑、卸载（可选同时移除该插件导入的技能）以及安装/加载日志查看。状态保存在插件目录旁（`dsh-plugins.json`、`dsh-plugin-disabled.json`、`dsh-plugin-config.json`、`dsh-plugin-skills.json`、`dsh-plugins.log`）。
- **提示预算与界面：** 系统提示词（含能力索引与最坏情况下的本地模型段）保持在 3,000 字符以内；按需指南覆盖 `knowledge-base`、`web`、`cli` 与 `docs`/`sheets`/`slides`。主页文案在所有界面语言中改为「AI 助手」，对话以本地保存的线程形式可切换。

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

## 免费 Token：把官方免费层 API 汇聚到本地池

主页侧边栏的**免费 Token** 页面是一个第三方官方免费层模型 API 目录客户端；目录由服务端定期更新。EasyOffice 本身不发放免费额度，也不运营模型代理，目录与本地网关只负责整理你从各服务商自行领取的密钥。

### 页面提供什么

- 每个服务商条目列出地区（国内/海外）、国内网络通常能否直连、协议（OpenAI 兼容、Anthropic 或 Gemini）、免费层说明、已公布的限流额度、模型列表，以及官方领取步骤与链接。
- 刷新目录时同时探测当前网络对各服务商的可达性，并标注“网络可达/当前网络不可达”；最近一次目录会缓存到本地，离线也可查看。

### 密钥与自动路由如何工作

1. 从页面打开服务商官方领取页获取免费密钥，粘贴到该服务商详情中。接入时会先验证密钥再加入本地池；也可以仅保存到本地暂不验证，并随时移除。
2. 密钥只保存在本机用户目录的 `free-tokens/pool.json`，文件权限仅限当前用户；Electron safeStorage 可用时加密保存，否则使用本地编码回退。密钥不会上传到 EasyOffice 服务器，拉取目录也不携带任何密钥信息。
3. 已接入来源会注册为本地 OpenAI 兼容网关，并以自定义端点**免费模型（自动）**对外提供（模型 id 为 `auto`，32k 上下文、4k 输出）。候选顺序按服务商优先级排列，每个服务商优先默认模型，再尝试其公布的其它免费模型；请求明确指定某个免费模型时优先尝试提供该模型的来源。
4. 某候选遇到限流、鉴权/权限错误、5xx 或网络错误时，网关顺序切换到下一候选；失败的来源进入临时冷却，但冷却不会把整个池锁死；全部失败时会列出各次尝试的错误摘要且不泄露密钥。
5. 页面可通过显式按钮将**免费模型（自动）**设为当前模型；接入或验证密钥只会新增/更新该端点选项，不会自动替换你当前已选的服务商。

免费额度、注册条件、模型可用性与服务条款归各服务商所有并可能变化，请以官方页面为准。请求由本机直接发往所选服务商，不经过 EasyOffice 代理。
## 围绕本地 LLM 上下文窗口设计的提示词与智能体循环

整个提示词与工具调用循环以本地 LLM 的可用上下文窗口为基本设计约束。EasyOffice 不在每一轮重复发送大段固定系统提示与完整工具目录，而是将紧凑的常驻指令核心、按需加载的能力指南、按能力裁剪的工具集合以及独立的轻量本地决策路径组合起来。该结构同样适用于用户自配的云端服务商，但默认预算按 8k–32k 本地窗口设定：细粒度规则只在需要时加载，简单确定性请求可由本地 System One 决策模型直接路由，而无需把整本手册发给主模型。

**核心优势一览**

- **每一轮都更省成本：** 普通请求只携带紧凑的系统核心，不再重复发送整本手册；详细指南和工具只在任务需要时加载，同时降低本地推理的上下文开销和云端 API 的输入 token 费用。
- **小模型也能稳定使用：** 常驻核心经预算约束与测试，不超过 3,000 字符，8k–32k 上下文窗口的小型本地模型可以把窗口留给真实文档内容和对话，而不是被静态指令占满。
- **能力完整且不随功能膨胀：** 长篇规则拆成有名字的指南和能力包；按需加载只多一次工具调用，猜错路径也只会多一次尝试，不会丢失能力。
- **更准确、更安全：** 文档上下文与指令分离，工具列表只暴露当前能力需要的工具，参数由编辑器自己的执行器解析；决策路径只处理小型结构化协议，在低置信度、超时或错误时自动回退。
- **运行更省、扩展更容易：** 指南模块化并有提示预算测试；新增功能通过按需加载规则生效，不会让每一轮提示词线性膨胀。
- **本地与云端一致体验：** 用户自配的 BYOK 服务商使用同一套提示词纪律，本地优先和免费模型路由让低成本运行成为默认选择。

### 1. 紧凑的常驻系统核心

每个编辑器的系统提示词只保留角色、安全/纪律规则、工具概览和简短路由说明，详细规则书不再放进系统提示词。核心提示词有预算约束和测试，**连同运行时前缀和语言后缀不超过 3,000 字符**（例如 Docs 核心 ≤ 2,800，Sheets 基础提示约 2,070 字符）。

### 2. 阶段指南按需加载

- 大块手册（格式、表格、图表、透视表、附件、宏、知识库、HTML 片段、演示工作流等）拆成有名字的指南或能力包（capability packs）。
- `load_guide` / `load_capabilities` 只加载当前任务需要的指南。意图信号可以把指南自动附带到这一轮或先暴露相关工具；猜错只需多一次工具调用，不会丢失能力。
- 已加载指南用一条轻量提醒保持粘性，并在新对话时重置；已加载的指南不会重复注入。工具列表按能力过滤（`toolsFor`），无关工具保持隐藏。
- 各编辑器覆盖情况：Docs 使用能力包（`apps/docs/src/renderer/ai/prompt-packs.ts`）；Sheets 使用 `prompts/base.md` 加 `apps/sheets/src/renderer/ai/guides.ts` 中的 16 个指南；HTML/Markdown/PDF 使用 `guides.ts`；Image 保持紧凑固定提示；Slides 使用结构化 LLM 设置和工作流指南。

### 3. 上下文与指令分离

文档结构、当前选区、附件、已加载指南提醒和工具结果作为当轮上下文传入，不再塞进系统提示词。选区在单次运行内冻结，引用使用稳定的块/工作表/页面锚点；旧长提示只作为指南的源材料保留，并由测试确保规则没有丢失（例如 `apps/docs/tests/prompt-packs.test.ts`、`apps/sheets/tests/prompt-budget.test.ts`）。

### 4. 本地决策模型路由

- 可选的本地决策模型使用 System One 协议（带概率和置信度的 choice/score 结构化问题），不负责写内容，也不负责生成操作参数。
- 技能是声明式条目（名称、触发说明、风险、所需状态、执行器）。决策提示只看到简短的标签/触发说明和少量按应用裁剪的候选技能，看不到完整参数 schema，因此功能增加时提示词不会线性膨胀。
- 主模型可以调用唯一的 `decide(intent=…)` 工具，简单的纯文本请求也可以在主模型前预路由。两种路径共用同一个可用性门：关闭、未就绪、低置信度、需要追问、超时或传输错误都会回退到普通 LLM 路径；shadow 模式只记录不执行；自动预路由等待 1 秒，超时后共享 60 秒冷却并取消主进程中尚未返回的请求。
- 参数由编辑器自己的执行器解析（单位、中文字号名称、相对调整、歧义消解），而不是让决策模型凭空生成；因此被路由的操作仍走与手工编辑相同的原子命令管道。
- 设置页会展示提示预算对比（完整技能目录 vs 单个路由技能；字符按约 4 字符/token 估算，仅作为规划参考）。

### 5. 为什么这是成本与易用性的核心优势

小模型不再每一轮都背 8k 字符级别的指令，而是只拿紧凑核心、当前任务相关的指南和更少的工具；启用决策模型后，简单确定性编辑甚至可以不经主模型完成。配合按机器自动适配的 8k–32k 上下文窗口，能留出更多空间给真正的文档内容和对话。对用户而言，这意味着更低的 token 账单和更少的等待，同时不牺牲能力：无论按 token 付费使用云端服务，还是在本地运行小型模型，同一套提示词纪律都能降低日常 AI 办公的成本。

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
| **Shell** | 多标签窗口、主页、搜索、知识库管理与问答、设置、本地模型面板和集成设置。 |
| **CLI / MCP** | 无界面 `easyoffice` 命令行、智能体技能与 stdio/HTTP MCP 服务。 |

## 发布与下载

- **最新 Release：** [EasyOffice v0.3.22](https://github.com/jjkllll/easyoffice/releases/latest) —— 2026-12-30 发布。
  - `EasyOffice.Setup.0.3.22.exe`：Windows 安装包
  - `EasyOffice-0.3.22.AppImage`：Linux AppImage
  - `easyoffice_0.3.22_amd64.deb`：Debian/Ubuntu 安装包
  - `SHA256SUMS.txt`：校验和
- 当前 Release 尚未附带 macOS 安装包；可从下方源码构建，或使用 `.github/workflows/` 中的发布工作流生成。
- 源码仓库：[github.com/jjkllll/easyoffice](https://github.com/jjkllll/easyoffice)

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
- **发布：** 最新预编译 Windows 安装包与 Linux 安装包见 [GitHub Release](https://github.com/jjkllll/easyoffice/releases/latest)；macOS 可从源码构建，或使用 `.github/workflows/` 中的发布工作流生成。
