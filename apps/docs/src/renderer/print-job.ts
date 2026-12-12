/**
 * Printing without the dialog: the same job the print dialog runs — page
 * selection on the pagination preview, printer zoom, the document's own paper —
 * so "print it, two copies, double sided" finishes in one sentence.
 *
 * The dialog stays the place a *person* chooses a printer; this path only runs
 * the choice it was given, and reports that there was no printer instead of
 * quietly printing nothing.
 */
import type { PrintDuplex, PrintPaper, PrinterInfo } from '../shared/ipc'
import { clearPrintZoom, setPrintZoom } from './print-zoom'
import { parsePrintRange } from './print-range'

const previewSheets = (): HTMLElement[] => [
  ...document.querySelectorAll<HTMLElement>('.pagination-preview .pv-page'),
]

/** The document's own paper in twips, read off the first preview sheet. */
export function paperOfPreview(): PrintPaper | undefined {
  const page = previewSheets()[0]
  if (!page) return undefined
  const width = page.offsetWidth
  const height = page.offsetHeight
  if (!(width > 0) || !(height > 0)) return undefined
  return { widthTwips: Math.round(width * 15), heightTwips: Math.round(height * 15) }
}

/** Wait until the pagination preview has sliced its sheets (the dialog polls too). */
export async function waitForPreviewSheets(timeoutMs = 8000): Promise<HTMLElement[]> {
  const started = Date.now()
  let last = -1
  while (Date.now() - started < timeoutMs) {
    const sheets = previewSheets()
    if (sheets.length > 0 && sheets.length === last) return sheets
    last = sheets.length
    await new Promise((resolve) => setTimeout(resolve, 150))
  }
  return previewSheets()
}

export type PrintOutcome =
  | { status: 'printed' }
  | { status: 'cancelled' }
  /** no printer installed / none matched: the caller must let the person choose */
  | { status: 'no-printer' }
  | { status: 'error'; error: string }

export interface PrintJobRequest {
  /** 'all' | '1-3' | [2,3,7] (1-based page numbers); default all */
  pages?: 'all' | string | number[]
  copies?: number
  duplex?: PrintDuplex
  /** exact printer name; omitted = the system default printer */
  printer?: string
  /** hand over to the OS print dialog instead of spooling silently */
  systemDialog?: boolean
  collate?: boolean
}

/** Resolve the requested printer against what the machine actually has. */
export function resolvePrinter(
  printers: readonly PrinterInfo[],
  requested?: string,
): { deviceName: string } | null {
  if (printers.length === 0) return null
  if (!requested) return { deviceName: '' } // Electron: '' = OS default
  const wanted = requested.trim().toLowerCase()
  const hit =
    printers.find((p) => p.name.toLowerCase() === wanted) ??
    printers.find((p) => p.displayName.toLowerCase() === wanted) ??
    printers.find((p) => p.name.toLowerCase().includes(wanted) || p.displayName.toLowerCase().includes(wanted))
  return hit ? { deviceName: hit.name } : null
}

/**
 * 1-based page numbers from the request. `null` = print everything (no range
 * given); `'invalid'` = the range does not fit the document, which must be
 * reported rather than silently printing every page.
 */
export function resolvePages(
  pages: PrintJobRequest['pages'],
  pageCount: number,
): number[] | null | 'invalid' {
  if (pages === undefined || pages === 'all') return null
  if (Array.isArray(pages)) {
    const kept = pages.filter((n) => Number.isInteger(n) && n >= 1 && n <= pageCount)
    return kept.length > 0 ? kept : 'invalid'
  }
  // parsePrintRange yields 0-based sheet indexes and refuses out-of-range parts
  const parsed = parsePrintRange(pages, pageCount)
  return parsed && parsed.length > 0 ? parsed.map((n) => n + 1) : 'invalid'
}

/**
 * Run one print job against the mounted pagination preview. `sheets` is what
 * `waitForPreviewSheets` returned; unselected sheets get `pv-print-skip`, which
 * only the print stylesheet honours (the on-screen preview keeps its layout).
 */
export async function runPrintJob(
  request: PrintJobRequest,
  sheets: HTMLElement[],
): Promise<PrintOutcome> {
  const desktop = window.desktop as typeof window.desktop | undefined
  if (!desktop) return { status: 'error', error: '打印接口不可用' }
  if (sheets.length === 0) return { status: 'error', error: '文档还没有分页，无法打印' }
  let printer: { deviceName: string } | null = { deviceName: '' }
  if (!request.systemDialog) {
    const printers = await desktop.listPrinters().catch(() => [] as PrinterInfo[])
    printer = resolvePrinter(printers, request.printer)
    // the person has to choose: no printer, or the named one is not installed
    if (!printer) return { status: 'no-printer' }
  }
  const selected = resolvePages(request.pages, sheets.length)
  if (selected === 'invalid') {
    return { status: 'error', error: `页码范围无效：文档只有 ${sheets.length} 页` }
  }
  const wanted = selected ? new Set(selected.map((n) => n - 1)) : null
  sheets.forEach((sheet, index) => sheet.classList.toggle('pv-print-skip', wanted ? !wanted.has(index) : false))
  const scale = setPrintZoom('printer')
  try {
    const result = await desktop.print(
      scale,
      request.systemDialog
        ? { deviceName: null }
        : {
            deviceName: printer.deviceName || null,
            copies: Math.max(1, Math.min(99, Number(request.copies ?? 1))),
            collate: request.collate ?? true,
            duplex: request.duplex ?? 'simplex',
          },
      paperOfPreview(),
    )
    if (result.ok) return { status: 'printed' }
    // not ok without an error = the system dialog was cancelled by the person
    return result.error ? { status: 'error', error: result.error } : { status: 'cancelled' }
  } finally {
    clearPrintZoom()
    sheets.forEach((sheet) => sheet.classList.remove('pv-print-skip'))
  }
}
