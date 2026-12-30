import { existsSync, statSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { parseQuery } from '../file-index/tokenize'
import { buildSnippet } from '../file-index/snippet'
import type { KbLocationRecord, KbStore } from './store'
import {
  KB_READ_CHUNK_CHARS,
  profileMatches,
  type EmbeddingProfile,
  type EmbeddingProvider,
  type KbSource,
} from './types'

export type KbSearchScope = 'auto' | 'local' | 'lan'

export interface KbSearchResult {
  path: string
  folder: string
  name: string
  ext: string
  snippet: string
  docId: string
  mode: 'vector' | 'lexical' | 'hybrid'
  contentHash?: string
  sourceLabel?: string
  score?: number
  start?: number
}

export interface KbFileEntry {
  path: string
  folder: string
  folderPath: string
  name: string
  ext: string
  sizeBytes: number
}

export interface KbSummaryResult {
  sources: number
  documents: number
  chunks: number
  embedded: number
  pending: number
  failed: number
  embeddingState: 'idle' | 'ready' | 'lexical-only'
  embeddingModel?: string
  embeddingDims?: number
}

export interface KbReadResult {
  text: string
  totalChars: number
  offset: number
}

export interface KbLocalSearchDetail {
  hits: KbSearchResult[]
  bestSim: number | null
  vectorActive: boolean
}

export interface KbHostFile {
  docId: string
  name: string
  folder: string
  ext: string
  sizeBytes: number
  mtimeMs: number
  contentHash: string
  status: 'ok' | 'name-only' | 'error'
  truncated: boolean
}

export interface KbHostText {
  text: string
  totalChars: number
  offset: number
  truncated: boolean
}

export interface KbHostContent {
  path: string
  name: string
  sizeBytes: number
}

export interface KbSearcherDeps {
  store: KbStore
  sources: () => readonly KbSource[]
  embedding: () => EmbeddingProvider | null
}

function normalizePath(path: string): string {
  const resolved = resolve(path)
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

function compactSnippet(text: string, query: string, maxChars = 360): string {
  const compact = text.replace(/\s+/g, ' ').trim()
  if (!compact) return ''
  const needles = parseQuery(query).include.map((term) => term.text)
  if (needles.length > 0) {
    const parts = buildSnippet(compact, needles)
    if (parts) {
      const joined = parts.map((part) => part.text).join('')
      if (joined) return joined
    }
  }
  return compact.length <= maxChars ? compact : `${compact.slice(0, maxChars)}…`
}

/**
 * Local knowledge-base search/list/read over the M1 index. Hybrid retrieval
 * fuses vector top-K and FTS top-K with reciprocal-rank fusion; when the
 * embedding provider is absent or fails, it degrades to lexical results.
 */
export class KbLocalSearcher {
  constructor(private readonly deps: KbSearcherDeps) {}

  private sourcesById(): Map<string, KbSource> {
    return new Map(this.deps.sources().map((source) => [source.id, source]))
  }

  private absPath(location: KbLocationRecord, sources: Map<string, KbSource>): string | null {
    const source = sources.get(location.sourceId)
    if (!source) return null
    if (source.kind === 'file') return source.path
    return resolve(source.path, ...location.relPath.split('/'))
  }

  private fileEntryForDoc(
    docId: string,
    sources: Map<string, KbSource>,
  ): KbFileEntry | null {
    const location = this.deps.store.getCanonicalLocation(docId)
    if (!location) return null
    const path = this.absPath(location, sources)
    if (!path) return null
    return {
      path,
      folder: location.folder,
      folderPath: dirname(path),
      name: location.name,
      ext: location.ext,
      sizeBytes: location.sizeBytes,
    }
  }

  /** Searchable local documents as the old kbList shape (one entry per logical document). */
  listFiles(): KbFileEntry[] {
    const sources = this.sourcesById()
    const out: KbFileEntry[] = []
    for (const doc of this.deps.store.listDocuments()) {
      if (doc.status !== 'ok') continue
      const entry = this.fileEntryForDoc(doc.docId, sources)
      if (entry) out.push(entry)
    }
    return out
  }

  summary(): KbSummaryResult {
    const counts = this.deps.store.counts()
    const provider = this.deps.embedding()
    const profile = this.deps.store.getEmbeddingProfile()
    const documents = this.listFiles().length
    return {
      sources: this.deps.sources().length,
      documents,
      chunks: counts.chunks,
      embedded: counts.embedded,
      pending: counts.pending,
      failed: counts.failed,
      embeddingState: provider
        ? 'ready'
        : counts.pending > 0
          ? 'lexical-only'
          : 'idle',
      ...(profile ? { embeddingModel: profile.modelId, embeddingDims: profile.dims } : {}),
    }
  }

  /** Embed a query with the configured provider (used locally and to fan out to peers). */
  async embedQuery(query: string): Promise<{ vector: Float32Array | null; profile: EmbeddingProfile | null }> {
    const provider = this.deps.embedding()
    if (!provider) return { vector: null, profile: null }
    try {
      const vectors = await provider.embed([query], 'query')
      const vec = vectors[0]
      if (!vec || vec.length !== provider.profile.dims) return { vector: null, profile: provider.profile }
      return { vector: vec, profile: provider.profile }
    } catch {
      return { vector: null, profile: provider.profile }
    }
  }

  async searchDetailed(
    query: string,
    limit = 8,
    vector: Float32Array | null = null,
  ): Promise<KbLocalSearchDetail> {
    const q = query.trim().slice(0, 200)
    if (!q) return { hits: [], bestSim: null, vectorActive: false }
    const max = Math.max(1, Math.min(20, Math.floor(Number.isFinite(limit) ? limit : 8)))
    const store = this.deps.store
    const vectorHits = vector ? store.searchVectors(vector, 32) : []
    const lexicalHits = store.searchLexical(q, 32)
    const bestSim = vectorHits.length > 0 ? vectorHits[0]!.score : null
    if (vectorHits.length === 0 && lexicalHits.length === 0) {
      return { hits: [], bestSim, vectorActive: vectorHits.length > 0 }
    }
    interface Candidate {
      chunkId: number
      docId: string
      start: number
      end: number
      heading: string
      rrf: number
      vectorScore: number
    }
    const candidates = new Map<number, Candidate>()
    const take = (chunkId: number, docId: string, start: number, end: number, heading: string, rank: number, vectorScore: number): void => {
      const existing = candidates.get(chunkId)
      if (existing) {
        existing.rrf += 1 / (60 + rank + 1)
        existing.vectorScore = Math.max(existing.vectorScore, vectorScore)
      } else {
        candidates.set(chunkId, {
          chunkId,
          docId,
          start,
          end,
          heading,
          rrf: 1 / (60 + rank + 1),
          vectorScore,
        })
      }
    }
    vectorHits.forEach((hit, index) => {
      take(hit.chunkId, hit.docId, hit.start, hit.end, hit.heading, index, hit.score)
    })
    lexicalHits.forEach((hit, index) => {
      take(hit.chunkId, hit.docId, hit.start, hit.end, hit.heading, index, 0)
    })
    const bestByDoc = new Map<string, Candidate>()
    for (const candidate of candidates.values()) {
      const current = bestByDoc.get(candidate.docId)
      if (
        !current ||
        candidate.rrf > current.rrf ||
        (candidate.rrf === current.rrf && candidate.vectorScore > current.vectorScore)
      ) {
        bestByDoc.set(candidate.docId, candidate)
      }
    }
    const ordered = [...bestByDoc.values()].sort(
      (a, b) => b.rrf - a.rrf || b.vectorScore - a.vectorScore || a.chunkId - b.chunkId,
    )
    const mode: 'vector' | 'lexical' | 'hybrid' =
      vectorHits.length > 0 && lexicalHits.length > 0
        ? 'hybrid'
        : vectorHits.length > 0
          ? 'vector'
          : 'lexical'
    const sources = this.sourcesById()
    const out: KbSearchResult[] = []
    for (const candidate of ordered) {
      if (out.length >= max) break
      const doc = store.getDocument(candidate.docId)
      const entry = this.fileEntryForDoc(candidate.docId, sources)
      if (!doc || doc.status !== 'ok' || !doc.body || !entry) continue
      const chunkText = doc.body.slice(candidate.start, candidate.end)
      out.push({
        ...entry,
        snippet: compactSnippet(chunkText, q),
        docId: candidate.docId,
        mode,
        contentHash: doc.contentHash,
        score: candidate.rrf,
        start: candidate.start,
      })
    }
    return { hits: out, bestSim, vectorActive: vectorHits.length > 0 }
  }

  /**
   * Convenience local search for tests and single-node callers: embeds the
   * query only when the provider profile matches the stored vectors.
   */
  async search(query: string, limit = 8, _options: { scope?: KbSearchScope } = {}): Promise<KbSearchResult[]> {
    const q = query.trim().slice(0, 200)
    if (!q) return []
    const provider = this.deps.embedding()
    let vector: Float32Array | null = null
    if (provider) {
      const profile = this.deps.store.getEmbeddingProfile()
      if (
        profileMatches(profile, provider.profile) &&
        this.deps.store.counts().embedded > 0
      ) {
        vector = (await this.embedQuery(q)).vector
      }
    }
    return (await this.searchDetailed(q, limit, vector)).hits
  }

  /** Host-side file metadata (docId only, no local paths). */
  hostFiles(offset = 0, limit = 200): { docs: KbHostFile[]; total: number } {
    const all: KbHostFile[] = []
    for (const doc of this.deps.store.listDocuments()) {
      const canonical = doc.locations.find((loc) => loc.canonical) ?? doc.locations[0]
      if (!canonical) continue
      all.push({
        docId: doc.docId,
        name: canonical.name,
        folder: canonical.folder,
        ext: canonical.ext,
        sizeBytes: canonical.sizeBytes,
        mtimeMs: canonical.mtimeMs,
        contentHash: doc.contentHash,
        status: doc.status,
        truncated: doc.truncated,
      })
    }
    const start = Math.max(0, Math.floor(Number.isFinite(offset) ? offset : 0))
    const max = Math.max(1, Math.min(200, Math.floor(Number.isFinite(limit) ? limit : 200)))
    return { docs: all.slice(start, start + max), total: all.length }
  }

  hostText(docId: string, offset: number, maxChars = KB_READ_CHUNK_CHARS): KbHostText | null {
    const doc = this.deps.store.getDocument(docId)
    if (!doc || doc.status !== 'ok' || !doc.body) return null
    const text = doc.body
    const start = Number.isFinite(offset) ? Math.max(0, Math.floor(offset)) : 0
    const max = Math.max(1, Math.min(KB_READ_CHUNK_CHARS, Math.floor(Number.isFinite(maxChars) ? maxChars : KB_READ_CHUNK_CHARS)))
    return {
      text: start >= text.length ? '' : text.slice(start, start + max),
      totalChars: text.length,
      offset: start,
      truncated: doc.truncated,
    }
  }

  hostContent(docId: string): KbHostContent | null {
    const location = this.deps.store.getCanonicalLocation(docId)
    if (!location) return null
    const path = this.absPath(location, this.sourcesById())
    if (!path || !existsSync(path)) return null
    try {
      const stat = statSync(path)
      if (!stat.isFile()) return null
      return { path, name: location.name, sizeBytes: stat.size }
    } catch {
      return null
    }
  }

  private findLocationForPath(path: string): KbLocationRecord | null {
    const target = normalizePath(path)
    const sources = this.sourcesById()
    for (const location of this.deps.store.listLocations()) {
      const abs = this.absPath(location, sources)
      if (abs && normalizePath(abs) === target) return location
    }
    return null
  }

  canAccessPath(path: string): boolean {
    return Boolean(path) && this.findLocationForPath(path) !== null
  }

  async read(path: string, offset: number): Promise<KbReadResult> {
    const location = this.findLocationForPath(path)
    if (!location) throw new Error('path is not in the knowledge base')
    const doc = this.deps.store.getDocument(location.docId)
    if (!doc || doc.status !== 'ok' || !doc.body) throw new Error('file has no indexed text')
    const text = doc.body
    const start = Number.isFinite(offset) ? Math.max(0, Math.floor(offset)) : 0
    if (start >= text.length) return { text: '', totalChars: text.length, offset: start }
    return {
      text: text.slice(start, start + KB_READ_CHUNK_CHARS),
      totalChars: text.length,
      offset: start,
    }
  }
}