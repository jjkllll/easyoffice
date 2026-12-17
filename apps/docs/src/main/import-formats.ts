/**
 * Word import filters beyond the existing ODF / Word 97 / HWP converters.
 * Each converter turns an openable foreign file into an ordinary editable
 * `.docx` copy (the same rule as `prepareDocumentForOpen`): OOXML variants
 * (`.docm`/`.dotx`/`.dotm`), WPS Writer files (`.wps`/`.wpt`), RTF, plain
 * text, Word 2003 XML and MHTML web archives. HTML and PDF need Electron/
 * PDFium and live in docs-main; the pure converters here are unit-testable.
 */

import JSZip from 'jszip'
import {
  buildBlankDocx,
  parseDocx,
  saveDocx,
  type GeneratedBlock,
  type ParaFormat,
  type Run,
  type SaveBlock,
} from '@easyoffice/docx-engine'
import { convertLegacyDocToDocx } from '../../../../packages/doc2docx/src'

export class DocImportError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'DocImportError'
  }
}

async function buildDocx(blocks: SaveBlock[]): Promise<Uint8Array> {
  const parsed = await parseDocx(await buildBlankDocx())
  return saveDocx(parsed, blocks)
}

function paragraphBlock(runs: Run[], format?: ParaFormat, heading?: number): SaveBlock {
  const hasFormat = format && Object.keys(format).length > 0
  const block: GeneratedBlock = {
    type: heading ? 'heading' : 'paragraph',
    runs,
    ...(heading ? { level: heading } : {}),
    ...(hasFormat ? { format } : {}),
  }
  return { kind: 'generated', block }
}

function isEmptyObject(value: object): boolean {
  return Object.keys(value).length === 0
}

// ---------------------------------------------------------------------------
// OOXML variants: .docm / .dotx / .dotm (and zip-based .wps/.wpt)
// ---------------------------------------------------------------------------

const MACRO_MAIN_TYPES = [
  'application/vnd.ms-word.document.macroEnabled.main+xml',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.template.main+xml',
  'application/vnd.ms-word.template.macroEnabledTemplate.main+xml',
]

const DOCX_MAIN_TYPE =
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml'

/** Normalize a macro-enabled or template OOXML package to a plain .docx package. */
export async function convertOoxmlToDocx(bytes: Uint8Array): Promise<Uint8Array> {
  let zip: JSZip
  try {
    zip = await JSZip.loadAsync(bytes)
  } catch {
    throw new DocImportError('not-a-zip-package')
  }
  if (!zip.file('word/document.xml')) throw new DocImportError('not-a-word-document')
  const contentTypes = zip.file('[Content_Types].xml')
  if (contentTypes) {
    let xml = await contentTypes.async('string')
    for (const type of MACRO_MAIN_TYPES) xml = xml.split(type).join(DOCX_MAIN_TYPE)
    xml = xml.replace(/<Override\b[^>]*PartName="\/word\/vba(?:Project|Data)\.[^"]*"[^>]*\/>/gi, '')
    zip.file('[Content_Types].xml', xml)
  }
  const remove: string[] = []
  for (const name of Object.keys(zip.files)) {
    if (/(^|\/)vba(?:Project|Data)\.[^/]+$/i.test(name)) {
      remove.push(name)
      continue
    }
    if (!name.endsWith('.rels')) continue
    const entry = zip.file(name)
    if (!entry) continue
    const xml = await entry.async('string')
    const next = xml.replace(
      /<Relationship\b[^>]*Target="[^"]*(?:vbaProject|vbaData)[^"]*"[^>]*\/>/gi,
      '',
    )
    if (next !== xml) zip.file(name, next)
  }
  for (const name of remove) zip.remove(name)
  return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' })
}

function isCompoundFile(bytes: Uint8Array): boolean {
  const magic = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]
  return bytes.length >= magic.length && magic.every((b, i) => bytes[i] === b)
}

/**
 * WPS Writer's `.wps`/`.wpt` is not one container: modern files are zip
 * OOXML subsets, older files are compound (Word-compatible) binaries. Sniff
 * the bytes and route to the matching converter.
 */
export async function convertWpsToDocx(bytes: Uint8Array): Promise<Uint8Array> {
  if (bytes.length >= 2 && bytes[0] === 0x50 && bytes[1] === 0x4b) {
    return convertOoxmlToDocx(bytes)
  }
  if (isCompoundFile(bytes)) {
    const result = await convertLegacyDocToDocx(bytes)
    return result.docx
  }
  throw new DocImportError('unreadable')
}

// ---------------------------------------------------------------------------
// Plain text (.txt)
// ---------------------------------------------------------------------------

function decodeBytes(bytes: Uint8Array): string {
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return new TextDecoder('utf-8').decode(bytes.subarray(3))
  }
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return new TextDecoder('utf-16le').decode(bytes.subarray(2))
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return new TextDecoder('utf-16be').decode(bytes.subarray(2))
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    /* not UTF-8 */
  }
  try {
    return new TextDecoder('gb18030').decode(bytes)
  } catch {
    return new TextDecoder('windows-1252').decode(bytes)
  }
}

export async function convertTextToDocx(bytes: Uint8Array): Promise<Uint8Array> {
  const text = decodeBytes(bytes).replace(/^\uFEFF/, '')
  const lines = text.split(/\r\n|\r|\n/)
  if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop()
  const blocks = lines.map((line) => paragraphBlock(line ? [{ text: line }] : []))
  return buildDocx(blocks.length > 0 ? blocks : [paragraphBlock([])])
}

// ---------------------------------------------------------------------------
// Word 2003 XML (.xml)
// ---------------------------------------------------------------------------

function decodeXmlEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (match, entity: string) => {
    const lower = entity.toLowerCase()
    if (lower === 'amp') return '&'
    if (lower === 'lt') return '<'
    if (lower === 'gt') return '>'
    if (lower === 'quot') return '"'
    if (lower === 'apos') return "'"
    if (lower.startsWith('#x')) {
      const code = Number.parseInt(lower.slice(2), 16)
      return Number.isFinite(code) ? String.fromCodePoint(code) : match
    }
    if (lower.startsWith('#')) {
      const code = Number.parseInt(lower.slice(1), 10)
      return Number.isFinite(code) ? String.fromCodePoint(code) : match
    }
    return match
  })
}

function xmlToggleOn(fragment: string, tag: string): boolean {
  const re = new RegExp(`<w:${tag}\\b([^>]*)\\/?>`, 'i')
  const match = re.exec(fragment)
  if (!match) return false
  return !/w:val="(?:0|false|off|none)"/i.test(match[1] ?? '')
}

function xmlRunFromFragment(inner: string): Run[] {
  const rPr = /<w:rPr\b[^>]*>([\s\S]*?)<\/w:rPr>/i.exec(inner)?.[1] ?? ''
  let text = ''
  const tokenRe =
    /<w:t\b[^>]*>([\s\S]*?)<\/w:t>|<w:tab\b[^>]*\/>|<w:br\b[^>]*\/>|<w:cr\b[^>]*\/>/gi
  for (const match of inner.matchAll(tokenRe)) {
    if (match[0].toLowerCase().startsWith('<w:tab')) text += '\t'
    else if (match[0].toLowerCase().startsWith('<w:br') || match[0].toLowerCase().startsWith('<w:cr'))
      text += '\n'
    else text += decodeXmlEntities(match[1] ?? '')
  }
  if (!text) return []
  const run: Run = { text }
  if (xmlToggleOn(rPr, 'b')) run.bold = true
  if (xmlToggleOn(rPr, 'i')) run.italic = true
  if (xmlToggleOn(rPr, 'strike')) run.strike = true
  const underline = /<w:u\b([^>]*)\/?>/i.exec(rPr)
  if (underline && !/w:val="none"/i.test(underline[1] ?? '')) run.underline = true
  const sz = /<w:sz\b[^>]*w:val="(\d+)"/i.exec(rPr)
  if (sz) run.sizeHalfPoints = Number(sz[1])
  const color = /<w:color\b[^>]*w:val="([0-9a-f]{6})"/i.exec(rPr)
  if (color) run.color = color[1].toUpperCase()
  const vert = /<w:vertAlign\b[^>]*w:val="(superscript|subscript)"/i.exec(rPr)
  if (vert) run.vertAlign = vert[1].toLowerCase() as 'superscript' | 'subscript'
  const font = /<w:rFonts\b[^>]*w:ascii="([^"]+)"/i.exec(rPr)
  if (font) run.font = decodeXmlEntities(font[1])
  return [run]
}

function parseXmlParagraph(content: string): SaveBlock | null {
  const pPr = /<w:pPr\b[^>]*>([\s\S]*?)<\/w:pPr>/i.exec(content)?.[1] ?? ''
  const format: ParaFormat = {}
  const jc = /<w:jc\b[^>]*w:val="([^"]+)"/i.exec(pPr)?.[1]?.toLowerCase()
  if (jc === 'left' || jc === 'center' || jc === 'right' || jc === 'both' || jc === 'justify') {
    format.align = jc === 'both' ? 'justify' : (jc as ParaFormat['align'])
  } else if (jc === 'distribute') format.align = 'distribute'
  const ind = /<w:ind\b([^>]*)\/?>/i.exec(pPr)?.[1] ?? ''
  const left = /w:left="(-?\d+)"/i.exec(ind)
  if (left) format.indentLeft = Number(left[1])
  const right = /w:right="(-?\d+)"/i.exec(ind)
  if (right) format.indentRight = Number(right[1])
  const firstLine = /w:first-line="(-?\d+)"/i.exec(ind)
  if (firstLine) format.indentFirstLine = Number(firstLine[1])
  const hanging = /w:hanging="(\d+)"/i.exec(ind)
  if (hanging) format.indentFirstLine = -Math.abs(Number(hanging[1]))
  const spacing = /<w:spacing\b([^>]*)\/?>/i.exec(pPr)?.[1] ?? ''
  const before = /w:before="(-?\d+)"/i.exec(spacing)
  if (before) format.spaceBefore = Number(before[1])
  const after = /w:after="(-?\d+)"/i.exec(spacing)
  if (after) format.spaceAfter = Number(after[1])
  let heading: number | undefined
  const pStyle = /<w:pStyle\b[^>]*w:val="([^"]+)"/i.exec(pPr)?.[1]
  const headingMatch = pStyle && /^heading\s*([1-6])$/i.exec(pStyle)
  if (headingMatch) heading = Number(headingMatch[1])

  const runs: Run[] = []
  for (const match of content.matchAll(/<w:r\b[^>]*>([\s\S]*?)<\/w:r>/gi)) {
    runs.push(...xmlRunFromFragment(match[1] ?? ''))
  }
  if (runs.length === 0) {
    // Some generators write w:t directly under w:p without a w:r wrapper.
    const direct = xmlRunFromFragment(content)
    if (direct.length > 0) runs.push(...direct)
  }
  if (runs.length === 0 && !format.align && !heading) return null
  return paragraphBlock(runs, isEmptyObject(format) ? undefined : format, heading)
}

/** Convert Word 2003 WordprocessingML (`<w:wordDocument>`) into a fresh .docx. */
export async function convertXmlDocToDocx(bytes: Uint8Array): Promise<Uint8Array> {
  const xml = decodeBytes(bytes).replace(/^\uFEFF/, '')
  const body =
    /<w:body\b[^>]*>([\s\S]*?)<\/w:body>/i.exec(xml)?.[1] ??
    /<w:wordDocument\b[^>]*>([\s\S]*?)<\/w:wordDocument>/i.exec(xml)?.[1] ??
    xml
  const blocks: SaveBlock[] = []
  for (const match of body.matchAll(/<w:p\b[^>]*\/>|<w:p\b[^>]*>([\s\S]*?)<\/w:p>/gi)) {
    if (match[0].endsWith('/>')) {
      blocks.push(paragraphBlock([]))
      continue
    }
    const block = parseXmlParagraph(match[1] ?? '')
    if (block) blocks.push(block)
  }
  if (blocks.length === 0) {
    // Not WordprocessingML paragraph markup: fall back to any w:t text runs.
    const text = [...body.matchAll(/<w:t\b[^>]*>([\s\S]*?)<\/w:t>/gi)]
      .map((m) => decodeXmlEntities(m[1] ?? ''))
      .join('')
    if (!text) throw new DocImportError('not-a-word-xml-document')
    for (const line of text.split(/\r\n|\r|\n/)) blocks.push(paragraphBlock(line ? [{ text: line }] : []))
  }
  return buildDocx(blocks)
}

// ---------------------------------------------------------------------------
// RTF (.rtf)
// ---------------------------------------------------------------------------

interface RtfCharState {
  bold: boolean
  italic: boolean
  underline: boolean
  strike: boolean
  vertAlign?: 'superscript' | 'subscript'
  sizeHalfPoints?: number
  colorIdx?: number
  fontIdx?: number
}

interface RtfParaState {
  align?: ParaFormat['align']
  indentLeft?: number
  indentRight?: number
  indentFirstLine?: number
  spaceBefore?: number
  spaceAfter?: number
}

type RtfDest = 'text' | 'skip' | 'fonttbl' | 'colortbl'

interface RtfFrame {
  chars: RtfCharState
  para: RtfParaState
  dest: RtfDest
  ucSkip: number
  ucPending: number
  ignorable: boolean
}

const RTF_SKIP_DESTS = new Set([
  'stylesheet',
  'info',
  'pict',
  'object',
  'objdata',
  'header',
  'headerl',
  'headerr',
  'headerf',
  'footer',
  'footerl',
  'footerr',
  'footerf',
  'listtable',
  'listoverridetable',
  'listtext',
  'revtbl',
  'rsidtbl',
  'generator',
  'xmlnstbl',
  'themedata',
  'colorschememapping',
  'latentstyles',
  'datastore',
  'docvar',
  'fldinst',
  'bkmkstart',
  'bkmkend',
  'filetbl',
  'pgdsctbl',
  'shp',
  'shpinst',
  'shprslt',
  'nonshppict',
  'mmathPr',
])

function codepageLabel(cp: number): string {
  if (cp === 65001) return 'utf-8'
  if (cp === 936 || cp === 54936) return 'gbk'
  if (cp === 950) return 'big5'
  if (cp === 932) return 'shift_jis'
  if (cp === 949) return 'euc-kr'
  if (cp >= 1250 && cp <= 1258) return `windows-${cp}`
  return 'windows-1252'
}

function rtfRunKey(run: Omit<Run, 'text'>): string {
  return [
    run.bold ? 1 : 0,
    run.italic ? 1 : 0,
    run.underline ? 1 : 0,
    run.strike ? 1 : 0,
    run.vertAlign ?? '',
    run.color ?? '',
    run.sizeHalfPoints ?? '',
    run.font ?? '',
  ].join('|')
}

export async function convertRtfToDocx(bytes: Uint8Array): Promise<Uint8Array> {
  // RTF syntax is 7-bit ASCII; raw high bytes are code-page characters.
  const raw = Buffer.from(bytes).toString('latin1')
  let codepage = 1252
  const decoderCache = new Map<string, TextDecoder>()
  const decodeCodepage = (chunk: Buffer): string => {
    const label = codepageLabel(codepage)
    let decoder = decoderCache.get(label)
    if (!decoder) {
      try {
        decoder = new TextDecoder(label)
      } catch {
        decoder = new TextDecoder('windows-1252')
      }
      decoderCache.set(label, decoder)
    }
    return decoder.decode(chunk)
  }

  const fonts = new Map<number, string>()
  let fontIndex: number | undefined
  let fontName = ''
  const colors: Array<string | undefined> = []
  let color = { r: 0, g: 0, b: 0, seen: false }

  const rootFrame: RtfFrame = {
    chars: { bold: false, italic: false, underline: false, strike: false },
    para: {},
    dest: 'text',
    ucSkip: 1,
    ucPending: 0,
    ignorable: false,
  }
  const stack: RtfFrame[] = [rootFrame]
  const top = (): RtfFrame => stack[stack.length - 1]!
  const cloneFrame = (frame: RtfFrame): RtfFrame => ({
    chars: { ...frame.chars },
    para: { ...frame.para },
    dest: frame.dest,
    ucSkip: frame.ucSkip,
    ucPending: frame.ucPending,
    ignorable: frame.ignorable,
  })

  const blocks: SaveBlock[] = []
  let runs: Run[] = []
  let hexBytes: number[] = []

  const appendText = (text: string) => {
    if (!text) return
    const frame = top()
    if (frame.dest === 'text' && !frame.ignorable) {
      const font = frame.chars.fontIdx !== undefined ? fonts.get(frame.chars.fontIdx) : undefined
      const colorHex =
        frame.chars.colorIdx !== undefined && frame.chars.colorIdx > 0
          ? colors[frame.chars.colorIdx]
          : undefined
      const props: Omit<Run, 'text'> = {}
      if (frame.chars.bold) props.bold = true
      if (frame.chars.italic) props.italic = true
      if (frame.chars.underline) props.underline = true
      if (frame.chars.strike) props.strike = true
      if (frame.chars.vertAlign) props.vertAlign = frame.chars.vertAlign
      if (frame.chars.sizeHalfPoints) props.sizeHalfPoints = frame.chars.sizeHalfPoints
      if (colorHex) props.color = colorHex
      if (font) props.font = font
      const last = runs[runs.length - 1]
      if (last && rtfRunKey(last) === rtfRunKey(props)) last.text += text
      else runs.push({ text, ...props })
      return
    }
    if (frame.dest === 'fonttbl') {
      for (const ch of text) {
        if (ch === ';') {
          if (fontIndex !== undefined) fonts.set(fontIndex, fontName.trim())
          fontIndex = undefined
          fontName = ''
        } else if (fontIndex !== undefined) fontName += ch
      }
      return
    }
    if (frame.dest === 'colortbl') {
      // Color table entries are whitespace separated; the ';' that commits an
      // entry arrives through the loop below, not text.
      return
    }
  }

  const flushHex = () => {
    if (hexBytes.length === 0) return
    const chunk = Buffer.from(hexBytes)
    hexBytes = []
    appendText(decodeCodepage(chunk))
  }

  const appendLiteral = (text: string) => {
    const frame = top()
    if (frame.dest === 'colortbl' && text === ';') {
      if (color.seen) colors.push(
        `${color.r.toString(16).padStart(2, '0')}${color.g
          .toString(16)
          .padStart(2, '0')}${color.b.toString(16).padStart(2, '0')}`.toUpperCase(),
      )
      else colors.push(undefined)
      color = { r: 0, g: 0, b: 0, seen: false }
      return
    }
    if (frame.dest === 'text' && !frame.ignorable && frame.ucPending > 0) {
      frame.ucPending--
      return
    }
    appendText(text)
  }

  const endParagraph = () => {
    const frame = top()
    if (frame.dest !== 'text' || frame.ignorable) return
    flushHex()
    const format: ParaFormat = {}
    const para = frame.para
    if (para.align) format.align = para.align
    if (para.indentLeft !== undefined) format.indentLeft = para.indentLeft
    if (para.indentRight !== undefined) format.indentRight = para.indentRight
    if (para.indentFirstLine !== undefined) format.indentFirstLine = para.indentFirstLine
    if (para.spaceBefore !== undefined) format.spaceBefore = para.spaceBefore
    if (para.spaceAfter !== undefined) format.spaceAfter = para.spaceAfter
    blocks.push(paragraphBlock(runs, isEmptyObject(format) ? undefined : format))
    runs = []
  }

  const handleControl = (word: string, param: number | undefined) => {
    const frame = top()
    if (word === 'fonttbl') {
      frame.dest = 'fonttbl'
      return
    }
    if (word === 'colortbl') {
      frame.dest = 'colortbl'
      return
    }
    if (word === 'fldrslt') {
      frame.dest = 'text'
      frame.ignorable = false
      return
    }
    if (RTF_SKIP_DESTS.has(word)) {
      frame.dest = 'skip'
      return
    }
    if (frame.dest === 'fonttbl') {
      if (word === 'f') {
        fontIndex = param ?? fontIndex
        fontName = ''
      }
      return
    }
    if (frame.dest === 'colortbl') {
      if (word === 'red') {
        color.r = param ?? 0
        color.seen = true
      } else if (word === 'green') {
        color.g = param ?? 0
        color.seen = true
      } else if (word === 'blue') {
        color.b = param ?? 0
        color.seen = true
      }
      return
    }
    if (frame.dest !== 'text' || frame.ignorable) {
      // Still track group state controls that affect nested text destinations.
      if (word === 'uc') frame.ucSkip = param ?? 1
      return
    }
    if (word === 'ansicpg' && param !== undefined) codepage = param
    else if (word === 'uc') frame.ucSkip = param ?? 1
    else if (word === 'u' && param !== undefined) {
      const code = param < 0 ? param + 65536 : param
      appendText(String.fromCharCode(code))
      frame.ucPending = frame.ucSkip
    } else if (word === 'b') frame.chars.bold = param !== 0
    else if (word === 'i') frame.chars.italic = param !== 0
    else if (word === 'ul' || word === 'uld' || word === 'uldb' || word === 'ulw')
      frame.chars.underline = param !== 0
    else if (word === 'ulnone') frame.chars.underline = false
    else if (word === 'strike') frame.chars.strike = param !== 0
    else if (word === 'super') frame.chars.vertAlign = 'superscript'
    else if (word === 'sub') frame.chars.vertAlign = 'subscript'
    else if (word === 'nosupersub') delete frame.chars.vertAlign
    else if (word === 'fs' && param !== undefined && param > 0)
      frame.chars.sizeHalfPoints = param
    else if (word === 'cf') frame.chars.colorIdx = param
    else if (word === 'f') frame.chars.fontIdx = param
    else if (word === 'plain')
      frame.chars = { bold: false, italic: false, underline: false, strike: false }
    else if (word === 'pard') frame.para = {}
    else if (word === 'ql') frame.para.align = 'left'
    else if (word === 'qc') frame.para.align = 'center'
    else if (word === 'qr') frame.para.align = 'right'
    else if (word === 'qj') frame.para.align = 'justify'
    else if (word === 'li' && param !== undefined) frame.para.indentLeft = param
    else if (word === 'ri' && param !== undefined) frame.para.indentRight = param
    else if (word === 'fi' && param !== undefined) frame.para.indentFirstLine = param
    else if (word === 'sb' && param !== undefined) frame.para.spaceBefore = param
    else if (word === 'sa' && param !== undefined) frame.para.spaceAfter = param
    else if (word === 'par') endParagraph()
    else if (word === 'line') appendText('\n')
    else if (word === 'tab') appendText('\t')
    else if (word === 'emdash') appendText('\u2014')
    else if (word === 'endash') appendText('\u2013')
    else if (word === 'bullet') appendText('\u2022')
    else if (word === 'lquote') appendText('\u2018')
    else if (word === 'rquote') appendText('\u2019')
    else if (word === 'ldblquote') appendText('\u201c')
    else if (word === 'rdblquote') appendText('\u201d')
    else if (word === 'emspace' || word === 'enspace' || word === 'qmspace')
      appendText(' ')
    else if (word === 'cell') appendText('\t')
    else if (word === 'row') endParagraph()
  }

  let i = 0
  while (i < raw.length) {
    const ch = raw[i]!
    if (ch === '{') {
      flushHex()
      stack.push(cloneFrame(top()))
      i++
      continue
    }
    if (ch === '}') {
      flushHex()
      if (stack.length > 1) stack.pop()
      i++
      continue
    }
    if (ch === '\\') {
      const next = raw[i + 1]
      if (next === undefined) break
      if (next === "'") {
        const hex = raw.slice(i + 2, i + 4)
        if (/^[0-9a-f]{2}$/i.test(hex)) {
          i += 4
          const frame = top()
          if (frame.dest === 'text' && !frame.ignorable) {
            if (frame.ucPending > 0) {
              frame.ucPending--
              continue
            }
            hexBytes.push(Number.parseInt(hex, 16))
          }
          continue
        }
        i += 2
        continue
      }
      flushHex()
      if (next === '*') {
        top().ignorable = true
        top().dest = 'skip'
        i += 2
        continue
      }
      if (next === '\\' || next === '{' || next === '}') {
        appendLiteral(next)
        i += 2
        continue
      }
      if (next === '~') {
        appendLiteral('\u00a0')
        i += 2
        continue
      }
      if (next === '_') {
        appendLiteral('\u2011')
        i += 2
        continue
      }
      if (next === '-') {
        i += 2
        continue
      }
      if (next === '\r' || next === '\n') {
        endParagraph()
        i += 2
        continue
      }
      let j = i + 1
      while (j < raw.length && /[a-zA-Z]/.test(raw[j]!)) j++
      const word = raw.slice(i + 1, j)
      let param: number | undefined
      if (raw[j] === '-' || (raw[j] !== undefined && /[0-9]/.test(raw[j]!))) {
        const start = j
        if (raw[j] === '-') j++
        while (j < raw.length && /[0-9]/.test(raw[j]!)) j++
        param = Number(raw.slice(start, j))
      }
      if (raw[j] === ' ') j++
      i = j
      if (word) handleControl(word, param)
      continue
    }
    if (ch === '\r' || ch === '\n') {
      i++
      continue
    }
    flushHex()
    const code = ch.charCodeAt(0)
    if (code >= 0x80) {
      const frame = top()
      if (frame.dest === 'text' && !frame.ignorable) {
        if (frame.ucPending > 0) frame.ucPending--
        else hexBytes.push(code)
      }
    } else {
      appendLiteral(ch)
    }
    i++
  }
  flushHex()
  if (runs.length > 0 || blocks.length === 0) endParagraph()
  return buildDocx(blocks)
}

// ---------------------------------------------------------------------------
// MHTML / MHT web archives
// ---------------------------------------------------------------------------

function parseHeaderBlock(raw: string): { headers: Record<string, string>; body: string } {
  const split = /\r?\n\r?\n/.exec(raw)
  const headerText = split ? raw.slice(0, split.index) : raw
  const body = split ? raw.slice(split.index + split[0].length) : ''
  const headers: Record<string, string> = {}
  const unfolded = headerText.replace(/\r?\n[ \t]+/g, ' ')
  for (const line of unfolded.split(/\r?\n/)) {
    const colon = line.indexOf(':')
    if (colon <= 0) continue
    headers[line.slice(0, colon).trim().toLowerCase()] = line.slice(colon + 1).trim()
  }
  return { headers, body }
}

function headerParam(header: string | undefined, name: string): string | undefined {
  if (!header) return undefined
  const re = new RegExp(`(?:^|;)\\s*${name}\\s*=\\s*(?:"([^"]*)"|([^;\\s]+))`, 'i')
  const match = re.exec(header)
  return match?.[1] ?? match?.[2]
}

function decodeQuotedPrintable(text: string): Buffer {
  const out: number[] = []
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!
    if (ch === '=') {
      if (text[i + 1] === '\r' && text[i + 2] === '\n') {
        i += 2
        continue
      }
      if (text[i + 1] === '\n') {
        i += 1
        continue
      }
      const hex = text.slice(i + 1, i + 3)
      if (/^[0-9a-f]{2}$/i.test(hex)) {
        out.push(Number.parseInt(hex, 16))
        i += 2
        continue
      }
    }
    out.push(ch.charCodeAt(0) & 0xff)
  }
  return Buffer.from(out)
}

function decodePartBody(body: string, encoding: string | undefined): Buffer {
  const normalized = (encoding ?? '').toLowerCase().trim()
  if (normalized === 'base64') return Buffer.from(body.replace(/\s+/g, ''), 'base64')
  if (normalized === 'quoted-printable') return decodeQuotedPrintable(body)
  return Buffer.from(body, 'latin1')
}

function decodeTextWithCharset(bytes: Buffer, charset: string | undefined): string {
  const labels = [charset, 'utf-8', 'windows-1252'].filter(Boolean) as string[]
  for (const label of labels) {
    try {
      return new TextDecoder(label).decode(bytes)
    } catch {
      /* unsupported charset label */
    }
  }
  return bytes.toString('utf8')
}

function normalizeResourceKey(value: string): string {
  let key = value.trim()
  if (key.startsWith('<') && key.endsWith('>')) key = key.slice(1, -1)
  try {
    key = decodeURIComponent(key)
  } catch {
    /* keep as-is */
  }
  return key.toLowerCase()
}

/**
 * Extract the HTML document from an MHTML/MHT archive, inlining its image
 * parts as data URLs so the html2docx hidden-window renderer sees them without
 * any filesystem/network access.
 */
export function parseMhtmlToHtml(bytes: Uint8Array): string {
  const raw = Buffer.from(bytes).toString('latin1')
  const root = parseHeaderBlock(raw)
  const rootType = root.headers['content-type'] ?? ''
  const boundary = headerParam(rootType, 'boundary')
  const resources = new Map<string, string>()
  const htmlCandidates: Array<{ html: string; base?: string }> = []

  const collectPart = (headers: Record<string, string>, body: string) => {
    const contentType = headers['content-type'] ?? ''
    const mime = contentType.split(';')[0]?.trim().toLowerCase() ?? ''
    const decoded = decodePartBody(body, headers['content-transfer-encoding'])
    if (mime === 'text/html') {
      const charset = headerParam(contentType, 'charset')
      htmlCandidates.push({
        html: decodeTextWithCharset(decoded, charset),
        base: headers['content-location'],
      })
      return
    }
    if (mime.startsWith('image/')) {
      const dataUrl = `data:${mime};base64,${decoded.toString('base64')}`
      const keys = [headers['content-location'], headers['content-id']].filter(
        Boolean,
      ) as string[]
      for (const key of keys) {
        resources.set(normalizeResourceKey(key), dataUrl)
        // Relative references in the HTML often use just the basename.
        const baseName = key.replace(/[?#].*$/, '').split(/[\\/]/).pop()
        if (baseName && /\.(?:png|jpe?g|gif|webp|bmp|svg|emf|wmf)$/i.test(baseName)) {
          resources.set(normalizeResourceKey(baseName), dataUrl)
        }
      }
    }
  }

  if (/multipart\//i.test(rootType) && boundary) {
    const normalized = root.body.replace(/\r\n/g, '\n')
    const segments = normalized.split(`--${boundary}`)
    for (const segment of segments.slice(1)) {
      if (segment.startsWith('--')) break
      const partRaw = segment.replace(/^\n/, '')
      const part = parseHeaderBlock(partRaw)
      if (!part.headers['content-type']) continue
      collectPart(part.headers, part.body)
    }
  } else if (/text\/html/i.test(rootType)) {
    const charset = headerParam(rootType, 'charset')
    htmlCandidates.push({
      html: decodeTextWithCharset(decodePartBody(root.body, root.headers['content-transfer-encoding']), charset),
      base: root.headers['content-location'],
    })
  } else {
    throw new DocImportError('not-an-mhtml-archive')
  }

  const candidate = htmlCandidates[0]
  if (!candidate) throw new DocImportError('mhtml-without-html')
  let html = candidate.html
  html = html.replace(/cid:([^"'\s>)]+)/gi, (match, id: string) => {
    return resources.get(normalizeResourceKey(id)) ?? match
  })
  // Replace Content-Location references longest-first so a path's suffix does
  // not clobber a longer absolute URL.
  const locations = [...resources.keys()].sort((a, b) => b.length - a.length)
  for (const location of locations) {
    if (!location) continue
    const dataUrl = resources.get(location)!
    if (html.toLowerCase().includes(location)) {
      const escaped = location.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      html = html.replace(new RegExp(escaped, 'gi'), dataUrl)
    }
  }
  if (candidate.base) {
    const base = /<base\b/i.test(html) ? '' : `<base href="${candidate.base}">`
    if (base) html = html.replace(/<head\b[^>]*>/i, (m) => `${m}${base}`)
  }
  return html
}
