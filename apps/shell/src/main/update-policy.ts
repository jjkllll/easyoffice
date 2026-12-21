import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { app } from 'electron'
import type { UpdateChannel } from '../shared/update-api'

/**
 * 更新策略（服务端 GET /api/updates/policy 的已解析结果）。服务端已按
 * channel/platform/arch/currentVersion/deviceId 算出结论，客户端仍本地
 * 再比较一次版本号，不盲信 required 布尔值。
 */
export interface ClientUpdatePolicy {
  updatedAt: string
  channel: UpdateChannel
  push: {
    enabled: boolean
    checkIntervalHours: number
    autoCheckDefault: boolean
    silentInstallDefault: boolean
    latestVersion: string | null
    notes: string
    rolloutPercent: number
    rolloutEligible: boolean
  }
  force: {
    required: boolean
    minVersion: string | null
    reason: 'below-min-version' | 'blocked-version' | null
    silent: boolean
    installOnQuit: boolean
  }
}

interface ServiceMeta {
  apiBase: string | null
  siteUrl: string | null
}

let serviceMetaCache: ServiceMeta | undefined

function isHttpsBaseUrl(value: unknown): value is string {
  if (typeof value !== 'string' || !value.trim()) return false
  try {
    const url = new URL(value.trim())
    return url.protocol === 'https:' && !url.username && !url.password && !url.search && !url.hash
  } catch {
    return false
  }
}

function trimBase(value: string): string {
  return value.trim().replace(/\/+$/, '')
}

/**
 * 打包期通过 electron-builder extraMetadata.easyofficeService 注入：
 * { baseUrl: API 基址, siteUrl: 官网基址 }。未打包（源码/测试）只读
 * EASYOFFICE_SERVICE_URL / EASYOFFICE_SITE_URL 环境变量，方便 dev 预览。
 */
function serviceMeta(): ServiceMeta {
  if (serviceMetaCache) return serviceMetaCache
  if (!app.isPackaged) {
    const api = process.env.EASYOFFICE_SERVICE_URL
    const site = process.env.EASYOFFICE_SITE_URL
    serviceMetaCache = {
      apiBase: isHttpsBaseUrl(api) ? trimBase(api) : null,
      siteUrl: isHttpsBaseUrl(site) ? trimBase(site) : null,
    }
    return serviceMetaCache
  }
  try {
    const pkg = JSON.parse(readFileSync(join(app.getAppPath(), 'package.json'), 'utf8')) as {
      easyofficeService?: { baseUrl?: unknown; siteUrl?: unknown }
    }
    const raw = pkg.easyofficeService ?? {}
    serviceMetaCache = {
      apiBase: isHttpsBaseUrl(raw.baseUrl) ? trimBase(raw.baseUrl) : null,
      siteUrl: isHttpsBaseUrl(raw.siteUrl) ? trimBase(raw.siteUrl) : null,
    }
  } catch {
    serviceMetaCache = { apiBase: null, siteUrl: null }
  }
  return serviceMetaCache
}

/** API 基址；未注入时为 null（不拉策略，保持旧行为）。 */
export function updateServiceBaseUrl(): string | null {
  return serviceMeta().apiBase
}

/** 官网基址；手动下载页兜底用。 */
export function updateSiteBaseUrl(): string | null {
  return serviceMeta().siteUrl
}

// ---------- 本地缓存（离线兜底） ----------

interface PolicyCache {
  channel: UpdateChannel
  policy: ClientUpdatePolicy
}
let memoryCache: PolicyCache | null | undefined

function cacheFilePath(): string | null {
  try {
    const dir = app.getPath('userData')
    return dir ? join(dir, 'update-policy.json') : null
  } catch {
    return null
  }
}

function normalizePolicy(raw: unknown): ClientUpdatePolicy | null {
  const root = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : null
  const push =
    root?.push && typeof root.push === 'object' ? (root.push as Record<string, unknown>) : null
  const force =
    root?.force && typeof root.force === 'object' ? (root.force as Record<string, unknown>) : null
  if (!root || !push || !force) return null
  if (typeof push.enabled !== 'boolean' || typeof push.autoCheckDefault !== 'boolean') return null
  if (typeof push.silentInstallDefault !== 'boolean' || typeof force.required !== 'boolean')
    return null
  const hours = Number(push.checkIntervalHours)
  const rollout = Number(push.rolloutPercent)
  return {
    updatedAt: typeof root.updatedAt === 'string' ? root.updatedAt : '',
    channel: root.channel === 'beta' ? 'beta' : 'stable',
    push: {
      enabled: push.enabled,
      checkIntervalHours: Number.isFinite(hours) && hours >= 1 ? Math.min(hours, 168) : 4,
      autoCheckDefault: push.autoCheckDefault,
      silentInstallDefault: push.silentInstallDefault,
      latestVersion:
        typeof push.latestVersion === 'string' && push.latestVersion.trim()
          ? push.latestVersion.trim()
          : null,
      notes: typeof push.notes === 'string' ? push.notes : '',
      rolloutPercent: Number.isFinite(rollout)
        ? Math.max(0, Math.min(100, Math.floor(rollout)))
        : 100,
      rolloutEligible: push.rolloutEligible !== false,
    },
    force: {
      required: force.required,
      minVersion:
        typeof force.minVersion === 'string' && force.minVersion.trim()
          ? force.minVersion.trim()
          : null,
      reason:
        force.reason === 'below-min-version' || force.reason === 'blocked-version'
          ? force.reason
          : null,
      silent: force.silent !== false,
      installOnQuit: force.installOnQuit !== false,
    },
  }
}

function loadCacheFile(): PolicyCache | null {
  const file = cacheFilePath()
  if (!file) return null
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8')) as { channel?: unknown; policy?: unknown }
    const policy = normalizePolicy(raw.policy)
    if (!policy) return null
    return { channel: raw.channel === 'beta' ? 'beta' : 'stable', policy }
  } catch {
    return null
  }
}

function rememberPolicy(channel: UpdateChannel, policy: ClientUpdatePolicy): void {
  memoryCache = { channel, policy }
  const file = cacheFilePath()
  if (!file) return
  try {
    writeFileSync(file, JSON.stringify({ channel, policy }), 'utf8')
  } catch {
    // cache write failure only loses offline fallback
  }
}

/** 该通道最近一次成功拉取/缓存的策略；没有则为 null。 */
export function cachedUpdatePolicy(channel: UpdateChannel = 'stable'): ClientUpdatePolicy | null {
  if (memoryCache === undefined) memoryCache = loadCacheFile()
  if (!memoryCache || memoryCache.channel !== channel) return null
  return memoryCache.policy
}

// ---------- 拉取 ----------

async function fetchUpdatePolicy(params: {
  channel: UpdateChannel
  deviceId?: string
  currentVersion: string
}): Promise<ClientUpdatePolicy | null> {
  const base = updateServiceBaseUrl()
  if (!base) return null
  try {
    const url = new URL(`${base}/api/updates/policy`)
    url.searchParams.set('channel', params.channel)
    url.searchParams.set('platform', process.platform)
    url.searchParams.set('arch', process.arch)
    url.searchParams.set('currentVersion', params.currentVersion)
    if (params.deviceId) url.searchParams.set('deviceId', params.deviceId)
    const res = await fetch(url, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(5000),
    })
    if (!res.ok) return null
    const policy = normalizePolicy(await res.json())
    if (!policy) return null
    rememberPolicy(params.channel, policy)
    return policy
  } catch {
    return null
  }
}

export { fetchUpdatePolicy }

// ---------- 版本比较与判定 ----------

const NUMERIC = /^\d+$/

function parseVersion(value: string): { parts: number[]; prerelease: string | null } | null {
  const text = String(value).trim()
  if (!text) return null
  const core = text.split('+')[0] ?? ''
  const dash = core.indexOf('-')
  const release = dash === -1 ? core : core.slice(0, dash)
  const parts = release.split('.')
  if (parts.length === 0 || parts.length > 4 || parts.some((p) => !NUMERIC.test(p))) return null
  return { parts: parts.map(Number), prerelease: dash === -1 ? null : core.slice(dash + 1) }
}

function comparePrerelease(a: string | null, b: string | null): number {
  if (a === null && b === null) return 0
  if (a === null) return 1
  if (b === null) return -1
  const left = a.split('.')
  const right = b.split('.')
  for (let i = 0; i < Math.max(left.length, right.length); i++) {
    const x = left[i]
    const y = right[i]
    if (x === undefined) return -1
    if (y === undefined) return 1
    const xn = NUMERIC.test(x)
    const yn = NUMERIC.test(y)
    if (xn && yn) {
      const delta = Number(x) - Number(y)
      if (delta !== 0) return delta
      continue
    }
    if (xn !== yn) return xn ? -1 : 1
    if (x !== y) return x < y ? -1 : 1
  }
  return 0
}

/** a < b 为负；任一非法返回 null。 */
export function compareVersions(a: string, b: string): number | null {
  const pa = parseVersion(a)
  const pb = parseVersion(b)
  if (!pa || !pb) return null
  const len = Math.max(pa.parts.length, pb.parts.length, 3)
  for (let i = 0; i < len; i++) {
    const x = pa.parts[i] ?? 0
    const y = pb.parts[i] ?? 0
    if (x !== y) return x - y
  }
  return comparePrerelease(pa.prerelease, pb.prerelease)
}

export type UpdateDecision = 'none' | 'normal' | 'forced'

/** 命中强更：服务端给出 required，且本地版本确实低于阈值（blocked-version 无阈值，直接信任）。 */
export function shouldForceUpdate(policy: ClientUpdatePolicy, currentVersion: string): boolean {
  if (!policy.force.required) return false
  if (policy.force.reason === 'blocked-version') return true
  if (!policy.force.minVersion) return false
  const cmp = compareVersions(currentVersion, policy.force.minVersion)
  return cmp !== null && cmp < 0
}

export function decideUpdate(
  policy: ClientUpdatePolicy,
  currentVersion: string,
  skippedVersion: string | null = null,
): UpdateDecision {
  if (shouldForceUpdate(policy, currentVersion)) return 'forced'
  if (!policy.push.enabled) return 'none'
  const latest = policy.push.latestVersion
  if (!latest || !policy.push.rolloutEligible) return 'none'
  if (skippedVersion && skippedVersion === latest) return 'none'
  const cmp = compareVersions(currentVersion, latest)
  if (cmp !== null && cmp < 0) return 'normal'
  return 'none'
}

/** 用户未显式设置时的默认值（来自服务端策略）；还没有策略时为 null。 */
export function currentPolicyDefaults(): {
  autoCheckDefault: boolean
  silentInstallDefault: boolean
} | null {
  if (memoryCache === undefined) memoryCache = loadCacheFile()
  if (!memoryCache) return null
  return {
    autoCheckDefault: memoryCache.policy.push.autoCheckDefault,
    silentInstallDefault: memoryCache.policy.push.silentInstallDefault,
  }
}
