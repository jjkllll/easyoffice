import { afterEach, describe, expect, it, vi } from 'vitest'

import { createMediaSkill } from '../src/renderer/ai/media-skill'
import type { AttachmentMeta } from '../src/shared/desktop-api'

function stubDesktopApi(api: Record<string, unknown>): void {
  vi.stubGlobal('window', { desktopApi: api })
}
afterEach(() => {
  vi.unstubAllGlobals()
})

function call(name: string, input: Record<string, unknown>) {
  return { id: 'call-1', name, input }
}

const audio: AttachmentMeta = {
  path: 'C:/tmp/meeting.m4a',
  name: 'meeting.m4a',
  ext: 'm4a',
  sizeBytes: 1024,
}

describe('media skill: analyze_media', () => {
  it('is hidden when no media provider is configured', () => {
    expect(createMediaSkill(() => [], () => false).tools).toEqual([])
    expect(createMediaSkill(() => [], () => true).tools.map((t) => t.name)).toEqual(['analyze_media'])
  })

  it('rejects empty requirements', async () => {
    stubDesktopApi({})
    const result = await createMediaSkill(() => [audio]).executeTool(call('analyze_media', {}))
    expect(result.isError).toBe(true)
  })

  it('resolves attachment indexes and returns the analysis', async () => {
    const analyzeMedia = vi.fn().mockResolvedValue({ text: 'minutes text' })
    stubDesktopApi({ analyzeMedia })
    const result = await createMediaSkill(() => [audio]).executeTool(
      call('analyze_media', { attachmentIndexes: [0], requirements: 'meeting minutes' }),
    )
    expect(analyzeMedia).toHaveBeenCalledWith({
      mediaUrls: ['C:/tmp/meeting.m4a'],
      requirements: 'meeting minutes',
    })
    expect(result.isError).toBeUndefined()
    expect(result.output).toContain('minutes text')
  })

  it('rejects an invalid attachment index', async () => {
    stubDesktopApi({})
    const result = await createMediaSkill(() => [audio]).executeTool(
      call('analyze_media', { attachmentIndexes: [3], requirements: 'x' }),
    )
    expect(result.isError).toBe(true)
  })

  it('propagates media provider errors', async () => {
    stubDesktopApi({ analyzeMedia: vi.fn().mockResolvedValue({ error: 'not logged in' }) })
    const result = await createMediaSkill(() => [audio]).executeTool(
      call('analyze_media', { mediaUrls: ['https://example.com/a.mp3'], requirements: 'x' }),
    )
    expect(result.isError).toBe(true)
    expect(result.output).toContain('not logged in')
  })
})