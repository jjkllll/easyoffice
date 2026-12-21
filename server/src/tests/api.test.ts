import { describe, expect, it, vi } from 'vitest'
import { createApp } from '../app.js'
import type { AppConfig } from '../config.js'
import { loadConfig } from '../config.js'
import { COLLECTIONS, MemoryDatabase, type Database } from '../db.js'
import { consoleEmailSender } from '../services/email-code.js'
import { loginCodeHash, loginCodeId } from '../services/email-code.js'
import type { DeviceDoc, UpdatePolicy, UpdatePolicyDoc } from '../types.js'
import { backfillUserSeq } from '../services/auth.js'

const DEVICE_A = '11111111-1111-4111-8111-111111111111'
const DEVICE_B = '22222222-2222-4222-8222-222222222222'

function setup(env: Record<string, string> = {}) {
  const config = loadConfig({
    DB_DRIVER: 'memory',
    EMAIL_PROVIDER: 'console',
    // 测试中显式开启验证码登录；生产 console 环境默认关闭
    EMAIL_LOGIN_ENABLED: 'true',
    TOKEN_PEPPER: 'test-pepper',
    ADMIN_EMAILS: 'admin@example.com',
    ADMIN_PASSWORD: 'jjk883057',
    ...env,
  })
  const db = new MemoryDatabase()
  const app = createApp({ config, db, sender: consoleEmailSender })
  return { app, db, config }
}

function auth(token?: string, extra: Record<string, string> = {}): Record<string, string> {
  const headers: Record<string, string> = { ...extra }
  if (token) headers.authorization = `Bearer ${token}`
  return headers
}

async function postJson(
  app: ReturnType<typeof createApp>,
  path: string,
  body: unknown,
  headers: Record<string, string> = {},
) {
  return app.request(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  })
}

async function putJson(
  app: ReturnType<typeof createApp>,
  path: string,
  body: unknown,
  headers: Record<string, string> = {},
) {
  return app.request(path, {
    method: 'PUT',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  })
}

async function adminToken(app: ReturnType<typeof createApp>) {
  const res = await postJson(app, '/api/auth/admin-login', {
    email: 'admin@example.com',
    password: 'jjk883057',
  })
  expect(res.status).toBe(200)
  return ((await res.json()) as { token: string }).token
}

async function login(app: ReturnType<typeof createApp>, email: string, deviceId?: string) {
  const codeRes = await postJson(app, '/api/auth/code', { email })
  expect(codeRes.status).toBe(200)
  const { devCode } = (await codeRes.json()) as { devCode?: string }
  expect(devCode).toMatch(/^\d{6}$/)
  const res = await postJson(app, '/api/auth/login', {
    email,
    code: devCode,
    ...(deviceId ? { deviceId } : {}),
  })
  expect(res.status).toBe(200)
  return (await res.json()) as {
    token: string
    user: { userId: string; email: string; isAdmin: boolean }
  }
}

async function issueCodeDirect(db: Database, config: AppConfig, email: string, code = '654321') {
  const now = new Date()
  const id = loginCodeId(config.tokenPepper, email)
  const doc = {
    _id: id,
    email: email.toLowerCase(),
    codeHash: loginCodeHash(config.tokenPepper, email.toLowerCase(), code),
    createdAt: now,
    expiresAt: new Date(now.getTime() + 10 * 60_000),
    tries: 0,
    ip: '127.0.0.1',
  }
  const existing = await db.get(COLLECTIONS.loginCodes, id)
  if (existing) await db.update(COLLECTIONS.loginCodes, id, doc)
  else await db.insert(COLLECTIONS.loginCodes, doc)
  return code
}

describe('基础接口与后台管理页', () => {
  it('健康检查、站点信息、项目主页与静态管理页', async () => {
    const { app } = setup()

    const healthRes = await app.request('/healthz')
    expect(healthRes.status).toBe(200)
    expect((await healthRes.json()) as { ok: boolean }).toMatchObject({ ok: true })

    // 项目主页（/ 与 /home/ 均可访问）
    const rootRes = await app.request('/')
    expect(rootRes.status).toBe(200)
    expect(rootRes.headers.get('content-type')).toContain('text/html')
    expect(await rootRes.text()).toContain('本地优先的 AI 办公套件')

    const homeRes = await app.request('/home/')
    expect(homeRes.status).toBe(200)
    expect(await homeRes.text()).toContain('核心能力')

    const homeCss = await app.request('/home/style.css')
    expect(homeCss.status).toBe(200)
    expect(homeCss.headers.get('content-type')).toContain('text/css')

    const homeJs = await app.request('/home/app.js')
    expect(homeJs.status).toBe(200)
    expect(await homeJs.text()).toContain('/api/site/meta')

    const homeRedirect = await app.request('/home')
    expect(homeRedirect.status).toBe(302)
    expect(homeRedirect.headers.get('location')).toBe('/home/')

    // 后台管理页
    const adminRedirect = await app.request('/admin')
    expect(adminRedirect.status).toBe(302)
    expect(adminRedirect.headers.get('location')).toBe('/admin/')
    const adminRes = await app.request('/admin/')
    expect(adminRes.status).toBe(200)
    expect(adminRes.headers.get('content-type')).toContain('text/html')
    const adminHtml = await adminRes.text()
    expect(adminHtml).toContain('EasyOffice 后台管理')
    // 后台包含更新管理标签页
    expect(adminHtml).toContain('更新管理')
    expect(adminHtml).toContain('tab-updates')
    expect(adminHtml).toContain('data-tab="data"')
    expect(adminHtml).toContain('tab-data')
    expect(adminHtml).toContain('data-tab="freetokens"')
    expect(adminHtml).toContain('tab-freetokens')
    // 暂不开放邮箱验证码登录入口
    expect(adminHtml).not.toContain('验证码登录')

    const jsRes = await app.request('/admin/app.js')
    expect(jsRes.status).toBe(200)
    // 管理端静态脚本必须每次校验缓存，防止发版后浏览器继续跑旧脚本
    expect(jsRes.headers.get('cache-control')).toContain('no-cache')
    const adminJs = await jsRes.text()
    expect(adminJs).toContain('/api/admin/overview')
    expect(adminJs).toContain('/api/admin/update-policy')
    expect(adminJs).toContain('/api/admin/data/collections')
    expect(adminJs).toContain('/api/admin/free-tokens/catalog')

    const metaRes = await app.request('/api/site/meta')
    expect(metaRes.status).toBe(200)
    expect((await metaRes.json()) as { name: string }).toMatchObject({ name: 'EasyOffice' })

    const missingRes = await app.request('/api/not-exist')
    expect(missingRes.status).toBe(404)
    const missingBody = (await missingRes.json()) as { error: { code: string } }
    expect(missingBody.error.code).toBe('not_found')
  })
})

describe('登录、心跳与后台管理流程', () => {
  it('管理员密码登录：校验密码与白名单邮箱', async () => {
    const { app } = setup()

    // 密码错误
    const wrong = await postJson(app, '/api/auth/admin-login', {
      email: 'admin@example.com',
      password: 'wrong-password',
    })
    expect(wrong.status).toBe(401)

    // 非白名单邮箱即使密码正确也不能登录
    const notAdmin = await postJson(app, '/api/auth/admin-login', {
      email: 'user@example.com',
      password: 'jjk883057',
    })
    expect(notAdmin.status).toBe(401)

    // 邮箱大小写不敏感，登录后可访问管理端
    const ok = await postJson(app, '/api/auth/admin-login', {
      email: 'ADMIN@example.com',
      password: 'jjk883057',
    })
    expect(ok.status).toBe(200)
    const body = (await ok.json()) as { token: string; user: { email: string; isAdmin: boolean } }
    expect(body.user).toMatchObject({ email: 'admin@example.com', isAdmin: true })
    const overview = await app.request('/api/admin/overview', { headers: auth(body.token) })
    expect(overview.status).toBe(200)
    const me = await app.request('/api/me', { headers: auth(body.token) })
    expect(me.status).toBe(200)

    // 未配置 ADMIN_PASSWORD 时禁用该入口
    const offConfig = loadConfig({
      DB_DRIVER: 'memory',
      TOKEN_PEPPER: 'test-pepper',
      ADMIN_EMAILS: 'admin@example.com',
    })
    const offApp = createApp({
      config: offConfig,
      db: new MemoryDatabase(),
      sender: consoleEmailSender,
    })
    const off = await postJson(offApp, '/api/auth/admin-login', {
      email: 'admin@example.com',
      password: 'jjk883057',
    })
    expect(off.status).toBe(403)
  })

  it('管理员密码哈希入库：清空环境变量后仍校验入库密码', async () => {
    const { app, db } = setup()

    const first = await postJson(app, '/api/auth/admin-login', {
      email: 'admin@example.com',
      password: 'jjk883057',
    })
    expect(first.status).toBe(200)

    const stored = await db.get<{ passwordHash?: string }>(COLLECTIONS.settings, 'admin_password')
    expect(stored?.passwordHash).toMatch(/^scrypt\$/)

    // 重新加载配置且不提供 ADMIN_PASSWORD，同一数据库仍应能校验
    const noEnvConfig = loadConfig({
      DB_DRIVER: 'memory',
      TOKEN_PEPPER: 'test-pepper',
      ADMIN_EMAILS: 'admin@example.com',
      EMAIL_PROVIDER: 'console',
    })
    const app2 = createApp({ config: noEnvConfig, db, sender: consoleEmailSender })

    const ok = await postJson(app2, '/api/auth/admin-login', {
      email: 'ADMIN@example.com',
      password: 'jjk883057',
    })
    expect(ok.status).toBe(200)

    const wrong = await postJson(app2, '/api/auth/admin-login', {
      email: 'admin@example.com',
      password: 'wrong-password',
    })
    expect(wrong.status).toBe(401)
  })

  it('邮箱验证码登录默认关闭（未启用 SES）', async () => {
    const config = loadConfig({
      DB_DRIVER: 'memory',
      EMAIL_PROVIDER: 'console',
      TOKEN_PEPPER: 'test-pepper',
      ADMIN_EMAILS: 'admin@example.com',
    })
    const app = createApp({ config, db: new MemoryDatabase(), sender: consoleEmailSender })

    const codeRes = await postJson(app, '/api/auth/code', { email: 'user@example.com' })
    expect(codeRes.status).toBe(403)
    const loginRes = await postJson(app, '/api/auth/login', {
      email: 'user@example.com',
      code: '123456',
    })
    expect(loginRes.status).toBe(403)
  })

  it('数据库单次往返方法：upsert/queryPage/metrics/updateWhere/removeWhere', async () => {
    const db = new MemoryDatabase()
    const t0 = new Date('2026-01-01T00:00:00.000Z')
    const t1 = new Date('2026-01-01T00:05:00.000Z')

    await db.upsert('devices', {
      _id: 'd1',
      firstSeenAt: t0,
      lastSeenAt: t0,
      activeSec: 0,
      heartbeats: 0,
      launches: 1,
    } as never)
    await db.upsert('devices', { _id: 'd1' } as never, {
      set: { lastSeenAt: t1 },
      inc: { heartbeats: 1 },
      addElapsedSec: { target: 'activeSec', fromField: 'lastSeenAt', now: t1, maxSec: 600 },
    })
    const d1 = await db.get<{ activeSec: number; heartbeats: number; lastSeenAt: Date }>(
      'devices',
      'd1',
    )
    expect(d1).toMatchObject({ activeSec: 300, heartbeats: 1 })

    const page = await db.queryPage('devices', {
      orderBy: [{ field: 'lastSeenAt', direction: 'desc' }],
      limit: 10,
    })
    expect(page.total).toBe(1)

    const [count, total] = await db.metrics([
      { kind: 'count', collection: 'devices' },
      { kind: 'sum', collection: 'devices', field: 'activeSec' },
    ])
    expect(count).toBe(1)
    expect(total).toBe(300)

    const updated = await db.updateWhere('devices', { _id: 'd1' }, { activeSec: 0 })
    expect(updated).toBe(1)
    const removed = await db.removeWhere('devices', { _id: 'd1' })
    expect(removed).toBe(1)
    expect(await db.count('devices')).toBe(0)
  })

  it('记录未注册设备、注册登录、后台管理', async () => {
    const { app, db, config } = setup()

    // 未注册设备心跳（设备 A 与设备 B）
    const hbA = await postJson(app, '/api/devices/heartbeat', {
      deviceId: DEVICE_A,
      appVersion: '1.2.3',
      platform: 'win32',
      osVersion: 'Windows 11',
      coldStart: true,
    })
    expect(hbA.status).toBe(200)
    const hbB = await postJson(app, '/api/devices/heartbeat', {
      deviceId: DEVICE_B,
      coldStart: true,
    })
    expect(hbB.status).toBe(200)
    // 无设备编号的老客户端走 IP 兜底
    const hbIp = await postJson(app, '/api/devices/heartbeat', {})
    expect(hbIp.status).toBe(200)

    // 普通用户注册登录（邮箱验证码首登自动建号）
    const user1 = await login(app, 'user1@example.com', DEVICE_A)
    expect(user1.user.isAdmin).toBe(false)

    // 绑定设备 A 到用户 1
    const bindRes = await postJson(
      app,
      '/api/me/devices/bind',
      { deviceId: DEVICE_A },
      auth(user1.token),
    )
    expect(bindRes.status).toBe(200)

    // 已绑定设备再次心跳：不再计入未注册
    const hbA2 = await postJson(app, '/api/devices/heartbeat', {
      deviceId: DEVICE_A,
      coldStart: false,
    })
    expect(hbA2.status).toBe(200)

    const meRes = await app.request('/api/me', { headers: auth(user1.token) })
    expect(meRes.status).toBe(200)
    expect(((await meRes.json()) as { user: { email: string } }).user.email).toBe(
      'user1@example.com',
    )

    const user2 = await login(app, 'user2@example.com')
    const admin = await login(app, 'admin@example.com')
    expect(admin.user.isAdmin).toBe(true)

    // 非管理员无法访问管理端接口
    const forbiddenRes = await app.request('/api/admin/overview', { headers: auth(user1.token) })
    expect(forbiddenRes.status).toBe(403)
    const anonRes = await app.request('/api/admin/overview')
    expect(anonRes.status).toBe(401)

    // 概览
    const overviewRes = await app.request('/api/admin/overview', { headers: auth(admin.token) })
    expect(overviewRes.status).toBe(200)
    const overview = (await overviewRes.json()) as {
      users: { total: number; active: number }
      sessions: { active: number }
      devices: { total: number; registered: number; unregistered: number }
      ipBuckets: { total: number; hitsTotal: number }
    }
    expect(overview.users.total).toBe(3)
    expect(overview.users.active).toBe(3)
    expect(overview.sessions.active).toBe(3)
    expect(overview.devices).toMatchObject({ total: 2, registered: 1, unregistered: 1 })
    expect(overview.ipBuckets).toMatchObject({ total: 1, hitsTotal: 1 })

    // 注册用户列表与搜索
    const usersRes = await app.request('/api/admin/users?q=USER1', { headers: auth(admin.token) })
    expect(usersRes.status).toBe(200)
    const usersBody = (await usersRes.json()) as {
      total: number
      items: Array<{ userId: string; email: string; deviceCount: number; launches: number }>
    }
    expect(usersBody.total).toBe(1)
    expect(usersBody.items[0]).toMatchObject({
      email: 'user1@example.com',
      deviceCount: 1,
      launches: 1,
    })

    // 用户详情
    const detailRes = await app.request(`/api/admin/users/${user1.user.userId}`, {
      headers: auth(admin.token),
    })
    expect(detailRes.status).toBe(200)
    const detail = (await detailRes.json()) as {
      item: {
        userId: string
        devices: Array<{ _id: string }>
        sessions: Array<{ id: string; active: boolean; deviceId?: string }>
      }
    }
    expect(detail.item.devices.map((d) => d._id)).toEqual([DEVICE_A])
    expect(detail.item.sessions).toHaveLength(1)
    expect(detail.item.sessions[0]).toMatchObject({ active: true, deviceId: DEVICE_A })

    // 会话管理：列出有效会话并踢下线用户 2
    const sessionsRes = await app.request('/api/admin/sessions?activeOnly=1', {
      headers: auth(admin.token),
    })
    expect(sessionsRes.status).toBe(200)
    const sessionsBody = (await sessionsRes.json()) as {
      total: number
      items: Array<{ id: string; email: string | null; active: boolean }>
    }
    expect(sessionsBody.total).toBe(3)
    const user2Session = sessionsBody.items.find((s) => s.email === 'user2@example.com')
    expect(user2Session).toBeTruthy()
    const kickRes = await app.request(`/api/admin/sessions/${user2Session!.id}`, {
      method: 'DELETE',
      headers: auth(admin.token),
    })
    expect(kickRes.status).toBe(200)
    const me2Res = await app.request('/api/me', { headers: auth(user2.token) })
    expect(me2Res.status).toBe(401)

    // 禁用用户 1：撤销会话并拒绝再次登录
    const disableRes = await app.request(`/api/admin/users/${user1.user.userId}`, {
      method: 'PATCH',
      headers: auth(admin.token, { 'content-type': 'application/json' }),
      body: JSON.stringify({ status: 'disabled' }),
    })
    expect(disableRes.status).toBe(200)
    const disabledDetail = (await disableRes.json()) as {
      item: { status: string; activeSessions: number; sessions: unknown[] }
    }
    expect(disabledDetail.item.status).toBe('disabled')
    expect(disabledDetail.item.activeSessions).toBe(0)

    const me1Res = await app.request('/api/me', { headers: auth(user1.token) })
    expect(me1Res.status).toBe(401)

    const disabledCode = await issueCodeDirect(db, config, 'user1@example.com')
    const disabledLogin = await postJson(app, '/api/auth/login', {
      email: 'user1@example.com',
      code: disabledCode,
    })
    expect(disabledLogin.status).toBe(403)

    // 管理员不能禁用/删除自己
    const selfDisable = await app.request(`/api/admin/users/${admin.user.userId}`, {
      method: 'PATCH',
      headers: auth(admin.token, { 'content-type': 'application/json' }),
      body: JSON.stringify({ status: 'disabled' }),
    })
    expect(selfDisable.status).toBe(400)
    const selfDelete = await app.request(`/api/admin/users/${admin.user.userId}`, {
      method: 'DELETE',
      headers: auth(admin.token),
    })
    expect(selfDelete.status).toBe(400)

    // 启用用户 1 后可再次登录
    const enableRes = await app.request(`/api/admin/users/${user1.user.userId}`, {
      method: 'PATCH',
      headers: auth(admin.token, { 'content-type': 'application/json' }),
      body: JSON.stringify({ status: 'active' }),
    })
    expect(enableRes.status).toBe(200)
    const enabledCode = await issueCodeDirect(db, config, 'user1@example.com')
    const enabledLogin = await postJson(app, '/api/auth/login', {
      email: 'user1@example.com',
      code: enabledCode,
    })
    expect(enabledLogin.status).toBe(200)
    const user1Again = (await enabledLogin.json()) as { token: string }

    // 删除用户 1：解绑设备，设备回到未注册列表，会话失效
    const deleteRes = await app.request(`/api/admin/users/${user1.user.userId}`, {
      method: 'DELETE',
      headers: auth(admin.token),
    })
    expect(deleteRes.status).toBe(200)
    expect((await deleteRes.json()) as { unboundDevices: number }).toMatchObject({
      unboundDevices: 1,
    })

    const me1Again = await app.request('/api/me', { headers: auth(user1Again.token) })
    expect(me1Again.status).toBe(401)

    const usersAfter = await app.request('/api/admin/users?q=user1', { headers: auth(admin.token) })
    expect(((await usersAfter.json()) as { total: number }).total).toBe(0)

    const registeredDevices = await app.request(
      `/api/admin/devices?scope=registered&q=${DEVICE_A}`,
      {
        headers: auth(admin.token),
      },
    )
    expect(((await registeredDevices.json()) as { total: number }).total).toBe(0)

    const unregisteredDevices = await app.request(
      '/api/admin/devices?scope=unregistered&q=11111111',
      {
        headers: auth(admin.token),
      },
    )
    const unregisteredBody = (await unregisteredDevices.json()) as {
      total: number
      items: Array<{ _id: string; registered: boolean; userId?: string }>
    }
    expect(unregisteredBody.total).toBe(1)
    expect(unregisteredBody.items[0]).toMatchObject({ _id: DEVICE_A, registered: false })
    expect(unregisteredBody.items[0].userId).toBeUndefined()

    // 删除设备记录与 IP 兜底记录
    const deleteDevice = await app.request(`/api/admin/devices/${DEVICE_B}`, {
      method: 'DELETE',
      headers: auth(admin.token),
    })
    expect(deleteDevice.status).toBe(200)

    const ipRes = await app.request('/api/admin/ip-buckets', { headers: auth(admin.token) })
    expect(ipRes.status).toBe(200)
    const ipBody = (await ipRes.json()) as {
      total: number
      items: Array<{ _id: string; hits: number }>
    }
    expect(ipBody.total).toBe(1)
    expect(ipBody.items[0]?.hits).toBe(1)
    const ipId = ipBody.items[0]!._id

    const deleteIp = await app.request(`/api/admin/ip-buckets/${ipId}`, {
      method: 'DELETE',
      headers: auth(admin.token),
    })
    expect(deleteIp.status).toBe(200)
    const ipAfter = await app.request('/api/admin/ip-buckets', { headers: auth(admin.token) })
    expect(((await ipAfter.json()) as { total: number }).total).toBe(0)
  })
})

function basePolicyInput() {
  return {
    push: {
      enabled: true,
      defaultChannel: 'stable',
      checkIntervalHours: 4,
      autoCheckDefault: true,
      silentInstallDefault: false,
      channels: {
        stable: {
          enabled: true,
          latestVersion: '0.3.8',
          notes: 'stable 更新说明',
          publishedAt: '2026-12-19T00:00:00.000Z',
          rolloutPercent: 100,
        },
        beta: {
          enabled: false,
          latestVersion: '0.4.0-beta.1',
          rolloutPercent: 100,
        },
      },
    },
    force: {
      enabled: false,
      channels: { stable: { minVersion: '0.3.6' }, beta: {} },
      platforms: { win32: { x64: { minVersion: '0.3.7' }, arm64: {} } },
      blockedVersions: ['0.3.7'],
    },
  } as {
    push: {
      enabled: boolean
      defaultChannel: 'stable' | 'beta'
      checkIntervalHours: number
      autoCheckDefault: boolean
      silentInstallDefault: boolean
      channels: Record<
        'stable' | 'beta',
        {
          enabled: boolean
          latestVersion?: string
          notes?: string
          publishedAt?: string
          rolloutPercent: number
        }
      >
    }
    force: {
      enabled: boolean
      channels: Record<'stable' | 'beta', { minVersion?: string }>
      platforms?: Record<string, Record<string, { minVersion?: string } | undefined>>
      blockedVersions: string[]
    }
  }
}

describe('更新管理：策略、发布与受影响设备预览', () => {
  it('管理端读取默认策略、保存校验与客户端策略解析', async () => {
    const { app, db } = setup()
    const token = await adminToken(app)

    // 未登录不可访问
    const anon = await app.request('/api/admin/update-policy')
    expect(anon.status).toBe(401)

    // 未保存过：返回默认策略，强制更新默认关闭
    const defaultsRes = await app.request('/api/admin/update-policy', { headers: auth(token) })
    expect(defaultsRes.status).toBe(200)
    const defaults = (await defaultsRes.json()) as { item: UpdatePolicy }
    expect(defaults.item.force.enabled).toBe(false)
    expect(defaults.item.push.defaultChannel).toBe('stable')
    expect(defaults.item.push.channels.stable.enabled).toBe(true)
    expect(defaults.item.push.channels.beta.enabled).toBe(false)
    expect(defaults.item.force.blockedVersions).toEqual([])
    expect(defaults.item.updatedAt).toBe(new Date(0).toISOString())

    // 校验失败：非法版本号
    const badVersion = basePolicyInput()
    badVersion.push.channels.stable.latestVersion = 'not-a-version'
    const r1 = await putJson(app, '/api/admin/update-policy', badVersion, auth(token))
    expect(r1.status).toBe(400)
    expect(((await r1.json()) as { error: { code: string } }).error.code).toBe('invalid_request')

    // 校验失败：通道 minVersion 高于 latestVersion
    const aboveChannelLatest = basePolicyInput()
    aboveChannelLatest.force.channels.stable.minVersion = '0.9.0'
    const r2 = await putJson(app, '/api/admin/update-policy', aboveChannelLatest, auth(token))
    expect(r2.status).toBe(400)

    // 校验失败：平台/架构 minVersion 高于两通道最高 latestVersion
    const abovePlatformLatest = basePolicyInput()
    abovePlatformLatest.force.platforms!.win32!.x64!.minVersion = '0.5.0'
    const r3 = await putJson(app, '/api/admin/update-policy', abovePlatformLatest, auth(token))
    expect(r3.status).toBe(400)

    // 校验失败：非法发布日期、非法 blockedVersions、非法 rollout 与检查间隔
    const badDate = basePolicyInput()
    badDate.push.channels.stable.publishedAt = 'not-a-date'
    expect((await putJson(app, '/api/admin/update-policy', badDate, auth(token))).status).toBe(400)

    const badBlocked = basePolicyInput()
    badBlocked.force.blockedVersions = ['bad']
    expect((await putJson(app, '/api/admin/update-policy', badBlocked, auth(token))).status).toBe(
      400,
    )

    const badRollout = basePolicyInput()
    badRollout.push.channels.stable.rolloutPercent = 50.5
    expect((await putJson(app, '/api/admin/update-policy', badRollout, auth(token))).status).toBe(
      400,
    )

    const badInterval = basePolicyInput()
    badInterval.push.checkIntervalHours = 0
    expect((await putJson(app, '/api/admin/update-policy', badInterval, auth(token))).status).toBe(
      400,
    )

    // 保存成功：updatedBy 为管理员邮箱，写入数据库
    const payload = basePolicyInput()
    const putRes = await putJson(app, '/api/admin/update-policy', payload, auth(token))
    expect(putRes.status).toBe(200)
    const saved = (await putRes.json()) as { ok: boolean; item: UpdatePolicy }
    expect(saved.ok).toBe(true)
    expect(saved.item.updatedBy).toBe('admin@example.com')
    expect(new Date(saved.item.updatedAt).getTime()).toBeGreaterThan(0)
    expect(saved.item.push.channels.stable.latestVersion).toBe('0.3.8')
    expect(saved.item.push.channels.stable.notes).toBe('stable 更新说明')
    expect(saved.item.force.platforms.win32?.x64?.minVersion).toBe('0.3.7')
    expect(saved.item.force.blockedVersions).toEqual(['0.3.7'])

    const stored = await db.get<UpdatePolicyDoc>(COLLECTIONS.settings, 'update_policy')
    expect(stored?.updatedBy).toBe('admin@example.com')
    expect(stored?.push?.channels.stable.latestVersion).toBe('0.3.8')

    // 保存后立即读取公开策略：缓存已刷新，force 关闭时不要求强更
    const pubRes = await app.request(
      '/api/updates/policy?channel=beta&platform=win32&arch=x64&currentVersion=0.3.5&deviceId=' +
        DEVICE_A,
    )
    expect(pubRes.status).toBe(200)
    const pub1 = (await pubRes.json()) as {
      updatedAt: string
      channel: string
      push: {
        enabled: boolean
        checkIntervalHours: number
        latestVersion: string | null
        notes: string
        rolloutPercent: number
        rolloutEligible: boolean
      }
      force: {
        required: boolean
        minVersion: string | null
        reason: string | null
        silent: boolean
        installOnQuit: boolean
      }
    }
    // beta 通道未启用 → 回落 stable
    expect(pub1.channel).toBe('stable')
    expect(pub1.push).toMatchObject({
      enabled: true,
      checkIntervalHours: 4,
      latestVersion: '0.3.8',
      notes: 'stable 更新说明',
      rolloutPercent: 100,
      rolloutEligible: true,
    })
    expect(pub1.force).toMatchObject({
      required: false,
      minVersion: null,
      reason: null,
      silent: true,
      installOnQuit: true,
    })

    // ETag/If-None-Match 命中返回 304
    const etag = pubRes.headers.get('etag')
    expect(etag).toBe(pub1.updatedAt)
    expect(pubRes.headers.get('cache-control')).toContain('max-age=60')
    const notModified = await app.request('/api/updates/policy', {
      headers: { 'if-none-match': `W/"${etag}"` },
    })
    expect(notModified.status).toBe(304)

    // 开启强制更新后，按“通道 + 平台 + 架构”解析阈值与兜底标记
    const forceOn = basePolicyInput()
    forceOn.force.enabled = true
    forceOn.push.defaultChannel = 'beta'
    forceOn.push.channels.beta.enabled = true
    const forcePut = await putJson(app, '/api/admin/update-policy', forceOn, auth(token))
    expect(forcePut.status).toBe(200)

    // 1) 低于通道阈值（0.3.6）：强更命中
    const below = (await (
      await app.request('/api/updates/policy?channel=stable&currentVersion=0.3.5&platform=win32')
    ).json()) as { force: { required: boolean; minVersion: string | null; reason: string | null } }
    expect(below.force).toMatchObject({
      required: true,
      minVersion: '0.3.6',
      reason: 'below-min-version',
    })

    // 2) 平台+架构阈值（0.3.7）更严格：0.3.6 在 win32/x64 下命中强更
    const platformStricter = (await (
      await app.request(
        '/api/updates/policy?channel=stable&currentVersion=0.3.6&platform=win32&arch=x64',
      )
    ).json()) as { force: { required: boolean; minVersion: string | null; reason: string | null } }
    expect(platformStricter.force).toMatchObject({
      required: true,
      minVersion: '0.3.7',
      reason: 'below-min-version',
    })

    // 3) win32/arm64 无平台覆写阈值：0.3.6 不低于通道阈值，不强更
    const arm64Ok = (await (
      await app.request(
        '/api/updates/policy?channel=stable&currentVersion=0.3.6&platform=win32&arch=arm64',
      )
    ).json()) as { force: { required: boolean; minVersion: string | null; reason: string | null } }
    expect(arm64Ok.force).toMatchObject({ required: false, minVersion: '0.3.6', reason: null })

    // 4) 命中黑名单版本
    const blocked = (await (
      await app.request(
        '/api/updates/policy?channel=stable&currentVersion=0.3.7&platform=win32&arch=arm64',
      )
    ).json()) as { force: { required: boolean; reason: string | null } }
    expect(blocked.force).toMatchObject({ required: true, reason: 'blocked-version' })

    // 5) 非法 currentVersion 不触发强更
    const unknownCurrent = (await (
      await app.request('/api/updates/policy?channel=stable&currentVersion=abc')
    ).json()) as { force: { required: boolean } }
    expect(unknownCurrent.force.required).toBe(false)

    // 6) beta 已启用且为默认通道：返回 beta 的最新版本
    const betaDefault = (await (await app.request('/api/updates/policy?channel=beta')).json()) as {
      channel: string
      push: { latestVersion: string | null }
    }
    expect(betaDefault.channel).toBe('beta')
    expect(betaDefault.push.latestVersion).toBe('0.4.0-beta.1')
  })

  it('CI 发布接口：鉴权、只更新目标通道且不改强制更新配置', async () => {
    // 未配置 RELEASE_TOKEN：发布接口禁用
    const disabledEnv = setup()
    const disabled = await postJson(
      disabledEnv.app,
      '/api/updates/publish',
      { channel: 'stable', version: '0.3.8' },
      { 'x-release-token': 'anything' },
    )
    expect(disabled.status).toBe(403)

    const { app } = setup({ RELEASE_TOKEN: 'test-release-token' })
    const token = await adminToken(app)

    const initial = basePolicyInput()
    initial.force.enabled = true
    const saveRes = await putJson(app, '/api/admin/update-policy', initial, auth(token))
    expect(saveRes.status).toBe(200)
    const before = ((await saveRes.json()) as { item: UpdatePolicy }).item

    // 缺少令牌 / 令牌错误
    const missing = await postJson(app, '/api/updates/publish', {
      channel: 'stable',
      version: '0.3.9',
    })
    expect(missing.status).toBe(403)
    const wrong = await postJson(
      app,
      '/api/updates/publish',
      { channel: 'stable', version: '0.3.9' },
      { 'x-release-token': 'wrong-token' },
    )
    expect(wrong.status).toBe(403)

    // 发布成功
    const publishRes = await postJson(
      app,
      '/api/updates/publish',
      {
        channel: 'stable',
        version: '0.3.9',
        notes: 'CI 发布说明',
        publishedAt: '2026-12-20T00:00:00.000Z',
        rolloutPercent: 20,
      },
      { 'x-release-token': 'test-release-token' },
    )
    expect(publishRes.status).toBe(200)
    const published = (await publishRes.json()) as {
      ok: boolean
      channel: string
      latestVersion: string | null
      updatedAt: string
    }
    expect(published).toMatchObject({ ok: true, channel: 'stable', latestVersion: '0.3.9' })
    expect(new Date(published.updatedAt).getTime()).toBeGreaterThan(0)

    // 只更新 stable 通道的推送字段，beta 与强更配置保持不变
    const afterRes = await app.request('/api/admin/update-policy', { headers: auth(token) })
    const after = ((await afterRes.json()) as { item: UpdatePolicy }).item
    expect(after.push.channels.stable).toMatchObject({
      enabled: true,
      latestVersion: '0.3.9',
      notes: 'CI 发布说明',
      publishedAt: '2026-12-20T00:00:00.000Z',
      rolloutPercent: 20,
    })
    expect(after.push.channels.beta).toEqual(before.push.channels.beta)
    expect(after.force).toEqual(before.force)
    expect(after.updatedBy).toBe('ci')

    // 非法发布参数
    const badVersion = await postJson(
      app,
      '/api/updates/publish',
      { channel: 'stable', version: 'abc' },
      { 'x-release-token': 'test-release-token' },
    )
    expect(badVersion.status).toBe(400)
    const badChannel = await postJson(
      app,
      '/api/updates/publish',
      { channel: 'nightly', version: '0.3.9' },
      { 'x-release-token': 'test-release-token' },
    )
    expect(badChannel.status).toBe(400)
    const badRollout = await postJson(
      app,
      '/api/updates/publish',
      { channel: 'stable', version: '0.3.9', rolloutPercent: 120 },
      { 'x-release-token': 'test-release-token' },
    )
    expect(badRollout.status).toBe(400)
  })

  it('站点信息读取策略摘要：版本、强更最低版本、更新说明与下载地址', async () => {
    const { app } = setup()
    const token = await adminToken(app)

    // 未保存策略：回落环境变量配置
    const metaDefaultRes = await app.request('/api/site/meta')
    expect(metaDefaultRes.status).toBe(200)
    const metaDefault = (await metaDefaultRes.json()) as {
      latestVersion: string | null
      minVersion: string | null
      releaseNotes: string | null
      downloadUrl: string | null
    }
    expect(metaDefault).toMatchObject({
      latestVersion: null,
      minVersion: null,
      releaseNotes: null,
      downloadUrl: 'https://dl.jjkllll.top/easyoffice/',
    })

    // 保存策略后：latestVersion / releaseNotes 来自默认通道，force 关闭时 minVersion 为 null
    const payload = basePolicyInput()
    expect((await putJson(app, '/api/admin/update-policy', payload, auth(token))).status).toBe(200)
    const meta1 = (await (await app.request('/api/site/meta')).json()) as {
      version: string | null
      latestVersion: string | null
      minVersion: string | null
      releaseNotes: string | null
    }
    expect(meta1).toMatchObject({
      version: '0.3.8',
      latestVersion: '0.3.8',
      minVersion: null,
      releaseNotes: 'stable 更新说明',
    })

    // 开启强更：minVersion 取通道最低版本
    payload.force.enabled = true
    expect((await putJson(app, '/api/admin/update-policy', payload, auth(token))).status).toBe(200)
    const meta2 = (await (await app.request('/api/site/meta')).json()) as {
      minVersion: string | null
    }
    expect(meta2.minVersion).toBe('0.3.6')
  })

  it('受影响设备预览：semver 比较、未知版本、缺少架构与参数校验', async () => {
    const { app } = setup()
    const token = await adminToken(app)

    // 未登录不可访问
    expect((await app.request('/api/admin/update-policy/preview?minVersion=0.3.8')).status).toBe(
      401,
    )

    const devices = [
      {
        id: '33333333-3333-4333-8333-333333333333',
        appVersion: '0.3.5',
        platform: 'win32',
        arch: 'x64',
      },
      {
        id: '44444444-4444-4444-8444-444444444444',
        appVersion: '0.3.8',
        platform: 'win32',
        arch: 'x64',
      },
      {
        id: '55555555-5555-4555-8555-555555555555',
        appVersion: '0.3.2',
        platform: 'darwin',
        arch: 'arm64',
      },
      { id: '66666666-6666-4666-8666-666666666666', appVersion: '0.3.1', platform: 'win32' },
      {
        id: '77777777-7777-4777-8777-777777777777',
        appVersion: 'not-semver',
        platform: 'win32',
        arch: 'x64',
      },
    ]
    for (const d of devices) {
      const res = await postJson(app, '/api/devices/heartbeat', {
        deviceId: d.id,
        appVersion: d.appVersion,
        platform: d.platform,
        ...(d.arch ? { arch: d.arch } : {}),
      })
      expect(res.status).toBe(200)
    }

    // 指定平台 + 架构：仅统计匹配设备，缺架构与非法版本单独计数
    const filteredRes = await app.request(
      '/api/admin/update-policy/preview?minVersion=0.3.8&channel=stable&platform=win32&arch=x64',
      { headers: auth(token) },
    )
    expect(filteredRes.status).toBe(200)
    expect(await filteredRes.json()).toMatchObject({
      minVersion: '0.3.8',
      channel: 'stable',
      platform: 'win32',
      arch: 'x64',
      totalDevices: 5,
      scanned: 5,
      affected: 1,
      unknownVersion: 1,
      missingArch: 1,
      truncated: false,
    })

    // 不限平台与架构：低于阈值的全部计入
    const allRes = await app.request('/api/admin/update-policy/preview?minVersion=0.3.8', {
      headers: auth(token),
    })
    expect(allRes.status).toBe(200)
    expect(await allRes.json()).toMatchObject({
      channel: 'stable',
      platform: null,
      arch: null,
      totalDevices: 5,
      affected: 3,
      unknownVersion: 1,
      missingArch: 0,
      truncated: false,
    })

    // 参数校验
    const missingMin = await app.request('/api/admin/update-policy/preview', {
      headers: auth(token),
    })
    expect(missingMin.status).toBe(400)
    const badChannel = await app.request(
      '/api/admin/update-policy/preview?minVersion=0.3.8&channel=nightly',
      { headers: auth(token) },
    )
    expect(badChannel.status).toBe(400)
    const badPlatform = await app.request(
      '/api/admin/update-policy/preview?minVersion=0.3.8&platform=android',
      { headers: auth(token) },
    )
    expect(badPlatform.status).toBe(400)
    const badArch = await app.request(
      '/api/admin/update-policy/preview?minVersion=0.3.8&arch=mips',
      {
        headers: auth(token),
      },
    )
    expect(badArch.status).toBe(400)
    const badVersion = await app.request('/api/admin/update-policy/preview?minVersion=abc', {
      headers: auth(token),
    })
    expect(badVersion.status).toBe(400)
  })

  it('心跳落库记录客户端架构 arch 与系统版本', async () => {
    const { app, db } = setup()
    const res = await postJson(app, '/api/devices/heartbeat', {
      deviceId: DEVICE_A,
      appVersion: '0.3.8',
      platform: 'win32',
      arch: 'arm64',
      osVersion: 'Windows 11',
      coldStart: true,
    })
    expect(res.status).toBe(200)
    const doc = await db.get<DeviceDoc>(COLLECTIONS.devices, DEVICE_A)
    expect(doc).toMatchObject({
      arch: 'arm64',
      platform: 'win32',
      lastVersion: '0.3.8',
      osVersion: 'Windows 11',
    })
  })
})

describe('管理端数据标签页接口', () => {
  it('集合列表、分页查看、整份修改（含删字段）、新建与删除', async () => {
    const { app, db } = setup()
    const token = await adminToken(app)

    // 未登录拒绝
    expect((await app.request('/api/admin/data/collections')).status).toBe(401)

    const colsRes = await app.request('/api/admin/data/collections', { headers: auth(token) })
    expect(colsRes.status).toBe(200)
    const cols = (await colsRes.json()) as {
      items: { name: string; table: string; count: number }[]
    }
    expect(cols.items.map((item) => item.name)).toContain('users')
    expect(cols.items.map((item) => item.name)).toContain('settings')
    // 集合名映射到数据库真实表名 eo_*
    expect(cols.items.find((item) => item.name === 'users')?.table).toBe('eo_users')
    expect(cols.items.find((item) => item.name === 'settings')?.table).toBe('eo_settings')

    // 未知集合名被拒绝
    expect((await app.request('/api/admin/data/nope', { headers: auth(token) })).status).toBe(400)

    // 新建文档
    const create = await postJson(
      app,
      '/api/admin/data/prices',
      { id: 'test-model', data: { active: true, costInPerM: 1000, note: 'x' } },
      auth(token),
    )
    expect(create.status).toBe(201)
    expect(((await create.json()) as { item: Record<string, unknown> }).item).toMatchObject({
      _id: 'test-model',
      active: true,
    })
    const dup = await postJson(
      app,
      '/api/admin/data/prices',
      { id: 'test-model', data: {} },
      auth(token),
    )
    expect(dup.status).toBe(409)

    // 分页 + 按 _id 搜索
    const list = await app.request('/api/admin/data/prices?page=1&limit=10&q=test-model', {
      headers: auth(token),
    })
    expect(list.status).toBe(200)
    const listBody = (await list.json()) as {
      total: number
      table: string
      items: { _id: string }[]
    }
    expect(listBody.total).toBe(1)
    expect(listBody.table).toBe('eo_prices')
    expect(listBody.items[0]?._id).toBe('test-model')

    const getOne = await app.request('/api/admin/data/prices/item?id=test-model', {
      headers: auth(token),
    })
    expect(getOne.status).toBe(200)

    // 整份替换：删除 note 字段、修改 active
    const put = await putJson(
      app,
      '/api/admin/data/prices/item',
      { id: 'test-model', data: { active: false, costInPerM: 2000 } },
      auth(token),
    )
    expect(put.status).toBe(200)
    const updated = (await put.json()) as { item: Record<string, unknown> }
    expect(updated.item).toMatchObject({ _id: 'test-model', active: false, costInPerM: 2000 })
    expect('note' in updated.item).toBe(false)
    const stored = await db.get<Record<string, unknown>>(COLLECTIONS.prices, 'test-model')
    expect(stored?.note).toBeUndefined()

    // 参数校验与 404
    expect(
      (
        await putJson(
          app,
          '/api/admin/data/prices/item',
          { id: 'test-model', data: [1, 2] },
          auth(token),
        )
      ).status,
    ).toBe(400)
    expect(
      (await putJson(app, '/api/admin/data/prices/item', { id: '', data: {} }, auth(token))).status,
    ).toBe(400)
    expect(
      (await putJson(app, '/api/admin/data/prices/item', { id: 'nope', data: {} }, auth(token)))
        .status,
    ).toBe(404)

    // 删除
    const del = await app.request('/api/admin/data/prices/item?id=test-model', {
      method: 'DELETE',
      headers: auth(token),
    })
    expect(del.status).toBe(200)
    expect(await db.get(COLLECTIONS.prices, 'test-model')).toBeNull()
    expect(
      (
        await app.request('/api/admin/data/prices/item?id=test-model', {
          method: 'DELETE',
          headers: auth(token),
        })
      ).status,
    ).toBe(404)
  })

  it('通过数据接口修改 settings/update_policy 后策略缓存立即失效', async () => {
    const { app } = setup()
    const token = await adminToken(app)
    const makeDoc = (latestVersion: string) => ({
      updatedAt: '2026-12-20T00:00:00.000Z',
      push: {
        enabled: true,
        defaultChannel: 'stable',
        checkIntervalHours: 4,
        autoCheckDefault: true,
        silentInstallDefault: false,
        channels: {
          stable: { enabled: true, latestVersion, rolloutPercent: 100 },
          beta: { enabled: false, rolloutPercent: 100 },
        },
      },
      force: { enabled: false, channels: {}, platforms: {}, blockedVersions: [] },
    })

    const create = await postJson(
      app,
      '/api/admin/data/settings',
      { id: 'update_policy', data: makeDoc('0.3.8') },
      auth(token),
    )
    expect(create.status).toBe(201)
    const policy1 = (await (
      await app.request('/api/updates/policy?currentVersion=0.3.7')
    ).json()) as { push: { latestVersion: string | null } }
    expect(policy1.push.latestVersion).toBe('0.3.8')

    const put = await putJson(
      app,
      '/api/admin/data/settings/item',
      { id: 'update_policy', data: makeDoc('0.3.9') },
      auth(token),
    )
    expect(put.status).toBe(200)
    const policy2 = (await (
      await app.request('/api/updates/policy?currentVersion=0.3.7')
    ).json()) as { push: { latestVersion: string | null } }
    expect(policy2.push.latestVersion).toBe('0.3.9')
  })
})

describe('免费 Token 目录', () => {
  const makeProvider = (id: string, extra: Record<string, unknown> = {}) => ({
    id,
    name: `提供方 ${id}`,
    region: 'cn',
    directInCn: true,
    claimMode: 'manual-key',
    protocol: 'openai-compatible',
    baseUrl: 'https://api.example.com/v1',
    website: 'https://example.com',
    claimUrl: 'https://example.com/keys',
    models: ['free-model-1'],
    defaultModel: 'free-model-1',
    freeTier: '免费额度',
    steps: ['第一步'],
    notes: '',
    tags: ['chat'],
    enabled: true,
    sortOrder: 1,
    ...extra,
  })

  it('公开目录：默认来源、ETag/304 与按客户端版本过滤', async () => {
    const { app } = setup()
    const res = await app.request('/api/free-tokens/catalog')
    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toContain('max-age=60')
    const body = (await res.json()) as {
      title: string
      updatedBy?: string
      providers: { id: string; region: string; directInCn: boolean }[]
    }
    expect(body.title).toBe('免费 Token')
    expect(body.updatedBy).toBeUndefined()
    const ids = body.providers.map((p) => p.id)
    expect(ids).toEqual(
      expect.arrayContaining(['siliconflow', 'zhipu', 'modelscope', 'gemini', 'groq']),
    )
    expect(body.providers.find((p) => p.id === 'siliconflow')).toMatchObject({
      region: 'cn',
      directInCn: true,
    })
    expect(body.providers.find((p) => p.id === 'gemini')).toMatchObject({
      region: 'intl',
      directInCn: false,
    })

    const etag = res.headers.get('etag')
    expect(etag).toBeTruthy()
    const notModified = await app.request('/api/free-tokens/catalog', {
      headers: { 'if-none-match': etag! },
    })
    expect(notModified.status).toBe(304)
  })

  it('管理端读写：校验、持久化、缓存刷新与 minAppVersion 过滤', async () => {
    const { app, db } = setup()
    expect((await app.request('/api/admin/free-tokens/catalog')).status).toBe(401)
    const token = await adminToken(app)
    const adminGet = await app.request('/api/admin/free-tokens/catalog', {
      headers: auth(token),
    })
    expect(adminGet.status).toBe(200)
    const initial = ((await adminGet.json()) as { item: { providers: unknown[] } }).item
    expect(initial.providers.length).toBe(5)

    // baseUrl 非 HTTPS 被拒
    const badBase = {
      title: '免费 Token',
      intro: '介绍',
      announcement: '',
      providers: [makeProvider('p1', { baseUrl: 'http://insecure.example.com/v1' })],
    }
    expect(
      (await putJson(app, '/api/admin/free-tokens/catalog', badBase, auth(token))).status,
    ).toBe(400)

    // id 重复被拒
    const dup = {
      title: '免费 Token',
      intro: '介绍',
      announcement: '',
      providers: [makeProvider('dup'), makeProvider('dup')],
    }
    expect((await putJson(app, '/api/admin/free-tokens/catalog', dup, auth(token))).status).toBe(
      400,
    )

    // 空提供方列表被拒
    const empty = { title: '免费 Token', intro: '介绍', announcement: '', providers: [] }
    expect((await putJson(app, '/api/admin/free-tokens/catalog', empty, auth(token))).status).toBe(
      400,
    )

    const payload = {
      title: '免费 Token 测试',
      intro: '测试介绍',
      announcement: '测试公告',
      providers: [
        makeProvider('p1', { minAppVersion: '9.0.0', sortOrder: 2, models: ['free-a', 'free-b'] }),
        makeProvider('p2', { name: '第二个提供方', sortOrder: 1 }),
      ],
    }
    const putRes = await putJson(app, '/api/admin/free-tokens/catalog', payload, auth(token))
    expect(putRes.status).toBe(200)
    const saved = (await putRes.json()) as {
      ok: boolean
      item: { updatedBy: string; updatedAt: string; providers: { id: string }[] }
    }
    expect(saved.ok).toBe(true)
    expect(saved.item.updatedBy).toBe('admin@example.com')
    expect(new Date(saved.item.updatedAt).getTime()).toBeGreaterThan(0)
    // 保存时按 sortOrder 排序
    expect(saved.item.providers.map((p) => p.id)).toEqual(['p2', 'p1'])

    const stored = await db.get<Record<string, unknown>>(COLLECTIONS.settings, 'free_token_catalog')
    expect(stored?.title).toBe('免费 Token 测试')
    expect((stored?.providers as { id: string }[]).map((p) => p.id)).toEqual(['p2', 'p1'])

    // 公开接口立即读到新内容（缓存已刷新），不带 updatedBy
    const pub = await app.request('/api/free-tokens/catalog')
    const pubBody = (await pub.json()) as {
      title: string
      announcement: string
      updatedBy?: string
      providers: { id: string; models: string[] }[]
    }
    expect(pubBody.title).toBe('免费 Token 测试')
    expect(pubBody.announcement).toBe('测试公告')
    expect(pubBody.updatedBy).toBeUndefined()
    expect(pubBody.providers.map((p) => p.id)).toEqual(['p2', 'p1'])
    expect(pubBody.providers.find((p) => p.id === 'p1')?.models).toEqual(['free-a', 'free-b'])

    // 客户端版本低于 minAppVersion 的条目不下发；不带 appVersion 则全部下发
    const filtered = (await (
      await app.request('/api/free-tokens/catalog?appVersion=0.3.9')
    ).json()) as { providers: { id: string }[] }
    expect(filtered.providers.map((p) => p.id)).toEqual(['p2'])
    const all = (await (await app.request('/api/free-tokens/catalog')).json()) as {
      providers: { id: string }[]
    }
    expect(all.providers.map((p) => p.id)).toEqual(['p2', 'p1'])

    // 新 ETag 可命中 304
    const etag = pub.headers.get('etag')
    expect(etag).toBe(`"${saved.item.updatedAt}"`)
    expect(
      (await app.request('/api/free-tokens/catalog', { headers: { 'if-none-match': etag! } }))
        .status,
    ).toBe(304)
  })
})

describe('用户数据架构：顺序 id、注册 IP、使用次数/时间、登录态心跳归属', () => {
  it('新用户分配递增 seq、记录注册 IP 且不被后续登录覆盖，并初始化使用计数', async () => {
    const { app, db, config } = setup()
    const codeRes = await postJson(
      app,
      '/api/auth/code',
      { email: 'seq-one@example.com' },
      { 'x-real-ip': '10.0.0.1' },
    )
    expect(codeRes.status).toBe(200)
    const { devCode } = (await codeRes.json()) as { devCode: string }
    const loginRes = await postJson(
      app,
      '/api/auth/login',
      { email: 'seq-one@example.com', code: devCode },
      { 'x-real-ip': '10.0.0.1' },
    )
    expect(loginRes.status).toBe(200)
    const first = (await loginRes.json()) as {
      token: string
      user: {
        userId: string
        seq?: number
        registerIp?: string
        usageCount: number
        usageSec: number
      }
    }
    expect(typeof first.user.seq).toBe('number')
    expect(first.user.registerIp).toBe('10.0.0.1')
    expect(first.user.usageCount).toBe(0)
    expect(first.user.usageSec).toBe(0)
    const storedFirst = await db.get<Record<string, unknown>>(COLLECTIONS.users, first.user.userId)
    expect(storedFirst?.lastLoginIp).toBe('10.0.0.1')
    expect(storedFirst?.registerIp).toBe('10.0.0.1')

    // 60 秒内不能重发验证码，这里直接写入新验证码后从另一个 IP 登录
    const secondCode = await issueCodeDirect(db, config, 'seq-one@example.com', '654321')
    const loginRes2 = await postJson(
      app,
      '/api/auth/login',
      { email: 'seq-one@example.com', code: secondCode },
      { 'x-real-ip': '10.0.0.2' },
    )
    const second = (await loginRes2.json()) as { user: { registerIp?: string; seq?: number } }
    expect(second.user.registerIp).toBe('10.0.0.1')
    expect(second.user.seq).toBe(first.user.seq)
    const storedSecond = await db.get<Record<string, unknown>>(COLLECTIONS.users, first.user.userId)
    expect(storedSecond?.lastLoginIp).toBe('10.0.0.2')

    const other = await login(app, 'seq-two@example.com')
    const otherDoc = await db.get<{ seq?: number }>(COLLECTIONS.users, other.user.userId)
    expect(Number(otherDoc?.seq)).toBeGreaterThan(Number(first.user.seq))
  })

  it('心跳带有效 token 自动绑定设备并累加用户使用计数；无/坏 token 仍匿名不报错', async () => {
    const { app, db } = setup()
    const user = await login(app, 'hb-user@example.com')
    const deviceId = '88888888-8888-4888-8888-888888888888'

    const hb1 = await postJson(
      app,
      '/api/devices/heartbeat',
      { deviceId, appVersion: '0.3.8', platform: 'win32', arch: 'x64', coldStart: true },
      auth(user.token),
    )
    expect(hb1.status).toBe(200)
    const device = await db.get<{ userId?: string; boundAt?: Date; launches?: number }>(
      COLLECTIONS.devices,
      deviceId,
    )
    expect(device?.userId).toBe(user.user.userId)
    expect(device?.boundAt).toBeTruthy()
    const after1 = await db.get<{ usageCount?: number; usageSec?: number }>(
      COLLECTIONS.users,
      user.user.userId,
    )
    expect(after1).toMatchObject({ usageCount: 1, usageSec: 0 })

    const hb2 = await postJson(
      app,
      '/api/devices/heartbeat',
      { deviceId, appVersion: '0.3.8', platform: 'win32', arch: 'x64', coldStart: false },
      auth(user.token),
    )
    expect(hb2.status).toBe(200)
    const after2 = await db.get<{ usageCount?: number; usageSec?: number }>(
      COLLECTIONS.users,
      user.user.userId,
    )
    expect(after2?.usageCount).toBe(1)
    expect(Number(after2?.usageSec)).toBeGreaterThan(0)
    const deviceAfter = await db.get<{ heartbeats?: number; launches?: number }>(
      COLLECTIONS.devices,
      deviceId,
    )
    expect(deviceAfter?.heartbeats).toBe(2)
    expect(deviceAfter?.launches).toBe(1)

    const anonDevice = '99999999-9999-4999-8999-999999999999'
    const anon = await postJson(app, '/api/devices/heartbeat', {
      deviceId: anonDevice,
      coldStart: true,
    })
    expect(anon.status).toBe(200)
    const anonDoc = await db.get<{ userId?: string }>(COLLECTIONS.devices, anonDevice)
    expect(anonDoc?.userId).toBeUndefined()

    const badToken = await postJson(
      app,
      '/api/devices/heartbeat',
      { deviceId: '77777777-7777-4777-8777-777777777777', coldStart: true },
      auth('not-a-real-token'),
    )
    expect(badToken.status).toBe(200)
  })

  it('管理端用户列表/详情带 seq、注册 IP 与账号使用计数', async () => {
    const { app } = setup()
    const user = await login(app, 'adminview@example.com')
    const token = await adminToken(app)
    const listRes = await app.request('/api/admin/users?q=adminview', { headers: auth(token) })
    expect(listRes.status).toBe(200)
    const list = (await listRes.json()) as {
      items: {
        email: string
        seq?: number
        registerIp?: string
        usageCount: number
        usageSec: number
      }[]
    }
    const row = list.items.find((u) => u.email === 'adminview@example.com')
    expect(row?.seq).toBeTypeOf('number')
    expect(row?.registerIp).toBe('127.0.0.1')
    expect(row).toMatchObject({ usageCount: 0, usageSec: 0 })

    const detailRes = await app.request(`/api/admin/users/${user.user.userId}`, {
      headers: auth(token),
    })
    expect(detailRes.status).toBe(200)
    const detail = (await detailRes.json()) as { item: Record<string, unknown> }
    expect(detail.item.seq).toBeTypeOf('number')
    expect(detail.item.registerIp).toBe('127.0.0.1')
    expect(detail.item.usageCount).toBe(0)
  })

  it('老用户启动回填：补 seq 与注册 IP', async () => {
    const { db } = setup()
    const now = new Date()
    await db.insert(COLLECTIONS.users, {
      _id: 'u_legacy',
      email: 'legacy@example.com',
      status: 'active',
      createdAt: now,
      lastLoginAt: now,
      lastLoginIp: '10.9.9.9',
      loginCount: 2,
    })
    await backfillUserSeq(db)
    const legacy = await db.get<{ seq?: number; registerIp?: string }>(
      COLLECTIONS.users,
      'u_legacy',
    )
    expect(legacy?.seq).toBe(1)
    expect(legacy?.registerIp).toBe('10.9.9.9')
    await backfillUserSeq(db)
    expect((await db.get<{ seq?: number }>(COLLECTIONS.users, 'u_legacy'))?.seq).toBe(1)
  })
})

describe('会话永不过期 / 功能管理 / 云文件', () => {
  it('登录会话永不过期：expiresAt 过期也仍有效，主动退出后失效', async () => {
    const { app, db } = setup()
    const user = await login(app, 'never-expire@example.com')
    const session = (
      await db.query<{ _id: string }>(COLLECTIONS.sessions, { where: { userId: user.user.userId } })
    )[0]
    expect(session).toBeTruthy()
    // 模拟历史会话已过期（expiresAt 为过去时间）
    await db.update(COLLECTIONS.sessions, session!._id, {
      expiresAt: { $set: new Date(0).toISOString() },
    })
    await db.update(COLLECTIONS.sessions, session!._id, { expiresAt: '2000-01-01T00:00:00.000Z' })
    const me = await app.request('/api/me', { headers: auth(user.token) })
    expect(me.status).toBe(200)
    const meBody = (await me.json()) as { session: { neverExpires: boolean; expiresAt: unknown } }
    expect(meBody.session.neverExpires).toBe(true)
    // 主动退出后同一 token 失效
    const logout = await app.request('/api/auth/logout', {
      method: 'POST',
      headers: auth(user.token),
    })
    expect(logout.status).toBe(200)
    expect((await app.request('/api/me', { headers: auth(user.token) })).status).toBe(401)
  })

  it('功能管理：默认免费容量 10MB，管理端可改，非法值被拒', async () => {
    const { app } = setup()
    const token = await adminToken(app)
    const getRes = await app.request('/api/admin/feature-settings', { headers: auth(token) })
    expect(getRes.status).toBe(200)
    const initial = (await getRes.json()) as {
      item: { freeStorageBytes: number; uploadMaxBytes: number }
      cosConfigured: boolean
    }
    expect(initial.item.freeStorageBytes).toBe(10 * 1024 * 1024)
    expect(initial.item.uploadMaxBytes).toBe(10 * 1024 * 1024)
    expect(initial.cosConfigured).toBe(false)
    expect((await app.request('/api/admin/feature-settings')).status).toBe(401)

    const bad = await putJson(
      app,
      '/api/admin/feature-settings',
      { freeStorageBytes: 1024 * 1024, uploadMaxBytes: 5 * 1024 * 1024 },
      auth(token),
    )
    expect(bad.status).toBe(400)

    const ok = await putJson(
      app,
      '/api/admin/feature-settings',
      { freeStorageBytes: 20 * 1024 * 1024, uploadMaxBytes: 5 * 1024 * 1024 },
      auth(token),
    )
    expect(ok.status).toBe(200)
    const updated = (await ok.json()) as {
      item: { freeStorageBytes: number; uploadMaxBytes: number }
    }
    expect(updated.item).toEqual({
      freeStorageBytes: 20 * 1024 * 1024,
      uploadMaxBytes: 5 * 1024 * 1024,
    })
    const stored = (await (
      await app.request('/api/admin/feature-settings', { headers: auth(token) })
    ).json()) as { item: { freeStorageBytes: number; uploadMaxBytes: number } }
    expect(stored.item.freeStorageBytes).toBe(20 * 1024 * 1024)
  })

  it('云文件：上传到 COS（私有桶签名）、只记地址、容量与上限校验、下载签名与删除', async () => {
    const calls: { url: string; method: string; headers: Record<string, string> }[] = []
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input)
      calls.push({
        url,
        method: init?.method ?? 'GET',
        headers: (init?.headers ?? {}) as Record<string, string>,
      })
      return new Response('', { status: 200 })
    })
    vi.stubGlobal('fetch', fetchMock)
    try {
      const { app, db } = setup({
        COS_REGION: 'ap-guangzhou',
        COS_BUCKET: 'testbucket-1250000000',
        COS_SECRET_ID: 'AKIDTEST',
        COS_SECRET_KEY: 'SECRETTEST',
      })
      const user = await login(app, 'files@example.com')
      const token = await adminToken(app)

      // 默认 10MB 上限：先改成 1MB 上限 + 2MB 容量方便测试
      const putCfg = await putJson(
        app,
        '/api/admin/feature-settings',
        { freeStorageBytes: 2 * 1024 * 1024, uploadMaxBytes: 1024 * 1024 },
        auth(token),
      )
      expect(putCfg.status).toBe(200)

      const storage0 = (await (
        await app.request('/api/me/storage', { headers: auth(user.token) })
      ).json()) as {
        usedBytes: number
        freeStorageBytes: number
        storageLabel: string
        cosConfigured: boolean
      }
      expect(storage0).toMatchObject({
        usedBytes: 0,
        freeStorageBytes: 2 * 1024 * 1024,
        storageLabel: '云存储',
        cosConfigured: true,
      })

      // 未登录不能上传
      const anonUpload = await app.request('/api/me/files', {
        method: 'POST',
        headers: { 'content-type': 'text/plain', 'x-file-name': encodeURIComponent('anon.txt') },
        body: new Uint8Array([104, 105]),
      })
      expect(anonUpload.status).toBe(401)

      // 正常上传：1KB 文本
      const content = Buffer.alloc(1024, 97)
      const uploadRes = await app.request('/api/me/files', {
        method: 'POST',
        headers: {
          ...auth(user.token),
          'content-type': 'text/plain',
          'x-file-name': encodeURIComponent('report.txt'),
        },
        body: new Uint8Array(content),
      })
      expect(uploadRes.status).toBe(201)
      const uploadBody = (await uploadRes.json()) as {
        item: { _id: string; name: string; size: number; storageLabel: string; objectKey: string }
      }
      expect(uploadBody.item).toMatchObject({
        name: 'report.txt',
        size: 1024,
        storageLabel: '云存储',
      })
      expect(uploadBody.item.objectKey).toContain(`user-files/${user.user.userId}/`)
      // COS PUT 请求带签名且桶为私有域名
      expect(calls[0]?.method).toBe('PUT')
      expect(calls[0]?.url).toContain('.cos.ap-guangzhou.myqcloud.com/')
      expect(String(calls[0]?.headers.Authorization ?? '')).toContain('q-sign-algorithm=sha1')
      expect(String(calls[0]?.headers.Authorization ?? '')).toContain('q-ak=AKIDTEST')

      // 数据库只记录地址，不存文件内容
      const docs = await db.query<Record<string, unknown>>(COLLECTIONS.files, {
        where: { userId: user.user.userId },
      })
      expect(docs).toHaveLength(1)
      expect(docs[0]).toMatchObject({ name: 'report.txt', storageLabel: '云存储' })
      expect(JSON.stringify(docs[0]).length).toBeLessThan(2000)
      expect(docs[0]).not.toHaveProperty('content')
      expect(docs[0]).not.toHaveProperty('bytes')

      // 列表 & 用量
      const listRes = await app.request('/api/me/files', { headers: auth(user.token) })
      const list = (await listRes.json()) as { items: { _id: string; storageLabel: string }[] }
      expect(list.items).toHaveLength(1)
      expect(list.items[0]?.storageLabel).toBe('云存储')
      const storage1 = (await (
        await app.request('/api/me/storage', { headers: auth(user.token) })
      ).json()) as { usedBytes: number; fileCount: number }
      expect(storage1).toMatchObject({ usedBytes: 1024, fileCount: 1 })

      // 超过单次上限被拒
      const tooBig = await app.request('/api/me/files', {
        method: 'POST',
        headers: {
          ...auth(user.token),
          'content-type': 'application/octet-stream',
          'x-file-name': encodeURIComponent('big.bin'),
        },
        body: new Uint8Array(1024 * 1024 + 1),
      })
      expect(tooBig.status).toBe(400)
      expect(((await tooBig.json()) as { error: { code: string } }).error.code).toBe(
        'file_too_large',
      )

      // 超出免费容量被拒（容量 2MB，已用 1KB，再传 1.99MB 接近上限；传 1024*1024 两次后会超）
      const fill1 = await app.request('/api/me/files', {
        method: 'POST',
        headers: {
          ...auth(user.token),
          'content-type': 'application/octet-stream',
          'x-file-name': encodeURIComponent('fill.bin'),
        },
        body: new Uint8Array(1024 * 1024),
      })
      expect(fill1.status).toBe(201)
      const overQuota = await app.request('/api/me/files', {
        method: 'POST',
        headers: {
          ...auth(user.token),
          'content-type': 'application/octet-stream',
          'x-file-name': encodeURIComponent('over.bin'),
        },
        body: new Uint8Array(1024 * 1024),
      })
      expect(overQuota.status).toBe(400)
      expect(((await overQuota.json()) as { error: { code: string } }).error.code).toBe(
        'storage_full',
      )

      // 下载：返回私有桶短期签名地址
      const dlRes = await app.request(`/api/me/files/${uploadBody.item._id}/download`, {
        headers: auth(user.token),
      })
      expect(dlRes.status).toBe(200)
      const dl = (await dlRes.json()) as { url: string; expiresAt: string }
      expect(dl.url).toContain('q-sign-algorithm=sha1')
      expect(dl.url).toContain('q-signature=')
      expect(new Date(dl.expiresAt).getTime()).toBeGreaterThan(Date.now())

      // 其他用户不能访问/删除
      const other = await login(app, 'other-files@example.com')
      expect(
        (
          await app.request(`/api/me/files/${uploadBody.item._id}/download`, {
            headers: auth(other.token),
          })
        ).status,
      ).toBe(404)
      expect(
        (
          await app.request(`/api/me/files/${uploadBody.item._id}`, {
            method: 'DELETE',
            headers: auth(other.token),
          })
        ).status,
      ).toBe(404)

      // 删除：调用 COS DELETE 并移除记录
      const delRes = await app.request(`/api/me/files/${uploadBody.item._id}`, {
        method: 'DELETE',
        headers: auth(user.token),
      })
      expect(delRes.status).toBe(200)
      expect(calls.some((c) => c.method === 'DELETE')).toBe(true)
      expect(await db.get(COLLECTIONS.files, uploadBody.item._id)).toBeNull()
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('云文件：COS 未配置时上传返回明确错误但不影响服务', async () => {
    const { app } = setup()
    const user = await login(app, 'nocos@example.com')
    const storage = (await (
      await app.request('/api/me/storage', { headers: auth(user.token) })
    ).json()) as { cosConfigured: boolean; storageLabel: string }
    expect(storage).toMatchObject({ cosConfigured: false, storageLabel: '云存储' })
    const upload = await app.request('/api/me/files', {
      method: 'POST',
      headers: {
        ...auth(user.token),
        'content-type': 'text/plain',
        'x-file-name': encodeURIComponent('a.txt'),
      },
      body: new Uint8Array([1, 2, 3]),
    })
    expect(upload.status).toBe(409)
    expect(((await upload.json()) as { error: { code: string } }).error.code).toBe(
      'storage_unavailable',
    )
  })
})

describe('邮箱+密码注册登录与登录页面', () => {
  it('注册创建账号（scrypt 哈希）、重复注册被拒、密码登录、错误密码被拒、退出登录', async () => {
    const { app, db } = setup()
    const email = 'newuser@example.com'
    const deviceId = '12345678-1234-4234-8234-123456789012'
    const reg = await postJson(
      app,
      '/api/auth/register',
      { email, password: 'secret123', deviceId },
      { 'x-real-ip': '10.1.1.1' },
    )
    expect(reg.status).toBe(201)
    const regBody = (await reg.json()) as {
      token: string
      user: {
        userId: string
        email: string
        seq: number
        registerIp: string
        passwordHash?: string
      }
    }
    expect(regBody.user).toMatchObject({ email, registerIp: '10.1.1.1' })
    expect(regBody.user.seq).toBeTypeOf('number')
    // 返回的用户对象不含密码哈希；数据库里存的是 scrypt 哈希而非明文
    expect(regBody.user.passwordHash).toBeUndefined()
    const stored = await db.get<{ passwordHash?: string }>(COLLECTIONS.users, regBody.user.userId)
    expect(stored?.passwordHash).toMatch(/^scrypt\$/)
    expect(stored?.passwordHash).not.toContain('secret123')

    // 注册时带 deviceId：设备已绑定到新账号
    const device = await db.get<{ userId?: string }>(COLLECTIONS.devices, deviceId)
    expect(device?.userId).toBe(regBody.user.userId)

    // 同一邮箱重复注册 → 409
    const dup = await postJson(app, '/api/auth/register', { email, password: 'another123' })
    expect(dup.status).toBe(409)
    expect(((await dup.json()) as { error: { code: string } }).error.code).toBe('email_registered')

    // 密码过短 / 含空格被拒
    expect(
      (await postJson(app, '/api/auth/register', { email: 'a@b.com', password: '123' })).status,
    ).toBe(400)
    expect(
      (await postJson(app, '/api/auth/register', { email: 'a@b.com', password: 'abc 1234' }))
        .status,
    ).toBe(400)

    // 正确密码登录
    const loginRes = await postJson(app, '/api/auth/password-login', {
      email: email.toUpperCase(),
      password: 'secret123',
    })
    expect(loginRes.status).toBe(200)
    const loginBody = (await loginRes.json()) as { token: string; user: { loginCount: number } }
    expect(loginBody.token).not.toBe(regBody.token)
    expect(loginBody.user.loginCount).toBe(2)
    expect((await app.request('/api/me', { headers: auth(loginBody.token) })).status).toBe(200)

    // 错误密码 / 未注册邮箱 → 401
    expect(
      (await postJson(app, '/api/auth/password-login', { email, password: 'wrongpass' })).status,
    ).toBe(401)
    expect(
      (
        await postJson(app, '/api/auth/password-login', {
          email: 'ghost@example.com',
          password: 'secret123',
        })
      ).status,
    ).toBe(401)

    // 退出后 token 失效；重新登录可用
    const out = await app.request('/api/auth/logout', {
      method: 'POST',
      headers: auth(loginBody.token),
    })
    expect(out.status).toBe(200)
    expect((await app.request('/api/me', { headers: auth(loginBody.token) })).status).toBe(401)
    const again = await postJson(app, '/api/auth/password-login', { email, password: 'secret123' })
    expect(again.status).toBe(200)

    // 被禁用的账号不能密码登录
    const token = await adminToken(app)
    const disabled = await app.request(`/api/admin/users/${regBody.user.userId}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', ...auth(token) },
      body: JSON.stringify({ status: 'disabled' }),
    })
    expect(disabled.status).toBe(200)
    expect(
      (await postJson(app, '/api/auth/password-login', { email, password: 'secret123' })).status,
    ).toBe(403)
  })

  it('登录页面可访问且包含登录/注册表单，主页链接到登录页', async () => {
    const { app } = setup()
    const page = await app.request('/login/')
    expect(page.status).toBe(200)
    expect(page.headers.get('cache-control')).toContain('no-cache')
    const html = await page.text()
    expect(html).toContain('登录 / 注册')
    expect(html).toContain('/login/app.js')
    expect(html).toContain('确认密码')
    const js = await app.request('/login/app.js')
    expect(js.status).toBe(200)
    const jsText = await js.text()
    expect(jsText).toContain('/api/auth/register')
    expect(jsText).toContain('/api/auth/password-login')
    expect((await app.request('/login', { redirect: 'manual' })).status).toBe(302)
    const home = await (await app.request('/')).text()
    expect(home).toContain('href="/login/"')
  })
})
