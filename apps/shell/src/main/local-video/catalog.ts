import type { VideoRecipeId, VideoSlotId } from '../../shared/local-video-api'

export interface VideoSlotDef {
  id: VideoSlotId
  label: string
  description: string
  required: boolean
  categories: string[]
}

export const VIDEO_SLOTS: readonly VideoSlotDef[] = [
  {
    id: 'diffusion_model',
    label: '扩散主模型（Diffusion model）',
    description: 'MiniMax H3 FL2VA / Ref2VA 主模型，优先选择量化 GGUF。',
    required: true,
    categories: ['diffusion_models'],
  },
  {
    id: 'llm',
    label: '文本编码器（Text encoder）',
    description: 'MiniMax H3 配套 Qwen3-VL 32B，或 Qwen3-VL 4B（需同时选择 P-H3 connector）。',
    required: true,
    categories: ['text_encoders'],
  },
  {
    id: 'llm_vision',
    label: '视觉塔（Vision tower，可选）',
    description: '文本编码器未内置视觉塔时使用；Ref2VA 参考图/视频通常需要。',
    required: false,
    categories: ['text_encoders', 'clip_vision'],
  },
  {
    id: 'embeddings_connectors',
    label: 'P-H3 文本连接器（可选）',
    description: '搭配 Qwen3-VL 4B 文本编码器时需要的 P-H3 connector。',
    required: false,
    categories: ['text_encoders'],
  },
  {
    id: 'vae',
    label: '视频 VAE（Video VAE）',
    description: 'MiniMax H3 视频解码 VAE；与 TAE 至少选择一个。',
    required: false,
    categories: ['vae'],
  },
  {
    id: 'tae',
    label: 'TAE（可选）',
    description: '可替代完整 VAE 用于编码/解码的 Tiny AutoEncoder。',
    required: false,
    categories: ['vae', 'vae_approx'],
  },
  {
    id: 'audio_vae',
    label: '音频 VAE（可选）',
    description: '安装后 H3 可生成同步音频；不安装时生成无声视频。',
    required: false,
    categories: ['vae'],
  },
] as const

export const VIDEO_RECIPES: ReadonlyArray<{
  id: VideoRecipeId
  name: string
  description: string
}> = [
  {
    id: 'minimax-h3-fl2va',
    name: 'MiniMax H3 FL2VA',
    description: '文生视频，可选首帧、尾帧或首尾帧条件。',
  },
  {
    id: 'minimax-h3-ref2va',
    name: 'MiniMax H3 Ref2VA',
    description: '多模态参考：参考图、参考视频、参考音频。',
  },
]

export interface VideoCatalogFile {
  id: string
  slotId: VideoSlotId
  label: string
  fileName: string
  sizeBytes: number
  sha256: string
  repo: string
  remotePath: string
  recommended?: boolean
}

const H3_REPO = 'unsloth/MiniMax-H3-GGUF'

export const VIDEO_CATALOG_FILES: readonly VideoCatalogFile[] = [
  {
    id: 'diffusion_model:fl2va-q4',
    slotId: 'diffusion_model',
    label: 'FL2VA 主模型 Q4_K（约 10.6 GB）',
    fileName: 'minimax_h3_fl2va_pruned-Q4_K.gguf',
    sizeBytes: 11420663904,
    sha256: 'dd948e08ad0ba3c71bd42f368e283dd82e790f5122a63b276e22a3e0283d0c10',
    repo: H3_REPO,
    remotePath: 'minimax_h3_fl2va_pruned-Q4_K.gguf',
    recommended: true,
  },
  {
    id: 'diffusion_model:fl2va-q2',
    slotId: 'diffusion_model',
    label: 'FL2VA 主模型 Q2_K（约 6.3 GB）',
    fileName: 'minimax_h3_fl2va_pruned-Q2_K.gguf',
    sizeBytes: 6724190304,
    sha256: '696866a3c98ea0bb7e96b8a273aafb7c588ca8e6fb669303956eb270cedb68aa',
    repo: H3_REPO,
    remotePath: 'minimax_h3_fl2va_pruned-Q2_K.gguf',
  },
  {
    id: 'diffusion_model:fl2va-q8',
    slotId: 'diffusion_model',
    label: 'FL2VA 主模型 Q8_0（约 20 GB）',
    fileName: 'minimax_h3_fl2va_pruned-Q8_0.gguf',
    sizeBytes: 21437786208,
    sha256: '1c77759fd30e4b41dd4fb341d684518177f544428c6186fd9f5fd96f8ebf55d4',
    repo: H3_REPO,
    remotePath: 'minimax_h3_fl2va_pruned-Q8_0.gguf',
  },
  {
    id: 'diffusion_model:ref2va-q4',
    slotId: 'diffusion_model',
    label: 'Ref2VA 主模型 Q4_K（约 10.6 GB）',
    fileName: 'minimax_h3_ref2va_pruned-Q4_K.gguf',
    sizeBytes: 11381096544,
    sha256: '2fa5840021cf6967843eaeefde9aaa277e540de02986d5ee3d5b0e6a7a8c9dec',
    repo: H3_REPO,
    remotePath: 'minimax_h3_ref2va_pruned-Q4_K.gguf',
  },
  {
    id: 'llm:qwen32-q2',
    slotId: 'llm',
    label: 'Qwen3-VL 32B MiniMax H3 Q2_K_M（约 12.2 GB）',
    fileName: 'qwen3vl_32b_minimax_h3-Q2_K_M.gguf',
    sizeBytes: 13102161024,
    sha256: 'a8ccadccd57ef34c838ffb8a7da8368bb554721b2760274a1d3b0df63960b997',
    repo: H3_REPO,
    remotePath: 'qwen3vl_32b_minimax_h3-Q2_K_M.gguf',
    recommended: true,
  },
  {
    id: 'llm:qwen32-q4',
    slotId: 'llm',
    label: 'Qwen3-VL 32B MiniMax H3 Q4_K_M（约 17 GB）',
    fileName: 'qwen3vl_32b_minimax_h3-Q4_K_M.gguf',
    sizeBytes: 18218065024,
    sha256: '11e6efe70a57ce7f4838c47bdbd1a1c4b8ce10e2b7747f1b065990b70f4b05fc',
    repo: H3_REPO,
    remotePath: 'qwen3vl_32b_minimax_h3-Q4_K_M.gguf',
  },
  {
    id: 'vae:video-vae',
    slotId: 'vae',
    label: 'H3 Video VAE FP16（约 4.85 GB）',
    fileName: 'minimax_h3_video_vae_fp16.safetensors',
    sizeBytes: 5207808496,
    sha256: '7c1f131492e7eddacaac9069a61b81bdd39de5cc96561e677c5eab1cdce5e522',
    repo: H3_REPO,
    remotePath: 'vae/minimax_h3_video_vae_fp16.safetensors',
    recommended: true,
  },
  {
    id: 'audio_vae:audio-vae',
    slotId: 'audio_vae',
    label: 'H3 Audio VAE FP32（约 0.56 GB）',
    fileName: 'minimax_h3_audio_vae_fp32.safetensors',
    sizeBytes: 605254808,
    sha256: '8e505d95dd1561d47abd43d4238fd40d9bb1ae9e147ed0a4cba778d76ae4db48',
    repo: H3_REPO,
    remotePath: 'vae/minimax_h3_audio_vae_fp32.safetensors',
    recommended: true,
  },
] as const

export function catalogFilesForSlot(slotId: VideoSlotId): VideoCatalogFile[] {
  return VIDEO_CATALOG_FILES.filter((file) => file.slotId === slotId)
}

export function catalogFileById(id: string): VideoCatalogFile | null {
  return VIDEO_CATALOG_FILES.find((file) => file.id === id) ?? null
}

export function slotDef(id: VideoSlotId): VideoSlotDef | null {
  return VIDEO_SLOTS.find((slot) => slot.id === id) ?? null
}

export const RECOMMENDED_RECIPE: VideoRecipeId = 'minimax-h3-fl2va'

export const RECOMMENDED_SLOTS: Partial<Record<VideoSlotId, string>> = {
  diffusion_model: 'diffusion_models/minimax_h3_fl2va_pruned-Q4_K.gguf',
  llm: 'text_encoders/qwen3vl_32b_minimax_h3-Q2_K_M.gguf',
  vae: 'vae/minimax_h3_video_vae_fp16.safetensors',
  audio_vae: 'vae/minimax_h3_audio_vae_fp32.safetensors',
}

export const RECOMMENDED_TOTAL_BYTES = VIDEO_CATALOG_FILES.filter(
  (file) => file.recommended,
).reduce((sum, file) => sum + file.sizeBytes, 0)

export const VIDEO_FILE_EXTENSIONS = [
  '.gguf',
  '.safetensors',
  '.sft',
  '.ckpt',
  '.pt',
  '.pth',
  '.bin',
]
export const LORA_FILE_EXTENSIONS = ['.safetensors', '.gguf', '.pt', '.bin']
