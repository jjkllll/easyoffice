import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  buildKbExportBundle,
  KB_EXPORT_FORMAT,
  KB_EXPORT_VERSION,
  materializeImportedDocuments,
  parseKbImportBundle,
} from '../src/main/kb/bundle'
import { KbIndexer } from '../src/main/kb/indexer'
import { KbStore } from '../src/main/kb/store'
import { DEFAULT_KB_MERGE_SETTINGS, type EmbeddingProfile, type EmbeddingProvider, type KbSource } from '../src/main/kb/types'
import type { KbEmbeddingConfigView } from '../src/shared/home-api'

const PROFILE: EmbeddingProfile = {
  provider: 'local-llama',
  modelId: 'fake-embed',
  revision: 'rev1',
  dims: 2,
  maxTokens: 2048,
}
const provider: EmbeddingProvider = {
  profile: PROFILE,
  async embed(texts) {
    return texts.map(() => Float32Array.from([1, 0]))
  },
}
const EMBEDDING: KbEmbeddingConfigView = {
  provider: 'local-llama',
  localModelId: 'fake-embed',
  baseUrl: '',
  apiKey: '',
  model: '',
  dims: 2,
  queryPrefix: '',
  docPrefix: '',
}

let root: string
let store: KbStore
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'easyoffice-kb-bundle-'))
  store = new KbStore(join(root, 'kb.db'))
})
afterEach(() => {
  try {
    store.close()
  } catch {}
  rmSync(root, { recursive: true, force: true })
})

describe('KB export/import bundle', () => {
  it('exports indexed documents only (skips name-only/error) with settings metadata and no API key', () => {
    const dir = join(root, 'docs')
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'a.md'), '# 知识库\n\n导出测试正文。')
    writeFileSync(join(dir, 'b.bin'), 'unsupported')
    const sources: KbSource[] = [{ id: 's1', kind: 'folder', path: dir, addedAt: 1 }]
    const indexer = new KbIndexer({ store, sources: () => sources, embedding: () => provider })
    return indexer
      .refresh()
      .then(() => {
        const bundle = buildKbExportBundle(store, {
          merge: DEFAULT_KB_MERGE_SETTINGS,
          minScore: 0.28,
          embedding: { ...EMBEDDING, apiKey: 'secret', baseUrl: 'http://x' },
        })
        expect(bundle.format).toBe(KB_EXPORT_FORMAT)
        expect(bundle.version).toBe(KB_EXPORT_VERSION)
        expect(bundle.documents).toHaveLength(1)
        expect(bundle.documents[0]).toMatchObject({ title: 'a.md', ext: 'md' })
        expect(bundle.documents[0]!.body).toContain('导出测试正文')
        expect(bundle.profile?.modelId).toBe('fake-embed')
        expect(bundle.settings.embedding.provider).toBe('local-llama')
        expect(JSON.stringify(bundle)).not.toContain('secret')
        expect(JSON.stringify(bundle)).not.toContain('http://x')
        indexer.stop()
      })
  })

  it('validates bundles, skips empty documents and caps the document count', () => {
    expect(() => parseKbImportBundle(null)).toThrow(/JSON object/)
    expect(() => parseKbImportBundle({ format: 'wrong' })).toThrow(/not an EasyOffice/)
    expect(() => parseKbImportBundle({ format: KB_EXPORT_FORMAT, version: 99 })).toThrow(/version/)
    expect(() => parseKbImportBundle({ format: KB_EXPORT_FORMAT, version: 1 })).toThrow(/documents/)
    expect(() => parseKbImportBundle({ format: KB_EXPORT_FORMAT, version: 1, documents: new Array(20001).fill({}) })).toThrow(/too many/)
    const parsed = parseKbImportBundle({
      format: KB_EXPORT_FORMAT,
      version: 1,
      documents: [
        { title: 'a', body: '正文一\r\n' },
        { title: '', body: '   ' },
        { title: 'b', body: '正文二' },
        null,
      ],
    })
    expect(parsed.documents).toEqual([
      { title: 'a', body: '正文一' },
      { title: 'b', body: '正文二' },
    ])
    expect(parsed.skipped).toBe(2)
  })

  it('materializes sanitized .txt files safely and avoids name collisions', () => {
    const out = join(root, 'imported')
    const result = materializeImportedDocuments(out, [
      { title: '../evil/a b?.md', body: '第一份' },
      { title: '../evil/a b?.md', body: '第二份' },
      { title: 'a b', body: '   ' },
    ])
    expect(result).toEqual({ imported: 2, skipped: 1 })
    expect(readdirSync(out).sort()).toHaveLength(2)
    for (const name of readdirSync(out)) {
      expect(name.endsWith('.txt')).toBe(true)
      expect(name).not.toContain('..')
      expect(existsSync(join(out, name))).toBe(true)
    }
  })

  it('round-trips through JSON and re-indexes imported text with the same content hash', async () => {
    const dir = join(root, 'docs')
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'a.md'), '# 标题\n\n知识库导出导入回环正文。')
    const sources: KbSource[] = [{ id: 's1', kind: 'folder', path: dir, addedAt: 1 }]
    const indexer = new KbIndexer({ store, sources: () => sources, embedding: () => provider })
    await indexer.refresh()
    indexer.stop()
    const before = store.listDocuments()[0]!
    const bundleText = JSON.stringify(
      buildKbExportBundle(store, {
        merge: DEFAULT_KB_MERGE_SETTINGS,
        minScore: 0.28,
        embedding: EMBEDDING,
      }),
    )
    const parsed = parseKbImportBundle(JSON.parse(bundleText))
    const importDir = join(root, 'imported')
    materializeImportedDocuments(importDir, parsed.documents)
    const newRoot = join(root, 'kb2.db')
    const store2 = new KbStore(newRoot)
    const sources2: KbSource[] = [{ id: 's2', kind: 'folder', path: importDir, addedAt: 1 }]
    const indexer2 = new KbIndexer({ store: store2, sources: () => sources2, embedding: () => provider })
    await indexer2.refresh()
    indexer2.stop()
    const after = store2.listDocuments()[0]!
    expect(after.contentHash).toBe(before.contentHash)
    expect(store2.getDocument(after.docId)?.body).toBe(store.getDocument(before.docId)?.body)
    store2.close()
  })
})
