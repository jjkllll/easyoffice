import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { randomBytes } from 'node:crypto'
import { mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { app, ipcMain, safeStorage, shell, webContents } from 'electron'
import {
  defaultAiSettings,
  resolveAiSettings,
  sanitizeAiSettings,
  selectCustomEndpoint,
  upsertCustomEndpoint,
  type AiCustomEndpoint,
  type AiSettings,
} from '@easyoffice/ai-provider'
import { restrictFileToOwner, writeJsonAtomic } from '@easyoffice/electron-utils'
import {
  FREE_TOKEN_CHANNELS,
  FREE_TOKEN_ENDPOINT_ID,
  FREE_TOKEN_MODEL_ID,
  type FreeTokenActionResult,
  type FreeTokenCatalog,
  type FreeTokenCatalogSnapshot,
  type FreeTokenLinkKind,
  type FreeTokenPoolStatus,
  type FreeTokenReachabilityMap,
  type FreeTokenProvider,
} from '../shared/free-tokens-api'
import {
  buildChatCandidates,
  callFirstUsableUpstream,
  describeFreePoolError,
  FreePoolError,
  isHttpsUrl,
  providerModelOrder,
} from './free-token-router'
import { updateServiceBaseUrl } from './update-policy'

const CATALOG_FRESH_MS = 5 * 60_000
const CATALOG_TIMEOUT_MS = 6_000
const VALIDATE_TIMEOUT_MS = 25_000
const MAX_REQUEST_BYTES = 20 * 1024 * 1024

// ---------- paths / small helpers ----------

function baseDir(): string {
  return join(app.getPath('userData'), 'free-tokens')
}

function catalogPath(): string {
  return join(baseDir(), 'catalog.json')
}

function poolPath(): string {
  return join(baseDir(), 'pool.json')
}

function aiSettingsPath(): string {
  return join(app.getPath('userData'), 'ai-settings.json')
}

function log(...args: unknown[]): void {
  console.log('[free-tokens]', ...args)
}

function writeOwnerJson(path: string, value: unknown): void {
  mkdirSync(baseDir(), { recursive: true, mode: 0o700 })
  writeJsonAtomic(path, value, 0o600)
  restrictFileToOwner(path)
}

// ---------- catalog normalisation / cache ----------

function normalizeProvider(raw: unknown): FreeTokenProvider | null {
  const p = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : null
  if (!p) return null
  const id = typeof p.id === 'string' ? p.id.trim() : ''
  const name = typeof p.name === 'string' ? p.name.trim() : ''
  const baseUrl = typeof p.baseUrl === 'string' ? p.baseUrl.trim() : ''
  if (!id || !name || !isHttpsUrl(baseUrl)) return null
  const region = p.region === 'intl' || p.region === 'both' ? p.region : 'cn'
  const claimMode =
    p.claimMode === 'oauth' || p.claimMode === 'device-code' ? p.claimMode : 'manual-key'
  const protocol =
    p.protocol === 'anthropic' || p.protocol === 'gemini' ? p.protocol : 'openai-compatible'
  const models = Array.isArray(p.models)
    ? p.models.filter((m): m is string => typeof m === 'string' && !!m.trim()).map((m) => m.trim())
    : []
  const steps = Array.isArray(p.steps)
    ? p.steps.filter((s): s is string => typeof s === 'string' && !!s.trim()).map((s) => s.trim())
    : []
  const optional = (value: unknown): string | undefined =>
    typeof value === 'string' && value.trim() ? value.trim() : undefined
  const provider: FreeTokenProvider = {
    id,
    name,
    region,
    directInCn: p.directInCn === true,
    claimMode,
    protocol,
    baseUrl: baseUrl.replace(/\/+$/, ''),
    models,
    freeTier: typeof p.freeTier === 'string' ? p.freeTier.trim() : '',
    steps,
    enabled: p.enabled !== false,
    sortOrder: typeof p.sortOrder === 'number' && Number.isFinite(p.sortOrder) ? p.sortOrder : 100,
  }
  const defaultModel = optional(p.defaultModel)
  if (defaultModel) provider.defaultModel = defaultModel
  for (const key of ['website', 'loginUrl', 'claimUrl', 'minAppVersion'] as const) {
    const value = optional(p[key])
    if (value && (key === 'minAppVersion' || isHttpsUrl(value))) provider[key] = value
  }
  const notes = optional(p.notes)
  if (notes) provider.notes = notes
  if (Array.isArray(p.tags)) {
    const tags = p.tags.filter((t): t is string => typeof t === 'string' && !!t.trim())
    if (tags.length > 0) provider.tags = tags
  }
  if (p.limits && typeof p.limits === 'object') {
    const rawLimits = p.limits as Record<string, unknown>
    const limits: FreeTokenProvider['limits'] = {}
    for (const key of ['rpm', 'rpd', 'tpm', 'tpd'] as const) {
      const value = rawLimits[key]
      if (typeof value === 'number' && Number.isFinite(value) && value >= 0) limits[key] = value
    }
    if (Object.keys(limits).length > 0) provider.limits = limits
  }
  return provider
}

function normalizeCatalog(raw: unknown): FreeTokenCatalog | null {
  const root = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : null
  if (!root) return null
  const providers = Array.isArray(root.providers)
    ? root.providers.map(normalizeProvider).filter((p): p is FreeTokenProvider => p !== null)
    : []
  return {
    updatedAt: typeof root.updatedAt === 'string' ? root.updatedAt : '',
    version: typeof root.version === 'number' && Number.isFinite(root.version) ? root.version : 0,
    title: typeof root.title === 'string' && root.title.trim() ? root.title.trim() : '免费 Token',
    intro: typeof root.intro === 'string' ? root.intro : '',
    announcement: typeof root.announcement === 'string' ? root.announcement : '',
    providers,
  }
}

interface CatalogCacheFile {
  etag: string | null
  fetchedAt: string
  catalog: FreeTokenCatalog
}

let memoryCatalog: CatalogCacheFile | null | undefined
let lastNetworkFetchAt = 0
let catalogFetchInFlight: Promise<FreeTokenCatalogSnapshot> | null = null

function loadCatalogCacheFromDisk(): CatalogCacheFile | null {
  try {
    const raw = JSON.parse(readFileSync(catalogPath(), 'utf8')) as Record<string, unknown>
    const catalog = normalizeCatalog(raw.catalog)
    if (!catalog) return null
    return {
      etag: typeof raw.etag === 'string' ? raw.etag : null,
      fetchedAt: typeof raw.fetchedAt === 'string' ? raw.fetchedAt : new Date(0).toISOString(),
      catalog,
    }
  } catch {
    return null
  }
}

function ensureCatalogLoaded(): CatalogCacheFile | null {
  if (memoryCatalog === undefined) memoryCatalog = loadCatalogCacheFromDisk()
  return memoryCatalog
}

async function fetchCatalogFromNetwork(
  cached: CatalogCacheFile | null,
): Promise<{ ok: true; cache: CatalogCacheFile; from304: boolean } | { ok: false; error: string }> {
  const base = updateServiceBaseUrl()
  if (!base) return { ok: false, error: '未配置服务地址，无法更新免费 Token 目录' }
  try {
    const url = new URL(`${base}/api/free-tokens/catalog`)
    url.searchParams.set('appVersion', app.getVersion())
    const headers: Record<string, string> = { Accept: 'application/json' }
    if (cached?.etag) headers['If-None-Match'] = cached.etag
    const res = await fetch(url, {
      headers,
      signal: AbortSignal.timeout(CATALOG_TIMEOUT_MS),
    })
    if (res.status === 304 && cached) {
      await res.body?.cancel().catch(() => {})
      return { ok: true, cache: cached, from304: true }
    }
    if (!res.ok) {
      await res.body?.cancel().catch(() => {})
      return { ok: false, error: `目录接口返回 HTTP ${res.status}` }
    }
    const catalog = normalizeCatalog(await res.json())
    if (!catalog) return { ok: false, error: '目录内容格式不正确' }
    const cache: CatalogCacheFile = {
      etag: res.headers.get('etag'),
      fetchedAt: new Date().toISOString(),
      catalog,
    }
    memoryCatalog = cache
    try {
      writeOwnerJson(catalogPath(), cache)
    } catch (err) {
      log('catalog cache write failed:', String((err as Error)?.message ?? err))
    }
    return { ok: true, cache, from304: false }
  } catch (err) {
    return { ok: false, error: String((err as Error)?.message ?? err) }
  }
}

function snapshotFromCache(
  cache: CatalogCacheFile | null,
  error?: string,
): FreeTokenCatalogSnapshot {
  return {
    catalog: cache?.catalog ?? null,
    fetchedAt: cache?.fetchedAt ?? null,
    source: cache ? 'cache' : 'none',
    ...(error ? { error } : {}),
  }
}

export async function getCatalogSnapshot(
  options: { refresh?: boolean } = {},
): Promise<FreeTokenCatalogSnapshot> {
  const cached = ensureCatalogLoaded()
  if (!options.refresh && memoryCatalog && Date.now() - lastNetworkFetchAt < CATALOG_FRESH_MS) {
    return snapshotFromCache(cached)
  }
  if (catalogFetchInFlight) return catalogFetchInFlight
  catalogFetchInFlight = (async () => {
    const result = await fetchCatalogFromNetwork(cached)
    if (result.ok) {
      lastNetworkFetchAt = Date.now()
      return {
        catalog: result.cache.catalog,
        fetchedAt: result.cache.fetchedAt,
        source: result.from304 ? 'cache' : 'network',
      } satisfies FreeTokenCatalogSnapshot
    }
    return snapshotFromCache(cached, result.error)
  })().finally(() => {
    catalogFetchInFlight = null
  })
  return catalogFetchInFlight
}

function currentCatalogOrNull(): FreeTokenCatalog | null {
  return ensureCatalogLoaded()?.catalog ?? null
}

// ---------- key pool (sealed at rest) ----------

interface StoredKey {
  scheme: 'safeStorage' | 'base64'
  sealed: string
  hint: string
  addedAt: string
  updatedAt: string
  enabled: boolean
  /** old records were only written after a successful validation, so absent means verified */
  verified?: boolean
}

interface PoolFile {
  version: 1
  keys: Record<string, StoredKey>
}

function loadPool(): PoolFile {
  try {
    const raw = JSON.parse(readFileSync(poolPath(), 'utf8')) as Partial<PoolFile>
    if (raw && typeof raw === 'object' && raw.keys && typeof raw.keys === 'object') {
      return { version: 1, keys: raw.keys as Record<string, StoredKey> }
    }
  } catch {
    // missing or corrupt pool starts empty
  }
  return { version: 1, keys: {} }
}

function persistPool(pool: PoolFile): void {
  writeOwnerJson(poolPath(), pool)
}

function sealSecret(secret: string): { scheme: StoredKey['scheme']; sealed: string } {
  try {
    if (safeStorage.isEncryptionAvailable()) {
      return { scheme: 'safeStorage', sealed: safeStorage.encryptString(secret).toString('base64') }
    }
  } catch {
    // fall through to base64 fallback
  }
  return { scheme: 'base64', sealed: Buffer.from(secret, 'utf8').toString('base64') }
}

function unsealSecret(record: StoredKey): string | null {
  try {
    if (record.scheme === 'safeStorage') {
      return safeStorage.decryptString(Buffer.from(record.sealed, 'base64'))
    }
    return Buffer.from(record.sealed, 'base64').toString('utf8')
  } catch {
    return null
  }
}

function keyHint(secret: string): string {
  const tail = secret.slice(-4)
  return `••••${tail}`
}

function poolKeysPlain(): Record<string, string> {
  const pool = loadPool()
  const keys: Record<string, string> = {}
  for (const [providerId, record] of Object.entries(pool.keys)) {
    if (!record || record.enabled === false || record.verified === false) continue
    const secret = unsealSecret(record)
    if (secret) keys[providerId] = secret
  }
  return keys
}

export async function getFreeTokenStatus(): Promise<FreeTokenPoolStatus> {
  return poolStatus()
}

function poolStatus(): FreeTokenPoolStatus {
  const pool = loadPool()
  return {
    providers: Object.entries(pool.keys).map(([providerId, record]) => ({
      providerId,
      keyHint: record.hint || '••••',
      ...(record.addedAt ? { addedAt: record.addedAt } : {}),
      ...(record.updatedAt ? { updatedAt: record.updatedAt } : {}),
      enabled: record.enabled !== false,
      verified: record.verified !== false,
    })),
    gatewayReady: gateway !== null,
    endpointId: FREE_TOKEN_ENDPOINT_ID,
  }
}

// ---------- upstream validation ----------

function summarizeUpstreamError(status: number, text: string): string {
  const trimmed = text.trim()
  if (trimmed) {
    try {
      const parsed = JSON.parse(trimmed) as {
        error?: { message?: unknown } | string
        message?: unknown
      }
      if (
        parsed.error &&
        typeof parsed.error === 'object' &&
        typeof parsed.error.message === 'string'
      ) {
        return `HTTP ${status}：${parsed.error.message.slice(0, 200)}`
      }
      if (typeof parsed.error === 'string') return `HTTP ${status}：${parsed.error.slice(0, 200)}`
      if (typeof parsed.message === 'string')
        return `HTTP ${status}：${parsed.message.slice(0, 200)}`
    } catch {
      // plain text
    }
    return `HTTP ${status}：${trimmed.slice(0, 200)}`
  }
  return `HTTP ${status}`
}

async function validateProviderKey(
  provider: FreeTokenProvider,
  apiKey: string,
): Promise<{ ok: true; model: string } | { ok: false; message: string }> {
  if (provider.protocol !== 'openai-compatible') {
    return { ok: false, message: '暂不支持该提供方的协议（首版只接入 OpenAI 兼容接口）' }
  }
  const models = providerModelOrder(provider).slice(0, 3)
  if (models.length === 0) return { ok: false, message: '目录里该提供方还没有配置免费模型' }
  let lastMessage = ''
  for (const model of models) {
    try {
      const res = await fetch(`${provider.baseUrl.replace(/\/+$/, '')}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model,
          messages: [{ role: 'user', content: 'ping' }],
          max_tokens: 8,
          stream: false,
        }),
        signal: AbortSignal.timeout(VALIDATE_TIMEOUT_MS),
      })
      if (res.ok) {
        await res.body?.cancel().catch(() => {})
        return { ok: true, model }
      }
      const text = await res.text().catch(() => '')
      lastMessage = summarizeUpstreamError(res.status, text)
      if (res.status === 401 || res.status === 403) {
        return { ok: false, message: `密钥无效或无权使用该免费模型（${lastMessage}）` }
      }
    } catch (err) {
      lastMessage = String((err as Error)?.message ?? err).slice(0, 200)
    }
  }
  return { ok: false, message: `验证失败：${lastMessage || '未能调用任何免费模型'}` }
}

export async function saveFreeTokenKey(
  providerIdInput: unknown,
  apiKeyInput: unknown,
): Promise<FreeTokenActionResult> {
  const providerId = typeof providerIdInput === 'string' ? providerIdInput.trim() : ''
  let apiKey = typeof apiKeyInput === 'string' ? apiKeyInput.trim() : ''
  if (!providerId) return { ok: false, message: '缺少提供方 id' }
  if (!apiKey) {
    // the verify button also works on a key that was already saved locally
    const stored = loadPool().keys[providerId]
    const unsealed = stored ? unsealSecret(stored) : null
    if (!unsealed) return { ok: false, message: '请先粘贴密钥，或先用「保存」保存密钥' }
    apiKey = unsealed
  }
  if (apiKey.length < 8 || apiKey.length > 512 || /\s/.test(apiKey)) {
    return { ok: false, message: '密钥格式不正确（应为一段不含空格的文本）' }
  }
  const catalog = (await getCatalogSnapshot({ refresh: false })).catalog ?? currentCatalogOrNull()
  if (!catalog) return { ok: false, message: '还没有拿到免费 Token 目录，请联网后刷新目录再试' }
  const provider = catalog.providers.find((p) => p.id === providerId)
  if (!provider) return { ok: false, message: '目录中没有这个提供方，请刷新目录' }
  if (!provider.enabled) return { ok: false, message: '该提供方已被停用' }
  if (provider.claimMode !== 'manual-key') {
    return { ok: false, message: '该提供方当前不支持手动粘贴密钥接入' }
  }
  const validation = await validateProviderKey(provider, apiKey)
  if (!validation.ok) return { ok: false, message: validation.message }

  const pool = loadPool()
  const now = new Date().toISOString()
  const existing = pool.keys[providerId]
  const sealed = sealSecret(apiKey)
  pool.keys[providerId] = {
    scheme: sealed.scheme,
    sealed: sealed.sealed,
    hint: keyHint(apiKey),
    addedAt: existing?.addedAt ?? now,
    updatedAt: now,
    enabled: true,
    verified: true,
  }
  persistPool(pool)
  try {
    await syncPoolEndpoint()
  } catch (err) {
    log('endpoint sync failed after save:', String((err as Error)?.message ?? err))
  }
  const status = poolStatus()
  return {
    ok: true,
    message: `已接入 ${provider.name}（已验证免费模型 ${validation.model}）`,
    status,
    model: validation.model,
  }
}

/** Save the key locally without validation or connecting it to the free pool. */
export function saveFreeTokenKeyOnly(
  providerIdInput: unknown,
  apiKeyInput: unknown,
): FreeTokenActionResult {
  const providerId = typeof providerIdInput === 'string' ? providerIdInput.trim() : ''
  const apiKey = typeof apiKeyInput === 'string' ? apiKeyInput.trim() : ''
  if (!providerId) return { ok: false, message: '缺少提供方 id' }
  if (apiKey.length < 8 || apiKey.length > 512 || /\s/.test(apiKey)) {
    return { ok: false, message: '密钥格式不正确（应为一段不含空格的文本）' }
  }
  const pool = loadPool()
  const now = new Date().toISOString()
  const existing = pool.keys[providerId]
  const sealed = sealSecret(apiKey)
  pool.keys[providerId] = {
    scheme: sealed.scheme,
    sealed: sealed.sealed,
    hint: keyHint(apiKey),
    addedAt: existing?.addedAt ?? now,
    updatedAt: now,
    enabled: true,
    verified: false,
  }
  persistPool(pool)
  return {
    ok: true,
    message: '密钥已保存到本地（未验证，不会参与免费模型自动路由）',
    status: poolStatus(),
  }
}

export async function removeFreeTokenKey(providerIdInput: unknown): Promise<FreeTokenActionResult> {
  const providerId = typeof providerIdInput === 'string' ? providerIdInput.trim() : ''
  if (!providerId) return { ok: false, message: '缺少提供方 id' }
  const pool = loadPool()
  if (!pool.keys[providerId]) return { ok: false, message: '该提供方尚未接入' }
  delete pool.keys[providerId]
  persistPool(pool)
  try {
    await syncPoolEndpoint()
  } catch (err) {
    log('endpoint sync failed after remove:', String((err as Error)?.message ?? err))
  }
  return { ok: true, message: '已移除密钥', status: poolStatus() }
}

export async function openFreeTokenLink(
  providerIdInput: unknown,
  kindInput: unknown,
): Promise<boolean> {
  const providerId = typeof providerIdInput === 'string' ? providerIdInput.trim() : ''
  const kind: FreeTokenLinkKind =
    kindInput === 'website' || kindInput === 'login' ? kindInput : 'claim'
  let catalog = currentCatalogOrNull()
  if (!catalog) catalog = (await getCatalogSnapshot({ refresh: false })).catalog
  const provider = catalog?.providers.find((p) => p.id === providerId)
  if (!provider) return false
  const url =
    kind === 'login'
      ? (provider.loginUrl ?? provider.claimUrl ?? provider.website)
      : kind === 'website'
        ? (provider.website ?? provider.claimUrl)
        : (provider.claimUrl ?? provider.website)
  if (!url || !isHttpsUrl(url)) return false
  await shell.openExternal(url)
  return true
}

// ---------- provider reachability (network hint only; the router still fails over) ----------

const REACHABILITY_TTL_MS = 5 * 60_000
const REACHABILITY_TIMEOUT_MS = 2_500
const reachabilityCache = new Map<
  string,
  { reachable: boolean; checkedAt: number; error?: string }
>()

export async function probeFreeTokenProviders(force = false): Promise<FreeTokenReachabilityMap> {
  let catalog = currentCatalogOrNull()
  if (!catalog) catalog = (await getCatalogSnapshot({ refresh: false })).catalog
  if (!catalog) return {}
  const now = Date.now()
  const out: FreeTokenReachabilityMap = {}
  await Promise.all(
    catalog.providers
      .filter((provider) => provider.enabled && isHttpsUrl(provider.baseUrl))
      .map(async (provider) => {
        let cached = force ? undefined : reachabilityCache.get(provider.id)
        if (!cached || now - cached.checkedAt > REACHABILITY_TTL_MS) {
          try {
            // Any HTTP answer (even 401/404) proves the host is reachable from here.
            const response = await fetch(`${provider.baseUrl.replace(/\/+$/, '')}/models`, {
              method: 'GET',
              headers: { Accept: 'application/json' },
              signal: AbortSignal.timeout(REACHABILITY_TIMEOUT_MS),
            })
            await response.body?.cancel().catch(() => {})
            cached = { reachable: true, checkedAt: Date.now() }
          } catch (err) {
            cached = {
              reachable: false,
              checkedAt: Date.now(),
              error: String((err as Error)?.message ?? err).slice(0, 180),
            }
          }
          reachabilityCache.set(provider.id, cached)
        }
        out[provider.id] = {
          reachable: cached.reachable,
          checkedAt: new Date(cached.checkedAt).toISOString(),
          ...(cached.error ? { error: cached.error } : {}),
        }
      }),
  )
  return out
}

// ---------- AI settings: one unified endpoint ----------

function readAiSettings(): AiSettings {
  try {
    return resolveAiSettings(
      JSON.parse(readFileSync(aiSettingsPath(), 'utf8')) as Partial<AiSettings>,
      defaultAiSettings(),
    )
  } catch {
    return defaultAiSettings()
  }
}

function broadcastAiSettingsChanged(): void {
  for (const contents of webContents.getAllWebContents()) {
    if (!contents.isDestroyed()) contents.send('ai:settings-changed')
  }
}

async function syncPoolEndpoint(): Promise<void> {
  const gw = await ensureGateway()
  const entry: AiCustomEndpoint = {
    id: FREE_TOKEN_ENDPOINT_ID,
    name: '免费模型（自动）',
    baseUrl: `http://127.0.0.1:${gw.port}/v1`,
    apiKey: gw.token,
    model: FREE_TOKEN_MODEL_ID,
    api: 'openai-compatible',
    idleTimeoutMs: 180_000,
    compat: { vision: false },
    models: [FREE_TOKEN_MODEL_ID],
    modelProfiles: [
      {
        id: FREE_TOKEN_MODEL_ID,
        contextWindow: 32_768,
        maxTokens: 4_096,
        vision: false,
      },
    ],
  }
  const settings = readAiSettings()
  // appended/updated as an option; never hijack the user's currently selected provider
  const next = upsertCustomEndpoint(settings, entry)
  const sanitized = sanitizeAiSettings(next)
  if (!sanitized) throw new Error('invalid settings payload for the free pool endpoint')
  writeJsonAtomic(aiSettingsPath(), sanitized, 0o600)
  restrictFileToOwner(aiSettingsPath())
  broadcastAiSettingsChanged()
}

/** Make the unified 「免费模型（自动）」 endpoint the active model (explicit user action). */
export async function activateFreeTokenEndpoint(): Promise<FreeTokenActionResult> {
  try {
    await syncPoolEndpoint()
  } catch (err) {
    return {
      ok: false,
      message: `本地免费池尚未就绪：${String((err as Error)?.message ?? err)}`,
      status: poolStatus(),
    }
  }
  const settings = readAiSettings()
  const selected = selectCustomEndpoint(settings, FREE_TOKEN_ENDPOINT_ID)
  const sanitized = sanitizeAiSettings({ ...selected, provider: 'custom' })
  if (!sanitized) {
    return { ok: false, message: '切换当前模型失败（AI 设置校验未通过）', status: poolStatus() }
  }
  writeJsonAtomic(aiSettingsPath(), sanitized, 0o600)
  restrictFileToOwner(aiSettingsPath())
  broadcastAiSettingsChanged()
  return { ok: true, message: '已将「免费模型（自动）」设为当前模型', status: poolStatus() }
}

// ---------- local OpenAI-compatible gateway ----------

interface GatewayInfo {
  port: number
  token: string
  server: Server
}

let gateway: GatewayInfo | null = null
let gatewayStarting: Promise<GatewayInfo> | null = null
const providerCooldowns = new Map<string, number>()

function ensureGateway(): Promise<GatewayInfo> {
  if (gateway) return Promise.resolve(gateway)
  if (gatewayStarting) return gatewayStarting
  gatewayStarting = new Promise<GatewayInfo>((resolve, reject) => {
    const token = randomBytes(24).toString('hex')
    const server = createServer((req, res) => {
      void handleGatewayRequest(req, res, token).catch((err) => {
        log('gateway handler failed:', String((err as Error)?.message ?? err))
        if (!res.headersSent)
          sendJson(res, 500, { error: { message: '免费池内部错误', type: 'free_pool_error' } })
        else res.destroy()
      })
    })
    server.once('error', (err) => reject(err))
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      if (!address || typeof address !== 'object') {
        reject(new Error('free pool gateway failed to bind'))
        return
      }
      const info: GatewayInfo = { port: address.port, token, server }
      gateway = info
      server.unref()
      log('gateway listening on 127.0.0.1:' + String(address.port))
      resolve(info)
    })
  }).finally(() => {
    gatewayStarting = null
  })
  return gatewayStarting
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  if (res.headersSent) {
    res.end()
    return
  }
  const payload = JSON.stringify(body)
  res.statusCode = status
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  res.setHeader('Content-Length', Buffer.byteLength(payload))
  res.end(payload)
}

function freePoolErrorBody(message: string, code = 'free_pool_error'): unknown {
  return { error: { message, type: 'free_pool_error', code } }
}

function readRequestBody(req: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let total = 0
    req.on('data', (chunk: Buffer) => {
      total += chunk.length
      if (total > MAX_REQUEST_BYTES) {
        reject(new Error('request body too large'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => resolve(Buffer.concat(chunks)))
    req.on('error', reject)
    req.on('aborted', () => reject(new Error('request aborted')))
  })
}

async function handleGatewayRequest(
  req: IncomingMessage,
  res: ServerResponse,
  token: string,
): Promise<void> {
  const url = new URL(req.url ?? '/', 'http://127.0.0.1')
  const path = url.pathname
  const auth = req.headers.authorization ?? ''
  if (auth !== `Bearer ${token}`) {
    sendJson(
      res,
      401,
      freePoolErrorBody('未授权：本地免费池仅接受本机 EasyOffice 的请求', 'unauthorized'),
    )
    return
  }
  if (req.method === 'GET' && (path === '/v1/models' || path === '/models')) {
    sendJson(res, 200, {
      object: 'list',
      data: [
        { id: FREE_TOKEN_MODEL_ID, object: 'model', created: 0, owned_by: 'easyoffice-free-pool' },
      ],
    })
    return
  }
  if (req.method !== 'POST' || (path !== '/v1/chat/completions' && path !== '/chat/completions')) {
    sendJson(res, 404, freePoolErrorBody('接口不存在'))
    return
  }
  let body: Record<string, unknown>
  try {
    const raw = await readRequestBody(req)
    const parsed = JSON.parse(raw.toString('utf8')) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
      throw new Error('body must be an object')
    body = parsed as Record<string, unknown>
  } catch (err) {
    sendJson(res, 400, freePoolErrorBody(`请求体不合法：${String((err as Error)?.message ?? err)}`))
    return
  }
  const requestedModel = typeof body.model === 'string' ? body.model : FREE_TOKEN_MODEL_ID
  const snapshot = await getCatalogSnapshot({ refresh: false })
  const catalog = snapshot.catalog
  if (!catalog) {
    sendJson(
      res,
      503,
      freePoolErrorBody(
        '还没有获取到免费 Token 目录，请联网后到「免费 Token」页刷新目录',
        'catalog_unavailable',
      ),
    )
    return
  }
  const keys = poolKeysPlain()
  if (Object.keys(keys).length === 0) {
    sendJson(
      res,
      400,
      freePoolErrorBody(
        '还没有接入任何免费模型密钥：请在主页左侧「免费 Token」中领取并粘贴密钥',
        'no_keys',
      ),
    )
    return
  }
  const candidates = buildChatCandidates(catalog, keys, requestedModel)
  if (candidates.length === 0) {
    sendJson(
      res,
      400,
      freePoolErrorBody(
        '目录中没有可用的免费模型，请刷新目录或检查已接入的提供方',
        'no_candidates',
      ),
    )
    return
  }
  const controller = new AbortController()
  res.on('close', () => {
    if (!res.writableEnded) controller.abort()
  })
  try {
    const { response } = await callFirstUsableUpstream({
      candidates,
      body: { ...body, model: requestedModel },
      signal: controller.signal,
      isCooling: (candidate) => (providerCooldowns.get(candidate.providerId) ?? 0) > Date.now(),
      onFailure: (candidate, status) => {
        const ms = status === 429 ? 60_000 : status === 401 || status === 403 ? 600_000 : 30_000
        providerCooldowns.set(candidate.providerId, Date.now() + ms)
      },
      onSuccess: (candidate) => {
        providerCooldowns.delete(candidate.providerId)
      },
    })
    const contentType = response.headers.get('content-type') ?? 'application/json; charset=utf-8'
    res.statusCode = response.status
    res.setHeader('Content-Type', contentType)
    res.setHeader('Cache-Control', 'no-cache')
    if (!response.body) {
      res.end()
      return
    }
    const stream = Readable.fromWeb(response.body as never)
    stream.on('error', () => {
      if (!res.writableEnded) res.destroy()
    })
    stream.pipe(res)
  } catch (err) {
    if (controller.signal.aborted) return
    const status = err instanceof FreePoolError ? err.status : 502
    sendJson(res, status, freePoolErrorBody(describeFreePoolError(err), 'all_sources_failed'))
  }
}

// ---------- IPC + startup ----------

let ipcRegistered = false
let initialized = false

export function initFreeTokens(): void {
  if (!ipcRegistered) {
    ipcRegistered = true
    ipcMain.handle(FREE_TOKEN_CHANNELS.getCatalog, (_event, refresh: unknown) =>
      getCatalogSnapshot({ refresh: refresh === true }),
    )
    ipcMain.handle(FREE_TOKEN_CHANNELS.getStatus, () => getFreeTokenStatus())
    ipcMain.handle(FREE_TOKEN_CHANNELS.saveKey, (_event, providerId: unknown, apiKey: unknown) =>
      saveFreeTokenKey(providerId, apiKey),
    )
    ipcMain.handle(
      FREE_TOKEN_CHANNELS.saveKeyOnly,
      (_event, providerId: unknown, apiKey: unknown) => saveFreeTokenKeyOnly(providerId, apiKey),
    )
    ipcMain.handle(FREE_TOKEN_CHANNELS.removeKey, (_event, providerId: unknown) =>
      removeFreeTokenKey(providerId),
    )
    ipcMain.handle(FREE_TOKEN_CHANNELS.openLink, (_event, providerId: unknown, kind: unknown) =>
      openFreeTokenLink(providerId, kind),
    )
    ipcMain.handle(FREE_TOKEN_CHANNELS.activate, () => activateFreeTokenEndpoint())
    ipcMain.handle(FREE_TOKEN_CHANNELS.probe, (_event, force: unknown) =>
      probeFreeTokenProviders(force === true),
    )
  }
  if (initialized) return
  initialized = true
  void (async () => {
    ensureCatalogLoaded()
    try {
      await syncPoolEndpoint()
    } catch (err) {
      log('init gateway/endpoint failed:', String((err as Error)?.message ?? err))
    }
    // 免费 Token 目录改为打开页面时按需拉取，启动不再访问网络。
  })()
}

// 仅供测试/诊断：当前是否已有启动的本地网关
export function freePoolGatewayInfo(): { port: number } | null {
  return gateway ? { port: gateway.port } : null
}

/** Close the loopback gateway (used by tests; the app relies on process exit). */
export function closeFreeTokenGateway(): void {
  if (!gateway) return
  try {
    gateway.server.close()
  } catch {
    // already closed
  }
  gateway = null
}
