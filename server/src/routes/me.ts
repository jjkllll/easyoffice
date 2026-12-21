import { Hono } from 'hono'
import { z } from 'zod'
import type { AppConfig } from '../config.js'
import { COLLECTIONS, type Database } from '../db.js'
import { parseJson, UUID_RE } from '../lib/validate.js'
import { getAuth, requireSession } from '../middleware/auth.js'
import { toPublicUser } from '../services/auth.js'
import { bindDevice } from '../services/devices.js'
import type { DeviceDoc } from '../types.js'

const bindSchema = z.object({
  deviceId: z.string().trim().regex(UUID_RE, 'deviceId 格式不正确'),
})

export function meRoutes(deps: { db: Database; config: AppConfig }) {
  const { db, config } = deps
  const app = new Hono()

  app.use('/api/me/*', requireSession(db, config))
  app.use('/api/me', requireSession(db, config))

  app.get('/api/me', (c) => {
    const auth = getAuth(c)
    return c.json({
      user: toPublicUser(auth.user, auth.isAdmin),
      session: { expiresAt: auth.session.expiresAt ?? null, neverExpires: true },
    })
  })

  app.get('/api/me/devices', async (c) => {
    const auth = getAuth(c)
    const devices = await db.query<DeviceDoc>(COLLECTIONS.devices, {
      where: { userId: auth.user._id },
      orderBy: [{ field: 'lastSeenAt', direction: 'desc' }],
      limit: 100,
    })
    return c.json({ items: devices })
  })

  app.post('/api/me/devices/bind', async (c) => {
    const auth = getAuth(c)
    const body = await parseJson(c, bindSchema)
    const device = await bindDevice(db, auth.user._id, body.deviceId)
    return c.json({ ok: true, device })
  })

  return app
}
