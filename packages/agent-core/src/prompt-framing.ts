/**
 * Escape free text before placing it inside a tagged prompt block. Workbook
 * values, memory receipts and tool output may contain text that looks like a
 * tag or instruction; they must remain readable data, never become framing.
 */
export function escapePromptText(value: string): string {
  let out = ''
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0
    out +=
      code < 0x20 || code === 0x7f
        ? ' '
        : char === '<'
          ? '\\u003c'
          : char === '>'
            ? '\\u003e'
            : char
  }
  return out
}