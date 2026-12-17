import { runHtmlMacro, validateHtmlMacro } from './host'
import type { HtmlAiDeps } from '../ai/AiPanel'
import type { MacroDoc } from '../../../../../packages/macros/src'

/** The `decide` tool for html: batch text replacement, parameters read from the sentence. */

export interface HtmlRouteResult {
  outcome: 'skill' | 'ask' | 'fallback'
  reason: string
  skill: { id: string; label: string } | null
  confidence: number
  alternatives: Array<{ id: string; label: string; probability: number }>
  latencyMs: number
}

export interface HtmlDecideDeps {
  enabled(): boolean
  route(input: {
    app: string
    intent: string
    context?: Record<string, boolean>
  }): Promise<HtmlRouteResult>
  deps: HtmlAiDeps
}

export interface HtmlDecideExecution {
  output: string
  summary?: string
  isError?: boolean
  mutated?: boolean
  handled?: boolean
}

/** "把 A 换成 B" / "把 A 替换成 B" → the two strings; null when the sentence has no pair. */
export function readReplacement(intent: string): { from: string; to: string } | null {
  const match = /把\s*[“"']?(.+?)[”"']?\s*(?:替换成|换成|改为)\s*[“"']?(.+?)[”"']?\s*[。.!]?$/.exec(
    intent,
  )
  if (!match) return null
  const from = match[1]?.trim()
  const to = match[2]?.trim()
  return from && to ? { from, to } : null
}

async function executeIntent(
  deps: HtmlDecideDeps,
  rawIntent: string,
  routedIn?: HtmlRouteResult,
): Promise<HtmlDecideExecution> {
  const intent = rawIntent.trim()
  if (!intent) return { output: 'intent 不能为空' }
  if (!deps.enabled())
    return { output: '本地决策模型未启用或未就绪：请按常规方式自己选择工具完成。' }
  const routed = routedIn ?? (await deps.route({ app: 'html', intent, context: {} }))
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
  if (routed.skill.id !== 'html.replace-text') {
    return { output: `识别为「${routed.skill.label}」，执行尚未接入。`, summary: 'not wired' }
  }
  const pair = readReplacement(intent)
  if (!pair) {
    return { output: '还缺参数：需要"把 A 换成 B"里的原文与替换文本。', summary: 'needs input' }
  }
  const macro = {
    id: 'skill.html.replace',
    app: 'html',
    name: `把「${pair.from}」替换为「${pair.to}」`,
    version: 1,
    scope: 'document',
    steps: [
      {
        kind: 'htmlOps',
        ops: [{ op: 'str_replace', old: pair.from, new: pair.to, replace_all: true }],
      },
    ],
    origin: 'model',
  } as unknown as MacroDoc
  const issues = validateHtmlMacro(macro)
  if (issues.length > 0) return { output: `校验失败：${issues.join('；')}`, summary: 'invalid' }
  const report = await runHtmlMacro(macro, deps.deps)
  if (!report.ok)
    return { output: `执行失败：${report.stop?.message ?? '未知错误'}`, summary: 'failed' }
  return {
    output: `已执行：把「${pair.from}」替换为「${pair.to}」（改动 ${report.changed} 处，可一次撤销）。`,
    summary: routed.skill.label,
    mutated: report.changed > 0,
    handled: true,
  }
}

export function createHtmlDecideSkill(deps: HtmlDecideDeps): {
  name: string
  description: string
  inputSchema: Record<string, unknown>
  executeTool: (call: {
    name: string
    args: Record<string, unknown>
  }) => Promise<HtmlDecideExecution>
  executeIntent: (intent: string, routed?: HtmlRouteResult) => Promise<HtmlDecideExecution>
} {
  return {
    name: 'decide',
    description: '把用户对 HTML 的操作要求交给本地决策模型，由它挑选技能并执行。参数传用户原话。',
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
