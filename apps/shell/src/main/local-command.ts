import { spawn } from 'node:child_process'
import { mkdirSync, realpathSync } from 'node:fs'
import { isAbsolute, relative, resolve } from 'node:path'

export interface LocalCommandResult {
  ok: boolean
  output?: string
  exitCode?: number | null
  timedOut?: boolean
  truncated?: boolean
  cwd?: string
  error?: string
}

const MAX_COMMAND_CHARS = 2_000
const MAX_OUTPUT_CHARS = 20_000
/** shared cap for the preserved start of stdout+stderr */
const HEAD_OUTPUT_CHARS = 10_000
/** rolling tail kept per stream so late errors survive truncation */
const TAIL_OUTPUT_CHARS = 4_000
const DEFAULT_TIMEOUT_MS = 120_000
const MAX_TIMEOUT_MS = 600_000

export function validateLocalCommand(raw: unknown):
  | { ok: true; command: string }
  | { ok: false; error: string } {
  if (typeof raw !== 'string') return { ok: false, error: 'command must be a non-empty string' }
  const command = raw.trim()
  if (!command) return { ok: false, error: 'command must be a non-empty string' }
  if (command.length > MAX_COMMAND_CHARS) return { ok: false, error: `command is longer than ${MAX_COMMAND_CHARS} characters` }
  if (command.includes('\u0000')) return { ok: false, error: 'command contains a null byte' }
  return { ok: true, command }
}

/** Resolve an optional relative subfolder inside the session work dir. */
export function resolveLocalCommandCwd(workDir: string, rawCwd: unknown):
  | { ok: true; cwd: string }
  | { ok: false; error: string } {
  try {
    mkdirSync(workDir, { recursive: true })
    const root = realpathSync(workDir)
    if (rawCwd === undefined || rawCwd === null || rawCwd === '') return { ok: true, cwd: root }
    if (typeof rawCwd !== 'string') return { ok: false, error: 'cwd must be a relative folder name' }
    const clean = rawCwd.trim().replace(/\\/g, '/')
    if (!clean || clean.startsWith('/') || /^[A-Za-z]:/.test(clean)) {
      return { ok: false, error: 'cwd must be a relative folder inside the assistant work folder' }
    }
    const parts = clean.split('/')
    if (parts.some((part) => part === '' || part === '.' || part === '..')) {
      return { ok: false, error: 'cwd must be a relative folder inside the assistant work folder' }
    }
    const target = resolve(root, ...parts)
    const rel = relative(root, target)
    if (rel.startsWith('..') || isAbsolute(rel)) {
      return { ok: false, error: 'cwd must stay inside the assistant work folder' }
    }
    mkdirSync(target, { recursive: true })
    const real = realpathSync(target)
    const realRel = relative(root, real)
    if (realRel.startsWith('..') || isAbsolute(realRel)) {
      return { ok: false, error: 'cwd escapes the assistant work folder' }
    }
    return { ok: true, cwd: real }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}

export function clampCommandTimeout(raw: unknown): number {
  const number = Number(raw)
  if (!Number.isFinite(number)) return DEFAULT_TIMEOUT_MS
  return Math.min(MAX_TIMEOUT_MS, Math.max(1_000, Math.floor(number)))
}

/**
 * Run a user-confirmed shell command in a bounded folder. Output never kills
 * the command: it is truncated to a preserved head plus rolling tails so long
 * builds and installs keep running and late errors stay visible. Only a
 * timeout stops the whole child process tree (taskkill /T on Windows,
 * SIGKILL elsewhere).
 * ponytail: if taskkill itself fails, a force-settle timer ends the IPC call
 * and destroys the pipes; a detached grandchild could still linger until it
 * exits on its own. Upgrade to a Job Object if that edge matters.
 */
export function runLocalCommand(
  command: string,
  options: { cwd: string; timeoutMs?: number },
): Promise<LocalCommandResult> {
  const timeoutMs = clampCommandTimeout(options.timeoutMs)
  return new Promise<LocalCommandResult>((resolvePromise) => {
    let child: ReturnType<typeof spawn>
    try {
      child = spawn(command, {
        shell: true,
        cwd: options.cwd,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...process.env },
      })
    } catch (error) {
      resolvePromise({ ok: false, cwd: options.cwd, error: error instanceof Error ? error.message : String(error) })
      return
    }
    let outHead = ''
    let errHead = ''
    let outTail = ''
    let errTail = ''
    let headChars = 0
    let truncated = false
    let timedOut = false
    let settled = false
    let forceTimer: ReturnType<typeof setTimeout> | null = null
    const finish = (result: Omit<LocalCommandResult, 'output' | 'timedOut' | 'truncated' | 'cwd'>): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (forceTimer) {
        clearTimeout(forceTimer)
        forceTimer = null
      }
      const sections: string[] = []
      if (outHead) sections.push(outHead)
      if (errHead) sections.push(`[stderr]\n${errHead}`)
      if (truncated) {
        if (outTail) sections.push(`[stdout tail]\n${outTail}`)
        if (errTail) sections.push(`[stderr tail]\n${errTail}`)
        sections.push(`[output truncated at ${MAX_OUTPUT_CHARS} characters; kept head and tail]`)
      }
      let output = sections.join('\n')
      if (output.length > MAX_OUTPUT_CHARS) output = output.slice(0, MAX_OUTPUT_CHARS)
      if (timedOut) output += `\n[command timed out after ${Math.round(timeoutMs / 1000)}s and was stopped]`
      const ok = result.exitCode === 0 && !timedOut
      resolvePromise({
        ok,
        output: output || (ok ? '(no output)' : '(no output from the failed command)'),
        exitCode: result.exitCode,
        timedOut,
        truncated,
        cwd: options.cwd,
        ...(result.error ? { error: result.error } : {}),
      })
    }
    const killCh = (): void => {
      try {
        if (process.platform === 'win32' && child.pid) {
          // cmd.exe is the direct child; kill the whole tree so a running
          // grandchild cannot outlive the timeout or hold the cwd open.
          spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
            windowsHide: true,
            stdio: 'ignore',
          })
        } else {
          child.kill('SIGKILL')
        }
      } catch {
        try {
          child.kill()
        } catch {
          // already gone
        }
      }
      // If even the tree kill fails, do not leave the IPC call hanging on a
      // stdout pipe held open by something that survived.
      if (!forceTimer && !settled) {
        forceTimer = setTimeout(() => {
          child.stdout?.destroy()
          child.stderr?.destroy()
          finish({ ok: false, exitCode: null })
        }, 1_500)
      }
    }
    const timer = setTimeout(() => {
      timedOut = true
      killCh()
    }, timeoutMs)
    const collect = (chunk: string, isErr: boolean): void => {
      let rest = String(chunk)
      if (headChars < HEAD_OUTPUT_CHARS && rest.length > 0) {
        const room = HEAD_OUTPUT_CHARS - headChars
        const head = rest.slice(0, room)
        rest = rest.slice(room)
        headChars += head.length
        if (isErr) errHead += head
        else outHead += head
      }
      if (rest.length > 0) {
        truncated = true
        if (isErr) errTail = (errTail + rest).slice(-TAIL_OUTPUT_CHARS)
        else outTail = (outTail + rest).slice(-TAIL_OUTPUT_CHARS)
      }
    }
    child.stdout?.setEncoding('utf8')
    child.stderr?.setEncoding('utf8')
    child.stdout?.on('data', (chunk: string) => collect(chunk, false))
    child.stderr?.on('data', (chunk: string) => collect(chunk, true))
    child.on('error', (error) => {
      finish({ ok: false, exitCode: null, error: error.message })
    })
    child.on('close', (code) => {
      finish({ ok: code === 0 && !timedOut, exitCode: code })
    })
  })
}