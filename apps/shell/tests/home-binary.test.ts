import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { extractFetchedBinary, sniffImageMime } from '../src/main/home-binary'

vi.mock('electron', () => ({
  nativeImage: {
    createFromBuffer: () => ({
      isEmpty: () => false,
      getSize: () => ({ width: 100, height: 80 }),
      toPNG: () => Buffer.from([1, 2, 3]),
      toJPEG: () => Buffer.from([4, 5, 6]),
      resize() {
        return this
      },
    }),
  },
}))
vi.mock('../src/main/pdf2docx-local', () => ({
  ensureOcrEngine: () => () => ({ lines: [{ text: 'OCR text', confidence: 0.9 }], paperShare: 0.5 }),
  convertPdfBytesToDocxLocal: async () => ({ docx: new Uint8Array([1]), pages: 1, warnings: [], pageResults: [], scannedDocument: false }),
}))

const fixture = (rel: string) => new Uint8Array(readFileSync(resolve(__dirname, rel)))

describe('fetched binary extraction', () => {
  it('extracts text from a PDF locally', async () => {
    const bytes = fixture('../../../packages/pdf2docx/tests/fixtures/invoice-text-merge.pdf')
    const result = await extractFetchedBinary({
      bytes, mime: 'application/pdf', url: 'https://example.com/invoice.pdf', requirements: '', maxChars: 12_000,
    })
    expect(result.error).toBeUndefined()
    expect(result.text?.length).toBeGreaterThan(20)
    expect(result.note).toContain('PDF')
  })

  it('extracts text from an Office document and a text-like binary', async () => {
    const doc = fixture('../../../packages/file-parse/tests/fixtures/legacy-sample.doc')
    const r1 = await extractFetchedBinary({
      bytes: doc, mime: 'application/msword', url: 'https://example.com/letter.doc', requirements: '', maxChars: 12_000,
    })
    expect(r1.error).toBeUndefined()
    expect(r1.note).toContain('.doc')
    const txt = new TextEncoder().encode('hello from a fetched text file')
    const r2 = await extractFetchedBinary({
      bytes: txt, mime: 'application/octet-stream', url: 'https://example.com/notes.txt', requirements: '', maxChars: 12_000,
    })
    expect(r2.text).toContain('hello from a fetched text file')
  })

  it('extracts SVG text and rejects unknown binary content', async () => {
    const svg = new TextEncoder().encode('<svg><text>Hello SVG</text></svg>')
    const r1 = await extractFetchedBinary({
      bytes: svg, mime: 'image/svg+xml', url: 'https://example.com/x.svg', requirements: '', maxChars: 12_000,
    })
    expect(r1.text).toContain('Hello SVG')
    const r2 = await extractFetchedBinary({
      bytes: new Uint8Array([0, 1, 2, 3]), mime: 'application/octet-stream', url: 'https://example.com/file.bin', requirements: '', maxChars: 12_000,
    })
    expect(r2.error).toContain('not a readable')
  })

  it('reads images with local OCR and the vision analyzer', async () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a])
    expect(sniffImageMime(png)).toBe('image/png')
    const analyzeMedia = vi.fn(async () => ({ ok: true, text: 'A bar chart with value 42' }))
    const result = await extractFetchedBinary(
      { bytes: png, mime: 'image/png', url: 'https://example.com/chart.png', requirements: 'read the chart', maxChars: 10_000 },
      { analyzeMedia },
    )
    expect(result.error).toBeUndefined()
    expect(result.text).toContain('OCR text')
    expect(result.text).toContain('A bar chart with value 42')
    expect(analyzeMedia).toHaveBeenCalledWith(expect.arrayContaining([expect.objectContaining({ mime: 'image/jpeg' })]), 'read the chart')
  })

  it('analyzes fetched audio and video through the multimodal analyzer', async () => {
    const wav = new Uint8Array([0x52, 0x49, 0x46, 0x46, 1, 2, 3, 4, 0x57, 0x41, 0x56, 0x45])
    const analyzeMedia = vi.fn(async () => ({ ok: true, text: 'Transcript: hello world' }))
    const a = await extractFetchedBinary(
      { bytes: wav, mime: 'audio/wav', url: 'https://example.com/meeting.wav', requirements: '', maxChars: 10_000 },
      { analyzeMedia },
    )
    expect(a.error).toBeUndefined()
    expect(a.text).toContain('Transcript: hello world')
    expect(a.note).toContain('audio')
    expect(analyzeMedia).toHaveBeenCalledWith([{ mime: 'audio/wav', base64: Buffer.from(wav).toString('base64') }], expect.stringContaining('audio'))

    const mp4 = new Uint8Array([0, 0, 0, 0x20, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d])
    const videoAnalyzer = vi.fn(async () => ({ ok: true, text: 'A person waves at the camera' }))
    const v = await extractFetchedBinary(
      { bytes: mp4, mime: 'application/octet-stream', url: 'https://example.com/clip.mp4', requirements: 'describe the scene', maxChars: 10_000 },
      { analyzeMedia: videoAnalyzer },
    )
    expect(v.error).toBeUndefined()
    expect(v.text).toContain('A person waves at the camera')
    expect(v.note).toContain('video')
    expect(videoAnalyzer).toHaveBeenCalledWith([{ mime: 'video/mp4', base64: Buffer.from(mp4).toString('base64') }], 'describe the scene')
  })
})