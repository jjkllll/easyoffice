import { createHash, createHmac } from 'node:crypto'
import type { CosConfig } from '../config.js'

/** 腾讯云 COS 对象存储（XML API，桶保持私有读写，只在服务端签名）。 */

export function isCosConfigured(cos: CosConfig): boolean {
  return cos.enabled
}

function cosHost(cos: CosConfig): string {
  return `${cos.bucket}.cos.${cos.region}.myqcloud.com`
}

function encodePath(key: string): string {
  return key
    .split('/')
    .map((part) => encodeURIComponent(part))
    .join('/')
}

export function cosObjectUrl(cos: CosConfig, key: string): string {
  return `https://${cosHost(cos)}/${encodePath(key)}`
}

function sha1Hex(value: string): string {
  return createHash('sha1').update(value, 'utf8').digest('hex')
}

function hmacSha1Hex(secret: string, value: string): string {
  return createHmac('sha1', secret).update(value, 'utf8').digest('hex')
}

/**
 * COS XML API 请求签名（q-sign-algorithm=sha1）。
 * 签名串：sha1\n{KeyTime}\n{sha1(HttpString)}\n；HttpString = method\n{path}\n{params}\n{headers}\n。
 * 这里不带额外 URL 参数（q-url-param-list 为空），被签名的 header 小写、按字典序排列。
 */
function buildAuth(
  cos: CosConfig,
  method: 'get' | 'put' | 'delete',
  path: string,
  headers: Record<string, string>,
  expireSeconds: number,
): string {
  const nowSec = Math.floor(Date.now() / 1000)
  const keyTime = `${nowSec};${nowSec + expireSeconds}`
  const signKey = hmacSha1Hex(cos.secretKey, keyTime)
  const entries = Object.entries(headers)
    .map(([k, v]) => [k.toLowerCase(), encodeURIComponent(v)] as const)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  const headerList = entries.map(([k]) => k).join(';')
  const httpHeaders = entries.map(([k, v]) => `${k}=${v}`).join('&')
  const httpString = `${method}\n${path}\n\n${httpHeaders}\n`
  const stringToSign = `sha1\n${keyTime}\n${sha1Hex(httpString)}\n`
  const signature = hmacSha1Hex(signKey, stringToSign)
  return [
    'q-sign-algorithm=sha1',
    `q-ak=${encodeURIComponent(cos.secretId)}`,
    `q-sign-time=${keyTime}`,
    `q-key-time=${keyTime}`,
    `q-header-list=${headerList}`,
    'q-url-param-list=',
    `q-signature=${signature}`,
  ].join('&')
}

/** 上传对象（PUT Object，私有桶）；正常情况下返回 200。 */
export async function cosPutObject(
  cos: CosConfig,
  key: string,
  body: Buffer,
  contentType: string,
  acl?: string,
  fetchImpl: typeof fetch = fetch,
): Promise<void> {
  const path = `/${key}`
  const host = cosHost(cos)
  const headers: Record<string, string> = {
    Host: host,
    'Content-Type': contentType,
    'Content-Length': String(body.length),
    'x-cos-server-side-encryption': 'AES256',
    ...(acl ? { 'x-cos-acl': acl } : {}),
  }
  const authorization = buildAuth(cos, 'put', path, headers, 900)
  const res = await fetchImpl(cosObjectUrl(cos, key), {
    method: 'PUT',
    headers: { ...headers, Authorization: authorization },
    body: new Uint8Array(body),
    signal: AbortSignal.timeout(60_000),
  })
  if (!res.ok) {
    const detail = await res.text().catch(() => '')
    throw new Error(`COS 上传失败（HTTP ${res.status}）：${detail.slice(0, 300)}`)
  }
  await res.body?.cancel().catch(() => undefined)
}

/** 删除对象（DELETE Object）；对象不存在也视为成功。 */
export async function cosDeleteObject(
  cos: CosConfig,
  key: string,
  fetchImpl: typeof fetch = fetch,
): Promise<void> {
  const host = cosHost(cos)
  const headers = { Host: host }
  const authorization = buildAuth(cos, 'delete', `/${key}`, headers, 300)
  const res = await fetchImpl(cosObjectUrl(cos, key), {
    method: 'DELETE',
    headers: { ...headers, Authorization: authorization },
    signal: AbortSignal.timeout(15_000),
  })
  await res.body?.cancel().catch(() => undefined)
  if (!res.ok && res.status !== 404) throw new Error(`COS 删除失败（HTTP ${res.status}）`)
}

/** 预签名读取地址（私有桶，短期有效，可直接 GET）。 */
export function cosSignedGetUrl(
  cos: CosConfig,
  key: string,
  expiresSeconds = 600,
): { url: string; expiresAt: string } {
  const host = cosHost(cos)
  const auth = buildAuth(cos, 'get', `/${key}`, { Host: host }, expiresSeconds)
  return {
    url: `${cosObjectUrl(cos, key)}?${auth}`,
    expiresAt: new Date(Date.now() + expiresSeconds * 1000).toISOString(),
  }
}
