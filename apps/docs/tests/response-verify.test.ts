import { describe, expect, it } from 'vitest'
import { claimsDocumentEdit, verifyDocsResponse } from '../src/renderer/ai/response-verify'

describe('Docs claimed-edit verification', () => {
  it('detects document-edit success claims', () => {
    expect(claimsDocumentEdit('已取消所有小标题的加粗')).toBe(true)
    expect(claimsDocumentEdit('I have updated the headings.')).toBe(true)
    expect(claimsDocumentEdit('文档结构如下：第一段、第二段。')).toBe(false)
  })

  it('forces a correction when no mutation happened', () => {
    const correction = verifyDocsResponse('已取消所有小标题的加粗', [], false, false)
    expect(correction).toContain('[System check]')
  })

  it('accepts verified mutation and decide-tool changes', () => {
    expect(verifyDocsResponse('已取消加粗', [], true, true)).toBeNull()
    expect(
      verifyDocsResponse('已取消加粗', [{ name: 'decide', ok: true }], false, true),
    ).toBeNull()
    expect(verifyDocsResponse('已取消加粗', [], false, true)).toContain('[System check]')
  })
})