import { useRef, useState } from 'react'
import {
  createRequestMetrics,
  createTaskMemory,
  type AgentRequestMetrics,
  type TaskEmbeddingFn,
  type TaskState,
} from '@easyoffice/agent-core'

export interface UseAiMemoryOptions {
  readonly appKey: string
  /** document/file scope; kept stable for an unsaved document */
  readonly scope: () => string | null | undefined
  /** optional local embedding provider; absent = lexical-only task memory */
  readonly embed?: () => TaskEmbeddingFn | null | undefined
  /** clear the loop's in-memory latest task state as well as local storage */
  readonly resetLoopState?: () => void
  readonly latestTaskState?: () => TaskState | null | undefined
}

/** Per-panel semantic-memory preference, task memory persistence and request metrics. */
export function useAiMemory(options: UseAiMemoryOptions) {
  const optionsRef = useRef(options)
  optionsRef.current = options
  const taskMemoryRef = useRef(createTaskMemory(options.appKey))
  const metricsRef = useRef(createRequestMetrics(options.appKey))
  const preferenceKey = `easyoffice.${options.appKey}.semanticMemory`
  const [semanticMemory, setSemanticMemory] = useState(() => {
    try {
      return window.localStorage.getItem(preferenceKey) !== 'off'
    } catch {
      return true
    }
  })
  const semanticMemoryRef = useRef(semanticMemory)
  semanticMemoryRef.current = semanticMemory
  const [lastRequestMetrics, setLastRequestMetrics] = useState<AgentRequestMetrics | null>(null)

  const toggleSemanticMemory = (): void => {
    setSemanticMemory((previous) => {
      const next = !previous
      try {
        window.localStorage.setItem(preferenceKey, next ? 'on' : 'off')
      } catch {
        // preference is best-effort
      }
      return next
    })
  }

  const clearMemory = (): void => {
    optionsRef.current.resetLoopState?.()
    setLastRequestMetrics(null)
    const scope = optionsRef.current.scope()
    try {
      taskMemoryRef.current.clearStoredTaskMemory(window.localStorage, scope)
      metricsRef.current.clear(window.localStorage, scope)
    } catch {
      // local task records are best-effort
    }
  }

  const onTaskState = (state: TaskState): void => {
    try {
      taskMemoryRef.current.rememberTaskState(window.localStorage, optionsRef.current.scope(), state)
    } catch {
      // local task records are best-effort
    }
  }

  const onRequestMetrics = (metrics: AgentRequestMetrics): void => {
    setLastRequestMetrics(metrics)
    try {
      metricsRef.current.record(window.localStorage, optionsRef.current.scope(), metrics)
    } catch {
      // metrics are diagnostic only
    }
  }

  const recallContext = async (instruction: string): Promise<string> => {
    try {
      const embed = semanticMemoryRef.current ? optionsRef.current.embed?.() ?? null : null
      return await taskMemoryRef.current.recallTaskMemoryWithSemantic(
        window.localStorage,
        optionsRef.current.scope(),
        instruction,
        embed,
        optionsRef.current.latestTaskState?.() ?? null,
      )
    } catch {
      return ''
    }
  }

  const readStoredTaskState = (): TaskState | null => {
    try {
      return taskMemoryRef.current.readStoredTaskState(
        window.localStorage,
        optionsRef.current.scope(),
      )
    } catch {
      return null
    }
  }

  return {
    semanticMemory,
    semanticMemoryRef,
    toggleSemanticMemory,
    lastRequestMetrics,
    clearMemory,
    recallContext,
    onTaskState,
    onRequestMetrics,
    readStoredTaskState,
    shouldRecallTaskMemory: taskMemoryRef.current.shouldRecallTaskMemory,
  }
}
