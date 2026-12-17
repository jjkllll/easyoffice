import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { basename, extname, join } from 'node:path'
import { isDecisionModel } from '../../../../../packages/local-models/src'
import { readGguf } from './gguf'
import { modelDir } from './download'

/**
 * Import a GGUF file the user already has. The file stays where it is (copying
 * a 30 GB model just to "manage" it would be rude); the manifest records both
 * the file name and its absolute path, so the loader and the list agree.
 */

export interface ImportedModel {
  id: string
  label: string
  path: string
  paramsB: number
  quantization: string
  contextTokens: number
  toolCalling: boolean
}

/** `Qwen2.5-7B-Instruct-Q4_K_M.gguf` → `qwen2.5-7b-instruct-q4-k-m`. */
export function modelIdFromFile(file: string): string {
  const stem = basename(file, extname(file))
  return stem
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
}

/** Every `.gguf` in one folder, for a folder import. */
export function findGgufs(dir: string): string[] {
  try {
    return readdirSync(dir)
      .filter((name) => name.toLowerCase().endsWith('.gguf'))
      .map((name) => join(dir, name))
  } catch {
    return []
  }
}

interface ManifestShape {
  sourcePath?: unknown
  api?: unknown
  role?: unknown
  decisionCapable?: unknown
}

function readManifest(modelId: string): ManifestShape | null {
  try {
    return JSON.parse(
      readFileSync(join(modelDir(modelId), 'manifest.json'), 'utf8'),
    ) as ManifestShape
  } catch {
    return null
  }
}

/** Absolute weight path of an imported model, or null when it moved away. */
export function importedModelPath(modelId: string): string | null {
  const manifest = readManifest(modelId)
  const path = manifest && typeof manifest.sourcePath === 'string' ? manifest.sourcePath : ''
  return path && existsSync(path) ? path : null
}

/** Imported models carry their role in the manifest; catalog models carry it in DECISION_CATALOG. */
export function isDecisionCapableModel(modelId: string): boolean {
  if (isDecisionModel(modelId)) return true
  const manifest = readManifest(modelId)
  return (
    manifest !== null &&
    (manifest.api === 'systemone' ||
      manifest.role === 'decision' ||
      manifest.decisionCapable === true)
  )
}

/**
 * Register one GGUF as an installed language model. The header supplies the
 * architecture, context and a size estimate; a file without a chat template is
 * imported as chat-only, so the UI never promises tool calls it cannot make.
 */
export function importGguf(path: string, role: 'chat' | 'decision' = 'chat'): ImportedModel {
  if (!path.toLowerCase().endsWith('.gguf') || !existsSync(path)) {
    throw new Error('not a .gguf file')
  }
  const info = readGguf(path)
  const id = modelIdFromFile(path)
  if (!id) throw new Error('cannot derive a model id from that file name')
  const weightGB = statSync(path).size / 1024 ** 3
  const label = basename(path, extname(path)).slice(0, 80)
  const dir = modelDir(id)
  mkdirSync(dir, { recursive: true })
  writeFileSync(
    join(dir, 'manifest.json'),
    JSON.stringify(
      {
        id,
        kind: 'llm',
        label,
        imported: true,
        role,
        api: role === 'decision' ? 'systemone' : 'chat',
        decisionCapable: role === 'decision',
        structuredOutput: role === 'decision',
        // absolute path: the weights stay in the user's folder
        sourcePath: path,
        files: [basename(path)],
        weightBytes: statSync(path).size,
        weightGB: Math.round(weightGB * 10) / 10,
        paramsB: info.paramsB,
        quantization: info.fileType,
        contextTokens: info.contextTokens,
        architecture: info.architecture,
        toolCalling: role === 'decision' ? false : info.hasChatTemplate,
        verified: 'user-file',
        installedAt: new Date().toISOString(),
      },
      null,
      2,
    ),
    'utf8',
  )
  return {
    id,
    label,
    path,
    paramsB: info.paramsB,
    quantization: info.fileType,
    contextTokens: info.contextTokens,
    toolCalling: role === 'decision' ? false : info.hasChatTemplate,
  }
}
