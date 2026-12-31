/**
 * Local speech recognition through sherpa-onnx (the addon bundled with npm,
 * prebuilt per platform). The engine is loaded lazily and only when the user
 * picked "local model": a machine without the native binary must still run the
 * rest of the app, and the settings page must be able to say why local mode is
 * unavailable instead of crashing at startup.
 *
 * The recognizer is created from the files found in userData/voice-models/<id>
 * (see voice-model-setup.ts for the file-name rules) and kept warm between
 * takes; an idle timer drops it again so a 220 MB model is not pinned forever.
 */
import { createRequire } from 'node:module'
import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import {
  voiceModelSetupFor,
  type AiSettings,
  type VoiceModelMeta,
  type VoiceRecognizerSetup,
} from '@easyoffice/ai-provider'
import { activeVoiceCatalog } from './local-models/cloud-catalog'

// ponytail: dropping the cache frees nothing until the addon's own GC runs;
// call recognizer.free() here once the package exposes one.
const IDLE_UNLOAD_MS = 5 * 60_000
const TAIL_PADDING_SEC = 0.4

export interface OnlineStreamLike {
  acceptWaveform(input: { samples: Float32Array; sampleRate: number }): void
}
export interface OnlineRecognizerLike {
  createStream(): OnlineStreamLike
  isReady(stream: OnlineStreamLike): boolean
  decode(stream: OnlineStreamLike): void
  isEndpoint(stream: OnlineStreamLike): boolean
  reset(stream: OnlineStreamLike): void
  getResult(stream: OnlineStreamLike): { text?: string }
}
interface OfflineStreamLike {
  acceptWaveform(input: { samples: Float32Array; sampleRate: number }): void
}
interface OfflineRecognizerLike {
  createStream(): OfflineStreamLike
  decode(stream: OfflineStreamLike): void
  getResult(stream: OfflineStreamLike): { text?: string }
}
interface VadLike {
  acceptWaveform(samples: Float32Array): void
  isDetected(): boolean
}
interface SpeakerStreamLike {
  acceptWaveform(input: { samples: Float32Array; sampleRate: number }): void
}
interface SpeakerEmbeddingExtractorLike {
  createStream(): SpeakerStreamLike
  compute(stream: SpeakerStreamLike): Float32Array
}
interface SherpaAddon {
  OnlineRecognizer: new (config: unknown) => OnlineRecognizerLike
  OfflineRecognizer: new (config: unknown) => OfflineRecognizerLike
  Vad: new (config: unknown, bufferSeconds: number) => VadLike
  SpeakerEmbeddingExtractor: new (config: unknown) => SpeakerEmbeddingExtractorLike
}

export const VOICE_TAIL_PADDING_SEC = TAIL_PADDING_SEC

export class VoiceEngineError extends Error {
  constructor(
    readonly code: 'runtime-missing' | 'not-configured',
    message: string,
  ) {
    super(message)
  }
}

let addonCache: SherpaAddon | null | undefined
let loadedSetup: string | null = null

export function sherpaAddon(): SherpaAddon {
  if (addonCache !== undefined) {
    if (!addonCache) throw new VoiceEngineError('runtime-missing', 'sherpa-onnx is not installed')
    return addonCache
  }
  const require = createRequire(__filename)
  try {
    addonCache = require('sherpa-onnx-node') as SherpaAddon
  } catch {
    // a packaged app ships the addon outside the asar (Resources/voice-runtime)
    const resourcesPath = (process as { resourcesPath?: string }).resourcesPath
    try {
      addonCache = resourcesPath
        ? (require(
            join(resourcesPath, 'voice-runtime', 'node_modules', 'sherpa-onnx-node'),
          ) as SherpaAddon)
        : null
    } catch {
      addonCache = null
    }
  }
  if (!addonCache) throw new VoiceEngineError('runtime-missing', 'sherpa-onnx could not be loaded')
  return addonCache
}

function modelFiles(dir: string): string[] {
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => entry.name)
  } catch {
    return []
  }
}

interface LoadedEngine {
  online?: OnlineRecognizerLike
  offline?: OfflineRecognizerLike
  timer: NodeJS.Timeout
}

const engines = new Map<string, LoadedEngine>()

export function onlineConfig(setup: VoiceRecognizerSetup, threads: number): unknown {
  return {
    featConfig: { sampleRate: 16000, featureDim: 80 },
    modelConfig: {
      ...(setup.online?.paraformer ? { paraformer: setup.online.paraformer } : {}),
      ...(setup.online?.transducer ? { transducer: setup.online.transducer } : {}),
      tokens: setup.tokens,
      numThreads: threads,
      provider: 'cpu',
      debug: 0,
    },
    decodingMethod: 'greedy_search',
    maxActivePaths: 4,
    enableEndpoint: true,
    rule1MinTrailingSilence: 2.4,
    rule2MinTrailingSilence: 1.2,
    rule3MinUtteranceLength: 20,
  }
}

function offlineConfig(setup: VoiceRecognizerSetup, threads: number): unknown {
  return {
    featConfig: { sampleRate: 16000, featureDim: 80 },
    modelConfig: {
      ...(setup.offline?.paraformer ? { paraformer: setup.offline.paraformer } : {}),
      ...(setup.offline?.senseVoice
        ? {
            senseVoice: {
              ...setup.offline.senseVoice,
              language: 'auto',
              useInverseTextNormalization: 1,
            },
          }
        : {}),
      tokens: setup.tokens,
      numThreads: threads,
      provider: 'cpu',
      debug: 0,
    },
    decodingMethod: 'greedy_search',
  }
}

function engineFor(
  modelId: string,
  dir: string,
  setup: VoiceRecognizerSetup,
  threads: number,
): LoadedEngine {
  const key = `${modelId}|${dir}|${threads}|${setup.online ? 'o' : 'f'}`
  const existing = engines.get(key)
  if (existing) {
    clearTimeout(existing.timer)
    existing.timer = setTimeout(() => engines.delete(key), IDLE_UNLOAD_MS)
    existing.timer.unref?.()
    return existing
  }
  const addon = sherpaAddon()
  const engine: LoadedEngine = {
    ...(setup.online ? { online: new addon.OnlineRecognizer(onlineConfig(setup, threads)) } : {}),
    ...(setup.offline
      ? { offline: new addon.OfflineRecognizer(offlineConfig(setup, threads)) }
      : {}),
    timer: setTimeout(() => engines.delete(key), IDLE_UNLOAD_MS),
  }
  engine.timer.unref?.()
  engines.set(key, engine)
  return engine
}

function runOnline(
  recognizer: OnlineRecognizerLike,
  pcm: Float32Array,
  sampleRate: number,
): string {
  const stream = recognizer.createStream()
  stream.acceptWaveform({ samples: pcm, sampleRate })
  while (recognizer.isReady(stream)) recognizer.decode(stream)
  // streaming paraformer drops the final word without a short silent tail
  stream.acceptWaveform({
    samples: new Float32Array(Math.round(sampleRate * TAIL_PADDING_SEC)),
    sampleRate,
  })
  while (recognizer.isReady(stream)) recognizer.decode(stream)
  return recognizer.getResult(stream).text ?? ''
}

function runOffline(
  recognizer: OfflineRecognizerLike,
  pcm: Float32Array,
  sampleRate: number,
): string {
  const stream = recognizer.createStream()
  stream.acceptWaveform({ samples: pcm, sampleRate })
  recognizer.decode(stream)
  return recognizer.getResult(stream).text ?? ''
}

export interface LocalModelHandle {
  model: VoiceModelMeta
  dir: string
  setup: VoiceRecognizerSetup
  threads: number
}

/**
 * Resolves the selected local model and the files that make it runnable.
 * A user-installed model under modelsRoot wins; when absent, the read-only
 * bundled voice model root is the fallback (docs/bundled-models-design.md).
 */
export function resolveLocalModel(
  settings: AiSettings,
  modelsRoot: string,
  bundledRoot = '',
): LocalModelHandle {
  const voice = settings.voice
  if (!voice) throw new VoiceEngineError('not-configured', 'speech settings are missing')
  const model = activeVoiceCatalog().find((entry) => entry.id === voice.local.modelId) ?? null
  if (!model) throw new VoiceEngineError('not-configured', 'no local model selected')
  if (model.runtime !== 'builtin') {
    throw new VoiceEngineError('not-configured', 'this model needs the external FunASR service')
  }
  const candidates = [
    join(modelsRoot, model.id),
    ...(bundledRoot ? [join(bundledRoot, model.id)] : []),
  ]
  let sawDir = false
  for (const dir of candidates) {
    if (!existsSync(dir)) continue
    sawDir = true
    const setup = voiceModelSetupFor(model, dir, modelFiles(dir))
    if (setup) return { model, dir, setup, threads: voice.local.threads }
  }
  throw new VoiceEngineError(
    'not-configured',
    sawDir ? 'the model files are incomplete' : 'the model is not installed',
  )
}

/** Builds the recognizer ahead of the first take; false when it cannot. */
export function preloadLocalEngine(
  settings: AiSettings,
  modelsRoot: string,
  bundledRoot = '',
): boolean {
  try {
    const handle = resolveLocalModel(settings, modelsRoot, bundledRoot)
    engineFor(handle.model.id, handle.dir, handle.setup, handle.threads)
    return true
  } catch {
    return false
  }
}

/** True while a recognizer is resident (preloaded or used recently). */
export function isLocalEngineWarm(): boolean {
  return engines.size > 0
}

/** Runs one take through the locally installed model. Throws VoiceEngineError. */
export async function transcribeLocally(
  pcm: Float32Array,
  sampleRate: number,
  settings: AiSettings,
  modelsRoot: string,
  bundledRoot = '',
): Promise<{ text: string; via: string }> {
  if (pcm.length === 0) throw new VoiceEngineError('not-configured', 'no audio received')
  const { model, dir, setup, threads } = resolveLocalModel(settings, modelsRoot, bundledRoot)
  const started = Date.now()
  const engine = engineFor(model.id, dir, setup, threads)
  const text = engine.online
    ? runOnline(engine.online, pcm, sampleRate)
    : runOffline(engine.offline!, pcm, sampleRate)
  loadedSetup = model.id
  return { text, via: `local:${loadedSetup}:${Date.now() - started}ms` }
}
