import type {
  AgentSkill,
  DecisionRouteResult,
  DecisionSkillExecution,
  ToolDisplay,
} from '@easyoffice/agent-core'
import type {
  GroupRenderNode,
  PictureRenderNode,
  RenderNode,
  RenderSlide,
  ShapeRenderNode,
} from '@easyoffice/pptx-render'
import type { AgentToolCall, AgentToolDef } from '../../shared/ipc'
import { OP_GROUPS, opGuide, opGuideCatalog } from '@easyoffice/pptx-ops/op-docs'
import { auditSlideLayout, formatAudit } from '@easyoffice/pipelines/slides/layout-audit'
import { generatedPicturePrompts } from '@easyoffice/pipelines/slides/outline'
import type { NeighborPage, PageImage } from '@easyoffice/pipelines/slides/prompts'
import { runLayoutScript, type LayoutScriptElement } from './layout-script'
import {
  extractLayoutSkeleton,
  formatSkeletonForPrompt,
  skeletonRole,
  fitSkeletonToCanvas,
  type LayoutSkeleton,
} from './layout-skeleton'
import { t } from '../i18n/locale'
import systemPrompt from './prompts/system.md?raw'
import { placeholderInstruction } from './redact'
import { textForModel, redactLabelsOf } from './redact-view'
import { redactGuardFor } from './redact-guard'
import { presetSize } from '../slide-size'
import { executeSlidesIntent } from './slides-decide'
import { stylePresetCatalog, stylePresetSkill } from '@easyoffice/pipelines/slides/style-presets'
import {
  SLIDES_WORKFLOW_GUIDES,
  SLIDES_WORKFLOW_GUIDE_IDS,
  slidesWorkflowGuide,
} from './slides-workflow-guides'

/** Sizes generate_deck can start a deck at. */
const GENERATION_SLIDE_SIZES: Record<string, { cx: number; cy: number }> = {
  '16:9': presetSize('16:9', false),
  '4:3': presetSize('4:3', false),
  A4: presetSize('A4', false),
  'A4-portrait': presetSize('A4', true),
  A3: presetSize('A3', false),
  'A3-portrait': presetSize('A3', true),
  '1:1': { cx: 6858000, cy: 6858000 },
  '9:16': { cx: 6858000, cy: 12192000 },
}
const EMU_PER_CANVAS_PX = 9525

/**
 * The slide size pages are generated at and its canvas: px at 96 dpi, so 1 px
 * is 0.75 pt on every size and the prompt's text-sizing rules keep holding.
 */
async function generationCanvas(
  access: DeckAccess,
  requested?: unknown,
): Promise<{ canvasW: number; canvasH: number; slideSize: { cx: number; cy: number } }> {
  const slideSize =
    (typeof requested === 'string' ? GENERATION_SLIDE_SIZES[requested] : undefined) ??
    (await access.getDeckSize?.()) ??
    GENERATION_SLIDE_SIZES['16:9']!
  return {
    slideSize,
    canvasW: Math.round(slideSize.cx / EMU_PER_CANVAS_PX),
    canvasH: Math.round(slideSize.cy / EMU_PER_CANVAS_PX),
  }
}

/**
 * Slides capability as an AgentSkill: deck outline context + three tools (read structure /
 * read one slide / edit element text). Changes go through the existing slides:edit-text IPC;
 * the main process applies them and returns the new RenderSlide, which applySlide writes
 * back into React state — the same pipeline as manual editing.
 */

// ── Generation progress events (for the onProgress callback; renderer memory only, never persisted or journaled) ──

/** Upper bound on generate_deck approx_pages; bounds planner round trips and the progress note. */
export const MAX_APPROX_PAGES = 200

/** Page count planned when the caller did not pass approx_pages; a missing count must not become a one-page deck. */
export const DEFAULT_APPROX_PAGES = 10

/** How a generated page is changed afterwards: by script when the change is small, by redoing the page when it is not. */
const AFTER_GENERATION_EDITS =
  'A small correction to a page (a box moved or resized, a font size, a few words) goes through execute_slide_script. A page whose layout has to be rebuilt, or most of whose text rewritten, is redone in place with regenerate_slide from a brief that says what to keep and what to change; do not re-arrange it element by element.'
const MAX_PROGRESS_NOTE_PAGES = 40

/** Per-page progress status */
export type PageProgressStatus = 'pending' | 'running' | 'done' | 'error'

/** Per-page progress entry */
export interface PageProgressItem {
  title: string
  status: PageProgressStatus
  /** Failure reason (when status='error'); cleared after a successful retry */
  error?: string
}

/** Progress event union type (all stages share one callback; the UI dispatches by stage) */
export type DeckProgressEvent =
  | { stage: 'style'; label: string; status: 'running' | 'done' | 'error'; summary: string }
  | {
      stage: 'plan'
      label: string
      done: number
      total: number
      status: 'running' | 'done' | 'error'
      summary: string
    }
  | {
      stage: 'images'
      label: string
      done: number
      total: number
      status: 'running' | 'done' | 'error'
      summary: string
    }
  | {
      stage: 'pages'
      label: string
      done: number
      total: number
      status: 'running' | 'done' | 'error'
      summary: string
      pages: PageProgressItem[]
    }
  | {
      stage: 'done'
      total: number
      summary: string
      /** absent on success; the card must not read a failed or stopped run as "done" */
      outcome?: 'failed' | 'cancelled'
    }

/** Panel/skill access point to the currently open deck (refs provided by App, stay fresh across renders). */
export interface DeckAccess {
  getSlides(): RenderSlide[]
  getCurrent(): number
  getSelectedIds(): string[]
  /**
   * print_document: render and print slides without the print dialog, using the
   * same pipeline the dialog runs. Returns what happened so no printout is claimed
   * that never reached a printer; no printer means the dialog opens instead.
   */
  /**
   * Runs one of the app's own menu/ribbon commands by id — the same dispatcher
   * the UI uses: what reaches the commands that have no dedicated tool.
   */
  runCommand?(id: string, payload?: string): void
  /** Every command id this build offers, for list_commands. */
  commandIds?(): readonly string[]
  /**
   * find_replace: the Find & Replace dialog's own replace over the whole deck
   * (main-process matching, one undo step), reporting how many replacements landed.
   */
  findReplace?(request: {
    find: string
    replace: string
    matchCase?: boolean
  }): Promise<{ count: number; error?: string }>
  printDeck?(request: {
    slides?: number[]
    layout?: string
    copies?: number
    duplex?: 'simplex' | 'longEdge' | 'shortEdge'
    printer?: string
    systemDialog?: boolean
  }): Promise<
    | { status: 'printed'; pages: number }
    | { status: 'no-printer' }
    | { status: 'cancelled' }
    | { status: 'error'; error: string }
  >
  applySlide(slideIndex: number, updated: RenderSlide): void
  /** Replace the whole deck (after adding/removing slides) and jump to the goTo slide */
  applyDeck(slides: RenderSlide[], goTo?: number): void
  /**
   * Generation progress callback (optional): called by generate_deck stages; the UI updates
   * the progress card and top progress bar in real time. Passed only through renderer
   * memory, never persisted or journaled.
   */
  onProgress?(event: DeckProgressEvent): void
  /** Whether each generated page gets the automatic layout check once the run ends */
  layoutCheckFollows?(): boolean
  /** Land generated pages: each pageMarkers entry redeems a one-slide pptx, merged into / replacing the current deck. Returns total page count or an error.
   *  mode="insert_at" inserts a single page at position insertAt (later pages shift) — used to re-insert failed pages at their original position.
   *  On pipeline failure it automatically falls back to element-level mode; fallbackReason explains why (ok is still true).
   *  deckName = presentation name derived from user input, used as the file name when the new draft is saved (instead of "Untitled-timestamp"). */
  /** Slide size of the open deck (EMU), or null without one */
  getDeckSize?(): Promise<{ cx: number; cy: number } | null>
  landGeneratedPages?(
    pageMarkers: string[],
    mode?: 'replace' | 'append' | 'insert_at',
    deckName?: string,
    insertAt?: number,
  ): Promise<{
    ok: boolean
    pages?: number
    appendedFrom?: number
    insertedIndex?: number
    error?: string
    fallbackReason?: string
    imageFailures?: { page: number; url: string }[]
  }>
  /** Redo one slide in place: land the marker's page as a replacement for slide slideIndex (other slides untouched; undoable with ⌘Z). */
  regenerateSlide?(
    slideIndex: number,
    marker: string,
  ): Promise<{ ok: boolean; error?: string; imageFailures?: { page: number; url: string }[] }>
  /** Survey: shows a card with options and waits for the user's choices, returning an answer summary. */
  askClarification?(questions: ClarifyQuestion[]): Promise<{ answers: string; cancelled?: boolean }>
  /**
   * In-tool image search (embedded in the tool):
   * given English keywords, returns real images (at most N): a URL, or the URL with the size the search reports.
   * On search failure returns an empty array (fail-open; doesn't block the main generation path).
   */
  searchImages?(query: string, maxResults: number): Promise<Array<string | PageImage>>
  /**
   * Looks at what a planned search returned and says which candidates suit the page, best
   * first, as indexes into `candidates`; empty when none does, with the search to make
   * instead when the look named one (made once; after it the first result stands). Null when nobody looked (a model without vision,
   * pictures that did not load): the search order stands.
   */
  pickImages?(a: {
    title: string
    brief: string
    query: string
    candidates: readonly string[]
    signal?: AbortSignal
  }): Promise<{ suited: number[]; searchAgain?: string } | null>
  /**
   * Makes one picture the outline planned from its description, in the deck's look; the URL
   * the page build can fetch, or null when none came back. Absent or unavailable, the outline
   * is not offered generated pictures.
   */
  generatePicture?: {
    available(): boolean
    make(prompt: string, aspectRatio: string): Promise<string | null>
  }
  /** live predicate (gsk login && cloud-tools toggle, or a BYOK media key); false hides generate_image */
  imageGenAvailable?(): boolean
  /** same for analyze_media */
  mediaAnalysisAvailable?(): boolean
  /**
   * Single-page generation used by generate_deck / regenerate_slide: one LLM request writes a
   * structured slide spec and the main process builds it directly into a one-slide pptx.
   * Returns a marker string that goes into a landGeneratedPages pageMarkers slot.
   */
  generatePageLocal?(args: {
    pageIndex: number
    totalPages: number
    coreHook: string
    style: string
    title: string
    type?: string
    brief: string
    layout: string
    images: string[]
    imageDetails?: PageImage[]
    missingImages?: string[]
    prev?: NeighborPage
    next?: NeighborPage
    context?: string
    topic?: string
    canvasW: number
    canvasH: number
    /** Slide size the page is built at (EMU); absent = 16:9 */
    slideSize?: { cx: number; cy: number }
    /** Formatted template-chrome block (layout-skeleton.ts) for this page's role; absent without a template */
    skeleton?: string
    signal?: AbortSignal
    /** The service has begun to answer the page's request: from here its prompt is cached for the pages after */
    onResponseStarted?: () => void
    /** Index of the slide this page replaces, where its draft is shown; absent for a page that lands at the end */
    draftAt?: number
  }): Promise<{ ok: boolean; marker?: string; error?: string; imageFailures?: string[] }>
  /**
   * In-tool Style Skill generation:
   * a dedicated LLM call focused on producing a complete structured visual style guide
   * (color rules/fonts/layout variants per page type/overall style). Promotes style from an
   * "outline side-product" to a "dedicated deliverable" — less AI-looking, consistent across pages.
   */
  generateStyleSkill?(args: {
    topic: string
    questionnaire?: string
    context?: string
    canvas?: { w: number; h: number }
    styleHint?: string
    signal?: AbortSignal
  }): Promise<{ ok: boolean; styleSkill?: string; error?: string }>
  /**
   * In-tool planning: given topic + page count, the LLM produces a structured outline.
   * Fixes "missing pages at the input side" at the root — the main agent doesn't hand-write dozens of pages of pages JSON (avoids the argument being truncated by max_tokens).
   * style is already produced by generateStyleSkill; this function only outputs core_hook + per-page outlines (styleSkill serves as a reference for consistency).
   * Batched recursion is scheduled by the skill (continueFrom keeps the narrative coherent across batches).
   */
  planDeckOutline?(args: {
    topic: string
    count: number
    startPage: number
    total?: number
    canvas?: { w: number; h: number }
    context?: string
    styleSkill?: string
    continueFrom?: { coreHook: string; pages?: NeighborPage[] }
    imageGeneration?: boolean
    signal?: AbortSignal
  }): Promise<{
    ok: boolean
    // Same loose shape as OutlineJson (outline-json.ts): the LLM output is
    // only validated field-by-field at the point of use.
    outline?: { core_hook?: unknown; pages?: unknown }
    error?: string
  }>
  /**
   * Persist the current draft's Style Skill as a sidecar file (same directory and name as the draft, .styleskill.json).
   * fail-open: failure doesn't block the main path.
   */
  saveSidecar?(data: {
    topic: string
    styleSkill: string
    createdAt: string
    coreHook?: string
  }): Promise<void>
  /** The style the open deck was generated with, read back from its sidecar; null without one */
  loadSidecar?(): Promise<{ topic?: string; styleSkill: string; coreHook?: string } | null>
  /**
   * Save styleSkill into userData/style-templates/<name>.json for later reuse.
   * `layout` is the deck's extracted chrome skeleton (title/brand-image slots,
   * accents, backgrounds) — generation uses it to keep those elements consistent
   * across pages (see layout-skeleton.ts).
   */
  saveStyleTemplate?(
    name: string,
    data: { topic: string; styleSkill: string; createdAt: string; layout?: LayoutSkeleton },
  ): Promise<{ ok: boolean; error?: string }>
  /**
   * List saved Style templates (name + topic + createdAt).
   */
  listStyleTemplates?(): Promise<Array<{ name: string; topic: string; createdAt: string }>>
  /**
   * Load the content of a given Style template (styleSkill text plus, for
   * templates saved by a build with skeleton support, the layout skeleton).
   */
  loadStyleTemplate?(name: string): Promise<{
    ok: boolean
    styleSkill?: string
    topic?: string
    layout?: LayoutSkeleton
    error?: string
  }>
  fitWidthPx: number
  /** Whether the local decision model is enabled in Settings (the decide tool self-disables when false). */
  decisionEnabled?(): boolean
  /** Shadow mode: record the decision route only and let the main model do the work. */
  decisionShadow?(): boolean
  /**
   * Names of text attachments in the current conversation that were never read with
   * read_attachment. When non-empty, generate_deck refuses to run until they are read
   * (decks must be built from attachment content, not generic filler).
   */
  unreadTextAttachments?(): string[]
  /**
   * Resolve a user image attachment by file name (an `attachment://` reference in
   * insert_web_image / replace_image) to its raw bytes, so the original file is
   * embedded as-is — the model must never recreate an attached image (r182 family).
   */
  resolveAttachmentImage?(
    name: string,
  ): Promise<{ ok: true; base64: string; ext: string } | { ok: false; error: string }>
}

/** `attachment://<file name>` → decoded file name, or null when not an attachment reference. */
export function attachmentRefName(url: string): string | null {
  if (!url.toLowerCase().startsWith('attachment://')) return null
  const raw = url.slice('attachment://'.length).trim()
  try {
    return decodeURIComponent(raw)
  } catch {
    return raw
  }
}

/** Single survey question structure (with options). */
export interface ClarifyQuestion {
  id: string
  label: string
  description?: string
  /** Option text array (≤5 per question); the frontend automatically appends "Other (fill in)" */
  options: string[]
  /** Multi-select (single-select by default) */
  multi?: boolean
}

/** The local decision fast-path tool; the panel exposes it via withDecideTool only while enabled. */
export const SLIDES_DECIDE_TOOL: AgentToolDef = {
  name: 'decide',
  description:
    'Hand a concrete slide operation to the local decision model: it picks a registered quick skill and the host executes it via canonical ops/scripts. Pass the user request verbatim as intent; params only for explicitly given values. On fallback, continue with the normal tools. For whole-deck generation, page redesign, content writing or image generation, call those tools directly.',
  inputSchema: {
    type: 'object',
    properties: {
      intent: { type: 'string', description: 'User request verbatim' },
      params: {
        type: 'object',
        description: 'Optional explicit values',
      },
    },
    required: ['intent'],
  },
}

const TOOLS: AgentToolDef[] = [
  {
    name: 'list_commands',
    description:
      'List the app’s own menu/ribbon command ids, optionally filtered. Use it to find the id for run_command instead of guessing.',
    inputSchema: {
      type: 'object',
      properties: {
        filter: { type: 'string' },
        limit: { type: 'integer', description: 'default 60' },
      },
    },
  },
  {
    name: 'run_command',
    description:
      'Run one of the app’s own menu/ribbon commands by id — the same path a menu item or ribbon button takes, so dialogs, panes and view modes open exactly as when clicked. ' +
      'Use list_commands when you do not know the id; a command that only opens a dialog says so, and the person finishes it there.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        payload: { type: 'string', description: 'optional value the command reads' },
      },
      required: ['id'],
    },
  },
  {
    name: 'find_replace',
    description:
      'Find and replace text across the whole deck in one call (the same matching the Find & Replace dialog uses) and report how many replacements landed. ' +
      'Use it for "把所有 Q3 改成 Q4" style requests; one undo step. When nothing matches it says so — never claim an edit.',
    inputSchema: {
      type: 'object',
      properties: {
        find: { type: 'string' },
        replace: { type: 'string' },
        matchCase: { type: 'boolean' },
      },
      required: ['find', 'replace'],
    },
  },
  {
    name: 'print_document',
    description:
      'Print the deck, one sentence, no dialog: the same pipeline the Print dialog runs (slides rendered at print quality, laid out, spooled). ' +
      'slides: 1-based page numbers (omit = the whole deck); layout "full" (default) | "handout2" | "handout3" | "handout4" | "handout6" | "handout9" | "notes" | "outline"; ' +
      'copies 1..99; duplex "simplex" | "longEdge" | "shortEdge"; printer by name (omit = system default). ' +
      'When the machine has no printer the print dialog opens so the person chooses — say that, never claim a printout.',
    inputSchema: {
      type: 'object',
      properties: {
        slides: { type: 'array', items: { type: 'integer' }, description: '1-based page numbers' },
        layout: { type: 'string' },
        copies: { type: 'integer' },
        duplex: { type: 'string', enum: ['simplex', 'longEdge', 'shortEdge'] },
        printer: { type: 'string' },
        systemDialog: { type: 'boolean' },
      },
    },
  },
  {
    name: 'read_slide',
    description:
      'Read all elements of a page with full text (untruncated) and current colors (fill/text/stroke, hex). Call before rewriting a page.',
    inputSchema: {
      type: 'object',
      properties: {
        slideIndex: { type: 'integer', description: 'Page number (0-based)' },
      },
      required: ['slideIndex'],
    },
  },
  {
    name: 'execute_slide_script',
    description:
      "[Preferred tool for editing existing elements on one page] Runs your JS script atomically (one undo; failure rolls back) and returns a layout audit (overlap/bounds/overflow). els gives live geometry/text/colors in px, origin top-left; colors are read-only; locked = decoration. No read_slide first; fix audit problems immediately in the same turn (max 2 rounds; only an audit ✅ pass counts as done). Full syntax, restrictions, examples and group rules: load_guide('edit_script').\n" +
      "Primitives: setBox(id, {x?,y?,w?,h?,rotation?}); moveBy(id, dx, dy); resizeBy(id, dw, dh); setText(id, textOrParagraphs) (whole replacement; string split by \\n or paragraph array; plain runs inherit formatting); setStyle(id, {fontSize?,color?,bold?,italic?,underline?,align?,fontFamily?}) (omit fontFamily unless named); setFill(id, color|'none'); setStroke(id, {color?,widthPt?} | null); log(...); return value echoed.\n" +
      'els: {id,type,text,x,y,w,h,rotation,fontSizePt?,fill?,textColor?,strokeColor?,inGroup?,groupId?,locked?}; canvas: {w,h} px. A layout that must be rebuilt or most text rewritten → regenerate_slide.',
    inputSchema: {
      type: 'object',
      properties: {
        slideIndex: { type: 'integer', description: '0-based page' },
        code: {
          type: 'string',
          description: 'Synchronous JS body using els/canvas and primitives; may return a summary',
        },
        explanation: { type: 'string', description: 'One-line description for the user' },
      },
      required: ['slideIndex', 'code'],
    },
  },
  {
    name: 'web_search',
    description:
      'Web search for text information (material/data/facts). Use when you need current information or are unsure about facts. Returns title/link/snippet.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Search keywords' },
        maxResults: { type: 'integer', description: 'Max results, default 6' },
      },
      required: ['query'],
    },
  },
  {
    name: 'image_search',
    description:
      'Search image assets (for slide imagery). Returns a list of imageUrl; after choosing, insert with insert_web_image.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Image search keywords (English works better)' },
        maxResults: { type: 'integer', description: 'Max results, default 8' },
      },
      required: ['query'],
    },
  },
  {
    name: 'generate_image',
    description:
      'AI image generation/editing (text-to-image or referenceImageUrls) returns an image URL. New imagery: insert_web_image. Edit an existing slide picture: generate then replace_image (no duplicate). Original illustrations/icons/backgrounds; real photos use image_search; never recreate user-attached images (use attachment://<name>). Transparent icons: transparentBackground:true. Rules: load_guide("media").',
    inputSchema: {
      type: 'object',
      properties: {
        prompt: {
          type: 'string',
          description: 'Image description (English better; text verbatim)',
        },
        model: {
          type: 'string',
          description: 'Optional model override',
        },
        referenceImageUrls: {
          type: 'array',
          items: { type: 'string' },
          description: 'URLs of reference images / images to edit (required for editing tasks)',
        },
        aspectRatio: {
          type: 'string',
          description: 'Aspect ratio: 1:1|4:3|16:9|9:16|3:4|2:3|3:2|auto',
        },
        transparentBackground: {
          type: 'boolean',
          description: 'True for transparency (icons/logos/cutouts)',
        },
      },
      required: ['prompt'],
    },
  },
  {
    name: 'analyze_media',
    description:
      'Analyze images/audio/video (video/audio need a Genspark or Gemini media provider): pass media URLs/local paths and English requirements; returns analysis text. Details and paging: load_guide("media").',
    inputSchema: {
      type: 'object',
      properties: {
        mediaUrls: {
          type: 'array',
          items: { type: 'string' },
          description: 'List of media URLs or local file paths',
        },
        requirements: {
          type: 'string',
          description:
            'Analysis requirements (English): what to extract and how the result will be used (e.g. extract key points for slides)',
        },
        offset: {
          type: 'integer',
          description:
            'Offset for a later page of a long analysis (same mediaUrls/requirements; not analyzed again; default 0)',
        },
      },
      required: ['mediaUrls', 'requirements'],
    },
  },
  {
    name: 'insert_web_image',
    description:
      'Insert an image URL (from image_search/generate_image) at pixel coordinates. w×h is a layout frame: the image keeps aspect ratio, fills and center-crops (cover). To place a user-attached image pass url=attachment://<exact file name> — embeds original bytes; never recreate it or ask for base64. Leave whitespace between images and text; no overlap. Details: load_guide("media").',
    inputSchema: {
      type: 'object',
      properties: {
        slideIndex: { type: 'integer' },
        url: {
          type: 'string',
          description:
            'Direct image link (imageUrl from image_search), or attachment://<file name> to embed a user-attached image as-is',
        },
        x: { type: 'number' },
        y: { type: 'number' },
        w: { type: 'number' },
        h: { type: 'number' },
      },
      required: ['slideIndex', 'url', 'x', 'y', 'w', 'h'],
    },
  },
  {
    name: 'replace_image',
    description:
      "Swap a picture's source in place (position, size, z-order, border, effects survive); never delete+reinsert to change it. For AI edits (background removal/upscale/etc.) generate with referenceImageUrls then replace_image; new image fills/crops to the frame (no stretch). keepCrop keeps the crop only when the new image has the same pixel geometry.",
    inputSchema: {
      type: 'object',
      properties: {
        slideIndex: { type: 'integer' },
        sourceId: { type: 'string', description: 'Picture element id' },
        url: { type: 'string', description: 'Direct image link' },
        keepCrop: { type: 'boolean', description: 'Keep the existing crop window (default false)' },
      },
      required: ['slideIndex', 'sourceId', 'url'],
    },
  },
  {
    name: 'ask_clarification',
    description:
      '[New deck, only when key choices are open] Options card for 2–4 topic-specific trade-offs (audience/scenario/tone/focus/page count), ≤5 options each; wait for choices, then pass them in generate_deck context. Skip if the request already specifies them; don\'t repeat questions in reply. Details: load_guide("create")',
    inputSchema: {
      type: 'object',
      properties: {
        questions: {
          type: 'array',
          description: '2–4 questions',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string', description: 'Short unique id' },
              label: { type: 'string', description: 'Question' },
              description: { type: 'string', description: 'Optional note' },
              options: {
                type: 'array',
                items: { type: 'string' },
                description: 'Options (≤5)',
              },
              multi: { type: 'boolean', description: 'Multi-select (default single)' },
            },
            required: ['id', 'label', 'options'],
          },
        },
      },
      required: ['questions'],
    },
  },
  {
    name: 'regenerate_slide',
    description:
      '[Redo/redesign this page in place; other pages untouched, undoable] For redo/redesign/another layout, not element tweaks. read_slide first, then a detailed brief (copy original text/data verbatim; what to change; target layout). image_urls: real URLs from image_search when needed. On generation failure do not loop — edit with execute_slide_script or tell the user to retry. Flow: load_guide("create")',
    inputSchema: {
      type: 'object',
      properties: {
        slideIndex: { type: 'integer', description: 'Page to redo (0-based)' },
        brief: {
          type: 'string',
          description:
            'What goes in each region (copy real text/data to keep verbatim) and the layout to use.',
        },
        title: { type: 'string' },
        layout: { type: 'string' },
        image_urls: {
          type: 'array',
          items: { type: 'string' },
          description: 'Real http(s) image URLs ([] for none)',
        },
        dataSource: {
          type: 'string',
          enum: ['user', 'document', 'search', 'sample'],
          description:
            "Required with figures: user/document/search/sample ('search' needs web_search)",
        },
      },
      required: ['slideIndex', 'brief'],
    },
  },
  {
    name: 'generate_deck',
    description:
      '[First choice for creating a whole new deck or adding pages] Self-driven pipeline: system designs style (from built-in presets unless user stated a look), outlines, generates + lands pages one by one. Never hand-write style, outline or pages. Call load_guide("create") before a new deck; load_guide("data") for data/chart pages.' +
      ' New deck: ask_clarification once only for unknown key choices; pass topic + approx_pages (10 if none) + context + optional style / style_template (preset id). Images are opt-in: set include_images:true only when the user explicitly asks for photos/images or supplies image URLs; web_search only when the user asks for research/latest facts or facts need verification (not by default). Add pages: pages + insert_mode:"append". If result reports unplanned/failed pages, fill them as instructed before claiming complete; after generation only tweak elements when asked.',
    inputSchema: {
      type: 'object',
      properties: {
        topic: {
          type: 'string',
          description: 'Topic/requirements',
        },
        approx_pages: {
          type: 'integer',
          minimum: 1,
          maximum: MAX_APPROX_PAGES,
          description: `Page count from the user's request (max ${MAX_APPROX_PAGES}); default ${DEFAULT_APPROX_PAGES} if omitted`,
        },
        context: {
          type: 'string',
          description: 'Real material/answers',
        },
        core_hook: {
          type: 'string',
          description: 'Key idea',
        },
        style: {
          type: 'string',
          description: 'User-stated look; omit if unstated or on append',
        },
        pages: {
          type: 'array',
          description: 'Pages to append, or user-written deck',
          items: {
            type: 'object',
            properties: {
              title: { type: 'string' },
              type: { type: 'string', enum: ['cover', 'content', 'data', 'closing'] },
              brief: { type: 'string', description: 'Real content/data' },
              layout: { type: 'string' },
              image_queries: {
                type: 'array',
                items: { type: 'string' },
                description: 'Keywords or URLs; [] none',
              },
              image_prompts: {
                type: 'array',
                items: { type: 'string' },
                description: 'Generated illustrations (max 2)',
              },
            },
            required: ['title', 'brief', 'layout'],
          },
        },
        insert_mode: {
          type: 'string',
          enum: ['replace', 'append'],
          description: 'replace (explicit on content deck) | append',
        },
        slide_size: {
          type: 'string',
          enum: Object.keys(GENERATION_SLIDE_SIZES),
          description: 'Optional new-deck size: 4:3/A4/A3/portrait/1:1/9:16',
        },
        style_template: {
          type: 'string',
          description:
            'Saved template name or built-in preset id (data-journalism, editorial, swiss-minimal, dark-tech, blueprint, soft-rounded, paper-cut, glassmorphism)',
        },
        include_images: {
          type: 'boolean',
          description:
            'Set true ONLY when the user explicitly asked for photos/images or supplied image URLs; otherwise omit (default false: no image search or generation)',
        },
        dataSource: {
          type: 'string',
          enum: ['user', 'document', 'search', 'sample'],
          description:
            "Required with figures: user/document/search/sample ('search' needs web_search)",
        },
      },
    },
  },
  {
    name: 'save_style_template',
    description:
      '[Save the current deck style as a reusable template] Saves the Style Skill under this name plus the layout skeleton (title box, brand-image slot, accent shapes, backgrounds). Reuse with generate_deck style_template to skip style generation. Call when asked to save this style as a template.',
    inputSchema: {
      type: 'object',
      properties: {
        name: {
          type: 'string',
          description: 'Template name (short, e.g. "minimal-blue" or "tech-dark")',
        },
      },
      required: ['name'],
    },
  },
  {
    name: 'list_style_templates',
    description:
      'List saved style templates and built-in visual style presets. Call before using a saved/last style or a preset, then pass the name/id as generate_deck style_template.',
    inputSchema: { type: 'object', properties: {}, required: [] },
  },
  {
    name: 'edit_chart',
    description:
      'Modify a native chart (imported charts convert to editable on first edit): type/data/colors/elements; series need dataSource (load_guide("media")).',
    inputSchema: {
      type: 'object',
      properties: {
        slideIndex: { type: 'integer' },
        sourceId: { type: 'string', description: 'Chart element id' },
        kind: {
          type: 'string',
          enum: [
            'bar',
            'barStacked',
            'barPercentStacked',
            'line',
            'area',
            'areaStacked',
            'areaPercentStacked',
            'pie',
            'doughnut',
            'scatter',
            'bubble',
            'radar',
            'comboBarLine',
            'waterfall',
            'funnel',
            'treemap',
            'sunburst',
            'histogram',
            'pareto',
            'boxWhisker',
          ],
          description: 'Type',
        },
        categories: {
          type: 'array',
          items: { type: 'string' },
          description: 'Categories',
        },
        series: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              name: { type: 'string' },
              values: { type: 'array', items: { type: 'number' } },
            },
            required: ['name', 'values'],
          },
          description: 'Series (name, values)',
        },
        dataSource: {
          type: 'string',
          enum: ['user', 'document', 'search', 'sample'],
          description:
            "Series provenance: 'user'/'document'/'search'/'sample' ('search' needs web_search; 'sample' disclose)",
        },
        colorScheme: {
          type: 'string',
          description: 'default/colorful/colorful2/mono-accent1..6',
        },
        title: { type: 'string' },
        legendPos: {
          type: 'string',
          enum: ['b', 't', 'r', 'l', 'none'],
          description: 'Legend',
        },
        dataLabels: { type: 'boolean' },
        gridlines: { type: 'boolean' },
        switchRowCol: {
          type: 'boolean',
          description: 'Switch rows/cols',
        },
      },
      required: ['slideIndex', 'sourceId'],
    },
  },
  {
    name: 'apply_ops',
    description:
      '[Canonical edit surface] Apply a list of ops as ONE atomic transaction by default (any failure rolls all back); dry_run validates without changing the deck. The tool for every edit without a dedicated tool (elements, fill/stroke, transforms, delete, z-order, grouping, crop, opacity, effects, links, tables, background, notes, page delete/move/duplicate, transitions, sections, theme) and for batches; for one-page layout math prefer execute_slide_script.\n' +
      'Addressing: every op takes target:{slide, el?} — slide 0-based or durable "s_<n>"; el = element id from outline/read_slide (e_* durable). Group children: target.el + group:"<group id>".\n' +
      'Units are document-space EMU; read_slide reports "1 px = N EMU" (convert with it; 9525 only for standard 16:9). Sizes are pt. setText on an existing element: runs with only text inherit original formatting — omit fontSize/color/fontFamily unless asked. Op names, fields, signatures and examples are in load_guide (a failing op returns its signature). addChart takes dataSource user/document/search/sample ("search" needs web_search).',
    inputSchema: {
      type: 'object',
      properties: {
        ops: {
          type: 'array',
          items: { type: 'object' },
          description: 'The op list, applied in order as one transaction (at most 50)',
        },
        dry_run: { type: 'boolean', description: 'Validate the plan only; the deck is untouched' },
        isolation: {
          type: 'string',
          enum: ['atomic', 'per_op'],
          description: 'atomic (default): all-or-nothing. per_op: independent ops, failures skip.',
        },
      },
      required: ['ops'],
    },
  },
  {
    name: 'load_guide',
    description:
      'Load op docs (fields/signatures/examples) or workflow guides. Call before an unfamiliar op group or a complex new deck/script.\n' +
      slideGuideCatalog(),
    inputSchema: {
      type: 'object',
      properties: {
        guides: {
          type: 'array',
          items: { type: 'string', enum: [...OP_GROUPS, ...SLIDES_WORKFLOW_GUIDE_IDS] },
          description: 'Guide names to load, e.g. ["element","slide"] or ["create"]',
        },
      },
      required: ['guides'],
    },
  },
]

/** Collect readable text of nodes (including nested group children); returns a list of [sourceId, type, text] */
/** Find one node by id in the node tree (including groups). */
function findNodeById(nodes: RenderNode[], id: string): RenderNode | undefined {
  for (const n of nodes) {
    if (n.sourceId === id || n.durableId === id) return n
    if (n.type === 'group') {
      const hit = findNodeById(n.children, id)
      if (hit) return hit
    }
  }
  return undefined
}

/**
 * Editable context of an element: a top-level node, or a direct child of a top-level group
 * (with groupId + the group's absolute origin for abs↔group-local px conversion — child render
 * boxes are group-local, matching the in-group edit IPCs). Deeper nesting returns {nested:true}:
 * the main process patches one level only, so those stay read-only until ungrouped.
 */
type EditTarget =
  { node: RenderNode; groupId?: string; groupOrigin?: { x: number; y: number } } | { nested: true }
function resolveEditTarget(slide: RenderSlide, sourceId: string): EditTarget | null {
  const matches = (n: RenderNode) => n.sourceId === sourceId || n.durableId === sourceId
  for (const n of slide.nodes) {
    if (matches(n)) return { node: n }
    if (n.type === 'group') {
      const g = n as GroupRenderNode
      const child = g.children.find(matches)
      if (child)
        return {
          node: child,
          groupId: n.sourceId,
          groupOrigin: { x: Math.round(n.box.x), y: Math.round(n.box.y) },
        }
      if (findNodeById(g.children, sourceId)) return { nested: true }
    }
  }
  return null
}

function chartInGroup(
  slide: RenderSlide,
  ref: string,
): { sourceId: string; groupId: string } | null {
  for (const top of slide.nodes) {
    if (top.type !== 'group' || top.smartArt) continue
    const walk = (nodes: RenderNode[]): RenderNode | undefined => {
      for (const n of nodes) {
        if (n.sourceId === ref || n.durableId === ref) return n
        const below = n.type === 'group' ? walk(n.children) : undefined
        if (below) return below
      }
      return undefined
    }
    const hit = walk(top.children)
    if (hit) return hit.type === 'chart' ? { sourceId: hit.sourceId, groupId: top.sourceId } : null
  }
  return null
}

/** Editable element ids of a slide (locked layout decorations excluded), with short text hints. */
function availableIdList(slide: RenderSlide, withText = false): string {
  return collectNodeInfos(slide.nodes)
    .filter((n) => !n.locked)
    .map((n) => (withText && n.text?.trim() ? `${n.id} ("${preview(n.text, 12)}")` : n.id))
    .join(', ')
}

/**
 * Shared not-found / nested-in-subgroup error text for element-targeting tools. Guided: the
 * not-found branch lists the ids that DO exist — models self-correct from the list, but
 * blind-retry a bare "not found".
 */
function targetError(
  target: EditTarget | null,
  sourceId: string,
  pageNo: number,
  slide?: RenderSlide,
): string | null {
  if (!target) {
    const avail = slide ? ` Elements on this page: [${availableIdList(slide)}].` : ''
    return `Element ${sourceId} not found on page ${pageNo}.${avail} (e_* ids are durable across edits/saves; call read_slide when in doubt)`
  }
  if ('nested' in target)
    return `Element ${sourceId} is nested inside a sub-group; ungroup the outer group first (apply_ops ungroupElement), or edit the sub-group as a whole`
  return null
}

/** Element info shared by outline/read_slide/edit scripts (includes absolute geometry; locked = layout decoration, read-only). */
type NodeInfo = LayoutScriptElement

/**
 * The element's text as the model reads it.
 *
 * Delegates to `textForModel`, which substitutes a withheld span for its marker.
 * `forDisplay` defaults to false, so this whole file gets the redacted view
 * without having to know withholding exists; the reader's own find-and-replace
 * asks for the raw words explicitly.
 */
function nodeText(n: RenderNode, forDisplay = false): string {
  return textForModel(n, forDisplay)
}

/** Max font size of the text (pt, converted back from px); returns undefined when there is no text. */
function nodeMaxFontPt(n: RenderNode): number | undefined {
  if (n.type !== 'shape' && n.type !== 'text') return undefined
  let maxPx = 0
  for (const line of (n as ShapeRenderNode).text?.lines ?? []) {
    for (const r of line.runs) if (r.fontSizePx > maxPx) maxPx = r.fontSizePx
  }
  return maxPx > 0 ? Math.round((maxPx * 72) / 96) : undefined
}

/** Normalize a render color to #RRGGBB (strips alpha); undefined when not a hex color. */
function hex6(color: string | undefined): string | undefined {
  if (!color) return undefined
  const m = /^#([0-9a-fA-F]{6})/.exec(color.trim())
  return m ? `#${m[1].toUpperCase()}` : undefined
}

/** Dominant text color = the run color covering the most characters (bullets excluded). */
function dominantTextColor(n: RenderNode): string | undefined {
  if (n.type !== 'shape' && n.type !== 'text') return undefined
  const weight = new Map<string, number>()
  for (const line of (n as ShapeRenderNode).text?.lines ?? []) {
    for (const r of line.runs) {
      if (r.isBullet) continue
      const c = hex6(r.color)
      if (c) weight.set(c, (weight.get(c) ?? 0) + r.text.length)
    }
  }
  let best: string | undefined
  let max = 0
  for (const [c, w] of weight) {
    if (w > max) {
      best = c
      max = w
    }
  }
  return best
}

/** Readable colors of a node (solid fill / dominant text color / stroke); pictures only expose stroke. */
function nodeColors(n: RenderNode): Pick<NodeInfo, 'fill' | 'textColor' | 'strokeColor'> {
  const out: Pick<NodeInfo, 'fill' | 'textColor' | 'strokeColor'> = {}
  if (n.type === 'shape' || n.type === 'text') {
    const s = n as ShapeRenderNode
    if (s.fill.kind === 'solid') {
      const c = hex6(s.fill.color)
      if (c) out.fill = c
    }
    const stroke = hex6(s.stroke?.color)
    if (stroke) out.strokeColor = stroke
    const text = dominantTextColor(n)
    if (text) out.textColor = text
  } else if (n.type === 'picture') {
    const stroke = hex6((n as PictureRenderNode).stroke?.color)
    if (stroke) out.strokeColor = stroke
  }
  return out
}

/**
 * Collect node info (including nested group children). A child's box is in group-local
 * coordinates (ext/chExt scaling already baked into geometry at build time); here we add the
 * group offset to convert to absolute coordinates and set the inGroup flag. Direct children of a
 * top-level group also carry groupId (editable via the in-group pipeline); deeper nesting stays
 * read-only (the main process patches one level only).
 */
function collectNodeInfos(
  nodes: RenderNode[],
  ox = 0,
  oy = 0,
  parent?: { id: string; topLevel: boolean },
): NodeInfo[] {
  const out: NodeInfo[] = []
  for (const n of nodes) {
    const b = n.box
    const abs = {
      x: Math.round(ox + b.x),
      y: Math.round(oy + b.y),
      w: Math.round(b.w),
      h: Math.round(b.h),
    }
    const base: NodeInfo = {
      // Durable id when the element's bytes carry one — survives regenerate/
      // ungroup/save, so the AI can keep addressing across turns
      id: n.durableId ?? n.sourceId,
      type: n.type,
      text: nodeText(n),
      ...abs,
      rotation: b.rotationDeg,
      ...(parent ? { inGroup: true } : {}),
      ...(parent?.topLevel ? { groupId: parent.id } : {}),
      ...(n.decoration ? { locked: true } : {}),
      ...nodeColors(n),
    }
    const fontPt = nodeMaxFontPt(n)
    if (fontPt !== undefined) base.fontSizePt = fontPt
    out.push(base)
    if (n.type === 'group') {
      const g = n as GroupRenderNode
      out.push(
        ...collectNodeInfos(g.children, abs.x, abs.y, {
          id: n.durableId ?? n.sourceId,
          topLevel: !parent,
        }),
      )
    }
  }
  return out
}

function preview(text: string, max = 50): string {
  const flat = text.replace(/\n/g, ' / ')
  return flat.length > max ? `${flat.slice(0, max)}…` : flat
}

/** An existing slide as a neighbor: its first text stands in for the title. */
function slideAsNeighbor(slide: RenderSlide | undefined): NeighborPage | undefined {
  const title = slide && collectNodeInfos(slide.nodes).find((n) => n.text?.trim())?.text
  return title ? { title: preview(title.trim(), 80) } : undefined
}

/** What a generated picture is told of the deck it is for: its palette and the look in words. */
function pictureLook(styleSkill: string | undefined): string {
  let style: { colors?: Record<string, unknown>; language?: unknown }
  try {
    style = JSON.parse(styleSkill ?? '')
  } catch {
    return ''
  }
  const hex = (name: string) => {
    const v = style.colors?.[name]
    return typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v) ? `${name} ${v}` : []
  }
  const palette = ['background', 'text', 'accent1', 'accent2'].flatMap(hex).join(', ')
  // the paragraph ends with the page frame in numbers, which a picture has no use for
  const words = typeof style.language === 'string' ? style.language.trim().slice(0, 400) : ''
  return [
    'The picture is for a presentation slide.',
    palette ? `The deck's palette: ${palette}.` : '',
    words ? `The deck's look: ${words}` : '',
  ]
    .filter(Boolean)
    .join(' ')
}

/** Pages passed in instead of a topic, as the material their deck's style is designed from. */
function pagesAsStyleContext(pages: Array<Record<string, unknown>>): string | undefined {
  const lines = pages.flatMap((p, i) => {
    const title = String(p.title ?? '').trim()
    const brief = String(p.brief ?? '').trim()
    return title || brief ? [`${i + 1}. ${title}${brief ? `: ${preview(brief, 240)}` : ''}`] : []
  })
  return lines.length ? `The pages of this deck:\n${lines.join('\n')}`.slice(0, 8000) : undefined
}

function plannedNeighbor(p: Record<string, unknown> | undefined): NeighborPage | undefined {
  const title = String(p?.title ?? '').trim()
  if (!title) return undefined
  const type = String(p?.type ?? '').trim()
  const brief = String(p?.brief ?? '').trim()
  return { title, ...(type ? { type } : {}), ...(brief ? { brief } : {}) }
}

/**
 * The style, topic and hook the open deck was generated with: this conversation's
 * when it generated the deck, otherwise what the deck's sidecar kept.
 */
async function deckStyleOf(
  access: DeckAccess,
  state: SkillState | undefined,
): Promise<{ styleSkill: string; topic?: string; coreHook?: string } | null> {
  if (state?.lastStyleSkill)
    return {
      styleSkill: state.lastStyleSkill,
      ...(state.lastTopic ? { topic: state.lastTopic } : {}),
      ...(state.lastCoreHook ? { coreHook: state.lastCoreHook } : {}),
    }
  try {
    return (await access.loadSidecar?.()) ?? null
  } catch {
    return null
  }
}

/** How much of a media analysis one tool result carries; the rest is read with `offset`. */
const MEDIA_ANALYSIS_CHUNK_CHARS = 24_000

function buildDeckOutline(slides: RenderSlide[], current: number, selectedIds: string[]): string {
  const canvas = slides[0] ? `Canvas ${slides[0].widthPx}×${slides[0].heightPx}px.` : ''
  const lines: string[] = [
    `The presentation has ${slides.length} pages; page ${current + 1} is currently shown. ${canvas}`,
    `(Page order is the current actual order and may differ from generation time or earlier conversation; the user's "page N" refers to this outline)`,
  ]
  if (selectedIds.length > 0) {
    const currentSlide = slides[current]
    const selectedRefs = selectedIds.map((id) => {
      const node = currentSlide ? findNodeById(currentSlide.nodes, id) : undefined
      return node?.durableId ?? node?.sourceId ?? id
    })
    lines.push(`User selected elements: ${selectedRefs.join(', ')}`)
  }
  slides.forEach((slide, i) => {
    lines.push(`Page ${i + 1} (slideIndex=${i}):`)
    const infos = collectNodeInfos(slide.nodes)
    const fillCount = new Map<string, number>()
    for (const n of infos) {
      if (n.fill) fillCount.set(n.fill, (fillCount.get(n.fill) ?? 0) + 1)
    }
    const mainFills = [...fillCount.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 3)
      .map(([c, count]) => (count > 1 ? `${c}×${count}` : c))
    if (mainFills.length > 0) lines.push(`  main fills: ${mainFills.join(' ')}`)
    for (const n of infos) {
      lines.push(`  - ${n.id} | ${n.type}${n.text ? ` | "${preview(n.text)}"` : ''}`)
    }
  })
  lines.push('(Use read_slide to see element positions/sizes/colors)')
  return lines.join('\n')
}

/**
 * Element inventory of one slide as read_slide reports it (ids + geometry + colors + text).
 * Shared by the read_slide tool and the post-generation layout QC pass (slide-qc.ts), so the
 * QC model maps screenshot pixels back to the same ids/coordinates the edit tools accept.
 */
export function formatSlideDump(slide: RenderSlide): string {
  const infos = collectNodeInfos(slide.nodes)
  const parts = infos.map((n) => {
    const flags = [
      n.groupId
        ? `in group ${n.groupId} (directly editable)`
        : n.inGroup
          ? 'nested in a sub-group (read-only; apply_ops ungroupElement on the outer group to edit)'
          : '',
      n.locked ? 'layout decoration (read-only)' : '',
    ]
      .filter(Boolean)
      .join(' ')
    const rot = n.rotation ? ` rotation ${Math.round(n.rotation)}°` : ''
    const font = n.fontSizePt ? ` font ${n.fontSizePt}pt` : ''
    const colors = [
      n.fill ? `fill${n.fill}` : '',
      n.textColor ? `text${n.textColor}` : '',
      n.strokeColor ? `stroke${n.strokeColor}` : '',
    ]
      .filter(Boolean)
      .join(' ')
    const head = `${n.id} | ${n.type}${flags ? ` | ${flags}` : ''} | pos(${n.x},${n.y}) size ${n.w}×${n.h}${rot}${font}${colors ? ` | ${colors}` : ''}`
    return n.text ? `${head}\n${n.text}` : `${head} | (no text)`
  })
  const colorlessTypes = [
    ...new Set(
      infos
        .filter((n) => !n.fill && !n.textColor && !n.strokeColor)
        .filter((n) => n.type === 'picture' || n.type === 'chart')
        .map((n) => n.type),
    ),
  ]
  const colorNote = colorlessTypes.length
    ? `\n(${colorlessTypes.join('/')} colors not available)`
    : ''
  // Report the real px→EMU factor: render px carry the viewport scale, so ×9525 only
  // holds for decks whose baseline width is exactly the fit width (standard 16:9 at 1280).
  const pxToEmu = +(9525 / slide.scale).toFixed(2)
  return `Canvas ${slide.widthPx}×${slide.heightPx}px (1 px = ${pxToEmu} EMU)\n${parts.join('\n---\n') || '(no elements on this page)'}${colorNote}`
}

/** tools that need a media provider: Genspark login + cloud tools, or a BYOK media key in Settings */
function hiddenMediaTools(access: DeckAccess): Set<string> {
  const hidden = new Set<string>()
  if (access.imageGenAvailable?.() === false) hidden.add('generate_image')
  if (access.mediaAnalysisAvailable?.() === false) hidden.add('analyze_media')
  return hidden
}

function mediaToolsOffNote(hidden: Set<string>): string {
  if (hidden.size === 0) return ''
  const plural = hidden.size > 1
  return `\n\nNote: ${[...hidden].join(' and ')} ${plural ? 'are' : 'is'} currently unavailable (no image/media provider: signed out of Genspark or cloud tools off, and no media API key in Settings). Do not call or promise ${plural ? 'them' : 'it'}; for imagery use image_search + insert_web_image instead.`
}

/** Catalog shown in load_guide: op guide groups plus the on-demand workflow guides. */
function slideGuideCatalog(): string {
  return `Op groups: ${OP_GROUPS.join(', ')}. Workflow guides: ${Object.keys(SLIDES_WORKFLOW_GUIDES).join(', ')} (create = generation workflow; edit_script = script syntax/examples; media = image/media rules; data = chart/table design rules; print_style = print/replace/templates).`
}

function slideGuide(id: string): string | undefined {
  return opGuide(id) ?? slidesWorkflowGuide(id)
}

export interface SlidesSkill extends AgentSkill {
  executeIntent(
    intent: string,
    routed?: DecisionRouteResult,
    params?: Record<string, unknown>,
  ): Promise<DecisionSkillExecution>
}

/** Editable elements selected on the current page, in script-els id form. */
function selectedEditElements(access: DeckAccess): LayoutScriptElement[] {
  const slide = access.getSlides()[access.getCurrent()]
  if (!slide) return []
  const wanted = new Set<string>()
  for (const id of access.getSelectedIds()) {
    const node = findNodeById(slide.nodes, id)
    if (node) wanted.add(node.durableId ?? node.sourceId)
  }
  if (wanted.size === 0) return []
  return collectNodeInfos(slide.nodes).filter((e) => wanted.has(e.id))
}

export function createSlidesSkill(access: DeckAccess): SlidesSkill {
  // The generation pipeline was already used in this conversation → later calls without an explicit mode default to append.
  /**
   * Every label withheld anywhere in the deck, in first-seen order.
   *
   * Read from the render tree the tools already use, so the instruction and the
   * text the model is shown cannot disagree about what is withheld.
   */
  function deckRedactLabels(access: DeckAccess): string[] {
    const seen = new Set<string>()
    for (const slide of access.getSlides()) {
      for (const label of redactLabelsOf(slide)) seen.add(label)
    }
    return [...seen]
  }

  // Safety net for when the AI ignores the "pass all pages at once" constraint: separate calls no longer overwrite each other (P0-1).
  const state: SkillState = {}
  return {
    id: 'slides',
    // live like tools: the off-note overrides the prose that still mentions the hidden tools
    get systemPrompt() {
      // The system prompt is the fixed core (<=2k). Live state and per-turn
      // notes go through buildContext so the system prefix stays small.
      return systemPrompt
    },
    // live view: the predicates are re-read before every model request
    get tools() {
      const hidden = hiddenMediaTools(access)
      return hidden.size ? TOOLS.filter((t) => !hidden.has(t.name)) : TOOLS
    },
    buildContext: () => {
      const outline = `<deck outline>\n${buildDeckOutline(access.getSlides(), access.getCurrent(), access.getSelectedIds())}\n</deck outline>`
      const progress = buildProgressNote(state)
      const mediaNote = mediaToolsOffNote(hiddenMediaTools(access))
      // spans the reader withheld are named here, from the live deck, so the
      // model can see the marker exists and write around it. A deck with none
      // pays nothing and is not told to look for markers that are not there.
      const labels = deckRedactLabels(access)
      const redact = labels.length > 0 ? `\n\n${placeholderInstruction(labels)}` : ''
      return `${outline}${progress ? `\n${progress}` : ''}${mediaNote}${redact}`
    },
    executeTool: (call, signal) => executeTool(access, call, state, signal),
    executeIntent: (intent, routed, params) =>
      executeSlidesIntent({
        intent,
        ...(routed ? { routed } : {}),
        ...(params ? { params } : {}),
        ...(access.decisionEnabled ? { decisionEnabled: access.decisionEnabled } : {}),
        ...(access.decisionShadow ? { decisionShadow: access.decisionShadow } : {}),
        slides: () => access.getSlides(),
        current: () => access.getCurrent(),
        selectedElements: () => selectedEditElements(access),
        runTool: (name, input) => executeTool(access, { id: 'decide-skill', name, input }, state),
      }),
  }
}

interface SkillState {
  /** Media analyses of this conversation by request, so a long one is paged without analyzing again */
  mediaAnalyses?: Map<string, string>
  /** A web_search ran in this conversation — unlocks dataSource:'search' in the figure gate */
  webSearched?: boolean
  /** Number of pages the most recent generate_deck planned, used by the progress checklist to remind the AI to finish */
  plannedPages?: number
  /** Pages that generate_deck was asked for and could not plan; the checklist keeps asking for them */
  unplannedPages?: number
  /** Their titles (order = page order), used to name unfinished pages in the checklist */
  plannedTitles?: string[]
  /** Whether each planned page has been generated (aligned with plannedTitles) — names unfinished pages accurately even when a middle page fails */
  pageDone?: boolean[]
  /** Style Skill produced by the most recent generate_deck (used by save_style_template) */
  lastStyleSkill?: string
  /** Topic of the most recent generate_deck (used by save_style_template) */
  lastTopic?: string
  /** Core hook of the most recent generate_deck, for a slide regenerated later */
  lastCoreHook?: string
}

/**
 * Build the generation progress checklist text — injected to the AI each turn via buildContext
 * so it "sees" which pages are still missing, a mechanical reminder to finish (rather than a
 * one-shot prompt constraint). Returns an empty string when there is no plan.
 */
function buildProgressNote(state?: SkillState): string {
  if (!state || !state.plannedPages) return ''
  const planned = state.plannedPages
  const flags = state.pageDone ?? new Array(planned).fill(false)
  const done = flags.filter(Boolean).length
  const titles = state.plannedTitles ?? []
  if (done >= planned && state.unplannedPages) {
    return `<generation-progress>\n⚠️ Incomplete: the ${planned} pages planned are generated, but ${state.unplannedPages} more were asked for and never planned.\nAdd them now with generate_deck(pages: a brief for each missing page, insert_mode:"append"); do not stop and do not substitute native tools.\n</generation-progress>`
  }
  if (done >= planned) {
    return `<generation-progress>\n✅ Complete: ${planned} pages planned, all generated (${done} pages).\n</generation-progress>`
  }
  // Name unfinished pages one by one from pageDone (page numbers stay accurate when a middle page fails)
  const remaining: string[] = []
  let omitted = 0
  for (let i = 0; i < planned; i++) {
    if (flags[i]) continue
    if (remaining.length < MAX_PROGRESS_NOTE_PAGES) {
      remaining.push(`page ${i + 1}${titles[i] ? ` "${titles[i]}"` : ''}`)
    } else omitted++
  }
  if (omitted > 0) remaining.push(`and ${omitted} more`)
  return (
    `<generation-progress>\n` +
    `⚠️ Incomplete: ${planned} pages planned, ${done} generated, ${planned - done} still missing.\n` +
    `Unfinished: ${remaining.join(', ')}.\n` +
    (state.unplannedPages
      ? `${state.unplannedPages} more pages were asked for and never planned: add them too.\n`
      : '') +
    `Immediately fill in the unfinished pages above with generate_deck(pages: briefs for the missing pages, insert_mode:"append"); do not stop and do not substitute native tools.\n` +
    `</generation-progress>`
  )
}

const fail = (summary: string, output: string) => ({
  output,
  isError: true,
  mutated: false,
  summary,
})

// ── Figure-provenance gate ────────────────────────────────────
// Prompt rules ("search before writing data") did not stop invented numbers being
// delivered as fact, so provenance is enforced at the tool layer: chart data and
// data-dense briefs must declare a dataSource, 'search' is only accepted after a
// real web_search in this conversation, and 'sample' figures must be disclosed.

/** Specific figures: percentages, money, magnitude units, decimals — not bare years/counts */
const SPECIFIC_FIGURE_RE =
  /\d[\d,.]*\s*(?:%|％|亿|萬|万|兆|billion|million|\bbn\b|\bmn\b)|[¥￥$€£]\s*\d|\d+\.\d+/g

function countSpecificFigures(text: string): number {
  return text.match(SPECIFIC_FIGURE_RE)?.length ?? 0
}

/**
 * Returns an error message when the declared dataSource does not justify the figures
 * this call carries, null when the call may proceed.
 */
function dataSourceGateError(call: AgentToolCall, state: SkillState | undefined): string | null {
  return dataSourceGateErrorForInput(call.input, state)
}

/** Same gate over a plain argument object (an apply_ops op carries dataSource as an extra field). */
function dataSourceGateErrorForInput(
  input: Record<string, unknown>,
  state: SkillState | undefined,
): string | null {
  const src = String(input.dataSource ?? '')
  if (src === 'user' || src === 'document' || src === 'sample') return null
  if (src === 'search') {
    if (state?.webSearched) return null
    return (
      "dataSource is 'search' but no web_search has run in this conversation. " +
      'Run web_search first and build the figures from the results (cite them to the user), ' +
      "or declare 'user'/'document' if the figures actually came from the user or this deck."
    )
  }
  return (
    'This call carries specific figures, so dataSource is required: ' +
    "'user' (figures supplied by the user or attachments), 'document' (read from this deck), " +
    "'search' (from web_search results — run it first), or 'sample' (illustrative placeholders; " +
    'you must tell the user they are NOT real data). Never present invented numbers as facts.'
  )
}

/** Appended to a successful tool output when the model declared the figures illustrative. */
const SAMPLE_DATA_NOTE =
  '\nNOTE: dataSource is "sample" — you MUST tell the user these figures are illustrative placeholders, not real data, and offer to research real numbers with web_search.'

/** Append the missing-image report to the tool output: the model learns which pages lack images and how to fix them, instead of silently treating it as success. */
function imageFailNote(fails?: { page: number; url: string }[]): string {
  if (!fails?.length) return ''
  const detail = fails.map((f) => `page ${f.page} (${f.url})`).join(', ')
  return `\n⚠️ Missing images: ${detail} failed to download/convert; those image slots are blank on the page. Re-run image_search with more generic English keywords, pick a working image, patch it onto the page with insert_web_image (slideIndex = page number - 1), then reply to the user.`
}

/**
 * Activity-chip label per op for single-op apply_ops runs, so the panel still
 * reads "Edit text" / "Move element" instead of a bare count now that the
 * dedicated tools are gone. Multi-op batches fall back to the count summary.
 */
const OP_LABEL_KEYS: Record<string, string> = {
  setText: 'aiOpEditText',
  setFont: 'aiOpEditFormat',
  setParagraphFormat: 'aiOpEditFormat',
  setTransform: 'aiOpMoveElement',
  setFill: 'aiOpSetFill',
  setStroke: 'aiOpSetStroke',
  deleteElement: 'aiOpDeleteElement',
  ungroupElement: 'aiOpUngroup',
  setPictureSrcRect: 'aiOpCropImage',
  setPictureOpacity: 'aiOpPictureOpacity',
  setNotes: 'aiOpSpeakerNotes',
  deleteSlide: 'aiOpDeleteSlide',
  setBackground: 'aiOpBackground',
  setTableCell: 'aiOpEditTable',
  tableStructure: 'aiOpTableStructure',
  tableMerge: 'aiOpTableStructure',
  setTableStyle: 'aiOpTableStyle',
  duplicateSlide: 'aiOpNewSlide',
  addElement: 'aiOpNewShape',
  addChart: 'aiOpInsertChart',
  addSmartArt: 'aiOpInsertSmartart',
  addTable: 'aiOpInsertTable',
}

/** Localized summary for an apply_ops run: the op's label when exactly one op ran, else the count. */
function applyOpsSummary(ops: unknown[], count: number): string {
  if (count === 1 && ops.length === 1) {
    const op = ops[0] as { op?: unknown; kind?: unknown } | null
    const name = typeof op?.op === 'string' ? op.op : ''
    const key =
      name === 'addElement' && op?.kind === 'textbox' ? 'aiOpNewTextbox' : OP_LABEL_KEYS[name]
    if (key) return t(key as Parameters<typeof t>[0])
  }
  return t('aiSumApplyOps', { count })
}

interface OpPreflight {
  /** ops to send over the IPC (AI-layer fields stripped) */
  ops: unknown[]
  /** an addChart declared its figures illustrative — the output must say so */
  sampleData: boolean
}

/**
 * apply_ops runs the same policy gates the dedicated tools run before an op
 * reaches the executor: figure provenance for chart data. `dataSource` is an AI-layer
 * field the registry does not know; it is checked here and stripped before the
 * ops cross the IPC. Malformed entries pass through untouched so the executor
 * returns its own guided error for them.
 */
function preflightOps(
  opsIn: unknown[],
  slides: RenderSlide[],
  state: SkillState | undefined,
): OpPreflight | ReturnType<typeof fail> {
  const ops: unknown[] = []
  let sampleData = false
  for (const [i, raw] of opsIn.entries()) {
    if (
      typeof raw !== 'object' ||
      raw === null ||
      typeof (raw as { op?: unknown }).op !== 'string'
    ) {
      ops.push(raw)
      continue
    }
    const op = { ...(raw as Record<string, unknown>) }
    const name = op.op as string
    // A span withheld from the model is a mark over real words, so an edit that
    // rewrites or drops those words costs the reader data they chose to keep.
    // Checked here, before anything is dispatched — apply_ops is atomic, so a
    // refusal leaves the deck exactly as it was.
    const guard = redactGuardFor(op, slides)
    if (guard) {
      return fail(t('aiFailApplyOps'), `ops[${i}] ${name}: ${guard.reason}`)
    }
    if (name === 'addChart') {
      const gateErr = dataSourceGateErrorForInput(op, state)
      if (gateErr) return fail(t('aiFailApplyOps'), `ops[${i}] ${name}: ${gateErr}`)
      if (op.dataSource === 'sample') sampleData = true
      delete op.dataSource
    }
    ops.push(op)
  }
  return { ops, sampleData }
}

/**
 * Layout audit of the pages a transaction touched (numeric slide prefixes of
 * the journal echo), capped so a deck-wide batch does not flood the reply.
 * Empty when every audited page passes.
 */
function auditTouchedPages(
  records: Array<{ target?: string }> | undefined,
  slides: RenderSlide[],
): string {
  const pages = new Set<number>()
  for (const rec of records ?? []) {
    const prefix = rec.target?.split('/')[0] ?? ''
    if (/^\d+$/.test(prefix)) {
      const idx = Number(prefix)
      if (slides[idx]) pages.add(idx)
    }
    if (pages.size >= 4) break
  }
  const failing = [...pages]
    .sort((a, b) => a - b)
    .map((idx) => ({ page: idx + 1, issues: auditSlideLayout(slides[idx]!) }))
    .filter((a) => a.issues.length > 0)
  if (failing.length === 0) return ''
  return (
    `\n<layout-audit>⚠️ Found issue(s) on ${failing.length} page(s):\n` +
    failing.map((a) => `page ${a.page}:\n${a.issues.map((s) => `- ${s}`).join('\n')}`).join('\n') +
    '\n→ Fix issues your edit caused before replying: execute_slide_script on the affected page (it reads live geometry) or another apply_ops with setTransform; at most 2 fix rounds. Issues that already existed and that you did not touch are for your judgment only — do not report them to the user, and never quote element ids in the reply.\n</layout-audit>'
  )
}

async function executeTool(
  access: DeckAccess,
  call: AgentToolCall,
  state?: SkillState,
  signal?: AbortSignal,
) {
  const slides = access.getSlides()
  switch (call.name) {
    case 'read_slide': {
      const idx = Number(call.input.slideIndex)
      const slide = slides[idx]
      if (!slide)
        return fail(t('aiFailReadSlide'), `slideIndex out of range (0-${slides.length - 1})`)
      return {
        output: formatSlideDump(slide),
        mutated: false,
        summary: t('aiSumReadSlide', { n: idx + 1 }),
      }
    }

    case 'execute_layout_script':
    case 'execute_slide_script': {
      const idx = Number(call.input.slideIndex)
      const slide = slides[idx]
      if (!slide) return fail(t('aiFailScript'), `slideIndex out of range (0-${slides.length - 1})`)
      const code = String(call.input.code ?? '').trim()
      if (!code) return fail(t('aiFailScript'), 'code must not be empty')
      const infos = collectNodeInfos(slide.nodes)
      const r = runLayoutScript(code, infos, { w: slide.widthPx, h: slide.heightPx })
      const logsStr = r.logs.length ? `\nlog output:\n${r.logs.join('\n')}` : ''
      if (r.error) {
        return fail(
          t('aiFailScript'),
          `Script execution error: ${r.error}${logsStr}\n(You can fix the script and retry; see els for the element list and geometry)`,
        )
      }
      const returnedStr = r.returned !== undefined ? `\nScript returned: ${r.returned}` : ''
      if (r.ops.length === 0 && r.edits.length === 0) {
        return {
          output: `Script finished but called no edit primitives (setBox/moveBy/setText/setStyle/setFill/setStroke); the page was not modified.${returnedStr}${logsStr}`,
          mutated: false,
          summary: t('aiSumScriptNoop', { n: idx + 1 }),
        }
      }
      // ── Dispatch: the whole script is ONE transaction — the collected primitives go
      //   to the main process in a single IPC and apply atomically through the op
      //   executor (any failure rolls the deck back there and returns a guided error).
      const applied = await window.slidesApi.applyEditScript({
        slideIndex: idx,
        fitWidthPx: access.fitWidthPx,
        boxes: r.ops,
        edits: r.edits,
      })
      if (!applied || 'error' in applied) {
        return fail(
          t('aiFailScript'),
          `${applied && 'error' in applied ? applied.error : t('aiErrUnknown')}\n` +
            `The page is unchanged (the script is atomic). Elements on page ${idx + 1}: ` +
            `[${availableIdList(slide, true)}]. Fix the script and resend it whole.${returnedStr}${logsStr}`,
        )
      }
      access.applySlide(idx, applied.slide)
      const counts = { text: 0, style: 0, fill: 0, stroke: 0 }
      for (const e of r.edits) counts[e.kind] += 1
      const parts: string[] = []
      if (r.ops.length > 0) parts.push(`layout ${r.ops.length} element(s)`)
      if (counts.text > 0) parts.push(`text ${counts.text} item(s)`)
      if (counts.style > 0) parts.push(`style ${counts.style} item(s)`)
      if (counts.fill > 0) parts.push(`fill ${counts.fill} item(s)`)
      if (counts.stroke > 0) parts.push(`stroke ${counts.stroke} item(s)`)
      const issues = auditSlideLayout(applied.slide)
      const notesStr = applied.notes?.length ? `\nNote:\n${applied.notes.join('\n')}` : ''
      return {
        output: `Applied the edit script to page ${idx + 1}: ${parts.join(', ')}.${returnedStr}${logsStr}${notesStr}${formatAudit(issues)}`,
        mutated: true,
        summary: t('aiSumScript', { n: idx + 1, count: r.ops.length + r.edits.length }),
      }
    }

    case 'web_search': {
      const query = String(call.input.query ?? '').trim()
      if (!query) return fail(t('aiFailWebSearch'), 'query must not be empty')
      const r = await window.slidesApi.webSearch(query, Number(call.input.maxResults) || 6)
      // a backend failure must not read as "no results" — the model would fabricate conclusions
      if (r.method === 'error') {
        return fail(
          t('aiFailWebSearch'),
          `web search failed (service error, not an empty result — you may retry): ${r.error ?? 'unknown error'}`,
        )
      }
      if (state) state.webSearched = true
      // output for the LLM: title+URL+summary (each summary truncated to 120 chars to stay lean)
      const SNIPPET_MAX = 120
      const lines: string[] = []
      if (r.answer) lines.push(`Direct answer: ${r.answer.slice(0, 300)}\n`)
      r.results.forEach((it, i) => {
        const snip =
          it.snippet.length > SNIPPET_MAX ? it.snippet.slice(0, SNIPPET_MAX) + '…' : it.snippet
        lines.push(`${i + 1}. ${it.title}\n   ${it.url}\n   ${snip}`)
      })
      // display side channel: link list (full title+URL for the UI, not in LLM context)
      const display: ToolDisplay = {
        kind: 'links',
        items: r.results.map((it) => ({ url: it.url, title: it.title })),
      }
      return {
        output: lines.join('\n') || '(no results)',
        mutated: false,
        summary: t('aiSumWebSearch', { query, count: r.results.length }),
        display,
      }
    }

    case 'image_search': {
      const query = String(call.input.query ?? '').trim()
      if (!query) return fail(t('aiFailImageSearch'), 'query must not be empty')
      const r = await window.slidesApi.imageSearch(query, Number(call.input.maxResults) || 8)
      // a backend failure must not read as an empty gallery — the model would fabricate image choices
      if (r.method === 'error') {
        return fail(
          t('aiFailImageSearch'),
          `image search failed (service error, not an empty result — you may retry): ${r.error ?? 'unknown error'}`,
        )
      }
      // output for the LLM: keep the existing format (the LLM needs to read URLs into image_queries; format unchanged)
      const lines = r.images.map(
        (im, i) =>
          `${i + 1}. ${im.title || '(untitled)'} [${im.width ?? '?'}x${im.height ?? '?'}]\n   ${im.imageUrl}`,
      )
      // display side channel: image list (for UI thumbnails, not in LLM context)
      const display: ToolDisplay = {
        kind: 'images',
        items: r.images.map((im) => ({ url: im.imageUrl, title: im.title || undefined })),
      }
      return {
        output: lines.join('\n') || '(no images)',
        mutated: false,
        summary: t('aiSumImageSearch', { query, count: r.images.length }),
        display,
      }
    }

    case 'generate_image': {
      const prompt = String(call.input.prompt ?? '').trim()
      if (!prompt) return fail(t('aiFailGenImage'), 'prompt must not be empty')
      const refs = Array.isArray(call.input.referenceImageUrls)
        ? (call.input.referenceImageUrls as unknown[]).map(String).filter(Boolean)
        : undefined
      const r = await window.slidesApi.generateImage({
        prompt,
        model: call.input.model ? String(call.input.model) : undefined,
        referenceImageUrls: refs,
        aspectRatio: call.input.aspectRatio ? String(call.input.aspectRatio) : undefined,
        transparentBackground: call.input.transparentBackground === true,
      })
      if (!r.url) return fail(t('aiFailGenImage'), r.error ?? 'Generation failed')
      const display: ToolDisplay = {
        kind: 'images',
        items: [{ url: r.url, title: prompt.slice(0, 60) }],
      }
      return {
        output:
          `Image generated, URL: ${r.url}\n` +
          'New imagery: insert it with insert_web_image. If this edits an existing slide picture (e.g. background removal), swap it in place with replace_image instead.',
        mutated: false,
        summary: t('aiSumGenImage', {
          prompt: `${prompt.slice(0, 20)}${prompt.length > 20 ? '…' : ''}`,
        }),
        display,
      }
    }

    case 'analyze_media': {
      const mediaUrls = Array.isArray(call.input.mediaUrls)
        ? (call.input.mediaUrls as unknown[]).map(String).filter(Boolean)
        : []
      const requirements = String(call.input.requirements ?? '').trim()
      if (!mediaUrls.length) return fail(t('aiFailMedia'), 'mediaUrls must not be empty')
      if (!requirements) return fail(t('aiFailMedia'), 'requirements must not be empty')
      const key = JSON.stringify([mediaUrls, requirements])
      let whole = state?.mediaAnalyses?.get(key)
      if (whole === undefined) {
        const r = await window.slidesApi.analyzeMedia({ mediaUrls, requirements })
        if (!r.text) return fail(t('aiFailMedia'), r.error ?? 'Analysis failed')
        whole = r.text
        if (state) (state.mediaAnalyses ??= new Map()).set(key, whole)
      }
      const offset = Math.min(Math.max(0, Number(call.input.offset) || 0), whole.length)
      const end = Math.min(whole.length, offset + MEDIA_ANALYSIS_CHUNK_CHARS)
      const paged = offset > 0 || end < whole.length
      const text = paged
        ? `Analysis, total characters ${whole.length}, this slice ${offset}-${end}${end < whole.length ? ` (not finished, continue with offset=${end})` : ''}\n${whole.slice(offset, end)}`
        : whole
      return {
        output: text,
        mutated: false,
        summary: t('aiSumParseMedia', { count: mediaUrls.length }),
      }
    }

    case 'insert_web_image': {
      const idx = Number(call.input.slideIndex)
      if (!slides[idx])
        return fail(t('aiFailInsertImage'), `slideIndex out of range (0-${slides.length - 1})`)
      const url = String(call.input.url ?? '')
      const attachmentName = attachmentRefName(url)
      let payload: { url: string } | { base64: string; ext: string }
      if (attachmentName != null) {
        if (!access.resolveAttachmentImage)
          return fail(t('aiFailInsertImage'), 'Attachment embedding is unavailable here')
        const resolved = await access.resolveAttachmentImage(attachmentName)
        if (!resolved.ok) return fail(t('aiFailInsertImage'), resolved.error)
        payload = { base64: resolved.base64, ext: resolved.ext }
      } else {
        // file:// = a BYOK-generated image in the local store (the main process only resolves its own files)
        if (!/^(https?|file):\/\//.test(url)) return fail(t('aiFailInsertImage'), 'Invalid url')
        payload = { url }
      }
      const r = await window.slidesApi.insertImageUrl({
        slideIndex: idx,
        ...payload,
        xPx: Number(call.input.x),
        yPx: Number(call.input.y),
        wPx: Number(call.input.w),
        hPx: Number(call.input.h),
        fitWidthPx: access.fitWidthPx,
      })
      if (!r)
        return fail(
          t('aiFailInsertImage'),
          'Download or insertion failed (the image may be inaccessible)',
        )
      access.applySlide(idx, r.slide)
      return {
        output: `Inserted the image on page ${idx + 1}, element id=${r.sourceId}.`,
        mutated: true,
        summary: t('aiSumInsertImage', { n: idx + 1 }),
      }
    }

    case 'replace_image': {
      const idx = Number(call.input.slideIndex)
      const sourceId = String(call.input.sourceId ?? '')
      const failKey = 'aiFailReplaceImage' as const
      const slide = slides[idx]
      if (!slide) return fail(t(failKey), `slideIndex out of range (0-${slides.length - 1})`)
      const target = resolveEditTarget(slide, sourceId)
      const terr = targetError(target, sourceId, idx + 1, slides[idx])
      if (terr || !target || 'nested' in target) return fail(t(failKey), terr!)
      if (target.node.type !== 'picture')
        return fail(t(failKey), `Element ${sourceId} is not a picture (type: ${target.node.type})`)
      if (target.groupId)
        return fail(
          t(failKey),
          `Element ${sourceId} is inside a group; this tool only supports top-level pictures — ungroup it first (apply_ops ungroupElement)`,
        )

      const url = String(call.input.url ?? '')
      const attachmentName = attachmentRefName(url)
      let payload: { url: string } | { base64: string; ext: string }
      if (attachmentName != null) {
        if (!access.resolveAttachmentImage)
          return fail(t(failKey), 'Attachment embedding is unavailable here')
        const resolved = await access.resolveAttachmentImage(attachmentName)
        if (!resolved.ok) return fail(t(failKey), resolved.error)
        payload = { base64: resolved.base64, ext: resolved.ext }
      } else {
        if (!/^(https?|file):\/\//.test(url)) return fail(t(failKey), 'Invalid url')
        payload = { url }
      }
      const updated = await window.slidesApi.replacePictureUrl({
        slideIndex: idx,
        sourceId,
        ...payload,
        ...(call.input.keepCrop ? { keepSrcRect: true } : {}),
      })
      if (!updated)
        return fail(
          t(failKey),
          'Replacement failed (the image may be inaccessible, or the element is not a replaceable picture)',
        )
      access.applySlide(idx, updated)
      return {
        output: `Replaced the image of picture ${sourceId} on page ${idx + 1} in place (frame/z-order/effects kept).`,
        mutated: true,
        summary: t('aiSumReplaceImage', { n: idx + 1 }),
      }
    }

    case 'ask_clarification': {
      if (!access.askClarification)
        return fail(
          t('aiFailClarify'),
          'The current environment does not support questionnaire cards',
        )
      const raw = Array.isArray(call.input.questions) ? call.input.questions : []
      const questions: ClarifyQuestion[] = raw
        .map((q: Record<string, unknown>, i: number) => ({
          id: String(q.id ?? `q${i + 1}`),
          label: String(q.label ?? ''),
          description: q.description ? String(q.description) : undefined,
          options: Array.isArray(q.options)
            ? q.options.map(clarifyOptionText).filter(Boolean).slice(0, 5)
            : [],
          multi: !!q.multi,
        }))
        .filter((q) => q.label && q.options.length > 0)
      if (questions.length === 0)
        return fail(
          t('aiFailClarify'),
          'questions must be non-empty and every question needs options',
        )
      const r = await access.askClarification(questions)
      if (r.cancelled) {
        return {
          output: 'The user skipped the questionnaire. Generate directly with generate_deck.',
          mutated: false,
          summary: t('aiSumClarifySkipped'),
        }
      }
      return {
        output: `User questionnaire answers:\n${r.answers}\nPass them in the context argument of generate_deck as they are, then generate.`,
        mutated: false,
        summary: t('aiSumClarifyDone'),
      }
    }

    case 'regenerate_slide': {
      const idx = Number(call.input.slideIndex)
      if (!slides[idx])
        return fail(t('aiFailRegen'), `slideIndex out of range (0-${slides.length - 1})`)
      if (!access.regenerateSlide || !access.generatePageLocal)
        return fail(
          t('aiFailRegen'),
          'The current environment does not support the page-redo pipeline',
        )
      const brief = String(call.input.brief ?? '').trim()
      if (!brief) return fail(t('aiFailRegen'), 'brief must not be empty')
      // Figure-provenance gate
      if (countSpecificFigures(`${String(call.input.title ?? '')}\n${brief}`) >= 2) {
        const gateErr = dataSourceGateError(call, state)
        if (gateErr) return fail(t('aiFailRegen'), gateErr)
      }
      const regenImages = Array.isArray(call.input.image_urls)
        ? (call.input.image_urls as unknown[]).map(String).filter((u) => /^https?:\/\//.test(u))
        : []
      // One call of the page loop, as for a generate_deck page
      let marker: string | null = null
      let genImageFails: string[] = []
      let lastErr = ''
      const deckStyle = await deckStyleOf(access, state)
      const regenPrev = slideAsNeighbor(slides[idx - 1])
      const regenNext = slideAsNeighbor(slides[idx + 1])
      const regenArgs = {
        pageIndex: idx + 1,
        totalPages: slides.length,
        coreHook: deckStyle?.coreHook ?? '',
        ...(deckStyle?.topic ? { topic: deckStyle.topic } : {}),
        style: deckStyle?.styleSkill ?? '',
        title: String(call.input.title ?? ''),
        brief,
        layout: String(call.input.layout ?? ''),
        images: regenImages,
        ...(regenPrev ? { prev: regenPrev } : {}),
        ...(regenNext ? { next: regenNext } : {}),
        ...(await generationCanvas(access)),
        draftAt: idx,
      }
      const res = await access.generatePageLocal(regenArgs)
      if (res.ok && res.marker) {
        marker = res.marker
        if (Array.isArray(res.imageFailures)) genImageFails = res.imageFailures
      } else lastErr = res.error ?? t('aiErrUnknown')
      if (!marker)
        return fail(
          t('aiFailRegen'),
          `Page generation failed: ${lastErr}. This is usually a temporary service error — do not keep calling regenerate_slide in a loop. Instead, make the requested changes in place with execute_slide_script / set_element_* (group children are editable too), or tell the user to retry in a few minutes. The page was not modified.`,
        )
      const r = await access.regenerateSlide(idx, marker)
      if (!r.ok)
        return fail(
          t('aiFailRegen'),
          `${r.error || 'Redo failed'} (the page was not modified; retry once, or edit it in place with execute_slide_script)`,
        )
      const allImageFails = [
        ...(r.imageFailures ?? []),
        ...genImageFails.map((url) => ({ page: idx + 1, url })),
      ]
      return {
        output:
          `Redid page ${idx + 1} in place from the brief (other pages untouched; the user can undo). Fine-tune afterwards with execute_slide_script / set_element_* tools.` +
          imageFailNote(allImageFails.length ? allImageFails : undefined),
        mutated: true,
        summary: t('aiSumRegen', { n: idx + 1 }),
      }
    }

    case 'generate_deck': {
      // ── Self-driven pipeline:
      //   1) Plan: use pages if passed; with topic, the tool plans the outline via LLM (batched recursion over threshold) — fixes missing pages at the input side.
      //   2) Generate: batched concurrent page generation (one retry per page), **each batch lands immediately → frontend shows pages one by one**.
      //      The LLM (app AI transport) writes a slide spec that is built directly into a pptx.
      if (!access.generatePageLocal)
        return fail(
          t('aiFailGenDeck'),
          'No page generation pipeline is available in this environment',
        )
      if (!access.landGeneratedPages)
        return fail(
          t('aiFailGenDeck'),
          'The current environment does not support the page landing pipeline',
        )

      // Hard gate: with unread text attachments present, refuse to generate.
      // The prompt already demands reading them first, but prompt rules alone are not
      // enforcement — this check is, and it is fully computable from the tool-call history.
      {
        const unread = access.unreadTextAttachments?.() ?? []
        if (unread.length > 0) {
          return fail(
            t('aiFailGenDeck'),
            `Text attachment(s) not read yet: ${unread.join(', ')}. Read each one with read_attachment first (paginate long files), then call generate_deck again and pass the key facts you read (names, figures, deals, next steps) in the context argument — deck content must come from the attachments, not generic filler.`,
          )
        }
      }

      // The mode is chosen against what is actually open, never from what the model
      // guessed: an existing deck with content is never replaced silently. Pages passed
      // without a mode go to the end of that deck; a topic-only call must say
      // replace explicitly so an omitted flag cannot throw the open deck away.
      const hasContent = slides.some((s) => s.nodes.length > 0)
      const hasPages = Array.isArray(call.input.pages) && call.input.pages.length > 0
      const requestedMode =
        call.input.insert_mode === 'append'
          ? 'append'
          : call.input.insert_mode === 'replace'
            ? 'replace'
            : undefined
      if (hasContent && !requestedMode && !hasPages)
        return fail(
          t('aiFailGenDeck'),
          'The open deck already has content. Call generate_deck again with insert_mode:"replace" to create a new deck (this replaces the current deck), or insert_mode:"append" (or pass pages without a mode) to add pages to the open deck.',
        )
      // Pages added to a deck with nothing on it and no style on record are a new deck:
      // there is no look to keep. A recorded style means the deck is not new.
      const requestedKept = requestedMode === 'append' ? await deckStyleOf(access, state) : null
      const insertMode: 'replace' | 'append' =
        requestedMode === 'append' || (!requestedMode && hasContent && hasPages)
          ? hasContent || requestedKept
            ? 'append'
            : 'replace'
          : 'replace'
      const kept =
        insertMode === 'append' ? (requestedKept ?? (await deckStyleOf(access, state))) : null
      const { canvasW, canvasH, slideSize } = await generationCanvas(
        access,
        insertMode === 'replace' ? call.input.slide_size : undefined,
      )
      const PLAN_BATCH = 12 // Per-batch planning cap (kept slightly conservative against truncation)
      const IMAGE_LOOKS_AT_ONCE = 3
      const PICTURES_MADE_AT_ONCE = 3
      const PICTURE_WAIT_MS = 180_000
      // Images are opt-in: unless the caller explicitly asked for photos/images
      // (include_images:true), no image search or generation runs by default.
      const includeImages = call.input.include_images === true
      const canGeneratePictures = includeImages && access.generatePicture?.available() === true
      // a search made again after no result suited brings back as many as one look can show
      const IMAGE_SEARCH_AGAIN_MAX = 8
      const GEN_CONCURRENCY = 2 // Pages written at once (opus large output + proxy concurrent streams time out easily; lowered to 2, stability first)

      let coreHook = String(call.input.core_hook ?? '').trim()
      const style = String(call.input.style ?? '').trim()
      // Copies: the URLs found for a page are written onto it, and the call stays in the
      // conversation as the model wrote it. A call rewritten with URLs reads as one that
      // passed them, and the next one makes URLs up
      const pages: Array<Record<string, unknown>> = Array.isArray(call.input.pages)
        ? (call.input.pages as Array<Record<string, unknown>>).map((p) => ({ ...p }))
        : []
      const topic = String(call.input.topic ?? '').trim()
      const context = String(call.input.context ?? '').trim() || undefined
      // Pages the outline plans carry their facts in the brief it wrote from the whole context;
      // only pages passed in directly are sent the context again
      const pageContext = pages.length > 0 ? context : undefined
      const styleTemplateName = String(call.input.style_template ?? '').trim() || undefined

      // Figure-provenance gate: a data-dense request must say where its numbers came from
      {
        const briefText = [
          topic,
          context ?? '',
          ...pages.map((p) => `${String(p.title ?? '')} ${String(p.brief ?? '')}`),
        ].join('\n')
        if (countSpecificFigures(briefText) >= 2) {
          const gateErr = dataSourceGateError(call, state)
          if (gateErr) return fail(t('aiFailGenDeck'), gateErr)
        }
      }

      // ── Step 0: generate the Style Skill independently — one focused LLM call thinking only about the design system, less AI-looking.
      // Prefer the user-passed style as the style preference; without pages, generate a full Style Skill from topic.
      // When full pages+style are passed, respect the user's style (don't regenerate).
      // When style_template is passed, load the template directly and skip Step 0 (no LLM style generation).
      let styleSkill = ''
      let templateSkeleton: LayoutSkeleton | undefined
      if (styleTemplateName && access.loadStyleTemplate) {
        // Preferred: load from a saved template (fail-open: on load failure continue normal generation)
        try {
          const tr = await access.loadStyleTemplate(styleTemplateName)
          if (tr.ok && tr.styleSkill) styleSkill = tr.styleSkill
          if (tr.ok && tr.layout)
            templateSkeleton =
              fitSkeletonToCanvas(tr.layout, { w: canvasW, h: canvasH }) ?? undefined
        } catch {
          /* fail-open */
        }
      }
      // Built-in style presets are accepted as style_template values too, so a
      // model or saved prompt can pin a designed look without building a
      // template file first.
      if (!styleSkill && styleTemplateName) {
        const preset = stylePresetSkill(styleTemplateName)
        if (preset) styleSkill = preset
      }
      // Pages added to a deck are designed in the style it was generated with, when that is known
      const deckStyle = styleSkill ? null : kept
      if (deckStyle) styleSkill = deckStyle.styleSkill
      // Pages added to a deck whose style is not on record need the look of its pages described:
      // a style designed afresh from the new pages' topic would not match them. A deck with no
      // text on any page (the blank slide of a new file) has no look to match
      if (insertMode === 'append' && !styleSkill && !style && slides.some(slideAsNeighbor))
        return fail(
          t('aiFailGenDeck'),
          'This deck has no saved style. Look at its pages (the deck outline, read_slide) and call generate_deck again with a style describing their look: colors, fonts, how titles and cards are set.',
        )
      // User clicked stop → checked inside each stage loop, abort as soon as possible (pages already landed are kept)
      const cancelled = () => signal?.aborted === true
      const cancelResult = (landed: number, totalPages: number) => ({
        output: `The user stopped generation. ${landed} page(s) already landed${totalPages ? ` (${totalPages} planned)` : ''} and remain on the canvas.`,
        mutated: landed > 0,
        summary: landed > 0 ? t('aiSumStoppedKept', { n: landed }) : t('aiErrStopped'),
      })
      if (cancelled()) return cancelResult(0, 0)

      // A new deck always gets a designed style, a stated one going in as the preference;
      // only pages added to a deck are designed straight from the description passed with them
      const needStyleGen =
        !styleSkill && access.generateStyleSkill && (insertMode === 'replace' || !style)
      if (needStyleGen) {
        access.onProgress?.({
          stage: 'style',
          label: t('aiStageStyle'),
          status: 'running',
          summary: t('aiStageStyleRunning'),
        })
        const styleTopic =
          topic || coreHook || (pages[0] ? String(pages[0].title ?? '') : 'Presentation')
        const styleContext = context ?? pagesAsStyleContext(pages)
        const sr = await access.generateStyleSkill!({
          topic: styleTopic,
          ...(style ? { styleHint: style } : {}),
          ...(styleContext ? { context: styleContext } : {}),
          canvas: { w: canvasW, h: canvasH },
          ...(signal ? { signal } : {}),
        })
        if (cancelled()) return cancelResult(0, 0)
        if (sr.ok && sr.styleSkill) styleSkill = sr.styleSkill
        // A stated style stands in for one that could not be generated; without either there
        // is nothing to design the pages from, and no built-in look is put in its place.
        const failed = !styleSkill && !style
        access.onProgress?.({
          stage: 'style',
          label: t('aiStageStyle'),
          status: failed ? 'error' : 'done',
          summary: failed ? t('aiStageStyleFailed') : t('aiStageStyleDone'),
        })
        if (failed)
          return fail(
            t('aiFailGenDeck'),
            `The deck style could not be generated: ${sr.error || 'empty output'}. Call generate_deck again, or pass a style.`,
          )
      }
      if (!styleSkill) styleSkill = style
      if (!styleSkill)
        return fail(
          t('aiFailGenDeck'),
          'generate_deck needs a style: none was passed and this environment cannot generate one.',
        )

      // ── Step 1: plan the outline — without pages, plan in-tool from topic (batched recursion over PLAN_BATCH; layouts chosen per the Style Skill).
      let planShortfall = ''
      let unplanned = 0
      const requestedApprox = parseInt(String(call.input.approx_pages ?? ''), 10)
      const approxForProgress = Math.min(
        MAX_APPROX_PAGES,
        Math.max(1, requestedApprox > 0 ? requestedApprox : pages.length || DEFAULT_APPROX_PAGES),
      )
      if (pages.length === 0) {
        const approx = approxForProgress
        if (!topic || !approx) {
          return fail(
            t('aiFailGenDeck'),
            'generate_deck requires topic + approx_pages for a new deck (the system plans it), or pages + insert_mode:"append" to add pages.',
          )
        }
        if (!access.planDeckOutline)
          return fail(
            t('aiFailGenDeck'),
            'The current environment does not support internal planning; pass pages directly.',
          )
        access.onProgress?.({
          stage: 'plan',
          label: t('aiStagePlan'),
          done: 0,
          total: approx,
          status: 'running',
          summary: t('aiStagePlanRunning'),
        })
        let planned = 0
        let planStopped = ''
        let planRounds = 0
        const maxPlanRounds = Math.ceil(approx / PLAN_BATCH) + 2
        while (planned < approx) {
          if (cancelled()) return cancelResult(0, approx)
          if (planRounds >= maxPlanRounds) {
            planStopped = 'the outline kept returning fewer pages than asked'
            break
          }
          planRounds += 1
          const count = Math.min(PLAN_BATCH, approx - planned)
          const r = await access.planDeckOutline({
            topic,
            count,
            startPage: planned + 1,
            ...(approx > PLAN_BATCH ? { total: approx } : {}),
            canvas: { w: canvasW, h: canvasH },
            ...(context ? { context } : {}),
            ...(styleSkill ? { styleSkill } : {}),
            ...(canGeneratePictures ? { imageGeneration: true } : {}),
            ...(planned > 0
              ? {
                  continueFrom: {
                    coreHook,
                    pages: pages.flatMap((p) => plannedNeighbor(p) ?? []),
                  },
                }
              : {}),
            ...(signal ? { signal } : {}),
          })
          if (
            !r.ok ||
            !r.outline ||
            !Array.isArray(r.outline.pages) ||
            r.outline.pages.length === 0
          ) {
            if (pages.length === 0) {
              // On failure the progress must be finalized, otherwise the UI spins forever at "Planning outline…"
              access.onProgress?.({
                stage: 'plan',
                label: t('aiStagePlan'),
                done: 0,
                total: approx,
                status: 'error',
                summary: t('aiStagePlanFailed'),
              })
              return fail(t('aiFailGenDeck'), `Planning failed: ${r.error || 'outline is empty'}`)
            }
            // A later planning batch failed; what was planned is generated and the rest reported
            planStopped = r.error || 'outline is empty'
            break
          }
          if (planned === 0) {
            coreHook = String(r.outline.core_hook ?? coreHook).trim()
          }
          pages.push(...r.outline.pages)
          planned += r.outline.pages.length
          access.onProgress?.({
            stage: 'plan',
            label: t('aiStagePlan'),
            done: planned,
            total: approx,
            status: 'running',
            summary: t('aiStagePlanProgress', { done: planned, total: approx }),
          })
        }
        if (planStopped) {
          unplanned = approx - planned
          planShortfall = ` ⚠️ Only ${planned} of the ${approx} pages asked for were planned: the outline of the other ${approx - planned} could not be written (${planStopped}). Add them now with generate_deck(pages: a brief for each missing page, insert_mode:"append"), and do not tell the user the deck is complete before that.`
        }
        access.onProgress?.({
          stage: 'plan',
          label: t('aiStagePlan'),
          done: pages.length,
          total: planStopped ? approx : pages.length,
          status: 'done',
          summary: t('aiStagePlanDone', { n: pages.length }),
        })
      }

      // ── Step 1.5: in-tool image search —
      // walk every page's image_queries and replace "English keywords (non-URL)" with real image URLs.
      // Entries that are already http(s) URLs are respected upstream, not re-searched; pages whose search failed keep an empty array (fail-open).
      // The same keyword is searched once per deck (fetching several candidates at once); allocation skips already-used URLs to avoid duplicate images across pages.
      const imageDetailsByPage = new Map<Record<string, unknown>, PageImage[]>()
      const missingImagesByPage = new Map<Record<string, unknown>, string[]>()
      if (!includeImages) {
        // No image request: planned search keywords are dropped; only real
        // http(s) URLs the user supplied stay usable without any search call.
        const isHttpUrl = (s: string) => /^https?:\/\/\S+/i.test(s.trim())
        for (const p of pages) {
          if (Array.isArray(p.image_queries))
            p.image_queries = (p.image_queries as unknown[])
              .map((q) => String(q ?? '').trim())
              .filter(Boolean)
              .filter(isHttpUrl)
          delete p.image_prompts
        }
      }
      // Generated pictures are made while the search runs; a page gets them after its searched ones
      const madeByPage = new Map<Record<string, unknown>, (string | null)[]>()
      const toMake = canGeneratePictures
        ? pages.flatMap((p) =>
            generatedPicturePrompts(p).map((prompt, slot) => ({ p, prompt, slot })),
          )
        : []
      const look = pictureLook(styleSkill)
      const aspect = canvasW * 3 < canvasH * 4.5 ? '4:3' : '16:9'
      let picturesReady = 0
      let searchesPlanned = 0
      const reportPictures = (status: 'running' | 'done') => {
        const total = searchesPlanned + toMake.length
        if (total === 0) return
        const done = status === 'done' ? total : Math.min(picturesReady, total)
        access.onProgress?.({
          stage: 'images',
          label: t('aiStageImages'),
          done,
          total,
          status,
          summary:
            status === 'done'
              ? t('aiStageImagesDone', { n: total })
              : t('aiStageImagesRunning', { done, total }),
        })
      }
      let nextToMake = 0
      const make = async () => {
        while (nextToMake < toMake.length && !cancelled()) {
          const { p, prompt, slot } = toMake[nextToMake++]!
          let giveUp: ReturnType<typeof setTimeout> | undefined
          const url = await Promise.race([
            access.generatePicture!.make(look ? `${prompt}\n\n${look}` : prompt, aspect),
            new Promise<null>((r) => (giveUp = setTimeout(() => r(null), PICTURE_WAIT_MS))),
          ]).catch(() => null)
          clearTimeout(giveUp)
          const made = madeByPage.get(p) ?? []
          made[slot] = url
          madeByPage.set(p, made)
          picturesReady++
          reportPictures('running')
        }
      }
      const making = Promise.all(Array.from({ length: PICTURES_MADE_AT_ONCE }, make))
      if (access.searchImages) {
        const isUrl = (s: string) => /^https?:\/\//i.test(s)
        const normKw = (s: string) => s.toLowerCase().replace(/\s+/g, ' ')
        // Collect deduplicated search keywords across the deck
        const uniqueKeywords: string[] = []
        const seenKw = new Set<string>()
        for (const p of pages) {
          if (!Array.isArray(p.image_queries)) continue
          for (const q of p.image_queries as unknown[]) {
            const s = String(q).trim()
            if (!s || isUrl(s)) continue
            const k = normKw(s)
            if (!seenKw.has(k)) {
              seenKw.add(k)
              uniqueKeywords.push(s)
            }
          }
        }
        // Each keyword is searched only once, fetching several candidates so cross-page dedup can pick unused images
        const candidatesByKw = new Map<string, string[]>()
        const detailByUrl = new Map<string, PageImage>()
        const totalSearches = uniqueKeywords.length
        searchesPlanned = totalSearches
        if (totalSearches > 0) {
          reportPictures('running')
          await Promise.all(
            uniqueKeywords.map(async (kw) => {
              if (cancelled()) return
              try {
                const hits = (await access.searchImages!(kw, 5)).map((h) =>
                  typeof h === 'string' ? { url: h } : h,
                )
                for (const h of hits) if (!detailByUrl.has(h.url)) detailByUrl.set(h.url, h)
                candidatesByKw.set(
                  normKw(kw),
                  hits.map((h) => h.url),
                )
              } catch {
                /* fail-open */
              }
              picturesReady++
              reportPictures('running')
            }),
          )
        }
        // What the search returned is looked at, page by page: a result that shows something
        // else than the page is about is not put on it
        const suitedByPage = new Map<Record<string, unknown>, Map<string, string[]>>()
        if (access.pickImages) {
          const looks = pages.flatMap((p) => {
            if (!Array.isArray(p.image_queries)) return []
            const keywords = new Set(
              (p.image_queries as unknown[]).map((q) => String(q).trim()).filter(Boolean),
            )
            return [...keywords].flatMap((kw) => {
              const candidates = candidatesByKw.get(normKw(kw)) ?? []
              return isUrl(kw) || candidates.length === 0 ? [] : [{ p, kw, candidates }]
            })
          })
          // a few at a time: each look downloads its candidates and is a model request
          let nextLook = 0
          const look = async () => {
            while (nextLook < looks.length && !cancelled()) {
              const { p, kw, candidates } = looks[nextLook++]!
              const ask = (query: string, shown: readonly string[]) =>
                access.pickImages!({
                  title: String(p.title ?? ''),
                  brief: String(p.brief ?? ''),
                  query,
                  candidates: shown,
                  ...(signal ? { signal } : {}),
                }).catch(() => null)
              const picked = await ask(kw, candidates)
              if (!picked) continue
              let suited = picked.suited.flatMap((i) => candidates[i] ?? [])
              // every result was wrong: the search the look asked for is made once
              if (!suited.length && picked.searchAgain && !cancelled()) {
                const again = (
                  await access.searchImages!(picked.searchAgain, IMAGE_SEARCH_AGAIN_MAX).catch(
                    () => [],
                  )
                )
                  .map((h) => (typeof h === 'string' ? { url: h } : h))
                  .filter((h) => !candidates.includes(h.url))
                for (const h of again) if (!detailByUrl.has(h.url)) detailByUrl.set(h.url, h)
                const urls = again.map((h) => h.url)
                const second = urls.length ? await ask(picked.searchAgain, urls) : null
                suited = second?.suited.flatMap((i) => urls[i] ?? []) ?? []
                if (!suited.length) suited = urls.slice(0, 1)
              }
              // a picture slot left empty looks worse than the first result in it
              if (!suited.length) suited = candidates.slice(0, 1)
              suitedByPage.set(p, (suitedByPage.get(p) ?? new Map()).set(normKw(kw), suited))
            }
          }
          await Promise.all(Array.from({ length: IMAGE_LOOKS_AT_ONCE }, look))
        }
        // Allocate page by page in order: explicit URLs are kept as-is (and counted as used); keywords pick from candidates, preferring images the deck hasn't used yet
        const usedUrls = new Set<string>()
        for (const p of pages) {
          if (!Array.isArray(p.image_queries)) continue
          for (const q of p.image_queries as unknown[]) {
            const s = String(q).trim()
            if (isUrl(s)) usedUrls.add(s)
          }
        }
        for (const p of pages) {
          if (!Array.isArray(p.image_queries) || p.image_queries.length === 0) continue
          const resolvedUrls: string[] = []
          const details: PageImage[] = []
          const missing: string[] = []
          for (const q of p.image_queries as unknown[]) {
            const s = String(q).trim()
            if (!s) continue
            if (isUrl(s)) {
              resolvedUrls.push(s)
              continue
            }
            const candidates =
              suitedByPage.get(p)?.get(normKw(s)) ?? candidatesByKw.get(normKw(s)) ?? []
            // If all candidates are used, fall back to reusing the first one (an image beats no image)
            const pick = candidates.find((u) => !usedUrls.has(u)) ?? candidates[0]
            if (pick) {
              usedUrls.add(pick)
              resolvedUrls.push(pick)
              details.push({ ...detailByUrl.get(pick), url: pick, query: s })
            } else missing.push(s)
          }
          p.image_queries = resolvedUrls
          if (details.length) imageDetailsByPage.set(p, details)
          if (missing.length) missingImagesByPage.set(p, missing)
        }
      }

      await making
      reportPictures('done')
      for (const p of pages) {
        const prompts = canGeneratePictures ? generatedPicturePrompts(p) : []
        if (!prompts.length) continue
        // an outline the search did not resolve still lists its keywords: only URLs reach the page
        const urls = Array.isArray(p.image_queries)
          ? (p.image_queries as unknown[]).map(String)
          : []
        const details = imageDetailsByPage.get(p) ?? []
        const missing = missingImagesByPage.get(p) ?? []
        prompts.forEach((prompt, slot) => {
          const url = madeByPage.get(p)?.[slot]
          if (url) {
            urls.push(url)
            details.push({ url, query: prompt, generated: true })
          } else missing.push(prompt)
        })
        p.image_queries = urls
        if (details.length) imageDetailsByPage.set(p, details)
        if (missing.length) missingImagesByPage.set(p, missing)
      }

      if (!coreHook)
        coreHook =
          deckStyle?.coreHook || topic || String(pages[0]?.title ?? '').trim() || 'Presentation'
      const pageTopic = topic || deckStyle?.topic
      const total = pages.length
      if (total === 0) return fail(t('aiFailGenDeck'), 'No pages to generate (the plan is empty).')

      // Store the plan in the progress state (shared with the todolist mechanism; buildContext injects it every turn)
      // Also record styleSkill+topic for the save_style_template tool
      if (state) {
        // Pages added to the deck first make up for planned pages that failed, then for
        // the ones never planned
        const owed = (state.pageDone ?? []).filter((d) => !d).length
        state.unplannedPages =
          insertMode === 'append'
            ? Math.max((state.unplannedPages ?? 0) - Math.max(0, total - owed), unplanned)
            : unplanned
        state.plannedPages = total
        state.plannedTitles = pages.map((p) => String(p.title ?? '').trim() || 'Untitled')
        state.pageDone = new Array(total).fill(false)
        state.lastStyleSkill = styleSkill
        // Added pages leave the deck's own topic and hook as they were
        state.lastTopic = deckStyle ? (deckStyle.topic ?? '') : topic || coreHook || ''
        state.lastCoreHook = deckStyle ? (deckStyle.coreHook ?? '') : coreHook
      }

      // Presentation name: prefer the cover (page 1) title, then the user-entered topic / coreHook.
      // New drafts are saved under this name instead of "Untitled-timestamp".
      const deckName = String(pages[0]?.title ?? '').trim() || topic || coreHook

      // ── Step 2: generate page by page + land as we go (frontend shows pages one by one).
      // Each page (LLM spec → pptx-engine build) is a one-slide pptx temp file; genOne returns
      // its marker and landing reads the bytes.
      // Land strictly in page order: nextToLand pointer; a page lands only when its marker is ready, keeping page order intact.
      const markerByIndex: (string | null)[] = new Array(total).fill(null)
      // Per-page completion flags (aligned with pages; same reference as state.pageDone, used by buildContext progress injection)
      const doneFlags: boolean[] = state?.pageDone ?? new Array(total).fill(false)
      const landFailed: number[] = [] // Page indexes (0-based) whose page generated but landing failed
      const degraded: number[] = [] // Page indexes (0-based) that "landed" via the plain-text fallback — must be reported, otherwise dead pages appear silently
      const deckImageFails: { page: number; url: string }[] = [] // Image download/conversion failures (page numbers are deck-global 1-based)
      const pageErrors: (string | undefined)[] = new Array(total).fill(undefined) // Last failure reason per page
      let landedPages = 0
      let firstDone = false
      let baseOffset = 0 // Number of existing pages before generated page 0 in the deck (>0 in append mode); used to re-insert retries at their original position
      let nextToLand = 0 // Index of the next page to land (0-based)

      // Initialize per-page progress state (all pages pending)
      const pageProgressItems: PageProgressItem[] = pages.map((p) => ({
        title: String(p.title ?? '').trim() || t('aiPageN', { n: pages.indexOf(p) + 1 }),
        status: 'pending',
      }))

      // Send initial pages progress
      access.onProgress?.({
        stage: 'pages',
        label: t('aiStagePages'),
        done: 0,
        total,
        status: 'running',
        summary: t('aiStagePageRunning', { n: 1, total }),
        pages: [...pageProgressItems],
      })

      type PageGen = NonNullable<DeckAccess['generatePageLocal']>
      // One call of the page loop, which has the page's whole budget: the spec, one more
      // when that could not be used, one repair. Nothing here asks again.
      const tryGenerate = async (
        pageArgs: Parameters<PageGen>[0],
        pageIndex: number,
      ): Promise<{ marker: string | null; err: string }> => {
        if (cancelled()) return { marker: null, err: '' }
        const res = await access.generatePageLocal!(pageArgs)
        if (res.ok && res.marker) {
          if (Array.isArray(res.imageFailures))
            deckImageFails.push(...res.imageFailures.map((url) => ({ page: pageIndex, url })))
          return { marker: res.marker, err: '' }
        }
        return { marker: null, err: res.error ?? t('aiErrUnknown') }
      }

      const genOne = async (
        p: Record<string, unknown>,
        pageIndex: number,
        onResponseStarted?: () => void,
      ) => {
        // Mark as running
        pageProgressItems[pageIndex - 1] = {
          ...pageProgressItems[pageIndex - 1]!,
          status: 'running',
        }
        access.onProgress?.({
          stage: 'pages',
          label: t('aiStagePages'),
          done: landedPages,
          total,
          status: 'running',
          summary: t('aiStagePageRunning', { n: pageIndex, total }),
          pages: [...pageProgressItems],
        })
        const images = Array.isArray(p.image_queries)
          ? (p.image_queries as unknown[])
              .map((x) => String(x))
              .filter((x) => /^https?:\/\//.test(x))
          : []
        // The template's chrome block for this page's role (cover/content/closing):
        // the exact boxes every page of the role must reuse for a consistent look
        const skeleton = templateSkeleton
          ? formatSkeletonForPrompt(templateSkeleton, skeletonRole(pageIndex - 1, total)) ||
            undefined
          : undefined
        const type = String(p.type ?? '').trim()
        const prev =
          plannedNeighbor(pages[pageIndex - 2]) ??
          (pageIndex === 1 && insertMode === 'append' ? slideAsNeighbor(slides.at(-1)) : undefined)
        const next = plannedNeighbor(pages[pageIndex])
        const pageArgs = {
          pageIndex,
          totalPages: total,
          coreHook,
          style: styleSkill,
          title: String(p.title ?? ''),
          ...(type ? { type } : {}),
          brief: String(p.brief ?? ''),
          layout: String(p.layout ?? ''),
          images,
          ...(imageDetailsByPage.has(p) ? { imageDetails: imageDetailsByPage.get(p)! } : {}),
          ...(missingImagesByPage.has(p) ? { missingImages: missingImagesByPage.get(p)! } : {}),
          ...(prev ? { prev } : {}),
          ...(next ? { next } : {}),
          ...(pageContext ? { context: pageContext } : {}),
          ...(pageTopic ? { topic: pageTopic } : {}),
          canvasW,
          canvasH,
          slideSize,
          ...(skeleton ? { skeleton } : {}),
          ...(signal ? { signal } : {}),
          ...(onResponseStarted ? { onResponseStarted } : {}),
          // the first page of a new deck takes the place of the first slide
          ...(pageIndex === 1 && insertMode === 'replace' ? { draftAt: 0 } : {}),
        }
        const res = await tryGenerate(pageArgs, pageIndex)
        pageErrors[pageIndex - 1] = res.marker ? undefined : res.err
        return res.marker
      }

      // Land in page order: starting from nextToLand, land as many as possible (stop at a gap and wait for it to generate).
      const flushLanded = async () => {
        while (nextToLand < total && markerByIndex[nextToLand] !== null) {
          if (cancelled()) return
          const marker = markerByIndex[nextToLand] as string
          if (marker.length > 0) {
            const m: 'replace' | 'append' = firstDone ? 'append' : insertMode
            const r = await access.landGeneratedPages!([marker], m, deckName)
            if (r.ok) {
              if (r.fallbackReason) {
                degraded.push(nextToLand)
                pageErrors[nextToLand] = r.fallbackReason
              }
              if (r.imageFailures) deckImageFails.push(...r.imageFailures)
              if (!firstDone) baseOffset = r.appendedFrom ?? 0
              landedPages += 1
              firstDone = true
              doneFlags[nextToLand] = true
              pageProgressItems[nextToLand] = { ...pageProgressItems[nextToLand]!, status: 'done' }
              access.onProgress?.({
                stage: 'pages',
                label: t('aiStagePages'),
                done: landedPages,
                total,
                status: 'running',
                summary:
                  landedPages < total
                    ? t('aiStagePageRunning', { n: landedPages + 1, total })
                    : t('aiStageFinishing'),
                pages: [...pageProgressItems],
              })
            } else {
              landFailed.push(nextToLand)
              pageErrors[nextToLand] = t('aiErrLandFailed', { err: r.error ?? t('aiErrUnknown') })
              pageProgressItems[nextToLand] = {
                ...pageProgressItems[nextToLand]!,
                status: 'error',
                error: pageErrors[nextToLand],
              }
            }
          }
          nextToLand += 1
        }
      }

      // A page that finishes hands its place to the next one at once. The first page goes out
      // alone until the service answers it: asked together, each of the first pages would pay
      // for the prompt they share.
      let nextToGen = 0
      let landing: Promise<void> = Promise.resolve()
      let landingError: { error: unknown } | undefined
      let firstAnswered = (): void => undefined
      const firstAnswering = new Promise<void>((done) => (firstAnswered = done))
      const writePages = async () => {
        try {
          while (nextToGen < total && !cancelled()) {
            const idx = nextToGen++
            const marker = await genOne(pages[idx], idx + 1, idx === 0 ? firstAnswered : undefined)
            firstAnswered()
            if (cancelled()) return
            if (marker && marker.length > 0) {
              markerByIndex[idx] = marker
            } else {
              markerByIndex[idx] = '' // Empty-string placeholder; doesn't block subsequent landings
              pageProgressItems[idx] = {
                ...pageProgressItems[idx]!,
                status: 'error',
                error: pageErrors[idx],
              }
            }
            // Land everything that can land (frontend shows pages one by one), one landing at a
            // time; the next page does not wait for it
            landing = landing.then(flushLanded).catch((e: unknown) => {
              landingError ??= { error: e }
            })
          }
        } finally {
          firstAnswered()
        }
      }
      const writers = [writePages()]
      await firstAnswering
      for (let k = 1; k < GEN_CONCURRENCY; k++) writers.push(writePages())
      await Promise.all(writers)
      await landing
      if (landingError) throw landingError.error
      if (!cancelled()) await flushLanded() // Finalize

      // ── Pages that were built but could not be put into the deck are put in once more, at
      //   their original position with insert_at (target = existing-page offset + pages landed
      //   before this one). No model request: the one-slide pptx already exists. A page whose
      //   generation failed has spent its requests and is reported as missing.
      if (!cancelled()) {
        const retryIdxs = [...new Set(landFailed)].sort((a, b) => a - b)
        for (const idx of retryIdxs) {
          if (cancelled()) break
          const marker = markerByIndex[idx]
          if (!marker) continue
          const isFirstLand = !firstDone
          const r = isFirstLand
            ? await access.landGeneratedPages!([marker], insertMode, deckName)
            : await access.landGeneratedPages!(
                [marker],
                'insert_at',
                deckName,
                baseOffset + doneFlags.slice(0, idx).filter(Boolean).length,
              )
          if (r.ok) {
            if (isFirstLand) {
              baseOffset = r.appendedFrom ?? 0
              firstDone = true
            }
            landedPages += 1
            doneFlags[idx] = true
            pageErrors[idx] = r.fallbackReason
            if (r.fallbackReason) degraded.push(idx)
            if (r.imageFailures) deckImageFails.push(...r.imageFailures)
            pageProgressItems[idx] = {
              ...pageProgressItems[idx]!,
              status: 'done',
              error: undefined,
            }
            access.onProgress?.({
              stage: 'pages',
              label: t('aiStagePages'),
              done: landedPages,
              total,
              status: 'running',
              summary: t('aiStagePageRestored', { n: idx + 1 }),
              pages: [...pageProgressItems],
            })
          } else {
            pageErrors[idx] = t('aiErrReinsertFailed', { err: r.error ?? t('aiErrUnknown') })
            pageProgressItems[idx] = {
              ...pageProgressItems[idx]!,
              status: 'error',
              error: pageErrors[idx],
            }
          }
        }
      }

      // User stopped midway: keep landed pages and finish honestly (no more retries / no failed-page reporting)
      if (cancelled()) {
        access.onProgress?.({
          stage: 'done',
          total: landedPages,
          summary: t('aiSumStoppedKept', { n: landedPages }),
          outcome: 'cancelled',
        })
        return cancelResult(landedPages, total)
      }

      // ── Sidecar persistence (fail-open): write styleSkill to .styleskill.json next to the draft
      if (landedPages > 0 && access.saveSidecar && styleSkill && !deckStyle) {
        try {
          await access.saveSidecar({
            topic: topic || coreHook || '',
            styleSkill,
            ...(coreHook ? { coreHook } : {}),
            createdAt: new Date().toISOString(),
          })
        } catch {
          /* fail-open: a sidecar failure doesn't block */
        }
      }

      if (landedPages === 0) {
        access.onProgress?.({
          stage: 'done',
          total: 0,
          summary: t('aiStageAllFailed', { n: total }),
          outcome: 'failed',
        })
        return fail(
          t('aiFailGenDeck'),
          `All ${total} pages failed to generate; retry or check the AI model configuration.`,
        )
      }

      // Send completion progress event
      access.onProgress?.({
        stage: 'done',
        total: landedPages,
        summary: t('aiStageDoneSummary', { n: landedPages }),
      })

      const note = buildProgressNote(state)
      const progressTail = note ? `\n${note}` : ''
      // Faithfully report all unfinished pages (generation and landing failures)
      const stillFailed: number[] = []
      for (let i = 0; i < total; i++) if (!doneFlags[i]) stillFailed.push(i + 1)
      const briefErr = (s?: string) => (s ? (s.length > 80 ? `${s.slice(0, 80)}…` : s) : '')
      const okMsg = `Self-driven generation produced ${landedPages}/${total} pages (pages generated one by one and displayed as they land).`
      const failDetail = stillFailed
        .map((n) => `page ${n}${pageErrors[n - 1] ? ` (${briefErr(pageErrors[n - 1])})` : ''}`)
        .join(', ')
      const failMsg = stillFailed.length
        ? ` ⚠️ ${failDetail} could not be generated (these pages are missing from the deck; later pages shifted forward). To fill them in, call generate_deck again with briefs for just those pages and insert_mode:"append", and tell the user the page is at the end.`
        : `${access.layoutCheckFollows?.() ? " Each page's layout is checked and corrected automatically once this turn ends, so the pages need no page-by-page review from you." : ''} ${AFTER_GENERATION_EDITS}`
      // Pages that went through the plain-text fallback: the page exists in the deck but all design is lost; the model must be told explicitly to redo it in place, not silently treat it as success
      const degradedMsg = degraded.length
        ? ` ⚠️ ${[...degraded]
            .sort((a, b) => a - b)
            .map(
              (i) =>
                `page ${i + 1} (canvas slideIndex=${baseOffset + doneFlags.slice(0, i).filter(Boolean).length})`,
            )
            .join(
              ', ',
            )} degraded to a plain-text fallback page after conversion failure (all layout and styling lost): immediately redo these pages in place with regenerate_slide following the original brief, then reply to the user.`
        : ''
      return {
        output:
          okMsg +
          failMsg +
          planShortfall +
          degradedMsg +
          imageFailNote(deckImageFails) +
          progressTail,
        mutated: true,
        summary: t('aiSumDeckGenerated', { done: landedPages, total }),
      }
    }

    case 'edit_chart': {
      const idx = Number(call.input.slideIndex)
      const sourceId = String(call.input.sourceId ?? '')
      if (!slides[idx])
        return fail(t('aiFailChartEdit'), `slideIndex out of range (0-${slides.length - 1})`)
      // a chart inside a group is edited where it is: the op names its top-level group
      const member = chartInGroup(slides[idx], sourceId)
      const op: import('../../shared/ipc').EditChartOp = member
        ? { slideIndex: idx, ...member }
        : { slideIndex: idx, sourceId }
      if (call.input.kind != null)
        op.kind = String(call.input.kind) as import('../../shared/ipc').EditChartOp['kind']
      if (Array.isArray(call.input.categories))
        op.categories = (call.input.categories as unknown[]).map(String)
      if (Array.isArray(call.input.series)) {
        const gateErr = dataSourceGateError(call, state)
        if (gateErr) return fail(t('aiFailChartEdit'), gateErr)
        op.series = (call.input.series as Array<{ name: unknown; values: unknown[] }>).map((s) => ({
          name: String(s.name ?? ''),
          values: (Array.isArray(s.values) ? s.values : []).map(Number),
        }))
      }
      if (call.input.colorScheme != null) op.colorScheme = String(call.input.colorScheme)
      if (call.input.title != null) op.title = String(call.input.title)
      if (call.input.legendPos != null)
        op.legendPos = String(
          call.input.legendPos,
        ) as import('../../shared/ipc').EditChartOp['legendPos']
      if (typeof call.input.dataLabels === 'boolean') op.dataLabels = call.input.dataLabels
      if (typeof call.input.gridlines === 'boolean') op.gridlines = call.input.gridlines
      if (call.input.switchRowCol === true) op.switchRowCol = true
      const updated = await window.slidesApi.editChart(op)
      if (!updated)
        return fail(
          t('aiFailChartEdit'),
          `Operation failed (element ${sourceId} does not exist or is not a chart)`,
        )
      access.applySlide(idx, updated.slide)
      const sampleNote = op.series && call.input.dataSource === 'sample' ? SAMPLE_DATA_NOTE : ''
      return {
        output: `Updated chart ${sourceId} on page ${idx + 1}.${sampleNote}`,
        mutated: true,
        summary: t('aiSumChartEdit', { n: idx + 1 }),
      }
    }

    case 'list_commands': {
      if (!access.commandIds) return fail('列出命令', '当前界面没有接上命令总线')
      const filter = String(call.input.filter ?? '').toLowerCase()
      const limit = Math.max(1, Math.min(200, Number(call.input.limit ?? 60)))
      const all = [...access.commandIds()].sort()
      const ids = filter ? all.filter((id) => id.toLowerCase().includes(filter)) : all
      const shown = ids.slice(0, limit)
      return {
        output: shown.length
          ? `${shown.length}${ids.length > shown.length ? `/${ids.length}` : ''} 个命令：${shown.join(', ')}`
          : `没有匹配「${filter}」的命令`,
        mutated: false,
        summary: `列出命令 ${shown.length} 个`,
      }
    }

    case 'run_command': {
      if (!access.runCommand) return fail('执行命令', '当前界面没有接上命令总线')
      const id = String(call.input.id ?? '').trim()
      if (!id) return fail('执行命令', 'id must not be empty')
      const known = access.commandIds?.() ?? []
      if (known.length > 0 && !known.includes(id)) {
        return fail('执行命令', `没有「${id}」这个命令（先用 list_commands 查）`)
      }
      const payload = typeof call.input.payload === 'string' ? call.input.payload : undefined
      access.runCommand(id, payload)
      return {
        output: `已执行命令 ${id}${payload !== undefined ? `（参数：${payload}）` : ''}。`,
        mutated: true,
        summary: `执行 ${id}`,
      }
    }
    case 'find_replace': {
      if (!access.findReplace) return fail('查找替换', '当前界面没有接上查找替换通道')
      const find = String(call.input.find ?? '')
      if (!find) return fail('查找替换', 'find must not be empty')
      const outcome = await access.findReplace({
        find,
        replace: String(call.input.replace ?? ''),
        matchCase: call.input.matchCase === true,
      })
      if (outcome.error) return fail('查找替换', outcome.error)
      if (outcome.count === 0) {
        return {
          output: `没有找到「${find}」，演示文稿未改动。`,
          mutated: false,
          summary: '查找替换：0 处',
        }
      }
      return {
        output: `已替换 ${outcome.count} 处（"${find}" → "${String(call.input.replace ?? '')}"），可撤销。`,
        mutated: true,
        summary: `查找替换 ${outcome.count} 处`,
      }
    }

    case 'print_document': {
      if (!access.printDeck) return fail('打印', '当前界面没有接上打印通道')
      const requested = Array.isArray(call.input.slides)
        ? (call.input.slides as unknown[])
            // the tool speaks 1-based page numbers; the deck is 0-based
            .map((n) => Number(n) - 1)
            .filter((n) => Number.isInteger(n) && n >= 0)
        : []
      const outcome = await access.printDeck({
        ...(requested.length > 0 ? { slides: requested } : {}),
        ...(typeof call.input.layout === 'string' ? { layout: call.input.layout } : {}),
        copies: Number(call.input.copies ?? 1),
        duplex:
          call.input.duplex === 'longEdge'
            ? 'longEdge'
            : call.input.duplex === 'shortEdge'
              ? 'shortEdge'
              : 'simplex',
        ...(typeof call.input.printer === 'string' ? { printer: call.input.printer } : {}),
        systemDialog: call.input.systemDialog === true,
      })
      if (outcome.status === 'printed') {
        return {
          output: `已提交打印（${outcome.pages} 页），任务已进入打印队列。`,
          mutated: false,
          summary: '打印',
        }
      }
      if (outcome.status === 'cancelled') {
        return { output: '打印已取消（在系统对话框中取消）。', mutated: false, summary: '打印取消' }
      }
      if (outcome.status === 'no-printer') {
        return {
          output: '没有可用的打印机：已打开打印对话框，请让用户选择打印机 / 导出 PDF / 取消。',
          mutated: false,
          summary: '无打印机，已打开对话框',
        }
      }
      return fail('打印', outcome.error)
    }

    case 'apply_ops': {
      const opsIn = Array.isArray(call.input.ops) ? (call.input.ops as unknown[]) : null
      if (!opsIn || opsIn.length === 0)
        return fail(t('aiFailApplyOps'), 'ops must be a non-empty array')
      const pre = preflightOps(opsIn, slides, state)
      if (!('ops' in pre)) return pre
      const r = await window.slidesApi.applyTxn?.({
        ops: pre.ops,
        ...(call.input.dry_run === true ? { dryRun: true } : {}),
        ...(call.input.isolation === 'per_op' ? { isolation: 'per_op' as const } : {}),
      })
      if (!r) return fail(t('aiFailApplyOps'), 'The transaction could not be executed')
      const failLines = (r.failures ?? []).map((f) => `- ops[${f.index}]: ${f.error}`).join('\n')
      if (r.dryRun) {
        const planStr = (r.plan ?? []).join('\n')
        return {
          output:
            `Dry run — the deck was NOT modified.\n` +
            (planStr ? `Valid plan:\n${planStr}\n` : '') +
            (failLines ? `Rejected ops:\n${failLines}\n` : 'All ops validated.\n') +
            `Resend with dry_run omitted to apply.`,
          mutated: false,
          summary: t('aiSumApplyOpsDryRun'),
        }
      }
      if (!r.applied) {
        return fail(
          t('aiFailApplyOps'),
          `Nothing was applied${call.input.isolation === 'per_op' ? '' : ' (atomic)'}:\n${failLines || 'unknown failure'}`,
        )
      }
      // Ops can delete slides — clamp the current index into the rebuilt deck
      // (page deletion may leave the current index past the end)
      access.applyDeck(r.slides!, Math.max(0, Math.min(access.getCurrent(), r.slides!.length - 1)))
      const created = (r.records ?? []).flatMap((rec) => rec.created ?? [])
      const doneStr = (r.records ?? [])
        .map((rec) => `${rec.op}${rec.target ? ` @${rec.target}` : ''}`)
        .join(', ')
      const notes = (r.records ?? [])
        .filter((rec) => rec.note)
        .map((rec) => `${rec.target ?? rec.op}: ${rec.note}`)
      return {
        output:
          `Applied ${r.records?.length ?? 0} op(s): ${doneStr}.` +
          (created.length ? ` New element ids: ${created.join(', ')}.` : '') +
          (notes.length ? `\nNote:\n${notes.join('\n')}` : '') +
          (failLines ? `\nSkipped (per_op):\n${failLines}` : '') +
          (pre.sampleData ? SAMPLE_DATA_NOTE : '') +
          auditTouchedPages(r.records, r.slides!),
        mutated: true,
        summary: applyOpsSummary(pre.ops, r.records?.length ?? 0),
      }
    }

    case 'load_guide': {
      const raw = Array.isArray(call.input.guides)
        ? call.input.guides.map(String)
        : Array.isArray(call.input.groups)
          ? call.input.groups.map(String)
          : []
      if (raw.length === 0) return fail(t('aiFailLoadGuide'), 'guides must be a non-empty array')
      const unknown = raw.filter((g) => !slideGuide(g))
      if (unknown.length > 0) {
        return fail(
          t('aiFailLoadGuide'),
          `Unknown guide(s): ${unknown.join(', ')}. Available: ${[...OP_GROUPS, ...SLIDES_WORKFLOW_GUIDE_IDS].join(', ')}.`,
        )
      }
      const groups = [...new Set(raw)]
      return {
        output: groups.map((g) => slideGuide(g)!).join('\n\n---\n\n'),
        mutated: false,
        summary: t('aiSumLoadGuide', { names: groups.join(', ') }),
      }
    }

    case 'save_style_template': {
      const name = String(call.input.name ?? '').trim()
      if (!name) return fail(t('aiFailSaveTemplate'), 'name must not be empty')
      if (!access.saveStyleTemplate)
        return fail(
          t('aiFailSaveTemplate'),
          'The current environment does not support template saving',
        )
      const current = await deckStyleOf(access, state)
      const styleSkillToSave = current?.styleSkill ?? ''
      const topicToSave = current?.topic ?? ''
      if (!styleSkillToSave)
        return fail(
          t('aiFailSaveTemplate'),
          'The current deck has no Style Skill to save (generate a presentation with generate_deck first)',
        )
      // Chrome skeleton from the current deck (title box, brand-image slot, accents,
      // backgrounds) so pages generated from this template stay geometrically consistent
      const layout = extractLayoutSkeleton(access.getSlides()) ?? undefined
      const r = await access.saveStyleTemplate(name, {
        topic: topicToSave,
        styleSkill: styleSkillToSave,
        createdAt: new Date().toISOString(),
        ...(layout ? { layout } : {}),
      })
      if (!r.ok) return fail(t('aiFailSaveTemplate'), r.error ?? 'Save failed')
      return {
        output: `Saved the style "${name}" as a template${layout ? ' with its layout skeleton (title/brand-image geometry is pinned for future pages)' : ''}; next time pass style_template:"${name}" to reuse it directly.`,
        mutated: false,
        summary: t('aiSumSaveTemplate', { name }),
      }
    }

    case 'list_style_templates': {
      if (!access.listStyleTemplates)
        return fail(
          t('aiFailListTemplates'),
          'The current environment does not support template listing',
        )
      const templates = await access.listStyleTemplates()
      const builtIn = stylePresetCatalog()
      if (templates.length === 0) {
        return {
          output: `No saved style templates yet. After generating a deck, call save_style_template(name) to save the current style.\n\nBuilt-in style presets (pass as style_template to generate_deck):\n${builtIn}`,
          mutated: false,
          summary: t('aiSumTemplatesEmpty'),
        }
      }
      const lines = templates.map(
        (t) => `- ${t.name} (topic: ${t.topic || 'unknown'}, saved ${t.createdAt.slice(0, 10)})`,
      )
      return {
        output: `Saved style templates (${templates.length}):\n${lines.join('\n')}\n\nBuilt-in style presets (pass as style_template to generate_deck):\n${builtIn}\n\nPass style_template:"<template name or preset id>" to generate_deck to reuse that style directly.`,
        mutated: false,
        summary: t('aiSumListTemplates', { count: templates.length }),
      }
    }

    case 'decide': {
      const intent = String(call.input.intent ?? '').trim()
      if (!intent) return fail('决策路由', 'intent must not be empty')
      const params =
        call.input.params &&
        typeof call.input.params === 'object' &&
        !Array.isArray(call.input.params)
          ? (call.input.params as Record<string, unknown>)
          : undefined
      const exec = await executeSlidesIntent({
        intent,
        ...(params ? { params } : {}),
        ...(access.decisionEnabled ? { decisionEnabled: access.decisionEnabled } : {}),
        ...(access.decisionShadow ? { decisionShadow: access.decisionShadow } : {}),
        slides: () => access.getSlides(),
        current: () => access.getCurrent(),
        selectedElements: () => selectedEditElements(access),
        runTool: (name, input) =>
          executeTool(access, { id: 'decide-skill', name, input }, state, signal),
      })
      return {
        output: exec.output,
        ...(exec.isError ? { isError: true } : {}),
        mutated: exec.mutated === true,
        summary: exec.summary ?? '决策路由',
      }
    }

    default:
      return fail(call.name, `Unknown tool: ${call.name}`)
  }
}

/**
 * The text of one ask_clarification option. Some models send options as objects
 * ({label}, {text}, {value}…) despite the string schema; String(o) would show "[object Object]".
 */
export function clarifyOptionText(o: unknown): string {
  if (typeof o === 'string') return o.trim()
  if (o && typeof o === 'object') {
    const rec = o as Record<string, unknown>
    for (const key of ['label', 'text', 'value', 'title', 'name']) {
      const v = rec[key]
      if (typeof v === 'string' && v.trim()) return v.trim()
      if (typeof v === 'number') return String(v)
    }
    // Unknown keys ({key, desc}…): the longest string value is the readable one.
    let best = ''
    for (const v of Object.values(rec)) {
      if (typeof v === 'string' && v.trim().length > best.length) best = v.trim()
    }
    return best
  }
  return o == null ? '' : String(o).trim()
}
