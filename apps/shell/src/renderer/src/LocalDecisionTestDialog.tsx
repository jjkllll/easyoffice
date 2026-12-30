import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { localModelsApi } from './local-models-api'

type DecisionAnswers = Record<
  string,
  {
    choice?: string
    probabilities?: Record<string, number>
    confidence?: number
    noul?: number
  }
>

type DecisionResult = {
  ok: boolean
  detail: string
  elapsedMs: number
  answers?: DecisionAnswers
  usage?: { input_tokens?: number; output_tokens?: number }
}

interface TestStage {
  stage: 'runtime' | 'connect' | 'chat'
  ok: boolean
  detail: string
}

const DEFAULT_TEST_PROMPT =
  '请帮我分析这份季度报告的主要问题，并给出三条改进建议，其中第三条需要结合表格数据。'

function percent(value: number | undefined): string {
  return typeof value === 'number' ? Math.round(value * 100) + '%' : '—'
}

function modeSummary(answers: DecisionAnswers | undefined): string {
  const mode = answers?.mode
  if (!mode) return '无结果'
  if (typeof mode.choice === 'string') {
    return (
      mode.choice +
      (typeof mode.confidence === 'number'
        ? '（置信度 ' + Math.round(mode.confidence * 100) + '%）'
        : '')
    )
  }
  if (mode.probabilities) {
    return Object.entries(mode.probabilities)
      .sort((a, b) => b[1] - a[1])
      .map(([key, value]) => key + ' ' + Math.round(value * 100) + '%')
      .join(' · ')
  }
  return '无结果'
}

/**
 * Simple decision-model tester opened from Settings › 大语言模型 › 本地决策模型 › 测试.
 * Sends the prefilled prompt as the System One state together with the prompt
 * plan questions and shows the probabilities plus elapsed time.
 */
export function LocalDecisionTestDialog({
  modelId,
  onClose,
}: {
  modelId: string
  onClose: () => void
}): React.JSX.Element {
  const [prompt, setPrompt] = useState(DEFAULT_TEST_PROMPT)
  const [busy, setBusy] = useState(false)
  const [elapsed, setElapsed] = useState(0)
  const [stages, setStages] = useState<TestStage[] | null>(null)
  const [result, setResult] = useState<DecisionResult | null>(null)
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
    const text = prompt.trim()
    const bridge = localModelsApi()
    if (!bridge || !text || busy) return
    setBusy(true)
    setNotice('')
    setResult(null)
    setStages(null)
    try {
      const answer = await bridge.test({ modelId, message: text, role: 'decision' })
      setStages(answer.stages)
      setResult(answer.decision ?? null)
      if (!answer.ok) {
        const failed = answer.stages.find((stage) => !stage.ok)
        setNotice(failed?.detail || '决策模型测试未通过')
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
        className="set-video-test-dialog set-llm-test-dialog set-decision-test-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="本地决策模型测试"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="set-video-test-head">
          <div>
            <h3>本地决策模型测试</h3>
            <p className="set-llm-note">
              测试提示词会作为 System One 的 state
              发送，并附带模式判断、是否需要应用规范、是否需要上下文等问题。
            </p>
          </div>
          <button type="button" className="set-video-test-close" disabled={busy} onClick={onClose}>
            关闭
          </button>
        </div>
        <div className="set-video-test-body">
          <div className="set-video-test-field">
            <span>测试提示词</span>
            <textarea
              value={prompt}
              rows={3}
              autoFocus
              disabled={busy}
              placeholder="输入一段用来测试决策模型的提示词"
              onChange={(event) => setPrompt(event.target.value)}
            />
          </div>
          <p className="set-llm-note">
            模型：{modelId}。未运行时发送会自动启动决策运行时，测试结束后会自动停止。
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
                        : '决策'}
                  </span>
                  <span className={`set-llm-badge${stage.ok ? ' ok' : ''}`}>
                    {stage.ok ? '✓' : '✗'}
                  </span>
                  <span className="set-llm-model-verdict">{stage.detail}</span>
                </li>
              ))}
            </ul>
          )}
          {result && (
            <div className="set-video-test-result">
              <div className="set-decision-test-summary">
                <div>
                  <span>运行时间</span>
                  <strong>{(result.elapsedMs / 1000).toFixed(2)} 秒</strong>
                </div>
                <div>
                  <span>结果</span>
                  <strong>{result.ok ? '正常' : '失败'}</strong>
                </div>
                <div>
                  <span>模式判断</span>
                  <strong>{modeSummary(result.answers)}</strong>
                </div>
                <div>
                  <span>需要应用规范</span>
                  <strong>{percent(result.answers?.needAppPrompt?.noul)}</strong>
                </div>
                <div>
                  <span>需要上下文</span>
                  <strong>{percent(result.answers?.needContext?.noul)}</strong>
                </div>
                <div>
                  <span>Token 用量</span>
                  <strong>
                    {result.usage?.input_tokens ?? 0} 输入 · {result.usage?.output_tokens ?? 0} 输出
                  </strong>
                </div>
              </div>
              {result.answers && (
                <pre className="set-llm-log set-llm-test-reply">
                  {JSON.stringify(result.answers, null, 2)}
                </pre>
              )}
            </div>
          )}
          {busy && <p className="set-llm-note">正在测试决策模型… 已用时 {elapsed} 秒</p>}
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
            disabled={busy || !prompt.trim() || !modelId}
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
