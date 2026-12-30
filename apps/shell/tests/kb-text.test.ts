import { describe, expect, it } from 'vitest'
import { canonicalText, chunkText, lexSimilarity, sha256Hex } from '../src/main/kb/text'

describe('canonicalText', () => {
  it('folds BOM/CRLF, trims line-end spaces and leading/trailing blank lines', () => {
    const text = '\uFEFF  \r\n标题  \r\n\r\n正文\t \r\n\r\n'
    expect(canonicalText(text)).toBe('标题\n\n正文')
  })
  it('keeps internal indentation and blank lines', () => {
    expect(canonicalText('a  \n  b\n\nc')).toBe('a\n  b\n\nc')
  })
})

describe('chunkText', () => {
  it('keeps a short document as one chunk with an exact slice and hash', () => {
    const text = '很短的一段文本。'
    const chunks = chunkText(text)
    expect(chunks).toHaveLength(1)
    expect(chunks[0]).toMatchObject({ ord: 0, start: 0, end: text.length, text })
    expect(chunks[0]!.textHash).toBe(sha256Hex(text))
  })

  it('splits long documents into bounded overlapping chunks that cover every character', () => {
    const paragraph = '知识库需要自动收录文件并防止重复录入。我们使用嵌入向量检索相关段落。'.repeat(3) + '\n\n'
    const text = paragraph.repeat(20)
    const chunks = chunkText(text)
    expect(chunks.length).toBeGreaterThan(1)
    let coveredTo = 0
    chunks.forEach((chunk, index) => {
      expect(chunk.ord).toBe(index)
      expect(chunk.end - chunk.start).toBeLessThanOrEqual(1000)
      expect(chunk.text).toBe(text.slice(chunk.start, chunk.end))
      if (index === 0) expect(chunk.start).toBe(0)
      else {
        const previous = chunks[index - 1]!
        expect(chunk.start).toBeLessThan(previous.end)
        expect(previous.end - chunk.start).toBeLessThanOrEqual(120)
        expect(chunk.start).toBeGreaterThan(previous.start)
      }
      expect(chunk.start).toBeLessThanOrEqual(coveredTo)
      coveredTo = Math.max(coveredTo, chunk.end)
    })
    expect(chunks[chunks.length - 1]!.end).toBe(text.length)
    for (const chunk of chunks) {
      expect(chunk.textHash).toBe(sha256Hex(chunk.text))
    }
  })

  it('propagates markdown headings to following chunks', () => {
    const text = '# 合同管理\n\n' + '租赁期限与租金支付条款。'.repeat(80) + '\n\n## 发票管理\n\n' + '发票金额与税额说明。'.repeat(80)
    const chunks = chunkText(text)
    expect(chunks[0]!.heading).toBe('合同管理')
    expect(chunks[chunks.length - 1]!.heading).toBe('发票管理')
    expect(chunks.some((chunk) => chunk.heading === '合同管理')).toBe(true)
  })

  it('does not cut a surrogate pair at a chunk boundary', () => {
    const text = '甲'.repeat(999) + '😀' + '乙'.repeat(500)
    const chunks = chunkText(text, { targetChars: 1000, maxChars: 1000, overlapChars: 0 })
    for (const chunk of chunks) {
      expect(chunk.text).toBe(text.slice(chunk.start, chunk.end))
      expect(chunk.text.includes('\uFFFD')).toBe(false)
      const first = chunk.text.codePointAt(0) ?? 0
      const last = chunk.text.charCodeAt(chunk.text.length - 1)
      expect(first >= 0xdc00 && first <= 0xdfff).toBe(false)
      expect(last >= 0xd800 && last <= 0xdbff).toBe(false)
    }
  })
})

describe('lexSimilarity', () => {
  it('scores identical text at 1 and unrelated text near 0', () => {
    expect(lexSimilarity('abc def', 'abc def')).toBe(1)
    expect(lexSimilarity('abc', 'xyz')).toBeLessThan(0.1)
  })
  it('keeps a revised version above a same-template different-content pair', () => {
    const v1 = '远程办公管理办法：员工每周可申请两天远程办公，需提前一天在系统提交申请。'
    const v2 = '远程办公管理办法：员工每周可申请两天远程办公，需提前一天在系统提交申请；连续远程办公超过三天需部门负责人审批。'
    const other = '租赁合同：租赁期限三年，月租金三万元，承租方应在每月五日前支付租金。'
    expect(lexSimilarity(v1, v2)).toBeGreaterThan(lexSimilarity(v1, other))
  })
})