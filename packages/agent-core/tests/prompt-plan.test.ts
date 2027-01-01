import { afterEach, describe, expect, it } from 'vitest'
import {
  AgentLoop,
  normalizePromptPlan,
  preRouteAssess,
  preRoutePlan,
  resetDecisionRouteState,
  type AgentSkill,
  type AgentStreamRequest,
  type AgentTransport,
  type PromptPlan,
} from '../src'

function captureTransport(): { transport: AgentTransport; requests: AgentStreamRequest[] } {
  const requests: AgentStreamRequest[] = []
  const transport: AgentTransport = {
    stream(request, cb) {
      requests.push(request)
      queueMicrotask(() => {
        cb.onDelta('reply')
        cb.onDone()
      })
      return { cancel: () => queueMicrotask(() => cb.onDone()) }
    },
  }
  return { transport, requests }
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

function makeSkill(buildContext: () => string): AgentSkill {
  return {
    id: 'docs',
    systemPrompt: 'DOCS RULES',
    tools: [{ name: 'edit_doc', description: 'edit', inputSchema: { type: 'object' } }],
    buildContext,
    executeTool: () => ({ output: 'ok', summary: 'ok' }),
  }
}

describe('normalizePromptPlan', () => {
  it('rejects unknown modes and low-confidence plans', () => {
    expect(normalizePromptPlan(null)).toBeNull()
    expect(normalizePromptPlan({ mode: 'other', confidence: 0.9 })).toBeNull()
    expect(normalizePromptPlan({ mode: 'chat', confidence: 0.2 })).toBeNull()
  })

  it('strips app rules and context for chat and keeps them for edit', () => {
    expect(
      normalizePromptPlan({
        mode: 'chat',
        includeAppPrompt: true,
        includeContext: true,
        confidence: 0.9,
      }),
    ).toEqual({ mode: 'chat', includeAppPrompt: false, includeContext: false, confidence: 0.9 })
    expect(
      normalizePromptPlan({
        mode: 'edit',
        includeAppPrompt: false,
        includeContext: false,
        confidence: 0.9,
      }),
    ).toEqual({ mode: 'edit', includeAppPrompt: true, includeContext: true, confidence: 0.9 })
  })
})

describe('AgentLoop prompt plan', () => {
  it('sends a chat turn without app system prompt, tools or context', async () => {
    const { transport, requests } = captureTransport()
    let contextCalls = 0
    const done: string[] = []
    const loop = new AgentLoop({
      transport,
      skill: makeSkill(() => {
        contextCalls++
        return 'DOC CONTEXT'
      }),
      preRoute: () => ({
        plan: { mode: 'chat', includeAppPrompt: false, includeContext: false, confidence: 0.9 },
        execution: null,
      }),
      events: { onDone: (r) => done.push(r.text) },
    })
    loop.run('你好')
    await flush()
    expect(requests).toHaveLength(1)
    expect(requests[0]!.system).not.toContain('DOCS RULES')
    expect(requests[0]!.tools).toEqual([])
    const last = requests[0]!.messages.at(-1)
    expect(last?.role === 'user' ? last.text : '').toBe('你好')
    expect(contextCalls).toBe(0)
    expect(done).toEqual(['reply'])
  })

  it('keeps the full prompt and context when the plan is absent or for editing', async () => {
    const cases: Array<PromptPlan | null> = [
      null,
      { mode: 'edit', includeAppPrompt: true, includeContext: true, confidence: 0.9 },
    ]
    for (const plan of cases) {
      const { transport, requests } = captureTransport()
      let contextCalls = 0
      const loop = new AgentLoop({
        transport,
        skill: makeSkill(() => {
          contextCalls++
          return 'DOC CONTEXT'
        }),
        preRoute: () => (plan ? { plan, execution: null } : null),
      })
      loop.run('把标题加粗')
      await flush()
      expect(requests[0]!.system).toContain('DOCS RULES')
      expect(requests[0]!.tools.map((tool) => tool.name)).toEqual(['edit_doc'])
      const last = requests[0]!.messages.at(-1)
      expect(last?.role === 'user' ? last.text : '').toContain('DOC CONTEXT')
      expect(contextCalls).toBe(1)
    }
  })

  it('keeps task-memory recall for a lightweight chat plan without app context', async () => {
    const { transport, requests } = captureTransport()
    let contextCalls = 0
    const loop = new AgentLoop({
      transport,
      skill: makeSkill(() => {
        contextCalls++
        return 'DOC CONTEXT'
      }),
      preRoute: () => ({
        plan: { mode: 'chat', includeAppPrompt: false, includeContext: false, confidence: 0.9 },
        execution: null,
      }),
      recallContext: () => '<task-memory>RECALLED</task-memory>',
    })
    loop.run('上次那个结果是什么')
    await flush()
    const last = requests[0]!.messages.at(-1)
    const text = last?.role === 'user' ? last.text : ''
    expect(text).toContain('<task-memory>RECALLED</task-memory>')
    expect(text).not.toContain('DOC CONTEXT')
    expect(contextCalls).toBe(0)
  })

  it('uses planPrompt when no preRoute is wired (home assistant path)', async () => {
    const { transport, requests } = captureTransport()
    let calls = 0
    const loop = new AgentLoop({
      transport,
      skill: makeSkill(() => 'CTX'),
      planPrompt: async () => {
        calls++
        return { mode: 'ask', includeAppPrompt: false, includeContext: false, confidence: 0.8 }
      },
    })
    loop.run('解释一下量子力学')
    await flush()
    expect(calls).toBe(1)
    expect(requests[0]!.system).not.toContain('DOCS RULES')
    expect(requests[0]!.tools).toEqual([])
    const last = requests[0]!.messages.at(-1)
    expect(last?.role === 'user' ? last.text : '').toBe('解释一下量子力学')
  })

  it('skips planPrompt when the turn carries images', async () => {
    const { transport, requests } = captureTransport()
    let calls = 0
    const loop = new AgentLoop({
      transport,
      skill: makeSkill(() => 'CTX'),
      planPrompt: async () => {
        calls++
        return { mode: 'chat', includeAppPrompt: false, includeContext: false, confidence: 0.9 }
      },
    })
    loop.run('描述这张图', [{ base64: 'AAAA', mime: 'image/png' }])
    await flush()
    expect(calls).toBe(0)
    expect(requests[0]!.system).toContain('DOCS RULES')
  })

  it('keeps the routed skill execution path when the assessment includes it', async () => {
    const { transport, requests } = captureTransport()
    const done: string[] = []
    const loop = new AgentLoop({
      transport,
      skill: makeSkill(() => 'DOC CONTEXT'),
      preRoute: () => ({
        plan: { mode: 'edit', includeAppPrompt: true, includeContext: true, confidence: 0.9 },
        execution: { output: '已执行', summary: '设置字号', mutated: true },
      }),
      events: { onDone: (r) => done.push(r.text) },
    })
    loop.run('把字号改成小三')
    await flush()
    expect(requests).toHaveLength(0)
    expect(done).toEqual(['已执行'])
  })
})

describe('preRouteAssess and preRoutePlan', () => {
  afterEach(() => {
    delete (globalThis as { localModels?: unknown }).localModels
    resetDecisionRouteState()
  })

  it('returns the plan from a fallback route without executing a skill', async () => {
    ;(globalThis as { localModels?: unknown }).localModels = {
      decisionReady: async () => true,
      route: async () => ({
        outcome: 'fallback',
        reason: 'none',
        skill: null,
        confidence: 0,
        alternatives: [],
        latencyMs: 1,
        plan: { mode: 'chat', includeAppPrompt: false, includeContext: false, confidence: 0.85 },
      }),
    }
    let executed = 0
    const result = await preRouteAssess({
      app: 'docs',
      intent: '你好',
      tool: {
        executeIntent: async () => {
          executed++
          return { output: 'x', handled: true }
        },
      },
    })
    expect(result).toEqual({
      plan: { mode: 'chat', includeAppPrompt: false, includeContext: false, confidence: 0.85 },
      execution: null,
    })
    expect(executed).toBe(0)
  })

  it('attaches the plan to an executed skill result', async () => {
    ;(globalThis as { localModels?: unknown }).localModels = {
      decisionReady: async () => true,
      route: async () => ({
        outcome: 'skill',
        reason: 'ok',
        skill: { id: 'docs.set-size', label: '设置字号' },
        confidence: 0.9,
        alternatives: [],
        latencyMs: 1,
        plan: { mode: 'edit', includeAppPrompt: true, includeContext: true, confidence: 0.9 },
      }),
    }
    const result = await preRouteAssess({
      app: 'docs',
      intent: '把字号改成小三',
      tool: {
        executeIntent: async () => ({ output: '已执行', summary: '设置字号', handled: true }),
      },
    })
    expect(result).toMatchObject({
      output: '已执行',
      plan: { mode: 'edit', includeAppPrompt: true, includeContext: true, confidence: 0.9 },
    })
  })

  it('preRoutePlan returns only the plan', async () => {
    ;(globalThis as { localModels?: unknown }).localModels = {
      decisionReady: async () => true,
      route: async () => ({
        outcome: 'fallback',
        reason: 'no-candidates',
        skill: null,
        confidence: 0,
        alternatives: [],
        latencyMs: 1,
        plan: { mode: 'ask', includeAppPrompt: false, includeContext: false, confidence: 0.8 },
      }),
    }
    expect(await preRoutePlan({ app: 'home', intent: '解释一下量子力学' })).toEqual({
      mode: 'ask',
      includeAppPrompt: false,
      includeContext: false,
      confidence: 0.8,
    })
  })

  it('preRoutePlan honours shadow mode: records the plan question without returning a plan', async () => {
    const calls: unknown[] = []
    ;(globalThis as { localModels?: unknown }).localModels = {
      decisionReady: async () => true,
      route: async (input: unknown) => {
        calls.push(input)
        return {
          outcome: 'fallback',
          reason: 'no-candidates',
          skill: null,
          confidence: 0,
          alternatives: [],
          latencyMs: 1,
          plan: { mode: 'chat', includeAppPrompt: false, includeContext: false, confidence: 0.9 },
        }
      },
    }
    expect(await preRoutePlan({ app: 'home', intent: '你好', shadow: true })).toBeNull()
    await flush()
    expect(calls).toHaveLength(1)
    expect(calls[0]).toMatchObject({ app: 'home', intent: '你好', shadow: true, plan: true })
  })
})
