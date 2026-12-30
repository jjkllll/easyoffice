import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

/** User-controlled switches for the home AI assistant itself. */
export interface AssistantSettings {
  /** master switch for run_local_command; on by default, each command still asks */
  allowLocalCommand: boolean
}

export const DEFAULT_ASSISTANT_SETTINGS: AssistantSettings = { allowLocalCommand: true }

export function assistantSettingsPath(userDataDir: string): string {
  return join(userDataDir, 'assistant-settings.json')
}

export function getAssistantSettings(path: string): AssistantSettings {
  try {
    if (!existsSync(path)) return { ...DEFAULT_ASSISTANT_SETTINGS }
    const parsed: unknown = JSON.parse(readFileSync(path, 'utf8'))
    if (!parsed || typeof parsed !== 'object') return { ...DEFAULT_ASSISTANT_SETTINGS }
    const raw = parsed as Record<string, unknown>
    return { allowLocalCommand: raw.allowLocalCommand === true }
  } catch {
    return { ...DEFAULT_ASSISTANT_SETTINGS }
  }
}

export function setAssistantSettings(path: string, patch: unknown): AssistantSettings {
  const current = getAssistantSettings(path)
  const next: AssistantSettings = { ...current }
  if (patch && typeof patch === 'object') {
    const raw = patch as Record<string, unknown>
    if (typeof raw.allowLocalCommand === 'boolean') next.allowLocalCommand = raw.allowLocalCommand
  }
  try {
    mkdirSync(dirname(path), { recursive: true })
    const temp = `${path}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`
    writeFileSync(temp, JSON.stringify(next, null, 2), { encoding: 'utf8', mode: 0o600 })
    renameSync(temp, path)
  } catch {
    // persistence is best-effort; the in-memory value still reflects the patch
  }
  return next
}