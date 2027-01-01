import { describe, expect, it } from 'vitest'
import { normalizePrintToolInput, parsePrintIntent } from '../src/renderer/print-intent'

const ctx = { pageCount: 5, currentPage: 2 }

function requestOf(text: string, context = ctx) {
  const parsed = parsePrintIntent(text, context)
  expect(parsed?.kind).toBe('request')
  if (parsed?.kind !== 'request') throw new Error('not a request')
  return parsed.request
}

describe('natural-language print intent', () => {
  it('prints page one from “把第一页打印”', () => {
    const request = requestOf('把第一页打印')
    expect(request.pages).toEqual([1])
    expect(request.copies).toBe(1)
  })

  it('parses “打印2，4页两张” as pages 2 and 4, two copies', () => {
    const parsed = parsePrintIntent('打印2，4页两张', ctx)
    expect(parsed?.kind).toBe('request')
    if (parsed?.kind !== 'request') return
    expect(parsed.request.pages).toEqual([2, 4])
    expect(parsed.request.copies).toBe(2)
    expect(parsed.explanation).toContain('第2、4页')
    expect(parsed.explanation).toContain('2份')
  })

  it('parses copies, duplex and ranges', () => {
    expect(requestOf('打印第一页两份')).toMatchObject({ pages: [1], copies: 2 })
    expect(requestOf('双面打印第3到5页两份')).toMatchObject({
      pages: [3, 4, 5],
      copies: 2,
      duplex: 'longEdge',
    })
    expect(requestOf('打印第1-3,5页').pages).toEqual([1, 2, 3, 5])
  })

  it('resolves current, first, last and parity pages from context', () => {
    expect(requestOf('打印当前页').pages).toEqual([2])
    expect(requestOf('打印前3页').pages).toEqual([1, 2, 3])
    expect(requestOf('打印最后2页').pages).toEqual([4, 5])
    expect(requestOf('打印偶数页').pages).toEqual([2, 4])
    expect(requestOf('打印奇数页').pages).toEqual([1, 3, 5])
    expect(requestOf('打印所有页').pages).toBe('all')
  })

  it('clarifies ambiguous page counts and rejects non-print requests', () => {
    expect(parsePrintIntent('打印2页', ctx)?.kind).toBe('clarify')
    expect(parsePrintIntent('打印两张', ctx)?.kind).toBe('clarify')
    expect(parsePrintIntent('打印成PDF', ctx)).toBeNull()
    expect(parsePrintIntent('打印预览', ctx)).toBeNull()
    expect(parsePrintIntent('把标题加粗', ctx)).toBeNull()
  })

  it('reports out-of-range pages instead of printing everything', () => {
    expect(parsePrintIntent('打印第6页', ctx)?.kind).toBe('error')
    expect(parsePrintIntent('打印最后6页', ctx)?.kind).toBe('error')
  })

  it('normalizes AI tool input and keeps explicit copies', () => {
    const parsed = normalizePrintToolInput({ pages: '2,4页两张' }, ctx)
    expect(parsed).toMatchObject({
      kind: 'request',
      request: { pages: [2, 4], copies: 2, duplex: 'simplex', collate: true },
    })
    const explicit = normalizePrintToolInput({ pages: [2, 4], copies: 1 }, ctx)
    expect(explicit).toMatchObject({
      kind: 'request',
      request: { pages: [2, 4], copies: 1 },
    })
    expect(normalizePrintToolInput({ pages: [6] }, ctx).kind).toBe('error')
  })
})
