import { app, webContents } from 'electron'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  appendFileSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  watch,
  writeFileSync,
  type FSWatcher,
} from 'node:fs'
import { basename, join } from 'node:path'
import {
  BUILTIN_MACROS,
  createCatalog,
  parseMacro,
  validateMacro,
  MACRO_CHANNELS,
  type MacroDoc,
  type MacroHistoryResult,
  type MacroListEntry,
  type MacroListError,
  type MacroListResult,
  type MacroSaveResult,
} from '../../../../../packages/macros/src'

/**
 * The user's macro folder: `<userData>/macros/<app>/<id>.json5`.
 *
 * The store never interprets a macro it has not validated structurally; the
 * host app still proves ops/selectors against its live editor before running.
 * Files are data only — this module never imports or evaluates them.
 */

const HISTORY_KEEP = 5
const MAX_MACROS = 500

export function macrosRoot(): string {
  return join(app.getPath('userData'), 'macros')
}

/** Structural validation: shape and safety only; capability ids are checked by the host. */
function validateStructural(macro: MacroDoc): MacroListError['message'] | null {
  const issues = validateMacro(macro, {
    app: macro.app,
    catalog: createCatalog([]),
    skipCapabilities: true,
  })
  return issues.length > 0
    ? issues.map((issue) => `${issue.at}: ${issue.message}`).join('; ')
    : null
}

function listFiles(dir: string, depth = 0): string[] {
  const out: string[] = []
  let entries: string[]
  try {
    entries = readdirSync(dir)
  } catch {
    return out
  }
  for (const name of entries) {
    if (name.startsWith('.')) continue
    const full = join(dir, name)
    let stats
    try {
      stats = statSync(full)
    } catch {
      continue
    }
    if (stats.isDirectory()) {
      // one level of app folders; a deeper tree is not ours to scan
      if (depth === 0) out.push(...listFiles(full, depth + 1))
      continue
    }
    if (name.toLowerCase().endsWith('.json5') || name.toLowerCase().endsWith('.json'))
      out.push(full)
  }
  return out
}

export function listMacros(): MacroListResult {
  const errors: MacroListError[] = []
  const byId = new Map<string, MacroListEntry>()
  const hidden = new Set(readHiddenBuiltins())
  for (const template of BUILTIN_MACROS) {
    const parsed = parseMacro(template.text, template.file)
    const macro = parsed.ok ? parsed.parsed.macro : placeholderMacro(template.file)
    if (hidden.has(macro.id)) continue
    byId.set(macro.id, { macro, builtin: true, text: template.text })
  }
  for (const file of listFiles(macrosRoot())) {
    const name = basename(file)
    let text: string
    try {
      text = readFileSync(file, 'utf8')
    } catch (error) {
      errors.push({ file: name, message: error instanceof Error ? error.message : String(error) })
      continue
    }
    const parsed = parseMacro(text, name)
    if (!parsed.ok) {
      errors.push({ file: name, message: parsed.error })
      continue
    }
    const invalid = validateStructural(parsed.parsed.macro)
    if (invalid) {
      errors.push({ file: name, message: invalid })
      continue
    }
    const existing = byId.get(parsed.parsed.macro.id)
    if (existing && !existing.builtin) {
      errors.push({ file: name, message: `duplicate macro id "${parsed.parsed.macro.id}"` })
      continue
    }
    // a user file with a builtin's id shadows the shipped template: editing a
    // template and saving is how a person forks it
    byId.set(parsed.parsed.macro.id, {
      macro: parsed.parsed.macro,
      builtin: false,
      file,
      text,
    })
    if (byId.size > MAX_MACROS) break
  }
  return { macros: [...byId.values()], errors }
}

/** Previous versions of one macro, newest first (at most HISTORY_KEEP). */
export function listHistory(id: string): MacroHistoryResult {
  if (typeof id !== 'string' || !/^[a-z0-9]+(?:[.-][a-z0-9]+)*$/.test(id)) {
    return { ok: false, versions: [], error: 'invalid macro id' }
  }
  const dir = join(macrosRoot(), '.history', id)
  let names: string[]
  try {
    names = readdirSync(dir)
  } catch {
    return { ok: true, versions: [] }
  }
  const versions: MacroHistoryResult['versions'] = []
  for (const name of names
    .filter((entry) => entry.endsWith('.json5'))
    .sort()
    .reverse()
    .slice(0, HISTORY_KEEP)) {
    try {
      versions.push({
        savedAt: name.replace(/\.json5$/, ''),
        text: readFileSync(join(dir, name), 'utf8'),
      })
    } catch {
      // an unreadable archive is just one missing version
    }
  }
  return { ok: true, versions }
}

function placeholderMacro(file: string): MacroDoc {
  return {
    id: `broken.${basename(file)}`,
    app: 'docs',
    name: file,
    version: 1,
    scope: 'document',
    steps: [],
  }
}

/** Save one macro from its raw text; the id decides the file name, never the other way round. */
export function saveMacro(text: string): MacroSaveResult {
  if (typeof text !== 'string' || text.length === 0) return { ok: false, error: 'empty macro' }
  const parsed = parseMacro(text)
  if (!parsed.ok) return { ok: false, error: parsed.error }
  const macro = parsed.parsed.macro
  const issues = validateMacro(macro, {
    app: macro.app,
    catalog: createCatalog([]),
    skipCapabilities: true,
    allowCrossApp: true,
  })
  if (issues.length > 0) return { ok: false, issues }

  const dir = join(macrosRoot(), macro.app)
  mkdirSync(dir, { recursive: true })
  const file = join(dir, `${macro.id}.json5`)
  try {
    if (existsSync(file)) archiveExisting(macro.id, file)
    writeAtomic(file, text)
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
  broadcastChanged()
  return { ok: true, id: macro.id }
}

/** Delete a user macro by id; a builtin template is not deletable (copy it first). */
export function deleteMacro(id: string): { ok: boolean; error?: string } {
  if (typeof id !== 'string' || !/^[a-z0-9]+(?:[.-][a-z0-9]+)*$/.test(id)) {
    return { ok: false, error: 'invalid macro id' }
  }
  const file = listFiles(macrosRoot()).find((path) => {
    const parsed = parseMacro(safeRead(path))
    return parsed.ok && parsed.parsed.macro.id === id
  })
  if (!file) {
    const builtin = BUILTIN_MACROS.find((template) => {
      const parsed = parseMacro(template.text, template.file)
      return parsed.ok && parsed.parsed.macro.id === id
    })
    if (!builtin) return { ok: false, error: 'macro not found' }
    // a shipped template has no file to delete: remember that the user removed it
    writeHiddenBuiltins([...readHiddenBuiltins(), id])
    return { ok: true }
  }
  try {
    rmSync(file, { force: true })
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
  broadcastChanged()
  return { ok: true }
}

function safeRead(path: string): string {
  try {
    return readFileSync(path, 'utf8')
  } catch {
    return ''
  }
}

function archiveExisting(id: string, file: string): void {
  const historyDir = join(macrosRoot(), '.history', id)
  mkdirSync(historyDir, { recursive: true })
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  copyFileSync(file, join(historyDir, `${stamp}.json5`))
  const history = readdirSync(historyDir)
    .filter((name) => name.endsWith('.json5'))
    .sort()
  for (const stale of history.slice(0, Math.max(0, history.length - HISTORY_KEEP))) {
    rmSync(join(historyDir, stale), { force: true })
  }
}

function writeAtomic(file: string, text: string): void {
  const temp = `${file}.${process.pid}.tmp`
  writeFileSync(temp, text, { encoding: 'utf8', flag: 'w' })
  renameSync(temp, file)
}

export function broadcastChanged(): void {
  for (const wc of webContents.getAllWebContents()) {
    if (!wc.isDestroyed()) wc.send(MACRO_CHANNELS.changed)
  }
}

/** Watch the macro folder so a saved/edited file appears in the bars without a reload. */
export function watchMacros(): () => void {
  let watcher: FSWatcher | null = null
  let timer: ReturnType<typeof setTimeout> | null = null
  try {
    mkdirSync(macrosRoot(), { recursive: true })
    watcher = watch(macrosRoot(), { recursive: true }, () => {
      if (timer) clearTimeout(timer)
      timer = setTimeout(() => broadcastChanged(), 200)
    })
  } catch {
    // an unwatchable folder only loses hot reload; the explicit save path still broadcasts
  }
  return () => {
    if (timer) clearTimeout(timer)
    watcher?.close()
  }
}
/** Run logs live beside the macros; one ndjson file per day, pruned after 30 days. */
const LOG_KEEP_DAYS = 30
const MAX_LOG_LINE_BYTES = 64 * 1024

export function appendRunLog(raw: unknown): void {
  const entry = cleanLogEntry(raw)
  if (!entry) return
  const dir = join(macrosRoot(), 'logs')
  try {
    mkdirSync(dir, { recursive: true })
    const line = JSON.stringify(entry) + '\n'
    if (line.length > MAX_LOG_LINE_BYTES) return
    appendFileSync(join(dir, `${new Date().toISOString().slice(0, 10)}.ndjson`), line, 'utf8')
    pruneRunLogs(dir)
  } catch {
    // logging must never break a run
  }
}

function cleanLogEntry(raw: unknown): Record<string, unknown> | null {
  if (!raw || typeof raw !== 'object') return null
  const value = raw as Record<string, unknown>
  if (typeof value.app !== 'string' || typeof value.macroId !== 'string') return null
  if (typeof value.ok !== 'boolean') return null
  const steps = Array.isArray(value.steps)
    ? value.steps.slice(0, 200).map((step) => {
        const s = (step ?? {}) as Record<string, unknown>
        return {
          index: Number(s.index) || 0,
          kind: String(s.kind ?? ''),
          ok: s.ok === true,
          durationMs: Number(s.durationMs) || 0,
          ...(typeof s.error === 'string' ? { error: s.error.slice(0, 200) } : {}),
        }
      })
    : []
  return {
    ts: new Date().toISOString(),
    app: value.app.slice(0, 32),
    macroId: value.macroId.slice(0, 96),
    ...(typeof value.version === 'number' ? { version: Math.floor(value.version) } : {}),
    ok: value.ok,
    changed: Number(value.changed) || 0,
    durationMs: Math.max(0, Number(value.durationMs) || 0),
    ...(typeof value.stop === 'string' ? { stop: value.stop.slice(0, 64) } : {}),
    steps,
  }
}

function pruneRunLogs(dir: string): void {
  const cutoff = Date.now() - LOG_KEEP_DAYS * 24 * 60 * 60 * 1000
  let names: string[]
  try {
    names = readdirSync(dir)
  } catch {
    return
  }
  for (const name of names) {
    if (!/^\d{4}-\d{2}-\d{2}\.ndjson$/.test(name)) continue
    const stamp = Date.parse(`${name.slice(0, 10)}T00:00:00Z`)
    if (Number.isFinite(stamp) && stamp < cutoff) {
      try {
        rmSync(join(dir, name), { force: true })
      } catch {
        // a locked old log is not worth failing over
      }
    }
  }
}

/** Saved display order per app: `{ docs: ["id", …], sheets: [...] }` beside the macros. */
const ORDER_FILE = 'order.json'
const MAX_ORDER_IDS = 500

function orderPath(): string {
  return join(macrosRoot(), ORDER_FILE)
}

export function readMacroOrder(app: string): string[] {
  if (typeof app !== 'string' || app.length === 0 || app.length > 32) return []
  try {
    const raw: unknown = JSON.parse(readFileSync(orderPath(), 'utf8'))
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return []
    const list = (raw as Record<string, unknown>)[app]
    return Array.isArray(list)
      ? list.filter((id): id is string => typeof id === 'string').slice(0, MAX_ORDER_IDS)
      : []
  } catch {
    return []
  }
}

export function writeMacroOrder(app: string, ids: unknown): void {
  if (typeof app !== 'string' || app.length === 0 || app.length > 32) return
  const clean = Array.isArray(ids)
    ? [...new Set(ids.filter((id): id is string => typeof id === 'string'))].slice(0, MAX_ORDER_IDS)
    : []
  let current: Record<string, unknown> = {}
  try {
    const raw: unknown = JSON.parse(readFileSync(orderPath(), 'utf8'))
    if (raw && typeof raw === 'object' && !Array.isArray(raw))
      current = raw as Record<string, unknown>
  } catch {
    current = {}
  }
  current[app] = clean
  mkdirSync(macrosRoot(), { recursive: true })
  writeAtomic(orderPath(), JSON.stringify(current, null, 2))
  broadcastChanged()
}

/** Builtin templates the user removed: ids kept in `hidden.json` so they stay gone. */
const HIDDEN_FILE = 'hidden.json'

function hiddenPath(): string {
  return join(macrosRoot(), HIDDEN_FILE)
}

export function readHiddenBuiltins(): string[] {
  try {
    const raw: unknown = JSON.parse(readFileSync(hiddenPath(), 'utf8'))
    return Array.isArray(raw)
      ? raw.filter((id): id is string => typeof id === 'string').slice(0, 500)
      : []
  } catch {
    return []
  }
}

function writeHiddenBuiltins(ids: string[]): void {
  mkdirSync(macrosRoot(), { recursive: true })
  writeAtomic(hiddenPath(), JSON.stringify([...new Set(ids)].slice(0, 500), null, 2))
  broadcastChanged()
}

/** Bring every removed builtin back (the manager's "restore" action). */
export function restoreBuiltins(): void {
  writeHiddenBuiltins([])
}
