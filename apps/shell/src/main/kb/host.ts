import { createReadStream } from 'node:fs'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { Socket } from 'node:net'
import { bearerMatches, deriveKeyId } from './auth'
import type { KbPresenceEmbed } from './presence'
import type { KbHostContent, KbHostFile, KbHostText } from './search'
import { KB_READ_CHUNK_CHARS } from './types'
import { decodeVectorBase64 } from './vectors'

export interface KbHostInfo {
  v: 1
  peerId: string
  name: string
  docs: number
  chunks: number
  embedded: number
  pageChars: number
  maxBodyChars: number
  embed: KbPresenceEmbed | null
}

export interface KbHostHit {
  docId: string
  name: string
  folder: string
  ext: string
  contentHash: string
  snippet: string
  start: number
  mode: 'vector' | 'lexical' | 'hybrid'
  score?: number
}

export interface KbHostSearchResult {
  hits: KbHostHit[]
  mode: 'hybrid' | 'vector' | 'lexical'
}

export interface KbHostSearchInput {
  q: string
  limit: number
  queryVector: Float32Array | null
  modelId?: string
  dims?: number
  revision?: string
}

export interface KbHostBackend {
  info(): Omit<KbHostInfo, 'v' | 'pageChars' | 'maxBodyChars'>
  files(offset: number, limit: number): { docs: KbHostFile[]; total: number }
  search(input: KbHostSearchInput): Promise<KbHostSearchResult>
  text(docId: string, offset: number, maxChars: number): KbHostText | null
  content(docId: string): KbHostContent | null
}

export interface KbHostServerOptions {
  port: number
  key: string
  backend: KbHostBackend
}

const MAX_BODY_BYTES = 64 * 1024
const MAX_CONTENT_BYTES = 64 * 1024 * 1024

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const payload = Buffer.from(JSON.stringify(body), 'utf8')
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': payload.length,
    'Cache-Control': 'no-store',
  })
  res.end(payload)
}

function sendError(res: ServerResponse, status: number, code: string, message: string): void {
  sendJson(res, status, { error: { code, message } })
}

function readBody(req: IncomingMessage): Promise<Record<string, unknown> | null> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    req.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size > MAX_BODY_BYTES) {
        reject(Object.assign(new Error('body too large'), { status: 413, code: 'too_large' }))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('error', reject)
    req.on('end', () => {
      if (size === 0) {
        resolve({})
        return
      }
      try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          reject(Object.assign(new Error('invalid json'), { status: 400, code: 'invalid_json' }))
          return
        }
        resolve(parsed as Record<string, unknown>)
      } catch {
        reject(Object.assign(new Error('invalid json'), { status: 400, code: 'invalid_json' }))
      }
    })
  })
}

function intParam(raw: string | null, fallback: number, min: number, max: number): number {
  const n = raw === null ? Number.NaN : Number(raw)
  return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.floor(n))) : fallback
}

/** Read-only LAN knowledge-base HTTP host (/kb/v1/*, Bearer team-key auth). */
export class KbHostServer {
  private readonly options: KbHostServerOptions
  private server: Server | null = null
  private sockets = new Set<Socket>()
  private boundPort = 0
  private running = false

  constructor(options: KbHostServerOptions) {
    this.options = options
  }

  isRunning(): boolean {
    return this.running
  }

  port(): number {
    return this.boundPort
  }

  start(): Promise<number> {
    if (this.running) return Promise.resolve(this.boundPort)
    if (!this.options.key) return Promise.reject(new Error('team key is required'))
    return new Promise((resolve, reject) => {
      const server = createServer((req, res) => {
        void this.handle(req, res).catch((error) => {
          if (res.headersSent) {
            res.destroy()
            return
          }
          const status = typeof (error as { status?: unknown })?.status === 'number'
            ? (error as { status: number }).status
            : 500
          const code = typeof (error as { code?: unknown })?.code === 'string'
            ? String((error as { code?: unknown }).code)
            : 'internal'
          sendError(res, status, code, error instanceof Error ? error.message : String(error))
        })
      })
      this.server = server
      server.on('connection', (socket: Socket) => {
        this.sockets.add(socket)
        socket.on('close', () => this.sockets.delete(socket))
      })
      server.once('error', (error) => {
        this.server = null
        this.running = false
        reject(error)
      })
      server.listen(this.options.port, '0.0.0.0', () => {
        const address = server.address()
        this.boundPort = address && typeof address === 'object' ? address.port : this.options.port
        this.running = true
        server.on('error', () => undefined)
        resolve(this.boundPort)
      })
    })
  }

  stop(): Promise<void> {
    const server = this.server
    this.server = null
    this.running = false
    for (const socket of this.sockets) {
      try {
        socket.destroy()
      } catch {
        // already gone
      }
    }
    this.sockets.clear()
    if (!server) return Promise.resolve()
    return new Promise((resolve) => {
      server.close(() => resolve())
    })
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (!bearerMatches(req.headers.authorization, this.options.key)) {
      sendError(res, 401, 'unauthorized', 'missing or invalid team key')
      return
    }
    const url = new URL(req.url ?? '/', 'http://localhost')
    const pathname = url.pathname
    const method = req.method ?? 'GET'
    if (!pathname.startsWith('/kb/v1/')) {
      sendError(res, 404, 'not_found', 'unknown endpoint')
      return
    }
    if (method === 'GET' && pathname === '/kb/v1/info') {
      const base = this.options.backend.info()
      const info: KbHostInfo = {
        v: 1,
        ...base,
        pageChars: KB_READ_CHUNK_CHARS,
        maxBodyChars: 1_000_000,
      }
      sendJson(res, 200, info)
      return
    }
    if (method === 'GET' && pathname === '/kb/v1/files') {
      const offset = intParam(url.searchParams.get('offset'), 0, 0, 1_000_000)
      const limit = intParam(url.searchParams.get('limit'), 200, 1, 200)
      sendJson(res, 200, this.options.backend.files(offset, limit))
      return
    }
    if (method === 'POST' && pathname === '/kb/v1/search') {
      const body = await readBody(req)
      if (!body) return
      const q = typeof body.q === 'string' ? body.q.trim().slice(0, 200) : ''
      if (!q) {
        sendError(res, 400, 'bad_query', 'query must not be empty')
        return
      }
      const limitRaw = Number(body.limit)
      const limit = Number.isFinite(limitRaw) ? Math.min(20, Math.max(1, Math.floor(limitRaw))) : 8
      let queryVector: Float32Array | null = null
      if (body.queryVector !== undefined && body.queryVector !== null) {
        const dims = Number(body.dims)
        if (Number.isInteger(dims) && dims >= 1 && dims <= 4096) {
          queryVector = decodeVectorBase64(body.queryVector, dims)
        }
      }
      const modelId = typeof body.modelId === 'string' ? body.modelId.slice(0, 200) : undefined
      const revision = typeof body.revision === 'string' ? body.revision.slice(0, 128) : undefined
      const dimsRaw = Number(body.dims)
      const dims = Number.isInteger(dimsRaw) && dimsRaw >= 1 && dimsRaw <= 4096 ? dimsRaw : undefined
      const result = await this.options.backend.search({ q, limit, queryVector, modelId, dims, revision })
      sendJson(res, 200, result)
      return
    }
    const fileMatch = /^\/kb\/v1\/files\/([^/]+)\/(text|content)$/.exec(pathname)
    if (method === 'GET' && fileMatch) {
      let docId: string
      try {
        docId = decodeURIComponent(fileMatch[1]!)
      } catch {
        sendError(res, 400, 'bad_id', 'invalid document id')
        return
      }
      const action = fileMatch[2]
      if (action === 'text') {
        const offset = intParam(url.searchParams.get('offset'), 0, 0, 100_000_000)
        const maxChars = intParam(
          url.searchParams.get('maxChars'),
          KB_READ_CHUNK_CHARS,
          1,
          KB_READ_CHUNK_CHARS,
        )
        const page = this.options.backend.text(docId, offset, maxChars)
        if (!page) {
          sendError(res, 404, 'not_found', 'document not found')
          return
        }
        sendJson(res, 200, page)
        return
      }
      const content = this.options.backend.content(docId)
      if (!content) {
        sendError(res, 404, 'not_found', 'document not found')
        return
      }
      if (content.sizeBytes > MAX_CONTENT_BYTES) {
        sendError(res, 413, 'too_large', 'document is too large')
        return
      }
      const safeName = encodeURIComponent(content.name)
      res.writeHead(200, {
        'Content-Type': 'application/octet-stream',
        'Content-Length': content.sizeBytes,
        'Content-Disposition': `attachment; filename*=UTF-8''${safeName}`,
        'Cache-Control': 'no-store',
      })
      const stream = createReadStream(content.path)
      stream.on('error', () => res.destroy())
      stream.pipe(res)
      return
    }
    sendError(res, method === 'GET' || method === 'POST' ? 404 : 405, 'not_found', 'unknown endpoint')
  }
}
