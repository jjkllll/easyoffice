import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { getPlan, savePlan } from '../src/main/plan-store'

let dirs: string[] = []
function tempUserData(): string {
  const dir = mkdtempSync(join(tmpdir(), 'easyoffice-plan-'))
  dirs.push(dir)
  return dir
}
afterEach(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
  dirs = []
})

describe('assistant plan persistence', () => {
  it('saves, reads and clears a plan per conversation', () => {
    const userData = tempUserData()
    expect(getPlan(userData, 'kb-ask')).toEqual([])
    const saved = savePlan(userData, 'kb-ask', [
      { content: 'Collect sources', status: 'completed' },
      { content: 'Draft outline', status: 'in_progress' },
      { content: 'Write report', status: 'pending' },
    ])
    expect(saved).toHaveLength(3)
    expect(getPlan(userData, 'kb-ask')).toEqual(saved)
    // other conversations are isolated
    expect(getPlan(userData, 'kb-ask-2')).toEqual([])
    expect(savePlan(userData, 'kb-ask', [])).toEqual([])
    expect(getPlan(userData, 'kb-ask')).toEqual([])
  })

  it('drops malformed plan items and caps the list', () => {
    const userData = tempUserData()
    savePlan(userData, 'chat', [
      { content: 'ok', status: 'pending' },
      { content: '', status: 'pending' },
      { content: 'bad status', status: 'unknown' },
      42,
    ])
    expect(getPlan(userData, 'chat')).toEqual([{ content: 'ok', status: 'pending' }])
    const many = Array.from({ length: 30 }, (_, i) => ({ content: `step ${i}`, status: 'pending' }))
    expect(savePlan(userData, 'chat', many)).toHaveLength(20)
  })
})