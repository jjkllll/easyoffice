import { test, expect } from '@playwright/test'
import { cpSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import JSZip from 'jszip'
import { launchShell, closeAndSaveVideo, waitForPageWithUrl } from './helpers'

const samplesDir = resolve(__dirname, 'assets/image-to-docx')
const baseDoc = resolve(__dirname, 'assets/justify-pagegap-fr.docx')

async function inspectDocx(bytes: Uint8Array) {
  const zip = await JSZip.loadAsync(bytes)
  const xml = await zip.file('word/document.xml')!.async('string')
  const text = xml.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()
  const media = Object.keys(zip.files).filter(
    (n) => n.startsWith('word/media/') && !zip.files[n]!.dir,
  )
  return { text, compact: text.replace(/\s+/g, ''), mediaCount: media.length }
}

test('Docs image_to_document local pipeline recovers text and keeps graphics', async () => {
  test.setTimeout(150_000)
  const workDir = mkdtempSync(join(tmpdir(), 'easyoffice-e2e-image-doc-'))
  cpSync(baseDoc, join(workDir, 'page.docx'))
  cpSync(samplesDir, workDir, { recursive: true })
  const launched = await launchShell({
    onboardingSeen: true,
    lang: 'en',
    videoDir: 'docs-image-to-document',
    settings: { defaultSaveDir: join(workDir, 'saves') },
  })
  try {
    await launched.page.evaluate((path) => window.aiOffice.openPath(path), join(workDir, 'page.docx'))
    const editor = await waitForPageWithUrl(launched.app, '://docs/')
    await expect(editor.locator('.ProseMirror').first()).toBeVisible({ timeout: 60_000 })

    /** mode:'current' returns the docx bytes without opening tabs, so the view stays active */
    const convertBytes = async (name: string) => {
      const imagePath = join(workDir, name)
      return editor.evaluate(async (path) => {
        const r = await window.desktop.convertImageDocument({ path, mode: 'current' })
        let base64 = ''
        if (r.ok && r.bytes) {
          const bytes = new Uint8Array(r.bytes)
          let binary = ''
          for (let i = 0; i < bytes.length; i += 0x8000) {
            binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
          }
          base64 = btoa(binary)
        }
        return {
          ok: r.ok,
          error: r.error ?? null,
          bytesLength: r.bytes ? new Uint8Array(r.bytes).length : 0,
          base64,
          statuses: (r.pageResults ?? []).map((x) => x.status),
          warnings: r.warnings ?? [],
        }
      }, imagePath)
    }

    // 1. English text-only scan: editable text, no graphics underlay
    const en = await convertBytes('sample-en.png')
    expect(en.ok, en.error ?? '').toBe(true)
    expect(en.statuses).toEqual(['ocr'])
    const enDoc = await inspectDocx(Buffer.from(en.base64, 'base64'))
    // Windows OCR is not perfect (e.g. O→℃, ','→'.'); assert the recoverable words/digits
    expect(enDoc.compact).toContain('Customer')
    expect(enDoc.compact).toContain('Acme')
    expect(enDoc.compact).toContain('Total')
    expect(enDoc.compact).toContain('123')
    expect(enDoc.mediaCount).toBe(0)

    // 2. Chinese text-only scan: OCR may insert spaces between CJK glyphs
    const zh = await convertBytes('sample-zh.png')
    console.log('zh done', zh.ok, zh.error, zh.statuses, zh.bytesLength)
    expect(zh.ok, zh.error ?? '').toBe(true)
    expect(zh.statuses).toEqual(['ocr'])
    const zhDoc = await inspectDocx(Buffer.from(zh.base64, 'base64'))
    expect(zhDoc.compact).toContain('采购申请单')
    expect(zhDoc.compact).toContain('研发部')

    // 3. Text + picture: recovered text stays editable and the picture is kept as an underlay
    const mixed = await convertBytes('sample-mixed.png')
    console.log('mixed done', mixed.ok, mixed.error, mixed.statuses, mixed.bytesLength)
    expect(mixed.ok, mixed.error ?? '').toBe(true)
    expect(mixed.statuses).toEqual(['ocr'])
    const mixedDoc = await inspectDocx(Buffer.from(mixed.base64, 'base64'))
    expect(mixedDoc.compact).toContain('季度报告')
    expect(mixedDoc.mediaCount).toBeGreaterThan(0)

    // 4. Photo-only page: no OCR gate passes, full-page bitmap fallback keeps the image
    const photo = await convertBytes('sample-photo.png')
    console.log('photo done', photo.ok, photo.error, photo.statuses, photo.bytesLength)
    expect(photo.ok, photo.error ?? '').toBe(true)
    expect(photo.statuses[0]).not.toBe('ocr')
    const photoDoc = await inspectDocx(Buffer.from(photo.base64, 'base64'))
    expect(photoDoc.mediaCount).toBeGreaterThan(0)

    // New-file mode (write + open a tab) is covered by the Docs tool test and the shell
    // conversion test; it opens a second docs view, so the sample matrix keeps mode:'current'.
  } finally {
    await closeAndSaveVideo(launched, 'docs-image-to-document')
  }
})
