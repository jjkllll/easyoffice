import JSZip from 'jszip'
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'

/**
 * OOXML fixtures are zip containers. The suite used to shell out to zip/unzip,
 * which does not exist on every host (Windows). These helpers do the same work
 * in-process so the same specs run everywhere.
 */

export async function zipDirToFile(dir: string, outFile: string): Promise<void> {
  const zip = new JSZip()
  const walk = (current: string): void => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const full = join(current, entry.name)
      if (entry.isDirectory()) walk(full)
      else
        zip.file(relative(dir, full).split('\\').join('/'), readFileSync(full), {
          compression: 'DEFLATE',
        })
    }
  }
  walk(dir)
  writeFileSync(outFile, await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }))
}

/** one entry of a zip, as utf8 text */
export async function unzipEntry(file: string, entry: string): Promise<string> {
  const zip = await JSZip.loadAsync(readFileSync(file))
  const found = zip.file(entry)
  if (!found) throw new Error(`${entry} missing from ${file}`)
  return found.async('string')
}

/** entry names of a zip */
export async function listEntries(file: string): Promise<string[]> {
  const zip = await JSZip.loadAsync(readFileSync(file))
  return Object.keys(zip.files)
}

/** true when a zip carries an entry (used by "did the picture reach the file" checks) */
export async function hasEntry(file: string, entry: string): Promise<boolean> {
  if (!statSync(file).isFile()) return false
  const zip = await JSZip.loadAsync(readFileSync(file))
  return Boolean(zip.file(entry))
}
