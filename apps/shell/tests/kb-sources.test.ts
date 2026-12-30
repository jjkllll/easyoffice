import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { addKnowledgeSource, isUnderPath } from '../src/main/kb/sources'
import type { KbSource } from '../src/main/kb/types'

let root: string
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'easyoffice-kb-sources-'))
})
afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

function folder(name: string): string {
  const dir = join(root, name)
  mkdirSync(dir, { recursive: true })
  return dir
}
function file(path: string): string {
  writeFileSync(path, 'hello')
  return path
}

describe('knowledge-base sources', () => {
  it('adds a folder source and treats the same path as an idempotent duplicate', () => {
    const dir = folder('docs')
    const first = addKnowledgeSource([], { kind: 'folder', path: dir })
    expect(first.reason).toBe('added')
    expect(first.source?.path).toBe(dir)
    const second = addKnowledgeSource(first.sources, { kind: 'folder', path: `${dir}${process.platform === 'win32' ? '\\' : '/'}` })
    expect(second.reason).toBe('duplicate')
    expect(second.source?.id).toBe(first.source?.id)
    expect(second.sources).toHaveLength(1)
  })

  it('rejects a nested folder or a file already covered by a folder source', () => {
    const parent = folder('parent')
    const child = folder(join('parent', 'child'))
    const inside = file(join(parent, 'note.md'))
    const added = addKnowledgeSource([], { kind: 'folder', path: parent })
    expect(addKnowledgeSource(added.sources, { kind: 'folder', path: child }).reason).toBe('covered')
    expect(addKnowledgeSource(added.sources, { kind: 'file', path: inside }).reason).toBe('covered')
    expect(addKnowledgeSource(added.sources, { kind: 'folder', path: parent }).sources).toHaveLength(1)
  })

  it('absorbs single-file sources covered when a parent folder is added', () => {
    const parent = folder('project')
    const single = file(join(parent, 'a.md'))
    const first = addKnowledgeSource([], { kind: 'file', path: single })
    const second = addKnowledgeSource(first.sources, { kind: 'folder', path: parent })
    expect(second.reason).toBe('added')
    expect(second.absorbed).toHaveLength(1)
    expect(second.sources).toHaveLength(1)
    expect(second.sources[0]!.kind).toBe('folder')
  })

  it('rejects adding a folder that overlaps an existing nested folder source and bad paths', () => {
    const outer = folder('outer')
    const inner = folder(join('outer', 'inner'))
    const nested = addKnowledgeSource([], { kind: 'folder', path: inner })
    expect(addKnowledgeSource(nested.sources, { kind: 'folder', path: outer }).reason).toBe('overlap')
    expect(addKnowledgeSource([], { kind: 'folder', path: join(root, 'missing') }).reason).toBe('missing')
    expect(addKnowledgeSource([], { kind: 'folder', path: file(join(root, 'not-dir.md')) }).reason).toBe('wrong-kind')
  })

  it('is separator-aware and optionally case-insensitive', () => {
    expect(isUnderPath('/a/b/c', '/a/b', false)).toBe(true)
    expect(isUnderPath('/a/bc', '/a/b', false)).toBe(false)
    expect(isUnderPath('/A/B', '/a', true)).toBe(true)
  })
})