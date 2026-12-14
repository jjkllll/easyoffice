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
  importGguf: string
  importing: string
  autoStartHint: string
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
  importGguf: 'Import GGUF…',
  importing: 'Importing…',
  autoStartHint:
    'When on, the app starts that model as soon as it opens, and its endpoint is written into every model picker — no manual step.',
  notInstalled: 'not installed',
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
  importGguf: '导入本地 GGUF…',
  importing: '导入中…',
  autoStartHint: '开启后，应用打开即启动该模型，并把它的端点写入所有模型选择框——不需要再手动设置。',
  notInstalled: '未安装',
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
