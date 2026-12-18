import { useCallback, useEffect, useRef, useState } from 'react'
import { AI_VOICE_LABELS, AiComposer, useVoiceSettings } from '@easyoffice/ui'
import type {
  VoiceStreamPushResult,
  VoiceStreamStartResult,
  VoiceStreamStopResult,
  VoiceTranscribeResult,
} from '@easyoffice/ai-provider/browser'
import {
  AgentLoop,
  createIpcTransport,
  preRouteWithDecision,
  preRouteAllowed,
  resetDecisionRouteState,
  withDecideTool,
} from '@easyoffice/agent-core'
import type { AiSettings } from '@easyoffice/ai-provider'
import '@easyoffice/ui/macro-bar.css'
import { createImageSkill, type ImageSkillHost } from './ai-skill'
import { createImageDecideSkill } from './macros/decide-skill'
import { ImageMacroBar } from './macros/ImageMacroBar'
import { ImageMacroEditor } from './macros/ImageMacroEditor'

/** The image app has no i18n table of its own: it only needs the master switch. */
const VOICE_BRIDGE = {
  getAiSettings: async () =>
    ((await window.imageApi?.getAiSettings?.()) ?? null) as {
      voice?: { enabled?: boolean }
    } | null,
  onAiSettingsChanged: (handler: () => void) =>
    window.imageApi?.onAiSettingsChanged?.(handler) ?? (() => {}),
}

interface Bubble {
  id: string
  role: 'user' | 'assistant'
  text: string
}

interface RunState {
  assistantId: string
  answer: string
}

/**
 * The AI panel. Layout, composer and behaviour are the shared ones (the same
 * AgentLoop and IPC transport the other editors use); the tools are the image
 * skill, so a request edits the picture that is open.
 */
export function ImageAiPanel({
  onClose,
  host,
  preset,
  onPresetConsumed,
}: {
  onClose: () => void
  host: ImageSkillHost
  /** an instruction pushed from the ribbon (the AI preset buttons) */
  preset?: string | null
  onPresetConsumed?: () => void
}): React.JSX.Element {
  const [draft, setDraft] = useState('')
  const voiceSettings = useVoiceSettings(VOICE_BRIDGE)
  const [messages, setMessages] = useState<Bubble[]>([])
  const [macroEditor, setMacroEditor] = useState<{ open: boolean; draft: string | null }>({
    open: false,
    draft: null,
  })
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState('')
  const loopRef = useRef<AgentLoop | null>(null)
  const settingsRef = useRef<AiSettings | null>(null)
  const runRef = useRef<RunState | null>(null)
  const decideToolRef = useRef<ReturnType<typeof createImageDecideSkill> | null>(null)
  const preRouteAllowedRef = useRef(false)
  const hostRef = useRef(host)
  useEffect(() => {
    hostRef.current = host
  }, [host])

  useEffect(() => {
    const off = window.imageApi?.onAiSettingsChanged?.(() => {
      resetDecisionRouteState()
      void window.imageApi?.getAiSettings?.().then((next) => {
        if (next) settingsRef.current = next as AiSettings
      })
    })
    return off ?? undefined
  }, [])

  useEffect(() => {
    let cancelled = false
    const patch = (text: string) =>
      setMessages((list) =>
        list.map((m) => (m.id === runRef.current?.assistantId ? { ...m, text } : m)),
      )

    void (async () => {
      const settings = (await window.imageApi?.getAiSettings?.()) as AiSettings | undefined
      if (cancelled) return
      settingsRef.current = settings ?? null
      if (!settings) return
      const transport = createIpcTransport<AiSettings>({
        onStream: (listener) => window.imageApi.onAiStream(listener as (chunk: unknown) => void),
        start: (request) => window.imageApi.aiStream(request),
        cancel: (requestId) => void window.imageApi.aiStreamCancel(requestId),
        getSettings: () => settingsRef.current ?? settings,
        unknownErrorText: () => 'AI 请求失败，请检查模型设置',
        timeoutErrorText: () => 'AI 请求超时',
      })
      const imageSkill = createImageSkill({
        describeDocument: () => hostRef.current.describeDocument(),
        adjust: (param, value) => hostRef.current.adjust(param, value),
        autoEnhance: () => hostRef.current.autoEnhance(),
        filter: (preset, strength) => hostRef.current.filter(preset, strength),
        crop: (rect) => hostRef.current.crop(rect),
        rotate: (degrees) => hostRef.current.rotate(degrees),
        flip: (axis) => hostRef.current.flip(axis),
        resize: (width, height) => hostRef.current.resize(width, height),
        canvas: (width, height, anchor, fill) =>
          hostRef.current.canvas(width, height, anchor, fill),
        cutout: (tolerance) => hostRef.current.cutout(tolerance),
        exportImage: (format, quality, maxSide) =>
          hostRef.current.exportImage(format, quality, maxSide),
        undo: () => hostRef.current.undo(),
        redo: () => hostRef.current.redo(),
        reset: () => hostRef.current.reset(),
        info: () => hostRef.current.info(),
        // the ribbon's own callbacks: run_command reaches every entry
        runCommand: (id) => hostRef.current.runCommand(id),
        commandIds: () => hostRef.current.commandIds(),
        newCanvas: (request) => hostRef.current.newCanvas(request),
        layers: () => hostRef.current.layers(),
        layerCommand: (action, options) => hostRef.current.layerCommand(action, options),
        layerState: (options) => hostRef.current.layerState(options),
      })
      if (!decideToolRef.current) {
        decideToolRef.current = createImageDecideSkill({
          enabled: () => (settingsRef.current ?? settings)?.localLlm?.decision?.enabled === true,
          decisionShadow: () => (settingsRef.current ?? settings)?.localLlm?.decision?.shadow === true,
          route: async (input) => {
            const bridge = (
              globalThis as {
                localModels?: {
                  decisionReady?: () => Promise<boolean>
                  route?(i: unknown): Promise<never>
                }
              }
            ).localModels
            if (!bridge?.route || (bridge.decisionReady && !(await bridge.decisionReady()))) {
              return {
                outcome: 'fallback',
                reason: 'not ready',
                skill: null,
                confidence: 0,
                alternatives: [],
                latencyMs: 0,
              } as never
            }
            return bridge.route(input) as never
          },
          host: hostRef.current,
        })
      }
      const loopSkill = withDecideTool(
        imageSkill,
        () => decideToolRef.current,
        () => (settingsRef.current ?? settings)?.localLlm?.decision?.enabled === true,
      )
      loopRef.current = new AgentLoop({
        transport,
        skill: loopSkill,
        preRoute: (instruction, _signal, captureSnapshot) =>
          preRouteAllowedRef.current
            ? preRouteWithDecision({
                app: 'image',
                intent: instruction,
                context: { hasImage: true },
                tool: decideToolRef.current,
                shadow: (settingsRef.current ?? settings)?.localLlm?.decision?.shadow === true,
                ...(captureSnapshot ? { captureSnapshot } : {}),
              })
            : null,
        events: {
          onText: (text: string) => {
            if (runRef.current) runRef.current.answer = text
            patch(text)
          },
          onToolStart: (call) => setStatus(`执行 ${call.name}…`),
          onToolExecuted: (event) => setStatus(event.execution.summary),
          onDone: (result) => {
            const answer = runRef.current?.answer ?? ''
            if (!answer && result.text) patch(result.text)
            setBusy(false)
            setStatus('')
          },
          onError: (error) => {
            patch(error)
            setBusy(false)
            setStatus('')
          },
        },
      })
    })()
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const send = useCallback(
    (textOverride?: string) => {
      const text = (textOverride ?? draft).trim()
      const loop = loopRef.current
      if (!text || !loop || loop.busy) return
      if (!settingsRef.current) {
        setMessages((list) => [
          ...list,
          {
            id: crypto.randomUUID(),
            role: 'assistant',
            text: '请先在设置里配置 AI 模型（BYOK）。',
          },
        ])
        return
      }
      const assistantId = crypto.randomUUID()
      runRef.current = { assistantId, answer: '' }
      setDraft('')
      setBusy(true)
      setStatus('')
      setMessages((list) => [
        ...list,
        { id: crypto.randomUUID(), role: 'user', text },
        { id: assistantId, role: 'assistant', text: '' },
      ])
      preRouteAllowedRef.current = preRouteAllowed({
        enabled: settingsRef.current?.localLlm?.decision?.enabled === true,
      })
      loop.run(text)
    },
    [draft],
  )

  // a preset from the ribbon lands in the composer and is sent right away
  useEffect(() => {
    if (!preset) return
    setDraft(preset)
    onPresetConsumed?.()
  }, [onPresetConsumed, preset])

  const stop = useCallback(() => {
    loopRef.current?.cancel()
    setBusy(false)
    setStatus('')
  }, [])

  return (
    <aside className="ai-panel" aria-label="EasyOffice AI">
      <header className="ai-panel-header">
        <span className="ai-panel-title">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <rect x="2" y="2" width="20" height="20" rx="5" fill="currentColor" />
            <path
              d="M8 7.5h8M8 12h6M8 16.5h8"
              stroke="var(--surface)"
              strokeWidth="1.8"
              strokeLinecap="round"
            />
          </svg>
          EasyOffice
        </span>
        <div className="ai-panel-header-actions">
          <button
            type="button"
            className="ai-header-btn"
            aria-label="关闭 AI 面板"
            data-tip="关闭"
            onClick={onClose}
          >
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <path
                d="m4 4 8 8M12 4l-8 8"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
              />
            </svg>
          </button>
        </div>
      </header>

      <div className="ai-chat">
        {messages.length === 0 ? (
          <div className="ai-empty">
            <strong>让 AI 帮你改这张图</strong>
            <span>描述想要的修改，或问关于这张图的问题。</span>
          </div>
        ) : (
          messages.map((m) => (
            <div key={m.id} className={`ai-msg ${m.role}`}>
              {m.text || (m.role === 'assistant' ? '…' : '')}
            </div>
          ))
        )}
        {status && <div className="ai-msg assistant ai-status">{status}</div>}
      </div>

      <div className="ai-composer">
        <ImageMacroBar
          app="image"
          host={host}
          onOpenEditor={() => setMacroEditor({ open: true, draft: null })}
        />
        <ImageMacroEditor
          open={macroEditor.open}
          lang={document.documentElement.lang || 'en'}
          host={host}
          draft={macroEditor.draft}
          onClose={() => setMacroEditor({ open: false, draft: null })}
        />
        <AiComposer
          voice={
            voiceSettings.enabled
              ? {
                  labels: AI_VOICE_LABELS.zh,
                  autoStart: voiceSettings.autoStart,
                  continuous: voiceSettings.continuous,
                  idleSleepMin: voiceSettings.idleSleepMin,
                  transcribe: async (take) =>
                    (await window.imageApi?.voiceTranscribe?.(take)) as VoiceTranscribeResult,
                  onText: (text) => setDraft((prev) => (prev ? `${prev} ${text}` : text)),
                  ...(voiceSettings.engine === 'local' && voiceSettings.mode === 'streaming'
                    ? {
                        stream: {
                          start: async () =>
                            (await window.imageApi?.voiceStreamStart?.()) as VoiceStreamStartResult,
                          push: async (sessionId: string, pcm: Float32Array, sampleRate: number) =>
                            (await window.imageApi?.voiceStreamPush?.(
                              sessionId,
                              pcm,
                              sampleRate,
                            )) as VoiceStreamPushResult,
                          stop: async (sessionId: string) =>
                            (await window.imageApi?.voiceStreamStop?.(
                              sessionId,
                            )) as VoiceStreamStopResult,
                          cancel: (sessionId: string) =>
                            void window.imageApi?.voiceStreamCancel?.(sessionId),
                        },
                      }
                    : {}),
                  ...(voiceSettings.autoCommit
                    ? { sendAfterText: (text: string) => send(text) }
                    : {}),
                }
              : undefined
          }
          value={draft}
          busy={busy}
          placeholder="描述想要的修改，或询问这张图"
          hintIdle="Enter 发送 · Shift+Enter 换行"
          hintBusy="正在处理…"
          sendLabel="发送"
          stopLabel="停止"
          ariaLabel="向 EasyOffice AI 提问"
          iconOnly
          onChange={setDraft}
          onSend={send}
          onStop={stop}
        />
      </div>
    </aside>
  )
}
