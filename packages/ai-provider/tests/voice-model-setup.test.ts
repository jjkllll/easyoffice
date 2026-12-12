import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { pcmToWav } from '../src/voice-transcribe'
import { voiceModelRecognizerSetup } from '../src/voice-model-setup'

const DIR = join('/models', 'x')
const at = (name: string): string => join(DIR, name)

describe('recognizer setup from model files', () => {
  it('builds a streaming paraformer config', () => {
    const setup = voiceModelRecognizerSetup('streaming-paraformer', DIR, [
      'encoder.int8.onnx',
      'decoder.int8.onnx',
      'tokens.txt',
      'README.md',
    ])
    expect(setup?.online?.paraformer).toEqual({
      encoder: at('encoder.int8.onnx'),
      decoder: at('decoder.int8.onnx'),
    })
    expect(setup?.tokens).toBe(at('tokens.txt'))
  })

  it('needs a joiner for a streaming transducer', () => {
    expect(
      voiceModelRecognizerSetup('streaming-transducer', DIR, [
        'encoder.int8.onnx',
        'decoder.int8.onnx',
        'tokens.txt',
      ]),
    ).toBeNull()
    const setup = voiceModelRecognizerSetup('streaming-transducer', DIR, [
      'encoder-epoch-99-avg-1.int8.onnx',
      'decoder-epoch-99-avg-1.int8.onnx',
      'joiner-epoch-99-avg-1.int8.onnx',
      'tokens.txt',
    ])
    expect(setup?.online?.transducer?.joiner).toContain('joiner-epoch-99')
  })

  it('maps the offline families to their model file', () => {
    const paraformer = voiceModelRecognizerSetup('offline-paraformer', DIR, [
      'model.int8.onnx',
      'tokens.txt',
    ])
    expect(paraformer?.offline?.paraformer?.model).toBe(at('model.int8.onnx'))
    const sense = voiceModelRecognizerSetup('offline-sense-voice', DIR, [
      'model.int8.onnx',
      'tokens.txt',
    ])
    expect(sense?.offline?.senseVoice?.model).toBe(at('model.int8.onnx'))
  })

  it('treats a missing vocabulary as an incomplete install', () => {
    expect(
      voiceModelRecognizerSetup('streaming-paraformer', DIR, [
        'encoder.int8.onnx',
        'decoder.int8.onnx',
      ]),
    ).toBeNull()
  })

  it('reads a punctuation model without tokens', () => {
    const setup = voiceModelRecognizerSetup('punctuation', DIR, ['model.int8.onnx'])
    expect(setup?.punctuation?.model).toBe(at('model.int8.onnx'))
    expect(setup?.tokens).toBe('')
  })

  it('refuses FunASR weights: they need the external service', () => {
    expect(voiceModelRecognizerSetup('funasr', DIR, ['model.pt', 'tokens.json'])).toBeNull()
  })
})

describe('pcm to wav', () => {
  const header = (bytes: Uint8Array): string =>
    Array.from(bytes.slice(0, 4))
      .map((c) => String.fromCharCode(c))
      .join('')

  it('writes a 16-bit mono header with the right sizes', () => {
    const pcm = new Float32Array(4)
    const wav = pcmToWav(pcm, 16000)
    const view = new DataView(wav.buffer)
    expect(header(wav)).toBe('RIFF')
    expect(wav.byteLength).toBe(44 + pcm.length * 2)
    expect(view.getUint32(24, true)).toBe(16000)
    expect(view.getUint16(22, true)).toBe(1)
    expect(view.getUint32(40, true)).toBe(pcm.length * 2)
  })

  it('clamps samples instead of wrapping them', () => {
    const wav = pcmToWav(new Float32Array([2, -2, 0]), 16000)
    const view = new DataView(wav.buffer)
    expect(view.getInt16(44, true)).toBe(0x7fff)
    expect(view.getInt16(46, true)).toBe(-0x8000)
    expect(view.getInt16(48, true)).toBe(0)
  })
})
