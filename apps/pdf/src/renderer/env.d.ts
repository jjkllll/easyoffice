/// <reference types="vite/client" />

import type { PdfApi } from '../shared/ipc'
import type { MacroBridge } from '../../../../packages/macros/src'

declare global {
  interface Window {
    pdfApi: PdfApi
    /** absent outside the desktop shell */
    macroApi?: MacroBridge
  }
}

export {}
