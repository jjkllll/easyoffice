import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { KbRemoteClient } from '../src/main/kb/client'
import { KbHostServer, type KbHostBackend } from '../src/main/kb/host'
import { KbIndexer } from '../src/main/kb/indexer'
import { KbLocalSearcher } from '../src/main/kb/search'
import { KbStore } from '../src/main/kb/store'
import { DEFAULT_KB_MERGE_SETTINGS, type EmbeddingProfile, type EmbeddingProvider, type KbSource } from '../src/main/kb/types'

const KEY = 'team-secret'
const PROFILE: EmbeddingProfile = {
  provider: 'local-llama',
  modelId: 'fake-embed',
  revision: 'rev1',
  dims: 2,
  maxTokens: 2048,
}

let root: string
let docsDir: string
let store: KbStore
let sources: KbSource[]
let server: KbHostServer
let port: number

function vectorFor(text: string): Float32Array {
  if (text.includes('远程') || text.includes('semantic')) return Float32Array.from([1, 0])
  return Float32Array.from([0, 1])
}

const provider: EmbeddingProvider = {
  profile: PROFILE,
  async embed(texts) {
    return texts.map((text) => vectorFor(text))
  },
}

function backendFor(searcher: KbLocalSearcher, s: KbStore): KbHostBackend {
  return {
    info: () => {
      const counts = s.counts()
      const profile = s.getEmbeddingProfile()
      return {
        peerId: 'eo-peer-test',
        name: 'Test Peer',
        docs: counts.docs,
        chunks: counts.chunks,
        embedded: counts.embedded,
        embed: profile ? { modelId: profile.modelId, dims: profile.dims, revision: profile.revision } : null,
      }
    },
    files: (offset, limit) => searcher.hostFiles(offset, limit),
    search: async (input) => {
      const profile = s.getEmbeddingProfile()
      const vector =
        input.queryVector && profile && input.modelId === profile.modelId && input.dims === profile.dims
          ? input.queryVector
          : null
      const detail = await searcher.searchDetailed(input.q, input.limit, vector)
      return {
        hits: detail.hits.map((hit) => ({
          docId: hit.docId,
          name: hit.name,
          folder: hit.folder,
          ext: hit.ext,
          contentHash: hit.contentHash ?? '',
          snippet: hit.snippet,
          start: hit.start ?? 0,
          mode: hit.mode,
        })),
        mode: detail.hits[0]?.mode ?? (vector ? 'vector' : 'lexical'),
      }
    },
    text: (docId, offset, maxChars) => searcher.hostText(docId, offset, maxChars),
    content: (docId) => searcher.hostContent(docId),
  }
}

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'easyoffice-kb-host-'))
  docsDir = join(root, 'docs')
  mkdirSync(docsDir, { recursive: true })
  writeFileSync(
    join(docsDir, 'remote.md'),
    '# 远程办公\n\n员工每周可以申请两天远程办公，需提前提交申请。这是一段足够长的正文用于分页测试。'.repeat(3),
  )
  writeFileSync(join(docsDir, 'other.md'), '其他说明：食堂午餐时间为十二点。')
  store = new KbStore(join(root, 'kb.db'))
  sources = [{ id: 'src-1', kind: 'folder', path: docsDir, addedAt: 1 }]
  const indexer = new KbIndexer({
    store,
    sources: () => sources,
    embedding: () => provider,
    mergeSettings: () => DEFAULT_KB_MERGE_SETTINGS,
  })
  await indexer.refresh()
  indexer.stop()
  const searcher = new KbLocalSearcher({ store, sources: () => sources, embedding: () => provider })
  server = new KbHostServer({ port: 0, key: KEY, backend: backendFor(searcher, store) })
  port = await server.start()
})

afterEach(async () => {
  await server.stop()
  try {
    store.close()
  } catch {}
  rmSync(root, { recursive: true, force: true })
})

function client(key = KEY): KbRemoteClient {
  return new KbRemoteClient({ baseUrl: 'http://127.0.0.1:' + port, key, timeoutMs: 5000 })
}

describe('KbHostServer + KbRemoteClient', () => {
  it('rejects missing or wrong bearer credentials and unknown paths', async () => {
    const noAuth = await fetch('http://127.0.0.1:' + port + '/kb/v1/info')
    expect(noAuth.status).toBe(401)
    const wrong = await fetch('http://127.0.0.1:' + port + '/kb/v1/info', {
      headers: { Authorization: 'Bearer wrong' },
    })
    expect(wrong.status).toBe(401)
    await expect(client('wrong-key').info()).rejects.toThrow()
    await expect(client().files()).resolves.toBeTruthy()
    await expect(fetch('http://127.0.0.1:' + port + '/nope', {
      headers: { Authorization: 'Bearer ' + (await import('../src/main/kb/auth')).deriveAuthToken(KEY) },
    })).resolves.toMatchObject({ status: 404 })
  })

  it('serves info, files, lexical and vector search, text pages and raw content', async () => {
    const remote = client()
    const info = await remote.info()
    expect(info).toMatchObject({
      v: 1,
      peerId: 'eo-peer-test',
      name: 'Test Peer',
      docs: 2,
      embed: { modelId: 'fake-embed', dims: 2, revision: 'rev1' },
      pageChars: 24000,
      maxBodyChars: 1_000_000,
    })
    const files = await remote.files()
    expect(files.total).toBe(2)
    const remoteDoc = files.docs.find((doc) => doc.name === 'remote.md')!
    expect(remoteDoc).toMatchObject({ folder: 'docs', ext: 'md', status: 'ok' })

    // lexical search
    const lexical = await remote.search({ q: '远程办公', limit: 5 })
    expect(lexical.hits[0]!.docId).toBe(remoteDoc.docId)
    expect(lexical.hits[0]!.name).toBe('remote.md')
    expect(lexical.hits[0]!.snippet).toContain('远程办公')

    // semantic vector search with a query vector matching the host profile (no lexical overlap)
    const semantic = await remote.search({
      q: 'semantic onboarding question',
      limit: 5,
      queryVector: Float32Array.from([1, 0]),
      modelId: 'fake-embed',
      dims: 2,
    })
    expect(semantic.hits.some((hit) => hit.docId === remoteDoc.docId)).toBe(true)
    expect(semantic.mode).toBe('vector')
    // wrong model/dims: host falls back to lexical (no match) instead of comparing wrong vectors
    const mismatch = await remote.search({
      q: 'semantic onboarding question',
      limit: 5,
      queryVector: Float32Array.from([1, 0]),
      modelId: 'other-model',
      dims: 2,
    })
    expect(mismatch.hits).toEqual([])

    // paged text read
    const page = await remote.text(remoteDoc.docId, 0, 40)
    expect(page.offset).toBe(0)
    expect(page.text.length).toBe(40)
    expect(page.totalChars).toBeGreaterThan(40)
    const next = await remote.text(remoteDoc.docId, 20, 20)
    expect(next.text).toBe(page.text.slice(20))
    await expect(remote.text('missing-doc', 0)).rejects.toThrow()

    // raw content equals the indexed source file
    const response = await remote.content(remoteDoc.docId)
    expect(response.ok).toBe(true)
    const bytes = Buffer.from(await response.arrayBuffer())
    expect(bytes.equals(readFileSync(join(docsDir, 'remote.md')))).toBe(true)
    await expect(remote.content('missing-doc')).rejects.toThrow()
  })
})
