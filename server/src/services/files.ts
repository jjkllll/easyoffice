import { randomBytes, randomUUID } from 'node:crypto'
import type { AppConfig } from '../config.js'
import { COLLECTIONS, type Database } from '../db.js'
import { cosDeleteObject, cosPutObject, cosSignedGetUrl, isCosConfigured } from '../lib/cos.js'
import { ApiError, Errors } from '../lib/errors.js'
import { getFeatureConfig } from './feature-settings.js'
import type { FileDoc } from '../types.js'

/** 存储位置对用户展示为「云存储」（对象实际在腾讯云 COS 私有桶）。 */
export const STORAGE_LABEL = '云存储' as const

export type StorageUsage = {
  usedBytes: number
  freeStorageBytes: number
  uploadMaxBytes: number
  fileCount: number
  storageLabel: typeof STORAGE_LABEL
  cosConfigured: boolean
  /** 功能管理「云文档」开关 */
  cloudFilesEnabled: boolean
}

function safeExtension(name: string): string {
  const match = /\.([A-Za-z0-9]{1,8})$/.exec(name.trim())
  return match?.[1] ? `.${match[1].toLowerCase()}` : ''
}

export function buildObjectKey(prefix: string, userId: string, fileName: string): string {
  const random = randomBytes(8).toString('hex')
  return `${prefix}${userId}/${Date.now()}-${random}${safeExtension(fileName)}`
}

export async function getStorageUsage(
  db: Database,
  config: AppConfig,
  userId: string,
): Promise<StorageUsage> {
  const feature = await getFeatureConfig(db)
  const [usedBytes, fileCount] = await db.metrics([
    { kind: 'sum', collection: COLLECTIONS.files, field: 'size', where: { userId } },
    { kind: 'count', collection: COLLECTIONS.files, where: { userId } },
  ])
  return {
    usedBytes: usedBytes ?? 0,
    freeStorageBytes: feature.freeStorageBytes,
    uploadMaxBytes: feature.uploadMaxBytes,
    fileCount: fileCount ?? 0,
    storageLabel: STORAGE_LABEL,
    cosConfigured: isCosConfigured(config.cos),
    cloudFilesEnabled: feature.cloudFilesEnabled,
  }
}

export async function listUserFiles(db: Database, userId: string): Promise<FileDoc[]> {
  const files = await db.query<FileDoc>(COLLECTIONS.files, {
    where: { userId },
    orderBy: [{ field: 'createdAt', direction: 'desc' }],
    limit: 500,
  })
  return files.map((file) => ({ ...file, storageLabel: STORAGE_LABEL }))
}

export type UploadInput = {
  name: string
  mime: string
  bytes: Buffer
}

export async function uploadUserFile(
  db: Database,
  config: AppConfig,
  userId: string,
  input: UploadInput,
): Promise<FileDoc> {
  const name = input.name.trim()
  if (!name || name.length > 200 || /[\\/\u0000-\u001f\u007f]/.test(name)) {
    throw Errors.badRequest(
      'invalid_request',
      '文件名不合法（1~200 字符，不能包含路径分隔符或控制字符）',
    )
  }
  if (!input.bytes || input.bytes.length === 0) {
    throw Errors.badRequest('invalid_request', '文件内容为空')
  }
  if (!isCosConfigured(config.cos)) {
    throw Errors.conflict('storage_unavailable', '云存储尚未配置，暂时无法上传文件')
  }
  const feature = await getFeatureConfig(db)
  if (!feature.cloudFilesEnabled) {
    throw new ApiError(403, 'cloud_files_disabled', '云文档功能未开启')
  }
  if (input.bytes.length > feature.uploadMaxBytes) {
    throw Errors.badRequest(
      'file_too_large',
      `文件超过单次上传上限（${Math.round(feature.uploadMaxBytes / 1024 / 1024)} MB）`,
    )
  }
  const usage = await getStorageUsage(db, config, userId)
  if (usage.usedBytes + input.bytes.length > feature.freeStorageBytes) {
    throw Errors.badRequest(
      'storage_full',
      `超出免费容量（已用 ${Math.ceil(usage.usedBytes / 1024 / 1024)} MB / 共 ${Math.round(feature.freeStorageBytes / 1024 / 1024)} MB）`,
    )
  }
  const mime = input.mime.trim().slice(0, 100) || 'application/octet-stream'
  const objectKey = buildObjectKey(config.cos.keyPrefix, userId, name)
  await cosPutObject(config.cos, objectKey, input.bytes, mime)
  const now = new Date()
  const file: FileDoc = {
    _id: randomUUID(),
    userId,
    name,
    size: input.bytes.length,
    mime,
    objectKey,
    storageLabel: STORAGE_LABEL,
    createdAt: now,
  }
  await db.insert(COLLECTIONS.files, file)
  return file
}

export async function deleteUserFile(
  db: Database,
  config: AppConfig,
  userId: string,
  fileId: string,
): Promise<void> {
  const file = await db.get<FileDoc>(COLLECTIONS.files, fileId)
  if (!file || file.userId !== userId) throw Errors.notFound('文件不存在')
  if (isCosConfigured(config.cos) && file.objectKey) {
    try {
      await cosDeleteObject(config.cos, file.objectKey)
    } catch (err) {
      // 对象已不存在不拦记录删除；其他错误上抛让用户重试
      if (!/404/.test(String((err as Error)?.message ?? ''))) throw err
    }
  }
  await db.remove(COLLECTIONS.files, fileId)
}

export async function getFileDownloadUrl(
  db: Database,
  config: AppConfig,
  userId: string,
  fileId: string,
): Promise<{ url: string; expiresAt: string; file: FileDoc }> {
  const file = await db.get<FileDoc>(COLLECTIONS.files, fileId)
  if (!file || file.userId !== userId) throw Errors.notFound('文件不存在')
  if (!isCosConfigured(config.cos)) {
    throw Errors.conflict('storage_unavailable', '云存储尚未配置')
  }
  const signed = cosSignedGetUrl(config.cos, file.objectKey, 600)
  return { ...signed, file: { ...file, storageLabel: STORAGE_LABEL } }
}
