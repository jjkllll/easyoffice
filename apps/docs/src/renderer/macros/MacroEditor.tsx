import { useMemo } from 'react'
import type { Editor } from '@tiptap/core'
import {
  MacroEditor as SharedMacroEditor,
  type MacroEditorAdapter,
} from '@easyoffice/ui/macro-editor'
import { parseMacro } from '../../../../../packages/macros/src'
import { docsMacroCatalog, runDocsMacro, validateDocsMacro } from './host'

interface MacroEditorProps {
  open: boolean
  lang: string
  editor: Editor
  draft: string | null
  onClose: () => void
}

/** Docs wiring for the shared macro editor: docs catalog + live-document dry run. */
export function MacroEditor({
  open,
  lang,
  editor,
  draft,
  onClose,
}: MacroEditorProps): React.JSX.Element {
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
        return validateDocsMacro(parsed.parsed.macro)
      },
      reference: docsMacroCatalog()
        .capabilities.map((capability) => capability.usage ?? '')
        .join('\n\n'),
      newMacroText: `// 宏：新建宏
// 作用：描述这个宏做什么（这段注释会保留在文件里）
{
  id: "docs.my-macro",
  app: "docs",
  name: "新建宏",
  version: 1,
  scope: "document",
  steps: [
        {
          kind: 'docOps',
          ops: [{ op: 'setFont', target: { scope: 'document' }, fontSize: 12 }],
        },
      ],
}
`,
      dryRun: (macro) => runDocsMacro(editor, macro, { dryRun: true }),
    }),
    [editor],
  )
  return (
    <SharedMacroEditor open={open} lang={lang} draft={draft} onClose={onClose} adapter={adapter} />
  )
}
