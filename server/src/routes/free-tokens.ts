import { Hono } from 'hono'
import type { Database } from '../db.js'
import { getFreeTokenCatalog, toPublicCatalog } from '../services/free-tokens.js'

function normalizeEtag(raw: string | undefined): string | null {
  if (!raw) return null
  const first = raw.split(',')[0]?.trim()
  if (!first) return null
  return first.replace(/^W\//, '').replace(/^"(.*)"$/, '$1')
}

export function freeTokenRoutes(deps: { db: Database }) {
  const { db } = deps
  const app = new Hono()

  /** 公开只读：客户端拉取免费 Token 目录（数据更新，不随客户端版本发布） */
  app.get('/api/free-tokens/catalog', async (c) => {
    const catalog = await getFreeTokenCatalog(db)
    c.header('ETag', `"${catalog.updatedAt}"`)
    c.header('Cache-Control', 'public, max-age=60')
    if (normalizeEtag(c.req.header('if-none-match')) === catalog.updatedAt) {
      return c.body(null, 304)
    }
    const appVersion = c.req.query('appVersion')?.trim() || undefined
    return c.json(toPublicCatalog(catalog, { appVersion }))
  })

  return app
}
