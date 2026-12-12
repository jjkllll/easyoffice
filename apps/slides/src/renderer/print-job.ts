/**
 * Printing a deck without the dialog: the same pipeline the Print dialog runs
 * (offscreen render of the slides at print quality → the main process lays them
 * out → spool), with the settings taken from a sentence instead of the dialog.
 *
 * The dialog still owns the preview and a person's choices; this is the same job
 * for one caller that has no dialog.
 */
import type { RenderSlide } from '@easyoffice/pptx-render'
import type { PrintDuplex, PrintJobOptions } from '../shared/ipc'
import { defaultPrintOrientation, type PrintLayout, type PrintOrientation } from '../shared/print-html'
import { renderSlidesToPngBase64 } from './export-render'
import { outlineOf } from './outline'
import { notesMathOf } from './notes-math'

export interface PrintDeckRequest {
  /** 0-based slide indexes to print, in order; empty prints the whole deck */
  slides: number[]
  layout?: PrintLayout
  orientation?: PrintOrientation
  /** border around full-page slides / handout thumbnails */
  frame?: boolean
  numbered?: boolean
  copies?: number
  duplex?: PrintDuplex
  /** exact printer name; omitted = the system default */
  printer?: string
  systemDialog?: boolean
}

export type PrintDeckOutcome =
  | { status: 'printed'; pages: number }
  | { status: 'no-printer' }
  | { status: 'cancelled' }
  | { status: 'error'; error: string }

export function resolvePrinterName(
  printers: readonly { name: string; displayName: string }[],
  requested?: string,
): { deviceName: string } | null {
  if (printers.length === 0) return null
  if (!requested) return { deviceName: '' }
  const wanted = requested.trim().toLowerCase()
  const hit =
    printers.find((p) => p.name.toLowerCase() === wanted) ??
    printers.find((p) => p.displayName.toLowerCase() === wanted) ??
    printers.find(
      (p) => p.name.toLowerCase().includes(wanted) || p.displayName.toLowerCase().includes(wanted),
    )
  return hit ? { deviceName: hit.name } : null
}

/**
 * Render and print the requested slides. Returns what happened — the caller
 * must not report a printout that did not reach a printer.
 */
export async function printDeck(
  deck: RenderSlide[],
  images: Map<string, HTMLImageElement>,
  request: PrintDeckRequest,
): Promise<PrintDeckOutcome> {
  if (deck.length === 0) return { status: 'error', error: '演示文稿为空' }
  const indexes = (request.slides.length > 0 ? request.slides : deck.map((_s, i) => i)).filter(
    (i) => i >= 0 && i < deck.length,
  )
  if (indexes.length === 0) return { status: 'error', error: '没有可打印的幻灯片' }
  let device: { deviceName: string } | null = { deviceName: '' }
  if (!request.systemDialog) {
    const printers = await window.slidesApi.listPrinters().catch(() => [])
    device = resolvePrinterName(printers, request.printer)
    // no printer, or the named one is not installed: a person has to choose
    if (!device) return { status: 'no-printer' }
  }
  const layout: PrintLayout = request.layout ?? 'full'
  try {
    // one offscreen render of the whole deck: the per-slide pictures the print uses
    const rendered = await renderSlidesToPngBase64(deck, images)
    const first = deck[indexes[0]!]
    if (!first) return { status: 'error', error: '幻灯片未就绪' }
    const needsNotes = layout === 'notes'
    const needsHandoutTexts = layout === 'outline' || layout.startsWith('handout')
    const [notes, notesEquations, frames, notesTexts, handoutTexts] = await Promise.all([
      needsNotes ? Promise.all(deck.map((_s, i) => window.slidesApi.getNotes(i))) : Promise.resolve([]),
      needsNotes
        ? Promise.all(deck.map((_s, i) => window.slidesApi.getNotesEquations(i)))
        : Promise.resolve([]),
      needsNotes ? window.slidesApi.notesPageFrames() : Promise.resolve(null),
      needsNotes
        ? window.slidesApi.notesPageTexts(deck.map((_s, i) => i))
        : Promise.resolve(null),
      needsHandoutTexts ? window.slidesApi.handoutPageTexts(deck.length) : Promise.resolve(null),
    ])
    // the Outline layout lists every slide's own title and text, one slide each
    const outline =
      layout === 'outline'
        ? deck.map((deckSlide, i) => ({ number: i + 1, ...outlineOf(deckSlide) }))
        : null
    const job: PrintJobOptions | undefined = device
      ? {
          deviceName: device.deviceName,
          copies: Math.max(1, Math.min(99, Number(request.copies ?? 1))),
          collate: true,
          duplex: request.duplex ?? 'simplex',
        }
      : undefined
    const result = await window.slidesApi.printSlides({
      pngsBase64: indexes.map((i) => rendered[i]!),
      widthPx: first.widthPx,
      heightPx: first.heightPx,
      layout,
      ...(needsNotes
        ? {
            notes: indexes.map((i) => notes[i] ?? ''),
            notesMaths: indexes.map((i) => notesMathOf(notesEquations[i] ?? [])),
            notesFrames: frames?.fromMaster ? frames.frames : null,
            notesTexts: indexes.map((i) => notesTexts?.[i] ?? []),
          }
        : {}),
      orientation: request.orientation ?? defaultPrintOrientation(layout),
      ...(needsHandoutTexts ? { handoutTexts: handoutTexts ?? null } : {}),
      ...(request.frame ? { frame: true } : {}),
      ...(request.numbered ? { numbers: indexes.map((i) => i + 1) } : {}),
      ...(outline ? { outline } : {}),
      ...(job ? { job } : {}),
    })
    if (result.ok) return { status: 'printed', pages: indexes.length }
    // not ok without an error = the person cancelled in the system dialog
    return result.error ? { status: 'error', error: result.error } : { status: 'cancelled' }
  } catch (error) {
    return { status: 'error', error: error instanceof Error ? error.message : String(error) }
  }
}
