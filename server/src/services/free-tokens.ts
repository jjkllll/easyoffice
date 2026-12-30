import { z } from 'zod'
import { COLLECTIONS, type Database } from '../db.js'
import { Errors } from '../lib/errors.js'
import { compareVersions } from './update-policy.js'

export const FREE_TOKEN_CATALOG_ID = 'free_token_catalog'

const CACHE_TTL_MS = 60_000

export type FreeTokenRegion = 'cn' | 'intl' | 'both'
export type FreeTokenClaimMode = 'manual-key' | 'oauth' | 'device-code'
export type FreeTokenProtocol = 'openai-compatible' | 'anthropic' | 'gemini'

export type FreeTokenLimits = {
  rpm?: number
  rpd?: number
  tpm?: number
  tpd?: number
}

export type FreeTokenProvider = {
  id: string
  name: string
  region: FreeTokenRegion
  directInCn: boolean
  claimMode: FreeTokenClaimMode
  protocol: FreeTokenProtocol
  baseUrl: string
  website?: string
  loginUrl?: string
  claimUrl?: string
  /** 该提供方当前免费可用的模型 id；免费模型自动路由只会使用这里列出的模型 */
  models: string[]
  defaultModel?: string
  freeTier: string
  limits?: FreeTokenLimits
  steps: string[]
  notes?: string
  tags?: string[]
  enabled: boolean
  sortOrder: number
  minAppVersion?: string
}

export type FreeTokenCatalog = {
  updatedAt: string
  updatedBy?: string
  version: number
  title: string
  intro: string
  announcement: string
  providers: FreeTokenProvider[]
}

export type FreeTokenCatalogDoc = Partial<Omit<FreeTokenCatalog, 'updatedAt'>> & {
  _id: string
  updatedAt?: Date | string
}

const cache = new WeakMap<Database, { catalog: FreeTokenCatalog; expiresAt: number }>()

const HTTPS_URL_RE = /^https:\/\/[^\s]+$/i
const VERSION_RE = /^\d+(\.\d+){0,3}(-[0-9A-Za-z.-]+)?$/
const ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/

function httpsOrEmpty(value: string | undefined): boolean {
  if (!value) return true
  return HTTPS_URL_RE.test(value)
}

export const providerInputSchema = z.object({
  id: z.string().trim().regex(ID_RE, 'id 只能用小写字母、数字、- 和 _，最长 64 位'),
  name: z.string().trim().min(1).max(80),
  region: z.enum(['cn', 'intl', 'both']),
  directInCn: z.boolean(),
  claimMode: z.enum(['manual-key', 'oauth', 'device-code']),
  protocol: z.enum(['openai-compatible', 'anthropic', 'gemini']),
  baseUrl: z
    .string()
    .trim()
    .max(500)
    .refine((v) => HTTPS_URL_RE.test(v), 'baseUrl 必须是 https 地址'),
  website: z.string().trim().max(500).optional().refine(httpsOrEmpty, 'website 必须是 https 地址'),
  loginUrl: z
    .string()
    .trim()
    .max(500)
    .optional()
    .refine(httpsOrEmpty, 'loginUrl 必须是 https 地址'),
  claimUrl: z
    .string()
    .trim()
    .max(500)
    .optional()
    .refine(httpsOrEmpty, 'claimUrl 必须是 https 地址'),
  models: z
    .array(z.string().trim().min(1).max(160))
    .min(1, '至少填写一个免费模型')
    .max(50, '模型最多 50 个'),
  defaultModel: z.string().trim().max(160).optional(),
  freeTier: z.string().trim().max(500),
  limits: z
    .object({
      rpm: z.number().min(0).optional(),
      rpd: z.number().min(0).optional(),
      tpm: z.number().min(0).optional(),
      tpd: z.number().min(0).optional(),
    })
    .optional(),
  steps: z.array(z.string().trim().min(1).max(500)).max(20).default([]),
  notes: z.string().max(2000).optional(),
  tags: z.array(z.string().trim().min(1).max(32)).max(20).optional(),
  enabled: z.boolean(),
  sortOrder: z.number().int().min(-100000).max(100000),
  minAppVersion: z
    .string()
    .trim()
    .optional()
    .refine((v) => !v || VERSION_RE.test(v), 'minAppVersion 版本号格式不正确'),
})

export const freeTokenCatalogInputSchema = z.object({
  title: z.string().trim().min(1).max(100),
  intro: z.string().trim().max(2000),
  announcement: z.string().trim().max(2000).default(''),
  providers: z
    .array(providerInputSchema)
    .max(100, '提供方最多 100 个')
    .superRefine((list, ctx) => {
      const seen = new Set<string>()
      list.forEach((provider, index) => {
        if (seen.has(provider.id)) {
          ctx.addIssue({
            code: 'custom',
            message: `提供方 id 重复：${provider.id}`,
            path: [index, 'id'],
          })
        }
        seen.add(provider.id)
      })
    }),
})

export type FreeTokenCatalogInput = z.infer<typeof freeTokenCatalogInputSchema>

function defaultProviders(): FreeTokenProvider[] {
  return [
    {
      id: 'siliconflow',
      name: '硅基流动 SiliconFlow',
      region: 'cn',
      directInCn: true,
      claimMode: 'manual-key',
      protocol: 'openai-compatible',
      baseUrl: 'https://api.siliconflow.cn/v1',
      website: 'https://siliconflow.cn',
      claimUrl: 'https://cloud.siliconflow.cn/account/ak',
      models: ['Qwen/Qwen3-8B', 'THUDM/glm-4-9b-chat', 'deepseek-ai/DeepSeek-R1-Distill-Qwen-7B'],
      defaultModel: 'Qwen/Qwen3-8B',
      freeTier: '实名认证后可使用免费模型，免费模型调用 0 元，限流固定；具体免费模型以官网为准',
      steps: [
        '打开硅基流动控制台并登录账号',
        '按提示完成实名认证（使用免费模型需要）',
        '在控制台「API 密钥」创建密钥并复制',
        '回到 EasyOffice 粘贴，点「验证并接入」',
      ],
      notes: '免费模型清单与限流可能调整，以后台「免费Token」目录为准。',
      tags: ['chat'],
      enabled: true,
      sortOrder: 10,
    },
    {
      id: 'zhipu',
      name: '智谱开放平台',
      region: 'cn',
      directInCn: true,
      claimMode: 'manual-key',
      protocol: 'openai-compatible',
      baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
      website: 'https://bigmodel.cn',
      claimUrl: 'https://open.bigmodel.cn/usercenter/apikeys',
      models: ['glm-4.7-flash', 'glm-4-flash', 'glm-4-flash-250414'],
      defaultModel: 'glm-4.7-flash',
      freeTier: 'GLM Flash 系列提供免费模型（0 元），具体型号与额度以官网价目为准',
      steps: [
        '打开智谱开放平台并登录',
        '在控制台创建 API Key 并复制',
        '回到 EasyOffice 粘贴，点「验证并接入」',
      ],
      notes: '免费 Flash 型号与是否 0 元可能调整，以官网为准。',
      tags: ['chat'],
      enabled: true,
      sortOrder: 20,
    },
    {
      id: 'modelscope',
      name: 'ModelScope 魔搭',
      region: 'cn',
      directInCn: true,
      claimMode: 'manual-key',
      protocol: 'openai-compatible',
      baseUrl: 'https://api-inference.modelscope.cn/v1',
      website: 'https://modelscope.cn',
      claimUrl: 'https://modelscope.cn/my/myaccesstoken',
      models: ['Qwen/Qwen3-8B', 'Qwen/Qwen2.5-7B-Instruct'],
      defaultModel: 'Qwen/Qwen3-8B',
      freeTier:
        '每日约 2000 次 API-Inference 调用（次日 0 点重置），需绑定阿里云账号并按官网要求实名',
      steps: [
        '打开 ModelScope 并登录（按提示绑定阿里云账号/实名）',
        '在个人中心创建访问令牌并复制',
        '回到 EasyOffice 粘贴，点「验证并接入」',
      ],
      notes: '每日免费调用额度以官网最新规则为准，不支持跨日累计。',
      tags: ['chat'],
      enabled: true,
      sortOrder: 30,
    },
    {
      id: 'gemini',
      name: 'Google AI Studio（Gemini）',
      region: 'intl',
      directInCn: false,
      claimMode: 'manual-key',
      protocol: 'openai-compatible',
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
      website: 'https://aistudio.google.com',
      claimUrl: 'https://aistudio.google.com/apikey',
      models: ['gemini-2.5-flash', 'gemini-2.0-flash'],
      defaultModel: 'gemini-2.5-flash',
      freeTier: 'Gemini API 免费层，按模型限制 RPM/RPD/TPM（需要海外网络与 Google 账号）',
      steps: [
        '打开 Google AI Studio 并登录 Google 账号',
        '创建 API Key 并复制',
        '回到 EasyOffice 粘贴，点「验证并接入」',
      ],
      notes: '国内网络通常需要自备网络条件；免费额度与模型以官网为准。',
      tags: ['chat', 'vision'],
      enabled: true,
      sortOrder: 40,
    },
    {
      id: 'groq',
      name: 'Groq',
      region: 'intl',
      directInCn: false,
      claimMode: 'manual-key',
      protocol: 'openai-compatible',
      baseUrl: 'https://api.groq.com/openai/v1',
      website: 'https://groq.com',
      claimUrl: 'https://console.groq.com/keys',
      models: ['llama-3.3-70b-versatile', 'llama-3.1-8b-instant'],
      defaultModel: 'llama-3.3-70b-versatile',
      freeTier: '免费层按模型限流（例如约 30 RPM、部分模型约 250 次/天），以官网为准',
      steps: [
        '打开 Groq Console 并登录账号',
        '创建 API Key 并复制',
        '回到 EasyOffice 粘贴，点「验证并接入」',
      ],
      notes: '国内网络通常需要自备网络条件；限流随模型变化。',
      tags: ['chat'],
      enabled: true,
      sortOrder: 50,
    },
  ]
}

export function defaultFreeTokenCatalog(): FreeTokenCatalog {
  return {
    updatedAt: new Date(0).toISOString(),
    version: 0,
    title: '免费 Token',
    intro: '把各家官方免费模型 API 集中到一处：已有密钥直接粘贴接入，没有就按引导去官方页面领取。',
    announcement: '',
    providers: defaultProviders(),
  }
}

function cleanProvider(provider: FreeTokenProvider): FreeTokenProvider {
  const models = [...new Set(provider.models.map((m) => m.trim()).filter(Boolean))]
  const steps = provider.steps.map((s) => s.trim()).filter(Boolean)
  const out: FreeTokenProvider = {
    id: provider.id,
    name: provider.name.trim(),
    region: provider.region,
    directInCn: provider.directInCn,
    claimMode: provider.claimMode,
    protocol: provider.protocol,
    baseUrl: provider.baseUrl.trim().replace(/\/+$/, ''),
    models,
    freeTier: provider.freeTier.trim(),
    steps,
    enabled: provider.enabled,
    sortOrder: provider.sortOrder,
  }
  const defaultModel = provider.defaultModel?.trim()
  if (defaultModel) out.defaultModel = models.includes(defaultModel) ? defaultModel : models[0]
  else if (models.length > 0) out.defaultModel = models[0]
  if (provider.website) out.website = provider.website.trim()
  if (provider.loginUrl) out.loginUrl = provider.loginUrl.trim()
  if (provider.claimUrl) out.claimUrl = provider.claimUrl.trim()
  if (provider.notes?.trim()) out.notes = provider.notes.trim()
  if (provider.tags && provider.tags.length > 0)
    out.tags = [...new Set(provider.tags.map((t) => t.trim()).filter(Boolean))]
  if (provider.minAppVersion?.trim()) out.minAppVersion = provider.minAppVersion.trim()
  if (provider.limits) {
    const limits: FreeTokenLimits = {}
    for (const key of ['rpm', 'rpd', 'tpm', 'tpd'] as const) {
      const value = provider.limits[key]
      if (typeof value === 'number' && Number.isFinite(value) && value >= 0) limits[key] = value
    }
    if (Object.keys(limits).length > 0) out.limits = limits
  }
  return out
}

function sortProviders(providers: FreeTokenProvider[]): FreeTokenProvider[] {
  return [...providers].sort((a, b) => a.sortOrder - b.sortOrder || a.id.localeCompare(b.id))
}

export function normalizeStoredCatalog(raw: FreeTokenCatalogDoc | null): FreeTokenCatalog {
  const base = defaultFreeTokenCatalog()
  if (!raw) return base
  const updatedAt =
    raw.updatedAt instanceof Date
      ? raw.updatedAt.toISOString()
      : typeof raw.updatedAt === 'string' && raw.updatedAt.trim()
        ? raw.updatedAt.trim()
        : base.updatedAt
  let providers = base.providers
  if (Array.isArray(raw.providers)) {
    const parsed: FreeTokenProvider[] = []
    for (const item of raw.providers) {
      const result = providerInputSchema.safeParse(item)
      if (result.success) parsed.push(cleanProvider(result.data as FreeTokenProvider))
    }
    providers = sortProviders(parsed)
  }
  return {
    updatedAt,
    ...(typeof raw.updatedBy === 'string' && raw.updatedBy ? { updatedBy: raw.updatedBy } : {}),
    version: typeof raw.version === 'number' && Number.isFinite(raw.version) ? raw.version : 0,
    title: typeof raw.title === 'string' && raw.title.trim() ? raw.title.trim() : base.title,
    intro: typeof raw.intro === 'string' ? raw.intro : base.intro,
    announcement: typeof raw.announcement === 'string' ? raw.announcement : base.announcement,
    providers,
  }
}

export async function getFreeTokenCatalog(
  db: Database,
  options: { fresh?: boolean } = {},
): Promise<FreeTokenCatalog> {
  const now = Date.now()
  if (!options.fresh) {
    const hit = cache.get(db)
    if (hit && hit.expiresAt > now) return hit.catalog
  }
  const raw = await db.get<FreeTokenCatalogDoc>(COLLECTIONS.settings, FREE_TOKEN_CATALOG_ID)
  const catalog = normalizeStoredCatalog(raw)
  cache.set(db, { catalog, expiresAt: now + CACHE_TTL_MS })
  return catalog
}

export function invalidateFreeTokenCatalogCache(db: Database): void {
  cache.delete(db)
}

export async function saveFreeTokenCatalog(
  db: Database,
  input: FreeTokenCatalogInput,
  updatedBy: string,
): Promise<FreeTokenCatalog> {
  const now = new Date()
  const catalog: FreeTokenCatalog = {
    updatedAt: now.toISOString(),
    ...(updatedBy ? { updatedBy } : {}),
    version: now.getTime(),
    title: input.title.trim(),
    intro: input.intro.trim(),
    announcement: input.announcement.trim(),
    providers: sortProviders(input.providers.map((p) => cleanProvider(p as FreeTokenProvider))),
  }
  if (catalog.providers.length === 0)
    throw Errors.badRequest('invalid_request', '至少保留一个提供方')
  const doc = {
    _id: FREE_TOKEN_CATALOG_ID,
    updatedAt: now,
    ...(updatedBy ? { updatedBy } : {}),
    version: catalog.version,
    title: catalog.title,
    intro: catalog.intro,
    announcement: catalog.announcement,
    providers: catalog.providers,
  }
  await db.upsert(COLLECTIONS.settings, doc)
  cache.set(db, { catalog, expiresAt: Date.now() + CACHE_TTL_MS })
  return catalog
}

export type PublicFreeTokenCatalog = Omit<FreeTokenCatalog, 'updatedBy'>

/** 公开接口只下发启用、且（给了 appVersion 时）兼容当前客户端的条目，不带任何管理字段。 */
export function toPublicCatalog(
  catalog: FreeTokenCatalog,
  options: { appVersion?: string } = {},
): PublicFreeTokenCatalog {
  const appVersion = options.appVersion?.trim() || undefined
  const providers = catalog.providers.filter((provider) => {
    if (!provider.enabled) return false
    if (!appVersion || !provider.minAppVersion) return true
    const cmp = compareVersions(appVersion, provider.minAppVersion)
    return cmp !== null && cmp >= 0
  })
  return {
    updatedAt: catalog.updatedAt,
    version: catalog.version,
    title: catalog.title,
    intro: catalog.intro,
    announcement: catalog.announcement,
    providers,
  }
}
