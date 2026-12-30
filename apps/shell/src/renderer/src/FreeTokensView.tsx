import { useCallback, useEffect, useMemo, useState } from 'react'
import type {
  FreeTokenCatalogSnapshot,
  FreeTokenLinkKind,
  FreeTokenPoolProvider,
  FreeTokenPoolStatus,
  FreeTokenProvider,
  FreeTokenReachabilityMap,
} from '../../shared/free-tokens-api'

type RegionFilter = 'all' | 'cn' | 'intl'

const REGION_LABEL: Record<RegionFilter, string> = {
  all: '全部',
  cn: '国内',
  intl: '海外',
}

function providerRegionLabel(provider: FreeTokenProvider): string {
  if (provider.region === 'both') return '国内 / 海外'
  return provider.region === 'intl' ? '海外' : '国内'
}

function inRegion(provider: FreeTokenProvider, region: RegionFilter): boolean {
  if (provider.enabled === false) return false
  if (region === 'all') return true
  if (region === 'cn') return provider.region === 'cn' || provider.region === 'both'
  return provider.region === 'intl' || provider.region === 'both'
}

function formatWhen(value: string | null | undefined): string {
  if (!value) return '—'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return '—'
  return date.toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  })
}

export function FreeTokensView(): React.JSX.Element {
  const [snapshot, setSnapshot] = useState<FreeTokenCatalogSnapshot | null>(null)
  const [status, setStatus] = useState<FreeTokenPoolStatus | null>(null)
  const [region, setRegion] = useState<RegionFilter>('all')
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [apiKey, setApiKey] = useState('')
  const [busy, setBusy] = useState(false)
  const [loading, setLoading] = useState(true)
  const [message, setMessage] = useState<{ text: string; error: boolean } | null>(null)
  const [reachability, setReachability] = useState<FreeTokenReachabilityMap>({})

  const load = useCallback(async (refresh: boolean) => {
    setLoading(true)
    setMessage(null)
    try {
      const [nextSnapshot, nextStatus] = await Promise.all([
        window.aiOffice.getFreeTokenCatalog(refresh),
        window.aiOffice.getFreeTokenStatus(),
      ])
      setSnapshot(nextSnapshot)
      setStatus(nextStatus)
      void window.aiOffice
        .probeFreeTokenProviders(refresh)
        .then(setReachability)
        .catch(() => undefined)
    } catch (err) {
      setMessage({
        text: `读取免费目录失败：${String((err as Error)?.message ?? err)}`,
        error: true,
      })
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load(false)
  }, [load])

  const catalog = snapshot?.catalog ?? null
  const allProviders = useMemo(() => catalog?.providers ?? [], [catalog])
  const visibleProviders = useMemo(
    () => allProviders.filter((provider) => inRegion(provider, region)),
    [allProviders, region],
  )
  const selectedProvider =
    visibleProviders.find((provider) => provider.id === selectedId) ?? visibleProviders[0] ?? null

  const poolByProvider = useMemo(() => {
    const map = new Map<string, FreeTokenPoolProvider>()
    for (const item of status?.providers ?? []) map.set(item.providerId, item)
    return map
  }, [status])
  const selectedPool = selectedProvider ? poolByProvider.get(selectedProvider.id) : undefined

  const showMessage = (text: string, error = false) => setMessage({ text, error })

  const openLink = async (provider: FreeTokenProvider, kind: FreeTokenLinkKind) => {
    try {
      const opened = await window.aiOffice.openFreeTokenLink(provider.id, kind)
      if (!opened) showMessage('该提供方在目录里没有可用的官方链接', true)
    } catch (err) {
      showMessage(`打开链接失败：${String((err as Error)?.message ?? err)}`, true)
    }
  }

  const saveKey = async (provider: FreeTokenProvider) => {
    const key = apiKey.trim()
    if (!key) {
      showMessage('请先把从官网复制的密钥/接入码粘贴到这里', true)
      return
    }
    setBusy(true)
    setMessage({ text: '正在用免费模型验证密钥，请稍候…', error: false })
    try {
      const result = await window.aiOffice.saveFreeTokenKey(provider.id, key)
      if (result.status) setStatus(result.status)
      if (result.ok) {
        setApiKey('')
        showMessage(result.message)
      } else {
        showMessage(result.message, true)
      }
    } catch (err) {
      showMessage(`接入失败：${String((err as Error)?.message ?? err)}`, true)
    } finally {
      setBusy(false)
    }
  }

  const saveKeyOnly = async (provider: FreeTokenProvider) => {
    const key = apiKey.trim()
    if (!key) {
      showMessage('请先把从官网复制的密钥粘贴到这里', true)
      return
    }
    setBusy(true)
    setMessage({ text: '正在保存密钥…', error: false })
    try {
      const result = await window.aiOffice.saveFreeTokenKeyOnly(provider.id, key)
      if (result.status) setStatus(result.status)
      showMessage(result.message, !result.ok)
    } catch (err) {
      showMessage(`保存失败：${String((err as Error)?.message ?? err)}`, true)
    } finally {
      setBusy(false)
    }
  }

  const removeKey = async (provider: FreeTokenProvider) => {
    if (!window.confirm(`确定移除「${provider.name}」的密钥？移除后自动路由不再使用它。`)) return
    setBusy(true)
    try {
      const result = await window.aiOffice.removeFreeTokenKey(provider.id)
      if (result.status) setStatus(result.status)
      showMessage(result.message, !result.ok)
    } catch (err) {
      showMessage(`移除失败：${String((err as Error)?.message ?? err)}`, true)
    } finally {
      setBusy(false)
    }
  }

  const activateModel = async () => {
    setBusy(true)
    try {
      const result = await window.aiOffice.activateFreeTokenEndpoint()
      if (result.status) setStatus(result.status)
      showMessage(result.message, !result.ok)
    } catch (err) {
      showMessage(`切换模型失败：${String((err as Error)?.message ?? err)}`, true)
    } finally {
      setBusy(false)
    }
  }

  const connectedCount = (status?.providers ?? []).filter(
    (entry) => entry.verified !== false,
  ).length
  const sourceLabel =
    snapshot?.source === 'network'
      ? '已从官网更新'
      : snapshot?.source === 'cache'
        ? '使用上次缓存'
        : '尚未获取'

  return (
    <section className="free-token-page" aria-label="免费 Token">
      <header className="free-token-head">
        <div>
          <h2 className="free-token-title">{catalog?.title || '免费 Token'}</h2>
          <p className="free-token-sub">
            {catalog?.intro ||
              '把各家官方免费模型 API 集中到一处：已有密钥直接粘贴接入，没有就按引导去官方页面领取。'}
          </p>
        </div>
        <div className="free-token-head-actions">
          <button
            type="button"
            className="free-token-btn primary"
            disabled={busy || connectedCount === 0}
            title={connectedCount === 0 ? '先接入至少一个免费模型密钥' : undefined}
            onClick={() => void activateModel()}
          >
            设为当前模型
          </button>
          <button
            type="button"
            className="free-token-btn"
            disabled={loading}
            onClick={() => void load(true)}
          >
            {loading ? '刷新中…' : '刷新目录'}
          </button>
        </div>
      </header>

      <p className="free-token-note">
        目录更新时间：{formatWhen(snapshot?.fetchedAt)}（{sourceLabel}） · 已接入 {connectedCount}{' '}
        个来源 · 已接入的
        来源会统一作为模型选择器里的「免费模型（自动）」使用；这里只管理密钥，不会上传到服务器。
        刷新目录时会同时检测各提供方在当前网络是否可达。
        {snapshot?.source === 'cache' && snapshot.error ? `（离线：${snapshot.error}）` : ''}
      </p>

      {catalog?.announcement ? (
        <p className="free-token-announcement">{catalog.announcement}</p>
      ) : null}

      {message && (
        <p className={`free-token-message${message.error ? ' error' : ''}`} role="status">
          {message.text}
        </p>
      )}

      {!catalog && !loading ? (
        <div className="free-token-empty">
          <p>
            {snapshot?.error ? `目录暂不可用：${snapshot.error}` : '还没有获取到免费 Token 目录。'}
          </p>
          <button type="button" className="free-token-btn primary" onClick={() => void load(true)}>
            重新获取目录
          </button>
        </div>
      ) : null}

      {catalog ? (
        <>
          <div className="free-token-tabs" role="tablist" aria-label="地区筛选">
            {(['all', 'cn', 'intl'] as const).map((key) => (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={region === key}
                className={`free-token-tab${region === key ? ' active' : ''}`}
                onClick={() => setRegion(key)}
              >
                {REGION_LABEL[key]}
                <span className="free-token-tab-count">
                  {allProviders.filter((provider) => inRegion(provider, key)).length}
                </span>
              </button>
            ))}
          </div>

          <div className="free-token-layout">
            <ul className="free-token-list">
              {visibleProviders.length === 0 ? (
                <li className="free-token-empty-item">当前筛选下没有提供方</li>
              ) : (
                visibleProviders.map((provider) => {
                  const pooled = poolByProvider.get(provider.id)
                  const active = selectedProvider?.id === provider.id
                  const reach = reachability[provider.id]
                  return (
                    <li key={provider.id}>
                      <button
                        type="button"
                        className={`free-token-card${active ? ' active' : ''}`}
                        onClick={() => setSelectedId(provider.id)}
                      >
                        <span className="free-token-card-top">
                          <strong>{provider.name}</strong>
                          {reach ? (
                            reach.reachable ? (
                              <span className="free-token-badge">网络可达</span>
                            ) : (
                              <span className="free-token-badge warn">当前网络不可达</span>
                            )
                          ) : null}
                          {pooled ? (
                            pooled.verified === false ? (
                              <span className="free-token-badge">已保存（未验证）</span>
                            ) : (
                              <span className="free-token-badge ok">已接入 {pooled.keyHint}</span>
                            )
                          ) : (
                            <span className="free-token-badge">未接入</span>
                          )}
                        </span>
                        <span className="free-token-card-meta">
                          {providerRegionLabel(provider)} ·{' '}
                          {provider.directInCn ? '国内网络通常可直连' : '可能需要自备网络条件'} ·{' '}
                          {provider.models.length} 个免费模型
                        </span>
                        <span className="free-token-card-tier">{provider.freeTier}</span>
                      </button>
                    </li>
                  )
                })
              )}
            </ul>

            {selectedProvider ? (
              <div className="free-token-detail">
                <div className="free-token-detail-head">
                  <div>
                    <h3>{selectedProvider.name}</h3>
                    <p className="free-token-detail-meta">
                      {providerRegionLabel(selectedProvider)} ·{' '}
                      {selectedProvider.protocol === 'openai-compatible'
                        ? 'OpenAI 兼容'
                        : selectedProvider.protocol}
                    </p>
                    {reachability[selectedProvider.id]?.reachable === false ? (
                      <p className="free-token-warn">
                        当前网络无法连接该提供方
                        {reachability[selectedProvider.id]?.error
                          ? `：${reachability[selectedProvider.id]?.error}`
                          : ''}
                        （如在国内，海外提供方通常需要自备网络条件）
                      </p>
                    ) : null}
                  </div>
                  <div className="free-token-detail-actions">
                    <button
                      type="button"
                      className="free-token-btn primary"
                      onClick={() => void openLink(selectedProvider, 'claim')}
                    >
                      打开官方领取页
                    </button>
                    {selectedProvider.website ? (
                      <button
                        type="button"
                        className="free-token-btn"
                        onClick={() => void openLink(selectedProvider, 'website')}
                      >
                        官网
                      </button>
                    ) : null}
                  </div>
                </div>

                <p className="free-token-tier">{selectedProvider.freeTier}</p>

                {selectedProvider.steps.length > 0 ? (
                  <div className="free-token-block">
                    <h4>领取步骤</h4>
                    <ol className="free-token-steps">
                      {selectedProvider.steps.map((step, index) => (
                        <li key={index}>{step}</li>
                      ))}
                    </ol>
                  </div>
                ) : null}

                <div className="free-token-block">
                  <h4>免费模型</h4>
                  <div className="free-token-chips">
                    {selectedProvider.models.map((model) => (
                      <span key={model} className="free-token-chip">
                        {model}
                      </span>
                    ))}
                  </div>
                </div>

                {selectedProvider.notes ? (
                  <p className="free-token-notes">{selectedProvider.notes}</p>
                ) : null}

                <div className="free-token-connect">
                  {selectedPool && selectedPool.verified !== false ? (
                    <div className="free-token-connected">
                      <span>已接入（{selectedPool.keyHint}）</span>
                      <button
                        type="button"
                        className="free-token-btn danger"
                        disabled={busy}
                        onClick={() => void removeKey(selectedProvider)}
                      >
                        移除
                      </button>
                    </div>
                  ) : (
                    <>
                      {selectedPool && (
                        <div className="free-token-connected">
                          <span>已保存到本地（未验证：{selectedPool.keyHint}）</span>
                          <button
                            type="button"
                            className="free-token-btn danger"
                            disabled={busy}
                            onClick={() => void removeKey(selectedProvider)}
                          >
                            移除
                          </button>
                        </div>
                      )}
                      <label className="free-token-label" htmlFor="free-token-key">
                        粘贴从官网复制的密钥 / 接入码
                      </label>
                      <div className="free-token-input-row">
                        <input
                          id="free-token-key"
                          type="password"
                          value={apiKey}
                          placeholder="在这里粘贴密钥"
                          autoComplete="off"
                          spellCheck={false}
                          disabled={busy}
                          onChange={(event) => setApiKey(event.target.value)}
                          onKeyDown={(event) => {
                            if (event.key === 'Enter') void saveKey(selectedProvider)
                          }}
                        />
                        <button
                          type="button"
                          className="free-token-btn primary"
                          disabled={
                            busy ||
                            (!apiKey.trim() && !(selectedPool && selectedPool.verified === false))
                          }
                          onClick={() => void saveKey(selectedProvider)}
                        >
                          {busy ? '验证中…' : '验证并接入'}
                        </button>
                        <button
                          type="button"
                          className="free-token-btn"
                          disabled={busy || !apiKey.trim()}
                          onClick={() => void saveKeyOnly(selectedProvider)}
                        >
                          保存
                        </button>
                      </div>
                      <p className="free-token-hint">
                        已有密钥就直接粘贴；没有就点上面「打开官方领取页」按步骤领取后再粘贴。点击「保存」会先把密钥加密保存在本机（未验证前不参与自动路由）；点「验证并接入」验证通过后会自动加入免费池。密钥不会上传服务器。
                      </p>
                    </>
                  )}
                </div>
              </div>
            ) : null}
          </div>

          <p className="free-token-footnote">
            说明：在「设置 →
            AI」里配置的付费/自带密钥不会自动出现在这里，也不会被「免费模型（自动）」使用；这里的路由只调用目录中列出的免费模型。免费额度归各提供方所有，可能随时调整，以官网为准。
            {status && !status.gatewayReady ? '（本地免费池网关尚未就绪，重启应用后重试）' : ''}
          </p>
        </>
      ) : null}
    </section>
  )
}
