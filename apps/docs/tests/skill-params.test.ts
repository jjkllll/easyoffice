import { describe, expect, it } from 'vitest'
import { SIZE_LADDER, resolveDocsSkill, resolveTarget } from '../src/renderer/macros/skill-params'

describe('resolveTarget', () => {
  it('reads a heading level from the sentence', () => {
    expect(resolveTarget('把一级标题放大一点', false)).toEqual({
      nodeType: 'docHeading',
      headingLevel: 1,
    })
    expect(resolveTarget('二级标题改成黑体', false)).toEqual({
      nodeType: 'docHeading',
      headingLevel: 2,
    })
  })

  it('prefers an explicit selection phrase, then the document', () => {
    expect(resolveTarget('把选中的文字设成宋体', true)).toEqual({ scope: 'selection' })
    expect(resolveTarget('把选中的文字设成宋体', false)).toEqual({ scope: 'document' })
  })
})

describe('resolveDocsSkill — 字号', () => {
  it('turns 标题放大一点 into one ladder step up', () => {
    const resolved = resolveDocsSkill('docs.set-size', '把标题放大一点', {
      hasSelection: false,
      currentSizePt: 16,
    })
    expect(resolved.ops).toEqual([
      { op: 'setFont', target: { nodeType: 'docHeading', headingLevel: 1 }, fontSize: 18 },
    ])
    expect(resolved.explanation).toContain('16pt → 18pt')
  })

  it('treats 大两号 as two steps', () => {
    const one = resolveDocsSkill('docs.set-size', '大一点', {
      hasSelection: false,
      currentSizePt: 12,
    })
    const two = resolveDocsSkill('docs.set-size', '大两号', {
      hasSelection: false,
      currentSizePt: 12,
    })
    // ladder: 12 → 14 (one step) → 15 (two steps)
    expect(one.ops[0]?.fontSize).toBe(14)
    expect(two.ops[0]?.fontSize).toBe(15)
  })

  it('clamps at the top of the ladder instead of failing', () => {
    const top = SIZE_LADDER[SIZE_LADDER.length - 1]!
    const resolved = resolveDocsSkill('docs.set-size', '再大一点', {
      hasSelection: false,
      currentSizePt: top,
    })
    expect(resolved.ops[0]?.fontSize).toBe(top)
  })

  it('reads a named Chinese size and an explicit pt value', () => {
    expect(
      resolveDocsSkill('docs.set-size', '正文设成小四', { hasSelection: false }).ops[0]?.fontSize,
    ).toBe(12)
    expect(
      resolveDocsSkill('docs.set-size', '字号 18', { hasSelection: false }).ops[0]?.fontSize,
    ).toBe(18)
  })

  it('asks instead of guessing when nothing identifies a size', () => {
    const resolved = resolveDocsSkill('docs.set-size', '把字号改一下', { hasSelection: false })
    expect(resolved.ops).toEqual([])
    expect(resolved.needsInput?.[0]?.name).toBe('size')
  })
})

describe('resolveDocsSkill — 字体与行距', () => {
  it('maps a known family and asks for an unknown one', () => {
    expect(
      resolveDocsSkill('docs.set-font', '正文改成宋体', { hasSelection: false }).ops[0],
    ).toMatchObject({ op: 'setFont', fontFamily: '宋体' })
    expect(
      resolveDocsSkill('docs.set-font', '换成好看点的字体', { hasSelection: false }).needsInput?.[0]
        ?.name,
    ).toBe('font')
  })

  it('reads 1.5 倍 / 双倍 / 单倍 spacing', () => {
    expect(
      resolveDocsSkill('docs.set-spacing', '1.5 倍行距', { hasSelection: false }).ops[0],
    ).toMatchObject({ op: 'setParagraphFormat', lineSpacing: 1.5 })
    expect(
      resolveDocsSkill('docs.set-spacing', '双倍行距', { hasSelection: false }).ops[0],
    ).toMatchObject({ lineSpacing: 2 })
    expect(
      resolveDocsSkill('docs.set-spacing', '行距调一下', { hasSelection: false }).needsInput?.[0]
        ?.name,
    ).toBe('spacing')
  })
})
