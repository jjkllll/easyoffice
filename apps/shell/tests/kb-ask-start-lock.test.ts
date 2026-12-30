// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

const harness = vi.hoisted(() => ({ run: vi.fn(), reset: vi.fn(), cancel: vi.fn(), restore: vi.fn() }))
vi.mock('@easyoffice/agent-core', async () => {
  const actual = await vi.importActual<typeof import('@easyoffice/agent-core')>('@easyoffice/agent-core')
  return {
    ...actual,
    AgentLoop: class MockAgentLoop {
      busy = false
      run(...args: unknown[]) {
        harness.run(...args)
      }
      cancel() {
        harness.cancel()
      }
      reset() {
        harness.reset()
      }
      restore(...args: unknown[]) {
        harness.restore(...args)
      }
    },
  }
})

import { KbAskPanel } from '../src/renderer/src/KbAskPanel'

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
function typeInto(textarea: HTMLTextAreaElement, text: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
  act(() => {
    setter.call(textarea, text)
    textarea.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
beforeAll(() => {
  Element.prototype.scrollTo ??= () => {}
})
afterEach(() => {
  for (const { root, container } of roots.splice(0)) {
    act(() => root.unmount())
    container.remove()
  }
  harness.run.mockReset()
  harness.reset.mockReset()
  harness.cancel.mockReset()
  harness.restore.mockReset()
  vi.restoreAllMocks()
})

describe('Home Ask start lock', () => {
  it('starts one run when a second ask arrives while kbList is still pending', async () => {
    let release!: (value: unknown) => void
    const pending = new Promise((resolve) => {
      release = resolve
    })
    const kbList = vi.fn(() => pending)
    Object.defineProperty(window, 'aiOffice', {
      configurable: true,
      value: {
        kbList,
        kbCliContext: vi.fn(async () => null),
        aiGetSettings: vi.fn(async () => ({})),
        onAiSettingsChanged: vi.fn(() => () => {}),
        aiGskStatus: vi.fn(async () => ({ loggedIn: false })),
        getAiSettings: vi.fn(async () => ({ voice: { enabled: false } })),
        setAiSettings: vi.fn(async () => undefined),
        onAiStream: vi.fn(() => () => {}),
        aiStream: vi.fn(async () => undefined),
        aiStreamCancel: vi.fn(async () => undefined),
        skillsList: vi.fn(async () => []),
        skillText: vi.fn(async () => ''),
        send: vi.fn(),
      },
    })
    Object.defineProperty(window, 'projectApi', { configurable: true, value: undefined })
    const { container } = mount(
      createElement(KbAskPanel, {
        onOpenPath: () => {},
        onGoToRecents: () => {},
        onOpenModelSettings: () => {},
      }),
    )
    await flush()
    // Resolve the mount kbList so the loop is built and the corpus is set.
    release([])
    await flush(6)
    // make a fresh pending for the ask
    const askPending = new Promise((resolve) => {
      release = resolve
    })
    kbList.mockImplementation(() => askPending)
    const textarea = container.querySelector<HTMLTextAreaElement>('textarea')!
    typeInto(textarea, 'question one')
    const sendButton = container.querySelector<HTMLButtonElement>('.ai-send-btn')!
    await act(async () => {
      sendButton.click()
      sendButton.click()
      await Promise.resolve()
    })
    await flush(2)
    await act(async () => {
      release([])
      await Promise.resolve()
      await Promise.resolve()
    })
    await flush(6)
    expect(harness.run).toHaveBeenCalledTimes(1)
  })
})