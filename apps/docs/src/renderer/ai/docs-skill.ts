import { placeholderInstruction } from './redact'
import { redactLabelsOf } from './redact-view'
import type { Editor } from '@tiptap/core'
import type { AgentSkill } from '@easyoffice/agent-core'
import { ATTACHMENT_IMAGE_EXTS, type AttachmentMeta } from '../../shared/ipc'
import {
  LOAD_GUIDE_TOOL,
  ALL_PACKS,
  guideFor,
  loadPack,
  packsFor,
  pendingCapabilityGuides,
  toolsFor,
  type PromptPack,
} from './prompt-packs'
import {
  AGENT_SYSTEM_PROMPT,
  buildDocContext,
  getSelectionScope,
  type AiTrack,
  type NumIds,
} from './protocol'
import type { AiDocWriter } from './doc-writer'
import type { PrintJobRequest, PrintOutcome } from '../print-job'
import type { AiPageSetupAccess } from './page-setup'
import {
  AGENT_TOOLS,
  executeTool,
  markDocSeen,
  type AiCommentsAccess,
  type AiHeaderFooterAccess,
  type FrozenSelection,
  type AiDocExtras,
} from './tools'
import type { AiNotesAccess } from './note-ops'

const IMAGE_GEN_OFF_NOTE =
  '\n\nNote: generate_image is currently unavailable (no image provider: signed out of Genspark or cloud tools off, and no media API key in Settings). Do not call or promise it; use image_search for imagery.'

const MEDIA_ANALYSIS_OFF_NOTE =
  '\n\nNote: analyze_media is currently unavailable (no media provider: signed out of Genspark or cloud tools off, and no media API key in Settings). You cannot see what a picture inside the document shows — tell the user that instead of guessing at its content.'

/**
 * The docx capability as an AgentSkill: document skeleton context, the five
 * document tools, and the local executor. Future apps register their own
 * skills (Excel / PPT) against the same agent loop.
 */
export function createDocsSkill(
  getEditor: () => Editor,
  getNumIds: () => NumIds,
  getTrack?: () => AiTrack | undefined,
  getComments?: () => AiCommentsAccess | undefined,
  getHf?: () => AiHeaderFooterAccess | undefined,
  /** live predicate (gsk login && cloud-tools toggle, or a BYOK media key); false hides generate_image */
  imageGenAvailable?: () => boolean,
  /** streaming long-form writer behind write_document (panel-owned: progress chip, partial keep/discard) */
  getWriter?: () => AiDocWriter | undefined,
  getPageSetup?: () => AiPageSetupAccess | undefined,
  /** styles.xml catalog + page watermark stores (define_style / applyStyle / set_watermark) */
  getExtras?: () => AiDocExtras | undefined,
  getNotes?: () => AiNotesAccess | undefined,
  /** same as imageGenAvailable, for analyze_media (seeing pictures that are in the document) */
  mediaAnalysisAvailable?: () => boolean,
  /**
   * Runs one of the app's own ribbon/menu commands by id. This is what makes the
   * whole command surface reachable by a sentence — the tool does not know how
   * any command works, it hands the id to the same dispatcher the UI uses.
   */
  getRunCommand?: () => ((id: string, payload?: string) => void) | undefined,
  /** the headless print job (print_document) */
  getPrint?: () => ((request: PrintJobRequest) => Promise<PrintOutcome>) | undefined,
  /** the conversation's attachments (attachment list the image tools index into) */
  getAttachments?: () => readonly AttachmentMeta[],
): AgentSkill {
  // Selection frozen per run: tools act on the range the prompt described,
  // not on wherever the user's live selection has wandered mid-run. The doc
  // snapshot bounds the freeze's validity (see FrozenSelection).
  let frozen: FrozenSelection | null = null
  /** tools that need a media provider: Genspark login + cloud tools, or a BYOK media key in Settings */
  const mediaToolsOff = (): Set<string> => {
    const hidden = new Set<string>()
    if (imageGenAvailable?.() === false) hidden.add('generate_image')
    if (mediaAnalysisAvailable?.() === false) hidden.add('analyze_media')
    return hidden
  }
  const mediaOffNote = (): string =>
    [...mediaToolsOff()]
      .map((name) => (name === 'generate_image' ? IMAGE_GEN_OFF_NOTE : MEDIA_ANALYSIS_OFF_NOTE))
      .join('')
  /** the packs this turn needs: core + signals + anything the model loaded */
  const caps = (): Set<PromptPack> => {
    const comments = getComments?.()?.list() ?? []
    const hf = getHf?.()?.read()
    const texts = hf
      ? [hf.header, hf.footer, hf.headerFirst, hf.footerFirst, hf.headerEven, hf.footerEven]
      : []
    const packs = packsFor({
      // an unresolved thread is the cheapest true signal there is
      hasComments: comments.some((thread) => thread.done !== true),
      // any variant with text means the user works with page furniture
      hasHeaderFooter: texts.some((text) => (text ?? '').trim().length > 0),
    })
    // image attachments expose the image stage (attachment insert/crop/OCR tools)
    if (getAttachments?.().some((a) => ATTACHMENT_IMAGE_EXTS.has(a.ext))) packs.add('media')
    return packs
  }
  return {
    id: 'docx',
    // live: the predicate is re-read before every model request
    get systemPrompt() {
      // Always the compact core only: detailed rules live in stage guides
      // (context or load_guide output), never in the system prompt.
      return AGENT_SYSTEM_PROMPT
    },
    get tools() {
      const hidden = mediaToolsOff()
      const packs = caps()
      const available =
        hidden.size === 0 ? AGENT_TOOLS : AGENT_TOOLS.filter((t) => !hidden.has(t.name))
      // load_guide rides along so a wrong signal costs one turn, not an ability
      return [LOAD_GUIDE_TOOL, ...toolsFor(available, packs)] as typeof AGENT_TOOLS
    },
    buildContext: () => {
      const editor = getEditor()
      markDocSeen(editor) // the context the model receives is the freshness baseline for index-addressed writes
      frozen = { scope: getSelectionScope(editor), doc: editor.state.doc }
      const labels = editor
        ? redactLabelsOf(editor.getJSON() as unknown as Parameters<typeof redactLabelsOf>[0])
        : []
      const redact = labels.length > 0 ? placeholderInstruction(labels) : ''
      return [
        pendingCapabilityGuides(caps()),
        mediaOffNote(),
        buildDocContext(
          editor,
          frozen.scope,
          getComments?.()?.list(),
          getHf?.()?.read(),
          getPageSetup?.()?.list(),
        ),
        redact,
      ]
        .filter(Boolean)
        .join('\n\n')
    },
    executeTool: (call, signal) => {
      if (call.name === LOAD_GUIDE_TOOL.name || call.name === 'load_capabilities') {
        const legacyPack = (call.input as { pack?: unknown } | undefined)?.pack
        const raw = Array.isArray((call.input as { guides?: unknown } | undefined)?.guides)
          ? ((call.input as { guides: unknown[] }).guides).map((g) => String(g).trim())
          : typeof legacyPack === 'string'
            ? [legacyPack.trim()]
            : []
        if (raw.length === 0 || raw.includes('core')) {
          return {
            output: `core is always loaded. Stages: ${ALL_PACKS.filter((p) => p !== 'core').join(', ')}`,
            isError: true,
            summary: 'load_guide',
          }
        }
        const bad = raw.find((pack) => !ALL_PACKS.includes(pack as PromptPack))
        if (bad !== undefined)
          return {
            output: `unknown stage "${bad}". Stages: ${ALL_PACKS.filter((p) => p !== 'core').join(', ')}`,
            isError: true,
            summary: 'load_guide',
          }
        for (const pack of raw) loadPack(pack as PromptPack)
        const sections = raw.map((pack) => {
          const guide = guideFor(pack as PromptPack).trim()
          return guide
            ? `Loaded ${pack}. Its rules follow; its tools are available from your next call.\n\n${guide}`
            : `Loaded ${pack}: its rules and tools are available from your next call.`
        })
        return {
          output: sections.join('\n\n---\n\n'),
          summary: `load ${raw.join(', ')}`,
        }
      }
      return executeTool(
        getEditor(),
        call,
        getNumIds(),
        getTrack?.(),
        signal,
        frozen,
        getComments?.(),
        getHf?.(),
        getWriter?.(),
        getPageSetup?.(),
        getExtras?.(),
        getNotes?.(),
        getRunCommand?.(),
        getPrint?.(),
        getAttachments,
      )
    },
  }
}
