import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, extname, join } from 'node:path'
import { extract as pdfExtract } from '../../../../packages/pdf2docx/src'
import { headlessModuleFor, setHiddenExportPath } from '@easyoffice/electron-utils'
import { ensurePdfium } from './pdf2docx-local'

export interface DocumentPageImage {
  page: number
  mime: string
  base64: string
}

export interface RenderDocumentPagesResult {
  ok: boolean
  name?: string
  totalPages?: number
  pages?: DocumentPageImage[]
  error?: string
}

export interface RenderDocumentPagesDeps {
  exportPdf: (module: 'docs' | 'sheets' | 'slides', input: string, outPath: string) => Promise<void>
}

const MAX_PAGES = 6
const DEFAULT_PAGES = 4
const MAX_PDF_BYTES = 100 * 1024 * 1024
const PDF_EXTS = new Set(['pdf'])
const OFFICE_EXTS = new Set(['doc', 'docx', 'xlsx', 'xlsm', 'ppt', 'pptx'])

/** Parse a 1-based page selection like "1-3,5" into ordered unique page numbers. */
export function parsePageSelection(
  spec: unknown,
  totalPages: number,
  maxPages: number = DEFAULT_PAGES,
): number[] {
  const cap = Math.max(1, Math.min(MAX_PAGES, Math.floor(maxPages) || DEFAULT_PAGES))
  const total = Math.max(0, Math.floor(totalPages))
  if (total === 0) return []
  const raw = typeof spec === 'string' ? spec.trim() : ''
  if (!raw) {
    const count = Math.min(cap, total)
    return Array.from({ length: count }, (_, index) => index + 1)
  }
  const pages: number[] = []
  const seen = new Set<number>()
  for (const part of raw.split(',')) {
    const piece = part.trim()
    if (!piece) continue
    const range = /^(\d+)\s*-\s*(\d+)$/.exec(piece)
    if (range) {
      const from = Number(range[1])
      const to = Number(range[2])
      if (!Number.isFinite(from) || !Number.isFinite(to) || from < 1 || to < from) {
        throw new Error(`invalid page range: ${piece}`)
      }
      for (let page = from; page <= Math.min(to, total); page++) {
        if (pages.length >= cap) break
        if (!seen.has(page)) { seen.add(page); pages.push(page) }
      }
      continue
    }
    const single = Number(piece)
    if (!Number.isFinite(single) || single < 1 || single > total) {
      throw new Error(`invalid page number: ${piece} (document has ${total} page${total === 1 ? '' : 's'})`)
    }
    if (!seen.has(single)) { seen.add(single); pages.push(single) }
    if (pages.length >= cap) break
  }
  if (pages.length === 0) throw new Error('no pages selected')
  return pages
}

/** Render selected pages of a local PDF or Office document to JPEG images. */
export async function renderDocumentPages(
  input: { path: string; pages?: unknown; maxPages?: unknown },
  deps: RenderDocumentPagesDeps,
): Promise<RenderDocumentPagesResult> {
  const filePath = input.path
  const name = basename(filePath)
  const ext = extname(filePath).slice(1).toLowerCase()
  if (!PDF_EXTS.has(ext) && !OFFICE_EXTS.has(ext)) {
    return { ok: false, error: `unsupported document type: .${ext || 'unknown'}` }
  }
  const maxPages = typeof input.maxPages === 'number' ? input.maxPages : DEFAULT_PAGES
  const workDir = await mkdtemp(join(tmpdir(), 'easyoffice-doc-visual-'))
  let pdfPath = filePath
  try {
    let pdfBytes: Uint8Array
    if (PDF_EXTS.has(ext)) {
      const bytes = await readFile(filePath)
      if (bytes.byteLength > MAX_PDF_BYTES) {
        return { ok: false, name, error: 'document is larger than 100 MB' }
      }
      pdfBytes = new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    } else {
      const module = headlessModuleFor(`object.${ext}`)
      if (module !== 'docs' && module !== 'sheets' && module !== 'slides') {
        return { ok: false, name, error: `no renderer is available for .${ext}` }
      }
      const staged = join(workDir, `input.${ext}`)
      pdfPath = join(workDir, 'output.pdf')
      const bytes = await readFile(filePath)
      await writeFile(staged, bytes)
      setHiddenExportPath(staged, true)
      setHiddenExportPath(pdfPath, true)
      await deps.exportPdf(module, staged, pdfPath)
      const pdf = await readFile(pdfPath)
      pdfBytes = new Uint8Array(pdf.buffer, pdf.byteOffset, pdf.byteLength)
    }
    const pdfium = await ensurePdfium()
    const { nativeImage } = await import('electron')
    const pageSelection = pdfExtract.withPdfDocument(pdfium, pdfBytes, (doc) => {
      const total = pdfium._FPDF_GetPageCount(doc)
      const selected = parsePageSelection(input.pages, total, maxPages)
      const images: DocumentPageImage[] = []
      for (const pageNumber of selected) {
        const page = pdfium._FPDF_LoadPage(doc, pageNumber - 1)
        if (!page) continue
        try {
          const drawn = pdfExtract.renderPagePng(pdfium, page, 1.35)
          if (!drawn) continue
          const image = nativeImage.createFromBuffer(Buffer.from(drawn.data))
          if (image.isEmpty()) continue
          const size = image.getSize()
          const maxDim = Math.max(size.width, size.height)
          const scaled = maxDim > 1600 ? image.resize({ width: Math.round(size.width * 1600 / maxDim), height: Math.round(size.height * 1600 / maxDim) }) : image
          const jpeg = scaled.toJPEG(82)
          images.push({ page: pageNumber, mime: 'image/jpeg', base64: jpeg.toString('base64') })
        } finally {
          pdfium._FPDF_ClosePage(page)
        }
      }
      return { total, images }
    })
    if (!pageSelection || pageSelection.images.length === 0) {
      return { ok: false, name, error: 'no pages could be rendered' }
    }
    return {
      ok: true,
      name,
      totalPages: pageSelection.total,
      pages: pageSelection.images,
    }
  } catch (error) {
    return { ok: false, name, error: error instanceof Error ? error.message : String(error) }
  } finally {
    if (pdfPath !== filePath) {
      setHiddenExportPath(pdfPath, false)
      const staged = join(workDir, `input.${ext}`)
      setHiddenExportPath(staged, false)
    }
    await rm(workDir, { recursive: true, force: true }).catch(() => undefined)
  }
}