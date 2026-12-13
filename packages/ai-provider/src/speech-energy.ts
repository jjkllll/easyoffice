/**
 * Energy gate for dictation. Streaming ASR models happily "recognize" noise:
 * the first real run in a quiet room produced "遣他又" out of room tone, so a
 * take with no speech must never reach the text box or the cloud.
 *
 * Frames of 30 ms; a take counts as speech when at least 2% of its frames are
 * above the RMS threshold (and at least three frames, so a single click does
 * not pass). The threshold is deliberately conservative: normal speech close
 * to the microphone sits far above it.
 */
export interface SpeechEnergyOptions {
  /** RMS above which a 30 ms frame counts as speech (default 0.015 ≈ -36 dBFS) */
  threshold?: number
  /** share of frames that must be loud (default 0.02) */
  minRatio?: number
}

export function frameRms(pcm: Float32Array): number {
  if (pcm.length === 0) return 0
  let sum = 0
  for (let i = 0; i < pcm.length; i++) {
    const value = pcm[i]!
    sum += value * value
  }
  return Math.sqrt(sum / pcm.length)
}

/** 20th percentile of the frame RMS values: the room's floor, not its peaks. */
function noiseFloor(values: number[]): number {
  if (values.length === 0) return 0
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.floor(sorted.length * 0.2)] ?? 0
}

export function hasSpeechEnergy(
  pcm: Float32Array,
  sampleRate: number,
  options: SpeechEnergyOptions = {},
): boolean {
  if (pcm.length === 0) return false
  const frame = Math.max(1, Math.round(sampleRate * 0.03))
  const minRatio = options.minRatio ?? 0.02
  const framesRms: number[] = []
  for (let start = 0; start + frame <= pcm.length; start += frame) {
    let sum = 0
    for (let i = 0; i < frame; i++) {
      const value = pcm[start + i]!
      sum += value * value
    }
    framesRms.push(Math.sqrt(sum / frame))
  }
  if (framesRms.length === 0) return false
  // adaptive floor: a fan or an air conditioner sits above any fixed constant,
  // so speech has to stand out from this take's own quietest frames
  const floor = noiseFloor(framesRms)
  const threshold = options.threshold ?? Math.max(0.02, floor * 2.5)
  let loud = 0
  for (const rms of framesRms) if (rms > threshold) loud++
  return loud >= Math.max(3, Math.floor(framesRms.length * minRatio))
}

/**
 * Streaming version of the same idea: called once per captured chunk with its
 * RMS, learns the room floor between utterances and answers "is this speech?".
 */
export interface SpeechGate {
  push(rms: number): boolean
  floor(): number
}

export function createSpeechGate(options?: {
  /** absolute floor for a digital-silence room (default 0.02) */
  absolute?: number
  /** how far above the noise floor speech must sit (default 2.5x) */
  factor?: number
}): SpeechGate {
  const absolute = options?.absolute ?? 0.02
  const factor = options?.factor ?? 2.5
  let floor: number | null = null
  return {
    push(rms: number): boolean {
      if (floor === null) {
        // first chunk is the calibration sample; never treated as speech
        floor = rms
        return false
      }
      const speech = rms > Math.max(absolute, floor * factor)
      if (!speech) floor = floor * 0.95 + rms * 0.05
      return speech
    },
    floor: () => floor ?? 0,
  }
}

/** Cheap per-chunk test used while streaming (peak, not RMS). */
export function chunkHasSpeech(pcm: Float32Array, threshold = 0.03): boolean {
  for (let i = 0; i < pcm.length; i++) {
    if (Math.abs(pcm[i]!) > threshold) return true
  }
  return false
}
