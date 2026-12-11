import { useMemo } from 'react'
import {
  MacroEditor as SharedMacroEditor,
  type MacroEditorAdapter,
} from '@easyoffice/ui/macro-editor'
import { parseMacro } from '../../../../../packages/macros/src'
import { runSheetsMacro, sheetsMacroCatalog, validateSheetsMacro } from './host'
import { getSheetsMacroRuntime } from './registry'

interface SheetsMacroEditorProps {
  open: boolean
  lang: string
  draft: string | null
  onClose: () => void
}

/** Sheets wiring for the shared macro editor: workbook catalog + grid-free dry run. */
export function SheetsMacroEditor({
  open,
  lang,
  draft,
  onClose,
}: SheetsMacroEditorProps): React.JSX.Element {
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
        return validateSheetsMacro(parsed.parsed.macro)
      },
      newMacroText: `// 宏：新建宏
// 作用：描述这个宏做什么（这段注释会保留在文件里）
{
  id: "sheets.my-macro",
  app: "sheets",
  name: "新建宏",
  version: 1,
  scope: "document",
  steps: [
        { kind: 'sheetOps', ops: [{ op: 'set_freeze', sheetId: '$active', rows: 1, columns: 0 }] },
      ],
}
`,
      reference: sheetsMacroCatalog()
        .capabilities.map((capability) => capability.usage ?? '')
        .join('\n\n'),
      dryRun: (macro) => {
        const runtime = getSheetsMacroRuntime()
        if (!runtime) {
          return Promise.resolve({
            ok: false,
            macroId: macro.id,
            dryRun: true,
            changed: 0,
            steps: [],
            stop: { reason: 'error' as const, message: 'no workbook is open' },
          })
        }
        return runSheetsMacro(macro, runtime, { dryRun: true })
      },
    }),
    [],
  )
  return (
    <SharedMacroEditor open={open} lang={lang} draft={draft} onClose={onClose} adapter={adapter} />
  )
}
