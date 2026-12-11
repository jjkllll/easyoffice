import { countCommentLines } from './parse'

/**
 * Comment lines are the user's annotations ("this step centers the heading").
 * A model edit that rewrites the whole file can silently drop them; the editor
 * warns before saving such a rewrite. Returns null when nothing was lost.
 */
export function commentDropWarning(before: string, after: string): string | null {
  const kept = countCommentLines(before)
  if (kept === 0) return null
  const now = countCommentLines(after)
  if (now === 0) return `all ${kept} comment line(s) would be removed`
  if (now < kept * 0.5) return `comment lines would drop from ${kept} to ${now}`
  return null
}
