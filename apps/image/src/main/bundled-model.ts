import { existsSync } from 'node:fs'
import { join } from 'node:path'

/**
 * The matting weight the main installer ships as a read-only resource
 * (resources/models/matting/u2netp.onnx). A weight the user downloaded or
 * imported into userData still wins (docs/bundled-models-design.md).
 */
export const BUNDLED_MATTING_MODEL_SUBDIR = join('models', 'matting')

export function bundledMattingModelPath(
  modelId: string,
  resourcesPath: string | undefined,
  appPath: string,
): string | null {
  const rel = join(BUNDLED_MATTING_MODEL_SUBDIR, modelId + '.onnx')
  const candidates = [
    ...(resourcesPath ? [join(resourcesPath, rel)] : []),
    join(appPath, '..', '..', 'build', rel),
    join(appPath, 'build', rel),
  ]
  return candidates.find((path) => existsSync(path)) ?? null
}
