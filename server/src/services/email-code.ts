import type { AppConfig } from '../config.js'
import { COLLECTIONS, type Database } from '../db.js'
import { hmacHex, randomSixDigitCode, safeEqualHex } from '../lib/crypto.js'
import { Errors } from '../lib/errors.js'
import type { RateLimiter } from '../middleware/rate-limit.js'
import type { LoginCodeDoc } from '../types.js'

export type EmailSender = (to: string, code: string, ttlMin: number) => Promise<void>

export const consoleEmailSender: EmailSender = async (to, code, ttlMin) => {
  console.log(`[email-code] ${to} -> ${code}（${ttlMin} 分钟内有效）`)
}

export function loginCodeId(pepper: string, email: string): string {
  return hmacHex(pepper, `login-code:${email.toLowerCase()}`)
}

export function loginCodeHash(pepper: string, email: string, code: string): string {
  return hmacHex(pepper, `login-code-value:${email.toLowerCase()}:${code}`)
}

const EMAIL_COOLDOWN_MS = 60_000
const IP_LIMIT_PER_HOUR = 10
const MAX_TRIES = 5

export type SendCodeDeps = {
  db: Database
  config: AppConfig
  limiter: RateLimiter
  sender?: EmailSender
  now?: Date
}

export async function issueLoginCode(
  deps: SendCodeDeps & { email: string; ip: string },
): Promise<{ devCode?: string }> {
  const { db, config, limiter, ip } = deps
  const email = deps.email.trim().toLowerCase()
  const now = deps.now ?? new Date()

  if (!limiter.hit(`code:email:${email}`, 1, EMAIL_COOLDOWN_MS)) {
    throw Errors.rateLimited('验证码发送过于频繁，请 60 秒后再试')
  }
  if (!limiter.hit(`code:ip:${ip}`, IP_LIMIT_PER_HOUR, 60 * 60_000)) {
    throw Errors.rateLimited('当前 IP 请求验证码过于频繁，请稍后再试')
  }

  const code = randomSixDigitCode()
  const id = loginCodeId(config.tokenPepper, email)
  const doc: LoginCodeDoc = {
    _id: id,
    email,
    codeHash: loginCodeHash(config.tokenPepper, email, code),
    createdAt: now,
    expiresAt: new Date(now.getTime() + config.loginCodeTtlMin * 60_000),
    tries: 0,
    ip,
  }

  const existing = await db.get<LoginCodeDoc>(COLLECTIONS.loginCodes, id)
  if (existing) await db.update(COLLECTIONS.loginCodes, id, doc)
  else await db.insert(COLLECTIONS.loginCodes, doc)

  const sender = deps.sender ?? consoleEmailSender
  await sender(email, code, config.loginCodeTtlMin)

  return config.exposeDevCode ? { devCode: code } : {}
}

export async function verifyLoginCode(
  deps: { db: Database; config: AppConfig; now?: Date },
  emailRaw: string,
  code: string,
): Promise<void> {
  const { db, config } = deps
  const email = emailRaw.trim().toLowerCase()
  const now = deps.now ?? new Date()
  const id = loginCodeId(config.tokenPepper, email)
  const stored = await db.get<LoginCodeDoc>(COLLECTIONS.loginCodes, id)

  if (!stored) throw Errors.badRequest('invalid_code', '验证码无效或已过期')
  if (new Date(stored.expiresAt).getTime() <= now.getTime()) {
    await db.remove(COLLECTIONS.loginCodes, id)
    throw Errors.badRequest('invalid_code', '验证码无效或已过期')
  }
  if ((stored.tries ?? 0) >= MAX_TRIES) {
    await db.remove(COLLECTIONS.loginCodes, id)
    throw Errors.badRequest('too_many_attempts', '验证码错误次数过多，请重新获取')
  }

  const expected = loginCodeHash(config.tokenPepper, email, code.trim())
  if (!safeEqualHex(expected, stored.codeHash)) {
    const tries = (stored.tries ?? 0) + 1
    if (tries >= MAX_TRIES) {
      await db.remove(COLLECTIONS.loginCodes, id)
    } else {
      await db.update(COLLECTIONS.loginCodes, id, { tries })
    }
    throw Errors.badRequest('invalid_code', '验证码不正确')
  }

  await db.remove(COLLECTIONS.loginCodes, id)
}
