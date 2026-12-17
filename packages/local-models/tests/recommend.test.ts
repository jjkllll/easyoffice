import { describe, expect, it } from 'vitest'
import {
  LLM_CATALOG,
  assessModel,
  budgetFor,
  estimateTokPerSec,
  recommend,
  speedClassOf,
  type MachineProfile,
} from '../src'

const machine = (over: Partial<MachineProfile> = {}): MachineProfile => ({
  os: 'win32',
  arch: 'x64',
  cpu: { model: 'CPU', physicalCores: 8, logicalCores: 8 },
  memoryGB: 16,
  gpus: [],
  probedAt: '',
  ...over,
})

const rtx = (vram: number) => ({
  name: 'RTX',
  vendor: 'nvidia' as const,
  memoryGB: vram,
  unified: false,
})

describe('budgetFor', () => {
  it('gives a CPU-only machine a bit over half of RAM', () => {
    expect(budgetFor(machine()).availableGB).toBe(8.8)
  })
  it('mixes VRAM and RAM for a discrete card', () => {
    expect(budgetFor(machine({ gpus: [rtx(8)] })).availableGB).toBeCloseTo(12.4, 1)
  })
  it('treats Apple Silicon as unified memory', () => {
    const mac = machine({
      os: 'darwin',
      arch: 'arm64',
      gpus: [{ name: 'M3', vendor: 'apple', memoryGB: 23, unified: true }],
    })
    expect(budgetFor(mac)).toMatchObject({ mode: 'unified', availableGB: 10.4 })
  })
})

describe('speed classes', () => {
  it('maps tokens/second to the plan table', () => {
    expect(speedClassOf(30)).toBe('fast')
    expect(speedClassOf(10)).toBe('usable')
    expect(speedClassOf(5)).toBe('slow')
    expect(speedClassOf(2)).toBe('unusable')
  })

  it('estimates GPU faster than CPU for the same model', () => {
    const spec = LLM_CATALOG[1]!
    const cpuRate = estimateTokPerSec(spec, budgetFor(machine({ memoryGB: 32 })))
    const gpuRate = estimateTokPerSec(spec, budgetFor(machine({ memoryGB: 32, gpus: [rtx(8)] })))
    expect(gpuRate).toBeGreaterThan(cpuRate * 3)
  })
})

describe('assessModel', () => {
  it('marks a 30B model too big on 8 GB RAM', () => {
    const big = LLM_CATALOG[3]!
    const a = assessModel(big, machine({ memoryGB: 8 }))
    expect(a.verdict).toBe('too-big')
    expect(a.reasons).toContain('too-big-for-memory')
  })

  it('fits an 8B model on a 8 GB card', () => {
    const a = assessModel(LLM_CATALOG[1]!, machine({ gpus: [rtx(8)], memoryGB: 32 }))
    expect(a.verdict).toBe('fits')
    expect(a.reasons).toContain('fits-vram')
  })
})

describe('recommend', () => {
  it('picks the largest model that still runs at usable speed', () => {
    const out = recommend(machine({ gpus: [rtx(8)], memoryGB: 32 }), LLM_CATALOG)
    expect(out.primary?.spec.id).toBe('qwen3-14b-q4km')
    expect(out.alternatives.map((a) => a.spec.id)).toContain('qwen3-8b-q4km')
  })

  it('falls back to a small model on a CPU-only box', () => {
    const out = recommend(machine({ memoryGB: 16 }), LLM_CATALOG)
    expect(out.primary?.spec.paramsB).toBeLessThanOrEqual(8)
  })

  it('rejects everything when RAM is tiny, with reasons', () => {
    const out = recommend(machine({ memoryGB: 4 }), LLM_CATALOG)
    expect(out.primary).toBeNull()
    expect(out.rejected.length).toBeGreaterThan(0)
    expect(out.rejected[0]?.reasons.length).toBeGreaterThan(0)
  })

  it('lets a measured rate outrank the estimate', () => {
    const base = recommend(machine({ gpus: [rtx(8)], memoryGB: 32 }), LLM_CATALOG)
    expect(base.primary?.spec.id).toBe('qwen3-14b-q4km')
    // the 14B measured far slower than estimated: the 8B becomes the pick
    const tuned = recommend(machine({ gpus: [rtx(8)], memoryGB: 32 }), LLM_CATALOG, {
      'qwen3-14b-q4km': 2,
      'gemma-4-12b-it-q4km': 2,
    })
    expect(tuned.primary?.spec.id).toBe('qwen3-8b-q4km')
    expect(tuned.rejected.map((a) => a.spec.id)).toContain('qwen3-14b-q4km')
  })

  it('uses the measured rate for the speed class', () => {
    const tuned = recommend(machine({ gpus: [rtx(8)], memoryGB: 32 }), LLM_CATALOG, {
      'qwen3-8b-q4km': 45,
    })
    const eight = [...tuned.alternatives, tuned.primary].find((a) => a?.spec.id === 'qwen3-8b-q4km')
    expect(eight?.estimatedTokPerSec).toBe(45)
    expect(eight?.speedClass).toBe('fast')
  })
})
