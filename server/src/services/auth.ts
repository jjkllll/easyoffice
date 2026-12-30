import type { AppConfig } from '../config.js'
import { COLLECTIONS, type Database } from '../db.js'
import { hashPassword, hmacHex, randomToken, sha256Hex, verifyPassword } from '../lib/crypto.js'
import { Errors } from '../lib/errors.js'
import type { PublicUser, SessionDoc, UserDoc } from '../types.js'
import { bindDevice } from './devices.js'

/** userId 由邮箱 HMAC 派生：同一邮箱只会对应一个 userId，避免并发首登产生重复用户。 */
export function deriveUserId(pepper: string, email: string): string {
  return `u_${hmacHex(pepper, `user:${email.toLowerCase()}`).slice(0, 24)}`
}

export async function findUserByEmail(db: Database, email: string): Promise<UserDoc | null> {
  const normalized = email.trim().toLowerCase()
  const found = await db.query<UserDoc>(COLLECTIONS.users, {
    where: { email: normalized },
    limit: 1,
  })
  return found[0] ?? null
}

/**
 * 邮箱 + 密码注册：同一邮箱首次注册创建用户并写入密码哈希；
 * 若该邮箱已存在但没有密码（例如历史验证码登录创建的账号），则为其设置密码后登录。
 */
export async function registerWithPassword(
  db: Database,
  config: AppConfig,
  input: {
    email: string
    password: string
    deviceId?: string
    ip: string
    userAgent?: string
    now?: Date
  },
): Promise<{ token: string; user: UserDoc; session: SessionDoc }> {
  const now = input.now ?? new Date()
  const email = input.email.trim().toLowerCase()
  const existing = await findUserByEmail(db, email)
  if (existing) {
    if (existing.passwordHash) {
      throw Errors.conflict('email_registered', '该邮箱已注册，请直接登录')
    }
    if (existing.status === 'disabled') throw Errors.forbidden('该账号已被禁用，请联系管理员')
    const passwordHash = await hashPassword(input.password)
    await db.update(COLLECTIONS.users, existing._id, { passwordHash })
    const logged = await recordLogin(db, { ...existing, passwordHash }, input.ip, now)
    const { token, session } = await createSession(db, config, {
      userId: logged._id,
      deviceId: input.deviceId,
      ip: input.ip,
      userAgent: input.userAgent,
      now,
    })
    if (input.deviceId) {
      try {
        await bindDevice(db, logged._id, input.deviceId, now)
      } catch {
        // 设备归属冲突不影响注册登录
      }
    }
    return { token, user: logged, session }
  }
  const userId = deriveUserId(config.tokenPepper, email)
  const passwordHash = await hashPassword(input.password)
  const user: UserDoc = {
    _id: userId,
    seq: await db.nextSequence('users'),
    email,
    status: 'active',
    createdAt: now,
    lastLoginAt: now,
    lastLoginIp: input.ip,
    registerIp: input.ip,
    loginCount: 1,
    usageCount: 0,
    usageSec: 0,
    passwordHash,
  }
  try {
    await db.insert(COLLECTIONS.users, user)
  } catch (err) {
    // 并发注册：让后到的请求按“已注册”处理
    const again = await findUserByEmail(db, email)
    if (again) throw Errors.conflict('email_registered', '该邮箱已注册，请直接登录')
    throw err
  }
  const { token, session } = await createSession(db, config, {
    userId: user._id,
    deviceId: input.deviceId,
    ip: input.ip,
    userAgent: input.userAgent,
    now,
  })
  if (input.deviceId) {
    try {
      await bindDevice(db, user._id, input.deviceId, now)
    } catch {
      // 设备归属冲突不影响注册
    }
  }
  return { token, user, session }
}

/** 邮箱 + 密码登录（只对已设置密码的账号有效；不自动创建账号）。 */
export async function loginWithPassword(
  db: Database,
  config: AppConfig,
  input: {
    email: string
    password: string
    deviceId?: string
    ip: string
    userAgent?: string
    now?: Date
  },
): Promise<{ token: string; user: UserDoc; session: SessionDoc }> {
  const now = input.now ?? new Date()
  const email = input.email.trim().toLowerCase()
  const existing = await findUserByEmail(db, email)
  if (!existing || !existing.passwordHash) {
    throw Errors.unauthorized('邮箱或密码不正确')
  }
  if (existing.status === 'disabled') {
    throw Errors.forbidden('该账号已被禁用，请联系管理员')
  }
  const ok = await verifyPassword(input.password, existing.passwordHash)
  if (!ok) throw Errors.unauthorized('邮箱或密码不正确')
  const user = await recordLogin(db, existing, input.ip, now)
  const { token, session } = await createSession(db, config, {
    userId: user._id,
    deviceId: input.deviceId,
    ip: input.ip,
    userAgent: input.userAgent,
    now,
  })
  if (input.deviceId) {
    try {
      await bindDevice(db, user._id, input.deviceId, now)
    } catch {
      // 设备归属冲突不影响登录
    }
  }
  return { token, user, session }
}

export async function getOrCreateUser(
  db: Database,
  config: AppConfig,
  emailRaw: string,
  now = new Date(),
  ip?: string,
): Promise<{ user: UserDoc; created: boolean }> {
  const email = emailRaw.trim().toLowerCase()
  const userId = deriveUserId(config.tokenPepper, email)
  const existing = await db.get<UserDoc>(COLLECTIONS.users, userId)
  if (existing) return { user: existing, created: false }

  const user: UserDoc = {
    _id: userId,
    seq: await db.nextSequence('users'),
    email,
    status: 'active',
    createdAt: now,
    lastLoginAt: now,
    loginCount: 1,
    usageCount: 0,
    usageSec: 0,
  }
  if (ip) {
    user.lastLoginIp = ip
    user.registerIp = ip
  }
  try {
    await db.insert(COLLECTIONS.users, user)
    return { user, created: true }
  } catch (err) {
    const again = await db.get<UserDoc>(COLLECTIONS.users, userId)
    if (again) return { user: again, created: false }
    throw err
  }
}

export async function createSession(
  db: Database,
  config: AppConfig,
  input: { userId: string; deviceId?: string; ip: string; userAgent?: string; now?: Date },
): Promise<{ token: string; session: SessionDoc }> {
  const now = input.now ?? new Date()
  const token = randomToken(32)
  const session: SessionDoc = {
    _id: sha256Hex(token),
    userId: input.userId,
    createdAt: now,
    ip: input.ip,
  }
  if (input.deviceId) session.deviceId = input.deviceId
  if (input.userAgent) session.userAgent = input.userAgent
  await db.insert(COLLECTIONS.sessions, session)
  return { token, session }
}

export async function recordLogin(
  db: Database,
  user: UserDoc,
  ip: string,
  now = new Date(),
): Promise<UserDoc> {
  const updated: UserDoc = {
    ...user,
    lastLoginAt: now,
    lastLoginIp: ip,
    loginCount: (user.loginCount ?? 0) + 1,
  }
  await db.update(COLLECTIONS.users, user._id, {
    lastLoginAt: now,
    lastLoginIp: ip,
    loginCount: updated.loginCount,
  })
  return updated
}

export async function loginWithEmail(
  db: Database,
  config: AppConfig,
  input: { email: string; deviceId?: string; ip: string; userAgent?: string; now?: Date },
): Promise<{ token: string; user: UserDoc; session: SessionDoc }> {
  const now = input.now ?? new Date()
  const { user: found, created } = await getOrCreateUser(db, config, input.email, now, input.ip)
  if (found.status === 'disabled') {
    throw Errors.forbidden('该账号已被禁用，请联系管理员')
  }
  // 新用户创建时已写入首次登录信息，避免额外一次 update
  const user = created ? found : await recordLogin(db, found, input.ip, now)
  const { token, session } = await createSession(db, config, {
    userId: user._id,
    deviceId: input.deviceId,
    ip: input.ip,
    userAgent: input.userAgent,
    now,
  })
  // 登录时带 deviceId：自动把设备归到该用户名下（之前匿名的设备记录随之归属该用户）
  if (input.deviceId) {
    try {
      await bindDevice(db, user._id, input.deviceId, now)
    } catch {
      // 设备已绑定其他账号等冲突时不影响登录本身
    }
  }
  return { token, user, session }
}

export async function revokeSession(db: Database, sessionId: string): Promise<void> {
  await db.remove(COLLECTIONS.sessions, sessionId)
}

/**
 * 通过邮箱验证码重置密码：更新 passwordHash，撤销该用户所有旧会话，并创建本次新会话。
 * 调用方需先验证验证码；这里再次确认账号存在且可登录。
 */
export async function resetPasswordWithCode(
  db: Database,
  config: AppConfig,
  input: {
    email: string
    password: string
    deviceId?: string
    ip: string
    userAgent?: string
    now?: Date
  },
): Promise<{ token: string; user: UserDoc; session: SessionDoc }> {
  const now = input.now ?? new Date()
  const email = input.email.trim().toLowerCase()
  const existing = await findUserByEmail(db, email)
  if (!existing || existing.status === 'disabled') {
    throw Errors.badRequest('invalid_code', '验证码无效或已过期')
  }
  const passwordHash = await hashPassword(input.password)
  await db.update(COLLECTIONS.users, existing._id, {
    passwordHash,
    passwordChangedAt: now,
  })
  await db.removeWhere(COLLECTIONS.sessions, { userId: existing._id })
  const user = await recordLogin(
    db,
    { ...existing, passwordHash, passwordChangedAt: now },
    input.ip,
    now,
  )
  const { token, session } = await createSession(db, config, {
    userId: user._id,
    deviceId: input.deviceId,
    ip: input.ip,
    userAgent: input.userAgent,
    now,
  })
  if (input.deviceId) {
    try {
      await bindDevice(db, user._id, input.deviceId, now)
    } catch {
      // 设备绑定冲突不影响密码重置成功后的登录
    }
  }
  return { token, user, session }
}

export function toPublicUser(user: UserDoc, isAdmin = false): PublicUser {
  return {
    userId: user._id,
    ...(user.seq !== undefined ? { seq: user.seq } : {}),
    email: user.email,
    status: user.status,
    createdAt: user.createdAt,
    lastLoginAt: user.lastLoginAt,
    ...(user.registerIp ? { registerIp: user.registerIp } : {}),
    loginCount: user.loginCount ?? 0,
    usageCount: Number(user.usageCount ?? 0),
    usageSec: Number(user.usageSec ?? 0),
    isAdmin,
  }
}

/**
 * 给历史用户回填顺序号 seq / 注册 IP（幂等；服务启动时执行一次，失败不影响主流程）。
 * 老数据里首次登录 IP 已经被后续 lastLoginIp 覆盖过，只能用当前 lastLoginIp 兜底。
 */
export async function backfillUserSeq(db: Database): Promise<void> {
  for (let guard = 0; guard < 100; guard++) {
    let users = await db.query<UserDoc>(COLLECTIONS.users, {
      where: { seq: { $exists: false } },
      orderBy: [{ field: 'createdAt', direction: 'asc' }],
      limit: 1000,
    })
    if (users.length === 0) {
      // 历史错误值（seq <= 0）也一并修正
      users = await db.query<UserDoc>(COLLECTIONS.users, {
        where: { seq: { $lte: 0 } },
        orderBy: [{ field: 'createdAt', direction: 'asc' }],
        limit: 1000,
      })
    }
    if (users.length === 0) return
    for (const user of users) {
      const seq = await db.nextSequence('users')
      const patch: Record<string, unknown> = { seq }
      if (!user.registerIp && user.lastLoginIp) patch.registerIp = user.lastLoginIp
      await db.update(COLLECTIONS.users, user._id, patch)
    }
  }
}
