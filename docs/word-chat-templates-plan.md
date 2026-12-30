# Word 对话式模板样式方案（只做方案，不写代码）

> 目标：在 Word（Docs）里通过对话选择/生成/套用「模板样式」——既能把现有文档一键换成某套排版风格，也能按某类模板新建整篇文档；用户不用懂样式面板。

## 1. 「模板样式」在 Word 里是什么

一个可复用的模板 = 四层内容的组合，而不仅是字体颜色：

| 层 | 内容 | 现有能力 |
| --- | --- | --- |
| 样式定义 | Normal/Heading1-9/Quote/Caption/Table 等的 pPr、rPr（字号、字体、颜色、缩进、段距、边框、底纹、大纲级别） | `packages/docx-engine` 的 `StyleUpsert`/`style-upsert.ts`、`style-sets-data.ts`（Word 内置 15+ 套样式集）、`style-organizer.ts` |
| 页面与主题 | 纸张、页边距、分节、页眉页脚、页码、水印、主题字体/配色 | 文档 AI 工具 `set_page_setup`、`insert_section_break`、`set_header_footer`、`set_watermark`；页面设置 op |
| 文档骨架 | 封面/标题、目录占位（TOC 域）、章节标题、正文示例、表格/图表/签署区/参考文献等块结构 | `create_document`、`write_document`、`insert_content`、`apply_ops`、字段/TOC/标题 op |
| 内容填充 | 占位符/变量（如 `{{标题}}`、客户名、日期）；或直接由 AI 按模板写内容 | `mail-merge.ts`、mail merge 面板、`template` prompt pack |

现有项目已经具备第 1、2 层的编辑/渲染能力，也已有「样式集」概念（Word 内置样式集 + 用户从文档保存的 `CustomStyleSet`，`style-set-previews.ts` 能预览卡片，`applyStyleSet` 一键套用）。所以本功能不需要新造排版引擎，只需要补「模板内容目录 + 对话规划 + 套用执行 + 保存」这一层。

## 2. 现有可直接复用的点

- **样式读写**：`define_style`（创建/修改 styles.xml 的样式，支持段落/字符/表格、basedOn、大纲级别、段距、缩进、字体、颜色等）、`list_styles`、`applyStyle` op（把样式套到段落）。AI 已经能按自然语言改单个样式。
- **样式集**：`STYLE_SET_XML` / `styleSetUpserts`（内置样式集 XML → StyleUpsert）、`CustomStyleSet`（本机保存的样式集）、`applyStyleSet`（走 `changeDesign` + `withStyles`，可撤销）、样式集预览卡片。
- **整篇生成**：`create_document` / `write_document` / `insert_content`，以及协议层的 `ops`（insertText/setParagraphFormat/insertTable/setTOC 等）。
- **模板文件**：`template.ts` 支持 `.dotx`/`.dotm` 读取与 `templateAsDocx`、`docxAsTemplate`；File > Save as Template 已存在。
- **AI 编排**：Docs 的 agent 工具 + `ops` 原子操作 + prompt packs（`layout`、`template`、`write`、`hdrftr`），可以用 `load_guide` 按需注入规范。

结论：对话模板 = 「AI 产出 TemplateSpec → 转成现有 StyleUpsert + 现有 ops 执行」。不引入新的 docx 生成库。

## 3. 核心数据模型：TemplatePack

模板用一个声明式 JSON（`TemplateSpec`）描述，与具体文档无关：

```json
{
  "id": "business-report",
  "name": "商务报告",
  "category": "report",
  "description": "正式商务报告：标题页 + 分级标题 + 数据表格样式",
  "tags": ["商务", "报告", "中文"],
  "styleSet": { "from": "builtin", "id": "formal" },
  "styleUpserts": [
    { "styleId": "Heading1", "paragraph": { "spaceBeforeTwips": 480, "spaceAfterTwips": 120, "outlineLevel": 1 }, "run": { "fontSize": 36, "bold": true, "color": "#1F3A5F" } },
    { "styleId": "ReportTable", "type": "table", "basedOn": "TableGrid" }
  ],
  "defaultFonts": { "latin": "Calibri", "eastAsia": "宋体", "sizeHalfPoints": 21 },
  "theme": { "majorFont": "黑体", "minorFont": "宋体", "colors": { "accent1": "#1F3A5F" } },
  "page": { "size": "A4", "margins": { "top": 1440, "bottom": 1440, "left": 1800, "right": 1800 } },
  "headerFooter": { "header": "{文档标题}", "footer": "第 {PAGE} 页 / 共 {NUMPAGES} 页" },
  "cover": { "title": "{标题}", "subtitle": "{副标题}", "meta": ["{作者}", "{日期}"] },
  "skeleton": [
    { "kind": "toc", "title": "目录" },
    { "kind": "heading", "level": 1, "text": "一、项目背景" },
    { "kind": "paragraph", "text": "{正文占位}" },
    { "kind": "table", "styleId": "ReportTable", "rows": 3, "cols": 4 },
    { "kind": "heading", "level": 1, "text": "二、方案" }
  ],
  "placeholders": ["标题", "副标题", "作者", "日期"],
  "enabled": true,
  "minAppVersion": "0.3.9"
}
```

- 字段尽量复用现有数据形状：`styleUpserts` 直接就是 `StyleUpsert`；`page`、`headerFooter`、`skeleton` 映射到已有 ops；`theme` 若短期不在 ops 覆盖范围，可先作为 styles 里的显式字体/颜色处理（后续再补 theme 修改）。
- 模板来源三类：**内置模板**（仓库内 JSON，随构建打包）、**我的模板**（用户对话生成后保存，本地存，后续可上云）、**在线模板目录**（官网后台维护，纯数据更新，客户端在线拉取，与客户端版本无关，类似免费 Token 目录；可用现有 `eo_settings` 单文档 `word_templates` 或 `eo_word_templates` 表）。
- 每个模板都要有「预览信息」：样式集预览可直接复用 `style-set-previews.ts` 的标题/标题1/正文卡片；再加封面/骨架缩略描述。

## 4. 对话交互设计

用户在主界面/Word 编辑器 AI 面板里的自然语言示例：

1. 「把这份文档改成商务报告风格」——对当前文档套用 `business-report` 模板的样式集 + 页面/页眉页脚，不动正文内容。
2. 「按学术论文模板新建一篇：基于大模型的合同审查研究」——新建文档，套用模板，AI 按模板骨架写入内容。
3. 「生成一个适合法律合同的模板：黑体标题、宋体正文小四、首行缩进 2 字符、1.5 倍行距、带页码和签章区」——AI 生成 `TemplateSpec`（用 `define_style`/模型组合），先展示样式预览与页面/骨架摘要，用户确认后：应用到当前文档 / 新建文档 / 保存为我的模板。
4. 「目录和页眉也加上」——补 TOC 域、页眉页脚。
5. 「上次那个简历模板还有吗」——从我的模板里找出并再次应用。

**固定问答顺序**（AI 只有必要时才追问）：1) 套到当前文档还是新建？2) 没有指定模板名时先看内置模板列表里最接近的一个；3) 生成新模板时给 1-2 个预览/选项而不是让用户填参数。

## 5. 对话执行流程（架构）

```
用户一句话
  └▶ AI 规划（现有 agent 工具 + prompt packs: layout / template / write）
        ├─`list_templates`：列出内置 + 我的模板（含分类/标签/摘要/占位符）
        ├─`apply_template`：应用已存在模板（templateId / 或直接传生成的 TemplateSpec）
        └─（现有工具）define_style / apply_ops / create_document / write_document / set_page_setup / set_header_footer…
              │
              ▼
        TemplateSpec → 现有执行层：
           styleUpserts ──▶ 现有 style upsert / applyStyleSet（changeDesign，可撤销）
           page/header/footer ──▶ 现有对应 ops
           cover/skeleton ──▶ create_document / insert_content / 字段(op)（插入封面、TOC、标题、表格）
              │
              ▼
        预览（样式集卡片预览 + 变更摘要）→ 用户确认 → 应用当前文档 / 新建文档 / 保存为我的模板
```

- **工具最少就两个**：`list_templates`、`apply_template`；生成自定义模板不新增工具，直接让模型用现有 `define_style` 系列 + `apply_ops` 完成，再用 `save_template`（可用现有 ops 的 save 操作，或本地模板存储）保存。
- 若希望 AI 一次生成整份规格，可加第三个工具 `save_as_template`（把当前文档的样式/页面/页眉页脚/骨架抽成 `TemplateSpec` 存为我的模板）——复用现有的“从文档保存样式集”逻辑（`CustomStyleSet`）扩展。
- 应用当前文档的样式类操作必须走现有的 `changeDesign`/`withStyles` 事务，保证**可撤销**、且保存进 docx 的 styles.xml；不要直接改编辑器节点属性（直改属性 Word 不认，也破坏样式继承）。
- 模板的封面/骨架插入只发生在「新建文档」或用户明确说「加骨架」时；对已有文档默认只换样式/页面/页眉页脚，避免误改正文。
- 对话结果要给出摘要并留痕：建议在 AI 回答里列出本次套用的样式变更（标题 1 30pt 加粗、正文 1.5 倍行距、A4 页边距 2.54cm）和需要用户决定的事项（TOC 是否刷新由 Word 打开时处理；页码占位符）。

## 6. 提示词与引导（prompt packs）

- 扩展/新增一个 `templates` 指南包（只有命中模板需求才注入）：告诉模型模板 JSON 结构、内置 15 种 Word 样式集 id、可用的样式字段与 op、单位（twips/pt/cm/inch）、中文字体名约定（宋体/黑体/仿宋、西文 Times New Roman/Calibri）、公文/学术/商务的常见排版惯例。
- 注入当前可用模板清单（只给 id/名称/分类/标签/一句话描述/占位符，控制 token）；模型选中后用 `apply_template` 或自己组装 ops。
- 防止模型瞎编：所有样式字段必须在现有 `StyleUpsert` 白名单内；不支持的（如分栏、复杂边框、WordArt）明确拒绝，而不是输出未知字段。

## 7. 内置首批模板（建议 8-10 个）

| 模板 | 要点 |
| --- | --- |
| 商务报告 | 标题页、标题 1-3 黑色/深蓝主题、表格浅底、页脚页码 |
| 项目实施方案/计划书 | 封面 + 目录 + 分级标题 + 里程碑表格 |
| 合同/协议 | 条款编号（第X条）、加粗条款标题、签署盖章区、页眉合同编号 |
| 学术论文 | 标题/作者/摘要/关键词/正文/参考文献格式、图表题注（Caption）、1.5 倍行距 |
| 个人简历 | 姓名大字、分栏信息、时间线、紧凑段距 |
| 会议纪要 | 会议信息表、议题标题、结论/行动项表格 |
| 党政机关公文 | 依 GB/T 9704：版心/页边距、发文字号、标题二号小标宋、正文三号仿宋、行距固定值 28 磅 |
| 周报/月报 | 小标题 + 列表 + KPI 小表格 |
| 通知/公告 | 标题、正文首行缩进、落款右对齐 |
| 求职/培训手册（可选） | 封面 + 章节 + 提示框样式 |

每个模板由「样式集（复用 Word 内置样式集或我们的 upsert 补丁）+ 页面 + 页眉页脚 + 骨架/占位符」组成，先做 4-5 个可运行，其余后续加数据。

## 8. 存储与在线更新（可选阶段）

- 内置模板：`apps/docs` 或 `packages/docx-engine` 里的 `word-templates/*.json`，构建时打包；版本随客户端更新（模板内容修改=客户端更新）。
- 我的模板：本机 `localStorage`/userData（如 `aidocs.templates` 或保存为 `.dotx` 到本机模板目录）；后续做账号云同步再入库。
- 在线模板目录：**本次不做**（已确认只做内置模板 + 我的模板）；以后需要再按免费 Token 同样的单文档目录方式加。
- 分享模板：**不做**；我的模板只保存在本机，不上传、不分享。
- 不建议模板也塞进每用户数据库行；内置模板随应用版本走，我的模板存本机。

## 9. 开源项目参考与可集成性

| 项目 | 语言/许可 | 能做什么 | 与本项目关系 |
| --- | --- | --- | --- |
| **docxtemplater** | JS，核心 MIT/GPLv3，高级模块付费 | 用 `.docx` 模板 + `{占位符}` 生成文档，支持循环、条件、图片 | 如果想做「用户上传带占位符的 Word 模板 + 数据填充」，参考/复用其占位符语法；**样式生成用不到它** |
| **docx-templates** (npm) | JS，MIT | 在 docx 模板中嵌入 JS 表达式/循环/图片生成报告 | 同类占位符填充方案，MIT 可自由集成；仍不是样式设计器 |
| **docxtpl** (Python) | Python，依赖 python-docx + Jinja2 | Word 模板 + Jinja2 模板语法填充 | 需要 Python 侧车；本项目是 Electron/Node，不建议为模板引入 Python |
| **python-docx** | Python，MIT | 程序化创建/修改 docx 样式、段落、表格 | 可当服务端离线批量生成器；但本项目已有 `docx-engine`，无需引入 |
| **Pandoc** (`--reference-doc`) | Haskell，GPL-2.0+ | Markdown/HTML → docx，按下发参考 docx 的样式表排版 | 可作「用参考 docx 的样式生成文档」的参考；GPL 实现集成要注意许可，非必须 |
| **docx4j** | Java，Apache-2.0 | JVM 操作 docx、内容控件/模板（docx4j-template） | 需 JVM，与本项目栈不匹配，仅参考 |
| **LibreOffice headless** | C++，MPL-2.0 | docx 样式转换、PDF 预览、模板格式校验 | 已有 PDF/渲染链路可评估；体积大，不建议为模板引入 |
| **ONLYOFFICE Document Server** | AGPLv3 | 完整在线 Word 编辑+模板 | 重型服务，Electron 桌面不合适 |
| **Word 自身** | — | `.dotx` 模板 + 样式集（内置样式集的数据已在 `style-sets-data.ts`） | **最直接可用的“项目”**：已是本项目的数据来源 |

**结论**：本项目不需要集成 docxtemplater 等生成库来做「对话模板样式」——现有 `docx-engine` + style upsert + ops + style set 已覆盖排版。开源项目里值得借鉴的只有两类：
1. **占位符/内容填充语法**（docxtemplater / docx-templates 的 `{变量}`、循环、条件、图片），用于未来「模板 + 数据/邮件合并」阶段，可直接采用其语法约定（甚至直接集成 docx-templates，MIT）。
2. **模板包的组织方式/分类目录**（可参考各开源项目的模板市场格式），但目录本身我们自己维护。

## 10. 实施阶段（建议）

| 阶段 | 内容 | 说明 |
| --- | --- | --- |
| M1 模板样式包 + 对话改样式 | TemplateSpec JSON 模型 + **全部 10 类内置模板**（商务报告/项目方案/合同/学术论文/个人简历/会议纪要/党政机关公文/周报月报/通知公告/培训手册）；`list_templates`/`apply_template` 工具；模板应用 = styleUpserts 走现有 applyStyleSet + 页面/页眉页脚 ops；新建文档时套用版式骨架（标题/目录占位等），正文由用户自己填 | 复用现有 80% 能力，主要写数据与转换 |
| M2 对话生成模板 + 我的模板 | 用户描述风格 → AI 用现有 define_style/apply_ops 生成并应用 → 预览 → 保存为「我的模板」（仅本机）→ 之后对话可再次调用；`save_as_template` 从当前文档抽取样式/页面/页眉页脚 | 预计 1-2 周 |
| ~~M3 在线模板目录~~ | 不做（按确认） | — |
| ~~M4 模板占位符填充~~ | 不做（按确认只做模板本身，内容用户自己填） | — |

## 11. 验收与风险

- 对话说「换成商务报告风格」后：正文层级结构不变（标题仍是 Heading1/2 级别），只更新样式定义与页面/页眉页脚；Word 打开样式不丢；可撤销（Ctrl+Z 回到修改前）。
- 新建文档模板：封面、目录域、标题、正文示例、表格样式、页码在 Word 中正常显示；字体在有/无该字体的机器上有回退（宋体/黑体在 Windows 自带）。
- 生成的样式字段全部通过 schema 校验（未知字段被忽略/拒绝），不会写入破坏 docx 的 XML。
- 对已有文档不默认插入骨架/封面（避免误改正文）；只在新建或明确确认时插入。
- 主题（Theme）字体/颜色的修改要覆盖 `w:theme` 相关引用（样式里用主题色的要一并考虑），M1 可以先只改显式颜色/字体，M2 再处理 theme。
- 目录/页码是 Word 域，打开文档需用户按 F9 刷新（与现有行为一致），不靠缓存文本造假。
- 中文排版单位统一：字号用 pt（半磅换算）、缩进用 twips 或字符（1 字符缩进 ≈ 字号×2 的 twips），与现有 `parsePoints`/`parseExactLineTwips` 复用。
- TOC、脚注、图表编号等若模板需要，只生成域/标题级别，交由 Word 计算，避免静态伪目录。

## 12. 已确认范围（最终）

1. **内置模板 + 我的模板**（不做在线模板目录）。
2. **保存模板不分享**：我的模板仅存本机。
3. **只做模板本身**：模板提供样式、页面、页眉页脚和骨架/占位；正文内容由用户自己填，不自动生成、不做占位符数据填充。
4. **模板类型都做**：商务报告、项目实施方案/计划书、合同/协议、学术论文、个人简历、会议纪要、党政机关公文、周报/月报、通知/公告、求职/培训手册。
5. 第一批实现把上述 10 类内置模板全部做进 TemplateSpec，并支持「对话选用内置模板应用/新建」以及「对话生成后保存为我的模板（本机）」。
