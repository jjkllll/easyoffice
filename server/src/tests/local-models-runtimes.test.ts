import { describe, expect, it } from 'vitest'
import { createApp } from '../app.js'
import { loadConfig } from '../config.js'
import { COLLECTIONS, MemoryDatabase } from '../db.js'
import { consoleEmailSender } from '../services/email-code.js'

function setup() {
  const config = loadConfig({
    DB_DRIVER: 'memory',
    EMAIL_PROVIDER: 'console',
    EMAIL_LOGIN_ENABLED: 'true',
    TOKEN_PEPPER: 'test-pepper',
    ADMIN_EMAILS: 'admin@example.com',
    ADMIN_PASSWORD: 'test-admin-password',
  })
  const db = new MemoryDatabase()
  return { app: createApp({ config, db, sender: consoleEmailSender }), db }
}

describe('local model catalog runtime packages', () => {
  it('serves CUDA runtime packages on the backend download URL by default', async () => {
    const { app } = setup()
    const res = await app.request('/api/local-models/catalog')
    expect(res.status).toBe(200)
    const body = (await res.json()) as {
      runtimes: {
        cuda: {
          libs: Record<string, { url: string }>
          llama: Record<string, unknown[]>
          sd: Record<string, { url: string; minSm: number }>
        }
      }
    }
    const cuda = body.runtimes.cuda
    expect(cuda.libs['linux-x64']?.url).toBe(
      'https://easyoffice.top/easyoffice/runtimes/cudart-llama-b13171-bin-ubuntu-cuda-12.8-x64.tar.gz',
    )
    expect(cuda.llama['linux-x64']).toHaveLength(2)
    expect(cuda.sd['linux-x64']).toMatchObject({ minSm: 70, maxSm: 120 })
  })

  it('lets an admin save and publish runtime package overrides', async () => {
    const { app, db } = setup()
    const login = await app.request('/api/auth/admin-login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'admin@example.com', password: 'test-admin-password' }),
    })
    expect(login.status).toBe(200)
    const { token } = (await login.json()) as { token: string }
    const headers = { authorization: 'Bearer ' + token, 'content-type': 'application/json' }
    const current = (await (
      await app.request('/api/admin/local-models/catalog', { headers })
    ).json()) as {
      item: Record<string, unknown>
    }
    const runtimes = {
      cuda: {
        libs: {
          'linux-x64': {
            url: 'https://easyoffice.top/easyoffice/runtimes/cudart-custom.tar.gz',
            sha256: 'a'.repeat(64),
            archive: 'tar.gz',
            minCuda: '12.8',
          },
        },
        llama: {
          'linux-x64': [
            {
              url: 'https://easyoffice.top/easyoffice/runtimes/llama.tar.gz',
              sha256: 'b'.repeat(64),
              archive: 'tar.gz',
              minSm: 61,
              maxSm: 61,
            },
          ],
        },
        sd: {
          'linux-x64': {
            url: 'https://easyoffice.top/easyoffice/runtimes/sd.zip',
            sha256: 'c'.repeat(64),
            archive: 'zip',
            minSm: 70,
            maxSm: 120,
          },
        },
      },
    }
    const put = await app.request('/api/admin/local-models/catalog', {
      method: 'PUT',
      headers,
      body: JSON.stringify({ ...current.item, runtimes }),
    })
    expect(put.status).toBe(200)
    const pub = (await (await app.request('/api/local-models/catalog')).json()) as {
      runtimes: { cuda: { libs: Record<string, { url: string }> } }
    }
    expect(pub.runtimes.cuda.libs['linux-x64']?.url).toContain('cudart-custom')
    const stored = await db.get<Record<string, unknown>>(
      COLLECTIONS.settings,
      'local_model_catalog',
    )
    expect((stored?.runtimes as typeof runtimes).cuda.libs['linux-x64']?.url).toContain(
      'cudart-custom',
    )
  })
})
