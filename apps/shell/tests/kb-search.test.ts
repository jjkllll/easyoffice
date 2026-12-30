import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { KbIndexer } from '../src/main/kb/indexer'
import { KbLocalSearcher } from '../src/main/kb/search'
import { KbStore } from '../src/main/kb/store'
import { DEFAULT_KB_MERGE_SETTINGS, type EmbeddingProfile, type EmbeddingProvider, type KbSource } from '../src/main/kb/types'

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

function vectorFor(text: string): Float32Array {
  if (text.includes('远程') || text.includes('在家')) return Float32Array.from([1, 0])
  if (text.includes('迟到') || text.includes('员工手册')) return Float32Array.from([0, 1])
  return Float32Array.from([0.6, 0.8])
}

function makeProvider(profile: EmbeddingProfile = PROFILE): EmbeddingProvider {
  return {
    profile,
    async embed(texts) {
      return texts.map((text) => vectorFor(text))
    },
  }
}

function makeSearcher(provider: EmbeddingProvider | null): KbLocalSearcher {
  return new KbLocalSearcher({
    store,
    sources: () => sources,
    embedding: () => provider,
  })
}

function writeFile(relPath: string, text: string, mtimeSec = 1000): string {
  const path = join(docsDir, ...relPath.split('/'))
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, text)
  const when = new Date(mtimeSec * 1000)
  utimesSync(path, when, when)
  return path
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'easyoffice-kb-search-'))
  docsDir = join(root, 'docs')
  mkdirSync(docsDir, { recursive: true })
  store = new KbStore(join(root, 'kb.db'))
  sources = [{ id: 'src-1', kind: 'folder', path: docsDir, addedAt: 1 }]
})

afterEach(() => {
  try {
    store.close()
  } catch {}
  rmSync(root, { recursive: true, force: true })
})

async function indexWith(provider: EmbeddingProvider) {
  const indexer = new KbIndexer({
    store,
    sources: () => sources,
    embedding: () => provider,
    mergeSettings: () => DEFAULT_KB_MERGE_SETTINGS,
    now: () => 5000,
  })
  await indexer.refresh()
  indexer.stop()
}

describe('KbLocalSearcher', () => {
  it('recalls semantically via vectors, via keywords without embeddings, and fuses both in hybrid mode', async () => {
    writeFile('remote.md', '远程办公管理办法：员工每周可申请两天远程办公。', 1000)
    writeFile('handbook.md', '员工手册：连续迟到三次扣发当月全勤奖。', 1000)
    await indexWith(makeProvider())

    const semantic = await makeSearcher(makeProvider()).search('可以在家干活吗', 5)
    expect(semantic.map((hit) => hit.name)).toContain('remote.md')
    expect(semantic[0]!.mode).toBe('vector')
    expect(semantic[0]!.snippet).toContain('远程办公')

    const lexical = await makeSearcher(null).search('迟到', 5)
    expect(lexical.map((hit) => hit.name)).toContain('handbook.md')
    expect(lexical[0]!.mode).toBe('lexical')

    const hybrid = await makeSearcher(makeProvider()).search('远程办公', 5)
    expect(hybrid[0]!.name).toBe('remote.md')
    expect(hybrid[0]!.mode).toBe('hybrid')

    const noMatch = await makeSearcher(null).search('量子计算', 5)
    expect(noMatch).toEqual([])
  })

  it('lists one logical document for merged near-duplicates and reads via search paths', async () => {
    writeFile('remote-v1.md', '远程办公管理办法（2025版）：员工每周可申请两天远程办公，需提前一天在系统提交申请。', 1000)
    writeFile('remote-v2.md', '远程办公管理办法（2026修订版）：员工每周可申请两天远程办公，需提前一天在系统提交申请；连续远程办公超过三天需部门负责人审批。', 2000)
    await indexWith(makeProvider())
    const searcher = makeSearcher(makeProvider())

    const files = searcher.listFiles()
    expect(files).toHaveLength(1)
    expect(files[0]!.name).toBe('remote-v2.md')
    expect(searcher.summary()).toMatchObject({
      sources: 1,
      documents: 1,
      embeddingState: 'ready',
      embeddingModel: 'fake-embed',
      embeddingDims: 2,
    })

    const hits = await searcher.search('远程办公审批', 8)
    expect(hits).toHaveLength(1)
    expect(hits[0]!.path).toBe(files[0]!.path)
    expect(await searcher.read(hits[0]!.path, 0)).toMatchObject({
      text: expect.stringContaining('2026修订版'),
      totalChars: expect.any(Number),
      offset: 0,
    })
    const page = await searcher.read(hits[0]!.path, 5)
    expect(page.offset).toBe(5)
    expect(page.text).toBe((await searcher.read(hits[0]!.path, 0)).text.slice(5))
    expect(searcher.canAccessPath(hits[0]!.path)).toBe(true)
    await expect(searcher.read(join(root, 'outside.md'), 0)).rejects.toThrow(/not in the knowledge base/)
    expect(searcher.canAccessPath(join(root, 'outside.md'))).toBe(false)
  })

  it('degrades to lexical mode when the embedding provider mismatches or is missing', async () => {
    writeFile('handbook.md', '员工手册：连续迟到三次扣发当月全勤奖。', 1000)
    const otherProfile: EmbeddingProfile = { ...PROFILE, revision: 'rev2' }
    await indexWith(makeProvider())
    // provider exists but profile differs from stored vectors -> vector query skipped, lexical still works
    const mismatched = await makeSearcher(makeProvider(otherProfile)).search('迟到', 5)
    expect(mismatched[0]!.name).toBe('handbook.md')
    expect(mismatched[0]!.mode).toBe('lexical')
  })
})
