import { runPdfMacro, validatePdfMacro } from './host'
import { getPdfMacroRuntime } from './registry'
import { resolvePdfSkill } from './skill-params'
import type { MacroDoc } from '../../../../../packages/macros/src'

/** The `decide` tool for pdf: rotate (and later the rest) without the model. */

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
  route(input: {
    app: string
    intent: string
    context?: Record<string, boolean>
  }): Promise<PdfRouteResult>
}

export interface PdfDecideExecution {
  output: string
  summary?: string
  isError?: boolean
  mutated?: boolean
  handled?: boolean
}

async function executeIntent(
  deps: PdfDecideDeps,
  rawIntent: string,
  routedIn?: PdfRouteResult,
): Promise<PdfDecideExecution> {
  const intent = rawIntent.trim()
  if (!intent) return { output: 'intent 不能为空' }
  if (!deps.enabled()) {
    return { output: '本地决策模型未启用或未就绪：请按常规方式自己选择工具完成。' }
  }
  const routed = routedIn ?? (await deps.route({ app: 'pdf', intent, context: { hasPdf: true } }))
  if (routed.outcome === 'ask' && routed.alternatives.length > 0) {
    const options = routed.alternatives
      .map((alt) => `${alt.label}（${Math.round(alt.probability * 100)}%）`)
      .join('、')
    return { output: `决策模型不确定：${options}。请向用户确认。`, summary: 'ask user' }
  }
  if (routed.outcome !== 'skill' || !routed.skill) {
    return { output: `决策路由未接管（${routed.reason}）：请按常规方式自己完成。` }
  }
  if (routed.skill.id !== 'pdf.rotate-all') {
    return { output: `识别为「${routed.skill.label}」，执行尚未接入。`, summary: 'not wired' }
  }
  const resolved = resolvePdfSkill(intent)
  if (resolved.ops.length === 0) {
    return {
      output: `还缺参数：${resolved.needsInput?.[0]?.options.join(' / ') ?? '旋转方向'}`,
      summary: 'needs input',
    }
  }
  const runtime = getPdfMacroRuntime()
  if (!runtime) return { output: '没有打开的 PDF', summary: 'no pdf' }
  const macro = {
    id: 'skill.pdf.rotate',
    app: 'pdf',
    name: resolved.explanation,
    version: 1,
    scope: 'document',
    steps: [{ kind: 'pdfOps', ops: resolved.ops }],
    origin: 'model',
  } as unknown as MacroDoc
  const issues = validatePdfMacro(macro)
  if (issues.length > 0) return { output: `校验失败：${issues.join('；')}`, summary: 'invalid' }
  const report = await runPdfMacro(macro, runtime)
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

export function createPdfDecideSkill(deps: PdfDecideDeps): {
  name: string
  description: string
  inputSchema: Record<string, unknown>
  executeTool: (call: {
    name: string
    args: Record<string, unknown>
  }) => Promise<PdfDecideExecution>
  executeIntent: (intent: string, routed?: PdfRouteResult) => Promise<PdfDecideExecution>
} {
  return {
    name: 'decide',
    description:
      '把用户对 PDF 的操作要求交给本地决策模型，由它挑选技能并执行。参数传用户原话（intent）。',
    inputSchema: {
      type: 'object',
      properties: {
        intent: { type: 'string', description: '用户的原始要求，逐字照抄' },
      },
      required: ['intent'],
    },
    executeIntent: (intent, routed) => executeIntent(deps, intent, routed),
    executeTool: (call) =>
      executeIntent(deps, typeof call.args.intent === 'string' ? call.args.intent : ''),
  }
}
