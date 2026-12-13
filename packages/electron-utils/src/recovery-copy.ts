/**
 * A crash-recovery copy is offered whenever it still exists on open: a newer
 * original is not proof the copy is obsolete (the file may have been edited
 * elsewhere after the crash), it only changes the prompt wording.
 */
export function recoveryCopyDiskNewer(copyMtimeMs: number, originalMtimeMs: number): boolean {
  return originalMtimeMs >= copyMtimeMs
}
/**
 * What to do with a recovery copy when a document is opened:
 *  - `keep`   the copy holds different text: offer to restore it
 *  - `drop`   it matches what is on disk (or was handled): remove it
 * This is the whole decision the markdown/html close-recovery prompts make,
 * kept here so both editors (and their tests) share one answer.
 */
export type RecoveryDecision = 'keep' | 'drop'

export function decideRecovery(
  diskText: string,
  copyText: string | null | undefined,
): RecoveryDecision {
  if (typeof copyText !== 'string') return 'drop'
  return copyText === diskText ? 'drop' : 'keep'
}

/** the file name a recovery copy gets: the document's path hashed, one extension */
export function recoveryFileName(hash: (input: string) => string, filePath: string, ext: string): string {
  return `${hash(filePath).slice(0, 16)}.${ext}`
}

