/**
 * One live dictation: audio chunks go in, partial text comes out, and an
 * endpoint hands back the finished sentence. The recognizer instance is shared
 * with the one-shot path through the engine (same model, same config), so a
 * preloaded model is warm for both.
 */
import {
  VoiceEngineError,
  VOICE_TAIL_PADDING_SEC,
  onlineConfig,
  resolveLocalModel,
  sherpaAddon,
  type OnlineRecognizerLike,
  type OnlineStreamLike,
} from './voice-engine'
import type { AiSettings } from '@easyoffice/ai-provider'
import { createVoiceGate, type VoiceGate } from './voice-preprocess'

/** Result of pushing one chunk: fresh partial text and/or a finished sentence. */
export interface StreamingUpdate {
  /** the current sentence so far (may shrink as the model revises it) */
  text: string
  /** a sentence that ended with an endpoint; consume it and keep going */
  endpoint: string | null
}

export class LocalStreamingSession {
  private closed = false

  private constructor(
    private readonly recognizer: OnlineRecognizerLike,
    private readonly stream: OnlineStreamLike,
    private readonly gate: VoiceGate | null = null,
  ) {}

  static start(
    settings: AiSettings,
    modelsRoot: string,
    bundledRoot = '',
    profileFile = '',
  ): LocalStreamingSession {
    const { setup, threads } = resolveLocalModel(settings, modelsRoot, bundledRoot)
    if (!setup.online) {
      throw new VoiceEngineError(
        'not-configured',
        'this model cannot stream; pick a streaming model',
      )
    }
    const addon = sherpaAddon()
    const recognizer = new addon.OnlineRecognizer(onlineConfig(setup, threads))
    let gate: VoiceGate | null = null
    if (profileFile && settings.voice) {
      try {
        gate = createVoiceGate({
          settings: settings.voice.input,
          bundledRoot,
          userRoot: modelsRoot,
          profileFile,
        })
      } catch {
        // optional pre-processing must never take dictation down with it
        gate = null
      }
    }
    return new LocalStreamingSession(recognizer, recognizer.createStream(), gate)
  }

  push(pcm: Float32Array, sampleRate = 16_000): StreamingUpdate {
    if (this.closed) throw new VoiceEngineError('not-configured', 'the streaming session is closed')
    if (pcm.length > 0) {
      if (this.gate && sampleRate === 16_000) {
        const gated = this.gate.push(pcm)
        if (gated.length > 0) {
          this.stream.acceptWaveform({ samples: gated, sampleRate: 16_000 })
        }
      } else {
        this.stream.acceptWaveform({ samples: pcm, sampleRate })
      }
    }
    while (this.recognizer.isReady(this.stream)) this.recognizer.decode(this.stream)
    const text = (this.recognizer.getResult(this.stream).text ?? '').trim()
    if (this.recognizer.isEndpoint(this.stream)) {
      this.recognizer.reset(this.stream)
      return { text: '', endpoint: text || null }
    }
    return { text, endpoint: null }
  }

  /** Flushes the pending sentence; call once when the take ends. */
  finish(sampleRate = 16_000): string {
    if (this.closed) return ''
    this.closed = true
    if (this.gate && sampleRate === 16_000) {
      const tail = this.gate.flush()
      if (tail.length > 0) {
        this.stream.acceptWaveform({ samples: tail, sampleRate: 16_000 })
      }
    }
    // streaming paraformer drops the last word without a short silent tail
    this.stream.acceptWaveform({
      samples: new Float32Array(Math.round(sampleRate * VOICE_TAIL_PADDING_SEC)),
      sampleRate,
    })
    while (this.recognizer.isReady(this.stream)) this.recognizer.decode(this.stream)
    return (this.recognizer.getResult(this.stream).text ?? '').trim()
  }

  dispose(): void {
    this.closed = true
  }
}
