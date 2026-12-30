export {
  decodeAudioToSpeech,
  resampleMono,
  chunkPcm,
  splitPcmAtPauses,
  formatTimestamp,
  transcribePcm,
  SPEECH_SAMPLE_RATE,
  TRANSCRIBE_CHUNK_SECONDS,
} from '@easyoffice/agent-core'
export type { SpeechChunk, TranscribeProgress, TranscribeSegment, TranscribeFn } from '@easyoffice/agent-core'