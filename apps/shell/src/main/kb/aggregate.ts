import type { KbSearchResult } from './search'

export interface KbSearchSourceHits {
  sourceId: string
  sourceLabel: string
  hits: KbSearchResult[]
}

/**
 * Reciprocal-rank fusion across local and LAN sources. Same content_hash is
 * collapsed to one result while keeping its accumulated RRF score; the local
 * source wins representative ties so reads/citations stay local when possible.
 */
export function fuseSearchSources(
  sources: readonly KbSearchSourceHits[],
  limit: number,
  localSourceId = 'local',
): KbSearchResult[] {
  const entries = new Map<
    string,
    { hit: KbSearchResult; score: number; local: boolean; order: number }
  >()
  let order = 0
  for (const source of sources) {
    source.hits.forEach((hit, index) => {
      const key = hit.contentHash && hit.contentHash.length > 0
        ? 'h:' + hit.contentHash
        : 'p:' + source.sourceId + ':' + (hit.docId ?? hit.path)
      const contribution = 1 / (60 + index + 1)
      const existing = entries.get(key)
      if (existing) {
        existing.score += contribution
        if (source.sourceId === localSourceId && !existing.local) {
          existing.hit = { ...hit, sourceLabel: hit.sourceLabel ?? source.sourceLabel }
          existing.local = true
        }
      } else {
        entries.set(key, {
          hit: {
            ...hit,
            sourceLabel: hit.sourceLabel ?? source.sourceLabel,
          },
          score: contribution,
          local: source.sourceId === localSourceId,
          order: order++,
        })
      }
    })
  }
  return [...entries.values()]
    .sort((a, b) => b.score - a.score || Number(b.local) - Number(a.local) || a.order - b.order)
    .slice(0, Math.max(1, Math.min(20, Math.floor(limit))))
    .map((entry) => ({ ...entry.hit, score: entry.score }))
}

export function shouldFanOut(
  scope: 'auto' | 'local' | 'lan',
  bestSim: number | null,
  minScore: number,
  hasPeers: boolean,
): boolean {
  if (!hasPeers || scope === 'local') return false
  if (scope === 'lan') return true
  return bestSim === null || bestSim < minScore
}
