import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const hoisted = vi.hoisted(() => ({ userData: '' }))

vi.mock('electron', () => ({
  app: {
    getPath: () => hoisted.userData,
  },
  shell: { openExternal: vi.fn() },
  webContents: { getAllWebContents: () => [] },
}))

vi.mock('../src/main/update-policy', () => ({
  updateServiceBaseUrl: () => 'https://api.example.test',
}))

vi.mock('@easyoffice/electron-utils', () => ({
  writeJsonAtomic: (path: string, value: unknown) =>
    writeFileSync(path, JSON.stringify(value, null, 2)),
  restrictFileToOwner: () => {},
}))

const fetchMock = vi.fn()

beforeEach(() => {
  hoisted.userData = mkdtempSync(join(tmpdir(), 'eo-service-auth-'))
  vi.resetModules()
  fetchMock.mockReset()
  fetchMock.mockImplementation(async () => new Response('{}', { status: 200 }))
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  vi.unstubAllGlobals()
  rmSync(hoisted.userData, { recursive: true, force: true })
})

describe('service session token (no heartbeat)', () => {
  it('stores and reads the session token without sending startup requests', async () => {
    const mod = await import('../src/main/service-heartbeat')
    mod.storeServiceSessionToken('session-token-1')
    expect(mod.currentServiceAuthToken()).toBe('session-token-1')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('clears the local token on logout and posts the logout request once', async () => {
    const mod = await import('../src/main/service-heartbeat')
    const authFile = join(hoisted.userData, 'service-auth.json')
    mod.storeServiceSessionToken('session-token-2')
    expect(existsSync(authFile)).toBe(true)
    await mod.logoutServiceSession()
    expect(existsSync(authFile)).toBe(false)
    expect(mod.currentServiceAuthToken()).toBeNull()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).toBe('https://api.example.test/api/auth/logout')
    expect(init.headers).toMatchObject({ Authorization: 'Bearer session-token-2' })
  })
})
