import { Hono } from 'hono'
import { z } from 'zod'
import type { AppConfig } from '../config.js'
import type { Database } from '../db.js'
import { Errors } from '../lib/errors.js'
import { parseJson } from '../lib/validate.js'
import { getAuth, requireSession } from '../middleware/auth.js'
import {
  MAX_RECHARGE_FEN,
  MIN_RECHARGE_FEN,
  createRechargeOrder,
  getRechargeOrderStatus,
  handleWechatNotify,
} from '../services/pay.js'

const rechargeOrderSchema = z.object({
  amountYuan: z
    .number()
    .min(0.01, '充值金额至少 0.01 元')
    .max(1000, '单次充值金额不能超过 1000 元'),
})

export function payRoutes(deps: { db: Database; config: AppConfig }) {
  const { db, config } = deps
  const app = new Hono()
  const session = requireSession(db, config)

  app.post('/api/pay/wechat/order', session, async (c) => {
    if (!config.wechatPay.enabled)
      throw Errors.badRequest('wechat_pay_not_configured', '微信支付尚未配置，暂时无法充值')
    const auth = getAuth(c)
    const body = await parseJson(c, rechargeOrderSchema)
    const amountFen = Math.round(body.amountYuan * 100)
    if (amountFen < MIN_RECHARGE_FEN || amountFen > MAX_RECHARGE_FEN) {
      throw Errors.badRequest('invalid_request', '充值金额不在允许范围内')
    }
    const order = await createRechargeOrder(db, config, { userId: auth.user._id, amountFen })
    return c.json({ ok: true, ...order })
  })

  app.get('/api/pay/wechat/order/:id', session, async (c) => {
    const auth = getAuth(c)
    const status = await getRechargeOrderStatus(db, config, {
      userId: auth.user._id,
      orderId: c.req.param('id'),
    })
    return c.json({ ok: true, ...status })
  })

  // WeChat Pay asynchronous notification: no session, verified by platform signature + APIv3 key.
  app.post('/api/pay/wechat/notify', async (c) => {
    if (!config.wechatPay.enabled) {
      return c.json({ code: 'FAIL', message: '微信支付未配置' }, 500)
    }
    const body = await c.req.text()
    try {
      const result = await handleWechatNotify(
        db,
        config,
        {
          'wechatpay-signature': c.req.header('wechatpay-signature'),
          'wechatpay-timestamp': c.req.header('wechatpay-timestamp'),
          'wechatpay-nonce': c.req.header('wechatpay-nonce'),
          'wechatpay-serial': c.req.header('wechatpay-serial'),
        },
        body,
      )
      if (!result.ok) return c.json({ code: 'FAIL', message: result.message }, 500)
      return c.json({ code: 'SUCCESS', message: result.message })
    } catch (err) {
      console.error('[pay] 微信支付通知处理失败：', err)
      return c.json({ code: 'FAIL', message: '通知处理失败' }, 500)
    }
  })

  return app
}
