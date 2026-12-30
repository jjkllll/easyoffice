# PDF（PDF 编辑器）AI 提示词结构检查与修订方案

> 检查对象：`apps/pdf/src/renderer/ai/` 的 system prompt、`guides.ts`、`tools.ts` 的 50 个工具 schema、`load_guide`/`buildContext`，以及本地决策接线。测量基准：2026-12-21。**本文件为修订方案与实施记录；阶段 A–D 与测试已实施，见文末“实施状态”。**

## 一、结论

PDF 存在与 Docs/Sheets/Slides 同类的问题，且**工具 schema 总量是四个应用中最大的**：

- **system prompt 接近上限**：`SYSTEM_PROMPT` 2,780 字符 + runtime 55 + 最长语言后缀 121 = **2,956 / 3,000**，仅余 **44 字符**；且 `# Tools` 一节 1,524 字符，与工具描述/指南内容大面积重复。
- **`decide` 提示无条件常驻**：system prompt 末尾 `# Local decision fast path` 占 285 字符，但 `decide` 工具通过 `withDecideTool` 只在本地决策启用时暴露。
- **50 个工具 schema 合计 37,780 字符**，每次请求全部携带（仅 `generate_image` 可能隐藏）；最大 `apply_ops` 2,804、`insert_text` 2,092、`edit_block` 1,700、`edit_text` 1,694。
- **指南存在重复**：`notes` 与 `review` 的两条 review 规则逐字重复；`text-edit`/`images`/`watermark-hf` 与 system prompt 反复写“未保存，提醒保存/撤销”同一规则。
- **`load_guide` 无加载状态、无 enum、目录摘要偏长**：10 个指南合计 10,751 字符；`load_guide` 工具 schema 1,229 字符，其中包含全部 guide 描述；重复调用会再次返回全文。
- **本地决策边界合理**：`pdf-decide.ts` 已接入预路由/`decide`，`WIRED` 只有 3 个确定性技能（`pdf.rotate-all`、`pdf.rotate-pages`、`pdf.delete-pages`）；本轮只做提示词条件化，不扩大技能。

## 二、当前结构与实测

### 1. System prompt

`apps/pdf/src/renderer/ai/pdf-skill.ts` 的 `SYSTEM_PROMPT` = **2,780 字符**；组装：

- `runtimePreamble()`：55 字符；
- 语言后缀：英文 97，最长（如 fr）121；
- 英文组合：**2,932**；最长语言组合：**2,956 / 3,000**（余量 44 字符）。

分节实测：

| 小节 | 字符 | 内容 |
| --- | ---: | --- |
| 开头身份句 | 136 | PDF assistant、只通过工具编辑 |
| `# Intent & selection` | 234 | 问答/编辑/选区规则 |
| `# Before acting` | 311 | 先读后答、原页码、逐字引用、未保存提醒 |
| `# Tools` | 1,524 | 按类别列出几乎所有工具及操作规则（与工具描述/指南重复） |
| `# Guides & citations` | 275 | load_guide 名单、pdfnav 引用 |
| `# Local decision fast path` | 285 | `decide(intent=...)` 提示（无条件出现） |

### 2. 工具 schema

`AGENT_TOOLS` 共 **50** 个，schema 合计 **37,780 字符**（每次请求携带；`generate_image` 在无 provider 时从工具视图隐藏）：

| 工具 | 字符 | 主要成本 |
| --- | ---: | --- |
| `apply_ops` | 2,804 | description 内嵌 `opSignatureIndex()` 完整 op 参考 |
| `insert_text` | 2,092 | 长 description + 多个字段描述 |
| `edit_block` | 1,700 | 整段替换、字体/对齐字段 |
| `edit_text` | 1,694 | 单 run 替换、字段说明 |
| `add_form_mark` | 1,375 | 静态表单勾选规则与字段 |
| `insert_image` | 1,320 | 图片插入、锚点/坐标/裁切字段 |
| `load_guide` | 1,229 | 含 10 个 guide 的完整目录描述，无 enum |
| `crop_image` | 1,156 | 裁剪字段与说明 |
| `move_text_block` | 1,069 | 段落移动与字段 |
| `set_header_footer` | 1,025 | 页眉页脚槽位字段 |
| `transform_image` | 981 | 变换/图层字段 |
| `create_document` | 919 | 文件类型与内容规则 |

其余 38 个工具占约 20,400 字符。50 个工具名本身拼接约 700 字符；现有测试断言 `AGENT_TOOLS` 长度为 50。

### 3. 按需指南

`PDF_GUIDE_CATALOG` 共 10 个指南，内容合计 **10,751 字符**：

| guide | 内容字符 | 描述字符 |
| --- | ---: | ---: |
| `text-edit` | 1,995 | 86 |
| `pages` | 1,780 | 103 |
| `forms` | 1,165 | 75 |
| `output` | 1,147 | 57 |
| `notes` | 1,135 | 96 |
| `reading` | 954 | 75 |
| `images` | 939 | 93 |
| `review` | 633 | 44 |
| `markup` | 529 | 64 |
| `watermark-hf` | 474 | 81 |

- 指南**不自动注入**：`createPdfSkill` 的 `buildContext` 只发送文档元信息、选区、待处理摘要、批注摘要、图片生成不可用提示；
- `load_guide` 的 `guides` 参数是自由 `string[]`，没有 enum；未知名称才报 available 列表；
- `loadPdfGuides` 仅拼接正文，没有“已加载”记录/提醒；`executePdfTool` 的 `load_guide` 同样没有状态；
- `review` 指南的两条内容与 `notes` 指南第 2–3 条逐字相同（“Summarize review comments”“Process the notes”）；
- `text-edit`、`images`、`watermark-hf` 各自重复 system prompt 的“未保存，提醒保存/撤销”规则。

### 4. 上下文与本地决策接线

- `buildContext`：当前文件/页数/当前页、只读提示、图片工具不可用提示、目录存在提示、文档属性、批注摘要、待处理摘要、选中的文本（上限 12,000 字符）；不含自动 guide。
- `AiPanel.tsx` 用 `preRouteAllowedRef` + `preRouteWithDecision` 做本地预路由；`withDecideTool` 仅在 `localLlm.decision.enabled === true` 时暴露 `decide`。
- `createPdfDecideSkill` 的 `WIRED` 为 3 个页面操作；`decide` 工具描述本身走 1 秒超时/回退/影子逻辑，不循环重试。
- system prompt 的 decide 分节没有按 `decisionEnabled` 条件化。
- `newChat`（`AiPanel.tsx` 约 821 行）只调用 `loopRef.current?.reset()`、清空 chat/prompt，没有指南 loaded 状态可清理（目前也不存在）。

### 5. 未发现过时的工具别名

- 对照 `AGENT_TOOLS` 检查指南中提到的工具名，未发现指向不存在工具的旧名；指南中的 `old_text`/`paragraph_text`/`new_text`/`max_width`/`markup_ids`/`anchor_text`/`page_number` 是参数名/占位符，不是工具名。

## 三、发现的问题

### 问题 1：system prompt 余量只有 44 字符，且与指南/工具重复

- 最长语言组合 2,956 / 3,000；再加任何规则都会超限。
- `# Tools` 1,524 字符覆盖了工具类别和大量操作细则（先读、原文、批注作者、页面未保存/不可逆操作等），这些在 `guides.ts` 和工具 description 中已有完整说明；
- `# Before acting` 与 `reading`/`text-edit` 指南、`# Guides & citations` 与 load_guide 目录/`reading` 都有重叠。

### 问题 2：`decide` 提示无条件常驻

- 285 字符的 `# Local decision fast path` 始终发送；本地决策关闭时 `decide` 不在工具列表里，模型可能尝试调用不存在的工具；
- 与 Slides 相同，需要把该分节拆出为条件追加，并把压缩后的核心 + 条件行一起控制在 3,000 以内。

### 问题 3：50 个工具 schema 过重（37,780 字符）

- 每次请求发送 50 个工具定义；仅 `generate_image` 可能隐藏；
- `apply_ops` 的 description 内嵌 `opSignatureIndex()` 完整参考，单工具 2,804 字符；
- `insert_text` 2,092、`edit_block` 1,700、`edit_text` 1,694、`add_form_mark` 1,375、`insert_image` 1,320；这些 description 与 `text-edit`/`forms`/`images`/`pages` 指南重复；
- `pdf-prompt.test.ts` 目前只断言工具数量 50 和部分名称，没有 schema 总量软上限。

### 问题 4：`load_guide` 目录与加载状态

- 10 个 guide 描述加在 `load_guide` 工具 description 里，占 1,229 字符；没有 enum；
- 没有 loaded 状态/提醒，模型重复调用会再次返回全文；
- `load_guide` 说明未要求按复杂任务先加载哪些 guide（只在 system 的 `# Guides & citations` 列出名单）。

### 问题 5：指南内容重复

- `notes` 与 `review` 重复两条完整规则（约 550 字符）；
- 多条指南重复 system 的“未保存提醒”（text-edit/images/watermark-hf 合计约 150 字符）；
- 各指南内部有较长的解释句，可在不丢规则的情况下压缩（优先 `text-edit`、`pages`、`forms`、`output`、`notes`）。

### 问题 6：测试约束与注释

- `pdf-prompt.test.ts` 断言 `skill.systemPrompt` 必须含 `decide(intent=`（改条件化后需同步）；
- 只断言 `total <= 3,000`（已使用 fr 121 后缀），没有 disabled 情况断言；
- `guides.ts` 顶部注释称 system 保持 `<=3,000 with runtime + language`，与当前无决定行时 2,956 一致但余量仅 44；需记录压缩后的目标；
- `pdf-decide.test.ts` 覆盖 decide 路由/影子/超时；不涉及 system 提示文本。

### 问题 7：可选的工具包/按需工具能力

- PDF 50 个工具全部常驻；与 Docs/Sheets/Slides 不同，没有工具 pack 过滤。是否按会话/意图裁剪工具应作为后续实验项，而不是首轮必做，避免漏掉工具调用或破坏现有 50 工具测试。

## 四、修订方案

### 阶段 A：低风险修正（先做）

1. **`decide` 条件化**
   - 从 `SYSTEM_PROMPT` 拆出 `# Local decision fast path` 为 `PDF_DECIDE_LINE`，`createPdfSkill` 的 `systemPrompt` 按 `deps.decisionEnabled?.() === true` 追加；
   - 在 `PdfAiDeps`（或 skill 工厂参数）增加可选 `decisionEnabled?(): boolean`，`AiPanel.tsx` 传入本地决策设置；
   - 保留启用时提示，不改变 `withDecideTool`/`preRouteWithDecision` 的超时、冷却、shadow 行为；
   - 更新 `pdf-prompt.test.ts`：分别断言 enabled/disabled 均 ≤3,000、enabled 含 `decide(intent=`、disabled 不含；`pdf-decide.test.ts` 保持不变（用 enabled deps 测锚点）。
2. **`load_guide` 目录压缩 + enum**
   - 把 10 个 guide description 缩成短用途（每条约 20–40 字符）；`guides.items` 增加 enum（10 个名称）；
   - 目标 `load_guide` schema 从 1,229 降到约 **750–900** 字符；保留未知名称 available 列表；
   - `pdfGuideCatalogSummary()` 与 enum 使用同一 `PDF_GUIDE_NAMES` 单一来源。
3. **指南去重快速项**
   - 抽出共享 review/process-note 规则，`notes` 与 `review` 共用同一段（保留两个 guide 名称以兼容现有测试/调用）；或让 `review` 成为指向 `notes` 的短别名；
   - 删除 `text-edit`/`images`/`watermark-hf` 中重复的“未保存提醒”，统一由 system 的硬规则承担（若担心上下文丢失，保留一行带“见 system 未保存提醒”的短句）；
   - 同步更新 `pdf-prompt.test.ts` 的锚点断言。

### 阶段 B：System prompt 压缩

目标：`SYSTEM_PROMPT` 从 2,780 压到约 **1,800–2,000 字符**（不含条件 decide）；启用 decide 后约 2,100–2,300，英文组合约 2,150–2,350，最长语言组合约 2,180–2,400，留约 600–800 字符余量。

具体做法：

1. **保留硬安全/行为规则**：只通过工具编辑；先读后答不编造；原页码 `[Page N]`（pending 不改号，文件级操作才重编号）；标记/编辑文本必须逐字；未保存需提醒保存/撤销；AI 备注署名 `AI Assistant` 绝不冒充用户；批注删除只删用户要求；不可逆文件操作需要确认卡且拒绝后不重试、原地操作后重读；`dataSource` 不编造（图片/输出相关）；`pdfnav://page/N` Markdown 引用。
2. **`# Tools` 大幅压缩为路由骨架**：只保留工具家族与关键选择（读/搜/批注/编辑/图片/表单/页面/水印/输出），把每类操作细则交给对应 guide 与工具 description；删除重复的“一次编辑一张图”“read_annotations first”“save/undo”“irreversible 描述与确认”等细节（保留在指南/工具描述中）。
3. **`# Before acting` / `# Intent & selection` 合并收紧**：保留问答/编辑/选区默认目标和先读规则；长句改短句。
4. **`# Guides & citations` 改为一句**：列出 10 个 guide 名称由 `load_guide` 枚举提供，system 只保留“复杂操作前先 load_guide；引用 [p.N](pdfnav://page/N)”与测试锚点 `pdfnav://page/N`/`load_guide`。
5. 同步更新 `pdf-prompt.test.ts` 的禁用内容断言（如 image-off note、`set_watermark stamps` 不得回到 system）。

### 阶段 C：工具 schema 压缩

目标：50 个工具 schema 总量从 **37,780 降到约 29,000–31,000**（约 -18–23%）；保持工具数量 50、参数类型、required、enum、默认值和副作用语义不变。

优先级：

1. `apply_ops` 2,804 → 约 1,600：保留原子事务/一次撤销、dry_run、op 列表上限 50、`{op,...fields}`、P…/T… id、页码 1-based、失败返回签名与未知 op 返回词表；把完整 `opSignatureIndex()` 移到新增按需 guide（如 `ops`，由 `load_guide` 加载，失败时仍回签名）；若不想新增 guide，则至少压缩 op 描述字段与重复说明。
2. `insert_text` 2,092 → 约 1,400；`edit_block` 1,700 → 约 1,200；`edit_text` 1,694 → 约 1,200：保留用途、字段类型/required、空文本删除、逐字匹配、坐标/单位、pending 语义；删除与 `text-edit` 指南重复的长解释；
3. `add_form_mark` 1,375、`insert_image` 1,320、`crop_image` 1,156、`move_text_block` 1,069、`set_header_footer` 1,025、`transform_image` 981：压缩字段描述和重复规则，保留参数/枚举；
4. `load_guide` 1,229 → 约 750–900（阶段 A2）；
5. 其余工具：删除与 guide 重复的长解释和示例，保留短用途、参数说明、默认值、危险/不可逆语义；
6. 测试中增加 schema 软上限（如总 ≤31,000、单工具 `apply_ops`/`insert_text` ≤1,700–2,000），并保留 50 工具断言与 `pdf-prompt.test.ts` 的名称检查。

### 阶段 D：指南压缩与加载状态

1. **指南去重/压缩**：先完成阶段 A3；再压缩 `text-edit`（1,995）、`pages`（1,780）、`forms`（1,165）、`output`（1,147）、`notes`（1,135），目标 10 个 guide 总量从 10,751 降到约 **9,000–9,500**（约 -12–16%），保留每个字段/规则；
2. **loaded-guides 轻量状态**：
   - 在 `createPdfSkill` 的会话状态中记录 `loadedGuides`（`executePdfTool` 需要可选 state/guide tracker 参数，或把 set 放到 deps）；
   - `buildContext` 追加一行 `<loaded-guides>…</loaded-guides>`，不自动重发正文；
   - `newChat` 清理 loaded 状态（暴露 `resetLoadedGuides()` 或在新建 skill 时重置）；
   - `load_guide` 仍返回全文，兼容历史压缩后重新读取。
3. **工具包实验（可选，后续）**：在提示词/schema 压缩后再评估把 50 个工具按意图裁剪（如仅核心读/编辑 vs 表单/图片/文件级）；必须保留 `load_guide` 兜底与 50 工具测试或调整断言，不在首轮做。

### 阶段 E：本地决策边界与测试

- 保持现有本地决策边界：只有 `pdf.rotate-all`、`pdf.rotate-pages`、`pdf.delete-pages` 三个确定性页面操作走本地快速路径；生成/摘要/改写/复杂表单/图片编辑/文件级不可逆操作都走主 LLM 或常规工具；
- `decide` 只在 enabled 时提示与暴露；fallback/ask/超时/未接线/shadow 不执行/不循环重试；
- 不把 50 个工具 schema/system prompt/指南发送给本地决策模型（当前 route 只发 intent + `{hasPdf:true}` + 候选 label/when）；
- 如后续要扩展 `WIRED` 技能，先用样本测准确率/参数解析失败率/延迟/回退率再决定；
- `pdf-prompt.test.ts`：预算 enabled/disabled + 最长语言后缀；guide enum/目录；loaded-guides 提醒/重置；`pdf-decide.test.ts`：已有路由/影子/超时回归保持通过；
- 新增 schema 软上限测试；回归 `pdf-prompt`、`pdf-decide`、`pdf-ai-tools`/`pdf-ai-context` 相关测试；类型检查、PDF/Shell 构建；
- 指标：system 字符、schema 总量、guide 总量、`load_guide` 重复次数、首轮工具调用错误率、平均上下文大小。

## 五、推荐落地顺序

1. **阶段 A**（低风险）：`decide` 条件化 + `load_guide` 目录/enum 压缩 + `notes`/`review` 去重 + 重复未保存提醒清理；先改测试保护。
2. **阶段 B**：压缩 `SYSTEM_PROMPT` 到约 1,800–2,000 核心，解决 44 字符余量问题；保留硬规则和测试锚点。
3. **阶段 C**：按优先级压缩工具 schema（`apply_ops` → 文本/表单/图片/页眉工具 → 其余），参数约定不变。
4. **阶段 D**：压缩 10 个指南并加 loaded-guides 提醒与 `newChat` 清理；工具包裁剪留作后续实验。
5. **阶段 E**：保持本地决策边界，补预算/一致性与回归测试，记录指标。

## 六、结论摘要

PDF 没有 Docs 式自动 loaded-guide 重复注入，但同样存在：**system prompt 仅余 44 字符且 `# Tools` 1,524 字符与工具/指南重复、`decide` 提示无条件常驻、50 个工具 schema 高达 37,780 字符、`load_guide` 无 enum/加载状态且目录偏长、`notes`/`review` 指南逐字重复、未保存提醒多处重复**。最值得先做：`decide` 条件化、压缩 `load_guide` 与指南去重、压缩 system prompt 与 top 工具 schema；显式保留本地决策仅覆盖 3 个确定性页面操作的边界。
## 七、实施状态（2026-12-21）

已按方案实施：

1. **A 低风险修正（已实施）**
   - `SYSTEM_PROMPT` 拆出 `PDF_DECIDE_LINE`（241 字符）；`PdfAiDeps` 增加可选 `decisionEnabled?`，`createPdfSkill` 的 `systemPrompt` 按开关追加 decide 行；`AiPanel` 传入本地决策设置；
   - `load_guide` 目录描述压缩、`guides.items` 增加 11 个 guide 的 enum（包含新增的 `ops` 指南）；
   - `review` 指南改为 `notes` 指南的短指针，删除与 `notes` 重复的两条规则；压缩 `notes`/`text-edit`/`images`/`watermark-hf` 的重复“未保存提醒”（system 仍保留硬规则）；
2. **B System prompt 压缩（已实施）**
   - `SYSTEM_PROMPT`：**2,780 → 2,047 字符**（核心，不含 decide；略高于原定 1,800–2,000 目标 47 字符）；
   - 启用 decide 后 system 为 **2,290**；加 runtime 55 + 英文后缀 97 = **2,442**，加最长语言后缀 121 = **2,466**（禁用时最长 **2,223**），均 ≤3,000；
   - `# Tools` 1,524 → 约 1,000 字符路由骨架；保留先读后答、原页码、逐字引用、未保存提醒、AI 备注署名、不可逆操作确认/拒绝不重试、`pdfnav://page/N` 等硬规则；
   - 新增 guide enum / 预算 / 禁用 decide 测试。
3. **C 工具 schema 压缩（已实施）**
   - 50 个工具 schema（同一度量）从 **37,780 → 31,017 字符**（约 **-17.9%**），达到约 29,000–31,000 目标的高端；
   - `apply_ops` 2,804 → 942：`opSignatureIndex()` 移入按需 `ops` 指南（`load_guide(["ops"])`），失败仍返回单 op 签名、未知 op 返回词表；
   - `insert_text` 2,092 → 1,464；`edit_text` 1,694 → 1,248；`edit_block` 1,700 → 1,232；`insert_image` 1,320 → 969；`add_form_mark` 1,375 → 916；`crop_image` 1,156 → 801；`set_header_footer` 1,025 → 885；`load_guide` 1,229 → 855；
   - 保留 50 个工具、参数类型/required/enum/默认值与副作用语义；`pdf-prompt.test.ts` 增加 schema 软上限 ≤31,500。
4. **D 指南压缩与 loaded-guides（已实施）**
   - 原 10 个指南内容总量 **10,751 → 9,929 字符**（约 **-7.6%**，未达到原定 9,000–9,500；`review` 改为短指针、重复提醒已清理）；另有新增按需 `ops` 指南 1,646 字符（总计 11 个指南 11,575 字符）；
   - `PdfGuideState`/`loadedGuides` 记录已加载指南；`buildContext` 追加 `<loaded-guides>…</loaded-guides>` 提醒；`PdfSkill.resetLoadedGuides()` 在 PDF `newChat` 调用；
   - `ops` 指南只在 `load_guide(["ops"])` 时加载，不增加每轮固定成本。
5. **E 本地决策与测试**
   - 未扩大 `WIRED`（仍为 `pdf.rotate-all`、`pdf.rotate-pages`、`pdf.delete-pages`）；不改变预路由/超时/shadow 行为；
   - 类型检查（`tsc -p apps/pdf/tsconfig.json --noEmit`）通过；
   - `pdf-prompt` 6 项通过；`ai-context`、`pdf-decide`、`ai-tools`、`op-docs` 共 183 项通过；
   - PDF 与 Shell 构建通过；`win-unpacked` 打包成功（1 个 lnk）。

后续可选项：按模型上下文裁剪 50 工具包（需配合工具视图与测试）；进一步压缩原 10 个指南到 9,000–9,500；补充真实 PDF 任务样本指标。