import { timingSafeEqual } from 'node:crypto'
import { Hono } from 'hono'
import { z } from 'zod'
import type { AppConfig } from '../config.js'
import type { Database } from '../db.js'
import { Errors } from '../lib/errors.js'
import { parseJson } from '../lib/validate.js'
import {
  getUpdatePolicy,
  publishUpdate,
  resolveClientPolicy,
} from '../services/update-policy.js'

const publishSchema = z.object({
  channel: z.enum(['stable', 'beta']),
  version: z.string().trim().min(1).max(64),
  notes: z.string().max(4000).optional(),
  publishedAt: z.string().trim().max(64).optional(),
  rolloutPercent: z.number().int().min(0).max(100).optional(),
})

function tokenMatches(expected: string, provided: string | undefined): boolean {
  if (!provided) return false
  const a = Buffer.from(expected, 'utf8')
  const b = Buffer.from(provided, 'utf8')
  if (a.length !== b.length) return false
  return timingSafeEqual(a, b)
}

function normalizeEtag(raw: string | undefined): string | null {
  if (!raw) return null
  const first = raw.split(',')[0]?.trim()
  if (!first) return null
  return first.replace(/^W\//, '').replace(/^"(.*)"$/, '$1')
}

export function updateRoutes(deps: { db: Database; config: AppConfig }) {
  const { db, config } = deps
  const app = new Hono()

  /** 公开只读：客户端拉取更新策略（服务端按入参解析出强更结论） */
  app.get('/api/updates/policy', async (c) => {
    const policy = await getUpdatePolicy(db)
    const etag = policy.updatedAt
    c.header('ETag', etag)
    c.header('Cache-Control', 'public, max-age=60')

    if (normalizeEtag(c.req.header('if-none-match')) === etag) {
      return c.body(null, 304)
    }

    const resolved = resolveClientPolicy(policy, {
      channel: c.req.query('channel'),
      platform: c.req.query('platform'),
      arch: c.req.query('arch'),
      currentVersion: c.req.query('currentVersion'),
      deviceId: c.req.query('deviceId'),
    })
    return c.json(resolved)
  })

  /** 供 CI 调用的发布接口：仅更新推送通道的 latestVersion/notes/publishedAt/rolloutPercent，不触碰强更配置 */
  app.post('/api/updates/publish', async (c) => {
    if (!config.releaseToken) {
      throw Errors.forbidden('发布接口未启用（未配置 RELEASE_TOKEN）')
    }
    if (!tokenMatches(config.releaseToken, c.req.header('x-release-token')?.trim())) {
      throw Errors.forbidden('发布令牌不正确')
    }
    const body = await parseJson(c, publishSchema)
    const policy = await publishUpdate(db, body, 'ci')
    const channelCfg = policy.push.channels[body.channel]
    return c.json({
      ok: true,
      channel: body.channel,
      latestVersion: channelCfg.latestVersion ?? null,
      updatedAt: policy.updatedAt,
    })
  })

  return app
}
