import { useEffect, useRef, useState } from 'react'
import { Dropdown } from '@easyoffice/ui'
import {
  VOICE_CLOUD_MODELS,
  normalizeAiVoiceSettings,
  voiceModelSelectable,
  type AiSettings,
  type AiVoiceEngine,
  type AiVoiceMode,
  type VoiceDownloadSource as AiVoiceDownloadSource,
  type VoiceModelMeta,
  type AiVoiceSettings,
} from '@easyoffice/ai-provider/browser'
import type { VoiceTranscribeResult } from '@easyoffice/ai-provider/browser'
import { hasSpeechEnergy } from '@easyoffice/ai-provider/browser'
import type { VoiceCatalogSnapshot, VoiceprintStatus } from '../../shared/home-api'
import { useVoiceRecorder } from '@easyoffice/ui'
import { useI18n } from './locale'
import { voiceLabels } from './voice-labels'
import { VoiceModelTable } from './VoiceModelTable'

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
const MODE_OPTIONS: { value: AiVoiceMode }[] = [{ value: 'streaming' }, { value: 'whole' }]

export function VoiceSettingsPane(): React.JSX.Element {
  const { lang } = useI18n()
  const labels = voiceLabels(lang)
  const [settings, setSettings] = useState<AiSettings | null>(null)
  const [dirty, setDirty] = useState(false)
  const [saved, setSaved] = useState(false)
  const [testing, setTesting] = useState(false)
  const [test, setTest] = useState<VoiceTranscribeResult | null>(null)
  const recorder = useVoiceRecorder()
  const [testError, setTestError] = useState<string | null>(null)
  const [voiceprint, setVoiceprint] = useState<VoiceprintStatus | null>(null)
  const [enrolling, setEnrolling] = useState(false)
  const [enrollError, setEnrollError] = useState<string | null>(null)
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
    const statusPromise = window.aiOffice.voiceprintStatus?.()
    if (statusPromise) {
      void statusPromise
        .then((status) => {
        if (alive) setVoiceprint(status)
        })
        .catch(() => {})
    }
    // another window saved AI settings: follow while this form is clean
    const off = window.aiOffice.onAiSettingsChanged?.(() => {
      if (!dirtyRef.current) load()
    })
    // a model finished downloading elsewhere: the picker must see it at once
    const offProgress = window.aiOffice.onVoiceProgress?.((progress) => {
      if (progress.phase === 'done' || progress.phase === 'error') {
        void window.aiOffice.getVoiceCatalog?.().then((snapshot) => {
          if (alive) setCatalog(snapshot)
        })
      }
    })
    return () => {
      alive = false
      off?.()
      offProgress?.()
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

  const gateLabels =
    lang === 'zh' || lang === 'zh-TW'
      ? {
          title: '只识别我的声音',
          desc: '开启后会过滤他人说话和视频声音；需要先录入本人声纹样本。语音处理与声纹都只保存在本机。',
          toggle: '目标说话人门控',
          mode: '匹配严格度',
          strict: '严格（只接受高置信度本人）',
          loose: '宽松（安静环境更少误拒）',
          modelMissing: '本机缺少声纹模型，请重新安装应用或导入模型',
          notEnrolled: '尚未录入声纹',
          enrolled: (count: number) => `已录入 ${count} 段声纹样本`,
          enroll: '录入声纹（5 秒）',
          enrolling: '正在录入…',
          clear: '清除声纹',
          loopbackTitle: '过滤电脑播放的声音',
          loopbackDesc:
            '使用系统回环音频作为参考，抑制视频/播放器声音。首次开启可能需要屏幕/音频采集授权；建议同时开启“只识别我的声音”。',
        }
      : {
          title: 'Only recognise my voice',
          desc: 'Filters other speakers and video audio; enrol your voice first. Audio and voiceprints stay on this device.',
          toggle: 'Target speaker gate',
          mode: 'Matching strictness',
          strict: 'Strict (only high-confidence me)',
          loose: 'Loose (fewer false rejects in quiet rooms)',
          modelMissing: 'The local voiceprint model is missing; reinstall the app or add the model.',
          notEnrolled: 'No voiceprint enrolled yet',
          enrolled: (count: number) => `${count} voiceprint sample(s) enrolled`,
          enroll: 'Enrol voice (5 seconds)',
          enrolling: 'Enrolling…',
          clear: 'Clear voiceprint',
          loopbackTitle: 'Filter audio played by this computer',
          loopbackDesc:
            'Uses system loopback audio as a reference to suppress video/player audio. The first use may ask for screen/audio capture permission; pair it with “Only recognise my voice” for best results.',
        }

  const enrollVoiceprint = async () => {
    setEnrollError(null)
    if (!(await recorder.start())) {
      setEnrollError(labels.micDenied)
      return
    }
    setEnrolling(true)
    try {
      await new Promise((resolve) => setTimeout(resolve, 5000))
      const take = await recorder.stop()
      if (!take) {
        setEnrollError(labels.testFail)
        return
      }
      if (!hasSpeechEnergy(take.pcm, take.sampleRate)) {
        setEnrollError(labels.noSpeech)
        return
      }
      const result = await window.aiOffice.voiceprintAdd(take.pcm, take.sampleRate)
      if (result.ok) setVoiceprint(result.status)
      else setEnrollError(result.error)
    } catch (err) {
      setEnrollError(err instanceof Error ? err.message : String(err))
    } finally {
      setEnrolling(false)
    }
  }
  const clearVoiceprint = async () => {
    setEnrollError(null)
    try {
      setVoiceprint(await window.aiOffice.voiceprintClear())
    } catch (err) {
      setEnrollError(err instanceof Error ? err.message : String(err))
    }
  }
  const modeLabel: Record<AiVoiceMode, string> = {
    streaming: labels.modeStreaming,
    whole: labels.modeWhole,
  }
  const voiceItems = catalog?.items ?? []
  const findVoice = (id: string | null | undefined): VoiceModelMeta | null =>
    voiceItems.find((model) => model.id === id) ?? null
  const selectedModel = findVoice(voice.local.modelId)
  const installedModels = (catalog?.models ?? [])
    .filter((state) => state.installed)
    .map((state) => findVoice(state.id))
    .filter(
      (model): model is VoiceModelMeta =>
        model !== null && voiceModelSelectable(model) && model.runtime === voice.local.runtime,
    )
  /** Selecting a model is immediate: it is the one thing users come here to do. */
  const pickModel = (id: string) => {
    const next = { ...voice, local: { ...voice.local, modelId: id } }
    setSettings({ ...settings, voice: next })
    setDirty(false)
    setSaved(true)
    setTest(null)
    void window.aiOffice.setAiSettings({ ...settings, voice: next })
  }
  /** live features need the local engine, live output and a streaming model */
  const liveReady =
    voice.engine === 'local' &&
    voice.input.mode === 'streaming' &&
    selectedModel?.streaming === true
  const localReady =
    selectedModel !== null &&
    catalog?.models.find((model) => model.id === selectedModel.id)?.installed === true

  /** One test row for both engines: record 4 s and run it through the draft settings. */
  const testRow = (
    <div className="set-voice-test">
      <button
        className="set-btn"
        disabled={testing || enrolling || (voice.engine === 'local' && !localReady)}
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
          {test.code === 'not-configured'
            ? labels.testFail
            : test.code === 'no-speech'
              ? labels.noSpeech
              : test.error}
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
              {installedModels.length === 0 && <div className="set-field-desc">{labels.none}</div>}
            </div>
            <div className="set-voice-pick">
              <Dropdown
                className="set-dd"
                value={voice.local.modelId}
                ariaLabel={labels.currentModel}
                options={[
                  { value: '', label: labels.none },
                  ...installedModels.map((model) => ({ value: model.id, label: model.label })),
                ]}
                onPick={pickModel}
              />
            </div>
          </div>
          {testRow}
          <div className="set-field">
            <div className="set-field-text">
              <div className="set-field-stack">
                <div className="set-field-label">{labels.downloadSource}</div>
                {voice.local.downloadSource === 'auto' && (
                  <div className="set-field-desc">{labels.routeAutoHint}</div>
                )}
              </div>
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
          <VoiceModelTable downloadSource={voice.local.downloadSource} />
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
        {!liveReady && voice.input.mode === 'streaming' && (
          <div className="set-field-desc set-ai-note">{labels.needsStreaming}</div>
        )}
        <div className="set-field">
          <div className="set-field-text">
            <div className="set-field-stack">
              <div className="set-field-label">{labels.autoStart}</div>
              <div className="set-field-desc">{labels.autoStartDesc}</div>
            </div>
          </div>
          <button
            className="set-switch"
            role="switch"
            aria-checked={voice.input.autoStart}
            aria-label={labels.autoStart}
            onClick={() => patchInput({ autoStart: !voice.input.autoStart })}
          />
        </div>
        <div className="set-field">
          <div className="set-field-text">
            <div className="set-field-stack">
              <div className="set-field-label">{labels.continuous}</div>
              <div className="set-field-desc">{labels.continuousDesc}</div>
            </div>
          </div>
          <button
            className="set-switch"
            role="switch"
            aria-checked={voice.input.continuous}
            aria-label={labels.continuous}
            disabled={!liveReady}
            onClick={() => patchInput({ continuous: !voice.input.continuous })}
          />
        </div>
        {voice.input.continuous && liveReady && (
          <div className="set-field">
            <div className="set-field-text">
              <div className="set-field-label">{labels.idleSleep}</div>
              <div className="set-field-desc">{labels.idleSleepDesc}</div>
            </div>
            <input
              className="set-input set-num-input"
              type="number"
              min={0}
              max={60}
              aria-label={labels.idleSleep}
              value={voice.input.idleSleepMin}
              onChange={(event) => patchInput({ idleSleepMin: Number(event.target.value) })}
            />
          </div>
        )}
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
            disabled={voice.input.mode !== 'streaming'}
            onClick={() => patchInput({ autoCommit: !voice.input.autoCommit })}
          />
        </div>
        <section>
          <h4 className="set-voice-head">{gateLabels.title}</h4>
          <div className="set-field">
            <div className="set-field-text">
              <div className="set-field-stack">
                <div className="set-field-label">{gateLabels.toggle}</div>
                <div className="set-field-desc">{gateLabels.desc}</div>
              </div>
            </div>
            <button
              className="set-switch"
              role="switch"
              aria-checked={voice.input.speakerGate}
              aria-label={gateLabels.toggle}
              disabled={!voiceprint?.modelAvailable || enrolling}
              onClick={() => patchInput({ speakerGate: !voice.input.speakerGate })}
            />
          </div>
          <div className="set-field">
            <div className="set-field-text">
              <div className="set-field-label">{gateLabels.mode}</div>
            </div>
            <Dropdown
              className="set-dd"
              value={voice.input.speakerGateMode}
              ariaLabel={gateLabels.mode}
              options={[
                { value: 'strict', label: gateLabels.strict },
                { value: 'loose', label: gateLabels.loose },
              ]}
              onPick={(value) =>
                patchInput({ speakerGateMode: value as AiVoiceSettings['input']['speakerGateMode'] })
              }
            />
          </div>
          <div className="set-field">
            <div className="set-field-text">
              <div className="set-field-label">
                {voiceprint?.enrolled
                  ? gateLabels.enrolled(voiceprint.samples)
                  : gateLabels.notEnrolled}
              </div>
              <div className="set-field-desc">
                {voiceprint?.modelAvailable ? gateLabels.desc : gateLabels.modelMissing}
              </div>
            </div>
            <div className="set-voice-pick">
              <button
                className="set-btn"
                disabled={enrolling || testing || !voiceprint?.modelAvailable}
                onClick={() => void enrollVoiceprint()}
              >
                {enrolling ? gateLabels.enrolling : gateLabels.enroll}
              </button>
              <button
                className="set-btn"
                disabled={enrolling || testing || !voiceprint?.enrolled}
                onClick={() => void clearVoiceprint()}
              >
                {gateLabels.clear}
              </button>
            </div>
          </div>
          {enrollError && <span className="set-ai-status err">{enrollError}</span>}
          <div className="set-field">
            <div className="set-field-text">
              <div className="set-field-stack">
                <div className="set-field-label">{gateLabels.loopbackTitle}</div>
                <div className="set-field-desc">{gateLabels.loopbackDesc}</div>
              </div>
            </div>
            <button
              className="set-switch"
              role="switch"
              aria-checked={voice.input.loopbackSuppression}
              aria-label={gateLabels.loopbackTitle}
              disabled={enrolling}
              onClick={() =>
                patchInput({ loopbackSuppression: !voice.input.loopbackSuppression })
              }
            />
          </div>
        </section>
        <div className="set-field-desc set-ai-note">{labels.inputNotice}</div>
      </section>
    </>
  )
}
