import { describe, expect, it } from 'vitest'
import { COLLECTIONS, MemoryDatabase } from '../db.js'
import {
  adjustBalance,
  creditBalance,
  creditBalanceInTx,
  getAccountBalances,
  getBillingSummary,
  pruneOldUsageRecords,
  reconcileBilling,
  releaseReservationInTx,
  reserveBalanceInTx,
  settleReservedBalanceInTx,
  sweepExpiredModelHolds,
} from '../services/billing.js'

const USER = 'user_billing_tx'

async function seed(db: MemoryDatabase) {
  await creditBalance(db, {
    userId: USER,
    amountMicros: 10_000_000,
    kind: 'recharge',
    refType: 'test_order',
    refId: 'seed',
  })
}

describe('计费账本事务与不变量', () => {
  it('预扣把可用余额移入冻结，结算后可用/冻结/总额自洽', async () => {
    const db = new MemoryDatabase()
    await seed(db)
    const holdMicros = 1_250_000 // ¥1.25，两位小数在微元下仍是整数
    await db.transaction(async (tx) => {
      await reserveBalanceInTx(tx, { userId: USER, amountMicros: holdMicros, callId: 'call_a' })
      await tx.insert(COLLECTIONS.modelCalls, {
        _id: 'call_a',
        userId: USER,
        kind: 'llm',
        modelId: 'm',
        status: 'running',
        billingStatus: 'held',
        holdMicros,
        ts: new Date(),
        startedAt: new Date(),
      })
    })
    expect(await getAccountBalances(db, USER)).toEqual({
      availableMicros: 8_750_000,
      heldMicros: 1_250_000,
      totalMicros: 10_000_000,
    })
    const costMicros = 123_450 // ¥0.12 级别的精度仍可表示
    await db.transaction(async (tx) => {
      const settled = await settleReservedBalanceInTx(tx, {
        userId: USER,
        callId: 'call_a',
        holdMicros,
        costMicros,
      })
      await tx.update(COLLECTIONS.modelCalls, 'call_a', {
        status: 'succeeded',
        billingStatus: 'settled',
        chargeMicros: costMicros,
        settleLedgerId: settled.ledgerId,
      })
    })
    expect(await getAccountBalances(db, USER)).toEqual({
      availableMicros: 10_000_000 - costMicros,
      heldMicros: 0,
      totalMicros: 10_000_000 - costMicros,
    })
    const ledger = await db.query<{ kind: string }>(COLLECTIONS.ledger, { where: { userId: USER } })
    expect(ledger.map((entry) => entry.kind).sort()).toEqual(['hold', 'recharge', 'settle'])
    // 重复结算幂等；同一任务不能既结算又释放
    const again = await settleReservedBalanceInTx(db, {
      userId: USER,
      callId: 'call_a',
      holdMicros,
      costMicros,
    })
    expect(again.alreadyApplied).toBe(true)
    await expect(
      releaseReservationInTx(db, { userId: USER, callId: 'call_a', holdMicros }),
    ).rejects.toMatchObject({ code: 'billing_conflict' })
    const summary = await getBillingSummary(db, USER, { limit: 10 })
    expect(summary).toMatchObject({
      balanceMicros: 10_000_000 - costMicros,
      availableMicros: 10_000_000 - costMicros,
      heldMicros: 0,
    })
    const report = await reconcileBilling(db)
    expect(report.discrepancies).toEqual([])
  })

  it('事务失败时余额和流水一起回滚', async () => {
    const db = new MemoryDatabase()
    await seed(db)
    await expect(
      db.transaction(async (tx) => {
        await creditBalanceInTx(tx, {
          userId: USER,
          amountMicros: 5_000_000,
          kind: 'recharge',
          refType: 'test_order',
          refId: 'rolled_back',
        })
        throw new Error('boom')
      }),
    ).rejects.toThrow('boom')
    expect(await getAccountBalances(db, USER)).toEqual({
      availableMicros: 10_000_000,
      heldMicros: 0,
      totalMicros: 10_000_000,
    })
    expect(await db.count(COLLECTIONS.ledger, { userId: USER })).toBe(1)
    expect(await db.count(COLLECTIONS.ledger, { refId: 'rolled_back' })).toBe(0)
  })

  it('过期预扣由清理任务释放并留下任务终态与释放流水', async () => {
    const db = new MemoryDatabase()
    await seed(db)
    const holdMicros = 2_000_000
    const expiredAt = new Date(Date.now() - 60_000)
    await db.transaction(async (tx) => {
      await reserveBalanceInTx(tx, {
        userId: USER,
        amountMicros: holdMicros,
        callId: 'call_expired',
      })
      await tx.insert(COLLECTIONS.modelCalls, {
        _id: 'call_expired',
        userId: USER,
        kind: 'image',
        modelId: 'm',
        status: 'running',
        billingStatus: 'held',
        holdMicros,
        holdExpiresAt: expiredAt,
        startedAt: expiredAt,
        ts: expiredAt,
      })
    })
    expect(await sweepExpiredModelHolds(db, { now: new Date() })).toBe(1)
    expect(await getAccountBalances(db, USER)).toEqual({
      availableMicros: 10_000_000,
      heldMicros: 0,
      totalMicros: 10_000_000,
    })
    const task = await db.get<{
      status: string
      billingStatus: string
      releaseLedgerId?: string
    }>(COLLECTIONS.modelCalls, 'call_expired')
    expect(task).toMatchObject({ status: 'expired', billingStatus: 'released' })
    expect(task?.releaseLedgerId).toBe('ledger:model_call:call_expired:release')
    const report = await reconcileBilling(db)
    expect(report.discrepancies).toEqual([])
    expect(report.terminalCallsWithoutLedger).toEqual([])
  })

  it('管理员调账写入调账单与操作人，同一请求幂等', async () => {
    const db = new MemoryDatabase()
    await seed(db)
    const first = await adjustBalance(db, {
      userId: USER,
      amountMicros: 2_000_000,
      refId: 'adj_same',
      reason: '补偿',
      operator: 'admin@example.com',
    })
    const second = await adjustBalance(db, {
      userId: USER,
      amountMicros: 2_000_000,
      refId: 'adj_same',
      reason: '补偿',
      operator: 'admin@example.com',
    })
    expect(second.balanceMicros).toBe(first.balanceMicros)
    expect(await getAccountBalances(db, USER)).toMatchObject({ totalMicros: 12_000_000 })
    const adjustment = await db.get<{ operator: string; reason: string; ledgerId?: string }>(
      COLLECTIONS.adjustments,
      'adj_same',
    )
    expect(adjustment).toMatchObject({ operator: 'admin@example.com', reason: '补偿' })
    expect(adjustment?.ledgerId).toBe('ledger:admin_adjust:adj_same:adjust')
    expect(await db.count(COLLECTIONS.adjustments, { userId: USER })).toBe(1)
    await expect(
      adjustBalance(db, {
        userId: USER,
        amountMicros: 1_000_000,
        refId: 'adj_same',
        reason: '冲突',
        operator: 'admin@example.com',
      }),
    ).rejects.toMatchObject({ code: 'adjustment_conflict' })
  })
  it('账户账单按近 7 天返回每日 Token 消费合计与生图任务，并清理超期记录', async () => {
    const db = new MemoryDatabase()
    await seed(db)
    const now = new Date('2026-12-26T10:00:00+08:00')
    const insertCall = async (doc: Record<string, unknown>) => {
      await db.insert(COLLECTIONS.modelCalls, {
        userId: USER,
        modelId: 'm1',
        displayName: '模型一',
        startedAt: now,
        ts: now,
        ...doc,
      } as never)
    }
    await insertCall({
      _id: 'c_today',
      kind: 'llm',
      status: 'succeeded',
      billingStatus: 'settled',
      chargeMicros: 123_450,
      ts: new Date('2026-12-26T03:00:00Z'),
      usage: { inputTokens: 100, outputTokens: 50, cacheHitTokens: 10 },
    })
    await insertCall({
      _id: 'c_yesterday',
      kind: 'llm',
      status: 'succeeded',
      billingStatus: 'settled',
      chargeMicros: 50_000,
      ts: new Date('2026-12-25T03:00:00Z'),
      usage: { inputTokens: 20, outputTokens: 10 },
    })
    await insertCall({
      _id: 'c_old',
      kind: 'llm',
      status: 'succeeded',
      billingStatus: 'settled',
      chargeMicros: 99_000,
      ts: new Date('2026-12-18T03:00:00Z'),
    })
    await insertCall({
      _id: 'img_today',
      kind: 'image',
      status: 'succeeded',
      billingStatus: 'settled',
      chargeMicros: 200_000,
      deliveredCount: 2,
      ts: new Date('2026-12-26T04:00:00Z'),
    })
    await db.insert(COLLECTIONS.imageJobs, {
      _id: 'img_today',
      userId: USER,
      status: 'done',
      createdAt: new Date('2026-12-26T04:00:00Z'),
    } as never)
    await db.insert(COLLECTIONS.imageJobs, {
      _id: 'img_old',
      userId: USER,
      status: 'done',
      createdAt: new Date('2026-12-18T04:00:00Z'),
    } as never)

    const summary = await getBillingSummary(db, USER, { now, limit: 10 })
    expect(summary.retentionDays).toBe(7)
    expect(summary.dailyTokenUsage).toHaveLength(7)
    expect(summary.dailyTokenUsage[0]).toMatchObject({
      date: '2026-12-26',
      costMicros: 123_450,
      inputTokens: 100,
      outputTokens: 50,
      requests: 1,
    })
    expect(summary.dailyTokenUsage[1]).toMatchObject({
      date: '2026-12-25',
      costMicros: 50_000,
      requests: 1,
    })
    expect(summary.dailyTokenUsage[6]).toMatchObject({ date: '2026-12-20', costMicros: 0 })
    expect(summary.tokenCostMicros).toBe(173_450)
    expect(summary.imageTasks).toHaveLength(1)
    expect(summary.imageTasks[0]).toMatchObject({
      id: 'img_today',
      imageCount: 2,
      chargeMicros: 200_000,
    })
    // 7 天前的记录不再出现在账户页，清理任务会删除超期任务与图片明细
    expect(summary.calls.some((call) => call.id === 'c_old')).toBe(false)
    const pruned = await pruneOldUsageRecords(db, { now })
    expect(pruned.modelCalls).toBeGreaterThanOrEqual(1)
    expect(pruned.imageJobs).toBe(1)
    expect(await db.get(COLLECTIONS.modelCalls, 'c_old')).toBeNull()
    expect(await db.get(COLLECTIONS.modelCalls, 'img_today')).not.toBeNull()
    expect(await db.get(COLLECTIONS.imageJobs, 'img_old')).toBeNull()
  })
})
