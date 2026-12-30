import { ResponseTooLargeError, fetchWithSsrfGuard, readBodyCapped } from '@easyoffice/electron-utils'

/** Readable content from one public web page, bounded for the assistant. */
export interface WebFetchResult {
  ok: boolean
  url?: string
  status?: number
  contentType?: string
  kind?: 'text' | 'binary'
  mime?: string
  text?: string
  note?: string
  truncated?: boolean
  error?: string
}

export interface WebBinaryExtractorInput {
  bytes: Uint8Array
  mime: string
  url: string
  requirements: string
  maxChars: number
}

export interface WebBinaryExtractorResult {
  text?: string
  note?: string
  error?: string
}

export type WebBinaryExtractor = (
  input: WebBinaryExtractorInput,
) => Promise<WebBinaryExtractorResult>

export interface WebFetchOptions {
  fetchImpl?: typeof fetch
  extractBinary?: WebBinaryExtractor
  /** what the caller wants extracted from images or scanned documents */
  requirements?: string
}

export const WEB_FETCH_MAX_BYTES = 20 * 1024 * 1024
export const WEB_FETCH_DEFAULT_CHARS = 12_000
export const WEB_FETCH_MAX_CHARS = 20_000
export const WEB_FETCH_TIMEOUT_MS = 15_000

const ENTITY_MAP: Record<string, string> = {
  nbsp: ' ',
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  '#39': "'",
}

function decodeEntities(text: string): string {
  return text
    .replace(/&#x([0-9a-f]+);/gi, (match, hex: string) => {
      const code = Number.parseInt(hex, 16)
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match
    })
    .replace(/&#(\d+);/g, (match, dec: string) => {
      const code = Number.parseInt(dec, 10)
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match
    })
    .replace(/&([a-z]+|#39);/gi, (match, name: string) => ENTITY_MAP[name.toLowerCase()] ?? match)
}

/** Strip markup, scripts and navigation noise into readable paragraphs. */
export function htmlToReadableText(html: string): string {
  const withoutNoise = html
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript|svg|template|iframe|object|head)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<(?:br|\/p|\/div|\/section|\/article|\/li|\/tr|\/h[1-6]|\/blockquote|\/pre)[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
  return decodeEntities(withoutNoise)
    .replace(/[ \t\f\v]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

function charsetOf(contentType: string, bytes: Uint8Array): string {
  const header = /charset\s*=\s*["']?([\w.+-]+)/i.exec(contentType)?.[1]
  if (header) return header
  try {
    const head = new TextDecoder('latin1').decode(bytes.subarray(0, 4096))
    return /<meta[^>]+charset\s*=\s*"?([\w.+-]+)/i.exec(head)?.[1] ?? 'utf-8'
  } catch {
    return 'utf-8'
  }
}

function decodeBody(bytes: Uint8Array, contentType: string): string {
  const charset = charsetOf(contentType, bytes)
  try {
    return new TextDecoder(charset).decode(bytes)
  } catch {
    return new TextDecoder('utf-8').decode(bytes)
  }
}

function isReadableContentType(contentType: string): boolean {
  if (!contentType) return true
  return /^(text\/|application\/(json|xml|xhtml\+xml|rss\+xml|atom\+xml|ld\+json))/.test(contentType)
}

/** Magic numbers of binaries the text reader must not decode as UTF-8. */
function hasBinaryMagic(bytes: Uint8Array): boolean {
  const starts = (prefix: readonly number[], offset = 0): boolean => {
    if (bytes.length < offset + prefix.length) return false
    for (let i = 0; i < prefix.length; i++) if (bytes[offset + i] !== prefix[i]) return false
    return true
  }
  if (starts([0x89, 0x50, 0x4e, 0x47]) || starts([0xff, 0xd8, 0xff])) return true
  if (starts([0x47, 0x49, 0x46, 0x38]) || starts([0x42, 0x4d])) return true
  if (starts([0x52, 0x49, 0x46, 0x46]) && starts([0x57, 0x45, 0x42, 0x50], 8)) return true
  if (starts([0x50, 0x4b, 0x03, 0x04]) || starts([0xd0, 0xcf, 0x11, 0xe0])) return true
  if (starts([0x49, 0x44, 0x33]) || starts([0x4f, 0x67, 0x67, 0x53]) || starts([0x66, 0x4c, 0x61, 0x43])) return true
  if (starts([0x1a, 0x45, 0xdf, 0xa3])) return true
  if (bytes.length >= 8 && starts([0x66, 0x74, 0x79, 0x70], 4)) return true
  if (starts([0x52, 0x49, 0x46, 0x46]) && starts([0x57, 0x41, 0x56, 0x45], 8)) return true
  const limit = Math.min(bytes.length, 1024)
  for (let i = 0; i + 4 <= limit; i++) {
    if (bytes[i] === 0x25 && bytes[i + 1] === 0x50 && bytes[i + 2] === 0x44 && bytes[i + 3] === 0x46) {
      return true
    }
  }
  return false
}

export async function fetchWebPage(
  rawUrl: string,
  maxChars = WEB_FETCH_DEFAULT_CHARS,
  options: WebFetchOptions = {},
): Promise<WebFetchResult> {
  let parsed: URL
  try {
    parsed = new URL(rawUrl)
  } catch {
    return { ok: false, error: 'invalid URL' }
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, error: 'only http(s) URLs are supported' }
  }
  const capChars = Number.isFinite(maxChars)
    ? Math.min(WEB_FETCH_MAX_CHARS, Math.max(1_000, Math.floor(maxChars)))
    : WEB_FETCH_DEFAULT_CHARS
  let resp: Awaited<ReturnType<typeof fetchWithSsrfGuard>>
  try {
    resp = await fetchWithSsrfGuard(parsed.toString(), {
      signal: AbortSignal.timeout(WEB_FETCH_TIMEOUT_MS),
      headers: {
        Accept: 'text/html,application/xhtml+xml,application/json,text/plain;q=0.9,*/*;q=0.1',
        'User-Agent': 'Mozilla/5.0 (compatible; EasyOffice/0.3)',
      },
      ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
    })
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
  if (!resp) {
    return { ok: false, error: 'URL blocked (only public http/https addresses are allowed) or redirect failed' }
  }
  const contentType = (resp.headers.get('content-type') ?? '').toLowerCase().split(';')[0]!.trim()
  if (!resp.ok) {
    await resp.body?.cancel().catch(() => {})
    return { ok: false, url: resp.url, status: resp.status, contentType, error: `HTTP ${resp.status}` }
  }
  let bytes: Uint8Array
  try {
    bytes = await readBodyCapped(resp, WEB_FETCH_MAX_BYTES)
  } catch (error) {
    if (error instanceof ResponseTooLargeError) {
      return { ok: false, url: resp.url, status: resp.status, contentType, error: 'resource is larger than 20 MB' }
    }
    return { ok: false, url: resp.url, status: resp.status, contentType, error: error instanceof Error ? error.message : String(error) }
  }
  const finalUrl = resp.url || parsed.toString()
  const binary = !isReadableContentType(contentType) || hasBinaryMagic(bytes)
  if (binary) {
    if (!options.extractBinary) {
      return {
        ok: false,
        url: finalUrl,
        status: resp.status,
        contentType: contentType || 'application/octet-stream',
        kind: 'binary',
        error: 'binary content was fetched but no binary extractor is configured',
      }
    }
    const result = await options.extractBinary({
      bytes,
      mime: contentType || 'application/octet-stream',
      url: finalUrl,
      requirements: options.requirements ?? '',
      maxChars: capChars,
    })
    if (result.error) {
      return {
        ok: false,
        url: finalUrl,
        status: resp.status,
        contentType: contentType || 'application/octet-stream',
        kind: 'binary',
        error: result.error,
      }
    }
    const extracted = result.text ?? ''
    return {
      ok: true,
      url: finalUrl,
      status: resp.status,
      contentType: contentType || 'application/octet-stream',
      kind: 'binary',
      mime: contentType || 'application/octet-stream',
      text: extracted.slice(0, capChars),
      ...(extracted.length > capChars ? { truncated: true } : {}),
      ...(result.note ? { note: result.note } : {}),
    }
  }
  const raw = decodeBody(bytes, resp.headers.get('content-type') ?? '')
  const html = /html|xhtml/.test(contentType) || /^\s*(?:<!doctype html|<html)/i.test(raw)
  const text = html ? htmlToReadableText(raw) : raw.replace(/\r\n?/g, '\n').trim()
  return {
    ok: true,
    url: finalUrl,
    status: resp.status,
    contentType: contentType || 'text/plain',
    kind: 'text',
    mime: contentType || 'text/plain',
    text: text.slice(0, capChars),
    ...(text.length > capChars ? { truncated: true } : {}),
  }
}