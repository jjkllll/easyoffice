import { useEffect, useState } from 'react'
import type { DshPluginInfoView, DshPluginSnapshotView } from '../../shared/home-api'
import type { TFunc } from './locale'

/** Settings → Integrations → DSH plugins: install, enable/disable, configure and remove npm DSH plugins. */
export function DshPluginsSection({ t }: { t: TFunc }) {
  const [snapshot, setSnapshot] = useState<DshPluginSnapshotView | null>(null)
  const [packageSpec, setPackageSpec] = useState('')
  const [manager, setManager] = useState<'npm' | 'pnpm'>('npm')
  const [removeSkills, setRemoveSkills] = useState(true)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const [logs, setLogs] = useState('')
  const [openConfig, setOpenConfig] = useState<string | null>(null)
  const [configDraft, setConfigDraft] = useState('')

  const load = async (): Promise<void> => {
    if (typeof window.aiOffice?.dshPluginsSnapshot !== 'function') return
    try {
      const next = await window.aiOffice.dshPluginsSnapshot()
      setSnapshot(next)
      if (typeof window.aiOffice.dshPluginLogs === 'function') {
        setLogs(await window.aiOffice.dshPluginLogs(12000).catch(() => ''))
      }
    } catch (error) {
      setNotice(error instanceof Error ? error.message : String(error))
    }
  }

  useEffect(() => {
    void load()
    // eslint-disable-next-line react-hooks/exhaustive-deps -- mount-only
  }, [])

  const run = async (work: () => Promise<string | null>): Promise<void> => {
    if (busy) return
    setBusy(true)
    setNotice('')
    try {
      const message = await work()
      if (message) setNotice(message)
      await load()
    } catch (error) {
      setNotice(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(false)
    }
  }

  const install = (spec: string): Promise<void> =>
    run(async () => {
      if (typeof window.aiOffice?.dshPluginInstall !== 'function') return t('setDshPluginsInstallFailed')
      const result = await window.aiOffice.dshPluginInstall({ packageSpec: spec, packageManager: manager })
      if (!result.ok) return `${t('setDshPluginsInstallFailed')}: ${result.error ?? ''}`
      if (result.plugin?.error) return `${t('setDshPluginsInstalledNotice')}: ${result.plugin.error}`
      return t('setDshPluginsInstalledNotice')
    })

  const toggle = (plugin: DshPluginInfoView): Promise<void> =>
    run(async () => {
      const result = await window.aiOffice.dshPluginSetEnabled(plugin.name, plugin.disabled === true)
      return result.ok ? null : result.error ?? t('setDshPluginsInstallFailed')
    })

  const uninstall = (plugin: DshPluginInfoView): Promise<void> => {
    if (!window.confirm(t('setDshPluginsUninstallConfirm', { name: plugin.name }))) return Promise.resolve()
    return run(async () => {
      const result = await window.aiOffice.dshPluginUninstall(plugin.name, manager, removeSkills)
      return result.ok ? null : result.error ?? t('setDshPluginsInstallFailed')
    })
  }

  const openConfigFor = (plugin: DshPluginInfoView): void => {
    if (openConfig === plugin.name) {
      setOpenConfig(null)
      return
    }
    setOpenConfig(plugin.name)
    setConfigDraft(JSON.stringify(plugin.config ?? {}, null, 2))
  }

  const saveConfig = (plugin: DshPluginInfoView): Promise<void> =>
    run(async () => {
      let parsed: unknown
      try {
        parsed = JSON.parse(configDraft)
      } catch {
        return t('setDshPluginsBadJson')
      }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return t('setDshPluginsBadJson')
      const result = await window.aiOffice.dshPluginSetConfig(plugin.name, parsed as Record<string, unknown>)
      if (!result.ok) return result.error ?? t('setDshPluginsInstallFailed')
      setOpenConfig(null)
      return t('setDshPluginsSavedConfig')
    })

  const plugins = snapshot?.plugins ?? []

  return (
    <div className="set-dsh-plugins">
      <div className="set-field-label">{t('setDshPluginsTitle')}</div>
      <div className="set-field-desc">{t('setDshPluginsDesc')}</div>
      <div className="set-dsh-install">
        <input
          value={packageSpec}
          placeholder={t('setDshPluginsInstallPlaceholder')}
          spellCheck={false}
          onChange={(event) => setPackageSpec(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && packageSpec.trim() && !busy) void install(packageSpec.trim())
          }}
        />
        <select
          value={manager}
          aria-label={t('setDshPluginsTitle')}
          onChange={(event) => setManager(event.target.value === 'pnpm' ? 'pnpm' : 'npm')}
        >
          <option value="npm">npm</option>
          <option value="pnpm">pnpm</option>
        </select>
        <button
          type="button"
          className="set-btn"
          disabled={busy || !packageSpec.trim()}
          onClick={() => void install(packageSpec.trim())}
        >
          {t('setDshPluginsInstall')}
        </button>
      </div>
      <label className="set-dsh-check">
        <input
          type="checkbox"
          checked={removeSkills}
          onChange={(event) => setRemoveSkills(event.target.checked)}
        />
        {t('setDshPluginsRemoveSkills')}
      </label>
      {notice && <div className="set-field-desc set-intg-notice">{notice}</div>}
      {plugins.length === 0 ? (
        <div className="set-field-desc">{t('setDshPluginsEmpty')}</div>
      ) : (
        <ul className="set-dsh-list">
          {plugins.map((plugin) => (
            <li key={plugin.name} className="set-dsh-item">
              <div className="set-dsh-head">
                <div className="set-dsh-identity">
                  <code>{plugin.name}</code>
                  <span className="set-dsh-version">@{plugin.version}</span>
                  <span className="set-dsh-state">
                    {plugin.error
                      ? t('setDshPluginsError')
                      : plugin.disabled
                        ? t('setDshPluginsDisabled')
                        : t('setDshPluginsEnabled')}
                  </span>
                </div>
                <div className="set-dsh-actions">
                  <button
                    type="button"
                    className="set-btn"
                    disabled={busy}
                    onClick={() => void toggle(plugin)}
                  >
                    {plugin.disabled ? t('setDshPluginsEnable') : t('setDshPluginsDisable')}
                  </button>
                  <button
                    type="button"
                    className="set-btn"
                    disabled={busy}
                    onClick={() => void install(plugin.name)}
                  >
                    {t('setDshPluginsUpdate')}
                  </button>
                  <button
                    type="button"
                    className="set-btn"
                    disabled={busy}
                    onClick={() => openConfigFor(plugin)}
                  >
                    {t('setDshPluginsConfig')}
                  </button>
                  <button
                    type="button"
                    className="set-btn"
                    disabled={busy}
                    onClick={() => void uninstall(plugin)}
                  >
                    {t('setDshPluginsUninstall')}
                  </button>
                </div>
              </div>
              {plugin.error && <div className="set-field-desc set-dsh-error">{plugin.error}</div>}
              {plugin.tools.length > 0 && (
                <div className="set-dsh-meta">
                  {t('setDshPluginsTools')}: {plugin.tools.map((tool) => tool.name).join(', ')}
                </div>
              )}
              {plugin.skills && plugin.skills.length > 0 && (
                <div className="set-dsh-meta">
                  {t('setDshPluginsSkills')}: {plugin.skills.join(', ')}
                </div>
              )}
              {openConfig === plugin.name && (
                <div className="set-dsh-config">
                  <textarea
                    rows={6}
                    spellCheck={false}
                    value={configDraft}
                    onChange={(event) => setConfigDraft(event.target.value)}
                  />
                  <div className="set-dsh-actions">
                    <button
                      type="button"
                      className="set-btn"
                      disabled={busy}
                      onClick={() => void saveConfig(plugin)}
                    >
                      {t('setDshPluginsSaveConfig')}
                    </button>
                    <button type="button" className="set-btn" onClick={() => setOpenConfig(null)}>
                      {t('cancel')}
                    </button>
                  </div>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      <details className="set-dsh-logs">
        <summary>{t('setDshPluginsLogs')}</summary>
        <pre>{logs || t('setDshPluginsLogsEmpty')}</pre>
      </details>
    </div>
  )
}