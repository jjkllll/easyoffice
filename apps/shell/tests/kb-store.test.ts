import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { KbStore, type KbLocationInput } from '../src/main/kb/store'
import { canonicalText, chunkText, sha256Hex } from '../src/main/kb/text'
import type { EmbeddingProfile } from '../src/main/kb/types'

let dir: string
let dbPath: string
let store: KbStore

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'easyoffice-kb-store-'))
  dbPath = join(dir, 'kb-index.db')
  store = new KbStore(dbPath)
})
afterEach(() => {
  try {
    store.close()
  } catch {}
  rmSync(dir, { recursive: true, force: true })
})

const profile: EmbeddingProfile = {
  provider: 'local-llama',
  modelId: 'fake-embed',
  revision: 'rev-a',
  dims: 2,
  maxTokens: 2048,
}

function seed(
  body: string,
  options: { sourceId?: string; relPath?: string; name?: string; mtimeMs?: number; byteHash?: string } = {},
) {
  const canonical = canonicalText(body)
  const contentHash = sha256Hex(canonical)
  const chunks = chunkText(canonical).map((c) => ({
    ord: c.ord,
    start: c.start,
    end: c.end,
    heading: c.heading,
    textHash: c.textHash,
  }))
  const relPath = options.relPath ?? 'file.md'
  const location: KbLocationInput = {
    sourceId: options.sourceId ?? 'source-1',
    relPath,
    name: options.name ?? relPath.split('/').pop()!,
    folder: 'docs',
    ext: 'md',
    mtimeMs: options.mtimeMs ?? 1000,
    sizeBytes: canonical.length,
    byteHash: options.byteHash ?? sha256Hex(canonical),
    textHash: contentHash,
  }
  return store.createDocumentWithLocation({
    contentKey: `t:${contentHash}`,
    contentHash,
    status: 'ok',
    body: canonical,
    bodyChars: canonical.length,
    truncated: false,
    chunks,
    location,
    now: 1000,
  })
}

describe('KbStore basics', () => {
  it('stores logical documents, locations and chunk FTS for CJK search', () => {
    const { docId, locationId } = seed('# 合同\n\n租赁期限自2025年3月1日起至2028年2月28日止。')
    expect(store.counts()).toMatchObject({ docs: 1, locations: 1, chunks: 1, pending: 1 })
    expect(store.getLocation(locationId)?.canonical).toBe(true)
    const hits = store.searchLexical('租赁期限')
    expect(hits).toHaveLength(1)
    expect(hits[0]!.docId).toBe(docId)
    expect(hits[0]!.text).toContain('租赁期限')
    // name column also participates in keyword search
    expect(store.searchLexical('file')).toHaveLength(1)
  })

  it('attaches aliases, picks the newest canonical location and aggregates names in FTS', () => {
    const body = '统一的正文内容用于精确复用。'
    const first = seed(body, { relPath: 'a.md', name: 'a.md', mtimeMs: 1000, byteHash: 'bytes-a' })
    const next = store.attachLocation(first.docId, {
      sourceId: 'source-2',
      relPath: 'b.md',
      name: '发票说明.md',
      folder: 'finance',
      ext: 'md',
      mtimeMs: 2000,
      sizeBytes: 10,
      byteHash: 'bytes-b',
      textHash: sha256Hex(canonicalText(body)),
    })
    expect(next.canonical).toBe(true)
    const docs = store.listDocuments()
    expect(docs).toHaveLength(1)
    expect(docs[0]!.locations.map((loc) => loc.name).sort()).toEqual(['a.md', '发票说明.md'])
    expect(store.getLocationsForDoc(first.docId).find((loc) => loc.id === first.locationId)?.canonical).toBe(false)
    expect(store.searchLexical('发票说明')).toHaveLength(1)
  })

  it('removes a document only when its last location disappears', () => {
    const { docId, locationId } = seed('一份文档的内容。')
    const second = store.attachLocation(docId, {
      sourceId: 'source-2',
      relPath: 'copy.md',
      name: 'copy.md',
      folder: 'docs',
      ext: 'md',
      mtimeMs: 500,
      sizeBytes: 8,
      byteHash: 'copy-bytes',
      textHash: sha256Hex(canonicalText('一份文档的内容。')),
    })
    const removedFirst = store.removeLocation(locationId)
    expect(removedFirst).toMatchObject({ docDeleted: false, wasCanonical: true })
    expect(store.getDocument(docId)).not.toBeNull()
    expect(store.getChunks(docId)).toHaveLength(1)
    const removedLast = store.removeLocation(second.locationId)
    expect(removedLast.docDeleted).toBe(true)
    expect(store.getDocument(docId)).toBeNull()
    expect(store.counts()).toMatchObject({ docs: 0, locations: 0, chunks: 0 })
    expect(store.searchLexical('一份文档')).toHaveLength(0)
  })
})

describe('KbStore vectors and embedding cache', () => {
  it('stores normalised vectors, skips stale chunks and clears on profile change', () => {
    const { docId } = seed('嵌入向量检索测试内容。')
    const chunk = store.getChunks(docId)[0]!
    const written = store.writeChunkVectors('model-a', 2, [
      { chunkId: chunk.id, docId, textHash: chunk.textHash, vec: Float32Array.from([1, 0]) },
      { chunkId: chunk.id, docId, textHash: 'stale-hash', vec: Float32Array.from([0, 1]) },
    ])
    expect(written).toEqual({ written: 1, skipped: 1 })
    expect(store.getDocVectors(docId)[0]).toEqual(Float32Array.from([1, 0]))
    expect(store.getEmbeddingCache('model-a', [chunk.textHash]).get(chunk.textHash)?.dims).toBe(2)
    expect(store.listCompleteDocsWithVectors()).toHaveLength(1)
    expect(store.setEmbeddingProfile(profile)).toBe(true)
    expect(store.setEmbeddingProfile({ ...profile })).toBe(false)
    expect(store.counts().embedded).toBe(0)
    expect(store.getChunks(docId)[0]!.embedStatus).toBe('pending')
    expect(store.counts().pending).toBe(1)
  })

  it('marks chunk failures and gives up after the attempt budget', () => {
    const { docId } = seed('失败重试测试内容。')
    const chunk = store.getChunks(docId)[0]!
    expect(store.markChunkEmbedFailure(chunk.id, 'boom', 3).status).toBe('pending')
    expect(store.markChunkEmbedFailure(chunk.id, 'boom', 3).status).toBe('pending')
    expect(store.markChunkEmbedFailure(chunk.id, 'boom', 3).status).toBe('error')
    expect(store.getChunks(docId)[0]).toMatchObject({ embedStatus: 'error', embedAttempts: 3 })
    expect(store.searchLexical('失败重试')).toHaveLength(1)
  })
})

describe('KbStore merge', () => {
  it('keeps the target id, moves incoming content/vectors/locations when incoming is newer', () => {
    const target = seed('远程办公管理办法（2025版）：每周可申请两天远程办公。', {
      relPath: 'remote-v1.md',
      name: 'remote-v1.md',
      mtimeMs: 1000,
    })
    const incoming = seed('远程办公管理办法（2026修订版）：每周可申请两天远程办公；连续远程超过三天需审批。', {
      relPath: 'remote-v2.md',
      name: 'remote-v2.md',
      mtimeMs: 2000,
    })
    const targetChunk = store.getChunks(target.docId)[0]!
    const incomingChunk = store.getChunks(incoming.docId)[0]!
    store.writeChunkVectors('model-a', 2, [
      { chunkId: targetChunk.id, docId: target.docId, textHash: targetChunk.textHash, vec: Float32Array.from([1, 0]) },
    ])
    store.writeChunkVectors('model-a', 2, [
      { chunkId: incomingChunk.id, docId: incoming.docId, textHash: incomingChunk.textHash, vec: Float32Array.from([0, 1]) },
    ])
    store.mergeDocuments({
      targetDocId: target.docId,
      incomingDocId: incoming.docId,
      similarity: 0.95,
      incomingIsNewer: true,
      now: 3000,
    })
    const docs = store.listDocuments()
    expect(docs).toHaveLength(1)
    const merged = store.getDocument(target.docId)!
    expect(merged.body).toContain('2026修订版')
    expect(merged.mergeChecked).toBe(true)
    const locations = store.getLocationsForDoc(target.docId)
    expect(locations).toHaveLength(2)
    expect(locations.find((loc) => loc.canonical)?.relPath).toBe('remote-v2.md')
    expect(locations.find((loc) => loc.relPath === 'remote-v2.md')?.mergeSimilarity).toBe(0.95)
    expect(store.getDocVectors(target.docId)).toEqual([Float32Array.from([0, 1])])
    expect(store.searchLexical('审批')).toHaveLength(1)
    expect(store.searchLexical('2026修订版')).toHaveLength(1)
  })

  it('attaches a non-canonical location and drops incoming chunks when the target is newer', () => {
    const target = seed('目标版本较新的正文内容。', { relPath: 'new.md', mtimeMs: 2000 })
    const incoming = seed('稍旧的另一版本内容。', { relPath: 'old.md', mtimeMs: 1000 })
    const incomingChunk = store.getChunks(incoming.docId)[0]!
    store.writeChunkVectors('model-a', 2, [
      { chunkId: incomingChunk.id, docId: incoming.docId, textHash: incomingChunk.textHash, vec: Float32Array.from([0, 1]) },
    ])
    store.mergeDocuments({
      targetDocId: target.docId,
      incomingDocId: incoming.docId,
      similarity: 0.91,
      incomingIsNewer: false,
    })
    expect(store.getDocument(incoming.docId)).toBeNull()
    const merged = store.getDocument(target.docId)!
    expect(merged.body).toBe('目标版本较新的正文内容。')
    const locations = store.getLocationsForDoc(target.docId)
    expect(locations).toHaveLength(2)
    expect(locations.find((loc) => loc.canonical)?.relPath).toBe('new.md')
    expect(locations.find((loc) => loc.relPath === 'old.md')?.mergeSimilarity).toBe(0.91)
    expect(store.counts().chunks).toBe(1)
    expect(store.searchLexical('稍旧')).toHaveLength(0)
  })
})

describe('KbStore schema rebuild', () => {
  it('rebuilds from scratch when the stored schema version differs', () => {
    seed('将被旧版本重建的文档。')
    store.close()
    const raw = new DatabaseSync(dbPath)
    raw.prepare("UPDATE meta SET value = '0' WHERE key = 'schema_version'").run()
    raw.close()
    store = new KbStore(dbPath)
    expect(store.counts()).toMatchObject({ docs: 0, chunks: 0 })
  })
})