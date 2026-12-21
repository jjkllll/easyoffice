/**
 * Cloud-managed local model catalogues (LLM chat, decision, voice, image).
 *
 * The service stores, per model kind, each model's name, size, description and
 * up to four download addresses (2 domestic + 2 international). The client
 * caches the last fetched catalogue and reads only that cache normally; the
 * network is touched only when the user clicks "从云端更新模型列表". Built-in
 * catalogues remain the offline / first-run fallback.
 */
import { app } from 'electron'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { updateServiceBaseUrl } from '../update-policy'
import { DECISION_CATALOG, LLM_CATALOG } from '../../../../../packages/local-models/src'
import type { ModelSources, ModelSpec } from '../../../../../packages/local-models/src'
import { VOICE_MODEL_CATALOG } from '@easyoffice/ai-provider'
import type { VoiceModelMeta } from '@easyoffice/ai-provider'
import type { ImageFileRole, ImageModelDef, ImageModelFile } from '../local-image/models'

export interface RawFlatModel {
  id: string
  name: string
  sizeGB: number
  description: string
  cn1: string
  cn2: string
  intl1: string
  intl2: string
  [key: string]: unknown
}

export interface RawImageFile {
  path: string
  sizeBytes: number
  sha256: string
  role: ImageFileRole
  cn1: string
  cn2: string
  intl1: string
  intl2: string
}

export interface RawImageModel {
  id: string
  name: string
  sizeGB: number
  description: string
  files: RawImageFile[]
}

export interface RawCatalog {
  updatedAt: string
  llm?: RawFlatModel[]
  decision?: RawFlatModel[]
  voice?: RawFlatModel[]
  image?: RawImageModel[]
}

interface CacheFile {
  fetchedAt: string
  catalog: RawCatalog
}

function cachePath(): string {
  return join(app.getPath('userData'), 'local-model-catalog.json')
}

const URL_RE = /^https?:\/\//i

function asUrl(value: unknown): string {
  if (typeof value !== 'string') return ''
  const trimmed = value.trim()
  return URL_RE.test(trimmed) ? trimmed : ''
}

function parseFlat(raw: unknown): RawFlatModel | null {
  if (!raw || typeof raw !== 'object') return null
  const e = raw as Record<string, unknown>
  if (
    typeof e.id !== 'string' ||
    !e.id ||
    typeof e.name !== 'string' ||
    !e.name.trim() ||
    typeof e.sizeGB !== 'number' ||
    !Number.isFinite(e.sizeGB) ||
    e.sizeGB < 0
  ) {
    return null
  }
  for (const field of ['cn1', 'cn2', 'intl1', 'intl2']) {
    const value = e[field]
    if (value !== undefined && value !== '' && asUrl(value) === '') return null
  }
  return {
    ...e,
    id: e.id,
    name: e.name,
    sizeGB: e.sizeGB,
    description: typeof e.description === 'string' ? e.description : '',
    cn1: asUrl(e.cn1),
    cn2: asUrl(e.cn2),
    intl1: asUrl(e.intl1),
    intl2: asUrl(e.intl2),
  }
}

function parseFlatList(raw: unknown): RawFlatModel[] | null {
  if (!Array.isArray(raw) || raw.length === 0) return null
  const out: RawFlatModel[] = []
  for (const item of raw) {
    const parsed = parseFlat(item)
    if (!parsed) return null
    out.push(parsed)
  }
  return out
}

function parseUrls(raw: unknown, fields: string[]): Record<string, string> | null {
  if (!raw || typeof raw !== 'object') return null
  const e = raw as Record<string, unknown>
  const result: Record<string, string> = {}
  for (const field of ['cn1', 'cn2', 'intl1', 'intl2'] as const) {
    const value = e[field]
    if (value !== undefined && value !== '' && asUrl(value) === '') return null
    result[field] = asUrl(value)
  }
  void fields
  return result
}

function parseImageFile(raw: unknown): RawImageFile | null {
  if (!raw || typeof raw !== 'object') return null
  const f = raw as Record<string, unknown>
  if (
    typeof f.path !== 'string' ||
    !f.path ||
    typeof f.sizeBytes !== 'number' ||
    f.sizeBytes <= 0 ||
    typeof f.sha256 !== 'string' ||
    !/^[0-9a-f]{64}$/i.test(f.sha256) ||
    (f.role !== 'model' && f.role !== 'diffusion' && f.role !== 'llm' && f.role !== 'vae')
  ) {
    return null
  }
  const urls = parseUrls(f, [])
  if (!urls) return null
  return {
    path: f.path,
    sizeBytes: f.sizeBytes,
    sha256: f.sha256,
    role: f.role,
    cn1: urls.cn1 ?? '',
    cn2: urls.cn2 ?? '',
    intl1: urls.intl1 ?? '',
    intl2: urls.intl2 ?? '',
  }
}

function parseImage(raw: unknown): RawImageModel[] | null {
  if (!Array.isArray(raw) || raw.length === 0) return null
  const out: RawImageModel[] = []
  for (const item of raw) {
    const base = parseFlat(item)
    if (!base) return null
    const filesRaw = (item as Record<string, unknown>).files
    if (!Array.isArray(filesRaw) || filesRaw.length === 0) return null
    const files: RawImageFile[] = []
    for (const f of filesRaw) {
      const parsed = parseImageFile(f)
      if (!parsed) return null
      files.push(parsed)
    }
    out.push({
      id: base.id,
      name: base.name,
      sizeGB: base.sizeGB,
      description: base.description,
      files,
    })
  }
  return out
}

function validate(raw: Record<string, unknown>): RawCatalog {
  const catalog: RawCatalog = {
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : '',
  }
  const llm = parseFlatList(raw.llm)
  const decision = parseFlatList(raw.decision)
  const voice = parseFlatList(raw.voice)
  const image = parseImage(raw.image)
  if (llm) catalog.llm = llm
  if (decision) catalog.decision = decision
  if (voice) catalog.voice = voice
  if (image) catalog.image = image
  return catalog
}

function readCache(): CacheFile | null {
  try {
    const raw = JSON.parse(readFileSync(cachePath(), 'utf8')) as Record<string, unknown>
    const source = (raw.catalog && typeof raw.catalog === 'object' ? raw.catalog : raw) as Record<
      string,
      unknown
    >
    const catalog = validate(source)
    if (!catalog.llm && !catalog.decision && !catalog.voice && !catalog.image) return null
    return {
      fetchedAt: typeof raw.fetchedAt === 'string' ? raw.fetchedAt : '',
      catalog,
    }
  } catch {
    return null
  }
}

export function cachedCloudLocalCatalog(): RawCatalog | null {
  return readCache()?.catalog ?? null
}

function buildSpec(
  raw: RawFlatModel,
  builtin: ModelSpec | undefined,
  kind: 'llm' | 'decision',
): ModelSpec {
  const base: ModelSpec = builtin ?? {
    id: raw.id,
    kind: 'llm',
    label: raw.name,
    paramsB: 0,
    quantization: 'GGUF',
    weightGB: raw.sizeGB,
    contextTokens: 8_192,
    toolCalling: false,
    license: null,
    sources: {},
  }
  const sourcesUnknown = raw.sources
  const hasValidSources =
    sourcesUnknown && typeof sourcesUnknown === 'object' && builtin === undefined
  const spec: ModelSpec = {
    ...base,
    label: raw.name,
    weightGB: raw.sizeGB,
    ...(typeof raw.paramsB === 'number' ? { paramsB: raw.paramsB } : {}),
    ...(typeof raw.quantization === 'string' ? { quantization: raw.quantization } : {}),
    ...(typeof raw.contextTokens === 'number' ? { contextTokens: raw.contextTokens } : {}),
    ...(typeof raw.toolCalling === 'boolean' ? { toolCalling: raw.toolCalling } : {}),
    ...(typeof raw.license === 'string' ? { license: raw.license } : {}),
    ...(raw.role === 'decision' || raw.role === 'chat' ? { role: raw.role } : {}),
    ...(raw.api === 'chat' || raw.api === 'systemone' ? { api: raw.api } : {}),
    ...(raw.structuredOutput === true ? { structuredOutput: true } : {}),
    ...(raw.installable === false ? { installable: false } : {}),
    ...(hasValidSources ? { sources: sourcesUnknown as ModelSources } : {}),
  }
  if (kind === 'decision' && !builtin) {
    // a cloud-added decision model still needs the decision role and protocol
    return { ...spec, role: spec.role ?? 'decision', api: spec.api ?? 'systemone' }
  }
  return spec
}

export function activeLlmCatalog(): ModelSpec[] {
  const raw = readCache()?.catalog.llm
  if (!raw || raw.length === 0) return [...LLM_CATALOG]
  return raw.map((entry) =>
    buildSpec(
      entry,
      LLM_CATALOG.find((spec) => spec.id === entry.id),
      'llm',
    ),
  )
}

export function activeDecisionCatalog(): ModelSpec[] {
  const raw = readCache()?.catalog.decision
  if (!raw || raw.length === 0) return [...DECISION_CATALOG]
  return raw.map((entry) =>
    buildSpec(
      entry,
      DECISION_CATALOG.find((spec) => spec.id === entry.id),
      'decision',
    ),
  )
}

function buildVoice(raw: RawFlatModel): VoiceModelMeta | null {
  const builtin = VOICE_MODEL_CATALOG.find((model) => model.id === raw.id)
  const streaming =
    typeof raw.streaming === 'boolean' ? raw.streaming : (builtin?.streaming ?? false)
  const sourceRaw = raw.source ?? builtin?.source
  if (!sourceRaw || typeof sourceRaw !== 'object') return null
  const languages = Array.isArray(raw.languages)
    ? raw.languages.filter((lang): lang is string => typeof lang === 'string')
    : (builtin?.languages ?? [])
  const role =
    raw.role === 'asr' || raw.role === 'punctuation' ? raw.role : (builtin?.role ?? 'asr')
  const familyRaw = typeof raw.family === 'string' ? raw.family : (builtin?.family ?? '')
  if (!familyRaw) return null
  const runtime =
    raw.runtime === 'builtin' || raw.runtime === 'funasr-service'
      ? raw.runtime
      : (builtin?.runtime ?? 'builtin')
  const mirrorRaw = raw.mirror ?? builtin?.mirror
  return {
    id: raw.id,
    label: raw.name,
    languages,
    streaming,
    role,
    runtime,
    family: familyRaw as VoiceModelMeta['family'],
    source: sourceRaw as VoiceModelMeta['source'],
    archiveBytes:
      typeof raw.archiveBytes === 'number' ? raw.archiveBytes : (builtin?.archiveBytes ?? null),
    ...(mirrorRaw && typeof mirrorRaw === 'object'
      ? { mirror: mirrorRaw as VoiceModelMeta['mirror'] }
      : {}),
  }
}

export function activeVoiceCatalog(): VoiceModelMeta[] {
  const raw = readCache()?.catalog.voice
  if (!raw || raw.length === 0) return [...VOICE_MODEL_CATALOG]
  const mapped = raw.map(buildVoice).filter((model): model is VoiceModelMeta => model !== null)
  return mapped.length > 0 ? mapped : [...VOICE_MODEL_CATALOG]
}

export function cachedCloudImageModels(): ImageModelDef[] | null {
  const raw = readCache()?.catalog.image
  if (!raw || raw.length === 0) return null
  return raw.map((model) => {
    const files: ImageModelFile[] = model.files.map((file) => ({
      path: file.path,
      sizeBytes: file.sizeBytes,
      sha256: file.sha256,
      role: file.role,
      repo: '',
      cn1: file.cn1,
      cn2: file.cn2,
      intl1: file.intl1,
      intl2: file.intl2,
    }))
    return { id: model.id, label: model.name, note: model.description, files }
  })
}

/** Explicit download addresses for a flat (llm / decision / voice) model, in preference order. */
export function cloudModelUrls(id: string): string[] {
  const catalog = readCache()?.catalog
  if (!catalog) return []
  const entry = [
    ...(catalog.llm ?? []),
    ...(catalog.decision ?? []),
    ...(catalog.voice ?? []),
  ].find((item) => item.id === id)
  if (!entry) return []
  return [entry.cn1, entry.cn2, entry.intl1, entry.intl2].filter((url) => !!url)
}

/** Voice archive addresses split by side, for the route-aware installer. */
export function cloudVoiceUrls(id: string): { cn: string[]; intl: string[] } {
  const catalog = readCache()?.catalog
  const entry = catalog?.voice?.find((item) => item.id === id)
  if (!entry) return { cn: [], intl: [] }
  return {
    cn: [entry.cn1, entry.cn2].filter((url) => !!url),
    intl: [entry.intl1, entry.intl2].filter((url) => !!url),
  }
}

export interface CloudCatalogCounts {
  llm: number
  decision: number
  voice: number
  image: number
}

/** Fetch the service catalogue, validate each kind, and replace the cache. */
export async function fetchCloudLocalCatalog(): Promise<{
  updatedAt: string
  counts: CloudCatalogCounts
}> {
  const base = updateServiceBaseUrl()
  if (!base) {
    throw new Error(
      '未配置模型列表服务地址（打包配置 easyofficeService.baseUrl 或环境变量 EASYOFFICE_SERVICE_URL）',
    )
  }
  const url = `${base}/api/local-models/catalog`
  let response: Response
  try {
    response = await fetch(url, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(15_000),
    })
  } catch (error) {
    throw new Error(
      `连接模型列表服务失败：${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    )
  }
  if (!response.ok) throw new Error(`模型列表服务返回 HTTP ${response.status}`)
  const body = (await response.json()) as Record<string, unknown>
  const catalog = validate({ ...body, updatedAt: body.updatedAt ?? new Date().toISOString() })
  if (!catalog.updatedAt) catalog.updatedAt = new Date().toISOString()
  if (!catalog.llm && !catalog.decision && !catalog.voice && !catalog.image) {
    throw new Error('云端返回的模型列表格式不正确')
  }
  mkdirSync(dirname(cachePath()), { recursive: true })
  const cache: CacheFile = { fetchedAt: new Date().toISOString(), catalog }
  writeFileSync(cachePath(), JSON.stringify(cache, null, 2), 'utf8')
  return {
    updatedAt: catalog.updatedAt,
    counts: {
      llm: (catalog.llm ?? activeLlmCatalog()).length,
      decision: (catalog.decision ?? activeDecisionCatalog()).length,
      voice: (catalog.voice ?? activeVoiceCatalog()).length,
      image: (catalog.image ?? cachedCloudImageModels() ?? []).length,
    },
  }
}
