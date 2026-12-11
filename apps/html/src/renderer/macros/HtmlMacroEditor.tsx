import { useMemo } from 'react'
import {
  MacroEditor as SharedMacroEditor,
  type MacroEditorAdapter,
} from '@easyoffice/ui/macro-editor'
import { parseMacro } from '../../../../../packages/macros/src'
import type { HtmlAiDeps } from '../ai/AiPanel'
import { htmlMacroCatalog, runHtmlMacro, validateHtmlMacro } from './host'

interface HtmlMacroEditorProps {
  open: boolean
  lang: string
  deps: HtmlAiDeps
  draft: string | null
  onClose: () => void
}

export function HtmlMacroEditor({
  open,
  lang,
  deps,
  draft,
  onClose,
}: HtmlMacroEditorProps): React.JSX.Element {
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
        return validateHtmlMacro(parsed.parsed.macro)
      },
      newMacroText: `// 宏：新建宏
// 作用：描述这个宏做什么（这段注释会保留在文件里）
{
  id: "html.my-macro",
  app: "html",
  name: "新建宏",
  version: 1,
  scope: "document",
  steps: [
        { kind: 'htmlOps', ops: [{ op: 'str_replace', old: 'old', new: 'new' }] },
      ],
}
`,
      reference: htmlMacroCatalog()
        .capabilities.map((capability) => capability.usage ?? '')
        .join('\n\n'),
      dryRun: (macro) => runHtmlMacro(macro, { access: deps.access }, { dryRun: true }),
    }),
    [deps],
  )
  return (
    <SharedMacroEditor open={open} lang={lang} draft={draft} onClose={onClose} adapter={adapter} />
  )
}
