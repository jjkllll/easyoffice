/**
 * Shared fallback for interfaces whose local decision route failed: one tiny
 * LLM classification picks a known quick skill, then the app's deterministic
 * executor runs it. This avoids falling straight into the main agent loop for
 * short simple commands, while complex requests still go to the main LLM.
 */
import { preRouteAllowed } from './pre-route-eligibility'
import { preRouteAssess } from './decision-route'
import type {
  DecisionBridge,
  DecisionSkillExecution,
  DecisionSkillTool,
} from './decision-route'
import type { PreRouteAssessment } from './prompt-plan'
import type { PreRouteEligibility } from './pre-route-eligibility'
import type { AgentTransport, PreRouteExecution } from './types'

export const QUICK_LLM_ROUTE_TIMEOUT_MS = 3_000
const MAX_ROUTER_TEXT_CHARS = 1_200

export interface QuickRouteCandidate {
  id: string
  label: string
  when: string
  /** optional hint describing valid structured params for this skill */
  params?: string
}

/** Tool shape accepted by the shared editor pre-route orchestration. */
export type QuickIntentTool = DecisionSkillTool & {
  /** async deterministic commands with external effects (e.g. printing) */
  executeQuickAsync?: (
    intent: string,
  ) => Promise<{ execution: DecisionSkillExecution } | null> | { execution: DecisionSkillExecution } | null
  executeQuickIntent?: (
    intent: string,
    beforeExecute?: () => void,
  ) =>
    | Promise<{ execution: DecisionSkillExecution } | null>
    | { execution: DecisionSkillExecution }
    | null
}

export interface QuickLlmChoice {
  skillId: string
  label: string
  params?: Record<string, unknown>
}

export interface QuickFallbackOutcome {
  result: PreRouteExecution | PreRouteAssessment | null
  /** an enabled automatic route failed for a simple command: hide decide for this run */
  decisionUnavailable: boolean
}

const ROUTER_SYSTEM = [
  'You are a routing classifier for EasyOffice. Choose at most one skill id from the candidate list that matches the user request.',
  'Choose none if the request is a question, chat, analysis, summary, rewriting, content generation, or is ambiguous.',
  'You only route: do not answer, do not execute, do not explain.',
  'Reply with only a JSON object, no markdown: {"skill":"<id or none>","params":{...}}.',
  'Include params only when the request explicitly states those values and a candidate params hint lists them; never invent parameters. Omit params when unsure.',
].join('\n')

function routerPrompt(intent: string, candidates: readonly QuickRouteCandidate[]): string {
  return [
    'User request: ' + intent,
    'Candidate skills (id: when):',
    ...candidates.map(
      (skill) => `- ${skill.id}: ${skill.when}${skill.params ? ' params: ' + skill.params : ''}`,
    ),
    '- none: none of the above',
  ].join('\n')
}

/** Only a known candidate id is accepted; none/unknown/malformed -> null. */
export function parseQuickLlmChoice(
  text: string,
  candidates: readonly QuickRouteCandidate[],
): QuickLlmChoice | null {
  let cleaned = text.trim()
  if (cleaned.startsWith('```')) {
    cleaned = cleaned.replace(/^```(?:json)?/i, '').replace(/```$/, '').trim()
  }
  const start = cleaned.indexOf('{')
  const end = cleaned.lastIndexOf('}')
  if (start < 0 || end <= start) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(cleaned.slice(start, end + 1))
  } catch {
    return null
  }
  if (!parsed || typeof parsed !== 'object') return null
  const skill = (parsed as { skill?: unknown }).skill
  if (typeof skill !== 'string' || skill === 'none') return null
  const match = candidates.find((entry) => entry.id === skill)
  if (!match) return null
  const rawParams = (parsed as { params?: unknown }).params
  const params =
    rawParams && typeof rawParams === 'object' && !Array.isArray(rawParams)
      ? Object.fromEntries(
          Object.entries(rawParams as Record<string, unknown>).filter(
            ([key]) => key !== '__proto__' && key !== 'prototype' && key !== 'constructor',
          ),
        )
      : undefined
  return params && Object.keys(params).length > 0
    ? { skillId: match.id, label: match.label, params }
    : { skillId: match.id, label: match.label }
}

/** One tiny no-tool classification call; bounded output, one attempt, abortable. */
export async function routeQuickSkillsWithLlm(input: {
  transport: AgentTransport
  intent: string
  candidates: readonly QuickRouteCandidate[]
  timeoutMs?: number
  signal?: AbortSignal
}): Promise<QuickLlmChoice | null> {
  const intent = input.intent.trim()
  if (!intent || input.candidates.length === 0) return null
  let text = ''
  let finished = false
  let handle: ReturnType<AgentTransport['stream']> | null = null
  let timer: ReturnType<typeof setTimeout> | undefined
  return new Promise<QuickLlmChoice | null>((resolve) => {
    const finish = (value: QuickLlmChoice | null): void => {
      if (finished) return
      finished = true
      if (timer !== undefined) clearTimeout(timer)
      input.signal?.removeEventListener('abort', onAbort)
      resolve(value)
    }
    const stop = (): void => {
      try {
        handle?.cancel()
      } catch {
        // best effort
      }
    }
    const onAbort = (): void => {
      stop()
      finish(null)
    }
    if (input.signal?.aborted) {
      finish(null)
      return
    }
    timer = setTimeout(() => {
      stop()
      finish(null)
    }, input.timeoutMs ?? QUICK_LLM_ROUTE_TIMEOUT_MS)
    input.signal?.addEventListener('abort', onAbort, { once: true })
    try {
      handle = input.transport.stream(
        {
          system: ROUTER_SYSTEM,
          messages: [{ role: 'user', text: routerPrompt(intent, input.candidates) }],
          tools: [],
        },
        {
          onDelta: (delta) => {
            text += delta
            if (text.length > MAX_ROUTER_TEXT_CHARS) {
              stop()
              finish(null)
            }
          },
          onToolCall: () => {
            stop()
            finish(null)
          },
          onDone: () => finish(parseQuickLlmChoice(text, input.candidates)),
          onError: () => finish(null),
        },
      )
    } catch {
      finish(null)
    }
  })
}

/** Conservative gate for short operation-like commands after a local-route miss. */
export function looksLikeSimpleCommand(intent: string): boolean {
  const text = intent.trim()
  if (!text || text.length > 60) return false
  if (/[?？]/.test(text)) return false
  if (
    /(为什么|怎么|如何|是否|能不能|可以吗|什么|解释|介绍|总结|分析|比较|对比|评价|建议|讨论|翻译|润色|扩写|缩写|续写|写一|写个|写一篇|生成|创作|制作|设计|讲一下|说说|告诉我|有没有)/.test(
      text,
    )
  ) {
    return false
  }
  if (
    /(然后|接着|同时|顺便|另外|并且|以及|再把|再帮|并把|并将|之后再|后把|后并|[。;；\n])/.test(text)
  ) {
    return false
  }
  return /(放大|缩小|变大|变小|改大|改小|调大|调小|加粗|粗体|斜体|下划线|删除线|颜色|字体|字号|行距|替换|换成|查找|套用|样式|标题|正文|选中|改成|改为|设为|设置|调整|删除|删掉|插入|新增|添加|冻结|表头|首行|百分比|货币|千分位|小数|日期|对齐|居中|分布|间距|换行|旋转|引用|增强|提亮|摆正|倒过|顺时针|逆时针|复制|移动|背景|备注|打印|导出|导入|页|幻灯片|演示文稿|PDF|图片|网页|HTML|Markdown|表格|单元格|工作簿|文档|隐藏|显示|填充|边框|裁剪|滤镜)/i.test(
    text,
  )
}

/**
 * Whole-sentence gate for the A layer: plain text commands may still run while
 * the local decision model is off or still starting, but the documented shadow
 * mode ("record only, do not execute") must not execute anything.
 */
export function preRouteQuickAllowed(
  input: Omit<PreRouteEligibility, 'enabled'> & { shadow?: boolean },
): boolean {
  return preRouteAllowed({ ...input, enabled: input.shadow !== true })
}

/**
 * Conservative detector for sentences carrying more than one action clause.
 * Same-skill compounds (e.g. bold + colour) are handled by the app's
 * deterministic quick command; anything that reaches the one-skill model
 * routers is either single-action or handed to the main LLM intact.
 */
export function hasMultipleActions(intent: string): boolean {
  const text = intent.trim()
  if (!text) return false
  return /[，,、；;]|然后|接着|同时|顺便|另外|而且|并且|以及|再把|再帮|并把|并将|之后再|后把|后并|(?<!合)并|再/.test(
    text,
  )
}

export function preRouteResultFrom(
  execution: {
    output: string
    summary?: string
    isError?: boolean
    mutated?: boolean
    silent?: boolean
  },
  snapshotBefore?: unknown,
): PreRouteExecution {
  return {
    output: execution.output,
    ...(execution.summary ? { summary: execution.summary } : {}),
    ...(execution.isError ? { isError: true } : {}),
    ...(execution.mutated ? { mutated: true } : {}),
    ...(execution.silent ? { silent: true } : {}),
    ...(execution.mutated && snapshotBefore !== undefined ? { snapshotBefore } : {}),
  }
}

/**
 * Decision-model pre-route plus the one-shot LLM fallback for simple commands.
 * Used by editors that rely on a wired deterministic skill executor; the
 * per-editor pipeline (quick command included) lives in preRouteEditorTurn.
 */
export async function preRouteWithLlmFallback(input: {
  app: string
  intent: string
  context?: Record<string, boolean>
  tool: DecisionSkillTool | null | undefined
  shadow?: boolean
  timeoutMs?: number
  bridge?: DecisionBridge
  /** the local decision model is enabled (not merely ready) */
  enabled: boolean
  transport?: AgentTransport | null
  candidates?: readonly QuickRouteCandidate[]
  captureSnapshot?: () => unknown
  signal?: AbortSignal
  simple?: boolean
  llmTimeoutMs?: number
  /** whether the sentence carries several action clauses (default: auto) */
  compound?: boolean
  /** start the LLM quick route in parallel if the local route has not answered after this many ms */
  hedgeMs?: number
}): Promise<QuickFallbackOutcome> {
  const compound = input.compound ?? hasMultipleActions(input.intent)
  const simple = input.simple ?? looksLikeSimpleCommand(input.intent)
  const canLlm =
    simple &&
    !compound &&
    input.enabled &&
    input.shadow !== true &&
    input.signal?.aborted !== true &&
    Boolean(input.transport) &&
    Boolean(input.tool?.executeIntent) &&
    Boolean(input.candidates?.length)
  const candidates = input.candidates ?? []
  const runLlmRoute = (signal?: AbortSignal) =>
    routeQuickSkillsWithLlm({
      transport: input.transport!,
      intent: input.intent,
      candidates,
      ...(signal ? { signal } : {}),
      ...(input.llmTimeoutMs !== undefined ? { timeoutMs: input.llmTimeoutMs } : {}),
    })
  const executeChoice = async (choice: {
    skillId: string
    label: string
    params?: Record<string, unknown>
  }): Promise<QuickFallbackOutcome> => {
    const snapshotBefore = input.captureSnapshot?.()
    const execution = await input.tool!.executeIntent!(
      input.intent,
      {
        outcome: 'skill',
        reason: 'llm-router',
        skill: { id: choice.skillId, label: choice.label },
        confidence: 1,
        alternatives: [],
        latencyMs: 0,
        ...(choice.params ? { params: choice.params } : {}),
      },
    )
    if (execution.handled) {
      return { result: preRouteResultFrom(execution, snapshotBefore), decisionUnavailable: false }
    }
    return { result: null, decisionUnavailable: true }
  }
  if (canLlm && input.hedgeMs !== undefined && input.hedgeMs > 0) {
    // Race only routing: the local route remains able to execute itself until
    // an LLM choice wins, at which point canExecuteSkill turns false.
    let llmWon = false
    const assess = () =>
      preRouteAssess({
        app: input.app,
        intent: input.intent,
        ...(input.context ? { context: input.context } : {}),
        ...(input.tool ? { tool: input.tool } : {}),
        ...(input.shadow ? { shadow: true } : {}),
        ...(input.timeoutMs !== undefined ? { timeoutMs: input.timeoutMs } : {}),
        ...(input.bridge ? { bridge: input.bridge } : {}),
        ...(input.captureSnapshot ? { captureSnapshot: input.captureSnapshot } : {}),
        canExecuteSkill: () => !compound && !llmWon,
      })
    const localPromise = assess()
    const localEvent = localPromise.then((assessed) => ({ kind: 'local' as const, assessed }))
    const first = await Promise.race([
      localEvent,
      new Promise<{ kind: 'delay' }>((resolve) =>
        setTimeout(() => resolve({ kind: 'delay' }), Math.max(1, Math.floor(input.hedgeMs!))),
      ),
    ])
    if (first.kind === 'local') {
      const assessed = first.assessed
      const assessment =
        assessed && 'execution' in assessed && assessed.execution === null ? assessed : null
      if (assessed && !assessment) return { result: assessed, decisionUnavailable: false }
      const choice = await runLlmRoute(input.signal)
      if (choice) {
        llmWon = true
        return await executeChoice(choice)
      }
      return { result: assessed ?? null, decisionUnavailable: true }
    }
    const controller = new AbortController()
    const abort = () => controller.abort()
    input.signal?.addEventListener('abort', abort, { once: true })
    const llmPromise = runLlmRoute(controller.signal).then((choice) => {
      if (choice) llmWon = true
      return choice
    })
    const second = await Promise.race([
      localEvent,
      llmPromise.then((choice) => ({ kind: 'llm' as const, choice })),
    ])
    input.signal?.removeEventListener('abort', abort)
    if (second.kind === 'local') {
      const assessed = second.assessed
      const assessment =
        assessed && 'execution' in assessed && assessed.execution === null ? assessed : null
      if (assessed && !assessment) {
        controller.abort()
        return { result: assessed, decisionUnavailable: false }
      }
      const choice = await llmPromise
      if (choice) return await executeChoice(choice)
      return { result: assessed ?? null, decisionUnavailable: true }
    }
    if (second.choice) return await executeChoice(second.choice)
    const assessed = await localPromise
    const assessment =
      assessed && 'execution' in assessed && assessed.execution === null ? assessed : null
    if (assessed && !assessment) return { result: assessed, decisionUnavailable: false }
    return { result: assessed ?? null, decisionUnavailable: true }
  }
  const assessed = await preRouteAssess({
    app: input.app,
    intent: input.intent,
    ...(input.context ? { context: input.context } : {}),
    ...(input.tool ? { tool: input.tool } : {}),
    ...(input.shadow ? { shadow: true } : {}),
    ...(input.timeoutMs !== undefined ? { timeoutMs: input.timeoutMs } : {}),
    ...(input.bridge ? { bridge: input.bridge } : {}),
    ...(input.captureSnapshot ? { captureSnapshot: input.captureSnapshot } : {}),
    canExecuteSkill: () => !compound,
  })
  const assessment = assessed && 'execution' in assessed && assessed.execution === null ? assessed : null
  if (assessed && !assessment) return { result: assessed, decisionUnavailable: false }
  if (canLlm) {
    const choice = await runLlmRoute(input.signal)
    if (choice) return await executeChoice(choice)
    return { result: null, decisionUnavailable: true }
  }
  if (!assessed && simple && input.enabled && input.shadow !== true) {
    return { result: null, decisionUnavailable: true }
  }
  return { result: assessed ?? null, decisionUnavailable: false }
}

export interface EditorPreRouteInput {
  app: string
  intent: string
  context?: Record<string, boolean>
  tool?: QuickIntentTool | null
  /** plain-text eligibility for the zero-model deterministic shortcut */
  quickAllowed: boolean
  /** plain-text eligibility for the decision model route */
  routeAllowed: boolean
  /** the local decision model is enabled (not merely ready) */
  enabled: boolean
  shadow?: boolean
  transport?: AgentTransport | null
  candidates?: readonly QuickRouteCandidate[]
  captureSnapshot?: () => unknown
  signal?: AbortSignal
  bridge?: DecisionBridge
  /** app-specific simple-command detector (defaults to looksLikeSimpleCommand) */
  simple?: boolean
  timeoutMs?: number
  llmTimeoutMs?: number
  /** start the LLM quick route after this many ms if local decision is still pending */
  hedgeMs?: number
}

/**
 * One pre-route pipeline for every editor:
 *   A deterministic zero-model quick command (unless shadow mode)
 *   → B local decision route + deterministic app executor
 *   → C one-shot LLM skill choice + deterministic app executor
 *   → D main LLM (caller uses null result).
 * A quick command or a routed skill only ends the run when it actually handled
 * the request; otherwise the next layer sees the turn unchanged.
 */
export async function preRouteEditorTurn(
  input: EditorPreRouteInput,
): Promise<QuickFallbackOutcome> {
  const tool = input.tool
  if (!tool) return { result: null, decisionUnavailable: false }
  const shadow = input.shadow === true
  if (input.quickAllowed && !shadow && tool.executeQuickIntent) {
    if (tool.executeQuickAsync) {
      const asyncQuick = await tool.executeQuickAsync(input.intent)
      if (asyncQuick?.execution.handled) {
        return {
          result: preRouteResultFrom(asyncQuick.execution),
          decisionUnavailable: false,
        }
      }
    }
    let snapshotBefore: unknown
    const quick = await tool.executeQuickIntent(input.intent, () => {
      snapshotBefore = input.captureSnapshot?.()
    })
    if (quick?.execution.handled) {
      return {
        result: preRouteResultFrom(quick.execution, snapshotBefore),
        decisionUnavailable: false,
      }
    }
  }
  if (!input.routeAllowed) return { result: null, decisionUnavailable: false }
  return preRouteWithLlmFallback({
    app: input.app,
    intent: input.intent,
    ...(input.context ? { context: input.context } : {}),
    tool,
    shadow: shadow,
    ...(input.timeoutMs !== undefined ? { timeoutMs: input.timeoutMs } : {}),
    ...(input.bridge ? { bridge: input.bridge } : {}),
    enabled: input.enabled,
    ...(input.transport ? { transport: input.transport } : {}),
    ...(input.candidates ? { candidates: input.candidates } : {}),
    ...(input.captureSnapshot ? { captureSnapshot: input.captureSnapshot } : {}),
    ...(input.signal ? { signal: input.signal } : {}),
    ...(input.simple !== undefined ? { simple: input.simple } : {}),
    ...(input.llmTimeoutMs !== undefined ? { llmTimeoutMs: input.llmTimeoutMs } : {}),
    ...(input.hedgeMs !== undefined ? { hedgeMs: input.hedgeMs } : {}),
  })
}
