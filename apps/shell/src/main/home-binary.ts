import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { extname, join } from 'node:path'
import { parseFileToText } from '@easyoffice/file-parse'
import type { AgentImage } from '@easyoffice/agent-core'

/** Content returned by home-web for binary HTTP responses. */
export interface FetchedBinaryInput {
  bytes: Uint8Array
  mime: string
  url: string
  requirements: string
  maxChars: number
}

export interface FetchedBinaryResult {
  text?: string
  note?: string
  error?: string
}

export type AnalyzeMediaFn = (
  media: readonly AgentImage[],
  requirements: string,
) => Promise<{ ok: boolean; text?: string; error?: string }>

export interface FetchedBinaryOptions {
  analyzeMedia?: AnalyzeMediaFn
}

interface NativeImageLike {
  isEmpty(): boolean
  getSize(): { width: number; height: number }
  toPNG(): Buffer
  toJPEG(quality: number): Buffer
  resize(options: { width?: number; height?: number }): NativeImageLike
}

const DOC_EXTS = new Set(['doc', 'docx', 'ppt', 'pptx', 'xlsx', 'xlsm'])
const TEXT_EXTS = new Set(['txt', 'md', 'markdown', 'csv', 'tsv', 'json', 'xml', 'html', 'htm', 'log', 'py'])
const MEDIA_MIME_BY_EXT: Record<string, string> = {
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  m4a: 'audio/mp4',
  aac: 'audio/aac',
  ogg: 'audio/ogg',
  oga: 'audio/ogg',
  opus: 'audio/ogg',
  flac: 'audio/flac',
  weba: 'audio/webm',
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  webm: 'video/webm',
  mov: 'video/quicktime',
  mkv: 'video/x-matroska',
  avi: 'video/x-msvideo',
  mpg: 'video/mpeg',
  mpeg: 'video/mpeg',
  '3gp': 'video/3gpp',
}
const MIME_EXTENSION: Record<string, string> = {
  'application/pdf': 'pdf',
  'application/msword': 'doc',
  'application/vnd.ms-powerpoint': 'ppt',
  'application/vnd.ms-excel': 'xls',
  'application/vnd.ms-excel.sheet.macroenabled.12': 'xlsm',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'pptx',
}

const DEFAULT_IMAGE_REQUIREMENTS =
  'Extract all visible text, numbers, tables, chart labels and values, and describe the image content accurately. Preserve structure where present. Say plainly what is unreadable or absent. Reply in the language used in the image.'
const DEFAULT_AUDIO_REQUIREMENTS =
  'Transcribe the speech in this audio as accurately as possible in its original language, then summarize the key points, speakers and notable sounds when relevant. Say plainly when parts are unclear or absent.'
const DEFAULT_VIDEO_REQUIREMENTS =
  'Describe this video in detail: transcribe spoken content, read visible text and screens, note key actions, people/objects and scene changes with approximate timestamps where possible. Say plainly when something is unclear or absent.'

function mimeBase(mime: string): string {
  return (mime || '').toLowerCase().split(';')[0]!.trim()
}

function extFromUrl(url: string): string {
  try {
    const name = new URL(url).pathname.split('/').pop() ?? ''
    const ext = extname(name).slice(1).toLowerCase()
    return /^[a-z0-9]{2,6}$/.test(ext) ? ext : ''
  } catch {
    return ''
  }
}

function startsWithBytes(bytes: Uint8Array, prefix: readonly number[], offset = 0): boolean {
  if (bytes.length < offset + prefix.length) return false
  for (let i = 0; i < prefix.length; i++) if (bytes[offset + i] !== prefix[i]) return false
  return true
}

function isPdfBytes(bytes: Uint8Array): boolean {
  const limit = Math.min(bytes.length, 1024)
  for (let i = 0; i + 4 <= limit; i++) {
    if (bytes[i] === 0x25 && bytes[i + 1] === 0x50 && bytes[i + 2] === 0x44 && bytes[i + 3] === 0x46) return true
  }
  return false
}

export function sniffImageMime(bytes: Uint8Array): string | undefined {
  if (startsWithBytes(bytes, [0x89, 0x50, 0x4e, 0x47])) return 'image/png'
  if (startsWithBytes(bytes, [0xff, 0xd8, 0xff])) return 'image/jpeg'
  if (startsWithBytes(bytes, [0x47, 0x49, 0x46, 0x38])) return 'image/gif'
  if (startsWithBytes(bytes, [0x52, 0x49, 0x46, 0x46]) && bytes.length >= 12 && startsWithBytes(bytes, [0x57, 0x45, 0x42, 0x50], 8)) return 'image/webp'
  if (startsWithBytes(bytes, [0x42, 0x4d])) return 'image/bmp'
  return undefined
}

function isZipBytes(bytes: Uint8Array): boolean {
  return startsWithBytes(bytes, [0x50, 0x4b, 0x03, 0x04])
}

function isOleBytes(bytes: Uint8Array): boolean {
  return startsWithBytes(bytes, [0xd0, 0xcf, 0x11, 0xe0])
}

async function withTempFile<T>(suffix: string, bytes: Uint8Array, fn: (path: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), 'easyoffice-webfetch-'))
  try {
    const path = join(dir, `content${suffix}`)
    await writeFile(path, bytes)
    return await fn(path)
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined)
  }
}

async function parseByExtension(
  ext: string,
  bytes: Uint8Array,
  maxChars: number,
): Promise<{ text?: string; error?: string }> {
  return withTempFile(`.${ext}`, bytes, async (path) => {
    try {
      const parsed = await parseFileToText(path, { maxChars: maxChars + 1 })
      if (parsed.kind === 'text' && parsed.ok && typeof parsed.text === 'string') {
        return { text: parsed.text.slice(0, maxChars) }
      }
      if (parsed.kind === 'image') {
        return { error: 'this image cannot be parsed as text' }
      }
      return { error: parsed.error ?? `unsupported file type .${ext}` }
    } catch (error) {
      return { error: error instanceof Error ? error.message : String(error) }
    }
  })
}

async function extractPdf(bytes: Uint8Array, maxChars: number): Promise<FetchedBinaryResult> {
  const parsed = await parseByExtension('pdf', bytes, maxChars)
  if (parsed.text && parsed.text.replace(/\s+/g, '').length >= 8) {
    return { text: parsed.text, note: 'PDF text extracted locally' }
  }
  // A scan has no text layer: the local PDF -> DOCX pipeline runs platform OCR
  // (Windows/Mac) and returns the recognized text in the rebuilt document.
  try {
    const { convertPdfBytesToDocxLocal } = await import('./pdf2docx-local')
    const converted = await convertPdfBytesToDocxLocal(bytes)
    const ocr = await parseByExtension('docx', converted.docx, maxChars)
    if (ocr.text && ocr.text.replace(/\s+/g, '').length > 0) {
      const warnings = converted.warnings.length ? ` Warnings: ${converted.warnings.join('; ')}` : ''
      return {
        text: ocr.text,
        note: `Scanned PDF processed with local OCR (${converted.pages} pages).${warnings}`,
      }
    }
    return {
      error: converted.scannedDocument
        ? 'this PDF appears to be a scan and local OCR recovered no text'
        : (parsed.error ?? 'no text could be extracted from this PDF'),
    }
  } catch (error) {
    return {
      error: `PDF text extraction failed${parsed.error ? ` (${parsed.error})` : ''}: ${error instanceof Error ? error.message : String(error)}`,
    }
  }
}

function fitImage(image: NativeImageLike, width: number, height: number, maxDim: number): NativeImageLike {
  if (width <= maxDim && height <= maxDim) return image
  const scale = maxDim / Math.max(width, height)
  return image.resize({
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  })
}

function sniffMediaMime(bytes: Uint8Array): string | undefined {
  if (startsWithBytes(bytes, [0x52, 0x49, 0x46, 0x46]) && bytes.length >= 12) {
    if (startsWithBytes(bytes, [0x57, 0x41, 0x56, 0x45], 8)) return 'audio/wav'
  }
  if (startsWithBytes(bytes, [0x4f, 0x67, 0x67, 0x53])) return 'audio/ogg'
  if (startsWithBytes(bytes, [0x66, 0x4c, 0x61, 0x43])) return 'audio/flac'
  if (startsWithBytes(bytes, [0x49, 0x44, 0x33])) return 'audio/mpeg'
  if (startsWithBytes(bytes, [0xff, 0xfb]) || startsWithBytes(bytes, [0xff, 0xf3]) || startsWithBytes(bytes, [0xff, 0xf2])) return 'audio/mpeg'
  if (bytes.length >= 8 && startsWithBytes(bytes, [0x66, 0x74, 0x79, 0x70], 4)) {
    const brand = bytes.length >= 12 ? String.fromCharCode(bytes[8]!, bytes[9]!, bytes[10]!, bytes[11]!) : ''
    if (brand === 'M4A ' || brand === 'M4B ') return 'audio/mp4'
    if (brand === 'qt  ') return 'video/quicktime'
    return 'video/mp4'
  }
  if (startsWithBytes(bytes, [0x1a, 0x45, 0xdf, 0xa3])) return 'video/webm'
  return undefined
}

function mediaMimeFor(mime: string, ext: string, bytes: Uint8Array): string {
  if (mime.startsWith('audio/') || mime.startsWith('video/')) return mime
  const generic = !mime || mime === 'application/octet-stream' || mime === 'binary/octet-stream' || mime === 'application/x-download' || mime === 'application/ogg'
  if (generic && MEDIA_MIME_BY_EXT[ext]) return MEDIA_MIME_BY_EXT[ext]!
  if (!generic) return ''
  return sniffMediaMime(bytes) ?? ''
}

async function extractMedia(
  input: FetchedBinaryInput,
  mime: string,
  analyzeMedia: AnalyzeMediaFn | undefined,
): Promise<FetchedBinaryResult> {
  const kind = mime.startsWith('video/') ? 'video' : 'audio'
  if (!analyzeMedia) {
    return { error: `${kind} content was fetched but no multimodal analyzer is configured` }
  }
  const label = kind === 'video' ? 'Video' : 'Audio'
  const base64 = Buffer.from(input.bytes.buffer, input.bytes.byteOffset, input.bytes.byteLength).toString('base64')
  const requirements =
    input.requirements || (kind === 'video' ? DEFAULT_VIDEO_REQUIREMENTS : DEFAULT_AUDIO_REQUIREMENTS)
  try {
    const result = await analyzeMedia([{ mime, base64 }], requirements)
    if (!result.ok || !result.text?.trim()) {
      return { error: `${kind} analysis failed: ${result.error ?? 'the model returned no content'}` }
    }
    const header = `${label}: ${mime}, ${Math.round(input.bytes.byteLength / 1024)} KB`
    const body = result.text.trim().slice(0, 16_000)
    return {
      text: `${header}\n\n${label} analysis:\n${body}`.slice(0, Math.max(input.maxChars, 8_000)),
      note: `${kind} analyzed with the configured multimodal model`,
    }
  } catch (error) {
    return { error: `${kind} analysis failed: ${error instanceof Error ? error.message : String(error)}` }
  }
}

async function extractImage(
  input: FetchedBinaryInput,
  mimeHint: string,
  analyzeMedia: AnalyzeMediaFn | undefined,
): Promise<FetchedBinaryResult> {
  const { bytes, requirements, maxChars } = input
  const cleanMime = mimeHint && mimeHint !== 'application/octet-stream' ? mimeHint : sniffImageMime(bytes) ?? mimeHint
  if (cleanMime === 'image/svg+xml') {
    const raw = new TextDecoder('utf-8').decode(bytes).replace(/^\uFEFF/, '')
    const plain = raw
      .replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
    return { text: (plain || raw).slice(0, maxChars), note: 'SVG text extracted' }
  }
  const nativeImage = (await import('electron')).nativeImage as unknown as {
    createFromBuffer(buffer: Buffer): NativeImageLike
  }
  const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let image: NativeImageLike
  try {
    image = nativeImage.createFromBuffer(buffer)
  } catch {
    image = null as unknown as NativeImageLike
  }
  let width = 0
  let height = 0
  if (image && !image.isEmpty()) {
    const size = image.getSize()
    width = size.width
    height = size.height
  }
  const notes: string[] = []
  let ocr = ''
  if (image && !image.isEmpty()) {
    try {
      const { ensureOcrEngine } = await import('./pdf2docx-local')
      const engine = ensureOcrEngine()
      if (engine) {
        const png = fitImage(image, width, height, 3200).toPNG()
        const recognized = engine(new Uint8Array(png), { widthPt: width, heightPt: height })
        if (recognized?.lines) {
          ocr = recognized.lines
            .filter((line) => line.text.trim().length > 0 && line.confidence >= 0.35)
            .map((line) => line.text.trim())
            .join('\n')
            .trim()
            .slice(0, 12_000)
        }
      }
    } catch (error) {
      notes.push(`local OCR failed: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  let vision = ''
  let visionError = ''
  if (analyzeMedia) {
    let payload: AgentImage | null = null
    if (image && !image.isEmpty()) {
      const jpeg = fitImage(image, width, height, 2048).toJPEG(85)
      payload = { mime: 'image/jpeg', base64: jpeg.toString('base64') }
    } else if (bytes.byteLength <= 8 * 1024 * 1024 && cleanMime.startsWith('image/')) {
      payload = { mime: cleanMime, base64: buffer.toString('base64') }
    }
    if (payload) {
      try {
        const result = await analyzeMedia([payload], requirements || DEFAULT_IMAGE_REQUIREMENTS)
        if (result.ok && result.text?.trim()) vision = result.text.trim().slice(0, 12_000)
        else visionError = result.error ?? 'image analysis returned no text'
      } catch (error) {
        visionError = error instanceof Error ? error.message : String(error)
      }
    } else if (image && !image.isEmpty()) {
      visionError = 'image could not be encoded for the vision model'
    }
  }
  if (!ocr && !vision) {
    const reason = visionError || notes.join('; ') || 'no readable text or visual content could be extracted'
    return { error: `image fetched but could not be read: ${reason}` }
  }
  const parts: string[] = []
  if (width > 0 && height > 0) {
    parts.push(`Image: ${width}x${height}px (${cleanMime || 'image'}, ${Math.round(bytes.byteLength / 1024)} KB)`)
  }
  if (ocr) parts.push(`Local OCR:\n${ocr}`)
  if (vision) parts.push(`Visual analysis:\n${vision}`)
  if (visionError && ocr) parts.push(`(Visual analysis unavailable: ${visionError})`)
  if (notes.length && ocr) parts.push(`(OCR notes: ${notes.join('; ')})`)
  return {
    text: parts.join('\n\n').slice(0, Math.max(maxChars, 4_000)),
    note: vision ? 'image OCR + configured multimodal model analysis' : 'image OCR (local)',
  }
}

/**
 * Turn a fetched binary response into readable text for the assistant using
 * local extractors first (PDF, Office/text formats, platform OCR) and the
 * configured vision model as the image fallback/stronger reader.
 */
export async function extractFetchedBinary(
  input: FetchedBinaryInput,
  options: FetchedBinaryOptions = {},
): Promise<FetchedBinaryResult> {
  const mime = mimeBase(input.mime)
  const ext = extFromUrl(input.url)
  const { bytes, maxChars } = input
  try {
    if (mime === 'application/pdf' || ext === 'pdf' || isPdfBytes(bytes)) {
      return await extractPdf(bytes, maxChars)
    }
    const mediaMime = mediaMimeFor(mime, ext, bytes)
    if (mediaMime) {
      return await extractMedia(input, mediaMime, options.analyzeMedia)
    }
    if (mime === 'image/svg+xml' || ext === 'svg') {
      return await extractImage(input, 'image/svg+xml', options.analyzeMedia)
    }
    if (
      mime.startsWith('image/') ||
      ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'avif'].includes(ext) ||
      sniffImageMime(bytes) !== undefined
    ) {
      return await extractImage(input, mime, options.analyzeMedia)
    }
    let docExt = DOC_EXTS.has(ext) ? ext : (MIME_EXTENSION[mime] ?? '')
    if (!docExt && isOleBytes(bytes)) docExt = 'doc'
    if (!docExt && isZipBytes(bytes) && ['zip'].includes(ext)) docExt = ''
    if (docExt) {
      if (docExt === 'pdf') return await extractPdf(bytes, maxChars)
      if (docExt === 'xls') {
        return { error: 'legacy .xls binary is not text-readable here; ask for .xlsx or convert it locally' }
      }
      const parsed = await parseByExtension(docExt, bytes, maxChars)
      if (parsed.text) {
        return { text: parsed.text, note: `document (.${docExt}) text extracted locally` }
      }
      if (docExt === 'doc' && isOleBytes(bytes)) {
        const asPpt = await parseByExtension('ppt', bytes, maxChars)
        if (asPpt.text) return { text: asPpt.text, note: 'document (.ppt) text extracted locally' }
      }
      return {
        error: parsed.error ?? `could not extract text from .${docExt} document`,
      }
    }
    if (TEXT_EXTS.has(ext) || mime.startsWith('text/')) {
      if (TEXT_EXTS.has(ext)) {
        const parsed = await parseByExtension(ext === 'markdown' ? 'md' : ext, bytes, maxChars)
        if (parsed.text !== undefined) return { text: parsed.text, note: `text file (.${ext}) extracted locally` }
        return { error: parsed.error ?? 'text extraction failed' }
      }
      return {
        text: new TextDecoder('utf-8').decode(bytes).slice(0, maxChars),
        note: 'text response decoded locally',
      }
    }
    return {
      error: `binary content (${mime || ext || 'unknown'}) is not a readable PDF, image, Office document or text format`,
    }
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) }
  }
}