import { describe, expect, it } from 'vitest'
import {
  bearerMatches,
  deriveAuthToken,
  deriveKeyId,
  signPayload,
  verifySignature,
} from '../src/main/kb/auth'
import {
  buildPresenceBlock,
  verifyPresenceBlock,
  type KbPresenceInput,
} from '../src/main/kb/presence'
import { decodeVectorBase64, encodeVectorBase64 } from '../src/main/kb/vectors'
import { fuseSearchSources, shouldFanOut } from '../src/main/kb/aggregate'
import { isInsideCacheRoot, remoteDocCachePath, safeFileName } from '../src/main/kb/remote-cache'
import type { KbSearchResult } from '../src/main/kb/search'

const KEY = 'team-secret'
const NOW = 1_700_000_000_000

describe('KB LAN auth and presence', () => {
  it('derives stable credentials and compares bearer tokens safely', () => {
    const token = deriveAuthToken(KEY)
    expect(token).toMatch(/^[0-9a-f]{64}$/)
    expect(deriveAuthToken('other')).not.toBe(token)
    expect(deriveKeyId(KEY)).toMatch(/^[0-9a-f]{8}$/)
    expect(bearerMatches('Bearer ' + token, KEY)).toBe(true)
    expect(bearerMatches('bearer ' + token, KEY)).toBe(true)
    expect(bearerMatches('Bearer wrong', KEY)).toBe(false)
    expect(bearerMatches('', KEY)).toBe(false)
    expect(bearerMatches('Bearer ' + token, '')).toBe(false)
  })

  it('signs and verifies payloads, rejecting tampering and wrong keys', () => {
    const signature = signPayload(KEY, 'hello')
    expect(verifySignature(KEY, 'hello', signature)).toBe(true)
    expect(verifySignature(KEY, 'hello!', signature)).toBe(false)
    expect(verifySignature('wrong-key', 'hello', signature)).toBe(false)
    expect(verifySignature(KEY, 'hello', 'not-hex')).toBe(false)
  })

  it('builds and verifies a presence block bound to instance, name and key', () => {
    const input: KbPresenceInput = {
      instanceId: 'eo-1234',
      name: 'Alice-PC',
      port: 8473,
      docs: 12,
      chunks: 40,
      embedded: 39,
      embed: { modelId: 'qwen3-embedding-0.6b-q8', dims: 1024, revision: 'r1' },
    }
    const block = buildPresenceBlock(input, KEY, NOW)
    expect(block.keyId).toBe(deriveKeyId(KEY))
    const verified = verifyPresenceBlock(block, {
      instanceId: input.instanceId,
      name: input.name,
      key: KEY,
      address: '192.168.1.10',
      now: NOW + 1000,
    })
    expect(verified).toMatchObject({
      peerId: 'eo-1234',
      name: 'Alice-PC',
      address: '192.168.1.10',
      port: 8473,
      docs: 12,
      chunks: 40,
      embedded: 39,
    })
    expect(verified?.embed?.dims).toBe(1024)
    // wrong key / wrong envelope / tampered / stale all fail closed
    expect(
      verifyPresenceBlock(block, {
        instanceId: input.instanceId,
        name: input.name,
        key: 'other',
        address: '192.168.1.10',
        now: NOW,
      }),
    ).toBeNull()
    expect(
      verifyPresenceBlock(block, {
        instanceId: 'eo-other',
        name: input.name,
        key: KEY,
        address: '192.168.1.10',
        now: NOW,
      }),
    ).toBeNull()
    expect(
      verifyPresenceBlock({ ...block, docs: 999 }, {
        instanceId: input.instanceId,
        name: input.name,
        key: KEY,
        address: '192.168.1.10',
        now: NOW,
      }),
    ).toBeNull()
    expect(
      verifyPresenceBlock(block, {
        instanceId: input.instanceId,
        name: input.name,
        key: KEY,
        address: '192.168.1.10',
        now: NOW + 61_000,
      }),
    ).toBeNull()
    expect(verifyPresenceBlock({ ...block, v: 2 }, {
      instanceId: input.instanceId,
      name: input.name,
      key: KEY,
      address: '192.168.1.10',
      now: NOW,
    })).toBeNull()
    expect(verifyPresenceBlock(null, {
      instanceId: input.instanceId,
      name: input.name,
      key: KEY,
      address: '192.168.1.10',
      now: NOW,
    })).toBeNull()
  })

  it('encodes query vectors as base64 float32 and rejects bad payloads', () => {
    const vec = Float32Array.from([1, 0, 0, 0])
    const encoded = encodeVectorBase64(vec)
    expect(decodeVectorBase64(encoded, 4)).toEqual(vec)
    expect(decodeVectorBase64(encoded, 3)).toBeNull()
    expect(decodeVectorBase64('not-base64', 4)).toBeNull()
    const zero = encodeVectorBase64(Float32Array.from([0, 0, 0, 0]))
    expect(decodeVectorBase64(zero, 4)).toBeNull()
    expect(decodeVectorBase64(123, 4)).toBeNull()
    expect(decodeVectorBase64(encoded, 99999)).toBeNull()
  })
})

describe('KB aggregation and remote cache helpers', () => {
  const hit = (overrides: Partial<KbSearchResult>): KbSearchResult => ({
    path: '/docs/a.md',
    folder: 'docs',
    name: 'a.md',
    ext: 'md',
    snippet: 'snippet',
    docId: 'd1',
    mode: 'hybrid',
    ...overrides,
  })

  it('fuses sources with RRF, dedupes by content_hash and prefers local representative', () => {
    const local = [hit({ path: '/local/a.md', contentHash: 'h1', docId: 'l1', score: 0.1 })]
    const peer = [
      hit({ path: '/cache/a.md', contentHash: 'h1', docId: 'p1', sourceLabel: 'Bob' }),
      hit({ path: '/cache/b.md', contentHash: 'h2', docId: 'p2', sourceLabel: 'Bob' }),
    ]
    const merged = fuseSearchSources(
      [
        { sourceId: 'local', sourceLabel: 'local', hits: local },
        { sourceId: 'peer-bob', sourceLabel: 'Bob', hits: peer },
      ],
      8,
      'local',
    )
    expect(merged).toHaveLength(2)
    const h1 = merged.find((item) => item.contentHash === 'h1')!
    expect(h1.path).toBe('/local/a.md')
    expect(h1.sourceLabel).toBe('local')
    // h1 got contributions from both sources so it outranks h2
    expect(merged[0]!.contentHash).toBe('h1')
    expect(merged[1]!.sourceLabel).toBe('Bob')
  })

  it('decides fan-out by mode and local similarity against minScore', () => {
    expect(shouldFanOut('local', null, 0.28, true)).toBe(false)
    expect(shouldFanOut('auto', 0.5, 0.28, true)).toBe(false)
    expect(shouldFanOut('auto', 0.2, 0.28, true)).toBe(true)
    expect(shouldFanOut('auto', null, 0.28, true)).toBe(true)
    expect(shouldFanOut('lan', 0.9, 0.28, true)).toBe(true)
    expect(shouldFanOut('lan', 0.9, 0.28, false)).toBe(false)
    expect(shouldFanOut('auto', 0.2, 0.28, false)).toBe(false)
  })

  it('builds cache paths inside the cache root with sanitized segments', () => {
    const root = '/tmp/kb-cache'
    const path = remoteDocCachePath(root, 'eo/../evil', 'doc:1', '../x y&\.md')
    expect(isInsideCacheRoot(root, path)).toBe(true)
    expect(path).not.toContain('evil/../evil')
    expect(path).not.toContain('..')
    expect(safeFileName('../a b?.md')).not.toContain('..')
    expect(safeFileName('../../')).toBe('document')
    expect(isInsideCacheRoot(root, '/tmp/kb-cache-other/x')).toBe(false)
  })
})
