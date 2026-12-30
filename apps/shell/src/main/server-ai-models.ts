import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { app, ipcMain, webContents } from 'electron'
import {
  activeProvider,
  defaultAiSettings,
  removeCustomEndpoint,
  resolveAiSettings,
  sanitizeAiSettings,
  upsertCustomEndpoint,
  type AiCustomProtocol,
  type AiSettings,
} from '@easyoffice/ai-provider'
import {
  SERVER_AI_CHANNELS,
  type ServerAiModelEntry,
  type ServerAiModelsSnapshot,
  type ServerBillingSummary,
  type WechatRechargeOrderResult,
  type WechatRechargeStatusResult,
} from '../shared/server-ai-api'
import { currentServiceAuthToken } from './service-heartbeat'
import { updateServiceBaseUrl } from './update-policy'

const REQUEST_TIMEOUT_MS = 15_000
const CACHE_TTL_MS = 60_000
const SERVER_ENDPOINT_PREFIX = 'eo-server-'

let cache: ServerAiModelsSnapshot = {
  online: false,
  llmModels: [],
  imageModels: [],
  balanceMicros: 0,
  wechatPayEnabled: false,
  fetchedAt: 0,
}

export function getCachedServerAiModels(): ServerAiModelsSnapshot {
  return cache
}

function apiUrl(path: string): string | null {
  const base = updateServiceBaseUrl()
  if (!base) return null
  return `${base.replace(/\/+$/, '')}${path}`
}

function settingsPath(): string {
  return join(app.getPath('userData'), 'ai-settings.json')
}

function readSettings(): { settings: AiSettings; raw: unknown } {
  const path = settingsPath()
  let raw: unknown = null
  if (existsSync(path)) {
    try {
      raw = JSON.parse(readFileSync(path, 'utf8'))
    } catch {
      raw = null
    }
  }
  return { settings: resolveAiSettings(raw, defaultAiSettings()), raw }
}

function writeSettings(settings: AiSettings): void {
  const sanitized = sanitizeAiSettings(settings)
  if (!sanitized) return
  const path = settingsPath()
  mkdirSync(dirname(path), { recursive: true })
  const tmp = `${path}.tmp-${process.pid}`
  writeFileSync(tmp, JSON.stringify(sanitized, null, 2), { encoding: 'utf8', mode: 0o600 })
  renameSync(tmp, path)
}

function broadcastAiSettingsChanged(): void {
  for (const wc of webContents.getAllWebContents()) {
    if (!wc.isDestroyed()) wc.send('ai:settings-changed')
  }
}

/** Replace the server-managed custom endpoints and server image config inside ai-settings.json. */
function syncServerModelsIntoSettings(
  snapshot: ServerAiModelsSnapshot,
  token: string | null,
): void {
  const base = updateServiceBaseUrl()
  const { settings: initial, raw } = readSettings()
  // Nothing on disk and nothing to publish: avoid creating a settings file on first launch.
  if (
    !raw &&
    (!snapshot.online ||
      !token ||
      (snapshot.llmModels.length === 0 && snapshot.imageModels.length === 0))
  ) {
    return
  }
  let settings = initial
  const before = JSON.stringify({
    endpoints: (settings.customEndpoints ?? []).map((ep) => ({
      id: ep.id,
      name: ep.name,
      baseUrl: ep.baseUrl,
      apiKey: ep.apiKey,
      model: ep.model,
      models: ep.models,
      api: ep.api,
      modelProfiles: ep.modelProfiles,
    })),
    serverMedia: settings.media?.providers?.server,
    provider: settings.provider,
  })
  for (const ep of [...(settings.customEndpoints ?? [])]) {
    if (ep.id.startsWith(SERVER_ENDPOINT_PREFIX)) settings = removeCustomEndpoint(settings, ep.id)
  }
  if (settings.provider === 'custom' && !(settings.customEndpoints ?? []).length) {
    settings = { ...settings, provider: activeProvider(settings) }
  }
  if (snapshot.online && token && base) {
    for (const model of snapshot.llmModels) {
      if (!model.protocol) continue
      const protocol: AiCustomProtocol =
        model.protocol === 'anthropic' ||
        model.protocol === 'gemini' ||
        model.protocol === 'openai-responses'
          ? model.protocol
          : 'openai-compatible'
      settings = upsertCustomEndpoint(settings, {
        id: `${SERVER_ENDPOINT_PREFIX}${model.id}`,
        name: `EasyOffice 服务器 · ${model.displayName}`,
        baseUrl: `${base.replace(/\/+$/, '')}/v1/server-models/${model.id}`,
        apiKey: token,
        model: model.displayName,
        api: protocol,
        models: [model.displayName],
        modelProfiles: [{ id: model.displayName, name: model.displayName }],
      })
    }
    if (snapshot.imageModels.length > 0) {
      const media = settings.media ?? defaultAiSettings().media!
      const existing = media.providers.server
      const names = snapshot.imageModels.map((model) => model.displayName)
      const selected =
        existing?.imageModel && names.includes(existing.imageModel)
          ? existing.imageModel
          : names[0]!
      settings = {
        ...settings,
        media: {
          ...media,
          providers: {
            ...media.providers,
            server: {
              apiKey: token,
              baseUrl: base.replace(/\/+$/, ''),
              imageModel: selected,
              analysisModel: '',
            },
          },
        },
      }
    }
  } else if (settings.media?.providers?.server) {
    const media = settings.media
    settings = {
      ...settings,
      media: {
        ...media,
        providers: {
          ...media.providers,
          server: { apiKey: '', baseUrl: '', imageModel: '', analysisModel: '' },
        },
        ...(media.imageProvider === 'server' ? { imageProvider: 'openai' as const } : {}),
      },
    }
  }
  const after = JSON.stringify({
    endpoints: (settings.customEndpoints ?? []).map((ep) => ({
      id: ep.id,
      name: ep.name,
      baseUrl: ep.baseUrl,
      apiKey: ep.apiKey,
      model: ep.model,
      models: ep.models,
      api: ep.api,
      modelProfiles: ep.modelProfiles,
    })),
    serverMedia: settings.media?.providers?.server,
    provider: settings.provider,
  })
  if (before === after) return
  writeSettings(settings)
  broadcastAiSettingsChanged()
}

type ServerModelsPayload = {
  online?: unknown
  llmModels?: unknown
  imageModels?: unknown
  balanceMicros?: unknown
  wechatPayEnabled?: unknown
}

export async function refreshServerAiModels(
  options: { force?: boolean } = {},
): Promise<ServerAiModelsSnapshot> {
  const token = currentServiceAuthToken()
  if (
    !options.force &&
    token &&
    cache.fetchedAt > 0 &&
    Date.now() - cache.fetchedAt < CACHE_TTL_MS
  ) {
    return cache
  }
  const url = apiUrl('/api/ai/models')
  const previousImageModels = JSON.stringify(cache.imageModels)
  if (!token || !url) {
    cache = {
      online: false,
      llmModels: [],
      imageModels: [],
      balanceMicros: 0,
      wechatPayEnabled: false,
      fetchedAt: Date.now(),
    }
    syncServerModelsIntoSettings(cache, null)
    if (previousImageModels !== JSON.stringify(cache.imageModels)) broadcastAiSettingsChanged()
    return cache
  }
  try {
    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })
    if (res.status === 401) {
      cache = {
        online: false,
        llmModels: [],
        imageModels: [],
        balanceMicros: 0,
        wechatPayEnabled: false,
        fetchedAt: Date.now(),
        error: '登录已失效',
      }
      syncServerModelsIntoSettings(cache, null)
      if (previousImageModels !== JSON.stringify(cache.imageModels)) broadcastAiSettingsChanged()
      return cache
    }
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const data = (await res.json()) as ServerModelsPayload
    const llmModels = Array.isArray(data.llmModels)
      ? (data.llmModels as unknown[]).flatMap((item) => {
          if (!item || typeof item !== 'object') return []
          const record = item as Record<string, unknown>
          if (typeof record.id !== 'string' || typeof record.displayName !== 'string') return []
          const protocol = (
            record.protocol === 'anthropic' ||
            record.protocol === 'gemini' ||
            record.protocol === 'openai-responses'
              ? record.protocol
              : 'openai-compatible'
          ) as ServerAiModelEntry['protocol']
          return [{ id: record.id, displayName: record.displayName, protocol }]
        })
      : []
    const imageModels = Array.isArray(data.imageModels)
      ? (data.imageModels as unknown[]).flatMap((item) => {
          if (!item || typeof item !== 'object') return []
          const record = item as Record<string, unknown>
          if (typeof record.id !== 'string' || typeof record.displayName !== 'string') return []
          return [{ id: record.id, displayName: record.displayName }]
        })
      : []
    cache = {
      online: data.online === true,
      llmModels,
      imageModels,
      balanceMicros: Number(data.balanceMicros ?? 0) || 0,
      wechatPayEnabled: data.wechatPayEnabled === true,
      fetchedAt: Date.now(),
    }
    syncServerModelsIntoSettings(cache, token)
    if (previousImageModels !== JSON.stringify(cache.imageModels)) broadcastAiSettingsChanged()
  } catch (err) {
    cache = {
      ...cache,
      fetchedAt: Date.now(),
      error: String((err as Error)?.message ?? err),
    }
  }
  return cache
}

async function authedJson<T>(
  path: string,
  init: RequestInit = {},
): Promise<{ ok: boolean; status: number; data?: T; message?: string }> {
  const token = currentServiceAuthToken()
  const url = apiUrl(path)
  if (!token || !url) return { ok: false, status: 0, message: '请先登录 EasyOffice 账号' }
  try {
    const res = await fetch(url, {
      ...init,
      headers: {
        ...(init.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        Authorization: `Bearer ${token}`,
        ...(init.headers ?? {}),
      },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })
    let body: Record<string, unknown> = {}
    try {
      body = (await res.json()) as Record<string, unknown>
    } catch {
      // ignore
    }
    if (!res.ok) {
      const error = body.error as { message?: unknown } | undefined
      return {
        ok: false,
        status: res.status,
        message:
          typeof error?.message === 'string' && error.message
            ? error.message
            : `请求失败（HTTP ${res.status}）`,
      }
    }
    return { ok: true, status: res.status, data: body as T }
  } catch (err) {
    return { ok: false, status: 0, message: `请求失败：${String((err as Error)?.message ?? err)}` }
  }
}

export async function getServerBilling(): Promise<ServerBillingSummary> {
  const result = await authedJson<ServerBillingSummary>('/api/me/billing')
  if (!result.ok || !result.data) {
    return {
      online: cache.online,
      wechatPayEnabled: cache.wechatPayEnabled,
      balanceMicros: cache.balanceMicros,
      ledger: [],
      calls: [],
    }
  }
  return result.data
}

export async function createWechatRecharge(
  amountYuanInput: unknown,
): Promise<WechatRechargeOrderResult> {
  const amountYuan = Number(amountYuanInput)
  if (!Number.isFinite(amountYuan) || amountYuan < 0.01) {
    return { ok: false, message: '请输入正确的充值金额（至少 0.01 元）' }
  }
  const result = await authedJson<{
    orderId?: string
    codeUrl?: string
    amountFen?: number
    expiresAt?: string
  }>('/api/pay/wechat/order', { method: 'POST', body: JSON.stringify({ amountYuan }) })
  if (!result.ok || !result.data?.orderId || !result.data.codeUrl) {
    return { ok: false, message: result.message ?? '创建充值订单失败' }
  }
  return {
    ok: true,
    message: '请使用微信扫码支付',
    orderId: result.data.orderId,
    codeUrl: result.data.codeUrl,
    amountFen: result.data.amountFen,
    expiresAt: result.data.expiresAt,
  }
}

export async function getWechatRechargeStatus(
  orderIdInput: unknown,
): Promise<WechatRechargeStatusResult> {
  const orderId = typeof orderIdInput === 'string' ? orderIdInput.trim() : ''
  if (!orderId) return { ok: false, message: '缺少订单号' }
  const result = await authedJson<{
    status?: WechatRechargeStatusResult['status']
    balanceMicros?: number
    paidAt?: string
    expiresAt?: string
  }>(`/api/pay/wechat/order/${encodeURIComponent(orderId)}`)
  if (!result.ok || !result.data) return { ok: false, message: result.message ?? '查询订单失败' }
  const status = result.data.status
  if (status === 'paid') {
    cache = { ...cache, balanceMicros: result.data.balanceMicros ?? cache.balanceMicros }
    return {
      ok: true,
      message: '充值成功',
      ...(status ? { status } : {}),
      ...(result.data.balanceMicros !== undefined
        ? { balanceMicros: result.data.balanceMicros }
        : {}),
      ...(result.data.paidAt ? { paidAt: result.data.paidAt } : {}),
      ...(result.data.expiresAt ? { expiresAt: result.data.expiresAt } : {}),
    }
  }
  return {
    ok: true,
    message: status === 'closed' ? '订单已关闭' : status === 'failed' ? '支付失败' : '等待支付',
    ...(status ? { status } : {}),
    ...(result.data.balanceMicros !== undefined
      ? { balanceMicros: result.data.balanceMicros }
      : {}),
    ...(result.data.expiresAt ? { expiresAt: result.data.expiresAt } : {}),
  }
}

export function initServerAiModels(): void {
  ipcMain.handle(SERVER_AI_CHANNELS.get, () => getCachedServerAiModels())
  ipcMain.handle(SERVER_AI_CHANNELS.status, async () => refreshServerAiModels({ force: true }))
  ipcMain.handle(SERVER_AI_CHANNELS.billing, () => getServerBilling())
  ipcMain.handle(SERVER_AI_CHANNELS.createRecharge, (_event, amountYuan: unknown) =>
    createWechatRecharge(amountYuan),
  )
  ipcMain.handle(SERVER_AI_CHANNELS.rechargeStatus, (_event, orderId: unknown) =>
    getWechatRechargeStatus(orderId),
  )
  // Models/balance are fetched on login and on demand (account page, model picker, manual refresh).
}
