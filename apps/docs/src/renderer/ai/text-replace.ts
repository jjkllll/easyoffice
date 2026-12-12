/**
 * Find-and-replace as one action, for the agent. The editor's own find panel
 * builds the same transaction; this is that flow without the panel, so a single
 * sentence can finish a replace-all and report how many it changed.
 */
import type { Editor } from '@tiptap/core'
import type { Transaction } from '@tiptap/pm/state'
import {
  compileFind,
  expandReplacement,
  findInDoc,
  type FindMatch,
  type FindMode,
  type FindOptions,
} from '../editor/find'

export interface ReplaceRequest {
  find: string
  replace: string
  /** substring by default; 'regex' allows $1, 'wildcard' Word's syntax */
  mode?: FindMode
  matchCase?: boolean
  wholeWord?: boolean
}

export interface ReplaceOutcome {
  count: number
  /** why nothing was replaced (empty search, bad pattern, read-only document) */
  error?: string
}

/** the block-splitting replacement the find panel uses, kept identical on purpose */
function applyReplacement(
  tr: Transaction,
  match: FindMatch,
  template: string,
  mode: FindMode,
): void {
  const segments = expandReplacement(template, match, mode)
  const joined = segments.join('\u0000')
  tr.insertText(joined, match.from, match.to)
  const splitsAt: number[] = []
  let offset = 0
  for (let k = 0; k < segments.length - 1; k++) {
    offset += (segments[k] ?? '').length
    splitsAt.push(match.from + offset)
    offset += 1
  }
  for (const at of splitsAt.reverse()) {
    tr.delete(at, at + 1)
    tr.split(at)
  }
}

/**
 * Replace every match in one undoable step. Returns how many were replaced; an
 * empty result with an error says why (so the agent can report it instead of
 * pretending the text changed).
 */
export function replaceAllInDoc(editor: Editor, request: ReplaceRequest): ReplaceOutcome {
  if (editor.isDestroyed) return { count: 0, error: '编辑器不可用' }
  if (!editor.isEditable) return { count: 0, error: '文档处于只读状态' }
  const find = request.find ?? ''
  if (!find) return { count: 0, error: '查找内容为空' }
  const mode: FindMode = request.mode ?? 'literal'
  const options: FindOptions = {
    matchCase: request.matchCase ?? false,
    wholeWord: request.wholeWord ?? false,
    mode,
  }
  const compiled = compileFind(find, options)
  if (!compiled.ok) return { count: 0, error: `查找表达式无效：${compiled.error}` }
  const matches = findInDoc(editor.state.doc, compiled.query, options)
  if (matches.length === 0) return { count: 0 }
  let changed = 0
  editor.commands.command(({ tr }) => {
    // from the end: earlier positions stay valid while the doc shifts
    for (const match of [...matches].reverse()) {
      applyReplacement(tr, match, request.replace ?? '', mode)
      changed += 1
    }
    return true
  })
  return { count: changed }
}