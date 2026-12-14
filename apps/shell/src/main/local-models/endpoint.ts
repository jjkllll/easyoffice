import { app, webContents } from 'electron'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  activeProvider,
  defaultAiSettings,
  resolveAiSettings,
  sanitizeAiSettings,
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
}

const AI_SETTINGS_PATH = (): string => join(app.getPath('userData'), 'ai-settings.json')

function readSettings(): AiSettings {
  try {
    return resolveAiSettings(
      JSON.parse(readFileSync(AI_SETTINGS_PATH(), 'utf8')) as Partial<AiSettings>,
      defaultAiSettings(),
    )
  } catch {
    return defaultAiSettings()
  }
}

/** Declarations a local server needs; without them a request turns into a 400. */
export function localEndpointEntry(info: LocalEndpointInfo): {
  id: string
  name: string
  baseUrl: string
  apiKey: string
  model: string
  api: 'openai-compatible'
  idleTimeoutMs: number
  compat: { vision: boolean }
  models: string[]
  modelProfiles: Array<{ id: string; contextWindow: number; maxTokens: number; vision: boolean }>
} {
  return {
    id: LOCAL_ENDPOINT_ID,
    name: 'Local model (llama.cpp)',
    baseUrl: info.baseUrl,
    apiKey: info.apiKey,
    model: info.model,
    api: 'openai-compatible',
    idleTimeoutMs: 120_000,
    compat: { vision: false },
    // the picker reads `models` before any probe, so the running model is
    // selectable the moment the endpoint appears
    models: [info.model],
    modelProfiles: [{ id: info.model, contextWindow: 16_384, maxTokens: 4_096, vision: false }],
  }
}

/**
 * Write the endpoint without stealing the user's provider: it becomes active
 * only when nothing usable was configured (the built-in default), which is the
 * same rule `resolveProvider` applies to local-first.
 */
export function syncLocalEndpoint(info: LocalEndpointInfo): void {
  const settings = readSettings()
  const next = upsertCustomEndpoint(
    settings,
    localEndpointEntry(info),
    activeProvider(settings) === 'genspark' || settings.provider === 'genspark',
  )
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
