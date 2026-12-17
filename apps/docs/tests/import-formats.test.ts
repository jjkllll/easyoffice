import JSZip from 'jszip'
import { describe, expect, it } from 'vitest'
import { buildBlankDocx, parseDocx } from '@easyoffice/docx-engine'
import {
  convertOoxmlToDocx,
  convertRtfToDocx,
  convertTextToDocx,
  convertXmlDocToDocx,
  parseMhtmlToHtml,
} from '../src/main/import-formats'

async function documentXml(docx: Uint8Array): Promise<string> {
  const zip = await JSZip.loadAsync(docx)
  return (await zip.file('word/document.xml')?.async('string')) ?? ''
}

describe('convertTextToDocx', () => {
  it('turns each line into a paragraph and keeps UTF-8 text', async () => {
    const docx = await convertTextToDocx(new TextEncoder().encode('第一行\nSecond line'))
    const xml = await documentXml(docx)
    expect(xml).toContain('第一行')
    expect(xml).toContain('Second line')
    expect(xml.match(/<w:p[ >]/g)?.length).toBe(2)
    await expect(parseDocx(docx)).resolves.toBeTruthy()
  })
})

describe('convertRtfToDocx', () => {
  it('parses formatting, colors and code-page escaped text', async () => {
    const rtf = String.raw`{\rtf1\ansi\ansicpg936\deff0{\fonttbl{\f0\fnil Arial;}}{\colortbl;\red255\green0\blue0;}\pard\qc\b Hello \'d6\'d0\'ce\'c4\par {\i\cf1 Red}`.concat('}')
    const docx = await convertRtfToDocx(new TextEncoder().encode(rtf))
    const xml = await documentXml(docx)
    expect(xml).toContain('Hello 中文')
    expect(xml).toContain('Red')
    expect(xml).toMatch(/w:color w:val="FF0000"/)
    expect(xml).toMatch(/w:jc w:val="center"/)
    await expect(parseDocx(docx)).resolves.toBeTruthy()
  })
})

describe('convertXmlDocToDocx', () => {
  it('imports Word 2003 WordprocessingML paragraphs and runs', async () => {
    const xml = `<?xml version="1.0"?><w:wordDocument xmlns:w="http://schemas.microsoft.com/office/word/2003/wordml"><w:body>` +
      `<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Title &amp; more</w:t></w:r></w:p>` +
      `<w:p><w:r><w:rPr><w:b/><w:color w:val="00AA00"/></w:rPr><w:t>Bold</w:t></w:r></w:p>` +
      `</w:body></w:wordDocument>`
    const docx = await convertXmlDocToDocx(new TextEncoder().encode(xml))
    const docXml = await documentXml(docx)
    expect(docXml).toContain('Title &amp; more')
    expect(docXml).toContain('Bold')
    expect(docXml).toContain('Heading1')
    await expect(parseDocx(docx)).resolves.toBeTruthy()
  })
})

describe('convertOoxmlToDocx', () => {
  it('normalizes a macro-enabled package to a plain docx and drops vba parts', async () => {
    const zip = await JSZip.loadAsync(await buildBlankDocx())
    const types = await zip.file('[Content_Types].xml')!.async('string')
    zip.file(
      '[Content_Types].xml',
      types
        .split(
          'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml',
        )
        .join('application/vnd.ms-word.document.macroEnabled.main+xml')
        .replace(
          '</Types>',
          '<Override PartName="/word/vbaProject.bin" ContentType="application/vnd.ms-office.vbaProject"/></Types>',
        ),
    )
    zip.file('word/vbaProject.bin', new Uint8Array([1, 2, 3]))
    const macro = await zip.generateAsync({ type: 'uint8array' })

    const docx = await convertOoxmlToDocx(macro)
    const out = await JSZip.loadAsync(docx)
    expect(out.file('word/vbaProject.bin')).toBeNull()
    expect(await out.file('[Content_Types].xml')!.async('string')).toContain(
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml',
    )
    await expect(parseDocx(docx)).resolves.toBeTruthy()
  })

  it('rejects a package without word/document.xml', async () => {
    const zip = new JSZip()
    zip.file('hello.txt', 'x')
    const bytes = await zip.generateAsync({ type: 'uint8array' })
    await expect(convertOoxmlToDocx(bytes)).rejects.toThrow()
  })
})

describe('parseMhtmlToHtml', () => {
  it('extracts the HTML part and inlines cid images as data URLs', () => {
    const image = Buffer.from([137, 80, 78, 71]).toString('base64')
    const mht = [
      'MIME-Version: 1.0',
      'Content-Type: multipart/related; boundary="----=_NextPart_01"',
      '',
      '------=_NextPart_01',
      'Content-Type: text/html; charset="utf-8"',
      'Content-Transfer-Encoding: quoted-printable',
      '',
      '<html><body><p>Hello =E4=B8=96=E7=95=8C</p><img src=3D"cid:img1"></body></html>',
      '------=_NextPart_01',
      'Content-Type: image/png',
      'Content-Transfer-Encoding: base64',
      'Content-ID: <img1>',
      '',
      image,
      '------=_NextPart_01--',
    ].join('\r\n')
    const html = parseMhtmlToHtml(new TextEncoder().encode(mht))
    expect(html).toContain('Hello 世界')
    expect(html).toContain(`data:image/png;base64,${image}`)
  })
})
