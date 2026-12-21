import { COLLECTIONS, type Database, type Where } from '../db.js'
import type { DeviceDoc, SessionDoc, UserDoc, UserStatus } from '../types.js'

export function isSessionActive(session: SessionDoc, now = new Date()): boolean {
  // 登录态永不过期：只有主动退出/管理员删除会话或账号被禁用才失效
  void now
  return !session.revokedAt
}

export function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

export type AdminUserRow = {
  userId: string
  seq?: number
  email: string
  status: UserStatus
  createdAt: Date
  lastLoginAt: Date
  registerIp?: string
  lastLoginIp?: string
  loginCount: number
  usageCount: number
  usageSec: number
  disabledAt?: Date
  isAdmin: boolean
  deviceCount: number
  launches: number
  activeSec: number
  lastSeenAt: Date | null
  activeSessions: number
}

export type AdminSessionRow = {
  id: string
  userId: string
  email: string | null
  deviceId?: string
  createdAt: Date
  expiresAt?: Date
  lastSeenAt?: Date
  ip: string
  userAgent?: string
  active: boolean
}

function maxDate(a: Date | null, b: Date | null): Date | null {
  if (!a) return b
  if (!b) return a
  return new Date(a).getTime() >= new Date(b).getTime() ? a : b
}

export async function listAdminUsers(
  db: Database,
  opts: {
    adminEmails: string[]
    q?: string
    status?: UserStatus
    page: number
    limit: number
    now?: Date
  },
): Promise<{ total: number; page: number; limit: number; items: AdminUserRow[] }> {
  const now = opts.now ?? new Date()
  const where: Where = {}
  if (opts.status) where.status = opts.status
  if (opts.q?.trim()) where.email = { $regex: escapeRegex(opts.q.trim().toLowerCase()) }

  const skip = Math.max(0, (opts.page - 1) * opts.limit)
  const { items: users, total } = await db.queryPage<UserDoc>(COLLECTIONS.users, {
    where,
    orderBy: [{ field: 'createdAt', direction: 'desc' }],
    skip,
    limit: opts.limit,
  })
  const ids = users.map((u) => u._id)

  const deviceStats = new Map<
    string,
    { count: number; launches: number; activeSec: number; lastSeenAt: Date | null }
  >()
  const activeSessionCount = new Map<string, number>()

  if (ids.length > 0) {
    const devices = await db.query<DeviceDoc>(COLLECTIONS.devices, {
      where: { userId: { $in: ids } },
      limit: 1000,
    })
    for (const d of devices) {
      if (!d.userId) continue
      const cur = deviceStats.get(d.userId) ?? {
        count: 0,
        launches: 0,
        activeSec: 0,
        lastSeenAt: null,
      }
      cur.count += 1
      cur.launches += Number(d.launches ?? 0)
      cur.activeSec += Number(d.activeSec ?? 0)
      cur.lastSeenAt = maxDate(cur.lastSeenAt, d.lastSeenAt ? new Date(d.lastSeenAt) : null)
      deviceStats.set(d.userId, cur)
    }

    const sessions = await db.query<SessionDoc>(COLLECTIONS.sessions, {
      where: { userId: { $in: ids }, revokedAt: { $exists: false } },
      limit: 1000,
    })
    for (const s of sessions) {
      activeSessionCount.set(s.userId, (activeSessionCount.get(s.userId) ?? 0) + 1)
    }
  }

  const adminSet = new Set(opts.adminEmails.map((e) => e.toLowerCase()))
  const items: AdminUserRow[] = users.map((u) => {
    const stats = deviceStats.get(u._id) ?? {
      count: 0,
      launches: 0,
      activeSec: 0,
      lastSeenAt: null,
    }
    return {
      userId: u._id,
      ...(u.seq !== undefined ? { seq: u.seq } : {}),
      email: u.email,
      status: u.status,
      createdAt: new Date(u.createdAt),
      lastLoginAt: new Date(u.lastLoginAt),
      ...(u.registerIp ? { registerIp: u.registerIp } : {}),
      lastLoginIp: u.lastLoginIp,
      loginCount: Number(u.loginCount ?? 0),
      usageCount: Number(u.usageCount ?? 0),
      usageSec: Number(u.usageSec ?? 0),
      disabledAt: u.disabledAt ? new Date(u.disabledAt) : undefined,
      isAdmin: adminSet.has(u.email.toLowerCase()),
      deviceCount: stats.count,
      launches: stats.launches,
      activeSec: stats.activeSec,
      lastSeenAt: stats.lastSeenAt,
      activeSessions: activeSessionCount.get(u._id) ?? 0,
    }
  })

  return { total, page: opts.page, limit: opts.limit, items }
}

export async function getAdminUserDetail(
  db: Database,
  userId: string,
  adminEmails: string[],
  now = new Date(),
): Promise<(AdminUserRow & { devices: DeviceDoc[]; sessions: AdminSessionRow[] }) | null> {
  const user = await db.get<UserDoc>(COLLECTIONS.users, userId)
  if (!user) return null

  const devices = await db.query<DeviceDoc>(COLLECTIONS.devices, {
    where: { userId },
    orderBy: [{ field: 'lastSeenAt', direction: 'desc' }],
    limit: 1000,
  })
  const sessions = (
    await db.query<SessionDoc>(COLLECTIONS.sessions, {
      where: { userId },
      orderBy: [{ field: 'createdAt', direction: 'desc' }],
      limit: 200,
    })
  ).map((s) => ({
    id: s._id,
    userId: s.userId,
    email: user.email,
    deviceId: s.deviceId,
    createdAt: new Date(s.createdAt),
    ...(s.expiresAt ? { expiresAt: new Date(s.expiresAt) } : {}),
    lastSeenAt: s.lastSeenAt ? new Date(s.lastSeenAt) : undefined,
    ip: s.ip,
    userAgent: s.userAgent,
    active: isSessionActive(s, now),
  }))

  let launches = 0
  let activeSec = 0
  let lastSeenAt: Date | null = null
  for (const d of devices) {
    launches += Number(d.launches ?? 0)
    activeSec += Number(d.activeSec ?? 0)
    lastSeenAt = maxDate(lastSeenAt, d.lastSeenAt ? new Date(d.lastSeenAt) : null)
  }

  const adminSet = new Set(adminEmails.map((e) => e.toLowerCase()))
  return {
    userId: user._id,
    ...(user.seq !== undefined ? { seq: user.seq } : {}),
    email: user.email,
    status: user.status,
    createdAt: new Date(user.createdAt),
    lastLoginAt: new Date(user.lastLoginAt),
    ...(user.registerIp ? { registerIp: user.registerIp } : {}),
    lastLoginIp: user.lastLoginIp,
    loginCount: Number(user.loginCount ?? 0),
    usageCount: Number(user.usageCount ?? 0),
    usageSec: Number(user.usageSec ?? 0),
    disabledAt: user.disabledAt ? new Date(user.disabledAt) : undefined,
    isAdmin: adminSet.has(user.email.toLowerCase()),
    deviceCount: devices.length,
    launches,
    activeSec,
    lastSeenAt,
    activeSessions: sessions.filter((s) => s.active).length,
    devices,
    sessions,
  }
}

export async function getOverview(db: Database, now = new Date()) {
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate())

  const [
    usersTotal = 0,
    usersActive = 0,
    usersToday = 0,
    usersActiveToday = 0,
    sessionsActive = 0,
    devicesTotal = 0,
    devicesRegistered = 0,
    devicesUnregistered = 0,
    devicesActiveToday = 0,
    launchesTotal = 0,
    deviceActiveSecTotal = 0,
    ipBucketTotal = 0,
    ipHitsTotal = 0,
    ipActiveSecTotal = 0,
  ] = await db.metrics([
    { kind: 'count', collection: COLLECTIONS.users },
    { kind: 'count', collection: COLLECTIONS.users, where: { status: 'active' } },
    { kind: 'count', collection: COLLECTIONS.users, where: { createdAt: { $gte: todayStart } } },
    { kind: 'count', collection: COLLECTIONS.users, where: { lastLoginAt: { $gte: todayStart } } },
    {
      kind: 'count',
      collection: COLLECTIONS.sessions,
      where: { revokedAt: { $exists: false } },
    },
    { kind: 'count', collection: COLLECTIONS.devices },
    { kind: 'count', collection: COLLECTIONS.devices, where: { userId: { $exists: true } } },
    { kind: 'count', collection: COLLECTIONS.devices, where: { userId: { $exists: false } } },
    { kind: 'count', collection: COLLECTIONS.devices, where: { lastSeenAt: { $gte: todayStart } } },
    { kind: 'sum', collection: COLLECTIONS.devices, field: 'launches' },
    { kind: 'sum', collection: COLLECTIONS.devices, field: 'activeSec' },
    { kind: 'count', collection: COLLECTIONS.ipBuckets },
    { kind: 'sum', collection: COLLECTIONS.ipBuckets, field: 'hits' },
    { kind: 'sum', collection: COLLECTIONS.ipBuckets, field: 'activeSec' },
  ])

  return {
    generatedAt: now,
    users: {
      total: usersTotal,
      active: usersActive,
      disabled: Math.max(0, usersTotal - usersActive),
      today: usersToday,
      activeToday: usersActiveToday,
    },
    sessions: { active: sessionsActive },
    devices: {
      total: devicesTotal,
      registered: devicesRegistered,
      unregistered: devicesUnregistered,
      activeToday: devicesActiveToday,
      launchesTotal,
      activeSecTotal: deviceActiveSecTotal,
    },
    ipBuckets: {
      total: ipBucketTotal,
      hitsTotal: ipHitsTotal,
      activeSecTotal: ipActiveSecTotal,
    },
  }
}
