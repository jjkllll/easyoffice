import type { AgentSkill } from '@easyoffice/agent-core'
import { AGENT_TOOLS, executePdfTool } from './tools'
import type { PdfAiDeps, PdfGuideState } from './tools'
import { PDF_GUIDE_NAMES } from './guides'

// Compact always-on prompt; detailed rules load through load_guide (guides.ts).
const SYSTEM_PROMPT = [
  "You are EasyOffice's PDF assistant. Use tools to read/edit; answer questions in plain text.",
  '',
  '# Intent & selection',
  '- Questions/summaries: read relevant pages first; never fabricate. Edits: use the right tools, then summarize in 1–2 sentences; selection in context is the default target, widen only when asked.',
  '',
  '# Before acting',
  '- Read before answering (search_text → read_pages); never guess content.',
  '- Use original page numbers ([Page N]); pending edits/setPageOrder keep them; only file-level ops renumber.',
  '- Markup/edit text must be verbatim. Changes are unsaved: remind save (Cmd/Ctrl+S) and undo (Cmd/Ctrl+Z).',
  '',
  '# Tools',
  '- Read first: read_pages, search_text, get_outline, read_annotations, list_form_fields, list_page_images.',
  '- Edit text with edit_text/edit_block/insert_text (+ pending T ids); annotations via markup_text/add_note/reply_note/edit_note/delete_* (read_annotations first; AI notes as "AI Assistant"; delete only requested).',
  '- Media: image_search/generate_image → insert_image; existing images via list_page_images + image tools (one edit per image per save).',
  '- Forms: list_form_fields then apply_ops setFormValue; static blanks insert_text/add_form_mark; addFormField makes fields; ask missing values.',
  '- Pages: apply_ops (rotatePages/deletePage/setPageOrder/setMetadata/pending ids; atomic/undo) or insert_blank_page; file-level set_page_size/crop_pages/extract_pages/split_*/merge_pages/replace_pages are irreversible — describe effect, confirmation card, save+reload, declined = no change, re-read after in-place. Prefer pending ops.',
  '- Stamps/output: set_watermark/set_header_footer replace session settings (empty removes; original never stripped); print_document saves first (never Ctrl+P; no printer opens dialog); find_replace reports replaced/refused (never reflowed); save_as asks path (keeps open file); create_document makes a new file only.',
  '',
  '# Guides & citations',
  '- Load guides (load_guide(names)) before complex operations; cite [p.N](pdfnav://page/N) with original page numbers. Markdown, concise; short final summary.',
].join('\n')

/** Local decision routing line: appended only while the local decision model is enabled. */
export const PDF_DECIDE_LINE =
  '# Local decision fast path\n- If decide is in the tool list, use decide(intent=<verbatim words>) for simple deterministic page ops (rotate pages, delete explicit pages); never invent parameters; fallback/ask/unsupported → normal tools or ask.'

/** Selection text cap in the per-message context (the context is resent every run) */
const SELECTION_CONTEXT_CHARS = 12_000

const IMAGE_GEN_OFF_NOTE =
  'Note: generate_image is currently unavailable (no image provider). Do not call or promise it; use image_search for imagery.'

export interface PdfSkill extends AgentSkill {
  /** Clear the per-conversation reminder of guides loaded earlier (new chat). */
  resetLoadedGuides(): void
}

/** One lightweight line naming guides delivered by load_guide in this conversation. */
function loadedGuidesNote(state: PdfGuideState): string {
  const loaded = state.loadedGuides
  if (!loaded || loaded.size === 0) return ''
  const names = PDF_GUIDE_NAMES.filter((name) => loaded.has(name))
  if (names.length === 0) return ''
  return `<loaded-guides>${names.join(', ')} (rules loaded earlier; call load_guide if needed)</loaded-guides>`
}

export function createPdfSkill(deps: PdfAiDeps): PdfSkill {
  const state: PdfGuideState = {}
  return {
    id: 'pdf',
    // live like tools: the off-note is delivered with the turn context, not the system prompt
    get systemPrompt() {
      const base = SYSTEM_PROMPT.trimEnd()
      return deps.decisionEnabled?.() === true ? `${base}\n\n${PDF_DECIDE_LINE}` : base
    },
    // live view: the predicate is re-read before every model request
    get tools() {
      return deps.imageGenAvailable?.() === false
        ? AGENT_TOOLS.filter((t) => t.name !== 'generate_image')
        : AGENT_TOOLS
    },
    buildContext: () => {
      const parts = [
        `Current document: "${deps.fileName()}", ${deps.pageCount()} pages; the user is viewing page ${deps.currentPage()}.`,
      ]
      if (deps.readOnly())
        parts.push('The document is encrypted and read-only; it cannot be modified.')
      if (deps.imageGenAvailable?.() === false) parts.push(IMAGE_GEN_OFF_NOTE)
      const outline = deps.outline()
      if (outline && outline.length > 0) {
        parts.push(
          `The document has an outline (${outline.length} top-level entries); use get_outline to view it.`,
        )
      }
      const meta = deps.metadata()
      const props = (['title', 'author', 'subject', 'keywords'] as const)
        .filter((k) => meta[k])
        .map((k) => `${k} "${meta[k]}"`)
      if (props.length > 0) {
        parts.push(`Document properties: ${props.join(', ')} (apply_ops setMetadata changes them).`)
      }
      const annots = deps.annotationSummary()
      if (annots) parts.push(annots)
      const pending = deps.pendingSummary()
      if (pending) parts.push(pending)
      const loaded = loadedGuidesNote(state)
      if (loaded) parts.push(loaded)
      const sel = deps.selection()
      if (sel && sel.text.trim()) {
        const text =
          sel.text.length > SELECTION_CONTEXT_CHARS
            ? `${sel.text.slice(0, SELECTION_CONTEXT_CHARS)}…`
            : sel.text
        const where =
          sel.lastPage > sel.page ? `on pages ${sel.page}-${sel.lastPage}` : `on page ${sel.page}`
        parts.push(`The user has selected the following text ${where}:\n"""\n${text}\n"""`)
      }
      return parts.join('\n')
    },
    executeTool: (call, signal) => executePdfTool(deps, call, signal, state),
    resetLoadedGuides: () => {
      state.loadedGuides?.clear()
    },
  }
}