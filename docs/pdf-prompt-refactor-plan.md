# PDF 界面提示词重构方案：系统提示词 ≤3,000 + 本地决策模型统一

> 目标：EasyOffice PDF 界面的组合系统提示词 **≤3,000 字符**，在不删除任何工具/能力的前提下，按阶段/按需加载重构；同时审计并统一本地决策模型的使用。
> 本文件只出方案，不改代码。
>
> **实施状态（2026-12-18，P0–P4 已落地）**：PDF 常驻 system 已重写为紧凑核心 **2,780 字符**，加 runtime preamble 与语言后缀实测 **2,932 字符（≤3,000）**。新增 PDF `guides.ts`（10 个阶段指南）与 `load_guide` 工具（工具数 49→50，原 49 工具全保留）；原 system 的读前纪律、文本编辑、批注、图片、表单、页面/不可逆操作、水印页眉、输出、审阅工作流全部迁入对应指南；`IMAGE_GEN_OFF_NOTE` 移入 `buildContext`，不再占 system。生图不可用仍过滤 `generate_image`。
>
> **PDF 本地决策模型已统一修正**：`AiPanel.tsx` 改用共享 `withDecideTool`（只暴露可序列化定义、本地分发执行），修复 `pdfSkill.tools.push` 污染全局 `AGENT_TOOLS`/新数组丢失、`call.args.intent` 错误；pre-route 与 `decide` 均支持 `shadow`（只记录不执行）、1 秒超时 + 60 秒熔断；目录新增 `pdf.rotate-pages` / `pdf.delete-pages` 并接入宿主 resolver（0-based 页索引，支持显式页号/页范围/当前页，删除不猜页号），现有 `pdf.rotate-all` 改为按实际页数生成 0-based 索引；核心加入 `decide` 快路径提示。决策模型请求仍仅发原话 + 少量短候选；PDF 候选问题 JSON 实测 **256 字符**（≤1,200），每条 `when` ≤80。
>
> **验证**：PDF 类型检查通过；新增 `pdf-prompt.test.ts` 与 `pdf-decide.test.ts` 通过；PDF 定向测试（ai-context、macros-pdf、ai-tools、pdf-prompt、pdf-decide）**5 文件 185 项全部通过**（含 `load_guide` 正向执行、页号枚举“第1、3页”与英文“pages 2-4”解析）；local-models 全套 10 文件 62 项通过；PDF/Shell 构建通过并重新打包 `win-unpacked`（只保留一个快捷方式）。

## 1. 现状审计（实测）

| 部分 | 当前字符数 | 说明 |
| --- | ---: | --- |
| PDF `SYSTEM_PROMPT`（`pdf-skill.ts`） | **10,761** | 每个请求都发送；43 行，包含角色、意图、工具纪律、文件级页操作、审阅流程、打印/查找替换/另存、引用规则 |
| `IMAGE_GEN_OFF_NOTE`（动态） | 约 170 | 生图不可用时追加到 system |
| Agent runtime preamble | 55 | 随会话 |
| 语言后缀 `aiLangDirective` | 约 37（与 Docs/Sheets 同量级） | 随请求 |
| **PDF 组合 system 合计** | **约 11,000** | 10,761 + 动态说明 + runtime + 语言后缀；未计每轮上下文里的选区文本 |

同请求发送的非 system payload：
- `AGENT_TOOLS` 共 **49 个**工具，描述+schema JSON 合计约 **37,802 字符**；最大：`apply_ops` 2,804、`insert_text` 2,092、`edit_block` 1,700、`edit_text` 1,694、`add_form_mark` 1,375、`insert_image` 1,320、`crop_image` 1,156、`crop_pages` 1,145、`move_text_block` 1,069、`set_header_footer` 1,025、`transform_image` 981、`create_document` 919、`markup_text` 855、`set_page_size` 813、`add_note` 808。
- PDF 目前**没有** `load_guide`/阶段机制；所有规则都在 system。
- 动态上下文 `buildContext` 已有：当前文件/页数/当前页、只读提示、outline、元数据、标注摘要、pending 摘要、选区文本（上限 12,000 字符）。

### 1.1 本地决策模型使用现状（PDF，需修正）

1. **`decide` 工具实际不可用且可能污染全局工具数组**：`AiPanel.tsx` 在 `createPdfSkill(deps)` 返回的 skill 上执行 `pdfSkill.tools.push(decideToolRef.current)`；`createPdfSkill.tools` 是 getter：生图可用时返回同一个 `AGENT_TOOLS` 数组（push 会污染全局 `AGENT_TOOLS` 并泄漏 `decide` 到其他请求），不可用时返回 `filter` 的新数组（push 直接丢失）。没有真正的执行分发拦截。
2. **`decide` 工具对象含执行函数**：`createPdfDecideSkill` 返回对象带 `executeTool`/`executeIntent`；即使进入 tools，跨 Electron IPC 也会触发 Docs/Sheets 同样的 `An object could not be cloned`。
3. **参数名错误**：PDF `executeTool` 读取 `call.args.intent`，`AgentToolCall` 实际是 `call.input.intent`。
4. **Shadow 未生效**：PDF pre-route 调用 `preRouteWithDecision` 没传 `shadow`，`createPdfDecideSkill` 也没有 shadow 判断；当前 `shadow: true` 配置下仍可能直接旋转页面。
5. **`decide` 路由无超时**：共享 pre-route 已有 1 秒超时 + 60 秒冷却，但 PDF decide skill 内部 `await deps.route(...)` 没有上限。
6. **快速技能覆盖极少且存在未接入路径**：`packages/local-models/src/skills.ts` 的 PDF 目录只有 `pdf.rotate-all` 一条；`executeIntent` 对非 `pdf.rotate-all` 返回“执行尚未接入”。目录与执行目前虽只有一条对齐，但以后扩目录必须同步。
7. **主 LLM 未被教会用 `decide`**：`SYSTEM_PROMPT` 完全没提 `decide`；工具描述只笼统说“交给本地决策模型”，未限定可执行范围。
8. **预路由条件不完整**：PDF `preRouteAllowedRef` 只检查 `sentSkills.length === 0 && enabled`；没有检查附件/图片/队列/显示文本差异（PDF 当前无聊天附件通道，但仍需把“仅纯文本”条件显式化，并保留未来附件扩展的安全门）。

## 2. 重构原则

1. **硬上限**：PDF 组合 system prompt 统一口径并测试：`runtimePreamble + PDF skill 的 systemPrompt（含动态说明）+ aiLangDirective` **≤3,000 字符**。动态说明迁出后仍计入最终拼接检查。
2. **常驻核心只留最小规则**：角色/意图、选区、读前纪律、页面编号与待保存概念、核心工具路由、安全边界、`pdfnav` 引用、`load_guide` 阶段入口、`decide` 快路径一句。
3. **详细手册按需加载**：新增 PDF 阶段指南（`load_guide`），详细操作字段/流程/错误防呆迁出 system；命中的信号可把阶段规则注入当轮上下文，但不进 system。
4. **零能力缺失**：49 个现有工具全部保留；执行层、schema、确认卡、保存/撤销、页编号语义、精确文本定位等行为不变。
5. **决策模型只做路由与确定性快操作**：优先本地；shadow 只记录；超时/未装/低置信/ask/不支持一律 fallback 主 LLM；主 LLM 也可调用 `decide`。

## 3. 目标提示词结构

```text
PDF AI 请求
  system = PDF 核心 core（目标 ~2,400–2,600）+ runtime/language（≤150）
  user context = 当前文档/选区/标注/pending 上下文 +（按需）阶段规则块
  tools = 49 个 PDF 工具 + 条件工具的既有过滤 + 可用的 decide
  └ 详细规则通过 load_guide(name) 返回，或由信号注入 context
```

### 3.1 核心 system 预算表（目标 2,500，硬上限 3,000）

| 块 | 目标上限 | 内容 |
| --- | ---: | --- |
| 角色与意图分流 | 240 | PDF 助手；提问/总结/解释 → 读后纯文本回答，不编造；修改类 → 调工具后 1–2 句总结；选区默认作用于选中内容，用户明确要求才扩到全文 |
| 读前纪律与页编号 | 360 | 先 `search_text`/`read_pages` 读取再回答或编辑；引用原始 `[Page N]`；pending 编辑不改变原页号，文件级操作才会重编号；标记/编辑文本必须逐字来自已读页面 |
| 核心工具路由 | 520 | 读取（`read_pages`/`search_text`/`get_outline`/`read_annotations`/`list_inserted_text`/`list_page_images`/`list_form_fields`/`find_sensitive_info`）、编辑（`markup_text`/`edit_text`/`edit_block`/`move_text_block`/`insert_text`/`apply_ops`/`*-inserted_text`/`add_note`/`reply_note`/`edit_note`/`delete_markup`/`delete_note`）、图片（`image_search`/`generate_image`/`insert_image`/`list_page_images`/`*_image`）、页级（`apply_ops` rotate/delete/reorder、`insert_blank_page` 及 `set_page_size`/`crop_pages`/`extract_pages`/`split_pdf`/`split_pages`/`merge_pages`/`replace_pages`）、水印/页眉页脚/已存在图片/表单/保存、导出（`print_document`/`save_as`/`find_replace`/`create_document`）、`load_guide`、`decide`；只给“何时用”一行，不给字段表 |
| 保存与安全底线 | 260 | 修改处于未保存态，结束时提醒 ⌘S 保存/⌘Z 撤销；文件级不可逆操作先一句话说明 + 依赖确认卡，拒绝后不重试；不可逆操作后必须重读再继续；不虚报动作/打印；不编造文档内容与数值；只删除用户要求删除的标注 |
| 阶段/指南目录 | 220 | 阶段名与触发：`reading`、`text-edit`、`markup`、`notes`、`images`、`forms`、`pages`、`watermark-hf`、`output`、`review`；规则用 `load_guide` 取，复杂操作前先加载 |
| `decide` 快路径 | 150 | 简单确定操作且工具列表含 `decide` 时调用 `decide(intent=用户原话)`，不拟参数；fallback/ask/disabled/未接入用常规工具或问用户 |
| `pdfnav` 引用与收尾 | 120 | 引用内容用 `[p.N](pdfnav://page/N)`（原始页号）；Markdown、简洁、最后一两句总结 |
| runtime / 语言后缀 | 150 | runtimePreamble + aiLangDirective 预算（实际 55 + ~37，留余量） |
| **合计** | **~2,520** | 最终拼接长度断言 ≤3,000 |

> 动态 `IMAGE_GEN_OFF_NOTE` 和脱敏/选区等说明从 system 移到 `buildContext`（每轮上下文），不应占 system 预算；生图不可用仍由工具过滤保证 `generate_image` 不出现。

### 3.2 阶段指南（PDF 新增 `guides.ts` + `load_guide`）

| 阶段 id | 内容 | 触发/加载 |
| --- | --- | --- |
| `reading` | 读前纪律、原页号/重排/删除后的页号语义、`search_text`/`read_pages`/`get_outline`/`find_sensitive_info` 工作流、选区定位 | 读取/总结/解释/搜索/引用信号；或 `load_guide("reading")` |
| `text-edit` | `edit_text`/`edit_block`/`move_text_block`/`insert_text` 的全部规则；删除不占位/不刷白/不覆盖；pending inserted text id 生命周期；每次一个短 run、段落重排边界 | 改写/删除/移动/插入文本/对齐信号 |
| `markup` | `markup_text` 逐字片段、`delete_markup` id/整页清理、用户要求边界、不误删标注；审阅批注的只读/修改边界 | 高亮/下划线/划线/批注/标注信号 |
| `notes` | `read_annotations`/`add_note`/`reply_note`/`edit_note`/`delete_note`；AI Assistant 署名；回复线程；先读后写；总结批注流程 | 批注/评论/备注/回复信号 |
| `images` | `image_search`/`generate_image`/`insert_image`（URL、anchor_text、坐标）；已存在图片的 `list_page_images` 与 per-page 编号；transform/rotate/replace/flip/opacity/crop/remove_background/delete；图片编辑用 generate_image→replace_image，不删后重插；每次保存一编辑 | 图片/插图/替换图片/抠图/裁剪信号 |
| `forms` | `list_form_fields` 先读；`apply_ops setFormValue`；无 AcroForm 的静态表单用 `insert_text`/`add_form_mark`；缺值一次性询问；`addFormField` 创建可填表单的字段/坐标约束 | 表单/填空/勾选/签名/字段信号 |
| `pages` | `apply_ops rotatePages/deletePage/setPageOrder` 事务、一次撤销、批处理；`insert_blank_page`；文件级不可逆操作清单（set_page_size/crop_pages/extract_pages/split_pdf/split_pages/merge_pages/replace_pages）及确认/保存/重载/重读/不链式操作；优先 pending 可撤销操作 | 旋转/删页/排序/插页/裁剪/拆分/合并/替换/页面大小/提取信号 |
| `watermark-hf` | `set_watermark` 全页斜向文本/替换 session 水印/空文本移除/不能移除原文件水印；`set_header_footer` slot、`{page}`/`{total}`、替换规则 | 水印/页眉/页脚/页码信号 |
| `output` | `print_document` 参数来源与保存前置；`find_replace` 两数报告与不可重排；`save_as` 必须问路径且不改当前文件；`create_document` 的新文档类型与不修改当前 PDF | 打印/查找替换/另存/新建文档/导出信号 |
| `review` | 审阅批注工作流：总结批注（只读、按页/主题、未决项列表）；处理批注（逐线程定位→修改→reply、歧义回复提问、跳过纯讨论与 AI Assistant 作者） | 总结批注/处理批注/审阅信号 |

指南目标体积（不进 system，按需加载）：`reading` ≤1,500、`text-edit` ≤2,200、`markup` ≤1,000、`notes` ≤1,300、`images` ≤2,500、`forms` ≤1,800、`pages` ≤2,500、`watermark-hf` ≤1,200、`output` ≤1,500、`review` ≤1,200。

### 3.3 加载机制

- 新增 `load_guide(names: string[])` 工具（或 `load_guides`）；目录摘要放在工具描述；返回值是阶段规则文本（留在工具结果历史，不进 system）。
- 保留全部 49 个 PDF 工具，另加 `load_guide`（以及可用的 `decide`），总工具面清晰；媒体隐藏（`generate_image`）逻辑照旧。
- 按信号可选注入：`buildContext` 可依据本轮任务关键词把对应阶段规则以 `<capability-guide>` 注入**当轮上下文**一次（避免本地 16k 上下文被多份指南塞满；长指南优先由 `load_guide` 取出）。
- 漏判兜底：核心告诉模型“复杂操作前先 `load_guide(...)`”；工具校验错误仍带操作名/提示。

## 4. 旧规则 → 新归属（完整性台账）

| 原 `SYSTEM_PROMPT` 段落 | 新归属 |
| --- | --- |
| 第 1 行角色、意图分类、选区默认作用 | core |
| 读前纪律、`search_text`→`read_pages`、原页号 | core 精简 + `reading` 指南 |
| `markup_text` 逐字、单次单段 | core 一句 + `markup` 指南 |
| `edit_text`/`edit_block`/删除不占位/`move_text_block`/对齐 | `text-edit` 指南 |
| `insert_text` 新文本/坐标/无重排/页边界 | `text-edit` 指南 |
| inserted text pending id 生命周期（list/edit/move/delete） | `text-edit` 指南 |
| 图片新增/已存在图片/transform 系列/编辑替换/每次一编辑 | `images` 指南 |
| watermark / header-footer | `watermark-hf` 指南 |
| 表单字段/`addFormField`/静态表单填写 | `forms` 指南 |
| `apply_ops` 事务/撤销/页操作/元数据/pending id | core 一句 + `pages` + `notes` + `forms` 指南 |
| sticky 评论/回复/删除标注/署名 AI Assistant | `notes` + `markup` 指南 |
| 新独立文档 `create_document`/保存提醒 | `output` 指南 + core 保存底线 |
| 文件级 page ops（insert_blank_page 及 7 种不可逆操作） | `pages` 指南 |
| 审阅流程（总结批注/处理批注） | `review` 指南 |
| 静态表单填写细节、打印、find_replace、save_as、引用 | `forms`/`output` 指南 + core 引用一句 |
| 生图不可用提示（动态） | `buildContext` 上下文（不占 system 预算） |
| `decide` 快路径及工具范围 | core 一句 + `decide` 工具描述 + 本地技能目录/执行表 |

所有条目必须有唯一归属；测试在 `core + 指南 + buildContext/工具描述` 中验证锚点可达（对齐 Docs/Sheets 的迁移台账与测试方式）。

## 5. 本地决策模型统一方案（PDF）

### 5.1 行为契约（与 Docs/Sheets 统一）

- **只路由、不直接改 PDF**：决策模型选技能；参数解析、校验、执行由宿主既有 apply_ops / 宏运行器完成。
- **工具暴露**：使用共享 `withDecideTool`（`packages/agent-core/src/decide-tool.ts`）；只把可序列化的 `{name,description,inputSchema}` 放入 tools；执行时本地拦截分发；修正 `call.input.intent`。
- **仅在 enabled 时出现**：`decision.enabled !== true` 时工具列表保持原样；不再直接 push 到 `pdfSkill.tools` getter/全局 `AGENT_TOOLS`。
- **Shadow**：pre-route 与 `decide` 都传 `shadow`；`shadow: true` 时只记录 `route({...,shadow:true})`，不执行、不旋转、不改 PDF，交回主 LLM。
- **超时/熔断**：共享 `preRouteDecision` 1 秒超时 + 60 秒冷却；`decide` 工具内部路由同样 1 秒超时；超时不执行迟到结果。
- **预路由条件**：仅纯文本（无图片、无附件、无附加技能、显示文本与发送指令一致）、且决策启用，才允许 pre-route；PDF 无附件时仍显式检查这些条件，防止未来扩展泄漏。
- **UI 与提示词对齐**：pre-route 读取当前 `decision.shadow` 并传入；`decide` 工具描述/核心提示明确范围，不承诺未接入技能。

### 5.2 PDF 技能能力矩阵

| 技能 | 执行方式 | 本地 pre-route | decide 工具 | 说明 |
| --- | --- | --- | --- | --- |
| `pdf.rotate-all` | 现有 `apply_ops rotatePages`（`$all`） | ✅ | ✅ | 已接入；用户要求所有页面旋转 90/180/逆时针顺时针时执行 |
| `pdf.rotate-pages`（建议新增） | 现有 `apply_ops rotatePages`（页号列表/当前页） | ✅ 仅明确页范围或当前页 | ✅ 同左 | 页号必须可解析；不明确则询问；只针对已存在页面 |
| `pdf.delete-pages`（建议新增） | 现有 `apply_ops deletePage`（明确页号/范围） | ✅ 仅明确页号/范围 | ✅ 同左 | 是 pending/可撤销操作；不可猜页号，未明确不执行 |
| `pdf.set-watermark`（建议新增，可选） | 现有 `set_watermark` | ✅ 仅明确水印文本 | ✅ 同左 | session 水印，可替换/空文本移除；不承诺移除原文件水印 |
| `pdf.find-replace`（建议新增，可选） | 现有 `find_replace` | ✅ 仅明确查找/替换内容 | ✅ 同左 | 只报文本层可替换数量；split run 仍需主 LLM edit_block；不做全页重排 |
| 其余（结构/不可逆页操作、表单/图片编辑、批注总结、新建文档、文本改写/翻译） | 主 LLM 管线/生成 | ❌ | fallback 主 LLM | 需要复杂判断、定位、确认卡或生成，不是本地快操作 |

规则：每次为 PDF 本地目录新增技能，必须同步 `WIRED`/宿主 resolver 与目录；不允许模型选中后返回“尚未接入”死路。不可逆文件操作（set_page_size/crop_pages/extract_pages/split_pdf/split_pages/merge_pages/replace_pages）和确认卡流程永远不走本地自动执行。

### 5.3 决策模型提示轻量化（独立于 3,000 主系统提示）

- 决策模型仍走 `/v1/systemone` typed-question，不发送 PDF `SYSTEM_PROMPT`、指南、工具 schema 或历史消息。
- 请求仅含：`state`（用户原话，建议 512 字符内；超长即 fallback）+ `questions.skill`（固定短指令 + 当前 PDF 候选技能 `id` + 一句短 `when` ≤80 字符）+ `none` 逃生项；候选 ≤10。
- PDF 目前只有 1 条技能，问题 payload 目标整包 **≤600 字符**（通用上限 ≤1,200）；测试断言不包含 system/guide/tool schema 文本。
- 现有 `danger` 问题已在宿主统一移除（不消费其答案）；保持不发送。
- 决策模型参数：只输出技能分类；旋转方向、页范围、水印文字等全部由宿主 `skill-params.ts` 严格解析；无法确定时 ask/fallback。

## 6. 功能完整性保证

1. **工具零删除**：49 个 PDF 工具全部保留（含 `print_document`、`save_as`、`find_replace`、`read_pages`、`search_text`、敏感信息查找、所有文本/图片/表单/批注/页面/水印/页眉页脚/新建文档工具），另加 `load_guide` 与可用的 `decide`。
2. **执行语义零变化**：确认卡、不可逆文件操作、pending 编辑/保存/撤销、原页号/重编号、精确文本编辑、图片替换/烘焙、批注线程、表单字段、导出与打印全部沿用现有实现。
3. **能力可发现**：核心保留所有工具类别路由与 `load_guide` 入口；指南目录写明阶段名和触发；长规则不常驻 system。
4. **本地决策不减少能力**：本地只加速简单确定操作；shadow/超时/未启用/未接入/低置信一律交回主 LLM；主 LLM 的 49 工具和全部工作流不变。
5. **预算硬约束**：PDF 组合 system（含动态说明、runtime、语言）≤3,000；动态说明进上下文不改上限。

## 7. 风险与取舍

- **首次操作多一轮指南加载**：核心保留 `load_guide` 入口；常用阶段可按信号把紧凑规则注入上下文；长指南保持在 tool result 历史中，避免本地 16k 上下文爆炸。
- **工具 payload 仍是下一瓶颈**：49 工具约 37.8k 字符（`apply_ops`、`insert_text`、`edit_block` 等最大）；本次只保证 system ≤3k，后续可压缩工具描述/schema。
- **决策模型慢/配置**：1 秒超时 + 60 秒冷却；本机 Kev-4B CPU 30–70 秒时几乎总会 fallback 主 LLM，只有关闭 shadow 且模型达到快速延迟才真正自动执行。
- **页号与不可逆操作风险**：本地快速技能只做可撤销/明确参数的操作；文件级不可逆操作继续走主 LLM 确认卡；页号未明确绝不猜。

## 8. 分阶段实施与验收（先方案）

| 阶段 | 内容 | 验收 |
| --- | --- | --- |
| P0 基线守卫 | 定义 PDF 组合 system 长度测试（含 runtime/语言/动态说明）；记录 10.8k 基线 | 能定位超限来源；基线锁定 |
| P1 核心重写 + 阶段指南 | 新增 PDF `guides.ts` + `load_guide`；重写 ≤2,600 core；10 个阶段指南承接原提示细节；建立规则台账 | 组合 system ≤3,000；49 工具全在；规则锚点覆盖测试通过；现有 PDF AI 测试通过 |
| P2 动态说明迁出 | `IMAGE_GEN_OFF_NOTE` 移入 `buildContext`；保持生图不可用工具过滤 | 有/无生图能力场景测试通过；system 仍 ≤3,000 |
| P3 决策统一 | 用共享 `withDecideTool` 修复 PDF 工具暴露/执行/序列化/`call.input.intent`；pre-route 与 `decide` 接 shadow、1 秒超时、60 秒熔断；预路由纯文本条件补全；扩展/收紧 PDF 技能目录与 resolver | shadow 只记录；正常 pre-route 与主 LLM `decide` 均能执行；超时不执行迟到结果；目录↔执行一致；无“尚未接入”死路 |
| P4 决策提示轻量 | 验证 PDF 的 systemone 候选提示 ≤600（通用 ≤1,200）且不含主提示/指南/schema | 预算测试通过 |
| P5 回归 | PDF AI/工具/宏测试 + Electron e2e + 构建打包 | 无能力回归；system ≤3,000；滚动/旋转/文本/图片/批注/表单行为一致 |

## 9. 涉及文件（仅列位置，不改代码）

- PDF 提示与工具：`apps/pdf/src/renderer/ai/pdf-skill.ts`、`tools.ts`、新增 PDF `guides.ts`
- PDF 决策模型：`apps/pdf/src/renderer/macros/decide-skill.ts`、`skill-params.ts`、`apps/pdf/src/renderer/ai/AiPanel.tsx`、`apps/pdf/src/preload/index.ts`
- 共享决策/技能：`packages/agent-core/src/decide-tool.ts`、`packages/agent-core/src/decision-route.ts`、`packages/local-models/src/skills.ts`、`packages/local-models/src/systemone.ts`（决策请求）；`apps/shell/src/main/local-models/router.ts`
- 测试：`apps/pdf/tests`、`packages/agent-core/tests/pre-route.test.ts`、`packages/local-models/tests`、PDF Electron e2e

---

**一句话总结**：把 PDF 的约 11k 常驻 system 拆成 **≤3k 常驻核心 + `load_guide` 按需阶段指南（reading/text-edit/markup/notes/images/forms/pages/watermark-hf/output/review）**，动态生图提示移入上下文，49 个工具全部保留；同时修复 PDF `decide` 工具未真正暴露/含函数不可序列化/`call.args` 错参数/无 shadow/无超时的问题，**简单确定的旋转/删页等操作先走本地决策模型（shadow 只记录、1 秒超时 + 60 秒熔断），主 LLM 也可通过 `decide` 调用，复杂/不可逆操作交回主 LLM**；决策模型提示只保留原话 + 少量短技能候选。