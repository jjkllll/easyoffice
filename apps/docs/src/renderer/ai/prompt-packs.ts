/**
 * Capability stages for the Docs agent. The always-on system prompt is compact;
 * detailed rule books live here and are delivered on demand: either as a
 * <capability-guide> block in the turn context when a signal asks for that stage,
 * or as the text returned by load_capabilities. They are never put in the system
 * prompt, so the assembled Word system prompt stays under 3,000 characters.
 */
import { ATTACHMENTS_GUIDE, KB_GUIDE } from '@easyoffice/agent-core'
import { LEGACY_PROMPT_LINES, OPS_GUIDE } from './protocol'
import { MACRO_GUIDE } from '../macros/macro-guide'

export type PromptPack =
  | 'core'
  | 'ops-format'
  | 'ops-structure'
  | 'ops-table'
  | 'ops-fields'
  | 'html'
  | 'write'
  | 'comments'
  | 'template'
  | 'notes'
  | 'hdrftr'
  | 'revisions'
  | 'mindmap'
  | 'search'
  | 'image'
  | 'chart'
  | 'layout'
  | 'macros'
  | 'kb'
  | 'attachments'
  | 'cli'

export const ALL_PACKS: readonly PromptPack[] = [
  'core',
  'ops-format',
  'ops-structure',
  'ops-table',
  'ops-fields',
  'html',
  'write',
  'comments',
  'template',
  'notes',
  'hdrftr',
  'revisions',
  'mindmap',
  'search',
  'image',
  'chart',
  'layout',
  'macros',
  'kb',
  'attachments',
  'cli',
]

export const PACK_LABELS: Record<PromptPack, string> = {
  core: 'core editing',
  'ops-format': 'formatting ops, sizes and units',
  'ops-structure': 'block structure, selection, find/replace',
  'ops-table': 'table structure, styles and formulas',
  'ops-fields': 'fields, TOC, bookmarks, captions',
  html: 'restricted HTML fragments',
  write: 'long-form writing and new documents',
  comments: 'comments',
  revisions: 'tracked revisions',
  template: 'template filling',
  notes: 'footnotes, endnotes and fields',
  hdrftr: 'headers and footers',
  mindmap: 'mind map',
  search: 'web search',
  image: 'pictures and image attachments',
  chart: 'charts',
  layout: 'page setup, styles, text boxes and watermarks',
  macros: 'reusable macros',
  kb: 'knowledge base',
  attachments: 'attached files',
  cli: 'attached skills and CLI',
}

/** Old authoritative sections, kept verbatim as guide source (never sent as system). */
function legacySections(): Map<string, string> {
  const map = new Map<string, string>()
  let heading: string | null = null
  let buf: string[] = []
  for (const line of LEGACY_PROMPT_LINES) {
    const m = /^# (.+)$/.exec(line)
    if (m) {
      if (heading) map.set(heading, buf.join('\n'))
      heading = m[1]!
      buf = [line]
    } else if (heading) buf.push(line)
  }
  if (heading) map.set(heading, buf.join('\n'))
  return map
}

const LEGACY = legacySections()
const legacy = (heading: string): string => LEGACY.get(heading) ?? ''

const FORMAT_OPS = new Set([
  'setFont',
  'setMatchedFont',
  'setParagraphFormat',
  'setHeadingLevel',
  'setImageProperties',
  'applyStyle',
])
const TABLE_OPS = new Set([
  'insertTableRow',
  'deleteTableRow',
  'insertTableColumn',
  'deleteTableColumn',
  'mergeTableCells',
  'splitTableCell',
  'setTableCellFormat',
  'setTableStyle',
])
const FIELDS_OPS = new Set(['insertToc', 'insertField', 'insertBookmark', 'updateFields'])

function buildOpsGuides(): {
  common: string
  guides: Record<'ops-format' | 'ops-structure' | 'ops-table' | 'ops-fields', string>
} {
  const lines = OPS_GUIDE.split('\n')
  const iOps = lines.indexOf('Ops:')
  const iRecipes = lines.indexOf('Common recipes:')
  const iDiscipline = lines.indexOf('Discipline:')
  if (iOps < 0 || iRecipes < 0 || iDiscipline < 0) {
    // Defensive fallback: never drop the handbook if its layout ever changes.
    const full = OPS_GUIDE
    return {
      common: '',
      guides: {
        'ops-format': full,
        'ops-structure': full,
        'ops-table': full,
        'ops-fields': full,
      },
    }
  }
  const header = lines.slice(0, iOps).join('\n').trim()
  const sigLines = lines.slice(iOps + 1, iRecipes).filter((l) => /op\s*:\s*['"]/.test(l))
  const recipeLines = [
    ...new Set(
      lines
        .slice(iRecipes + 1, iDiscipline)
        .map((l) => l.trim())
        .filter((l) => l.startsWith('- ')),
    ),
  ]
  const tail = lines.slice(iDiscipline).join('\n').trim()
  const opName = (line: string): string => /op\s*:\s*['"]([^'"]+)/.exec(line)?.[1] ?? ''
  const sigBy: Record<'ops-format' | 'ops-structure' | 'ops-table' | 'ops-fields', string[]> = {
    'ops-format': [],
    'ops-structure': [],
    'ops-table': [],
    'ops-fields': [],
  }
  for (const line of sigLines) {
    const name = opName(line)
    const pack = FORMAT_OPS.has(name)
      ? 'ops-format'
      : TABLE_OPS.has(name)
        ? 'ops-table'
        : FIELDS_OPS.has(name)
          ? 'ops-fields'
          : 'ops-structure'
    sigBy[pack].push(line.trim())
  }
  const recBy: Record<'ops-format' | 'ops-structure' | 'ops-table' | 'ops-fields', string[]> = {
    'ops-format': [],
    'ops-structure': [],
    'ops-table': [],
    'ops-fields': [],
  }
  for (const line of recipeLines) {
    const names = [...line.matchAll(/"op"\s*:\s*"([^"]+)"/g)].map((m) => m[1] ?? '')
    const pack = names.some((n) => TABLE_OPS.has(n))
      ? 'ops-table'
      : names.some((n) => FIELDS_OPS.has(n))
        ? 'ops-fields'
        : names.some((n) => FORMAT_OPS.has(n))
          ? 'ops-format'
          : /formula|table|bookmark|SUM\(|cell/i.test(line)
            ? 'ops-table'
            : 'ops-structure'
    recBy[pack].push(line)
  }
  const guide = (pack: 'ops-format' | 'ops-structure' | 'ops-table' | 'ops-fields'): string =>
    ['Ops in this stage:', '```', ...sigBy[pack], '```', 'Common recipes:', ...recBy[pack]].join(
      '\n',
    )
  const format = [guide('ops-format'), legacy('Sizes, measurements and wording')]
    .filter(Boolean)
    .join('\n\n')
  return {
    common: [header, tail].filter(Boolean).join('\n\n'),
    guides: {
      'ops-format': format,
      'ops-structure': guide('ops-structure'),
      'ops-table': guide('ops-table'),
      'ops-fields': guide('ops-fields'),
    },
  }
}

/** Old Tool usage bullets, assigned to the stage that owns them. */
function toolUsageBullets(): Record<
  | 'ops-format'
  | 'ops-structure'
  | 'ops-table'
  | 'ops-fields'
  | 'write'
  | 'search'
  | 'image'
  | 'chart'
  | 'revisions',
  string[]
> {
  const out: Record<
    | 'ops-format'
    | 'ops-structure'
    | 'ops-table'
    | 'ops-fields'
    | 'write'
    | 'search'
    | 'image'
    | 'chart'
    | 'revisions',
    string[]
  > = {
    'ops-format': [],
    'ops-structure': [],
    'ops-table': [],
    'ops-fields': [],
    write: [],
    search: [],
    image: [],
    chart: [],
    revisions: [],
  }
  const section = legacy('Tool usage')
  for (const line of section.split('\n')) {
    if (!line.startsWith('- ')) continue
    if (/write_document|create_document/.test(line)) out.write.push(line)
    else if (/web_search/.test(line)) out.search.push(line)
    else if (/image_search|generate_image/.test(line)) out.image.push(line)
    else if (/Charts:|insert_chart/.test(line)) out.chart.push(line)
    else if (/Tracked deletions/.test(line)) out.revisions.push(line)
    else if (/Formatting, structure/.test(line)) out['ops-format'].push(line)
    else out['ops-structure'].push(line)
  }
  return out
}

const OPS = buildOpsGuides()
const BULLETS = toolUsageBullets()
const joinSections = (...parts: string[]): string => parts.filter(Boolean).join('\n\n').trim()

/** Shared apply_ops preamble (Target interface, discipline, known error cases) added once when any ops stage loads. */
export const OPS_COMMON_GUIDE = OPS.common

const CLI_GUIDE = `## Attached skills and the command line
The user may attach a skill to a message: its full text then appears at the top of that message inside <skill> tags. Follow its steps with the document tools you already have; quote its constraints rather than paraphrasing them, and prefer its steps over guessing. Never assume a skill the user did not attach.
- run_cli executes the bundled easyoffice command line (the same "easyoffice … --json" contract skills describe). Use it when an attached skill directs you to, or for batch work no single document call covers. It runs only this app's CLI — it is not a general shell — and long output is truncated.`

const TEMPLATE_TOOL_GUIDE = `## Word layout templates guide
- Built-in templates: 商务报告、项目实施方案、合同/协议、学术论文、个人简历、会议纪要、党政机关公文、周报/月报、通知/公告、求职/培训手册; the user can also save their own templates to 我的模板 (this machine only, not shared).
- To start from a clean page, call new_document (new blank document, same as File > New); then apply_template applies styles, page setup and header/footer and inserts the skeleton into the empty document.
- To change the look of the current document to an existing template ("换成商务报告风格", "套用论文模板", "用公文排版"): call list_templates first, then apply_template { templateId }. apply_template changes styles (Normal/Heading1-3/Title/Subtitle/Quote/Caption/TableGrid...), page setup and header/footer; when the document is EMPTY it also inserts the template skeleton (headings, placeholder lines and tables) automatically so the user fills in their own content. It never overwrites or replaces existing content — do not write body text for the user.
- Never invent a templateId that list_templates did not return. If nothing matches, build the style with define_style / apply_ops / set_page_setup / set_header_footer instead.
- To keep a user-customized style as a reusable template, after editing call save_template { name, description?, category?, tags? }: it saves the pending style changes, page setup and header/footer to 我的模板. Saving an existing name replaces it. Body text is not saved in templates; do not promise sharing or cloud sync.`

const LAYOUT_GUIDE = `## Layout and page setup guide
Use the dedicated layout tools, not apply_ops, for page furniture:
- set_page_setup: page size, margins, orientation, columns; insert_section_break for a new section.
 - define_style/list_styles, then applyStyle via apply_ops: document styles; never invent a styleId that is not in the catalog.
- set_watermark, insert_text_box, insert_picture: boxes and pictures are not editable document blocks — never target them by block index.
The current page setup/header/footer values are in the document context. Headers and footers use set_header_footer (load the hdrftr guide for details).`

const WRITE_GUIDE = joinSections(
  '# Writing and new-document guide',
  ...BULLETS.write,
  '- write_document streams long content from a plan + reference material; never paste long content into insert_content.',
  '- create_document is only for a separate new document the user asked for; do not insert that content into the current document. For docx, optional images (attachmentIndex) and charts (same shape as insert_chart) can be added after the content blocks.',
  '- For restricted HTML fragments in insert_content/replace_blocks, call load_guide(["html"]).',
)

const SEARCH_GUIDE = joinSections('# Web search guide', ...BULLETS.search)

const IMAGE_GUIDE = joinSections(
  '# Pictures and image attachments guide',
  ...BULLETS.image,
  '- Image attachments (0-based indexes in the attachment list): insert_image with attachmentIndex puts the uploaded picture at the cursor; insert_picture also accepts attachmentIndex; crop_image crops a region (x,y,width,height as 0-1 fractions from the top-left) and inserts it — use it to keep a photo, chart, signature or screenshot area from a scanned page.',
  '- image_to_document turns an image attachment (scanned page, printed document or document screenshot) into an editable .docx through local OCR + layout analysis. target "new" (default) creates a new file in a tab; target "current" inserts the converted blocks into the open document (afterBlockIndex -1 = start; omit = after the cursor block). Photos/charts/graphics stay behind the text as a page underlay; OCR text is machine-read, so proofread it. crop_image can add a specific region as its own picture.',
)

const CHART_GUIDE = joinSections('# Charts guide', ...BULLETS.chart)

const GUIDES: Record<PromptPack, string> = {
  core: '',
  'ops-format': joinSections(OPS.guides['ops-format'], ...BULLETS['ops-format']),
  'ops-structure': joinSections(OPS.guides['ops-structure'], ...BULLETS['ops-structure']),
  'ops-table': joinSections(OPS.guides['ops-table'], ...BULLETS['ops-table']),
  'ops-fields': joinSections(OPS.guides['ops-fields'], ...BULLETS['ops-fields']),
  html: legacy('HTML fragment rules'),
  write: WRITE_GUIDE,
  comments: legacy('Comments'),
  template: joinSections(legacy('Template filling'), TEMPLATE_TOOL_GUIDE),
  notes: legacy('Fields, footnotes & endnotes'),
  hdrftr: legacy('Headers & footers'),
  revisions: joinSections(legacy('Tracked revisions'), ...BULLETS.revisions),
  mindmap: legacy('Mind map'),
  search: SEARCH_GUIDE,
  image: IMAGE_GUIDE,
  chart: CHART_GUIDE,
  layout: LAYOUT_GUIDE,
  macros: MACRO_GUIDE,
  kb: KB_GUIDE,
  attachments: ATTACHMENTS_GUIDE,
  cli: CLI_GUIDE,
}

const OPS_PACKS: ReadonlySet<PromptPack> = new Set([
  'ops-format',
  'ops-structure',
  'ops-table',
  'ops-fields',
])

/** The stage guide text (empty for core); ops stages include the shared apply_ops preamble. */
export function guideFor(pack: PromptPack): string {
  const body = GUIDES[pack] ?? ''
  if (!body) return ''
  return OPS_PACKS.has(pack) ? joinSections(OPS_COMMON_GUIDE, body) : body
}

/** Several stage guides with the shared ops preamble included only once. */
export function guideForMany(packs: readonly PromptPack[]): string {
  const blocks: string[] = []
  let opsCommonAdded = false
  const seen = new Set<PromptPack>()
  for (const pack of packs) {
    if (pack === 'core' || seen.has(pack)) continue
    seen.add(pack)
    const body = GUIDES[pack] ?? ''
    if (!body) continue
    if (OPS_PACKS.has(pack)) {
      if (!opsCommonAdded) {
        blocks.push(OPS_COMMON_GUIDE)
        opsCommonAdded = true
      }
      blocks.push(body)
    } else {
      blocks.push(body)
    }
  }
  return joinSections(...blocks)
}

type ToolPack = PromptPack | readonly PromptPack[]
/** Tools that belong to a pack (or several packs); anything not listed is core. */
const TOOL_PACK: Record<string, ToolPack> = {
  read_comments: 'comments',
  add_comment: 'comments',
  reply_comment: 'comments',
  resolve_comment: 'comments',
  delete_comment: 'comments',
  read_revisions: 'revisions',
  accept_changes: 'revisions',
  reject_changes: 'revisions',
  insert_footnote: 'notes',
  insert_endnote: 'notes',
  read_notes: 'notes',
  edit_note: 'notes',
  delete_note: 'notes',
  set_header_footer: 'hdrftr',
  web_search: 'search',
  image_search: 'image',
  analyze_media: 'image',
  insert_image: 'image',
  crop_image: 'image',
  image_to_document: 'image',
  generate_image: 'image',
  insert_chart: 'chart',
  edit_chart: 'chart',
  set_page_setup: 'layout',
  insert_section_break: 'layout',
  define_style: 'layout',
  list_styles: 'layout',
  list_templates: 'template',
  apply_template: 'template',
  save_template: 'template',
  new_document: 'template',
  set_watermark: 'layout',
  insert_text_box: 'layout',
  // usable from both a layout request and an image-attachment request
  insert_picture: ['layout', 'image'],
  generate_mindmap: 'mindmap',
  undo_operations: 'revisions',
  insert_attachment_content: 'attachments',
}

export function packOfTool(name: string): PromptPack {
  return packsOfTool(name)[0] ?? 'core'
}

export function packsOfTool(name: string): readonly PromptPack[] {
  const value = TOOL_PACK[name]
  if (!value) return ['core']
  return typeof value === 'string' ? [value] : value
}

/** Keep the tools whose pack is enabled (order preserved). */
export function toolsFor<T extends { name: string }>(
  tools: readonly T[],
  packs: ReadonlySet<PromptPack>,
): T[] {
  return tools.filter((tool) => packsOfTool(tool.name).some((pack) => packs.has(pack)))
}

/**
 * The escape hatch: the model can ask for a stage mid-run, so a wrong signal costs
 * one turn instead of a missing capability. Loading is sticky for the session, and
 * the returned text is the stage's guide (kept in the tool-result history, never
 * the system prompt).
 */
export const LOAD_GUIDE_TOOL = {
  name: 'load_guide',
  description:
    'Load capability stage guides this turn did not include (stage names are the guides enum). Returns the full rules; their tools are available from your next call. Call it when a needed tool is missing or its rules are unclear.',
  inputSchema: {
    type: 'object',
    properties: {
      guides: {
        type: 'array',
        items: { type: 'string', enum: ALL_PACKS.filter((pack) => pack !== 'core') },
        description: 'Capability stage names to load, e.g. ["ops-table","ops-format"]',
      },
    },
    required: ['guides'],
  },
} as const

/** Backwards-compatible export name. */
export const LOAD_CAPABILITIES_TOOL = LOAD_GUIDE_TOOL

/** All mutable prompt-routing state for one Docs conversation/panel. */
export interface PromptState {
  turnText: string
  loaded: Set<PromptPack>
  loadedTurn: Map<PromptPack, number>
  sessionTurn: number
  /** 0 = loaded packs stay for the session; >0 = active for this many following turns. */
  packTtlTurns: number
  deliveredGuides: Set<PromptPack>
  /** Guides auto-delivered into turn context this session (keyword-triggered ones are not repeated). */
  deliveredSession: Set<PromptPack>
  /** state-triggered stages: last signature whose guide was already delivered */
  deliveredState: Map<PromptPack, string>
  /** When Docs delivers context request-only (ephemeral), active guides must be resent each turn. */
  ephemeralGuides: boolean
}

export function createPromptState(): PromptState {
  return {
    turnText: '',
    loaded: new Set(),
    loadedTurn: new Map(),
    sessionTurn: 0,
    packTtlTurns: 0,
    deliveredGuides: new Set(),
    deliveredSession: new Set(),
    deliveredState: new Map(),
    ephemeralGuides: false,
  }
}

/** Compatibility state for direct prompt-pack callers/tests; Docs panels own their own state. */
export const DEFAULT_PROMPT_STATE = createPromptState()

export function getTurnText(state: PromptState = DEFAULT_PROMPT_STATE): string {
  return state.turnText
}

export function setEphemeralGuides(enabled: boolean, state: PromptState = DEFAULT_PROMPT_STATE): void {
  state.ephemeralGuides = enabled
}

/** Limit how long a load_guide pack keeps its tools in the request schema. */
export function setPackTtl(turns: number, state: PromptState = DEFAULT_PROMPT_STATE): void {
  state.packTtlTurns = Math.max(0, Math.floor(turns))
}

function packActive(pack: PromptPack, state: PromptState): boolean {
  if (!state.loaded.has(pack)) return false
  if (state.packTtlTurns <= 0) return true
  const since = state.loadedTurn.get(pack)
  return since !== undefined && state.sessionTurn - since <= state.packTtlTurns
}

export function setTurnText(text: string, state: PromptState = DEFAULT_PROMPT_STATE): void {
  state.turnText = text
  state.sessionTurn += 1
  // Each user turn gets fresh delivery tracking; keyword guides stay sticky for the session via deliveredSession.
  state.deliveredGuides = new Set()
}

/** The model asked for a stage: it stays active until TTL expiry. */
export function loadPack(pack: PromptPack, state: PromptState = DEFAULT_PROMPT_STATE): void {
  state.loaded.add(pack)
  state.loadedTurn.set(pack, state.sessionTurn)
  // load_capabilities returns the guide as its tool output; don't inject it twice.
  state.deliveredGuides.add(pack)
}

export function loadedPacks(state: PromptState = DEFAULT_PROMPT_STATE): PromptPack[] {
  return [...state.loaded].filter((pack) => packActive(pack, state))
}

export function resetPacks(state: PromptState = DEFAULT_PROMPT_STATE): void {
  state.loaded.clear()
  state.loadedTurn.clear()
  state.sessionTurn = 0
  state.deliveredGuides = new Set()
  state.deliveredSession.clear()
  state.deliveredState.clear()
  state.turnText = ''
}

/** Keywords per stage: cheap, deterministic, and only ever *add* a pack. */
const PACK_KEYWORDS: Record<Exclude<PromptPack, 'core'>, RegExp> = {
  comments: /评论|批注|留言|comment|feedback/i,
  revisions:
    /修订|修改痕迹|改动|撤销|撤消|撤回|回退|取消.{0,10}(?:操作|步骤|步|次)|revision|track changes|changed|undo|revert|rollback/i,
  notes: /脚注|尾注|题注|域|footnote|endnote|caption|\bfield\b/i,
  hdrftr: /页眉|页脚|header|footer/i,
  template:
    /模板|风格|套用|空白文档|新建.*文档|新文档|blank document|new document|template|style set|form|placeholder/i,
  mindmap: /思维导图|导图|结构图|概览图|mind ?map|outline diagram/i,
  search: /搜索|搜一下|查一下|网上|联网|search/i,
  image: /图片|照片|插图|配图|image|picture|photo|illustration/i,
  chart: /图表|柱状|折线|饼图|chart/i,
  layout:
    /页面|纸张|页边距|横向|纵向|分节|分栏|水印|文本框|样式|\bA4\b|\bA3\b|margin|page size|style|watermark|text box|section break/i,
  macros: /宏|按钮|自动化|macro|automation/i,
  cli: /<skill>|run_cli|命令行|easyoffice|\bcli\b/i,
  // Large rule books (ops-*/html/write) load through load_capabilities rather
  // than auto-injecting several thousand characters into every edit request.
  'ops-format': /(?!)/,
  'ops-structure': /(?!)/,
  'ops-table': /(?!)/,
  'ops-fields': /(?!)/,
  html: /(?!)/,
  write: /(?!)/,
  kb: /(?!)/,
  attachments: /(?!)/,
}

export interface PackSignals {
  /** the user's message for this turn */
  text?: string
  /** the document carries unresolved comment threads */
  hasComments?: boolean
  /** headers/footers have content */
  hasHeaderFooter?: boolean
  /** the conversation carries image attachments */
  hasImages?: boolean
  /** the conversation carries file attachments (any type) */
  hasAttachments?: boolean
  /** state signatures: a state-triggered guide is delivered only when its signature changes */
  stateSignatures?: Partial<Record<'comments' | 'hdrftr' | 'image', string>>
}

/**
 * Which stages this turn needs: core always, plus whatever the text or the
 * document state asks for, plus anything the model loaded earlier.
 */
export function packsFor(
  signals: PackSignals = {},
  state: PromptState = DEFAULT_PROMPT_STATE,
): Set<PromptPack> {
  const text = signals.text ?? state.turnText
  const packs = new Set<PromptPack>([
    'core',
    ...[...state.loaded].filter((pack) => packActive(pack, state)),
  ])
  for (const [pack, pattern] of Object.entries(PACK_KEYWORDS) as Array<
    [Exclude<PromptPack, 'core'>, RegExp]
  >) {
    if (pattern.test(text)) packs.add(pack)
  }
  if (signals.hasComments) packs.add('comments')
  if (signals.hasHeaderFooter) packs.add('hdrftr')
  if (signals.hasImages) packs.add('image')
  if (signals.hasAttachments) packs.add('attachments')
  if (signals.stateSignatures?.comments !== undefined) packs.add('comments')
  if (signals.stateSignatures?.hdrftr !== undefined) packs.add('hdrftr')
  if (signals.stateSignatures?.image !== undefined) packs.add('image')
  return packs
}

/**
 * Guides for the active stages that should be delivered in this turn context:
 * - a stage loaded via load_guide already carries its rules in the tool history;
 * - state-triggered stages are re-delivered only when their signature changes;
 * - keyword-triggered stages are delivered once per user turn.
 */
export function pendingCapabilityGuides(
  packs: ReadonlySet<PromptPack>,
  signals: Pick<PackSignals, 'stateSignatures'> = {},
  state: PromptState = DEFAULT_PROMPT_STATE,
): string {
  const blocks: string[] = []
  let opsCommonAdded = false
  const stateSignatures = signals.stateSignatures
  for (const pack of ALL_PACKS) {
    if (pack === 'core' || !packs.has(pack)) continue
    if (packActive(pack, state)) continue
    if (state.ephemeralGuides) {
      // Request-only context is discarded after the run, so an active guide is
      // delivered again whenever its capability is active in this turn.
      const body = (GUIDES[pack] ?? '').trim()
      if (!body) continue
      if (OPS_PACKS.has(pack)) {
        const text = opsCommonAdded ? body : joinSections(OPS_COMMON_GUIDE, body)
        opsCommonAdded = true
        blocks.push(`<capability-guide id="${pack}">\n${text}\n</capability-guide>`)
      } else {
        blocks.push(`<capability-guide id="${pack}">\n${body}\n</capability-guide>`)
      }
      continue
    }
    const stateKey = pack === 'comments' || pack === 'hdrftr' || pack === 'image' ? pack : null
    const stateSignature = stateKey ? stateSignatures?.[stateKey] : undefined
    if (stateSignature !== undefined) {
      if (state.deliveredState.get(pack) === stateSignature) continue
      state.deliveredState.set(pack, stateSignature)
    } else {
      if (state.deliveredSession.has(pack)) continue
      if (state.deliveredGuides.has(pack)) continue
    }
    state.deliveredGuides.add(pack)
    state.deliveredSession.add(pack)
    const body = (GUIDES[pack] ?? '').trim()
    if (!body) continue
    if (OPS_PACKS.has(pack)) {
      const text = opsCommonAdded ? body : joinSections(OPS_COMMON_GUIDE, body)
      opsCommonAdded = true
      blocks.push(`<capability-guide id="${pack}">\n${text}\n</capability-guide>`)
    } else {
      blocks.push(`<capability-guide id="${pack}">\n${body}\n</capability-guide>`)
    }
  }
  return blocks.join('\n\n')
}

/** One compact line listing stages whose full guides were loaded earlier this session. */
export function loadedStagesNote(state: PromptState = DEFAULT_PROMPT_STATE): string {
  const stages = ALL_PACKS.filter(
    (pack) => pack !== 'core' && (packActive(pack, state) || state.deliveredSession.has(pack)),
  )
  if (stages.length === 0) return ''
  return `<loaded-stages>${stages.join(', ')} (rules loaded earlier; call load_guide again if needed)</loaded-stages>`
}
