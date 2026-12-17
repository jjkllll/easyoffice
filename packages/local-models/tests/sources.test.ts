import { describe, expect, it } from 'vitest'
import {
  LLM_CATALOG,
  chooseSource,
  hfFileUrl,
  isValidMirrorBase,
  mirrorFileUrl,
  modelFileUrls,
  modelscopeFileUrl,
} from '../src'

const spec = LLM_CATALOG[1]!
const probe = (ms: number | null, hf: number | null) => ({ modelscope: ms, huggingface: hf })

describe('url builders', () => {
  it('builds a HuggingFace resolve URL', () => {
    expect(hfFileUrl('Qwen/Qwen3-8B-GGUF', 'Qwen3-8B-Q4_K_M.gguf')).toBe(
      'https://huggingface.co/Qwen/Qwen3-8B-GGUF/resolve/main/Qwen3-8B-Q4_K_M.gguf',
    )
  })

  it('builds a ModelScope file URL with the path encoded', () => {
    expect(modelscopeFileUrl('Qwen/Qwen3-8B-GGUF', 'Qwen3-8B-Q4_K_M.gguf')).toContain(
      'FilePath=Qwen3-8B-Q4_K_M.gguf',
    )
    expect(modelscopeFileUrl('a/b', 'dir/file.gguf')).toContain('dir%2Ffile.gguf')
  })

  it('keeps the HF layout under a mirror base and trims trailing slashes', () => {
    expect(mirrorFileUrl('https://mirror.example/', 'Qwen/X', 'a.gguf')).toBe(
      'https://mirror.example/Qwen/X/resolve/main/a.gguf',
    )
  })

  it('validates a custom mirror base URL', () => {
    expect(isValidMirrorBase('https://mirror.example/')).toBe(true)
    expect(isValidMirrorBase('http://127.0.0.1:8080/hf')).toBe(true)
    expect(isValidMirrorBase('')).toBe(false)
    expect(isValidMirrorBase('not-a-url')).toBe(false)
    expect(isValidMirrorBase('ftp://mirror.example')).toBe(false)
    expect(isValidMirrorBase('https://user:pass@mirror.example')).toBe(false)
  })
})

describe('chooseSource', () => {
  const available = { modelscope: true }

  it('honours explicit picks', () => {
    expect(chooseSource('huggingface', probe(1, 1), available)).toBe('huggingface')
    expect(chooseSource('modelscope', probe(null, 1), available)).toBe('modelscope')
    expect(chooseSource('mirror', probe(1, 1), available)).toBe('mirror')
  })

  it('prefers the faster side when both answer', () => {
    expect(chooseSource('auto', probe(120, 900), available)).toBe('modelscope')
    expect(chooseSource('auto', probe(900, 120), available)).toBe('huggingface')
  })

  it('prefers the domestic copy when neither probe answered', () => {
    // both blocked: still try ModelScope first, it is the one that usually works
    expect(chooseSource('auto', probe(null, null), { modelscope: true })).toBe('modelscope')
  })

  it('falls back to whichever side answers', () => {
    expect(chooseSource('auto', probe(null, 800), available)).toBe('huggingface')
    expect(chooseSource('auto', probe(700, null), available)).toBe('modelscope')
  })

  it('never picks ModelScope for a model that has no ModelScope repo', () => {
    expect(chooseSource('auto', probe(10, 900), { modelscope: false })).toBe('huggingface')
    expect(chooseSource('modelscope', probe(10, 900), { modelscope: false })).toBe('huggingface')
  })
})

describe('modelFileUrls', () => {
  it('maps every catalogue file to the chosen source', () => {
    const hf = modelFileUrls(spec, 'huggingface')
    expect(hf[0]?.url).toContain('huggingface.co')
    const ms = modelFileUrls(spec, 'modelscope')
    expect(ms[0]?.url).toContain('modelscope.cn')
    const mirror = modelFileUrls(spec, 'mirror', 'https://m.example')
    expect(mirror[0]?.url.startsWith('https://m.example/')).toBe(true)
  })

  it('returns nothing when the source has no repository for the model', () => {
    const noMirror = { ...spec, sources: { huggingface: spec.sources.huggingface } }
    expect(modelFileUrls(noMirror, 'modelscope')).toEqual([])
  })
})
