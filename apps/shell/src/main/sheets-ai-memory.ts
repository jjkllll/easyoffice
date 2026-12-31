import { app, ipcMain, safeStorage } from 'electron'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

const PREFIXES = [
  'easyoffice.sheets.taskState.v1:',
  'easyoffice.sheets.taskMemory.v1:',
  'easyoffice.sheets.requestMetrics.v1:',
]
const MAX_KEYS = 300
const MAX_VALUE_CHARS = 64 * 1024
const MAX_STORE_CHARS = 1_500_000

interface StoredFile {
  version: 1
  scheme: 'safeStorage' | 'base64'
  data: string
}

let records: Map<string, string> | null = null
let registered = false

function storePath(): string {
  return join(app.getPath('userData'), 'sheets-ai-memory.bin')
}

function allowedKey(key: unknown): key is string {
  return typeof key === 'string' && PREFIXES.some((prefix) => key.startsWith(prefix))
}

function scopeOf(key: string): string | undefined {
  const prefix = PREFIXES.find((entry) => key.startsWith(entry))
  return prefix ? key.slice(prefix.length) : undefined
}

function prune(map: Map<string, string>, keepKey?: string): void {
  const keepScope = keepKey ? scopeOf(keepKey) : undefined
  while (map.size > MAX_KEYS || JSON.stringify([...map.entries()]).length > MAX_STORE_CHARS) {
    const oldest = map.keys().next().value as string | undefined
    if (oldest === undefined) break
    const scope = scopeOf(oldest)
    if (scope !== undefined && scope !== keepScope) {
      for (const key of [...map.keys()]) {
        if (scopeOf(key) === scope) map.delete(key)
      }
    } else if (oldest !== keepKey) {
      map.delete(oldest)
    } else {
      break
    }
  }
}

function loadRecords(): Map<string, string> {
  if (records) return records
  const map = new Map<string, string>()
  records = map
  try {
    const path = storePath()
    if (!existsSync(path)) return map
    const stored = JSON.parse(readFileSync(path, 'utf8')) as StoredFile
    if (stored?.version !== 1 || typeof stored.data !== 'string') return map
    const raw = stored.scheme === 'safeStorage'
      ? safeStorage.decryptString(Buffer.from(stored.data, 'base64'))
      : Buffer.from(stored.data, 'base64').toString('utf8')
    const parsed = JSON.parse(raw) as { entries?: unknown }
    if (!Array.isArray(parsed?.entries)) return map
    for (const entry of parsed.entries) {
      if (!Array.isArray(entry) || entry.length !== 2) continue
      const [key, value] = entry
      if (!allowedKey(key) || typeof value !== 'string' || value.length > MAX_VALUE_CHARS) continue
      map.set(key, value)
    }
  } catch {
    // A corrupt or unreadable store behaves like an empty store; it is optional.
    map.clear()
  }
  return map
}

function persistRecords(map: Map<string, string>, keepKey?: string): void {
  prune(map, keepKey)
  const payload = JSON.stringify({ entries: [...map.entries()] })
  let file: StoredFile
  if (safeStorage.isEncryptionAvailable()) {
    file = {
      version: 1,
      scheme: 'safeStorage',
      data: safeStorage.encryptString(payload).toString('base64'),
    }
  } else {
    file = { version: 1, scheme: 'base64', data: Buffer.from(payload, 'utf8').toString('base64') }
  }
  const path = storePath()
  mkdirSync(dirname(path), { recursive: true })
  const temp = path + '.tmp'
  writeFileSync(temp, JSON.stringify(file), { mode: 0o600 })
  renameSync(temp, path)
}

/** Register the Sheets-only encrypted local store used for task memory and metrics. */
export function registerSheetsAiMemoryIpc(): void {
  if (registered) return
  registered = true
  ipcMain.handle('sheets-memory:load', (): Record<string, string> => {
    return Object.fromEntries(loadRecords())
  })
  ipcMain.handle('sheets-memory:set', (_event, key: unknown, value: unknown): boolean => {
    if (!allowedKey(key) || typeof value !== 'string' || value.length > MAX_VALUE_CHARS) return false
    try {
      const map = loadRecords()
      map.delete(key)
      map.set(key, value)
      persistRecords(map, key)
      return true
    } catch {
      return false
    }
  })
  ipcMain.handle('sheets-memory:remove', (_event, key: unknown): boolean => {
    if (!allowedKey(key)) return false
    try {
      const map = loadRecords()
      if (!map.delete(key)) return true
      persistRecords(map)
      return true
    } catch {
      return false
    }
  })
}