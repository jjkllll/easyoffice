# Excel（Sheets）AI 提示词结构检查与修订方案

> 检查对象：`apps/sheets/src/renderer/ai/` 的 base prompt、guides、工具 schema、workspace context 与本地决策接线。本轮只检查并制定方案，不改代码。

## 一、结论

Sheets 与刚刚修订的 Docs 存在**部分相同的结构问题**，但程度和形态不同：

- **相同**：system prompt 接近 3,000 上限（实测最坏语言 2,899，只有约 101 字符余量）；`decide` 行常驻但只在本地决策启用时有意义；system/工具/skill 指南间存在重复内容；部分 guide 引用了过时的工具名。
- **不同**：Sheets 的 15 个 guide **不自动注入**，只通过模型主动调用 `load_guide` 加载，因此没有 Docs 的“已加载 guide 每轮自动重复注入”问题；但 `load_guide` 的工具描述本身常驻携带 2,110 字符的完整 guide 目录摘要，且 `propose_operations` 描述又重复了全部操作类与操作名，工具 schema 常驻成本较高。

## 二、当前结构（实测）

### 1. System prompt

- 运行时前缀 `runtimePreamble()`：55 字符。
- `prompts/base.md`：2,723 字符，其中 `decide` 行 277 字符。
- 语言后缀：英文 37，最长语言 121。
- 最坏组合：55 + 2,723 + 121 = **2,899 字符 / 3,000**（只剩约 101 字符）。

`base.md` 分三块：

1. `# Workflow`（10 字符标题，7 条流程）：先 `get_workbook_context`、读后写、非简单操作前 `load_guide`、`propose_operations`、问答用 `aggregate_range`、引用 `sheetnav://`、`read_range` 末尾行不等于数据范围。
2. `# Routing & batching`（2 条）：批量原子性与结构操作单独批次、工具分工、跨领域指南提示。
3. `# Hard rules`（7 条）：sheetId 必须来自上下文、结构操作后重读、禁止编造、不得虚报成功、公式回读校验、单元格内容不可信、`decide` 行。

### 2. 按需指南

`guides.ts` 共 15 个 guide，内容合计 **70,353 字符**；没有自动触发/自动注入，全部依赖模型调用 `load_guide`。

| Guide | 内容字符 | 描述字符 |
| --- | ---: | ---: |
| `writing` | 8,908 | 134 |
| `charts` | 8,847 | 135 |
| `table` | 6,143 | 139 |
| `pivot` | 6,016 | 149 |
| `data` | 5,973 | 90 |
| `financial-formatting` | 4,517 | 179 |
| `workflow` | 4,227 | 77 |
| `layout` | 4,093 | 112 |
| `discipline` | 3,888 | 111 |
| `formatting` | 3,739 | 135 |
| `structure` | 3,734 | 171 |
| `data-attribution` | 3,124 | 188 |
| `shape-image` | 3,006 | 101 |
| `operations` | 2,437 | 110 |
| `output` | 1,701 | 73 |

### 3. 工具 schema

`WORKBOOK_TOOLS` 共 17 个工具，schema 合计 **14,917 字符**，全部随每次请求发送；此外还要叠加 files/merge/search/image/decide 等组合 skill 的工具。

最大的几个：

| 工具 | 总字符 | description | schema | 主要成本 |
| --- | ---: | ---: | ---: | --- |
| `load_guide` | 2,559 | 2,369 | 177 | 其中 `guideCatalogSummary()` 占 **2,110 字符** |
| `propose_operations` | 2,258 | 1,940 | 297 | description 列出了全部操作名、限制和 class 映射，和 guides 重复 |
| `create_document` | 1,570 | 963 | 594 | 格式/导出规则较长 |
| `find_cells` | 1,242 | 524 | 705 | 参数枚举较多 |
| `aggregate_range` | 941 | 565 | 361 | |
| `print_document` | 728 | 370 | 335 | |

`load_guide` 的 input schema 是自由 string array，没有 enum；guide 名称同时出现在 description（完整目录）和错误信息中。

### 4. 每轮上下文与决策接线

- `workbook-skill.ts` 的 `buildContext` 调用 `buildWorkbookContext(deps)`，再追加脱敏占位符说明；不自动注入任何 guide。
- `App.tsx` 已接入共享决策链路：`preRouteWithDecision`、`preRouteAllowed`、`withDecideTool`、`createSheetsDecideSkill`；`decide` 行当前无条件写死在 `base.md`，与本机设置无关。
- `load_guide` 执行时直接把请求的所有 guide 内容拼接返回，没有“已加载”记录或重复加载去重；这与 Docs 的自动重复注入不同，但模型可能在同一会话多次重复加载同一 guide，重复消耗上下文。

## 三、与 Docs 对照发现的问题

### 问题 1：system prompt 贴近上限，且与 guides 大量重复

- base 2,723 + 运行时 55 + 最长后缀 121 = 2,899，只有约 101 字符余量；再加任何规则都会突破 3,000。
- `# Workflow` 重复了 `workflow.md` 的流程和读/写规则；`# Routing & batching` 重复了 `workflow`/`operations`/`output`/`discipline` 的批量与工具规则；`# Hard rules` 重复了 `discipline.md` 的安全/事实/公式规则。
- base 要求 `load_guide` 加载 `workflow/operations/discipline/output` 作为跨领域规则，等于在 base 中已经写过的规则再加载一份全文。

### 问题 2：`decide` 行无条件常驻

- 当前 base 第 24 行（277 字符）即使本地决策未启用也发送；应像 Docs 一样仅在本地决策可用时加入。
- 本地决策已经可用时应保留该行（并计入预算），因为短、确定操作优先本地决策是预期路径。

### 问题 3：`load_guide` 工具描述携带 2,110 字符 guide 目录

- 15 条 guide 描述加在一起 2,110 字符，占 `load_guide` 工具描述 2,369 的约 89%，且每次请求都会发送。
- 描述里不少句子同时解释了适用范围和内容细节，和 guide 实际正文重复；可以压缩为“名称 + 一句短用途”。

### 问题 4：`propose_operations` 描述重复 guides 的操作清单

- description 1,940 字符列出了 `set_cell/set_formula/...` 以及各 class 的操作名、批量限制、2000/200,000 cell 限制和结构操作规则；这些在 `operations.md`、`workflow.md`、`discipline.md` 中也有。
- `operations.md` 本身就是操作总览，`propose_operations` 只需要保留基础操作、class→guide 映射和关键限制；完整字段/限制交给 guides，避免每次请求携带两份操作清单。

### 问题 5：guide 内容大且互相重叠

- 15 个 guide 共 70,352 字符，最大的 `writing` 8,908、`charts` 8,847、`table` 6,143、`pivot` 6,016、`data` 5,973。
- 重叠示例：
  - `charts.md` 与 `shape-image.md` 都描述 `add_shape`（`charts.md` 第 36-40 行，`shape-image.md` 也有完整定义）；
  - `data.md` 的 `## Pivot tables`（第 55-63 行）重复了 `pivot.md` 的 pivot 创建/刷新规则，并再次指向 pivot guide；
  - `operations.md` 是操作总览，`propose_operations` 描述也列了同样的操作清单；
  - `workflow.md`、`discipline.md`、`output.md` 与 base 的流程/批量/输出规则重叠；
  - `financial-formatting.md` 的 number formats 与 `formatting.md` 的 Number formats 章节重叠。
- guide 中的跨领域规则（layout-class 可同批 content/format、结构操作单独批次、先读后写、读取现有 filter/CF/DV/names/visuals、只在导入 xlsx 上生效等）在多个 domain guide 重复出现。

### 问题 6：过时/容易漂移的引用

- `guides/table.md` 第 42、45 行引用了 `get_sheet_features`，实际工具名是 `read_sheet_features`。
- `charts.md`/`shape-image.md` 提到 `image_search`/`generate_image`（由组合的 search/image skill 提供）；在当前 App 组合里存在，但若其他入口未组合这些 skill，guide 会指向不可用工具，需要一个统一的可用性说明/检查。

### 问题 7：guide 加载后的重复调用/状态管理缺口

- 与 Docs 相反，Sheets **没有自动注入**，所以不存在“每轮自动重复注入”的问题；但 `load_guide` 没有记录已加载 guide，模型在同一次会话/同一轮重复调用同一 guide 会重复返回全文。
- 同时 `load_guide` 的 guide 目录没有 enum，错误时的 available 列表又重复列出 15 个名字，存在少量冗余。

## 四、修订方案

### 阶段 A：低风险修正（先做）

1. **条件化 `decide` 行**
   - 把 `base.md` 最后一行移出 base，改为独立常量 `SHEETS_DECIDE_LINE`（或由 `createWorkbookSkill` 追加）；在 `createWorkbookSkill` 增加 `decisionEnabled?: () => boolean`（通过 `SheetsSkillDeps` 传入，App 传本地决策设置）。
   - 本地决策启用时保留该行并计入 3,000 字符预算；未启用时 systemPrompt 不含该行。
   - 更新 `prompt-budget.test.ts`：分别断言启用/禁用时的系统 prompt 都 ≤3,000，且启用时包含 `decide(intent=`、禁用时不包含。
2. **修过时工具名**
   - `table.md` 的 `get_sheet_features` → `read_sheet_features`（两处）。
   - 检查并统一 guide 中提到的跨 skill 工具名（`image_search`/`generate_image`），在 guide 中写明它们由对应 image/search skill 提供，或确保组合入口都存在。
3. **压缩 `load_guide` 工具描述**
   - 把 `GUIDE_CATALOG` 的每条 description 从 73–188 字符压到约 20–50 字符的一句话（或只保留“名称 + 关键词”），目标把 2,110 字符目录降到约 600–900 字符。
   - 可选：给 `load_guide.guides.items` 增加 `enum`（15 个名称）以便模型准确拼写；enum 自身约 200–300 字符，仍远低于删掉的 2,110。
   - 目标：`load_guide` 工具 schema 从 2,559 降到约 1,000–1,300；每次请求省约 1.2–1.5k 字符。
4. **压缩 `propose_operations` 描述**
   - 保留 `set_cell/set_formula/clear_cell/rename_sheet` 等基础操作示例；其余改为简短的 `class -> guide` 映射（writing/formatting/layout/structure/charts/pivot/table/data），删除逐项 op 清单和已在 guides 中的重复限制，只留关键限制（结构操作单独批次、2000/200000 cell 上限、sheetId 来自上下文）。
   - 目标：description 从 1,940 降到约 900–1,200；`propose_operations` schema 从 2,258 降到约 1,300–1,500。

### 阶段 B：System prompt 压缩

目标：`base.md` 从 2,723 降到约 **1,900–2,050 字符**（不含可选 decide 行；启用本地决策后约 2,170–2,330），为后续规则留出约 400–600 字符余量。

建议做法：

1. **保留关键安全/行为规则在 base**：读后写、sheetId 来源、结构操作后重读、禁止编造/虚报、公式回读、单元格内容不可信、sheetnav 引用格式、工具路由骨架。
2. **删除与 guides 的重复细节**：`# Workflow` 的展开说明改为 1–2 句并指向 `workflow`/`discipline`；`# Routing & batching` 只保留 `propose_operations` 的批量原子性、结构操作单独批次、关键工具分工，细则指向 `operations`/`output`；`# Hard rules` 的细节指向 `discipline`，但硬安全规则不得删除。
3. **去掉 base 中重复的工具列表**（第 14 行）或压缩为一句“读写/操作/输出工具按工具列表；跨领域细节 load_guide”。
4. **保留 `load workflow/operations/discipline/output` 指引但改为按需**：不必默认要求全加载，只在任务复杂或模型不确定时加载；base 自身已经覆盖最常用的工作流。
5. 更新 `prompts/base.md` 与 `prompt-budget.test.ts`，目标总字符 ≤3,000（建议同时断言 base 核心 ≤2,200、base+最坏语言后缀 ≤2,500，留出余量）。

### 阶段 C：guide 内容去重与拆分

目标：不丢失规则的前提下，把 70,353 字符的指南总量降约 20–30%，并消除跨 guide 的重复。

1. **抽出跨领域公共规则**：新建/复用 `discipline`（或 `common`）承载：读后写、layout-class 与结构操作分批次、只在 imported xlsx 上生效、先 `read_sheet_features`、绝不编造/虚报、引用格式。各 domain guide 删除重复段落，改为一句 `见 discipline` / `见 workflow`。
2. **charts 与 shape-image 去重**：把 `add_shape` 的完整字段定义只保留在一处（建议 `shape-image` 保留 shapes/text boxes，`charts` 只保留图表创建/编辑/选择规则，shape 部分改为指向 `shape-image`）；`add_image` 同理保留一处。可评估将 `shape-image` 合并进 `charts` 是否更清晰，但需保留 `shape-image` guide 名兼容，或两处声明短别名。
3. **data 与 pivot 去重**：`data.md` 的 `## Pivot tables` 只保留一句“创建/刷新 pivot 见 pivot guide”，完整规则放 `pivot.md`；`data.md` 保留 hyperlink/filter/CF/DV/notes/defined names。
4. **operations 与工具描述去重**：`operations.md` 保持操作总览，阶段 A 压缩后的 `propose_operations` 只保留基础 op + guide 指针，避免三处重复操作名。
5. **writing 与 formatting 边界**：`writing` 负责内容写入/范围写入/填充复制/列结构约定，`formatting` 负责格式字段与 number formats；删除 writing 中重复的格式示例或改为指向 formatting；`financial-formatting` 引用 formatting 的 number format 基础，只保留会计专用变体。
6. **guide 内部压缩**：优先处理最大的 `writing`（8.9k）、`charts`（8.8k）、`table`（6.1k）、`pivot`（6.0k）、`data`（6.0k），删除重复的“先读后写/加载 guide/限制”段落和过长示例，保留字段定义、边界和错误案例。
7. 验收以规则覆盖表为准：把每条原有规则映射到新位置，确保不丢规则；同步更新 `prompt-budget.test.ts` / 新增 guide 结构测试。

### 阶段 D：加载状态与上下文策略

- Sheets 当前没有自动 guide 注入，不需要照搬 Docs 的“取消 loaded 重复注入”改动；重点转为减少重复加载与精简目录/正文。
- 建议先做最小增强：
  1. 记录会话内 `loadedGuides`（`guides.ts` 或 `executeWorkbookTool` 模块状态，新对话重置），在 `buildContext` 中附加一行轻量的 `<loaded-guides>writing, formatting</loaded-guides>` 提醒（类似 Docs 的 loaded-stages），让模型知道哪些规则已在历史中；
  2. `load_guide` 仍保留“重复调用返回全文”的能力，避免历史压缩后误用短提醒；如果实测同一 run 内重复加载明显，再考虑同轮第二次调用返回短提醒。
  3. 新对话清理状态，保证不会跨会话残留。
- 不建议默认把 15 个 guide 改成自动注入：Sheets 的 quick 操作入口主要靠本地决策 pre-route，主模型只在较复杂任务里使用；自动注入会反过来推高每轮上下文，而当前正好没有重复注入问题。

### 阶段 E：测试与指标

- `prompt-budget.test.ts`：
  - 断言 base 核心 ≤2,200，且 base + runtime + 最长语言后缀 ≤3,000；
  - 断言 `decide` 提示仅在本地决策启用时出现；
  - 断言 `load_guide` / `propose_operations` 工具 schema 软上限（实际采用 load_guide ≤1,700、propose_operations ≤1,600）。
- 新增静态检查：guide 中提到的工具名存在于 `WORKBOOK_TOOLS` 或已知组合 skill；guide 目录名称/description 与 `guideCatalogSummary` 一致。
- 回归：`apps/sheets/tests/prompt-budget.test.ts` 及 Sheets AI 工具/决策测试；必要时用真实任务样本对比压缩前后的 load_guide 次数、首轮错误率和 token 消耗。

## 五、优先级建议

1. **阶段 A（低风险，收益直接）**：decide 条件化、修 `get_sheet_features`、压缩 `load_guide` 描述和 `propose_operations` 描述。
2. **阶段 B（核心预算）**：压缩 base.md 到约 1.9–2.1k；解决 101 字符余量问题。
3. **阶段 D（轻量状态）**：加 loaded-guides 提醒（不改变 load_guide 全文返回）。
4. **阶段 C（内容治理）**：分批去重/压缩大 guides，每批保有规则覆盖回归。
5. **阶段 E**：随每批更新预算/一致性测试并记录指标。

## 六、结论摘要

Sheets 没有 Docs 那样“已加载 guide 每轮自动重复注入”的问题（因为它根本不自动注入），但有同样的**系统提示词接近上限、decide 行无条件常驻、工具 schema 重复携带指南目录/操作清单、指南内容大且跨文件重复、存在过时工具名引用**等问题。最值得先做的是：decide 条件化、压缩 `load_guide` 与 `propose_operations` 描述、把 base 压到约 1.9–2.1k，再做 guide 去重和 loaded-guides 状态提醒。

## 七、实施状态（2026-12-21 实施）

已落地：

1. **decide 行条件化**：`prompts/base.md` 移出 decide 行；`workbook-skill.ts` 新增 `SHEETS_DECIDE_LINE`，按 `deps.decisionEnabled?.()` 追加；`tools.ts` 的 `SheetsSkillDeps` 增加 `decisionEnabled?`；`App.tsx` 传入本地决策设置。
2. **过时工具名修正**：`guides/table.md` 的 `get_sheet_features` 全部改为 `read_sheet_features`；`shape-image.md` 中的 `image_search` / `generate_image` 注明由组合的 search/image skill 提供，并补上本地路径来源。
3. **`load_guide` 描述压缩 + enum**：15 条 guide 描述缩成短用途，目录摘要 2,110 → 816 字符；`guides.items` 加 `enum`（Guide 名称）；`load_guide` schema 2,559 → 1,630。
4. **`propose_operations` 描述压缩**：保留基础 op + guide 指针 + 关键限制，删除逐项操作名清单；schema 2,258 → 976。
5. **base prompt 压缩**：`base.md` 2,723 → 2,073 字符；最坏语言组合 2,899 → 2,248；本地决策启用时追加 277 字符 decide 行后约 2,525，仍 ≤3,000。
6. **guide 去重**：`charts.md` 的 `add_shape`/`edit_shape`/`add_image` 完整定义改指向 `shape-image.md`；`data.md` 的 Pivot 章节压缩并指向 `pivot.md`；`financial-formatting.md` 的 number formats 段落改指向 `formatting.md` 并保留会计示例。guide 总量 70,353 → 约 67,300 字符。
7. **loaded-guides 状态**：`guides.ts` 记录会话内已加载 guide，提供 `loadedGuidesNote()`（一行 `<loaded-guides>…</loaded-guides>` 提醒）与 `resetLoadedGuides()`；`workbook-skill.ts` 的 `buildContext` 追加该提醒；`App.tsx` 的 `handleNewChat` 清空状态；`load_guide` 仍可重复调用返回全文。
8. **测试**：`prompt-budget.test.ts` 增加 decide 条件化、base ≤2,200、有/无 decide 均 ≤3,000、load_guide/propose schema 软上限、loaded-guides 提醒/重置、过时工具名检查；`sheet-nav.test.ts` 的 snapshot 措辞断言同步更新。

验证：

- Sheets 类型检查通过；
- `prompt-budget`、`sheet-nav`、`redact-actions` 共 50 项通过；
- `ai-create-document`、`ai-undo-budget`、`agent-configured`、`workbook-tools`、`decide-skill` 通过；
- `ai-settings-schema.test.ts` 5 项失败为既有 `voice` 字段未纳入 schema 的无关问题（未改该文件）。

未完成 / 后续：

- 阶段 C 已完成 guide 内部压缩：`writing` 8,908 → 6,306、`charts` 7,982 → 5,809、`table` 6,145 → 4,665、`pivot` 6,016 → 5,004、`data` 4,821 → 4,132、`formatting` 3,739 → 2,844、`layout` 4,093 → 3,489、`structure` 3,734 → 3,184、`workflow` 4,227 → 3,050、`discipline` 3,888 → 3,302、`operations` 2,437 → 1,734、`output` 1,701 → 1,439；15 个 guide 总量从 70,353 降至 **55,447**（约 -21.2%，达到 20–30% 目标的低端）。
- 跨领域公共规则仍由 `workflow`/`discipline` 承载并在 base 指向，未新增独立 common 文件；
- 可用真实任务样本对比压缩前后的 load_guide 次数、首轮错误率和 token 消耗。
