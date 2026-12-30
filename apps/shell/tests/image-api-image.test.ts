import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const hoisted = vi.hoisted(() => ({
  settings: null as unknown,
  snapshot: { online: true, imageModels: [] as { id: string; displayName: string }[] },
}))

vi.mock('../src/main/local-models/endpoint', () => ({
  readSettings: () => hoisted.settings,
}))

vi.mock('../src/main/server-ai-models', () => ({
  getCachedServerAiModels: () => hoisted.snapshot,
}))

vi.mock('../src/main/service-heartbeat', () => ({
  currentServiceAuthToken: () => 'session-token',
}))

vi.mock('../src/main/update-policy', () => ({
  updateServiceBaseUrl: () => 'https://api.easyoffice.top',
}))

const loadMediaReference = vi.fn(async () => ({
  bytes: new Uint8Array([1, 2, 3]),
  mime: 'image/png',
  name: 'ref.png',
}))

vi.mock('@easyoffice/ai-search', () => ({ loadMediaReference }))

function mediaSettings(imageProvider: string, serverModel = 'official-b'): Record<string, unknown> {
  return {
    media: {
      imageProvider,
      analysisProvider: 'openai',
      videoAnalysisProvider: 'openai',
      providers: {
        openai: { apiKey: 'sk-1', imageModel: 'gpt-image-2', analysisModel: '' },
        custom: {
          apiKey: '',
          baseUrl: 'https://custom.example/v1',
          imageModel: 'my-img',
          analysisModel: '',
        },
        server: {
          apiKey: 'token',
          baseUrl: 'https://api.example',
          imageModel: serverModel,
          analysisModel: '',
        },
      },
    },
  }
}

describe('API image dialog backend', () => {
  beforeEach(() => {
    hoisted.settings = mediaSettings('openai')
    hoisted.snapshot = {
      online: true,
      imageModels: [
        { id: 'official-a', displayName: '官方 A' },
        { id: 'official-b', displayName: '官方 B' },
      ],
    }
    loadMediaReference.mockClear()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('lists configured BYOK models and logged-in official server models', async () => {
    const { apiImageModelOptions } = await import('../src/main/local-image/api-image')
    expect(apiImageModelOptions().map((m) => m.id)).toEqual([
      'byok:openai',
      'byok:custom',
      'server:official-b',
      'server:official-a',
    ])
    hoisted.settings = mediaSettings('server')
    expect(apiImageModelOptions().map((m) => m.id)).toEqual([
      'server:official-b',
      'server:official-a',
      'byok:openai',
      'byok:custom',
    ])
  })

  it('uploads official reference images to the file bed and sends their URLs', async () => {
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input)
      if (url === 'https://api.easyoffice.top/api/file-bed/upload') {
        return new Response(
          JSON.stringify({ ok: true, item: { url: 'https://static.example/ref1.png' } }),
          { status: 201, headers: { 'content-type': 'application/json' } },
        )
      }
      if (url === 'https://api.example/api/ai/images/generate') {
        return new Response(
          JSON.stringify({
            images: [{ b64: Buffer.from([1, 2, 3]).toString('base64'), mime: 'image/png' }],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        )
      }
      throw new Error('unexpected url: ' + url)
    })
    vi.stubGlobal('fetch', fetchMock)
    const { generateApiImage } = await import('../src/main/local-image/api-image')
    const result = await generateApiImage({
      prompt: 'a cat',
      modelId: 'server:official-b',
      aspectRatio: '16:9',
      resolution: 1024,
      referenceImages: ['data:image/png;base64,AAAA'],
    })
    expect(result.dataUrl).toBe('data:image/png;base64,AQID')
    expect(loadMediaReference).not.toHaveBeenCalled()
    expect(fetchMock).toHaveBeenCalledTimes(2)
    const [uploadUrl, uploadInit] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(uploadUrl).toBe('https://api.easyoffice.top/api/file-bed/upload')
    expect((uploadInit.headers as Record<string, string>).Authorization).toBe(
      'Bearer session-token',
    )
    const [url, init] = fetchMock.mock.calls[1] as unknown as [string, RequestInit]
    expect(url).toBe('https://api.example/api/ai/images/generate')
    expect(JSON.parse(init.body as string)).toMatchObject({
      model: 'official-b',
      prompt: 'a cat',
      count: 1,
      aspectRatio: '16:9',
      size: '1024x576',
      referenceUrls: ['https://static.example/ref1.png'],
    })
  })

  it('polls the backend job endpoint until an async result arrives', async () => {
    let polls = 0
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input)
      if (url === 'https://api.example/api/ai/images/generate') {
        return new Response(JSON.stringify({ ok: true, jobId: 'call_1', status: 'pending' }), {
          status: 202,
          headers: { 'content-type': 'application/json' },
        })
      }
      if (url === 'https://api.example/api/ai/images/jobs/call_1') {
        polls += 1
        return new Response(
          JSON.stringify(
            polls === 1
              ? { ok: true, status: 'pending', jobId: 'call_1' }
              : {
                  ok: true,
                  status: 'done',
                  jobId: 'call_1',
                  images: [{ b64: Buffer.from([1, 2, 3]).toString('base64'), mime: 'image/png' }],
                },
          ),
          { status: 200, headers: { 'content-type': 'application/json' } },
        )
      }
      throw new Error('unexpected url: ' + url)
    })
    vi.stubGlobal('fetch', fetchMock)
    const { generateApiImage } = await import('../src/main/local-image/api-image')
    const result = await generateApiImage({
      prompt: 'a fox',
      modelId: 'server:official-b',
      aspectRatio: '1:1',
      resolution: 1024,
    })
    expect(result.dataUrl).toBe('data:image/png;base64,AQID')
    expect(polls).toBe(2)
  }, 10_000)

  it('uses a configured custom API provider and its explicit output size', async () => {
    hoisted.settings = mediaSettings('custom')
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({ data: [{ b64_json: Buffer.from([1, 2, 3]).toString('base64') }] }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
    )
    vi.stubGlobal('fetch', fetchMock)
    const { generateApiImage } = await import('../src/main/local-image/api-image')
    await generateApiImage({
      prompt: 'a dog',
      modelId: 'byok:custom',
      aspectRatio: '4:3',
      resolution: 2048,
      referenceImage: 'data:image/png;base64,AAAA',
    })
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('https://custom.example/v1/images/edits')
    expect((init.body as FormData).get('size')).toBe('2048x1536')
    expect((init.body as FormData).get('image')).toBeInstanceOf(Blob)
  })
})
