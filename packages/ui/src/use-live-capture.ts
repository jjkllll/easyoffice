import { useCallback, useEffect, useRef, useState } from 'react'
import { VOICE_SAMPLE_RATE } from './voice-pcm'

/** How much audio one push carries; smaller feels snappier, larger costs fewer round trips. */
export const VOICE_CHUNK_SEC = 0.25

function resample(input: Float32Array, from: number, to: number): Float32Array {
  if (from === to) return input
  const ratio = from / to
  const length = Math.max(1, Math.floor(input.length / ratio))
  const out = new Float32Array(length)
  for (let i = 0; i < length; i++) {
    const position = i * ratio
    const index = Math.floor(position)
    const next = Math.min(index + 1, input.length - 1)
    const fraction = position - index
    out[i] = input[index]! * (1 - fraction) + input[next]! * fraction
  }
  return out
}

function concat(a: Float32Array, b: Float32Array): Float32Array {
  const out = new Float32Array(a.length + b.length)
  out.set(a)
  out.set(b, a.length)
  return out
}

/**
 * Live microphone capture for streaming dictation: ScriptProcessor (still the
 * portable option in Electron) -> 16 kHz mono chunks of VOICE_CHUNK_SEC.
 * The caller decides what to do with each chunk; stop() flushes the remainder.
 */
export function useLiveCapture(onChunk: (pcm: Float32Array) => void): {
  capturing: boolean
  start: () => Promise<boolean>
  stop: () => void
  cancel: () => void
} {
  const [capturing, setCapturing] = useState(false)
  const chunkRef = useRef(onChunk)
  chunkRef.current = onChunk
  const state = useRef<{
    stream: MediaStream
    context: AudioContext
    processor: ScriptProcessorNode
    source: MediaStreamAudioSourceNode
    carry: Float32Array
  } | null>(null)

  const teardown = useCallback((flush: boolean) => {
    const current = state.current
    if (!current) return
    state.current = null
    try {
      if (flush && current.carry.length > 0) chunkRef.current(current.carry)
      current.processor.onaudioprocess = null
      current.source.disconnect()
      current.processor.disconnect()
      current.stream.getTracks().forEach((track) => track.stop())
      void current.context.close()
    } catch {
      // a closed context throws on disconnect; nothing left to clean
    }
    setCapturing(false)
  }, [])

  useEffect(() => () => teardown(false), [teardown])

  const start = useCallback(async () => {
    teardown(false)
    let stream: MediaStream
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: false,
          channelCount: 1,
        },
      })
    } catch {
      return false
    }
    try {
      const context = new AudioContext()
      const source = context.createMediaStreamSource(stream)
      const processor = context.createScriptProcessor(4096, 1, 1)
      const next: NonNullable<typeof state.current> = {
        stream,
        context,
        processor,
        source,
        carry: new Float32Array(0),
      }
      processor.onaudioprocess = (event) => {
        const down = resample(
          event.inputBuffer.getChannelData(0),
          context.sampleRate,
          VOICE_SAMPLE_RATE,
        )
        next.carry = concat(next.carry, down)
        const need = Math.round(VOICE_SAMPLE_RATE * VOICE_CHUNK_SEC)
        while (next.carry.length >= need) {
          chunkRef.current(next.carry.slice(0, need))
          next.carry = next.carry.slice(need)
        }
      }
      source.connect(processor)
      // a ScriptProcessor only runs when connected to a destination
      processor.connect(context.destination)
      state.current = next
      setCapturing(true)
      return true
    } catch {
      stream.getTracks().forEach((track) => track.stop())
      return false
    }
  }, [teardown])

  return {
    capturing,
    start,
    stop: () => teardown(true),
    cancel: () => teardown(false),
  }
}
