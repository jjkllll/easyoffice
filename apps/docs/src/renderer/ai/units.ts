/**
 * Natural-language measurements for the agent: people say "2 字符", "2 厘米",
 * "段前 6 磅", not twips. Everything here converts to the unit the document
 * ops take, and returns null when the text is not a measurement (so the caller
 * can reject it instead of silently writing garbage).
 */
import { parseTwips } from './lengths'

/** a default character width: 小四 (12pt) — the body size this app opens with */
export const DEFAULT_CHAR_PT = 12

/** one line of default text at single spacing, in points */
export const DEFAULT_LINE_PT = DEFAULT_CHAR_PT * 1.2

const COUNTED = /^\s*(-?\d+(?:\.\d+)?)\s*(字|字符|char|chars|characters?)\s*$/i
const LINES = /^\s*(-?\d+(?:\.\d+)?)\s*(行|lin(?:e|es))\s*$/i

/**
 * A measurement in twips:
 *   number            -> twips (the document's own unit, kept for compatibility)
 *   "2cm" / "15mm" / "1in" / "12pt" / "24px" -> that length
 *   "2字符" / "2char"  -> 2 character widths at `charPt`
 *   "1.5行" / "0.5line" -> 1.5 line heights at `charPt`
 */
export function resolveTwips(
  value: unknown,
  options: { charPt?: number } = {},
): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? Math.round(value) : null
  if (typeof value !== 'string') return null
  const text = value.trim()
  if (!text) return null
  const charPt = options.charPt ?? DEFAULT_CHAR_PT
  const counted = COUNTED.exec(text)
  if (counted) return Math.round(Number(counted[1]) * charPt * 20)
  const lines = LINES.exec(text)
  if (lines) return Math.round(Number(lines[1]) * DEFAULT_LINE_PT * 20)
  const twips = parseTwips(text)
  return twips === undefined ? null : twips
}

/**
 * A font size in points: a number, a CJK size name (小三, 小四…), or "15pt"/
 * "15磅". The size-name table is the one the ribbon's size box uses.
 */
export function resolveFontPt(value: unknown, parseName: (text: string) => number | null): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value !== 'string') return null
  const text = value.trim()
  if (!text) return null
  return parseName(text)
}
