import { Hono } from 'hono'
import type { Database } from '../db.js'
import { getLocalModelCatalog } from '../services/local-models.js'

function normalizeEtag(raw: string | undefined): string | null {
  if (!raw) return null
  const first = raw.split(',')[0]?.trim()
  if (!first) return null
  return first.replace(/^W\//, '').replace(/^"(.*)"$/, '$1')
}

/**
 * Public read-only means endpoint: clients fetch this only when the user asks
 * for a model-list update, so a changed download address ships without a release.
 */
export function localModelRoutes(deps: { db: Database }) {
  const { db } = deps
  const app = new Hono()

  app.get('/api/local-models/catalog', async (c) => {
    const item = await getLocalModelCatalog(db)
    c.header('ETag', item.updatedAt)
    c.header('Cache-Control', 'public, max-age=60')
    if (normalizeEtag(c.req.header('if-none-match')) === item.updatedAt) {
      return c.body(null, 304)
    }
    return c.json(item)
  })

  return app
}
