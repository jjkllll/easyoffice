import type { AgentSkill } from '@easyoffice/agent-core'
import { parseMacro, validateMacro } from '../../../../../packages/macros/src'
import { docsMacroCatalog } from './host'

export interface CreateMacroDeps {
  /** show the generated text in the editor (the user saves; the tool never does) */
  open(text: string): void
  /** dry-run the macro against the live editor; resolve [] when it is runnable */
  preview?(text: string): Promise<string[]>
  /** every macro already installed, so the model can extend instead of duplicate */
  listExisting?(): Promise<string[]>
}

export function createMacroSkill(deps: CreateMacroDeps): AgentSkill {
  return {
    id: 'macros',
    // Rules live in the on-demand macros stage guide (prompt-packs.ts).
    systemPrompt: '',
    tools: [
      {
        name: 'list_macros',
        description:
          'List the macros that already exist (id, app, name, steps). Call this before creating one so an existing macro is edited instead of duplicated.',
        inputSchema: { type: 'object', properties: {} },
      },
      {
        name: 'create_macro',
        description:
          'Open the macro editor with a complete JSON5 macro document. The user reviews and saves it; nothing is applied by this call. Use after the user asks for a reusable formatting/editing action.',
        inputSchema: {
          type: 'object',
          properties: {
            text: {
              type: 'string',
              description: 'the whole macro document as JSON5, comments included',
            },
          },
          required: ['text'],
        },
      },
    ],
    executeTool: async (call) => {
      if (call.name === 'list_macros') {
        const existing = (await deps.listExisting?.()) ?? []
        return {
          output: existing.length > 0 ? existing.join('\n') : 'no macros installed yet',
          summary: 'list macros',
        }
      }
      if (call.name !== 'create_macro') {
        return { output: `Unknown tool: ${call.name}`, isError: true, summary: call.name }
      }
      const text = (call.input as { text?: unknown }).text
      if (typeof text !== 'string' || text.trim() === '') {
        return {
          output: 'text must be the whole macro document',
          isError: true,
          summary: 'macro rejected',
        }
      }
      const parsed = parseMacro(text)
      if (!parsed.ok) {
        return { output: parsed.error, isError: true, summary: 'macro rejected' }
      }
      const issues = validateMacro(parsed.parsed.macro, {
        app: 'docs',
        catalog: docsMacroCatalog(),
      }).map((issue) => `${issue.at}: ${issue.message}`)
      if (issues.length > 0) {
        return { output: issues.join('\n'), isError: true, summary: 'macro rejected' }
      }
      const previewIssues = (await deps.preview?.(text)) ?? []
      deps.open(text)
      if (previewIssues.length > 0) {
        return {
          output: `Opened in the editor, but the dry run failed:\n${previewIssues.join('\n')}\nFix it and call create_macro again.`,
          isError: true,
          summary: 'macro draft (dry run failed)',
        }
      }
      return {
        output:
          'The macro draft is open in the editor with its JSON5 and comments. The user must review and press Save; do not claim it was created or applied.',
        mutated: false,
        summary: 'macro draft',
      }
    },
  }
}
