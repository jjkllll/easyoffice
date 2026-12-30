/**
 * Local PDF → Word conversion for the shell's pdf tabs (pdf2docx P4).
 * Loads the shared PDFium wasm with the same lazy-singleton pattern as
 * apps/pdf/src/main/text-edit.ts and runs the pure @easyoffice/pdf2docx
 * pipeline in the main process. Imported by relative path (like the other
 * sibling app modules) so the bundled shell main carries the package inline.
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { convertPdfToDocx, convertPdfToXlsx, PdfLoadError } from '../../../../packages/pdf2docx/src'
import type { ConvertResult, ConvertXlsxResult, OcrEngine, PdfiumModule } from '../../../../packages/pdf2docx/src'
import { buildImagePdfBytes } from '../../../../packages/pdf2docx/src/image-pdf'
import { createUnderlayOcrEngine, type NativeImageLike } from './image-underlay'
import {
  createVisionOcrEngine,
  createWindowsOcrEngine,
} from '../../../../packages/pdf2docx/src/ocr-vision'
import { pdfiumWasmPath } from '../../../pdf/src/main/wasm-path'

export type { ConvertResult, PageResult } from '../../../../packages/pdf2docx/src'
export { PdfLoadError } from '../../../../packages/pdf2docx/src'

/**
 * Local OCR engine for scanned pages (platform system OCR; see
 * packages/pdf2docx/src/ocr.ts) — macOS Vision on darwin, Windows.Media.Ocr
 * on win32. Optional by design: when the helper binary is absent (Linux, or
 * a build without it) the engine resolves null and scanned pages keep the
 * full-page-image fallback.
 *
 * Packaged: Resources/ocr/<helper> (electron-builder extraResources).
 * Dev: the compiled helper in the repo (packages/pdf2docx/ocr-helper/).
 */
let ocrEngine: OcrEngine | null | undefined
export function ensureOcrEngine(): OcrEngine | null {
  if (ocrEngine !== undefined) return ocrEngine
  const here = dirname(fileURLToPath(import.meta.url))
  const helper = process.platform === 'darwin' ? 'vision-ocr' : 'win-ocr.exe'
  const create = process.platform === 'darwin' ? createVisionOcrEngine : createWindowsOcrEngine
  const candidates = [
    ...(process.resourcesPath ? [join(process.resourcesPath, 'ocr', helper)] : []),
    join(here, '../../../../packages/pdf2docx/ocr-helper', helper),
  ]
  ocrEngine = null
  for (const path of candidates) {
    const engine = create(path)
    if (engine) {
      ocrEngine = engine
      break
    }
  }
  return ocrEngine
}

let pdfiumPromise: Promise<PdfiumModule> | null = null

/** Load the wasm bytes ourselves: the bundled main process must not rely on
 *  the package's own file resolution (see apps/pdf text-edit.ts). Exported so
 *  the pptx exporter (pdf2pptx-local.ts) shares the same wasm singleton. */
export function ensurePdfium(): Promise<PdfiumModule> {
  pdfiumPromise ??= (async () => {
    const { init } = (await import('@embedpdf/pdfium')) as unknown as {
      init(overrides: object): Promise<object>
    }
    const raw = readFileSync(pdfiumWasmPath())
    // exact slice: Buffer.buffer may be a shared pool larger than the file
    const wasmBinary = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength)
    // thisProgram: emscripten's synthetic environ writes process.argv[1] via
    // ASCII-asserting stringToAscii; a document path with CJK characters handed
    // to the packaged app by a Windows file association aborts init (same fix
    // as apps/pdf/src/main/text-edit.ts loadPdfium)
    const wrapped = (await init({ wasmBinary, thisProgram: 'easyoffice-pdf' })) as {
      pdfium?: unknown
    }
    const m = (wrapped.pdfium ?? wrapped) as PdfiumModule & { _PDFiumExt_Init(): void }
    m._PDFiumExt_Init()
    return m
  })()
  return pdfiumPromise
}

/** Convert a PDF file on disk to docx bytes, fully locally. */
export async function convertPdfFileToDocxLocal(
  pdfPath: string,
  onProgress?: (page: number, total: number) => void,
  password?: string,
): Promise<ConvertResult> {
  const pdfium = await ensurePdfium()
  const bytes = readFileSync(pdfPath)
  const pdf = new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const ocr = ensureOcrEngine()
  return convertPdfToDocx(pdf, {
    pdfium,
    ...(ocr ? { ocr } : {}),
    ...(onProgress !== undefined ? { onProgress } : {}),
    ...(password !== undefined ? { password } : {}),
  })
}

/** Convert in-memory PDF bytes to DOCX locally (platform OCR included). */
export async function convertPdfBytesToDocxLocal(pdfBytes: Uint8Array): Promise<ConvertResult> {
  const pdfium = await ensurePdfium()
  const ocr = ensureOcrEngine()
  return convertPdfToDocx(pdfBytes, {
    pdfium,
    ...(ocr ? { ocr } : {}),
  })
}

/**
 * Convert one image file (scan/screenshot) to DOCX, fully locally: wrap it in a
 * single-page PDF and run the same PDF pipeline, so scanned-page OCR, layout
 * analysis and DOCX rebuild are shared with PDF → Word. Throws when the image
 * cannot be decoded.
 */
export async function convertImageFileToDocxLocal(imagePath: string): Promise<ConvertResult> {
  const { nativeImage } = await import('electron')
  const image = nativeImage.createFromPath(imagePath)
  if (image.isEmpty()) throw new Error('unsupported or unreadable image file')
  const { width, height } = image.getSize()
  if (width < 1 || height < 1) throw new Error('the image has no pixels')
  const jpeg = image.toJPEG(92)
  const pdfBytes = buildImagePdfBytes(
    new Uint8Array(jpeg.buffer, jpeg.byteOffset, jpeg.byteLength),
    width,
    height,
  )
  const pdfium = await ensurePdfium()
  const baseOcr = ensureOcrEngine()
  // keep photos/charts/signatures at their page positions behind the OCR text
  const ocr = baseOcr
    ? createUnderlayOcrEngine(baseOcr, nativeImage as unknown as NativeImageLike)
    : null
  return convertPdfToDocx(pdfBytes, {
    pdfium,
    ...(ocr ? { ocr } : {}),
  })
}

/**
 * Convert one image file (scan/screenshot) to XLSX, fully locally: wrap it in a
 * single-page PDF and run the same OCR + layout + table pipeline used by
 * PDF → Excel. Text/tables recovered by OCR become editable cells.
 */
export async function convertImageFileToXlsxLocal(imagePath: string): Promise<ConvertXlsxResult> {
  const { nativeImage } = await import('electron')
  const image = nativeImage.createFromPath(imagePath)
  if (image.isEmpty()) throw new Error('unsupported or unreadable image file')
  const { width, height } = image.getSize()
  if (width < 1 || height < 1) throw new Error('the image has no pixels')
  const jpeg = image.toJPEG(92)
  const pdfBytes = buildImagePdfBytes(
    new Uint8Array(jpeg.buffer, jpeg.byteOffset, jpeg.byteLength),
    width,
    height,
  )
  const pdfium = await ensurePdfium()
  const ocr = ensureOcrEngine()
  return convertPdfToXlsx(pdfBytes, {
    pdfium,
    ...(ocr ? { ocr } : {}),
  })
}
/**
 * Password retry loop around a conversion attempt (P23). Runs `convert`
 * without a password first; on PdfLoadError('password-required') asks
 * `promptPassword` (retry=true once a submitted password was rejected) and
 * re-runs until it succeeds, a different error is thrown, or the prompt
 * returns null (user cancelled) → resolves null. Pure state machine, exported
 * separately from the UI so tests can drive it with fakes or the real
 * converter.
 */
export async function convertWithPasswordRetry<T>(
  convert: (password: string | undefined) => Promise<T>,
  promptPassword: (retry: boolean) => Promise<string | null>,
): Promise<T | null> {
  let password: string | undefined
  for (;;) {
    try {
      return await convert(password)
    } catch (err) {
      if (!(err instanceof PdfLoadError) || err.code !== 'password-required') throw err
      const entered = await promptPassword(password !== undefined)
      if (entered === null) return null
      password = entered
    }
  }
}

/**
 * Local conversion with an interactive password prompt: like
 * convertPdfFileToDocxLocal but encrypted PDFs ask the user for the password
 * (looping on wrong entries) instead of failing. Resolves null when the user
 * cancels the prompt.
 */
export function convertPdfFileToDocxLocalWithPrompt(
  pdfPath: string,
  promptPassword: (retry: boolean) => Promise<string | null>,
  onProgress?: (page: number, total: number) => void,
): Promise<ConvertResult | null> {
  return convertWithPasswordRetry(
    (password) => convertPdfFileToDocxLocal(pdfPath, onProgress, password),
    promptPassword,
  )
}
