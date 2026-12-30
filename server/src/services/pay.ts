import type { AppConfig } from '../config.js'
import { COLLECTIONS, type Database } from '../db.js'
import { randomId } from '../lib/crypto.js'
import { ApiError, Errors } from '../lib/errors.js'
import { creditBalance, creditBalanceInTx, getBalanceMicros } from './billing.js'
import { createWechatPayClient, type WechatPayClient } from './wechat-pay.js'

export const ORDER_TTL_MS = 30 * 60_000
export const MIN_RECHARGE_FEN = 1
export const MAX_RECHARGE_FEN = 100_000
/** 1 yuan = 1,000,000 micro-yuan; 1 fen = 10,000 micro-yuan */
export const MICROS_PER_FEN = 10_000

export type RechargeOrderDoc = {
  _id: string
  outTradeNo: string
  userId: string
  amountFen: number
  amountMicros: number
  status: 'pending' | 'paid' | 'closed' | 'failed'
  codeUrl?: string
  transactionId?: string
  createdAt: Date
  updatedAt: Date
  expiresAt: Date
  paidAt?: Date
}

const queriedAt = new Map<string, number>()

function clientOf(config: AppConfig, override?: WechatPayClient): WechatPayClient {
  return override ?? createWechatPayClient(config.wechatPay)
}

function newOutTradeNo(): string {
  const random = randomId('x').replace(/^x_/, '').slice(0, 8).toUpperCase()
  return `EO${Date.now().toString(36).toUpperCase()}${random}`
}

export async function createRechargeOrder(
  db: Database,
  config: AppConfig,
  input: { userId: string; amountFen: number },
  clientOverride?: WechatPayClient,
): Promise<{
  orderId: string
  amountFen: number
  amountMicros: number
  codeUrl: string
  expiresAt: string
}> {
  if (!Number.isInteger(input.amountFen) || input.amountFen < MIN_RECHARGE_FEN) {
    throw Errors.badRequest('invalid_request', '充值金额至少 0.01 元')
  }
  if (input.amountFen > MAX_RECHARGE_FEN) {
    throw Errors.badRequest('invalid_request', '单次充值金额过大')
  }
  const client = clientOf(config, clientOverride)
  if (!client.configured) {
    throw new ApiError(400, 'wechat_pay_not_configured', '微信支付尚未配置，暂时无法充值')
  }
  const now = new Date()
  const outTradeNo = newOutTradeNo()
  const amountMicros = input.amountFen * MICROS_PER_FEN
  const order: RechargeOrderDoc = {
    _id: outTradeNo,
    outTradeNo,
    userId: input.userId,
    amountFen: input.amountFen,
    amountMicros,
    status: 'pending',
    createdAt: now,
    updatedAt: now,
    expiresAt: new Date(now.getTime() + ORDER_TTL_MS),
  }
  let codeUrl = ''
  try {
    const result = await client.createNativeOrder({
      outTradeNo,
      description: config.wechatPay.description || 'EasyOffice 账户充值',
      amountFen: input.amountFen,
    })
    codeUrl = result.codeUrl
  } catch (err) {
    order.status = 'failed'
    await db.insert(COLLECTIONS.orders, order).catch(() => undefined)
    throw err
  }
  order.codeUrl = codeUrl
  await db.insert(COLLECTIONS.orders, order)
  return {
    orderId: outTradeNo,
    amountFen: input.amountFen,
    amountMicros,
    codeUrl,
    expiresAt: order.expiresAt.toISOString(),
  }
}

async function fulfillOrder(
  db: Database,
  order: RechargeOrderDoc,
  transactionId: string,
  paidFen: number,
): Promise<boolean> {
  if (!Number.isFinite(paidFen) || paidFen !== order.amountFen) {
    console.warn(
      '[pay] 订单金额不匹配：',
      order.outTradeNo,
      'expected',
      order.amountFen,
      'got',
      paidFen,
    )
    return false
  }
  // Ledger + order status commit in one transaction; the ledger ref makes callbacks idempotent.
  return db.transaction(async (tx) => {
    const latest = await tx.get<RechargeOrderDoc>(COLLECTIONS.orders, order._id)
    if (!latest) return false
    if (latest.status === 'paid') {
      if (latest.transactionId && latest.transactionId !== transactionId) {
        console.warn('[pay] 已支付订单收到不同的微信支付单号：', latest.outTradeNo)
      }
      return true
    }
    if (latest.amountFen !== paidFen) return false
    const paidAt = new Date()
    const credit = await creditBalanceInTx(tx, {
      userId: latest.userId,
      amountMicros: latest.amountMicros,
      kind: 'recharge',
      refType: 'order',
      refId: latest.outTradeNo,
      note: `微信充值 ¥${(latest.amountFen / 100).toFixed(2)}`,
    })
    await tx.update(COLLECTIONS.orders, latest._id, {
      status: 'paid',
      transactionId,
      paidAmountFen: paidFen,
      ledgerId: credit.ledgerId,
      creditedAt: paidAt,
      paidAt,
      updatedAt: paidAt,
    })
    return true
  })
}

async function markOrderClosed(
  db: Database,
  order: RechargeOrderDoc,
  status: 'closed' | 'failed',
): Promise<void> {
  // Conditional update: never overwrite an order that a concurrent callback already marked paid.
  await db.updateWhere(
    COLLECTIONS.orders,
    { _id: order._id, status: 'pending' },
    { status, updatedAt: new Date() },
  )
}

export async function getRechargeOrderStatus(
  db: Database,
  config: AppConfig,
  input: { userId: string; orderId: string },
  clientOverride?: WechatPayClient,
): Promise<{
  status: RechargeOrderDoc['status']
  amountFen: number
  amountMicros: number
  balanceMicros: number
  paidAt?: string
  expiresAt: string
}> {
  const order = await db.get<RechargeOrderDoc>(COLLECTIONS.orders, input.orderId)
  if (!order || order.userId !== input.userId) throw Errors.notFound('订单不存在')
  let latest = order
  if (order.status === 'pending') {
    const last = queriedAt.get(order._id) ?? 0
    if (Date.now() - last > 2_000) {
      queriedAt.set(order._id, Date.now())
      const client = clientOf(config, clientOverride)
      if (client.configured) {
        try {
          const result = await client.queryOrder(order.outTradeNo)
          if (
            result.tradeState === 'SUCCESS' &&
            result.transactionId &&
            typeof result.amountTotal === 'number'
          ) {
            await fulfillOrder(db, order, result.transactionId, result.amountTotal)
          } else if (result.tradeState === 'CLOSED' || result.tradeState === 'REVOKED') {
            await markOrderClosed(db, order, 'closed')
          } else if (result.tradeState === 'PAYERROR') {
            await markOrderClosed(db, order, 'failed')
          }
        } catch (err) {
          console.warn('[pay] 查询微信订单失败：', (err as Error).message)
        }
      }
    }
    latest = (await db.get<RechargeOrderDoc>(COLLECTIONS.orders, order._id)) ?? order
  }
  return {
    status: latest.status,
    amountFen: latest.amountFen,
    amountMicros: latest.amountMicros,
    balanceMicros: await getBalanceMicros(db, latest.userId),
    ...(latest.paidAt ? { paidAt: new Date(latest.paidAt).toISOString() } : {}),
    expiresAt: new Date(latest.expiresAt).toISOString(),
  }
}

export async function handleWechatNotify(
  db: Database,
  config: AppConfig,
  headers: Record<string, string | undefined>,
  body: string,
  clientOverride?: WechatPayClient,
): Promise<{ ok: boolean; message: string }> {
  const client = clientOf(config, clientOverride)
  const notify = await client.verifyAndDecryptNotify({ headers, body })
  if (notify.tradeState !== 'SUCCESS') {
    return { ok: true, message: `忽略非成功状态：${notify.tradeState}` }
  }
  const order = await db.get<RechargeOrderDoc>(COLLECTIONS.orders, notify.outTradeNo)
  if (!order) {
    return { ok: false, message: '订单不存在' }
  }
  const paid = await fulfillOrder(db, order, notify.transactionId, notify.amountTotal)
  return paid ? { ok: true, message: '成功' } : { ok: false, message: '订单金额不匹配' }
}
