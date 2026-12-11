import type { PdfMacroDeps } from './host'

/** Registered by the app component; the macro bar lives inside the AI panel. */
let runtime: PdfMacroDeps | null = null

export function setPdfMacroRuntime(value: PdfMacroDeps | null): void {
  runtime = value
}

export function getPdfMacroRuntime(): PdfMacroDeps | null {
  return runtime
}
