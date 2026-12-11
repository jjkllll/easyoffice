/// <reference types="vite/client" />

import type { ProjectApi } from '@easyoffice/project-store'
import type { HtmlApi } from '../shared/ipc'
import type { MacroBridge } from '../../../../packages/macros/src'

declare global {
  interface Window {
    htmlApi: HtmlApi
    projectApi?: Pick<ProjectApi, 'resolveChat' | 'appendChat' | 'loadChat' | 'rebindChat'>
    /** absent outside the desktop shell */
    macroApi?: MacroBridge
  }
}

export {}
