import { useMemo } from 'react'
import { MacroBar as SharedMacroBar, type MacroBarAdapter } from '@easyoffice/ui/macro-bar'
import { runSheetsMacro, validateSheetsMacro } from './host'
import { getSheetsMacroRuntime } from './registry'

interface SheetsMacroBarProps {
  lang: string
  app?: string
  onOpenEditor?: () => void
}

/** Sheets wiring for the shared bar: workbook macros + the app's executor. */
export function SheetsMacroBar({
  lang,
  app,
  onOpenEditor,
}: SheetsMacroBarProps): React.JSX.Element {
  const adapter = useMemo<MacroBarAdapter>(
    () => ({
      list: async () => {
        const bridge = window.macroApi
        if (!bridge) throw new Error('the macro host is unavailable in this window')
        const result = await bridge.list()
        return result.macros
          .map((entry) => entry.macro)
          .filter((macro) => macro.app === 'sheets')
          .filter((macro) => macro.enabled !== false)
          .filter((macro) => validateSheetsMacro(macro).length === 0)
      },
      run: (macro, inputs, opts) => {
        const runtime = getSheetsMacroRuntime()
        if (!runtime) {
          return Promise.resolve({
            ok: false,
            macroId: macro.id,
            dryRun: false,
            changed: 0,
            steps: [],
            stop: { reason: 'error' as const, message: 'no workbook is open' },
          })
        }
        return runSheetsMacro(macro, runtime, {
          inputs,
          signal: opts.signal,
          onEvent: opts.onEvent,
        })
      },
      onChanged: (handler) => window.macroApi?.onChanged(handler) ?? (() => undefined),
    }),
    [],
  )
  return <SharedMacroBar adapter={adapter} lang={lang} app={app} onOpenEditor={onOpenEditor} />
}
