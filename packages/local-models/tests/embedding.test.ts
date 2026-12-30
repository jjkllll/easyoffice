import { describe, expect, it } from 'vitest'
import { EMBEDDING_CATALOG } from '../src'

describe('embedding catalogue', () => {
  it('ships one verified multilingual embedding model for the knowledge base', () => {
    expect(EMBEDDING_CATALOG.length).toBeGreaterThan(0)
    const spec = EMBEDDING_CATALOG[0]!
    expect(spec.role).toBe('embedding')
    expect(spec.api).toBe('embeddings')
    expect(spec.embedding?.dims).toBe(1024)
    expect(spec.embedding?.pooling).toBe('last')
    expect(spec.contextTokens).toBeGreaterThanOrEqual(8_192)
    expect(spec.license).toBe('Apache-2.0')
    expect(spec.sources.modelscope?.repo).toBe('Qwen/Qwen3-Embedding-0.6B-GGUF')
    expect(spec.sources.huggingface?.repo).toBe('Qwen/Qwen3-Embedding-0.6B-GGUF')
    const file = spec.sources.modelscope?.files[0]!
    // a model entry without its publisher digest cannot be installed (size-only
    // installs are allowed by the downloader but are not acceptable here)
    expect(spec.digests?.[file]).toMatch(/^[0-9a-f]{64}$/)
  })

  it('keeps the retrieval instruction on the query side only', () => {
    const spec = EMBEDDING_CATALOG[0]!
    expect(spec.embedding?.queryPrefix).toContain('Instruct:')
    expect(spec.embedding?.docPrefix).toBeUndefined()
  })
})