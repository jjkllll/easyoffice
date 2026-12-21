import {
  FREE_TOKEN_MODEL_ID,
  type FreeTokenCatalog,
  type FreeTokenProvider,
} from '../shared/free-tokens-api'

export interface ChatCandidate {
  providerId: string
  providerName: string
  model: string
  baseUrl: string
  apiKey: string
}

export interface AttemptFailure {
  providerId: string
  model: string
  status: number | null
  message: string
}

export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>

export class FreePoolError extends Error {
  readonly status: number
  readonly attempts: AttemptFailure[]
  constructor(message: string, status: number, attempts: AttemptFailure[]) {
    super(message)
    this.name = 'FreePoolError'
    this.status = status
    this.attempts = attempts
  }
}

export function isHttpsUrl(value: unknown): value is string {
  if (typeof value !== 'string' || !value.trim()) return false
  try {
    const url = new URL(value.trim())
    return url.protocol === 'https:' && !url.username && !url.password
  } catch {
    return false
  }
}

/** defaultModel first, then the rest of the advertised free models (deduped). */
export function providerModelOrder(provider: FreeTokenProvider): string[] {
  const models = [...new Set((provider.models ?? []).map((m) => String(m).trim()).filter(Boolean))]
  const preferred = (provider.defaultModel ?? '').trim()
  if (preferred && models.includes(preferred)) {
    return [preferred, ...models.filter((m) => m !== preferred)]
  }
  return models
}

/**
 * Build the ordered candidate list for one chat request.
 * - only enabled, OpenAI-compatible providers with an HTTPS baseUrl and an imported key;
 * - catalog order = ascending sortOrder (then id); models = defaultModel first;
 * - a request naming one of the catalog's free model ids tries only providers offering it;
 *   anything else (including 'auto') is automatic routing across all candidates.
 */
export function buildChatCandidates(
  catalog: FreeTokenCatalog,
  keys: Record<string, string>,
  requestedModel: string | undefined,
): ChatCandidate[] {
  const requested = (requestedModel ?? '').trim()
  const autoAliases = new Set([FREE_TOKEN_MODEL_ID, 'free', '免费模型（自动）', ''])
  const explicit = autoAliases.has(requested) ? null : requested
  const providers = [...(catalog.providers ?? [])]
    .filter((p) => p.enabled && p.protocol === 'openai-compatible' && isHttpsUrl(p.baseUrl))
    .sort(
      (a, b) => (Number(a.sortOrder) || 0) - (Number(b.sortOrder) || 0) || a.id.localeCompare(b.id),
    )

  if (explicit) {
    const specific: ChatCandidate[] = []
    for (const provider of providers) {
      const apiKey = keys[provider.id]
      if (!apiKey) continue
      if (!provider.models.includes(explicit)) continue
      specific.push({
        providerId: provider.id,
        providerName: provider.name,
        model: explicit,
        baseUrl: provider.baseUrl.replace(/\/+$/, ''),
        apiKey,
      })
    }
    if (specific.length > 0) return specific
  }

  const out: ChatCandidate[] = []
  for (const provider of providers) {
    const apiKey = keys[provider.id]
    if (!apiKey) continue
    for (const model of providerModelOrder(provider)) {
      out.push({
        providerId: provider.id,
        providerName: provider.name,
        model,
        baseUrl: provider.baseUrl.replace(/\/+$/, ''),
        apiKey,
      })
    }
  }
  return out
}

function errorMessageFromBody(text: string): string {
  const trimmed = text.trim()
  if (!trimmed) return 'empty error body'
  try {
    const parsed = JSON.parse(trimmed) as {
      error?: { message?: unknown } | string
      message?: unknown
    }
    if (typeof parsed.error === 'string' && parsed.error) return parsed.error
    if (
      parsed.error &&
      typeof parsed.error === 'object' &&
      typeof parsed.error.message === 'string'
    ) {
      return parsed.error.message
    }
    if (typeof parsed.message === 'string' && parsed.message) return parsed.message
  } catch {
    // plain text error
  }
  return trimmed.slice(0, 400)
}

export interface CallUpstreamOptions {
  candidates: ChatCandidate[]
  body: Record<string, unknown>
  fetchImpl?: FetchLike
  signal?: AbortSignal
  isCooling?: (candidate: ChatCandidate) => boolean
  onFailure?: (candidate: ChatCandidate, status: number | null, message: string) => void
  onSuccess?: (candidate: ChatCandidate) => void
}

/**
 * Try candidates in order until one answers 2xx. Non-cooling providers go first;
 * if every candidate is cooling they are still tried (a cooldown must never
 * hard-lock the pool). 429/401/403/5xx/network errors move on to the next one.
 */
export async function callFirstUsableUpstream(
  opts: CallUpstreamOptions,
): Promise<{ candidate: ChatCandidate; response: Response }> {
  const fetchImpl = opts.fetchImpl ?? ((input, init) => fetch(input, init))
  const isCooling = opts.isCooling ?? (() => false)
  const ordered = opts.isCooling
    ? [...opts.candidates].sort((a, b) => Number(isCooling(a)) - Number(isCooling(b)))
    : [...opts.candidates]
  const attempts: AttemptFailure[] = []
  for (const candidate of ordered) {
    const url = `${candidate.baseUrl}/chat/completions`
    const init: RequestInit = {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${candidate.apiKey}`,
        Accept: opts.body.stream ? 'text/event-stream' : 'application/json',
      },
      body: JSON.stringify({ ...opts.body, model: candidate.model }),
      ...(opts.signal ? { signal: opts.signal } : {}),
    }
    try {
      const response = await fetchImpl(url, init)
      if (response.ok) {
        opts.onSuccess?.(candidate)
        return { candidate, response }
      }
      const text = await response.text().catch(() => '')
      const message = errorMessageFromBody(text)
      const failure: AttemptFailure = {
        providerId: candidate.providerId,
        model: candidate.model,
        status: response.status,
        message,
      }
      attempts.push(failure)
      opts.onFailure?.(candidate, response.status, message)
    } catch (err) {
      if (opts.signal?.aborted) {
        throw new FreePoolError('请求已取消', 499, attempts)
      }
      const message = String((err as Error)?.message ?? err).slice(0, 300)
      attempts.push({
        providerId: candidate.providerId,
        model: candidate.model,
        status: null,
        message,
      })
      opts.onFailure?.(candidate, null, message)
    }
  }
  const last = attempts[attempts.length - 1]
  const status = last?.status && last.status >= 400 ? last.status : 502
  const summary = attempts
    .slice(-4)
    .map((a) => `${a.providerId}${a.status ? ` HTTP ${a.status}` : ''}: ${a.message.slice(0, 120)}`)
    .join('；')
  throw new FreePoolError(
    attempts.length === 0
      ? '免费池中没有可用的候选模型'
      : `全部免费来源均失败（${attempts.length} 次尝试）：${summary}`,
    attempts.length === 0 ? 400 : status,
    attempts,
  )
}

/** 将上游错误/失败尝试转成渲染端可读的一段话（不含密钥）。 */
export function describeFreePoolError(err: unknown): string {
  if (err instanceof FreePoolError) return err.message
  return String((err as Error)?.message ?? err)
}
