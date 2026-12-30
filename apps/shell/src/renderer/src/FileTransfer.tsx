import { useEffect, useMemo, useRef, useState } from 'react'
import type { DragEvent as ReactDragEvent } from 'react'
import qrcode from 'qrcode-generator'
import type {
  TransferShareItem,
  TransferShareScope,
  TransferSnapshot,
} from '../../shared/file-transfer-api'

const EMPTY: TransferSnapshot = {
  running: false,
  urls: [],
  account: { loggedIn: false },
  groups: [],
  contacts: [],
  outbox: [],
  received: [],
  nearby: [],
}
const POLL_MS = 1000

function formatBytes(value: number): string {
  const bytes = Number(value ?? 0)
  if (!Number.isFinite(bytes) || bytes <= 0) return bytes === 0 ? '0 B' : ''
  if (bytes < 1024) return bytes + ' B'
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB'
  if (bytes < 1024 * 1024 * 1024) return (bytes / 1024 / 1024).toFixed(2) + ' MB'
  return (bytes / 1024 / 1024 / 1024).toFixed(2) + ' GB'
}

function formatClock(ms: number): string {
  if (!ms) return ''
  const date = new Date(ms)
  if (Number.isNaN(date.getTime())) return ''
  return date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit' })
}

function hasFiles(event: ReactDragEvent): boolean {
  return event.dataTransfer.types.includes('Files')
}

export function FileTransfer(): React.JSX.Element {
  const [state, setState] = useState<TransferSnapshot>(EMPTY)
  const [ready, setReady] = useState(false)
  const [starting, setStarting] = useState(true)
  const [dragOver, setDragOver] = useState(false)
  const [copiedUrl, setCopiedUrl] = useState('')
  const [scopeKey, setScopeKey] = useState('lan')
  const [downloading, setDownloading] = useState<Set<string>>(new Set())
  const [message, setMessage] = useState<{ text: string; error: boolean } | null>(null)
  const copyTimerRef = useRef<number | null>(null)

  useEffect(() => {
    let cancelled = false
    setStarting(true)
    void window.aiOffice
      .startFileTransfer()
      .then((next) => {
        if (cancelled) return
        setState(next)
        setReady(true)
        setStarting(false)
      })
      .catch((err: unknown) => {
        if (cancelled) return
        setState({
          ...EMPTY,
          error: String((err as Error)?.message ?? err),
        })
        setReady(true)
        setStarting(false)
      })
    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    if (!ready) return
    let cancelled = false
    const timer = window.setInterval(() => {
      void window.aiOffice
        .getFileTransferState()
        .then((next) => {
          if (!cancelled) setState(next)
        })
        .catch(() => undefined)
    }, POLL_MS)
    return () => {
      cancelled = true
      window.clearInterval(timer)
    }
  }, [ready])

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current)
    }
  }, [])

  // keep the chosen scope valid when groups sync in/out
  useEffect(() => {
    if (scopeKey === 'lan') return
    if (scopeKey === 'contacts') {
      if (!state.account.loggedIn) setScopeKey('lan')
      return
    }
    const groupId = scopeKey.slice('group:'.length)
    if (!state.groups.some((group) => group.id === groupId)) setScopeKey('lan')
  }, [scopeKey, state.groups, state.account.loggedIn])

  const scope = useMemo<TransferShareScope>(() => {
    if (scopeKey === 'contacts') return { kind: 'contacts' }
    if (scopeKey.startsWith('group:')) {
      return { kind: 'group', groupId: scopeKey.slice('group:'.length) }
    }
    return { kind: 'lan' }
  }, [scopeKey])

  const primaryUrl = state.primaryUrl ?? ''
  const qrSvg = useMemo(() => {
    if (!primaryUrl) return ''
    try {
      const qr = qrcode(0, 'M')
      qr.addData(primaryUrl)
      qr.make()
      return qr.createSvgTag({ cellSize: 4, margin: 2, scalable: true })
    } catch {
      return ''
    }
  }, [primaryUrl])

  const copyUrl = (url: string) => {
    navigator.clipboard
      ?.writeText(url)
      .then(() => {
        setCopiedUrl(url)
        if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current)
        copyTimerRef.current = window.setTimeout(() => setCopiedUrl(''), 1500)
      })
      .catch(() => undefined)
  }

  const pickFiles = () => {
    void window.aiOffice.pickFileTransferFiles(scope).then(setState)
  }

  const removeOutbox = (id: string) => {
    void window.aiOffice.removeFileTransferOutbox(id).then(setState)
  }

  const openReceiveDir = () => {
    void window.aiOffice.openFileTransferDir()
  }

  const revealReceived = (id: string) => {
    void window.aiOffice.revealFileTransferReceived(id)
  }

  const refreshAccount = () => {
    void window.aiOffice
      .refreshFileTransferAccount()
      .then(setState)
      .catch(() => undefined)
  }

  const downloadShare = (nodeId: string, share: TransferShareItem) => {
    const key = nodeId + ':' + share.id
    if (downloading.has(key)) return
    setDownloading((prev) => new Set(prev).add(key))
    setMessage(null)
    void window.aiOffice
      .downloadFileTransferShare(nodeId, share.id)
      .then((result) => {
        setMessage({ text: result.message, error: !result.ok })
      })
      .finally(() => {
        setDownloading((prev) => {
          const next = new Set(prev)
          next.delete(key)
          return next
        })
      })
  }

  const onDragEnter = (event: ReactDragEvent<HTMLDivElement>) => {
    if (!hasFiles(event)) return
    event.preventDefault()
    event.stopPropagation()
    setDragOver(true)
  }

  const onDragOver = (event: ReactDragEvent<HTMLDivElement>) => {
    if (!hasFiles(event)) return
    event.preventDefault()
    event.stopPropagation()
    event.dataTransfer.dropEffect = 'copy'
    if (!dragOver) setDragOver(true)
  }

  const onDragLeave = (event: ReactDragEvent<HTMLDivElement>) => {
    if (!hasFiles(event)) return
    if (event.currentTarget.contains(event.relatedTarget as Node | null)) return
    setDragOver(false)
  }

  const onDrop = (event: ReactDragEvent<HTMLDivElement>) => {
    if (!hasFiles(event)) return
    event.preventDefault()
    event.stopPropagation()
    setDragOver(false)
    const paths = Array.from(event.dataTransfer.files)
      .map((file) => window.aiOffice.pathForFile(file))
      .filter(Boolean)
    if (paths.length === 0) return
    void window.aiOffice.addFileTransferPaths(paths, scope).then(setState)
  }

  const scopeBadge = (share: TransferShareItem): string => {
    if (share.scope === 'group') {
      return '工作组：' + (share.groupName || '未知工作组')
    }
    if (share.scope === 'contact') return '联系人可见'
    return '局域网可见'
  }

  return (
    <div
      className={'file-transfer-page' + (dragOver ? ' drop-target' : '')}
      onDragEnter={onDragEnter}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
    >
      <header className="file-transfer-head">
        <div>
          <h1 className="file-transfer-title">文件传输</h1>
          <p className="file-transfer-sub">
            局域网默认可信：共享的文件会立即出现在附近设备的共享列表和手机访问页里。工作组由官网登录设定，登录后自动同步。
          </p>
        </div>
        <button className="file-transfer-btn" onClick={openReceiveDir} disabled={!state.receiveDir}>
          打开接收文件夹
        </button>
      </header>

      <div className="file-transfer-account">
        {state.account.loggedIn ? (
          <span>
            官网账号：<strong>{state.account.email || '已登录'}</strong>
            {state.groups.length > 0
              ? ' · 工作组：' + state.groups.map((group) => group.name).join('、')
              : ' · 还没有加入工作组'}
          </span>
        ) : (
          <span>未登录官网账号：仅局域网共享可用；在「云文件」登录后可共享到工作组。</span>
        )}
        <button className="file-transfer-btn small" onClick={refreshAccount}>
          刷新账号
        </button>
      </div>

      {starting && !ready && <p className="file-transfer-message">正在启动局域网共享…</p>}
      {state.error && <p className="file-transfer-message error">{state.error}</p>}
      {message && (
        <p className={'file-transfer-message' + (message.error ? ' error' : '')}>{message.text}</p>
      )}
      {ready && !state.running && !starting && !state.error && (
        <p className="file-transfer-message error">
          共享服务未启动，请关闭后重新打开文件传输面板。
        </p>
      )}

      {state.running && (
        <>
          <section className="file-transfer-connect">
            <div className="file-transfer-qr">
              {qrSvg ? (
                <div className="file-transfer-qr-svg" dangerouslySetInnerHTML={{ __html: qrSvg }} />
              ) : (
                <span className="file-transfer-qr-missing">二维码不可用</span>
              )}
            </div>
            <div className="file-transfer-connect-info">
              <h2>手机 / 其他设备访问</h2>
              {primaryUrl ? (
                <>
                  <p className="file-transfer-hint">
                    扫码打开本机页面，可下载这里共享的文件，也可以把手机上的文件传回电脑。
                  </p>
                  <ul className="file-transfer-urls">
                    {state.urls.map((url) => (
                      <li key={url}>
                        <code>{url}</code>
                        <button className="file-transfer-btn small" onClick={() => copyUrl(url)}>
                          {copiedUrl === url ? '已复制' : '复制'}
                        </button>
                      </li>
                    ))}
                  </ul>
                </>
              ) : (
                <p className="file-transfer-warning">
                  未检测到局域网地址。请先连接 Wi-Fi 或网线，再关闭并重新打开本面板。
                </p>
              )}
              <p className="file-transfer-hint">
                首次启动若系统弹出防火墙提示，请选择允许“专用网络”。访客 Wi-Fi
                或开启了设备隔离的网络可能无法互访。
              </p>
            </div>
          </section>

          <section className="file-transfer-section">
            <div className="file-transfer-section-head">
              <h2>共享本机文件</h2>
              <div className="file-transfer-actions">
                <select
                  className="file-transfer-select"
                  value={scopeKey}
                  onChange={(event) => setScopeKey(event.target.value)}
                  aria-label="共享范围"
                >
                  <option value="lan">局域网内所有人可见</option>
                  {state.account.loggedIn && (
                    <option value="contacts">联系人可见（所有联系人）</option>
                  )}
                  {state.groups.map((group) => (
                    <option key={group.id} value={'group:' + group.id}>
                      {'工作组：' + group.name + (group.lanVisible ? '（同时局域网可见）' : '')}
                    </option>
                  ))}
                </select>
                <button className="file-transfer-btn primary" onClick={pickFiles}>
                  选择文件
                </button>
              </div>
            </div>
            <div
              className={'file-transfer-dropzone' + (dragOver ? ' active' : '')}
              aria-hidden="true"
            >
              把文件拖到这里，松开即按上面选择的范围共享；其他局域网设备会立即在“附近共享”里看到。
            </div>
            {state.outbox.length > 0 ? (
              <ul className="file-transfer-list">
                {state.outbox.map((item) => (
                  <li key={item.id} className="file-transfer-row">
                    <div className="file-transfer-row-main">
                      <span className="file-transfer-name">{item.name}</span>
                      <span className="file-transfer-meta">
                        {formatBytes(item.size)} · {scopeBadge(item)} ·{' '}
                        {item.downloadCount > 0
                          ? '已被下载 ' +
                            item.downloadCount +
                            ' 次' +
                            (item.downloadedAt ? ' · ' + formatClock(item.downloadedAt) : '')
                          : '等待访问'}
                      </span>
                    </div>
                    <button
                      className="file-transfer-btn small"
                      onClick={() => removeOutbox(item.id)}
                    >
                      取消共享
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="file-transfer-empty">还没有共享文件</p>
            )}
          </section>

          <section className="file-transfer-section">
            <div className="file-transfer-section-head">
              <h2>附近共享</h2>
              <span className="file-transfer-path">
                {state.nearby.length > 0 ? state.nearby.length + ' 台设备' : ''}
              </span>
            </div>
            {state.nearby.length > 0 ? (
              <div className="file-transfer-peers">
                {state.nearby.map((peer) => (
                  <div key={peer.nodeId} className="file-transfer-peer">
                    <div className="file-transfer-peer-head">
                      <strong>{peer.name}</strong>
                      <span className="file-transfer-meta">{peer.address}</span>
                    </div>
                    {peer.shares.length > 0 ? (
                      <ul className="file-transfer-list">
                        {peer.shares.map((share) => {
                          const key = peer.nodeId + ':' + share.id
                          const busy = downloading.has(key)
                          return (
                            <li key={share.id} className="file-transfer-row">
                              <div className="file-transfer-row-main">
                                <span className="file-transfer-name">{share.name}</span>
                                <span className="file-transfer-meta">
                                  {formatBytes(share.size)} · {scopeBadge(share)}
                                </span>
                              </div>
                              <button
                                className="file-transfer-btn small primary"
                                disabled={busy}
                                onClick={() => downloadShare(peer.nodeId, share)}
                              >
                                {busy ? '下载中…' : '下载'}
                              </button>
                            </li>
                          )
                        })}
                      </ul>
                    ) : (
                      <p className="file-transfer-empty">该设备当前没有对你可见的共享文件</p>
                    )}
                  </div>
                ))}
              </div>
            ) : (
              <p className="file-transfer-empty">
                没有发现其他设备的共享。确保处于同一
                Wi-Fi/局域网、防火墙允许“专用网络”，并确认对方已打开本面板。
              </p>
            )}
          </section>

          <section className="file-transfer-section">
            <div className="file-transfer-section-head">
              <h2>接收文件</h2>
              {state.receiveDir && <span className="file-transfer-path">{state.receiveDir}</span>}
            </div>
            {state.received.length > 0 ? (
              <ul className="file-transfer-list">
                {state.received.map((item) => (
                  <li key={item.id} className="file-transfer-row">
                    <div className="file-transfer-row-main">
                      <span className="file-transfer-name">{item.name}</span>
                      <span className="file-transfer-meta">
                        {formatBytes(item.size)} · {formatClock(item.receivedAt)}
                      </span>
                    </div>
                    <button
                      className="file-transfer-btn small"
                      onClick={() => revealReceived(item.id)}
                    >
                      在文件夹中显示
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="file-transfer-empty">
                手机通过访问页上传、或从附近共享下载的文件会出现在这里。
              </p>
            )}
          </section>
        </>
      )}
    </div>
  )
}
