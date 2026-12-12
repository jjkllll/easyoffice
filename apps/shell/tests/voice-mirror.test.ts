import { describe, expect, it } from 'vitest'
import { chooseRoute, proxiedUrl, routeUrl } from '../src/main/voice-mirror'

describe('download route choice', () => {
  const URL_ = 'https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/x.tar.bz2'

  it('prefers the faster route', () => {
    expect(chooseRoute('auto', { github: 3000, cn: 120 })).toBe('cn')
    expect(chooseRoute('auto', { github: 90, cn: 800 })).toBe('github')
  })

  it('falls back when a route cannot answer', () => {
    expect(chooseRoute('auto', { github: null, cn: 120 })).toBe('cn')
    expect(chooseRoute('auto', { github: 90, cn: null })).toBe('github')
    // nothing reachable: try the official host and let the download report it
    expect(chooseRoute('auto', { github: null, cn: null })).toBe('github')
  })

  it('honours an explicit choice', () => {
    expect(chooseRoute('github', { github: null, cn: 10 })).toBe('github')
    expect(chooseRoute('cn', { github: 10, cn: null })).toBe('cn')
  })

  it('prefixes the proxy for the mirrored route', () => {
    expect(proxiedUrl(URL_)).toBe(`https://gh-proxy.com/${URL_}`)
    expect(routeUrl(URL_, 'github')).toBe(URL_)
    expect(routeUrl(URL_, 'cn')).toBe(`https://gh-proxy.com/${URL_}`)
  })
})
