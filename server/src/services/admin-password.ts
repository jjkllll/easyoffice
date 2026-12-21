import { COLLECTIONS, type Database } from '../db.js'
import { hashPassword, verifyPassword } from '../lib/crypto.js'
import type { SettingDoc } from '../types.js'

export const ADMIN_PASSWORD_ID = 'admin_password'

/**
 * 校验管理员密码：以数据库 settings 集合中的 scrypt 哈希为准。
 * 若库中尚无记录且提供了 ADMIN_PASSWORD 环境变量，则将其哈希后写入数据库完成首次引导。
 */
export async function verifyAdminPassword(
  db: Database,
  password: string,
  bootstrapPassword?: string,
): Promise<{ configured: boolean; ok: boolean }> {
  const stored = await db.get<SettingDoc>(COLLECTIONS.settings, ADMIN_PASSWORD_ID)
  let hash = stored?.passwordHash
  if (!hash) {
    if (!bootstrapPassword) return { configured: false, ok: false }
    hash = await hashPassword(bootstrapPassword)
    await db.upsert(COLLECTIONS.settings, {
      _id: ADMIN_PASSWORD_ID,
      passwordHash: hash,
      updatedAt: new Date(),
    })
  }
  return { configured: true, ok: await verifyPassword(password, hash) }
}
