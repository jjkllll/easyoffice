import type { Context } from 'hono'
import { z } from 'zod'
import { Errors } from './errors.js'

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
export const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

export function parseWithSchema<T>(schema: z.ZodType<T>, raw: unknown): T {
  const parsed = schema.safeParse(raw)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    const path = issue?.path?.join('.') || 'body'
    throw Errors.badRequest('invalid_request', `参数不合法：${path}${issue?.message ? ` ${issue.message}` : ''}`)
  }
  return parsed.data
}

export async function parseJson<T>(c: Context, schema: z.ZodType<T>): Promise<T> {
  let raw: unknown
  try {
    raw = await c.req.json()
  } catch {
    throw Errors.badRequest('invalid_json', '请求体必须是合法 JSON')
  }
  return parseWithSchema(schema, raw)
}

export function getPagination(url: URL, defaultLimit = 20) {
  const pageRaw = Number(url.searchParams.get('page') ?? '1')
  const limitRaw = Number(url.searchParams.get('limit') ?? String(defaultLimit))
  const page = Number.isFinite(pageRaw) ? Math.max(1, Math.floor(pageRaw)) : 1
  const limit = Number.isFinite(limitRaw) ? Math.min(100, Math.max(1, Math.floor(limitRaw))) : defaultLimit
  return { page, limit, skip: (page - 1) * limit }
}
