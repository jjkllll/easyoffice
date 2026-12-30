import { normalizeVector } from './embedding'

export function encodeVectorBase64(vec: Float32Array): string {
  const buf = Buffer.allocUnsafe(vec.length * 4)
  for (let i = 0; i < vec.length; i++) buf.writeFloatLE(vec[i]!, i * 4)
  return buf.toString('base64')
}

export function decodeVectorBase64(raw: unknown, dims: number): Float32Array | null {
  if (typeof raw !== 'string' || !Number.isInteger(dims) || dims < 1 || dims > 4096) return null
  if (raw.length > 32_000) return null
  let buf: Buffer
  try {
    buf = Buffer.from(raw, 'base64')
  } catch {
    return null
  }
  if (buf.length !== dims * 4) return null
  const out = new Float32Array(dims)
  for (let i = 0; i < dims; i++) {
    const value = buf.readFloatLE(i * 4)
    if (!Number.isFinite(value)) return null
    out[i] = value
  }
  try {
    return normalizeVector(out)
  } catch {
    return null
  }
}
