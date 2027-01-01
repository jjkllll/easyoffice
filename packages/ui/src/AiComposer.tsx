import React, { useEffect, useRef, useState } from 'react'
import { IconEnter, IconMic, IconSend, IconStop } from './icons'
import { useAiPanelPrefs } from './ai-panel-prefs-store'
import { useImeEnterGuard } from './ime-enter'
import type { AiVoiceLabels } from './strings-ai-voice'
import { useLiveCapture } from './use-live-capture'
import { useVoiceRecorder, type VoiceTake } from './use-voice-recorder'
import { VOICE_SAMPLE_RATE } from './voice-pcm'
import { createSpeechGate, frameRms, hasSpeechEnergy } from '@easyoffice/ai-provider/browser'
import { isMediaDominated } from './voice-reference'

// Keep in sync with the CSS `max-height` on `.ai-input-box textarea` (7 lines à 24px)
const MAX_TEXTAREA_HEIGHT = 168

/** What the composer needs to offer the microphone; absent = no button. */
export interface AiComposerVoiceStream {
  start(): Promise<{ ok: true; sessionId: string } | { ok: false; code: string; error: string }>
  push(
    sessionId: string,
    pcm: Float32Array,
    sampleRate: number,
  ): Promise<
    { ok: true; text: string; endpoint: string | null } | { ok: false; code: string; error: string }
  >
  stop(
    sessionId: string,
  ): Promise<{ ok: true; text: string } | { ok: false; code: string; error: string }>
  cancel(sessionId: string): void
}

export interface AiComposerVoice {
  readonly labels: AiVoiceLabels
  /** hands the take to the configured engine; the composer inserts the text */
  readonly transcribe: (
    take: VoiceTake,
  ) => Promise<{ ok: true; text: string } | { ok: false; code: string; error: string }>
  /** called with the recognised text once the engine answers */
  readonly onText: (text: string) => void
  /** insert dictated text at the focused document/content caret; true when consumed */
  readonly onDocumentText?: (text: string, focusTarget: Element | null) => boolean
  /** submit/queue dictated text as a conversation command when no editor/composer caret is focused */
  readonly onCommand?: (text: string) => void
  /**
   * Settings › "send each sentence automatically": present only while that
   * switch is on. Without it the transcript waits in the composer for Enter.
   */
  readonly sendAfterText?: (text: string) => void
  /** live dictation; absent = one-shot transcription of the whole take */
  readonly stream?: AiComposerVoiceStream
  /** start listening when the composer gets focus (no microphone click) */
  readonly autoStart?: boolean
  /** keep listening after a sentence instead of stopping at its endpoint */
  readonly continuous?: boolean
  /** minutes of silence before the recognizer sleeps while continuous (0 = never) */
  readonly idleSleepMin?: number
  /** use system playback audio as a reference and suppress media-dominated chunks */
  readonly loopbackSuppression?: boolean
}

/**
 * The AI panel input box shared by docs and sheets: auto-growing textarea
 * (Enter sends, Shift+Enter newline, Esc stops) plus a footer with optional
 * app-specific controls, a shortcut hint, and the send/stop button.
 * Renders the `.ai-input-box` class family; each app themes it in its own CSS.
 * While busy, Enter queues the draft instead (see useChatRunQueue).
 */
export function AiComposer({
  value,
  busy,
  placeholder,
  hintIdle,
  hintBusy,
  hintIdleTitle,
  sendLabel,
  stopLabel,
  ariaLabel,
  header,
  queueStrip,
  footerStart,
  iconOnly = false,
  sendIconEnabled,
  sendIconDisabled,
  stopIcon,
  textareaRef,
  onChange,
  onSend,
  onQueue,
  queuePlaceholder,
  onStop,
  onPasteFiles,
  onPasteText,
  voice,
}: {
  readonly value: string
  readonly busy: boolean
  readonly placeholder: string
  readonly hintIdle: string
  readonly hintBusy: string
  readonly hintIdleTitle?: string | undefined
  readonly sendLabel: string
  readonly stopLabel: string
  readonly ariaLabel?: string | undefined
  /** content inside the box above the textarea (attachment chips, …) — EasyOffice composer style */
  readonly header?: React.ReactNode
  /** queued-messages strip, rendered above the header while replies run */
  readonly queueStrip?: React.ReactNode
  /** extra controls at the left of the footer (attach button, toggles, …) */
  readonly footerStart?: React.ReactNode
  /** compact variant: no hint text, icon-only enter/stop button (EasyOffice composer style) */
  readonly iconOnly?: boolean | undefined
  /** custom art for the icon-only send button (e.g. brand-supplied PNGs); falls back to IconEnter */
  readonly sendIconEnabled?: React.ReactNode
  readonly sendIconDisabled?: React.ReactNode
  /** custom art for the icon-only stop button while busy; falls back to IconStop */
  readonly stopIcon?: React.ReactNode
  /** pass a ref to focus the textarea from outside */
  readonly textareaRef?: React.RefObject<HTMLTextAreaElement | null> | undefined
  readonly onChange: (next: string) => void
  readonly onSend: () => void
  /** while busy, Enter queues the draft instead of sending (MiniMax-style queue) */
  readonly onQueue?: (() => void) | undefined
  /** placeholder shown while busy and queueing is available, naming the Enter/Esc swap */
  readonly queuePlaceholder?: string | undefined
  readonly onStop: () => void
  /** clipboard files pasted into the textarea (screenshots, copied files); text paste stays native */
  readonly onPasteFiles?: ((files: File[]) => void) | undefined
  /** first look at pasted text; return true to consume it (e.g. a base64 image turned into an attachment) */
  readonly onPasteText?: ((text: string) => boolean) | undefined
  /** microphone button; omitted when voice input is disabled in Settings */
  readonly voice?: AiComposerVoice | undefined
}): React.JSX.Element {
  const innerRef = useRef<HTMLTextAreaElement | null>(null)
  const ref = textareaRef ?? innerRef
  const canSend = value.trim().length > 0 && !busy
  const ime = useImeEnterGuard()
  const { spellcheck } = useAiPanelPrefs()
  const recorder = useVoiceRecorder()
  const boxRef = useRef<HTMLDivElement | null>(null)
  const [voiceBusy, setVoiceBusy] = useState(false)
  const [voiceError, setVoiceError] = useState<string | null>(null)
  /** live partial text while a streaming take is in flight */
  const [partial, setPartial] = useState('')
  /** idle -> listening (capture running) -> sleeping (mic hot, recognizer idle) */
  const [liveState, setLiveState] = useState<'idle' | 'listening' | 'sleeping'>('idle')
  const sessionRef = useRef<string | null>(null)
  const sessionBridgeRef = useRef<AiComposerVoiceStream | null>(null)
  /** bumped on every stop/cancel/voice-mode change; invalidates a late wake or push */
  const captureEpochRef = useRef(0)
  const liveStateRef = useRef<'idle' | 'listening' | 'sleeping'>('idle')
  const wakingRef = useRef(false)
  /** last time a chunk carried speech-level audio (idle sleep timer) */
  const lastSpeechAt = useRef(0)
  /** did any pushed chunk carry speech-level audio? */
  const spokeRef = useRef(false)
  /** did this take produce any usable sentence (endpoint or final text)? */
  const committedRef = useRef(false)
  const pushChain = useRef<Promise<void>>(Promise.resolve())
  /** learns the room floor so noise neither wakes the session nor keeps it awake */
  const gateRef = useRef(createSpeechGate())
  const micHistoryRef = useRef<number[]>([])
  const referenceHistoryRef = useRef<number[]>([])
  /** one auto-start per focus, reset on blur */
  const autoStartedRef = useRef(false)
  /** user stopped the mic (or cancelled a take): do not let focus auto-start it again */
  const autoStartSuppressedRef = useRef(false)
  const voiceRef = useRef(voice)
  voiceRef.current = voice
  const busyRef = useRef(busy)
  busyRef.current = busy
  /**
   * Last caret the user actually established by clicking or typing. Programmatic
   * focus (an editor auto-focusing a document on open) must not count as a
   * confirmed document caret: microphone use without a chosen caret is a command.
   */
  const lastCaretRef = useRef<Element | null>(null)

  useEffect(() => {
    const NON_TEXT_INPUT_TYPES = new Set([
      'button',
      'checkbox',
      'color',
      'file',
      'hidden',
      'image',
      'radio',
      'range',
      'reset',
      'submit',
    ])
    const caretTargetFor = (target: Element): Element | null => {
      // action controls never own a caret, even inside the composer
      if (target.closest('button')) return null
      let el: Element | null = target
      while (el) {
        if (el instanceof HTMLTextAreaElement) return el
        if (el instanceof HTMLInputElement && !NON_TEXT_INPUT_TYPES.has(el.type)) return el
        const editable = el.getAttribute('contenteditable')
        if (editable === '' || editable === 'true' || editable === 'plaintext-only') return el
        if (el instanceof HTMLElement && el.isContentEditable) return el
        el = el.parentElement
      }
      return null
    }
    const remember = (target: EventTarget | null) => {
      if (!(target instanceof Element)) return
      const caret = caretTargetFor(target)
      if (caret) lastCaretRef.current = caret
    }
    // Track only user-initiated caret changes. Focus that the app itself moves
    // (editor auto-focus on load) is ignored; clicking a button is ignored too.
    let userInteracting = false
    let timer: number | undefined
    const markUserInteraction = () => {
      userInteracting = true
      if (timer !== undefined) window.clearTimeout(timer)
      timer = window.setTimeout(() => {
        userInteracting = false
        timer = undefined
      }, 0)
    }
    const onPointerDown = (event: PointerEvent) => {
      markUserInteraction()
      remember(event.target)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      markUserInteraction()
      remember(event.target)
    }
    const onFocusIn = (event: FocusEvent) => {
      if (userInteracting) remember(event.target)
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    document.addEventListener('keydown', onKeyDown, true)
    document.addEventListener('focusin', onFocusIn, true)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
      document.removeEventListener('keydown', onKeyDown, true)
      document.removeEventListener('focusin', onFocusIn, true)
      if (timer !== undefined) window.clearTimeout(timer)
    }
  }, [])

  /**
   * Voice text follows the user's real focus:
   *  - composer / its microphone controls -> composer draft (auto-send only while idle)
   *  - document/content caret -> insert there (never turn dictation into a command)
   *  - no confirmed caret -> conversation command, queued when another run is busy
   */
  const deliverVoiceText = (text: string): void => {
    const current = voiceRef.current
    if (!current || !text.trim()) return
    const caret = lastCaretRef.current
    const inComposer = !!caret && !!boxRef.current && boxRef.current.contains(caret)
    if (inComposer) {
      current.onText(text)
      if (!busyRef.current) current.sendAfterText?.(text)
      return
    }
    if (caret && current.onDocumentText?.(text, caret)) return
    if (current.onCommand) {
      current.onCommand(text)
      return
    }
    current.onText(text)
    if (!busyRef.current) current.sendAfterText?.(text)
  }

  useEffect(() => {
    // turning the "start on focus" setting off clears an earlier explicit stop,
    // so re-enabling it later starts auto-start fresh
    if (!voice?.autoStart) autoStartSuppressedRef.current = false
  }, [voice?.autoStart])

  const setLive = (next: 'idle' | 'listening' | 'sleeping') => {
    liveStateRef.current = next
    setLiveState(next)
  }

  /** Opens a fresh recognizer session; the caller owns the state transition. */
  const openSession = async (): Promise<string | null> => {
    const bridge = voiceRef.current?.stream
    if (!bridge) return null
    const started = await bridge.start()
    if (!started.ok) {
      setVoiceError(
        started.code === 'not-configured' ? voiceRef.current!.labels.setupNeeded : started.error,
      )
      return null
    }
    sessionRef.current = started.sessionId
    sessionBridgeRef.current = bridge
    spokeRef.current = false
    committedRef.current = false
    lastSpeechAt.current = Date.now()
    setLive('listening')
    return started.sessionId
  }

  const live = useLiveCapture(
    (pcm, referenceRms) => {
    const voiceNow = voiceRef.current
    const bridge = voiceNow?.stream
    if (!bridge) return
    // adaptive gate: room-tone transients must not keep the idle timer alive
    // (or wake a sleeping session)
    const micRms = frameRms(pcm)
    const micHistory = micHistoryRef.current
    micHistory.push(micRms)
    if (micHistory.length > 8) micHistory.shift()
    const referenceHistory = referenceHistoryRef.current
    referenceHistory.push(referenceRms ?? 0)
    if (referenceHistory.length > 8) referenceHistory.shift()
    // System loopback reference + microphone envelope correlation: suppress
    // only when the mic actually follows the playback (speaker leakage).
    // Headphone listening while the user speaks stays uncorrelated and passes.
    const mediaDominated =
      referenceRms !== undefined &&
      isMediaDominated(micRms, referenceRms, micHistory, referenceHistory)
    const hasSpeech = mediaDominated ? false : gateRef.current.push(micRms)
    const inputPcm = mediaDominated ? new Float32Array(pcm.length) : pcm
    if (hasSpeech) lastSpeechAt.current = Date.now()

    // sleeping: keep the mic hot but do not spend recognition on room tone
    if (liveStateRef.current === 'sleeping') {
      if (!hasSpeech || wakingRef.current) return
      wakingRef.current = true
      const epoch = captureEpochRef.current
      void (async () => {
        try {
          const sessionId = await openSession()
          if (!sessionId) {
            setLive('sleeping')
            return
          }
          if (epoch !== captureEpochRef.current) {
            ;(sessionBridgeRef.current ?? bridge).cancel(sessionId)
            sessionRef.current = null
            sessionBridgeRef.current = null
            setLive('idle')
            return
          }
          spokeRef.current = true
          await bridge.push(sessionId, inputPcm, VOICE_SAMPLE_RATE)
        } finally {
          wakingRef.current = false
        }
      })()
      return
    }

    const sessionId = sessionRef.current
    if (!sessionId) return

    const sleepMs = (voiceNow?.idleSleepMin ?? 0) * 60_000
    if (sleepMs > 0 && Date.now() - lastSpeechAt.current > sleepMs) {
      // long silence: drop the recognizer and wait for a voice-level chunk
      bridge.cancel(sessionId)
      sessionRef.current = null
      sessionBridgeRef.current = null
      setPartial('')
      setLive('sleeping')
      return
    }

    if (hasSpeech) spokeRef.current = true
    // the IPC round trips stay ordered: one push at a time
    pushChain.current = pushChain.current
      .then(async () => {
        const current = sessionRef.current
        if (!current) return
        const update = await bridge.push(current, inputPcm, VOICE_SAMPLE_RATE)
        // A stop/cancel (or a new take) while the IPC was in flight must win:
        // its late transcript may not be inserted or auto-sent.
        if (sessionRef.current !== current) return
        if (!update.ok) {
          setVoiceError(update.error)
          autoStartSuppressedRef.current = true
          setLive('idle')
          sessionRef.current = null
          sessionBridgeRef.current = null
          return
        }
        if (update.text) setPartial(update.text)
        if (!update.endpoint) return
        setPartial('')
        committedRef.current = true
        deliverVoiceText(update.endpoint)
        if (!voiceRef.current?.continuous) {
          // one sentence per activation unless continuous listening is on
          autoStartSuppressedRef.current = true
          captureEpochRef.current++
          live.stop()
          sessionRef.current = null
          sessionBridgeRef.current = null
          setLive('idle')
          void voiceRef.current?.stream?.stop(current)
        }
      })
      .catch(() => {})
    },
    { loopback: voice?.loopbackSuppression === true },
  )

  // Keep the microphone tied to the current voice capability. Disabling voice
  // input (or switching between streaming and whole-take engines) must release
  // the live capture and cancel the recognizer session, not merely stop
  // consuming its chunks: otherwise the mic stays hot and a re-enabled voice
  // bridge can resume the old session.
  const liveApiRef = useRef(live)
  liveApiRef.current = live
  const recorderApiRef = useRef(recorder)
  recorderApiRef.current = recorder
  const voiceKind: 'none' | 'stream' | 'whole' = !voice
    ? 'none'
    : voice.stream
      ? 'stream'
      : 'whole'
  const lastVoiceKindRef = useRef(voiceKind)
  useEffect(() => {
    if (lastVoiceKindRef.current === voiceKind) return
    lastVoiceKindRef.current = voiceKind
    captureEpochRef.current++
    if (liveApiRef.current.capturing) liveApiRef.current.cancel()
    if (recorderApiRef.current.recording) recorderApiRef.current.cancel()
    const sessionId = sessionRef.current
    if (sessionId) {
      ;(sessionBridgeRef.current ?? voiceRef.current?.stream)?.cancel(sessionId)
      sessionRef.current = null
    }
    sessionBridgeRef.current = null
    setPartial('')
    setVoiceError(null)
    setVoiceBusy(false)
    setLive('idle')
  }, [voiceKind])

  const handleMic = async () => {
    if (!voice) return
    if (voice.stream) {
      const bridge = voice.stream
      if (live.capturing) {
        autoStartSuppressedRef.current = true
        captureEpochRef.current++
        // stop capturing, then let the engine flush the last sentence
        live.stop()
        const sessionId = sessionRef.current
        sessionRef.current = null
        setVoiceBusy(true)
        await pushChain.current
        try {
          if (sessionId) {
            const result = await bridge.stop(sessionId)
            sessionBridgeRef.current = null
            if (result.ok) {
              if (result.text) {
                committedRef.current = true
                deliverVoiceText(result.text)
              } else if (!spokeRef.current || !committedRef.current) {
                // nothing usable came back: never leave the user guessing
                setVoiceError(voice.labels.noSpeech)
              }
            } else {
              setVoiceError(result.error)
            }
          }
        } finally {
          setPartial('')
          setVoiceBusy(false)
          setLive('idle')
        }
        return
      }
      setVoiceError(null)
      autoStartSuppressedRef.current = false
      setVoiceBusy(true)
      try {
        const sessionId = await openSession()
        if (!sessionId) return
        if (!(await live.start())) {
          bridge.cancel(sessionId)
          sessionRef.current = null
          sessionBridgeRef.current = null
          setLive('idle')
          setVoiceError(voice.labels.noMic)
        }
      } finally {
        setVoiceBusy(false)
      }
      return
    }
    if (recorder.recording) {
      autoStartSuppressedRef.current = true
      const take = await recorder.stop()
      if (!take) {
        setVoiceError(voice.labels.failed)
        return
      }
      if (!hasSpeechEnergy(take.pcm, take.sampleRate)) {
        // silence/room tone: models hallucinate text here, so bail out first
        setVoiceError(voice.labels.noSpeech)
        return
      }
      setVoiceBusy(true)
      setVoiceError(null)
      try {
        const result = await voice.transcribe(take)
        if (result.ok) {
          const text = result.text.trim()
          if (text) {
            deliverVoiceText(text)
          } else setVoiceError(voice.labels.failed)
        } else {
          // unconfigured gets the actionable hint; a broken runtime or a vendor
          // rejection shows its own reason (hiding it would look like "not set up")
          setVoiceError(
            result.code === 'not-configured'
              ? voice.labels.setupNeeded
              : result.code === 'no-speech'
                ? voice.labels.noSpeech
                : result.error || voice.labels.failed,
          )
        }
      } catch (err) {
        setVoiceError(err instanceof Error ? err.message : voice.labels.failed)
      } finally {
        setVoiceBusy(false)
      }
      return
    }
    setVoiceError(null)
    autoStartSuppressedRef.current = false
    if (!(await recorder.start())) setVoiceError(voice.labels.noMic)
  }

  useEffect(() => {
    const epochRef = captureEpochRef
    const session = sessionRef
    const sessionBridge = sessionBridgeRef
    const voiceSnapshot = voiceRef
    return () => {
      epochRef.current++
      const sessionId = session.current
      if (sessionId) (sessionBridge.current ?? voiceSnapshot.current?.stream)?.cancel(sessionId)
    }
  }, [])

  // auto-grow up to ~6 lines; empty clears the inline height outright so the
  // CSS min-height governs (a hidden-at-measure pass can leave a stale value).
  useEffect(() => {
    const ta = ref.current
    if (!ta) return
    if (value === '') {
      ta.style.height = ''
      return
    }
    ta.style.height = 'auto'
    ta.style.height = `${Math.min(ta.scrollHeight, MAX_TEXTAREA_HEIGHT)}px`
  }, [value, ref])

  return (
    <div className="ai-input-box" ref={boxRef}>
      {queueStrip}
      {header}
      <textarea
        ref={ref}
        value={value}
        placeholder={busy && onQueue && queuePlaceholder ? queuePlaceholder : placeholder}
        aria-label={ariaLabel}
        rows={1}
        dir="auto"
        spellCheck={spellcheck}
        onChange={(e) => onChange(e.target.value)}
        onFocus={() => {
          // Settings › auto-start voice input: focus is the only trigger, and one
          // activation per focus so typing after a take does not restart it
          if (!voice?.autoStart || autoStartedRef.current || autoStartSuppressedRef.current)
            return
          if (voiceBusy || live.capturing || recorder.recording) return
          autoStartedRef.current = true
          void handleMic()
        }}
        onBlur={() => {
          autoStartedRef.current = false
        }}
        onCompositionStart={ime.handleCompositionStart}
        onCompositionEnd={ime.handleCompositionEnd}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault()
            if (ime.isImeConfirm(e.nativeEvent)) return
            if (canSend) onSend()
            else if (busy && onQueue) onQueue()
          } else if (e.key === 'Escape' && (recorder.recording || live.capturing)) {
            // a live take is discarded before Esc reaches the running reply
            e.preventDefault()
            if (live.capturing) {
              autoStartSuppressedRef.current = true
              captureEpochRef.current++
              live.cancel()
              const sessionId = sessionRef.current
              sessionRef.current = null
              sessionBridgeRef.current = null
              if (sessionId) voice?.stream?.cancel(sessionId)
              setPartial('')
            } else {
              recorder.cancel()
            }
          } else if (e.key === 'Escape' && busy) {
            e.preventDefault()
            onStop()
          }
        }}
        onPaste={(e) => {
          const files = Array.from(e.clipboardData.files)
          if (files.length > 0) {
            if (!onPasteFiles) return
            e.preventDefault()
            onPasteFiles(files)
            return
          }
          const text = e.clipboardData.getData('text/plain')
          if (text && onPasteText?.(text)) e.preventDefault()
        }}
      />
      {liveState !== 'idle' && !partial && (
        <div className="ai-input-hint ai-voice-partial" aria-live="polite">
          {liveState === 'sleeping' ? voice?.labels.sleeping : voice?.labels.listening}
        </div>
      )}
      {partial && (
        <div className="ai-input-hint ai-voice-partial" aria-live="polite">
          {partial}
        </div>
      )}
      {voiceError && (
        <div className="ai-input-hint ai-voice-error" role="alert">
          {voiceError}
        </div>
      )}
      <div className="ai-input-footer">
        {footerStart}
        {!iconOnly && (
          <span className="ai-input-hint" title={busy ? undefined : hintIdleTitle}>
            {busy ? hintBusy : hintIdle}
          </span>
        )}
        {voice && (
          <button
            type="button"
            className={`ai-send-btn ai-voice-btn${recorder.recording || live.capturing ? ' is-recording' : ''}`}
            onClick={() => void handleMic()}
            disabled={voiceBusy}
            aria-pressed={recorder.recording || live.capturing}
            title={
              voiceBusy
                ? voice.labels.transcribing
                : recorder.recording || live.capturing
                  ? voice.labels.recording
                  : voice.labels.start
            }
            aria-label={
              voiceBusy
                ? voice.labels.transcribing
                : recorder.recording || live.capturing
                  ? voice.labels.recording
                  : voice.labels.start
            }
          >
            <IconMic size={16} />
          </button>
        )}
        {busy ? (
          <button
            className="ai-send-btn ai-stop-btn"
            onClick={onStop}
            title={stopLabel}
            aria-label={stopLabel}
          >
            {iconOnly ? (stopIcon ?? <IconStop size={16} />) : <IconStop size={16} />}
            {!iconOnly && stopLabel}
          </button>
        ) : (
          <button
            className="ai-send-btn"
            onClick={onSend}
            disabled={!canSend}
            title={sendLabel}
            aria-label={sendLabel}
          >
            {iconOnly ? (
              ((canSend ? sendIconEnabled : (sendIconDisabled ?? sendIconEnabled)) ?? (
                <IconEnter size={16} />
              ))
            ) : (
              <IconSend size={16} />
            )}
            {!iconOnly && sendLabel}
          </button>
        )}
      </div>
    </div>
  )
}
