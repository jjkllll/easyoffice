import { useEffect, useState } from 'react'
import type { TFunc } from './locale'

/** Switch for run_local_command (on by default; every call still asks). */
export function LocalCommandSetting({ t }: { t: TFunc }) {
  const [enabled, setEnabled] = useState<boolean | null>(null)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')

  useEffect(() => {
    let alive = true
    void window.aiOffice
      ?.getAssistantSettings?.()
      .then((settings) => {
        if (alive) setEnabled(settings?.allowLocalCommand === true)
      })
      .catch(() => {
        if (alive) setEnabled(false)
      })
    return () => {
      alive = false
    }
  }, [])

  const toggle = async (): Promise<void> => {
    if (busy || enabled === null) return
    setBusy(true)
    setNotice('')
    try {
      const next = !enabled
      const saved = await window.aiOffice.setAssistantSettings({ allowLocalCommand: next })
      setEnabled(saved?.allowLocalCommand === true)
    } catch (error) {
      setNotice(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="set-field">
      <div className="set-field-text">
        <div className="set-field-label">{t('setLocalCmdTitle')}</div>
        <div className="set-field-desc">{t('setLocalCmdDesc')}</div>
        {notice && <div className="set-field-desc set-intg-notice">{notice}</div>}
      </div>
      <button
        className="set-btn"
        disabled={busy || enabled === null}
        aria-pressed={enabled === true}
        onClick={() => void toggle()}
      >
        {enabled === true ? t('setLocalCmdOn') : t('setLocalCmdOff')}
      </button>
    </div>
  )
}