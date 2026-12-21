import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { Script } from 'node:vm'
import {
  buildTransferUrls,
  createTransferServer,
  lanIpv4Addresses,
  parseRange,
  sanitizeFileName,
  uniquePath,
} from '../src/main/file-transfer-server'

const temps: string[] = []

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  temps.push(dir)
  return dir
}

afterEach(() => {
  while (temps.length) {
    const dir = temps.pop()
    if (dir) rmSync(dir, { recursive: true, force: true })
  }
})

describe('sanitizeFileName', () => {
  it('strips directories and illegal characters', () => {
    expect(sanitizeFileName('../../etc/passwd')).toBe('passwd')
    expect(sanitizeFileName('..\\..\\a:b?.txt')).toBe('a_b_.txt')
    expect(sanitizeFileName('CON.txt')).toBe('_CON.txt')
    expect(sanitizeFileName('report.pdf')).toBe('report.pdf')
    expect(sanitizeFileName('  ')).toBe('file')
    expect(sanitizeFileName('..')).toBe('file')
  })

  it('keeps names short enough', () => {
    const long = 'a'.repeat(400) + '.txt'
    expect(Buffer.byteLength(sanitizeFileName(long), 'utf8')).toBeLessThanOrEqual(180)
  })
})

describe('uniquePath', () => {
  it('adds numbered suffixes', () => {
    const dir = tempDir('eo-unique-')
    writeFileSync(join(dir, 'a.txt'), 'x')
    expect(uniquePath(dir, 'a.txt')).toBe(join(dir, 'a (1).txt'))
    writeFileSync(join(dir, 'a (1).txt'), 'x')
    expect(uniquePath(dir, 'a.txt')).toBe(join(dir, 'a (2).txt'))
  })
})

describe('lan addresses', () => {
  it('drops loopback, IPv6 and link-local, private first, virtual last', () => {
    const ifaces = {
      eth0: [{ address: '192.168.1.20', family: 'IPv4', internal: false }],
      wlan0: [{ address: '10.0.0.5', family: 'IPv4', internal: false }],
      docker0: [{ address: '172.17.0.1', family: 'IPv4', internal: false }],
      link: [{ address: '169.254.1.1', family: 'IPv4', internal: false }],
      lo: [{ address: '127.0.0.1', family: 'IPv4', internal: true }],
      v6: [{ address: 'fe80::1', family: 'IPv6', internal: false }],
    } as unknown as NodeJS.Dict<import('node:os').NetworkInterfaceInfo[]>
    expect(lanIpv4Addresses(ifaces)).toEqual(['192.168.1.20', '10.0.0.5', '172.17.0.1'])
    expect(buildTransferUrls(4567, 'tok', ifaces)[0]).toBe('http://192.168.1.20:4567/t/tok')
  })
})

describe('parseRange', () => {
  it('handles full, partial, suffix and unsatisfiable ranges', () => {
    expect(parseRange(undefined, 10)).toEqual({ kind: 'full' })
    expect(parseRange('bytes=2-4', 10)).toEqual({ kind: 'partial', start: 2, end: 4 })
    expect(parseRange('bytes=5-', 10)).toEqual({ kind: 'partial', start: 5, end: 9 })
    expect(parseRange('bytes=-3', 10)).toEqual({ kind: 'partial', start: 7, end: 9 })
    expect(parseRange('bytes=10-', 10)).toEqual({ kind: 'unsatisfiable' })
    expect(parseRange('bytes=4-2', 10)).toEqual({ kind: 'unsatisfiable' })
    expect(parseRange('nonsense', 10)).toEqual({ kind: 'full' })
  })
})

describe('transfer server', () => {
  it('serves the page only with the token, streams downloads, receives uploads', async () => {
    const receiveDir = tempDir('eo-recv-')
    const sourceDir = tempDir('eo-src-')
    const source = join(sourceDir, 'hello world.txt')
    writeFileSync(source, 'abcdefghij')
    const srv = await createTransferServer({
      receiveDir,
      deviceName: 'TestPC',
      token: 'tok123',
      port: 0,
      host: '127.0.0.1',
    })
    try {
      const base = 'http://127.0.0.1:' + srv.port + '/t/tok123'
      expect(srv.urls.length).toBeGreaterThanOrEqual(0)

      const bad = await fetch('http://127.0.0.1:' + srv.port + '/t/wrong/state')
      expect(bad.status).toBe(404)

      const page = await fetch(base)
      expect(page.status).toBe(200)
      const html = await page.text()
      expect(html).toContain('选择文件发送')
      const inline = /<script>([\s\S]*?)<\/script>/.exec(html)
      expect(inline).not.toBeNull()
      // the phone page's own JS must parse: a broken script used to leave the
      // page showing the initial connecting status forever
      expect(() => new Script(inline![1]!)).not.toThrow()

      expect(srv.addFiles([source, source])).toBe(1)
      expect(srv.addFiles([sourceDir])).toBe(0)
      const state = (await (await fetch(base + '/state')).json()) as {
        deviceName: string
        files: Array<{ id: string; name: string; size: number; url: string }>
      }
      expect(state.deviceName).toBe('TestPC')
      expect(state.files).toHaveLength(1)
      const item = state.files[0]!
      expect(item.name).toBe('hello world.txt')
      expect(item.size).toBe(10)

      const full = await fetch(base + '/file/' + item.id)
      expect(full.status).toBe(200)
      expect(await full.text()).toBe('abcdefghij')
      expect(full.headers.get('content-disposition')).toContain('hello%20world.txt')

      const part = await fetch(base + '/file/' + item.id, { headers: { Range: 'bytes=2-4' } })
      expect(part.status).toBe(206)
      expect(part.headers.get('content-range')).toBe('bytes 2-4/10')
      expect(await part.text()).toBe('cde')
      expect(srv.outbox()[0]!.downloadCount).toBe(2)
      expect(srv.outbox()[0]!.downloadedAt).toBeTypeOf('number')

      const upUrl = base + '/upload?name=' + encodeURIComponent('../evil.txt')
      const up = await fetch(upUrl, { method: 'POST', body: 'hello phone' })
      expect(up.status).toBe(200)
      expect(existsSync(join(receiveDir, 'evil.txt'))).toBe(true)
      expect(readFileSync(join(receiveDir, 'evil.txt'), 'utf8')).toBe('hello phone')
      expect(srv.received()).toHaveLength(1)
      expect(srv.received()[0]!.name).toBe('evil.txt')

      const up2 = await fetch(upUrl, { method: 'POST', body: 'again' })
      expect(up2.status).toBe(200)
      expect(srv.received()[0]!.name).toBe('evil (1).txt')

      srv.removeOutbox(item.id)
      const gone = await fetch(base + '/file/' + item.id)
      expect(gone.status).toBe(404)
    } finally {
      await srv.close()
    }
  })

  it('returns 404 when the shared source file vanished', async () => {
    const receiveDir = tempDir('eo-recv2-')
    const sourceDir = tempDir('eo-src2-')
    const source = join(sourceDir, 'gone.bin')
    writeFileSync(source, 'data')
    const srv = await createTransferServer({
      receiveDir,
      token: 't2',
      port: 0,
      host: '127.0.0.1',
    })
    try {
      srv.addFiles([source])
      const id = srv.outbox()[0]!.id
      rmSync(source)
      const res = await fetch('http://127.0.0.1:' + srv.port + '/t/t2/file/' + id)
      expect(res.status).toBe(404)
    } finally {
      await srv.close()
    }
  })
})
