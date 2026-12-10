/**
 * One file through the batch pipeline: read the bytes, decode, scale the long
 * edge, re-encode in the chosen format, write it into the output folder.
 *
 * The editor's own renderer does this per document; batch repeats the same four
 * steps with no op stack, so a batch copy is exactly "open and export".
 */
import { encodeCanvas, extensionFor, type ExportFormat } from './export'
import { fitLongEdge } from './document'

export interface ConvertRequest {
  path: string
  outDir: string
  format: ExportFormat
  quality: number
  maxSide?: number
}

export interface ConvertResult {
  path: string
  size: number
  width: number
  height: number
}

/**
 * Decode a `data:` URL ourselves. `fetch()` on a data URL is governed by the
 * renderer's CSP (`connect-src` falls back to `default-src 'self'`), so it is
 * blocked here; `atob` is not.
 */
function dataUrlToBlob(dataUrl: string, mime: string): Blob {
  const comma = dataUrl.indexOf(',')
  const payload = comma >= 0 ? dataUrl.slice(comma + 1) : ''
  const binary = atob(payload)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return new Blob([bytes], { type: mime })
}

export async function convertFile(request: ConvertRequest): Promise<ConvertResult> {
  const opened = await window.imageApi.read(request.path)
  if (!opened) throw new Error('读不到这个文件')

  const bitmap = await createImageBitmap(dataUrlToBlob(opened.dataUrl, opened.mime))
  const size = fitLongEdge(
    { width: bitmap.width, height: bitmap.height },
    request.maxSide ?? Math.max(bitmap.width, bitmap.height),
  )
  const canvas = document.createElement('canvas')
  canvas.width = size.width
  canvas.height = size.height
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('画布不可用')
  ctx.imageSmoothingEnabled = true
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(bitmap, 0, 0, size.width, size.height)
  bitmap.close()

  const blob = await encodeCanvas(canvas, {
    format: request.format,
    quality: request.quality,
  })
  const bytes = new Uint8Array(await blob.arrayBuffer())
  const name = `${opened.name.replace(/\.[^./\\]+$/, '')}.${extensionFor(request.format)}`
  const saved = await window.imageApi.batchSave({ dir: request.outDir, name, data: bytes })
  if (!saved) throw new Error('写不进输出文件夹')
  return { ...saved, width: size.width, height: size.height }
}

export type { ExportFormat }
