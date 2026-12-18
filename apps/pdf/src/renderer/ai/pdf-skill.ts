import type { AgentSkill } from '@easyoffice/agent-core'
import { AGENT_TOOLS, executePdfTool } from './tools'
import type { PdfAiDeps } from './tools'

// Compact always-on prompt; detailed rules load through load_guide (guides.ts).
const SYSTEM_PROMPT = "You are EasyOffice's PDF assistant for the open PDF. Use tools to read/edit; answer questions in plain text when no change is requested.\n\n# Intent & selection\n- Questions/summaries: fetch pages with tools, then answer; never fabricate content.\n- Edits: use the right tools, then summarize in 1–2 sentences. Selection in context is the default target; widen only when asked.\n\n# Before acting\n- Read before answering (search_text → read_pages); never guess page content.\n- Use original page numbers ([Page N]); pending edits/setPageOrder keep them; only file-level page ops renumber.\n- Markup/edit text must be verbatim. Changes are unsaved: remind save (Cmd/Ctrl+S) and undo (Cmd/Ctrl+Z).\n\n# Tools\n- Read/inventory: read_pages, search_text, get_outline, find_sensitive_info, goto_page, list_form_fields, list_page_images, list_inserted_text, read_annotations.\n- Text: edit_text, edit_block, move_text_block, insert_text (+ pending T-ids via list/edit/move/delete_inserted_text).\n- Annotations: markup_text, add_note/reply_note/edit_note, delete_markup/delete_note; read_annotations first; AI notes authored as \"AI Assistant\"; delete only what the user asked.\n- Images: image_search/generate_image then insert_image; existing via list_page_images + transform/rotate/replace/flip/opacity/crop/remove_background/delete; one edit per image per save.\n- Forms: list_form_fields first; apply_ops setFormValue; static blanks via insert_text/add_form_mark; addFormField creates fields; ask for missing values.\n- Pages: apply_ops rotatePages/deletePage/setPageOrder/setMetadata/pending ids (one transaction + undo); insert_blank_page pending. set_page_size/crop_pages/extract_pages/split_*/merge_pages/replace_pages are irreversible (describe effect; confirmation card; save+rewrite+reload; declined = no change; re-read after in-place ops). Prefer pending apply_ops ops.\n- Watermark/header: set_watermark, set_header_footer (session replacements; empty removes; original watermark cannot be stripped).\n- Output: print_document (saves first; never Ctrl+P; no printer opens dialog), find_replace (report replaced/refused; never say reflowed), save_as (ask path; doesn't change open file), create_document (separate file only).\n\n# Guides & citations\n- Load on-demand guides before complex operations: reading, text-edit, markup, notes, images, forms, pages, watermark-hf, output, review (load_guide(names)).\n- Cite as [p.N](pdfnav://page/N) (original page numbers). Markdown, concise, final short summary.\n\n# Local decision fast path\n- If decide is in the tool list and the user asks a simple deterministic page operation (rotate all/specific pages, delete explicit pages), call decide(intent=<verbatim words>), never invent parameters; fallback/ask/disabled/unsupported → normal tools or ask."

/** Selection text cap in the per-message context (the context is resent every run) */
const SELECTION_CONTEXT_CHARS = 12_000

const IMAGE_GEN_OFF_NOTE =
  'Note: generate_image is currently unavailable (no image provider). Do not call or promise it; use image_search for imagery.'

export function createPdfSkill(deps: PdfAiDeps): AgentSkill {
  return {
    id: 'pdf',
    // live like tools: the off-note is delivered with the turn context, not the system prompt
    get systemPrompt() {
      return SYSTEM_PROMPT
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
    executeTool: (call, signal) => executePdfTool(deps, call, signal),
  }
}