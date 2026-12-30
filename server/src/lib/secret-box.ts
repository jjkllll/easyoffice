import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto'

function keyMaterial(pepper: string, purpose: string): Buffer {
  return createHash('sha256').update(`${purpose}:${pepper}`).digest()
}

export function encryptSecret(pepper: string, purpose: string, plain: string): string {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', keyMaterial(pepper, purpose), iv)
  const data = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()])
  return `${iv.toString('base64')}.${cipher.getAuthTag().toString('base64')}.${data.toString('base64')}`
}

export function decryptSecret(pepper: string, purpose: string, payload: string): string | null {
  const parts = payload.split('.')
  if (parts.length !== 3) return null
  try {
    const decipher = createDecipheriv(
      'aes-256-gcm',
      keyMaterial(pepper, purpose),
      Buffer.from(parts[0]!, 'base64'),
    )
    decipher.setAuthTag(Buffer.from(parts[1]!, 'base64'))
    return Buffer.concat([
      decipher.update(Buffer.from(parts[2]!, 'base64')),
      decipher.final(),
    ]).toString('utf8')
  } catch {
    return null
  }
}

export function keyHint(key: string): string {
  return `…${key.length > 4 ? key.slice(-4) : key}`
}
