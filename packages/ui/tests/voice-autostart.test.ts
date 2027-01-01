/** @vitest-environment jsdom */
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AiComposer, type AiComposerVoice } from '../src/AiComposer'

class FakeAudioContext {
  sampleRate = 16000
  destination = {}
  createMediaStreamSource() {
    return { connect() {}, disconnect() {} }
  }
  createScriptProcessor() {
    const processor = {
      connect() {},
      disconnect() {},
      onaudioprocess: null as
        | ((event: { inputBuffer: { getChannelData: (channel: number) => Float32Array } }) => void)
        | null,
    }
    lastProcessor = processor
    return processor
  }
  close() {
    return Promise.resolve()
  }
}

let lastProcessor: {
  onaudioprocess: ((event: {
    inputBuffer: { getChannelData: (channel: number) => Float32Array }
  }) => void) | null
} | null = null

const tick = () => new Promise((resolve) => setTimeout(resolve, 0))

describe('AiComposer voice auto-start', () => {
  let host: HTMLDivElement
  let root: ReturnType<typeof createRoot>
  let trackStops = 0
  let loopbackStops = 0
  let getUserMedia: ReturnType<typeof vi.fn>
  let getDisplayMedia: ReturnType<typeof vi.fn>

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal('AudioContext', FakeAudioContext)
    trackStops = 0
    loopbackStops = 0
    lastProcessor = null
    getUserMedia = vi.fn(async () => ({
      getTracks: () => [{ stop: () => { trackStops++ } }],
    }))
    getDisplayMedia = vi.fn(async () => ({
      getVideoTracks: () => [{ stop: () => { loopbackStops++ } }],
      getAudioTracks: () => [{ stop: () => { loopbackStops++ } }],
      getTracks: () => [{ stop: () => { loopbackStops++ } }],
    }))
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia, getDisplayMedia } })
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  })

  afterEach(() => {
    act(() => root.unmount())
    host.remove()
    vi.restoreAllMocks()
  })

  function renderComposer(overrides: Record<string, unknown> = {}, busy = false) {
    const stream = {
      start: vi.fn(async () => ({ ok: true as const, sessionId: 's1' })),
      push: vi.fn(async () => ({ ok: true as const, text: '', endpoint: null })),
      stop: vi.fn(async () => ({ ok: true as const, text: '' })),
      cancel: vi.fn(),
    }
    const voice: AiComposerVoice = {
      labels: {} as never,
      transcribe: vi.fn(async () => ({ ok: true as const, text: '' })),
      onText: vi.fn(),
      stream,
      autoStart: true,
      continuous: false,
      ...overrides,
    }
    act(() =>
      root.render(
        createElement(AiComposer, {
          value: '',
          busy,
          placeholder: '',
          hintIdle: '',
          hintBusy: '',
          sendLabel: 'send',
          stopLabel: 'stop',
          onChange: () => {},
          onSend: () => {},
          onStop: () => {},
          voice,
        }),
      ),
    )
    return {
      voice,
      stream,
      textarea: host.querySelector('textarea') as HTMLTextAreaElement,
      mic: host.querySelector('.ai-voice-btn') as HTMLButtonElement,
    }
  }

  async function speakEndpoint(
    stream: {
      push: ReturnType<typeof vi.fn>
    },
    endpoint: string,
  ) {
    stream.push.mockImplementation(async () => ({ ok: true as const, text: '', endpoint }))
    await act(async () => {
      lastProcessor?.onaudioprocess?.({
        inputBuffer: { getChannelData: () => new Float32Array(4000) },
      })
      await tick()
      await tick()
      await tick()
    })
  }

  /** What a real click does first: pointerdown establishes the caret, then focus lands */
  function userFocus(el: HTMLElement) {
    el.dispatchEvent(new window.MouseEvent('pointerdown', { bubbles: true }))
    el.focus()
  }

  it('does not auto-start again after the user stopped the microphone', async () => {
    const { stream, textarea, mic } = renderComposer()
    await act(async () => {
      textarea.focus()
      await tick()
      await tick()
    })
    expect(stream.start).toHaveBeenCalledTimes(1)
    expect(getUserMedia).toHaveBeenCalledTimes(1)
    expect(getUserMedia).toHaveBeenCalledWith({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: false,
        channelCount: 1,
      },
    })
    expect(mic.getAttribute('aria-pressed')).toBe('true')

    await act(async () => {
      mic.click()
      await tick()
      await tick()
    })
    expect(stream.stop).toHaveBeenCalledTimes(1)
    expect(trackStops).toBe(1)

    // clicking elsewhere blurs the textarea; returning to it used to re-trigger auto-start
    act(() => textarea.blur())
    await act(async () => {
      textarea.focus()
      await tick()
      await tick()
    })
    expect(stream.start).toHaveBeenCalledTimes(1)
    expect(getUserMedia).toHaveBeenCalledTimes(1)

    // an explicit microphone click is still allowed to start a fresh take
    await act(async () => {
      mic.click()
      await tick()
      await tick()
    })
    expect(stream.start).toHaveBeenCalledTimes(2)
    expect(getUserMedia).toHaveBeenCalledTimes(2)
  })

  it('re-enabling autoStart after it was turned off permits focus to start again', async () => {
    const first = renderComposer()
    await act(async () => {
      first.textarea.focus()
      await tick()
      await tick()
    })
    await act(async () => {
      first.mic.click()
      await tick()
      await tick()
    })
    act(() => first.textarea.blur())

    const stream = {
      start: vi.fn(async () => ({ ok: true as const, sessionId: 's2' })),
      push: vi.fn(async () => ({ ok: true as const, text: '', endpoint: null })),
      stop: vi.fn(async () => ({ ok: true as const, text: '' })),
      cancel: vi.fn(),
    }
    const voice: AiComposerVoice = {
      labels: {} as never,
      transcribe: vi.fn(async () => ({ ok: true as const, text: '' })),
      onText: vi.fn(),
      stream,
      autoStart: false,
      continuous: false,
    }
    act(() =>
      root.render(
        createElement(AiComposer, {
          value: '',
          busy: false,
          placeholder: '',
          hintIdle: '',
          hintBusy: '',
          sendLabel: 'send',
          stopLabel: 'stop',
          onChange: () => {},
          onSend: () => {},
          onStop: () => {},
          voice,
        }),
      ),
    )
    act(() => root.render(
      createElement(AiComposer, {
        value: '',
        busy: false,
        placeholder: '',
        hintIdle: '',
        hintBusy: '',
        sendLabel: 'send',
        stopLabel: 'stop',
        onChange: () => {},
        onSend: () => {},
        onStop: () => {},
        voice: { ...voice, autoStart: true },
      }),
    ))
    const ta = host.querySelector('textarea') as HTMLTextAreaElement
    await act(async () => {
      ta.focus()
      await tick()
      await tick()
    })
    expect(stream.start).toHaveBeenCalledTimes(1)
  })

  it('releases the microphone and cancels the recognizer session when voice is turned off', async () => {
    const { stream, textarea } = renderComposer()
    await act(async () => {
      textarea.focus()
      await tick()
      await tick()
    })
    expect(stream.start).toHaveBeenCalledTimes(1)
    expect(getUserMedia).toHaveBeenCalledTimes(1)

    act(() =>
      root.render(
        createElement(AiComposer, {
          value: '',
          busy: false,
          placeholder: '',
          hintIdle: '',
          hintBusy: '',
          sendLabel: 'send',
          stopLabel: 'stop',
          onChange: () => {},
          onSend: () => {},
          onStop: () => {},
        }),
      ),
    )
    await act(async () => {
      await tick()
    })
    expect(stream.cancel).toHaveBeenCalledWith('s1')
    expect(trackStops).toBe(1)
    expect(host.querySelector('.ai-voice-btn')).toBeNull()
  })

  it('uses a system loopback reference when enabled and releases it on stop', async () => {
    const { textarea, mic } = renderComposer({ loopbackSuppression: true })
    await act(async () => {
      textarea.focus()
      await tick()
      await tick()
      await tick()
    })
    expect(getDisplayMedia).toHaveBeenCalledTimes(1)
    expect(loopbackStops).toBeGreaterThan(0)
    await act(async () => {
      mic.click()
      await tick()
      await tick()
    })
    expect(loopbackStops).toBeGreaterThanOrEqual(2)
    expect(trackStops).toBe(1)
  })

  it('ignores a transcript that arrives from the engine after the user stopped the mic', async () => {
    const { stream, voice, textarea, mic } = renderComposer()
    await act(async () => {
      textarea.focus()
      await tick()
      await tick()
    })
    let resolvePush!: (value: unknown) => void
    stream.push.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolvePush = resolve
        }) as never,
    )
    await act(async () => {
      lastProcessor?.onaudioprocess?.({
        inputBuffer: { getChannelData: () => new Float32Array(4000) },
      })
      await tick()
    })
    expect(stream.push).toHaveBeenCalledTimes(1)

    act(() => mic.click())
    await act(async () => {
      resolvePush({ ok: true, text: '', endpoint: 'late transcript' })
      await tick()
      await tick()
    })
    expect(voice.onText).not.toHaveBeenCalled()
    expect(stream.stop).toHaveBeenCalledWith('s1')
  })

  it('types into the composer when its caret is active, auto-sending only while idle', async () => {
    const sendAfterText = vi.fn()
    const { voice, stream, textarea, mic } = renderComposer({ autoStart: false, sendAfterText })
    await act(async () => {
      userFocus(textarea)
      await tick()
    })
    await act(async () => {
      // a real click moves DOM focus to the microphone button; the caret stays the textarea
      mic.focus()
      mic.click()
      await tick()
      await tick()
      await tick()
    })
    await speakEndpoint(stream, 'hello')
    expect(voice.onText).toHaveBeenCalledWith('hello')
    expect(sendAfterText).toHaveBeenCalledWith('hello')
  })

  it('leaves speech in the composer draft instead of auto-sending while a run is busy', async () => {
    const sendAfterText = vi.fn()
    const { voice, stream, textarea, mic } = renderComposer(
      { autoStart: false, sendAfterText },
      true,
    )
    await act(async () => {
      userFocus(textarea)
      await tick()
    })
    await act(async () => {
      mic.focus()
      mic.click()
      await tick()
      await tick()
      await tick()
    })
    await speakEndpoint(stream, 'queued by hand')
    expect(voice.onText).toHaveBeenCalledWith('queued by hand')
    expect(sendAfterText).not.toHaveBeenCalled()
  })

  it('inserts at the document caret even when the microphone button took DOM focus', async () => {
    const doc = document.createElement('div')
    doc.setAttribute('contenteditable', 'true')
    doc.tabIndex = 0
    document.body.append(doc)
    const onDocumentText = vi.fn(() => true)
    const onCommand = vi.fn()
    const { voice, stream, mic } = renderComposer({
      autoStart: false,
      onDocumentText,
      onCommand,
    })
    try {
      await act(async () => {
        userFocus(doc)
        await tick()
      })
      await act(async () => {
        mic.focus()
        mic.click()
        await tick()
        await tick()
        await tick()
      })
      await speakEndpoint(stream, 'into the document')
      expect(onDocumentText).toHaveBeenCalledWith('into the document', doc)
      expect(voice.onText).not.toHaveBeenCalled()
      expect(onCommand).not.toHaveBeenCalled()
    } finally {
      doc.remove()
    }
  })

  it('turns speech into a command when no caret or composer focus was confirmed', async () => {
    const onDocumentText = vi.fn(() => true)
    const onCommand = vi.fn()
    const { voice, stream, mic } = renderComposer({
      autoStart: false,
      onDocumentText,
      onCommand,
    })
    await act(async () => {
      mic.click()
      await tick()
      await tick()
      await tick()
    })
    await speakEndpoint(stream, 'make the title bigger')
    expect(onCommand).toHaveBeenCalledWith('make the title bigger')
    expect(onDocumentText).not.toHaveBeenCalled()
    expect(voice.onText).not.toHaveBeenCalled()
  })

  it('falls back to a command when the remembered caret is not an editable document', async () => {
    const plain = document.createElement('div')
    plain.setAttribute('contenteditable', 'true')
    plain.tabIndex = 0
    document.body.append(plain)
    const onDocumentText = vi.fn(() => false)
    const onCommand = vi.fn()
    const { stream, mic } = renderComposer({ autoStart: false, onDocumentText, onCommand })
    try {
      await act(async () => {
        userFocus(plain)
        await tick()
      })
      await act(async () => {
        mic.focus()
        mic.click()
        await tick()
        await tick()
        await tick()
      })
      await speakEndpoint(stream, 'insert a table')
      expect(onDocumentText).toHaveBeenCalledWith('insert a table', plain)
      expect(onCommand).toHaveBeenCalledWith('insert a table')
    } finally {
      plain.remove()
    }
  })

  it('does not treat an editor auto-focus on open as a confirmed document caret', async () => {
    const doc = document.createElement('div')
    doc.setAttribute('contenteditable', 'true')
    doc.tabIndex = 0
    document.body.append(doc)
    const onDocumentText = vi.fn(() => true)
    const onCommand = vi.fn()
    const { voice, stream, mic } = renderComposer({
      autoStart: false,
      onDocumentText,
      onCommand,
    })
    try {
      // opening a document auto-focuses its editor without a user click
      act(() => doc.focus())
      await act(async () => {
        mic.click()
        await tick()
        await tick()
        await tick()
      })
      await speakEndpoint(stream, 'create a heading')
      expect(onCommand).toHaveBeenCalledWith('create a heading')
      expect(onDocumentText).not.toHaveBeenCalled()
      expect(voice.onText).not.toHaveBeenCalled()
    } finally {
      doc.remove()
    }
  })
})
