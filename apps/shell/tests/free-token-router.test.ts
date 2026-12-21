import { describe, expect, it, vi } from 'vitest'
import type { FreeTokenCatalog, FreeTokenProvider } from '../src/shared/free-tokens-api'
import {
  buildChatCandidates,
  callFirstUsableUpstream,
  FreePoolError,
  providerModelOrder,
} from '../src/main/free-token-router'

function provider(id: string, extra: Partial<FreeTokenProvider> = {}): FreeTokenProvider {
  return {
    id,
    name: `Provider ${id}`,
    region: 'cn',
    directInCn: true,
    claimMode: 'manual-key',
    protocol: 'openai-compatible',
    baseUrl: `https://${id}.example.test/v1`,
    models: [`${id}-model-a`, `${id}-model-b`],
    defaultModel: `${id}-model-b`,
    freeTier: 'free',
    steps: [],
    enabled: true,
    sortOrder: 10,
    ...extra,
  }
}

function catalog(providers: FreeTokenProvider[]): FreeTokenCatalog {
  return {
    updatedAt: '2026-12-20T00:00:00.000Z',
    version: 1,
    title: '免费 Token',
    intro: '',
    announcement: '',
    providers,
  }
}

describe('free-token router candidates', () => {
  it('uses the default model first and follows sortOrder', () => {
    expect(providerModelOrder(provider('p'))).toEqual(['p-model-b', 'p-model-a'])
    const c = catalog([provider('late', { sortOrder: 20 }), provider('early', { sortOrder: 10 })])
    const candidates = buildChatCandidates(c, { early: 'key-e', late: 'key-l' }, 'auto')
    expect(candidates.map((x) => `${x.providerId}:${x.model}`)).toEqual([
      'early:early-model-b',
      'early:early-model-a',
      'late:late-model-b',
      'late:late-model-a',
    ])
  })

  it('only uses enabled OpenAI-compatible providers that have an imported HTTPS key', () => {
    const c = catalog([
      provider('no-key'),
      provider('disabled', { enabled: false }),
      provider('anthropic', { protocol: 'anthropic' }),
      provider('http', { baseUrl: 'http://insecure.example.test/v1' }),
      provider('anthropic-openai', { protocol: 'openai-compatible' }),
    ])
    const keys = {
      'no-key': '',
      disabled: 'k',
      anthropic: 'k',
      http: 'k',
      'anthropic-openai': 'k',
    }
    const candidates = buildChatCandidates(c, keys, 'auto')
    expect(candidates.every((x) => x.providerId === 'anthropic-openai')).toBe(true)
    expect(candidates.length).toBe(2)
  })

  it('narrows to providers offering an explicitly requested free model, else falls back to auto', () => {
    const c = catalog([
      provider('a', { models: ['shared', 'a-only'], defaultModel: 'shared' }),
      provider('b', { models: ['shared'], defaultModel: 'shared' }),
    ])
    const keys = { a: 'ka', b: 'kb' }
    expect(buildChatCandidates(c, keys, 'shared').map((x) => x.providerId)).toEqual(['a', 'b'])
    expect(buildChatCandidates(c, keys, 'a-only').map((x) => x.providerId)).toEqual(['a'])
    // a model not in the catalog is treated as auto rather than failing hard
    expect(buildChatCandidates(c, keys, 'paid-model').length).toBe(3)
  })
})

describe('callFirstUsableUpstream', () => {
  const candidates = [
    {
      providerId: 'a',
      providerName: 'A',
      model: 'a-m',
      baseUrl: 'https://a.example.test/v1',
      apiKey: 'ka',
    },
    {
      providerId: 'b',
      providerName: 'B',
      model: 'b-m',
      baseUrl: 'https://b.example.test/v1',
      apiKey: 'kb',
    },
  ]

  it('fails over after HTTP errors and uses the next candidate', async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: { message: 'rate limited' } }), { status: 429 }),
      )
      .mockResolvedValueOnce(new Response('{}', { status: 200 }))
    const onFailure = vi.fn()
    const onSuccess = vi.fn()
    const result = await callFirstUsableUpstream({
      candidates,
      body: { model: 'auto', messages: [] },
      fetchImpl: fetchImpl as never,
      onFailure,
      onSuccess,
    })
    expect(result.candidate.providerId).toBe('b')
    expect(fetchImpl).toHaveBeenCalledTimes(2)
    const firstBody = JSON.parse(
      (fetchImpl.mock.calls[0] as unknown as [string, RequestInit])[1].body as string,
    )
    expect(firstBody.model).toBe('a-m')
    expect(onFailure).toHaveBeenCalledWith(candidates[0], 429, 'rate limited')
    expect(onSuccess).toHaveBeenCalledWith(candidates[1])
  })

  it('tries non-cooling providers first but still uses cooling ones if all else fails', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(new Response('{}', { status: 200 }))
    const result = await callFirstUsableUpstream({
      candidates,
      body: { model: 'auto' },
      fetchImpl: fetchImpl as never,
      isCooling: (candidate) => candidate.providerId === 'a',
    })
    expect(result.candidate.providerId).toBe('b')
    expect((fetchImpl.mock.calls[0] as unknown as [string])[0]).toBe(
      'https://b.example.test/v1/chat/completions',
    )

    const fetchImplAllCooling = vi.fn().mockResolvedValue(new Response('{}', { status: 200 }))
    const result2 = await callFirstUsableUpstream({
      candidates,
      body: { model: 'auto' },
      fetchImpl: fetchImplAllCooling as never,
      isCooling: () => true,
    })
    expect(result2.candidate.providerId).toBe('a')
  })

  it('reports every attempt when all sources fail', async () => {
    const fetchImpl = vi
      .fn()
      .mockRejectedValueOnce(new Error('network down'))
      .mockResolvedValueOnce(new Response('upstream exploded', { status: 500 }))
    await expect(
      callFirstUsableUpstream({
        candidates,
        body: { model: 'auto' },
        fetchImpl: fetchImpl as never,
      }),
    ).rejects.toMatchObject({
      name: 'FreePoolError',
      status: 500,
      attempts: [
        expect.objectContaining({ providerId: 'a', status: null }),
        expect.objectContaining({ providerId: 'b', status: 500 }),
      ],
    })
    await expect(
      callFirstUsableUpstream({ candidates: [], body: {}, fetchImpl: vi.fn() as never }),
    ).rejects.toBeInstanceOf(FreePoolError)
  })
})
