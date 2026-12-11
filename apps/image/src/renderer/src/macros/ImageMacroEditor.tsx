import { useMemo } from 'react'
import {
  MacroEditor as SharedMacroEditor,
  type MacroEditorAdapter,
} from '@easyoffice/ui/macro-editor'
import { parseMacro } from '../../../../../../packages/macros/src'
import type { ImageSkillHost } from '../ai-skill'
import { imageMacroCatalog, runImageMacro, validateImageMacro } from './host'

interface ImageMacroEditorProps {
  open: boolean
  lang: string
  host: ImageSkillHost
  draft: string | null
  onClose: () => void
}

export function ImageMacroEditor({
  open,
  lang,
  host,
  draft,
  onClose,
}: ImageMacroEditorProps): React.JSX.Element {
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
        return validateImageMacro(parsed.parsed.macro)
      },
      newMacroText: `// 宏：新建宏
// 作用：描述这个宏做什么（这段注释会保留在文件里）
{
  id: "image.my-macro",
  app: "image",
  name: "新建宏",
  version: 1,
  scope: "document",
  steps: [
        { kind: 'imageOps', ops: [{ op: 'autoEnhance' }] },
      ],
}
`,
      reference: imageMacroCatalog()
        .capabilities.map((capability) => capability.usage ?? '')
        .join('\n\n'),
      dryRun: (macro) => runImageMacro(macro, { host }, { dryRun: true }),
    }),
    [host],
  )
  return (
    <SharedMacroEditor open={open} lang={lang} draft={draft} onClose={onClose} adapter={adapter} />
  )
}
