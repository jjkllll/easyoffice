import { describe, expect, it } from 'vitest'
import { AGENT_PROMPT_LINES, AGENT_SYSTEM_PROMPT } from '../src/renderer/ai/protocol'
import {
  ALL_PACKS,
  loadPack,
  packsFor,
  promptFor,
  resetPacks,
  setTurnText,
  splitPromptSections,
  toolsFor,
} from '../src/renderer/ai/prompt-packs'
import { AGENT_TOOLS } from '../src/renderer/ai/tools'

/**
 * Capability packs must be a *split*, not a rewrite: full has to reproduce the
 * shipped prompt byte for byte, and a core-only turn has to be materially smaller
 * or the whole exercise is pointless.
 */
describe('prompt packs', () => {
  it('every pack together is the shipped prompt, byte for byte', () => {
    expect(promptFor(new Set(ALL_PACKS))).toBe(AGENT_SYSTEM_PROMPT)
    expect(AGENT_SYSTEM_PROMPT).toBe(AGENT_PROMPT_LINES.join('\n'))
  })

  it('splits at the headings and every line stays accounted for', () => {
    const sections = splitPromptSections()
    const rejoined = sections.flatMap((section) => section.lines)
    expect(rejoined).toEqual([...AGENT_PROMPT_LINES])
    // a heading that nobody maps stays in core: nothing can silently disappear
    expect(sections.every((section) => section.pack !== undefined)).toBe(true)
  })

  it('a core-only turn drops the gated sections', () => {
    const core = promptFor(new Set(['core']))
    expect(core).toContain('# Tool usage')
    expect(core).toContain('# apply_ops guide')
    expect(core).not.toContain('# Comments')
    expect(core).not.toContain('# Mind map')
    expect(core).not.toContain('# Tracked revisions')
    expect(core).not.toContain('# Template filling')
    expect(core).not.toContain('# Headers & footers')
    expect(core.length).toBeLessThan(AGENT_SYSTEM_PROMPT.length * 0.85)
  })

  it('keeps the gated tool families out of a core-only turn', () => {
    const core = toolsFor(AGENT_TOOLS, new Set(['core']))
    const names = core.map((tool) => tool.name)
    expect(names).toContain('apply_ops')
    expect(names).toContain('insert_content')
    expect(names).not.toContain('add_comment')
    expect(names).not.toContain('accept_changes')
    expect(names).not.toContain('set_header_footer')
    expect(names).not.toContain('insert_footnote')
    // what matters is the schema payload, not the tool count
    const bytes = (list: readonly { name: string; description?: string; inputSchema?: unknown }[]) =>
      list.reduce(
        (n, tool) => n + JSON.stringify({ d: tool.description, s: tool.inputSchema }).length,
        0,
      )
    const saved = 1 - bytes(core) / bytes(AGENT_TOOLS)
    // eslint-disable-next-line no-console -- the numbers are the point of the test
    console.log(
      `CORE-TOOLS ${core.length}/${AGENT_TOOLS.length} schema bytes saved ${(saved * 100).toFixed(0)}%`,
    )
    // the plan's target: the core turn is core editing only
    expect(core.length).toBeLessThanOrEqual(12)
    expect(saved).toBeGreaterThan(0.6)
  })
})

describe('pack signals', () => {
  it('adds a pack from the words of the request', () => {
    resetPacks()
    setTurnText('把这几条批注处理一下')
    expect([...packsFor()]).toContain('comments')
    setTurnText('删掉页脚的页码')
    expect([...packsFor()]).toContain('hdrftr')
    setTurnText('把这一段改成小三号字')
    expect([...packsFor()]).toEqual(['core'])
  })

  it('adds a pack from the document state', () => {
    resetPacks()
    setTurnText('总结一下')
    expect([...packsFor({ hasComments: true })]).toContain('comments')
    expect([...packsFor({ hasHeaderFooter: true })]).toContain('hdrftr')
  })

  it('a loaded pack stays for the session', () => {
    resetPacks()
    setTurnText('随便改个字')
    expect([...packsFor()]).toEqual(['core'])
    loadPack('revisions')
    expect([...packsFor()]).toContain('revisions')
    resetPacks()
    expect([...packsFor()]).toEqual(['core'])
  })
})
