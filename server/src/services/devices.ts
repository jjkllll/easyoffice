import type { AppConfig } from '../config.js'
import { COLLECTIONS, type Database } from '../db.js'
import { sha256Hex } from '../lib/crypto.js'
import { Errors } from '../lib/errors.js'
import type { RateLimiter } from '../middleware/rate-limit.js'
import type { DeviceDoc, IpBucketDoc } from '../types.js'

export type HeartbeatInput = {
  deviceId?: string
  appVersion?: string
  platform?: string
  arch?: string
  osVersion?: string
  coldStart?: boolean
}

export async function handleHeartbeat(deps: {
  db: Database
  config: AppConfig
  limiter: RateLimiter
  input: HeartbeatInput
  ip: string
  now?: Date
  /** 请求带了有效登录态时传入：心跳自动归属该用户（不强迫登录时为空） */
  authUserId?: string
}): Promise<{ serverTime: string; heartbeatIntervalSec: number }> {
  const { db, config, limiter, input, ip } = deps
  const now = deps.now ?? new Date()

  if (input.deviceId) {
    if (!limiter.hit(`hb:device:${input.deviceId}`, 12, 60_000)) throw Errors.rateLimited()
    if (!limiter.hit(`hb:ip:${ip}`, 60, 60_000)) throw Errors.rateLimited()

    const doc: DeviceDoc = {
      _id: input.deviceId,
      firstSeenAt: now,
      lastSeenAt: now,
      launches: input.coldStart === false ? 0 : 1,
      heartbeats: 1,
      activeSec: 0,
      lastIp: ip,
    }
    const set: Record<string, unknown> = { lastSeenAt: now, lastIp: ip }
    if (input.appVersion) {
      doc.lastVersion = input.appVersion
      set.lastVersion = input.appVersion
    }
    if (input.platform) {
      doc.platform = input.platform
      set.platform = input.platform
    }
    if (input.arch) {
      doc.arch = input.arch
      set.arch = input.arch
    }
    if (input.osVersion) {
      doc.osVersion = input.osVersion
      set.osVersion = input.osVersion
    }
    const inc: Record<string, number> = { heartbeats: 1 }
    if (input.coldStart) inc.launches = 1
    // 单条 INSERT ... ON CONFLICT DO UPDATE：心跳仅一次数据库往返
    await db.upsert(COLLECTIONS.devices, doc, {
      set,
      inc,
      addElapsedSec: {
        target: 'activeSec',
        fromField: 'lastSeenAt',
        now,
        maxSec: config.heartbeatMaxGapSec,
      },
    })
    if (deps.authUserId) {
      // 只认领尚未绑定的设备：已绑定其他账号的设备不被改写
      await db.updateWhere(
        COLLECTIONS.devices,
        { _id: input.deviceId, userId: { $exists: false } },
        { userId: deps.authUserId, boundAt: now },
      )
      await db.increment(COLLECTIONS.users, deps.authUserId, {
        usageCount: input.coldStart === false ? 0 : 1,
        usageSec: input.coldStart === false ? config.heartbeatIntervalSec : 0,
      })
    }
  } else {
    // 无 deviceId 的老客户端：按 IP 哈希兜底记录，单次请求计一次命中并按间隔估算时长
    if (!limiter.hit(`hb:ip-bucket:${ip}`, 30, 60_000)) throw Errors.rateLimited()

    const id = sha256Hex(ip)
    const doc: IpBucketDoc = {
      _id: id,
      firstSeenAt: now,
      lastSeenAt: now,
      hits: 1,
      activeSec: 0,
    }
    await db.upsert(COLLECTIONS.ipBuckets, doc, {
      set: { lastSeenAt: now },
      inc: { hits: 1 },
      addElapsedSec: {
        target: 'activeSec',
        fromField: 'lastSeenAt',
        now,
        maxSec: config.heartbeatMaxGapSec,
      },
    })
    if (deps.authUserId) {
      await db.increment(COLLECTIONS.users, deps.authUserId, {
        usageCount: input.coldStart === false ? 0 : 1,
        usageSec: input.coldStart === false ? config.heartbeatIntervalSec : 0,
      })
    }
  }

  return {
    serverTime: now.toISOString(),
    heartbeatIntervalSec: config.heartbeatIntervalSec,
  }
}

export async function bindDevice(
  db: Database,
  userId: string,
  deviceId: string,
  now = new Date(),
): Promise<DeviceDoc> {
  const existing = await db.get<DeviceDoc>(COLLECTIONS.devices, deviceId)
  if (existing?.userId && existing.userId !== userId) {
    throw Errors.conflict('device_bound_to_other', '该设备已绑定其他账号')
  }
  if (!existing) {
    const doc: DeviceDoc = {
      _id: deviceId,
      userId,
      firstSeenAt: now,
      lastSeenAt: now,
      launches: 0,
      heartbeats: 0,
      activeSec: 0,
      boundAt: now,
    }
    await db.upsert(COLLECTIONS.devices, doc)
    return doc
  }
  const boundAt = existing.boundAt ?? now
  await db.upsert(
    COLLECTIONS.devices,
    { ...existing, userId, boundAt },
    { set: { userId, boundAt } },
  )
  return { ...existing, userId, boundAt }
}
