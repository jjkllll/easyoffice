import { describe, expect, it } from 'vitest'
import { DEFAULT_CHAR_PT, DEFAULT_LINE_PT, resolveFontPt, resolveTwips } from '../src/renderer/ai/units'
import { parseFontSize } from '../src/renderer/font-sizes'

/**
 * "标题 1 级、小三、首行缩进 2 字符" is what a person writes; the ops take pt
 * and twips. These conversions are the whole difference between a request that
 * lands and one that silently formats nothing.
 */
describe('CJK size names to points', () => {
  const pt = (value: unknown) => resolveFontPt(value, (text) => parseFontSize(text, 'zh'))

  it('maps the names the ribbon offers', () => {
    expect(pt('小三')).toBe(15)
    expect(pt('小四')).toBe(12)
    expect(pt('三号')).toBe(16)
    expect(pt('小二')).toBe(18)
    expect(pt('初号')).toBe(42)
  })

  it('passes numbers and "15pt" / "15磅" through', () => {
    expect(pt(15)).toBe(15)
    expect(pt('15pt')).toBe(15)
    expect(pt('15磅')).toBe(15)
  })

  it('rejects text that is not a size', () => {
    expect(pt('很大')).toBeNull()
    expect(pt('')).toBeNull()
  })
})

describe('measurements to twips', () => {
  it('keeps bare numbers as twips (the document unit)', () => {
    expect(resolveTwips(720)).toBe(720)
  })

  it('converts physical lengths', () => {
    expect(resolveTwips('2.54cm')).toBe(1440)
    expect(resolveTwips('1in')).toBe(1440)
    expect(resolveTwips('12pt')).toBe(240)
    expect(resolveTwips('10mm')).toBe(567)
  })

  it('converts characters and lines with the default body size', () => {
    expect(resolveTwips('2字符')).toBe(DEFAULT_CHAR_PT * 20 * 2)
    expect(resolveTwips('2char')).toBe(480)
    expect(resolveTwips('1.5行')).toBe(Math.round(1.5 * DEFAULT_LINE_PT * 20))
  })

  it('returns null for text that is not a measurement', () => {
    expect(resolveTwips('适中')).toBeNull()
    expect(resolveTwips(undefined)).toBeNull()
  })
})
