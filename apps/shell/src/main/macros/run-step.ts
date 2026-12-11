import { BrowserWindow, dialog, type WebContents } from 'electron'
import type {
  MacroExpandResult,
  MacroPickDirResult,
  MacroStepOutcome,
  MacroStepRequest,
} from '../../../../../packages/macros/src'
import { expandFiles, MAX_FILES } from './glob-files'
import { cancelAiStep, readAiStepInput, runAiStep } from './lane-ai'
import { cancelCliStep, readCliStepInput, runCliStep } from './lane-cli'
import { readFsStepInput, runFsStep } from './lane-fs'

/** Dispatch one renderer-requested lane step; every failure becomes an outcome, never a throw. */
export async function runMacroStep(raw: unknown): Promise<MacroStepOutcome> {
  const request = readRequest(raw)
  try {
    if (request.kind === 'cli') {
      return await runCliStep(request.requestId, readCliStepInput(request.input), request.timeoutMs)
    }
    if (request.kind === 'ai') {
      return await runAiStep(request.requestId, readAiStepInput(request.input), request.timeoutMs)
    }
    return await runFsStep(readFsStepInput(request.input))
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}

function readRequest(raw: unknown): MacroStepRequest {
  if (!raw || typeof raw !== 'object') throw new Error('invalid step request')
  const value = raw as Record<string, unknown>
  if (
    typeof value.requestId !== 'string' ||
    value.requestId.length === 0 ||
    value.requestId.length > 64
  ) {
    throw new Error('invalid step request id')
  }
  if (value.kind !== 'cli' && value.kind !== 'fs' && value.kind !== 'ai') {
    throw new Error('invalid step kind')
  }
  if (!value.input || typeof value.input !== 'object') throw new Error('invalid step input')
  const timeoutMs =
    typeof value.timeoutMs === 'number' && Number.isFinite(value.timeoutMs)
      ? value.timeoutMs
      : undefined
  return {
    requestId: value.requestId,
    kind: value.kind,
    input: value.input as Record<string, unknown>,
    ...(timeoutMs !== undefined ? { timeoutMs } : {}),
  }
}

export function cancelMacroStep(requestId: unknown): void {
  if (typeof requestId !== 'string') return
  cancelCliStep(requestId)
  cancelAiStep(requestId)
}

export function expandMacroFiles(raw: unknown): MacroExpandResult {
  try {
    if (!raw || typeof raw !== 'object') throw new Error('invalid expand request')
    const value = raw as Record<string, unknown>
    if (typeof value.dir !== 'string') throw new Error('dir must be an absolute path')
    if (typeof value.glob !== 'string' || value.glob.length === 0 || value.glob.length > 200) {
      throw new Error('glob must be 1-200 characters')
    }
    const limit =
      typeof value.limit === 'number' && Number.isFinite(value.limit)
        ? Math.min(Math.max(1, Math.floor(value.limit)), MAX_FILES)
        : MAX_FILES
    const outcome = expandFiles(value.dir, value.glob, limit)
    return { ok: true, files: outcome.files, truncated: outcome.truncated }
  } catch (error) {
    return {
      ok: false,
      files: [],
      error: error instanceof Error ? error.message : String(error),
    }
  }
}

export async function pickMacroDir(sender: WebContents): Promise<MacroPickDirResult> {
  const window = BrowserWindow.fromWebContents(sender)
  const result = window
    ? await dialog.showOpenDialog(window, { properties: ['openDirectory', 'createDirectory'] })
    : await dialog.showOpenDialog({ properties: ['openDirectory', 'createDirectory'] })
  if (result.canceled || result.filePaths.length === 0) return { ok: false }
  return { ok: true, path: result.filePaths[0] }
}
