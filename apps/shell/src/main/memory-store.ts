import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

/** Durable facts/preferences the home assistant may reuse across conversations. */
export interface MemoryEntry {
  id: string
  content: string
  createdAt: string
  updatedAt: string
}

const MAX_MEMORIES = 200
const MAX_MEMORY_CHARS = 2_000
const MAX_QUERY_CHARS = 300

export function memoryFilePath(userDataDir: string): string {
  return join(userDataDir, 'assistant-memory.json')
}

function cleanContent(value: unknown): string {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, MAX_MEMORY_CHARS) : ''
}

function readAll(path: string): MemoryEntry[] {
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, 'utf8'))
    if (!Array.isArray(parsed)) return []
    const out: MemoryEntry[] = []
    for (const item of parsed) {
      if (!item || typeof item !== 'object') continue
      const raw = item as Record<string, unknown>
      const content = cleanContent(raw.content)
      const id = typeof raw.id === 'string' && raw.id ? raw.id : ''
      if (!content || !id) continue
      out.push({
        id,
        content,
        createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : new Date(0).toISOString(),
        updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : new Date(0).toISOString(),
      })
      if (out.length >= MAX_MEMORIES) break
    }
    return out
  } catch {
    return []
  }
}

function writeAll(path: string, entries: MemoryEntry[]): void {
  mkdirSync(dirname(path), { recursive: true })
  const temp = `${path}.${process.pid}.tmp`
  writeFileSync(temp, JSON.stringify(entries.slice(-MAX_MEMORIES), null, 2), 'utf8')
  renameSync(temp, path)
}

export function listMemories(path: string): MemoryEntry[] {
  return readAll(path)
}

export function rememberMemory(
  path: string,
  content: unknown,
): { ok: boolean; entry?: MemoryEntry; error?: string } {
  const text = cleanContent(content)
  if (!text) return { ok: false, error: 'memory content must not be empty' }
  const entries = readAll(path)
  const existing = entries.find((entry) => entry.content.toLowerCase() === text.toLowerCase())
  if (existing) return { ok: true, entry: existing }
  if (entries.length >= MAX_MEMORIES) return { ok: false, error: 'memory is full; remove an old entry first' }
  const now = new Date().toISOString()
  const entry: MemoryEntry = { id: `mem-${randomUUID().slice(0, 8)}`, content: text, createdAt: now, updatedAt: now }
  entries.push(entry)
  writeAll(path, entries)
  return { ok: true, entry }
}

export function updateMemory(
  path: string,
  id: unknown,
  content: unknown,
): { ok: boolean; entry?: MemoryEntry; error?: string } {
  if (typeof id !== 'string' || !id) return { ok: false, error: 'memory id is required' }
  const text = cleanContent(content)
  if (!text) return { ok: false, error: 'memory content must not be empty' }
  const entries = readAll(path)
  const index = entries.findIndex((entry) => entry.id === id)
  if (index < 0) return { ok: false, error: 'memory entry not found' }
  const entry = { ...entries[index]!, content: text, updatedAt: new Date().toISOString() }
  entries[index] = entry
  writeAll(path, entries)
  return { ok: true, entry }
}

export function forgetMemory(path: string, id: unknown): { ok: boolean; removed?: string; error?: string } {
  if (typeof id !== 'string' || !id) return { ok: false, error: 'memory id is required' }
  const entries = readAll(path)
  const index = entries.findIndex((entry) => entry.id === id)
  if (index < 0) return { ok: false, error: 'memory entry not found' }
  entries.splice(index, 1)
  writeAll(path, entries)
  return { ok: true, removed: id }
}

function tokensOf(text: string): string[] {
  const lower = text.toLowerCase()
  const words = lower.match(/[\p{L}\p{N}]{2,}/gu) ?? []
  const out = new Set<string>(words)
  // CJK has no spaces: include bigrams so a natural-language query can match.
  for (const word of words) {
    if (/[\u3400-\u9fff\uf900-\ufaff]/.test(word)) {
      for (let i = 0; i < word.length - 1; i++) out.add(word.slice(i, i + 2))
    }
  }
  return [...out]
}

/** Keyword/CJK-bigram recall over the small local memory list; newest first on ties. */
export function searchMemories(path: string, query: unknown, limit: unknown): MemoryEntry[] {
  const entries = readAll(path)
  const q = typeof query === 'string' ? query.trim().slice(0, MAX_QUERY_CHARS).toLowerCase() : ''
  const max = Number.isFinite(Number(limit)) ? Math.min(20, Math.max(1, Math.floor(Number(limit)))) : 5
  if (!q) return entries.slice(-max).reverse()
  const tokens = tokensOf(q)
  const scored = entries.map((entry, index) => {
    const haystack = entry.content.toLowerCase()
    let score = haystack.includes(q) ? tokens.length + 2 : 0
    for (const token of tokens) if (haystack.includes(token)) score++
    return { entry, score, index }
  })
  scored.sort((a, b) => b.score - a.score || b.index - a.index)
  return scored.filter((item) => item.score > 0).slice(0, max).map((item) => item.entry)
}