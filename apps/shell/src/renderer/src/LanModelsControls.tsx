import { useEffect, useState } from 'react'
import { localModelsApi, type LanShareConfig, type LanShareState } from './local-models-api'
import { llmFill, llmLabels } from './llm-labels'

/**
 * One LAN sharing control: the share switch in a local-model pane, or the
 * auto-detect switch (with the discovered list) in an API pane.
 */
export function LanModelsControl({
  kind,
  mode,
}: {
  kind: 'llm' | 'image'
  mode: 'share' | 'discover'
}): React.JSX.Element {
  const labels = llmLabels(document.documentElement.lang)
  const [state, setState] = useState<LanShareState | null>(null)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)

  useEffect(() => {
    const bridge = localModelsApi()
    if (!bridge?.lanState) return
    let alive = true
    void bridge
      .lanState()
      .then((next) => {
        if (alive) setState(next)
      })
      .catch((error: unknown) => {
        if (alive) setNotice(error instanceof Error ? error.message : String(error))
      })
    const off = bridge.onLanChanged?.((next) => {
      if (alive) setState(next)
    })
    return () => {
      alive = false
      off?.()
    }
  }, [])

  const key: keyof LanShareConfig =
    mode === 'share'
      ? kind === 'llm'
        ? 'llmShare'
        : 'imageShare'
      : kind === 'llm'
        ? 'llmDiscover'
        : 'imageDiscover'
  const checked = state?.config[key] === true

  const toggle = async (next: boolean): Promise<void> => {
    const bridge = localModelsApi()
    if (!bridge?.setLanSetting) return
    setBusy(true)
    setNotice(null)
    try {
      setState(await bridge.setLanSetting(key, next))
    } catch (error) {
      setNotice(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(false)
    }
  }

  if (mode === 'share') {
    const own = kind === 'llm' ? state?.own.llm : state?.own.image
    const address = own && state?.addresses[0] ? `http://${state.addresses[0]}:${own.port}` : ''
    const title = kind === 'llm' ? labels.llmLanShare : labels.imageLanShare
    const hint = kind === 'llm' ? labels.llmLanShareHint : labels.imageLanShareHint
    return (
      <div>
        <label className="set-llm-toggle">
          <input
            type="checkbox"
            checked={checked}
            disabled={busy}
            onChange={(event) => void toggle(event.target.checked)}
          />
          <span>{title}</span>
        </label>
        <p className="set-llm-note">{hint}</p>
        {checked && address && (
          <p className="set-llm-note">{llmFill(labels.lanAddress, { address })}</p>
        )}
        {notice && <p className="set-llm-warn">{notice}</p>}
      </div>
    )
  }

  const discovered =
    kind === 'llm' ? (state?.discovered.llm ?? []) : (state?.discovered.image ?? [])
  return (
    <div>
      <label className="set-llm-toggle">
        <input
          type="checkbox"
          checked={checked}
          disabled={busy}
          onChange={(event) => void toggle(event.target.checked)}
        />
        <span>{labels.lanDiscover}</span>
      </label>
      <p className="set-llm-note">
        {kind === 'llm' ? labels.lanDiscoverLlmHint : labels.lanDiscoverImageHint}
      </p>
      {checked && discovered.length === 0 && (
        <p className="set-llm-note">{labels.lanDiscoveredNone}</p>
      )}
      {checked && discovered.length > 0 && (
        <>
          <p className="set-llm-note">
            {kind === 'llm' ? labels.lanDiscoveredLlm : labels.lanDiscoveredImage}
          </p>
          <ul className="set-llm-rows">
            {discovered.map((entry) => (
              <li className="set-llm-rowitem" key={entry.id}>
                <div className="set-llm-rowmain">
                  <span className="set-llm-rowname">{entry.name}</span>
                  <span className="set-llm-rowdesc">
                    {entry.ip}:{entry.port} ·{' '}
                    {kind === 'llm'
                      ? 'alias' in entry
                        ? entry.alias
                        : entry.modelId
                      : 'label' in entry
                        ? entry.label
                        : entry.modelId}
                  </span>
                </div>
              </li>
            ))}
          </ul>
        </>
      )}
      {notice && <p className="set-llm-warn">{notice}</p>}
    </div>
  )
}
