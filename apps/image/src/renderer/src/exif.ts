/**
 * A minimal JPEG EXIF reader: just the few tags the information panel shows.
 *
 * Browsers apply EXIF orientation to what they draw, so nothing here is needed
 * to display a picture correctly; this only tells the user what the file says
 * about itself (camera, lens, exposure, when it was taken). PNG/WebP/GIF simply
 * return null — those rarely carry EXIF and parsing every container is not worth
 * a dependency.
 */

export interface ExifSummary {
  make?: string
  model?: string
  lens?: string
  taken?: string
  exposure?: string
  aperture?: string
  iso?: number
  focalLength?: string
  orientation?: number
}

/** tag ids we read, by where they live */
const IFD0_TAGS: Record<number, keyof ExifSummary> = {
  0x010f: 'make',
  0x0110: 'model',
  0x0112: 'orientation',
}

const EXIF_TAGS: Record<number, keyof ExifSummary> = {
  0x829a: 'exposure',
  0x829d: 'aperture',
  0x8827: 'iso',
  0x9003: 'taken',
  0x920a: 'focalLength',
  0xa434: 'lens',
}

const TAG_EXIF_IFD = 0x8769

/** true when the bytes start with a JPEG SOI marker */
export function isJpeg(bytes: Uint8Array): boolean {
  return bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8
}

/** the APP1 payload that starts with "Exif\0\0", or null */
export function findExifPayload(bytes: Uint8Array): Uint8Array | null {
  if (!isJpeg(bytes)) return null
  let offset = 2
  while (offset + 4 <= bytes.length) {
    if (bytes[offset] !== 0xff) return null
    const marker = bytes[offset + 1] as number
    const length = ((bytes[offset + 2] as number) << 8) | (bytes[offset + 3] as number)
    if (marker === 0xe1) {
      const start = offset + 4
      const payload = bytes.subarray(start, start + Math.max(0, length - 2))
      const isExif =
        payload.length > 6 &&
        payload[0] === 0x45 &&
        payload[1] === 0x78 &&
        payload[2] === 0x69 &&
        payload[3] === 0x66 &&
        payload[4] === 0 &&
        payload[5] === 0
      if (isExif) return payload.subarray(6)
      // keep looking: some files carry an XMP block before the Exif one
      offset = start + Math.max(0, length - 2)
      continue
    }
    if (marker === 0xda) return null
    offset += 2 + Math.max(0, length)
  }
  return null
}

class Reader {
  /** how many bytes we may read: offsets come from the file, so they are checked */
  readonly length: number

  constructor(
    readonly view: DataView,
    private readonly le: boolean,
  ) {
    this.length = view.byteLength
  }

  u16(offset: number): number {
    return this.view.getUint16(offset, this.le)
  }

  u32(offset: number): number {
    return this.view.getUint32(offset, this.le)
  }

  ascii(offset: number, length: number): string {
    let out = ''
    for (let i = 0; i < length; i++) {
      const code = this.view.getUint8(offset + i)
      if (code === 0) break
      out += String.fromCharCode(code)
    }
    return out.trim()
  }
}

/** one IFD's entries rewritten to the values we care about */
function readIfd(
  reader: Reader,
  tiff: number,
  ifdOffset: number,
  tags: Record<number, keyof ExifSummary>,
  into: ExifSummary,
): number | null {
  if (ifdOffset + 2 > reader.length) return null
  const count = reader.u16(ifdOffset)
  let exifPointer: number | null = null
  for (let i = 0; i < count; i++) {
    const entry = ifdOffset + 2 + i * 12
    if (entry + 12 > reader.length) break
    const tag = reader.u16(entry)
    const type = reader.u16(entry + 2)
    const valueCount = reader.u32(entry + 4)
    if (tag === TAG_EXIF_IFD) {
      exifPointer = reader.u32(entry + 8)
      continue
    }
    const key = tags[tag]
    if (!key) continue
    const size = type === 3 ? 2 : type === 4 ? 4 : type === 5 ? 8 : 1
    const total = size * valueCount
    const valueAt = total <= 4 ? entry + 8 : tiff + reader.u32(entry + 8)
    if (valueAt + total > reader.length) continue
    if (type === 2) {
      into[key] = reader.ascii(valueAt, valueCount) as never
    } else if (type === 3) {
      into[key] = reader.u16(valueAt) as never
    } else if (type === 4) {
      into[key] = reader.u32(valueAt) as never
    } else if (type === 5) {
      const numerator = reader.u32(valueAt)
      const denominator = reader.u32(valueAt + 4)
      into[key] = (denominator ? numerator / denominator : 0) as never
    }
  }
  return exifPointer
}

/** Read the handful of tags we show; null when the file carries no EXIF. */
export function readExif(bytes: Uint8Array): ExifSummary | null {
  const payload = findExifPayload(bytes)
  if (!payload) return null
  const view = new DataView(payload.buffer, payload.byteOffset, payload.byteLength)
  if (payload.length < 8) return null
  const order = view.getUint16(0, false)
  const le = order === 0x4949
  if (!le && order !== 0x4d4d) return null
  const reader = new Reader(view, le)
  if (reader.u16(2) !== 0x2a) return null
  const ifd0 = reader.u32(4)
  const summary: ExifSummary = {}
  const exifPointer = readIfd(reader, 0, ifd0, IFD0_TAGS, summary)
  if (exifPointer !== null) readIfd(reader, 0, exifPointer, EXIF_TAGS, summary)
  return Object.keys(summary).length > 0 ? summary : null
}

/** Human text for the information panel, one row per known tag. */
export function exifRows(summary: ExifSummary): Array<[string, string]> {
  const rows: Array<[string, string]> = []
  const camera = [summary.make, summary.model].filter(Boolean).join(' ')
  if (camera) rows.push(['相机', camera])
  if (summary.lens) rows.push(['镜头', summary.lens])
  if (summary.taken) rows.push(['拍摄时间', summary.taken.replace(/^(\d{4}):(\d{2}):(\d{2})/, '$1-$2-$3')])
  if (summary.exposure !== undefined) {
    const value = Number(summary.exposure)
    rows.push(['快门', value >= 1 ? `${value.toFixed(1)} 秒` : `1/${Math.round(1 / value)} 秒`])
  }
  if (summary.aperture !== undefined) rows.push(['光圈', `f/${Number(summary.aperture).toFixed(1)}`])
  if (summary.iso !== undefined) rows.push(['ISO', String(summary.iso)])
  if (summary.focalLength !== undefined) {
    rows.push(['焦距', `${Math.round(Number(summary.focalLength))} mm`])
  }
  if (summary.orientation !== undefined && summary.orientation !== 1) {
    rows.push(['方向', `已按 EXIF 方向校正（${summary.orientation}）`])
  }
  return rows
}