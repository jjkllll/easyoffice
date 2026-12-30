import { randomBytes } from 'node:crypto'
import { COLLECTIONS, type Database } from '../db.js'
import { Errors } from '../lib/errors.js'
import { findUserByEmail } from './auth.js'

/**
 * Contacts (mutual, QQ-friend-style) and contact-facing LLM share catalog.
 * Relations live on the official backend; document sharing stays on each
 * user's LAN node and uses these contact ids for visibility checks.
 */

export type ContactRequestStatus = 'pending' | 'accepted' | 'rejected' | 'cancelled'

export type ContactDoc = {
  _id: string
  userId: string
  contactUserId: string
  contactEmail: string
  createdAt: string
}

export type ContactRequestDoc = {
  _id: string
  fromUserId: string
  fromEmail: string
  toUserId: string
  toEmail: string
  message: string
  status: ContactRequestStatus
  createdAt: string
  respondedAt?: string
}

export type PublicContact = {
  userId: string
  email: string
  since: string
}

export type PublicContactRequest = {
  id: string
  direction: 'incoming' | 'outgoing'
  fromEmail: string
  toEmail: string
  message: string
  createdAt: string
}

export type ContactOverview = {
  contacts: PublicContact[]
  incoming: PublicContactRequest[]
  outgoing: PublicContactRequest[]
}

export type LlmShareDoc = {
  _id: string
  ownerId: string
  name: string
  provider: string
  model: string
  endpoint: string
  note: string
  enabled: boolean
  contactAll: boolean
  contactIds: string[]
  createdAt: string
  updatedAt: string
}

export type PublicLlmShare = {
  id: string
  ownerId: string
  name: string
  provider: string
  model: string
  endpoint?: string
  note?: string
  enabled: boolean
  contactAll: boolean
  updatedAt: string
}

function contactDocId(userId: string, contactUserId: string): string {
  return 'ct_' + userId + '_' + contactUserId
}

function cleanEmail(raw: unknown): string {
  const email = typeof raw === 'string' ? raw.trim().toLowerCase() : ''
  if (!email || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw Errors.badRequest('invalid_email', '请输入正确的邮箱地址')
  }
  return email
}

async function ensureContactPair(
  db: Database,
  a: { userId: string; email: string },
  b: { userId: string; email: string },
  nowIso: string,
): Promise<void> {
  const docs: ContactDoc[] = [
    {
      _id: contactDocId(a.userId, b.userId),
      userId: a.userId,
      contactUserId: b.userId,
      contactEmail: b.email.toLowerCase(),
      createdAt: nowIso,
    },
    {
      _id: contactDocId(b.userId, a.userId),
      userId: b.userId,
      contactUserId: a.userId,
      contactEmail: a.email.toLowerCase(),
      createdAt: nowIso,
    },
  ]
  for (const doc of docs) {
    const existing = await db.get<ContactDoc>(COLLECTIONS.contacts, doc._id)
    if (!existing) await db.insert(COLLECTIONS.contacts, doc)
  }
}

function toRequest(
  doc: ContactRequestDoc,
  direction: 'incoming' | 'outgoing',
): PublicContactRequest {
  return {
    id: doc._id,
    direction,
    fromEmail: doc.fromEmail,
    toEmail: doc.toEmail,
    message: doc.message || '',
    createdAt: doc.createdAt,
  }
}

export async function listContacts(db: Database, userId: string): Promise<ContactOverview> {
  const contactDocs = await db.query<ContactDoc>(COLLECTIONS.contacts, {
    where: { userId },
    limit: 1000,
  })
  const incoming = await db.query<ContactRequestDoc>(COLLECTIONS.contactRequests, {
    where: { toUserId: userId, status: 'pending' },
    limit: 200,
  })
  const outgoing = await db.query<ContactRequestDoc>(COLLECTIONS.contactRequests, {
    where: { fromUserId: userId, status: 'pending' },
    limit: 200,
  })
  return {
    contacts: contactDocs
      .map((doc) => ({ userId: doc.contactUserId, email: doc.contactEmail, since: doc.createdAt }))
      .sort((a, b) => a.email.localeCompare(b.email)),
    incoming: incoming.map((doc) => toRequest(doc, 'incoming')),
    outgoing: outgoing.map((doc) => toRequest(doc, 'outgoing')),
  }
}

export async function sendContactRequest(
  db: Database,
  actor: { userId: string; email: string },
  input: { email: unknown; message?: unknown },
): Promise<{ status: 'pending' | 'accepted'; message: string; request?: PublicContactRequest }> {
  const email = cleanEmail(input.email)
  const actorEmail = actor.email.toLowerCase()
  if (email === actorEmail) throw Errors.badRequest('invalid_request', '不能添加自己为联系人')
  const message = typeof input.message === 'string' ? input.message.trim().slice(0, 200) : ''
  const target = await findUserByEmail(db, email)
  if (!target || target.status !== 'active') {
    throw Errors.notFound('该邮箱尚未注册 EasyOffice 账号')
  }
  if (target._id === actor.userId) throw Errors.badRequest('invalid_request', '不能添加自己为联系人')

  const existingContact = await db.get<ContactDoc>(
    COLLECTIONS.contacts,
    contactDocId(actor.userId, target._id),
  )
  if (existingContact) throw Errors.conflict('already_contacts', '你们已经是联系人')

  const reverse = await db.query<ContactRequestDoc>(COLLECTIONS.contactRequests, {
    where: { fromUserId: target._id, toUserId: actor.userId, status: 'pending' },
    limit: 1,
  })
  if (reverse.length > 0) {
    const now = new Date().toISOString()
    await ensureContactPair(
      db,
      { userId: actor.userId, email: actorEmail },
      { userId: target._id, email: target.email },
      now,
    )
    await db.update(COLLECTIONS.contactRequests, reverse[0]!._id, { status: 'accepted', respondedAt: now })
    return { status: 'accepted', message: '双方已互发申请，已自动成为联系人' }
  }

  const forward = await db.query<ContactRequestDoc>(COLLECTIONS.contactRequests, {
    where: { fromUserId: actor.userId, toUserId: target._id, status: 'pending' },
    limit: 1,
  })
  if (forward.length > 0) {
    return {
      status: 'pending',
      message: '申请已发送，等待对方确认',
      request: toRequest(forward[0]!, 'outgoing'),
    }
  }

  const now = new Date().toISOString()
  const doc: ContactRequestDoc = {
    _id: 'cr_' + randomBytes(8).toString('hex'),
    fromUserId: actor.userId,
    fromEmail: actorEmail,
    toUserId: target._id,
    toEmail: target.email.toLowerCase(),
    message,
    status: 'pending',
    createdAt: now,
  }
  await db.insert(COLLECTIONS.contactRequests, doc)
  return { status: 'pending', message: '申请已发送，等待对方确认', request: toRequest(doc, 'outgoing') }
}

export async function respondContactRequest(
  db: Database,
  userId: string,
  requestId: string,
  accept: boolean,
): Promise<{ message: string }> {
  const request = await db.get<ContactRequestDoc>(COLLECTIONS.contactRequests, requestId)
  if (!request || request.toUserId !== userId) throw Errors.notFound('申请不存在')
  if (request.status !== 'pending') throw Errors.conflict('request_handled', '该申请已经处理过')
  const now = new Date().toISOString()
  if (accept) {
    await ensureContactPair(
      db,
      { userId: request.fromUserId, email: request.fromEmail },
      { userId: request.toUserId, email: request.toEmail },
      now,
    )
  }
  await db.update(COLLECTIONS.contactRequests, requestId, {
    status: accept ? 'accepted' : 'rejected',
    respondedAt: now,
  })
  return { message: accept ? '已添加为联系人' : '已拒绝申请' }
}

export async function removeContact(
  db: Database,
  userId: string,
  contactUserId: string,
): Promise<{ message: string }> {
  if (!contactUserId || contactUserId === userId) throw Errors.badRequest('invalid_request', '参数无效')
  const mine = await db.get<ContactDoc>(COLLECTIONS.contacts, contactDocId(userId, contactUserId))
  if (!mine) throw Errors.notFound('联系人不存在')
  await db.remove(COLLECTIONS.contacts, contactDocId(userId, contactUserId))
  await db.remove(COLLECTIONS.contacts, contactDocId(contactUserId, userId))
  return { message: '已解除联系人关系' }
}

export async function areContacts(db: Database, userId: string, otherUserId: string): Promise<boolean> {
  if (!userId || !otherUserId || userId === otherUserId) return false
  const doc = await db.get<ContactDoc>(COLLECTIONS.contacts, contactDocId(userId, otherUserId))
  return !!doc
}

export async function getContactIds(db: Database, userId: string): Promise<string[]> {
  const docs = await db.query<ContactDoc>(COLLECTIONS.contacts, {
    where: { userId },
    limit: 1000,
  })
  return docs.map((doc) => doc.contactUserId)
}

// ── contact-facing shared LLM catalog ───────────────────────────────────

function cleanText(value: unknown, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : ''
}

function validateUrl(value: string): string {
  if (!value) return ''
  try {
    const url = new URL(value)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('bad protocol')
    return url.toString()
  } catch {
    throw Errors.badRequest('invalid_url', '接口地址需为 http 或 https 链接')
  }
}

function toPublicLlmShare(doc: LlmShareDoc): PublicLlmShare {
  return {
    id: doc._id,
    ownerId: doc.ownerId,
    name: doc.name,
    provider: doc.provider,
    model: doc.model,
    ...(doc.endpoint ? { endpoint: doc.endpoint } : {}),
    ...(doc.note ? { note: doc.note } : {}),
    enabled: doc.enabled !== false,
    contactAll: doc.contactAll !== false,
    updatedAt: doc.updatedAt,
  }
}

export async function listMyLlmShares(db: Database, ownerId: string): Promise<PublicLlmShare[]> {
  const docs = await db.query<LlmShareDoc>(COLLECTIONS.llmShares, {
    where: { ownerId },
    limit: 200,
  })
  return docs.map(toPublicLlmShare).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
}

export async function createLlmShare(
  db: Database,
  ownerId: string,
  input: Record<string, unknown>,
): Promise<PublicLlmShare> {
  const name = cleanText(input.name, 60)
  const model = cleanText(input.model, 80)
  const provider = cleanText(input.provider, 40) || 'custom'
  const endpoint = validateUrl(cleanText(input.endpoint, 300))
  const note = cleanText(input.note, 300)
  if (!name) throw Errors.badRequest('invalid_name', '共享名称不能为空')
  if (!model) throw Errors.badRequest('invalid_model', '模型名称不能为空')
  const now = new Date().toISOString()
  const doc: LlmShareDoc = {
    _id: 'llm_' + randomBytes(8).toString('hex'),
    ownerId,
    name,
    provider,
    model,
    endpoint,
    note,
    enabled: true,
    contactAll: input.contactAll !== false,
    contactIds: [],
    createdAt: now,
    updatedAt: now,
  }
  await db.insert(COLLECTIONS.llmShares, doc)
  return toPublicLlmShare(doc)
}

export async function updateLlmShare(
  db: Database,
  ownerId: string,
  id: string,
  patch: Record<string, unknown>,
): Promise<PublicLlmShare> {
  const doc = await db.get<LlmShareDoc>(COLLECTIONS.llmShares, id)
  if (!doc || doc.ownerId !== ownerId) throw Errors.notFound('共享 LLM 不存在')
  const next: LlmShareDoc = { ...doc }
  if (patch.name !== undefined) {
    const name = cleanText(patch.name, 60)
    if (!name) throw Errors.badRequest('invalid_name', '共享名称不能为空')
    next.name = name
  }
  if (patch.model !== undefined) {
    const model = cleanText(patch.model, 80)
    if (!model) throw Errors.badRequest('invalid_model', '模型名称不能为空')
    next.model = model
  }
  if (patch.provider !== undefined) next.provider = cleanText(patch.provider, 40) || 'custom'
  if (patch.endpoint !== undefined) next.endpoint = validateUrl(cleanText(patch.endpoint, 300))
  if (patch.note !== undefined) next.note = cleanText(patch.note, 300)
  if (patch.enabled !== undefined) next.enabled = patch.enabled === true
  if (patch.contactAll !== undefined) next.contactAll = patch.contactAll === true
  next.updatedAt = new Date().toISOString()
  await db.update(COLLECTIONS.llmShares, id, {
    name: next.name,
    provider: next.provider,
    model: next.model,
    endpoint: next.endpoint,
    note: next.note,
    enabled: next.enabled,
    contactAll: next.contactAll,
    updatedAt: next.updatedAt,
  })
  return toPublicLlmShare(next)
}

export async function deleteLlmShare(db: Database, ownerId: string, id: string): Promise<void> {
  const doc = await db.get<LlmShareDoc>(COLLECTIONS.llmShares, id)
  if (!doc || doc.ownerId !== ownerId) throw Errors.notFound('共享 LLM 不存在')
  await db.remove(COLLECTIONS.llmShares, id)
}

export async function listContactLlmShares(
  db: Database,
  viewerUserId: string,
  targetUserId: string,
): Promise<{ contactEmail: string; llmShares: PublicLlmShare[] }> {
  const contact = await db.get<ContactDoc>(
    COLLECTIONS.contacts,
    contactDocId(viewerUserId, targetUserId),
  )
  if (!contact) throw Errors.forbidden('你们还不是联系人')
  const docs = await db.query<LlmShareDoc>(COLLECTIONS.llmShares, {
    where: { ownerId: targetUserId },
    limit: 200,
  })
  const llmShares = docs
    .filter(
      (doc) =>
        doc.enabled !== false &&
        (doc.contactAll !== false || (Array.isArray(doc.contactIds) && doc.contactIds.includes(viewerUserId))),
    )
    .map(toPublicLlmShare)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  return { contactEmail: contact.contactEmail, llmShares }
}

