import { createServer, type Server } from 'node:http'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  userData: '',
  openFiles: [] as string[],
  savePath: '',
}))

vi.mock('electron', () => ({
  app: {
    getPath: () => state.userData,
    getAppPath: () => state.userData,
    getName: () => 'EasyOffice',
    isPackaged: false,
    whenReady: () => new Promise(() => undefined),
  },
  dialog: {
    showOpenDialog: vi.fn(async () => ({ canceled: false, filePaths: state.openFiles })),
    showSaveDialog: vi.fn(async () => ({ canceled: false, filePath: state.savePath })),
  },
  ipcMain: { handle: vi.fn(), on: vi.fn() },
  webContents: { getAllWebContents: () => [] },
  shell: { openPath: vi.fn() },
  BrowserWindow: { fromWebContents: () => undefined },
}))

import { KbManager } from '../src/main/kb/manager'
import { KbHostServer, type KbHostBackend } from '../src/main/kb/host'
import { LocalLlamaEmbeddingProvider } from '../src/main/kb/embedding'

const DIMS = 32
const KEY = 'team-secret'

function axisVector(text: string): number[] {
  const vec = new Array<number>(DIMS).fill(0)
  if (text.includes('semantic') || text.includes('remote')) vec[0] = 1
  else vec[1] = 1
  return vec
}

let embedServer: Server
let embedPort = 0
let remoteServer: KbHostServer
let remotePort = 0
let remoteSearchCalls = 0
let embedRequests = 0
let tmp: string
let remoteFile: string
let manager: KbManager | null = null

beforeEach(async () => {
  tmp = mkdtempSync(join(tmpdir(), 'easyoffice-kb-manager-'))
  state.userData = join(tmp, 'user')
  mkdirSync(state.userData, { recursive: true })
  state.openFiles = []
  state.savePath = ''
  remoteSearchCalls = 0
  embedRequests = 0
  embedServer = createServer((req, res) => {
    embedRequests += 1
    let body = ''
    req.on('data', (chunk) => (body += chunk))
    req.on('end', () => {
      try {
        const parsed = JSON.parse(body) as { input?: string[] }
        const data = (parsed.input ?? []).map((text, index) => ({
          index,
          embedding: axisVector(text),
        }))
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ data }))
      } catch {
        res.writeHead(400)
        res.end()
      }
    })
  })
  await new Promise<void>((resolve) => embedServer.listen(0, '127.0.0.1', () => resolve()))
  const embedAddress = embedServer.address() as { port: number }
  embedPort = embedAddress.port

  remoteFile = join(tmp, 'remote-original.md')
  writeFileSync(remoteFile, '# Remote\n\nremote body content for LAN read.')
  const backend: KbHostBackend = {
    info: () => ({
      peerId: 'eo-remote',
      name: 'Test Peer',
      docs: 1,
      chunks: 1,
      embedded: 1,
      embed: { modelId: 'mock-embed', dims: DIMS, revision: 'rev-x' },
    }),
    files: () => ({
      docs: [
        {
          docId: 'remote-1',
          name: 'remote.md',
          folder: 'docs',
          ext: 'md',
          sizeBytes: 42,
          mtimeMs: 1,
          contentHash: 'remote-hash',
          status: 'ok',
          truncated: false,
        },
      ],
      total: 1,
    }),
    search: async (input) => {
      remoteSearchCalls++
      return {
        hits: [
          {
            docId: 'remote-1',
            name: 'remote.md',
            folder: 'docs',
            ext: 'md',
            contentHash: 'remote-hash',
            snippet: 'remote snippet',
            start: 0,
            mode: input.queryVector ? 'vector' : 'lexical',
          },
        ],
        mode: input.queryVector ? 'vector' : 'lexical',
      }
    },
    text: (docId) =>
      docId === 'remote-1'
        ? {
            text: '# Remote\n\nremote body content for LAN read.',
            totalChars: 39,
            offset: 0,
            truncated: false,
          }
        : null,
    content: (docId) =>
      docId === 'remote-1' ? { path: remoteFile, name: 'remote.md', sizeBytes: 39 } : null,
  }
  remoteServer = new KbHostServer({ port: 0, key: KEY, backend })
  remotePort = await remoteServer.start()
})

afterEach(async () => {
  manager?.close()
  manager = null
  await remoteServer.stop()
  await new Promise<void>((resolve) => embedServer.close(() => resolve()))
  rmSync(tmp, { recursive: true, force: true })
})

function makeManager(): KbManager {
  // vitest does not run electron-vite's ?modulePath transform: inject a test worker
  const instance = new KbManager({ extractWorkerPath: join(__dirname, 'kb-manager-test-worker.mjs') })
  manager = instance
  return instance
}

describe('KbManager embedding auto-start', () => {
  it('defaults the switch off and persists it across a restart', () => {
    const kb = makeManager()
    expect(kb.getSettings().embedding.autoStart).toBe(false)
    expect(kb.setSettings({ embedding: { autoStart: true } }).embedding.autoStart).toBe(true)
    kb.close()
    manager = null

    const reopened = makeManager()
    expect(reopened.getSettings().embedding.autoStart).toBe(true)
    expect(reopened.getSettings().embedding.provider).toBe('local-llama')
  })
})

describe('KbManager optional app-memory embedding', () => {
  it('validates batches and never sends task text to a remote embedding endpoint', async () => {
    const kb = makeManager()
    kb.setSettings({
      embedding: {
        provider: 'openai-compatible',
        baseUrl: 'http://127.0.0.1:' + embedPort + '/v1',
        model: 'mock-embed',
        dims: DIMS,
        queryPrefix: '',
        docPrefix: '',
      },
    })
    const before = embedRequests
    expect(await kb.embedMemoryTexts(null)).toBeNull()
    expect(await kb.embedMemoryTexts({ texts: [], kind: 'query' })).toBeNull()
    expect(await kb.embedMemoryTexts({ texts: ['hello'], kind: 'bad' })).toBeNull()
    expect(await kb.embedMemoryTexts({ texts: ['a'.repeat(4001)], kind: 'doc' })).toBeNull()
    expect(await kb.embedMemoryTexts({ texts: ['hello'], kind: 'query' })).toBeNull()
    expect(embedRequests).toBe(before)
  })

  it('returns plain vectors from the local provider with query/doc prefixes', async () => {
    const kb = makeManager()
    const calls: Array<readonly string[]> = []
    const provider = new LocalLlamaEmbeddingProvider({
      profile: {
        provider: 'local-llama',
        modelId: 'mock-local',
        revision: 'rev-local',
        dims: DIMS,
        maxTokens: 4096,
        queryPrefix: 'Q: ',
        docPrefix: 'D: ',
      },
      ensureRuntime: async () => undefined,
      embedRaw: async (texts) => {
        calls.push(texts)
        return texts.map((text) => {
          const vec = new Array<number>(DIMS).fill(0)
          vec[text.includes('semantic') ? 0 : 1] = 1
          return Float32Array.from(vec)
        })
      },
    })
    ;(kb as unknown as { resolveProvider: () => unknown }).resolveProvider = () => provider
    const query = await kb.embedMemoryTexts({ texts: ['semantic question'], kind: 'query' })
    expect(query).toHaveLength(1)
    expect(query?.[0]).toHaveLength(DIMS)
    expect(query?.[0]?.[0]).toBe(1)
    const docs = await kb.embedMemoryTexts({ texts: ['ordinary note'], kind: 'doc' })
    expect(docs?.[0]?.[1]).toBe(1)
    expect(calls[0]).toEqual(['Q: semantic question'])
    expect(calls[1]).toEqual(['D: ordinary note'])
  })
})

describe('KbManager LAN integration', () => {
  it('indexes with an OpenAI-compatible embedding server, fans out to a seed peer, reads and caches remote docs', async () => {
    const docsDir = join(tmp, 'docs')
    mkdirSync(docsDir, { recursive: true })
    writeFileSync(join(docsDir, 'local.md'), '# Local\n\nlocal document body about ordinary topics.')
    state.openFiles = [docsDir]
    const kb = makeManager()
    kb.start()
    expect((await kb.addSource('folder')).added).toBe(1)
    const settings = kb.setSettings({
      embedding: {
        provider: 'openai-compatible',
        baseUrl: 'http://127.0.0.1:' + embedPort + '/v1',
        model: 'mock-embed',
        dims: DIMS,
        queryPrefix: '',
        docPrefix: '',
      },
      discover: true,
      key: KEY,
      seeds: ['127.0.0.1:' + remotePort],
      minScore: 0.28,
    })
    expect(settings.discover).toBe(true)
    // run indexing/embedding explicitly so the test does not race the debounce timer
    await kb.refreshNow()
    expect(kb.summary()).toMatchObject({ sources: 1, documents: 1, embeddingState: 'ready' })

    // local query (vector [0,1]) matches the local document strongly -> no LAN query
    const localOnly = await kb.search('local document', 5, { scope: 'auto' })
    expect(localOnly.length).toBe(1)
    expect(localOnly[0]!.sourceLabel).toBe('local')
    expect(remoteSearchCalls).toBe(0)

    // semantic query vector [1,0] has zero local similarity -> fan out to the seed peer
    const merged = await kb.search('semantic question', 5, { scope: 'auto' })
    expect(remoteSearchCalls).toBe(1)
    const remoteHit = merged.find((hit) => hit.name === 'remote.md')
    expect(remoteHit).toBeDefined()
    expect(remoteHit!.sourceLabel).toBe('127.0.0.1:' + remotePort)
    expect(remoteHit!.path).toContain('kb-cache')
    expect(kb.isRemoteCachePath(remoteHit!.path)).toBe(true)

    // remote read goes back over HTTP to the peer
    const page = await kb.read(remoteHit!.path, 0)
    expect(page.text).toContain('remote body content')
    expect(page.totalChars).toBe(39)

    // unknown remote path is not readable locally
    await expect(kb.read(join(tmp, 'outside.md'), 0)).rejects.toThrow()

    // opening the citation downloads and caches the original file on demand
    expect(existsSync(remoteHit!.path)).toBe(false)
    expect(await kb.ensureRemoteFile(remoteHit!.path)).toBe(true)
    expect(existsSync(remoteHit!.path)).toBe(true)
    expect(readFileSync(remoteHit!.path, 'utf8')).toContain('remote body content')
    // second call reuses the cache metadata without hitting the peer again
    expect(await kb.ensureRemoteFile(remoteHit!.path)).toBe(true)

    // scope='local' never fans out even with weak local similarity
    const before = remoteSearchCalls
    await kb.search('semantic question', 5, { scope: 'local' })
    expect(remoteSearchCalls).toBe(before)
  })

  it('does not advertise or start a host when sharing is disabled or the key is missing', async () => {
    const kb = makeManager()
    expect(kb.lanState()).toEqual({ share: false, discover: false })
    expect(() => kb.setSettings({ share: true, key: '   ' })).toThrow(/team key/)
    const settings = kb.setSettings({ share: false, key: KEY, discover: false })
    expect(settings.share).toBe(false)
    expect(kb.status()).toMatchObject({ sharing: false, hostPort: null, peers: [] })
    expect(kb.lanAnnouncement()).toBeNull()
  })
})
