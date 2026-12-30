import { deriveKeyId, signPayload, verifySignature } from './auth'

export interface KbPresenceEmbed {
  modelId: string
  dims: number
  revision: string
}

export interface KbPresenceBlock {
  v: 1
  port: number
  docs: number
  chunks: number
  embedded: number
  embed: KbPresenceEmbed | null
  keyId: string
  ts: number
  mac: string
}

export interface KbPresenceInput {
  instanceId: string
  name: string
  port: number
  docs: number
  chunks: number
  embedded: number
  embed: KbPresenceEmbed | null
}

export interface KbPresenceRecord {
  peerId: string
  name: string
  address: string
  port: number
  docs: number
  chunks: number
  embedded: number
  embed: KbPresenceEmbed | null
  seenAt: number
}

const MAX_SKEW_MS = 60_000

function canonical(
  instanceId: string,
  name: string,
  block: Omit<KbPresenceBlock, 'mac'>,
): string {
  return JSON.stringify([
    instanceId,
    name,
    block.v,
    block.port,
    block.docs,
    block.chunks,
    block.embedded,
    block.embed ? block.embed.modelId : '',
    block.embed ? block.embed.dims : 0,
    block.embed ? block.embed.revision : '',
    block.keyId,
    block.ts,
  ])
}

export function buildPresenceBlock(
  input: KbPresenceInput,
  key: string,
  now = Date.now(),
): KbPresenceBlock {
  const base = {
    v: 1 as const,
    port: input.port,
    docs: input.docs,
    chunks: input.chunks,
    embedded: input.embedded,
    embed: input.embed,
    keyId: deriveKeyId(key),
    ts: Math.floor(now),
  }
  return { ...base, mac: signPayload(key, canonical(input.instanceId, input.name, base)) }
}

function nonNegativeInt(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : null
}

export function verifyPresenceBlock(
  raw: unknown,
  context: { instanceId?: unknown; name?: unknown; key: string; address: string; now?: number },
): KbPresenceRecord | null {
  if (!context.key) return null
  if (!raw || typeof raw !== 'object') return null
  const obj = raw as Record<string, unknown>
  if (obj.v !== 1) return null
  if (typeof obj.port !== 'number' || !Number.isInteger(obj.port) || obj.port <= 0 || obj.port > 65535) {
    return null
  }
  const docs = nonNegativeInt(obj.docs)
  const chunks = nonNegativeInt(obj.chunks)
  const embedded = nonNegativeInt(obj.embedded)
  if (docs === null || chunks === null || embedded === null) return null
  if (typeof obj.ts !== 'number' || !Number.isFinite(obj.ts)) return null
  const now = context.now ?? Date.now()
  if (Math.abs(now - obj.ts) > MAX_SKEW_MS) return null
  if (typeof obj.keyId !== 'string' || obj.keyId !== deriveKeyId(context.key)) return null
  if (typeof obj.mac !== 'string') return null
  let embed: KbPresenceEmbed | null = null
  if (obj.embed !== null && obj.embed !== undefined) {
    if (typeof obj.embed !== 'object') return null
    const e = obj.embed as Record<string, unknown>
    if (
      typeof e.modelId !== 'string' ||
      !e.modelId ||
      typeof e.dims !== 'number' ||
      !Number.isInteger(e.dims) ||
      e.dims < 1 ||
      e.dims > 4096 ||
      typeof e.revision !== 'string'
    ) {
      return null
    }
    embed = { modelId: e.modelId.slice(0, 200), dims: e.dims, revision: e.revision.slice(0, 128) }
  }
  const instanceId = typeof context.instanceId === 'string' ? context.instanceId.trim() : ''
  const name = typeof context.name === 'string' ? context.name.trim() : ''
  if (!instanceId) return null
  const blockBase = {
    v: 1 as const,
    port: obj.port,
    docs,
    chunks,
    embedded,
    embed,
    keyId: obj.keyId,
    ts: obj.ts,
  }
  if (!verifySignature(context.key, canonical(instanceId, name, blockBase), obj.mac)) return null
  return {
    peerId: instanceId.slice(0, 128),
    name: (name || 'EasyOffice').slice(0, 120),
    address: context.address,
    port: obj.port,
    docs,
    chunks,
    embedded,
    embed,
    seenAt: now,
  }
}
