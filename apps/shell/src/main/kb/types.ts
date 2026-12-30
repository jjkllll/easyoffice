import type { ModelSpec } from '@easyoffice/local-models'

/** Shared contract for the knowledge-base subsystem (sources, embeddings, merge policy). */

export interface KbSource {
  id: string
  kind: 'folder' | 'file'
  /** absolute path, resolved by the settings layer */
  path: string
  excludedFolders?: string[]
  addedAt: number
}

export type EmbeddingProviderKind = 'local-llama' | 'openai-compatible'

/** Reproducibility key of one embedding setup; stored beside vectors in meta. */
export interface EmbeddingProfile {
  provider: EmbeddingProviderKind
  modelId: string
  revision: string
  dims: number
  maxTokens: number
  queryPrefix?: string
  docPrefix?: string
}

export interface EmbeddingProvider {
  readonly profile: EmbeddingProfile
  /** returns one L2-normalised vector per input, in input order */
  embed(texts: readonly string[], kind: 'query' | 'doc', signal?: AbortSignal): Promise<Float32Array[]>
}

/** Near-duplicate auto-merge policy (calibrated in M0; see docs/kb-m0-embedding-benchmark.md). */
export interface KbMergeSettings {
  enabled: boolean
  docSimThreshold: number
  coverageThreshold: number
  chunkSimThreshold: number
  lexThreshold: number
}

export const DEFAULT_KB_MERGE_SETTINGS: KbMergeSettings = {
  enabled: true,
  docSimThreshold: 0.9,
  coverageThreshold: 0.8,
  chunkSimThreshold: 0.9,
  lexThreshold: 0.45,
}

export const KB_SCHEMA_VERSION = 1
export const KB_CHUNKER_VERSION = 1
/** Mirrors file-index's tokenizer shape version; bumping it rebuilds the KB index. */
export const KB_TOKENIZER_VERSION = 2
export const KB_MAX_BODY_CHARS = 1_000_000
export const KB_MAX_EXTRACT_BYTES = 64 * 1024 * 1024
export const KB_READ_CHUNK_CHARS = 24_000
/** M0-calibrated default for qwen3-embedding-0.6b-q8: 0.28 sits between negatives (<=0.16) and positives (>=0.38). */
export const KB_DEFAULT_MIN_SCORE = 0.28

export function embeddingProfileFromSpec(spec: ModelSpec): EmbeddingProfile {
  if (!spec.embedding) throw new Error(`model ${spec.id} has no embedding metadata`)
  const revision = Object.values(spec.digests ?? {})[0] ?? spec.quantization
  return {
    provider: 'local-llama',
    modelId: spec.id,
    revision,
    dims: spec.embedding.dims,
    maxTokens: spec.contextTokens,
    ...(spec.embedding.queryPrefix ? { queryPrefix: spec.embedding.queryPrefix } : {}),
    ...(spec.embedding.docPrefix ? { docPrefix: spec.embedding.docPrefix } : {}),
  }
}

export function profileMatches(a: EmbeddingProfile | null, b: EmbeddingProfile | null): boolean {
  if (!a || !b) return false
  return (
    a.provider === b.provider &&
    a.modelId === b.modelId &&
    a.revision === b.revision &&
    a.dims === b.dims &&
    (a.queryPrefix ?? '') === (b.queryPrefix ?? '') &&
    (a.docPrefix ?? '') === (b.docPrefix ?? '')
  )
}