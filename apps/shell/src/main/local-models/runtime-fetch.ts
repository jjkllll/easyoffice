import { app } from 'electron'
import { createHash } from 'node:crypto'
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
import { execFile } from 'node:child_process'
import { dirname, join } from 'node:path'
import runtimeManifest from '../../../../../tools/llama-runtime.json'
import { runtimeExeName, runtimeKey, userCudaRuntimeDir, userRuntimeDir } from './runtime'
import { releaseDownloadRoutes, rankRoutesBySpeed } from '../download-routes'
import { downloadResumable } from '../resumable-download'
import { nativeRuntimeEnv, windowsExitHint } from '../native-env'
import { cudaSupport, cudaVersionAtLeast, pickCudaGpuVariant } from '../cuda-support'
import { cudaRuntimeEntry, cudaRuntimeInstalled, ensureCudaRuntime } from '../cuda-runtime'
import { cachedRuntimePackages } from './cloud-catalog'

/**
 * Downloads the pinned llama.cpp runtime from inside the app, so "local models"
 * never dead-ends on a missing binary the user cannot install by hand. Same pin
 * and same sha256 gate as tools/fetch-llama-runtime.mjs (one manifest, two
 * callers); the archive is verified before it is unpacked.
 *
 * Routes are GitHub plus its public pull-through mirrors, ranked by a short
 * throughput probe (domestic networks land on a mirror, foreign networks on
 * GitHub) and tried in order with a resumable transfer, so a stalled mirror
 * resumes from the same `.part` file on the next route.
 */

const STALL_TIMEOUT_MS = 60_000

export interface RuntimeDownloadProgress {
  phase: 'downloading' | 'verifying' | 'extracting' | 'done' | 'error'
  received: number
  total: number
  error?: string
}

interface Entry {
  url: string
  sha256: string
  archive: string
  binary: string
  sizeBytes?: number
  minSm?: number
  maxSm?: number
  version?: string
  label?: string
}

interface PlatformManifest extends Entry {
  cuda?: Entry[]
}

function platformEntry(): PlatformManifest | null {
  const key = runtimeKey() as keyof typeof runtimeManifest.platforms
  const entry = (runtimeManifest.platforms as Record<string, PlatformManifest | undefined>)[key]
  return entry ?? null
}

function entryForPlatform(): Entry | null {
  const entry = platformEntry()
  if (!entry || !entry.url) return null
  return entry
}

function cudaEntriesForPlatform(): Entry[] {
  const key = runtimeKey()
  const cloud = cachedRuntimePackages()?.cuda?.llama?.[key]
  const cloudEntries = Array.isArray(cloud)
    ? cloud
        .filter((entry) => entry && entry.url && entry.sha256)
        .map((entry) => ({ ...entry, binary: entry.binary ?? runtimeExeName() }))
    : []
  if (cloudEntries.length > 0) return cloudEntries
  const list = platformEntry()?.cuda
  return Array.isArray(list) ? list.filter((entry) => entry && entry.url && entry.sha256) : []
}

/** The CUDA llama.cpp package whose supported SM range matches this GPU/driver. */
async function selectCudaRuntimeForMachine(): Promise<{ entry: Entry; sizeBytes: number } | null> {
  const variants = cudaEntriesForPlatform()
  const libs = cudaRuntimeEntry()
  if (variants.length === 0 || !libs) return null
  const info = await cudaSupport()
  if (!cudaVersionAtLeast(info.driverCudaVersion, libs.minCuda)) return null
  const pick = pickCudaGpuVariant(info.gpus, variants)
  if (!pick) return null
  const sizeBytes =
    (pick.variant.sizeBytes ?? 0) + (cudaRuntimeInstalled() ? 0 : (libs.sizeBytes ?? 0))
  return { entry: pick.variant, sizeBytes }
}

export interface RuntimeDownloadInfo {
  available: boolean
  url: string
  installed: boolean
  cuda: {
    supported: boolean
    available: boolean
    installed: boolean
    sizeBytes: number
  }
}

export async function runtimeDownloadInfo(): Promise<RuntimeDownloadInfo> {
  const entry = entryForPlatform()
  const cuda = await selectCudaRuntimeForMachine()
  return {
    available: entry !== null && entry.sha256.length > 0,
    url: entry?.url ?? '',
    installed: findBinary(userRuntimeDir(), runtimeExeName()) !== null,
    cuda: {
      supported: cuda !== null,
      available: cuda !== null,
      installed: findBinary(userCudaRuntimeDir(), runtimeExeName()) !== null,
      sizeBytes: cuda?.sizeBytes ?? 0,
    },
  }
}

/** Locate the executable inside the unpacked runtime (releases may nest it in a folder). */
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

export function runtimeDownloadRoot(): string {
  return join(app.getPath('userData'), 'llama')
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

function extract(archive: string, target: string): Promise<void> {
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

function verifyRuntimeBinary(exe: string): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile(
      exe,
      ['--version'],
      { timeout: 20_000, windowsHide: true, env: nativeRuntimeEnv() },
      (error, stdout, stderr) => {
        if (!error) {
          resolve()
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
        reject(
          new Error(
            'runtime cannot run on this system' +
              (exit ? ' (' + exit + (hint ? ': ' + hint : '') + ')' : '') +
              (detail ? ': ' + detail : ''),
            { cause: error },
          ),
        )
      },
    )
  })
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
 * Download, verify, unpack, self-check and swap the runtime; resolves with the
 * executable path. variant 'cuda' installs the optional NVIDIA CUDA build and
 * its shared CUDA 12 runtime; the default keeps the Vulkan/CPU build.
 */
export async function installRuntime(
  onProgress: (progress: RuntimeDownloadProgress) => void,
  variant: 'vulkan' | 'cuda' = 'vulkan',
): Promise<string> {
  let entry: Entry | null
  if (variant === 'cuda') {
    const selection = await selectCudaRuntimeForMachine()
    if (!selection) throw new Error('当前显卡不支持可用的 llama.cpp CUDA 运行时')
    onProgress({ phase: 'downloading', received: 0, total: 0 })
    await ensureCudaRuntime((progress) =>
      onProgress({ phase: progress.phase, received: progress.received, total: progress.total }),
    )
    entry = selection.entry
  } else {
    entry = entryForPlatform()
  }
  if (!entry) throw new Error(`no pinned runtime for ${runtimeKey()}`)
  if (!entry.sha256) throw new Error('the pinned runtime has no checksum recorded')

  const dir = variant === 'cuda' ? userCudaRuntimeDir() : userRuntimeDir()
  const parent = join(dir, '..')
  mkdirSync(parent, { recursive: true })
  const archive = join(
    parent,
    `download-${runtimeKey()}${variant === 'cuda' ? '-cuda' : ''}.${entry.archive}`,
  )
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
        idleTimeoutMs: STALL_TIMEOUT_MS,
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
    failures.push(`${route.label}: checksum mismatch`)
  }
  if (!fetched) {
    rmSync(archive, { force: true })
    rmSync(`${archive}.part`, { force: true })
    throw new Error(`runtime download failed: ${failures.join(' | ')}`)
  }

  onProgress({ phase: 'extracting', received: 0, total: 0 })
  const staging = join(
    parent,
    `staging-${runtimeKey()}${variant === 'cuda' ? '-cuda' : ''}-${Date.now()}`,
  )
  mkdirSync(staging, { recursive: true })
  try {
    await extract(archive, staging)
    rmSync(archive, { force: true })
    const exeName = runtimeExeName()
    let exe = findBinary(staging, exeName)
    if (!exe) throw new Error(`${exeName} missing after extraction`)
    // releases may unpack into a single nested folder: flatten so the runtime
    // lookup (<runtimeDir>/<exe>) keeps working
    const root = join(staging, exeName)
    if (exe !== root) {
      const nested = dirname(exe)
      for (const name of readdirSync(nested)) {
        renameSync(join(nested, name), join(staging, name))
      }
      rmSync(nested, { recursive: true, force: true })
      exe = root
    }
    if (process.platform !== 'win32') {
      try {
        chmodSync(exe, 0o755)
      } catch {
        // permissions may stay as extracted; the self-check reports it next
      }
    }
    await verifyRuntimeBinary(exe)
    swapRuntimeDirectory(staging, dir)
  } catch (error) {
    rmSync(staging, { recursive: true, force: true })
    rmSync(archive, { force: true })
    throw error
  }
  const finalExe = join(dir, runtimeExeName())
  if (!existsSync(finalExe)) throw new Error(`${runtimeExeName()} missing after extraction`)
  onProgress({ phase: 'done', received: 0, total: 0 })
  return finalExe
}
