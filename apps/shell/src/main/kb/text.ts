import { createHash } from 'node:crypto'

/** Text identity, chunking and lexical guards for the knowledge base. Pure Node. */

export function sha256Hex(value: string | Buffer): string {
  return createHash('sha256').update(value).digest('hex')
}

/**
 * Canonical stored form: BOM stripped, CRLF/CR folded to LF, trailing spaces
 * removed per line, leading/trailing blank lines trimmed. Offsets in chunks and
 * reads are UTF-16 code units into this canonical body.
 */
export function canonicalText(text: string): string {
  const normalized = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
  const lines = normalized.split('\n').map((line) => line.replace(/[ \t]+$/, ''))
  return lines.join('\n').replace(/^\n+|\n+$/g, '')
}

export interface ChunkResult {
  ord: number
  start: number
  end: number
  heading: string
  text: string
  textHash: string
}

export interface ChunkOptions {
  targetChars?: number
  maxChars?: number
  overlapChars?: number
}

export const KB_CHUNK_DEFAULTS = { targetChars: 800, maxChars: 1000, overlapChars: 120 } as const

interface HeadingMark {
  offset: number
  text: string
}

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff
}
function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff
}

function collectHeadings(text: string): HeadingMark[] {
  const marks: HeadingMark[] = []
  let offset = 0
  let sawNonEmpty = false
  for (const rawLine of text.split('\n')) {
    const line = rawLine.trim()
    if (line) {
      const md = /^#{1,6}\s+(.+?)(?:\s+#+)?\s*$/.exec(line)
      if (md) {
        marks.push({ offset, text: md[1]!.trim() })
      } else if (
        !sawNonEmpty &&
        line.length <= 40 &&
        !/[。.!?！？；;:：,，、]$/.test(line) &&
        text.includes('\n')
      ) {
        // a short title line at the very start of a parsed document (PDF/DOCX often has no #)
        marks.push({ offset, text: line })
      }
      sawNonEmpty = true
    }
    offset += rawLine.length + 1
  }
  return marks
}

function headingAt(marks: readonly HeadingMark[], position: number): string {
  let heading = ''
  for (const mark of marks) {
    if (mark.offset > position) break
    heading = mark.text
  }
  return heading
}

function findBreak(text: string, start: number, minEnd: number, targetEnd: number, hardEnd: number): number {
  const search = (from: number, to: number): { pos: number; kind: number } | null => {
    // kind: 1 paragraph break, 2 newline, 3 sentence end, 4 whitespace
    let best: { pos: number; kind: number } | null = null
    for (let i = to - 1; i >= from; i--) {
      const ch = text[i]!
      let kind = 0
      let boundary = i + 1
      if (ch === '\n') {
        if (i > 0 && text[i - 1] === '\n') {
          kind = 1
          boundary = i + 1
        } else {
          kind = 2
        }
      } else if ('。！？；.!?;'.includes(ch)) {
        kind = 3
        if (i + 1 < text.length && /\s/.test(text[i + 1]!)) boundary = i + 2
      } else if (/\s/.test(ch)) {
        kind = 4
      }
      if (kind > 0 && boundary > start && boundary <= hardEnd) {
        // a lower kind number beats a higher one only when scanning the second range;
        // within one window prefer the later boundary of the best kind.
        if (!best || kind < best.kind || (kind === best.kind && boundary > best.pos)) {
          best = { pos: boundary, kind }
        }
      }
    }
    return best
  }
  // Prefer a natural break at or before the target length; if the window has none,
  // accept a break anywhere up to the hard maximum.
  for (const [from, to] of [
    [minEnd, Math.min(targetEnd, hardEnd)],
    [Math.max(minEnd, Math.min(targetEnd, hardEnd)), hardEnd],
  ] as const) {
    if (to <= from) continue
    const found = search(from, to)
    if (found) return found.pos
  }
  return hardEnd
}

export function chunkText(text: string, options: ChunkOptions = {}): ChunkResult[] {
  if (!text) return []
  const targetChars = Math.max(80, Math.floor(options.targetChars ?? KB_CHUNK_DEFAULTS.targetChars))
  const maxChars = Math.max(targetChars, Math.floor(options.maxChars ?? KB_CHUNK_DEFAULTS.maxChars))
  const overlapChars = Math.max(0, Math.min(Math.floor(options.overlapChars ?? KB_CHUNK_DEFAULTS.overlapChars), maxChars - 1))
  const marks = collectHeadings(text)
  const out: ChunkResult[] = []
  let start = 0
  let ord = 0
  while (start < text.length) {
    let end: number
    if (text.length - start <= maxChars) {
      end = text.length
    } else {
      const minEnd = Math.min(text.length - 1, start + Math.max(overlapChars + 1, Math.floor(targetChars * 0.6)))
      const targetEnd = Math.min(text.length, start + targetChars)
      const hardEnd = Math.min(text.length, start + maxChars)
      end = findBreak(text, start, minEnd, targetEnd, hardEnd)
    }
    if (end <= start) end = Math.min(text.length, start + maxChars)
    // never split a surrogate pair
    if (end < text.length && isHighSurrogate(text.charCodeAt(end - 1)) && isLowSurrogate(text.charCodeAt(end))) {
      end -= 1
    }
    if (end <= start) end = Math.min(text.length, start + 1)
    const slice = text.slice(start, end)
    out.push({
      ord,
      start,
      end,
      heading: headingAt(marks, start),
      text: slice,
      textHash: sha256Hex(slice),
    })
    if (end >= text.length) break
    let nextStart = end - overlapChars
    if (nextStart <= start) nextStart = end
    if (nextStart < text.length && isLowSurrogate(text.charCodeAt(nextStart))) nextStart += 1
    if (nextStart >= text.length) break
    start = nextStart
    ord += 1
  }
  return out
}

/** Character-shingle Jaccard on whitespace-free NFKC lowercase text (same method as the M0 benchmark). */
export function lexSimilarity(a: string, b: string, shingleSize = 5): number {
  const make = (text: string): Set<string> => {
    const compact = text.normalize('NFKC').toLowerCase().replace(/\s+/g, '')
    const set = new Set<string>()
    if (compact.length < shingleSize) {
      if (compact) set.add(compact)
      return set
    }
    for (let i = 0; i + shingleSize <= compact.length; i++) set.add(compact.slice(i, i + shingleSize))
    return set
  }
  const left = make(a)
  const right = make(b)
  if (left.size === 0 || right.size === 0) return 0
  let intersection = 0
  for (const gram of left) if (right.has(gram)) intersection++
  const union = left.size + right.size - intersection
  return union > 0 ? intersection / union : 0
}

/** Column filters for chunk_fts (tokenize.ts's termExpr hardcodes file-index columns). */
export const KB_BI_COLUMNS = '{name folder heading body}'
export const KB_UNI_COLUMNS = '{name_u folder_u heading_u body_u}'