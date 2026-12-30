import type { AgentSkill, AgentToolCall, AgentToolDef, ToolExecution } from '@easyoffice/agent-core'

const MEDIA_MODELS_TOOL = 'media_models'
const GENERATE_IMAGE_TOOL = 'generate_image'
const GENERATE_VIDEO_TOOL = 'generate_video'

function failure(error: unknown, summary = '生成失败'): ToolExecution {
  const message = error instanceof Error ? error.message : String(error)
  return { output: `summary: ${message}`, isError: true, summary }
}

function errorResult(message: string, summary = '参数无效'): ToolExecution {
  return { output: `summary: ${message}`, isError: true, summary }
}

async function listModels(): Promise<ToolExecution> {
  try {
    const models = await window.aiOffice.aiMediaModels()
    return {
      output: JSON.stringify(models, null, 2),
      summary: '查看可用生图/生视频模型',
    }
  } catch (error) {
    return failure(error, '读取媒体模型失败')
  }
}

async function generateImage(
  input: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<ToolExecution> {
  const prompt = typeof input.prompt === 'string' ? input.prompt.trim() : ''
  if (!prompt) return errorResult('generate_image 需要 prompt')
  const source =
    input.source === 'local' || input.source === 'api' || input.source === 'auto'
      ? (input.source as 'auto' | 'local' | 'api')
      : undefined
  const request = {
    prompt,
    ...(typeof input.negativePrompt === 'string' ? { negativePrompt: input.negativePrompt } : {}),
    ...(source ? { source } : {}),
    ...(typeof input.model === 'string' && input.model.trim() ? { model: input.model.trim() } : {}),
    ...(Number.isFinite(Number(input.width)) ? { width: Number(input.width) } : {}),
    ...(Number.isFinite(Number(input.height)) ? { height: Number(input.height) } : {}),
    ...(Number.isFinite(Number(input.steps)) ? { steps: Number(input.steps) } : {}),
    ...(Number.isFinite(Number(input.seed)) ? { seed: Number(input.seed) } : {}),
    ...(typeof input.aspectRatio === 'string' ? { aspectRatio: input.aspectRatio } : {}),
    ...(Number.isFinite(Number(input.resolution)) ? { resolution: Number(input.resolution) } : {}),
    ...(typeof input.referenceImagePath === 'string' && input.referenceImagePath.trim()
      ? { referenceImagePath: input.referenceImagePath.trim() }
      : {}),
    ...(typeof input.textDecoder === 'string' && input.textDecoder.trim()
      ? { textDecoder: input.textDecoder.trim() }
      : {}),
  }
  const onAbort = (): void => {
    void window.aiOffice.aiCancelMediaGeneration()
  }
  signal?.addEventListener('abort', onAbort, { once: true })
  try {
    const result = await window.aiOffice.aiGenerateImage(request)
    if (!result.ok || !result.path) return failure(result.error ?? '生图失败')
    const lines = [
      `output_path: ${result.path}`,
      `model: ${result.model ?? 'unknown'}`,
      ...(result.width && result.height ? [`size: ${result.width}x${result.height}`] : []),
      `mime: ${result.mime ?? 'image/png'}`,
      ...(result.note ? [`note: ${result.note}`] : []),
    ]
    return { output: lines.join('\n'), summary: '生成图片' }
  } catch (error) {
    return failure(error, '生图失败')
  } finally {
    signal?.removeEventListener('abort', onAbort)
  }
}

async function generateVideo(
  input: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<ToolExecution> {
  const prompt = typeof input.prompt === 'string' ? input.prompt.trim() : ''
  if (!prompt) return errorResult('generate_video 需要 prompt')
  const loras = Array.isArray(input.loras)
    ? input.loras
        .filter((item): item is Record<string, unknown> => !!item && typeof item === 'object')
        .map((item) => ({
          ...(typeof item.name === 'string' ? { name: item.name } : {}),
          ...(typeof item.id === 'string' ? { id: item.id } : {}),
          ...(Number.isFinite(Number(item.multiplier))
            ? { multiplier: Number(item.multiplier) }
            : {}),
        }))
    : undefined
  const refImages = Array.isArray(input.referenceImagePaths)
    ? input.referenceImagePaths.filter(
        (value): value is string => typeof value === 'string' && value.trim().length > 0,
      )
    : undefined
  const request = {
    prompt,
    ...(typeof input.negativePrompt === 'string' ? { negativePrompt: input.negativePrompt } : {}),
    ...(Number.isFinite(Number(input.width)) ? { width: Number(input.width) } : {}),
    ...(Number.isFinite(Number(input.height)) ? { height: Number(input.height) } : {}),
    ...(Number.isFinite(Number(input.videoFrames))
      ? { videoFrames: Number(input.videoFrames) }
      : {}),
    ...(Number.isFinite(Number(input.fps)) ? { fps: Number(input.fps) } : {}),
    ...(Number.isFinite(Number(input.steps)) ? { steps: Number(input.steps) } : {}),
    ...(Number.isFinite(Number(input.seed)) ? { seed: Number(input.seed) } : {}),
    ...(loras && loras.length > 0 ? { loras } : {}),
    ...(typeof input.initImagePath === 'string' && input.initImagePath.trim()
      ? { initImagePath: input.initImagePath.trim() }
      : {}),
    ...(typeof input.endImagePath === 'string' && input.endImagePath.trim()
      ? { endImagePath: input.endImagePath.trim() }
      : {}),
    ...(refImages && refImages.length > 0 ? { referenceImagePaths: refImages } : {}),
    ...(typeof input.outputFormat === 'string' &&
    ['webm', 'mp4', 'avi', 'webp'].includes(input.outputFormat)
      ? { outputFormat: input.outputFormat as 'webm' | 'mp4' | 'avi' | 'webp' }
      : {}),
  }
  const onAbort = (): void => {
    void window.aiOffice.aiCancelMediaGeneration()
  }
  signal?.addEventListener('abort', onAbort, { once: true })
  try {
    const result = await window.aiOffice.aiGenerateVideo(request)
    if (!result.ok || !result.path) return failure(result.error ?? '生视频失败')
    const lines = [
      `output_path: ${result.path}`,
      `model: ${result.model ?? 'unknown'}`,
      `mime: ${result.mime ?? 'video/webm'}`,
      ...(result.note ? [`note: ${result.note}`] : []),
    ]
    return { output: lines.join('\n'), summary: '生成视频' }
  } catch (error) {
    return failure(error, '生视频失败')
  } finally {
    signal?.removeEventListener('abort', onAbort)
  }
}

const tools: AgentToolDef[] = [
  {
    name: MEDIA_MODELS_TOOL,
    description:
      'List available image generation models (installed local image models, configured API image models, installed standalone text decoders) and local MiniMax H3 video readiness, selected recipe/components, missing components, and installed LoRAs.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: GENERATE_IMAGE_TOOL,
    description:
      'Generate an image from a text prompt and save it as a local file. Can use an installed local image model or a configured API image model (including official server models). Returns output_path which can be shown to the user. Call media_models first when unsure which models exist.',
    inputSchema: {
      type: 'object',
      properties: {
        prompt: { type: 'string', description: 'Detailed image prompt' },
        negativePrompt: {
          type: 'string',
          description: 'Things to avoid (local image models only)',
        },
        source: {
          type: 'string',
          enum: ['auto', 'local', 'api'],
          description:
            'Generation backend; auto prefers an installed local image model, otherwise a configured API model',
        },
        model: {
          type: 'string',
          description:
            'Local image model id/label or API image model id/label from media_models; omit for default',
        },
        width: {
          type: 'integer',
          description: 'Local image width in pixels (64..2048, default 768)',
        },
        height: {
          type: 'integer',
          description: 'Local image height in pixels (64..2048, default 768)',
        },
        steps: { type: 'integer', description: 'Sampling steps for local image generation' },
        seed: { type: 'integer', description: 'Random seed; -1 for random' },
        aspectRatio: {
          type: 'string',
          description: 'API image aspect ratio, e.g. 1:1, 16:9, 9:16',
        },
        resolution: {
          type: 'integer',
          description: 'API image long-edge resolution, default 1024',
        },
        referenceImagePath: {
          type: 'string',
          description: 'Optional local path of a reference image for image-to-image / edit',
        },
        textDecoder: {
          type: 'string',
          description:
            'Optional standalone text decoder id/label from media_models to replace the local model text encoder',
        },
      },
      required: ['prompt'],
    },
  },
  {
    name: GENERATE_VIDEO_TOOL,
    description:
      'Generate a video with the local MiniMax H3 runtime and save it as a local file. Requires ready local video components; call media_models first to check readiness, recipe (FL2VA or Ref2VA), and available LoRAs. Returns output_path.',
    inputSchema: {
      type: 'object',
      properties: {
        prompt: { type: 'string', description: 'Detailed video prompt' },
        negativePrompt: { type: 'string', description: 'Optional negative prompt' },
        width: { type: 'integer', description: 'Video width, multiple of 32 (default 1344)' },
        height: { type: 'integer', description: 'Video height, multiple of 32 (default 768)' },
        videoFrames: {
          type: 'integer',
          description: 'Requested frame count (default 56; H3 aligns to 17n+5)',
        },
        fps: { type: 'integer', description: 'Frames per second (H3 default 24)' },
        steps: { type: 'integer', description: 'Sampling steps' },
        seed: { type: 'integer', description: 'Random seed; -1 for random' },
        loras: {
          type: 'array',
          description: 'Installed LoRAs to apply with multipliers',
          items: {
            type: 'object',
            properties: {
              name: { type: 'string', description: 'LoRA name or id from media_models' },
              id: { type: 'string', description: 'LoRA id from media_models' },
              multiplier: { type: 'number', description: 'LoRA strength, default 1' },
            },
          },
        },
        initImagePath: { type: 'string', description: 'FL2VA first-frame image path' },
        endImagePath: { type: 'string', description: 'FL2VA last-frame image path' },
        referenceImagePaths: {
          type: 'array',
          items: { type: 'string' },
          description: 'Ref2VA reference image paths (not combinable with init/end frames)',
        },
        outputFormat: {
          type: 'string',
          enum: ['webm', 'mp4', 'avi', 'webp'],
          description: 'Output container format, default webm',
        },
      },
      required: ['prompt'],
    },
  },
]

const SYSTEM_PROMPT = `You can create images and videos for the user with the media tools:
- media_models lists available local/API image models, standalone text decoders, and local MiniMax H3 video readiness/LoRAs.
- generate_image creates an image file using a local or API image model. Use its output_path to tell the user where the file was saved.
- generate_video creates a video file with the local MiniMax H3 runtime. Video generation can take a long time; report the output_path when it succeeds.

Rules:
1. When the user asks to generate/draw/create an image or video, call the matching tool instead of only describing how.
2. If model choice or video readiness is uncertain, call media_models first. If video components are missing, tell the user which components are missing and where to install them (Settings → 视频模型).
3. Never claim an image or video was created unless the tool returned an output_path.
4. For generate_video, FL2VA supports optional first/last frames; Ref2VA uses referenceImagePaths and cannot be combined with first/last frames. Follow the recipe reported by media_models.
5. Put LoRA use in the structured loras field, never as <lora:...> tags in the prompt.`

export function createMediaGenerationSkill(): AgentSkill {
  return {
    id: 'media-generation',
    systemPrompt: SYSTEM_PROMPT,
    tools,
    executeTool: async (call: AgentToolCall, signal?: AbortSignal): Promise<ToolExecution> => {
      switch (call.name) {
        case MEDIA_MODELS_TOOL:
          return listModels()
        case GENERATE_IMAGE_TOOL:
          return generateImage(call.input, signal)
        case GENERATE_VIDEO_TOOL:
          return generateVideo(call.input, signal)
        default:
          return errorResult(`未知工具：${call.name}`, '未知工具')
      }
    },
  }
}
