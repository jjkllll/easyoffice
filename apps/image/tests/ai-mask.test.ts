import { describe, expect, it } from 'vitest'
import { logitsToMask } from '../src/renderer/src/ai-cutout'

/**
 * The model hands back raw logits; the app needs 0..255 where 0 means
 * background. Getting the sigmoid or the ordering wrong turns the picture into
 * a solid alpha plate, so this pins both.
 */
describe('turning model logits into a mask', () => {
  it('maps negative logits to background and positive ones to keep', () => {
    const logits = new Float32Array([-8, 0, 8, 0])
    const mask = logitsToMask(logits, 2, 2)
    expect(mask.width).toBe(2)
    expect(mask.height).toBe(2)
    expect(mask.data[0]).toBe(0)
    expect(mask.data[1]).toBe(128)
    expect(mask.data[2]).toBe(255)
  })

  it('stays inside 0..255 for extreme values', () => {
    const mask = logitsToMask(new Float32Array([-1000, 1000]), 2, 1)
    expect(mask.data[0]).toBe(0)
    expect(mask.data[1]).toBe(255)
  })
})
