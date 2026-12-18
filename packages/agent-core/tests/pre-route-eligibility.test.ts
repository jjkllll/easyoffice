import { describe, expect, it } from 'vitest'
import { preRouteAllowed } from '../src'

describe('preRouteAllowed', () => {
  it('allows a plain-text, enabled, non-internal turn', () => {
    expect(preRouteAllowed({ enabled: true })).toBe(true)
    expect(preRouteAllowed({ enabled: false })).toBe(false)
  })

  it('blocks attachments, images, skills, internal turns and mismatched display text', () => {
    expect(preRouteAllowed({ enabled: true, images: 1 })).toBe(false)
    expect(preRouteAllowed({ enabled: true, attachments: 2 })).toBe(false)
    expect(preRouteAllowed({ enabled: true, skills: 1 })).toBe(false)
    expect(preRouteAllowed({ enabled: true, internal: true })).toBe(false)
    expect(preRouteAllowed({ enabled: true, displayMatches: false })).toBe(false)
    expect(preRouteAllowed({ enabled: true, displayMatches: true })).toBe(true)
  })
})