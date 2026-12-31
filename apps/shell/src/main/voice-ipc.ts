/**
 * Speech-input IPC for the settings page: the local model catalog on disk, its
 * download / verify / delete / import actions, and the one-shot self test that
 * proves a cloud endpoint (or the bundled runtime) actually answers.
 *
 * Downloads come from the published sherpa-onnx release archives. The archive
 * carries fp32 and int8 weights plus test audio, so the extracted tree is
 * pruned to the int8 files before it is moved into userData/voice-models —
 * otherwise a 1 GB download would leave 1 GB of unusable files behind.
 */
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
  type Dirent,
} from 'node:fs'
import { statfs } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { app, desktopCapturer, dialog, ipcMain, session, shell, webContents } from 'electron'
import { writeJsonAtomic } from '@easyoffice/electron-utils'
import {
  markDisplayMediaHandlerInstalled,
  setVoiceLoopbackPolicy,
  voiceLoopbackAllowed,
} from '@easyoffice/electron-utils/display-media-policy'
import {
  defaultAiSettings,
  getProviderAdapter,
  hasSpeechEnergy,
  resolveAiSettings,
  pcmToWav,
  pruneVoiceModelTree,
  resolveProfileCredential,
  sanitizeAiSettings,
  voiceModelArchiveUrl,
  voiceModelDownloadBytes,
  voiceModelExtractRoot,
  voiceModelFileUrl,
  voiceModelLooksInstalled,
  type AiSettings,
  type VoiceModelMeta,
  type VoiceDownloadSource,
  type VoiceTranscribeErrorCode,
  type VoiceTranscribeResult,
} from '@easyoffice/ai-provider'
import { gskTranscribe } from '@easyoffice/ai-search'
import { preloadLocalEngine, transcribeLocally, VoiceEngineError } from './voice-engine'
import { LocalStreamingSession } from './streaming-session'
import {
  addVoiceprintSample,
  clearVoiceprintProfile,
  gateTakePcm,
  resolvePreprocessPaths,
  voiceprintStatus,
} from './voice-preprocess'
import { downloadResumable } from './resumable-download'
import { extractTarBz2 } from './archive-extract'
import { lastProbe, resolveVoiceRoute, routeUrl } from './voice-mirror'
import { activeVoiceCatalog, cloudVoiceUrls } from './local-models/cloud-catalog'
import { HOME_CHANNELS } from '../shared/home-api'
import type {
  VoiceCatalogSnapshot,
  VoiceModelState,
  VoiceProgress,
  VoiceStreamPushResult,
  VoiceStreamStartResult,
  VoiceStreamStopResult,
} from '../shared/home-api'

const MAX_WALK_DEPTH = 3

const settingsPath = (): string => join(app.getPath('userData'), 'ai-settings.json')
const modelRoot = (): string => join(app.getPath('userData'), 'voice-models')
const voiceprintFile = (): string => join(app.getPath('userData'), 'voiceprint.json')

const VOICE_RENDERER_HOSTS = new Set(['docs', 'sheets', 'pdf', 'image', 'markdown', 'html', 'help'])

/** Only the top-level frame of a voice-capable app window may request loopback audio. */
function isVoiceRendererFrame(frameUrl: string | undefined, packaged: boolean): boolean {
  if (!frameUrl) return false
  try {
    const url = new URL(frameUrl)
    if (url.protocol === 'easyoffice-app:') return VOICE_RENDERER_HOSTS.has(url.hostname)
    if (!packaged) {
      return (
        (url.protocol === 'http:' || url.protocol === 'https:') &&
        (url.hostname === 'localhost' || url.hostname === '127.0.0.1')
      )
    }
    if (url.protocol === 'file:') {
      const rendererRoot = join(app.getAppPath(), 'out', 'renderer')
      const file = fileURLToPath(url)
      return file === rendererRoot || file.startsWith(rendererRoot + '\\') || file.startsWith(rendererRoot + '/')
    }
  } catch {
    return false
  }
  return false
}

/** Screen-recording requests may only come from the top-level Slides frame. */
function isSlidesRendererFrame(frameUrl: string | undefined, packaged: boolean): boolean {
  if (!frameUrl) return false
  try {
    const url = new URL(frameUrl)
    if (url.protocol === 'easyoffice-app:') return url.hostname === 'slides'
    if (!packaged) {
      return (
        (url.protocol === 'http:' || url.protocol === 'https:') &&
        (url.hostname === 'localhost' || url.hostname === '127.0.0.1')
      )
    }
  } catch {
    return false
  }
  return false
}
const downloadRoot = (): string => join(modelRoot(), '.downloads')
const modelDir = (id: string): string => join(modelRoot(), id)
/** Read-only speech model shipped with the installer (docs/bundled-models-design.md). */
const bundledModelRoot = (): string => {
  const candidates = [
    ...(process.resourcesPath ? [join(process.resourcesPath, 'models', 'voice')] : []),
    join(app.getAppPath(), '..', '..', 'build', 'models', 'voice'),
    join(app.getAppPath(), 'build', 'models', 'voice'),
  ]
  return candidates.find((dir) => existsSync(dir)) ?? ''
}

const readSettings = (): AiSettings => {
  let stored: unknown = {}
  try {
    stored = JSON.parse(readFileSync(settingsPath(), 'utf8'))
  } catch {
    // missing or corrupt file: the resolver fills in defaults
  }
  return resolveAiSettings(stored, defaultAiSettings())
}

function broadcast(channel: string, payload: unknown): void {
  for (const wc of webContents.getAllWebContents()) {
    if (!wc.isDestroyed()) wc.send(channel, payload)
  }
}

// ── On-disk model state ─────────────────────────────────────────────

interface WalkResult {
  files: string[]
  bytes: number
}

function walk(dir: string, depth = 0): WalkResult {
  const out: WalkResult = { files: [], bytes: 0 }
  if (depth > MAX_WALK_DEPTH) return out
  let entries: Dirent[]
  try {
    entries = readdirSync(dir, { withFileTypes: true })
  } catch {
    return out
  }
  for (const entry of entries) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) {
      const nested = walk(path, depth + 1)
      out.files.push(...nested.files.map((name) => join(entry.name, name)))
      out.bytes += nested.bytes
    } else if (entry.isFile()) {
      out.files.push(entry.name)
      try {
        out.bytes += statSync(path).size
      } catch {
        // a file that vanished mid-walk only loses its size
      }
    }
  }
  return out
}

function partialBytesOf(model: VoiceModelMeta): number {
  const staging = join(downloadRoot(), model.id)
  if (!existsSync(staging)) return 0
  return walk(staging).files.reduce((sum, name) => {
    if (!name.endsWith('.part')) return sum
    try {
      return sum + statSync(join(staging, name)).size
    } catch {
      return sum
    }
  }, 0)
}

function voiceModelFor(id: string): VoiceModelMeta | null {
  return activeVoiceCatalog().find((model) => model.id === id) ?? null
}

function stateOf(model: VoiceModelMeta): VoiceModelState {
  const dir = modelDir(model.id)
  const found = existsSync(dir) ? walk(dir) : { files: [], bytes: 0 }
  if (voiceModelLooksInstalled(model.role, found.files, model.runtime)) {
    return {
      id: model.id,
      installed: true,
      broken: false,
      bytes: found.bytes,
      partialBytes: 0,
    }
  }
  const bundledRoot = bundledModelRoot()
  const bundledDir = bundledRoot ? join(bundledRoot, model.id) : ''
  const bundled = bundledDir && existsSync(bundledDir) ? walk(bundledDir) : { files: [], bytes: 0 }
  if (bundledDir && voiceModelLooksInstalled(model.role, bundled.files, model.runtime)) {
    return {
      id: model.id,
      installed: true,
      broken: false,
      bytes: bundled.bytes,
      partialBytes: 0,
      bundled: true,
    }
  }
  return {
    id: model.id,
    installed: false,
    // a non-empty folder that is not usable means a failed extraction or a
    // half-deleted install: the pane offers "re-download" for it
    broken: found.files.length > 0,
    bytes: found.bytes,
    partialBytes: partialBytesOf(model),
  }
}

async function catalogSnapshot(): Promise<VoiceCatalogSnapshot> {
  let freeBytes = 0
  try {
    mkdirSync(modelRoot(), { recursive: true })
    const stat = await statfs(modelRoot())
    freeBytes = stat.bavail * stat.bsize
  } catch {
    // the root does not exist yet or the platform cannot report free space
  }
  const items = activeVoiceCatalog()
  const models = items.map(stateOf)
  const probe = lastProbe()
  return {
    root: modelRoot(),
    totalBytes: models.reduce((sum, m) => sum + m.bytes, 0),
    freeBytes,
    models,
    items,
    // null = not probed yet; the pane then says the route is picked per download
    downloadRoute: probe
      ? probe.cn !== null && (probe.github === null || probe.cn <= probe.github)
        ? 'cn'
        : 'github'
      : null,
  }
}

// ── Download pipeline ───────────────────────────────────────────────

const jobs = new Map<string, AbortController>()

/** Live dictation sessions; an idle one is dropped so a crashed renderer cannot leak a recognizer. */
const streams = new Map<string, { session: LocalStreamingSession; timer: NodeJS.Timeout }>()
const STREAM_IDLE_MS = 60_000

/** Fetches one URL into `target`, resuming any .part left by an earlier attempt. */
async function fetchInto(
  url: string,
  target: string,
  model: VoiceModelMeta,
  signal: AbortSignal,
  baseBytes: number,
  totalBytes = voiceModelDownloadBytes(model),
): Promise<number> {
  return downloadResumable(url, target, {
    signal,
    baseBytes,
    modelBytes: totalBytes,
    onProgress: (progress) =>
      broadcast(HOME_CHANNELS.voiceProgress, {
        modelId: model.id,
        phase: 'download',
        received: progress.received,
        total: progress.total,
      } satisfies VoiceProgress),
  })
}

/** Fetches one published archive and extracts it, pruning what the app never loads. */
async function stageArchive(
  model: VoiceModelMeta,
  staging: string,
  signal: AbortSignal,
  downloadSource?: VoiceDownloadSource,
): Promise<string> {
  if (model.source.kind !== 'archive') throw new Error('model is not an archive')
  const source = downloadSource ?? readSettings().voice?.local.downloadSource ?? 'auto'
  const direct = voiceModelArchiveUrl(model)
  const mirror = model.mirror
  // Domestic networks download the ModelScope mirror at tens of MB/s; the
  // GitHub archive (even through a proxy) crawls at ~0.1 MB/s for ~1 GB.
  if (mirror) {
    const mirrorProbeUrl = voiceModelFileUrl(mirror.repo, mirror.files[0]?.path ?? '')
    const { route } = await resolveVoiceRoute({ archiveUrl: direct, mirrorProbeUrl, source })
    if (route === 'modelscope') {
      try {
        return await stageModelScope(model, staging, signal, mirror)
      } catch (error) {
        if (signal.aborted) throw error
        // the mirror probed fast but the transfer failed: fall back to the archive
        console.warn(`[voice] mirror failed, falling back to the archive: ${String(error)}`)
      }
    }
  }
  const archivePath = join(staging, model.source.archive)
  // a complete archive from an earlier attempt (extraction failed) is reused
  if (!existsSync(archivePath)) {
    const cloud = cloudVoiceUrls(model.id)
    const { route } = await resolveVoiceRoute({ archiveUrl: direct, source })
    // explicit cloud addresses: domestic addresses first on a domestic route, international first otherwise
    const ordered =
      cloud.cn.length > 0 || cloud.intl.length > 0
        ? route === 'cn'
          ? [...cloud.cn, ...cloud.intl]
          : [...cloud.intl, ...cloud.cn]
        : [routeUrl(direct, route === 'cn' ? 'cn' : 'github')]
    let lastError: unknown = new Error('no archive url')
    let ok = false
    for (const url of ordered) {
      try {
        await fetchInto(url, archivePath, model, signal, 0, model.archiveBytes ?? 0)
        ok = true
        break
      } catch (error) {
        if (signal.aborted) throw error
        lastError = error
        rmSync(archivePath, { force: true })
      }
    }
    if (!ok) throw lastError instanceof Error ? lastError : new Error(String(lastError))
  }
  if (signal.aborted) throw new DOMException('aborted', 'AbortError')
  broadcast(HOME_CHANNELS.voiceProgress, {
    modelId: model.id,
    phase: 'extract',
  } satisfies VoiceProgress)
  const extractDir = join(staging, 'extract')
  rmSync(extractDir, { recursive: true, force: true })
  mkdirSync(extractDir, { recursive: true })
  await extractTarBz2(archivePath, extractDir)
  const root = voiceModelExtractRoot(extractDir)
  pruneVoiceModelTree(root)
  return root
}

/** Fetches a ModelScope model file by file (the FunASR native layout, and our domestic mirror). */
async function stageModelScope(
  model: VoiceModelMeta,
  staging: string,
  signal: AbortSignal,
  source: { repo: string; files: { path: string; sizeBytes?: number }[] },
): Promise<string> {
  let base = 0
  const total = source.files.reduce((sum, file) => sum + (file.sizeBytes ?? 0), 0)
  for (const file of source.files) {
    if (signal.aborted) throw new DOMException('aborted', 'AbortError')
    const target = join(staging, file.path)
    mkdirSync(dirname(target), { recursive: true })
    // a file that already arrived in full stays put; the next one resumes
    if (file.sizeBytes && existsSync(target) && statSync(target).size === file.sizeBytes) {
      base += file.sizeBytes
      continue
    }
    base += await fetchInto(
      voiceModelFileUrl(source.repo, file.path),
      target,
      model,
      signal,
      base,
      total,
    )
  }
  return staging
}

async function installModel(
  model: VoiceModelMeta,
  signal: AbortSignal,
  /** the pane's draft choice; falls back to the saved settings */
  downloadSource?: VoiceDownloadSource,
): Promise<void> {
  const staging = join(downloadRoot(), model.id)
  mkdirSync(staging, { recursive: true })
  try {
    const root =
      model.source.kind === 'archive'
        ? await stageArchive(model, staging, signal, downloadSource)
        : await stageModelScope(model, staging, signal, model.source)
    if (!voiceModelLooksInstalled(model.role, walk(root).files, model.runtime)) {
      throw new Error('downloaded files did not match the expected model layout')
    }
    const target = modelDir(model.id)
    rmSync(target, { recursive: true, force: true })
    mkdirSync(modelRoot(), { recursive: true })
    try {
      renameSync(root, target)
    } catch {
      cpSync(root, target, { recursive: true })
    }
    // a finished install leaves nothing to resume
    rmSync(staging, { recursive: true, force: true })
  } catch (err) {
    // keep the .part files so the next attempt continues where this one stopped,
    // but drop a half-extracted tree: it is cheap to rebuild from the archive
    rmSync(join(staging, 'extract'), { recursive: true, force: true })
    throw err
  }
}

// ── Cloud self test ─────────────────────────────────────────────────

class VoiceTestError extends Error {
  constructor(
    readonly code: VoiceTranscribeErrorCode,
    message: string,
  ) {
    super(message)
  }
}

interface CloudEndpoint {
  baseUrl: string
  apiKey: string
  model: string
  language: string
  prompt: string
  timeoutSec: number
}

/** Resolves the endpoint the self test should hit; throws 'not-configured'. */
function cloudEndpoint(voice: AiSettings['voice'], settings: AiSettings): CloudEndpoint {
  const cloud = voice!.cloud
  if (cloud.provider === 'custom') {
    const baseUrl = cloud.baseUrl.replace(/\/+$/, '')
    if (!baseUrl || !cloud.apiKey)
      throw new VoiceTestError('not-configured', 'custom endpoint incomplete')
    return { ...cloud, baseUrl }
  }
  const provider = settings.provider
  if (provider === 'easyoffice' || provider === 'codex') {
    throw new VoiceTestError('not-configured', 'provider has no transcription endpoint')
  }
  const config = settings.providers[provider]
  const apiKey = config ? resolveProfileCredential(config).apiKey : ''
  if (!apiKey) throw new VoiceTestError('not-configured', 'no API key')
  let baseUrl = config?.baseUrl ?? ''
  if (!baseUrl) {
    try {
      baseUrl = getProviderAdapter(provider).resolveEndpoint({
        apiKey,
        model: config?.model ?? '',
      }).baseUrl
    } catch {
      // some providers resolve lazily; the request below still reports the failure
    }
  }
  if (!baseUrl) throw new VoiceTestError('not-configured', 'provider has no base URL')
  return {
    baseUrl: baseUrl.replace(/\/+$/, ''),
    apiKey,
    model: cloud.model,
    language: cloud.language,
    prompt: cloud.prompt,
    timeoutSec: cloud.timeoutSec,
  }
}

function multipart(
  fields: { name: string; value: string }[],
  file: { field: string; name: string; type: string; bytes: Buffer },
): { body: Buffer; contentType: string } {
  const boundary = `----easyoffice${Date.now().toString(16)}`
  const parts: Buffer[] = []
  for (const field of fields) {
    parts.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="${field.name}"\r\n\r\n${field.value}\r\n`,
      ),
    )
  }
  parts.push(
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="${file.field}"; filename="${file.name}"\r\nContent-Type: ${file.type}\r\n\r\n`,
    ),
  )
  parts.push(file.bytes, Buffer.from(`\r\n--${boundary}--\r\n`))
  return { body: Buffer.concat(parts), contentType: `multipart/form-data; boundary=${boundary}` }
}

async function transcribeOpenAi(
  endpoint: CloudEndpoint,
  audio: { bytes: Buffer; mime: string; ext: string },
): Promise<string> {
  const fields: { name: string; value: string }[] = [{ name: 'model', value: endpoint.model }]
  if (endpoint.language && endpoint.language !== 'auto') {
    fields.push({ name: 'language', value: endpoint.language })
  }
  if (endpoint.prompt) fields.push({ name: 'prompt', value: endpoint.prompt })
  const { body, contentType } = multipart(fields, {
    field: 'file',
    name: `voice.${audio.ext}`,
    type: audio.mime,
    bytes: audio.bytes,
  })
  let response: Response
  try {
    response = await fetch(`${endpoint.baseUrl}/audio/transcriptions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${endpoint.apiKey}`, 'Content-Type': contentType },
      // undici wants a plain byte view, not a Buffer's shared-ArrayBuffer typing
      body: new Uint8Array(body),
      signal: AbortSignal.timeout(endpoint.timeoutSec * 1000),
    })
  } catch (err) {
    const aborted = err instanceof Error && err.name === 'TimeoutError'
    throw new VoiceTestError(aborted ? 'timeout' : 'network', String(err))
  }
  const text = await response.text()
  if (!response.ok) {
    throw new VoiceTestError(response.status === 401 ? 'auth' : 'http', trimVendorError(text))
  }
  try {
    const parsed = JSON.parse(text) as { text?: unknown }
    if (typeof parsed.text === 'string') return parsed.text.trim()
  } catch {
    // some endpoints answer plain text
  }
  return text.trim()
}

/** Vendor errors arrive as HTML or a JSON envelope; keep the readable part. */
function trimVendorError(text: string): string {
  const parsed = (() => {
    try {
      return JSON.parse(text) as { error?: { message?: unknown } | string; message?: unknown }
    } catch {
      return null
    }
  })()
  if (parsed) {
    const error = parsed.error
    if (typeof error === 'string') return error.slice(0, 300)
    if (error && typeof error.message === 'string') return error.message.slice(0, 300)
    if (typeof parsed.message === 'string') return parsed.message.slice(0, 300)
  }
  const plain = text
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return plain.slice(0, 300) || 'request failed'
}

function toSamples(input: unknown): Float32Array | null {
  if (input instanceof Float32Array) return input
  if (input instanceof ArrayBuffer) return new Float32Array(input)
  if (ArrayBuffer.isView(input)) {
    return new Float32Array(input.buffer, input.byteOffset, input.byteLength / 4)
  }
  return null
}

async function runTranscribe(payload: unknown): Promise<VoiceTranscribeResult> {
  const record = (payload ?? {}) as {
    pcm?: unknown
    sampleRate?: unknown
    settings?: unknown
  }
  const pcm = toSamples(record.pcm)
  if (!pcm || pcm.length === 0) {
    return { ok: false, code: 'not-configured', error: 'no audio received' }
  }
  // ~10 minutes of 16 kHz audio: anything bigger is a stuck recorder
  if (pcm.length > 16_000 * 600) {
    return { ok: false, code: 'not-configured', error: 'audio too large' }
  }
  const rate = Number(record.sampleRate)
  const sampleRate =
    Number.isFinite(rate) && rate >= 8000 && rate <= 48000 ? Math.round(rate) : 16_000
  // the pane sends its unsaved draft so Test exercises what the user sees
  const draft = record.settings === undefined ? null : sanitizeAiSettings(record.settings)
  const settings: AiSettings = draft ?? readSettings()
  const voice = settings.voice
  if (!voice) return { ok: false, code: 'not-configured', error: 'voice settings missing' }
  let filteredPcm = pcm
  if (sampleRate === 16_000 && (voice.engine === 'local' || voice.input.speakerGate)) {
    try {
      filteredPcm = gateTakePcm({
        settings: voice.input,
        bundledRoot: bundledModelRoot(),
        userRoot: modelRoot(),
        profileFile: voiceprintFile(),
        pcm,
        sampleRate,
      })
    } catch {
      filteredPcm = pcm
    }
    if (filteredPcm !== pcm && !hasSpeechEnergy(filteredPcm, sampleRate)) {
      return { ok: false, code: 'no-speech', error: 'no speech detected' }
    }
  }
  const bytes = Buffer.from(pcmToWav(filteredPcm, sampleRate))
  const started = Date.now()

  if (voice.engine === 'local') {
    try {
      const { text, via } = await transcribeLocally(
        filteredPcm,
        sampleRate,
        settings,
        modelRoot(),
        bundledModelRoot(),
      )
      return { ok: true, text, ms: Date.now() - started, via }
    } catch (err) {
      if (err instanceof VoiceEngineError) {
        return { ok: false, code: err.code, error: err.message }
      }
      return {
        ok: false,
        code: 'runtime-missing',
        error: err instanceof Error ? err.message.slice(0, 300) : String(err).slice(0, 300),
      }
    }
  }

  try {
    if (voice.cloud.provider === 'follow' && settings.provider === 'easyoffice') {
      const tmp = join(app.getPath('temp'), `easyoffice-voice-${Date.now()}.wav`)
      try {
        writeFileSync(tmp, bytes)
        const text = await gskTranscribe({
          audioUrls: [tmp],
          ...(voice.cloud.model ? { model: voice.cloud.model } : {}),
          ...(voice.cloud.prompt ? { prompt: voice.cloud.prompt } : {}),
        })
        return { ok: true, text, ms: Date.now() - started, via: 'easyoffice' }
      } finally {
        rmSync(tmp, { force: true })
      }
    }
    const endpoint = cloudEndpoint(voice, settings)
    const text = await transcribeOpenAi(endpoint, {
      bytes,
      mime: 'audio/wav',
      ext: 'wav',
    })
    return { ok: true, text, ms: Date.now() - started, via: endpoint.baseUrl }
  } catch (err) {
    if (err instanceof VoiceTestError) {
      return { ok: false, code: err.code, error: err.message }
    }
    return {
      ok: false,
      code: 'http',
      error: err instanceof Error ? err.message.slice(0, 300) : String(err).slice(0, 300),
    }
  }
}

// ── IPC registration ────────────────────────────────────────────────

export function registerVoiceIpc(): void {
  // Voice loopback is narrowly scoped by a policy shared with the single
  // default-session handler (installed below; Slides standalone installs its
  // own equivalent when the shell is not present).
  setVoiceLoopbackPolicy((request) => {
    if (!request.audioRequested || !request.videoRequested || !request.mainFrame) return false
    let enabled: boolean
    try {
      enabled = readSettings().voice?.input.loopbackSuppression === true
    } catch {
      enabled = false
    }
    return enabled && isVoiceRendererFrame(request.frameUrl, app.isPackaged)
  })

  // The default session has one display-media handler. Voice loopback and
  // Slides screen recording are two mutually exclusive branches of it; the
  // Slides standalone entry keeps its own handler when this one is not loaded.
  void app.whenReady().then(() => {
    try {
      session.defaultSession.setDisplayMediaRequestHandler(
      async (request, callback) => {
        const frame = request.frame
        const mainFrame = !!frame && frame.top === frame
        if (request.audioRequested && request.videoRequested) {
          if (
            mainFrame &&
            voiceLoopbackAllowed({
              audioRequested: true,
              videoRequested: true,
              frameUrl: frame?.url,
              mainFrame,
            })
          ) {
            try {
              const sources = await desktopCapturer.getSources({ types: ['screen'] })
              callback(sources[0] ? { video: sources[0], audio: 'loopback' } : {})
            } catch {
              callback({})
            }
            return
          }
          callback({})
          return
        }
        if (
          !request.audioRequested &&
          request.videoRequested &&
          mainFrame &&
          isSlidesRendererFrame(frame?.url, app.isPackaged)
        ) {
          try {
            const sources = await desktopCapturer.getSources({ types: ['screen', 'window'] })
            callback(sources[0] ? { video: sources[0] } : {})
          } catch {
            callback({})
          }
          return
        }
        callback({})
      },
      { useSystemPicker: true },
      )
      markDisplayMediaHandlerInstalled()
    } catch {
      // Older Electron without display-media support: both optional capture paths
      // fall back gracefully (screen recording reports failure; voice uses VAD).
    }
  })

  ipcMain.handle(HOME_CHANNELS.voiceCatalog, () => catalogSnapshot())

  ipcMain.handle(HOME_CHANNELS.voiceDownload, async (_event, id: unknown, source: unknown) => {
    const model = voiceModelFor(typeof id === 'string' ? id : '')
    if (!model) throw new Error('unknown model')
    if (jobs.has(model.id)) throw new Error('already downloading')
    const controller = new AbortController()
    jobs.set(model.id, controller)
    try {
      await installModel(
        model,
        controller.signal,
        source === 'github' || source === 'cn' || source === 'auto' ? source : undefined,
      )
      broadcast(HOME_CHANNELS.voiceProgress, {
        modelId: model.id,
        phase: 'done',
      } satisfies VoiceProgress)
      return stateOf(model)
    } catch (err) {
      const cancelled =
        controller.signal.aborted || (err instanceof Error && err.name === 'AbortError')
      broadcast(HOME_CHANNELS.voiceProgress, {
        modelId: model.id,
        phase: cancelled ? 'cancelled' : 'error',
        ...(cancelled ? {} : { error: err instanceof Error ? err.message : String(err) }),
      } as VoiceProgress)
      return stateOf(model)
    } finally {
      jobs.delete(model.id)
    }
  })

  ipcMain.handle(HOME_CHANNELS.voiceCancel, (_event, id: unknown) => {
    if (typeof id === 'string') jobs.get(id)?.abort()
  })

  ipcMain.handle(HOME_CHANNELS.voiceVerify, (_event, id: unknown) => {
    const model = voiceModelFor(typeof id === 'string' ? id : '')
    return model ? stateOf(model) : null
  })

  ipcMain.handle(HOME_CHANNELS.voiceDelete, (_event, id: unknown) => {
    const model = voiceModelFor(typeof id === 'string' ? id : '')
    if (!model) throw new Error('unknown model')
    if (jobs.has(model.id)) throw new Error('still downloading')
    rmSync(modelDir(model.id), { recursive: true, force: true })
    const state = stateOf(model)
    // clearing the selection keeps the saved settings honest
    if (!state.installed) {
      const settings = readSettings()
      const voice = settings.voice
      if (voice && voice.local.modelId === model.id) {
        const cleaned = sanitizeAiSettings({
          ...settings,
          voice: { ...voice, local: { ...voice.local, modelId: '' } },
        })
        if (cleaned) writeJsonAtomic(settingsPath(), cleaned, 0o600)
      }
    }
    return state
  })

  ipcMain.handle(HOME_CHANNELS.voiceImport, async (_event, id: unknown) => {
    const model = voiceModelFor(typeof id === 'string' ? id : '')
    if (!model) throw new Error('unknown model')
    const picked = await dialog.showOpenDialog({
      title: model.label,
      properties: ['openDirectory'],
    })
    const source = picked.canceled ? undefined : picked.filePaths[0]
    if (!source) return null
    if (!voiceModelLooksInstalled(model.role, walk(source).files, model.runtime)) {
      throw new Error('folder does not contain a usable model')
    }
    const target = modelDir(model.id)
    rmSync(target, { recursive: true, force: true })
    mkdirSync(modelRoot(), { recursive: true })
    cpSync(source, target, { recursive: true })
    return stateOf(model)
  })

  ipcMain.handle(HOME_CHANNELS.voiceOpenDir, async () => {
    mkdirSync(modelRoot(), { recursive: true })
    await shell.openPath(modelRoot())
  })

  ipcMain.handle(HOME_CHANNELS.voiceTranscribe, (_event, payload: unknown) =>
    runTranscribe(payload),
  )

  ipcMain.handle(
    HOME_CHANNELS.voiceStreamStart,
    (_event, rawSettings: unknown): VoiceStreamStartResult => {
      try {
        const draft = rawSettings === undefined ? null : sanitizeAiSettings(rawSettings)
        const settings = draft ?? readSettings()
        const sessionId = `vs-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
        const arm = (): NodeJS.Timeout => {
          const timer = setTimeout(() => {
            streams.get(sessionId)?.session.dispose()
            streams.delete(sessionId)
          }, STREAM_IDLE_MS)
          timer.unref?.()
          return timer
        }
        const session = LocalStreamingSession.start(
          settings,
          modelRoot(),
          bundledModelRoot(),
          voiceprintFile(),
        )
        streams.set(sessionId, { session, timer: arm() })
        return { ok: true, sessionId }
      } catch (err) {
        if (err instanceof VoiceEngineError) {
          return { ok: false, code: err.code, error: err.message }
        }
        return {
          ok: false,
          code: 'runtime-missing',
          error: err instanceof Error ? err.message.slice(0, 300) : String(err),
        }
      }
    },
  )

  ipcMain.handle(
    HOME_CHANNELS.voiceStreamPush,
    (_event, sessionId: unknown, pcmInput: unknown, sampleRate: unknown): VoiceStreamPushResult => {
      const entry = typeof sessionId === 'string' ? streams.get(sessionId) : undefined
      if (!entry) return { ok: false, code: 'not-configured', error: 'the dictation session ended' }
      const pcm = toSamples(pcmInput)
      if (!pcm) return { ok: false, code: 'not-configured', error: 'no audio received' }
      const rate = Number(sampleRate)
      const rateSafe =
        Number.isFinite(rate) && rate >= 8000 && rate <= 48000 ? Math.round(rate) : 16_000
      clearTimeout(entry.timer)
      try {
        const update = entry.session.push(pcm, rateSafe)
        const timer = setTimeout(() => {
          streams.get(sessionId as string)?.session.dispose()
          streams.delete(sessionId as string)
        }, STREAM_IDLE_MS)
        timer.unref?.()
        entry.timer = timer
        return { ok: true, text: update.text, endpoint: update.endpoint }
      } catch (err) {
        entry.session.dispose()
        streams.delete(sessionId as string)
        return {
          ok: false,
          code: 'runtime-missing',
          error: err instanceof Error ? err.message.slice(0, 300) : String(err),
        }
      }
    },
  )

  ipcMain.handle(
    HOME_CHANNELS.voiceStreamStop,
    async (_event, sessionId: unknown): Promise<VoiceStreamStopResult> => {
      const entry = typeof sessionId === 'string' ? streams.get(sessionId) : undefined
      if (!entry) return { ok: true, text: '' }
      clearTimeout(entry.timer)
      streams.delete(sessionId as string)
      try {
        return { ok: true, text: entry.session.finish() }
      } catch (err) {
        return {
          ok: false,
          code: 'runtime-missing',
          error: err instanceof Error ? err.message.slice(0, 300) : String(err),
        }
      } finally {
        entry.session.dispose()
      }
    },
  )

  ipcMain.handle(HOME_CHANNELS.voiceStreamCancel, (_event, sessionId: unknown) => {
    if (typeof sessionId !== 'string') return
    const entry = streams.get(sessionId)
    if (!entry) return
    clearTimeout(entry.timer)
    entry.session.dispose()
    streams.delete(sessionId)
  })

  ipcMain.handle(HOME_CHANNELS.voiceprintStatus, () =>
    voiceprintStatus(bundledModelRoot(), modelRoot(), voiceprintFile()),
  )

  ipcMain.handle(HOME_CHANNELS.voiceprintAdd, (_event, pcmInput: unknown, sampleRate: unknown) => {
    const pcm = toSamples(pcmInput)
    if (!pcm || pcm.length === 0) return { ok: false, error: 'no audio received' }
    const rate = Number(sampleRate)
    const rateSafe =
      Number.isFinite(rate) && rate >= 8000 && rate <= 48000 ? Math.round(rate) : 16_000
    const paths = resolvePreprocessPaths(bundledModelRoot(), modelRoot())
    if (!paths.speakerModel) return { ok: false, error: 'voiceprint model is not installed' }
    const added = addVoiceprintSample({
      profileFile: voiceprintFile(),
      speakerModel: paths.speakerModel,
      pcm,
      sampleRate: rateSafe,
    })
    return added.ok
      ? {
          ok: true,
          status: voiceprintStatus(bundledModelRoot(), modelRoot(), voiceprintFile()),
        }
      : added
  })

  ipcMain.handle(HOME_CHANNELS.voiceprintClear, () => {
    clearVoiceprintProfile(voiceprintFile())
    return voiceprintStatus(bundledModelRoot(), modelRoot(), voiceprintFile())
  })

  // Settings › Voice input: warm the recognizer after launch when asked, so the
  // first take does not pay the model load. Delayed so startup stays snappy.
  const preload = setTimeout(() => {
    try {
      const settings = readSettings()
      if (settings.voice?.engine === 'local' && settings.voice.local.preloadModel) {
        preloadLocalEngine(settings, modelRoot(), bundledModelRoot())
      }
    } catch {
      // no model or no permission: the first take reports it
    }
  }, 5_000)
  preload.unref?.()
}
