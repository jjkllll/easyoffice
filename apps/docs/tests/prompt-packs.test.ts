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
  guideForMany,
  loadPack,
  loadedStagesNote,
  getTurnText,
  pendingCapabilityGuides,
  packsFor,
  resetPacks,
  setTurnText,
  setEphemeralGuides,
  setPackTtl,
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
  })

  it('adds the decide line only while the local decision model is enabled', () => {
    const disabled = createDocsSkill(() => ({}) as never, () => ({ bullet: null, ordered: null }))
    const enabled = createDocsSkill(
      () => ({}) as never,
      () => ({ bullet: null, ordered: null }),
      undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
      () => true,
    )
    expect(disabled.systemPrompt).not.toContain('decide(intent=')
    expect(enabled.systemPrompt).toContain('decide(intent=')
    expect(enabled.systemPrompt.length).toBeGreaterThan(disabled.systemPrompt.length)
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
    expect(guideFor('search')).toContain('web_search')
    expect(guideFor('image')).toContain('generate_image')
    expect(guideFor('chart')).toContain('chart')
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
  it('delivers a keyword-triggered stage guide once per session and keeps a reminder', () => {
    resetPacks()
    setTurnText('把这几条批注处理一下')
    const packs = packsFor()
    expect(packs).toContain('comments')
    const first = pendingCapabilityGuides(packs)
    expect(first).toContain('capability-guide id="comments"')
    expect(pendingCapabilityGuides(packs)).toBe('')
    setTurnText('把这几条批注处理一下')
    expect(pendingCapabilityGuides(packsFor())).toBe('')
    expect(loadedStagesNote()).toContain('comments')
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

  it('a loaded guide is not re-injected every turn, but remains visible as a reminder', () => {
    resetPacks()
    setTurnText('随便改个字')
    loadPack('ops-table')
    expect([...packsFor()]).toContain('ops-table')
    expect(pendingCapabilityGuides(packsFor())).toBe('')
    setTurnText('再改一下字体')
    expect(pendingCapabilityGuides(packsFor())).toBe('')
    expect(loadedStagesNote()).toContain('ops-table')
    resetPacks()
  })

  it('delivers a state guide only when its state signature changes', () => {
    resetPacks()
    setTurnText('总结一下')
    const signals = { hasComments: true, stateSignatures: { comments: 'v1' } }
    const first = pendingCapabilityGuides(packsFor(signals), signals)
    expect(first).toContain('capability-guide id="comments"')
    setTurnText('再总结一下')
    expect(pendingCapabilityGuides(packsFor(signals), signals)).toBe('')
    expect(loadedStagesNote()).toContain('comments')
    const changed = { hasComments: true, stateSignatures: { comments: 'v2' } }
    expect(pendingCapabilityGuides(packsFor(changed), changed)).toContain(
      'capability-guide id="comments"',
    )
    resetPacks()
  })

  it('splits media keywords and keeps template/layout separate', () => {
    resetPacks()
    setTurnText('搜索一下资料')
    const search = packsFor()
    expect(search.has('search')).toBe(true)
    expect(search.has('image')).toBe(false)
    setTurnText('插入一张图片')
    const image = packsFor()
    expect(image.has('image')).toBe(true)
    expect(image.has('search')).toBe(false)
    setTurnText('做一个柱状图')
    const chart = packsFor()
    expect(chart.has('chart')).toBe(true)
    setTurnText('调整段落样式')
    const style = packsFor()
    expect(style.has('layout')).toBe(true)
    expect(style.has('template')).toBe(false)
    setTurnText('换成商务报告风格')
    expect(packsFor().has('template')).toBe(true)
    resetPacks()
  })

  it('keeps insert_picture visible from either layout or image; dedupes ops common', () => {
    expect(toolsFor(AGENT_TOOLS, new Set(['layout'])).map((t) => t.name)).toContain('insert_picture')
    expect(toolsFor(AGENT_TOOLS, new Set(['image'])).map((t) => t.name)).toContain('insert_picture')
    const combined = guideForMany(['ops-format', 'ops-table'])
    expect(combined.match(/Target \(all conditions/g)?.length).toBe(1)
    expect(combined).toContain('setFont')
    expect(combined).toContain('insertTableRow')
  })

  it('re-sends an active guide each turn when context delivery is ephemeral', () => {
    resetPacks()
    setEphemeralGuides(true)
    try {
      setTurnText('插入一张图片')
      expect(pendingCapabilityGuides(packsFor())).toContain('capability-guide id="image"')
      setTurnText('插入一张图片')
      expect(pendingCapabilityGuides(packsFor())).toContain('capability-guide id="image"')
      expect(getTurnText()).toBe('插入一张图片')
    } finally {
      setEphemeralGuides(false)
      resetPacks()
    }
  })

  it('expires loaded pack tools after the configured number of turns', () => {
    resetPacks()
    setPackTtl(2)
    try {
      setTurnText('first')
      loadPack('ops-table')
      expect(packsFor().has('ops-table')).toBe(true)
      setTurnText('second')
      expect(packsFor().has('ops-table')).toBe(true)
      setTurnText('third')
      expect(packsFor().has('ops-table')).toBe(true)
      setTurnText('fourth')
      expect(packsFor().has('ops-table')).toBe(false)
    } finally {
      setPackTtl(0)
      resetPacks()
    }
  })
})
