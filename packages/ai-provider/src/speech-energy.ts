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

export function hasSpeechEnergy(
  pcm: Float32Array,
  sampleRate: number,
  options: SpeechEnergyOptions = {},
): boolean {
  if (pcm.length === 0) return false
  const frame = Math.max(1, Math.round(sampleRate * 0.03))
  const threshold = options.threshold ?? 0.015
  const minRatio = options.minRatio ?? 0.02
  let loud = 0
  let frames = 0
  for (let start = 0; start + frame <= pcm.length; start += frame) {
    let sum = 0
    for (let i = 0; i < frame; i++) {
      const value = pcm[start + i]!
      sum += value * value
    }
    if (Math.sqrt(sum / frame) > threshold) loud++
    frames++
  }
  return loud >= Math.max(3, Math.floor(frames * minRatio))
}

/** Cheap per-chunk test used while streaming (peak, not RMS). */
export function chunkHasSpeech(pcm: Float32Array, threshold = 0.03): boolean {
  for (let i = 0; i < pcm.length; i++) {
    if (Math.abs(pcm[i]!) > threshold) return true
  }
  return false
}
