/**
 * A floating picture sized by its placement, not by the room left beside it.
 *
 * The wrap of a wrapNone (前面 / 衬于文字下方) picture is an absolutely
 * positioned shrink-to-fit box inside the anchor's column. At a large left
 * offset the column's remaining width shrank, and the picture's own 100% cap
 * squeezed the image — and the selection frame around it — flat against the
 * text edge, where it could never be dragged past. Word keeps the size and lets
 * a floating picture hang past the text area, so these rules are the contract.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const css = readFileSync(join(__dirname, '../src/renderer/styles.css'), 'utf8')

/** every declaration block whose selector list contains `selector` */
function bodies(selector: string): string[] {
  const esc = selector.replace(/[.[\]'()>]/g, '\\$&')
  const out: string[] = []
  const re = new RegExp(`(?:^|\\n)([^{}]*${esc}[^{}]*)\\{([^}]*)\\}`, 'g')
  for (const match of css.matchAll(re)) out.push(match[2] ?? '')
  if (out.length === 0) throw new Error(`no rule for ${selector}`)
  return out
}

describe('a floating picture keeps its placed size at the text edge', () => {
  it('sizes the wrap to its content instead of the column remainder', () => {
    expect(bodies('.doc-img-float > .doc-img-wrap').join('\n')).toMatch(/width:\s*max-content/)
  })

  it('drops the 100% cap on the wrap and on the picture inside it', () => {
    expect(bodies('.doc-img-float > .doc-img-wrap').join('\n')).toMatch(/max-width:\s*none/)
    expect(bodies('.doc-img-float > .doc-img-wrap > .doc-protected-img').join('\n')).toMatch(
      /max-width:\s*none/,
    )
  })

  it('still hides only the header/footer frame while dragging, so the body frame follows', () => {
    // the body's run-picture frame is re-placed on every move now; suppressing it
    // for the whole drag would bring back "the frame only arrives on drop"
    expect(bodies('body.docs-run-pic-dragging .doc-run-pic-frame.hf-float-frame').length).toBe(1)
  })
})
