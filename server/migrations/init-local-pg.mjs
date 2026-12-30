// 幂等创建本机 PostgreSQL 表与索引；表结构与 CloudBase PostgreSQL 驱动完全一致。
// 用法：在 server/ 下配置 DATABASE_URL 后执行 `node migrations/init-local-pg.mjs`
import pg from 'pg'

const connectionString = process.env.DATABASE_URL?.trim()
if (!connectionString) {
  console.error('缺少 DATABASE_URL')
  process.exit(1)
}

const TABLE_PREFIX = 'eo_'
const TABLES = {
  users: [{ name: 'email_unique', expr: "(data->>'email')", unique: true }],
  devices: [
    { name: 'userId', expr: "(data->>'userId')" },
    { name: 'lastIp', expr: "(data->>'lastIp')" },
    { name: 'lastSeenAt', expr: "(data->>'lastSeenAt')" },
  ],
  ip_buckets: [{ name: 'lastSeenAt', expr: "(data->>'lastSeenAt')" }],
  login_codes: [{ name: 'expiresAt', expr: "(data->>'expiresAt')" }],
  sessions: [
    { name: 'userId', expr: "(data->>'userId')" },
    { name: 'expiresAt', expr: "(data->>'expiresAt')" },
  ],
  settings: [],
  api_keys: [{ name: 'userId', expr: "(data->>'userId')" }],
  accounts: [],
  orders: [
    { name: 'userId_createdAt', expr: "(data->>'userId'), (data->>'createdAt')" },
    { name: 'status', expr: "(data->>'status')" },
    { name: 'transactionId_unique', expr: "(data->>'transactionId')", unique: true },
  ],
  adjustments: [
    { name: 'accountId_createdAt', expr: "(data->>'accountId'), (data->>'createdAt')" },
  ],
  ledger: [
    {
      name: 'ref_kind_unique',
      expr: "(data->>'refType'), (data->>'refId'), (data->>'kind')",
      unique: true,
    },
    { name: 'accountId_ts', expr: "(data->>'accountId'), (data->>'ts')" },
  ],
  model_calls: [
    { name: 'ts', expr: "(data->>'ts')" },
    { name: 'userId_ts', expr: "(data->>'userId'), (data->>'ts')" },
    { name: 'deviceId_ts', expr: "(data->>'deviceId'), (data->>'ts')" },
    { name: 'status', expr: "(data->>'status')" },
    {
      name: 'billingStatus_holdExpiresAt',
      expr: "(data->>'billingStatus'), (data->>'holdExpiresAt')",
    },
  ],
  image_jobs: [
    { name: 'userId', expr: "(data->>'userId')" },
    { name: 'createdAt', expr: "(data->>'createdAt')" },
    { name: 'status', expr: "(data->>'status')" },
  ],
  prices: [{ name: 'active', expr: "(data->>'active')" }],
  quota_daily: [],
  files: [
    { name: 'userId', expr: "(data->>'userId')" },
    { name: 'createdAt', expr: "(data->>'createdAt')" },
  ],
  groups: [],
  contacts: [{ name: 'userId', expr: "(data->>'userId')" }],
  contact_requests: [{ name: 'toUserId', expr: "(data->>'toUserId')" }],
  llm_shares: [{ name: 'ownerId', expr: "(data->>'ownerId')" }],
  feedback: [
    { name: 'createdAt', expr: "(data->>'createdAt')" },
    { name: 'status', expr: "(data->>'status')" },
    { name: 'deviceId', expr: "(data->>'deviceId')" },
  ],
}

const client = new pg.Client({ connectionString })
await client.connect()
try {
  await client.query('SELECT 1')
  for (const [name, indexes] of Object.entries(TABLES)) {
    const table = `${TABLE_PREFIX}${name}`
    await client.query(
      `CREATE TABLE IF NOT EXISTS ${table} (id TEXT PRIMARY KEY, data JSONB NOT NULL DEFAULT '{}'::jsonb)`,
    )
    console.log(`[ok] table ${table}`)
    for (const idx of indexes) {
      const where = idx.unique
        ? ` WHERE ${idx.expr.split(',')[0]} IS NOT NULL AND ${idx.expr.split(',')[0]} <> ''`
        : ''
      const idxName = `${table}_${idx.name}_idx`
      await client.query(
        `CREATE ${idx.unique ? 'UNIQUE ' : ''}INDEX IF NOT EXISTS ${idxName} ON ${table} (${idx.expr})${where}`,
      )
      console.log(`[ok] index ${idxName}`)
    }
  }
} finally {
  await client.end()
}
console.log('done.')
