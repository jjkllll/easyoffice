import { Hono } from 'hono'
import type { AppConfig } from '../config.js'
import type { Database } from '../db.js'
import { Errors } from '../lib/errors.js'
import { getAuth, requireSession } from '../middleware/auth.js'
import { FILE_BED_MAX_BYTES, uploadFileBedImage } from '../services/file-bed.js'

function decodeHeader(value: string | undefined): string {
  if (!value) return ''
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

export function fileBedRoutes(deps: { db: Database; config: AppConfig }) {
  const { db, config } = deps
  const app = new Hono()

  app.use('/api/file-bed/upload', requireSession(db, config))

  /** 原始二进制上传图片：X-File-Name（URI 编码）+ Content-Type；返回公网读取链接与过期时间 */
  app.post('/api/file-bed/upload', async (c) => {
    getAuth(c)
    const declared = Number(c.req.header('content-length') ?? 0)
    if (Number.isFinite(declared) && declared > FILE_BED_MAX_BYTES) {
      throw Errors.badRequest(
        'file_too_large',
        `图片不能超过 ${Math.round(FILE_BED_MAX_BYTES / 1024 / 1024)} MB`,
      )
    }
    const bytes = Buffer.from(await c.req.arrayBuffer())
    const file = await uploadFileBedImage(db, config, {
      name: decodeHeader(c.req.header('x-file-name')),
      bytes,
    })
    return c.json(
      {
        ok: true,
        item: {
          id: file._id,
          name: file.name,
          size: file.size,
          mime: file.mime,
          key: file.objectKey,
          url: file.url,
          expiresAt: file.expiresAt.toISOString(),
          createdAt: file.createdAt.toISOString(),
        },
      },
      201,
    )
  })

  return app
}
