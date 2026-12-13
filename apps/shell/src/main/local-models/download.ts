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
  LLM_CATALOG,
  chooseSource,
  modelFileUrls,
  type DownloadSource,
  type ModelSpec,
  type SourceProbe,
} from '../../../../../packages/local-models/src'
import { downloadResumable } from '../resumable-download'

/**
 * Weight download for local LLMs. One transfer at a time (the plan's global
 * queue): two 5 GB models racing each other helps nobody and the progress
 * stream stays unambiguous.
 */

const PROBE_TIMEOUT_MS = 6_000

export interface DownloadProgressEvent {
  kind: 'llm'
  modelId: string
  phase: 'resolving' | 'downloading' | 'verifying' | 'done' | 'cancelled' | 'error'
  received: number
  total: number
  /** resolved source, once known */
  source?: 'modelscope' | 'huggingface' | 'mirror'
  error?: string
}

export type ProgressListener = (event: DownloadProgressEvent) => void

/** `<userData>/models/llm` — the same layout every local model kind follows. */
export function llmModelsRoot(): string {
  return join(app.getPath('userData'), 'models', 'llm')
}

export function modelDir(modelId: string): string {
  return join(llmModelsRoot(), modelId)
}

/** Installed models: a directory is installed only when its manifest is there. */
export function installedModels(): string[] {
  try {
    return readdirSync(llmModelsRoot(), { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .filter((entry) => existsSync(join(llmModelsRoot(), entry.name, 'manifest.json')))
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
  const sample = spec ?? LLM_CATALOG[0]
  const hf = sample ? modelFileUrls(sample, 'huggingface')[0]?.url : undefined
  const ms = sample ? modelFileUrls(sample, 'modelscope')[0]?.url : undefined
  const [huggingface, modelscope] = await Promise.all([
    hf ? latency(hf) : Promise.resolve(null),
    ms ? latency(ms) : Promise.resolve(null),
  ])
  return { modelscope, huggingface }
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
  // the plan's rule: the volume needs 1.2x the weights plus 1 GB of headroom
  const neededGB = spec.weightGB * 1.2 + 1
  const freeGB = diskFreeGB(llmModelsRoot())
  if (freeGB !== undefined && freeGB < neededGB) {
    throw new Error(
      `not enough disk space: ${freeGB.toFixed(1)} GB free, ${neededGB.toFixed(1)} GB needed`,
    )
  }
  const dir = modelDir(spec.id)
  mkdirSync(dir, { recursive: true })

  onProgress({ kind: 'llm', modelId: spec.id, phase: 'resolving', received: 0, total: 0 })
  const probe = await probeSources(spec)
  const source = chooseSource(options.source, probe, {
    modelscope: Boolean(spec.sources.modelscope),
  })
  const files = modelFileUrls(spec, source, options.mirrorBase)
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
    report(
      cancelled ? 'cancelled' : 'error',
      cancelled ? {} : { error: error instanceof Error ? error.message : String(error) },
    )
    throw error
  }
}

/** Run one file, retrying once on the other source when the transfer fails. */
async function downloadFile(
  file: { file: string; url: string },
  target: string,
  options: {
    signal: AbortSignal
    base: number
    reportedTotal: number
    report(next: { received: number; total: number }): void
  },
): Promise<number> {
  try {
    return await downloadResumable(file.url, target, {
      signal: options.signal,
      baseBytes: options.base,
      ...(options.reportedTotal > 0 ? { modelBytes: options.reportedTotal } : {}),
      onProgress: (progress) => options.report(progress),
    })
  } catch (error) {
    if (options.signal.aborted) throw error
    // one fallback: the same file from the other side of the wall
    const alternative = file.url.includes('modelscope.cn')
      ? file.url.replace(/^https:\/\/modelscope\.cn\/api\/v1\/models\//, 'https://huggingface.co/')
      : null
    if (!alternative) throw error
    const mapped = alternative
      .replace(/\/repo\?Revision=master&FilePath=/, '/resolve/main/')
      .replace(/\/repo\?Revision=master&FilePath=/, '')
    return downloadResumable(mapped, target, {
      signal: options.signal,
      baseBytes: options.base,
      ...(options.reportedTotal > 0 ? { modelBytes: options.reportedTotal } : {}),
      onProgress: (progress) => options.report(progress),
    })
  }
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
  const active = join(llmModelsRoot(), 'active.json')
  try {
    const raw: unknown = JSON.parse(readFileSync(active, 'utf8'))
    if ((raw as { modelId?: unknown })?.modelId !== modelId) return
    rmSync(active, { force: true })
  } catch {
    // nothing recorded
  }
}

export function installedSizeGB(modelId: string): number {
  const dir = modelDir(modelId)
  try {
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
