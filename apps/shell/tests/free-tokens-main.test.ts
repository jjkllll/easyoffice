import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const hoisted = vi.hoisted(() => ({ userData: '' }))

vi.mock('electron', () => ({
  app: {
    getPath: () => hoisted.userData,
    getVersion: () => '0.3.7',
    isPackaged: false,
  },
  ipcMain: { handle: vi.fn() },
  safeStorage: {
    isEncryptionAvailable: () => false,
    encryptString: () => Buffer.alloc(0),
    decryptString: () => '',
  },
  shell: { openExternal: vi.fn(async () => undefined) },
  webContents: { getAllWebContents: () => [] },
}))

vi.mock('@easyoffice/ai-provider', () => ({
  activeProvider: (settings: { provider?: string }) => settings.provider ?? 'easyoffice',
  defaultAiSettings: () => ({ provider: 'easyoffice', providers: {}, customEndpoints: [] }),
  resolveAiSettings: (stored: unknown, defaults: unknown) => ({
    ...(defaults as object),
    ...(stored as object),
  }),
  sanitizeAiSettings: (settings: unknown) => settings,
  upsertCustomEndpoint: (
    settings: Record<string, unknown>,
    entry: { id: string },
    activate: boolean,
  ) => ({
    ...settings,
    customEndpoints: [
      ...((settings.customEndpoints as { id: string }[] | undefined) ?? []).filter(
        (e) => e.id !== entry.id,
      ),
      entry,
    ],
    ...(activate ? { provider: 'custom', customEndpoint: entry.id } : {}),
  }),
  selectCustomEndpoint: (settings: Record<string, unknown>, id: string) => ({
    ...settings,
    customEndpoint: id,
  }),
}))

vi.mock('@easyoffice/electron-utils', () => ({
  writeJsonAtomic: (path: string, value: unknown) =>
    writeFileSync(path, JSON.stringify(value, null, 2)),
  restrictFileToOwner: () => {},
}))

vi.mock('../src/main/update-policy', () => ({
  updateServiceBaseUrl: () => 'https://api.example.test',
}))

const realFetch = globalThis.fetch.bind(globalThis)

const providerBase = (id: string) => ({
  region: 'cn',
  directInCn: true,
  claimMode: 'manual-key',
  protocol: 'openai-compatible',
  website: 'https://example.com',
  claimUrl: 'https://example.com/keys',
  freeTier: 'free tier',
  steps: ['step'],
  enabled: true,
  sortOrder: id === 'p1' ? 1 : 2,
  id,
  name: `Provider ${id}`,
  baseUrl: `https://api.example.test/${id}/v1`,
  models: [id === 'p1' ? 'm1' : 'm2'],
  defaultModel: id === 'p1' ? 'm1' : 'm2',
})

const CATALOG = {
  updatedAt: '2026-12-20T00:00:00.000Z',
  version: 3,
  title: '免费 Token',
  intro: '测试目录',
  announcement: '',
  providers: [providerBase('p1'), providerBase('p2')],
}

let failP1 = false

const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
  const url =
    typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
  if (url.startsWith('http://127.0.0.1')) return realFetch(input, init)
  if (url.startsWith('https://api.example.test/api/free-tokens/catalog')) {
    return new Response(JSON.stringify(CATALOG), {
      status: 200,
      headers: { 'content-type': 'application/json', etag: '"catalog-3"' },
    })
  }
  const match = /^https:\/\/api\.example\.test\/(p1|p2)\//.exec(url)
  if (match) {
    const id = match[1]
    if (id === 'p1' && failP1) {
      return new Response(JSON.stringify({ error: { message: 'quota exceeded' } }), { status: 429 })
    }
    const body = JSON.parse(String(init?.body ?? '{}')) as { model?: string }
    return new Response(JSON.stringify({ from: id, model: body.model }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })
  }
  throw new Error(`unexpected fetch: ${url}`)
})

type Mod = typeof import('../src/main/free-tokens')
let mod: Mod | null = null

async function waitFor<T>(fn: () => T | null, timeoutMs = 4000): Promise<T> {
  const started = Date.now()
  for (;;) {
    const value = fn()
    if (value) return value
    if (Date.now() - started > timeoutMs) throw new Error('waitFor timed out')
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
}

function readSettings(): {
  customEndpoints?: { id: string; name: string; baseUrl: string; apiKey: string; model: string }[]
} {
  return JSON.parse(readFileSync(join(hoisted.userData, 'ai-settings.json'), 'utf8')) as never
}

beforeEach(() => {
  hoisted.userData = mkdtempSync(join(tmpdir(), 'eo-free-tokens-'))
  failP1 = false
  fetchMock.mockClear()
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  mod?.closeFreeTokenGateway()
  mod = null
  vi.unstubAllGlobals()
  rmSync(hoisted.userData, { recursive: true, force: true })
})

describe('free-tokens main module (catalog + pool + loopback gateway)', () => {
  it('fetches the catalog, syncs one endpoint, saves sealed keys and routes through the gateway', async () => {
    mod = await import('../src/main/free-tokens')
    mod.initFreeTokens()

    const entry = await waitFor(() => {
      try {
        return readSettings().customEndpoints?.find((e) => e.id === 'easyoffice-free-pool') ?? null
      } catch {
        return null
      }
    })
    expect(entry).toMatchObject({ name: '免费模型（自动）', model: 'auto' })
    expect(entry!.baseUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/v1$/)
    expect(entry!.apiKey.length).toBeGreaterThan(20)

    const snapshot = await mod.getCatalogSnapshot({ refresh: true })
    expect(snapshot.source).toBe('network')
    expect(snapshot.catalog?.providers.map((p) => p.id)).toEqual(['p1', 'p2'])

    const emptyStatus = await mod.getFreeTokenStatus()
    expect(emptyStatus).toMatchObject({ gatewayReady: true, endpointId: 'easyoffice-free-pool' })
    expect(emptyStatus.providers).toHaveLength(0)

    // saving validates against the provider's free model and stores only ciphertext
    const saved = await mod.saveFreeTokenKey('p1', 'sk-test-11111111')
    expect(saved.ok).toBe(true)
    expect(saved.status?.providers).toEqual([
      expect.objectContaining({ providerId: 'p1', keyHint: '••••1111' }),
    ])
    const poolRaw = readFileSync(join(hoisted.userData, 'free-tokens', 'pool.json'), 'utf8')
    expect(poolRaw).not.toContain('sk-test-11111111')
    expect((await mod.saveFreeTokenKey('p2', 'sk-test-22222222')).ok).toBe(true)
    expect((await mod.saveFreeTokenKey('missing', 'sk-test-33333333')).ok).toBe(false)
    expect((await mod.saveFreeTokenKey('p1', 'short')).ok).toBe(false)

    // reachability probes treat any HTTP answer as reachable
    const reach = await mod.probeFreeTokenProviders(true)
    expect(reach.p1).toMatchObject({ reachable: true })
    expect(reach.p2).toMatchObject({ reachable: true })

    // explicit activation switches the active provider to the unified free endpoint
    const activated = await mod.activateFreeTokenEndpoint()
    expect(activated.ok).toBe(true)
    expect(readSettings()).toMatchObject({
      provider: 'custom',
      customEndpoint: 'easyoffice-free-pool',
    })

    const currentEntry = readSettings().customEndpoints?.find(
      (e) => e.id === 'easyoffice-free-pool',
    )
    if (!currentEntry) throw new Error('free pool endpoint missing')
    const headers = {
      authorization: `Bearer ${currentEntry.apiKey}`,
      'content-type': 'application/json',
    }

    // auth is enforced on the loopback gateway
    expect((await realFetch(`${currentEntry.baseUrl}/models`)).status).toBe(401)
    const models = await realFetch(`${currentEntry.baseUrl}/models`, {
      headers: { authorization: headers.authorization },
    })
    expect(((await models.json()) as { data: { id: string }[] }).data[0]?.id).toBe('auto')

    const chat = (body: unknown) =>
      realFetch(`${currentEntry.baseUrl}/chat/completions`, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
      })

    // auto picks p1/m1 first
    const first = await chat({ model: 'auto', messages: [{ role: 'user', content: 'hi' }] })
    expect(first.status).toBe(200)
    expect(await first.json()).toMatchObject({ from: 'p1', model: 'm1' })

    // p1 rate-limited -> fails over to p2/m2
    failP1 = true
    const second = await chat({ model: 'auto', messages: [{ role: 'user', content: 'hi' }] })
    expect(second.status).toBe(200)
    expect(await second.json()).toMatchObject({ from: 'p2', model: 'm2' })

    // explicitly requesting a catalog free model narrows the candidate list
    const explicit = await chat({ model: 'm2', messages: [{ role: 'user', content: 'hi' }] })
    expect(explicit.status).toBe(200)
    expect(await explicit.json()).toMatchObject({ from: 'p2', model: 'm2' })

    // validation reports a readable failure without saving a refused key
    const refused = await mod.saveFreeTokenKey('p1', 'sk-test-44444444')
    expect(refused.ok).toBe(false)
    expect(refused.message).toContain('429')

    // removing p2 leaves only the rate-limited p1 -> readable aggregate error
    expect((await mod.removeFreeTokenKey('p2')).ok).toBe(true)
    const failed = await chat({ model: 'auto', messages: [{ role: 'user', content: 'hi' }] })
    expect(failed.status).toBe(429)
    expect(((await failed.json()) as { error: { message: string } }).error.message).toContain(
      '全部免费来源均失败',
    )
  })

  it('saves a key locally even without connecting, and verifies the saved key later', async () => {
    mod = await import('../src/main/free-tokens')
    mod.initFreeTokens()

    const saved = mod.saveFreeTokenKeyOnly('p1', 'sk-saved-key-123456')
    expect(saved.ok).toBe(true)
    expect(saved.status?.providers.find((p) => p.providerId === 'p1')).toMatchObject({
      verified: false,
    })

    const verified = await mod.saveFreeTokenKey('p1', '')
    expect(verified.ok).toBe(true)
    expect(verified.status?.providers.find((p) => p.providerId === 'p1')).toMatchObject({
      verified: true,
    })

    const removed = await mod.removeFreeTokenKey('p1')
    expect(removed.ok).toBe(true)
    expect(removed.status?.providers.find((p) => p.providerId === 'p1')).toBeUndefined()
  })
})
