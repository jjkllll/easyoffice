import type { AppConfig } from '../config.js'
import { COLLECTIONS, type Database } from '../db.js'
import { hmacHex, randomFourDigitCode, randomSixDigitCode, safeEqualHex } from '../lib/crypto.js'
import { ApiError, Errors } from '../lib/errors.js'
import type { RateLimiter } from '../middleware/rate-limit.js'
import type { LoginCodeDoc } from '../types.js'
import { findUserByEmail } from './auth.js'

export type EmailPurpose = 'login' | 'password-reset'

export type EmailSender = (
  to: string,
  code: string,
  ttlMin: number,
  purpose?: EmailPurpose,
) => Promise<void>

export const consoleEmailSender: EmailSender = async (to, code, ttlMin, purpose = 'login') => {
  console.log(
    `[email-code] ${to} -> ${code}（${ttlMin} 分钟内有效${purpose === 'password-reset' ? '，密码找回' : ''}）`,
  )
}

export function loginCodeId(pepper: string, email: string): string {
  return hmacHex(pepper, `login-code:${email.toLowerCase()}`)
}

export function loginCodeHash(pepper: string, email: string, code: string): string {
  return hmacHex(pepper, `login-code-value:${email.toLowerCase()}:${code}`)
}

export function resetCodeId(pepper: string, email: string): string {
  return hmacHex(pepper, `reset-code:${email.toLowerCase()}`)
}

export function resetCodeHash(pepper: string, email: string, code: string): string {
  return hmacHex(pepper, `reset-code-value:${email.toLowerCase()}:${code}`)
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

type CodePurpose = 'login' | 'reset'

async function issueCode(
  deps: SendCodeDeps & { email: string; ip: string },
  purpose: CodePurpose,
): Promise<{ devCode?: string }> {
  const { db, config, limiter, ip } = deps
  const email = deps.email.trim().toLowerCase()
  const now = deps.now ?? new Date()
  const keyPrefix = purpose === 'reset' ? 'reset-code' : 'code'

  if (!limiter.hit(`${keyPrefix}:email:${email}`, 1, EMAIL_COOLDOWN_MS)) {
    throw Errors.rateLimited('验证码发送过于频繁，请 60 秒后再试')
  }
  if (!limiter.hit(`${keyPrefix}:ip:${ip}`, IP_LIMIT_PER_HOUR, 60 * 60_000)) {
    throw Errors.rateLimited('当前 IP 请求验证码过于频繁，请稍后再试')
  }

  // Password reset: only active existing accounts receive a mail; the caller
  // still returns the same generic response so unknown addresses cannot be probed.
  if (purpose === 'reset') {
    const user = await findUserByEmail(db, email)
    if (!user || user.status === 'disabled') return {}
  }

  const code = purpose === 'reset' ? randomFourDigitCode() : randomSixDigitCode()
  const id =
    purpose === 'reset'
      ? resetCodeId(config.tokenPepper, email)
      : loginCodeId(config.tokenPepper, email)
  const doc: LoginCodeDoc = {
    _id: id,
    email,
    codeHash:
      purpose === 'reset'
        ? resetCodeHash(config.tokenPepper, email, code)
        : loginCodeHash(config.tokenPepper, email, code),
    createdAt: now,
    expiresAt: new Date(now.getTime() + config.loginCodeTtlMin * 60_000),
    tries: 0,
    ip,
    purpose,
  }

  const existing = await db.get<LoginCodeDoc>(COLLECTIONS.loginCodes, id)
  if (existing) await db.update(COLLECTIONS.loginCodes, id, doc)
  else await db.insert(COLLECTIONS.loginCodes, doc)

  const sender = deps.sender ?? consoleEmailSender
  try {
    await sender(
      email,
      code,
      config.loginCodeTtlMin,
      purpose === 'reset' ? 'password-reset' : 'login',
    )
  } catch (err) {
    await db.remove(COLLECTIONS.loginCodes, id).catch(() => undefined)
    console.error('[email-code] send failed:', err)
    throw new ApiError(502, 'email_send_failed', '邮件发送失败，请稍后再试')
  }

  return config.exposeDevCode ? { devCode: code } : {}
}

export async function issueLoginCode(
  deps: SendCodeDeps & { email: string; ip: string },
): Promise<{ devCode?: string }> {
  return issueCode(deps, 'login')
}

export async function issuePasswordResetCode(
  deps: SendCodeDeps & { email: string; ip: string },
): Promise<{ devCode?: string }> {
  return issueCode(deps, 'reset')
}

async function verifyCode(
  deps: { db: Database; config: AppConfig; now?: Date },
  emailRaw: string,
  code: string,
  purpose: CodePurpose,
  consume = true,
): Promise<void> {
  const { db, config } = deps
  const email = emailRaw.trim().toLowerCase()
  const now = deps.now ?? new Date()
  const id =
    purpose === 'reset'
      ? resetCodeId(config.tokenPepper, email)
      : loginCodeId(config.tokenPepper, email)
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

  const expected =
    purpose === 'reset'
      ? resetCodeHash(config.tokenPepper, email, code.trim())
      : loginCodeHash(config.tokenPepper, email, code.trim())
  if (!safeEqualHex(expected, stored.codeHash)) {
    const tries = (stored.tries ?? 0) + 1
    if (tries >= MAX_TRIES) {
      await db.remove(COLLECTIONS.loginCodes, id)
    } else {
      await db.update(COLLECTIONS.loginCodes, id, { tries })
    }
    throw Errors.badRequest('invalid_code', '验证码不正确')
  }

  if (consume) await db.remove(COLLECTIONS.loginCodes, id)
}

export async function verifyLoginCode(
  deps: { db: Database; config: AppConfig; now?: Date },
  emailRaw: string,
  code: string,
): Promise<void> {
  return verifyCode(deps, emailRaw, code, 'login')
}

export async function verifyPasswordResetCode(
  deps: { db: Database; config: AppConfig; now?: Date },
  emailRaw: string,
  code: string,
  consume = true,
): Promise<void> {
  return verifyCode(deps, emailRaw, code, 'reset', consume)
}

/** Drop any outstanding login/reset codes for an address (e.g. after a password reset). */
export async function clearEmailCodes(
  deps: { db: Database; config: AppConfig },
  emailRaw: string,
): Promise<void> {
  const email = emailRaw.trim().toLowerCase()
  const ids = [
    loginCodeId(deps.config.tokenPepper, email),
    resetCodeId(deps.config.tokenPepper, email),
  ]
  for (const id of ids) await deps.db.remove(COLLECTIONS.loginCodes, id)
}
