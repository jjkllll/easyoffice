import { describe, expect, it } from 'vitest'
import { matchDocsQuickIntent } from '../src/renderer/macros/quick-command'

describe('selection quick commands', () => {
  it('matches selection-only formatting only when a selection exists', () => {
    expect(matchDocsQuickIntent('把选中的文字加粗', { hasSelection: true })).toEqual({
      skillId: 'docs.text.format',
      label: '设置文字样式',
    })
    expect(matchDocsQuickIntent('把选中的文字加粗', { hasSelection: false })).toBeNull()
    expect(matchDocsQuickIntent('把这段文字改成红色', { hasSelection: true })?.skillId).toBe('docs.text.format')
    expect(matchDocsQuickIntent('把所选文字的字号改为小三', { hasSelection: true })?.skillId).toBe('docs.set-size')
    expect(matchDocsQuickIntent('把选中的文字改成黑体', { hasSelection: true })?.skillId).toBe('docs.set-font')
    expect(matchDocsQuickIntent('取消选中文字的加粗', { hasSelection: true })?.skillId).toBe('docs.text.format')
  })

  it('keeps the existing title quick commands unchanged', () => {
    expect(matchDocsQuickIntent('标题放大一档')?.skillId).toBe('docs.set-size')
    expect(matchDocsQuickIntent('标题改成红色')?.skillId).toBe('docs.text.format')
  })
})