import { randomUUID } from 'node:crypto'
import { Hono } from 'hono'
import { z } from 'zod'
import type { AppConfig } from '../config.js'
import { COLLECTIONS, type Database } from '../db.js'
import { Errors } from '../lib/errors.js'
import { getClientIp } from '../lib/ip.js'
import { parseJson, UUID_RE } from '../lib/validate.js'
import type { RateLimiter } from '../middleware/rate-limit.js'
import { authenticateToken, extractBearerToken } from '../middleware/auth.js'

const crashSchema = z.object({
  at: z.string().trim().min(1).max(64),
  reason: z.string().trim().min(1).max(64),
  exitCode: z.number().int().optional(),
  module: z.string().trim().max(32).optional(),
  version: z.string().trim().max(64).optional(),
})

const feedbackSchema = z
  .object({
    source: z.enum(['manual', 'crash_review']),
    kind: z.enum(['bug', 'suggestion']).optional(),
    message: z.string().trim().max(4000).optional(),
    contact: z.string().trim().max(200).optional(),
    appVersion: z.string().trim().max(64).optional(),
    platform: z.string().trim().max(32).optional(),
    arch: z.string().trim().max(16).optional(),
    osVersion: z.string().trim().max(128).optional(),
    uiLanguage: z.string().trim().max(16).optional(),
    module: z.string().trim().max(32).optional(),
    crashes: z.array(crashSchema).max(5).optional(),
  })
  .strict()

export function feedbackRoutes(deps: { db: Database; config: AppConfig; limiter: RateLimiter }) {
  const { db, config, limiter } = deps
  const app = new Hono()

  /** 应用内问题反馈（手动提报，以及用户确认后的崩溃摘要）；匿名可用，登录时关联账号 */
  app.post('/api/feedback', async (c) => {
    const input = await parseJson(c, feedbackSchema)
    const message = input.message?.trim() ?? ''
    const crashes = input.crashes ?? []
    if (input.source === 'manual' && !message) {
      throw Errors.badRequest('invalid_request', '请填写问题描述')
    }
    if (input.source === 'crash_review' && crashes.length === 0) {
      throw Errors.badRequest('invalid_request', '缺少崩溃信息')
    }

    const headerId = c.req.header('x-device-id')?.trim()
    let deviceId: string | undefined
    if (headerId) {
      if (!UUID_RE.test(headerId))
        throw Errors.badRequest('invalid_request', 'X-Device-Id 格式不正确')
      deviceId = headerId
    }

    const ip = getClientIp(c, config.trustedIpHeader)
    if (!limiter.hit(`feedback:ip:${ip}`, 20, 10 * 60_000)) throw Errors.rateLimited()
    if (deviceId && !limiter.hit(`feedback:device:${deviceId}`, 5, 10 * 60_000)) {
      throw Errors.rateLimited()
    }

    const token = extractBearerToken(c)
    const auth = token ? await authenticateToken(db, config, token) : null
    const now = new Date()
    const doc = {
      _id: randomUUID(),
      createdAt: now,
      updatedAt: now,
      status: 'new',
      source: input.source,
      kind: input.kind ?? 'bug',
      ...(message ? { message } : {}),
      ...(input.contact ? { contact: input.contact } : {}),
      ...(input.appVersion ? { appVersion: input.appVersion } : {}),
      ...(input.platform ? { platform: input.platform } : {}),
      ...(input.arch ? { arch: input.arch } : {}),
      ...(input.osVersion ? { osVersion: input.osVersion } : {}),
      ...(input.uiLanguage ? { uiLanguage: input.uiLanguage } : {}),
      ...(input.module ? { module: input.module } : {}),
      ...(deviceId ? { deviceId } : {}),
      ...(auth ? { userId: auth.user._id } : {}),
      ...(crashes.length ? { crashes } : {}),
    }
    await db.insert(COLLECTIONS.feedback, doc)
    return c.json({ ok: true, id: doc._id }, 201)
  })

  return app
}
