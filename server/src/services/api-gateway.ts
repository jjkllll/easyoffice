import { Buffer } from 'node:buffer'
import type { Context } from 'hono'
import type { AppConfig } from '../config.js'
import { COLLECTIONS, type Database } from '../db.js'
import { Errors } from '../lib/errors.js'
import { randomId } from '../lib/crypto.js'
import { authenticateToken } from '../middleware/auth.js'
import type { SessionDoc, UserDoc } from '../types.js'
import {
  catalogEntry,
  computeLlmCostMicros,
  effectiveModelProtocol,
  imageHeaderValue,
  isPeakTime,
  llmModelApiKey,
  providerApiKey,
  providerApiKeyEnvName,
  publicApiModels,
  resolveImageModel,
  resolveLlmModel,
  type ApiImageModel,
  type ApiImageResultFormat,
  type ApiLlmModel,
  type ApiModelsConfig,
  type LlmPricing,
  type TokenUsage,
} from './api-models.js'
import {
  getBalanceMicros,
  releaseReservationInTx,
  reserveBalanceInTx,
  settleReservedBalanceInTx,
  type ModelCallDoc,
} from './billing.js'

const MAX_BODY_BYTES = 8 * 1024 * 1024
const UPSTREAM_TIMEOUT_MS = 300_000
const DEFAULT_MAX_OUTPUT = 8192
const MAX_MAX_OUTPUT = 65536
const MAX_IMAGES = 10

export type GatewayAuth = { user: UserDoc; session: SessionDoc; sessionId: string }

export function gatewayToken(c: Context): string | null {
  const bearer = /^Bearer\s+(.+)$/i.exec((c.req.header('authorization') ?? '').trim())
  if (bearer?.[1]) return bearer[1].trim()
  const apiKey = c.req.header('x-api-key')?.trim()
  if (apiKey) return apiKey
  const googleKey = c.req.header('x-goog-api-key')?.trim()
  if (googleKey) return googleKey
  return null
}

export async function authenticateGateway(
  c: Context,
  db: Database,
  config: AppConfig,
): Promise<GatewayAuth> {
  const token = gatewayToken(c)
  if (!token) throw Errors.unauthorized('请先登录 EasyOffice 账号')
  const auth = await authenticateToken(db, config, token)
  if (!auth) throw Errors.unauthorized('登录已失效，请重新登录')
  return { user: auth.user, session: auth.session, sessionId: auth.sessionId }
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

function parseMaxOutputTokens(body: Record<string, unknown>): number {
  const candidates = [
    body.max_tokens,
    body.max_completion_tokens,
    body.max_output_tokens,
    body.maxOutputTokens,
    (body.generationConfig as Record<string, unknown> | undefined)?.maxOutputTokens,
  ]
  for (const value of candidates) {
    if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
      return Math.min(MAX_MAX_OUTPUT, Math.max(1, Math.floor(value)))
    }
  }
  return DEFAULT_MAX_OUTPUT
}

function estimateTokens(text: string): number {
  if (!text) return 0
  return Math.max(1, Math.ceil(Buffer.byteLength(text, 'utf8') / 4))
}

function messageText(value: unknown): string {
  if (typeof value === 'string') return value
  if (Array.isArray(value)) {
    return value
      .map((part) => {
        if (typeof part === 'string') return part
        if (!part || typeof part !== 'object') return ''
        const record = part as Record<string, unknown>
        if (typeof record.text === 'string') return record.text
        if (typeof record.content === 'string') return record.content
        return ''
      })
      .join('\n')
  }
  return ''
}

function estimateRequestText(body: Record<string, unknown>): string {
  const parts: string[] = []
  if (Array.isArray(body.messages)) {
    for (const message of body.messages) {
      if (message && typeof message === 'object') {
        const record = message as Record<string, unknown>
        parts.push(messageText(record.content))
        if (Array.isArray(record.tool_calls)) {
          for (const call of record.tool_calls) {
            if (call && typeof call === 'object') {
              const fn = (call as { function?: { arguments?: string } }).function
              parts.push(fn?.arguments ?? '')
            }
          }
        }
      }
    }
  }
  if (typeof body.instructions === 'string') parts.push(body.instructions)
  if (typeof body.input === 'string') {
    parts.push(body.input)
  } else if (Array.isArray(body.input)) {
    for (const item of body.input) {
      if (typeof item === 'string') {
        parts.push(item)
      } else if (item && typeof item === 'object') {
        const record = item as Record<string, unknown>
        parts.push(messageText(record.content))
        if (typeof record.text === 'string') parts.push(record.text)
        if (typeof record.arguments === 'string') parts.push(record.arguments)
      }
    }
  }
  if (Array.isArray(body.contents)) {
    for (const item of body.contents) {
      if (item && typeof item === 'object') {
        parts.push(messageText((item as Record<string, unknown>).parts))
      }
    }
  }
  if (Array.isArray(body.system)) {
    for (const item of body.system) {
      if (item && typeof item === 'object')
        parts.push(messageText((item as Record<string, unknown>).text))
      else parts.push(messageText(item))
    }
  } else if (typeof body.system === 'string') {
    parts.push(body.system)
  }
  if (typeof body.systemInstruction === 'object' && body.systemInstruction) {
    parts.push(messageText((body.systemInstruction as Record<string, unknown>).parts))
  }
  if (body.tools) parts.push(JSON.stringify(body.tools))
  return parts.join('\n')
}

type UsageAcc = {
  inputTokens: number
  outputTokens: number
  cacheHitTokens: number
  cacheMissTokens?: number
  hasUsage: boolean
  responseText: string
}

function createUsageAcc(): UsageAcc {
  return { inputTokens: 0, outputTokens: 0, cacheHitTokens: 0, hasUsage: false, responseText: '' }
}

function applyOpenAiUsage(acc: UsageAcc, usage: Record<string, unknown> | undefined): void {
  if (!usage) return
  const prompt = Number(usage.prompt_tokens ?? 0)
  const completion = Number(usage.completion_tokens ?? 0)
  if (!Number.isFinite(prompt) && !Number.isFinite(completion)) return
  const input = Number.isFinite(prompt) ? Math.max(0, prompt) : 0
  const output = Number.isFinite(completion) ? Math.max(0, completion) : 0
  const details = usage.prompt_tokens_details as { cached_tokens?: unknown } | undefined
  const cacheHitRaw = usage.prompt_cache_hit_tokens ?? details?.cached_tokens
  const cacheHit = Number(cacheHitRaw ?? 0)
  const cacheMissRaw = usage.prompt_cache_miss_tokens
  const cacheMiss =
    Number.isFinite(Number(cacheMissRaw)) && cacheMissRaw !== undefined
      ? Number(cacheMissRaw)
      : Math.max(0, input - (Number.isFinite(cacheHit) ? cacheHit : 0))
  acc.inputTokens = input
  acc.outputTokens = output
  acc.cacheHitTokens = Number.isFinite(cacheHit) && cacheHit > 0 ? cacheHit : 0
  acc.cacheMissTokens = cacheMiss
  acc.hasUsage = true
}

function applyOpenAiResponsesUsage(
  acc: UsageAcc,
  usage: Record<string, unknown> | undefined,
): void {
  if (!usage) return
  const inputRaw = usage.input_tokens ?? usage.prompt_tokens
  const outputRaw = usage.output_tokens ?? usage.completion_tokens
  const input = Number(inputRaw)
  const output = Number(outputRaw)
  if (inputRaw === undefined && outputRaw === undefined) return
  if (!Number.isFinite(input) && !Number.isFinite(output)) return
  const inputTokens = Number.isFinite(input) ? Math.max(0, input) : 0
  const outputTokens = Number.isFinite(output) ? Math.max(0, output) : 0
  const details = (usage.input_tokens_details ?? usage.prompt_tokens_details) as
    { cached_tokens?: unknown } | undefined
  const cached = Number(details?.cached_tokens ?? 0)
  const cacheHit = Number.isFinite(cached) && cached > 0 ? cached : 0
  acc.inputTokens = inputTokens
  acc.outputTokens = outputTokens
  acc.cacheHitTokens = cacheHit
  acc.cacheMissTokens = Math.max(0, inputTokens - cacheHit)
  acc.hasUsage = true
}

function applyAnthropicUsage(acc: UsageAcc, usage: Record<string, unknown> | undefined): void {
  if (!usage) return
  const input = Number(usage.input_tokens ?? 0)
  const output = Number(usage.output_tokens ?? 0)
  const cacheRead = Number(usage.cache_read_input_tokens ?? 0)
  const cacheWrite = Number(usage.cache_creation_input_tokens ?? 0)
  if (Number.isFinite(input) && input > 0) {
    acc.inputTokens = Math.max(
      acc.inputTokens,
      input +
        (Number.isFinite(cacheRead) ? cacheRead : 0) +
        (Number.isFinite(cacheWrite) ? cacheWrite : 0),
    )
    acc.cacheHitTokens = Number.isFinite(cacheRead) ? Math.max(0, cacheRead) : 0
    acc.cacheMissTokens =
      Math.max(0, input) + (Number.isFinite(cacheWrite) ? Math.max(0, cacheWrite) : 0)
    acc.hasUsage = true
  }
  if (Number.isFinite(output) && output > 0) {
    acc.outputTokens = Math.max(acc.outputTokens, output)
    acc.hasUsage = true
  }
}

function applyGeminiUsage(acc: UsageAcc, metadata: Record<string, unknown> | undefined): void {
  if (!metadata) return
  const prompt = Number(metadata.promptTokenCount ?? 0)
  const candidates = Number(metadata.candidatesTokenCount ?? 0)
  const thoughts = Number(metadata.thoughtsTokenCount ?? 0)
  const cached = Number(metadata.cachedContentTokenCount ?? 0)
  if (Number.isFinite(prompt)) acc.inputTokens = Math.max(0, prompt)
  if (Number.isFinite(candidates))
    acc.outputTokens = Math.max(0, candidates + (Number.isFinite(thoughts) ? thoughts : 0))
  if (Number.isFinite(cached) && cached > 0) acc.cacheHitTokens = cached
  if (Number.isFinite(prompt) || Number.isFinite(candidates)) acc.hasUsage = true
}

function finalUsage(
  acc: UsageAcc,
  protocol: string,
  requestBody: Record<string, unknown>,
): TokenUsage & { estimated: boolean } {
  if (acc.hasUsage) {
    if (
      (protocol === 'openai-compatible' || protocol === 'openai-responses') &&
      acc.cacheMissTokens === undefined
    ) {
      acc.cacheMissTokens = Math.max(0, acc.inputTokens - acc.cacheHitTokens)
    }
    return {
      inputTokens: acc.inputTokens,
      cacheHitTokens: acc.cacheHitTokens,
      cacheMissTokens: acc.cacheMissTokens,
      outputTokens: acc.outputTokens,
      estimated: false,
    }
  }
  const inputTokens = estimateTokens(estimateRequestText(requestBody))
  const outputTokens = acc.responseText ? estimateTokens(acc.responseText) : 1
  return {
    inputTokens,
    cacheHitTokens: 0,
    cacheMissTokens: inputTokens,
    outputTokens,
    estimated: true,
  }
}

function usageDict(usage: TokenUsage & { estimated: boolean }): Record<string, number | boolean> {
  return {
    inputTokens: usage.inputTokens ?? 0,
    cacheHitTokens: usage.cacheHitTokens ?? 0,
    cacheMissTokens: usage.cacheMissTokens ?? 0,
    outputTokens: usage.outputTokens ?? 0,
    estimated: usage.estimated,
  }
}

function upstreamHeaders(
  protocol: string,
  upstreamKey: string,
  incoming: Headers,
  providerId: string,
): Record<string, string> {
  const headers: Record<string, string> = {}
  const pass = ['content-type', 'accept', 'user-agent', 'anthropic-version', 'anthropic-beta']
  for (const name of pass) {
    const value = incoming.get(name)
    if (value) headers[name] = value
  }
  if (!headers['content-type']) headers['content-type'] = 'application/json'
  if (protocol === 'anthropic') {
    headers['x-api-key'] = upstreamKey
    if (!headers['anthropic-version']) headers['anthropic-version'] = '2023-06-01'
  } else if (protocol === 'gemini') {
    headers['x-goog-api-key'] = upstreamKey
  } else {
    headers.authorization = `Bearer ${upstreamKey}`
  }
  if (providerId === 'easyoffice') headers['x-agent-type'] = 'easyoffice'
  return headers
}

function buildUpstreamUrl(
  protocol: string,
  baseUrl: string,
  suffix: string,
  search: string,
  upstreamModel: string,
): string {
  let cleanSuffix = suffix.startsWith('/') ? suffix : `/${suffix}`
  const cleanBase = baseUrl.replace(/\/+$/, '')
  if (protocol === 'gemini') {
    cleanSuffix = cleanSuffix.replace(
      /\/models\/[^:]+(?=:(?:stream)?generateContent)/,
      `/models/${encodeURIComponent(upstreamModel)}`,
    )
  }
  return `${cleanBase}${cleanSuffix}${search}`
}

function rewriteRequestBody(
  protocol: string,
  upstreamModel: string,
  body: Record<string, unknown>,
  includeUsage: boolean,
): Record<string, unknown> {
  const next = { ...body }
  if (
    protocol === 'openai-compatible' ||
    protocol === 'openai-responses' ||
    protocol === 'anthropic'
  ) {
    next.model = upstreamModel
  }
  if (protocol === 'openai-compatible' && includeUsage && next.stream === true) {
    const existing = (next.stream_options as Record<string, unknown> | undefined) ?? {}
    next.stream_options = { ...existing, include_usage: true }
  }
  return next
}

async function finalizeLlmCall(
  db: Database,
  input: {
    user: UserDoc
    model: ApiLlmModel
    callId: string
    holdMicros: number
    pricing: LlmPricing
    pricingVersion?: number
    peak: boolean
    startedAt: Date
    protocol: string
    requestBody: Record<string, unknown>
    acc: UsageAcc
    status: 'ok' | 'error'
    error?: string
  },
): Promise<void> {
  const finishedAt = new Date()
  const ok = input.status === 'ok'
  const usage = finalUsage(input.acc, input.protocol, input.requestBody)
  const costMicros = ok ? computeLlmCostMicros(input.pricing, usage, input.peak) : 0
  try {
    await db.transaction(async (tx) => {
      let ledgerId: string | null = null
      let billingStatus: ModelCallDoc['billingStatus']
      if (ok) {
        const result = await settleReservedBalanceInTx(tx, {
          userId: input.user._id,
          callId: input.callId,
          holdMicros: input.holdMicros,
          costMicros,
          note: `模型调用 ${input.model.displayName}`,
        })
        ledgerId = result.ledgerId
        billingStatus = 'settled'
      } else {
        const result = await releaseReservationInTx(tx, {
          userId: input.user._id,
          callId: input.callId,
          holdMicros: input.holdMicros,
          note: `模型调用失败退款：${input.model.displayName}`,
        })
        ledgerId = result.ledgerId
        billingStatus = 'released'
      }
      await tx.update(COLLECTIONS.modelCalls, input.callId, {
        status: ok ? 'succeeded' : 'failed',
        billingStatus,
        finishedAt,
        durationMs: Math.max(0, finishedAt.getTime() - input.startedAt.getTime()),
        ...(ok
          ? {
              usage: usageDict(usage),
              usageSource: usage.estimated ? 'estimated' : 'upstream',
              estimated: usage.estimated,
              chargeMicros: costMicros,
              refundMicros: Math.max(0, input.holdMicros - costMicros),
              settleLedgerId: ledgerId ?? undefined,
            }
          : {
              chargeMicros: 0,
              refundMicros: input.holdMicros,
              releaseLedgerId: ledgerId ?? undefined,
              ...(input.error ? { error: input.error, errorCode: 'upstream_error' } : {}),
            }),
      })
    })
  } catch (err) {
    console.error('[api-gateway] 模型调用结算/记录失败', input.callId, err)
  }
}

function extractStreamDelta(protocol: string, payload: Record<string, unknown>): string {
  if (protocol === 'openai-compatible') {
    const choices = payload.choices
    if (!Array.isArray(choices)) return ''
    let out = ''
    for (const choice of choices) {
      if (!choice || typeof choice !== 'object') continue
      const delta = (choice as Record<string, unknown>).delta as Record<string, unknown> | undefined
      if (delta) {
        if (typeof delta.content === 'string') out += delta.content
        if (typeof delta.reasoning_content === 'string') out += delta.reasoning_content
      }
    }
    return out
  }
  if (protocol === 'openai-responses') {
    if (payload.type === 'response.output_text.delta' && typeof payload.delta === 'string') {
      return payload.delta
    }
    if (payload.type === 'response.reasoning_text.delta' && typeof payload.delta === 'string') {
      return payload.delta
    }
    return ''
  }
  if (protocol === 'anthropic') {
    const delta = payload.delta as Record<string, unknown> | undefined
    if (delta?.type === 'text_delta' && typeof delta.text === 'string') return delta.text
    return ''
  }
  if (protocol === 'gemini') {
    const candidates = payload.candidates
    if (!Array.isArray(candidates)) return ''
    let out = ''
    for (const candidate of candidates) {
      if (!candidate || typeof candidate !== 'object') continue
      const content = (candidate as Record<string, unknown>).content as
        Record<string, unknown> | undefined
      const parts = content?.parts
      if (Array.isArray(parts)) {
        for (const part of parts) {
          if (
            part &&
            typeof part === 'object' &&
            typeof (part as { text?: unknown }).text === 'string'
          ) {
            out += (part as { text: string }).text
          }
        }
      }
    }
    return out
  }
  return ''
}

function consumeSseEvents(buffer: string, protocol: string, acc: UsageAcc): { rest: string } {
  const events = buffer.split(/\r?\n\r?\n/)
  const rest = events.pop() ?? ''
  for (const event of events) {
    for (const line of event.split(/\r?\n/)) {
      if (!line.startsWith('data:')) continue
      const data = line.slice(5).trim()
      if (!data || data === '[DONE]') continue
      let payload: Record<string, unknown>
      try {
        const parsed = JSON.parse(data)
        if (!parsed || typeof parsed !== 'object') continue
        payload = parsed as Record<string, unknown>
      } catch {
        continue
      }
      acc.responseText += extractStreamDelta(protocol, payload)
      if (protocol === 'openai-compatible') {
        if (payload.usage && typeof payload.usage === 'object') {
          applyOpenAiUsage(acc, payload.usage as Record<string, unknown>)
        }
      } else if (protocol === 'anthropic') {
        const message = payload.message as Record<string, unknown> | undefined
        if (message?.usage && typeof message.usage === 'object') {
          applyAnthropicUsage(acc, message.usage as Record<string, unknown>)
        }
        if (payload.usage && typeof payload.usage === 'object') {
          applyAnthropicUsage(acc, payload.usage as Record<string, unknown>)
        }
      } else if (protocol === 'gemini') {
        if (payload.usageMetadata && typeof payload.usageMetadata === 'object') {
          applyGeminiUsage(acc, payload.usageMetadata as Record<string, unknown>)
        }
      } else if (protocol === 'openai-responses') {
        if (
          payload.type === 'response.completed' ||
          payload.type === 'response.incomplete' ||
          payload.type === 'response.failed'
        ) {
          const response = payload.response as Record<string, unknown> | undefined
          if (response?.usage && typeof response.usage === 'object') {
            applyOpenAiResponsesUsage(acc, response.usage as Record<string, unknown>)
          }
        }
      }
    }
  }
  return { rest }
}

function consumeJsonUsage(protocol: string, body: Record<string, unknown>, acc: UsageAcc): void {
  if (protocol === 'openai-compatible') {
    const choices = body.choices
    if (Array.isArray(choices)) {
      for (const choice of choices) {
        const message =
          choice && typeof choice === 'object'
            ? (choice as Record<string, unknown>).message
            : undefined
        if (message && typeof message === 'object') {
          acc.responseText += messageText((message as Record<string, unknown>).content)
          if (typeof (message as Record<string, unknown>).reasoning_content === 'string') {
            acc.responseText += (message as { reasoning_content: string }).reasoning_content
          }
        }
      }
    }
    if (body.usage && typeof body.usage === 'object')
      applyOpenAiUsage(acc, body.usage as Record<string, unknown>)
  } else if (protocol === 'anthropic') {
    if (Array.isArray(body.content)) {
      for (const part of body.content) {
        if (
          part &&
          typeof part === 'object' &&
          typeof (part as { text?: unknown }).text === 'string'
        ) {
          acc.responseText += (part as { text: string }).text
        }
      }
    }
    if (body.usage && typeof body.usage === 'object')
      applyAnthropicUsage(acc, body.usage as Record<string, unknown>)
  } else if (protocol === 'gemini') {
    const candidates = body.candidates
    if (Array.isArray(candidates)) {
      for (const candidate of candidates) {
        const content =
          candidate && typeof candidate === 'object'
            ? (candidate as Record<string, unknown>).content
            : undefined
        const parts = (content as Record<string, unknown> | undefined)?.parts
        if (Array.isArray(parts)) {
          for (const part of parts) {
            if (
              part &&
              typeof part === 'object' &&
              typeof (part as { text?: unknown }).text === 'string'
            ) {
              acc.responseText += (part as { text: string }).text
            }
          }
        }
      }
    }
    if (body.usageMetadata && typeof body.usageMetadata === 'object') {
      applyGeminiUsage(acc, body.usageMetadata as Record<string, unknown>)
    }
  } else if (protocol === 'openai-responses') {
    const output = body.output
    if (Array.isArray(output)) {
      for (const item of output) {
        if (!item || typeof item !== 'object') continue
        const content = (item as Record<string, unknown>).content
        if (Array.isArray(content)) {
          for (const part of content) {
            if (
              part &&
              typeof part === 'object' &&
              typeof (part as { text?: unknown }).text === 'string'
            ) {
              acc.responseText += (part as { text: string }).text
            }
          }
        }
      }
    }
    if (typeof body.output_text === 'string' && !acc.responseText)
      acc.responseText = body.output_text
    if (body.usage && typeof body.usage === 'object') {
      applyOpenAiResponsesUsage(acc, body.usage as Record<string, unknown>)
    }
  }
}

export async function proxyLlmRequest(
  c: Context,
  db: Database,
  config: AppConfig,
  modelsConfig: ApiModelsConfig,
  auth: GatewayAuth,
  modelId: string,
): Promise<Response> {
  if (!modelsConfig.online) {
    return json({ error: { code: 'api_models_offline', message: '服务器模型功能尚未上线' } }, 403)
  }
  const model = resolveLlmModel(modelsConfig, modelId)
  if (!model)
    return json({ error: { code: 'model_not_found', message: '模型不存在或未启用' } }, 404)
  const entry = catalogEntry(model.provider)
  if (!entry)
    return json({ error: { code: 'provider_not_found', message: '上游提供方未配置' } }, 500)
  if (model.provider === 'codex') {
    return json(
      {
        error: {
          code: 'provider_runtime_not_configured',
          message:
            'Codex CLI 为登录态通道：需在服务器安装并登录 Codex CLI 后才能使用（当前服务器未配置运行环境）',
        },
      },
      502,
    )
  }
  const protocol = effectiveModelProtocol(model)
  const upstreamKey = llmModelApiKey(config, modelsConfig, model)
  if (!upstreamKey) {
    return json(
      {
        error: {
          code: 'provider_not_configured',
          message: `提供方「${entry.label}」尚未配置 API Key（请在后台对应 LLM 模型填写 API Key，或在服务器 .env 设置 ${providerApiKeyEnvName(model.provider)}）`,
        },
      },
      502,
    )
  }
  const easyofficeBase =
    protocol === 'anthropic'
      ? 'https://easyoffice.top/api/anthropic'
      : 'https://easyoffice.top/api/llm_proxy/v1'
  const upstreamBase = (
    model.provider === 'easyoffice'
      ? model.baseUrl || easyofficeBase
      : model.baseUrl || entry.baseUrl || ''
  ).replace(/\/+$/, '')
  if (!upstreamBase)
    return json({ error: { code: 'provider_not_configured', message: '上游地址未配置' } }, 502)

  const rawBody = await c.req.text()
  if (Buffer.byteLength(rawBody, 'utf8') > MAX_BODY_BYTES) {
    return json({ error: { code: 'payload_too_large', message: '请求体过大' } }, 413)
  }
  let body: Record<string, unknown>
  try {
    const parsed = JSON.parse(rawBody)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
      throw new Error('not object')
    body = parsed as Record<string, unknown>
  } catch {
    return json({ error: { code: 'invalid_request', message: '请求体不是有效的 JSON 对象' } }, 400)
  }

  const url = new URL(c.req.url)
  const modelSegment = `/v1/server-models/${encodeURIComponent(c.req.param('modelId') ?? '')}`
  const rawPath = url.pathname
  const suffix = rawPath.startsWith(modelSegment) ? rawPath.slice(modelSegment.length) : rawPath
  const streaming =
    body.stream === true ||
    suffix.includes(':streamGenerateContent') ||
    (c.req.header('accept') ?? '').includes('text/event-stream')
  const startedAt = new Date()
  const peak = isPeakTime(modelsConfig.pricingSchedule, startedAt)
  const estimatedInput = estimateTokens(estimateRequestText(body))
  const maxOutput = parseMaxOutputTokens(body)
  const holdMicros = computeLlmCostMicros(
    model.pricing,
    {
      inputTokens: estimatedInput,
      cacheHitTokens: 0,
      cacheMissTokens: estimatedInput,
      outputTokens: maxOutput,
    },
    peak,
  )
  const callId = randomId('call')
  const holdExpiresAt = new Date(startedAt.getTime() + UPSTREAM_TIMEOUT_MS + 5 * 60_000)
  try {
    await db.transaction(async (tx) => {
      await reserveBalanceInTx(tx, {
        userId: auth.user._id,
        amountMicros: holdMicros,
        callId,
        note: `模型调用预扣 ${model.displayName}`,
      })
      const task: ModelCallDoc = {
        _id: callId,
        userId: auth.user._id,
        accountId: auth.user._id,
        kind: 'llm',
        modelId: model.id,
        displayName: model.displayName,
        provider: model.provider,
        upstreamModel: model.upstreamModel,
        protocol,
        source: 'server_gateway',
        status: 'running',
        billingStatus: 'held',
        ts: startedAt,
        startedAt,
        holdMicros,
        pricingVersion: modelsConfig.pricingVersion,
        pricingSnapshot: model.pricing,
        tier: peak ? 'peak' : 'offPeak',
        holdExpiresAt,
        currency: 'CNY',
      }
      await tx.insert(COLLECTIONS.modelCalls, task)
    })
  } catch (err) {
    const apiError = err as { status?: number; code?: string; message?: string }
    if (apiError.status === 400 && apiError.code === 'insufficient_balance') {
      return json({ error: { code: 'insufficient_balance', message: apiError.message } }, 402)
    }
    return json({ error: { code: 'billing_error', message: apiError.message ?? '扣费失败' } }, 500)
  }

  const attempt = async (includeUsage: boolean): Promise<Response> => {
    const rewritten = rewriteRequestBody(protocol, model.upstreamModel, body, includeUsage)
    const upstreamUrl = buildUpstreamUrl(
      protocol,
      upstreamBase,
      suffix,
      url.search,
      model.upstreamModel,
    )
    const headers = upstreamHeaders(protocol, upstreamKey, c.req.raw.headers, model.provider)
    return fetch(upstreamUrl, {
      method: c.req.method,
      headers,
      body: JSON.stringify(rewritten),
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
    })
  }

  let upstreamResponse: Response
  try {
    upstreamResponse = await attempt(protocol === 'openai-compatible' && streaming)
    if (
      !upstreamResponse.ok &&
      upstreamResponse.status === 400 &&
      protocol === 'openai-compatible' &&
      streaming &&
      /stream_options/i.test(
        await upstreamResponse
          .clone()
          .text()
          .catch(() => ''),
      )
    ) {
      upstreamResponse = await attempt(false)
    }
  } catch (err) {
    const message = `上游请求失败：${err instanceof Error ? err.message : String(err)}`
    await finalizeLlmCall(db, {
      user: auth.user,
      model,
      callId,
      holdMicros,
      pricing: model.pricing,
      peak,
      startedAt,
      protocol,
      requestBody: body,
      acc: createUsageAcc(),
      status: 'error',
      error: message,
    })
    return json({ error: { code: 'upstream_error', message } }, 502)
  }

  if (!upstreamResponse.ok) {
    const errorText = await upstreamResponse.text().catch(() => '')
    const message = `上游返回错误（HTTP ${upstreamResponse.status}）${errorText ? `：${errorText.slice(0, 300)}` : ''}`
    await finalizeLlmCall(db, {
      user: auth.user,
      model,
      callId,
      holdMicros,
      pricing: model.pricing,
      peak,
      startedAt,
      protocol,
      requestBody: body,
      acc: createUsageAcc(),
      status: 'error',
      error: message,
    })
    return new Response(errorText, {
      status: upstreamResponse.status,
      headers: {
        'content-type': upstreamResponse.headers.get('content-type') ?? 'application/json',
      },
    })
  }

  if (streaming) {
    const acc = createUsageAcc()
    let finalized = false
    const finalize = async (status: 'ok' | 'error', error?: string) => {
      if (finalized) return
      finalized = true
      await finalizeLlmCall(db, {
        user: auth.user,
        model,
        callId,
        holdMicros,
        pricing: model.pricing,
        peak,
        startedAt,
        protocol,
        requestBody: body,
        acc,
        status,
        ...(error ? { error } : {}),
      })
    }
    const source = upstreamResponse.body
    if (!source) {
      await finalize('ok')
      return new Response(null, { status: upstreamResponse.status })
    }
    const reader = source.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    const stream = new ReadableStream<Uint8Array>({
      async pull(controller) {
        try {
          const { done, value } = await reader.read()
          if (done) {
            if (buffer) {
              buffer += '\n\n'
              consumeSseEvents(buffer, protocol, acc)
              buffer = ''
            }
            await finalize('ok')
            controller.close()
            return
          }
          if (value) {
            buffer += decoder.decode(value, { stream: true })
            const result = consumeSseEvents(buffer, protocol, acc)
            buffer = result.rest
            controller.enqueue(value)
          }
        } catch (err) {
          await finalize('error', err instanceof Error ? err.message : String(err))
          controller.error(err)
        }
      },
      async cancel() {
        try {
          await reader.cancel()
        } catch {
          // ignore
        }
        await finalize('ok')
      },
    })
    const headers = new Headers()
    const contentType = upstreamResponse.headers.get('content-type')
    if (contentType) headers.set('content-type', contentType)
    headers.set('cache-control', 'no-cache')
    return new Response(stream, { status: upstreamResponse.status, headers })
  }

  const text = await upstreamResponse.text()
  const acc = createUsageAcc()
  try {
    const parsed = JSON.parse(text) as Record<string, unknown>
    consumeJsonUsage(protocol, parsed, acc)
  } catch {
    // Non-JSON response: record estimated usage rather than fail the user's request
    acc.responseText += text
  }
  await finalizeLlmCall(db, {
    user: auth.user,
    model,
    callId,
    holdMicros,
    pricing: model.pricing,
    peak,
    startedAt,
    protocol,
    requestBody: body,
    acc,
    status: 'ok',
  })
  return new Response(text, {
    status: upstreamResponse.status,
    headers: { 'content-type': upstreamResponse.headers.get('content-type') ?? 'application/json' },
  })
}

function renderTemplateValue(value: string): string {
  return JSON.stringify(value).slice(1, -1)
}

function renderPlaceholders(template: string, values: Record<string, string>): string {
  let out = template
  const numerics = new Set(['count', 'n'])
  for (const [key, value] of Object.entries(values)) {
    const escaped = renderTemplateValue(value)
    out = out.replaceAll(`"{{${key}}}"`, numerics.has(key) ? value : `"${escaped}"`)
    out = out.replaceAll(`{{${key}}}`, numerics.has(key) ? value : escaped)
  }
  return out
}

export function renderImageBodyTemplate(
  model: { id: string; displayName: string; bodyTemplate: string },
  params: {
    prompt: string
    size?: string
    count: number
    aspectRatio?: string
    referenceImage?: string
    referenceUrls?: string[]
    webhookUrl?: string
    callId?: string
  },
): Record<string, unknown> {
  const size = params.size ?? ''
  const [width = '', height = ''] = size.split(/[x*]/)
  const refUrls = params.referenceUrls ?? []
  const firstImage = params.referenceImage || refUrls[0] || ''
  const values: Record<string, string> = {
    prompt: params.prompt,
    PROMPT: params.prompt,
    displayName: model.displayName,
    DISPLAY_NAME: model.displayName,
    model: model.id,
    size,
    SIZE: size,
    resolution: size,
    RESOLUTION: size,
    aspectRatio: params.aspectRatio ?? '',
    RATIO: params.aspectRatio ?? '',
    ratio: params.aspectRatio ?? '1:1',
    ratio_num: params.aspectRatio ?? '1:1',
    RATIO_NUM: params.aspectRatio ?? '1:1',
    aspect_ratio: params.aspectRatio ?? '',
    width,
    WIDTH: width,
    height,
    HEIGHT: height,
    count: String(params.count),
    n: String(params.count),
    image: firstImage,
    IMAGE: firstImage,
    webhookUrl: params.webhookUrl ?? '',
    WEBHOOK_URL: params.webhookUrl ?? '',
    callbackUrl: params.webhookUrl ?? '',
    CALLBACK_URL: params.webhookUrl ?? '',
    callId: params.callId ?? '',
    CALL_ID: params.callId ?? '',
  }
  for (let index = 0; index < 10; index += 1) {
    values[`REF_URL_${index + 1}`] = refUrls[index] ?? ''
  }
  const rendered = renderPlaceholders(model.bodyTemplate, values)
  let parsed: unknown
  try {
    parsed = JSON.parse(rendered)
  } catch {
    throw Errors.badRequest(
      'invalid_request',
      '图片模型请求体模板渲染后不是有效 JSON，请检查模板与占位符',
    )
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw Errors.badRequest('invalid_request', '图片模型请求体模板必须渲染为 JSON 对象')
  }
  return parsed as Record<string, unknown>
}

type GeneratedImage = { url?: string; b64?: string; mime?: string }

type ImageJobStatus = 'pending' | 'processing' | 'done' | 'error'

type ImageJobDoc = {
  _id: string
  userId: string
  modelId: string
  displayName: string
  status: ImageJobStatus
  startedAt: Date
  holdMicros: number
  perImageMicros: number
  requestedCount: number
  /** 从上游返回结果数组中取哪一个：0…；-1 最后一个 */
  resultIndex?: number
  resultFormat?: ApiImageResultFormat
  images?: GeneratedImage[]
  costMicros?: number
  error?: string
  createdAt?: Date
  updatedAt?: Date
  finishedAt?: Date
}

function publicImageRecord(image: GeneratedImage): { b64?: string; mime?: string; url?: string } {
  return image.b64
    ? { b64: image.b64, mime: image.mime ?? 'image/png' }
    : { url: image.url, ...(image.mime ? { mime: image.mime } : {}) }
}

function imageWebhookUrl(
  model: Pick<ApiImageModel, 'webhookUrl'>,
  config: AppConfig,
  callId: string,
): string {
  const raw = (model.webhookUrl ?? '').trim()
  const base = raw || `${(config.publicApiUrl || '').replace(/\/+$/, '')}/api/ai/images/webhook`
  if (!raw) return `${base}?callId=${encodeURIComponent(callId)}`
  if (raw.includes('{callId}')) return raw.replaceAll('{callId}', encodeURIComponent(callId))
  try {
    const url = new URL(raw)
    url.searchParams.set('callId', callId)
    return url.toString()
  } catch {
    return `${raw}${raw.includes('?') ? '&' : '?'}callId=${encodeURIComponent(callId)}`
  }
}

function imageCallbackFailure(payload: unknown): string | null {
  if (!payload || typeof payload !== 'object') return null
  const root = payload as Record<string, unknown>
  const status = typeof root.status === 'string' ? root.status.toLowerCase() : ''
  if (
    status === 'failed' ||
    status === 'failure' ||
    status === 'error' ||
    status === 'cancelled' ||
    status === 'canceled'
  ) {
    if (typeof root.message === 'string' && root.message) return root.message
    const error = root.error
    if (typeof error === 'string' && error) return error
    if (error && typeof error === 'object') {
      const message = (error as Record<string, unknown>).message
      if (typeof message === 'string' && message) return message
    }
    return status
  }
  const rootError = root.error
  if (rootError !== undefined && rootError !== null && rootError !== false && rootError !== '') {
    if (typeof rootError === 'string') return rootError
    if (typeof rootError === 'object') {
      const message = (rootError as Record<string, unknown>).message
      if (typeof message === 'string' && message) return message
    }
  }
  if (root.success === false || root.ok === false) {
    const error = root.error
    if (typeof error === 'string' && error) return error
    if (error && typeof error === 'object') {
      const message = (error as Record<string, unknown>).message
      if (typeof message === 'string' && message) return message
    }
    if (typeof root.message === 'string' && root.message) return root.message
    return '图片上游返回失败'
  }
  const errorMessage = root.errorMessage
  const errorCode = root.errorCode
  if (typeof errorMessage === 'string' && errorMessage.trim()) return errorMessage.trim()
  if (typeof errorCode === 'string' && errorCode.trim()) return `错误码 ${errorCode.trim()}`
  if (root.eventData && typeof root.eventData === 'object') {
    const inner = imageCallbackFailure(root.eventData)
    if (inner) return inner
  }
  return null
}

async function failImageJob(db: Database, job: ImageJobDoc, message: string): Promise<void> {
  const finishedAt = new Date()
  try {
    await db.transaction(async (tx) => {
      const latest = await tx.get<ModelCallDoc>(COLLECTIONS.modelCalls, job._id)
      let releaseLedgerId: string | null = null
      if (latest?.billingStatus === 'held') {
        const result = await releaseReservationInTx(tx, {
          userId: job.userId,
          callId: job._id,
          holdMicros: job.holdMicros,
          note: `图片生成失败退款 ${job.displayName}`,
        })
        releaseLedgerId = result.ledgerId
      }
      await tx
        .update(COLLECTIONS.modelCalls, job._id, {
          status: 'failed',
          billingStatus: latest?.billingStatus === 'settled' ? 'settled' : 'released',
          finishedAt,
          durationMs: Math.max(0, finishedAt.getTime() - new Date(job.startedAt).getTime()),
          chargeMicros: latest?.chargeMicros ?? 0,
          refundMicros: Math.max(0, job.holdMicros - (latest?.chargeMicros ?? 0)),
          ...(releaseLedgerId ? { releaseLedgerId } : {}),
          error: message,
          errorCode: 'upstream_error',
        })
        .catch(() => undefined)
      await tx
        .update(COLLECTIONS.imageJobs, job._id, {
          status: 'error',
          error: message,
          finishedAt,
          updatedAt: finishedAt,
        })
        .catch(() => undefined)
    })
  } catch (err) {
    console.error('[api-gateway] 图片失败退款/记录失败', job._id, err)
  }
}

const SVG_MIME = 'image/svg+xml'

function isSvgMarkupText(value: string): boolean {
  const head = value.slice(0, 4096).trimStart()
  return /^(?:<\?xml[^>]*>\s*)?(?:(?:<!--[\s\S]*?-->)\s*)*<svg(?:\s|>)/i.test(head)
}

function isSvgUrl(value: string): boolean {
  try {
    return new URL(value).pathname.toLowerCase().endsWith('.svg')
  } catch {
    return false
  }
}

function mimeFromOutputType(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const normalized = value.trim().toLowerCase()
  if (!normalized) return undefined
  if (normalized === 'svg' || normalized === 'image/svg+xml' || normalized === 'svg+xml') {
    return SVG_MIME
  }
  if (normalized === 'png' || normalized === 'image/png') return 'image/png'
  if (normalized === 'jpg' || normalized === 'jpeg' || normalized === 'image/jpeg') {
    return 'image/jpeg'
  }
  if (normalized === 'webp' || normalized === 'image/webp') return 'image/webp'
  if (normalized === 'gif' || normalized === 'image/gif') return 'image/gif'
  return undefined
}

function isSvgBase64(value: string): boolean {
  try {
    const head = Buffer.from(value.slice(0, 4096), 'base64').toString('utf8')
    return isSvgMarkupText(head)
  } catch {
    return false
  }
}

function pushDataUrlImage(out: GeneratedImage[], value: string): boolean {
  const match = /^data:([^;,]+)((?:;[^,]*)*),(.*)$/s.exec(value)
  if (!match) return false
  const mime = match[1] || 'image/png'
  const meta = match[2] ?? ''
  const data = match[3] ?? ''
  if (/;base64/i.test(meta)) {
    out.push({ b64: data, mime })
    return true
  }
  if (mime === SVG_MIME) {
    try {
      const markup = decodeURIComponent(data)
      out.push({ b64: Buffer.from(markup, 'utf8').toString('base64'), mime: SVG_MIME })
      return true
    } catch {
      return false
    }
  }
  return false
}

function collectImagesFromJson(payload: unknown): GeneratedImage[] {
  if (!payload || typeof payload !== 'object') return []
  const root = payload as Record<string, unknown>
  const out: GeneratedImage[] = []
  const pushFrom = (item: unknown) => {
    if (typeof item === 'string') {
      const trimmed = item.trim()
      if (/^data:image\//i.test(trimmed)) {
        pushDataUrlImage(out, trimmed)
        return
      }
      if (/^https?:\/\//i.test(trimmed)) {
        out.push({ url: trimmed, ...(isSvgUrl(trimmed) ? { mime: SVG_MIME } : {}) })
        return
      }
      if (isSvgMarkupText(trimmed)) {
        out.push({ b64: Buffer.from(item, 'utf8').toString('base64'), mime: SVG_MIME })
        return
      }
      if (item.length > 200 && /^[A-Za-z0-9+/=]+$/.test(item.slice(0, 80))) {
        out.push({ b64: item, mime: isSvgBase64(item) ? SVG_MIME : 'image/png' })
      }
      return
    }
    if (!item || typeof item !== 'object') return
    const record = item as Record<string, unknown>
    const mimeHint =
      mimeFromOutputType(record.mime) ??
      mimeFromOutputType(record.mime_type) ??
      mimeFromOutputType(record.mimeType) ??
      mimeFromOutputType(record.content_type) ??
      mimeFromOutputType(record.contentType) ??
      mimeFromOutputType(record.file_type) ??
      mimeFromOutputType(record.outputType) ??
      mimeFromOutputType(record.format)
    for (const key of ['url', 'image_url', 'svg_url', 'svgUrl']) {
      const value = record[key]
      if (typeof value !== 'string' || !value) continue
      if (value.startsWith('data:image/')) {
        pushDataUrlImage(out, value)
        return
      }
      if (/^https?:\/\//i.test(value)) {
        const urlMime = mimeHint ?? (isSvgUrl(value) ? SVG_MIME : undefined)
        out.push({ url: value, ...(urlMime ? { mime: urlMime } : {}) })
        return
      }
      if (isSvgMarkupText(value)) {
        out.push({ b64: Buffer.from(value, 'utf8').toString('base64'), mime: SVG_MIME })
        return
      }
    }
    for (const key of ['svg', 'svgText', 'svg_content', 'svgContent']) {
      const value = record[key]
      if (typeof value !== 'string' || !value) continue
      if (/^https?:\/\//i.test(value)) {
        out.push({ url: value, mime: SVG_MIME })
        return
      }
      if (isSvgMarkupText(value)) {
        out.push({ b64: Buffer.from(value, 'utf8').toString('base64'), mime: SVG_MIME })
        return
      }
    }
    for (const key of ['b64_json', 'base64', 'image_base64', 'imageBase64']) {
      const value = record[key]
      if (typeof value === 'string' && value) {
        const data = value.replace(/^data:[^,]+,/, '')
        out.push({
          b64: data,
          mime: mimeHint ?? (isSvgBase64(data) ? SVG_MIME : 'image/png'),
        })
        return
      }
    }
    if (typeof record.image === 'string' && record.image) {
      const value = record.image
      if (value.startsWith('data:image/')) {
        pushDataUrlImage(out, value)
      } else if (/^https?:\/\//i.test(value)) {
        const urlMime = mimeHint ?? (isSvgUrl(value) ? SVG_MIME : undefined)
        out.push({ url: value, ...(urlMime ? { mime: urlMime } : {}) })
      } else if (isSvgMarkupText(value)) {
        out.push({ b64: Buffer.from(value, 'utf8').toString('base64'), mime: SVG_MIME })
      } else if (value.length > 200) {
        out.push({
          b64: value,
          mime: mimeHint ?? (isSvgBase64(value) ? SVG_MIME : 'image/png'),
        })
      }
    }
  }
  if (Array.isArray(root.data)) for (const item of root.data) pushFrom(item)
  if (Array.isArray(root.images) && out.length === 0) for (const item of root.images) pushFrom(item)
  if (out.length === 0 && Array.isArray(root.results))
    for (const item of root.results) pushFrom(item)
  if (out.length === 0 && Array.isArray(root.output)) for (const item of root.output) pushFrom(item)
  if (out.length === 0 && root.eventData && typeof root.eventData === 'object') {
    out.push(...collectImagesFromJson(root.eventData))
  }
  if (out.length === 0 && root.data && typeof root.data === 'object' && !Array.isArray(root.data)) {
    out.push(...collectImagesFromJson(root.data))
  }
  if (out.length === 0) pushFrom(root)
  return out.slice(0, MAX_IMAGES)
}

function setRequestHeader(headers: Record<string, string>, key: string, value: string): void {
  const trimmed = key.trim()
  const normalized = trimmed.toLowerCase()
  if (!normalized) return
  let targetKey = trimmed
  for (const existing of Object.keys(headers)) {
    if (existing.toLowerCase() === normalized) {
      targetKey = existing
      delete headers[existing]
      break
    }
  }
  headers[targetKey] = value
}

function isRunningHubUrl(url: string): boolean {
  try {
    const parsed = new URL(url)
    return (
      /(^|\.)runninghub\.(?:ai|cn)$/i.test(parsed.hostname) &&
      parsed.pathname.startsWith('/openapi/v2/')
    )
  } catch {
    return false
  }
}

function extractAsyncTaskId(payload: unknown): string {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return ''
  const root = payload as Record<string, unknown>
  const candidates = [root, root.data]
  for (const record of candidates) {
    if (!record || typeof record !== 'object' || Array.isArray(record)) continue
    const container = record as Record<string, unknown>
    for (const key of ['taskId', 'task_id', 'jobId', 'job_id']) {
      const value = container[key]
      if (typeof value === 'string' && value.trim()) return value.trim()
    }
  }
  return ''
}

function runningHubQueryUrl(url: string): string | null {
  if (!isRunningHubUrl(url)) return null
  try {
    return `${new URL(url).origin}/openapi/v2/query`
  } catch {
    return null
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function pollRunningHubImageTask(
  modelUrl: string,
  headers: Record<string, string>,
  submitted: unknown,
  deadline: number,
): Promise<{ images: GeneratedImage[]; error: string } | null> {
  const taskId = extractAsyncTaskId(submitted)
  const queryUrl = runningHubQueryUrl(modelUrl)
  if (!taskId || !queryUrl) return null
  while (Date.now() < deadline) {
    let res: Response
    try {
      res = await fetch(queryUrl, {
        method: 'POST',
        headers: { ...headers, 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ taskId }),
        signal: AbortSignal.timeout(30_000),
      })
    } catch (err) {
      return {
        images: [],
        error: `图片上游查询失败：${err instanceof Error ? err.message : String(err)}`,
      }
    }
    const text = await res.text().catch(() => '')
    if (!res.ok) {
      return { images: [], error: `图片上游查询失败（HTTP ${res.status}）：${text.slice(0, 200)}` }
    }
    let payload: unknown
    try {
      payload = JSON.parse(text)
    } catch {
      return { images: [], error: '图片上游查询返回的不是有效 JSON' }
    }
    const failure = imageCallbackFailure(payload)
    if (failure) return { images: [], error: failure }
    const images = collectImagesFromJson(payload)
    if (images.length > 0) return { images, error: '' }
    const root = (payload ?? {}) as Record<string, unknown>
    const status = typeof root.status === 'string' ? root.status.toUpperCase() : ''
    if (['SUCCESS', 'SUCCEEDED', 'COMPLETED', 'DONE'].includes(status)) {
      return { images: [], error: '图片上游任务完成但未返回图片' }
    }
    await sleep(1500)
  }
  return { images: [], error: '图片上游任务超时未完成' }
}

function pickImageResult(
  images: GeneratedImage[],
  resultIndex: number,
): { images: GeneratedImage[]; error?: string } {
  if (images.length === 0) return { images: [] }
  const index = resultIndex === -1 ? images.length - 1 : resultIndex
  if (!Number.isInteger(index) || index < 0 || index >= images.length) {
    return {
      images: [],
      error: `上游返回 ${images.length} 个结果，结果索引 ${resultIndex} 无效`,
    }
  }
  return { images: [images[index]!] }
}

export async function handleImageGeneration(
  c: Context,
  db: Database,
  config: AppConfig,
  modelsConfig: ApiModelsConfig,
  auth: GatewayAuth,
): Promise<Response> {
  if (!modelsConfig.online) {
    return json({ error: { code: 'api_models_offline', message: '服务器模型功能尚未上线' } }, 403)
  }
  let body: Record<string, unknown>
  try {
    const parsed = JSON.parse(await c.req.text())
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
      throw new Error('not object')
    body = parsed as Record<string, unknown>
  } catch {
    return json({ error: { code: 'invalid_request', message: '请求体不是有效的 JSON 对象' } }, 400)
  }
  const modelId = typeof body.model === 'string' ? body.model.trim() : ''
  const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : ''
  if (!modelId) return json({ error: { code: 'invalid_request', message: '缺少模型' } }, 400)
  if (!prompt) return json({ error: { code: 'invalid_request', message: '缺少提示词' } }, 400)
  const model = resolveImageModel(modelsConfig, modelId)
  if (!model)
    return json({ error: { code: 'model_not_found', message: '图片模型不存在或未启用' } }, 404)
  const hasReferenceInput =
    (typeof body.referenceImage === 'string' && body.referenceImage.trim().length > 0) ||
    (Array.isArray(body.referenceUrls) &&
      body.referenceUrls.some((value) => typeof value === 'string' && value.trim().length > 0))
  const endpoint = hasReferenceInput ? model.imageToImage : model.textToImage
  const requestedCount = Math.min(
    MAX_IMAGES,
    Math.max(1, Math.floor(Number(body.count ?? body.n ?? 1) || 1)),
  )
  const perImageMicros = Math.max(0, Math.round(model.pricePerImage * 1_000_000))
  const holdMicros = perImageMicros * requestedCount
  const callId = randomId('call')
  const startedAt = new Date()
  const holdExpiresAt = new Date(startedAt.getTime() + UPSTREAM_TIMEOUT_MS + 5 * 60_000)
  try {
    await db.transaction(async (tx) => {
      await reserveBalanceInTx(tx, {
        userId: auth.user._id,
        amountMicros: holdMicros,
        callId,
        note: `图片生成预扣 ${model.displayName}`,
      })
      const task: ModelCallDoc = {
        _id: callId,
        userId: auth.user._id,
        accountId: auth.user._id,
        kind: 'image',
        modelId: model.id,
        displayName: model.displayName,
        source: 'server_gateway',
        status: 'running',
        billingStatus: 'held',
        ts: startedAt,
        startedAt,
        holdMicros,
        pricingVersion: modelsConfig.pricingVersion,
        holdExpiresAt,
        requestedCount,
        currency: 'CNY',
        pricingSnapshot: { pricePerImage: model.pricePerImage, resultIndex: endpoint.resultIndex },
      }
      await tx.insert(COLLECTIONS.modelCalls, task)
      await tx.insert(COLLECTIONS.imageJobs, {
        _id: callId,
        userId: auth.user._id,
        modelId: model.id,
        displayName: model.displayName,
        status: 'pending',
        startedAt,
        holdMicros,
        perImageMicros,
        requestedCount,
        resultIndex: endpoint.resultIndex,
        resultFormat: endpoint.resultFormat,
        createdAt: startedAt,
        updatedAt: startedAt,
      } satisfies ImageJobDoc)
    })
  } catch (err) {
    const apiError = err as { status?: number; code?: string; message?: string }
    if (apiError.status === 400 && apiError.code === 'insufficient_balance') {
      return json({ error: { code: 'insufficient_balance', message: apiError.message } }, 402)
    }
    return json({ error: { code: 'billing_error', message: apiError.message ?? '扣费失败' } }, 500)
  }
  const fail = async (status: number, code: string, message: string): Promise<Response> => {
    const finishedAt = new Date()
    try {
      await db.transaction(async (tx) => {
        const latest = await tx.get<ModelCallDoc>(COLLECTIONS.modelCalls, callId)
        let releaseLedgerId: string | null = null
        if (latest?.billingStatus === 'held') {
          const result = await releaseReservationInTx(tx, {
            userId: auth.user._id,
            callId,
            holdMicros,
            note: `图片生成失败退款 ${model.displayName}`,
          })
          releaseLedgerId = result.ledgerId
        }
        await tx
          .update(COLLECTIONS.modelCalls, callId, {
            status: 'failed',
            billingStatus: 'released',
            finishedAt,
            durationMs: Math.max(0, finishedAt.getTime() - startedAt.getTime()),
            chargeMicros: 0,
            refundMicros: holdMicros,
            ...(releaseLedgerId ? { releaseLedgerId } : {}),
            error: message,
            errorCode: code,
          })
          .catch(() => undefined)
        await tx
          .update(COLLECTIONS.imageJobs, callId, {
            status: 'error',
            error: message,
            finishedAt,
            updatedAt: finishedAt,
          })
          .catch(() => undefined)
      })
    } catch (err) {
      console.error('[api-gateway] 图片失败退款/记录失败', callId, err)
    }
    return json({ error: { code, message } }, status)
  }
  const referenceImage = typeof body.referenceImage === 'string' ? body.referenceImage.trim() : ''
  const referenceUrls = Array.isArray(body.referenceUrls)
    ? body.referenceUrls
        .map((value) => (typeof value === 'string' ? value.trim() : ''))
        .filter(Boolean)
        .slice(0, 10)
    : []
  if (referenceUrls.some((url) => !/^https?:\/\//i.test(url))) {
    return fail(400, 'invalid_request', '参考图链接必须是有效的 http(s) URL')
  }
  if (referenceImage) {
    if (
      !/^data:image\/[a-z0-9.+-]+;base64,/i.test(referenceImage) ||
      referenceImage.length > 32 * 1024 * 1024
    ) {
      return fail(
        400,
        'invalid_request',
        '参考图格式或大小不支持（需为约 24 MB 内的图片 data URL）',
      )
    }
  }
  if (
    (referenceImage || referenceUrls.length) &&
    !/\{\{(REF_URL_\d+|image|IMAGE)\}\}/.test(endpoint.bodyTemplate)
  ) {
    return fail(
      400,
      'reference_unsupported',
      '该图片模型未配置参考图支持（请求体模板需包含 {{REF_URL_1}} 等占位符）',
    )
  }
  const webhookUrl = imageWebhookUrl(model, config, callId)
  let requestBody: Record<string, unknown>
  try {
    requestBody = renderImageBodyTemplate(
      { id: model.id, displayName: model.displayName, bodyTemplate: endpoint.bodyTemplate },
      {
        prompt,
        size: typeof body.size === 'string' ? body.size : undefined,
        aspectRatio: typeof body.aspectRatio === 'string' ? body.aspectRatio : undefined,
        count: requestedCount,
        ...(referenceImage ? { referenceImage } : {}),
        ...(referenceUrls.length ? { referenceUrls } : {}),
        webhookUrl,
        callId,
      },
    )
  } catch (err) {
    return fail(400, 'invalid_request', err instanceof Error ? err.message : '模板渲染失败')
  }
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    accept: 'application/json',
  }
  for (const header of endpoint.headers) {
    const value = imageHeaderValue(config, header)
    if (value !== null) {
      setRequestHeader(
        headers,
        header.key,
        renderPlaceholders(value, {
          prompt: renderTemplateValue(prompt),
          PROMPT: renderTemplateValue(prompt),
          displayName: renderTemplateValue(model.displayName),
          model: renderTemplateValue(model.id),
          count: String(requestedCount),
          WEBHOOK_URL: renderTemplateValue(webhookUrl),
          REF_URL_1: renderTemplateValue(referenceUrls[0] ?? ''),
        }),
      )
    }
  }
  let upstreamUrl = endpoint.url
  if (isRunningHubUrl(upstreamUrl)) {
    if (Array.isArray(requestBody.imageUrls)) {
      const cleaned = requestBody.imageUrls.filter(
        (value): value is string => typeof value === 'string' && value.trim().length > 0,
      )
      if (cleaned.length > 0) requestBody.imageUrls = cleaned
      else delete requestBody.imageUrls
    }
    // Server polls the task result, so upstream callbacks are not needed.
    delete requestBody.webhookUrl
  }
  let upstream: Response
  try {
    upstream = await fetch(upstreamUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify(requestBody),
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
    })
  } catch (err) {
    return fail(
      502,
      'upstream_error',
      `图片上游请求失败：${err instanceof Error ? err.message : String(err)}`,
    )
  }
  const text = await upstream.text().catch(() => '')
  if (!upstream.ok) {
    return fail(
      upstream.status || 502,
      'upstream_error',
      `图片上游返回错误（HTTP ${upstream.status}）：${text.slice(0, 300)}`,
    )
  }
  let payload: unknown
  try {
    payload = JSON.parse(text)
  } catch {
    return fail(502, 'upstream_error', '图片上游返回的不是有效 JSON')
  }
  let images = collectImagesFromJson(payload)
  if (images.length === 0) {
    const upstreamFailure = imageCallbackFailure(payload)
    if (upstreamFailure) {
      return fail(502, 'upstream_error', `图片上游返回错误：${upstreamFailure.slice(0, 300)}`)
    }
    if (isRunningHubUrl(upstreamUrl)) {
      const pollDeadline = Math.min(
        holdExpiresAt.getTime() - 60_000,
        Date.now() + UPSTREAM_TIMEOUT_MS,
      )
      const result = await pollRunningHubImageTask(upstreamUrl, headers, payload, pollDeadline)
      if (result && result.images.length === 0) {
        return fail(502, 'upstream_error', `图片上游返回错误：${result.error.slice(0, 300)}`)
      }
      if (result) images = result.images
    }
    if (images.length === 0) {
      if (
        !model.webhookUrl?.trim() &&
        !/\{\{(WEBHOOK_URL|webhookUrl|CALLBACK_URL|callbackUrl)\}\}/.test(endpoint.bodyTemplate)
      ) {
        return fail(502, 'upstream_error', '图片上游响应中没有找到图片地址或 base64')
      }
      return json(
        {
          ok: true,
          jobId: callId,
          status: 'pending',
          balanceMicros: await getBalanceMicros(db, auth.user._id),
        },
        202,
      )
    }
  }
  const pickedImage = pickImageResult(images, endpoint.resultIndex)
  if (pickedImage.error) return fail(502, 'upstream_error', pickedImage.error)
  images = pickedImage.images
  if (endpoint.resultFormat === 'svg') {
    images = images.map((image) => ({ ...image, mime: SVG_MIME }))
  }
  const costMicros = perImageMicros * images.length
  const finishedAt = new Date()
  let settled = false
  let duplicateDone: ImageJobDoc | null = null
  try {
    const outcome = await db.transaction(async (tx) => {
      const claimed = await tx.updateWhere(
        COLLECTIONS.imageJobs,
        { _id: callId, status: 'pending' },
        { status: 'processing', updatedAt: new Date() },
      )
      if (claimed === 0) return { claimed: false }
      const result = await settleReservedBalanceInTx(tx, {
        userId: auth.user._id,
        callId,
        holdMicros,
        costMicros,
        note: `图片生成 ${model.displayName}`,
      })
      await tx.update(COLLECTIONS.modelCalls, callId, {
        status: 'succeeded',
        billingStatus: 'settled',
        finishedAt,
        durationMs: Math.max(0, finishedAt.getTime() - startedAt.getTime()),
        usage: { images: images.length },
        usageSource: 'upstream',
        chargeMicros: costMicros,
        refundMicros: Math.max(0, holdMicros - costMicros),
        settleLedgerId: result.ledgerId ?? undefined,
        deliveredCount: images.length,
      })
      await tx.update(COLLECTIONS.imageJobs, callId, {
        status: 'done',
        images,
        costMicros,
        finishedAt,
        updatedAt: finishedAt,
      })
      return { claimed: true }
    })
    settled = outcome.claimed
    if (!settled) {
      duplicateDone = await db.get<ImageJobDoc>(COLLECTIONS.imageJobs, callId)
    }
  } catch (err) {
    console.error('[api-gateway] 图片结算失败', callId, err)
    return fail(500, 'billing_error', err instanceof Error ? err.message : '扣费失败')
  }
  if (!settled) {
    if (duplicateDone?.status === 'done') {
      return json({
        images: (duplicateDone.images ?? []).map(publicImageRecord),
        count: duplicateDone.images?.length ?? 0,
        costMicros: duplicateDone.costMicros ?? 0,
        balanceMicros: await getBalanceMicros(db, auth.user._id),
      })
    }
    if (duplicateDone?.status === 'error') {
      return json(
        { error: { code: 'upstream_error', message: duplicateDone.error ?? '图片生成失败' } },
        500,
      )
    }
    return json(
      {
        ok: true,
        jobId: callId,
        status: 'pending',
        balanceMicros: await getBalanceMicros(db, auth.user._id),
      },
      202,
    )
  }
  return json({
    images: images.map((image) => ({
      ...publicImageRecord(image),
    })),
    count: images.length,
    costMicros,
    balanceMicros: await getBalanceMicros(db, auth.user._id),
  })
}

/** Polled by the desktop client for an async (webhook-delivered) image job. */
export async function handleImageJobStatus(
  c: Context,
  db: Database,
  auth: GatewayAuth,
): Promise<Response> {
  const jobId = (c.req.param('jobId') ?? '').trim()
  if (!jobId) return json({ error: { code: 'invalid_request', message: '缺少任务标识' } }, 400)
  const job = await db.get<ImageJobDoc>(COLLECTIONS.imageJobs, jobId)
  if (!job || job.userId !== auth.user._id) {
    return json({ error: { code: 'not_found', message: '图片任务不存在' } }, 404)
  }
  if (job.status === 'done') {
    return json({
      ok: true,
      status: 'done',
      jobId,
      images: (job.images ?? []).map(publicImageRecord),
      costMicros: job.costMicros ?? 0,
      balanceMicros: await getBalanceMicros(db, auth.user._id),
    })
  }
  if (job.status === 'error') {
    return json({
      ok: false,
      status: 'error',
      jobId,
      message: job.error ?? '图片生成失败',
    })
  }
  return json({ ok: true, status: 'pending', jobId })
}

/** Public callback endpoint for preset image models configured with an async webhook. */
export async function handleImageWebhook(c: Context, db: Database): Promise<Response> {
  let payload: unknown
  try {
    payload = JSON.parse(await c.req.text())
  } catch {
    return json({ error: { code: 'invalid_request', message: '回调请求体不是有效 JSON' } }, 400)
  }
  const bodyRecord =
    payload && typeof payload === 'object' && !Array.isArray(payload)
      ? (payload as Record<string, unknown>)
      : {}
  const bodyCallId =
    ['callId', 'call_id', 'jobId', 'job_id']
      .map((key) => bodyRecord[key])
      .find((value): value is string => typeof value === 'string' && value.trim().length > 0) ?? ''
  const jobId = (c.req.param('jobId') ?? c.req.query('callId') ?? bodyCallId).trim()
  if (!jobId) return json({ error: { code: 'invalid_request', message: '缺少任务标识' } }, 400)
  const job = await db.get<ImageJobDoc>(COLLECTIONS.imageJobs, jobId)
  if (!job) return json({ error: { code: 'not_found', message: '图片任务不存在' } }, 404)
  if (job.status !== 'pending') {
    return json({ ok: true, duplicate: true, status: job.status })
  }
  const failure = imageCallbackFailure(payload)
  let images = failure ? [] : collectImagesFromJson(payload)
  let failureMessage = failure
    ? failure
    : images.length === 0
      ? '回调响应中没有找到图片地址或 base64'
      : null
  if (!failureMessage) {
    const picked = pickImageResult(images, job.resultIndex ?? 0)
    if (picked.error) failureMessage = picked.error
    else {
      images = picked.images
      if (job.resultFormat === 'svg') {
        images = images.map((image) => ({ ...image, mime: SVG_MIME }))
      }
    }
  }
  const finishedAt = new Date()
  try {
    const outcome = await db.transaction(async (tx) => {
      const claimed = await tx.updateWhere(
        COLLECTIONS.imageJobs,
        { _id: jobId, status: 'pending' },
        { status: 'processing', updatedAt: new Date() },
      )
      if (claimed === 0) return { claimed: false, failed: false, message: '' }
      if (failureMessage) {
        const latest = await tx.get<ModelCallDoc>(COLLECTIONS.modelCalls, jobId)
        let releaseLedgerId: string | null = null
        if (latest?.billingStatus === 'held') {
          const release = await releaseReservationInTx(tx, {
            userId: job.userId,
            callId: job._id,
            holdMicros: job.holdMicros,
            note: `图片生成失败退款 ${job.displayName}`,
          })
          releaseLedgerId = release.ledgerId
        }
        await tx.update(COLLECTIONS.modelCalls, job._id, {
          status: 'failed',
          billingStatus: 'released',
          finishedAt,
          durationMs: Math.max(0, finishedAt.getTime() - new Date(job.startedAt).getTime()),
          chargeMicros: 0,
          refundMicros: job.holdMicros,
          ...(releaseLedgerId ? { releaseLedgerId } : {}),
          error: failureMessage,
          errorCode: 'upstream_error',
        })
        await tx.update(COLLECTIONS.imageJobs, job._id, {
          status: 'error',
          error: failureMessage,
          finishedAt,
          updatedAt: finishedAt,
        })
        return { claimed: true, failed: true, message: failureMessage }
      }
      const costMicros = job.perImageMicros * images.length
      const settled = await settleReservedBalanceInTx(tx, {
        userId: job.userId,
        callId: job._id,
        holdMicros: job.holdMicros,
        costMicros,
        note: `图片生成 ${job.displayName}`,
      })
      await tx.update(COLLECTIONS.modelCalls, job._id, {
        status: 'succeeded',
        billingStatus: 'settled',
        finishedAt,
        durationMs: Math.max(0, finishedAt.getTime() - new Date(job.startedAt).getTime()),
        usage: { images: images.length },
        usageSource: 'upstream',
        chargeMicros: costMicros,
        refundMicros: Math.max(0, job.holdMicros - costMicros),
        settleLedgerId: settled.ledgerId ?? undefined,
        deliveredCount: images.length,
      })
      await tx.update(COLLECTIONS.imageJobs, job._id, {
        status: 'done',
        images,
        costMicros,
        finishedAt,
        updatedAt: finishedAt,
      })
      return { claimed: true, failed: false, message: '' }
    })
    if (!outcome.claimed) {
      const latest = await db.get<ImageJobDoc>(COLLECTIONS.imageJobs, jobId)
      return json({ ok: true, duplicate: true, status: latest?.status ?? 'processing' })
    }
    if (outcome.failed) return json({ ok: true, status: 'error', message: outcome.message })
    return json({ ok: true, status: 'done' })
  } catch (err) {
    console.error('[api-gateway] 图片回调结算失败', err)
    const message = err instanceof Error ? err.message : String(err)
    await failImageJob(db, job, message)
    return json({ error: { code: 'billing_error', message } }, 500)
  }
}

export async function testLlmUpstream(
  appConfig: AppConfig,
  modelsConfig: ApiModelsConfig,
  input: {
    id?: string
    provider: string
    upstreamModel: string
    baseUrl?: string
    apiKey?: string
  },
): Promise<{ ok: boolean; message: string; latencyMs: number }> {
  const startedAt = Date.now()
  const entry = catalogEntry(input.provider)
  if (!entry) return { ok: false, message: `未知的目标提供方：${input.provider}`, latencyMs: 0 }
  if (input.provider === 'codex') {
    return {
      ok: false,
      message:
        'Codex CLI 为登录态通道：需在服务器安装并登录 Codex CLI 后才能测试（当前服务器未配置运行环境）',
      latencyMs: 0,
    }
  }
  const protocol = effectiveModelProtocol({
    provider: input.provider,
    upstreamModel: input.upstreamModel,
  })
  let key: string | null = null
  const typedKey = (input.apiKey ?? '').trim()
  if (typedKey) {
    key = typedKey
  } else {
    const saved = input.id
      ? modelsConfig.llmModels.find(
          (model) => model.id === input.id && model.provider === input.provider,
        )
      : undefined
    if (saved) key = llmModelApiKey(appConfig, modelsConfig, saved)
    if (!key)
      key = providerApiKey(appConfig, modelsConfig.providers[input.provider], input.provider)
  }
  if (!key) {
    return {
      ok: false,
      message: `提供方「${entry.label}」尚未配置 API Key（请在后台对应 LLM 模型填写 API Key，或在服务器 .env 设置 ${providerApiKeyEnvName(input.provider)}）`,
      latencyMs: Date.now() - startedAt,
    }
  }
  const easyofficeBase =
    protocol === 'anthropic'
      ? 'https://easyoffice.top/api/anthropic'
      : 'https://easyoffice.top/api/llm_proxy/v1'
  const base = (
    input.provider === 'easyoffice'
      ? input.baseUrl || easyofficeBase
      : input.baseUrl || entry.baseUrl || ''
  ).replace(/\/+$/, '')
  if (!base) return { ok: false, message: '上游地址未配置', latencyMs: Date.now() - startedAt }
  const headers: Record<string, string> = { 'content-type': 'application/json' }
  if (input.provider === 'easyoffice') headers['x-agent-type'] = 'easyoffice'
  let url: string
  let body: Record<string, unknown>
  if (protocol === 'anthropic') {
    headers['x-api-key'] = key
    headers['anthropic-version'] = '2023-06-01'
    url = `${base}/v1/messages`
    body = {
      model: input.upstreamModel,
      max_tokens: 1,
      messages: [{ role: 'user', content: 'ping' }],
    }
  } else if (protocol === 'gemini') {
    headers['x-goog-api-key'] = key
    url = `${base}/models/${encodeURIComponent(input.upstreamModel)}:generateContent`
    body = {
      contents: [{ role: 'user', parts: [{ text: 'ping' }] }],
      generationConfig: { maxOutputTokens: 1 },
    }
  } else if (protocol === 'openai-responses') {
    headers.authorization = `Bearer ${key}`
    url = `${base}/responses`
    body = {
      model: input.upstreamModel,
      max_output_tokens: 1,
      input: 'ping',
    }
  } else {
    headers.authorization = `Bearer ${key}`
    url = `${base}/chat/completions`
    body = {
      model: input.upstreamModel,
      max_tokens: 1,
      stream: false,
      messages: [{ role: 'user', content: 'ping' }],
    }
  }
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(20_000),
    })
    const latencyMs = Date.now() - startedAt
    if (!res.ok) {
      const text = await res.text().catch(() => '')
      return {
        ok: false,
        message: `上游返回错误（HTTP ${res.status}）：${text.slice(0, 240)}`,
        latencyMs,
      }
    }
    await res.body?.cancel().catch(() => undefined)
    return { ok: true, message: '上游连接成功', latencyMs }
  } catch (err) {
    return {
      ok: false,
      message: `上游请求失败：${err instanceof Error ? err.message : String(err)}`,
      latencyMs: Date.now() - startedAt,
    }
  }
}

type ApiImageTestEndpoint = {
  url: string
  headers: Record<string, string>
  bodyTemplate: string
  resultIndex?: number
}

type ApiImageTestModel = Pick<
  ApiImageModel,
  'id' | 'displayName' | 'pricePerImage' | 'enabled' | 'sortOrder' | 'webhookUrl'
> & { textToImage: ApiImageTestEndpoint; imageToImage: ApiImageTestEndpoint }

function looksLikeAsyncImageTask(payload: unknown): boolean {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return false
  const root = payload as Record<string, unknown>
  for (const key of ['taskId', 'task_id', 'jobId', 'job_id', 'requestId', 'request_id']) {
    if (typeof root[key] === 'string' && root[key]) return true
  }
  const status = typeof root.status === 'string' ? root.status.toLowerCase() : ''
  return ['pending', 'queued', 'processing', 'running', 'submitted'].includes(status)
}

export async function testImageUpstream(
  model: ApiImageTestModel,
  config?: AppConfig,
): Promise<{ ok: boolean; message: string; imageCount?: number }> {
  const endpoint = model.textToImage
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    accept: 'application/json',
  }
  for (const [key, value] of Object.entries(endpoint.headers ?? {})) {
    if (key.trim()) setRequestHeader(headers, key, value)
  }
  let body: Record<string, unknown>
  const callId = randomId('test')
  try {
    body = renderImageBodyTemplate(
      { id: model.id, displayName: model.displayName, bodyTemplate: endpoint.bodyTemplate },
      {
        prompt: 'a small red circle on a white background',
        size: '1024x1024',
        aspectRatio: '1:1',
        count: 1,
        webhookUrl: config ? imageWebhookUrl(model, config, callId) : (model.webhookUrl ?? ''),
        callId,
      },
    )
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : '模板渲染失败' }
  }
  const upstreamUrl = endpoint.url
  if (isRunningHubUrl(upstreamUrl)) {
    if (Array.isArray(body.imageUrls)) {
      const cleaned = body.imageUrls.filter(
        (value): value is string => typeof value === 'string' && value.trim().length > 0,
      )
      if (cleaned.length > 0) body.imageUrls = cleaned
      else delete body.imageUrls
    }
    delete body.webhookUrl
  }
  try {
    const res = await fetch(upstreamUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(60_000),
    })
    const text = await res.text().catch(() => '')
    if (!res.ok) {
      return { ok: false, message: `图片上游返回错误（HTTP ${res.status}）：${text.slice(0, 240)}` }
    }
    let payload: unknown
    let images: GeneratedImage[]
    try {
      payload = JSON.parse(text)
      images = collectImagesFromJson(payload)
    } catch {
      return { ok: false, message: '图片上游返回的不是有效 JSON' }
    }
    if (images.length === 0) {
      const failure = imageCallbackFailure(payload)
      if (failure) return { ok: false, message: `图片上游返回错误：${failure.slice(0, 240)}` }
      if (looksLikeAsyncImageTask(payload)) {
        return { ok: true, message: '上游已接受图片请求（异步任务）；实际结果需通过项目端生图验证' }
      }
      return { ok: false, message: '响应中没有找到图片地址或 base64' }
    }
    const picked = pickImageResult(images, endpoint.resultIndex ?? 0)
    if (picked.error) return { ok: false, message: picked.error }
    return {
      ok: true,
      message: `图片上游连接成功，使用第 ${endpoint.resultIndex ?? 0} 个结果（共 ${images.length} 个）`,
      imageCount: picked.images.length,
    }
  } catch (err) {
    return {
      ok: false,
      message: `图片上游请求失败：${err instanceof Error ? err.message : String(err)}`,
    }
  }
}

export { publicApiModels }
