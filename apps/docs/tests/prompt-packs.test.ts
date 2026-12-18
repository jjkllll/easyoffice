import { describe, expect, it } from 'vitest'
import {
  AGENT_PROMPT_LINES,
  AGENT_SYSTEM_PROMPT,
  LEGACY_PROMPT_LINES,
  OPS_GUIDE,
} from '../src/renderer/ai/protocol'
import {
  ALL_PACKS,
  guideFor,
  loadPack,
  pendingCapabilityGuides,
  packsFor,
  resetPacks,
  setTurnText,
  toolsFor,
} from '../src/renderer/ai/prompt-packs'
import { AGENT_TOOLS } from '../src/renderer/ai/tools'
import { opNames, opSignatures } from '../src/renderer/ai/ops'
import { createDocsSkill } from '../src/renderer/ai/docs-skill'
import { aiLangDirective } from '../src/renderer/i18n/locale'
import { runtimePreamble } from '@easyoffice/agent-core'

describe('prompt packs', () => {
  it('the always-on prompt is the compact core, under the 3k Word budget', () => {
    expect(AGENT_SYSTEM_PROMPT).toBe(AGENT_PROMPT_LINES.join('\n'))
    expect(AGENT_SYSTEM_PROMPT.length).toBeLessThanOrEqual(2800)
    expect(AGENT_SYSTEM_PROMPT).toContain('docnav://block/N')
    expect(AGENT_SYSTEM_PROMPT).toContain('load_guide')
    expect(AGENT_SYSTEM_PROMPT).toContain('decide(intent=')
  })

  it('the assembled Docs system prompt (runtime + language suffix) stays <=3,000', () => {
    const skill = createDocsSkill(
      () => ({}) as never,
      () => ({ bullet: null, ordered: null }),
    )
    const total = (runtimePreamble() + skill.systemPrompt + aiLangDirective()).length
    // eslint-disable-next-line no-console -- the number is the point
    console.log('DOCS-SYSTEM-CHARS', total, 'core', skill.systemPrompt.length)
    expect(total).toBeLessThanOrEqual(3000)
  })

  it('keeps the long handbooks out of the core prompt', () => {
    const core = AGENT_SYSTEM_PROMPT
    expect(core).not.toContain('{ op: "setFont"')
    expect(core).not.toContain('# Template filling')
    expect(core).not.toContain('## Attachments')
    expect(core).not.toContain('# apply_ops guide')
    expect(core).not.toContain('## Knowledge base')
  })

  it('moves every legacy tool bullet and apply_ops recipe into a stage guide (no rule dropped)', () => {
    const guideText = ALL_PACKS.map((pack) => guideFor(pack)).join('\n')
    const legacy = LEGACY_PROMPT_LINES.join('\n')
    const toolSection = legacy.slice(
      legacy.indexOf('# Tool usage'),
      legacy.indexOf('# Sizes, measurements and wording'),
    )
    for (const line of toolSection.split('\n')) {
      if (line.startsWith('- ')) expect(guideText, line.slice(0, 60)).toContain(line)
    }
    const recipes = OPS_GUIDE.slice(OPS_GUIDE.indexOf('Common recipes:') + 'Common recipes:'.length)
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.startsWith('- '))
    for (const line of new Set(recipes)) {
      expect(guideText, line.slice(0, 60)).toContain(line)
    }
  })

  it('every stage has a guide and together they retain every old rule anchor', () => {
    for (const pack of ALL_PACKS) {
      if (pack === 'core') continue
      expect(guideFor(pack).trim(), pack).not.toBe('')
    }
    const ops = ['ops-format', 'ops-structure', 'ops-table', 'ops-fields']
      .map((pack) => guideFor(pack as never))
      .join('\n')
    for (const name of opNames()) expect(ops).toContain(`{ op: "${name}"`)
    for (const sig of opSignatures()) expect(ops).toContain(sig)
    expect(ops).not.toContain('apply_commands')
    expect(guideFor('html')).toContain('restricted HTML fragment')
    expect(guideFor('comments')).toContain('reply_comment')
    expect(guideFor('template')).toContain('never invent facts to fill a field')
    expect(guideFor('notes')).toContain('insert_footnote')
    expect(guideFor('hdrftr')).toContain('set_header_footer')
    expect(guideFor('revisions')).toContain('read_revisions')
    expect(guideFor('mindmap')).toContain('generate_mindmap')
    expect(guideFor('media')).toContain('web_search')
    expect(guideFor('media')).toContain('generate_image')
    expect(guideFor('write')).toContain('write_document')
    expect(guideFor('write')).toContain('create_document')
    expect(guideFor('layout')).toContain('set_page_setup')
    expect(guideFor('macros')).toContain('create_macro')
    expect(guideFor('kb')).toContain('search_knowledge_base')
    expect(guideFor('attachments')).toContain('read_attachment')
    expect(guideFor('cli')).toContain('run_cli')
    expect(guideFor('cli')).toContain('Never assume a skill')
    expect(guideFor('ops-format')).toContain('字号')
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
    const bytes = (
      list: readonly { name: string; description?: string; inputSchema?: unknown }[],
    ) =>
      list.reduce(
        (n, tool) => n + JSON.stringify({ d: tool.description, s: tool.inputSchema }).length,
        0,
      )
    const saved = 1 - bytes(core) / bytes(AGENT_TOOLS)
    // eslint-disable-next-line no-console -- the numbers are the point of the test
    console.log(
      `CORE-TOOLS ${core.length}/${AGENT_TOOLS.length} schema bytes saved ${(saved * 100).toFixed(0)}%`,
    )
    expect(core.length).toBeLessThanOrEqual(12)
    expect(saved).toBeGreaterThan(0.6)
  })

  it('load_guide returns the stage guide and keeps it sticky', async () => {
    resetPacks()
    const skill = createDocsSkill(
      () => ({}) as never,
      () => ({ bullet: null, ordered: null }),
    )
    const record = { id: '1', name: 'load_guide', input: { guides: ['ops-table'] } }
    const table = await skill.executeTool(record)
    expect(table.isError).toBeFalsy()
    expect(table.output).toContain('insertTableRow')
    expect(table.output).toContain('setTableCellFormat')
    const format = await skill.executeTool({
      id: '2',
      name: 'load_guide',
      input: { guides: ['ops-format'] },
    })
    expect(format.output).toContain('setFont')
    const bad = await skill.executeTool({
      id: '3',
      name: 'load_guide',
      input: { guides: ['nope'] },
    })
    expect(bad.isError).toBe(true)
    expect(bad.output).toContain('unknown stage')
    const legacy = await skill.executeTool({
      id: '4',
      name: 'load_capabilities',
      input: { pack: 'ops-format' },
    })
    expect(legacy.isError).toBeFalsy()
    expect(legacy.output).toContain('setFont')
    expect([...packsFor()]).toEqual(expect.arrayContaining(['ops-table', 'ops-format']))
    resetPacks()
  })
})

describe('pack signals', () => {
  it('delivers a stage guide once per user turn in context, never system', () => {
    resetPacks()
    setTurnText('把这几条批注处理一下')
    const packs = packsFor()
    expect(packs).toContain('comments')
    const first = pendingCapabilityGuides(packs)
    expect(first).toContain('capability-guide id="comments"')
    expect(pendingCapabilityGuides(packs)).toBe('')
    setTurnText('把这几条批注处理一下')
    expect(pendingCapabilityGuides(packsFor())).toContain('capability-guide id="comments"')
    resetPacks()
  })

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
