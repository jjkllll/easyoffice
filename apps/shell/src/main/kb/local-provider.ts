import { cpus } from 'node:os'
import { activeEmbeddingCatalog } from '../local-models/cloud-catalog'
import { embedTexts, runningInfo, startRuntime, stopRole } from '../local-models/runtime'
import { LocalLlamaEmbeddingProvider } from './embedding'
import { embeddingProfileFromSpec } from './types'

/**
 * Build the in-app llama.cpp embedding provider from the built-in catalogue.
 * Starts the dedicated embedding slot lazily on the first request. The slot is
 * loopback-only and separate from chat/decision; it stays loaded once started
 * (the local-models memory guard may evict an auto-started slot when needed).
 */
export function createLocalLlamaEmbeddingProvider(
  modelId?: string,
): LocalLlamaEmbeddingProvider {
  const specs = activeEmbeddingCatalog()
  const spec = modelId ? specs.find((entry) => entry.id === modelId) : specs[0]
  if (!spec || !spec.embedding) {
    throw new Error(`embedding model ${modelId ?? '(default)'} is not in the catalogue`)
  }
  const profile = embeddingProfileFromSpec(spec)
  const context = Math.min(spec.contextTokens, 4096)
  const threads = Math.max(1, Math.min(8, cpus().length))
  return new LocalLlamaEmbeddingProvider({
    profile,
    ensureRuntime: async () => {
      const running = runningInfo('embedding')
      if (running?.modelId === spec.id) return
      if (running) stopRole('embedding')
      await startRuntime({
        modelId: spec.id,
        context,
        threads,
        gpuLayers: 0,
        role: 'embedding',
      })
    },
    embedRaw: async (texts, signal) => {
      void signal
      return (await embedTexts(texts)).vectors
    },
  })
}