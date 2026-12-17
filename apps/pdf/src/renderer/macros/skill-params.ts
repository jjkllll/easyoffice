/** Parameters for the pdf skills: the direction is read from the sentence. */

export type PdfSkillId = 'pdf.rotate-all'

export interface ResolvedPdfSkill {
  ops: Array<Record<string, unknown>>
  explanation: string
  needsInput?: Array<{ name: string; label: string; options: string[] }>
}

export function resolvePdfSkill(intent: string): ResolvedPdfSkill {
  const dir = /180|倒过|颠倒/.test(intent)
    ? 180
    : /逆时针|左转|-90/.test(intent)
      ? -90
      : /顺时针|右转|90/.test(intent)
        ? 90
        : null
  if (dir === null) {
    return {
      ops: [],
      explanation: '',
      needsInput: [
        { name: 'direction', label: '旋转方向', options: ['顺时针 90°', '逆时针 90°', '180°'] },
      ],
    }
  }
  return {
    ops: [{ op: 'rotatePages', pages: '$all', dir }],
    explanation: `把所有页面旋转 ${dir}°`,
  }
}
