import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import type { AppConfig } from './config.js'
import { Pool } from 'pg'
import { tencentCloudRequest } from './lib/tencent-cloud.js'
import type { SessionDoc, UserDoc } from './types.js'

export const COLLECTIONS = {
  users: 'users',
  devices: 'devices',
  ipBuckets: 'ip_buckets',
  loginCodes: 'login_codes',
  sessions: 'sessions',
  settings: 'settings',
  apiKeys: 'api_keys',
  accounts: 'accounts',
  orders: 'orders',
  ledger: 'ledger',
  adjustments: 'adjustments',
  modelCalls: 'model_calls',
  imageJobs: 'image_jobs',
  prices: 'prices',
  quotaDaily: 'quota_daily',
  files: 'files',
  groups: 'groups',
  contacts: 'contacts',
  contactRequests: 'contact_requests',
  llmShares: 'llm_shares',
  feedback: 'feedback',
} as const

export type Doc = { _id: string; [key: string]: unknown }

export type WhereOps = {
  $in?: unknown[]
  $nin?: unknown[]
  $neq?: unknown
  $gt?: unknown
  $gte?: unknown
  $lt?: unknown
  $lte?: unknown
  $regex?: string
  $exists?: boolean
  $unset?: boolean
}

export type Where = Record<string, unknown>
export type OrderBy = { field: string; direction: 'asc' | 'desc' }
export type QueryOptions = { where?: Where; orderBy?: OrderBy[]; limit?: number; skip?: number }

export type UpsertUpdate = {
  set?: Record<string, unknown>
  inc?: Record<string, number>
  unset?: string[]
  /** 按已有时间字段与 now 的秒数差（收敛到 [0, maxSec]）累加到 target */
  addElapsedSec?: { target: string; fromField: string; now: Date; maxSec: number }
}

export type MetricSpec =
  | { kind: 'count'; collection: string; where?: Where }
  | { kind: 'sum'; collection: string; field: string; where?: Where }

export interface Database {
  get<T = Doc>(collection: string, id: string): Promise<T | null>
  insert<T extends Doc>(collection: string, doc: T): Promise<void>
  update(collection: string, id: string, patch: Record<string, unknown>): Promise<void>
  remove(collection: string, id: string): Promise<void>
  query<T = Doc>(collection: string, options?: QueryOptions): Promise<T[]>
  count(collection: string, where?: Where): Promise<number>
  /** 单次往返 upsert：不存在时写入 doc；存在时应用 update，未提供 update 时整份替换为 doc */
  upsert<T extends Doc>(collection: string, doc: T, update?: UpsertUpdate): Promise<void>
  updateWhere(collection: string, where: Where, patch: Record<string, unknown>): Promise<number>
  removeWhere(collection: string, where: Where): Promise<number>
  /** 单次往返分页查询（返回总条数与当前页） */
  queryPage<T = Doc>(
    collection: string,
    options?: QueryOptions,
  ): Promise<{ items: T[]; total: number }>
  /** 单次往返批量聚合指标 */
  metrics(specs: MetricSpec[]): Promise<number[]>
  /** 数据库里实际存在的 eo_* 表名（数据管理页按真实表映射，不靠硬编码清单） */
  listTables(): Promise<string[]>
  /** 原子自增并返回新值（seq 等顺序号；实现为 eo_settings 的 counters 单文档，不新增表） */
  nextSequence(name: string): Promise<number>
  /** 原子累加一个已存在文档的数值字段（文档不存在时不做任何事） */
  increment(collection: string, id: string, fields: Record<string, number>): Promise<void>
  /** 单次 JOIN 查询会话与用户 */
  getSessionWithUser(sessionId: string): Promise<{ session: SessionDoc; user: UserDoc } | null>
  /** 在同一个数据库事务中执行回调；失败时回滚 */
  transaction<T>(fn: (db: Database) => Promise<T>): Promise<T>
}

export function isOpsObject(value: unknown): value is WhereOps {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const keys = Object.keys(value)
  return keys.length > 0 && keys.every((k) => k.startsWith('$'))
}

function toComparable(value: unknown): number | string | null {
  if (value === undefined || value === null) return null
  if (value instanceof Date) return value.getTime()
  if (typeof value === 'number') return value
  if (typeof value === 'string') return value
  if (typeof value === 'boolean') return value ? 1 : 0
  return String(value)
}

function looseEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (a instanceof Date && b instanceof Date) return a.getTime() === b.getTime()
  if ((a === undefined || a === null) && (b === undefined || b === null)) return true
  return false
}

function matchesWhere(doc: Record<string, unknown>, where?: Where): boolean {
  if (!where) return true
  for (const [key, cond] of Object.entries(where)) {
    const actual = key === '_id' ? doc._id : doc[key]
    if (isOpsObject(cond)) {
      if ('$exists' in cond) {
        const exists = actual !== undefined && actual !== null
        if (Boolean(cond.$exists) !== exists) return false
      }
      if (cond.$in !== undefined && !cond.$in.some((v) => looseEqual(actual, v))) return false
      if (cond.$nin !== undefined && cond.$nin.some((v) => looseEqual(actual, v))) return false
      if ('$neq' in cond && looseEqual(actual, cond.$neq)) return false
      if (cond.$regex !== undefined) {
        const re = new RegExp(cond.$regex, 'i')
        if (!re.test(String(actual ?? ''))) return false
      }
      for (const op of ['$gt', '$gte', '$lt', '$lte'] as const) {
        if (!(op in cond)) continue
        const a = toComparable(actual)
        const b = toComparable(cond[op])
        if (a === null || b === null) return false
        if (op === '$gt' && !(a > b)) return false
        if (op === '$gte' && !(a >= b)) return false
        if (op === '$lt' && !(a < b)) return false
        if (op === '$lte' && !(a <= b)) return false
      }
    } else if (!looseEqual(actual, cond)) {
      return false
    }
  }
  return true
}

function compareValues(a: unknown, b: unknown): number {
  const ca = toComparable(a)
  const cb = toComparable(b)
  if (ca === null && cb === null) return 0
  if (ca === null) return 1
  if (cb === null) return -1
  if (ca === cb) return 0
  return ca < cb ? -1 : 1
}

function sortDocs(docs: Record<string, unknown>[], orderBy?: OrderBy[]): Record<string, unknown>[] {
  if (!orderBy || orderBy.length === 0) return docs
  return [...docs].sort((x, y) => {
    for (const o of orderBy) {
      const cmp = compareValues(x[o.field], y[o.field])
      if (cmp !== 0) return o.direction === 'desc' ? -cmp : cmp
    }
    return 0
  })
}

const isDateKey = (key: string) => key === 'ts' || key.endsWith('At')

function serializeValue(value: unknown): unknown {
  if (value instanceof Date) return value.toISOString()
  if (Array.isArray(value)) return value.map(serializeValue)
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = serializeValue(v)
    }
    return out
  }
  return value
}

function reviveValue(value: unknown, key?: string): unknown {
  if (typeof value === 'string' && key && isDateKey(key) && !Number.isNaN(Date.parse(value))) {
    return new Date(value)
  }
  if (Array.isArray(value)) return value.map((v) => reviveValue(v))
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = reviveValue(v, k)
    }
    return out
  }
  return value
}

function clone<T>(value: T): T {
  return structuredClone(value)
}

function applyPatchToDoc(doc: Record<string, unknown>, patch: Record<string, unknown>) {
  for (const [key, value] of Object.entries(patch)) {
    if (key === '_id') continue
    if (isOpsObject(value) && value.$unset) {
      delete doc[key]
    } else {
      doc[key] = clone(value)
    }
  }
}

/** 本地开发/测试用内存驱动；可选持久化到 JSON 文件（MEMORY_DB_FILE）。 */
export class MemoryDatabase implements Database {
  private collections = new Map<string, Map<string, Record<string, unknown>>>()
  private sequences = new Map<string, number>()
  private file?: string
  private saveTimer?: NodeJS.Timeout
  private txQueue: Promise<unknown> = Promise.resolve()

  constructor(file?: string) {
    this.file = file
    if (file) this.loadFromFile(file)
  }

  private coll(name: string): Map<string, Record<string, unknown>> {
    let m = this.collections.get(name)
    if (!m) {
      m = new Map()
      this.collections.set(name, m)
    }
    return m
  }

  async get<T = Doc>(collection: string, id: string): Promise<T | null> {
    const doc = this.coll(collection).get(id)
    return doc ? (clone(doc) as T) : null
  }

  async insert<T extends Doc>(collection: string, doc: T): Promise<void> {
    const map = this.coll(collection)
    if (map.has(doc._id)) {
      const err = new Error(`document ${collection}/${doc._id} already exists`) as Error & {
        code?: string
      }
      err.code = 'DOCUMENT_ALREADY_EXISTS'
      throw err
    }
    map.set(doc._id, clone(doc as unknown as Record<string, unknown>))
    this.scheduleSave()
  }

  async update(collection: string, id: string, patch: Record<string, unknown>): Promise<void> {
    const doc = this.coll(collection).get(id)
    if (!doc) return
    applyPatchToDoc(doc, patch)
    this.scheduleSave()
  }

  async remove(collection: string, id: string): Promise<void> {
    if (this.coll(collection).delete(id)) this.scheduleSave()
  }

  async query<T = Doc>(collection: string, options: QueryOptions = {}): Promise<T[]> {
    const all = [...this.coll(collection).values()].filter((d) => matchesWhere(d, options.where))
    const sorted = sortDocs(all, options.orderBy)
    const skip = Math.max(0, options.skip ?? 0)
    const limit = Math.max(0, Math.min(options.limit ?? 100, 1000))
    return clone(sorted.slice(skip, skip + limit)) as T[]
  }

  async count(collection: string, where?: Where): Promise<number> {
    let n = 0
    for (const d of this.coll(collection).values()) {
      if (matchesWhere(d, where)) n++
    }
    return n
  }

  async upsert<T extends Doc>(collection: string, doc: T, update?: UpsertUpdate): Promise<void> {
    const map = this.coll(collection)
    const existing = map.get(doc._id)
    if (!existing || !update) {
      map.set(doc._id, clone(doc as unknown as Record<string, unknown>))
      this.scheduleSave()
      return
    }
    const u = update
    // 与 PG ON CONFLICT 语义一致：间隔时长基于更新前的旧值计算
    let elapsedSec = 0
    if (u.addElapsedSec) {
      const { fromField, now, maxSec } = u.addElapsedSec
      const prev = new Date(String(existing[fromField] ?? '')).getTime()
      const deltaSec = Number.isNaN(prev) ? 0 : Math.floor((now.getTime() - prev) / 1000)
      elapsedSec = Math.min(Math.max(deltaSec, 0), maxSec)
    }
    if (u.set) {
      for (const [key, value] of Object.entries(u.set)) {
        if (key !== '_id') existing[key] = clone(value)
      }
    }
    if (u.inc) {
      for (const [key, delta] of Object.entries(u.inc)) {
        existing[key] = Number(existing[key] ?? 0) + Number(delta)
      }
    }
    if (u.addElapsedSec) {
      const { target } = u.addElapsedSec
      existing[target] = Number(existing[target] ?? 0) + elapsedSec
    }
    if (u.unset) {
      for (const key of u.unset) delete existing[key]
    }
    this.scheduleSave()
  }

  async updateWhere(
    collection: string,
    where: Where,
    patch: Record<string, unknown>,
  ): Promise<number> {
    const map = this.coll(collection)
    let n = 0
    for (const doc of map.values()) {
      if (!matchesWhere(doc, where)) continue
      applyPatchToDoc(doc, patch)
      n++
    }
    if (n > 0) this.scheduleSave()
    return n
  }

  async removeWhere(collection: string, where: Where): Promise<number> {
    const map = this.coll(collection)
    let n = 0
    for (const [id, doc] of [...map.entries()]) {
      if (!matchesWhere(doc, where)) continue
      map.delete(id)
      n++
    }
    if (n > 0) this.scheduleSave()
    return n
  }

  async queryPage<T = Doc>(
    collection: string,
    options: QueryOptions = {},
  ): Promise<{ items: T[]; total: number }> {
    const all = [...this.coll(collection).values()].filter((d) => matchesWhere(d, options.where))
    const sorted = sortDocs(all, options.orderBy)
    const skip = Math.max(0, options.skip ?? 0)
    const limit = Math.max(0, Math.min(options.limit ?? 100, 1000))
    return { items: clone(sorted.slice(skip, skip + limit)) as T[], total: sorted.length }
  }

  async metrics(specs: MetricSpec[]): Promise<number[]> {
    return specs.map((spec) => {
      let total = 0
      for (const doc of this.coll(spec.collection).values()) {
        if (!matchesWhere(doc, spec.where)) continue
        if (spec.kind === 'count') total += 1
        else total += Number(doc[spec.field] ?? 0)
      }
      return total
    })
  }

  async listTables(): Promise<string[]> {
    // 内存驱动没有独立 schema：按已声明的集合返回与 PG 同名的 eo_* 表
    return Object.values(COLLECTIONS)
      .map((name) => `${PG_TABLE_PREFIX}${name}`)
      .sort()
  }

  async nextSequence(name: string): Promise<number> {
    if (!/^[a-z][a-z0-9_]*$/.test(name)) throw new Error(`非法序列名：${name}`)
    let current = this.sequences.get(name)
    if (current === undefined) {
      current = 0
      if (name === COLLECTIONS.users) {
        for (const doc of this.coll(COLLECTIONS.users).values()) {
          const seq = Number(doc.seq ?? 0)
          if (Number.isFinite(seq) && seq > current) current = seq
        }
      }
    }
    current += 1
    this.sequences.set(name, current)
    return current
  }

  async increment(collection: string, id: string, fields: Record<string, number>): Promise<void> {
    const doc = this.coll(collection).get(id)
    if (!doc) return
    let changed = false
    for (const [key, delta] of Object.entries(fields)) {
      if (key === '_id' || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(key) || !Number.isFinite(delta))
        continue
      doc[key] = Number(doc[key] ?? 0) + delta
      changed = true
    }
    if (changed) this.scheduleSave()
  }

  async transaction<T>(fn: (db: Database) => Promise<T>): Promise<T> {
    const run = async () => {
      const backupCollections = new Map<string, Map<string, Record<string, unknown>>>()
      for (const [name, map] of this.collections) {
        const copy = new Map<string, Record<string, unknown>>()
        for (const [id, doc] of map) copy.set(id, clone(doc))
        backupCollections.set(name, copy)
      }
      const backupSequences = new Map(this.sequences)
      try {
        const result = await fn(this)
        this.scheduleSave()
        return result
      } catch (err) {
        this.collections = backupCollections
        this.sequences = backupSequences
        throw err
      }
    }
    const next = this.txQueue.then(run, run)
    this.txQueue = next.then(
      () => undefined,
      () => undefined,
    )
    return next
  }

  async getSessionWithUser(
    sessionId: string,
  ): Promise<{ session: SessionDoc; user: UserDoc } | null> {
    const session = this.coll(COLLECTIONS.sessions).get(sessionId)
    if (!session) return null
    const user = this.coll(COLLECTIONS.users).get(String(session.userId ?? ''))
    if (!user) return null
    return {
      session: clone(session) as unknown as SessionDoc,
      user: clone(user) as unknown as UserDoc,
    }
  }

  private loadFromFile(file: string) {
    try {
      const raw = readFileSync(file, 'utf8')
      const parsed = JSON.parse(raw) as Record<string, Record<string, unknown>>
      for (const [name, docs] of Object.entries(parsed)) {
        const map = this.coll(name)
        for (const doc of Object.values(docs)) {
          const revived = reviveValue(doc) as Record<string, unknown>
          map.set(String(revived._id), revived)
        }
      }
    } catch {
      // 文件不存在或损坏时从空库开始
    }
  }

  private scheduleSave() {
    if (!this.file) return
    if (this.saveTimer) return
    this.saveTimer = setTimeout(() => {
      this.saveTimer = undefined
      this.saveNow()
    }, 50)
  }

  private saveNow() {
    if (!this.file) return
    try {
      mkdirSync(dirname(this.file), { recursive: true })
      const out: Record<string, Record<string, unknown>> = {}
      for (const [name, map] of this.collections) {
        out[name] = {}
        for (const [id, doc] of map) out[name][id] = serializeValue(doc) as Record<string, unknown>
      }
      writeFileSync(this.file, JSON.stringify(out, null, 2), 'utf8')
    } catch {
      // 开发用持久化失败不影响内存数据
    }
  }

  flush() {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer)
      this.saveTimer = undefined
    }
    this.saveNow()
  }
}

const PG_TABLE_PREFIX = 'eo_'
const PG_SERVICE = 'tcb'
const PG_HOST = 'tcb.tencentcloudapi.com'
const PG_ACTION = 'ExecutePGSql'
const PG_VERSION = '2018-06-08'

function pgTableName(collection: string): string {
  if (!/^[a-z][a-z0-9_]*$/.test(collection)) {
    throw new Error(`非法集合名：${collection}`)
  }
  return `${PG_TABLE_PREFIX}${collection}`
}

function pgFieldExpr(key: string): string {
  if (key === '_id') return 'id'
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) {
    throw new Error(`非法字段名：${key}`)
  }
  return `data->>'${key}'`
}

function sqlText(value: string): string {
  return `'${value.replace(/'/g, "''")}'`
}

function sqlJson(value: unknown): string {
  return `${sqlText(JSON.stringify(value))}::jsonb`
}

function textOf(value: unknown): string {
  if (value instanceof Date) return value.toISOString()
  if (value === null || value === undefined) return ''
  return String(value)
}

function pgWhereClause(where?: Where): string {
  if (!where) return ''
  const conditions: string[] = []
  for (const [key, cond] of Object.entries(where)) {
    const expr = pgFieldExpr(key)
    const jsonKey = key === '_id' ? 'id' : `data->'${key}'`
    if (!isOpsObject(cond)) {
      if (cond === null || cond === undefined) {
        conditions.push(
          key === '_id' ? 'FALSE' : `(${jsonKey} IS NULL OR ${jsonKey} = 'null'::jsonb)`,
        )
      } else if (key === '_id') {
        conditions.push(`id = ${sqlText(String(cond))}`)
      } else if (typeof cond === 'number') {
        conditions.push(`(${expr})::numeric = ${Number(cond)}`)
      } else if (typeof cond === 'boolean') {
        conditions.push(`${expr} = ${sqlText(String(cond))}`)
      } else {
        conditions.push(`${expr} = ${sqlText(textOf(cond))}`)
      }
      continue
    }
    if ('$exists' in cond) {
      if (key === '_id') {
        if (!cond.$exists) conditions.push('FALSE')
      } else if (cond.$exists) {
        conditions.push(`(${jsonKey} IS NOT NULL AND ${jsonKey} <> 'null'::jsonb)`)
      } else {
        conditions.push(`(${jsonKey} IS NULL OR ${jsonKey} = 'null'::jsonb)`)
      }
    }
    if (cond.$in !== undefined) {
      if (cond.$in.length === 0) {
        conditions.push('FALSE')
      } else {
        conditions.push(`${expr} IN (${cond.$in.map((v) => sqlText(textOf(v))).join(', ')})`)
      }
    }
    if (cond.$nin !== undefined) {
      if (cond.$nin.length > 0) {
        conditions.push(
          `COALESCE(${expr}, '') NOT IN (${cond.$nin.map((v) => sqlText(textOf(v))).join(', ')})`,
        )
      }
    }
    if ('$neq' in cond) {
      if (cond.$neq === null || cond.$neq === undefined) {
        conditions.push(key === '_id' ? 'TRUE' : `${jsonKey} IS NOT NULL`)
      } else {
        conditions.push(`${expr} IS DISTINCT FROM ${sqlText(textOf(cond.$neq))}`)
      }
    }
    for (const op of ['$gt', '$gte', '$lt', '$lte'] as const) {
      if (!(op in cond)) continue
      const sqlOp = op === '$gt' ? '>' : op === '$gte' ? '>=' : op === '$lt' ? '<' : '<='
      const value = cond[op]
      if (typeof value === 'number') {
        conditions.push(`(${expr})::numeric ${sqlOp} ${value}`)
      } else {
        conditions.push(`${expr} ${sqlOp} ${sqlText(textOf(value))}`)
      }
    }
    if (cond.$regex !== undefined) {
      conditions.push(`${key === '_id' ? 'id' : expr} ~* ${sqlText(cond.$regex)}`)
    }
  }
  return conditions.length > 0 ? ` WHERE ${conditions.join(' AND ')}` : ''
}

function pgPatchExpression(patch: Record<string, unknown>): string | null {
  const setFields: Record<string, unknown> = {}
  const unsetKeys: string[] = []
  for (const [key, value] of Object.entries(patch)) {
    if (key === '_id') continue
    pgFieldExpr(key)
    if (isOpsObject(value) && value.$unset) unsetKeys.push(key)
    else setFields[key] = value
  }
  if (Object.keys(setFields).length === 0 && unsetKeys.length === 0) return null
  let expr = 'data'
  if (Object.keys(setFields).length > 0) expr = `(${expr} || ${sqlJson(setFields)})`
  if (unsetKeys.length > 0) expr = `(${expr} - ARRAY[${unsetKeys.map(sqlText).join(', ')}]::text[])`
  return expr
}

function pgUpsertUpdateExpression(table: string, update: UpsertUpdate): string | null {
  const setFields: Record<string, unknown> = {}
  const unsetKeys: string[] = []
  for (const [key, value] of Object.entries(update.set ?? {})) {
    if (key === '_id') continue
    pgFieldExpr(key)
    setFields[key] = value
  }
  for (const key of update.unset ?? []) {
    pgFieldExpr(key)
    unsetKeys.push(key)
  }
  // ON CONFLICT DO UPDATE 中需用表名限定旧行，避免与 excluded 作用域歧义
  const rowData = `${table}.data`
  let expr = rowData
  if (Object.keys(setFields).length > 0) expr = `(${expr} || ${sqlJson(setFields)})`

  const counterPairs: string[] = []
  for (const [key, delta] of Object.entries(update.inc ?? {})) {
    pgFieldExpr(key)
    if (!delta) continue
    counterPairs.push(
      `${sqlText(key)}, COALESCE((${rowData}->>'${key}')::bigint, 0) + ${Math.trunc(delta)}`,
    )
  }
  if (update.addElapsedSec) {
    const { target, fromField, now, maxSec } = update.addElapsedSec
    pgFieldExpr(target)
    pgFieldExpr(fromField)
    const nowLit = `${sqlText(now.toISOString())}::timestamptz`
    const deltaSql = `FLOOR(EXTRACT(EPOCH FROM (${nowLit} - COALESCE((${rowData}->>'${fromField}')::timestamptz, ${nowLit}))))`
    const secSql = `LEAST(GREATEST(COALESCE(${deltaSql}, 0), 0), ${Math.max(0, Math.floor(maxSec))})`
    counterPairs.push(
      `${sqlText(target)}, COALESCE((${rowData}->>'${target}')::bigint, 0) + (${secSql})::bigint`,
    )
  }
  if (counterPairs.length > 0) {
    expr = `(${expr} || jsonb_build_object(${counterPairs.join(', ')}))`
  }
  if (unsetKeys.length > 0) expr = `(${expr} - ARRAY[${unsetKeys.map(sqlText).join(', ')}]::text[])`
  return expr === rowData ? null : expr
}

function decodeJsonObject(raw: unknown): Record<string, unknown> | null {
  if (raw === null || raw === undefined) return null
  const parsed = typeof raw === 'string' ? (JSON.parse(raw) as unknown) : raw
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
  return parsed as Record<string, unknown>
}

type PgExecuteResult = {
  AffectedRows?: number
  Columns?: string[] | null
  Rows?: string[] | null
}

/** PostgreSQL 驱动共用实现：表前缀 eo_，每表 id + data jsonb；执行器由云开发或本机 PostgreSQL 提供。 */
export class PostgresDatabase implements Database {
  private queue: Promise<unknown> = Promise.resolve()
  private readonly executor: (sql: string) => Promise<PgExecuteResult>

  constructor(executor: (sql: string) => Promise<PgExecuteResult>) {
    this.executor = executor
  }

  async transaction<T>(fn: (db: Database) => Promise<T>): Promise<T> {
    // CloudBase ExecutePGSql 不提供跨请求事务；本机 PostgreSQL 驱动会覆写为真正事务。
    return fn(this)
  }

  private async exec(sql: string): Promise<PgExecuteResult> {
    const run = () => this.executor(sql)
    // 串行执行，避免触发 ExecutePGSql 20 次/秒的默认限频；本机 PostgreSQL 同样保守串行。
    const next = this.queue.then(run, run)
    this.queue = next.then(
      () => undefined,
      () => undefined,
    )
    return next
  }

  private parseRows<T>(res: PgExecuteResult): T[] {
    const rows = res.Rows ?? []
    return rows.map((row) => {
      const values = JSON.parse(row) as unknown[]
      const obj: Record<string, unknown> = {}
      const columns = res.Columns ?? []
      columns.forEach((col, i) => {
        obj[col] = values[i]
      })
      return obj as T
    })
  }

  async get<T = Doc>(collection: string, id: string): Promise<T | null> {
    const table = pgTableName(collection)
    const res = await this.exec(`SELECT data FROM ${table} WHERE id = ${sqlText(id)} LIMIT 1`)
    const rows = res.Rows ?? []
    if (rows.length === 0) return null
    const values = JSON.parse(rows[0]!) as unknown[]
    const raw = values.length > 0 ? values[0] : null
    if (raw === null || raw === undefined) return null
    const parsed =
      typeof raw === 'string'
        ? (JSON.parse(raw) as Record<string, unknown>)
        : (raw as Record<string, unknown>)
    return reviveValue(parsed) as T
  }

  async insert<T extends Doc>(collection: string, doc: T): Promise<void> {
    const table = pgTableName(collection)
    try {
      await this.exec(
        `INSERT INTO ${table} (id, data) VALUES (${sqlText(doc._id)}, ${sqlJson(doc)})`,
      )
    } catch (err) {
      if (err instanceof Error && /duplicate key value/i.test(err.message)) {
        const e = new Error(`document ${collection}/${doc._id} already exists`) as Error & {
          code?: string
        }
        e.code = 'DOCUMENT_ALREADY_EXISTS'
        throw e
      }
      throw err
    }
  }

  async update(collection: string, id: string, patch: Record<string, unknown>): Promise<void> {
    const table = pgTableName(collection)
    const expr = pgPatchExpression(patch)
    if (!expr) return
    await this.exec(`UPDATE ${table} SET data = ${expr} WHERE id = ${sqlText(id)}`)
  }

  async remove(collection: string, id: string): Promise<void> {
    const table = pgTableName(collection)
    await this.exec(`DELETE FROM ${table} WHERE id = ${sqlText(id)}`)
  }

  async query<T = Doc>(collection: string, options: QueryOptions = {}): Promise<T[]> {
    const table = pgTableName(collection)
    const limit = Math.max(0, Math.min(options.limit ?? 100, 1000))
    if (limit === 0) return []
    const orderParts: string[] = []
    for (const o of options.orderBy ?? []) {
      if (o.field !== '_id' && !/^[A-Za-z_][A-Za-z0-9_]*$/.test(o.field)) {
        throw new Error(`非法排序字段：${o.field}`)
      }
      const expr = o.field === '_id' ? 'id' : `data->'${o.field}'`
      orderParts.push(`${expr} ${o.direction === 'desc' ? 'DESC' : 'ASC'} NULLS LAST`)
    }
    const sql = [
      `SELECT data FROM ${table}`,
      pgWhereClause(options.where),
      orderParts.length > 0 ? ` ORDER BY ${orderParts.join(', ')}` : '',
      ` LIMIT ${limit}`,
      options.skip && options.skip > 0 ? ` OFFSET ${Math.floor(options.skip)}` : '',
    ].join('')
    const res = await this.exec(sql)
    const rows = this.parseRows<{ data: unknown }>(res)
    const out: unknown[] = []
    for (const row of rows) {
      const raw = row.data
      const parsed =
        typeof raw === 'string'
          ? (JSON.parse(raw) as Record<string, unknown>)
          : (raw as Record<string, unknown>)
      out.push(reviveValue(parsed))
    }
    return out as T[]
  }

  async count(collection: string, where?: Where): Promise<number> {
    const table = pgTableName(collection)
    const sql = `SELECT count(*)::text AS c FROM ${table}${pgWhereClause(where)}`
    const res = await this.exec(sql)
    const rows = this.parseRows<{ c: unknown }>(res)
    return Number(rows[0]?.c ?? 0)
  }

  async upsert<T extends Doc>(collection: string, doc: T, update?: UpsertUpdate): Promise<void> {
    const table = pgTableName(collection)
    // Without an explicit update the caller is saving a whole document: replace it.
    const conflict = !update
      ? ' ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data'
      : (() => {
          const expr = pgUpsertUpdateExpression(table, update)
          return expr
            ? ` ON CONFLICT (id) DO UPDATE SET data = ${expr}`
            : ' ON CONFLICT (id) DO NOTHING'
        })()
    await this.exec(
      `INSERT INTO ${table} (id, data) VALUES (${sqlText(doc._id)}, ${sqlJson(doc)})${conflict}`,
    )
  }

  async updateWhere(
    collection: string,
    where: Where,
    patch: Record<string, unknown>,
  ): Promise<number> {
    const table = pgTableName(collection)
    const expr = pgPatchExpression(patch)
    if (!expr) return 0
    const res = await this.exec(`UPDATE ${table} SET data = ${expr}${pgWhereClause(where)}`)
    return res.AffectedRows ?? 0
  }

  async removeWhere(collection: string, where: Where): Promise<number> {
    const table = pgTableName(collection)
    const res = await this.exec(`DELETE FROM ${table}${pgWhereClause(where)}`)
    return res.AffectedRows ?? 0
  }

  async queryPage<T = Doc>(
    collection: string,
    options: QueryOptions = {},
  ): Promise<{ items: T[]; total: number }> {
    const table = pgTableName(collection)
    const limit = Math.max(0, Math.min(options.limit ?? 100, 1000))
    if (limit === 0) return { items: [], total: await this.count(collection, options.where) }
    const orderParts: string[] = []
    for (const o of options.orderBy ?? []) {
      if (o.field !== '_id' && !/^[A-Za-z_][A-Za-z0-9_]*$/.test(o.field)) {
        throw new Error(`非法排序字段：${o.field}`)
      }
      const expr = o.field === '_id' ? 'id' : `data->'${o.field}'`
      orderParts.push(`${expr} ${o.direction === 'desc' ? 'DESC' : 'ASC'} NULLS LAST`)
    }
    const skip = options.skip && options.skip > 0 ? Math.floor(options.skip) : 0
    const sql = [
      `SELECT data, count(*) OVER()::text AS total FROM ${table}`,
      pgWhereClause(options.where),
      orderParts.length > 0 ? ` ORDER BY ${orderParts.join(', ')}` : '',
      ` LIMIT ${limit}`,
      skip > 0 ? ` OFFSET ${skip}` : '',
    ].join('')
    const res = await this.exec(sql)
    const rows = this.parseRows<{ data: unknown; total: unknown }>(res)
    if (rows.length === 0) {
      return { items: [], total: await this.count(collection, options.where) }
    }
    const items = rows.map((row) => reviveValue(decodeJsonObject(row.data) ?? {}) as T)
    return { items, total: Number(rows[0]?.total ?? items.length) }
  }

  async metrics(specs: MetricSpec[]): Promise<number[]> {
    if (specs.length === 0) return []
    const columns = specs.map((spec, i) => {
      const table = pgTableName(spec.collection)
      const where = pgWhereClause(spec.where)
      if (spec.kind === 'count') {
        return `(SELECT count(*)::text FROM ${table}${where}) AS m${i}`
      }
      pgFieldExpr(spec.field)
      return `(SELECT COALESCE(sum(COALESCE((data->>'${spec.field}')::numeric, 0)), 0)::text FROM ${table}${where}) AS m${i}`
    })
    const res = await this.exec(`SELECT ${columns.join(', ')}`)
    const rows = this.parseRows<Record<string, unknown>>(res)
    const row = rows[0] ?? {}
    return specs.map((_, i) => Number(row[`m${i}`] ?? 0))
  }

  async listTables(): Promise<string[]> {
    const res = await this.exec(
      "SELECT table_name FROM information_schema.tables WHERE table_schema = current_schema() AND table_type = 'BASE TABLE' AND table_name ~ '^eo_[a-z0-9_]+$' ORDER BY table_name",
    )
    return this.parseRows<{ table_name: unknown }>(res)
      .map((row) => String(row.table_name ?? ''))
      .filter((name) => /^eo_[a-z0-9_]+$/.test(name))
  }

  private ensuredSequences = new Set<string>()

  async nextSequence(name: string): Promise<number> {
    if (!/^[a-z][a-z0-9_]*$/.test(name)) throw new Error(`非法序列名：${name}`)
    // PostgreSQL 原生序列：原子自增且不新增表；构建/重部署后同一序列继续递增
    const seqName = `eo_${name}_seq`
    if (!this.ensuredSequences.has(seqName)) {
      await this.exec(`CREATE SEQUENCE IF NOT EXISTS ${seqName}`)
      this.ensuredSequences.add(seqName)
    }
    const res = await this.exec(`SELECT nextval('${seqName}')::text AS v`)
    const rows = this.parseRows<{ v: unknown }>(res)
    const value = Number(rows[0]?.v)
    if (!Number.isFinite(value) || value <= 0) throw new Error('序列分配失败')
    return value
  }

  async increment(collection: string, id: string, fields: Record<string, number>): Promise<void> {
    const table = pgTableName(collection)
    const parts: string[] = []
    for (const [key, delta] of Object.entries(fields)) {
      if (key === '_id' || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(key) || !Number.isFinite(delta))
        continue
      parts.push(
        `${sqlText(key)}, COALESCE((${table}.data->>'${key}')::numeric, 0) + ${Number(delta)}`,
      )
    }
    if (parts.length === 0) return
    await this.exec(
      `UPDATE ${table} SET data = data || jsonb_build_object(${parts.join(', ')}) WHERE id = ${sqlText(id)}`,
    )
  }

  async getSessionWithUser(
    sessionId: string,
  ): Promise<{ session: SessionDoc; user: UserDoc } | null> {
    const sql =
      "SELECT s.data AS session, u.data AS user FROM eo_sessions s JOIN eo_users u ON u.id = (s.data->>'userId')" +
      ` WHERE s.id = ${sqlText(sessionId)} LIMIT 1`
    const res = await this.exec(sql)
    const rows = this.parseRows<{ session: unknown; user: unknown }>(res)
    const row = rows[0]
    if (!row) return null
    const session = decodeJsonObject(row.session)
    const user = decodeJsonObject(row.user)
    if (!session || !user) return null
    return {
      session: reviveValue(session) as SessionDoc,
      user: reviveValue(user) as UserDoc,
    }
  }
}

/** CloudBase PostgreSQL 驱动（通过腾讯云 tcb ExecutePGSql 执行 SQL）。 */
export class CloudBasePgDatabase extends PostgresDatabase {
  constructor(opts: { envId: string; secretId: string; secretKey: string }) {
    super((sql) =>
      tencentCloudRequest<PgExecuteResult>({
        service: PG_SERVICE,
        host: PG_HOST,
        action: PG_ACTION,
        version: PG_VERSION,
        payload: { EnvId: opts.envId, Sql: sql },
        secretId: opts.secretId,
        secretKey: opts.secretKey,
      }),
    )
  }
}

function pgQueryResult(res: {
  fields?: unknown[]
  rows: Record<string, unknown>[]
  rowCount: number | null
}): PgExecuteResult {
  const fields = (res.fields ?? []) as { name?: string }[]
  const columns = fields.map((field) => field.name ?? '')
  const rows = res.rows.map((row) => JSON.stringify(columns.map((col) => row[col] ?? null)))
  return { AffectedRows: res.rowCount ?? 0, Columns: columns, Rows: rows }
}

/** 本机 PostgreSQL 驱动：沿用与 CloudBase 相同的 eo_<collection>(id, data jsonb) 表结构。 */
export class LocalPgDatabase extends PostgresDatabase {
  private pool!: Pool
  // ponytail: all transactions are serialized in-process so balance read-modify-write cannot race;
  // upgrade to per-account row locks / pg_advisory_xact_lock if one Node process is no longer enough.
  private txQueue: Promise<unknown> = Promise.resolve()

  constructor(connectionString: string) {
    const pool = new Pool({
      connectionString,
      max: 10,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 10_000,
    })
    pool.on('error', (err) => {
      console.warn('[db] 本机 PostgreSQL 空闲连接错误：', err.message)
    })
    super(async (sql) => pgQueryResult(await pool.query(sql)))
    this.pool = pool
  }

  override async transaction<T>(fn: (db: Database) => Promise<T>): Promise<T> {
    const run = async (): Promise<T> => {
      const client = await this.pool.connect()
      try {
        await client.query('BEGIN')
        const txDb = new PostgresDatabase(async (sql) => pgQueryResult(await client.query(sql)))
        const result = await fn(txDb)
        await client.query('COMMIT')
        return result
      } catch (err) {
        await client.query('ROLLBACK').catch(() => undefined)
        throw err
      } finally {
        client.release()
      }
    }
    const next = this.txQueue.then(run, run)
    this.txQueue = next.then(
      () => undefined,
      () => undefined,
    )
    return next
  }
}

export function createDatabase(config: AppConfig): Database {
  if (config.dbDriver === 'memory') {
    return new MemoryDatabase(config.memoryDbFile)
  }
  if (config.dbDriver === 'postgres') {
    if (!config.databaseUrl) throw new Error('DB_DRIVER=postgres 缺少 DATABASE_URL')
    return new LocalPgDatabase(config.databaseUrl)
  }
  if (!config.tcbEnvId || !config.tencentSecretId || !config.tencentSecretKey) {
    throw new Error(
      'DB_DRIVER=cloudbase 缺少 TCB_ENV_ID / TENCENTCLOUD_SECRET_ID / TENCENTCLOUD_SECRET_KEY',
    )
  }
  return new CloudBasePgDatabase({
    envId: config.tcbEnvId,
    secretId: config.tencentSecretId,
    secretKey: config.tencentSecretKey,
  })
}
