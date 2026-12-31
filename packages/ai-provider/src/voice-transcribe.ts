import type { AiSettings } from './types'

/**
 * One recorded take handed to the main process for transcription, and what
 * comes back. Shared by the settings self test and the AI composer's microphone
 * so every window speaks the same request/response shape.
 *
 * 'runtime-missing' means the local engine cannot run in this build; the caller
 * shows that as a setup hint instead of a generic failure.
 */
export type VoiceTranscribeErrorCode =
  'runtime-missing' | 'not-configured' | 'no-speech' | 'auth' | 'http' | 'network' | 'timeout'

export interface VoiceTranscribeAudio {
  /** mono float samples in [-1, 1]; the recorder resamples to 16 kHz */
  pcm: Float32Array
  sampleRate: number
  /** the sender's unsaved settings, so a test exercises what the user sees */
  settings?: AiSettings
}

export type VoiceTranscribeResult =
  | { ok: true; text: string; ms: number; via: string }
  | { ok: false; code: VoiceTranscribeErrorCode; error: string }

/**
 * Minimal 16-bit mono PCM WAV container. The cloud transcription APIs want a
 * file; the browser hands us raw samples, so the header is written here rather
 * than pulling in an audio library.
 */
export function pcmToWav(pcm: Float32Array, sampleRate: number): Uint8Array {
  const dataBytes = pcm.length * 2
  const buffer = new ArrayBuffer(44 + dataBytes)
  const view = new DataView(buffer)
  const writeAscii = (offset: number, text: string): void => {
    for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i))
  }
  writeAscii(0, 'RIFF')
  view.setUint32(4, 36 + dataBytes, true)
  writeAscii(8, 'WAVE')
  writeAscii(12, 'fmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true) // PCM
  view.setUint16(22, 1, true) // mono
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * 2, true) // byte rate
  view.setUint16(32, 2, true) // block align
  view.setUint16(34, 16, true) // bits per sample
  writeAscii(36, 'data')
  view.setUint32(40, dataBytes, true)
  let offset = 44
  for (let i = 0; i < pcm.length; i++) {
    const clamped = Math.max(-1, Math.min(1, pcm[i]!))
    view.setInt16(offset, clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff, true)
    offset += 2
  }
  return new Uint8Array(buffer)
}

// ── Live dictation (local streaming model) ──────────────────────────

export type VoiceStreamErrorCode = 'runtime-missing' | 'not-configured'

export type VoiceStreamStartResult =
  { ok: true; sessionId: string } | { ok: false; code: VoiceStreamErrorCode; error: string }

export type VoiceStreamPushResult =
  | { ok: true; text: string; endpoint: string | null }
  | { ok: false; code: VoiceStreamErrorCode; error: string }

export type VoiceStreamStopResult =
  { ok: true; text: string } | { ok: false; code: VoiceStreamErrorCode; error: string }
