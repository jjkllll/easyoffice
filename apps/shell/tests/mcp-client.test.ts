import { describe, expect, it } from 'vitest'
import { formatMcpCallResult, normalizeMcpConfig } from '../src/main/mcp-client'
import { createMcpSkill } from '../src/renderer/src/mcp-skill'

describe('MCP config normalization', () => {
  it('accepts stdio and http servers and rejects unsafe shapes', () => {
    const ok = normalizeMcpConfig([
      { name: 'files', transport: 'stdio', command: 'node', args: ['server.js'], env: { KEY: 'v' } },
      { name: 'web', transport: 'http', url: 'https://example.com/mcp', headers: { Authorization: 'Bearer x' }, enabled: false },
    ])
    expect(ok.ok).toBe(true)
    if (!ok.ok) return
    expect(ok.servers).toHaveLength(2)
    expect(ok.servers[0]).toMatchObject({ name: 'files', transport: 'stdio', command: 'node', enabled: true })
    expect(ok.servers[1]).toMatchObject({ name: 'web', transport: 'http', enabled: false })
    expect(normalizeMcpConfig([{ name: 'bad name', transport: 'stdio', command: 'x' }]).ok).toBe(false)
    expect(normalizeMcpConfig([{ name: 'a', transport: 'stdio', command: '' }]).ok).toBe(false)
    expect(normalizeMcpConfig([{ name: 'a', transport: 'stdio', command: 'x', args: [1] }]).ok).toBe(false)
    expect(normalizeMcpConfig([{ name: 'a', transport: 'http', url: 'file:///etc/passwd' }]).ok).toBe(false)
    expect(normalizeMcpConfig([{ name: 'a', transport: 'http', url: 'not a url' }]).ok).toBe(false)
    expect(normalizeMcpConfig([{ name: 'a', transport: 'stdio', command: 'x' }, { name: 'A', transport: 'stdio', command: 'y' }]).ok).toBe(false)
  })
})

describe('MCP tool result formatting', () => {
  it('joins text blocks, keeps structured output and never exposes image bytes', () => {
    const result = formatMcpCallResult({
      content: [
        { type: 'text', text: 'first' },
        { type: 'image', data: 'A'.repeat(4000), mimeType: 'image/png' },
        { type: 'text', text: 'second' },
      ],
      structuredContent: { ok: true },
    })
    expect(result.ok).toBe(true)
    expect(result.output).toContain('first')
    expect(result.output).toContain('second')
    expect(result.output).toContain('{"ok":true}')
    expect(result.output).toContain('[MCP image image/png')
    expect(result.output).not.toContain('AAAAAAAA')
    expect(formatMcpCallResult({ content: [{ type: 'text', text: 'bad' }], isError: true }).ok).toBe(false)
    expect(formatMcpCallResult(null).ok).toBe(false)
  })
})

describe('MCP skill', () => {
  it('exposes only connected server tools and routes calls through deps', async () => {
    const tools = [{ name: 'mcp__web__search', server: 'web', description: 'search the web', inputSchema: { type: 'object', properties: { q: { type: 'string' } }, required: ['q'] } }]
    const callTool = async () => ({ ok: true, output: 'hits' })
    const skill = createMcpSkill({ tools: () => tools, callTool })
    expect(skill.tools.map((tool) => tool.name)).toEqual(['mcp__web__search'])
    expect(skill.tools[0]!.description).toBe('[MCP web] search the web')
    const ok = await skill.executeTool({ id: '1', name: 'mcp__web__search', input: { q: 'x' } })
    expect(ok.isError).toBeFalsy()
    expect(ok.output).toBe('hits')
    const unknown = await skill.executeTool({ id: '2', name: 'mcp__missing__tool', input: {} })
    expect(unknown.isError).toBe(true)
    const rejected = createMcpSkill({ tools: () => tools, callTool: async () => ({ ok: false, output: 'rejected by user', error: 'rejected' }) })
    const res = await rejected.executeTool({ id: '3', name: 'mcp__web__search', input: { q: 'x' } })
    expect(res.isError).toBe(true)
    expect(res.output).toContain('rejected')
  })
})