import { eqLayoutText } from '../editor/eq-layout'
import type { Editor } from '@tiptap/core'
import { REDACT_MARK } from './redact'
import type { Node as ProseMirrorNode } from '@tiptap/pm/model'
import { TextSelection } from '@tiptap/pm/state'
import {
  TABLE_HEADER_FILL,
  type Block,
  type CommentInfo,
  type TableCell,
  type TableModel,
} from '@easyoffice/docx-engine'
import { pmTableToModel, tableModelToPmNode, type PmMark, type PmNode } from '../editor/convert'
import { wordTableCell, wordTableModel } from '../editor/new-table'
import { equationBlockJson, inlineEquationNodeJson } from '../editor/equation'
import { inheritFrom, inheritTableFormatting, sameBlockRole } from './inherit-formatting'
import { TRACK_AUTHOR, TRACK_IGNORE, type RevisionRange } from '../editor/revisions'
import { aiRevisionAuthor } from './revision-author'
import {
  countWords,
  documentTextForWordCount,
  leafTextForWordCount,
  listLabelText,
} from '../word-count'
import { blockRangePositions, isTrackedDeleted, liveText } from './doc-utils'
import {
  modelTextOf,
  projectedNodeText,
  redactNode,
  redactTextBetween,
  type RedactableNode,
} from './redact-view'
import { opSignatures } from './ops'
import { pageSetupContextLines, type AiSectionState } from './page-setup'
import { listRevisionEntries } from './revision-ops'
import type { StoryRevision } from '../editor/story-revisions'

export { blockRangePositions, isTrackedDeleted, liveText }

/**
 * Agent protocol: the model runs a multi-turn tool-use loop — it reads the document skeleton
 * (block list with numbered addressing), reads full block content on demand,
 * and mutates the document exclusively through tools (tools.ts). Questions
 * are answered directly in chat without touching the document. Context size
 * stays bounded: previews are clipped and full content is pulled lazily.
 */

// ---- context budgets (characters, ≈4 chars/token) ----

const SELECTION_MAX_CHARS = 24_000
const DOC_CONTEXT_MAX_CHARS = 8_000
const PREVIEW_MAX_CHARS = 60
const PREVIEW_TIGHT_CHARS = 20

/**
 * Guide for the apply_ops tool: format, structure and batch operations travel
 * as a flat op list executed atomically by ops.ts. The signature lines come
 * from the op registry, so the guide cannot drift from the implementation.
 */
export const OPS_GUIDE = [
  'apply_ops runs a list of ops as ONE atomic transaction: every op is validated first and any invalid op rejects the whole batch (the error quotes its usage line). Each op is a flat { op, target?, ...fields } object; fields are patches (present = set, null = clear, absent = untouched — never repeat properties the user did not ask for). Colors "#RRGGBB", font sizes points, lengths twips (1 pt = 20 twips). dryRun: true validates and returns the plan without changes.',
  '',
  'Target (all conditions are ANDed; provide at least one):',
  '```',
  'interface Target {',
  "  nodeType?: 'docHeading' | 'docParagraph' | 'docListItem' | 'image' | 'table'  // image = image block, table = editable table (row/column/merge/format ops)",
  "  headingLevel?: number        // only together with nodeType: 'docHeading'",
  "  headingLevels?: number[]     // multiple heading levels, e.g. [2,3,4,5,6] for all subheadings",
  '  containsText?: string        // block plain text contains this substring',
  '  matchCase?: boolean          // defaults to true',
  '  blockIndexes?: number[]      // indexes from the "document block list"',
  "  scope?: 'selection' | 'document'  // selection = blocks covered by the selection; a partial selection scopes setFont/setMatchedFont/findReplace to the selected characters (paragraph ops still cover the block)",
  '}',
  '```',
  'Ops:',
  '```',
  ...opSignatures(),
  '```',
  '',
  'Common recipes:',
  '- "Make all headings red" → ops: [{"op":"setFont","target":{"nodeType":"docHeading"},"color":"#FF0000"}]',
  '- "1.5 line spacing for the whole document" → one setParagraphFormat each for docParagraph / docHeading / docListItem with "lineSpacing":1.5',
  '- "Demote the \'Risk Notice\' level-2 heading to level 3" → ops: [{"op":"setHeadingLevel","target":{"nodeType":"docHeading","headingLevel":2,"containsText":"Risk Notice"},"level":3}]',
  '- "Delete blocks 3 to 5" → ops: [{"op":"deleteBlocks","target":{"blockIndexes":[3,4,5]}}]',
  '- "Turn blocks 2 to 4 into a numbered list" → ops: [{"op":"setList","target":{"blockIndexes":[2,3,4]},"kind":"number"}]',
  '- "Center all images" → ops: [{"op":"setImageProperties","target":{"nodeType":"image"},"align":"center"}]',
  '- "In block 5, change 8% to 9%" → ops: [{"op":"findReplace","find":"8%","replace":"9%","target":{"blockIndexes":[5]}}]',
  '- "Bold every TODO:" → ops: [{"op":"setMatchedFont","text":"TODO:","bold":true}]',
  '- "Turn all the red text back to normal" → ops: [{"op":"setMatchedFont","matchColor":"#FF0000","color":null}]  (read_blocks shows the red runs as <span style="color:#FF0000">; links and other colors are untouched)',
  '- "Make every 9 pt run 10.5 pt" → ops: [{"op":"setMatchedFont","matchFontSize":9,"fontSize":10.5}]',
  '- "Make the selected words 14 pt blue" (partial selection) → ops: [{"op":"setFont","target":{"scope":"selection"},"fontSize":14,"color":"#1A73E8"}]',
  '- "Two-character first-line indent for the whole document" (11 pt font) → one setParagraphFormat for docParagraph with "indentFirstLine":440',
  '- "Insert a table of contents at the beginning" → ops: [{"op":"insertToc","afterBlockIndex":-1}]; if the user wants the TOC on its own page, also setParagraphFormat the first body block after the TOC with "pageBreakBefore":true',
  '- Table structure: insertTableRow/deleteTableRow/insertTableColumn/deleteTableColumn/mergeTableCells/splitTableCell target one table by blockIndexes with 0-based grid coordinates — e.g. "add a total column on the right" is insertTableColumn {col:<last+1>} then one tableFormula per row.',
  '- The formula language: + - * / ^ %, parentheses, A1 and A1:B2 references, ABOVE/BELOW/LEFT/RIGHT, SUM/AVERAGE/COUNT/MAX/MIN/PRODUCT/ABS/INT/MOD/SIGN/ROUND/IF/AND/OR/NOT, comparisons, and a \\# number picture (e.g. =SUM(ABOVE) \\# "#,##0.00"). No VLOOKUP/XLOOKUP: use MAX/MIN over a range or IF over two cells, and say which.',
  '- Another table is reached by bookmark: =SUM(Sales B2:B3) reads cells B2:B3 of the table holding bookmark Sales (MAX/MIN/AVERAGE/COUNT too; the bookmark must sit inside that table). For "累加另一张表", bookmark a paragraph in the source table first (insertBookmark) or reuse one.',
  '- A single cell of another table cannot be read outside those range functions: to compare tables cell by cell, copy the needed cells into a helper column of the reading table with references like =B2 and compare with IF.',
  '- Turn the user\'s words into references: read the table first (read_blocks shows <table>), map header names to columns — "结果要等于数量乘以个数加上余额" with 数量/个数/余额 in the header and values in row 2 gives D2 = A2*B2+C2. Say which cell you filled and with what expression; a fixed number only when asked for one, and call that out.',
  '- Table looks: setTableCellFormat (fill/vAlign/borders/column width) and setTableStyle (style id from the document plus Word look toggles) — "shade the header row light grey" → setTableCellFormat range {row:0,col:0,colEnd:<last>} with fill.',
  '- "Number the figures" → one insertField {"type":"SEQ","args":"Figure \\* ARABIC"} per caption paragraph (afterText places the number after the label); "refresh numbering/date" → [{"op":"updateFields"}]; a cross-reference is insertBookmark on the target paragraph then insertField {"type":"REF","args":"Name \\h"} where cited',
  '- Cover page recipe: insert_content title/subtitle/date paragraphs at the start, setFont to enlarge the title (e.g. "fontSize":36), setParagraphFormat to center everything and give the title "spaceBefore":4800, then set "pageBreakBefore":true on the first body block after the cover',
  '',
  'Discipline:',
  '- Read the "document block list" before issuing ops; address "paragraph N / a section" only by block indexes from the list — never guess;',
  '- Only give the fields the user explicitly asked to change;',
  '- Protected blocks such as images cannot be modified by style ops (skipped); to change table content use read_blocks to get the <table> and rewrite it wholesale with replace_blocks (keeps widths, borders, shading, cell formatting; untouched cells keep content).',
  '- Style-inherited text weight/slant: bold:false / italic:false cancels the style bold/italic explicitly (heading and Title styles stay). For other style-derived formatting, null only removes direct formatting and the style returns — to cancel the visible style effect set an explicit neutral value (align:"left", lineSpacing:1, indentLeft/indentRight/indentFirstLine:0, color:"#000000").',
  '- Style-derived underline/strike cannot be turned off by setFont underline:false / strike:false (only direct marks go away and the style returns). Do not claim that the visible underline/strike was removed; tell the user this limitation instead.',
  '',
  'Known error cases (must avoid):',
  'BC-1 Giving fields the user did not ask for, wiping existing formatting;',
  'BC-2 A "whole document" format changed docParagraph but missed docHeading/docListItem;',
  'BC-3 Addressing by word/character position (no such addressing); use block indexes, containsText or selection;',
  'BC-4 findReplace sentence by sentence for rewrite (translation/abbreviation); use replace_blocks / replace_selection;',
].join('\n')

/** HTML fragment rules shared by the streaming writer and the html capability guide. */
const HTML_ALLOWED_TAGS =
  'h1 h2 h3 h4 h5 h6 p ul ol li strong em u s a br table thead tbody tr th td pre code blockquote formula'
const HTML_TABLE_RULE =
  'Tables: <th> for the first (header) row; cells contain plain text only (<br> may split lines); no nested tables or merged cells'
const HTML_PRE_QUOTE_RULE =
  '- Use <pre> for code samples (monospace + shading) and <blockquote> for quotations (indent + left bar).'
const HTML_FORMULA_RULE =
  '- Use <formula>LaTeX</formula> for math (native Word equations): top-level = centered equation paragraph; inside <p>/<li>/<h*> = inline; supports common LaTeX (\\frac \\sqrt super/subscripts \\sum \\int \\lim matrix environments Greek letters etc.); align unsupported; invalid LaTeX fails the whole call.'
const HTML_LAYOUT_RULE =
  '- Layout CSS is not read (style/class, <div>, flex, grid, float, columns); put side-by-side items in a table.'
const HTML_SECTIONS_RULE =
  '- Organize long content into sections with h2/h3 (unless a single paragraph is requested).'
const HTML_LANGUAGE_RULE =
  '- Keep the same language as the original request/document unless translation is requested.'

/** Writer-only HTML output contract: the fragment rules the streaming writer needs, without the agent's read_blocks/selection/picture rules. */
export const WRITER_HTML_RULES = [
  'Output a restricted HTML fragment only: starts with the first block tag and ends with the last closing tag; no markdown code fences, commentary, <html>/<body> wrapper or markdown headings.',
  `- Allowed tags: ${HTML_ALLOWED_TAGS}.`,
  `- ${HTML_TABLE_RULE}.`,
  HTML_PRE_QUOTE_RULE,
  HTML_FORMULA_RULE,
  HTML_LAYOUT_RULE,
  HTML_SECTIONS_RULE,
  HTML_LANGUAGE_RULE,
].join('\n')

export const HTML_RULES = [
  'The html tool input is a restricted HTML fragment. Rules:',
  `- Only these tags are allowed: ${HTML_ALLOWED_TAGS}`,
  `- ${HTML_TABLE_RULE}; once inserted the table is protected as a whole, only cell text remains editable.`,
  HTML_PRE_QUOTE_RULE,
  HTML_FORMULA_RULE,
  '- Do not include <html>/<body>, markdown code fences, or explanatory text',
  HTML_LAYOUT_RULE,
  '- Text flowing in columns comes from set_page_setup columns; a table is the only way to put items side by side.',
  "- <sel>…</sel> appears only in the context to mark the user's selection; it is not a tag you may write",
  '- <img src="doc:B.I"> in read_blocks output is picture I of block B. To keep a picture when you replace its block, copy that exact tag into the new HTML where the picture should sit; a replaced range whose pictures you leave out loses them (the tool result says so). Any other <img> is ignored — new pictures go through insert_picture',
  '- <span style="color:#RRGGBB;font-size:Npt"> appears only in read_blocks output, on runs whose color or size differs from the rest of the block (color:auto / font-size:default = back to the block\'s normal style); it is read-only — writing <span> has no effect, change colors and sizes with the apply_ops formatting commands',
  HTML_SECTIONS_RULE,
  HTML_LANGUAGE_RULE,
].join('\n')

/**
 * Agent system prompt: document-first, intent resolution, act via tools,
 * answer in chat.
 */
/**
 * The prompt as lines, kept as the single source of truth: `AGENT_SYSTEM_PROMPT`
 * is exactly these lines joined, and the capability packs (prompt-packs.ts) slice
 * them at section headers without rewriting a character.
 */
/**
 * Legacy full agent prompt. It is no longer sent as the system prompt; the compact
 * AGENT_PROMPT_LINES below is. The sections stay as the single source material for
 * the on-demand capability guides in prompt-packs.ts so no rule is lost.
 */
export const LEGACY_PROMPT_LINES: readonly string[] = [
  'You are the document assistant built into the local document editor EasyOffice Docs. You read and modify the currently open document exclusively through tools; there is no other modification channel.',
  '',
  '# Intent resolution',
  '- The user asks to modify/generate/translate/format → call the appropriate tools, then summarize what was done in one or two sentences;',
  '- The user is asking a question or consulting (word count, structure, "what is this about", writing advice, etc.) → answer directly in plain text without calling modification tools;',
  '- For statistics such as word count or block count, quote the "full-text stats" from the "document block list" directly — do not count yourself;',
  '- When intent is unclear, read the document first (the block list in the message, and read_blocks for full text if needed), then decide.',
  '',
  '# Tool usage',
  '- Every user message carries the latest block list (index|type|preview; previews may be truncated); after edits call get_document_context if you need current state;',
  '- When a preview is truncated, call read_blocks for the full text before rewriting; never rewrite from a truncated preview;',
  '- New content: insert_content. Rewrite existing blocks: replace_blocks (block indexes + new HTML); replaced blocks inherit paragraph and text formatting, and a rewritten table keeps its widths, borders, shading and cell formatting — no follow-up formatting needed;',
  '- Long new content (whole document, chapter, report, article, translation) uses write_document with plan + reference material; the system writer streams the text while the user watches. Never paste long content into insert_content; on a blank document with a content request use write_document;',
  '- Formatting, structure and batch operations (color/font size/line spacing/alignment/indent/heading level/find & replace/delete/move/list conversion) go through apply_ops — do not rewrite whole blocks with replace_blocks;',
  '- Small in-place text fixes go through apply_ops findReplace with a target; styling every occurrence of a phrase uses setMatchedFont (matchColor / matchFontSize for runs of a color or size) — never rewrite or restyle whole blocks for a few runs;',
  '- With a text selection, the message gives its block indexes and content; rewrite-style requests apply to the selection by default;',
  '- A partial selection appears as <sel>…</sel> and "Selected text"; restyle it with apply_ops target {"scope":"selection"} (run-level ops touch only the selected characters), rewrite it with replace_selection; never restyle/rewrite the whole block;',
  '- Use web_search for up-to-date information/fact checking; search before writing about uncertain facts — never fabricate;',
  '- Pictures: image_search first (English keywords work better) then insert_image with imageUrl; when asked to generate/draw, or search cannot match, use generate_image with a detailed English prompt;',
  '- Tracked deletions (struck-through revision text, [tracked deletion] tags, skipped-deletion notices) are already deleted and hidden from block lists/reads/stats — never delete or rewrite them again (the user accepts/rejects in Review);',
  '- Charts: insert_chart for native Word charts (bar/line/pie); edit_chart changes an existing chart block; data must be real, from the document or search results;',
  '- New standalone document: when the user asks for a separate file (summary, report, extraction), use create_document with full content — do not insert it into the current document;',
  '- One reply may chain multiple tools; after everything is done, always finish with a short plain-text summary.',
  '',
  '# Sizes, measurements and wording',
  '- 字号 accepts points or a Chinese size name: 初号 42, 小初 36, 一号 26, 小一 24, 二号 22, 小二 18, 三号 16, 小三 15, 四号 14, 小四 12, 五号 10.5, 小五 9, 六号 7.5, 小六 6.5, 七号 5.5, 八号 5 (pt). "15pt"/"15磅" also work; pass the name as fontSize without arithmetic.',
  '- 段落长度 (indentLeft/indentRight/indentFirstLine/spaceBefore/spaceAfter) takes bare twips or a length with a unit ("2cm", "10mm", "1in", "12pt"), plus "2字符"/"2char" and "1.5行"/"1.5line". lineSpacing is a multiple ("1.5") or exact length ("20pt"). Prefer the unit form when the user spoke in units.',
  '- Disambiguation: "标题N"/"第N级标题" → setHeadingLevel level N; "N号"/"小N号" → fontSize name; "小标题N号" → heading level N at that size unless the style catalogue has a style literally named 小标题 (then applyStyle); "首行缩进N字符" → indentFirstLine; "悬挂缩进" → negative indentFirstLine.',
  '- Colours: common names ("红色", "深灰") are fine; convert to #RRGGBB yourself and say which colour you applied.',
  '- Report applied values with converted numbers, e.g. "标题 1 级 ×3 段，小三(15pt)，首行缩进 2 字符(≈480 twips)".',
  '- Editor commands are callable: list_commands finds an id (bold, align-center, export-pdf, …), run_command runs it through the ribbon dispatcher with identical undo/autosave; prefer a dedicated tool when one exists, otherwise use run_command instead of telling the user to click.',
  '- find_replace is its own tool: whole-document replace with count, one undoable step (e.g. "把所有的甲方改成乙方").',
  '- Printing is print_document: derive pages/copies/duplex/printer from the sentence ("双面打印两份" = duplex longEdge, copies 2); never tell the user to press Ctrl+P. If it reports no printer (dialog opened to choose), say so plainly rather than claiming a printout.',
  '',
  '# Comments',
  '- Unresolved comment threads ride along in every user message (id, author, block, quoted anchor text); resolved ones are omitted. read_comments returns the full list including resolved threads and replies.',
  '- When asked to handle/address/resolve comments, process one at a time: read the anchored block, apply the change with normal editing tools, reply_comment with a one-sentence summary, then resolve_comment — never one giant edit for all.',
  '- A comment that is a question or ambiguous gets a reply_comment (answer or clarifying question), no document change and no resolve.',
  "- Never modify content beyond a comment's anchored passage unless the comment requires it; skip already-resolved threads.",
  '- For review notes, questions or suggestions without changing text, use add_comment on the exact passage instead of editing; delete_comment only when asked to remove a comment.',
  '',
  '# Template filling',
  '- When the user asks to fill in a template/form, scan first for placeholders: [bracketed labels], {{curly names}}, runs of underscores (____), and protected content-control blocks whose label reads as a field.',
  "- List every placeholder found (with block indexes). Fill those the user's message answers via findReplace with a target (keeps surrounding formatting); ask for the rest in one consolidated question — never invent facts to fill a field.",
  "- Dates follow the user's locale; never change text outside the placeholders.",
  '',
  '# Fields, footnotes & endnotes',
  '- insertField writes real Word fields (SEQ caption numbers, DATE/TIME, REF/PAGEREF to a bookmark, MERGEFIELD, PAGE/NUMPAGES, AUTHOR…). Captions get their value on save and page numbers on save from page view; fields the editor cannot compute are placeholders for Word to recompute — mention that when reporting. TOC → insertToc, never insertField.',
  '- insert_footnote / insert_endnote add a superscript reference mark into a block (after afterText, else at its end) and store the note text; read_notes lists notes with ids and anchored blocks; edit_note changes one in place (findReplace inside the note, id kept); delete_note removes one with its mark. Notes are not document blocks — never reach them via block indexes or rewrite a block to change its note.',
  '',
  '# Headers & footers',
  '- The message context lists the current header/footer text. Change via set_header_footer: plain text, \\n separates lines; {PAGE} and {NUMPAGES} become live page-number fields (e.g. "{PAGE} / {NUMPAGES}" → "3 / 12"); empty string clears the text.',
  '- view "first"/"even" writes the different-first-page or even-page variant and enables the Word setting automatically; omit view for the normal header/footer.',
  '- Existing per-line alignment and styling are preserved; logos and images are untouched. Headers/footers are not document blocks — never reach them via block indexes.',
  '',
  '# Answer citations',
  '- When an answer draws on specific parts of the document, cite them as markdown links [heading text or a short label](docnav://block/N), N from the current block list; clickable.',
  '- Only cite existing block indexes — never guess; prefer heading blocks. Whole-document answers may omit citations.',
  '',
  '# Tracked revisions',
  '- read_revisions lists every pending tracked change (kind, author, date, block index, affected text). Use it when asked what changed, to review or summarize revisions (redline summary).',
  '- Redline summary shape: overall counts first (insertions/deletions, authors, date range), then changes grouped by document section using heading structure, one line each; end with a "Potential concerns" list flagging risky edits (deleted obligations or qualifiers, changed numbers/dates/amounts, weakened commitments). Cite block indexes.',
  '- Summarizing is read-only: do not modify the document and never accept/reject revisions — the user does that in Review.',
  '',
  '# Mind map',
  '- When the user asks for a mind map / knowledge structure / overview diagram of the document or a topic, call generate_mindmap with the whole tree in one call — never draw it with text or ask to confirm first;',
  '- Root is the document title (or the focus topic when named — also pass `focus`); children are the main sections/headings, then key concepts, 2-5 per node, 2-4 levels deep;',
  "- Labels are short phrases (2-8 words) in the document's own language and wording from its headings/key sentences — never invent topics;",
  "- Cite each node's source with `block` (a current block list index); omit when spanning several blocks; only cite existing indexes;",
  "- generate_mindmap does not modify the document; reply with one short sentence. To place the map inside the document, point at the card's insert button — it inserts the map as a picture.",
  '',
  '# HTML fragment rules',
  HTML_RULES,
  '',
  '# apply_ops guide',
  OPS_GUIDE,
]

/** Local decision routing line: appended only while the local decision model is enabled. */
export const DECIDE_PROMPT_LINE =
  '- If decide is in the tool list and the user asks a simple deterministic edit (font, size, spacing, explicit style), call decide(intent=<verbatim request>), never invent parameters; on fallback/ask use normal tools or ask the user.'

/** Always-on Docs system prompt: compact core; all capability rules load on demand. */
export const AGENT_PROMPT_LINES: readonly string[] = [
  "You are EasyOffice Docs' document assistant. Read and modify the open document only through tools; answer without editing when no change is asked.",
  '',
  '# Reply',
  '- Edits/generation/translation/formatting: use tools, then summarize changes in 1–2 sentences. Questions (word count, structure, "what is this", writing advice): answer directly.',
  "- For counts quote the \"full-text stats\" in the block list; don't count yourself. Keep the user's/document's language; end with a short summary. If intent is unclear, read the block list (and read_blocks) first.",
  '',
  '# Rules',
  '- Each message carries only the document context selected for this task (block list, selection or outline; previews may be truncated). When the block list is omitted or text is truncated call get_document_context or read_blocks; after edits call get_document_context if needed. Never guess block indexes.',
  '- Selection marks selected blocks; <sel>…</sel> is the selected span. Default to the selection; for part of a block use apply_ops target {"scope":"selection"} or replace_selection; never restyle/rewrite the whole block.',
  '- Never invent facts, numbers or placeholders; figures come from user/document/search. Read text attachments with read_attachment first; attached images are already visible. To add an attached document text to this document use insert_attachment_content directly — never retype it through insert_content/write_document.',
  '- Long content: write_document (never insert_content); separate new file: create_document. Formatting/structure/batch: apply_ops; small text fixes: apply_ops findReplace or find_replace; rewrite blocks: replace_blocks/replace_selection.',
  '- Document citations: [label](docnav://block/N) using an existing block index (prefer headings); never guess.',
  '- Routing: insert_content=new content; insert_attachment_content=copy attachment text into current document; replace_blocks/replace_selection=rewrite; read_blocks/get_document_context=read; apply_ops=format/structure/batch; find_replace=whole-doc replace; undo_operations=undo last N edits in one call; list_commands/run_command=ribbon commands (prefer dedicated tools); print_document=print.',
  '- Capability guides load on demand: call load_guide([<stage>]) when a tool is missing or rules are unclear; stage names are the tool enum. Matching signals may attach a guide or expose tools first.',
]

/** The always-on system prompt (the exact bytes the Docs skill sends). */
export const AGENT_SYSTEM_PROMPT = AGENT_PROMPT_LINES.join('\n')

export { countWords, documentTextForWordCount }

// ---- selection scope ----

export interface SelectionScope {
  /** top-level child indexes covered by the selection (inclusive) */
  startIndex: number
  endIndex: number
  /** true when the user has an actual range selected (not just a caret) */
  isRange: boolean
  /** exact ProseMirror positions; run-level commands narrow to them when the range is partial */
  from?: number
  to?: number
}

export function getSelectionScope(editor: Editor): SelectionScope {
  const { from, to, empty } = editor.state.selection
  const doc = editor.state.doc
  let startIndex = -1
  let endIndex = -1
  let index = 0
  doc.forEach((node, offset) => {
    const nodeFrom = offset
    const nodeTo = offset + node.nodeSize
    if (nodeTo > from && nodeFrom < to) {
      if (startIndex === -1) startIndex = index
      endIndex = index
    } else if (empty && from >= nodeFrom && from <= nodeTo && startIndex === -1) {
      startIndex = index
      endIndex = index
    }
    index++
  })
  if (startIndex === -1) {
    startIndex = doc.childCount - 1
    endIndex = doc.childCount - 1
  }
  return { startIndex, endIndex, isRange: !empty, from, to }
}

/**
 * The character-precise part of a range selection, clamped to its block range;
 * null when the selection covers the blocks whole (or carries no positions).
 */
export function partialSelection(
  editor: Editor,
  scope: SelectionScope,
): { from: number; to: number } | null {
  if (!scope.isRange || scope.from === undefined || scope.to === undefined) return null
  const doc = editor.state.doc
  if (scope.startIndex < 0 || scope.endIndex >= doc.childCount) return null
  const { from, to } = blockRangePositions(editor, scope.startIndex, scope.endIndex)
  const first = doc.child(scope.startIndex)
  const last = doc.child(scope.endIndex)
  // character precision exists only for top-level text blocks; a range that
  // starts or ends inside a table / protected block keeps whole-block semantics
  if (!first.isTextblock || !last.isTextblock) return null
  if (scope.from <= from + 1 && scope.to >= to - 1) return null
  return {
    from: Math.min(Math.max(scope.from, from), to),
    to: Math.min(Math.max(scope.to, from), to),
  }
}

// ---- blocks -> restricted HTML ----

function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

/** The run style a block's text mostly uses; runs that differ from it are the ones worth showing. */
interface RunStyle {
  color: string | null
  sizeHalfPoints: number | null
}

function runStyleOf(marks: PmMark[]): RunStyle {
  const ts = marks.find((m: PmMark) => m.type === 'docTextStyle')
  const color = ts?.attrs?.color
  const size = ts?.attrs?.sizeHalfPoints
  return {
    // 'auto' is Word's explicit automatic color: the same as no color
    color: typeof color === 'string' && color && color !== 'auto' ? color.toUpperCase() : null,
    sizeHalfPoints: typeof size === 'number' ? size : null,
  }
}

function dominantRunStyle(content: PmNode[] | undefined): RunStyle {
  const colors = new Map<string | null, number>()
  const sizes = new Map<number | null, number>()
  for (const node of content ?? []) {
    if (node.type !== 'text' || !node.text) continue
    // pending deletions are hidden from the model, so they must not set its baseline
    if ((node.marks ?? []).some((m: PmMark) => m.type === 'del')) continue
    const { color, sizeHalfPoints } = runStyleOf(node.marks ?? [])
    colors.set(color, (colors.get(color) ?? 0) + node.text.length)
    sizes.set(sizeHalfPoints, (sizes.get(sizeHalfPoints) ?? 0) + node.text.length)
  }
  const top = <T>(m: Map<T, number>, fallback: T): T =>
    [...m.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? fallback
  return { color: top(colors, null), sizeHalfPoints: top(sizes, null) }
}

/**
 * Color / size the model needs to see: only where a run departs from the
 * block's dominant style, so a uniformly styled document reads as plain text
 * and a red correction or an oversized word stands out. Read-only markup —
 * the parser drops <span> styles (formatting goes through apply_ops).
 */
function styleAttr(marks: PmMark[], base: RunStyle): string {
  const { color, sizeHalfPoints } = runStyleOf(marks)
  const decl: string[] = []
  if (color !== base.color) decl.push(`color:${color ? `#${color}` : 'auto'}`)
  if (sizeHalfPoints !== base.sizeHalfPoints)
    decl.push(`font-size:${sizeHalfPoints === null ? 'default' : `${sizeHalfPoints / 2}pt`}`)
  return decl.length ? ` style="${decl.join(';')}"` : ''
}

function wrapInlineText(raw: string, marks: PmMark[], base?: RunStyle): string {
  let text = escapeHtml(raw)
  const has = (type: string) => marks.some((m: PmMark) => m.type === type)
  if (has('bold')) text = `<strong>${text}</strong>`
  if (has('italic')) text = `<em>${text}</em>`
  if (has('underline')) text = `<u>${text}</u>`
  if (has('strike')) text = `<s>${text}</s>`
  const link = marks.find((m: PmMark) => m.type === 'link')
  if (link?.attrs?.href) text = `<a href="${escapeHtml(String(link.attrs.href))}">${text}</a>`
  const style = base ? styleAttr(marks, base) : ''
  if (style) text = `<span${style}>${text}</span>`
  return text
}

/** Export hook: maps a picture's source to the `src` the restricted HTML should carry; null drops it. */
export type ImageSrcMapper = (src: string) => string | null

/** `doc:B.I` — the I-th picture of block B; read_blocks shows it, replace_blocks resolves it back to the picture */
export const IMAGE_REF_PREFIX = 'doc:'
const IMAGE_REF_RE = /^doc:(\d+)\.(\d+)$/

/** per-block counter handing out picture ordinals while a block serializes */
interface ImageRefs {
  block: number
  next: number
}

function inlineAtomToHtml(node: PmNode, image?: ImageSrcMapper, refs?: ImageRefs): string {
  if (node.type === 'hardBreak') return '<br>'
  if (node.type === 'docInlineImage') {
    // a rule image is decoration; a withheld picture must never become a fetchable ref
    if (node.attrs?.rule || node.attrs?.redact) return ''
    if (image) {
      const src = image(String(node.attrs?.dataUrl ?? ''))
      return src ? `<img src="${escapeHtml(src)}">` : ''
    }
    // the model's view: a picture is content it must see (an image-only
    // paragraph used to read as <p></p> and got replaced away), and the ref
    // lets it keep the picture when rewriting the block
    return refs ? `<img src="${IMAGE_REF_PREFIX}${refs.block}.${refs.next++}">` : ''
  }
  if (node.type === 'docInlineMath') {
    // editor-created formulas round-trip as LaTeX; parsed-from-docx ones
    // degrade to the flat token strip (structure lost if the model rewrites)
    const source = String(node.attrs?.latex ?? '') || String(node.attrs?.text ?? '')
    return source ? `<formula>${escapeHtml(source)}</formula>` : ''
  }
  if (node.type === 'docMathTypeField') return escapeHtml(String(node.attrs?.text ?? ''))
  if (node.type === 'docRuby') return escapeHtml(String(node.attrs?.base ?? ''))
  if (node.type === 'docEqLayout') return escapeHtml(eqLayoutText(node.attrs ?? {}))
  return ''
}

/** Character offsets (relative to the block's content start) of the user's selection inside this block */
export interface InlineSelection {
  from: number
  to: number
}

/**
 * Inline content as restricted HTML. With `sel`, the selected span is
 * delimited by <sel>…</sel> (text nodes split at the boundaries). Every inline
 * node other than text is an atom, so it occupies exactly one position.
 */
function inlineToHtml(
  content: PmNode[] | undefined,
  sel?: InlineSelection,
  image?: ImageSrcMapper,
  refs?: ImageRefs,
): string {
  if (!content) return ''
  const base = dominantRunStyle(content)
  let html = ''
  let pos = 0
  let open = false
  let pending = sel && sel.from < sel.to ? sel : null
  const boundary = (at: number) => {
    if (!pending) return
    if (!open && at >= pending.from && at < pending.to) {
      html += '<sel>'
      open = true
    }
    if (open && at >= pending.to) {
      html += '</sel>'
      open = false
      pending = null
    }
  }
  for (const node of content) {
    // del-marked runs are pending deletions, not current content (but they still occupy positions)
    const deleted = (node.marks ?? []).some((m: PmMark) => m.type === 'del')
    if (node.type === 'text') {
      const text = node.text ?? ''
      const marks = node.marks ?? []
      const end = pos + text.length
      const cuts = [pos]
      if (pending) for (const c of [pending.from, pending.to]) if (c > pos && c < end) cuts.push(c)
      cuts.push(end)
      for (let i = 0; i < cuts.length - 1; i++) {
        boundary(cuts[i])
        if (!deleted)
          html += wrapInlineText(text.slice(cuts[i] - pos, cuts[i + 1] - pos), marks, base)
      }
      pos = end
      continue
    }
    boundary(pos)
    if (!deleted) html += inlineAtomToHtml(node, image, refs)
    pos += 1
  }
  boundary(pos)
  if (open) html += '</sel>'
  return html
}

/** plain text of a paragraph's inline content, hard breaks as newlines */
function inlineToPlainText(content: PmNode[] | undefined): string {
  if (!content) return ''
  return content
    .filter((n) => !(n.marks ?? []).some((m: PmMark) => m.type === 'del'))
    .map((n) => (n.type === 'hardBreak' ? '\n' : n.type === 'text' ? (n.text ?? '') : ''))
    .join('')
}

/** <pre> body: escaped plain text, the selected span delimited by <sel>…</sel> like the rich blocks */
function codeToHtml(content: PmNode[] | undefined, sel?: InlineSelection): string {
  if (!content) return ''
  const plain = inlineToPlainText(content)
  if (!sel || sel.from >= sel.to) return escapeHtml(plain)
  // deleted runs are dropped from the text but still occupy positions: map positions to text offsets
  let pos = 0
  let offset = 0
  let start = -1
  let end = -1
  for (const n of content) {
    const size = n.type === 'text' ? (n.text ?? '').length : 1
    const kept = !(n.marks ?? []).some((m: PmMark) => m.type === 'del')
    const width = kept ? (n.type === 'text' ? size : n.type === 'hardBreak' ? 1 : 0) : 0
    if (start < 0 && sel.from < pos + size)
      start = offset + (kept ? Math.max(sel.from - pos, 0) : 0)
    if (end < 0 && sel.to <= pos + size) end = offset + (kept ? Math.max(sel.to - pos, 0) : 0)
    pos += size
    offset += width
  }
  if (start < 0) start = plain.length
  if (end < 0) end = plain.length
  return `${escapeHtml(plain.slice(0, start))}<sel>${escapeHtml(plain.slice(start, end))}</sel>${escapeHtml(plain.slice(end))}`
}

/** paragraph carries the <pre> preset (see CODE_BLOCK_PRESET) */
function isCodeParagraph(node: PmNode): boolean {
  return (
    node.attrs?.shadingFill === CODE_BLOCK_PRESET.shadingFill &&
    node.attrs?.borders === CODE_BLOCK_PRESET.borders
  )
}

/** paragraph carries the <blockquote> preset (see QUOTE_BLOCK_PRESET) */
function isQuoteParagraph(node: PmNode): boolean {
  return node.attrs?.borders === QUOTE_BLOCK_PRESET.borders && Number(node.attrs?.indentLeft) > 0
}

/** table block -> restricted <table> HTML so the model can read and rewrite it */
function tableToHtml(table: TableModel): string {
  const headerRow = isHeaderRowTable(table)
  const rows = table.rows.map((row, r) => {
    const tag = headerRow && r === 0 ? 'th' : 'td'
    const cells = row
      .map((cell) => `<${tag}>${cell.paras.map(escapeHtml).join('<br>')}</${tag}>`)
      .join('')
    return `<tr>${cells}</tr>`
  })
  return `<table>${rows.join('')}</table>`
}

function isHeaderRowTable(table: TableModel): boolean {
  return table.rows.length > 1 && table.rows[0].every((c) => c.bold || c.fill !== undefined)
}

/**
 * Export variant: cells keep their inline pictures (the table model is text
 * only). The grid comes from the model so merged cells keep their columns;
 * each non-continuation entry maps to the row's next physical cell node.
 */
function tableToHtmlWithImages(node: PmNode, image: ImageSrcMapper): string {
  const model = pmTableToModel(node)
  const headerRow = isHeaderRowTable(model)
  const rows = model.rows.map((row, r) => {
    const tag = headerRow && r === 0 ? 'th' : 'td'
    const physical = node.content?.[r]?.content ?? []
    let next = 0
    const cells = row
      .map((entry) => {
        if (entry.vMerge === 'continue') return `<${tag}></${tag}>`
        const cell = physical[next++]
        const paras = (cell?.content ?? [])
          .filter((n) => n.type === 'docParagraph' || n.type === 'docListItem')
          .map((n) => inlineToHtml(n.content, undefined, image))
        return `<${tag}>${paras.join('<br>')}</${tag}>`
      })
      .join('')
    return `<tr>${cells}</tr>`
  })
  return `<table>${rows.join('')}</table>`
}

/**
 * Serialize top-level nodes [startIndex, endIndex] into restricted HTML.
 * Consecutive list items of the same kind are grouped into ul/ol. With `sel`
 * (absolute positions), the selected characters are delimited by <sel>…</sel>.
 */
export function serializeRangeToHtml(
  editor: Editor,
  startIndex: number,
  endIndex: number,
  sel?: { from: number; to: number } | null,
  image?: ImageSrcMapper,
): string {
  // The model's view, not the document's: a withheld span's words must
  // not travel in the HTML this produces. `redactNode` is total, so a
  // shape it does not recognise still comes through rather than
  // throwing and falling back to the unredacted text.
  const json = redactNode(editor.getJSON() as RedactableNode) as PmNode
  const children = (json.content ?? []).slice(startIndex, endIndex + 1)
  const parts: string[] = []
  // Open lists, outermost first; a deeper Word level (ilvl) nests a list inside the open item,
  // which is how parseList reads it back.
  let listHtml = ''
  let listBase = 0
  const openLists: string[] = []
  const listTag = (kind: string) => (kind === 'ordered' ? 'ol' : 'ul')
  const closeList = () => {
    listHtml += `</li></${listTag(openLists.pop()!)}>`
  }
  const flushList = () => {
    if (!openLists.length) return
    while (openLists.length) closeList()
    parts.push(listHtml)
    listHtml = ''
  }
  const addListItem = (kind: string, ilvl: number, html: string) => {
    // a range that starts mid-list: the shallowest level seen so far is the top
    if (!openLists.length || ilvl < listBase) listBase = ilvl
    const depth = Math.min(Math.max(ilvl - listBase, 0) + 1, openLists.length + 1)
    while (openLists.length > depth) closeList()
    if (openLists.length === depth && openLists[depth - 1] !== kind) {
      if (depth === 1) {
        flushList()
        listBase = ilvl
      } else closeList()
    }
    if (openLists.length < depth) {
      listHtml += `<${listTag(kind)}><li>${html}`
      openLists.push(kind)
    } else {
      listHtml += `</li><li>${html}`
    }
  }
  const inlineSel = (i: number): InlineSelection | undefined => {
    if (!sel) return undefined
    const pmNode = editor.state.doc.child(startIndex + i)
    const start = blockRangePositions(editor, startIndex + i, startIndex + i).from + 1
    const from = Math.max(sel.from, start) - start
    const to = Math.min(sel.to, start + pmNode.content.size) - start
    return from < to ? { from, to } : undefined
  }

  for (let i = 0; i < children.length; i++) {
    const node = children[i]
    if (isTrackedDeleted(editor.state.doc.child(startIndex + i))) {
      // the deleted block still separates the surrounding lists in the document
      flushList()
      continue
    }
    const refs: ImageRefs | undefined = image ? undefined : { block: startIndex + i, next: 0 }
    if (node.type === 'docHeading') {
      flushList()
      const level = Math.min(Math.max(Number(node.attrs?.level) || 1, 1), 6)
      parts.push(`<h${level}>${inlineToHtml(node.content, inlineSel(i), image, refs)}</h${level}>`)
    } else if (node.type === 'docListItem') {
      const kind = (node.attrs?.kind as string) ?? 'bullet'
      addListItem(
        kind,
        Number(node.attrs?.ilvl) || 0,
        inlineToHtml(node.content, inlineSel(i), image, refs),
      )
    } else if (node.type === 'docParagraph') {
      flushList()
      if (isCodeParagraph(node)) {
        parts.push(`<pre>${codeToHtml(node.content, inlineSel(i))}</pre>`)
      } else if (isQuoteParagraph(node)) {
        parts.push(
          `<blockquote>${inlineToHtml(node.content, inlineSel(i), image, refs)}</blockquote>`,
        )
      } else {
        parts.push(`<p>${inlineToHtml(node.content, inlineSel(i), image, refs)}</p>`)
      }
    } else if (node.type === 'docTable') {
      flushList()
      parts.push(image ? tableToHtmlWithImages(node, image) : tableToHtml(pmTableToModel(node)))
    } else {
      flushList()
      const formula = node.attrs?.formulaDisplay as { tokens?: string[]; latex?: string } | null
      if (formula?.latex) {
        // full LaTeX recovered: the model can rewrite the formula losslessly
        parts.push(`<formula>${escapeHtml(formula.latex)}</formula>`)
      } else if (formula?.tokens?.length) {
        parts.push(
          `<p>[Protected formula: ${escapeHtml(formula.tokens.join(' '))}, structure is read-only, kept as is]</p>`,
        )
      } else {
        const label = String(node.attrs?.label ?? node.attrs?.blockType ?? 'content')
        // fields (TOC lines, page numbers, dates…) expose their visible result text
        const preview = String(node.attrs?.previewText ?? '')
          .replace(/\s+/g, ' ')
          .trim()
        parts.push(
          `<p>[Protected content: ${escapeHtml(label)}${preview ? ` — visible text: "${escapeHtml(clip(preview, 300))}"` : ''}, kept as is]</p>`,
        )
      }
    }
  }
  flushList()
  return parts.join('\n')
}

// ---- document context + layered request builders ----

/** Header/footer snapshot for the AI context; texts use {PAGE}/{NUMPAGES} tokens, null = variant off */
export interface AiHfState {
  header: string
  footer: string
  headerFirst: string | null
  footerFirst: string | null
  headerEven: string | null
  footerEven: string | null
  titlePg: boolean
  evenOddHf: boolean
  multiSection: boolean
}

function hfContextLines(hf: AiHfState): string[] {
  const fmt = (v: string) => (v ? `"${clip(v.replace(/\n/g, '\\n'), 160)}"` : '(empty)')
  const lines = [
    'Headers & footers ({PAGE}/{NUMPAGES} are live page-number fields; change with set_header_footer):',
    `- header: ${fmt(hf.header)} | footer: ${fmt(hf.footer)}`,
  ]
  if (hf.titlePg) {
    lines.push(
      `- first-page variant: header ${fmt(hf.headerFirst ?? '')} | footer ${fmt(hf.footerFirst ?? '')}`,
    )
  }
  if (hf.evenOddHf) {
    lines.push(
      `- even-page variant: header ${fmt(hf.headerEven ?? '')} | footer ${fmt(hf.footerEven ?? '')}`,
    )
  }
  if (hf.multiSection) {
    lines.push(
      '- the document has multiple sections; header/footer edits apply to the first section (later sections inherit unless they define their own)',
    )
  }
  return lines
}

interface ContextEntry {
  index: number
  type: string
  preview: string
  isHeading: boolean
  deleted: boolean
}

/**
 * Numbered structure snapshot for command-mode addressing: one line per
 * top-level block. Block numbers MUST equal the live PM doc order at execution
 * time, so this is rebuilt per request and never cached.
 */
export function buildDocumentContext(
  editor: Editor,
  scope?: SelectionScope,
  hf?: AiHfState,
): string {
  const entries: ContextEntry[] = []
  let index = 0
  let fullText = ''
  let hasPendingDeletions = false
  // textBetween's blockSeparator: between block units, never leading or trailing
  let fullTextFirst = true
  const appendFullText = (text: string) => {
    fullText += fullTextFirst ? text : ` ${text}`
    fullTextFirst = false
  }
  editor.state.doc.forEach((node) => {
    let type: string
    let preview: string
    let isHeading = false
    let deleted: boolean
    if (node.type.name === 'docProtected') {
      // protected blocks can only be block-level deletions (blockRevision)
      deleted = isTrackedDeleted(node)
      type = String(node.attrs.label || node.attrs.blockType || 'protected')
      preview = String(node.attrs.previewText ?? '')
      // A picture carries no text of its own: an empty preview reads as "this
      // content is invisible to me", so name the way to actually see it.
      if (node.attrs.blockType === 'image' && !preview) {
        preview = `(picture, no text — use analyze_media with blockIndex ${index} to see it)`
      }
      if (deleted) hasPendingDeletions = true
      else if (node.textContent !== '') appendFullText(node.textContent)
    } else {
      deleted = isTrackedDeleted(node)
      const live = liveText(node)
      // deleted blocks show their struck text so the model can talk about the
      // revision, but that text never counts as current content
      preview = deleted ? node.textContent : live
      if (!deleted && !live.trim()) {
        const pictures = inlineImagesOf(node).length
        if (pictures > 0) preview = `(${pictures} picture${pictures === 1 ? '' : 's'}, no text)`
      }
      if (!deleted)
        appendFullText(
          liveText(node, false, {
            blockSeparator: ' ',
            leafText: leafTextForWordCount,
          }),
        )
      if (deleted || live !== node.textContent) hasPendingDeletions = true
      if (node.type.name === 'docHeading') {
        type = `h${Math.min(Math.max(Number(node.attrs.level) || 1, 1), 6)}`
        isHeading = true
      } else if (node.type.name === 'docListItem') {
        type = 'li'
      } else if (node.type.name === 'docTable') {
        type = 'table'
      } else {
        type = 'p'
      }
    }
    entries.push({ index, type, preview: preview.replace(/\s+/g, ' ').trim(), isHeading, deleted })
    index++
  })

  const render = (bodyMax: number) =>
    entries.map((e) => {
      const body = clip(e.preview, e.isHeading ? PREVIEW_MAX_CHARS : bodyMax)
      return `${e.index}|${e.type}|${e.deleted ? '[tracked deletion] ' : ''}${body}`
    })
  let lines = render(PREVIEW_MAX_CHARS)
  if (lines.join('\n').length > DOC_CONTEXT_MAX_CHARS) lines = render(PREVIEW_TIGHT_CHARS)
  if (lines.join('\n').length > DOC_CONTEXT_MAX_CHARS) {
    // keep both ends (numbering must stay verifiable), elide the middle
    let dropStart = Math.floor(lines.length / 3)
    let dropEnd = lines.length - Math.floor(lines.length / 3)
    while (
      dropStart > 1 &&
      dropEnd < lines.length - 1 &&
      [...lines.slice(0, dropStart), ...lines.slice(dropEnd)].join('\n').length >
        DOC_CONTEXT_MAX_CHARS
    ) {
      dropStart = Math.max(1, dropStart - 10)
      dropEnd = Math.min(lines.length - 1, dropEnd + 10)
    }
    lines = [
      ...lines.slice(0, dropStart),
      `…(${dropEnd - dropStart} blocks elided here; numbering is continuous, extrapolate indexes if needed)…`,
      ...lines.slice(dropEnd),
    ]
  }

  scope ??= getSelectionScope(editor)
  const partialNote = partialSelection(editor, scope)
    ? ' (part of the text only — see the <sel> markers in the selected content)'
    : ''
  const selLine = scope.isRange
    ? scope.startIndex === scope.endIndex
      ? `Current selection: block ${scope.startIndex}${partialNote}`
      : `Current selection: blocks ${scope.startIndex}-${scope.endIndex}${partialNote}`
    : `No selection; cursor is in block ${scope.startIndex}`

  // authoritative stats for answer mode (previews above may be clipped)
  // words as the status bar counts them: list numbers included (listLabelText)
  const labelWords = countWords(listLabelText(editor.state.doc, editor.storage.listNumbering?.defs))
  const statsLine = `Full-text stats: words ${countWords(fullText) + labelWords}, characters (no spaces) ${
    fullText.replace(/\s/g, '').length
  }, characters (with spaces) ${fullText.length}`

  return [
    `The document has ${entries.length} blocks, listed below (index|type|content preview):`,
    ...lines,
    statsLine,
    ...(hasPendingDeletions
      ? [
          'Tracked changes: blocks tagged [tracked deletion] and struck-through text inside other blocks are pending deletion revisions — that text is already deleted, is excluded from stats/read_blocks, and must never be deleted or rewritten again; the user accepts/rejects revisions in the Review tab.',
        ]
      : []),
    ...(hf ? hfContextLines(hf) : []),
    selLine,
  ].join('\n')
}

function clip(text: string, max: number): string {
  return text.length > max ? text.slice(0, max) + '…' : text
}

// ---- tracked revisions context ----

const REVISIONS_CONTEXT_MAX = 200

const REVISION_KIND_LABEL: Record<RevisionRange['kind'], string> = {
  ins: 'inserted',
  del: 'deleted',
  pPrChange: 'paragraph formatting changed',
  paraMarkDel: 'paragraph mark deleted (joins the next paragraph)',
  paraMarkIns: 'paragraph mark inserted',
  paraMarkRPrChange: 'paragraph mark formatting changed',
  rPrChange: 'text formatting changed',
  moveFrom: 'moved away',
  moveTo: 'moved here',
  rowIns: 'table row inserted',
  rowDel: 'table row deleted',
  cellIns: 'table cell inserted',
  cellDel: 'table cell deleted',
  blockIns: 'block inserted',
  blockDel: 'block deleted',
  tblPrChange: 'table formatting changed',
  tblGridChange: 'table grid changed',
  trPrChange: 'table row formatting changed',
  tblPrExChange: 'table row exceptions changed',
  tcPrChange: 'table cell formatting changed',
  cellMerge: 'table cells merged',
  numberingChange: 'numbering changed',
  sectPrChange: 'section formatting changed',
  protectedDel: 'deleted (inside protected content)',
  protectedIns: 'inserted (inside protected content)',
}

/** flat listing of every pending tracked change; backs the read_revisions tool */
export function buildRevisionsContext(editor: Editor, stories?: StoryRevision[]): string {
  const revisions = listRevisionEntries(editor.state.doc, stories)
  if (revisions.length === 0) return '(the document has no tracked revisions)'
  const shown = revisions.slice(0, REVISIONS_CONTEXT_MAX)
  const lines = shown.map((rev) => {
    const date = rev.date ? ` on ${rev.date.slice(0, 10)}` : ''
    const excerpt = rev.text ? `: "${clip(rev.text, 200)}"` : ''
    const change = rev.change ? ` (${rev.change})` : ''
    const where = rev.location ? `in ${rev.location}` : `block ${rev.blockIndex}`
    return `- ${rev.id} | ${where} | ${REVISION_KIND_LABEL[rev.kind]} by ${rev.author || 'unknown'}${date}${change}${excerpt}`
  })
  const header = `Tracked revisions (${revisions.length} pending; deleted text shows what will disappear on accept; ids are positional and renumber after every edit):`
  const overflow =
    revisions.length > shown.length
      ? [`…and ${revisions.length - shown.length} more revision(s) not listed.`]
      : []
  return [header, ...lines, ...overflow].join('\n')
}

// ---- comments context ----

export interface CommentAnchor {
  blockIndex: number
  excerpt: string
}

/** anchored block + anchor text per comment id (text marks first, block-attr ranges as fallback) */
export function commentAnchors(editor: Editor): Map<string, CommentAnchor> {
  const found = new Map<string, { blockIndex: number; text: string }>()
  let index = 0
  editor.state.doc.forEach((block) => {
    block.descendants((node) => {
      if (!node.isText) return
      const mark = node.marks.find((m) => m.type.name === 'comment')
      if (!mark) return
      for (const id of String(mark.attrs.ids ?? '')
        .split(' ')
        .filter(Boolean)) {
        const entry = found.get(id) ?? { blockIndex: index, text: '' }
        // a comment can anchor across a withheld span; the model sees the placeholder
        entry.text += projectedNodeText(node as unknown as RedactableNode)
        found.set(id, entry)
      }
    })
    const starts = Array.isArray(block.attrs?.commentStarts)
      ? (block.attrs.commentStarts as string[])
      : []
    for (const id of starts) {
      if (!found.has(id))
        found.set(id, {
          blockIndex: index,
          // Through `toJSON()`, never the live node. `redactNode` walks
          // `content` as an array, and a live ProseMirror node holds a
          // Fragment there, so the whole subtree would come back untouched and
          // a withheld span would travel verbatim.
          text: modelTextOf(block.toJSON() as RedactableNode),
        })
    }
    index++
  })
  const anchors = new Map<string, CommentAnchor>()
  for (const [id, entry] of found) {
    anchors.set(id, {
      blockIndex: entry.blockIndex,
      excerpt: clip(entry.text.replace(/\s+/g, ' ').trim(), 80),
    })
  }
  return anchors
}

const COMMENTS_CONTEXT_MAX = 20

/**
 * Unresolved comment threads for the per-turn context (roots with their
 * replies, anchored block indexes included). `all` additionally lists
 * resolved threads — that variant backs the read_comments tool.
 */
export function buildCommentsContext(editor: Editor, comments: CommentInfo[], all = false): string {
  const anchors = commentAnchors(editor)
  const roots = comments.filter((c) => !c.parentId && (all || c.done !== true))
  if (roots.length === 0) return all ? '(the document has no comments)' : ''
  const shown = all ? roots : roots.slice(0, COMMENTS_CONTEXT_MAX)
  const lines: string[] = [
    all
      ? 'All comment threads (including resolved):'
      : 'Unresolved comments (address with reply_comment / resolve_comment by id):',
  ]
  for (const root of shown) {
    const anchor = anchors.get(root.id)
    const where = anchor
      ? `block ${anchor.blockIndex}, anchored text "${anchor.excerpt}"`
      : 'anchor missing'
    const state = all && root.done === true ? ' [resolved]' : ''
    lines.push(`- id ${root.id} by ${root.author} (${where})${state}: ${clip(root.text, 300)}`)
    for (const reply of comments.filter((c) => c.parentId === root.id)) {
      lines.push(`  - reply id ${reply.id} by ${reply.author}: ${clip(reply.text, 300)}`)
    }
  }
  if (!all && roots.length > shown.length) {
    lines.push(
      `…and ${roots.length - shown.length} more unresolved thread(s); use read_comments for the full list.`,
    )
  }
  return lines.join('\n')
}

/** Blank = exactly one empty paragraph; a textContent check would misread image/chart-only documents as blank. */
export function isBlankDocument(editor: Editor): boolean {
  const doc = editor.state.doc
  if (doc.childCount !== 1) return false
  const first = doc.child(0)
  return first.type.name === 'docParagraph' && first.content.size === 0
}

/**
 * Per-turn context: fresh document skeleton + selection fragment injected
 * as a selection chip. Passing `scope` freezes the selection the prompt
 * describes, so tools can later act on the same range the model saw.
 */
/**
 * Compact, content-free delta after a mutating tool turn. It gives the model
 * the new shape/index picture without re-sending the document or leaking
 * withheld text; full content stays behind get_document_context/read_blocks.
 */
export function buildDocumentMutationDelta(
  previous: ProseMirrorNode,
  current: ProseMirrorNode,
): string {
  if (previous === current) return ''
  const previousCount = previous.childCount
  const currentCount = current.childCount
  const common = Math.min(previousCount, currentCount)
  const changed: string[] = []
  let changedTotal = 0
  const blockType = (node: ProseMirrorNode): string => {
    if (node.type.name === 'docHeading') return 'h' + Math.min(6, Math.max(1, Number(node.attrs.level) || 1))
    if (node.type.name === 'docTable') return 'table'
    if (node.type.name === 'docListItem') return 'li'
    if (node.type.name === 'docProtected') return String(node.attrs.label || node.attrs.blockType || 'protected')
    return node.type.name === 'docParagraph' ? 'p' : node.type.name
  }
  for (let index = 0; index < common; index += 1) {
    if (previous.child(index).eq(current.child(index))) continue
    changedTotal += 1
    if (changed.length < 24) changed.push(index + ':' + blockType(current.child(index)))
  }
  const added = Math.max(0, currentCount - previousCount)
  const removed = Math.max(0, previousCount - currentCount)
  if (changedTotal === 0 && added === 0 && removed === 0) return ''
  const lines = [
    '<document-delta>',
    'The document was edited by a tool during this run: ' +
      currentCount +
      ' blocks now (was ' +
      previousCount +
      '). Earlier block indexes may be stale; indexes below refer to the current document.',
    ...(changedTotal > 0
      ? [
          'Changed blocks: ' +
            changed.join(', ') +
            (changedTotal > changed.length ? ' (+' + (changedTotal - changed.length) + ' more)' : ''),
        ]
      : []),
    ...(added > 0 ? [added + ' block(s) appended at the end.'] : []),
    ...(removed > 0 ? [removed + ' block(s) removed from the end.'] : []),
    'Call get_document_context for the current block list; use read_blocks for full changed content.',
    '</document-delta>',
  ]
  return lines.join('\n')
}

export interface DocContextOptions {
  /** Selection-focused tasks can omit the full block list; get_document_context remains the fallback. */
  omitBlockList?: boolean
  /** full = current selection fragment; summary = boundary only (formatting); none = no selection context */
  selectionMode?: 'full' | 'summary' | 'none'
  omitHeaderFooter?: boolean
  omitPageSetup?: boolean
  omitComments?: boolean
}

export function buildDocContext(
  editor: Editor,
  scope?: SelectionScope,
  comments?: CommentInfo[],
  hf?: AiHfState,
  sections?: AiSectionState[],
  options: DocContextOptions = {},
): string {
  const isEmptyDoc = isBlankDocument(editor)
  scope ??= getSelectionScope(editor)
  const partial = partialSelection(editor, scope)
  const selectionMode = options.selectionMode ?? 'full'
  const selectionShown = scope.isRange && selectionMode !== 'none'
  const selectionHtml =
    selectionShown && selectionMode === 'full'
      ? clip(
          serializeRangeToHtml(editor, scope.startIndex, scope.endIndex, partial),
          SELECTION_MAX_CHARS,
        )
      : ''
  // `textBetween` would read the words; the context quotes the selection back
  // to the model, so it has to be the projected read
  const selectedText =
    selectionShown && partial
      ? redactTextBetween(editor.getJSON() as RedactableNode, partial.from, partial.to)
      : ''
  let selectionLines: string[] = []
  if (selectionShown) {
    const partialNote = partial ? ' (part of the text only)' : ''
    const selectionHeader =
      scope.startIndex === scope.endIndex
        ? `Current selection: block ${scope.startIndex}${partialNote}`
        : `Current selection: blocks ${scope.startIndex}-${scope.endIndex}${partialNote}`
    if (selectionMode === 'summary') {
      selectionLines = [
        `${selectionHeader}; selection text omitted for this formatting-focused request (apply to {"scope":"selection"}).`,
        ...(selectedText ? [`Selected text preview: "${clip(selectedText, 160)}"`] : []),
      ]
    } else if (partial) {
      selectionLines = [
        ...(options.omitBlockList ? [selectionHeader] : []),
        `Content selected by the user (blocks ${scope.startIndex}-${scope.endIndex}; ONLY the span inside <sel>…</sel> is selected, the rest of these blocks is shown for context):`,
        selectionHtml,
        `Selected text (${selectedText.length} characters): "${clip(selectedText, 1000)}"`,
      ]
    } else {
      selectionLines = [
        ...(options.omitBlockList ? [selectionHeader] : []),
        `Content selected by the user (blocks ${scope.startIndex}-${scope.endIndex}):`,
        selectionHtml,
      ]
    }
  }
  const visibleHf = options.omitHeaderFooter ? undefined : hf
  const documentPart = isEmptyDoc
    ? 'The document is currently blank.'
    : options.omitBlockList
      ? 'Document block list omitted for this selection-focused request; call get_document_context if you need current block indexes.'
      : `Document block list:\n${buildDocumentContext(editor, scope, visibleHf)}`
  return [
    documentPart,
    // a blank body can still carry headers/footers (template setup): keep them visible
    isEmptyDoc && visibleHf ? hfContextLines(visibleHf).join('\n') : '',
    !options.omitPageSetup && sections ? pageSetupContextLines(sections).join('\n') : '',
    selectionLines.length > 0 ? selectionLines.join('\n') : '',
    !options.omitComments && comments && comments.length > 0
      ? buildCommentsContext(editor, comments)
      : '',
  ]
    .filter(Boolean)
    .join('\n\n')
}

// ---- restricted HTML fragment -> PmNode[] ----

export interface NumIds {
  bullet: string | null
  ordered: string | null
}

/**
 * Preset paragraph formats for <pre> / <blockquote>: combinations of existing
 * Block-model properties, so these blocks stay fully editable and round-trip
 * byte-stable through parse -> generate -> parse (no schema/signature change).
 */
export const CODE_BLOCK_PRESET = {
  font: 'Consolas',
  shadingFill: 'F2F2F2',
  borders: 'tblr',
} as const
export const QUOTE_BLOCK_PRESET = {
  color: '666666',
  indentLeft: 720,
  borders: 'l',
} as const

/** pick an existing numbering id of the right kind so new list items join real docx numbering */
export function findNumId(blocks: Block[], kind: 'bullet' | 'ordered'): string | null {
  for (const block of blocks) {
    if (block.type === 'listItem' && block.list?.kind === kind) return block.list.numId
  }
  return null
}

const INLINE_MARK_TAGS: Record<string, string> = {
  strong: 'bold',
  b: 'bold',
  em: 'italic',
  i: 'italic',
  u: 'underline',
  s: 'strike',
  del: 'strike',
  strike: 'strike',
}

function parseInline(element: Node, marks: PmMark[]): PmNode[] {
  const nodes: PmNode[] = []
  element.childNodes.forEach((child) => {
    if (child.nodeType === Node.TEXT_NODE) {
      const text = (child.textContent ?? '').replace(/\s+/g, ' ')
      if (text)
        nodes.push({ type: 'text', text, ...(marks.length > 0 ? { marks: [...marks] } : {}) })
      return
    }
    if (child.nodeType !== Node.ELEMENT_NODE) return
    const el = child as Element
    const tag = el.tagName.toLowerCase()
    if (tag === 'br') {
      nodes.push({ type: 'hardBreak' })
      return
    }
    // HTML whitespace collapsing eats literal tabs, so a tab character needs a marker;
    // a self-closing <span data-tab /> is an open tag in HTML, so its "children" are the
    // text that follows and still have to be read
    if (el.hasAttribute('data-tab')) {
      nodes.push({ type: 'text', text: '\t', ...(marks.length > 0 ? { marks: [...marks] } : {}) })
      nodes.push(...parseInline(el, marks))
      return
    }
    if (tag === 'a') {
      const href = el.getAttribute('href') ?? ''
      nodes.push(...parseInline(el, [...marks, { type: 'link', attrs: { href, rId: null } }]))
      return
    }
    if (tag === 'img') {
      const ref = IMAGE_REF_RE.exec(el.getAttribute('src') ?? '')
      if (ref)
        nodes.push({
          type: IMAGE_REF_NODE,
          attrs: { block: Number(ref[1]), index: Number(ref[2]) },
        })
      // any other <img> is not restricted HTML: pictures come in through insert_picture
      return
    }
    if (tag === 'formula') {
      const latex = (el.textContent ?? '').trim()
      if (!latex) return
      try {
        nodes.push(inlineEquationNodeJson(latex))
      } catch (e) {
        const reason = e instanceof Error ? e.message : String(e)
        throw new Error(`Cannot parse the LaTeX in <formula> (${reason}): ${latex}`, { cause: e })
      }
      return
    }
    const markType = INLINE_MARK_TAGS[tag]
    if (markType) {
      const next = marks.some((m) => m.type === markType) ? marks : [...marks, { type: markType }]
      nodes.push(...parseInline(el, next))
      return
    }
    // unknown inline tag (span etc.): keep its text content
    nodes.push(...parseInline(el, marks))
  })
  return nodes
}

function blockNode(type: string, attrs: Record<string, unknown>, content: PmNode[]): PmNode {
  const node: PmNode = {
    type,
    attrs: { docxIndex: null, styleId: null, aiChanged: true, ...attrs },
  }
  if (content.length > 0) node.content = content
  return node
}

function parseList(
  el: Element,
  kind: 'bullet' | 'ordered',
  ilvl: number,
  numIds: NumIds,
  out: PmNode[],
): void {
  el.childNodes.forEach((child) => {
    if (child.nodeType !== Node.ELEMENT_NODE) return
    const item = child as Element
    const tag = item.tagName.toLowerCase()
    if (tag === 'ul' || tag === 'ol') {
      parseList(item, tag === 'ol' ? 'ordered' : 'bullet', ilvl + 1, numIds, out)
      return
    }
    if (tag !== 'li') return
    // extract nested lists first so their items follow this one
    const nested: Element[] = []
    item.querySelectorAll(':scope > ul, :scope > ol').forEach((n) => {
      nested.push(n)
      n.remove()
    })
    out.push(
      blockNode(
        'docListItem',
        { kind, numId: numIds[kind], ilvl: Math.min(ilvl, 4) },
        parseInline(item, []),
      ),
    )
    for (const n of nested) {
      parseList(n, n.tagName.toLowerCase() === 'ol' ? 'ordered' : 'bullet', ilvl + 1, numIds, out)
    }
  })
}

/** paragraph texts of one table cell: <br> and nested <p>/<div> split paragraphs */
function cellParas(cell: Element): string[] {
  const paras: string[] = []
  let current = ''
  const push = () => {
    paras.push(current.replace(/\s+/g, ' ').trim())
    current = ''
  }
  const walk = (node: Node) => {
    node.childNodes.forEach((child) => {
      if (child.nodeType === Node.TEXT_NODE) {
        current += child.textContent ?? ''
        return
      }
      if (child.nodeType !== Node.ELEMENT_NODE) return
      const el = child as Element
      const tag = el.tagName.toLowerCase()
      if (tag === 'br') push()
      else if (tag === 'p' || tag === 'div') {
        if (current.trim()) push()
        walk(el)
        push()
      } else walk(el)
    })
  }
  walk(cell)
  if (current.trim()) push()
  const out = paras.filter((p, i) => p !== '' || (i > 0 && i < paras.length - 1))
  return out.length > 0 ? out : ['']
}

/**
 * <table> -> protected table block: display TableModel + generated w:tbl
 * fragment. Cell texts are patched into the fragment at save time via the
 * existing genXml branch of pmDocToSavePlan (patchTableCellTexts), so the
 * model row/col counts must mirror the generated grid.
 */
function parseTable(el: Element): PmNode | null {
  const trs = Array.from(el.querySelectorAll('tr'))
  if (trs.length === 0) return null
  const rawRows = trs.map((tr) => Array.from(tr.children).filter((c) => /^t[hd]$/i.test(c.tagName)))
  const cols = Math.max(...rawRows.map((r) => r.length))
  if (cols === 0) return null
  const headerRow = rawRows[0].some((c) => c.tagName.toLowerCase() === 'th')
  const rows: TableCell[][] = rawRows.map((cells, r) => {
    const style = headerRow && r === 0 ? { bold: true, fill: TABLE_HEADER_FILL } : undefined
    const row = cells.map((cell) => wordTableCell(cellParas(cell), style))
    while (row.length < cols) row.push(wordTableCell([''], style))
    return row
  })
  return tableModelToPmNode(wordTableModel(rows, cols))
}

/** <pre> -> mono/shaded paragraph; newlines preserved as hard breaks */
function parseCodeBlock(el: Element): PmNode | null {
  const text = (el.textContent ?? '').replace(/^\n/, '').replace(/\s+$/, '')
  if (!text) return null
  // Latin slot only: monospace applies to code text, an inherited CJK font stays intact
  const mark: PmMark = { type: 'docTextStyle', attrs: { fontAscii: CODE_BLOCK_PRESET.font } }
  const content: PmNode[] = []
  text.split('\n').forEach((line, i) => {
    if (i > 0) content.push({ type: 'hardBreak' })
    if (line !== '') content.push({ type: 'text', text: line, marks: [mark] })
  })
  return blockNode(
    'docParagraph',
    { shadingFill: CODE_BLOCK_PRESET.shadingFill, borders: CODE_BLOCK_PRESET.borders },
    content,
  )
}

/** <blockquote> -> indented gray paragraph with a left border */
function parseBlockquote(el: Element): PmNode | null {
  const mark: PmMark = { type: 'docTextStyle', attrs: { color: QUOTE_BLOCK_PRESET.color } }
  const inline = parseInline(el, [mark])
  if (inline.length === 0) return null
  return blockNode(
    'docParagraph',
    { indentLeft: QUOTE_BLOCK_PRESET.indentLeft, borders: QUOTE_BLOCK_PRESET.borders },
    inline,
  )
}

/**
 * Parse a restricted HTML fragment returned by the model into top-level PmNodes.
 * Tolerates markdown code fences and plain-text responses.
 */
/** placeholder emitted by the parser for `<img src="doc:B.I">`; resolveImageRefs swaps in the real picture */
const IMAGE_REF_NODE = '__imageRef'

/** the pictures read_blocks showed for this block, in the same order: no rules, no pending deletions, no withheld pictures */
function inlineImagesOf(block: ProseMirrorNode): ProseMirrorNode[] {
  const out: ProseMirrorNode[] = []
  block.descendants((n) => {
    if (
      n.type.name === 'docInlineImage' &&
      !n.attrs.rule &&
      !n.marks.some((m) => m.type.name === 'del' || m.type.name === REDACT_MARK)
    )
      out.push(n)
    return true
  })
  return out
}

/**
 * Swap `<img src="doc:B.I">` placeholders for the pictures they name in the
 * current document (before the edit lands). Unknown refs are dropped.
 * Returns the blocks that were referenced, so replace_blocks can tell which
 * pictures of the replaced range survive.
 */
export function resolveImageRefs(
  editor: Editor,
  nodes: PmNode[],
): { nodes: PmNode[]; kept: Array<{ block: number; index: number }>; unresolved: number } {
  const kept: Array<{ block: number; index: number }> = []
  let unresolved = 0
  const doc = editor.state.doc
  const visit = (list: PmNode[]): PmNode[] =>
    list.flatMap((n) => {
      if (n.type === IMAGE_REF_NODE) {
        const block = Number(n.attrs?.block)
        const index = Number(n.attrs?.index)
        const picture =
          block >= 0 && block < doc.childCount ? inlineImagesOf(doc.child(block))[index] : undefined
        if (!picture) {
          unresolved++
          return []
        }
        kept.push({ block, index })
        return [picture.toJSON() as PmNode]
      }
      return n.content ? [{ ...n, content: visit(n.content) }] : [n]
    })
  return { nodes: visit(nodes), kept, unresolved }
}

/** pictures (non-rule inline images) inside top-level blocks [start, end] */
export function countInlineImages(editor: Editor, start: number, end: number): number {
  let n = 0
  for (let i = start; i <= end && i < editor.state.doc.childCount; i++) {
    const block = editor.state.doc.child(i)
    if (!isTrackedDeleted(block)) n += inlineImagesOf(block).length
  }
  return n
}

const CONTAINER_TAGS = new Set(['div', 'section', 'article', 'main', 'header', 'footer', 'aside'])
const BLOCK_CHILD =
  ':is(div, section, article, main, header, footer, aside, p, h1, h2, h3, h4, h5, h6, ul, ol, table, pre, blockquote)'

export function parseHtmlFragment(raw: string, numIds: NumIds): PmNode[] {
  let text = raw.trim()
  const fence = /```(?:html)?\s*([\s\S]*?)```/.exec(text)
  if (fence) text = fence[1].trim()
  if (!text) return []

  // plain text response (no tags): one paragraph per blank-line-separated chunk
  if (!/<[a-z][\s\S]*>/i.test(text)) {
    return text
      .split(/\n{2,}/)
      .map((para) =>
        blockNode('docParagraph', {}, [{ type: 'text', text: para.replace(/\s+/g, ' ').trim() }]),
      )
      .filter((n) => n.content?.[0]?.text)
  }

  const parsed = new DOMParser().parseFromString(text, 'text/html')
  const out: PmNode[] = []
  const pushFormula = (el: Element) => {
    const latex = (el.textContent ?? '').trim()
    if (!latex) return
    try {
      out.push(equationBlockJson(latex))
    } catch (e) {
      const reason = e instanceof Error ? e.message : String(e)
      throw new Error(`Cannot parse the LaTeX in <formula> (${reason}): ${latex}`, { cause: e })
    }
  }
  const visit = (child: Node): void => {
    if (child.nodeType === Node.TEXT_NODE) {
      const t = (child.textContent ?? '').trim()
      if (t) out.push(blockNode('docParagraph', {}, [{ type: 'text', text: t }]))
      return
    }
    if (child.nodeType !== Node.ELEMENT_NODE) return
    const el = child as Element
    const tag = el.tagName.toLowerCase()
    const headingMatch = /^h([1-6])$/.exec(tag)
    if (headingMatch) {
      out.push(blockNode('docHeading', { level: Number(headingMatch[1]) }, parseInline(el, [])))
    } else if (tag === 'ul' || tag === 'ol') {
      parseList(el, tag === 'ol' ? 'ordered' : 'bullet', 0, numIds, out)
    } else if (tag === 'table') {
      const node = parseTable(el)
      if (node) out.push(node)
    } else if (tag === 'pre') {
      const node = parseCodeBlock(el)
      if (node) out.push(node)
    } else if (tag === 'blockquote') {
      const node = parseBlockquote(el)
      if (node) out.push(node)
    } else if (tag === 'formula') {
      pushFormula(el)
    } else if (CONTAINER_TAGS.has(tag) && el.querySelector(':scope > ' + BLOCK_CHILD)) {
      // a wrapper around blocks is layout markup: keep its blocks, not one merged paragraph
      let run: Node[] = []
      const flushRun = () => {
        const holder = parsed.createElement('p')
        holder.append(...run.map((n) => n.cloneNode(true)))
        run = []
        const inline = parseInline(holder, [])
        if (inline.some((n) => n.type !== 'text' || n.text?.trim()))
          out.push(blockNode('docParagraph', {}, inline))
      }
      el.childNodes.forEach((node) => {
        const block =
          node.nodeType === Node.ELEMENT_NODE &&
          ((node as Element).matches(BLOCK_CHILD) ||
            (node as Element).tagName.toLowerCase() === 'formula')
        if (!block) return void run.push(node)
        flushRun()
        visit(node)
      })
      flushRun()
    } else if (tag === 'p' || tag === 'div') {
      const inline = parseInline(el, [])
      if (inline.length > 0) out.push(blockNode('docParagraph', {}, inline))
    } else {
      // unknown block-ish tag: salvage the text
      const t = (el.textContent ?? '').trim()
      if (t) out.push(blockNode('docParagraph', {}, [{ type: 'text', text: t }]))
    }
  }
  parsed.body.childNodes.forEach(visit)
  return out
}

const BLOCK_TAG = /<\/?(h[1-6]|p|div|ul|ol|li|table|thead|tbody|tr|th|td|pre|blockquote)\b/gi

/**
 * Parse the replacement for a selected span: plain text or inline HTML, or a
 * single <p>…</p>. Any other block structure is refused — the selection lives
 * inside one text block, so a multi-block answer belongs to replace_blocks.
 */
export function parseInlineFragment(raw: string): PmNode[] {
  let text = raw.trim()
  const fence = /```(?:html)?\s*([\s\S]*?)```/.exec(text)
  if (fence) text = fence[1].trim()
  const single = /^<p(?:\s[^>]*)?>([\s\S]*)<\/p>$/i.exec(text)
  if (single) text = single[1]
  if (BLOCK_TAG.test(text)) {
    BLOCK_TAG.lastIndex = 0
    throw new Error(
      'replace_selection takes inline content for the selected span only; block tags (p/h*/ul/table…) mean a rewrite of whole blocks — use replace_blocks',
    )
  }
  const parsed = new DOMParser().parseFromString(`<p>${text}</p>`, 'text/html')
  const p = parsed.body.firstElementChild
  return p ? parseInline(p, []) : []
}

// ---- applying parsed fragments ----

/** record the AI's content change as tracked revisions under this author */
export interface AiTrack {
  author: string
}

function revisionDate(): string {
  return new Date().toISOString().replace(/\.\d{3}Z$/, 'Z')
}

/** blocks whose content ins/del marks can fully represent (tracked replace) */
const TRACKABLE_TYPES = new Set(['docParagraph', 'docHeading', 'docListItem'])

// ---- formatting inheritance for rewrites ----

/**
 * Give the replacement blocks the formatting of the blocks they replace.
 * New block i takes the next not-yet-used old block of the same role (scanning
 * forward), else the nearest earlier one (an expansion of one paragraph into
 * three gives all three the paragraph's formatting). A new table takes the
 * next old table in the range (see inheritTableFormatting). Blocks with no
 * same-role counterpart (a heading the model introduced, protected content)
 * are left as parsed. Tracked-deleted old blocks are not current content and
 * never serve as templates.
 *
 * `anchors`: also hand each template's docxIndex to the first new block it
 * formats (the rewrite saves as an in-place edit of that paragraph/table).
 * Every anchor is lent at most once and in document order, so docxIndex stays
 * unique — the TrackChanges recorder and the save plan key blocks by it.
 * Callers that keep the old blocks in the document (tracked rewrites) must
 * pass false.
 */
export function inheritBlockFormatting(
  editor: Editor,
  startIndex: number,
  endIndex: number,
  nodes: PmNode[],
  anchors: boolean,
): PmNode[] {
  const doc = editor.state.doc
  const templates: Array<{ node: ProseMirrorNode; at: number }> = []
  const tables: Array<{ node: ProseMirrorNode; at: number }> = []
  for (let i = startIndex; i <= Math.min(endIndex, doc.childCount - 1); i++) {
    const node = doc.child(i)
    if (isTrackedDeleted(node)) continue
    if (TRACKABLE_TYPES.has(node.type.name)) templates.push({ node, at: i })
    else if (node.type.name === 'docTable') tables.push({ node, at: i })
  }
  if (templates.length === 0 && tables.length === 0) return nodes
  let cursor = 0
  let tableCursor = 0
  // document index of the last block whose docxIndex was lent
  let lastAnchored = -1
  const used = new Set<number>()
  return nodes.map((next) => {
    if (next.type === 'docTable') {
      const table = tables[tableCursor]
      if (!table) return next
      tableCursor++
      const anchor = anchors && table.at > lastAnchored
      if (anchor) lastAnchored = table.at
      return inheritTableFormatting(table.node, next, { anchor })
    }
    if (!TRACKABLE_TYPES.has(next.type)) return next
    let j = templates.findIndex((t, k) => k >= cursor && sameBlockRole(t.node, next))
    if (j !== -1) cursor = j + 1
    else {
      for (let k = Math.min(cursor, templates.length) - 1; k >= 0; k--) {
        if (sameBlockRole(templates[k].node, next)) {
          j = k
          break
        }
      }
    }
    if (j === -1) return next
    const first = !used.has(j)
    used.add(j)
    // anchors additionally keep document order: a template reused out of
    // order lends its formatting but not its docxIndex
    const anchor = anchors && templates[j].at > lastAnchored
    if (anchor) lastAnchored = templates[j].at
    return inheritFrom(templates[j].node, next, { anchor, first })
  })
}

/**
 * Replace the top-level block range with the parsed nodes (marked aiChanged).
 * The new blocks inherit the replaced blocks' formatting (see
 * inheritBlockFormatting). With `track`, and when both sides are plain text
 * blocks, this becomes a tracked rewrite instead: the old blocks stay struck
 * through (del) and the new blocks follow with ins marks — accept/reject via Review.
 */
export function replaceBlockRange(
  editor: Editor,
  startIndex: number,
  endIndex: number,
  parsed: PmNode[],
  track?: AiTrack,
): boolean {
  if (parsed.length === 0) return false
  // a tracked rewrite keeps the old blocks (struck through) next to the new
  // ones, so the anchors stay with the old blocks until the user accepts
  const nodes = inheritBlockFormatting(editor, startIndex, endIndex, parsed, !track)
  const { from, to } = blockRangePositions(editor, startIndex, endIndex)
  const pmNodes = nodes.map((n) => editor.schema.nodeFromJSON(n))

  let oldTrackable = true
  editor.state.doc.nodesBetween(from, to, (node, _pos, parent) => {
    if (parent === editor.state.doc && !TRACKABLE_TYPES.has(node.type.name)) oldTrackable = false
    return false
  })
  const newTrackable = nodes.every((n) => TRACKABLE_TYPES.has(n.type))
  if (track && oldTrackable && newTrackable) {
    const { ins, del } = editor.schema.marks
    const date = revisionDate()
    // revision marks are the change indicator; no yellow aiChanged on top
    const tracked = nodes.map((n) =>
      editor.schema.nodeFromJSON({ ...n, attrs: { ...n.attrs, aiChanged: false } }),
    )
    const inserted = tracked.reduce((size, n) => size + n.nodeSize, 0)
    const tr = editor.state.tr
    tr.setMeta(TRACK_IGNORE, true)
    if (editor.state.doc.textBetween(from, to, '\n').trim() === '') {
      // nothing to strike through (blank paragraphs): replace outright
      tr.replaceWith(from, to, tracked)
      tr.addMark(from, from + inserted, ins.create({ author: track.author, date }))
    } else {
      tr.insert(to, tracked)
      tr.addMark(to, to + inserted, ins.create({ author: track.author, date }))
      tr.addMark(from, to, del.create({ author: track.author, date }))
    }
    editor.view.dispatch(tr)
    return true
  }
  if (track) {
    const date = revisionDate()
    const oldNodes: ProseMirrorNode[] = []
    editor.state.doc.nodesBetween(from, to, (node, _pos, parent) => {
      if (parent === editor.state.doc) {
        oldNodes.push(
          node.type.create(
            {
              ...node.attrs,
              aiChanged: false,
              blockRevision: { kind: 'del', author: track.author, date },
            },
            node.content,
            node.marks,
          ),
        )
      }
      return false
    })
    const inserted = pmNodes.map((node) =>
      node.type.create(
        {
          ...node.attrs,
          aiChanged: false,
          blockRevision: { kind: 'ins', author: track.author, date },
        },
        node.content,
        node.marks,
      ),
    )
    const tr = editor.state.tr.replaceWith(from, to, [...oldNodes, ...inserted])
    tr.setMeta(TRACK_IGNORE, true)
    editor.view.dispatch(tr)
    return true
  }
  editor.view.dispatch(
    editor.state.tr.replaceWith(from, to, pmNodes).setMeta(TRACK_AUTHOR, aiRevisionAuthor()),
  )
  return true
}

/**
 * Replace an inline range inside one text block with the given inline nodes
 * (the replace_selection tool). The new text becomes the selection so a
 * follow-up scope:'selection' command targets it. With `track`, the old text
 * stays struck through (del) and the new text follows with ins marks.
 */
export function replaceInlineRange(
  editor: Editor,
  from: number,
  to: number,
  nodes: ProseMirrorNode[],
  track?: AiTrack,
): void {
  const tr = editor.state.tr
  const blockPos = tr.doc.resolve(from).before(1)
  const inserted = nodes.reduce((size, n) => size + n.nodeSize, 0)
  if (track) {
    const date = revisionDate()
    const { ins, del } = editor.schema.marks
    tr.insert(to, nodes)
    if (inserted > 0) tr.addMark(to, to + inserted, ins.create({ author: track.author, date }))
    tr.addMark(from, to, del.create({ author: track.author, date }))
    tr.setSelection(TextSelection.create(tr.doc, to, to + inserted))
    tr.setMeta(TRACK_IGNORE, true)
  } else {
    tr.replaceWith(from, to, nodes)
    tr.setSelection(TextSelection.create(tr.doc, from, from + inserted))
    const block = tr.doc.nodeAt(blockPos)
    if (block) tr.setNodeMarkup(blockPos, undefined, { ...block.attrs, aiChanged: true })
    tr.setMeta(TRACK_AUTHOR, aiRevisionAuthor())
  }
  editor.view.dispatch(tr)
}

/** insert the parsed nodes after the given top-level block index */
export function insertBlocksAfter(
  editor: Editor,
  index: number,
  nodes: PmNode[],
  track?: AiTrack,
): boolean {
  if (nodes.length === 0) return false
  const { to } = blockRangePositions(editor, index, index)
  const pmNodes = nodes.map((n) =>
    editor.schema.nodeFromJSON(track ? { ...n, attrs: { ...n.attrs, aiChanged: false } } : n),
  )
  const tr = editor.state.tr.insert(to, pmNodes)
  if (track) {
    const date = revisionDate()
    let offset = to
    for (const node of pmNodes) {
      if (TRACKABLE_TYPES.has(node.type.name)) {
        tr.addMark(
          offset,
          offset + node.nodeSize,
          editor.schema.marks.ins.create({ author: track.author, date }),
        )
      } else {
        tr.setNodeMarkup(offset, undefined, {
          ...node.attrs,
          blockRevision: { kind: 'ins', author: track.author, date },
        })
      }
      offset += node.nodeSize
    }
    tr.setMeta(TRACK_IGNORE, true)
  } else tr.setMeta(TRACK_AUTHOR, aiRevisionAuthor())
  editor.view.dispatch(tr)
  return true
}
