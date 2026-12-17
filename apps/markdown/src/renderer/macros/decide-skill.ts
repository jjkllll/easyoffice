import { runMarkdownMacro, validateMarkdownMacro } from './host'
import type { MarkdownAiDeps } from '../ai/AiPanel'
import type { MacroDoc } from '../../../../../packages/macros/src'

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
  route(input: {
    app: string
    intent: string
    context?: Record<string, boolean>
  }): Promise<MdRouteResult>
  deps: MarkdownAiDeps
}

export interface MdDecideExecution {
  output: string
  summary?: string
  isError?: boolean
  mutated?: boolean
  handled?: boolean
}

async function executeIntent(
  deps: MdDecideDeps,
  rawIntent: string,
  routedIn?: MdRouteResult,
): Promise<MdDecideExecution> {
  const intent = rawIntent.trim()
  if (!intent) return { output: 'intent 不能为空' }
  if (!deps.enabled())
    return { output: '本地决策模型未启用或未就绪：请按常规方式自己选择工具完成。' }
  const editor = deps.deps.getEditor()
  const hasSelection = editor ? !editor.state.selection.empty : false
  const routed =
    routedIn ?? (await deps.route({ app: 'markdown', intent, context: { hasSelection } }))
  if (routed.outcome === 'ask' && routed.alternatives.length > 0) {
    return {
      output: `决策模型不确定：${routed.alternatives
        .map((a) => `${a.label}（${Math.round(a.probability * 100)}%）`)
        .join('、')}。请向用户确认。`,
      summary: 'ask user',
    }
  }
  if (routed.outcome !== 'skill' || !routed.skill) {
    return { output: `决策路由未接管（${routed.reason}）：请按常规方式自己完成。` }
  }
  if (routed.skill.id !== 'markdown.quote') {
    return { output: `识别为「${routed.skill.label}」，执行尚未接入。`, summary: 'not wired' }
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
  executeTool: (call: { name: string; args: Record<string, unknown> }) => Promise<MdDecideExecution>
  executeIntent: (intent: string, routed?: MdRouteResult) => Promise<MdDecideExecution>
} {
  return {
    name: 'decide',
    description:
      '把用户对 Markdown 文档的操作要求交给本地决策模型，由它挑选技能并执行。参数传用户原话。',
    inputSchema: {
      type: 'object',
      properties: { intent: { type: 'string', description: '用户的原始要求，逐字照抄' } },
      required: ['intent'],
    },
    executeIntent: (intent, routed) => executeIntent(deps, intent, routed),
    executeTool: (call) =>
      executeIntent(deps, typeof call.args.intent === 'string' ? call.args.intent : ''),
  }
}
