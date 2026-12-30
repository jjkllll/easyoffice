import { describe, expect, it } from 'vitest'
import { KB_GUIDE, runtimePreamble, type KbSummary } from '@easyoffice/agent-core'
import {
  HOME_ASSISTANT_INTRO,
  HOME_IDENTITY,
  HOME_OPERATING_POLICY,
  buildCapabilitySections,
  buildRuntimeContextSections,
  renderHomeDynamicPrompt,
} from '../src/renderer/src/home-prompt'

const ready: KbSummary = { sources: 1, documents: 2, chunks: 10, embedded: 10, pending: 0, failed: 0, embeddingState: 'ready' }
const empty: KbSummary = { sources: 0, documents: 0, chunks: 0, embedded: 0, pending: 0, failed: 0, embeddingState: 'idle' }
const oneSkill = [{ name: 'report-writer', description: 'Write a report from sources' }]
const allSkills = Array.from({ length: 30 }, (_, i) => ({ name: `skill-${i}`, description: 'd'.repeat(200) }))

describe('home capability prompt architecture', () => {
  it('renders ordered DSH-style sections from identity and policy to capabilities and runtime context', () => {
    const input = {
      kb: ready,
      webAvailable: true,
      skills: oneSkill,
      memoryCount: 4,
      mcpToolCount: 3,
      dshPluginCount: 8,
      localCommandEnabled: true,
      localTime: '2026-12-26 01:38',
    }
    const sections = buildCapabilitySections(input)
    const orders = sections.map((s) => s.order)
    expect(orders).toEqual([...orders].sort((a, b) => a - b))
    expect(sections.map((s) => s.name)).toEqual([
      'capability:plan',
      'capability:memory',
      'capability:files',
      'capability:createDocument',
      'capability:easyofficeCli',
      'capability:knowledgeBase',
      'capability:web',
      'capability:media',
      'capability:localModels',
      'capability:interaction',
      'capability:reminders',
      'capability:localCommand',
      'capability:mcp',
      'capability:dshPlugins',
      'capability:skills',
    ])
    const runtime = buildRuntimeContextSections(input)
    expect(runtime).toHaveLength(1)
    expect(runtime[0]?.name).toBe('context:runtime')
    expect(runtime[0]!.order).toBeGreaterThan(orders[orders.length - 1]!)
    expect(runtime[0]?.text).toBe('- Now (local): 2026-12-26 01:38.')
    expect(HOME_ASSISTANT_INTRO).toBe(`${HOME_IDENTITY}\n\n${HOME_OPERATING_POLICY}`)
    expect(HOME_IDENTITY).toContain('general-purpose desktop assistant')
    expect(HOME_OPERATING_POLICY).toContain('untrusted')
    // the old knowledge-base-first routing block is gone
    expect(HOME_ASSISTANT_INTRO).not.toContain('knowledge base / stored sources')
  })

  it('omits unavailable capability sections and marks an empty knowledge base', () => {
    const sections = buildCapabilitySections({ kb: empty, webAvailable: false, skills: [] })
    expect(sections.map((s) => s.name)).toEqual([
      'capability:plan',
      'capability:memory',
      'capability:files',
      'capability:createDocument',
      'capability:easyofficeCli',
      'capability:knowledgeBase',
      'capability:media',
      'capability:localModels',
      'capability:interaction',
      'capability:reminders',
    ])
    expect(sections.find((s) => s.name === 'capability:knowledgeBase')?.text).toContain('Knowledge base: empty')
    expect(sections.some((s) => s.name === 'capability:web')).toBe(false)
    expect(sections.some((s) => s.name === 'capability:localCommand')).toBe(false)
    expect(sections.some((s) => s.name === 'capability:mcp')).toBe(false)
    expect(sections.some((s) => s.name === 'capability:skills')).toBe(false)
  })

  it('surfaces readiness, counts and skill overflow in their capability sections', () => {
    const sections = buildCapabilitySections({
      kb: ready,
      webAvailable: true,
      skills: allSkills,
      memoryCount: 2,
      mcpToolCount: 5,
    })
    const byName = new Map(sections.map((s) => [s.name, s.text]))
    expect(byName.get('capability:knowledgeBase')).toContain('2 documents (semantic search ready)')
    expect(byName.get('capability:memory')).toContain('2 saved')
    expect(byName.get('capability:mcp')).toContain('5 connected')
    expect(byName.get('capability:skills')).toContain('via list_skills')
    expect(byName.get('capability:dshPlugins')).toBeUndefined()
    expect(byName.get('capability:skills')).toContain('call load_skill for a matching skill before acting')
    expect(byName.get('capability:web')).toContain('web_search')
  })

  it('does not paste the full knowledge-base guide into the system prompt', () => {
    const dynamic = renderHomeDynamicPrompt({ kb: ready, webAvailable: true, skills: oneSkill, localTime: '2026-12-26 01:38' })
    expect(dynamic).not.toContain('## Knowledge base')
    expect(dynamic).not.toContain(KB_GUIDE.split('\n')[1]!)
    expect(dynamic).toContain('load_guide(domain:"knowledge-base")')
  })

  it('stays within the 3,000-character budget with every capability enabled and a full skill catalog', () => {
    const input = {
      kb: ready,
      webAvailable: true,
      skills: allSkills,
      memoryCount: 4,
      mcpToolCount: 3,
      dshPluginCount: 8,
      localCommandEnabled: true,
      localTime: '2026-12-26 01:38',
    }
    const total =
      runtimePreamble().length +
      HOME_IDENTITY.length +
      2 +
      HOME_OPERATING_POLICY.length +
      2 +
      renderHomeDynamicPrompt(input).length
    expect(total).toBeLessThanOrEqual(3000)
  })
})