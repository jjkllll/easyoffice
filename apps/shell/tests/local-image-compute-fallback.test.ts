import { describe, expect, it } from 'vitest'
import { isImageComputeFailure } from '../src/main/local-image/compute-failure'

describe('local image compute failure detection', () => {
  it('recognises the sd-server diffusion compute failure from the HTTP 500 body', () => {
    expect(
      isImageComputeFailure(
        '本地生图失败（HTTP 500）: {"error":"line 59, column 14: diffusion compute failed"}',
      ),
    ).toBe(true)
    expect(isImageComputeFailure('Vulkan compute buffer allocation failed')).toBe(true)
    expect(isImageComputeFailure('out of memory')).toBe(true)
  })

  it('does not retry model/prompt/validation errors on CPU', () => {
    expect(isImageComputeFailure('请输入图片描述（提示词）')).toBe(false)
    expect(isImageComputeFailure('模型尚未下载完成')).toBe(false)
    expect(isImageComputeFailure('本地生图失败（HTTP 400）: invalid prompt')).toBe(false)
  })
})
