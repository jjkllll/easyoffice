# 全界面提示词 ≤3,000 与本地决策模型统一方案

> 范围：HTML、Markdown、Image、Slides 四个剩余界面，并收口已完成的 Docs、Sheets、PDF。
> 本文件只出方案，不改代码。目标：**每个界面的组合 system prompt ≤3,000 字符**；全部工具/能力不删除；详细规则走阶段指南按需加载；本地决策模型在所有界面按同一契约工作。
>
> **实施状态（2026-12-18，本轮已落地）**：
> - **提示词预算**：HTML 核心 **2,785**、组合实测 **2,937**（最坏语言后缀 2,961）；Markdown 核心 **2,686**、组合 **2,838**（最坏 2,862）；Slides 组合 **2,883**（最坏 2,967，`files-skill` 的 880 字符提示迁出）；Image 核心 **2,068**、组合 **2,123**。四个界面在最长语言后缀（法语 121 字符）下也均 ≤3,000；Docs/Sheets/PDF 同样按最长语言后缀验证（2,879/2,899/2,956；Docs 核心 2,703）。额外检查 Home 知识库问答（Shell `KbAskPanel`）：组合 system 共 **1,685**（CLI 核心 771 + create-document 859 + runtime；原 CLI workflow 2,821 已迁到按需 `load_guide(domain:"cli")`），也为 ≤3,000 达标；Home Ask 为纯问答/逐文件工具场景，无文档快捷决策技能，不接入 pre-route。
> - **工具 schema 精简**：PDF 7 个文件级操作（`set_page_size`/`crop_pages`/`extract_pages`/`split_pdf`/`split_pages`/`merge_pages`/`replace_pages`）重复的长篇不可逆警告收敛为简短描述并指向 `load_guide("pages")`，保留各工具字段语义；PDF 171 项相关测试通过。
> - **阶段指南**：HTML 新增 5 个指南（`editing`、`design`、`new-page-restyle`、`images`、`citations`）+ `load_guide`；Markdown 新增 8 个指南（`markdown-syntax`、`editing`、`images`、`frontmatter`、`template`、`writing`、`mindmap`、`citations`）+ `load_guide`；Slides 沿用既有 `load_guide` 与工作流指南；Image 已达标未新增指南。
> - **上下文迁移**：HTML/ Markdown/ Slides 的附件说明改为共享 `ATTACHMENTS_GUIDE` + 每轮 `buildContext`；HTML/Markdown 搜索说明移入 `web_search` 描述；HTML/Markdown 动态脱敏占位符说明与生图不可用说明移入 `buildContext`；全部原有工具保留（HTML/Markdown 各新增 `load_guide`）。
> - **决策模型统一**：HTML/Markdown/Image 改用共享 `withDecideTool`（可序列化定义、本地分发）；修正 `call.input.intent`；pre-route 与 decide 支持 shadow（只记录不执行）；补齐 1 秒路由超时 + 共享 60 秒冷却；Slides 的 `slidesPreRoute` 改为共享 `preRouteWithDecision`（1 秒 + 60 秒冷却），`decide` 工具从静态 `TOOLS` 提取为 `SLIDES_DECIDE_TOOL`，由共享 `withDecideTool` 仅在 enabled 时暴露（基础工具 20 个，启用时 21 个）；Docs 文案“3 秒”改为“1 秒”。
> - **候选轻量化**：`local-models` 增加 `local:false` 标记，复杂/生成技能（Docs `batch-pdf`/`polish`；Slides `deck.generate`/`page.redesign`/`media.*`、`page.delete`、`style.*`、`page.duplicate` 等）不再进入本地快速候选；`candidateSkills` 每应用上限 10 条；Slides 候选从 18 条降到 10 条，问题 JSON **541** 字符，HTML/Markdown/Image 分别为 150/147/145 字符，全部 ≤1,200。新增 `decisionState`：`/v1/systemone` 的 `state` 上限 512 字符，超长/空请求直接 fallback，不把长文本送给决策模型；router 的 `MAX_OPTIONS` 收紧为 10，与候选上限一致。
> - **请求生命周期收尾**：pre-route 为每次路由生成 `requestId`，超时后通过 `cancelRoute` 经 IPC 中止主进程的 `/v1/systemone` fetch；主进程新增 `local-models:route-cancel` 通道，所有 preload 暴露 `cancelRoute`。shadow 模式遵守冷却，并用 `shadowInFlight` 防止并发堆积。Slides 的 `ask` 现在输出候选与“请确认”提示（与其他界面一致）；Docs 的 `docs.apply-style` 加入 `WIRED_SKILLS` 以消除隐藏特判。Docs/Sheets/Slides/HTML/Markdown/PDF/Image 的设置变更监听会调用 `resetDecisionRouteState`，避免旧冷却跨设置生效；Image 面板同时刷新 `settingsRef`，使运行中启用/禁用决策模型即时生效。指南工具统一为 `load_guide`：Docs 由 `load_capabilities(pack)` 改为 `load_guide({guides: [...]})`（同时保留 `load_capabilities` 工具名与 `{pack}` 输入的兼容读取，原常量作为兼容别名保留），Slides 参数由 `groups` 改为 `guides`（保留 `groups` 兼容读取），与 HTML/Markdown/PDF/Sheets 对齐。修复 shell 宿主下 Sheets 重复注册 `shell:open-external` 的启动/打开 bug：shell 调用 `configureSheetsRuntime` 后，Sheets 的 IPC 注册跳过该通道（独立运行仍自行注册）。修复 Markdown 选中块转引用的真实编辑器缺陷：`setBlockType` 用嵌套 `.command()` 调用 `setBlockquote`，命令已应用却返回 false，导致 decide 误判失败并回退主 LLM；现改为直接链式执行各块类型转换命令。7 个界面的预路由资格统一由共享 `preRouteAllowed({enabled, images, attachments, skills, internal, displayMatches})` 计算（无对应通道的界面传缺省），Image/PDF 也显式走同一纯文本门控，避免未来扩展遗漏。
> - **验证**：类型检查 HTML/Markdown/Slides/Image/Docs/Sheets/PDF/Shell/agent-core/local-models 全部通过；HTML 全套 46 文件 379 项通过；Image 全套+local-models 通过；Slides ai-decide/slides-prompt 19 项、files-skill 5 项通过；Docs/Sheets/PDF/共享决策定向通过；新增 decisionState、超时取消、shadow 冷却、Slides ask 响应测试通过（agent-core + Slides + Docs 定向 32 项）；`preRouteAllowed` 2 项通过；Docs/Slides 指南统一后定向 39 项通过；Home Ask 提示预算与 CLI guide 14 项通过；Electron 决策 e2e 全部 7 界面 **15 项通过**（docs 3、slides 2、sheets 2、pdf 2、html 2、image 2、markdown 2）。Markdown 完整全套已通过：**82 文件通过、1 跳过，1531 项通过、7 跳过（0 失败）**（修复 `image-export` Windows 路径、`source-splice` 语料超时预算，并将 `bounded-tokenizers` 改为线性缩放比断言）。Slides 完整全套已跑完：**272 文件通过、2 跳过，3613 项通过、29 跳过**（无失败）。修复 Windows 路径断言后 `wiki-notes`/`wiki-tags` 10 项通过；Markdown 真实编辑器回归 `markdown-decide-live` + ops/macros 28 项通过。构建全部应用并重新打包 `win-unpacked`（保留单个快捷方式）。

## 1. 现状审计（实测）

### 1.1 提示词预算

统一口径：**组合 system = runtimePreamble + 所有组合子技能 systemPrompt（含动态追加说明）+ aiLangDirective**。每轮 `buildContext` 里的文档状态、选区、脱敏占位符、生成进度等属于上下文，不计入 system 文本，但**不得再拼进 system**。

| 界面 | 主 skill systemPrompt | 其他 system 子技能/动态 | runtime+语言 | 组合估算 | 结论 |
| --- | ---: | --- | ---: | ---: | --- |
| Docs | 2,715（核心，已带阶段指南） | 0（附件/KB/宏等已迁出） | ~92 | **~2,807** | ✅ 已达标 |
| Sheets | 2,723 | 0（附件/合并/搜索/图片已迁出，脱敏在上下文） | ~92 | **~2,815** | ✅ 已达标 |
| PDF | 2,780 | 0（生图不可用说明已在上下文） | ~152 | **~2,932** | ✅ 已达标 |
| HTML | **7,420** | files-skill **1,023** + search-skill **244** + 动态脱敏说明（`placeholderInstruction` 随文档追加，可变，可能数百到数千） | ~92 | **~8,800+** | ❌ 超 3k |
| Markdown | **7,901** | search-skill **244** + `IMAGE_GEN_OFF_NOTE` ~205 + 动态脱敏说明（追加到 system，可变） | ~92 | **~8,450+** | ❌ 超 3k |
| Slides | **2,791**（`prompts/system.md`，已有 `load_guide` 阶段指南） | files-skill **880**；脱敏/媒体不可用说明已正确放在 `buildContext` | ~92 | **~3,763** | ❌ 超 3k |
| Image | **1,834** | 无其他 system 子技能 | ~55 | **~1,889** | ✅ 已达标 |

说明：
- Docs/Sheets/PDF 已按各自方案完成重构、测试与打包，本轮只需按统一契约做收尾检查（见 §3.6）。
- HTML 与 Markdown 超预算的主要原因是：**规则本身写在常驻 system**，且附件/搜索/动态脱敏说明继续拼进 system。
- Slides 的 `system.md` 已经是“常量核心 + `load_guide`（op groups + `create/edit_script/media/data/print_style`）”结构，只差把 `files-skill` 的 880 字符 system 提示迁出到每轮上下文，组合即可回到 ~2,880（≤3,000）。
- Image 已在预算内，**无需为了重构而硬拆阶段指南**；只需把 `decide` 快路径一句补进核心，并统一决策模型接线。

### 1.2 本地决策模型使用审计

| 界面 | 工具暴露方式 | 执行分发 | 参数读取 | shadow | 超时/熔断 | 预路由条件 | 结论 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Docs | `withDecideTool`（仅可序列化定义） | 本地拦截 | `call.input.intent` | 支持（pre-route + decide） | 共享 1s + 60s 冷却 | 纯文本等条件（已做） | ✅ 基本正确；仅提示文案仍写“3 秒”，建议改“1 秒” |
| Sheets | `withDecideTool` | 本地拦截 | `call.input.intent` | 支持 | 共享 1s + 60s 冷却 | 纯文本等条件（已做） | ✅ 正确 |
| PDF | `withDecideTool` | 本地拦截 | `call.input.intent` | 支持 | 共享 1s + 60s 冷却 | 含技能/附件检查 | ✅ 正确 |
| HTML | `withExtraTool` 直接挂 `decide` 对象 | **未拦截**；`withExtraTool` 只加工具不执行 decide，`composeSkills` 会报 Unknown tool；工具对象含执行函数，跨 IPC 不可克隆 | **错读 `call.args.intent`** | 无；pre-route 不传 shadow | 无，decide 内部 `await route` 无上限 | 已检查图片/附件/技能/队列/displayText | ❌ 需修复 |
| Markdown | `withExtraTool` 直接挂 `decide` 对象 | **未拦截**，同上 | **错读 `call.args.intent`** | 无 | 无 | 检查技能/displayText，未检查队列等 | ❌ 需修复 |
| Image | `imageSkill.tools.push(decide)` | **未拦截**；push 进动态 getter 得到的数组可能丢/污染 | **错读 `call.args.intent`** | 无 | 无 | 只判断 enabled，未显式纯文本条件 | ❌ 需修复 |
| Slides | 静态 `TOOLS` 中始终包含 `decide`；同时在 `executeTool` 处理 | 有本地分发 | 正确读 `call.input.intent` | 支持（自定义 `slidesPreRoute`） | **自建 3 秒超时，无 60 秒冷却**；未走共享 `preRouteWithDecision` | 有 allowed 传入，需核对纯文本条件 | ⚠️ 可工作但未统一；`decide` 暴露不随 enabled 切换 |

其他发现：
- HTML/Markdown/Image 的 `decide` 对象都带 `executeTool`/`executeIntent` 函数，直接塞进模型工具列表违反 Electron IPC 可克隆约束（Docs/Sheets/PDF 已通过 `withDecideTool` 规避）。
- HTML/Markdown/Image 的 `create*DecideSkill` 类型签名仍是 `{ name, args }`（`executeTool(call: { name: string; args: Record<string, unknown> })`），与 `AgentToolCall.input` 不一致；必须统一为 `AgentToolCall` 并读取 `call.input.intent`。
- HTML/Markdown/Image 的 `preRoute` 调用 `preRouteWithDecision` 未传 `shadow`；即使配置了 `shadow: true`，本地决策模型仍可能直接执行。
- Slides 的 `QUICK_SKILLS` 有 13 条，而本地 `SKILL_PACKS` 有 **18** 条。未在快速执行表的包括 `slides.page.delete`、`slides.deck.generate`、`slides.page.redesign`、`slides.media.generate`、`slides.media.analyze`（后四者本来就是复杂/生成类，应明确不进入本地快速候选；`page.delete` 需决定是否接入）。
- 技能目录与执行不一致会导致本地模型把请求判给一个并不会执行的技能，再靠 fallback 交回主 LLM；功能不丢，但浪费一次路由并产生“尚未接入”文案。统一后目录只放**可执行快速技能**，复杂请求直接返回 none，由主 LLM 处理。

### 1.3 决策模型请求预算（实测问题 JSON，不含 state）

| 界面 | 候选技能数 | `buildSkillQuestion` JSON 字符 | 每条 `when` 上限 |
| --- | ---: | ---: | ---: |
| Docs | 8 | 532 | 47 |
| Sheets | 6 | 402 | 31 |
| PDF | 3 | 256 | 34 |
| HTML | 1 | 150 | 25 |
| Markdown | 1 | 147 | 25 |
| Image | 1 | 145 | 17 |
| Slides | 18 | 851 | 29 |

当前都不超过 1,200，但 Slides 候选 **18 > 10**；统一后限制候选 ≤10、每条 `when` ≤80，决策请求（state 截断 512 + questions + 包装）整包目标 ≤1,200 字符。决策请求只发：用户原话 + 当前应用候选快速技能的 `id/label/when` + `none` 逃生项；**绝不发送**主 system、阶段指南、工具 schema、会话历史。

## 2. 总原则

1. **组合 system 硬上限 3,000**：每个界面新增预算测试，统计 `runtimePreamble + 所有组合 skill.systemPrompt + aiLangDirective`，动态说明全部不算在 system 内（改到 `buildContext`）。
2. **常驻核心 ≤2,600–2,800，细节进阶段指南**：新增/复用 `load_guide`；核心写“何时用哪个工具、先读后写、安全底线、`load_guide` 入口、`decide` 快路径、引用格式”，详细字段/流程/错误防呆放指南。
3. **能力零删除**：每个界面现有工具、执行路径、确认/撤销/保存语义全部保留；只迁移说明文字。
4. **按需上下文**：附件说明、脱敏占位符说明、生图不可用说明、生成进度等一律走 `buildContext`，不进 system。
5. **本地决策优先但不强迫**：简单确定性操作先本地决策，超时/低置信/未接入/复杂生成交回主 LLM；主 LLM 也可调用 `decide`。shadow 只记录。

## 3. 分界面提示词与决策模型方案

### 3.1 HTML（当前组合 ~8.8k+ → 目标 ~2,700）

**核心 system（目标 ~2,400–2,600）保留：**
- 角色：单文件 HTML 设计型编辑器；HTML 源码是唯一事实来源，通过工具编辑。
- 读前纪律：上下文列 `line-range sid tag "preview"`；精确内容用 `read_source`；`str_replace.old` 必须唯一匹配，不能猜未读文本。
- 编辑路由：`apply_ops`（sid 单元素：`replace_element`, `set_text`, `set_inner_html`, `set_attr`, `set_style`, `insert_html`, `remove`, `move`；`str_replace` 用于分散文本/CSS/script；重复结构用 sid 或 sid 作用域）；同批相关改动一次 `apply_ops`，原子失败则修正后整批重发；文档被外部改动时重读重规划。
- 设计底线：--brief-* 设计变量、色彩对比、布局变化、真实数据/内联 SVG 图表/真实 table、响应式、不裁掉用户图片；不随意加外部脚本/CDN；只做用户要求。
- 创建/重构路由：开放权衡先 `ask_clarification`；`plan_page`（new/redesign/restyle/extract）→ 系统生成页面；内容优先请求走 `write_document`；`.docx_friendly` 条件；`plan_page` 前需要时 `web_search`。
- 图片路由：`search_images` + `apply_ops` 放 URL / `generate_image`；已有图片用 sid 的 `set_style`/`set_attr` 处理展示，不改 src；附件用 `attachment://<file name>`；禁止 base64；不重新键入未读 src。
- 引用/对话：`[label](htmlnav://sid/N)`，只引用存在的 sid；问题直接回答不编辑；回复简短。
- 阶段入口：复杂操作前 `load_guide(names)`；`decide` 快路径一句：若工具列表含 `decide` 且是简单确定性操作（如明确全文查找替换），调用 `decide(intent=<原话>)`，不拟参数，fallback/ask 用常规工具。

**新增阶段指南（`apps/html/src/renderer/ai/guides.ts` + `load_guide` 工具）：**
| 阶段 | 承接内容（从当前 SYSTEM_PROMPT 完整迁移） |
| --- | --- |
| `editing` | 完整 apply_ops/str_replace 规则、原子批处理、sid/重复标记、读前规则、不要重排/改属性/触碰无关 markup、外部变更重读 |
| `design` | 完整设计规则：hero/层级/强调色/--brief-* 变量/背景情绪/布局变化、卡片表面、真实数据/SVG 图表/table、响应式、用户图片不裁剪 |
| `new-page-restyle` | 完整 questionnaire → brief → plan_page 流程、内容优先 write_document、已有 brief/提取 brief、restyle/css 变量/结构不变/外部 CSS 框架限制、docx-friendly 全部规则、web_search 归因 |
| `images` | HTML 图片完整规则：search_images/generate_image、attachment://、禁止 base64、既有图片只改展示、不重写 data: src |
| `citations` | htmlnav 引用完整说明（可留在 core 一句 + 指南展开） |

**移出 system 的动态/子技能说明：**
- `html-skill` 中 `SYSTEM_PROMPT` 不再追加 `placeholderInstruction`；把脱敏占位符说明移入 `buildContext`（和 Sheets/PDF/Slides 一致；没有 span 的文档不追加）。
- `files-skill` 的 `FILES_SYSTEM_PROMPT`（1,023）：`systemPrompt: ''`；附件列表存在时使用 agent-core 共享 `ATTACHMENTS_GUIDE` + 本界面附件列表进 `buildContext`；HTML 的 `attachment://` 放置说明放共享指南/上下文与工具描述。
- `search-skill` 的 244 字符说明：`systemPrompt: ''`；归因/不编造要求并入 `web_search` 工具描述（和 Sheets 做法一致）。
- 工具零删除：`get_outline`, `read_source`, `apply_ops`, `ask_clarification`, `plan_page`, `write_document`, `search_images`, `generate_image`、附件 `read_attachment`、搜索 `web_search` 全部保留；仅新增 `load_guide` 与按启用条件暴露的 `decide`；`generate_image` 的可用性过滤保持。

**HTML 决策模型修复：**
- 用共享 `withDecideTool` 替代 `withExtraTool` + 裸 `decide` 对象：tools 中只放 `{name, description, inputSchema}`；本地拦截 `decide` 执行；仅 `decision.enabled` 时出现。
- `executeTool` 改为 `AgentToolCall` 签名并读 `call.input.intent`。
- pre-route 传入 `shadow: settings.localLlm.decision.shadow === true`；`decide` 内部也支持 `decisionShadow`（只记录、返回 fallback）。
- `decide` 内部路由加 1 秒超时（`DECISION_ROUTE_TIMEOUT_MS`），与共享 pre-route 的 1 秒 + 60 秒冷却一致；超时不执行迟到结果。
- 目录/执行一致性：目前 HTML 快速技能只有 `html.replace-text`；保留并接入 shadow/timeout/序列化修复。其他 HTML 操作（改样式、plan_page、生成页面、图片编辑）继续主 LLM；`load_guide`/prompt 明确该范围。

### 3.2 Markdown（当前组合 ~8.45k+ → 目标 ~2,700）

**核心 system（目标 ~2,400–2,600）保留：**
- 角色：Markdown 写作助手；通过顶层 block 0-based index 的工具有读写。
- 读前/索引：上下文列出 `index | type | preview`，预览截断用 `read_blocks`；`apply_ops` 一批有序操作，批内索引都基于调用前文档；新增/删除/移动块后刷新 `get_document_context`；外部变更重读。
- 选区默认：状态中有选区时“润色/翻译/缩短/改成标题”等默认作用于选中块（`target:"selection"`），明确要求才扩到全文。
- 编辑路由：小范围原地修正优先 `replaceText`；字符级样式用 `setStyle` + find，链接用 `setLink`；格式/结构优先结构操作（`setBlockType`, `toggleList`, `moveBlocks`, `editTable`, `insertTable`, `insertHorizontalRule`）；整段重写 `replaceBlocks`，新内容 `insertContent`；图片 `image_search`→`insert_image` 或 `generate_image`（需已保存位置）；frontmatter 用 `read_frontmatter`/`setFrontmatter`；模板用 `replaceText` 填充、缺失值集中询问；长文 `write_document`；心智图 `generate_mindmap`；引用 `mdnav://block/N`；问题直接回答、回复简短。
- 难例底线一句话：只写合法 GFM + 数学/mermaid/wavedrom，不写 HTML，不能表达的样式不伪造（详见 `markdown-syntax` 指南）。
- 阶段入口：`load_guide(names)`；`decide` 快路径一句：简单确定性操作（selected→引用等）用 `decide(intent=原话)`，fallback/ask 走常规工具。

**新增阶段指南（`apps/markdown/src/renderer/ai/guides.ts` + `load_guide` 工具）：**
| 阶段 | 承接内容 |
| --- | --- |
| `markdown-syntax` | 完整 `MARKDOWN_RULES`（允许语法、数学、mermaid、wavedrom、禁止 HTML/非 GFM 扩展、脚注、无颜色字体对齐、用结构表达强调） |
| `editing` | 完整编辑规则（预览/read_blocks/apply_ops/选区默认/replaceText vs 结构操作/索引刷新/外部变更/文档样式处理） |
| `images` | 图片规则（image_search/insert_image、generate_image、必须先保存、无保存位置时询问） |
| `frontmatter` | frontmatter 规则（读取、setFrontmatter 替换整块、只传 YAML 内部文本、空串移除） |
| `template` | 模板填空规则（方括号/{{}}/下划线占位符扫描、列出索引、replaceText 保留格式、一次性询问缺失值、日期 locale、不动占位符以外文本） |
| `writing` | write_document 新文档规则（plan 标题/章节/要点/语气/目标长度、表格/任务列表/引用块、不编造事实/数字、web_search 归因） |
| `mindmap` | generate_mindmap 完整规则（一次调用、树结构层级、2-5 子节点/2-4 层、短标签、block 引用、只引用存在索引、只回复一句、卡片插入按钮说明） |
| `citations` | mdnav 引用展开规则 |

**移出 system：**
- `IMAGE_GEN_OFF_NOTE` 从 `systemPrompt` 移到 `buildContext`（生图不可用时工具列表仍过滤 `generate_image`）。
- `placeholderInstruction` 脱敏说明移到 `buildContext`。
- `search-skill` 的 244 字符说明移入 `web_search` 工具描述，`systemPrompt: ''`。
- 工具零删除：`get_document_context`, `read_blocks`, `apply_ops`, `write_document`, `image_search`, `insert_image`, `generate_image`, `read_frontmatter` 及搜索/附件能力全部保留；新增 `load_guide` 与可用的 `decide`。

**Markdown 决策模型修复：**
- 同 HTML：共享 `withDecideTool`、修正 `call.input.intent`、去掉直接放入的含函数对象；仅 enabled 时暴露。
- pre-route + decide 均支持 shadow（只记录不执行）；1 秒超时 + 共享 60 秒冷却（pre-route 已共享，decide 内部补齐）。
- 纯文本条件补全：无附件/无技能/队列内部消息/displayText 与 instruction 不一致时不 pre-route。
- 目录/执行一致：`markdown.quote`（选中转引用）已接入；其他 Markdown 操作（写作、改写、图片/心智图/模板/表格）保留主 LLM；目录仅保留实际快速技能，避免本地模型选中后“尚未接入”。

### 3.3 Image（当前组合 ~1,889 → 目标保持 ≤2,000，无需硬拆指南）

- **提示词**：`SYSTEM_PROMPT` 1,834 已低于 3,000；保留现有核心规则（每编辑立即生效且可撤销/破坏性意图先说一句/photo_info 与参数不臆造/用户语言映射/导出预填不虚报/未覆盖能力用 `list_commands` + `run_command`/图层规则/回答用户语言）。
- 为统一决策模型，在核心加一句：`decide` 可用且是简单确定操作（如旋转/旋转并增强）时用 `decide(intent=原话)`，fallback/ask 用常规工具。
- 检查是否有动态追加到 system 的说明；有则移到 `buildContext`。当前预算已够，**不新增阶段指南**（避免为一致性增加工具面和上下文开销）；如未来核心增长超过 ~2,500 再拆 `guides`。
- 工具零删除：所有图片工具/命令包装（`list_commands`, `run_command`, `photo_*`, 图层/调整/滤镜/裁剪/导出/撤销/重置等）全部保留。

**Image 决策模型修复：**
- 去掉 `imageSkill.tools.push(decideToolRef.current as never)`；改用共享 `withDecideTool`，只暴露可序列化定义并拦截执行，仅在 enabled 时出现；避免污染动态 tools 数组。
- `executeTool` 读 `call.input.intent`（修复 `call.args`）。
- `preRoute` 传入 shadow；`createImageDecideSkill` 支持 `decisionShadow`（只记录、fallback）。
- `decide` 内部路由 1 秒超时 + 共享冷却；预路由条件显式为纯文本（图片面板当前无附件，但保留检查，防止未来扩展）。
- 目录/执行一致：`image.rotate-enhance` 是唯一快速技能且已接入；其余编辑/图层/滤镜/裁剪/导出由主 LLM 处理；目录保留一条即可。

### 3.4 Slides（当前组合 ~3.76k → 目标 ~2,880）

**提示词**：
- `system.md` 已是 2,791（含 `load_guide` 的 op groups 与工作流指南：`create`、`edit_script`、`media`、`data`、`print_style`），**保留其内容和阶段体系**；脱敏/媒体不可用/进度说明已在 `buildContext`。
- 把 `files-skill` 的 `FILES_SYSTEM_PROMPT`（880）清空/迁出：`systemPrompt: ''`，附件列表存在时用共享 `ATTACHMENTS_GUIDE` + 本界面附件列表进 `buildContext`；`attachment://` 插入图片规则已在 system/工具/指南里，不丢。
- 组合后预计 2,791 + runtime 55 + 语言约 37 = **~2,883 ≤3,000**；建议同时留 ~150 字符余量（若动态追加或语言后缀变长，可再压缩 system.md 但保持指南入口）。
- 工具零删除：保留 `TOOLS` 全部工具、`load_guide`、附件/搜索能力；`decide` 改为仅启用时暴露（见下）。

**Slides 决策模型统一：**
- 不再使用自建 3 秒 `slidesPreRoute`：改用共享 `preRouteWithDecision`（1 秒超时 + 60 秒冷却）与 `withDecideTool`；`decide` 工具从静态 `TOOLS` 中按 enabled 条件暴露，执行仍走 `executeSlidesIntent`/本地工具分发，参数读取 `call.input.intent` 保持。
- shadow 只记录不执行；超时/ask/fallback 返回 null，主 LLM 继续。
- 纯文本预路由条件统一检查（无附件/无技能/队列内部消息/displayText 不一致不触发）。
- 目录/执行一致与候选裁剪：
  - 本地候选**只保留可执行快速技能**；复杂/生成类 `slides.deck.generate`、`slides.page.redesign`、`slides.media.generate`、`slides.media.analyze` 从本地 `SKILL_PACKS` 候选中移出（或标记非 quick），直接由主 LLM 处理；它们的功能和工具不变。
  - `slides.page.delete` 目前目录有但 `QUICK_SKILLS` 无：二选一并统一——若要保留为快速技能，接入 `executeSlidesIntent` 的显式页号/当前页删除（不可猜页，需确认时 fallback）；否则从本地候选中移除，避免“尚未接入”。
  - 快速技能候选控制在 **≤10** 条（当前连 18 条，问题 JSON 851 字符）；超出时按常用度/上下文优先级排序，保证决策请求整包 ≤1,200 字符。
  - 每条候选 `when` ≤80 字符；参数仍由 `slides-decide` 确定性解析，无法解析时 fallback/ask。

### 3.5 全界面决策模型统一契约

```text
用户纯文本发送（无附件/无附加技能/非队列内部消息/displayText 一致）
  ├─ decision.enabled && decision.shadow ──→ 后台 route({shadow:true}) 只记录，不阻塞；主 LLM 继续
  ├─ decision.enabled && !shadow ──→ preRouteDecision（decisionReady 检查 → 1s 超时 → 共享 60s 冷却）
  │      ├─ 路由到快速技能 → 宿主确定性解析参数 → 执行 → handled，跳过主 LLM
  │      └─ ask / fallback / 无快速技能 / 参数不足 / 超时 → null，主 LLM 继续
  └─ 主 LLM 路径：模型可调用 decide(intent=用户原话) → 本地决策路由 + 宿主解析执行
         └─ decide 返回 fallback/ask/disabled/shadow/unsupported/超时 → 模型用常规工具或问用户
```

统一要求：
1. **决策模型首先被尝试**（仅限简单快速操作）：它是主 LLM 之前的快速路径，不是唯一路径；复杂/生成/不可逆/需确认操作直接由主 LLM 处理。
2. **主 LLM 也可调用本地决策模型**：`decide` 工具在 enabled 时出现，核心 prompt 一行说明；只传用户原话，不臆造参数。
3. **Shadow 语义一致**：`shadow: true` 只调用 route 记录，不执行任何编辑；pre-route 和 `decide` 两处都要遵守（Docs/Sheets/PDF 已做，HTML/Markdown/Image 修复，Slides 统一）。
4. **超时/冷却一致**：共享 `DECISION_ROUTE_TIMEOUT_MS = 1,000`、`DECISION_ROUTE_COOLDOWN_MS = 60_000`；`decide` 内部路由也受 1 秒上限约束；超时后不执行迟到结果；提示文案统一写“1 秒”。
5. **工具暴露一致**：所有界面使用共享 `withDecideTool`；只暴露 `{name, description, inputSchema}`；调用走本地 `executeTool` 拦截，绝不把执行函数放进模型工具列表。
6. **参数读取一致**：所有 `executeTool` 使用 `AgentToolCall` 并读 `call.input.intent`；参数由各界面宿主 resolver 确定性解析，解析不了就 ask/fallback，不让决策模型生成参数。
7. **预路由条件一致**：仅决策 enabled/ready、纯文本、没有附件/图片/附加技能、非队列内部协议、displayText 与 instruction 一致时才自动 pre-route；否则直接主 LLM。
8. **决策请求轻量一致**：`/v1/systemone` 仅发送用户原话（state 截断 ≤512）+ 当前应用快速技能候选（≤10 条、`id`/label/one-line when ≤80）+ `none` 逃生项 + 固定短指令；不发送主 system/阶段指南/工具 schema/历史；移除未使用的 `danger` 问题。整包（state + 计划问题 + 全部候选）实测 0.5–1.6 K 字符、≤3.5 KB，上限 **4 KB**（`SYSTEMONE_LIMITS.routingBytes`，超限即回退主 LLM）；文件重排整包上限 **24 KB**（`rerankBytes`）。两个上限由 `packages/local-models/tests/decision-budget.test.ts` 与 `apps/shell/tests/file-index-decision.test.ts` 全界面守卫。
9. **目录/执行一致**：本地 `SKILL_PACKS` 只保留每个界面**实际可执行**的快速技能；复杂/生成/narrate 技能不进入本地候选，由主 LLM 按原能力处理；每个快速技能必须同时有宿主参数解析与执行路径，不留“尚未接入”死路（或一律在路由前过滤）。

### 3.6 Docs / Sheets / PDF 收尾统一项

- Docs：`decide` 文案从“3 秒”改为“1 秒”；确认 `docs.apply-style` 特殊分支与 `WIRED_SKILLS` 的实际能力表一致；`docs.batch-pdf`、`docs.polish`（narrate/macro）不作为本地快速候选或保持明确 fallback 文案，不出现死路；其余 `withDecideTool`/shadow/冷却已正确。
- Sheets：已正确，无需改动功能；只做统一回归检查（预算、`withDecideTool`、shadow、1 秒/60 秒、候选 ≤10/≤1200）。
- PDF：已正确，无需改动功能；同样纳入统一回归检查。
- 所有界面统一预算测试口径与决策契约测试（共享 helper/测试模式）。

## 4. 决策技能矩阵（统一后）

| 界面 | 本地快速候选（进入决策模型） | 明确由主 LLM 处理（不进入候选） |
| --- | --- | --- |
| Docs | `set-font`, `set-size`, `set-spacing`, `text.format`, `find-replace`, `apply-style`（按现有实现） | `batch-pdf`, `polish`（生成/批量），其余工具 |
| Sheets | `freeze-header`, `header-format`, `text.format`, `number-format`, `alignment`, `find-replace`（6 条全接入） | 其他表格操作 |
| PDF | `rotate-all`, `rotate-pages`, `delete-pages`（3 条全接入） | 不可逆页操作、表单/图片/批注/文本/新建文档等 |
| HTML | `replace-text`（1 条） | 设计/plan_page/生成/图片/样式编辑等 |
| Markdown | `quote`（1 条） | 写作/改写/图片/心智图/模板/表格等 |
| Image | `rotate-enhance`（1 条） | 调整/滤镜/裁剪/图层/导出等 |
| Slides | 现有 13 条快速技能中保留下来的（并处理 `page.delete`），裁剪到 **≤10** 条 | `deck.generate`, `page.redesign`, `media.generate`, `media.analyze` 及所有复杂/生成操作 |

## 5. 分阶段实施与验收

| 阶段 | 内容 | 验收 |
| --- | --- | --- |
| P0 预算守卫 | 为 HTML/Markdown/Slides/Image 等每个界面加组合 system 长度测试（含 runtime、语言后缀、所有子技能、动态说明不进 system）；锁定当前基线 | 测试能报出超限来源；四界面目标 ≤3,000；已达标界面不得回退 |
| P1 HTML | 重写核心 ~2.4–2.6k；新增 `guides.ts`（editing/design/new-page-restyle/images/citations）+ `load_guide`；files/search/动态脱敏移出 system；49/全部工具保留；阶段锚点测试 | 组合 system ≤3,000；原提示规则在 core/guides/context/tools 中可达；类型与现有测试通过 |
| P2 Markdown | 重写核心 ~2.4–2.6k；新增 7 个阶段指南 + `load_guide`；IMAGE_GEN_OFF_NOTE/脱敏/search 移出 system；工具保留 | 同 P1；所有 MARKDOWN_RULES、frontmatter/模板/写作/心智图/图片规则可从指南恢复 |
| P3 Slides | 清空 files-skill system 提示，附件说明走共享上下文；确认 system+files+runtime+语言 ≤3,000（目标 ~2,880） | 组合预算测试通过；原花 `load_guide` 指南与工具不丢失 |
| P4 决策统一 | HTML/Markdown/Image 用共享 `withDecideTool`；修正 `call.input.intent`；pre-route + decide shadow、1s 超时 + 共享 60s 冷却；纯文本条件补全；Slides 换用共享 pre-route/withDecideTool；目录只留快速技能、候选 ≤10；`slides.page.delete` 二选一收口；Docs 文案统一 | 各界面 shadow 只记录；正常 pre-route 与主 LLM 调 decide 均可执行；超时不执行迟到结果；工具定义可 JSON 序列化；无“尚未接入”候选死路 |
| P5 决策预算 | 所有决策请求统一受 `SYSTEMONE_LIMITS` 约束：state≤512、候选≤10、when≤80、摘录≤1,200、整包路由 ≤4 KB、整包重排 ≤24 KB；`buildSystemOneRequest` 同时校验问题格式（空集合 / 未知类型 / 无选项 / 空 levels 直接拒绝）；确认 `/v1/systemone` 不携带主提示/指南/schema/历史 | 8 个界面的短句与 512 字长意图全部 ≤4 KB（实测 2.5–3.5 KB）；CJK 摘录重排 ≤24 KB；格式非法请求被拒绝；Slides 18→≤10 |
| P6 回归与打包 | 全界面 AI 定向测试（prompt/guide/decision/工具）；Electron e2e（若环境允许）；类型检查、构建、重打包与快捷方式 | 无能力回归；≤3,000 与决策契约全部通过 |

## 6. 能力完整性清单

1. **所有现有工具保留**：HTML 8 个文档工具 + 附件 `read_attachment` + `web_search`；Markdown 8 个工具 + 搜索；Image 全部 `photo_*`/命令/图层工具；Slides 全部 `TOOLS` 与 `load_guide`；Docs/Sheets/PDF 原有工具/能力不动。
2. **执行语义不变**：确认卡、撤销/重做、保存、选区、页码/块索引、图片替换、表单、文档生成管线均不改。
3. **规则不丢**：每个迁移段落都有 core/guide/context/tool-description 归属，并用锚点测试检查（如文字编辑删除占位、Markdown 语法限制、HTML 设计变量、Slides 数据/脚本/媒体指南）。
4. **决策模型不减少能力**：本地只加速简单确定性操作；复杂请求由主 LLM 原路径处理；失败一律 fallback，无死路。
5. **预算硬约束**：各界面组合 system ≤3,000；决策模型请求 ≤1,200 且不含主提示/schema。

## 7. 风险与取舍

- **多一轮指南加载**：核心保留阶段入口和常用提示；指南结果留在工具历史，不塞进 system；本地 16k 上下文下按需加载，避免一次性灌入多份长指南。
- **工具 schema 仍大**：HTML/Markdown/Image/Slides 的工具描述/schema 体积不在本次 3,000 system 范围内，后续可单独压缩。
- **本地决策延迟**：共享 1 秒超时 + 60 秒冷却保证慢机器不拖累每轮；Slides 原先 3 秒会拖慢，统一后更快。
- **复杂/生成技能不本地路由**：减少候选和误路由；主 LLM 仍能通过工具完成（不损失能力）。
- **动态内容**：脱敏/生图不可用/附件/进度必须留在 `buildContext`，防止重新撑破 3,000；预算测试覆盖无动态与有动态两种组合口径。

---

**一句话总结**：HTML/Markdown 需把 ~7.4k/7.9k 常驻系统提示拆成 ≤3k 核心 + `load_guide` 阶段指南，附件/搜索/脱敏/生图说明迁入上下文或工具描述；Slides 只需把 `files-skill` 的 880 字符迁出即可回到 ≤3k；Image 已在预算内。所有界面统一使用共享 `withDecideTool`、`call.input.intent`、shadow 只记录、1 秒超时 + 60 秒冷却、纯文本预路由；本地决策模型优先尝试简单确定操作，主 LLM 也能通过 `decide` 调本地，决策请求只发 ≤512 用户原话 + ≤10 条短候选（整包 ≤1,200），复杂/生成操作交回主 LLM，功能与工具一个不少。
