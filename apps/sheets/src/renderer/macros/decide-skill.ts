import { runSheetsMacro, validateSheetsMacro } from './host'
import { getSheetsMacroRuntime } from './registry'
import { resolveSheetsSkill, type SheetsSkillId } from './skill-params'
import type { MacroDoc } from '../../../../../packages/macros/src'
import type { AgentToolCall } from '@easyoffice/agent-core'
import { DECISION_ROUTE_TIMEOUT_MS } from '@easyoffice/agent-core'

/**
 * The `decide` tool for sheets: the local decision model chooses a skill, this
 * file resolves its parameters and runs the same op host the ribbon and macros
 * use. Simple deterministic sheet operations only; everything else falls back
 * to the main LLM.
 */

export interface SheetsRouteResult {
  outcome: 'skill' | 'ask' | 'fallback'
  reason: string
  skill: { id: string; label: string } | null
  confidence: number
  alternatives: Array<{ id: string; label: string; probability: number }>
  latencyMs: number
}

export interface SheetsDecideDeps {
  enabled(): boolean
  decisionShadow?: () => boolean
  /** frozen selection at send time, used as the range for quick format skills */
  selection?: () => { a1: string; sheetId: string } | null
  route(input: {
    app: string
    intent: string
    context?: Record<string, boolean>
    shadow?: boolean
  }): Promise<SheetsRouteResult>
  routeTimeoutMs?: number
}

export interface SheetsDecideExecution {
  output: string
  summary?: string
  isError?: boolean
  mutated?: boolean
  handled?: boolean
}

const WIRED = new Set<string>([
  'sheets.freeze-header',
  'sheets.header-format',
  'sheets.text.format',
  'sheets.number-format',
  'sheets.alignment',
  'sheets.find-replace',
])

const fallback = (output: string, summary = 'fallback'): SheetsDecideExecution => ({
  output,
  summary,
  handled: false,
})

async function executeIntent(
  deps: SheetsDecideDeps,
  rawIntent: string,
  routedIn?: SheetsRouteResult,
): Promise<SheetsDecideExecution> {
  const intent = rawIntent.trim()
  if (!intent) return { output: 'intent 不能为空' }
  if (deps.decisionShadow?.() === true) {
    if (deps.enabled()) {
      void deps
        .route({
          app: 'sheets',
          intent,
          context: { hasWorkbook: true },
          shadow: true,
        })
        .catch(() => {})
    }
    return fallback('当前为本地决策模型影子模式：只记录路由，不执行操作；请按常规方式完成。', 'shadow')
  }
  if (!deps.enabled()) {
    return fallback('本地决策模型未启用或未就绪：请按常规方式自己选择工具完成。')
  }
  let routed: SheetsRouteResult | null = routedIn ?? null
  if (!routed) {
    let timer: ReturnType<typeof setTimeout> | undefined
    routed = await Promise.race([
      deps
        .route({ app: 'sheets', intent, context: { hasWorkbook: true } })
        .catch(() => null),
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
    const options = routed.alternatives
      .map((alt) => `${alt.label}（${Math.round(alt.probability * 100)}%）`)
      .join('、')
    return {
      output: `决策模型不确定：${options}。请向用户确认，不要自己猜。`,
      summary: 'ask user',
    }
  }
  if (routed.outcome !== 'skill' || !routed.skill) {
    return fallback(`决策路由未接管（${routed.reason}）：请按常规方式自己完成。`)
  }
  if (!WIRED.has(routed.skill.id)) {
    return fallback(
      `识别为「${routed.skill.label}」，该请求需要主模型按常规工具/生成流程处理：请按常规方式完成，或向用户确认。`,
    )
  }
  const selection = deps.selection?.() ?? null
  const resolved = resolveSheetsSkill(routed.skill.id as SheetsSkillId, intent, { selection })
  if (resolved.ops.length === 0) {
    return {
      output: `还缺参数：${resolved.needsInput?.[0]?.label ?? '参数'}`,
      summary: 'needs input',
    }
  }
  const runtime = getSheetsMacroRuntime()
  if (!runtime) return { output: '没有打开的工作簿', summary: 'no workbook' }
  const macro = {
    id: `skill.${routed.skill.id}`,
    app: 'sheets',
    name: resolved.explanation,
    version: 1,
    scope: 'document',
    steps: [{ kind: 'sheetOps', ops: resolved.ops }],
    origin: 'model',
  } as unknown as MacroDoc
  const issues = validateSheetsMacro(macro)
  if (issues.length > 0) return { output: `校验失败：${issues.join('；')}`, summary: 'invalid' }
  const report = await runSheetsMacro(macro, runtime)
  if (!report.ok) {
    return { output: `执行失败：${report.stop?.message ?? '未知错误'}`, summary: 'failed' }
  }
  return {
    output: `已执行：${resolved.explanation}（改动 ${report.changed} 处，可一次撤销）。`,
    summary: routed.skill.label,
    mutated: report.changed > 0,
    handled: true,
  }
}

export function createSheetsDecideSkill(deps: SheetsDecideDeps): {
  name: string
  description: string
  inputSchema: Record<string, unknown>
  executeTool: (call: AgentToolCall) => Promise<SheetsDecideExecution & { summary: string }>
  executeIntent: (intent: string, routed?: SheetsRouteResult) => Promise<SheetsDecideExecution>
} {
  return {
    name: 'decide',
    description:
      '把用户的操作要求交给本地决策模型，路由并执行简单确定的表格操作（冻结表头、表头格式、文字/数字格式、对齐、明确的查找替换）。' +
      'intent 传用户原话，逐字照抄，不要自己拟参数。返回 fallback/ask/未接入/超时/影子模式时，请改用常规工具或向用户确认，不要循环重试。',
    inputSchema: {
      type: 'object',
      properties: {
        intent: { type: 'string', description: '用户的原始要求，逐字照抄' },
      },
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