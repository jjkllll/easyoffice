import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { localModelsApi } from './local-models-api'

interface TestStage {
  stage: 'runtime' | 'connect' | 'chat'
  ok: boolean
  detail: string
}

/**
 * Simple local LLM chat tester opened from Settings › 大语言模型 › 本地模型 › 测试.
 * Sends the entered message only (no system prompt) so it proves the model
 * itself answers normally.
 */
export function LocalLlmTestDialog({
  modelId,
  onClose,
}: {
  modelId: string
  onClose: () => void
}): React.JSX.Element {
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const [elapsed, setElapsed] = useState(0)
  const [reply, setReply] = useState('')
  const [stages, setStages] = useState<TestStage[] | null>(null)
  const [notice, setNotice] = useState('')
  const busyRef = useRef(false)
  busyRef.current = busy

  useEffect(() => {
    if (!busy) {
      setElapsed(0)
      return
    }
    const started = Date.now()
    setElapsed(0)
    const timer = window.setInterval(() => {
      setElapsed(Math.floor((Date.now() - started) / 1000))
    }, 1000)
    return () => window.clearInterval(timer)
  }, [busy])

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && !busyRef.current) {
        event.preventDefault()
        onClose()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const send = async (): Promise<void> => {
    const text = message.trim()
    const bridge = localModelsApi()
    if (!bridge || !text || busy) return
    setBusy(true)
    setNotice('')
    setReply('')
    setStages(null)
    try {
      const result = await bridge.test({ modelId, message: text })
      setStages(result.stages)
      setReply(result.reply ?? '')
      if (!result.ok && !result.reply) {
        const failed = result.stages.find((stage) => !stage.ok)
        setNotice(failed?.detail || '模型测试未通过')
      }
    } catch (error) {
      setNotice(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(false)
    }
  }

  return createPortal(
    <div
      className="set-video-test-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !busy) onClose()
      }}
    >
      <div
        className="set-video-test-dialog set-llm-test-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="本地模型测试"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="set-video-test-head">
          <div>
            <h3>本地模型测试</h3>
            <p className="set-llm-note">
              输入一条消息测试模型是否正常回复。只发送你输入的内容，不附加系统提示词。
            </p>
          </div>
          <button type="button" className="set-video-test-close" disabled={busy} onClick={onClose}>
            关闭
          </button>
        </div>
        <div className="set-video-test-body">
          <div className="set-video-test-field">
            <span>输入信息</span>
            <textarea
              value={message}
              rows={3}
              autoFocus
              disabled={busy}
              placeholder="例如：用一句话介绍你自己"
              onChange={(event) => setMessage(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
                  event.preventDefault()
                  void send()
                }
              }}
            />
          </div>
          <p className="set-llm-note">
            模型：{modelId}。未运行时发送会自动启动运行时，测试结束后会自动停止。
          </p>
          {stages && (
            <ul className="set-llm-models">
              {stages.map((stage) => (
                <li key={stage.stage} className="set-llm-model">
                  <span className="set-llm-model-name">
                    {stage.stage === 'runtime'
                      ? '运行环境'
                      : stage.stage === 'connect'
                        ? '连接'
                        : '对话'}
                  </span>
                  <span className={`set-llm-badge${stage.ok ? ' ok' : ''}`}>
                    {stage.ok ? '✓' : '✗'}
                  </span>
                  <span className="set-llm-model-verdict">{stage.detail}</span>
                </li>
              ))}
            </ul>
          )}
          {reply && (
            <div className="set-video-test-result">
              <span className="set-llm-test-reply-title">模型回复</span>
              <pre className="set-llm-log set-llm-test-reply">{reply}</pre>
            </div>
          )}
          {busy && <p className="set-llm-note">正在测试模型… 已用时 {elapsed} 秒</p>}
          {notice && (
            <p className="set-video-test-error" role="alert">
              {notice}
            </p>
          )}
        </div>
        <div className="set-video-test-footer">
          <button type="button" className="set-video-test-close" disabled={busy} onClick={onClose}>
            取消
          </button>
          <button
            type="button"
            className="set-btn primary"
            disabled={busy || !message.trim() || !modelId}
            onClick={() => void send()}
          >
            {busy ? '测试中…' : '发送测试'}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  )
}
