import type { MacroDoc } from './types'

/** What the bar must ask before running: nothing, once per session, or every time. */
export type MacroConfirmNeed = 'none' | 'first-run' | 'always'

/**
 * Confirmation policy for one macro.
 *
 * - `destructive` is never remembered: the user approves each run.
 * - `write` asks once per session (a formatting macro the user made themselves
 *   should not nag on every click).
 * - a model-authored macro asks on its first run even without those flags: the
 *   user has not read it yet.
 */
export function confirmNeed(macro: MacroDoc, ranBefore: boolean): MacroConfirmNeed {
  const requires = macro.requiresConfirm ?? []
  if (requires.includes('destructive')) return 'always'
  if (requires.includes('write')) return ranBefore ? 'none' : 'first-run'
  if (macro.origin === 'model' && !ranBefore) return 'first-run'
  return 'none'
}
