import { randomUUID } from 'node:crypto'
import { existsSync, realpathSync, statSync } from 'node:fs'
import { resolve, sep } from 'node:path'
import type { KbSource } from './types'

/** Source configuration rules: resolve real paths, reject nested/covered duplicates. */

export interface SourceAddInput {
  kind: 'folder' | 'file'
  path: string
  excludedFolders?: string[]
  id?: string
  addedAt?: number
}

export type SourceAddReason = 'added' | 'duplicate' | 'covered' | 'overlap' | 'missing' | 'wrong-kind'

export interface SourceAddResult {
  sources: KbSource[]
  /** the added or matched existing source */
  source?: KbSource
  reason: SourceAddReason
  /** single-file sources absorbed by a newly added folder source */
  absorbed?: KbSource[]
}

export interface SourceRulesOptions {
  /** defaults to process.platform === 'win32' */
  caseInsensitive?: boolean
}

function realOrResolved(path: string): string {
  const abs = resolve(path)
  try {
    return realpathSync.native(abs)
  } catch {
    return abs
  }
}

function stripTrailing(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, '')
  return trimmed || path
}

export function pathKey(path: string, caseInsensitive = process.platform === 'win32'): string {
  const normalized = stripTrailing(realOrResolved(path))
  return caseInsensitive ? normalized.toLowerCase() : normalized
}

/** True when `child` is `parent` itself or lives under it (separator-aware). */
export function isUnderPath(
  child: string,
  parent: string,
  caseInsensitive = process.platform === 'win32',
): boolean {
  const c = pathKey(child, caseInsensitive)
  const p = pathKey(parent, caseInsensitive)
  if (c === p) return true
  return c.startsWith(p.endsWith(sep.toLowerCase()) || p.endsWith(sep) ? p : p + sep)
}

export function addKnowledgeSource(
  sources: readonly KbSource[],
  input: SourceAddInput,
  options: SourceRulesOptions = {},
): SourceAddResult {
  const caseInsensitive = options.caseInsensitive ?? process.platform === 'win32'
  if (!input.path || !existsSync(input.path)) return { sources: [...sources], reason: 'missing' }
  const abs = stripTrailing(realOrResolved(input.path))
  let statIsDir: boolean
  try {
    statIsDir = statSync(abs).isDirectory()
  } catch {
    return { sources: [...sources], reason: 'missing' }
  }
  if ((input.kind === 'folder') !== statIsDir) return { sources: [...sources], reason: 'wrong-kind' }
  const key = pathKey(abs, caseInsensitive)

  for (const existing of sources) {
    const existingKey = pathKey(existing.path, caseInsensitive)
    if (existing.kind === input.kind && existingKey === key) {
      return { sources: [...sources], source: existing, reason: 'duplicate' }
    }
    if (existing.kind === 'folder' && isUnderPath(abs, existing.path, caseInsensitive)) {
      return { sources: [...sources], source: existing, reason: 'covered' }
    }
  }

  if (input.kind === 'folder') {
    const existingFoldersInside = sources.filter(
      (s) => s.kind === 'folder' && isUnderPath(s.path, abs, caseInsensitive),
    )
    if (existingFoldersInside.length > 0) {
      return { sources: [...sources], reason: 'overlap' }
    }
    const absorbed = sources.filter(
      (s) => s.kind === 'file' && isUnderPath(s.path, abs, caseInsensitive),
    )
    const kept = sources.filter((s) => !absorbed.includes(s))
    const source: KbSource = {
      id: input.id ?? randomUUID(),
      kind: 'folder',
      path: abs,
      ...(input.excludedFolders && input.excludedFolders.length > 0
        ? { excludedFolders: input.excludedFolders.map((p) => stripTrailing(realOrResolved(p))) }
        : {}),
      addedAt: input.addedAt ?? Date.now(),
    }
    return {
      sources: [...kept, source],
      source,
      reason: 'added',
      ...(absorbed.length > 0 ? { absorbed } : {}),
    }
  }

  const source: KbSource = {
    id: input.id ?? randomUUID(),
    kind: 'file',
    path: abs,
    addedAt: input.addedAt ?? Date.now(),
  }
  return { sources: [...sources, source], source, reason: 'added' }
}

export function removeKnowledgeSource(sources: readonly KbSource[], id: string): KbSource[] {
  return sources.filter((source) => source.id !== id)
}