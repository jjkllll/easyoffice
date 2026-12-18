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
  | 'media'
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
  'media',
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
  media: 'pictures, charts and web search',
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
const STRUCTURE_OPS = new Set(['findReplace', 'deleteBlocks', 'moveBlocks', 'setList', 'clearList'])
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

function buildOpsGuides(): Record<
  'ops-format' | 'ops-structure' | 'ops-table' | 'ops-fields',
  string
> {
  const lines = OPS_GUIDE.split('\n')
  const iOps = lines.indexOf('Ops:')
  const iRecipes = lines.indexOf('Common recipes:')
  const iDiscipline = lines.indexOf('Discipline:')
  if (iOps < 0 || iRecipes < 0 || iDiscipline < 0) {
    // Defensive fallback: never drop the handbook if its layout ever changes.
    const full = OPS_GUIDE
    return {
      'ops-format': full,
      'ops-structure': full,
      'ops-table': full,
      'ops-fields': full,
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
    [
      header,
      'Ops in this stage:',
      '```',
      ...sigBy[pack],
      '```',
      'Common recipes:',
      ...recBy[pack],
      '',
      tail,
    ].join('\n')
  const format = [guide('ops-format'), legacy('Sizes, measurements and wording')]
    .filter(Boolean)
    .join('\n\n')
  return {
    'ops-format': format,
    'ops-structure': guide('ops-structure'),
    'ops-table': guide('ops-table'),
    'ops-fields': guide('ops-fields'),
  }
}

/** Old Tool usage bullets, assigned to the stage that owns them. */
function toolUsageBullets(): Record<
  'ops-format' | 'ops-structure' | 'ops-table' | 'ops-fields' | 'write' | 'media' | 'revisions',
  string[]
> {
  const out: Record<
    'ops-format' | 'ops-structure' | 'ops-table' | 'ops-fields' | 'write' | 'media' | 'revisions',
    string[]
  > = {
    'ops-format': [],
    'ops-structure': [],
    'ops-table': [],
    'ops-fields': [],
    write: [],
    media: [],
    revisions: [],
  }
  const section = legacy('Tool usage')
  for (const line of section.split('\n')) {
    if (!line.startsWith('- ')) continue
    if (/write_document|create_document/.test(line)) out.write.push(line)
    else if (/web_search|image_search|generate_image|Charts:|insert_chart/.test(line))
      out.media.push(line)
    else if (/Tracked deletions/.test(line)) out.revisions.push(line)
    else if (/Formatting, structure/.test(line)) out['ops-format'].push(line)
    else out['ops-structure'].push(line)
  }
  return out
}

const OPS = buildOpsGuides()
const BULLETS = toolUsageBullets()
const joinSections = (...parts: string[]): string => parts.filter(Boolean).join('\n\n').trim()

const CLI_GUIDE = `## Attached skills and the command line
The user may attach a skill to a message: its full text then appears at the top of that message inside <skill> tags. Follow its steps with the document tools you already have; quote its constraints rather than paraphrasing them, and prefer its steps over guessing. Never assume a skill the user did not attach.
- run_cli executes the bundled easyoffice command line (the same "easyoffice … --json" contract skills describe). Use it when an attached skill directs you to, or for batch work no single document call covers. It runs only this app's CLI — it is not a general shell — and long output is truncated.`

const LAYOUT_GUIDE = `## Layout and page setup guide
Use the dedicated layout tools, not apply_ops, for page furniture:
- set_page_setup: page size, margins, orientation, columns; insert_section_break for a new section.
- define_style/list_styles + applyStyle (or apply_style tool): document styles; never invent a styleId that is not in the catalog.
- set_watermark, insert_text_box, insert_picture: boxes and pictures are not editable document blocks — never target them by block index.
The current page setup/header/footer values are in the document context. Headers and footers use set_header_footer (load the hdrftr guide for details).`

const WRITE_GUIDE = joinSections(
  '# Writing and new-document guide',
  ...BULLETS.write,
  '- write_document streams long content from a plan + reference material; never paste long content into insert_content.',
  '- create_document is only for a separate new document the user asked for; do not insert that content into the current document. For docx, optional images (attachmentIndex) and charts (same shape as insert_chart) can be added after the content blocks.',
  '- Restricted HTML fragment rules (required when writing):',
  legacy('HTML fragment rules'),
)

const MEDIA_GUIDE = joinSections(
  '# Pictures, charts and web search guide',
  ...BULLETS.media,
  '- Image attachments (0-based indexes in the attachment list): insert_image with attachmentIndex puts the uploaded picture at the cursor; insert_picture also accepts attachmentIndex; crop_image crops a region (x,y,width,height as 0-1 fractions from the top-left) and inserts it — use it to keep a photo, chart, signature or screenshot area from a scanned page.',
  '- image_to_document turns an image attachment (scanned page, printed document or document screenshot) into an editable .docx through local OCR + layout analysis. target "new" (default) creates a new file in a tab; target "current" inserts the converted blocks into the open document (afterBlockIndex -1 = start; omit = after the cursor block). Photos/charts/graphics stay behind the text as a page underlay; OCR text is machine-read, so proofread it. crop_image can add a specific region as its own picture.',
)

const GUIDES: Record<PromptPack, string> = {
  core: '',
  'ops-format': joinSections(OPS['ops-format'], ...BULLETS['ops-format']),
  'ops-structure': joinSections(OPS['ops-structure'], ...BULLETS['ops-structure']),
  'ops-table': joinSections(OPS['ops-table'], ...BULLETS['ops-table']),
  'ops-fields': joinSections(OPS['ops-fields'], ...BULLETS['ops-fields']),
  html: legacy('HTML fragment rules'),
  write: WRITE_GUIDE,
  comments: legacy('Comments'),
  template: legacy('Template filling'),
  notes: legacy('Fields, footnotes & endnotes'),
  hdrftr: legacy('Headers & footers'),
  revisions: joinSections(legacy('Tracked revisions'), ...BULLETS.revisions),
  mindmap: legacy('Mind map'),
  media: MEDIA_GUIDE,
  layout: LAYOUT_GUIDE,
  macros: MACRO_GUIDE,
  kb: KB_GUIDE,
  attachments: ATTACHMENTS_GUIDE,
  cli: CLI_GUIDE,
}

/** The stage guide text (empty for core). */
export function guideFor(pack: PromptPack): string {
  return GUIDES[pack] ?? ''
}

/** Tools that belong to a pack; anything not listed is core. */
const TOOL_PACK: Record<string, PromptPack> = {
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
  web_search: 'media',
  image_search: 'media',
  analyze_media: 'media',
  insert_image: 'media',
  crop_image: 'media',
  image_to_document: 'media',
  generate_image: 'media',
  insert_chart: 'media',
  edit_chart: 'media',
  set_page_setup: 'layout',
  insert_section_break: 'layout',
  define_style: 'layout',
  list_styles: 'layout',
  set_watermark: 'layout',
  insert_text_box: 'layout',
  insert_picture: 'layout',
  generate_mindmap: 'mindmap',
}

export function packOfTool(name: string): PromptPack {
  return TOOL_PACK[name] ?? 'core'
}

/** Keep the tools whose pack is enabled (order preserved). */
export function toolsFor<T extends { name: string }>(
  tools: readonly T[],
  packs: ReadonlySet<PromptPack>,
): T[] {
  return tools.filter((tool) => packs.has(packOfTool(tool.name)))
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
    'Load capability stage guides this turn did not include. Returns the full rules for the stages; their tools are available from your next call. Call it whenever the request needs a stage whose guide is not in the context: ops-format, ops-structure, ops-table, ops-fields, html, write, media, comments, revisions, template, notes, hdrftr, mindmap, layout, macros, kb, attachments or cli.',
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

/**
 * Per-turn signals: module state because the agent loop reads skill.systemPrompt /
 * buildContext before each request and gives them no arguments; the panel writes
 * the user's text here right before it runs.
 */
let turnText = ''
const loaded = new Set<PromptPack>()
let deliveredGuides = new Set<PromptPack>()

export function setTurnText(text: string): void {
  turnText = text
  // A new user turn starts with a fresh context delivery (loaded stages stay sticky).
  deliveredGuides = new Set()
}

/** The model asked for a stage: it stays on for the session. */
export function loadPack(pack: PromptPack): void {
  loaded.add(pack)
  // load_capabilities returns the guide as its tool output; don't inject it twice.
  deliveredGuides.add(pack)
}

export function loadedPacks(): PromptPack[] {
  return [...loaded]
}

export function resetPacks(): void {
  loaded.clear()
  deliveredGuides = new Set()
  turnText = ''
}

/** Keywords per stage: cheap, deterministic, and only ever *add* a pack. */
const PACK_KEYWORDS: Record<Exclude<PromptPack, 'core'>, RegExp> = {
  comments: /评论|批注|留言|comment|feedback/i,
  revisions: /修订|修改痕迹|改动|revision|track changes|changed/i,
  notes: /脚注|尾注|题注|域|footnote|endnote|caption|\bfield\b/i,
  hdrftr: /页眉|页脚|header|footer/i,
  template: /模板|表单|占位|填空|template|form|placeholder/i,
  mindmap: /思维导图|导图|结构图|概览图|mind ?map|outline diagram/i,
  media:
    /图片|照片|插图|配图|图表|柱状|折线|饼图|搜索|搜一下|查一下|网上|联网|image|picture|photo|chart|search|illustration/i,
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
}

/**
 * Which stages this turn needs: core always, plus whatever the text or the
 * document state asks for, plus anything the model loaded earlier.
 */
export function packsFor(signals: PackSignals = {}): Set<PromptPack> {
  const text = signals.text ?? turnText
  const packs = new Set<PromptPack>(['core', ...loaded])
  for (const [pack, pattern] of Object.entries(PACK_KEYWORDS) as Array<
    [Exclude<PromptPack, 'core'>, RegExp]
  >) {
    if (pattern.test(text)) packs.add(pack)
  }
  if (signals.hasComments) packs.add('comments')
  if (signals.hasHeaderFooter) packs.add('hdrftr')
  return packs
}

/**
 * Guides for the active stages that have not been delivered yet this turn:
 * appended to the user-message context (never the system prompt), once each.
 */
export function pendingCapabilityGuides(packs: ReadonlySet<PromptPack>): string {
  const blocks: string[] = []
  for (const pack of ALL_PACKS) {
    if (pack === 'core' || !packs.has(pack) || deliveredGuides.has(pack)) continue
    deliveredGuides.add(pack)
    const text = guideFor(pack).trim()
    if (text) blocks.push(`<capability-guide id="${pack}">\n${text}\n</capability-guide>`)
  }
  return blocks.join('\n\n')
}
