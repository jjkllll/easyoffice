import type { AgentRequestMetrics } from '@easyoffice/agent-core'

export interface RequestMetricsStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem?(key: string): void
}

export const SHEETS_REQUEST_METRICS_KEY_PREFIX = 'easyoffice.sheets.requestMetrics.v1:'
export const MAX_REQUEST_METRICS = 50
export const MAX_REQUEST_METRICS_BYTES = 16384

export interface StoredRequestMetrics extends AgentRequestMetrics {
  at: number
}

function storageKey(filePath?: string | null): string {
  return SHEETS_REQUEST_METRICS_KEY_PREFIX + (typeof filePath === 'string' && filePath.trim() ? filePath.trim() : 'untitled')
}

function boundedMetrics(list: readonly StoredRequestMetrics[]): StoredRequestMetrics[] {
  const out = [...list].sort((a, b) => a.at - b.at).slice(-MAX_REQUEST_METRICS)
  while (out.length > 0 && JSON.stringify(out).length > MAX_REQUEST_METRICS_BYTES) out.shift()
  return out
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
    if (previous && previous.length <= 262144) {
      const parsed = JSON.parse(previous)
      if (Array.isArray(parsed)) list = parsed.filter((item): item is StoredRequestMetrics => Boolean(item && typeof item === 'object'))
    }
    list = boundedMetrics([...list, { ...metrics, at }])
    storage.setItem(key, JSON.stringify(list))
  } catch {
    // metrics are diagnostic only
  }
}

export function readRequestMetrics(storage: RequestMetricsStorage, filePath?: string | null): StoredRequestMetrics[] {
  try {
    const raw = storage.getItem(storageKey(filePath))
    if (!raw || raw.length > 262144) return []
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
    const merged = boundedMetrics([
      ...readRequestMetrics(storage, target),
      ...readRequestMetrics(storage, source),
    ])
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
