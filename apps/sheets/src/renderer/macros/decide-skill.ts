import { runSheetsMacro, validateSheetsMacro } from './host'
import { getSheetsMacroRuntime } from './registry'
import { resolveSheetsSkill, type SheetsSkillId } from './skill-params'
import type { MacroDoc } from '../../../../../packages/macros/src'

/**
 * The `decide` tool for sheets: the decision model chooses a skill, this file
 * resolves its parameters and runs the same op host the ribbon and macros use.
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
  route(input: {
    app: string
    intent: string
    context?: Record<string, boolean>
  }): Promise<SheetsRouteResult>
}

export interface SheetsDecideExecution {
  output: string
  summary?: string
  isError?: boolean
  mutated?: boolean
  handled?: boolean
}

const WIRED = new Set<string>(['sheets.freeze-header', 'sheets.header-format'])

async function executeIntent(
  deps: SheetsDecideDeps,
  rawIntent: string,
  routedIn?: SheetsRouteResult,
): Promise<SheetsDecideExecution> {
  const intent = rawIntent.trim()
  if (!intent) return { output: 'intent 不能为空' }
  if (!deps.enabled()) {
    return { output: '本地决策模型未启用或未就绪：请按常规方式自己选择工具完成。' }
  }
  const routed =
    routedIn ?? (await deps.route({ app: 'sheets', intent, context: { hasWorkbook: true } }))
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
    return { output: `决策路由未接管（${routed.reason}）：请按常规方式自己完成。` }
  }
  if (!WIRED.has(routed.skill.id)) {
    return {
      output: `识别为「${routed.skill.label}」，但该技能执行尚未接入（当前只接了冻结与表头格式）。`,
      summary: 'not wired',
    }
  }
  const resolved = resolveSheetsSkill(routed.skill.id as SheetsSkillId, intent)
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
  executeTool: (call: {
    name: string
    args: Record<string, unknown>
  }) => Promise<SheetsDecideExecution>
  executeIntent: (intent: string, routed?: SheetsRouteResult) => Promise<SheetsDecideExecution>
} {
  return {
    name: 'decide',
    description:
      '把用户对工作表的操作要求交给本地决策模型，由它挑选技能并执行。参数传用户原话（intent），不要自己拟参数。',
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
