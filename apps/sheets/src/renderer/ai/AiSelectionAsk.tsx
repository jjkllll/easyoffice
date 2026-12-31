import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  AI_VOICE_LABELS,
  AiComposer,
  useAiPanelPrefs,
  useVoiceSettings,
} from '@easyoffice/ui'
import { useI18n } from '../i18n/locale'
import {
  selectionAskPosition,
  type SelectionAskAnchor,
  type SelectionAskPosition,
} from './selection-ask'

interface Props {
  anchor: SelectionAskAnchor
  range: string
  onSend: (instruction: string) => void
  onDismiss: () => void
}

const WIDTH = 340
const GAP = 8
const EDGE = 8
const EST_HEIGHT = 206
const MAX_INSTRUCTION = 2000

/** Grid-selection Ask AI trigger and its send-now popover. */
export function AiSelectionAsk({
  anchor,
  range,
  onSend,
  onDismiss,
}: Props): React.JSX.Element | null {
  const { t, lang } = useI18n()
  const showAskTrigger = useAiPanelPrefs().showAiAskTrigger
  const voiceSettings = useVoiceSettings(window.desktopApi)
  const [open, setOpen] = useState(false)
  const [text, setText] = useState('')
  const [triggerPlacement, setTriggerPlacement] = useState<{
    position: SelectionAskPosition
    width: number
    height: number
  } | null>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const boxRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const askLabel = t('aiAskBtn')

  useLayoutEffect(() => {
    if (open || !triggerRef.current) return
    const width = triggerRef.current.offsetWidth
    const height = triggerRef.current.offsetHeight
    setTriggerPlacement({
      position: selectionAskPosition(anchor.selection, anchor.bounds, width, height),
      width,
      height,
    })
  }, [anchor, askLabel, open, showAskTrigger])

  useEffect(() => {
    if (!open) return
    inputRef.current?.focus()
    const onPointerDown = (event: PointerEvent) => {
      if (!boxRef.current?.contains(event.target as Node)) onDismiss()
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    return () => document.removeEventListener('pointerdown', onPointerDown, true)
  }, [onDismiss, open])

  if (!open) {
    if (!showAskTrigger) return null
    return (
      <button
        ref={triggerRef}
        type="button"
        className="ai-ask-trigger"
        style={{
          left: triggerPlacement?.position.left ?? anchor.bounds.left + 8,
          top: triggerPlacement?.position.top ?? anchor.bounds.top + 8,
          visibility: triggerPlacement ? 'visible' : 'hidden',
        }}
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => setOpen(true)}
      >
        <svg viewBox="0 0 24 24" width="15" height="15" fill="none" aria-hidden>
          <path
            d="M12 3l1.7 4.6L18 9.3l-4.3 1.7L12 15.6l-1.7-4.6L6 9.3l4.3-1.7L12 3zM19 15l.85 2.3L22 18.15l-2.15.85L19 21.3l-.85-2.3-2.15-.85 2.15-.85L19 15z"
            fill="currentColor"
          />
        </svg>
        {askLabel}
      </button>
    )
  }

  const height = boxRef.current?.offsetHeight ?? EST_HEIGHT
  const triggerLeft = triggerPlacement?.position.left ?? anchor.bounds.right
  const triggerTop = triggerPlacement?.position.top ?? anchor.bounds.top
  const triggerWidth = triggerPlacement?.width ?? 0
  const triggerHeight = triggerPlacement?.height ?? 0
  const below = triggerTop + triggerHeight + GAP
  const above = triggerTop - GAP - height
  const top =
    below + height <= window.innerHeight - EDGE
      ? below
      : above >= EDGE
        ? above
        : Math.max(EDGE, window.innerHeight - EDGE - height)
  const left = Math.min(
    Math.max(EDGE, triggerLeft + triggerWidth / 2 - WIDTH / 2),
    Math.max(EDGE, window.innerWidth - WIDTH - EDGE),
  )
  const submit = () => {
    const instruction = text.trim().slice(0, MAX_INSTRUCTION)
    if (!instruction) return
    onSend(instruction)
    onDismiss()
  }
  const voice = voiceSettings.enabled
    ? {
        labels: AI_VOICE_LABELS[lang],
        autoStart: voiceSettings.autoStart,
        continuous: voiceSettings.continuous,
        idleSleepMin: voiceSettings.idleSleepMin,
        loopbackSuppression: voiceSettings.loopbackSuppression,
        transcribe: (take: Parameters<typeof window.desktopApi.voiceTranscribe>[0]) =>
          window.desktopApi.voiceTranscribe(take),
        onText: (recognized: string) =>
          setText((previous) => (previous.trim() ? `${previous} ${recognized}` : recognized)),
        ...(voiceSettings.autoCommit
          ? {
              sendAfterText: (recognized: string) => {
                setText(recognized)
                onSend(recognized)
                onDismiss()
              },
            }
          : {}),
        ...(voiceSettings.engine === 'local' && voiceSettings.mode === 'streaming'
          ? {
              stream: {
                start: () => window.desktopApi.voiceStreamStart(),
                push: (sessionId: string, pcm: Float32Array, sampleRate: number) =>
                  window.desktopApi.voiceStreamPush(sessionId, pcm, sampleRate),
                stop: (sessionId: string) => window.desktopApi.voiceStreamStop(sessionId),
                cancel: (sessionId: string) => {
                  void window.desktopApi.voiceStreamCancel(sessionId)
                },
              },
            }
          : {}),
      }
    : undefined

  return (
    <div
      ref={boxRef}
      className="ai-ask-pop"
      style={{ left, top, width: WIDTH }}
      role="dialog"
      aria-label={askLabel}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.preventDefault()
          onDismiss()
        }
      }}
    >
      <div className="ai-ask-pop-title">{askLabel}</div>
      <div className="ai-ask-pop-sub">{range}</div>
      <div className="ai-ask-pop-chips">
        <button
          type="button"
          className="ai-ask-chip"
          onClick={() => {
            setText(t('aiAnalyzePrompt'))
            inputRef.current?.focus()
          }}
        >
          {t('aiAnalyzeBtn')}
        </button>
        <button
          type="button"
          className="ai-ask-chip"
          onClick={() => {
            setText(t('aiCheckPrompt'))
            inputRef.current?.focus()
          }}
        >
          {t('aiCheckBtn')}
        </button>
      </div>
      <AiComposer
        value={text}
        busy={false}
        placeholder={t('aiComposerPlaceholder')}
        hintIdle={t('aiHintIdle')}
        hintBusy={t('aiHintBusy')}
        sendLabel={t('aiSend')}
        stopLabel={t('aiStop')}
        ariaLabel={t('aiInstructionAria')}
        iconOnly
        textareaRef={inputRef}
        onChange={(next) => setText(next.slice(0, MAX_INSTRUCTION))}
        onSend={submit}
        onStop={() => undefined}
        footerStart={
          <button type="button" className="ai-ask-cancel" onClick={onDismiss}>
            {t('aiCancel')}
          </button>
        }
        voice={voice}
      />
    </div>
  )
}
