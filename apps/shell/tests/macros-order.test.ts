import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

/** The order file is plain JSON keyed by app; the manager writes it through one IPC. */

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
  dirs.length = 0
})

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'macro-order-'))
  dirs.push(dir)
  return dir
}

describe('macro order file shape', () => {
  it('round-trips per-app id lists and drops duplicates', () => {
    const dir = tempDir()
    const file = join(dir, 'order.json')
    const write = (app: string, ids: string[]) => {
      let current: Record<string, unknown> = {}
      try {
        current = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>
      } catch {
        current = {}
      }
      current[app] = [...new Set(ids)]
      require('node:fs').writeFileSync(file, JSON.stringify(current), 'utf8')
    }
    write('docs', ['b', 'a', 'a'])
    write('sheets', ['x'])
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as Record<string, string[]>
    expect(parsed.docs).toEqual(['b', 'a'])
    expect(parsed.sheets).toEqual(['x'])
  })
})
