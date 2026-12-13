import { useCallback, useEffect, useMemo, useState } from 'react'
import type { TFunc } from './locale'
import {
  LLM_CATALOG,
  budgetFor,
  recommend,
  type MachineProfile,
  type ModelAssessment,
  type Recommendation,
} from '../../../../../packages/local-models/src'

/** Which platform gets a built-in runtime first. Other two keep their seams. */
const PLATFORM_SUPPORT: Record<string, 'full' | 'planned'> = {
  win32: 'full',
  darwin: 'planned',
  linux: 'planned',
}

const KINDS = [
  { id: 'llm', label: 'LLM', port: 18321 },
  { id: 'asr', label: 'Speech', port: 18322 },
  { id: 'matting', label: 'Cutout', port: 18323 },
  { id: 'image', label: 'Image', port: 18324 },
] as const

const SPEED_LABEL: Record<string, string> = {
  fast: '快',
  usable: '可用',
  slow: '勉强',
  unusable: '不建议',
}

const VERDICT_LABEL: Record<string, string> = {
  fits: '可运行',
  partial: '需部分卸载',
  'too-big': '过重',
}

const REASON_LABEL: Record<string, string> = {
  'fits-vram': '显存可满卸载',
  'fits-partial-offload': '可用统一内存/部分卸载',
  'fits-cpu-only': '仅 CPU',
  'too-big-for-memory': '内存不足',
  'no-gpu-slow': '无 GPU，速度偏慢',
  'context-too-small': '上下文偏小',
  'no-tool-calling': '不支持工具调用',
}

interface LocalModelsApi {
  machine(): Promise<MachineProfile>
  reprobe(): Promise<MachineProfile>
}

function api(): LocalModelsApi | undefined {
  return (globalThis as { localModels?: LocalModelsApi }).localModels
}

/**
 * Settings › 大语言模型 › 本地模型.
 *
 * P1: machine profile (CPU / memory / GPU / VRAM / disk) and the recommendation
 * made from it — feasibility first, then estimated decode speed, then the
 * largest model that stays usable. Downloading and running arrive later.
 */
export function LocalLlmPane({ t }: { t: TFunc }): React.JSX.Element {
  const [platform, setPlatform] = useState<string>('')
  const [machine, setMachine] = useState<MachineProfile | null>(null)
  const [probing, setProbing] = useState(false)

  useEffect(() => {
    const ua = navigator.userAgent.toLowerCase()
    setPlatform(ua.includes('windows') ? 'win32' : ua.includes('mac') ? 'darwin' : 'linux')
  }, [])
  const support = PLATFORM_SUPPORT[platform] ?? 'planned'

  const load = useCallback(async (reprobe = false): Promise<void> => {
    const bridge = api()
    if (!bridge) return
    setProbing(true)
    try {
      setMachine(reprobe ? await bridge.reprobe() : await bridge.machine())
    } finally {
      setProbing(false)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  const rec: Recommendation | null = useMemo(
    () => (machine ? recommend(machine, LLM_CATALOG) : null),
    [machine],
  )
  const budget = useMemo(() => (machine ? budgetFor(machine) : null), [machine])

  return (
    <div className="set-llm">
      <section className="set-llm-card">
        <div className="set-llm-card-head">
          <h3>{t('llmMachineTitle')}</h3>
          <span className={`set-llm-badge${support === 'full' ? ' ok' : ''}`}>
            {support === 'full' ? platform : t('llmComingSoon')}
          </span>
          <button
            type="button"
            className="set-llm-btn"
            disabled={probing}
            onClick={() => void load(true)}
          >
            {probing ? '…' : '重新检测'}
          </button>
        </div>
        <p className="set-llm-note">{t('llmSharedNote')}</p>
        {support === 'planned' && <p className="set-llm-warn">{t('llmPlatformUnsupported')}</p>}

        {machine ? (
          <dl className="set-llm-spec">
            <dt>CPU</dt>
            <dd>
              {machine.cpu.model} · {machine.cpu.logicalCores} 线程
            </dd>
            <dt>内存</dt>
            <dd>{machine.memoryGB} GB</dd>
            <dt>GPU</dt>
            <dd>
              {machine.gpus.length === 0
                ? '未检测到独立显卡'
                : machine.gpus
                    .map(
                      (gpu) =>
                        `${gpu.name}${gpu.memoryGB > 0 ? ` · ${gpu.memoryGB} GB` : ' · 显存未知'}${gpu.unified ? '（统一内存）' : ''}`,
                    )
                    .join('；')}
            </dd>
            <dt>模型盘</dt>
            <dd>{machine.diskFreeGB === undefined ? '未知' : `${machine.diskFreeGB} GB 可用`}</dd>
            {budget && (
              <>
                <dt>可用预算</dt>
                <dd>
                  {budget.availableGB} GB ·{' '}
                  {budget.mode === 'vram'
                    ? '显存为主'
                    : budget.mode === 'unified'
                      ? '统一内存'
                      : budget.mode === 'hybrid'
                        ? '核显 + 内存'
                        : '仅 CPU'}
                </dd>
              </>
            )}
          </dl>
        ) : (
          <p className="set-llm-note">正在检测…</p>
        )}
      </section>

      <section className="set-llm-card">
        <div className="set-llm-card-head">
          <h3>{t('llmRecommendTitle')}</h3>
        </div>
        {rec?.primary ? (
          <>
            <p className="set-llm-primary">
              <strong>{rec.primary.spec.label}</strong>
              <span className="set-llm-badge ok">推荐</span>
              <span className="set-llm-primary-meta">
                约 {rec.primary.estimatedTokPerSec} tok/s · {SPEED_LABEL[rec.primary.speedClass]} ·
                需 {rec.primary.budgetGB} GB
              </span>
            </p>
            <p className="set-llm-note">
              理由：{rec.primary.reasons.map((reason) => REASON_LABEL[reason] ?? reason).join('；')}
            </p>
          </>
        ) : (
          <p className="set-llm-warn">
            这台机器跑不动目录里的模型（预算 {budget?.availableGB ?? '?'} GB）。建议继续使用 API
            服务商。
          </p>
        )}

        {rec && rec.alternatives.length > 0 && (
          <AssessmentList title="备选" items={rec.alternatives} />
        )}
        {rec && rec.rejected.length > 0 && (
          <details className="set-llm-fold">
            <summary>不建议（{rec.rejected.length}）</summary>
            <AssessmentList title="" items={rec.rejected} />
          </details>
        )}
      </section>

      <section className="set-llm-card">
        <div className="set-llm-card-head">
          <h3>{t('llmPriorityTitle')}</h3>
        </div>
        <p className="set-llm-note">
          默认「本地优先」：本地模型就绪（已下载且运行时自检通过）时优先使用本地，否则自动使用 API
          服务商。此选项在本地模型可用后生效。
        </p>
      </section>

      <section className="set-llm-card">
        <div className="set-llm-card-head">
          <h3>{t('llmRoadmapTitle')}</h3>
        </div>
        <ul className="set-llm-kinds">
          {KINDS.map((kind) => (
            <li key={kind.id} className="set-llm-kind">
              <span className="set-llm-kind-name">{kind.label}</span>
              <span className="set-llm-kind-meta">
                models/{kind.id} · :{kind.port}
              </span>
              <span className="set-llm-kind-state">{t('llmComingSoon')}</span>
            </li>
          ))}
        </ul>
      </section>
    </div>
  )
}

function AssessmentList({
  title,
  items,
}: {
  title: string
  items: readonly ModelAssessment[]
}): React.JSX.Element {
  return (
    <>
      {title && <p className="set-llm-subhead">{title}</p>}
      <ul className="set-llm-models">
        {items.map((item) => (
          <li key={item.spec.id} className="set-llm-model">
            <span className="set-llm-model-name">{item.spec.label}</span>
            <span className="set-llm-model-speed">
              {item.estimatedTokPerSec} tok/s · {SPEED_LABEL[item.speedClass]}
            </span>
            <span className="set-llm-model-verdict">
              {VERDICT_LABEL[item.verdict]} · {item.budgetGB} GB
            </span>
          </li>
        ))}
      </ul>
    </>
  )
}
