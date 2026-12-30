import { Hono } from 'hono'
import { z } from 'zod'
import type { AppConfig } from '../config.js'
import { COLLECTIONS, type Database, type Doc, type Where } from '../db.js'
import { randomId } from '../lib/crypto.js'
import { Errors } from '../lib/errors.js'
import { getPagination, parseJson } from '../lib/validate.js'
import { getAuth } from '../middleware/auth.js'
import { requireAdmin } from '../middleware/admin.js'
import {
  escapeRegex,
  getAdminUserDetail,
  getOverview,
  isSessionActive,
  listAdminUsers,
  type AdminSessionRow,
} from '../services/customers.js'
import {
  getUpdatePolicy,
  invalidateUpdatePolicyCache,
  previewAffectedDevices,
  saveUpdatePolicy,
  updatePolicyInputSchema,
} from '../services/update-policy.js'
import {
  featureConfigSchema,
  getFeatureConfig,
  invalidateFeatureConfigCache,
  saveFeatureConfig,
} from '../services/feature-settings.js'
import {
  getHomeContent,
  homeContentInputSchema,
  saveHomeContent,
} from '../services/home-content.js'
import {
  automationJobInputSchema,
  automationLlmInputSchema,
  getAutomationStatus,
  runAutomationJob,
  saveAutomationJobSettings,
  saveAutomationLlmSettings,
  testAutomationLlm,
} from '../services/automation.js'
import {
  adminApiModelsState,
  apiImageModelInputSchema,
  apiModelsConfigInputSchema,
  apiProviderKeyInputSchema,
  getApiModelsConfig,
  saveApiModelsConfig,
  saveApiProviderKey,
} from '../services/api-models.js'
import { testImageUpstream, testLlmUpstream } from '../services/api-gateway.js'
import { findUserByEmail } from '../services/auth.js'
import { adjustBalance, reconcileBilling, sweepExpiredModelHolds } from '../services/billing.js'
import {
  fileBedSettingsInputSchema,
  getFileBedConfig,
  publicFileBedState,
  saveFileBedConfig,
} from '../services/file-bed.js'
import {
  freeTokenCatalogInputSchema,
  getFreeTokenCatalog,
  invalidateFreeTokenCatalogCache,
  saveFreeTokenCatalog,
} from '../services/free-tokens.js'
import {
  getLocalModelCatalog,
  localModelCatalogSchema,
  saveLocalModelCatalog,
} from '../services/local-models.js'
import type { DeviceDoc, IpBucketDoc, SessionDoc, UserDoc, UserStatus } from '../types.js'

const patchUserSchema = z.object({
  status: z.enum(['active', 'disabled'], { message: 'status 只能是 active 或 disabled' }),
})

// 数据浏览/修改：集合与数据库里实际存在的 eo_* 表一一对应（动态读取 information_schema，
// 不做硬编码清单；表增删后数据页自动跟着变）
const DATA_LABELS: Record<string, string> = {
  users: '注册用户',
  devices: '设备记录',
  ip_buckets: 'IP 兜底',
  login_codes: '登录验证码',
  sessions: '会话',
  settings: '系统设置',
  api_keys: 'API 密钥',
  accounts: '账户余额',
  orders: '订单',
  ledger: '费用流水',
  adjustments: '调账记录',
  model_calls: '模型调用',
  image_jobs: '图片任务明细',
  prices: '价目表',
  quota_daily: '每日额度',
  files: '用户文件',
}
const DATA_TABLE_PREFIX = 'eo_'
const DATA_MAX_DOC_BYTES = 512 * 1024

interface DataTable {
  /** DB 抽象层使用的集合名（eo_ 前缀之后的部分） */
  name: string
  /** 数据库里的真实表名，如 eo_users */
  table: string
  label: string
}

async function dataTables(db: Database): Promise<DataTable[]> {
  const tables = await db.listTables()
  return tables
    .filter((table) => /^eo_[a-z0-9_]+$/.test(table))
    .map((table) => {
      const name = table.slice(DATA_TABLE_PREFIX.length)
      return { name, table, label: DATA_LABELS[name] ?? name }
    })
}

async function resolveDataTable(db: Database, raw: string): Promise<DataTable> {
  // 既接受集合名（users）也接受数据库表名（eo_users）
  const wanted = raw.startsWith(DATA_TABLE_PREFIX) ? raw.slice(DATA_TABLE_PREFIX.length) : raw
  const found = (await dataTables(db)).find((item) => item.name === wanted)
  if (!found) throw Errors.badRequest('invalid_collection', '数据库中没有该表')
  return found
}

function dataDocIdOrThrow(raw: unknown): string {
  const id = typeof raw === 'string' ? raw.trim() : ''
  const hasControlChar = Array.from(id).some(
    (ch) => ch.charCodeAt(0) < 0x20 || ch.charCodeAt(0) === 0x7f,
  )
  if (!id || id.length > 200 || hasControlChar) {
    throw Errors.badRequest('invalid_request', '文档 _id 需为 1~200 个字符且不能包含控制字符')
  }
  return id
}

function dataObjectOrThrow(raw: unknown): Record<string, unknown> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw Errors.badRequest('invalid_request', 'data 必须是 JSON 对象')
  }
  if (Buffer.byteLength(JSON.stringify(raw), 'utf8') > DATA_MAX_DOC_BYTES) {
    throw Errors.badRequest('invalid_request', '文档过大（上限 512 KB）')
  }
  return raw as Record<string, unknown>
}

/** 整份替换：新字段直接写，旧文档里消失的字段显式 unset。 */
function dataReplacePatch(
  oldDoc: Record<string, unknown>,
  nextDoc: Record<string, unknown>,
): Record<string, unknown> {
  const patch: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(nextDoc)) {
    if (key !== '_id') patch[key] = value
  }
  for (const key of Object.keys(oldDoc)) {
    if (key !== '_id' && !(key in nextDoc)) patch[key] = { $unset: true }
  }
  return patch
}

async function removeUserSessions(db: Database, userId: string): Promise<number> {
  return db.removeWhere(COLLECTIONS.sessions, { userId })
}

async function unbindUserDevices(db: Database, userId: string): Promise<number> {
  return db.updateWhere(
    COLLECTIONS.devices,
    { userId },
    {
      userId: { $unset: true },
      boundAt: { $unset: true },
    },
  )
}

async function emailMapFor(db: Database, userIds: string[]): Promise<Map<string, string>> {
  const map = new Map<string, string>()
  const unique = [...new Set(userIds)].filter(Boolean)
  if (unique.length === 0) return map
  const users = await db.query<UserDoc>(COLLECTIONS.users, {
    where: { _id: { $in: unique } },
    limit: 1000,
  })
  for (const u of users) map.set(u._id, u.email)
  return map
}

export function adminRoutes(deps: { db: Database; config: AppConfig }) {
  const { db, config } = deps
  const app = new Hono()
  const adminMw = requireAdmin(db, config)

  app.use('/api/admin/*', ...adminMw)
  app.use('/api/admin', ...adminMw)

  app.get('/api/admin/overview', async (c) => {
    const overview = await getOverview(db)
    return c.json(overview)
  })

  // ---------- 注册用户管理 ----------

  app.get('/api/admin/users', async (c) => {
    const url = new URL(c.req.url)
    const q = url.searchParams.get('q') ?? undefined
    const statusRaw = url.searchParams.get('status') ?? ''
    let status: UserStatus | undefined
    if (statusRaw === 'active' || statusRaw === 'disabled') status = statusRaw
    else if (statusRaw && statusRaw !== 'all') {
      throw Errors.badRequest('invalid_request', 'status 只能是 active 或 disabled')
    }
    const { page, limit } = getPagination(url, 20)
    const result = await listAdminUsers(db, {
      adminEmails: config.adminEmails,
      q,
      status,
      page,
      limit,
    })
    return c.json(result)
  })

  app.get('/api/admin/users/:userId', async (c) => {
    const detail = await getAdminUserDetail(db, c.req.param('userId'), config.adminEmails)
    if (!detail) throw Errors.notFound('用户不存在')
    return c.json({ item: detail })
  })

  app.patch('/api/admin/users/:userId', async (c) => {
    const auth = getAuth(c)
    const userId = c.req.param('userId')
    const body = await parseJson(c, patchUserSchema)
    const user = await db.get<UserDoc>(COLLECTIONS.users, userId)
    if (!user) throw Errors.notFound('用户不存在')

    if (body.status === 'disabled') {
      if (userId === auth.user._id) {
        throw Errors.badRequest('cannot_disable_self', '不能禁用当前登录的管理员账号')
      }
      await db.update(COLLECTIONS.users, userId, {
        status: 'disabled',
        disabledAt: user.disabledAt ?? new Date(),
      })
      await removeUserSessions(db, userId)
    } else {
      await db.update(COLLECTIONS.users, userId, {
        status: 'active',
        disabledAt: { $unset: true },
      })
    }

    const detail = await getAdminUserDetail(db, userId, config.adminEmails)
    return c.json({ ok: true, item: detail })
  })

  app.delete('/api/admin/users/:userId', async (c) => {
    const auth = getAuth(c)
    const userId = c.req.param('userId')
    if (userId === auth.user._id) {
      throw Errors.badRequest('cannot_delete_self', '不能删除当前登录的管理员账号')
    }
    const user = await db.get<UserDoc>(COLLECTIONS.users, userId)
    if (!user) throw Errors.notFound('用户不存在')

    await removeUserSessions(db, userId)
    const unboundDevices = await unbindUserDevices(db, userId)
    await db.remove(COLLECTIONS.users, userId)
    return c.json({ ok: true, unboundDevices })
  })

  // ---------- 会话管理 ----------

  app.get('/api/admin/sessions', async (c) => {
    const url = new URL(c.req.url)
    const now = new Date()
    const userId = (url.searchParams.get('userId') ?? '').trim()
    const activeRaw = (url.searchParams.get('activeOnly') ?? '').toLowerCase()
    const activeOnly = activeRaw === '1' || activeRaw === 'true'
    const { page, limit } = getPagination(url, 30)

    const where: Where = {}
    if (userId) where.userId = userId
    if (activeOnly) {
      where.revokedAt = { $exists: false }
    }

    const { items: rows, total } = await db.queryPage<SessionDoc>(COLLECTIONS.sessions, {
      where,
      orderBy: [{ field: 'createdAt', direction: 'desc' }],
      skip: (page - 1) * limit,
      limit,
    })
    const emails = await emailMapFor(
      db,
      rows.map((r) => r.userId),
    )
    const items: AdminSessionRow[] = rows.map((s) => ({
      id: s._id,
      userId: s.userId,
      email: emails.get(s.userId) ?? null,
      deviceId: s.deviceId,
      createdAt: new Date(s.createdAt),
      ...(s.expiresAt ? { expiresAt: new Date(s.expiresAt) } : {}),
      lastSeenAt: s.lastSeenAt ? new Date(s.lastSeenAt) : undefined,
      ip: s.ip,
      userAgent: s.userAgent,
      active: isSessionActive(s, now),
    }))
    return c.json({ total, page, limit, items })
  })

  app.delete('/api/admin/sessions/:id', async (c) => {
    const id = c.req.param('id')
    const existing = await db.get<SessionDoc>(COLLECTIONS.sessions, id)
    if (!existing) throw Errors.notFound('会话不存在')
    await db.remove(COLLECTIONS.sessions, id)
    return c.json({ ok: true })
  })

  // ---------- 设备记录（未注册 / 已注册 / 全部） ----------

  app.get('/api/admin/devices', async (c) => {
    const url = new URL(c.req.url)
    const scopeRaw = url.searchParams.get('scope') ?? 'unregistered'
    if (scopeRaw !== 'unregistered' && scopeRaw !== 'registered' && scopeRaw !== 'all') {
      throw Errors.badRequest('invalid_request', 'scope 只能是 unregistered / registered / all')
    }
    const q = (url.searchParams.get('q') ?? '').trim()
    const { page, limit } = getPagination(url, 20)

    const where: Where = {}
    if (scopeRaw === 'unregistered') where.userId = { $exists: false }
    if (scopeRaw === 'registered') where.userId = { $exists: true }
    if (q) {
      // IP 一定含 "."，设备编号为 UUID（含 "-"）；按形态选择搜索字段
      if (q.includes('.')) where.lastIp = { $regex: escapeRegex(q) }
      else where._id = { $regex: escapeRegex(q) }
    }

    const { items: devices, total } = await db.queryPage<DeviceDoc>(COLLECTIONS.devices, {
      where,
      orderBy: [{ field: 'lastSeenAt', direction: 'desc' }],
      skip: (page - 1) * limit,
      limit,
    })
    const emails = await emailMapFor(
      db,
      devices.map((d) => d.userId).filter((v): v is string => Boolean(v)),
    )
    const items = devices.map((d) => ({
      ...d,
      registered: Boolean(d.userId),
      email: d.userId ? (emails.get(d.userId) ?? null) : null,
    }))
    return c.json({ total, page, limit, scope: scopeRaw, items })
  })

  app.delete('/api/admin/devices/:deviceId', async (c) => {
    const id = c.req.param('deviceId')
    const existing = await db.get<DeviceDoc>(COLLECTIONS.devices, id)
    if (!existing) throw Errors.notFound('设备不存在')
    await db.remove(COLLECTIONS.devices, id)
    return c.json({ ok: true })
  })

  // ---------- IP 兜底记录 ----------

  app.get('/api/admin/ip-buckets', async (c) => {
    const url = new URL(c.req.url)
    const { page, limit } = getPagination(url, 50)
    const { items, total } = await db.queryPage<IpBucketDoc>(COLLECTIONS.ipBuckets, {
      orderBy: [{ field: 'lastSeenAt', direction: 'desc' }],
      skip: (page - 1) * limit,
      limit,
    })
    return c.json({ total, page, limit, items })
  })

  app.delete('/api/admin/ip-buckets/:id', async (c) => {
    const id = c.req.param('id')
    const existing = await db.get<IpBucketDoc>(COLLECTIONS.ipBuckets, id)
    if (!existing) throw Errors.notFound('记录不存在')
    await db.remove(COLLECTIONS.ipBuckets, id)
    return c.json({ ok: true })
  })

  // ---------- 更新管理 ----------

  app.get('/api/admin/update-policy', async (c) => {
    const item = await getUpdatePolicy(db)
    return c.json({ item })
  })

  app.put('/api/admin/update-policy', async (c) => {
    const auth = getAuth(c)
    const body = await parseJson(c, updatePolicyInputSchema)
    const item = await saveUpdatePolicy(db, body, auth.user.email)
    return c.json({ ok: true, item })
  })

  app.get('/api/admin/update-policy/preview', async (c) => {
    const url = new URL(c.req.url)
    const minVersion = (url.searchParams.get('minVersion') ?? '').trim()
    if (!minVersion) throw Errors.badRequest('invalid_request', '缺少 minVersion')
    const channelRaw = (url.searchParams.get('channel') ?? 'stable').trim()
    if (channelRaw !== 'stable' && channelRaw !== 'beta') {
      throw Errors.badRequest('invalid_request', 'channel 只能是 stable 或 beta')
    }
    const platform = (url.searchParams.get('platform') ?? '').trim() || undefined
    if (platform && !['win32', 'darwin', 'linux'].includes(platform)) {
      throw Errors.badRequest('invalid_request', 'platform 只能是 win32 / darwin / linux')
    }
    const arch = (url.searchParams.get('arch') ?? '').trim() || undefined
    if (arch && !['x64', 'arm64', 'ia32'].includes(arch)) {
      throw Errors.badRequest('invalid_request', 'arch 只能是 x64 / arm64 / ia32')
    }
    const result = await previewAffectedDevices(db, {
      minVersion,
      channel: channelRaw,
      platform,
      arch,
    })
    return c.json(result)
  })

  // ---------- 功能管理：免费容量 / 单次上传上限（设置存 eo_settings 单文档 feature_config） ----------

  // ---------- 本地模型列表（可下载的生图模型：地址变动无需发版） ----------

  app.get('/api/admin/local-models/catalog', async (c) => {
    const item = await getLocalModelCatalog(db)
    return c.json({ item })
  })

  app.put('/api/admin/local-models/catalog', async (c) => {
    const auth = getAuth(c)
    const body = await parseJson(c, localModelCatalogSchema)
    const item = await saveLocalModelCatalog(db, body, auth.user.email)
    return c.json({ ok: true, item })
  })

  app.get('/api/admin/feature-settings', async (c) => {
    const item = await getFeatureConfig(db)
    return c.json({ item, cosConfigured: config.cos.enabled })
  })

  app.put('/api/admin/feature-settings', async (c) => {
    const auth = getAuth(c)
    const body = await parseJson(c, featureConfigSchema)
    const item = await saveFeatureConfig(db, body, auth.user.email)
    return c.json({ ok: true, item, cosConfigured: config.cos.enabled })
  })

  // ---------- 主页管理：版本与下载 / Bilibili 视频 ----------

  app.get('/api/admin/home-content', async (c) => {
    const item = await getHomeContent(db)
    return c.json({ item })
  })

  app.put('/api/admin/home-content', async (c) => {
    const auth = getAuth(c)
    const body = await parseJson(c, homeContentInputSchema)
    const item = await saveHomeContent(db, body, auth.user.email)
    return c.json({ ok: true, item })
  })

  // ---------- 自动运行：LLM（MiMo）配置与定时任务 ----------

  app.get('/api/admin/automation', async (c) => {
    return c.json(await getAutomationStatus(db))
  })

  app.put('/api/admin/automation/llm', async (c) => {
    const auth = getAuth(c)
    const body = await parseJson(c, automationLlmInputSchema)
    const llm = await saveAutomationLlmSettings(db, config, body, auth.user.email)
    return c.json({ ok: true, llm })
  })

  app.post('/api/admin/automation/llm/test', async (c) => {
    const result = await testAutomationLlm(db, config)
    return c.json(result)
  })

  app.put('/api/admin/automation/jobs/:id', async (c) => {
    const body = await parseJson(c, automationJobInputSchema)
    const status = await saveAutomationJobSettings(db, c.req.param('id'), body)
    return c.json({ ok: true, ...status })
  })

  app.post('/api/admin/automation/jobs/:id/run', async (c) => {
    const run = await runAutomationJob(db, c.req.param('id'), 'manual')
    return c.json({ ok: run.status === 'ok', run })
  })

  // ---------- API 模型管理：服务器托管的 LLM / 图片模型 ----------

  app.get('/api/admin/api-models', async (c) => {
    const modelsConfig = await getApiModelsConfig(db)
    return c.json({ item: adminApiModelsState(modelsConfig, config) })
  })

  app.put('/api/admin/api-models', async (c) => {
    const auth = getAuth(c)
    const body = await parseJson(c, apiModelsConfigInputSchema)
    const saved = await saveApiModelsConfig(db, config, body, auth.user.email)
    return c.json({ ok: true, item: adminApiModelsState(saved, config) })
  })

  app.put('/api/admin/api-models/provider-key', async (c) => {
    const body = await parseJson(c, apiProviderKeyInputSchema)
    const saved = await saveApiProviderKey(db, config, body)
    return c.json({ ok: true, item: adminApiModelsState(saved, config) })
  })

  const apiModelTestLlmSchema = z.object({
    id: z.string().trim().max(64).optional(),
    provider: z.string().trim().min(1).max(64),
    upstreamModel: z.string().trim().min(1).max(160),
    baseUrl: z.string().trim().max(500).optional(),
    apiKey: z.string().trim().max(500).optional(),
  })

  app.post('/api/admin/api-models/test-llm', async (c) => {
    const body = await parseJson(c, apiModelTestLlmSchema)
    const modelsConfig = await getApiModelsConfig(db)
    const result = await testLlmUpstream(config, modelsConfig, body)
    return c.json(result)
  })

  app.post('/api/admin/api-models/test-image', async (c) => {
    const body = await parseJson(c, apiImageModelInputSchema)
    const result = await testImageUpstream(body, config)
    return c.json(result)
  })

  app.get('/api/admin/file-bed', async (c) => {
    const settings = await getFileBedConfig(db)
    return c.json({ item: publicFileBedState(config, settings) })
  })

  app.put('/api/admin/file-bed', async (c) => {
    const body = await parseJson(c, fileBedSettingsInputSchema)
    const saved = await saveFileBedConfig(db, body)
    return c.json({ ok: true, item: publicFileBedState(config, saved) })
  })

  const apiBalanceAdjustSchema = z.object({
    email: z.string().trim().email('请输入正确的邮箱地址'),
    amountYuan: z.number().min(-100000).max(100000),
    note: z.string().trim().max(200).optional(),
    /** 可选幂等键：同一次调账重试传同一个值，避免重复入账 */
    requestId: z.string().trim().max(100).optional(),
  })

  app.post('/api/admin/api-models/credit', async (c) => {
    const auth = getAuth(c)
    const body = await parseJson(c, apiBalanceAdjustSchema)
    const amountMicros = Math.round(body.amountYuan * 1_000_000)
    if (amountMicros === 0) throw Errors.badRequest('invalid_request', '调账金额不能为 0')
    const user = await findUserByEmail(db, body.email.toLowerCase())
    if (!user) throw Errors.notFound('用户不存在')
    const result = await adjustBalance(db, {
      userId: user._id,
      amountMicros,
      refId: body.requestId || randomId('adj'),
      reason: body.note || '管理员调账',
      note: body.note || '管理员调账',
      operator: auth.user.email,
    })
    return c.json({
      ok: true,
      email: user.email,
      adjustmentId: result.adjustmentId,
      balanceMicros: result.balanceMicros,
      availableMicros: result.availableMicros,
      heldMicros: result.heldMicros,
    })
  })

  app.get('/api/admin/billing/reconcile', async (c) => {
    const report = await reconcileBilling(db)
    return c.json({ ok: true, report })
  })

  app.post('/api/admin/billing/sweep', async (c) => {
    const released = await sweepExpiredModelHolds(db)
    return c.json({ ok: true, released })
  })

  // ---------- 免费 Token 目录（纯数据更新，与客户端版本无关） ----------

  app.get('/api/admin/free-tokens/catalog', async (c) => {
    const item = await getFreeTokenCatalog(db)
    return c.json({ item })
  })

  app.put('/api/admin/free-tokens/catalog', async (c) => {
    const auth = getAuth(c)
    const body = await parseJson(c, freeTokenCatalogInputSchema)
    const item = await saveFreeTokenCatalog(db, body, auth.user.email)
    return c.json({ ok: true, item })
  })

  // ---------- 数据浏览/修改（管理员直接操作数据库文档） ----------

  app.get('/api/admin/data/collections', async (c) => {
    const tables = await dataTables(db)
    // 一次聚合往返拿到全部表的行数，避免每表一次查询
    const counts = tables.length
      ? await db.metrics(tables.map((item) => ({ kind: 'count' as const, collection: item.name })))
      : []
    return c.json({
      items: tables.map((item, i) => ({
        name: item.name,
        table: item.table,
        label: item.label,
        count: counts[i] ?? 0,
      })),
    })
  })

  app.get('/api/admin/data/:collection', async (c) => {
    const resolved = await resolveDataTable(db, c.req.param('collection'))
    const collection = resolved.name
    const url = new URL(c.req.url)
    const { page, limit } = getPagination(url, 20)
    const q = (url.searchParams.get('q') ?? '').trim()
    const where: Where | undefined = q ? { _id: { $regex: escapeRegex(q) } } : undefined
    const { items, total } = await db.queryPage<Doc>(collection, {
      where,
      orderBy: [{ field: '_id', direction: 'asc' }],
      skip: (page - 1) * limit,
      limit,
    })
    return c.json({
      collection,
      table: resolved.table,
      label: resolved.label,
      total,
      page,
      limit,
      items,
    })
  })

  app.get('/api/admin/data/:collection/item', async (c) => {
    const collection = (await resolveDataTable(db, c.req.param('collection'))).name
    const id = dataDocIdOrThrow(new URL(c.req.url).searchParams.get('id') ?? '')
    const item = await db.get<Doc>(collection, id)
    if (!item) throw Errors.notFound('文档不存在')
    return c.json({ item })
  })

  app.post('/api/admin/data/:collection', async (c) => {
    const collection = (await resolveDataTable(db, c.req.param('collection'))).name
    const body = await parseJson(c, z.object({ id: z.unknown(), data: z.unknown() }))
    const id = dataDocIdOrThrow(body.id)
    const data = dataObjectOrThrow(body.data)
    const existing = await db.get<Doc>(collection, id)
    if (existing) throw Errors.conflict('already_exists', '该 _id 的文档已存在')
    const doc = { ...data, _id: id } as Doc
    await db.insert<Doc>(collection, doc)
    if (collection === COLLECTIONS.settings) {
      invalidateUpdatePolicyCache(db)
      invalidateFreeTokenCatalogCache(db)
      invalidateFeatureConfigCache(db)
    }
    return c.json({ ok: true, item: doc }, 201)
  })

  app.put('/api/admin/data/:collection/item', async (c) => {
    const collection = (await resolveDataTable(db, c.req.param('collection'))).name
    const body = await parseJson(c, z.object({ id: z.unknown(), data: z.unknown() }))
    const id = dataDocIdOrThrow(body.id)
    const next = dataObjectOrThrow(body.data)
    const old = await db.get<Doc>(collection, id)
    if (!old) throw Errors.notFound('文档不存在')
    const patch = dataReplacePatch(old as Record<string, unknown>, next)
    await db.update(collection, id, patch)
    if (collection === COLLECTIONS.settings) {
      invalidateUpdatePolicyCache(db)
      invalidateFreeTokenCatalogCache(db)
      invalidateFeatureConfigCache(db)
    }
    const item = await db.get<Doc>(collection, id)
    return c.json({ ok: true, item })
  })

  app.delete('/api/admin/data/:collection/item', async (c) => {
    const collection = (await resolveDataTable(db, c.req.param('collection'))).name
    const id = dataDocIdOrThrow(new URL(c.req.url).searchParams.get('id') ?? '')
    const existing = await db.get<Doc>(collection, id)
    if (!existing) throw Errors.notFound('文档不存在')
    await db.remove(collection, id)
    if (collection === COLLECTIONS.settings) {
      invalidateUpdatePolicyCache(db)
      invalidateFreeTokenCatalogCache(db)
      invalidateFeatureConfigCache(db)
    }
    return c.json({ ok: true })
  })

  return app
}
