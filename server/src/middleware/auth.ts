import type { Context, MiddlewareHandler } from 'hono'
import type { AppConfig } from '../config.js'
import type { Database } from '../db.js'
import { sha256Hex } from '../lib/crypto.js'
import { Errors } from '../lib/errors.js'
import type { SessionDoc, UserDoc } from '../types.js'

export type AuthContext = {
  user: UserDoc
  session: SessionDoc
  sessionId: string
  isAdmin: boolean
}

export function extractBearerToken(c: Context): string | null {
  const header = c.req.header('authorization') ?? ''
  const match = /^Bearer\s+(.+)$/i.exec(header.trim())
  return match?.[1]?.trim() || null
}

export async function authenticateToken(
  db: Database,
  config: AppConfig,
  token: string,
  now = new Date(),
): Promise<AuthContext | null> {
  const sessionId = sha256Hex(token)
  const found = await db.getSessionWithUser(sessionId)
  if (!found) return null
  const { session, user } = found
  if (session.revokedAt) return null
  if (user.status !== 'active') return null

  return {
    user,
    session,
    sessionId,
    isAdmin: config.adminEmails.includes(user.email.toLowerCase()),
  }
}

export function requireSession(db: Database, config: AppConfig): MiddlewareHandler {
  return async (c, next) => {
    const token = extractBearerToken(c)
    if (!token) throw Errors.unauthorized()
    const auth = await authenticateToken(db, config, token)
    if (!auth) throw Errors.unauthorized('登录已失效，请重新登录')
    c.set('auth', auth)
    await next()
  }
}

export function getAuth(c: Context): AuthContext {
  return c.get('auth') as AuthContext
}
