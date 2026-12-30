import { readFile, stat } from 'node:fs/promises'
import { extname } from 'node:path'
import { parseFileToText } from '@easyoffice/file-parse'

/** larger files are indexed by name and folder only */
export const MAX_EXTRACT_BYTES = 64 * 1024 * 1024
/** body text kept for snippets and indexed; longer files are cut */
export const MAX_BODY_CHARS = 1_000_000

export type Extracted =
  | { kind: 'text'; text: string; truncated?: boolean }
  | { kind: 'name-only' }
  | { kind: 'error'; error: string }

const MARKUP_EXTS = new Set(['html', 'htm'])

function stripMarkup(html: string): string {
  return html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
}

export async function extractText(path: string): Promise<Extracted> {
  try {
    const st = await stat(path)
    if (st.size > MAX_EXTRACT_BYTES) return { kind: 'name-only' }
    const ext = extname(path).slice(1).toLowerCase()
    if (MARKUP_EXTS.has(ext)) {
      const raw = await readFile(path, 'utf-8')
      const stripped = stripMarkup(raw)
      return {
        kind: 'text',
        text: stripped.slice(0, MAX_BODY_CHARS),
        ...(stripped.length > MAX_BODY_CHARS ? { truncated: true } : {}),
      }
    }
    const parsed = await parseFileToText(path, { maxChars: MAX_BODY_CHARS + 1 })
    if (parsed.kind === 'unsupported') return { kind: 'name-only' }
    if (!parsed.ok || parsed.kind !== 'text')
      return { kind: 'error', error: parsed.error ?? 'parse failed' }
    const text = parsed.text ?? ''
    return {
      kind: 'text',
      text: text.slice(0, MAX_BODY_CHARS),
      ...(text.length > MAX_BODY_CHARS ? { truncated: true } : {}),
    }
  } catch (e) {
    return { kind: 'error', error: e instanceof Error ? e.message : String(e) }
  }
}
