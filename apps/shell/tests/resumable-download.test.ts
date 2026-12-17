import { createServer, type Server } from 'node:http'
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { downloadResumable, totalFromContentRange } from '../src/main/resumable-download'

const roots: string[] = []
const servers: Server[] = []

function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), 'easyoffice-dl-'))
  roots.push(dir)
  return dir
}

async function serve(
  body: Buffer,
  options: { ignoreRange?: boolean; forceStatus?: number } = {},
): Promise<{ url: string; ranges: string[] }> {
  const ranges: string[] = []
  const server = createServer((req, res) => {
    const range = req.headers.range
    if (range) ranges.push(range)
    if (options.forceStatus) {
      res.statusCode = options.forceStatus
      res.end()
      return
    }
    const start = options.ignoreRange || !range ? 0 : Number(/bytes=(\d+)-/.exec(range)?.[1] ?? 0)
    const slice = body.subarray(start)
    const headers: Record<string, string> = { 'content-length': String(slice.length) }
    if (start > 0) headers['content-range'] = `bytes ${start}-${body.length - 1}/${body.length}`
    res.writeHead(start > 0 ? 206 : 200, headers)
    res.end(slice)
  })
  servers.push(server)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  const port = typeof address === 'object' && address ? address.port : 0
  return { url: `http://127.0.0.1:${port}/model.bin`, ranges }
}

afterEach(() => {
  for (const server of servers.splice(0)) server.close()
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('resumable download', () => {
  it('writes the file and clears the partial', async () => {
    const body = Buffer.from('speech model bytes')
    const { url } = await serve(body)
    const dir = scratch()
    const target = join(dir, 'model.bin')
    const received = await downloadResumable(url, target, {
      signal: new AbortController().signal,
    })
    expect(received).toBe(body.length)
    expect(readFileSync(target)).toEqual(body)
    expect(existsSync(`${target}.part`)).toBe(false)
  })

  it('continues from a partial with a Range request', async () => {
    const body = Buffer.alloc(64 * 1024)
    for (let i = 0; i < body.length; i++) body[i] = i % 251
    const { url, ranges } = await serve(body)
    const dir = scratch()
    const target = join(dir, 'model.bin')
    const half = 20_000
    writeFileSync(`${target}.part`, body.subarray(0, half))

    const received = await downloadResumable(url, target, {
      signal: new AbortController().signal,
    })
    expect(ranges).toEqual([`bytes=${half}-`])
    expect(received).toBe(body.length - half)
    expect(statSync(target).size).toBe(body.length)
    expect(readFileSync(target)).toEqual(body)
  })

  it('restarts when the server ignores Range', async () => {
    const body = Buffer.from('abcdefghij')
    const { url } = await serve(body, { ignoreRange: true })
    const dir = scratch()
    const target = join(dir, 'model.bin')
    writeFileSync(`${target}.part`, Buffer.from('abcdef'))
    const received = await downloadResumable(url, target, {
      signal: new AbortController().signal,
    })
    expect(received).toBe(body.length)
    expect(readFileSync(target)).toEqual(body)
  })

  it('treats 416 as "the partial is already complete"', async () => {
    const body = Buffer.from('done already')
    const { url } = await serve(body, { forceStatus: 416 })
    const dir = scratch()
    const target = join(dir, 'model.bin')
    writeFileSync(`${target}.part`, body)
    const received = await downloadResumable(url, target, {
      signal: new AbortController().signal,
    })
    expect(received).toBe(0)
    expect(readFileSync(target)).toEqual(body)
    expect(existsSync(`${target}.part`)).toBe(false)
  })

  it('rejects a 416 resume whose remote total disagrees with the partial size', async () => {
    const server = createServer((_req, res) => {
      res.writeHead(416, { 'content-range': 'bytes */3' })
      res.end()
    })
    servers.push(server)
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    const port = typeof address === 'object' && address ? address.port : 0
    const dir = scratch()
    const target = join(dir, 'model.bin')
    writeFileSync(`${target}.part`, Buffer.from('longer-than-remote'))
    await expect(
      downloadResumable(`http://127.0.0.1:${port}/model.bin`, target, {
        signal: new AbortController().signal,
      }),
    ).rejects.toThrow(/does not match remote size/)
    expect(existsSync(`${target}.part`)).toBe(false)
    expect(existsSync(target)).toBe(false)
  })

  it('reads the total out of Content-Range', () => {
    expect(totalFromContentRange('bytes 10-99/100')).toBe(100)
    expect(totalFromContentRange('bytes 10-99/*')).toBeNull()
    expect(totalFromContentRange(null)).toBeNull()
  })
})
