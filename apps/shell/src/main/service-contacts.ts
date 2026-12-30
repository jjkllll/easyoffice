import { ipcMain } from 'electron'
import { updateServiceBaseUrl } from './update-policy'
import { currentServiceAuthToken } from './service-heartbeat'
import {
  SERVICE_CONTACT_CHANNELS,
  type ContactActionResult,
  type ContactItem,
  type ContactOverview,
  type ContactOverviewResult,
  type ContactRequestItem,
  type ContactSharesResult,
  type LlmShareInput,
  type LlmShareItem,
  type LlmShareListResult,
  type LlmSharePatch,
} from '../shared/service-contacts-api'

/**
 * Contacts + contact-facing LLM share IPC. All state lives on the official
 * backend; calls use the stored official-account session token. Shared files
 * are not handled here: they stay on each user's LAN node and are filtered by
 * contact membership there.
 */

const REQUEST_TIMEOUT_MS = 15_000

const EMPTY_OVERVIEW: ContactOverview = { contacts: [], incoming: [], outgoing: [] }

function apiUrl(path: string): string | null {
  const base = updateServiceBaseUrl()
  if (!base) return null
  return base.replace(/\/+$/, '') + path
}

async function readError(res: Response): Promise<string> {
  try {
    const body = (await res.json()) as { error?: { message?: unknown } }
    if (typeof body.error?.message === 'string' && body.error.message) return body.error.message
  } catch {
    // ignore
  }
  return '请求失败（HTTP ' + res.status + '）'
}

function asContact(raw: unknown): ContactItem | null {
  if (!raw || typeof raw !== 'object') return null
  const value = raw as Record<string, unknown>
  if (typeof value.userId !== 'string' || typeof value.email !== 'string') return null
  return {
    userId: value.userId,
    email: value.email,
    since: typeof value.since === 'string' ? value.since : '',
  }
}

function asRequest(raw: unknown, direction: 'incoming' | 'outgoing'): ContactRequestItem | null {
  if (!raw || typeof raw !== 'object') return null
  const value = raw as Record<string, unknown>
  if (typeof value.id !== 'string') return null
  return {
    id: value.id,
    direction,
    fromEmail: typeof value.fromEmail === 'string' ? value.fromEmail : '',
    toEmail: typeof value.toEmail === 'string' ? value.toEmail : '',
    message: typeof value.message === 'string' ? value.message : '',
    createdAt: typeof value.createdAt === 'string' ? value.createdAt : '',
  }
}

function asOverview(raw: unknown): ContactOverview {
  if (!raw || typeof raw !== 'object') return { ...EMPTY_OVERVIEW }
  const value = raw as Record<string, unknown>
  const contacts: ContactItem[] = []
  const incoming: ContactRequestItem[] = []
  const outgoing: ContactRequestItem[] = []
  if (Array.isArray(value.contacts)) {
    for (const item of value.contacts) {
      const contact = asContact(item)
      if (contact) contacts.push(contact)
    }
  }
  if (Array.isArray(value.incoming)) {
    for (const item of value.incoming) {
      const request = asRequest(item, 'incoming')
      if (request) incoming.push(request)
    }
  }
  if (Array.isArray(value.outgoing)) {
    for (const item of value.outgoing) {
      const request = asRequest(item, 'outgoing')
      if (request) outgoing.push(request)
    }
  }
  return { contacts, incoming, outgoing }
}

function asLlmShare(raw: unknown): LlmShareItem | null {
  if (!raw || typeof raw !== 'object') return null
  const value = raw as Record<string, unknown>
  if (typeof value.id !== 'string' || typeof value.name !== 'string') return null
  if (typeof value.model !== 'string') return null
  return {
    id: value.id,
    ...(typeof value.ownerId === 'string' ? { ownerId: value.ownerId } : {}),
    name: value.name,
    provider: typeof value.provider === 'string' ? value.provider : 'custom',
    model: value.model,
    ...(typeof value.endpoint === 'string' && value.endpoint ? { endpoint: value.endpoint } : {}),
    ...(typeof value.note === 'string' && value.note ? { note: value.note } : {}),
    enabled: value.enabled !== false,
    contactAll: value.contactAll !== false,
    updatedAt: typeof value.updatedAt === 'string' ? value.updatedAt : '',
  }
}

function parseLlmShares(raw: unknown): LlmShareItem[] {
  if (!Array.isArray(raw)) return []
  const out: LlmShareItem[] = []
  for (const entry of raw) {
    const item = asLlmShare(entry)
    if (item) out.push(item)
  }
  return out
}

export async function getContactOverview(): Promise<ContactOverviewResult> {
  const token = currentServiceAuthToken()
  const url = apiUrl('/api/me/contacts')
  if (!token || !url) return { loggedIn: false, overview: { ...EMPTY_OVERVIEW } }
  try {
    const res = await fetch(url, {
      headers: { Authorization: 'Bearer ' + token },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })
    if (res.status === 401) return { loggedIn: false, overview: { ...EMPTY_OVERVIEW } }
    if (!res.ok) {
      return {
        loggedIn: true,
        error: await readError(res),
        overview: { ...EMPTY_OVERVIEW },
      }
    }
    const data = (await res.json()) as Record<string, unknown>
    return {
      loggedIn: true,
      ...(typeof data.email === 'string' ? { email: data.email } : {}),
      ...(typeof data.userId === 'string' ? { userId: data.userId } : {}),
      overview: asOverview(data),
    }
  } catch (err) {
    return {
      loggedIn: false,
      error: String((err as Error)?.message ?? err),
      overview: { ...EMPTY_OVERVIEW },
    }
  }
}

async function contactAction(
  path: string,
  method: string,
  body?: unknown,
): Promise<ContactActionResult> {
  const token = currentServiceAuthToken()
  const url = apiUrl(path)
  if (!token || !url) return { ok: false, message: '请先在「云文件」登录官网账号' }
  try {
    const res = await fetch(url, {
      method,
      headers: {
        Authorization: 'Bearer ' + token,
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })
    if (!res.ok) return { ok: false, message: await readError(res) }
    const data = (await res.json().catch(() => ({}))) as { message?: unknown }
    return {
      ok: true,
      message: typeof data.message === 'string' && data.message ? data.message : '操作成功',
    }
  } catch (err) {
    return { ok: false, message: '请求失败：' + String((err as Error)?.message ?? err) }
  }
}

async function listLlmShares(): Promise<LlmShareListResult> {
  const token = currentServiceAuthToken()
  const url = apiUrl('/api/me/llm-shares')
  if (!token || !url) return { ok: false, loggedIn: false, items: [] }
  try {
    const res = await fetch(url, {
      headers: { Authorization: 'Bearer ' + token },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })
    if (res.status === 401) return { ok: false, loggedIn: false, items: [] }
    if (!res.ok) {
      return { ok: false, loggedIn: true, message: await readError(res), items: [] }
    }
    const data = (await res.json()) as { items?: unknown }
    return { ok: true, loggedIn: true, items: parseLlmShares(data.items) }
  } catch (err) {
    return {
      ok: false,
      loggedIn: false,
      message: String((err as Error)?.message ?? err),
      items: [],
    }
  }
}

async function llmMutation(
  path: string,
  method: string,
  body?: unknown,
): Promise<ContactActionResult> {
  const token = currentServiceAuthToken()
  const url = apiUrl(path)
  if (!token || !url) return { ok: false, message: '请先在「云文件」登录官网账号' }
  try {
    const res = await fetch(url, {
      method,
      headers: {
        Authorization: 'Bearer ' + token,
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })
    if (!res.ok) return { ok: false, message: await readError(res) }
    await res.body?.cancel().catch(() => undefined)
    return { ok: true, message: '已保存共享设置' }
  } catch (err) {
    return { ok: false, message: '请求失败：' + String((err as Error)?.message ?? err) }
  }
}

async function getContactShares(contactUserId: string): Promise<ContactSharesResult> {
  const token = currentServiceAuthToken()
  const url = apiUrl('/api/contacts/' + encodeURIComponent(contactUserId) + '/shares')
  if (!token || !url) return { ok: false, message: '请先登录官网账号', llmShares: [] }
  try {
    const res = await fetch(url, {
      headers: { Authorization: 'Bearer ' + token },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })
    if (!res.ok) return { ok: false, message: await readError(res), llmShares: [] }
    const data = (await res.json()) as {
      contact?: { userId?: unknown; email?: unknown }
      llmShares?: unknown
    }
    return {
      ok: true,
      ...(data.contact &&
      typeof data.contact.userId === 'string' &&
      typeof data.contact.email === 'string'
        ? { contact: { userId: data.contact.userId, email: data.contact.email } }
        : {}),
      llmShares: parseLlmShares(data.llmShares),
    }
  } catch (err) {
    return {
      ok: false,
      message: '读取共享失败：' + String((err as Error)?.message ?? err),
      llmShares: [],
    }
  }
}

function textOf(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value.trim() : fallback
}

export function initServiceContacts(): void {
  ipcMain.handle(SERVICE_CONTACT_CHANNELS.getContacts, () => getContactOverview())

  ipcMain.handle(
    SERVICE_CONTACT_CHANNELS.sendRequest,
    async (_event, rawEmail: unknown, rawMessage: unknown) => {
      const email = textOf(rawEmail)
      if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return { ok: false, message: '请输入正确的邮箱地址' } satisfies ContactActionResult
      }
      const message = textOf(rawMessage).slice(0, 200)
      return contactAction('/api/me/contacts/requests', 'POST', {
        email,
        ...(message ? { message } : {}),
      })
    },
  )

  ipcMain.handle(SERVICE_CONTACT_CHANNELS.acceptRequest, (_event, rawId: unknown) => {
    const id = textOf(rawId)
    if (!id) return { ok: false, message: '缺少申请 ID' } satisfies ContactActionResult
    return contactAction('/api/me/contacts/requests/' + encodeURIComponent(id) + '/accept', 'POST')
  })

  ipcMain.handle(SERVICE_CONTACT_CHANNELS.rejectRequest, (_event, rawId: unknown) => {
    const id = textOf(rawId)
    if (!id) return { ok: false, message: '缺少申请 ID' } satisfies ContactActionResult
    return contactAction('/api/me/contacts/requests/' + encodeURIComponent(id) + '/reject', 'POST')
  })

  ipcMain.handle(SERVICE_CONTACT_CHANNELS.removeContact, (_event, rawUserId: unknown) => {
    const userId = textOf(rawUserId)
    if (!userId) return { ok: false, message: '缺少联系人 ID' } satisfies ContactActionResult
    return contactAction('/api/me/contacts/' + encodeURIComponent(userId), 'DELETE')
  })

  ipcMain.handle(SERVICE_CONTACT_CHANNELS.listLlmShares, () => listLlmShares())

  ipcMain.handle(SERVICE_CONTACT_CHANNELS.createLlmShare, (_event, rawInput: unknown) => {
    const input = (rawInput && typeof rawInput === 'object' ? rawInput : {}) as LlmShareInput
    const name = textOf(input.name)
    const model = textOf(input.model)
    if (!name || !model)
      return { ok: false, message: '共享名称和模型名称不能为空' } satisfies ContactActionResult
    const body: LlmShareInput = {
      name,
      model,
      ...(textOf(input.provider) ? { provider: textOf(input.provider) } : {}),
      ...(textOf(input.endpoint) ? { endpoint: textOf(input.endpoint) } : {}),
      ...(textOf(input.note) ? { note: textOf(input.note) } : {}),
      contactAll: input.contactAll !== false,
    }
    return llmMutation('/api/me/llm-shares', 'POST', body)
  })

  ipcMain.handle(
    SERVICE_CONTACT_CHANNELS.updateLlmShare,
    (_event, rawId: unknown, rawPatch: unknown) => {
      const id = textOf(rawId)
      if (!id) return { ok: false, message: '缺少共享 ID' } satisfies ContactActionResult
      const raw = (rawPatch && typeof rawPatch === 'object' ? rawPatch : {}) as Record<
        string,
        unknown
      >
      const body: LlmSharePatch = {}
      for (const key of ['name', 'model', 'provider', 'endpoint', 'note'] as const) {
        if (raw[key] !== undefined) {
          const value = textOf(raw[key])
          if ((key === 'name' || key === 'model') && !value) {
            return { ok: false, message: '名称和模型不能为空' } satisfies ContactActionResult
          }
          body[key] = value
        }
      }
      if (typeof raw.enabled === 'boolean') body.enabled = raw.enabled
      if (typeof raw.contactAll === 'boolean') body.contactAll = raw.contactAll
      return llmMutation('/api/me/llm-shares/' + encodeURIComponent(id), 'PATCH', body)
    },
  )

  ipcMain.handle(SERVICE_CONTACT_CHANNELS.deleteLlmShare, (_event, rawId: unknown) => {
    const id = textOf(rawId)
    if (!id) return { ok: false, message: '缺少共享 ID' } satisfies ContactActionResult
    return llmMutation('/api/me/llm-shares/' + encodeURIComponent(id), 'DELETE')
  })

  ipcMain.handle(SERVICE_CONTACT_CHANNELS.getContactShares, (_event, rawUserId: unknown) => {
    const userId = textOf(rawUserId)
    if (!userId)
      return { ok: false, message: '缺少联系人 ID', llmShares: [] } satisfies ContactSharesResult
    return getContactShares(userId)
  })
}
