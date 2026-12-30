import { ipcMain } from 'electron'
import { updateServiceBaseUrl } from './update-policy'
import { currentServiceAuthToken } from './service-heartbeat'
import { getServiceAuthStatus } from './service-auth'
import {
  SERVICE_GROUP_CHANNELS,
  SERVICE_GROUP_ROLES,
  type ServiceGroup,
  type ServiceGroupList,
  type ServiceGroupMember,
  type ServiceGroupResult,
  type ServiceGroupRole,
  type ServiceGroupUpdate,
} from '../shared/service-groups-api'

/**
 * Workgroup management IPC. Groups live on the official backend (configured
 * via the website); the desktop manager calls the same /api/groups endpoints
 * with the stored official-account session token. The transfer node and this
 * page always talk to the same backend URL.
 */

const REQUEST_TIMEOUT_MS = 15_000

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

function isRole(value: unknown): value is ServiceGroupRole {
  return typeof value === 'string' && (SERVICE_GROUP_ROLES as readonly string[]).includes(value)
}

function parseGroup(raw: unknown): ServiceGroup | null {
  if (!raw || typeof raw !== 'object') return null
  const value = raw as Record<string, unknown>
  if (typeof value.id !== 'string' || typeof value.name !== 'string') return null
  const members: ServiceGroupMember[] = []
  if (Array.isArray(value.members)) {
    for (const entry of value.members) {
      if (!entry || typeof entry !== 'object') continue
      const m = entry as Record<string, unknown>
      if (typeof m.userId !== 'string' || typeof m.email !== 'string' || !isRole(m.role)) continue
      members.push({
        userId: m.userId,
        email: m.email,
        role: m.role,
        joinedAt: typeof m.joinedAt === 'string' ? m.joinedAt : '',
      })
    }
  }
  return {
    id: value.id,
    name: value.name,
    ownerId: typeof value.ownerId === 'string' ? value.ownerId : '',
    lanVisible: value.lanVisible === true,
    role: isRole(value.role) ? value.role : 'viewer',
    members,
    createdAt: typeof value.createdAt === 'string' ? value.createdAt : '',
    updatedAt: typeof value.updatedAt === 'string' ? value.updatedAt : '',
  }
}

export async function listServiceGroups(): Promise<ServiceGroupList> {
  const token = currentServiceAuthToken()
  const url = apiUrl('/api/me/groups')
  if (!token || !url) return { loggedIn: false, groups: [] }
  try {
    const [groupsRes, status] = await Promise.all([
      fetch(url, {
        headers: { Authorization: 'Bearer ' + token },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      }),
      getServiceAuthStatus(),
    ])
    if (groupsRes.status === 401 || !status.loggedIn) {
      return { loggedIn: false, groups: [] }
    }
    if (!groupsRes.ok) {
      return { loggedIn: true, groups: [], error: await readError(groupsRes) }
    }
    const data = (await groupsRes.json()) as { items?: unknown }
    const groups: ServiceGroup[] = []
    if (Array.isArray(data.items)) {
      for (const item of data.items) {
        const group = parseGroup(item)
        if (group) groups.push(group)
      }
    }
    return {
      loggedIn: true,
      ...(status.user?.email ? { email: status.user.email } : {}),
      ...(status.user?.userId ? { userId: status.user.userId } : {}),
      groups,
    }
  } catch (err) {
    return { loggedIn: false, groups: [], error: String((err as Error)?.message ?? err) }
  }
}

async function mutate(path: string, method: string, body?: unknown): Promise<ServiceGroupResult> {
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
    const data = (await res.json().catch(() => ({}))) as { group?: unknown }
    const group = parseGroup(data.group)
    const list = await listServiceGroups()
    return { ok: true, message: '', list, ...(group ? { group } : {}) }
  } catch (err) {
    return { ok: false, message: '请求失败：' + String((err as Error)?.message ?? err) }
  }
}

function cleanId(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function cleanName(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

export function initServiceGroups(): void {
  ipcMain.handle(SERVICE_GROUP_CHANNELS.list, () => listServiceGroups())

  ipcMain.handle(
    SERVICE_GROUP_CHANNELS.create,
    async (_event, rawName: unknown, lanVisible: unknown) => {
      const name = cleanName(rawName)
      if (!name || name.length > 60) return { ok: false, message: '工作组名称需为 1~60 个字符' }
      const result = await mutate('/api/groups', 'POST', { name, lanVisible: lanVisible === true })
      return result.ok ? { ...result, message: '已创建工作组「' + name + '」' } : result
    },
  )

  ipcMain.handle(
    SERVICE_GROUP_CHANNELS.update,
    async (_event, rawId: unknown, rawPatch: unknown) => {
      const id = cleanId(rawId)
      if (!id) return { ok: false, message: '缺少工作组 ID' }
      const patch = (rawPatch && typeof rawPatch === 'object' ? rawPatch : {}) as ServiceGroupUpdate
      const body: ServiceGroupUpdate = {}
      if (patch.name !== undefined) {
        const name = cleanName(patch.name)
        if (!name || name.length > 60) return { ok: false, message: '工作组名称需为 1~60 个字符' }
        body.name = name
      }
      if (patch.lanVisible !== undefined) body.lanVisible = patch.lanVisible === true
      if (Object.keys(body).length === 0) return { ok: false, message: '没有需要保存的修改' }
      const result = await mutate('/api/groups/' + encodeURIComponent(id), 'PATCH', body)
      return result.ok ? { ...result, message: '已保存工作组设置' } : result
    },
  )

  ipcMain.handle(SERVICE_GROUP_CHANNELS.remove, async (_event, rawId: unknown) => {
    const id = cleanId(rawId)
    if (!id) return { ok: false, message: '缺少工作组 ID' }
    const result = await mutate('/api/groups/' + encodeURIComponent(id), 'DELETE')
    return result.ok ? { ...result, message: '已删除工作组' } : result
  })

  ipcMain.handle(
    SERVICE_GROUP_CHANNELS.addMember,
    async (_event, rawId: unknown, rawEmail: unknown, rawRole: unknown) => {
      const id = cleanId(rawId)
      const email = cleanName(rawEmail).toLowerCase()
      if (!id) return { ok: false, message: '缺少工作组 ID' }
      if (!email) return { ok: false, message: '请输入成员邮箱' }
      const role = isRole(rawRole) && rawRole !== 'owner' ? rawRole : 'editor'
      const result = await mutate('/api/groups/' + encodeURIComponent(id) + '/members', 'POST', {
        email,
        role,
      })
      return result.ok ? { ...result, message: '已保存成员' } : result
    },
  )

  ipcMain.handle(
    SERVICE_GROUP_CHANNELS.setMemberRole,
    async (_event, rawId: unknown, rawUserId: unknown, rawRole: unknown) => {
      const id = cleanId(rawId)
      const userId = cleanId(rawUserId)
      if (!id || !userId) return { ok: false, message: '缺少成员信息' }
      if (!isRole(rawRole) || rawRole === 'owner') {
        return { ok: false, message: '成员角色只能是 admin / editor / reviewer / viewer' }
      }
      const result = await mutate(
        '/api/groups/' + encodeURIComponent(id) + '/members/' + encodeURIComponent(userId),
        'PATCH',
        { role: rawRole },
      )
      return result.ok ? { ...result, message: '已更新成员角色' } : result
    },
  )

  ipcMain.handle(
    SERVICE_GROUP_CHANNELS.removeMember,
    async (_event, rawId: unknown, rawUserId: unknown) => {
      const id = cleanId(rawId)
      const userId = cleanId(rawUserId)
      if (!id || !userId) return { ok: false, message: '缺少成员信息' }
      const result = await mutate(
        '/api/groups/' + encodeURIComponent(id) + '/members/' + encodeURIComponent(userId),
        'DELETE',
      )
      return result.ok ? { ...result, message: '已移除成员' } : result
    },
  )
}
