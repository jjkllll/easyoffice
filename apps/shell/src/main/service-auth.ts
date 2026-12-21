import { join } from 'node:path'
import { app, ipcMain } from 'electron'
import { ensureAnalyticsClientState } from './analytics'
import { updateServiceBaseUrl } from './update-policy'
import {
  currentServiceAuthToken,
  logoutServiceSession,
  storeServiceSessionToken,
} from './service-heartbeat'
import {
  SERVICE_AUTH_CHANNELS,
  type ServiceAccount,
  type ServiceAuthResult,
  type ServiceAuthSnapshot,
} from '../shared/service-auth-api'

const REQUEST_TIMEOUT_MS = 15_000

function apiUrl(path: string): string | null {
  const base = updateServiceBaseUrl()
  if (!base) return null
  return `${base.replace(/\/+$/, '')}${path}`
}

function deviceId(): string {
  return ensureAnalyticsClientState(join(app.getPath('userData'), 'app-settings.json')).clientId
}

async function readError(res: Response): Promise<string> {
  try {
    const body = (await res.json()) as { error?: { message?: unknown } }
    if (typeof body.error?.message === 'string' && body.error.message) return body.error.message
  } catch {
    // ignore
  }
  return `请求失败（HTTP ${res.status}）`
}

function asAccount(raw: unknown): ServiceAccount | null {
  if (!raw || typeof raw !== 'object') return null
  const user = raw as Record<string, unknown>
  if (typeof user.userId !== 'string' || typeof user.email !== 'string') return null
  return {
    userId: user.userId,
    ...(typeof user.seq === 'number' ? { seq: user.seq } : {}),
    email: user.email,
    status: user.status === 'disabled' ? 'disabled' : 'active',
    createdAt: String(user.createdAt ?? ''),
    ...(typeof user.registerIp === 'string' ? { registerIp: user.registerIp } : {}),
    loginCount: Number(user.loginCount ?? 0),
    usageCount: Number(user.usageCount ?? 0),
    usageSec: Number(user.usageSec ?? 0),
    ...(user.isAdmin === true ? { isAdmin: true } : {}),
  }
}

export async function getServiceAuthStatus(): Promise<ServiceAuthSnapshot> {
  const token = currentServiceAuthToken()
  const url = apiUrl('/api/me')
  if (!token || !url) return { loggedIn: false, user: null }
  try {
    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })
    if (res.status === 401) return { loggedIn: false, user: null }
    if (!res.ok) return { loggedIn: false, user: null, error: await readError(res) }
    const data = (await res.json()) as { user?: unknown }
    const user = asAccount(data.user)
    if (!user) return { loggedIn: false, user: null, error: '账号信息格式不正确' }
    return { loggedIn: true, user }
  } catch (err) {
    return { loggedIn: false, user: null, error: String((err as Error)?.message ?? err) }
  }
}

async function authenticate(
  mode: 'login' | 'register',
  emailInput: unknown,
  passwordInput: unknown,
): Promise<ServiceAuthResult> {
  const email = typeof emailInput === 'string' ? emailInput.trim() : ''
  const password = typeof passwordInput === 'string' ? passwordInput : ''
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
    return { ok: false, message: '请输入正确的邮箱地址' }
  if (password.length < 6 || password.length > 128 || /\s/.test(password)) {
    return { ok: false, message: '密码需为 6~128 位且不能包含空格' }
  }
  const url = apiUrl(mode === 'register' ? '/api/auth/register' : '/api/auth/password-login')
  if (!url) return { ok: false, message: '服务地址未配置，无法登录' }
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password, deviceId: deviceId() }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })
    if (!res.ok) return { ok: false, message: await readError(res) }
    const data = (await res.json()) as { token?: unknown; user?: unknown }
    if (typeof data.token !== 'string' || !data.token)
      return { ok: false, message: '登录响应缺少会话令牌' }
    const user = asAccount(data.user)
    storeServiceSessionToken(data.token)
    return {
      ok: true,
      message: mode === 'register' ? '注册成功，已自动登录' : '登录成功',
      ...(user ? { user } : {}),
    }
  } catch (err) {
    return { ok: false, message: `请求失败：${String((err as Error)?.message ?? err)}` }
  }
}

export async function serviceAuthLogout(): Promise<ServiceAuthResult> {
  await logoutServiceSession()
  return { ok: true, message: '已退出登录' }
}

export function initServiceAuth(): void {
  ipcMain.handle(SERVICE_AUTH_CHANNELS.getStatus, () => getServiceAuthStatus())
  ipcMain.handle(SERVICE_AUTH_CHANNELS.login, (_event, email: unknown, password: unknown) =>
    authenticate('login', email, password),
  )
  ipcMain.handle(SERVICE_AUTH_CHANNELS.register, (_event, email: unknown, password: unknown) =>
    authenticate('register', email, password),
  )
  ipcMain.handle(SERVICE_AUTH_CHANNELS.logout, () => serviceAuthLogout())
}
