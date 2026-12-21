import { Hono } from 'hono'
import type { AppConfig } from '../config.js'

export function healthRoutes(config: AppConfig) {
  const app = new Hono()
  app.get('/healthz', (c) =>
    c.json({
      ok: true,
      time: new Date().toISOString(),
      dbDriver: config.dbDriver,
    }),
  )
  return app
}
