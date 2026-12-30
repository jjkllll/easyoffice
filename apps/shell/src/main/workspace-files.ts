import { copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, relative, resolve } from 'node:path'


const MAX_CREATED_PATHS = 500

/** Paths of output files this assistant created (persisted across restarts). */
export function loadCreatedPaths(path: string): Set<string> {
  const out = new Set<string>()
  try {
    if (!existsSync(path)) return out
    const parsed: unknown = JSON.parse(readFileSync(path, 'utf8'))
    if (!Array.isArray(parsed)) return out
    for (const item of parsed.slice(-MAX_CREATED_PATHS)) {
      if (typeof item === 'string' && item.length > 0 && item.length <= 2_000) out.add(item)
    }
  } catch {
    return out
  }
  return out
}

export function saveCreatedPaths(path: string, created: Set<string>): void {
  try {
    mkdirSync(dirname(path), { recursive: true })
    const list = [...created].slice(-MAX_CREATED_PATHS)
    const temp = `${path}.${process.pid}.tmp`
    writeFileSync(temp, JSON.stringify(list, null, 2), 'utf8')
    renameSync(temp, path)
  } catch {
    // tracking is best-effort; the in-memory set still protects this session
  }
}

export interface WorkspaceRoots {
  workDir: string
  outDir: string
}

export interface WorkspaceFileResult {
  ok: boolean
  path?: string
  name?: string
  error?: string
}

const MAX_TEXT_FILE_CHARS = 2_000_000
const MAX_COPY_BYTES = 20 * 1024 * 1024

function isInside(root: string, target: string): boolean {
  const rel = relative(root, target)
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

function cleanRelativeName(value: unknown): string {
  if (typeof value !== 'string') return ''
  const name = value.trim().replace(/\\/g, '/')
  if (!name || name.startsWith('/') || /^[A-Za-z]:/.test(name)) return ''
  const parts = name.split('/')
  if (parts.some((part) => part === '' || part === '.' || part === '..')) return ''
  return parts.join('/')
}

function locationRoot(location: unknown, roots: WorkspaceRoots): string | null {
  if (location === undefined || location === 'output') return roots.outDir
  if (location === 'work') return roots.workDir
  return null
}

function resolveInside(root: string, relativePath: string): string | null {
  try {
    mkdirSync(root, { recursive: true })
    const realRoot = realpathSync(root)
    const target = resolve(realRoot, ...relativePath.split('/'))
    if (!isInside(realRoot, target)) return null
    return target
  } catch {
    return null
  }
}

function realContained(realRoot: string, target: string): boolean {
  try {
    if (!existsSync(target)) return false
    const real = realpathSync(target)
    return isInside(realRoot, real)
  } catch {
    return false
  }
}

export function writeWorkspaceFile(
  roots: WorkspaceRoots,
  created: Set<string>,
  input: { name?: unknown; content?: unknown; location?: unknown },
): WorkspaceFileResult {
  const name = cleanRelativeName(input.name)
  if (!name) return { ok: false, error: 'name must be a relative file name without ..' }
  const content = typeof input.content === 'string' ? input.content : ''
  if (typeof input.content !== 'string') return { ok: false, error: 'content must be a string' }
  if (content.length > MAX_TEXT_FILE_CHARS) return { ok: false, error: 'content is too large' }
  const root = locationRoot(input.location, roots)
  if (!root) return { ok: false, error: 'location must be output or work' }
  try {
    mkdirSync(root, { recursive: true })
    const realRoot = realpathSync(root)
    const target = resolveInside(realRoot, name)
    if (!target) return { ok: false, error: 'file path escapes the workspace' }
    const parent = dirname(target)
    mkdirSync(parent, { recursive: true })
    const realParent = realpathSync(parent)
    if (!isInside(realRoot, realParent)) return { ok: false, error: 'file path escapes the workspace' }
    if (existsSync(target)) {
      const stat = lstatSync(target)
      return { ok: false, error: stat.isDirectory() ? 'a folder with that name already exists' : 'a file with that name already exists; choose a new name' }
    }
    writeFileSync(target, content, 'utf8')
    created.add(resolve(target))
    return { ok: true, path: target, name }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}

export function editWorkspaceFile(
  roots: WorkspaceRoots,
  created: Set<string>,
  input: { path?: unknown; oldText?: unknown; newText?: unknown; replaceAll?: unknown },
): WorkspaceFileResult {
  const rawPath = typeof input.path === 'string' ? input.path.trim() : ''
  if (!rawPath) return { ok: false, error: 'path is required' }
  const oldText = typeof input.oldText === 'string' ? input.oldText : ''
  const newText = typeof input.newText === 'string' ? input.newText : ''
  if (!oldText) return { ok: false, error: 'oldText must not be empty' }
  if (newText.length > MAX_TEXT_FILE_CHARS) return { ok: false, error: 'newText is too large' }
  const workRoot = resolveInside(roots.workDir, '') // mkdir workDir
  const outRoot = resolveInside(roots.outDir, '')
  if (!workRoot || !outRoot) return { ok: false, error: 'workspace root is unavailable' }
  const realWork = realpathSync(workRoot)
  const realOut = realpathSync(outRoot)
  let target: string | null = null
  if (isAbsolute(rawPath)) {
    target = resolve(rawPath)
    if (!isInside(realWork, target) && !isInside(realOut, target)) {
      return { ok: false, error: 'editing is only allowed inside the assistant workspace or output folder' }
    }
  } else {
    const rel = cleanRelativeName(rawPath)
    if (!rel) return { ok: false, error: 'path escapes the workspace' }
    const workCandidate = resolve(realWork, ...rel.split('/'))
    const outCandidate = resolve(realOut, ...rel.split('/'))
    if (isInside(realWork, workCandidate) && existsSync(workCandidate)) target = workCandidate
    else if (isInside(realOut, outCandidate) && existsSync(outCandidate)) target = outCandidate
    else return { ok: false, error: 'file not found in the assistant workspace or output folder' }
  }
  if (!target) return { ok: false, error: 'file path is invalid' }
  const realTarget = (() => {
    try {
      return realpathSync(target)
    } catch {
      return null
    }
  })()
  if (!realTarget || (!isInside(realWork, realTarget) && !isInside(realOut, realTarget))) {
    return { ok: false, error: 'file path escapes the workspace' }
  }
  const inWork = isInside(realWork, realTarget)
  if (!inWork && !created.has(resolve(realTarget))) {
    return { ok: false, error: 'only files created by this assistant can be edited; choose another name or create a new file' }
  }
  try {
    const stat = lstatSync(realTarget)
    if (stat.isSymbolicLink() || !stat.isFile()) return { ok: false, error: 'target is not a regular file' }
    if (stat.size > MAX_TEXT_FILE_CHARS * 4) return { ok: false, error: 'file is too large to edit' }
    const text = readFileSync(realTarget, 'utf8')
    if (text.includes('\u0000')) return { ok: false, error: 'binary files cannot be edited as text' }
    const count = text.split(oldText).length - 1
    if (count === 0) return { ok: false, error: 'oldText was not found in the file' }
    if (count > 1 && input.replaceAll !== true) {
      return { ok: false, error: `oldText occurs ${count} times; include more context or set replaceAll=true` }
    }
    const next = input.replaceAll === true ? text.split(oldText).join(newText) : text.replace(oldText, newText)
    if (next.length > MAX_TEXT_FILE_CHARS) return { ok: false, error: 'edited file is too large' }
    writeFileSync(realTarget, next, 'utf8')
    created.add(resolve(realTarget))
    return { ok: true, path: realTarget, name: rawPath.split(/[\\/]/).pop() ?? rawPath }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}

export function copyWorkspaceFile(
  roots: WorkspaceRoots,
  created: Set<string>,
  isVisibleSource: (path: string) => boolean,
  input: { from?: unknown; name?: unknown; location?: unknown },
): WorkspaceFileResult {
  const from = typeof input.from === 'string' ? input.from.trim() : ''
  const name = cleanRelativeName(input.name)
  if (!from) return { ok: false, error: 'from is required' }
  if (!name) return { ok: false, error: 'name must be a relative file name without ..' }
  const root = locationRoot(input.location, roots)
  if (!root) return { ok: false, error: 'location must be output or work' }
  try {
    const source = resolve(from)
    if (!existsSync(source)) return { ok: false, error: 'source file not found' }
    const sourceStat = lstatSync(source)
    if (sourceStat.isSymbolicLink() || !sourceStat.isFile()) return { ok: false, error: 'source must be a regular file' }
    const realSource = realpathSync(source)
    const workReal = resolveInside(roots.workDir, '') ? realpathSync(resolveInside(roots.workDir, '')!) : ''
    const outReal = resolveInside(roots.outDir, '') ? realpathSync(resolveInside(roots.outDir, '')!) : ''
    if (!isVisibleSource(realSource) && !(workReal && isInside(workReal, realSource)) && !(outReal && isInside(outReal, realSource))) {
      return { ok: false, error: 'source file is not visible to the assistant' }
    }
    if (sourceStat.size > MAX_COPY_BYTES) return { ok: false, error: 'source file is larger than 20 MB' }
    mkdirSync(root, { recursive: true })
    const realRoot = realpathSync(root)
    const target = resolveInside(realRoot, name)
    if (!target) return { ok: false, error: 'destination path escapes the workspace' }
    mkdirSync(dirname(target), { recursive: true })
    const realParent = realpathSync(dirname(target))
    if (!isInside(realRoot, realParent)) return { ok: false, error: 'destination path escapes the workspace' }
    if (existsSync(target)) return { ok: false, error: 'a file with that name already exists; choose a new name' }
    copyFileSync(realSource, target)
    created.add(resolve(target))
    return { ok: true, path: target, name }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}