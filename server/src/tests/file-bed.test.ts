import { describe, expect, it, vi } from 'vitest'
import { createApp } from '../app.js'
import { loadConfig } from '../config.js'
import { COLLECTIONS, MemoryDatabase } from '../db.js'
import { consoleEmailSender } from '../services/email-code.js'
import { sweepExpiredFileBedFiles } from '../services/file-bed.js'

const PNG_BYTES = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
  0x89, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x63, 0xf8, 0xcf, 0xc0, 0xf0,
  0x1f, 0x00, 0x05, 0x00, 0x01, 0xff, 0x89, 0x99, 0x3d, 0x1d, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45,
  0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
])

function setup() {
  const config = loadConfig({
    DB_DRIVER: 'memory',
    EMAIL_PROVIDER: 'console',
    TOKEN_PEPPER: 'test-pepper-file-bed',
    ADMIN_EMAILS: 'admin@example.com',
    ADMIN_PASSWORD: 'jjk883057',
    TENCENTCLOUD_SECRET_ID: 'test-cos-id',
    TENCENTCLOUD_SECRET_KEY: 'test-cos-key',
  })
  const db = new MemoryDatabase()
  const app = createApp({ config, db, sender: consoleEmailSender })
  return { app, db, config }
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

async function registerUser(app: ReturnType<typeof createApp>) {
  const res = await postJson(app, '/api/auth/register', {
    email: 'filebed@example.com',
    password: 'oldpass123',
  })
  expect(res.status).toBe(201)
  return (await res.json()) as { token: string; user: { userId: string } }
}

function auth(token: string): Record<string, string> {
  return { authorization: `Bearer ${token}` }
}

describe('文件床设置与上传', () => {
  it('默认读取并保存文件床设置，非法留存时间被拒绝', async () => {
    const { app } = setup()
    const admin = await adminToken(app)
    const initial = await app.request('/api/admin/file-bed', { headers: auth(admin) })
    expect(initial.status).toBe(200)
    const initialItem = ((await initial.json()) as { item: Record<string, unknown> }).item
    expect(initialItem).toMatchObject({
      enabled: true,
      bucket: 'jjk-1516452634',
      region: 'ap-guangzhou',
      domain: 'static.easyoffice.top',
      origin: 'jjk-1516452634.cos.ap-guangzhou.myqcloud.com',
      keyPrefix: 'file-bed/',
      retentionMinutes: 4,
      cosConfigured: true,
    })
    const invalid = await putJson(
      app,
      '/api/admin/file-bed',
      {
        enabled: true,
        bucket: 'jjk-1516452634',
        region: 'ap-guangzhou',
        domain: 'static.easyoffice.top',
        origin: 'jjk-1516452634.cos.ap-guangzhou.myqcloud.com',
        keyPrefix: 'file-bed/',
        retentionMinutes: 0,
      },
      auth(admin),
    )
    expect(invalid.status).toBe(400)
    const saved = await putJson(
      app,
      '/api/admin/file-bed',
      {
        enabled: true,
        bucket: 'jjk-1516452634',
        region: 'ap-guangzhou',
        domain: 'static.easyoffice.top',
        origin: 'jjk-1516452634.cos.ap-guangzhou.myqcloud.com',
        keyPrefix: '/temp/images/',
        retentionMinutes: 2,
      },
      auth(admin),
    )
    expect(saved.status).toBe(200)
    const savedItem = ((await saved.json()) as { item: Record<string, unknown> }).item
    expect(savedItem).toMatchObject({ keyPrefix: 'temp/images/', retentionMinutes: 2 })
  })

  it('上传图片到 COS 并返回公网链接；过期后清理对象与记录', async () => {
    const { app, db, config } = setup()
    const admin = await adminToken(app)
    const user = await registerUser(app)
    const saved = await putJson(
      app,
      '/api/admin/file-bed',
      {
        enabled: true,
        bucket: 'jjk-1516452634',
        region: 'ap-guangzhou',
        domain: 'static.easyoffice.top',
        origin: 'jjk-1516452634.cos.ap-guangzhou.myqcloud.com',
        keyPrefix: 'file-bed/',
        retentionMinutes: 3,
      },
      auth(admin),
    )
    expect(saved.status).toBe(200)

    const calls: { url: string; method: string }[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        calls.push({ url: String(input), method: init?.method ?? 'GET' })
        return new Response(null, { status: init?.method === 'DELETE' ? 204 : 200 })
      }),
    )
    try {
      const unauthorized = await app.request('/api/file-bed/upload', {
        method: 'POST',
        headers: { 'content-type': 'image/png' },
        body: PNG_BYTES,
      })
      expect(unauthorized.status).toBe(401)
      const uploaded = await app.request('/api/file-bed/upload', {
        method: 'POST',
        headers: {
          'content-type': 'image/png',
          'x-file-name': encodeURIComponent('参考图.png'),
          ...auth(user.token),
        },
        body: PNG_BYTES,
      })
      expect(uploaded.status).toBe(201)
      const body = (await uploaded.json()) as {
        ok: boolean
        item: { id: string; url: string; key: string; expiresAt: string; mime: string }
      }
      expect(body.ok).toBe(true)
      expect(body.item.mime).toBe('image/png')
      expect(body.item.key).toMatch(/^file-bed\/\d{4}\/\d{2}\//)
      expect(body.item.url).toBe(`https://static.easyoffice.top/${body.item.key}`)
      const expiryMs = new Date(body.item.expiresAt).getTime() - Date.now()
      expect(expiryMs).toBeGreaterThan(2.9 * 60_000)
      expect(expiryMs).toBeLessThan(3.1 * 60_000)
      expect(
        calls.some(
          (call) => call.method === 'PUT' && call.url.includes('.cos.ap-guangzhou.myqcloud.com/'),
        ),
      ).toBe(true)
      const docs = await db.query<{ _id: string; kind: string; expiresAt: Date }>(
        COLLECTIONS.files,
        {
          where: { kind: 'file-bed' },
        },
      )
      expect(docs).toHaveLength(1)
      expect(docs[0]?.expiresAt).toBeInstanceOf(Date)

      // 非图片被拒绝
      const invalidType = await app.request('/api/file-bed/upload', {
        method: 'POST',
        headers: { 'content-type': 'image/png', ...auth(user.token) },
        body: Buffer.from('not an image'),
      })
      expect(invalidType.status).toBe(400)

      // 标记为过期后由清理任务删除对象与记录
      await db.update(COLLECTIONS.files, body.item.id, { expiresAt: new Date(Date.now() - 1000) })
      const removed = await sweepExpiredFileBedFiles(db, config)
      expect(removed).toBe(1)
      const remaining = await db.query(COLLECTIONS.files, { where: { kind: 'file-bed' } })
      expect(remaining).toHaveLength(0)
      expect(
        calls.some(
          (call) =>
            call.method === 'DELETE' && call.url.includes('.cos.ap-guangzhou.myqcloud.com/'),
        ),
      ).toBe(true)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('关闭文件床后拒绝上传', async () => {
    const { app } = setup()
    const admin = await adminToken(app)
    const user = await registerUser(app)
    await putJson(
      app,
      '/api/admin/file-bed',
      {
        enabled: false,
        bucket: 'jjk-1516452634',
        region: 'ap-guangzhou',
        domain: 'static.easyoffice.top',
        origin: 'jjk-1516452634.cos.ap-guangzhou.myqcloud.com',
        keyPrefix: 'file-bed/',
        retentionMinutes: 4,
      },
      auth(admin),
    )
    const res = await app.request('/api/file-bed/upload', {
      method: 'POST',
      headers: { 'content-type': 'image/png', ...auth(user.token) },
      body: PNG_BYTES,
    })
    expect(res.status).toBe(409)
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('file_bed_disabled')
  })
})
