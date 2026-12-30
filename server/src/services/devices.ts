import { COLLECTIONS, type Database } from '../db.js'
import { Errors } from '../lib/errors.js'
import type { DeviceDoc } from '../types.js'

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
