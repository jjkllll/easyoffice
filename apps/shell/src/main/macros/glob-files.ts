import { lstatSync, readdirSync, statSync } from 'node:fs'
import { basename, extname, isAbsolute, join, relative, sep } from 'node:path'
import type { MacroFileRef } from '../../../../../packages/macros/src'

/** Folder walks are user data: bound them so one macro cannot scan a whole disk. */
export const MAX_FILES = 500
export const MAX_DEPTH = 8
export const MAX_VISITED = 20_000
const SKIP_DIRS = new Set(['node_modules', '.git', '.svn'])

export interface ExpandOutcome {
  files: MacroFileRef[]
  truncated: boolean
}

/** Translate the small glob vocabulary macros use into a RegExp over posix paths. */
export function globToRegExp(pattern: string): RegExp {
  let source = '^'
  for (let index = 0; index < pattern.length; index += 1) {
    const ch = pattern[index]!
    if (ch === '*') {
      if (pattern[index + 1] === '*') {
        index += 1
        if (pattern[index + 1] === '/') {
          index += 1
          source += '(?:[^/]+/)*'
        } else {
          source += '.*'
        }
      } else {
        source += '[^/]*'
      }
      continue
    }
    if (ch === '?') {
      source += '[^/]'
      continue
    }
    if (ch === '{') {
      const close = pattern.indexOf('}', index)
      if (close > index) {
        const alternatives = pattern
          .slice(index + 1, close)
          .split(',')
          .map((part) => escapeRegExp(part))
        source += `(?:${alternatives.join('|')})`
        index = close
        continue
      }
    }
    source += escapeRegExp(ch)
  }
  return new RegExp(`${source}$`, 'i')
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * Every file under `dir` whose path relative to it matches `pattern`. Skips
 * hidden entries, symlinks and dependency directories, and stops at MAX_FILES
 * (truncated=true) so a JSON5 file cannot turn into a disk scan.
 */
export function expandFiles(dir: string, pattern: string, limit = MAX_FILES): ExpandOutcome {
  if (!isAbsolute(dir)) throw new Error('folder must be an absolute path')
  const stats = statSync(dir)
  if (!stats.isDirectory()) throw new Error('not a folder')
  const matcher = globToRegExp(pattern)
  const files: MacroFileRef[] = []
  let visited = 0
  let truncated = false

  const walk = (current: string, depth: number): void => {
    if (truncated) return
    if (depth > MAX_DEPTH) {
      truncated = true
      return
    }
    let entries: string[]
    try {
      entries = readdirSync(current)
    } catch {
      return
    }
    for (const name of entries.sort()) {
      if (files.length >= limit) {
        truncated = true
        return
      }
      if (name.startsWith('.') || SKIP_DIRS.has(name)) continue
      const full = join(current, name)
      let entryStats
      try {
        entryStats = lstatSync(full)
      } catch {
        continue
      }
      if (entryStats.isSymbolicLink()) continue
      visited += 1
      if (visited > MAX_VISITED) {
        truncated = true
        return
      }
      if (entryStats.isDirectory()) {
        walk(full, depth + 1)
        continue
      }
      const rel = relative(dir, full).split(sep).join('/')
      if (!matcher.test(rel)) continue
      files.push({
        path: full,
        name: basename(full),
        stem: basename(full, extname(full)),
        ext: extname(full).slice(1).toLowerCase(),
        sizeBytes: entryStats.size,
      })
    }
  }

  walk(dir, 0)
  files.sort((a, b) => a.path.localeCompare(b.path))
  return { files, truncated }
}
