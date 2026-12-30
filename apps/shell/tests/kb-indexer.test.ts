import { mkdirSync, mkdtempSync, renameSync, rmSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { KbIndexer } from '../src/main/kb/indexer'
import { KbStore } from '../src/main/kb/store'
import { DEFAULT_KB_MERGE_SETTINGS, type EmbeddingProfile, type EmbeddingProvider, type KbMergeSettings, type KbSource } from '../src/main/kb/types'

const BASE_PROFILE: EmbeddingProfile = {
  provider: 'local-llama',
  modelId: 'fake-embed',
  revision: 'rev1',
  dims: 4,
  maxTokens: 2048,
}

function axisVector(text: string): Float32Array {
  if (text.includes('远程办公')) return Float32Array.from([1, 0, 0, 0])
  if (text.includes('租赁合同')) return Float32Array.from([0, 1, 0, 0])
  if (text.includes('增值税')) return Float32Array.from([0, 0, 1, 0])
  if (text.includes('知识库')) return Float32Array.from([0, 0, 0, 1])
  const vec = [1, 0, 0, 0]
  return Float32Array.from(vec)
}

let root: string
let docsDir: string
let store: KbStore
let indexer: KbIndexer
let sources: KbSource[]
let provider: EmbeddingProvider | null
let mergeSettings: KbMergeSettings
let calls: string[][]
let failEmbed: boolean
let clock: number

function makeProvider(profile: EmbeddingProfile = BASE_PROFILE): EmbeddingProvider {
  return {
    profile,
    async embed(texts) {
      calls.push([...texts])
      if (failEmbed) throw new Error('embed boom')
      return texts.map((text) => axisVector(text))
    },
  }
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'easyoffice-kb-indexer-'))
  docsDir = join(root, 'docs')
  mkdirSync(docsDir, { recursive: true })
  store = new KbStore(join(root, 'kb.db'))
  sources = [{ id: 'src-1', kind: 'folder', path: docsDir, addedAt: 1 }]
  provider = null
  mergeSettings = { ...DEFAULT_KB_MERGE_SETTINGS }
  calls = []
  failEmbed = false
  clock = 1000
  indexer = new KbIndexer({
    store,
    sources: () => sources,
    embedding: () => provider,
    mergeSettings: () => mergeSettings,
    now: () => clock,
    batchSize: 16,
  })
})

afterEach(() => {
  indexer.stop()
  try {
    store.close()
  } catch {}
  rmSync(root, { recursive: true, force: true })
})

function writeFile(relPath: string, text: string, mtimeSec = 1_000): string {
  const path = join(docsDir, ...relPath.split('/'))
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text)
  const when = new Date(mtimeSec * 1000)
  utimesSync(path, when, when)
  return path
}
async function syncAndDrain() {
  const sync = await indexer.syncSources()
  const drain = await indexer.drainEmbeddings()
  return { sync, drain }
}
function docByRelPath(relPath: string) {
  return store.listDocuments().find((doc) => doc.locations.some((loc) => loc.relPath === relPath))
}

describe('KbIndexer exact ingestion and dedupe', () => {
  it('indexes a folder, ignores noise files and embeds once', async () => {
    writeFile('a.md', '# 知识库\n\n知识库自动收录测试正文。', 1000)
    writeFile('notes.tmp', 'temporary', 1000)
    writeFile('~$lock.docx', 'lock', 1000)
    writeFile('.hidden.md', 'hidden', 1000)
    provider = makeProvider()
    const { sync, drain } = await syncAndDrain()
    expect(sync.created).toBe(1)
    expect(sync.attached).toBe(0)
    const docs = store.listDocuments()
    expect(docs).toHaveLength(1)
    expect(docs[0]!.locations).toHaveLength(1)
    expect(docs[0]!.pending).toBe(0)
    expect(docs[0]!.embedded).toBe(1)
    expect(drain.embedded).toBe(1)
    expect(calls.flat()[0]).toContain('知识库自动收录测试正文。')
  })

  it('collapses identical bytes and identical canonical text into one doc with aliases', async () => {
    const body = '知识库精确去重测试正文。'
    const a = writeFile('a.md', body, 1000)
    writeFile('nested/b.md', body, 1500) // exact bytes
    writeFile('c.txt', body + '\r\n\r\n', 1200) // different bytes, same canonical text
    provider = makeProvider()
    const { sync } = await syncAndDrain()
    expect(sync.created).toBe(1)
    expect(sync.attached).toBe(2)
    const docs = store.listDocuments()
    expect(docs).toHaveLength(1)
    expect(docs[0]!.locations.map((loc) => loc.relPath).sort()).toEqual(['a.md', 'c.txt', 'nested/b.md'])
    // only the first doc's chunks were ever embedded
    expect(calls).toHaveLength(1)
    expect(calls[0]).toEqual(['知识库精确去重测试正文。'])
    // touching mtime without content change does not re-embed
    utimesSync(a, new Date(9_000_000), new Date(9_000_000))
    const touched = await syncAndDrain()
    expect(touched.sync.touched).toBe(1)
    expect(calls).toHaveLength(1)
    // renaming inside the source updates the location, keeps doc id and embeddings
    const beforeId = docs[0]!.docId
    const renamed = join(docsDir, 'a-renamed.md')
    renameSync(a, renamed)
    const renamedResult = await syncAndDrain()
    expect(renamedResult.sync.renamed).toBe(1)
    const doc = store.getDocument(beforeId)
    expect(doc).not.toBeNull()
    expect(store.listDocuments()).toHaveLength(1)
    expect(store.getLocationsForDoc(beforeId).some((loc) => loc.relPath === 'a-renamed.md')).toBe(true)
    expect(calls).toHaveLength(1)
    // removing the configured source cleans up its locations and orphaned doc
    sources = []
    const cleared = await indexer.syncSources()
    expect(cleared.removed).toBe(3)
    expect(store.counts()).toMatchObject({ docs: 0, locations: 0, chunks: 0 })
  })

  it('supports a single-file source and removes it when the file disappears', async () => {
    const extra = join(root, 'extra.md')
    writeFileSync(extra, '知识库单文件来源测试。')
    sources = [{ id: 'file-1', kind: 'file', path: extra, addedAt: 1 }]
    provider = makeProvider()
    await syncAndDrain()
    expect(store.listDocuments()).toHaveLength(1)
    expect(store.listDocuments()[0]!.locations[0]!.name).toBe('extra.md')
    unlinkSync(extra)
    const result = await indexer.syncSources()
    expect(result.removed).toBe(1)
    expect(store.counts().docs).toBe(0)
  })
})

describe('KbIndexer embedding queue', () => {
  it('keeps documents keyword-searchable before embeddings and embeds once a provider appears', async () => {
    writeFile('a.md', '知识库先写索引后嵌入正文。', 1000)
    provider = null
    const before = await syncAndDrain()
    expect(before.drain.embedded).toBe(0)
    let doc = store.listDocuments()[0]!
    expect(doc.status).toBe('ok')
    expect(doc.pending).toBe(1)
    expect(doc.embedded).toBe(0)
    expect(store.searchLexical('后嵌入')).toHaveLength(1)
    provider = makeProvider()
    const drain = await indexer.drainEmbeddings()
    expect(drain.embedded).toBe(1)
    doc = store.listDocuments()[0]!
    expect(doc.pending).toBe(0)
    expect(doc.embedded).toBe(1)
  })

  it('retries failed chunks and marks them error after the attempt budget, keeping FTS', async () => {
    writeFile('a.md', '知识库嵌入失败重试测试。', 1000)
    provider = makeProvider()
    failEmbed = true
    await indexer.syncSources()
    for (let i = 1; i <= 3; i++) {
      const drain = await indexer.drainEmbeddings()
      expect(drain.failed).toBe(1)
      const chunk = store.getChunks(store.listDocuments()[0]!.docId)[0]!
      expect(chunk.embedAttempts).toBe(i)
      expect(chunk.embedStatus).toBe(i === 3 ? 'error' : 'pending')
    }
    expect(store.counts()).toMatchObject({ failed: 1, pending: 0, embedded: 0 })
    expect(store.searchLexical('失败重试')).toHaveLength(1)
  })

  it('re-embeds all chunks when the embedding profile changes and reuses cache across docs', async () => {
    writeFile('a.md', '知识库模型切换测试正文。', 1000)
    writeFile('b.md', '完全不同的另一篇说明文字。', 1100)
    provider = makeProvider()
    await syncAndDrain()
    expect(store.counts().embedded).toBe(2)
    const firstCalls = calls.flat().length
    expect(firstCalls).toBe(2)
    // same profile again: nothing re-embedded
    const noop = await indexer.drainEmbeddings()
    expect(noop.embedded).toBe(0)
    expect(calls.flat().length).toBe(firstCalls)
    // new revision: vectors cleared and both chunks embedded again
    provider = makeProvider({ ...BASE_PROFILE, revision: 'rev2' })
    const switched = await indexer.drainEmbeddings()
    expect(switched.embedded).toBe(2)
    expect(store.counts()).toMatchObject({ embedded: 2, pending: 0 })
    expect(calls.flat().length).toBe(firstCalls + 2)
  })
})

describe('KbIndexer near-duplicate auto-merge', () => {
  const V1 = '远程办公管理办法（2025版）：员工每周可申请两天远程办公，需提前一天在系统提交申请。远程办公期间应保持通讯畅通，按时参加线上会议。'
  const V2 = '远程办公管理办法（2026修订版）：员工每周可申请两天远程办公，需提前一天在系统提交申请；连续远程办公超过三天需部门负责人审批。远程办公期间应保持通讯畅通，按时参加线上会议。'
  const LEASE = '租赁合同：租赁期限自2025年3月1日起至2028年2月28日止。月租金为人民币壹拾贰万元整，押金为两个月租金。承租方应于每月5日前支付当月租金。未按期支付超过15日，出租方有权解除合同并没收押金。承租方为北京星河科技有限公司。'
  const LEASE_TEMPLATE = '租赁合同模板：租赁期限自2026年7月1日起至2029年6月30日止。月租金为人民币叁万伍仟元整，押金为两个月租金。承租方应于每月10日前支付当月租金。未按期支付超过10日，出租方有权解除合同并没收押金。承租方为深圳蓝海软件有限公司。'

  function seedPair() {
    writeFile('remote-v1.md', V1, 1000)
    writeFile('remote-v2.md', V2, 2000)
    writeFile('lease.md', LEASE, 3000)
    writeFile('lease-template.md', LEASE_TEMPLATE, 4000)
    writeFile('handbook.md', '员工手册：连续迟到三次扣发当月全勤奖。', 5000)
    provider = makeProvider()
  }

  it('merges a revised version above threshold, keeps the target id and makes the newest content canonical', async () => {
    seedPair()
    const { drain } = await syncAndDrain()
    expect(drain.merged).toBe(1)
    const docs = store.listDocuments()
    // remote pair collapsed to 1; lease + template stay separate (lexical guard); handbook separate
    expect(docs).toHaveLength(4)
    const remote = docByRelPath('remote-v1.md')!
    expect(remote).toBeDefined()
    expect(remote.locations.map((loc) => loc.relPath).sort()).toEqual(['remote-v1.md', 'remote-v2.md'])
    expect(remote.locations.find((loc) => loc.canonical)?.relPath).toBe('remote-v2.md')
    expect(remote.locations.find((loc) => !loc.canonical)?.mergeSimilarity).toBeCloseTo(1, 5)
    expect(remote.mergeChecked).toBe(true)
    expect(store.getDocument(remote.docId)!.body).toContain('2026修订版')
    expect(store.getDocument(remote.docId)!.body).toContain('审批')
    expect(store.searchLexical('审批')).toHaveLength(1)
    const leaseDocs = docs.filter((doc) => doc.locations.some((loc) => loc.relPath === 'lease.md' || loc.relPath === 'lease-template.md'))
    expect(leaseDocs).toHaveLength(2)
    expect(leaseDocs.every((doc) => doc.locations.length === 1 && doc.locations[0]!.mergeSimilarity == null)).toBe(true)
  })

  it('does not merge when auto-merge is disabled', async () => {
    seedPair()
    mergeSettings = { ...DEFAULT_KB_MERGE_SETTINGS, enabled: false }
    const { drain } = await syncAndDrain()
    expect(drain.merged).toBe(0)
    expect(docByRelPath('remote-v1.md')!.locations).toHaveLength(1)
    expect(docByRelPath('remote-v2.md')!.locations).toHaveLength(1)
    expect(store.listDocuments().every((doc) => doc.mergeChecked)).toBe(true)
  })

  it('repairs canonical content from a remaining location when the canonical file is removed, then drops the doc with the last file', async () => {
    seedPair()
    await syncAndDrain()
    const before = docByRelPath('remote-v1.md')!
    const callsBefore = calls.flat().length
    unlinkSync(join(docsDir, 'remote-v2.md'))
    const sync = await indexer.syncSources()
    expect(sync.removed).toBe(1)
    expect(sync.repairs).toBe(1)
    const repaired = docByRelPath('remote-v1.md')!
    expect(repaired.docId).toBe(before.docId)
    expect(repaired.locations).toHaveLength(1)
    expect(repaired.locations[0]!.canonical).toBe(true)
    expect(repaired.pending).toBe(1) // canonical body rebuilt from v1, re-embed pending
    expect(store.getDocument(before.docId)!.body).not.toContain('审批')
    const repairedDrain = await indexer.drainEmbeddings()
    // the rebuilt v1 chunk is identical to the original v1 chunk, so embedding_cache answers it
    expect(repairedDrain.embedded).toBe(1)
    expect(repairedDrain.cacheHits).toBe(1)
    expect(calls.flat().length).toBe(callsBefore)
    expect(store.listDocuments().find((doc) => doc.docId === before.docId)!.pending).toBe(0)
    unlinkSync(join(docsDir, 'remote-v1.md'))
    const finalSync = await indexer.syncSources()
    expect(finalSync.removed).toBe(1)
    expect(store.getDocument(before.docId)).toBeNull()
  })
})