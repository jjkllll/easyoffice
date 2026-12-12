import { useI18n } from './locale'
import { VoiceModelTable } from './VoiceModelTable'

/**
 * Local model management: one row per kind of model the suite can run on this
 * machine, with the weight it needs and the runtime that executes it.
 *
 * Speech input is the first kind with a real manager attached: its weights are
 * downloaded, verified and deleted by VoiceModelTable (backed by the shell main
 * process). The remaining kinds are still a management surface only and say so
 * instead of pretending.
 */
interface ModelKind {
  id: string
  labelKey: string
  /** the runtime the weights execute in; null = not decided yet */
  runtime: string | null
  /** weights this kind knows about */
  weights: Array<{ name: string; size: string; note?: string }>
}

const KINDS: readonly ModelKind[] = [
  {
    id: 'cutout',
    labelKey: 'lmKindCutout',
    runtime: 'onnxruntime-web (WASM)',
    weights: [{ name: 'BiRefNet lite (ONNX)', size: '214 MB', note: 'lmCutoutNote' }],
  },
  { id: 'decision', labelKey: 'lmKindDecision', runtime: null, weights: [] },
  { id: 'language', labelKey: 'lmKindLanguage', runtime: null, weights: [] },
  { id: 'image', labelKey: 'lmKindImage', runtime: null, weights: [] },
  { id: 'video', labelKey: 'lmKindVideo', runtime: null, weights: [] },
]

export function LocalModelsSection(): React.JSX.Element {
  const { t } = useI18n()
  return (
    <div className="set-local-models">
      <h3 className="set-h">{t('lmTitle')}</h3>
      <p className="set-hint">{t('lmIntro')}</p>

      <h4 className="set-voice-head">{t('lmKindSpeech')}</h4>
      <VoiceModelTable />

      <div className="lm-table" role="table" aria-label={t('lmTitle')}>
        <div className="lm-head" role="row">
          <span role="columnheader">{t('lmColKind')}</span>
          <span role="columnheader">{t('lmColWeight')}</span>
          <span role="columnheader">{t('lmColRuntime')}</span>
          <span role="columnheader">{t('lmColState')}</span>
        </div>
        {KINDS.map((kind) => (
          <div className="lm-row" role="row" key={kind.id}>
            <span className="lm-kind" role="cell">
              {t(kind.labelKey as never)}
            </span>
            <span className="lm-weights" role="cell">
              {kind.weights.length === 0 ? (
                <em className="lm-muted">{t('lmNoWeight')}</em>
              ) : (
                kind.weights.map((weight) => (
                  <span className="lm-weight" key={weight.name}>
                    <strong>{weight.name}</strong>
                    <em>{weight.size}</em>
                    {weight.note ? (
                      <small className="lm-muted">{t(weight.note as never)}</small>
                    ) : null}
                  </span>
                ))
              )}
            </span>
            <span className="lm-runtime" role="cell">
              {kind.runtime ?? <em className="lm-muted">{t('lmNoRuntime')}</em>}
            </span>
            <span className="lm-state" role="cell">
              <em className="lm-muted">{t('lmNotInstalled')}</em>
              <button type="button" className="lm-install" disabled title={t('lmInstallSoon')}>
                {t('lmInstall')}
              </button>
            </span>
          </div>
        ))}
      </div>

      <p className="set-hint">{t('lmInstallSoon')}</p>
    </div>
  )
}
