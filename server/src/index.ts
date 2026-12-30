import { serve } from '@hono/node-server'
import { createApp } from './app.js'
import { loadConfig } from './config.js'
import { createDatabase, MemoryDatabase } from './db.js'
import { loadServerEnvFiles } from './lib/env-file.js'
import { createSesEmailSender } from './services/email-ses.js'
import { backfillUserSeq } from './services/auth.js'
import { startAutomationScheduler } from './services/automation.js'
import { startFileBedSweeper } from './services/file-bed.js'

// 先加载 server/.env 与 server/secrets.env（明文机密文件，勿上传 GitHub）
loadServerEnvFiles()
const config = loadConfig()
const db = createDatabase(config)
const sender = config.emailProvider === 'ses' ? createSesEmailSender(config) : undefined
const app = createApp({ config, db, sender })
const stopAutomationScheduler = startAutomationScheduler(db)
const stopFileBedSweeper = startFileBedSweeper(db, config)

// 幂等回填：给老用户补顺序号 seq / 注册 IP（失败不影响服务启动）
void backfillUserSeq(db).catch((err) => {
  console.warn('[easyoffice-server] 回填用户顺序号失败：', String((err as Error)?.message ?? err))
})

const server = serve({ fetch: app.fetch, port: config.port, hostname: config.host }, (info) => {
  console.log(
    `[easyoffice-server] http://${config.host}:${info.port} db=${config.dbDriver} email=${config.emailProvider}`,
  )
  console.log(`[easyoffice-server] 后台管理页：http://${config.host}:${info.port}/admin/`)
  if (config.adminEmails.length === 0) {
    console.warn(
      '[easyoffice-server] ADMIN_EMAILS 为空：无人可访问 /api/admin，请在 .env 配置管理员邮箱',
    )
  }
})

let closing = false
function shutdown(signal: string) {
  if (closing) return
  closing = true
  console.log(`[easyoffice-server] 收到 ${signal}，正在退出…`)
  stopAutomationScheduler()
  stopFileBedSweeper()
  if (db instanceof MemoryDatabase) db.flush()
  server.close(() => process.exit(0))
  setTimeout(() => process.exit(0), 3000).unref()
}

process.on('SIGINT', () => shutdown('SIGINT'))
process.on('SIGTERM', () => shutdown('SIGTERM'))
