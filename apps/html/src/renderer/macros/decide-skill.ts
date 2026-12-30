import { runHtmlMacro, validateHtmlMacro } from './host'
import type { HtmlAiDeps } from '../ai/AiPanel'
import type { MacroDoc } from '../../../../../packages/macros/src'
import type { AgentToolCall } from '@easyoffice/agent-core'
import { DECISION_ROUTE_TIMEOUT_MS, looksLikeSimpleCommand } from '@easyoffice/agent-core'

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
  decisionShadow?: () => boolean
  route(input: {
    app: string
    intent: string
    context?: Record<string, boolean>
    shadow?: boolean
  }): Promise<HtmlRouteResult>
  routeTimeoutMs?: number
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

export interface HtmlQuickIntent {
  skillId: 'html.replace-text'
  label: string
}

/** Whole-sentence "replace A with B" command, or null when interpretation is needed. */
export function matchHtmlQuickIntent(intent: string): HtmlQuickIntent | null {
  if (!looksLikeSimpleCommand(intent)) return null
  const text = intent.trim()
  if (/(什么|哪|谁|多少|多久|哪里|哪个|吗|[?？])/.test(text)) return null
  if (/[，,；;：:]|并|再|然后|接着|同时|顺便|另外|以及|后|但|而且|保存|导出|应用|确认|提交|同步/.test(text)) {
    return null
  }
  return readReplacement(text)
    ? { skillId: 'html.replace-text', label: '批量替换文案' }
    : null
}

const fallback = (output: string, summary = 'fallback'): HtmlDecideExecution => ({
  output,
  summary,
  handled: false,
})

async function executeReplaceSkill(
  deps: HtmlDecideDeps,
  intent: string,
  label: string,
  beforeExecute?: () => void,
): Promise<HtmlDecideExecution> {
  const pair = readReplacement(intent)
  if (!pair) {
    return { output: '还缺参数：需要"把 A 换成 B"里的原文与替换文本。', summary: 'needs input', handled: false }
  }
  beforeExecute?.()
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
  if (issues.length > 0) return { output: `校验失败：${issues.join('；')}`, summary: 'invalid', handled: false }
  const report = await runHtmlMacro(macro, deps.deps)
  if (!report.ok)
    return { output: `执行失败：${report.stop?.message ?? '未知错误'}`, summary: 'failed', handled: false }
  return {
    output: `已执行：把「${pair.from}」替换为「${pair.to}」（改动 ${report.changed} 处，可一次撤销）。`,
    summary: label,
    mutated: report.changed > 0,
    handled: report.changed > 0,
  }
}

async function executeIntent(
  deps: HtmlDecideDeps,
  rawIntent: string,
  routedIn?: HtmlRouteResult,
): Promise<HtmlDecideExecution> {
  const intent = rawIntent.trim()
  if (!intent) return { output: 'intent 不能为空' }
  if (deps.decisionShadow?.() === true) {
    if (deps.enabled()) {
      void deps
        .route({ app: 'html', intent, context: {}, shadow: true })
        .catch(() => {})
    }
    return fallback('当前为本地决策模型影子模式：只记录路由，不执行操作；请按常规方式完成。', 'shadow')
  }
  if (!deps.enabled())
    return fallback('本地决策模型未启用或未就绪：请按常规方式自己选择工具完成。')
  let routed: HtmlRouteResult | null = routedIn ?? null
  if (!routed) {
    let timer: ReturnType<typeof setTimeout> | undefined
    routed = await Promise.race([
      deps.route({ app: 'html', intent, context: {} }).catch(() => null),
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
  if (routed.skill.id !== 'html.replace-text') {
    return fallback(
      `识别为「${routed.skill.label}」，该请求需要主模型按常规工具流程处理：请按常规方式完成，或向用户确认。`,
    )
  }
  return executeReplaceSkill(deps, intent, routed.skill.label)
}

export interface HtmlQuickIntentResult {
  command: HtmlQuickIntent
  execution: HtmlDecideExecution
}

export function createHtmlDecideSkill(deps: HtmlDecideDeps): {
  name: string
  description: string
  inputSchema: Record<string, unknown>
  executeTool: (call: AgentToolCall) => Promise<HtmlDecideExecution & { summary: string }>
  executeIntent: (intent: string, routed?: HtmlRouteResult) => Promise<HtmlDecideExecution>
  executeQuickIntent: (intent: string, beforeExecute?: () => void) => Promise<HtmlQuickIntentResult | null>
} {
  return {
    name: 'decide',
    description:
      '把用户对 HTML 的操作要求交给本地决策模型，执行简单确定操作（明确的全文文本替换）。' +
      'intent 传用户原话，逐字照抄，不要自己拟参数。返回 fallback/ask/未接入/超时/影子模式时，请改用常规工具或向用户确认，不要循环重试。',
    inputSchema: {
      type: 'object',
      properties: { intent: { type: 'string', description: '用户的原始要求，逐字照抄' } },
      required: ['intent'],
    },
    executeIntent: (intent, routed) => executeIntent(deps, intent, routed),
    executeQuickIntent: async (intent, beforeExecute) => {
      const command = matchHtmlQuickIntent(intent)
      if (!command) return null
      return {
        command,
        execution: await executeReplaceSkill(deps, intent.trim(), command.label, beforeExecute),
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
