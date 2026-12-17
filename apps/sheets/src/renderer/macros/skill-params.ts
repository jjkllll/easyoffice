/**
 * Parameters for the sheets skills. Same rule as the docs resolver: the model
 * picks the skill, this file decides what the operations look like — never the
 * other way round.
 */

export type SheetsSkillId = 'sheets.freeze-header' | 'sheets.header-format'

export interface ResolvedSheetsSkill {
  ops: Array<Record<string, unknown>>
  explanation: string
  needsInput?: Array<{ name: string; label: string; options: string[] }>
}

/** `$active` follows the sheet the user has open (resolved by the host). */
const ACTIVE = '$active'

export function resolveSheetsSkill(skillId: SheetsSkillId, intent: string): ResolvedSheetsSkill {
  if (skillId === 'sheets.freeze-header') {
    const rows = /两行|2\s*行/.test(intent) ? 2 : 1
    const columns = /首列|第一列|左侧/.test(intent) ? 1 : 0
    return {
      ops: [{ op: 'set_freeze', sheetId: ACTIVE, rows, columns }],
      explanation: `冻结${rows > 1 ? `前 ${rows} 行` : '首行'}${columns > 0 ? '与首列' : ''}`,
    }
  }

  // header formatting: bold by default, plus an optional fill the user named
  const bold = !/不要加粗|不用加粗/.test(intent)
  const centered = /居中/.test(intent)
  const fill = /黄/.test(intent)
    ? '#FFF2CC'
    : /蓝/.test(intent)
      ? '#DDEBF7'
      : /灰/.test(intent)
        ? '#F2F2F2'
        : undefined
  return {
    ops: [
      {
        op: 'format_range',
        sheetId: ACTIVE,
        range: '1:1',
        format: {
          ...(bold ? { bold: true } : {}),
          ...(centered ? { horizontalAlignment: 'center' } : {}),
          ...(fill ? { fill } : {}),
        },
      },
    ],
    explanation: `表头${bold ? '加粗' : ''}${centered ? '、居中' : ''}${fill ? '、填色' : ''}`,
  }
}
