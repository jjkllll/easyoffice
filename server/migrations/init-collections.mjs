// 幂等创建 CloudBase PostgreSQL 表与索引（仅首次/变更时执行）
// 用法：在 server/ 下配置 .env 与 secrets.env 后执行
// `node --env-file=.env --env-file=secrets.env migrations/init-collections.mjs`
// （secrets.env 为明文机密文件，禁止上传 GitHub）
import { createHash, createHmac } from 'node:crypto'

const envId = process.env.TCB_ENV_ID
const secretId = process.env.TENCENTCLOUD_SECRET_ID
const secretKey = process.env.TENCENTCLOUD_SECRET_KEY

if (!envId || !secretId || !secretKey) {
  console.error('缺少 TCB_ENV_ID / TENCENTCLOUD_SECRET_ID / TENCENTCLOUD_SECRET_KEY')
  process.exit(1)
}

const PG_SERVICE = 'tcb'
const PG_HOST = 'tcb.tencentcloudapi.com'
const PG_ACTION = 'ExecutePGSQL' // 实际请求时为小写
const PG_VERSION = '2018-06-08'
const TABLE_PREFIX = 'eo_'

function sha256Hex(str) {
  return createHash('sha256').update(str, 'utf8').digest('hex')
}

function hmacSha256(key, str) {
  return createHmac('sha256', key).update(str, 'utf8').digest()
}

async function executePGSql(sql) {
  const body = JSON.stringify({ EnvId: envId, Sql: sql })
  const timestamp = Math.floor(Date.now() / 1000)
  const date = new Date(timestamp * 1000).toISOString().slice(0, 10)
  const action = 'ExecutePGSql'
  const contentType = 'application/json; charset=utf-8'
  const signedHeaders = 'content-type;host;x-tc-action'
  const canonicalHeaders = `content-type:${contentType}\nhost:${PG_HOST}\nx-tc-action:${action.toLowerCase()}\n`
  const canonicalRequest = [
    'POST',
    '/',
    '',
    `${canonicalHeaders}\n${signedHeaders}`,
    sha256Hex(body),
  ].join('\n')
  const credentialScope = `${date}/${PG_SERVICE}/tc3_request`
  const stringToSign = [
    'TC3-HMAC-SHA256',
    String(timestamp),
    credentialScope,
    sha256Hex(canonicalRequest),
  ].join('\n')
  const secretDate = hmacSha256(`TC3${secretKey}`, date)
  const secretService = hmacSha256(secretDate, PG_SERVICE)
  const secretSigning = hmacSha256(secretService, 'tc3_request')
  const signature = createHmac('sha256', secretSigning).update(stringToSign, 'utf8').digest('hex')
  const authorization = `TC3-HMAC-SHA256 Credential=${secretId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`

  const res = await fetch(`https://${PG_HOST}/`, {
    method: 'POST',
    headers: {
      'Content-Type': contentType,
      Host: PG_HOST,
      'X-TC-Action': action,
      'X-TC-Version': PG_VERSION,
      'X-TC-Timestamp': String(timestamp),
      Authorization: authorization,
    },
    body,
    signal: AbortSignal.timeout(20000),
  })
  const json = await res.json()
  const response = json?.Response
  if (!res.ok || response?.Error) {
    const err = response?.Error
    throw new Error(`HTTP ${res.status} ${err?.Code ?? ''} ${err?.Message ?? JSON.stringify(json)}`)
  }
  return response
}

// 表名 -> 索引定义（name, sql 列表达式, unique?）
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
  // workgroups: scanned in memory (small count); no indexed lookup needed yet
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

async function execWithRetry(sql, label) {
  try {
    await executePGSql(sql)
    return 'ok'
  } catch (err) {
    const msg = String(err?.message || err)
    if (/already exists/i.test(msg)) return 'exists'
    // 部分 DDL 直接执行会 InternalError，用匿名块包裹重试
    const wrapped = `DO LANGUAGE plpgsql $$ BEGIN EXECUTE '${sql.replace(/'/g, "''")}'; END $$`
    try {
      await executePGSql(wrapped)
      return 'ok'
    } catch (err2) {
      const msg2 = String(err2?.message || err2)
      if (/already exists/i.test(msg2)) return 'exists'
      throw new Error(`[fail] ${label}: ${msg} | wrapped: ${msg2}`)
    }
  }
}

// 先验证连通性
try {
  const res = await executePGSql('SELECT 1')
  console.log('[ping] ExecutePGSql', JSON.stringify(res).slice(0, 200))
} catch (err) {
  console.error('[ping] 失败:', err.message)
  process.exit(1)
}

for (const [name, indexes] of Object.entries(TABLES)) {
  const table = `${TABLE_PREFIX}${name}`
  try {
    const status = await execWithRetry(
      `CREATE TABLE IF NOT EXISTS ${table} (id TEXT PRIMARY KEY, data JSONB NOT NULL DEFAULT '{}'::jsonb)`,
      `table ${table}`,
    )
    console.log(`[${status}] table ${table}`)
  } catch (err) {
    console.error(err.message)
    process.exitCode = 1
    continue
  }

  for (const idx of indexes) {
    // 唯一索引需排除缺失字段的文档，避免 NULL 冲突
    const where = idx.unique
      ? ` WHERE ${idx.expr.split(',')[0]} IS NOT NULL AND ${idx.expr.split(',')[0]} <> ''`
      : ''
    const idxName = `${table}_${idx.name}_idx`
    try {
      const status = await execWithRetry(
        `CREATE ${idx.unique ? 'UNIQUE ' : ''}INDEX IF NOT EXISTS ${idxName} ON ${table} (${idx.expr})${where}`,
        `index ${idxName}`,
      )
      console.log(`[${status}] index ${idxName}`)
    } catch (err) {
      console.error(err.message)
      process.exitCode = 1
    }
  }
}

console.log('done. CloudBase 访问密钥仅在服务端使用，请勿在前端暴露。')
