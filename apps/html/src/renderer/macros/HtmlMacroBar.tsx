import { useMemo } from 'react'
import { MacroBar as SharedMacroBar, type MacroBarAdapter } from '@easyoffice/ui/macro-bar'
import type { HtmlAiDeps } from '../ai/AiPanel'
import { runHtmlMacro, validateHtmlMacro } from './host'

interface HtmlMacroBarProps {
  lang: string
  app?: string
  deps: HtmlAiDeps
  onOpenEditor?: () => void
}

/** HTML wiring for the shared bar: the panel's document access drives the ops. */
export function HtmlMacroBar({
  lang,
  app,
  deps,
  onOpenEditor,
}: HtmlMacroBarProps): React.JSX.Element {
  const adapter = useMemo<MacroBarAdapter>(
    () => ({
      list: async () => {
        const bridge = window.macroApi
        if (!bridge) throw new Error('the macro host is unavailable in this window')
        const result = await bridge.list()
        return result.macros
          .map((entry) => entry.macro)
          .filter((macro) => macro.app === 'html')
          .filter((macro) => macro.enabled !== false)
          .filter((macro) => validateHtmlMacro(macro).length === 0)
      },
      run: (macro, inputs, opts) =>
        runHtmlMacro(
          macro,
          { access: deps.access },
          { inputs, signal: opts.signal, onEvent: opts.onEvent },
        ),
      onChanged: (handler) => window.macroApi?.onChanged(handler) ?? (() => undefined),
    }),
    [deps],
  )
  return <SharedMacroBar adapter={adapter} lang={lang} app={app} onOpenEditor={onOpenEditor} />
}
