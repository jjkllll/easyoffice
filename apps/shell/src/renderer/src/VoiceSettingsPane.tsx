import { useEffect, useRef, useState } from 'react'
import { Dropdown } from '@easyoffice/ui'
import {
  VOICE_CLOUD_MODELS,
  findVoiceModel,
  normalizeAiVoiceSettings,
  type AiSettings,
  type AiVoiceEngine,
  type AiVoiceMode,
  type AiVoiceRuntime,
  type VoiceDownloadSource as AiVoiceDownloadSource,
  type AiVoiceSettings,
} from '@easyoffice/ai-provider/browser'
import type { VoiceTranscribeResult } from '@easyoffice/ai-provider/browser'
import { hasSpeechEnergy } from '@easyoffice/ai-provider/browser'
import type { VoiceCatalogSnapshot } from '../../shared/home-api'
import { useVoiceRecorder } from '@easyoffice/ui'
import { useI18n } from './locale'
import { voiceLabels } from './voice-labels'

/**
 * Settings › Voice input: engine choice (cloud transcription API or the local
 * models managed under Settings › Local models), the cloud endpoint fields, and
 * the interaction parameters the AI composer reads once the microphone is wired
 * in.
 *
 * Values live in the `voice` block of ai-settings.json and save as one file,
 * like the AI Model pane. Model files are not edited here: the list, its
 * downloads and the "current model" pick all live in the Local models section,
 * so there is exactly one place that owns them.
 */

const LANGUAGES = [
  'auto',
  'zh',
  'zh-TW',
  'en',
  'ja',
  'ko',
  'fr',
  'de',
  'es',
  'pt',
  'ru',
  'ar',
] as const

const ENGINE_OPTIONS: { value: AiVoiceEngine }[] = [{ value: 'cloud' }, { value: 'local' }]
const MODE_OPTIONS: { value: AiVoiceMode }[] = [
  { value: 'streaming' },
  { value: 'sentence' },
  { value: 'whole' },
]
const RUNTIME_OPTIONS: { value: AiVoiceRuntime }[] = [
  { value: 'builtin' },
  { value: 'funasr-service' },
]

export function VoiceSettingsPane({
  onManageModels,
}: {
  onManageModels: () => void
}): React.JSX.Element {
  const { lang } = useI18n()
  const labels = voiceLabels(lang)
  const [settings, setSettings] = useState<AiSettings | null>(null)
  const [dirty, setDirty] = useState(false)
  const [saved, setSaved] = useState(false)
  const [testing, setTesting] = useState(false)
  const [test, setTest] = useState<VoiceTranscribeResult | null>(null)
  const recorder = useVoiceRecorder()
  const [testError, setTestError] = useState<string | null>(null)
  /** catalog state: the detected route plus which models are installed */
  const [catalog, setCatalog] = useState<VoiceCatalogSnapshot | null>(null)
  const dirtyRef = useRef(dirty)
  dirtyRef.current = dirty

  useEffect(() => {
    let alive = true
    const load = () => {
      void window.aiOffice.getAiSettings?.().then((next) => {
        if (!alive || !next) return
        setSettings(next)
        setSaved(false)
      })
    }
    load()
    void window.aiOffice.getVoiceCatalog?.().then((snapshot) => {
      if (alive) setCatalog(snapshot)
    })
    // another window saved AI settings: follow while this form is clean
    const off = window.aiOffice.onAiSettingsChanged?.(() => {
      if (!dirtyRef.current) load()
    })
    return () => {
      alive = false
      off?.()
    }
  }, [])

  if (!settings) return <></>

  const voice = normalizeAiVoiceSettings(settings.voice)
  const update = (next: AiVoiceSettings) => {
    setSettings({ ...settings, voice: next })
    setDirty(true)
    setSaved(false)
    setTest(null)
  }
  const patchVoice = (patch: Partial<AiVoiceSettings>) => update({ ...voice, ...patch })
  const patchCloud = (patch: Partial<AiVoiceSettings['cloud']>) =>
    update({ ...voice, cloud: { ...voice.cloud, ...patch } })
  const patchLocal = (patch: Partial<AiVoiceSettings['local']>) =>
    update({ ...voice, local: { ...voice.local, ...patch } })
  const patchInput = (patch: Partial<AiVoiceSettings['input']>) =>
    update({ ...voice, input: { ...voice.input, ...patch } })

  const save = async () => {
    await window.aiOffice.setAiSettings({ ...settings, voice })
    setDirty(false)
    setSaved(true)
  }

  /** Four seconds of speech through whichever engine the draft selects. */
  const runTest = async () => {
    setTest(null)
    setTestError(null)
    if (!(await recorder.start())) {
      setTestError(labels.micDenied)
      return
    }
    setTesting(true)
    try {
      await new Promise((resolve) => setTimeout(resolve, 4000))
      const take = await recorder.stop()
      if (!take) {
        setTestError(labels.testFail)
        return
      }
      if (!hasSpeechEnergy(take.pcm, take.sampleRate)) {
        setTestError(labels.noSpeech)
        return
      }
      setTest(
        await window.aiOffice.voiceTranscribe({
          pcm: take.pcm,
          sampleRate: take.sampleRate,
          settings,
        }),
      )
    } catch (err) {
      setTestError(err instanceof Error ? err.message : String(err))
    } finally {
      setTesting(false)
    }
  }

  const engineLabel: Record<AiVoiceEngine, string> = {
    cloud: labels.engineCloud,
    local: labels.engineLocal,
  }
  const modeLabel: Record<AiVoiceMode, string> = {
    streaming: labels.modeStreaming,
    sentence: labels.modeSentence,
    whole: labels.modeWhole,
  }
  const runtimeLabel: Record<AiVoiceRuntime, string> = {
    builtin: labels.runtimeBuiltin,
    'funasr-service': labels.runtimeFunasr,
  }
  const selectedModel = findVoiceModel(voice.local.modelId)
  const runtimeMismatch = selectedModel !== null && selectedModel.runtime !== voice.local.runtime
  const localReady =
    selectedModel !== null &&
    selectedModel.runtime === voice.local.runtime &&
    catalog?.models.find((model) => model.id === selectedModel.id)?.installed === true

  /** One test row for both engines: record 4 s and run it through the draft settings. */
  const testRow = (
    <div className="set-voice-test">
      <button
        className="set-btn"
        disabled={testing || (voice.engine === 'local' && !localReady)}
        onClick={() => void runTest()}
      >
        {testing ? labels.testing : labels.test}
      </button>
      {voice.engine === 'local' && !localReady && (
        <span className="set-ai-status err">{labels.noModelInstalled}</span>
      )}
      {test?.ok && (
        <span className="set-ai-status ok">
          {labels.testOk} · {test.ms} ms · {test.text || '—'}
        </span>
      )}
      {test && !test.ok && (
        <span className="set-ai-status err">
          {test.code === 'not-configured' ? labels.testFail : test.error}
        </span>
      )}
      {testError && <span className="set-ai-status err">{testError}</span>}
    </div>
  )

  return (
    <>
      <div className="set-pane-head">
        <h3 className="set-pane-title">{labels.title}</h3>
        <div className="set-pane-actions">
          {saved && <span className="set-ai-status ok">{labels.saved}</span>}
          <button className="set-btn primary" disabled={!dirty} onClick={() => void save()}>
            {labels.save}
          </button>
        </div>
      </div>

      <div className="set-field">
        <div className="set-field-text">
          <div className="set-field-label">{labels.enable}</div>
        </div>
        <button
          className="set-switch"
          role="switch"
          aria-checked={voice.enabled}
          aria-label={labels.enable}
          onClick={() => patchVoice({ enabled: !voice.enabled })}
        />
      </div>

      <div className="set-field">
        <div className="set-field-text">
          <div className="set-field-label">{labels.engine}</div>
        </div>
        <Dropdown
          className="set-dd"
          value={voice.engine}
          ariaLabel={labels.engine}
          options={ENGINE_OPTIONS.map((option) => ({
            value: option.value,
            label: engineLabel[option.value],
          }))}
          onPick={(value) => patchVoice({ engine: value as AiVoiceEngine })}
        />
      </div>

      {voice.engine === 'cloud' ? (
        <section>
          <h4 className="set-voice-head">{labels.cloud}</h4>
          <div className="set-field">
            <div className="set-field-text">
              <div className="set-field-label">{labels.provider}</div>
            </div>
            <Dropdown
              className="set-dd"
              value={voice.cloud.provider}
              ariaLabel={labels.provider}
              options={[
                { value: 'follow', label: labels.cloudFollow },
                { value: 'custom', label: labels.cloudCustom },
              ]}
              onPick={(value) => patchCloud({ provider: value === 'custom' ? 'custom' : 'follow' })}
            />
          </div>
          {voice.cloud.provider === 'follow' ? (
            <div className="set-field-desc set-ai-note">{labels.cloudFollowHint}</div>
          ) : (
            <>
              <div className="set-field">
                <div className="set-field-text">
                  <div className="set-field-label">{labels.baseUrl}</div>
                </div>
                <input
                  className="set-input"
                  value={voice.cloud.baseUrl}
                  placeholder="https://api.openai.com/v1"
                  onChange={(event) => patchCloud({ baseUrl: event.target.value })}
                />
              </div>
              <div className="set-field">
                <div className="set-field-text">
                  <div className="set-field-label">{labels.apiKey}</div>
                </div>
                <input
                  className="set-input"
                  type="password"
                  autoComplete="off"
                  value={voice.cloud.apiKey}
                  onChange={(event) => patchCloud({ apiKey: event.target.value })}
                />
              </div>
            </>
          )}
          <div className="set-field">
            <div className="set-field-text">
              <div className="set-field-label">{labels.model}</div>
            </div>
            <input
              className="set-input"
              list="voice-cloud-models"
              value={voice.cloud.model}
              onChange={(event) => patchCloud({ model: event.target.value })}
            />
            <datalist id="voice-cloud-models">
              {VOICE_CLOUD_MODELS.map((model) => (
                <option key={model} value={model} />
              ))}
            </datalist>
          </div>
          <div className="set-field">
            <div className="set-field-text">
              <div className="set-field-label">{labels.language}</div>
            </div>
            <Dropdown
              className="set-dd"
              value={voice.cloud.language}
              ariaLabel={labels.language}
              options={LANGUAGES.map((code) => ({
                value: code,
                label: code === 'auto' ? labels.languageAuto : code,
              }))}
              onPick={(value) => patchCloud({ language: value })}
            />
          </div>
          <div className="set-field">
            <div className="set-field-text">
              <div className="set-field-label">{labels.prompt}</div>
            </div>
            <input
              className="set-input"
              value={voice.cloud.prompt}
              onChange={(event) => patchCloud({ prompt: event.target.value })}
            />
          </div>
          <div className="set-field">
            <div className="set-field-text">
              <div className="set-field-label">{labels.timeout}</div>
            </div>
            <input
              className="set-input set-num-input"
              type="number"
              min={5}
              max={300}
              value={voice.cloud.timeoutSec}
              onChange={(event) => patchCloud({ timeoutSec: Number(event.target.value) })}
            />
          </div>
          {testRow}
        </section>
      ) : (
        <section>
          <h4 className="set-voice-head">{labels.local}</h4>
          <div className="set-field">
            <div className="set-field-text">
              <div className="set-field-label">{labels.runtime}</div>
            </div>
            <Dropdown
              className="set-dd"
              value={voice.local.runtime}
              ariaLabel={labels.runtime}
              options={RUNTIME_OPTIONS.map((option) => ({
                value: option.value,
                label: runtimeLabel[option.value],
              }))}
              onPick={(value) => patchLocal({ runtime: value as AiVoiceRuntime })}
            />
          </div>
          {voice.local.runtime === 'funasr-service' && (
            <div className="set-field">
              <div className="set-field-text">
                <div className="set-field-label">{labels.serviceUrl}</div>
              </div>
              <input
                className="set-input"
                value={voice.local.serviceUrl}
                placeholder="http://127.0.0.1:10095"
                onChange={(event) => patchLocal({ serviceUrl: event.target.value })}
              />
            </div>
          )}
          <div className="set-field">
            <div className="set-field-text">
              <div className="set-field-label">{labels.downloadSource}</div>
            </div>
            <Dropdown
              className="set-dd"
              value={voice.local.downloadSource}
              ariaLabel={labels.downloadSource}
              options={[
                { value: 'auto', label: labels.sourceAuto },
                { value: 'github', label: labels.sourceGithub },
                { value: 'cn', label: labels.sourceCn },
              ]}
              onPick={(value) => patchLocal({ downloadSource: value as AiVoiceDownloadSource })}
            />
          </div>
          <div className="set-field-desc set-ai-note">
            {voice.local.downloadSource === 'auto'
              ? `${labels.routeAutoHint}${catalog?.downloadRoute ? ` · ${labels.routeNow}${catalog.downloadRoute === 'cn' ? labels.sourceCn : labels.sourceGithub}` : ''}`
              : `${labels.routeNow}${voice.local.downloadSource === 'cn' ? labels.sourceCn : labels.sourceGithub}`}
          </div>
          {voice.local.runtime === 'funasr-service' && (
            <div className="set-field-desc set-ai-note">{labels.funasrPending}</div>
          )}
          <div className="set-field">
            <div className="set-field-text">
              <div className="set-field-stack">
                <div className="set-field-label">{labels.preloadModel}</div>
                <div className="set-field-desc">{labels.preloadModelDesc}</div>
              </div>
            </div>
            <button
              className="set-switch"
              role="switch"
              aria-checked={voice.local.preloadModel}
              aria-label={labels.preloadModel}
              onClick={() => patchLocal({ preloadModel: !voice.local.preloadModel })}
            />
          </div>
          <div className="set-field">
            <div className="set-field-text">
              <div className="set-field-label">{labels.currentModel}</div>
              <div className="set-field-desc">{selectedModel?.label ?? labels.none}</div>
            </div>
            <button className="set-btn" onClick={onManageModels}>
              {labels.manage}
            </button>
          </div>
          {runtimeMismatch && (
            <div className="set-field-desc set-ai-note">{labels.runtimeMismatch}</div>
          )}
          {testRow}
        </section>
      )}

      <section>
        <h4 className="set-voice-head">{labels.inputTitle}</h4>
        <div className="set-field">
          <div className="set-field-text">
            <div className="set-field-label">{labels.inMode}</div>
          </div>
          <Dropdown
            className="set-dd"
            value={voice.input.mode}
            ariaLabel={labels.inMode}
            options={MODE_OPTIONS.map((option) => ({
              value: option.value,
              label: modeLabel[option.value],
            }))}
            onPick={(value) => patchInput({ mode: value as AiVoiceMode })}
          />
        </div>
        <div className="set-field">
          <div className="set-field-text">
            <div className="set-field-stack">
              <div className="set-field-label">{labels.autoCommit}</div>
              <div className="set-field-desc">{labels.autoCommitDesc}</div>
            </div>
          </div>
          <button
            className="set-switch"
            role="switch"
            aria-checked={voice.input.autoCommit}
            aria-label={labels.autoCommit}
            onClick={() => patchInput({ autoCommit: !voice.input.autoCommit })}
          />
        </div>
        <div className="set-field-desc set-ai-note">{labels.inputNotice}</div>
      </section>
    </>
  )
}
