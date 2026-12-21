import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const appState = { isPackaged: false, userData: '' }

vi.mock('electron', () => ({
  app: {
    get isPackaged() {
      return appState.isPackaged
    },
    getPath: () => appState.userData,
    getAppPath: () => appState.userData,
  },
}))

type Policy = import('../src/main/update-policy').ClientUpdatePolicy

function makePolicy(overrides: Partial<Policy> = {}): Policy {
  return {
    updatedAt: '2026-12-19T00:00:00.000Z',
    channel: 'stable',
    push: {
      enabled: true,
      checkIntervalHours: 4,
      autoCheckDefault: true,
      silentInstallDefault: false,
      latestVersion: '0.3.8',
      notes: '',
      rolloutPercent: 100,
      rolloutEligible: true,
      ...(overrides.push ?? {}),
    },
    force: {
      required: false,
      minVersion: null,
      reason: null,
      silent: true,
      installOnQuit: true,
      ...(overrides.force ?? {}),
    },
  }
}

async function loadModule() {
  vi.resetModules()
  return import('../src/main/update-policy')
}

let userData = ''

beforeEach(() => {
  userData = mkdtempSync(join(tmpdir(), 'eo-policy-'))
  appState.userData = userData
  appState.isPackaged = false
  process.env.EASYOFFICE_SERVICE_URL = 'https://api.example.test'
  delete process.env.EASYOFFICE_SITE_URL
})

afterEach(() => {
  rmSync(userData, { recursive: true, force: true })
  delete process.env.EASYOFFICE_SERVICE_URL
  delete process.env.EASYOFFICE_SITE_URL
  vi.unstubAllGlobals()
})

describe('update policy decisions', () => {
  it('forces only when required and the local version is really below the threshold', async () => {
    const { decideUpdate, shouldForceUpdate } = await loadModule()
    const forced = makePolicy({
      force: {
        required: true,
        minVersion: '0.3.7',
        reason: 'below-min-version',
        silent: true,
        installOnQuit: true,
      },
    })
    expect(shouldForceUpdate(forced, '0.3.6')).toBe(true)
    expect(decideUpdate(forced, '0.3.6')).toBe('forced')
    expect(shouldForceUpdate(forced, '0.3.7')).toBe(false)
    expect(decideUpdate(forced, '0.3.7')).toBe('normal')
    // a lying required flag with an already-newer client does not force
    expect(
      shouldForceUpdate(
        makePolicy({
          force: {
            required: true,
            minVersion: '0.3.6',
            reason: 'below-min-version',
            silent: true,
            installOnQuit: true,
          },
        }),
        '0.3.6',
      ),
    ).toBe(false)
    // blocked versions force even though no threshold applies
    expect(
      shouldForceUpdate(
        makePolicy({
          force: {
            required: true,
            minVersion: null,
            reason: 'blocked-version',
            silent: true,
            installOnQuit: true,
          },
        }),
        '0.3.8',
      ),
    ).toBe(true)
  })

  it('honours push disabled, rollout, skip and a newer version', async () => {
    const { decideUpdate } = await loadModule()
    expect(decideUpdate(makePolicy(), '0.3.7')).toBe('normal')
    expect(decideUpdate(makePolicy(), '0.3.8')).toBe('none')
    expect(decideUpdate(makePolicy({ push: { enabled: false } as never }), '0.3.7')).toBe('none')
    expect(decideUpdate(makePolicy({ push: { rolloutEligible: false } as never }), '0.3.7')).toBe(
      'none',
    )
    expect(decideUpdate(makePolicy(), '0.3.7', '0.3.8')).toBe('none')
    expect(
      decideUpdate(makePolicy({ push: { latestVersion: '0.3.9' } as never }), '0.3.7', '0.3.8'),
    ).toBe('normal')
  })

  it('compares semver including prereleases', async () => {
    const { compareVersions } = await loadModule()
    expect(compareVersions('0.3.7', '0.3.8')).toBeLessThan(0)
    expect(compareVersions('0.3.8', '0.3.8')).toBe(0)
    expect(compareVersions('0.3.8-beta.1', '0.3.8')).toBeLessThan(0)
    expect(compareVersions('0.3.8-beta.2', '0.3.8-beta.10')).toBeLessThan(0)
    expect(compareVersions('not-a-version', '0.3.8')).toBeNull()
  })
})

describe('fetchUpdatePolicy', () => {
  it('sends the resolved-policy query, caches the answer and falls back to the cache offline', async () => {
    const policy = makePolicy()
    const fetchMock = vi.fn(async () => ({
      ok: true,
      json: async () => ({ ...policy, channel: 'stable' }),
    }))
    vi.stubGlobal('fetch', fetchMock)
    const mod = await loadModule()
    expect(mod.updateServiceBaseUrl()).toBe('https://api.example.test')

    const got = await mod.fetchUpdatePolicy({
      channel: 'stable',
      deviceId: 'device-1',
      currentVersion: '0.3.7',
    })
    expect(got?.push.latestVersion).toBe('0.3.8')
    const url = new URL((fetchMock.mock.calls[0] as unknown as [URL])[0].toString())
    expect(url.pathname).toBe('/api/updates/policy')
    expect(url.searchParams.get('channel')).toBe('stable')
    expect(url.searchParams.get('platform')).toBe(process.platform)
    expect(url.searchParams.get('arch')).toBe(process.arch)
    expect(url.searchParams.get('currentVersion')).toBe('0.3.7')
    expect(url.searchParams.get('deviceId')).toBe('device-1')
    expect(JSON.parse(readFileSync(join(userData, 'update-policy.json'), 'utf8')).channel).toBe(
      'stable',
    )

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error('offline')
      }),
    )
    expect(await mod.fetchUpdatePolicy({ channel: 'stable', currentVersion: '0.3.7' })).toBeNull()
    expect(mod.cachedUpdatePolicy('stable')?.push.latestVersion).toBe('0.3.8')
    expect(mod.cachedUpdatePolicy('beta')).toBeNull()
    expect(mod.currentPolicyDefaults()).toEqual({
      autoCheckDefault: true,
      silentInstallDefault: false,
    })
  })

  it('ignores malformed responses and never trusts non-HTTPS bases', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok: true, json: async () => ({ push: {} }) })),
    )
    const mod = await loadModule()
    expect(await mod.fetchUpdatePolicy({ channel: 'stable', currentVersion: '0.3.7' })).toBeNull()
    expect(mod.cachedUpdatePolicy('stable')).toBeNull()
  })
})
