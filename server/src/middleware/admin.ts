import type { MiddlewareHandler } from 'hono'
import type { AppConfig } from '../config.js'
import type { Database } from '../db.js'
import { Errors } from '../lib/errors.js'
import { getAuth, requireSession } from './auth.js'

/** 先校验登录，再校验 ADMIN_EMAILS 白名单。 */
export function requireAdmin(db: Database, config: AppConfig): MiddlewareHandler[] {
  const base = requireSession(db, config)
  const check: MiddlewareHandler = async (c, next) => {
    if (!getAuth(c).isAdmin) throw Errors.forbidden('需要管理员权限')
    await next()
  }
  return [base, check]
}
