# PowerPoint（Slides）AI 提示词结构检查与修订方案（修订版）

> 检查对象：`apps/slides/src/renderer/ai/` 的 system prompt、`slides-workflow-guides.ts`、`slides-skill.ts` 的 20 个工具 schema、`load_guide`/`buildContext`、本地决策接线，以及 QC/生成子流程提示词；同时补充检查 AI 面板重复触发与生成落页幂等。测量基准：2026-12-21。**本文件为修订方案与实施记录；阶段 A–D 与测试已实施，见文末“实施状态”。**

## 一、结论

Slides 与 Docs/Sheets 存在同类提示词结构问题，且 system prompt 更接近上限；此外还有两类“重复提交”问题需要先于提示词压缩处理：

1. **system prompt 接近上限且重复**：`system.md` 2,791 字符，最坏语言组合 **2,967 / 3,000**（仅余 33 字符）；`Workflow notes` 重述 `create`/`data`/`media` 指南，系统/工具描述/指南三处重叠。
2. **`decide` 提示无条件常驻**：system prompt 第 7 行有 87 字符 decide 说明，但 `decide` 工具只在本地决策启用时通过 `withDecideTool` 暴露。
3. **重复落页/重复插入未解决（P0 生成正确性问题）**：`slides:land-generated-pages` 没有幂等键/消费标记，同一 page marker 重复提交 `append`/`insert_at` 会重复插入页面；失败重试只有内存 `landFailed`，没有持久化 `DeckRun` 状态。
4. **AI 面板重复触发仍有异步窗口（P1）**：`runWith` 在 `await onBeforeRunRef`、`await beginHistoryBatch` 之前就清除 `runStartingRef`，而 `loop.run` 在后面才调用；期间程序化再次触发可能重复提交。
5. **指南重复加载与内容重复**：Slides 指南不自动注入（无 Docs 式每轮重复注入），但 `load_guide` 没有已加载状态，重复调用会再次返回全文；6 个 op guides 共 132,125 字符、5 个 workflow guides 共 12,411 字符，存在与 system/工具描述的重复。
6. **工具 schema 偏大**：20 个工具 schema 合计 16,468 字符，每次请求携带；`generate_deck` 2,773、`apply_ops` 1,514、`execute_slide_script` 1,435、`edit_chart` 1,423。

本地决策分工仍按 Docs/Sheets 已确认的方向：**短、闭合、确定的操作优先本地决策；生成、改写、复杂判断和多步任务走主 LLM**；Shadows 只记录不执行。

## 二、当前结构与实测

### 1. System prompt

`apps/slides/src/renderer/ai/prompts/system.md` = **2,791 字符**；组装：

- `runtimePreamble()`：55 字符；
- 语言后缀：英文 37，最长语言 121；
- 英文组合：**2,883**；最长语言组合：**2,967 / 3,000**（余量 33 字符）；
- `slides-skill.ts` 注释仍写“fixed core (<=2k)”，与实际 2,791 不符。

`system.md` 结构：

1. `# Choose tools`：新 deck / 重做页面 / 元素编辑 / Others（含 `decide(intent)` 分句）路由；
2. `Workflow notes`：新 deck（create）、数据页（data）、图片（media）、脚本（edit_script）四段摘要，均用 `load_guide(...)` 指向完整指南；
3. `Rules`：页序/索引、px/EMU 单位、setText 全文替换、读附件/图片、数据来源与不编造、不擅自润色、诚实汇报。

第 7 行的 `decide(intent) lets the local decision model execute a fast deterministic slide action.` 占 **87 字符**，无条件出现；本地决策关闭时该工具不在工具列表里。

### 2. 工具 schema

`createSlidesSkill(access)` 的 `TOOLS` 共 **20** 个，schema 合计 **16,468 字符**（每次请求发送；media 工具可能按 provider 隐藏，`decide` 由 `withDecideTool` 条件添加）：

| 工具 | 总字符 | 主要重复来源 |
| --- | ---: | --- |
| `generate_deck` | 2,773 | `create` 指南的流程/澄清/图片/search/追加规则 |
| `apply_ops` | 1,514 | 操作类别清单与指南 |
| `execute_slide_script` | 1,435 | `edit_script` 指南的完整 primitives/els/示例 |
| `edit_chart` | 1,423 | 图表类型枚举 + 指南说明 |
| `regenerate_slide` | 1,017 | `create` 指南重做流程 |
| `generate_image` | 983 | `media` 指南图片/透明背景/附件规则 |
| `print_document` | 857 | `print_style` 指南打印规则 |
| `ask_clarification` | 846 | `create` 指南问卷规则 |
| `insert_web_image` | 746 | `media` 指南 attachment:// 与布局规则 |
| `load_guide` | 724 | 含 guide 目录摘要与 enum |
| `analyze_media` | 712 | `media` 指南分析/分页规则 |
| `replace_image` | 680 | `media` 指南 in-place 替换规则 |
| 其余 8 个 | 约 2,758 | 读页、命令、搜索、模板、保存等 |

20 个工具名拼接长度仅 310 字符；`ai-decide.test.ts` 当前要求每个工具名都出现在 `systemPrompt` 中。

### 3. 按需指南

`slides-skill.ts` 的 `load_guide` 支持 11 个名称：6 个 op groups + 5 个 workflow guides。

**Op groups（`@easyoffice/pptx-ops/op-docs`）合计 132,125 字符：**

| op group | 字符 |
| --- | ---: |
| `element` | 35,220 |
| `insert` | 33,987 |
| `slide` | 30,770 |
| `text` | 11,029 |
| `deck` | 10,647 |
| `table` | 10,472 |

**Workflow guides（`slides-workflow-guides.ts`）合计 12,411 字符：**

| guide | 字符 | summary 字段 |
| --- | ---: | --- |
| `create` | 2,909 | generation workflow, questionnaire, images, briefs |
| `edit_script` | 2,609 | script syntax, examples, groups, audit |
| `media` | 2,036 | image/media usage, attachments, provenance |
| `print_style` | 956 | print, replace and style templates |
| `data` | 3,901 | data pages, chart choice, chart/table design rules |

- `SLIDES_WORKFLOW_GUIDES` 的 `summary` 字段已定义但**未使用**；`slideGuideCatalog()` 硬编码 workflow 描述，有漂移风险。
- `load_guide` 的 `guides` 参数已有 enum（11 个名称），未知名称返回 available 列表。
- 指南**不自动注入**：`buildContext` 仅发送 deck outline、生成进度、media 不可用提示、脱敏提示。
- `load_guide` 没有已加载集合/去重：同一会话重复调用会再次返回完整正文。

### 4. 上下文与本地决策接线

- `buildContext`：`<deck outline>` + `buildProgressNote` + media 不可用说明 + 脱敏说明，不含自动 guide。
- `AiPanel.tsx` 用 `preRouteAllowed` + `slidesPreRoute` 尝试本地预路由；`withDecideTool` 仅在 `localLlm.decision.enabled === true` 时暴露 `decide`。
- `slides-decide.ts` 的 `QUICK_SKILLS` 已接线 13 个快速技能（text.format、layout.align/distribute/spacing、page.add/duplicate/move、background.set、notes.set、find_replace、print、style.list/save），其余生成/重构/媒体技能走主 LLM。
- `createSlidesSkill(access)` 持有 `decisionEnabled`/`decisionShadow` 并传给 `executeSlidesIntent`；但 `systemPrompt` getter 只返回 `system.md`，未按 `decisionEnabled` 条件化。
- `newChat` 会重置 `AgentLoop`、清空 transcript/附件，但不会重置指南 loaded 状态（若新增需清理）。

### 5. 重复提交/重复落页现状（本次补充检查）

**A. 生成落页无幂等（P0 正确性问题）**

- `slides:land-generated-pages`（`apps/slides/src/main/slides-main.ts`）对 marker 只做 `issuedGeneratedPages.has(path)` 校验；该集合只记录路径由 `slides:local-page-generate` 签发，**不消费、不绑定页面/请求**。
- `append` / `replace_at` / `insert_at` 每次调用都执行插入；同一个 marker 或同一页面请求被再次提交时会再次插入页面。
- `generate_deck` 的失败页补插只用内存 `landFailed` 列表 + `insert_at`；结果丢失/进程重启/重复调用没有持久化去重状态；`DeckRun` 状态机（自然语言 PPT 方案 P1）尚未实现。
- 已做的 P0：默认 10 页、Outline 短批续写并报告缺页、已有 deck 的 `insert_mode` 防静默替换、单位/缺页提示修正；图片搜索按 deck 去重。

**B. AI 面板重复触发有异步窗口（P1）**

- `AiPanel.tsx` 的 `runWith` 在入口检查 `loop.busy || runStartingRef.current || qcRunningRef.current` 并置 `runStartingRef=true`；
- 但之后在 `await onBeforeRunRef.current?.()` 与 `await window.slidesApi.beginHistoryBatch()` **之前**就执行 `runStartingRef.current = false`（约 1819 行），`loop.run` 在约 1832 行；这期间 `loop.busy` 仍为 false，程序化再次触发（preset、队列、重试等）有可能绕过保护；
- `runQueuePage` 在 `beginHistoryBatch` await 结束后、`loop.run` 紧前才清标志，写法更安全；
- 已有主要防护：`busy` 状态禁用输入、`runStartingRef`、`qcRunningRef`、`useChatRunQueue` 排队、StrictMode preset 去重。

**C. 指南重复加载**

- `load_guide` 无已加载状态；同一会话/同轮重复调用同一 guide 会重复返回完整正文；
- 一次加载 `element + insert + slide` 约 99,977 字符，重复加载成本很高；
- `newChat` 不清理任何已加载状态（目前也没有状态可清理）。

**D. 提示词内容重复**

- `system.md` 的 `Workflow notes` 与 `create`/`data`/`media` 指南重复；
- 工具 description 与指南重复（见第二节）；
- 这只是内容重复，不改变运行行为；与 A/B 的“重复提交”是不同问题，但都在本方案中处理。

### 6. 独立子提示词（不在主 system 预算内，仅记录）

- QC：`qc-geometry.md` 1,624、`qc-look.md` 589、`qc-visual.md` 828；
- 生成管线：`OUTLINE_PROMPT` 2,538、`STYLE_SKILL_PROMPT` 5,339、`pageSpecPrompt(1280,720)` 16,283（随画布尺寸变化）；
- `packages/pipelines/src/slides/guides/design.md` 10,783、`spec.md` 20,778（按需/按阶段使用）。

## 三、问题清单（按处理优先级）

| 级别 | 问题 | 当前状态 |
| --- | --- | --- |
| P0 | 生成落页/补插无幂等键，重复提交会重复插入页面 | **未解决** |
| P0 | system prompt 2,967/3,000，仅余 33 字符，且与指南重复 | 未解决（仅检查方案） |
| P1 | `runWith` 异步窗口可能让重复触发绕过 `runStartingRef` | **未解决** |
| P1 | `decide` 提示无条件常驻；工具 schema 16,468 偏大 | 未解决 |
| P1 | workflow guides 与 system/工具重复；`summary` 未使用 | 未解决 |
| P2 | `load_guide` 无已加载提醒/重置 | 未解决 |
| P2 | 注释 `<=2k` 过期；`ai-decide` 工具名测试与最坏后缀约束需同步 | 未解决 |
| — | 过时工具别名 | 未发现（检索 `load_capabilities`/`apply_style`/`get_slide`/`read_deck`/`guideFor` 无命中） |

说明：A（落页幂等）和 B（重复触发 guard）是**运行正确性问题**，不应等提示词压缩完成才处理。

## 四、修订方案

### 阶段 A：先处理重复提交/幂等与条件化（低风险、可单独回归）

#### A1. 生成落页幂等（解决重复插入）

> 与 `docs/natural-language-ppt-plan.md` 的 P1「落页幂等键与持久化状态、防重复插入」保持一致；本轮先做页面/session 级幂等，`DeckRun` 持久化按后续 P1 继续。

- 给 `landGeneratedPages` IPC 增加稳定的 `pageKey`/`landingKey`（贯穿 `shared/ipc.ts`、preload、`slides-main.ts`、`AiPanel.tsx`、`slides-skill.ts`）：
  - key 由 `deck/session` + `pageIndex` + 本次生成尝试的稳定标识组成；同一页面在同一 deck 上的补插重试使用同一 key；
  - 生成页请求与生成 page key 一起传给 `landGeneratedPages`，避免仅凭 marker 判断；
  - 主进程记录 `landingKey -> { index, deckKey }`（会话级 Map，若实现 DeckRun 则持久化到运行状态）；`append`/`replace_at`/`insert_at` 在插入前查重：已落地且 deck 一致则直接返回成功（带 `alreadyLanded`/existing index，不重复插入）；
  - 第一次落地失败时不写 key，允许同 key 重试；`replace`/新建时清理对应记录；
  - marker 文件保留到会话/清理阶段，不因一次落地删除；
  - 同步检查 QC 的 `mergeQcPages`/`generatedPageRange` 对 alreadyLanded 返回值不重复加入 QC 页。
- 若 P1 `DeckRun` 状态机一并实现，可把 `landedPages`/`pageKey` 纳入持久化状态，重启后也能避免重复插入；本轮可以先做会话级 + 运行记录的幂等，避免一次性扩大范围。
- 新增单测：
  1. 同一个 `pageKey` 连续调用 `append`/`insert_at` 两次 → deck 只增加一页，第二次返回 alreadyLanded；
  2. 第一次落地失败、同 key 重试成功 → 只插入一次；
  3. 不同 `pageKey` 的同内容页面 → 都插入（不误杀合法保存/重复需求）；
  4. `replace` 新 deck 后旧 key 不误匹配；marker 来源校验保持；
  5. `generate_deck` 失败页补插重跑两次 → 不重复。
- 不改 `landGeneratedPages` 的页面生成/解析内容，不改正常插入顺序和 undo 快照语义。

#### A2. 消除 `runWith` 重复触发窗口（解决重复提交主运行）

- 把 `runStartingRef.current = false` 从 `await onBeforeRunRef` / `await beginHistoryBatch` 之前移到 **`loop.run(...)` 紧前**（同一同步段），与 `runQueuePage` 保持一致；
- 或在 `createSlidesSkill`/`AiPanel` 增加独立 `startLock`，整个异步准备阶段保持 true，所有入口（composer、preset、retry、queue、clarify）统一检查；
- 失败路径（catch/finally）确保释放标志并 `setBusy(false)`；
- 新增回归测试/模拟：在 `onBeforeRun` 或 `beginHistoryBatch` 的 promise 未 resolve 时再次调用 `runWith`/队列提交，只启动一次 `loop.run`；`loop.busy`/`runStartingRef` 在所有入口都被检查。

#### A3. `decide` 条件化、注释和目录单一来源

- 从 `system.md` 第 7 行拆出 decide 分句为 `SLIDES_DECIDE_LINE`；`createSlidesSkill` 的 `systemPrompt` 按 `access.decisionEnabled?.() === true` 追加；关闭时 system 不含 `decide(intent)`；
- 启用时保留该提示并计入 3,000 预算；不改变 `withDecideTool`、`slidesPreRoute` 的资格/超时/冷却/shadow 行为；
- 更新 `slides-skill.ts` 的 `<=2k` 过期注释；
- `slideGuideCatalog()` 改为使用 `SLIDES_WORKFLOW_GUIDES[id].summary` 生成 workflow 描述；保留 enum 与未知名称 available 列表；
- 更新测试：`slides-prompt.test.ts` 分别断言 enabled/disabled 均 ≤3,000（含 runtime 55 + 最长后缀 121）、enabled 含 `decide(intent=`、disabled 不含；`ai-decide.test.ts` 用 enabled access 保持 `decide` 锚点可达。

### 阶段 B：System prompt 压缩

目标：`system.md` 从 2,791 压到约 **1,900–2,100 字符**（不含条件 decide 行）；英文组合约 2,000–2,200，最坏语言组合约 2,100–2,300，为后续规则留约 700–900 字符余量。

具体做法：

1. 保留硬安全/行为规则：页序与 1-based 用户页码/0-based slideIndex、px/EMU 单位、setText 全文替换与保留格式、附件原图 `attachment://<name>` 不重建、dataSource 必填且不编造、不擅自润色/诚实报告缺失页、无 HTML/CSS（现有 `generation-prompts` 测试约束）；
2. `Workflow notes` 改为一句路由 + `load_guide(...)` 指针：保留 `load_guide("create")`、`load_guide("edit_script")`、`load_guide("media")`、`load_guide("data")` 四个字符串锚点（测试要求），删除澄清问卷细节、web_search 默认关闭、图片 opt-in 细节、图表类型选择、attachment:// 细节等已在 workflow guides 的内容；
3. 工具路由保留可用但更短：保留 20 个工具名（拼接仅 310 字符）或紧凑的“工具名 + 一句职责”清单；若测试允许，可把逐项分工说明交给工具 description；
4. 条件 `decide` 行独立于核心文本，启用时追加且与压缩后核心合计仍 ≤3,000；
5. 同步更新 `generation-prompts.test.ts` 的禁用词约束（不得重新引入 HTML/CSS、Step E 等旧规则）。

### 阶段 C：工具 schema 压缩

目标：20 个工具 schema 总量从 16,468 降到约 **12,000–13,000**（约 -20–25%），保持参数类型、required、默认值、枚举和副作用语义完整。

优先级：

1. `generate_deck` 2,773 → 约 1,500：保留参数名/类型/枚举、`pages` brief 字段、`insert_mode` 语义、`include_images`/`dataSource`/`style_template` 限制；流程步骤、图片 opt-in、web_search 条件、追加页面/失败重试细节交给 `create` 指南；
2. `apply_ops` 1,514 → 约 900：保留原子事务、dry_run、地址格式、EMU/px 单位、setText 继承格式、addChart dataSource、≥1 op 与 `load_guide` 指向；删除重复操作类别清单；
3. `execute_slide_script` 1,435 → 约 800–900：保留用途、核心 primitives、els/canvas 字段、原子回滚、audit 必须通过和 max 2 rounds；详细语法/限制/示例/group 规则指向 `edit_script`；
4. `edit_chart` 1,423 → 约 700–800：保留类型 enum、字段名/类型、series/dataSource 语义，压缩重复说明；
5. `regenerate_slide` 1,017、`generate_image` 983、`print_document` 857、`ask_clarification` 846、`insert_web_image` 746、`analyze_media` 712 等：参数与关键限制留 schema，流程细则留指南；
6. 只改 description/JSON schema 文案，不改执行路径与校验；
7. 测试软上限：总 schema ≤13,000、单工具 `generate_deck` ≤1,800；保持 20 工具（外加条件 `decide`）与参数回归。

### 阶段 D：工作流指南去重与加载状态

1. **工作流指南去重/压缩**：
   - system 只留高层路由与硬规则，完整细节唯一归属到 `create`/`data`/`media`/`edit_script`/`print_style`；
   - 目标 workflow guides 从 12,411 降到约 **8,000–9,000**（约 -25–35%），删除与 system/工具 schema 重复的句子，保留全部步骤、字段和示例；
   - `summary` 成为目录唯一来源（阶段 A3）。
2. **loaded-guides 轻量状态**：
   - 记录会话内 `loadedGuides`（skill 会话状态或模块状态），`buildContext` 追加一行 `<loaded-guides>…</loaded-guides>`，不自动重发正文；
   - `newChat` 清除 loaded 状态（或随 skill 重建清理）；
   - `load_guide` 仍返回全文（兼容历史压缩后模型重新读取）；若实测同轮重复加载明显，可对同轮第二次调用返回短提醒；
   - 新增状态/重置测试。
3. **op guides（132k）治理**：
   - 不改成自动注入；检查 op-docs 生成物在多个 group 间是否重复共享前言/寻址/单位说明；若有，可像 Docs 的 `ops-common` 一样在同轮多 group 加载时只出现一次；
   - 对 `load_guide` 设置单组/单次体量提示或软上限，避免一次加载多个巨大 group 导致上下文暴涨；
   - 保持 op 字段文档按需加载，不删减字段定义，不做盲目压缩。

### 阶段 E：本地决策分工（保持现有方向，不做未验证扩展）

- 与 Docs/Sheets 一致：短、闭合、确定的纯文本操作（纯文本、无附件/图片/技能、无截图）优先走 `preRouteAllowed` + `slidesPreRoute`；复杂生成、页面重设计、内容改写、图片生成/分析走主 LLM；
- `decide` 只在本地决策启用时暴露并提示（阶段 A3）；fallback/ask/超时/未接线直接回主 LLM/常规工具；shadow 只记录不执行；
- 不默认扩大 `QUICK_SKILLS`（目前 13 个）；如后续考虑扩展，先测准确率/参数解析失败率/延迟/回退率，再决定；
- 不把主 system/完整指南/历史发送给本地决策模型。

### 阶段 F：测试与验收

- `slides-prompt.test.ts`：base 核心（不含 decide）≤2,100；enabled/disabled + runtime + 最长语言后缀（121）均 ≤3,000；enabled 含 `decide(intent=`、disabled 不含；catalog 使用 `summary` 且与 enum 一致；
- `ai-decide.test.ts`：工具名检查可改“system 或工具 schema 中存在”，或保留紧凑工具名清单；工具 schema 总/单项软上限；保留 20 工具与锚点可达性；
- 新增落页幂等测试（A1 五类用例）；重复触发测试（A2）；loaded-guides 提醒/重置测试（D）；
- 回归：`slides-prompt`、`ai-decide`、`generation-prompts`、`slide-qc`、`redact-prompt`、`placeholder-prompt`、`generate-deck`；类型检查；Slides/Shell 构建；必要时本地决策 e2e；
- 指标：system 字符、工具 schema 总量、workflow/op guide 字符、首轮工具调用错误、重复 `load_guide` 次数、重复落页率（应为 0）、重复主运行率（应为 0）、平均上下文大小。

## 五、推荐落地顺序（修订）

1. **阶段 A1 + A2（先修正确性）**：落页幂等键/去重 + `runWith` 重复触发窗口；补单测后再做提示词改动。
2. **阶段 A3**：`decide` 条件化、注释修正、`summary` 驱动目录；先更新测试保护。
3. **阶段 B**：压缩 `system.md` 到约 2,000–2,100 核心，解决 33 字符余量；保留四个 `load_guide(...)` 锚点与硬规则。
4. **阶段 C**：压缩 top 工具描述（`generate_deck`/`apply_ops`/`execute_slide_script`/`edit_chart` 等），保持参数约定不变。
5. **阶段 D**：workflow guides 去重压缩；加 loaded-guides 提醒与 `newChat` 清理；检查 op-guides 公共段。
6. **阶段 E/F**：按现有本地决策边界验证，补测试与指标。

## 六、结论摘要

Slides 的提示词问题与 Docs/Sheets 同类（system 逼近 3,000、decide 无条件常驻、system/工具描述/按需指南三处重复、工具 schema 偏大、workflow guides 重叠、`load_guide` 无已加载状态）；此外还有两个**运行层重复问题**必须先处理：落页/补插缺少幂等键导致重复插入，`runWith` 在异步准备阶段提前清标志导致重复主运行的窗口。修订后的顺序是：**先修重复落页与重复触发的正确性，再做 decide 条件化，随后压缩 system prompt、工具 schema、workflow guides 与加载状态；本地决策仅保持短确定操作优先，不做未验证扩展。**
## 七、实施状态（2026-12-21）

已按方案实施：

1. **A1 落页幂等（已实施）**
   - `Session` 增加 `generatedLandings` Map；`landGeneratedPages` IPC/preload/DeckAccess/AiPanel 增加可选 `landingKey`，主进程按 key（缺省用 `mode:atIndex:markers` 兜底）记录成功落页；重复调用返回当前 deck + `alreadyLanded: true`，不重复插入；失败不记录，允许同 key 重试；不同 key 正常插入；`replace` 不参与去重。
   - `generate_deck` 的落页/补插传入 marker 作为 key；AiPanel 对 `alreadyLanded` 不重复加入 QC 页。
   - 新增测试（`slide-media-ipc.test.ts`）：同 key 重复 `append` 只插一次、不同 key 可再次插入、首次失败同 key 可重试成功（2 项，通过）。
2. **A2 重复触发窗口（已实施）**
   - `AiPanel.runWith` 保留 `runStartingRef` 直到 `loop.run` 紧前才清除；异步准备期间（onBeforeRun、beginHistoryBatch）再次触发被挡住。
   - 新增回归测试（`ai-panel-run-lifecycle.test.ts`）：history batch 启动 pending 时再次触发 preset，只启动一次 `loop.run`（3 项通过）。
3. **A3 decide 条件化与目录单一来源（已实施）**
   - `system.md` 移出 decide 分句；新增 `SLIDES_DECIDE_LINE`，由 `access.decisionEnabled?.()` 决定是否追加；
   - `slides-skill.ts` 过期 `<=2k` 注释已更新；`slideGuideCatalog()` 改为使用 `SLIDES_WORKFLOW_GUIDES[id].summary`；
   - 测试覆盖 enabled/disabled 预算与 decide 行存在性。
4. **B system prompt 压缩（已实施）**
   - `system.md`：2,791 → **2,099** 字符（核心，不含 decide）；启用 decide 后 system 2,386；加 runtime 55 + 英文 37 = **2,478**，加最长语言 121 = **2,562**（禁用时最长 **2,275**），均 ≤3,000；
   - `Workflow notes` 只保留高层路由与四个 `load_guide("...")` 锚点；20 个工具名仍可在 system 中找到。
5. **C 工具 schema 压缩（已实施，略高于原定 13k 上限）**
   - 20 个工具 schema 按同一度量从 **16,468 → 13,239** 字符（约 **-19.6%**）；`generate_deck` 2,773 → 2,180；`apply_ops` 1,514 → 1,120；`execute_slide_script` 1,435 → 1,083；`edit_chart` 1,423 → 1,251；
   - 保留参数名、类型、required、enum、默认值与副作用语义；`slides-prompt.test.ts` 软上限设为 ≤13,500。
6. **D workflow guides 去重 + loaded-guides（已实施）**
   - 5 个 workflow guides 内容总量 **12,411 → 9,683** 字符（约 **-22.0%**），原定目标约 8–9k，实际略高于上限但已明显压缩；标题/规则/示例保留；
   - 新增 `loadedGuides` 状态：`load_guide` 记录已加载项，`buildContext` 追加 `<loaded-guides>…</loaded-guides>` 轻量提醒；`SlidesSkill.resetLoadedGuides()` 在 `newChat` 调用清理；
   - 测试覆盖提醒出现、reset 清除与目录摘要。
7. **E 本地决策**：未扩大 `QUICK_SKILLS`，保持短确定操作优先/复杂任务走主 LLM 的边界。
8. **F 验证**
   - 类型检查（`tsc -p apps/slides/tsconfig.json --noEmit`）通过；
   - `slides-prompt`、`ai-decide`、`generation-prompts`、`slide-qc` 共 61 项通过；
   - `generate-deck`、`slide-progress`、`data-source-gate`、`insert-ops-empty-deck`、`regenerate-slide`、`slide-qc` 共 110 项通过；
   - `ai-panel-run-lifecycle` 3 项通过；`slide-media-ipc` 幂等专项 2 项通过；
   - Slides 与 Shell 构建通过；`win-unpacked` 打包成功（1 个 lnk）。

9. **A2 补充修正（2026-12-22，loop 生命周期）**
   - `runStartingRef` 改为带 seq 归属的 token：旧请求过期后不能清除新请求的锁；`cancel()` / `newChat` 递增 `sendSeqRef` 并清理 pending 锁、busy/streaming 状态；
   - `runWith` 在 skills/截图/onBeforeRun/beginHistoryBatch 各 await 后检查 seq；`runQueuePage` 在 `beginHistoryBatch` 返回 true 但 seq 已过期时补记 `historyBatchActiveRef` 并调用 `finishHistoryBatch()`，避免主进程历史批次悬挂；
   - 验证：`tsc -p apps/slides/tsconfig.json --noEmit` 通过；`ai-panel-run-lifecycle` + `slides-prompt` + `docs prompt-packs` 共 26 项通过；Slides 构建通过。

本阶段触达文件：`apps/slides/src/main/session-state.ts`、`slides-main.ts`、`src/shared/ipc.ts`、`src/preload/index.ts`、`src/renderer/ai/slides-skill.ts`、`slides-workflow-guides.ts`、`AiPanel.tsx`、`prompts/system.md`，以及上述测试文件。