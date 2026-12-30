import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Script } from 'node:vm'
import { afterEach, describe, expect, it } from 'vitest'
import {
  buildShareUrls,
  createTransferServer,
  lanIpv4Addresses,
  parseRange,
  sanitizeFileName,
  uniquePath,
} from '../src/main/file-transfer-server'
import {
  createPeerTable,
  decodeAnnouncement,
  encodeAnnouncement,
  lanBroadcastTargets,
  type LanAnnouncement,
} from '../src/main/lan-discovery'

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
    expect(buildShareUrls(4567, ifaces)[0]).toBe('http://192.168.1.20:4567/')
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

describe('LAN share node', () => {
  it('serves LAN shares without tokens and filters group shares by viewer', async () => {
    const receiveDir = tempDir('eo-recv-')
    const sourceDir = tempDir('eo-src-')
    const make = (name: string, content: string): string => {
      const p = join(sourceDir, name)
      writeFileSync(p, content)
      return p
    }
    const lanSource = make('lan.txt', 'abcdefghij')
    const g1Source = make('g1.txt', 'group one')
    const g2Source = make('g2.txt', 'group lan')
    const g3Source = make('g3.txt', 'group three')
    const contactSource = make('contact.txt', 'for contacts only')
    const names: Record<string, string> = { g1: 'G1', g2: 'G2', g3: 'G3' }
    const srv = await createTransferServer({
      receiveDir,
      deviceName: 'TestPC',
      nodeId: 'node-test',
      port: 0,
      host: '127.0.0.1',
      resolveViewer: async (authorization) => {
        if (authorization === 'Bearer member') return { userId: 'u_member', groupIds: ['g1'] }
        if (authorization === 'Bearer contact') return { userId: 'u_contact', groupIds: [] }
        return { groupIds: [] }
      },
      lanGroupIds: () => ['g2'],
      groupName: (groupId) => names[groupId],
      contactIds: () => ['u_contact'],
      ownerId: () => 'u_owner',
      ownerEmail: () => 'owner@example.com',
    })
    try {
      const base = 'http://127.0.0.1:' + srv.port

      const page = await fetch(base)
      expect(page.status).toBe(200)
      const html = await page.text()
      expect(html).toContain('选择文件发送')
      const inline = /<script>([\s\S]*?)<\/script>/.exec(html)
      expect(inline).not.toBeNull()
      // the browser page script must parse
      expect(() => new Script(inline![1]!)).not.toThrow()

      expect(
        srv.addFiles([
          { path: lanSource, scope: 'lan' },
          { path: g1Source, scope: 'group', groupId: 'g1' },
          { path: g2Source, scope: 'group', groupId: 'g2' },
          { path: g3Source, scope: 'group', groupId: 'g3' },
          { path: contactSource, scope: 'contact' },
          { path: lanSource, scope: 'lan' },
        ]),
      ).toBe(5)
      expect(srv.outbox()).toHaveLength(5)

      const anon = (await (await fetch(base + '/api/shares')).json()) as {
        nodeId: string
        name: string
        ownerId?: string
        ownerEmail?: string
        files: Array<{ id: string; name: string; url: string; scope: string; groupName?: string }>
      }
      expect(anon.nodeId).toBe('node-test')
      expect(anon.name).toBe('TestPC')
      expect(anon.ownerId).toBe('u_owner')
      expect(anon.ownerEmail).toBe('owner@example.com')
      expect(anon.files.map((f) => f.name).sort()).toEqual(['g2.txt', 'lan.txt'])
      const lanFile = anon.files.find((f) => f.name === 'lan.txt')!
      const g2File = anon.files.find((f) => f.name === 'g2.txt')!
      expect(lanFile.groupName).toBeUndefined()
      expect(g2File).toMatchObject({ scope: 'group', groupId: 'g2', groupName: 'G2' })

      const member = (await (
        await fetch(base + '/api/shares', { headers: { Authorization: 'Bearer member' } })
      ).json()) as { files: Array<{ name: string }> }
      expect(member.files.map((f) => f.name).sort()).toEqual(['g1.txt', 'g2.txt', 'lan.txt'])

      // contact-scoped share: visible only to the owner's contacts
      const asContact = (await (
        await fetch(base + '/api/shares', { headers: { Authorization: 'Bearer contact' } })
      ).json()) as { files: Array<{ name: string; scope: string }> }
      expect(asContact.files.map((f) => f.name).sort()).toEqual([
        'contact.txt',
        'g2.txt',
        'lan.txt',
      ])
      const contactShare = srv.outbox().find((f) => f.name === 'contact.txt')!
      expect((await fetch(base + contactShare.url)).status).toBe(404)
      expect(
        (
          await fetch(base + contactShare.url, {
            headers: { Authorization: 'Bearer member' },
          })
        ).status,
      ).toBe(404)
      const contactFile = await fetch(base + contactShare.url, {
        headers: { Authorization: 'Bearer contact' },
      })
      expect(contactFile.status).toBe(200)
      expect(await contactFile.text()).toBe('for contacts only')

      // LAN share: no token needed, Range works and download count updates
      const full = await fetch(base + lanFile.url)
      expect(full.status).toBe(200)
      expect(await full.text()).toBe('abcdefghij')
      const part = await fetch(base + lanFile.url, { headers: { Range: 'bytes=2-4' } })
      expect(part.status).toBe(206)
      expect(part.headers.get('content-range')).toBe('bytes 2-4/10')
      expect(await part.text()).toBe('cde')
      expect(srv.outbox().find((f) => f.id === lanFile.id)!.downloadCount).toBe(2)

      // group-only share is hidden from anonymous requests, even by direct URL
      const g1 = srv.outbox().find((f) => f.name === 'g1.txt')!
      expect((await fetch(base + g1.url)).status).toBe(404)
      const g1AsMember = await fetch(base + g1.url, { headers: { Authorization: 'Bearer member' } })
      expect(g1AsMember.status).toBe(200)
      expect(await g1AsMember.text()).toBe('group one')
      // lan-visible group share is readable anonymously
      expect(await (await fetch(base + g2File.url)).text()).toBe('group lan')

      // phone upload flows into receiveDir and received list
      const upUrl = base + '/api/upload?name=' + encodeURIComponent('../evil.txt')
      const up = await fetch(upUrl, { method: 'POST', body: 'hello phone' })
      expect(up.status).toBe(200)
      expect(readFileSync(join(receiveDir, 'evil.txt'), 'utf8')).toBe('hello phone')
      const up2 = await fetch(upUrl, { method: 'POST', body: 'again' })
      expect(up2.status).toBe(200)
      expect(srv.received().map((r) => r.name)).toEqual(['evil (1).txt', 'evil.txt'])

      // a locally downloaded peer file can also be recorded in the received list
      const downloaded = join(receiveDir, 'local.txt')
      writeFileSync(downloaded, 'downloaded')
      expect(srv.recordReceived('local.txt', downloaded).size).toBe(10)

      srv.removeOutbox(g1.id)
      expect(
        (await fetch(base + g1.url, { headers: { Authorization: 'Bearer member' } })).status,
      ).toBe(404)
      expect(srv.shareConfigs().some((c) => c.path === lanSource)).toBe(true)
      expect(srv.shareConfigs().some((c) => c.scope === 'group' && c.groupId === 'g2')).toBe(true)
    } finally {
      await srv.close()
    }
  })

  it('returns 404 when a shared source file vanishes', async () => {
    const receiveDir = tempDir('eo-recv2-')
    const sourceDir = tempDir('eo-src2-')
    const source = join(sourceDir, 'gone.bin')
    writeFileSync(source, 'data')
    const srv = await createTransferServer({
      receiveDir,
      port: 0,
      host: '127.0.0.1',
    })
    try {
      srv.addFiles([{ path: source, scope: 'lan' }])
      const item = srv.outbox()[0]!
      rmSync(source)
      const res = await fetch('http://127.0.0.1:' + srv.port + item.url)
      expect(res.status).toBe(404)
      expect(existsSync(source)).toBe(false)
    } finally {
      await srv.close()
    }
  })
})

describe('LAN discovery', () => {
  it('round-trips announcements and rejects malformed ones', () => {
    const announcement: LanAnnouncement = {
      app: 'easyoffice-lan',
      protocol: 1,
      nodeId: 'abc123',
      name: 'Office-PC',
      port: 4567,
    }
    expect(decodeAnnouncement(encodeAnnouncement(announcement))).toEqual(announcement)
    expect(decodeAnnouncement('not json')).toBeNull()
    expect(
      decodeAnnouncement(
        JSON.stringify({ app: 'something-else', protocol: 1, nodeId: 'x', name: 'x', port: 1 }),
      ),
    ).toBeNull()
    expect(
      decodeAnnouncement(
        JSON.stringify({ app: 'easyoffice-lan', protocol: 1, nodeId: 'x', name: 'x', port: 0 }),
      ),
    ).toBeNull()
  })

  it('includes every IPv4 interface subnet broadcast', () => {
    const ifaces = {
      eth0: [
        { address: '192.168.1.20', netmask: '255.255.255.0', family: 'IPv4', internal: false },
      ],
      wlan0: [{ address: '10.0.0.5', netmask: '255.255.0.0', family: 'IPv4', internal: false }],
      lo: [{ address: '127.0.0.1', netmask: '255.0.0.0', family: 'IPv4', internal: true }],
      v6: [
        { address: 'fe80::1', netmask: 'ffff:ffff:ffff:ffff::', family: 'IPv6', internal: false },
      ],
    } as unknown as NodeJS.Dict<import('node:os').NetworkInterfaceInfo[]>
    const targets = lanBroadcastTargets(ifaces)
    expect(targets).toContain('255.255.255.255')
    expect(targets).toContain('224.0.0.167')
    expect(targets).toContain('192.168.1.255')
    expect(targets).toContain('10.0.255.255')
    expect(targets).not.toContain('127.255.255.255')
    expect(new Set(targets).size).toBe(targets.length)
  })

  it('keeps peers while fresh and drops them after the TTL', () => {
    let now = 1000
    const table = createPeerTable(5000, () => now)
    table.upsert(
      { app: 'easyoffice-lan', protocol: 1, nodeId: 'a', name: 'Alpha', port: 4000 },
      '192.168.1.10',
    )
    expect(table.list().map((p) => p.address)).toEqual(['192.168.1.10'])
    now = 4000
    table.upsert(
      { app: 'easyoffice-lan', protocol: 1, nodeId: 'a', name: 'Alpha', port: 4000 },
      '192.168.1.11',
    )
    expect(table.get('a')!.address).toBe('192.168.1.11')
    now = 10000
    expect(table.list()).toHaveLength(0)
  })
})
