import { useMemo } from 'react'
import { MacroBar as SharedMacroBar, type MacroBarAdapter } from '@easyoffice/ui/macro-bar'
import { runPdfMacro, validatePdfMacro } from './host'
import { getPdfMacroRuntime } from './registry'

interface PdfMacroBarProps {
  lang: string
  app?: string
  onOpenEditor?: () => void
}

/** PDF wiring for the shared bar: apply_ops macros + the app's edit executor. */
export function PdfMacroBar({ lang, app, onOpenEditor }: PdfMacroBarProps): React.JSX.Element {
  const adapter = useMemo<MacroBarAdapter>(
    () => ({
      list: async () => {
        const bridge = window.macroApi
        if (!bridge) throw new Error('the macro host is unavailable in this window')
        const result = await bridge.list()
        return result.macros
          .map((entry) => entry.macro)
          .filter((macro) => macro.app === 'pdf')
          .filter((macro) => macro.enabled !== false)
          .filter((macro) => validatePdfMacro(macro).length === 0)
      },
      run: (macro, inputs, opts) => {
        const runtime = getPdfMacroRuntime()
        if (!runtime) {
          return Promise.resolve({
            ok: false,
            macroId: macro.id,
            dryRun: false,
            changed: 0,
            steps: [],
            stop: { reason: 'error' as const, message: 'no PDF is open' },
          })
        }
        return runPdfMacro(macro, runtime, {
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
