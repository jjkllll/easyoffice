import { describe, expect, it } from 'vitest'
import { createApp } from '../app.js'
import { loadConfig } from '../config.js'
import { MemoryDatabase } from '../db.js'
import { consoleEmailSender } from '../services/email-code.js'

function setup() {
  const config = loadConfig({
    DB_DRIVER: 'memory',
    EMAIL_PROVIDER: 'console',
    EMAIL_LOGIN_ENABLED: 'true',
    TOKEN_PEPPER: 'test-pepper',
    ADMIN_EMAILS: 'admin@example.com',
    ADMIN_PASSWORD: 'jjk883057',
  })
  const db = new MemoryDatabase()
  const app = createApp({ config, db, sender: consoleEmailSender })
  return { app }
}

async function login(app: ReturnType<typeof createApp>, email: string) {
  const codeRes = await app.request('/api/auth/code', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email }),
  })
  const { devCode } = (await codeRes.json()) as { devCode?: string }
  const res = await app.request('/api/auth/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, code: devCode }),
  })
  expect(res.status).toBe(200)
  return (await res.json()) as { token: string; user: { userId: string; email: string } }
}

function auth(token?: string): Record<string, string> {
  return token ? { authorization: 'Bearer ' + token } : {}
}

async function jsonReq(
  app: ReturnType<typeof createApp>,
  method: string,
  path: string,
  token: string | undefined,
  body?: unknown,
) {
  return app.request(path, {
    method,
    headers: { 'content-type': 'application/json', ...auth(token) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  })
}

describe('workgroups', () => {
  it('creates groups, manages members and enforces roles', async () => {
    const { app } = setup()
    const a = await login(app, 'alice@example.com')
    const b = await login(app, 'bob@example.com')

    expect((await jsonReq(app, 'GET', '/api/me/groups', undefined)).status).toBe(401)

    const created = await jsonReq(app, 'POST', '/api/groups', a.token, {
      name: 'Alpha',
      lanVisible: false,
    })
    expect(created.status).toBe(201)
    const createdBody = (await created.json()) as {
      group: { id: string; name: string; lanVisible: boolean; role: string; members: unknown[] }
    }
    const groupId = createdBody.group.id
    expect(createdBody.group.name).toBe('Alpha')
    expect(createdBody.group.role).toBe('owner')
    expect(createdBody.group.lanVisible).toBe(false)

    const aList = (await (await jsonReq(app, 'GET', '/api/me/groups', a.token)).json()) as {
      items: Array<{ id: string }>
    }
    expect(aList.items.map((g) => g.id)).toEqual([groupId])
    const bList0 = (await (await jsonReq(app, 'GET', '/api/me/groups', b.token)).json()) as {
      items: Array<{ id: string }>
    }
    expect(bList0.items).toHaveLength(0)

    // non-member cannot read or modify
    expect((await jsonReq(app, 'GET', '/api/groups/' + groupId, b.token)).status).toBe(403)
    expect(
      (await jsonReq(app, 'PATCH', '/api/groups/' + groupId, b.token, { name: 'Hack' })).status,
    ).toBe(403)

    // owner adds bob as reviewer
    const added = await jsonReq(app, 'POST', '/api/groups/' + groupId + '/members', a.token, {
      email: 'bob@example.com',
      role: 'reviewer',
    })
    expect(added.status).toBe(200)
    const bList = (await (await jsonReq(app, 'GET', '/api/me/groups', b.token)).json()) as {
      items: Array<{ id: string; role: string; lanVisible: boolean }>
    }
    expect(bList.items[0]).toMatchObject({ id: groupId, role: 'reviewer', lanVisible: false })

    // owner changes bob's role; bob's own list reflects it
    const roleChanged = await jsonReq(
      app,
      'PATCH',
      '/api/groups/' + groupId + '/members/' + b.user.userId,
      a.token,
      { role: 'editor' },
    )
    expect(roleChanged.status).toBe(200)
    const bListRole = (await (await jsonReq(app, 'GET', '/api/me/groups', b.token)).json()) as {
      items: Array<{ id: string; role: string }>
    }
    expect(bListRole.items[0]).toMatchObject({ id: groupId, role: 'editor' })
    const missingRole = await jsonReq(
      app,
      'PATCH',
      '/api/groups/' + groupId + '/members/u_missing',
      a.token,
      { role: 'viewer' },
    )
    expect(missingRole.status).toBe(404)

    // reviewer/editor cannot change the group or member roles
    expect(
      (await jsonReq(app, 'PATCH', '/api/groups/' + groupId, b.token, { lanVisible: true })).status,
    ).toBe(403)
    expect(
      (
        await jsonReq(
          app,
          'PATCH',
          '/api/groups/' + groupId + '/members/' + b.user.userId,
          b.token,
          {
            role: 'admin',
          },
        )
      ).status,
    ).toBe(403)

    // owner toggles LAN visibility
    const updated = await jsonReq(app, 'PATCH', '/api/groups/' + groupId, a.token, {
      lanVisible: true,
    })
    expect(updated.status).toBe(200)
    const updatedBody = (await updated.json()) as { group: { lanVisible: boolean } }
    expect(updatedBody.group.lanVisible).toBe(true)

    // member can leave; owner cannot be removed; only owner can delete
    expect(
      (
        await jsonReq(
          app,
          'DELETE',
          '/api/groups/' + groupId + '/members/' + b.user.userId,
          b.token,
        )
      ).status,
    ).toBe(200)
    const bList2 = (await (await jsonReq(app, 'GET', '/api/me/groups', b.token)).json()) as {
      items: Array<{ id: string }>
    }
    expect(bList2.items).toHaveLength(0)
    expect((await jsonReq(app, 'DELETE', '/api/groups/' + groupId, b.token)).status).toBe(403)
    expect((await jsonReq(app, 'DELETE', '/api/groups/' + groupId, a.token)).status).toBe(200)
    const gone = await jsonReq(app, 'GET', '/api/groups/' + groupId, a.token)
    expect(gone.status).toBe(404)
  })

  it('rejects unknown member emails and invalid names', async () => {
    const { app } = setup()
    const a = await login(app, 'alice@example.com')
    expect((await jsonReq(app, 'POST', '/api/groups', a.token, { name: '   ' })).status).toBe(400)
    const created = await jsonReq(app, 'POST', '/api/groups', a.token, { name: 'Beta' })
    const groupId = ((await created.json()) as { group: { id: string } }).group.id
    const missing = await jsonReq(app, 'POST', '/api/groups/' + groupId + '/members', a.token, {
      email: 'nobody@example.com',
    })
    expect(missing.status).toBe(404)
    const badRole = await jsonReq(app, 'POST', '/api/groups/' + groupId + '/members', a.token, {
      email: 'alice@example.com',
      role: 'owner',
    })
    expect(badRole.status).toBe(400)
  })

  it('serves the website workgroup page', async () => {
    const { app } = setup()
    const res = await app.request('/groups/')
    expect(res.status).toBe(200)
    expect(await res.text()).toContain('工作组')
  })
})
