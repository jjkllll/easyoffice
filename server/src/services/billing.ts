import { COLLECTIONS, type Database, type QueryOptions } from '../db.js'
import { randomId } from '../lib/crypto.js'
import { ApiError, Errors } from '../lib/errors.js'

export type AccountDoc = {
  _id: string
  userId?: string
  currency?: string
  availableMicros?: number
  heldMicros?: number
  /** Legacy total balance cache; new code uses available + held */
  balanceMicros?: number
  version?: number
  updatedAt?: Date
}

export type LedgerKind =
  | 'recharge'
  | 'hold'
  | 'settle'
  | 'release'
  | 'refund'
  | 'adjust'
  | 'chargeback'
  // Legacy kinds kept for reading historical rows during migration
  | 'reserve'
  | 'consume'

export type LedgerDoc = {
  _id: string
  accountId: string
  userId: string
  kind: LedgerKind
  refType: string
  refId: string
  currency?: string
  /** Signed changes of the three account buckets */
  availableDeltaMicros?: number
  heldDeltaMicros?: number
  totalDeltaMicros?: number
  availableAfterMicros?: number
  heldAfterMicros?: number
  totalAfterMicros?: number
  /** Legacy aliases for old rows */
  amountMicros?: number
  balanceAfterMicros?: number
  operator?: string
  requestId?: string
  note?: string
  ts: Date
}

export type ModelCallStatus = 'running' | 'succeeded' | 'failed' | 'canceled' | 'expired'
export type ModelBillingStatus = 'none' | 'held' | 'settling' | 'releasing' | 'settled' | 'released'

export type ModelCallDoc = {
  _id: string
  userId: string
  accountId?: string
  kind: 'llm' | 'image'
  modelId: string
  displayName?: string
  provider?: string
  upstreamModel?: string
  protocol?: string
  source?: string
  status: ModelCallStatus
  billingStatus?: ModelBillingStatus
  ts: Date
  startedAt: Date
  finishedAt?: Date
  durationMs?: number
  usage?: Record<string, number | boolean>
  usageSource?: 'upstream' | 'estimated'
  estimated?: boolean
  pricingVersion?: string | number
  pricingSnapshot?: unknown
  tier?: 'peak' | 'offPeak'
  holdMicros?: number
  chargeMicros?: number
  /** Legacy pre-ledger field; read-only fallback */
  costMicros?: number
  upstreamCostMicros?: number
  refundMicros?: number
  currency?: string
  holdLedgerId?: string
  settleLedgerId?: string
  releaseLedgerId?: string
  holdExpiresAt?: Date
  requestedCount?: number
  deliveredCount?: number
  error?: string
  errorCode?: string
}

export type AdjustmentDoc = {
  _id: string
  accountId: string
  userId: string
  amountMicros: number
  reason: string
  operator: string
  status: 'applied' | 'reversed'
  ledgerId?: string
  balanceAfterMicros?: number
  createdAt: Date
  updatedAt?: Date
}

export type AccountBalances = {
  availableMicros: number
  heldMicros: number
  totalMicros: number
}

const LEDGER_PREFIX = 'ledger'

/** 账户页展示与任务/Token 记录保留天数 */
export const USAGE_RECORD_RETENTION_DAYS = 7
const DAY_MS = 24 * 60 * 60_000
const SHANGHAI_OFFSET_MS = 8 * 60 * 60_000

export function shanghaiDateKey(value: Date | string): string {
  const date = value instanceof Date ? value : new Date(value)
  return new Date(date.getTime() + SHANGHAI_OFFSET_MS).toISOString().slice(0, 10)
}

function recordWindowStart(now: Date, days: number): Date {
  const todayStart = new Date(`${shanghaiDateKey(now)}T00:00:00+08:00`)
  return new Date(todayStart.getTime() - (Math.max(1, days) - 1) * DAY_MS)
}

function recentDateKeys(now: Date, days: number): string[] {
  const todayStart = new Date(`${shanghaiDateKey(now)}T00:00:00+08:00`)
  const keys: string[] = []
  for (let offset = 0; offset < days; offset += 1) {
    keys.push(shanghaiDateKey(new Date(todayStart.getTime() - offset * DAY_MS)))
  }
  return keys
}

export function ledgerEntryId(refType: string, refId: string, kind: LedgerKind): string {
  return `${LEDGER_PREFIX}:${refType}:${refId}:${kind}`
}

function normalizedAccount(account: AccountDoc | null, userId: string): AccountDoc {
  const legacy = Number(account?.balanceMicros ?? 0)
  const hasBuckets = typeof account?.availableMicros === 'number'
  const available = hasBuckets
    ? Number(account?.availableMicros ?? 0)
    : Number.isFinite(legacy)
      ? legacy
      : 0
  const held = hasBuckets ? Number(account?.heldMicros ?? 0) : 0
  const normalizedAvailable = Number.isFinite(available) ? Math.round(available) : 0
  const normalizedHeld = Number.isFinite(held) ? Math.round(held) : 0
  return {
    _id: userId,
    userId,
    currency: account?.currency ?? 'CNY',
    availableMicros: normalizedAvailable,
    heldMicros: normalizedHeld,
    balanceMicros: normalizedAvailable + normalizedHeld,
    version: Number(account?.version ?? 0) || 0,
    updatedAt: account?.updatedAt,
  }
}

async function readAccount(db: Database, userId: string): Promise<AccountDoc> {
  const account = await db.get<AccountDoc>(COLLECTIONS.accounts, userId)
  return normalizedAccount(account, userId)
}

function balancesOf(account: AccountDoc): AccountBalances {
  const availableMicros = Number(account.availableMicros ?? 0)
  const heldMicros = Number(account.heldMicros ?? 0)
  return { availableMicros, heldMicros, totalMicros: availableMicros + heldMicros }
}

export async function getAccountBalances(db: Database, userId: string): Promise<AccountBalances> {
  return balancesOf(await readAccount(db, userId))
}

/** Legacy name: total balance (available + held), used by display and existing callers. */
export async function getBalanceMicros(db: Database, userId: string): Promise<number> {
  return (await getAccountBalances(db, userId)).totalMicros
}

export async function getAvailableMicros(db: Database, userId: string): Promise<number> {
  return (await getAccountBalances(db, userId)).availableMicros
}

async function writeAccount(db: Database, account: AccountDoc): Promise<void> {
  const availableMicros = Math.round(Number(account.availableMicros ?? 0))
  const heldMicros = Math.round(Number(account.heldMicros ?? 0))
  await db.upsert(COLLECTIONS.accounts, {
    _id: account._id,
    userId: account.userId ?? account._id,
    currency: account.currency ?? 'CNY',
    availableMicros,
    heldMicros,
    balanceMicros: availableMicros + heldMicros,
    version: Number(account.version ?? 0) + 1,
    updatedAt: new Date(),
  })
}

export type LedgerApplyInput = {
  userId: string
  kind: LedgerKind
  refType: string
  refId: string
  availableDeltaMicros: number
  heldDeltaMicros: number
  totalDeltaMicros: number
  allowNegativeAvailable?: boolean
  currency?: string
  operator?: string
  requestId?: string
  note?: string
}

type LedgerApplyResult = AccountBalances & { ledgerId: string; alreadyApplied: boolean }

async function applyLedgerInTx(db: Database, input: LedgerApplyInput): Promise<LedgerApplyResult> {
  const { availableDeltaMicros, heldDeltaMicros, totalDeltaMicros } = input
  for (const value of [availableDeltaMicros, heldDeltaMicros, totalDeltaMicros]) {
    if (!Number.isInteger(value)) {
      throw Errors.badRequest('invalid_request', '金额变化必须为整数微元')
    }
  }
  if (availableDeltaMicros + heldDeltaMicros !== totalDeltaMicros) {
    throw new Error('账本变化不自洽：可用变化 + 冻结变化 必须等于总额变化')
  }
  if (!input.refType || !input.refId) {
    throw new Error('账本必须关联业务单据 refType/refId')
  }
  const id = ledgerEntryId(input.refType, input.refId, input.kind)
  const existing = await db.get<LedgerDoc>(COLLECTIONS.ledger, id)
  if (existing) {
    return {
      availableMicros: Number(existing.availableAfterMicros ?? existing.balanceAfterMicros ?? 0),
      heldMicros: Number(existing.heldAfterMicros ?? 0),
      totalMicros: Number(existing.totalAfterMicros ?? existing.balanceAfterMicros ?? 0),
      ledgerId: id,
      alreadyApplied: true,
    }
  }
  const account = await readAccount(db, input.userId)
  const balances = balancesOf(account)
  const availableMicros = balances.availableMicros + availableDeltaMicros
  const heldMicros = balances.heldMicros + heldDeltaMicros
  if (availableMicros < 0 && !input.allowNegativeAvailable) {
    throw new ApiError(400, 'insufficient_balance', '余额不足，请先在设置 → 账户中充值')
  }
  if (heldMicros < 0) {
    throw new Error('冻结金额不足，账本与账户状态不一致')
  }
  const totalMicros = availableMicros + heldMicros
  if (totalMicros !== balances.totalMicros + totalDeltaMicros) {
    throw new Error('账户总额变化与账本不一致')
  }
  await writeAccount(db, { ...account, availableMicros, heldMicros })
  const ledger: LedgerDoc = {
    _id: id,
    accountId: input.userId,
    userId: input.userId,
    kind: input.kind,
    refType: input.refType,
    refId: input.refId,
    currency: input.currency ?? account.currency ?? 'CNY',
    availableDeltaMicros,
    heldDeltaMicros,
    totalDeltaMicros,
    availableAfterMicros: availableMicros,
    heldAfterMicros: heldMicros,
    totalAfterMicros: totalMicros,
    // Legacy aliases for old readers (admin data page / tests).
    amountMicros: totalDeltaMicros,
    balanceAfterMicros: totalMicros,
    ...(input.operator ? { operator: input.operator } : {}),
    ...(input.requestId ? { requestId: input.requestId } : {}),
    ...(input.note ? { note: input.note } : {}),
    ts: new Date(),
  }
  await db.insert(COLLECTIONS.ledger, ledger)
  return { availableMicros, heldMicros, totalMicros, ledgerId: id, alreadyApplied: false }
}

export type CreditInput = {
  userId: string
  amountMicros: number
  kind: 'recharge' | 'refund' | 'adjust'
  refType: string
  refId: string
  note?: string
  operator?: string
  requestId?: string
}

export async function creditBalanceInTx(
  db: Database,
  input: CreditInput,
): Promise<LedgerApplyResult> {
  const amountMicros = Math.round(input.amountMicros)
  if (!Number.isInteger(amountMicros) || amountMicros <= 0) {
    throw Errors.badRequest('invalid_request', '金额必须为正整数微元')
  }
  return applyLedgerInTx(db, {
    userId: input.userId,
    kind: input.kind,
    refType: input.refType,
    refId: input.refId,
    availableDeltaMicros: amountMicros,
    heldDeltaMicros: 0,
    totalDeltaMicros: amountMicros,
    ...(input.note ? { note: input.note } : {}),
    ...(input.operator ? { operator: input.operator } : {}),
    ...(input.requestId ? { requestId: input.requestId } : {}),
  })
}

export async function creditBalance(
  db: Database,
  input: CreditInput,
): Promise<{ balanceMicros: number }> {
  return db.transaction(async (tx) => {
    const result = await creditBalanceInTx(tx, input)
    return { balanceMicros: result.totalMicros }
  })
}

export type ReserveInput = { userId: string; amountMicros: number; callId: string; note?: string }

export async function reserveBalanceInTx(
  db: Database,
  input: ReserveInput,
): Promise<LedgerApplyResult> {
  const amountMicros = Math.round(input.amountMicros)
  if (!Number.isInteger(amountMicros) || amountMicros < 0) {
    throw Errors.badRequest('invalid_request', '预扣金额必须为非负整数微元')
  }
  return applyLedgerInTx(db, {
    userId: input.userId,
    kind: 'hold',
    refType: 'model_call',
    refId: input.callId,
    availableDeltaMicros: -amountMicros,
    heldDeltaMicros: amountMicros,
    totalDeltaMicros: 0,
    ...(input.note ? { note: input.note } : {}),
  })
}

export async function reserveBalance(
  db: Database,
  input: ReserveInput,
): Promise<{ balanceMicros: number }> {
  return db.transaction(async (tx) => {
    const result = await reserveBalanceInTx(tx, input)
    return { balanceMicros: result.totalMicros }
  })
}

export type SettleInput = {
  userId: string
  callId: string
  holdMicros: number
  costMicros: number
  note?: string
}

async function terminalLedgerForCall(db: Database, callId: string): Promise<LedgerDoc | null> {
  const rows = await db.query<LedgerDoc>(COLLECTIONS.ledger, {
    where: { refType: 'model_call', refId: callId, kind: { $in: ['settle', 'release'] } },
    limit: 1,
  })
  return rows[0] ?? null
}

export async function settleReservedBalanceInTx(
  db: Database,
  input: SettleInput,
): Promise<
  AccountBalances & { costMicros: number; ledgerId: string | null; alreadyApplied: boolean }
> {
  const holdMicros = Math.round(input.holdMicros)
  const costMicros = Math.round(input.costMicros)
  if (
    !Number.isInteger(holdMicros) ||
    holdMicros < 0 ||
    !Number.isInteger(costMicros) ||
    costMicros < 0
  ) {
    throw new Error('预扣金额或实际费用不合法')
  }
  const existing = await terminalLedgerForCall(db, input.callId)
  if (existing) {
    if (existing.kind === 'release') {
      throw new ApiError(409, 'billing_conflict', '该任务预扣已释放，不能再次结算')
    }
    return {
      availableMicros: Number(existing.availableAfterMicros ?? existing.balanceAfterMicros ?? 0),
      heldMicros: Number(existing.heldAfterMicros ?? 0),
      totalMicros: Number(existing.totalAfterMicros ?? existing.balanceAfterMicros ?? 0),
      costMicros: Math.max(
        0,
        -Number(existing.totalDeltaMicros ?? existing.amountMicros ?? -costMicros),
      ),
      ledgerId: existing._id,
      alreadyApplied: true,
    }
  }
  const account = await readAccount(db, input.userId)
  if (balancesOf(account).heldMicros < holdMicros) {
    throw new Error('冻结金额不足，无法结算')
  }
  const result = await applyLedgerInTx(db, {
    userId: input.userId,
    kind: 'settle',
    refType: 'model_call',
    refId: input.callId,
    availableDeltaMicros: holdMicros - costMicros,
    heldDeltaMicros: -holdMicros,
    totalDeltaMicros: -costMicros,
    // Actual usage may exceed the estimate; record the debt instead of losing it.
    allowNegativeAvailable: true,
    ...(input.note ? { note: input.note } : {}),
  })
  return {
    availableMicros: result.availableMicros,
    heldMicros: result.heldMicros,
    totalMicros: result.totalMicros,
    costMicros,
    ledgerId: result.ledgerId,
    alreadyApplied: result.alreadyApplied,
  }
}

export async function settleReservedBalance(
  db: Database,
  input: SettleInput,
): Promise<{ balanceMicros: number; costMicros: number }> {
  return db.transaction(async (tx) => {
    const result = await settleReservedBalanceInTx(tx, input)
    return { balanceMicros: result.totalMicros, costMicros: result.costMicros }
  })
}

export async function releaseReservationInTx(
  db: Database,
  input: { userId: string; callId: string; holdMicros: number; note?: string },
): Promise<AccountBalances & { ledgerId: string | null; alreadyApplied: boolean }> {
  const holdMicros = Math.round(input.holdMicros)
  if (!Number.isInteger(holdMicros) || holdMicros < 0) throw new Error('预扣金额不合法')
  const existing = await terminalLedgerForCall(db, input.callId)
  if (existing) {
    if (existing.kind === 'settle') {
      throw new ApiError(409, 'billing_conflict', '该任务已结算，不能释放预扣')
    }
    return {
      availableMicros: Number(existing.availableAfterMicros ?? existing.balanceAfterMicros ?? 0),
      heldMicros: Number(existing.heldAfterMicros ?? 0),
      totalMicros: Number(existing.totalAfterMicros ?? existing.balanceAfterMicros ?? 0),
      ledgerId: existing._id,
      alreadyApplied: true,
    }
  }
  const account = await readAccount(db, input.userId)
  if (balancesOf(account).heldMicros < holdMicros) {
    throw new Error('冻结金额不足，无法释放预扣')
  }
  const result = await applyLedgerInTx(db, {
    userId: input.userId,
    kind: 'release',
    refType: 'model_call',
    refId: input.callId,
    availableDeltaMicros: holdMicros,
    heldDeltaMicros: -holdMicros,
    totalDeltaMicros: 0,
    ...(input.note ? { note: input.note } : {}),
  })
  return {
    availableMicros: result.availableMicros,
    heldMicros: result.heldMicros,
    totalMicros: result.totalMicros,
    ledgerId: result.ledgerId,
    alreadyApplied: result.alreadyApplied,
  }
}

export async function refundReservation(
  db: Database,
  input: { userId: string; callId: string; holdMicros: number; note?: string },
): Promise<void> {
  await db.transaction(async (tx) => {
    await releaseReservationInTx(tx, input)
  })
}

export async function adjustBalance(
  db: Database,
  input: {
    userId: string
    amountMicros: number
    note?: string
    reason?: string
    operator?: string
    refId?: string
  },
): Promise<{
  balanceMicros: number
  adjustmentId: string
  availableMicros: number
  heldMicros: number
}> {
  const amountMicros = Math.round(input.amountMicros)
  if (!Number.isInteger(amountMicros) || amountMicros === 0) {
    throw Errors.badRequest('invalid_request', '调账金额必须为非零整数微元')
  }
  const adjustmentId = input.refId?.trim() || randomId('adj')
  return db.transaction(async (tx) => {
    const existingAdjustment = await tx.get<AdjustmentDoc>(COLLECTIONS.adjustments, adjustmentId)
    if (existingAdjustment) {
      if (
        existingAdjustment.userId !== input.userId ||
        existingAdjustment.amountMicros !== amountMicros
      ) {
        throw new ApiError(409, 'adjustment_conflict', '调账幂等键已用于另一笔调账')
      }
      const current = await getAccountBalances(tx, input.userId)
      return {
        balanceMicros: current.totalMicros,
        availableMicros: current.availableMicros,
        heldMicros: current.heldMicros,
        adjustmentId,
      }
    }
    const now = new Date()
    await tx.insert(COLLECTIONS.adjustments, {
      _id: adjustmentId,
      accountId: input.userId,
      userId: input.userId,
      amountMicros,
      reason: input.reason ?? input.note ?? '管理员调账',
      operator: input.operator ?? 'admin',
      status: 'applied',
      createdAt: now,
      updatedAt: now,
    } satisfies AdjustmentDoc)
    const result = await applyLedgerInTx(tx, {
      userId: input.userId,
      kind: 'adjust',
      refType: 'admin_adjust',
      refId: adjustmentId,
      availableDeltaMicros: amountMicros,
      heldDeltaMicros: 0,
      totalDeltaMicros: amountMicros,
      ...(input.note ? { note: input.note } : {}),
      ...(input.operator ? { operator: input.operator } : {}),
    })
    await tx.update(COLLECTIONS.adjustments, adjustmentId, {
      ledgerId: result.ledgerId,
      balanceAfterMicros: result.totalMicros,
      updatedAt: new Date(),
    })
    return {
      balanceMicros: result.totalMicros,
      availableMicros: result.availableMicros,
      heldMicros: result.heldMicros,
      adjustmentId,
    }
  })
}

export async function recordModelCall(
  db: Database,
  doc: Omit<ModelCallDoc, '_id' | 'ts'> & { _id?: string },
): Promise<ModelCallDoc> {
  const record: ModelCallDoc = {
    ...doc,
    _id: doc._id ?? randomId('call'),
    ts: new Date(),
  }
  await db.insert(COLLECTIONS.modelCalls, record).catch((err) => {
    console.error('[billing] 记录模型调用失败：', err)
  })
  return record
}

/** Release holds left behind by crashed/timed-out tasks. */
export async function sweepExpiredModelHolds(
  db: Database,
  options: { now?: Date; limit?: number } = {},
): Promise<number> {
  const now = options.now ?? new Date()
  const limit = Math.max(1, Math.min(options.limit ?? 100, 500))
  const expired = await db.query<ModelCallDoc>(COLLECTIONS.modelCalls, {
    where: { billingStatus: 'held', holdExpiresAt: { $lt: now } },
    orderBy: [{ field: 'holdExpiresAt', direction: 'asc' }],
    limit,
  })
  let released = 0
  for (const task of expired) {
    const changed = await db.transaction(async (tx) => {
      const claimed = await tx.updateWhere(
        COLLECTIONS.modelCalls,
        { _id: task._id, billingStatus: 'held' },
        { billingStatus: 'releasing', updatedAt: new Date() },
      )
      if (claimed === 0) return false
      const latest = await tx.get<ModelCallDoc>(COLLECTIONS.modelCalls, task._id)
      if (!latest) return false
      const holdMicros = Math.max(0, Math.round(Number(latest.holdMicros ?? 0)))
      let releaseLedgerId: string | null = null
      try {
        const result = await releaseReservationInTx(tx, {
          userId: latest.userId,
          callId: latest._id,
          holdMicros,
          note: `任务预扣超时释放 ${latest.displayName ?? latest.modelId}`,
        })
        releaseLedgerId = result.ledgerId
      } catch (err) {
        console.warn('[billing] 释放过期预扣失败：', latest._id, err)
        await tx.update(COLLECTIONS.modelCalls, latest._id, {
          billingStatus: 'held',
          updatedAt: new Date(),
        })
        return false
      }
      const finishedAt = new Date()
      await tx.update(COLLECTIONS.modelCalls, latest._id, {
        status: 'expired',
        billingStatus: 'released',
        finishedAt,
        durationMs: Math.max(0, finishedAt.getTime() - new Date(latest.startedAt).getTime()),
        releaseLedgerId,
        errorCode: 'hold_expired',
        error: '预扣超时，已释放',
        updatedAt: finishedAt,
      })
      await tx
        .update(COLLECTIONS.imageJobs, latest._id, {
          status: 'error',
          error: '预扣超时，已释放',
          finishedAt,
          updatedAt: finishedAt,
        })
        .catch(() => undefined)
      return true
    })
    if (changed) released += 1
  }
  return released
}

/** 删除超过保留期的生图任务/模型调用记录；账本与订单永久保留。 */
export async function pruneOldUsageRecords(
  db: Database,
  options: { now?: Date; retentionDays?: number } = {},
): Promise<{ modelCalls: number; imageJobs: number }> {
  const days = Math.max(1, Math.min(options.retentionDays ?? USAGE_RECORD_RETENTION_DAYS, 365))
  const cutoff = new Date((options.now ?? new Date()).getTime() - days * DAY_MS)
  const imageJobs = await db
    .removeWhere(COLLECTIONS.imageJobs, { createdAt: { $lt: cutoff } })
    .catch(() => 0)
  const terminalCalls = await db
    .removeWhere(COLLECTIONS.modelCalls, {
      ts: { $lt: cutoff },
      billingStatus: { $in: ['settled', 'released'] },
    })
    .catch(() => 0)
  const legacyCalls = await db
    .removeWhere(COLLECTIONS.modelCalls, {
      ts: { $lt: cutoff },
      billingStatus: { $exists: false },
    })
    .catch(() => 0)
  return { modelCalls: terminalCalls + legacyCalls, imageJobs }
}

const QUERY_PAGE_SIZE = 1000
const QUERY_MAX_ROWS = 100_000

/** Read every matching row in pages; db.query caps each page at 1000 rows. */
async function queryAll<T = Record<string, unknown>>(
  db: Database,
  collection: string,
  options: Omit<QueryOptions, 'limit' | 'skip'> = {},
): Promise<T[]> {
  const rows: T[] = []
  for (let skip = 0; ; skip += QUERY_PAGE_SIZE) {
    const page = await db.query<T>(collection, { ...options, limit: QUERY_PAGE_SIZE, skip })
    rows.push(...page)
    if (page.length < QUERY_PAGE_SIZE) return rows
    if (rows.length >= QUERY_MAX_ROWS) throw new Error(`查询行数超过上限：${collection}`)
  }
}

export async function getBillingSummary(
  db: Database,
  userId: string,
  options: { limit?: number; now?: Date; retentionDays?: number } = {},
) {
  const limit = Math.max(1, Math.min(options.limit ?? 30, 200))
  const days = Math.max(1, Math.min(options.retentionDays ?? USAGE_RECORD_RETENTION_DAYS, 90))
  const now = options.now ?? new Date()
  const since = recordWindowStart(now, days)
  const balances = await getAccountBalances(db, userId)
  const [ledger, calls] = await Promise.all([
    db.query<LedgerDoc>(COLLECTIONS.ledger, {
      where: { accountId: userId },
      orderBy: [{ field: 'ts', direction: 'desc' }],
      limit,
    }),
    queryAll<ModelCallDoc>(db, COLLECTIONS.modelCalls, {
      where: { userId, ts: { $gte: since } },
      orderBy: [{ field: 'ts', direction: 'desc' }],
    }),
  ])
  const daily = new Map<
    string,
    {
      date: string
      costMicros: number
      inputTokens: number
      outputTokens: number
      cacheHitTokens: number
      requests: number
    }
  >()
  for (const key of recentDateKeys(now, days)) {
    daily.set(key, {
      date: key,
      costMicros: 0,
      inputTokens: 0,
      outputTokens: 0,
      cacheHitTokens: 0,
      requests: 0,
    })
  }
  for (const call of calls) {
    if (call.kind !== 'llm') continue
    const callStatus = String(call.status)
    if (callStatus !== 'succeeded' && callStatus !== 'ok') continue
    const key = shanghaiDateKey(call.ts)
    const row = daily.get(key)
    if (!row) continue
    const usage = call.usage ?? {}
    row.costMicros += Math.max(0, Math.round(call.chargeMicros ?? call.costMicros ?? 0))
    row.inputTokens += Math.max(0, Math.round(Number(usage.inputTokens ?? 0)))
    row.outputTokens += Math.max(0, Math.round(Number(usage.outputTokens ?? 0)))
    row.cacheHitTokens += Math.max(0, Math.round(Number(usage.cacheHitTokens ?? 0)))
    row.requests += 1
  }
  const dailyTokenUsage = [...daily.values()]
  const tokenCostMicros = dailyTokenUsage.reduce((sum, row) => sum + row.costMicros, 0)
  const imageTasks = calls
    .filter((call) => call.kind === 'image')
    .map((call) => ({
      id: call._id,
      modelId: call.modelId,
      displayName: call.displayName ?? call.modelId,
      status: call.status,
      billingStatus: call.billingStatus ?? 'settled',
      chargeMicros: call.chargeMicros ?? call.costMicros ?? 0,
      imageCount: Math.max(0, Math.round(Number(call.deliveredCount ?? call.usage?.images ?? 0))),
      error: call.error ?? '',
      startedAt: call.startedAt,
      finishedAt: call.finishedAt ?? null,
      ts: call.ts,
    }))
  return {
    balanceMicros: balances.totalMicros,
    availableMicros: balances.availableMicros,
    heldMicros: balances.heldMicros,
    retentionDays: days,
    tokenCostMicros,
    dailyTokenUsage,
    imageTasks,
    ledger: ledger.map((entry) => {
      const totalAfter = entry.totalAfterMicros ?? entry.balanceAfterMicros ?? 0
      const heldAfter = entry.heldAfterMicros ?? 0
      const availableAfter = entry.availableAfterMicros ?? totalAfter - heldAfter
      return {
        id: entry._id,
        kind: entry.kind,
        amountMicros: entry.amountMicros ?? entry.totalDeltaMicros ?? 0,
        balanceAfterMicros: totalAfter,
        availableAfterMicros: availableAfter,
        heldAfterMicros: heldAfter,
        totalAfterMicros: totalAfter,
        refType: entry.refType,
        refId: entry.refId,
        operator: entry.operator ?? '',
        note: entry.note ?? '',
        ts: entry.ts,
      }
    }),
    calls: calls.map((call) => {
      const chargeMicros = call.chargeMicros ?? call.costMicros ?? 0
      return {
        id: call._id,
        modelId: call.modelId,
        displayName: call.displayName ?? call.modelId,
        kind: call.kind,
        status: call.status,
        billingStatus: call.billingStatus ?? 'settled',
        chargeMicros,
        /** legacy client field */
        costMicros: chargeMicros,
        holdMicros: call.holdMicros ?? 0,
        usage: call.usage ?? {},
        estimated: call.estimated === true,
        startedAt: call.startedAt,
        finishedAt: call.finishedAt,
        ts: call.ts,
      }
    }),
  }
}

export type BillingReconciliation = {
  accountsChecked: number
  discrepancies: { accountId: string; expected: AccountBalances; actual: AccountBalances }[]
  paidOrdersWithoutLedger: string[]
  terminalCallsWithoutLedger: string[]
  orphanHolds: string[]
}

/** Checks the ledger/account/task/order invariants without mutating anything. */
export async function reconcileBilling(db: Database): Promise<BillingReconciliation> {
  const [accounts, ledger, orders, calls] = await Promise.all([
    queryAll<AccountDoc>(db, COLLECTIONS.accounts),
    queryAll<LedgerDoc>(db, COLLECTIONS.ledger),
    queryAll<Record<string, unknown>>(db, COLLECTIONS.orders),
    queryAll<ModelCallDoc>(db, COLLECTIONS.modelCalls),
  ])
  const byAccount = new Map<string, { available: number; held: number; total: number }>()
  const ledgerRefs = new Set<string>()
  const terminalByCall = new Map<string, string[]>()
  for (const entry of ledger) {
    const id = entry.accountId || entry.userId
    const acc = byAccount.get(id) ?? { available: 0, held: 0, total: 0 }
    if (typeof entry.availableDeltaMicros === 'number') {
      acc.available += entry.availableDeltaMicros
      acc.held += entry.heldDeltaMicros ?? 0
      acc.total += entry.totalDeltaMicros ?? entry.amountMicros ?? 0
    } else {
      // Legacy rows only recorded the total; treat as available movement.
      acc.available += Number(entry.amountMicros ?? 0)
      acc.total += Number(entry.amountMicros ?? 0)
    }
    byAccount.set(id, acc)
    ledgerRefs.add(`${entry.refType}:${entry.refId}:${entry.kind}`)
    if (entry.refType === 'model_call' && (entry.kind === 'settle' || entry.kind === 'release')) {
      const list = terminalByCall.get(entry.refId) ?? []
      list.push(entry.kind)
      terminalByCall.set(entry.refId, list)
    }
  }
  const discrepancies: BillingReconciliation['discrepancies'] = []
  for (const account of accounts) {
    const actual = balancesOf(normalizedAccount(account, account._id))
    const expected = byAccount.get(account._id) ?? { available: 0, held: 0, total: 0 }
    if (
      actual.availableMicros !== Math.round(expected.available) ||
      actual.heldMicros !== Math.round(expected.held) ||
      actual.totalMicros !== Math.round(expected.total)
    ) {
      discrepancies.push({
        accountId: account._id,
        expected: {
          availableMicros: Math.round(expected.available),
          heldMicros: Math.round(expected.held),
          totalMicros: Math.round(expected.total),
        },
        actual,
      })
    }
  }
  const paidOrdersWithoutLedger = orders
    .filter(
      (order) =>
        order.status === 'paid' &&
        !ledgerRefs.has(`order:${String(order.outTradeNo ?? order._id)}:recharge`),
    )
    .map((order) => String(order.outTradeNo ?? order._id))
  const terminalCallsWithoutLedger = calls
    .filter((call) => {
      if (call.billingStatus === 'settled') return !terminalByCall.get(call._id)?.includes('settle')
      if (call.billingStatus === 'released')
        return !terminalByCall.get(call._id)?.includes('release')
      return false
    })
    .map((call) => call._id)
  const orphanHolds = calls
    .filter(
      (call) =>
        call.billingStatus === 'held' &&
        call.holdExpiresAt &&
        new Date(call.holdExpiresAt).getTime() < Date.now(),
    )
    .map((call) => call._id)
  return {
    accountsChecked: accounts.length,
    discrepancies,
    paidOrdersWithoutLedger,
    terminalCallsWithoutLedger,
    orphanHolds,
  }
}
