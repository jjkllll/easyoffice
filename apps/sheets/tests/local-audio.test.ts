import { describe, expect, it, vi } from 'vitest'
import {
  chunkPcm,
  resampleMono,
  splitPcmAtPauses,
  transcribePcm,
  SPEECH_SAMPLE_RATE,
} from '../src/renderer/ai/transcribe-audio'

describe('local audio transcription helpers', () => {
  it('splits PCM into complete non-overlapping chunks', () => {
    const pcm = new Float32Array(10)
    pcm.forEach((_, i) => (pcm[i] = i))
    const chunks = chunkPcm(pcm, 2, 2) // 4 samples per chunk
    expect(chunks.map((c) => c.length)).toEqual([4, 4, 2])
    expect(Array.from(chunks[0]!)).toEqual([0, 1, 2, 3])
    expect(Array.from(chunks[2]!)).toEqual([8, 9])
  })

  it('prefers a quiet tail boundary when splitting at pauses', () => {
    const rate = 100
    const pcm = new Float32Array(rate * 30)
    // loud throughout, except a quiet notch at 14-16 s (inside the search tail of a 20 s window)
    for (let i = 0; i < pcm.length; i++) pcm[i] = 0.8
    for (let i = rate * 14; i < rate * 16; i++) pcm[i] = 0
    const chunks = splitPcmAtPauses(pcm, rate, 20, 7)
    expect(chunks).toHaveLength(2)
    expect(chunks[0]!.endSeconds).toBeGreaterThanOrEqual(14)
    expect(chunks[0]!.endSeconds).toBeLessThanOrEqual(16)
  })

  it('resamples to the speech rate', () => {
    const samples = new Float32Array([0, 1, 2, 3])
    const out = resampleMono(samples, 32_000, 16_000)
    expect(out.length).toBe(2)
    expect(out[0]).toBe(0)
    expect(out[1]).toBe(2)
    expect(resampleMono(samples, SPEECH_SAMPLE_RATE, SPEECH_SAMPLE_RATE)).toBe(samples)
  })

  it('transcribes chunks with progress and timestamped transcript', async () => {
    const transcribe = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, text: ' first part ', ms: 1, via: 'local' })
      .mockResolvedValueOnce({ ok: true, text: 'second part', ms: 1, via: 'local' })
      .mockResolvedValueOnce({ ok: true, text: 'third part', ms: 1, via: 'local' })
    const progress: Array<{ index: number; total: number }> = []
    const result = await transcribePcm(new Float32Array(SPEECH_SAMPLE_RATE * 500), transcribe, {
      onProgress: (p) => progress.push({ index: p.index, total: p.total }),
    })
    expect(transcribe).toHaveBeenCalledTimes(3)
    expect(progress.map((p) => p.index)).toEqual([1, 2, 3])
    expect(progress.every((p) => p.total === 3)).toBe(true)
    expect(result.ok).toBe(true)
    if (!result.ok) throw new Error('expected success')
    expect(result.text).toContain('first part')
    expect(result.text).toContain('second part')
    expect(result.text).toContain('third part')
    expect(result.text).toMatch(/^\[00:00–/)
  })

  it('stops on a non-recoverable transcription failure', async () => {
    const transcribe = vi.fn().mockResolvedValue({ ok: false, code: 'not-configured', error: 'no model' })
    const result = await transcribePcm(new Float32Array(10), transcribe)
    expect(transcribe).toHaveBeenCalledTimes(1)
    expect(result).toEqual({ ok: false, error: 'no model' })
  })
})