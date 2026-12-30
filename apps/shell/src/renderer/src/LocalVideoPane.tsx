import { useCallback, useEffect, useState } from 'react'
import { localModelsApi } from './local-models-api'
import { LocalVideoTestDialog } from './LocalVideoTestDialog'
import type {
  LocalVideoDownloadProgress,
  LocalVideoSelfCheck,
  LocalVideoState,
} from '../../shared/local-video-api'

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(2)} GB`
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MB`
  return `${Math.round(bytes / 1024)} KB`
}

function statusLabel(file: { installed: boolean; source: string } | undefined): string {
  if (!file) return '未选择'
  if (file.installed) return '已安装'
  return file.source === 'catalog' ? '未下载' : '文件缺失'
}

export function LocalVideoPane(): React.JSX.Element {
  const [state, setState] = useState<LocalVideoState | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [check, setCheck] = useState<LocalVideoSelfCheck | null>(null)
  const [progress, setProgress] = useState<LocalVideoDownloadProgress | null>(null)
  const [loading, setLoading] = useState(true)
  const [testOpen, setTestOpen] = useState(false)

  const load = useCallback(async (): Promise<void> => {
    const bridge = localModelsApi()
    if (!bridge?.videoState) {
      setLoading(false)
      return
    }
    try {
      setState(await bridge.videoState())
    } catch (error) {
      setNotice(error instanceof Error ? error.message : String(error))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load()
    const bridge = localModelsApi()
    const offChanged = bridge?.onVideoChanged?.(() => void load())
    const offProgress = bridge?.onVideoDownloadProgress?.((event) => {
      setProgress(event)
      if (event.phase === 'error') setNotice(event.error ?? '下载失败')
      if (event.phase === 'done') void load()
    })
    return () => {
      offChanged?.()
      offProgress?.()
    }
  }, [load])

  const run = async (label: string, action: () => Promise<unknown>): Promise<void> => {
    const bridge = localModelsApi()
    if (!bridge) return
    setBusy(label)
    setNotice(null)
    try {
      const result = await action()
      if (result && typeof result === 'object' && 'slots' in result) {
        setState(result as LocalVideoState)
      } else {
        await load()
      }
    } catch (error) {
      setNotice(error instanceof Error ? error.message : String(error))
      await load()
    } finally {
      setBusy(null)
    }
  }

  const bridge = localModelsApi()
  const runtime = state?.runtime

  return (
    <div className="set-llm-section set-video-pane">
      <div className="set-pane-head">
        <h3 className="set-pane-title">本地视频模型</h3>
        <div className="set-pane-actions">
          <button
            className="set-btn"
            disabled={!state || loading}
            onClick={() => setTestOpen(true)}
          >
            测试
          </button>
          <button className="set-btn" disabled={loading || !!busy} onClick={() => void load()}>
            刷新
          </button>
          <button
            className="set-btn"
            disabled={!!busy || !bridge?.videoSelfCheck}
            onClick={() =>
              void run('self-check', async () => {
                const result = await localModelsApi()!.videoSelfCheck()
                setCheck(result)
                if (result.runtime) await load()
              })
            }
          >
            {busy === 'self-check' ? '自检中…' : '运行时自检'}
          </button>
          <button
            className="set-btn"
            disabled={!!busy || runtime?.running === true}
            onClick={() =>
              void run('start', async () => setState(await bridge!.videoRuntimeStart()))
            }
          >
            启动运行时
          </button>
          <button
            className="set-btn"
            disabled={!!busy || runtime?.running !== true}
            onClick={() => void run('stop', async () => setState(await bridge!.videoRuntimeStop()))}
          >
            停止运行时
          </button>
        </div>
      </div>

      {testOpen && state && (
        <LocalVideoTestDialog state={state} onClose={() => setTestOpen(false)} />
      )}

      <div className="set-field-desc set-ai-note">
        使用随包 sd-server 的 MiniMax H3 视频 recipe。默认推荐档为 FL2VA
        量化组合；每个组件都可以单独下载、从本地导入或更换，LoRA 可单独导入并在生成界面选择。
      </div>
      {notice && (
        <p className="set-llm-note" role="alert" style={{ color: 'var(--color-error)' }}>
          {notice}
        </p>
      )}

      {runtime && (
        <section className="set-llm-card">
          <div className="set-llm-card-head">
            <h3>本地视频运行时</h3>
            <span className="set-field-desc">
              {runtime.available
                ? `sd-server · ${runtime.version || runtime.backend}`
                : 'sd-server 不可用'}
            </span>
          </div>
          <div className="set-llm-row">
            <span className="set-llm-rowname">运行状态</span>
            <span className="set-llm-rowdesc">
              {runtime.running
                ? `运行中（端口 ${runtime.port}，${runtime.backend}）`
                : '未启动（启动视频模型时会先停止本地图片运行时以避免内存竞争）'}
            </span>
          </div>
          <div className="set-llm-row">
            <span className="set-llm-rowname">设备</span>
            <span className="set-llm-rowdesc">
              {runtime.gpuDevice ||
                (runtime.devices.length
                  ? runtime.devices.map((d) => `${d.kind} · ${d.description}`).join(' / ')
                  : '未检测到设备')}
            </span>
          </div>
          <div className="set-llm-row">
            <span className="set-llm-rowname">H3 recipe</span>
            <span className="set-llm-rowdesc">
              {runtime.recipeSupported === null
                ? '尚未检测，请点击“运行时自检”'
                : runtime.recipeSupported
                  ? `支持：${runtime.recipes.filter((id) => id.startsWith('minimax-h3-')).join(', ') || 'MiniMax H3'}`
                  : '当前运行时未检测到 MiniMax H3 recipe'}
            </span>
          </div>
          {runtime.logTail.length > 0 && (
            <details>
              <summary className="set-llm-note">最近运行日志</summary>
              <pre
                className="set-llm-note"
                style={{ maxHeight: 140, overflow: 'auto', whiteSpace: 'pre-wrap' }}
              >
                {runtime.logTail.join('\n')}
              </pre>
            </details>
          )}
        </section>
      )}

      {check && (
        <section className="set-llm-card">
          <div className="set-llm-card-head">
            <h3>自检结果</h3>
            <span className="set-field-desc">{check.ok ? '全部通过' : '存在未通过项'}</span>
          </div>
          {check.checks.map((item) => (
            <div className="set-llm-row" key={item.id}>
              <span className="set-llm-rowname">
                {item.ok ? '✓' : '✗'} {item.label}
              </span>
              <span className="set-llm-rowdesc">{item.detail}</span>
            </div>
          ))}
        </section>
      )}

      {state && (
        <>
          <section className="set-llm-card">
            <div className="set-llm-card-head">
              <h3>默认推荐档 · MiniMax H3 FL2VA（量化）</h3>
              <span className="set-field-desc">{formatBytes(state.recommended.totalBytes)}</span>
            </div>
            <p className="set-llm-note">
              推荐组件：FL2VA 主模型 Q4_K、Qwen3-VL 32B 文本编码器 Q2_K_M、Video VAE FP16、Audio VAE
              FP32。可单独替换任意组件；缺失文件不会阻止保存配置，但会阻止生成。
            </p>
            <div className="set-btn-row">
              <button
                className="set-btn primary"
                disabled={!!busy || progress?.phase === 'download'}
                onClick={() =>
                  void run('download-recommended', async () =>
                    setState(await bridge!.downloadRecommendedVideo()),
                  )
                }
              >
                {busy === 'download-recommended' ? '下载中…' : '下载推荐档缺失文件'}
              </button>
              <button
                className="set-btn"
                disabled={!!busy}
                onClick={() =>
                  void run('reset-recommended', async () =>
                    setState(await bridge!.resetRecommendedVideoConfig()),
                  )
                }
              >
                恢复推荐配置
              </button>
              {progress?.phase === 'download' && (
                <button
                  className="set-btn danger"
                  onClick={() => void bridge?.cancelVideoDownload()}
                >
                  取消下载
                </button>
              )}
            </div>
            {progress && (progress.phase === 'download' || progress.phase === 'verifying') && (
              <p className="set-llm-note">
                {progress.fileName ? `${progress.fileName}：` : ''}
                {formatBytes(progress.received)} / {formatBytes(progress.total)}
                {`（${Math.min(100, Math.round((progress.received / Math.max(1, progress.total)) * 100))}%）`}
              </p>
            )}
          </section>

          <section className="set-llm-card">
            <div className="set-llm-card-head">
              <h3>视频 recipe</h3>
            </div>
            <div className="set-subtabs" role="tablist" aria-label="视频 recipe">
              {state.recipes.map((recipe) => (
                <button
                  key={recipe.id}
                  type="button"
                  role="tab"
                  aria-selected={state.config.recipe === recipe.id}
                  className={`set-subtab${state.config.recipe === recipe.id ? ' is-on' : ''}`}
                  disabled={!!busy}
                  onClick={() =>
                    void run('recipe', async () =>
                      setState(await bridge!.setVideoRecipe(recipe.id)),
                    )
                  }
                >
                  {recipe.name}
                </button>
              ))}
            </div>
            <p className="set-llm-note">
              {state.recipes.find((item) => item.id === state.config.recipe)?.description}
            </p>
          </section>

          <section className="set-llm-card">
            <div className="set-llm-card-head">
              <h3>模型组件</h3>
              <span className="set-field-desc">
                {state.ready ? '必选组件已就绪' : state.missing.join('；')}
              </span>
            </div>
            {state.slots.map((slot) => {
              const selected = slot.files.find((file) => file.id === slot.selectedFileId)
              const catalogSelected = selected?.source === 'catalog' && selected.componentId
              return (
                <div className="set-llm-rowitem" key={slot.id}>
                  <div className="set-llm-rowmain">
                    <span className="set-llm-rowname">
                      {slot.label}
                      {slot.required ? ' *' : ''}
                    </span>
                    <span className="set-llm-rowdesc">
                      {slot.description} 当前：{selected?.label ?? '未选择'}（
                      {statusLabel(selected)}）
                    </span>
                  </div>
                  <div className="set-llm-rowactions">
                    <select
                      className="set-llm-select"
                      aria-label={slot.label}
                      value={slot.selectedFileId ?? ''}
                      disabled={!!busy}
                      onChange={(event) =>
                        void run('select', async () =>
                          setState(await bridge!.selectVideoComponent(slot.id, event.target.value)),
                        )
                      }
                    >
                      <option value="">未选择</option>
                      {slot.files.map((file) => (
                        <option key={file.id} value={file.id}>
                          {file.label} · {formatBytes(file.sizeBytes)} ·{' '}
                          {file.installed ? '已安装' : '未安装'}
                        </option>
                      ))}
                    </select>
                    {catalogSelected && !selected?.installed && (
                      <button
                        className="set-btn primary"
                        disabled={!!busy}
                        onClick={() =>
                          void run('download', async () =>
                            setState(
                              await bridge!.downloadVideoComponent(slot.id, selected!.componentId!),
                            ),
                          )
                        }
                      >
                        下载
                      </button>
                    )}
                    <button
                      className="set-btn"
                      disabled={!!busy}
                      onClick={() =>
                        void run('import', async () =>
                          setState(await bridge!.importVideoComponent(slot.id)),
                        )
                      }
                    >
                      从本地导入…
                    </button>
                    {slot.selectedFileId && (
                      <button
                        className="set-btn danger"
                        disabled={!!busy}
                        onClick={() => {
                          if (!window.confirm('移除当前选中的组件文件？')) return
                          void run('remove', async () =>
                            setState(await bridge!.removeVideoFile(slot.selectedFileId!)),
                          )
                        }}
                      >
                        移除
                      </button>
                    )}
                  </div>
                </div>
              )
            })}
          </section>

          <section className="set-llm-card">
            <div className="set-llm-card-head">
              <h3>LoRA 管理</h3>
              <span className="set-field-desc">{state.loras.length} 个本地 LoRA</span>
            </div>
            <p className="set-llm-note">
              LoRA 放在视频模型目录的 loras/ 下；生成时在本地视频界面中选择并设置强度。提示词中的
              &lt;lora:...&gt; 标签不会被使用。
            </p>
            {state.loras.length === 0 ? (
              <p className="set-llm-note">尚未导入 LoRA。</p>
            ) : (
              state.loras.map((lora) => (
                <div className="set-llm-rowitem" key={lora.id}>
                  <div className="set-llm-rowmain">
                    <span className="set-llm-rowname">{lora.name}</span>
                    <span className="set-llm-rowdesc">
                      {lora.id} · {formatBytes(lora.sizeBytes)}
                    </span>
                  </div>
                  <div className="set-llm-rowactions">
                    <button
                      className="set-btn danger"
                      disabled={!!busy}
                      onClick={() => {
                        if (!window.confirm(`移除 LoRA「${lora.name}」？`)) return
                        void run('remove-lora', async () =>
                          setState(await bridge!.removeVideoLora(lora.id)),
                        )
                      }}
                    >
                      移除
                    </button>
                  </div>
                </div>
              ))
            )}
            <div className="set-btn-row">
              <button
                className="set-btn"
                disabled={!!busy}
                onClick={() =>
                  void run('import-lora', async () => setState(await bridge!.importVideoLora()))
                }
              >
                导入本地 LoRA…
              </button>
            </div>
          </section>

          <p className="set-llm-note">模型目录：{state.modelsRoot}</p>
        </>
      )}
      {loading && !state && <p className="set-llm-note">正在读取本地视频模型配置…</p>}
    </div>
  )
}
