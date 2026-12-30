import { describe, expect, it } from 'vitest'
import { createFilesSkill } from '../src/renderer/ai/files-skill'
import type { AttachmentMeta } from '../src/shared/desktop-api'

const audio: AttachmentMeta = { path: 'C:/tmp/meeting.mp3', name: 'meeting.mp3', ext: 'mp3', sizeBytes: 2048 }

describe('files skill: audio attachment notes', () => {
  it('tells the model attached audio is not read inline and points to local transcription', () => {
    const skill = createFilesSkill(() => [audio])
    const context = skill.buildContext?.() ?? ''
    expect(context).toContain('会议纪要')
    expect(context).toContain('Attachment list')
    expect(context).toContain('meeting.mp3')
  })

  it('directs read_attachment on audio to local transcription instead of parsing text', async () => {
    const skill = createFilesSkill(() => [audio])
    const result = await skill.executeTool({ id: '1', name: 'read_attachment', input: { index: 0 } })
    expect(result.isError).toBeUndefined()
    expect(result.output).toContain('会议纪要')
  })
})