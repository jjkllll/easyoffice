/**
 * The documents the Docs app opens. Native `.docx` is edited in place; every
 * other format arrives through the import filter, which converts a copy to
 * `.docx` — the same route the shell takes. The list follows what WPS Writer
 * opens: Word/OOXML variants (`.doc`/`.dot`, `.docm`/`.dotx`/`.dotm`), WPS
 * Writer's own `.wps`/`.wpt`, `.rtf`, `.txt`, Word 2003 `.xml`, web pages
 * (`.html`/`.htm`, `.mht`/`.mhtml`), ODF text (`.odt`/`.ott`), Hangul
 * (`.hwp`/`.hwpx`) and `.pdf`. The standalone argv route, the external-open
 * guard and the open dialog's picker filter all read this one list instead of
 * drifting apart.
 */

export const OPENABLE_DOC_EXTENSIONS = [
  'docx',
  'docm',
  'dotx',
  'dotm',
  'doc',
  'dot',
  'wps',
  'wpt',
  'rtf',
  'txt',
  'xml',
  'mht',
  'mhtml',
  'html',
  'htm',
  'odt',
  'ott',
  'hwpx',
  'hwp',
  'pdf',
] as const

const OPENABLE_DOC_PATTERN = new RegExp(`\\.(${OPENABLE_DOC_EXTENSIONS.join('|')})$`, 'i')

export function isOpenableDocPath(path: string): boolean {
  return OPENABLE_DOC_PATTERN.test(path.trim())
}

/** Which import filter converts a non-native openable document. */
export type DocImportKind =
  | 'ooxml'
  | 'word97'
  | 'wps'
  | 'rtf'
  | 'text'
  | 'xml'
  | 'mhtml'
  | 'html'
  | 'odf'
  | 'hwp'
  | 'pdf'

/**
 * The import filter an openable document needs: OOXML variants
 * (`.docm`/`.dotx`/`.dotm`) normalize to a plain `.docx` package, legacy Word
 * 97-2003 `.doc`/`.dot` go through doc2docx, WPS files are sniffed, the web,
 * text, RTF, XML and PDF formats rebuild/convert a fresh `.docx`, ODF text
 * goes through odf2ooxml and Hangul through hwp2docx; native `.docx` returns
 * null (no conversion on open).
 */
export function docImportKindForPath(path: string): DocImportKind | null {
  const extension = path
    .trim()
    .toLowerCase()
    .match(/\.([a-z0-9]+)$/)?.[1]
  if (extension === 'docm' || extension === 'dotx' || extension === 'dotm') return 'ooxml'
  if (extension === 'doc' || extension === 'dot') return 'word97'
  if (extension === 'wps' || extension === 'wpt') return 'wps'
  if (extension === 'rtf') return 'rtf'
  if (extension === 'txt') return 'text'
  if (extension === 'xml') return 'xml'
  if (extension === 'mht' || extension === 'mhtml') return 'mhtml'
  if (extension === 'html' || extension === 'htm') return 'html'
  if (extension === 'odt' || extension === 'ott') return 'odf'
  if (extension === 'hwp' || extension === 'hwpx') return 'hwp'
  if (extension === 'pdf') return 'pdf'
  return null
}

export function findOpenableDocPath(argv: readonly string[]): string | null {
  return (
    argv.find((arg) => {
      const value = arg.trim()
      return value.length > 0 && !value.startsWith('-') && isOpenableDocPath(value)
    }) ?? null
  )
}
