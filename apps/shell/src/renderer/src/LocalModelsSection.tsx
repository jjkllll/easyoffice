import { useI18n } from './locale'
import { VoiceModelTable } from './VoiceModelTable'
import { LlmModelList } from './LlmModelList'

/**
 * Local model management, one list per kind — the same rows the speech models
 * use, so every kind is read the same way: what it is, whether it is here, and
 * what you can do about it. Speech and language models are real managers; the
 * rest say plainly that their weights are not installable yet instead of
 * pretending with a dead button.
 */
export function LocalModelsSection(): React.JSX.Element {
  const { t } = useI18n()
  const soon = (labelKey: string, weight?: { name: string; size: string }): React.JSX.Element => (
    <div className="set-voice-list">
      <div className="set-voice-row">
        <div className="set-voice-info">
          <div className="set-voice-name">
            {weight ? weight.name : t('lmNoWeight' as never)}
            {weight && <span className="set-voice-badge">{weight.size}</span>}
          </div>
          <div className="set-voice-meta">
            {t('lmNotInstalled' as never)} · {t('lmInstallSoon' as never)}
          </div>
        </div>
        <div className="set-voice-actions">
          <button className="set-btn" disabled title={t('lmInstallSoon' as never)}>
            {t('lmInstall' as never)}
          </button>
        </div>
      </div>
      <p className="set-hint">{labelKey}</p>
    </div>
  )

  return (
    <div className="set-local-models">
      <h3 className="set-h">{t('lmTitle')}</h3>
      <p className="set-hint">{t('lmIntro')}</p>

      <h4 className="set-voice-head">{t('lmKindLanguage' as never)}</h4>
      <LlmModelList />

      <h4 className="set-voice-head">{t('lmKindSpeech')}</h4>
      <VoiceModelTable />

      <h4 className="set-voice-head">{t('lmKindCutout' as never)}</h4>
      {soon(t('lmCutoutNote' as never), { name: 'BiRefNet lite (ONNX)', size: '214 MB' })}

      <h4 className="set-voice-head">{t('lmKindImage' as never)}</h4>
      {soon(t('lmInstallSoon' as never))}

      <h4 className="set-voice-head">{t('lmKindVideo' as never)}</h4>
      {soon(t('lmInstallSoon' as never))}

      <h4 className="set-voice-head">{t('lmKindDecision' as never)}</h4>
      {soon(t('lmInstallSoon' as never))}
    </div>
  )
}
