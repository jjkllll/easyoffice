import { describe, expect, it } from 'vitest'
import { CONTEXT_STEPS, fitContextWindow } from '../src/context-fit'
import { budgetFor } from '../src/recommend'
import type { MachineProfile } from '../src/types'

/**
 * The window a local model runs at must follow both the model and the machine:
 * a 32k window costs about 1.5 GB of KV cache on a 4B model, which an 8 GB
 * laptop cannot always hold next to the weights.
 */
const spec = { contextTokens: 32_768, weightGB: 2.5, paramsB: 4 }

function machine(memoryGB: number, gpuGB = 0): MachineProfile {
  return {
    platform: 'win32',
    arch: 'x64',
    cpu: { model: 'test', logicalCores: 4 },
    memoryGB,
    gpus: gpuGB > 0 ? [{ name: 'gpu', memoryGB: gpuGB, unified: false }] : [],
  } as unknown as MachineProfile
}

describe('context window fitting', () => {
  it('uses the largest step the machine can hold', () => {
    // 32 GB of RAM: everything fits, so the model's own 32k is the answer
    const big = budgetFor(machine(32))
    expect(fitContextWindow(spec, big)).toBe(32_768)
  })

  it('shrinks the window rather than refusing to run', () => {
    const tight = budgetFor(machine(8))
    const window = fitContextWindow(spec, tight)
    expect(window).toBeLessThan(32_768)
    expect(CONTEXT_STEPS).toContain(window)
    // never below the smallest step: a tiny window cannot hold the agent's prompt
    expect(window).toBeGreaterThanOrEqual(CONTEXT_STEPS[0]!)
  })

  it('never exceeds what the model was trained for', () => {
    const small = budgetFor(machine(64))
    expect(fitContextWindow({ ...spec, contextTokens: 8_192 }, small)).toBe(8_192)
    expect(fitContextWindow({ ...spec, contextTokens: 20_000 }, small)).toBe(16_384)
  })

  it('gives a card more room than the same machine without one', () => {
    const cpuOnly = fitContextWindow(spec, budgetFor(machine(8)))
    const withCard = fitContextWindow(spec, budgetFor(machine(8, 6)))
    expect(withCard).toBeGreaterThanOrEqual(cpuOnly)
  })
})
