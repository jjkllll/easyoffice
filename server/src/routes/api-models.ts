import { Hono } from 'hono'
import type { AppConfig } from '../config.js'
import type { Database } from '../db.js'
import { Errors } from '../lib/errors.js'
import { getAuth, requireSession } from '../middleware/auth.js'
import { getApiModelsConfig, publicApiModels } from '../services/api-models.js'
import {
  authenticateGateway,
  handleImageGeneration,
  handleImageJobStatus,
  handleImageWebhook,
  proxyLlmRequest,
} from '../services/api-gateway.js'
import { getAccountBalances, getBillingSummary, getBalanceMicros } from '../services/billing.js'

export function apiModelRoutes(deps: { db: Database; config: AppConfig }) {
  const { db, config } = deps
  const app = new Hono()
  const session = requireSession(db, config)

  app.get('/api/ai/models', session, async (c) => {
    const auth = getAuth(c)
    const modelsConfig = await getApiModelsConfig(db)
    const publicModels = publicApiModels(modelsConfig, config)
    const balances = await getAccountBalances(db, auth.user._id)
    return c.json({
      ...publicModels,
      balanceMicros: balances.totalMicros,
      availableMicros: balances.availableMicros,
      heldMicros: balances.heldMicros,
      wechatPayEnabled: config.wechatPay.enabled,
      minRechargeFen: 1,
      maxRechargeFen: 100000,
    })
  })

  app.get('/api/me/billing', session, async (c) => {
    const auth = getAuth(c)
    const modelsConfig = await getApiModelsConfig(db)
    const summary = await getBillingSummary(db, auth.user._id)
    return c.json({
      ...summary,
      online: modelsConfig.online,
      wechatPayEnabled: config.wechatPay.enabled,
    })
  })

  app.post('/api/ai/images/generate', session, async (c) => {
    const auth = getAuth(c)
    const modelsConfig = await getApiModelsConfig(db)
    return handleImageGeneration(c, db, config, modelsConfig, {
      user: auth.user,
      session: auth.session,
      sessionId: auth.sessionId,
    })
  })

  app.get('/api/ai/images/jobs/:jobId', session, async (c) => {
    const auth = getAuth(c)
    return handleImageJobStatus(c, db, {
      user: auth.user,
      session: auth.session,
      sessionId: auth.sessionId,
    })
  })

  app.post('/api/ai/images/webhook', async (c) => handleImageWebhook(c, db))
  app.post('/api/ai/images/webhook/:jobId', async (c) => handleImageWebhook(c, db))

  const handleProxy = async (c: Parameters<typeof proxyLlmRequest>[0]) => {
    const auth = await authenticateGateway(c, db, config)
    const modelsConfig = await getApiModelsConfig(db)
    const modelId = c.req.param('modelId') ?? ''
    if (!modelId) throw Errors.badRequest('invalid_request', '缺少模型标识')
    return proxyLlmRequest(c, db, config, modelsConfig, auth, modelId)
  }
  app.all('/v1/server-models/:modelId', handleProxy)
  app.all('/v1/server-models/:modelId/*', handleProxy)

  return app
}
