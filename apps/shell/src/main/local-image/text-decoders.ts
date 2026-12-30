import { createHash } from 'node:crypto'
import {
  copyFileSync,
  createReadStream,
  existsSync,
  linkSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { basename, extname, join } from 'node:path'
import { downloadResumable } from '../resumable-download'
import { rankRoutesBySpeed } from '../download-routes'
import { imageModelsRoot } from '../local-models/download'
import type {
  ImageTextDecoderProgress,
  ImageTextDecoderState,
} from '../../shared/image-text-decoder-api'

interface TextDecoderDef {
  id: string
  label: string
  note: string
  fileName: string
  sizeBytes: number
  sha256: string
  repo: string
  msRepo?: string
  remotePath?: string
  imported?: boolean
}

interface ImportedTextDecoder {
  id: string
  label: string
  fileName: string
  sizeBytes: number
  sha256: string
}

const TEXT_DECODER_CATALOG: readonly TextDecoderDef[] = [
  {
    id: 'qwen3vl-8b-q4',
    label: 'Qwen3VL-8B-Instruct（Q4_K_M，约 4.7 GB）',
    note: '用于 Qwen-Image 等需要 Qwen3-VL 8B 文字解码器的模型',
    fileName: 'Qwen3VL-8B-Instruct-Q4_K_M.gguf',
    sizeBytes: 5027784800,
    sha256: '67d1659bfe71b89d50b45a4ad1a9e5b997e5bb16ce5da66a6a6167abd569e9e2',
    repo: 'Qwen/Qwen3-VL-8B-Instruct-GGUF',
    msRepo: 'Qwen/Qwen3-VL-8B-Instruct-GGUF',
  },
  {
    id: 'qwen3vl-4b-q4',
    label: 'Qwen3VL-4B-Instruct（Q4_K_M，约 2.3 GB）',
    note: '用于 FLUX.3 Klein / Krea2 等需要 Qwen3-VL 4B 文字解码器的模型',
    fileName: 'Qwen3VL-4B-Instruct-Q4_K_M.gguf',
    sizeBytes: 2497281664,
    sha256: '66358cb18bb6b3b1b6675aa412c7a88ef01d228f481184d13668e5201c730a0a',
    repo: 'Qwen/Qwen3-VL-4B-Instruct-GGUF',
    msRepo: 'Qwen/Qwen3-VL-4B-Instruct-GGUF',
  },
] as const

/** Built-in text decoder paired with an image model's llm file (same file digest). */
export function textDecoderMatchForLlmFile(file: {
  sha256?: string
  sizeBytes?: number
}): { id: string; label: string } | null {
  if (typeof file.sha256 !== 'string' || typeof file.sizeBytes !== 'number') return null
  const found = TEXT_DECODER_CATALOG.find(
    (decoder) => decoder.sha256 === file.sha256 && decoder.sizeBytes === file.sizeBytes,
  )
  return found ? { id: found.id, label: found.label } : null
}

/**
 * Install a built-in text decoder from an already downloaded model file with
 * the same digest (hardlink, copy fallback) instead of fetching it twice.
 */
export function installTextDecoderFromFile(id: string, sourcePath: string): boolean {
  const model = TEXT_DECODER_CATALOG.find((entry) => entry.id === id)
  if (!model || !existsSync(sourcePath)) return false
  try {
    const info = statSync(sourcePath)
    if (!info.isFile() || info.size !== model.sizeBytes) return false
  } catch {
    return false
  }
  const dir = decoderDir(model.id)
  mkdirSync(dir, { recursive: true })
  if (fileDone(dir, model)) return true
  const target = join(dir, model.fileName)
  try {
    linkSync(sourcePath, target)
  } catch {
    try {
      copyFileSync(sourcePath, target)
    } catch {
      return false
    }
  }
  return fileDone(dir, model)
}

const controllers = new Map<string, AbortController>()

function textDecoderRoot(): string {
  const root = join(imageModelsRoot(), 'text-decoders')
  mkdirSync(root, { recursive: true })
  return root
}

function importedIndexPath(): string {
  return join(textDecoderRoot(), '.imported.json')
}

function readImported(): ImportedTextDecoder[] {
  try {
    const raw = JSON.parse(readFileSync(importedIndexPath(), 'utf8')) as unknown
    return Array.isArray(raw) ? (raw as ImportedTextDecoder[]) : []
  } catch {
    return []
  }
}

function writeImported(list: ImportedTextDecoder[]): void {
  mkdirSync(textDecoderRoot(), { recursive: true })
  writeFileSync(importedIndexPath(), JSON.stringify(list, null, 2), 'utf8')
}

function allTextDecoders(): TextDecoderDef[] {
  const imported = readImported().map((record) => ({
    id: record.id,
    label: record.label,
    note: '本地导入的文字解码器',
    fileName: record.fileName,
    sizeBytes: record.sizeBytes,
    sha256: record.sha256,
    repo: '',
    imported: true,
  }))
  return [...TEXT_DECODER_CATALOG, ...imported]
}

function decoderDir(id: string): string {
  return join(textDecoderRoot(), id)
}

function fileDone(dir: string, file: TextDecoderDef): boolean {
  try {
    return statSync(join(dir, file.fileName)).size === file.sizeBytes
  } catch {
    return false
  }
}

export function imageTextDecoderModels(): ImageTextDecoderState[] {
  return allTextDecoders().map((model) => {
    const dir = decoderDir(model.id)
    return {
      id: model.id,
      label: model.label,
      note: model.note,
      fileName: model.fileName,
      sizeBytes: model.sizeBytes,
      installed: fileDone(dir, model),
      ...(model.imported ? { imported: true } : {}),
    }
  })
}

export function imageTextDecoderFile(id: string | null | undefined): string | null {
  if (!id) return null
  const model = allTextDecoders().find((entry) => entry.id === id)
  if (!model) return null
  const path = join(decoderDir(model.id), model.fileName)
  return existsSync(path) ? path : null
}

export function imageTextDecoderInstalled(id: string): boolean {
  const model = allTextDecoders().find((entry) => entry.id === id)
  if (!model) return false
  return fileDone(decoderDir(model.id), model)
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

function urlFor(
  kind: 'modelscope' | 'hf-mirror' | 'huggingface',
  file: TextDecoderDef,
): string | null {
  const remote = file.remotePath ?? file.fileName
  if (kind === 'modelscope') {
    if (!file.msRepo) return null
    return `https://www.modelscope.cn/api/v1/models/${file.msRepo}/repo?Revision=master&FilePath=${encodeURIComponent(remote)}`
  }
  const host = kind === 'hf-mirror' ? 'https://hf-mirror.com' : 'https://huggingface.co'
  return `${host}/${file.repo}/resolve/main/${remote
    .split('/')
    .map((part) => encodeURIComponent(part))
    .join('/')}`
}

export function cancelTextDecoderDownload(id: string): void {
  controllers.get(id)?.abort()
  controllers.delete(id)
}

export async function downloadTextDecoder(
  id: string,
  onProgress: (progress: ImageTextDecoderProgress) => void,
): Promise<void> {
  const model = allTextDecoders().find((entry) => entry.id === id)
  if (!model) throw new Error(`未知的文字解码器：${id}`)
  if (model.imported) throw new Error('本地导入的文字解码器无需下载')
  const dir = decoderDir(model.id)
  mkdirSync(dir, { recursive: true })
  const target = join(dir, model.fileName)
  if (fileDone(dir, model)) {
    onProgress({ modelId: id, phase: 'done', received: model.sizeBytes, total: model.sizeBytes })
    return
  }
  const controller = new AbortController()
  controllers.set(id, controller)
  const rawCandidates: Array<{ label: string; url: string }> = []
  for (const kind of ['modelscope', 'hf-mirror', 'huggingface'] as const) {
    const url = urlFor(kind, model)
    if (url) rawCandidates.push({ label: kind, url })
  }
  if (rawCandidates.length === 0) throw new Error('没有可用的文字解码器下载源')
  const candidates = await rankRoutesBySpeed(rawCandidates)
  const failures: string[] = []
  try {
    for (const candidate of candidates) {
      if (controller.signal.aborted) throw new Error('已取消')
      try {
        const bytes = await downloadResumable(candidate.url, target, {
          signal: controller.signal,
          baseBytes: 0,
          modelBytes: model.sizeBytes,
          onProgress: (progress) =>
            onProgress({
              modelId: id,
              phase: 'download',
              received: progress.received,
              total: model.sizeBytes,
              file: model.fileName,
            }),
        })
        if (!fileDone(dir, model)) throw new Error(`大小不符（${bytes}/${model.sizeBytes} 字节）`)
        onProgress({
          modelId: id,
          phase: 'verifying',
          received: model.sizeBytes,
          total: model.sizeBytes,
        })
        const actual = await digestOf(target)
        if (actual !== model.sha256) {
          rmSync(target, { force: true })
          rmSync(`${target}.part`, { force: true })
          throw new Error('sha256 校验失败')
        }
        onProgress({
          modelId: id,
          phase: 'done',
          received: model.sizeBytes,
          total: model.sizeBytes,
        })
        return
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
    throw new Error(`文字解码器下载失败（${failures.join(' · ')}）`)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    onProgress({
      modelId: id,
      phase: controller.signal.aborted ? 'cancelled' : 'error',
      received: 0,
      total: model.sizeBytes,
      error: message,
    })
    throw error
  } finally {
    controllers.delete(id)
  }
}

export async function importImageTextDecoder(sourcePath: string): Promise<ImageTextDecoderState[]> {
  if (!sourcePath || !existsSync(sourcePath)) throw new Error('找不到本地文字解码器文件')
  const fileName = basename(sourcePath)
  const ext = extname(fileName).toLowerCase()
  if (ext !== '.gguf' && ext !== '.safetensors') {
    throw new Error('文字解码器只支持 .gguf 或 .safetensors 文件')
  }
  let stat
  try {
    stat = statSync(sourcePath)
  } catch {
    throw new Error('无法读取本地文字解码器文件')
  }
  if (!stat.isFile() || stat.size <= 0) throw new Error('文件不是有效的文字解码器模型')
  const hash = await digestOf(sourcePath)
  const stem =
    fileName
      .replace(/\.(gguf|safetensors)$/i, '')
      .toLowerCase()
      .replace(/[^a-z0-9._-]+/g, '-')
      .slice(0, 48) || 'decoder'
  const base = `local-${stem}`
  const taken = new Set(allTextDecoders().map((entry) => entry.id))
  let id = base
  let suffix = 2
  while (taken.has(id)) id = `${base}-${suffix++}`
  const dir = decoderDir(id)
  mkdirSync(dir, { recursive: true })
  copyFileSync(sourcePath, join(dir, fileName))
  const record: ImportedTextDecoder = {
    id,
    label: `本地 · ${fileName}`,
    fileName,
    sizeBytes: stat.size,
    sha256: hash,
  }
  writeImported([...readImported(), record])
  return imageTextDecoderModels()
}

export function removeImageTextDecoder(id: string): void {
  const model = allTextDecoders().find((entry) => entry.id === id)
  if (!model) throw new Error(`未知的文字解码器：${id}`)
  cancelTextDecoderDownload(id)
  const dir = decoderDir(id)
  if (existsSync(dir)) rmSync(dir, { recursive: true, force: true })
  const imported = readImported()
  if (imported.some((record) => record.id === id)) {
    writeImported(imported.filter((record) => record.id !== id))
  }
}
