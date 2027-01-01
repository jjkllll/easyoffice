import type { Editor } from '@tiptap/core'
import type { Mark, Node as ProseMirrorNode } from '@tiptap/pm/model'
import {
  parseDocx,
  readSections,
  type ChartDisplay,
  type CommentInfo,
  type NewChart,
  type NoteInfo,
} from '@easyoffice/docx-engine'
import type { ToolDisplay } from '@easyoffice/agent-core'
import {
  ATTACHMENT_IMAGE_EXTS,
  type AgentToolCall,
  type AgentToolDef,
  type AttachmentMeta,
  type CreateDocChart,
  type CreateDocImage,
  type CreateDocumentType,
} from '../../shared/ipc'
import { t } from '../i18n/locale'
import { MIND_MAP_LIMITS, MIND_MAP_TOOL, parseMindMapTree } from '@easyoffice/agent-core/mind-map'
import { COMMANDS } from '../../shared/commands'
import type { PrintJobRequest, PrintOutcome } from '../print-job'
import { normalizePrintToolInput, type PrintContext } from '../print-intent'
import { executeOps, opNames } from './ops'
import { insertAttachmentText } from './attachment-insert'
import { replaceAllInDoc, type ReplaceRequest } from './text-replace'
import { clipExcerpt, repliesOf, resolveCommentAnchor } from './comment-ops'
import { redactTextBetween } from './redact-view'
import { insertPictureAtSelection } from '../editor/insert-picture'
import { blocksToPmDoc, pmDocOptions } from '../editor/convert'
import {
  DEFAULT_TEXT_WIDTH_TWIPS,
  layoutAuditNote,
  sectionOfBlock,
  textColumnWidthTwips,
} from './layout-audit'
import {
  PAGE_SETUP_TOOL,
  SECTION_BREAK_TOOL,
  SECTION_BREAK_TYPES,
  resolvePageSetup,
  sectionIndexOfBlock,
  pageSetupContextLines,
  sectionLine,
  type AiPageSetupAccess,
  type SectionBreakType,
} from './page-setup'
import {
  INSERT_PICTURE_TOOL,
  INSERT_TEXT_BOX_TOOL,
  SET_WATERMARK_TOOL,
  insertPosition,
  pictureNode,
  resolveFloat,
  resolvePictureWatermark,
  resolveWatermark,
  textBoxNode,
  type AiWatermarkAccess,
  type FloatSpec,
} from './floating-ops'
import {
  DEFINE_STYLE_TOOL,
  LIST_STYLES_TOOL,
  describeStyles,
  resolveStyleDefinition,
  type AiStyleAccess,
} from './style-ops'
import {
  APPLY_TEMPLATE_TOOL,
  LIST_TEMPLATES_TOOL,
  SAVE_TEMPLATE_TOOL,
  applyWordTemplateToDoc,
  listTemplatesText,
  saveCurrentDocAsTemplate,
} from './word-templates'
import {
  applyRevisionSelection,
  describePending,
  listRevisionEntries,
  validateSelector,
  type StoryRevisionAccess,
} from './revision-ops'
import {
  buildNotesContext,
  editNoteText,
  insertNoteRef,
  noteInsertPos,
  removeNoteRefs,
  type AiNotesAccess,
  type NoteKind,
} from './note-ops'
import {
  DraftLanding,
  type AiDocWriter,
  type DocWriteResult,
  type WritePosition,
} from './doc-writer'
import {
  blockRangePositions,
  buildCommentsContext,
  buildDocumentContext,
  buildRevisionsContext,
  insertBlocksAfter,
  isBlankDocument,
  isTrackedDeleted,
  parseHtmlFragment,
  resolveImageRefs,
  countInlineImages,
  parseInlineFragment,
  replaceBlockRange,
  replaceInlineRange,
  serializeRangeToHtml,
  type AiHfState,
  type AiTrack,
  type NumIds,
  type SelectionScope,
} from './protocol'

/**
 * Local agent tools: a document-context reader plus a script-style execution
 * channel. The "execution backend" is the in-process ProseMirror doc, split
 * into three safe primitives plus the deterministic command engine.
 */

const READ_MAX_CHARS = 12_000

export const AGENT_TOOLS: AgentToolDef[] = [
  {
    name: 'print_document',
    description:
      'Print the document without a dialog; reports what happened. pages "all" (default), a numeric list/range ("1-3,5" / [2,4]) or a natural page phrase ("第一页", "第2、4页", "前3页", "最后2页", "当前页", "奇数页"); copies 1..99; duplex simplex|longEdge|shortEdge; collate defaults true; printer name (omit = system default). Use the user\'s page selection literally; never turn "第2、4页两张" into an invented page. If no printer is available the OS print dialog opens — say so; never claim it printed.',
    inputSchema: {
      type: 'object',
      properties: {
        pages: {
          type: 'string',
          description:
            '"all", a numeric list/range like "1-3,5" (or even "2,4"), or a natural page phrase like "第一页", "第2、4页", "前3页", "最后2页", "当前页"',
        },
        copies: { type: 'integer' },
        duplex: { type: 'string', enum: ['simplex', 'longEdge', 'shortEdge'] },
        collate: { type: 'boolean', description: 'collate copies (default true)' },
        printer: { type: 'string' },
        systemDialog: { type: 'boolean', description: 'hand over to the OS print dialog' },
      },
    },
  },
  {
    name: 'list_commands',
    description:
      'List editor command ids (same as ribbon/menus), optionally filtered by substring; use before run_command instead of guessing.',
    inputSchema: {
      type: 'object',
      properties: {
        filter: { type: 'string', description: 'substring to match against ids and labels' },
        limit: { type: 'integer', description: 'default 60' },
      },
    },
  },
  {
    name: 'run_command',
    description:
      'Run an editor command by id (same dispatch as the ribbon: undo, autosave and result identical). Pass a value the command needs as payload. Use list_commands when the id is unknown; a command that opens a dialog says so.',
    inputSchema: {
      type: 'object',
      properties: {
        id: {
          type: 'string',
          description: 'command id, e.g. "bold", "align-center", "export-pdf"',
        },
        payload: { type: 'string', description: 'optional value the command reads' },
      },
      required: ['id'],
    },
  },
  {
    name: 'undo_operations',
    description:
      'Undo the last N document edit operations in one call, equivalent to pressing Undo N times (one call replaces multiple run_command("undo") rounds). Reports how many steps were actually undone. Chat messages and history entries are not removed.',
    inputSchema: {
      type: 'object',
      properties: {
        count: {
          type: 'integer',
          description: 'number of undo steps, default 1 (positive integer)',
        },
      },
      required: [],
    },
  },
  {
    name: 'find_replace',
    description:
      'Find and replace across the whole document; reports the count. mode literal (default) plain text, regex ($1 captures), wildcard (Word ^? syntax). 0 matches means no edit — say so.',
    inputSchema: {
      type: 'object',
      properties: {
        find: { type: 'string', description: 'text or pattern to look for' },
        replace: { type: 'string', description: 'replacement text (may be empty to delete)' },
        mode: { type: 'string', enum: ['literal', 'regex', 'wildcard'] },
        matchCase: { type: 'boolean', description: 'default false' },
        wholeWord: { type: 'boolean', description: 'default false' },
      },
      required: ['find', 'replace'],
    },
  },
  {
    name: 'get_document_context',
    description:
      'Get the current document state: block list (index|type|preview), counts and selection. Block indexes change after edits; call when you need current indexes.',
    inputSchema: { type: 'object', properties: {}, required: [] },
  },
  {
    name: 'read_blocks',
    description:
      'Read a block range as full restricted HTML (list previews are truncated — read before rewriting). Long ranges are paged: a truncated result gives the next offset; concatenate slices in order.',
    inputSchema: {
      type: 'object',
      properties: {
        startBlockIndex: { type: 'integer', description: 'start block index (0-based, inclusive)' },
        endBlockIndex: { type: 'integer', description: 'end block index (inclusive)' },
        offset: {
          type: 'integer',
          description:
            'character offset to continue a truncated read (default 0); use the offset given in the previous truncation notice',
        },
      },
      required: ['startBlockIndex', 'endBlockIndex'],
    },
  },
  {
    name: 'insert_content',
    description:
      'Insert new restricted HTML content (may contain several blocks) at a position. For rewriting existing content use replace_blocks.',
    inputSchema: {
      type: 'object',
      properties: {
        html: {
          type: 'string',
          description:
            'restricted HTML fragment to insert; <span data-tab></span> is a tab character (literal tabs collapse to spaces)',
        },
        afterBlockIndex: {
          type: 'integer',
          description:
            'insert after this block index; -1 = start of document; omitted = after the block containing the cursor',
        },
      },
      required: ['html'],
    },
  },
  {
    name: 'insert_attachment_content',
    description:
      'Insert the text content of an attached document directly into the open document without the model reading and retyping it. Reads the attachment locally, copies its paragraphs/headings/lists in one deterministic edit after the target block, and uses the current document formatting (anchor paragraph style/font for body text, current Heading N / list styles). Use this for requests like "把附件内容添加到某段后面" instead of read_attachment + insert_content/write_document.',
    inputSchema: {
      type: 'object',
      properties: {
        attachmentIndex: {
          type: 'integer',
          description: '0-based attachment index from the attachment list',
        },
        afterBlockIndex: {
          type: 'integer',
          description:
            'insert after this block index; -1 = start of document; omitted = after the block containing the cursor',
        },
        afterText: {
          type: 'string',
          description:
            'alternative to afterBlockIndex: insert after the first block whose text contains this substring',
        },
      },
      required: ['attachmentIndex'],
    },
  },
  {
    name: 'write_document',
    description:
      'Long new content (whole document, chapter, report, article, translation): the system writer streams restricted HTML into the document while the user watches; never write the text yourself. Give a concrete plan (title, section outline with key points, tone, target length) and put every fact, figure, name and quote into context — the writer sees only plan and context. Omit afterBlockIndex on a blank document; on a document with content pass afterBlockIndex, or replaceDocument=true when asked to rewrite everything. Short additions use insert_content.',
    inputSchema: {
      type: 'object',
      properties: {
        plan: {
          type: 'string',
          description: 'title, section outline with key points per section, tone, target length',
        },
        title: { type: 'string', description: 'document/chapter title, when there is one' },
        context: {
          type: 'string',
          description:
            'reference material: facts, figures, quotes, sources gathered from the conversation, attachments and web_search',
        },
        afterBlockIndex: {
          type: 'integer',
          description:
            'insert after this block index (-1 = document start); omitted = whole document',
        },
        replaceDocument: {
          type: 'boolean',
          description:
            'true replaces all existing content (only when the user asked for a rewrite)',
        },
      },
      required: ['plan'],
    },
  },
  {
    name: 'replace_blocks',
    description:
      "Replace a block range with new restricted HTML (rewrite/translate/condense/expand; block count may differ). New blocks inherit the replaced blocks' formatting, and a rewritten <table> keeps column widths, borders, shading and unchanged cells — never restore formatting afterwards.",
    inputSchema: {
      type: 'object',
      properties: {
        startBlockIndex: { type: 'integer', description: 'start block index (0-based, inclusive)' },
        endBlockIndex: { type: 'integer', description: 'end block index (inclusive)' },
        html: {
          type: 'string',
          description:
            'replacement restricted HTML fragment; <span data-tab></span> is a tab character',
        },
      },
      required: ['startBlockIndex', 'endBlockIndex', 'html'],
    },
  },
  {
    name: 'replace_selection',
    description:
      "Replace exactly the selected text (the <sel>…</sel> span) with inline content, leaving the rest of the block untouched. New text inherits the selection's formatting unless styled. Requires a range selection inside one paragraph/heading/list item; for blocks use replace_blocks.",
    inputSchema: {
      type: 'object',
      properties: {
        html: {
          type: 'string',
          description:
            'replacement inline content: plain text or restricted inline HTML (strong em u s a br formula)',
        },
      },
      required: ['html'],
    },
  },
  {
    name: 'apply_ops',
    description:
      `Run formatting/structure ops as one atomic transaction: ${opNames().join(', ')}. Before the first call load the relevant ops guide via load_guide(["ops-format"|"ops-structure"|"ops-table"|"ops-fields"]) unless already in context. ` +
      'Each op is a flat { op, target?, ...fields } object; fields are patches (present = set, null = clear, absent = untouched). Any invalid op rejects the whole batch with its usage line.',
    inputSchema: {
      type: 'object',
      properties: {
        ops: {
          type: 'array',
          description:
            'ops executed in order, e.g. [{"op":"setFont","target":{"nodeType":"docHeading"},"color":"#FF0000"}]',
          items: { type: 'object' },
        },
        dryRun: {
          type: 'boolean',
          description: 'validate and return the plan without changing the document',
        },
      },
      required: ['ops'],
    },
  },
  {
    name: 'read_revisions',
    description:
      'List every pending tracked revision (insertions, deletions, formatting/move/table changes) with its id, type, author, date, block index, the affected text and, for formatting changes, what changed. Ids are positional (r1 = first in document order) and renumber after every edit, so read again before accept_changes / reject_changes.',
    inputSchema: { type: 'object', properties: {}, required: [] },
  },
  {
    name: 'accept_changes',
    description:
      'Accept pending tracked changes: insertions become plain text, deleted text disappears, new formatting stays. Select with all: true, ids from read_revisions, or any combination of author / type / blockIndex / blockRange / before. Only when the user asks to accept changes.',
    inputSchema: {
      type: 'object',
      properties: {
        all: { type: 'boolean', description: 'true = every pending change' },
        ids: {
          type: 'array',
          items: { type: 'string' },
          description:
            'revision ids from read_revisions (r1, r2, …); positional, so re-read after any edit',
        },
        author: { type: 'string', description: 'only changes by this author (case-insensitive)' },
        type: {
          type: 'string',
          enum: ['insertion', 'deletion', 'formatting', 'move'],
          description: 'only changes of this type',
        },
        blockIndex: { type: 'integer', description: 'only changes inside this block' },
        blockRange: {
          type: 'array',
          items: { type: 'integer' },
          minItems: 2,
          maxItems: 2,
          description: '[from, to] block indexes, inclusive',
        },
        before: { type: 'string', description: 'ISO date; only changes recorded before it' },
      },
      required: [],
    },
  },
  {
    name: 'reject_changes',
    description:
      'Reject pending tracked changes: inserted text disappears, deleted text is restored, formatting goes back to what it was. Same selector as accept_changes. Only when the user asks to reject changes.',
    inputSchema: {
      type: 'object',
      properties: {
        all: { type: 'boolean', description: 'true = every pending change' },
        ids: {
          type: 'array',
          items: { type: 'string' },
          description:
            'revision ids from read_revisions (r1, r2, …); positional, so re-read after any edit',
        },
        author: { type: 'string', description: 'only changes by this author (case-insensitive)' },
        type: {
          type: 'string',
          enum: ['insertion', 'deletion', 'formatting', 'move'],
          description: 'only changes of this type',
        },
        blockIndex: { type: 'integer', description: 'only changes inside this block' },
        blockRange: {
          type: 'array',
          items: { type: 'integer' },
          minItems: 2,
          maxItems: 2,
          description: '[from, to] block indexes, inclusive',
        },
        before: { type: 'string', description: 'ISO date; only changes recorded before it' },
      },
      required: [],
    },
  },
  {
    name: 'read_comments',
    description:
      'List all comment threads (including resolved ones) with ids, authors, anchored block indexes and anchor text. Unresolved threads already ride along in the message context; use this for the full picture.',
    inputSchema: { type: 'object', properties: {}, required: [] },
  },
  {
    name: 'reply_comment',
    description:
      'Add a reply to a comment thread: after completing a requested change (summarize what changed), or to answer/ask back when the comment is a question or is ambiguous.',
    inputSchema: {
      type: 'object',
      properties: {
        parentId: { type: 'string', description: 'id of the comment thread to reply to' },
        text: { type: 'string', description: 'reply text' },
      },
      required: ['parentId', 'text'],
    },
  },
  {
    name: 'resolve_comment',
    description:
      'Mark a comment thread as resolved. Only after the requested change was applied (reply first), or when the user explicitly asked to resolve.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'id of the comment thread to resolve' },
      },
      required: ['id'],
    },
  },
  {
    name: 'insert_footnote',
    description:
      'Add a footnote: a superscript reference mark goes into the block (right after afterText, else at its end) and the note text prints at the bottom of that page. Use for sources, asides and clarifications the user asks to footnote.',
    inputSchema: {
      type: 'object',
      properties: {
        blockIndex: { type: 'integer', description: 'block that gets the reference mark' },
        afterText: {
          type: 'string',
          description: 'exact text in that block the mark follows; omitted = end of the block',
        },
        text: { type: 'string', description: 'the note text (\\n separates paragraphs)' },
      },
      required: ['blockIndex', 'text'],
    },
  },
  {
    name: 'insert_endnote',
    description:
      'Add an endnote (same as insert_footnote, but the text collects at the end of the document). Use when the document already uses endnotes or the user asks for them.',
    inputSchema: {
      type: 'object',
      properties: {
        blockIndex: { type: 'integer', description: 'block that gets the reference mark' },
        afterText: {
          type: 'string',
          description: 'exact text in that block the mark follows; omitted = end of the block',
        },
        text: { type: 'string', description: 'the note text (\\n separates paragraphs)' },
      },
      required: ['blockIndex', 'text'],
    },
  },
  {
    name: 'delete_note',
    description:
      'Remove a footnote or endnote together with its reference mark; ids from read_notes.',
    inputSchema: {
      type: 'object',
      properties: {
        kind: { type: 'string', enum: ['footnote', 'endnote'] },
        id: { type: 'string', description: 'note id from read_notes' },
      },
      required: ['kind', 'id'],
    },
  },
  {
    name: 'edit_note',
    description:
      'Change the text of an existing footnote or endnote in place (findReplace inside the note): the note keeps its id, reference mark and formatting. Use for a typo or a citation fix instead of delete_note + insert_footnote.',
    inputSchema: {
      type: 'object',
      properties: {
        kind: {
          type: 'string',
          enum: ['footnote', 'endnote'],
          description: 'omit when the id is unambiguous across footnotes and endnotes',
        },
        id: { type: 'string', description: 'note id from read_notes' },
        find: { type: 'string', description: 'exact text inside the note to replace' },
        replace: { type: 'string', description: 'replacement text ("" deletes the match)' },
        matchCase: { type: 'boolean', description: 'defaults to true' },
      },
      required: ['id', 'find', 'replace'],
    },
  },
  {
    name: 'read_notes',
    description:
      'List every footnote and endnote with its id, number, the block holding its reference mark and its text.',
    inputSchema: { type: 'object', properties: {}, required: [] },
  },
  {
    name: 'add_comment',
    description:
      'Start a new comment thread on a block or on an exact text span inside it, without changing the document: review notes, questions, suggestions the user should decide on.',
    inputSchema: {
      type: 'object',
      properties: {
        blockIndex: { type: 'integer', description: 'block to annotate' },
        text: {
          type: 'string',
          description:
            'exact text inside the block to anchor the comment to; omitted = the whole block',
        },
        occurrence: {
          type: 'integer',
          description: 'which match to anchor when text occurs more than once (1 = first)',
        },
        comment: { type: 'string', description: 'comment body; \\n starts a new paragraph' },
        author: { type: 'string', description: 'author name; default: the AI author' },
        initials: { type: 'string', description: 'author initials shown in the margin' },
      },
      required: ['blockIndex', 'comment'],
    },
  },
  {
    name: 'delete_comment',
    description:
      'Delete a comment. A thread root with replies is refused unless withReplies is true; a reply id deletes just that reply.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'id of the comment to delete' },
        withReplies: {
          type: 'boolean',
          description: 'also delete the replies of a thread root (default false)',
        },
      },
      required: ['id'],
    },
  },
  {
    name: 'web_search',
    description:
      'Search the web for textual information (references/data/facts). Use when you need up-to-date information or are unsure about a fact. Returns titles/links/snippets.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'search keywords' },
        maxResults: { type: 'integer', description: 'maximum number of results, default 6' },
      },
      required: ['query'],
    },
  },
  {
    name: 'image_search',
    description:
      'Search for images. Returns a list of image imageUrl entries; after picking one, insert it into the document with insert_image.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'image search keywords (English works better)' },
        maxResults: { type: 'integer', description: 'maximum number of results, default 8' },
      },
      required: ['query'],
    },
  },
  {
    name: 'analyze_media',
    description:
      'Look at a picture that is in the document and answer questions about it, or analyze image/audio/video given by URL or local file path; returns the analysis as text. An image block in the document carries no text of its own — read_blocks cannot tell you what a picture shows, so this is the only way to see it. Pass blockIndex for an image block listed by get_document_context, and/or mediaUrls.',
    inputSchema: {
      type: 'object',
      properties: {
        blockIndex: {
          type: 'integer',
          description:
            'block index of an image block of the document, as listed by get_document_context',
        },
        mediaUrls: {
          type: 'array',
          items: { type: 'string' },
          description:
            'media URLs or local file paths (image/audio/video); optional when blockIndex is given',
        },
        requirements: {
          type: 'string',
          description:
            'analysis requirements (English): what to extract, or the question to answer about the media',
        },
      },
      required: ['requirements'],
    },
  },
  {
    name: 'insert_image',
    description:
      "Insert an image into the document at the cursor / end of the document. Give url (a direct image link, e.g. an imageUrl from image_search) or attachmentIndex (0-based index from the attachment list — use this to put the user's uploaded image into the document).",
    inputSchema: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'direct image link' },
        attachmentIndex: {
          type: 'integer',
          description: '0-based index of an image attachment from the attachment list',
        },
        maxWidthPx: { type: 'integer', description: 'maximum width (px), default 480' },
      },
    },
  },
  {
    name: 'crop_image',
    description:
      'Crop a 0-1 fractional region of an image attachment (x/y top-left, width/height size) and insert it into the document at the cursor or after a block. For keeping a chart, signature or screenshot area from a scan.',
    inputSchema: {
      type: 'object',
      properties: {
        attachmentIndex: {
          type: 'integer',
          description: '0-based index of an image attachment from the attachment list',
        },
        x: {
          type: 'number',
          description: 'left edge as a 0-1 fraction of image width (default 0)',
        },
        y: {
          type: 'number',
          description: 'top edge as a 0-1 fraction of image height (default 0)',
        },
        width: {
          type: 'number',
          description: 'crop width as a 0-1 fraction of image width (default 1)',
        },
        height: {
          type: 'number',
          description: 'crop height as a 0-1 fraction of image height (default 1)',
        },
        afterBlockIndex: {
          type: 'integer',
          description: 'insert after this block (-1 = start of document); omit = at the cursor',
        },
        maxWidthPx: { type: 'integer', description: 'maximum width (px), default 480' },
      },
      required: ['attachmentIndex'],
    },
  },
  {
    name: 'image_to_document',
    description:
      'Convert an image attachment (scan, printed page, screenshot) into an editable Word (.docx) with local OCR + layout analysis (no network). target "new" (default) creates a file in a new tab; "current" inserts into the open document (afterBlockIndex -1 = start; omit = after cursor). Graphics stay as a page underlay; OCR text is machine-read — proofread it.',
    inputSchema: {
      type: 'object',
      properties: {
        attachmentIndex: {
          type: 'integer',
          description: '0-based index of an image attachment from the attachment list',
        },
        target: {
          type: 'string',
          enum: ['new', 'current'],
          description: 'where the result goes: new file+tab (default) or into the open document',
        },
        afterBlockIndex: {
          type: 'integer',
          description:
            'target "current" only: insert after this block (-1 = start); omit = after the cursor block',
        },
        title: { type: 'string', description: 'title / file name for the new document (optional)' },
      },
      required: ['attachmentIndex'],
    },
  },
  {
    name: 'generate_image',
    description:
      'Generate an illustration with AI from a text prompt and insert it into the document (at the cursor / end of document). For illustration/diagram-style art that image_search cannot find, or when the user asks to generate/draw a picture.',
    inputSchema: {
      type: 'object',
      properties: {
        prompt: {
          type: 'string',
          description: 'detailed English description of the image to generate',
        },
        aspectRatio: {
          type: 'string',
          description: 'e.g. "1:1", "16:9", "4:3"; omit for the default',
        },
        maxWidthPx: { type: 'integer', description: 'maximum width (px), default 480' },
      },
      required: ['prompt'],
    },
  },
  {
    name: 'insert_chart',
    description:
      'Insert a chart (saved as a native Word chart). Data must be real: from the document content or web_search results — do not make up numbers.',
    inputSchema: {
      type: 'object',
      properties: {
        kind: { type: 'string', enum: ['bar', 'line', 'pie'], description: 'chart type' },
        title: { type: 'string', description: 'chart title' },
        categories: {
          type: 'array',
          items: { type: 'string' },
          description: 'category (x axis / sector) labels',
        },
        series: {
          type: 'array',
          description:
            'data series; values match categories length, null for missing; pie uses only the first series',
          items: {
            type: 'object',
            properties: {
              name: { type: 'string' },
              values: { type: 'array', items: { type: ['number', 'null'] } },
            },
            required: ['values'],
          },
        },
        afterBlockIndex: {
          type: 'integer',
          description:
            'insert after this block index; -1 = start of document; omitted = after the block containing the cursor',
        },
      },
      required: ['kind', 'categories', 'series'],
    },
  },
  {
    name: 'edit_chart',
    description:
      'Edit an existing chart block (title, categories, series names/values). Category count and values per series must match the original — points cannot be added or removed.',
    inputSchema: {
      type: 'object',
      properties: {
        blockIndex: { type: 'integer', description: 'block index of the chart' },
        title: { type: 'string', description: 'new title (omit to keep)' },
        categories: {
          type: 'array',
          items: { type: ['string', 'null'] },
          description:
            'new category labels, same length as the original; pass null for positions to keep',
        },
        series: {
          type: 'array',
          description: 'series to change',
          items: {
            type: 'object',
            properties: {
              index: { type: 'integer', description: 'series index (0-based)' },
              name: { type: 'string', description: 'new series name (omit to keep)' },
              values: {
                type: 'array',
                items: { type: ['number', 'null'] },
                description:
                  'new values, same length as the original series; pass null for positions to keep',
              },
            },
            required: ['index'],
          },
        },
      },
      required: ['blockIndex'],
    },
  },
  {
    name: 'set_header_footer',
    description:
      'Set the page header or footer text (the current contents are listed in the message context). Plain text; \\n separates lines; the tokens {PAGE} and {NUMPAGES} become live page-number fields; an empty string clears the text. ' +
      'Per-line alignment/styling of the existing header/footer is preserved; images in it are untouched. view "first"/"even" writes the different-first-page / even-page variant (enabling that setting if needed).',
    inputSchema: {
      type: 'object',
      properties: {
        kind: { type: 'string', enum: ['header', 'footer'] },
        text: {
          type: 'string',
          description: 'new text; \\n between lines; may contain {PAGE} / {NUMPAGES}; "" clears',
        },
        view: {
          type: 'string',
          enum: ['default', 'first', 'even'],
          description: 'which variant to write (default when omitted)',
        },
      },
      required: ['kind', 'text'],
    },
  },
  PAGE_SETUP_TOOL,
  SECTION_BREAK_TOOL,
  DEFINE_STYLE_TOOL,
  LIST_STYLES_TOOL,
  LIST_TEMPLATES_TOOL,
  APPLY_TEMPLATE_TOOL,
  SAVE_TEMPLATE_TOOL,
  {
    name: 'new_document',
    description:
      'Create a NEW BLANK document (same as File > New / Ctrl+N): a new tab or window with one empty paragraph, ready for typing or for apply_template. If the current document has unsaved changes a confirmation dialog may appear. This does not write any content; to create a document that already contains content use create_document.',
    inputSchema: { type: 'object', properties: {}, required: [] },
  },
  SET_WATERMARK_TOOL,
  INSERT_TEXT_BOX_TOOL,
  INSERT_PICTURE_TOOL,
  {
    name: 'create_document',
    description:
      'Create a new standalone file in the default save folder and open it in a new tab; the current document is not modified. ' +
      'type docx (default) and pdf take the same restricted HTML as insert_content; md takes Markdown; html takes a complete standalone page. For docx, optional images (attachmentIndex) and charts (insert_chart shape) are added after the content; afterBlockIndex is 0-based in the supplied content and omitted appends at the end.',
    inputSchema: {
      type: 'object',
      properties: {
        type: {
          type: 'string',
          enum: ['docx', 'pdf', 'md', 'html'],
          description: "target file type (default 'docx')",
        },
        title: { type: 'string', description: 'document title, used as the file name' },
        content: {
          type: 'string',
          description:
            'full document content: restricted HTML for docx/pdf, Markdown for md, a complete HTML page for html',
        },
        images: {
          type: 'array',
          description: 'docx only: image attachments to add after the content',
          items: {
            type: 'object',
            properties: {
              attachmentIndex: { type: 'integer', description: '0-based image attachment index' },
              afterBlockIndex: {
                type: 'integer',
                description: 'insert after this content block; omit = append',
              },
              maxWidthPx: { type: 'integer', description: 'max width px (default 480)' },
            },
            required: ['attachmentIndex'],
          },
        },
        charts: {
          type: 'array',
          description:
            'docx only: native Word charts to add after the content (same fields as insert_chart)',
          items: {
            type: 'object',
            properties: {
              kind: { type: 'string', enum: ['bar', 'line', 'pie'] },
              title: { type: 'string' },
              categories: { type: 'array', items: { type: 'string' } },
              series: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    name: { type: 'string' },
                    values: { type: 'array', items: { type: ['number', 'null'] } },
                  },
                  required: ['values'],
                },
              },
              afterBlockIndex: {
                type: 'integer',
                description: 'insert after this content block; omit = append',
              },
            },
            required: ['kind', 'categories', 'series'],
          },
        },
      },
      required: ['title', 'content'],
    },
  },
  MIND_MAP_TOOL,
]

/**
 * App-owned header/footer state, handed to the tool executor. Writes run the
 * same commit path as on-canvas editing (variant routing, per-section edits,
 * dirty flags), so the docx save path needs no changes.
 */
export interface AiHeaderFooterAccess {
  read(): AiHfState
  /** returns an error message, or null on success */
  set(kind: 'header' | 'footer', view: 'default' | 'first' | 'even', text: string): string | null
}

/**
 * The App-owned comments store, handed to the tool executor. Mutations run
 * the same review-actions code paths as the comments pane, so AI replies and
 * resolves behave exactly like manual ones (anchors, dirty flags, docx save).
 */
/** Document-level stores beyond the PM doc (styles.xml, the page watermark), handed to the tool executor. */
export interface AiDocExtras {
  styles?: AiStyleAccess
  watermark?: AiWatermarkAccess
  /** protection (read-only or enforced tracked changes) forbids accepting / rejecting revisions */
  revisionsLocked?: boolean
  /** tracked changes in notes, header / footer parts and textboxes */
  storyRevisions?: StoryRevisionAccess
}

export interface AiCommentsAccess {
  list(): CommentInfo[]
  /** false when the parent thread or its anchor no longer exists */
  reply(parentId: string, text: string): boolean
  /** false when the thread does not exist */
  resolve(id: string): boolean
  /** new thread anchored to the range; the new comment's id, null when the range holds no text */
  add?(range: { from: number; to: number }, text: string, meta: CommentAuthorMeta): string | null
  /** the comment and its replies, anchors included; false when the id does not exist */
  remove?(id: string): boolean
}

export interface CommentAuthorMeta {
  author?: string
  initials?: string
}

/**
 * Selection frozen at context build, valid only while `doc` is still the live
 * document. A user click elsewhere keeps the doc identical (selection-only
 * transaction) so the freeze holds; once any edit lands, the live selection —
 * which ProseMirror has remapped through those edits — is the correct target
 * again and the frozen block indexes would drift, so the freeze is dropped.
 */
export interface FrozenSelection {
  scope: SelectionScope
  doc: ProseMirrorNode
}

export interface ToolExecution {
  /** result text fed back to the model */
  output: string
  isError?: boolean
  /** true when the tool changed the document */
  mutated: boolean
  /** short human-readable label for the chat activity chip */
  summary: string
  /** UI-only side channel (never enters the LLM context) */
  display?: ToolDisplay
}

export const PROTECTED_DOC_ERROR =
  'Nothing was changed: the document is protected (Restrict Editing) and only its editable regions can be changed. ' +
  'This edit fell outside them. Put the content inside an editable region, or tell the user the document is locked there.'
export const PROTECTED_DOC_PARTIAL =
  'Part of this edit fell outside the editable regions of this protected document and was not applied; check the result with get_document_context before reporting it.'

const fail = (summary: string, output: string): ToolExecution => ({
  output,
  isError: true,
  mutated: false,
  summary,
})

const clipText = (text: string, max: number): string =>
  text.length > max ? `${text.slice(0, max)}…` : text

/**
 * A model that saw gateway-flattened tool results can regurgitate them as the
 * html argument (raw {"index":…} block dumps, literal </tool_response> tags);
 * reject those so protocol artifacts never land in the document as text.
 */
function toolEchoError(html: string): string | null {
  if (/<\/?tool_response>/i.test(html)) {
    return 'html contains a literal <tool_response> tag — that is tool-protocol output, not document content; retry with the actual restricted-HTML fragment'
  }
  // the context/read dump shape is screened anywhere in the payload (fenced or
  // prose-wrapped dumps included) — it is never legitimate document content
  if (/"index"\s*:\s*\d+\s*,\s*"type"\s*:\s*"/.test(html)) {
    return 'html contains a raw JSON block dump, not an HTML fragment; retry with restricted HTML (e.g. <p>…</p>)'
  }
  // unwrap only a fully fenced payload; an embedded fence inside otherwise
  // valid HTML must not shadow the real content
  let candidate = html.trim()
  const fence = /^```[a-z]*\s*([\s\S]*?)```\s*$/i.exec(candidate)
  if (fence) candidate = fence[1].trim()
  if (!/^[[{]/.test(candidate)) return null
  try {
    JSON.parse(candidate)
    return 'html is raw JSON, not an HTML fragment; retry with restricted HTML (e.g. <p>…</p>)'
  } catch {
    return null // brace-led plain text is legitimate content
  }
}

/** <sel> only marks the user's selection in the context; a model echoing it would write the marker into the document */
function contextMarkerError(html: string): string | null {
  return /<\/?sel\s*>/i.test(html)
    ? 'html contains <sel>: that marker only delimits the selection in the context and is not document content; retry without it'
    : null
}

/** the range selection tools act on: the frozen scope when valid, else the live selection; null for a caret */
function selectionRange(
  editor: Editor,
  scope?: SelectionScope | null,
): { from: number; to: number } | null {
  if (scope) {
    if (!scope.isRange) return null
    if (scope.from !== undefined && scope.to !== undefined && scope.from < scope.to)
      return { from: scope.from, to: scope.to }
  }
  const { from, to, empty } = editor.state.selection
  return empty ? null : { from, to }
}

/** formatting the fragment expresses itself (tags), so it must not also be inherited from the old text */
const FRAGMENT_MARK_TYPES = new Set(['bold', 'italic', 'underline', 'strike', 'link'])
const REVISION_MARK_TYPES = new Set(['ins', 'del'])

/** Doc as last seen by the AI pipeline (context build / read / own write); a differing doc means the user edited in between. */
const docBaseline = new WeakMap<Editor, ProseMirrorNode>()

export function markDocSeen(editor: Editor): void {
  docBaseline.set(editor, editor.state.doc)
}

/** A streamed load tail is not a user edit: appending at the end keeps every block index the model saw valid. */
export function carryDocSeen(editor: Editor, before: ProseMirrorNode): void {
  if (docBaseline.get(editor) === before) docBaseline.set(editor, editor.state.doc)
}

function editedExternally(editor: Editor): boolean {
  const seen = docBaseline.get(editor)
  return seen !== undefined && seen !== editor.state.doc
}

/** tools addressing the document by block index: refused after an external edit until the model re-reads */
const INDEX_WRITE_SUMMARIES: Record<string, () => string> = {
  insert_content: () => t('aiSumInsertContent'),
  write_document: () => t('aiSumWriteDocument'),
  replace_blocks: () => t('aiSumReplaceContent'),
  replace_selection: () => t('aiSumReplaceSelection'),
  apply_ops: () => t('aiSumApplyCommands'),
  insert_chart: () => t('aiSumInsertChart'),
  edit_chart: () => t('aiSumEditChart'),
  insert_section_break: () => t('aiSumInsertSectionBreak'),
  accept_changes: () => t('aiSumAcceptChanges'),
  reject_changes: () => t('aiSumRejectChanges'),
  insert_text_box: () => t('aiSumInsertTextBox'),
  insert_picture: () => t('aiSumInsertPicture'),
  insert_footnote: () => t('aiSumInsertFootnote'),
  insert_endnote: () => t('aiSumInsertEndnote'),
  add_comment: () => t('aiSumAddComment'),
}

/** set_page_setup only addresses the document by index through blockIndex; section / all-sections stay valid */
function staleSummaryOf(call: AgentToolCall): (() => string) | undefined {
  if (call.name === 'set_page_setup') {
    const { blockIndex } = call.input
    return blockIndex === undefined || blockIndex === null
      ? undefined
      : () => t('aiSumSetPageSetup')
  }
  return INDEX_WRITE_SUMMARIES[call.name]
}

const STALE_DOC_ERROR =
  'The document was edited by the user since it was last read; block indexes may be stale. ' +
  'Call get_document_context (or read_blocks) to get the current state, then retry.'

function rangeError(editor: Editor): string {
  return `block index invalid or out of range (the document has ${editor.state.doc.childCount} blocks); call get_document_context for fresh indexes`
}

/** the embedded picture of a top-level block; null when the block is not an image block */
function imageBlockSource(
  editor: Editor,
  index: unknown,
): { src: string; label: string | undefined } | null {
  if (!Number.isInteger(index)) return null
  const i = Number(index)
  const doc = editor.state.doc
  if (i < 0 || i >= doc.childCount) return null
  const node = doc.child(i)
  if (node.type.name !== 'docProtected' || node.attrs.blockType !== 'image') return null
  const src = typeof node.attrs.imageDataUrl === 'string' ? node.attrs.imageDataUrl : ''
  if (!src) return null
  return { src, label: typeof node.attrs.label === 'string' ? node.attrs.label : undefined }
}

function validRange(
  editor: Editor,
  start: unknown,
  end: unknown,
): { start: number; end: number } | null {
  const count = editor.state.doc.childCount
  if (!Number.isInteger(start) || !Number.isInteger(end)) return null
  const s = Number(start)
  const e = Number(end)
  // an out-of-range end must surface as an error, not silently clamp onto the wrong blocks
  if (s < 0 || e < s || e >= count) return null
  return { start: s, end: e }
}

/** Read the natural size of a dataURL image. */
function imageSizeOf(dataUrl: string): Promise<{ width: number; height: number }> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.onload = () => resolve({ width: img.naturalWidth || 1, height: img.naturalHeight || 1 })
    img.onerror = () => reject(new Error('image load failed'))
    img.src = dataUrl
  })
}

function loadImageElement(dataUrl: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.onload = () => resolve(img)
    img.onerror = () => reject(new Error('image load failed'))
    img.src = dataUrl
  })
}

type EmbeddableImage = {
  base64: string
  mime: 'image/png' | 'image/jpeg' | 'image/gif'
  width: number
  height: number
}

/** decode an attachment image; formats the docx cannot embed (e.g. webp) are converted to PNG */
async function imageSourceForEmbedding(
  base64: string,
  mimeHint: string,
): Promise<EmbeddableImage | { error: string }> {
  const sniffed = sniffImageMime(base64)
  let img: HTMLImageElement
  try {
    img = await loadImageElement(`data:${mimeHint};base64,${base64}`)
  } catch {
    return { error: 'the image could not be decoded' }
  }
  const width = img.naturalWidth || 1
  const height = img.naturalHeight || 1
  if (sniffed) return { base64, mime: sniffed, width, height }
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  if (!ctx) return { error: 'the image format is not supported and could not be converted' }
  ctx.drawImage(img, 0, 0, width, height)
  const png = canvas.toDataURL('image/png')
  return { base64: png.slice(png.indexOf(',') + 1), mime: 'image/png', width, height }
}

/** resolve an attachment index from the attachment list and read its image bytes */
async function attachmentImageSource(
  rawIndex: unknown,
  getAttachments?: () => readonly AttachmentMeta[],
): Promise<{ base64: string; mime: string; name: string; ext: string } | { error: string }> {
  const index = Number(rawIndex)
  const list = getAttachments?.() ?? []
  const att = Number.isInteger(index) ? list[index] : undefined
  if (!att) return { error: 'invalid attachmentIndex (0-based, see the attachment list)' }
  if (!ATTACHMENT_IMAGE_EXTS.has(att.ext))
    return {
      error: `${att.name} is not an image attachment; only png/jpg/jpeg/gif/webp images can be inserted`,
    }
  const result = await window.desktop.readAttachmentImage(att.path)
  if (!result.ok || !result.base64 || !result.mime)
    return { error: result.error ?? `could not read image attachment ${att.name}` }
  return { base64: result.base64, mime: result.mime, name: att.name, ext: att.ext }
}

const MAX_ATTACHMENT_TEXT_CHARS = 500_000

/** read every page of an attachment's extracted text (no model round-trips) */
async function readAttachmentTextFully(att: AttachmentMeta): Promise<string> {
  const chunks: string[] = []
  let offset = 0
  let total = Number.POSITIVE_INFINITY
  for (let guard = 0; guard < 100; guard++) {
    const result = await window.desktop.readAttachment(att.path, offset, 48_000)
    if (!result.ok) throw new Error(result.error ?? `could not read attachment ${att.name}`)
    const text = result.text ?? ''
    if (typeof result.totalChars === 'number') total = result.totalChars
    chunks.push(text)
    offset += text.length
    if (offset > MAX_ATTACHMENT_TEXT_CHARS)
      throw new Error(
        `attachment "${att.name}" text exceeds ${MAX_ATTACHMENT_TEXT_CHARS} characters; ask the user to split it`,
      )
    if (text.length === 0 || offset >= total) break
  }
  return chunks.join('')
}

/** Async tools: web search / image search / insert web image. */
async function executeAsyncTool(
  editor: Editor,
  call: AgentToolCall,
  signal?: AbortSignal,
  getAttachments?: () => readonly AttachmentMeta[],
  track?: AiTrack,
  numIds?: NumIds,
  scope?: SelectionScope | null,
): Promise<ToolExecution> {
  switch (call.name) {
    case 'insert_attachment_content': {
      const label = '插入附件内容'
      const list = getAttachments?.() ?? []
      const index = Number(call.input.attachmentIndex)
      const att = Number.isInteger(index) ? list[index] : undefined
      if (!att) return fail(label, 'invalid attachmentIndex (0-based, see the attachment list)')
      if (ATTACHMENT_IMAGE_EXTS.has(att.ext))
        return fail(
          label,
          `${att.name} is an image attachment; use insert_image or image_to_document instead`,
        )
      let text: string
      try {
        text = await readAttachmentTextFully(att)
      } catch (e) {
        return fail(label, e instanceof Error ? e.message : String(e))
      }
      if (signal?.aborted) return fail(label, 'stopped by the user; nothing was inserted')
      if (editor.isDestroyed) return fail(label, 'the document was closed')
      if (editedExternally(editor)) return fail(label, STALE_DOC_ERROR)
      const res = insertAttachmentText(
        editor,
        text,
        call.input,
        numIds ?? { bullet: null, ordered: null },
        track,
        scope,
      )
      if (!res.ok) return fail(label, res.error)
      markDocSeen(editor)
      return {
        output:
          `Copied attachment "${att.name}" directly into the document: ${res.blocks} block(s), ${res.chars} characters, ` +
          (res.blank ? 'inserted as the whole document.' : `inserted after block ${res.after}.`) +
          ' Body paragraphs/list items use the target paragraph current formatting; headings/lists use the current document own styles. The model did not retype the content. Block indexes changed; use get_document_context if you need current indexes. Reply with one short sentence; do not paste the content.',
        mutated: true,
        summary: t('aiSumInsertedBlocks', { count: res.blocks }),
      }
    }
    case 'web_search': {
      const query = String(call.input.query ?? '').trim()
      if (!query) return fail(t('aiSumWebSearch'), 'query must not be empty')
      const r = await window.desktop.webSearch(query, Number(call.input.maxResults) || 6)
      // a backend failure must not read as "no results" — the model would fabricate conclusions
      if (r.method === 'error') {
        return fail(
          t('aiSumWebSearch'),
          `web search failed (service error, not an empty result — you may retry): ${r.error ?? 'unknown error'}`,
        )
      }
      const lines: string[] = []
      if (r.answer) lines.push(`Direct answer: ${r.answer}\n`)
      r.results.forEach((it, i) =>
        lines.push(`${i + 1}. ${it.title}\n   ${it.url}\n   ${it.snippet}`),
      )
      return {
        output: lines.join('\n') || '(no results)',
        mutated: false,
        summary: t('aiSumWebSearchDone', { query, count: r.results.length }),
      }
    }
    case 'image_search': {
      const query = String(call.input.query ?? '').trim()
      if (!query) return fail(t('aiSumImageSearch'), 'query must not be empty')
      const r = await window.desktop.imageSearch(query, Number(call.input.maxResults) || 8)
      // a backend failure must not read as an empty gallery — the model would fabricate image choices
      if (r.method === 'error') {
        return fail(
          t('aiSumImageSearch'),
          `image search failed (service error, not an empty result — you may retry): ${r.error ?? 'unknown error'}`,
        )
      }
      const lines = r.images.map(
        (im, i) =>
          `${i + 1}. ${im.title || '(untitled)'} [${im.width ?? '?'}x${im.height ?? '?'}]\n   ${im.imageUrl}`,
      )
      return {
        output: lines.join('\n') || '(no images)',
        mutated: false,
        summary: t('aiSumImageSearchDone', { query, count: r.images.length }),
      }
    }
    case 'analyze_media': {
      const requirements = String(call.input.requirements ?? '').trim()
      if (!requirements) return fail(t('aiSumAnalyzeMedia'), 'requirements must not be empty')
      const urls: string[] = Array.isArray(call.input.mediaUrls)
        ? (call.input.mediaUrls as unknown[]).map(String).filter(Boolean)
        : []
      if (call.input.blockIndex !== undefined) {
        const image = imageBlockSource(editor, call.input.blockIndex)
        if (!image) {
          return fail(
            t('aiSumAnalyzeMedia'),
            `block ${String(call.input.blockIndex)} is not an image block of the document; call get_document_context for the current block list`,
          )
        }
        urls.unshift(image.src)
      }
      if (!urls.length) {
        return fail(
          t('aiSumAnalyzeMedia'),
          'give blockIndex (an image block of the document) or mediaUrls (URLs / local file paths)',
        )
      }
      const r = await window.desktop.analyzeMedia({ mediaUrls: urls, requirements })
      if (!r.text) return fail(t('aiSumAnalyzeMedia'), r.error ?? 'media analysis failed')
      // analysis text can be long: keep the head of it, like the other readers
      const MAX_ANALYSIS_CHARS = 6000
      const text =
        r.text.length > MAX_ANALYSIS_CHARS
          ? `${r.text.slice(0, MAX_ANALYSIS_CHARS)}\n…(truncated)`
          : r.text
      return { output: text, mutated: false, summary: t('aiSumAnalyzeMediaDone') }
    }
    case 'insert_picture':
      return insertPicture(editor, call, signal, getAttachments)
    case 'insert_image': {
      if (call.input.attachmentIndex !== undefined) {
        const maxW = Number(call.input.maxWidthPx) || 480
        const src = await attachmentImageSource(call.input.attachmentIndex, getAttachments)
        if ('error' in src) return fail(t('aiSumInsertImage'), src.error)
        const embedded = await imageSourceForEmbedding(src.base64, src.mime)
        if ('error' in embedded) return fail(t('aiSumInsertImage'), embedded.error)
        return insertImageBytes(editor, embedded, maxW, signal, {
          failLabel: t('aiSumInsertImage'),
          doneLabel: t('aiSumInsertImage'),
          blockLabel: 'Image (attachment)',
        })
      }
      const url = String(call.input.url ?? '')
      if (!/^https?:\/\//.test(url)) return fail(t('aiSumInsertImage'), 'invalid url')
      return insertImageFromUrl(editor, url, Number(call.input.maxWidthPx) || 480, signal, {
        failLabel: t('aiSumInsertImage'),
        doneLabel: t('aiSumInsertWebImage'),
        blockLabel: 'Image (web)',
      })
    }
    case 'crop_image':
      return cropImageAttachment(editor, call, signal, getAttachments)
    case 'image_to_document':
      return convertImageAttachmentToDocument(editor, call, signal, getAttachments, track)
    case 'generate_image': {
      const prompt = String(call.input.prompt ?? '').trim()
      if (!prompt) return fail(t('aiSumGenerateImage'), 'prompt must not be empty')
      const aspectRatio = String(call.input.aspectRatio ?? '').trim()
      const generated = await window.desktop.aiGenerateImage({
        prompt,
        ...(aspectRatio ? { aspectRatio } : {}),
      })
      if (signal?.aborted)
        return fail(t('aiSumGenerateImage'), 'stopped by the user; the image was not inserted')
      if (!generated.url) {
        return fail(t('aiSumGenerateImage'), generated.error ?? 'image generation failed')
      }
      return insertImageFromUrl(
        editor,
        generated.url,
        Number(call.input.maxWidthPx) || 480,
        signal,
        {
          failLabel: t('aiSumGenerateImage'),
          doneLabel: t('aiSumInsertedGenImage'),
          blockLabel: 'Image (AI)',
        },
      )
    }
    case 'create_document': {
      const typeRaw = call.input.type === undefined ? 'docx' : String(call.input.type)
      if (typeRaw !== 'docx' && typeRaw !== 'pdf' && typeRaw !== 'md' && typeRaw !== 'html')
        return fail(t('aiSumCreateDocument'), 'type must be one of docx/pdf/md/html')
      const type: CreateDocumentType = typeRaw
      const title = String(call.input.title ?? '').trim()
      if (!title) return fail(t('aiSumCreateDocument'), 'title must not be empty')
      const content = String(call.input.content ?? '')
      if (!content.trim()) return fail(t('aiSumCreateDocument'), 'content must not be empty')
      if (type !== 'md') {
        const echo = toolEchoError(content)
        if (echo) return fail(t('aiSumCreateDocument'), echo)
      }
      if (type === 'docx' || type === 'pdf') {
        // the new docx tab fills itself after this tool already returned, so
        // unparseable HTML must be rejected here, where the model can retry
        try {
          if (parseHtmlFragment(content, { bullet: null, ordered: null }).length === 0)
            return fail(t('aiSumCreateDocument'), 'content did not parse into any content blocks')
        } catch (e) {
          return fail(t('aiSumCreateDocument'), e instanceof Error ? e.message : String(e))
        }
      }
      const rawImages = Array.isArray(call.input.images) ? (call.input.images as unknown[]) : []
      const rawCharts = Array.isArray(call.input.charts) ? (call.input.charts as unknown[]) : []
      if ((rawImages.length > 0 || rawCharts.length > 0) && type !== 'docx')
        return fail(
          t('aiSumCreateDocument'),
          'images and charts are only supported when type is docx',
        )
      if (rawImages.length > 20)
        return fail(t('aiSumCreateDocument'), 'at most 20 images per document')
      if (rawCharts.length > 10)
        return fail(t('aiSumCreateDocument'), 'at most 10 charts per document')
      const images: CreateDocImage[] = []
      for (const raw of rawImages) {
        const entry = (raw ?? {}) as Record<string, unknown>
        const src = await attachmentImageSource(entry.attachmentIndex, getAttachments)
        if ('error' in src) return fail(t('aiSumCreateDocument'), src.error)
        const embedded = await imageSourceForEmbedding(src.base64, src.mime)
        if ('error' in embedded) return fail(t('aiSumCreateDocument'), embedded.error)
        const maxW = Number(entry.maxWidthPx) || 480
        const scale = Math.min(1, maxW / embedded.width)
        const widthPx = Math.max(1, Math.round(embedded.width * scale))
        const heightPx = Math.max(1, Math.round(embedded.height * scale))
        const after = Number(entry.afterBlockIndex)
        images.push({
          base64: embedded.base64,
          mime: embedded.mime,
          widthPx,
          heightPx,
          label: 'Image (attachment)',
          ...(entry.afterBlockIndex !== undefined && Number.isInteger(after)
            ? { afterBlockIndex: after }
            : {}),
        })
      }
      const charts: CreateDocChart[] = []
      for (const raw of rawCharts) {
        const entry = (raw ?? {}) as Record<string, unknown>
        const kind = String(entry.kind ?? '')
        if (!['bar', 'line', 'pie'].includes(kind))
          return fail(t('aiSumCreateDocument'), 'chart kind must be one of bar/line/pie')
        const categories = Array.isArray(entry.categories)
          ? entry.categories.map((c) => String(c ?? ''))
          : []
        const seriesIn = Array.isArray(entry.series) ? entry.series : []
        if (categories.length === 0 || seriesIn.length === 0)
          return fail(t('aiSumCreateDocument'), 'chart categories and series must not be empty')
        const series = seriesIn.map((s, i) => {
          const item = (s ?? {}) as Record<string, unknown>
          const values = Array.isArray(item.values) ? item.values : []
          return {
            name: String(item.name ?? `Series ${i + 1}`),
            values: categories.map((_, j) => {
              const v = values[j]
              const n = Number(v)
              return v != null && Number.isFinite(n) ? n : null
            }),
          }
        })
        const after = Number(entry.afterBlockIndex)
        charts.push({
          kind: kind as CreateDocChart['kind'],
          ...(typeof entry.title === 'string' && entry.title.trim()
            ? { title: entry.title.trim() }
            : {}),
          categories,
          series,
          ...(entry.afterBlockIndex !== undefined && Number.isInteger(after)
            ? { afterBlockIndex: after }
            : {}),
        })
      }
      if (signal?.aborted && (images.length > 0 || charts.length > 0))
        return fail(t('aiSumCreateDocument'), 'stopped by the user; the document was not created')
      const r = await window.desktop.createDocument({
        type,
        title,
        content,
        ...(images.length > 0 ? { images } : {}),
        ...(charts.length > 0 ? { charts } : {}),
      })
      if (!r.ok) return fail(t('aiSumCreateDocument'), r.error ?? 'creating the document failed')
      const name = `${title}.${type}`
      const mediaNote =
        images.length > 0 || charts.length > 0
          ? ` Added ${images.length} image(s) and ${charts.length} chart(s) after the supplied content blocks.`
          : ''
      return {
        output:
          (r.path
            ? `Created the new document at ${r.path} and opened it in a new tab.`
            : `Created the new document "${name}" in a new tab; it saves itself into the default folder.`) +
          mediaNote +
          (type === 'docx' || type === 'pdf'
            ? layoutAuditNote(content, DEFAULT_TEXT_WIDTH_TWIPS, type)
            : ''),
        mutated: false,
        summary: t('aiSumCreatedDocument', { name }),
      }
    }
    default:
      return fail(t('aiSumUnknownTool'), call.name)
  }
}

/** magic-byte sniff: the fetch handler's content-type mapping defaults unknown
 *  types to jpeg, and a webp/svg mislabeled as jpeg breaks the exported docx */
export function sniffImageMime(base64: string): 'image/png' | 'image/jpeg' | 'image/gif' | null {
  let head: string
  try {
    head = atob(base64.slice(0, 12))
  } catch {
    return null
  }
  if (head.startsWith('\x89PNG')) return 'image/png'
  if (head.startsWith('GIF8')) return 'image/gif'
  if (head.charCodeAt(0) === 0xff && head.charCodeAt(1) === 0xd8) return 'image/jpeg'
  return null
}

/** set_watermark with an image: download / decode, then hand the measured bytes to the store */
async function setPictureWatermark(
  call: AgentToolCall,
  signal: AbortSignal | undefined,
  extras: AiDocExtras | undefined,
): Promise<ToolExecution> {
  const summary = t('aiSumSetWatermark')
  if (!extras?.watermark) return fail(summary, 'the watermark is not available here')
  const url = String(call.input.image).trim()
  if (!/^https?:\/\/|^data:image\//.test(url))
    return fail(summary, 'image must be an http(s) or data: image URL')
  const fetched = url.startsWith('data:')
    ? { base64: url.slice(url.indexOf(',') + 1) }
    : await window.desktop.fetchImage(url)
  if (signal?.aborted) return fail(summary, 'stopped by the user; the watermark was not set')
  if (!fetched)
    return fail(
      summary,
      'download failed (the image host refused or the link expired); do not retry this URL — pick a different result from the image search or search again',
    )
  const mime = sniffImageMime(fetched.base64)
  if (!mime) return fail(summary, 'unsupported image format (only png/jpg/gif can be embedded)')
  let natural: { width: number; height: number }
  try {
    natural = await imageSizeOf(`data:${mime};base64,${fetched.base64}`)
  } catch {
    return fail(summary, 'the image could not be decoded')
  }
  const resolved = resolvePictureWatermark(call.input, {
    base64: fetched.base64,
    mime,
    widthPx: natural.width,
    heightPx: natural.height,
  })
  if ('error' in resolved) return fail(summary, resolved.error)
  const error = extras.watermark.set(resolved.spec)
  if (error) return fail(summary, error)
  return {
    output: `Picture watermark set (${natural.width}x${natural.height}px source).`,
    mutated: false, // header part state, written on save
    summary,
  }
}

/** insert_picture: sized, optionally floating picture after a block */
async function insertPicture(
  editor: Editor,
  call: AgentToolCall,
  signal: AbortSignal | undefined,
  getAttachments?: () => readonly AttachmentMeta[],
): Promise<ToolExecution> {
  const summary = t('aiSumInsertPicture')
  const fromAttachment = call.input.attachmentIndex !== undefined
  const url = String(call.input.url ?? '')
  if (!fromAttachment && !/^https?:\/\/|^data:image\//.test(url))
    return fail(summary, 'give url (an http(s) or data: image URL) or attachmentIndex')
  let float: FloatSpec | undefined
  if (call.input.float !== undefined) {
    const r = resolveFloat(call.input.float)
    if ('error' in r) return fail(summary, r.error)
    float = r.float
  }
  const at = insertPosition(editor, call.input.afterBlockIndex)
  if ('error' in at) return fail(summary, at.error)
  let base64: string
  let mime: 'image/png' | 'image/jpeg' | 'image/gif'
  let natural: { width: number; height: number }
  if (fromAttachment) {
    const src = await attachmentImageSource(call.input.attachmentIndex, getAttachments)
    if ('error' in src) return fail(summary, src.error)
    if (signal?.aborted) return fail(summary, 'stopped by the user; the picture was not inserted')
    const embedded = await imageSourceForEmbedding(src.base64, src.mime)
    if ('error' in embedded) return fail(summary, embedded.error)
    base64 = embedded.base64
    mime = embedded.mime
    natural = { width: embedded.width, height: embedded.height }
  } else {
    const fetched = url.startsWith('data:')
      ? { base64: url.slice(url.indexOf(',') + 1) }
      : await window.desktop.fetchImage(url)
    if (signal?.aborted) return fail(summary, 'stopped by the user; the picture was not inserted')
    if (!fetched)
      return fail(
        summary,
        'download failed (the image host refused or the link expired); do not retry this URL — pick a different result from the image search or search again',
      )
    const detected = sniffImageMime(fetched.base64)
    if (!detected)
      return fail(summary, 'unsupported image format (only png/jpg/gif can be embedded)')
    base64 = fetched.base64
    mime = detected
    try {
      natural = await imageSizeOf(`data:${mime};base64,${base64}`)
    } catch {
      return fail(summary, 'the image could not be decoded')
    }
  }
  if (signal?.aborted) return fail(summary, 'stopped by the user; the picture was not inserted')
  const built = pictureNode({
    base64,
    mime,
    naturalWidth: natural.width,
    naturalHeight: natural.height,
    width: call.input.width,
    height: call.input.height,
    float,
    ...(typeof call.input.altText === 'string' ? { altText: call.input.altText } : {}),
  })
  if ('error' in built) return fail(summary, built.error)
  if (editedExternally(editor)) return fail(summary, STALE_DOC_ERROR)
  const pos = insertPosition(editor, call.input.afterBlockIndex)
  if ('error' in pos) return fail(summary, pos.error)
  editor.chain().insertContentAt(pos.pos, built.node).run()
  markDocSeen(editor)
  return {
    output: `Inserted the ${float ? 'floating ' : ''}picture (${built.widthPx}x${built.heightPx}px) after block ${at.after}.`,
    mutated: true,
    summary,
  }
}

/** download a direct image URL and insert it at the cursor as a protected image block */
async function insertImageFromUrl(
  editor: Editor,
  url: string,
  maxW: number,
  signal: AbortSignal | undefined,
  labels: { failLabel: string; doneLabel: string; blockLabel: string },
): Promise<ToolExecution> {
  const fetched = await window.desktop.fetchImage(url)
  // never write after the user hit stop (the download may resolve long after the abort)
  if (signal?.aborted)
    return fail(labels.failLabel, 'stopped by the user; the image was not inserted')
  if (!fetched)
    return fail(
      labels.failLabel,
      'download failed (the image host refused or the link expired); do not retry this URL — pick a different result from the image search or search again',
    )
  const mime = sniffImageMime(fetched.base64)
  if (!mime) {
    return fail(
      labels.failLabel,
      'unsupported image format (only png/jpg/gif can be embedded) — pick a different image',
    )
  }
  return insertImageBytes(editor, { base64: fetched.base64, mime }, maxW, signal, labels)
}

/** insert image bytes at the cursor as a protected image block (shared download/attachment path) */
async function insertImageBytes(
  editor: Editor,
  image: { base64: string; mime: string; width?: number; height?: number },
  maxW: number,
  signal: AbortSignal | undefined,
  labels: { failLabel: string; doneLabel: string; blockLabel: string },
): Promise<ToolExecution> {
  if (signal?.aborted)
    return fail(labels.failLabel, 'stopped by the user; the image was not inserted')
  const dataUrl = `data:${image.mime};base64,${image.base64}`
  let natural: { width: number; height: number }
  if (image.width && image.height) natural = { width: image.width, height: image.height }
  else {
    try {
      natural = await imageSizeOf(dataUrl)
    } catch {
      return fail(labels.failLabel, 'the image could not be decoded')
    }
  }
  if (signal?.aborted)
    return fail(labels.failLabel, 'stopped by the user; the image was not inserted')
  const scale = Math.min(1, maxW / natural.width)
  const w = Math.max(1, Math.round(natural.width * scale))
  const h = Math.max(1, Math.round(natural.height * scale))
  // The download can take long: user edits made meanwhile must keep the
  // freshness baseline stale, so only our own insertion may mark the doc
  // seen. Checked right before the write — there is no async gap after.
  const userEditedDuringFetch = editedExternally(editor)
  insertPictureAtSelection(editor, {
    dataUrl,
    base64: image.base64,
    mime: image.mime,
    widthPx: w,
    heightPx: h,
    label: labels.blockLabel,
  })
  if (!userEditedDuringFetch) markDocSeen(editor)
  return {
    output: `Inserted the image (${w}×${h}px).`,
    mutated: true,
    summary: labels.doneLabel,
  }
}

/** crop_image: cut a normalized region out of an image attachment and insert it as a picture */
async function cropImageAttachment(
  editor: Editor,
  call: AgentToolCall,
  signal: AbortSignal | undefined,
  getAttachments?: () => readonly AttachmentMeta[],
): Promise<ToolExecution> {
  const summary = t('aiSumInsertImage')
  const src = await attachmentImageSource(call.input.attachmentIndex, getAttachments)
  if ('error' in src) return fail(summary, src.error)
  if (signal?.aborted) return fail(summary, 'stopped by the user; the image was not inserted')
  const frac = (value: unknown, min: number, max: number, fallback: number): number => {
    const n = typeof value === 'number' ? value : Number(value)
    if (!Number.isFinite(n)) return fallback
    return Math.min(max, Math.max(min, n))
  }
  const x = frac(call.input.x, 0, 1, 0)
  const y = frac(call.input.y, 0, 1, 0)
  const width = frac(call.input.width, 0.0001, 1 - x, 1 - x)
  const height = frac(call.input.height, 0.0001, 1 - y, 1 - y)
  let img: HTMLImageElement
  try {
    img = await loadImageElement(`data:${src.mime};base64,${src.base64}`)
  } catch {
    return fail(summary, 'the image could not be decoded')
  }
  if (signal?.aborted) return fail(summary, 'stopped by the user; the image was not inserted')
  const nw = img.naturalWidth || 1
  const nh = img.naturalHeight || 1
  const sx = Math.max(0, Math.min(nw - 1, Math.round(x * nw)))
  const sy = Math.max(0, Math.min(nh - 1, Math.round(y * nh)))
  const sw = Math.max(1, Math.min(nw - sx, Math.round(width * nw)))
  const sh = Math.max(1, Math.min(nh - sy, Math.round(height * nh)))
  const canvas = document.createElement('canvas')
  canvas.width = sw
  canvas.height = sh
  const ctx = canvas.getContext('2d')
  if (!ctx) return fail(summary, 'canvas is not available')
  ctx.drawImage(img, sx, sy, sw, sh, 0, 0, sw, sh)
  const png = canvas.toDataURL('image/png')
  const base64 = png.slice(png.indexOf(',') + 1)
  if (call.input.afterBlockIndex !== undefined) {
    const at = insertPosition(editor, call.input.afterBlockIndex)
    if ('error' in at) return fail(summary, at.error)
    const built = pictureNode({ base64, mime: 'image/png', naturalWidth: sw, naturalHeight: sh })
    if ('error' in built) return fail(summary, built.error)
    if (editedExternally(editor)) return fail(summary, STALE_DOC_ERROR)
    const pos = insertPosition(editor, call.input.afterBlockIndex)
    if ('error' in pos) return fail(summary, pos.error)
    editor.chain().insertContentAt(pos.pos, built.node).run()
    markDocSeen(editor)
    return {
      output: `Inserted the cropped picture (${built.widthPx}x${built.heightPx}px) after block ${at.after}.`,
      mutated: true,
      summary,
    }
  }
  return insertImageBytes(
    editor,
    { base64, mime: 'image/png', width: sw, height: sh },
    Number(call.input.maxWidthPx) || 480,
    signal,
    { failLabel: summary, doneLabel: summary, blockLabel: 'Cropped image' },
  )
}

/** image_to_document: OCR an image attachment into a new .docx or into the open document */
async function convertImageAttachmentToDocument(
  editor: Editor,
  call: AgentToolCall,
  signal: AbortSignal | undefined,
  getAttachments?: () => readonly AttachmentMeta[],
  track?: AiTrack,
): Promise<ToolExecution> {
  const summary = t('aiSumCreateDocument')
  const index = Number(call.input.attachmentIndex)
  const list = getAttachments?.() ?? []
  const att = Number.isInteger(index) ? list[index] : undefined
  if (!att) return fail(summary, 'invalid attachmentIndex (0-based, see the attachment list)')
  if (!ATTACHMENT_IMAGE_EXTS.has(att.ext))
    return fail(summary, `${att.name} is not an image attachment`)
  if (signal?.aborted) return fail(summary, 'stopped by the user; the image was not converted')
  const title = typeof call.input.title === 'string' ? call.input.title.trim() : ''
  const target = call.input.target === 'current' ? 'current' : 'new'
  const result = await window.desktop.convertImageDocument(
    target === 'current'
      ? { path: att.path, mode: 'current' }
      : { path: att.path, ...(title ? { title } : {}) },
  )
  if (!result.ok) return fail(summary, result.error ?? 'image to document conversion failed')
  const results = result.pageResults ?? []
  const ocrPages = results.filter((r) => r.status === 'ocr').map((r) => r.page)
  const imagePages = results
    .filter((r) => r.status !== 'ok' && r.status !== 'ocr')
    .map((r) => r.page)
  const pageNotes = [
    result.pages ? `Pages: ${result.pages}.` : '',
    ocrPages.length > 0
      ? `OCR recovered text on page(s) ${ocrPages.join(', ')} — the text is machine-read, proofread it.`
      : '',
    imagePages.length > 0
      ? `Page(s) ${imagePages.join(', ')} could not be recovered as editable text and were kept as page image(s).`
      : '',
    result.warnings && result.warnings.length > 0 ? `Warnings: ${result.warnings.join('; ')}` : '',
  ].filter(Boolean)
  if (target === 'current') {
    if (!result.bytes) return fail(summary, 'the conversion returned no document bytes')
    if (signal?.aborted) return fail(summary, 'stopped by the user; the image was not inserted')
    let parsed
    try {
      parsed = await parseDocx(result.bytes)
    } catch (err) {
      return fail(
        summary,
        `the converted document could not be parsed: ${err instanceof Error ? err.message : String(err)}`,
      )
    }
    const converted = blocksToPmDoc(parsed.blocks, readSections(parsed), pmDocOptions(parsed))
    const nodes = converted.content ?? []
    if (nodes.length === 0) return fail(summary, 'the conversion produced no content blocks')
    const count = editor.state.doc.childCount
    const blank = isBlankDocument(editor)
    let after = -1
    if (!blank) {
      if (call.input.afterBlockIndex !== undefined) {
        const raw = Number(call.input.afterBlockIndex)
        if (!Number.isInteger(raw) || raw < -1 || raw >= count)
          return fail(summary, rangeError(editor))
        after = raw
      } else {
        after = getCursorBlockIndex(editor)
      }
    }
    if (signal?.aborted) return fail(summary, 'stopped by the user; the image was not inserted')
    if (editor.isDestroyed) return fail(summary, 'the document was closed')
    if (blank) {
      replaceBlockRange(editor, 0, count - 1, nodes, track)
    } else {
      if (editedExternally(editor)) return fail(summary, STALE_DOC_ERROR)
      insertBlocksAfter(editor, after, nodes, track)
    }
    markDocSeen(editor)
    return {
      output: [
        `Inserted ${nodes.length} block(s) from image attachment "${att.name}" into the current document` +
          (blank ? '.' : ` after block ${after}.`),
        'Pictures, charts and other graphics stay behind the text as a page underlay when the image had any.',
        ...pageNotes,
      ].join(' '),
      mutated: true,
      summary: t('aiSumInsertedBlocks', { count: nodes.length }),
    }
  }
  if (!result.path) return fail(summary, 'image to document conversion returned no file path')
  const parts = [
    `Converted image attachment "${att.name}" into a new Word document: ${result.path}`,
    'Pictures, charts and other graphics stay behind the text as a page underlay when the image had any.',
    ...pageNotes,
    'The new document is open in a new tab; the current document was not modified.',
  ].filter(Boolean)
  return { output: parts.join(' '), mutated: true, summary }
}

export function executeTool(
  editor: Editor,
  call: AgentToolCall,
  numIds: NumIds,
  track?: AiTrack,
  signal?: AbortSignal,
  frozen?: FrozenSelection | null,
  comments?: AiCommentsAccess,
  hf?: AiHeaderFooterAccess,
  writer?: AiDocWriter,
  pageSetup?: AiPageSetupAccess,
  extras?: AiDocExtras,
  notes?: AiNotesAccess,
  runCommand?: (id: string, payload?: string) => void,
  printDocument?: (request: PrintJobRequest) => Promise<PrintOutcome>,
  getAttachments?: () => readonly AttachmentMeta[],
  printContext?: PrintContext,
): ToolExecution | Promise<ToolExecution> {
  const scope = frozen && frozen.doc === editor.state.doc ? frozen.scope : null
  const staleSummary = staleSummaryOf(call)
  if (staleSummary && editedExternally(editor)) return fail(staleSummary(), STALE_DOC_ERROR)
  // A read-only protected document turns away edits outside its open regions
  // in a transaction filter, which the editing helpers cannot see: the tool
  // would still report its change, and the model would tell the user it was
  // made. The filter's counter tells a blocked edit apart.
  const perm = editor.storage.permRegions
  const blockedBefore = perm?.blocked ?? 0
  const docBefore = editor.state.doc
  const settle = (exec: ToolExecution): ToolExecution => {
    if (exec.mutated && !exec.isError && (perm?.blocked ?? 0) > blockedBefore) {
      if (editor.state.doc === docBefore)
        return fail(t('aiSumProtectedBlocked'), PROTECTED_DOC_ERROR)
      exec = { ...exec, output: `${exec.output}\n${PROTECTED_DOC_PARTIAL}` }
    }
    const readsDoc = call.name === 'get_document_context' || call.name === 'read_blocks'
    if (exec.mutated || (readsDoc && !exec.isError)) markDocSeen(editor)
    return exec
  }
  // Async tools take a separate Promise branch; the other sync tools keep returning
  // synchronously (doesn't break existing tests). No settle here: marking the doc
  // seen after the long download would baptize user edits made meanwhile —
  // insert_image maintains the baseline itself right at its synchronous write.
  if (call.name === 'print_document') {
    if (!printDocument) return fail('打印', '当前界面没有接上打印通道')
    return runPrintTool(call.input ?? {}, printDocument, printContext ?? {})
  }
  if (
    call.name === 'web_search' ||
    call.name === 'image_search' ||
    call.name === 'insert_attachment_content' ||
    call.name === 'insert_image' ||
    call.name === 'crop_image' ||
    call.name === 'image_to_document' ||
    call.name === 'insert_picture' ||
    call.name === 'generate_image' ||
    call.name === 'analyze_media' ||
    call.name === 'create_document'
  ) {
    return executeAsyncTool(editor, call, signal, getAttachments, track, numIds, scope)
  }
  if (call.name === 'write_document')
    return writeDocument(editor, call, numIds, track, signal, writer, pageSetup)
  if (call.name === 'set_watermark' && typeof call.input.image === 'string')
    return setPictureWatermark(call, signal, extras)
  return settle(
    executeSyncTool(
      editor,
      call,
      numIds,
      track,
      scope,
      comments,
      hf,
      pageSetup,
      extras,
      notes,
      runCommand,
    ),
  )
}

function layoutNote(html: string, pageSetup: AiPageSetupAccess | undefined, block: number): string {
  const section = pageSetup ? sectionOfBlock(pageSetup.list(), block) : undefined
  return layoutAuditNote(html, section ? textColumnWidthTwips(section) : undefined)
}

async function writeDocument(
  editor: Editor,
  call: AgentToolCall,
  numIds: NumIds,
  track: AiTrack | undefined,
  signal: AbortSignal | undefined,
  writer: AiDocWriter | undefined,
  pageSetup?: AiPageSetupAccess,
): Promise<ToolExecution> {
  const summary = t('aiSumWriteDocument')
  const plan = String(call.input.plan ?? '').trim()
  if (!plan) return fail(summary, 'plan must not be empty')
  if (!writer) return fail(summary, 'document writing is not available here')
  const count = editor.state.doc.childCount
  const afterRaw = call.input.afterBlockIndex
  let position: WritePosition
  if (afterRaw !== undefined && afterRaw !== null) {
    if (!Number.isInteger(afterRaw) || Number(afterRaw) < -1 || Number(afterRaw) >= count)
      return fail(summary, rangeError(editor))
    position = { kind: 'after', index: Number(afterRaw) }
  } else if (isBlankDocument(editor) || call.input.replaceDocument === true) {
    position = { kind: 'whole' }
  } else {
    return fail(
      summary,
      'the document is not blank: pass afterBlockIndex to insert the new content after a block, or replaceDocument=true when the user asked to rewrite the whole document',
    )
  }
  const str = (v: unknown) => (v === undefined || v === null ? undefined : String(v))
  const draft = new DraftLanding(editor, numIds, position)
  let result: DocWriteResult
  let rendered: string | null
  try {
    result = await writer.write(
      {
        plan,
        title: str(call.input.title),
        context: str(call.input.context),
        instruction: '',
      },
      (html) => draft.update(html),
      signal,
    )
  } finally {
    rendered = draft.finish()
  }
  if (editor.isDestroyed) return fail(summary, 'the document was closed')
  if (!result.ok || !result.html) {
    return fail(
      t('aiSumWriteDocumentFailed'),
      `The writer produced nothing (${result.error ?? 'no output'}); the document is unchanged. Tell the user briefly and offer to try again.`,
    )
  }
  let nodes: ReturnType<typeof parseHtmlFragment>
  try {
    nodes = parseHtmlFragment(result.html, numIds)
  } catch (e) {
    // a kept partial can end mid-formula: land what the user saw rendered instead
    if (!result.truncated || !rendered)
      return fail(t('aiSumWriteDocumentFailed'), e instanceof Error ? e.message : String(e))
    nodes = parseHtmlFragment(rendered, numIds)
  }
  nodes = resolveImageRefs(editor, nodes).nodes
  if (nodes.length === 0)
    return fail(
      t('aiSumWriteDocumentFailed'),
      'the writer output did not parse into any content blocks',
    )
  // a blank document or an explicit rewrite replaces everything; text the user typed
  // into a formerly blank document while the draft streamed is kept, the content goes into the draft's slot
  if (
    position.kind === 'whole' &&
    (isBlankDocument(editor) || call.input.replaceDocument === true)
  ) {
    replaceBlockRange(editor, 0, editor.state.doc.childCount - 1, nodes, track)
  } else {
    insertBlocksAfter(editor, draft.indexBefore(), nodes, track)
  }
  markDocSeen(editor)
  const layout = layoutNote(result.html, pageSetup, Math.max(0, draft.indexBefore()))
  const note = result.truncated
    ? ' The stream ended early, so the content is INCOMPLETE (the user chose to keep it): the tail is missing. Say so and offer to finish the missing sections with write_document (afterBlockIndex at the end) or insert_content.'
    : ''
  return {
    output: `Content written by the system (${nodes.length} block(s), ${result.html.length} chars). Block indexes have changed; use get_document_context if needed.${note}${layout}\nReply with one or two sentences describing what was written; do not paste the content.`,
    mutated: true,
    summary: result.truncated ? t('aiSumWriteDocumentPartial') : summary,
  }
}

/**
 * print_document is the one tool that talks to the OS: no printer means the
 * person must choose, which the host does by opening the print dialog. Never
 * report a print that did not happen.
 */
async function runPrintTool(
  input: Record<string, unknown>,
  print: (request: PrintJobRequest) => Promise<PrintOutcome>,
  context: PrintContext = {},
): Promise<ToolExecution> {
  const normalized = normalizePrintToolInput(input, context)
  if (normalized.kind !== 'request') {
    return fail('打印', normalized.kind === 'clarify' ? normalized.question : normalized.error)
  }
  let outcome: PrintOutcome
  try {
    outcome = await print(normalized.request)
  } catch (err) {
    return fail('打印', err instanceof Error ? err.message : String(err))
  }
  if (outcome.status === 'printed') {
    return {
      output: `已提交打印：${normalized.explanation}。`,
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
function executeSyncTool(
  editor: Editor,
  call: AgentToolCall,
  numIds: NumIds,
  track?: AiTrack,
  scope?: SelectionScope | null,
  comments?: AiCommentsAccess,
  hf?: AiHeaderFooterAccess,
  pageSetup?: AiPageSetupAccess,
  extras?: AiDocExtras,
  notes?: AiNotesAccess,
  runCommand?: (id: string, payload?: string) => void,
): ToolExecution {
  switch (call.name) {
    case 'list_commands': {
      const filter = String(call.input.filter ?? '').toLowerCase()
      const limit = Math.max(1, Math.min(200, Number(call.input.limit ?? 60)))
      const ids = Object.keys(COMMANDS)
        .filter((id) => {
          const def = (COMMANDS as Record<string, { planned?: boolean }>)[id]
          if (def?.planned) return false
          return filter ? id.toLowerCase().includes(filter) : true
        })
        .sort()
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
      const id = String(call.input.id ?? '').trim()
      const def = (COMMANDS as Record<string, { planned?: boolean; role?: string }>)[id]
      if (!def) return fail('执行命令', `没有「${id}」这个命令（先用 list_commands 查）`)
      if (def.planned) return fail('执行命令', `「${id}」是计划中的命令，还没有实现`)
      if (!runCommand) return fail('执行命令', '当前界面没有接上命令总线')
      const payload = typeof call.input.payload === 'string' ? call.input.payload : undefined
      const docBefore = editor.state.doc
      runCommand(id, payload)
      const changed = !editor.state.doc.eq(docBefore)
      // These two ribbon commands format the current selection/caret only. With
      // no selection they merely set stored marks, so claiming success strands
      // the model in a no-op loop (e.g. "标题放大一档" with the caret elsewhere).
      if (
        (id === 'font-grow' || id === 'font-shrink') &&
        !changed &&
        editor.state.selection.empty
      ) {
        return fail(
          `执行 ${id}`,
          `「${id}」只作用于当前选区/光标，文档没有变化；请改用 apply_ops 并指定 target（如 {"nodeType":"docHeading"}）来放大/缩小指定标题。`,
        )
      }
      return {
        output: `已执行命令 ${id}${payload !== undefined ? `（参数：${payload}）` : ''}。`,
        mutated: true,
        summary: `执行 ${id}`,
      }
    }

    case 'undo_operations': {
      const label = '撤销操作'
      const raw = Number(call.input.count ?? 1)
      if (!Number.isInteger(raw) || raw < 1) return fail(label, 'count must be a positive integer')
      const count = Math.min(raw, 100)
      const docBefore = editor.state.doc
      let undone = 0
      for (let i = 0; i < count; i++) {
        if (!editor.can().undo()) break
        if (!editor.commands.undo()) break
        undone++
      }
      if (undone === 0)
        return {
          output: '没有可撤销的操作，文档未改动。',
          mutated: false,
          summary: '撤销：无可撤销操作',
        }
      const changed = !editor.state.doc.eq(docBefore)
      return {
        output: `已撤销 ${undone} 次操作${undone < count ? `（历史中只有 ${undone} 步可撤销）` : ''}；文档已回退。`,
        mutated: changed,
        summary: `撤销 ${undone} 次操作`,
      }
    }

    case 'find_replace': {
      const request: ReplaceRequest = {
        find: String(call.input.find ?? ''),
        replace: String(call.input.replace ?? ''),
        mode:
          call.input.mode === 'regex'
            ? 'regex'
            : call.input.mode === 'wildcard'
              ? 'wildcard'
              : 'literal',
        matchCase: call.input.matchCase === true,
        wholeWord: call.input.wholeWord === true,
      }
      const outcome = replaceAllInDoc(editor, request)
      if (outcome.error) return fail('查找替换', outcome.error)
      if (outcome.count === 0) {
        return {
          output: `没有找到「${request.find}」，文档未改动。`,
          mutated: false,
          summary: '查找替换：0 处',
        }
      }
      return {
        output: `已替换 ${outcome.count} 处（"${request.find}" → "${request.replace}"），可撤销。`,
        mutated: true,
        summary: `查找替换 ${outcome.count} 处`,
      }
    }

    case 'get_document_context':
      return {
        // the still-valid frozen scope keeps the reported selection consistent
        // with what scope:'selection' and cursor-relative inserts will act on
        output: [
          buildDocumentContext(editor, scope ?? undefined, hf?.read()),
          ...(pageSetup ? pageSetupContextLines(pageSetup.list()) : []),
        ].join('\n'),
        mutated: false,
        summary: t('aiSumReadDocContext'),
      }

    case 'generate_mindmap': {
      const summary = t('aiSumMindMap')
      const parsed = parseMindMapTree(call.input, editor.state.doc.childCount)
      if (!parsed.ok) return fail(summary, parsed.error)
      const focus = typeof call.input.focus === 'string' ? call.input.focus.trim() : ''
      const trimmedNote = parsed.trimmed
        ? ` (trimmed to the ${MIND_MAP_LIMITS.maxNodes}-node / depth-${MIND_MAP_LIMITS.maxDepth} limit)`
        : ''
      return {
        output:
          `Mind map rendered as an interactive card in the chat: ${parsed.nodeCount} nodes, depth ${parsed.depth}` +
          `${focus ? `, focused on "${focus.slice(0, MIND_MAP_LIMITS.maxFocusChars)}"` : ''}${trimmedNote}. ` +
          'The user can expand branches, click a node to ask about it, jump to the cited block, or export the map. ' +
          'Do not repeat the map content; reply with one short sentence.',
        mutated: false,
        summary,
        display: { kind: 'mindmap', tree: parsed.tree },
      }
    }

    case 'read_blocks': {
      const range = validRange(editor, call.input.startBlockIndex, call.input.endBlockIndex)
      if (!range) return fail(t('aiSumReadBlocks'), rangeError(editor))
      const html = serializeRangeToHtml(editor, range.start, range.end)
      const offset = Math.max(0, Math.trunc(Number(call.input.offset)) || 0)
      if (offset > 0 && offset >= html.length) {
        return fail(
          t('aiSumReadBlocks'),
          `offset ${offset} is beyond the content (${html.length} characters in total)`,
        )
      }
      const slice = html.slice(offset, offset + READ_MAX_CHARS)
      const end = offset + slice.length
      const note =
        end < html.length
          ? `\n…(truncated: ${html.length} characters in total, call read_blocks again with offset=${end} to continue)`
          : offset > 0
            ? `\n(end of range: ${html.length} characters in total)`
            : ''
      let empty = '(range is empty)'
      if (!slice) {
        let deletedBlocks = 0
        for (let i = range.start; i <= range.end; i++) {
          if (isTrackedDeleted(editor.state.doc.child(i))) deletedBlocks++
        }
        if (deletedBlocks > 0) {
          empty = `(the ${deletedBlocks} block(s) in this range are pending tracked deletions — that text is already deleted and hidden from reads; do not delete or rewrite it again)`
        }
      }
      return {
        output: slice ? slice + note : empty,
        mutated: false,
        summary: t('aiSumReadBlocksRange', { start: range.start, end: range.end }),
      }
    }

    case 'insert_content': {
      const html = String(call.input.html ?? '')
      const echo = toolEchoError(html) ?? contextMarkerError(html)
      if (echo) return fail(t('aiSumInsertContent'), echo)
      let nodes: ReturnType<typeof parseHtmlFragment>
      try {
        nodes = parseHtmlFragment(html, numIds)
      } catch (e) {
        return fail(t('aiSumInsertContent'), e instanceof Error ? e.message : String(e))
      }
      nodes = resolveImageRefs(editor, nodes).nodes
      if (nodes.length === 0)
        return fail(t('aiSumInsertContent'), 'html did not parse into any content blocks')
      const count = editor.state.doc.childCount
      if (isBlankDocument(editor)) {
        // the blank template's single empty paragraph gets replaced
        replaceBlockRange(editor, 0, count - 1, nodes, track)
        return {
          output: `Inserted ${nodes.length} block(s) (the document was empty). Block indexes have changed; use get_document_context if needed.${layoutNote(html, pageSetup, 0)}`,
          mutated: true,
          summary: t('aiSumInsertedBlocks', { count: nodes.length }),
        }
      }
      const cursorScope = call.input.afterBlockIndex === undefined
      const after = cursorScope
        ? getCursorBlockIndex(editor, scope)
        : Math.min(Math.max(Number(call.input.afterBlockIndex), -1), count - 1)
      if (!Number.isInteger(after)) return fail(t('aiSumInsertContent'), 'invalid afterBlockIndex')
      // -1 hits blockRangePositions' 0/0 default, i.e. insert at doc start
      insertBlocksAfter(editor, after, nodes, track)
      return {
        output: `Inserted ${nodes.length} block(s) after block ${after}. Subsequent block indexes have shifted; use get_document_context if needed.${layoutNote(html, pageSetup, Math.max(0, after))}`,
        mutated: true,
        summary: t('aiSumInsertedBlocks', { count: nodes.length }),
      }
    }

    case 'replace_blocks': {
      const range = validRange(editor, call.input.startBlockIndex, call.input.endBlockIndex)
      if (!range) return fail(t('aiSumReplaceContent'), rangeError(editor))
      const html = String(call.input.html ?? '')
      const echo = toolEchoError(html) ?? contextMarkerError(html)
      if (echo) return fail(t('aiSumReplaceContent'), echo)
      let nodes: ReturnType<typeof parseHtmlFragment>
      try {
        nodes = parseHtmlFragment(html, numIds)
      } catch (e) {
        return fail(t('aiSumReplaceContent'), e instanceof Error ? e.message : String(e))
      }
      const resolved = resolveImageRefs(editor, nodes)
      nodes = resolved.nodes
      if (nodes.length === 0)
        return fail(t('aiSumReplaceContent'), 'html did not parse into any content blocks')
      const had = countInlineImages(editor, range.start, range.end)
      const keptInRange = new Set(
        resolved.kept
          .filter((k) => k.block >= range.start && k.block <= range.end)
          .map((k) => `${k.block}.${k.index}`),
      ).size
      const lost = had - keptInRange
      replaceBlockRange(editor, range.start, range.end, nodes, track)
      const pictureNote =
        lost > 0
          ? ` ${lost} picture(s) that were in the replaced range are not in the new content and have been deleted${track ? ' (as a tracked change the user can reject)' : ' (the user can undo this)'}; tell the user if that was not intended. To keep pictures, include their <img src="doc:B.I"> tags from read_blocks in the new HTML.`
          : ''
      return {
        output: `Replaced blocks ${range.start}-${range.end} with ${nodes.length} block(s); the new blocks kept the replaced blocks' formatting.${pictureNote} Block indexes have changed; use get_document_context if needed.${layoutNote(html, pageSetup, range.start)}`,
        mutated: true,
        summary: t('aiSumReplacedBlocks', { start: range.start, end: range.end }),
      }
    }

    case 'replace_selection': {
      const html = String(call.input.html ?? '')
      const echo = toolEchoError(html) ?? contextMarkerError(html)
      if (echo) return fail(t('aiSumReplaceSelection'), echo)
      const range = selectionRange(editor, scope)
      if (!range) {
        return fail(
          t('aiSumReplaceSelection'),
          'nothing is selected: replace_selection needs a range selection (the <sel>…</sel> span in the context); to rewrite whole blocks use replace_blocks',
        )
      }
      const doc = editor.state.doc
      const $from = doc.resolve(range.from)
      const $to = doc.resolve(range.to)
      if ($from.depth !== 1 || !$from.sameParent($to) || !$from.parent.isTextblock) {
        return fail(
          t('aiSumReplaceSelection'),
          'the selection spans several blocks or sits in protected content (table, image, field); replace_selection only edits text inside one paragraph/heading/list item — use replace_blocks for that range',
        )
      }
      let inline: ReturnType<typeof parseInlineFragment>
      try {
        inline = parseInlineFragment(html)
      } catch (e) {
        return fail(t('aiSumReplaceSelection'), e instanceof Error ? e.message : String(e))
      }
      inline = resolveImageRefs(editor, inline).nodes
      if (inline.length === 0) {
        return fail(t('aiSumReplaceSelection'), 'html did not parse into any text')
      }
      const schema = editor.schema
      // a carried-over picture's own marks are not the model restyling the selection
      const fragmentStyled = inline.some((n) => n.type === 'text' && (n.marks ?? []).length > 0)
      const anchor = $from.parent.childAfter($from.parentOffset).node
      const inherited = (anchor?.marks ?? []).filter(
        (m) =>
          !REVISION_MARK_TYPES.has(m.type.name) &&
          !(fragmentStyled && FRAGMENT_MARK_TYPES.has(m.type.name)),
      )
      const nodes = inline.map((n) => {
        if (n.type !== 'text') return schema.nodeFromJSON(n)
        let marks: readonly Mark[] = inherited
        for (const m of n.marks ?? []) marks = schema.markFromJSON(m).addToSet(marks)
        return schema.text(n.text ?? '', marks)
      })
      const blockIndex = $from.index(0)
      // the echo quotes what was replaced back to the model, so a selection
      // covering a withheld span would undo the withholding right here
      const oldText = redactTextBetween(editor.getJSON(), range.from, range.to, ' ')
      replaceInlineRange(editor, range.from, range.to, nodes, track)
      const newText = nodes.map((n) => n.textContent).join('')
      return {
        output: `Replaced the selected text in block ${blockIndex}: "${clipText(oldText, 200)}" → "${clipText(newText, 200)}". The rest of the block is unchanged; the new text is now selected.`,
        mutated: true,
        summary: t('aiSumReplaceSelection'),
      }
    }

    case 'insert_chart': {
      const kind = String(call.input.kind ?? '') as NewChart['kind']
      if (!['bar', 'line', 'pie'].includes(kind))
        return fail(t('aiSumInsertChart'), 'kind must be one of bar/line/pie')
      const categories = Array.isArray(call.input.categories)
        ? (call.input.categories as unknown[]).map((c) => String(c ?? ''))
        : []
      const seriesIn = Array.isArray(call.input.series)
        ? (call.input.series as ReadonlyArray<{ name?: unknown; values?: unknown } | null>)
        : []
      if (!categories.length || !seriesIn.length)
        return fail(t('aiSumInsertChart'), 'categories and series must not be empty')
      const series = seriesIn.map((s, i) => {
        const values: unknown[] = Array.isArray(s?.values) ? s.values : []
        return {
          name: String(s?.name ?? `Series ${i + 1}`),
          values: categories.map((_, j) => {
            const v = values[j] ?? null
            const n = Number(v)
            return v != null && Number.isFinite(n) ? n : null
          }),
        }
      })
      const title = String(call.input.title ?? '').trim() || 'Chart title'
      const spec: NewChart = { kind, title, categories, series }
      const display: ChartDisplay = { partPath: '', kind, title, categories, series }
      const count = editor.state.doc.childCount
      const after =
        call.input.afterBlockIndex === undefined
          ? getCursorBlockIndex(editor, scope)
          : Math.min(Math.max(Number(call.input.afterBlockIndex), -1), count - 1)
      if (!Number.isInteger(after)) return fail(t('aiSumInsertChart'), 'invalid afterBlockIndex')
      const { to } = blockRangePositions(editor, after, after)
      editor
        .chain()
        .insertContentAt(to, {
          type: 'docProtected',
          attrs: {
            docxIndex: null,
            blockType: 'chart',
            label: 'Chart',
            genChart: spec,
            chartDisplay: display,
          },
        })
        .run()
      return {
        output: `Inserted a ${kind} chart "${title}" (${categories.length} categories × ${series.length} series).`,
        mutated: true,
        summary: t('aiSumInsertedChart', { title }),
      }
    }

    case 'edit_chart': {
      const idx = Number(call.input.blockIndex)
      if (!Number.isInteger(idx) || idx < 0 || idx >= editor.state.doc.childCount) {
        return fail(t('aiSumEditChart'), 'blockIndex invalid or out of range')
      }
      const node = editor.state.doc.child(idx)
      // native docx charts are passthrough blocks + chartDisplay; AI/UI-created ones are blockType 'chart'
      const display =
        node.type.name === 'docProtected' ? (node.attrs.chartDisplay as ChartDisplay | null) : null
      if (!display)
        return fail(
          t('aiSumEditChart'),
          `block ${idx} is not a chart (or the chart has no editable data cache)`,
        )
      const isNative = display.partPath !== '' // native chart part from docx: data-point structure is immutable
      const next: ChartDisplay = {
        ...display,
        categories: [...display.categories],
        series: display.series.map((s) => ({ ...s, values: [...s.values] })),
      }
      if (call.input.title !== undefined) next.title = String(call.input.title)
      if (call.input.categories !== undefined) {
        const cats = call.input.categories
        if (!Array.isArray(cats) || cats.length !== display.categories.length) {
          return fail(
            t('aiSumEditChart'),
            `categories must match the original category count (${display.categories.length})`,
          )
        }
        cats.forEach((c, i) => {
          if (c != null) next.categories[i] = String(c)
        })
      }
      const serIn = Array.isArray(call.input.series)
        ? (call.input.series as ReadonlyArray<{
            index?: unknown
            name?: unknown
            values?: unknown
          } | null>)
        : []
      for (const s of serIn) {
        const si = Number(s?.index)
        const orig = display.series[si]
        if (!Number.isInteger(si) || !orig)
          return fail(
            t('aiSumEditChart'),
            `series index ${s?.index} is invalid (${display.series.length} series in total)`,
          )
        if (s?.name !== undefined) next.series[si]!.name = String(s.name)
        if (s?.values !== undefined) {
          const values: unknown[] | null = Array.isArray(s.values) ? s.values : null
          if (!values || values.length !== orig.values.length) {
            return fail(
              t('aiSumEditChart'),
              `values of series ${si} must match the original series length (${orig.values.length})`,
            )
          }
          for (let j = 0; j < values.length; j++) {
            const v = values[j]
            if (v == null) continue
            const n = Number(v)
            if (!Number.isFinite(n))
              return fail(t('aiSumEditChart'), `value ${j} of series ${si} is not a number`)
            if (isNative && orig.values[j] == null) {
              return fail(
                t('aiSumEditChart'),
                `data point ${j} of series ${si} is empty in the original chart; empty points of a native chart cannot be written`,
              )
            }
            next.series[si]!.values[j] = n
          }
        }
      }
      // generated charts (genChart) update the spec in sync; the chart part is rebuilt from the new data on save
      const gen = node.attrs.genChart as NewChart | null
      const nextGen: NewChart | null = gen
        ? {
            ...gen,
            title: next.title ?? gen.title,
            categories: [...next.categories],
            series: next.series.map((s) => ({ name: s.name ?? '', values: [...s.values] })),
          }
        : null
      const { from } = blockRangePositions(editor, idx, idx)
      editor.view.dispatch(
        editor.state.tr.setNodeMarkup(from, undefined, {
          ...node.attrs,
          chartDisplay: next,
          genChart: nextGen,
        }),
      )
      return {
        output: `Updated the data of chart "${next.title ?? ''}" (changes are written back to the chart on save).`,
        mutated: true,
        summary: t('aiSumEditedChart', { index: idx }),
      }
    }

    case 'read_revisions':
      return {
        output: buildRevisionsContext(editor, extras?.storyRevisions?.list()),
        mutated: false,
        summary: t('aiSumReadRevisions'),
      }

    case 'accept_changes':
    case 'reject_changes': {
      const mode = call.name === 'accept_changes' ? 'accept' : 'reject'
      const summary = t(mode === 'accept' ? 'aiSumAcceptChanges' : 'aiSumRejectChanges')
      if (extras?.revisionsLocked)
        return fail(
          summary,
          'document protection enforces tracked changes (or read-only editing): revisions cannot be accepted or rejected until the protection is removed',
        )
      const sel = validateSelector(call.input)
      if ('error' in sel) return fail(summary, sel.error)
      const r = applyRevisionSelection(editor, sel, mode, extras?.storyRevisions)
      if ('error' in r) return fail(summary, r.error)
      const left = listRevisionEntries(editor.state.doc, extras?.storyRevisions?.list())
      const verb = mode === 'accept' ? 'Accepted' : 'Rejected'
      return {
        output: `${verb} ${r.entries.length} tracked change(s) (${r.entries.map((e) => e.id).join(', ')}). ${left.length ? `Still ${describePending(left)}.` : 'No tracked changes remain.'}`,
        mutated: true,
        summary,
      }
    }

    case 'read_comments': {
      if (!comments) return fail(t('aiSumReadComments'), 'comments are not available here')
      return {
        output: buildCommentsContext(editor, comments.list(), true),
        mutated: false,
        summary: t('aiSumReadComments'),
      }
    }

    case 'reply_comment': {
      if (!comments) return fail(t('aiSumReplyComment'), 'comments are not available here')
      const parentId = String(call.input.parentId ?? '').trim()
      const text = String(call.input.text ?? '').trim()
      if (!parentId || !text) {
        return fail(t('aiSumReplyComment'), 'parentId and text must not be empty')
      }
      const target = comments.list().find((c) => c.id === parentId)
      if (!target) {
        return fail(
          t('aiSumReplyComment'),
          `no comment with id ${parentId}; call read_comments for the current ids`,
        )
      }
      const rootId = target.parentId ?? target.id // replies always attach to the thread root
      if (!comments.reply(rootId, text)) {
        return fail(
          t('aiSumReplyComment'),
          'the comment anchor no longer exists in the document; the reply was not added',
        )
      }
      return {
        output: `Replied to comment ${rootId}.`,
        mutated: true, // the reply id joins the anchor marks, so the doc changed
        summary: t('aiSumReplyComment'),
      }
    }

    case 'resolve_comment': {
      if (!comments) return fail(t('aiSumResolveComment'), 'comments are not available here')
      const id = String(call.input.id ?? '').trim()
      const target = comments.list().find((c) => c.id === id)
      if (!target) {
        return fail(
          t('aiSumResolveComment'),
          `no comment with id ${id}; call read_comments for the current ids`,
        )
      }
      const rootId = target.parentId ?? target.id
      if (!comments.resolve(rootId)) {
        return fail(t('aiSumResolveComment'), `comment ${rootId} could not be resolved`)
      }
      return {
        output: `Comment ${rootId} marked as resolved.`,
        mutated: false, // app state only; the document content is untouched
        summary: t('aiSumResolveComment'),
      }
    }

    case 'insert_footnote':
    case 'insert_endnote': {
      const kind: NoteKind = call.name === 'insert_footnote' ? 'footnote' : 'endnote'
      const summary = t(kind === 'footnote' ? 'aiSumInsertFootnote' : 'aiSumInsertEndnote')
      if (!notes) return fail(summary, 'footnotes and endnotes are not available here')
      const text = String(call.input.text ?? '').trim()
      if (!text) return fail(summary, 'text must not be empty')
      const afterText =
        call.input.afterText === undefined || call.input.afterText === null
          ? undefined
          : String(call.input.afterText)
      if (afterText === '') return fail(summary, 'afterText must not be empty when given')
      const where = noteInsertPos(editor.state.doc, Number(call.input.blockIndex), afterText)
      if ('error' in where) return fail(summary, where.error)
      const id = notes.add(kind, text)
      insertNoteRef(editor, kind, id, where.pos)
      return {
        output: `Inserted ${kind} ${id} in block ${call.input.blockIndex}.`,
        mutated: true,
        summary,
      }
    }

    case 'delete_note': {
      const summary = t('aiSumDeleteNote')
      if (!notes) return fail(summary, 'footnotes and endnotes are not available here')
      const kind = call.input.kind
      if (kind !== 'footnote' && kind !== 'endnote')
        return fail(summary, 'kind must be "footnote" or "endnote"')
      const id = String(call.input.id ?? '').trim()
      if (!notes.list(kind).some((n) => n.id === id))
        return fail(summary, `no ${kind} with id ${id}; call read_notes for the current ids`)
      const locked = notes.protectedMarkBlock?.(kind, id)
      if (locked !== null && locked !== undefined) {
        return fail(
          summary,
          `the reference mark of ${kind} ${id} sits in protected block ${locked} (a paragraph the editor cannot rewrite); the note was left in place`,
        )
      }
      const removed = removeNoteRefs(editor, kind, id)
      notes.remove(kind, id)
      return {
        output: `Deleted ${kind} ${id}${removed ? ' and its reference mark' : ' (it had no reference mark in the text)'}.`,
        mutated: true,
        summary,
      }
    }

    case 'edit_note': {
      const summary = t('aiSumEditNote')
      if (!notes) return fail(summary, 'footnotes and endnotes are not available here')
      const id = String(call.input.id ?? '').trim()
      if (!id) return fail(summary, 'id must not be empty')
      const kinds: NoteKind[] =
        call.input.kind === undefined || call.input.kind === null
          ? ['footnote', 'endnote']
          : call.input.kind === 'footnote' || call.input.kind === 'endnote'
            ? [call.input.kind]
            : []
      if (kinds.length === 0) return fail(summary, 'kind must be "footnote" or "endnote"')
      const found = kinds
        .map((kind) => ({ kind, note: notes.list(kind).find((n) => n.id === id) }))
        .filter((hit): hit is { kind: NoteKind; note: NoteInfo } => hit.note !== undefined)
      if (found.length === 0)
        return fail(summary, `no note with id ${id}; call read_notes for the current ids`)
      if (found.length > 1)
        return fail(summary, `both a footnote and an endnote have id ${id}; pass kind`)
      const { kind, note } = found[0]!
      const find = typeof call.input.find === 'string' ? call.input.find : ''
      if (!find) return fail(summary, 'find must not be empty')
      const replace = call.input.replace == null ? '' : String(call.input.replace)
      const edited = editNoteText(note, find, replace, call.input.matchCase !== false)
      if (edited.count === 0)
        return fail(
          summary,
          `${kind} ${id} does not contain "${clipExcerpt(find)}"; the note was left as is`,
        )
      notes.replace(kind, id, edited.note)
      return {
        output: `Edited ${kind} ${id}: ${edited.count} occurrence${edited.count === 1 ? '' : 's'} of "${clipExcerpt(find)}" replaced.`,
        mutated: true,
        summary,
      }
    }

    case 'read_notes': {
      const summary = t('aiSumReadNotes')
      if (!notes) return fail(summary, 'footnotes and endnotes are not available here')
      return {
        output: buildNotesContext(
          editor.state.doc,
          notes.list('footnote'),
          notes.list('endnote'),
          (kind, id) => notes.protectedMarkBlock?.(kind, id) ?? null,
        ),
        mutated: false,
        summary,
      }
    }

    case 'add_comment': {
      if (!comments?.add) return fail(t('aiSumAddComment'), 'comments are not available here')
      const body = typeof call.input.comment === 'string' ? call.input.comment.trim() : ''
      if (!body) return fail(t('aiSumAddComment'), 'comment must not be empty')
      const anchor = resolveCommentAnchor(editor, {
        blockIndex: call.input.blockIndex,
        text: call.input.text,
        occurrence: call.input.occurrence,
      })
      if ('error' in anchor) return fail(t('aiSumAddComment'), anchor.error)
      const meta: CommentAuthorMeta = {}
      if (typeof call.input.author === 'string' && call.input.author.trim()) {
        meta.author = call.input.author.trim()
      }
      if (typeof call.input.initials === 'string' && call.input.initials.trim()) {
        meta.initials = call.input.initials.trim()
      }
      const id = comments.add({ from: anchor.from, to: anchor.to }, body, meta)
      if (!id) return fail(t('aiSumAddComment'), 'the range holds no text to anchor a comment to')
      return {
        output: `Added comment ${id} on block ${call.input.blockIndex}, anchored to "${clipExcerpt(anchor.excerpt)}".`,
        mutated: true,
        summary: t('aiSumAddComment'),
      }
    }

    case 'delete_comment': {
      if (!comments?.remove) return fail(t('aiSumDeleteComment'), 'comments are not available here')
      const id = String(call.input.id ?? '').trim()
      const list = comments.list()
      const target = list.find((c) => c.id === id)
      if (!target) {
        return fail(
          t('aiSumDeleteComment'),
          `no comment with id ${id}; call read_comments for the current ids`,
        )
      }
      const replies = repliesOf(list, id)
      if (replies.length > 0 && call.input.withReplies !== true) {
        return fail(
          t('aiSumDeleteComment'),
          `comment ${id} has ${replies.length} repl${replies.length === 1 ? 'y' : 'ies'} (${replies.map((r) => r.id).join(', ')}); set withReplies: true to delete the whole thread`,
        )
      }
      if (!comments.remove(id))
        return fail(t('aiSumDeleteComment'), `comment ${id} could not be deleted`)
      const gone = [id, ...replies.map((r) => r.id)]
      return {
        output: `Deleted comment${gone.length > 1 ? 's' : ''} ${gone.join(', ')}.`,
        mutated: true,
        summary: t('aiSumDeleteComment'),
      }
    }

    case 'set_header_footer': {
      const kind = String(call.input.kind ?? '')
      const summaryOf = () => t(kind === 'footer' ? 'aiSumSetFooter' : 'aiSumSetHeader')
      if (!hf) return fail(summaryOf(), 'header/footer editing is not available here')
      if (kind !== 'header' && kind !== 'footer') {
        return fail(summaryOf(), 'kind must be "header" or "footer"')
      }
      const view = call.input.view === undefined ? 'default' : String(call.input.view)
      if (view !== 'default' && view !== 'first' && view !== 'even') {
        return fail(summaryOf(), 'view must be "default", "first" or "even"')
      }
      if (typeof call.input.text !== 'string') return fail(summaryOf(), 'text must be a string')
      // a doubly escaped newline arrives as the two characters backslash-n; a footer must not show it literally
      const text = call.input.text.includes('\n')
        ? call.input.text
        : call.input.text.replace(/\\n/g, '\n')
      if (text.length > 2000) {
        return fail(summaryOf(), 'text is too long for a header/footer (2000 characters max)')
      }
      const error = hf.set(kind, view, text)
      if (error) return fail(summaryOf(), error)
      return {
        output: `Updated the ${kind}${view !== 'default' ? ` (${view}-page variant)` : ''}.`,
        mutated: false, // app state only, saved with the document; not part of the PM doc
        summary: summaryOf(),
      }
    }

    case 'set_page_setup': {
      const summary = t('aiSumSetPageSetup')
      if (!pageSetup) return fail(summary, 'page setup is not available here')
      const sections = pageSetup.list()
      if (sections.length === 0) return fail(summary, 'the document has no sections yet')
      const { section, blockIndex, ...fields } = call.input
      let targets: number[]
      if (section !== undefined && section !== null) {
        if (!Number.isInteger(section) || Number(section) < 0 || Number(section) >= sections.length)
          return fail(summary, `section must be 0-${sections.length - 1}`)
        targets = [Number(section)]
      } else if (blockIndex !== undefined && blockIndex !== null) {
        if (
          !Number.isInteger(blockIndex) ||
          Number(blockIndex) < 0 ||
          Number(blockIndex) >= editor.state.doc.childCount
        )
          return fail(summary, rangeError(editor))
        targets = [sectionIndexOfBlock(sections, Number(blockIndex))]
      } else {
        targets = sections.map((s) => s.index)
      }
      const lines: string[] = []
      for (const index of targets) {
        const current = pageSetup.current(index)
        if (!current) return fail(summary, `section ${index} is not available`)
        const resolved = resolvePageSetup(fields, current)
        if ('error' in resolved) return fail(summary, resolved.error)
        const error = pageSetup.set(index, resolved)
        if (error) return fail(summary, error)
      }
      for (const s of pageSetup.list()) {
        if (targets.includes(s.index))
          lines.push(
            `section ${s.index} (blocks ${s.firstBlock}-${s.lastBlock}): ${sectionLine(s)}`,
          )
      }
      return {
        output: `Page setup updated.\n${lines.join('\n')}`,
        mutated: false, // section settings live beside the document and are written on save
        summary,
      }
    }

    case 'insert_section_break': {
      const summary = t('aiSumInsertSectionBreak')
      if (!pageSetup) return fail(summary, 'section breaks are not available here')
      const after = call.input.afterBlockIndex
      const count = editor.state.doc.childCount
      if (!Number.isInteger(after) || Number(after) < -1 || Number(after) >= count)
        return fail(summary, rangeError(editor))
      const type = call.input.type === undefined ? 'nextPage' : call.input.type
      if (!SECTION_BREAK_TYPES.includes(type as SectionBreakType))
        return fail(summary, `type must be one of ${SECTION_BREAK_TYPES.join(', ')}`)
      const error = pageSetup.insertBreak(type as SectionBreakType, Number(after))
      if (error) return fail(summary, error)
      return {
        output: `Inserted a ${type} section break after block ${after}; the break is block ${Number(after) + 1} and later indexes shifted by one. Sections now:\n${pageSetup
          .list()
          .map(
            (s) =>
              `- section ${s.index} (blocks ${s.firstBlock}-${s.lastBlock}): ${sectionLine(s)}`,
          )
          .join('\n')}`,
        mutated: true,
        summary,
      }
    }

    case 'list_styles': {
      const summary = t('aiSumListStyles')
      if (!extras?.styles) return fail(summary, 'the style catalog is not available here')
      return { output: describeStyles(extras.styles.list()), mutated: false, summary }
    }

    case 'list_templates': {
      return { output: listTemplatesText(), mutated: false, summary: '列出模板' }
    }

    case 'apply_template': {
      const summary = '应用模板'
      const ref = String(call.input.templateId ?? '').trim()
      if (!ref) return fail(summary, 'templateId is required; call list_templates first')
      const result = applyWordTemplateToDoc(ref, {
        styles: extras?.styles,
        pageSetup,
        hf,
        editor,
        numIds,
      })
      if (!result.ok) return fail(summary, result.output)
      return {
        output: result.output,
        // only the skeleton touches the PM doc; style/section/header changes are written on save
        mutated: result.mutated === true,
        summary,
      }
    }

    case 'save_template': {
      const summary = '保存模板'
      const result = saveCurrentDocAsTemplate(call.input, {
        styles: extras?.styles,
        pageSetup,
        hf,
      })
      if (!result.ok) return fail(summary, result.output)
      return { output: result.output, mutated: false, summary }
    }

    case 'new_document': {
      const summary = '新建空白文档'
      if (!runCommand) return fail(summary, '当前界面没有接上命令总线')
      runCommand('new')
      return {
        output:
          '已新建空白文档（等同于 Ctrl+N / 文件 → 新建）；如当前文档有未保存修改会先弹出确认。可以继续用 apply_template 套用模板并插入骨架。',
        mutated: false,
        summary,
      }
    }

    case 'define_style': {
      const summary = t('aiSumDefineStyle')
      if (!extras?.styles) return fail(summary, 'style definitions are not available here')
      const resolved = resolveStyleDefinition(call.input, extras.styles.list())
      if ('error' in resolved) return fail(summary, resolved.error)
      const error = extras.styles.upsert(resolved.value.upsert)
      if (error) return fail(summary, error)
      const { styleId } = resolved.value.upsert
      return {
        output: `${resolved.value.existing ? 'Updated' : 'Created'} style ${styleId}; apply it with the applyStyle op { op: "applyStyle", target, styleId: "${styleId}" }.`,
        mutated: false, // styles.xml is written on save; the PM doc is untouched
        summary,
      }
    }

    case 'set_watermark': {
      const summary = t('aiSumSetWatermark')
      if (!extras?.watermark) return fail(summary, 'the watermark is not available here')
      const resolved = resolveWatermark(call.input)
      if ('error' in resolved) return fail(summary, resolved.error)
      const error = extras.watermark.set(resolved.spec)
      if (error) return fail(summary, error)
      return {
        output: resolved.spec ? `Watermark set to "${resolved.spec.text}".` : 'Watermark removed.',
        mutated: false, // header part state, written on save
        summary,
      }
    }

    case 'insert_text_box': {
      const summary = t('aiSumInsertTextBox')
      const at = insertPosition(editor, call.input.afterBlockIndex)
      if ('error' in at) return fail(summary, at.error)
      const built = textBoxNode(call.input)
      if ('error' in built) return fail(summary, built.error)
      editor.chain().insertContentAt(at.pos, built.node).run()
      return {
        output: `Inserted a ${built.widthPx}x${built.heightPx}px text box after block ${at.after} (it is block ${at.after + 1}; later indexes shifted by one).`,
        mutated: true,
        summary,
      }
    }

    case 'apply_ops': {
      const dryRun = call.input.dryRun === true
      const outcome = executeOps(editor, call.input.ops, {
        numIds,
        track,
        selection: scope,
        dryRun,
        styles: extras?.styles,
      })
      if (!outcome.ok) return fail(t('aiSumApplyCommands'), outcome.error ?? 'op execution failed')
      if (dryRun) {
        return {
          output: `Dry run: ${outcome.plan?.length ?? 0} op(s) valid, nothing applied.\n${(outcome.plan ?? []).join('\n')}`,
          mutated: false,
          summary: t('aiSumApplyCommands'),
        }
      }
      const changed = outcome.results.reduce((sum, r) => sum + r.changed, 0)
      const skippedDeleted = outcome.results.reduce((sum, r) => sum + (r.skippedDeleted ?? 0), 0)
      // explicit model-facing note so it stops retrying deletions of already-deleted text
      const deletedNote =
        skippedDeleted > 0
          ? `\nNote: ${skippedDeleted} matched target(s) were skipped because that text is a pending tracked deletion (already struck through). It is not current content — do not try to delete or replace it again; the user accepts/rejects revisions in the Review tab.`
          : ''
      return {
        output: outcome.summary + deletedNote,
        mutated: changed > 0,
        summary: outcome.summary,
      }
    }

    default:
      return fail(call.name, `unknown tool: ${call.name}`)
  }
}

/** top-level index of the block containing the caret (doc end as fallback);
 *  a frozen scope wins over the live caret — it is what the prompt described */
function getCursorBlockIndex(editor: Editor, scope?: SelectionScope | null): number {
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
