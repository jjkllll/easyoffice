/**
 * Route selection for the GitHub-hosted model archives. GitHub's release-asset
 * host is routinely unusable from a domestic connection, while a public GitHub
 * proxy serves the same bytes; 'auto' probes both (HEAD, short timeout) and
 * prefers the faster one, so a user never has to know which side of the wall
 * they are on. ModelScope-hosted models need none of this: they are domestic
 * already.
 */
import type { VoiceDownloadSource } from '@easyoffice/ai-provider'

/** Public proxy that mirrors github.com (release assets included). */
export const CN_GITHUB_PROXY = 'https://gh-proxy.com/'

const PROBE_TIMEOUT_MS = 6_000
const ROUTE_TTL_MS = 10 * 60_000

export type DownloadRoute = 'github' | 'cn'

export interface RouteProbe {
  /** milliseconds to first byte, null when the route is unreachable */
  github: number | null
  cn: number | null
}

/** The proxied spelling of a github.com URL. */
export function proxiedUrl(url: string): string {
  return url.startsWith('http') ? `${CN_GITHUB_PROXY}${url}` : url
}

/** Pure decision so the choice can be unit-tested without a network. */
export function chooseRoute(source: VoiceDownloadSource, probe: RouteProbe): DownloadRoute {
  if (source === 'github') return 'github'
  if (source === 'cn') return 'cn'
  if (probe.cn === null) return 'github'
  if (probe.github === null) return 'cn'
  return probe.cn <= probe.github ? 'cn' : 'github'
}

let cached: { at: number; route: DownloadRoute; probe: RouteProbe } | null = null

async function latency(url: string): Promise<number | null> {
  const started = Date.now()
  try {
    const response = await fetch(url, {
      method: 'HEAD',
      redirect: 'follow',
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    })
    // a 404/403 still proves the route answers; only transport failures are fatal
    return response.status < 500 ? Date.now() - started : null
  } catch {
    return null
  }
}

/** Resolves the route for one archive URL, re-probing at most every 10 minutes. */
export async function resolveDownloadRoute(
  archiveUrl: string,
  source: VoiceDownloadSource,
): Promise<{ route: DownloadRoute; probe: RouteProbe | null }> {
  if (source !== 'auto') return { route: source, probe: null }
  if (cached && Date.now() - cached.at < ROUTE_TTL_MS) {
    return { route: cached.route, probe: cached.probe }
  }
  const [github, cn] = await Promise.all([latency(archiveUrl), latency(proxiedUrl(archiveUrl))])
  const probe = { github, cn }
  const route = chooseRoute(source, probe)
  cached = { at: Date.now(), route, probe }
  return { route, probe }
}

/** The URL actually fetched for a GitHub-hosted archive. */
export function routeUrl(archiveUrl: string, route: DownloadRoute): string {
  return route === 'cn' ? proxiedUrl(archiveUrl) : archiveUrl
}

export function lastProbe(): RouteProbe | null {
  return cached?.probe ?? null
}
