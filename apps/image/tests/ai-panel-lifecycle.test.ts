// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

import { ImageAiPanel } from '../src/renderer/src/AiPanel'

const roots: Array<{ root: ReturnType<typeof createRoot>; container: HTMLElement }> = []
function mount(element: React.ReactElement) {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  act(() => root.render(element))
  roots.push({ root, container })
  return { root }
}
const flush = async (n = 4) => {
  for (let i = 0; i < n; i++) {
    await act(async () => {
      await Promise.resolve()
    })
  }
}

beforeAll(() => {
  Element.prototype.scrollTo ??= () => {}
})

afterEach(() => {
  for (const { root, container } of roots.splice(0)) {
    act(() => root.unmount())
    container.remove()
  }
  vi.restoreAllMocks()
})

function host() {
  const empty = async () => ''
  return {
    describeDocument: () => '',
    adjust: empty, autoEnhance: empty, filter: empty, crop: empty, rotate: empty, flip: empty,
    resize: empty, canvas: empty, cutout: empty, exportImage: empty, runCommand: empty,
    commandIds: () => [], undo: empty, redo: empty, reset: empty, info: async () => ({}),
    newCanvas: empty, layers: () => [], layerCommand: empty, layerState: empty,
    generate: empty, decisionEnabled: () => true,
  }
}

describe('Image AI panel start lock', () => {
  it('starts one run when a second preset arrives while settings are pending', async () => {
    let release!: (value: unknown) => void
    const pending = new Promise((resolve) => {
      release = resolve
    })
    const aiStream = vi.fn(async () => {})
    Object.defineProperty(window, 'imageApi', {
      configurable: true,
      value: {
        getAiSettings: vi.fn(() => pending),
        setAiSettings: vi.fn(async () => undefined),
        onAiSettingsChanged: vi.fn(() => () => {}),
        gskStatus: vi.fn(async () => ({ loggedIn: false })),
        openAiModelSettings: vi.fn(async () => undefined),
        aiStream,
        aiStreamCancel: vi.fn(async () => undefined),
        onAiStream: vi.fn(() => () => {}),
        skillsList: vi.fn(async () => []),
        skillText: vi.fn(async () => ''),
      },
    })
    Object.defineProperty(window, 'projectApi', { configurable: true, value: undefined })
    const props = { host: host() as never, onClose: () => {} }
    const { root } = mount(createElement(ImageAiPanel, { ...props, preset: null }))
    await flush()
    await act(async () => {
      root.render(createElement(ImageAiPanel, { ...props, preset: 'first' }))
    })
    await flush(2)
    await act(async () => {
      root.render(createElement(ImageAiPanel, { ...props, preset: 'second' }))
    })
    await flush(2)
    await act(async () => {
      release({})
      await Promise.resolve()
      await Promise.resolve()
    })
    await flush()
    expect(aiStream).toHaveBeenCalledTimes(1)
  })

  it('releases the start lock when settings are unavailable', async () => {
    const aiStream = vi.fn(async () => {})
    let available = false
    const getAiSettings = vi.fn(async () =>
      available
        ? ({ provider: 'anthropic', providers: { anthropic: { apiKey: 'test', model: 'test-model' } } } as never)
        : undefined,
    )
    Object.defineProperty(window, 'imageApi', {
      configurable: true,
      value: {
        getAiSettings,
        setAiSettings: vi.fn(async () => undefined),
        onAiSettingsChanged: vi.fn(() => () => {}),
        gskStatus: vi.fn(async () => ({ loggedIn: false })),
        openAiModelSettings: vi.fn(async () => undefined),
        aiStream,
        aiStreamCancel: vi.fn(async () => undefined),
        onAiStream: vi.fn(() => () => {}),
        skillsList: vi.fn(async () => []),
        skillText: vi.fn(async () => ''),
      },
    })
    Object.defineProperty(window, 'projectApi', { configurable: true, value: undefined })
    const props = { host: host() as never, onClose: () => {} }
    const { root } = mount(createElement(ImageAiPanel, { ...props, preset: null }))
    await flush()
    await act(async () => {
      root.render(createElement(ImageAiPanel, { ...props, preset: 'missing settings' }))
    })
    await flush(4)
    available = true
    await act(async () => {
      root.render(createElement(ImageAiPanel, { ...props, preset: 'retry' }))
    })
    await flush(4)
    expect(getAiSettings).toHaveBeenCalled()
    expect(aiStream).toHaveBeenCalledTimes(1)
  })
})
