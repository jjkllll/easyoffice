import * as duckdb from '@duckdb/duckdb-wasm'
import type * as arrow from 'apache-arrow'
import mvpWasmUrl from '@duckdb/duckdb-wasm/dist/duckdb-mvp.wasm?url'
import mvpWorkerUrl from '@duckdb/duckdb-wasm/dist/duckdb-browser-mvp.worker.js?url'
import ehWasmUrl from '@duckdb/duckdb-wasm/dist/duckdb-eh.wasm?url'
import ehWorkerUrl from '@duckdb/duckdb-wasm/dist/duckdb-browser-eh.worker.js?url'

export interface SqlEngineTable {
  name: string
  table: arrow.Table
}

export interface SqlEngineResult {
  columns: string[]
  rows: unknown[][]
  truncated: boolean
}

const SQL_TIMEOUT_MS = 20_000

let enginePromise: Promise<duckdb.AsyncDuckDB> | null = null
let queue: Promise<unknown> = Promise.resolve()

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('SQL query timed out')), ms)
    promise.then(
      (value) => { clearTimeout(timer); resolve(value) },
      (error) => { clearTimeout(timer); reject(error) },
    )
  })
}

function quoteIdent(name: string): string {
  return '"' + name.replace(/"/g, '""') + '"'
}

async function createEngine(): Promise<duckdb.AsyncDuckDB> {
  const bundles = {
    mvp: { mainModule: mvpWasmUrl, mainWorker: mvpWorkerUrl },
    eh: { mainModule: ehWasmUrl, mainWorker: ehWorkerUrl },
  }
  const bundle = await duckdb.selectBundle(bundles)
  if (!bundle.mainWorker) throw new Error('DuckDB worker bundle is unavailable')
  const workerUrl = new URL(bundle.mainWorker, document.baseURI).toString()
  const worker = new Worker(workerUrl)
  const logger = new duckdb.VoidLogger()
  const db = new duckdb.AsyncDuckDB(logger, worker)
  await db.instantiate(bundle.mainModule, bundle.pthreadWorker)
  return db
}

function getEngine(): Promise<duckdb.AsyncDuckDB> {
  if (!enginePromise) {
    enginePromise = createEngine().catch((error) => {
      enginePromise = null
      throw error
    })
  }
  return enginePromise
}

async function resetEngine(): Promise<void> {
  const current = enginePromise
  enginePromise = null
  if (!current) return
  try {
    const db = await current
    await db.terminate()
  } catch {
    /* the worker may already be gone */
  }
}

function normalizeValue(value: unknown): unknown {
  if (value === null || value === undefined) return null
  if (typeof value === 'bigint') {
    const asNumber = Number(value)
    return Number.isSafeInteger(asNumber) ? asNumber : value.toString()
  }
  if (value instanceof Date) return value.toISOString()
  if (typeof value === 'number' || typeof value === 'string' || typeof value === 'boolean') {
    return value
  }
  if (Array.isArray(value)) return value.map(normalizeValue)
  if (typeof value === 'object') {
    const maybe = value as { toJSON?: () => unknown }
    if (typeof maybe.toJSON === 'function') return normalizeValue(maybe.toJSON())
    try {
      return JSON.stringify(value)
    } catch {
      return String(value)
    }
  }
  return String(value)
}

/** First SQL keyword, skipping leading whitespace and comments. */
function leadingStatementKeyword(sql: string): string {
  let rest = sql
  for (;;) {
    const trimmed = rest.replace(/^\s+/, '')
    if (trimmed.startsWith('--')) {
      const newline = trimmed.indexOf('\n')
      rest = newline === -1 ? '' : trimmed.slice(newline + 1)
      continue
    }
    if (trimmed.startsWith('/*')) {
      const end = trimmed.indexOf('*/')
      rest = end === -1 ? '' : trimmed.slice(end + 2)
      continue
    }
    rest = trimmed
    break
  }
  const match = /^[A-Za-z]+/.exec(rest)
  return match ? match[0].toUpperCase() : ''
}

async function executeInner(input: {
  sql: string
  tables: readonly SqlEngineTable[]
  limit: number
}): Promise<SqlEngineResult> {
  const db = await getEngine()
  const conn = await db.connect()
  const created: string[] = []
  try {
    for (const entry of input.tables) {
      await conn.query('DROP TABLE IF EXISTS ' + quoteIdent(entry.name))
      await conn.insertArrowTable(entry.table, { name: entry.name, create: true })
      created.push(entry.name)
    }
    // EXPLAIN returns a plan, not rows, and cannot be nested as a subquery;
    // run it directly (it is still read-only; the validator admits it).
    const wrapped =
      leadingStatementKeyword(input.sql) === 'EXPLAIN'
        ? input.sql
        : 'SELECT * FROM (' + input.sql + ') AS __eo_result LIMIT ' + (input.limit + 1)
    const result = await withTimeout(conn.query(wrapped), SQL_TIMEOUT_MS)
    const columns = result.schema.fields.map((field) => field.name)
    const rows: unknown[][] = []
    for (const row of result.toArray()) {
      const record = row.toJSON() as Record<string, unknown>
      rows.push(columns.map((column) => normalizeValue(record[column])))
    }
    return { columns, rows, truncated: rows.length > input.limit }
  } catch (error) {
    if (error instanceof Error && error.message.includes('timed out')) void resetEngine()
    throw error
  } finally {
    for (const name of created) {
      try {
        await conn.query('DROP TABLE IF EXISTS ' + quoteIdent(name))
      } catch {
        /* connection may be gone after a timeout */
      }
    }
    try {
      await conn.close()
    } catch {
      /* ignore */
    }
  }
}

/** Serialized execution: one in-memory DuckDB instance per renderer, one query at a time. */
export function executeDuckDbSql(input: {
  sql: string
  tables: readonly SqlEngineTable[]
  limit: number
}): Promise<SqlEngineResult> {
  const run = queue.then(
    () => executeInner(input),
    () => executeInner(input),
  )
  queue = run.then(
    () => undefined,
    () => undefined,
  )
  return run
}
