import { Hono } from 'hono'
import type { AppConfig } from '../config.js'
import type { Database } from '../db.js'
import { ApiError, Errors } from '../lib/errors.js'
import { getAuth, requireSession } from '../middleware/auth.js'
import { getFeatureConfig } from '../services/feature-settings.js'
import {
  deleteUserFile,
  getFileDownloadUrl,
  getStorageUsage,
  listUserFiles,
  uploadUserFile,
} from '../services/files.js'

function safeDecodeHeader(value: string | undefined): string {
  if (!value) return ''
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

export function fileRoutes(deps: { db: Database; config: AppConfig }) {
  const { db, config } = deps
  const app = new Hono()

  app.use('/api/me/files', requireSession(db, config))
  app.use('/api/me/files/*', requireSession(db, config))
  app.use('/api/me/storage', requireSession(db, config))

  app.get('/api/me/storage', async (c) => {
    const auth = getAuth(c)
    return c.json(await getStorageUsage(db, config, auth.user._id))
  })

  const requireCloudFiles = async (): Promise<void> => {
    const feature = await getFeatureConfig(db)
    if (!feature.cloudFilesEnabled) {
      throw new ApiError(403, 'cloud_files_disabled', '云文档功能未开启')
    }
  }

  app.get('/api/me/files', async (c) => {
    await requireCloudFiles()
    const auth = getAuth(c)
    const items = await listUserFiles(db, auth.user._id)
    return c.json({ items })
  })

  /** 原始二进制上传：X-File-Name（URI 编码）+ Content-Type；大小由单次上限与免费容量双重限制 */
  app.post('/api/me/files', async (c) => {
    await requireCloudFiles()
    const auth = getAuth(c)
    const name = safeDecodeHeader(c.req.header('x-file-name'))
    if (!name) throw Errors.badRequest('invalid_request', '缺少 X-File-Name')
    const mime = c.req.header('content-type') ?? 'application/octet-stream'
    const buffer = Buffer.from(await c.req.arrayBuffer())
    const file = await uploadUserFile(db, config, auth.user._id, { name, mime, bytes: buffer })
    return c.json({ ok: true, item: file }, 201)
  })

  app.get('/api/me/files/:id/download', async (c) => {
    await requireCloudFiles()
    const auth = getAuth(c)
    return c.json(await getFileDownloadUrl(db, config, auth.user._id, c.req.param('id')))
  })

  app.delete('/api/me/files/:id', async (c) => {
    await requireCloudFiles()
    const auth = getAuth(c)
    await deleteUserFile(db, config, auth.user._id, c.req.param('id'))
    return c.json({ ok: true })
  })

  return app
}
