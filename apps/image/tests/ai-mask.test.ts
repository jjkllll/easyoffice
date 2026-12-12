import { describe, expect, it } from 'vitest'
import { outputToMask } from '../src/renderer/src/ai-cutout'

/**
 * The two exports disagree about their last layer: BiRefNet emits logits, MODNet
 * emits probabilities. Applying a sigmoid to a probability washes the mask out,
 * so the flag decides — and getting it wrong is a silent quality bug.
 */
describe('turning model output into a mask', () => {
  it('sigmoids logits when the model emits them', () => {
    const mask = outputToMask(new Float32Array([-8, 0, 8, 0]), 2, 2, false)
    expect(mask.data[0]).toBe(0)
    expect(mask.data[1]).toBe(128)
    expect(mask.data[2]).toBe(255)
  })

  it('passes probabilities straight through when they already are', () => {
    const mask = outputToMask(new Float32Array([0, 0.5, 1, 0.25]), 2, 2, true)
    expect(mask.data[0]).toBe(0)
    expect(mask.data[1]).toBe(128)
    expect(mask.data[2]).toBe(255)
    expect(mask.data[3]).toBe(64)
  })

  it('stays inside 0..255 for extreme values', () => {
    const mask = outputToMask(new Float32Array([-1000, 1000]), 2, 1, false)
    expect(mask.data[0]).toBe(0)
    expect(mask.data[1]).toBe(255)
  })
})
