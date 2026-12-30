// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import {
  dismissModelSetup,
  ensureModelSetup,
  subscribeModelSetup,
  type ModelSetupState,
} from '../src/renderer/src/model-auto-setup'

describe('first-launch model setup', () => {
  afterEach(() => {
    dismissModelSetup()
    delete (globalThis as { localModels?: unknown }).localModels
    delete (window as unknown as { aiOffice?: unknown }).aiOffice
  })

  it('downloads the 0.8B decision model and embedding model, then enables both auto-starts', async () => {
    let decisionInstalled = false
    let embeddingInstalled = false
    const downloads: string[] = []
    const progressHandlers = new Set<(event: Record<string, unknown>) => void>()
    const started: Array<{ modelId: string; role?: string; context?: number }> = []
    const autoStartFlags: boolean[] = []
    const kbPatches: Array<Record<string, unknown>> = []
    const persisted = {
      settings: {
        provider: 'openai',
        providers: {},
        gskToolsEnabled: true,
      } as Record<string, unknown>,
      kb: { embedding: { provider: 'local-llama', autoStart: false } } as Record<string, unknown>,
    }

    const emit = (event: Record<string, unknown>): void => {
      for (const handler of progressHandlers) handler(event)
    }
    const bridge = {
      installed: async () =>
        decisionInstalled
          ? [{ id: 'kev-0.8b-q8', label: 'Kev-0.8B', sizeGB: 0.76, decisionCapable: true }]
          : [],
      catalog: async () => ({
        updatedAt: '',
        llm: [],
        decision: [
          { id: 'kev-0.8b-q8', label: 'Kev-0.8B', installable: true },
          { id: 'kev-4b-q4km', label: 'Kev-4B', installable: true },
        ],
      }),
      download: async (modelId: string) => {
        downloads.push('decision:' + modelId)
        emit({ modelId, phase: 'resolving', received: 0, total: 0 })
        emit({ modelId, phase: 'downloading', received: 100, total: 200 })
        emit({ modelId, phase: 'done', received: 200, total: 200 })
        decisionInstalled = true
        return { ok: true }
      },
      onProgress: (handler: (event: Record<string, unknown>) => void) => {
        progressHandlers.add(handler)
        return () => { progressHandlers.delete(handler) }
      },
      downloadState: async () => null,
      setDecisionAutoStart: async (enabled: boolean) => {
        autoStartFlags.push(enabled)
        return enabled
      },
      runtimeStatus: async () => ({ roles: [] as string[] }),
      startRuntime: async (input: { modelId: string; role?: string; context?: number }) => {
        started.push(input)
        return input
      },
    }
    const office = {
      getAiSettings: async () => structuredClone(persisted.settings),
      setAiSettings: async (next: Record<string, unknown>) => {
        persisted.settings = structuredClone(next)
      },
      kbGetSettings: async () => structuredClone(persisted.kb),
      kbStatus: async () => ({
        syncing: false,
        embedding: false,
        embeddingState: 'idle',
        profile: null,
        model: {
          id: 'qwen3-embedding-0.6b-q8',
          label: 'Qwen3 Embedding 0.6B',
          installed: embeddingInstalled,
          weightGB: 0.6,
          dims: 1024,
        },
        download: null,
        lastError: '',
        sharing: false,
        discovering: false,
        addresses: [],
        peers: [],
      }),
      kbSetSettings: async (patch: { embedding?: Record<string, unknown> }) => {
        kbPatches.push(patch)
        persisted.kb = {
          ...persisted.kb,
          embedding: { ...(persisted.kb.embedding as object), ...(patch.embedding ?? {}) },
        }
        return structuredClone(persisted.kb)
      },
      kbInstallEmbeddingModel: async () => {
        downloads.push('embedding')
        embeddingInstalled = true
        return { ok: true }
      },
    }
    ;(globalThis as { localModels?: unknown }).localModels = bridge
    ;(window as unknown as { aiOffice?: unknown }).aiOffice = office

    const states: ModelSetupState[] = []
    const off = subscribeModelSetup((next) => states.push(next))
    try {
      await ensureModelSetup()
    } finally {
      off()
    }

    expect(downloads).toEqual(['decision:kev-0.8b-q8', 'embedding'])
    const decision = (
      persisted.settings as {
        localLlm?: { decision?: { enabled?: boolean; modelId?: string } }
      }
    ).localLlm?.decision
    expect(decision).toMatchObject({ enabled: true, modelId: 'kev-0.8b-q8' })
    expect(autoStartFlags).toEqual([true])
    expect(kbPatches).toEqual([{ embedding: { autoStart: true } }])
    expect((persisted.kb.embedding as { autoStart?: boolean }).autoStart).toBe(true)
    expect(started).toEqual([{ modelId: 'kev-0.8b-q8', role: 'decision', context: 8_192 }])

    const finalState = states.at(-1)!
    expect(finalState.visible).toBe(true)
    expect(finalState.rows.map((row) => [row.key, row.phase])).toEqual([
      ['decision', 'done'],
      ['embedding', 'done'],
    ])
  })
})