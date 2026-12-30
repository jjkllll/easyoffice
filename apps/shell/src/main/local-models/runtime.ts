import { app, shell } from 'electron'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { promisify } from 'node:util'
import {
  SYSTEMONE_LIMITS,
  buildSystemOneRequest,
  systemOneBytes,
  type SystemOneQuestion,
} from '@easyoffice/local-models'
import runtimeManifest from '../../../../../tools/llama-runtime.json'
import { cudaSupport, cudaVersionAtLeast, pickCudaGpuVariant } from '../cuda-support'
import { cudaRuntimeEntry } from '../cuda-runtime'
import { cachedRuntimePackages } from './cloud-catalog'
import { activeEmbeddingCatalog, activeLlmCatalog } from './cloud-catalog'
import { activeConfigPath, llmModelsRoot, modelWeightFile } from './download'
import { readLanConfig, type LanLlmService } from './lan-config'
import { nativeRuntimeEnv, windowsExitHint } from '../native-env'
import {
  ephemeralFreePort,
  isOwnedLlamaServerCommand,
  listeningPid,
  portFree,
  processCommandLine,
  terminatePid,
} from './port-guard'

/**
 * llama.cpp server lifecycle. The weights are already on disk; this module
 * resolves the executable (bundled per platform, or a user-supplied path),
 * starts one server on a fixed loopback port and reports health, so the
 * settings page can prove "it runs" before the app ever uses it.
 */

const execFileAsync = promisify(execFile)
const HOST = '127.0.0.1'
/** Llama-server slots for the chat role (1 = serial; 2+ = concurrent requests). */
export const DEFAULT_PARALLEL_SLOTS = 2
export const MAX_PARALLEL_SLOTS = 8
/** Every llama-server slot the app can run; embedding is a separate slot. */
export type RuntimeRole = 'chat' | 'decision' | 'embedding'
/** Reserved band. LLM slots avoid 18322–18324 (speech / cutout / image). */
const ROLE_PORTS: Record<RuntimeRole, number[]> = {
  chat: [18321, 18326, 18327],
  decision: [18325],
  embedding: [18328, 18329],
}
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
  /** which slots are up right now; a chip is per-slot, so both can be true */
  roles: RuntimeRole[]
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
  /** kept so a LAN-share rebind can restart the same configuration */
  threads: number
  gpuLayers: number | 'auto'
  /** chat, decision and embedding are separate slots */
  role: RuntimeRole
  /** started by auto-start or a lazy router warm-up, so a manual start may evict it */
  autoStarted: boolean
  logTail: string[]
}

/** One process per role; chat, decision and embedding run side by side. */
const slots = new Map<RuntimeRole, Running>()
interface RuntimeConfig {
  execPath: string
  port: number
}
let config: RuntimeConfig | null = null

function runtimeConfigPath(): string {
  return join(app.getPath('userData'), 'local-models', 'runtime.json')
}

/** Runtime path/port survive restarts: the settings page has an explicit Save. */
function readRuntimeConfig(): RuntimeConfig {
  if (config) return config
  const fallback: RuntimeConfig = { execPath: '', port: DEFAULT_PORT }
  try {
    const raw = JSON.parse(readFileSync(runtimeConfigPath(), 'utf8')) as {
      execPath?: unknown
      port?: unknown
    }
    config = {
      execPath: typeof raw.execPath === 'string' ? raw.execPath : '',
      port:
        typeof raw.port === 'number' && raw.port >= 1024 && raw.port <= 65_535
          ? raw.port
          : DEFAULT_PORT,
    }
  } catch {
    config = fallback
  }
  return config
}

function writeRuntimeConfig(next: RuntimeConfig): void {
  config = next
  try {
    const dir = join(app.getPath('userData'), 'local-models')
    mkdirSync(dir, { recursive: true })
    writeFileSync(
      runtimeConfigPath(),
      JSON.stringify({ execPath: next.execPath, port: next.port }, null, 2),
      'utf8',
    )
  } catch {
    // an unwritable settings file must not break the running app
  }
}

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

/** Separate user-space directory for the optional CUDA llama-server build. */
export function userCudaRuntimeDir(): string {
  return join(app.getPath('userData'), 'llama', `${runtimeKey()}-cuda`)
}

export function bundledRuntimePath(): string {
  const name = runtimeKey()
  const exe = runtimeExeName()
  const candidates = [
    // optional CUDA build: preferred when present, falls back to Vulkan/CPU below
    join(userCudaRuntimeDir(), exe),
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

/**
 * When the CUDA llama-server build is selected, pin it to the GPU that matches
 * the installed CUDA package and has the most memory. llama-server otherwise
 * spreads work across every visible GPU by default.
 */
async function cudaDeviceForRuntime(exe: string): Promise<string | undefined> {
  if (!exe.startsWith(userCudaRuntimeDir())) return undefined
  const key = runtimeKey()
  const cloudVariants = cachedRuntimePackages()?.cuda?.llama?.[key]
  const manifestVariants = (
    runtimeManifest.platforms as Record<
      string,
      { cuda?: Array<{ minSm?: number; maxSm?: number }> } | undefined
    >
  )[key]?.cuda
  const variants =
    Array.isArray(cloudVariants) && cloudVariants.length > 0
      ? cloudVariants.map((entry) => ({ minSm: entry.minSm, maxSm: entry.maxSm }))
      : manifestVariants
  const libs = cudaRuntimeEntry()
  if (!variants?.length || !libs) return undefined
  const info = await cudaSupport()
  if (!cudaVersionAtLeast(info.driverCudaVersion, libs.minCuda)) return undefined
  const pick = pickCudaGpuVariant(info.gpus, variants)
  if (!pick) return undefined
  try {
    const listed = await execFileAsync(exe, ['--list-devices'], {
      timeout: 8_000,
      windowsHide: true,
      env: nativeRuntimeEnv(),
    })
    for (const line of `${listed.stdout}\n${listed.stderr}`.split(/\r?\n/)) {
      const match = /^\s*(CUDA\d+):\s*(.+?)(?:\s+\([^)]*\))?\s*$/.exec(line)
      if (!match) continue
      const description = match[2]!.trim()
      if (
        description === pick.gpu.name ||
        description.includes(pick.gpu.name) ||
        pick.gpu.name.includes(description)
      ) {
        return match[1]!
      }
    }
  } catch {
    // device listing failed: let llama-server use its own default
  }
  return undefined
}

function runtimeExecutable(): string {
  const cfg = readRuntimeConfig()
  if (cfg.execPath && existsSync(cfg.execPath)) return cfg.execPath
  return bundledRuntimePath()
}

/** Turn a native process exit into a readable cause, including Windows NTSTATUS codes. */
export function describeRuntimeExit(code: number | null, signal?: NodeJS.Signals | null): string {
  if (code === null) {
    return 'llama-server exited before answering' + (signal ? ' (' + signal + ')' : '')
  }
  const unsigned = code >>> 0
  const hex = '0x' + unsigned.toString(16).toUpperCase().padStart(8, '0')
  const hint = windowsExitHint(unsigned)
  return 'llama-server exited with code ' + code + ' (' + hex + ')' + (hint ? ' — ' + hint : '')
}

/** True when the configured (custom or bundled) llama.cpp executable is present. */
export function runtimeAvailable(): boolean {
  return Boolean(runtimeExecutable())
}

function versionOf(exe: string): Promise<string | null> {
  return new Promise((resolve) => {
    const child = spawn(exe, ['--version'], { windowsHide: true, env: nativeRuntimeEnv() })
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
  const cfg = readRuntimeConfig()
  const exe = runtimeExecutable()
  if (!exe) {
    return {
      source: 'missing',
      path: '',
      version: null,
      running: false,
      roles: [],
      port: cfg.port,
      modelId: null,
      context: null,
      logTail: [],
    }
  }
  const status: RuntimeStatus = {
    source: resolveRuntime(cfg.execPath),
    path: exe,
    version: slots.size > 0 ? null : await versionOf(exe),
    running: slots.size > 0,
    roles: [...slots.keys()],
    port: [...slots.values()][0]?.port ?? cfg.port,
    modelId: [...slots.values()][0]?.modelId ?? null,
    // the window the running server was started with: what the app must budget
    context: [...slots.values()][0]?.context ?? null,
    logTail: [...slots.values()][0]?.logTail.slice(-8) ?? [],
  }
  return status
}

/** The .gguf this runtime would load (downloaded under the model dir or imported by absolute path). */
export function installedModelFile(modelId: string): string | null {
  return modelWeightFile(modelId)
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/**
 * A llama-server left behind by an earlier EasyOffice instance (crash, killed
 * main process, dev reload) still holds its reserved port. When the listener
 * is verifiably our own runtime for this role's port and API key, stop it so
 * the port can be reused instead of turning startup into a hard failure.
 */
async function reclaimStalePort(port: number, key: string): Promise<boolean> {
  // Never touch a slot this process currently owns.
  if ([...slots.values()].some((slot) => slot.port === port)) return false
  const pid = listeningPid(port)
  if (!pid || pid === process.pid) return false
  const commandLine = processCommandLine(pid)
  if (!commandLine || !isOwnedLlamaServerCommand(commandLine, port, key)) return false
  terminatePid(pid)
  const deadline = Date.now() + 2_500
  while (Date.now() < deadline) {
    await sleep(150)
    if (await portFree(port)) return true
  }
  terminatePid(pid, true)
  await sleep(300)
  return portFree(port)
}

/**
 * First free port for one role. A port taken by something else is not a fatal
 * error: the runtime moves to the next slot (then an OS-assigned port) and the
 * endpoint is written with the port it actually bound, so the picker keeps
 * working. A busy port that belongs to our own orphaned llama-server is
 * reclaimed first.
 */
export async function pickPort(role: RuntimeRole, preferred?: number): Promise<number> {
  const candidates = Array.from(
    new Set([...(preferred !== undefined ? [preferred] : []), ...ROLE_PORTS[role]]),
  )
  const key = apiKey()
  for (const port of candidates) {
    if (await portFree(port)) return port
    if (await reclaimStalePort(port, key)) {
      console.warn('[local-models] reclaimed a stale llama-server on port ' + port + ' for ' + role)
      return port
    }
  }
  const fallback = await ephemeralFreePort()
  if (fallback !== null) return fallback
  throw new Error(
    'no free port for ' + role + ' (tried ' + candidates.join(', ') + ' and an ephemeral port)',
  )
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
  /** 0.0.0.0 when LAN sharing is on; loopback otherwise */
  host?: string
  /** llama-server parallel slots; each slot gets options.context tokens and KV grows with it */
  parallel?: number
  /** embedding slot: --embedding + --pooling + --embd-normalize (no chat-only flags) */
  embedding?: boolean
  pooling?: 'none' | 'mean' | 'cls' | 'last' | 'rank'
  /** explicit CUDA device (e.g. CUDA1) for a multi-GPU machine */
  device?: string
}): string[] {
  const parallel =
    typeof options.parallel === 'number' && Number.isFinite(options.parallel)
      ? Math.min(MAX_PARALLEL_SLOTS, Math.max(1, Math.round(options.parallel)))
      : 1
  const args = [
    '-m',
    options.modelFile,
    '--host',
    options.host ?? HOST,
    '--port',
    String(options.port),
    '--api-key',
    options.apiKey,
    '-c',
    String(options.context * parallel),
    '-a',
    options.alias,
    '-t',
    String(options.threads),
  ]
  if (options.device) args.push('-dev', options.device)
  if (options.gpuLayers !== 'auto') args.push('-ngl', String(options.gpuLayers))
  else args.push('-ngl', '99')
  if (options.embedding) {
    // Dedicated embedding models need the embedding mode and an explicit
    // pooling type; llama-server already emits normalised vectors at level 2,
    // stated here so a runtime default change cannot silently alter cosine.
    args.push('--embedding', '--pooling', options.pooling ?? 'last', '--embd-normalize', '2')
    return args
  }
  args.push('--jinja')
  if (parallel > 1) args.push('--parallel', String(parallel))
  // the quantized KV cache above requires flash attention, and this llama.cpp
  // build's -fa takes an explicit on|off|auto (a bare `--flash-attn` makes it
  // exit with "expected value for argument")
  args.push('-ctk', 'q8_0', '-ctv', 'q8_0', '--flash-attn', 'on')
  return args
}

async function waitForServer(
  port: number,
  apiKey: string,
  timeoutMs: number,
  failure?: () => string | null,
): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const failed = failure?.()
    if (failed) throw new Error(failed)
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

/** Errors that point at GPU/backend init rather than a bad model or port; these may recover on CPU. */
function looksLikeGpuFailure(text: string): boolean {
  return /(vulkan|cuda|rocm|metal|gpu|device|backend|offload|out of memory|failed to allocate)/i.test(
    text,
  )
}

export interface StartOptions {
  modelId: string
  context: number
  threads: number
  gpuLayers: number | 'auto'
  port?: number
  /** chat, decision and embedding are separate slots with separate endpoints */
  role?: RuntimeRole
  /** set for launch auto-start / lazy decision warm-up (eligible for memory eviction) */
  autoStarted?: boolean
}

/** Set by the IPC layer so every start path (UI, auto-start, test, router) shares the same memory check. */
let startMemoryGuard:
  ((modelId: string, context: number) => Promise<string | null> | string | null) | null = null

export function setStartMemoryGuard(
  guard: ((modelId: string, context: number) => Promise<string | null> | string | null) | null,
): void {
  startMemoryGuard = guard
}

/** Set by the IPC layer to turn gpuLayers:'auto' into a safe decision from the machine profile. */
let autoGpuLayers: ((modelId: string) => Promise<number> | number) | null = null

export function setAutoGpuLayers(fn: ((modelId: string) => Promise<number> | number) | null): void {
  autoGpuLayers = fn
}

export function runningSlots(): Array<{
  role: RuntimeRole
  modelId: string
  context: number
}> {
  return [...slots.values()].map((slot) => ({
    role: slot.role,
    modelId: slot.modelId,
    context: slot.context,
  }))
}

/** Start llama-server for one installed model; resolves once /v1/models answers. */
export async function startRuntime(options: StartOptions): Promise<{
  baseUrl: string
  apiKey: string
  alias: string
  /** the context window the server was started with (it is the model's, fitted to the machine) */
  context: number
  /** an auto-started slot stopped to make room for this one */
  evicted?: RuntimeRole
}> {
  const role = options.role ?? 'chat'
  if (slots.has(role)) {
    throw new Error(`the ${role} slot already runs ${slots.get(role)!.modelId}`)
  }
  const exe = runtimeExecutable()
  if (!exe) throw new Error('no llama.cpp runtime found; set its path or install the bundled build')
  const modelFile = installedModelFile(options.modelId)
  if (!modelFile) throw new Error(`model ${options.modelId} is not installed`)
  // The chat role can serve several requests at once; the decision slot stays serial.
  const parallel = role === 'chat' ? concurrencySlots() : 1
  const totalContext = options.context * parallel
  let evicted: RuntimeRole | undefined
  if (startMemoryGuard) {
    let problem = await startMemoryGuard(options.modelId, totalContext)
    if (problem) {
      const other = [...slots.values()].find((slot) => slot.role !== role)
      if (other?.autoStarted) {
        stopRole(other.role)
        evicted = other.role
        problem = await startMemoryGuard(options.modelId, totalContext)
      }
    }
    if (problem) throw new Error(problem)
  }
  const spec =
    role === 'embedding'
      ? activeEmbeddingCatalog().find((entry) => entry.id === options.modelId)
      : activeLlmCatalog().find((entry) => entry.id === options.modelId)
  const alias = spec?.id ?? options.modelId
  let port = await pickPort(role, options.port)
  const key = apiKey()
  let gpuLayers = options.gpuLayers
  if (gpuLayers === 'auto' && autoGpuLayers) {
    const resolved = await autoGpuLayers(options.modelId)
    if (typeof resolved === 'number') gpuLayers = resolved
  }
  let layersToUse = gpuLayers
  let lastFailure = ''
  let gpuRetried = false
  let portRetried = false
  const cudaDevice = await cudaDeviceForRuntime(exe)
  mkdirSync(llmModelsRoot(), { recursive: true })
  for (let attempt = 0; attempt < 3; attempt++) {
    const args = serverArgs({
      modelFile,
      port,
      apiKey: key,
      alias,
      context: options.context,
      threads: options.threads,
      gpuLayers: layersToUse,
      host: role === 'chat' && readLanConfig().llmShare ? '0.0.0.0' : HOST,
      parallel,
      embedding: role === 'embedding',
      pooling: spec?.embedding?.pooling,
      ...(cudaDevice ? { device: cudaDevice } : {}),
    })
    const child = spawn(exe, args, {
      windowsHide: true,
      cwd: llmModelsRoot(),
      env: nativeRuntimeEnv(),
    })
    const logTail: string[] = []
    const sink = (chunk: Buffer): void => {
      for (const line of chunk.toString().split('\n')) {
        const text = line.trim()
        if (!text) continue
        logTail.push(text)
        if (logTail.length > 40) logTail.shift()
      }
    }
    child.stdout.on('data', sink)
    child.stderr.on('data', sink)
    let exited: string | null = null
    let spawnError: string | null = null
    child.on('error', (error) => {
      spawnError = `llama-server failed to start: ${error.message}`
      exited = spawnError
      if (slots.get(role)?.child === child) slots.delete(role)
    })
    child.on('exit', (code) => {
      exited = describeRuntimeExit(code)
      // a crashed slot must not keep blocking its role
      if (slots.get(role)?.child === child) slots.delete(role)
    })

    const record: Running = {
      child,
      port,
      apiKey: key,
      modelId: options.modelId,
      modelAlias: alias,
      context: options.context,
      threads: options.threads,
      gpuLayers: layersToUse,
      role,
      autoStarted: options.autoStarted === true,
      logTail,
    }
    slots.set(role, record)
    try {
      // an immediate process exit fails fast instead of waiting for the full timeout
      await waitForServer(port, key, START_TIMEOUT_MS, () => spawnError ?? exited)
      return {
        baseUrl: `http://${HOST}:${port}/v1`,
        apiKey: key,
        alias,
        context: options.context,
        ...(evicted ? { evicted } : {}),
      }
    } catch (error) {
      const errorText = error instanceof Error ? error.message : String(error)
      lastFailure = `${errorText}${exited && exited !== errorText ? ` (${exited})` : ''}\n${logTail.slice(-6).join('\n')}`
      const gpuAttemptFailed = looksLikeGpuFailure(
        `${errorText} ${exited ?? ''} ${logTail.join(' ')}`,
      )
      stopRole(role)
      const portConflict =
        /address already in use|EADDRINUSE|failed to bind|could not bind|bind failed/i.test(
          `${errorText} ${exited ?? ''} ${logTail.join(' ')}`,
        )
      let retry = false
      if (!portRetried && portConflict) {
        // another process took the port between the probe and the bind
        portRetried = true
        port = await pickPort(role)
        retry = true
      }
      if (!gpuRetried && layersToUse !== 0 && gpuAttemptFailed) {
        // Vulkan/CUDA init or model load on the GPU failed: retry once on CPU.
        gpuRetried = true
        layersToUse = 0
        retry = true
      }
      if (retry) continue
      throw new Error(lastFailure, { cause: error })
    }
  }
  throw new Error(lastFailure || 'llama-server failed to start')
}

/** One non-streaming round trip: proves the weights actually answer. */
export async function smokeChat(): Promise<{ ok: boolean; detail: string; tokPerSec?: number }> {
  const running = slots.get('chat') ?? [...slots.values()][0]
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

/** The messages a manual local-model test sends: the user's text only, no system prompt. */
export function testChatMessages(message: string): Array<{ role: 'user'; content: string }> {
  return [{ role: 'user', content: message }]
}

/** One non-streaming chat request with only the user's message (no system prompt). */
export async function testChat(
  message: string,
): Promise<{ ok: boolean; detail: string; reply: string; tokPerSec?: number }> {
  const running = slots.get('chat') ?? [...slots.values()][0]
  if (!running) return { ok: false, detail: 'the server is not running', reply: '' }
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
        // No system prompt: the dialog tests exactly the message the user typed.
        messages: testChatMessages(message),
        max_tokens: 512,
        stream: false,
      }),
      signal: AbortSignal.timeout(120_000),
    })
    const elapsed = ((Date.now() - startedAt) / 1000).toFixed(1)
    if (!response.ok) {
      return { ok: false, detail: `HTTP ${response.status} after ${elapsed}s`, reply: '' }
    }
    const body = (await response.json()) as {
      choices?: Array<{ message?: { content?: string; reasoning_content?: string } }>
      usage?: { completion_tokens?: number }
    }
    const messageBody = body.choices?.[0]?.message
    const reply = (messageBody?.content ?? messageBody?.reasoning_content ?? '').trim()
    const tokens = body.usage?.completion_tokens
    const rate =
      tokens && Number(elapsed) > 0 ? ` · ${Math.round(tokens / Number(elapsed))} tok/s` : ''
    return {
      ok: reply.length > 0,
      detail: `${elapsed}s${rate} · ${reply.slice(0, 100) || 'empty answer'}`,
      reply,
      ...(tokens && Number(elapsed) > 0 ? { tokPerSec: Math.round(tokens / Number(elapsed)) } : {}),
    }
  } catch (error) {
    return {
      ok: false,
      detail: error instanceof Error ? error.message : String(error),
      reply: '',
    }
  }
}

export interface SystemOneProbeResult {
  ok: boolean
  detail: string
  elapsedMs: number
  answers?: Record<
    string,
    {
      choice?: string
      probabilities?: Record<string, number>
      confidence?: number
      noul?: number
    }
  >
  usage?: { input_tokens?: number; output_tokens?: number }
}

/**
 * POST /v1/systemone with retries. A just-started server answers 503 while it
 * is still loading/priming, so retry until the deadline and keep the response
 * body in the error so the UI can say why it failed.
 */
export async function sendSystemOne(
  state: unknown,
  questions: Record<string, SystemOneQuestion>,
  timeoutMs = 60_000,
): Promise<SystemOneProbeResult> {
  const running = slots.get('decision') ?? [...slots.values()][0]
  if (!running) return { ok: false, detail: 'the server is not running', elapsedMs: 0 }
  const startedAt = Date.now()
  const deadline = startedAt + Math.max(1_000, timeoutMs)
  let payload: string
  try {
    const request = buildSystemOneRequest(state, questions)
    if (systemOneBytes(request) > SYSTEMONE_LIMITS.routingBytes) {
      return { ok: false, detail: 'request is over the decision prompt budget', elapsedMs: 0 }
    }
    payload = JSON.stringify(request)
  } catch (error) {
    return {
      ok: false,
      detail: error instanceof Error ? error.message : String(error),
      elapsedMs: 0,
    }
  }
  let lastDetail = 'no response'
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`http://${HOST}:${running.port}/v1/systemone`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${running.apiKey}`,
        },
        body: payload,
        signal: AbortSignal.timeout(Math.max(1_000, deadline - Date.now())),
      })
      const elapsedMs = Date.now() - startedAt
      if (!response.ok) {
        const text = (await response.text().catch(() => '')).slice(0, 240).replace(/\s+/g, ' ')
        lastDetail = `HTTP ${response.status} after ${(elapsedMs / 1000).toFixed(1)}s${text ? ': ' + text : ''}`
        // 503 while the model is still loading/priming: retry until the deadline
        if (response.status === 503 && Date.now() + 800 < deadline) {
          await new Promise((resolve) => setTimeout(resolve, 700))
          continue
        }
        return { ok: false, detail: lastDetail, elapsedMs }
      }
      const body = (await response.json()) as {
        answers?: Record<
          string,
          {
            choice?: unknown
            probabilities?: unknown
            confidence?: unknown
            noul?: unknown
          }
        >
        usage?: { input_tokens?: unknown; output_tokens?: unknown }
      }
      const answers: NonNullable<SystemOneProbeResult['answers']> = {}
      for (const [id, raw] of Object.entries(body.answers ?? {})) {
        if (!raw || typeof raw !== 'object') continue
        const entry: NonNullable<SystemOneProbeResult['answers']>[string] = {}
        if (typeof raw.choice === 'string') entry.choice = raw.choice
        if (typeof raw.confidence === 'number') entry.confidence = raw.confidence
        if (typeof raw.noul === 'number') entry.noul = raw.noul
        if (raw.probabilities && typeof raw.probabilities === 'object') {
          const probs: Record<string, number> = {}
          for (const [option, value] of Object.entries(
            raw.probabilities as Record<string, unknown>,
          )) {
            if (typeof value === 'number') probs[option] = value
          }
          entry.probabilities = probs
        }
        answers[id] = entry
      }
      const usage = {
        ...(typeof body.usage?.input_tokens === 'number'
          ? { input_tokens: body.usage.input_tokens }
          : {}),
        ...(typeof body.usage?.output_tokens === 'number'
          ? { output_tokens: body.usage.output_tokens }
          : {}),
      }
      const modeAnswer = answers.mode
      const topMode = modeAnswer?.choice
        ? modeAnswer.choice
        : modeAnswer?.probabilities
          ? Object.entries(modeAnswer.probabilities).sort((a, b) => b[1] - a[1])[0]?.[0]
          : undefined
      const parts = [`${(elapsedMs / 1000).toFixed(1)}s`]
      if (topMode) parts.push(`mode=${topMode}`)
      if (modeAnswer?.confidence !== undefined) {
        parts.push(`confidence=${Math.round(modeAnswer.confidence * 100)}%`)
      }
      if (usage.input_tokens !== undefined) parts.push(`${usage.input_tokens} tok`)
      return {
        ok: true,
        detail: parts.join(' · '),
        elapsedMs,
        answers,
        ...(Object.keys(usage).length > 0 ? { usage } : {}),
      }
    } catch (error) {
      const elapsedMs = Date.now() - startedAt
      lastDetail = error instanceof Error ? error.message : String(error)
      if (Date.now() + 800 < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 700))
        continue
      }
      return { ok: false, detail: lastDetail, elapsedMs }
    }
  }
  return { ok: false, detail: lastDetail, elapsedMs: Date.now() - startedAt }
}

/**
 * Ask the running server one typed question. Proving the decision protocol
 * works is different from proving chat works, and for kev/laya/lev it is the
 * only meaningful check.
 */
export async function probeSystemOne(timeoutMs = 60_000): Promise<{ ok: boolean; detail: string }> {
  const result = await sendSystemOne(
    'The user asked: is this local model working?',
    { ok: { type: 'noul', instructions: 'Is the statement positive?' } },
    timeoutMs,
  )
  if (!result.ok) return { ok: false, detail: result.detail }
  const p = result.answers?.ok?.noul
  return {
    ok: typeof p === 'number',
    detail: `${(result.elapsedMs / 1000).toFixed(1)}s · ${result.usage?.input_tokens ?? 0} tok · p(ok)=${typeof p === 'number' ? p.toFixed(2) : '?'}`,
  }
}

/**
 * Embed a batch of texts through the running embedding slot. The vectors are
 * returned as the server emitted them (Qwen3's runtime is started with
 * --embd-normalize 2; callers still normalise defensively before storing).
 */
export async function embedTexts(
  texts: readonly string[],
  timeoutMs = 120_000,
): Promise<{ vectors: Float32Array[]; dims: number; modelId: string; alias: string }> {
  const running = slots.get('embedding')
  if (!running) throw new Error('the embedding slot is not running')
  if (texts.length === 0)
    return { vectors: [], dims: 0, modelId: running.modelId, alias: running.modelAlias }
  const response = await fetch(`http://${HOST}:${running.port}/v1/embeddings`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${running.apiKey}`,
    },
    body: JSON.stringify({ model: running.modelAlias, input: [...texts] }),
    signal: AbortSignal.timeout(Math.max(1, timeoutMs)),
  })
  if (!response.ok) throw new Error(`embedding request failed: HTTP ${response.status}`)
  const body = (await response.json()) as { data?: Array<{ embedding?: unknown; index?: unknown }> }
  const rows = Array.isArray(body.data) ? [...body.data] : []
  if (rows.length !== texts.length) {
    throw new Error(`embedding response has ${rows.length} rows for ${texts.length} inputs`)
  }
  rows.sort((a, b) => Number(a.index ?? 0) - Number(b.index ?? 0))
  const vectors: Float32Array[] = []
  let dims = 0
  for (const row of rows) {
    if (!Array.isArray(row.embedding) || row.embedding.length === 0) {
      throw new Error('embedding response row has no vector')
    }
    const values = row.embedding.map(Number)
    if (values.some((value) => !Number.isFinite(value))) {
      throw new Error('embedding response contains a non-finite value')
    }
    if (dims === 0) dims = values.length
    else if (dims !== values.length) throw new Error('embedding response rows differ in length')
    vectors.push(Float32Array.from(values))
  }
  return { vectors, dims, modelId: running.modelId, alias: running.modelAlias }
}

export interface EmbeddingProbeResult {
  ok: boolean
  detail: string
  dims?: number
  norm?: number
}

/** One tiny round trip: proves /v1/embeddings answers with finite, unit vectors. */
export async function probeEmbedding(timeoutMs = 60_000): Promise<EmbeddingProbeResult> {
  const running = slots.get('embedding')
  if (!running) return { ok: false, detail: 'the embedding server is not running' }
  const startedAt = Date.now()
  try {
    const { vectors, dims } = await embedTexts(['知识库检索测试', 'hello world'], timeoutMs)
    const elapsed = ((Date.now() - startedAt) / 1000).toFixed(2)
    const first = vectors[0]!
    let sum = 0
    for (let i = 0; i < first.length; i++) sum += first[i]! * first[i]!
    const norm = Math.sqrt(sum)
    const finite = Number.isFinite(norm) && norm > 0
    return {
      ok: vectors.length === 2 && dims > 0 && finite,
      detail: `${elapsed}s · ${dims} dims · norm=${norm.toFixed(4)}`,
      dims,
      norm,
    }
  } catch (error) {
    return { ok: false, detail: error instanceof Error ? error.message : String(error) }
  }
}

export function stopRole(role: RuntimeRole): void {
  const current = slots.get(role)
  if (!current) return
  slots.delete(role)
  const child = current.child
  if (child.exitCode !== null) return
  try {
    child.kill()
  } catch {
    // already gone
  }
  const timer = setTimeout(() => {
    if (child.exitCode !== null) return
    try {
      child.kill('SIGKILL')
    } catch {
      // already gone
    }
  }, 3_000)
  timer.unref?.()
}

export function stopRuntime(): void {
  for (const role of [...slots.keys()]) stopRole(role)
}

/** Auth key of a running slot (internal callers only: never sent to a window). */
export function slotKey(role: RuntimeRole): string {
  return slots.get(role)?.apiKey ?? ''
}

export function runningInfo(role?: RuntimeRole): {
  modelId: string
  port: number
  baseUrl: string
  role: RuntimeRole
} | null {
  const running = role ? slots.get(role) : [...slots.values()][0]
  if (!running) return null
  return {
    modelId: running.modelId,
    port: running.port,
    baseUrl: `http://${HOST}:${running.port}/v1`,
    role: running.role,
  }
}

export function setRuntimeConfig(input: { execPath?: string; port?: number }): void {
  const current = readRuntimeConfig()
  const next: RuntimeConfig = {
    execPath: typeof input.execPath === 'string' ? input.execPath : current.execPath,
    port:
      typeof input.port === 'number' && input.port >= 1024 && input.port <= 65_535
        ? input.port
        : current.port,
  }
  writeRuntimeConfig(next)
}

/** Which installed model the runtime should load when started without one. */
function activePath(): string {
  return activeConfigPath()
}

export interface ActiveModelConfig {
  modelId: string
  /** start this model as soon as the app is ready */
  autoStart: boolean
  /** start the decision model too, when one is configured */
  decisionAutoStart?: boolean
  /** llama-server parallel slots for chat; absent means DEFAULT_PARALLEL_SLOTS */
  parallel?: number
}

function normalizeParallel(raw: unknown): number {
  const numeric = typeof raw === 'number' && Number.isFinite(raw) ? raw : NaN
  if (!Number.isFinite(numeric)) return DEFAULT_PARALLEL_SLOTS
  return Math.min(MAX_PARALLEL_SLOTS, Math.max(1, Math.round(numeric)))
}

export function readActiveConfig(): ActiveModelConfig {
  try {
    const raw = JSON.parse(readFileSync(activePath(), 'utf8')) as {
      modelId?: unknown
      autoStart?: unknown
      decisionAutoStart?: unknown
      parallel?: unknown
    }
    return {
      modelId: typeof raw.modelId === 'string' ? raw.modelId : '',
      autoStart: raw.autoStart === true,
      decisionAutoStart: raw.decisionAutoStart === true,
      parallel: normalizeParallel(raw.parallel),
    }
  } catch {
    return { modelId: '', autoStart: false, parallel: DEFAULT_PARALLEL_SLOTS }
  }
}

export function readActiveModel(): string {
  return readActiveConfig().modelId
}

/** How many llama-server slots the chat runtime should expose. */
export function concurrencySlots(): number {
  return normalizeParallel(readActiveConfig().parallel)
}

/** Persist the chat concurrency slot count; returns the clamped value. */
export function setParallelSlots(slots: number): number {
  const value = normalizeParallel(slots)
  const current = readActiveConfig()
  mkdirSync(join(app.getPath('userData'), 'models', 'llm'), { recursive: true })
  writeFileSync(activePath(), JSON.stringify({ ...current, parallel: value }, null, 2), 'utf8')
  return value
}

/** The decision slot's own autostart switch. */
export function setDecisionAutoStart(enabled: boolean): boolean {
  const current = readActiveConfig()
  mkdirSync(join(app.getPath('userData'), 'models', 'llm'), { recursive: true })
  writeFileSync(
    activePath(),
    JSON.stringify({ ...current, decisionAutoStart: enabled === true }, null, 2),
    'utf8',
  )
  return enabled === true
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

/** What this machine advertises for LAN sharing of the running chat model. */
export function chatServiceInfo(): LanLlmService | null {
  const slot = slots.get('chat')
  if (!slot) return null
  return {
    port: slot.port,
    apiKey: slot.apiKey,
    modelId: slot.modelId,
    alias: slot.modelAlias,
    context: slot.context,
  }
}

/** Restart the chat slot with its current model after the LAN bind setting changes. */
export async function restartChatRuntime(overrides?: { context?: number }): Promise<{
  baseUrl: string
  apiKey: string
  alias: string
  context: number
} | null> {
  const slot = slots.get('chat')
  if (!slot) return null
  const previous = {
    modelId: slot.modelId,
    context: overrides?.context ?? slot.context,
    threads: slot.threads,
    gpuLayers: slot.gpuLayers,
    role: 'chat' as const,
    autoStarted: slot.autoStarted,
  }
  stopRole('chat')
  return startRuntime(previous)
}

export function runtimeLogTail(): string[] {
  return [...slots.values()].flatMap((slot) => slot.logTail.slice(-4))
}

export function openModelsFolder(): void {
  void shell.openPath(join(app.getPath('userData'), 'models'))
}
