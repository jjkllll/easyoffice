import { runMarkdownMacro, validateMarkdownMacro } from './host'
import type { MarkdownAiDeps } from '../ai/AiPanel'
import type { MacroDoc } from '../../../../../packages/macros/src'
import type { AgentToolCall } from '@easyoffice/agent-core'
import { DECISION_ROUTE_TIMEOUT_MS } from '@easyoffice/agent-core'

/**
 * The `decide` tool for markdown. The decision model picks the skill; the ops
 * come from the markdown op registry the app already compiles in.
 */

export interface MdRouteResult {
  outcome: 'skill' | 'ask' | 'fallback'
  reason: string
  skill: { id: string; label: string } | null
  confidence: number
  alternatives: Array<{ id: string; label: string; probability: number }>
  latencyMs: number
}

export interface MdDecideDeps {
  enabled(): boolean
  decisionShadow?: () => boolean
  route(input: {
    app: string
    intent: string
    context?: Record<string, boolean>
    shadow?: boolean
  }): Promise<MdRouteResult>
  routeTimeoutMs?: number
  deps: MarkdownAiDeps
}

export interface MdDecideExecution {
  output: string
  summary?: string
  isError?: boolean
  mutated?: boolean
  handled?: boolean
}

const fallback = (output: string, summary = 'fallback'): MdDecideExecution => ({
  output,
  summary,
  handled: false,
})

async function executeIntent(
  deps: MdDecideDeps,
  rawIntent: string,
  routedIn?: MdRouteResult,
): Promise<MdDecideExecution> {
  const intent = rawIntent.trim()
  if (!intent) return { output: 'intent 不能为空' }
  const editor = deps.deps.getEditor()
  const hasSelection = editor ? !editor.state.selection.empty : false
  if (deps.decisionShadow?.() === true) {
    if (deps.enabled()) {
      void deps
        .route({ app: 'markdown', intent, context: { hasSelection }, shadow: true })
        .catch(() => {})
    }
    return fallback('当前为本地决策模型影子模式：只记录路由，不执行操作；请按常规方式完成。', 'shadow')
  }
  if (!deps.enabled())
    return fallback('本地决策模型未启用或未就绪：请按常规方式自己选择工具完成。')
  let routed: MdRouteResult | null = routedIn ?? null
  if (!routed) {
    let timer: ReturnType<typeof setTimeout> | undefined
    routed = await Promise.race([
      deps.route({ app: 'markdown', intent, context: { hasSelection } }).catch(() => null),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), deps.routeTimeoutMs ?? DECISION_ROUTE_TIMEOUT_MS)
      }),
    ])
    if (timer !== undefined) clearTimeout(timer)
  }
  if (!routed) {
    return fallback('本地决策模型 1 秒内没有返回路由：请按常规方式自己选择工具完成。')
  }
  if (routed.outcome === 'ask' && routed.alternatives.length > 0) {
    return {
      output: `决策模型不确定：${routed.alternatives
        .map((a) => `${a.label}（${Math.round(a.probability * 100)}%）`)
        .join('、')}。请向用户确认。`,
      summary: 'ask user',
    }
  }
  if (routed.outcome !== 'skill' || !routed.skill) {
    return fallback(`决策路由未接管（${routed.reason}）：请按常规方式自己完成。`)
  }
  if (routed.skill.id !== 'markdown.quote') {
    return fallback(
      `识别为「${routed.skill.label}」，该请求需要主模型按常规工具流程处理：请按常规方式完成，或向用户确认。`,
    )
  }
  if (!hasSelection) return { output: '需要先选中要转成引用的文字。', summary: 'needs selection' }
  const macro = {
    id: 'skill.markdown.quote',
    app: 'markdown',
    name: '选中转引用',
    version: 1,
    scope: 'selection',
    steps: [
      { kind: 'mdOps', ops: [{ op: 'setBlockType', target: 'selection', type: 'blockquote' }] },
    ],
    origin: 'model',
  } as unknown as MacroDoc
  const issues = validateMarkdownMacro(macro)
  if (issues.length > 0) return { output: `校验失败：${issues.join('；')}`, summary: 'invalid' }
  const report = await runMarkdownMacro(macro, deps.deps)
  if (!report.ok)
    return { output: `执行失败：${report.stop?.message ?? '未知错误'}`, summary: 'failed' }
  return {
    output: `已执行：把选中的文字改成引用块（改动 ${report.changed} 处，可一次撤销）。`,
    summary: routed.skill.label,
    mutated: report.changed > 0,
    handled: true,
  }
}

export function createMarkdownDecideSkill(deps: MdDecideDeps): {
  name: string
  description: string
  inputSchema: Record<string, unknown>
  executeTool: (call: AgentToolCall) => Promise<MdDecideExecution & { summary: string }>
  executeIntent: (intent: string, routed?: MdRouteResult) => Promise<MdDecideExecution>
} {
  return {
    name: 'decide',
    description:
      '把用户对 Markdown 文档的操作要求交给本地决策模型，执行简单确定操作（选中文字转引用）。' +
      'intent 传用户原话，逐字照抄，不要自己拟参数。返回 fallback/ask/未接入/超时/影子模式时，请改用常规工具或向用户确认，不要循环重试。',
    inputSchema: {
      type: 'object',
      properties: { intent: { type: 'string', description: '用户的原始要求，逐字照抄' } },
      required: ['intent'],
    },
    executeIntent: (intent, routed) => executeIntent(deps, intent, routed),
    executeTool: async (call: AgentToolCall) => {
      const result = await executeIntent(
        deps,
        typeof (call.input as { intent?: unknown } | undefined)?.intent === 'string'
          ? String((call.input as { intent: string }).intent)
          : '',
      )
      return { ...result, summary: result.summary ?? 'decide' }
    },
  }
}