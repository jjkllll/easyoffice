import type { Editor } from '@tiptap/core'
import type { Node as ProseMirrorNode } from '@tiptap/pm/model'
import type { StyleInfo } from '@easyoffice/docx-engine'
import type { PmMark, PmNode } from '../editor/convert'
import { inheritFrom } from './inherit-formatting'
import {
  insertBlocksAfter,
  isBlankDocument,
  replaceBlockRange,
  type AiTrack,
  type NumIds,
  type SelectionScope,
} from './protocol'

type StyleMap = ReadonlyMap<string, StyleInfo>

interface AttachmentLine {
  kind: 'paragraph' | 'heading' | 'list'
  text: string
  level?: number
  listKind?: 'bullet' | 'ordered'
}

/** the text attachment extractor's structural markers -> document blocks */
export function parseAttachmentLines(text: string): AttachmentLine[] {
  const lines = text.replace(/\r\n?/g, '\n').split('\n')
  const out: AttachmentLine[] = []
  for (const raw of lines) {
    if (!raw.trim()) continue
    const heading = /^(#{1,6})\s+(.*)$/.exec(raw)
    if (heading) {
      const body = heading[2]!.trim()
      if (body) out.push({ kind: 'heading', level: heading[1]!.length, text: body })
      continue
    }
    const bullet = /^[-*]\s+(.*)$/.exec(raw)
    if (bullet) {
      const body = bullet[1]!.trim()
      if (body) out.push({ kind: 'list', listKind: 'bullet', text: body })
      continue
    }
    const ordered = /^\d+[.)]\s+(.*)$/.exec(raw)
    if (ordered) {
      const body = ordered[1]!.trim()
      if (body) out.push({ kind: 'list', listKind: 'ordered', text: body })
      continue
    }
    out.push({ kind: 'paragraph', text: raw.replace(/\s+$/, '') })
  }
  return out
}

const stylesOf = (editor: Editor): StyleMap | undefined =>
  (editor.storage.listNumbering as { styles?: StyleMap } | undefined)?.styles

/** the current document's own heading-N style id (documents localize ids) */
function headingStyleId(styles: StyleMap | undefined, level: number): string | undefined {
  if (!styles) return undefined
  let fallback: string | undefined
  for (const info of styles.values()) {
    if (info.type !== 'paragraph' || info.headingLevel !== level || info.headingLevelInherited)
      continue
    if (/^heading\s*[1-9]$/i.test(info.name) || info.styleId === `Heading${level}`)
      return info.styleId
    fallback ??= info.styleId
  }
  return fallback
}

function listStyleId(editor: Editor, styles: StyleMap | undefined): string | null {
  for (const style of styles?.values() ?? []) {
    if (style.type === 'paragraph' && /^list\s*paragraph$/i.test(style.name.trim()))
      return style.styleId
  }
  let found: string | null = null
  editor.state.doc.forEach((node) => {
    if (!found && node.type.name === 'docListItem' && typeof node.attrs.styleId === 'string')
      found = node.attrs.styleId
  })
  return found
}

const INHERITED_TEXT_STYLE_ATTRS = [
  'color',
  'sizeHalfPoints',
  'font',
  'eaSlotEmpty',
  'fontAscii',
  'csFont',
  'highlight',
  'shading',
  'styleId',
  'cs',
  'boldOff',
  'italicOff',
] as const

/** the run formatting of the anchor paragraph (dominant by live character count) */
function dominantRunMarks(node: ProseMirrorNode): PmMark[] {
  const buckets = new Map<string, { marks: PmMark[]; chars: number }>()
  node.forEach((child) => {
    if (!child.isText || !child.text) return
    if (child.marks.some((m) => m.type.name === 'del')) return
    const marks: PmMark[] = []
    for (const mark of child.marks) {
      if (mark.type.name === 'docTextStyle') {
        const attrs: Record<string, unknown> = {}
        for (const key of INHERITED_TEXT_STYLE_ATTRS) {
          const value = mark.attrs[key]
          if (value != null) attrs[key] = value
        }
        if (Object.keys(attrs).length > 0) marks.push({ type: 'docTextStyle', attrs })
      } else if (mark.type.name === 'bold' || mark.type.name === 'italic') {
        marks.push({ type: mark.type.name })
      } else if (mark.type.name === 'underline' || mark.type.name === 'strike') {
        marks.push({ type: mark.type.name, attrs: { ...mark.attrs } })
      }
    }
    const id = JSON.stringify(marks)
    const bucket = buckets.get(id) ?? { marks, chars: 0 }
    bucket.chars += child.text.length
    buckets.set(id, bucket)
  })
  let best: { marks: PmMark[]; chars: number } | null = null
  for (const bucket of buckets.values()) if (!best || bucket.chars > best.chars) best = bucket
  return best?.marks ?? []
}

function withRunMarks(node: PmNode, marks: readonly PmMark[]): PmNode {
  if (marks.length === 0 || !node.content?.length) return node
  return {
    ...node,
    content: node.content.map((child) =>
      child.type === 'text'
        ? { ...child, marks: marks.map((m) => ({ type: m.type, attrs: { ...m.attrs } })) }
        : child,
    ),
  }
}

function nodesOfAttachmentText(
  editor: Editor,
  lines: readonly AttachmentLine[],
  numIds: NumIds,
): PmNode[] {
  const styles = stylesOf(editor)
  const listStyle = listStyleId(editor, styles)
  return lines.map((line): PmNode => {
    const content = [{ type: 'text', text: line.text }]
    if (line.kind === 'heading')
      return {
        type: 'docHeading',
        attrs: {
          docxIndex: null,
          styleId: headingStyleId(styles, line.level ?? 1) ?? null,
          aiChanged: true,
          level: line.level ?? 1,
        },
        content,
      }
    if (line.kind === 'list')
      return {
        type: 'docListItem',
        attrs: {
          docxIndex: null,
          styleId: listStyle,
          aiChanged: true,
          kind: line.listKind ?? 'bullet',
          numId: numIds[line.listKind ?? 'bullet'],
          ilvl: 0,
        },
        content,
      }
    return {
      type: 'docParagraph',
      attrs: { docxIndex: null, styleId: null, aiChanged: true },
      content,
    }
  })
}

const isTextBlock = (node: ProseMirrorNode): boolean =>
  node.type.name === 'docParagraph' ||
  node.type.name === 'docHeading' ||
  node.type.name === 'docListItem'

function cursorBlockIndex(editor: Editor, scope?: SelectionScope | null): number {
  if (scope) return Math.min(Math.max(scope.endIndex, 0), editor.state.doc.childCount - 1)
  const { from } = editor.state.selection
  let result = editor.state.doc.childCount - 1
  let index = 0
  editor.state.doc.forEach((node, offset) => {
    if (from >= offset && from <= offset + node.nodeSize) result = index
    index++
  })
  return result
}

/** the block whose formatting the inserted text adopts: the target, else a nearby text block */
function formattingAnchorIndex(doc: ProseMirrorNode, after: number): number {
  const count = doc.childCount
  if (count === 0) return -1
  const target = after < 0 ? 0 : Math.min(after, count - 1)
  for (let i = target; i >= 0; i--) if (isTextBlock(doc.child(i))) return i
  for (let i = target + 1; i < count; i++) if (isTextBlock(doc.child(i))) return i
  return -1
}

const normalizeMatchText = (value: string): string => value.replace(/\s+/g, ' ').trim()

function findBlockByText(doc: ProseMirrorNode, needle: string): number {
  const query = normalizeMatchText(needle)
  if (!query) return -1
  for (let i = 0; i < doc.childCount; i++) {
    const block = doc.child(i)
    if (block.marks.some((m) => m.type.name === 'del')) continue
    const text = normalizeMatchText(block.textContent)
    if (text.includes(query)) return i
  }
  return -1
}

export interface AttachmentInsertInput {
  afterBlockIndex?: unknown
  afterText?: unknown
}

export interface AttachmentInsertSuccess {
  ok: true
  blocks: number
  chars: number
  after: number
  blank: boolean
}

export type AttachmentInsertResult = AttachmentInsertSuccess | { ok: false; error: string }

/**
 * Copy an attachment's extracted text into the live document without asking the
 * model to retype it. Body paragraphs and list items take the anchor paragraph's
 * current paragraph attrs and dominant run marks; source headings and lists use
 * the current document's own Heading N / List Paragraph styles and numbering.
 */
export function insertAttachmentText(
  editor: Editor,
  text: string,
  input: AttachmentInsertInput,
  numIds: NumIds,
  track?: AiTrack,
  scope?: SelectionScope | null,
): AttachmentInsertResult {
  const lines = parseAttachmentLines(text)
  if (lines.length === 0) return { ok: false, error: 'attachment contains no text to insert' }
  const doc = editor.state.doc
  const count = doc.childCount
  let after: number
  const afterText = typeof input.afterText === 'string' ? input.afterText : ''
  if (afterText.trim()) {
    const found = findBlockByText(doc, afterText)
    if (found < 0) return { ok: false, error: `no block contains "${afterText}"` }
    after = found
  } else if (input.afterBlockIndex !== undefined && input.afterBlockIndex !== null) {
    const n = Number(input.afterBlockIndex)
    if (!Number.isInteger(n) || n < -1 || n >= count)
      return {
        ok: false,
        error: `invalid afterBlockIndex (document has ${count} blocks; use -1..${count - 1})`,
      }
    after = n
  } else {
    after = cursorBlockIndex(editor, scope)
  }
  const blank = isBlankDocument(editor)
  const nodes = nodesOfAttachmentText(editor, lines, numIds)
  const anchorIndex = formattingAnchorIndex(doc, after)
  const anchor = anchorIndex >= 0 ? doc.child(anchorIndex) : null
  const marks = anchor ? dominantRunMarks(anchor) : []
  const formatted = nodes.map((node) => {
    if (node.type !== 'docParagraph' && node.type !== 'docListItem') return node
    const inherited = anchor ? inheritFrom(anchor, node, { anchor: false, first: false }) : node
    return withRunMarks(inherited, marks)
  })
  if (blank) replaceBlockRange(editor, 0, count - 1, formatted, track)
  else insertBlocksAfter(editor, after, formatted, track)
  return {
    ok: true,
    blocks: formatted.length,
    chars: text.length,
    after,
    blank,
  }
}
