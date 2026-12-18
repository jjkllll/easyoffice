# 表格（Sheets）界面提示词重构方案：系统提示词 ≤3,000 字符 + 本地决策模型统一

> 目标：EasyOffice Sheets（表格/Excel 界面）的组合系统提示词 **≤3,000 字符**，同时保留全部功能、工具和本地决策能力；按阶段/按需加载重构，可增加阶段。
> 本文件只出方案，不改代码。
>
> **实施状态（2026-12-18，P0–P3 已落地）**：Sheets 常驻 base 提示已重写为紧凑核心 **2,723 字符**，加 runtime preamble 与语言后缀实测 **2,815 字符（≤3,000）**；新增 `workflow` / `operations` / `output` / `discipline` 4 份按需指南，原 base 的长操作总览、批处理/纪律、打印/创建文档规则迁入指南；附件/合并/搜索/图片子技能 `systemPrompt` 已清空（附件规则走共享上下文，合并规则仅在附件为表格时进上下文，搜索/图片/add_image 规则进工具描述与 `shape-image` 指南；脱敏占位符说明移入每轮 `buildContext`）。
>
> **Sheets 本地决策模型已修复并扩展**：新增共享 `withDecideTool`（agent-core `decide-tool.ts`，Docs 复用）；修复 Sheets `decide` 工具此前未真正进入工具数组、含执行函数触发 IPC `could not be cloned`、`call.args.intent` 参数名错误；pre-route 与 `decide` 均支持 shadow（只记录）与 1 秒超时 + 60 秒熔断；新增 `sheets.text.format` / `sheets.number-format` / `sheets.alignment` / `sheets.find-replace` 4 个确定性快速技能并接入宿主 resolver（`skill-params.ts` 修正 `horizontalAlign` / `fillColor` 字段名，使用冻结选区或显式 A1 范围）；核心 prompt 加入 `decide` 快路径一句；修复 `sheets.header-format` 旧字段名；本地决策模型请求移除未使用的 `danger` 问题。
>
> **决策模型提示轻量化**：不发送主 system/指南/tool schema；仅发用户原话 + 当前应用候选技能 label/when + none 逃生项；Sheets 候选 6 条时问题 JSON 实测 **402 字符**（目标 ≤1,200），每条 `when` ≤80 字符，候选 ≤10。
>
> **验证**：Sheets 类型检查通过；新增 `prompt-budget.test.ts`（5 项）与 `decide-skill.test.ts`（8 项）通过；Sheets + Docs/shared 定向测试（prompt-budget、decide-skill、redact-actions、sheet-nav、merge-skill、image-skill、workbook-skill-tools、macros-sheets、agent-core pre-route、Docs decide-skill）**10 文件 174 项全部通过**；local-models 全套 10 文件 62 项通过；Sheets/Docs/Shell 类型检查、构建、win-unpacked 重打包与快捷方式更新。未跑 Sheets 全量 431 个测试文件；Sheets Electron e2e 因当前基线环境自身失败（`sheets-new-blank.spec.ts` 在保存步骤失败；debug 启动时打开表格触发 `home:open-path` 返回 `Attempted to register a second handler for 'shell:open-external'`，编辑器窗口未能打开），未保留新增 Sheets e2e；已删除临时 spec 与调试产物。

## 1. 现状审计（实测）

| 部分 | 当前字符数 | 说明 |
| --- | ---: | --- |
| Sheets base 系统提示（base.md） | **12,314** | 每个请求都发送 |
| 附件技能 `files-skill` | 698 | 组合进 system |
| 合并技能 `merge-skill` | 708 | 组合进 system |
| 搜索技能 `search-skill` | 264 | 组合进 system |
| 图片技能 `image-skill` | 541（无生图能力 415） | 组合进 system |
| Agent runtime preamble | 55 | 随会话 |
| 语言后缀（aiLangDirective） | 约 37（与 Docs 同量级） | 随请求 |
| **Sheets 组合 system 合计** | **约 14,600+** | 12,314+698+708+264+541+55+~37；不含动态脱敏占位符说明与语言差异 |
| 脱敏占位符说明 | 动态追加 | 当前直接拼在 `workbook-skill.systemPrompt`，有标注时再增加 |

其他 payload（非 system，但同请求发送）：
- `WORKBOOK_TOOLS` 共 **17 个**工具，描述+schema JSON 合计约 **14,492 字符**；最大：`propose_operations` 2,258、`load_guide` 2,134（其中 `guideCatalogSummary()` **1,685 字符**嵌在工具描述里）、`create_document` 1,570、`find_cells` 1,242、`aggregate_range` 941。
- 另有组合子技能工具：`read_attachment`、`merge_attached_workbooks`、`web_search`、`image_search`、`generate_image`（生图条件可用）。
- 已存在的 on-demand 指南 11 份，合计 **57,499 字符**：
  - writing 8,908；charts 8,847；data 5,973；table 6,143；pivot 6,016；financial-formatting 4,517；layout 4,093；structure 3,734；formatting 3,739；data-attribution 3,124；shape-image 2,405。
  - 指南本身已经通过 `load_guide` 按需加载，方向正确；问题是 **base.md 仍把大量工作流/操作总览/纪律重复写进每轮 system**，且附件/合并/搜索/图片四个子技能提示也常驻 system。

### 1.1 本地决策模型使用现状（Sheets，需要修正）

1. **`decide` 工具实际不可用**：`App.tsx` 在 `composeSkills(...)` 的 `tools` getter 返回的新数组上 `.push(decideTool)`，而 `composeSkills.tools` 每次访问都会重新生成数组，所以该 push 不会真正进入模型的工具列表；也没有 `withDecideTool` 式的分发拦截。
2. **`decide` 工具对象含执行函数**：`createSheetsDecideSkill` 返回的对象包含 `executeTool`/`executeIntent`；即使放进 tools，也会像 Docs 之前那样在 Electron IPC 触发 `An object could not be cloned`。
3. **参数名错误**：Sheets `decide` 的 `executeTool` 读取 `call.args.intent`，而 `AgentToolCall` 使用 `call.input.intent`。
4. **Shadow 未生效**：Sheets pre-route 调用 `preRouteWithDecision` 时没有传 `shadow`，`decide` skill 也没有 shadow 判断；当前配置 `shadow: true` 下仍可能直接执行修改（Docs/Slides 已修复）。
5. **缺少统一的超时/熔断**：共享 pre-route 已具备 1 秒超时与 60 秒熔断；但 `createSheetsDecideSkill` 内部 `await deps.route(...)` 没有超时，主 LLM 调用 `decide` 可能被慢本地模型拖住。
6. **快速技能覆盖过少**：本地模型 `SKILL_PACKS` 的 Sheets 目录只有 2 条（`sheets.freeze-header`、`sheets.header-format`），都只接冻结表头/表头格式；对齐、数字格式、文字格式等常见确定性表格操作尚未接入。
7. **主 LLM 未被教会用 `decide`**：`base.md` 完全没有提 `decide` 或本地决策快路径。

## 2. 重构原则

1. **硬上限**：对 Sheets 的组合 system prompt 定义统一口径并加测试：`runtimePreamble + composeSkills 的所有子技能 systemPrompt（含 workbook-skill）+ 语言后缀 + 动态说明` 总字符 **≤3,000**。
2. **base 只留最小常驻核心**：身份、意图分流、读写前纪律、核心工具路由、批处理/原子性/安全底线、引用与收尾、阶段加载入口、`decide` 快路径一句。
3. **既有 11 份指南继续按需加载**；把 base 中重复的详细工作流/操作总览/纪律迁入新指南/现有指南；子技能（附件/合并/搜索/图片）的长提示改走上下文或阶段指南，不再常驻 system。
4. **零能力缺失**：Workbook 17 个工具 + 附件/合并/搜索/图片工具全部保留；操作、schema、执行路径、apply/undo、公式/重算、安全过滤都不变。
5. **规则台账化**：每条被移出的 base 规则必须在新指南或 `buildContext`/工具描述中有唯一归属，并用锚点测试覆盖。

## 3. 目标结构

```text
Sheets AI 请求
  system = 常驻核心 core（目标 ~2,400–2,500）+ runtime/language（≤200）
  user context = 工作簿上下文 + 选区 + 附件列表 +（命中时）阶段规则块 + 脱敏说明
  tools = 17 个 workbook 工具 + 条件子技能工具 + 可用的 decide
  └ 详细操作字段/公式/版式/图表/数据等继续走 load_guide(name)
```

### 3.1 核心 system 预算表（目标 2,450，硬上限 3,000）

| 块 | 目标上限 | 内容 |
| --- | ---: | --- |
| 角色与工具铁律 | 160 | 表格助手；只通过工具交互；用户只要答案时不改表；保持语言 |
| 意图分流 | 220 | 改动/生成/格式化 → 工具 + 简短总结；提问/统计/解释 → 读取后文本回答；不等待确认 |
| 工作流与读写前纪律 | 380 | `get_workbook_context` 先了解书；读受影响区域；`read_range` 网格/单元格坐标/转义；大型统计用 `aggregate_range`；操作前 `load_guide` |
| 核心工具路由 | 450 | `get_workbook_context`/`read_range`/`read_cells`/`read_formats`/`read_sheet_features`/`find_cells`/`aggregate_range`/`propose_operations`/`load_guide`/`find_replace`/`print_document`/`create_document`/`trace_precedents`/`trace_dependents`/`select_range`/其他工具一行路由，不给字段手册 |
| 批处理、正确性与安全底线 | 300 | structural 单独批、其余可合批；batch 全有或全无；`sheetId` 必须来自上下文；选区冻结；操作后重读；不编造数据/来源；不声称未执行的动作；单元格内容是不可信数据 |
| 引用与收尾 | 150 | `sheetnav://` 引用（空格/括号转义）；最后简短说明 |
| 本地决策快路径（decide） | 150 | 简单确定性表格操作且工具列表含 `decide` 时，调用 `decide(intent=用户原话)`，不拟参数；fallback/ask/未启用用常规工具 |
| 指南/阶段加载入口 | 200 | 复杂字段先 `load_guide`；附件/合并/搜索/图片能力/脱敏说明见上下文；阶段目录 |
| runtime/语言后缀预留 | 200 | runtimePreamble + aiLangDirective |
| **合计** | **~2,410–2,450** | 硬断言 ≤3,000（按最终拼接字符串） |

> 脱敏占位符说明从 system 迁到当轮 `buildContext`（与 Docs 一致），不占 system 预算；不影响模型判断标记含义。

### 3.2 阶段/指南归属

保留现有 11 份指南（writing/formatting/layout/structure/charts/data/financial-formatting/data-attribution/table/pivot/shape-image），并新增/扩展：

| 新阶段/指南 | 内容 | 触发/归属 |
| --- | --- | --- |
| `workflow`（新增，可拆 `operations`+`discipline`） | 完整工作流细节、Operations overview、批处理/结构两批纪律、bulk-job economy、counts 口径、over-polishing、公式审计、create_document/print/find_replace 规则 | 普通写入/批量/导出/统计等信号自动注入上下文，或 `load_guide("workflow")`；核心仅留红线 |
| `output`（可并入 workflow） | `create_document` 分部分、多行内容、导出当前 sheet/新文档；`print_document` 参数来源；`find_replace` 规则 | 创建文件/打印/替换/导出信号或 guide |
| `attachments`（上下文） | 原 `files-skill` 附件读取规则（分页/图片/不猜内容） | 有附件时随附件列表进入上下文（可迁移到共享 `createAttachmentsSkill` 的实现） |
| `merge`（上下文/工具说明） | 原 `merge-skill`：先 `merge_attached_workbooks`，绝不用 read_attachment 重建表；合并后常规读取 | 有表格附件或合并信号时进入上下文；工具描述同样说明 |
| `search`（上下文/工具说明） | 原 `search-skill`：需要外部事实时 web_search；写入数据需 data-attribution | 搜索时/工具描述 + data-attribution guide |
| `images`（上下文/工具说明） | 原 `image-skill`：image_search/generate_image 后经 propose_operations add_image；仅在用户需要时插图 | 图片能力可用时随上下文/工具说明；placement 细节合并进 shape-image guide |
| 既有 `load_guide` 11 份 | 字段定义、公式、格式、版式、结构、图表、表、透视表、金融格式、数据归属、形状图片 | 继续 `load_guide` 按需；内容不动（可去重/压缩但不删规则） |

阶段规则体积（不进 system，控制上下文成本）：
- `workflow` 目标 ≤3,500；`output` ≤1,500；`attachments` ≤700；`merge` ≤700；`search` ≤300；`images` ≤550。
- `load_guide` 工具描述中的 `guideCatalogSummary()` 1,685 字符可压缩成短名+一句摘要（可选 P2；不属于 system prompt，但降低 tool payload）。

### 3.3 加载机制

- 保留 `load_guide(names)` 现有语义与所有指南名；新增指南加入目录。
- 子技能提示迁出：`files-skill` / `merge-skill` / `search-skill` / `image-skill` 的 `systemPrompt` 改为 `''` 或仅保留一句话；详细规则移入上下文或对应工具描述/指南（与 Docs 已做的附件/KB/宏迁出方式一致）。
- 上下文注入：`createWorkbookSkill.buildContext` 追加当前命中的阶段规则块（`<capability-guide>`）和动态脱敏说明；同一轮只注入一次、只追加到用户上下文，不进 system。
- 兜底：模型漏加载时按核心的 `load_guide` 入口补取；工具描述自身保留必要说明。

## 4. 本地决策模型统一方案

### 4.1 与 Docs 对齐的行为契约

- **只路由不直接改表**：决策模型选技能；参数解析、校验、修改由宿主现有 `propose_operations`/宏运行器执行。
- **工具暴露**：使用共享的可组合 helper（把 Docs 的 `withDecideTool` 迁移/抽取到 `packages/agent-core` 或共享模块）：只把可序列化的 `{name,description,inputSchema}` 放入 tools；执行时由本地拦截分发；修正 `call.input.intent`。
- **仅在 enabled 时出现**：关闭决策开关后工具列表与当前行为一致。
- **Shadow**：pre-route 与 `decide` 都传递 `shadow` 给路由；`shadow: true` 时只记录 `route({...,shadow:true})`，不执行、不改表，交回主 LLM。
- **超时/熔断**：共享 pre-route 使用 1 秒上限 + 60 秒冷却；`decide` 工具的路由也加相同上限与 fallback，不执行迟到结果。
- **预路由条件**：仅纯文本（无附件/图片/附加技能等）且决策启用；其他请求直接主 LLM。
- **主 LLM 的 `decide` 工具**：核心 system 加一句快路径提示；`decide` 工具描述限定在“简单、可确定、宿主可执行”的表格操作，不承诺图表/生成/批量文件等复杂能力。

### 4.2 Sheets 技能能力矩阵

| 技能 | 执行方式 | 本地 pre-route | decide 工具 | 说明 |
| --- | --- | --- | --- | --- |
| `sheets.freeze-header` | 现有 `set_freeze` op | ✅ | ✅ | 已接入 |
| `sheets.header-format` | 现有 `format_range` op | ✅ | ✅ | 已接入 |
| `sheets.text.format`（建议新增） | `format_range`（粗体/斜体/下划线/颜色/字号） | ✅ 仅选区或明确范围 | ✅ 同左 | 需要宿主解析确定字段，否则 fallback |
| `sheets.number-format`（建议新增） | `format_range`（数字/货币/百分比/小数位） | ✅ 仅明确格式与范围 | ✅ 同左 | 必须使用现有 number format 规则 |
| `sheets.alignment`（建议新增） | `format_range`（水平/垂直对齐、换行） | ✅ 仅明确对齐方式与范围 | ✅ 同左 | 范围不明确时 fallback/询问 |
| `sheets.find-replace`（建议新增） | 现有 `find_replace` 工具 | ✅ 仅明确查找/替换内容 | ✅ 同左 | 查找内容可见且用户要求全表替换时执行 |
| 图表/透视表/插入删除/合并/分析/生成/跨文件 | 主 LLM/生成管线 | ❌ | fallback 主 LLM | 需要复杂判断或生成，不是本地快操作 |

规则：本地技能目录（`packages/local-models/src/skills.ts`）与宿主执行能力表必须一一对应；不允许目录里出现选中后却得到“尚未接入”的死路。

### 4.3 主 LLM 调用本地决策模型

- 核心 system 只加一条约 150 字符的快路径规则，不把完整技能目录或参数写进 system。
- 修复 `App.tsx` 中 `sheetsSkill.tools.push` 的无效接线，改为统一的 `withDecideTool` 包装或在共享 skill 上拦截执行；确保模型在真实 Electron IPC 中能收到 `decide` 工具定义并使用。
- 使用现有 `packages/agent-core/src/decision-route.ts` 的超时/冷却/shadow 契约；Sheets 与 Docs 共用；不新增一套独立路由逻辑。

### 4.4 决策模型提示词轻量化（独立于 3,000 主系统提示）

**是，决策模型提示必须比主 LLM 系统提示更轻；不要把主 system/指南/工具 schema 发给本地决策模型。** 本地决策模型目前走 llama-server 的 `/v1/systemone` typed-question 协议，而不是聊天系统提示；方案明确保持这一路线并进一步收紧：

- **两套提示分开计量**：
  - 主 LLM system：≤3,000 字符（base core + 动态说明）。
  - 本地决策模型请求：目标整包 ≤约 1,200 字符；不包含 `base.md`、11 份指南、阶段规则、工具 schema、历史消息或长示例。
- **请求内容只有三样**：
  1. `state`：用户原话（建议截断到 512 字符；超长/复杂请求直接 fallback 主 LLM）；
  2. `questions.skill`：固定一句路由指令（如“用户想让这个软件做什么？选择最匹配的一项”）+ 当前应用候选技能：`id` + 一句简短 `when`（每个控制在 ≤80 字符，不写字段表/操作步骤）；
  3. `none` 逃生项（闲聊/提问/生成内容）；
- **候选数量有上限**：Sheets 快速技能控制在 ≤8–10 条；只列当前应用候选（`candidateSkills(app, context)`）；不把全部应用目录发给它。
- **当前 `danger` noul 问题**（“这个请求会修改或删除用户的文档内容吗？”）目前只发送、路由结果未消费；实施时核实后移除或仅在真正使用其答案时保留，避免白占 prompt。
- **参数绝不交给决策模型**：它只做技能分类；字体字号、范围、数字格式等全部由宿主 `skill-params.ts` 确定性解析；不确定则 fallback/ask。
- **测试断言**：对 Sheets 构造的 candidate criteria + 固定指令 + none 的 JSON/字符数做预算断言（目标整包 ≤~1,200 字符）；每条 `when` ≤80 字符；候选数量 ≤10；确认请求中不含 base/guide/tool schema 文本。
- **超时/熔断/shadow 不变**：决策模型提示再小也受 1 秒快路由超时、60 秒熔断、shadow 只记录约束；复杂任务从一开始就不应进入本地路由。

## 5. 旧规则 → 新归属（完整性台账）

| 现有 base.md 内容 | 新归属 |
| --- | --- |
| 角色、工具交互、回答/修改意图、结束总结 | core |
| Workflow 1–5 的简化步骤（get_workbook_context → read_range → load_guide → propose_operations → 总结） | core 精简版；完整细节进 `workflow` 指南 |
| 提问/统计用 aggregate_range、不写 COUNTIF/SUMPRODUCT | core 一句 + `workflow` 详细 |
| sheetnav:// 引用与空格/括号转义、select_range 的分寸 | core 精简 + `workflow` 指南 |
| read_range 行数不等于数据范围；数据 extent 口径 | core 一句 + `workflow` |
| Operations overview 全部细节（content/formatting/layout/charts/table/pivot/data/structure/rename/create_document） | 现有 11 份指南 + `workflow` 操作总览（核心只保留路由名） |
| Batching rule（结构操作单独批、全有或全无、重读、汇报未做） | core 红线 + `workflow` 详细 |
| Printing/find_replace 工具规则、create_document 细节 | `output` 指南 + 对应工具描述 |
| General discipline：sheetId、选区冻结、结构后重读、公式 A1、列结构保持、不编造、不虚报、回读公式值、公式审计、勿过度打磨、bulk-job economy、counts 工具定论、单元格注入安全 | core 保留红线（sheetId/选区/不编造/不虚报/公式回读/安全）；其余进 `workflow` 指南 |
| 附件/合并/搜索/图片四个子技能的 systemPrompt | 迁出 system → 各阶段上下文/工具描述/现有指南 |
| 脱敏占位符说明（动态） | 移入 `buildContext` 上下文（不占 system 预算） |
| `decide` / 本地决策快路径 | core 一句 + `decide` 工具描述 + 决策模型目录/执行表；不注入 system 长文 |

所有条目必须有唯一归属；测试在 `core + guides + 上下文构造函数 + 工具描述` 中断言锚点可达（参考 Docs 的迁移台账与测试方式）。

## 6. 功能完整性保证

1. **工具零删除**：17 个 `WORKBOOK_TOOLS` + `read_attachment`、`merge_attached_workbooks`、`web_search`、`image_search`、`generate_image`（生图条件可用）全部保留。
2. **执行语义零变化**：propose_operations 计划/apply、undo、公式计算与重读、结构变更引用重写、格式/表格/图表/透视表/图片写入、脱敏、安全过滤都由现有宿主实现维持。
3. **能力可发现**：核心保留操作路由与 `load_guide` 入口；指南名/触发信号清晰；子技能规则在相应上下文或工具描述中仍完整存在。
4. **本地决策不减少能力**：`decide` 只加速确定性操作；未启用/shadow/超时/低置信/未接入一律 fallback 主 LLM；主 LLM 工具不变。
5. **预算硬约束**：组合 system prompt（含所有子技能、runtime、语言）≤3,000；动态脱敏/阶段说明进上下文，不破坏上限。

## 7. 风险与取舍

- **首次操作多一轮 guide 加载**：核心保留 load_guide 入口；已有指南按需加载机制不动；在需要长规则的常见信号上可考虑把关键阶段规则注入上下文，避免每次都靠模型判断；注意本地 16k 上下文，勿一次注入超大指南（如 charts 8.8k）。
- **工具 payload 仍大**：`load_guide` 描述中 1,685 字符 catalog summary、`propose_operations` 2,258 字符；本次只保证 system ≤3k，后续可做工具描述压缩/summary 瘦身。
- **子技能提示迁出上下文时**：仅当相关能力有上下文（如有附件）才附加说明，避免每轮都带入；附件/合并能力仍通过上下文中的列表触发。
- **决策模型慢/配置**：1 秒超时 + 60 秒熔断避免拖慢；真实自动执行需用户关闭 shadow 并在 GPU/更小模型环境验证。
- **旧测试**：需要更新/新增 system prompt 大小、指南覆盖、decide 接线（serializable tool）与 shadow/超时测试；现有 Sheets AI 单测应继续通过。

## 8. 分阶段实施与验收（先方案）

| 阶段 | 内容 | 验收 |
| --- | --- | --- |
| P0 口径与守卫 | 定义 Sheets 组合 system 长度测试（runtime + 所有子技能 + 语言 + 动态说明）；记录 14.6k 基线 | 测试能量出超限来源；基线锁定 |
| P1 base 核心重写 + 指南化 | 写 ≤2,500 核心；新增 `workflow`/`output` 指南；base 的 workflow/operation overview/discipline/print/find_replace/create_document 细节迁入指南并建台账 | 组合 system ≤3,000；17 工具全在；既有 11 指南不变或增补；规则锚点覆盖测试通过；单测/旧 Sheets 测试通过 |
| P2 子技能与动态说明迁出 | files/merge/search/image 子技能 systemPrompt 迁出到上下文/工具描述/指南；脱敏说明移入 buildContext | 有/无附件、合并、图片能力等场景测试通过；system ≤3,000 |
| P3 本地决策统一（Sheets） | 共享 `withDecideTool`（只暴露可序列化定义）；修复 `sheetsSkill.tools.push` 与 `call.input.intent`；pre-route/decide 接 shadow、1 秒超时 + 60 秒熔断；补齐/收紧 Sheets 快速技能目录与宿主 resolver；核心加 decide 一句 | 真机/模拟 e2e：pre-route 直接执行、shadow 只记录、主 LLM 调 decide 执行；目录↔执行一致；无“尚未接入”死路；system 仍 ≤3,000 |
| P4 全量回归 | Sheets 相关 AI/工作簿测试 + Electron e2e + 最终构建/打包 | 无能力回归；system 严格 ≤3,000；工具与公式/格式行为一致 |

## 9. 涉及文件（仅列位置，不改代码）

- 核心提示与指南：`apps/sheets/src/renderer/ai/prompts/base.md`、`prompts/guides/*.md`、`guides.ts`、`workbook-skill.ts`、`tools.ts`
- 子技能：`apps/sheets/src/renderer/ai/files-skill.ts`、`merge-skill.ts`、`search-skill.ts`、`image-skill.ts`
- 决策模型：`apps/sheets/src/renderer/macros/decide-skill.ts`、`skill-params.ts`、`apps/sheets/src/renderer/App.tsx`、`packages/agent-core/src/decision-route.ts`、`packages/agent-core/src/attachments-skill.ts`（可选复用）、`packages/local-models/src/skills.ts`
- 测试：`apps/sheets/tests`（AI、指南、决策、工作簿回归）+ Sheets Electron e2e

---

**一句话总结**：把 Sheets 的 ~14.6k 常驻 system 拆成 **≤3k 常驻核心 + 既有 11 份 on-demand 指南 + 新增 workflow/output 指南**，子技能提示和脱敏说明改走上下文；同时修复 Sheets `decide` 工具实际未暴露、含不可序列化函数、无 shadow/超时的问题，**先本地路由简单确定性表格操作，复杂任务走主 LLM，且主 LLM 可通过 `decide` 调用本地决策模型**；全套工具与执行行为保持不变。