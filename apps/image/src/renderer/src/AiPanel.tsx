import { useEffect, useRef, useState } from 'react'
import type { PointerEvent as ReactPointerEvent } from 'react'
import type { Lang } from '@easyoffice/i18n'
import {
  AI_PANEL_WIDTH_DEFAULT,
  AI_QUEUE_LABELS,
  AI_VOICE_LABELS,
  AiComposer,
  AiMemoryControls,
  AiModelPicker,
  AiPanelSideButton,
  AiQueueStrip,
  AiSkillChips,
  AiSkillsMenu,
  AiTypingIndicator,
  AiUsageChip,
  addTokenUsage,
  aiPanelWidthAtPointer,
  clampAiPanelWidth,
  loadAiPanelWidth,
  Markdown,
  saveAiPanelWidth,
  useAiMemory,
  useChatRunQueue,
  useVoiceSettings,
  type AiModelPickerBridge,
  type AiPanelPrefs,
  type AiTokenUsageView,
} from '@easyoffice/ui'
import type {
  VoiceStreamPushResult,
  VoiceStreamStartResult,
  VoiceStreamStopResult,
  VoiceTranscribeResult,
} from '@easyoffice/ai-provider/browser'
import {
  AgentLoop,
  createIpcTransport,
  preRouteAllowed,
  preRouteEditorTurn,
  preRouteQuickAllowed,
  resetDecisionRouteState,
  withAttachedSkills,
  withDecideTool,
  formatRequestMetrics,
} from '@easyoffice/agent-core'
import { candidateSkills } from '@easyoffice/local-models'
import type { AiSettings } from '@easyoffice/ai-provider'
import sendEnterOn from '../assets/send-enter-on.png'
import sendEnterOff from '../assets/send-enter-off.png'
import sendStop from '../assets/send-stop.png'
import { createImageSkill, type ImageSkillHost } from './ai-skill'
import { createImageDecideSkill } from './ai/decide-skill'

/** The image app has no i18n table of its own: it only needs the master switch. */
const VOICE_BRIDGE = {
  getAiSettings: async () =>
    ((await window.imageApi?.getAiSettings?.()) ?? null) as {
      voice?: { enabled?: boolean }
    } | null,
  onAiSettingsChanged: (handler: () => void) =>
    window.imageApi?.onAiSettingsChanged?.(handler) ?? (() => {}),
}

const MODEL_BRIDGE: AiModelPickerBridge = {
  getSettings: () => window.imageApi.getAiSettings() as Promise<AiSettings>,
  setSettings: (settings) => window.imageApi.setAiSettings(settings),
  onSettingsChanged: (handler) =>
    window.imageApi.onAiSettingsChanged(() => {
      resetDecisionRouteState()
      handler()
    }),
  gskLoggedIn: () => window.imageApi.gskStatus().then((status) => !!status?.loggedIn),
  openModelSettings: () => window.imageApi.openAiModelSettings().catch(() => {}),
}

const PANEL_WIDTH_KEY = 'image-ai-panel-width'
const LANG: Lang = 'zh'

interface ToolActivity {
  name: string
  summary: string
  isError?: boolean
  output?: string
}

interface ChatEntry {
  role: 'user' | 'assistant'
  text: string
  streaming?: boolean
  isError?: boolean
  undelivered?: boolean
  tools?: ToolActivity[]
  skills?: string[]
  usage?: AiTokenUsageView
}

const STARTERS = [
  {
    label: '一键美化',
    prompt: '把这张图调得更好看一些：先自动增强，再适度提高对比度和饱和度。',
  },
  {
    label: '换风格',
    prompt: '给我一个风格建议并直接应用：比如黑白、复古或清新，说明你选的是哪一种。',
  },
  {
    label: '压缩建议',
    prompt: '把这张图压缩到 500 KB 以内，长边不超过 1920，用 WebP 导出。',
  },
]

function copyText(text: string): void {
  void navigator.clipboard?.writeText(text).catch(() => {})
}

/**
 * The image editor's AI panel. The chrome, layout, model picker, skills, queue,
 * history and streaming behaviour are the same shared pieces the other editors
 * use; only the tool set (the image skill) is specific to this app.
 */
export function ImageAiPanel({
  onClose,
  host,
  preset,
  onPresetConsumed,
  filePath,
  onGenerateImage,
}: {
  onClose: () => void
  host: ImageSkillHost
  /** an instruction pushed from the ribbon (the AI preset buttons) */
  preset?: string | null
  onPresetConsumed?: () => void
  /** absolute path of the open image; chat history is keyed to it */
  filePath?: string | null
  /** open the local image-generation dialog (image interface only) */
  onGenerateImage?: () => void
}): React.JSX.Element {
  const voiceSettings = useVoiceSettings(VOICE_BRIDGE)
  const [prompt, setPrompt] = useState('')
  const [chat, setChat] = useState<ChatEntry[]>([])
  const [attachedSkills, setAttachedSkills] = useState<string[]>([])
  const attachedSkillsRef = useRef(attachedSkills)
  attachedSkillsRef.current = attachedSkills
  const [busy, setBusy] = useState(false)
  /** Synchronous start lock: held through settings/image/skill awaits before loop.run. */
  const runStartingRef = useRef(0)
  /** Incremented by Stop / a newer send; stale pre-run sends must not start or clear a newer lock. */
  const sendSeqRef = useRef(0)
  const msgQueue = useChatRunQueue<{ keepDraft?: boolean }>({
    busy,
    submit: (text, meta) => {
      const loop = loopRef.current
      if (!loop || loop.busy || runStartingRef.current) return false
      send(text, false, meta.keepDraft === true)
      return true
    },
  })
  const [copiedIdx, setCopiedIdx] = useState<number | null>(null)
  const [sessionUsage, setSessionUsage] = useState<AiTokenUsageView | undefined>(undefined)
  const [panelWidth, setPanelWidth] = useState(() =>
    clampAiPanelWidth(loadAiPanelWidth(PANEL_WIDTH_KEY) ?? AI_PANEL_WIDTH_DEFAULT),
  )
  const preferredWidthRef = useRef(loadAiPanelWidth(PANEL_WIDTH_KEY) ?? AI_PANEL_WIDTH_DEFAULT)
  const [resizing, setResizing] = useState(false)
  const asideRef = useRef<HTMLElement>(null)
  const chatRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLTextAreaElement | null>(null)
  const stickToBottomRef = useRef(true)
  const loopRef = useRef<AgentLoop | null>(null)
  const decideToolRef = useRef<ReturnType<typeof createImageDecideSkill> | null>(null)
  const preRouteAllowedRef = useRef(false)
  const decisionUnavailableRef = useRef(false)
  const quickAllowedRef = useRef(false)
  const hostRef = useRef(host)
  hostRef.current = host
  const settingsRef = useRef<AiSettings | null>(null)
  const segTextRef = useRef('')
  const runTextsRef = useRef<string[]>([])
  const runToolsRef = useRef<ToolActivity[]>([])
  const runUsageRef = useRef<AiTokenUsageView | undefined>(undefined)
  const chatIdsRef = useRef<{ projectId: string; chatId: string } | null>(null)
  const memoryFallbackRef = useRef<string | null>(null)
  if (!memoryFallbackRef.current) memoryFallbackRef.current = `unsaved-${Date.now()}`

  const chatStore = () => window.projectApi

  const persistMessage = (
    role: 'user' | 'assistant',
    text: string,
    tools?: ToolActivity[],
  ): void => {
    const ids = chatIdsRef.current
    const store = chatStore()
    if (!ids || !store || (!text && !tools?.length)) return
    void store
      .appendChat({
        projectId: ids.projectId,
        chatId: ids.chatId,
        role,
        text,
        ...(tools && tools.length > 0
          ? {
              tools: tools.map((tool) => ({
                name: tool.name,
                summary: tool.summary,
                isError: tool.isError,
                output: tool.output,
              })),
            }
          : {}),
      })
      .catch(() => {
        /* history writes are best-effort */
      })
  }

  const persistRun = (): void => {
    const texts = [...runTextsRef.current, segTextRef.current].filter(Boolean)
    const tools = runToolsRef.current
    segTextRef.current = ''
    runTextsRef.current = []
    runToolsRef.current = []
    if (texts.length > 0 || tools.length > 0) {
      persistMessage('assistant', texts.join('\n\n'), tools)
    }
  }

  // The .ai-dock wrapper owns the animated width; it follows the resized panel.
  useEffect(() => {
    const dock = asideRef.current?.closest('.ai-dock') as HTMLElement | null
    dock?.style.setProperty('--ai-panel-width', `${panelWidth}px`)
  }, [panelWidth])

  useEffect(() => {
    const off = window.imageApi?.onAiSettingsChanged?.(() => {
      resetDecisionRouteState()
      void window.imageApi?.getAiSettings?.().then((next) => {
        if (next) settingsRef.current = next as AiSettings
      })
    })
    void window.imageApi?.getAiSettings?.().then((next) => {
      if (next) settingsRef.current = next as AiSettings
    })
    return off ?? undefined
  }, [])

  // Restore this image's saved chat transcript once on mount.
  useEffect(() => {
    const store = chatStore()
    if (!store) return
    const tempChatId = `unsaved-${Date.now()}`
    void store
      .resolveChat({ filePath: filePath || null, tempChatId })
      .then((ids) => {
        chatIdsRef.current = ids
        return store.loadChat({ projectId: ids.projectId, chatId: ids.chatId, limit: 200 })
      })
      .then((messages) => {
        if (messages.length === 0) return
        setChat((prev) => [
          ...messages.map((message) => ({
            role: message.role,
            text: message.text,
            ...(message.tools?.length
              ? {
                  tools: message.tools.map((tool) => ({
                    name: tool.name,
                    summary: tool.summary,
                    isError: tool.isError,
                    output: tool.output,
                  })),
                }
              : {}),
          })),
          ...prev,
        ])
        loopRef.current?.restore(messages.map((m) => ({ role: m.role, text: m.text })))
      })
      .catch(() => {
        /* history load failures are silent */
      })
    // mount-only, like the other editors
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const patchLast = (
    patch: Partial<ChatEntry> | ((last: ChatEntry) => Partial<ChatEntry>),
  ): void => {
    setChat((prev) => {
      const next = [...prev]
      const last = next[next.length - 1]
      if (!last || last.role !== 'assistant') return prev
      next[next.length - 1] = { ...last, ...(typeof patch === 'function' ? patch(last) : patch) }
      return next
    })
  }

  // The loop is built once; mutable values are read through refs.
  if (!decideToolRef.current) {
    decideToolRef.current = createImageDecideSkill({
      enabled: () => settingsRef.current?.localLlm?.decision?.enabled === true,
      decisionShadow: () => settingsRef.current?.localLlm?.decision?.shadow === true,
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
  const memory = useAiMemory({
    appKey: 'image',
    scope: () => filePath || memoryFallbackRef.current,
    embed: () => {
      const embed = window.imageApi?.kbEmbedMemory
      if (typeof embed !== 'function') return null
      return async (texts, kind) => (await embed([...texts], kind)) ?? []
    },
    resetLoopState: () => loopRef.current?.restoreTaskState(null),
    latestTaskState: () => loopRef.current?.currentTaskState ?? null,
  })
  if (!loopRef.current) {
    const imageSkill = createImageSkill({
      describeDocument: () => hostRef.current.describeDocument(),
      adjust: (param, value) => hostRef.current.adjust(param, value),
      autoEnhance: () => hostRef.current.autoEnhance(),
      filter: (preset, strength) => hostRef.current.filter(preset, strength),
      crop: (rect) => hostRef.current.crop(rect),
      rotate: (degrees) => hostRef.current.rotate(degrees),
      flip: (axis) => hostRef.current.flip(axis),
      resize: (width, height) => hostRef.current.resize(width, height),
      canvas: (width, height, anchor, fill) => hostRef.current.canvas(width, height, anchor, fill),
      cutout: (tolerance) => hostRef.current.cutout(tolerance),
      exportImage: (format, quality, maxSide) =>
        hostRef.current.exportImage(format, quality, maxSide),
      undo: () => hostRef.current.undo(),
      redo: () => hostRef.current.redo(),
      reset: () => hostRef.current.reset(),
      info: () => hostRef.current.info(),
      runCommand: (id) => hostRef.current.runCommand(id),
      commandIds: () => hostRef.current.commandIds(),
      newCanvas: (request) => hostRef.current.newCanvas(request),
      layers: () => hostRef.current.layers(),
      layerCommand: (action, options) => hostRef.current.layerCommand(action, options),
      layerState: (options) => hostRef.current.layerState(options),
      generate: (request) => hostRef.current.generate(request),
      decisionEnabled: () =>
        settingsRef.current?.localLlm?.decision?.enabled === true &&
        !decisionUnavailableRef.current,
    })
    const loopSkill = withDecideTool(
      imageSkill,
      () => decideToolRef.current,
      () =>
        settingsRef.current?.localLlm?.decision?.enabled === true &&
        !decisionUnavailableRef.current,
    )
    const transport = createIpcTransport<AiSettings>({
      onStream: (listener) => window.imageApi.onAiStream(listener as (chunk: unknown) => void),
      start: (request) => window.imageApi.aiStream(request),
      cancel: (requestId) => void window.imageApi.aiStreamCancel(requestId),
      getSettings: () => settingsRef.current as AiSettings,
      unknownErrorText: () => 'AI 请求失败，请检查模型设置',
      timeoutErrorText: () => 'AI 请求超时',
    })
    loopRef.current = new AgentLoop({
      transport,
      skill: loopSkill,
      taskStateContext: true,
      includeTaskState: (instruction, state) =>
        state.status === 'partial' || memory.shouldRecallTaskMemory(instruction),
      recallContext: memory.recallContext,
      preRoute: async (instruction, signal, captureSnapshot) => {
        decisionUnavailableRef.current = false
        const decision = settingsRef.current?.localLlm?.decision
        const context = { hasImage: true }
        const outcome = await preRouteEditorTurn({
          app: 'image',
          intent: instruction,
          context,
          tool: decideToolRef.current,
          quickAllowed: quickAllowedRef.current,
          routeAllowed: preRouteAllowedRef.current,
          shadow: decision?.enabled === true && decision?.shadow === true,
          enabled: decision?.enabled === true,
          transport,
          candidates: candidateSkills('image', context),
          ...(signal ? { signal } : {}),
          ...(captureSnapshot ? { captureSnapshot } : {}),
        })
        decisionUnavailableRef.current = outcome.decisionUnavailable
        return outcome.result
      },
      events: {
        onTaskState: (state) => memory.onTaskState(state),
        onRequestMetrics: (metrics) => memory.onRequestMetrics(metrics),
        onText: (text) => {
          segTextRef.current = text
          patchLast({ text })
        },
        onToolExecuted: ({ call, execution }) => {
          const tool: ToolActivity = {
            name: call.name,
            summary: execution.summary,
            isError: execution.isError,
            output: execution.output?.slice(0, 2000),
          }
          runToolsRef.current.push(tool)
          patchLast((last) => ({ tools: [...(last.tools ?? []), tool] }))
        },
        onTurnEnd: () => {
          runTextsRef.current.push(segTextRef.current)
          segTextRef.current = ''
          patchLast({ streaming: false })
          setChat((prev) => [...prev, { role: 'assistant', text: '', streaming: true }])
        },
        onUsage: (usage) => {
          runUsageRef.current = addTokenUsage(runUsageRef.current, usage)
          setSessionUsage((prev) => addTokenUsage(prev, usage))
          patchLast({ usage: runUsageRef.current })
        },
        onDone: ({ text, cancelled, turnLimit, truncated }) => {
          const base = turnLimit
            ? [text, '已达到本轮工具调用上限，回答可能不完整。'].filter(Boolean).join('\n\n')
            : text || (cancelled ? '已停止。' : '')
          const final = truncated
            ? [base, '回答因长度限制被截断。'].filter(Boolean).join('\n\n')
            : base
          if (cancelled) {
            segTextRef.current = ''
            runTextsRef.current = []
            runToolsRef.current = []
          } else {
            segTextRef.current = final || segTextRef.current
            persistRun()
          }
          patchLast((last) => ({
            streaming: false,
            text: final || (last.tools?.length ? last.text : '（模型没有返回内容）'),
          }))
          setBusy(false)
        },
        onError: (error) => {
          setChat((prev) => {
            const next = [...prev]
            for (let i = next.length - 1; i >= 0; i--) {
              const entry = next[i]!
              if (entry.role === 'user') {
                next[i] = { ...entry, undelivered: true }
                break
              }
            }
            const last = next.at(-1)
            if (last?.role === 'assistant') {
              next[next.length - 1] = { ...last, streaming: false, text: error, isError: true }
            }
            return next
          })
          setBusy(false)
        },
      },
    })
  }

  useEffect(() => {
    if (stickToBottomRef.current) {
      chatRef.current?.scrollTo({ top: chatRef.current.scrollHeight })
    }
  }, [chat, busy])

  const onChatScroll = (): void => {
    const el = chatRef.current
    if (!el) return
    stickToBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48
  }

  const send = (text: string, attachSkills = false, keepDraft = false): void => {
    const instruction = text.trim()
    const loop = loopRef.current
    if (!instruction || !loop || loop.busy || runStartingRef.current) return
    const seq = ++sendSeqRef.current
    runStartingRef.current = seq
    stickToBottomRef.current = true
    const sentSkills = attachSkills ? attachedSkillsRef.current : []
    if (sentSkills.length > 0) setAttachedSkills([])
    persistMessage('user', instruction)
    segTextRef.current = ''
    runTextsRef.current = []
    runToolsRef.current = []
    runUsageRef.current = undefined
    setChat((prev) => [
      ...prev,
      {
        role: 'user',
        text: instruction,
        ...(sentSkills.length > 0 ? { skills: sentSkills } : {}),
      },
      { role: 'assistant', text: '', streaming: true },
    ])
    if (!keepDraft) setPrompt('')
    setBusy(true)
    void (async () => {
      try {
        const settings = (await window.imageApi.getAiSettings?.()) as AiSettings | undefined
        if (sendSeqRef.current !== seq) {
          if (runStartingRef.current === seq) runStartingRef.current = 0
          return
        }
        if (!settings) {
          if (runStartingRef.current === seq) runStartingRef.current = 0
          patchLast({
            streaming: false,
            isError: true,
            text: '请先在设置里配置 AI 模型（BYOK）。',
          })
          setBusy(false)
          return
        }
        settingsRef.current = settings
        preRouteAllowedRef.current = preRouteAllowed({
          enabled: settings.localLlm?.decision?.enabled === true,
          skills: sentSkills.length,
        })
        quickAllowedRef.current = preRouteQuickAllowed({
          shadow: settingsRef.current?.localLlm?.decision?.enabled === true && settingsRef.current?.localLlm?.decision?.shadow === true,
          skills: sentSkills.length,
        })
        const withSkills = await withSkillBodies(instruction, sentSkills)
        if (sendSeqRef.current !== seq) {
          if (runStartingRef.current === seq) runStartingRef.current = 0
          return
        }
        if (runStartingRef.current === seq) runStartingRef.current = 0
        await loop.run(withSkills)
      } catch (error) {
        if (runStartingRef.current === seq) runStartingRef.current = 0
        if (sendSeqRef.current !== seq) return
        patchLast({
          streaming: false,
          text: error instanceof Error ? error.message : String(error),
          isError: true,
        })
        setBusy(false)
      }
    })()
  }

  const stop = (): void => {
    msgQueue.hold()
    const loop = loopRef.current
    const pending = !loop?.busy && runStartingRef.current !== 0
    sendSeqRef.current++
    if (!loop?.busy) runStartingRef.current = 0
    loop?.cancel()
    if (pending) {
      setBusy(false)
      patchLast({ streaming: false })
    }
  }

  /** stop the run in flight (if any) and start the chosen queued message next */
  const sendQueuedNow = (id: string): void => {
    stop()
    msgQueue.sendNow(id)
  }

  const enqueueDraft = (): void => {
    const text = prompt.trim()
    if (!text) return
    msgQueue.enqueue(text, {})
    setPrompt('')
  }

  const withSkillBodies = async (instruction: string, names: readonly string[]) => {
    if (names.length === 0) return instruction
    const bodies = await Promise.all(
      names.map(async (name) => {
        try {
          return { name, body: await window.imageApi.skillText(name) }
        } catch {
          return null
        }
      }),
    )
    return withAttachedSkills(
      instruction,
      bodies.filter((body): body is { name: string; body: string } => body !== null),
    )
  }

  const listSkillsForMenu = async () =>
    (await window.imageApi.skillsList()).map(({ name, description }) => ({ name, description }))
  const toggleSkill = (name: string) =>
    setAttachedSkills((prev) =>
      prev.includes(name) ? prev.filter((item) => item !== name) : [...prev, name],
    )

  // One-click AI actions from the ribbon; while a run is active the preset lands in the composer
  useEffect(() => {
    if (!preset) return
    onPresetConsumed?.()
    if (loopRef.current?.busy) setPrompt(preset)
    else send(preset)
    // run once per preset value
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [preset])

  // Re-derive the display width on window resize (max is 60% of the window)
  useEffect(() => {
    const onResize = (): void => setPanelWidth(clampAiPanelWidth(preferredWidthRef.current))
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  const resizeCleanupRef = useRef<(() => void) | null>(null)
  useEffect(() => () => resizeCleanupRef.current?.(), [])

  /** Drag the inner panel edge to resize from the selected window side. */
  const startResize = (e: ReactPointerEvent<HTMLDivElement>): void => {
    e.preventDefault()
    const resizer = e.currentTarget
    setResizing(true)
    document.body.style.cursor = 'col-resize'
    document.body.style.userSelect = 'none'
    const onMove = (ev: PointerEvent): void => {
      const w = clampAiPanelWidth(aiPanelWidthAtPointer(ev.clientX))
      preferredWidthRef.current = w
      setPanelWidth(w)
    }
    let done = false
    const cleanup = (): void => {
      if (done) return
      done = true
      resizeCleanupRef.current = null
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', cleanup)
      window.removeEventListener('pointercancel', cleanup)
      resizer.removeEventListener('lostpointercapture', cleanup)
      document.body.style.cursor = ''
      document.body.style.userSelect = ''
      setResizing(false)
      saveAiPanelWidth(PANEL_WIDTH_KEY, preferredWidthRef.current)
    }
    resizeCleanupRef.current = cleanup
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', cleanup)
    window.addEventListener('pointercancel', cleanup)
    resizer.addEventListener('lostpointercapture', cleanup)
    resizer.setPointerCapture(e.pointerId)
  }

  const startNewChat = (): void => {
    stop()
    loopRef.current?.reset()
    msgQueue.clear()
    setBusy(false)
    setChat([])
    setAttachedSkills([])
    setSessionUsage(undefined)
    segTextRef.current = ''
    runTextsRef.current = []
    runToolsRef.current = []
    runUsageRef.current = undefined
  }

  return (
    <aside
      ref={asideRef}
      className={`copilot${resizing ? ' ai-panel-resizing' : ''}`}
      style={{ width: '100%' }}
    >
      <div
        className="ai-panel-resizer"
        onPointerDown={startResize}
        role="separator"
        aria-orientation="vertical"
        aria-label="调整 AI 面板宽度"
      />
      <header className="ai-panel-header">
        <span className="ai-panel-title">
          <EasyOfficeMark size={22} />
          EasyOffice
        </span>
        <div className="ai-panel-header-actions">
          <AiMemoryControls
            lang={LANG}
            semanticMemory={memory.semanticMemory}
            onToggleSemanticMemory={memory.toggleSemanticMemory}
            onClearMemory={memory.clearMemory}
          />
          <AiPanelSideButton
            lang={LANG}
            onMove={async (side) =>
              (await window.imageApi.setAiPanelPrefs({ side })) as AiPanelPrefs
            }
          />
          {chat.length > 0 && (
            <button
              type="button"
              className="ai-header-btn"
              onClick={startNewChat}
              data-tip="新对话"
              aria-label="新对话"
            >
              <IconNewChat />
            </button>
          )}
          <button
            type="button"
            className="ai-header-btn ai-panel-collapse"
            onClick={onClose}
            data-tip="关闭 AI 面板"
            aria-label="关闭 AI 面板"
          >
            <IconCollapse />
          </button>
        </div>
      </header>

      <div className="ai-chat" ref={chatRef} onScroll={onChatScroll}>
        {chat.length === 0 && (
          <div className="ai-chat-empty">
            <div className="ai-chat-empty-title">让 AI 帮你处理这张图</div>
            <div className="ai-chat-empty-body">
              描述想要的修改，或询问这张图的问题。
              <br />
              也可以用本地生图模型生成一张新图片。
            </div>
            <div className="ai-starter-list">
              {STARTERS.map((starter) => (
                <button
                  key={starter.label}
                  type="button"
                  className="ai-starter"
                  onClick={() => {
                    setPrompt(starter.prompt)
                    inputRef.current?.focus()
                  }}
                >
                  {starter.label}
                </button>
              ))}
              {onGenerateImage && (
                <button type="button" className="ai-starter" onClick={onGenerateImage}>
                  本地生图…
                </button>
              )}
            </div>
          </div>
        )}
        {chat.map((entry, index) => {
          if (entry.role === 'user') {
            return (
              <div key={index} className="ai-msg ai-msg-user">
                {entry.skills && <AiSkillChips lang={LANG} names={entry.skills} />}
                <span dir="auto">{entry.text}</span>
                {entry.undelivered && (
                  <div className="ai-msg-undelivered">
                    上次请求未送达。
                    {!busy && (
                      <button
                        type="button"
                        className="ai-retry-btn"
                        onClick={() => send(entry.text)}
                      >
                        重试
                      </button>
                    )}
                  </div>
                )}
              </div>
            )
          }
          const hasTools = (entry.tools?.length ?? 0) > 0
          if (!entry.text && !entry.streaming && !hasTools) return null
          const nextEntry = chat[index + 1]
          const turnEnded = nextEntry ? nextEntry.role === 'user' : !busy
          const showToolbar =
            !entry.streaming && turnEnded && !!entry.text && !entry.isError && !entry.undelivered
          return (
            <div
              key={index}
              className={`ai-msg ai-msg-assistant${entry.isError ? ' ai-msg-error' : ''}${
                entry.streaming ? ' ai-msg-streaming' : ''
              }`}
            >
              {entry.usage && (
                <div className="ai-message-usage">
                  <AiUsageChip usage={entry.usage} lang={LANG} />
                </div>
              )}
              {!entry.text && entry.streaming ? (
                <span className="ai-typing-row">
                  <AiTypingIndicator label={hasTools ? '正在处理…' : '正在思考…'} />
                </span>
              ) : (
                entry.text && (
                  <div dir="auto">
                    <Markdown text={entry.text} />
                  </div>
                )
              )}
              {hasTools && <ToolChipList tools={entry.tools!} />}
              {showToolbar && (
                <div className="ai-msg-toolbar">
                  <button
                    type="button"
                    className="ai-msg-tool-btn"
                    onClick={() => {
                      copyText(entry.text)
                      setCopiedIdx(index)
                      window.setTimeout(
                        () => setCopiedIdx((current) => (current === index ? null : current)),
                        1200,
                      )
                    }}
                    aria-label="复制回复"
                    data-tip="复制回复"
                  >
                    {copiedIdx === index ? (
                      <svg
                        width="16"
                        height="16"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.8"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        aria-hidden
                      >
                        <polyline points="20 6 9 17 4 12" />
                      </svg>
                    ) : (
                      <svg width="16" height="16" viewBox="0 0 20 20" fill="none" aria-hidden>
                        <rect
                          x="6"
                          y="3"
                          width="10"
                          height="12"
                          rx="1.5"
                          stroke="currentColor"
                          strokeWidth="1.4"
                        />
                        <path
                          d="M4 6v10a1 1 0 0 0 1 1h8"
                          stroke="currentColor"
                          strokeWidth="1.4"
                          strokeLinecap="round"
                        />
                      </svg>
                    )}
                  </button>
                </div>
              )}
            </div>
          )
        })}
        {busy && chat.at(-1)?.role !== 'assistant' && (
          <AiTypingIndicator label={chat.at(-1)?.tools?.length ? '正在处理…' : '正在思考…'} />
        )}
      </div>

      <div className="ai-composer">
        <AiComposer
          queueStrip={
            <AiQueueStrip
              items={msgQueue.queued}
              labels={AI_QUEUE_LABELS[LANG]}
              onUpdate={msgQueue.update}
              onRemove={msgQueue.remove}
              onClear={msgQueue.clear}
              paused={msgQueue.paused}
              onTogglePause={msgQueue.togglePaused}
              onMove={msgQueue.move}
              onSendNow={sendQueuedNow}
            />
          }
          onQueue={enqueueDraft}
          queuePlaceholder={AI_QUEUE_LABELS[LANG].queuePlaceholder}
          voice={
            voiceSettings.enabled
              ? {
                  labels: AI_VOICE_LABELS[LANG],
                  autoStart: voiceSettings.autoStart,
                  continuous: voiceSettings.continuous,
                  idleSleepMin: voiceSettings.idleSleepMin,
                  loopbackSuppression: voiceSettings.loopbackSuppression,
                  transcribe: async (take) =>
                    (await window.imageApi?.voiceTranscribe?.(take)) as VoiceTranscribeResult,
                  onText: (text) => setPrompt((prev) => (prev ? `${prev} ${text}` : text)),
                  onCommand: (text) => {
                    msgQueue.enqueue(text, { keepDraft: true })
                  },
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
                    ? { sendAfterText: (text: string) => send(text, true) }
                    : {}),
                }
              : undefined
          }
          value={prompt}
          busy={busy}
          placeholder="描述想要的修改，或询问这张图"
          hintIdle="Enter 发送 · Shift+Enter 换行"
          hintBusy="正在处理…"
          sendLabel="发送"
          stopLabel="停止"
          iconOnly
          header={
            attachedSkills.length > 0 ? (
              <AiSkillChips lang={LANG} names={attachedSkills} onRemove={toggleSkill} />
            ) : undefined
          }
          footerStart={
            <>
              {onGenerateImage && (
                <button
                  type="button"
                  className="ai-gen-btn"
                  data-tip="本地生图（可设置大小）"
                  aria-label="本地生图（可设置大小）"
                  onClick={onGenerateImage}
                >
                  生图
                </button>
              )}
              <AiModelPicker bridge={MODEL_BRIDGE} lang={LANG} />
              <span
                title={
                  memory.lastRequestMetrics
                    ? formatRequestMetrics(memory.lastRequestMetrics)
                    : undefined
                }
              >
                {sessionUsage && <AiUsageChip usage={sessionUsage} session lang={LANG} />}
              </span>
              <AiSkillsMenu
                lang={LANG}
                listSkills={listSkillsForMenu}
                selected={attachedSkills}
                onToggle={toggleSkill}
                onManage={() => void window.imageApi.openSkillsSettings().catch(() => {})}
              />
            </>
          }
          sendIconEnabled={<img src={sendEnterOn} alt="" aria-hidden />}
          sendIconDisabled={<img src={sendEnterOff} alt="" aria-hidden />}
          stopIcon={<img src={sendStop} alt="" aria-hidden />}
          textareaRef={inputRef}
          onChange={setPrompt}
          onSend={() => send(prompt, true)}
          onStop={stop}
        />
      </div>
    </aside>
  )
}

function IconNewChat(): React.JSX.Element {
  return (
    <svg
      width="15"
      height="15"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.2"
      strokeLinecap="round"
      aria-hidden
    >
      <path
        d="M13.5 7.2v-3A1.7 1.7 0 0 0 11.8 2.5H4.2a1.7 1.7 0 0 0-1.7 1.7v6.1a1.7 1.7 0 0 0 1.7 1.7h1.1v2l2.6-2h1.3"
        strokeLinejoin="round"
      />
      <path d="M12.2 9.4v4M10.2 11.4h4" />
    </svg>
  )
}

function IconCollapse(): React.JSX.Element {
  return (
    <svg
      width="15"
      height="15"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.2"
      strokeLinecap="round"
      aria-hidden
    >
      <rect x="1.5" y="2.5" width="13" height="11" rx="1" />
      <path d="M5.5 2.5v11" />
      <path d="M12.5 8H8.1M9.8 5.9 7.7 8l2.1 2.1" strokeWidth="1.3" strokeLinejoin="round" />
    </svg>
  )
}

/** EasyOffice AI mark (rounded-square sparkle badge), inline for crisp rendering */
export function EasyOfficeMark({ size = 18 }: { size?: number }): React.JSX.Element {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 130 130"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden
    >
      <rect x="8" y="8" width="114" height="114" rx="26" stroke="currentColor" strokeWidth="11" />
      <path
        d="M43 36V94M43 36H90M43 65H79M43 94H90"
        stroke="currentColor"
        strokeWidth="12"
        strokeLinecap="square"
      />
    </svg>
  )
}

function StepIcon({ status }: { status: 'running' | 'done' | 'error' }): React.JSX.Element {
  if (status === 'running') {
    return (
      <svg
        viewBox="0 0 24 24"
        width="14"
        height="14"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden
      >
        <path d="M6.5 3.5h11M6.5 20.5h11M8 3.5v3.2c0 2.6 4 4.2 4 5.3 0 1.1 4 2.7 4 5.3v3.2M16 3.5v3.2c0 2.6-4 4.2-4 5.3 0 1.1-4 2.7-4 5.3v3.2" />
      </svg>
    )
  }
  if (status === 'error') {
    return (
      <svg
        viewBox="0 0 24 24"
        width="14"
        height="14"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden
      >
        <circle cx="12" cy="12" r="9" />
        <path d="m9.2 9.2 5.6 5.6M14.8 9.2l-5.6 5.6" />
      </svg>
    )
  }
  return (
    <svg
      viewBox="0 0 24 24"
      width="14"
      height="14"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <circle cx="12" cy="12" r="9" />
      <path d="m8.5 12.4 2.4 2.4 4.6-5" />
    </svg>
  )
}

function ToolChipList({ tools }: { tools: ToolActivity[] }): React.JSX.Element {
  const [expanded, setExpanded] = useState<Set<number>>(new Set())
  const [userOpen, setUserOpen] = useState<boolean | null>(null)
  const toggle = (index: number): void => {
    setExpanded((prev) => {
      const next = new Set(prev)
      if (next.has(index)) next.delete(index)
      else next.add(index)
      return next
    })
  }
  const open = userOpen ?? false
  return (
    <div className="ai-work-group">
      <button
        type="button"
        className="ai-work-group-summary"
        aria-expanded={open}
        onClick={() => setUserOpen(!open)}
      >
        <span className="ai-work-group-label">已完成 {tools.length} 步</span>
        <span className={`ai-tool-chip-caret${open ? ' open' : ''}`} aria-hidden>
          ›
        </span>
      </button>
      <div className={`ai-work-group-body${open ? ' open' : ''}`}>
        <div className="ai-work-group-body-inner">
          {tools.map((tool, index) => {
            const hasOutput = !!tool.output
            const isOpen = expanded.has(index)
            const stepStatus = tool.isError ? 'error' : 'done'
            return (
              <div key={index} className="ai-step-row">
                <span className={`ai-step-icon ${stepStatus}`} aria-hidden>
                  <StepIcon status={stepStatus} />
                </span>
                <div className="ai-step-content">
                  {hasOutput ? (
                    <button
                      type="button"
                      className="ai-step-title clickable"
                      data-tip={tool.name}
                      aria-expanded={isOpen}
                      onClick={() => toggle(index)}
                    >
                      {tool.summary}
                    </button>
                  ) : (
                    <span className="ai-step-title" data-tip={tool.name}>
                      {tool.summary}
                    </span>
                  )}
                  {hasOutput && isOpen && (
                    <div className="ai-step-detail">
                      <div className="ai-tool-output">
                        <div className="ai-tool-output-pre">{tool.output}</div>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            )
          })}
        </div>
      </div>
    </div>
  )
}
