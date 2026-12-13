import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  defaultAiSettings,
  pruneVoiceModelTree,
  voiceModelRecognizerSetup,
  type VoiceModelFamily,
} from '@easyoffice/ai-provider'
import { isLocalEngineWarm, preloadLocalEngine, transcribeLocally } from '../src/main/voice-engine'
import { LocalStreamingSession } from '../src/main/streaming-session'
import { extractTarBz2 } from '../src/main/archive-extract'

/**
 * End-to-end check of the local engine with real weights.
 *
 *   EASYOFFICE_VOICE_TEST_ARCHIVE=<downloaded .tar.bz2>   (extracts + prunes itself)
 * or
 *   EASYOFFICE_VOICE_TEST_MODEL=<extracted dir> EASYOFFICE_VOICE_TEST_WAV=<16 kHz mono wav>
 *
 * The model folder is named after its catalog id because the engine resolves by
 * id; the wav comes from the archive's test_wavs (copied out before pruning).
 */
const archive = process.env.EASYOFFICE_VOICE_TEST_ARCHIVE ?? ''
const modelDirEnv = process.env.EASYOFFICE_VOICE_TEST_MODEL ?? ''
const wavEnv = process.env.EASYOFFICE_VOICE_TEST_WAV ?? ''
const scratch = mkdtempSync(join(tmpdir(), 'easyoffice-voice-real-'))
let prepared: { modelsRoot: string; modelDir: string; wav: string } | null = null

afterAll(() => {
  rmSync(scratch, { recursive: true, force: true })
})

function readWav(path: string): { pcm: Float32Array; sampleRate: number } {
  const buffer = readFileSync(path)
  const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength)
  let offset = 12
  let sampleRate = 16_000
  let bits = 16
  let channels = 1
  let data: { start: number; length: number } | null = null
  while (offset + 8 <= buffer.length) {
    const id = buffer.toString('ascii', offset, offset + 4)
    const size = view.getUint32(offset + 4, true)
    if (id === 'fmt ') {
      channels = view.getUint16(offset + 10, true)
      sampleRate = view.getUint32(offset + 12, true)
      bits = view.getUint16(offset + 22, true)
    } else if (id === 'data') {
      data = { start: offset + 8, length: size }
      break
    }
    offset += 8 + size + (size % 2)
  }
  if (!data || bits !== 16 || channels !== 1) throw new Error('expected 16-bit mono wav')
  const samples = new Float32Array(data.length / 2)
  for (let i = 0; i < samples.length; i++) {
    samples[i] = view.getInt16(data.start + i * 2, true) / 0x8000
  }
  return { pcm: samples, sampleRate }
}

async function prepare(): Promise<{ modelsRoot: string; modelDir: string; wav: string }> {
  if (!archive) return { modelsRoot: dirname(modelDirEnv), modelDir: modelDirEnv, wav: wavEnv }
  const modelsRoot = scratch
  const modelDir = join(modelsRoot, 'zipformer-stream-zh-14m')
  mkdirSync(modelDir, { recursive: true })
  await extractTarBz2(archive, modelDir)
  // the published archive nests one folder
  const entries = readdirSync(modelDir, { withFileTypes: true })
  if (entries.length === 1 && entries[0]?.isDirectory()) {
    const inner = join(modelDir, entries[0].name)
    for (const name of readdirSync(inner)) renameSync(join(inner, name), join(modelDir, name))
    rmSync(inner, { recursive: true, force: true })
  }
  const wavName = readdirSync(join(modelDir, 'test_wavs')).find((name) => name.endsWith('.wav'))
  if (!wavName) throw new Error('archive has no test wav')
  const wav = join(scratch, 'sample.wav')
  copyFileSync(join(modelDir, 'test_wavs', wavName), wav)
  pruneVoiceModelTree(modelDir)
  return { modelsRoot, modelDir, wav }
}

const ready = Boolean(
  archive ? existsSync(archive) : modelDirEnv && wavEnv && existsSync(modelDirEnv),
)

describe.skipIf(!ready)('local recognition with real weights', () => {
  beforeAll(async () => {
    prepared = await prepare()
  }, 240_000)

  function settingsForLocal(): ReturnType<typeof defaultAiSettings> {
    const settings = defaultAiSettings()
    settings.voice = {
      ...settings.voice!,
      engine: 'local',
      local: { ...settings.voice!.local, modelId: 'zipformer-stream-zh-14m', threads: 2 },
    }
    return settings
  }

  it('preloads the recognizer so the first take is warm', async () => {
    const { modelsRoot } = prepared!
    expect(preloadLocalEngine(settingsForLocal(), modelsRoot)).toBe(true)
    expect(isLocalEngineWarm()).toBe(true)
  })

  it('streams partial text and a finished sentence', async () => {
    const { modelsRoot, wav } = prepared!
    const { pcm, sampleRate } = readWav(wav)
    const session = LocalStreamingSession.start(settingsForLocal(), modelsRoot)
    const chunk = Math.round(sampleRate * 0.5)
    const partials: string[] = []
    const endpoints: string[] = []
    try {
      for (let offset = 0; offset < pcm.length; offset += chunk) {
        const update = session.push(
          pcm.subarray(offset, Math.min(offset + chunk, pcm.length)),
          sampleRate,
        )
        if (update.text) partials.push(update.text)
        if (update.endpoint) endpoints.push(update.endpoint)
      }
      const tail = session.finish(sampleRate)
      const combined = [...endpoints, tail].filter(Boolean).join('')
      console.log(
        'STREAM partials=' +
          partials.length +
          ' endpoints=' +
          endpoints.length +
          ' text=' +
          combined,
      )
      expect(partials.length).toBeGreaterThan(0)
      expect(combined).toMatch(/[\u4e00-\u9fff]/)
    } finally {
      session.dispose()
    }
  })

  it('transcribes a real recording through the shipped engine config', async () => {
    const { modelsRoot, modelDir, wav } = prepared!
    const files = readdirSync(modelDir)
    const family: VoiceModelFamily = files.some((name) => /joiner.*\.onnx$/i.test(name))
      ? 'streaming-transducer'
      : 'streaming-paraformer'
    expect(voiceModelRecognizerSetup(family, modelDir, files)).not.toBeNull()

    const { pcm, sampleRate } = readWav(wav)
    const settings = defaultAiSettings()
    settings.voice = {
      ...settings.voice!,
      engine: 'local',
      local: { ...settings.voice!.local, modelId: 'zipformer-stream-zh-14m', threads: 2 },
    }
    const started = Date.now()
    const { text } = await transcribeLocally(pcm, sampleRate, settings, modelsRoot)
    console.log('RECOGNISED in ' + (Date.now() - started) + ' ms:', text)
    expect(text.trim().length).toBeGreaterThan(0)
    expect(text).toMatch(/[\u4e00-\u9fff]/)
  }, 120_000)
})
