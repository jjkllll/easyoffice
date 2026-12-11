import { useMemo } from 'react'
import type { Editor } from '@tiptap/core'
import { MacroBar as SharedMacroBar, type MacroBarAdapter } from '@easyoffice/ui/macro-bar'
import { retryDocsMacro, runDocsMacro, validateDocsMacro } from './host'

interface MacroBarProps {
  editor: Editor
  lang: string
  app?: string
  onOpenEditor: () => void
}

/** Docs wiring for the shared bar: docs macros, docs validation, the docs host. */
export function MacroBar({ editor, lang, app, onOpenEditor }: MacroBarProps): React.JSX.Element {
  const adapter = useMemo<MacroBarAdapter>(
    () => ({
      list: async () => {
        const bridge = window.macroApi
        if (!bridge) throw new Error('the macro host is unavailable in this window')
        const result = await bridge.list()
        return result.macros
          .map((entry) => entry.macro)
          .filter((macro) => macro.app === 'docs' || macro.app === 'any')
          .filter((macro) => macro.enabled !== false)
          .filter((macro) => validateDocsMacro(macro).length === 0)
      },
      run: (macro, inputs, opts) =>
        runDocsMacro(editor, macro, {
          inputs,
          signal: opts.signal,
          onEvent: opts.onEvent,
        }),
      pickDir: async () => {
        const result = await window.macroApi?.pickDir()
        return result?.ok ? result.path : undefined
      },
      retryFailed: (macro, opts) =>
        retryDocsMacro(editor, macro, { signal: opts.signal, onEvent: opts.onEvent }),
      onChanged: (handler) => window.macroApi?.onChanged(handler) ?? (() => undefined),
    }),
    [editor],
  )
  return (
    <SharedMacroBar
      adapter={adapter}
      lang={lang}
      app={app}
      onOpenEditor={onOpenEditor}
      selectionBlocked={editor.state.selection.empty}
    />
  )
}
