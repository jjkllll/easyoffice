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
import { refreshServerAiModels } from './server-ai-models'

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
    await refreshServerAiModels({ force: true })
    return {
      ok: true,
      message: mode === 'register' ? '注册成功，已自动登录' : '登录成功',
      ...(user ? { user } : {}),
    }
  } catch (err) {
    return { ok: false, message: `请求失败：${String((err as Error)?.message ?? err)}` }
  }
}

export async function requestServicePasswordReset(emailInput: unknown): Promise<ServiceAuthResult> {
  const email = typeof emailInput === 'string' ? emailInput.trim() : ''
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return { ok: false, message: '请输入正确的邮箱地址' }
  }
  const url = apiUrl('/api/auth/password-reset/request')
  if (!url) return { ok: false, message: '服务地址未配置，无法发送验证码' }
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })
    if (!res.ok) return { ok: false, message: await readError(res) }
    const data = (await res.json().catch(() => ({}))) as { ttlMin?: unknown; devCode?: unknown }
    const ttlMin = typeof data.ttlMin === 'number' ? data.ttlMin : 10
    const dev =
      typeof data.devCode === 'string' && data.devCode ? `（开发验证码：${data.devCode}）` : ''
    return {
      ok: true,
      message: `如果该邮箱已注册，4 位验证码已发送（${ttlMin} 分钟内有效）${dev}`,
    }
  } catch (err) {
    return { ok: false, message: `请求失败：${String((err as Error)?.message ?? err)}` }
  }
}

export async function verifyServicePasswordReset(
  emailInput: unknown,
  codeInput: unknown,
): Promise<ServiceAuthResult> {
  const email = typeof emailInput === 'string' ? emailInput.trim() : ''
  const code = typeof codeInput === 'string' ? codeInput.trim() : ''
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return { ok: false, message: '请输入正确的邮箱地址' }
  }
  if (!/^\d{4}$/.test(code)) return { ok: false, message: '请输入 4 位验证码' }
  const url = apiUrl('/api/auth/password-reset/verify')
  if (!url) return { ok: false, message: '服务地址未配置，无法验证验证码' }
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, code }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })
    if (!res.ok) return { ok: false, message: await readError(res) }
    return { ok: true, message: '验证码正确，请设置新密码' }
  } catch (err) {
    return { ok: false, message: `请求失败：${String((err as Error)?.message ?? err)}` }
  }
}

export async function confirmServicePasswordReset(
  emailInput: unknown,
  codeInput: unknown,
  passwordInput: unknown,
): Promise<ServiceAuthResult> {
  const email = typeof emailInput === 'string' ? emailInput.trim() : ''
  const code = typeof codeInput === 'string' ? codeInput.trim() : ''
  const password = typeof passwordInput === 'string' ? passwordInput : ''
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return { ok: false, message: '请输入正确的邮箱地址' }
  }
  if (!/^\d{4}$/.test(code)) return { ok: false, message: '请输入 4 位验证码' }
  if (password.length < 6 || password.length > 128 || /\s/.test(password)) {
    return { ok: false, message: '新密码需为 6~128 位且不能包含空格' }
  }
  const url = apiUrl('/api/auth/password-reset/confirm')
  if (!url) return { ok: false, message: '服务地址未配置，无法重置密码' }
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, code, password, deviceId: deviceId() }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })
    if (!res.ok) return { ok: false, message: await readError(res) }
    const data = (await res.json()) as { token?: unknown; user?: unknown }
    if (typeof data.token !== 'string' || !data.token)
      return { ok: false, message: '重置响应缺少会话令牌' }
    const user = asAccount(data.user)
    storeServiceSessionToken(data.token)
    await refreshServerAiModels({ force: true })
    return {
      ok: true,
      message: '密码已重置并已自动登录',
      ...(user ? { user } : {}),
    }
  } catch (err) {
    return { ok: false, message: `请求失败：${String((err as Error)?.message ?? err)}` }
  }
}

export async function serviceAuthLogout(): Promise<ServiceAuthResult> {
  await logoutServiceSession()
  await refreshServerAiModels()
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
  ipcMain.handle(SERVICE_AUTH_CHANNELS.requestPasswordReset, (_event, email: unknown) =>
    requestServicePasswordReset(email),
  )
  ipcMain.handle(
    SERVICE_AUTH_CHANNELS.verifyPasswordReset,
    (_event, email: unknown, code: unknown) => verifyServicePasswordReset(email, code),
  )
  ipcMain.handle(
    SERVICE_AUTH_CHANNELS.confirmPasswordReset,
    (_event, email: unknown, code: unknown, password: unknown) =>
      confirmServicePasswordReset(email, code, password),
  )
}
