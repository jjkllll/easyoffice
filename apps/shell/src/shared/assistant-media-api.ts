export interface AssistantMediaLocalImageModel {
  id: string
  label: string
  installed: boolean
  hasTextDecoder: boolean
}

export interface AssistantMediaApiImageModel {
  id: string
  label: string
  source: 'byok' | 'server'
  provider: string
  model: string
}

export interface AssistantMediaTextDecoder {
  id: string
  label: string
  installed: boolean
  imported?: boolean
}

export interface AssistantMediaModels {
  imageLocalModels: AssistantMediaLocalImageModel[]
  imageApiModels: AssistantMediaApiImageModel[]
  imageTextDecoders: AssistantMediaTextDecoder[]
  video: {
    ready: boolean
    recipe: string
    missing: string[]
    loras: Array<{ id: string; name: string }>
  }
}

export interface AssistantGenerateImageInput {
  prompt: string
  negativePrompt?: string
  /** auto prefers an installed local image model, then a configured API image model */
  source?: 'auto' | 'local' | 'api'
  /** local image model id or API model option id/label; omit to use the default route */
  model?: string
  width?: number
  height?: number
  steps?: number
  seed?: number
  aspectRatio?: string
  resolution?: number
  referenceImagePath?: string
  /** standalone text decoder id/label to replace the local model text encoder */
  textDecoder?: string
}

export interface AssistantGenerateVideoInput {
  prompt: string
  negativePrompt?: string
  width?: number
  height?: number
  videoFrames?: number
  fps?: number
  steps?: number
  seed?: number
  loras?: Array<{ name?: string; id?: string; multiplier?: number }>
  initImagePath?: string
  endImagePath?: string
  referenceImagePaths?: string[]
  outputFormat?: 'webm' | 'mp4' | 'avi' | 'webp'
}

export interface AssistantGenerateMediaResult {
  ok: boolean
  path?: string
  width?: number
  height?: number
  model?: string
  mime?: string
  note?: string
  error?: string
}
