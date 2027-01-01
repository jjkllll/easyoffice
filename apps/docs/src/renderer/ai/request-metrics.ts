import type { AgentRequestMetrics } from '@easyoffice/agent-core'

export interface RequestMetricsStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem?(key: string): void
}

export const DOCS_REQUEST_METRICS_KEY_PREFIX = 'easyoffice.docs.requestMetrics.v1:'
export const MAX_REQUEST_METRICS = 50

export interface StoredRequestMetrics extends AgentRequestMetrics {
  at: number
}

function storageKey(filePath?: string | null): string {
  return DOCS_REQUEST_METRICS_KEY_PREFIX + (typeof filePath === 'string' && filePath.trim() ? filePath.trim() : 'untitled')
}

export function recordRequestMetrics(
  storage: RequestMetricsStorage,
  filePath: string | null | undefined,
  metrics: AgentRequestMetrics,
  at = Date.now(),
): void {
  try {
    const key = storageKey(filePath)
    const previous = storage.getItem(key)
    let list: StoredRequestMetrics[] = []
    if (previous) {
      const parsed = JSON.parse(previous)
      if (Array.isArray(parsed)) list = parsed.filter((item): item is StoredRequestMetrics => Boolean(item && typeof item === 'object'))
    }
    list.push({ ...metrics, at })
    storage.setItem(key, JSON.stringify(list.slice(-MAX_REQUEST_METRICS)))
  } catch {
    // metrics are diagnostic only
  }
}

export function readRequestMetrics(storage: RequestMetricsStorage, filePath?: string | null): StoredRequestMetrics[] {
  try {
    const raw = storage.getItem(storageKey(filePath))
    if (!raw) return []
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed)
      ? parsed.filter((item): item is StoredRequestMetrics => Boolean(item && typeof item === 'object' && typeof item.at === 'number'))
      : []
  } catch {
    return []
  }
}

/** Carry an unsaved document's diagnostic log to its file path after first save. */
export function rebindRequestMetrics(
  storage: RequestMetricsStorage,
  from: string | null | undefined,
  to: string | null | undefined,
): void {
  const source = typeof from === 'string' ? from.trim() : ''
  const target = typeof to === 'string' ? to.trim() : ''
  if (!source || !target || source === target) return
  try {
    const merged = [...readRequestMetrics(storage, target), ...readRequestMetrics(storage, source)]
      .sort((a, b) => a.at - b.at)
      .slice(-MAX_REQUEST_METRICS)
    if (merged.length > 0) storage.setItem(storageKey(target), JSON.stringify(merged))
    storage.removeItem?.(storageKey(source))
  } catch {
    // metrics are diagnostic only
  }
}

export function clearStoredRequestMetrics(storage: RequestMetricsStorage, filePath?: string | null): void {
  try {
    storage.removeItem?.(storageKey(filePath))
  } catch {
    // metrics are diagnostic only
  }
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
