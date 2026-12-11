// json5's ESM build exposes a default object only; the CJS named exports the
// typings describe are absent from that bundle, so import the value itself.
import JSON5 from 'json5'
import type { MacroDoc, MacroIssue, ParsedMacro } from './types'

/** A macro file is text a person edits: bound it so a runaway file cannot hang the UI. */
export const MACRO_MAX_BYTES = 64 * 1024

export interface ParseFailure {
  ok: false
  error: string
  /** 1-based, when the parser reports one */
  line?: number
  column?: number
}

export interface ParseSuccess {
  ok: true
  parsed: ParsedMacro
}

export type MacroParseOutcome = ParseSuccess | ParseFailure

/**
 * Parse one macro file. The body is JSON5 (comments and trailing commas are
 * part of the editing experience); the result carries the comment-line count so
 * the save path can notice a model edit that dropped the user's annotations.
 */
export function parseMacro(text: string, file = '<macro>'): MacroParseOutcome {
  if (text.length > MACRO_MAX_BYTES) {
    return { ok: false, error: `${file}: larger than ${MACRO_MAX_BYTES} bytes` }
  }
  let value: unknown
  try {
    value = JSON5.parse(text)
  } catch (error) {
    const e = error as { message?: string; lineNumber?: number; columnNumber?: number }
    return {
      ok: false,
      error: `${file}: ${e.message ?? 'invalid JSON5'}`,
      ...(e.lineNumber !== undefined ? { line: e.lineNumber } : {}),
      ...(e.columnNumber !== undefined ? { column: e.columnNumber } : {}),
    }
  }
  if (!isRecord(value)) return { ok: false, error: `${file}: a macro must be an object` }
  const issues: MacroIssue[] = []
  return {
    ok: true,
    parsed: {
      macro: value as unknown as MacroDoc,
      raw: text,
      commentLines: countCommentLines(text),
      issues,
    },
  }
}

/**
 * Count comment-only lines. The scanner walks the text once and skips string
 * literals, so "//" inside a string does not look like a comment; this is a
 * heuristic for a warning, never a correctness gate.
 */
export function countCommentLines(text: string): number {
  let count = 0
  let inBlock = false
  for (const line of text.split('\n')) {
    let index = 0
    let hasCode = false
    let hasComment = false
    let quote = ''
    while (index < line.length) {
      const ch = line[index]!
      const next = line[index + 1]
      if (inBlock) {
        if (ch === '*' && next === '/') {
          inBlock = false
          index += 2
          continue
        }
        index += 1
        continue
      }
      if (quote) {
        if (ch === '\\') {
          index += 2
          continue
        }
        if (ch === quote) quote = ''
        index += 1
        continue
      }
      if (ch === '"' || ch === "'") {
        quote = ch
        hasCode = true
        index += 1
        continue
      }
      if (ch === '/' && next === '/') {
        hasComment = true
        break
      }
      if (ch === '/' && next === '*') {
        hasComment = true
        inBlock = true
        index += 2
        continue
      }
      if (!/\s|[,]/.test(ch)) hasCode = true
      index += 1
    }
    if (hasComment && !hasCode) count += 1
  }
  return count
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
