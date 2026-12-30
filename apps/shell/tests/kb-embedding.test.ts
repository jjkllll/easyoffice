import { describe, expect, it, vi } from 'vitest'
import { EMBEDDING_CATALOG } from '@easyoffice/local-models'
import {
  LocalLlamaEmbeddingProvider,
  OpenAiCompatibleEmbeddingProvider,
  normalizeVector,
} from '../src/main/kb/embedding'
import { embeddingProfileFromSpec, type EmbeddingProfile } from '../src/main/kb/types'

const profile: EmbeddingProfile = {
  provider: 'openai-compatible',
  modelId: 'embed-test',
  revision: 'r1',
  dims: 2,
  maxTokens: 512,
  queryPrefix: 'Q: ',
  docPrefix: 'D: ',
}

describe('normalizeVector', () => {
  it('returns a unit vector and rejects zero/non-finite input', () => {
    const vec = normalizeVector([3, 4])
    expect(vec[0]).toBeCloseTo(0.6)
    expect(vec[1]).toBeCloseTo(0.8)
    expect(() => normalizeVector([0, 0])).toThrow(/zero norm/)
    expect(() => normalizeVector([1, Number.NaN])).toThrow(/non-finite/)
  })
})

describe('embeddingProfileFromSpec', () => {
  it('builds the profile from the verified catalogue entry', () => {
    const spec = EMBEDDING_CATALOG[0]!
    const built = embeddingProfileFromSpec(spec)
    expect(built).toMatchObject({
      provider: 'local-llama',
      modelId: spec.id,
      dims: 1024,
      maxTokens: 32_768,
    })
    expect(built.queryPrefix).toContain('Instruct:')
    expect(built.revision).toMatch(/^[0-9a-f]{64}$/)
  })
})

describe('OpenAiCompatibleEmbeddingProvider', () => {
  it('posts prefixed inputs, reorders by index and normalises the reply', async () => {
    const calls: Array<{ url: string; body: unknown; auth: string | null }> = []
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as { model: string; input: string[] }
      calls.push({
        url: String(input),
        body,
        auth: (init?.headers as Record<string, string>)?.Authorization ?? null,
      })
      return new Response(
        JSON.stringify({
          data:
            body.input.length === 2
              ? [
                  { index: 1, embedding: [0, 4] },
                  { index: 0, embedding: [3, 0] },
                ]
              : [{ index: 0, embedding: [0, 2] }],
        }),
        { status: 200 },
      )
    }) as unknown as typeof fetch
    const provider = new OpenAiCompatibleEmbeddingProvider({
      baseUrl: 'http://127.0.0.1:9999/v1/',
      apiKey: 'secret',
      model: 'embed-test',
      profile,
      fetchImpl,
    })
    const vectors = await provider.embed(['alpha', 'beta'], 'query')
    expect(calls).toHaveLength(1)
    expect(calls[0]!.url).toBe('http://127.0.0.1:9999/v1/embeddings')
    expect(calls[0]!.auth).toBe('Bearer secret')
    expect(calls[0]!.body).toEqual({ model: 'embed-test', input: ['Q: alpha', 'Q: beta'] })
    expect(vectors[0]).toEqual(Float32Array.from([1, 0]))
    expect(vectors[1]).toEqual(Float32Array.from([0, 1]))
    await provider.embed(['doc'], 'doc')
    expect(calls[1]!.body).toEqual({ model: 'embed-test', input: ['D: doc'] })
  })

  it('validates row count, dimension and HTTP failure', async () => {
    const make = (status: number, data: unknown) =>
      new OpenAiCompatibleEmbeddingProvider({
        baseUrl: 'http://local/v1',
        model: 'm',
        profile,
        fetchImpl: (async () =>
          new Response(JSON.stringify({ data }), { status })) as unknown as typeof fetch,
      })
    await expect(make(500, []).embed(['a'], 'doc')).rejects.toThrow(/HTTP 500/)
    await expect(make(200, [{ index: 0, embedding: [1] }]).embed(['a'], 'doc')).rejects.toThrow(/dimension/)
    await expect(make(200, [{ index: 0, embedding: [1, 0] }]).embed(['a', 'b'], 'doc')).rejects.toThrow(/rows/)
  })
})

describe('LocalLlamaEmbeddingProvider', () => {
  it('starts the runtime once and applies the same prefixes/normalisation', async () => {
    const ensureRuntime = vi.fn(async () => undefined)
    const embedRaw = vi.fn(async (texts: readonly string[]) =>
      texts.map(() => Float32Array.from([2, 0])),
    )
    const provider = new LocalLlamaEmbeddingProvider({
      profile: { ...profile, provider: 'local-llama' },
      ensureRuntime,
      embedRaw,
    })
    const first = await provider.embed(['a'], 'query')
    const second = await provider.embed(['b'], 'doc')
    expect(ensureRuntime).toHaveBeenCalledTimes(1)
    expect(embedRaw.mock.calls[0]![0]).toEqual(['Q: a'])
    expect(embedRaw.mock.calls[1]![0]).toEqual(['D: b'])
    expect(first[0]).toEqual(Float32Array.from([1, 0]))
    expect(second[0]).toEqual(Float32Array.from([1, 0]))
  })
})