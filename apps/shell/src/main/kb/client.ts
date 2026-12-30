import { deriveAuthToken } from './auth'
import type { KbHostHit, KbHostInfo, KbHostSearchResult } from './host'
import type { KbHostFile, KbHostText } from './search'
import { encodeVectorBase64 } from './vectors'

export interface KbRemoteClientOptions {
  /** base URL like http://192.168.1.5:8473 */
  baseUrl: string
  key: string
  timeoutMs?: number
  fetchImpl?: typeof fetch
}

export interface KbRemoteSearchInput {
  q: string
  limit: number
  queryVector?: Float32Array | null
  modelId?: string
  dims?: number
  revision?: string
}

export interface KbRemoteSearchHit extends KbHostHit {}

/** HTTP client for a LAN KB peer (/kb/v1/*). Validates response shapes before use. */
export class KbRemoteClient {
  private readonly baseUrl: string
  private readonly token: string
  private readonly timeoutMs: number
  private readonly fetchImpl: typeof fetch

  constructor(options: KbRemoteClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '')
    this.token = options.key ? deriveAuthToken(options.key) : ''
    this.timeoutMs = options.timeoutMs ?? 1200
    this.fetchImpl = options.fetchImpl ?? fetch
  }

  private async request(path: string, init: RequestInit = {}, timeoutMs = this.timeoutMs): Promise<Response> {
    if (!this.token) throw new Error('team key is not configured')
    const timeout = AbortSignal.timeout(Math.max(1, timeoutMs))
    const signal = init.signal ? AbortSignal.any([init.signal, timeout]) : timeout
    const headers = new Headers(init.headers)
    headers.set('Authorization', 'Bearer ' + this.token)
    const response = await this.fetchImpl(this.baseUrl + path, { ...init, headers, signal })
    if (!response.ok) {
      let message = 'peer returned HTTP ' + response.status
      try {
        const body = (await response.json()) as { error?: { message?: string } }
        if (body?.error?.message) message = String(body.error.message)
      } catch {
        // keep status message
      }
      throw new Error(message)
    }
    return response
  }

  private async json<T>(path: string, init: RequestInit = {}, timeoutMs = this.timeoutMs): Promise<T> {
    const response = await this.request(path, init, timeoutMs)
    return (await response.json()) as T
  }

  async info(): Promise<KbHostInfo> {
    const info = await this.json<KbHostInfo>('/kb/v1/info')
    if (!info || typeof info !== 'object') throw new Error('peer returned an invalid info reply')
    return info
  }

  async files(offset = 0, limit = 200): Promise<{ docs: KbHostFile[]; total: number }> {
    const result = await this.json<{ docs?: unknown; total?: unknown }>(
      '/kb/v1/files?offset=' + encodeURIComponent(String(offset)) + '&limit=' + encodeURIComponent(String(limit)),
    )
    if (!result || !Array.isArray(result.docs)) throw new Error('peer returned an invalid file list')
    return { docs: result.docs as KbHostFile[], total: Number(result.total) || result.docs.length }
  }

  async search(input: KbRemoteSearchInput): Promise<KbHostSearchResult> {
    const body: Record<string, unknown> = {
      q: input.q,
      limit: input.limit,
    }
    if (input.queryVector && input.queryVector.length > 0) {
      body.queryVector = encodeVectorBase64(input.queryVector)
      if (input.modelId !== undefined) body.modelId = input.modelId
      if (input.dims !== undefined) body.dims = input.dims
      if (input.revision !== undefined) body.revision = input.revision
    }
    const result = await this.json<KbHostSearchResult>('/kb/v1/search', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    if (!result || !Array.isArray(result.hits)) throw new Error('peer returned an invalid search reply')
    result.hits = result.hits.filter((hit): hit is KbHostHit => {
      return Boolean(
        hit &&
          typeof hit === 'object' &&
          typeof hit.docId === 'string' &&
          hit.docId &&
          typeof hit.name === 'string' &&
          typeof hit.folder === 'string' &&
          typeof hit.ext === 'string' &&
          typeof hit.snippet === 'string' &&
          typeof hit.contentHash === 'string',
      )
    })
    return result
  }

  async text(docId: string, offset: number, maxChars = 24_000, timeoutMs = 5000): Promise<KbHostText> {
    const page = await this.json<KbHostText>(
      '/kb/v1/files/' + encodeURIComponent(docId) + '/text?offset=' + encodeURIComponent(String(offset)) + '&maxChars=' + encodeURIComponent(String(maxChars)),
      {},
      timeoutMs,
    )
    if (
      !page ||
      typeof page.text !== 'string' ||
      typeof page.totalChars !== 'number' ||
      typeof page.offset !== 'number'
    ) {
      throw new Error('peer returned an invalid text page')
    }
    return page
  }

  /** Fetch the raw file bytes for the local cache; caller validates size and writes atomically. */
  async content(docId: string, timeoutMs = 30_000): Promise<Response> {
    return this.request(
      '/kb/v1/files/' + encodeURIComponent(docId) + '/content',
      {},
      timeoutMs,
    )
  }
}
