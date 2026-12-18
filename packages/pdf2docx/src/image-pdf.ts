/**
 * Minimal one-page PDF holding a single JPEG XObject (DCTDecode) filling the
 * page. Used by the shell's image → document conversion: the existing
 * pdf2docx pipeline extracts the page image and recovers text with the local
 * platform OCR, exactly as it does for a scanned PDF page.
 *
 * Page dimensions map CSS pixels at 96 DPI to PDF points (1 px = 0.75 pt).
 */
const POINTS_PER_PIXEL = 72 / 96

export function buildImagePdfBytes(
  jpeg: Uint8Array,
  pixelWidth: number,
  pixelHeight: number,
): Uint8Array {
  if (
    !Number.isFinite(pixelWidth) ||
    !Number.isFinite(pixelHeight) ||
    pixelWidth < 1 ||
    pixelHeight < 1
  ) {
    throw new Error('invalid image dimensions for PDF')
  }
  const encoder = new TextEncoder()
  const chunks: Uint8Array[] = []
  let length = 0
  const push = (part: string | Uint8Array): void => {
    const bytes = typeof part === 'string' ? encoder.encode(part) : part
    chunks.push(bytes)
    length += bytes.length
  }
  const offsets: number[] = [0]
  const begin = (id: number): void => {
    offsets[id] = length
    push(`${id} 0 obj\n`)
  }
  const end = (): void => {
    push('endobj\n')
  }
  const pageWidth = Number((pixelWidth * POINTS_PER_PIXEL).toFixed(3))
  const pageHeight = Number((pixelHeight * POINTS_PER_PIXEL).toFixed(3))
  const content = `q\n${pageWidth} 0 0 ${pageHeight} 0 0 cm\n/Im0 Do\nQ\n`

  push('%PDF-1.4\n')
  begin(1)
  push('<< /Type /Catalog /Pages 2 0 R >>\n')
  end()
  begin(2)
  push('<< /Type /Pages /Kids [3 0 R] /Count 1 >>\n')
  end()
  begin(3)
  push(
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pageWidth} ${pageHeight}] ` +
      '/Resources << /XObject << /Im0 4 0 R >> >> /Contents 5 0 R >>\n',
  )
  end()
  begin(4)
  push(
    `<< /Type /XObject /Subtype /Image /Width ${Math.round(pixelWidth)} /Height ${Math.round(pixelHeight)} ` +
      `/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.length} >>\nstream\n`,
  )
  push(jpeg)
  push('\nendstream\n')
  end()
  begin(5)
  const contentBytes = encoder.encode(content)
  push(`<< /Length ${contentBytes.length} >>\nstream\n`)
  push(contentBytes)
  push('endstream\n')
  end()

  const xrefAt = length
  push('xref\n0 6\n0000000000 65535 f \n')
  for (let id = 1; id <= 5; id++) {
    push(`${String(offsets[id]).padStart(10, '0')} 00000 n \n`)
  }
  push(`trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xrefAt}\n%%EOF\n`)

  const out = new Uint8Array(length)
  let at = 0
  for (const chunk of chunks) {
    out.set(chunk, at)
    at += chunk.length
  }
  return out
}