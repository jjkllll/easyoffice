import { openSync, readSync, closeSync } from 'node:fs'

/**
 * Minimal GGUF header reader: enough to label an imported model and to tell the
 * settings page what it is (architecture, context, size class) without loading
 * the file or pulling in a parser dependency.
 *
 * Format: magic "GGUF", u32 version, u64 tensor count, u64 kv count, then a
 * typed key/value table. Only the keys this app acts on are decoded.
 */

const GGUF_MAGIC = 'GGUF'

export interface GgufInfo {
  architecture: string
  contextTokens: number
  /** parameter count in billions, when the file says so */
  paramsB: number
  /** the file carries a chat template, i.e. the server can do tool calls */
  hasChatTemplate: boolean
  fileType: string
}

type Reader = {
  u32: () => number
  u64: () => number
  i32: () => number
  f32: () => number
  str: () => string
}

function makeReader(buffer: Buffer): Reader {
  let offset = 0
  const need = (bytes: number): void => {
    if (offset + bytes > buffer.length) throw new Error('truncated GGUF header')
  }
  return {
    u32: () => {
      need(4)
      const value = buffer.readUInt32LE(offset)
      offset += 4
      return value
    },
    u64: () => {
      need(8)
      const value = Number(buffer.readBigUInt64LE(offset))
      offset += 8
      return value
    },
    i32: () => {
      need(4)
      const value = buffer.readInt32LE(offset)
      offset += 4
      return value
    },
    f32: () => {
      need(4)
      const value = buffer.readFloatLE(offset)
      offset += 4
      return value
    },
    str: () => {
      const length = Number(buffer.readBigUInt64LE(offset))
      offset += 8
      need(length)
      const value = buffer.toString('utf8', offset, offset + length)
      offset += length
      return value
    },
  }
}

const SCALAR: Record<number, (reader: Reader) => unknown> = {
  0: (r) => r.u32(), // uint8
  1: (r) => r.u32(), // int8
  2: (r) => r.u32(), // uint16
  3: (r) => r.u32(), // int16
  4: (r) => r.u32(), // uint32
  5: (r) => r.i32(), // int32
  6: (r) => r.f32(), // float32
  7: (r) => (r.u32() !== 0 ? 1 : 0), // bool
  10: (r) => r.u64(), // uint64
  11: (r) => Number(r.u64()), // int64
  12: (r) => r.u64(), // float64 (kept as number; only used for sizes)
}

const STRING = 8
const ARRAY = 9

/** Read one value; arrays of strings (tokenizer vocab) are skipped, not stored. */
function readValue(reader: Reader, type: number): unknown {
  if (type === STRING) return reader.str()
  if (type === ARRAY) {
    const itemType = reader.u32()
    const count = Number(reader.u64())
    if (itemType !== STRING && SCALAR[itemType]) {
      for (let i = 0; i < count; i += 1) SCALAR[itemType](reader)
      return undefined
    }
    if (itemType === STRING) {
      for (let i = 0; i < count; i += 1) reader.str()
      return undefined
    }
    throw new Error(`unsupported GGUF array element type ${itemType}`)
  }
  const scalar = SCALAR[type]
  if (!scalar) throw new Error(`unsupported GGUF value type ${type}`)
  return scalar(reader)
}

/**
 * Parse the metadata of one GGUF file. Throws when the file is not GGUF or its
 * header is unreadable — the caller turns that into "this file is not a model".
 */
export function readGguf(path: string, maxBytes = 64 * 1024 * 1024): GgufInfo {
  const fd = openSync(path, 'r')
  try {
    const header = Buffer.alloc(24)
    const headerBytes = readSync(fd, header, 0, 24, 0)
    if (headerBytes < 24 || header.toString('ascii', 0, 4) !== GGUF_MAGIC) {
      throw new Error('not a GGUF file')
    }
    const version = header.readUInt32LE(4)
    if (version < 2 || version > 3) throw new Error(`unsupported GGUF version ${version}`)
    // tensor count is irrelevant here; the kv table follows
    const kvCount = Number(header.readBigUInt64LE(16))

    // the metadata table sits at the front; read a bounded slice so a 30 GB
    // file is never pulled into memory whole
    const buffer = Buffer.alloc(maxBytes)
    const bytes = readSync(fd, buffer, 0, maxBytes, 0)
    const reader = makeReader(buffer.subarray(0, bytes))
    reader.u32()
    reader.u32() // magic + version
    reader.u64() // tensor count
    reader.u64() // kv count

    const meta = new Map<string, unknown>()
    for (let i = 0; i < kvCount; i += 1) {
      const key = reader.str()
      const type = reader.u32()
      meta.set(key, readValue(reader, type))
    }

    const str = (key: string): string => {
      const value = meta.get(key)
      return typeof value === 'string' ? value : ''
    }
    const num = (key: string): number => {
      const value = meta.get(key)
      return typeof value === 'number' ? value : 0
    }

    const architecture = str('general.architecture') || 'unknown'
    const contextTokens =
      num(`${architecture}.context_length`) || num('llama.context_length') || 4_096
    const blockCount = num(`${architecture}.block_count`)
    const embedding = num(`${architecture}.embedding_length`)
    // params ≈ blocks × (12·d²) for llama-like stack; refined by file size later
    const paramsB =
      blockCount > 0 && embedding > 0 ? (blockCount * 12 * embedding * embedding) / 1e9 : 0
    return {
      architecture,
      contextTokens,
      paramsB: Math.round(paramsB * 10) / 10,
      hasChatTemplate: str('tokenizer.chat_template').length > 0,
      fileType: fileTypeName(num('general.file_type')),
    }
  } finally {
    closeSync(fd)
  }
}

/** GGUF `general.file_type` enum → the quantization name people know. */
function fileTypeName(value: number): string {
  const names: Record<number, string> = {
    0: 'F32',
    1: 'F16',
    2: 'Q4_0',
    3: 'Q4_1',
    7: 'Q8_0',
    8: 'Q5_0',
    9: 'Q5_1',
    10: 'Q2_K',
    11: 'Q3_K_S',
    12: 'Q3_K_M',
    13: 'Q3_K_L',
    14: 'Q4_K_S',
    15: 'Q4_K_M',
    16: 'Q5_K_S',
    17: 'Q5_K_M',
    18: 'Q6_K',
  }
  return names[value] ?? 'unknown'
}
