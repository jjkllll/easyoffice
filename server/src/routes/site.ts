import { Hono } from 'hono'
import type { AppConfig } from '../config.js'
import type { Database } from '../db.js'
import {
  getHomeContent,
  bilibiliVideoInfo,
  DEFAULT_VERSION_LABEL,
  DEFAULT_VERSION_NOTE,
} from '../services/home-content.js'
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
    let versionLabel = DEFAULT_VERSION_LABEL
    let versionNote = DEFAULT_VERSION_NOTE
    let downloads: { id: string; name: string; url: string }[] = []
    let videos: { id: string; name: string; url: string; embedUrl: string }[] = []
    try {
      const home = await getHomeContent(db)
      versionLabel = home.versionLabel
      versionNote = home.versionNote
      downloads = home.downloads
      videos = home.videos.flatMap((video) => {
        const info = bilibiliVideoInfo(video.url)
        return info
          ? [{ id: video.id, name: video.name, url: video.url, embedUrl: info.embedUrl }]
          : []
      })
    } catch (err) {
      console.error('[site/meta] 读取主页内容失败', err)
    }
    return c.json({
      name: config.siteName,
      description: config.siteDescription,
      siteUrl: config.publicSiteUrl,
      apiUrl: config.publicApiUrl,
      version,
      versionLabel,
      versionNote,
      latestVersion,
      minVersion,
      releaseNotes,
      downloadUrl: config.publicDlUrl || null,
      downloads,
      videos,
      passwordResetEnabled: config.emailPasswordResetEnabled,
      bilibili: {
        bv: bv || null,
        url: config.siteBilibiliUrl || (bv ? `https://www.bilibili.com/video/${bv}` : null),
        embedUrl: bv ? `https://player.bilibili.com/player.html?bvid=${bv}&page=1` : null,
      },
    })
  })
  return app
}
