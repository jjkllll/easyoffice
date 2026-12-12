import { describe, expect, it, vi } from 'vitest'
import { resolvePages, resolvePrinter, type PrintJobRequest } from '../src/renderer/print-job'
import type { PrinterInfo } from '../src/shared/ipc'

/**
 * The headless print behind print_document: choosing the printer and the page
 * range is where a one-sentence "打印第 1-3 页，双面两份" succeeds or silently
 * prints the wrong thing. No printer must come back as no-printer so the person
 * gets the choice dialog instead of a silent no-op.
 */
const printers: PrinterInfo[] = [
  { name: 'Microsoft Print to PDF', displayName: 'Microsoft Print to PDF' },
  { name: 'Brother HL-L2350DW series', displayName: 'Brother HL-L2350DW' },
]

describe('printer selection', () => {
  it('uses the OS default when none is named', () => {
    expect(resolvePrinter(printers)).toEqual({ deviceName: '' })
  })

  it('matches a full name, a display name, or a fragment', () => {
    expect(resolvePrinter(printers, 'Brother HL-L2350DW series')).toEqual({
      deviceName: 'Brother HL-L2350DW series',
    })
    expect(resolvePrinter(printers, 'brother hl-l2350dw')).toEqual({
      deviceName: 'Brother HL-L2350DW series',
    })
    expect(resolvePrinter(printers, 'PDF')?.deviceName).toBe('Microsoft Print to PDF')
  })

  it('reports no printer when the machine has none, or the named one is missing', () => {
    expect(resolvePrinter([], 'anything')).toBeNull()
    expect(resolvePrinter(printers, 'HP LaserJet 不存在')).toBeNull()
  })
})

describe('page ranges', () => {
  it('all means everything, which is the print stylesheet default', () => {
    expect(resolvePages('all', 5)).toBeNull()
    expect(resolvePages(undefined, 5)).toBeNull()
  })

  it('parses a range into 1-based page numbers', () => {
    expect(resolvePages('1-3', 5)).toEqual([1, 2, 3])
    expect(resolvePages('2,4', 5)).toEqual([2, 4])
  })

  it('reports a range that does not fit instead of printing every page', () => {
    expect(resolvePages('4-9', 5)).toBe('invalid')
    expect(resolvePages('第几页?', 5)).toBe('invalid')
    expect(resolvePages([9], 5)).toBe('invalid')
  })

  it('drops the pages that do exist from a mixed list', () => {
    expect(resolvePages([1, 9], 5)).toEqual([1])
  })
})
