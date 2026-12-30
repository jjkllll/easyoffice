# Docs（Word）AI 提示词结构盘点与优化讨论

> 依据当前源码实测（2026-12-21）。本文只做结构整理与优化讨论，不改变现有行为。

## 一、总览

```text
系统提示 = runtimePreamble(55) + Docs 核心提示词(2703) + 语言后缀(英文37 / 最长121)
                → 英文实际 2795 字符；按最长语言后缀约 2879 字符（上限 3000）

每轮用户消息 = 平台运行时上下文
  + KB skill context   （仅收藏文件非空时：KB_GUIDE + 文件列表）
  + Docs skill context  （自动能力指南 + 媒体不可用提示 + 文档块列表/选区/页眉页脚/页面设置/评论 + 脱敏说明）
  + Files skill context （仅附件非空时：ATTACHMENTS_GUIDE + 附件列表）
  + 其他 skill 的 context（macros/skills 当前为空）
  + 用户输入（含附件/技能文本 <skill>）

工具列表 = 核心 12 个 Docs 工具（10,105 字符 schema）
  + 当前启用 stage 的工具（按 pack 过滤；如 layout 7 个 11,756 字符、media 9 个 6,986 字符）
  + load_guide（817 字符）
  + 共享技能工具（read_attachment、run_cli、KB 工具、macro 工具等）
  + decide（仅本地决策模型启用时）

按需内容：18 个 stage guide 合计 46,126 字符；全部 Docs 工具 47 个，schema 合计 42,305 字符。
```

## 二、常驻 System Prompt（2,703 字符）

来源：`apps/docs/src/renderer/ai/protocol.ts` 的 `AGENT_PROMPT_LINES`。

| 段落 | 主要内容 | 说明 |
| --- | --- | --- |
| 身份 | 文档助手，只能通过工具读写文档 | 1 行 |
| `# Reply` | 编辑/生成/翻译/格式 → 工具后 1-2 句总结；问句直接回答；统计引用 full-text stats；保持语言 | 2 行 |
| `# Rules` | 块列表/read_blocks；选区/`<sel>`；事实来源/附件；write_document；apply_ops/find_replace/replace_blocks；文档引用；Routing 长行；decide 条件；load_guide 与 18 个 stage 名单 | 10 行左右 |

组装规则：`AgentLoop` 发请求时把 `runtimePreamble() + skill.systemPrompt + systemSuffix()` 拼在一起。Docs 的 `skill.systemPrompt` 永远返回这段核心；组合的 KB/Files/Skills/Macros/Decide skill 的 `systemPrompt` 为空，所以系统提示里只有 Docs 核心。

## 三、按需能力指南（18 个 stage，共 46,126 字符）

定义在 `prompt-packs.ts`。`LEGACY_PROMPT_LINES`（28,954 字符，含 `OPS_GUIDE` 14,472）被切成 legacy 章节；再由 `GUIDES` 组合成各 stage。

| Stage | 指南字符 | 工具数 | 工具 schema 字符 | 自动触发信号（关键词/状态） |
| --- | ---: | ---: | ---: | --- |
| `layout` | 618 | 7 | 11,756 | 页面/纸张/页边距/横向/纵向/分节/分栏/水印/文本框/样式/A4/A3/margin/page size/style/watermark/text box/section break |
| `media` | 1,595 | 9 | 6,986 | 图片/照片/插图/配图/图表/柱状/折线/饼图/搜索/搜一下/查一下/网上/联网/image/picture/photo/chart/search/illustration；有图片附件也会加入 |
| `ops-format` | 8,208 | 0 | 0 | 不自动触发，需 `load_guide` |
| `ops-table` | 6,709 | 0 | 0 | 不自动触发，需 `load_guide` |
| `ops-structure` | 5,928 | 0 | 0 | 不自动触发，需 `load_guide` |
| `ops-fields` | 5,033 | 0 | 0 | 不自动触发，需 `load_guide` |
| `mindmap` | 1,051 | 1 | 3,720 | 思维导图/导图/结构图/概览图/mind map/outline diagram |
| `template` | 2,027 | 4 | 2,187 | 模板/样式/排版/风格/套用/空白文档/新建文档/新文档/new document/template/form/placeholder 等 |
| `revisions` | 1,101 | 3 | 2,429 | 修订/修改痕迹/改动/revision/track changes/changed |
| `write` | 3,447 | 0 | 0 | 不自动触发，需 `load_guide` |
| `notes` | 964 | 5 | 2,266 | 脚注/尾注/题注/域/footnote/endnote/caption/field |
| `comments` | 1,123 | 5 | 2,063 | 评论/批注/留言/comment/feedback；有未解决评论也会加入 |
| `macros` | 2,858 | 0 | 0 | 宏/按钮/自动化/macro/automation |
| `html` | 2,287 | 0 | 0 | 不自动触发，需 `load_guide` |
| `hdrftr` | 663 | 1 | 793 | 页眉/页脚/header/footer；有页眉页脚内容也会加入 |
| `kb` | 1,172 | 0 | 0 | 不自动触发，需 `load_guide` |
| `attachments` | 694 | 0 | 0 | 不自动触发，需 `load_guide` |
| `cli` | 648 | 0 | 0 | `<skill>`/run_cli/命令行/easyoffice/cli |

### 交付机制

- `packsFor` 根据用户文本关键词 + 文档状态（评论/页眉页脚）+ 图片附件计算启用的 stage。
- `pendingCapabilityGuides` 在本轮把尚未交付的启用 stage 包成 `<capability-guide id="...">` 追加到用户消息 context。
- `load_guide` 可主动加载 stage；`loadPack` 会让该 stage 在会话内保持 sticky，并把 guide 作为工具结果返回，避免同一轮重复注入。
- 每次新用户 turn 调用 `setTurnText` 会重置 `deliveredGuides`，但 `loaded` 集合保留——因此已加载过的 stage 会在之后**每个新 turn 重新注入**完整 guide（见优化点 1）。

## 四、每轮动态 Context

由 `composeSkills('docs+files+skills', '', [...])` 依次拼接各 skill 的 `buildContext`：

1. **KB skill context**（`packages/agent-core/src/knowledge-base-skill.ts`）：只有收藏文件非空时返回 `KB_GUIDE` + 文件列表（超长退化为纯列表）。
2. **Docs skill context**（`docs-skill.ts`）：
   - `pendingCapabilityGuides(caps())`：本轮的自动 stage guides；
   - `mediaOffNote()`：generate_image / analyze_media 不可用时的说明；
   - `buildDocContext()`：空白提示，或「文档块列表（index|type|preview）」+ 页眉页脚 + 页面设置 + 选区 HTML/选中文本 + 未解决评论；
   - `redact`：有脱敏占位符时的说明。
3. **Files skill context**：有附件时返回 `ATTACHMENTS_GUIDE` + 附件列表（`0 | 文件名 | 扩展名 | 大小`）。
4. Skills/Macros skill 目前 `systemPrompt: ''`、无 context，只提供工具。

## 五、工具 Schema 成本（47 个 Docs 工具，42,305 字符）

- 核心工具 12 个：`print_document`, `list_commands`, `run_command`, `find_replace`, `get_document_context`, `read_blocks`, `insert_content`, `write_document`, `replace_blocks`, `replace_selection`, `apply_ops`, `create_document`，合计 10,105 字符。
- `load_guide` 工具定义另计 817 字符。
- 最大的几个工具 schema（字符）：
  - `generate_mindmap` 3,720；
  - `define_style` 3,640；
  - `set_page_setup` 2,361；
  - `create_document` 2,255；
  - `insert_picture` 1,858；
  - `insert_text_box` 1,810；
  - `write_document` 1,410；
  - `set_watermark` 1,219。
- 各 stage 工具的 schema 只有在 stage 启用时才会随请求发送：例如 layout 单独就 11,756 字符 schema，media 6,986 字符。

## 六、其他独立提示词（不属于主 System Prompt）

- **write_document 的 writer prompt**：`doc-writer.ts` 的 `WRITER_SYSTEM` + `WRITER_HTML_RULES`，作为独立的无工具请求，把 plan/context/instruction 拼成 user message，流式写入 restricted HTML；与主 agent 的工具循环分开。
- **本地决策模型 prompt / decide 工具**：`macros/decide-skill.ts` 的 `decide` 工具只把用户原话交给本地路由；主核心提示只有一行条件说明。
- **辅助 prompt**：grammar（语法检查）、synonyms（同义词）等独立请求，不属于主系统提示。

## 七、可以讨论的优化点（按收益排序）

1. **sticky 加载的 guide 每轮重复注入**：`loaded` 长期保留，`deliveredGuides` 每 turn 清空，导致 `load_guide` 过的 stage 在每个后续用户 turn 都重新把完整 guide 塞入上下文。`ops-table` 6.7k、`ops-format` 8.2k 这类大 guide 尤其贵。可讨论：只在首次加载时发全文，后续改为轻量提醒（列出已加载 stage 名/工具），或由模型再次 `load_guide` 时才重发。
2. **文档状态触发的 guide 每轮重复**：有未解决评论时每轮都加 comments guide（1,123 字符），有页眉页脚时每轮加 hdrftr guide（663 字符），有图片附件时会加 media（1,595 字符）。可讨论：只在状态首次出现/变化时投递，或把稳定规则缩成一句提示，完整规则仍可 `load_guide`。
3. **关键词触发的 stage 过宽/重叠**：`template` 与 `layout` 都匹配「样式/排版/风格」类词，改一个样式可能同时注入 template（2,027）+ layout（618）两份 guide，还带上 layout 7 个工具共 11,756 字符 schema；「图片/搜索」会带入 media 全套。可讨论：为每个 stage 收紧触发词，拆分 template（新文档/模板）与 style/layout，把 media 拆成图片、搜索、图表等子 stage，按需只挂当前任务需要的工具。
4. **核心提示词接近上限且与 guides 有重复**：核心 2,703，加运行时/语言后英文 2,795、最长语言约 2,879，距 3,000 只剩约 121 字符余量；同时 `# Rules` 的 write/apply_ops/citation/routing 等与对应 guide 有重复，stage 名单在核心、`load_guide` 描述、工具 schema enum 中出现多次；`decide` 说明在未启用本地决策模型时也常驻。可讨论：把可条件化的内容（decide 行）、重复的阶段名单、路由长行压缩或改写，腾出 300–600 字符安全余量，避免后续加功能就撞上限。
5. **`apply_ops` 工具描述指向不存在的 system guide**：`tools.ts` 中 `apply_ops` 描述写的是「see the apply_ops guide in the system prompt」，但 `ops-*` 指南已移出 system prompt、且不自动触发；简单格式请求可能未 `load_guide` 就直接猜 op 参数。可讨论：更新这条描述，并考虑在核心提示中给一句「格式/结构操作前先 `load_guide(['ops-format'])`」或在请求包含格式词时自动加载小型 ops 摘要（而不是 8k 全文）。
6. **`insert_picture` 的 pack 归属与 media 指南不一致**：`insert_picture` 归在 `layout`，但 `MEDIA_GUIDE` 写了「insert_picture also accepts attachmentIndex」；只有图片附件时只会启用 `media`，不会启用 `layout`，模型能看到说明却看不到 `insert_picture` 工具。可讨论：把 `insert_picture` 归入 media（或同时映射）、调整 guide 文案，或让图片附件同时启用 layout 的这一工具。
7. **大 guide 体积与内容重复**：`ops-format` 8,208、`ops-table` 6,709、`ops-structure` 5,928、`ops-fields` 5,033，单个就超过整个 system budget 的 2–2.7 倍；`write` guide 3,447 内含完整 HTML fragment rules，而 `html` stage 单独又是 2,287；attachments/kb 的 guide 与共享 skill context 里注入的 `ATTACHMENTS_GUIDE`/`KB_GUIDE` 有重复；legacy 源（28,954）与 `OPS_GUIDE`（14,472）本身也有大量工具签名/配方。可讨论：统一单一事实源、交叉引用代替复制（如 write 指南只保留 writing 规则并指向 html stage），把 ops guide 再按动作细分（字体/段落/表格/字段），或从工具 schema/注册表生成配方减少手工重复。
8. **工具 schema 总量与长描述**：47 个工具 schema 共 42,305 字符，即使只发核心 12 个也有 10,105；`generate_mindmap`/`define_style`/`set_page_setup`/`create_document` 等单工具 2k+。可讨论：精简少用字段的长描述与示例，把可枚举的长参数说明移到按需 guide，或者用更紧凑的描述格式；但要注意 schema 是模型正确调用工具的关键，不宜过度删减。

## 八、建议先讨论的决定

1. sticky guide 是否改为「首次全文 / 后续提醒」？（最直接降低长对话上下文成本）
2. 关键词触发是否拆分得更细，减少一次性带出大工具集？（例如改样式不自动带 layout 7 工具）
3. 核心提示是否压缩到约 2.3–2.4k，并修正 `apply_ops` 描述、按条件输出 `decide` 行？
4. `insert_picture` 归属/工具可见性、ops guide 自动加载策略是否调整？
5. 是否把 guide 源（legacy/ops 常量）与 writer/主 prompt 共用的 HTML 规则做去重。
## 九、逐项优化方案（供讨论）

### 1. sticky 加载的 guide 每轮重复注入

- **方案**：把「工具可见包」和「指南注入包」拆开。`toolsFor` 继续用 `autoPacks ∪ loadedPacks`（工具仍可用），但 `pendingCapabilityGuides` 只用 `autoPacks`，不再自动注入 loaded 的全文；`load_guide` 的 tool 结果保留指南全文，需要时模型可重新 `load_guide`。每个 turn 只追加一行约 60–100 字符的已加载 stage 提醒，便于历史压缩后恢复认知。
- **收益**：加载 `ops-format` 后每个后续 turn 省约 8.2k 字符，`ops-table` 省约 6.7k。
- **风险/验证**：历史被压缩后全文可能丢失，提醒 + 可重新 `load_guide` 兜底；补测试断言 loaded stage 不重复注入全文、但工具仍出现。

### 2. 文档状态触发的 guide 每轮重复

- **方案**：保留工具可见性（有评论/页眉页脚/图片附件时对应工具仍常驻），增加状态签名：comments 记录未解决数量/最新 id，hdrftr 记录页眉页脚文本 hash，图片附件记录路径集合。签名变化时注入完整 guide；签名不变时只注入一行提示（如“当前有 N 条未解决评论；完整流程 load_guide('comments')”）。新会话/切换文档时重置签名。图片附件提示改由独立 `image-attachments` 小提示承担，不整段注入 media guide。
- **收益**：每轮节省 0.6k–1.6k；首次仍给完整规则。
- **风险/验证**：旧 user context 会被新上下文省略，轻量提示必须可指向 `load_guide`；测试“首次全文 → 后续提示 → 状态变化重发”。

### 3. 关键词触发过宽/重叠

- **方案**：
  - 收紧 `template`：`模板|风格|套用|空白文档|新建.*文档|新文档|blank document|new document|template|form|placeholder`；把 `样式/排版` 从它移出。
  - `layout`：`页面|纸张|页边距|横向|纵向|分节|分栏|水印|文本框|样式|排版|A4|A3|margin|page size|style|watermark|text box|section break`。
  - 拆分 `media` 为 `search`（web_search）、`image`（image_search/insert_image/analyze_media/generate_image/crop_image/image_to_document）、`chart`（insert_chart/edit_chart）；图片附件状态只挂 image 包。
  - 可选再拆 `layout`：`page`（set_page_setup/insert_section_break/set_watermark/insert_text_box）与 `styles`（define_style/list_styles），避免改样式带出整套页面设置 schema。
  - 保留 `load_guide` 兜底并同步 enum/描述；增加中英文触发矩阵测试。
- **收益**：常见“改样式”少注入约 2.6k guide 与约 4k+ schema；搜索请求不再带整套 media 工具（约省 5k+ schema）；再拆 layout 省更多。
- **风险/验证**：误判关键词会隐藏工具，靠 `load_guide` 兜底 + 触发矩阵测试验证。

### 4. 核心提示接近上限、重复与条件化

- **方案**：核心目标压到约 2,300–2,400 字符：
  - 删去 write_document/create_document 细节（write guide 已有），核心只留一句路由；
  - 删去 apply_ops 原子性/dryRun 等细节，保留简短路由；
  - 删除核心中的 18 stage 名单，改为“需要规则时 load_guide([stage])，stage 名见工具 enum”；同步压缩 `LOAD_GUIDE_TOOL.description` 中重复名单；
  - `decide` 行条件化：`createDocsSkill` 增加 `decisionEnabled?: () => boolean`；本地决策启用时**保留该行并纳入核心预算**（短确定性编辑优先交给本地决策），仅在禁用时省略；
  - 修正 `apply_ops` 过期描述（见第 5 项）。
- **收益**：基础核心降到约 2.3–2.4k（本地决策启用时仍保留 `decide` 行），最坏语言下余量从约 121 字符扩大到约 300–400；禁用本地决策时再省该行。
- **风险/验证**：路由精简可能增加额外 `load_guide` 轮次；用典型请求（字体字号、选区改写、长文、独立新文件）回归；测试分别验证 decide 启用/禁用。

### 5. `apply_ops` 描述过期与 ops guide 加载

- **方案**：先改文案（低风险）：`apply_ops` 描述改为“Before the first call, load the relevant ops guide via load_guide(["ops-format"|"ops-structure"|"ops-table"|"ops-fields"]) unless its rules are already in context.”；核心加一句极短提示（用第 4 项压缩出的空间）。若仍出现参数猜测错误，再加一个约 500–800 字符的 `ops-quick` 自动摘要（常见 op 与示例），完整 ops 仍按需加载。
- **收益**：减少首轮错误/重试；不增大 3,000 字符的 system 预算。
- **风险/验证**：新增工具描述会增大 schema；用格式类测试/e2e 检查首轮会先 `load_guide` 再调用。

### 6. `insert_picture` 归属与工具/指南一致性

- **方案**：`TOOL_PACK` 支持多 stage 归属（`PromptPack | PromptPack[]`），`toolsFor` 命中任一启用 stage 即保留；`insert_picture` 设为 `['layout','media']`（若拆分 media 则为 `['layout','image']`）。同时修正过时名称：`LAYOUT_GUIDE`、`style-ops.ts`、`word-templates.ts` 提到的 `apply_style` 工具实际不存在，应改为“applyStyle op via apply_ops”。增加静态测试扫描 guide 中被提到但 `AGENT_TOOLS` 不存在的工具名，防止漂移。
- **收益**：图片附件场景下 `insert_picture` 真正可见；修正错误引导。
- **风险/验证**：多归属让 layout 或 image 任一启用时都带 insert_picture（schema 1,858）；更新工具过滤测试与 docs-skill 工具列表测试。

### 7. 大 guide 与重复来源

- **方案**：
  - 拆 `ops-common`（apply_ops 原子性说明 + Target 接口 + Discipline + Known error cases），任一 ops stage 加载时先附带一次 common；四个 ops stage 只留各自 op 签名和 recipes；同轮加载多个 ops stage 时 common 去重一次；删除 `OPS_GUIDE` 中重复的 formula 配方行。
  - `write` guide 移除完整 HTML 规则（约 2.3k），只留 writing/new-document 规则并指向 `load_guide(['html'])`。
  - 统一 HTML 规则事实源：标签/表格/公式/布局 CSS/语言规则抽成结构常量，由 `HTML_RULES` 与 `WRITER_HTML_RULES` 各自派生差异；legacy 的 HTML 章节引用同一源。
  - attachments/kb 已由共享 skill context 注入，保留 `load_guide` 兼容但避免重复注入；legacy 只作迁移源，不直接删旧规则以免丢信息。
- **收益**：多 ops stage 同轮加载少约 8–11k 重复字符；load write 少约 2.3k；规则维护单一来源。
- **风险/验证**：现有测试要求 legacy bullets/recipes 仍出现在某 guide，需要保证每条规则唯一归属；新增“同时加载 ops-format + ops-table 时 common 只出现一次”测试。

### 8. 工具 schema 总量与长描述

- **方案**：先建 schema 预算清单（已可脚本化），设软上限（例：单工具 ≤2,500、核心 12 工具 ≤9,000、全量 ≤38,000）。逐项精简顶层长描述，保留参数名/类型/required/默认值和不可逆副作用语义，把重复解释/示例/长选项说明移到对应 stage guide。优先处理 `generate_mindmap`、`define_style`、`set_page_setup`、`create_document`、`insert_picture`、`insert_text_box`、`set_watermark`。重复字段结构抽公共生成片段（目标 provider 支持 `$ref` 才用 `$defs`，否则生成时展开）。
- **收益**：每次按需启用工具少数千至一万字符上下文，对 8k 本地模型尤其重要；目标先减到约 30k–35k（约省 15–20%）。
- **风险/验证**：schema 是正确调用工具的主要依据；按 pack 分批改，保留各工具成功回归样例与现有 e2e，不退化参数调用。

## 十、结合本地决策能力的补充方案

> 前提：本地决策模型（System One，Kev-0.8B/4B 等）已可用；它不是聊天模型，只能根据短意图、少量布尔状态和候选 label/when 做闭合选择，然后由应用的确定性执行器执行。

### 10.1 分工判断

| 场景 | 推荐路径 | 说明 |
| --- | --- | --- |
| 纯文本、短意图、无附件/图片/附加技能；简单确定的编辑/操作（字体、字号、行距、文字样式、查找替换、套用样式） | **本地决策优先**（现有 pre-route） | 候选固定、参数可确定性解析、结果可撤销；成功时直接跳过主 LLM |
| 主 LLM 正在处理复杂任务，其中含一个简单确定的子操作 | 主 LLM 调用 `decide(intent=用户原话)` | 本地执行确定性 op；`fallback/ask/超时/shadow` 时主 LLM 继续常规工具或向用户确认 |
| 文档阅读、改写、润色、翻译、总结、生成、多步规划、有附件/图片/技能、上下文依赖的选择 | **主 LLM 优先** | 本地决策没有文档内容/生成能力/工具循环 |
| 用户问“A 和 B 哪个更合适”等语义选择 | **不建议本地决策** | 缺少文档和会话上下文，选项概率不等于正确决策 |
| 短提示属于哪类编辑/该收窄哪些工具（阶段选择） | **可选实验**（后续评估） | 只做内部窄范围路由，高置信才采用，否则回退关键词触发/全部核心工具 |

### 10.2 适用边界（必须保持）

- 现状：`candidateSkills` 每 app 过滤 `local !== false` 并按 `needs` 过滤，最多约 10 个候选；Docs 当前 6 个本地技能 + `none` 逃生项。
- 输入：意图文本 ≤512 字符、`hasSelection/hasDocument` 等少量布尔状态；不发送文档正文、样式表、附件内容。
- 置信度：高置信（≥0.6）才自动执行；0.35–0.6 走询问/回退；更低回退；低置信绝不直接执行写操作。
- 延迟：pre-route 1 秒超时 + 60 秒冷却 + 主进程取消；未就绪/超时/异常直接回退主 LLM，不能阻塞用户。
- 资格：目前 pre-route 排除附件、图片、附加技能、内部队列消息和展示文本不一致的回合；建议先保持这条边界，不贸然放宽。
- shadow 模式只记录不执行。

### 10.3 建议落地步骤

1. **基线测量**：记录本地决策各分支（skill／ask／fallback／超时／cooldown）命中率、p50/p95 延迟、pre-route 跳过主 LLM 的比例，以及执行失败/撤销率；准备一组短提示样本做回归。
2. **保持现有 pre-route 为第一优先**：将现有 6 个 Docs 本地技能继续作为简单确定操作的首选路径；同时给主 LLM 的 `decide` 行做条件化（本地决策启用时保留并纳入核心预算，禁用时省略）。
3. **谨慎扩展本地技能**：只增加“参数可确定性解析 + 结果可撤销 + 不依赖文档语义”的技能（可评估对齐、缩进、标题级别、列表等），需控制在候选上限内（Docs 6 个 + `none`，最多再加约 3 个）；不把润色/生成/批处理等 `local:false` 技能放入本地快捷候选。每次扩容后用样本测选择准确率和参数解析失败率。
4. **可选：短选择/阶段路由实验**：若希望用本地决策替代部分关键词触发，先实现独立的窄选项集（≤8–10 个，如 edit-format / structure-table / media-image / layout-template / comments-revisions / none 等），只在本地 ready 且高置信时采用，把本轮工具集收窄；低置信/超时/服务不可用/未命中一律回退现有 `PACK_KEYWORDS`。**先用离线样本对照“关键词 vs 本地路由 vs 主 LLM”的准确率、延迟、回退率，达标后再默认启用**；不要让本地决策参与文档内容推理或用户可见的语义二选一。
5. **验收指标**：自动执行分支样本正确率不低于主 LLM 基线（建议目标 ≥95%），错误写入/误执行率为 0（保持可撤销），本地失败/低置信能稳定回退，不增加用户等待；若指标不达标只保留为 shadow/诊断或关闭。

### 10.4 对已有 8 项方案的影响

- 第 1/2 项（上下文减重）仍成立；简单确定性请求由 pre-route 跳过主 LLM，复杂请求中 loaded/state guide 的重复注入才需重点优化。
- 第 3 项（关键词触发）先做确定性收紧与 media/layout 拆分；本地短选择路由只作为第二阶段的实验项，并始终保留关键词回退。
- 第 4 项（核心压缩）必须把本地决策启用时的 `decide` 行计入 2.3–2.4k 目标；`decide` 行条件化只为禁用场景省字符，不能因为压缩把启用场景的必要提示删掉。
- 第 5/6/7/8 项不变；第 6 项的多 pack 映射在拆分 media 后为 `['layout','image']`。

## 十一、推荐落地顺序（修订）

1. **先测量本地决策基线**（命中率、延迟、fallback、样本正确率），同时做低风险修正：第 5 项 `apply_ops` 文案 + 第 6 项 `insert_picture` 多 pack 映射与 `apply_style` 过时文案。
2. **上下文减重**：第 1 项 loaded guide 不重复注入 + 第 2 项状态 guide 首次/变化投递；随后按第 3 项收紧关键词并加触发矩阵测试。
3. **核心与本地决策协同**：第 4 项核心压缩（保留启用时的 `decide` 行，禁用时条件省略）；在基线数据支持下决定是否扩展 2–3 个确定性本地技能。
4. **可选的本地阶段路由实验**：独立评估后再决定是否替代部分关键词触发，必须保留 `PACK_KEYWORDS` 回退。
5. **内容去重与 schema 压缩**：第 7 项 ops-common/write/html 去重、第 8 项工具 schema 精简；每步独立验证并保留回归数据。
## 十二、实施状态（2026-12-21 修订）

已落地：

1. **loaded guide 不重复注入**：`pendingCapabilityGuides` 跳过 `loaded` stage（其规则已在 `load_guide` 工具结果历史里），每轮只加一行 `<loaded-stages>…` 提醒；`newChat` 调用 `resetPacks()` 清空会话状态。
2. **状态触发 guide 首次/变化投递**：`docs-skill` 为 comments（未解决评论列表）、hdrftr（页眉页脚文本）、image（图片附件路径集合）生成指纹，传入 `packsFor` / `pendingCapabilityGuides`。签名不变不重复注入完整 guide；变化时重新注入。关键词触发的 stage 仍按每轮一次。
3. **媒体 stage 拆分 + 关键词收紧**：`media` 拆为 `search`（web_search）、`image`（image_search / insert_image / crop_image / image_to_document / analyze_media / generate_image）、`chart`（insert_chart / edit_chart）；`template` 不再匹配「样式/排版」，`layout` 保留；图片附件状态只启用 `image`。
4. **核心提示压缩与 decide 条件化**：`AGENT_SYSTEM_PROMPT` 核心从 2,703 降到 **1,990 字符**（英文组装 2,082；最长语言后缀下约 2,172）；本地决策启用时追加 `DECIDE_PROMPT_LINE` 后核心 2,223、英文 2,315、最长语言约 2,399，仍远低于 3,000。`AiPanel` 把本地决策设置传入 `createDocsSkill`。
5. **`apply_ops` 文案修正**：改为首次调用前用 `load_guide` 加载 `ops-format/ops-structure/ops-table/ops-fields` 指南；`style-ops.ts`、`word-templates.ts` 中的旧 `apply_style` 工具名改为 `applyStyle op via apply_ops`。
6. **`insert_picture` 多 pack 归属**：`TOOL_PACK` 支持 `PromptPack | PromptPack[]`，`insert_picture` 归 `['layout','image']`；`packsOfTool`/`toolsFor` 任一启用即保留工具。
7. **ops-common 去重与 write/html 去重**：`buildOpsGuides` 拆出 `OPS_COMMON_GUIDE`（原子性说明 + Target + Discipline/错误案例），`guideFor` 保持单 stage 完整，`guideForMany` 与 `pendingCapabilityGuides` 在多 ops stage 同轮加载时 common 只出现一次；`write` 指南不再复制完整 HTML 规则，改为指引 `load_guide(["html"])`。
8. **schema 首批精简**：压缩 `generate_mindmap` 递归节点 schema 的重复描述（agent-core）。其余大 schema（`define_style` / `set_page_setup` / `create_document` / `insert_text_box` / `insert_picture` / `set_watermark`）留待下一批分批处理。

验证：Docs 类型检查通过；受影响测试 `prompt-packs`、`docs-system-prompt`、`ops`、`word-templates`、`mind-map`、`ai-doc-nav` 共 134 项通过，Docs AI 工具回归 89 项通过。

暂缓/可选：

- 可选的 `layout` 再拆成 `page` 与 `styles`（本次只拆分 media，layout 保留以控制改动面）；
- 完整 HTML 规则源统一（writer / html stage / legacy 已减少重复，但尚未抽成单一结构常量）；
- attachments/kb 指南在共享 skill context 已注入时的进一步去重；
- 其余大工具 schema 的逐项精简（先按 pack 分批，避免影响工具调用准确率）；
- 本地决策扩展技能/阶段路由实验（按第十节方案，需先测基线再决定）。

## 十三、二轮整改（2026-12-22）

已落地：

1. **关键词 guide 跨轮去重**：`prompt-packs.ts` 新增 `deliveredSession`，关键词触发的 stage guide 整个会话只自动注入一次（状态触发仍按签名变化重投，`load_guide` 仍 sticky）；`loadedStagesNote()` 提醒名单同时包含 `loaded` 与 `deliveredSession`，循环提及同一主题不会每轮重复注入整段 guide。`resetPacks()` 清空。
2. **工具 schema 压缩**：保留参数名/类型/required/enum/默认值与副作用语义，压缩 descriptions：
   - 全部 47 个工具 schema：41,616 → **37,674**（约 -9.5%）；
   - 核心 12 个工具：10,230 → **8,652**（约 -15.4%）；
   - 重点项：`create_document` 2,255 → 1,898、`write_document` 1,410 → 1,230、`replace_blocks` 871 → 671、`read_blocks` 722 → 612、`define_style` 3,637 → 3,262、`set_page_setup` 2,361 → 2,246、`generate_mindmap` 2,907 → **1,912**（递归节点 schema 只在根层保留 descriptions）、`insert_picture` 1,858 → 1,714、`insert_text_box` 1,810 → 1,713、`set_watermark` 1,219 → 1,013、`crop_image` 1,127 → 992、`image_to_document` 1,101 → 929、`edit_chart` 1,058 → 958。
3. **核心 system 预算不变**：关闭决策 1,990、带语言后缀 2,082、带动态上下文 2,166；启用决策 2,223，均 ≤3,000。

验证：agent-core/docs 类型检查通过；`prompt-packs`、`docs-system-prompt`、`mind-map`、`ai-page-setup`、`ai-style-floating-tools`、`ai-chart-tools`、`ai-image-document-tools`、`ai-command-tools`、agent-core `mind-map` 共 9 文件 **139 项通过**；Docs 与 Shell 构建通过；`win-unpacked` 打包成功（1 个 lnk）。

仍保留：legacy/OPS 指南继续作为 guide 源、本地决策阶段路由实验（需先测基线）。

## 十五、四轮整改（2026-12-22）

已落地：压缩按需 guide 的长篇规则正文（工具 schema 保持不变）：

1. **legacy 规则段落压缩**：`# Tool usage` 14 条 bullet、`# Sizes, measurements and wording` 8 条、`# Comments`、`# Template filling`、`# Fields, footnotes & endnotes`、`# Headers & footers`、`# Answer citations`、`# Tracked revisions`、`# Mind map` 全部重写为更短表述；保留所有工具名、路由关键词、op/字段语义与测试锚点（`reply_comment`、`never invent facts to fill a field`、`insert_footnote`、`set_header_footer`、`read_revisions`、`generate_mindmap`、`write_document`/`create_document`、`字号`、无 CJK 的 mindmap 段）。
2. **OPS_COMMON_GUIDE 压缩**：2403 → **2091** 字符（atomicity 说明、Target 字段注释、Discipline、BC-1..4、公式/表格/封面示例）；op 签名由 `opSignatures()` 生成，未改动；保留 `Ops:` / `Common recipes:` / `Discipline:` 结构标记与所有 op 签名/配方。
3. **guide 实测变化**（压缩前 → 后）：
   - `ops-format` 8,209 → **7,562**、`ops-structure` 5,929 → **5,052**、`ops-table` 6,710 → **5,833**、`ops-fields` 5,034 → **4,705**；
   - `write` 1,194 → **975**、`comments` 1,123 → **886**、`template` 2,027 → **1,979**、`notes` 964 → **789**、`hdrftr` 663 → **592**、`revisions` 1,101 → **905**、`mindmap` 1,051 → **850**、`search` 169 → **141**、`image` 1,211 → **1,108**、`chart` 246 → **177**；
   - `html` 保持 2,071，核心 system 仍为关闭决策 1,990 / 启用决策 2,223（含 runtime+fr 2,082，带动态上下文 2,166），≤3,000。

验证：Docs 类型检查通过；`prompt-packs`、`docs-system-prompt`、`ai-doc-writer`、`ops`、`mind-map`、`ai-page-setup`、`ai-style-floating-tools`、`ai-chart-tools`、`ai-image-document-tools`、`ai-command-tools`、`ai-doc-nav`、`word-templates` 及 agent-core `mind-map` 共 13 文件 **242 项通过**；Docs 与 Shell 构建通过；`win-unpacked` 打包成功（1 个 lnk）。

## 十四、三轮整改（2026-12-22）

已落地：

1. **HTML 规则源统一并修正标签表**：`protocol.ts` 抽出 `HTML_ALLOWED_TAGS`、`HTML_TABLE_RULE`、`HTML_PRE_QUOTE_RULE`、`HTML_FORMULA_RULE`、`HTML_LAYOUT_RULE`、`HTML_SECTIONS_RULE`、`HTML_LANGUAGE_RULE` 共享常量，`WRITER_HTML_RULES` 与 `HTML_RULES` 各自从共享规则派生差异。顺带修正 `HTML_RULES` 的“允许标签”列表漏写 `formula`（规则正文本身已说明 `<formula>`）。
   - HTML guide（含标题）2,287 → **2,071**；`Writer` 规则 1,113 → 1,135，writer system（含语言后缀）**1,937 ≤ 2,000**（测试通过）。
2. **去掉 OPS_GUIDE 的重复公式语言说明**：`Common recipes` 中“The formula language”出现两次（一份带 VLOOKUP 说明、一份不带），删除短的重复行。`ops-table` guide 6,710 → **6,468**（每条 ops-table 加载少 241 字符）。
3. **核心 system 预算复核**：关闭决策 1,990（+runtime+fr 2,082，带动态上下文 2,166）；启用决策 2,223，仍 ≤3,000。

验证：Docs 类型检查通过；相关测试 `prompt-packs`、`docs-system-prompt`、`ai-doc-writer`、`ops`、`mind-map`、`ai-page-setup`、`ai-style-floating-tools`、`ai-chart-tools`、`ai-image-document-tools`、`ai-command-tools`、agent-core `mind-map` 共 11 文件 **223 项通过**；Docs 与 Shell 构建通过；`win-unpacked` 打包成功（1 个 lnk）。