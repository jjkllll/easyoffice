import { createHash } from 'node:crypto'
import { createReadStream, existsSync } from 'node:fs'
import { basename, dirname, extname, join, relative, sep } from 'node:path'
import { extractText, type Extracted } from '../file-index/extract'
import { scanFiles, statOrNull, type ScannedFile, type ScanResult } from '../file-index/scan'
import { normalizeVector } from './embedding'
import { documentSimilarity, passesMergePolicy } from './merge'
import type { KbLocationInput, KbLocationRecord, KbStore } from './store'
import { canonicalText, chunkText, lexSimilarity, sha256Hex, type ChunkOptions, type ChunkResult } from './text'
import {
  DEFAULT_KB_MERGE_SETTINGS,
  type EmbeddingProfile,
  type EmbeddingProvider,
  type KbMergeSettings,
  type KbSource,
} from './types'

/**
 * Knowledge-base indexer: reconcile explicit sources against kb-index.db,
 * extract/chunk new files, embed pending chunks and auto-merge near-duplicates.
 * All IO/embedding/scanning is injected so unit tests run without Electron and
 * without llama.cpp; the app wires the real extract/scan/hash/provider deps.
 */

export interface KbIndexerDeps {
  store: KbStore
  sources: () => readonly KbSource[]
  embedding: () => EmbeddingProvider | null
  mergeSettings?: () => KbMergeSettings
  extract?: (path: string) => Promise<Extracted>
  scanFolder?: (root: string, excludedFolders: readonly string[]) => ScanResult
  statFile?: (path: string) => ScannedFile | null
  hashFile?: (path: string) => Promise<string>
  chunkOptions?: ChunkOptions
  now?: () => number
  batchSize?: number
  maxEmbedAttempts?: number
  onProgress?: (progress: KbIndexerProgress) => void
}

export interface KbIndexerProgress {
  syncing: boolean
  embedding: boolean
  docs: number
  locations: number
  chunks: number
  embedded: number
  pending: number
  failed: number
  embeddingState: 'idle' | 'ready' | 'lexical-only'
}

export interface KbSyncResult {
  created: number
  attached: number
  updated: number
  touched: number
  renamed: number
  removed: number
  repairs: number
}

export interface KbDrainResult {
  embedded: number
  cacheHits: number
  failed: number
  merged: number
  batches: number
}

interface ParsedContent {
  status: 'ok' | 'name-only' | 'error'
  body: string | null
  bodyChars: number
  truncated: boolean
  contentHash: string
  contentKey: string
  textHash: string | null
  chunks: ChunkResult[]
}

type FileOutcome = 'created' | 'attached' | 'updated' | 'touched'

function defaultHashFile(path: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256')
    const stream = createReadStream(path)
    stream.on('data', (chunk) => hash.update(chunk))
    stream.on('error', reject)
    stream.on('end', () => resolve(hash.digest('hex')))
  })
}

function relativePosix(root: string, absolutePath: string): string {
  return relative(root, absolutePath).split(sep).join('/')
}

function pathMeta(absolutePath: string): { name: string; folder: string; ext: string } {
  return {
    name: basename(absolutePath),
    folder: basename(dirname(absolutePath)),
    ext: extname(absolutePath).slice(1).toLowerCase(),
  }
}

function isNoiseName(name: string): boolean {
  const lower = name.toLowerCase()
  return (
    name.startsWith('.') ||
    name.startsWith('~$') ||
    lower.endsWith('.tmp') ||
    lower.endsWith('.temp') ||
    lower === 'thumbs.db' ||
    lower === 'desktop.ini'
  )
}

function absolutePathForLocation(location: KbLocationRecord, source: KbSource): string {
  if (source.kind === 'file') return source.path
  return join(source.path, ...location.relPath.split('/'))
}

function embeddingModelKey(profile: EmbeddingProfile): string {
  return `${profile.provider}:${profile.modelId}:${profile.revision.slice(0, 16)}`
}

export class KbIndexer {
  private readonly store: KbStore
  private readonly deps: KbIndexerDeps
  private queue: Promise<unknown> = Promise.resolve()
  private stopped = false
  private syncing = false
  private embedding = false

  constructor(deps: KbIndexerDeps) {
    this.deps = deps
    this.store = deps.store
  }

  private now(): number {
    return this.deps.now ? this.deps.now() : Date.now()
  }

  private runExclusive<T>(task: () => Promise<T>): Promise<T> {
    const next = this.queue.then(task, task)
    this.queue = next.then(
      () => undefined,
      () => undefined,
    )
    return next
  }

  private provider(): EmbeddingProvider | null {
    return this.deps.embedding()
  }

  progress(): KbIndexerProgress {
    const counts = this.store.counts()
    return {
      syncing: this.syncing,
      embedding: this.embedding,
      ...counts,
      embeddingState: this.provider() ? 'ready' : counts.pending > 0 ? 'lexical-only' : 'idle',
    }
  }

  private notify(): void {
    try {
      this.deps.onProgress?.(this.progress())
    } catch {
      // progress listeners must not break indexing
    }
  }

  stop(): void {
    this.stopped = true
  }

/** Reconcile configured sources on disk and enqueue changed files. */
  syncSources(sources?: readonly KbSource[]): Promise<KbSyncResult> {
    return this.runExclusive(() => this.syncInternal(sources ?? this.deps.sources()))
  }

/** Process all pending chunks and near-duplicate merge checks. */
  drainEmbeddings(): Promise<KbDrainResult> {
    return this.runExclusive(() => this.drainInternal())
  }

/** Sync then drain; the app's watcher/startup path uses this. */
  refresh(sources?: readonly KbSource[]): Promise<{ sync: KbSyncResult; drain: KbDrainResult }> {
    return this.runExclusive(async () => {
      const sync = await this.syncInternal(sources ?? this.deps.sources())
      const drain = await this.drainInternal()
      return { sync, drain }
    })
  }

  private async hashOf(path: string, cache?: Map<string, string>): Promise<string> {
    const cached = cache?.get(path)
    if (cached) return cached
    let hash: string
    try {
      hash = await (this.deps.hashFile ?? defaultHashFile)(path)
    } catch {
      hash = sha256Hex(`unreadable:${path}`)
    }
    cache?.set(path, hash)
    return hash
  }

  private async syncInternal(sources: readonly KbSource[]): Promise<KbSyncResult> {
    const store = this.store
    const result: KbSyncResult = { created: 0, attached: 0, updated: 0, touched: 0, renamed: 0, removed: 0, repairs: 0 }
    this.syncing = true
    this.notify()
    const repairs = new Set<string>()
    const hashCache = new Map<string, string>()
    try {
      const sourceById = new Map(sources.map((source) => [source.id, source]))
      const existingAll = store.listLocations()
      const bySource = new Map<string, KbLocationRecord[]>()
      for (const loc of existingAll) {
        const list = bySource.get(loc.sourceId) ?? []
        list.push(loc)
        bySource.set(loc.sourceId, list)
      }
      const removeTracked = (loc: KbLocationRecord): void => {
        const removed = store.removeLocation(loc.id)
        result.removed++
        if (!removed.docDeleted && removed.wasCanonical) repairs.add(removed.docId)
      }
      // sources deleted from settings: drop their locations
      for (const [sourceId, locations] of bySource) {
        if (sourceById.has(sourceId)) continue
        for (const loc of locations) removeTracked(loc)
      }

      for (const source of sources) {
        const existing = bySource.get(source.id) ?? []
        if (source.kind === 'file') {
          const abs = source.path
          const relPath = basename(abs)
          const stays = existing.filter((loc) => loc.relPath === relPath)
          const strays = existing.filter((loc) => loc.relPath !== relPath)
          for (const loc of strays) removeTracked(loc)
          if (isNoiseName(relPath)) {
            for (const loc of stays) removeTracked(loc)
            continue
          }
          const meta = (this.deps.statFile ?? statOrNull)(abs)
          if (!meta) {
            for (const loc of stays) removeTracked(loc)
            continue
          }
          const prior = stays[0]
          if (prior && prior.mtimeMs === meta.mtimeMs && prior.sizeBytes === meta.sizeBytes) continue
          try {
            const outcome = await this.processFile(source, meta, relPath, prior, repairs, hashCache)
            result[outcome.outcome]++
            for (const docId of outcome.repairDocIds) repairs.add(docId)
          } catch {
            // an unreadable file must not abort the rest of the sync
          }
          continue
        }

        if (!existsSync(source.path)) continue
        const scan = (this.deps.scanFolder ?? ((root, excluded) => scanFiles(root, {}, excluded)))(
          source.path,
          source.excludedFolders ?? [],
        )
        const seen = new Map<string, ScannedFile>()
        for (const file of scan.files) {
          const relPath = relativePosix(source.path, file.path)
          if (!relPath || relPath.startsWith('..') || isNoiseName(basename(file.path))) continue
          seen.set(relPath, file)
        }
        const existingByRel = new Map(existing.map((loc) => [loc.relPath, loc]))
        const pendingCandidates: Array<{ relPath: string; file: ScannedFile; prior?: KbLocationRecord; handled?: boolean }> = []
        for (const [relPath, file] of seen) {
          const prior = existingByRel.get(relPath)
          if (prior && prior.mtimeMs === file.mtimeMs && prior.sizeBytes === file.sizeBytes) continue
          pendingCandidates.push({ relPath, file, ...(prior ? { prior } : {}) })
        }
        let removedLocs = existing.filter((loc) => !seen.has(loc.relPath))
        const canSweep = !scan.truncated
        if (canSweep && removedLocs.length > 0) {
          const newOnly = pendingCandidates.filter((cand) => !cand.prior)
          const removedByHash = new Map<string, KbLocationRecord[]>()
          for (const loc of removedLocs) {
            const list = removedByHash.get(loc.byteHash) ?? []
            list.push(loc)
            removedByHash.set(loc.byteHash, list)
          }
          for (const cand of newOnly) {
            const byteHash = await this.hashOf(cand.file.path, hashCache)
            const match = removedByHash.get(byteHash)?.shift()
            if (!match) continue
            const meta = pathMeta(cand.file.path)
            store.moveLocation(match.id, {
              relPath: cand.relPath,
              name: meta.name,
              folder: meta.folder,
              ext: meta.ext,
              mtimeMs: cand.file.mtimeMs,
              sizeBytes: cand.file.sizeBytes,
            })
            cand.handled = true
            result.renamed++
            removedLocs = removedLocs.filter((loc) => loc.id !== match.id)
          }
        }
        if (canSweep) for (const loc of removedLocs) removeTracked(loc)
        for (const cand of pendingCandidates) {
          if (cand.handled) continue
          try {
            const outcome = await this.processFile(
              source,
              cand.file,
              cand.relPath,
              cand.prior,
              repairs,
              hashCache,
            )
            result[outcome.outcome]++
            for (const docId of outcome.repairDocIds) repairs.add(docId)
          } catch {
            // keep indexing the other candidates
          }
        }
      }

      for (const docId of repairs) {
        try {
          await this.repairCanonical(docId, sourceById, hashCache)
          result.repairs++
        } catch {
          // a failed repair must not abort the sync
        }
      }
    } finally {
      this.syncing = false
      this.notify()
    }
    return result
  }

  private async classifyContent(extracted: Extracted, byteHash: string): Promise<ParsedContent> {
    if (extracted.kind === 'text') {
      const body = canonicalText(extracted.text)
      if (body.length > 0) {
        const contentHash = sha256Hex(body)
        return {
          status: 'ok',
          body,
          bodyChars: body.length,
          truncated: extracted.truncated === true,
          contentHash,
          contentKey: `t:${contentHash}`,
          textHash: contentHash,
          chunks: chunkText(body, this.deps.chunkOptions),
        }
      }
      return {
        status: 'name-only',
        body: null,
        bodyChars: 0,
        truncated: false,
        contentHash: '',
        contentKey: `b:${byteHash}`,
        textHash: null,
        chunks: [],
      }
    }
    return {
      status: extracted.kind,
      body: null,
      bodyChars: 0,
      truncated: false,
      contentHash: '',
      contentKey: `b:${byteHash}`,
      textHash: null,
      chunks: [],
    }
  }

  private async readContent(path: string, byteHash: string): Promise<ParsedContent> {
    let extracted: Extracted
    try {
      extracted = await (this.deps.extract ?? extractText)(path)
    } catch (error) {
      extracted = { kind: 'error', error: error instanceof Error ? error.message : String(error) }
    }
    return this.classifyContent(extracted, byteHash)
  }

  private locationInput(
    source: KbSource,
    relPath: string,
    file: ScannedFile,
    byteHash: string,
    textHash: string | null,
  ): KbLocationInput {
    const meta = pathMeta(file.path)
    return {
      sourceId: source.id,
      relPath,
      name: meta.name,
      folder: meta.folder,
      ext: meta.ext,
      mtimeMs: file.mtimeMs,
      sizeBytes: file.sizeBytes,
      byteHash,
      textHash,
    }
  }

  private async processFile(
    source: KbSource,
    file: ScannedFile,
    relPath: string,
    prior: KbLocationRecord | undefined,
    repairs: Set<string>,
    hashCache?: Map<string, string>,
  ): Promise<{ outcome: FileOutcome; repairDocIds: string[] }> {
    const store = this.store
    const repairDocIds: string[] = []
    const byteHash = await this.hashOf(file.path, hashCache)
    if (prior && prior.byteHash === byteHash) {
      store.touchLocation(prior.id, file.mtimeMs, file.sizeBytes)
      return { outcome: 'touched', repairDocIds }
    }
    const dropPrior = (): void => {
      if (!prior) return
      const removed = store.removeLocation(prior.id)
      if (!removed.docDeleted) {
        if (removed.wasCanonical) { repairDocIds.push(removed.docId); repairs.add(removed.docId) }
      }
    }
    // exact byte copy somewhere else: attach without parsing
    const byBytes = store.findDocumentByByteHash(byteHash)
    if (byBytes) {
      dropPrior()
      store.attachLocation(
        byBytes.id,
        this.locationInput(source, relPath, file, byteHash, byBytes.status === 'ok' ? byBytes.contentHash : null),
      )
      return { outcome: 'attached', repairDocIds }
    }
    const parsed = await this.readContent(file.path, byteHash)
    if (parsed.status === 'ok') {
      const byContent = store.findDocumentByContentKey(parsed.contentKey)
      if (byContent) {
        if (prior && prior.docId === byContent.id) {
          store.updateLocationFileMeta(prior.id, {
            byteHash,
            textHash: parsed.textHash,
            mtimeMs: file.mtimeMs,
            sizeBytes: file.sizeBytes,
          })
          return { outcome: 'updated', repairDocIds }
        }
        dropPrior()
        store.attachLocation(
          byContent.id,
          this.locationInput(source, relPath, file, byteHash, parsed.textHash),
        )
        return { outcome: 'attached', repairDocIds }
      }
    }
    dropPrior()
    store.createDocumentWithLocation({
      contentKey: parsed.contentKey,
      contentHash: parsed.contentHash,
      status: parsed.status,
      body: parsed.body,
      bodyChars: parsed.bodyChars,
      truncated: parsed.truncated,
      chunks: parsed.chunks,
      location: this.locationInput(source, relPath, file, byteHash, parsed.textHash),
      now: this.now(),
    })
    return { outcome: 'created', repairDocIds }
  }

/**
   * Rebuild canonical content of a document whose canonical location vanished but
   * which still has locations: pick the newest readable location, re-parse it and
   * replace body/chunks/fts (new chunks await embedding). If nothing is readable,
   * mark the document error against the newest remaining location.
   */
  private async repairCanonical(
    docId: string,
    sourceById: Map<string, KbSource>,
    hashCache?: Map<string, string>,
  ): Promise<void> {
    const store = this.store
    const doc = store.getDocument(docId)
    if (!doc) return
    const locations = store.getLocationsForDoc(docId).sort((a, b) => b.mtimeMs - a.mtimeMs || b.id - a.id)
    if (locations.length === 0) return
    for (const loc of locations) {
      const source = sourceById.get(loc.sourceId)
      if (!source) continue
      const abs = absolutePathForLocation(loc, source)
      if (!existsSync(abs)) continue
      const meta = (this.deps.statFile ?? statOrNull)(abs)
      const file: ScannedFile = meta ?? { path: abs, mtimeMs: loc.mtimeMs, sizeBytes: loc.sizeBytes }
      const parsed = await this.readContent(abs, loc.byteHash)
      if (parsed.status !== 'ok') continue
      const clash = store.findDocumentByContentKey(parsed.contentKey)
      if (clash && clash.id !== docId) continue
      store.setCanonicalLocation(docId, loc.id)
      store.replaceDocumentContent(docId, {
        contentKey: parsed.contentKey,
        contentHash: parsed.contentHash,
        status: parsed.status,
        body: parsed.body,
        bodyChars: parsed.bodyChars,
        truncated: parsed.truncated,
        chunks: parsed.chunks,
        mergeChecked: true,
        now: this.now(),
      })
      if (file.mtimeMs !== loc.mtimeMs || file.sizeBytes !== loc.sizeBytes) {
        store.touchLocation(loc.id, file.mtimeMs, file.sizeBytes)
      }
      return
    }
    const fallback = locations[0]!
    store.setCanonicalLocation(docId, fallback.id)
    store.setDocumentErrorForLocation(docId, fallback.id, this.now())
  }

  private async drainInternal(): Promise<KbDrainResult> {
    const store = this.store
    const result: KbDrainResult = { embedded: 0, cacheHits: 0, failed: 0, merged: 0, batches: 0 }
    const provider = this.provider()
    if (!provider || this.stopped) {
      this.notify()
      return result
    }
    const profile = provider.profile
    const modelKey = embeddingModelKey(profile)
    store.setEmbeddingProfile(profile)
    const batchSize = Math.max(1, Math.floor(this.deps.batchSize ?? 16))
    const maxAttempts = Math.max(1, Math.floor(this.deps.maxEmbedAttempts ?? 3))
    const failedThisRun = new Set<number>()
    this.embedding = true
    this.notify()
    try {
      while (!this.stopped) {
        const pending = store.listPendingChunks(batchSize, [...failedThisRun])
        if (pending.length === 0) break
        const now = this.now()
        interface Work {
          id: number
          docId: string
          textHash: string
          text: string
        }
        const work: Work[] = []
        for (const chunk of pending) {
          const doc = store.getDocument(chunk.docId)
          if (!doc || doc.status !== 'ok' || !doc.body || chunk.start < 0 || chunk.end > doc.body.length) {
            store.markChunkEmbedFailure(chunk.id, 'document body unavailable', maxAttempts)
            failedThisRun.add(chunk.id)
            result.failed++
            continue
          }
          work.push({
            id: chunk.id,
            docId: chunk.docId,
            textHash: chunk.textHash,
            text: doc.body.slice(chunk.start, chunk.end),
          })
        }
        if (work.length === 0) continue
        result.batches++
        const cache = store.getEmbeddingCache(
          modelKey,
          work.map((item) => item.textHash),
        )
        const cachedItems: Array<{ chunkId: number; docId: string; textHash: string; vec: Float32Array }> = []
        const misses: Work[] = []
        for (const item of work) {
          const hit = cache.get(item.textHash)
          if (hit && hit.dims === profile.dims) {
            cachedItems.push({ chunkId: item.id, docId: item.docId, textHash: item.textHash, vec: hit.vec })
          } else {
            misses.push(item)
          }
        }
        if (cachedItems.length > 0) {
          const written = store.writeChunkVectors(modelKey, profile.dims, cachedItems, now)
          result.embedded += written.written
          result.cacheHits += written.written
        }
        if (misses.length === 0) continue
        try {
          const vectors = await provider.embed(
            misses.map((item) => item.text),
            'doc',
          )
          if (vectors.length !== misses.length) {
            throw new Error(`provider returned ${vectors.length} vectors for ${misses.length} inputs`)
          }
          const items = misses.map((item, index) => {
            const vec = normalizeVector(vectors[index]!)
            if (vec.length !== profile.dims) {
              throw new Error(`vector dimension ${vec.length} does not match profile ${profile.dims}`)
            }
            return { chunkId: item.id, docId: item.docId, textHash: item.textHash, vec }
          })
          const written = store.writeChunkVectors(modelKey, profile.dims, items, now)
          result.embedded += written.written
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          for (const item of misses) {
            store.markChunkEmbedFailure(item.id, message, maxAttempts)
            failedThisRun.add(item.id)
            result.failed++
          }
        }
      }

      await this.runMergePhase(result)
    } finally {
      this.embedding = false
      this.notify()
    }
    return result
  }

  private async runMergePhase(result: KbDrainResult): Promise<void> {
    const store = this.store
    const settings = this.deps.mergeSettings?.() ?? DEFAULT_KB_MERGE_SETTINGS
    if (!settings.enabled) {
      for (const docId of store.listDocsNeedingMergeCheck()) store.markDocMergeChecked(docId)
      return
    }
    let docIds = store.listDocsNeedingMergeCheck()
    let guard = 0
    while (docIds.length > 0 && guard < 10_000 && !this.stopped) {
      guard++
      let changed = false
      for (const docId of docIds) {
        if (this.stopped) break
        if (!store.getDocument(docId)) {
          changed = true
          continue
        }
        if (this.evaluateMerge(docId, settings)) {
          result.merged++
          changed = true
        }
      }
      const next = store.listDocsNeedingMergeCheck()
      if (next.length === 0) break
      if (!changed) {
        for (const docId of next) store.markDocMergeChecked(docId)
        break
      }
      docIds = next
    }
  }

  private evaluateMerge(docId: string, settings: KbMergeSettings): boolean {
    const store = this.store
    const doc = store.getDocument(docId)
    if (!doc || doc.status !== 'ok') {
      if (doc) store.markDocMergeChecked(docId)
      return false
    }
    const vectors = store.getDocVectors(docId)
    if (vectors.length === 0) {
      store.markDocMergeChecked(docId)
      return false
    }
    const candidates = store.listCompleteDocsWithVectors(docId)
    let best: { docId: string; updatedAt: number; similarity: number } | null = null
    const body = doc.body ?? ''
    for (const candidate of candidates) {
      const lex = lexSimilarity(body, candidate.body ?? '')
      if (lex < settings.lexThreshold) continue
      const similarity = documentSimilarity(vectors, candidate.vectors, settings.chunkSimThreshold)
      if (!passesMergePolicy(similarity, lex, settings)) continue
      if (
        !best ||
        similarity.docSim > best.similarity ||
        (similarity.docSim === best.similarity && candidate.updatedAt > best.updatedAt)
      ) {
        best = { docId: candidate.docId, updatedAt: candidate.updatedAt, similarity: similarity.docSim }
      }
    }
    if (!best) {
      store.markDocMergeChecked(docId)
      return false
    }
    const incomingCanonical = store.getCanonicalLocation(docId)
    const targetCanonical = store.getCanonicalLocation(best.docId)
    const incomingIsNewer = incomingCanonical
      ? targetCanonical
        ? incomingCanonical.mtimeMs >= targetCanonical.mtimeMs
        : true
      : false
    store.mergeDocuments({
      targetDocId: best.docId,
      incomingDocId: docId,
      similarity: best.similarity,
      incomingIsNewer,
      now: this.now(),
    })
    return true
  }
}