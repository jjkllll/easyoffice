/**
 * Resumable HTTP download for the speech-model archives. A 1 GB archive over a
 * domestic or flaky link is the normal case, so an interrupted transfer keeps
 * its `.part` file and the next attempt continues with a Range request instead
 * of starting over. No Electron imports: the unit tests drive it directly.
 */
import { createWriteStream, existsSync, renameSync, rmSync, statSync } from 'node:fs'
import { once } from 'node:events'
import { Readable } from 'node:stream'

const DEFAULT_IDLE_TIMEOUT_MS = 60_000

export interface DownloadProgress {
  /** bytes of the whole model transferred so far, including earlier files */
  received: number
  /** expected bytes of the whole model, 0 when the server does not say */
  total: number
}

export interface DownloadOptions {
  signal: AbortSignal
  /** bytes completed by earlier files of the same model (progress offset) */
  baseBytes?: number
  /** expected bytes of the whole model (progress denominator) */
  modelBytes?: number
  onProgress?: (progress: DownloadProgress) => void
  /** abort when no bytes arrive for this long (default 60 s) */
  idleTimeoutMs?: number
}

/** Total size when the response carries `Content-Range: bytes a-b/total`. */
export function totalFromContentRange(header: string | null): number | null {
  if (!header) return null
  const total = header.split('/')[1]?.trim()
  const value = Number(total)
  return Number.isFinite(value) && value > 0 ? value : null
}

/**
 * Downloads `url` to `target`, resuming from `target.part` when one exists.
 * Returns the bytes transferred by this attempt; the caller adds them to
 * `baseBytes`. A failed or cancelled transfer leaves the partial file behind.
 */
export async function downloadResumable(
  url: string,
  target: string,
  options: DownloadOptions,
): Promise<number> {
  const { signal } = options
  const baseBytes = options.baseBytes ?? 0
  const idleTimeoutMs = options.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS
  const part = `${target}.part`
  const already = existsSync(part) ? statSync(part).size : 0

  const stalled = new AbortController()
  let lastByteAt = Date.now()
  const watchdog = setInterval(() => {
    if (Date.now() - lastByteAt > idleTimeoutMs) stalled.abort()
  }, 5_000)
  const linked = AbortSignal.any([signal, stalled.signal])

  try {
    const response = await fetch(url, {
      redirect: 'follow',
      signal: linked,
      ...(already > 0 ? { headers: { Range: `bytes=${already}-` } } : {}),
    })
    if (response.status === 416) {
      // the server says there is nothing past `already`. It is only complete
      // when the advertised total (when present) matches the partial size.
      const remoteTotal = totalFromContentRange(response.headers.get('content-range'))
      if (remoteTotal !== null && remoteTotal !== already) {
        rmSync(part, { force: true })
        throw new Error(
          `resume offset ${already} does not match remote size ${remoteTotal}; restart the download`,
        )
      }
      renameSync(part, target)
      return 0
    }
    if (!response.ok || !response.body) throw new Error(`HTTP ${response.status}`)
    // a server that ignores Range answers 200 with the whole file: restart
    const resuming = response.status === 206 && already > 0
    if (!resuming && existsSync(part)) rmSync(part, { force: true })
    const offset = resuming ? already : 0
    const contentLength = Number(response.headers.get('content-length')) || 0
    const total =
      options.modelBytes ||
      totalFromContentRange(response.headers.get('content-range')) ||
      offset + contentLength

    const file = createWriteStream(part, { flags: resuming ? 'a' : 'w' })
    let received = 0
    let lastSent = 0
    const report = (force: boolean): void => {
      const now = Date.now()
      if (!force && now - lastSent < 250) return
      lastSent = now
      options.onProgress?.({ received: baseBytes + offset + received, total })
    }
    try {
      const stream = Readable.fromWeb(response.body as Parameters<typeof Readable.fromWeb>[0])
      for await (const chunk of stream as AsyncIterable<Buffer>) {
        lastByteAt = Date.now()
        received += chunk.byteLength
        if (!file.write(chunk)) await once(file, 'drain')
        report(false)
      }
    } finally {
      await new Promise<void>((resolve) => file.end(() => resolve()))
    }
    if (received === 0 && !resuming) throw new Error('empty response')
    if (contentLength > 0 && received !== contentLength) {
      throw new Error(
        `incomplete download: received ${received} of ${contentLength} bytes; retry to resume`,
      )
    }
    report(true)
    renameSync(part, target)
    return received
  } catch (err) {
    // the watchdog abort is a stall, not a user cancellation
    if (stalled.signal.aborted && !signal.aborted) {
      throw new Error(`download stalled (no data for ${Math.round(idleTimeoutMs / 1000)}s)`, {
        cause: err,
      })
    }
    throw err
  } finally {
    clearInterval(watchdog)
  }
}
