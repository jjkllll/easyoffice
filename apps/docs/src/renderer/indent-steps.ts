/**
 * Word's Ctrl+T / Ctrl+Shift+T and the ribbon indent buttons. These call the
 * agent's op engine (`runUiOps`) for the one implementation, so they live in the
 * renderer layer rather than editor/: an editor → ai import closed a module
 * cycle that left the window blank.
 */
import type { Editor } from '@tiptap/core'
import { runUiOps } from './ai/ops'

/** Word's Ctrl+T / Ctrl+Shift+T: hanging indent one half-inch stop out or back */
export function stepHangingIndent(editor: Editor, delta: 1 | -1): boolean {
  return runUiOps(editor, [{ op: 'stepHangingIndent', target: { scope: 'selection' }, delta }])
}

/** Ribbon increase/decrease indent: list items change level, paragraphs snap to the next stop */
export function stepParagraphIndent(editor: Editor, delta: 1 | -1): boolean {
  return runUiOps(editor, [{ op: 'stepIndent', target: { scope: 'selection' }, delta }])
}
