import { describe, expect, it } from 'vitest'
import { computeImageSize, imageDimensions, imageResolutionTier } from '../src/image-output-size'

describe('image output size helpers', () => {
  it('derives WxH from long-edge resolution and aspect ratio', () => {
    expect(imageDimensions(1024, '16:9')).toEqual({ width: 1024, height: 576 })
    expect(imageDimensions(1024, '9:16')).toEqual({ width: 576, height: 1024 })
    expect(computeImageSize(2048, '4:3')).toBe('2048x1536')
  })

  it('maps pixel resolutions to Gemini tiers', () => {
    expect(imageResolutionTier(1024)).toBe('1K')
    expect(imageResolutionTier(2048)).toBe('2K')
    expect(imageResolutionTier(4096)).toBe('4K')
  })
})
