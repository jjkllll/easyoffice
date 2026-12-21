import { useEffect, useMemo, useRef, useState } from 'react'
import type { DragEvent as ReactDragEvent } from 'react'
import qrcode from 'qrcode-generator'
import type { TransferSnapshot } from '../../shared/file-transfer-api'

const EMPTY: TransferSnapshot = { running: false, urls: [], outbox: [], received: [] }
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
        setState({ ...EMPTY, error: String((err as Error)?.message ?? err) })
        setReady(true)
        setStarting(false)
      })
    return () => {
      cancelled = true
      void window.aiOffice.stopFileTransfer()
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
    void window.aiOffice.pickFileTransferFiles().then(setState)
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
    void window.aiOffice.addFileTransferPaths(paths).then(setState)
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
            手机连接同一 Wi-Fi 后扫码打开传输页，或把文件拖进本窗口直接发送到手机。
          </p>
        </div>
        <button className="file-transfer-btn" onClick={openReceiveDir} disabled={!state.receiveDir}>
          打开接收文件夹
        </button>
      </header>

      {starting && !ready && <p className="file-transfer-message">正在启动局域网传输…</p>}
      {state.error && <p className="file-transfer-message error">{state.error}</p>}
      {ready && !state.running && !starting && !state.error && (
        <p className="file-transfer-message error">
          传输服务未启动，请关闭后重新打开文件传输面板。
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
              <h2>手机扫码连接</h2>
              {primaryUrl ? (
                <>
                  <p className="file-transfer-hint">
                    用手机相机或浏览器扫描二维码，页面打开后即可与这个窗口互传文件。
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
                或开启了设备隔离的网络可能无法直连。
              </p>
            </div>
          </section>

          <section className="file-transfer-section">
            <div className="file-transfer-section-head">
              <h2>发送到手机</h2>
              <button className="file-transfer-btn primary" onClick={pickFiles}>
                选择文件
              </button>
            </div>
            <div
              className={'file-transfer-dropzone' + (dragOver ? ' active' : '')}
              aria-hidden="true"
            >
              把文件拖到这里，松开即发送；文件会立刻出现在手机页面上。
            </div>
            {state.outbox.length > 0 ? (
              <ul className="file-transfer-list">
                {state.outbox.map((item) => (
                  <li key={item.id} className="file-transfer-row">
                    <div className="file-transfer-row-main">
                      <span className="file-transfer-name">{item.name}</span>
                      <span className="file-transfer-meta">
                        {formatBytes(item.size)} ·{' '}
                        {item.downloadCount > 0
                          ? '手机已下载' +
                            (item.downloadedAt ? ' · ' + formatClock(item.downloadedAt) : '')
                          : '等待手机下载'}
                      </span>
                    </div>
                    <button
                      className="file-transfer-btn small"
                      onClick={() => removeOutbox(item.id)}
                    >
                      移除
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="file-transfer-empty">还没有要发送的文件</p>
            )}
          </section>

          <section className="file-transfer-section">
            <div className="file-transfer-section-head">
              <h2>手机传来的文件</h2>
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
                手机在传输页选择文件后，会上传到这里并保存到接收文件夹。
              </p>
            )}
          </section>
        </>
      )}
    </div>
  )
}
