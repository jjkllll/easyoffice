import { useCallback, useEffect, useState } from 'react'
import type { McpServerConfigView, McpSnapshotView } from '../../shared/home-api'
import type { TFunc } from './locale'

/** User-configured external MCP servers the home AI assistant can call as tools. */
export function McpToolsSection({ t }: { t: TFunc }) {
  const [servers, setServers] = useState<McpServerConfigView[]>([])
  const [snapshot, setSnapshot] = useState<McpSnapshotView | null>(null)
  const [draft, setDraft] = useState('[]')
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)

  const refresh = useCallback(async () => {
    const api = window.aiOffice
    if (typeof api?.mcpSnapshot !== 'function') return
    try {
      const [config, snap] = await Promise.all([
        api.mcpGetConfig().catch(() => ({ servers: [] as McpServerConfigView[] })),
        api.mcpSnapshot().catch(() => ({ servers: [], tools: [] }) as McpSnapshotView),
      ])
      const list = Array.isArray(config?.servers) ? config.servers : []
      setServers(list)
      setDraft(JSON.stringify(list, null, 2))
      setSnapshot(snap)
    } catch (error) {
      setNotice(error instanceof Error ? error.message : String(error))
    }
  }, [])

  useEffect(() => {
    void refresh()
  }, [refresh])

  const save = async () => {
    if (busy || typeof window.aiOffice?.mcpSaveConfig !== 'function') return
    setBusy(true)
    setNotice('')
    try {
      let parsed: unknown
      try {
        parsed = JSON.parse(draft)
      } catch {
        setNotice(t('setMcpToolsBadJson'))
        return
      }
      const result = await window.aiOffice.mcpSaveConfig(parsed)
      if (!result.ok) {
        setNotice(result.error ?? 'save failed')
        return
      }
      setNotice(t('setMcpToolsSaved'))
      await refresh()
    } finally {
      setBusy(false)
    }
  }

  const reload = async () => {
    if (busy || typeof window.aiOffice?.mcpRefresh !== 'function') return
    setBusy(true)
    try {
      setSnapshot(await window.aiOffice.mcpRefresh())
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="set-field-stack">
      <div className="set-field-label">{t('setMcpToolsTitle')}</div>
      <div className="set-field-desc">{t('setMcpToolsDesc')}</div>
      <textarea
        className="set-intg-mcp-config"
        value={draft}
        rows={8}
        spellCheck={false}
        onChange={(event) => setDraft(event.target.value)}
      />
      <div className="set-intg-actions">
        <button className="set-btn" disabled={busy} onClick={() => void save()}>
          {t('setMcpToolsSave')}
        </button>
        <button className="set-btn" disabled={busy} onClick={() => void reload()}>
          {t('setMcpToolsReload')}
        </button>
      </div>
      {notice && <div className="set-field-desc">{notice}</div>}
      {snapshot && snapshot.servers.length > 0 && (
        <div className="set-field-desc">
          {snapshot.servers
            .map((server) =>
              server.connected
                ? `${server.name}: ${server.toolCount} ${t('setMcpToolsCount')}`
                : `${server.name}: ${server.error ?? t('setMcpToolsDisconnected')}`,
            )
            .join(' · ')}
        </div>
      )}
      {snapshot && snapshot.tools.length > 0 && (
        <ul className="set-intg-mcp-tools">
          {snapshot.tools.map((tool) => (
            <li key={tool.name}>
              <code>{tool.name}</code>
              {tool.description ? ` — ${tool.description}` : ''}
            </li>
          ))}
        </ul>
      )}
      {servers.length === 0 && <div className="set-field-desc">{t('setMcpToolsEmpty')}</div>}
    </div>
  )
}