/**
 * Streaming tar.bz2 extraction for the model archives. Windows' bundled bsdtar
 * has no bzip2 filter on some machines ("Can't initialize filter; unable to run
 * program bzip2 -d"), so shelling out to tar is not portable. tar-stream and
 * unbzip2-stream are pure JS and stream the archive, so a 1 GB archive never
 * lands in memory at once.
 */
import { createReadStream, createWriteStream, mkdirSync } from 'node:fs'
import { dirname, join, resolve, sep } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { extract } from 'tar-stream'
import unbzip2 from 'unbzip2-stream'

/** False for absolute paths and `..` escapes; the archive is untrusted input. */
export function isSafeExtractPath(root: string, entryPath: string): boolean {
  const base = resolve(root)
  const target = resolve(root, entryPath)
  return target === base || target.startsWith(base + sep)
}

export async function extractTarBz2(archive: string, into: string): Promise<void> {
  mkdirSync(into, { recursive: true })
  await new Promise<void>((resolveDone, rejectDone) => {
    const extractor = extract()
    let queue: Promise<void> = Promise.resolve()
    let failed = false

    extractor.on('entry', (header, entryStream, next) => {
      const stream = entryStream as unknown as NodeJS.ReadableStream & { resume(): void }
      queue = queue
        .then(async () => {
          if (failed) {
            stream.resume()
            return
          }
          if (!isSafeExtractPath(into, header.name)) {
            stream.resume()
            return
          }
          const target = join(into, header.name)
          if (header.type === 'directory') {
            mkdirSync(target, { recursive: true })
            stream.resume()
            return
          }
          // models never carry symlinks/hardlinks; skip them rather than guess
          if (header.type !== 'file') {
            stream.resume()
            return
          }
          mkdirSync(dirname(target), { recursive: true })
          await pipeline(stream, createWriteStream(target))
        })
        .catch((err) => {
          failed = true
          stream.resume()
          rejectDone(err)
        })
        .finally(() => {
          next()
        })
    })

    extractor.on('finish', () => {
      queue.then(() => resolveDone()).catch(rejectDone)
    })
    extractor.on('error', rejectDone)
    createReadStream(archive).on('error', rejectDone).pipe(unbzip2()).pipe(extractor)
  })
}
