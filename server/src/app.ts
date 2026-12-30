import { fileURLToPath } from 'node:url'
import { Hono } from 'hono'
import { cors } from 'hono/cors'
import { bodyLimit } from 'hono/body-limit'
import type { ContentfulStatusCode } from 'hono/utils/http-status'
import { serveStatic } from '@hono/node-server/serve-static'
import type { AppConfig } from './config.js'
import type { Database } from './db.js'
import { ApiError, errorBody } from './lib/errors.js'
import { RateLimiter } from './middleware/rate-limit.js'
import type { EmailSender } from './services/email-code.js'
import { adminRoutes } from './routes/admin.js'
import { authRoutes } from './routes/auth.js'
import { deviceRoutes } from './routes/devices.js'
import { fileRoutes } from './routes/files.js'
import { freeTokenRoutes } from './routes/free-tokens.js'
import { groupRoutes } from './routes/groups.js'
import { contactRoutes } from './routes/contacts.js'
import { healthRoutes } from './routes/health.js'
import { feedbackRoutes } from './routes/feedback.js'
import { meRoutes } from './routes/me.js'
import { siteRoutes } from './routes/site.js'
import { updateRoutes } from './routes/updates.js'
import { localModelRoutes } from './routes/local-models.js'
import { apiModelRoutes } from './routes/api-models.js'
import { payRoutes } from './routes/pay.js'
import { fileBedRoutes } from './routes/file-bed.js'

export type CreateAppDeps = {
  config: AppConfig
  db: Database
  limiter?: RateLimiter
  sender?: EmailSender
}

const PUBLIC_DIR = fileURLToPath(new URL('../public', import.meta.url))

export function createApp(deps: CreateAppDeps) {
  const { config, db } = deps
  const limiter = deps.limiter ?? new RateLimiter()
  const app = new Hono()

  app.use(
    '*',
    cors({
      origin: (origin) => {
        if (config.corsOrigins.length === 0) return '*'
        return config.corsOrigins.includes(origin) ? origin : null
      },
      allowMethods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
      allowHeaders: ['Content-Type', 'Authorization', 'X-Device-Id', 'X-Release-Token'],
      maxAge: 86400,
    }),
  )

  // /api/me/files POST 走二进制上传，由单次上传上限自己限制；其余接口仍限 1MB
  app.use('*', async (c, next) => {
    if (c.req.method === 'POST' && c.req.path === '/api/me/files') return next()
    if (c.req.path.startsWith('/v1/server-models/')) return next()
    if (c.req.method === 'POST' && c.req.path === '/api/ai/images/generate') return next()
    if (
      c.req.method === 'POST' &&
      (c.req.path === '/api/ai/images/webhook' || c.req.path.startsWith('/api/ai/images/webhook/'))
    ) {
      return next()
    }
    if (c.req.method === 'POST' && c.req.path === '/api/file-bed/upload') return next()
    const limit = bodyLimit({
      maxSize: 1024 * 1024,
      onError: (c) => c.json(errorBody('payload_too_large', '请求体过大'), 413),
    })
    return limit(c, next)
  })

  app.route('/', healthRoutes(config))
  app.route('/', siteRoutes({ config, db }))
  app.route('/', authRoutes({ db, config, limiter, sender: deps.sender }))
  app.route('/', meRoutes({ db, config }))
  app.route('/', fileRoutes({ db, config }))
  app.route('/', groupRoutes({ db, config }))
  app.route('/', contactRoutes({ db, config }))
  app.route('/', deviceRoutes({ db, config, limiter }))
  app.route('/', feedbackRoutes({ db, config, limiter }))
  app.route('/', updateRoutes({ db, config }))
  app.route('/', localModelRoutes({ db }))
  app.route('/', freeTokenRoutes({ db }))
  app.route('/', apiModelRoutes({ db, config }))
  app.route('/', payRoutes({ db, config }))
  app.route('/', fileBedRoutes({ db, config }))
  app.route('/', adminRoutes({ db, config }))

  // 静态页的 HTML/JS 每次向服务端校验（Cache-Control: no-cache），避免部署新
  // app.js 后浏览器长期拿缓存的旧脚本导致新标签页空白
  app.use('/admin/*', async (c, next) => {
    c.header('Cache-Control', 'no-cache')
    await next()
  })
  app.use('/home/*', async (c, next) => {
    c.header('Cache-Control', 'no-cache')
    await next()
  })
  app.use('/login/*', async (c, next) => {
    c.header('Cache-Control', 'no-cache')
    await next()
  })
  app.use('/groups/*', async (c, next) => {
    c.header('Cache-Control', 'no-cache')
    await next()
  })

  // 项目主页与后台管理页（纯静态，无构建）
  app.get('/', serveStatic({ root: PUBLIC_DIR, path: 'home/index.html' }))
  app.get('/home', (c) => c.redirect('/home/'))
  app.use('/home/*', serveStatic({ root: PUBLIC_DIR }))
  app.get('/admin', (c) => c.redirect('/admin/'))
  app.use('/admin/*', serveStatic({ root: PUBLIC_DIR }))
  app.get('/login', (c) => c.redirect('/login/'))
  app.use('/login/*', serveStatic({ root: PUBLIC_DIR }))
  app.get('/groups', (c) => c.redirect('/groups/'))
  app.use('/groups/*', serveStatic({ root: PUBLIC_DIR }))

  app.notFound((c) => {
    if (c.req.path.startsWith('/api/') || c.req.path.startsWith('/v1/')) {
      return c.json(errorBody('not_found', '接口不存在'), 404)
    }
    return c.text('Not Found', 404)
  })

  app.onError((err, c) => {
    if (err instanceof ApiError) {
      return c.json(errorBody(err.code, err.message), err.status as ContentfulStatusCode)
    }
    console.error('[error]', err)
    return c.json(errorBody('internal_error', '服务器内部错误'), 500)
  })

  return app
}
