import { useMemo } from 'react'
import {
  MacroEditor as SharedMacroEditor,
  type MacroEditorAdapter,
} from '@easyoffice/ui/macro-editor'
import { parseMacro } from '../../../../../packages/macros/src'
import type { MarkdownAiDeps } from '../ai/AiPanel'
import { markdownMacroCatalog, runMarkdownMacro, validateMarkdownMacro } from './host'

interface MarkdownMacroEditorProps {
  open: boolean
  lang: string
  deps: MarkdownAiDeps
  draft: string | null
  onClose: () => void
}

export function MarkdownMacroEditor({
  open,
  lang,
  deps,
  draft,
  onClose,
}: MarkdownMacroEditorProps): React.JSX.Element {
  const adapter = useMemo<MacroEditorAdapter>(
    () => ({
      list: async () => {
        const bridge = window.macroApi
        if (!bridge) throw new Error('the macro host is unavailable in this window')
        return bridge.list()
      },
      save: async (text) => {
        const bridge = window.macroApi
        if (!bridge) throw new Error('the macro host is unavailable in this window')
        return bridge.save(text)
      },
      remove: async (id) => {
        const bridge = window.macroApi
        if (!bridge) throw new Error('the macro host is unavailable in this window')
        return bridge.remove(id)
      },
      history: async (id) => {
        const bridge = window.macroApi
        if (!bridge) throw new Error('the macro host is unavailable in this window')
        return bridge.history(id)
      },
      validate: (text) => {
        const parsed = parseMacro(text)
        if (!parsed.ok) return [parsed.error]
        return validateMarkdownMacro(parsed.parsed.macro)
      },
      newMacroText: `// 宏：新建宏
// 作用：描述这个宏做什么（这段注释会保留在文件里）
{
  id: "markdown.my-macro",
  app: "markdown",
  name: "新建宏",
  version: 1,
  scope: "document",
  steps: [
        { kind: 'mdOps', ops: [{ op: 'setBlockType', target: 'selection', type: 'blockquote' }] },
      ],
}
`,
      reference: markdownMacroCatalog()
        .capabilities.map((capability) => capability.usage ?? '')
        .join('\n\n'),
      dryRun: (macro) =>
        runMarkdownMacro(
          macro,
          {
            getEditor: () => deps.getEditor(),
            getFrontmatter: () => deps.getFrontmatter(),
            setFrontmatter: (inner) => deps.setFrontmatter(inner),
          },
          { dryRun: true },
        ),
    }),
    [deps],
  )
  return (
    <SharedMacroEditor open={open} lang={lang} draft={draft} onClose={onClose} adapter={adapter} />
  )
}
