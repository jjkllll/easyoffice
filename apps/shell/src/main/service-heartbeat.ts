import { readFileSync, unlinkSync } from 'node:fs'
import { release as osRelease } from 'node:os'
import { join } from 'node:path'
import { app } from 'electron'
import { restrictFileToOwner, writeJsonAtomic } from '@easyoffice/electron-utils'
import { ensureAnalyticsClientState } from './analytics'
import { updateServiceBaseUrl } from './update-policy'

/**
 * 桌面端对官网服务的数据上报：每台安装一个稳定匿名 deviceId（复用现有随机安装 ID，
 * 不是硬件序列号），启动上报一次 coldStart，之后每 5 分钟心跳；只报设备号、版本、
 * 平台/架构、系统版本与（有登录态时的）Bearer token，不采集文档内容。
 *
 * 没有/过期登录态时自动按匿名设备记录，不报错、不强制注册；
 * 登录 token 存在 userData/service-auth.json（仅主进程可读，0600），由后续登录流程写入。
 */

export const HEARTBEAT_INTERVAL_MS = 5 * 60_000
const FIRST_HEARTBEAT_DELAY_MS = 2_000
const REQUEST_TIMEOUT_MS = 8_000

function appSettingsPath(): string {
  return join(app.getPath('userData'), 'app-settings.json')
}

function authFile(): string {
  return join(app.getPath('userData'), 'service-auth.json')
}

function readStoredToken(): string | null {
  try {
    const raw = JSON.parse(readFileSync(authFile(), 'utf8')) as { token?: unknown }
    return typeof raw.token === 'string' && raw.token.trim() ? raw.token.trim() : null
  } catch {
    return null
  }
}

function clearStoredToken(): void {
  try {
    unlinkSync(authFile())
  } catch {
    // already gone
  }
}

/** 登录流程写入 session token（后续邮箱/网页登录接入时调用；当前不影响匿名使用）。 */
export function storeServiceSessionToken(rawToken: string): void {
  const trimmed = rawToken.trim()
  if (!trimmed) return
  writeJsonAtomic(authFile(), { token: trimmed, savedAt: new Date().toISOString() }, 0o600)
  restrictFileToOwner(authFile())
  // 让正在运行的心跳/云文件立即用上新会话
  sessionToken = trimmed
}

let sessionToken: string | null = null
let started = false
let sending = false

/** 当前登录会话 token（未登录/未初始化时返回 null）；供文件上传等已登录功能使用。 */
export function currentServiceAuthToken(): string | null {
  return sessionToken ?? readStoredToken()
}

function currentDeviceId(): string {
  return ensureAnalyticsClientState(appSettingsPath()).clientId
}

export async function sendServiceHeartbeat(baseUrl: string, coldStart: boolean): Promise<void> {
  if (sending) return
  sending = true
  try {
    const deviceId = currentDeviceId()
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'X-Device-Id': deviceId,
    }
    const currentToken = currentServiceAuthToken()
    if (currentToken) headers.Authorization = `Bearer ${currentToken}`
    const res = await fetch(`${baseUrl.replace(/\/+$/, '')}/api/devices/heartbeat`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        deviceId,
        appVersion: app.getVersion(),
        platform: process.platform,
        arch: process.arch,
        osVersion:
          typeof process.getSystemVersion === 'function' ? process.getSystemVersion() : osRelease(),
        coldStart,
      }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })
    await res.body?.cancel().catch(() => undefined)
  } catch {
    // 离线/服务不可用：静默忽略，下次心跳再试；不阻塞应用、不弹窗
  } finally {
    sending = false
  }
}

/** 启动时如果本地有登录 token，先向 /api/me 校验（自动恢复登录态；401 则静默回退匿名）。 */
async function refreshAuthState(baseUrl: string): Promise<void> {
  if (!sessionToken) return
  try {
    const res = await fetch(`${baseUrl.replace(/\/+$/, '')}/api/me`, {
      headers: { Authorization: `Bearer ${sessionToken}` },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })
    await res.body?.cancel().catch(() => undefined)
    if (res.status === 401) {
      sessionToken = null
      clearStoredToken()
    }
  } catch {
    // 离线：保留 token，下次再校验
  }
}

export async function logoutServiceSession(): Promise<void> {
  const baseUrl = updateServiceBaseUrl()
  const current = sessionToken ?? readStoredToken()
  sessionToken = null
  clearStoredToken()
  if (!baseUrl || !current) return
  try {
    const res = await fetch(`${baseUrl.replace(/\/+$/, '')}/api/auth/logout`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${current}` },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })
    await res.body?.cancel().catch(() => undefined)
  } catch {
    // 服务端不可达时本地 token 已清除，客户端仍算退出成功
  }
}

export function initServiceHeartbeat(): void {
  if (started) return
  started = true
  const baseUrl = updateServiceBaseUrl()
  if (!baseUrl) return
  sessionToken = readStoredToken()
  void refreshAuthState(baseUrl)
  setTimeout(() => {
    void sendServiceHeartbeat(baseUrl, true)
  }, FIRST_HEARTBEAT_DELAY_MS)
  setInterval(() => {
    void sendServiceHeartbeat(baseUrl, false)
  }, HEARTBEAT_INTERVAL_MS)
}
