import { useMemo } from 'react'
import { MacroBar as SharedMacroBar, type MacroBarAdapter } from '@easyoffice/ui/macro-bar'
import type { ImageSkillHost } from '../ai-skill'
import { runImageMacro, validateImageMacro } from './host'

interface ImageMacroBarProps {
  host: ImageSkillHost
  app?: string
  onOpenEditor?: () => void
}

/** Image wiring for the shared bar: the same host the photo tools call. */
export function ImageMacroBar({ host, app, onOpenEditor }: ImageMacroBarProps): React.JSX.Element {
  const adapter = useMemo<MacroBarAdapter>(
    () => ({
      list: async () => {
        const bridge = window.macroApi
        if (!bridge) throw new Error('the macro host is unavailable in this window')
        const result = await bridge.list()
        return result.macros
          .map((entry) => entry.macro)
          .filter((macro) => macro.app === 'image')
          .filter((macro) => macro.enabled !== false)
          .filter((macro) => validateImageMacro(macro).length === 0)
      },
      run: (macro, inputs, opts) =>
        runImageMacro(macro, { host }, { inputs, signal: opts.signal, onEvent: opts.onEvent }),
      onChanged: (handler) => window.macroApi?.onChanged(handler) ?? (() => undefined),
    }),
    [host],
  )
  return (
    <SharedMacroBar
      adapter={adapter}
      lang={document.documentElement.lang || 'en'}
      app={app}
      onOpenEditor={onOpenEditor}
    />
  )
}
