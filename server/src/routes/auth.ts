import { Hono } from 'hono'
import { z } from 'zod'
import type { AppConfig } from '../config.js'
import type { Database } from '../db.js'
import { getClientIp } from '../lib/ip.js'
import { Errors } from '../lib/errors.js'
import { parseJson, UUID_RE } from '../lib/validate.js'
import { getAuth, requireSession } from '../middleware/auth.js'
import type { RateLimiter } from '../middleware/rate-limit.js'
import { verifyAdminPassword } from '../services/admin-password.js'
import {
  loginWithEmail,
  loginWithPassword,
  registerWithPassword,
  revokeSession,
  toPublicUser,
} from '../services/auth.js'
import { issueLoginCode, verifyLoginCode, type EmailSender } from '../services/email-code.js'

const emailSchema = z
  .string()
  .trim()
  .min(3, '邮箱格式不正确')
  .max(254, '邮箱过长')
  .transform((s) => s.toLowerCase())
  .refine((s) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s), '邮箱格式不正确')

const codeRequestSchema = z.object({ email: emailSchema })

const loginSchema = z.object({
  email: emailSchema,
  code: z
    .string()
    .trim()
    .regex(/^\d{6}$/, '验证码应为 6 位数字'),
  deviceId: z.string().trim().regex(UUID_RE, 'deviceId 格式不正确').optional(),
})

const passwordAuthSchema = z.object({
  email: emailSchema,
  password: z
    .string()
    .min(6, '密码至少 6 位')
    .max(128, '密码过长')
    .refine((s) => !/\s/.test(s), '密码不能包含空格'),
  deviceId: z.string().trim().regex(UUID_RE, 'deviceId 格式不正确').optional(),
})

const adminLoginSchema = z.object({
  email: emailSchema,
  password: z.string().min(1, '请输入管理密码').max(200, '管理密码过长'),
  deviceId: z.string().trim().regex(UUID_RE, 'deviceId 格式不正确').optional(),
})

export function authRoutes(deps: {
  db: Database
  config: AppConfig
  limiter: RateLimiter
  sender?: EmailSender
}) {
  const { db, config, limiter, sender } = deps
  const app = new Hono()

  app.post('/api/auth/code', async (c) => {
    if (!config.emailLoginEnabled) throw Errors.forbidden('邮箱验证码登录暂未开放')
    const body = await parseJson(c, codeRequestSchema)
    const ip = getClientIp(c, config.trustedIpHeader)
    const result = await issueLoginCode({
      db,
      config,
      limiter,
      sender,
      email: body.email,
      ip,
    })
    return c.json({ ok: true, ttlMin: config.loginCodeTtlMin, ...result })
  })

  app.post('/api/auth/login', async (c) => {
    if (!config.emailLoginEnabled) throw Errors.forbidden('邮箱验证码登录暂未开放')
    const body = await parseJson(c, loginSchema)
    const ip = getClientIp(c, config.trustedIpHeader)
    if (!limiter.hit(`login:ip:${ip}`, 30, 60_000))
      throw Errors.rateLimited('登录尝试过于频繁，请稍后再试')
    await verifyLoginCode({ db, config }, body.email, body.code)
    const { token, user } = await loginWithEmail(db, config, {
      email: body.email,
      deviceId: body.deviceId,
      ip,
      userAgent: c.req.header('user-agent')?.slice(0, 200),
    })
    const isAdmin = config.adminEmails.includes(user.email.toLowerCase())
    return c.json({ token, user: toPublicUser(user, isAdmin) })
  })

  // 邮箱 + 密码注册（不依赖邮件发送；邮箱验证码登录可由配置另行开启）
  app.post('/api/auth/register', async (c) => {
    const body = await parseJson(c, passwordAuthSchema)
    const ip = getClientIp(c, config.trustedIpHeader)
    if (!limiter.hit(`register:ip:${ip}`, 20, 15 * 60_000)) {
      throw Errors.rateLimited('注册尝试过于频繁，请稍后再试')
    }
    const { token, user } = await registerWithPassword(db, config, {
      email: body.email,
      password: body.password,
      deviceId: body.deviceId,
      ip,
      userAgent: c.req.header('user-agent')?.slice(0, 200),
    })
    const isAdmin = config.adminEmails.includes(user.email.toLowerCase())
    return c.json({ token, user: toPublicUser(user, isAdmin) }, 201)
  })

  // 邮箱 + 密码登录（不自动建号；没有密码的账号请先注册/验证码登录）
  app.post('/api/auth/password-login', async (c) => {
    const body = await parseJson(c, passwordAuthSchema)
    const ip = getClientIp(c, config.trustedIpHeader)
    if (!limiter.hit(`pw-login:ip:${ip}`, 30, 60_000)) {
      throw Errors.rateLimited('登录尝试过于频繁，请稍后再试')
    }
    const { token, user } = await loginWithPassword(db, config, {
      email: body.email,
      password: body.password,
      deviceId: body.deviceId,
      ip,
      userAgent: c.req.header('user-agent')?.slice(0, 200),
    })
    const isAdmin = config.adminEmails.includes(user.email.toLowerCase())
    return c.json({ token, user: toPublicUser(user, isAdmin) })
  })

  // 管理员密码登录：仅 ADMIN_EMAILS 白名单邮箱 + 数据库中的管理密码哈希可用
  app.post('/api/auth/admin-login', async (c) => {
    const body = await parseJson(c, adminLoginSchema)
    const ip = getClientIp(c, config.trustedIpHeader)
    if (!limiter.hit(`admin-login:ip:${ip}`, 10, 15 * 60_000)) {
      throw Errors.rateLimited('登录尝试过于频繁，请稍后再试')
    }
    const { configured, ok } = await verifyAdminPassword(db, body.password, config.adminPassword)
    if (!configured) throw Errors.forbidden('未启用管理密码登录')
    if (!ok || !config.adminEmails.includes(body.email)) {
      throw Errors.unauthorized('邮箱或管理密码不正确')
    }
    const { token, user } = await loginWithEmail(db, config, {
      email: body.email,
      deviceId: body.deviceId,
      ip,
      userAgent: c.req.header('user-agent')?.slice(0, 200),
    })
    return c.json({ token, user: toPublicUser(user, true) })
  })

  app.post('/api/auth/logout', requireSession(db, config), async (c) => {
    const auth = getAuth(c)
    await revokeSession(db, auth.sessionId)
    return c.json({ ok: true })
  })

  return app
}
