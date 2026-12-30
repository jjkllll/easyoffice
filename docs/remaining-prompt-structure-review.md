# 剩余界面 AI 提示词结构检查与修订方案

> 检查对象：Markdown、HTML、Image、Home Ask（Shell 首页知识库问答）四个尚未做提示词专项审计的界面；已完成的 Docs、Sheets、Slides、PDF 不重复审计。测量基准：2026-12-21。**本文件为检查方案与实施记录；阶段 A–E 已实施，见文末“实施状态”。**

## 一、结论

剩余四个界面都存在与已修订界面相同或相近的问题，但严重程度不同：

| 界面 | system prompt（核心） | 组合后 / 预算 | 工具 schema | 按需指南 | 主要问题 |
| --- | ---: | --- | --- | --- | --- |
| Markdown | 2,686 | 2,862 / 3,000（+runtime 55 + fr 121） | 10 个 / 11,401 字符 | 8 个 / 7,613 字符 | `decide` 无条件；`apply_ops` 内嵌完整 op 指南（3,524）；`generate_mindmap` 2,907；system 与 guides 重复；`load_guide` 无 enum/loaded 状态 |
| HTML | 2,785 | 2,961 / 3,000（+runtime 55 + fr 121） | 9 个 / 7,206 字符 | 5 个 / 7,151 字符 | `decide` 无条件；system 与 5 个 guides 大面积重复；`apply_ops` 1,892 内嵌 op 字段；`new-page-restyle` 指南 3,206；`load_guide` 无 enum/loaded 状态 |
| Image | 2,491 | 2,546（仅 runtime；加最长语言后缀 121 为 2,667）/ 3,000 | 21 个 / 5,998 字符 | 无 | `decide` 无条件且测试未计语言后缀；system 与工具 description 重复；无 run-start 防重复触发；无 guides（暂无重复加载问题） |
| Home Ask | **3,702**（组合） | **3,757 / 3,000**（+runtime 55；若计语言后缀更高） | 12 个 / 5,457 字符 | CLI `load_guide`（docs/sheets/slides/cli） | **直接超出 3,000 预算**；local-models skill 2,068 每轮常驻；CLI 771 + create-document 859 常驻；KB_GUIDE 1,172 在有语料时每轮重复注入；无预算测试；无同步防重复触发 |

跨界面的共性问题（与之前 Slides/PDF 等一致）：

- **system prompt 接近或超过 3,000**：Markdown 余量 138、HTML 余量 39、Image 余量 333（补齐语言后缀后）、Home Ask 直接 3,757；
- **`decide` 提示无条件常驻**：Markdown/HTML/Image 的 system prompt 都写死 decide 行（分别 222 / 226 / 233 字符），但工具通过 `withDecideTool` 条件暴露；Home Ask 没有 decide 路径；
- **system / 工具描述 / 按需指南三处重复**：Markdown/HTML 的指南几乎逐条重述 system 的 Editing/Design/Capabilities；Image 的规则重述工具 description；
- **`load_guide` 无 enum、无 loaded 状态**：Markdown、HTML、Home Ask 的 CLI guide 都如此；Image 无 guides；
- **重复提交/重复触发窗口**：Markdown、HTML、Image、Home Ask 的发送函数都只检查异步 `loop.busy`/React `busy` 状态，并在 `loop.run` 前 `await`（settings/attachments/skills/kbList），期间第二次触发可能重复进入；Image 连同步 `runStartingRef` 都没有。PDF 的 `send`（`apps/pdf/src/renderer/ai/AiPanel.tsx`）也存在同样的 `loop.busy` 检查缺口，可同批处理。

## 二、Markdown

### 当前结构与问题

- `SYSTEM_PROMPT` 2,686 + runtime 55 + fr 121 = **2,862 / 3,000**（余量 138）；`markdown-prompt.test.ts` 要求 system 无 CJK、含 `load_guide`/`decide(intent=`/`generate_mindmap`。
- 10 个工具 schema 合计 **11,401**：`apply_ops` 3,524（description 内嵌 `buildOpsGuide()` 完整 op 目录），`generate_mindmap` 2,907，`write_document` 1,384，`load_guide` 1,000，`generate_image` 756，`insert_image` 570。
- 8 个 guides 合计 **7,613**：`markdown-syntax` 2,406、`editing` 1,505、`mindmap` 1,068、`writing` 765、`images` 557、`template` 524、`citations` 413、`frontmatter` 375。
- 指南按需加载（无自动注入）；`load_guide` 的 `guides` 参数没有 enum，也没有已加载状态/提醒。
- system 的 `Editing`/`Capabilities` 与 `editing`/`images`/`frontmatter`/`template`/`writing`/`mindmap` 指南重复；`markdown-syntax` 与系统的 GFM 规则重复（`MARKDOWN_RULES` 与 writer 共用是好的单一来源，应保留）。
- 本地决策：`withDecideTool` 条件暴露 `decide`，但 `createMarkdownSkill` 没有 `decisionEnabled` 开关，system 无条件含 decide 行（222 字符）；候选技能仅 `markdown.quote`。
- `AiPanel.tsx` 的 `send` 在 `loop.busy` 检查后 `await withSkillBodies`/选区处理，再 `loop.run`；没有同步 `runStartingRef`，存在重复触发的异步窗口。

### 修订方案

1. **A 低风险**
   - `decide` 条件化：给 `createMarkdownSkill` 添加 `decisionEnabled?: () => boolean`（或 access 参数），`AiPanel` 传入本地决策设置；`systemPrompt` 按 enabled 追加独立的 `MARKDOWN_DECIDE_LINE`；禁用时不含 `decide(intent=`；
   - `load_guide` 转为 enum（8 个指南名）并压缩 `MARKDOWN_GUIDE_CATALOG` 描述；未知名称提示保留；
   - `load_guides` 增加会话级 `loadedGuides`，`buildContext` 追加 `<loaded-guides>…</loaded-guides>`，`newChat` 或 skill 重置时清理；
   - `AiPanel.send` 增加同步 start lock（整个 `withSkillBodies`/preRoute 等待期间保持，`loop.run` 紧前释放），队列入口同样检查；补重复触发回归测试。
2. **B System prompt 压缩**
   - 目标核心 2,686 → **1,900–2,000**；启用 decide 后仍 ≤3,000（含 runtime + 最长语言后缀 121）；
   - 保留硬规则：0-based block index、选区默认目标（`target "selection"` 由指南/提示覆盖）、纯 GFM + math/mermaid/wavedrom、不输出 HTML、复杂任务先 `load_guide`、长内容走 `write_document`、图片需已保存文档、mind map 一次生成整棵树、`mdnav` 引用；
   - 删除 system 中与 `editing`/`images`/`frontmatter`/`template`/`writing`/`mindmap` 指南重复的解释句，改为短指针；保持 system 全英文/无 CJK（现有测试约束）；
   - 保留/更新测试锚点：`load_guide`、`decide(intent=`（仅 enabled）、`generate_mindmap`、无 CJK。
3. **C 工具 schema 压缩**
   - `apply_ops` 3,524 → 约 900：把 `buildOpsGuide()` 移入按需指南（放到 `editing` 或新增 `ops` 指南），description 保留 op 批次语义/索引/失败处理与 `load_guide` 指针；
   - `generate_mindmap` 2,907 → 约 2,200：压缩 `agent-core` 共享 schema（注意 Docs 也使用同一 `MIND_MAP_TOOL`，需联动回归）；
   - `write_document` 1,384 → 约 900、`load_guide` 1,000 → 约 650、其余工具描述适度收紧；目标总 schema 11,401 → **8,000–8,500**（约 -25%）；
   - 保留参数类型/required/enum/默认值与空文档、选区、frontmatter、mindmap 行为不变。
4. **D 指南压缩与去重**
   - 目标 8 个 guides 7,613 → 约 **6,000–6,500**；优先压缩 `markdown-syntax`、`editing`、`mindmap`，删除与 system/工具描述重复句，保留所有显式锚点（`Never emit raw HTML`、`target "selection"`、`setFrontmatter`、`{{curly names}}`、`write_document`、`generate_mindmap`、`mdnav://block/N`）；
   - 保持 `MARKDOWN_RULES` 作为主 system/指南/与 writer 规则的单一来源（`doc-writer` 继续引用）。
5. **E 本地决策**：保留 `markdown.quote` 的唯一候选边界，不扩展；`decide` 仅 enabled 时提示/暴露，fallback/ask/禁用/超时/影子走常规工具；
6. **F 测试**：`markdown-prompt.test` 改为 enabled/disabled 预算、guide enum/loaded 状态、schema 软上限（如 ≤9,000）；保留无 CJK 断言；验证重复触发；`PDF/Slides` 同模式。

## 三、HTML

### 当前结构与问题

- `SYSTEM_PROMPT` 2,785 + runtime 55 + fr 121 = **2,961 / 3,000**（余量仅 39）；测试断言 `load_guide`、`decide(intent=`、`htmlnav://sid/N`。
- 9 个工具 schema 合计 **7,206**：`apply_ops` 1,892（description + schema 内联 op 字段与 attachment 规则）、`plan_page` 1,175、`ask_clarification` 780、`load_guide` 772、`write_document` 728、`generate_image` 589、`search_images` 539。
- 5 个 guides 合计 **7,151**：`new-page-restyle` 3,206、`design` 1,546、`editing` 1,213、`images` 932、`citations` 254。
- system 的 `Reading and answers`/`Editing`/`Creating and restyling`/`Images` 与 guides 大量重复；`new-page-restyle` 指南尤其大；`load_guide` 无 enum/loaded 状态；system 无条件含 decide 行（226 字符）。
- 本地决策：仅 `html.replace-text` 候选；`withDecideTool` 条件暴露，但 `createDocumentSkill` 无 `decisionEnabled` 开关；`AiPanel.tsx` 的 `send` 在 `await withSkillBodies` 前只查 `loop.busy`，无同步锁。

### 修订方案

1. **A 低风险**
   - 条件化 decide（`createDocumentSkill`/`createHtmlSkillCore` 接入 `decisionEnabled`，独立 `HTML_DECIDE_LINE`）；更新 `html-prompt.test` enabled/disabled 断言；
   - `load_guide` 增加 5 个指南 enum、压缩 catalog 描述；
   - 增加 `loadedGuides` 状态与 `newChat` 清理；
   - `AiPanel.send` 增加同步 start lock 覆盖 `collectImages/withSkillBodies` 等待期并补回归测试。
2. **B System prompt 压缩**
   - 目标核心 2,785 → **1,900–2,000**；保留硬规则：源文件唯一、先读 `read_source`、sid 寻址、`apply_ops` 原子批次、不得改无关 markup/属性顺序/缩进、保留 classes/CSS 变量/字体、非必要不引入外部脚本/CDN、图片用 `attachment://<file name>` 且不写 base64、用户图片不得裁切、不编造事实、`plan_page` 新建/重构/改主题流程、`docx_friendly=true` 约束、`htmlnav://sid/N` 引用；
   - `Reading and answers`/`Editing`/`Creating and restyling` 改为高层 routed pointers，细则移入 `editing`/`design`/`new-page-restyle`；保留测试锚点；
   - 保留 5 个 guide 名称在 load_guide 目录/指南中。
3. **C 工具 schema 压缩**
   - 目标 7,206 → **5,500–6,000**：`apply_ops` 1,892 → 约 1,000–1,200（op 字段说明可移入 `editing` 指南或压缩 schema；保留枚举、required、原子失败语义、attachment:// 规则）；`plan_page` 1,175 → 约 800；`ask_clarification` 780 → 约 500；`load_guide` 772 → 约 550；
   - 保留 9 工具与锚点（`str_replace old must match once` 在指南中保留、`--brief-*`、`docx_friendly=true`、`attachment://<file name>`、`htmlnav://sid/N`）；
   - 加 schema 软上限测试（如 ≤6,200）。
4. **D 指南压缩与去重**
   - 目标 5 个 guides 7,151 → 约 **5,500–6,000**；重点压缩 `new-page-restyle`（3,206 → 约 2,200）与 `design`/`editing` 重复段落；
   - 删除 system 已覆盖的重复句，保留所有显式规则/锚点；先完成 A 的去重与 loaded 状态。
5. **E 本地决策**：保留 `html.replace-text` 候选边界与 existing pre-route；不扩大技能；
6. **F 测试**：更新 `html-prompt.test`（条件 decide、预算含最长语言后缀、schema 软上限、enum/loaded 状态、重复触发）；保留 9 工具与指南锚点回归。

## 四、Image

### 当前结构与问题

- `SYSTEM_PROMPT` **2,491**；runtime 55；`image-prompt.test.ts` 只测 `runtime + systemPrompt` = **2,546 / 3,000**，**没有计语言后缀**；加上最长语言后缀 121 后为 **2,667 / 3,000**（余量 333）。
- 21 个工具 schema 合计 **5,998**：`photo_layer` 611、`photo_generate` 611、`photo_layer_state` 547、`photo_new_canvas` 440、`photo_export` 416、`photo_resize` 378、`run_command` 356、`photo_adjust` 356、`photo_canvas` 341、`photo_filter` 333、`list_commands` 267、`photo_crop` 235。
- **没有 guides**：所有规则都在 system prompt 内；因此没有 guide 重复加载/loaded 状态问题，但 system 与工具 description 多处重复（commands、photo_export 对话框/PDF、layers/canvas、photo_generate 尺寸、run_command）。
- system 第 9 条 decide 说明 **233 字符**无条件出现；`createImageSkill` 无 `decisionEnabled` 开关（`withDecideTool` 条件暴露）；`image-prompt.test` 强制断言 `decide(intent=`。
- `AiPanel.tsx` 的 `send`（约 450–500 行）只查 `loop.busy`，随后 `await imageApi.getAiSettings()` 与 `withSkillBodies` 再 `loop.run`；没有同步 `runStartingRef`；preset/队列/用户重复触发有竞态窗口。
- 本地决策仅 `image.rotate-enhance` 一个候选，保持窄边界。

### 修订方案

1. **A 低风险**
   - 条件化 decide：`ImageSkillHost` 或 `createImageSkill` 增加 `decisionEnabled?: () => boolean`，`AiPanel` 传本地决策设置；`systemPrompt` 按 enabled 追加独立 `IMAGE_DECIDE_LINE`；更新测试为 enabled/disabled + 语言后缀 121；
   - 修正 `image-prompt.test` 预算口径，加入最长语言后缀（同时保留 `decide` 候选测试）；
   - `AiPanel.send` 增加同步 `runStartingRef`（覆盖 `getAiSettings`、`withSkillBodies`、preRoute 等待），队列入口同样检查；补重复触发回归测试。
2. **B System prompt 压缩**
   - 目标 2,491 → **1,900–2,000**（含 language suffix 仍 ≤3,000）；
   - 保留硬规则：每次编辑立即生效且一次撤销、破坏性操作前一句说明、先 `photo_info`、调参用文档化参数/滤镜名、导出对话框由用户选目录且不虚报已保存、命令兜底 `list_commands`/`run_command`、图层活性/画布层级、`photo_generate` 替换文档及 64 倍数尺寸、decide 仅 enabled 时提示；
   - 删除与工具 description 重复的细则（如 `photo_export` 对话框说明、`photo_layer` 动作列表、`photo_new_canvas` 单位规则、`run_command` 示例清单可缩短）；
3. **C 工具 schema 压缩**
   - 目标 21 个工具 5,998 → **约 5,000–5,200**：优先 `photo_layer`、`photo_generate`、`photo_layer_state`、`photo_new_canvas`、`photo_export`、`photo_resize` 的 description/schema 描述压缩；保留 21 个工具、参数类型、required、enum、默认值和副作用；加 schema 软上限测试；
4. **D 指南**：暂不引入 guides（当前总量与按需收益不足，YAGNI）；若后续规则继续增长，再把 layers/export/generate 细则拆出按需加载。
5. **E 本地决策**：保持 `image.rotate-enhance` 候选与现有 pre-route；不因压缩改变 fallback/ask/shadow；
6. **F 测试**：`image-prompt.test.ts` 增加 enabled/disabled 与语言后缀预算、schema 软上限、重复触发测试；保留现有工具名/候选/`decide(intent=` 锚点（仅 enabled）。

## 五、Home Ask（Shell 首页知识库问答）

### 当前结构与问题

- `KbAskPanel.tsx` 用 `composeSkills('home-ask', '', [cli, files, doc, kb, local])`；组合结果 system prompt 为 **3,702 字符**：
  - `local-models-skill` 2,068（**每轮常驻**，包含本地模型硬件/下载/配置详细流程）；
  - `create-document-skill` 859；
  - `cli-skill` 771；
  - `attachments` / `knowledge-base` 的 systemPrompt 为 0（知识库规则在 context）。
- AgentLoop 实际发送 system = runtimePreamble 55 + 3,702 = **3,757 字符，已超过 3,000**；若带语言后缀更高；Home Ask 在 `packages/agent-core/tests/home-ask-prompt.test.ts` 有一个预算测试，但它只组合 cli/doc/kb/files（实测 1,422），**漏了 KbAskPanel 实际每轮加入的 local-models skill**；因此 3,757 的真实组合未被该测试发现。
- 12 个工具 schema 合计 5,457（`run_easyoffice` 940、`local_models_configure` 808、`local_models_download` 622、`load_guide` 601、`create_document` 507、`local_models_catalog` 436、`read_attachment` 417 等）；本地模型工具占很大一部分，但工具 schema 总量尚可。
- `createKnowledgeBaseSkill` 在语料非空时每轮 `buildContext` 都为 `KB_GUIDE`（1,172 字符）+ 语料清单（最长 12,000 字符）拼接；`KB_GUIDE` 是稳定的规则书，却每轮重复注入（与 Docs 已修的 loaded guide 问题同类）；语料清单动态变化，应继续每轮提供；
- `createCliSkill` 的 `load_guide` 提供 `domain: docs|sheets|slides|cli`，CLI_GUIDE 2,821 字符，但没有 loaded 状态/提醒；
- Home Ask 无本地决策预路由（没有 decide 暴露），也不需要强制加入；
- `askWith` 只检查异步 `busy` 状态；`await kbList()`、`withSkillBodies`、`collectImages` 期间可能存在重复触发/状态交错，缺少同步 start lock；
- `attachments-skill` 的 `read_attachment` 等按需上下文由 `pathsInContext` 控制（无静态指南重复问题）。

### 修订方案

1. **A 预算修复（最高优先）**
   - 目标：默认 Home Ask 组合 system（核心 + runtime，若算语言后缀）≤3,000；建议默认核心目标 **≤2,000 字符**（组合 + runtime ≤2,100；留出上下文和后续规则余量）。
   - 首选方案：将 `local-models-skill` 从每轮常驻改为按需/条件组合（用户问题明确涉及本地模型、设置、下载、模型目录时才加入），同时把其 system prompt 2,068 压缩到约 **500–700**，把操作细节放到 `load_guide`/工具描述；这样默认 Home Ask system = `create-document` + `cli`（约 1,630）+ runtime 55 = **约 1,685**，本地模型问题仍可用；
   - 压缩 `create-document-skill` 859 → 约 500（工具描述已有格式/保存说明，`CREATE_SYSTEM_PROMPT` 保留硬规则：不要粘贴全文、Markdown 内容、格式选择、引用按原文、只在 ok 后声称保存）；
   - 压缩 `cli-skill` 771 → 约 450（CLI_GUIDE 已承载详细流程；system 保留首次 `load_guide(domain:"cli")`、成功后引用链接、不虚报完成）；
   - 新增 Home Ask 预算测试：组合默认 system + runtime + 最长语言后缀 ≤3,000；有条件加入 local-models 时也不超预算。
2. **B KB/CLI guide 状态与去重**
   - `createKnowledgeBaseSkill` 记录是否已投递 `KB_GUIDE`（会话内）；首次/语料发生变化或清空后重新投递，之后仅发语料清单 + 一行 `<loaded-guides>knowledge-base</loaded-guides>` 提醒；避免 1,172 字符/轮固定重复（清单本身继续更新）；
   - `createCliSkill` 的 `load_guide` 增加已加载 domain 记录与轻量提醒；Home Ask 的会话重建/清空时重置（当前为单一固定 chat，可按会话/重置时清理）；
   - 保留 CLI_GUIDE 按需加载，不把 2,821 字符放入 system；
   - 可选的 `createDocumentSkill`/`cli-skill` 内重复句子与工具 description 去重。
3. **C 防重复提交**
   - `KbAskPanel.askWith` 增加同步 start lock（`askStartingRef` 或同步 promise mutex），在 `kbList()`、`withSkillBodies`、`collectImages` 等待期间阻止第二个 ask；失败路径统一释放；现有 `askSeqRef` 只处理过期结果，不能替代启动锁；
   - 增加重复触发测试（kbList pending 时再次调用 ask，只启动一次 `loop.run`）。
4. **D 测试与指标**
   - 新增 Home Ask 的 system 预算、条件 local-models、KB_GUIDE 重复投递、CLI loaded-guides、重复触发回归；
   - 记录 system 字符、工具 schema 总量、KB/CLI 指南重复注入次数、平均上下文大小；
   - 本地模型工具 schema 目前 7 个左右，预算修复后若仍过大，再按需裁剪/压缩。

## 六、跨界面推荐顺序

1. **Home Ask 预算修复**（当前直接超 3,000；优先把 local-models skill 改为条件/压缩，并补预算测试）；
2. **HTML system 压缩**（余量仅 39，且 `new-page-restyle` 指南 3,206）；
3. **Markdown system + 工具压缩**（`apply_ops` 内嵌完整 op 指南 3,524；余量 138）；
4. **Image 修正测试口径 + decide 条件化 + system 压缩**（余量尚可，风险较低）；
5. **四界面统一补同步防重复触发锁与重复触发测试**（Markdown/HTML/Image/Home Ask；同时把 PDF `send` 同缺口一起补）；
6. 各界面随后按 A→B→C→D 压指南/schema；每批更新预算、enum/loaded-guides、锚点与软上限测试。

## 七、结论摘要

剩余界面并非都严重，但**全部存在同一模式的问题**：system prompt 把工具/指南细节重复写死、`decide` 提示不随本地决策开关、`load_guide` 缺 enum/已加载状态、按需指南与 system/工具描述重复、发送入口使用异步状态检查导致重复提交窗口。最紧急的是 **Home Ask 组合 system 3,757 字符已超 3,000**（local-models skill 2,068 每轮常驻），其次是 HTML（余量 39）与 Markdown（余量 138）；Image 主要修预算测试口径、decide 条件化和 system/工具描述去重。
## 八、实施状态（2026-12-21）

已按方案实施：

1. **Markdown**
   - `decide` 条件化：`createMarkdownSkill` 增加 `decisionEnabled?`，独立 `MARKDOWN_DECIDE_LINE`；`AiPanel` 传入本地决策设置；
   - system 核心 2,686 → 约 **2,096**（不含 decide）；启用后 2,322，含 runtime+fr 2,498；禁用时含 runtime+fr 约 2,272；
   - `apply_ops` 的 `buildOpsGuide()` 移到新的按需 `ops` 指南；`load_guide` 增加 9 个 guide enum；工具 schema 11,401 → **8,394**（约 -26%）；
   - `MarkdownGuideState`/`<loaded-guides>` 提醒与 `resetLoadedGuides()`；`AiPanel` 的 send/queue 增加同步 `runStartingRef`；
   - 8 个旧指南正文 7,613 → **5,369**；另有按需 `ops` 指南 3,118，9 个指南总计 **8,487**；显式锚点全部保留；
   - `markdown-prompt` 6 项及 `mind-map`/`ai-doc-writer`/`markdown-decide` 相关测试通过（共 82 项 HTML+Markdown 组合回归）。
2. **HTML**
   - `decide` 条件化：`createDocumentSkill` 增加 `decisionEnabled?`，独立 `HTML_DECIDE_LINE`；system 2,785 → **2,063**（不含 decide；启用 2,293，含 runtime+fr 2,469；目标 1,900–2,000 略超 63 字符）；
   - `load_guide` 增加 5 个 guide enum、guide 状态与 `<loaded-guides>` 提醒；`html-prompt.test` 增加条件 decide/预算/enum/loaded 状态测试；
   - 工具 schema 7,206 → **5,775**（约 -19.9%，达到 5,500–6,000 目标）；
   - `AiPanel.send` 增加同步 start lock（原有 seq 过期保护保留）；`newChat` 清理 loaded 指南；
   - 5 个 guide 正文总量 **7,151 → 5,639**（约 -21%），`new-page-restyle` 降至 2,497，显式锚点保留；
3. **Image**
   - `ImageSkillHost`/`createImageSkill` 增加 `decisionEnabled?`，独立 `IMAGE_DECIDE_LINE`（231 字符），`AiPanel` 传入；
   - system 2,491 → **1,958**（不含 decide；启用 2,190，补上最长语言后缀 121 后 2,366）；
   - `image-prompt.test` 预算口径补上语言后缀，增加 enabled/disabled 和 schema 软上限；工具 schema 5,998 → **5,409**（约 -9.8%，略高于 5,000–5,200 目标）；
   - `AiPanel.send`/队列增加同步 `runStartingRef`；未引入 guides（保持 YAGNI）。
4. **Home Ask / agent-core**
   - 采用“按需注入 + 压缩”组合：`local-models-skill` system 2,068 → **1,336**，`create-document-skill` 859 → **659**，`cli-skill` 771 → **708**；`KbAskPanel` 增加 local-models gate，只有问题涉及本地模型管理时才注入其 system/tools；
   - 默认（无本地模型问题）组合 core **1,422** + runtime 55 = **1,477**（计最长语言后缀为 **1,598**）；命中本地模型问题时为 **2,762**（计最长语言后缀 **2,883**），两者都 ≤3,000，默认达到 ≤2,000 目标；
   - `createKnowledgeBaseSkill` 按语料路径签名只首次/语料变化时投递 `KB_GUIDE`（1,172 字符），后续只发语料清单 + `<loaded-guides>knowledge-base</loaded-guides>` 提醒；`resetLoadedGuides()` 已加；
   - `createCliSkill` 记录已加载 domain 并在 `buildContext` 追加 `<loaded-guides>…</loaded-guides>`；`resetLoadedGuides()` 已加；`KbAskPanel.leaveThread` 重置 KB/CLI 状态；
   - `KbAskPanel.askWith` 增加 `askStartingRef` 同步 start lock，线程切换/过期路径释放；
   - 新增 `apps/shell/tests/home-ask-prompt.test.ts` 覆盖含 local-models 的完整组合预算（2,762 ≤3,000）；`knowledge-base-skill.test.ts` 增加 KB_GUIDE 只投递一次/重置测试；`home-ask-prompt`/KB/CLI/create-document 共 66 项通过。
5. **PDF 补漏**
   - 同步给 PDF `AiPanel.send` 加上 `runStartingRef` start lock（此前只有 `loop.busy` 检查）；
6. **验证**
   - `tsc`：agent-core、shell、markdown、html、image 均通过；
   - 修正 `image/tests/ai-skill.test.ts` 的过期工具列表（补上已存在的 `photo_generate`）；当前 Image 相关测试通过；
   - 五个界面的 React 挂载重复触发回归测试已补齐：Markdown `teardown.test.ts`、HTML `ai-panel-lifecycle.test.ts`、Image `ai-panel-lifecycle.test.ts`、PDF `ai-panel-lifecycle.test.ts`、Home Ask `kb-ask-start-lock.test.ts`；每个测试在异步依赖 pending 时触发第二次请求，断言只启动一次（`aiStream`/`AgentLoop.run` 调用一次），均通过；
   - Markdown/HTML 旧指南正文已压缩；Home Ask 默认预算已达标；剩余优化项仅为给新增发送锁补 React 挂载重复触发回归测试；
   - Markdown、HTML、Image、PDF、Shell 构建通过；`win-unpacked` 打包成功（1 个 lnk）。

本轮修改文件：`apps/markdown/src/renderer/ai/{markdown-skill,tools,guides,AiPanel}.ts(x)`、`apps/markdown/tests/markdown-prompt.test.ts`；`apps/html/src/renderer/ai/{html-skill,tools,AiPanel}.ts(x)`、`apps/html/tests/html-prompt.test.ts`；`apps/image/src/renderer/src/{ai-skill,AiPanel}.ts(x)`、`apps/image/tests/image-prompt.test.ts`；`packages/agent-core/src/{knowledge-base-skill,cli-skill,create-document-skill}.ts`、相关测试；`apps/shell/src/renderer/src/{KbAskPanel,local-models-skill}.tsx/ts`、新增 `apps/shell/tests/home-ask-prompt.test.ts`；`apps/pdf/src/renderer/ai/AiPanel.tsx`。