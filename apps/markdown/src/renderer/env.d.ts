/// <reference types="vite/client" />

import type { ProjectApi } from '@easyoffice/project-store'
import type { MarkdownApi } from '../shared/ipc'
import type { MacroBridge } from '../../../../packages/macros/src'

declare global {
  interface Window {
    markdownApi: MarkdownApi
    projectApi?: Pick<ProjectApi, 'resolveChat' | 'appendChat' | 'loadChat' | 'rebindChat'>
    /** absent outside the desktop shell */
    macroApi?: MacroBridge
  }
}

export {}
