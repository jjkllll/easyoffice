import { afterEach, describe, expect, it } from 'vitest'
import {
  AgentLoop,
  DECISION_ROUTE_COOLDOWN_MS,
  preRouteWithDecision,
  preRouteDecision,
  resetDecisionRouteState,
  type AgentMessage,
  type AgentSkill,
  type AgentStreamCallbacks,
  type AgentTransport,
  type PreRouteExecution,
} from '../src'

function makeTransport() {
  const requests: Array<{ messages: AgentMessage[] }> = []
  const transport: AgentTransport = {
    stream(request, cb: AgentStreamCallbacks) {
      requests.push({ messages: request.messages })
      queueMicrotask(() => {
        cb.onDelta('LLM reply')
        cb.onDone()
      })
      return { cancel: () => queueMicrotask(() => cb.onDone()) }
    },
  }
  return { transport, requests }
}

function makeSkill(): AgentSkill {
  return {
    id: 'test',
    systemPrompt: 'system',
    tools: [{ name: 'decide', description: 'd', inputSchema: { type: 'object' } }],
    buildContext: () => '',
    executeTool: () => ({ output: 'ok', summary: 'done' }),
  }
}

const flush = () => new Promise((r) => setTimeout(r, 0))

describe('AgentLoop pre-route', () => {
  it('finishes without the transport when the pre-route handles the request', async () => {
    const { transport, requests } = makeTransport()
    const toolEvents: string[] = []
    const done: Array<{ text: string; cancelled: boolean }> = []
    const loop = new AgentLoop({
      transport,
      skill: makeSkill(),
      captureSnapshot: () => ({ before: true }),
      preRoute: (instruction, _signal, capture): PreRouteExecution => {
        const snapshotBefore = capture?.()
        expect(instruction).toBe('把标题放大一档')
        return {
          output: '已执行：把 1 级标题放大一档',
          summary: '设置字号',
          mutated: true,
          snapshotBefore,
        }
      },
      events: {
        onToolStart: (call) => toolEvents.push(`start:${call.name}`),
        onToolExecuted: (e) =>
          toolEvents.push(
            `done:${e.execution.mutated ? 'mutated' : 'read'}:${e.snapshotBefore ? 'snap' : 'nosnap'}`,
          ),
        onDone: (r) => done.push({ text: r.text, cancelled: r.cancelled }),
      },
    })
    loop.run('把标题放大一档')
    await flush()
    expect(requests).toHaveLength(0)
    expect(toolEvents).toEqual(['start:decide', 'done:mutated:snap'])
    expect(done).toEqual([{ text: '已执行：把 1 级标题放大一档', cancelled: false }])
    expect(loop.messages.map((m) => m.role)).toEqual(['user', 'assistant'])
  })

  it('propagates the silent flag for a deterministic simple command', async () => {
    const { transport, requests } = makeTransport()
    let silent: boolean | undefined
    const loop = new AgentLoop({
      transport,
      skill: makeSkill(),
      preRoute: () => ({ output: '已执行', summary: 'done', mutated: true, silent: true }),
      events: { onDone: (result) => { silent = result.silent } },
    })
    loop.run('所有小标题取消加粗')
    await flush()
    expect(requests).toHaveLength(0)
    expect(silent).toBe(true)
  })

  it('falls through to the transport when the pre-route returns null', async () => {
    const { transport, requests } = makeTransport()
    const done: string[] = []
    const loop = new AgentLoop({
      transport,
      skill: makeSkill(),
      preRoute: () => null,
      events: { onDone: (r) => done.push(r.text) },
    })
    loop.run('写一段说明')
    await flush()
    expect(requests).toHaveLength(1)
    expect(done).toEqual(['LLM reply'])
  })
})

describe('preRouteWithDecision availability gate', () => {
  afterEach(() => {
    delete (globalThis as { localModels?: unknown }).localModels
  })

  it('does not route when the decision model is not ready', async () => {
    let routed = 0
    ;(globalThis as { localModels?: unknown }).localModels = {
      decisionReady: async () => false,
      route: async () => {
        routed++
        return {
          outcome: 'skill',
          reason: 'ok',
          skill: { id: 'x', label: 'X' },
          confidence: 0.9,
          alternatives: [],
          latencyMs: 1,
        }
      },
    }
    const result = await preRouteDecision({ app: 'docs', intent: 'x' })
    expect(result).toBeNull()
    expect(routed).toBe(0)
  })

  it('executes a confident skill and captures the snapshot before mutation', async () => {
    ;(globalThis as { localModels?: unknown }).localModels = {
      decisionReady: async () => true,
      route: async () => ({
        outcome: 'skill',
        reason: 'ok',
        skill: { id: 'docs.set-size', label: '设置字号' },
        confidence: 0.9,
        alternatives: [],
        latencyMs: 1,
      }),
    }
    const result = await preRouteWithDecision({
      app: 'docs',
      intent: '把标题放大一档',
      tool: {
        executeIntent: async () => ({
          output: '已执行',
          summary: '设置字号',
          mutated: true,
          handled: true,
        }),
      },
      captureSnapshot: () => ({ before: true }),
    })
    expect(result).toEqual({
      output: '已执行',
      summary: '设置字号',
      mutated: true,
      snapshotBefore: { before: true },
    })
  })

  it('shadow mode records the route with shadow:true and never executes', async () => {
    const calls: Array<{ shadow?: boolean; intent: string }> = []
    ;(globalThis as { localModels?: unknown }).localModels = {
      decisionReady: async () => true,
      route: async (input: { shadow?: boolean; intent: string }) => {
        calls.push(input)
        return {
          outcome: 'skill',
          reason: 'ok',
          skill: { id: 'docs.set-size', label: '设置字号' },
          confidence: 0.9,
          alternatives: [],
          latencyMs: 1,
        }
      },
    }
    let executed = 0
    const result = await preRouteWithDecision({
      app: 'docs',
      intent: '把标题放大一档',
      shadow: true,
      tool: {
        executeIntent: async () => {
          executed++
          return { output: 'x', summary: 'x', handled: true }
        },
      },
    })
    await flush()
    expect(result).toBeNull()
    expect(executed).toBe(0)
    expect(calls).toEqual([{ app: 'docs', intent: '把标题放大一档', shadow: true }])
  })

  it('times out and never executes a late route', async () => {
    let executed = 0
    let release: (() => void) | undefined
    ;(globalThis as { localModels?: unknown }).localModels = {
      decisionReady: async () => true,
      route: () =>
        new Promise((resolve) => {
          release = () =>
            resolve({
              outcome: 'skill',
              reason: 'late',
              skill: { id: 'docs.set-size', label: '设置字号' },
              confidence: 0.9,
              alternatives: [],
              latencyMs: 1,
            })
        }),
    }
    const result = await preRouteWithDecision({
      app: 'docs',
      intent: '把标题放大一档',
      timeoutMs: 15,
      tool: {
        executeIntent: async () => {
          executed++
          return { output: 'x', summary: 'x', handled: true }
        },
      },
    })
    release?.()
    await flush()
    expect(result).toBeNull()
    expect(executed).toBe(0)
  })

  it('skips the local route during cooldown after a timeout', async () => {
    resetDecisionRouteState()
    let calls = 0
    ;(globalThis as { localModels?: unknown }).localModels = {
      decisionReady: async () => true,
      route: () => {
        calls++
        return new Promise(() => {}) // never resolves (slow CPU decision model)
      },
    }
    const first = await preRouteDecision({ app: 'docs', intent: '把标题放大', timeoutMs: 10 })
    const second = await preRouteDecision({ app: 'docs', intent: '把标题放大', timeoutMs: 10 })
    expect(first).toBeNull()
    expect(second).toBeNull()
    expect(calls).toBe(1)
    expect(DECISION_ROUTE_COOLDOWN_MS).toBeGreaterThan(0)
    resetDecisionRouteState()
  })

  it('cancels the main-process route when the automatic wait times out', async () => {
    resetDecisionRouteState()
    const cancelled: string[] = []
    let requestId: string | undefined
    ;(globalThis as { localModels?: unknown }).localModels = {
      decisionReady: async () => true,
      route: (input: { requestId?: string }) => {
        requestId = input.requestId
        return new Promise(() => {})
      },
      cancelRoute: (id: string) => {
        cancelled.push(id)
      },
    }
    const result = await preRouteDecision({ app: 'docs', intent: 'x', timeoutMs: 10 })
    expect(result).toBeNull()
    expect(requestId).toBeTruthy()
    expect(cancelled).toEqual([requestId])
    resetDecisionRouteState()
  })

  it('skips shadow routes during the cooldown and never stacks them', async () => {
    resetDecisionRouteState()
    let calls = 0
    ;(globalThis as { localModels?: unknown }).localModels = {
      decisionReady: async () => true,
      route: () => {
        calls++
        return new Promise(() => {})
      },
    }
    await preRouteDecision({ app: 'docs', intent: 'x', timeoutMs: 10 })
    await preRouteDecision({ app: 'docs', intent: 'x', shadow: true, timeoutMs: 10 })
    await flush()
    expect(calls).toBe(1)
    resetDecisionRouteState()
  })
})
