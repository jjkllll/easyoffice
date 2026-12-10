import { describe, expect, it } from 'vitest'
import { exifRows, findExifPayload, isJpeg, readExif } from '../src/renderer/src/exif'

/**
 * A JPEG carrying a small, real EXIF block: IFD0 with Make/Model/Orientation and
 * an Exif sub-IFD with DateTimeOriginal, ISO and a rational exposure. Built by
 * hand so the parser is tested against bytes, not against its own writer.
 */
function jpegWithExif(): Uint8Array {
  const entries: Array<{ tag: number; type: number; count: number; value: number }> = [
    { tag: 0x010f, type: 2, count: 6, value: 0 }, // Make (offset patched below)
    { tag: 0x0110, type: 2, count: 6, value: 0 }, // Model
    { tag: 0x0112, type: 3, count: 1, value: 6 },
    { tag: 0x8769, type: 4, count: 1, value: 0 }, // Exif IFD pointer
  ]
  const ifd0Size = 2 + entries.length * 12 + 4
  const asciiMake = 'Canon\0'
  const asciiModel = 'EOS R6\0'
  const makeAt = 8 + ifd0Size
  const modelAt = makeAt + asciiMake.length
  const exifIfdAt = modelAt + asciiModel.length
  const exifEntries: Array<{ tag: number; type: number; count: number; value: number }> = [
    { tag: 0x9003, type: 2, count: 20, value: 0 },
    { tag: 0x8827, type: 3, count: 1, value: 400 },
    { tag: 0x829a, type: 5, count: 1, value: 0 },
    { tag: 0x829d, type: 5, count: 1, value: 0 },
  ]
  const exifIfdSize = 2 + exifEntries.length * 12 + 4
  const dateAt = exifIfdAt + exifIfdSize
  const exposureAt = dateAt + 20
  const apertureAt = exposureAt + 8
  entries[0]!.value = makeAt
  entries[1]!.value = modelAt
  entries[3]!.value = exifIfdAt
  exifEntries[0]!.value = dateAt
  exifEntries[2]!.value = exposureAt
  exifEntries[3]!.value = apertureAt

  const size = apertureAt + 8
  const buf = new Uint8Array(size)
  const view = new DataView(buf.buffer)
  const writeAscii = (at: number, text: string) => {
    for (let i = 0; i < text.length; i++) buf[at + i] = text.charCodeAt(i)
  }
  // TIFF header, little endian
  view.setUint16(0, 0x4949, false)
  view.setUint16(2, 0x2a, true)
  view.setUint32(4, 8, true)
  // IFD0
  view.setUint16(8, entries.length, true)
  entries.forEach((entry, i) => {
    const at = 10 + i * 12
    view.setUint16(at, entry.tag, true)
    view.setUint16(at + 2, entry.type, true)
    view.setUint32(at + 4, entry.count, true)
    if (entry.type === 3 && entry.count === 1) view.setUint16(at + 8, entry.value, true)
    else view.setUint32(at + 8, entry.value, true)
  })
  view.setUint32(10 + entries.length * 12, 0, true)
  writeAscii(makeAt, asciiMake)
  writeAscii(modelAt, asciiModel)
  // Exif sub-IFD
  view.setUint16(exifIfdAt, exifEntries.length, true)
  exifEntries.forEach((entry, i) => {
    const at = exifIfdAt + 2 + i * 12
    view.setUint16(at, entry.tag, true)
    view.setUint16(at + 2, entry.type, true)
    view.setUint32(at + 4, entry.count, true)
    if (entry.type === 3 && entry.count === 1) view.setUint16(at + 8, entry.value, true)
    else view.setUint32(at + 8, entry.value, true)
  })
  view.setUint32(exifIfdAt + 2 + exifEntries.length * 12, 0, true)
  writeAscii(dateAt, '2024:05:01 18:30:00\0')
  view.setUint32(exposureAt, 1, true)
  view.setUint32(exposureAt + 4, 250, true)
  view.setUint32(apertureAt, 28, true)
  view.setUint32(apertureAt + 4, 10, true)

  // wrap it in JPEG: SOI, APP1(Exif), EOI
  const payload = new Uint8Array(6 + buf.length)
  payload.set([0x45, 0x78, 0x69, 0x66, 0, 0])
  payload.set(buf, 6)
  const app1 = new Uint8Array(4 + payload.length)
  app1.set([0xff, 0xe1, ((payload.length + 2) >> 8) & 0xff, (payload.length + 2) & 0xff])
  app1.set(payload, 4)
  const out = new Uint8Array(2 + app1.length + 2)
  out.set([0xff, 0xd8])
  out.set(app1, 2)
  out.set([0xff, 0xd9], 2 + app1.length)
  return out
}

describe('EXIF', () => {
  it('recognises a JPEG and finds its Exif payload', () => {
    const bytes = jpegWithExif()
    expect(isJpeg(bytes)).toBe(true)
    expect(findExifPayload(bytes)).not.toBeNull()
  })

  it('reads the tags the information panel shows', () => {
    const summary = readExif(jpegWithExif())
    expect(summary).not.toBeNull()
    expect(summary?.make).toBe('Canon')
    expect(summary?.model).toBe('EOS R6')
    expect(summary?.iso).toBe(400)
    expect(summary?.orientation).toBe(6)
    expect(summary?.taken).toContain('2024')
    // 1/250 s and f/2.8 come out of the rationals
    expect(summary?.exposure).toBeCloseTo(0.004, 4)
    expect(summary?.aperture).toBeCloseTo(2.8, 2)
  })

  it('formats the rows for people', () => {
    const rows = exifRows(readExif(jpegWithExif()) ?? {})
    const byLabel = Object.fromEntries(rows)
    expect(byLabel['相机']).toBe('Canon EOS R6')
    expect(byLabel['拍摄时间']).toBe('2024-05-01 18:30:00')
    expect(byLabel['快门']).toBe('1/250 秒')
    expect(byLabel['光圈']).toBe('f/2.8')
    expect(byLabel['ISO']).toBe('400')
    expect(byLabel['方向']).toContain('EXIF 方向')
  })

  it('returns null for a PNG or a JPEG without EXIF', () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    expect(isJpeg(png)).toBe(false)
    expect(readExif(png)).toBeNull()
    expect(readExif(new Uint8Array([0xff, 0xd8, 0xff, 0xd9]))).toBeNull()
  })
})
