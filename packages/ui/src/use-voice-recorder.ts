import { useCallback, useEffect, useRef, useState } from 'react'
import { decodeTakeToPcm } from './voice-pcm'

/** One captured take, decoded to the samples the engines take. */
export interface VoiceTake {
  pcm: Float32Array
  sampleRate: number
}

/** getUserMedia can stall on an unanswered OS prompt; a take that never starts is an error. */
const MIC_START_TIMEOUT_MS = 10_000

/**
 * Microphone capture for the AI composer: click starts, click stops and hands
 * back the bytes. Everything stays local until the caller sends them to the
 * transcription handler; the stream is released on stop, cancel and unmount.
 */
export function useVoiceRecorder(): {
  recording: boolean
  /** false when the microphone is unavailable or refused */
  start: () => Promise<boolean>
  /** the captured take, or null when nothing was recorded */
  stop: () => Promise<VoiceTake | null>
  cancel: () => void
} {
  const [recording, setRecording] = useState(false)
  const streamRef = useRef<MediaStream | null>(null)
  const recorderRef = useRef<MediaRecorder | null>(null)
  const chunksRef = useRef<Blob[]>([])

  const release = useCallback(() => {
    for (const track of streamRef.current?.getTracks() ?? []) track.stop()
    streamRef.current = null
    recorderRef.current = null
    chunksRef.current = []
  }, [])

  useEffect(() => release, [release])

  const start = useCallback(async () => {
    release()
    try {
      const request = navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: false,
          channelCount: 1,
        },
      })
      // race the device open against a stall: a prompt nobody answers must not
      // leave the composer waiting forever
      const outcome = await Promise.race([
        request.then(
          () => 'ok' as const,
          () => 'refused' as const,
        ),
        new Promise<'timeout'>((resolve) =>
          setTimeout(() => resolve('timeout'), MIC_START_TIMEOUT_MS),
        ),
      ])
      if (outcome !== 'ok') {
        // a late success still owns a live stream: release it instead of leaking
        if (outcome === 'timeout')
          void request.then((late) => late.getTracks().forEach((t) => t.stop())).catch(() => {})
        setRecording(false)
        return false
      }
      const stream = await request
      const recorder = new MediaRecorder(stream)
      recorder.ondataavailable = (event) => {
        if (event.data.size > 0) chunksRef.current.push(event.data)
      }
      recorder.start()
      streamRef.current = stream
      recorderRef.current = recorder
      setRecording(true)
      return true
    } catch {
      release()
      setRecording(false)
      return false
    }
  }, [release])

  const stop = useCallback(async () => {
    const recorder = recorderRef.current
    if (!recorder) return null
    const stopped = new Promise<void>((resolve) => {
      recorder.addEventListener('stop', () => resolve(), { once: true })
    })
    if (recorder.state !== 'inactive') recorder.stop()
    await stopped
    const blob = new Blob(chunksRef.current, { type: recorder.mimeType || 'audio/webm' })
    release()
    setRecording(false)
    if (blob.size === 0) return null
    return decodeTakeToPcm(new Uint8Array(await blob.arrayBuffer()))
  }, [release])

  const cancel = useCallback(() => {
    try {
      recorderRef.current?.stop()
    } catch {
      // already stopped
    }
    release()
    setRecording(false)
  }, [release])

  return { recording, start, stop, cancel }
}
