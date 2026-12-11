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

const PROMPT = `## Macros
When the user wants a repeatable action ("做一个宏", "保存成按钮", "以后都按这个格式排版"), build one and call create_macro.

### The file
- JSON5 data, never code: { id, app, name, description, version: 1, requires: [...], scope, inputs?, forEach?, steps, requiresConfirm?, origin: "model" }.
- Keep // comments above every step: the user reads and edits this file, and dropping them loses their annotations.
- origin must be "model". Never set enabled: false.

### Steps
- Inside an editor, steps are the ops you already know: { kind: "docOps", ops: [...] } for docs (apply_ops vocabulary), sheetOps/pdfOps/mdOps/htmlOps/imageOps for the other editors — a macro may only use the kind of the app it runs in (app must match, e.g. app: "docs").
- app: "any" is the cross-app file pipeline: cli / fs / ai steps only, plus the loading window's own ops kind. Use it for "convert everything in this folder", "archive these images", "extract from each PDF".
- cli: { kind: "cli", input: { args: ["convert", "\${file.path}", "--to", "pdf", "--out", "..."], roots: ["\${inputs.dir}"] } } — allowed commands: info, convert, create, docs, sheet, slides, pdf, render, merge, guide, capabilities. Never --force.
- fs: { kind: "fs", input: { op: "copy"|"move"|"rename"|"mkdir", from?, to, roots: [...] } } — never overwrites.
- ai: { kind: "ai", input: { prompt, system?, json?: true } } — ONE non-streaming call; put "只输出……" in system so the answer is usable.
- Every cli/fs step MUST declare roots, and those roots must be paths the user chose at run time (\${inputs.dir}), never a literal path outside it.

### Reuse, don't duplicate
- Targets are selectors, not block indexes: { nodeType: "docHeading", headingLevel: 1 }, { scope: "document" }, or "selection" — a macro with blockIndexes breaks on the next document.
- Prefer ONE bulk op (fill_range / copy_range / sort_range / format_range) over hundreds of per-cell ops.
- If the request is really a settings change or a one-off edit, say so instead of writing a macro.

### Inputs and batches
- Ask for what varies: inputs: [{ name: "dir", type: "dir", label: "文件夹", required: true }], { name: "style", type: "select", options: [...] }.
- A batch is forEach: { over: "\${inputs.dir}", glob: "**/*.docx", as: "file" }; inside, use \${file.path|name|stem|ext}. \${steps.<id>.data} is only valid inside the SAME batch item.
- Whole-folder work belongs in a batch macro, not in 40 steps.

### Safety
- requiresConfirm: ["write"] for anything that edits a document; ["destructive"] for deleting pages/blocks/cells that only Undo can recover.
- Never write a step that deletes data without that flag.
- Never reference a path outside the folder the user picked; never invent a command or an op name.

create_macro only opens the editor: never claim the macro was created, saved or applied. The user presses Save.`

export function createMacroSkill(deps: CreateMacroDeps): AgentSkill {
  return {
    id: 'macros',
    systemPrompt: PROMPT,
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
