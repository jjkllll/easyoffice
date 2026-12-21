import { Hono } from 'hono'
import { z } from 'zod'
import type { AppConfig } from '../config.js'
import type { Database } from '../db.js'
import { getClientIp } from '../lib/ip.js'
import { Errors } from '../lib/errors.js'
import { parseWithSchema, UUID_RE } from '../lib/validate.js'
import type { RateLimiter } from '../middleware/rate-limit.js'
import { authenticateToken, extractBearerToken } from '../middleware/auth.js'
import { handleHeartbeat } from '../services/devices.js'

const heartbeatSchema = z.object({
  deviceId: z.string().trim().regex(UUID_RE, 'deviceId 格式不正确').optional(),
  appVersion: z.string().trim().max(64).optional(),
  platform: z.string().trim().max(32).optional(),
  arch: z.string().trim().max(16).optional(),
  osVersion: z.string().trim().max(64).optional(),
  coldStart: z.boolean().optional(),
})

export function deviceRoutes(deps: { db: Database; config: AppConfig; limiter: RateLimiter }) {
  const { db, config, limiter } = deps
  const app = new Hono()

  /**
   * 客户端存活心跳：只做使用次数与活跃时长累计。
   * deviceId 可放在请求体或 X-Device-Id 请求头；两者都没有时按 IP 哈希兜底记录。
   */
  app.post('/api/devices/heartbeat', async (c) => {
    const text = await c.req.text()
    let raw: unknown = {}
    if (text.trim()) {
      try {
        raw = JSON.parse(text)
      } catch {
        throw Errors.badRequest('invalid_json', '请求体必须是合法 JSON')
      }
    }
    const input = parseWithSchema(heartbeatSchema, raw)

    if (!input.deviceId) {
      const headerId = c.req.header('x-device-id')?.trim()
      if (headerId) {
        if (!UUID_RE.test(headerId)) {
          throw Errors.badRequest('invalid_request', 'X-Device-Id 格式不正确')
        }
        input.deviceId = headerId
      }
    }

    const ip = getClientIp(c, config.trustedIpHeader)
    // 可选登录态：有有效 token 就归属该用户；没有/过期则按匿名记录，不报错、不强迫注册
    const token = extractBearerToken(c)
    const auth = token ? await authenticateToken(db, config, token) : null
    const result = await handleHeartbeat({
      db,
      config,
      limiter,
      input,
      ip,
      ...(auth ? { authUserId: auth.user._id } : {}),
    })
    return c.json({ ok: true, ...result })
  })

  return app
}
