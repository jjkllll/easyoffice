/// <reference types="vite/client" />

import type { DesktopApi } from '../shared/ipc'
import type { ProjectApi } from '@easyoffice/project-store'
import type { MacroBridge } from '../../../../packages/macros/src'

declare global {
  interface Window {
    desktop: DesktopApi
    projectApi: ProjectApi
    /** absent in standalone docs mode, where the shell (the macro host) is not running */
    macroApi?: MacroBridge
  }
}

export {}
