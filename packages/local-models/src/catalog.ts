import type { ModelSpec } from './types'

/**
 * First-wave catalogue. Sizes are Q4_K_M weights; the ids are also the folder
 * names under `models/llm/`. Repository names and file names are resolved at
 * download time from the source (ModelScope / HuggingFace) — never hardcoded
 * URLs here.
 */
export const LLM_CATALOG: readonly ModelSpec[] = [
  {
    id: 'qwen3-4b-q4km',
    kind: 'llm',
    label: 'Qwen3 4B (Q4_K_M)',
    paramsB: 4,
    quantization: 'Q4_K_M',
    weightGB: 2.5,
    contextTokens: 32_768,
    toolCalling: true,
    license: 'Apache-2.0',
    sources: {
      huggingface: { repo: 'Qwen/Qwen3-4B-GGUF', files: ['Qwen3-4B-Q4_K_M.gguf'] },
      modelscope: { repo: 'Qwen/Qwen3-4B-GGUF', files: ['Qwen3-4B-Q4_K_M.gguf'] },
    },
  },
  {
    id: 'qwen3-8b-q4km',
    kind: 'llm',
    label: 'Qwen3 8B (Q4_K_M)',
    paramsB: 8,
    quantization: 'Q4_K_M',
    weightGB: 4.7,
    contextTokens: 32_768,
    toolCalling: true,
    license: 'Apache-2.0',
    sources: {
      huggingface: { repo: 'Qwen/Qwen3-8B-GGUF', files: ['Qwen3-8B-Q4_K_M.gguf'] },
      modelscope: { repo: 'Qwen/Qwen3-8B-GGUF', files: ['Qwen3-8B-Q4_K_M.gguf'] },
    },
  },
  {
    id: 'qwen3-14b-q4km',
    kind: 'llm',
    label: 'Qwen3 14B (Q4_K_M)',
    paramsB: 14,
    quantization: 'Q4_K_M',
    weightGB: 8.5,
    contextTokens: 32_768,
    toolCalling: true,
    license: 'Apache-2.0',
    sources: {
      huggingface: { repo: 'Qwen/Qwen3-14B-GGUF', files: ['Qwen3-14B-Q4_K_M.gguf'] },
      modelscope: { repo: 'Qwen/Qwen3-14B-GGUF', files: ['Qwen3-14B-Q4_K_M.gguf'] },
    },
  },
  {
    id: 'qwen3-30b-a3b-q4km',
    kind: 'llm',
    label: 'Qwen3 30B-A3B (Q4_K_M)',
    paramsB: 30,
    quantization: 'Q4_K_M',
    weightGB: 18,
    contextTokens: 32_768,
    toolCalling: true,
    license: 'Apache-2.0',
    sources: {
      huggingface: { repo: 'Qwen/Qwen3-30B-A3B-GGUF', files: ['Qwen3-30B-A3B-Q4_K_M.gguf'] },
      modelscope: { repo: 'Qwen/Qwen3-30B-A3B-GGUF', files: ['Qwen3-30B-A3B-Q4_K_M.gguf'] },
    },
  },
]
