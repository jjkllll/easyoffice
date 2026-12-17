import { describe, expect, it } from 'vitest'
import {
  DEFAULT_MODEL_ID,
  MODELS,
  MODEL_HOSTS,
  formatModelSize,
  isUsableModel,
  modelById,
  modelUrl,
  pickModelHost,
} from '../src/shared/ai-model'

describe('the AI model registry', () => {
  it('offers one general CPU-friendly model, not a portrait-only / GPU pair', () => {
    expect(MODELS.filter((model) => model.available)).toHaveLength(1)
    const model = modelById('u2netp')
    expect(model.minBytes).toBeLessThan(10 * 1024 * 1024)
    expect(model.inputSide).toBe(320)
    // U2Net ends in a sigmoid
    expect(model.outputIsProbability).toBe(true)
    expect(DEFAULT_MODEL_ID).toBe('u2netp')
  })

  it('asks the domestic mirror first and HuggingFace only as a fallback', () => {
    expect(pickModelHost({ mirror: true, huggingface: true }).id).toBe('mirror')
    expect(pickModelHost({ mirror: true, huggingface: false }).id).toBe('mirror')
    expect(pickModelHost({ mirror: false, huggingface: true }).id).toBe('huggingface')
    // nothing answers: still hand back a host, so the error names a real URL
    expect(pickModelHost({ mirror: false, huggingface: false }).id).toBe('huggingface')
  })

  it('builds the repository path per host and per model', () => {
    for (const host of MODEL_HOSTS) {
      for (const model of MODELS) {
        const expected = host.root + '/' + model.repo + '/resolve/main/' + model.file
        expect(modelUrl(host, model)).toBe(expected)
      }
    }
  })

  it('rejects an error page or a half download', () => {
    const model = modelById('u2netp')
    expect(isUsableModel(new Uint8Array(1024), model)).toBe(false)
    const tiny = new Uint8Array(model.minBytes + 10)
    tiny[0] = 0x08 // a protobuf field, like the real file
    expect(isUsableModel(tiny, model)).toBe(true)
    const html = new TextEncoder().encode('<html>404</html>')
    const padded = new Uint8Array(model.minBytes + 10)
    padded.set(html.subarray(0, 10))
    expect(isUsableModel(padded, model)).toBe(false)
  })

  it('prints sizes the way the panel shows them', () => {
    expect(formatModelSize(0)).toBe('0.0 MB')
    expect(formatModelSize(213 * 1024 * 1024)).toBe('213 MB')
  })
})
