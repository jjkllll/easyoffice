import { describe, expect, it } from 'vitest'
import {
  MODEL_HOSTS,
  MODEL_MIN_BYTES,
  formatModelSize,
  isUsableModel,
  modelUrl,
  pickModelHost,
} from '../src/shared/ai-model'

describe('the AI model download', () => {
  it('asks the domestic mirror first and HuggingFace only as a fallback', () => {
    expect(pickModelHost({ mirror: true, huggingface: true }).id).toBe('mirror')
    expect(pickModelHost({ mirror: true, huggingface: false }).id).toBe('mirror')
    expect(pickModelHost({ mirror: false, huggingface: true }).id).toBe('huggingface')
    // nothing answers: still hand back a host, so the error names a real URL
    expect(pickModelHost({ mirror: false, huggingface: false }).id).toBe('huggingface')
  })

  it('builds the same repository path on both hosts', () => {
    for (const host of MODEL_HOSTS) {
      const expected = host.root + '/onnx-community/BiRefNet_lite-ONNX/resolve/main/onnx/model.onnx'
      expect(modelUrl(host)).toBe(expected)
    }
  })

  it('rejects an error page or a half download', () => {
    expect(isUsableModel(new Uint8Array(1024))).toBe(false)
    const tiny = new Uint8Array(MODEL_MIN_BYTES + 10)
    tiny[0] = 0x08 // a protobuf field, like the real file
    expect(isUsableModel(tiny)).toBe(true)
    const html = new TextEncoder().encode('<html>404</html>')
    const padded = new Uint8Array(MODEL_MIN_BYTES + 10)
    padded.set(html.subarray(0, 10))
    expect(isUsableModel(padded)).toBe(false)
  })

  it('prints sizes the way the panel shows them', () => {
    expect(formatModelSize(0)).toBe('0.0 MB')
    expect(formatModelSize(213 * 1024 * 1024)).toBe('213 MB')
  })
})
