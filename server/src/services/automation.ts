import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto'
import { z } from 'zod'
import type { AppConfig } from '../config.js'
import { COLLECTIONS, type Database } from '../db.js'
import { randomId } from '../lib/crypto.js'
import { Errors } from '../lib/errors.js'
import { pruneOldUsageRecords, sweepExpiredModelHolds } from './billing.js'
import {
  getFreeTokenCatalog,
  providerInputSchema,
  saveFreeTokenCatalog,
  type FreeTokenCatalog,
  type FreeTokenProvider,
} from './free-tokens.js'

export const AUTOMATION_CONFIG_ID = 'automation_config'
export const FREE_TOKEN_JOB_ID = 'free-tokens-refresh'
export const DEFAULT_MIMO_BASE_URL = 'https://api.xiaomimimo.com/v1'
export const DEFAULT_MIMO_MODEL = 'mimo-v2.6-flash'

const CACHE_TTL_MS = 30_000
const MAX_RUNS = 20
const FREE_MODELS_API_URL = 'https://free-api.gd7.cn/api/models'
const SOURCE_TIMEOUT_MS = 15_000
const MAX_SOURCE_PAGES = 10
const LLM_TIMEOUT_MS = 60_000

export type AutomationLlmConfig = {
  baseUrl: string
  model: string
  apiKeyEnc?: string
  keyHint?: string
  updatedAt?: string
  updatedBy?: string
}

export type AutomationLlmPublic = {
  baseUrl: string
  model: string
  hasKey: boolean
  keyHint: string | null
  updatedAt?: string
  updatedBy?: string
}

export type AutomationJobConfig = {
  enabled: boolean
  time: string
  intervalDays: number
  nextRunAt?: string
  lastRunAt?: string
  lastStatus?: 'ok' | 'error'
  lastMessage?: string
}

export type AutomationRunProvider = {
  id: string
  name: string
  status: 'updated' | 'unchanged' | 'skipped' | 'failed'
  before: string[]
  after: string[]
  reason?: string
}

export type AutomationRun = {
  id: string
  jobId: string
  trigger: 'manual' | 'schedule'
  startedAt: string
  finishedAt: string
  status: 'ok' | 'error'
  message: string
  saved: boolean
  providers: AutomationRunProvider[]
}

export type AutomationConfig = {
  llm: AutomationLlmConfig
  jobs: Record<string, AutomationJobConfig>
  runs: AutomationRun[]
}

export type AutomationJobView = AutomationJobConfig & {
  id: string
  name: string
  description: string
  running: boolean
}

export type AutomationStatus = {
  llm: AutomationLlmPublic
  jobs: AutomationJobView[]
  runs: AutomationRun[]
}

function defaultJob(): AutomationJobConfig {
  return { enabled: false, time: '03:00', intervalDays: 1 }
}

export function defaultAutomationConfig(): AutomationConfig {
  return {
    llm: { baseUrl: DEFAULT_MIMO_BASE_URL, model: DEFAULT_MIMO_MODEL },
    jobs: { [FREE_TOKEN_JOB_ID]: defaultJob() },
    runs: [],
  }
}

function readIsoDate(value: unknown): string | undefined {
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? undefined : value.toISOString()
  }
  if (typeof value === 'string' && value) return value
  return undefined
}

function isHttpsBaseUrl(value: string): boolean {
  try {
    const url = new URL(value.trim())
    return url.protocol === 'https:' && !url.username && !url.password && !url.search && !url.hash
  } catch {
    return false
  }
}

function normalizeConfig(raw: unknown): AutomationConfig {
  const base = defaultAutomationConfig()
  if (!raw || typeof raw !== 'object') return base
  const root = raw as Record<string, unknown>
  const rawLlm =
    root.llm && typeof root.llm === 'object' ? (root.llm as Record<string, unknown>) : {}
  const llm: AutomationLlmConfig = {
    baseUrl:
      typeof rawLlm.baseUrl === 'string' && isHttpsBaseUrl(rawLlm.baseUrl)
        ? rawLlm.baseUrl.trim()
        : base.llm.baseUrl,
    model:
      typeof rawLlm.model === 'string' && rawLlm.model.trim()
        ? rawLlm.model.trim()
        : base.llm.model,
  }
  if (typeof rawLlm.apiKeyEnc === 'string' && rawLlm.apiKeyEnc) llm.apiKeyEnc = rawLlm.apiKeyEnc
  if (typeof rawLlm.keyHint === 'string' && rawLlm.keyHint) llm.keyHint = rawLlm.keyHint
  const llmUpdatedAt = readIsoDate(rawLlm.updatedAt)
  if (llmUpdatedAt) llm.updatedAt = llmUpdatedAt
  if (typeof rawLlm.updatedBy === 'string') llm.updatedBy = rawLlm.updatedBy

  const rawJobs =
    root.jobs && typeof root.jobs === 'object' ? (root.jobs as Record<string, unknown>) : {}
  const rawJob =
    rawJobs[FREE_TOKEN_JOB_ID] && typeof rawJobs[FREE_TOKEN_JOB_ID] === 'object'
      ? (rawJobs[FREE_TOKEN_JOB_ID] as Record<string, unknown>)
      : {}
  const job: AutomationJobConfig = { ...defaultJob(), enabled: rawJob.enabled === true }
  if (typeof rawJob.time === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(rawJob.time))
    job.time = rawJob.time
  if (typeof rawJob.intervalDays === 'number' && Number.isInteger(rawJob.intervalDays)) {
    job.intervalDays = Math.min(30, Math.max(1, rawJob.intervalDays))
  }
  // DB reads revive every *At field into a Date, so accept both shapes here.
  const nextRunAt = readIsoDate(rawJob.nextRunAt)
  if (nextRunAt) job.nextRunAt = nextRunAt
  const lastRunAt = readIsoDate(rawJob.lastRunAt)
  if (lastRunAt) job.lastRunAt = lastRunAt
  if (typeof rawJob.lastMessage === 'string' && rawJob.lastMessage) {
    job.lastMessage = rawJob.lastMessage
  }
  if (rawJob.lastStatus === 'ok' || rawJob.lastStatus === 'error')
    job.lastStatus = rawJob.lastStatus

  const runs: AutomationRun[] = []
  if (Array.isArray(root.runs)) {
    for (const entry of root.runs) {
      if (!entry || typeof entry !== 'object') continue
      const record = entry as Record<string, unknown>
      if (typeof record.id !== 'string' || typeof record.jobId !== 'string') continue
      runs.push({
        id: record.id,
        jobId: record.jobId,
        trigger: record.trigger === 'schedule' ? 'schedule' : 'manual',
        startedAt: readIsoDate(record.startedAt) ?? '',
        finishedAt: readIsoDate(record.finishedAt) ?? '',
        status: record.status === 'ok' ? 'ok' : 'error',
        message: typeof record.message === 'string' ? record.message : '',
        saved: record.saved === true,
        providers: Array.isArray(record.providers)
          ? (record.providers.filter(
              (p): p is AutomationRunProvider =>
                Boolean(p) &&
                typeof p === 'object' &&
                typeof (p as { id?: unknown }).id === 'string',
            ) as AutomationRunProvider[])
          : [],
      })
      if (runs.length >= MAX_RUNS) break
    }
  }
  return { llm, jobs: { [FREE_TOKEN_JOB_ID]: job }, runs }
}

type CacheEntry = { config: AutomationConfig; expiresAt: number }
const cache = new WeakMap<Database, CacheEntry>()

async function readConfigFromDb(db: Database): Promise<AutomationConfig> {
  const doc = await db.get<Record<string, unknown>>(COLLECTIONS.settings, AUTOMATION_CONFIG_ID)
  return normalizeConfig(doc)
}

export async function getAutomationConfig(db: Database): Promise<AutomationConfig> {
  const hit = cache.get(db)
  if (hit && hit.expiresAt > Date.now()) return hit.config
  const config = await readConfigFromDb(db)
  cache.set(db, { config, expiresAt: Date.now() + CACHE_TTL_MS })
  return config
}

async function writeAutomationConfig(db: Database, config: AutomationConfig): Promise<void> {
  await db.upsert(COLLECTIONS.settings, {
    _id: AUTOMATION_CONFIG_ID,
    updatedAt: new Date(),
    llm: config.llm,
    jobs: config.jobs,
    runs: config.runs,
  })
  cache.set(db, { config, expiresAt: Date.now() + CACHE_TTL_MS })
}

export function invalidateAutomationConfigCache(db: Database): void {
  cache.delete(db)
}

function secretKey(pepper: string): Buffer {
  return createHash('sha256').update(`automation-llm-key:${pepper}`).digest()
}

function encryptSecret(pepper: string, plain: string): string {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', secretKey(pepper), iv)
  const data = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()])
  return `${iv.toString('base64')}.${cipher.getAuthTag().toString('base64')}.${data.toString('base64')}`
}

function decryptSecret(pepper: string, payload: string): string | null {
  const parts = payload.split('.')
  if (parts.length !== 3) return null
  try {
    const decipher = createDecipheriv(
      'aes-256-gcm',
      secretKey(pepper),
      Buffer.from(parts[0]!, 'base64'),
    )
    decipher.setAuthTag(Buffer.from(parts[1]!, 'base64'))
    return Buffer.concat([
      decipher.update(Buffer.from(parts[2]!, 'base64')),
      decipher.final(),
    ]).toString('utf8')
  } catch {
    return null
  }
}

function llmApiKey(config: AppConfig, llm: AutomationLlmConfig): string | null {
  if (!llm.apiKeyEnc) return null
  const key = decryptSecret(config.tokenPepper, llm.apiKeyEnc)
  return key && key.trim() ? key : null
}

export const automationLlmInputSchema = z.object({
  baseUrl: z.string().trim().max(500).refine(isHttpsBaseUrl, 'Base URL 必须是 https 地址'),
  model: z.string().trim().min(1, '模型名不能为空').max(100),
  apiKey: z.string().trim().max(500).optional(),
  clearApiKey: z.boolean().optional(),
})

export type AutomationLlmInput = z.infer<typeof automationLlmInputSchema>

export const automationJobInputSchema = z.object({
  enabled: z.boolean(),
  time: z
    .string()
    .trim()
    .regex(/^([01]\d|2[0-3]):[0-5]\d$/, '运行时间格式应为 HH:MM'),
  intervalDays: z.number().int().min(1, '间隔天数至少 1 天').max(30, '间隔天数最多 30 天'),
})

export type AutomationJobInput = z.infer<typeof automationJobInputSchema>

function publicLlm(llm: AutomationLlmConfig): AutomationLlmPublic {
  return {
    baseUrl: llm.baseUrl,
    model: llm.model,
    hasKey: Boolean(llm.apiKeyEnc),
    keyHint: llm.keyHint ?? null,
    ...(llm.updatedAt ? { updatedAt: llm.updatedAt } : {}),
    ...(llm.updatedBy ? { updatedBy: llm.updatedBy } : {}),
  }
}

export async function saveAutomationLlmSettings(
  db: Database,
  appConfig: AppConfig,
  input: AutomationLlmInput,
  updatedBy: string,
): Promise<AutomationLlmPublic> {
  const current = await readConfigFromDb(db)
  const nowIso = new Date().toISOString()
  const llm: AutomationLlmConfig = {
    ...current.llm,
    baseUrl: input.baseUrl,
    model: input.model,
    updatedAt: nowIso,
    ...(updatedBy ? { updatedBy } : {}),
  }
  if (input.clearApiKey) {
    delete llm.apiKeyEnc
    delete llm.keyHint
  } else if (input.apiKey && input.apiKey.trim()) {
    const key = input.apiKey.trim()
    llm.apiKeyEnc = encryptSecret(appConfig.tokenPepper, key)
    llm.keyHint = `…${key.length > 4 ? key.slice(-4) : key}`
  }
  await writeAutomationConfig(db, { ...current, llm })
  return publicLlm(llm)
}

export function computeNextRunAt(
  time: string,
  intervalDays: number,
  from: Date,
  now: Date,
): Date | null {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(time)
  if (!match) return null
  const days = Math.min(30, Math.max(1, Math.floor(intervalDays)))
  const candidate = new Date(
    from.getFullYear(),
    from.getMonth(),
    from.getDate(),
    Number(match[1]),
    Number(match[2]),
    0,
    0,
  )
  if (candidate.getTime() <= from.getTime()) candidate.setDate(candidate.getDate() + days)
  let guard = 0
  while (candidate.getTime() <= now.getTime() && guard < 400) {
    candidate.setDate(candidate.getDate() + days)
    guard += 1
  }
  return candidate
}

export async function saveAutomationJobSettings(
  db: Database,
  jobId: string,
  input: AutomationJobInput,
): Promise<AutomationStatus> {
  if (jobId !== FREE_TOKEN_JOB_ID) throw Errors.notFound('功能不存在')
  const current = await readConfigFromDb(db)
  const now = new Date()
  const prev = current.jobs[FREE_TOKEN_JOB_ID] ?? defaultJob()
  const lastRun = prev.lastRunAt ? new Date(prev.lastRunAt) : null
  const from = lastRun && !Number.isNaN(lastRun.getTime()) ? lastRun : now
  const next = computeNextRunAt(input.time, input.intervalDays, from, now)
  const job: AutomationJobConfig = {
    ...prev,
    enabled: input.enabled,
    time: input.time,
    intervalDays: input.intervalDays,
    ...(next ? { nextRunAt: next.toISOString() } : { nextRunAt: undefined }),
  }
  if (!next) delete job.nextRunAt
  await writeAutomationConfig(db, {
    ...current,
    jobs: { ...current.jobs, [FREE_TOKEN_JOB_ID]: job },
  })
  return buildAutomationStatus(db)
}

const runningJobs = new Set<string>()

export function isAutomationJobRunning(jobId: string): boolean {
  return runningJobs.has(jobId)
}

async function buildAutomationStatus(db: Database): Promise<AutomationStatus> {
  const config = await getAutomationConfig(db)
  const job = config.jobs[FREE_TOKEN_JOB_ID] ?? defaultJob()
  return {
    llm: publicLlm(config.llm),
    jobs: [
      {
        id: FREE_TOKEN_JOB_ID,
        name: '从免费模型榜更新免费 Token 清单',
        description:
          '从免费模型榜（free-api.gd7.cn）获取免费模型清单，按 API 地址合并到免费 Token 目录：更新已有提供方的模型列表，并自动添加新的提供方。',
        ...job,
        running: runningJobs.has(FREE_TOKEN_JOB_ID),
      },
    ],
    runs: config.runs,
  }
}

export async function getAutomationStatus(db: Database): Promise<AutomationStatus> {
  return buildAutomationStatus(db)
}

export type ChatMessage = { role: 'system' | 'user'; content: string }

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

function extractChatContent(body: unknown): string | null {
  if (!body || typeof body !== 'object') return null
  const choices = (body as { choices?: unknown }).choices
  if (!Array.isArray(choices) || choices.length === 0) return null
  const first = choices[0]
  if (!first || typeof first !== 'object') return null
  const message = (first as { message?: unknown }).message
  if (!message || typeof message !== 'object') return null
  const content = (message as { content?: unknown }).content
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === 'string') return part
        if (
          part &&
          typeof part === 'object' &&
          typeof (part as { text?: unknown }).text === 'string'
        ) {
          return (part as { text: string }).text
        }
        return ''
      })
      .join('')
  }
  return null
}

async function readErrorDetail(res: Response): Promise<string> {
  const text = await res.text().catch(() => '')
  if (!text) return ''
  try {
    const parsed = JSON.parse(text) as { error?: { message?: unknown }; message?: unknown }
    if (typeof parsed.error?.message === 'string') return parsed.error.message.slice(0, 300)
    if (typeof parsed.message === 'string') return parsed.message.slice(0, 300)
  } catch {
    // fall through to raw text
  }
  return text.slice(0, 300)
}

async function requestMimoChat(
  llm: AutomationLlmConfig,
  apiKey: string,
  messages: ChatMessage[],
): Promise<string> {
  const url = `${llm.baseUrl.replace(/\/+$/, '')}/chat/completions`
  let res: Response
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model: llm.model,
        messages,
        temperature: 0,
        stream: false,
        // MiMo V2.6 turns thinking on by default; these extraction calls do not need it.
        thinking: { type: 'disabled' },
      }),
      signal: AbortSignal.timeout(LLM_TIMEOUT_MS),
    })
  } catch (err) {
    throw new Error(`MiMo 请求失败：${errorMessage(err)}`)
  }
  if (!res.ok) {
    const detail = await readErrorDetail(res)
    throw new Error(`MiMo 请求失败（HTTP ${res.status}）${detail ? `：${detail}` : ''}`)
  }
  const body = (await res.json().catch(() => null)) as unknown
  return extractChatContent(body) ?? ''
}

export async function testAutomationLlm(
  db: Database,
  appConfig: AppConfig,
): Promise<{ ok: boolean; message: string; latencyMs?: number }> {
  const config = await getAutomationConfig(db)
  const apiKey = llmApiKey(appConfig, config.llm)
  if (!apiKey) return { ok: false, message: '尚未保存 MiMo API Key，请先保存 LLM 设置' }
  const started = Date.now()
  try {
    const reply = await requestMimoChat(config.llm, apiKey, [
      { role: 'user', content: '只回复两个字：OK' },
    ])
    const latencyMs = Math.max(1, Date.now() - started)
    return {
      ok: true,
      message: `连接成功（${latencyMs} ms${reply.trim() ? `，模型回复：${reply.trim().slice(0, 40)}` : ''}）`,
      latencyMs,
    }
  } catch (err) {
    return { ok: false, message: errorMessage(err) }
  }
}

type SourceModelItem = {
  sourceId: string
  title: string
  baseUrl: string
  models: string[]
  keyUrl?: string
  updatedAt?: string
}

function parseSourceItem(raw: unknown): SourceModelItem | null {
  if (!raw || typeof raw !== 'object') return null
  const row = raw as Record<string, unknown>
  const title = typeof row.title === 'string' ? row.title.trim().slice(0, 80) : ''
  const baseRaw = typeof row.api_base_url === 'string' ? row.api_base_url.trim() : ''
  let baseUrl = ''
  try {
    const url = new URL(baseRaw)
    if (url.protocol !== 'https:' || url.username || url.password) return null
    baseUrl = url.toString()
  } catch {
    return null
  }
  const modelRaw = Array.isArray(row.model_name)
    ? row.model_name
    : typeof row.model_name === 'string'
      ? [row.model_name]
      : []
  const models: string[] = []
  for (const value of modelRaw) {
    if (typeof value !== 'string') continue
    const id = value.trim()
    if (!id || id.length > 160 || id.endsWith('/') || models.includes(id)) continue
    models.push(id)
    if (models.length >= 50) break
  }
  if (!title || models.length === 0) return null
  let keyUrl: string | undefined
  if (typeof row.key_apply_url === 'string' && row.key_apply_url.trim()) {
    try {
      const url = new URL(row.key_apply_url.trim())
      if (url.protocol === 'https:' && !url.username && !url.password) keyUrl = url.toString()
    } catch {
      // ignore an invalid claim link
    }
  }
  const updatedAt = typeof row.updated_at === 'string' ? row.updated_at.trim().slice(0, 40) : ''
  const sourceId =
    typeof row.id === 'number' || typeof row.id === 'string' ? String(row.id).slice(0, 20) : ''
  return {
    sourceId,
    title,
    baseUrl,
    models,
    ...(keyUrl ? { keyUrl } : {}),
    ...(updatedAt ? { updatedAt } : {}),
  }
}

async function fetchFreeModelList(): Promise<SourceModelItem[]> {
  const items: SourceModelItem[] = []
  let page = 1
  let totalPages = 1
  while (page <= totalPages && page <= MAX_SOURCE_PAGES) {
    const url = `${FREE_MODELS_API_URL}?page=${page}&page_size=50`
    let res: Response
    try {
      res = await fetch(url, {
        headers: {
          accept: 'application/json',
          'user-agent': 'EasyOffice-Automation/1.0 (+https://easyoffice.top)',
        },
        signal: AbortSignal.timeout(SOURCE_TIMEOUT_MS),
      })
    } catch (err) {
      throw new Error(`请求免费模型榜失败：${errorMessage(err)}`)
    }
    if (!res.ok) throw new Error(`请求免费模型榜失败（HTTP ${res.status}）`)
    let payload: unknown
    try {
      payload = await res.json()
    } catch {
      throw new Error('免费模型榜返回的不是有效 JSON')
    }
    if (!payload || typeof payload !== 'object' || (payload as { ok?: unknown }).ok !== true) {
      throw new Error('免费模型榜返回格式不正确')
    }
    const root = payload as { total_pages?: unknown; items?: unknown }
    if (page === 1) {
      const parsedTotal = Number(root.total_pages)
      totalPages =
        Number.isFinite(parsedTotal) && parsedTotal >= 1
          ? Math.min(Math.floor(parsedTotal), MAX_SOURCE_PAGES)
          : 1
    }
    if (!Array.isArray(root.items)) throw new Error('免费模型榜缺少 items 列表')
    for (const row of root.items) {
      const item = parseSourceItem(row)
      if (item) items.push(item)
    }
    page += 1
  }
  return items
}

function baseUrlHost(raw: string): string | null {
  try {
    return new URL(raw).hostname.toLowerCase()
  } catch {
    return null
  }
}

function providerIdFromHost(host: string, sourceId: string): string {
  let id = host
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 56)
  if (!id) id = `free-model-${sourceId || 'x'}`
  if (!/^[a-z0-9]/.test(id)) id = `p-${id}`
  return id
}

function mergeFreeModelsIntoCatalog(
  catalog: FreeTokenCatalog,
  items: SourceModelItem[],
  run: AutomationRun,
): FreeTokenProvider[] {
  const nextProviders: FreeTokenProvider[] = [...catalog.providers]
  const hostIndex = new Map<string, number>()
  nextProviders.forEach((provider, index) => {
    const host = baseUrlHost(provider.baseUrl)
    if (host && !hostIndex.has(host)) hostIndex.set(host, index)
  })
  const usedIds = new Set(nextProviders.map((provider) => provider.id))
  let nextSortOrder = nextProviders.reduce(
    (max, provider) => Math.max(max, provider.sortOrder ?? 0),
    0,
  )
  const processedHosts = new Set<string>()
  for (const item of items) {
    const host = baseUrlHost(item.baseUrl)
    if (!host) continue
    if (processedHosts.has(host)) {
      const index = hostIndex.get(host)
      const existing = index === undefined ? undefined : nextProviders[index]
      if (existing) {
        const mergedModels = Array.from(new Set([...existing.models, ...item.models])).slice(0, 50)
        const result: AutomationRunProvider = {
          id: existing.id,
          name: existing.name,
          status: 'unchanged',
          before: [...existing.models],
          after: mergedModels,
        }
        if (mergedModels.length !== existing.models.length) {
          nextProviders[index!] = { ...existing, models: mergedModels }
          result.status = 'updated'
          result.reason = '同一 API 地址的其他条目补充了模型'
        }
        run.providers.push(result)
      }
      continue
    }
    processedHosts.add(host)
    const existingIndex = hostIndex.get(host)
    if (existingIndex !== undefined) {
      const existing = nextProviders[existingIndex]!
      const result: AutomationRunProvider = {
        id: existing.id,
        name: existing.name,
        status: 'unchanged',
        before: [...existing.models],
        after: [...item.models],
      }
      const defaultModel =
        existing.defaultModel && item.models.includes(existing.defaultModel)
          ? existing.defaultModel
          : item.models[0]!
      const claimUrl = item.keyUrl ?? existing.claimUrl
      const changed =
        item.models.length !== existing.models.length ||
        item.models.some((model, index) => model !== existing.models[index]) ||
        defaultModel !== existing.defaultModel ||
        claimUrl !== existing.claimUrl ||
        item.baseUrl !== existing.baseUrl
      nextProviders[existingIndex] = {
        ...existing,
        baseUrl: item.baseUrl,
        models: item.models,
        defaultModel,
        ...(claimUrl ? { claimUrl } : {}),
      }
      result.after = item.models
      result.status = changed ? 'updated' : 'unchanged'
      if (changed) {
        result.reason = `来自免费模型榜${item.updatedAt ? `（更新于 ${item.updatedAt}）` : ''}`
      }
      run.providers.push(result)
      continue
    }
    let id = providerIdFromHost(host, item.sourceId)
    if (usedIds.has(id)) id = `${id}-${item.sourceId || 'x'}`.slice(0, 64)
    let suffix = 2
    while (usedIds.has(id)) {
      id = `${providerIdFromHost(host, item.sourceId).slice(0, 56)}-${suffix}`
      suffix += 1
    }
    let website = new URL(item.baseUrl).origin
    if (item.keyUrl) {
      try {
        website = new URL(item.keyUrl).origin
      } catch {
        // keep the API origin
      }
    }
    nextSortOrder += 10
    const candidate: FreeTokenProvider = {
      id,
      name: item.title.slice(0, 80),
      region: host.endsWith('.cn') ? 'cn' : 'both',
      directInCn: host.endsWith('.cn'),
      claimMode: 'manual-key',
      protocol: 'openai-compatible',
      baseUrl: item.baseUrl,
      website,
      ...(item.keyUrl ? { claimUrl: item.keyUrl } : {}),
      models: item.models,
      defaultModel: item.models[0]!,
      freeTier: '来自免费模型榜（free-api.gd7.cn），具体免费模型与额度以官网为准',
      steps: [
        '打开领取页并注册/登录',
        '申请或复制免费 API Key',
        '回到 EasyOffice 粘贴，点「验证并接入」',
      ],
      notes: `来源：免费模型榜 free-api.gd7.cn${item.updatedAt ? `（更新于 ${item.updatedAt}）` : ''}`,
      tags: ['chat'],
      enabled: true,
      sortOrder: nextSortOrder,
    }
    const parsed = providerInputSchema.safeParse(candidate)
    const result: AutomationRunProvider = {
      id: parsed.success ? parsed.data.id : providerIdFromHost(host, item.sourceId),
      name: candidate.name,
      status: 'skipped',
      before: [],
      after: [...item.models],
    }
    if (!parsed.success) {
      result.status = 'failed'
      result.reason = `新提供方校验失败：${parsed.error.issues[0]?.message ?? '字段不合法'}`
    } else {
      nextProviders.push(parsed.data as FreeTokenProvider)
      usedIds.add(parsed.data.id)
      hostIndex.set(host, nextProviders.length - 1)
      result.status = 'updated'
      result.after = [...item.models]
      result.reason = `新增提供方${item.updatedAt ? `（来自免费模型榜，更新于 ${item.updatedAt}）` : '（来自免费模型榜）'}`
    }
    run.providers.push(result)
  }
  return nextProviders
}

async function executeFreeTokensRefresh(db: Database, run: AutomationRun): Promise<void> {
  const items = await fetchFreeModelList()
  if (items.length === 0) throw new Error('免费模型榜没有返回任何模型')
  const catalog: FreeTokenCatalog = await getFreeTokenCatalog(db, { fresh: true })
  const nextProviders = mergeFreeModelsIntoCatalog(catalog, items, run)
  const changed = run.providers.some((provider) => provider.status === 'updated')
  if (changed) {
    await saveFreeTokenCatalog(
      db,
      {
        title: catalog.title,
        intro: catalog.intro,
        announcement: catalog.announcement,
        providers: nextProviders,
      },
      'auto:free-api.gd7.cn',
    )
    run.saved = true
    run.message = `已同步免费模型榜 ${items.length} 条：更新或新增 ${run.providers.filter((provider) => provider.status === 'updated').length} 个提供方`
  } else {
    run.message = `免费模型榜 ${items.length} 条，没有变化`
  }
  const notUpdated = run.providers.filter(
    (provider) => provider.status !== 'updated' && provider.status !== 'unchanged',
  ).length
  if (notUpdated > 0) run.message += `（${notUpdated} 项未处理）`
  run.status = 'ok'
}

export async function runAutomationJob(
  db: Database,
  jobId: string,
  trigger: 'manual' | 'schedule',
): Promise<AutomationRun> {
  if (jobId !== FREE_TOKEN_JOB_ID) throw Errors.notFound('功能不存在')
  if (runningJobs.has(jobId)) throw Errors.conflict('job_running', '该功能正在运行中，请稍后再试')
  runningJobs.add(jobId)
  const startedAt = new Date()
  const run: AutomationRun = {
    id: randomId('run'),
    jobId,
    trigger,
    startedAt: startedAt.toISOString(),
    finishedAt: '',
    status: 'error',
    message: '',
    saved: false,
    providers: [],
  }
  try {
    await executeFreeTokensRefresh(db, run)
  } catch (err) {
    run.status = 'error'
    run.message = errorMessage(err)
  } finally {
    run.finishedAt = new Date().toISOString()
    runningJobs.delete(jobId)
  }
  try {
    const latest = await readConfigFromDb(db)
    const job = latest.jobs[FREE_TOKEN_JOB_ID] ?? defaultJob()
    const finished = new Date(run.finishedAt)
    const nextRunAt = computeNextRunAt(job.time, job.intervalDays, startedAt, finished)
    const nextJob: AutomationJobConfig = {
      ...job,
      lastRunAt: run.startedAt,
      lastStatus: run.status,
      lastMessage: run.message,
    }
    if (nextRunAt) nextJob.nextRunAt = nextRunAt.toISOString()
    else delete nextJob.nextRunAt
    await writeAutomationConfig(db, {
      ...latest,
      jobs: { ...latest.jobs, [FREE_TOKEN_JOB_ID]: nextJob },
      runs: [run, ...latest.runs].slice(0, MAX_RUNS),
    })
  } catch (err) {
    console.error('[automation] 记录运行结果失败', errorMessage(err))
  }
  return run
}

export function startAutomationScheduler(db: Database): () => void {
  let ticking = false
  let lastUsagePruneAt = 0
  const tick = async (): Promise<void> => {
    if (ticking) return
    ticking = true
    try {
      const released = await sweepExpiredModelHolds(db).catch((err) => {
        console.error('[automation] 清理过期预扣失败：', errorMessage(err))
        return 0
      })
      if (released > 0) console.log(`[automation] 已释放 ${released} 笔过期预扣`)
      if (Date.now() - lastUsagePruneAt > 60 * 60_000) {
        lastUsagePruneAt = Date.now()
        const pruned = await pruneOldUsageRecords(db).catch((err) => {
          console.error('[automation] 清理过期任务/用量记录失败：', errorMessage(err))
          return null
        })
        if (pruned && (pruned.modelCalls > 0 || pruned.imageJobs > 0)) {
          console.log(
            `[automation] 已清理超过 7 天记录：任务 ${pruned.modelCalls} 条，图片明细 ${pruned.imageJobs} 条`,
          )
        }
      }
      const config = await getAutomationConfig(db)
      const job = config.jobs[FREE_TOKEN_JOB_ID]
      if (!job?.enabled || !job.nextRunAt) return
      const due = Date.parse(job.nextRunAt)
      if (!Number.isFinite(due) || due > Date.now()) return
      if (runningJobs.has(FREE_TOKEN_JOB_ID)) return
      await runAutomationJob(db, FREE_TOKEN_JOB_ID, 'schedule')
    } catch (err) {
      console.error('[automation] 定时调度失败：', errorMessage(err))
    } finally {
      ticking = false
    }
  }
  const timer = setInterval(() => void tick(), 30_000)
  void tick()
  return () => clearInterval(timer)
}
