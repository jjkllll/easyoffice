import { Hono } from 'hono'
import { z } from 'zod'
import type { AppConfig } from '../config.js'
import type { Database } from '../db.js'
import { parseJson } from '../lib/validate.js'
import { getAuth, requireSession } from '../middleware/auth.js'
import {
  addGroupMember,
  createGroup,
  deleteGroup,
  getGroupForMember,
  listUserGroups,
  removeGroupMember,
  setGroupMemberRole,
  toPublicGroup,
  updateGroup,
} from '../services/groups.js'

const createSchema = z.object({
  name: z.string().trim().min(1).max(60),
  lanVisible: z.boolean().optional(),
})

const updateSchema = z.object({
  name: z.string().trim().min(1).max(60).optional(),
  lanVisible: z.boolean().optional(),
})

const memberSchema = z.object({
  email: z.string().trim().min(1).max(254),
  role: z.enum(['admin', 'editor', 'reviewer', 'viewer']).optional(),
})

const roleSchema = z.object({
  role: z.enum(['admin', 'editor', 'reviewer', 'viewer']),
})

export function groupRoutes(deps: { db: Database; config: AppConfig }) {
  const { db, config } = deps
  const app = new Hono()

  app.use('/api/me/groups', requireSession(db, config))
  app.use('/api/groups', requireSession(db, config))
  app.use('/api/groups/*', requireSession(db, config))

  app.get('/api/me/groups', async (c) => {
    const auth = getAuth(c)
    const groups = await listUserGroups(db, auth.user._id)
    return c.json({ items: groups.map((group) => toPublicGroup(group, auth.user._id)) })
  })

  app.post('/api/groups', async (c) => {
    const auth = getAuth(c)
    const body = await parseJson(c, createSchema)
    const group = await createGroup(db, { userId: auth.user._id, email: auth.user.email }, body)
    return c.json({ ok: true, group: toPublicGroup(group, auth.user._id) }, 201)
  })

  app.get('/api/groups/:id', async (c) => {
    const auth = getAuth(c)
    const group = await getGroupForMember(db, c.req.param('id'), auth.user._id)
    return c.json({ group: toPublicGroup(group, auth.user._id) })
  })

  app.patch('/api/groups/:id', async (c) => {
    const auth = getAuth(c)
    const body = await parseJson(c, updateSchema)
    const group = await updateGroup(db, c.req.param('id'), auth.user._id, body)
    return c.json({ ok: true, group: toPublicGroup(group, auth.user._id) })
  })

  app.delete('/api/groups/:id', async (c) => {
    const auth = getAuth(c)
    await deleteGroup(db, c.req.param('id'), auth.user._id)
    return c.json({ ok: true })
  })

  app.post('/api/groups/:id/members', async (c) => {
    const auth = getAuth(c)
    const body = await parseJson(c, memberSchema)
    const group = await addGroupMember(db, c.req.param('id'), auth.user._id, body)
    return c.json({ ok: true, group: toPublicGroup(group, auth.user._id) })
  })

  app.patch('/api/groups/:id/members/:userId', async (c) => {
    const auth = getAuth(c)
    const body = await parseJson(c, roleSchema)
    const group = await setGroupMemberRole(
      db,
      c.req.param('id'),
      auth.user._id,
      c.req.param('userId'),
      body.role,
    )
    return c.json({ ok: true, group: toPublicGroup(group, auth.user._id) })
  })

  app.delete('/api/groups/:id/members/:userId', async (c) => {
    const auth = getAuth(c)
    const group = await removeGroupMember(
      db,
      c.req.param('id'),
      auth.user._id,
      c.req.param('userId'),
    )
    return c.json({ ok: true, group: toPublicGroup(group, auth.user._id) })
  })

  return app
}
