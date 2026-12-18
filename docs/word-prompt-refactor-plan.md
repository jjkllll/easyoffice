# Word（Docs）界面提示词重构方案：系统提示词 ≤ 3,000 字符

> 目标：EasyOffice Docs（Word 界面）的 AI 助手系统提示词控制在 **≤ 3,000 字符**，同时保留现有全部功能、工具与能力。可用阶段化/按需加载实现。
> 本文件只出方案，不改代码。
>
> **实施状态（2026-12-17，已按方案落地）**：Docs 常驻 system 已重写为紧凑核心 **2,715 字符**；加 runtime preamble 与语言后缀后实测 **2,807 字符（≤3,000）**。详细规则迁移到 18 个按需阶段指南（`prompt-packs.ts` + `macro-guide.ts`）；`load_capabilities` 返回阶段指南并保持工具启用；现有 41 个 Docs 工具、附件/知识库/CLI/宏工具全部保留。附件、知识库、宏、附加技能的子技能 systemPrompt 已清空（规则改走每轮上下文/阶段指南），Writer system 实测 ≤2,000。
>
> **本地决策模型已统一修正**：共享 `decision-route` 增加 1 秒快路由超时、超时后 60 秒熔断与 shadow（只记录、不执行）；Docs pre-route 与 `decide` 工具都传递 shadow 并遵守超时；修复 Docs `decide` 工具此前实际未进入工具数组/不被 `composeSkills` 分发的接线问题（新增 `withDecideTool` 并在 loop 中使用）；`docs.apply-style` 在命名样式可解析且目标明确时由宿主快速执行，`docs.text.format`（加粗/斜体/下划线/删除线/颜色）与 `docs.find-replace`（明确“把 X 改成 Y”）已加入 Docs 快速技能目录并接入宿主解析；`docs.polish`/`docs.batch-pdf` 等非确定性/批量技能明确 fallback 主 LLM；`decide` 工具描述与核心提示已更新。
>
> **真机 Electron e2e（`e2e/docs-ai-decision.spec.ts`）**：3 项全部通过（41.2s）——Docs pre-route 直接执行 `docs.set-size` 不调用主 LLM、shadow 只记录并交主 LLM、主 LLM 通过 `decide` 工具经本地决策模型完成 `docs.find-replace` 并修改文档。期间修复关键问题：`decide` 工具此前把带 execute 函数的对象放进 IPC tools 列表导致 Electron 报 `An object could not be cloned`，现只发送可序列化的 `{name,description,inputSchema}` 定义。
>
> **验证**：Docs + agent-core 定向契约测试 15 文件 240 项通过；新增 skill-params/decide 回归 2 文件 18 项通过；Docs AI 能力相关测试 36 文件 308 项通过；agent-core 全套 18 文件 279 项通过；local-models 全套 10 文件 61 项通过（含 Docs 新快速技能目录）；pipelines/docs/agent-core 类型检查通过；Docs 生产构建通过并已重新打包 `win-unpacked`（只保留最新快捷方式）。全量 Docs 734 个测试文件未跑完（耗时过长，已用相关定向回归覆盖）；大体积的 ops/html/write 等指南通过 `load_capabilities` 加载而非自动注入上下文，小体积的评论/修订/页眉页脚等与宏/CLI 指南仍按信号注入上下文，避免撑爆本地 16k 窗口。

## 1. 现状审计（实测）

当前 Docs AI 面板把 Docs 技能与附件、知识库、技能、宏等子技能组合成一条 system prompt（`composeSkills`），再加上 runtime preamble。

| 部分 | 当前字符数 | 说明 |
| --- | ---: | --- |
| Docs 核心系统提示（core-only） | **23,791** | 每个请求都发送，且已包含大量长手册 |
| ├ `apply_ops guide` | **14,472** | 主要是 op 签名、配方与纪律 |
| ├ `HTML fragment rules` | 2,264 | 其中部分规则仅 Agent 使用，Writer 也复用了整段 |
| ├ `Tool usage` | 3,752 | 工具分配、写作/选区/图片/图表/修订/新文档等 |
| ├ `Sizes, measurements and wording` | 2,020 | 字号名、长度单位、术语消歧等 |
| ├ `Intent resolution` | 620 | |
| ├ `Answer citations` | 416 | |
| └ 角色定义/开场 | 200 | |
| Docs 全部 packs 合计 | **28,954** | 触发 comments/template/notes/hdrftr/revisions/mindmap 时会继续追加到 system |
| 附件技能提示 | 694 | 每个已组合的技能都会进 system |
| 知识库技能提示 | 1,172 | 有收藏文件时生效 |
| 宏技能提示 | **2,835** | 每个请求都进 system |
| 技能/CLI 提示 | 654 | |
| Agent runtime preamble | 55 | 日期等，随会话变化 |
| **Word 组合系统提示合计** | **约 29,200** | 23,791+694+1,172+2,835+654+55（知识库启用时；未计动态媒体说明和脱敏指令，未计额外 packs） |
| 独立写作请求 `WRITER_SYSTEM` | **3,048** | 卡片写作/长文生成专用 system，单独也超过 3k |
| 语法检查 system | 约 800 | 已较短 |
| 同义词 system | 约 250 | 已较短 |

工具 payload（不属于 system prompt，但同请求发送）：Docs `AGENT_TOOLS` 共 41 个工具、描述+JSON schema 合计约 **36,076 字符**；其中 core 12 个约 **8,740 字符**。

### 1.1 本地决策模型使用现状（Docs，需一并修正/完善）

Docs 已有 preload `localModels.{decisionReady, route, routeLog}`、`createDecideSkill`（`decide` 工具）和 pre-route 入口，但当前接线是**部分正确、不完整**：

1. **技能目录与执行能力不一致**：`packages/local-models/src/skills.ts` 的 Docs 目录有 6 条（`docs.set-font`/`docs.set-size`/`docs.set-spacing`/`docs.apply-style`/`docs.batch-pdf`/`docs.polish`），而 `decide-skill.ts` 的 `WIRED_SKILLS` 只接了前 3 条；`apply-style`、`batch-pdf` 会落到“尚未接入”，`polish` 走主 LLM 窄通道。本地模型可能选中目录里存在但宿主未接入的技能，产生误导/能力落差。
2. **Shadow 未生效**：Docs `executeIntent` 只检查 `decision.enabled`，不检查 `decision.shadow`；Docs pre-route 也没有 shadow 分支。当前配置 `shadow: true` 时，Docs 仍可能直接执行本地修改（与 Slides 已修复的“只记录、不执行”行为不一致）。
3. **无超时保护**：Docs 用共享 `preRouteWithDecision`（`packages/agent-core/src/decision-route.ts`），内部 `await bridge.route(...)` 没有上限；`decide` 工具的路由调用也无上限。本地决策模型在 CPU 上实跑 30–70 秒，会长时间拖住/卡住简单操作（Slides 已有 3 秒上限，超时直接交回主 LLM）。
4. **主 LLM 没被教会用 `decide`**：Docs 当前 system prompt 完全没有提 `decide`；工具描述写了“字体、字号、行距、样式、批量转换等”，但批量转换未接入。主 LLM 不会稳定地把确定性快操作交给本地决策模型。
5. **预路由允许条件**：Docs 已限制图片/附件/技能/显示指令与发送指令不同时不做 pre-route，这一点正确；应保留，并补上 shadow/超时/仅本地可执行技能校验。

**结论**：当前超限不是微调问题，而是系统提示承担了大量工具手册/阶段说明。必须把“常驻规则”和“按场景规则”分开；否则把某几段删短会直接丢失能力说明。

## 2. 重构原则

1. **硬上限**：对“Word 组合 system prompt”定义统一口径并写测试：`runtimePreamble + 子技能 systemPrompt（含 Docs core）+ systemSuffix + 动态媒体/脱敏说明` 总字符 **≤ 3,000**。不靠只量 Docs 一段来规避。
2. **系统提示只留常驻最小规则**：身份、意图判断、读写基本纪律、核心工具路由、阶段加载入口、回答格式。
3. **详细手册全部按阶段/按需加载**：`load_capabilities` 扩展为统一阶段入口，返回该阶段规则文本到**工具结果**；由信号触发的阶段规则注入**当轮用户上下文**或工具结果，绝不写回 system prompt。
4. **零能力缺失**：所有 41 个 Docs 工具 + 附件/知识库/CLI/宏工具原样保留；工具名、参数 schema、执行逻辑、可见性规则不变。
5. **一条迁移台账**：每条现有规则有且只有一个新归属（core / 某个阶段 / 工具描述 / 动态上下文），用测试保证可达。
6. **稳定前缀优先**：core 保持固定不变，阶段规则滞后加载，便于 prompt 缓存。

## 3. 目标结构：核心 system + 阶段包 + 工具执行

```text
Word AI 请求
  system = core（预算 ≤2,600）+ runtime 动态固定项（≤400，合计 ≤3,000）
  user context = 文档块列表 + 选区 + 附件/知识库列表 +（仅当命中信号）本阶段规则块
  tools = core 工具 + 当前启用阶段的工具 + load_capabilities
  └ 阶段规则也可主动通过 load_capabilities(pack) 取到；取到后工具下一轮可用
```

### 3.1 核心 system 预算表（目标不超过 2,640，留约 360 余量，硬上限 3,000）

| 块 | 目标上限 | 内容 |
| --- | ---: | --- |
| 角色与铁律 | 170 | 文档助手；只通过工具修改文档；未要求修改时直接回答；保持用户/文档语言 |
| 意图判断 | 250 | 修改/生成/翻译/格式化 → 调用工具后 1–2 句总结；提问/字数/结构/写作咨询 → 直接回答；统计引用题面全文数据，不自己数 |
| 上下文与块读写纪律 | 400 | 每轮携带块列表/预览；预览截断先 read_blocks 全文；块索引用最新列表；选区与 `<sel>` 默认作用于选区；修改后必要时 get_document_context |
| 核心工具路由（12 工具） | 600 | 一行一工具/一类：read_blocks/get_document_context、insert_content、replace_blocks、replace_selection、apply_ops、write_document、create_document、find_replace、list_commands/run_command、print_document；说明何时用哪个，不给完整参数手册 |
| 本地决策快路径（decide） | 160 | “简单确定的文档操作（字体/字号/行距/明确样式等）且工具列表含 `decide` 时，调用 `decide(intent=用户原话)`，不要自拟参数；fallback/ask/未启用时按常规工具完成或向用户确认” |
| 阶段目录与加载规则 | 300 | 列出阶段与关键词提示；“复杂规则用 load_capabilities 取；命中的阶段工具可直接调用，规则缺失时先加载”；load_capabilities 是兜底 |
| 诚实与格式底线 | 200 | 不编造数据/来源；无占位符；真实数字须来自用户/文档/检索；附件先读再答；未知不猜 |
| 引用与收尾 | 160 | `docnav://block/N` 引用规则（只引存在块，优先标题）；全部完成后一句短总结 |
| 动态 fixed 项保留 | 400 | runtimePreamble、语言指令、媒体不可用说明（压缩为 1–2 句）、脱敏占位符说明（如有；可移入用户上下文） |
| **合计** | **~2,640** | 硬限制断言 ≤3,000（按最终拼接后的字符串长度） |

> 说明：脱敏指令、媒体不可用说明目前直接拼在 Docs `systemPrompt`；体积允许则保留在 400 余量内，若某文档标注很多标签导致超限，则把它们放到当轮用户上下文（system 仍 ≤3,000）。实现时以最终字符串实测为准。

### 3.2 阶段（capability pack）目录与归属

现有 `comments/template/notes/hdrftr/revisions/mindmap/media/layout` 阶段保留并改为“规则走工具结果/上下文”，新增 Docs 常用阶段和把子技能提示纳入阶段：

| 阶段 id | 内容 | 触发的工具/时机（自动信号 + 手动兜底） |
| --- | --- | --- |
| `ops-format` | Target 类型、setFont/setParagraphFormat/setStyle 等格式 op + `Sizes` 单位/字号/术语规则 | 格式/字体/字号/颜色/对齐/缩进/行距/标题/列表/样式等关键字；`apply_ops` 报错也可引导加载 |
| `ops-structure` | 块插入/替换/删除/移动、findReplace、selection 精准操作、list/heading 转换 | 删除/移动/替换/插入/改写/列表/结构/选区等 |
| `ops-table` | 表格行列/合并/样式、公式语言、跨表引用、单元格格式 | 表格/行列/合并/公式/计算/单元格/边框等 |
| `ops-fields` | 域、目录、书签、交叉引用、题注、updateFields | 域/目录/题注/交叉引用/书签/页码字段等 |
| `html` | HTML fragment 规则（按 Agent/Writer 裁剪） | insert_content / replace_blocks / replace_selection 需要写 HTML 的请求 |
| `write` | write_document / create_document 的长文规划、材料约束、输出形状 | 写整篇/章节/报告/翻译/新建独立文档 |
| `media` | web_search、图片搜索/生成/插入、图表插入/编辑 | 现有 media 关键字；图表、图片、联网等 |
| `comments` | 现有评论技能规则 | 现有信号 + 评论存在 |
| `revisions` | 现有修订规则/redline 摘要形状 | 现有信号 + 修订内容 |
| `template` | 现有模板填空规则 | 现有信号 |
| `notes` | 现有脚注/尾注/域工具规则（与 ops-fields 去重，保留工具 API 细节） | 现有信号 |
| `hdrftr` | 现有页眉页脚规则 | 现有信号 |
| `mindmap` | 现有思维导图规则 | 现有信号 |
| `layout` | 现有页面设置/分节/水印/文本框/样式/插图片规则 | 现有信号 |
| `macros` | 宏 JSON5/步骤/安全/复用规则（原 `Macros` skill prompt） | “宏/按钮/自动化/批量格式”等关键字，或模型展示宏相关操作前 |
| `kb` | 知识库搜索/分页读取/引用规则（原 KB skill prompt） | 有收藏文件且问题涉及其中，或显式搜索；规则也可通过工具结果返回 |
| `attachments` | 附件读取分页/图片附件/引用规则（原 attachments skill prompt） | 有附件时；规则可并入附件工具说明/上下文 |
| `cli` | 附加技能与 `run_cli` 用法（原 skills skill prompt） | 用户附加技能或要求 CLI 批处理 |

阶段指南字符预算（**不计入 system prompt**，但控制历史/上下文成本）：
- `ops-format` ≤ 2,800；`ops-structure` ≤ 2,200；`ops-table` ≤ 3,200；`ops-fields` ≤ 1,600（原 OPS_GUIDE 总数 14.5k → 约 7–8k 并去重；同时删除当前重复的公式语言两条）；
- `html` ≤ 1,500；`write` ≤ 1,000；`media` ≤ 1,200；`macros` ≤ 1,800；`kb` ≤ 900；`attachments` ≤ 450；`cli` ≤ 450；其余现有 pack 保持 0.6–1.1k 并省略冗余。

### 3.3 加载机制（复用现有 `load_capabilities`）

- **统一入口**：扩展 `load_capabilities`：`pack` 省略时返回阶段目录（id + 一句话何时用）；指定阶段时：启用该阶段工具（下一轮生效）并**在工具结果中返回该阶段完整规则文本**。阶段 sticky，保留现有 `loaded` 会话集合。
- **自动信号仍保留**：现有 `packsFor()` 的关键字/文档状态信号继续启用工具；命中时把对应阶段规则作为**本轮用户上下文中的 `<capability-guide>` 块**注入一次（不写 system，不每轮重注入）。
- **兜底**：信号漏掉时，core 明确指示模型先 `load_capabilities('<stage>')`；即使模型直接调用 `apply_ops`，工具校验错误已带 op usage 行，仍可自纠。
- **不破坏工具可见性**：媒体可用性隐藏（generate_image/analyze_media）、附件/知识库条件工具、`load_capabilities` 常驻规则不变；隐藏不等于删除。
- **阶段可合并/拆分而不改工具**：阶段只是规则文本的打包方式，工具名和 schema 不变；ops 按格式/结构/表格/域拆分，避免一次加载 14k。

### 3.4 本地决策模型接入（Docs 快路径 + LLM 的 `decide` 工具，统一完善）

**目标**：简单、可确定、宿主可验证的文档操作由本地决策模型直接路由并由宿主执行（跳过主 LLM）；其余全部交回主 LLM。主 LLM 也可主动调用 `decide(intent=用户原话)` 使用同一本地路由。

#### 3.4.1 统一行为契约（与 Slides 对齐）

- **路由只选技能，宿主执行**：本地决策模型只产出 skill 选择；参数解析、校验、修改文档都由宿主既有 ops/tools 完成，绝不让决策模型直接改文档。
- **Shadow 必须生效**：`decision.shadow === true` 时，pre-route 与 `decide` 工具都只调用 `route({..., shadow: true})` 记录路由日志，**不执行任何修改**，直接返回 fallback 交给主 LLM；与 Slides 行为一致。
- **超时上限与熔断**：pre-route 与 `decide` 的 `decisionReady + route` 默认最多等 **1 秒**（可配置）；超时/未就绪/异常/低置信/ask 一律 fallback 主 LLM，**超时后绝不执行迟到结果**。一次超时后进入 **60 秒冷却/熔断**，期间直接跳过本地路由，不再让慢模型给每个普通请求加等待；冷却结束再探测一次。
- **预路由允许条件（保持并补全）**：仅纯文本（无图片、无附件、无附加技能、displayText 与发送指令一致）且 `decision.enabled === true`；shadow 则只记录；非纯文本/禁用/未就绪直接走主 LLM。
- **`decide` 工具（主 LLM 主动调用）**：仅在决策开关启用时加入工具列表（现有动态增删保留）；工具行为同样遵守 enabled / shadow / 3s 超时。成功返回执行摘要；fallback/ask/未接入/超时/disabled 都返回明确提示，让主 LLM 用常规工具完成或向用户确认。
- **统一共享实现**：在 `packages/agent-core/src/decision-route.ts` 的 `preRouteDecision`/`preRouteWithDecision` 上补 `timeoutMs`、`shadow` 与统一 fallback；Docs 使用该共享实现。Slides 已有等价行为，后续可选将其收敛到同一 helper（至少保证两个应用规则一致）。

#### 3.4.2 Docs 技能能力矩阵（目录与执行必须一致）

| Docs 技能 | 执行方式 | 本地快路径/pre-route | `decide` 工具 | 说明 |
| --- | --- | --- | --- | --- |
| `docs.set-font` | 现有 canonical ops（宿主解析） | ✅ | ✅ | 已接入；保持 |
| `docs.set-size` | 现有 canonical ops（宿主解析，相对/字号名） | ✅ | ✅ | 已接入；保持 |
| `docs.set-spacing` | 现有 canonical ops（行距/段前段后） | ✅ | ✅ | 已接入；保持 |
| `docs.apply-style` | 宿主查文档样式表并套用命名样式 | ✅ 仅当目标样式名可解析且目标明确；否则 fallback | ✅ 同左 | 不能把“做周报/公文整体排版”这种生成式请求当成确定性快操作 |
| `docs.text.format`（已新增目录项） | 宿主把加粗/斜体/下划线/删除线/颜色等解析为现有格式 ops | ✅ 仅确定解析；否则 fallback | ✅ 同左 | 已接入；支持“取消加粗/去掉下划线”等关闭形式；无法解析时询问 |
| `docs.find-replace`（已新增目录项） | 现有 `apply_ops findReplace` / `find_replace` 工具 | ✅ 仅明确“把 X 改成 Y”且目标可解析；否则 fallback | ✅ 同左 | 已接入；支持引号/未加引号的中文“把 X 改成 Y”、引用原文与选区范围；范围不明确时按全文 |
| `docs.polish` | 文本生成（主 LLM 窄通道或主代理） | ❌ 不做本地 pre-route；交回主 LLM（或 decide 返回 fallback） | fallback 给主 LLM | 不是确定性本地操作；shadow 时绝不可调用生成/改文档 |
| `docs.batch-pdf` | 文件/CLI 批处理，需要用户选文件夹与确认 | ❌ 不做 pre-route | fallback 给主 LLM/CLI | 当前未接入；不要在工具描述里承诺“批量转换”由 decide 直接完成 |

规则：**目录中的每个 Docs 技能必须声明为“本地可执行（宿主 resolver + 现有 op/tool）”或“fallback 主 LLM”**；不允许模型选中后得到“尚未接入”的死路。宿主 resolver 或目录新增时同步补测试（目录↔执行表一一对应）。

#### 3.4.3 提示词与工具描述

- 核心 system 仅增加一条 ~160 字的快路径规则（见 3.1 预算表），不让核心膨胀。
- `decide` 工具描述（中文）改为精确范围：“把用户原话交给本地决策模型路由并执行简单确定的文档操作（字体/字号/行距/可解析样式等）；intent 逐字照抄，不要自拟参数；返回 fallback/ask 时用常规工具完成或向用户确认。”删除未接入的“批量转换”承诺。
- 本地决策模型自己的路由提示/技能目录仍在 `packages/local-models`，不进入 Word 的 3,000 字符 system prompt。
- 本地决策模型执行失败/未启用/未就绪，不视为功能缺失：主 LLM 始终保留原有 41 工具与生成长文能力。

### 3.5 writer 与其他 Word 系统提示

- `WRITER_SYSTEM` 当前 3,048（含整段 HTML_RULES）→ 拆为：写作规则（约 650）+ **writer 专用精简 HTML 输出规则**（只保留 writer 真需要的标签/表格/formula/pre/blockquote/无 wrapper/输出约束，约 900）= 约 1,550，仍 ≤3,000。Agent 专属 HTML 规则（`<img src="doc:B.I">`、`<sel>`、`<span>` 只读说明、read_blocks 语义）只留在 `html` 阶段指南中，不再塞给 writer。
- 语法检查（约 800）、同义词（约 250）已满足 3,000，可保持；若统一口径也加断言。
- 脱敏占位符说明与媒体不可用说明：若最终拼接后 system 超限，则改为本轮用户上下文内注（与阶段规则同机制），system 上限不破。

## 4. 旧规则 → 新归属映射（完整性台账）

| 现有段落/规则 | 新归属 |
| --- | --- |
| 角色定义、意图判断、回答引用、最终一句总结 | core |
| 块列表/选区/`<sel>`/截断先读全文/get_document_context | core（上下文红线）+ `ops-structure`（选区精准 op 细节） |
| insert_content、replace_blocks/replace_selection、apply_ops、write_document、create_document、find_replace、list_commands/run_command、print_document 的路由 | core 每项 1–2 行；参数细节进入对应阶段 |
| write_document 长文规划/参考材料/流式写入规则 | `write` 阶段 |
| apply_ops 事务语义、Target、op 签名、配方、已知错误 case | `ops-format` / `ops-structure` / `ops-table` / `ops-fields` 分拆 |
| 字号名、长度单位、标题/字号消歧、颜色、格式回报值、run_command/print_document 细规则 | `ops-format` + `sizes`（或直接并入 ops-format） |
| HTML fragment 全部规则 | `html` 阶段（Writer 用精简子集） |
| 评论、模板、脚注/尾注/域、页眉页脚、修订、思维导图 | 对应同名阶段（原 pack 文本迁出 system） |
| 图片/图表/联网规则 | `media` 阶段 |
| 页面设置/分节/样式/水印/文本框/插图片 | `layout` 阶段 |
| 附件提示（attachments skill） | `attachments` 工具描述/上下文；从其 systemPrompt 移除 |
| 知识库提示（KB skill） | `kb` 阶段 + 搜索/读取工具描述；从其 systemPrompt 移除 |
| 宏提示（macro skill） | `macros` 阶段；从其 systemPrompt 移除 |
| 附加技能/CLI 提示（skills skill） | `cli` 阶段/`run_cli` 工具描述；从其 systemPrompt 移除 |
| runtime 日期/语言、媒体关闭说明、脱敏说明 | 保留在动态固定项（并计入 3,000 断言） |
| 本地决策快路径与 `decide` 工具范围 | core 一句快路径规则 + `decide` 工具描述；路由/参数/宿主执行留在决策模型与 `decide-skill.ts`，不注入 system |
| 非确定性生成/批量操作（polish/batch-pdf） | fallback 主 LLM；对应 `write`/`cli`（或主代理）阶段，不承诺本地快执行 |

所有条目必须有唯一归属；测试在 `core + 各阶段指南 + 工具描述/上下文构造函数` 里断言关键锚点仍可达（参考 Slides 的迁移台账做法）。

## 5. 功能完整性保证

1. **工具零删除**：Docs 41 个工具 + `load_capabilities` + 附件 `read_attachment`、知识库 2 个、`run_cli`、宏 2 个，全部保留；媒体不可用隐藏逻辑照旧。
2. **能力语义零变化**：工具执行、校验、撤销、autosave、修订标记、保护块、附件/知识库引用、打印/命令分发都由宿主执行层维持；重构只移动规则文本。
3. **可发现性**：阶段目录在 core 中一句话列全；`load_capabilities` 无参可查；工具描述自身保留“何时用/去哪加载规则”。
4. **最坏代价**：漏触发时仅多 1 次 `load_capabilities` 调用；加载后规则与工具在本轮/后续可用，行为等价。
5. **会话成本**：阶段规则只加载一次并停留在历史/tool 输出中；不再每轮重复放进 system；prompt 缓存前缀更长。
6. **本地决策模型不减少能力**：`decide` 只是快路径/加速器；`shadow` 只记录、1 秒快路由超时 + 60 秒超时熔断、fallback/ask/未接入一律交回主 LLM 或让用户确认；主 LLM 的 41 工具与生成能力不变；目录与宿主执行能力表一一对应。

## 6. 风险与取舍

- **首次编辑多一轮加载**：小体积规则按信号注入本轮上下文；大体积 `ops-*`/`html`/`write` 指南通过 `load_capabilities` 按需加载（避免撑爆本地 16k 窗口）；漏判时 `load_capabilities` 兜底。
- **提示词缓存**：core 保持稳定放在最前，加载的 guides 只在触发时追加，不修改 core；对 cache 友好。
- **本地 16k 模型**：系统 prompt 从 ~29k 降到 ≤3k 是最大收益；但若一次加载 ops-table(3.2k)+html(1.5k)+文档上下文仍可能吃紧，所以 ops 拆成 4 个子阶段按需加载，避免一次 14.5k。
- **工具 JSON 仍是下一瓶颈**：core 12 工具 schema 约 8.7k、全量 36k；本次只解决 system prompt ≤3k。若还需降低整包，后续可做工具描述压缩/schema 按阶段加载（本次不展开，避免影响兼容性）。
- **旧断言必须更换**：`promptFor(ALL_PACKS) === AGENT_SYSTEM_PROMPT` 的字节等价测试与“pack 分割不改写”假设在新结构下不成立；改为“规则台账覆盖 + 新 system 长度 ≤3000 + 各阶段加载后行为测试”。
- **本地决策快路径误接管/卡住**：用 1 秒快路由上限 + 超时 60 秒熔断 + shadow 只记录 + 仅纯文本 + 仅宿主可执行技能几道闸避免；任何不确定一律回主 LLM，失败不会丢能力。

## 7. 分阶段实施与验收（先方案，后续实施）

| 阶段 | 内容 | 验收 |
| --- | --- | --- |
| P0 口径与守卫 | 定义 Word system 拼接函数与长度测试（含 runtime/子技能/动态说明）；记录当前 ~29.2k 作为基线 | 新测试能指出超限来源；基线锁定 |
| P1 核心重写 + Docs 阶段化 | 把 Docs core 重写为 ≤2,640 的紧凑核心（含 decide 快路径一句）；新增 `ops-format`/`ops-structure`/`ops-table`/`ops-fields`/`html`/`write`/`sizes` 阶段；扩展 `load_capabilities` 返回指南；原 packs 文本迁出 system | Docs 组合 system ≤3,000（含动态说明）；41 工具全在；旧规则台账每条有归属；格式/表格/公式/选区/模板/评论/修订/域/页眉页脚/导图/媒体/布局回归测试全通过 |
| P2 本地决策模型统一（Docs） | 共享 decision-route 补 shadow/1 秒超时 + 60 秒熔断/fallback；Docs pre-route 与 `decide` 工具接上；技能能力矩阵补齐（set-font/size/spacing/text.format/find-replace/apply-style），polish/batch-pdf 明确 fallback；目录与执行表一致；核心/工具描述同步 | shadow=true 只记录不改文档；1 秒超时内回主 LLM 且无迟到执行；超时后 60 秒冷却直接跳过本地路由；pre-route 仅纯文本；deterministic 快操作经 pre-route 与 decide 工具都能成功；非确定性/未接入技能一律 fallback；目录↔执行一致性测试通过 |
| P3 子技能提示迁出 | attachments / KB / macro / skills(CLI) 的 systemPrompt 移入阶段/工具描述/上下文；组合 system 仍 ≤3,000 | 有/无知识库、有/无附件、宏创建、run_cli 场景测试通过；system 长度断言通过 |
| P4 Writer 与收尾 | Writer system 3,048 → ≤2,000（HTML 规则按 writer 需要精简）；grammar/synonyms 纳入 ≤3,000 检查（当前已满足） | 写入长文、表格/formula 输出测试通过；所有 Word system prompt 长度断言通过 |
| P5 回归 | Docs AI 全量单测 + Electron e2e + 与之前能力对照清单（41 工具逐一冒烟或既有测试覆盖） | 无能力回归；system 严格 ≤3,000；工具调用成功率/轮次无显著变差 |

## 8. 涉及文件（仅列位置，不改代码）

- 核心提示与规则源：`apps/docs/src/renderer/ai/protocol.ts`（AGENT_PROMPT_LINES、OPS_GUIDE、HTML_RULES）
- 阶段打包与加载：`apps/docs/src/renderer/ai/prompt-packs.ts`、`docs-skill.ts`（`load_capabilities`、`systemPrompt` 拼接）
- 组合子技能：`apps/docs/src/renderer/ai/skills-skill.ts`、`apps/docs/src/renderer/macros/create-macro-skill.ts`、`packages/agent-core/src/attachments-skill.ts`、`packages/agent-core/src/knowledge-base-skill.ts`
- 本地决策模型：`packages/agent-core/src/decision-route.ts`（共享超时/shadow/fallback）、`apps/docs/src/renderer/macros/decide-skill.ts`、`apps/docs/src/renderer/macros/skill-params.ts`、`apps/docs/src/renderer/ai/AiPanel.tsx`、`apps/docs/src/preload/index.ts`、`packages/local-models/src/skills.ts`（Docs 目录）、`apps/shell/src/main/local-models/ipc.ts`（route 已支持 shadow）
- Writer：`apps/docs/src/renderer/ai/doc-writer.ts`
- 测试：`apps/docs/tests/prompt-packs.test.ts` 及 Docs AI 相关回归测试

---

**一句话总结**：把 Word 的 ~29k 常驻 system 拆成 **≤3k 的常驻核心 + 按阶段/信号加载的规则指南（放工具结果/上下文，不放 system）**，工具与执行逻辑一行不改；同时把 Docs 本地决策模型统一补齐（**shadow 只记录、1 秒超时回退 + 60 秒熔断、仅纯文本、仅宿主可执行技能、目录与能力矩阵一致**），让简单确定性文档操作走本地快路径、主 LLM 也可用 `decide(intent)` 调用；其余一律回主 LLM。配迁移台账、长度断言与能力回归验收。
