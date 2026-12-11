import { useMemo } from 'react'
import { MacroBar as SharedMacroBar, type MacroBarAdapter } from '@easyoffice/ui/macro-bar'
import type { MarkdownAiDeps } from '../ai/AiPanel'
import { runMarkdownMacro, validateMarkdownMacro } from './host'

interface MarkdownMacroBarProps {
  lang: string
  app?: string
  deps: MarkdownAiDeps
  onOpenEditor?: () => void
}

/** Markdown wiring for the shared bar: the panel's own deps drive the ops. */
export function MarkdownMacroBar({
  lang,
  app,
  deps,
  onOpenEditor,
}: MarkdownMacroBarProps): React.JSX.Element {
  const adapter = useMemo<MacroBarAdapter>(
    () => ({
      list: async () => {
        const bridge = window.macroApi
        if (!bridge) throw new Error('the macro host is unavailable in this window')
        const result = await bridge.list()
        return result.macros
          .map((entry) => entry.macro)
          .filter((macro) => macro.app === 'markdown')
          .filter((macro) => macro.enabled !== false)
          .filter((macro) => validateMarkdownMacro(macro).length === 0)
      },
      run: (macro, inputs, opts) =>
        runMarkdownMacro(
          macro,
          {
            getEditor: () => deps.getEditor(),
            getFrontmatter: () => deps.getFrontmatter(),
            setFrontmatter: (inner) => deps.setFrontmatter(inner),
          },
          { inputs, signal: opts.signal, onEvent: opts.onEvent },
        ),
      onChanged: (handler) => window.macroApi?.onChanged(handler) ?? (() => undefined),
    }),
    [deps],
  )
  return (
    <SharedMacroBar
      adapter={adapter}
      lang={lang}
      app={app}
      onOpenEditor={onOpenEditor}
      selectionBlocked={deps.getEditor()?.state.selection.empty ?? true}
    />
  )
}
