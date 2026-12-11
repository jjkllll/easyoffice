import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { expandFiles, globToRegExp } from '../src/main/macros/glob-files'

/** The folder expansion a batch macro relies on: bounded, deterministic, skip rules. */

const dirs: string[] = []

afterEach(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
  dirs.length = 0
})

function tree(): string {
  const root = mkdtempSync(join(tmpdir(), 'macro-glob-'))
  dirs.push(root)
  mkdirSync(join(root, 'sub'), { recursive: true })
  mkdirSync(join(root, 'node_modules'), { recursive: true })
  writeFileSync(join(root, 'a.docx'), 'a')
  writeFileSync(join(root, 'b.pdf'), 'b')
  writeFileSync(join(root, 'sub', 'c.docx'), 'c')
  writeFileSync(join(root, 'node_modules', 'skip.docx'), 'x')
  writeFileSync(join(root, '.hidden.docx'), 'x')
  return root
}

describe('globToRegExp', () => {
  it('matches a nested extension pattern and a flat one', () => {
    expect(globToRegExp('**/*.docx').test('a.docx')).toBe(true)
    expect(globToRegExp('**/*.docx').test('sub/c.docx')).toBe(true)
    expect(globToRegExp('*.pdf').test('sub/b.pdf')).toBe(false)
    expect(globToRegExp('*.{docx,pdf}').test('b.pdf')).toBe(true)
  })
})

describe('expandFiles', () => {
  it('walks recursively, skips hidden/dependency folders and sorts', () => {
    const root = tree()
    const { files, truncated } = expandFiles(root, '**/*.docx')
    expect(truncated).toBe(false)
    expect(files.map((file) => file.name)).toEqual(['a.docx', 'c.docx'])
    expect(files[0]?.stem).toBe('a')
    expect(files[0]?.ext).toBe('docx')
  })

  it('reports truncation at the limit', () => {
    const root = tree()
    const { files, truncated } = expandFiles(root, '**/*', 1)
    expect(files).toHaveLength(1)
    expect(truncated).toBe(true)
  })

  it('rejects a relative folder', () => {
    expect(() => expandFiles('relative', '**/*')).toThrow(/absolute/)
  })
})
