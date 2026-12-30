/**
 * Downloads the pinned sd-server runtime for platforms where it is not bundled
 * (Linux x64, macOS arm64). Windows x64 ships the same build in resources/sd.
 * The archive is verified against tools/sd-runtime.json before it is unpacked
 * into <userData>/sd/<platform>/.
 */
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
} from 'node:fs'
import { dirname, join } from 'node:path'
import manifest from '../../../../../tools/sd-runtime.json'
import { releaseDownloadRoutes, rankRoutesBySpeed } from '../download-routes'
import { downloadResumable } from '../resumable-download'
import { imageRuntimeExeName, imageRuntimeKey, userImageRuntimeDir } from './runtime'
import { nativeRuntimeEnv, windowsExitHint } from '../native-env'
import { cudaSupport, cudaVersionAtLeast, pickCudaGpuVariant } from '../cuda-support'
import { cudaRuntimeEntry, cudaRuntimeInstalled, ensureCudaRuntime } from '../cuda-runtime'
import { cachedRuntimePackages } from '../local-models/cloud-catalog'

export interface RuntimeFetchProgress {
  phase: 'downloading' | 'verifying' | 'extracting' | 'done' | 'error'
  received: number
  total: number
  error?: string
}

interface PlatformEntry {
  url: string
  sha256: string
  archive: string
  binary: string
  bundled?: boolean
}

export interface ImageCudaEntry extends PlatformEntry {
  label?: string
  sizeBytes?: number
  minSm: number
  maxSm: number
  version?: string
}

type PlatformManifest = PlatformEntry & { cuda?: ImageCudaEntry }

function platformEntry(): PlatformManifest | null {
  const key = imageRuntimeKey() as keyof typeof manifest.platforms
  const entry = (manifest.platforms as Record<string, PlatformManifest | undefined>)[key]
  return entry ?? null
}

export function runtimeEntryForPlatform(): PlatformEntry | null {
  const entry = platformEntry()
  return entry && entry.url && entry.sha256 ? entry : null
}

export function imageCudaEntryForPlatform(): ImageCudaEntry | null {
  const key = imageRuntimeKey()
  const cloud = cachedRuntimePackages()?.cuda?.sd?.[key]
  if (cloud?.url && cloud.sha256) {
    return {
      url: cloud.url,
      sha256: cloud.sha256,
      archive: cloud.archive || 'zip',
      binary: cloud.binary ?? imageRuntimeExeName(),
      ...(cloud.label ? { label: cloud.label } : {}),
      ...(cloud.version ? { version: cloud.version } : {}),
      ...(cloud.sizeBytes !== undefined ? { sizeBytes: cloud.sizeBytes } : {}),
      minSm: cloud.minSm ?? 0,
      maxSm: cloud.maxSm ?? 999,
    }
  }
  const entry = platformEntry()?.cuda
  return entry && entry.url && entry.sha256 ? entry : null
}

/** The CUDA package whose supported SM range matches this machine and driver. */
export async function imageCudaSelection(): Promise<{
  entry: ImageCudaEntry
  sizeBytes: number
} | null> {
  const entry = imageCudaEntryForPlatform()
  const libs = cudaRuntimeEntry()
  if (!entry || !libs) return null
  const info = await cudaSupport()
  if (!cudaVersionAtLeast(info.driverCudaVersion, libs.minCuda)) return null
  if (!pickCudaGpuVariant(info.gpus, [entry])) return null
  const sizeBytes = (entry.sizeBytes ?? 0) + (cudaRuntimeInstalled() ? 0 : (libs.sizeBytes ?? 0))
  return { entry, sizeBytes }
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

function findBinary(dir: string, want: string, depth = 0): string | null {
  if (depth > 3) return null
  let entries: Array<{ full: string; isDir: boolean }>
  try {
    entries = readdirSync(dir).map((name) => {
      const full = join(dir, name)
      let isDir: boolean
      try {
        isDir = statSync(full).isDirectory()
      } catch {
        isDir = false
      }
      return { full, isDir }
    })
  } catch {
    return null
  }
  for (const entry of entries) {
    if (!entry.isDir && entry.full.split(/[\\/]/).pop() === want) return entry.full
  }
  for (const entry of entries) {
    if (!entry.isDir) continue
    const hit = findBinary(entry.full, want, depth + 1)
    if (hit) return hit
  }
  return null
}

function verifyRuntimeBinary(exe: string): Promise<void> {
  const attempt = (args: string[]): Promise<Error | null> =>
    new Promise((resolve) => {
      execFile(
        exe,
        args,
        { timeout: 20_000, windowsHide: true, env: nativeRuntimeEnv() },
        (error, stdout, stderr) => {
          if (!error) {
            resolve(null)
            return
          }
          const code = typeof error.code === 'number' ? error.code : null
          const exit =
            code !== null
              ? 'exit ' +
                code +
                ' (0x' +
                (code >>> 0).toString(16).toUpperCase().padStart(8, '0') +
                ')'
              : ''
          const hint = windowsExitHint(code)
          const detail = `${stderr || stdout || error.message}`
            .trim()
            .split(/\r?\n/)
            .slice(-3)
            .join(' | ')
          resolve(
            new Error(
              '运行时无法启动' +
                (exit ? '（' + exit + (hint ? '：' + hint : '') + '）' : '') +
                (detail ? '：' + detail : ''),
              { cause: error },
            ),
          )
        },
      )
    })
  return (async () => {
    const first = await attempt(['--list-devices'])
    if (!first) return
    // a missing Vulkan driver can make the default probe exit before listing
    // the CPU backend; retry explicitly on CPU so CPU-only hosts still work
    const cpu = await attempt(['--list-devices', '--backend', 'cpu'])
    if (!cpu) return
    throw first
  })()
}

/** Swap the freshly extracted directory into place, keeping the old one on failure. */
function swapRuntimeDirectory(staging: string, target: string): void {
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

/**
 * Download, verify, unpack, self-check and locate sd-server. Resolves with the
 * new path; the caller re-probes the runtime afterwards. variant 'cuda' uses
 * the CUDA package and shared CUDA 12 runtime; the default keeps Vulkan/CPU.
 */
export async function fetchImageRuntime(
  onProgress: (progress: RuntimeFetchProgress) => void,
  variant: 'vulkan' | 'cuda' = 'vulkan',
): Promise<string> {
  let entry: PlatformEntry | null
  if (variant === 'cuda') {
    const selection = await imageCudaSelection()
    if (!selection) throw new Error('当前显卡不支持可用的 sd-server CUDA 运行时')
    onProgress({ phase: 'downloading', received: 0, total: 0 })
    await ensureCudaRuntime((progress) => onProgress(progress))
    entry = selection.entry
  } else {
    entry = runtimeEntryForPlatform()
  }
  if (!entry) throw new Error(`当前平台（${imageRuntimeKey()}）没有可下载的 sd-server 运行时`)
  const dir = userImageRuntimeDir(variant)
  const parent = join(dir, '..')
  mkdirSync(parent, { recursive: true })
  const archive = join(parent, `download-${imageRuntimeKey()}-${variant}.${entry.archive}`)
  rmSync(archive, { force: true })
  rmSync(`${archive}.part`, { force: true })
  const routes = await rankRoutesBySpeed(releaseDownloadRoutes(entry.url))
  const failures: string[] = []
  let fetched = false
  for (const route of routes) {
    onProgress({ phase: 'downloading', received: 0, total: 0 })
    const controller = new AbortController()
    try {
      await downloadResumable(route.url, archive, {
        signal: controller.signal,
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
    if (actual !== entry.sha256.toLowerCase()) {
      rmSync(archive, { force: true })
      rmSync(`${archive}.part`, { force: true })
      failures.push(route.label + '（校验失败）')
      continue
    }
    fetched = true
    break
  }
  if (!fetched) {
    rmSync(archive, { force: true })
    rmSync(`${archive}.part`, { force: true })
    onProgress({ phase: 'error', received: 0, total: 0, error: '下载运行时失败' })
    throw new Error(
      '下载 sd-server 运行时失败（网络不可用' +
        (failures.length > 0 ? '：' + failures.join('、') : '') +
        '）',
    )
  }
  onProgress({ phase: 'extracting', received: 0, total: 0 })
  const staging = dir + '.staging'
  rmSync(staging, { recursive: true, force: true })
  mkdirSync(staging, { recursive: true })
  try {
    await extractArchive(archive, staging)
    rmSync(archive, { force: true })
    const exeName = imageRuntimeExeName()
    let stagedExe = findBinary(staging, exeName)
    if (!stagedExe) throw new Error(`解压后没有找到 ${exeName}`)
    // nested release folders (e.g. sd-master-.../) must be flattened so the
    // fixed <runtimeDir>/<exe> lookup keeps working after the swap
    const root = join(staging, exeName)
    if (stagedExe !== root) {
      const nested = dirname(stagedExe)
      for (const name of readdirSync(nested)) {
        renameSync(join(nested, name), join(staging, name))
      }
      rmSync(nested, { recursive: true, force: true })
      stagedExe = root
    }
    if (process.platform !== 'win32') {
      try {
        chmodSync(stagedExe, 0o755)
      } catch {
        // permissions may stay as extracted; the self-check reports it next
      }
    }
    await verifyRuntimeBinary(stagedExe)
    swapRuntimeDirectory(staging, dir)
  } catch (error) {
    rmSync(staging, { recursive: true, force: true })
    rmSync(archive, { force: true })
    throw error
  }
  const exe = join(dir, imageRuntimeExeName())
  if (!existsSync(exe)) throw new Error(`解压后没有找到 ${imageRuntimeExeName()}`)
  onProgress({ phase: 'done', received: 0, total: 0 })
  return exe
}
