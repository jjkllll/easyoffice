import { SYSTEMONE_LIMITS, type SystemOneQuestion } from './systemone'

/**
 * A skill is one thing a user can ask an app to do: the unit the decision model
 * chooses between and the unit the executor runs.
 *
 * The decision prompt only ever sees `label` + `when` — never the parameter
 * schema. That is what keeps the prompt flat as the feature set grows, and why
 * the skill's parameters are resolved by the executor, not by a model.
 */

export type SkillApp = 'docs' | 'sheets' | 'pdf' | 'markdown' | 'html' | 'image' | 'slides' | 'home'

export type SkillRisk = 'read' | 'write' | 'destructive'

/** What has to be true before the skill can appear as a candidate. */
export type SkillNeeds = 'selection' | 'document' | 'workbook' | 'pdfopen' | 'image'

/** Upper bound on the user text sent to the decision model (keeps its request light). */
export const DECISION_STATE_MAX_CHARS = SYSTEMONE_LIMITS.stateChars

/** The state string for /v1/systemone, or null when the request is too long/empty for a quick route. */
export function decisionState(intent: string): string | null {
  const state = intent.trim()
  return state.length > 0 && state.length <= DECISION_STATE_MAX_CHARS ? state : null
}

export interface SkillSpec {
  id: string
  app: SkillApp
  /** shown to the decision model as the option name */
  label: string
  /** one short line: when to use it (this is the only other thing the model sees) */
  when: string
  /** optional hint for structured params the LLM quick route may return */
  params?: string
  /** how the executor runs it */
  exec: 'ops' | 'macro' | 'narrate'
  risk: SkillRisk
  needs?: SkillNeeds[]
  /** capability the executor uses (from the macros catalogue) */
  capability?: string
  /** ops this skill is made of, for the ops executor */
  ops?: Array<Record<string, unknown>>
  /** false: not a local quick-match candidate (handled by the main LLM's normal tools) */
  local?: boolean
}

/**
 * The first pack: a small, honest set that covers the operations people ask
 * for most often. Every entry maps onto an operation the app already compiles
 * in, so nothing here is new behaviour.
 */
export const SKILL_PACKS: readonly SkillSpec[] = [
  // ── docs ────────────────────────────────────────────────────────────
  {
    id: 'docs.set-font',
    app: 'docs',
    label: '设置字体',
    when: '用户要求把文字改成某个字体（宋体、黑体、楷体…）',
    params: '{"target"?: "selection"|"document"|"all-headings"|"all-subheadings"|"level-1".."level-6"|"body", "fontFamily": string (exact font name such as "宋体")}',
    exec: 'ops',
    risk: 'write',
    needs: ['document'],
    capability: 'docs.ops@1',
  },
  {
    id: 'docs.set-size',
    app: 'docs',
    label: '设置字号',
    when: '用户要求把标题或文字的字号放大、缩小一档，或指定字号（小四、三号、14 磅…）',
    params: '{"target"?: "selection"|"document"|"all-headings"|"all-subheadings"|"level-1".."level-6"|"body", "fontSize": number (pt) or named size such as "小三"}',
    exec: 'ops',
    risk: 'write',
    needs: ['document'],
    capability: 'docs.ops@1',
  },
  {
    id: 'docs.set-spacing',
    app: 'docs',
    label: '设置行距',
    when: '用户要求调整行距、段前段后间距（1.5 倍行距、单倍、双倍…）',
    params: '{"target"?: "selection"|"document"|"all-headings"|"all-subheadings"|"level-1".."level-6"|"body", "lineSpacing": number (multiple of single spacing)}',
    exec: 'ops',
    risk: 'write',
    needs: ['document'],
    capability: 'docs.ops@1',
  },
  {
    id: 'docs.text.format',
    app: 'docs',
    label: '设置文字样式',
    when: '用户要求把选中文字或指定段落加粗、斜体、下划线、删除线或改成某种颜色（不涉及字体、字号、行距）',
    params: '{"target"?: "selection"|"document"|"all-headings"|"all-subheadings"|"level-1".."level-6"|"body", "bold"?: boolean, "italic"?: boolean, "underline"?: boolean, "strike"?: boolean, "color"?: "#RRGGBB"}',
    exec: 'ops',
    risk: 'write',
    needs: ['document'],
    capability: 'docs.ops@1',
  },
  {
    id: 'docs.find-replace',
    app: 'docs',
    label: '查找并替换',
    when: '用户要求把文档中明确给出的某段文字统一替换成另一段（如“把甲方改成乙方”）',
    params: '{"target"?: "selection"|"document", "find": string, "replace": string}',
    exec: 'ops',
    risk: 'write',
    needs: ['document'],
    capability: 'docs.ops@1',
  },
  {
    id: 'docs.apply-style',
    app: 'docs',
    label: '套用段落样式',
    when: '用户明确要求套用文档中已有的命名段落样式（如“标题 1”），并说明范围；不是改字号',
    params: '{"target"?: "selection"|"document", "styleName": string}',
    exec: 'ops',
    risk: 'write',
    needs: ['document'],
    capability: 'docs.ops@1',
  },
  {
    id: 'docs.set-alignment',
    app: 'docs',
    label: '设置对齐方式',
    when: '用户要求把正文或指定段落左对齐、居中、右对齐或两端对齐',
    params: '{"target"?: "selection"|"document"|"all-headings"|"all-subheadings"|"level-1".."level-6"|"body", "align": "left"|"center"|"right"|"justify"}',
    exec: 'ops',
    risk: 'write',
    needs: ['document'],
    capability: 'docs.ops@1',
  },
  {
    id: 'docs.set-indent',
    app: 'docs',
    label: '设置段落缩进',
    when: '用户要求设置首行缩进、左缩进或右缩进及明确数值（如“首行缩进 2 字符”）',
    params: '{"target"?: "selection"|"document"|"all-headings"|"all-subheadings"|"level-1".."level-6"|"body", "indentFirstLine"?: string|number, "indentLeft"?: string|number, "indentRight"?: string|number}',
    exec: 'ops',
    risk: 'write',
    needs: ['document'],
    capability: 'docs.ops@1',
  },
  {
    id: 'docs.set-heading-level',
    app: 'docs',
    label: '修改标题级别',
    when: '用户要求把原话中明确指定的一级到六级标题改成另一级标题',
    params: '{"target"?: "all-headings"|"all-subheadings"|"level-1".."level-6", "level": 0-6 (0 = body paragraph)}',
    exec: 'ops',
    risk: 'write',
    needs: ['document'],
    capability: 'docs.ops@1',
  },
  {
    id: 'docs.set-list',
    app: 'docs',
    label: '转换列表',
    when: '用户要求把正文或指定段落转换成项目符号列表或编号列表',
    params: '{"target"?: "selection"|"document"|"level-1".."level-6"|"body", "kind": "bullet"|"number"}',
    exec: 'ops',
    risk: 'write',
    needs: ['document'],
    capability: 'docs.ops@1',
  },
  {
    id: 'docs.batch-pdf',
    local: false,
    app: 'docs',
    label: '批量转 PDF',
    when: '用户要求把一个文件夹里的文档批量转成 PDF',
    exec: 'macro',
    risk: 'write',
    capability: 'cli@1',
  },
  {
    id: 'docs.polish',
    local: false,
    app: 'docs',
    label: '润色文字',
    when: '用户要求改写、润色、调整语气或缩写/扩写文字（需要生成内容）',
    exec: 'narrate',
    risk: 'write',
    needs: ['selection'],
  },
  // ── sheets ──────────────────────────────────────────────────────────
  {
    id: 'sheets.freeze-header',
    app: 'sheets',
    label: '冻结首行',
    when: '用户要求冻结表头/首行，方便滚动查看',
    exec: 'ops',
    risk: 'write',
    needs: ['workbook'],
    capability: 'sheets.ops@1',
  },
  {
    id: 'sheets.header-format',
    app: 'sheets',
    label: '表头格式化',
    when: '用户要求把表头加粗、填色、居中，或统一表头样式',
    exec: 'ops',
    risk: 'write',
    needs: ['workbook'],
    capability: 'sheets.ops@1',
  },
  {
    id: 'sheets.text.format',
    app: 'sheets',
    label: '设置文字格式',
    when: '用户要求对选定区域加粗、斜体、下划线、删除线或改文字颜色/字号',
    exec: 'ops',
    risk: 'write',
    needs: ['workbook'],
    capability: 'sheets.ops@1',
  },
  {
    id: 'sheets.number-format',
    app: 'sheets',
    label: '设置数字格式',
    when: '用户要求把选定区域设为百分比、货币、千分位、小数或日期格式',
    exec: 'ops',
    risk: 'write',
    needs: ['workbook'],
    capability: 'sheets.ops@1',
  },
  {
    id: 'sheets.alignment',
    app: 'sheets',
    label: '设置对齐/换行',
    when: '用户要求把选定区域左/右/居中对齐、垂直对齐或自动换行',
    exec: 'ops',
    risk: 'write',
    needs: ['workbook'],
    capability: 'sheets.ops@1',
  },
  {
    id: 'sheets.find-replace',
    app: 'sheets',
    label: '查找替换',
    when: '用户要求把某个明确范围里的指定文字替换成另一段',
    exec: 'ops',
    risk: 'write',
    needs: ['workbook'],
    capability: 'sheets.ops@1',
  },
  // ── pdf ─────────────────────────────────────────────────────────────
  {
    id: 'pdf.rotate-all',
    app: 'pdf',
    label: '旋转所有页面',
    when: '用户要求把 PDF 所有页面旋转 90/180 度',
    exec: 'ops',
    risk: 'write',
    needs: ['pdfopen'],
    capability: 'pdf.ops@1',
  },
  {
    id: 'pdf.rotate-pages',
    app: 'pdf',
    label: '旋转指定页面',
    when: '用户要求把 PDF 的当前页、指定页号或页范围旋转 90/180 度',
    exec: 'ops',
    risk: 'write',
    needs: ['pdfopen'],
    capability: 'pdf.ops@1',
  },
  {
    id: 'pdf.delete-pages',
    app: 'pdf',
    label: '删除指定页面',
    when: '用户明确要求删除 PDF 的当前页、指定页号或页范围（可撤销）',
    exec: 'ops',
    risk: 'write',
    needs: ['pdfopen'],
    capability: 'pdf.ops@1',
  },
  // ── markdown ────────────────────────────────────────────────────────
  {
    id: 'markdown.quote',
    app: 'markdown',
    label: '选中转引用',
    when: '用户要求把选中的 Markdown 文本变成引用块',
    exec: 'ops',
    risk: 'write',
    needs: ['selection'],
    capability: 'markdown.ops@1',
  },
  // ── html ────────────────────────────────────────────────────────────
  {
    id: 'html.replace-text',
    app: 'html',
    label: '批量替换文案',
    when: '用户要求把 HTML 里的某段文字批量替换成另一段',
    exec: 'ops',
    risk: 'write',
    capability: 'html.ops@1',
  },
  // ── image ───────────────────────────────────────────────────────────
  {
    id: 'image.rotate-enhance',
    app: 'image',
    label: '旋转并自动增强',
    when: '用户要求把图片摆正并提亮/增强画质',
    exec: 'ops',
    risk: 'write',
    needs: ['image'],
    capability: 'image.ops@1',
  },
  // ── slides ──────────────────────────────────────────────────────────
  {
    id: 'slides.text.format',
    app: 'slides',
    label: '设置文字样式',
    when: '改选中文字的加粗、斜体、下划线、字号或颜色（不含字体替换）',
    exec: 'ops',
    risk: 'write',
    needs: ['selection', 'document'],
  },
  {
    id: 'slides.layout.align',
    app: 'slides',
    label: '对齐元素',
    when: '把选中的多个元素左/右/水平居中/顶/底/垂直居中对齐',
    exec: 'ops',
    risk: 'write',
    needs: ['selection', 'document'],
  },
  {
    id: 'slides.layout.distribute',
    app: 'slides',
    label: '均匀分布元素',
    when: '把选中的多个元素水平或垂直等距排列',
    exec: 'ops',
    risk: 'write',
    needs: ['selection', 'document'],
  },
  {
    id: 'slides.layout.spacing',
    app: 'slides',
    label: '调整元素间距',
    when: '把选中元素之间的间距调整为指定像素值',
    exec: 'ops',
    risk: 'write',
    needs: ['selection', 'document'],
  },
  {
    id: 'slides.page.add',
    app: 'slides',
    label: '新增空白页',
    when: '在当前页后或末尾新增一页空白页（不需要 AI 生成内容）',
    exec: 'ops',
    risk: 'write',
    needs: ['document'],
  },
  {
    id: 'slides.page.duplicate',
    local: false,
    app: 'slides',
    label: '复制页面',
    when: '复制当前页或第 N 页',
    exec: 'ops',
    risk: 'write',
    needs: ['document'],
  },
  {
    id: 'slides.page.delete',
    local: false,
    app: 'slides',
    label: '删除页面',
    when: '删除当前页或指定页',
    exec: 'narrate',
    risk: 'destructive',
    needs: ['document'],
  },
  {
    id: 'slides.page.move',
    app: 'slides',
    label: '移动页面',
    when: '把某一页移动到另一个位置',
    exec: 'ops',
    risk: 'write',
    needs: ['document'],
  },
  {
    id: 'slides.background.set',
    app: 'slides',
    label: '设置页面背景',
    when: '设置当前页或全部页面的纯色背景',
    exec: 'ops',
    risk: 'write',
    needs: ['document'],
  },
  {
    id: 'slides.notes.set',
    app: 'slides',
    label: '设置演讲者备注',
    when: '给当前页或第 N 页写入或清空演讲者备注',
    exec: 'ops',
    risk: 'write',
    needs: ['document'],
  },
  {
    id: 'slides.find_replace',
    app: 'slides',
    label: '查找替换',
    when: '把整个演示文稿中的某段文字替换成另一段',
    exec: 'ops',
    risk: 'write',
    needs: ['document'],
  },
  {
    id: 'slides.print',
    app: 'slides',
    label: '打印演示文稿',
    when: '打印整份或指定页的演示文稿',
    exec: 'ops',
    risk: 'read',
    needs: ['document'],
  },
  {
    id: 'slides.style.list',
    local: false,
    app: 'slides',
    label: '列出样式模板',
    when: '查看已保存的演示文稿样式模板',
    exec: 'ops',
    risk: 'read',
    needs: ['document'],
  },
  {
    id: 'slides.style.save',
    local: false,
    app: 'slides',
    label: '保存样式模板',
    when: '把当前演示文稿的风格保存为模板',
    exec: 'ops',
    risk: 'write',
    needs: ['document'],
  },
  {
    id: 'slides.deck.generate',
    local: false,
    app: 'slides',
    label: '生成演示文稿',
    when: '根据主题制作整份文稿，或新增带内容的页面',
    exec: 'narrate',
    risk: 'write',
    needs: ['document'],
  },
  {
    id: 'slides.page.redesign',
    local: false,
    app: 'slides',
    label: '重做页面',
    when: '重新设计某一页的版式或内容',
    exec: 'narrate',
    risk: 'write',
    needs: ['document'],
  },
  {
    id: 'slides.media.generate',
    local: false,
    app: 'slides',
    label: '生成图片',
    when: '为幻灯片生成插图、背景或图标',
    exec: 'narrate',
    risk: 'write',
    needs: ['document'],
  },
  {
    id: 'slides.media.analyze',
    local: false,
    app: 'slides',
    label: '分析媒体',
    when: '分析图片、音频或视频内容',
    exec: 'narrate',
    risk: 'read',
    needs: ['document'],
  },
] as const

/** Candidates for one app, filtered by what the current context can satisfy. */
export function candidateSkills(
  app: SkillApp,
  context: {
    hasSelection?: boolean
    hasDocument?: boolean
    hasWorkbook?: boolean
    hasPdf?: boolean
    hasImage?: boolean
  } = {},
): SkillSpec[] {
  const satisfied: Record<SkillNeeds, boolean> = {
    selection: context.hasSelection === true,
    document: context.hasDocument !== false,
    workbook: context.hasWorkbook !== false,
    pdfopen: context.hasPdf !== false,
    image: context.hasImage !== false,
  }
  return SKILL_PACKS.filter(
    (skill) =>
      skill.app === app &&
      skill.local !== false &&
      (skill.needs ?? []).every((need) => satisfied[need]),
  ).slice(0, SYSTEMONE_LIMITS.candidates)
}

/** The option list the decision model sees: label + when, plus an escape hatch. */
export function buildSkillQuestion(skills: readonly SkillSpec[]): SystemOneQuestion {
  const criteria: Record<string, string | null> = {}
  for (const skill of skills) criteria[skill.id] = skill.when
  criteria.none = '以上都不合适（闲聊、提问、或需要生成整段内容）'
  return {
    type: 'choice',
    instructions: '用户想让这个软件做什么？选择最匹配的一项。',
    criteria,
  }
}

export interface SkillDecision {
  /** null when the model chose "none" or an unknown id */
  skill: SkillSpec | null
  confidence: number
  /** every option the model weighed, highest first */
  alternatives: Array<{ id: string; probability: number }>
}

/** Map the model's answer back onto a skill, never trusting an unknown id. */
export function readSkillDecision(
  answer:
    { choice?: string; probabilities?: Record<string, number>; confidence?: number } | undefined,
  skills: readonly SkillSpec[],
): SkillDecision {
  const byId = new Map(skills.map((skill) => [skill.id, skill]))
  const probabilities = answer?.probabilities ?? {}
  const alternatives = Object.entries(probabilities)
    .filter(([id]) => id !== 'none')
    .map(([id, probability]) => ({ id, probability }))
    .sort((a, b) => b.probability - a.probability)
  const picked = answer?.choice && byId.has(answer.choice) ? byId.get(answer.choice)! : null
  return {
    skill: picked ?? null,
    confidence: typeof answer?.confidence === 'number' ? answer.confidence : 0,
    alternatives,
  }
}
