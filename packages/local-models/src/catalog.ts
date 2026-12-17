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
  {
    id: 'phi-3.5-mini-instruct-q4km',
    kind: 'llm',
    label: 'Phi-3.5 mini Instruct (Q4_K_M)',
    paramsB: 3.8,
    quantization: 'Q4_K_M',
    weightGB: 2.4,
    contextTokens: 131_072,
    toolCalling: true,
    license: 'MIT',
    sources: {
      huggingface: {
        repo: 'bartowski/Phi-3.5-mini-instruct-GGUF',
        files: ['Phi-3.5-mini-instruct-Q4_K_M.gguf'],
      },
    },
  },
  {
    id: 'phi-4-mini-instruct-q4km',
    kind: 'llm',
    label: 'Phi-4 mini Instruct (Q4_K_M)',
    paramsB: 3.8,
    quantization: 'Q4_K_M',
    weightGB: 2.5,
    contextTokens: 131_072,
    toolCalling: true,
    license: 'MIT',
    sources: {
      huggingface: {
        repo: 'unsloth/Phi-4-mini-instruct-GGUF',
        files: ['Phi-4-mini-instruct-Q4_K_M.gguf'],
      },
    },
  },
  {
    id: 'gemma-4-e4b-it-q4km',
    kind: 'llm',
    label: 'Gemma 4 E4B IT (Q4_K_M)',
    paramsB: 4.5,
    quantization: 'Q4_K_M',
    weightGB: 5.3,
    contextTokens: 131_072,
    toolCalling: true,
    license: 'Apache-2.0',
    sources: {
      huggingface: {
        repo: 'bartowski/google_gemma-4-E4B-it-GGUF',
        files: ['google_gemma-4-E4B-it-Q4_K_M.gguf'],
      },
    },
  },
  {
    id: 'gemma-4-12b-it-q4km',
    kind: 'llm',
    label: 'Gemma 4 12B IT (Q4_K_M)',
    paramsB: 12,
    quantization: 'Q4_K_M',
    weightGB: 7.7,
    contextTokens: 131_072,
    toolCalling: true,
    license: 'Apache-2.0',
    sources: {
      huggingface: {
        repo: 'bartowski/gemma-4-12B-it-GGUF',
        files: ['gemma-4-12B-it-Q4_K_M.gguf'],
      },
    },
  },
  {
    id: 'deepseek-r1-distill-qwen-1.5b-q4km',
    kind: 'llm',
    label: 'DeepSeek-R1 Distill Qwen 1.5B (Q4_K_M)',
    paramsB: 1.5,
    quantization: 'Q4_K_M',
    weightGB: 1.1,
    contextTokens: 131_072,
    toolCalling: false,
    license: 'MIT',
    sources: {
      huggingface: {
        repo: 'unsloth/DeepSeek-R1-Distill-Qwen-1.5B-GGUF',
        files: ['DeepSeek-R1-Distill-Qwen-1.5B-Q4_K_M.gguf'],
      },
    },
  },
  {
    id: 'deepseek-r1-distill-qwen-7b-q4km',
    kind: 'llm',
    label: 'DeepSeek-R1 Distill Qwen 7B (Q4_K_M)',
    paramsB: 7,
    quantization: 'Q4_K_M',
    weightGB: 4.7,
    contextTokens: 131_072,
    toolCalling: false,
    license: 'MIT',
    sources: {
      huggingface: {
        repo: 'unsloth/DeepSeek-R1-Distill-Qwen-7B-GGUF',
        files: ['DeepSeek-R1-Distill-Qwen-7B-Q4_K_M.gguf'],
      },
    },
  },
]
