import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const hoisted = vi.hoisted(() => ({ userData: '' }))

vi.mock('electron', () => ({
  app: {
    getPath: () => hoisted.userData,
    getVersion: () => '0.3.8',
  },
  shell: { openExternal: vi.fn() },
  webContents: { getAllWebContents: () => [] },
}))

vi.mock('../src/main/update-policy', () => ({
  updateServiceBaseUrl: () => 'https://api.example.test',
}))

vi.mock('../src/main/analytics', () => ({
  ensureAnalyticsClientState: () => ({
    clientId: '11111111-1111-4111-8111-111111111111',
    firstLaunchPending: false,
  }),
}))

vi.mock('@easyoffice/electron-utils', () => ({
  writeJsonAtomic: (path: string, value: unknown) =>
    writeFileSync(path, JSON.stringify(value, null, 2)),
  restrictFileToOwner: () => {},
}))

const fetchMock = vi.fn()

beforeEach(() => {
  hoisted.userData = mkdtempSync(join(tmpdir(), 'eo-heartbeat-'))
  vi.useFakeTimers()
  vi.resetModules()
  fetchMock.mockReset()
  fetchMock.mockImplementation(async () => new Response('{}', { status: 200 }))
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  rmSync(hoisted.userData, { recursive: true, force: true })
})

function heartbeatCalls() {
  return fetchMock.mock.calls.filter((call) => String(call[0]).endsWith('/api/devices/heartbeat'))
}

describe('service heartbeat', () => {
  it('sends an anonymous cold-start heartbeat then periodic ones without forcing login', async () => {
    const mod = await import('../src/main/service-heartbeat')
    mod.initServiceHeartbeat()
    await vi.advanceTimersByTimeAsync(2_000)
    expect(heartbeatCalls()).toHaveLength(1)
    const [url, init] = heartbeatCalls()[0] as [string, RequestInit]
    expect(url).toBe('https://api.example.test/api/devices/heartbeat')
    const headers = init.headers as Record<string, string>
    expect(headers['X-Device-Id']).toBe('11111111-1111-4111-8111-111111111111')
    expect(headers.Authorization).toBeUndefined()
    const body = JSON.parse(String(init.body)) as Record<string, unknown>
    expect(body).toMatchObject({
      deviceId: '11111111-1111-4111-8111-111111111111',
      appVersion: '0.3.8',
      coldStart: true,
    })
    expect(body).toHaveProperty('platform')
    expect(body).toHaveProperty('arch')
    expect(body).toHaveProperty('osVersion')

    await vi.advanceTimersByTimeAsync(mod.HEARTBEAT_INTERVAL_MS)
    expect(heartbeatCalls()).toHaveLength(2)
    const secondBody = JSON.parse(
      String((heartbeatCalls()[1] as [string, RequestInit])[1].body),
    ) as Record<string, unknown>
    expect(secondBody.coldStart).toBe(false)
  })

  it('attaches a stored session token and validates it at startup', async () => {
    writeFileSync(
      join(hoisted.userData, 'service-auth.json'),
      JSON.stringify({ token: 'session-token-1' }),
    )
    fetchMock.mockImplementation(async (url: string) => {
      if (String(url).endsWith('/api/me')) return new Response('{}', { status: 200 })
      return new Response('{}', { status: 200 })
    })
    const mod = await import('../src/main/service-heartbeat')
    mod.initServiceHeartbeat()
    await vi.advanceTimersByTimeAsync(2_000)
    const meCall = fetchMock.mock.calls.find((call) => String(call[0]).endsWith('/api/me'))
    expect(meCall).toBeTruthy()
    expect((meCall![1] as RequestInit).headers).toMatchObject({
      Authorization: 'Bearer session-token-1',
    })
    const hb = heartbeatCalls()[0] as [string, RequestInit]
    expect((hb[1].headers as Record<string, string>).Authorization).toBe('Bearer session-token-1')
  })

  it('silently falls back to anonymous when the stored token is rejected (401)', async () => {
    const authFile = join(hoisted.userData, 'service-auth.json')
    writeFileSync(authFile, JSON.stringify({ token: 'expired-token' }))
    fetchMock.mockImplementation(async (url: string) => {
      if (String(url).endsWith('/api/me')) return new Response('{}', { status: 401 })
      return new Response('{}', { status: 200 })
    })
    const mod = await import('../src/main/service-heartbeat')
    mod.initServiceHeartbeat()
    await vi.advanceTimersByTimeAsync(2_000)
    const hb = heartbeatCalls()[0] as [string, RequestInit]
    expect((hb[1].headers as Record<string, string>).Authorization).toBeUndefined()
    expect(() => readFileSync(authFile)).toThrow()
  })
})
