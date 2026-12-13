import { describe, expect, it } from 'vitest'
import { chunkHasSpeech, createSpeechGate, hasSpeechEnergy } from '../src/speech-energy'

function tone(amplitude: number, seconds = 1, sampleRate = 16_000): Float32Array {
  const out = new Float32Array(sampleRate * seconds)
  for (let i = 0; i < out.length; i++) {
    out[i] = amplitude * Math.sin((2 * Math.PI * 220 * i) / sampleRate)
  }
  return out
}

/** Speech-like: loud stretches separated by quiet pauses, so a floor exists. */
function speechLike(sampleRate = 16_000): Float32Array {
  const out = new Float32Array(sampleRate)
  for (let i = 0; i < out.length; i++) {
    const loud = Math.floor(i / (sampleRate * 0.1)) % 3 !== 2 // 2 loud, 1 quiet
    out[i] = loud ? 0.2 * Math.sin((2 * Math.PI * 220 * i) / sampleRate) : 0.001
  }
  return out
}

describe('speech energy gate', () => {
  it('accepts a loud signal and rejects silence or room tone', () => {
    expect(hasSpeechEnergy(speechLike(), 16_000)).toBe(true)
    // a constant tone has no quiet frames to calibrate a floor from, so the
    // adaptive version rejects it on purpose (no speech has no pauses at all)
    expect(hasSpeechEnergy(tone(0.2), 16_000)).toBe(false)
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

  it('learns a noisy room floor and still hears speech above it', () => {
    const gate = createSpeechGate()
    // the first chunk calibrates the floor (a fan at 0.03)
    expect(gate.push(0.03)).toBe(false)
    expect(gate.push(0.031)).toBe(false)
    expect(gate.push(0.028)).toBe(false)
    // a normal voice sits well above 2.5x that floor
    expect(gate.push(0.12)).toBe(true)
    expect(gate.floor()).toBeGreaterThan(0.02)
  })
})
