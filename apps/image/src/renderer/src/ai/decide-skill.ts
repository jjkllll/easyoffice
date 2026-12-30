import type { ImageSkillHost } from '../ai-skill'
import type { AgentToolCall } from '@easyoffice/agent-core'
import { DECISION_ROUTE_TIMEOUT_MS, looksLikeSimpleCommand } from '@easyoffice/agent-core'

/** The `decide` tool for the image editor: rotate + enhance, parameters from the sentence. */

export interface ImageRouteResult {
  outcome: 'skill' | 'ask' | 'fallback'
  reason: string
  skill: { id: string; label: string } | null
  confidence: number
  alternatives: Array<{ id: string; label: string; probability: number }>
  latencyMs: number
}

export interface ImageDecideDeps {
  enabled(): boolean
  decisionShadow?: () => boolean
  route(input: {
    app: string
    intent: string
    context?: Record<string, boolean>
    shadow?: boolean
  }): Promise<ImageRouteResult>
  routeTimeoutMs?: number
  host: ImageSkillHost
}

export interface ImageDecideExecution {
  output: string
  summary?: string
  isError?: boolean
  mutated?: boolean
  handled?: boolean
}

export function readDegrees(intent: string): 90 | 180 | 270 | null {
  if (/180|倒过|颠倒/.test(intent)) return 180
  if (/逆时针|左转|-90/.test(intent)) return 270
  if (/顺时针|右转|90/.test(intent)) return 90
  return null
}

const fallback = (output: string, summary = 'fallback'): ImageDecideExecution => ({
  output,
  summary,
  handled: false,
})

export interface ImageQuickIntent {
  skillId: 'image.rotate-enhance'
  label: string
}

/** Whole-sentence rotate / rotate+enhance command; requires a degree and a rotation verb. */
export function matchImageQuickIntent(intent: string): ImageQuickIntent | null {
  if (!looksLikeSimpleCommand(intent)) return null
  if (readDegrees(intent) === null) return null
  if (!/(旋转|转|摆正|倒过|翻正|翻转)/.test(intent)) return null
  const enhance = /增强|提亮|画质|清楚/.test(intent)
  return { skillId: 'image.rotate-enhance', label: enhance ? '旋转并自动增强' : '旋转图片' }
}

async function executeRotateEnhanceSkill(
  deps: ImageDecideDeps,
  intent: string,
  label: string,
  beforeExecute?: () => void,
): Promise<ImageDecideExecution> {
  const degrees = readDegrees(intent)
  if (degrees === null) {
    return {
      output: '还缺参数：要顺时针 90°、逆时针 90°，还是 180°？',
      summary: 'needs input',
      handled: false,
    }
  }
  beforeExecute?.()
  const enhance = /增强|提亮|画质|清楚/.test(intent)
  let rotateResult: string
  try {
    rotateResult = await deps.host.rotate(degrees)
  } catch (err) {
    return {
      output: `旋转失败：${err instanceof Error ? err.message : String(err)}`,
      summary: 'failed',
      isError: true,
      handled: false,
    }
  }
  if (!enhance) {
    return { output: `已执行：${rotateResult}（可一次撤销）。`, summary: label, mutated: true, handled: true }
  }
  try {
    const enhanceResult = await deps.host.autoEnhance()
    const detail = [rotateResult, enhanceResult].filter(Boolean).join('；')
    return {
      output: `已执行：${detail}（可一次撤销）。`,
      summary: label,
      mutated: true,
      handled: true,
    }
  } catch (err) {
    return {
      output: `旋转已完成（${rotateResult}），但自动增强失败：${err instanceof Error ? err.message : String(err)}（可撤销旋转）`,
      summary: label,
      isError: true,
      mutated: true,
      handled: true,
    }
  }
}

async function executeIntent(
  deps: ImageDecideDeps,
  rawIntent: string,
  routedIn?: ImageRouteResult,
): Promise<ImageDecideExecution> {
  const intent = rawIntent.trim()
  if (!intent) return { output: 'intent 不能为空' }
  if (deps.decisionShadow?.() === true) {
    if (deps.enabled()) {
      void deps
        .route({ app: 'image', intent, context: { hasImage: true }, shadow: true })
        .catch(() => {})
    }
    return fallback(
      '当前为本地决策模型影子模式：只记录路由，不执行操作；请按常规方式完成。',
      'shadow',
    )
  }
  if (!deps.enabled()) return fallback('本地决策模型未启用或未就绪：请按常规方式自己选择工具完成。')
  let routed: ImageRouteResult | null = routedIn ?? null
  if (!routed) {
    let timer: ReturnType<typeof setTimeout> | undefined
    routed = await Promise.race([
      deps.route({ app: 'image', intent, context: { hasImage: true } }).catch(() => null),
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
  if (routed.skill.id !== 'image.rotate-enhance') {
    return fallback(
      `识别为「${routed.skill.label}」，该请求需要主模型按常规工具流程处理：请按常规方式完成，或向用户确认。`,
    )
  }
  return executeRotateEnhanceSkill(deps, intent, routed.skill.label)
}

export interface ImageQuickIntentResult {
  command: ImageQuickIntent
  execution: ImageDecideExecution
}

export function createImageDecideSkill(deps: ImageDecideDeps): {
  name: string
  description: string
  inputSchema: Record<string, unknown>
  executeTool: (call: AgentToolCall) => Promise<ImageDecideExecution & { summary: string }>
  executeIntent: (intent: string, routed?: ImageRouteResult) => Promise<ImageDecideExecution>
  executeQuickIntent: (intent: string, beforeExecute?: () => void) => Promise<ImageQuickIntentResult | null>
} {
  return {
    name: 'decide',
    description:
      '把用户对图片的操作要求交给本地决策模型，执行简单确定操作（旋转或旋转并自动增强）。' +
      'intent 传用户原话，逐字照抄，不要自己拟参数。返回 fallback/ask/未接入/超时/影子模式时，请改用常规工具或向用户确认，不要循环重试。',
    inputSchema: {
      type: 'object',
      properties: { intent: { type: 'string', description: '用户的原始要求，逐字照抄' } },
      required: ['intent'],
    },
    executeIntent: (intent, routed) => executeIntent(deps, intent, routed),
    executeQuickIntent: async (intent, beforeExecute) => {
      const command = matchImageQuickIntent(intent)
      if (!command) return null
      return {
        command,
        execution: await executeRotateEnhanceSkill(deps, intent.trim(), command.label, beforeExecute),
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
