/** Target rate for every speech engine we talk to (sherpa-onnx and the cloud APIs). */
export const VOICE_SAMPLE_RATE = 16_000

/**
 * Decodes a recorded take into 16 kHz mono samples. Web Audio does the
 * resampling: MediaRecorder produces Opus/WebM at whatever rate the device
 * runs, and both the local recognizer and the WAV upload need one fixed rate.
 */
export async function decodeTakeToPcm(
  bytes: Uint8Array,
): Promise<{ pcm: Float32Array; sampleRate: number } | null> {
  if (bytes.byteLength === 0) return null
  const context = new AudioContext()
  try {
    const copy = new ArrayBuffer(bytes.byteLength)
    new Uint8Array(copy).set(bytes)
    const decoded = await context.decodeAudioData(copy)
    const frames = Math.max(1, Math.ceil(decoded.duration * VOICE_SAMPLE_RATE))
    const offline = new OfflineAudioContext(1, frames, VOICE_SAMPLE_RATE)
    const source = offline.createBufferSource()
    source.buffer = decoded
    source.connect(offline.destination)
    source.start()
    const rendered = await offline.startRendering()
    return { pcm: rendered.getChannelData(0), sampleRate: VOICE_SAMPLE_RATE }
  } catch {
    return null
  } finally {
    void context.close()
  }
}
