export interface ImageTextDecoderState {
  id: string
  label: string
  note: string
  fileName: string
  sizeBytes: number
  installed: boolean
  imported?: boolean
}

export interface ImageTextDecoderProgress {
  modelId: string
  phase: 'download' | 'verifying' | 'done' | 'error' | 'cancelled'
  received: number
  total: number
  file?: string
  error?: string
}
