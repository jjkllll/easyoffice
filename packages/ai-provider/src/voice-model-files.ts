/**
 * Filesystem helpers for the local speech-model install: the published archives
 * carry fp32 weights, int8 weights and test audio in one tree, and some nest
 * everything under a single top folder. Both steps are pure filesystem work, so
 * they live here (node-only, never imported by a renderer) and are unit-tested
 * against a scratch tree instead of a 1 GB download.
 */
import { existsSync, readdirSync, rmSync, type Dirent } from 'node:fs'
import { join } from 'node:path'

/**
 * Drops what the app never loads: test audio and the fp32 twin of every int8
 * model. A lone model file without an int8 twin is kept (punctuation archives
 * ship int8 only, and a future export may drop the pair).
 */
export function pruneVoiceModelTree(dir: string): void {
  let entries: Dirent[]
  try {
    entries = readdirSync(dir, { withFileTypes: true })
  } catch {
    return
  }
  for (const entry of entries) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) {
      if (entry.name === 'test_wavs') {
        rmSync(path, { recursive: true, force: true })
        continue
      }
      pruneVoiceModelTree(path)
      continue
    }
    if (!entry.isFile() || !entry.name.endsWith('.onnx')) continue
    if (entry.name.includes('.int8.')) continue
    const twin = path.replace(/\.onnx$/, '.int8.onnx')
    if (existsSync(twin)) rmSync(path, { force: true })
  }
}

/** The archive usually nests one folder; return it when it is unambiguous. */
export function voiceModelExtractRoot(staging: string): string {
  const entries = readdirSync(staging, { withFileTypes: true })
  const dirs = entries.filter((entry) => entry.isDirectory())
  const files = entries.filter((entry) => entry.isFile())
  if (files.length === 0 && dirs.length === 1) return join(staging, dirs[0]!.name)
  return staging
}
