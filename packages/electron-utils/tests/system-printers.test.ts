import { describe, expect, it } from 'vitest'
import { listSystemPrinterNames, mergePrinterNames } from '../src/system-printers'

describe('system printer fallback', () => {
  it('merges OS names without duplicating Chromium printers case-insensitively', () => {
    expect(
      mergePrinterNames(
        [
          { name: 'Microsoft Print to PDF', displayName: 'PDF' },
          { name: 'Shared', displayName: '' },
        ],
        ['microsoft print to pdf', 'New LAN Printer', 'shared'],
      ),
    ).toEqual([
      { name: 'Microsoft Print to PDF', displayName: 'PDF' },
      { name: 'Shared', displayName: 'Shared' },
      { name: 'New LAN Printer', displayName: 'New LAN Printer' },
    ])
  })

  it('asks Windows for installed queues and degrades to empty on other platforms', async () => {
    const names = await listSystemPrinterNames()
    expect(Array.isArray(names)).toBe(true)
    if (process.platform === 'win32') {
      expect(names.every((name) => name.trim().length > 0)).toBe(true)
    } else {
      expect(names).toEqual([])
    }
  })
})
