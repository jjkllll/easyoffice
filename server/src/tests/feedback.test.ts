import { describe, expect, it } from 'vitest'
import { createApp } from '../app.js'
import { loadConfig } from '../config.js'
import { COLLECTIONS, MemoryDatabase } from '../db.js'
import { consoleEmailSender } from '../services/email-code.js'

const DEVICE = '11111111-1111-4111-8111-111111111111'

function setup() {
  const config = loadConfig({
    DB_DRIVER: 'memory',
    EMAIL_PROVIDER: 'console',
    EMAIL_LOGIN_ENABLED: 'true',
    TOKEN_PEPPER: 'test-pepper',
    ADMIN_EMAILS: 'admin@example.com',
    ADMIN_PASSWORD: 'admin-password-123',
  })
  const db = new MemoryDatabase()
  const app = createApp({ config, db, sender: consoleEmailSender })
  return { app, db }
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

async function login(app: ReturnType<typeof createApp>, email: string) {
  const codeRes = await postJson(app, '/api/auth/code', { email })
  expect(codeRes.status).toBe(200)
  const { devCode } = (await codeRes.json()) as { devCode?: string }
  const res = await postJson(app, '/api/auth/login', { email, code: devCode })
  expect(res.status).toBe(200)
  return (await res.json()) as { token: string; user: { userId: string } }
}

describe('问题反馈接口', () => {
  it('匿名提报保存环境信息，不要求登录', async () => {
    const { app, db } = setup()
    const res = await postJson(
      app,
      '/api/feedback',
      {
        source: 'manual',
        kind: 'bug',
        message: '保存后标题丢失',
        appVersion: '0.3.10',
        platform: 'win32',
        arch: 'x64',
        osVersion: '10.0.22631',
        uiLanguage: 'zh',
        module: 'docs',
      },
      { 'x-device-id': DEVICE },
    )
    expect(res.status).toBe(201)
    const body = (await res.json()) as { ok: boolean; id: string }
    expect(body.ok).toBe(true)
    const doc = await db.get<Record<string, unknown>>(COLLECTIONS.feedback, body.id)
    expect(doc).toMatchObject({
      source: 'manual',
      kind: 'bug',
      message: '保存后标题丢失',
      appVersion: '0.3.10',
      module: 'docs',
      deviceId: DEVICE,
      status: 'new',
    })
    expect(doc?.userId).toBeUndefined()
  })

  it('登录态提报关联 userId', async () => {
    const { app, db } = setup()
    const session = await login(app, 'user@example.com')
    const res = await postJson(
      app,
      '/api/feedback',
      { source: 'manual', kind: 'suggestion', message: '希望能导出图片' },
      { authorization: `Bearer ${session.token}`, 'x-device-id': DEVICE },
    )
    expect(res.status).toBe(201)
    const { id } = (await res.json()) as { id: string }
    const doc = await db.get<Record<string, unknown>>(COLLECTIONS.feedback, id)
    expect(doc?.userId).toBe(session.user.userId)
    expect(doc?.kind).toBe('suggestion')
  })

  it('崩溃提报必须带崩溃记录，纯文本手动提报必须带描述', async () => {
    const { app } = setup()
    const manualEmpty = await postJson(app, '/api/feedback', { source: 'manual', message: '   ' })
    expect(manualEmpty.status).toBe(400)
    const crashEmpty = await postJson(app, '/api/feedback', { source: 'crash_review' })
    expect(crashEmpty.status).toBe(400)
    const crashRes = await postJson(
      app,
      '/api/feedback',
      {
        source: 'crash_review',
        crashes: [
          {
            at: new Date().toISOString(),
            reason: 'oom',
            exitCode: -1073741819,
            module: 'sheets',
            version: '0.3.10',
          },
        ],
      },
      { 'x-device-id': DEVICE },
    )
    expect(crashRes.status).toBe(201)
  })

  it('拒绝多余字段、非法设备号，并按设备限流', async () => {
    const { app } = setup()
    const extra = await postJson(app, '/api/feedback', {
      source: 'manual',
      message: 'x',
      documentText: '不该上传的文档内容',
    })
    expect(extra.status).toBe(400)
    const badDevice = await postJson(
      app,
      '/api/feedback',
      { source: 'manual', message: 'x' },
      { 'x-device-id': 'not-a-uuid' },
    )
    expect(badDevice.status).toBe(400)
    let last = 0
    for (let i = 0; i < 6; i++) {
      const res = await postJson(
        app,
        '/api/feedback',
        { source: 'manual', message: `feedback ${i}` },
        { 'x-device-id': DEVICE },
      )
      last = res.status
    }
    expect(last).toBe(429)
  })
})
