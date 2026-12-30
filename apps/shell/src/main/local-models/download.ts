import { app } from 'electron'
import { createHash } from 'node:crypto'
import {
  createReadStream,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statfsSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import {
  chooseSource,
  isValidMirrorBase,
  modelFileUrls,
  type DownloadSource,
  type ModelSpec,
  type SourceProbe,
} from '@easyoffice/local-models'
import { downloadResumable } from '../resumable-download'
import { sampleDownloadSpeed } from '../download-routes'
import { activeLlmCatalog, cloudModelUrls } from './cloud-catalog'

/**
 * Weight download for local LLMs. One transfer at a time (the plan's global
 * queue): two 5 GB models racing each other helps nobody and the progress
 * stream stays unambiguous.
 */

const PROBE_TIMEOUT_MS = 3_000

export interface DownloadProgressEvent {
  kind: 'llm'
  modelId: string
  phase: 'resolving' | 'downloading' | 'verifying' | 'done' | 'cancelled' | 'error'
  received: number
  total: number
  /** resolved source, once known */
  source?: 'modelscope' | 'huggingface' | 'mirror'
  error?: string
  /** why it failed, so the UI can offer the right remedy */
  errorCode?: 'disk' | 'checksum' | 'network' | 'unknown'
}

export type ProgressListener = (event: DownloadProgressEvent) => void

/** Where models go by default; the user can move it to a roomier drive. */
function modelsDirConfig(): string {
  try {
    const raw = JSON.parse(
      readFileSync(join(app.getPath('userData'), 'local-models.json'), 'utf8'),
    ) as { modelsRoot?: unknown }
    return typeof raw.modelsRoot === 'string' && raw.modelsRoot ? raw.modelsRoot : ''
  } catch {
    return ''
  }
}

/** `<userData>/models/llm`, or the folder the user chose instead. */
export function llmModelsRoot(): string {
  const custom = modelsDirConfig()
  return custom ? join(custom, 'llm') : join(app.getPath('userData'), 'models', 'llm')
}

/** `<userData>/models/image`, or the folder the user chose instead (the same override as the LLM models). */
export function imageModelsRoot(): string {
  const custom = modelsDirConfig()
  return custom ? join(custom, 'image') : join(app.getPath('userData'), 'models', 'image')
}

/** video models root, or the folder the user chose instead (the same override as the LLM models). */
export function videoModelsRoot(): string {
  const custom = modelsDirConfig()
  return custom ? join(custom, 'video') : join(app.getPath('userData'), 'models', 'video')
}

/** Persist a new model root; existing models are not moved (they stay importable). */
export function setModelsRoot(dir: string): string {
  const clean = dir.trim()
  if (!clean) throw new Error('empty folder')
  const path = join(app.getPath('userData'), 'local-models.json')
  let current: Record<string, unknown>
  try {
    current = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>
  } catch {
    current = {}
  }
  writeFileSync(path, JSON.stringify({ ...current, modelsRoot: clean }, null, 2), 'utf8')
  return clean
}

export function modelDir(modelId: string): string {
  return join(llmModelsRoot(), modelId)
}

/** Active-model/auto-start state stays under userData, independent of the weights folder. */
export function activeConfigPath(): string {
  return join(app.getPath('userData'), 'models', 'llm', 'active.json')
}

export interface ModelManifest {
  files?: unknown
  sourcePath?: unknown
  fileSizes?: unknown
  weightBytes?: unknown
  imported?: unknown
  label?: unknown
  paramsB?: unknown
  quantization?: unknown
  contextTokens?: unknown
  toolCalling?: unknown
  api?: unknown
  role?: unknown
  decisionCapable?: unknown
  weightGB?: unknown
}

export function readModelManifest(modelId: string): ModelManifest | null {
  try {
    return JSON.parse(
      readFileSync(join(modelDir(modelId), 'manifest.json'), 'utf8'),
    ) as ModelManifest
  } catch {
    return null
  }
}

/**
 * Resolve the .gguf this model runs, verifying that the file is still there
 * and matches the size recorded when it was installed/imported. Imported GGUFs
 * stay in the user's folder and are addressed through manifest.sourcePath.
 */
export function modelWeightFile(modelId: string): string | null {
  const manifest = readModelManifest(modelId)
  if (!manifest) return null
  const dir = modelDir(modelId)
  if (typeof manifest.sourcePath === 'string' && manifest.sourcePath) {
    if (!existsSync(manifest.sourcePath)) return null
    if (typeof manifest.weightBytes === 'number' && manifest.weightBytes > 0) {
      try {
        if (statSync(manifest.sourcePath).size !== manifest.weightBytes) return null
      } catch {
        return null
      }
    }
    return manifest.sourcePath
  }
  const files = Array.isArray(manifest.files)
    ? manifest.files.filter((file): file is string => typeof file === 'string')
    : []
  const gguf = files.find((file) => file.toLowerCase().endsWith('.gguf'))
  if (!gguf) return null
  const sizes =
    manifest.fileSizes && typeof manifest.fileSizes === 'object'
      ? (manifest.fileSizes as Record<string, unknown>)
      : null
  for (const file of files) {
    const path = join(dir, file)
    if (!existsSync(path)) return null
    const expected = sizes?.[file]
    if (typeof expected === 'number' && expected > 0) {
      try {
        if (statSync(path).size !== expected) return null
      } catch {
        return null
      }
    }
  }
  const path = join(dir, gguf)
  return existsSync(path) ? path : null
}

/** Installed models: manifest AND a present, size-matching weight file. */
export function installedModels(): string[] {
  try {
    return readdirSync(llmModelsRoot(), { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .filter((entry) => readModelManifest(entry.name) !== null)
      .filter((entry) => modelWeightFile(entry.name) !== null)
      .map((entry) => entry.name)
  } catch {
    return []
  }
}

async function latency(url: string): Promise<number | null> {
  const started = Date.now()
  try {
    const response = await fetch(url, {
      method: 'HEAD',
      redirect: 'follow',
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    })
    // a 403/404 still proves the host answers; only transport failures count out
    return response.status < 500 ? Date.now() - started : null
  } catch {
    return null
  }
}

/** Reachability of both sources, for the settings page's test button. */
export async function probeSources(spec: ModelSpec | undefined): Promise<SourceProbe> {
  const sample = spec ?? activeLlmCatalog()[0]
  const hf = sample ? modelFileUrls(sample, 'huggingface')[0]?.url : undefined
  const ms = sample ? modelFileUrls(sample, 'modelscope')[0]?.url : undefined
  const [huggingface, modelscope] = await Promise.all([
    hf ? latency(hf) : Promise.resolve(null),
    ms ? latency(ms) : Promise.resolve(null),
  ])
  return { modelscope, huggingface }
}

/** Order URLs by measured throughput; failed probes are dropped unless none answered. */
async function rankUrlsBySpeed(rawUrls: string[]): Promise<string[]> {
  const urls = Array.from(new Set(rawUrls.filter(Boolean)))
  if (urls.length <= 1) return urls
  const probed = await Promise.all(
    urls.map(async (url) => ({ url, speed: await sampleDownloadSpeed(url).catch(() => 0) })),
  )
  const reachable = probed.filter((item) => item.speed > 0)
  if (reachable.length === 0) return urls
  return reachable.sort((a, b) => b.speed - a.speed).map((item) => item.url)
}

/** Domestic mirror for a HuggingFace resolve URL, or null when it is not an HF URL. */
function hfMirrorUrl(url: string): string | null {
  const base = 'https://huggingface.co/'
  return url.startsWith(base) ? 'https://hf-mirror.com/' + url.slice(base.length) : null
}

export interface InstallOptions {
  source: DownloadSource
  mirrorBase: string
  signal: AbortSignal
  onProgress: ProgressListener
}

/**
 * Download one model's weights into `models/llm/<id>/`, verify the size the
 * server reported (and the digest when the catalogue carries one), then write
 * the manifest that marks it installed. A cancelled or failed run leaves the
 * `.part` file behind so the next attempt resumes.
 */
export async function installModel(spec: ModelSpec, options: InstallOptions): Promise<void> {
  const { signal, onProgress } = options
  if (options.source === 'mirror' && !isValidMirrorBase(options.mirrorBase)) {
    throw new Error(
      'invalid mirror base URL; set an http(s) URL without credentials on the 本地模型 page',
    )
  }
  const root = llmModelsRoot()
  mkdirSync(root, { recursive: true })
  // the plan's rule: the volume needs 1.2x the weights plus 1 GB of headroom
  const neededGB = spec.weightGB * 1.2 + 1
  const freeGB = diskFreeGB(root)
  if (freeGB !== undefined && freeGB < neededGB) {
    throw new Error(
      `not enough disk space: ${freeGB.toFixed(1)} GB free, ${neededGB.toFixed(1)} GB needed`,
    )
  }
  const dir = modelDir(spec.id)
  mkdirSync(dir, { recursive: true })

  onProgress({ kind: 'llm', modelId: spec.id, phase: 'resolving', received: 0, total: 0 })
  /** Cloud-listed addresses (CN1/CN2/INTL1/INTL2) win over the built-in sources. */
  const cloudUrls = cloudModelUrls(spec.id)
  let source: DownloadSource
  let files: Array<{ file: string; url: string; alternatives?: string[] }>
  if (cloudUrls.length > 0) {
    // Cloud catalogue carries 2 domestic + 2 international URLs; rank them by
    // measured throughput so domestic networks pick the fastest CN route and
    // foreign networks pick the fastest international route.
    const ordered = await rankUrlsBySpeed(cloudUrls)
    const localFile =
      spec.sources?.huggingface?.files?.[0] ??
      spec.sources?.modelscope?.files?.[0] ??
      `${spec.id}.gguf`
    source = ordered[0]!.includes('modelscope.cn') ? 'modelscope' : 'huggingface'
    files = [{ file: localFile, url: ordered[0]!, alternatives: ordered.slice(1) }]
  } else if (options.source === 'auto') {
    // Built-in catalogue with auto source: probe ModelScope, HuggingFace and
    // the domestic hf-mirror for the first file, then use the fastest route
    // with the other routes kept as fallbacks.
    const sets: Array<{
      source: 'modelscope' | 'huggingface'
      files: Array<{ file: string; url: string }>
    }> = []
    for (const kind of ['modelscope', 'huggingface'] as const) {
      const urls = modelFileUrls(spec, kind)
      if (urls.length === 0) continue
      sets.push({ source: kind, files: urls })
      if (kind === 'huggingface') {
        const mirrored = urls.map((entry) => ({
          file: entry.file,
          url: hfMirrorUrl(entry.url) ?? '',
        }))
        if (mirrored.every((entry) => entry.url))
          sets.push({ source: 'huggingface', files: mirrored })
      }
    }
    if (sets.length === 0) {
      source = 'huggingface'
      files = []
    } else {
      const probed = await Promise.all(
        sets.map(async (set) => ({
          set,
          speed: await sampleDownloadSpeed(set.files[0]!.url).catch(() => 0),
        })),
      )
      const reachable = probed.filter((item) => item.speed > 0)
      const orderedSets = (reachable.length > 0 ? reachable : probed)
        .sort((a, b) => b.speed - a.speed)
        .map((item) => item.set)
      const primary = orderedSets[0]!
      const others = orderedSets.slice(1)
      source = primary.source
      files = primary.files.map((entry, index) => ({
        file: entry.file,
        url: entry.url,
        alternatives: others
          .map((other) => other.files[index]?.url)
          .filter((url): url is string => Boolean(url) && url !== entry.url),
      }))
    }
  } else {
    const probe = await probeSources(spec)
    source = chooseSource(options.source, probe, {
      modelscope: Boolean(spec.sources.modelscope),
    })
    files = modelFileUrls(spec, source, options.mirrorBase)
  }
  if (files.length === 0) throw new Error(`no download route for ${spec.id} (${source})`)

  const expectedTotal = Math.round(spec.weightGB * 1024 ** 3)
  let received = 0
  let reportedTotal = expectedTotal
  const report = (
    phase: DownloadProgressEvent['phase'],
    extra: Partial<DownloadProgressEvent> = {},
  ): void => {
    onProgress({
      kind: 'llm',
      modelId: spec.id,
      phase,
      received,
      total: reportedTotal,
      source,
      ...extra,
    })
  }

  const fileSizes: Record<string, number> = {}
  try {
    for (const file of files) {
      const target = join(dir, file.file)
      // a resumed file starts from its .part size, so progress stays honest
      const part = `${target}.part`
      const already = existsSync(part) ? statSync(part).size : 0
      const base = received + already
      const delta = await downloadFile(file, target, {
        signal,
        base,
        reportedTotal,
        report: (next) => {
          received = next.received
          if (next.total > 0) reportedTotal = next.total
          report('downloading')
        },
      })
      received = base + delta
      report('downloading')

      const size = existsSync(target) ? statSync(target).size : 0
      if (size === 0) throw new Error(`downloaded file is empty: ${file.file}`)
      fileSizes[file.file] = size
    }

    report('verifying')
    for (const file of files) {
      const target = join(dir, file.file)
      const digest = spec.digests?.[file.file]
      if (digest && (await sha256(target)) !== digest.toLowerCase()) {
        // a bad digest is not a resumable problem: drop the file
        rmSync(target, { force: true })
        throw new Error(`checksum mismatch for ${file.file}`)
      }
    }

    writeFileSync(
      join(dir, 'manifest.json'),
      JSON.stringify(
        {
          id: spec.id,
          kind: spec.kind,
          label: spec.label,
          paramsB: spec.paramsB,
          quantization: spec.quantization,
          contextTokens: spec.contextTokens,
          toolCalling: spec.toolCalling,
          files: files.map((file) => file.file),
          fileSizes,
          source,
          verified: files.every((file) => spec.digests?.[file.file]) ? 'sha256' : 'size-only',
          installedAt: new Date().toISOString(),
        },
        null,
        2,
      ),
      'utf8',
    )
    report('done')
  } catch (error) {
    const cancelled = signal.aborted || (error instanceof Error && error.name === 'AbortError')
    const message = error instanceof Error ? error.message : String(error)
    /** The UI needs the reason, not just the text: the remedy differs per kind. */
    const classify = (text: string): 'disk' | 'checksum' | 'network' | 'unknown' =>
      /not enough disk space/i.test(text)
        ? 'disk'
        : /checksum mismatch/i.test(text)
          ? 'checksum'
          : /HTTP \d|stalled|fetch failed|ECONN|timeout|ENOTFOUND/i.test(text)
            ? 'network'
            : 'unknown'
    report(
      cancelled ? 'cancelled' : 'error',
      cancelled ? {} : { error: message, errorCode: classify(message) },
    )
    throw error
  }
}

/** Run one file, retrying once on the other source when the transfer fails. */
async function downloadFile(
  file: { file: string; url: string; alternatives?: string[] },
  target: string,
  options: {
    signal: AbortSignal
    base: number
    reportedTotal: number
    report(next: { received: number; total: number }): void
  },
): Promise<number> {
  const urls = [file.url, ...(file.alternatives ?? [])]
  let lastError: unknown = new Error('no download url')
  for (const url of urls) {
    try {
      return await downloadResumable(url, target, {
        signal: options.signal,
        baseBytes: options.base,
        ...(options.reportedTotal > 0 ? { modelBytes: options.reportedTotal } : {}),
        onProgress: (progress) => options.report(progress),
      })
    } catch (error) {
      if (options.signal.aborted) throw error
      lastError = error
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError))
}

/** Free space on the volume that holds the model folder, in GB. */
function diskFreeGB(target: string): number | undefined {
  try {
    const stats = statfsSync(target)
    return (Number(stats.bavail) * Number(stats.bsize)) / 1024 ** 3
  } catch {
    return undefined
  }
}

/** Remove one installed model (its whole directory). */
export function removeModel(modelId: string): void {
  if (!/^[a-z0-9]+(?:[.-][a-z0-9]+)*$/.test(modelId)) throw new Error('invalid model id')
  rmSync(modelDir(modelId), { recursive: true, force: true })
}

/** Called after a removal: a deleted model must not stay "active". */
export function clearActiveIf(modelId: string): void {
  const active = activeConfigPath()
  try {
    const raw: unknown = JSON.parse(readFileSync(active, 'utf8'))
    if ((raw as { modelId?: unknown })?.modelId !== modelId) return
    rmSync(active, { force: true })
  } catch {
    // nothing recorded
  }
}

export function installedSizeGB(modelId: string): number {
  const manifest = readModelManifest(modelId)
  if (!manifest) return 0
  try {
    if (typeof manifest.sourcePath === 'string' && manifest.sourcePath) {
      return Math.round((statSync(manifest.sourcePath).size / 1024 ** 3) * 10) / 10
    }
    const dir = modelDir(modelId)
    let bytes = 0
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isFile()) continue
      bytes += statSync(join(dir, entry.name)).size
    }
    return Math.round((bytes / 1024 ** 3) * 10) / 10
  } catch {
    return 0
  }
}

function sha256(path: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256')
    const stream = createReadStream(path)
    stream.on('data', (chunk) => hash.update(chunk))
    stream.on('error', reject)
    stream.on('end', () => resolve(hash.digest('hex')))
  })
}
