import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { forgetMemory, listMemories, memoryFilePath, rememberMemory, searchMemories, updateMemory } from '../src/main/memory-store'

let dirs: string[] = []
function tempStore(): string {
  const dir = mkdtempSync(join(tmpdir(), 'easyoffice-memory-'))
  dirs.push(dir)
  return memoryFilePath(dir)
}
afterEach(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
  dirs = []
})

describe('assistant long-term memory store', () => {
  it('adds, updates, searches and deletes entries', () => {
    const path = tempStore()
    const added = rememberMemory(path, 'Prefers concise Chinese answers')
    expect(added.ok).toBe(true)
    expect(added.entry?.id).toBeTruthy()
    // duplicate content is idempotent
    expect(rememberMemory(path, 'Prefers concise Chinese answers').entry?.id).toBe(added.entry?.id)
    expect(rememberMemory(path, 'Uses .docx for reports').ok).toBe(true)
    expect(listMemories(path)).toHaveLength(2)
    // CJK bigram matching works without spaces
    rememberMemory(path, '用户喜欢简洁的回答，默认输出中文表格')
    const hit = searchMemories(path, '简洁', 5)
    expect(hit.length).toBe(1)
    expect(hit[0]!.content).toContain('简洁')
    const id = added.entry!.id
    expect(updateMemory(path, id, 'Prefers detailed tables').ok).toBe(true)
    expect(searchMemories(path, 'detailed tables', 5)[0]!.id).toBe(id)
    expect(forgetMemory(path, id).ok).toBe(true)
    expect(listMemories(path).some((entry) => entry.id === id)).toBe(false)
  })

  it('rejects empty content and unknown ids', () => {
    const path = tempStore()
    expect(rememberMemory(path, '   ').ok).toBe(false)
    expect(updateMemory(path, 'missing', 'x').ok).toBe(false)
    expect(forgetMemory(path, 'missing').ok).toBe(false)
  })
})