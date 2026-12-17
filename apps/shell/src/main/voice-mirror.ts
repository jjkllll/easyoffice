/**
 * Route selection for the speech-model downloads.
 *
 * The same weights exist on three routes: the GitHub release asset (fast from
 * outside China), a public GitHub proxy (slow but reachable in China), and for
 * some models a ModelScope repository holding only the runtime (int8) files
 * (fast domestically). 'auto' samples each route with a ranged request and
 * prefers the one with the highest throughput, so a domestic network lands on
 * ModelScope and a foreign one lands on GitHub — the user never has to know
 * which side of the wall they are on.
 */
import type { VoiceDownloadSource } from '@easyoffice/ai-provider'

/** Public proxy that mirrors github.com (release assets included). */
export const CN_GITHUB_PROXY = 'https://gh-proxy.com/'

const ROUTE_TTL_MS = 10 * 60_000
/** bytes read per route while comparing throughput */
const SPEED_SAMPLE_BYTES = 262_144
const SPEED_TIMEOUT_MS = 4_000

export type DownloadRoute = 'github' | 'cn'
/** A route that can actually be fetched: the archive routes plus the mirror. */
export type VoiceRoute = DownloadRoute | 'modelscope'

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

/** The URL actually fetched for a GitHub-hosted archive. */
export function routeUrl(archiveUrl: string, route: DownloadRoute): string {
  return route === 'cn' ? proxiedUrl(archiveUrl) : archiveUrl
}

/**
 * Sample a route: read up to SPEED_SAMPLE_BYTES and return bytes/second, or
 * null when nothing arrived. A HEAD probe only measures latency — GitHub
 * answers HEAD quickly while its body trickles at ~0.02 MB/s — so throughput
 * is what the choice is based on.
 */
async function sampleSpeed(url: string): Promise<number | null> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), SPEED_TIMEOUT_MS)
  const started = Date.now()
  let bytes = 0
  try {
    const res = await fetch(url, {
      redirect: 'follow',
      signal: controller.signal,
      headers: { Range: `bytes=0-${SPEED_SAMPLE_BYTES - 1}` },
    })
    if (res.ok && res.body) {
      const reader = res.body.getReader()
      while (bytes < SPEED_SAMPLE_BYTES) {
        const { done, value } = await reader.read()
        if (done) break
        bytes += value.byteLength
      }
      await reader.cancel().catch(() => undefined)
    }
  } catch {
    // the timeout abort lands here; the bytes read so far still count
  } finally {
    clearTimeout(timer)
  }
  const seconds = Math.max(0.05, (Date.now() - started) / 1000)
  return bytes > 0 ? bytes / seconds : null
}

interface CachedRoute {
  key: string
  at: number
  route: VoiceRoute
  probe: RouteProbe | null
}

let cached: CachedRoute | null = null
let lastProbeValue: RouteProbe | null = null

export interface VoiceRouteRequest {
  archiveUrl: string
  /** first mirror file's URL, when the model has a ModelScope mirror */
  mirrorProbeUrl?: string
  source: VoiceDownloadSource
}

/**
 * Decide which route downloads a model. 'github' forces the origin, 'cn' means
 * "domestic": the ModelScope mirror when the model has one, else the proxy.
 * 'auto' samples all available routes and keeps the fastest.
 */
export async function resolveVoiceRoute(
  request: VoiceRouteRequest,
): Promise<{ route: VoiceRoute; probe: RouteProbe | null }> {
  const { archiveUrl, mirrorProbeUrl, source } = request
  if (source !== 'auto') {
    const route: VoiceRoute = source === 'cn' ? (mirrorProbeUrl ? 'modelscope' : 'cn') : 'github'
    return { route, probe: null }
  }
  const key = `${archiveUrl}|${mirrorProbeUrl ? 'mirror' : ''}`
  if (cached && cached.key === key && Date.now() - cached.at < ROUTE_TTL_MS) {
    return { route: cached.route, probe: cached.probe }
  }
  const [githubSpeed, cnSpeed, mirrorSpeed] = await Promise.all([
    sampleSpeed(archiveUrl),
    sampleSpeed(proxiedUrl(archiveUrl)),
    mirrorProbeUrl ? sampleSpeed(mirrorProbeUrl) : Promise.resolve(null),
  ])
  const probe: RouteProbe = {
    github: githubSpeed === null ? null : Math.round(githubSpeed),
    cn: cnSpeed === null ? null : Math.round(cnSpeed),
  }
  const candidates: { route: VoiceRoute; speed: number | null }[] = [
    { route: 'github', speed: githubSpeed },
    { route: 'cn', speed: cnSpeed },
    ...(mirrorProbeUrl ? [{ route: 'modelscope' as const, speed: mirrorSpeed }] : []),
  ]
  const best = candidates
    .filter((c) => c.speed !== null)
    .sort((a, b) => (b.speed ?? 0) - (a.speed ?? 0))[0]
  const route: VoiceRoute = best?.route ?? 'github'
  cached = { key, at: Date.now(), route, probe }
  lastProbeValue = probe
  return { route, probe }
}

/** Latency/speed values of the last auto probe (shown by the pane). */
export function lastProbe(): RouteProbe | null {
  return lastProbeValue
}
