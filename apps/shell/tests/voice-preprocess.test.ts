import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { defaultAiVoiceSettings } from '@easyoffice/ai-provider'
import { describe, expect, it, vi } from 'vitest'
import {
  SPEAKER_GATE_THRESHOLDS,
  VoiceGate,
  addVoiceprintSample,
  cosineSimilarity,
  createVoiceGate,
  normalizeEmbedding,
  readVoiceprintProfile,
  resolvePreprocessPaths,
  voiceprintStatus,
  type VoiceGateVad,
} from '../src/main/voice-preprocess'

const CHUNK = 4000
const speech = (value = 0.9) => new Float32Array(CHUNK).fill(value)
const silence = () => new Float32Array(CHUNK)

function vadFrom(values: boolean[]): VoiceGateVad {
  let index = 0
  return {
    accept() {
      const value = values[Math.min(index, values.length - 1)] ?? false
      index++
      return value
    },
  }
}

describe('VoiceGate VAD gating', () => {
  it('keeps pre-roll and passes speech when no speaker gate is active', () => {
    const gate = new VoiceGate({ vad: vadFrom([false, false, true, true, false]) })
    expect(gate.push(speech(0.1)).every((v) => v === 0)).toBe(true)
    expect(gate.push(speech(0.1)).every((v) => v === 0)).toBe(true)
    const started = gate.push(speech())
    expect(started.length).toBe(CHUNK * 3)
    expect(started.subarray(0, CHUNK * 2).every((v) => Math.abs(v - 0.1) < 1e-6)).toBe(true)
    expect(started.subarray(CHUNK * 2).every((v) => v > 0.8)).toBe(true)
    const continued = gate.push(speech())
    expect(continued.length).toBe(CHUNK)
    expect(continued.every((v) => v > 0.8)).toBe(true)
    const ended = gate.push(silence())
    expect(ended.every((v) => v === 0)).toBe(true)
  })
})

describe('VoiceGate target speaker gating', () => {
  const target = normalizeEmbedding([1, 0, 0])
  const other = normalizeEmbedding([-1, 0, 0])

  it('holds pending speech, admits the enrolled speaker and flushes the held audio', () => {
    const embed = vi.fn(() => normalizeEmbedding([1, 0, 0]))
    const gate = new VoiceGate({
      vad: vadFrom([true]),
      speakerGate: true,
      mode: 'strict',
      reference: target,
      embed,
    })
    for (let i = 0; i < 3; i++) {
      expect(gate.push(speech()).every((v) => v === 0)).toBe(true)
    }
    expect(embed).not.toHaveBeenCalled()
    const accepted = gate.push(speech())
    expect(accepted.length).toBe(CHUNK * 4)
    expect(accepted.every((v) => v > 0.8)).toBe(true)
    expect(embed).toHaveBeenCalledTimes(1)
    expect(gate.push(speech()).every((v) => v > 0.8)).toBe(true)
  })

  it('rejects another speaker and keeps the recognizer on silence', () => {
    const embed = vi.fn(() => normalizeEmbedding([-1, 0, 0]))
    const gate = new VoiceGate({
      vad: vadFrom([true, true, true, true, true, false]),
      speakerGate: true,
      mode: 'strict',
      reference: target,
      embed,
    })
    for (let i = 0; i < 6; i++) {
      expect(gate.push(speech()).every((v) => v === 0)).toBe(true)
    }
    expect(embed).toHaveBeenCalled()
  })

  it('makes a final decision on a short utterance and flushes accepted audio', () => {
    const gate = new VoiceGate({
      vad: vadFrom([true, true, false]),
      speakerGate: true,
      mode: 'strict',
      reference: target,
      embed: () => normalizeEmbedding([1, 0, 0]),
    })
    expect(gate.push(speech()).every((v) => v === 0)).toBe(true)
    expect(gate.push(speech()).every((v) => v === 0)).toBe(true)
    const ended = gate.push(silence())
    expect(ended.length).toBe(CHUNK * 3)
    expect(ended.subarray(0, CHUNK * 2).every((v) => v > 0.8)).toBe(true)
  })

  it('fails open when the embedding model cannot score a take', () => {
    const gate = new VoiceGate({
      vad: vadFrom([true]),
      speakerGate: true,
      mode: 'strict',
      reference: target,
      embed: () => { throw new Error('model unavailable') },
    })
    for (let i = 0; i < 3; i++) gate.push(speech())
    const accepted = gate.push(speech())
    expect(accepted.length).toBe(CHUNK * 4)
  })

  it('rejects an uncertain voice at the end of the pending window', () => {
    const gate = new VoiceGate({
      vad: vadFrom([true]),
      speakerGate: true,
      mode: 'loose',
      reference: normalizeEmbedding([1, 0, 0]),
      // cosine 0.35: above loose reject 0.25, below loose accept 0.42
      embed: () => normalizeEmbedding([0.35, Math.sqrt(1 - 0.35 * 0.35), 0]),
    })
    for (let i = 0; i < 6; i++) {
      expect(gate.push(speech()).every((v) => v === 0)).toBe(true)
    }
  })

  it('flushes a pending accepted utterance when the take stops', () => {
    const gate = new VoiceGate({
      vad: vadFrom([true, true]),
      speakerGate: true,
      mode: 'strict',
      reference: target,
      embed: () => normalizeEmbedding([1, 0, 0]),
    })
    gate.push(speech())
    gate.push(speech())
    const tail = gate.flush()
    expect(tail.length).toBe(CHUNK * 2)
    expect(tail.every((v) => v > 0.8)).toBe(true)
  })

  it('uses looser thresholds for the loose mode', () => {
    expect(SPEAKER_GATE_THRESHOLDS.loose.accept).toBeLessThan(
      SPEAKER_GATE_THRESHOLDS.strict.accept,
    )
    expect(cosineSimilarity(target, normalizeEmbedding([2, 0, 0]))).toBeCloseTo(1)
    expect(cosineSimilarity(target, other)).toBeCloseTo(-1)
  })

  it('resolves the bundled VAD/speaker weights and constructs a gate when present', () => {
    const bundledRoot = resolve(process.cwd(), 'apps/shell/build/models/voice')
    const absentUserRoot = resolve(process.cwd(), 'test-results/voice-user-none')
    const paths = resolvePreprocessPaths(bundledRoot, absentUserRoot)
    if (!paths.vadModel || !paths.speakerModel) return
    expect(existsSync(paths.vadModel)).toBe(true)
    expect(existsSync(paths.speakerModel)).toBe(true)
    const status = voiceprintStatus(
      bundledRoot,
      absentUserRoot,
      join(absentUserRoot, 'voiceprint.json'),
    )
    expect(status).toMatchObject({ modelAvailable: true, vadAvailable: true, enrolled: false })
    const input = { ...defaultAiVoiceSettings().input, speakerGate: true }
    const gate = createVoiceGate({
      settings: input,
      bundledRoot,
      userRoot: absentUserRoot,
      profileFile: join(absentUserRoot, 'voiceprint.json'),
    })
    expect(gate.targetSpeakerActive()).toBe(false)
  })

  it('enrolls and averages local voiceprint embeddings', () => {
    const bundledRoot = resolve(process.cwd(), 'apps/shell/build/models/voice')
    const absentUserRoot = resolve(process.cwd(), 'test-results/voice-user-none')
    const paths = resolvePreprocessPaths(bundledRoot, absentUserRoot)
    if (!paths.speakerModel) return
    const dir = mkdtempSync(join(tmpdir(), 'eo-voiceprint-'))
    try {
      const file = join(dir, 'voiceprint.json')
      const pcm = new Float32Array(16000)
      for (let i = 0; i < pcm.length; i++) {
        pcm[i] = Math.sin((2 * Math.PI * 220 * i) / 16000) * 0.2
      }
      const first = addVoiceprintSample({
        profileFile: file,
        speakerModel: paths.speakerModel,
        pcm,
        sampleRate: 16000,
      })
      expect(first.ok).toBe(true)
      const second = addVoiceprintSample({
        profileFile: file,
        speakerModel: paths.speakerModel,
        pcm,
        sampleRate: 16000,
      })
      expect(second.ok).toBe(true)
      const profile = readVoiceprintProfile(file)
      expect(profile?.samples).toBe(2)
      expect(profile?.embedding.length).toBeGreaterThan(0)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
