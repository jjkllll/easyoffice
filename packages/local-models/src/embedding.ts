import type { ModelSpec } from './types'

/**
 * Embedding catalogue (knowledge-base vectors). Same GGUF download/verify path as
 * chat models, but a dedicated slot: these weights are not offered as chat
 * choices. Qwen3-Embedding 0.6B is multilingual (100+ languages), 1024 dims at
 * full width and 32k context; Q8_0 is ~609 MB so it runs on CPU-only machines.
 * The digest comes from the publisher's repository file listing (ModelScope
 * LFS SHA-256), and installModel() refuses to finish without a match.
 */
export const EMBEDDING_CATALOG: readonly ModelSpec[] = [
  {
    id: 'qwen3-embedding-0.6b-q8',
    kind: 'llm',
    role: 'embedding',
    api: 'embeddings',
    label: 'Qwen3 Embedding 0.6B (Q8_0)',
    paramsB: 0.6,
    quantization: 'Q8_0',
    weightGB: 0.6,
    contextTokens: 32_768,
    toolCalling: false,
    license: 'Apache-2.0',
    note: 'Multilingual text embeddings for the knowledge base: 1024 dims, 32k context, CPU-friendly (~609 MB).',
    sources: {
      huggingface: {
        repo: 'Qwen/Qwen3-Embedding-0.6B-GGUF',
        files: ['Qwen3-Embedding-0.6B-Q8_0.gguf'],
      },
      modelscope: {
        repo: 'Qwen/Qwen3-Embedding-0.6B-GGUF',
        files: ['Qwen3-Embedding-0.6B-Q8_0.gguf'],
      },
    },
    digests: {
      'Qwen3-Embedding-0.6B-Q8_0.gguf':
        '06507c7b42688469c4e7298b0a1e16deff06caf291cf0a5b278c308249c3e439',
    },
    embedding: {
      dims: 1024,
      pooling: 'last',
      // Qwen3-Embedding is instruction-aware; the model card recommends an
      // English retrieval instruction on the query side (documents stay bare).
      queryPrefix:
        'Instruct: Given a query, retrieve relevant passages that answer the query\nQuery: ',
    },
  },
]