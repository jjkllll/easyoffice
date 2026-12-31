import { escapePromptText, type AgentSkill } from '@easyoffice/agent-core'
import basePrompt from './prompts/base.md?raw'
import { verifySheetsResponse } from './response-verify'
import { placeholderInstruction } from './redact'
import {
  DEFAULT_SHEETS_PROMPT_STATE,
  guidesForTurn,
  loadedGuidesNote,
  type SheetsPromptState,
} from './guides'
import { getSheetsTurnText, planSheetsContext } from './context-plan'
import {
  WORKBOOK_TOOLS,
  buildWorkbookContext,
  executeWorkbookTool,
  type ActiveSheetInfo,
  type SheetsSkillDeps,
} from './tools'

/** Local decision routing line: appended only while the local decision model is enabled. */
export const SHEETS_DECIDE_LINE =
  '- If decide is in the tool list and the user asks a simple deterministic sheet operation (freeze header, header/text/number format, alignment, explicit find-replace), call decide(intent=<verbatim request>), never invent parameters; fallback/ask/disabled -> normal tools or ask.'

interface WorkbookContextSnapshot {
  activeId: string
  activeName: string
  rows?: number | undefined
  columns?: number | undefined
  sheets: Array<{
    id: string
    name: string
    rows?: number | undefined
    columns?: number | undefined
  }>
}

function snapshotOf(info: ActiveSheetInfo): WorkbookContextSnapshot {
  const active = info.sheets.find((sheet) => sheet.id === info.sheetId)
  return {
    activeId: info.sheetId,
    activeName: info.sheetName,
    rows: active?.rows,
    columns: active?.columns,
    sheets: info.sheets.map((sheet) => ({
      id: sheet.id,
      name: sheet.name,
      rows: sheet.rows,
      columns: sheet.columns,
    })),
  }
}

function extentText(rows?: number, columns?: number): string {
  if (rows === undefined && columns === undefined) return 'unknown'
  return (rows ?? '?') + ' × ' + (columns ?? '?')
}

function quoteSheetText(value: string): string {
  return escapePromptText(JSON.stringify(value))
}

function sameSnapshot(a: WorkbookContextSnapshot, b: WorkbookContextSnapshot): boolean {
  return JSON.stringify(a) === JSON.stringify(b)
}

/** Content-free delta: sheet/range metadata only, never cell values or formulas. */
function workbookDeltaText(
  previous: WorkbookContextSnapshot,
  current: WorkbookContextSnapshot,
  mutated: boolean,
): string {
  if (!mutated && sameSnapshot(previous, current)) return ''
  const lines = ['Workbook changed during this run.']
  const sameActive = previous.activeId === current.activeId
  const activeChanged = !sameActive || previous.activeName !== current.activeName
  lines.push(
    (activeChanged ? 'Active sheet is now ' : 'Active sheet: ') +
      quoteSheetText(current.activeName) +
      ' (' + quoteSheetText(current.activeId) + ')' +
      (sameActive && activeChanged ? '; was ' + quoteSheetText(previous.activeName) : ''),
  )
  const extentChanged =
    sameActive && (previous.rows !== current.rows || previous.columns !== current.columns)
  if (extentChanged) {
    lines.push(
      'Active sheet data extent: ' +
        extentText(current.rows, current.columns) +
        ' (was ' +
        extentText(previous.rows, previous.columns) +
        ')',
    )
  } else {
    lines.push('Active sheet data extent: ' + extentText(current.rows, current.columns))
  }
  if (previous.sheets.length !== current.sheets.length) {
    lines.push(
      'Sheets: ' +
        current.sheets.length +
        ' (was ' +
        previous.sheets.length +
        ')',
    )
  }
  const previousById = new Map(previous.sheets.map((sheet) => [sheet.id, sheet]))
  const currentIds = new Set(current.sheets.map((sheet) => sheet.id))
  const changed: string[] = []
  for (const sheet of current.sheets) {
    const before = previousById.get(sheet.id)
    if (!before) {
      changed.push(
        'added ' +
          quoteSheetText(sheet.name) +
          ' (' +
          quoteSheetText(sheet.id) +
          '), extent ' +
          extentText(sheet.rows, sheet.columns),
      )
      continue
    }
    if (before.name !== sheet.name) {
      changed.push('renamed ' + quoteSheetText(before.name) + ' to ' + quoteSheetText(sheet.name))
    }
    if (before.rows !== sheet.rows || before.columns !== sheet.columns) {
      changed.push(
        quoteSheetText(sheet.name) +
          ' extent ' +
          extentText(sheet.rows, sheet.columns) +
          ' (was ' +
          extentText(before.rows, before.columns) +
          ')',
      )
    }
  }
  for (const sheet of previous.sheets) {
    if (!currentIds.has(sheet.id)) {
      changed.push('removed ' + quoteSheetText(sheet.name) + ' (' + quoteSheetText(sheet.id) + ')')
    }
  }
  if (changed.length > 0) {
    lines.push('Changed sheet metadata: ' + changed.slice(0, 8).join('; ') + (changed.length > 8 ? '; …' : ''))
  }
  lines.push(
    'Cell values and formulas are not included. Call read_range, read_formats, read_sheet_features, query_table or query_sql to verify current values before reporting or editing.',
  )
  return ['<workbook-delta>', ...lines, '</workbook-delta>'].join('\n')
}

/**
 * The workbook DSL as an AgentSkill: mirrors createDocsSkill's shape
 * (systemPrompt + tools + buildContext + executeTool) so it plugs into the
 * same packages/agent-core AgentLoop docs uses.
 *
 * Prompt layout: the always-loaded base prompt (prompts/base.md) stays small
 * — workflow, op catalog, cross-cutting discipline — while per-domain field
 * definitions and conventions live in prompts/guides/*.md, loaded on demand
 * via load_guide or deterministic high-confidence signals.
 */
export function createWorkbookSkill(
  deps: SheetsSkillDeps,
  promptState?: SheetsPromptState,
): AgentSkill {
  const prompt = promptState ?? DEFAULT_SHEETS_PROMPT_STATE
  let lastSnapshot: WorkbookContextSnapshot | null = null
  let mutatedSinceContext = false
  let escalateNextContext = false
  const observe = (call: { name: string }, execution: { output: string; isError?: boolean | undefined; mutated?: boolean | undefined }) => {
    if (execution.mutated) mutatedSinceContext = true
    if (call.name === 'get_workbook_context') escalateNextContext = true
    if (
      execution.isError &&
      /(?:(?:unknown|invalid|missing|not found).*sheet|sheet.*(?:not found|unknown|invalid|missing)|sheetId|range.*(?:outside|invalid|stale)|stale.*(?:range|context)|workbook.*(?:not ready|reopen))/i.test(
        execution.output,
      )
    )
      escalateNextContext = true
    return execution
  }
  return {
    id: 'sheets',
    get systemPrompt() {
      const base = basePrompt.trimEnd()
      return deps.decisionEnabled?.() ? `${base}\n${SHEETS_DECIDE_LINE}` : base
    },
    tools: WORKBOOK_TOOLS,
    buildContext: () => {
      const info = deps.getActiveSheetInfo()
      const text = getSheetsTurnText(prompt)
      const basePlan = planSheetsContext({
        text,
        hasSelection: Boolean(info.selection),
        hasCharts: (info.charts?.length ?? 0) > 0,
        hasMerges: (info.merges?.length ?? 0) > 0,
        hasKnownCells: info.knownAddresses.length > 0,
        hasLoadedViewport: Boolean(info.loadedRange),
        streaming: info.mode === 'lazy' && info.streaming === true,
        multiSheet: info.sheets.length > 1,
      })
      const plan = escalateNextContext
        ? {
            ...basePlan,
            options: {
              includeOtherSheets: true,
              includeCharts: true,
              includeMerges: true,
              includeKnownAddresses: true,
              includeLoadedViewport: true,
              includeStreamingDetail: true,
            },
          }
        : basePlan
      escalateNextContext = false
      lastSnapshot = snapshotOf(info)
      mutatedSinceContext = false
      const context = buildWorkbookContext(deps, plan.options)
      const guides = guidesForTurn(text, prompt)
      const index = deps.redactions?.()
      const labels = index?.isEmpty
        ? []
        : (info.sheets.flatMap((sheet) => index?.labelsFor(sheet.id) ?? []) ?? [])
      const redact = labels.length > 0 ? placeholderInstruction(labels) : ''
      return [guides, loadedGuidesNote(prompt), context, redact].filter(Boolean).join('\n\n')
    },
    buildMutationContext: () => {
      const current = snapshotOf(deps.getActiveSheetInfo())
      const previous = lastSnapshot
      lastSnapshot = current
      const mutated = mutatedSinceContext
      mutatedSinceContext = false
      if (!previous) return ''
      return workbookDeltaText(previous, current, mutated)
    },
    executeTool: (call, _signal) => {
      const result = executeWorkbookTool(call, deps, prompt)
      if (result instanceof Promise) {
        return result.then((execution) =>
          observe(call, execution) as typeof execution,
        )
      }
      return observe(call, result) as typeof result
    },
    verifyResponse: verifySheetsResponse,
  }
}
