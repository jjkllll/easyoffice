import { app, dialog } from 'electron'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { hostname, networkInterfaces } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { restrictFileToOwner, writeJsonAtomic } from '@easyoffice/electron-utils'
import { activeEmbeddingCatalog } from '../local-models/cloud-catalog'
import { installModel } from '../local-models/download'
import { readLanInstanceId } from '../local-models/lan-config'
import { probeLanPeers, refreshLanPresence } from '../local-models/lan-share'
import { installedModelFile } from '../local-models/runtime'
import { FolderWatcher } from '../folder-tree'
import extractWorkerPath from '../file-index/extract-worker?modulePath'
import { fuseSearchSources, shouldFanOut, type KbSearchSourceHits } from './aggregate'
import { buildKbExportBundle, materializeImportedDocuments, parseKbImportBundle } from './bundle'
import { KbRemoteClient } from './client'
import { LocalLlamaEmbeddingProvider, OpenAiCompatibleEmbeddingProvider } from './embedding'
import { KbExtractWorker } from './extract-worker-client'
import { KbHostServer, type KbHostBackend, type KbHostSearchResult } from './host'
import { createLocalLlamaEmbeddingProvider } from './local-provider'
import { buildPresenceBlock, verifyPresenceBlock, type KbPresenceEmbed } from './presence'
import { isInsideCacheRoot, remoteDocCachePath, safeFileName } from './remote-cache'
import { KbIndexer } from './indexer'
import {
  KbLocalSearcher,
  type KbFileEntry,
  type KbReadResult,
  type KbSearchResult,
} from './search'
import { addKnowledgeSource, removeKnowledgeSource } from './sources'
import { KbStore } from './store'
import { canonicalText, sha256Hex } from './text'
import {
  DEFAULT_KB_MERGE_SETTINGS,
  KB_DEFAULT_MIN_SCORE,
  KB_READ_CHUNK_CHARS,
  embeddingProfileFromSpec,
  profileMatches,
  type EmbeddingProfile,
  type EmbeddingProvider,
  type KbMergeSettings,
  type KbSource,
} from './types'
import type {
  KbDocumentView,
  KbDownloadStatusView,
  KbEmbeddingConfigView,
  KbEmbeddingTestView,
  KbExportView,
  KbImportView,
  KbManageStatusView,
  KbPeerView,
  KbProfileView,
  KbSettingsPatch,
  KbSettingsView,
  KbSourceAddResult,
  KbSummaryView,
} from '../../shared/home-api'

interface StoredKbConfig {
  version: 1
  sources: KbSource[]
  embedding: KbEmbeddingConfigView
  merge: KbMergeSettings
  minScore: number
  share: boolean
  discover: boolean
  port: number
  key: string
  peerName: string
  seeds: string[]
}

interface RemoteDocMeta {
  peerId: string
  peerName: string
  address: string
  port: number
  docId: string
  name: string
  contentHash: string
}

interface KbPeerState {
  peerId: string
  name: string
  address: string
  port: number
  docs: number
  chunks: number
  embedded: number
  embed: KbPresenceEmbed | null
  lastSeen: number
}

const WATCH_DEBOUNCE_MS = 1200
const REFRESH_STALE_MS = 30_000

function defaultEmbeddingConfig(): KbEmbeddingConfigView {
  const spec = activeEmbeddingCatalog()[0]
  return {
    provider: 'local-llama',
    localModelId: spec?.id ?? 'qwen3-embedding-0.6b-q8',
    autoStart: false,
    baseUrl: '',
    apiKey: '',
    model: '',
    dims: spec?.embedding?.dims ?? 1024,
    queryPrefix: spec?.embedding?.queryPrefix ?? '',
    docPrefix: spec?.embedding?.docPrefix ?? '',
  }
}

function clamp01(value: unknown, fallback: number): number {
  const n = Number(value)
  return Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : fallback
}

function asRecord(raw: unknown): Record<string, unknown> {
  return raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
}

function localAddresses(): string[] {
  const out: string[] = []
  for (const list of Object.values(networkInterfaces())) {
    for (const info of list ?? []) {
      const family = String(info.family)
      if ((family === 'IPv4' || family === '4') && !info.internal) out.push(info.address)
    }
  }
  return [...new Set(out)]
}

function normalizeConfig(raw: unknown): StoredKbConfig {
  const obj = asRecord(raw)
  const sources: KbSource[] = []
  if (Array.isArray(obj.sources)) {
    for (const item of obj.sources) {
      const s = asRecord(item)
      if (
        typeof s.id === 'string' &&
        (s.kind === 'folder' || s.kind === 'file') &&
        typeof s.path === 'string' &&
        s.path
      ) {
        sources.push({
          id: s.id,
          kind: s.kind,
          path: s.path,
          ...(Array.isArray(s.excludedFolders)
            ? {
                excludedFolders: s.excludedFolders.filter(
                  (v): v is string => typeof v === 'string',
                ),
              }
            : {}),
          addedAt: typeof s.addedAt === 'number' ? s.addedAt : Date.now(),
        })
      }
    }
  }
  const defaults = defaultEmbeddingConfig()
  const embRaw = asRecord(obj.embedding)
  const provider =
    embRaw.provider === 'openai-compatible' || embRaw.provider === 'local-llama'
      ? embRaw.provider
      : defaults.provider
  const embedding: KbEmbeddingConfigView = {
    provider,
    localModelId:
      typeof embRaw.localModelId === 'string' && embRaw.localModelId
        ? embRaw.localModelId
        : defaults.localModelId,
    autoStart: embRaw.autoStart === true,
    baseUrl: typeof embRaw.baseUrl === 'string' ? embRaw.baseUrl.slice(0, 512) : '',
    apiKey: typeof embRaw.apiKey === 'string' ? embRaw.apiKey.slice(0, 512) : '',
    model: typeof embRaw.model === 'string' ? embRaw.model.slice(0, 200) : '',
    dims:
      typeof embRaw.dims === 'number' && Number.isInteger(embRaw.dims) && embRaw.dims >= 32 && embRaw.dims <= 4096
        ? embRaw.dims
        : defaults.dims,
    queryPrefix:
      typeof embRaw.queryPrefix === 'string' && provider === 'openai-compatible'
        ? embRaw.queryPrefix.slice(0, 500)
        : defaults.queryPrefix,
    docPrefix:
      typeof embRaw.docPrefix === 'string' && provider === 'openai-compatible'
        ? embRaw.docPrefix.slice(0, 500)
        : defaults.docPrefix,
  }
  const mergeRaw = asRecord(obj.merge)
  const merge: KbMergeSettings = {
    enabled: mergeRaw.enabled !== false,
    docSimThreshold: clamp01(mergeRaw.docSimThreshold, DEFAULT_KB_MERGE_SETTINGS.docSimThreshold),
    coverageThreshold: clamp01(mergeRaw.coverageThreshold, DEFAULT_KB_MERGE_SETTINGS.coverageThreshold),
    chunkSimThreshold: clamp01(mergeRaw.chunkSimThreshold, DEFAULT_KB_MERGE_SETTINGS.chunkSimThreshold),
    lexThreshold: clamp01(mergeRaw.lexThreshold, DEFAULT_KB_MERGE_SETTINGS.lexThreshold),
  }
  const minScoreNum = Number(obj.minScore)
  const minScore = Number.isFinite(minScoreNum)
    ? Math.min(1, Math.max(-1, minScoreNum))
    : KB_DEFAULT_MIN_SCORE
  const portNum = Number(obj.port)
  const port = Number.isInteger(portNum) && portNum >= 1024 && portNum <= 65535 ? portNum : 8473
  const key = typeof obj.key === 'string' ? obj.key.trim().slice(0, 512) : ''
  const peerName =
    typeof obj.peerName === 'string' && obj.peerName.trim()
      ? obj.peerName.trim().slice(0, 120)
      : hostname()
  const seeds = Array.isArray(obj.seeds)
    ? obj.seeds
        .filter((v): v is string => typeof v === 'string')
        .map((v) => v.trim().slice(0, 255))
        .filter(Boolean)
        .slice(0, 32)
    : []
  const share = obj.share === true && key.length > 0
  return {
    version: 1,
    sources,
    embedding,
    merge,
    minScore,
    share,
    discover: obj.discover === true && key.length > 0,
    port,
    key,
    peerName,
    seeds,
  }
}

/** App-side knowledge-base service: config, store, indexer, watchers, provider, export/import. */
export class KbManager {
  private readonly configPath: string
  private readonly dataRoot: string
  private readonly cacheRoot: string
  private readonly store: KbStore
  private readonly indexer: KbIndexer
  private readonly searcher: KbLocalSearcher
  private readonly extractWorker: KbExtractWorker
  private config: StoredKbConfig
  private watchers = new Map<string, FolderWatcher>()
  private providerCache: { key: string; provider: EmbeddingProvider | null } | null = null
  private refreshTimer: NodeJS.Timeout | null = null
  private refreshRequested = false
  private refreshing = false
  private lastRefreshAt = 0
  private lastError = ''
  private started = false
  private closed = false
  private download: KbDownloadStatusView | null = null
  private downloadAbort: AbortController | null = null
  private readonly peers = new Map<string, KbPeerState>()
  private host: KbHostServer | null = null
  private hostPort: number | null = null
  private hostKey = ''
  private hostError = ''
  private networkQueue: Promise<void> = Promise.resolve()
  private readonly remoteDocs = new Map<string, RemoteDocMeta>()

  constructor(options: { extractWorkerPath?: string } = {}) {
    const userData = app.getPath('userData')
    this.dataRoot = join(userData, 'kb')
    this.cacheRoot = join(userData, 'kb-cache')
    mkdirSync(this.dataRoot, { recursive: true })
    this.configPath = join(userData, 'kb-share.json')
    this.config = this.readConfig()
    this.store = new KbStore(join(this.dataRoot, 'kb-index.db'))
    this.extractWorker = new KbExtractWorker(options.extractWorkerPath ?? extractWorkerPath)
    this.indexer = new KbIndexer({
      store: this.store,
      sources: () => this.config.sources,
      embedding: () => this.resolveProvider(),
      mergeSettings: () => this.config.merge,
      extract: (path) => this.extractWorker.extract(path),
      onProgress: () => undefined,
    })
    this.searcher = new KbLocalSearcher({
      store: this.store,
      sources: () => this.config.sources,
      embedding: () => this.resolveProvider(),
    })
  }

  private readConfig(): StoredKbConfig {
    try {
      if (existsSync(this.configPath)) {
        return normalizeConfig(JSON.parse(readFileSync(this.configPath, 'utf8')))
      }
    } catch {
      // fall through to defaults
    }
    return normalizeConfig({})
  }

  private saveConfig(): void {
    mkdirSync(dirname(this.configPath), { recursive: true })
    writeJsonAtomic(this.configPath, this.config, 0o600)
    try {
      restrictFileToOwner(this.configPath)
    } catch {
      // best-effort on filesystems without POSIX modes
    }
  }

  start(): void {
    if (this.started || this.closed) return
    this.started = true
    this.syncWatchers()
    void this.queueNetwork()
    this.scheduleRefresh(2500)
    if (this.config.embedding.autoStart && this.config.embedding.provider === 'local-llama') {
      void this.warmLocalEmbedding().catch(() => false)
    }
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    if (this.refreshTimer) clearTimeout(this.refreshTimer)
    this.refreshTimer = null
    this.downloadAbort?.abort()
    this.downloadAbort = null
    for (const watcher of this.watchers.values()) watcher.close()
    this.watchers.clear()
    const server = this.host
    this.host = null
    this.hostPort = null
    if (server) void server.stop()
    this.peers.clear()
    this.remoteDocs.clear()
    try {
      refreshLanPresence()
    } catch {
      // LAN presence is best-effort during shutdown
    }
    this.indexer.stop()
    this.extractWorker.stop()
    try {
      this.store.close()
    } catch {
      // already closed
    }
  }

  private syncWatchers(): void {
    if (this.closed) return
    const wanted = new Map<string, string>()
    for (const source of this.config.sources) {
      if (source.kind === 'folder' && existsSync(source.path)) {
        wanted.set(source.id, source.path)
      }
    }
    // close any watcher whose source id/path no longer matches the configured sources
    for (const [id, watcher] of [...this.watchers]) {
      const root = this.watcherPaths.get(id)
      if (!root || wanted.get(id) !== root) {
        watcher.close()
        this.watchers.delete(id)
        this.watcherPaths.delete(id)
      }
    }
    for (const [id, root] of wanted) {
      if (this.watchers.has(id)) continue
      const source = this.config.sources.find((item) => item.id === id)
      if (!source) continue
      const watcher = new FolderWatcher(root, () => this.scheduleRefresh(WATCH_DEBOUNCE_MS))
      if (!watcher.active) {
        watcher.close()
        continue
      }
      this.watchers.set(id, watcher)
      this.watcherPaths.set(id, root)
    }
  }

  private readonly watcherPaths = new Map<string, string>()

  private scheduleRefresh(delay = 0): void {
    if (this.closed) return
    if (this.refreshTimer) clearTimeout(this.refreshTimer)
    this.refreshTimer = setTimeout(() => {
      this.refreshTimer = null
      void this.refreshNow()
    }, delay)
  }

  async refreshNow(): Promise<void> {
    if (this.closed) return
    if (this.refreshing) {
      this.refreshRequested = true
      return
    }
    this.refreshing = true
    this.lastRefreshAt = Date.now()
    try {
      do {
        this.refreshRequested = false
        await this.indexer.refresh()
        this.lastError = ''
      } while (this.refreshRequested && !this.closed)
    } catch (error) {
      this.lastError = error instanceof Error ? error.message : String(error)
    } finally {
      this.refreshing = false
    }
  }

  refreshIfStale(maxAgeMs = REFRESH_STALE_MS): void {
    if (Date.now() - this.lastRefreshAt >= maxAgeMs) this.scheduleRefresh(0)
  }

  private localEmbeddingSpec() {
    const catalog = activeEmbeddingCatalog()
    const wanted = this.config.embedding.localModelId
    return catalog.find((spec) => spec.id === wanted) ?? catalog[0] ?? null
  }

  private providerKey(): string {
    const e = this.config.embedding
    return JSON.stringify([
      e.provider,
      e.localModelId,
      e.baseUrl,
      e.apiKey,
      e.model,
      e.dims,
      e.queryPrefix,
      e.docPrefix,
    ])
  }

  private resolveProvider(): EmbeddingProvider | null {
    const key = this.providerKey()
    if (this.providerCache && this.providerCache.key === key) return this.providerCache.provider
    let provider: EmbeddingProvider | null = null
    const emb = this.config.embedding
    try {
      if (emb.provider === 'local-llama') {
        const spec = this.localEmbeddingSpec()
        if (spec && spec.embedding && installedModelFile(spec.id)) {
          provider = createLocalLlamaEmbeddingProvider(spec.id)
        }
      } else {
        const baseUrl = emb.baseUrl.trim()
        const model = emb.model.trim()
        if (baseUrl && model && emb.dims >= 32 && emb.dims <= 4096) {
          let url: URL | null = null
          try {
            url = new URL(baseUrl)
          } catch {
            url = null
          }
          if (url && (url.protocol === 'http:' || url.protocol === 'https:') && !url.username && !url.password) {
            const revision = sha256Hex(
              JSON.stringify([model, emb.dims, emb.queryPrefix || '', emb.docPrefix || '']),
            ).slice(0, 16)
            const profile: EmbeddingProfile = {
              provider: 'openai-compatible',
              modelId: model,
              revision,
              dims: emb.dims,
              maxTokens: 4096,
              ...(emb.queryPrefix ? { queryPrefix: emb.queryPrefix } : {}),
              ...(emb.docPrefix ? { docPrefix: emb.docPrefix } : {}),
            }
            provider = new OpenAiCompatibleEmbeddingProvider({
              baseUrl,
              apiKey: emb.apiKey,
              model,
              profile,
            })
          }
        }
      }
    } catch {
      provider = null
    }
    this.providerCache = { key, provider }
    return provider
  }

  /** Called whenever the model download completes or settings change. */
  private resetProviderCache(): void {
    this.providerCache = null
  }

  /**
   * Load the local embedding slot ahead of the first query. Called at app
   * start when the "start embedding model" switch is on, and after the model
   * is installed or the switch is turned on. Missing model / external
   * provider / unavailable runtime just leave search lazy or lexical.
   */
  async warmLocalEmbedding(): Promise<boolean> {
    if (this.config.embedding.provider !== 'local-llama') return false
    const spec = this.localEmbeddingSpec()
    if (!spec || !installedModelFile(spec.id)) return false
    const provider = this.resolveProvider()
    if (!(provider instanceof LocalLlamaEmbeddingProvider)) return false
    try {
      await provider.warmUp()
      return true
    } catch {
      return false
    }
  }

  modelStatus(): KbManageStatusView['model'] {
    const spec = this.localEmbeddingSpec()
    const embedding = spec?.embedding
    return {
      id: spec?.id ?? this.config.embedding.localModelId,
      label: spec?.label ?? this.config.embedding.localModelId,
      installed: Boolean(spec && installedModelFile(spec.id)),
      weightGB: spec?.weightGB ?? 0,
      dims: embedding?.dims ?? this.config.embedding.dims,
    }
  }

  getSettings(): KbSettingsView {
    return {
      sources: this.config.sources.map((source) => ({
        ...source,
        ...(source.excludedFolders ? { excludedFolders: [...source.excludedFolders] } : {}),
      })),
      embedding: { ...this.config.embedding },
      merge: { ...this.config.merge },
      minScore: this.config.minScore,
      share: this.config.share,
      discover: this.config.discover,
      port: this.config.port,
      key: this.config.key,
      peerName: this.config.peerName,
      seeds: [...this.config.seeds],
    }
  }

  setSettings(patch: KbSettingsPatch): KbSettingsView {
    if (patch.port !== undefined) {
      const port = Number(patch.port)
      if (!Number.isInteger(port) || port < 1024 || port > 65535) {
        throw new Error('LAN port must be an integer between 1024 and 65535')
      }
    }
    const nextShare = patch.share !== undefined ? patch.share === true : this.config.share
    const nextKey = (patch.key !== undefined ? String(patch.key) : this.config.key).trim()
    if (nextShare && !nextKey) {
      throw new Error('LAN sharing requires a team key')
    }
    const next = normalizeConfig({
      ...this.config,
      ...(patch.share !== undefined ? { share: patch.share } : {}),
      ...(patch.discover !== undefined ? { discover: patch.discover } : {}),
      ...(patch.port !== undefined ? { port: patch.port } : {}),
      ...(patch.key !== undefined ? { key: patch.key } : {}),
      ...(patch.peerName !== undefined ? { peerName: patch.peerName } : {}),
      ...(patch.seeds !== undefined ? { seeds: patch.seeds } : {}),
      embedding: {
        ...this.config.embedding,
        ...(patch.embedding ?? {}),
        ...((patch.embedding?.provider ?? this.config.embedding.provider) === 'local-llama'
          ? {
              queryPrefix: this.config.embedding.queryPrefix,
              docPrefix: this.config.embedding.docPrefix,
            }
          : {}),
      },
      merge: { ...this.config.merge, ...(patch.merge ?? {}) },
      ...(patch.minScore !== undefined ? { minScore: patch.minScore } : {}),
    })
    const emb = patch.embedding
    if (emb?.dims !== undefined) {
      const dims = Number(emb.dims)
      if (!Number.isInteger(dims) || dims < 32 || dims > 4096) {
        throw new Error('embedding dimension must be an integer between 32 and 4096')
      }
    }
    if (emb?.baseUrl && emb.baseUrl.trim()) {
      let url: URL
      try {
        url = new URL(emb.baseUrl.trim())
      } catch {
        throw new Error('embedding endpoint URL is invalid')
      }
      if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.username || url.password) {
        throw new Error('embedding endpoint must be an http(s) URL without embedded credentials')
      }
    }
    const prev = this.config
    const providerChanged = this.providerKeyFor(next) !== this.providerKeyFor(prev)
    const lanChanged =
      prev.share !== next.share ||
      prev.discover !== next.discover ||
      prev.port !== next.port ||
      prev.key !== next.key ||
      prev.peerName !== next.peerName ||
      JSON.stringify(prev.seeds) !== JSON.stringify(next.seeds)
    const keyChanged = prev.key !== next.key
    this.config = next
    this.saveConfig()
    if (keyChanged) {
      this.peers.clear()
      this.remoteDocs.clear()
    }
    if (lanChanged) void this.queueNetwork()
    if (providerChanged) {
      this.resetProviderCache()
      this.scheduleRefresh(0)
    }
    const autoStartTurnedOn = prev.embedding.autoStart !== true && next.embedding.autoStart === true
    if (
      next.embedding.autoStart &&
      next.embedding.provider === 'local-llama' &&
      (providerChanged || autoStartTurnedOn)
    ) {
      void this.warmLocalEmbedding().catch(() => false)
    }
    return this.getSettings()
  }

  private providerKeyFor(config: StoredKbConfig): string {
    const e = config.embedding
    return JSON.stringify([
      e.provider,
      e.localModelId,
      e.baseUrl,
      e.apiKey,
      e.model,
      e.dims,
      e.queryPrefix,
      e.docPrefix,
    ])
  }

  async addSource(kind: 'folder' | 'file'): Promise<KbSourceAddResult> {
    const result = await dialog.showOpenDialog({
      title: kind === 'folder' ? '添加知识库目录' : '添加知识库文件',
      properties: kind === 'folder' ? ['openDirectory'] : ['openFile', 'multiSelections'],
    })
    if (result.canceled || result.filePaths.length === 0) return { ok: false, canceled: true }
    let sources = this.config.sources
    let added = 0
    let error = ''
    for (const path of result.filePaths) {
      const attempt = addKnowledgeSource(sources, { kind, path })
      if (attempt.reason === 'added' && attempt.source) {
        sources = attempt.sources
        added++
      } else if (attempt.reason === 'duplicate' || attempt.reason === 'covered') {
        error = 'already in the knowledge base'
      } else if (attempt.reason === 'overlap') {
        error = 'source overlaps an existing folder source'
      } else if (attempt.reason === 'missing') {
        error = 'path does not exist'
      } else {
        error = 'selected path has the wrong kind'
      }
    }
    if (added > 0) {
      this.config = { ...this.config, sources }
      this.saveConfig()
      this.syncWatchers()
      this.scheduleRefresh(50)
    }
    return { ok: added > 0, added, ...(error ? { error } : {}) }
  }

  removeSource(id: string): KbSettingsView {
    const sources = removeKnowledgeSource(this.config.sources, id)
    if (sources.length !== this.config.sources.length) {
      this.config = { ...this.config, sources }
      this.saveConfig()
      this.syncWatchers()
      this.scheduleRefresh(50)
    }
    return this.getSettings()
  }

  /** Presence hooks called by local-models/lan-share (same UDP 45991 announcements). */
  lanState(): { share: boolean; discover: boolean } {
    const hasKey = this.config.key.trim().length > 0 && !this.closed
    return {
      // only advertise the KB service when the host actually bound its port
      share: hasKey && this.config.share && this.host?.isRunning() === true,
      discover: hasKey && this.config.discover,
    }
  }

  /** Absolute paths of configured sources (used to extend the Ask CLI sandbox). */
  sourcePaths(): string[] {
    return this.config.sources.map((source) => source.path)
  }

  private instanceId(): string {
    return readLanInstanceId()
  }

  displayName(): string {
    return this.config.peerName.trim() || hostname()
  }

  lanAnnouncement(): unknown | null {
    const key = this.config.key.trim()
    if (!key || !this.config.share || this.closed || this.host?.isRunning() !== true) return null
    const profile = this.store.getEmbeddingProfile()
    const counts = this.store.counts()
    return buildPresenceBlock(
      {
        instanceId: this.instanceId(),
        name: this.displayName(),
        port: this.hostPort ?? this.config.port,
        docs: counts.docs,
        chunks: counts.chunks,
        embedded: counts.embedded,
        embed: profile
          ? { modelId: profile.modelId, dims: profile.dims, revision: profile.revision }
          : null,
      },
      key,
    )
  }

  handleLanAnnouncement(raw: unknown, context: { instanceId: string; name: string; address: string }): void {
    const key = this.config.key.trim()
    if (!key || this.closed) return
    if (raw === undefined || raw === null) {
      this.peers.delete(context.instanceId)
      return
    }
    if (context.instanceId === this.instanceId()) return
    const record = verifyPresenceBlock(raw, {
      instanceId: context.instanceId,
      name: context.name,
      key,
      address: context.address,
    })
    if (!record) return
    this.peers.set(record.peerId, {
      peerId: record.peerId,
      name: record.name,
      address: record.address,
      port: record.port,
      docs: record.docs,
      chunks: record.chunks,
      embedded: record.embedded,
      embed: record.embed,
      lastSeen: record.seenAt,
    })
  }

  private livePeers(): KbPeerState[] {
    const now = Date.now()
    const out: KbPeerState[] = []
    for (const [id, peer] of this.peers) {
      if (now - peer.lastSeen > 15_000) this.peers.delete(id)
      else out.push(peer)
    }
    return out.sort((a, b) => a.name.localeCompare(b.name))
  }

  visiblePeers(): KbPeerView[] {
    const localProfile = this.resolveProvider()?.profile ?? this.store.getEmbeddingProfile()
    return this.livePeers().map((peer) => ({
      peerId: peer.peerId,
      name: peer.name,
      address: peer.address,
      port: peer.port,
      docs: peer.docs,
      chunks: peer.chunks,
      embedded: peer.embedded,
      embed: peer.embed,
      compatible: Boolean(
        peer.embed &&
          localProfile &&
          peer.embed.modelId === localProfile.modelId &&
          peer.embed.dims === localProfile.dims &&
          peer.embed.revision === localProfile.revision,
      ),
      lastSeen: peer.lastSeen,
    }))
  }

  private seedCandidates(): Array<{ peerId: string; name: string; address: string; port: number }> {
    const out: Array<{ peerId: string; name: string; address: string; port: number }> = []
    for (const raw of this.config.seeds) {
      const seed = raw.trim()
      const idx = seed.lastIndexOf(':')
      if (idx <= 0) continue
      const host = seed.slice(0, idx).trim()
      const port = Number(seed.slice(idx + 1))
      if (!host || !Number.isInteger(port) || port < 1024 || port > 65535) continue
      out.push({ peerId: 'seed:' + host + ':' + port, name: seed, address: host, port })
    }
    return out
  }

  private peerCandidates(): Array<{ peerId: string; name: string; address: string; port: number }> {
    if (!this.config.discover || !this.config.key.trim()) return []
    const seen = new Set<string>()
    const out: Array<{ peerId: string; name: string; address: string; port: number }> = []
    for (const peer of this.livePeers()) {
      const key = peer.address + ':' + peer.port
      if (seen.has(key)) continue
      seen.add(key)
      out.push({ peerId: peer.peerId, name: peer.name, address: peer.address, port: peer.port })
    }
    for (const seed of this.seedCandidates()) {
      const key = seed.address + ':' + seed.port
      if (seen.has(key)) continue
      seen.add(key)
      out.push(seed)
    }
    return out
  }

  private queueNetwork(): Promise<void> {
    const next = this.networkQueue.then(
      () => this.applyNetwork(),
      () => this.applyNetwork(),
    )
    this.networkQueue = next.catch(() => undefined)
    return next
  }

  private async applyNetwork(): Promise<void> {
    if (this.closed) return
    const key = this.config.key.trim()
    const shouldShare = this.config.share && key.length > 0
    if (shouldShare) {
      if (
        this.host?.isRunning() &&
        this.host.port() === this.config.port &&
        this.hostKey === key
      ) {
        // already serving on the same port with the same key
      } else {
        const old = this.host
        this.host = null
        this.hostPort = null
        this.hostKey = ''
        if (old) await old.stop()
        const server = new KbHostServer({
          port: this.config.port,
          key,
          backend: this.createHostBackend(),
        })
        try {
          const port = await server.start()
          if (this.closed) {
            await server.stop()
            return
          }
          this.host = server
          this.hostPort = port
          this.hostKey = key
          this.hostError = ''
        } catch (error) {
          this.hostError = error instanceof Error ? error.message : String(error)
          this.host = null
          this.hostPort = null
          this.hostKey = ''
          try {
            await server.stop()
          } catch {
            // already stopped
          }
        }
      }
    } else {
      if (this.host) {
        const old = this.host
        this.host = null
        this.hostPort = null
        this.hostKey = ''
        await old.stop()
      }
      this.hostError = ''
    }
    try {
      refreshLanPresence()
    } catch {
      // presence is best-effort
    }
  }

  private createHostBackend(): KbHostBackend {
    return {
      info: () => {
        const counts = this.store.counts()
        const profile = this.store.getEmbeddingProfile()
        return {
          peerId: this.instanceId(),
          name: this.displayName(),
          docs: counts.docs,
          chunks: counts.chunks,
          embedded: counts.embedded,
          embed: profile
            ? { modelId: profile.modelId, dims: profile.dims, revision: profile.revision }
            : null,
        }
      },
      files: (offset, limit) => this.searcher.hostFiles(offset, limit),
      search: async (input) => {
        const profile = this.store.getEmbeddingProfile()
        const vector =
          input.queryVector &&
          profile &&
          input.modelId === profile.modelId &&
          input.dims === profile.dims &&
          input.revision === profile.revision
            ? input.queryVector
            : null
        const detail = await this.searcher.searchDetailed(input.q, input.limit, vector)
        const hits = detail.hits.map((hit) => ({
          docId: hit.docId,
          name: hit.name,
          folder: hit.folder,
          ext: hit.ext,
          contentHash: hit.contentHash ?? '',
          snippet: hit.snippet,
          start: hit.start ?? 0,
          mode: hit.mode,
          ...(hit.score !== undefined ? { score: hit.score } : {}),
        }))
        const mode: KbHostSearchResult['mode'] = detail.hits[0]?.mode ?? (vector ? 'vector' : 'lexical')
        return { hits, mode }
      },
      text: (docId, offset, maxChars) => this.searcher.hostText(docId, offset, maxChars),
      content: (docId) => this.searcher.hostContent(docId),
    }
  }

  private normalizeLocalPath(path: string): string {
    const resolved = resolve(path)
    return process.platform === 'win32' ? resolved.toLowerCase() : resolved
  }

  isRemoteCachePath(path: string): boolean {
    return isInsideCacheRoot(this.cacheRoot, path) && this.remoteDocs.has(this.normalizeLocalPath(path))
  }

  async ensureRemoteFile(path: string): Promise<boolean> {
    const remote = this.remoteDocs.get(this.normalizeLocalPath(path))
    if (!remote) return false
    const metaPath = path + '.meta.json'
    try {
      if (existsSync(path) && existsSync(metaPath)) {
        const meta = JSON.parse(readFileSync(metaPath, 'utf8')) as {
          contentHash?: unknown
          docId?: unknown
        }
        if (meta.contentHash === remote.contentHash && meta.docId === remote.docId) return true
      }
    } catch {
      // stale or unreadable cache metadata: re-download below
    }
    const client = new KbRemoteClient({
      baseUrl: 'http://' + remote.address + ':' + remote.port,
      key: this.config.key,
      timeoutMs: 30_000,
    })
    const response = await client.content(remote.docId, 30_000)
    const bytes = Buffer.from(await response.arrayBuffer())
    if (bytes.length > 64 * 1024 * 1024) throw new Error('remote document is too large to cache')
    mkdirSync(dirname(path), { recursive: true })
    const temp = path + '.part'
    try {
      writeFileSync(temp, bytes)
      renameSync(temp, path)
      writeFileSync(
        metaPath,
        JSON.stringify({
          contentHash: remote.contentHash,
          peerId: remote.peerId,
          docId: remote.docId,
          name: remote.name,
        }),
        'utf8',
      )
    } catch (error) {
      try {
        if (existsSync(temp)) unlinkSync(temp)
      } catch {}
      throw error
    }
    return true
  }

  status(): KbManageStatusView {
    const progress = this.indexer.progress()
    const profile = this.resolveProvider()?.profile ?? this.store.getEmbeddingProfile()
    return {
      counts: {
        docs: progress.docs,
        locations: progress.locations,
        chunks: progress.chunks,
        embedded: progress.embedded,
        pending: progress.pending,
        failed: progress.failed,
      },
      syncing: progress.syncing,
      embedding: progress.embedding,
      embeddingState: progress.embeddingState,
      profile: profile
        ? {
            provider: profile.provider,
            modelId: profile.modelId,
            revision: profile.revision,
            dims: profile.dims,
            maxTokens: profile.maxTokens,
          }
        : null,
      model: this.modelStatus(),
      download: this.download ? { ...this.download } : null,
      lastError: this.hostError || this.lastError,
      sharing: Boolean(this.host?.isRunning()),
      discovering: this.config.discover && this.config.key.trim().length > 0,
      hostPort: this.hostPort,
      hostError: this.hostError,
      addresses: localAddresses(),
      peers: this.visiblePeers(),
    }
  }

  summary(): KbSummaryView {
    this.refreshIfStale()
    return this.searcher.summary()
  }

  listFiles(): KbFileEntry[] {
    this.refreshIfStale()
    return this.searcher.listFiles()
  }

  async search(
    query: string,
    limit: number,
    options: { scope?: 'auto' | 'local' | 'lan' } = {},
  ): Promise<KbSearchResult[]> {
    this.refreshIfStale()
    const q = query.trim().slice(0, 200)
    if (!q) return []
    const max = Math.max(1, Math.min(20, Math.floor(Number.isFinite(limit) ? limit : 8)))
    const scope: 'auto' | 'local' | 'lan' =
      options.scope === 'local' || options.scope === 'lan' ? options.scope : 'auto'
    const embed = await this.searcher.embedQuery(q)
    const storeProfile = this.store.getEmbeddingProfile()
    const localVector =
      embed.vector &&
      embed.profile &&
      profileMatches(storeProfile, embed.profile) &&
      this.store.counts().embedded > 0
        ? embed.vector
        : null
    const localDetail = await this.searcher.searchDetailed(q, max, localVector)
    const localHits: KbSearchResult[] = localDetail.hits.map((hit) => ({
      ...hit,
      sourceLabel: 'local',
    }))
    if (scope !== 'local' && this.config.discover && this.config.key.trim()) {
      const localSufficient =
        scope === 'auto' &&
        localHits.length > 0 &&
        localDetail.vectorActive &&
        localDetail.bestSim !== null &&
        localDetail.bestSim >= this.config.minScore
      if (!localSufficient) {
        let peers = this.peerCandidates()
        if (peers.length === 0) {
          try {
            probeLanPeers()
          } catch {
            // probe is best-effort
          }
          await new Promise((resolveDelay) => setTimeout(resolveDelay, 250))
          peers = this.peerCandidates()
        }
        if (peers.length > 0) {
          const queryVector = embed.vector && embed.profile ? embed.vector : null
          const sendModel = queryVector && embed.profile ? embed.profile : null
          const settled = await Promise.all(
            peers.map(async (peer): Promise<KbSearchSourceHits | null> => {
              try {
                const client = new KbRemoteClient({
                  baseUrl: 'http://' + peer.address + ':' + peer.port,
                  key: this.config.key,
                  timeoutMs: 1200,
                })
                const reply = await client.search({
                  q,
                  limit: max,
                  queryVector,
                  ...(sendModel
                    ? {
                        modelId: sendModel.modelId,
                        dims: sendModel.dims,
                        revision: sendModel.revision,
                      }
                    : {}),
                })
                const hits: KbSearchResult[] = []
                for (const hit of reply.hits) {
                  const cachePath = remoteDocCachePath(
                    this.cacheRoot,
                    peer.peerId,
                    hit.docId,
                    hit.name,
                  )
                  this.remoteDocs.set(this.normalizeLocalPath(cachePath), {
                    peerId: peer.peerId,
                    peerName: peer.name,
                    address: peer.address,
                    port: peer.port,
                    docId: hit.docId,
                    name: safeFileName(hit.name),
                    contentHash: hit.contentHash,
                  })
                  hits.push({
                    path: cachePath,
                    folder: hit.folder,
                    name: hit.name,
                    ext: hit.ext,
                    snippet: hit.snippet,
                    docId: hit.docId,
                    mode: hit.mode,
                    contentHash: hit.contentHash,
                    start: hit.start,
                    sourceLabel: peer.name || peer.address,
                  })
                }
                return {
                  sourceId: peer.peerId,
                  sourceLabel: peer.name || peer.address,
                  hits,
                }
              } catch {
                return null
              }
            }),
          )
          const peerSources = settled.filter(
            (source): source is KbSearchSourceHits => source !== null && source.hits.length > 0,
          )
          if (peerSources.length > 0) {
            return fuseSearchSources(
              [
                { sourceId: 'local', sourceLabel: 'local', hits: localHits },
                ...peerSources,
              ],
              max,
              'local',
            )
          }
        }
      }
    }
    return localHits
  }

  async read(path: string, offset: number): Promise<KbReadResult> {
    const remote = this.remoteDocs.get(this.normalizeLocalPath(path))
    if (remote) {
      try {
        const client = new KbRemoteClient({
          baseUrl: 'http://' + remote.address + ':' + remote.port,
          key: this.config.key,
        })
        const page = await client.text(remote.docId, offset, KB_READ_CHUNK_CHARS, 8000)
        return { text: page.text, totalChars: page.totalChars, offset: page.offset }
      } catch (error) {
        throw new Error(
          'knowledge-base source peer "' +
            remote.peerName +
            '" is unavailable: ' +
            (error instanceof Error ? error.message : String(error)),
        )
      }
    }
    return this.searcher.read(path, offset)
  }

  canGrantMention(path: string): boolean {
    return this.searcher.canAccessPath(path)
  }

  listDocuments(): KbDocumentView[] {
    return this.store
      .listDocuments()
      .slice(0, 500)
      .map((doc) => ({
        docId: doc.docId,
        status: doc.status,
        contentHash: doc.contentHash,
        bodyChars: doc.bodyChars,
        truncated: doc.truncated,
        chunks: doc.chunks,
        embedded: doc.embedded,
        pending: doc.pending,
        failed: doc.failed,
        mergeChecked: doc.mergeChecked,
        updatedAt: doc.updatedAt,
        locations: doc.locations.map((loc) => ({
          relPath: loc.relPath,
          name: loc.name,
          folder: loc.folder,
          ext: loc.ext,
          sizeBytes: loc.sizeBytes,
          mtimeMs: loc.mtimeMs,
          canonical: loc.canonical,
          mergeSimilarity: loc.mergeSimilarity,
        })),
      }))
  }

  refreshIndex(): void {
    this.scheduleRefresh(0)
  }

  reembedAll(): void {
    this.store.resetEmbeddings()
    this.scheduleRefresh(0)
  }

  async testEmbedding(): Promise<KbEmbeddingTestView> {
    const provider = this.resolveProvider()
    if (!provider) {
      const emb = this.config.embedding
      if (emb.provider === 'local-llama') {
        return { ok: false, detail: 'embedding model is not installed or not found in the catalogue' }
      }
      return { ok: false, detail: 'embedding endpoint is not configured (URL, model and dimension required)' }
    }
    const started = Date.now()
    try {
      const vectors = await provider.embed(['知识库连接测试'], 'query')
      const vec = vectors[0]
      const ms = Date.now() - started
      if (!vec || vec.length === 0) return { ok: false, detail: 'embedding endpoint returned no vector' }
      return { ok: true, dims: vec.length, detail: vec.length + ' dims in ' + ms + ' ms' }
    } catch (error) {
      return { ok: false, detail: error instanceof Error ? error.message : String(error) }
    }
  }

  /**
   * Optional local-only embedding for compact app-side task receipts.
   * Uses the installed local embedding slot only (never the configured
   * OpenAI-compatible endpoint, so task summaries do not leave the machine).
   * Invalid/unbounded input or any provider failure returns null; callers keep
   * their lexical path.
   */
  async embedMemoryTexts(raw: unknown): Promise<number[][] | null> {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
    const input = raw as Record<string, unknown>
    const kind = input.kind === 'query' || input.kind === 'doc' ? input.kind : null
    if (!kind || !Array.isArray(input.texts)) return null
    if (input.texts.length === 0 || input.texts.length > 24) return null
    const cleaned: string[] = []
    for (const value of input.texts) {
      if (typeof value !== 'string') return null
      const text = value.trim()
      if (!text || text.length > 4000) return null
      cleaned.push(text)
    }
    if (this.config.embedding.provider !== 'local-llama') return null
    const provider = this.resolveProvider()
    if (!(provider instanceof LocalLlamaEmbeddingProvider)) return null
    try {
      const vectors = await provider.embed(cleaned, kind)
      if (vectors.length !== cleaned.length) return null
      const out: number[][] = []
      for (const vector of vectors) {
        if (vector.length !== provider.profile.dims) return null
        out.push(Array.from(vector))
      }
      return out
    } catch {
      return null
    }
  }

  async installEmbeddingModel(): Promise<{ ok: boolean; canceled?: boolean; error?: string }> {
    const spec = this.localEmbeddingSpec()
    if (!spec) return { ok: false, error: 'no embedding model in the catalogue' }
    if (installedModelFile(spec.id)) return { ok: true }
    if (this.download?.active) return { ok: false, error: 'embedding model download is already running' }
    const abort = new AbortController()
    this.downloadAbort = abort
    this.download = { active: true, modelId: spec.id, phase: 'resolving', received: 0, total: 0 }
    try {
      await installModel(spec, {
        source: 'auto',
        mirrorBase: '',
        signal: abort.signal,
        onProgress: (event) => {
          this.download = {
            active: event.phase !== 'done' && event.phase !== 'error' && event.phase !== 'cancelled',
            modelId: spec.id,
            phase: event.phase,
            received: event.received,
            total: event.total,
            ...(event.error ? { error: event.error } : {}),
          }
        },
      })
      this.download = { active: false, modelId: spec.id, phase: 'done' }
      this.resetProviderCache()
      this.scheduleRefresh(0)
      if (this.config.embedding.autoStart && this.config.embedding.provider === 'local-llama') {
        void this.warmLocalEmbedding().catch(() => false)
      }
      return { ok: true }
    } catch (error) {
      const cancelled = abort.signal.aborted || (error instanceof Error && error.name === 'AbortError')
      const message = error instanceof Error ? error.message : String(error)
      this.download = { active: false, modelId: spec.id, phase: 'error', error: cancelled ? 'cancelled' : message }
      return { ok: false, ...(cancelled ? { canceled: true } : {}), error: message }
    } finally {
      this.downloadAbort = null
    }
  }

  async exportBundle(): Promise<KbExportView> {
    try {
      const stamp = new Date().toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-')
      const picked = await dialog.showSaveDialog({
        title: '导出知识库',
        defaultPath: join(app.getPath('documents'), 'easyoffice-kb-' + stamp + '.json'),
        filters: [{ name: 'EasyOffice Knowledge Base', extensions: ['json'] }],
      })
      if (picked.canceled || !picked.filePath) return { ok: false, canceled: true }
      const bundle = buildKbExportBundle(this.store, {
        merge: this.config.merge,
        minScore: this.config.minScore,
        embedding: this.config.embedding,
      })
      const text = JSON.stringify(bundle, null, 2)
      writeFileSync(picked.filePath, text, 'utf8')
      return {
        ok: true,
        path: picked.filePath,
        documents: bundle.documents.length,
        bytes: Buffer.byteLength(text, 'utf8'),
      }
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
  }

  async importBundle(): Promise<KbImportView> {
    try {
      const picked = await dialog.showOpenDialog({
        title: '导入知识库',
        properties: ['openFile'],
        filters: [{ name: 'EasyOffice Knowledge Base', extensions: ['json'] }],
      })
      if (picked.canceled || picked.filePaths.length === 0) return { ok: false, canceled: true }
      const file = picked.filePaths[0]!
      const stat = statSync(file)
      if (stat.size > 512 * 1024 * 1024) throw new Error('knowledge-base bundle is too large (512MB cap)')
      let raw: unknown
      try {
        raw = JSON.parse(readFileSync(file, 'utf8'))
      } catch {
        throw new Error('bundle is not valid JSON')
      }
      const parsed = parseKbImportBundle(raw)
      const stamp = new Date().toISOString().replace(/[-:.]/g, '').slice(0, 15)
      const importDir = join(this.dataRoot, 'imported', stamp)
      let materialized: { imported: number; skipped: number }
      try {
        materialized = materializeImportedDocuments(importDir, parsed.documents)
      } catch (error) {
        rmSync(importDir, { recursive: true, force: true })
        throw error
      }
      const attempt = addKnowledgeSource(this.config.sources, {
        kind: 'folder',
        path: importDir,
      })
      if (attempt.reason !== 'added' && attempt.reason !== 'duplicate') {
        rmSync(importDir, { recursive: true, force: true })
        throw new Error('could not register imported folder: ' + attempt.reason)
      }
      this.config = { ...this.config, sources: attempt.sources }
      this.saveConfig()
      this.syncWatchers()
      this.scheduleRefresh(50)
      const skipped = parsed.skipped + materialized.skipped
      return {
        ok: true,
        imported: materialized.imported,
        sourcePath: importDir,
        ...(skipped > 0 ? { error: skipped + ' empty documents skipped' } : {}),
      }
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
  }

  /** Exposed for tests/diagnostics: current stored profile. */
  embeddingProfile(): EmbeddingProfile | null {
    return this.store.getEmbeddingProfile()
  }
}
