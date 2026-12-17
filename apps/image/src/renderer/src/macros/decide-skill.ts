import { runImageMacro, validateImageMacro } from './host'
import type { ImageSkillHost } from '../ai-skill'
import type { MacroDoc } from '../../../../../../packages/macros/src'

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
  route(input: {
    app: string
    intent: string
    context?: Record<string, boolean>
  }): Promise<ImageRouteResult>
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

async function executeIntent(
  deps: ImageDecideDeps,
  rawIntent: string,
  routedIn?: ImageRouteResult,
): Promise<ImageDecideExecution> {
  const intent = rawIntent.trim()
  if (!intent) return { output: 'intent 不能为空' }
  if (!deps.enabled())
    return { output: '本地决策模型未启用或未就绪：请按常规方式自己选择工具完成。' }
  const routed =
    routedIn ?? (await deps.route({ app: 'image', intent, context: { hasImage: true } }))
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
  if (routed.skill.id !== 'image.rotate-enhance') {
    return { output: `识别为「${routed.skill.label}」，执行尚未接入。`, summary: 'not wired' }
  }
  const degrees = readDegrees(intent)
  if (degrees === null) {
    return { output: '还缺参数：要顺时针 90°、逆时针 90°，还是 180°？', summary: 'needs input' }
  }
  const enhance = /增强|提亮|画质|清楚/.test(intent)
  const ops: Array<Record<string, unknown>> = [{ op: 'rotate', degrees }]
  if (enhance) ops.push({ op: 'autoEnhance' })
  const macro = {
    id: 'skill.image.rotate-enhance',
    app: 'image',
    name: enhance ? '旋转并自动增强' : '旋转图片',
    version: 1,
    scope: 'image',
    steps: [{ kind: 'imageOps', ops }],
    origin: 'model',
  } as unknown as MacroDoc
  const issues = validateImageMacro(macro)
  if (issues.length > 0) return { output: `校验失败：${issues.join('；')}`, summary: 'invalid' }
  const report = await runImageMacro(macro, { host: deps.host })
  if (!report.ok)
    return { output: `执行失败：${report.stop?.message ?? '未知错误'}`, summary: 'failed' }
  return {
    output: `已执行：旋转 ${degrees}°${enhance ? ' 并自动增强' : ''}（改动 ${report.changed} 处，可一次撤销）。`,
    summary: routed.skill.label,
    mutated: report.changed > 0,
    handled: true,
  }
}

export function createImageDecideSkill(deps: ImageDecideDeps): {
  name: string
  description: string
  inputSchema: Record<string, unknown>
  executeTool: (call: {
    name: string
    args: Record<string, unknown>
  }) => Promise<ImageDecideExecution>
  executeIntent: (intent: string, routed?: ImageRouteResult) => Promise<ImageDecideExecution>
} {
  return {
    name: 'decide',
    description: '把用户对图片的操作要求交给本地决策模型，由它挑选技能并执行。参数传用户原话。',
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
