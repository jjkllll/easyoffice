import type { AgentSkill, AgentToolCall, AgentToolDef, ToolExecution } from '@easyoffice/agent-core'
import {
  localModelsApi,
  type AgentFlatCatalogModel,
  type AgentImageCatalogModel,
  type LocalModelsApi,
} from './local-models-api'

const NONE = { type: 'object', properties: {} } as const

interface VoiceProgressState {
  modelId: string
  phase: 'download' | 'extract' | 'done' | 'cancelled' | 'error'
  received?: number
  total?: number
  error?: string
}

let voiceProgress: VoiceProgressState | null = null
let voiceListenerInstalled = false
const lastErrors = new Map<string, string>()

function bridge(): LocalModelsApi | undefined {
  return localModelsApi()
}

function errorResult(error: unknown, summary = '操作失败'): ToolExecution {
  return {
    output: `错误：${error instanceof Error ? error.message : String(error)}`,
    isError: true,
    summary,
  }
}

function percent(received: number, total: number): string {
  return total > 0 ? `${Math.min(100, Math.round((received / total) * 100))}%` : ''
}

function urlsText(urls: AgentFlatCatalogModel['urls']): string {
  return [
    `国内1=${urls.cn1 || '-'}`,
    `国内2=${urls.cn2 || '-'}`,
    `国际1=${urls.intl1 || '-'}`,
    `国际2=${urls.intl2 || '-'}`,
  ].join(' | ')
}

function flatLine(model: AgentFlatCatalogModel, installed: boolean): string {
  const attrs: string[] = []
  if (model.paramsB !== undefined) attrs.push(`paramsB=${model.paramsB}`)
  if (model.quantization) attrs.push(`quantization=${model.quantization}`)
  if (model.contextTokens !== undefined) attrs.push(`contextTokens=${model.contextTokens}`)
  if (model.toolCalling !== undefined) attrs.push(`toolCalling=${model.toolCalling}`)
  if (model.license) attrs.push(`license=${model.license}`)
  if (model.languages?.length) attrs.push(`languages=${model.languages.join(',')}`)
  if (model.streaming !== undefined) attrs.push(`streaming=${model.streaming}`)
  if (model.role) attrs.push(`role=${model.role}`)
  if (model.family) attrs.push(`family=${model.family}`)
  if (model.runtime) attrs.push(`runtime=${model.runtime}`)
  if (model.archiveBytes !== undefined && model.archiveBytes !== null) {
    attrs.push(`archiveGB=${(model.archiveBytes / 1024 ** 3).toFixed(2)}`)
  }
  if (model.installable === false) attrs.push('installable=false')
  return [
    `- ${model.id} | ${model.name} | ${model.sizeGB} GB | ${model.description || '-'} | ${installed ? '已安装' : '未安装'}`,
    ...(attrs.length > 0 ? [`  属性: ${attrs.join(', ')}`] : []),
    `  下载地址: ${urlsText(model.urls)}`,
  ].join('\n')
}

function imageLines(model: AgentImageCatalogModel, installed: boolean): string {
  const lines = [
    `- ${model.id} | ${model.name} | ${model.sizeGB} GB | ${model.description || '-'} | ${installed ? '已安装' : '未安装'}`,
  ]
  for (const file of model.files) {
    lines.push(
      `  文件 ${file.path}（role=${file.role}，${file.sizeGB} GB）`,
      `    下载地址: ${urlsText(file.urls)}`,
    )
  }
  return lines.join('\n')
}

function matchesQuery(text: string, query: string): boolean {
  return !query || text.toLowerCase().includes(query)
}

function ensureVoiceListener(): void {
  if (voiceListenerInstalled) return
  voiceListenerInstalled = true
  const api = window.aiOffice
  if (!api?.onVoiceProgress) return
  api.onVoiceProgress((progress) => {
    if (progress.phase === 'download') {
      voiceProgress = {
        modelId: progress.modelId,
        phase: 'download',
        received: progress.received,
        total: progress.total,
      }
    } else if (progress.phase === 'extract') {
      voiceProgress = { modelId: progress.modelId, phase: 'extract' }
    } else if (progress.phase === 'error') {
      voiceProgress = { modelId: progress.modelId, phase: 'error', error: progress.error }
      lastErrors.set(`voice:${progress.modelId}`, progress.error)
    } else {
      voiceProgress = { modelId: progress.modelId, phase: progress.phase }
      if (progress.phase === 'done') lastErrors.delete(`voice:${progress.modelId}`)
    }
  })
}

async function overview(): Promise<ToolExecution> {
  const api = bridge()
  if (!api) return errorResult('本地模型桥接不可用')
  const [
    machine,
    installed,
    llmRuntime,
    imageRuntime,
    active,
    autoStart,
    parallel,
    imageConfig,
    lan,
    imageModels,
    voiceCatalog,
    llmDownload,
    imageDownload,
    modelsDir,
  ] = await Promise.all([
    api.machine(),
    api.installed(),
    api.runtimeStatus(),
    api.imageRuntimeStatus(),
    api.active(),
    api.autoStart(),
    api.parallel(),
    api.imageActiveConfig(),
    api.lanState(),
    api.imageModels(),
    window.aiOffice.getVoiceCatalog(),
    api.downloadState(),
    api.imageDownloadState(),
    api.modelsDir(),
  ])
  const data = {
    machine,
    paths: {
      llmModelsDir: modelsDir,
      imageModelsDir: imageRuntime.modelsDir,
      voiceModelsDir: voiceCatalog.root,
    },
    llm: {
      activeModel: active,
      autoStart,
      parallel,
      runtime: {
        source: llmRuntime.source,
        running: llmRuntime.running,
        port: llmRuntime.port,
        modelId: llmRuntime.modelId,
        roles: llmRuntime.roles ?? (llmRuntime.role ? [llmRuntime.role] : []),
        version: llmRuntime.version,
      },
    },
    image: {
      defaultModel: imageConfig.modelId,
      autoStart: imageConfig.autoStart,
      runtime: {
        available: imageRuntime.available,
        running: imageRuntime.running,
        port: imageRuntime.port,
        backend: imageRuntime.backend,
        gpuDevice: imageRuntime.gpuDevice,
        modelId: imageRuntime.modelId,
        modelsDir: imageRuntime.modelsDir,
        source: imageRuntime.source,
        version: imageRuntime.version,
        canDownload: imageRuntime.canDownload,
        logTail: imageRuntime.logTail.slice(-5),
      },
    },
    installed: {
      llmAndDecision: installed,
      image: imageModels
        .filter((model) => model.installed)
        .map((model) => ({
          id: model.id,
          label: model.label,
          sizeBytes: model.sizeBytes,
          imported: model.imported === true,
        })),
      voice: voiceCatalog.models
        .filter((model) => model.installed)
        .map((model) => ({ id: model.id, bytes: model.bytes, broken: model.broken })),
    },
    downloads: {
      llm: llmDownload,
      image: imageDownload,
    },
    lan: {
      config: lan.config,
      addresses: lan.addresses,
      own: lan.own,
      discovered: {
        llm: lan.discovered.llm.map((entry) => ({
          name: entry.name,
          host: entry.host,
          alias: entry.alias,
        })),
        image: lan.discovered.image.map((entry) => ({
          name: entry.name,
          host: entry.host,
          label: entry.label,
        })),
      },
    },
  }
  return {
    output: JSON.stringify(data, null, 2),
    summary: '查看本机与本地模型状态',
  }
}

async function catalog(input: Record<string, unknown>): Promise<ToolExecution> {
  const api = bridge()
  if (!api) return errorResult('本地模型桥接不可用')
  const rawKind = typeof input.kind === 'string' ? input.kind : 'all'
  const kind =
    rawKind === 'llm' || rawKind === 'decision' || rawKind === 'voice' || rawKind === 'image'
      ? rawKind
      : 'all'
  const query = typeof input.query === 'string' ? input.query.trim() : ''
  const [catalogData, installedList, imageModels, voiceCatalog] = await Promise.all([
    api.modelCatalog(),
    api.installed(),
    api.imageModels(),
    window.aiOffice.getVoiceCatalog(),
  ])
  const installedIds = new Set(installedList.map((entry) => entry.id))
  const installedImage = new Set(
    imageModels.filter((model) => model.installed).map((model) => model.id),
  )
  const installedVoice = new Map(voiceCatalog.models.map((model) => [model.id, model.installed]))
  const sections: string[] = []
  const filterFlat = (models: AgentFlatCatalogModel[], installed: (id: string) => boolean) =>
    models
      .filter((model) =>
        matchesQuery(`${model.id} ${model.name} ${model.description}`, query.toLowerCase()),
      )
      .map((model) => flatLine(model, installed(model.id)))
      .join('\n')
  if (kind === 'all' || kind === 'llm') {
    const text = filterFlat(catalogData.llm, (id) => installedIds.has(id))
    sections.push(`[llm] ${text ? `\n${text}` : '（无匹配）'}`)
  }
  if (kind === 'all' || kind === 'decision') {
    const text = filterFlat(catalogData.decision, (id) => installedIds.has(id))
    sections.push(`[decision] ${text ? `\n${text}` : '（无匹配）'}`)
  }
  if (kind === 'all' || kind === 'voice') {
    const text = filterFlat(catalogData.voice, (id) => installedVoice.get(id) === true)
    sections.push(`[voice] ${text ? `\n${text}` : '（无匹配）'}`)
  }
  if (kind === 'all' || kind === 'image') {
    const text = catalogData.image
      .filter((model) =>
        matchesQuery(
          `${model.id} ${model.name} ${model.description} ${model.files.map((file) => file.path).join(' ')}`,
          query.toLowerCase(),
        ),
      )
      .map((model) => imageLines(model, installedImage.has(model.id)))
      .join('\n')
    sections.push(`[image] ${text ? `\n${text}` : '（无匹配）'}`)
  }
  const header = `目录来源: ${catalogData.source === 'cloud-cache' ? '云端缓存' : '内置目录'}；缓存更新时间: ${catalogData.updatedAt || '无'}`
  return {
    output: `${header}\n${sections.join('\n')}`,
    summary: '查看本地模型列表与下载地址',
  }
}

async function refreshCatalog(): Promise<ToolExecution> {
  const api = bridge()
  if (!api) return errorResult('本地模型桥接不可用')
  const result = await api.refreshCatalog()
  return {
    output: `已从云端更新模型列表：${result.counts.llm} 个语言模型、${result.counts.decision} 个决策模型、${result.counts.voice} 个语音模型、${result.counts.image} 个生图模型；更新时间 ${result.updatedAt}`,
    summary: '更新云端模型列表',
  }
}

async function chooseRoot(): Promise<ToolExecution> {
  const api = bridge()
  if (!api) return errorResult('本地模型桥接不可用')
  const result = await api.pickModelsDir()
  if (!result.ok) return { output: '用户取消了模型目录选择。', summary: '选择模型目录' }
  return {
    output: `模型根目录已设置为 ${result.dir ?? ''}（语言模型目录为根目录下的 llm，生图模型为 image）；旧目录 ${result.oldRoot ?? ''} 内有 ${result.oldModels ?? 0} 个模型未自动移动。`,
    summary: '设置模型保存根目录',
  }
}

async function download(input: Record<string, unknown>): Promise<ToolExecution> {
  const api = bridge()
  if (!api) return errorResult('本地模型桥接不可用')
  const kindRaw = typeof input.kind === 'string' ? input.kind : ''
  const kind =
    kindRaw === 'llm' || kindRaw === 'decision' || kindRaw === 'voice' || kindRaw === 'image'
      ? kindRaw
      : null
  const modelId = typeof input.modelId === 'string' ? input.modelId.trim() : ''
  if (!kind || !modelId) return errorResult('需要提供模型类型 kind 和模型 id modelId', '参数无效')
  const sourceRaw = typeof input.source === 'string' ? input.source.trim() : ''
  const catalogData = await api.modelCatalog()
  const flatModels =
    kind === 'llm' || kind === 'decision'
      ? catalogData[kind]
      : kind === 'voice'
        ? catalogData.voice
        : []
  if (kind !== 'image' && !flatModels.some((model) => model.id === modelId)) {
    return errorResult(`模型目录中没有 ${kind}/${modelId}`, '模型不存在')
  }
  if (kind === 'image' && !catalogData.image.some((model) => model.id === modelId)) {
    return errorResult(`生图模型目录中没有 ${modelId}`, '模型不存在')
  }
  ensureVoiceListener()
  const key = `${kind}:${modelId}`
  lastErrors.delete(key)
  if (kind === 'llm' || kind === 'decision') {
    const installed = await api.installed()
    if (installed.some((entry) => entry.id === modelId)) {
      return { output: `模型 ${modelId} 已经安装，无需重复下载。`, summary: '模型已安装' }
    }
    const active = await api.downloadState()
    if (active) return errorResult(`当前已有模型正在下载：${active.modelId}`, '下载进行中')
    const allowed = ['auto', 'modelscope', 'huggingface', 'mirror']
    const source = allowed.includes(sourceRaw) ? sourceRaw : 'auto'
    const state = { settled: false, error: '' }
    const request = source === 'auto' ? api.download(modelId) : api.download(modelId, source)
    void request.then(
      () => {
        state.settled = true
      },
      (error: unknown) => {
        state.error = error instanceof Error ? error.message : String(error)
        state.settled = true
        lastErrors.set(key, state.error)
      },
    )
    await new Promise((resolve) => setTimeout(resolve, 250))
    if (state.error) return errorResult(state.error, '开始下载失败')
    return {
      output: state.settled
        ? `模型 ${modelId} 已下载完成并校验。`
        : `已开始下载 ${modelId}（来源 ${source}）。下载在后台继续，可用 local_models_download_status 查看进度，或稍后用 local_models_overview 确认已安装。`,
      summary: '开始下载模型',
    }
  }
  if (kind === 'image') {
    const states = await api.imageModels()
    if (states.some((model) => model.id === modelId && model.installed)) {
      return { output: `生图模型 ${modelId} 已经安装，无需重复下载。`, summary: '模型已安装' }
    }
    const active = await api.imageDownloadState()
    if (active?.active)
      return errorResult(`当前已有生图模型正在下载：${active.modelId}`, '下载进行中')
    const state = { settled: false, error: '' }
    void api.downloadImageModel(modelId).then(
      () => {
        state.settled = true
      },
      (error: unknown) => {
        state.error = error instanceof Error ? error.message : String(error)
        state.settled = true
        lastErrors.set(key, state.error)
      },
    )
    await new Promise((resolve) => setTimeout(resolve, 250))
    if (state.error) return errorResult(state.error, '开始下载失败')
    return {
      output: state.settled
        ? `生图模型 ${modelId} 已下载完成并校验。`
        : `已开始下载生图模型 ${modelId}。下载在后台继续，可用 local_models_download_status 查看进度。`,
      summary: '开始下载生图模型',
    }
  }
  const voice = await window.aiOffice.getVoiceCatalog()
  if (voice.models.some((entry) => entry.id === modelId && entry.installed)) {
    return { output: `语音模型 ${modelId} 已经安装，无需重复下载。`, summary: '模型已安装' }
  }
  const allowed = ['auto', 'github', 'cn']
  const source = allowed.includes(sourceRaw) ? sourceRaw : ''
  const state = { settled: false, error: '' }
  const request =
    source === 'github' || source === 'cn'
      ? window.aiOffice.voiceDownload(modelId, source)
      : window.aiOffice.voiceDownload(modelId)
  void request.then(
    () => {
      state.settled = true
    },
    (error: unknown) => {
      state.error = error instanceof Error ? error.message : String(error)
      state.settled = true
      lastErrors.set(key, state.error)
    },
  )
  await new Promise((resolve) => setTimeout(resolve, 250))
  if (state.error) return errorResult(state.error, '开始下载失败')
  return {
    output: state.settled
      ? `语音模型 ${modelId} 已下载并解压完成。`
      : `已开始下载语音模型 ${modelId}。下载在后台继续，可用 local_models_download_status 查看进度。`,
    summary: '开始下载语音模型',
  }
}

async function downloadStatus(input: Record<string, unknown>): Promise<ToolExecution> {
  const api = bridge()
  if (!api) return errorResult('本地模型桥接不可用')
  const rawKind = typeof input.kind === 'string' ? input.kind : 'all'
  const kind =
    rawKind === 'llm' || rawKind === 'decision' || rawKind === 'voice' || rawKind === 'image'
      ? rawKind
      : 'all'
  ensureVoiceListener()
  const lines: string[] = []
  if (kind === 'all' || kind === 'llm' || kind === 'decision') {
    const state = await api.downloadState()
    if (state) {
      lines.push(
        `语言/决策模型下载中: ${state.modelId} · ${state.phase} · ${percent(state.received, state.total)}（${state.received}/${state.total} 字节）`,
      )
    }
  }
  if (kind === 'all' || kind === 'image') {
    const state = await api.imageDownloadState()
    if (state) {
      lines.push(
        `生图模型下载: ${state.modelId} · ${state.phase}${state.active ? '（进行中）' : '（已结束）'} · ${percent(state.received, state.total)}（${state.received}/${state.total} 字节）${state.error ? ` · ${state.error}` : ''}`,
      )
    }
  }
  if (kind === 'all' || kind === 'voice') {
    if (voiceProgress) {
      const p = voiceProgress
      lines.push(
        p.phase === 'download'
          ? `语音模型下载中: ${p.modelId} · ${percent(p.received ?? 0, p.total ?? 0)}（${p.received ?? 0}/${p.total ?? 0} 字节）`
          : `语音模型: ${p.modelId} · ${p.phase}${p.error ? ` · ${p.error}` : ''}`,
      )
    }
  }
  if (kind === 'all' || kind === 'llm' || kind === 'decision' || kind === 'voice') {
    for (const [key, error] of lastErrors) {
      if (key.startsWith('image:') && kind !== 'all') continue
      lines.push(`最近错误: ${key} · ${error}`)
    }
  } else {
    for (const [key, error] of lastErrors) {
      if (key.startsWith('image:')) lines.push(`最近错误: ${key} · ${error}`)
    }
  }
  return {
    output:
      lines.length > 0
        ? lines.join('\n')
        : '当前没有正在进行的下载。可用 local_models_overview 查看已安装模型。',
    summary: '查看下载进度',
  }
}

async function cancelDownload(input: Record<string, unknown>): Promise<ToolExecution> {
  const api = bridge()
  if (!api) return errorResult('本地模型桥接不可用')
  const kindRaw = typeof input.kind === 'string' ? input.kind : ''
  const kind =
    kindRaw === 'llm' || kindRaw === 'decision' || kindRaw === 'voice' || kindRaw === 'image'
      ? kindRaw
      : null
  const modelId = typeof input.modelId === 'string' ? input.modelId.trim() : ''
  if (!kind || !modelId) return errorResult('需要提供模型类型 kind 和模型 id modelId', '参数无效')
  if (kind === 'llm' || kind === 'decision') {
    api.cancelDownload(modelId)
  } else if (kind === 'image') {
    api.cancelImageModel(modelId)
  } else {
    void window.aiOffice.voiceCancel(modelId)
  }
  return { output: `已请求取消下载 ${kind}/${modelId}。`, summary: '取消下载' }
}

async function configure(input: Record<string, unknown>): Promise<ToolExecution> {
  const api = bridge()
  if (!api) return errorResult('本地模型桥接不可用')
  const kindRaw = typeof input.kind === 'string' ? input.kind : ''
  const kind = kindRaw === 'llm' || kindRaw === 'image' ? kindRaw : null
  if (!kind) return errorResult('目前只支持配置 llm（语言模型）或 image（生图模型）', '参数无效')
  const modelId = typeof input.modelId === 'string' ? input.modelId.trim() : ''
  const setDefault = input.setDefault === true
  const autoStart = typeof input.autoStart === 'boolean' ? input.autoStart : undefined
  const start = input.start === true
  const stop = input.stop === true
  const notes: string[] = []
  if (kind === 'llm') {
    if (modelId) {
      const installed = await api.installed()
      const entry = installed.find((model) => model.id === modelId)
      if (!entry) return errorResult(`语言模型 ${modelId} 尚未安装`, '模型未安装')
      if (entry.decisionCapable)
        return errorResult(`${modelId} 是决策模型，不能设为语言对话模型`, '模型类型不符')
    }
    if (input.parallel !== undefined) {
      const slots = Number(input.parallel)
      if (!Number.isFinite(slots)) return errorResult('parallel 必须是 1 到 8 的整数', '参数无效')
      const saved = await api.setParallel(slots)
      notes.push(`语言模型并发槽位 = ${saved}（已运行的模型会自动重启）`)
    }
    if (setDefault) {
      if (!modelId) return errorResult('设置默认模型需要提供 modelId', '参数无效')
      const saved = await api.setActive(modelId)
      notes.push(`默认语言模型 = ${saved}`)
    }
    if (autoStart !== undefined) {
      const active = await api.active()
      if (autoStart && !active)
        return errorResult('需要先把某个已安装模型设为默认模型，才能开启自动启动', '未设置默认模型')
      notes.push(`自动启动 = ${await api.setAutoStart(autoStart)}`)
    }
    if (stop) {
      await api.stopRuntime('chat')
      notes.push('已停止语言模型运行时')
    }
    if (start) {
      if (!modelId) return errorResult('启动语言模型需要提供 modelId', '参数无效')
      const status = await api.runtimeStatus()
      if (status.running && status.modelId === modelId && status.role !== 'decision') {
        notes.push(`语言模型 ${modelId} 已在运行`)
      } else {
        if (status.running) await api.stopRuntime('chat')
        const result = await api.startRuntime({ modelId, role: 'chat' })
        notes.push(`已启动语言模型 ${modelId}（${result.baseUrl}）`)
      }
    }
  } else {
    if (input.parallel !== undefined) {
      return errorResult('parallel 只适用于 llm（语言模型）', '参数无效')
    }
    if (setDefault) {
      if (!modelId) return errorResult('设置默认模型需要提供 modelId', '参数无效')
      const saved = await api.setImageDefaultModel(modelId)
      notes.push(`默认生图模型 = ${saved}`)
    }
    if (autoStart !== undefined) {
      const config = await api.imageActiveConfig()
      if (autoStart && !config.modelId) {
        return errorResult('需要先把某个已安装模型设为默认模型，才能开启自动启动', '未设置默认模型')
      }
      notes.push(`生图自动启动 = ${await api.setImageAutoStart(autoStart)}`)
    }
    if (stop) {
      await api.stopImageRuntime()
      notes.push('已停止生图模型运行时')
    }
    if (start) {
      const config = await api.imageActiveConfig()
      const target = modelId || config.modelId
      if (!target) return errorResult('启动生图模型需要提供 modelId 或先设置默认模型', '参数无效')
      const status = await api.startImageRuntime(target)
      notes.push(`已启动生图模型 ${target}（端口 ${status.port}）`)
    }
  }
  return {
    output: notes.length > 0 ? notes.join('；') : '没有需要执行的配置项。',
    summary: '配置本地模型',
  }
}

const tools: AgentToolDef[] = [
  {
    name: 'local_models_overview',
    description:
      'Show this machine profile (CPU/GPU/memory/disk), local model folders, installed language/decision/voice/image models, running runtime status, default/auto-start settings and LAN state.',
    inputSchema: { ...NONE },
  },
  {
    name: 'local_models_catalog',
    description:
      'List local model catalog entries with name, size, description and their four download addresses (cn1/cn2 domestic, intl1/intl2 international), plus installed status. Use kind to filter (llm/decision/voice/image) and query to search id/name/description.',
    inputSchema: {
      type: 'object',
      properties: {
        kind: { type: 'string', enum: ['all', 'llm', 'decision', 'voice', 'image'] },
        query: { type: 'string', description: 'optional keyword filter' },
      },
    },
  },
  {
    name: 'local_models_refresh_catalog',
    description:
      'Fetch the cloud-managed local model catalogue and replace the local cache. Only call when the user asks to update the model list or believes a model address changed.',
    inputSchema: { ...NONE },
  },
  {
    name: 'local_models_choose_root',
    description:
      'Open the system folder picker for the user to choose the local-model storage root (language models go under llm/, image models under image/). Only call when the user asks to change the model folder; the user must choose it.',
    inputSchema: { ...NONE },
  },
  {
    name: 'local_models_download',
    description:
      'Start downloading (or resuming) one catalog model in the background. kind is llm/decision/voice/image; modelId comes from local_models_catalog. Optional source: auto/modelscope/huggingface/mirror for language models, auto/github/cn for voice. Returns immediately; ask for confirmation before downloading large models if the user did not explicitly request it.',
    inputSchema: {
      type: 'object',
      properties: {
        kind: { type: 'string', enum: ['llm', 'decision', 'voice', 'image'] },
        modelId: { type: 'string' },
        source: {
          type: 'string',
          enum: ['auto', 'modelscope', 'huggingface', 'mirror', 'github', 'cn'],
        },
      },
      required: ['kind', 'modelId'],
    },
  },
  {
    name: 'local_models_download_status',
    description: 'Report active or latest background model-download progress and recent failures.',
    inputSchema: {
      type: 'object',
      properties: {
        kind: { type: 'string', enum: ['all', 'llm', 'decision', 'voice', 'image'] },
      },
    },
  },
  {
    name: 'local_models_cancel_download',
    description: 'Request cancellation of a running model download.',
    inputSchema: {
      type: 'object',
      properties: {
        kind: { type: 'string', enum: ['llm', 'decision', 'voice', 'image'] },
        modelId: { type: 'string' },
      },
      required: ['kind', 'modelId'],
    },
  },
  {
    name: 'local_models_configure',
    description:
      'Configure default/auto-start/concurrency and start or stop a local runtime. kind is llm or image. modelId must be installed for setDefault/start. setDefault sets the default model, autoStart toggles launch auto-start, parallel (llm only, 1..8) sets llama-server parallel slots and restarts the running model, start starts the runtime with modelId (or the default model for image), stop stops the runtime.',
    inputSchema: {
      type: 'object',
      properties: {
        kind: { type: 'string', enum: ['llm', 'image'] },
        modelId: { type: 'string' },
        setDefault: { type: 'boolean' },
        autoStart: { type: 'boolean' },
        parallel: {
          type: 'integer',
          minimum: 1,
          maximum: 8,
          description:
            'llm only: llama-server parallel slots (1 = serial, 2+ = concurrent requests)',
        },
        start: { type: 'boolean' },
        stop: { type: 'boolean' },
      },
      required: ['kind'],
    },
  },
]

const SYSTEM_PROMPT = `You can manage local models on this machine through the local_models_* tools.

1. Call local_models_overview first when a request depends on hardware, disk space, installed models, model folders, or runtime state.
2. Call local_models_catalog to read model ids, names, sizes, descriptions, download addresses (cn1/cn2/intl1/intl2) and installed status. Never invent model ids or URLs; only use values returned by the tools. Filter with kind or query when the list is long.
3. To find a usable model: compare the machine profile from local_models_overview with model size/requirements from local_models_catalog. Recommend one or two suitable models, state their size and download address, and ask the user to confirm before starting a large download unless they explicitly requested the download.
4. To change the model storage folder, call local_models_choose_root; it opens a system folder picker for the user to confirm. Report the result only when it returns ok.
5. Start downloads with local_models_download (it returns before the download finishes), check progress with local_models_download_status, and cancel with local_models_cancel_download when asked. After a model is installed, use local_models_configure to set it as default, enable auto-start, or start the runtime.
6. Only installed/imported models can be set as default or started. A decision model cannot be used as the chat language model. The default model must be set before enabling auto-start. For the language model you can also configure concurrency: parallel=1 is serial, parallel=2..8 enables that many llama-server slots (more KV memory is needed; the model restarts when changed).
7. local_models_refresh_catalog performs a network update of the cloud catalogue: call it only when the user asks to update the model list or a model address seems stale, then call local_models_catalog again to get the new values.
8. When you start a download or change settings, say clearly what you did; never claim a download finished until local_models_overview or local_models_catalog shows it installed.`

export function createLocalModelsSkill(): AgentSkill {
  return {
    id: 'local-models',
    systemPrompt: SYSTEM_PROMPT,
    tools,
    executeTool: async (call: AgentToolCall): Promise<ToolExecution> => {
      const input = call.input ?? {}
      try {
        switch (call.name) {
          case 'local_models_overview':
            return await overview()
          case 'local_models_catalog':
            return await catalog(input)
          case 'local_models_refresh_catalog':
            return await refreshCatalog()
          case 'local_models_choose_root':
            return await chooseRoot()
          case 'local_models_download':
            return await download(input)
          case 'local_models_download_status':
            return await downloadStatus(input)
          case 'local_models_cancel_download':
            return await cancelDownload(input)
          case 'local_models_configure':
            return await configure(input)
          default:
            return { output: `未知工具 ${call.name}`, isError: true, summary: '未知工具' }
        }
      } catch (error) {
        return errorResult(error)
      }
    },
  }
}
