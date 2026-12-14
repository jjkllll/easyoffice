import { app, shell } from 'electron'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { LLM_CATALOG } from '../../../../../packages/local-models/src'
import { llmModelsRoot, modelDir } from './download'

/**
 * llama.cpp server lifecycle. The weights are already on disk; this module
 * resolves the executable (bundled per platform, or a user-supplied path),
 * starts one server on a fixed loopback port and reports health, so the
 * settings page can prove "it runs" before the app ever uses it.
 */

const HOST = '127.0.0.1'
const DEFAULT_PORT = 18321
const START_TIMEOUT_MS = 180_000
const VERSION_TIMEOUT_MS = 5_000

export type RuntimeSource = 'bundled' | 'custom' | 'missing'

export interface RuntimeStatus {
  source: RuntimeSource
  /** absolute path that was resolved (empty when missing) */
  path: string
  /** version line reported by the binary, when it answers */
  version: string | null
  running: boolean
  port: number
  modelId: string | null
  /** context window the running server was started with; null when stopped */
  context: number | null
  /** last few lines of stderr, for the failure screen */
  logTail: string[]
  error?: string
}

interface Running {
  child: ChildProcessWithoutNullStreams
  port: number
  apiKey: string
  modelId: string
  modelAlias: string
  /** the context window this server runs with */
  context: number
  logTail: string[]
}

let running: Running | null = null
let config = { execPath: '', port: DEFAULT_PORT }

/**
 * Where the runtime lives: `resources/llama/<platform>-<arch>/` when packaged,
 * or `apps/shell/build/llama/<platform>-<arch>/` in a working tree (that is
 * what tools/fetch-llama-runtime.mjs fills and electron-builder copies).
 */
export function runtimeKey(): string {
  return `${process.platform}-${process.arch}`
}

export function runtimeExeName(): string {
  return process.platform === 'win32' ? 'llama-server.exe' : 'llama-server'
}

/** Where the in-app download puts the runtime: user space, so no admin needed. */
export function userRuntimeDir(): string {
  return join(app.getPath('userData'), 'llama', runtimeKey())
}

export function bundledRuntimePath(): string {
  const name = runtimeKey()
  const exe = runtimeExeName()
  const candidates = [
    // downloaded from the settings page (works in a packaged app, no admin)
    join(userRuntimeDir(), exe),
    join(process.resourcesPath ?? '', 'llama', name, exe),
    // dev: the build folder sits next to the shell app
    join(app.getAppPath(), '..', '..', 'build', 'llama', name, exe),
    join(app.getAppPath(), 'build', 'llama', name, exe),
  ]
  return candidates.find((path) => path && existsSync(path)) ?? ''
}

export function resolveRuntime(execPath: string): RuntimeSource {
  if (execPath && existsSync(execPath)) return 'custom'
  return bundledRuntimePath() ? 'bundled' : 'missing'
}

function runtimeExecutable(): string {
  if (config.execPath && existsSync(config.execPath)) return config.execPath
  return bundledRuntimePath()
}

function versionOf(exe: string): Promise<string | null> {
  return new Promise((resolve) => {
    const child = spawn(exe, ['--version'], { windowsHide: true })
    let out = ''
    const done = (): void => {
      const line = out
        .split('\n')
        .map((l) => l.trim())
        .find((l) => l.length > 0)
      resolve(line ?? null)
    }
    const timer = setTimeout(() => {
      child.kill()
      resolve(null)
    }, VERSION_TIMEOUT_MS)
    child.stdout.on('data', (chunk: Buffer) => {
      out += chunk.toString()
    })
    child.stderr.on('data', (chunk: Buffer) => {
      out += chunk.toString()
    })
    child.on('error', () => {
      clearTimeout(timer)
      resolve(null)
    })
    child.on('close', () => {
      clearTimeout(timer)
      done()
    })
  })
}

export async function runtimeStatus(): Promise<RuntimeStatus> {
  const exe = runtimeExecutable()
  if (!exe) {
    return {
      source: 'missing',
      path: '',
      version: null,
      running: false,
      port: config.port,
      modelId: null,
      context: null,
      logTail: [],
    }
  }
  const status: RuntimeStatus = {
    source: resolveRuntime(config.execPath),
    path: exe,
    version: running ? null : await versionOf(exe),
    running: running !== null,
    port: running?.port ?? config.port,
    modelId: running?.modelId ?? null,
    // the window the running server was started with: what the app must budget
    context: running?.context ?? null,
    logTail: running?.logTail.slice(-8) ?? [],
  }
  return status
}

/** The .gguf this runtime would load: the active model's first installed file. */
export function installedModelFile(modelId: string): string | null {
  const dir = modelDir(modelId)
  try {
    const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8')) as {
      files?: unknown
    }
    const files = Array.isArray(manifest.files)
      ? manifest.files.filter((f): f is string => typeof f === 'string')
      : []
    const gguf = files.find((file) => file.toLowerCase().endsWith('.gguf'))
    if (!gguf) return null
    const path = join(dir, gguf)
    return existsSync(path) ? path : null
  } catch {
    return null
  }
}

/**
 * The API key the server demands and the endpoint declaration carries. It has
 * to survive restarts, or a saved endpoint would stop authenticating after the
 * app relaunches; it is generated once and kept beside the weights (0600).
 */
function apiKey(): string {
  const path = join(app.getPath('userData'), 'models', '.llm-key')
  try {
    const existing = readFileSync(path, 'utf8').trim()
    if (existing.length >= 32) return existing
  } catch {
    // first run
  }
  const key = randomBytes(24).toString('hex')
  mkdirSync(join(app.getPath('userData'), 'models'), { recursive: true })
  writeFileSync(path, key, { encoding: 'utf8', mode: 0o600 })
  return key
}

/** The stable key, for the endpoint declaration the settings page writes. */
export function localApiKey(): string {
  return apiKey()
}

/** Arguments that keep a 16k context inside the memory budget the page showed. */
export function serverArgs(options: {
  modelFile: string
  port: number
  apiKey: string
  alias: string
  context: number
  threads: number
  gpuLayers: number | 'auto'
}): string[] {
  const args = [
    '-m',
    options.modelFile,
    '--host',
    HOST,
    '--port',
    String(options.port),
    '--api-key',
    options.apiKey,
    '-c',
    String(options.context),
    '-a',
    options.alias,
    '--jinja',
    '-t',
    String(options.threads),
  ]
  if (options.gpuLayers !== 'auto') args.push('-ngl', String(options.gpuLayers))
  else args.push('-ngl', '99')
  // the quantized KV cache above requires flash attention, and this llama.cpp
  // build's -fa takes an explicit on|off|auto (a bare `--flash-attn` makes it
  // exit with "expected value for argument")
  args.push('-ctk', 'q8_0', '-ctv', 'q8_0', '--flash-attn', 'on')
  return args
}

async function waitForServer(port: number, apiKey: string, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`http://${HOST}:${port}/v1/models`, {
        headers: { Authorization: `Bearer ${apiKey}` },
        signal: AbortSignal.timeout(3_000),
      })
      if (response.ok) return
    } catch {
      // not listening yet
    }
    await new Promise((resolve) => setTimeout(resolve, 700))
  }
  throw new Error(
    `the server did not answer on port ${port} within ${Math.round(timeoutMs / 1000)}s`,
  )
}

export interface StartOptions {
  modelId: string
  context: number
  threads: number
  gpuLayers: number | 'auto'
  port?: number
}

/** Start llama-server for one installed model; resolves once /v1/models answers. */
export async function startRuntime(options: StartOptions): Promise<{
  baseUrl: string
  apiKey: string
  alias: string
  /** the context window the server was started with (it is the model's, fitted to the machine) */
  context: number
}> {
  if (running) throw new Error(`the local model ${running.modelId} is already running`)
  const exe = runtimeExecutable()
  if (!exe) throw new Error('no llama.cpp runtime found; set its path or install the bundled build')
  const modelFile = installedModelFile(options.modelId)
  if (!modelFile) throw new Error(`model ${options.modelId} is not installed`)
  const spec = LLM_CATALOG.find((entry) => entry.id === options.modelId)
  const alias = spec?.id ?? options.modelId
  const port = options.port ?? config.port
  const key = apiKey()
  const args = serverArgs({
    modelFile,
    port,
    apiKey: key,
    alias,
    context: options.context,
    threads: options.threads,
    gpuLayers: options.gpuLayers,
  })

  mkdirSync(llmModelsRoot(), { recursive: true })
  const child = spawn(exe, args, {
    windowsHide: true,
    cwd: join(app.getPath('userData'), 'models', 'llm'),
  })
  const logTail: string[] = []
  const record = (chunk: Buffer): void => {
    for (const line of chunk.toString().split('\n')) {
      const text = line.trim()
      if (!text) continue
      logTail.push(text)
      if (logTail.length > 40) logTail.shift()
    }
  }
  child.stdout.on('data', record)
  child.stderr.on('data', record)
  let exited: string | null = null
  child.on('exit', (code) => {
    exited = `llama-server exited with code ${code ?? 'null'}`
  })

  running = {
    child,
    port,
    apiKey: key,
    modelId: options.modelId,
    modelAlias: alias,
    context: options.context,
    logTail,
  }
  try {
    await waitForServer(port, key, START_TIMEOUT_MS)
  } catch (error) {
    stopRuntime()
    throw new Error(
      `${error instanceof Error ? error.message : String(error)}${exited ? ` (${exited})` : ''}\n${logTail.slice(-6).join('\n')}`,
      { cause: error },
    )
  }
  return { baseUrl: `http://${HOST}:${port}/v1`, apiKey: key, alias, context: options.context }
}

/** One non-streaming round trip: proves the weights actually answer. */
export async function smokeChat(): Promise<{ ok: boolean; detail: string; tokPerSec?: number }> {
  if (!running) return { ok: false, detail: 'the server is not running' }
  const startedAt = Date.now()
  try {
    const response = await fetch(`http://${HOST}:${running.port}/v1/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${running.apiKey}`,
      },
      body: JSON.stringify({
        model: running.modelAlias,
        messages: [{ role: 'user', content: '用一句话说明你是什么模型。' }],
        max_tokens: 96,
        stream: false,
      }),
      signal: AbortSignal.timeout(120_000),
    })
    const elapsed = ((Date.now() - startedAt) / 1000).toFixed(1)
    if (!response.ok) return { ok: false, detail: `HTTP ${response.status} after ${elapsed}s` }
    const body = (await response.json()) as {
      choices?: Array<{ message?: { content?: string } }>
      usage?: { completion_tokens?: number }
    }
    const text = body.choices?.[0]?.message?.content?.trim() ?? ''
    const tokens = body.usage?.completion_tokens
    const rate =
      tokens && Number(elapsed) > 0 ? ` · ${Math.round(tokens / Number(elapsed))} tok/s` : ''
    return {
      ok: text.length > 0,
      detail: `${elapsed}s${rate} · ${text.slice(0, 100) || 'empty answer'}`,
      ...(tokens && Number(elapsed) > 0 ? { tokPerSec: Math.round(tokens / Number(elapsed)) } : {}),
    }
  } catch (error) {
    return { ok: false, detail: error instanceof Error ? error.message : String(error) }
  }
}

export function stopRuntime(): void {
  const current = running
  running = null
  if (!current) return
  try {
    current.child.kill()
  } catch {
    // already gone
  }
}

export function runningInfo(): { modelId: string; port: number; baseUrl: string } | null {
  if (!running) return null
  return {
    modelId: running.modelId,
    port: running.port,
    baseUrl: `http://${HOST}:${running.port}/v1`,
  }
}

export function setRuntimeConfig(input: { execPath?: string; port?: number }): void {
  if (typeof input.execPath === 'string') config = { ...config, execPath: input.execPath }
  if (typeof input.port === 'number' && input.port >= 1024 && input.port <= 65_535) {
    config = { ...config, port: input.port }
  }
}

/** Which installed model the runtime should load when started without one. */
function activePath(): string {
  return join(app.getPath('userData'), 'models', 'llm', 'active.json')
}

export interface ActiveModelConfig {
  modelId: string
  /** start this model as soon as the app is ready */
  autoStart: boolean
}

export function readActiveConfig(): ActiveModelConfig {
  try {
    const raw = JSON.parse(readFileSync(activePath(), 'utf8')) as {
      modelId?: unknown
      autoStart?: unknown
    }
    return {
      modelId: typeof raw.modelId === 'string' ? raw.modelId : '',
      autoStart: raw.autoStart === true,
    }
  } catch {
    return { modelId: '', autoStart: false }
  }
}

export function readActiveModel(): string {
  return readActiveConfig().modelId
}

/** Remember the autostart switch; the model id stays as it is. */
export function setAutoStart(enabled: boolean): boolean {
  const current = readActiveConfig()
  mkdirSync(join(app.getPath('userData'), 'models', 'llm'), { recursive: true })
  writeFileSync(
    activePath(),
    JSON.stringify({ ...current, autoStart: enabled === true }, null, 2),
    'utf8',
  )
  return enabled === true
}

/** Remember the chosen model; an unknown id is ignored rather than persisted. */
export function setActiveModel(modelId: string): string {
  if (typeof modelId !== 'string' || !/^[a-z0-9]+(?:[.-][a-z0-9]+)*$/.test(modelId)) return ''
  const current = readActiveConfig()
  mkdirSync(join(app.getPath('userData'), 'models', 'llm'), { recursive: true })
  writeFileSync(activePath(), JSON.stringify({ ...current, modelId }, null, 2), 'utf8')
  return modelId
}

/** Real measurements per model, so the recommendation stops guessing. */
function measuredPath(): string {
  return join(app.getPath('userData'), 'models', 'llm', 'measured.json')
}

export function readMeasured(): Record<string, number> {
  try {
    const raw: unknown = JSON.parse(readFileSync(measuredPath(), 'utf8'))
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
    const out: Record<string, number> = {}
    for (const [id, value] of Object.entries(raw as Record<string, unknown>)) {
      if (typeof value === 'number' && Number.isFinite(value) && value > 0) out[id] = value
    }
    return out
  } catch {
    return {}
  }
}

/** Record one measurement; the next recommendation prefers it over the estimate. */
export function recordMeasured(modelId: string, tokPerSec: number): void {
  if (!Number.isFinite(tokPerSec) || tokPerSec <= 0) return
  const next = { ...readMeasured(), [modelId]: Math.round(tokPerSec) }
  mkdirSync(join(app.getPath('userData'), 'models', 'llm'), { recursive: true })
  writeFileSync(measuredPath(), JSON.stringify(next, null, 2), 'utf8')
}

export function runtimeLogTail(): string[] {
  return running?.logTail.slice(-8) ?? []
}

export function openModelsFolder(): void {
  void shell.openPath(join(app.getPath('userData'), 'models'))
}
