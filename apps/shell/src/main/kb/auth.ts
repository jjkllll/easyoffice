import { createHmac, timingSafeEqual } from 'node:crypto'

/** Team-key derived credentials for LAN KB presence and HTTP auth. */

export function deriveAuthToken(key: string): string {
  return createHmac('sha256', key).update('eo-kb-auth').digest('hex')
}

export function deriveAnnounceKey(key: string): Buffer {
  return createHmac('sha256', key).update('eo-kb-announce').digest()
}

export function deriveKeyId(key: string): string {
  return createHmac('sha256', key).update('eo-kb-key-id').digest('hex').slice(0, 8)
}

export function signPayload(key: string, payload: string): string {
  return createHmac('sha256', deriveAnnounceKey(key)).update(payload).digest('hex')
}

function hexBytes(value: string): Buffer | null {
  if (!/^[0-9a-f]+$/i.test(value) || value.length % 2 !== 0) return null
  return Buffer.from(value, 'hex')
}

export function verifySignature(key: string, payload: string, signature: string): boolean {
  const expected = signPayload(key, payload)
  const a = hexBytes(expected)
  const b = hexBytes(signature)
  if (!a || !b || a.length !== b.length) return false
  return timingSafeEqual(a, b)
}

export function bearerMatches(header: string | undefined, key: string): boolean {
  if (!header || !key) return false
  const match = /^Bearer\s+(\S+)$/i.exec(header.trim())
  if (!match) return false
  const given = Buffer.from(match[1]!, 'utf8')
  const expected = Buffer.from(deriveAuthToken(key), 'utf8')
  return given.length === expected.length && timingSafeEqual(given, expected)
}
