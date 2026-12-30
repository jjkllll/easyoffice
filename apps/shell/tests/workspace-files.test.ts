import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { copyWorkspaceFile, editWorkspaceFile, loadCreatedPaths, saveCreatedPaths, writeWorkspaceFile } from '../src/main/workspace-files'

let dirs: string[] = []
function tempRoots() {
  const base = mkdtempSync(join(tmpdir(), 'easyoffice-ws-'))
  dirs.push(base)
  const workDir = join(base, 'work')
  const outDir = join(base, 'out')
  mkdirSync(workDir, { recursive: true })
  mkdirSync(outDir, { recursive: true })
  return { base, roots: { workDir, outDir }, created: new Set<string>() }
}
afterEach(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
  dirs = []
})

describe('workspace text file tools', () => {
  it('writes new output files and refuses overwrite or traversal', () => {
    const { roots, created, base } = tempRoots()
    const first = writeWorkspaceFile(roots, created, { name: 'notes/plan.md', content: 'hello' })
    expect(first.ok).toBe(true)
    expect(first.path).toBe(join(roots.outDir, 'notes', 'plan.md'))
    expect(readFileSync(first.path!, 'utf8')).toBe('hello')
    const again = writeWorkspaceFile(roots, created, { name: 'notes/plan.md', content: 'no' })
    expect(again.ok).toBe(false)
    expect(again.error).toContain('already exists')
    const escape = writeWorkspaceFile(roots, created, { name: '../escape.txt', content: 'x' })
    expect(escape.ok).toBe(false)
    const absolute = writeWorkspaceFile(roots, created, { name: join(base, 'outside.txt'), content: 'x' })
    expect(absolute.ok).toBe(false)
  })

  it('edits only assistant-created output files but any work file', () => {
    const { roots, created } = tempRoots()
    const target = writeWorkspaceFile(roots, created, { name: 'note.md', content: 'alpha beta' })
    expect(target.ok).toBe(true)
    const edited = editWorkspaceFile(roots, created, { path: target.path!, oldText: 'beta', newText: 'gamma' })
    expect(edited.ok).toBe(true)
    expect(readFileSync(target.path!, 'utf8')).toBe('alpha gamma')
    // a pre-existing user file in the output folder is refused
    writeFileSync(join(roots.outDir, 'user.md'), 'mine')
    const refused = editWorkspaceFile(roots, created, { path: join(roots.outDir, 'user.md'), oldText: 'mine', newText: 'changed' })
    expect(refused.ok).toBe(false)
    expect(readFileSync(join(roots.outDir, 'user.md'), 'utf8')).toBe('mine')
    // work-folder scratch files are editable without tracking
    writeFileSync(join(roots.workDir, 'scratch.txt'), 'one')
    const work = editWorkspaceFile(roots, created, { path: 'scratch.txt', oldText: 'one', newText: 'two' })
    expect(work.ok).toBe(true)
    expect(readFileSync(join(roots.workDir, 'scratch.txt'), 'utf8')).toBe('two')
  })

  it('copies a visible source into the workspace without overwriting', () => {
    const { base, roots, created } = tempRoots()
    const source = join(base, 'source.txt')
    writeFileSync(source, 'source data')
    const copied = copyWorkspaceFile(roots, created, (p) => p === source, { from: source, name: 'copy.txt' })
    expect(copied.ok).toBe(true)
    expect(readFileSync(copied.path!, 'utf8')).toBe('source data')
    const hidden = copyWorkspaceFile(roots, created, () => false, { from: source, name: 'copy2.txt' })
    expect(hidden.ok).toBe(false)
    expect(existsSync(join(roots.outDir, 'copy2.txt'))).toBe(false)
    const duplicate = copyWorkspaceFile(roots, created, (p) => p === source, { from: source, name: 'copy.txt' })
    expect(duplicate.ok).toBe(false)
  })

  it('persists which output files the assistant created across restarts', () => {
    const { base, roots, created } = tempRoots()
    const target = writeWorkspaceFile(roots, created, { name: 'report.md', content: 'draft' })
    expect(target.ok).toBe(true)
    const store = join(base, 'created.json')
    saveCreatedPaths(store, created)
    const reloaded = loadCreatedPaths(store)
    expect(reloaded.has(resolve(target.path!))).toBe(true)
    // a restarted session can edit its own output file
    const edited = editWorkspaceFile(roots, reloaded, { path: target.path!, oldText: 'draft', newText: 'final' })
    expect(edited.ok).toBe(true)
    expect(readFileSync(target.path!, 'utf8')).toBe('final')
    // malformed stores degrade to an empty set
    writeFileSync(store, 'not json')
    expect(loadCreatedPaths(store).size).toBe(0)
    expect(loadCreatedPaths(join(base, 'missing.json')).size).toBe(0)
  })
})
