/**
 * Capability packs: the docs agent used to send one flat prompt and one flat tool
 * list on every request (22.9k + 26.7k characters), which does not fit a 16k local
 * window. Each prompt section and each tool is tagged with the pack it belongs to,
 * and a turn sends core + the packs its signals ask for.
 *
 * The prompt text is NOT rewritten: a pack only decides which verbatim sections go
 * out. Full (every pack, original order) is byte-identical to
 * AGENT_SYSTEM_PROMPT — a test asserts it.
 */
import { AGENT_PROMPT_LINES } from './protocol'

export type PromptPack =
  | 'core'
  | 'comments'
  | 'revisions'
  | 'notes'
  | 'hdrftr'
  | 'template'
  | 'mindmap'
  | 'media'
  | 'layout'

/** Every pack, in the order the prompt lists them. */
export const ALL_PACKS: readonly PromptPack[] = [
  'core',
  'comments',
  'template',
  'notes',
  'hdrftr',
  'revisions',
  'mindmap',
  'media',
  'layout',
]

/**
 * Prompt sections, by the heading the prompt uses after '# '. A section belongs
 * to exactly one pack; an unknown heading stays in core so a future section can
 * never be dropped by accident.
 */
const SECTION_PACK: Record<string, PromptPack> = {
  'Intent resolution': 'core',
  'Tool usage': 'core',
  'Sizes, measurements and wording': 'core',
  Comments: 'comments',
  'Template filling': 'template',
  'Fields, footnotes & endnotes': 'notes',
  'Headers & footers': 'hdrftr',
  'Answer citations': 'core',
  'Tracked revisions': 'revisions',
  'Mind map': 'mindmap',
  'HTML fragment rules': 'core',
  'apply_ops guide': 'core',
}

/** One run of prompt lines: the heading it starts with and the pack it serves. */
interface PromptSection {
  pack: PromptPack
  lines: readonly string[]
}

/**
 * Split the prompt at its '# ' headings. A section keeps the blank line that
 * separates it from the next one, so joining any subset reproduces the same
 * spacing the full prompt has.
 */
export function splitPromptSections(
  lines: readonly string[] = AGENT_PROMPT_LINES,
): PromptSection[] {
  const sections: PromptSection[] = []
  let current: string[] = []
  let pack: PromptPack = 'core'
  for (const line of lines) {
    const heading = /^# (.+)$/.exec(line)
    if (heading) {
      if (current.length > 0) sections.push({ pack, lines: current })
      pack = SECTION_PACK[heading[1]!] ?? 'core'
      current = [line]
      continue
    }
    current.push(line)
  }
  if (current.length > 0) sections.push({ pack, lines: current })
  return sections
}

/** The prompt for one turn: the chosen packs' sections, in their original order. */
export function promptFor(
  packs: ReadonlySet<PromptPack>,
  lines: readonly string[] = AGENT_PROMPT_LINES,
): string {
  const kept = splitPromptSections(lines).filter((section) => packs.has(section.pack))
  return kept.flatMap((section) => section.lines).join('\n')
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
  // pictures, charts and the web: only when the request is about them
  web_search: 'media',
  image_search: 'media',
  analyze_media: 'media',
  insert_image: 'media',
  generate_image: 'media',
  insert_chart: 'media',
  edit_chart: 'media',
  // page furniture and the style catalogue
  set_page_setup: 'layout',
  insert_section_break: 'layout',
  define_style: 'layout',
  list_styles: 'layout',
  set_watermark: 'layout',
  insert_text_box: 'layout',
  insert_picture: 'layout',
  // the mind map tool follows its prompt section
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

export const PACK_LABELS: Record<PromptPack, string> = {
  core: 'core editing',
  comments: 'comments',
  revisions: 'tracked revisions',
  notes: 'footnotes, endnotes and fields',
  hdrftr: 'headers and footers',
  template: 'template filling',
  mindmap: 'mind map',
  media: 'pictures, charts and web search',
  layout: 'page setup, styles, text boxes and watermarks',
}

/**
 * The escape hatch: the model can ask for a pack mid-run, so a wrong signal costs
 * one turn instead of a missing capability. Loading is sticky for the session, and
 * the pack joins the prompt tail so the stable prefix stays cached.
 */
export const LOAD_CAPABILITIES_TOOL = {
  name: 'load_capabilities',
  description:
    'Load a capability this turn did not include (its rules and tools appear on your next model call). Call it when the request needs comments, tracked revisions, footnotes/fields, headers and footers, template filling or a mind map and you do not see those tools yet.',
  inputSchema: {
    type: 'object',
    properties: {
      pack: {
        type: 'string',
        enum: ALL_PACKS.filter((pack) => pack !== 'core'),
        description: 'which capability to load',
      },
    },
    required: ['pack'],
  },
} as const

/**
 * Per-turn signals, module state because the agent loop reads `skill.systemPrompt`
 * before each request and gives it no arguments: the panel writes the user's text
 * here right before it runs, exactly like the editor accessors it already uses.
 */
let turnText = ''
const loaded = new Set<PromptPack>()

export function setTurnText(text: string): void {
  turnText = text
}

/** The model asked for a pack: it stays on for the rest of the session. */
export function loadPack(pack: PromptPack): void {
  loaded.add(pack)
}

export function loadedPacks(): PromptPack[] {
  return [...loaded]
}

export function resetPacks(): void {
  loaded.clear()
  turnText = ''
}

/** Keywords per pack: cheap, deterministic, and only ever *add* a pack. */
const PACK_KEYWORDS: Record<Exclude<PromptPack, 'core'>, RegExp> = {
  comments: /评论|批注|留言|comment|feedback/i,
  revisions: /修订|修改痕迹|改动|revision|track changes|changed/i,
  notes: /脚注|尾注|题注|域|footnote|endnote|caption|\bfield\b/i,
  hdrftr: /页眉|页脚|header|footer/i,
  template: /模板|表单|占位|填空|template|form|placeholder/i,
  mindmap: /思维导图|导图|结构图|概览图|mind ?map|outline diagram/i,
  media:
    /图片|照片|插图|配图|图表|柱状|折线|饼图|搜索|搜一下|查一下|网上|联网|image|picture|photo|chart|search|illustration/i,
  layout: /页面|纸张|页边距|横向|纵向|分节|分栏|水印|文本框|样式|\bA4\b|\bA3\b|margin|page size|style|watermark|text box|section break/i,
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
 * Which packs this turn needs: core always, plus whatever the text or the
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
