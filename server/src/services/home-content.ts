import { z } from 'zod'
import { COLLECTIONS, type Database } from '../db.js'
import { randomId } from '../lib/crypto.js'
import { Errors } from '../lib/errors.js'

export const HOME_CONTENT_ID = 'home_content'
const CACHE_TTL_MS = 30_000
const MAX_ITEMS = 30
const MAX_NAME_LENGTH = 80
const MAX_URL_LENGTH = 2048
const MAX_VERSION_LABEL_LENGTH = 200
const MAX_VERSION_NOTE_LENGTH = 500
export const DEFAULT_VERSION_LABEL = '当前版本\nv{version}'
export const DEFAULT_VERSION_NOTE =
  '登录或注册账号后可在应用内使用云端服务；桌面端也可完全离线使用本地文件。'
const BV_RE = /^BV[0-9A-Za-z]{10}$/
const BV_IN_PATH_RE = /\/(?:video|bangumi\/play)\/(BV[0-9A-Za-z]{10})/

export type HomeLink = { id: string; name: string; url: string }
export type HomeContent = {
  versionLabel: string
  versionNote: string
  downloads: HomeLink[]
  videos: HomeLink[]
}

const linkSchema = z.object({
  id: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9_-]{1,64}$/, 'id 格式不正确')
    .optional(),
  name: z
    .string()
    .trim()
    .min(1, '名称不能为空')
    .max(MAX_NAME_LENGTH, `名称不能超过 ${MAX_NAME_LENGTH} 个字符`),
  url: z
    .string()
    .trim()
    .min(1, '地址不能为空')
    .max(MAX_URL_LENGTH, `地址不能超过 ${MAX_URL_LENGTH} 个字符`),
})

export const homeContentInputSchema = z.object({
  versionLabel: z
    .string()
    .trim()
    .max(MAX_VERSION_LABEL_LENGTH, `版本显示文案不能超过 ${MAX_VERSION_LABEL_LENGTH} 个字符`)
    .optional(),
  versionNote: z
    .string()
    .trim()
    .max(MAX_VERSION_NOTE_LENGTH, `版本说明不能超过 ${MAX_VERSION_NOTE_LENGTH} 个字符`)
    .optional(),
  downloads: z.array(linkSchema).max(MAX_ITEMS, `版本与下载最多 ${MAX_ITEMS} 项`),
  videos: z.array(linkSchema).max(MAX_ITEMS, `视频最多 ${MAX_ITEMS} 项`),
})

export type HomeContentInput = z.infer<typeof homeContentInputSchema>

type CacheEntry = { content: HomeContent; expiresAt: number }
const cache = new WeakMap<Database, CacheEntry>()

/** Parse and normalize a Bilibili video URL (or a bare BV id). */
export function bilibiliVideoInfo(
  input: string,
): { url: string; bvid: string; page: number; embedUrl: string } | null {
  const raw = input.trim()
  if (!raw) return null
  const bare = raw.match(BV_RE)
  if (bare) {
    return {
      url: `https://www.bilibili.com/video/${bare[0]}`,
      bvid: bare[0],
      page: 1,
      embedUrl: `https://player.bilibili.com/player.html?bvid=${bare[0]}&page=1`,
    }
  }
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return null
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
  const host = url.hostname.toLowerCase()
  if (host !== 'bilibili.com' && !host.endsWith('.bilibili.com')) return null
  const match = url.pathname.match(BV_IN_PATH_RE)
  if (!match) return null
  const bvid = match[1]!
  const pageRaw = Number.parseInt(url.searchParams.get('p') ?? '1', 10)
  const page = Number.isFinite(pageRaw) && pageRaw > 0 && pageRaw <= 9999 ? pageRaw : 1
  const canonical = `https://www.bilibili.com/video/${bvid}${page > 1 ? `?p=${page}` : ''}`
  return {
    url: canonical,
    bvid,
    page,
    embedUrl: `https://player.bilibili.com/player.html?bvid=${bvid}&page=${page}`,
  }
}

function validDownloadUrl(raw: string): string | null {
  const trimmed = raw.trim()
  try {
    const url = new URL(trimmed)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
    // Keep the admin-entered spelling for display (browsers encode spaces on navigation).
    return trimmed
  } catch {
    return null
  }
}

function normalizeVersionLabel(raw: string): string {
  const lines = raw
    .split(/\r?\n/)
    .map((line) => line.replace(/[ \t]+/g, ' ').trim())
    .filter(Boolean)
    .slice(0, 2)
  const value = lines.join('\n').slice(0, MAX_VERSION_LABEL_LENGTH).trim()
  return value || DEFAULT_VERSION_LABEL
}

function makeItems(raw: HomeContentInput['downloads'], kind: 'downloads' | 'videos'): HomeLink[] {
  const prefix = kind === 'downloads' ? 'dl' : 'vd'
  const usedIds = new Set<string>()
  return raw.map((entry, index) => {
    const label = kind === 'downloads' ? '版本与下载' : '视频'
    let url = entry.url.trim()
    if (kind === 'downloads') {
      const valid = validDownloadUrl(url)
      if (!valid) {
        throw Errors.badRequest(
          'invalid_request',
          `${label}第 ${index + 1} 项的下载地址不是有效的 http(s) 链接`,
        )
      }
      url = valid
    } else {
      const video = bilibiliVideoInfo(url)
      if (!video) {
        throw Errors.badRequest(
          'invalid_request',
          `${label}第 ${index + 1} 项需填写 Bilibili 视频链接（含 BV 号）或直接填写 BV 号`,
        )
      }
      url = video.url
    }
    let id = entry.id && !usedIds.has(entry.id) ? entry.id : randomId(prefix)
    while (usedIds.has(id)) id = randomId(prefix)
    usedIds.add(id)
    return { id, name: entry.name.trim(), url }
  })
}

function normalizeStored(raw: unknown): HomeContent {
  if (!raw || typeof raw !== 'object') {
    return {
      versionLabel: DEFAULT_VERSION_LABEL,
      versionNote: DEFAULT_VERSION_NOTE,
      downloads: [],
      videos: [],
    }
  }
  const root = raw as Record<string, unknown>
  const clean = (value: unknown, kind: 'downloads' | 'videos'): HomeLink[] => {
    if (!Array.isArray(value)) return []
    const items: HomeLink[] = []
    const usedIds = new Set<string>()
    for (const entry of value) {
      if (!entry || typeof entry !== 'object') continue
      const record = entry as Record<string, unknown>
      if (typeof record.name !== 'string' || typeof record.url !== 'string') continue
      const name = record.name.trim()
      if (!name || name.length > MAX_NAME_LENGTH || record.url.length > MAX_URL_LENGTH) continue
      const url =
        kind === 'downloads'
          ? validDownloadUrl(record.url)
          : (bilibiliVideoInfo(record.url)?.url ?? null)
      if (!url) continue
      const rawId = typeof record.id === 'string' ? record.id.trim() : ''
      let id =
        /^[A-Za-z0-9_-]{1,64}$/.test(rawId) && !usedIds.has(rawId)
          ? rawId
          : randomId(kind === 'downloads' ? 'dl' : 'vd')
      while (usedIds.has(id)) id = randomId(kind === 'downloads' ? 'dl' : 'vd')
      usedIds.add(id)
      items.push({ id, name, url })
    }
    return items.slice(0, MAX_ITEMS)
  }
  const rawLabel = typeof root.versionLabel === 'string' ? root.versionLabel : ''
  const label = rawLabel ? normalizeVersionLabel(rawLabel) : DEFAULT_VERSION_LABEL
  const rawNote = typeof root.versionNote === 'string' ? root.versionNote : null
  const note = rawNote === null ? DEFAULT_VERSION_NOTE : rawNote.trim().slice(0, MAX_VERSION_NOTE_LENGTH)
  return {
    versionLabel: label || DEFAULT_VERSION_LABEL,
    versionNote: note,
    downloads: clean(root.downloads, 'downloads'),
    videos: clean(root.videos, 'videos'),
  }
}

export async function getHomeContent(db: Database): Promise<HomeContent> {
  const hit = cache.get(db)
  if (hit && hit.expiresAt > Date.now()) return hit.content
  const doc = await db.get<Record<string, unknown>>(COLLECTIONS.settings, HOME_CONTENT_ID)
  const content = normalizeStored(doc)
  cache.set(db, { content, expiresAt: Date.now() + CACHE_TTL_MS })
  return content
}

export function invalidateHomeContentCache(db: Database): void {
  cache.delete(db)
}

export async function saveHomeContent(
  db: Database,
  input: HomeContentInput,
  updatedBy: string,
): Promise<HomeContent> {
  const current = await getHomeContent(db)
  const versionLabel =
    input.versionLabel === undefined
      ? current.versionLabel
      : normalizeVersionLabel(input.versionLabel)
  const versionNote =
    input.versionNote === undefined
      ? current.versionNote
      : input.versionNote.trim().slice(0, MAX_VERSION_NOTE_LENGTH)
  const content: HomeContent = {
    versionLabel,
    versionNote,
    downloads: makeItems(input.downloads, 'downloads'),
    videos: makeItems(input.videos, 'videos'),
  }
  await db.upsert(COLLECTIONS.settings, {
    _id: HOME_CONTENT_ID,
    updatedAt: new Date(),
    ...(updatedBy ? { updatedBy } : {}),
    ...content,
  })
  cache.set(db, { content, expiresAt: Date.now() + CACHE_TTL_MS })
  return content
}
