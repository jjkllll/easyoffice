/**
 * Local image-generation models (quantized GGUF / safetensors) and their
 * download pipeline. Weights live under <modelsRoot>/image/<id>/ — deletable and
 * re-downloadable at any time. The same file is probed on ModelScope (domestic,
 * fast), hf-mirror and huggingface.co; the fastest route is chosen per download
 * and every file is sha256-verified.
 */
import { createHash } from 'node:crypto'
import {
  copyFileSync,
  createReadStream,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { basename, extname, join } from 'node:path'
import { downloadResumable } from '../resumable-download'
import { imageModelsRoot } from '../local-models/download'
import { cachedCloudImageModels } from '../local-models/cloud-catalog'
import { textDecoderMatchForLlmFile } from './text-decoders'

export type ImageFileRole = 'model' | 'diffusion' | 'llm' | 'vae'

export interface ImageModelFile {
  /** local filename inside the model folder */
  path: string
  sizeBytes: number
  sha256: string
  role: ImageFileRole
  /** legacy repo-based sources (built-in catalogue / offline fallback) */
  repo: string
  msRepo?: string
  remotePath?: string
  /** explicit addresses from the cloud catalogue: 2 domestic + 2 international */
  cn1?: string
  cn2?: string
  intl1?: string
  intl2?: string
}

export interface ImageModelDef {
  id: string
  label: string
  note: string
  files: ImageModelFile[]
  /** true for a user-imported local GGUF file */
  imported?: boolean
}

export const IMAGE_MODEL_CATALOG: readonly ImageModelDef[] = [
  {
    id: 'sd15-q4',
    label: 'Stable Diffusion 1.5（Q4，1.5 GB）',
    note: '通用轻量模型，CPU 也能跑但较慢；建议 6 GB 以上显存',
    files: [
      {
        path: 'stable-diffusion-v1-5-pruned-emaonly-Q4_0.gguf',
        sizeBytes: 1566768416,
        sha256: 'b8944e9fe0b69b36ae1b5bb0185b3a7b8ef14347fe0fa9af6c64c4829022261f',
        role: 'model',
        repo: 'second-state/stable-diffusion-v1-5-GGUF',
        msRepo: 'second-state/stable-diffusion-v1-5-GGUF',
      },
    ],
  },
  {
    id: 'sd-turbo-q8',
    label: 'SD-Turbo（Q8，1.9 GB）',
    note: '4 步快速出图，适合 6–8 GB 显存',
    files: [
      {
        path: 'sd_turbo-f16-q8_0.gguf',
        sizeBytes: 2023745376,
        sha256: 'd50be7655f0a554cf8041c145d88b210bd5f3c545423119dee62ae08cae51580',
        role: 'model',
        repo: 'Green-Sky/SD-Turbo-GGUF',
      },
    ],
  },
  {
    id: 'sdxl-turbo-q8',
    label: 'SDXL-Turbo（Q8，3.9 GB）',
    note: '更高分辨率（1024），建议 8–12 GB 显存',
    files: [
      {
        path: 'sd_xl_turbo_1.0.q8_0.gguf',
        sizeBytes: 4098988672,
        sha256: 'f5659e6cdad699b1432870cc9fe811359e45c8a331687be505d0ba05c8364720',
        role: 'model',
        repo: 'OlegSkutte/sdxl-turbo-GGUF',
      },
    ],
  },
  {
    id: 'qwen-image-2.1-q4',
    label: 'Qwen-Image 2.1（Q4，约 9 GB）',
    note: '中文文字与排版最强；需 12 GB 以上显存',
    files: [
      {
        path: 'qwen_image_2.1-Q4_K.gguf',
        sizeBytes: 4197494816,
        sha256: '29f9c83c249ff0292fb2943fceddfa2319b446601866c82a4f8be062abea72c2',
        role: 'diffusion',
        repo: 'leejet/Qwen-Image-2.1-GGUF',
        msRepo: 'leejet/Qwen-Image-2.1-GGUF',
      },
      {
        path: 'Qwen3VL-8B-Instruct-Q4_K_M.gguf',
        sizeBytes: 5027784800,
        sha256: '67d1659bfe71b89d50b45a4ad1a9e5b997e5bb16ce5da66a6a6167abd569e9e2',
        role: 'llm',
        repo: 'Qwen/Qwen3-VL-8B-Instruct-GGUF',
        msRepo: 'Qwen/Qwen3-VL-8B-Instruct-GGUF',
      },
      {
        path: 'qwen_image_2.1_vae_bf16.safetensors',
        sizeBytes: 675509688,
        sha256: 'bb21f7473051e1ac368515dd3f2e15cd44d7a11748ee8823e1ddca3e4876b7c9',
        role: 'vae',
        repo: 'Comfy-Org/Qwen-Image-2.1',
        msRepo: 'Comfy-Org/Qwen-Image-2.1',
        remotePath: 'vae/qwen_image_2.1_vae_bf16.safetensors',
      },
    ],
  },
  {
    id: 'flux3-klein-q4',
    label: 'FLUX.3 Klein（Q4，约 6.0 GB）',
    note: '性价比最好：16 步出图，8–12 GB 显存起',
    files: [
      {
        path: 'flux3-image-klein-Q4_K.gguf',
        sizeBytes: 3514023104,
        sha256: '19ddbfbed61da4bb16ebf169aaf48e9e5db43aba557be1ee537e9f00f586092e',
        role: 'diffusion',
        repo: 'leejet/flux-3-image-klein-GGUF',
        msRepo: 'leejet/flux-3-image-klein-GGUF',
      },
      {
        path: 'Qwen3VL-4B-Instruct-Q4_K_M.gguf',
        sizeBytes: 2497281664,
        sha256: '66358cb18bb6b3b1b6675aa412c7a88ef01d228f481184d13668e5201c730a0a',
        role: 'llm',
        repo: 'Qwen/Qwen3-VL-4B-Instruct-GGUF',
        msRepo: 'Qwen/Qwen3-VL-4B-Instruct-GGUF',
      },
      {
        path: 'ae.safetensors',
        sizeBytes: 336211292,
        sha256: '868fe7b343cc8f3a19dbcfcafbc3d5f888802be3f89bd81b65b3621a066ce8f3',
        role: 'vae',
        repo: 'black-forest-labs/FLUX.2-dev',
        msRepo: 'black-forest-labs/FLUX.2-dev',
      },
    ],
  },
  {
    id: 'krea2-turbo-q4',
    label: 'Krea2 Turbo（Q4，约 9.3 GB）',
    note: '审美优先，8 步无 CFG；12 GB 以上显存',
    files: [
      {
        path: 'Krea-2-Turbo-Q4_K_M.gguf',
        sizeBytes: 7216993376,
        sha256: '273a98be1afe317bc7228403b6434647eaf866cebe6aff1980c401b950473807',
        role: 'diffusion',
        repo: 'realrebelai/KREA-2_GGUFs',
        msRepo: 'realrebelai/KREA-2_GGUFs',
        remotePath: 'TURBO/Krea-2-Turbo-Q4_K_M.gguf',
      },
      {
        path: 'Qwen3VL-4B-Instruct-Q4_K_M.gguf',
        sizeBytes: 2497281664,
        sha256: '66358cb18bb6b3b1b6675aa412c7a88ef01d228f481184d13668e5201c730a0a',
        role: 'llm',
        repo: 'Qwen/Qwen3-VL-4B-Instruct-GGUF',
        msRepo: 'Qwen/Qwen3-VL-4B-Instruct-GGUF',
      },
      {
        path: 'wan_2.1_vae.safetensors',
        sizeBytes: 253815318,
        sha256: '2fc39d31359a4b0a64f55876d8ff7fa8d780956ae2cb13463b0223e15148976b',
        role: 'vae',
        repo: 'Comfy-Org/Wan_2.1_ComfyUI_repackaged',
        msRepo: 'Comfy-Org/Wan_2.1_ComfyUI_repackaged',
        remotePath: 'split_files/vae/wan_2.1_vae.safetensors',
      },
    ],
  },
]

const ROLE_FLAG: Record<ImageFileRole, string> = {
  model: '--model',
  diffusion: '--diffusion-model',
  llm: '--llm',
  vae: '--vae',
}

interface ImportedRecord {
  id: string
  label: string
  fileName: string
  sizeBytes: number
  sha256: string
}

function importedIndexPath(): string {
  return join(imageModelsRoot(), '.imported.json')
}

function readImported(): ImportedRecord[] {
  try {
    const raw = JSON.parse(readFileSync(importedIndexPath(), 'utf8')) as unknown
    return Array.isArray(raw) ? (raw as ImportedRecord[]) : []
  } catch {
    return []
  }
}

function writeImported(list: ImportedRecord[]): void {
  mkdirSync(imageModelsRoot(), { recursive: true })
  writeFileSync(importedIndexPath(), JSON.stringify(list, null, 2), 'utf8')
}

/**
 * The active catalogue: the cloud list when the user last refreshed from the
 * service (built-in list otherwise), plus locally imported GGUF files. The list
 * and every download address therefore live on the server, not in this build.
 */
export function allImageModels(): ImageModelDef[] {
  const cloud = cachedCloudImageModels()
  const builtIn: ImageModelDef[] = cloud ?? [...IMAGE_MODEL_CATALOG]
  const imported: ImageModelDef[] = readImported().map((record) => ({
    id: record.id,
    label: record.label,
    note: '本地导入的 GGUF 模型',
    imported: true,
    files: [
      {
        path: record.fileName,
        sizeBytes: record.sizeBytes,
        sha256: record.sha256,
        role: 'model',
        repo: '',
      },
    ],
  }))
  return [...builtIn, ...imported]
}

export function imageModelById(id: string | null | undefined): ImageModelDef | null {
  return allImageModels().find((model) => model.id === id) ?? null
}

export function imageModelDir(id: string): string {
  return join(imageModelsRoot(), id)
}

function fileDone(dir: string, file: ImageModelFile): boolean {
  try {
    return statSync(join(dir, file.path)).size === file.sizeBytes
  } catch {
    return false
  }
}

export function imageModelInstalled(id: string): boolean {
  const model = imageModelById(id)
  if (!model) return false
  const dir = imageModelDir(id)
  return model.files.every((file) => fileDone(dir, file))
}

export interface ImageModelState {
  id: string
  label: string
  note: string
  installed: boolean
  /** sum of the file sizes in bytes */
  sizeBytes: number
  /** how many of the files are on disk */
  filesDone: number
  filesTotal: number
  /** true for a user-imported local GGUF file */
  imported?: boolean
  /** whether this model needs an external text decoder (llm role) */
  hasTextDecoder: boolean
  /** built-in standalone text decoder paired with this model's llm file */
  textDecoderId?: string
  textDecoderLabel?: string
}

function pairedTextDecoder(model: ImageModelDef): { id: string; label: string } | null {
  for (const file of model.files) {
    if (file.role !== 'llm') continue
    const match = textDecoderMatchForLlmFile(file)
    if (match) return match
  }
  return null
}

/** Built-in text decoder paired with an image model (null when none). */
export function imageModelTextDecoderPair(
  modelId: string | null | undefined,
): { id: string; label: string } | null {
  const model = imageModelById(modelId)
  return model ? pairedTextDecoder(model) : null
}

/** Local path of the model's own llm file (already downloaded with the model). */
export function imageModelLlmFilePath(modelId: string): string | null {
  const model = imageModelById(modelId)
  const file = model?.files.find((entry) => entry.role === 'llm')
  if (!file) return null
  const path = join(imageModelDir(modelId), file.path)
  return existsSync(path) ? path : null
}

export function listImageModels(): ImageModelState[] {
  return allImageModels().map((model) => {
    const dir = imageModelDir(model.id)
    const done = model.files.filter((file) => fileDone(dir, file)).length
    const paired = pairedTextDecoder(model)
    return {
      id: model.id,
      label: model.label,
      note: model.note,
      installed: done === model.files.length,
      sizeBytes: model.files.reduce((sum, file) => sum + file.sizeBytes, 0),
      filesDone: done,
      filesTotal: model.files.length,
      hasTextDecoder: model.files.some((file) => file.role === 'llm'),
      ...(paired ? { textDecoderId: paired.id, textDecoderLabel: paired.label } : {}),
      ...(model.imported ? { imported: true } : {}),
    }
  })
}

/** The sd-server arguments that load this model (absolute paths). */
export function imageModelArgs(id: string, textDecoderFile?: string | null): string[] {
  const model = imageModelById(id)
  if (!model) throw new Error(`unknown image model: ${id}`)
  const dir = imageModelDir(id)
  const args: string[] = []
  for (const file of model.files) {
    args.push(
      ROLE_FLAG[file.role],
      file.role === 'llm' && textDecoderFile ? textDecoderFile : join(dir, file.path),
    )
  }
  return args
}

const controllers = new Map<string, AbortController>()

export function cancelImageModelDownload(id: string): void {
  controllers.get(id)?.abort()
  controllers.delete(id)
}

export interface ImageModelProgress {
  modelId: string
  phase: 'download' | 'verifying' | 'done' | 'error' | 'cancelled'
  received: number
  total: number
  file?: string
  error?: string
}

function hfUrl(host: string, file: ImageModelFile, remotePath: string): string {
  const encoded = remotePath
    .split('/')
    .map((part) => encodeURIComponent(part))
    .join('/')
  return `${host}/${file.repo}/resolve/main/${encoded}`
}

function msUrl(file: ImageModelFile, remotePath: string): string | null {
  if (!file.msRepo) return null
  const path = file.msRepo ? remotePath : ''
  return `https://www.modelscope.cn/api/v1/models/${file.msRepo}/repo?Revision=master&FilePath=${encodeURIComponent(path)}`
}

type RouteKind = 'modelscope' | 'hf-mirror' | 'huggingface'

function urlFor(kind: RouteKind, file: ImageModelFile): string | null {
  const remote = file.remotePath ?? file.path
  if (kind === 'modelscope') return msUrl(file, remote)
  if (kind === 'hf-mirror') return hfUrl('https://hf-mirror.com', file, remote)
  return hfUrl('https://huggingface.co', file, remote)
}

async function sampleSpeed(url: string): Promise<number> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 4000)
  const started = Date.now()
  let bytes = 0
  try {
    const res = await fetch(url, {
      redirect: 'follow',
      signal: controller.signal,
      headers: { Range: 'bytes=0-131071' },
    })
    if (res.ok && res.body) {
      const reader = res.body.getReader()
      while (bytes < 131072) {
        const { done, value } = await reader.read()
        if (done) break
        bytes += value.byteLength
      }
      await reader.cancel().catch(() => undefined)
    }
  } catch {
    // timeout abort: bytes read so far still count
  } finally {
    clearTimeout(timer)
  }
  const seconds = Math.max(0.05, (Date.now() - started) / 1000)
  return bytes > 0 ? bytes / seconds : 0
}

/** Probe each route with the first missing file and return the fastest first. */
function explicitUrls(file: ImageModelFile): string[] {
  return [file.cn1, file.cn2, file.intl1, file.intl2].filter(
    (url): url is string => typeof url === 'string' && /^https?:\/\//i.test(url),
  )
}

async function routeOrder(model: ImageModelDef): Promise<RouteKind[]> {
  const dir = imageModelDir(model.id)
  const probeFile =
    model.files.find((file) => !fileDone(dir, file) && explicitUrls(file).length === 0) ??
    model.files.find((file) => explicitUrls(file).length === 0) ??
    null
  if (!probeFile) return []
  const kinds: RouteKind[] = ['modelscope', 'hf-mirror', 'huggingface']
  const probes = await Promise.all(
    kinds.map(async (kind) => {
      const url = urlFor(kind, probeFile)
      if (!url) return { kind, speed: 0 }
      return { kind, speed: await sampleSpeed(url) }
    }),
  )
  return probes
    .filter((probe) => probe.speed > 0)
    .sort((a, b) => b.speed - a.speed)
    .map((probe) => probe.kind)
}

function digestOf(path: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256')
    const stream = createReadStream(path)
    stream.on('data', (chunk) => hash.update(chunk))
    stream.on('error', reject)
    stream.on('end', () => resolve(hash.digest('hex')))
  })
}

/**
 * Download every missing file of one model. Files are resumed from .part,
 * checked against the pinned sha256, and retried on the next route when a route
 * fails (a 404, a stall, a checksum mismatch).
 */
export async function downloadImageModel(
  id: string,
  onProgress: (progress: ImageModelProgress) => void,
): Promise<void> {
  const model = imageModelById(id)
  if (!model) throw new Error(`unknown image model: ${id}`)
  const dir = imageModelDir(id)
  mkdirSync(dir, { recursive: true })
  const controller = new AbortController()
  controllers.set(id, controller)
  const total = model.files.reduce((sum, file) => sum + file.sizeBytes, 0)
  let completed = 0
  try {
    const order = await routeOrder(model)
    for (const file of model.files) {
      if (controller.signal.aborted) throw new Error('已取消')
      const target = join(dir, file.path)
      if (fileDone(dir, file)) {
        completed += file.sizeBytes
        continue
      }
      let done = false
      const failures: string[] = []
      const explicit = explicitUrls(file)
      let candidates: Array<{ label: string; url: string }>
      if (explicit.length > 0) {
        // explicit cloud addresses: fastest first, then the rest as fallbacks
        const speeds = await Promise.all(explicit.map(sampleSpeed))
        candidates = explicit
          .map((url, index) => ({ url, speed: speeds[index] ?? 0 }))
          .sort((a, b) => b.speed - a.speed)
          .map(({ url }) => ({
            label: url.includes('modelscope.cn')
              ? '国内源'
              : url.includes('hf-mirror.com')
                ? '国内镜像'
                : '国际源',
            url,
          }))
      } else {
        candidates = []
        for (const kind of order) {
          const url = urlFor(kind, file)
          if (url) candidates.push({ label: kind, url })
        }
      }
      if (candidates.length === 0) throw new Error('没有可用的下载源（模型站均不可达）')
      for (const candidate of candidates) {
        const url = candidate.url
        try {
          const base = completed
          const fileBytes = await downloadResumable(url, target, {
            signal: controller.signal,
            baseBytes: base,
            modelBytes: total,
            onProgress: (progress) =>
              onProgress({
                modelId: id,
                phase: 'download',
                received: progress.received,
                total,
                file: file.path,
              }),
          })
          let sizeOk = false
          try {
            sizeOk = statSync(target).size === file.sizeBytes
          } catch {
            sizeOk = false
          }
          if (!sizeOk) throw new Error(`大小不符（${fileBytes}/${file.sizeBytes} 字节）`)
          const actual = await digestOf(target)
          if (actual !== file.sha256) {
            rmSync(target, { force: true })
            rmSync(`${target}.part`, { force: true })
            throw new Error('sha256 校验失败')
          }
          done = true
          break
        } catch (error) {
          if (controller.signal.aborted) throw new Error('已取消', { cause: error })
          failures.push(
            `${candidate.label}: ${error instanceof Error ? error.message : String(error)}`.slice(
              0,
              80,
            ),
          )
        }
      }
      if (!done) {
        throw new Error(`${file.path} 下载失败（${failures.join(' · ')}`)
      }
      completed += file.sizeBytes
    }
    onProgress({ modelId: id, phase: 'verifying', received: total, total })
    writeFileSync(
      join(dir, '.installed.json'),
      JSON.stringify(
        {
          id,
          installedAt: new Date().toISOString(),
          files: model.files.map((file) => ({
            path: file.path,
            sizeBytes: file.sizeBytes,
            sha256: file.sha256,
          })),
        },
        null,
        2,
      ),
      'utf8',
    )
    onProgress({ modelId: id, phase: 'done', received: total, total })
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    onProgress({
      modelId: id,
      phase: controller.signal.aborted ? 'cancelled' : 'error',
      received: completed,
      total,
      error: message,
    })
    throw error
  } finally {
    controllers.delete(id)
  }
}

export function removeImageModel(id: string): void {
  cancelImageModelDownload(id)
  const dir = imageModelDir(id)
  if (existsSync(dir)) rmSync(dir, { recursive: true, force: true })
  const imported = readImported()
  if (imported.some((record) => record.id === id)) {
    writeImported(imported.filter((record) => record.id !== id))
  }
}

/**
 * Copy one local .gguf into the image model folder and register it. It appears
 * in the list like a catalog model and loads through --model like the
 * single-file checkpoints.
 */
export async function registerImportedImageModel(sourcePath: string): Promise<string> {
  const fileName = basename(sourcePath)
  if (extname(fileName).toLowerCase() !== '.gguf') throw new Error('只能导入 .gguf 文件')
  const stat = statSync(sourcePath)
  if (!stat.isFile() || stat.size < 1024 * 1024) throw new Error('文件不是有效的 GGUF 模型')
  const hash = await digestOf(sourcePath)
  const stem =
    fileName
      .replace(/\.gguf$/i, '')
      .toLowerCase()
      .replace(/[^a-z0-9._-]+/g, '-')
      .slice(0, 48) || 'model'
  const base = `local-${stem}`
  const taken = (candidate: string): boolean =>
    allImageModels().some((model) => model.id === candidate)
  let id = base
  let suffix = 2
  while (taken(id)) id = `${base}-${suffix++}`
  const dir = imageModelDir(id)
  mkdirSync(dir, { recursive: true })
  copyFileSync(sourcePath, join(dir, fileName))
  const record: ImportedRecord = {
    id,
    label: `本地 · ${fileName}`,
    fileName,
    sizeBytes: stat.size,
    sha256: hash,
  }
  writeImported([...readImported(), record])
  return id
}
