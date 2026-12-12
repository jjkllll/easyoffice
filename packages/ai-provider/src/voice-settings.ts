/**
 * Speech-input settings: the two engines (cloud API / local models), the model
 * catalog the settings page manages, and the interaction parameters the AI
 * composer reads once the microphone is wired in.
 *
 * Stored as the `voice` block of userData/ai-settings.json, so it rides the
 * existing sanitize + resolve + broadcast path instead of opening a second
 * settings file. Nothing here touches the network; downloads and recognition
 * live in the shell main process.
 */

export const VOICE_ENGINES = ['cloud', 'local'] as const
export type AiVoiceEngine = (typeof VOICE_ENGINES)[number]

/** Response granularity: live partials, once per utterance, or after the whole take. */
export const VOICE_MODES = ['streaming', 'sentence', 'whole'] as const
export type AiVoiceMode = (typeof VOICE_MODES)[number]

/** Where a finished transcript goes: the composer draft, or straight to the model. */
/** Local runtime: the runtime shipped with the app, or a FunASR service the user runs. */
export const VOICE_RUNTIMES = ['builtin', 'funasr-service'] as const
export type AiVoiceRuntime = (typeof VOICE_RUNTIMES)[number]

/**
 * Where weights come from. 'auto' probes both routes and prefers the faster
 * one (a domestic network usually only reaches the mirror at a usable speed);
 * 'cn' forces the domestic GitHub proxy, 'github' forces the official host.
 */
export const VOICE_DOWNLOAD_SOURCES = ['auto', 'github', 'cn'] as const
export type VoiceDownloadSource = (typeof VOICE_DOWNLOAD_SOURCES)[number]

export interface AiVoiceCloudSettings {
  /** follow = reuse the AI Model page provider/key; custom = the fields below */
  provider: 'follow' | 'custom'
  baseUrl: string
  apiKey: string
  model: string
  /** 'auto' or a BCP-47-ish language tag the vendor accepts */
  language: string
  /** context / glossary hint sent with the audio (vendor support varies) */
  prompt: string
  timeoutSec: number
}

export interface AiVoiceLocalSettings {
  runtime: AiVoiceRuntime
  /** FunASR service root when runtime is 'funasr-service' */
  serviceUrl: string
  /** id from VOICE_MODEL_CATALOG; '' until the user downloads one */
  modelId: string
  threads: number
  /** route used for the GitHub-hosted archives */
  downloadSource: VoiceDownloadSource
  /** build the recognizer in the background at startup so the first take is fast */
  preloadModel: boolean
}

export interface AiVoiceInputSettings {
  mode: AiVoiceMode
  /** commit each finished utterance as it ends (off = the whole take lands at once) */
  autoCommit: boolean
  /** trailing silence that closes an utterance */
  endpointSilenceMs: number
  maxSentenceSec: number
  punctuate: boolean
}

export interface AiVoiceSettings {
  enabled: boolean
  engine: AiVoiceEngine
  cloud: AiVoiceCloudSettings
  local: AiVoiceLocalSettings
  input: AiVoiceInputSettings
}

// ── Local model catalog ─────────────────────────────────────────────
// Every archive is a published sherpa-onnx release asset (tar.bz2). The
// settings page downloads one, extracts it, and drops the fp32 copies so a
// 1 GB archive leaves the int8 runtime files behind.

export type VoiceModelRole = 'asr' | 'punctuation'
export type VoiceModelRelease = 'asr-models' | 'punctuation-models'

/** Which engine can execute the weights: the bundled sherpa-onnx build, or a FunASR service. */
export type VoiceModelRuntime = 'builtin' | 'funasr-service'

/**
 * Where the weights come from. sherpa-onnx publishes one tar.bz2 per model on
 * GitHub; FunASR publishes its native models file by file on ModelScope. The
 * ModelScope route is also the mirror for networks that cannot reach GitHub's
 * release-asset host.
 */
export type VoiceModelSource =
  | { kind: 'archive'; release: VoiceModelRelease; archive: string }
  | {
      kind: 'modelscope'
      repo: string
      files: { path: string; sizeBytes?: number }[]
    }

/** Which recognizer configuration the weights need (see voice-model-setup.ts). */
export type VoiceModelFamily =
  | 'streaming-paraformer'
  | 'streaming-transducer'
  | 'offline-paraformer'
  | 'offline-sense-voice'
  | 'punctuation'
  | 'funasr'

export interface VoiceModelMeta {
  id: string
  /** English name; the pane localizes the role/status text around it */
  label: string
  languages: string[]
  /** true = the model emits partial text while the user is still speaking */
  streaming: boolean
  role: VoiceModelRole
  runtime: VoiceModelRuntime
  family: VoiceModelFamily
  source: VoiceModelSource
  /** checked download size, or null until it is measured */
  archiveBytes: number | null
}

const GITHUB_RELEASE_BASE = 'https://github.com/k2-fsa/sherpa-onnx/releases/download'

export const VOICE_MODEL_CATALOG: readonly VoiceModelMeta[] = [
  {
    id: 'paraformer-stream-zh-en',
    label: 'Paraformer streaming zh+en',
    languages: ['zh', 'en'],
    streaming: true,
    role: 'asr',
    family: 'streaming-paraformer',
    runtime: 'builtin',
    source: {
      kind: 'archive',
      release: 'asr-models',
      archive: 'sherpa-onnx-streaming-paraformer-bilingual-zh-en.tar.bz2',
    },
    archiveBytes: 998_800_000,
  },
  {
    // FunASR's own streaming model. Same Paraformer family as the sherpa-onnx
    // export above, but the native weights need the external FunASR service.
    id: 'paraformer-zh-streaming',
    label: 'Paraformer-zh-streaming (FunASR)',
    languages: ['zh'],
    streaming: true,
    role: 'asr',
    family: 'funasr',
    runtime: 'funasr-service',
    source: {
      kind: 'modelscope',
      repo: 'iic/speech_paraformer-large_asr_nat-zh-cn-16k-common-vocab8404-online',
      files: [
        { path: 'config.yaml', sizeBytes: 2_048 },
        { path: 'configuration.json', sizeBytes: 1_024 },
        { path: 'am.mvn', sizeBytes: 16_384 },
        { path: 'tokens.json', sizeBytes: 98_304 },
        { path: 'seg_dict', sizeBytes: 8_283_000 },
        { path: 'model.pt', sizeBytes: 880_800_000 },
      ],
    },
    archiveBytes: 889_200_000,
  },
  {
    id: 'paraformer-stream-zh-yue-en',
    label: 'Paraformer streaming zh+yue+en',
    languages: ['zh', 'yue', 'en'],
    streaming: true,
    role: 'asr',
    family: 'streaming-paraformer',
    runtime: 'builtin',
    source: {
      kind: 'archive',
      release: 'asr-models',
      archive: 'sherpa-onnx-streaming-paraformer-trilingual-zh-cantonese-en.tar.bz2',
    },
    archiveBytes: 999_100_000,
  },
  {
    id: 'zipformer-stream-zh-14m',
    label: 'Zipformer streaming zh 14M',
    languages: ['zh'],
    streaming: true,
    role: 'asr',
    family: 'streaming-transducer',
    runtime: 'builtin',
    source: {
      kind: 'archive',
      release: 'asr-models',
      archive: 'sherpa-onnx-streaming-zipformer-zh-14M-2023-02-23.tar.bz2',
    },
    archiveBytes: null,
  },
  {
    id: 'paraformer-zh-offline',
    label: 'Paraformer offline zh+en',
    languages: ['zh', 'en'],
    streaming: false,
    role: 'asr',
    family: 'offline-paraformer',
    runtime: 'builtin',
    source: {
      kind: 'archive',
      release: 'asr-models',
      archive: 'sherpa-onnx-paraformer-zh-2024-03-09.tar.bz2',
    },
    archiveBytes: null,
  },
  {
    id: 'punct-ct-zh-en',
    label: 'CT-Transformer punctuation zh+en',
    languages: ['zh', 'en'],
    streaming: false,
    role: 'punctuation',
    family: 'punctuation',
    runtime: 'builtin',
    source: {
      kind: 'archive',
      release: 'punctuation-models',
      archive: 'sherpa-onnx-punct-ct-transformer-zh-en-vocab272727-2024-04-12-int8.tar.bz2',
    },
    archiveBytes: null,
  },
]

export const DEFAULT_VOICE_MODEL_ID = 'paraformer-stream-zh-en'

/** Suggested cloud model ids; the field stays free text (vendor catalogs move). */
export const VOICE_CLOUD_MODELS: readonly string[] = [
  'whisper-1',
  'gpt-4o-mini-transcribe',
  'gpt-4o-transcribe',
]

export function findVoiceModel(id: string | null | undefined): VoiceModelMeta | null {
  if (!id) return null
  return VOICE_MODEL_CATALOG.find((model) => model.id === id) ?? null
}

export function voiceModelArchiveUrl(model: VoiceModelMeta): string {
  return model.source.kind === 'archive'
    ? `${GITHUB_RELEASE_BASE}/${model.source.release}/${model.source.archive}`
    : ''
}

const MODELSCOPE_FILE_BASE = 'https://modelscope.cn/api/v1/models'

/** One raw file of a ModelScope model repo (works for LFS blobs too). */
export function voiceModelFileUrl(repo: string, path: string): string {
  return `${MODELSCOPE_FILE_BASE}/${repo}/repo?Revision=master&FilePath=${encodeURIComponent(path)}`
}

/** The model's runtime label shown in the list. */
export function voiceModelRuntimeLabel(runtime: VoiceModelRuntime): string {
  return runtime === 'builtin' ? 'sherpa-onnx' : 'FunASR'
}

/** Total bytes the download will pull, 0 when unknown. */
export function voiceModelDownloadBytes(model: VoiceModelMeta): number {
  if (model.archiveBytes) return model.archiveBytes
  if (model.source.kind === 'modelscope') {
    return model.source.files.reduce((sum, file) => sum + (file.sizeBytes ?? 0), 0)
  }
  return 0
}

// ── Defaults, normalization, limits ─────────────────────────────────

export const VOICE_THREADS_MIN = 1
export const VOICE_THREADS_MAX = 8
export const VOICE_ENDPOINT_SILENCE_MIN_MS = 500
export const VOICE_ENDPOINT_SILENCE_MAX_MS = 4000
export const VOICE_MAX_SENTENCE_MIN_SEC = 5
export const VOICE_MAX_SENTENCE_MAX_SEC = 120
export const VOICE_TIMEOUT_MIN_SEC = 5
export const VOICE_TIMEOUT_MAX_SEC = 300
const MAX_SHORT = 200
const MAX_URL = 2048
const MAX_KEY = 512
const MAX_PROMPT = 2000

export function defaultAiVoiceSettings(): AiVoiceSettings {
  return {
    enabled: false,
    engine: 'cloud',
    cloud: {
      provider: 'follow',
      baseUrl: '',
      apiKey: '',
      model: 'whisper-1',
      language: 'auto',
      prompt: '',
      timeoutSec: 30,
    },
    local: {
      runtime: 'builtin',
      serviceUrl: '',
      modelId: '',
      threads: 2,
      downloadSource: 'auto',
      preloadModel: false,
    },
    input: {
      mode: 'sentence',
      // off = the transcript lands in the composer and the user sends it
      autoCommit: false,
      endpointSilenceMs: 1200,
      maxSentenceSec: 20,
      punctuate: true,
    },
  }
}

function asRecord(raw: unknown): Record<string, unknown> {
  return raw !== null && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : {}
}

function pickEnum<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value)
    ? (value as T)
    : fallback
}

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  const n = typeof value === 'string' ? Number(value) : value
  if (typeof n !== 'number' || !Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, Math.round(n)))
}

function shortText(value: unknown, max: number): string {
  return typeof value === 'string' ? value.slice(0, max) : ''
}

/** http(s) only: the base URL is where an API key gets sent. */
function httpUrl(value: unknown): string {
  const text = shortText(value, MAX_URL).trim()
  if (!text) return ''
  try {
    const url = new URL(text)
    return url.protocol === 'http:' || url.protocol === 'https:' ? text : ''
  } catch {
    return ''
  }
}

/** Language tags the vendor APIs accept; anything else falls back to auto. */
function languageTag(value: unknown): string {
  if (value === 'auto') return 'auto'
  return typeof value === 'string' && /^[a-z]{2,3}(-[A-Za-z]{2,4})?$/.test(value) ? value : 'auto'
}

/** Fills in defaults for a missing, partial or malformed `voice` block. */
export function normalizeAiVoiceSettings(raw: unknown): AiVoiceSettings {
  const base = defaultAiVoiceSettings()
  const source = asRecord(raw)
  const cloud = asRecord(source.cloud)
  const local = asRecord(source.local)
  const input = asRecord(source.input)
  const modelId = shortText(local.modelId, MAX_SHORT)
  return {
    enabled: typeof source.enabled === 'boolean' ? source.enabled : base.enabled,
    engine: pickEnum(source.engine, VOICE_ENGINES, base.engine),
    cloud: {
      provider: pickEnum(cloud.provider, ['follow', 'custom'] as const, base.cloud.provider),
      baseUrl: httpUrl(cloud.baseUrl),
      apiKey: shortText(cloud.apiKey, MAX_KEY),
      model: shortText(cloud.model, MAX_SHORT).trim() || base.cloud.model,
      language: languageTag(cloud.language),
      prompt: shortText(cloud.prompt, MAX_PROMPT),
      timeoutSec: clampInt(
        cloud.timeoutSec,
        VOICE_TIMEOUT_MIN_SEC,
        VOICE_TIMEOUT_MAX_SEC,
        base.cloud.timeoutSec,
      ),
    },
    local: {
      runtime: pickEnum(local.runtime, VOICE_RUNTIMES, base.local.runtime),
      serviceUrl: httpUrl(local.serviceUrl),
      // a hand-edited id that is not in the catalog is dropped, not kept
      modelId: findVoiceModel(modelId) ? modelId : '',
      threads: clampInt(local.threads, VOICE_THREADS_MIN, VOICE_THREADS_MAX, base.local.threads),
      downloadSource: pickEnum(
        local.downloadSource,
        VOICE_DOWNLOAD_SOURCES,
        base.local.downloadSource,
      ),
      preloadModel:
        typeof local.preloadModel === 'boolean' ? local.preloadModel : base.local.preloadModel,
    },
    input: {
      mode: pickEnum(input.mode, VOICE_MODES, base.input.mode),
      autoCommit: typeof input.autoCommit === 'boolean' ? input.autoCommit : base.input.autoCommit,
      endpointSilenceMs: clampInt(
        input.endpointSilenceMs,
        VOICE_ENDPOINT_SILENCE_MIN_MS,
        VOICE_ENDPOINT_SILENCE_MAX_MS,
        base.input.endpointSilenceMs,
      ),
      maxSentenceSec: clampInt(
        input.maxSentenceSec,
        VOICE_MAX_SENTENCE_MIN_SEC,
        VOICE_MAX_SENTENCE_MAX_SEC,
        base.input.maxSentenceSec,
      ),
      punctuate: typeof input.punctuate === 'boolean' ? input.punctuate : base.input.punctuate,
    },
  }
}

// ── Installed-model check (pure: shared by the settings page and main) ──

/** Relative file names inside one model folder; nested paths are flattened to basenames. */
export function voiceModelFileNames(files: readonly string[]): string[] {
  return files.map((path) => path.split(/[\\/]/).pop() ?? '')
}

/**
 * An ASR folder is usable when it carries the vocabulary and at least one ONNX
 * model; a punctuation folder only needs its ONNX weights. FunASR models keep
 * their native layout (model.pt + tokens.json). Keeping this pure lets the pane
 * explain "broken" without a main-process round trip per row.
 */
export function voiceModelLooksInstalled(
  role: VoiceModelRole,
  files: readonly string[],
  runtime: VoiceModelRuntime = 'builtin',
): boolean {
  const names = voiceModelFileNames(files)
  if (runtime === 'funasr-service') {
    // FunASR ships torch weights plus the token table its decoder indexes
    return names.includes('model.pt') && names.includes('tokens.json')
  }
  const hasOnnx = names.some((name) => name.endsWith('.onnx'))
  if (!hasOnnx) return false
  if (role === 'punctuation') return true
  return names.some((name) => name === 'tokens.txt')
}

/** Only one engine's worth of model can be "current"; a punctuation model never is. */
export function voiceModelSelectable(model: VoiceModelMeta): boolean {
  return model.role === 'asr'
}
