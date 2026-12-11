import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { delimiter, isAbsolute } from 'node:path'
import { decodeChunksUtf8 } from '@easyoffice/electron-utils'
import type { MacroStepOutcome } from '../../../../../packages/macros/src'
import { bundledCliEntry } from '../user-cli'

/**
 * The cli lane: one `easyoffice <args> --json` child per step.
 *
 * The macro vocabulary is bounded on purpose — a user macro may convert, build
 * and read documents, but not open windows, install a CLI or run an arbitrary
 * program. Writes are confined by EASYOFFICE_ALLOWED_ROOTS, computed from the
 * absolute paths the step itself names.
 */

export const MACRO_CLI_COMMANDS: ReadonlySet<string> = new Set([
  'info',
  'convert',
  'create',
  'docs',
  'sheet',
  'slides',
  'pdf',
  'render',
  'merge',
  'guide',
  'capabilities',
])

const MAX_ARGS = 32
const MAX_ARG_CHARS = 1000
const MAX_STDOUT_BYTES = 2 * 1024 * 1024
const MAX_STDERR_BYTES = 256 * 1024
const DEFAULT_TIMEOUT_MS = 120_000
const MAX_TIMEOUT_MS = 600_000

const live = new Map<string, ChildProcessWithoutNullStreams>()

/** Kill the child behind one running step (the renderer's cancel path). */
export function cancelCliStep(requestId: string): void {
  const child = live.get(requestId)
  if (!child) return
  child.kill()
}

export interface CliStepInput {
  args: string[]
  cwd?: string
  roots?: string[]
  /** piped to stdin for commands that read "-" (docs/sheet apply) */
  stdin?: string
}

export function readCliStepInput(input: unknown): CliStepInput {
  if (!input || typeof input !== 'object') throw new Error('cli step needs an input object')
  const raw = input as Record<string, unknown>
  const args = raw.args
  if (!Array.isArray(args) || args.length === 0)
    throw new Error('cli step: args must be a non-empty array')
  if (args.length > MAX_ARGS) throw new Error(`cli step: at most ${MAX_ARGS} args`)
  const clean: string[] = []
  for (const arg of args) {
    if (typeof arg !== 'string' || arg.trim() === '')
      throw new Error('cli step: every arg must be text')
    if (arg.length > MAX_ARG_CHARS) throw new Error('cli step: an arg is too long')
    clean.push(arg)
  }
  const command = clean[0]!
  if (!MACRO_CLI_COMMANDS.has(command)) {
    throw new Error(
      `cli step: "${command}" is not available to macros (allowed: ${[...MACRO_CLI_COMMANDS].join(', ')})`,
    )
  }
  const cwd = typeof raw.cwd === 'string' && isAbsolute(raw.cwd) ? raw.cwd : undefined
  const roots = Array.isArray(raw.roots)
    ? raw.roots.filter((value): value is string => typeof value === 'string' && isAbsolute(value))
    : []
  const stdin = typeof raw.stdin === 'string' ? raw.stdin : undefined
  if (stdin !== undefined && stdin.length > 2_000_000)
    throw new Error('cli step: stdin is too large')
  return { args: clean, ...(cwd ? { cwd } : {}), roots, ...(stdin !== undefined ? { stdin } : {}) }
}

/**
 * Directories the CLI may read/write: ONLY the roots the macro declares. The
 * renderer's host has already checked those against the folder the user picked,
 * so a macro cannot widen its own reach by naming a path in args.
 */
export function allowedRootsForStep(input: CliStepInput): string {
  return [...new Set(input.roots)].join(delimiter)
}

export async function runCliStep(
  requestId: string,
  input: CliStepInput,
  timeoutMs?: number,
): Promise<MacroStepOutcome> {
  const args = input.args.filter((arg) => arg !== '--json')
  const allowedRoots = allowedRootsForStep(input)
  if (!allowedRoots) return { ok: false, error: 'cli step: roots are required' }
  const budget =
    typeof timeoutMs === 'number' && Number.isFinite(timeoutMs)
      ? Math.min(Math.max(1000, Math.floor(timeoutMs)), MAX_TIMEOUT_MS)
      : DEFAULT_TIMEOUT_MS
  return new Promise<MacroStepOutcome>((resolveOutcome) => {
    let child: ChildProcessWithoutNullStreams
    try {
      child = spawn(process.execPath, [bundledCliEntry(), ...args, '--json'], {
        cwd: input.cwd ?? process.cwd(),
        env: {
          ...process.env,
          ELECTRON_RUN_AS_NODE: '1',
          EASYOFFICE_ALLOWED_ROOTS: allowedRoots,
        },
        windowsHide: true,
      })
    } catch (error) {
      resolveOutcome({ ok: false, error: error instanceof Error ? error.message : String(error) })
      return
    }
    live.set(requestId, child)
    const out: Buffer[] = []
    const err: Buffer[] = []
    let outBytes = 0
    let errBytes = 0
    let settled = false
    let killedForOutput = false

    const finish = (outcome: MacroStepOutcome): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      live.delete(requestId)
      resolveOutcome(outcome)
    }

    const timer = setTimeout(() => {
      child.kill()
      finish({ ok: false, error: `step timed out after ${budget} ms` })
    }, budget)

    child.stdout.on('data', (chunk: Buffer) => {
      outBytes += chunk.length
      if (outBytes > MAX_STDOUT_BYTES) {
        killedForOutput = true
        child.kill()
        return
      }
      out.push(chunk)
    })
    child.stderr.on('data', (chunk: Buffer) => {
      errBytes += chunk.length
      if (errBytes > MAX_STDERR_BYTES) return
      err.push(chunk)
    })
    child.on('error', (error) => {
      finish({ ok: false, error: error.message })
    })
    child.on('close', (code) => {
      if (settled) return
      if (killedForOutput) {
        finish({ ok: false, error: 'step output exceeded the limit' })
        return
      }
      const stdout = decodeChunksUtf8(out)
      const stderr = decodeChunksUtf8(err)
      const json = parseJson(stdout)
      const ok = code === 0 && json?.status === 'ok'
      const summary =
        json && 'summary' in json && typeof json.summary === 'string' ? json.summary : undefined
      const errorText =
        json && json.status === 'error'
          ? String((json as { message?: unknown }).message ?? '')
          : stderr.trim().split('\n').filter(Boolean).at(-1)
      const outputPath =
        json && json.status === 'ok' && 'output_path' in json ? json.output_path : undefined
      finish({
        ok,
        changed: ok ? 1 : 0,
        ...(summary ? { summary } : {}),
        output: clip(stdout || stderr),
        ...(ok ? {} : { error: errorText ?? `cli exited with ${code}` }),
        ...(outputPath ? { data: { path: outputPath } } : {}),
      })
    })
    if (input.stdin !== undefined) {
      child.stdin.end(input.stdin)
    } else {
      child.stdin.end()
    }
  })
}

function clip(text: string): string {
  const limit = 32_000
  return text.length > limit ? `${text.slice(0, limit)}\n…(truncated)` : text
}

function parseJson(stdout: string): Record<string, unknown> | undefined {
  const text = stdout.trim()
  if (!text) return undefined
  const lastLine = text.split('\n').filter(Boolean).at(-1) ?? text
  try {
    const parsed: unknown = JSON.parse(lastLine)
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : undefined
  } catch {
    return undefined
  }
}
