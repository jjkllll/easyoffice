import type { AgentSkill } from '@easyoffice/agent-core'
import type { AttachmentMeta } from '../../shared/desktop-api'
import { t } from '../i18n/locale'

/**
 * Media understanding for Sheets: reuses the shared analyze-media pipeline
 * (EasyOffice or BYOK image/audio/video provider). Optional feature: when no
 * media provider is configured the tool is hidden.
 */
const ANALYZE_MEDIA_TOOL = {
  name: 'analyze_media',
  description:
    'Analyze images, audio or video with the configured media provider (EasyOffice or BYOK media key). ' +
    'Pass local attachments by attachmentIndexes (0-based, from the attachment list) or remote URLs in mediaUrls, plus explicit requirements. ' +
    'Images are also already visible in the chat message; use this tool when you need a detailed structured reading (tables, charts, handwriting, drawings, receipts) or for audio/video. ' +
    'For meeting audio ask for a transcript with speaker/time when available, minutes (topics, decisions) and action items as JSON rows; for image extraction ask for rows/columns and flag uncertain cells. ' +
    'Returns analysis text only (no file changes). Audio/video need a provider that supports media analysis.',
  inputSchema: {
    type: 'object',
    properties: {
      attachmentIndexes: {
        type: 'array',
        items: { type: 'integer' },
        description: '0-based attachment indexes from the attachment list',
      },
      mediaUrls: {
        type: 'array',
        items: { type: 'string' },
        description: 'image/audio/video URLs or absolute local file paths',
      },
      requirements: {
        type: 'string',
        description: 'What to extract or summarize, and the requested shape of the answer',
      },
    },
    required: ['requirements'],
  },
}

function fail(summary: string, output: string) {
  return { output, isError: true, summary }
}

export function createMediaSkill(
  getAttachments: () => readonly AttachmentMeta[],
  mediaAvailable: () => boolean = () => true,
): AgentSkill {
  return {
    id: 'media',
    systemPrompt: '',
    get tools() {
      return mediaAvailable() ? [ANALYZE_MEDIA_TOOL] : []
    },
    executeTool: async (call) => {
      if (call.name !== 'analyze_media') {
        return fail(call.name, `Unknown tool: ${call.name}`)
      }
      const requirements = String(call.input.requirements ?? '').trim()
      if (!requirements) return fail(t('aiAnalyzeBtn'), 'requirements must not be empty')
      const urls: string[] = []
      if (Array.isArray(call.input.mediaUrls)) {
        for (const raw of call.input.mediaUrls) {
          const value = String(raw ?? '').trim()
          if (value) urls.push(value)
        }
      }
      const list = getAttachments()
      if (Array.isArray(call.input.attachmentIndexes)) {
        for (const raw of call.input.attachmentIndexes) {
          const index = Number(raw)
          const att = Number.isInteger(index) ? list[index] : undefined
          if (!att) return fail(t('aiAnalyzeBtn'), 'Invalid attachment index (see the attachment list)')
          urls.push(att.path)
        }
      }
      if (urls.length === 0) {
        return fail(t('aiAnalyzeBtn'), 'give attachmentIndexes (attachment list) or mediaUrls')
      }
      if (urls.length > 12) return fail(t('aiAnalyzeBtn'), 'too many media items (at most 12 per call)')
      const result = await window.desktopApi.analyzeMedia({ mediaUrls: urls, requirements })
      if (result.error) return fail(t('aiAnalyzeBtn'), `media analysis failed: ${result.error}`)
      return {
        output: result.text || '(no analysis returned)',
        mutated: false,
        summary: t('aiAnalyzeBtn'),
      }
    },
  }
}