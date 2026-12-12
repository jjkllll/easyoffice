import { describe, expect, it } from 'vitest'
import { chunkHasSpeech, hasSpeechEnergy } from '../src/speech-energy'

function tone(amplitude: number, seconds = 1, sampleRate = 16_000): Float32Array {
  const out = new Float32Array(sampleRate * seconds)
  for (let i = 0; i < out.length; i++) {
    out[i] = amplitude * Math.sin((2 * Math.PI * 220 * i) / sampleRate)
  }
  return out
}

describe('speech energy gate', () => {
  it('accepts a loud signal and rejects silence or room tone', () => {
    expect(hasSpeechEnergy(tone(0.2), 16_000)).toBe(true)
    expect(hasSpeechEnergy(tone(0.0005), 16_000)).toBe(false)
    expect(hasSpeechEnergy(new Float32Array(16_000), 16_000)).toBe(false)
    expect(hasSpeechEnergy(new Float32Array(0), 16_000)).toBe(false)
  })

  it('ignores a single click in an otherwise silent take', () => {
    const pcm = new Float32Array(16_000)
    pcm[500] = 0.9
    expect(hasSpeechEnergy(pcm, 16_000)).toBe(false)
    // but a few loud frames do count
    for (let i = 0; i < 6 * 480; i++) pcm[i] = 0.2
    expect(hasSpeechEnergy(pcm, 16_000)).toBe(true)
  })

  it('flags a chunk with any speech-level peak', () => {
    expect(chunkHasSpeech(tone(0.2, 0.1))).toBe(true)
    expect(chunkHasSpeech(tone(0.001, 0.1))).toBe(false)
  })
})
