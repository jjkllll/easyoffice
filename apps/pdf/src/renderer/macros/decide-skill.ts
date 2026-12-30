import { runPdfMacro, validatePdfMacro } from './host'
import { getPdfMacroRuntime } from './registry'
import { resolvePdfSkill, type PdfSkillId } from './skill-params'
import type { MacroDoc } from '../../../../../packages/macros/src'
import type { AgentToolCall } from '@easyoffice/agent-core'
import { DECISION_ROUTE_TIMEOUT_MS, looksLikeSimpleCommand } from '@easyoffice/agent-core'

/**
 * The `decide` tool for PDF: the local decision model chooses a simple
 * deterministic page skill, the host resolves parameters and runs the same
 * apply_ops path the ribbon and macros use. Everything else falls back to the
 * main LLM.
 */

export interface PdfRouteResult {
  outcome: 'skill' | 'ask' | 'fallback'
  reason: string
  skill: { id: string; label: string } | null
  confidence: number
  alternatives: Array<{ id: string; label: string; probability: number }>
  latencyMs: number
}

export interface PdfDecideDeps {
  enabled(): boolean
  decisionShadow?: () => boolean
  currentPage?: () => number
  pageCount?: () => number
  route(input: {
    app: string
    intent: string
    context?: Record<string, boolean>
    shadow?: boolean
  }): Promise<PdfRouteResult>
  routeTimeoutMs?: number
}

export interface PdfDecideExecution {
  output: string
  summary?: string
  isError?: boolean
  mutated?: boolean
  handled?: boolean
}

const WIRED = new Set<string>(['pdf.rotate-all', 'pdf.rotate-pages', 'pdf.delete-pages'])

const fallback = (output: string, summary = 'fallback'): PdfDecideExecution => ({
  output,
  summary,
  handled: false,
})

export interface PdfQuickIntent {
  skillId: PdfSkillId
  label: string
}

/** Whole-sentence rotate/delete page commands; anything ambiguous waits for the normal route. */
export function matchPdfQuickIntent(intent: string): PdfQuickIntent | null {
  if (!looksLikeSimpleCommand(intent)) return null
  const text = intent.trim()
  if (!/(PDF|pdf|页面|页码|页)/.test(text)) return null
  if (/(转成|转为|转换|导出|另存)/.test(text)) return null
  if (/(删除|删掉|去掉)/.test(text) && /(页|page)/i.test(text)) {
    return { skillId: 'pdf.delete-pages', label: '删除指定页面' }
  }
  if (/(旋转|顺时针|逆时针|右转|左转|转\s*\d+(?:\.\d+)?\s*度)/.test(text)) {
    if (/(所有|全部|整份|整个|每一页)/.test(text)) {
      return { skillId: 'pdf.rotate-all', label: '旋转所有页面' }
    }
    return { skillId: 'pdf.rotate-pages', label: '旋转指定页面' }
  }
  return null
}

async function executePdfSkill(
  deps: PdfDecideDeps,
  skillId: string,
  intent: string,
  label: string,
  beforeExecute?: () => void,
): Promise<PdfDecideExecution> {
  if (!WIRED.has(skillId)) {
    return fallback(`识别为「${label}」，该请求需要主模型按常规工具/生成流程处理：请按常规方式完成，或向用户确认。`)
  }
  const pageCount = deps.pageCount?.()
  const resolved = resolvePdfSkill(skillId as PdfSkillId, intent, {
    ...(deps.currentPage ? { currentPage: deps.currentPage() } : {}),
    ...(pageCount !== undefined ? { pageCount } : {}),
  })
  if (resolved.ops.length === 0) {
    return {
      output: `还缺参数：${resolved.needsInput?.[0]?.options.join(' / ') ?? resolved.needsInput?.[0]?.label ?? '参数'}`,
      summary: 'needs input',
      handled: false,
    }
  }
  const runtime = getPdfMacroRuntime()
  if (!runtime) return { output: '没有打开的 PDF', summary: 'no pdf', handled: false }
  beforeExecute?.()
  const macro = {
    id: `skill.${skillId}`,
    app: 'pdf',
    name: resolved.explanation,
    version: 1,
    scope: 'document',
    steps: [{ kind: 'pdfOps', ops: resolved.ops }],
    origin: 'model',
  } as unknown as MacroDoc
  const issues = validatePdfMacro(macro)
  if (issues.length > 0)
    return { output: `校验失败：${issues.join('；')}`, summary: 'invalid', handled: false }
  const report = await runPdfMacro(macro, runtime)
  if (!report.ok) {
    return { output: `执行失败：${report.stop?.message ?? '未知错误'}`, summary: 'failed', handled: false }
  }
  return {
    output: `已执行：${resolved.explanation}（改动 ${report.changed} 处，可一次撤销）。`,
    summary: label,
    mutated: report.changed > 0,
    handled: report.changed > 0,
  }
}

async function executeIntent(
  deps: PdfDecideDeps,
  rawIntent: string,
  routedIn?: PdfRouteResult,
): Promise<PdfDecideExecution> {
  const intent = rawIntent.trim()
  if (!intent) return { output: 'intent 不能为空' }
  if (deps.decisionShadow?.() === true) {
    if (deps.enabled()) {
      void deps
        .route({
          app: 'pdf',
          intent,
          context: { hasPdf: true },
          shadow: true,
        })
        .catch(() => {})
    }
    return fallback('当前为本地决策模型影子模式：只记录路由，不执行操作；请按常规方式完成。', 'shadow')
  }
  if (!deps.enabled()) {
    return fallback('本地决策模型未启用或未就绪：请按常规方式自己选择工具完成。')
  }
  let routed: PdfRouteResult | null = routedIn ?? null
  if (!routed) {
    let timer: ReturnType<typeof setTimeout> | undefined
    routed = await Promise.race([
      deps.route({ app: 'pdf', intent, context: { hasPdf: true } }).catch(() => null),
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
    return { output: `决策模型不确定：${options}。请向用户确认。`, summary: 'ask user' }
  }
  if (routed.outcome !== 'skill' || !routed.skill) {
    return fallback(`决策路由未接管（${routed.reason}）：请按常规方式自己完成。`)
  }
  if (!WIRED.has(routed.skill.id)) {
    return fallback(
      `识别为「${routed.skill.label}」，该请求需要主模型按常规工具/生成流程处理：请按常规方式完成，或向用户确认。`,
    )
  }
  return executePdfSkill(deps, routed.skill.id, intent, routed.skill.label)
}

export interface PdfQuickIntentResult {
  command: PdfQuickIntent
  execution: PdfDecideExecution
}

export function createPdfDecideSkill(deps: PdfDecideDeps): {
  name: string
  description: string
  inputSchema: Record<string, unknown>
  executeTool: (call: AgentToolCall) => Promise<PdfDecideExecution & { summary: string }>
  executeIntent: (intent: string, routed?: PdfRouteResult) => Promise<PdfDecideExecution>
  executeQuickIntent: (intent: string, beforeExecute?: () => void) => Promise<PdfQuickIntentResult | null>
} {
  return {
    name: 'decide',
    description:
      '把用户的操作要求交给本地决策模型，路由并执行简单确定的页面操作（旋转所有/指定页、删除明确页号）。' +
      'intent 传用户原话，逐字照抄，不要自己拟参数。返回 fallback/ask/未接入/超时/影子模式时，请改用常规工具或向用户确认，不要循环重试。',
    inputSchema: {
      type: 'object',
      properties: {
        intent: { type: 'string', description: '用户的原始要求，逐字照抄' },
      },
      required: ['intent'],
    },
    executeIntent: (intent, routed) => executeIntent(deps, intent, routed),
    executeQuickIntent: async (intent, beforeExecute) => {
      const command = matchPdfQuickIntent(intent)
      if (!command) return null
      return {
        command,
        execution: await executePdfSkill(deps, command.skillId, intent.trim(), command.label, beforeExecute),
      }
    },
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
