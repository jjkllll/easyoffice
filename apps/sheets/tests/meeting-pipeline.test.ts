import { describe, expect, it, vi } from 'vitest'
import {
  buildActionRows,
  renderMinutesHtml,
  runMeetingExtraction,
  splitTranscriptForLlm,
  ACTION_HEADERS,
} from '../src/renderer/ai/meeting-pipeline'
import { defaultAiSettings } from '@easyoffice/ai-provider'

const settings = defaultAiSettings()

function note(over: Partial<Record<string, unknown>> = {}) {
  return JSON.stringify({
    title: '', date: '', attendees: [], topics: [], decisions: [], actionItems: [], uncertainties: [],
    ...over,
  })
}

describe('meeting pipeline', () => {
  it('splits transcript on lines without exceeding the chunk size', () => {
    const lines = Array.from({ length: 10 }, (_, i) => `line ${i} ${'x'.repeat(30)}`)
    const chunks = splitTranscriptForLlm(lines.join('\n'), 80)
    expect(chunks.length).toBeGreaterThan(1)
    for (const chunk of chunks) expect(chunk.length).toBeLessThanOrEqual(80)
    expect(chunks.join('\n')).toContain('line 9')
  })

  it('hard-splits a single oversized line', () => {
    const chunks = splitTranscriptForLlm('a'.repeat(25), 10)
    expect(chunks.every((c) => c.length <= 10)).toBe(true)
    expect(chunks.join('')).toBe('a'.repeat(25))
  })

  it('extracts chunks in parallel, merges duplicates and reports progress', async () => {
    const transcript = ['[00:00–01:00] first topic', '[01:00–02:00] second topic'].join('\n')
    let calls = 0
    const callChat = vi.fn(async ({ user }: { user: string }) => {
      calls++
      const first = user.includes('first topic')
      return {
        ok: true,
        content: note(first
          ? { title: 'Meeting', speakers: ['张三'], topics: ['Budget'], decisions: ['Approve budget'], actionItems: [{ task: 'Send report', owner: 'Alice', speaker: '张三', source: 'send report' }], uncertainties: [] }
          : { speakers: ['李四'], topics: ['Budget', 'Hiring'], actionItems: [{ task: 'Send report', owner: 'Alice', speaker: '张三', source: 'send report' }, { task: 'Hire one', owner: '', due: '', priority: 'High', speaker: '李四', source: 'hire one' }], uncertainties: ['date missing'] }),
      }
    })
    const progress: Array<{ completed: number; total: number }> = []
    const result = await runMeetingExtraction(transcript, {
      settings,
      callChat: callChat as never,
      maxChars: 30,
      title: '会议纪要',
      onProgress: (p) => progress.push({ completed: p.completed, total: p.total }),
    })
    expect(calls).toBe(2)
    expect(progress.at(-1)).toEqual({ completed: 2, total: 2 })
    expect(result.ok).toBe(true)
    if (!result.ok) throw new Error('expected ok')
    expect(result.minutes.title).toBe('Meeting')
    expect(result.minutes.topics).toEqual(['Budget', 'Hiring'])
    expect(result.minutes.decisions).toEqual(['Approve budget'])
    expect(result.minutes.speakers).toEqual(['张三', '李四'])
    expect(result.minutes.actionItems).toHaveLength(2)
    expect(result.minutes.actionItems[0]!.speaker).toBe('张三')
    expect(result.minutes.uncertainties).toEqual(['date missing'])
  })

  it('retries a chunk once when the model returns non-JSON', async () => {
    const callChat = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, content: 'not json at all' })
      .mockResolvedValueOnce({ ok: true, content: note({ topics: ['Topic'] }) })
    const result = await runMeetingExtraction('one transcript', { settings, callChat })
    expect(callChat).toHaveBeenCalledTimes(2)
    expect(result.ok).toBe(true)
    if (result.ok) expect(result.minutes.topics).toEqual(['Topic'])
  })

  it('renders the action rows and escaping HTML', () => {
    const rows = buildActionRows({
      title: 'Minutes', date: '', attendees: [], speakers: [], topics: [], decisions: [], uncertainties: [],
      actionItems: [{ task: 'Check <A&B>', owner: '', due: '', priority: '', speaker: '', source: 'quote' }],
    })
    expect(rows[0]).toEqual([...ACTION_HEADERS])
    expect(rows[0]).toContain('讲话人')
    expect(rows[1]![1]).toBe('Check <A&B>')
    expect(rows[1]![5]).toBe('TBD')
    const html = renderMinutesHtml({
      title: 'Minutes', date: '', attendees: [], speakers: [], topics: ['x'], decisions: [], uncertainties: [],
      actionItems: [{ task: 'Check <A&B>', owner: 'Bob', due: '', priority: '', speaker: 'Bob', source: 'quote' }],
    })
    expect(html).toContain('&lt;A&amp;B&gt;')
    expect(html).toContain('<table>')
  })
})