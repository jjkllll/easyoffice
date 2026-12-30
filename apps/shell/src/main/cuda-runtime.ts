/**
 * Shared NVIDIA CUDA 12 runtime libraries. Both the CUDA llama.cpp runtime and
 * the CUDA sd-server bundle link against the same libcudart/libcublas, so one
 * download serves both settings pages. Installed under
 * <userData>/cuda/<platform>-<arch>; nativeRuntimeEnv() adds it to the child
 * library search path when present.
 */
import { app } from 'electron'
import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import {
  chmodSync,
  createReadStream,
  existsSync,
  mkdirSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import cudaRuntimeManifest from '../../../../tools/cuda-runtime.json'
import { cachedRuntimePackages } from './local-models/cloud-catalog'
import { downloadResumable } from './resumable-download'
import { releaseDownloadRoutes, rankRoutesBySpeed } from './download-routes'

export interface CudaRuntimeEntry {
  url: string
  sha256: string
  archive: string
  sizeBytes?: number
  minCuda: string
}

export interface CudaRuntimeProgress {
  phase: 'downloading' | 'verifying' | 'extracting'
  received: number
  total: number
}

const MARKER = '.installed'

export function cudaRuntimeEntry(): CudaRuntimeEntry | null {
  const key = `${process.platform}-${process.arch}`
  const cloud = cachedRuntimePackages()?.cuda?.libs?.[key]
  if (cloud?.url && cloud.sha256 && cloud.archive && cloud.minCuda) {
    return {
      url: cloud.url,
      sha256: cloud.sha256,
      archive: cloud.archive,
      ...(cloud.sizeBytes !== undefined ? { sizeBytes: cloud.sizeBytes } : {}),
      minCuda: cloud.minCuda,
    }
  }
  const entry = (cudaRuntimeManifest.platforms as Record<string, CudaRuntimeEntry | undefined>)[
    key as keyof typeof cudaRuntimeManifest.platforms
  ]
  return entry && entry.url && entry.sha256 ? entry : null
}

export function userCudaRuntimeDir(): string {
  return join(app.getPath('userData'), 'cuda', `${process.platform}-${process.arch}`)
}

export function cudaRuntimeInstalled(): boolean {
  return existsSync(join(userCudaRuntimeDir(), MARKER))
}

export function cudaRuntimeSizeBytes(): number {
  return cudaRuntimeEntry()?.sizeBytes ?? 0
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

function extractArchive(archive: string, target: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const isZip = archive.endsWith('.zip')
    const command = isZip ? (process.platform === 'win32' ? 'powershell' : 'unzip') : 'tar'
    const args = isZip
      ? process.platform === 'win32'
        ? [
            '-NoProfile',
            '-Command',
            `Expand-Archive -Force -LiteralPath '${archive}' -DestinationPath '${target}'`,
          ]
        : ['-oq', archive, '-d', target]
      : ['-xzf', archive, '-C', target]
    execFile(command, args, { timeout: 180_000 }, (error) => (error ? reject(error) : resolve()))
  })
}

function flattenSingleTopFolder(dir: string): void {
  const names = readdirSync(dir)
  if (names.length !== 1) return
  const top = join(dir, names[0]!)
  let isDir: boolean
  try {
    isDir = statSync(top).isDirectory()
  } catch {
    isDir = false
  }
  if (!isDir) return
  for (const name of readdirSync(top)) renameSync(join(top, name), join(dir, name))
  rmSync(top, { recursive: true, force: true })
}

function swapDirectory(staging: string, target: string): void {
  const backup = target + '.prev'
  rmSync(backup, { recursive: true, force: true })
  const hadOld = existsSync(target)
  if (hadOld) renameSync(target, backup)
  try {
    renameSync(staging, target)
  } catch (error) {
    if (hadOld) {
      try {
        renameSync(backup, target)
      } catch {
        // best effort restore
      }
    }
    throw error
  }
  rmSync(backup, { recursive: true, force: true })
}

/** Download, verify and unpack the shared CUDA 12 runtime libraries. */
export async function ensureCudaRuntime(
  onProgress: (progress: CudaRuntimeProgress) => void,
): Promise<string> {
  const dir = userCudaRuntimeDir()
  if (cudaRuntimeInstalled()) return dir
  const entry = cudaRuntimeEntry()
  if (!entry)
    throw new Error(`当前平台（${process.platform}-${process.arch}）没有可用的 CUDA 运行库包`)
  const parent = join(dir, '..')
  mkdirSync(parent, { recursive: true })
  const archive = join(parent, `download-cuda-${process.platform}-${process.arch}.${entry.archive}`)
  rmSync(archive, { force: true })
  rmSync(`${archive}.part`, { force: true })
  const routes = await rankRoutesBySpeed(releaseDownloadRoutes(entry.url))
  const failures: string[] = []
  let fetched = false
  for (const route of routes) {
    onProgress({ phase: 'downloading', received: 0, total: 0 })
    try {
      await downloadResumable(route.url, archive, {
        signal: new AbortController().signal,
        idleTimeoutMs: 60_000,
        onProgress: (progress) =>
          onProgress({ phase: 'downloading', received: progress.received, total: progress.total }),
      })
    } catch (error) {
      failures.push(`${route.label}: ${error instanceof Error ? error.message : String(error)}`)
      continue
    }
    onProgress({ phase: 'verifying', received: 0, total: 0 })
    const actual = await digestOf(archive)
    if (actual === entry.sha256.toLowerCase()) {
      fetched = true
      break
    }
    rmSync(archive, { force: true })
    rmSync(`${archive}.part`, { force: true })
    failures.push(route.label + '（校验失败）')
  }
  if (!fetched) {
    rmSync(archive, { force: true })
    rmSync(`${archive}.part`, { force: true })
    throw new Error('下载 CUDA 运行库失败' + (failures.length ? '：' + failures.join('、') : ''))
  }
  onProgress({ phase: 'extracting', received: 0, total: 0 })
  const staging = dir + '.staging'
  rmSync(staging, { recursive: true, force: true })
  mkdirSync(staging, { recursive: true })
  try {
    await extractArchive(archive, staging)
    rmSync(archive, { force: true })
    flattenSingleTopFolder(staging)
    if (process.platform !== 'win32') {
      for (const name of readdirSync(staging)) {
        if (name.startsWith('libcublas') || name.startsWith('libcudart')) {
          try {
            chmodSync(join(staging, name), 0o755)
          } catch {
            // permissions may stay as extracted
          }
        }
      }
    }
    if (readdirSync(staging).length === 0) throw new Error('CUDA 运行库解压后为空')
    writeFileSync(join(staging, MARKER), entry.sha256, 'utf8')
    swapDirectory(staging, dir)
  } catch (error) {
    rmSync(staging, { recursive: true, force: true })
    rmSync(archive, { force: true })
    throw error
  }
  return dir
}
