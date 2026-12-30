import { describe, expect, it } from 'vitest'
import {
  githubDownloadRoutes,
  huggingFaceDownloadRoutes,
  rankRoutesBySpeed,
  releaseDownloadRoutes,
  type DownloadRoute,
} from '../src/main/download-routes'

describe('download route selection', () => {
  it('builds origin + mirror routes for GitHub assets', () => {
    const url = 'https://github.com/a/b/releases/download/x/y.zip'
    const routes = githubDownloadRoutes(url)
    expect(routes[0]).toEqual({ label: '国际源（GitHub）', url })
    expect(routes.map((route) => route.url)).toContain('https://gh-proxy.org/' + url)
    expect(routes.map((route) => route.url)).toContain('https://gh-proxy.com/' + url)
    expect(routes.length).toBeGreaterThanOrEqual(3)
    expect(githubDownloadRoutes('not-a-url')).toEqual([])
  })

  it('sends backend-hosted runtime packages straight to their own URL', () => {
    const url = 'https://easyoffice.top/easyoffice/runtimes/sd-cuda12.zip'
    expect(releaseDownloadRoutes(url)).toEqual([{ label: '下载源', url }])
    expect(
      releaseDownloadRoutes('https://github.com/a/b/releases/download/x/y.zip')[0]?.url,
    ).toContain('github.com')
    expect(releaseDownloadRoutes('not-a-url')).toEqual([])
  })

  it('builds hf-mirror + huggingface routes for model files', () => {
    const routes = huggingFaceDownloadRoutes('org/repo', 'vae/my file.safetensors')
    expect(routes).toEqual([
      {
        label: '国内镜像（hf-mirror）',
        url: 'https://hf-mirror.com/org/repo/resolve/main/vae/my%20file.safetensors',
      },
      {
        label: '国际源（HuggingFace）',
        url: 'https://huggingface.co/org/repo/resolve/main/vae/my%20file.safetensors',
      },
    ])
  })

  it('ranks fastest reachable route first and drops failed probes', async () => {
    const routes: DownloadRoute[] = [
      { label: 'slow', url: 's' },
      { label: 'dead', url: 'd' },
      { label: 'fast', url: 'f' },
    ]
    const speeds: Record<string, number> = { s: 10, d: 0, f: 100 }
    const ranked = await rankRoutesBySpeed(routes, async (url) => speeds[url] ?? 0)
    expect(ranked.map((route) => route.label)).toEqual(['fast', 'slow'])
  })

  it('keeps the original order when every probe fails', async () => {
    const routes: DownloadRoute[] = [
      { label: 'a', url: 'a' },
      { label: 'b', url: 'b' },
    ]
    expect(await rankRoutesBySpeed(routes, async () => 0)).toEqual(routes)
  })
})
