import type { Context } from 'hono'

/**
 * 从反代覆盖写入的可信头读取客户端 IP；不信任客户端自带的 x-forwarded-for。
 * 本地直连（无反代）时兜底为 127.0.0.1。
 */
export function getClientIp(c: Context, trustedIpHeader: string): string {
  const raw = c.req.header(trustedIpHeader) ?? ''
  const first = raw.split(',')[0]?.trim().replace(/^"|"$/g, '') ?? ''
  return normalizeIp(first)
}

export function normalizeIp(ip: string): string {
  let value = ip.trim()
  if (!value) return '127.0.0.1'
  if (value.startsWith('::ffff:')) value = value.slice(7)
  if (value === '::1') return '127.0.0.1'
  if (value.length > 64) return '127.0.0.1'
  return value
}
