import { z } from 'zod'
import { COLLECTIONS, type Database } from '../db.js'
import { Errors } from '../lib/errors.js'
import type { FeatureConfig } from '../types.js'

export const FEATURE_CONFIG_ID = 'feature_config'
export const DEFAULT_FREE_STORAGE_BYTES = 10 * 1024 * 1024
export const DEFAULT_UPLOAD_MAX_BYTES = 10 * 1024 * 1024

const CACHE_TTL_MS = 30_000
const MAX_BYTES = 1024 * 1024 * 1024

const cache = new WeakMap<Database, { config: FeatureConfig; expiresAt: number }>()

const featureConfigSchema = z.object({
  freeStorageBytes: z.number().int().min(0).max(MAX_BYTES),
  uploadMaxBytes: z.number().int().min(1).max(MAX_BYTES),
  cloudFilesEnabled: z.boolean().default(true),
})

export type FeatureConfigInput = z.infer<typeof featureConfigSchema>

export function defaultFeatureConfig(): FeatureConfig {
  return {
    freeStorageBytes: DEFAULT_FREE_STORAGE_BYTES,
    uploadMaxBytes: DEFAULT_UPLOAD_MAX_BYTES,
    cloudFilesEnabled: true,
  }
}

function normalize(raw: unknown): FeatureConfig {
  const base = defaultFeatureConfig()
  if (!raw || typeof raw !== 'object') return base
  const r = raw as Record<string, unknown>
  const free = Number(r.freeStorageBytes)
  const upload = Number(r.uploadMaxBytes)
  return {
    freeStorageBytes:
      Number.isFinite(free) && free >= 0 ? Math.min(free, MAX_BYTES) : base.freeStorageBytes,
    uploadMaxBytes:
      Number.isFinite(upload) && upload > 0 ? Math.min(upload, MAX_BYTES) : base.uploadMaxBytes,
    cloudFilesEnabled: r.cloudFilesEnabled !== false,
  }
}

export async function getFeatureConfig(db: Database): Promise<FeatureConfig> {
  const hit = cache.get(db)
  if (hit && hit.expiresAt > Date.now()) return hit.config
  const doc = await db.get<Record<string, unknown>>(COLLECTIONS.settings, FEATURE_CONFIG_ID)
  const config = normalize(doc)
  cache.set(db, { config, expiresAt: Date.now() + CACHE_TTL_MS })
  return config
}

export function invalidateFeatureConfigCache(db: Database): void {
  cache.delete(db)
}

export async function saveFeatureConfig(
  db: Database,
  input: FeatureConfigInput,
  updatedBy: string,
): Promise<FeatureConfig> {
  if (input.uploadMaxBytes > input.freeStorageBytes && input.freeStorageBytes > 0) {
    throw Errors.badRequest('invalid_request', '单次上传上限不能大于免费容量')
  }
  const config: FeatureConfig = {
    freeStorageBytes: input.freeStorageBytes,
    uploadMaxBytes: input.uploadMaxBytes,
    cloudFilesEnabled: input.cloudFilesEnabled !== false,
  }
  await db.upsert(COLLECTIONS.settings, {
    _id: FEATURE_CONFIG_ID,
    updatedAt: new Date(),
    ...(updatedBy ? { updatedBy } : {}),
    ...config,
  })
  cache.set(db, { config, expiresAt: Date.now() + CACHE_TTL_MS })
  return config
}

export { featureConfigSchema }
