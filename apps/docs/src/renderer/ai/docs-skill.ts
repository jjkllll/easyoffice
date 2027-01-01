import { placeholderInstruction } from './redact'
import { redactLabelsOf } from './redact-view'
import type { Editor } from '@tiptap/core'
import type { Node as ProseMirrorNode } from '@tiptap/pm/model'
import type { AgentSkill } from '@easyoffice/agent-core'
import { verifyDocsResponse } from './response-verify'
import { ATTACHMENT_IMAGE_EXTS, type AttachmentMeta } from '../../shared/ipc'
import {
  LOAD_GUIDE_TOOL,
  ALL_PACKS,
  getTurnText,
  guideForMany,
  loadPack,
  loadedStagesNote,
  packsFor,
  pendingCapabilityGuides,
  toolsFor,
  DEFAULT_PROMPT_STATE,
  type PromptState,
  type PromptPack,
} from './prompt-packs'
import {
  AGENT_SYSTEM_PROMPT,
  DECIDE_PROMPT_LINE,
  buildDocContext,
  buildDocumentMutationDelta,
  getSelectionScope,
  type AiTrack,
  type NumIds,
} from './protocol'
import { planDocsContext } from './context-plan'
import type { AiDocWriter } from './doc-writer'
import type { PrintJobRequest, PrintOutcome } from '../print-job'
import type { PrintContext } from '../print-intent'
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
  '\n\nNote: generate_image is currently unavailable (no image provider: signed out of EasyOffice or cloud tools off, and no media API key in Settings). Do not call or promise it; use image_search for imagery.'

const MEDIA_ANALYSIS_OFF_NOTE =
  '\n\nNote: analyze_media is currently unavailable (no media provider: signed out of EasyOffice or cloud tools off, and no media API key in Settings). You cannot see what a picture inside the document shows — tell the user that instead of guessing at its content.'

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
  /** local decision model enabled: include the decide routing line in the system prompt */
  decisionEnabled?: () => boolean,
  /** per-panel prompt routing state; omitted callers/tests use the shared default */
  promptState?: PromptState,
  /** page count/current page for natural-language print ranges */
  getPrintContext?: () => PrintContext,
): AgentSkill {
  const prompt = promptState ?? DEFAULT_PROMPT_STATE
  // Selection frozen per run: tools act on the range the prompt described,
  // not on wherever the user's live selection has wandered mid-run. The doc
  // snapshot bounds the freeze's validity (see FrozenSelection).
  let frozen: FrozenSelection | null = null
  let lastContextDoc: ProseMirrorNode | null = null
  /** whether a document-changing tool succeeded in the current main-LLM run */
  let runMutated = false
  /** The planner's lean view left the model short of context; widen the next turn. */
  let escalateNextContext = false
  /** tools that need a media provider: EasyOffice login + cloud tools, or a BYOK media key in Settings */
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
  /** Compact fingerprint of a state string; only equality matters for re-delivery. */
  const fingerprint = (value: string): string => {
    let hash = 2166136261
    for (let i = 0; i < value.length; i++) {
      hash ^= value.charCodeAt(i)
      hash = Math.imul(hash, 16777619)
    }
    return (hash >>> 0).toString(36)
  }
  const turnSignals = (): {
    hasComments: boolean
    hasHeaderFooter: boolean
    hasImages: boolean
    hasAttachments: boolean
    stateSignatures: Partial<Record<'comments' | 'hdrftr' | 'image', string>>
  } => {
    const comments = getComments?.()?.list() ?? []
    const unresolved = comments.filter((thread) => thread.done !== true)
    const hf = getHf?.()?.read()
    const texts = hf
      ? [hf.header, hf.footer, hf.headerFirst, hf.footerFirst, hf.headerEven, hf.footerEven]
      : []
    const hasHeaderFooter = texts.some((text) => (text ?? '').trim().length > 0)
    const images = (getAttachments?.() ?? []).filter((a) => ATTACHMENT_IMAGE_EXTS.has(a.ext))
    const hasAttachments = (getAttachments?.()?.length ?? 0) > 0
    return {
      hasComments: unresolved.length > 0,
      hasHeaderFooter,
      hasImages: images.length > 0,
      hasAttachments,
      stateSignatures: {
        ...(unresolved.length > 0
          ? {
              comments: fingerprint(
                unresolved
                  .map(
                    (thread) =>
                      `${thread.id}:${thread.text.length}:${thread.done === true ? 1 : 0}`,
                  )
                  .join('|'),
              ),
            }
          : {}),
        ...(hasHeaderFooter
          ? { hdrftr: fingerprint(texts.map((text) => text ?? '').join('|')) }
          : {}),
        ...(images.length > 0
          ? { image: fingerprint(images.map((a) => `${a.path}:${a.sizeBytes}`).join('|')) }
          : {}),
      },
    }
  }
  /** the packs this turn needs: core + signals + anything the model loaded */
  const caps = (): Set<PromptPack> => packsFor(turnSignals(), prompt)
  return {
    id: 'docx',
    // live: the predicate is re-read before every model request
    get systemPrompt() {
      // Always the compact core only: detailed rules live in stage guides
      // (context or load_guide output), never in the system prompt.
      return decisionEnabled?.()
        ? `${AGENT_SYSTEM_PROMPT}\n\n${DECIDE_PROMPT_LINE}`
        : AGENT_SYSTEM_PROMPT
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
      lastContextDoc = editor.state.doc
      runMutated = false
      const labels = editor
        ? redactLabelsOf(editor.getJSON() as unknown as Parameters<typeof redactLabelsOf>[0])
        : []
      const redact = labels.length > 0 ? placeholderInstruction(labels) : ''
      const signals = turnSignals()
      const comments = getComments?.()?.list()
      const hf = getHf?.()?.read()
      const sections = getPageSetup?.()?.list()
      const basePlan = planDocsContext({
        text: getTurnText(prompt),
        hasSelection: frozen.scope.isRange,
        hasComments: (comments?.length ?? 0) > 0,
        hasHeaderFooter: signals.hasHeaderFooter,
        hasPageSetup: (sections?.length ?? 0) > 0,
      })
      const plan =
        escalateNextContext && basePlan.selectionMode !== 'full'
          ? {
              ...basePlan,
              includeBlockList: true,
              selectionMode: frozen.scope.isRange ? ('full' as const) : basePlan.selectionMode,
            }
          : escalateNextContext
            ? { ...basePlan, includeBlockList: true }
            : basePlan
      escalateNextContext = false
      // A whole-document task must not silently inherit the user's unrelated
      // selection as the tool default. Collapse the frozen scope to its caret
      // when the planner deliberately excluded selection content.
      if (!plan.selectionTarget && frozen.scope.isRange) {
        frozen = {
          doc: frozen.doc,
          scope: {
            startIndex: frozen.scope.startIndex,
            endIndex: frozen.scope.startIndex,
            isRange: false,
          },
        }
      }
      return [
        pendingCapabilityGuides(packsFor(signals, prompt), signals, prompt),
        loadedStagesNote(prompt),
        mediaOffNote(),
        buildDocContext(
          editor,
          frozen.scope,
          plan.includeComments ? comments : undefined,
          plan.includeHeaderFooter ? hf : undefined,
          plan.includePageSetup ? sections : undefined,
          {
            omitBlockList: !plan.includeBlockList,
            selectionMode: plan.selectionMode,
            omitComments: !plan.includeComments,
            omitHeaderFooter: !plan.includeHeaderFooter,
            omitPageSetup: !plan.includePageSetup,
          },
        ),
        redact,
      ]
        .filter(Boolean)
        .join('\n\n')
    },
    buildMutationContext: () => {
      const editor = getEditor()
      if (!lastContextDoc) return ''
      const current = editor.state.doc
      const delta = buildDocumentMutationDelta(lastContextDoc, current)
      lastContextDoc = current
      return delta
    },
    executeTool: (call, signal) => {
      if (call.name === LOAD_GUIDE_TOOL.name || call.name === 'load_capabilities') {
        const legacyPack = (call.input as { pack?: unknown } | undefined)?.pack
        const raw = Array.isArray((call.input as { guides?: unknown } | undefined)?.guides)
          ? (call.input as { guides: unknown[] }).guides.map((g) => String(g).trim())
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
        for (const pack of raw) loadPack(pack as PromptPack, prompt)
        const guide = guideForMany(raw as PromptPack[]).trim()
        return {
          output: guide
            ? `Loaded ${raw.join(', ')}. Their rules follow; their tools are available from your next call.\n\n${guide}`
            : `Loaded ${raw.join(', ')}: their rules and tools are available from your next call.`,
          summary: `load ${raw.join(', ')}`,
        }
      }
      const result = executeTool(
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
        getPrintContext?.(),
      )
      const observeContextNeed = <T extends { output: string; isError?: boolean; mutated?: boolean }>(execution: T): T => {
        if (execution.mutated && !execution.isError) runMutated = true
        if (
          call.name === 'get_document_context' ||
          (execution.isError &&
            /(?:block index|blockIndexes|unknown block|out of range|current block indexes)/i.test(
              execution.output,
            ))
        ) {
          // The model explicitly needed the full document view, or a tool failed
          // because the lean context lacked block indexes. Widen one following
          // turn, then let the deterministic planner return to its normal budget.
          escalateNextContext = true
        }
        return execution
      }
      return result instanceof Promise ? result.then(observeContextNeed) : observeContextNeed(result)
    },
    verifyResponse: (finalText, executed) => {
      const editor = getEditor()
      const documentChanged = Boolean(editor && frozen && !editor.state.doc.eq(frozen.doc))
      return verifyDocsResponse(finalText, executed, runMutated, documentChanged)
    },
  }
}
