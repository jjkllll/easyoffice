import { describe, expect, it } from 'vitest'
import { isMediaDominated, rollingCorrelation } from '../src/voice-reference'

describe('system audio reference gate', () => {
  it('suppresses a mic envelope that follows speaker playback', () => {
    const reference = [0.1, 0.2, 0.1, 0.2, 0.1]
    const mic = [0.02, 0.04, 0.02, 0.04, 0.02]
    expect(rollingCorrelation(mic, reference)).toBeCloseTo(1)
    expect(isMediaDominated(0.02, 0.1, mic, reference)).toBe(true)
  })

  it('keeps headphone speech when the mic does not follow the playback', () => {
    const reference = [0.1, 0.2, 0.1, 0.2, 0.1]
    const mic = [0.09, 0.01, 0.08, 0.02, 0.09]
    expect(isMediaDominated(0.02, 0.1, mic, reference)).toBe(false)
  })

  it('does not treat silent playback or louder near-field speech as media', () => {
    const reference = [0.001, 0.001, 0.001, 0.001]
    const mic = [0.001, 0.001, 0.001, 0.001]
    expect(isMediaDominated(0.001, 0.001, mic, reference)).toBe(false)
    const loudRef = [0.1, 0.2, 0.1, 0.2]
    const loudMic = [0.15, 0.3, 0.15, 0.3]
    expect(isMediaDominated(0.3, 0.2, loudMic, loudRef)).toBe(false)
  })
})
