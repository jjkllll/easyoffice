import type { SheetsMacroDeps } from './host'

/**
 * The workbook executor is owned by the app component (it holds the Univer
 * runtime); the macro bar lives inside the AI panel. A tiny registry lets the
 * panel reach the executor without threading a dozen props through the shell.
 */
let runtime: SheetsMacroDeps | null = null

export function setSheetsMacroRuntime(value: SheetsMacroDeps | null): void {
  runtime = value
}

export function getSheetsMacroRuntime(): SheetsMacroDeps | null {
  return runtime
}
