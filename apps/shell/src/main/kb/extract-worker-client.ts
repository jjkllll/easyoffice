import { Worker } from 'node:worker_threads'
import type { Extracted } from '../file-index/extract'
import type { WorkerRequest, WorkerResponse } from '../file-index/extract-worker'

export interface KbExtractWorkerOptions {
  timeoutMs?: number
  heapLimitMb?: number
  idleMs?: number
}

interface Pending {
  resolve: (result: Extracted) => void
  timer: NodeJS.Timeout
  worker: Worker
}

/**
 * Dedicated worker_threads extractor for the knowledge base: PDF/DOCX/PPTX
 * parsing cannot stall the shell main process. One request at a time (the
 * indexer is serial), bounded heap, timeout recycling and idle shutdown.
 */
export class KbExtractWorker {
  private worker: Worker | null = null
  private nextId = 1
  private readonly waiting = new Map<number, Pending>()
  private idleTimer: NodeJS.Timeout | null = null
  private stopped = false

  constructor(
    private readonly workerPath: string,
    private readonly options: KbExtractWorkerOptions = {},
  ) {}

  private timeoutMs(): number {
    return this.options.timeoutMs ?? 120_000
  }

  private heapLimitMb(): number {
    return this.options.heapLimitMb ?? 256
  }

  private idleMs(): number {
    return this.options.idleMs ?? 5_000
  }

  workerIsRunning(): boolean {
    return this.worker !== null
  }

  private failWorker(worker: Worker, message: string): void {
    for (const [id, pending] of [...this.waiting]) {
      if (pending.worker !== worker) continue
      clearTimeout(pending.timer)
      this.waiting.delete(id)
      pending.resolve({ kind: 'error', error: message })
    }
  }

  private ensureWorker(): Worker {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer)
      this.idleTimer = null
    }
    if (this.worker) return this.worker
    const worker = new Worker(this.workerPath, {
      resourceLimits: { maxOldGenerationSizeMb: this.heapLimitMb() },
    })
    worker.on('message', (msg: WorkerResponse) => {
      const pending = this.waiting.get(msg.id)
      if (!pending) return
      clearTimeout(pending.timer)
      this.waiting.delete(msg.id)
      pending.resolve(msg.type === 'extract' ? msg.result : { kind: 'error', error: 'unexpected worker reply' })
      this.scheduleIdle()
    })
    const drop = (message: string) => {
      if (this.worker === worker) this.worker = null
      this.failWorker(worker, message)
      this.scheduleIdle()
    }
    worker.on('error', (error) => drop(error instanceof Error ? error.message : String(error)))
    worker.on('exit', (code) => drop('extraction worker exited with code ' + String(code)))
    this.worker = worker
    return worker
  }

  private terminateWorker(): void {
    const worker = this.worker
    if (!worker) return
    this.worker = null
    this.failWorker(worker, 'extraction worker stopped')
    void worker.terminate()
  }

  private scheduleIdle(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer)
    if (this.waiting.size > 0 || this.stopped) return
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null
      if (this.waiting.size === 0 && !this.stopped) this.terminateWorker()
    }, this.idleMs())
    this.idleTimer.unref?.()
  }

  extract(path: string): Promise<Extracted> {
    if (this.stopped) return Promise.resolve({ kind: 'error', error: 'extraction worker stopped' })
    return new Promise((resolve) => {
      const id = this.nextId++
      let worker: Worker
      try {
        worker = this.ensureWorker()
      } catch (error) {
        resolve({ kind: 'error', error: error instanceof Error ? error.message : String(error) })
        return
      }
      const timer = setTimeout(() => {
        if (!this.waiting.has(id)) return
        this.waiting.delete(id)
        // a wedged parse must not block the queue: recycle the worker and fail this file
        if (this.worker === worker) this.worker = null
        this.failWorker(worker, 'extraction worker stopped')
        void worker.terminate()
        resolve({ kind: 'error', error: 'extraction timed out' })
        this.scheduleIdle()
      }, this.timeoutMs())
      this.waiting.set(id, { resolve, timer, worker })
      try {
        const request: WorkerRequest = { id, type: 'extract', path }
        worker.postMessage(request)
      } catch (error) {
        clearTimeout(timer)
        this.waiting.delete(id)
        resolve({ kind: 'error', error: error instanceof Error ? error.message : String(error) })
      }
    })
  }

  stop(): void {
    if (this.stopped) return
    this.stopped = true
    if (this.idleTimer) clearTimeout(this.idleTimer)
    this.idleTimer = null
    this.terminateWorker()
  }
}
