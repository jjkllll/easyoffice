import { useI18n } from './locale'
import { VoiceModelTable } from './VoiceModelTable'
import { LlmModelList } from './LlmModelList'

/**
 * Local model management: one list per *kind* of model, and inside a list every
 * row is the same shape — what the model is, whether it is here, and what you can
 * do about it. Kinds without installable weights share ONE list instead of each
 * getting a table of its own, so the page reads as a few lists rather than one
 * table per model.
 */
export function LocalModelsSection(): React.JSX.Element {
  const { t } = useI18n()
  const pending = [
    { kind: t('lmKindCutout' as never), name: 'BiRefNet lite (ONNX)', size: '214 MB', note: t('lmCutoutNote' as never) },
    { kind: t('lmKindImage' as never), name: t('lmNoWeight' as never), size: '', note: t('lmInstallSoon' as never) },
    { kind: t('lmKindVideo' as never), name: t('lmNoWeight' as never), size: '', note: t('lmInstallSoon' as never) },
    { kind: t('lmKindDecision' as never), name: t('lmNoWeight' as never), size: '', note: t('lmInstallSoon' as never) },
  ]

  return (
    <div className="set-local-models">
      <h3 className="set-h">{t('lmTitle')}</h3>
      <p className="set-hint">{t('lmIntro')}</p>

      <h4 className="set-voice-head">{t('lmKindLanguage' as never)}</h4>
      <LlmModelList />

      <h4 className="set-voice-head">{t('lmKindSpeech')}</h4>
      <VoiceModelTable />

      {/* the kinds without installable weights share one list; the row badge
          says which kind it is, so no per-kind heading is needed */}
      <h4 className="set-voice-head">{t('lmInstallSoon' as never)}</h4>
      <div className="set-voice-list">
        {pending.map((entry) => (
          <div className="set-voice-row" key={entry.kind}>
            <div className="set-voice-info">
              <div className="set-voice-name">
                {entry.name}
                <span className="set-voice-badge">{entry.kind}</span>
                {entry.size && <span className="set-voice-badge">{entry.size}</span>}
              </div>
              <div className="set-voice-meta">
                {t('lmNotInstalled' as never)} · {entry.note}
              </div>
            </div>
            <div className="set-voice-actions">
              <button className="set-btn" disabled title={t('lmInstallSoon' as never)}>
                {t('lmInstall' as never)}
              </button>
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}
