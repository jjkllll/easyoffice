import type { Lang } from '@easyoffice/i18n'

/**
 * Labels for the local-model settings panes. zh and en ship translated; every
 * other language reads English until someone reviews a translation — the same
 * rule the macro bar follows.
 */
export interface LlmLabels {
  machine: string
  reprobe: string
  probing: string
  cpu: string
  threads: string
  memory: string
  gpu: string
  noGpu: string
  vramUnknown: string
  unified: string
  modelDisk: string
  free: string
  unknown: string
  budget: string
  modeVram: string
  modeUnified: string
  modeHybrid: string
  modeCpu: string
  recommend: string
  recommended: string
  alternatives: string
  rejected: string
  reasonPrefix: string
  aboutTok: string
  needs: string
  cannotRun: string
  useCloud: string
  source: string
  sourceAuto: string
  sourceModelscope: string
  sourceHuggingface: string
  sourceMirror: string
  mirrorBase: string
  testSources: string
  testing: string
  reachable: string
  unreachable: string
  download: string
  cancel: string
  downloading: string
  verifying: string
  installed: string
  remove: string
  downloadSize: string
  modelSize: string
  speedFast: string
  speedUsable: string
  speedSlow: string
  speedUnusable: string
  verdictFits: string
  verdictPartial: string
  verdictTooBig: string
  priority: string
  priorityNote: string
  kinds: string
  comingSoon: string
  runtime: string
  running: string
  stopped: string
  runtimeMissing: string
  runtimeMissingHint: string
  runtimeHint: string
  detect: string
  modelsFolder: string
  start: string
  stop: string
  test: string
  useLocal: string
  stageRuntime: string
  stageConnect: string
  stageChat: string
  logs: string
  downloadRuntime: string
  extracting: string
  chooseFile: string
  autoStart: string
  parallelSlots: string
  parallelHint: string
  parallelSerial: string
  parallelWays: string
  decisionTitle: string
  decisionCatalog: string
  modelsFolderChange: string
  diskUsage: string
  starting: string
  stopping: string
  resume: string
  confirmDelete: string
  decisionAutoStart: string
  decisionAutoStartHint: string
  decisionAutoStartNoModel: string
  modelsFolderHint: string
  alertDiskTitle: string
  alertDiskBody: string
  alertChecksumTitle: string
  alertChecksumBody: string
  alertNetworkTitle: string
  alertNetworkBody: string
  alertUnknownTitle: string
  alertUnknownBody: string
  alertClose: string
  routeShadow: string
  routeBudget: string
  routeTitle: string
  routeHint: string
  routePlaceholder: string
  routeRun: string
  routeNote: string
  decisionNeedsConvert: string
  decisionEnable: string
  decisionEnableHint: string
  decisionPick: string
  decisionNoModels: string
  decisionRoute: string
  decisionFallback: string
  decisionRouteHint: string
  decisionShadow: string
  decisionParams: string
  decisionMaxTokens: string
  decisionTemperature: string
  decisionJson: string
  decisionParamsHint: string
  decisionCandidates: string
  decisionNoCandidates: string
  decisionUse: string
  decisionCatalogHint: string
  decisionToggleCtx: string
  latencyInstant: string
  latencyQuick: string
  latencySlow: string
  importGguf: string
  importing: string
  autoStartHint: string
  modelSetupTitle: string
  modelSetupSubtitle: string
  modelSetupDecision: string
  modelSetupEmbedding: string
  modelSetupDone: string
  modelSetupQueued: string
  modelSetupFailed: string
  notInstalled: string
  toolCalling: string
  currentModel: string
  contextShort: string
  /** short tag for the window a model will run at on this machine, e.g. 实际 */
  windowShort: string
  /** shown when this machine can only hold a window smaller than a document turn needs */
  windowTight: string
  installedModels: string
  noInstalled: string
  imageDefaultModel: string
  imageDefaultModelHint: string
  imageDefaultModelNone: string
  imageDefaultModelNoModels: string
  imageAutoStart: string
  imageAutoStartHint: string
  imageAutoStartNoModel: string
  llmLanShare: string
  llmLanShareHint: string
  imageLanShare: string
  imageLanShareHint: string
  lanDiscover: string
  lanDiscoverLlmHint: string
  lanDiscoverImageHint: string
  lanDiscoveredLlm: string
  lanDiscoveredImage: string
  lanDiscoveredNone: string
  lanAddress: string
  installedHint: string
  setActiveHint: string
  priorityCloudOnly: string
  priorityCloudFirst: string
  priorityLocalFirst: string
  priorityLocalOnly: string
  priorityHint: Record<string, string>
  reason: Record<string, string>
}

const zhReason: Record<string, string> = {
  'fits-vram': '显存可满卸载',
  'fits-partial-offload': '可用统一内存 / 部分卸载',
  'fits-cpu-only': '仅 CPU',
  'too-big-for-memory': '内存不足',
  'no-gpu-slow': '无 GPU，速度偏慢',
  'context-too-small': '上下文偏小',
  'no-tool-calling': '不支持工具调用',
}

const enReason: Record<string, string> = {
  'fits-vram': 'fits fully in VRAM',
  'fits-partial-offload': 'fits with partial offload',
  'fits-cpu-only': 'CPU only',
  'too-big-for-memory': 'not enough memory',
  'no-gpu-slow': 'no GPU, too slow',
  'context-too-small': 'context too small',
  'no-tool-calling': 'no tool calling',
}

const en: LlmLabels = {
  machine: 'Machine & recommendations',
  reprobe: 'Detect again',
  probing: 'Detecting…',
  cpu: 'CPU',
  threads: 'threads',
  memory: 'Memory',
  gpu: 'GPU',
  noGpu: 'No discrete GPU detected',
  vramUnknown: 'VRAM unknown',
  unified: 'unified memory',
  modelDisk: 'Model disk',
  free: 'free',
  unknown: 'unknown',
  budget: 'Usable budget',
  modeVram: 'VRAM-led',
  modeUnified: 'unified memory',
  modeHybrid: 'integrated GPU + RAM',
  modeCpu: 'CPU only',
  recommend: 'Recommended model',
  recommended: 'Recommended',
  alternatives: 'Alternatives',
  rejected: 'Not recommended',
  reasonPrefix: 'Why: ',
  aboutTok: '≈ {n} tok/s',
  needs: 'needs {n} GB',
  cannotRun:
    'This machine cannot run the catalogue models (budget {n} GB). Keep using an API provider.',
  useCloud: 'Keep using an API provider',
  source: 'Download source',
  sourceAuto: 'Auto (domestic first)',
  sourceModelscope: 'ModelScope',
  sourceHuggingface: 'HuggingFace',
  sourceMirror: 'Custom mirror',
  mirrorBase: 'Mirror base URL',
  testSources: 'Test connectivity',
  testing: 'Testing…',
  reachable: '{source}: {n} ms',
  unreachable: '{source}: unreachable',
  download: 'Download',
  cancel: 'Cancel',
  downloading: 'Downloading',
  verifying: 'Verifying',
  installed: 'Installed',
  remove: 'Delete',
  downloadSize: '{n} GB',
  modelSize: 'Size',
  speedFast: 'fast',
  speedUsable: 'usable',
  speedSlow: 'slow',
  speedUnusable: 'not advised',
  verdictFits: 'runs',
  verdictPartial: 'needs partial offload',
  verdictTooBig: 'too heavy',
  priority: 'Priority',
  priorityNote:
    'Default is "local first": when a local model is ready (downloaded and the runtime passes its self-check) it is used, otherwise the API provider. Takes effect once a local model works.',
  kinds: 'Model kinds',
  comingSoon: 'Coming soon',
  runtime: 'Runtime',
  running: 'Running',
  stopped: 'Not running',
  runtimeMissing: 'Not found',
  runtimeMissingHint:
    'No llama.cpp build found yet. Download it below (one click, checksum verified) or point the field at an existing llama-server.exe.',
  runtimeHint: 'path to llama-server.exe',
  detect: 'Detect',
  modelsFolder: 'Model folder',
  start: 'Start',
  stop: 'Stop',
  test: 'Test',
  useLocal: 'Use as model',
  stageRuntime: 'Runtime',
  stageConnect: 'Server',
  stageChat: 'Chat',
  logs: 'Runtime log',
  downloadRuntime: 'Download runtime (~39 MB)',
  extracting: 'Unpacking',
  chooseFile: 'Choose file…',
  autoStart: 'Start the managed model when the app starts',
  parallelSlots: 'Concurrency (parallel slots)',
  parallelHint:
    'How many requests the model may handle at once. Above 1 enables llama-server parallel slots; each slot needs its own KV context, so lower it when VRAM or memory is tight. Takes effect after restarting the model.',
  parallelSerial: '1 (serial)',
  parallelWays: '{n} concurrent',
  decisionTitle: 'Local decision model',
  decisionCatalog: 'Decision catalogue',
  modelsFolderChange: 'Change model folder…',
  diskUsage: 'Disk usage',
  starting: 'Starting…',
  stopping: 'Stopping…',
  resume: 'Resume',
  confirmDelete: 'Delete?',
  decisionAutoStart: 'Start the decision model when the app starts',
  decisionAutoStartHint:
    'On: the app starts this decision model as soon as it opens, so routing works without pressing Start.',
  decisionAutoStartNoModel:
    'Choose a decision model first — there is nothing to start automatically yet.',
  modelsFolderHint:
    'Models live on the system drive by default; a 3 GB model needs ~4.5 GB free there.',
  alertDiskTitle: 'Not enough disk space',
  alertDiskBody:
    'The model needs more free space than the folder has. Free some space, or pick another folder for models — the download can then be retried.',
  alertChecksumTitle: 'Download damaged',
  alertChecksumBody: 'The file did not match its checksum, so it was deleted. Retry the download.',
  alertNetworkTitle: 'Download failed',
  alertNetworkBody:
    'The download source did not answer. Retry, or switch the source to the domestic mirror.',
  alertUnknownTitle: 'Download failed',
  alertUnknownBody: 'The download stopped for an unexpected reason.',
  alertClose: 'Close',
  routeShadow: 'shadow',
  decisionShadow: 'Shadow mode (record only, do not execute)',
  routeBudget:
    'Prompt cost: the whole catalogue is ≈{full} tokens per request to an LLM; one routed skill is ≈{one} tokens ({n} skills).',
  routeTitle: 'Routing diagnostic',
  routeHint: 'what the decision model would pick',
  routePlaceholder: 'type a request, e.g. 把标题放大一点',
  routeRun: 'Route',
  routeNote:
    'Nothing is executed here: this shows which skill the decision model would pick and how sure it is. Below 60% the app asks instead of acting.',

  decisionNeedsConvert: 'needs conversion',
  decisionEnable: 'Use a local decision model',
  decisionEnableHint:
    'A small model that decides (tool choice, JSON output) while a larger model — local or API — does the writing. It runs in its own process; the language model slot is not touched.',
  decisionPick: 'Choose the decision model…',
  decisionNoModels:
    'No System One decision model is installed yet — download one under Local models first.',
  decisionRoute: 'When is it used',
  decisionFallback: 'Fall back to the main model when it fails',
  decisionRouteHint:
    '“Tool and planning turns” is the useful one: ordinary chat keeps using your main model, decisions go local.',
  decisionParams: 'Decision parameters',
  decisionMaxTokens: 'Max output',
  decisionTemperature: 'Temperature',
  decisionJson: 'Require JSON',
  decisionParamsHint:
    'Decisions are short and deterministic: low temperature, small output, context only as large as the prompt needs.',
  decisionCandidates: 'Recommended decision models',
  decisionNoCandidates:
    'No installed model offers tool calling yet. Install one (or import a GGUF with a chat template) first.',
  decisionUse: 'Use as decision model',
  decisionCatalogHint:
    'Only models that answer the System One /v1/systemone protocol can be used as decision models.',
  decisionToggleCtx: 'switch 8k / 16k',
  latencyInstant: 'instant',
  latencyQuick: 'quick',
  latencySlow: 'slow',
  importGguf: 'Import GGUF…',
  importing: 'Importing…',
  autoStartHint:
    'When on, the app starts that model as soon as it opens, and its endpoint is written into every model picker — no manual step.',
  modelSetupTitle: 'Preparing local models',
  modelSetupSubtitle: 'Downloading missing models in the background. You can change these settings later.',
  modelSetupDecision: 'Decision model',
  modelSetupEmbedding: 'Embedding model',
  modelSetupDone: 'Ready',
  modelSetupQueued: 'Waiting',
  modelSetupFailed: 'Failed',
  notInstalled: 'not installed',
  imageDefaultModel: 'Default model',
  imageDefaultModelHint:
    'Pick a downloaded or imported local image model; generation and auto-start use it by default.',
  imageDefaultModelNone: 'Choose a model',
  imageDefaultModelNoModels: 'Nothing installed yet — download or import a model below.',
  imageAutoStart: 'Auto-start on launch',
  imageAutoStartHint:
    'When checked, EasyOffice starts the selected default image model automatically on launch.',
  imageAutoStartNoModel: 'Choose a default model first.',
  llmLanShare: 'Language model: accessible on LAN',
  llmLanShareHint:
    'When checked, the running language model listens on the LAN so other EasyOffice machines can discover and use it.',
  imageLanShare: 'Image model: accessible on LAN',
  imageLanShareHint:
    'When checked, the running local image runtime listens on the LAN so other EasyOffice machines can discover and use it.',
  lanDiscover: 'Auto-detect models available on the LAN',
  lanDiscoverLlmHint:
    'When checked, language models shared by other machines on the LAN are discovered and added to the model picker.',
  lanDiscoverImageHint:
    'When checked, image models shared by other machines on the LAN are discovered and listed in the image generation dialog.',
  lanDiscoveredLlm: 'LAN language models found',
  lanDiscoveredImage: 'LAN image models found',
  lanDiscoveredNone: 'No shared models found on the LAN yet.',
  lanAddress: 'LAN address: {address}',
  toolCalling: 'tools',
  currentModel: 'current',
  contextShort: 'context',
  windowShort: 'runs at',
  windowTight:
    'This machine can only hold a small context window: a document turn with tools may exceed it. Close other apps, or use a smaller model.',
  installedModels: 'Available models',
  noInstalled: 'Nothing installed yet — pick a model below and download it.',
  installedHint:
    'The filled dot is the model this page manages: it starts with the app, and "Use as model" points the chat at it.',
  setActiveHint: 'Make this the managed model',
  priorityCloudOnly: 'Cloud only',
  priorityCloudFirst: 'Cloud first',
  priorityLocalFirst: 'Local first',
  priorityLocalOnly: 'Local only',
  priorityHint: {
    'cloud-only': 'Local models stay configured but are never selected.',
    'cloud-first': 'The provider you picked stays active; local models stay optional.',
    'local-first':
      'When a local model is ready it is used instead of the default provider. A provider you picked explicitly is never replaced.',
    'local-only':
      'Always use the local model when it is ready; otherwise the saved provider stands.',
  },
  reason: enReason,
}

const zh: LlmLabels = {
  ...en,
  machine: '机器性能与推荐',
  reprobe: '重新检测',
  probing: '正在检测…',
  cpu: 'CPU',
  threads: '线程',
  memory: '内存',
  gpu: 'GPU',
  noGpu: '未检测到独立显卡',
  vramUnknown: '显存未知',
  unified: '统一内存',
  modelDisk: '模型盘',
  free: '可用',
  unknown: '未知',
  budget: '可用预算',
  modeVram: '显存为主',
  modeUnified: '统一内存',
  modeHybrid: '核显 + 内存',
  modeCpu: '仅 CPU',
  recommend: '推荐模型',
  recommended: '推荐',
  alternatives: '备选',
  rejected: '不建议',
  reasonPrefix: '理由：',
  aboutTok: '约 {n} tok/s',
  needs: '需 {n} GB',
  cannotRun: '这台机器跑不动目录里的模型（预算 {n} GB）。建议继续使用 API 服务商。',
  useCloud: '继续使用 API 服务商',
  source: '下载来源',
  sourceAuto: '自动（国内优先）',
  sourceModelscope: '魔搭 ModelScope',
  sourceHuggingface: 'HuggingFace',
  sourceMirror: '自定义镜像',
  mirrorBase: '镜像地址',
  testSources: '测试连通性',
  testing: '测试中…',
  reachable: '{source}：{n} ms',
  unreachable: '{source}：不可达',
  download: '下载',
  cancel: '取消',
  downloading: '下载中',
  verifying: '校验中',
  installed: '已安装',
  remove: '删除',
  downloadSize: '{n} GB',
  modelSize: '大小',
  speedFast: '快',
  speedUsable: '可用',
  speedSlow: '勉强',
  speedUnusable: '不建议',
  verdictFits: '可运行',
  verdictPartial: '需部分卸载',
  verdictTooBig: '过重',
  priority: '优先级',
  priorityNote:
    '默认「本地优先」：本地模型就绪（已下载且运行时自检通过）时优先使用本地，否则自动使用 API 服务商。此选项在本地模型可用后生效。',
  kinds: '四类本地模型',
  comingSoon: '即将支持',
  runtime: '运行环境',
  running: '运行中',
  stopped: '未运行',
  runtimeMissing: '未找到',
  runtimeMissingHint:
    '还没有 llama.cpp 运行时。可直接在下方一键下载（带校验），或手动指定已有的 llama-server.exe 路径。',
  runtimeHint: 'llama-server.exe 的路径',
  detect: '检测',
  modelsFolder: '模型目录',
  start: '启动',
  stop: '停止',
  test: '测试',
  useLocal: '设为当前模型',
  stageRuntime: '运行时',
  stageConnect: '服务',
  stageChat: '对话',
  logs: '运行日志',
  downloadRuntime: '下载运行时（约 39 MB）',
  extracting: '解压中',
  chooseFile: '选择文件…',
  autoStart: '应用启动时自动启动管理的模型',
  parallelSlots: '并发数（并行槽位）',
  parallelHint:
    '同一模型可同时处理的请求数；大于 1 时启用 llama-server 并行槽位。每个槽位都需要一份上下文缓存，显存或内存不足时请调低；修改后会重启已运行的模型。',
  parallelSerial: '1 路（串行）',
  parallelWays: '{n} 路',
  decisionTitle: '本地决策模型',
  decisionCatalog: '决策模型目录',
  modelsFolderChange: '更改模型目录…',
  diskUsage: '磁盘占用',
  starting: '启动中…',
  stopping: '停止中…',
  resume: '继续下载',
  confirmDelete: '确认删除？',
  decisionAutoStart: '应用启动时自动启动决策模型',
  decisionAutoStartHint: '开启后，应用打开即启动该决策模型，路由无需手动启动。',
  decisionAutoStartNoModel: '请先选择一个决策模型——还没有可自动启动的模型。',
  modelsFolderHint: '模型默认放在系统盘；一个 3 GB 的模型需要约 4.5 GB 空闲。',
  alertDiskTitle: '磁盘空间不足',
  alertDiskBody:
    '这个模型需要的空间比当前目录可用的多。请清理磁盘，或把「模型目录」改到空间更大的盘，然后重新下载。',
  alertChecksumTitle: '下载文件损坏',
  alertChecksumBody: '文件校验不通过，已删除。请重新下载。',
  alertNetworkTitle: '下载失败',
  alertNetworkBody: '下载源没有响应。可以重试，或把下载来源切换为国内镜像。',
  alertUnknownTitle: '下载失败',
  alertUnknownBody: '下载因未知原因中断。',
  alertClose: '关闭',
  routeShadow: '影子',
  decisionShadow: '影子模式（只记录，不执行）',
  routeBudget:
    '提示词成本：整个技能目录若交给 LLM，每次请求约 {full} tokens；路由到单个技能约 {one} tokens（共 {n} 个技能）。',
  routeTitle: '路由诊断',
  routeHint: '决策模型会怎么选',
  routePlaceholder: '输入一句请求，例如：把标题放大一点',
  routeRun: '路由',
  routeNote:
    '这里不会执行任何操作：只显示决策模型会选哪个技能、有多大把握。低于 60% 时应用会改为询问用户而不是直接执行。',

  decisionNeedsConvert: '需转换后使用',
  decisionEnable: '使用本地决策模型',
  decisionEnableHint:
    '用一个小模型负责决策（选工具、出 JSON），大模型（本地或 API）负责写。它独立进程运行，不影响语言模型那一档。',
  decisionPick: '选择决策模型…',
  decisionNoModels:
    '还没有可用的决策模型——先在「本地模型」里下载 Kev-4B 这类 System One 决策模型。',
  decisionRoute: '什么时候使用',
  decisionFallback: '失败时回退到主模型',
  decisionRouteHint: '「需要工具/规划的回合」是最实用的那档：普通聊天仍走主模型，只有决策走本地。',
  decisionParams: '决策参数',
  decisionMaxTokens: '输出上限',
  decisionTemperature: '温度',
  decisionJson: '要求 JSON 输出',
  decisionParamsHint: '决策要短且确定：低温、小输出上限，上下文只要够装下提示即可。',
  decisionCandidates: '推荐的决策模型',
  decisionNoCandidates:
    '已安装的模型里还没有支持工具调用的。先安装一个（或导入带 chat template 的 GGUF）。',
  decisionUse: '设为决策模型',
  decisionCatalogHint: '只有支持 System One /v1/systemone 协议的模型才能作为决策模型。',
  decisionToggleCtx: '切换 8k / 16k',
  latencyInstant: '极快',
  latencyQuick: '快',
  latencySlow: '偏慢',
  importGguf: '导入本地 GGUF…',
  importing: '导入中…',
  autoStartHint: '开启后，应用打开即启动该模型，并把它的端点写入所有模型选择框——不需要再手动设置。',
  modelSetupTitle: '正在准备本地模型',
  modelSetupSubtitle: '正在后台下载缺少的模型，之后可在设置中修改。',
  modelSetupDecision: '决策模型',
  modelSetupEmbedding: '嵌入模型',
  modelSetupDone: '已就绪',
  modelSetupQueued: '等待中',
  modelSetupFailed: '失败',
  notInstalled: '未安装',
  imageDefaultModel: '默认使用模型',
  imageDefaultModelHint: '选择已下载或导入的本地生图模型，生成图片和自动启动默认使用它。',
  imageDefaultModelNone: '请选择模型',
  imageDefaultModelNoModels: '还没有已下载或导入的生图模型，请在下方下载或导入。',
  imageAutoStart: '项目开启自动启动',
  imageAutoStartHint: '勾选后，启动 EasyOffice 时自动运行上面选择的默认模型。',
  imageAutoStartNoModel: '请先选择默认使用模型。',
  llmLanShare: '语言模型局域网可访问',
  llmLanShareHint:
    '勾选后，本机正在运行的语言模型会对局域网开放，其他机器开启「自动检测局域网中可用模型」后即可发现并使用。',
  imageLanShare: '生图模型局域网可访问',
  imageLanShareHint:
    '勾选后，本机本地生图运行时会监听局域网；其他机器开启「自动检测局域网中可用模型」后即可使用该生图模型。',
  lanDiscover: '自动检测局域网中可用模型',
  lanDiscoverLlmHint: '勾选后自动发现局域网中其他机器共享的语言模型，并加入模型选择列表。',
  lanDiscoverImageHint:
    '勾选后自动发现局域网中其他机器共享的生图模型，可在图片界面的生图对话框中选择使用。',
  lanDiscoveredLlm: '已发现的语言模型',
  lanDiscoveredImage: '已发现的生图模型',
  lanDiscoveredNone: '暂未发现局域网中的可用模型。',
  lanAddress: '局域网地址：{address}',
  toolCalling: '支持工具',
  currentModel: '当前',
  contextShort: '上下文',
  windowShort: '实际',
  windowTight:
    '本机内存只能支撑较小的上下文窗口，带工具的文档对话可能会超出；建议关闭其他程序，或换用更小的模型。',
  installedModels: '可用模型列表',
  noInstalled: '还没有安装模型——在下方挑选并下载一个。',
  installedHint: '实心圆点表示本页管理的模型：它会被优先启动，「设为当前模型」也让对话使用它。',
  setActiveHint: '设为管理的模型',
  priorityCloudOnly: '仅云端',
  priorityCloudFirst: '云端优先',
  priorityLocalFirst: '本地优先',
  priorityLocalOnly: '仅本地',
  priorityHint: {
    'cloud-only': '本地模型只保留配置，从不参与选择。',
    'cloud-first': '保持你选的 API 服务商；本地模型仅作为可选。',
    'local-first': '本地模型就绪时替代默认服务商；你显式选过的服务商不会被替换。',
    'local-only': '本地就绪时一律用本地；未就绪时退回已保存的服务商。',
  },
  reason: zhReason,
}

const DICTS: Partial<Record<Lang, LlmLabels>> = { zh, 'zh-TW': zh, en }

/** Fill {name} placeholders; a missing param renders empty instead of "undefined". */
export function llmFill(template: string, params: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (_match, name: string) => String(params[name] ?? ''))
}

/**
 * Resolve a UI language to this pane's dictionary.
 *
 * Callers pass `document.documentElement.lang`, which is the BCP-47 tag
 * (`zh-CN`, `en-US`, `zh-TW`), not the `Lang` key — so the tag is reduced to its
 * base subtag first. Without that, `zh-CN` missed `DICTS('zh')` and fell through
 * to English, which is exactly the bug where this pane spoke English inside a
 * Chinese settings window.
 */
export function llmLabels(lang: string | undefined): LlmLabels {
  const tag = (lang ?? 'en').trim()
  if (tag in DICTS) return DICTS[tag as Lang]!
  const base = tag.split('-')[0]!.toLowerCase()
  // zh-TW / zh-HK read the traditional dictionary, the rest read their own language
  if (base === 'zh' && /^zh-(tw|hk|mo)/i.test(tag)) return DICTS['zh-TW']!
  return DICTS[base as Lang] ?? en
}
