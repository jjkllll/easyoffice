import { join, resolve } from 'node:path'

function safeSegment(value: string): string {
  const cleaned = value
    .replace(/[^A-Za-z0-9._-]+/g, '_')
    .replace(/\.{2,}/g, '_')
    .replace(/^[.]+$/, '_')
  return cleaned || 'item'
}

export function safeFileName(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? ''
  let cleaned = base
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')
    .replace(/\.{2,}/g, '_')
    .replace(/[. ]+$/g, '')
    .trim()
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i.test(cleaned)) cleaned = '_' + cleaned
  return cleaned && cleaned !== '.' && cleaned !== '_' ? cleaned.slice(0, 180) : 'document'
}

/** Deterministic cache path for a remote knowledge-base document. */
export function remoteDocCachePath(
  cacheRoot: string,
  peerId: string,
  docId: string,
  name: string,
): string {
  const root = resolve(cacheRoot)
  const target = resolve(join(root, safeSegment(peerId), safeSegment(docId), safeFileName(name)))
  return isInsideCacheRoot(root, target) ? target : join(root, 'document')
}

export function isInsideCacheRoot(cacheRoot: string, path: string): boolean {
  const root = resolve(cacheRoot)
  const target = resolve(path)
  return target === root || target.startsWith(root + (process.platform === 'win32' ? '\\' : '/'))
}
