import { Hono } from 'hono'
import type { AppConfig } from '../config.js'
import type { Database } from '../db.js'
import { getUpdatePolicy, summarizePolicyForSite } from '../services/update-policy.js'

export function siteRoutes(deps: { config: AppConfig; db: Database }) {
  const { config, db } = deps
  const app = new Hono()

  app.get('/api/site/meta', async (c) => {
    const bv = config.siteBilibiliBv
    let latestVersion: string | null = null
    let minVersion: string | null = null
    let releaseNotes: string | null = null
    try {
      const summary = summarizePolicyForSite(await getUpdatePolicy(db))
      latestVersion = summary.latestVersion
      minVersion = summary.minVersion
      releaseNotes = summary.releaseNotes
    } catch (err) {
      // 策略读取失败不得影响主页加载，回落环境变量配置
      console.error('[site/meta] 读取更新策略失败', err)
    }
    const version = latestVersion ?? (config.siteVersion || null)
    return c.json({
      name: config.siteName,
      description: config.siteDescription,
      siteUrl: config.publicSiteUrl,
      apiUrl: config.publicApiUrl,
      version,
      latestVersion,
      minVersion,
      releaseNotes,
      downloadUrl: config.publicDlUrl || null,
      bilibili: {
        bv: bv || null,
        url: config.siteBilibiliUrl || (bv ? `https://www.bilibili.com/video/${bv}` : null),
        embedUrl: bv ? `https://player.bilibili.com/player.html?bvid=${bv}&page=1` : null,
      },
    })
  })
  return app
}
