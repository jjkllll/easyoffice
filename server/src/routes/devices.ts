import { Hono } from 'hono'
import type { AppConfig } from '../config.js'
import type { Database } from '../db.js'
import type { RateLimiter } from '../middleware/rate-limit.js'

export function deviceRoutes(_deps: { db: Database; config: AppConfig; limiter: RateLimiter }) {
  void _deps
  const app = new Hono()

  // 心跳已取消：保留兼容空响应，旧客户端调用也不再写库或累计使用时长。
  // 登录时间/登录次数仍由 /api/auth/* 登录接口记录。
  app.post('/api/devices/heartbeat', (c) => c.json({ ok: true }))

  return app
}
