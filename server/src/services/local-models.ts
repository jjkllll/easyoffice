import { z } from 'zod'
import { COLLECTIONS, type Database } from '../db.js'
import { Errors } from '../lib/errors.js'
import {
  DEFAULT_DECISION_MODELS,
  DEFAULT_IMAGE_MODELS,
  DEFAULT_LLM_MODELS,
  DEFAULT_VOICE_MODELS,
} from './local-models-defaults.js'

/**
 * Local model catalogue served to clients and managed in the admin "本地模型"
 * tab. Each category lists models with the fields an operator needs to keep
 * download addresses current: name, size, description, two domestic addresses
 * and two international addresses. Clients read only a local cache and refresh
 * from here when the user clicks the update button, so an address change needs
 * no app release.
 */
export const LOCAL_MODEL_CATALOG_ID = 'local_model_catalog'

const CACHE_TTL_MS = 30_000
const cache = new WeakMap<Database, { item: LocalModelCatalog; expiresAt: number }>()

const looseList = z.array(z.record(z.string(), z.unknown())).min(1).max(200)

export const localModelCatalogSchema = z.object({
  llm: looseList.optional(),
  decision: looseList.optional(),
  voice: looseList.optional(),
  image: looseList.optional(),
})

export type LocalModelCatalogInput = z.infer<typeof localModelCatalogSchema>

export interface LocalModelCatalog {
  updatedAt: string
  llm: Record<string, unknown>[]
  decision: Record<string, unknown>[]
  voice: Record<string, unknown>[]
  image: Record<string, unknown>[]
}

const KINDS = ['llm', 'decision', 'voice', 'image'] as const

function isString(value: unknown): value is string {
  return typeof value === 'string'
}

/** Validate one flat entry (llm/decision/voice): required editable fields + id. */
function validFlat(entry: Record<string, unknown>, kind: string): void {
  if (!isString(entry.id) || !entry.id) {
    throw Errors.badRequest('invalid_request', `${kind} 中有条目缺少 id`)
  }
  if (!isString(entry.name) || !entry.name.trim()) {
    throw Errors.badRequest('invalid_request', `${kind}/${entry.id} 缺少名称`)
  }
  if (typeof entry.sizeGB !== 'number' || !Number.isFinite(entry.sizeGB) || entry.sizeGB < 0) {
    throw Errors.badRequest('invalid_request', `${kind}/${entry.id} 的大小必须是非负数字（GB）`)
  }
  if (entry.description !== undefined && !isString(entry.description)) {
    throw Errors.badRequest('invalid_request', `${kind}/${entry.id} 的说明必须是字符串`)
  }
  for (const field of ['cn1', 'cn2', 'intl1', 'intl2']) {
    const value = entry[field]
    if (value !== undefined && value !== '' && !/^https?:\/\//i.test(String(value))) {
      throw Errors.badRequest('invalid_request', `${kind}/${entry.id} 的 ${field} 必须是 http(s) 地址`)
    }
  }
}

/** Validate one image entry: editable fields plus its component files each with 4 addresses. */
function validImage(entry: Record<string, unknown>): void {
  validFlat(entry, 'image')
  const files = entry.files
  if (!Array.isArray(files) || files.length === 0) {
    throw Errors.badRequest('invalid_request', `image/${String(entry.id)} 缺少文件列表`)
  }
  for (const raw of files) {
    if (!raw || typeof raw !== 'object') {
      throw Errors.badRequest('invalid_request', `image/${String(entry.id)} 的文件条目无效`)
    }
    const file = raw as Record<string, unknown>
    if (!isString(file.path) || !file.path) {
      throw Errors.badRequest('invalid_request', `image/${String(entry.id)} 的文件缺少 path`)
    }
    if (typeof file.sizeBytes !== 'number' || file.sizeBytes <= 0) {
      throw Errors.badRequest('invalid_request', `image/${String(entry.id)}/${file.path} 的 sizeBytes 无效`)
    }
    if (!isString(file.sha256) || !/^[0-9a-f]{64}$/i.test(file.sha256)) {
      throw Errors.badRequest('invalid_request', `image/${String(entry.id)}/${file.path} 的 sha256 必须是 64 位十六进制`)
    }
    if (!['model', 'diffusion', 'llm', 'vae'].includes(String(file.role))) {
      throw Errors.badRequest('invalid_request', `image/${String(entry.id)}/${file.path} 的 role 无效`)
    }
    for (const field of ['cn1', 'cn2', 'intl1', 'intl2']) {
      const value = file[field]
      if (value !== undefined && value !== '' && !/^https?:\/\//i.test(String(value))) {
        throw Errors.badRequest('invalid_request', `image/${String(entry.id)}/${file.path} 的 ${field} 必须是 http(s) 地址`)
      }
    }
  }
}

function validateList(kind: (typeof KINDS)[number], list: Record<string, unknown>[]): void {
  const ids = new Set<string>()
  for (const entry of list) {
    if (kind === 'image') validImage(entry)
    else validFlat(entry, kind)
    const id = String(entry.id)
    if (ids.has(id)) throw Errors.badRequest('invalid_request', `${kind} 中模型 id 重复：${id}`)
    ids.add(id)
  }
}

function defaultsFor(kind: (typeof KINDS)[number]): Record<string, unknown>[] {
  if (kind === 'llm') return DEFAULT_LLM_MODELS as Record<string, unknown>[]
  if (kind === 'decision') return DEFAULT_DECISION_MODELS as Record<string, unknown>[]
  if (kind === 'voice') return DEFAULT_VOICE_MODELS as Record<string, unknown>[]
  return DEFAULT_IMAGE_MODELS as Record<string, unknown>[]
}

export function defaultLocalModelCatalog(): LocalModelCatalog {
  return {
    updatedAt: '2026-12-20T00:00:00.000Z',
    llm: defaultsFor('llm'),
    decision: defaultsFor('decision'),
    voice: defaultsFor('voice'),
    image: defaultsFor('image'),
  }
}

function listFromDoc(doc: Record<string, unknown>, kind: (typeof KINDS)[number]): Record<string, unknown>[] | null {
  const raw = doc[kind] ?? (kind === 'image' ? doc.models : undefined)
  if (!Array.isArray(raw) || raw.length === 0) return null
  try {
    const list = raw as Record<string, unknown>[]
    validateList(kind, list)
    return list
  } catch {
    return null
  }
}

export async function getLocalModelCatalog(db: Database): Promise<LocalModelCatalog> {
  const hit = cache.get(db)
  if (hit && hit.expiresAt > Date.now()) return hit.item
  const doc = await db.get<Record<string, unknown>>(COLLECTIONS.settings, LOCAL_MODEL_CATALOG_ID)
  const base = defaultLocalModelCatalog()
  if (!doc) {
    cache.set(db, { item: base, expiresAt: Date.now() + CACHE_TTL_MS })
    return base
  }
  const item: LocalModelCatalog = {
    updatedAt: typeof doc.updatedAt === 'string' ? doc.updatedAt : new Date().toISOString(),
    llm: listFromDoc(doc, 'llm') ?? base.llm,
    decision: listFromDoc(doc, 'decision') ?? base.decision,
    voice: listFromDoc(doc, 'voice') ?? base.voice,
    image: listFromDoc(doc, 'image') ?? base.image,
  }
  cache.set(db, { item, expiresAt: Date.now() + CACHE_TTL_MS })
  return item
}

export function invalidateLocalModelCatalogCache(db: Database): void {
  cache.delete(db)
}

export async function saveLocalModelCatalog(
  db: Database,
  input: LocalModelCatalogInput,
  updatedBy: string,
): Promise<LocalModelCatalog> {
  const current = await getLocalModelCatalog(db)
  const next: LocalModelCatalog = {
    updatedAt: new Date().toISOString(),
    llm: input.llm ?? current.llm,
    decision: input.decision ?? current.decision,
    voice: input.voice ?? current.voice,
    image: input.image ?? current.image,
  }
  for (const kind of KINDS) validateList(kind, next[kind])
  await db.upsert(COLLECTIONS.settings, {
    _id: LOCAL_MODEL_CATALOG_ID,
    ...(updatedBy ? { updatedBy } : {}),
    ...next,
  })
  cache.set(db, { item: next, expiresAt: Date.now() + CACHE_TTL_MS })
  return next
}
