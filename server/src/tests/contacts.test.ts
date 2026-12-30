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

async function req(
  app: ReturnType<typeof createApp>,
  method: string,
  path: string,
  token?: string,
  body?: unknown,
) {
  return app.request(path, {
    method,
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: 'Bearer ' + token } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  })
}

type Overview = {
  userId: string
  email: string
  contacts: Array<{ userId: string; email: string }>
  incoming: Array<{ id: string; fromEmail: string; message: string }>
  outgoing: Array<{ id: string; toEmail: string }>
}

describe('contacts', () => {
  it('sends, accepts, rejects and removes contact requests', async () => {
    const { app } = setup()
    const alice = await login(app, 'alice@example.com')
    const bob = await login(app, 'bob@example.com')
    const carol = await login(app, 'carol@example.com')

    expect((await req(app, 'GET', '/api/me/contacts')).status).toBe(401)

    const sent = await req(app, 'POST', '/api/me/contacts/requests', alice.token, {
      email: 'bob@example.com',
      message: '一起做项目',
    })
    expect(sent.status).toBe(200)
    const sentBody = (await sent.json()) as { status: string; message: string }
    expect(sentBody.status).toBe('pending')

    const bobOverview = (await (
      await req(app, 'GET', '/api/me/contacts', bob.token)
    ).json()) as Overview
    expect(bobOverview.incoming).toHaveLength(1)
    expect(bobOverview.incoming[0]).toMatchObject({
      fromEmail: 'alice@example.com',
      message: '一起做项目',
    })
    const aliceOverview = (await (
      await req(app, 'GET', '/api/me/contacts', alice.token)
    ).json()) as Overview
    expect(aliceOverview.outgoing).toHaveLength(1)

    const requestId = bobOverview.incoming[0]!.id
    // non-recipient cannot accept
    expect(
      (await req(app, 'POST', '/api/me/contacts/requests/' + requestId + '/accept', carol.token))
        .status,
    ).toBe(404)
    const accepted = await req(
      app,
      'POST',
      '/api/me/contacts/requests/' + requestId + '/accept',
      bob.token,
    )
    expect(accepted.status).toBe(200)
    const afterBob = (await (
      await req(app, 'GET', '/api/me/contacts', bob.token)
    ).json()) as Overview
    const afterAlice = (await (
      await req(app, 'GET', '/api/me/contacts', alice.token)
    ).json()) as Overview
    expect(afterBob.contacts.map((c) => c.email)).toEqual(['alice@example.com'])
    expect(afterAlice.contacts.map((c) => c.email)).toEqual(['bob@example.com'])
    expect(afterBob.incoming).toHaveLength(0)
    // accepting twice fails
    expect(
      (await req(app, 'POST', '/api/me/contacts/requests/' + requestId + '/accept', bob.token))
        .status,
    ).toBe(409)
    // already contacts
    expect(
      (
        await req(app, 'POST', '/api/me/contacts/requests', alice.token, {
          email: 'bob@example.com',
        })
      ).status,
    ).toBe(409)

    // reject flow
    const carolToAlice = await req(app, 'POST', '/api/me/contacts/requests', carol.token, {
      email: 'alice@example.com',
    })
    expect(carolToAlice.status).toBe(200)
    const aliceInbox = (await (
      await req(app, 'GET', '/api/me/contacts', alice.token)
    ).json()) as Overview
    const aliceReqId = aliceInbox.incoming[0]!.id
    expect(
      (
        await req(
          app,
          'POST',
          '/api/me/contacts/requests/' + aliceReqId + '/reject',
          alice.token,
        )
      ).status,
    ).toBe(200)
    const carolOverview = (await (
      await req(app, 'GET', '/api/me/contacts', carol.token)
    ).json()) as Overview
    expect(carolOverview.outgoing).toHaveLength(0)
    expect(carolOverview.contacts).toHaveLength(0)

    // mutual pending requests auto-accept
    const a2c = await req(app, 'POST', '/api/me/contacts/requests', alice.token, {
      email: 'carol@example.com',
    })
    expect(((await a2c.json()) as { status: string }).status).toBe('pending')
    const c2a = await req(app, 'POST', '/api/me/contacts/requests', carol.token, {
      email: 'alice@example.com',
    })
    expect(c2a.status).toBe(200)
    expect(((await c2a.json()) as { status: string }).status).toBe('accepted')
    const aliceFinal = (await (
      await req(app, 'GET', '/api/me/contacts', alice.token)
    ).json()) as Overview
    expect(aliceFinal.contacts.map((c) => c.email)).toEqual(['bob@example.com', 'carol@example.com'])

    // remove contact is symmetric
    const removed = await req(app, 'DELETE', '/api/me/contacts/' + bob.user.userId, alice.token)
    expect(removed.status).toBe(200)
    const bobAfterRemove = (await (
      await req(app, 'GET', '/api/me/contacts', bob.token)
    ).json()) as Overview
    expect(bobAfterRemove.contacts).toHaveLength(0)

    // self / unknown / invalid emails
    expect(
      (
        await req(app, 'POST', '/api/me/contacts/requests', alice.token, {
          email: 'alice@example.com',
        })
      ).status,
    ).toBe(400)
    expect(
      (
        await req(app, 'POST', '/api/me/contacts/requests', alice.token, {
          email: 'nobody@example.com',
        })
      ).status,
    ).toBe(404)
    expect(
      (
        await req(app, 'POST', '/api/me/contacts/requests', alice.token, {
          email: 'not-an-email',
        })
      ).status,
    ).toBe(400)
  })

  it('shares LLM entries only with contacts and supports CRUD', async () => {
    const { app } = setup()
    const alice = await login(app, 'alice@example.com')
    const bob = await login(app, 'bob@example.com')
    const carol = await login(app, 'carol@example.com')

    expect((await req(app, 'GET', '/api/me/llm-shares')).status).toBe(401)
    const created = await req(app, 'POST', '/api/me/llm-shares', alice.token, {
      name: '本地 Qwen',
      provider: 'custom',
      model: 'qwen3-8b',
      endpoint: 'http://192.168.1.50:8080/v1',
      note: '局域网可用',
    })
    expect(created.status).toBe(201)
    const createdBody = (await created.json()) as {
      item: { id: string; name: string; endpoint: string; enabled: boolean }
    }
    const shareId = createdBody.item.id
    expect(createdBody.item).toMatchObject({
      name: '本地 Qwen',
      endpoint: 'http://192.168.1.50:8080/v1',
      enabled: true,
    })

    // non-contact cannot read shares
    expect(
      (await req(app, 'GET', '/api/contacts/' + alice.user.userId + '/shares', bob.token)).status,
    ).toBe(403)

    // become contacts
    const sent = await req(app, 'POST', '/api/me/contacts/requests', alice.token, {
      email: 'bob@example.com',
    })
    const overview = (await (
      await req(app, 'GET', '/api/me/contacts', bob.token)
    ).json()) as Overview
    await req(app, 'POST', '/api/me/contacts/requests/' + overview.incoming[0]!.id + '/accept', bob.token)
    expect(sent.status).toBe(200)

    const visible = (await (
      await req(app, 'GET', '/api/contacts/' + alice.user.userId + '/shares', bob.token)
    ).json()) as {
      contact: { email: string }
      llmShares: Array<{ id: string; name: string; model: string }>
    }
    expect(visible.contact.email).toBe('alice@example.com')
    expect(visible.llmShares.map((s) => s.name)).toEqual(['本地 Qwen'])
    // carol still cannot
    expect(
      (await req(app, 'GET', '/api/contacts/' + alice.user.userId + '/shares', carol.token)).status,
    ).toBe(403)

    // disable hides it from contacts
    const disabled = await req(
      app,
      'PATCH',
      '/api/me/llm-shares/' + shareId,
      alice.token,
      { enabled: false },
    )
    expect(disabled.status).toBe(200)
    const hidden = (await (
      await req(app, 'GET', '/api/contacts/' + alice.user.userId + '/shares', bob.token)
    ).json()) as { llmShares: unknown[] }
    expect(hidden.llmShares).toHaveLength(0)

    // non-owner cannot update/delete
    expect(
      (
        await req(app, 'PATCH', '/api/me/llm-shares/' + shareId, bob.token, { name: 'Hack' })
      ).status,
    ).toBe(404)
    expect((await req(app, 'DELETE', '/api/me/llm-shares/' + shareId, bob.token)).status).toBe(404)
    expect((await req(app, 'DELETE', '/api/me/llm-shares/' + shareId, alice.token)).status).toBe(200)
  })
})
