import { z } from 'zod'
import type { AppConfig } from '../config.js'
import { COLLECTIONS, type Database } from '../db.js'
import { Errors } from '../lib/errors.js'
import { decryptSecret, encryptSecret, keyHint } from '../lib/secret-box.js'
import { API_PROVIDER_CATALOG, type ApiProviderCatalogEntry } from './api-provider-catalog.js'

export const API_MODELS_CONFIG_ID = 'api_models_config'
const CACHE_TTL_MS = 15_000
const MAX_LLM_MODELS = 60
const MAX_IMAGE_MODELS = 60

export type LlmPriceRates = {
  /** 元 / 百万 tokens */
  cacheHit: number
  cacheMiss: number
  output: number
}

export type LlmPricing = { peak: LlmPriceRates; offPeak: LlmPriceRates }

export type PricingSchedule = {
  weekdays: number[]
  windows: { start: string; end: string }[]
  holidays: string[]
}

export type ApiLlmModel = {
  id: string
  displayName: string
  provider: string
  upstreamModel: string
  /** optional upstream base URL override (custom provider requires it) */
  baseUrl?: string
  enabled: boolean
  sortOrder: number
  pricing: LlmPricing
  /** Per-model upstream API key, encrypted at rest (ignored for the unified EasyOffice official account) */
  apiKeyEnc?: string
  apiKeyHint?: string
}

export type ApiImageHeaderStored = { key: string; valueEnc?: string; hint?: string }

export type ApiImageResultFormat = 'auto' | 'image' | 'svg'

export type ApiImageEndpoint = {
  url: string
  headers: ApiImageHeaderStored[]
  bodyTemplate: string
  /** 从上游返回结果数组中取哪一个：0、1、2…；-1 表示最后一个 */
  resultIndex: number
  /** 期望的结果格式：自动识别 / 普通图片 / SVG */
  resultFormat: ApiImageResultFormat
}

export type ApiImageModel = {
  id: string
  displayName: string
  enabled: boolean
  sortOrder: number
  /** 元 / 张 */
  pricePerImage: number
  textToImage: ApiImageEndpoint
  imageToImage: ApiImageEndpoint
  /** 异步生图回调地址（上游把生成结果 POST 到该地址） */
  webhookUrl?: string
}

export type ApiProviderCredential = { apiKeyEnc?: string; keyHint?: string }

export type ApiModelsConfig = {
  online: boolean
  providers: Record<string, ApiProviderCredential>
  llmModels: ApiLlmModel[]
  imageModels: ApiImageModel[]
  pricingSchedule: PricingSchedule
  /** Incremented whenever model pricing/config is saved; snapshots in task records reference it */
  pricingVersion: number
}

export const DEEPSEEK_PEAK_WINDOWS = [
  { start: '09:00', end: '12:00' },
  { start: '14:00', end: '18:00' },
]

export const DEEPSEEK_PRICING_PRESETS: Record<string, LlmPricing> = {
  'deepseek-flash': {
    peak: { cacheHit: 0.04, cacheMiss: 2, output: 8 },
    offPeak: { cacheHit: 0.02, cacheMiss: 1, output: 4 },
  },
  'deepseek-v4-pro': {
    peak: { cacheHit: 0.3, cacheMiss: 9, output: 27 },
    offPeak: { cacheHit: 0.15, cacheMiss: 4.5, output: 13.5 },
  },
}

export function catalogEntry(provider: string): ApiProviderCatalogEntry | undefined {
  return API_PROVIDER_CATALOG.find((entry) => entry.id === provider)
}

export function effectiveProviderProtocol(entry: ApiProviderCatalogEntry): string {
  return entry.id === 'custom' ? 'openai-compatible' : entry.protocol
}

/** Wire protocol a client uses for a configured model; easyoffice routes claude ids to Anthropic. */
export function effectiveModelProtocol(
  model: Pick<ApiLlmModel, 'provider' | 'upstreamModel'>,
): string {
  const entry = catalogEntry(model.provider)
  if (!entry) return 'unsupported'
  if (entry.id === 'easyoffice') {
    return /^claude/i.test(model.upstreamModel) ? 'anthropic' : 'openai-compatible'
  }
  if (entry.id === 'openai') {
    // GPT-5.4+ and GPT-6 call tools only through the Responses API; older ids use Chat Completions.
    return /^gpt-(5\.[4-9]|6(\.\d+)?)(-|$)/i.test(model.upstreamModel)
      ? 'openai-responses'
      : 'openai-compatible'
  }
  return effectiveProviderProtocol(entry)
}

export function defaultLlmPricing(provider: string, upstreamModel: string): LlmPricing {
  if (provider === 'deepseek') {
    const key = /flash/i.test(upstreamModel) ? 'deepseek-flash' : 'deepseek-v4-pro'
    return structuredClone(DEEPSEEK_PRICING_PRESETS[key]!)
  }
  return structuredClone(DEEPSEEK_PRICING_PRESETS['deepseek-v4-pro']!)
}

const CHINA_HOLIDAY_RANGES: [string, string][] = [
  // 2026 国务院办公厅放假安排（含调休放假日期）
  ['2026-01-01', '2026-01-03'],
  ['2026-02-15', '2026-02-23'],
  ['2026-04-04', '2026-04-06'],
  ['2026-05-01', '2026-05-05'],
  ['2026-06-19', '2026-06-21'],
  ['2026-09-25', '2026-09-27'],
  ['2026-10-01', '2026-10-07'],
  // 2027 国务院办公厅放假安排
  ['2027-01-01', '2027-01-03'],
  ['2027-02-05', '2027-02-13'],
  ['2027-04-03', '2027-04-05'],
  ['2027-05-01', '2027-05-05'],
  ['2027-06-09', '2027-06-09'],
  ['2027-09-15', '2027-09-15'],
  ['2027-10-01', '2027-10-07'],
]

function expandHolidayRange(start: string, end: string): string[] {
  const parse = (value: string): number => {
    const [y, m, d] = value.split('-').map(Number)
    return Date.UTC(y ?? 0, (m ?? 1) - 1, d ?? 1)
  }
  const endMs = parse(end)
  const out: string[] = []
  for (let ms = parse(start); ms <= endMs; ms += 86_400_000) {
    const date = new Date(ms)
    out.push(
      `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}-${String(date.getUTCDate()).padStart(2, '0')}`,
    )
  }
  return out
}

function defaultPricingSchedule(): PricingSchedule {
  return {
    weekdays: [1, 2, 3, 4, 5],
    windows: DEEPSEEK_PEAK_WINDOWS,
    holidays: CHINA_HOLIDAY_RANGES.flatMap(([start, end]) => expandHolidayRange(start, end)),
  }
}

export function defaultApiModelsConfig(): ApiModelsConfig {
  return {
    online: false,
    providers: {},
    llmModels: [],
    imageModels: [],
    pricingSchedule: defaultPricingSchedule(),
    pricingVersion: 1,
  }
}

const ratesSchema = z.object({
  cacheHit: z.number().min(0).max(100000),
  cacheMiss: z.number().min(0).max(100000),
  output: z.number().min(0).max(100000),
})

const idSchema = z
  .string()
  .trim()
  .regex(/^[a-z0-9][a-z0-9_-]{0,47}$/, '模型标识只能用小写字母、数字、- 和 _，最长 48 位')

export const apiLlmModelInputSchema = z.object({
  id: idSchema,
  displayName: z.string().trim().min(1, '显示名称不能为空').max(80, '显示名称过长'),
  provider: z.string().trim().min(1, '请选择目标提供方').max(64),
  upstreamModel: z.string().trim().min(1, '请填写上游模型 ID').max(160),
  baseUrl: z.string().trim().max(500).optional(),
  enabled: z.boolean(),
  sortOrder: z.number().int().min(-100000).max(100000),
  pricing: z.object({ peak: ratesSchema, offPeak: ratesSchema }),
  /** New key typed in the admin form; blank preserves the saved key */
  apiKey: z.string().trim().max(500).optional(),
  clearApiKey: z.boolean().optional(),
})

const imageHeadersInputSchema = z
  .record(
    z.string().trim().min(1, '请求头名称不能为空').max(120),
    z.string().max(4000, '请求头值过长'),
  )
  .default({})
  .refine(
    (headers) =>
      Object.entries(headers).every(
        ([key, value]) => /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(key) && !/[\r\n]/.test(value),
      ),
    '请求头名称或值格式不正确',
  )

const imageUrlSchema = z
  .string()
  .trim()
  .max(1000)
  .refine((value) => {
    try {
      const url = new URL(value)
      return url.protocol === 'https:' || url.protocol === 'http:'
    } catch {
      return false
    }
  }, '请求地址必须是有效的 http(s) 地址')

const apiImageEndpointInputSchema = z.object({
  url: imageUrlSchema,
  headers: imageHeadersInputSchema,
  bodyTemplate: z.string().trim().min(1, '请求体模板不能为空').max(20000, '请求体模板过长'),
  resultIndex: z
    .number()
    .int('返回结果索引必须为整数')
    .min(-1, '返回结果索引只能为 0、1、2… 或 -1')
    .max(1000, '返回结果索引过大')
    .default(0),
  resultFormat: z.enum(['auto', 'image', 'svg']).default('auto'),
})

export type ApiImageEndpointInput = z.infer<typeof apiImageEndpointInputSchema>

export const apiImageModelInputSchema = z.object({
  id: idSchema,
  displayName: z.string().trim().min(1, '显示名称不能为空').max(80, '显示名称过长'),
  enabled: z.boolean(),
  sortOrder: z.number().int().min(-100000).max(100000),
  pricePerImage: z.number().min(0).max(100000),
  textToImage: apiImageEndpointInputSchema,
  imageToImage: apiImageEndpointInputSchema,
  webhookUrl: z
    .string()
    .trim()
    .max(1000)
    .refine((value) => {
      if (!value) return true
      try {
        const url = new URL(value)
        return url.protocol === 'https:' || url.protocol === 'http:'
      } catch {
        return false
      }
    }, '回调地址必须是有效的 http(s) 地址')
    .optional(),
})

export const pricingScheduleInputSchema = z.object({
  weekdays: z.array(z.number().int().min(0).max(6)).min(0).max(7),
  windows: z
    .array(
      z.object({
        start: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, '时间格式应为 HH:MM'),
        end: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, '时间格式应为 HH:MM'),
      }),
    )
    .max(10),
  holidays: z.array(z.string().regex(/^\d{4}-\d{2}-\d{2}$/, '节假日格式应为 YYYY-MM-DD')).max(400),
})

export const apiModelsConfigInputSchema = z.object({
  online: z.boolean(),
  llmModels: z.array(apiLlmModelInputSchema).max(MAX_LLM_MODELS),
  imageModels: z.array(apiImageModelInputSchema).max(MAX_IMAGE_MODELS),
  pricingSchedule: pricingScheduleInputSchema,
})

export type ApiModelsConfigInput = z.infer<typeof apiModelsConfigInputSchema>

export const apiProviderKeyInputSchema = z.object({
  provider: z.string().trim().min(1).max(64),
  apiKey: z.string().trim().max(500).optional(),
  clearApiKey: z.boolean().optional(),
})

export type ApiProviderKeyInput = z.infer<typeof apiProviderKeyInputSchema>

function storedImageHeaders(raw: unknown): ApiImageHeaderStored[] {
  if (!Array.isArray(raw)) return []
  return raw.flatMap((header) => {
    if (!header || typeof header !== 'object') return []
    const h = header as Record<string, unknown>
    if (typeof h.key !== 'string' || !h.key) return []
    return [
      {
        key: h.key,
        ...(typeof h.valueEnc === 'string' && h.valueEnc ? { valueEnc: h.valueEnc } : {}),
        ...(typeof h.hint === 'string' && h.hint ? { hint: h.hint } : {}),
      },
    ]
  })
}

function legacyRunningHubTextUrl(url: string): string {
  try {
    const parsed = new URL(url)
    if (
      /(^|\.)runninghub\.(?:ai|cn)$/i.test(parsed.hostname) &&
      /\/image-to-image$/i.test(parsed.pathname)
    ) {
      parsed.pathname = parsed.pathname.replace(/\/image-to-image$/i, '/text-to-image')
      return parsed.toString()
    }
  } catch {
    // keep the original URL
  }
  return url
}

function normalizeStoredEndpoint(
  raw: unknown,
  fallbackHeaders: ApiImageHeaderStored[],
): ApiImageEndpoint | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const record = raw as Record<string, unknown>
  const headers = Array.isArray(record.headers)
    ? storedImageHeaders(record.headers)
    : fallbackHeaders
  const parsed = apiImageEndpointInputSchema.safeParse({
    url: record.url,
    headers: {},
    bodyTemplate: record.bodyTemplate,
    resultIndex: typeof record.resultIndex === 'number' ? record.resultIndex : 0,
    resultFormat: record.resultFormat,
  })
  if (!parsed.success) return null
  return {
    url: parsed.data.url,
    headers,
    bodyTemplate: parsed.data.bodyTemplate,
    resultIndex: parsed.data.resultIndex ?? 0,
    resultFormat: parsed.data.resultFormat ?? 'auto',
  }
}

function normalizeStoredImageModel(record: Record<string, unknown>): ApiImageModel | null {
  const legacyHeaders = storedImageHeaders(record.headers)
  let textToImage = normalizeStoredEndpoint(record.textToImage, [])
  let imageToImage = normalizeStoredEndpoint(record.imageToImage, [])
  if (
    (!textToImage || !imageToImage) &&
    typeof record.url === 'string' &&
    typeof record.bodyTemplate === 'string'
  ) {
    const legacyResultIndex = Number.isFinite(Number(record.resultIndex))
      ? Math.max(-1, Math.floor(Number(record.resultIndex)))
      : 0
    const legacy = {
      headers: legacyHeaders,
      bodyTemplate: record.bodyTemplate,
      resultIndex: legacyResultIndex,
    }
    textToImage ??= normalizeStoredEndpoint(
      { ...legacy, url: legacyRunningHubTextUrl(record.url) },
      legacyHeaders,
    )
    imageToImage ??= normalizeStoredEndpoint({ ...legacy, url: record.url }, legacyHeaders)
  }
  if (!textToImage || !imageToImage) return null
  const parsed = apiImageModelInputSchema.safeParse({
    id: record.id,
    displayName: record.displayName,
    enabled: record.enabled,
    sortOrder: record.sortOrder,
    pricePerImage: record.pricePerImage,
    textToImage: { ...textToImage, headers: {} },
    imageToImage: { ...imageToImage, headers: {} },
    ...(typeof record.webhookUrl === 'string' && record.webhookUrl.trim()
      ? { webhookUrl: record.webhookUrl }
      : {}),
  })
  if (!parsed.success) return null
  return {
    id: parsed.data.id,
    displayName: parsed.data.displayName,
    enabled: parsed.data.enabled,
    sortOrder: parsed.data.sortOrder,
    pricePerImage: parsed.data.pricePerImage,
    textToImage,
    imageToImage,
    ...(parsed.data.webhookUrl ? { webhookUrl: parsed.data.webhookUrl } : {}),
  }
}

function normalizeConfig(raw: unknown): ApiModelsConfig {
  const base = defaultApiModelsConfig()
  if (!raw || typeof raw !== 'object') return base
  const root = raw as Record<string, unknown>
  const config: ApiModelsConfig = {
    online: root.online === true,
    providers: {},
    llmModels: [],
    imageModels: [],
    pricingSchedule: defaultPricingSchedule(),
    pricingVersion: Math.max(1, Math.floor(Number(root.pricingVersion) || 1)),
  }
  if (root.providers && typeof root.providers === 'object') {
    for (const [id, value] of Object.entries(root.providers as Record<string, unknown>)) {
      if (!value || typeof value !== 'object') continue
      const record = value as Record<string, unknown>
      if (typeof record.apiKeyEnc === 'string' && record.apiKeyEnc) {
        config.providers[id] = {
          apiKeyEnc: record.apiKeyEnc,
          ...(typeof record.keyHint === 'string' ? { keyHint: record.keyHint } : {}),
        }
      }
    }
  }
  if (Array.isArray(root.llmModels)) {
    for (const item of root.llmModels) {
      const parsed = apiLlmModelInputSchema.safeParse(item)
      if (!parsed.success) continue
      const record = item as Record<string, unknown>
      const model: ApiLlmModel = {
        id: parsed.data.id,
        displayName: parsed.data.displayName,
        provider: parsed.data.provider,
        upstreamModel: parsed.data.upstreamModel,
        ...(parsed.data.baseUrl ? { baseUrl: parsed.data.baseUrl } : {}),
        enabled: parsed.data.enabled,
        sortOrder: parsed.data.sortOrder,
        pricing: parsed.data.pricing,
        ...(typeof record.apiKeyEnc === 'string' && record.apiKeyEnc
          ? { apiKeyEnc: record.apiKeyEnc }
          : {}),
        ...(typeof record.apiKeyHint === 'string' && record.apiKeyHint
          ? { apiKeyHint: record.apiKeyHint }
          : {}),
      }
      config.llmModels.push(model)
    }
  }
  if (Array.isArray(root.imageModels)) {
    for (const item of root.imageModels) {
      if (!item || typeof item !== 'object') continue
      const parsed = normalizeStoredImageModel(item as Record<string, unknown>)
      if (parsed) config.imageModels.push(parsed)
    }
  }
  const scheduleParsed = pricingScheduleInputSchema.safeParse(root.pricingSchedule)
  if (scheduleParsed.success) config.pricingSchedule = scheduleParsed.data
  return config
}

type CacheEntry = { config: ApiModelsConfig; expiresAt: number }
const cache = new WeakMap<Database, CacheEntry>()

async function readConfigFromDb(db: Database): Promise<ApiModelsConfig> {
  const doc = await db.get<Record<string, unknown>>(COLLECTIONS.settings, API_MODELS_CONFIG_ID)
  return normalizeConfig(doc)
}

export async function getApiModelsConfig(db: Database): Promise<ApiModelsConfig> {
  const hit = cache.get(db)
  if (hit && hit.expiresAt > Date.now()) return hit.config
  const config = await readConfigFromDb(db)
  cache.set(db, { config, expiresAt: Date.now() + CACHE_TTL_MS })
  return config
}

export function invalidateApiModelsCache(db: Database): void {
  cache.delete(db)
}

async function writeConfig(db: Database, config: ApiModelsConfig): Promise<void> {
  await db.upsert(COLLECTIONS.settings, {
    _id: API_MODELS_CONFIG_ID,
    online: config.online,
    providers: config.providers,
    llmModels: config.llmModels,
    imageModels: config.imageModels,
    pricingSchedule: config.pricingSchedule,
    pricingVersion: config.pricingVersion,
    updatedAt: new Date(),
  })
  cache.set(db, { config, expiresAt: Date.now() + CACHE_TTL_MS })
}

export function providerApiKeyEnvName(provider: string): string {
  return `${provider
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '_')}_API_KEY`
}

export function providerApiKey(
  appConfig: AppConfig,
  stored: ApiProviderCredential | undefined,
  provider: string,
): string | null {
  if (stored?.apiKeyEnc) {
    const value = decryptSecret(appConfig.tokenPepper, 'api-model-provider', stored.apiKeyEnc)
    if (value && value.trim()) return value
  }
  // Upstream keys can also be configured in the server .env (e.g. DEEPSEEK_API_KEY).
  const envValue = process.env[providerApiKeyEnvName(provider)]?.trim()
  return envValue || null
}

/**
 * Key used for one LLM model. Per-model keys apply to normal providers; the EasyOffice
 * official provider always uses its single shared account key (providers.easyoffice / env).
 */
export function llmModelApiKey(
  appConfig: AppConfig,
  config: ApiModelsConfig,
  model: Pick<ApiLlmModel, 'provider' | 'apiKeyEnc'>,
): string | null {
  if (model.apiKeyEnc) {
    const value = decryptSecret(appConfig.tokenPepper, 'api-model-llm-key', model.apiKeyEnc)
    if (value && value.trim()) return value
  }
  return providerApiKey(appConfig, config.providers[model.provider], model.provider)
}

export function imageHeaderValue(
  appConfig: AppConfig,
  header: ApiImageHeaderStored,
): string | null {
  if (!header.valueEnc) return null
  return decryptSecret(appConfig.tokenPepper, 'api-model-image-header', header.valueEnc)
}

function plainImageEndpoint(appConfig: AppConfig, endpoint: ApiImageEndpoint) {
  return {
    url: endpoint.url,
    headers: Object.fromEntries(
      endpoint.headers.map((header) => [header.key, imageHeaderValue(appConfig, header) ?? '']),
    ),
    bodyTemplate: endpoint.bodyTemplate,
    resultIndex: endpoint.resultIndex,
    resultFormat: endpoint.resultFormat,
  }
}

function encryptImageHeaders(
  appConfig: AppConfig,
  headers: Record<string, string> | undefined,
): ApiImageHeaderStored[] {
  const stored: ApiImageHeaderStored[] = []
  const seen = new Set<string>()
  for (const [rawKey, rawValue] of Object.entries(headers ?? {})) {
    const key = rawKey.trim()
    if (!key || seen.has(key)) continue
    seen.add(key)
    const value = String(rawValue ?? '')
    stored.push({
      key,
      valueEnc: encryptSecret(appConfig.tokenPepper, 'api-model-image-header', value),
      hint: keyHint(value),
    })
  }
  return stored
}

export function adminApiModelsState(config: ApiModelsConfig, appConfig: AppConfig) {
  return {
    online: config.online,
    pricingVersion: config.pricingVersion,
    pricingSchedule: config.pricingSchedule,
    providers: API_PROVIDER_CATALOG.map((entry) => {
      const stored = config.providers[entry.id]
      const envKey = Boolean(process.env[providerApiKeyEnvName(entry.id)]?.trim())
      return {
        id: entry.id,
        label: entry.label,
        protocol: effectiveProviderProtocol(entry),
        baseUrl: entry.baseUrl,
        defaultModel: entry.defaultModel,
        models: entry.models,
        hasKey: Boolean(stored?.apiKeyEnc) || envKey,
        hasStoredKey: Boolean(stored?.apiKeyEnc),
        hasEnvKey: envKey,
        keyHint: stored?.keyHint ?? null,
      }
    }),
    llmModels: config.llmModels.map((model) => ({
      id: model.id,
      displayName: model.displayName,
      provider: model.provider,
      upstreamModel: model.upstreamModel,
      ...(model.baseUrl ? { baseUrl: model.baseUrl } : {}),
      enabled: model.enabled,
      sortOrder: model.sortOrder,
      pricing: model.pricing,
      protocol: effectiveModelProtocol(model),
      hasApiKey: Boolean(model.apiKeyEnc),
      apiKeyHint: model.apiKeyHint ?? null,
    })),
    imageModels: config.imageModels.map((model) => ({
      id: model.id,
      displayName: model.displayName,
      enabled: model.enabled,
      sortOrder: model.sortOrder,
      pricePerImage: model.pricePerImage,
      textToImage: plainImageEndpoint(appConfig, model.textToImage),
      imageToImage: plainImageEndpoint(appConfig, model.imageToImage),
      ...(model.webhookUrl ? { webhookUrl: model.webhookUrl } : {}),
    })),
    presets: DEEPSEEK_PRICING_PRESETS,
    defaultPeakWindows: DEEPSEEK_PEAK_WINDOWS,
  }
}

export async function saveApiModelsConfig(
  db: Database,
  appConfig: AppConfig,
  input: ApiModelsConfigInput,
  updatedBy: string,
): Promise<ApiModelsConfig> {
  const current = await readConfigFromDb(db)
  const llmIds = new Set<string>()
  const llmNames = new Set<string>()
  for (const model of input.llmModels) {
    if (llmIds.has(model.id))
      throw Errors.badRequest('invalid_request', `模型标识重复：${model.id}`)
    llmIds.add(model.id)
    const nameKey = model.displayName.trim().toLowerCase()
    if (llmNames.has(nameKey)) {
      throw Errors.badRequest('invalid_request', `模型显示名称重复：${model.displayName}`)
    }
    llmNames.add(nameKey)
    const entry = catalogEntry(model.provider)
    if (!entry) throw Errors.badRequest('invalid_request', `未知的目标提供方：${model.provider}`)
    const baseUrl = model.baseUrl?.trim() || (entry.id === 'custom' ? '' : entry.baseUrl)
    if (entry.id !== 'codex' && !baseUrl)
      throw Errors.badRequest('invalid_request', '该提供方需要填写上游 Base URL')
    if (baseUrl) {
      try {
        const url = new URL(baseUrl)
        if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error('bad')
      } catch {
        throw Errors.badRequest('invalid_request', '上游 Base URL 格式不正确')
      }
    }
  }
  const imageIds = new Set<string>()
  const imageNames = new Set<string>()
  const imageModels: ApiImageModel[] = []
  for (const model of input.imageModels) {
    if (imageIds.has(model.id))
      throw Errors.badRequest('invalid_request', `模型标识重复：${model.id}`)
    imageIds.add(model.id)
    const nameKey = model.displayName.trim().toLowerCase()
    if (imageNames.has(nameKey)) {
      throw Errors.badRequest('invalid_request', `图片模型显示名称重复：${model.displayName}`)
    }
    imageNames.add(nameKey)
    const toStoredEndpoint = (endpoint: ApiImageEndpointInput): ApiImageEndpoint => ({
      url: endpoint.url,
      headers: encryptImageHeaders(appConfig, endpoint.headers),
      bodyTemplate: endpoint.bodyTemplate,
      resultIndex: endpoint.resultIndex ?? 0,
      resultFormat: endpoint.resultFormat ?? 'auto',
    })
    imageModels.push({
      id: model.id,
      displayName: model.displayName,
      enabled: model.enabled,
      sortOrder: model.sortOrder,
      pricePerImage: model.pricePerImage,
      textToImage: toStoredEndpoint(model.textToImage),
      imageToImage: toStoredEndpoint(model.imageToImage),
      ...(model.webhookUrl?.trim() ? { webhookUrl: model.webhookUrl.trim() } : {}),
    })
  }
  const llmModels: ApiLlmModel[] = input.llmModels.map((model) => {
    const entry = catalogEntry(model.provider)!
    const old = current.llmModels.find((item) => item.id === model.id)
    const sanitized: ApiLlmModel = {
      id: model.id,
      displayName: model.displayName,
      provider: model.provider,
      upstreamModel: model.upstreamModel,
      enabled: model.enabled,
      sortOrder: model.sortOrder,
      pricing: model.pricing,
    }
    if (entry.id === 'custom' || model.baseUrl?.trim()) {
      sanitized.baseUrl = (model.baseUrl?.trim() || entry.baseUrl).replace(/\/+$/, '')
    }
    const newKey = (model.apiKey ?? '').trim()
    if (newKey) {
      sanitized.apiKeyEnc = encryptSecret(appConfig.tokenPepper, 'api-model-llm-key', newKey)
      sanitized.apiKeyHint = keyHint(newKey)
    } else if (!model.clearApiKey && old?.apiKeyEnc) {
      sanitized.apiKeyEnc = old.apiKeyEnc
      if (old.apiKeyHint) sanitized.apiKeyHint = old.apiKeyHint
    }
    return sanitized
  })
  const config: ApiModelsConfig = {
    online: input.online,
    providers: current.providers,
    llmModels,
    imageModels,
    pricingSchedule: input.pricingSchedule,
    pricingVersion: current.pricingVersion + 1,
  }
  void updatedBy
  await writeConfig(db, config)
  return config
}

export async function saveApiProviderKey(
  db: Database,
  appConfig: AppConfig,
  input: ApiProviderKeyInput,
): Promise<ApiModelsConfig> {
  const entry = catalogEntry(input.provider)
  if (!entry) throw Errors.badRequest('invalid_request', `未知的目标提供方：${input.provider}`)
  const current = await readConfigFromDb(db)
  const providers = { ...current.providers }
  if (input.clearApiKey) {
    delete providers[input.provider]
  } else if (input.apiKey && input.apiKey.trim()) {
    const key = input.apiKey.trim()
    providers[input.provider] = {
      apiKeyEnc: encryptSecret(appConfig.tokenPepper, 'api-model-provider', key),
      keyHint: keyHint(key),
    }
  }
  const config: ApiModelsConfig = { ...current, providers }
  await writeConfig(db, config)
  return config
}

export type PublicApiModel = {
  id: string
  displayName: string
  protocol: string
}

export function publicApiModels(config: ApiModelsConfig, appConfig?: AppConfig) {
  if (!config.online) {
    return {
      online: false,
      llmModels: [] as PublicApiModel[],
      imageModels: [] as { id: string; displayName: string }[],
    }
  }
  const llmModels = config.llmModels
    .filter((model) => model.enabled)
    .filter((model) => {
      const protocol = effectiveModelProtocol(model)
      if (protocol === 'unsupported') return false
      if (appConfig && !llmModelApiKey(appConfig, config, model)) return false
      return true
    })
    .map((model) => ({
      id: model.id,
      displayName: model.displayName,
      protocol: effectiveModelProtocol(model),
    }))
    .sort((a, b) => a.displayName.localeCompare(b.displayName))
  const imageModels = config.imageModels
    .filter((model) => model.enabled)
    .map((model) => ({ id: model.id, displayName: model.displayName }))
  return { online: true, llmModels, imageModels }
}

export function resolveLlmModel(
  config: ApiModelsConfig,
  idOrName: string,
): ApiLlmModel | undefined {
  const wanted = idOrName.trim().toLowerCase()
  return config.llmModels.find(
    (model) =>
      model.enabled &&
      (model.id.toLowerCase() === wanted || model.displayName.toLowerCase() === wanted),
  )
}

export function resolveImageModel(
  config: ApiModelsConfig,
  idOrName: string,
): ApiImageModel | undefined {
  const wanted = idOrName.trim().toLowerCase()
  return config.imageModels.find(
    (model) =>
      model.enabled &&
      (model.id.toLowerCase() === wanted || model.displayName.toLowerCase() === wanted),
  )
}

function parseTimeMinutes(value: string): number {
  const [hours, minutes] = value.split(':').map(Number)
  return (hours ?? 0) * 60 + (minutes ?? 0)
}

/** DeepSeek peak rule: Beijing time, Monday-Friday (excluding holidays), within the configured windows. */
export function isPeakTime(schedule: PricingSchedule, at: Date): boolean {
  const beijing = new Date(at.getTime() + 8 * 60 * 60 * 1000)
  const weekday = beijing.getUTCDay()
  if (!schedule.weekdays.includes(weekday)) return false
  const date = `${beijing.getUTCFullYear()}-${String(beijing.getUTCMonth() + 1).padStart(2, '0')}-${String(beijing.getUTCDate()).padStart(2, '0')}`
  if (schedule.holidays.includes(date)) return false
  const minutes = beijing.getUTCHours() * 60 + beijing.getUTCMinutes()
  return schedule.windows.some((window) => {
    const start = parseTimeMinutes(window.start)
    const end = parseTimeMinutes(window.end)
    return minutes >= start && (end >= start ? minutes < end : minutes >= start)
  })
}

export type TokenUsage = {
  inputTokens?: number
  cacheHitTokens?: number
  cacheMissTokens?: number
  outputTokens?: number
}

/** price is yuan per million tokens; tokens × price = micro-yuan (1 yuan = 1e6 micro-yuan). */
export function computeLlmCostMicros(
  pricing: LlmPricing,
  usage: TokenUsage,
  peak: boolean,
): number {
  const rates = peak ? pricing.peak : pricing.offPeak
  const input = Math.max(0, Math.round(Number(usage.inputTokens ?? 0)))
  const hit = Math.min(input, Math.max(0, Math.round(Number(usage.cacheHitTokens ?? 0))))
  const missRaw = Number(usage.cacheMissTokens)
  const miss =
    Number.isFinite(missRaw) && missRaw >= 0 ? Math.round(missRaw) : Math.max(0, input - hit)
  const output = Math.max(0, Math.round(Number(usage.outputTokens ?? 0)))
  return Math.max(
    0,
    Math.round(hit * rates.cacheHit + miss * rates.cacheMiss + output * rates.output),
  )
}
