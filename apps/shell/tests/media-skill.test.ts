import { afterEach, describe, expect, it, vi } from 'vitest'
import { artifactFromCall, settleArtifact } from '../src/renderer/src/ask-artifacts'
import { toolNoteKind } from '../src/renderer/src/ask-tool-notes'
import { createMediaGenerationSkill } from '../src/renderer/src/media-skill'

function setWindowApi(api: Record<string, unknown>): void {
  ;(globalThis as { window?: unknown }).window = { aiOffice: api }
}

describe('main assistant media skill', () => {
  afterEach(() => {
    delete (globalThis as { window?: unknown }).window
  })

  it('lists media models and generates image/video files with artifact output paths', async () => {
    const aiGenerateImage = vi.fn(async (request: Record<string, unknown>) => ({
      ok: true,
      path: '/Pictures/EasyOffice/AI生图-1.png',
      width: 768,
      height: 768,
      model: 'qwen-image-2.1-q4',
      mime: 'image/png',
      ...request,
    }))
    const aiGenerateVideo = vi.fn(async () => ({
      ok: true,
      path: '/Pictures/EasyOffice/AI视频-1.webm',
      model: 'minimax-h3-fl2va',
      mime: 'video/webm',
      note: '56 帧 · 24 FPS',
    }))
    setWindowApi({
      aiMediaModels: vi.fn(async () => ({
        imageLocalModels: [],
        imageApiModels: [],
        imageTextDecoders: [],
        video: { ready: true, recipe: 'minimax-h3-fl2va', missing: [], loras: [] },
      })),
      aiGenerateImage,
      aiGenerateVideo,
      aiCancelMediaGeneration: vi.fn(async () => undefined),
    })
    const skill = createMediaGenerationSkill()
    const names = skill.tools.map((tool) => tool.name)
    expect(names).toEqual(['media_models', 'generate_image', 'generate_video'])

    const list = await skill.executeTool({ id: '1', name: 'media_models', input: {} })
    expect(list.isError).toBeUndefined()
    expect(list.output).toContain('minimax-h3-fl2va')

    const imageCall = {
      id: '2',
      name: 'generate_image',
      input: { prompt: 'a red lantern', source: 'local', width: 512, height: 512 },
    }
    const imageExec = await skill.executeTool(imageCall)
    expect(aiGenerateImage).toHaveBeenCalledWith(
      expect.objectContaining({
        prompt: 'a red lantern',
        source: 'local',
        width: 512,
        height: 512,
      }),
    )
    expect(imageExec.output).toContain('output_path: /Pictures/EasyOffice/AI生图-1.png')
    expect(toolNoteKind(imageCall)).toBe('create')
    const artifact = artifactFromCall(imageCall)!
    expect(settleArtifact([artifact], imageCall, imageExec)[0]).toMatchObject({
      status: 'done',
      path: '/Pictures/EasyOffice/AI生图-1.png',
      name: 'AI生图-1.png',
    })

    const videoCall = {
      id: '3',
      name: 'generate_video',
      input: { prompt: 'a cat in rain', videoFrames: 56 },
    }
    const videoExec = await skill.executeTool(videoCall)
    expect(aiGenerateVideo).toHaveBeenCalledWith(
      expect.objectContaining({ prompt: 'a cat in rain' }),
    )
    expect(videoExec.output).toContain('output_path: /Pictures/EasyOffice/AI视频-1.webm')
    expect(settleArtifact([artifactFromCall(videoCall)!], videoCall, videoExec)[0]).toMatchObject({
      status: 'done',
      path: '/Pictures/EasyOffice/AI视频-1.webm',
    })
  })
})
