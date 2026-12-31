import { describe, expect, it } from 'vitest'
import {
  DEFAULT_VOICE_MODEL_ID,
  VOICE_MODEL_CATALOG,
  defaultAiVoiceSettings,
  findVoiceModel,
  normalizeAiVoiceSettings,
  voiceModelArchiveUrl,
  voiceModelDownloadBytes,
  voiceModelLooksInstalled,
  voiceModelSelectable,
} from '../src/voice-settings'
import { sanitizeAiSettings } from '../src/ai-settings-guard'
import { defaultAiSettings, resolveAiSettings } from '../src/providers'

describe('voice settings defaults', () => {
  it('starts enabled with the bundled local model and live-dictation inputs on', () => {
    const voice = defaultAiVoiceSettings()
    expect(voice.version).toBe(2)
    expect(voice.enabled).toBe(true)
    expect(voice.engine).toBe('local')
    expect(voice.cloud.provider).toBe('follow')
    expect(voice.input.mode).toBe('streaming')
    expect(voice.input.autoStart).toBe(true)
    expect(voice.input.continuous).toBe(true)
    expect(voice.input.idleSleepMin).toBe(3)
    expect(voice.input.autoCommit).toBe(true)
    expect(voice.local.modelId).toBe(DEFAULT_VOICE_MODEL_ID)
  })

  it('fills every field from nothing', () => {
    const voice = normalizeAiVoiceSettings(undefined)
    expect(voice).toEqual(defaultAiVoiceSettings())
  })

  it('is part of the resolved AI settings even for a pre-voice file', () => {
    const resolved = resolveAiSettings({ provider: 'openai', providers: {} }, defaultAiSettings())
    expect(resolved.voice?.engine).toBe('local')
    expect(resolved.voice?.enabled).toBe(true)
  })

  it('migrates old factory defaults once but keeps explicit v2 choices', () => {
    const legacy = normalizeAiVoiceSettings({
      enabled: false,
      engine: 'cloud',
      local: { modelId: '' },
      input: { mode: 'whole', autoStart: false, continuous: false, autoCommit: false },
    })
    expect(legacy).toMatchObject({
      version: 2,
      enabled: true,
      engine: 'local',
      local: { modelId: DEFAULT_VOICE_MODEL_ID },
      input: {
        mode: 'streaming',
        autoStart: true,
        continuous: true,
        autoCommit: true,
      },
    })
    const explicit = normalizeAiVoiceSettings({
      version: 2,
      enabled: false,
      engine: 'cloud',
      local: { modelId: '' },
      input: { mode: 'whole', autoStart: false, continuous: false, autoCommit: false },
    })
    expect(explicit).toMatchObject({
      enabled: false,
      engine: 'cloud',
      local: { modelId: '' },
      input: {
        mode: 'whole',
        autoStart: false,
        continuous: false,
        autoCommit: false,
      },
    })
  })
})

describe('voice settings normalization', () => {
  it('clamps numbers instead of trusting the file', () => {
    const voice = normalizeAiVoiceSettings({
      local: { threads: 999 },
      input: { endpointSilenceMs: 0, maxSentenceSec: 10_000 },
      cloud: { timeoutSec: -1 },
    })
    expect(voice.local.threads).toBe(8)
    expect(voice.input.endpointSilenceMs).toBe(500)
    expect(voice.input.maxSentenceSec).toBe(120)
    expect(voice.cloud.timeoutSec).toBe(5)
  })

  it('keeps only http(s) endpoints: the key is sent there', () => {
    expect(normalizeAiVoiceSettings({ cloud: { baseUrl: 'ftp://x/y' } }).cloud.baseUrl).toBe('')
    expect(
      normalizeAiVoiceSettings({ cloud: { baseUrl: 'javascript:alert(1)' } }).cloud.baseUrl,
    ).toBe('')
    expect(
      normalizeAiVoiceSettings({ cloud: { baseUrl: 'https://api.openai.com/v1' } }).cloud.baseUrl,
    ).toBe('https://api.openai.com/v1')
  })

  it('drops a model id that is not in the catalog', () => {
    expect(normalizeAiVoiceSettings({ local: { modelId: 'made-up' } }).local.modelId).toBe(
      DEFAULT_VOICE_MODEL_ID,
    )
    expect(
      normalizeAiVoiceSettings({ version: 2, local: { modelId: 'made-up' } }).local.modelId,
    ).toBe('')
    expect(
      normalizeAiVoiceSettings({ local: { modelId: DEFAULT_VOICE_MODEL_ID } }).local.modelId,
    ).toBe(DEFAULT_VOICE_MODEL_ID)
  })

  it('falls back to auto for an unusable language tag', () => {
    expect(normalizeAiVoiceSettings({ cloud: { language: 'not a tag' } }).cloud.language).toBe(
      'auto',
    )
    expect(normalizeAiVoiceSettings({ cloud: { language: 'zh' } }).cloud.language).toBe('zh')
  })

  it('rejects unknown enums', () => {
    const voice = normalizeAiVoiceSettings({ engine: 'quantum', input: { mode: 'telepathy' } })
    expect(voice.engine).toBe('local')
    expect(voice.input.mode).toBe('streaming')
  })

  it('migrates the retired sentence mode to live dictation', () => {
    expect(normalizeAiVoiceSettings({ input: { mode: 'sentence' } }).input.mode).toBe('streaming')
  })

  it('normalizes the auto-start / continuous / idle-sleep inputs', () => {
    const input = normalizeAiVoiceSettings({
      input: { autoStart: true, continuous: true, idleSleepMin: 99 },
    }).input
    expect(input.autoStart).toBe(true)
    expect(input.continuous).toBe(true)
    expect(input.idleSleepMin).toBe(60)
    expect(
      normalizeAiVoiceSettings({ input: { autoStart: 1, continuous: 'yes', idleSleepMin: -1 } })
        .input,
    ).toMatchObject({ autoStart: true, continuous: true, idleSleepMin: 0 })
  })

  it('normalizes the target-speaker gate switches', () => {
    expect(defaultAiVoiceSettings().input.speakerGate).toBe(false)
    expect(defaultAiVoiceSettings().input.speakerGateMode).toBe('strict')
    expect(defaultAiVoiceSettings().input.loopbackSuppression).toBe(false)
    const on = normalizeAiVoiceSettings({
      input: { speakerGate: true, speakerGateMode: 'loose', loopbackSuppression: true },
    })
    expect(on.input.speakerGate).toBe(true)
    expect(on.input.speakerGateMode).toBe('loose')
    expect(on.input.loopbackSuppression).toBe(true)
    const bad = normalizeAiVoiceSettings({
      input: { speakerGate: 'yes', speakerGateMode: 'unknown' },
    })
    expect(bad.input.speakerGate).toBe(false)
    expect(bad.input.speakerGateMode).toBe('strict')
  })

  it('keeps the auto-send switch a plain boolean and drops retired fields', () => {
    const on = normalizeAiVoiceSettings({ input: { autoCommit: true, commitAction: 'send' } })
    expect(on.input.autoCommit).toBe(true)
    expect('commitAction' in on.input).toBe(false)
  })
})

describe('voice settings sanitizer', () => {
  it('keeps a valid voice block through the renderer boundary', () => {
    const base = defaultAiSettings()
    const voice = { ...defaultAiVoiceSettings(), enabled: true }
    const sanitized = sanitizeAiSettings({ ...base, voice })
    expect(sanitized?.voice?.enabled).toBe(true)
  })

  it('normalizes a hand-crafted payload instead of widening a field', () => {
    const sanitized = sanitizeAiSettings({
      ...defaultAiSettings(),
      voice: { version: 2, enabled: true, engine: 'local', local: { threads: 1e9, modelId: 'x' } },
    })
    expect(sanitized?.voice?.local.threads).toBe(8)
    expect(sanitized?.voice?.local.modelId).toBe('')
  })
})

describe('voice model catalog', () => {
  it('has unique ids and a valid default', () => {
    const ids = VOICE_MODEL_CATALOG.map((model) => model.id)
    expect(new Set(ids).size).toBe(ids.length)
    expect(ids).toContain(DEFAULT_VOICE_MODEL_ID)
  })

  it('points every archive entry at a release asset', () => {
    for (const model of VOICE_MODEL_CATALOG.filter((m) => m.source.kind === 'archive')) {
      if (model.source.kind !== 'archive') continue
      expect(model.source.archive.endsWith('.tar.bz2')).toBe(true)
      expect(voiceModelArchiveUrl(model)).toBe(
        `https://github.com/k2-fsa/sherpa-onnx/releases/download/${model.source.release}/${model.source.archive}`,
      )
      expect(voiceModelDownloadBytes(model)).toBeGreaterThanOrEqual(0)
    }
  })

  it('marks only ASR weights as selectable', () => {
    expect(voiceModelSelectable(findVoiceModel('paraformer-stream-zh-en')!)).toBe(true)
    // every catalog entry is a runnable ASR model now
    for (const model of VOICE_MODEL_CATALOG) expect(voiceModelSelectable(model)).toBe(true)
  })

  it('decides installed-ness from the files that matter', () => {
    expect(
      voiceModelLooksInstalled('asr', ['encoder.int8.onnx', 'decoder.int8.onnx', 'tokens.txt']),
    ).toBe(true)
    // FunASR keeps its native layout instead of ONNX
    expect(voiceModelLooksInstalled('asr', ['model.pt', 'tokens.json'], 'funasr-service')).toBe(
      true,
    )
    expect(voiceModelLooksInstalled('asr', ['model.pt'], 'funasr-service')).toBe(false)
    expect(voiceModelLooksInstalled('asr', ['tokens.json'], 'funasr-service')).toBe(false)
    // no vocabulary: the recognizer cannot map ids to text
    expect(voiceModelLooksInstalled('asr', ['encoder.int8.onnx'])).toBe(false)
    // nested paths are flattened before the check
    expect(voiceModelLooksInstalled('asr', ['model/encoder.int8.onnx', 'model/tokens.txt'])).toBe(
      true,
    )
    // punctuation needs its weights only
    expect(voiceModelLooksInstalled('punctuation', ['model.int8.onnx'])).toBe(true)
    expect(voiceModelLooksInstalled('punctuation', ['tokens.txt'])).toBe(false)
  })
})
