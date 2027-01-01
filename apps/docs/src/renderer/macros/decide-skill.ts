import { executeOps } from '../ai/ops'
import type { Editor } from '@tiptap/core'
import type { AgentToolCall, AgentTransport } from '@easyoffice/agent-core'
import { DECISION_ROUTE_TIMEOUT_MS } from '@easyoffice/agent-core'

export { withDecideTool } from '@easyoffice/agent-core'
import {
  resolveDocsSkill,
  resolveTarget,
  type DocsOpTarget,
  type DocsSkillId,
} from './skill-params'
import { matchDocsQuickCommands, type QuickDocsCommand } from './quick-command'
import type { AiDocExtras } from '../ai/tools'
import { parsePrintIntent, type PrintContext } from '../print-intent'
import type { PrintJobRequest, PrintOutcome } from '../print-job'

/**
 * The `decide` tool: present only while the local decision model is enabled.
 * It routes the user's own words through the decision model, resolves the
 * parameters deterministically, and executes — so the model never sees the
 * feature catalogue and never invents a font size. The pre-route entry uses the
 * same execution with the decision model's explicit shadow/timeout contract.
 */

export interface DecideRouteResult {
  outcome: 'skill' | 'ask' | 'fallback'
  reason: string
  skill: { id: string; label: string } | null
  confidence: number
  alternatives: Array<{ id: string; label: string; probability: number }>
  latencyMs: number
  params?: Record<string, unknown>
}

export interface DecideDeps {
  /** is the decision path usable right now (enabled) */
  enabled(): boolean
  /** shadow mode: record only, never execute */
  decisionShadow?: () => boolean
  /** one-shot text transport (kept for future routed generation skills) */
  transport?: () => AgentTransport | null
  route(input: {
    app: string
    intent: string
    context?: Record<string, boolean>
    shadow?: boolean
  }): Promise<DecideRouteResult>
  /** test/embedding override for the 3s route timeout */
  routeTimeoutMs?: number
  editor(): Editor
  extras?: () => AiDocExtras | undefined
  /** headless print host (same pipeline as the print dialog) */
  print?: (request: PrintJobRequest) => Promise<PrintOutcome>
  /** page count/current page for natural-language print ranges */
  printContext?: () => PrintContext
}

export interface DecideExecution {
  output: string
  summary?: string
  isError?: boolean
  /** true when this call changed the document */
  mutated?: boolean
  /** true when the decision model actually handled the request (direct path may skip LLM) */
  handled?: boolean
  /** deterministic simple command: execute silently, without an assistant reply */
  silent?: boolean
}

/** Match + execution for a zero-model Docs quick command. */
export interface QuickIntentResult {
  command: QuickDocsCommand
  execution: DecideExecution
}

export interface QuickAsyncIntentResult {
  execution: DecideExecution
}

const WIRED_SKILLS = new Set<string>([
  'docs.set-font',
  'docs.set-size',
  'docs.set-spacing',
  'docs.set-alignment',
  'docs.set-indent',
  'docs.set-heading-level',
  'docs.set-list',
  'docs.text.format',
  'docs.find-replace',
  'docs.apply-style',
])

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
  targetOverride?: DocsOpTarget,
): number | undefined {
  const target = targetOverride ?? resolveTarget(intent, hasSelection)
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
        if (target.headingLevels !== undefined) {
          const level = isHeading ? Number(node.attrs.level) : styleLevel
          if (level === undefined || !target.headingLevels.includes(level)) return true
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

function targetFromParams(
  raw: Record<string, unknown> | undefined,
  hasSelection: boolean,
): DocsOpTarget | undefined {
  const value = raw?.target
  if (typeof value !== 'string') return undefined
  if (value === 'selection') return hasSelection ? { scope: 'selection' } : undefined
  if (value === 'document') return { scope: 'document' }
  if (value === 'all-headings') return { nodeType: 'docHeading' }
  if (value === 'all-subheadings') return { nodeType: 'docHeading', headingLevels: [2, 3, 4, 5, 6] }
  if (value === 'body') return { nodeType: 'docParagraph' }
  const level = /^level-([1-6])$/.exec(value)
  return level ? { nodeType: 'docHeading', headingLevel: Number(level[1]) } : undefined
}

/** A named paragraph style the user's own words identify; otherwise undefined. */
function namedParagraphStyle(
  extras: AiDocExtras | undefined,
  intent: string,
): { styleId: string; name: string } | undefined {
  const lower = intent.toLowerCase()
  const styles = (extras?.styles?.list() ?? [])
    .filter((s) => s.type === 'paragraph')
    .sort((a, b) => (b.name?.length ?? 0) - (a.name?.length ?? 0))
  return styles.find((s) => {
    const name = (s.name ?? '').trim().toLowerCase()
    const id = (s.styleId ?? '').trim().toLowerCase()
    return (name !== '' && lower.includes(name)) || (id !== '' && lower.includes(id))
  })
}

const fallback = (output: string, summary = 'fallback'): DecideExecution => ({
  output,
  summary,
  handled: false,
})

async function routeWithTimeout(
  deps: DecideDeps,
  input: { app: string; intent: string; context?: Record<string, boolean> },
): Promise<DecideRouteResult | null> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const routed = await Promise.race([
    deps.route(input).catch(() => null),
    new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), deps.routeTimeoutMs ?? DECISION_ROUTE_TIMEOUT_MS)
    }),
  ])
  if (timer !== undefined) clearTimeout(timer)
  return routed
}

/**
 * Deterministic execution of one known Docs quick skill. Shared by the local
 * decision route and the zero-model quick commands; no model ever picks the
 * parameters or the font size when the intent resolves here.
 */
function executeResolvedDocsSkill(
  deps: DecideDeps,
  skillId: string,
  intent: string,
  label: string,
  params?: Record<string, unknown>,
): DecideExecution {
  const editor = deps.editor()
  const hasSelection = !editor.state.selection.empty
  if (skillId === 'docs.apply-style') {
    const extras = deps.extras?.()
    const wanted = typeof params?.styleName === 'string' ? params.styleName.trim().toLowerCase() : ''
    const style =
      (wanted
        ? (extras?.styles?.list() ?? []).find(
            (entry) =>
              entry.type === 'paragraph' &&
              ((entry.name ?? '').trim().toLowerCase() === wanted ||
                (entry.styleId ?? '').trim().toLowerCase() === wanted),
          )
        : undefined) ?? namedParagraphStyle(extras, intent)
    if (!style) {
      return fallback(
        '本地决策模型选择了套用样式，但文档样式中没有可从原话解析的段落样式名：请向用户确认样式名，或按常规方式完成。',
      )
    }
    const override = targetFromParams(params, hasSelection)
    const target =
      override?.scope === 'selection'
        ? ({ scope: 'selection' } as const)
        : override?.scope === 'document'
          ? ({ scope: 'document' } as const)
          : hasSelection
            ? ({ scope: 'selection' } as const)
            : /全文|所有|全部|整个文档|整个|全部段落/.test(intent)
              ? ({ scope: 'document' } as const)
              : undefined
    if (!target) {
      return fallback(
        '套用样式需要明确的选区或“全文/所有段落”范围：请向用户确认目标范围，或按常规方式完成。',
      )
    }
    const outcome = executeOps(editor, [{ op: 'applyStyle', target, styleId: style.styleId }], {
      source: 'macro',
      ...(extras?.styles ? { styles: extras.styles } : {}),
    })
    if (!outcome.ok) {
      return fallback(`执行失败：${outcome.error ?? outcome.summary}`)
    }
    const changed = outcome.results.reduce((sum, result) => sum + (result.changed ?? 0), 0)
    if (changed === 0) {
      return fallback(
        `没有修改任何内容——文档里没有可套用「${style.name || style.styleId}」的目标。`,
        'no target',
      )
    }
    return {
      output: `已执行：把${target.scope === 'selection' ? '选中的段落' : '全文段落'}套用为「${style.name || style.styleId}」样式（改动 ${changed} 处，可一次撤销）。`,
      summary: label,
      mutated: true,
      handled: true,
      silent: true,
    }
  }
  if (!WIRED_SKILLS.has(skillId)) {
    return fallback(
      `识别为「${label}」，该请求需要主模型按常规工具/生成流程处理：请按常规方式完成，或向用户确认。`,
    )
  }
  const extras = deps.extras?.()
  const targetOverride = targetFromParams(params, hasSelection)
  const baseSize = targetSize(
    editor,
    intent,
    hasSelection,
    styleHeadingLevels(extras),
    targetOverride,
  )
  const resolved = resolveDocsSkill(skillId as DocsSkillId, intent, {
    hasSelection,
    ...(baseSize !== undefined ? { currentSizePt: baseSize } : {}),
    ...(targetOverride ? { target: targetOverride } : {}),
    ...(params ? { params } : {}),
  })
  if (resolved.needsInput && resolved.needsInput.length > 0) {
    const asked = resolved.needsInput
      .map((field) => `${field.label}：${field.options.join(' / ')}`)
      .join('；')
    return {
      output: `还缺参数，请向用户确认——${asked}`,
      summary: 'needs input',
      handled: false,
    }
  }
  const outcome = executeOps(editor, resolved.ops, {
    source: 'macro',
    ...(extras?.styles ? { styles: extras.styles } : {}),
  })
  if (!outcome.ok) {
    return fallback(`执行失败：${outcome.error ?? outcome.summary}`, 'failed')
  }
  const changed = outcome.results.reduce((sum, result) => sum + (result.changed ?? 0), 0)
  if (changed === 0) {
    return fallback(
      `没有修改任何内容——文档里没有找到“${label}”能作用的目标（例如对应级别的标题）。请选中要修改的段落，或说明具体范围。`,
      'no target',
    )
  }
  return {
    output: `已执行：${resolved.explanation}（改动 ${changed} 处，可一次撤销）。`,
    summary: label,
    mutated: true,
    handled: true,
    silent: true,
  }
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
  const editor = deps.editor()
  const selection = editor.state.selection
  const hasSelection = !selection.empty
  if (deps.decisionShadow?.() === true) {
    // Shadow mode records the route but never executes or replaces the LLM path.
    if (deps.enabled()) {
      void deps
        .route({
          app: 'docs',
          intent,
          context: { hasSelection, hasDocument: true },
          shadow: true,
        })
        .catch(() => {})
    }
    return fallback(
      '当前为本地决策模型影子模式：只记录路由，不执行操作；请按常规方式完成。',
      'shadow',
    )
  }
  if (!deps.enabled()) {
    return fallback(
      '本地决策模型未启用或未就绪：请按常规方式自己选择工具完成这个请求（决策路由不可用，不等于功能不可用）。',
    )
  }
  const routed =
    routedIn ??
    (await routeWithTimeout(deps, {
      app: 'docs',
      intent,
      context: { hasSelection, hasDocument: true },
    }))
  if (!routed) {
    return fallback('本地决策模型 1 秒内没有返回路由：请按常规方式自己选择工具完成这个请求。')
  }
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
    return fallback(`决策路由未接管（${routed.reason}）：请按常规方式自己选择工具完成这个请求。`)
  }
  return executeResolvedDocsSkill(deps, routed.skill.id, intent, routed.skill.label, routed.params)
}

export function createDecideSkill(deps: DecideDeps): {
  name: string
  description: string
  inputSchema: Record<string, unknown>
  executeTool: (call: AgentToolCall) => Promise<DecideExecution & { summary: string }>
  executeIntent: (intent: string, routed?: DecideRouteResult) => Promise<DecideExecution>
  executeQuickAsync: (intent: string) => Promise<QuickAsyncIntentResult | null>
  executeQuickIntent: (intent: string, beforeExecute?: () => void) => QuickIntentResult | null
} {
  return {
    name: 'decide',
    description:
      '把用户的操作要求交给本地决策模型，由它选择并执行简单确定的文档操作（字体、字号、行距、文档中可解析的命名段落样式等）。' +
      'intent 传用户原话，逐字照抄，不要自己拟参数。返回 fallback/ask/未接入/超时/影子模式时，请改用常规工具完成或向用户确认，不要循环重试。',
    inputSchema: {
      type: 'object',
      properties: {
        intent: { type: 'string', description: '用户的原始要求，逐字照抄，不要改写' },
      },
      required: ['intent'],
    },
    executeQuickAsync: async (intent) => {
      if (!deps.print) return null
      const parsed = parsePrintIntent(intent.trim(), deps.printContext?.() ?? {})
      if (!parsed) return null
      if (parsed.kind === 'clarify') {
        return {
          execution: {
            output: parsed.question,
            summary: '打印需要确认',
            handled: true,
            silent: false,
          },
        }
      }
      if (parsed.kind === 'error') {
        return {
          execution: {
            output: parsed.error,
            summary: '打印',
            isError: true,
            handled: true,
            silent: false,
          },
        }
      }
      try {
        const outcome = await deps.print(parsed.request)
        if (outcome.status === 'printed') {
          return {
            execution: {
              output: `已提交打印：${parsed.explanation}。`,
              summary: '打印',
              handled: true,
              silent: false,
            },
          }
        }
        if (outcome.status === 'cancelled') {
          return {
            execution: {
              output: '打印已取消（在系统对话框中取消）。',
              summary: '打印取消',
              handled: true,
              silent: false,
            },
          }
        }
        if (outcome.status === 'no-printer') {
          return {
            execution: {
              output: '没有可用的打印机：已打开打印对话框，请选择打印机、导出 PDF 或取消。',
              summary: '无打印机，已打开对话框',
              handled: true,
              silent: false,
            },
          }
        }
        return {
          execution: {
            output: `打印失败：${outcome.error}`,
            summary: '打印',
            isError: true,
            handled: true,
            silent: false,
          },
        }
      } catch (err) {
        return {
          execution: {
            output: `打印失败：${err instanceof Error ? err.message : String(err)}`,
            summary: '打印',
            isError: true,
            handled: true,
            silent: false,
          },
        }
      }
    },
    executeQuickIntent: (intent, beforeExecute) => {
      const text = intent.trim()
      const hasSelection = !deps.editor().state.selection.empty
      const commands = matchDocsQuickCommands(text, { hasSelection })
      if (commands.length === 0) return null
      beforeExecute?.()
      const first = commands[0]!
      if (commands.length === 1) {
        return {
          command: first,
          execution: executeResolvedDocsSkill(deps, first.skillId, text, first.label),
        }
      }
      const editor = deps.editor()
      const extras = deps.extras?.()
      const resolved = commands.map((command) => {
        const clause = command.intent ?? text
        const baseSize = targetSize(editor, clause, hasSelection, styleHeadingLevels(extras))
        return resolveDocsSkill(command.skillId, clause, {
          hasSelection,
          ...(baseSize !== undefined ? { currentSizePt: baseSize } : {}),
        })
      })
      const missing = resolved.find((entry) => entry.ops.length === 0 || (entry.needsInput?.length ?? 0) > 0)
      if (missing) {
        const detail =
          missing.needsInput
            ?.map((field) => `${field.label}：${field.options.join(' / ')}`)
            .join('；') ?? 'no target'
        return {
          command: first,
          execution: fallback(`还缺参数，请向用户确认——${detail}`, 'needs input'),
        }
      }
      const outcome = executeOps(
        editor,
        resolved.flatMap((entry) => entry.ops),
        {
          source: 'macro',
          ...(extras?.styles ? { styles: extras.styles } : {}),
        },
      )
      if (!outcome.ok) {
        return {
          command: first,
          execution: fallback(`执行失败：${outcome.error ?? outcome.summary}`),
        }
      }
      const changed = outcome.results.reduce((sum, result) => sum + (result.changed ?? 0), 0)
      if (changed === 0) {
        return {
          command: first,
          execution: fallback(
            `没有修改任何内容——文档里没有找到可执行「${commands.map((command) => command.label).join('、')}」的目标。请选中要修改的段落，或说明具体范围。`,
            'no target',
          ),
        }
      }
      return {
        command: first,
        execution: {
          output: `已执行：${resolved.map((entry) => entry.explanation).join('；')}（改动 ${changed} 处，可一次撤销）。`,
          summary: first.label,
          mutated: true,
          handled: true,
          silent: true,
        },
      }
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
