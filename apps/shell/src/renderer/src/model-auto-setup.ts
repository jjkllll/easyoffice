import type { AiLocalDecisionSettings, AiSettings } from '@easyoffice/ai-provider/browser'
import { localModelsApi, type LocalModelsApi } from './local-models-api'

/**
 * First-launch model preparation: when no decision or embedding model is
 * installed, install the low-memory defaults and turn on their auto-start
 * switches. Runs once per renderer session; missing files are detected again
 * next launch so a failed/cancelled download is retried then. Explicit
 * cloud-only / external-embedding choices are left alone.
 */

export type ModelSetupPhase = 'waiting' | 'downloading' | 'verifying' | 'starting' | 'done' | 'error'
export type ModelSetupKey = 'decision' | 'embedding'

export interface ModelSetupRow {
  key: ModelSetupKey
  modelId: string
  label: string
  phase: ModelSetupPhase
  received: number
  total: number
  error?: string
}

export interface ModelSetupState {
  visible: boolean
  rows: ModelSetupRow[]
}

const INITIAL: ModelSetupState = { visible: false, rows: [] }
const DEFAULT_DECISION_MODEL = 'kev-0.8b-q8'
let snapshot: ModelSetupState = INITIAL
const listeners = new Set<(next: ModelSetupState) => void>()
let running: Promise<void> | null = null
let hideTimer: ReturnType<typeof setTimeout> | null = null

function publish(next: ModelSetupState): void {
  snapshot = next
  for (const listener of [...listeners]) listener(snapshot)
}

export function subscribeModelSetup(listener: (next: ModelSetupState) => void): () => void {
  listeners.add(listener)
  listener(snapshot)
  return () => {
    listeners.delete(listener)
  }
}

export function dismissModelSetup(): void {
  if (hideTimer) { clearTimeout(hideTimer); hideTimer = null }
  if (snapshot.visible) publish({ ...snapshot, visible: false })
}

export function ensureModelSetup(): Promise<void> {
  if (!running) running = runSetup().catch((error) => { console.warn('[model-setup]', error) })
  return running
}

function patchRow(key: ModelSetupKey, patch: Partial<ModelSetupRow>): void {
  publish({
    ...snapshot,
    rows: snapshot.rows.map((row) => (row.key === key ? { ...row, ...patch } : row)),
  })
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))
const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error))

function mapPhase(phase: string): ModelSetupPhase {
  if (phase === 'verifying') return 'verifying'
  if (phase === 'error') return 'error'
  if (phase === 'starting') return 'starting'
  if (phase === 'done') return 'done'
  return 'downloading'
}

function applyLocalProgress(
  key: ModelSetupKey,
  event: { phase?: string; received?: number; total?: number; error?: string },
): void {
  if (event.phase === 'error' || event.phase === 'cancelled') {
    patchRow(key, { phase: 'error', error: event.error ?? 'download cancelled' })
    return
  }
  if (event.phase === 'done') return
  patchRow(key, {
    phase: mapPhase(event.phase ?? 'downloading'),
    received: event.received ?? 0,
    total: event.total ?? 0,
  })
}

async function waitForLocalIdle(bridge: LocalModelsApi, key: ModelSetupKey): Promise<void> {
  for (;;) {
    const active = await bridge.downloadState().catch(() => null)
    if (!active) return
    applyLocalProgress(key, { phase: active.phase, received: active.received, total: active.total })
    await sleep(400)
  }
}

async function downloadLocalModel(
  bridge: LocalModelsApi,
  key: ModelSetupKey,
  modelId: string,
  source: string | undefined,
  mirrorBase: string | undefined,
  isDone: () => Promise<boolean>,
): Promise<void> {
  if (await isDone()) return
  await waitForLocalIdle(bridge, key)
  if (await isDone()) return
  const off = bridge.onProgress((event) => {
    if (event.modelId === modelId) applyLocalProgress(key, event)
  })
  try {
    try {
      const result = await bridge.download(modelId, source, mirrorBase)
      if (result && result.ok === false) throw new Error('download failed')
    } catch (error) {
      if (!/already downloading/i.test(errorText(error))) throw error
      await waitForLocalIdle(bridge, key)
    }
  } finally {
    off()
  }
  if (!(await isDone())) throw new Error('model download did not install ' + modelId)
}

async function waitForKbIdle(office: Window['aiOffice'], key: ModelSetupKey): Promise<void> {
  for (;;) {
    const status = await office.kbStatus().catch(() => null)
    const download = status?.download
    if (!download?.active) return
    applyLocalProgress(key, {
      phase: download.phase,
      received: download.received ?? 0,
      total: download.total ?? 0,
      error: download.error,
    })
    await sleep(500)
  }
}

async function installEmbeddingModel(office: Window['aiOffice'], key: ModelSetupKey): Promise<void> {
  await waitForKbIdle(office, key)
  const before = await office.kbStatus().catch(() => null)
  if (before?.model.installed) return
  const timer = setInterval(() => {
    void office.kbStatus().then((status) => {
      const download = status?.download
      if (download?.active) {
        applyLocalProgress(key, {
          phase: download.phase,
          received: download.received ?? 0,
          total: download.total ?? 0,
          error: download.error,
        })
      }
    }).catch(() => undefined)
  }, 500)
  try {
    const result = await office.kbInstallEmbeddingModel()
    if (result && result.ok === false) {
      throw new Error(result.error ?? (result.canceled ? 'download cancelled' : 'download failed'))
    }
  } finally {
    clearInterval(timer)
  }
  const after = await office.kbStatus().catch(() => null)
  if (!after?.model.installed) throw new Error('embedding model download did not install')
}

function defaultDecision(modelId: string): AiLocalDecisionSettings {
  return {
    enabled: true,
    modelId,
    route: 'tool-turns',
    fallbackToMain: true,
    context: 8_192,
    maxTokens: 1_024,
    temperature: 0.2,
    jsonMode: true,
    shadow: true,
  }
}

async function setupDecision(
  bridge: LocalModelsApi,
  office: Window['aiOffice'],
  plan: { modelId: string; label: string },
  settings: AiSettings,
): Promise<void> {
  const key: ModelSetupKey = 'decision'
  try {
    patchRow(key, { phase: 'waiting', error: undefined })
    const isInstalled = async (): Promise<boolean> =>
      (await bridge.installed().catch(() => [])).some((entry) => entry.id === plan.modelId)
    await downloadLocalModel(
      bridge,
      key,
      plan.modelId,
      settings.localLlm?.downloadSource,
      settings.localLlm?.mirrorBase,
      isInstalled,
    )
  } catch (error) {
    patchRow(key, { phase: 'error', error: errorText(error) })
    return
  }
  try {
    patchRow(key, { phase: 'starting', received: 0, total: 0, error: undefined })
    const latest = (await office.getAiSettings().catch(() => null)) ?? settings
    const base = latest.localLlm?.decision ?? defaultDecision(plan.modelId)
    const modelId = base.modelId?.trim() || plan.modelId
    const decision: AiLocalDecisionSettings = { ...base, enabled: true, modelId }
    const localLlm = {
      ...(latest.localLlm ?? { priority: 'local-first' as const }),
      decision,
    }
    await office.setAiSettings({ ...latest, localLlm })
    await bridge.setDecisionAutoStart(true)
    const runtime = await bridge.runtimeStatus().catch(() => null)
    const roles = runtime?.roles ?? (runtime?.role ? [runtime.role] : [])
    if (!roles.includes('decision')) {
      await bridge.startRuntime({ modelId, role: 'decision', context: decision.context })
    }
    patchRow(key, { phase: 'done', received: 0, total: 0, error: undefined })
  } catch (error) {
    patchRow(key, { phase: 'error', error: errorText(error) })
  }
}

async function setupEmbedding(office: Window['aiOffice']): Promise<void> {
  const key: ModelSetupKey = 'embedding'
  try {
    patchRow(key, { phase: 'waiting', error: undefined })
    // Persist the switch before installing so manager.installEmbeddingModel
    // starts the slot as soon as the weights are ready.
    await office.kbSetSettings({ embedding: { autoStart: true } })
    await installEmbeddingModel(office, key)
    patchRow(key, { phase: 'done', received: 0, total: 0, error: undefined })
  } catch (error) {
    patchRow(key, { phase: 'error', error: errorText(error) })
  }
}

async function runSetup(): Promise<void> {
  if ((globalThis as { easyofficeE2E?: boolean }).easyofficeE2E === true) return
  const bridge = localModelsApi()
  const office = (window as unknown as { aiOffice?: Window['aiOffice'] }).aiOffice
  if (!bridge || !office?.getAiSettings || !office.setAiSettings) return
  const settings = await office.getAiSettings().catch(() => null)
  if (!settings) return
  const installed = await bridge.installed().catch(() => [])
  const hasDecisionModel = installed.some((entry) => entry.decisionCapable === true)
  const rows: ModelSetupRow[] = []
  let decisionPlan: { modelId: string; label: string } | null = null
  let embeddingMissing = false

  if (settings.localLlm?.priority !== 'cloud-only' && !hasDecisionModel) {
    const catalog = await bridge.catalog().catch(() => null)
    const specs = (catalog?.decision ?? []).filter((spec) => spec.installable !== false)
    const configured = settings.localLlm?.decision?.modelId?.trim() ?? ''
    const picked =
      specs.find((spec) => spec.id === configured) ??
      specs.find((spec) => spec.id === DEFAULT_DECISION_MODEL) ??
      specs[0] ??
      null
    if (picked) {
      decisionPlan = { modelId: picked.id, label: picked.label }
      rows.push({
        key: 'decision',
        modelId: picked.id,
        label: picked.label,
        phase: 'waiting',
        received: 0,
        total: 0,
      })
    }
  }

  const kb = await office.kbGetSettings().catch(() => null)
  if (kb?.embedding?.provider === 'local-llama') {
    const status = await office.kbStatus().catch(() => null)
    if (status && status.model.installed !== true) {
      embeddingMissing = true
      rows.push({
        key: 'embedding',
        modelId: status.model.id,
        label: status.model.label,
        phase: 'waiting',
        received: 0,
        total: 0,
      })
    }
  }

  if (rows.length === 0) return
  publish({ visible: true, rows })
  if (decisionPlan) await setupDecision(bridge, office, decisionPlan, settings)
  if (embeddingMissing) await setupEmbedding(office)
  const failed = snapshot.rows.some((row) => row.phase === 'error')
  if (!failed) {
    hideTimer = setTimeout(() => {
      if (snapshot.rows.every((row) => row.phase === 'done')) publish({ ...snapshot, visible: false })
    }, 4000)
  }
}
