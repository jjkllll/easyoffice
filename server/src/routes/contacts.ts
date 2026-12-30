import { Hono } from 'hono'
import { z } from 'zod'
import type { AppConfig } from '../config.js'
import type { Database } from '../db.js'
import { parseJson } from '../lib/validate.js'
import { getAuth, requireSession } from '../middleware/auth.js'
import {
  createLlmShare,
  deleteLlmShare,
  listContactLlmShares,
  listContacts,
  listMyLlmShares,
  removeContact,
  respondContactRequest,
  sendContactRequest,
  updateLlmShare,
} from '../services/contacts.js'

const requestSchema = z.object({
  email: z.string().trim().min(1).max(254),
  message: z.string().max(200).optional(),
})

const llmCreateSchema = z.object({
  name: z.string().trim().min(1).max(60),
  model: z.string().trim().min(1).max(80),
  provider: z.string().trim().max(40).optional(),
  endpoint: z.string().trim().max(300).optional(),
  note: z.string().max(300).optional(),
  contactAll: z.boolean().optional(),
})

const llmUpdateSchema = z.object({
  name: z.string().trim().min(1).max(60).optional(),
  model: z.string().trim().min(1).max(80).optional(),
  provider: z.string().trim().max(40).optional(),
  endpoint: z.string().trim().max(300).optional(),
  note: z.string().max(300).optional(),
  enabled: z.boolean().optional(),
  contactAll: z.boolean().optional(),
})

export function contactRoutes(deps: { db: Database; config: AppConfig }) {
  const { db, config } = deps
  const app = new Hono()

  app.use('/api/me/contacts', requireSession(db, config))
  app.use('/api/me/contacts/*', requireSession(db, config))
  app.use('/api/me/llm-shares', requireSession(db, config))
  app.use('/api/me/llm-shares/*', requireSession(db, config))
  app.use('/api/contacts/*', requireSession(db, config))

  app.get('/api/me/contacts', async (c) => {
    const auth = getAuth(c)
    const overview = await listContacts(db, auth.user._id)
    return c.json({ userId: auth.user._id, email: auth.user.email, ...overview })
  })

  app.post('/api/me/contacts/requests', async (c) => {
    const auth = getAuth(c)
    const body = await parseJson(c, requestSchema)
    const result = await sendContactRequest(
      db,
      { userId: auth.user._id, email: auth.user.email },
      body,
    )
    return c.json({ ok: true, ...result })
  })

  app.post('/api/me/contacts/requests/:id/accept', async (c) => {
    const auth = getAuth(c)
    const result = await respondContactRequest(db, auth.user._id, c.req.param('id'), true)
    return c.json({ ok: true, ...result })
  })

  app.post('/api/me/contacts/requests/:id/reject', async (c) => {
    const auth = getAuth(c)
    const result = await respondContactRequest(db, auth.user._id, c.req.param('id'), false)
    return c.json({ ok: true, ...result })
  })

  app.delete('/api/me/contacts/:userId', async (c) => {
    const auth = getAuth(c)
    const result = await removeContact(db, auth.user._id, c.req.param('userId'))
    return c.json({ ok: true, ...result })
  })

  app.get('/api/me/llm-shares', async (c) => {
    const auth = getAuth(c)
    return c.json({ items: await listMyLlmShares(db, auth.user._id) })
  })

  app.post('/api/me/llm-shares', async (c) => {
    const auth = getAuth(c)
    const body = await parseJson(c, llmCreateSchema)
    const item = await createLlmShare(db, auth.user._id, body)
    return c.json({ ok: true, item }, 201)
  })

  app.patch('/api/me/llm-shares/:id', async (c) => {
    const auth = getAuth(c)
    const body = await parseJson(c, llmUpdateSchema)
    const item = await updateLlmShare(db, auth.user._id, c.req.param('id'), body)
    return c.json({ ok: true, item })
  })

  app.delete('/api/me/llm-shares/:id', async (c) => {
    const auth = getAuth(c)
    await deleteLlmShare(db, auth.user._id, c.req.param('id'))
    return c.json({ ok: true })
  })

  app.get('/api/contacts/:userId/shares', async (c) => {
    const auth = getAuth(c)
    const targetUserId = c.req.param('userId')
    const result = await listContactLlmShares(db, auth.user._id, targetUserId)
    return c.json({
      ok: true,
      contact: { userId: targetUserId, email: result.contactEmail },
      llmShares: result.llmShares,
    })
  })

  return app
}
