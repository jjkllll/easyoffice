import type { KbMergeSettings } from './types'

/** Cosine on unit vectors is the dot product (providers normalise on write). */
export function cosine(a: Float32Array, b: Float32Array): number {
  if (a.length !== b.length || a.length === 0) return 0
  let dot = 0
  for (let i = 0; i < a.length; i++) dot += a[i]! * b[i]!
  return dot
}

export interface DocSimilarity {
  docSim: number
  coverAB: number
  coverBA: number
  chunkSimThreshold: number
}

/**
 * Symmetric document similarity over chunk vectors:
 *   0.5 * (mean_i max_j cos(a_i,b_j) + mean_j max_i cos(a_i,b_j))
 * Coverage is the fraction of each document's chunks that find a partner at or
 * above the chunk threshold; a revision adding/removing chunks keeps a high mean.
 */
export function documentSimilarity(
  a: readonly Float32Array[],
  b: readonly Float32Array[],
  chunkSimThreshold: number,
): DocSimilarity {
  if (a.length === 0 || b.length === 0) {
    return { docSim: 0, coverAB: 0, coverBA: 0, chunkSimThreshold }
  }
  const match = (from: readonly Float32Array[], to: readonly Float32Array[]): { mean: number; cover: number } => {
    let total = 0
    let covered = 0
    for (const vec of from) {
      let best = -Infinity
      for (const other of to) {
        const value = cosine(vec, other)
        if (value > best) best = value
      }
      total += best
      if (best >= chunkSimThreshold) covered++
    }
    return { mean: total / from.length, cover: covered / from.length }
  }
  const ab = match(a, b)
  const ba = match(b, a)
  return {
    docSim: 0.5 * (ab.mean + ba.mean),
    coverAB: ab.cover,
    coverBA: ba.cover,
    chunkSimThreshold,
  }
}

export function passesMergePolicy(
  similarity: DocSimilarity,
  lexSim: number,
  settings: KbMergeSettings,
): boolean {
  if (!settings.enabled) return false
  return (
    similarity.docSim >= settings.docSimThreshold &&
    similarity.coverAB >= settings.coverageThreshold &&
    similarity.coverBA >= settings.coverageThreshold &&
    lexSim >= settings.lexThreshold
  )
}