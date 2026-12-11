declare module '*.md?raw' {
  const content: string
  export default content
}

import type { DesktopApi } from '../shared/desktop-api'
import type { ProjectApi } from '@easyoffice/project-store'
import type { MacroBridge } from '../../../../packages/macros/src'

declare global {
  interface Window {
    readonly desktopApi: DesktopApi
    readonly projectApi: ProjectApi
    /** absent outside the desktop shell */
    readonly macroApi?: MacroBridge
    /** the frame's spell engine, bridged from webFrame in the preload */
    readonly nativeSpell?: {
      readonly isWordMisspelled: (word: string) => boolean
      readonly getWordSuggestions: (word: string) => string[]
    }
  }
}

export {}
