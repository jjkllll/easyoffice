import { useEffect, useState } from 'react'
import { useI18n } from './locale'
import { VoiceModelTable } from './VoiceModelTable'
import { ModelRowList } from './LlmModelList'
import { DECISION_CATALOG, LLM_CATALOG } from '../../../../../packages/local-models/src'
import { localModelsApi } from './local-models-api'
import { llmLabels } from './llm-labels'

/**
 * Local model management, one list per kind — the same row layout everywhere
 * (name, state, disk usage last), so the five kinds read as five of the same
 * thing. Speech and language models are real managers; the rest say plainly
 * that their weights are not installable yet instead of a dead button.
 */
interface MattingEntry {
  id: string
  label: string
  bytes: number
  ready: boolean
  partialBytes: number
}

/** Cutout weights live as plain .onnx files; this lists and removes them. */
function MattingList(): React.JSX.Element {
  const labels = llmLabels(document.documentElement.lang)
  const [entries, setEntries] = useState<MattingEntry[]>([])
  const [pendingDelete, setPendingDelete] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  const load = async (): Promise<void> => {
    const bridge = localModelsApi() as unknown as {
      mattingList?: () => Promise<MattingEntry[]>
    }
    if (!bridge?.mattingList) return
    setEntries(await bridge.mattingList())
  }

  useEffect(() => {
    void load()
    const bridge = localModelsApi() as unknown as {
      onMattingProgress?: (handler: (event: unknown) => void) => () => void
    }
    // progress arrives while the weights download, so the row is alive
    return bridge?.onMattingProgress?.(() => void load())
  }, [])

  const download = (id: string): void => {
    const bridge = localModelsApi() as unknown as {
      mattingDownload?: (id: string) => Promise<{ ok: boolean; error?: string }>
    }
    if (!bridge?.mattingDownload) {
      setNotice('当前窗口无法下载抠图模型')
      return
    }
    setNotice(null)
    setBusy(id)
    void bridge
      .mattingDownload(id)
      .then((result) => {
        if (!result.ok) setNotice(`下载失败：${result.error ?? '未知原因'}`)
        void load()
      })
      .catch((error: unknown) =>
        setNotice(`下载失败：${error instanceof Error ? error.message : String(error)}`),
      )
      .finally(() => setBusy(null))
  }

  const remove = (id: string): void => {
    const bridge = localModelsApi() as unknown as {
      mattingRemove?: (id: string) => Promise<{ ok: boolean }>
    }
    if (!bridge?.mattingRemove) return
    if (pendingDelete !== id) {
      setPendingDelete(id)
      return
    }
    setPendingDelete(null)
    void bridge.mattingRemove(id).then(() => load())
  }

  const size = (gb: number): string => `${Math.round(gb * 10) / 10} GB`

  return (
    <ul className="set-llm-rows">
      {entries.map((entry) => {
        const gb = entry.bytes / 1024 ** 3
        const partialGb = entry.partialBytes / 1024 ** 3
        return (
          <li key={entry.id} className="set-llm-rowitem">
            <div className="set-llm-rowmain">
              <span className="set-llm-rowname">
                {entry.label}
                {entry.ready && <span className="set-llm-badge ok">{labels.installed}</span>}
              </span>
              <span className="set-llm-rowdesc">
                {entry.ready
                  ? labels.installed
                  : partialGb > 0
                    ? `${labels.downloading} ${Math.round(partialGb * 1000)} MB`
                    : labels.notInstalled}
              </span>
            </div>
            <span className="set-llm-rowactions">
              {busy === entry.id ? (
                <span className="set-llm-primary-meta">{labels.downloading}</span>
              ) : (
                !entry.ready && (
                  <button
                    type="button"
                    className="set-llm-btn primary set-llm-nowrap"
                    onClick={() => download(entry.id)}
                  >
                    {entry.partialBytes > 0 ? labels.resume : labels.download}
                  </button>
                )
              )}
              {/* an unfinished download must be removable too: a stuck .part
                  otherwise occupies disk with no way to clear it */}
              {(entry.ready || entry.partialBytes > 0) && busy !== entry.id && (
                <button
                  type="button"
                  className="set-llm-btn danger-btn set-llm-nowrap"
                  onClick={() => remove(entry.id)}
                >
                  {pendingDelete === entry.id ? labels.confirmDelete : labels.remove}
                </button>
              )}
            </span>
            <span className="set-llm-rowsize">
              {entry.ready ? size(gb) : partialGb > 0 ? `${labels.downloading}` : '—'}
            </span>
          </li>
        )
      })}
      {notice && <p className="set-llm-warn">{notice}</p>}
    </ul>
  )
}

export function LocalModelsSection(): React.JSX.Element {
  const { t } = useI18n()
  const labels = llmLabels(document.documentElement.lang)

  const [installed, setInstalled] = useState<Array<{ id: string; label: string; sizeGB: number }>>(
    [],
  )

  useEffect(() => {
    // only the footer needs the totals; each kind's list loads its own state
    void localModelsApi()?.installed().then(setInstalled)
  }, [])

  /** A row for a kind that has no installer yet: same shape, honest state. */
  const placeholder = (name: string, size: string): React.JSX.Element => (
    <ul className="set-llm-rows">
      <li className="set-llm-rowitem">
        <div className="set-llm-rowmain">
          <span className="set-llm-rowname">
            {name}
            <span className="set-llm-badge">{t('lmInstallSoon' as never)}</span>
          </span>
          <span className="set-llm-rowdesc">{t('lmNotInstalled' as never)}</span>
        </div>
        <span className="set-llm-rowactions">
          <button className="set-btn" disabled>
            {t('lmInstall' as never)}
          </button>
        </span>
        <span className="set-llm-rowsize">{size}</span>
      </li>
    </ul>
  )

  return (
    <div className="set-local-models">
      <h3 className="set-h">{t('lmTitle')}</h3>
      <p className="set-hint">{t('lmIntro')}</p>

      <h4 className="set-voice-head">{t('lmKindLanguage' as never)}</h4>
      <ModelRowList catalog={LLM_CATALOG} role="chat" scrollable />

      <h4 className="set-voice-head">{t('lmKindDecision' as never)}</h4>
      <ModelRowList catalog={DECISION_CATALOG} role="decision" />

      <h4 className="set-voice-head">{t('lmKindSpeech')}</h4>
      <VoiceModelTable />

      <h4 className="set-voice-head">{t('lmKindCutout' as never)}</h4>
      <MattingList />

      <h4 className="set-voice-head">{t('lmKindImage' as never)}</h4>
      {placeholder('—', '—')}

      <h4 className="set-voice-head">{t('lmKindVideo' as never)}</h4>
      {placeholder('—', '—')}

      {/* the page footer: total disk usage, after every kind */}
      <section className="set-voice-total" aria-label={labels.diskUsage}>
        <span className="set-voice-total-label">{labels.diskUsage}</span>
        <span className="set-voice-total-value">
          {installed.reduce((sum, item) => sum + item.sizeGB, 0).toFixed(1)} GB
        </span>
      </section>
    </div>
  )
}
