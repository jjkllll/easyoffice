import type { ExecutedToolCall } from '@easyoffice/agent-core'

const ZH_EDIT_CLAIM =
  /(?:已|已经|成功)[^。．.!！?？，,;；:：\n]{0,12}?(?:取消|去掉|加粗|斜体|下划线|删除线|修改|更改|改为|删除|删掉|插入|替换|更新|调整|设置|套用|应用|完成|执行|改好|处理)(?!的)/
const EN_EDIT_CLAIM =
  /\b(?:I(?:'ve| have)?(?: now| already| just)? (?:updated|modified|changed|removed|deleted|inserted|replaced|applied|set|unbolded|formatted|completed)|(?:document|text|headings?|paragraphs?|format|style) (?:has been|is now|was) (?:updated|modified|changed|removed|deleted|inserted|replaced|applied|set|formatted))\b/i

export function claimsDocumentEdit(text: string): boolean {
  return ZH_EDIT_CLAIM.test(text) || EN_EDIT_CLAIM.test(text)
}

export function verifyDocsResponse(
  finalText: string,
  executed: readonly ExecutedToolCall[],
  runMutated: boolean,
  documentChanged: boolean,
): string | null {
  if (!claimsDocumentEdit(finalText)) return null
  const decideSucceeded = executed.some((call) => call.name === 'decide' && call.ok)
  if (runMutated || (decideSucceeded && documentChanged)) return null
  return (
    '[System check] Your reply claims a document edit was completed, but no successful document-changing tool changed the document in this run. ' +
    'Do not claim the edit succeeded. Either perform the edit with the proper document tools now, or state that nothing changed.'
  )
}