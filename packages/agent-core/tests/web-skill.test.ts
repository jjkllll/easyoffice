import { describe, expect, it, vi } from 'vitest'
import { createWebSkill } from '../src/web-skill'

describe('web skill', () => {
  it('formats search hits and handles service errors', async () => {
    const search = vi.fn(async () => ({ results: [{ title: 'Example', url: 'https://example.com/a', snippet: 'A page' }], method: 'duckduckgo' }))
    const skill = createWebSkill({ search, fetch: async () => ({ ok: false }) })
    const res = await skill.executeTool({ id: '1', name: 'web_search', input: { query: 'example' } })
    expect(res.isError).toBeFalsy()
    expect(res.output).toContain('1. Example')
    expect(res.output).toContain('https://example.com/a')
    expect(res.output).toContain('A page')
    const failed = createWebSkill({ search: async () => ({ results: [], method: 'error', error: 'offline' }), fetch: async () => ({ ok: false }) })
    const err = await failed.executeTool({ id: '2', name: 'web_search', input: { query: 'x' } })
    expect(err.isError).toBe(true)
    expect(err.output).toContain('offline')
  })

  it('fetches pages and caps maxChars input', async () => {
    const fetchPage = vi.fn(async (_url: string, maxChars: number) => ({ ok: true, url: 'https://example.com', status: 200, contentType: 'text/html', text: 'page text', truncated: maxChars < 100 }))
    const skill = createWebSkill({ search: async () => ({ results: [] }), fetch: fetchPage })
    const res = await skill.executeTool({ id: '1', name: 'web_fetch', input: { url: 'https://example.com', maxChars: 999999 } })
    expect(fetchPage).toHaveBeenCalledWith('https://example.com', 20_000)
    expect(res.output).toContain('URL: https://example.com')
    expect(res.output).toContain('page text')
    const targeted = await skill.executeTool({ id: '4', name: 'web_fetch', input: { url: 'https://example.com/image.png', requirements: 'read the chart' } })
    expect(fetchPage).toHaveBeenLastCalledWith('https://example.com/image.png', 12_000, 'read the chart')
    expect(targeted.isError).toBeFalsy()
    const empty = await skill.executeTool({ id: '2', name: 'web_fetch', input: { url: '' } })
    expect(empty.isError).toBe(true)
    const bad = createWebSkill({ search: async () => ({ results: [] }), fetch: async () => ({ ok: false, error: 'blocked' }) })
    const err = await bad.executeTool({ id: '3', name: 'web_fetch', input: { url: 'http://127.0.0.1' } })
    expect(err.isError).toBe(true)
    expect(err.output).toContain('blocked')
  })
})