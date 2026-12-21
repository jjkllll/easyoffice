import type { AgentSkill } from '@easyoffice/agent-core'
import basePrompt from './prompts/base.md?raw'
import { verifySheetsResponse } from './response-verify'
import { placeholderInstruction } from './redact'
import { loadedGuidesNote } from './guides'
import {
  WORKBOOK_TOOLS,
  buildWorkbookContext,
  executeWorkbookTool,
  type SheetsSkillDeps,
} from './tools'

/** Local decision routing line: appended only while the local decision model is enabled. */
export const SHEETS_DECIDE_LINE =
  '- If decide is in the tool list and the user asks a simple deterministic sheet operation (freeze header, header/text/number format, alignment, explicit find-replace), call decide(intent=<verbatim request>), never invent parameters; fallback/ask/disabled -> normal tools or ask.'

/**
 * The workbook DSL as an AgentSkill: mirrors createDocsSkill's shape
 * (systemPrompt + tools + buildContext + executeTool) so it plugs into the
 * same packages/agent-core AgentLoop docx uses.
 *
 * Prompt layout: the always-loaded base prompt (prompts/base.md) stays small
 * — workflow, op catalog, cross-cutting discipline — while per-domain field
 * definitions and conventions live in prompts/guides/*.md, loaded on demand
 * via load_guide.
 *
 * The base prompt is imported raw and therefore fixed at build time, so the
 * placeholder section is a getter rather than a string: which labels exist is
 * a property of the open workbook, and a model told about a placeholder that
 * is not there — or not told about one that is — misreads the sheet either way.
 */
export function createWorkbookSkill(deps: SheetsSkillDeps): AgentSkill {
  return {
    id: 'sheets',
    get systemPrompt() {
      const base = basePrompt.trimEnd()
      return deps.decisionEnabled?.() ? `${base}\n${SHEETS_DECIDE_LINE}` : base
    },
    tools: WORKBOOK_TOOLS,
    buildContext: () => {
      const context = buildWorkbookContext(deps)
      const index = deps.redactions?.()
      const labels = index?.isEmpty
        ? []
        : (deps.getActiveSheetInfo().sheets.flatMap((sheet) => index?.labelsFor(sheet.id) ?? []) ??
          [])
      const redact = labels.length > 0 ? placeholderInstruction(labels) : ''
      return [context, loadedGuidesNote(), redact].filter(Boolean).join('\n\n')
    },
    executeTool: (call) => executeWorkbookTool(call, deps),
    verifyResponse: verifySheetsResponse,
  }
}
