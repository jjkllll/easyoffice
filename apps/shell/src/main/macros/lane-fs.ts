import { copyFileSync, existsSync, mkdirSync, renameSync, unlinkSync } from 'node:fs'
import { dirname, isAbsolute, resolve, sep } from 'node:path'
import type { MacroStepOutcome } from '../../../../../packages/macros/src'

/**
 * The fs lane: the few file moves a batch macro needs (copy, move/rename,
 * mkdir), each confined to the roots the step itself names. Never deletes,
 * never overwrites an existing file — a macro cannot destroy work by accident.
 */

export type FsOp = 'copy' | 'move' | 'rename' | 'mkdir'

export interface FsStepInput {
  op: FsOp
  from?: string
  to: string
  roots: string[]
}

export function readFsStepInput(input: unknown): FsStepInput {
  if (!input || typeof input !== 'object') throw new Error('fs step needs an input object')
  const raw = input as Record<string, unknown>
  const op = raw.op
  if (op !== 'copy' && op !== 'move' && op !== 'rename' && op !== 'mkdir') {
    throw new Error('fs step: op must be copy, move, rename or mkdir')
  }
  const to = raw.to
  if (typeof to !== 'string' || !isAbsolute(to))
    throw new Error('fs step: "to" must be an absolute path')
  const from = raw.from
  if (op !== 'mkdir' && (typeof from !== 'string' || !isAbsolute(from))) {
    throw new Error('fs step: "from" must be an absolute path')
  }
  const roots = Array.isArray(raw.roots)
    ? raw.roots.filter((value): value is string => typeof value === 'string' && isAbsolute(value))
    : []
  return {
    op,
    ...(typeof from === 'string' ? { from } : {}),
    to,
    roots,
  }
}

function isInside(path: string, root: string): boolean {
  const target = resolve(path)
  const base = resolve(root)
  return target === base || target.startsWith(base.endsWith(sep) ? base : base + sep)
}

export async function runFsStep(input: FsStepInput): Promise<MacroStepOutcome> {
  const to = resolve(input.to)
  if (input.roots.length === 0) throw new Error('fs step: roots are required')
  const roots = input.roots
  for (const root of roots) {
    if (!isInside(to, root)) throw new Error(`fs step: "${to}" is outside the allowed roots`)
  }
  if (input.op === 'mkdir') {
    mkdirSync(to, { recursive: true })
    return { ok: true, changed: 1, summary: `created ${to}` }
  }
  const from = resolve(input.from!)
  for (const root of roots) {
    if (!isInside(from, root)) throw new Error(`fs step: "${from}" is outside the allowed roots`)
  }
  if (!existsSync(from)) throw new Error(`fs step: source does not exist: ${from}`)
  if (existsSync(to) && input.op !== 'copy') {
    throw new Error(`fs step: refusing to overwrite ${to}`)
  }
  if (input.op === 'copy') {
    if (existsSync(to)) throw new Error(`fs step: refusing to overwrite ${to}`)
    mkdirSync(dirname(to), { recursive: true })
    copyFileSync(from, to)
    return { ok: true, changed: 1, summary: `copied to ${to}` }
  }
  mkdirSync(dirname(to), { recursive: true })
  try {
    renameSync(from, to)
  } catch {
    // cross-device: copy then remove the source
    copyFileSync(from, to)
    unlinkSync(from)
  }
  return { ok: true, changed: 1, summary: `moved to ${to}` }
}
