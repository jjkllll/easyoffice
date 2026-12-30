import { DatabaseSync } from 'node:sqlite'
import { parseQuery, toIndexText, tokenize, type QueryTerm } from '../file-index/tokenize'
import {
  KB_BI_COLUMNS,
  KB_UNI_COLUMNS,
  sha256Hex,
} from './text'
import {
  KB_CHUNKER_VERSION,
  KB_SCHEMA_VERSION,
  KB_TOKENIZER_VERSION,
  profileMatches,
  type EmbeddingProfile,
} from './types'

export type KbDocStatus = 'ok' | 'name-only' | 'error'
export type KbEmbedStatus = 'pending' | 'ok' | 'error' | 'skipped'

export interface KbChunkInput {
  ord: number
  start: number
  end: number
  heading: string
  textHash: string
}

export interface KbChunkRecord extends KbChunkInput {
  id: number
  docId: string
  embedStatus: KbEmbedStatus
  embedAttempts: number
  lastError: string | null
}

export interface KbLocationInput {
  sourceId: string
  relPath: string
  name: string
  folder: string
  ext: string
  mtimeMs: number
  sizeBytes: number
  byteHash: string
  textHash: string | null
  mergeSimilarity?: number | null
}

export interface KbLocationRecord extends KbLocationInput {
  id: number
  docId: string
  canonical: boolean
  mergeSimilarity: number | null
}

export interface KbDocumentRecord {
  id: string
  contentKey: string
  contentHash: string
  status: KbDocStatus
  body: string | null
  bodyChars: number
  truncated: boolean
  updatedAt: number
  mergeChecked: boolean
}

export interface KbDocumentSummary {
  docId: string
  contentKey: string
  contentHash: string
  status: KbDocStatus
  bodyChars: number
  truncated: boolean
  updatedAt: number
  mergeChecked: boolean
  chunks: number
  embedded: number
  pending: number
  failed: number
  locations: KbLocationRecord[]
}

export interface KbStatusCounts {
  docs: number
  locations: number
  chunks: number
  embedded: number
  pending: number
  failed: number
}

export interface KbPendingChunk extends KbChunkInput {
  id: number
  docId: string
  textHash: string
  attempts: number
}

export interface KbVectorDoc {
  docId: string
  contentKey: string
  contentHash: string
  body: string | null
  updatedAt: number
  vectors: Float32Array[]
}

export interface KbLexicalHit {
  docId: string
  chunkId: number
  start: number
  end: number
  heading: string
  text: string
  bm25: number
}

export interface KbVectorHit {
  chunkId: number
  docId: string
  start: number
  end: number
  heading: string
  score: number
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS documents (
  id TEXT PRIMARY KEY,
  content_key TEXT NOT NULL UNIQUE,
  content_hash TEXT NOT NULL,
  status TEXT NOT NULL,
  body TEXT,
  body_chars INTEGER NOT NULL DEFAULT 0,
  truncated INTEGER NOT NULL DEFAULT 0,
  updated_at REAL NOT NULL,
  merge_checked INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS doc_locations (
  id INTEGER PRIMARY KEY,
  doc_id TEXT NOT NULL,
  source_id TEXT NOT NULL,
  rel_path TEXT NOT NULL,
  name TEXT NOT NULL,
  folder TEXT NOT NULL,
  ext TEXT NOT NULL,
  mtime_ms REAL NOT NULL,
  size_bytes INTEGER NOT NULL,
  byte_hash TEXT NOT NULL,
  text_hash TEXT,
  canonical INTEGER NOT NULL DEFAULT 0,
  merge_similarity REAL,
  UNIQUE(source_id, rel_path)
);
CREATE INDEX IF NOT EXISTS doc_locations_doc ON doc_locations(doc_id);
CREATE INDEX IF NOT EXISTS doc_locations_byte ON doc_locations(byte_hash);
CREATE TABLE IF NOT EXISTS chunks (
  id INTEGER PRIMARY KEY,
  doc_id TEXT NOT NULL,
  ord INTEGER NOT NULL,
  start INTEGER NOT NULL,
  end INTEGER NOT NULL,
  heading TEXT NOT NULL DEFAULT '',
  text_hash TEXT NOT NULL,
  embed_status TEXT NOT NULL DEFAULT 'pending',
  embed_attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  UNIQUE(doc_id, ord)
);
CREATE INDEX IF NOT EXISTS chunks_doc ON chunks(doc_id, ord);
CREATE INDEX IF NOT EXISTS chunks_pending ON chunks(embed_status);
CREATE TABLE IF NOT EXISTS chunk_vectors (
  chunk_id INTEGER PRIMARY KEY,
  model_id TEXT NOT NULL,
  dims INTEGER NOT NULL,
  vec BLOB NOT NULL,
  embedded_at REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS embedding_cache (
  model_id TEXT NOT NULL,
  chunk_text_hash TEXT NOT NULL,
  dims INTEGER NOT NULL,
  vec BLOB NOT NULL,
  embedded_at REAL NOT NULL,
  PRIMARY KEY(model_id, chunk_text_hash)
);
CREATE VIRTUAL TABLE IF NOT EXISTS chunk_fts USING fts5(
  name, folder, heading, body, name_u, folder_u, heading_u, body_u,
  content='', contentless_delete=1, tokenize='unicode61 remove_diacritics 2'
);
`

function encodeVec(vec: Float32Array): Buffer {
  const buf = Buffer.allocUnsafe(vec.length * 4)
  for (let i = 0; i < vec.length; i++) buf.writeFloatLE(vec[i]!, i * 4)
  return buf
}

function decodeVec(blob: unknown, dims: number): Float32Array {
  const buf = Buffer.isBuffer(blob) ? blob : Buffer.from(blob as Uint8Array)
  if (buf.length !== dims * 4) throw new Error(`corrupt vector: expected ${dims * 4} bytes, got ${buf.length}`)
  const out = new Float32Array(dims)
  for (let i = 0; i < dims; i++) out[i] = buf.readFloatLE(i * 4)
  return out
}

interface DocRow {
  id: string
  content_key: string
  content_hash: string
  status: KbDocStatus
  body: string | null
  body_chars: number
  truncated: number
  updated_at: number
  merge_checked: number
}

interface LocationRow {
  id: number
  doc_id: string
  source_id: string
  rel_path: string
  name: string
  folder: string
  ext: string
  mtime_ms: number
  size_bytes: number
  byte_hash: string
  text_hash: string | null
  canonical: number
  merge_similarity: number | null
}

interface ChunkRow {
  id: number
  doc_id: string
  ord: number
  start: number
  end: number
  heading: string
  text_hash: string
  embed_status: KbEmbedStatus
  embed_attempts: number
  last_error: string | null
}

function docFromRow(row: DocRow): KbDocumentRecord {
  return {
    id: row.id,
    contentKey: row.content_key,
    contentHash: row.content_hash,
    status: row.status,
    body: row.body,
    bodyChars: row.body_chars,
    truncated: row.truncated !== 0,
    updatedAt: row.updated_at,
    mergeChecked: row.merge_checked !== 0,
  }
}

function locationFromRow(row: LocationRow): KbLocationRecord {
  return {
    id: row.id,
    docId: row.doc_id,
    sourceId: row.source_id,
    relPath: row.rel_path,
    name: row.name,
    folder: row.folder,
    ext: row.ext,
    mtimeMs: row.mtime_ms,
    sizeBytes: row.size_bytes,
    byteHash: row.byte_hash,
    textHash: row.text_hash,
    canonical: row.canonical !== 0,
    mergeSimilarity: row.merge_similarity,
  }
}

function chunkFromRow(row: ChunkRow): KbChunkRecord {
  return {
    id: row.id,
    docId: row.doc_id,
    ord: row.ord,
    start: row.start,
    end: row.end,
    heading: row.heading,
    textHash: row.text_hash,
    embedStatus: row.embed_status,
    embedAttempts: row.embed_attempts,
    lastError: row.last_error,
  }
}

export class KbStore {
  private readonly db: DatabaseSync
  private savedProfileJson: string | null = null

  constructor(dbPath: string) {
    this.db = new DatabaseSync(dbPath)
    this.db.exec('PRAGMA journal_mode = WAL')
    this.db.exec('CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)')
    const versions =
      this.meta('schema_version') === String(KB_SCHEMA_VERSION) &&
      this.meta('tokenizer_version') === String(KB_TOKENIZER_VERSION) &&
      this.meta('chunker_version') === String(KB_CHUNKER_VERSION)
    if (!versions) {
      this.db.exec(
        'DROP TABLE IF EXISTS chunk_fts; DROP TABLE IF EXISTS chunk_vectors; DROP TABLE IF EXISTS embedding_cache; DROP TABLE IF EXISTS chunks; DROP TABLE IF EXISTS doc_locations; DROP TABLE IF EXISTS documents; DROP TABLE IF EXISTS meta;',
      )
      this.db.exec(SCHEMA)
      this.setMeta('schema_version', String(KB_SCHEMA_VERSION))
      this.setMeta('tokenizer_version', String(KB_TOKENIZER_VERSION))
      this.setMeta('chunker_version', String(KB_CHUNKER_VERSION))
    } else {
      this.db.exec(SCHEMA)
    }
    this.savedProfileJson = this.meta('embedding_profile')
  }

  close(): void {
    this.db.close()
  }

  private meta(key: string): string | null {
    const row = this.db.prepare('SELECT value FROM meta WHERE key = ?').get(key) as
      | { value: string }
      | undefined
    return row?.value ?? null
  }

  private setMeta(key: string, value: string): void {
    this.db
      .prepare('INSERT INTO meta(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
      .run(key, value)
  }

  private deleteMeta(key: string): void {
    this.db.prepare('DELETE FROM meta WHERE key = ?').run(key)
  }

  private tx<T>(fn: () => T): T {
    this.db.exec('BEGIN')
    try {
      const value = fn()
      this.db.exec('COMMIT')
      return value
    } catch (error) {
      try {
        this.db.exec('ROLLBACK')
      } catch {
        // already rolled back
      }
      throw error
    }
  }

  // ---- embedding profile -------------------------------------------------

  getEmbeddingProfile(): EmbeddingProfile | null {
    const raw = this.meta('embedding_profile')
    if (!raw) return null
    try {
      const parsed = JSON.parse(raw) as EmbeddingProfile
      if (
        typeof parsed.provider !== 'string' ||
        typeof parsed.modelId !== 'string' ||
        typeof parsed.revision !== 'string' ||
        typeof parsed.dims !== 'number' ||
        typeof parsed.maxTokens !== 'number'
      ) {
        return null
      }
      return parsed
    } catch {
      return null
    }
  }

/**
   * Store the active embedding profile. When the profile changed, every vector
   * is cleared and chunks return to pending; documents/chunks/FTS survive so a
   * re-embed never loses searchable text. Existing merge_checked flags stay set
   * (a model change does not retroactively merge old documents).
   */
  setEmbeddingProfile(profile: EmbeddingProfile): boolean {
    const current = this.getEmbeddingProfile()
    if (profileMatches(current, profile)) return false
    const json = JSON.stringify(profile)
    this.tx(() => {
      this.db.exec('DELETE FROM chunk_vectors')
      this.db.exec("UPDATE chunks SET embed_status = 'pending', embed_attempts = 0, last_error = NULL")
      this.setMeta('embedding_profile', json)
    })
    this.savedProfileJson = json
    return true
  }

  // ---- reads -------------------------------------------------------------

  getDocument(id: string): KbDocumentRecord | null {
    const row = this.db.prepare('SELECT * FROM documents WHERE id = ?').get(id) as DocRow | undefined
    return row ? docFromRow(row) : null
  }

  findDocumentByContentKey(contentKey: string): KbDocumentRecord | null {
    const row = this.db.prepare('SELECT * FROM documents WHERE content_key = ?').get(contentKey) as
      | DocRow
      | undefined
    return row ? docFromRow(row) : null
  }

  findDocumentByByteHash(byteHash: string): KbDocumentRecord | null {
    const row = this.db
      .prepare(
        'SELECT d.* FROM documents d WHERE EXISTS (SELECT 1 FROM doc_locations l WHERE l.doc_id = d.id AND l.byte_hash = ?) ORDER BY d.status = \'ok\' DESC, d.updated_at DESC LIMIT 1',
      )
      .get(byteHash) as DocRow | undefined
    return row ? docFromRow(row) : null
  }

  listLocations(sourceId?: string): KbLocationRecord[] {
    const rows = (
      sourceId
        ? this.db.prepare('SELECT * FROM doc_locations WHERE source_id = ? ORDER BY doc_id, id').all(sourceId)
        : this.db.prepare('SELECT * FROM doc_locations ORDER BY doc_id, id').all()
    ) as unknown as LocationRow[]
    return rows.map(locationFromRow)
  }

  findLocation(sourceId: string, relPath: string): KbLocationRecord | null {
    const row = this.db
      .prepare('SELECT * FROM doc_locations WHERE source_id = ? AND rel_path = ?')
      .get(sourceId, relPath) as LocationRow | undefined
    return row ? locationFromRow(row) : null
  }

  getLocation(id: number): KbLocationRecord | null {
    const row = this.db.prepare('SELECT * FROM doc_locations WHERE id = ?').get(id) as
      | LocationRow
      | undefined
    return row ? locationFromRow(row) : null
  }

  getLocationsForDoc(docId: string): KbLocationRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM doc_locations WHERE doc_id = ? ORDER BY canonical DESC, mtime_ms DESC, id')
      .all(docId) as unknown as LocationRow[]
    return rows.map(locationFromRow)
  }

  getCanonicalLocation(docId: string): KbLocationRecord | null {
    const row = this.db
      .prepare('SELECT * FROM doc_locations WHERE doc_id = ? ORDER BY canonical DESC, mtime_ms DESC, id LIMIT 1')
      .get(docId) as LocationRow | undefined
    return row ? locationFromRow(row) : null
  }

  getChunks(docId: string): KbChunkRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM chunks WHERE doc_id = ? ORDER BY ord')
      .all(docId) as unknown as ChunkRow[]
    return rows.map(chunkFromRow)
  }

  listDocuments(): KbDocumentSummary[] {
    const docs = this.db.prepare('SELECT * FROM documents ORDER BY updated_at DESC, id').all() as unknown as DocRow[]
    return docs.map((row) => {
      const chunks = this.db
        .prepare('SELECT embed_status FROM chunks WHERE doc_id = ?')
        .all(row.id) as unknown as Array<{ embed_status: KbEmbedStatus }>
      return {
        docId: row.id,
        contentKey: row.content_key,
        contentHash: row.content_hash,
        status: row.status,
        bodyChars: row.body_chars,
        truncated: row.truncated !== 0,
        updatedAt: row.updated_at,
        mergeChecked: row.merge_checked !== 0,
        chunks: chunks.length,
        embedded: chunks.filter((c) => c.embed_status === 'ok').length,
        pending: chunks.filter((c) => c.embed_status === 'pending').length,
        failed: chunks.filter((c) => c.embed_status === 'error').length,
        locations: this.getLocationsForDoc(row.id),
      }
    })
  }

  counts(): KbStatusCounts {
    const one = (sql: string): number => (this.db.prepare(sql).get() as { n: number }).n
    return {
      docs: one('SELECT count(*) AS n FROM documents'),
      locations: one('SELECT count(*) AS n FROM doc_locations'),
      chunks: one('SELECT count(*) AS n FROM chunks'),
      embedded: one('SELECT count(*) AS n FROM chunk_vectors'),
      pending: one("SELECT count(*) AS n FROM chunks WHERE embed_status = 'pending'"),
      failed: one("SELECT count(*) AS n FROM chunks WHERE embed_status = 'error'"),
    }
  }

  // ---- FTS helpers -------------------------------------------------------

  private tokensFor(text: string): { bi: string; uni: string } {
    const tok = tokenize(text)
    return { bi: toIndexText(tok.bi), uni: toIndexText(tok.uni) }
  }

  private docLabelTokens(docId: string): { nameBi: string; nameUni: string; folderBi: string; folderUni: string } {
    const locations = this.getLocationsForDoc(docId)
    const names = [...new Set(locations.map((loc) => loc.name))].join(' ')
    const folders = [...new Set(locations.map((loc) => loc.folder))].join(' ')
    const name = this.tokensFor(names)
    const folder = this.tokensFor(folders)
    return {
      nameBi: name.bi,
      nameUni: name.uni,
      folderBi: folder.bi,
      folderUni: folder.uni,
    }
  }

  private deleteFtsRows(chunkIds: readonly number[]): void {
    if (chunkIds.length === 0) return
    const del = this.db.prepare('DELETE FROM chunk_fts WHERE rowid = ?')
    for (const id of chunkIds) del.run(id)
  }

/**
   * Rebuild the FTS rows of one document. Contentless FTS cannot update a
   * column in place, so name/folder aggregation changes delete and re-insert
   * every chunk row of the document.
   */
  private rebuildFts(docId: string): void {
    const doc = this.getDocument(docId)
    if (!doc || !doc.body) return
    const chunks = this.getChunks(docId)
    this.deleteFtsRows(chunks.map((chunk) => chunk.id))
    if (chunks.length === 0) return
    const labels = this.docLabelTokens(docId)
    const insert = this.db.prepare(
      'INSERT INTO chunk_fts(rowid, name, folder, heading, body, name_u, folder_u, heading_u, body_u) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    )
    for (const chunk of chunks) {
      const text = doc.body.slice(chunk.start, chunk.end)
      const heading = this.tokensFor(chunk.heading)
      const body = this.tokensFor(text)
      insert.run(
        chunk.id,
        labels.nameBi,
        labels.folderBi,
        heading.bi,
        body.bi,
        labels.nameUni,
        labels.folderUni,
        heading.uni,
        body.uni,
      )
    }
  }

  // ---- writes ------------------------------------------------------------

/** Insert a brand-new logical document with its first location and chunks. */
  createDocumentWithLocation(input: {
    contentKey: string
    contentHash: string
    status: KbDocStatus
    body: string | null
    bodyChars: number
    truncated: boolean
    chunks: readonly KbChunkInput[]
    location: KbLocationInput
    now?: number
  }): { docId: string; locationId: number } {
    const now = input.now ?? Date.now()
    const docId = `d-${sha256Hex(input.contentKey).slice(0, 16)}`
    return this.tx(() => {
      if (this.getDocument(docId)) throw new Error(`document id collision for ${docId}`)
      this.db
        .prepare(
          'INSERT INTO documents(id, content_key, content_hash, status, body, body_chars, truncated, updated_at, merge_checked) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0)',
        )
        .run(
          docId,
          input.contentKey,
          input.contentHash,
          input.status,
          input.body,
          input.bodyChars,
          input.truncated ? 1 : 0,
          now,
        )
      const inserted = this.db
        .prepare(
          'INSERT INTO doc_locations(doc_id, source_id, rel_path, name, folder, ext, mtime_ms, size_bytes, byte_hash, text_hash, canonical, merge_similarity) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, NULL)',
        )
        .run(
          docId,
          input.location.sourceId,
          input.location.relPath,
          input.location.name,
          input.location.folder,
          input.location.ext,
          input.location.mtimeMs,
          input.location.sizeBytes,
          input.location.byteHash,
          input.location.textHash,
        )
      const locationId = Number(inserted.lastInsertRowid)
      if (input.chunks.length > 0) this.insertChunks(docId, input.chunks)
      this.rebuildFts(docId)
      return { docId, locationId }
    })
  }

  private insertChunks(docId: string, chunks: readonly KbChunkInput[]): void {
    const insert = this.db.prepare(
      "INSERT INTO chunks(doc_id, ord, start, end, heading, text_hash, embed_status, embed_attempts, last_error) VALUES (?, ?, ?, ?, ?, ?, 'pending', 0, NULL)",
    )
    for (const chunk of chunks) {
      insert.run(docId, chunk.ord, chunk.start, chunk.end, chunk.heading, chunk.textHash)
    }
  }

/**
   * Attach a location to an existing document (exact content reuse or near-dup merge).
   * Uses the canonical flag from the options, or makes the newest mtime the canonical
   * location when omitted.
   */
  attachLocation(
    docId: string,
    location: KbLocationInput,
    options: { canonical?: boolean; mergeSimilarity?: number | null } = {},
  ): { locationId: number; canonical: boolean } {
    return this.tx(() => {
      const doc = this.getDocument(docId)
      if (!doc) throw new Error(`document ${docId} does not exist`)
      const current = this.getCanonicalLocation(docId)
      const makeCanonical =
        options.canonical ?? (!current || location.mtimeMs > current.mtimeMs)
      if (makeCanonical) {
        this.db.prepare('UPDATE doc_locations SET canonical = 0 WHERE doc_id = ?').run(docId)
      }
      const inserted = this.db
        .prepare(
          'INSERT INTO doc_locations(doc_id, source_id, rel_path, name, folder, ext, mtime_ms, size_bytes, byte_hash, text_hash, canonical, merge_similarity) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        )
        .run(
          docId,
          location.sourceId,
          location.relPath,
          location.name,
          location.folder,
          location.ext,
          location.mtimeMs,
          location.sizeBytes,
          location.byteHash,
          location.textHash,
          makeCanonical ? 1 : 0,
          options.mergeSimilarity ?? location.mergeSimilarity ?? null,
        )
      this.rebuildFts(docId)
      return { locationId: Number(inserted.lastInsertRowid), canonical: makeCanonical }
    })
  }

/**
   * Remove one location. When it was the last location the document, chunks,
   * vectors and FTS rows go with it; callers must repair the canonical content
   * when wasCanonical is true and the document survives.
   */
  removeLocation(locationId: number): { docId: string; docDeleted: boolean; wasCanonical: boolean } {
    return this.tx(() => {
      const row = this.db.prepare('SELECT * FROM doc_locations WHERE id = ?').get(locationId) as
        | LocationRow
        | undefined
      if (!row) throw new Error(`location ${locationId} does not exist`)
      const docId = row.doc_id
      const wasCanonical = row.canonical !== 0
      this.db.prepare('DELETE FROM doc_locations WHERE id = ?').run(locationId)
      const remaining = (
        this.db.prepare('SELECT count(*) AS n FROM doc_locations WHERE doc_id = ?').get(docId) as {
          n: number
        }
      ).n
      if (remaining === 0) {
        this.deleteDocumentInternal(docId)
        return { docId, docDeleted: true, wasCanonical }
      }
      this.rebuildFts(docId)
      return { docId, docDeleted: false, wasCanonical }
    })
  }

  private deleteDocumentInternal(docId: string): void {
    const chunks = this.getChunks(docId)
    const chunkIds = chunks.map((chunk) => chunk.id)
    this.deleteFtsRows(chunkIds)
    if (chunkIds.length > 0) {
      const placeholders = chunkIds.map(() => '?').join(',')
      this.db.prepare(`DELETE FROM chunk_vectors WHERE chunk_id IN (${placeholders})`).run(...chunkIds)
    }
    this.db.prepare('DELETE FROM chunks WHERE doc_id = ?').run(docId)
    this.db.prepare('DELETE FROM doc_locations WHERE doc_id = ?').run(docId)
    this.db.prepare('DELETE FROM documents WHERE id = ?').run(docId)
  }

  moveLocation(
    locationId: number,
    patch: { relPath: string; name: string; folder: string; ext: string; mtimeMs: number; sizeBytes: number },
  ): { docId: string } {
    return this.tx(() => {
      const row = this.db.prepare('SELECT * FROM doc_locations WHERE id = ?').get(locationId) as
        | LocationRow
        | undefined
      if (!row) throw new Error(`location ${locationId} does not exist`)
      this.db
        .prepare(
          'UPDATE doc_locations SET rel_path = ?, name = ?, folder = ?, ext = ?, mtime_ms = ?, size_bytes = ? WHERE id = ?',
        )
        .run(patch.relPath, patch.name, patch.folder, patch.ext, patch.mtimeMs, patch.sizeBytes, locationId)
      this.rebuildFts(row.doc_id)
      return { docId: row.doc_id }
    })
  }

  touchLocation(locationId: number, mtimeMs: number, sizeBytes: number): void {
    this.db.prepare('UPDATE doc_locations SET mtime_ms = ?, size_bytes = ? WHERE id = ?').run(
      mtimeMs,
      sizeBytes,
      locationId,
    )
  }

  updateLocationFileMeta(
    locationId: number,
    patch: { byteHash: string; textHash: string | null; mtimeMs: number; sizeBytes: number },
  ): void {
    this.db
      .prepare(
        'UPDATE doc_locations SET byte_hash = ?, text_hash = ?, mtime_ms = ?, size_bytes = ? WHERE id = ?',
      )
      .run(patch.byteHash, patch.textHash, patch.mtimeMs, patch.sizeBytes, locationId)
  }

  setCanonicalLocation(docId: string, locationId: number): void {
    this.tx(() => {
      this.db.prepare('UPDATE doc_locations SET canonical = 0 WHERE doc_id = ?').run(docId)
      this.db.prepare('UPDATE doc_locations SET canonical = 1 WHERE id = ? AND doc_id = ?').run(locationId, docId)
    })
  }

/**
   * Replace a document's canonical content (repair after a canonical location
   * disappears) while keeping its stable id. Old chunks/vectors/FTS are replaced;
   * new chunks start pending. merge_checked defaults to true so an automatic
   * merge is not re-run on an already-merged logical document.
   */
  replaceDocumentContent(
    docId: string,
    input: {
      contentKey: string
      contentHash: string
      status: KbDocStatus
      body: string | null
      bodyChars: number
      truncated: boolean
      chunks: readonly KbChunkInput[]
      mergeChecked?: boolean
      now?: number
    },
  ): void {
    this.tx(() => {
      const doc = this.getDocument(docId)
      if (!doc) throw new Error(`document ${docId} does not exist`)
      if (doc.contentKey !== input.contentKey) {
        const clash = this.findDocumentByContentKey(input.contentKey)
        if (clash && clash.id !== docId) {
          throw new Error(`content key ${input.contentKey} already belongs to ${clash.id}`)
        }
      }
      const chunks = this.getChunks(docId)
      const ids = chunks.map((chunk) => chunk.id)
      this.deleteFtsRows(ids)
      if (ids.length > 0) {
        const placeholders = ids.map(() => '?').join(',')
        this.db.prepare(`DELETE FROM chunk_vectors WHERE chunk_id IN (${placeholders})`).run(...ids)
      }
      this.db.prepare('DELETE FROM chunks WHERE doc_id = ?').run(docId)
      this.db
        .prepare(
          'UPDATE documents SET content_key = ?, content_hash = ?, status = ?, body = ?, body_chars = ?, truncated = ?, updated_at = ?, merge_checked = ? WHERE id = ?',
        )
        .run(
          input.contentKey,
          input.contentHash,
          input.status,
          input.body,
          input.bodyChars,
          input.truncated ? 1 : 0,
          input.now ?? Date.now(),
          (input.mergeChecked ?? true) ? 1 : 0,
          docId,
        )
      if (input.chunks.length > 0) this.insertChunks(docId, input.chunks)
      this.rebuildFts(docId)
    })
  }

/** Mark a document error with the promoted location as its canonical placeholder (repair failed). */
  setDocumentErrorForLocation(docId: string, locationId: number, now = Date.now()): void {
    this.tx(() => {
      const loc = this.getLocation(locationId)
      if (!loc || loc.docId !== docId) throw new Error('location does not belong to document')
      const chunks = this.getChunks(docId)
      const ids = chunks.map((chunk) => chunk.id)
      this.deleteFtsRows(ids)
      if (ids.length > 0) {
        const placeholders = ids.map(() => '?').join(',')
        this.db.prepare(`DELETE FROM chunk_vectors WHERE chunk_id IN (${placeholders})`).run(...ids)
      }
      this.db.prepare('DELETE FROM chunks WHERE doc_id = ?').run(docId)
      this.db.prepare('UPDATE doc_locations SET canonical = 0 WHERE doc_id = ?').run(docId)
      this.db.prepare('UPDATE doc_locations SET canonical = 1 WHERE id = ?').run(locationId)
      const contentKey = `b:${loc.byteHash}`
      const clash = this.findDocumentByContentKey(contentKey)
      const key = clash && clash.id !== docId ? `b:${loc.byteHash}:${docId}` : contentKey
      this.db
        .prepare(
          "UPDATE documents SET content_key = ?, content_hash = '', status = 'error', body = NULL, body_chars = 0, truncated = 0, updated_at = ?, merge_checked = 1 WHERE id = ?",
        )
        .run(key, now, docId)
    })
  }

/**
   * Merge the incoming document into target. The target keeps its docId. When
   * incomingIsNewer, incoming canonical content becomes target's content and
   * incoming chunks/vectors move over (old target chunks are dropped); otherwise
   * incoming only contributes a non-canonical location. Both paths keep every
   * location and record merge_similarity on the incoming locations.
   */
  mergeDocuments(input: {
    targetDocId: string
    incomingDocId: string
    similarity: number
    incomingIsNewer: boolean
    now?: number
  }): void {
    if (input.targetDocId === input.incomingDocId) throw new Error('cannot merge a document into itself')
    const now = input.now ?? Date.now()
    this.tx(() => {
      const target = this.getDocument(input.targetDocId)
      const incoming = this.getDocument(input.incomingDocId)
      if (!target || !incoming) throw new Error('merge document missing')
      const targetChunks = this.getChunks(input.targetDocId)
      const incomingChunks = this.getChunks(input.incomingDocId)
      if (input.incomingIsNewer) {
        // drop old target chunks/vectors/fts, then move incoming chunks to the target id
        this.deleteFtsRows(targetChunks.map((chunk) => chunk.id))
        this.deleteFtsRows(incomingChunks.map((chunk) => chunk.id))
        if (targetChunks.length > 0) {
          const ids = targetChunks.map((chunk) => chunk.id)
          const placeholders = ids.map(() => '?').join(',')
          this.db.prepare(`DELETE FROM chunk_vectors WHERE chunk_id IN (${placeholders})`).run(...ids)
        }
        this.db.prepare('DELETE FROM chunks WHERE doc_id = ?').run(input.targetDocId)
        this.db.prepare('UPDATE doc_locations SET canonical = 0 WHERE doc_id = ?').run(input.targetDocId)
        const incomingCanonical = this.getCanonicalLocation(input.incomingDocId)
        this.db
          .prepare('UPDATE doc_locations SET doc_id = ?, canonical = 0, merge_similarity = ? WHERE doc_id = ?')
          .run(input.targetDocId, input.similarity, input.incomingDocId)
        if (incomingCanonical) {
          this.db.prepare('UPDATE doc_locations SET canonical = 1 WHERE id = ?').run(incomingCanonical.id)
        }
        this.db.prepare('UPDATE chunks SET doc_id = ? WHERE doc_id = ?').run(input.targetDocId, input.incomingDocId)
        // free the incoming content_key before target takes it
        this.db.prepare('DELETE FROM documents WHERE id = ?').run(input.incomingDocId)
        this.db
          .prepare(
            'UPDATE documents SET content_key = ?, content_hash = ?, status = ?, body = ?, body_chars = ?, truncated = ?, updated_at = ?, merge_checked = 1 WHERE id = ?',
          )
          .run(
            incoming.contentKey,
            incoming.contentHash,
            incoming.status,
            incoming.body,
            incoming.bodyChars,
            incoming.truncated ? 1 : 0,
            now,
            input.targetDocId,
          )
        this.rebuildFts(input.targetDocId)
      } else {
        this.deleteFtsRows(incomingChunks.map((chunk) => chunk.id))
        if (incomingChunks.length > 0) {
          const ids = incomingChunks.map((chunk) => chunk.id)
          const placeholders = ids.map(() => '?').join(',')
          this.db.prepare(`DELETE FROM chunk_vectors WHERE chunk_id IN (${placeholders})`).run(...ids)
        }
        this.db.prepare('DELETE FROM chunks WHERE doc_id = ?').run(input.incomingDocId)
        this.db
          .prepare('UPDATE doc_locations SET doc_id = ?, canonical = 0, merge_similarity = ? WHERE doc_id = ?')
          .run(input.targetDocId, input.similarity, input.incomingDocId)
        this.db.prepare('DELETE FROM documents WHERE id = ?').run(input.incomingDocId)
        this.db.prepare('UPDATE documents SET merge_checked = 1 WHERE id = ?').run(input.targetDocId)
        this.rebuildFts(input.targetDocId)
      }
    })
  }

  // ---- embedding queue --------------------------------------------------

  listPendingChunks(limit: number, excludeIds: readonly number[] = []): KbPendingChunk[] {
    const exclusion = excludeIds.length > 0 ? ` AND c.id NOT IN (${excludeIds.map(() => '?').join(',')})` : ''
    const rows = this.db
      .prepare(
        `SELECT c.id, c.doc_id, c.ord, c.start, c.end, c.heading, c.text_hash, c.embed_attempts FROM chunks c JOIN documents d ON d.id = c.doc_id WHERE c.embed_status = 'pending' AND d.status = 'ok'${exclusion} ORDER BY c.doc_id, c.ord LIMIT ?`,
      )
      .all(...excludeIds, limit) as unknown as Array<{
      id: number
      doc_id: string
      ord: number
      start: number
      end: number
      heading: string
      text_hash: string
      embed_attempts: number
    }>
    return rows.map((row) => ({
      id: row.id,
      docId: row.doc_id,
      ord: row.ord,
      start: row.start,
      end: row.end,
      heading: row.heading,
      textHash: row.text_hash,
      attempts: row.embed_attempts,
    }))
  }

  getEmbeddingCache(
    modelId: string,
    textHashes: readonly string[],
  ): Map<string, { dims: number; vec: Float32Array }> {
    const out = new Map<string, { dims: number; vec: Float32Array }>()
    if (textHashes.length === 0) return out
    const unique = [...new Set(textHashes)]
    for (let i = 0; i < unique.length; i += 500) {
      const chunk = unique.slice(i, i + 500)
      const rows = this.db
        .prepare(
          `SELECT chunk_text_hash, dims, vec FROM embedding_cache WHERE model_id = ? AND chunk_text_hash IN (${chunk.map(() => '?').join(',')})`,
        )
        .all(modelId, ...chunk) as unknown as Array<{ chunk_text_hash: string; dims: number; vec: Uint8Array }>
      for (const row of rows) {
        try {
          out.set(row.chunk_text_hash, { dims: row.dims, vec: decodeVec(row.vec, row.dims) })
        } catch {
          // ignore a corrupt cache row; the provider will recompute it
        }
      }
    }
    return out
  }

/**
   * Store vectors for a batch of chunks. Each item carries the text_hash the
   * vector was computed from; a chunk whose row changed or vanished is skipped so
   * stale embeddings never attach to new content.
   */
  writeChunkVectors(
    modelId: string,
    dims: number,
    items: ReadonlyArray<{ chunkId: number; docId: string; textHash: string; vec: Float32Array }>,
    now = Date.now(),
  ): { written: number; skipped: number } {
    return this.tx(() => {
      let written = 0
      let skipped = 0
      const select = this.db.prepare('SELECT doc_id, text_hash FROM chunks WHERE id = ?')
      const upsertVec = this.db.prepare(
        'INSERT INTO chunk_vectors(chunk_id, model_id, dims, vec, embedded_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(chunk_id) DO UPDATE SET model_id = excluded.model_id, dims = excluded.dims, vec = excluded.vec, embedded_at = excluded.embedded_at',
      )
      const upsertCache = this.db.prepare(
        'INSERT INTO embedding_cache(model_id, chunk_text_hash, dims, vec, embedded_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(model_id, chunk_text_hash) DO UPDATE SET dims = excluded.dims, vec = excluded.vec, embedded_at = excluded.embedded_at',
      )
      const markOk = this.db.prepare(
        "UPDATE chunks SET embed_status = 'ok', embed_attempts = 0, last_error = NULL WHERE id = ?",
      )
      for (const item of items) {
        if (item.vec.length !== dims) throw new Error('vector dimension mismatch')
        const row = select.get(item.chunkId) as { doc_id: string; text_hash: string } | undefined
        if (!row || row.doc_id !== item.docId || row.text_hash !== item.textHash) {
          skipped++
          continue
        }
        const blob = encodeVec(item.vec)
        upsertVec.run(item.chunkId, modelId, dims, blob, now)
        upsertCache.run(modelId, item.textHash, dims, blob, now)
        markOk.run(item.chunkId)
        written++
      }
      return { written, skipped }
    })
  }

  markChunkEmbedFailure(chunkId: number, error: string, maxAttempts = 3): { status: KbEmbedStatus } {
    return this.tx(() => {
      const row = this.db.prepare('SELECT embed_attempts FROM chunks WHERE id = ?').get(chunkId) as
        | { embed_attempts: number }
        | undefined
      if (!row) return { status: 'error' as KbEmbedStatus }
      const attempts = row.embed_attempts + 1
      const status: KbEmbedStatus = attempts >= maxAttempts ? 'error' : 'pending'
      this.db
        .prepare('UPDATE chunks SET embed_attempts = ?, embed_status = ?, last_error = ? WHERE id = ?')
        .run(attempts, status, error.slice(0, 500), chunkId)
      return { status }
    })
  }

  /** Complete (all chunks embedded) documents that have not had a merge check yet. */
  listDocsNeedingMergeCheck(): string[] {
    const rows = this.db
      .prepare(
        "SELECT d.id FROM documents d WHERE d.status = 'ok' AND d.merge_checked = 0 AND EXISTS (SELECT 1 FROM chunks c WHERE c.doc_id = d.id AND c.embed_status = 'ok') AND NOT EXISTS (SELECT 1 FROM chunks c WHERE c.doc_id = d.id AND c.embed_status <> 'ok')",
      )
      .all() as unknown as Array<{ id: string }>
    return rows.map((row) => row.id)
  }

  getDocVectors(docId: string): Float32Array[] {
    const rows = this.db
      .prepare(
        'SELECT v.dims, v.vec FROM chunk_vectors v JOIN chunks c ON c.id = v.chunk_id WHERE c.doc_id = ? ORDER BY c.ord',
      )
      .all(docId) as unknown as Array<{ dims: number; vec: Uint8Array }>
    const out: Float32Array[] = []
    for (const row of rows) {
      try {
        out.push(decodeVec(row.vec, row.dims))
      } catch {
        // corrupt vector: treat the doc as incomplete for merge comparison
        return []
      }
    }
    return out
  }

  listCompleteDocsWithVectors(excludeDocId?: string): KbVectorDoc[] {
    const rows = this.db
      .prepare(
        "SELECT d.id, d.content_key, d.content_hash, d.body, d.updated_at FROM documents d WHERE d.status = 'ok' AND EXISTS (SELECT 1 FROM chunks c WHERE c.doc_id = d.id AND c.embed_status = 'ok') AND NOT EXISTS (SELECT 1 FROM chunks c WHERE c.doc_id = d.id AND c.embed_status <> 'ok') AND NOT EXISTS (SELECT 1 FROM chunks c WHERE c.doc_id = d.id AND NOT EXISTS (SELECT 1 FROM chunk_vectors v WHERE v.chunk_id = c.id))",
      )
      .all() as unknown as Array<{
      id: string
      content_key: string
      content_hash: string
      body: string | null
      updated_at: number
    }>
    const out: KbVectorDoc[] = []
    for (const row of rows) {
      if (excludeDocId && row.id === excludeDocId) continue
      const vectors = this.getDocVectors(row.id)
      if (vectors.length === 0) continue
      out.push({
        docId: row.id,
        contentKey: row.content_key,
        contentHash: row.content_hash,
        body: row.body,
        updatedAt: row.updated_at,
        vectors,
      })
    }
    return out
  }

  markDocMergeChecked(docId: string): void {
    this.db.prepare('UPDATE documents SET merge_checked = 1 WHERE id = ?').run(docId)
  }

  /** Force every chunk back to pending (manual re-embed from the management page). */
  resetEmbeddings(): void {
    this.tx(() => {
      this.db.exec('DELETE FROM chunk_vectors')
      this.db.exec("UPDATE chunks SET embed_status = 'pending', embed_attempts = 0, last_error = NULL")
    })
  }

  /** Brute-force cosine top-K over the current chunk vectors (normalised dot product). */
  searchVectors(query: Float32Array, topK: number): KbVectorHit[] {
    if (query.length === 0) return []
    const rows = this.db
      .prepare(
        "SELECT c.id, c.doc_id, c.start, c.end, c.heading, v.dims, v.vec FROM chunk_vectors v JOIN chunks c ON c.id = v.chunk_id JOIN documents d ON d.id = c.doc_id WHERE d.status = 'ok'",
      )
      .all() as unknown as Array<{
      id: number
      doc_id: string
      start: number
      end: number
      heading: string
      dims: number
      vec: Uint8Array
    }>
    const hits: KbVectorHit[] = []
    for (const row of rows) {
      if (row.dims !== query.length) continue
      let vec: Float32Array
      try {
        vec = decodeVec(row.vec, row.dims)
      } catch {
        continue
      }
      let dot = 0
      for (let i = 0; i < query.length; i++) dot += query[i]! * vec[i]!
      if (!Number.isFinite(dot)) continue
      hits.push({
        chunkId: row.id,
        docId: row.doc_id,
        start: row.start,
        end: row.end,
        heading: row.heading,
        score: dot,
      })
    }
    const limit = Math.max(1, Math.min(200, Math.floor(topK)))
    hits.sort((a, b) => b.score - a.score || a.chunkId - b.chunkId)
    return hits.slice(0, limit)
  }

  // ---- lexical search ----------------------------------------------------

  private ftsTermExpr(term: QueryTerm): string {
    const tokens = term.bigramSafe ? term.tokens.bi : term.tokens.uni
    const columns = term.bigramSafe ? KB_BI_COLUMNS : KB_UNI_COLUMNS
    const quoted = `"${tokens.map((t) => t.replace(/"/g, '""')).join(' ')}"`
    return `${columns}: ${term.prefix ? `${quoted} *` : quoted}`
  }

/** Keyword-only search over chunk_fts (hybrid ranking arrives in M2). */
  searchLexical(query: string, limit = 20): KbLexicalHit[] {
    const parsed = parseQuery(query)
    const usable = (term: QueryTerm): boolean =>
      (term.bigramSafe ? term.tokens.bi : term.tokens.uni).length > 0
    const includes = parsed.include.filter(usable)
    if (includes.length === 0) return []
    let expr = includes.map((term) => `(${this.ftsTermExpr(term)})`).join(' AND ')
    for (const term of parsed.exclude.filter(usable)) expr = `(${expr}) NOT (${this.ftsTermExpr(term)})`
    const rows = this.db
      .prepare(
        'SELECT c.id AS chunk_id, c.doc_id, c.start, c.end, c.heading, d.body, bm25(chunk_fts, 8.0, 2.0, 4.0, 1.0, 8.0, 2.0, 4.0, 1.0) AS score FROM chunk_fts JOIN chunks c ON c.id = chunk_fts.rowid JOIN documents d ON d.id = c.doc_id WHERE chunk_fts MATCH ? AND d.status = \'ok\' ORDER BY score LIMIT ?',
      )
      .all(expr, Math.max(1, Math.min(100, Math.floor(limit)))) as unknown as Array<{
      chunk_id: number
      doc_id: string
      start: number
      end: number
      heading: string
      body: string | null
      score: number
    }>
    return rows.map((row) => ({
      docId: row.doc_id,
      chunkId: row.chunk_id,
      start: row.start,
      end: row.end,
      heading: row.heading,
      text: (row.body ?? '').slice(row.start, row.end),
      bm25: row.score,
    }))
  }
}