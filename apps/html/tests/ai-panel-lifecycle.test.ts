// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

import { AiPanel } from '../src/renderer/ai/AiPanel'

const roots: Array<{ root: ReturnType<typeof createRoot>; container: HTMLElement }> = []
function mount(element: React.ReactElement) {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  act(() => root.render(element))
  roots.push({ root, container })
  return { root, container }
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

function access() {
  return {
    getText: () => '',
    getVersion: () => 0,
    getMap: () => ({ elements: [], bySid: new Map() }),
    getLastManualVersion: () => 0,
    getFilePath: () => '',
    getSelectedSid: () => null,
    applyOps: () => ({ ok: true }),
    replaceAll: () => {},
    askClarification: async () => ({ answers: '' }),
    confirmBrief: async () => ({}),
    writePage: async () => ({ ok: false }),
    planBrief: async () => ({ ok: false }),
    getInstruction: () => '',
    resolveAttachmentSrc: async () => ({ ok: false }),
    listAttachmentNames: () => [],
  }
}

function deps() {
  return {
    access: access() as never,
    getSnapshot: () => '' as never,
    restoreSnapshot: () => {},
    onPrompt: () => {},
    onRunDone: () => {},
    clearHighlights: () => {},
    insertTextAt: () => false,
    navigateTo: () => {},
    onBriefConfirmed: () => {},
    previewDraft: () => {},
  }
}

function props(over: Record<string, unknown> = {}) {
  return {
    deps: deps(),
    filePath: null,
    editQueue: [],
    onQueueEditInstruction: () => {},
    onQueueRemove: () => {},
    onQueueClear: () => {},
    onQueueFocus: () => {},
    onQueueConsume: () => {},
    onCollapse: () => {},
    ...over,
  }
}

describe('HTML AI panel start lock', () => {
  it('starts one run when a second preset arrives while settings are pending', async () => {
    let release!: (value: unknown) => void
    const pending = new Promise((resolve) => {
      release = resolve
    })
    const aiStream = vi.fn(async () => {})
    Object.defineProperty(window, 'htmlApi', {
      configurable: true,
      value: {
        getAiSettings: vi.fn(() => pending),
        setAiSettings: vi.fn(async () => undefined),
        onAiSettingsChanged: vi.fn(() => () => {}),
        aiGskStatus: vi.fn(async () => ({ loggedIn: false })),
        openAiModelSettings: vi.fn(async () => undefined),
        aiStream,
        aiStreamCancel: vi.fn(async () => undefined),
        onAiStream: vi.fn(() => () => {}),
        skillsList: vi.fn(async () => []),
        skillText: vi.fn(async () => ''),
      },
    })
    Object.defineProperty(window, 'projectApi', { configurable: true, value: undefined })
    const { root } = mount(createElement(AiPanel, props()))
    await flush()
    await act(async () => {
      root.render(createElement(AiPanel, props({ preset: { text: 'first', nonce: 1 } })))
    })
    await flush(2)
    await act(async () => {
      root.render(createElement(AiPanel, props({ preset: { text: 'second', nonce: 2 } })))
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
})
