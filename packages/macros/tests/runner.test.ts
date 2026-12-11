import { describe, expect, it, vi } from 'vitest'
import { runMacro } from '../src/runner'
import type { MacroDoc, MacroStepKind } from '../src/types'

function macro(overrides: Partial<MacroDoc> = {}): MacroDoc {
  return {
    id: 'docs.flow',
    app: 'docs',
    name: 'Flow',
    version: 1,
    scope: 'document',
    steps: [
      { id: 'a', kind: 'docOps', ops: [{ op: 'x' }] },
      { id: 'b', kind: 'docOps', ops: [{ op: 'x' }] },
    ],
    ...overrides,
  }
}

const lane = (result: { ok?: boolean; changed?: number; error?: string } = {}) =>
  vi.fn(() => ({
    ok: result.ok ?? true,
    changed: result.changed ?? 1,
    ...(result.error ? { error: result.error } : {}),
  }))

describe('runMacro', () => {
  it('runs steps in order and sums changes', async () => {
    const docOps = lane({ changed: 2 })
    const report = await runMacro(macro(), { lanes: { docOps } })
    expect(report.ok).toBe(true)
    expect(docOps).toHaveBeenCalledTimes(2)
    expect(report.changed).toBe(4)
    expect(report.steps.map((step) => step.id)).toEqual(['a', 'b'])
  })

  it('stops on failure by default and keeps earlier steps', async () => {
    let calls = 0
    const docOps = vi.fn(() => {
      calls += 1
      return calls === 1 ? { ok: true, changed: 1 } : { ok: false, error: 'boom' }
    })
    const report = await runMacro(macro(), { lanes: { docOps } })
    expect(report.ok).toBe(false)
    expect(report.steps).toHaveLength(2)
    expect(report.steps[1]?.ok).toBe(false)
    expect(report.stop?.reason).toBe('error')
  })

  it('continues when the step says so', async () => {
    let calls = 0
    const docOps = vi.fn(() => {
      calls += 1
      return calls === 1 ? { ok: false, error: 'skip me' } : { ok: true, changed: 1 }
    })
    const report = await runMacro(
      macro({
        steps: [
          { kind: 'docOps', ops: [{ op: 'x' }], onError: 'continue' },
          { kind: 'docOps', ops: [{ op: 'x' }] },
        ],
      }),
      { lanes: { docOps } },
    )
    expect(report.steps).toHaveLength(2)
    expect(report.steps[1]?.ok).toBe(true)
  })

  it('spends the model-call budget before ai steps', async () => {
    const doc = macro({
      budget: { modelCalls: 1 },
      steps: [
        { kind: 'ai', input: { prompt: 'one' } },
        { kind: 'ai', input: { prompt: 'two' } },
      ] as never,
    })
    const ai = lane({ changed: 0 })
    const report = await runMacro(doc, { lanes: { ai } })
    expect(ai).toHaveBeenCalledTimes(1)
    expect(report.stop?.reason).toBe('budget')
  })

  it('skips a step whose condition is false', async () => {
    const docOps = lane()
    const report = await runMacro(
      macro({ steps: [{ kind: 'docOps', ops: [{ op: 'x' }], when: '${inputs.mode} == "full"' }] }),
      { lanes: { docOps }, scope: { inputs: { mode: 'quick' } } },
    )
    expect(docOps).not.toHaveBeenCalled()
    expect(report.steps[0]?.skipped).toBe(true)
  })

  it('reports dangling variables instead of dispatching', async () => {
    const docOps = lane()
    const report = await runMacro(
      macro({ steps: [{ kind: 'docOps', ops: [{ op: 'x', value: '${inputs.missing}' }] }] }),
      { lanes: { docOps }, scope: { inputs: {} } },
    )
    expect(docOps).not.toHaveBeenCalled()
    expect(report.stop?.reason).toBe('error')
  })

  it('times a step out', async () => {
    const docOps = vi.fn(() => new Promise<never>(() => undefined)) as unknown as (
      step: never,
      ctx: never,
    ) => never
    const report = await runMacro(
      macro({ steps: [{ kind: 'docOps', ops: [{ op: 'x' }], timeoutMs: 100 }] }),
      { lanes: { docOps: docOps as never } },
    )
    expect(report.steps[0]?.ok).toBe(false)
    expect(report.steps[0]?.error).toContain('timed out')
  })

  it('refuses a file-batch macro in this build', async () => {
    const report = await runMacro(
      macro({ forEach: { over: '${inputs.dir}', glob: '**/*.docx' } }),
      { lanes: { docOps: lane() } },
    )
    expect(report.stop?.reason).toBe('batch-unsupported')
  })
})

it('expands forEach items and binds the item variable per iteration', async () => {
  const seen: string[] = []
  const docOps = vi.fn((step: { input?: { name?: string } }) => {
    seen.push(String(step.input?.name))
    return { ok: true, changed: 1 }
  })
  const report = await runMacro(
    macro({
      forEach: { over: '${items}', as: 'file' },
      steps: [{ kind: 'docOps', ops: [{ op: 'x' }], input: { name: '${file.name}' } }] as never,
    }),
    {
      lanes: { docOps: docOps as never },
      scope: { forEachItems: [{ name: 'a' }, { name: 'b' }] },
    },
  )
  expect(seen).toEqual(['a', 'b'])
  expect(report.changed).toBe(2)
  expect(report.steps.map((step) => step.iteration)).toEqual([0, 1])
})

it('tolerates a step-output reference during a dry run', async () => {
  const docOps = vi.fn(() => ({ ok: true, changed: 0 }))
  const report = await runMacro(
    macro({
      dryRunUnused: undefined,
      steps: [
        { id: 'one', kind: 'docOps', ops: [{ op: 'x' }] },
        { kind: 'docOps', ops: [{ op: 'x', value: '${steps.one.data.text}' }] },
      ] as never,
    } as never),
    { lanes: { docOps: docOps as never }, dryRun: true },
  )
  expect(report.ok).toBe(true)
})

it('overlaps batch items up to maxParallelItems and keeps report order', async () => {
  let live = 0
  let peak = 0
  const docOps = vi.fn(async () => {
    live += 1
    peak = Math.max(peak, live)
    await new Promise((resolve) => setTimeout(resolve, 10))
    live -= 1
    return { ok: true, changed: 1 }
  })
  const report = await runMacro(
    macro({
      forEach: { over: '${items}' },
      steps: [{ kind: 'docOps', ops: [{ op: 'x' }] }],
    } as never),
    {
      lanes: { docOps: docOps as never },
      scope: { forEachItems: [{}, {}, {}, {}, {}, {}] },
      maxParallelItems: 3,
    },
  )
  expect(report.ok).toBe(true)
  expect(report.changed).toBe(6)
  expect(peak).toBeGreaterThan(1)
  expect(peak).toBeLessThanOrEqual(3)
  expect(report.steps.map((step) => step.iteration)).toEqual([0, 1, 2, 3, 4, 5])
})

it('does not start later items after a fatal stop', async () => {
  const docOps = vi.fn(async () => ({ ok: false, error: 'boom' }))
  const report = await runMacro(
    macro({
      forEach: { over: '${items}' },
      steps: [{ kind: 'docOps', ops: [{ op: 'x' }] }],
    } as never),
    { lanes: { docOps: docOps as never }, scope: { forEachItems: [{}, {}, {}] } },
  )
  expect(report.ok).toBe(false)
  expect(docOps).toHaveBeenCalledTimes(1)
  expect(report.stop?.reason).toBe('error')
})

it('reports which batch items failed', async () => {
  const docOps = vi.fn(async (step: { input?: { name?: string } }) =>
    step.input?.name === 'bad' ? { ok: false, error: 'nope' } : { ok: true, changed: 1 },
  )
  const report = await runMacro(
    macro({
      forEach: { over: '${items}' },
      steps: [{ kind: 'docOps', ops: [{ op: 'x' }], input: { name: '${file.name}' } }],
    } as never),
    {
      lanes: { docOps: docOps as never },
      scope: { forEachItems: [{ name: 'a' }, { name: 'bad' }, { name: 'c' }] },
    },
  )
  expect(report.failedIterations).toEqual([1])
})

void (0 as unknown as MacroStepKind)
