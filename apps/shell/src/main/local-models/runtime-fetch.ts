import { app } from 'electron'
import { createHash } from 'node:crypto'
import { createReadStream, existsSync, mkdirSync, rmSync, statSync } from 'node:fs'
import { execFile } from 'node:child_process'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { once } from 'node:events'
import { createWriteStream } from 'node:fs'
import runtimeManifest from '../../../../../tools/llama-runtime.json'
import { runtimeExeName, runtimeKey, userRuntimeDir } from './runtime'

/**
 * Downloads the pinned llama.cpp runtime from inside the app, so "local models"
 * never dead-ends on a missing binary the user cannot install by hand. Same pin
 * and same sha256 gate as tools/fetch-llama-runtime.mjs (one manifest, two
 * callers); the archive is verified before it is unpacked.
 *
 * Two transports on purpose: Node's fetch is tried first, and when a proxy
 * answers headers but stalls the body the OS curl (shipped with Windows 10+,
 * macOS and every Linux) takes over — that difference is real, not theoretical.
 */

const STALL_TIMEOUT_MS = 60_000
const CURL_TIMEOUT_MS = 30 * 60_000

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
}

function entryForPlatform(): Entry | null {
  const key = runtimeKey() as keyof typeof runtimeManifest.platforms
  const entry = runtimeManifest.platforms[key]
  if (!entry || !entry.url) return null
  return entry as Entry
}

export function runtimeDownloadInfo(): {
  available: boolean
  url: string
  installed: boolean
} {
  const entry = entryForPlatform()
  return {
    available: entry !== null && entry.sha256.length > 0,
    url: entry?.url ?? '',
    installed: existsSync(join(userRuntimeDir(), runtimeExeName())),
  }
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

/** Node fetch, streamed to disk with a stall timeout. */
async function fetchToFile(
  url: string,
  archive: string,
  onProgress: (progress: RuntimeDownloadProgress) => void,
): Promise<boolean> {
  const response = await fetch(url, {
    redirect: 'follow',
    signal: AbortSignal.timeout(STALL_TIMEOUT_MS),
  }).catch(() => null)
  if (!response || !response.ok || !response.body) return false
  const total = Number(response.headers.get('content-length') ?? 0)
  const file = createWriteStream(archive)
  const stream = Readable.fromWeb(response.body as Parameters<typeof Readable.fromWeb>[0])
  let received = 0
  let lastAt = Date.now()
  try {
    for await (const chunk of stream as AsyncIterable<Buffer>) {
      const buffer = Buffer.from(chunk)
      received += buffer.length
      if (!file.write(buffer)) await once(file, 'drain')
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

/** The OS curl, used when fetch stalls; progress is polled from the file size. */
function curlToFile(
  url: string,
  archive: string,
  onProgress: (progress: RuntimeDownloadProgress) => void,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      'curl',
      ['-L', '--retry', '2', '--retry-delay', '2', '-C', '-', '-o', archive, url],
      { timeout: CURL_TIMEOUT_MS },
      (error) => (error ? reject(error) : resolve()),
    )
    void child
    const poll = setInterval(() => {
      try {
        onProgress({ phase: 'downloading', received: statSync(archive).size, total: 0 })
      } catch {
        // not created yet
      }
    }, 500)
    child.on('close', () => clearInterval(poll))
    child.on('error', () => clearInterval(poll))
  })
}

/** Download, verify and unpack the runtime; resolves with the executable path. */
export async function installRuntime(
  onProgress: (progress: RuntimeDownloadProgress) => void,
): Promise<string> {
  const entry = entryForPlatform()
  if (!entry) throw new Error(`no pinned runtime for ${runtimeKey()}`)
  if (!entry.sha256) throw new Error('the pinned runtime has no checksum recorded')

  const dir = userRuntimeDir()
  mkdirSync(dir, { recursive: true })
  const archive = join(dir, `download.${entry.archive}`)
  rmSync(archive, { force: true })

  const fetched = await fetchToFile(entry.url, archive, onProgress)
  if (!fetched) {
    onProgress({ phase: 'downloading', received: 0, total: 0 })
    await curlToFile(entry.url, archive, onProgress)
  }

  onProgress({ phase: 'verifying', received: 0, total: 0 })
  const actual = await digestOf(archive)
  if (actual !== entry.sha256.toLowerCase()) {
    rmSync(archive, { force: true })
    throw new Error(`checksum mismatch (expected ${entry.sha256}, got ${actual})`)
  }

  onProgress({ phase: 'extracting', received: 0, total: 0 })
  await extract(archive, dir)
  rmSync(archive, { force: true })

  const exe = join(dir, runtimeExeName())
  if (!existsSync(exe)) throw new Error(`${runtimeExeName()} missing after extraction`)
  onProgress({ phase: 'done', received: 0, total: 0 })
  return exe
}
