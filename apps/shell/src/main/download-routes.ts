/**
 * Shared download-route selection.
 *
 * The same GitHub release asset (or Hugging Face file) can be fetched from the
 * origin or from a mirror. 'auto' samples each candidate with a short ranged
 * request and prefers the highest throughput: a domestic network lands on a
 * mirror, a foreign network lands on the origin. Callers use the ranked list
 * for fallback as well.
 */

export type DownloadRoute = {
  label: string
  url: string
}

export type SpeedProbeOptions = {
  timeoutMs?: number
  sampleBytes?: number
}

/** Public proxies that mirror https://github.com/... URLs (release assets included). */
export const GITHUB_MIRROR_PREFIXES: ReadonlyArray<{ name: string; prefix: string }> = [
  { name: 'gh-proxy.org', prefix: 'https://gh-proxy.org/' },
  { name: 'gh-proxy.com', prefix: 'https://gh-proxy.com/' },
  { name: 'ghproxy.net', prefix: 'https://ghproxy.net/' },
  { name: 'ghfast.top', prefix: 'https://ghfast.top/' },
  { name: 'mirror.ghproxy.com', prefix: 'https://mirror.ghproxy.com/' },
]

/** Backend-hosted files get just their own URL; GitHub assets also get mirrors. */
export function releaseDownloadRoutes(url: string): DownloadRoute[] {
  if (!/^https?:\/\//i.test(url)) return []
  let host: string
  try {
    host = new URL(url).hostname.toLowerCase()
  } catch {
    return []
  }
  if (host === 'github.com' || host === 'www.github.com') return githubDownloadRoutes(url)
  return [{ label: '下载源', url }]
}

/** Origin first, then each mirror, for a GitHub URL. */
export function githubDownloadRoutes(url: string): DownloadRoute[] {
  if (!/^https?:\/\//i.test(url)) return []
  return [
    { label: '国际源（GitHub）', url },
    ...GITHUB_MIRROR_PREFIXES.map(({ name, prefix }) => ({
      label: '国内镜像（' + name + '）',
      url: prefix + url,
    })),
  ]
}

/** Hugging Face file routes: domestic hf-mirror first, then the origin. */
export function huggingFaceDownloadRoutes(repo: string, remotePath: string): DownloadRoute[] {
  const encoded = remotePath
    .split('/')
    .map((part) => encodeURIComponent(part))
    .join('/')
  const path = '/' + repo + '/resolve/main/' + encoded
  return [
    { label: '国内镜像（hf-mirror）', url: 'https://hf-mirror.com' + path },
    { label: '国际源（HuggingFace）', url: 'https://huggingface.co' + path },
  ]
}

/** Bytes/second of a short ranged read, 0 when the route does not answer. */
export async function sampleDownloadSpeed(
  url: string,
  options: SpeedProbeOptions = {},
): Promise<number> {
  const timeoutMs = options.timeoutMs ?? 4000
  const sampleBytes = options.sampleBytes ?? 131072
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  const started = Date.now()
  let bytes = 0
  try {
    const res = await fetch(url, {
      redirect: 'follow',
      signal: controller.signal,
      headers: { Range: 'bytes=0-' + Math.max(0, sampleBytes - 1) },
    })
    if (res.ok && res.body) {
      const reader = res.body.getReader()
      while (bytes < sampleBytes) {
        const { done, value } = await reader.read()
        if (done) break
        bytes += value.byteLength
      }
      await reader.cancel().catch(() => undefined)
    } else {
      await res.body?.cancel().catch(() => undefined)
    }
  } catch {
    // timeout abort: bytes read so far still count
  } finally {
    clearTimeout(timer)
  }
  const seconds = Math.max(0.05, (Date.now() - started) / 1000)
  return bytes > 0 ? bytes / seconds : 0
}

/**
 * Rank routes by measured throughput (fastest first). Routes that failed the
 * probe are dropped unless none of them answered, in which case the original
 * order is returned so the caller still has a chance to fetch.
 */
export async function rankRoutesBySpeed(
  routes: DownloadRoute[],
  probe: (url: string) => Promise<number> = sampleDownloadSpeed,
): Promise<DownloadRoute[]> {
  if (routes.length <= 1) return routes.slice()
  const probed = await Promise.all(
    routes.map(async (route) => ({ route, speed: await probe(route.url).catch(() => 0) })),
  )
  const reachable = probed.filter((item) => item.speed > 0)
  if (reachable.length === 0) return routes.slice()
  return reachable.sort((a, b) => b.speed - a.speed).map((item) => item.route)
}
