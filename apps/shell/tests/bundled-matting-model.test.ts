import { describe, expect, it } from 'vitest'
import { pickMattingModel } from '../src/main/local-models/matting-model'

describe('bundled matting model selection', () => {
  it('uses the packaged u2netp weight when the user has no copy', () => {
    const chosen = pickMattingModel(
      'C:/user/models/u2netp.onnx',
      'C:/install/resources/models/matting/u2netp.onnx',
      3 * 1024 * 1024,
      (path) => (path.includes('resources') ? 4_574_861 : 0),
    )
    expect(chosen).toEqual({
      path: 'C:/install/resources/models/matting/u2netp.onnx',
      bytes: 4_574_861,
      bundled: true,
    })
  })

  it('prefers a complete user-downloaded copy and falls back when it is short', () => {
    const min = 3 * 1024 * 1024
    const user = 'C:/user/models/u2netp.onnx'
    const bundled = 'C:/install/resources/models/matting/u2netp.onnx'
    expect(
      pickMattingModel(user, bundled, min, (path) => (path === user ? 4_574_861 : 4_574_861)),
    ).toEqual({ path: user, bytes: 4_574_861, bundled: false })
    expect(
      pickMattingModel(user, bundled, min, (path) => (path === user ? 10 : 4_574_861)),
    ).toEqual({ path: bundled, bytes: 4_574_861, bundled: true })
  })
})
