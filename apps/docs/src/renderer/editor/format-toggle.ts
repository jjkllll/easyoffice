import type { Editor } from '@tiptap/core'
import type { Mark as PmMark, MarkType, Node as PmNode } from '@tiptap/pm/model'
import type { DocDefaults, StyleInfo } from '@easyoffice/docx-engine'

/** the inline format toggles whose style inheritance is a Word toggle property */
export type FormatKey = 'bold' | 'italic'

type StyleMap = ReadonlyMap<string, StyleInfo>

/** Table-style bold/italic the engine resolved onto the enclosing cell. */
export interface TableCellFormat {
  bold?: boolean
  italic?: boolean
}

/** the table cell-style flags at a document position (empty outside a table) */
export function tableCellFormatAt(doc: PmNode, pos: number): TableCellFormat {
  const $pos = doc.resolve(Math.min(Math.max(pos, 0), doc.content.size))
  for (let depth = $pos.depth; depth >= 0; depth--) {
    const node = $pos.node(depth)
    if (node.type.name === 'docTableCell' || node.type.name === 'docTableHeader') {
      return { bold: node.attrs.bold === true, italic: node.attrs.italic === true }
    }
  }
  return {}
}

const OFF_ATTR: Record<FormatKey, 'boldOff' | 'italicOff'> = {
  bold: 'boldOff',
  italic: 'italicOff',
}

const RESOLVED_ATTR: Record<FormatKey, 'csBold' | 'csItalic'> = {
  bold: 'csBold',
  italic: 'csItalic',
}

const listNumberingStorage = (
  editor: Editor,
): { styles?: StyleMap; docDefaults?: DocDefaults } | undefined =>
  editor.storage.listNumbering as { styles?: StyleMap; docDefaults?: DocDefaults } | undefined

function defaultParagraphStyleId(styles: StyleMap): string | undefined {
  for (const info of styles.values())
    if (info.type === 'paragraph' && info.isDefault) return info.styleId
  return undefined
}

/** the document's own heading-N style (id varies between files) */
function headingStyleId(styles: StyleMap, level: number): string | undefined {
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

/** the paragraph style a text block resolves to, matching the style CSS selectors */
function blockStyleId(block: PmNode, styles: StyleMap): string | undefined {
  if (typeof block.attrs.styleId === 'string' && block.attrs.styleId) return block.attrs.styleId
  if (block.type.name === 'docHeading') {
    const level = Number(block.attrs.level) || 1
    return headingStyleId(styles, level) ?? `Heading${level}`
  }
  return defaultParagraphStyleId(styles)
}

const textStyleAttrsOf = (marks: readonly PmMark[]): Record<string, unknown> =>
  (marks.find((m) => m.type.name === 'docTextStyle')?.attrs ?? {}) as Record<string, unknown>

/**
 * The weight / slant inherited from the style layers, following Word's toggle-property
 * XOR (ECMA-376 17.7.3): docDefaults and the paragraph / character styles are each
 * resolved in turn. The engine's pre-resolved csBold/csItalic (style XOR / table
 * style) wins when present; direct marks and explicit off-switches are applied by
 * effectiveFormat().
 */
function inheritedFormat(
  block: PmNode,
  marks: readonly PmMark[],
  key: FormatKey,
  styles: StyleMap | undefined,
  docDefaults: DocDefaults | undefined,
  cell?: TableCellFormat,
): boolean {
  const attrs = textStyleAttrsOf(marks)
  const resolved = attrs[RESOLVED_ATTR[key]]
  if (resolved === true) return true
  if (resolved === false) return cell?.[key] === true
  let acc = false
  let fromDefaults = true
  const dd = docDefaults?.[key]
  if (dd !== undefined) acc = dd
  const paraId = styles ? blockStyleId(block, styles) : undefined
  const paraValue = paraId ? styles?.get(paraId)?.display?.[key] : undefined
  if (paraValue !== undefined) {
    acc = (fromDefaults ? false : acc) !== paraValue
    fromDefaults = false
  }
  const charId = typeof attrs.styleId === 'string' ? attrs.styleId : undefined
  const charValue = charId ? styles?.get(charId)?.display?.[key] : undefined
  if (charValue !== undefined) {
    acc = (fromDefaults ? false : acc) !== charValue
  }
  return acc || cell?.[key] === true
}

/** whether a run paints bold/italic, taking style inheritance and direct formatting into account */
export function effectiveFormat(
  block: PmNode,
  marks: readonly PmMark[],
  key: FormatKey,
  styles?: StyleMap,
  docDefaults?: DocDefaults,
  cell?: TableCellFormat,
): boolean {
  if (marks.some((m) => m.type.name === key)) return true
  const attrs = textStyleAttrsOf(marks)
  if (attrs[OFF_ATTR[key]] === true) return false
  return inheritedFormat(block, marks, key, styles, docDefaults, cell)
}

function textblockAt(doc: PmNode, pos: number): PmNode {
  const $pos = doc.resolve(pos)
  for (let depth = $pos.depth; depth >= 0; depth--) {
    const node = $pos.node(depth)
    if (node.isTextblock) return node
  }
  return $pos.parent
}

const rangesOf = (editor: Editor): Array<{ from: number; to: number }> =>
  editor.state.selection.ranges.map((r) => ({ from: r.$from.pos, to: r.$to.pos }))

/**
 * The format state the ribbon and font dialog should report: every selected text
 * run (or the caret's stored marks) renders bold/italic, including inherited style
 * formatting. Mixed selections count as inactive so the next click bolds all of it.
 */
export function formatSelectionActive(
  editor: Editor,
  key: FormatKey,
  styles?: StyleMap,
  docDefaults?: DocDefaults,
): boolean {
  if (editor.isDestroyed) return false
  const state = editor.state
  const storage = listNumberingStorage(editor)
  const smap = styles ?? storage?.styles
  const dd = docDefaults ?? storage?.docDefaults
  const { selection, doc } = state
  if (selection.empty) {
    const block = selection.$from.parent
    const marks = state.storedMarks ?? selection.$from.marks()
    return effectiveFormat(block, marks, key, smap, dd, tableCellFormatAt(doc, selection.$from.pos))
  }
  let sawText = false
  let all = true
  for (const { from, to } of rangesOf(editor)) {
    doc.nodesBetween(from, to, (node, pos) => {
      if (!node.isText) return
      const start = Math.max(pos, from)
      const end = Math.min(pos + node.nodeSize, to)
      if (end <= start) return
      sawText = true
      if (
        all &&
        !effectiveFormat(
          textblockAt(doc, pos),
          node.marks,
          key,
          smap,
          dd,
          tableCellFormatAt(doc, pos),
        )
      )
        all = false
    })
  }
  if (!sawText) {
    const block = selection.$from.parent
    return effectiveFormat(
      block,
      state.storedMarks ?? selection.$from.marks(),
      key,
      smap,
      dd,
      tableCellFormatAt(doc, selection.$from.pos),
    )
  }
  return all
}

const withTextStyle = (
  marks: readonly PmMark[],
  styleType: MarkType,
  attrs: Record<string, unknown>,
): readonly PmMark[] =>
  styleType
    .create({ ...textStyleAttrsOf(marks), ...attrs })
    .addToSet(marks.filter((m) => m.type !== styleType))

/**
 * Apply an explicit on/off to the selection (or the caret's stored marks). Turning
 * off a run whose weight comes from its style writes the Word off-switch
 * (docTextStyle.boldOff / italicOff); turning it back on retires that switch. Runs
 * already in the requested state are left untouched so mixed selections only get
 * the missing direct formatting.
 */
export function setFormatMark(editor: Editor, key: FormatKey, on: boolean): void {
  const storage = listNumberingStorage(editor)
  const smap = storage?.styles
  const dd = storage?.docDefaults
  const offAttr = OFF_ATTR[key]
  editor
    .chain()
    .focus()
    .command(({ state, tr, dispatch }) => {
      const markType = state.schema.marks[key]
      const styleType = state.schema.marks.docTextStyle
      if (!markType || !styleType) return false
      const { selection, doc } = state
      if (selection.empty) {
        const block = selection.$from.parent
        const current = state.storedMarks ?? selection.$from.marks()
        const cell = tableCellFormatAt(doc, selection.$from.pos)
        const inherited = inheritedFormat(block, current, key, smap, dd, cell)
        const effective = effectiveFormat(block, current, key, smap, dd, cell)
        if (on === effective) {
          if (dispatch) dispatch(tr)
          return true
        }
        let next: readonly PmMark[] = current.filter((m) => m.type !== markType)
        if (on) next = markType.create().addToSet(next)
        else if (inherited) next = withTextStyle(next, styleType, { [offAttr]: true })
        tr.setStoredMarks(next)
        if (dispatch) dispatch(tr)
        return true
      }
      for (const { from, to } of rangesOf(editor)) {
        doc.nodesBetween(from, to, (node, pos) => {
          if (!node.isText) return
          const start = Math.max(pos, from)
          const end = Math.min(pos + node.nodeSize, to)
          if (end <= start) return
          const block = textblockAt(doc, pos)
          const cell = tableCellFormatAt(doc, pos)
          const inherited = inheritedFormat(block, node.marks, key, smap, dd, cell)
          const effective = effectiveFormat(block, node.marks, key, smap, dd, cell)
          if (on) {
            if (!effective) tr.addMark(start, end, markType.create())
          } else {
            if (node.marks.some((m) => m.type === markType)) tr.removeMark(start, end, markType)
            if (inherited)
              tr.addMark(
                start,
                end,
                styleType.create({ ...textStyleAttrsOf(node.marks), [offAttr]: true }),
              )
          }
        })
      }
      if (dispatch) dispatch(tr)
      return true
    })
    .run()
}

/** toggle bold/italic against what the text actually paints (style-inherited or direct) */
export function toggleFormatMark(editor: Editor, key: FormatKey): void {
  setFormatMark(editor, key, !formatSelectionActive(editor, key))
}
