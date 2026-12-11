export interface BuiltinMacroTemplate {
  file: string
  app: string
  text: string
}

/** The weekly-report formatting macro shipped with the app (read-only until copied). */
const WEEKLY_FORMAT =
  '// 宏：周报一键排版\n// 作用：把当前文档的标题与正文统一成公司周报格式（字体、字号、行距、缩进、对齐）\n// 适用：文档（docs）界面，点一次即可，可 ⌘Z 撤销\n// 说明：target 是"选择器"，不是块号 —— 换一份文档也能用\n{\n  id: "docs.weekly-format",\n  app: "docs",\n  name: "周报一键排版",\n  description: "标题黑体三号居中；正文宋体小四、1.5 倍行距、首行缩进两字符",\n  version: 1,\n  requires: ["docs.ops@1"],\n  scope: "document",\n  requiresConfirm: ["write"],\n  origin: "user",\n\n  steps: [\n    {\n      id: "headings",\n      // 一级标题：黑体、三号（16pt）、居中、段前段后留白\n      kind: "docOps",\n      ops: [\n        { op: "setFont", target: { nodeType: "docHeading", headingLevel: 1 },\n          fontFamily: "黑体", fontSize: 16 },\n        { op: "setParagraphFormat", target: { nodeType: "docHeading", headingLevel: 1 },\n          align: "center", spaceBefore: 240, spaceAfter: 120 },\n      ],\n    },\n    {\n      id: "body",\n      // 正文段落：宋体、小四（12pt）、1.5 倍行距、首行缩进两字符（12pt × 2 = 480 twips）\n      // 只匹配正文段落：如果整篇套用，会把标题的字体也覆盖掉（后执行的 op 胜出）\n      kind: "docOps",\n      ops: [\n        { op: "setFont", target: { nodeType: "docParagraph" },\n          fontFamily: "宋体", fontSize: 12 },\n        { op: "setParagraphFormat", target: { nodeType: "docParagraph" },\n          lineSpacing: 1.5, indentFirstLine: 480 },\n      ],\n    },\n  ],\n}\n'

const AI_POLISH =
  '// 宏：AI 润色替换\n// 作用：把文档里的一段文字交给 AI 改写（简洁/正式/口语），再用改写结果替换原文\n// 适用：文档（docs）界面；运行前填"要润色的原文"和风格\n// 说明：AI 步骤只做一次调用；替换由确定性 op 完成，可 ⌘Z 撤销\n{\n  id: "docs.ai-polish",\n  app: "docs",\n  name: "AI 润色替换",\n  version: 1,\n  requires: ["docs.ops@1"],\n  scope: "document",\n  requiresConfirm: ["write"],\n  origin: "user",\n\n  // 运行前收集的参数\n  inputs: [\n    { name: "find", type: "text", label: "要润色的原文", required: true },\n    { name: "style", type: "select", label: "风格", options: ["简洁", "正式", "口语"], default: "简洁" },\n  ],\n\n  steps: [\n    {\n      id: "polish",\n      // 一次单发 AI 调用：只返回改写后的正文（计 1 次模型调用）\n      kind: "ai",\n      timeoutMs: 60000,\n      input: {\n        system: "你是中文编辑。只输出改写后的正文，不要引号、不要解释。",\n        prompt: "把下面的文字改写成${inputs.style}风格，保持原意：\\n\\n${inputs.find}",\n      },\n    },\n    {\n      // 用改写结果替换原文；find 与原文完全一致时才命中\n      kind: "docOps",\n      ops: [\n        { op: "findReplace", find: "${inputs.find}", replace: "${steps.polish.data.text}" },\n      ],\n    },\n  ],\n}\n'

const SHEETS_HEADER =
  '// 宏：表头格式规范化\n// 作用：把当前工作表的表头行加粗、浅灰底、居中，并冻结首行\n// 适用：表格（sheets）界面；运行前填表头区域（默认 A1:Z1）\n// 说明：sheetId 写 "$active" 表示当前工作表，换表也能用\n{\n  id: "sheets.header-format",\n  app: "sheets",\n  name: "表头格式规范化",\n  version: 1,\n  requires: ["sheets.ops@1"],\n  scope: "sheet-range",\n  origin: "user",\n\n  inputs: [\n    { name: "range", type: "text", label: "表头区域", default: "A1:Z1", required: true },\n  ],\n\n  steps: [\n    {\n      // 表头：加粗、浅灰底、水平居中\n      kind: "sheetOps",\n      ops: [\n        { op: "format_range", sheetId: "$active", range: "${inputs.range}",\n          format: { bold: true, fillColor: "#F2F2F2", horizontalAlign: "center" } },\n        // 冻结首行\n        { op: "set_freeze", sheetId: "$active", rows: 1, columns: 0 },\n      ],\n    },\n  ],\n}\n'

const PDF_ROTATE_ALL =
  '// 宏：整份文档旋转\n// 作用：把当前 PDF 的每一页顺时针旋转 90°/180°（或 -90°）\n// 适用：PDF 界面；运行前选择方向\n// 说明：pages 写 "$all" 表示当前所有页，页数变化也不用改；一次事务、一次撤销\n{\n  id: "pdf.rotate-all",\n  app: "pdf",\n  name: "整份文档旋转",\n  version: 1,\n  requires: ["pdf.ops@1"],\n  scope: "document",\n  requiresConfirm: ["write"],\n  origin: "user",\n\n  inputs: [\n    { name: "dir", type: "select", label: "方向", options: ["90", "-90", "180"], default: "90" },\n  ],\n\n  steps: [\n    {\n      // rotatePages 的 pages 是 1-based 页码；"$all" 由宿主展开\n      kind: "pdfOps",\n      ops: [\n        { op: "rotatePages", pages: "$all", dir: "${inputs.dir}" },\n      ],\n    },\n  ],\n}\n'

const MARKDOWN_QUOTE =
  '// 宏：选中内容转引用块\n// 作用：把当前选中的 Markdown 块转成 blockquote\n// 适用：Markdown 界面（先选中内容再点）\n// 说明：target 写 "selection" 表示用当前选区，一次操作一个撤销\n{\n  id: "markdown.quote-selection",\n  app: "markdown",\n  name: "选中转引用块",\n  version: 1,\n  requires: ["markdown.ops@1"],\n  scope: "selection",\n  requiresConfirm: ["write"],\n  origin: "user",\n\n  steps: [\n    {\n      kind: "mdOps",\n      ops: [\n        { op: "setBlockType", target: "selection", type: "blockquote" },\n      ],\n    },\n  ],\n}\n'

const HTML_REPLACE_TEXT =
  '// 宏：文案批量替换\n// 作用：把页面源码里的一段文字/标记精确替换成另一段（old 必须在全文只出现一次）\n// 适用：HTML 界面；运行前填旧文案与新文案\n// 说明：str_replace 走 apply_ops 的同一编译/应用路径，一次撤销\n{\n  id: "html.replace-text",\n  app: "html",\n  name: "文案批量替换",\n  version: 1,\n  requires: ["html.ops@1"],\n  scope: "document",\n  requiresConfirm: ["write"],\n  origin: "user",\n\n  inputs: [\n    { name: "old", type: "text", label: "原文字", required: true },\n    { name: "new", type: "text", label: "新文字", required: true },\n  ],\n\n  steps: [\n    {\n      kind: "htmlOps",\n      ops: [\n        { op: "str_replace", old: "${inputs.old}", new: "${inputs.new}" },\n      ],\n    },\n  ],\n}\n'

const IMAGE_ROTATE_ENHANCE =
  '// 宏：旋转并自动增强\n// 作用：先做一次自动增强（白平衡 + 色调拉伸），再按选择的角度旋转照片\n// 适用：图像界面；运行前选择旋转角度\n// 说明：两步都走图像宿主，和功能区按钮同一路径，一次撤销\n{\n  id: "image.rotate-enhance",\n  app: "image",\n  name: "旋转并自动增强",\n  version: 1,\n  requires: ["image.ops@1"],\n  scope: "image",\n  requiresConfirm: ["write"],\n  origin: "user",\n\n  inputs: [\n    { name: "degrees", type: "select", label: "旋转", options: ["90", "180", "270", "-90"], default: "90" },\n  ],\n\n  steps: [\n    {\n      kind: "imageOps",\n      ops: [\n        { op: "autoEnhance" },\n        { op: "rotate", degrees: "${inputs.degrees}" },\n      ],\n    },\n  ],\n}\n'

const ANY_ARCHIVE_IMAGES =
  '// 宏：文件夹内图片统一缩放并归档（跨界面/文件级）\n// 作用：选择一个文件夹，把其中的 png/jpg 复制到 out/images/ 下并统一命名\n// 适用：文档界面的宏条（app:"any" 表示不依赖任何编辑器窗口）\n// 说明：只做文件操作，不打开界面；输出目录在所选文件夹内\n{\n  id: "any.archive-images",\n  app: "any",\n  name: "图片归档复制",\n  version: 1,\n  scope: "files",\n  requiresConfirm: ["write"],\n  origin: "user",\n\n  inputs: [{ name: "dir", type: "dir", label: "源文件夹", required: true }],\n  forEach: { over: "${inputs.dir}", glob: "**/*.{png,jpg,jpeg}", as: "file" },\n\n  steps: [\n    { kind: "fs", input: { op: "mkdir", to: "${inputs.dir}/out/images", roots: ["${inputs.dir}"] } },\n    {\n      // 统一命名：out/images/<stem>.<ext>，已存在则失败（不覆盖）\n      kind: "fs",\n      onError: "continue",\n      input: {\n        op: "copy",\n        from: "${file.path}",\n        to: "${inputs.dir}/out/images/${file.stem}.${file.ext}",\n        roots: ["${inputs.dir}"],\n      },\n    },\n  ],\n}\n'

/** Folder batch: every .docx under a chosen folder becomes a PDF in out/. */
const BATCH_PDF =
  '// 宏：批量转 PDF\n// 作用：把一个文件夹里所有 .docx 转成 PDF，输出到该文件夹下的 out/ 子目录\n// 适用：文档（docs）界面的宏条；点运行后先选文件夹\n// 说明：forEach 对每个匹配文件跑一遍 steps；convert 由随应用附带的 easyoffice 命令行执行\n{\n  id: "docs.batch-docx-to-pdf",\n  app: "docs",\n  name: "批量转 PDF",\n  description: "选择一个文件夹，把里面的 .docx 全部转成 PDF（输出到 out/）",\n  version: 1,\n  scope: "files",\n  requiresConfirm: ["write"],\n  origin: "user",\n\n  // 运行前向用户收集的参数：一个文件夹\n  inputs: [\n    { name: "dir", type: "dir", label: "文件夹", required: true },\n  ],\n\n  // 批处理：遍历文件夹里的 .docx，每一项绑定成 ${file}\n  forEach: { over: "${inputs.dir}", glob: "**/*.docx", as: "file" },\n\n  steps: [\n    {\n      // 确保输出目录存在（递归创建，重复执行无副作用）\n      kind: "fs",\n      input: {\n        op: "mkdir",\n        to: "${inputs.dir}/out",\n        roots: ["${inputs.dir}"],\n      },\n    },\n    {\n      // 单个文件转 PDF；一个文件失败不停止其余文件\n      kind: "cli",\n      onError: "continue",\n      timeoutMs: 120000,\n      input: {\n        args: ["convert", "${file.path}", "--to", "pdf", "--out", "${inputs.dir}/out/${file.stem}.pdf"],\n        roots: ["${inputs.dir}"],\n      },\n    },\n  ],\n}\n'

/**
 * Read-only templates shipped with the app. They are listed in the macro bar's
 * library and "copy to my macros" materialises an editable user file; the
 * built-in copy itself is never written to disk.
 */
export const BUILTIN_MACROS: readonly BuiltinMacroTemplate[] = [
  { file: 'docs/weekly-format.json5', app: 'docs', text: WEEKLY_FORMAT },
  { file: 'docs/batch-docx-to-pdf.json5', app: 'docs', text: BATCH_PDF },
  { file: 'docs/ai-polish.json5', app: 'docs', text: AI_POLISH },
  { file: 'sheets/header-format.json5', app: 'sheets', text: SHEETS_HEADER },
  { file: 'pdf/rotate-all.json5', app: 'pdf', text: PDF_ROTATE_ALL },
  { file: 'markdown/quote-selection.json5', app: 'markdown', text: MARKDOWN_QUOTE },
  { file: 'html/replace-text.json5', app: 'html', text: HTML_REPLACE_TEXT },
  { file: 'image/rotate-enhance.json5', app: 'image', text: IMAGE_ROTATE_ENHANCE },
  { file: 'any/archive-images.json5', app: 'any', text: ANY_ARCHIVE_IMAGES },
]
