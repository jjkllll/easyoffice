import { describe, expect, it } from 'vitest'
import type { WorkbookFile } from '../src/shared/desktop-api'
import { sheetsMemoryScope, shouldMigrateSheetsMemory } from '../src/renderer/ai/memory-scope'

function file(overrides: Partial<WorkbookFile> = {}): WorkbookFile {
  return {
    sessionId: '11111111-1111-1111-1111-111111111111',
    name: 'book.xlsx',
    ...overrides,
  } as unknown as WorkbookFile
}

describe('Sheets task-memory scope', () => {
  it('uses the saved path for a regular workbook and the CSV path for a CSV session', () => {
    expect(sheetsMemoryScope(file({ path: 'C:/work/book.xlsx' }), 'session:fallback')).toBe(
      'file:C:/work/book.xlsx',
    )
    expect(sheetsMemoryScope(file({ path: 'C:/tmp/temp.xlsx', csvPath: 'C:/work/table.csv' }), 'session:fallback')).toBe(
      'file:C:/work/table.csv',
    )
  })

  it('keeps an unsaved-new workbook stable by its temp path and a save-as-pending file by session', () => {
    expect(sheetsMemoryScope(file({ path: 'C:/tmp/temp.xlsx', unsavedNew: true }), 'session:fallback')).toBe(
      'unsaved:C:/tmp/temp.xlsx',
    )
    expect(sheetsMemoryScope(file({ unsavedNew: true }), 'session:fallback')).toBe(
      'session:11111111-1111-1111-1111-111111111111',
    )
    expect(sheetsMemoryScope(file({ path: 'C:/legacy.xls', needsSaveAs: true }), 'session:fallback')).toBe(
      'session:11111111-1111-1111-1111-111111111111',
    )
    expect(sheetsMemoryScope(null, 'session:fallback')).toBe('session:fallback')
  })

  it('migrates only when an unsaved session becomes a saved file path', () => {
    expect(shouldMigrateSheetsMemory('session:a', 'file:C:/work/a.xlsx')).toBe(true)
    expect(shouldMigrateSheetsMemory('unsaved:C:/tmp/temp.xlsx', 'file:C:/work/a.xlsx')).toBe(true)
    expect(shouldMigrateSheetsMemory('session:a', 'unsaved:C:/tmp/temp.xlsx')).toBe(false)
    expect(shouldMigrateSheetsMemory('unsaved:C:/tmp/a.xlsx', 'unsaved:C:/tmp/b.xlsx')).toBe(false)
    expect(shouldMigrateSheetsMemory('session:a', 'session:b')).toBe(false)
    expect(shouldMigrateSheetsMemory('file:C:/a.xlsx', 'file:C:/b.xlsx')).toBe(false)
    expect(shouldMigrateSheetsMemory('file:C:/a.xlsx', 'session:b')).toBe(false)
    expect(shouldMigrateSheetsMemory('session:a', 'session:a')).toBe(false)
  })
})
