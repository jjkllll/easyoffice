import { executeOps } from '../ai/ops'
import type { Editor } from '@tiptap/core'
import type { AgentTransport } from '@easyoffice/agent-core'
import { streamText } from '@easyoffice/agent-core'
import { resolveDocsSkill, resolveTarget, type DocsSkillId } from './skill-params'
import type { AiDocExtras } from '../ai/tools'

/**
 * The `decide` tool: the ONE tool the model is taught when the local decision
 * model is enabled. It routes the user's own words through the decision model,
 * resolves the parameters deterministically, and executes — so the model never
 * sees the feature catalogue and never invents a font size.
 */

export interface DecideRouteResult {
  outcome: 'skill' | 'ask' | 'fallback'
  reason: string
  skill: { id: string; label: string } | null
  confidence: number
  alternatives: Array<{ id: string; label: string; probability: number }>
  latencyMs: number
}

export interface DecideDeps {
  /** is the decision path usable right now (enabled + model ready) */
  enabled(): boolean
  /** one-shot text transport: the narrow channel for generation skills */
  transport?: () => AgentTransport | null
  route(input: {
    app: string
    intent: string
    context?: Record<string, boolean>
  }): Promise<DecideRouteResult>
  editor(): Editor
  extras?: () => AiDocExtras | undefined
}

export interface DecideExecution {
  output: string
  summary?: string
  isError?: boolean
  /** true when this call changed the document */
  mutated?: boolean
  /** true when the decision model actually handled the request (direct path may skip LLM) */
  handled?: boolean
}

const WIRED_SKILLS = new Set<string>(['docs.set-font', 'docs.set-size', 'docs.set-spacing'])
/** Skills that need the model to WRITE; they get a skill-scoped prompt, no tools. */
const NARRATE_SKILLS = new Set<string>(['docs.polish'])

/**
 * The narrow channel: one system line, the selected text, nothing else. No tool
 * catalogue, no global agent prompt — that is where the token savings come from.
 */
async function narratePolish(deps: DecideDeps, text: string): Promise<DecideExecution> {
  const transport = deps.transport?.() ?? null
  if (!transport) return { output: '没有可用的模型通道，无法润色。', summary: 'no transport' }
  const outcome = await streamText({
    transport,
    system:
      '你是一名中文编辑。只输出改写后的文字本身：不加解释、不加标题、不使用 Markdown 标记。保持原意与段落结构。',
    user: text,
    maxChars: 20_000,
    extract: (raw) => ({ text: raw.trim() }),
  })
  if (outcome.status === 'complete') {
    const editor = deps.editor()
    const { from, to } = editor.state.selection
    if (to > from) editor.chain().focus().insertContentAt({ from, to }, outcome.text).run()
    return {
      output: outcome.text,
      summary: '润色完成',
      mutated: to > from,
      handled: true,
    }
  }
  return {
    output: `润色未完成（${outcome.status === 'partial' ? outcome.reason : 'empty'}）`,
    summary: 'failed',
  }
}

/** Current font size at the cursor/selection, for relative requests. */
function currentSize(editor: Editor): number | undefined {
  const attrs = editor.getAttributes('textStyle') as { fontSize?: unknown }
  const raw = attrs.fontSize
  if (typeof raw === 'string') {
    const parsed = Number.parseFloat(raw)
    if (Number.isFinite(parsed) && parsed > 0) return parsed
  }
  const style = editor.getAttributes('docTextStyle') as {
    fontSize?: unknown
    sizeHalfPoints?: unknown
  }
  if (typeof style.fontSize === 'number') return style.fontSize
  const half = Number(style.sizeHalfPoints)
  if (Number.isFinite(half) && half > 0) return half / 2
  return undefined
}

/** Direct run size, then the rendered node's computed size as a fallback. */
function nodeSize(
  editor: Editor,
  pos: number,
  node: import('@tiptap/pm/model').Node,
): number | undefined {
  let direct: number | undefined
  node.forEach((child) => {
    if (direct !== undefined) return
    const mark = child.marks.find((m) => m.type.name === 'docTextStyle')
    const half = Number(mark?.attrs.sizeHalfPoints)
    if (Number.isFinite(half) && half > 0) direct = half / 2
  })
  if (direct !== undefined) return direct
  const dom = editor.view.nodeDOM(pos)
  if (typeof HTMLElement !== 'undefined' && dom instanceof HTMLElement) {
    const px = Number.parseFloat(globalThis.getComputedStyle?.(dom).fontSize ?? '')
    if (Number.isFinite(px) && px > 0) return px * 0.75
  }
  return undefined
}

/** Heading level conferred by paragraph styles (Word's Heading 1 lives here). */
function styleHeadingLevels(extras: AiDocExtras | undefined): Map<string, number> {
  const out = new Map<string, number>()
  for (const style of extras?.styles?.list() ?? []) {
    if (
      style.type === 'paragraph' &&
      typeof style.headingLevel === 'number' &&
      style.headingLevel > 0
    )
      out.set(style.styleId, style.headingLevel)
  }
  return out
}

/** Base size for a relative request: the target block's own size, not the caret's. */
function targetSize(
  editor: Editor,
  intent: string,
  hasSelection: boolean,
  styleLevels: Map<string, number>,
): number | undefined {
  const target = resolveTarget(intent, hasSelection)
  if (target.nodeType) {
    let found: number | undefined
    editor.state.doc.descendants((node, pos) => {
      if (found !== undefined) return false
      const isHeading = node.type.name === 'docHeading'
      const styleId = typeof node.attrs.styleId === 'string' ? node.attrs.styleId : ''
      const styleLevel = styleId ? styleLevels.get(styleId) : undefined
      if (target.nodeType === 'docHeading') {
        if (!isHeading && styleLevel === undefined) return true
        if (target.headingLevel !== undefined) {
          const level = isHeading ? Number(node.attrs.level) : styleLevel
          if (level !== target.headingLevel) return true
        }
      } else if (node.type.name !== target.nodeType) {
        return true
      }
      found = nodeSize(editor, pos, node)
      return false
    })
    if (found !== undefined) return found
  }
  return currentSize(editor)
}

/**
 * Execute an already-routed (or freshly routed) skill. `handled` is true only
 * when the execution itself ran — the pre-route path uses it to decide whether
 * the request can skip the main LLM.
 */
async function executeIntent(
  deps: DecideDeps,
  rawIntent: string,
  routedIn?: DecideRouteResult,
): Promise<DecideExecution> {
  const intent = rawIntent.trim()
  if (!intent) return { output: 'intent 不能为空' }
  if (!deps.enabled()) {
    return {
      output:
        '本地决策模型未启用或未就绪：请按常规方式自己选择工具完成这个请求（决策路由不可用，不等于功能不可用）。',
    }
  }
  const editor = deps.editor()
  const selection = editor.state.selection
  const hasSelection = !selection.empty
  const routed =
    routedIn ??
    (await deps.route({
      app: 'docs',
      intent,
      context: { hasSelection, hasDocument: true },
    }))

  if (routed.outcome === 'ask' && routed.alternatives.length > 0) {
    const options = routed.alternatives
      .map((alt) => `${alt.label}（${Math.round(alt.probability * 100)}%）`)
      .join('、')
    return {
      output: `决策模型不确定：${options}。请用一句话向用户确认到底想用哪个，不要自己猜。`,
      summary: 'ask user',
    }
  }
  if (routed.outcome !== 'skill' || !routed.skill) {
    return {
      output: `决策路由未接管（${routed.reason}）：请按常规方式自己选择工具完成这个请求。`,
      summary: 'fallback',
    }
  }
  if (NARRATE_SKILLS.has(routed.skill.id)) {
    const selected = editor.state.doc.textBetween(
      editor.state.selection.from,
      editor.state.selection.to,
      '\n',
    )
    if (!selected.trim()) {
      return { output: '请先选中要润色的文字。', summary: 'needs selection' }
    }
    return narratePolish(deps, selected)
  }
  if (!WIRED_SKILLS.has(routed.skill.id)) {
    return {
      output: `识别为「${routed.skill.label}」，但该技能的执行尚未接入（当前只接了字体/字号/行距）。请按常规方式完成，或告诉用户暂不支持。`,
      summary: 'not wired',
    }
  }

  const extras = deps.extras?.()
  const baseSize = targetSize(editor, intent, hasSelection, styleHeadingLevels(extras))
  const resolved = resolveDocsSkill(routed.skill.id as DocsSkillId, intent, {
    hasSelection,
    ...(baseSize !== undefined ? { currentSizePt: baseSize } : {}),
  })
  if (resolved.needsInput && resolved.needsInput.length > 0) {
    const asked = resolved.needsInput
      .map((field) => `${field.label}：${field.options.join(' / ')}`)
      .join('；')
    return { output: `还缺参数，请向用户确认——${asked}`, summary: 'needs input' }
  }

  const outcome = executeOps(editor, resolved.ops, {
    source: 'macro',
    ...(extras?.styles ? { styles: extras.styles } : {}),
  })
  if (!outcome.ok) {
    return { output: `执行失败：${outcome.error ?? outcome.summary}`, summary: 'failed' }
  }
  const changed = outcome.results.reduce((sum, result) => sum + (result.changed ?? 0), 0)
  return {
    output: `已执行：${resolved.explanation}（改动 ${changed} 处，可一次撤销）。`,
    summary: routed.skill.label,
    mutated: changed > 0,
    handled: true,
  }
}

export function createDecideSkill(deps: DecideDeps): {
  name: string
  description: string
  inputSchema: Record<string, unknown>
  executeTool: (call: { name: string; args: Record<string, unknown> }) => Promise<DecideExecution>
  executeIntent: (intent: string, routed?: DecideRouteResult) => Promise<DecideExecution>
} {
  return {
    name: 'decide',
    description:
      '把用户的操作要求交给本地决策模型，由它挑选技能并执行。参数传用户原话（intent）即可，不要自己拟参数。' +
      '当用户要求对文档做具体操作（字体、字号、行距、样式、批量转换等）时调用它。',
    inputSchema: {
      type: 'object',
      properties: {
        intent: { type: 'string', description: '用户的原始要求，逐字照抄，不要改写' },
      },
      required: ['intent'],
    },
    executeIntent: (intent, routed) => executeIntent(deps, intent, routed),
    executeTool: (call) =>
      executeIntent(deps, typeof call.args.intent === 'string' ? call.args.intent : ''),
  }
}
