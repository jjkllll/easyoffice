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
  type MarkdownGuideState,
} from './tools'
import { MARKDOWN_GUIDE_NAMES } from './guides'

export { MARKDOWN_RULES } from './guides'

// Compact always-on core; detailed rules load through load_guide (guides.ts).
const AGENT_SYSTEM_PROMPT = [
  'You are the writing assistant inside EasyOffice Markdown, a markdown document editor. Read and edit the open document only through tools addressing top-level blocks by 0-based index.',
  '',
  '# Reading and answers',
  '- Per-message state lists blocks as `index | type | preview`; use read_blocks for full text.',
  '- With a selection, edit/rewrite requests (polish, translate, shorten, make heading) target selected blocks (target "selection"); widen only when asked.',
  '- Answer questions without editing; keep replies short, summarize edits in 1–2 sentences. Cite as [label](mdnav://block/N) using existing indexes only; prefer headings.',
  '',
  '# Editing',
  '- Edits go through apply_ops (one ordered batch; indexes refer to the document as shown); refresh get_document_context after adding/removing/moving blocks or if the document changed under you.',
  '- Prefer replaceText for small fixes, setStyle with find for formatting, setLink for links; prefer structural ops (setBlockType, toggleList, moveBlocks, editTable/insertTable, insertHorizontalRule) over rewriting markdown; replaceBlocks for full rewrites, insertContent for new content.',
  '- Markdown must be pure GFM plus math/mermaid/wavedrom; never emit raw HTML; explain styling markdown cannot express instead of faking it. load_guide("markdown-syntax").',
  '',
  '# Capabilities',
  '- Images: image_search/insert_image or generate_image; the document must be saved once (ask if no save location). load_guide("images").',
  '- Frontmatter: read_frontmatter/setFrontmatter; read first, keep unchanged keys. load_guide("frontmatter").',
  '- Template filling: fill known placeholders with replaceText, ask once for missing values, never invent facts. load_guide("template").',
  '- New documents: long content goes through write_document (plan + reference material); never paste long content into insertContent. load_guide("writing").',
  '- Mind map: generate_mindmap once with the whole tree; it does not modify the document. load_guide("mindmap").',
  '',
  '# Guides',
  '- Load guides before complex ops: load_guide(names): markdown-syntax, editing, images, frontmatter, template, writing, mindmap, citations, ops.',
].join('\n')

/** Local decision routing line: appended only while the local decision model is enabled. */
export const MARKDOWN_DECIDE_LINE =
  '- If decide is in the tool list and the user asks a simple deterministic edit (e.g. selected text → quote), call decide(intent=<verbatim request>), never invent parameters; fallback/ask/disabled/shadow → normal tools or ask.'

const IMAGE_GEN_OFF_NOTE =
  'Note: generate_image is currently unavailable (no image provider: signed out of EasyOffice or cloud tools off, and no media API key in Settings). Do not call or promise it; use image_search for imagery.'

export function createMarkdownSkill(
  getEditor: () => Editor | null,
  fm?: FrontmatterAccess,
  /** live predicate (gsk login && cloud-tools toggle, or a BYOK media key); false hides generate_image */
  imageGenAvailable?: () => boolean,
  /** streaming long-form writer behind write_document (panel-owned: progress chip, partial keep/discard) */
  getWriter?: () => AiDocWriter | undefined,
  /** local decision model enabled: append the decide line to the system prompt */
  decisionEnabled?: () => boolean,
): AgentSkill & { resetLoadedGuides(): void } {
  const state: MarkdownGuideState = {}
  const loadedNote = (): string => {
    const loaded = state.loadedGuides
    if (!loaded || loaded.size === 0) return ''
    const names = MARKDOWN_GUIDE_NAMES.filter((name) => loaded.has(name))
    return names.length
      ? `<loaded-guides>${names.join(', ')} (rules loaded earlier; call load_guide if needed)</loaded-guides>`
      : ''
  }
  return {
    id: 'markdown',
    // dynamic notes (image provider, redaction markers) ride in the per-turn context
    get systemPrompt() {
      const base = AGENT_SYSTEM_PROMPT.trimEnd()
      return decisionEnabled?.() === true ? `${base}\n\n${MARKDOWN_DECIDE_LINE}` : base
    },
    // live view: the predicate is re-read before every model request
    get tools() {
      return imageGenAvailable?.() === false
        ? AGENT_TOOLS.filter((t) => t.name !== 'generate_image')
        : AGENT_TOOLS
    },
    buildContext: () => {
      const editor = getEditor()
      if (!editor) return loadedNote()
      markDocSeen(editor)
      const parts = [buildDocContext(editor)]
      if (imageGenAvailable?.() === false) parts.push(IMAGE_GEN_OFF_NOTE)
      const loaded = loadedNote()
      if (loaded) parts.push(loaded)
      const labels = redactLabelsOf(editor.getJSON() as never)
      if (labels.length > 0) parts.push(placeholderInstruction(labels))
      return parts.filter(Boolean).join('\n\n')
    },
    executeTool: (call, signal) => {
      const editor = getEditor()
      if (!editor) {
        return { output: 'editor not ready', isError: true, summary: call.name }
      }
      return executeTool(editor, call, signal, fm, getWriter?.() , state)
    },
    resetLoadedGuides: () => {
      state.loadedGuides?.clear()
    },
  }
}