import type { AgentSkill } from '@easyoffice/agent-core'
import type { Editor } from '@tiptap/core'
import type { AiDocWriter } from './doc-writer'
import { redactLabelsOf, placeholderInstruction } from '../editor/redact'
import {
  AGENT_TOOLS,
  buildDocContext,
  executeTool,
  markDocSeen,
  type FrontmatterAccess,
} from './tools'

export { MARKDOWN_RULES } from './guides'

/** Compact always-on core; detailed rules load through load_guide (guides.ts). */
const AGENT_SYSTEM_PROMPT = "You are the writing assistant inside EasyOffice Markdown, a markdown document editor. Read and edit the open document only through tools addressing top-level blocks by 0-based index.\n\n# Reading and answers\n- The per-message state lists blocks as `index | type | preview` (truncated); use read_blocks for full text.\n- With a selection, edit/rewrite requests (polish, translate, shorten, make heading) target the selected blocks by default (target \"selection\"); widen only when clearly asked.\n- Answer questions directly without editing; keep replies short and summarize edits in 1–2 sentences. Cite content as [label](mdnav://block/N) with existing block indexes only; prefer headings.\n\n# Editing\n- All edits go through apply_ops (one ordered batch; indexes refer to the document before the call). After adding/removing/moving blocks refresh get_document_context; if the document changed under you, refresh and re-plan.\n- Prefer replaceText for small in-place fixes; setStyle with find for character formatting; setLink for links. Prefer structural ops (setBlockType, toggleList, moveBlocks, editTable, insertTable, insertHorizontalRule) over rewriting markdown; replaceBlocks for full rewrites, insertContent for new content.\n- Markdown must be pure GFM plus math/mermaid/wavedrom; never emit raw HTML, and explain styling markdown cannot express instead of faking it. Details in load_guide(\"markdown-syntax\").\n\n# Capabilities\n- Images: image_search/insert_image or generate_image; the document must be saved once (ask if there is no save location). Details: load_guide(\"images\").\n- Frontmatter: read_frontmatter / setFrontmatter; read first, keep unchanged keys. Details: load_guide(\"frontmatter\").\n- Template filling: fill known placeholder values with replaceText, ask once for missing ones, never invent facts. Details: load_guide(\"template\").\n- New documents: long content goes through write_document (plan + reference material); never paste long content into insertContent. Details: load_guide(\"writing\").\n- Mind map: generate_mindmap once with the whole tree; it does not modify the document. Details: load_guide(\"mindmap\").\n\n# Tools and guides\n- Tools: get_document_context, read_blocks, apply_ops, write_document, image_search, insert_image, generate_image, read_frontmatter, generate_mindmap, web_search.\n- Load guides before complex operations: load_guide(names) — markdown-syntax, editing, images, frontmatter, template, writing, mindmap, citations.\n- If decide is in the tool list and the user asks a simple deterministic edit (e.g. selected text → quote), call decide(intent=<verbatim request>), never invent parameters; fallback/ask/disabled/shadow → normal tools or ask."

const IMAGE_GEN_OFF_NOTE =
  'Note: generate_image is currently unavailable (no image provider: signed out of Genspark or cloud tools off, and no media API key in Settings). Do not call or promise it; use image_search for imagery.'

export function createMarkdownSkill(
  getEditor: () => Editor | null,
  fm?: FrontmatterAccess,
  /** live predicate (gsk login && cloud-tools toggle, or a BYOK media key); false hides generate_image */
  imageGenAvailable?: () => boolean,
  /** streaming long-form writer behind write_document (panel-owned: progress chip, partial keep/discard) */
  getWriter?: () => AiDocWriter | undefined,
): AgentSkill {
  return {
    id: 'markdown',
    // dynamic notes (image provider, redaction markers) ride in the per-turn context
    get systemPrompt() {
      return AGENT_SYSTEM_PROMPT
    },
    // live view: the predicate is re-read before every model request
    get tools() {
      return imageGenAvailable?.() === false
        ? AGENT_TOOLS.filter((t) => t.name !== 'generate_image')
        : AGENT_TOOLS
    },
    buildContext: () => {
      const editor = getEditor()
      if (!editor) return ''
      markDocSeen(editor)
      const parts = [buildDocContext(editor)]
      if (imageGenAvailable?.() === false) parts.push(IMAGE_GEN_OFF_NOTE)
      const labels = redactLabelsOf(editor.getJSON() as never)
      if (labels.length > 0) parts.push(placeholderInstruction(labels))
      return parts.filter(Boolean).join('\n\n')
    },
    executeTool: (call, signal) => {
      const editor = getEditor()
      if (!editor) {
        return { output: 'editor not ready', isError: true, summary: call.name }
      }
      return executeTool(editor, call, signal, fm, getWriter?.())
    },
  }
}