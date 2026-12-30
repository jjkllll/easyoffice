import type { EmbeddingProfile, EmbeddingProvider } from './types'

/**
 * Embedding providers for the knowledge base. Both providers normalise to unit
 * vectors (cosine = dot product) and validate response shape before returning.
 */

export function normalizeVector(values: ArrayLike<number>): Float32Array {
  const n = values.length
  if (n === 0) throw new Error('embedding vector is empty')
  const out = new Float32Array(n)
  let sum = 0
  for (let i = 0; i < n; i++) {
    const v = Number(values[i])
    if (!Number.isFinite(v)) throw new Error('embedding vector contains a non-finite value')
    out[i] = v
    sum += v * v
  }
  const norm = Math.sqrt(sum)
  if (!Number.isFinite(norm) || norm === 0) throw new Error('embedding vector has zero norm')
  for (let i = 0; i < n; i++) out[i] = out[i]! / norm
  return out
}

export function prefixedTexts(
  texts: readonly string[],
  kind: 'query' | 'doc',
  profile: EmbeddingProfile,
): string[] {
  const prefix = kind === 'query' ? (profile.queryPrefix ?? '') : (profile.docPrefix ?? '')
  return texts.map((text) => prefix + text)
}

export interface OpenAiEmbeddingOptions {
  /** base URL including /v1 (or a full .../embeddings URL) */
  baseUrl: string
  apiKey?: string
  model: string
  profile: EmbeddingProfile
  timeoutMs?: number
  /** injectable for unit tests */
  fetchImpl?: typeof fetch
}

/** OpenAI-compatible /v1/embeddings endpoint (local server or self-hosted/cloud opt-in). */
export class OpenAiCompatibleEmbeddingProvider implements EmbeddingProvider {
  readonly profile: EmbeddingProfile
  private readonly url: string
  private readonly apiKey: string
  private readonly model: string
  private readonly timeoutMs: number
  private readonly fetchImpl: typeof fetch

  constructor(options: OpenAiEmbeddingOptions) {
    this.profile = options.profile
    this.model = options.model
    this.apiKey = options.apiKey ?? ''
    this.timeoutMs = options.timeoutMs ?? 60_000
    this.fetchImpl = options.fetchImpl ?? fetch
    const base = options.baseUrl.trim().replace(/\/+$/, '')
    if (!base) throw new Error('embedding endpoint base URL is empty')
    this.url = base.endsWith('/embeddings') ? base : `${base}/embeddings`
  }

  async embed(
    texts: readonly string[],
    kind: 'query' | 'doc',
    signal?: AbortSignal,
  ): Promise<Float32Array[]> {
    if (texts.length === 0) return []
    const timeout = AbortSignal.timeout(this.timeoutMs)
    const combined = signal ? AbortSignal.any([signal, timeout]) : timeout
    const headers: Record<string, string> = { 'Content-Type': 'application/json' }
    if (this.apiKey) headers.Authorization = `Bearer ${this.apiKey}`
    const response = await this.fetchImpl(this.url, {
      method: 'POST',
      headers,
      body: JSON.stringify({ model: this.model, input: prefixedTexts(texts, kind, this.profile) }),
      signal: combined,
    })
    if (!response.ok) throw new Error(`embedding endpoint returned HTTP ${response.status}`)
    const body = (await response.json()) as {
      data?: Array<{ embedding?: unknown; index?: unknown }>
    }
    const rows = Array.isArray(body.data) ? [...body.data] : []
    if (rows.length !== texts.length) {
      throw new Error(`embedding endpoint returned ${rows.length} rows for ${texts.length} inputs`)
    }
    rows.sort((a, b) => Number(a.index ?? 0) - Number(b.index ?? 0))
    return rows.map((row) => {
      if (!Array.isArray(row.embedding)) throw new Error('embedding row has no vector')
      if (row.embedding.length !== this.profile.dims) {
        throw new Error(
          `embedding dimension ${row.embedding.length} does not match profile ${this.profile.dims}`,
        )
      }
      return normalizeVector(row.embedding.map(Number))
    })
  }
}

export interface LocalLlamaEmbeddingDeps {
  profile: EmbeddingProfile
  /** start or reuse the local embedding slot; called once before the first request */
  ensureRuntime: () => Promise<void>
  /** raw vectors from the running llama-server (normalisation happens here either way) */
  embedRaw: (texts: readonly string[], signal?: AbortSignal) => Promise<Float32Array[]>
}

/** Adapter for the in-app llama.cpp embedding slot (local-models runtime). */
export class LocalLlamaEmbeddingProvider implements EmbeddingProvider {
  readonly profile: EmbeddingProfile
  private ready: Promise<void> | null = null

  constructor(private readonly deps: LocalLlamaEmbeddingDeps) {
    this.profile = deps.profile
  }

  private ensure(): Promise<void> {
    if (!this.ready) {
      this.ready = this.deps.ensureRuntime().catch((error) => {
        this.ready = null
        throw error
      })
    }
    return this.ready
  }

  /** Start the runtime without embedding anything (used by auto-start). */
  async warmUp(): Promise<void> {
    await this.ensure()
  }

  async embed(
    texts: readonly string[],
    kind: 'query' | 'doc',
    signal?: AbortSignal,
  ): Promise<Float32Array[]> {
    if (texts.length === 0) return []
    await this.ensure()
    let raw: Float32Array[]
    try {
      raw = await this.deps.embedRaw(prefixedTexts(texts, kind, this.profile), signal)
    } catch (error) {
      // the runtime may have exited; let the next call start it again
      this.ready = null
      throw error
    }
    if (raw.length !== texts.length) {
      throw new Error(`embedding runtime returned ${raw.length} vectors for ${texts.length} inputs`)
    }
    return raw.map((vec) => {
      if (vec.length !== this.profile.dims) {
        throw new Error(`embedding dimension ${vec.length} does not match profile ${this.profile.dims}`)
      }
      return normalizeVector(vec)
    })
  }
}
