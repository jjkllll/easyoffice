import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { KbExtractWorker } from '../src/main/kb/extract-worker-client'

const WORKER = join(__dirname, 'kb-extract-worker-test.mjs')
let worker: KbExtractWorker | null = null
let dir = ''

afterEach(() => {
  worker?.stop()
  worker = null
  if (dir) rmSync(dir, { recursive: true, force: true })
  dir = ''
})

describe('KbExtractWorker', () => {
  it('extracts in a worker and retires it after the idle period', async () => {
    worker = new KbExtractWorker(WORKER, { idleMs: 40, timeoutMs: 1000 })
    const result = await worker.extract('/docs/note.md')
    expect(result).toEqual({ kind: 'text', text: 'body of /docs/note.md' })
    expect(worker.workerIsRunning()).toBe(true)
    await new Promise((resolve) => setTimeout(resolve, 120))
    expect(worker.workerIsRunning()).toBe(false)
    // a fresh worker answers the next request
    expect(await worker.extract('/docs/next.md')).toEqual({
      kind: 'text',
      text: 'body of /docs/next.md',
    })
  })

  it('passes extraction errors through and recovers a wedged worker on timeout', async () => {
    worker = new KbExtractWorker(WORKER, { timeoutMs: 600, idleMs: 1000 })
    expect(await worker.extract('/docs/boom.md')).toEqual({ kind: 'error', error: 'boom' })
    const started = Date.now()
    expect(await worker.extract('/docs/hang.md')).toEqual({
      kind: 'error',
      error: 'extraction timed out',
    })
    expect(Date.now() - started).toBeGreaterThanOrEqual(500)
    // the wedged worker was replaced; the next request succeeds
    expect(await worker.extract('/docs/after.md')).toEqual({
      kind: 'text',
      text: 'body of /docs/after.md',
    })
  })

  it('fails pending requests when stopped', async () => {
    dir = mkdtempSync(join(tmpdir(), 'kb-worker-'))
    worker = new KbExtractWorker(WORKER, { timeoutMs: 5000, idleMs: 1000 })
    const pending = worker.extract('/docs/hang.md')
    await new Promise((resolve) => setTimeout(resolve, 30))
    worker.stop()
    expect(await pending).toEqual({ kind: 'error', error: 'extraction worker stopped' })
    expect(await worker.extract('/docs/after.md')).toEqual({
      kind: 'error',
      error: 'extraction worker stopped',
    })
  })
})
