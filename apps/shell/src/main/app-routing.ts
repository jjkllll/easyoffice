import type { DocumentTabKind } from '../shared/tabs-api'

// shared by the open route, the open-dialog filter and the rename gate so they cannot drift
// .odt/.odp (and the .ott/.ots/.otp templates), legacy Word .doc/.dot, OOXML
// variants (.docm/.dotx/.dotm), WPS Writer (.wps/.wpt), RTF, Word 2003 XML,
// MHTML archives, PowerPoint .ppt and .hwp/.hwpx open through the
// docs/slides/sheets import filters (converted copies)
const DOCX_RE = /\.(docx|docm|dotx|dotm|doc|dot|wps|wpt|rtf|xml|mht|mhtml|odt|ott|hwpx|hwp)$/i
const XLSX_RE = /\.(xlsx|xlsm|xls|csv|tsv|ods|ots)$/i
const PPTX_RE = /\.(pptx|ppt|odp|otp)$/i
const PDF_RE = /\.pdf$/i
const HTML_RE = /\.html?$/i
const IMAGE_RE = /\.(png|jpe?g|webp|bmp|gif|avif)$/i
const VIDEO_RE = /\.(mp4|webm|avi|mov|mkv)$/i

const TEXT_RE = /\.(md|markdown|txt|json)$/i

export { DOCX_RE, XLSX_RE, PPTX_RE, PDF_RE, HTML_RE, IMAGE_RE, VIDEO_RE, TEXT_RE }

export function appForPath(path: string): DocumentTabKind | undefined {
  if (DOCX_RE.test(path)) return 'docs'
  if (XLSX_RE.test(path)) return 'sheets'
  if (PPTX_RE.test(path)) return 'slides'
  if (PDF_RE.test(path)) return 'pdf'
  if (IMAGE_RE.test(path)) return 'image'
  if (TEXT_RE.test(path)) return 'markdown'
  if (HTML_RE.test(path)) return 'html'
  return undefined
}

/** A legal name in an extension no app routes to would turn an openable file into an unopenable one. */
export function renameStaysInApp(from: string, newName: string): boolean {
  const current = appForPath(from)
  if (!current) return true
  return appForPath(newName) === current
}
