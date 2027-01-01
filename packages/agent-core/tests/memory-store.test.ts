import { describe, expect, it } from 'vitest'
import { createRequestMetrics, createTaskMemory } from '../src'
import type { AgentRequestMetrics } from '../src'

function storage() {
  const data = new Map<string, string>()
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value) },
    removeItem: (key: string) => { data.delete(key) },
    keys: () => [...data.keys()],
  }
}

describe('shared task memory and request metrics', () => {
  it('keeps memory per app/scope and clears both receipts and latest state', () => {
    const store = storage()
    const docs = createTaskMemory('docs')
    const pdf = createTaskMemory('pdf')
    const state = { goal: '整理试卷', status: 'completed' as const, lastReply: '完成', actions: ['x'], failedActions: 0, turns: 1, updatedAt: 100 }
    docs.rememberTaskState(store, 'exam.docx', state)
    expect(docs.loadTaskMemory(store, 'exam.docx')).toHaveLength(1)
    expect(pdf.loadTaskMemory(store, 'exam.docx')).toEqual([])
    expect(store.keys().some((key) => key.startsWith('easyoffice.docs.taskMemory.v1:'))).toBe(true)
    expect(store.keys().some((key) => key.startsWith('easyoffice.pdf.taskMemory.v1:'))).toBe(false)
    docs.clearStoredTaskMemory(store, 'exam.docx')
    expect(store.keys().filter((key) => key.startsWith('easyoffice.docs.'))).toEqual([])
  })

  it('records, reads and clears request metrics for one file', () => {
    const store = storage()
    const metrics = createRequestMetrics('pdf')
    const sample: AgentRequestMetrics = {
      systemChars: 10, systemTokens: 2, toolCount: 0, toolSchemaChars: 0, toolSchemaTokens: 0,
      historyMessages: 1, historyTokens: 3, imageCount: 0, ephemeralContextChars: 4, requestTokensEstimate: 9,
    }
    metrics.record(store, 'a.pdf', sample, 100)
    metrics.record(store, 'b.pdf', sample, 200)
    expect(metrics.read(store, 'a.pdf')).toHaveLength(1)
    metrics.clear(store, 'a.pdf')
    expect(metrics.read(store, 'a.pdf')).toEqual([])
    expect(metrics.read(store, 'b.pdf')).toHaveLength(1)
  })
})
