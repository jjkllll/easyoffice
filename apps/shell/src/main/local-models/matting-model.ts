import { existsSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { app } from 'electron'

/**
 * Matting weights live under the user profile when downloaded/imported, or in
 * the read-only resources/models/matting folder shipped by the installer
 * (docs/bundled-models-design.md). A user copy overrides the bundled one.
 */
export function userMattingModelPath(id: string): string {
  return join(app.getPath('userData'), 'models', id + '.onnx')
}

export function bundledMattingModelPath(id: string): string | null {
  const rel = join('models', 'matting', id + '.onnx')
  let appPath = ''
  try {
    appPath = app.getAppPath()
  } catch {
    // custom/test harness without an Electron app path
  }
  const candidates = [
    ...(process.resourcesPath ? [join(process.resourcesPath, rel)] : []),
    ...(appPath ? [join(appPath, '..', '..', 'build', rel), join(appPath, 'build', rel)] : []),
  ]
  return candidates.find((path) => existsSync(path)) ?? null
}

export interface ChosenMattingModel {
  path: string
  bytes: number
  bundled: boolean
}

/** Pure selection rule: a usable user copy wins; else the bundled copy. */
export function pickMattingModel(
  userPath: string,
  bundledPath: string | null,
  minBytes: number,
  sizeOf: (path: string) => number,
): ChosenMattingModel {
  const userBytes = sizeOf(userPath)
  const threshold = Math.max(1, minBytes)
  if (userBytes >= threshold) return { path: userPath, bytes: userBytes, bundled: false }
  if (bundledPath) {
    const bytes = sizeOf(bundledPath)
    if (bytes >= threshold) return { path: bundledPath, bytes, bundled: true }
  }
  return { path: userPath, bytes: userBytes, bundled: false }
}

export function activeMattingModel(id: string, minBytes = 1): ChosenMattingModel {
  return pickMattingModel(
    userMattingModelPath(id),
    bundledMattingModelPath(id),
    minBytes,
    (path) => {
      try {
        return statSync(path).size
      } catch {
        return 0
      }
    },
  )
}
