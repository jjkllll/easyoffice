import { app } from 'electron'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  activeProvider,
  chatForProvider,
  defaultAiSettings,
  resolveAiSettings,
  resolveProfileCredential,
  type AiProviderConfig,
  type AiProviderId,
  type AiSettings,
} from '@easyoffice/ai-provider'
import type { MacroStepOutcome } from '../../../../../packages/macros/src'

/**
 * The ai lane: one non-streaming chat call through the user's active BYOK
 * provider. Macros use it for narrow judgments (rewrite a passage, classify a
 * row), never for tool loops — the runner counts the call against the macro's
 * model-call budget before it reaches here.
 */

const MAX_OUTPUT_CHARS = 32_000
const DEFAULT_TIMEOUT_MS = 60_000
const live = new Map<string, AbortController>()

export function cancelAiStep(requestId: string): void {
  live.get(requestId)?.abort()
}

export interface AiStepInput {
  prompt: string
  system?: string
  /** ask for JSON and parse it into data.json (the text still comes back) */
  json?: boolean
  maxTokens?: number
}

export function readAiStepInput(input: unknown): AiStepInput {
  if (!input || typeof input !== 'object') throw new Error('ai step needs an input object')
  const raw = input as Record<string, unknown>
  if (typeof raw.prompt !== 'string' || raw.prompt.trim() === '') {
    throw new Error('ai step: prompt is required')
  }
  if (typeof raw.prompt === 'string' && raw.prompt.length > 100_000) {
    throw new Error('ai step: prompt is too long')
  }
  const system = typeof raw.system === 'string' ? raw.system.slice(0, 20_000) : undefined
  const json = raw.json === true
  const maxTokens =
    typeof raw.maxTokens === 'number' && Number.isFinite(raw.maxTokens)
      ? Math.min(Math.max(64, Math.floor(raw.maxTokens)), 8192)
      : undefined
  return {
    prompt: raw.prompt,
    ...(system ? { system } : {}),
    ...(json ? { json } : {}),
    ...(maxTokens !== undefined ? { maxTokens } : {}),
  }
}

function readSettings(): AiSettings {
  const path = join(app.getPath('userData'), 'ai-settings.json')
  let raw: unknown
  try {
    raw = JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    raw = {}
  }
  return resolveAiSettings(raw, defaultAiSettings())
}

/** Resolve the active provider into a config chatForProvider can call; null with a reason. */
export function resolveMacroModel(settings: AiSettings):
  | {
      provider: string
      config: AiProviderConfig
      label: string
    }
  | { error: string } {
  const provider = activeProvider(settings)
  const config = settings.providers?.[provider]
  if (!config) return { error: 'no AI model is configured' }
  if (provider === 'easyoffice') {
    return { error: 'macros need a BYOK model (the EasyOffice login key cannot be used here)' }
  }
  const withKey = resolveProfileCredential(config)
  if (provider !== 'codex' && !withKey.apiKey?.trim()) {
    return { error: 'the active AI model has no API key' }
  }
  if (provider === 'custom' && !withKey.baseUrl?.trim()) {
    return { error: 'the active custom endpoint has no base URL' }
  }
  return {
    provider,
    config: withKey,
    label: `${provider}/${withKey.model || 'default'}`,
  }
}

export async function runAiStep(
  requestId: string,
  input: AiStepInput,
  timeoutMs?: number,
): Promise<MacroStepOutcome> {
  const settings = readSettings()
  const model = resolveMacroModel(settings)
  if ('error' in model) return { ok: false, error: model.error }
  const controller = new AbortController()
  live.set(requestId, controller)
  const budget =
    typeof timeoutMs === 'number' && Number.isFinite(timeoutMs)
      ? Math.min(Math.max(1000, Math.floor(timeoutMs)), 300_000)
      : DEFAULT_TIMEOUT_MS
  const timer = setTimeout(() => controller.abort(), budget)
  try {
    const answer = await chatForProvider(
      model.provider as AiProviderId,
      model.config,
      input.system ?? 'You are a precise editor. Answer with the requested text only, no preamble.',
      input.prompt,
      controller.signal,
    )
    if (!answer.ok) {
      return { ok: false, error: answer.error || 'the model did not answer' }
    }
    const text = (answer.content ?? '').slice(0, MAX_OUTPUT_CHARS)
    if (input.json) {
      const parsed = parseJsonAnswer(text)
      if (!parsed.ok) {
        return {
          ok: false,
          error: `the model did not return JSON (${parsed.error}): ${text.slice(0, 200)}`,
        }
      }
      return {
        ok: true,
        changed: 0,
        summary: model.label,
        output: text,
        data: { text, json: parsed.value },
      }
    }
    return { ok: true, changed: 0, summary: model.label, output: text, data: { text } }
  } catch (error) {
    const message = controller.signal.aborted
      ? `ai step cancelled or timed out after ${budget} ms`
      : error instanceof Error
        ? error.message
        : String(error)
    return { ok: false, error: message }
  } finally {
    clearTimeout(timer)
    live.delete(requestId)
  }
}

/** Models wrap JSON in fences or prose; accept the first complete JSON value. */
export function parseJsonAnswer(
  text: string,
): { ok: true; value: unknown } | { ok: false; error: string } {
  const trimmed = text.trim()
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed)
  const candidate = (fenced?.[1] ?? trimmed).trim()
  try {
    return { ok: true, value: JSON.parse(candidate) }
  } catch {
    // fall back to the first {...} / [...] span
    const start = candidate.search(/[[{]/)
    if (start >= 0) {
      const end = Math.max(candidate.lastIndexOf('}'), candidate.lastIndexOf(']'))
      if (end > start) {
        try {
          return { ok: true, value: JSON.parse(candidate.slice(start, end + 1)) }
        } catch {
          // fall through
        }
      }
    }
    return { ok: false, error: 'invalid JSON' }
  }
}
