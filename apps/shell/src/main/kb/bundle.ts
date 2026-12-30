import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { EmbeddingProvider } from './types'
import type { KbMergeSettings } from './types'
import type { EmbeddingProfile } from './types'
import type { KbEmbeddingConfigView } from '../../shared/home-api'
import { canonicalText, sha256Hex } from './text'
import type { KbStore } from './store'

/** Export/import bundle for the local knowledge base (contents, not API keys). */

export const KB_EXPORT_FORMAT = 'easyoffice-knowledge-base'
export const KB_EXPORT_VERSION = 1
const MAX_BUNDLE_DOCS = 20_000

export interface KbExportBundle {
  format: typeof KB_EXPORT_FORMAT
  version: typeof KB_EXPORT_VERSION
  exportedAt: string
  profile: EmbeddingProfile | null
  settings: {
    merge: KbMergeSettings
    minScore: number
    embedding: {
      provider: EmbeddingProvider['profile']['provider']
      localModelId: string
      model: string
      dims: number
      queryPrefix: string
      docPrefix: string
    }
  }
  documents: Array<{
    title: string
    folder: string
    ext: string
    contentHash: string
    body: string
    locations: Array<{
      name: string
      folder: string
      ext: string
      sizeBytes: number
      mtimeMs: number
      canonical: boolean
      mergeSimilarity: number | null
    }>
  }>
}

export interface KbBundleConfigLike {
  merge: KbMergeSettings
  minScore: number
  embedding: KbEmbeddingConfigView
}

export function buildKbExportBundle(
  store: KbStore,
  config: KbBundleConfigLike,
  exportedAt: Date = new Date(),
): KbExportBundle {
  const documents: KbExportBundle['documents'] = []
  for (const doc of store.listDocuments()) {
    if (doc.status !== 'ok' || !doc.chunks) continue
    const full = store.getDocument(doc.docId)
    if (!full || !full.body) continue
    const canonical = doc.locations.find((loc) => loc.canonical) ?? doc.locations[0]
    documents.push({
      title: canonical?.name ?? doc.docId,
      folder: canonical?.folder ?? '',
      ext: canonical?.ext ?? 'txt',
      contentHash: doc.contentHash,
      body: full.body,
      locations: doc.locations.map((loc) => ({
        name: loc.name,
        folder: loc.folder,
        ext: loc.ext,
        sizeBytes: loc.sizeBytes,
        mtimeMs: loc.mtimeMs,
        canonical: loc.canonical,
        mergeSimilarity: loc.mergeSimilarity,
      })),
    })
  }
  const emb = config.embedding
  return {
    format: KB_EXPORT_FORMAT,
    version: KB_EXPORT_VERSION,
    exportedAt: exportedAt.toISOString(),
    profile: store.getEmbeddingProfile(),
    settings: {
      merge: config.merge,
      minScore: config.minScore,
      embedding: {
        provider: emb.provider,
        localModelId: emb.localModelId,
        model: emb.model,
        dims: emb.dims,
        queryPrefix: emb.queryPrefix,
        docPrefix: emb.docPrefix,
      },
    },
    documents,
  }
}

export interface ParsedImportDocument {
  title: string
  body: string
}

export function parseKbImportBundle(raw: unknown): {
  documents: ParsedImportDocument[]
  skipped: number
} {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('bundle is not a JSON object')
  }
  const obj = raw as Record<string, unknown>
  if (obj.format !== KB_EXPORT_FORMAT) throw new Error('not an EasyOffice knowledge-base bundle')
  if (obj.version !== KB_EXPORT_VERSION) throw new Error('unsupported knowledge-base bundle version')
  if (!Array.isArray(obj.documents)) throw new Error('bundle has no documents array')
  if (obj.documents.length > MAX_BUNDLE_DOCS) throw new Error('bundle has too many documents')
  const documents: ParsedImportDocument[] = []
  let skipped = 0
  for (const item of obj.documents) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      skipped++
      continue
    }
    const entry = item as Record<string, unknown>
    const body = typeof entry.body === 'string' ? canonicalText(entry.body) : ''
    if (!body) {
      skipped++
      continue
    }
    const title = typeof entry.title === 'string' && entry.title.trim() ? entry.title : 'document'
    documents.push({ title, body })
  }
  return { documents, skipped }
}

export function sanitizeImportedBaseName(name: string): string {
  const stripped = name.replace(/\.[^.]+$/, '')
  const cleaned = stripped
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')
    .replace(/\.{2,}/g, '_')
    .replace(/[. ]+$/g, '')
    .trim()
  return (cleaned || 'document').slice(0, 80)
}

/** Write imported documents as .txt files under rootDir; returns counts and any empty skips. */
export function materializeImportedDocuments(
  rootDir: string,
  documents: readonly ParsedImportDocument[],
): { imported: number; skipped: number } {
  mkdirSync(rootDir, { recursive: true })
  let imported = 0
  let skipped = 0
  for (const doc of documents) {
    const body = canonicalText(doc.body)
    if (!body) {
      skipped++
      continue
    }
    const contentHash = sha256Hex(body)
    const base = sanitizeImportedBaseName(doc.title)
    let name = base + '.txt'
    if (existsSync(join(rootDir, name))) {
      name = base + '-' + contentHash.slice(0, 8) + '.txt'
      for (let i = 2; existsSync(join(rootDir, name)); i++) {
        name = base + '-' + contentHash.slice(0, 8) + '-' + i + '.txt'
      }
    }
    writeFileSync(join(rootDir, name), body, 'utf8')
    imported++
  }
  return { imported, skipped }
}
