import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { AppConfig, CosConfig } from '../config.js'
import { COLLECTIONS, type Database } from '../db.js'
import { cosDeleteObject, cosPutObject } from '../lib/cos.js'
import { ApiError, Errors } from '../lib/errors.js'

export const FILE_BED_CONFIG_ID = 'file_bed_config'
export const FILE_BED_MAX_BYTES = 20 * 1024 * 1024
const CACHE_TTL_MS = 15_000
// 文件默认只保留 4 分钟；清理任务每 5 分钟运行一次以节省资源。
const SWEEP_INTERVAL_MS = 5 * 60_000
const DEFAULT_RETENTION_MINUTES = 4
const MAX_RETENTION_MINUTES = 525_600

export type FileBedSettings = {
  enabled: boolean
  bucket: string
  region: string
  /** Public read domain (CDN), e.g. static.easyoffice.top */
  domain: string
  /** COS source origin host, e.g. bucket.cos.region.myqcloud.com */
  origin: string
  keyPrefix: string
  /** 文件留存时间（分钟） */
  retentionMinutes: number
  updatedAt?: Date
}

export type FileBedFileDoc = {
  _id: string
  kind: 'file-bed'
  name: string
  size: number
  mime: string
  objectKey: string
  url: string
  storageLabel: '文件床'
  /** bucket/region recorded at upload time so cleanup survives later config changes */
  bucket: string
  region: string
  createdAt: Date
  expiresAt: Date
}

export type FileBedSettingsInput = z.infer<typeof fileBedSettingsInputSchema>

function envOr(name: string, fallback: string): string {
  const value = process.env[name]?.trim()
  return value || fallback
}

function normalizeHost(value: string): string {
  return value
    .trim()
    .replace(/^[a-z][a-z0-9+.-]*:\/\//i, '')
    .replace(/\/.*$/, '')
}

function normalizeKeyPrefix(value: string): string {
  const cleaned = value.trim().replace(/^\/+/, '').replace(/\/+$/, '')
  return cleaned ? `${cleaned}/` : ''
}

function deriveOrigin(bucket: string, region: string): string {
  return `${bucket}.cos.${region}.myqcloud.com`
}

function defaultFileBedSettings(): FileBedSettings {
  const bucket = envOr('FILE_BED_BUCKET', 'jjk-1516452634')
  const region = envOr('FILE_BED_REGION', 'ap-guangzhou')
  return {
    enabled: envOr('FILE_BED_ENABLED', 'true').toLowerCase() !== 'false',
    bucket,
    region,
    domain: envOr('FILE_BED_DOMAIN', 'static.easyoffice.top'),
    origin: envOr('FILE_BED_ORIGIN', deriveOrigin(bucket, region)),
    keyPrefix: normalizeKeyPrefix(envOr('FILE_BED_PREFIX', 'file-bed/')) || 'file-bed/',
    retentionMinutes: clampRetention(
      Number(envOr('FILE_BED_RETENTION_MINUTES', String(DEFAULT_RETENTION_MINUTES))),
    ),
  }
}

function clampRetention(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_RETENTION_MINUTES
  return Math.min(MAX_RETENTION_MINUTES, Math.max(1, Math.round(value)))
}

const hostFieldSchema = z
  .string()
  .trim()
  .max(255)
  .refine(
    (value) => value === '' || /^[A-Za-z0-9][A-Za-z0-9.-]*(?::\d+)?$/.test(normalizeHost(value)),
    '域名格式不正确',
  )

export const fileBedSettingsInputSchema = z.object({
  enabled: z.boolean(),
  bucket: z
    .string()
    .trim()
    .min(1, '存储桶不能为空')
    .max(128)
    .regex(/^[a-z0-9][a-z0-9-]*$/, '存储桶格式不正确'),
  region: z
    .string()
    .trim()
    .min(1, '地域不能为空')
    .max(64)
    .regex(/^[a-z0-9-]+$/, '地域格式不正确'),
  domain: hostFieldSchema,
  origin: hostFieldSchema,
  keyPrefix: z
    .string()
    .trim()
    .min(1, '存储前缀不能为空')
    .max(128)
    .refine((value) => {
      const cleaned = normalizeKeyPrefix(value)
      return (
        cleaned.length > 1 &&
        !cleaned.includes('..') &&
        !cleaned.includes('\\') &&
        !/[\u0000-\u001f]/.test(cleaned)
      )
    }, '存储前缀不合法'),
  retentionMinutes: z
    .number()
    .int('文件留存时间必须为整数分钟')
    .min(1, '文件留存时间至少 1 分钟')
    .max(525600, '文件留存时间最多 525600 分钟'),
})

function normalizeStoredSettings(raw: unknown): FileBedSettings {
  const defaults = defaultFileBedSettings()
  if (!raw || typeof raw !== 'object') return defaults
  const root = raw as Record<string, unknown>
  const bucket =
    typeof root.bucket === 'string' && root.bucket.trim() ? root.bucket.trim() : defaults.bucket
  const region =
    typeof root.region === 'string' && root.region.trim() ? root.region.trim() : defaults.region
  const origin =
    typeof root.origin === 'string' && normalizeHost(root.origin)
      ? normalizeHost(root.origin)
      : deriveOrigin(bucket, region)
  return {
    enabled: typeof root.enabled === 'boolean' ? root.enabled : defaults.enabled,
    bucket,
    region,
    domain: typeof root.domain === 'string' ? normalizeHost(root.domain) : defaults.domain,
    origin,
    keyPrefix:
      normalizeKeyPrefix(
        typeof root.keyPrefix === 'string' ? root.keyPrefix : defaults.keyPrefix,
      ) || defaults.keyPrefix,
    retentionMinutes: clampRetention(
      Number(
        typeof root.retentionMinutes === 'number'
          ? root.retentionMinutes
          : typeof root.retentionHours === 'number'
            ? root.retentionHours * 60
            : defaults.retentionMinutes,
      ),
    ),
    ...(root.updatedAt instanceof Date || typeof root.updatedAt === 'string'
      ? { updatedAt: new Date(root.updatedAt as string | Date) }
      : {}),
  }
}

type CacheEntry = { settings: FileBedSettings; expiresAt: number }
const cache = new WeakMap<Database, CacheEntry>()
const domainProbeCache = new Map<string, { ok: boolean; checkedAt: number }>()
const DOMAIN_PROBE_TTL_MS = 5 * 60_000

async function publicDomainReachable(settings: FileBedSettings, url: string): Promise<boolean> {
  if (!settings.domain) return false
  const key = `${settings.domain}|${settings.origin}`
  const cached = domainProbeCache.get(key)
  if (cached && Date.now() - cached.checkedAt < DOMAIN_PROBE_TTL_MS) return cached.ok
  let ok = false
  try {
    const res = await fetch(url, { method: 'GET', signal: AbortSignal.timeout(5000) })
    ok = res.ok
    await res.body?.cancel().catch(() => undefined)
  } catch {
    ok = false
  }
  domainProbeCache.set(key, { ok, checkedAt: Date.now() })
  return ok
}

export async function getFileBedConfig(db: Database): Promise<FileBedSettings> {
  const hit = cache.get(db)
  if (hit && hit.expiresAt > Date.now()) return hit.settings
  const doc = await db.get<Record<string, unknown>>(COLLECTIONS.settings, FILE_BED_CONFIG_ID)
  const settings = normalizeStoredSettings(doc)
  cache.set(db, { settings, expiresAt: Date.now() + CACHE_TTL_MS })
  return settings
}

export function invalidateFileBedCache(db: Database): void {
  cache.delete(db)
}

export async function saveFileBedConfig(
  db: Database,
  input: FileBedSettingsInput,
): Promise<FileBedSettings> {
  const bucket = input.bucket.trim()
  const region = input.region.trim()
  const now = new Date()
  const settings: FileBedSettings = {
    enabled: input.enabled,
    bucket,
    region,
    domain: normalizeHost(input.domain),
    origin: normalizeHost(input.origin) || deriveOrigin(bucket, region),
    keyPrefix: normalizeKeyPrefix(input.keyPrefix),
    retentionMinutes: clampRetention(input.retentionMinutes),
    updatedAt: now,
  }
  await db.upsert(COLLECTIONS.settings, {
    _id: FILE_BED_CONFIG_ID,
    ...settings,
  })
  cache.set(db, { settings, expiresAt: Date.now() + CACHE_TTL_MS })
  return settings
}

function fileBedCosConfig(config: AppConfig, settings: FileBedSettings): CosConfig {
  return {
    enabled: Boolean(
      settings.bucket && settings.region && config.cos.secretId && config.cos.secretKey,
    ),
    region: settings.region,
    bucket: settings.bucket,
    secretId: config.cos.secretId,
    secretKey: config.cos.secretKey,
    keyPrefix: settings.keyPrefix,
  }
}

export function publicFileBedState(config: AppConfig, settings: FileBedSettings) {
  return {
    ...settings,
    defaultOrigin: deriveOrigin(settings.bucket, settings.region),
    cosConfigured: Boolean(config.cos.secretId && config.cos.secretKey),
  }
}

function encodeObjectKey(key: string): string {
  return key
    .split('/')
    .map((part) => encodeURIComponent(part))
    .join('/')
}

export function fileBedPublicUrl(settings: FileBedSettings, key: string): string {
  const host = settings.domain || settings.origin || deriveOrigin(settings.bucket, settings.region)
  return `https://${host}/${encodeObjectKey(key)}`
}

function sniffImageMime(bytes: Buffer): { mime: string; ext: string } | null {
  if (bytes.length >= 8) {
    if (
      bytes[0] === 0x89 &&
      bytes[1] === 0x50 &&
      bytes[2] === 0x4e &&
      bytes[3] === 0x47 &&
      bytes[4] === 0x0d &&
      bytes[5] === 0x0a &&
      bytes[6] === 0x1a &&
      bytes[7] === 0x0a
    ) {
      return { mime: 'image/png', ext: '.png' }
    }
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return { mime: 'image/jpeg', ext: '.jpg' }
  }
  if (bytes.length >= 6) {
    const head = bytes.subarray(0, 6).toString('ascii')
    if (head === 'GIF87a' || head === 'GIF89a') {
      return { mime: 'image/gif', ext: '.gif' }
    }
  }
  if (bytes.length >= 12) {
    const head = bytes.subarray(0, 4).toString('ascii')
    const tail = bytes.subarray(8, 12).toString('ascii')
    if (head === 'RIFF' && tail === 'WEBP') {
      return { mime: 'image/webp', ext: '.webp' }
    }
  }
  return null
}

function cleanUploadName(raw: string | undefined, fallbackExt: string): string {
  const cleaned = (raw ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .trim()
    .slice(0, 180)
  return cleaned || `image${fallbackExt}`
}

export async function uploadFileBedImage(
  db: Database,
  config: AppConfig,
  input: { name?: string; bytes: Buffer },
): Promise<FileBedFileDoc> {
  const settings = await getFileBedConfig(db)
  if (!settings.enabled) throw Errors.conflict('file_bed_disabled', '文件床已关闭')
  if (!input.bytes || input.bytes.length === 0) {
    throw Errors.badRequest('invalid_request', '图片内容为空')
  }
  if (input.bytes.length > FILE_BED_MAX_BYTES) {
    throw Errors.badRequest(
      'file_too_large',
      `图片不能超过 ${Math.round(FILE_BED_MAX_BYTES / 1024 / 1024)} MB`,
    )
  }
  const detected = sniffImageMime(input.bytes)
  if (!detected) {
    throw Errors.badRequest('unsupported_file_type', '仅支持 PNG、JPEG、WebP、GIF 图片')
  }
  const cos = fileBedCosConfig(config, settings)
  if (!cos.enabled) {
    throw Errors.conflict(
      'storage_unavailable',
      '文件床存储凭据未配置（需在服务器配置腾讯云 COS 凭据）',
    )
  }
  const now = new Date()
  const datePath = `${now.getUTCFullYear()}/${String(now.getUTCMonth() + 1).padStart(2, '0')}`
  const objectKey = `${settings.keyPrefix}${datePath}/${randomUUID()}${detected.ext}`
  try {
    // File bed links are meant to be read by external clients and image providers.
    await cosPutObject(cos, objectKey, input.bytes, detected.mime, 'public-read')
  } catch (err) {
    throw new ApiError(
      502,
      'storage_unavailable',
      `文件床上传失败：${err instanceof Error ? err.message : String(err)}`,
    )
  }
  let url = fileBedPublicUrl(settings, objectKey)
  if (settings.domain && !(await publicDomainReachable(settings, url))) {
    // The custom domain may not have HTTPS enabled yet; the COS origin still serves the public-read object.
    url = fileBedPublicUrl({ ...settings, domain: '' }, objectKey)
  }
  const expiresAt = new Date(now.getTime() + settings.retentionMinutes * 60_000)
  const file: FileBedFileDoc = {
    _id: randomUUID(),
    kind: 'file-bed',
    name: cleanUploadName(input.name, detected.ext),
    size: input.bytes.length,
    mime: detected.mime,
    objectKey,
    url,
    storageLabel: '文件床',
    bucket: settings.bucket,
    region: settings.region,
    createdAt: now,
    expiresAt,
  }
  await db.insert(COLLECTIONS.files, file)
  return file
}

export async function sweepExpiredFileBedFiles(
  db: Database,
  config: AppConfig,
  now: Date = new Date(),
): Promise<number> {
  const settings = await getFileBedConfig(db)
  const credentials = fileBedCosConfig(config, settings)
  if (!credentials.enabled) return 0
  const expired = await db.query<FileBedFileDoc>(COLLECTIONS.files, {
    where: { kind: 'file-bed', expiresAt: { $lt: now } },
    orderBy: [{ field: 'expiresAt', direction: 'asc' }],
    limit: 200,
  })
  let removed = 0
  for (const file of expired) {
    const cos: CosConfig = {
      ...credentials,
      bucket: file.bucket || settings.bucket,
      region: file.region || settings.region,
    }
    try {
      await cosDeleteObject(cos, file.objectKey)
    } catch (err) {
      console.warn('[file-bed] 删除过期对象失败：', file.objectKey, err)
      continue
    }
    await db.remove(COLLECTIONS.files, file._id)
    removed += 1
  }
  return removed
}

export function startFileBedSweeper(db: Database, config: AppConfig): () => void {
  let stopped = false
  const run = () => {
    if (stopped) return
    void sweepExpiredFileBedFiles(db, config)
      .then((removed) => {
        if (removed > 0) console.log(`[file-bed] 已清理过期文件 ${removed} 个`)
      })
      .catch((err) => {
        console.warn('[file-bed] 清理过期文件失败：', err)
      })
  }
  run()
  const timer = setInterval(run, SWEEP_INTERVAL_MS)
  timer.unref?.()
  return () => {
    stopped = true
    clearInterval(timer)
  }
}
