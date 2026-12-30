import { readFileSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { app } from 'electron'
import { restrictFileToOwner, writeJsonAtomic } from '@easyoffice/electron-utils'
import { updateServiceBaseUrl } from './update-policy'

/** 存储官网账号会话 token；不发送心跳、不在启动时轮询账号。 */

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

/** 登录流程写入 session token，后续受保护接口与按需刷新代码读取。 */
export function storeServiceSessionToken(rawToken: string): void {
  const trimmed = rawToken.trim()
  if (!trimmed) return
  writeJsonAtomic(authFile(), { token: trimmed, savedAt: new Date().toISOString() }, 0o600)
  restrictFileToOwner(authFile())
  sessionToken = trimmed
}

let sessionToken: string | null = null

/** 当前登录会话 token（未登录/未初始化时返回 null）；供文件上传等已登录功能使用。 */
export function currentServiceAuthToken(): string | null {
  return sessionToken ?? readStoredToken()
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
      signal: AbortSignal.timeout(8_000),
    })
    await res.body?.cancel().catch(() => undefined)
  } catch {
    // 服务端不可达时本地 token 已清除，客户端仍算退出成功
  }
}
