import type { WorkbookFile } from '../../shared/desktop-api'

/** Stable local task-memory scope: real saved path, else the transient session. */
export function sheetsMemoryScope(file: WorkbookFile | null, fallback: string): string {
  if (!file) return fallback
  const csv = file.csvPath?.trim()
  const path = file.path?.trim()
  if (csv) return 'file:' + csv
  // A new workbook's backing temp path stays stable across quiet auto-saves
  // (which swap the sidecar session), so scope it by that path, not sessionId.
  if (file.unsavedNew) return path ? 'unsaved:' + path : 'session:' + file.sessionId
  if (path && !file.needsSaveAs) return 'file:' + path
  return 'session:' + file.sessionId
}

/**
 * Only the first save (an unsaved session becoming a real file path) moves
 * records. Switching between two unsaved workbooks or two saved files keeps
 * their memories separate.
 */
export function shouldMigrateSheetsMemory(previous: string, next: string): boolean {
  return (
    previous !== next &&
    next.startsWith('file:') &&
    (previous.startsWith('session:') || previous.startsWith('unsaved:'))
  )
}
