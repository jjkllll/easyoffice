/**
 * Downloads the pinned sd-server runtime for platforms where it is not bundled
 * (Linux x64, macOS arm64). Windows x64 ships the same build in resources/sd.
 * The archive is verified against tools/sd-runtime.json before it is unpacked
 * into <userData>/sd/<platform>/.
 */
import { app } from 'electron'
import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import {
  createReadStream,
  createWriteStream,
  mkdirSync,
  readdirSync,
  chmodSync,
  rmSync,
  statSync,
} from 'node:fs'
import { once } from 'node:events'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import manifest from '../../../../../tools/sd-runtime.json'
import { imageRuntimeExeName, imageRuntimeKey } from './runtime'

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

export function runtimeEntryForPlatform(): PlatformEntry | null {
  const key = imageRuntimeKey() as keyof typeof manifest.platforms
  const entry = (manifest.platforms as Record<string, PlatformEntry | undefined>)[key]
  return entry && entry.url && entry.sha256 ? entry : null
}

export function userImageRuntimeDir(): string {
  return join(app.getPath('userData'), 'sd', imageRuntimeKey())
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

/** Bytes/second of a short ranged read, 0 when the route does not answer. */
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

async function fetchToFile(
  url: string,
  archive: string,
  onProgress: (progress: RuntimeFetchProgress) => void,
): Promise<boolean> {
  const response = await fetch(url, { redirect: 'follow' }).catch(() => null)
  if (!response || !response.ok || !response.body) return false
  const total = Number(response.headers.get('content-length') ?? 0)
  const file = createWriteStream(archive)
  const stream = Readable.fromWeb(response.body as Parameters<typeof Readable.fromWeb>[0])
  let received = 0
  let lastAt = Date.now()
  try {
    for await (const chunk of stream as AsyncIterable<Buffer>) {
      received += chunk.length
      if (!file.write(chunk)) await once(file, 'drain')
      if (Date.now() - lastAt > 400) {
        lastAt = Date.now()
        onProgress({ phase: 'downloading', received, total })
      }
    }
  } finally {
    await new Promise<void>((resolve) => file.end(() => resolve()))
  }
  onProgress({ phase: 'downloading', received, total })
  return total === 0 || received === total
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

/**
 * Download, verify, unpack and locate sd-server. Resolves with the new path;
 * the caller re-probes the runtime afterwards.
 */
export async function fetchImageRuntime(
  onProgress: (progress: RuntimeFetchProgress) => void,
): Promise<string> {
  const entry = runtimeEntryForPlatform()
  if (!entry) throw new Error(`当前平台（${imageRuntimeKey()}）没有可下载的 sd-server 运行时`)
  const dir = userImageRuntimeDir()
  mkdirSync(dir, { recursive: true })
  const archive = join(dir, `download.${entry.archive}`)
  rmSync(archive, { force: true })
  const direct = entry.url
  const proxied = `https://gh-proxy.com/${entry.url}`
  const [directSpeed, proxySpeed] = await Promise.all([sampleSpeed(direct), sampleSpeed(proxied)])
  const urls = proxySpeed > directSpeed ? [proxied, direct] : [direct, proxied]
  let fetched = false
  for (const url of urls) {
    onProgress({ phase: 'downloading', received: 0, total: 0 })
    fetched = await fetchToFile(url, archive, onProgress).catch(() => false)
    if (fetched) break
    rmSync(archive, { force: true })
  }
  if (!fetched) {
    onProgress({ phase: 'error', received: 0, total: 0, error: '下载运行时失败' })
    throw new Error('下载 sd-server 运行时失败（网络不可用）')
  }
  onProgress({ phase: 'verifying', received: 0, total: 0 })
  const actual = await digestOf(archive)
  if (actual !== entry.sha256.toLowerCase()) {
    rmSync(archive, { force: true })
    throw new Error(
      `运行时校验失败（期望 ${entry.sha256.slice(0, 8)}…，实际 ${actual.slice(0, 8)}…）`,
    )
  }
  onProgress({ phase: 'extracting', received: 0, total: 0 })
  await extractArchive(archive, dir)
  rmSync(archive, { force: true })
  const exe = findBinary(dir, imageRuntimeExeName())
  if (!exe) throw new Error(`解压后没有找到 ${imageRuntimeExeName()}`)
  if (process.platform !== 'win32') {
    try {
      chmodSync(exe, 0o755)
    } catch {
      // permissions may stay as extracted; reported by the next probe
    }
  }
  onProgress({ phase: 'done', received: 0, total: 0 })
  return exe
}
