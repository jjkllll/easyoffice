import type { AgentRequestMetrics } from './loop'

export interface RequestMetricsStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem?(key: string): void
}

export interface StoredRequestMetrics extends AgentRequestMetrics {
  at: number
}

export const MAX_REQUEST_METRICS = 50
export const MAX_REQUEST_METRICS_BYTES = 16384

/** Per-app task request-metrics store keyed by document scope. */
export function createRequestMetrics(appKey: string) {
  const prefix = `easyoffice.${appKey}.requestMetrics.v1:`
  const storageKey = (scope?: string | null): string =>
    prefix + (typeof scope === 'string' && scope.trim() ? scope.trim() : 'untitled')
  const bounded = (list: readonly StoredRequestMetrics[]): StoredRequestMetrics[] => {
    const out = [...list].sort((a, b) => a.at - b.at).slice(-MAX_REQUEST_METRICS)
    while (out.length > 0 && JSON.stringify(out).length > MAX_REQUEST_METRICS_BYTES) out.shift()
    return out
  }
  const record = (
    storage: RequestMetricsStorage,
    scope: string | null | undefined,
    metrics: AgentRequestMetrics,
    at = Date.now(),
  ): void => {
    try {
      const key = storageKey(scope)
      const previous = storage.getItem(key)
      let list: StoredRequestMetrics[] = []
      if (previous && previous.length <= 262144) {
        const parsed = JSON.parse(previous)
        if (Array.isArray(parsed)) {
          list = parsed.filter((item): item is StoredRequestMetrics =>
            Boolean(item && typeof item === 'object'),
          )
        }
      }
      list = bounded([...list, { ...metrics, at }])
      storage.setItem(key, JSON.stringify(list))
    } catch {
      // metrics are diagnostic only
    }
  }
  const read = (storage: RequestMetricsStorage, scope?: string | null): StoredRequestMetrics[] => {
    try {
      const raw = storage.getItem(storageKey(scope))
      if (!raw || raw.length > 262144) return []
      const parsed = JSON.parse(raw)
      return Array.isArray(parsed)
        ? parsed.filter((item): item is StoredRequestMetrics =>
            Boolean(item && typeof item === 'object' && typeof item.at === 'number'),
          )
        : []
    } catch {
      return []
    }
  }
  const clear = (storage: RequestMetricsStorage, scope?: string | null): void => {
    try {
      storage.removeItem?.(storageKey(scope))
    } catch {
      // metrics are diagnostic only
    }
  }
  const rebind = (
    storage: RequestMetricsStorage,
    from: string | null | undefined,
    to: string | null | undefined,
  ): void => {
    const source = typeof from === 'string' ? from.trim() : ''
    const target = typeof to === 'string' ? to.trim() : ''
    if (!source || !target || source === target) return
    try {
      const merged = bounded([...read(storage, target), ...read(storage, source)])
      if (merged.length > 0) storage.setItem(storageKey(target), JSON.stringify(merged))
      storage.removeItem?.(storageKey(source))
    } catch {
      // metrics are diagnostic only
    }
  }
  return { record, read, clear, rebind }
}

export function formatRequestMetrics(metrics: AgentRequestMetrics): string {
  return (
    '≈' + metrics.requestTokensEstimate + ' tokens: system ' + metrics.systemTokens +
    ', tools ' + metrics.toolSchemaTokens + ' (' + metrics.toolCount + ' tools)' +
    ', history ' + metrics.historyTokens + ' (' + metrics.historyMessages + ' msgs)' +
    ', images ' + metrics.imageCount +
    ', ephemeral context ' + metrics.ephemeralContextChars + ' chars'
  )
}
