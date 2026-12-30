import { createCipheriv, createSign, generateKeyPairSync, randomBytes } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { createApp } from '../app.js'
import { loadConfig } from '../config.js'
import { COLLECTIONS, MemoryDatabase } from '../db.js'
import { consoleEmailSender } from '../services/email-code.js'
import {
  computeLlmCostMicros,
  defaultApiModelsConfig,
  isPeakTime,
  type PricingSchedule,
  type LlmPricing,
} from '../services/api-models.js'
import { renderImageBodyTemplate } from '../services/api-gateway.js'
import { creditBalance, getBalanceMicros } from '../services/billing.js'
import { handleWechatNotify } from '../services/pay.js'
import { createWechatPayClient } from '../services/wechat-pay.js'

const { privateKey: merchantKey, publicKey: merchantPub } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
})
const merchantKeyPem = merchantKey.export({ type: 'pkcs8', format: 'pem' }).toString()
const { privateKey: platformKey, publicKey: platformPub } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
})
const platformKeyPem = platformKey.export({ type: 'pkcs8', format: 'pem' }).toString()
const platformPubPem = platformPub.export({ type: 'spki', format: 'pem' }).toString()
void merchantPub

const API_V3_KEY = '0123456789abcdef0123456789abcdef'

function setup(env: Record<string, string> = {}) {
  const config = loadConfig({
    DB_DRIVER: 'memory',
    EMAIL_PROVIDER: 'console',
    EMAIL_LOGIN_ENABLED: 'true',
    EMAIL_PASSWORD_RESET_ENABLED: 'true',
    TOKEN_PEPPER: 'test-pepper-api-models',
    ADMIN_EMAILS: 'admin@example.com',
    ADMIN_PASSWORD: 'jjk883057',
    WECHAT_PAY_APP_ID: 'wx_test_appid',
    WECHAT_PAY_MCH_ID: '1900000001',
    WECHAT_PAY_SERIAL_NO: 'MERCHANT_SERIAL',
    WECHAT_PAY_API_V3_KEY: API_V3_KEY,
    WECHAT_PAY_PRIVATE_KEY: merchantKeyPem,
    ...env,
  })
  const db = new MemoryDatabase()
  const app = createApp({ config, db, sender: consoleEmailSender })
  return { app, db, config }
}

function auth(token?: string): Record<string, string> {
  return token ? { authorization: `Bearer ${token}` } : {}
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

async function registerUser(app: ReturnType<typeof createApp>, email = 'user@example.com') {
  const res = await postJson(app, '/api/auth/register', { email, password: 'oldpass123' })
  expect(res.status).toBe(201)
  return (await res.json()) as { token: string; user: { userId: string; email: string } }
}

const ALL_WEEK_PEAK: PricingSchedule = {
  weekdays: [0, 1, 2, 3, 4, 5, 6],
  windows: [{ start: '00:00', end: '23:59' }],
  holidays: [],
}

function imageEndpoints(
  url: string,
  headers: Record<string, string>,
  bodyTemplate: string,
  resultIndex = 0,
) {
  return {
    textToImage: { url, headers, bodyTemplate, resultIndex },
    imageToImage: { url, headers, bodyTemplate, resultIndex },
  }
}

describe('API 模型计价与模板', () => {
  it('DeepSeek 峰谷时段与费用计算', () => {
    const schedule: PricingSchedule = {
      weekdays: [1, 2, 3, 4, 5],
      windows: [
        { start: '09:00', end: '12:00' },
        { start: '14:00', end: '18:00' },
      ],
      holidays: ['2026-10-01'],
    }
    // 2026-10-01 is a Thursday and a holiday -> off-peak all day
    expect(isPeakTime(schedule, new Date('2026-10-01T02:00:00Z'))).toBe(false)
    // 2026-09-30 Wednesday 10:30 Beijing (02:30Z) -> peak
    expect(isPeakTime(schedule, new Date('2026-09-30T02:30:00Z'))).toBe(true)
    // 2026-09-26 Saturday -> off-peak
    expect(isPeakTime(schedule, new Date('2026-09-26T02:30:00Z'))).toBe(false)
    // 默认规则包含国务院公布的 2026/2027 法定节假日
    const defaults = defaultApiModelsConfig().pricingSchedule
    expect(defaults.holidays).toContain('2026-10-01')
    expect(defaults.holidays).toContain('2027-02-13')
    // 2026-10-01 Thursday holiday at 10:30 Beijing -> off-peak in default schedule
    expect(isPeakTime(defaults, new Date('2026-10-01T02:30:00Z'))).toBe(false)
    // 18:00 Beijing (10:00Z) -> off-peak
    expect(isPeakTime(schedule, new Date('2026-09-30T10:00:00Z'))).toBe(false)

    const pricing: LlmPricing = {
      peak: { cacheHit: 0.04, cacheMiss: 2, output: 8 },
      offPeak: { cacheHit: 0.02, cacheMiss: 1, output: 4 },
    }
    expect(
      computeLlmCostMicros(
        pricing,
        { inputTokens: 1000, cacheHitTokens: 200, outputTokens: 500 },
        true,
      ),
    ).toBe(Math.round(200 * 0.04 + 800 * 2 + 500 * 8))
    expect(
      computeLlmCostMicros(
        pricing,
        { inputTokens: 1000, cacheHitTokens: 200, outputTokens: 500 },
        false,
      ),
    ).toBe(Math.round(200 * 0.02 + 800 * 1 + 500 * 4))
  })

  it('图片请求体保留 {{参数}} 映射并注入显示名称', () => {
    const model = {
      id: 'img-flux',
      displayName: '我的图片模型',
      enabled: true,
      sortOrder: 1,
      pricePerImage: 0.5,
      url: 'https://img.example/v1/generate',
      method: 'POST' as const,
      headers: {},
      bodyTemplate: JSON.stringify({
        model: '{{displayName}}',
        prompt: '{{prompt}}',
        size: '{{size}}',
        n: '{{count}}',
        tag: '{{model}}',
        image: '{{image}}',
      }),
    }
    const body = renderImageBodyTemplate(model, {
      prompt: 'a "cat"\n on a mat',
      size: '1024x1024',
      count: 2,
      referenceImage: 'data:image/png;base64,AAAA',
    })
    expect(body).toEqual({
      model: '我的图片模型',
      prompt: 'a "cat"\n on a mat',
      size: '1024x1024',
      n: 2,
      tag: 'img-flux',
      image: 'data:image/png;base64,AAAA',
    })
  })

  it('图片请求体支持参考图链接、提示词、分辨率、比例与回调地址占位符', () => {
    const model = {
      id: 'img-async',
      displayName: '异步图片模型',
      enabled: true,
      sortOrder: 1,
      pricePerImage: 0.5,
      url: 'https://img.example/async',
      method: 'POST' as const,
      headers: {},
      bodyTemplate: JSON.stringify({
        prompt: '{{PROMPT}}',
        resolution: '{{RESOLUTION}}',
        ratio: '{{RATIO}}',
        ref1: '{{REF_URL_1}}',
        ref2: '{{REF_URL_2}}',
        callback: '{{WEBHOOK_URL}}',
        width: '{{WIDTH}}',
        height: '{{HEIGHT}}',
      }),
      webhookUrl: 'https://api.easyoffice.top/api/ai/images/webhook',
    }
    const body = renderImageBodyTemplate(model, {
      prompt: '一只狐狸',
      size: '1024x576',
      aspectRatio: '16:9',
      count: 1,
      referenceUrls: ['https://static.example/ref1.png'],
      webhookUrl: 'https://api.easyoffice.top/api/ai/images/webhook?callId=call_1',
      callId: 'call_1',
    })
    expect(body).toEqual({
      prompt: '一只狐狸',
      resolution: '1024x576',
      ratio: '16:9',
      ref1: 'https://static.example/ref1.png',
      ref2: '',
      callback: 'https://api.easyoffice.top/api/ai/images/webhook?callId=call_1',
      width: '1024',
      height: '576',
    })
  })
})

describe('API 模型管理与代理计费', () => {
  it('管理 API 模型、LLM 流式代理按 usage 扣费、图片按张扣费、未上线/余额不足拦截', async () => {
    const { app, db } = setup()
    const admin = await adminToken(app)
    const user = await registerUser(app)

    const put = await putJson(
      app,
      '/api/admin/api-models',
      {
        online: true,
        pricingSchedule: ALL_WEEK_PEAK,
        providers: {},
        llmModels: [
          {
            id: 'eo-ds-flash',
            displayName: 'DeepSeek Flash（服务器）',
            provider: 'deepseek',
            upstreamModel: 'deepseek-flash',
            enabled: true,
            sortOrder: 1,
            pricing: {
              peak: { cacheHit: 0.04, cacheMiss: 2, output: 8 },
              offPeak: { cacheHit: 0.02, cacheMiss: 1, output: 4 },
            },
          },
        ],
        imageModels: [
          {
            id: 'img-flux',
            displayName: '图片模型A',
            enabled: true,
            sortOrder: 1,
            pricePerImage: 0.5,
            ...imageEndpoints(
              'https://img.example/v1/generate',
              { Authorization: 'Bearer secret-img-key' },
              JSON.stringify({
                model: '{{displayName}}',
                prompt: '{{prompt}}',
                size: '{{size}}',
                n: '{{count}}',
              }),
            ),
          },
        ],
      },
      auth(admin),
    )
    expect(put.status).toBe(200)
    const putBody = (await put.json()) as {
      item: { llmModels: unknown[]; imageModels: unknown[]; providers: unknown[] }
    }
    expect(putBody.item.llmModels).toHaveLength(1)
    expect(putBody.item.imageModels).toHaveLength(1)

    const keyPut = await putJson(
      app,
      '/api/admin/api-models/provider-key',
      { provider: 'deepseek', apiKey: 'sk-ds-key' },
      auth(admin),
    )
    expect(keyPut.status).toBe(200)
    const adminState = await app.request('/api/admin/api-models', { headers: auth(admin) })
    const adminText = await adminState.text()
    expect(adminText).not.toContain('sk-ds-key')
    // Image request headers are edited as plaintext JSON in the admin panel.
    expect(adminText).toContain('secret-img-key')
    const adminBody = JSON.parse(adminText) as {
      item: {
        providers: { id: string; hasKey: boolean }[]
        imageModels: {
          textToImage: { headers: Record<string, string> }
          imageToImage: { headers: Record<string, string> }
        }[]
      }
    }
    expect(adminBody.item.providers.find((p) => p.id === 'deepseek')?.hasKey).toBe(true)
    expect(adminBody.item.imageModels[0]?.textToImage.headers).toEqual({
      Authorization: 'Bearer secret-img-key',
    })
    expect(adminBody.item.imageModels[0]?.imageToImage.headers).toEqual({
      Authorization: 'Bearer secret-img-key',
    })

    // 未登录不能读取模型列表
    expect((await app.request('/api/ai/models')).status).toBe(401)
    const modelsRes = await app.request('/api/ai/models', { headers: auth(user.token) })
    expect(modelsRes.status).toBe(200)
    const models = (await modelsRes.json()) as {
      online: boolean
      llmModels: { id: string; displayName: string }[]
      imageModels: { id: string; displayName: string }[]
      balanceMicros: number
    }
    expect(models).toMatchObject({
      online: true,
      balanceMicros: 0,
      llmModels: [{ id: 'eo-ds-flash', displayName: 'DeepSeek Flash（服务器）' }],
      imageModels: [{ id: 'img-flux', displayName: '图片模型A' }],
    })

    // 余额不足：不调用上游
    let fetchCalls = 0
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        fetchCalls += 1
        throw new Error('should not be called')
      }),
    )
    try {
      const noBalance = await app.request('/v1/server-models/eo-ds-flash/chat/completions', {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...auth(user.token) },
        body: JSON.stringify({
          model: 'eo-ds-flash',
          stream: true,
          messages: [{ role: 'user', content: 'hi' }],
        }),
      })
      expect(noBalance.status).toBe(402)
      expect(((await noBalance.json()) as { error: { code: string } }).error.code).toBe(
        'insufficient_balance',
      )
      expect(fetchCalls).toBe(0)
    } finally {
      vi.unstubAllGlobals()
    }

    await creditBalance(db, {
      userId: user.user.userId,
      amountMicros: 10_000_000,
      kind: 'recharge',
      refType: 'test',
      refId: 'seed-1',
    })

    const upstreamCalls: {
      url: string
      headers: Record<string, string>
      body: Record<string, unknown>
    }[] = []
    const sse = [
      'data: {"choices":[{"delta":{"content":"hi"}}]}',
      '',
      'data: {"choices":[],"usage":{"prompt_tokens":1000,"completion_tokens":500,"prompt_cache_hit_tokens":200}}',
      '',
      'data: [DONE]',
      '',
      '',
    ].join('\n')
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input)
      if (url === 'https://api.deepseek.com/v1/chat/completions') {
        upstreamCalls.push({
          url,
          headers: (init?.headers ?? {}) as Record<string, string>,
          body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>,
        })
        return new Response(sse, { status: 200, headers: { 'content-type': 'text/event-stream' } })
      }
      if (url === 'https://img.example/v1/generate') {
        upstreamCalls.push({
          url,
          headers: (init?.headers ?? {}) as Record<string, string>,
          body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>,
        })
        return new Response(JSON.stringify({ data: [{ url: 'https://cdn.example/a.png' }] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      }
      throw new Error('unexpected url: ' + url)
    })
    vi.stubGlobal('fetch', fetchMock)
    try {
      const llmRes = await app.request('/v1/server-models/eo-ds-flash/chat/completions', {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...auth(user.token) },
        body: JSON.stringify({
          model: 'eo-ds-flash',
          stream: true,
          messages: [{ role: 'user', content: 'hello' }],
        }),
      })
      expect(llmRes.status).toBe(200)
      expect(await llmRes.text()).toContain('hi')
      expect(upstreamCalls).toHaveLength(1)
      expect(upstreamCalls[0]?.headers.authorization).toBe('Bearer sk-ds-key')
      expect(upstreamCalls[0]?.body.model).toBe('deepseek-flash')
      expect(
        (upstreamCalls[0]?.body.stream_options as { include_usage?: boolean })?.include_usage,
      ).toBe(true)
      const expectedCost = Math.round(200 * 0.04 + 800 * 2 + 500 * 8)
      expect(await getBalanceMicros(db, user.user.userId)).toBe(10_000_000 - expectedCost)
      const calls = await db.query<{
        _id: string
        chargeMicros: number
        status: string
        billingStatus: string
        usage?: { inputTokens?: number }
      }>(COLLECTIONS.modelCalls, { where: { userId: user.user.userId } })
      expect(calls).toHaveLength(1)
      expect(calls[0]).toMatchObject({
        chargeMicros: expectedCost,
        status: 'succeeded',
        billingStatus: 'settled',
      })

      const imageRes = await app.request('/api/ai/images/generate', {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...auth(user.token) },
        body: JSON.stringify({ model: 'img-flux', prompt: 'a cat', size: '1024x1024' }),
      })
      expect(imageRes.status).toBe(200)
      const imageBody = (await imageRes.json()) as {
        images: { url?: string }[]
        costMicros: number
        balanceMicros: number
      }
      expect(imageBody).toMatchObject({
        images: [{ url: 'https://cdn.example/a.png' }],
        costMicros: 500_000,
        balanceMicros: 10_000_000 - expectedCost - 500_000,
      })
      const imageCall = upstreamCalls.find((call) => call.url === 'https://img.example/v1/generate')
      expect(imageCall?.headers.Authorization).toBe('Bearer secret-img-key')
      expect(imageCall?.body).toMatchObject({
        model: '图片模型A',
        prompt: 'a cat',
        size: '1024x1024',
        n: 1,
      })

      // 上游失败：退款，余额回到图片调用前
      const balanceBeforeFail = await getBalanceMicros(db, user.user.userId)
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => new Response('boom', { status: 500 })),
      )
      const failedImage = await app.request('/api/ai/images/generate', {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...auth(user.token) },
        body: JSON.stringify({ model: 'img-flux', prompt: 'a cat' }),
      })
      expect(failedImage.status).toBe(500)
      expect(await getBalanceMicros(db, user.user.userId)).toBe(balanceBeforeFail)

      // 下线后：模型列表为空、代理拒绝
      await putJson(
        app,
        '/api/admin/api-models',
        {
          online: false,
          pricingSchedule: ALL_WEEK_PEAK,
          llmModels: [],
          imageModels: [],
        },
        auth(admin),
      )
      const offlineModels = (await (
        await app.request('/api/ai/models', { headers: auth(user.token) })
      ).json()) as {
        online: boolean
        llmModels: unknown[]
      }
      expect(offlineModels).toMatchObject({ online: false, llmModels: [] })
      vi.stubGlobal('fetch', fetchMock)
      const offlineProxy = await app.request('/v1/server-models/eo-ds-flash/chat/completions', {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...auth(user.token) },
        body: JSON.stringify({ model: 'eo-ds-flash', messages: [] }),
      })
      expect(offlineProxy.status).toBe(403)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('异步生图：上游返回任务，webhook 回传结果，客户端轮询获取并扣费', async () => {
    const { app, db } = setup()
    const admin = await adminToken(app)
    const user = await registerUser(app, 'async-image@example.com')
    const put = await putJson(
      app,
      '/api/admin/api-models',
      {
        online: true,
        pricingSchedule: ALL_WEEK_PEAK,
        llmModels: [],
        imageModels: [
          {
            id: 'img-async',
            displayName: '异步图片模型',
            enabled: true,
            sortOrder: 1,
            pricePerImage: 0.5,
            ...imageEndpoints(
              'https://img.example/async',
              {},
              JSON.stringify({
                prompt: '{{PROMPT}}',
                size: '{{RESOLUTION}}',
                ratio: '{{RATIO}}',
                ref1: '{{REF_URL_1}}',
                ref2: '{{REF_URL_2}}',
                callback: '{{WEBHOOK_URL}}',
              }),
            ),
            webhookUrl: 'https://api.easyoffice.top/api/ai/images/webhook',
          },
        ],
      },
      auth(admin),
    )
    expect(put.status).toBe(200)
    await creditBalance(db, {
      userId: user.user.userId,
      amountMicros: 10_000_000,
      kind: 'recharge',
      refType: 'test',
      refId: 'async-seed-1',
    })
    const upstreamCalls: Record<string, unknown>[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input)
        if (url === 'https://img.example/async') {
          upstreamCalls.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>)
          return new Response(JSON.stringify({ taskId: 'task-1' }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          })
        }
        throw new Error('unexpected url: ' + url)
      }),
    )
    try {
      const generated = await app.request('/api/ai/images/generate', {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...auth(user.token) },
        body: JSON.stringify({
          model: 'img-async',
          prompt: 'a fox',
          size: '1024x576',
          aspectRatio: '16:9',
          referenceUrls: ['https://static.example/ref1.png'],
        }),
      })
      expect(generated.status).toBe(202)
      const generatedBody = (await generated.json()) as { jobId: string; status: string }
      expect(generatedBody.status).toBe('pending')
      expect(upstreamCalls[0]).toMatchObject({
        prompt: 'a fox',
        size: '1024x576',
        ratio: '16:9',
        ref1: 'https://static.example/ref1.png',
        ref2: '',
        callback: `https://api.easyoffice.top/api/ai/images/webhook?callId=${generatedBody.jobId}`,
      })

      const jobId = generatedBody.jobId
      const pending = await app.request(`/api/ai/images/jobs/${jobId}`, {
        headers: auth(user.token),
      })
      expect(pending.status).toBe(200)
      expect(await pending.json()).toMatchObject({ status: 'pending' })

      const callback = await app.request(`/api/ai/images/webhook?callId=${jobId}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ data: [{ url: 'https://cdn.example/async.png' }] }),
      })
      expect(callback.status).toBe(200)
      expect(await callback.json()).toMatchObject({ ok: true, status: 'done' })

      const done = await app.request(`/api/ai/images/jobs/${jobId}`, {
        headers: auth(user.token),
      })
      expect(done.status).toBe(200)
      expect(await done.json()).toMatchObject({
        status: 'done',
        images: [{ url: 'https://cdn.example/async.png' }],
        costMicros: 500_000,
      })
      expect(await getBalanceMicros(db, user.user.userId)).toBe(9_500_000)

      const duplicate = await app.request(`/api/ai/images/webhook?callId=${jobId}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ data: [{ url: 'https://cdn.example/async-2.png' }] }),
      })
      expect(duplicate.status).toBe(200)
      expect(await duplicate.json()).toMatchObject({ duplicate: true, status: 'done' })
      expect(await getBalanceMicros(db, user.user.userId)).toBe(9_500_000)
    } finally {
      vi.unstubAllGlobals()
    }
  })
})

describe('登录态通道与未配置提供方', () => {
  it('easyoffice 按上游模型路由协议并带 agent 头；codex 未配置时明确报错且不扣费', async () => {
    const { app, db } = setup()
    const admin = await adminToken(app)
    const user = await registerUser(app, 'channels@example.com')
    const put = await putJson(
      app,
      '/api/admin/api-models',
      {
        online: true,
        pricingSchedule: ALL_WEEK_PEAK,
        providers: {},
        llmModels: [
          {
            id: 'eo-claude',
            displayName: 'EasyOffice Claude',
            provider: 'easyoffice',
            upstreamModel: 'claude-opus-5-5',
            enabled: true,
            sortOrder: 1,
            pricing: {
              peak: { cacheHit: 0.04, cacheMiss: 2, output: 8 },
              offPeak: { cacheHit: 0.02, cacheMiss: 1, output: 4 },
            },
          },
          {
            id: 'eo-codex',
            displayName: 'Codex 服务器',
            provider: 'codex',
            upstreamModel: 'gpt-5.6-codex',
            enabled: true,
            sortOrder: 2,
            pricing: {
              peak: { cacheHit: 0.04, cacheMiss: 2, output: 8 },
              offPeak: { cacheHit: 0.02, cacheMiss: 1, output: 4 },
            },
          },
        ],
        imageModels: [],
      },
      auth(admin),
    )
    expect(put.status).toBe(200)
    const keyPut = await putJson(
      app,
      '/api/admin/api-models/provider-key',
      { provider: 'easyoffice', apiKey: 'gsk-test-token' },
      auth(admin),
    )
    expect(keyPut.status).toBe(200)
    const models = (await (
      await app.request('/api/ai/models', { headers: auth(user.token) })
    ).json()) as { llmModels: { id: string; protocol: string }[] }
    expect(models.llmModels.find((m) => m.id === 'eo-claude')?.protocol).toBe('anthropic')
    // 未配置运行环境的 codex 模型仍在后台管理，但不会暴露给登录用户
    expect(models.llmModels.find((m) => m.id === 'eo-codex')).toBeUndefined()

    await creditBalance(db, {
      userId: user.user.userId,
      amountMicros: 10_000_000,
      kind: 'recharge',
      refType: 'test',
      refId: 'seed-channels',
    })
    const calls: { url: string; headers: Record<string, string>; body: Record<string, unknown> }[] =
      []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input)
        calls.push({
          url,
          headers: (init?.headers ?? {}) as Record<string, string>,
          body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>,
        })
        if (url === 'https://easyoffice.top/api/anthropic/v1/messages') {
          return new Response(
            JSON.stringify({
              content: [{ type: 'text', text: 'hi' }],
              usage: { input_tokens: 100, output_tokens: 50, cache_read_input_tokens: 20 },
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          )
        }
        throw new Error('unexpected url: ' + url)
      }),
    )
    try {
      const res = await app.request('/v1/server-models/eo-claude/v1/messages', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'anthropic-version': '2023-06-01',
          ...auth(user.token),
        },
        body: JSON.stringify({
          model: 'EasyOffice Claude',
          max_tokens: 64,
          messages: [{ role: 'user', content: 'hi' }],
        }),
      })
      expect(res.status).toBe(200)
      expect(calls).toHaveLength(1)
      expect(calls[0]?.url).toBe('https://easyoffice.top/api/anthropic/v1/messages')
      expect(calls[0]?.headers['x-api-key']).toBe('gsk-test-token')
      expect(calls[0]?.headers['x-agent-type']).toBe('easyoffice')
      expect(calls[0]?.body.model).toBe('claude-opus-5-5')
      const expectedCost = Math.round(20 * 0.04 + 100 * 2 + 50 * 8)
      expect(await getBalanceMicros(db, user.user.userId)).toBe(10_000_000 - expectedCost)

      const before = await getBalanceMicros(db, user.user.userId)
      const codexRes = await app.request('/v1/server-models/eo-codex/chat/completions', {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...auth(user.token) },
        body: JSON.stringify({
          model: 'Codex 服务器',
          messages: [{ role: 'user', content: 'hi' }],
        }),
      })
      expect(codexRes.status).toBe(502)
      expect(((await codexRes.json()) as { error: { code: string } }).error.code).toBe(
        'provider_runtime_not_configured',
      )
      expect(calls).toHaveLength(1)
      expect(await getBalanceMicros(db, user.user.userId)).toBe(before)
    } finally {
      vi.unstubAllGlobals()
    }
  })
})

describe('OpenAI Responses API 转发', () => {
  it('GPT-6 模型按 Responses 协议转发并解析缓存命中用量', async () => {
    const { app, db } = setup()
    const admin = await adminToken(app)
    const user = await registerUser(app, 'responses@example.com')
    const put = await putJson(
      app,
      '/api/admin/api-models',
      {
        online: true,
        pricingSchedule: ALL_WEEK_PEAK,
        providers: {},
        llmModels: [
          {
            id: 'gpt6-server',
            displayName: 'GPT-6 服务器',
            provider: 'openai',
            upstreamModel: 'gpt-6.1-terra',
            enabled: true,
            sortOrder: 1,
            pricing: {
              peak: { cacheHit: 0.04, cacheMiss: 2, output: 8 },
              offPeak: { cacheHit: 0.02, cacheMiss: 1, output: 4 },
            },
          },
        ],
        imageModels: [],
      },
      auth(admin),
    )
    expect(put.status).toBe(200)
    const keyPut = await putJson(
      app,
      '/api/admin/api-models/provider-key',
      { provider: 'openai', apiKey: 'sk-openai-test' },
      auth(admin),
    )
    expect(keyPut.status).toBe(200)
    const models = (await (
      await app.request('/api/ai/models', { headers: auth(user.token) })
    ).json()) as { llmModels: { id: string; protocol: string }[] }
    expect(models.llmModels.find((m) => m.id === 'gpt6-server')?.protocol).toBe('openai-responses')
    await creditBalance(db, {
      userId: user.user.userId,
      amountMicros: 10_000_000,
      kind: 'recharge',
      refType: 'test',
      refId: 'seed-responses',
    })
    const calls: { url: string; headers: Record<string, string>; body: Record<string, unknown> }[] =
      []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input)
        calls.push({
          url,
          headers: (init?.headers ?? {}) as Record<string, string>,
          body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>,
        })
        if (url === 'https://api.openai.com/v1/responses') {
          return new Response(
            JSON.stringify({
              output: [{ type: 'message', content: [{ type: 'output_text', text: 'hi' }] }],
              usage: {
                input_tokens: 1000,
                output_tokens: 500,
                input_tokens_details: { cached_tokens: 200 },
              },
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          )
        }
        throw new Error('unexpected url: ' + url)
      }),
    )
    try {
      const res = await app.request('/v1/server-models/gpt6-server/responses', {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...auth(user.token) },
        body: JSON.stringify({
          model: 'GPT-6 服务器',
          input: 'hello',
          max_output_tokens: 100,
          stream: false,
        }),
      })
      expect(res.status).toBe(200)
      expect(calls).toHaveLength(1)
      expect(calls[0]?.url).toBe('https://api.openai.com/v1/responses')
      expect(calls[0]?.headers.authorization).toBe('Bearer sk-openai-test')
      expect(calls[0]?.body.model).toBe('gpt-6.1-terra')
      expect(calls[0]?.body.max_output_tokens).toBe(100)
      const expectedCost = Math.round(200 * 0.04 + 800 * 2 + 500 * 8)
      expect(await getBalanceMicros(db, user.user.userId)).toBe(10_000_000 - expectedCost)
    } finally {
      vi.unstubAllGlobals()
    }
  })
})

describe('模型启用开关', () => {
  it('未启用的 LLM / 图片模型不会出现在项目端，图片调用也会被拒绝', async () => {
    const { app } = setup()
    const admin = await adminToken(app)
    const user = await registerUser(app, 'disabled@example.com')
    const put = await putJson(
      app,
      '/api/admin/api-models',
      {
        online: true,
        pricingSchedule: ALL_WEEK_PEAK,
        providers: {},
        llmModels: [
          {
            id: 'off-llm',
            displayName: '关闭的 LLM',
            provider: 'deepseek',
            upstreamModel: 'deepseek-flash',
            enabled: false,
            sortOrder: 1,
            pricing: {
              peak: { cacheHit: 0.04, cacheMiss: 2, output: 8 },
              offPeak: { cacheHit: 0.02, cacheMiss: 1, output: 4 },
            },
          },
        ],
        imageModels: [
          {
            id: 'off-img',
            displayName: '关闭的图片',
            enabled: false,
            sortOrder: 1,
            pricePerImage: 0.1,
            ...imageEndpoints('https://img.example/generate', {}, '{"prompt":"{{prompt}}"}'),
          },
        ],
      },
      auth(admin),
    )
    expect(put.status).toBe(200)
    const models = (await (
      await app.request('/api/ai/models', { headers: auth(user.token) })
    ).json()) as { online: boolean; llmModels: unknown[]; imageModels: unknown[] }
    expect(models.online).toBe(true)
    expect(models.llmModels).toEqual([])
    expect(models.imageModels).toEqual([])
    const imageRes = await postJson(
      app,
      '/api/ai/images/generate',
      { model: 'off-img', prompt: 'x' },
      auth(user.token),
    )
    expect(imageRes.status).toBe(404)
    expect(((await imageRes.json()) as { error: { code: string } }).error.code).toBe(
      'model_not_found',
    )
  })
})

describe('LLM 模型 API Key', () => {
  it('各提供方按模型加密保存对应 Key，并按模型配置的 token 单价计费', async () => {
    const { app, db } = setup()
    const admin = await adminToken(app)
    const user = await registerUser(app, 'model-key@example.com')
    const pricing = {
      peak: { cacheHit: 0.04, cacheMiss: 2, output: 8 },
      offPeak: { cacheHit: 0.02, cacheMiss: 1, output: 4 },
    }
    const put = await putJson(
      app,
      '/api/admin/api-models',
      {
        online: true,
        pricingSchedule: ALL_WEEK_PEAK,
        providers: {},
        llmModels: [
          {
            id: 'ds-keyed',
            displayName: 'DeepSeek 带 Key',
            provider: 'deepseek',
            upstreamModel: 'deepseek-flash',
            enabled: true,
            sortOrder: 1,
            pricing,
            apiKey: 'sk-model-secret',
          },
          {
            id: 'eo-keyed',
            displayName: 'EasyOffice 带上游 Key',
            provider: 'easyoffice',
            upstreamModel: 'claude-opus-5-5',
            enabled: true,
            sortOrder: 2,
            pricing,
            apiKey: 'sk-eo-secret',
          },
        ],
        imageModels: [],
      },
      auth(admin),
    )
    expect(put.status).toBe(200)
    const adminRes = await app.request('/api/admin/api-models', { headers: auth(admin) })
    const adminText = await adminRes.text()
    expect(adminText).not.toContain('sk-model-secret')
    expect(adminText).not.toContain('sk-eo-secret')
    const adminState = JSON.parse(adminText) as {
      item: { llmModels: { id: string; hasApiKey: boolean; apiKeyHint: string | null }[] }
    }
    const dsModel = adminState.item.llmModels.find((m) => m.id === 'ds-keyed')
    const eoModel = adminState.item.llmModels.find((m) => m.id === 'eo-keyed')
    expect(dsModel).toMatchObject({ hasApiKey: true, apiKeyHint: '…cret' })
    expect(eoModel).toMatchObject({ hasApiKey: true, apiKeyHint: '…cret' })

    // Every provider uses its per-model key; EasyOffice official API models need no separate account key.
    const models = (await (
      await app.request('/api/ai/models', { headers: auth(user.token) })
    ).json()) as { llmModels: { id: string }[] }
    expect(models.llmModels.map((m) => m.id).sort()).toEqual(['ds-keyed', 'eo-keyed'])

    await creditBalance(db, {
      userId: user.user.userId,
      amountMicros: 10_000_000,
      kind: 'recharge',
      refType: 'test',
      refId: 'seed-model-key',
    })
    const calls: { url: string; headers: Record<string, string>; body: Record<string, unknown> }[] =
      []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input)
        calls.push({
          url,
          headers: (init?.headers ?? {}) as Record<string, string>,
          body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>,
        })
        if (url === 'https://api.deepseek.com/v1/chat/completions') {
          return new Response(
            JSON.stringify({
              choices: [{ message: { content: 'ds-ok' } }],
              usage: {
                prompt_tokens: 1000,
                completion_tokens: 500,
                prompt_cache_hit_tokens: 200,
              },
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          )
        }
        if (url === 'https://easyoffice.top/api/anthropic/v1/messages') {
          return new Response(
            JSON.stringify({
              content: [{ type: 'text', text: 'eo-ok' }],
              usage: { input_tokens: 100, output_tokens: 50, cache_read_input_tokens: 20 },
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          )
        }
        throw new Error('unexpected url: ' + url)
      }),
    )
    try {
      const dsRes = await postJson(
        app,
        '/v1/server-models/ds-keyed/chat/completions',
        { model: 'DeepSeek 带 Key', messages: [{ role: 'user', content: 'hi' }], stream: false },
        auth(user.token),
      )
      expect(dsRes.status).toBe(200)
      expect(calls[0]?.headers.authorization).toBe('Bearer sk-model-secret')

      const eoRes = await postJson(
        app,
        '/v1/server-models/eo-keyed/v1/messages',
        {
          model: 'EasyOffice 带上游 Key',
          max_tokens: 64,
          messages: [{ role: 'user', content: 'hi' }],
        },
        { 'anthropic-version': '2023-06-01', ...auth(user.token) },
      )
      expect(eoRes.status).toBe(200)
      const eoCall = calls.find((call) => call.url.includes('easyoffice.top'))
      expect(eoCall?.url).toBe('https://easyoffice.top/api/anthropic/v1/messages')
      expect(eoCall?.headers['x-api-key']).toBe('sk-eo-secret')
      expect(eoCall?.headers['x-agent-type']).toBe('easyoffice')
      expect(eoCall?.body.model).toBe('claude-opus-5-5')
      const expectedCost = Math.round(
        200 * 0.04 + 800 * 2 + 500 * 8 + (20 * 0.04 + 100 * 2 + 50 * 8),
      )
      expect(await getBalanceMicros(db, user.user.userId)).toBe(10_000_000 - expectedCost)
    } finally {
      vi.unstubAllGlobals()
    }
  })
})

describe('RunningHub 异步图片任务', () => {
  it('无参考图自动转文生图，轮询任务结果并按张扣费', async () => {
    const { app, db } = setup()
    const admin = await adminToken(app)
    const user = await registerUser(app, 'runninghub@example.com')
    await creditBalance(db, {
      userId: user.user.userId,
      amountMicros: 10_000_000,
      kind: 'recharge',
      refType: 'test',
      refId: 'rh-seed',
    })
    const put = await putJson(
      app,
      '/api/admin/api-models',
      {
        online: true,
        pricingSchedule: ALL_WEEK_PEAK,
        llmModels: [],
        imageModels: [
          {
            id: 'gptimage26',
            displayName: 'gpt image2.6',
            enabled: true,
            sortOrder: 1,
            pricePerImage: 0.5,
            textToImage: {
              url: 'https://www.runninghub.ai/openapi/v2/rhart-image-g-2/text-to-image',
              headers: {
                'Content-Type': 'application/json',
                Authorization: 'Bearer rh-test-key',
              },
              bodyTemplate: JSON.stringify({
                prompt: '{{PROMPT}}',
                aspectRatio: '{{ratio_num}}',
                resolution: '2k',
              }),
              resultIndex: 0,
            },
            imageToImage: {
              url: 'https://www.runninghub.ai/openapi/v2/rhart-image-g-2/image-to-image',
              headers: {
                'Content-Type': 'application/json',
                Authorization: 'Bearer rh-test-key',
              },
              bodyTemplate: JSON.stringify({
                prompt: '{{PROMPT}}',
                imageUrls: ['{{REF_URL_1}}', '{{REF_URL_2}}', '{{REF_URL_3}}'],
                aspectRatio: '{{ratio_num}}',
                webhookUrl: 'https://api.easyoffice.top/admin-http/task/callback',
                resolution: '2k',
              }),
              resultIndex: -1,
            },
          },
        ],
      },
      auth(admin),
    )
    expect(put.status).toBe(200)
    const calls: { url: string; body: Record<string, unknown>; headers: Record<string, string> }[] =
      []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input)
        const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
        const headers = (init?.headers ?? {}) as Record<string, string>
        calls.push({ url, body, headers })
        if (url === 'https://www.runninghub.ai/openapi/v2/rhart-image-g-2/text-to-image') {
          return Response.json({
            taskId: 'rh_task_1',
            status: 'RUNNING',
            errorCode: '',
            errorMessage: '',
            results: null,
          })
        }
        if (url === 'https://www.runninghub.ai/openapi/v2/query') {
          return Response.json({
            taskId: 'rh_task_1',
            status: 'SUCCESS',
            errorCode: '',
            errorMessage: '',
            results: [{ url: 'https://cdn.example/rh.png', outputType: 'png' }],
          })
        }
        throw new Error('unexpected url: ' + url)
      }),
    )
    try {
      const res = await app.request('/api/ai/images/generate', {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...auth(user.token) },
        body: JSON.stringify({ model: 'gptimage26', prompt: 'a cat' }),
      })
      expect(res.status).toBe(200)
      const result = (await res.json()) as {
        images: { url?: string }[]
        costMicros: number
      }
      expect(result.images).toEqual([{ url: 'https://cdn.example/rh.png', mime: 'image/png' }])
      expect(result.costMicros).toBe(500_000)
      expect(calls[0]?.url).toBe(
        'https://www.runninghub.ai/openapi/v2/rhart-image-g-2/text-to-image',
      )
      expect(calls[0]?.body).toMatchObject({
        prompt: 'a cat',
        aspectRatio: '1:1',
        resolution: '2k',
      })
      expect(calls[0]?.body.imageUrls).toBeUndefined()
      expect(calls[0]?.body.webhookUrl).toBeUndefined()
      expect(calls[1]).toMatchObject({
        url: 'https://www.runninghub.ai/openapi/v2/query',
        body: { taskId: 'rh_task_1' },
      })
      const contentTypeKeys = Object.keys(calls[0]?.headers ?? {}).filter(
        (key) => key.toLowerCase() === 'content-type',
      )
      expect(contentTypeKeys).toEqual(['content-type'])
      expect(calls[0]?.headers['content-type']).toBe('application/json')
      expect(await getBalanceMicros(db, user.user.userId)).toBe(9_500_000)
    } finally {
      vi.unstubAllGlobals()
    }
  })
})

describe('图片模型文生图/图生图双链路', () => {
  it('根据参考图选择链路，并按返回结果索引取图扣费', async () => {
    const { app, db } = setup()
    const admin = await adminToken(app)
    const user = await registerUser(app, 'dual-image@example.com')
    await creditBalance(db, {
      userId: user.user.userId,
      amountMicros: 10_000_000,
      kind: 'recharge',
      refType: 'test',
      refId: 'dual-seed',
    })
    const put = await putJson(
      app,
      '/api/admin/api-models',
      {
        online: true,
        pricingSchedule: ALL_WEEK_PEAK,
        llmModels: [],
        imageModels: [
          {
            id: 'dual-model',
            displayName: '双链路模型',
            enabled: true,
            sortOrder: 1,
            pricePerImage: 0.5,
            textToImage: {
              url: 'https://text.example/generate',
              headers: { Authorization: 'Bearer text-key' },
              bodyTemplate: JSON.stringify({ kind: 'text', prompt: '{{prompt}}' }),
              resultIndex: 1,
            },
            imageToImage: {
              url: 'https://image.example/edit',
              headers: { Authorization: 'Bearer image-key' },
              bodyTemplate: JSON.stringify({
                kind: 'image',
                prompt: '{{prompt}}',
                ref: '{{REF_URL_1}}',
              }),
              resultIndex: -1,
            },
          },
        ],
      },
      auth(admin),
    )
    expect(put.status).toBe(200)
    const calls: { url: string; body: Record<string, unknown>; headers: Record<string, string> }[] =
      []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input)
        calls.push({
          url,
          body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>,
          headers: (init?.headers ?? {}) as Record<string, string>,
        })
        if (url === 'https://text.example/generate') {
          return Response.json({
            data: [
              { url: 'https://cdn/text0.png' },
              { url: 'https://cdn/text1.png' },
              { url: 'https://cdn/text2.png' },
            ],
          })
        }
        if (url === 'https://image.example/edit') {
          return Response.json({
            results: [
              { url: 'https://cdn/img0.png' },
              { url: 'https://cdn/img1.png' },
              { url: 'https://cdn/img2.png' },
            ],
          })
        }
        throw new Error('unexpected url: ' + url)
      }),
    )
    try {
      const textRes = await postJson(
        app,
        '/api/ai/images/generate',
        { model: 'dual-model', prompt: 'cat' },
        auth(user.token),
      )
      expect(textRes.status).toBe(200)
      expect(await textRes.json()).toMatchObject({
        images: [{ url: 'https://cdn/text1.png' }],
        costMicros: 500_000,
      })
      expect(calls[0]).toMatchObject({
        url: 'https://text.example/generate',
        body: { kind: 'text', prompt: 'cat' },
      })
      expect(calls[0]?.headers.Authorization).toBe('Bearer text-key')

      const imageRes = await postJson(
        app,
        '/api/ai/images/generate',
        {
          model: 'dual-model',
          prompt: 'cat',
          referenceUrls: ['https://static.example/ref.png'],
        },
        auth(user.token),
      )
      expect(imageRes.status).toBe(200)
      expect(await imageRes.json()).toMatchObject({
        images: [{ url: 'https://cdn/img2.png' }],
        costMicros: 500_000,
      })
      expect(calls[1]).toMatchObject({
        url: 'https://image.example/edit',
        body: {
          kind: 'image',
          prompt: 'cat',
          ref: 'https://static.example/ref.png',
        },
      })
      expect(calls[1]?.headers.Authorization).toBe('Bearer image-key')
      expect(await getBalanceMicros(db, user.user.userId)).toBe(9_000_000)
    } finally {
      vi.unstubAllGlobals()
    }
  })
})

describe('图片模型 SVG 结果', () => {
  it('SVG 结果按 image/svg+xml 返回，并可按结果索引选择', async () => {
    const { app, db } = setup()
    const admin = await adminToken(app)
    const user = await registerUser(app, 'svg-image@example.com')
    await creditBalance(db, {
      userId: user.user.userId,
      amountMicros: 10_000_000,
      kind: 'recharge',
      refType: 'test',
      refId: 'svg-seed',
    })
    const put = await putJson(
      app,
      '/api/admin/api-models',
      {
        online: true,
        pricingSchedule: ALL_WEEK_PEAK,
        llmModels: [],
        imageModels: [
          {
            id: 'nano-svg',
            displayName: 'Nano SVG',
            enabled: true,
            sortOrder: 1,
            pricePerImage: 0.1,
            textToImage: {
              url: 'https://svg.example/svg-layering',
              headers: {},
              bodyTemplate: JSON.stringify({ prompt: '{{prompt}}' }),
              resultIndex: 0,
              resultFormat: 'svg',
            },
            imageToImage: {
              url: 'https://svg.example/svg-layering',
              headers: {},
              bodyTemplate: JSON.stringify({ prompt: '{{prompt}}' }),
              resultIndex: 0,
              resultFormat: 'auto',
            },
          },
        ],
      },
      auth(admin),
    )
    expect(put.status).toBe(200)
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        Response.json({
          results: [
            { url: 'https://cdn.example/layered.svg', outputType: 'svg' },
            { url: 'https://cdn.example/preview.png', outputType: 'png' },
          ],
        }),
      ),
    )
    try {
      const res = await postJson(
        app,
        '/api/ai/images/generate',
        { model: 'nano-svg', prompt: 'layers' },
        auth(user.token),
      )
      expect(res.status).toBe(200)
      expect(await res.json()).toMatchObject({
        images: [{ url: 'https://cdn.example/layered.svg', mime: 'image/svg+xml' }],
      })
      expect(await getBalanceMicros(db, user.user.userId)).toBe(9_900_000)
    } finally {
      vi.unstubAllGlobals()
    }
  })
})

describe('管理员调账', () => {
  it('加款与扣款写入余额，余额不足的扣款被拒绝', async () => {
    const { app, db } = setup()
    const admin = await adminToken(app)
    const user = await registerUser(app, 'adjust@example.com')
    const add = await postJson(
      app,
      '/api/admin/api-models/credit',
      { email: user.user.email, amountYuan: 5, note: '测试加款' },
      auth(admin),
    )
    expect(add.status).toBe(200)
    expect(await getBalanceMicros(db, user.user.userId)).toBe(5_000_000)
    const tooMuch = await postJson(
      app,
      '/api/admin/api-models/credit',
      { email: user.user.email, amountYuan: -10 },
      auth(admin),
    )
    expect(tooMuch.status).toBe(400)
    expect(await getBalanceMicros(db, user.user.userId)).toBe(5_000_000)
    const sub = await postJson(
      app,
      '/api/admin/api-models/credit',
      { email: user.user.email, amountYuan: -2, note: '测试扣款' },
      auth(admin),
    )
    expect(sub.status).toBe(200)
    expect(await getBalanceMicros(db, user.user.userId)).toBe(3_000_000)
  })
})

describe('微信支付与充值', () => {
  it('回调通知验签解密，重复通知只加一次余额；充值下单创建二维码', async () => {
    const { app, db, config } = setup()
    const user = await registerUser(app, 'pay@example.com')

    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(JSON.stringify({ code_url: 'weixin://wxpay/bizpayurl?pr=test' }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }),
      ),
    )
    let orderRes: Response
    try {
      orderRes = await postJson(app, '/api/pay/wechat/order', { amountYuan: 10 }, auth(user.token))
    } finally {
      vi.unstubAllGlobals()
    }
    expect(orderRes.status).toBe(200)
    const order = (await orderRes.json()) as { orderId: string; codeUrl: string; amountFen: number }
    expect(order.amountFen).toBe(1000)
    expect(order.codeUrl).toBe('weixin://wxpay/bizpayurl?pr=test')
    expect(order.orderId).toMatch(/^EO/)

    const notify = {
      outTradeNo: order.orderId,
      transactionId: 'wx_tx_123',
      tradeState: 'SUCCESS',
      amountTotal: 1000,
      appId: config.wechatPay.appId,
      mchId: config.wechatPay.mchId,
    }
    const fakeClient = {
      configured: true,
      createNativeOrder: async () => ({ codeUrl: 'weixin://x' }),
      queryOrder: async () => ({ tradeState: 'SUCCESS' }),
      closeOrder: async () => undefined,
      verifyAndDecryptNotify: async () => notify,
    }
    const first = await handleWechatNotify(db, config, {}, '{}', fakeClient)
    expect(first.ok).toBe(true)
    expect(await getBalanceMicros(db, user.user.userId)).toBe(10_000_000)
    const second = await handleWechatNotify(db, config, {}, '{}', fakeClient)
    expect(second.ok).toBe(true)
    expect(await getBalanceMicros(db, user.user.userId)).toBe(10_000_000)
    const statusRes = await app.request(`/api/pay/wechat/order/${order.orderId}`, {
      headers: auth(user.token),
    })
    expect(statusRes.status).toBe(200)
    const status = (await statusRes.json()) as { status: string; balanceMicros: number }
    expect(status).toMatchObject({ status: 'paid', balanceMicros: 10_000_000 })

    // 签名与解密：构造真实格式的微信回调
    const payload = {
      out_trade_no: order.orderId,
      transaction_id: 'wx_tx_999',
      trade_state: 'SUCCESS',
      appid: config.wechatPay.appId,
      mchid: config.wechatPay.mchId,
      amount: { total: 1000, payer_total: 1000, currency: 'CNY' },
    }
    const nonce = randomBytes(6).toString('hex')
    const cipher = createCipheriv(
      'aes-256-gcm',
      Buffer.from(API_V3_KEY, 'utf8'),
      Buffer.from(nonce, 'utf8'),
    )
    cipher.setAAD(Buffer.from('transaction', 'utf8'))
    const ct = Buffer.concat([
      cipher.update(JSON.stringify(payload), 'utf8'),
      cipher.final(),
      cipher.getAuthTag(),
    ]).toString('base64')
    const body = JSON.stringify({
      id: 'evt1',
      resource_type: 'encrypt-resource',
      resource: {
        algorithm: 'AEAD_AES_256_GCM',
        ciphertext: ct,
        nonce,
        associated_data: 'transaction',
      },
    })
    const timestamp = String(Math.floor(Date.now() / 1000))
    const message = `${timestamp}\n${nonce}\n${body}\n`
    const signature = createSign('RSA-SHA256').update(message).sign(platformKeyPem, 'base64')
    const client = createWechatPayClient(config.wechatPay, {
      certs: [{ serialNo: 'PLATFORM_SERIAL', publicKeyPem: platformPubPem }],
    })
    const verified = await client.verifyAndDecryptNotify({
      headers: {
        'wechatpay-signature': signature,
        'wechatpay-timestamp': timestamp,
        'wechatpay-nonce': nonce,
        'wechatpay-serial': 'PLATFORM_SERIAL',
      },
      body,
    })
    expect(verified).toMatchObject({
      outTradeNo: order.orderId,
      transactionId: 'wx_tx_999',
      tradeState: 'SUCCESS',
      amountTotal: 1000,
    })
    await expect(
      client.verifyAndDecryptNotify({
        headers: {
          'wechatpay-signature': 'bad',
          'wechatpay-timestamp': timestamp,
          'wechatpay-nonce': nonce,
          'wechatpay-serial': 'PLATFORM_SERIAL',
        },
        body,
      }),
    ).rejects.toThrow()
  })
})
