/** Decide whether the microphone is dominated by system playback (speaker leakage). */

/** reference loudness below which playback is effectively silent */
export const MEDIA_REFERENCE_MIN_RMS = 0.004
/** microphone level must be well below the digital reference to be residual playback */
export const MEDIA_LEVEL_RATIO = 0.9
/** envelope correlation needed before suppressing; headphones+speech stays uncorrelated */
export const MEDIA_CORRELATION_MIN = 0.65

export function rollingCorrelation(
  mic: readonly number[],
  reference: readonly number[],
): number | null {
  const n = Math.min(mic.length, reference.length)
  if (n < 4) return null
  const startA = mic.length - n
  const startB = reference.length - n
  let meanA = 0
  let meanB = 0
  for (let i = 0; i < n; i++) {
    meanA += mic[startA + i] ?? 0
    meanB += reference[startB + i] ?? 0
  }
  meanA /= n
  meanB /= n
  let covariance = 0
  let varianceA = 0
  let varianceB = 0
  for (let i = 0; i < n; i++) {
    const a = (mic[startA + i] ?? 0) - meanA
    const b = (reference[startB + i] ?? 0) - meanB
    covariance += a * b
    varianceA += a * a
    varianceB += b * b
  }
  if (varianceA < 1e-12 || varianceB < 1e-12) return null
  return covariance / Math.sqrt(varianceA * varianceB)
}

export function isMediaDominated(
  micRms: number,
  referenceRms: number,
  micHistory: readonly number[],
  referenceHistory: readonly number[],
): boolean {
  if (!Number.isFinite(referenceRms) || referenceRms < MEDIA_REFERENCE_MIN_RMS) return false
  if (!Number.isFinite(micRms) || micRms >= referenceRms * MEDIA_LEVEL_RATIO) return false
  const correlation = rollingCorrelation(micHistory, referenceHistory)
  return correlation !== null && correlation >= MEDIA_CORRELATION_MIN
}
