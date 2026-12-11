import { describe, expect, it } from 'vitest'
import { summarizeRun } from '../src/run-log'
import type { MacroDoc } from '../src/types'

const macro: MacroDoc = {
  id: 'docs.x',
  app: 'docs',
  name: 'x',
  version: 3,
  scope: 'document',
  steps: [{ kind: 'docOps', ops: [{ op: 'setFont' }] }],
}

describe('summarizeRun', () => {
  it('keeps the run outcome and per-step timing', () => {
    const entry = summarizeRun(
      macro,
      {
        ok: false,
        macroId: 'docs.x',
        dryRun: false,
        changed: 2,
        steps: [
          { index: 0, kind: 'docOps', ok: true, changed: 2, durationMs: 5 },
          {
            index: 1,
            kind: 'cli',
            ok: false,
            changed: 0,
            durationMs: 7,
            error: 'x'.repeat(500),
          },
        ],
        stop: { reason: 'error', message: 'boom' },
      },
      12.6,
    )
    expect(entry.app).toBe('docs')
    expect(entry.version).toBe(3)
    expect(entry.durationMs).toBe(13)
    expect(entry.stop).toBe('error')
    expect(entry.steps[1]?.error).toHaveLength(200)
  })

  it('caps the step list at 200 entries', () => {
    const steps = Array.from({ length: 250 }, (_, index) => ({
      index,
      kind: 'cli' as const,
      ok: true,
      changed: 0,
      durationMs: 1,
    }))
    const entry = summarizeRun(
      macro,
      { ok: true, macroId: 'docs.x', dryRun: false, changed: 0, steps },
      1,
    )
    expect(entry.steps).toHaveLength(200)
  })
})
