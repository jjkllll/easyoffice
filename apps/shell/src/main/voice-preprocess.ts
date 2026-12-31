/**
 * Local audio pre-processing in front of the streaming recognizer:
 *  - Silero VAD (or an adaptive energy fallback) removes room tone and media
 *    noise before recognition;
 *  - when the user enabled "only recognise my voice", a short target
 *    utterance is held until the enrolled speaker embedding confirms it.
 *
 * The renderer still owns capture constraints (echo cancellation, noise
 * suppression, mono audio); this module runs in the shell main process beside
 * the local sherpa-onnx runtime, so no audio leaves the machine.
 */
import { existsSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { writeJsonAtomic } from '@easyoffice/electron-utils'
import {
  createSpeechGate,
  frameRms,
  type AiVoiceInputSettings,
  type AiVoiceSpeakerMode,
} from '@easyoffice/ai-provider'
import { sherpaAddon } from './voice-engine'

const RATE = 16_000
const PREROLL_CHUNKS = 2
const MIN_DECISION_SAMPLES = Math.round(0.25 * RATE)
const DECISION_SAMPLES = Math.round(0.8 * RATE)
const MAX_PENDING_SAMPLES = Math.round(1.5 * RATE)

/** Cosine thresholds for the enrolled voiceprint. Calibrated conservatively; loose mode tolerates colds and distance. */
export const SPEAKER_GATE_THRESHOLDS: Record<
  AiVoiceSpeakerMode,
  { accept: number; reject: number }
> = {
  strict: { accept: 0.58, reject: 0.42 },
  loose: { accept: 0.42, reject: 0.25 },
}

export interface VoiceGateVad {
  accept(pcm: Float32Array): boolean
}

export interface VoiceGateOptions {
  vad?: VoiceGateVad
  speakerGate?: boolean
  mode?: AiVoiceSpeakerMode
  reference?: Float32Array | null
  /** returns a unit-length embedding, or null when the model cannot score this take */
  embed?: (pcm: Float32Array) => Float32Array | null
}

interface ActiveUtterance {
  preRoll: Float32Array[]
  speech: Float32Array[]
  speechSamples: number
  accepted: 'pending' | 'accepted' | 'rejected'
}

function concatChunks(parts: Float32Array[]): Float32Array {
  let total = 0
  for (const part of parts) total += part.length
  const out = new Float32Array(total)
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}

export function normalizeEmbedding(values: ArrayLike<number>): Float32Array {
  const out = new Float32Array(values.length)
  let norm = 0
  for (let i = 0; i < values.length; i++) {
    const value = Number(values[i])
    const safe = Number.isFinite(value) ? value : 0
    out[i] = safe
    norm += safe * safe
  }
  const length = Math.sqrt(norm)
  if (length > 1e-12) {
    for (let i = 0; i < out.length; i++) out[i] = out[i]! / length
  }
  return out
}

export function cosineSimilarity(a: Float32Array, b: Float32Array): number {
  if (a.length === 0 || a.length !== b.length) return -1
  let dot = 0
  let na = 0
  let nb = 0
  for (let i = 0; i < a.length; i++) {
    dot += a[i]! * b[i]!
    na += a[i]! * a[i]!
    nb += b[i]! * b[i]!
  }
  const denom = Math.sqrt(na * nb)
  return denom > 1e-12 ? dot / denom : -1
}

/**
 * The gate emits one PCM array per pushed chunk so the recognizer keeps its
 * normal one-update-per-push contract. Chunks held while a speaker decision
 * is pending are replaced by digital silence; once accepted, the held speech
 * is flushed in front of the current chunk (a single longer acceptWaveform).
 */
export class VoiceGate {
  private readonly vad: VoiceGateVad
  private readonly speakerGate: boolean
  private readonly mode: AiVoiceSpeakerMode
  private readonly reference: Float32Array | null
  private readonly embed?: (pcm: Float32Array) => Float32Array | null
  private preRoll: Float32Array[] = []
  private active: ActiveUtterance | null = null

  constructor(options: VoiceGateOptions) {
    this.vad = options.vad ?? { accept: () => true }
    this.mode = options.mode ?? 'strict'
    this.reference = options.reference ?? null
    this.embed = options.embed
    this.speakerGate =
      options.speakerGate === true && this.reference !== null && this.reference.length > 0 && !!this.embed
  }

  /** whether target-speaker verification is actually active for this session */
  targetSpeakerActive(): boolean {
    return this.speakerGate
  }

  private decide(
    active: ActiveUtterance,
    final = false,
  ): 'pending' | 'accepted' | 'rejected' {
    if (!this.speakerGate || !this.reference || !this.embed) return 'accepted'
    if (active.speechSamples < (final ? MIN_DECISION_SAMPLES : DECISION_SAMPLES)) {
      return 'pending'
    }
    let score: number | null = null
    try {
      const embedding = this.embed(concatChunks(active.speech))
      if (embedding && embedding.length === this.reference.length) {
        score = cosineSimilarity(normalizeEmbedding(embedding), this.reference)
      }
    } catch {
      score = null
    }
    // A model/runtime failure is fail-open: never silently swallow the user's
    // words because the optional voiceprint layer could not score them.
    if (score === null) return 'accepted'
    const threshold = SPEAKER_GATE_THRESHOLDS[this.mode]
    if (score >= threshold.accept) return 'accepted'
    if (score <= threshold.reject) return 'rejected'
    if (active.speechSamples >= MAX_PENDING_SAMPLES || final) {
      // Low confidence is never forwarded: a wrong speaker / video voice is
      // worse than asking the user to repeat in this environment.
      return 'rejected'
    }
    return 'pending'
  }

  private acceptActive(tail?: Float32Array): Float32Array {
    const active = this.active!
    const parts = [...active.preRoll, ...active.speech]
    if (tail) parts.push(tail)
    active.preRoll = []
    active.speech = []
    active.speechSamples = 0
    active.accepted = 'accepted'
    return concatChunks(parts)
  }

  push(pcm: Float32Array): Float32Array {
    if (pcm.length === 0) return pcm
    const speech = this.vad.accept(pcm)
    const zeros = () => new Float32Array(pcm.length)
    if (!this.active) {
      if (!speech) {
        this.preRoll.push(pcm)
        if (this.preRoll.length > PREROLL_CHUNKS) this.preRoll.shift()
        return zeros()
      }
      this.active = {
        preRoll: this.preRoll,
        speech: [pcm],
        speechSamples: pcm.length,
        accepted: 'pending',
      }
      this.preRoll = []
      const decision = this.decide(this.active)
      if (decision === 'accepted') return this.acceptActive()
      if (decision === 'rejected') {
        this.active.accepted = 'rejected'
        this.active.preRoll = []
        this.active.speech = []
      }
      return zeros()
    }
    const active = this.active
    if (speech) {
      if (active.accepted === 'accepted') return pcm
      if (active.accepted === 'rejected') return zeros()
      active.speech.push(pcm)
      active.speechSamples += pcm.length
      const decision = this.decide(active)
      if (decision === 'accepted') return this.acceptActive()
      if (decision === 'rejected') {
        active.accepted = 'rejected'
        active.preRoll = []
        active.speech = []
        active.speechSamples = 0
      }
      return zeros()
    }
    // VAD has ended the utterance. A short pending command gets one last
    // speaker check; accepted held speech is flushed before the trailing silence.
    let out: Float32Array = zeros()
    if (active.accepted === 'pending' && active.speechSamples >= MIN_DECISION_SAMPLES) {
      const decision = this.decide(active, true)
      if (decision === 'accepted') out = this.acceptActive(zeros())
    }
    this.active = null
    this.preRoll = [pcm]
    return out
  }

  /** Called when the user stops the take: flush a pending accepted utterance. */
  flush(): Float32Array {
    const active = this.active
    if (!active) return new Float32Array(0)
    this.active = null
    if (active.accepted === 'pending' && active.speechSamples >= MIN_DECISION_SAMPLES) {
      if (this.decide(active, true) === 'accepted') {
        this.active = active
        const out = this.acceptActive()
        this.active = null
        return out
      }
    }
    return new Float32Array(0)
  }
}

export interface VoiceprintProfile {
  version: 1
  embedding: number[]
  samples: number
  updatedAt: string
}

export interface VoiceprintStatus {
  /** the local speaker-embedding weights are present */
  modelAvailable: boolean
  /** the local VAD weights are present (otherwise an energy fallback runs) */
  vadAvailable: boolean
  enrolled: boolean
  samples: number
}

export interface PreprocessPaths {
  vadModel: string | null
  speakerModel: string | null
}

function firstExisting(dirs: string[], names: string[]): string | null {
  for (const dir of dirs) {
    for (const name of names) {
      const candidate = join(dir, name)
      if (existsSync(candidate)) return candidate
    }
  }
  return null
}

export function resolvePreprocessPaths(bundledRoot: string, userRoot: string): PreprocessPaths {
  const dirs = [
    ...(bundledRoot ? [join(bundledRoot, 'preprocess')] : []),
    join(userRoot, 'preprocess'),
  ]
  return {
    vadModel: firstExisting(dirs, ['silero_vad.onnx']),
    speakerModel: firstExisting(dirs, [
      '3dspeaker_speech_campplus_sv_zh_en_16k-common_advanced.onnx',
      '3dspeaker_speech_campplus_sv_zh-cn_16k-common.onnx',
      'wespeaker_zh_cnceleb_resnet34.onnx',
    ]),
  }
}

export function readVoiceprintProfile(file: string): VoiceprintProfile | null {
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8')) as Partial<VoiceprintProfile>
    if (raw.version !== 1 || !Array.isArray(raw.embedding) || raw.embedding.length === 0) return null
    const embedding = raw.embedding.map(Number)
    if (!embedding.every((v) => Number.isFinite(v))) return null
    const samples = Number(raw.samples)
    return {
      version: 1,
      embedding,
      samples: Number.isFinite(samples) && samples > 0 ? Math.round(samples) : 1,
      updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : '',
    }
  } catch {
    return null
  }
}

export function voiceprintStatus(
  bundledRoot: string,
  userRoot: string,
  profileFile: string,
): VoiceprintStatus {
  const paths = resolvePreprocessPaths(bundledRoot, userRoot)
  const profile = readVoiceprintProfile(profileFile)
  return {
    modelAvailable: paths.speakerModel !== null,
    vadAvailable: paths.vadModel !== null,
    enrolled: profile !== null && profile.embedding.length > 0,
    samples: profile?.samples ?? 0,
  }
}

function resampleTo16k(pcm: Float32Array, sampleRate: number): Float32Array {
  if (sampleRate === RATE) return pcm
  const ratio = sampleRate / RATE
  const length = Math.max(1, Math.round(pcm.length / ratio))
  const out = new Float32Array(length)
  for (let i = 0; i < length; i++) {
    const position = i * ratio
    const index = Math.floor(position)
    const next = Math.min(index + 1, pcm.length - 1)
    const fraction = position - index
    out[i] = (pcm[index] ?? 0) * (1 - fraction) + (pcm[next] ?? 0) * fraction
  }
  return out
}

function embeddingFor(modelPath: string, pcm: Float32Array): Float32Array {
  const addon = sherpaAddon()
  const extractor = new addon.SpeakerEmbeddingExtractor({
    model: modelPath,
    numThreads: 1,
    provider: 'cpu',
    debug: 0,
  })
  const stream = extractor.createStream()
  stream.acceptWaveform({ samples: pcm, sampleRate: RATE })
  return normalizeEmbedding(extractor.compute(stream))
}

export function addVoiceprintSample(options: {
  profileFile: string
  speakerModel: string
  pcm: Float32Array
  sampleRate: number
}): { ok: true; embedding: number[]; samples: number } | { ok: false; error: string } {
  const pcm = resampleTo16k(options.pcm, options.sampleRate)
  if (pcm.length < MIN_DECISION_SAMPLES) return { ok: false, error: 'sample too short' }
  let embedding: Float32Array
  try {
    embedding = embeddingFor(options.speakerModel, pcm)
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
  if (!embedding.length || !embedding.some((v) => v !== 0)) {
    return { ok: false, error: 'no usable voiceprint in this sample' }
  }
  const previous = readVoiceprintProfile(options.profileFile)
  let samples = 1
  let averaged = embedding
  if (previous && previous.embedding.length === embedding.length) {
    samples = previous.samples + 1
    const raw = new Float32Array(embedding.length)
    for (let i = 0; i < raw.length; i++) {
      raw[i] =
        (previous.embedding[i]! * previous.samples + embedding[i]!) / samples
    }
    averaged = normalizeEmbedding(raw)
  }
  const profile: VoiceprintProfile = {
    version: 1,
    embedding: Array.from(averaged),
    samples,
    updatedAt: new Date().toISOString(),
  }
  writeJsonAtomic(options.profileFile, profile)
  return { ok: true, embedding: profile.embedding, samples }
}

export function clearVoiceprintProfile(profileFile: string): void {
  rmSync(profileFile, { force: true })
}

export function createVoiceGate(options: {
  settings: AiVoiceInputSettings
  bundledRoot: string
  userRoot: string
  profileFile: string
}): VoiceGate {
  const paths = resolvePreprocessPaths(options.bundledRoot, options.userRoot)
  const addon = sherpaAddon()
  let vad: VoiceGateVad
  if (paths.vadModel) {
    const detector = new addon.Vad(
      {
        sileroVad: {
          model: paths.vadModel,
          threshold: 0.5,
          minSilenceDuration: 0.35,
          minSpeechDuration: 0.2,
          windowSize: 512,
          maxSpeechDuration: 15,
        },
        sampleRate: RATE,
        numThreads: 1,
        provider: 'cpu',
        debug: 0,
      },
      30,
    )
    vad = {
      accept: (pcm) => {
        detector.acceptWaveform(pcm)
        return detector.isDetected()
      },
    }
  } else {
    const energy = createSpeechGate({ absolute: 0.012, factor: 2.5 })
    vad = { accept: (pcm) => energy.push(frameRms(pcm)) }
  }
  const profile = options.settings.speakerGate ? readVoiceprintProfile(options.profileFile) : null
  const reference = profile ? normalizeEmbedding(profile.embedding) : null
  let embed: VoiceGateOptions['embed']
  if (paths.speakerModel && reference) {
    const extractor = new addon.SpeakerEmbeddingExtractor({
      model: paths.speakerModel,
      numThreads: 1,
      provider: 'cpu',
      debug: 0,
    })
    embed = (pcm) => {
      const stream = extractor.createStream()
      stream.acceptWaveform({ samples: pcm, sampleRate: RATE })
      return normalizeEmbedding(extractor.compute(stream))
    }
  }
  return new VoiceGate({
    vad,
    speakerGate: options.settings.speakerGate,
    mode: options.settings.speakerGateMode,
    reference,
    embed,
  })
}

/** Apply the same VAD / target-speaker gate to a one-shot recorded take. */
export function gateTakePcm(options: {
  settings: AiVoiceInputSettings
  bundledRoot: string
  userRoot: string
  profileFile: string
  pcm: Float32Array
  sampleRate: number
}): Float32Array {
  if (options.sampleRate !== RATE || options.pcm.length === 0) return options.pcm
  const gate = createVoiceGate({
    settings: options.settings,
    bundledRoot: options.bundledRoot,
    userRoot: options.userRoot,
    profileFile: options.profileFile,
  })
  const parts: Float32Array[] = []
  for (let start = 0; start < options.pcm.length; start += 4000) {
    const out = gate.push(options.pcm.subarray(start, Math.min(options.pcm.length, start + 4000)))
    if (out.length > 0) parts.push(out)
  }
  const tail = gate.flush()
  if (tail.length > 0) parts.push(tail)
  const parts_ = parts
  let total = 0
  for (const part of parts_) total += part.length
  const result = new Float32Array(total)
  let offset = 0
  for (const part of parts_) {
    result.set(part, offset)
    offset += part.length
  }
  return result
}
