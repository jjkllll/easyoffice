import { app, webContents } from 'electron'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  activeProvider,
  defaultAiSettings,
  resolveAiSettings,
  sanitizeAiSettings,
  removeCustomEndpoint,
  upsertCustomEndpoint,
  type AiSettings,
} from '@easyoffice/ai-provider'
import { restrictFileToOwner, writeJsonAtomic } from '@easyoffice/electron-utils'
import { LOCAL_ENDPOINT_ID } from '../../../../../packages/local-models/src'

/**
 * Keeps the local endpoint visible in every model picker.
 *
 * The pickers list `customEndpoints`, so a running llama-server that was never
 * "declared" is invisible — that is exactly the bug of a model that runs but
 * cannot be chosen. Starting the runtime therefore writes (or refreshes) its
 * endpoint here, once, through the same sanitizer every other settings write
 * uses.
 */

export interface LocalEndpointInfo {
  baseUrl: string
  apiKey: string
  model: string
  /** the window the server runs with; the app budgets requests against it */
  contextWindow?: number
}

const AI_SETTINGS_PATH = (): string => join(app.getPath('userData'), 'ai-settings.json')

export function readSettings(): AiSettings {
  try {
    return resolveAiSettings(
      JSON.parse(readFileSync(AI_SETTINGS_PATH(), 'utf8')) as Partial<AiSettings>,
      defaultAiSettings(),
    )
  } catch {
    return defaultAiSettings()
  }
}

/** One local model can be offered twice: conversational and decision-taking. */
export type LocalRole = 'chat' | 'decision'

const ROLE_ID: Record<LocalRole, string> = {
  chat: LOCAL_ENDPOINT_ID,
  decision: `${LOCAL_ENDPOINT_ID}-decision`,
}

/** Picker label per role; the id stays stable so settings never duplicate. */
function roleName(role: LocalRole): string {
  return role === 'chat' ? 'Local model · chat (llama.cpp)' : 'Local model · decision (llama.cpp)'
}

/** Sampling that makes one model behave like two; same weights, no extra VRAM. */
function roleExtras(role: LocalRole): Record<string, unknown> {
  return role === 'chat'
    ? { temperature: 0.7, top_p: 0.9 }
    : // decisions want determinism: low temperature, no creative sampling
      { temperature: 0.2, top_p: 0.8, repeat_penalty: 1.05 }
}

/** Declarations a local server needs; without them a request turns into a 400. */
export function localEndpointEntry(
  info: LocalEndpointInfo,
  role: LocalRole = 'chat',
): {
  id: string
  name: string
  baseUrl: string
  apiKey: string
  model: string
  api: 'openai-compatible'
  idleTimeoutMs: number
  compat: { vision: boolean }
  bodyExtras: Record<string, unknown>
  models: string[]
  modelProfiles: Array<{ id: string; contextWindow: number; maxTokens: number; vision: boolean }>
} {
  return {
    id: ROLE_ID[role],
    name: roleName(role),
    baseUrl: info.baseUrl,
    apiKey: info.apiKey,
    model: info.model,
    api: 'openai-compatible',
    idleTimeoutMs: 120_000,
    compat: { vision: false },
    bodyExtras: roleExtras(role),
    // the picker reads `models` before any probe, so the running model is
    // selectable the moment the endpoint appears
    models: [info.model],
    modelProfiles: [
      {
        id: info.model,
        // the window the server was started with; 16k only when unknown
        contextWindow: info.contextWindow ?? 16_384,
        // a decision turn answers short; a chat turn may write a long paragraph
        maxTokens: role === 'chat' ? 4_096 : 2_048,
        vision: false,
      },
    ],
  }
}

/**
 * Write the endpoint without stealing the user's provider: it becomes active
 * only when nothing usable was configured (the built-in default), which is the
 * same rule `resolveProvider` applies to local-first.
 */
/**
 * Write the endpoint of ONE running role. Chat and decision are separate
 * processes on separate ports, so each role owns its own entry and is removed
 * when that process stops; the picker never shows an address nothing answers on.
 */
export function syncLocalRoleEndpoint(info: LocalEndpointInfo, role: LocalRole): void {
  // The decision model is NOT a chat model: it answers typed questions over
  // /v1/systemone, so it must never appear in a model picker. Its endpoint used
  // to be written for the picker's sake; now the router talks to the slot
  // directly (runningInfo + slotKey), and any leftover entry is cleaned up.
  if (role === 'decision') {
    removeLocalRoleEndpoint('decision')
    return
  }
  const settings = readSettings()
  const unconfigured = activeProvider(settings) === 'genspark' || settings.provider === 'genspark'
  const next = upsertCustomEndpoint(settings, localEndpointEntry(info, role), unconfigured)
  const sanitized = sanitizeAiSettings(next)
  if (!sanitized) throw new Error('invalid settings payload for the local endpoint')
  writeJsonAtomic(AI_SETTINGS_PATH(), sanitized, 0o600)
  restrictFileToOwner(AI_SETTINGS_PATH())
  // every editor lives in a WebContentsView, not in a BrowserWindow of its own:
  // BrowserWindow.getAllWindows() would miss all of them, leaving the app panels
  // showing "no model" until the next restart
  for (const contents of webContents.getAllWebContents()) {
    if (!contents.isDestroyed()) contents.send('ai:settings-changed')
  }
}

/** Drop a stopped role's endpoint: its port is gone with the process. */
export function removeLocalRoleEndpoint(role: LocalRole): void {
  const settings = readSettings()
  const id = ROLE_ID[role]
  if (!(settings.customEndpoints ?? []).some((entry) => entry.id === id)) return
  const sanitized = sanitizeAiSettings(removeCustomEndpoint(settings, id))
  if (!sanitized) return
  writeJsonAtomic(AI_SETTINGS_PATH(), sanitized, 0o600)
  restrictFileToOwner(AI_SETTINGS_PATH())
  for (const contents of webContents.getAllWebContents()) {
    if (!contents.isDestroyed()) contents.send('ai:settings-changed')
  }
}

/**
 * A decision model must not sit in the chat endpoint: it answers typed
 * questions, so pointing the chat slot at it produces failures and makes the
 * decision model appear under "local chat" in every model picker. Older builds
 * wrote exactly that; this repairs the settings file once.
 */
export function purgeDecisionFromChatEndpoint(isDecisionModel: (id: string) => boolean): void {
  const settings = readSettings()
  const chat = (settings.customEndpoints ?? []).find((entry) => entry.id === ROLE_ID.chat)
  if (!chat) return
  const suspects = [chat.model, ...(chat.models ?? [])].filter(Boolean)
  if (!suspects.some(isDecisionModel)) return
  const sanitized = sanitizeAiSettings(removeCustomEndpoint(settings, ROLE_ID.chat))
  if (!sanitized) return
  writeJsonAtomic(AI_SETTINGS_PATH(), sanitized, 0o600)
  restrictFileToOwner(AI_SETTINGS_PATH())
  for (const contents of webContents.getAllWebContents()) {
    if (!contents.isDestroyed()) contents.send('ai:settings-changed')
  }
}
