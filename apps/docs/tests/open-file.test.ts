import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { runGuardedCandidate, runGuardedDocumentAction } from '../src/renderer/doc-dirty'
import {
  OPENABLE_DOC_EXTENSIONS,
  docImportKindForPath,
  findOpenableDocPath,
  isOpenableDocPath,
} from '../src/shared/open-file'

describe('findOpenableDocPath', () => {
  it('finds Finder and Explorer document arguments case-insensitively', () => {
    expect(
      findOpenableDocPath(['/Applications/EasyOffice Docs.app', '/tmp/Quarterly Plan.docx']),
    ).toBe('/tmp/Quarterly Plan.docx')
    expect(findOpenableDocPath(['EasyOffice Docs.exe', 'C:\\Users\\Me\\REPORT.DOCX'])).toBe(
      'C:\\Users\\Me\\REPORT.DOCX',
    )
    // an .odt argument routes through the import filter like the shell open
    expect(findOpenableDocPath(['EasyOffice Docs', '/tmp/notes.odt'])).toBe('/tmp/notes.odt')
    // and so do the .ott template and legacy Word .doc/.dot, in either case
    expect(findOpenableDocPath(['EasyOffice Docs', '/tmp/letter.ott'])).toBe('/tmp/letter.ott')
    // .hwpx (Hancom) joins too, as a converted .docx copy
    expect(findOpenableDocPath(['EasyOffice Docs', '/tmp/신고서.HWPX'])).toBe('/tmp/신고서.HWPX')
    expect(findOpenableDocPath(['EasyOffice Docs', '/tmp/LETTER.OTT'])).toBe('/tmp/LETTER.OTT')
    expect(findOpenableDocPath(['EasyOffice Docs', '/tmp/legacy.doc'])).toBe('/tmp/legacy.doc')
    expect(findOpenableDocPath(['EasyOffice Docs', '/tmp/TEMPLATE.DOT'])).toBe('/tmp/TEMPLATE.DOT')
    // WPS Writer formats and other import formats the Word open filter accepts
    for (const name of ['report.wps', 'template.wpt', 'notes.rtf', 'notes.txt', 'page.html', 'page.mht', 'doc.xml', 'a.pdf']) {
      expect(findOpenableDocPath(['EasyOffice Docs', `/tmp/${name}`])).toBe(`/tmp/${name}`)
    }
  })

  it('ignores Electron switches and unrelated files', () => {
    expect(
      findOpenableDocPath(['EasyOffice Docs', '--inspect=document.docx', '/tmp/notes.xyz']),
    ).toBeNull()
  })
})

/**
 * The argv route, the external-open guard and the open dialog's picker filter
 * all read this one list. A template left out of it is unreachable from the
 * standalone app while the shell still offers it in its own dialog.
 */
describe('OPENABLE_DOC_EXTENSIONS', () => {
  it('covers every extension the argv route and the guard accept', () => {
    expect(OPENABLE_DOC_EXTENSIONS).toEqual([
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
    ])
    for (const extension of OPENABLE_DOC_EXTENSIONS) {
      expect(isOpenableDocPath(`/tmp/Quarterly Plan.${extension.toUpperCase()}`)).toBe(true)
    }
  })

  it('rejects the neighbouring formats Docs does not open', () => {
    for (const path of ['/tmp/deck.odp', '/tmp/book.ods', '/tmp/show.pptx', '/tmp/photo.png']) {
      expect(isOpenableDocPath(path)).toBe(false)
    }
  })
})

describe('docImportKindForPath', () => {
  it('separates the import filters from the native and foreign formats', () => {
    expect(docImportKindForPath('/tmp/notes.odt')).toBe('odf')
    expect(docImportKindForPath('/tmp/LETTER.OTT')).toBe('odf')
    expect(docImportKindForPath('/tmp/legacy.doc')).toBe('word97')
    expect(docImportKindForPath('/tmp/TEMPLATE.DOT')).toBe('word97')
    expect(docImportKindForPath('/tmp/macro.docm')).toBe('ooxml')
    expect(docImportKindForPath('/tmp/template.dotx')).toBe('ooxml')
    expect(docImportKindForPath('/tmp/template.dotm')).toBe('ooxml')
    expect(docImportKindForPath('/tmp/report.wps')).toBe('wps')
    expect(docImportKindForPath('/tmp/report.wpt')).toBe('wps')
    expect(docImportKindForPath('/tmp/notes.rtf')).toBe('rtf')
    expect(docImportKindForPath('/tmp/notes.txt')).toBe('text')
    expect(docImportKindForPath('/tmp/notes.xml')).toBe('xml')
    expect(docImportKindForPath('/tmp/page.mht')).toBe('mhtml')
    expect(docImportKindForPath('/tmp/page.mhtml')).toBe('mhtml')
    expect(docImportKindForPath('/tmp/page.html')).toBe('html')
    expect(docImportKindForPath('/tmp/page.htm')).toBe('html')
    expect(docImportKindForPath('/tmp/report.pdf')).toBe('pdf')
    expect(docImportKindForPath('/tmp/report.docx')).toBeNull()
    expect(docImportKindForPath('/tmp/noextension')).toBeNull()
  })
})

/**
 * The external-open guard and the picker filter live in the Electron main
 * module, which no unit test can import. Asserting both sites reference the one
 * shared list is what keeps the dialog and the guard from drifting apart.
 */
describe('the open dialog and the external-open guard', () => {
  const source = readFileSync(join(import.meta.dirname, '../src/main/docs-main.ts'), 'utf8')

  it('offers exactly the extensions the guard accepts', () => {
    expect(source).toContain('extensions: [...OPENABLE_DOC_EXTENSIONS]')
    expect(source).not.toMatch(/extensions: \[[^\]]*'odt'[^\]]*\]/)
  })

  it('guards the external-open route with the same helper', () => {
    expect(source).toContain('if (!isOpenableDocPath(filePath)) return')
  })

  it('opens every import format as a converted .docx copy', () => {
    const prepare = source.slice(
      source.indexOf('async function prepareDocumentForOpen('),
      source.indexOf('async function loadDocx('),
    )
    for (const converter of [
      'convertLegacyDocToDocx(source)',
      'convertHwpToDocx(source)',
      'convertOdtToDocx(source)',
      'convertOoxmlToDocx(source)',
      'convertWpsToDocx(source)',
      'convertRtfToDocx(source)',
      'convertTextToDocx(source)',
      'convertXmlDocToDocx(source)',
      'htmlFileToDocx(filePath)',
      'mhtToDocx(source)',
      'pdfBytesToDocx(source)',
    ]) {
      expect(prepare).toContain(converter)
    }
    expect(source).toContain('basename(filePath).replace(DOC_IMPORT_EXT_RE, ')
    expect(source).toContain("'convertImportDetail'")
    // loadDocx itself still opens nothing but .docx
    expect(source).toContain('!/\\.docx$/i.test(filePath)) return null')
  })

  it('routes legacy Word files through doc2docx with its own dialog keys', () => {
    expect(source).toContain('convertLegacyDocToDocx')
    expect(source).toContain('docImportKindForPath(filePath)')
    for (const key of ['docImportMsg', 'docImportDetail', 'docImportConvertBtn']) {
      expect(source).toContain(key)
    }
  })
})

describe('runGuardedCandidate', () => {
  it('chooses first and guards only once a candidate exists', async () => {
    const calls: string[] = []

    await expect(
      runGuardedCandidate(
        async () => {
          calls.push('guard')
          return true
        },
        async () => {
          calls.push('choose')
          return { path: '/tmp/candidate.docx' }
        },
        async (candidate) => {
          calls.push(`commit:${candidate.path}`)
        },
      ),
    ).resolves.toBe(true)

    expect(calls).toEqual(['choose', 'guard', 'commit:/tmp/candidate.docx'])
  })

  it('never runs the guard when the picker is cancelled', async () => {
    const confirm = vi.fn(async () => true)
    const commit = vi.fn()

    await expect(runGuardedCandidate(confirm, async () => null, commit)).resolves.toBe(false)
    expect(confirm).not.toHaveBeenCalled()
    expect(commit).not.toHaveBeenCalled()
  })

  it('does not commit a candidate when the replacement is rejected', async () => {
    const choose = vi.fn(async () => ({ path: '/tmp/candidate.docx' }))
    const commit = vi.fn()

    await expect(runGuardedCandidate(async () => false, choose, commit)).resolves.toBe(false)
    expect(choose).toHaveBeenCalledTimes(1)
    expect(commit).not.toHaveBeenCalled()
  })

  it('defers the guard for a candidate the caller marks as not a document yet', async () => {
    const confirm = vi.fn(async () => true)
    const commit = vi.fn()
    const encrypted = { needsPassword: true as const, path: '/tmp/locked.docx' }

    await expect(
      runGuardedCandidate(
        confirm,
        async () => encrypted,
        commit,
        (candidate) => !('needsPassword' in candidate),
      ),
    ).resolves.toBe(true)
    expect(confirm).not.toHaveBeenCalled()
    expect(commit).toHaveBeenCalledWith(encrypted)
  })
})

describe('runGuardedDocumentAction', () => {
  it('keeps the current document when the replacement guard is canceled', async () => {
    const replace = vi.fn()

    await expect(runGuardedDocumentAction(async () => false, replace)).resolves.toBe(false)
    expect(replace).not.toHaveBeenCalled()
  })

  it('runs the replacement only after the guard accepts', async () => {
    const calls: string[] = []

    await expect(
      runGuardedDocumentAction(
        async () => {
          calls.push('guard')
          return true
        },
        async () => {
          calls.push('replace')
        },
      ),
    ).resolves.toBe(true)
    expect(calls).toEqual(['guard', 'replace'])
  })
})
