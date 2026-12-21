import {
  DECISION_CATALOG,
  LLM_CATALOG,
  type ModelSpec,
} from '../../../../../packages/local-models/src'
import { VOICE_MODEL_CATALOG, type VoiceModelMeta } from '@easyoffice/ai-provider'
import { cachedCloudLocalCatalog, type RawCatalog } from './cloud-catalog'
import { IMAGE_MODEL_CATALOG, type ImageModelDef } from '../local-image/models'

/**
 * Model catalogue shaped for the main AI chat's local-model tools. Each entry
 * carries its editable display fields and the four download addresses
 * (two domestic + two international) from the decoupled cloud catalogue;
 * before the first cloud refresh it falls back to the built-in catalogue.
 */
export interface AgentModelUrls {
  cn1: string
  cn2: string
  intl1: string
  intl2: string
}

export interface AgentFlatCatalogModel {
  id: string
  name: string
  sizeGB: number
  description: string
  urls: AgentModelUrls
  paramsB?: number
  quantization?: string
  contextTokens?: number
  toolCalling?: boolean
  license?: string
  role?: string
  api?: string
  structuredOutput?: boolean
  installable?: boolean
  note?: string
  languages?: string[]
  streaming?: boolean
  family?: string
  runtime?: string
  archiveBytes?: number | null
}

export interface AgentImageCatalogFile {
  path: string
  role: string
  sizeBytes: number
  sizeGB: number
  sha256: string
  urls: AgentModelUrls
}

export interface AgentImageCatalogModel {
  id: string
  name: string
  sizeGB: number
  description: string
  files: AgentImageCatalogFile[]
}

export interface AgentModelCatalog {
  source: 'cloud-cache' | 'builtin'
  updatedAt: string
  llm: AgentFlatCatalogModel[]
  decision: AgentFlatCatalogModel[]
  voice: AgentFlatCatalogModel[]
  image: AgentImageCatalogModel[]
}

const URL_RE = /^https?:\/\//i

function asUrl(value: unknown): string {
  if (typeof value !== 'string') return ''
  const trimmed = value.trim()
  return URL_RE.test(trimmed) ? trimmed : ''
}

function urlsOf(record: Record<string, unknown>): AgentModelUrls {
  return {
    cn1: asUrl(record.cn1),
    cn2: asUrl(record.cn2),
    intl1: asUrl(record.intl1),
    intl2: asUrl(record.intl2),
  }
}

function flatFromRaw(entry: Record<string, unknown>, fallbackId: string): AgentFlatCatalogModel {
  const id = typeof entry.id === 'string' && entry.id ? entry.id : fallbackId
  const name = typeof entry.name === 'string' && entry.name ? entry.name : id
  const sizeGB =
    typeof entry.sizeGB === 'number' && Number.isFinite(entry.sizeGB) ? entry.sizeGB : 0
  const description =
    typeof entry.description === 'string'
      ? entry.description
      : typeof entry.note === 'string'
        ? entry.note
        : ''
  const model: AgentFlatCatalogModel = { id, name, sizeGB, description, urls: urlsOf(entry) }
  if (typeof entry.paramsB === 'number') model.paramsB = entry.paramsB
  if (typeof entry.quantization === 'string') model.quantization = entry.quantization
  if (typeof entry.contextTokens === 'number') model.contextTokens = entry.contextTokens
  if (typeof entry.toolCalling === 'boolean') model.toolCalling = entry.toolCalling
  if (typeof entry.license === 'string') model.license = entry.license
  if (typeof entry.role === 'string') model.role = entry.role
  if (typeof entry.api === 'string') model.api = entry.api
  if (typeof entry.structuredOutput === 'boolean') model.structuredOutput = entry.structuredOutput
  if (typeof entry.installable === 'boolean') model.installable = entry.installable
  if (typeof entry.note === 'string') model.note = entry.note
  if (Array.isArray(entry.languages)) {
    model.languages = entry.languages.filter((item): item is string => typeof item === 'string')
  }
  if (typeof entry.streaming === 'boolean') model.streaming = entry.streaming
  if (typeof entry.family === 'string') model.family = entry.family
  if (typeof entry.runtime === 'string') model.runtime = entry.runtime
  if (entry.archiveBytes === null || typeof entry.archiveBytes === 'number') {
    model.archiveBytes = entry.archiveBytes
  }
  return model
}

function imageFromRaw(entry: Record<string, unknown>): AgentImageCatalogModel | null {
  const id = typeof entry.id === 'string' ? entry.id : ''
  if (!id) return null
  const rawFiles = Array.isArray(entry.files) ? entry.files : []
  const files: AgentImageCatalogFile[] = []
  for (const raw of rawFiles) {
    if (!raw || typeof raw !== 'object') continue
    const file = raw as Record<string, unknown>
    const path = typeof file.path === 'string' ? file.path : ''
    if (!path) continue
    const sizeBytes =
      typeof file.sizeBytes === 'number' && Number.isFinite(file.sizeBytes) ? file.sizeBytes : 0
    files.push({
      path,
      role: typeof file.role === 'string' ? file.role : 'model',
      sizeBytes,
      sizeGB: Math.round((sizeBytes / 1024 ** 3) * 1000) / 1000,
      sha256: typeof file.sha256 === 'string' ? file.sha256 : '',
      urls: urlsOf(file),
    })
  }
  const sizeGB =
    typeof entry.sizeGB === 'number' && Number.isFinite(entry.sizeGB)
      ? entry.sizeGB
      : Math.round((files.reduce((sum, file) => sum + file.sizeBytes, 0) / 1024 ** 3) * 100) / 100
  return {
    id,
    name: typeof entry.name === 'string' && entry.name ? entry.name : id,
    sizeGB,
    description: typeof entry.description === 'string' ? entry.description : '',
    files,
  }
}

function encodePath(path: string): string {
  return path
    .split('/')
    .map((part) => encodeURIComponent(part))
    .join('/')
}

function hfUrl(host: string, repo: string, path: string): string {
  return `${host}/${repo}/resolve/main/${encodePath(path)}`
}

function msUrl(repo: string, path: string): string {
  return `https://www.modelscope.cn/api/v1/models/${repo}/repo?Revision=master&FilePath=${encodeURIComponent(path)}`
}

function specUrls(spec: ModelSpec): AgentModelUrls {
  const hf = spec.sources?.huggingface
  const ms = spec.sources?.modelscope
  const path = hf?.files?.[0] ?? ms?.files?.[0] ?? ''
  return {
    cn1: ms?.repo && path ? msUrl(ms.repo, path) : '',
    cn2: hf?.repo && path ? hfUrl('https://hf-mirror.com', hf.repo, path) : '',
    intl1: hf?.repo && path ? hfUrl('https://huggingface.co', hf.repo, path) : '',
    intl2: '',
  }
}

function specToFlat(spec: ModelSpec): AgentFlatCatalogModel {
  return {
    id: spec.id,
    name: spec.label,
    sizeGB: spec.weightGB,
    description:
      spec.note ??
      `${spec.paramsB}B · ${spec.quantization}${spec.license ? ` · ${spec.license}` : ''}`,
    urls: specUrls(spec),
    paramsB: spec.paramsB,
    quantization: spec.quantization,
    contextTokens: spec.contextTokens,
    toolCalling: spec.toolCalling,
    ...(spec.license ? { license: spec.license } : {}),
    ...(spec.role ? { role: spec.role } : {}),
    ...(spec.api ? { api: spec.api } : {}),
    ...(spec.structuredOutput !== undefined ? { structuredOutput: spec.structuredOutput } : {}),
    ...(spec.installable !== undefined ? { installable: spec.installable } : {}),
    ...(spec.note ? { note: spec.note } : {}),
  }
}

function voiceUrls(model: VoiceModelMeta): AgentModelUrls {
  const archive =
    model.source.kind === 'archive'
      ? `https://github.com/k2-fsa/sherpa-onnx/releases/download/${model.source.release}/${model.source.archive}`
      : ''
  const msFiles = model.source.kind === 'modelscope' ? model.source.files : model.mirror?.files
  const msRepo = model.source.kind === 'modelscope' ? model.source.repo : model.mirror?.repo
  const first = msFiles?.[0]?.path ?? ''
  return {
    cn1: msRepo && first ? msUrl(msRepo, first) : '',
    cn2: '',
    intl1: archive,
    intl2: '',
  }
}

function voiceToFlat(model: VoiceModelMeta): AgentFlatCatalogModel {
  const bytes =
    model.archiveBytes ??
    (model.source.kind === 'modelscope'
      ? model.source.files.reduce((sum, file) => sum + (file.sizeBytes ?? 0), 0)
      : 0)
  return {
    id: model.id,
    name: model.label,
    sizeGB: Math.round((bytes / 1024 ** 3) * 100) / 100,
    description: `${model.languages.join(' · ')} · ${model.streaming ? 'streaming' : 'offline'} · ${model.role}`,
    urls: voiceUrls(model),
    languages: model.languages,
    streaming: model.streaming,
    role: model.role,
    family: model.family,
    runtime: model.runtime,
    archiveBytes: model.archiveBytes,
  }
}

function imageToCatalog(model: ImageModelDef): AgentImageCatalogModel {
  const files: AgentImageCatalogFile[] = model.files.map((file) => {
    const remote = file.remotePath ?? file.path
    const urls: AgentModelUrls = {
      cn1: file.msRepo ? msUrl(file.msRepo, remote) : '',
      cn2: file.repo ? hfUrl('https://hf-mirror.com', file.repo, remote) : '',
      intl1: file.repo ? hfUrl('https://huggingface.co', file.repo, remote) : '',
      intl2: '',
    }
    return {
      path: file.path,
      role: file.role,
      sizeBytes: file.sizeBytes,
      sizeGB: Math.round((file.sizeBytes / 1024 ** 3) * 1000) / 1000,
      sha256: file.sha256,
      urls,
    }
  })
  return {
    id: model.id,
    name: model.label,
    sizeGB:
      Math.round((model.files.reduce((sum, file) => sum + file.sizeBytes, 0) / 1024 ** 3) * 100) /
      100,
    description: model.note,
    files,
  }
}

function rawEntries(raw: unknown): Record<string, unknown>[] {
  return Array.isArray(raw)
    ? raw.filter((entry): entry is Record<string, unknown> => !!entry && typeof entry === 'object')
    : []
}

export function agentModelCatalog(): AgentModelCatalog {
  const cached: RawCatalog | null = cachedCloudLocalCatalog()
  const raw = cached as unknown as Record<string, unknown> | null
  const llmRaw = raw ? rawEntries(raw.llm) : []
  const decisionRaw = raw ? rawEntries(raw.decision) : []
  const voiceRaw = raw ? rawEntries(raw.voice) : []
  const imageRaw = raw ? rawEntries(raw.image ?? raw.models) : []
  const imageBuilt = IMAGE_MODEL_CATALOG.map(imageToCatalog)
  return {
    source: cached ? 'cloud-cache' : 'builtin',
    updatedAt: cached?.updatedAt ?? '',
    llm:
      llmRaw.length > 0
        ? llmRaw.map((entry) => flatFromRaw(entry, String(entry.id ?? '')))
        : LLM_CATALOG.map(specToFlat),
    decision:
      decisionRaw.length > 0
        ? decisionRaw.map((entry) => flatFromRaw(entry, String(entry.id ?? '')))
        : DECISION_CATALOG.map(specToFlat),
    voice:
      voiceRaw.length > 0
        ? voiceRaw.map((entry) => flatFromRaw(entry, String(entry.id ?? '')))
        : VOICE_MODEL_CATALOG.map(voiceToFlat),
    image:
      imageRaw.length > 0
        ? imageRaw
            .map(imageFromRaw)
            .filter((entry): entry is AgentImageCatalogModel => entry !== null)
        : imageBuilt,
  }
}
