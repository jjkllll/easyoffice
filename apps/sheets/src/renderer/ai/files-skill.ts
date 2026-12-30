import type { AgentSkill } from '@easyoffice/agent-core'
import { ATTACHMENTS_GUIDE } from '@easyoffice/agent-core'
import type { AttachmentMeta } from '../../shared/desktop-api'
import { ATTACHMENT_AUDIO_EXTS, ATTACHMENT_IMAGE_EXTS } from '../../shared/desktop-api'
import { t } from '../i18n/locale'

/**
 * Chat-attachment capability as an AgentSkill (same structure as the files-skill
 * in apps/docs and apps/slides): each turn's context lists the attached local
 * files, and read_attachment reads their extracted text in pages (parsing
 * happens in the main process; files never leave the machine).
 */

const READ_CHUNK_CHARS = 24_000

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes}B`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)}KB`
  return `${(bytes / 1024 / 1024).toFixed(1)}MB`
}

export function createFilesSkill(
  getAttachments: () => readonly AttachmentMeta[],
  mediaAvailable: () => boolean = () => true,
): AgentSkill {
  return {
    id: 'files',
    // Attachment guidance travels with the per-turn list when files exist, not in system.
    systemPrompt: '',
    tools: [
      {
        name: 'read_attachment',
        description:
          "Read an attachment's text content (parsed locally). Long files are paged: read offset=0 first, then decide whether to continue based on the returned total character count.",
        inputSchema: {
          type: 'object',
          properties: {
            index: {
              type: 'integer',
              description: 'Attachment index (0-based, see the attachment list)',
            },
            offset: { type: 'integer', description: 'Starting character position, default 0' },
          },
          required: ['index'],
        },
      },
    ],
    buildContext: () => {
      const list = getAttachments()
      if (list.length === 0) return ''
      const lines = list.map((a, i) => `${i} | ${a.name} | .${a.ext} | ${formatSize(a.sizeBytes)}`)
      const audioIndexes = list.flatMap((a, i) => (ATTACHMENT_AUDIO_EXTS.has(a.ext) ? [i] : []))
      const imageIndexes = list.flatMap((a, i) => (ATTACHMENT_IMAGE_EXTS.has(a.ext) ? [i] : []))
      const notes: string[] = []
      if (audioIndexes.length > 0) {
        notes.push(
          mediaAvailable()
            ? `- Audio attachments (indexes ${audioIndexes.join(', ')}) are not sent inline. For meeting recordings, tell the user to use the 会议纪要 button: it transcribes locally into a transcript text attachment, avoiding extra media-API cost. Use analyze_media only when the user explicitly asks to analyze the audio with the media provider; never guess what a recording says.`
            : `- Audio attachments (indexes ${audioIndexes.join(', ')}) are not sent inline. Tell the user to use the 会议纪要 button so the recording is transcribed locally into a transcript attachment (configure the local voice model or transcription endpoint in Settings if needed); never guess what a recording says.`,
        )
      }
      if (imageIndexes.length > 0) {
        notes.push(
          mediaAvailable()
            ? `- Image attachments (indexes ${imageIndexes.join(', ')}) are already visible in the message. Read them directly — do not call analyze_media for the same attached image (that would pay for the image twice). Use analyze_media only for an image that is not inline here or when the user explicitly asks for a separate media model. For table/chart/handwriting/drawing extraction, read the image, then write rows with propose_operations; never invent values and flag uncertain cells.`
            : `- Image attachments (indexes ${imageIndexes.join(', ')}) are already visible in the message. Read them directly for table/chart/handwriting/drawing extraction, then write rows with propose_operations; never invent values and flag uncertain cells.`,
        )
      }
      notes.push(
        '- For extracting, cleaning or organising data from an image, OCR result, attachment or meeting transcript, call load_guide(["recognition"]) first, then write with propose_operations and verify by reading the range back.',
      )
      return [ATTACHMENTS_GUIDE, ...notes, `Attachment list (index | file name | type | size):\n${lines.join('\n')}`].join('\n\n')
    },
    executeTool: async (call) => {
      if (call.name !== 'read_attachment') {
        return { output: `Unknown tool: ${call.name}`, isError: true, summary: call.name }
      }
      const list = getAttachments()
      const index = Number(call.input.index)
      const att = Number.isInteger(index) ? list[index] : undefined
      if (!att) {
        return {
          output: 'Invalid attachment index (see the attachment list)',
          isError: true,
          summary: t('aiToolReadAttachment'),
        }
      }
      // Images skip text extraction: already provided as multimodal images with
      // the user message on send
      if (ATTACHMENT_IMAGE_EXTS.has(att.ext)) {
        return {
          output: `${att.name} is an image attachment, already sent as an image with the user message — just look at the image in the message; no text to read.`,
          mutated: false,
          summary: t('aiToolImageAttachment', { name: att.name }),
        }
      }
      if (ATTACHMENT_AUDIO_EXTS.has(att.ext)) {
        return {
          output: `${att.name} is an audio attachment and is not sent inline. Tell the user to use the 会议纪要 button (local transcription into a transcript attachment) or configure a local voice model; never guess what the recording says.`,
          mutated: false,
          summary: att.name,
        }
      }
      const offset = Math.max(0, Number(call.input.offset) || 0)
      const result = await window.desktopApi.readAttachment(att.path, offset, READ_CHUNK_CHARS)
      if (!result.ok) {
        return {
          output: result.error ?? 'Read failed',
          isError: true,
          summary: t('aiToolReadFile', { name: att.name }),
        }
      }
      const end = (result.offset ?? 0) + (result.text?.length ?? 0)
      const header = `File ${att.name}, total characters ${result.totalChars}, this chunk ${result.offset}-${end}${
        end < (result.totalChars ?? 0)
          ? ' (not finished; continue with offset=' + end + ')'
          : ' (end of file)'
      }`
      return {
        output: `${header}\n---\n${result.text ?? ''}`,
        mutated: false,
        summary: t('aiToolReadAttachmentOf', { name: att.name }),
      }
    },
  }
}
