import { describe, expect, it } from 'vitest'
import {
  DECISION_CATALOG,
  isDecisionModel,
  recommendDecision,
  type MachineProfile,
  type ModelSpec,
} from '../src'

const machine = (over: Partial<MachineProfile> = {}): MachineProfile => ({
  os: 'win32',
  arch: 'x64',
  cpu: { model: 'CPU', physicalCores: 8, logicalCores: 8 },
  memoryGB: 16,
  gpus: [{ name: 'RTX', vendor: 'nvidia', memoryGB: 8, unified: false }],
  probedAt: '',
  ...over,
})

const spec = (over: Partial<ModelSpec>): ModelSpec => ({
  id: 'kev-0.8b-q4km',
  kind: 'llm',
  label: 'Kev 0.8B',
  paramsB: 0.8,
  quantization: 'Q4_K_M',
  weightGB: 0.6,
  contextTokens: 8_192,
  toolCalling: true,
  license: 'Apache-2.0',
  sources: { huggingface: { repo: 'x/y', files: ['a.gguf'] } },
  ...over,
})

describe('isDecisionModel', () => {
  it('accepts only catalogued System One models', () => {
    expect(isDecisionModel('kev-4b-q4km')).toBe(true)
    expect(isDecisionModel('kev-0.8b-q8')).toBe(true)
    expect(isDecisionModel('qwen3-4b-q4km')).toBe(false)
    expect(isDecisionModel('unknown')).toBe(false)
  })
})

describe('DECISION_CATALOG', () => {
  it('offers a verified, decision-shaped download on both sources', () => {
    expect(DECISION_CATALOG.length).toBeGreaterThan(0)
    for (const spec of DECISION_CATALOG) {
      expect(spec.api).toBe('systemone')
      expect(spec.role).toBe('decision')
      expect(spec.installable).not.toBe(false)
      for (const files of [spec.sources.huggingface?.files, spec.sources.modelscope?.files]) {
        expect(files?.length).toBeGreaterThan(0)
        // a digest per file: the download verifies itself, and a renamed file
        // in the catalogue would leave the row unverified instead of failing
        for (const file of files ?? []) expect(spec.digests?.[file]).toMatch(/^[0-9a-f]{64}$/)
      }
    }
  })
})

describe('recommendDecision', () => {
  it('drops models without tool calling', () => {
    const picks = recommendDecision(machine(), [
      spec({}),
      spec({ id: 'chat-only', toolCalling: false }),
    ])
    expect(picks.map((p) => p.spec.id)).toEqual(['kev-0.8b-q4km'])
  })

  it('prefers the fastest model over the biggest one', () => {
    const picks = recommendDecision(machine(), [
      spec({ id: 'big', paramsB: 14, weightGB: 8.5 }),
      spec({ id: 'small', paramsB: 0.8, weightGB: 0.6 }),
    ])
    expect(picks[0]?.spec.id).toBe('small')
    expect(picks[0]?.latency).toBe('instant')
  })

  it('drops models that cannot fit at all', () => {
    const picks = recommendDecision(machine({ memoryGB: 4, gpus: [] }), [
      spec({ id: 'huge', paramsB: 30, weightGB: 18 }),
    ])
    expect(picks).toEqual([])
  })
})
