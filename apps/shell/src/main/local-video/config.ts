import { app } from 'electron'
import {
  copyFileSync,
  existsSync,
  linkSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { basename, extname, join } from 'node:path'
import { videoModelsRoot } from '../local-models/download'
import type {
  LocalVideoComponentFile,
  LocalVideoLora,
  LocalVideoSlotState,
  LocalVideoState,
  VideoRecipeId,
  VideoSlotId,
} from '../../shared/local-video-api'
import {
  LORA_FILE_EXTENSIONS,
  RECOMMENDED_RECIPE,
  RECOMMENDED_SLOTS,
  RECOMMENDED_TOTAL_BYTES,
  VIDEO_CATALOG_FILES,
  VIDEO_FILE_EXTENSIONS,
  VIDEO_RECIPES,
  VIDEO_SLOTS,
  catalogFileById,
  catalogFilesForSlot,
  slotDef,
} from './catalog'

export interface VideoConfigFile {
  recipe: VideoRecipeId
  slots: Partial<Record<VideoSlotId, string>>
}

export function videoRootDir(): string {
  const root = videoModelsRoot()
  mkdirSync(root, { recursive: true })
  return root
}

function activeConfigPath(): string {
  return join(app.getPath('userData'), 'models', 'video', 'active.json')
}

export function defaultVideoConfig(): VideoConfigFile {
  return { recipe: RECOMMENDED_RECIPE, slots: { ...RECOMMENDED_SLOTS } }
}

export function readVideoConfig(): VideoConfigFile {
  try {
    const raw = JSON.parse(readFileSync(activeConfigPath(), 'utf8')) as {
      recipe?: unknown
      slots?: unknown
    }
    const recipe = VIDEO_RECIPES.some((item) => item.id === raw.recipe)
      ? (raw.recipe as VideoRecipeId)
      : RECOMMENDED_RECIPE
    const slots: Partial<Record<VideoSlotId, string>> = {}
    if (raw.slots && typeof raw.slots === 'object' && !Array.isArray(raw.slots)) {
      for (const [key, value] of Object.entries(raw.slots as Record<string, unknown>)) {
        if (typeof value === 'string' && value.trim() && slotDef(key as VideoSlotId)) {
          slots[key as VideoSlotId] = value.trim()
        }
      }
    }
    return { recipe, slots }
  } catch {
    return defaultVideoConfig()
  }
}

export function writeVideoConfig(config: VideoConfigFile): void {
  const path = activeConfigPath()
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, JSON.stringify(config, null, 2), 'utf8')
}

export function setVideoRecipe(recipe: unknown): VideoRecipeId {
  const next = VIDEO_RECIPES.some((item) => item.id === recipe)
    ? (recipe as VideoRecipeId)
    : RECOMMENDED_RECIPE
  writeVideoConfig({ ...readVideoConfig(), recipe: next })
  return next
}

export function resetRecommendedVideoConfig(): VideoConfigFile {
  const config = defaultVideoConfig()
  writeVideoConfig(config)
  return config
}

function normalizeFileId(fileId: string): string {
  return fileId.replace(/\\/g, '/').replace(/^\/+/, '')
}

export function managedPathForFileId(fileId: string): string | null {
  const normalized = normalizeFileId(fileId)
  if (!normalized || normalized.includes('..')) return null
  const root = videoRootDir()
  const target = join(root, normalized)
  const resolvedRoot = join(root)
  if (!target.startsWith(resolvedRoot)) return null
  return target
}

export function fileInSlotCategories(slotId: VideoSlotId, fileId: string): boolean {
  const slot = slotDef(slotId)
  if (!slot) return false
  const normalized = normalizeFileId(fileId)
  return slot.categories.some((category) => normalized.startsWith(`${category}/`))
}

export function selectVideoComponent(slotId: unknown, fileId: unknown): LocalVideoState {
  const id = typeof slotId === 'string' ? (slotId as VideoSlotId) : null
  if (!id || !slotDef(id)) throw new Error('未知的视频模型组件')
  const config = readVideoConfig()
  const next = typeof fileId === 'string' ? normalizeFileId(fileId.trim()) : ''
  if (next) {
    if (!fileInSlotCategories(id, next)) throw new Error('该文件不属于当前组件类别')
    if (!managedPathForFileId(next)) throw new Error('无效的模型文件路径')
    config.slots[id] = next
  } else {
    delete config.slots[id]
  }
  writeVideoConfig(config)
  return buildVideoState()
}

function catalogTargetPath(file: { slotId: VideoSlotId; fileName: string }): {
  category: string
  path: string
} {
  const slot = slotDef(file.slotId)
  const category = slot?.categories[0] ?? 'diffusion_models'
  return { category, path: join(videoRootDir(), category, file.fileName) }
}

function fileInstalled(path: string, expectedSize?: number): boolean {
  try {
    const stat = statSync(path)
    if (!stat.isFile() || stat.size <= 0) return false
    return expectedSize === undefined || stat.size === expectedSize
  } catch {
    return false
  }
}

function scanCategoryFiles(slotId: VideoSlotId): LocalVideoComponentFile[] {
  const slot = slotDef(slotId)
  if (!slot) return []
  const root = videoRootDir()
  const catalogNames = new Set(
    VIDEO_CATALOG_FILES.map((file) => {
      const catalogSlot = slotDef(file.slotId)
      return `${catalogSlot?.categories[0] ?? 'diffusion_models'}/${file.fileName}`
    }),
  )
  const out: LocalVideoComponentFile[] = []
  for (const category of slot.categories) {
    const dir = join(root, category)
    let names: string[]
    try {
      names = readdirSync(dir)
    } catch {
      continue
    }
    for (const name of names) {
      const ext = extname(name).toLowerCase()
      if (!VIDEO_FILE_EXTENSIONS.includes(ext)) continue
      const id = `${category}/${name}`
      if (catalogNames.has(id)) continue
      let sizeBytes: number
      try {
        const stat = statSync(join(dir, name))
        if (!stat.isFile()) continue
        sizeBytes = stat.size
      } catch {
        continue
      }
      out.push({
        id,
        slotId,
        label: `本地 · ${name}`,
        category,
        fileName: name,
        sizeBytes,
        source: 'local',
        installed: true,
      })
    }
  }
  return out
}

export function slotFiles(slotId: VideoSlotId): LocalVideoComponentFile[] {
  const slot = slotDef(slotId)
  if (!slot) return []
  const catalog = catalogFilesForSlot(slotId).map((file) => {
    const target = catalogTargetPath(file)
    return {
      componentId: file.id,
      id: `${target.category}/${file.fileName}`,
      slotId,
      label: file.label,
      category: target.category,
      fileName: file.fileName,
      sizeBytes: file.sizeBytes,
      repo: file.repo,
      remotePath: file.remotePath,
      sha256: file.sha256,
      source: 'catalog' as const,
      ...(file.recommended ? { recommended: true } : {}),
      installed: fileInstalled(target.path, file.sizeBytes),
    }
  })
  return [...catalog, ...scanCategoryFiles(slotId)]
}

function buildSlotState(slotId: VideoSlotId, config: VideoConfigFile): LocalVideoSlotState {
  const slot = slotDef(slotId)!
  const files = slotFiles(slotId)
  const selectedFileId = config.slots[slotId] ?? null
  const selectedFile = selectedFileId ? files.find((file) => file.id === selectedFileId) : undefined
  return {
    id: slot.id,
    label: slot.label,
    description: slot.description,
    required: slot.required,
    categories: slot.categories,
    selectedFileId,
    selectedLabel: selectedFile?.label ?? selectedFileId?.split('/').pop() ?? null,
    selectedInstalled: selectedFile?.installed ?? false,
    files,
  }
}

export function listVideoLoras(): LocalVideoLora[] {
  const dir = join(videoRootDir(), 'loras')
  try {
    return readdirSync(dir)
      .filter((name) => LORA_FILE_EXTENSIONS.includes(extname(name).toLowerCase()))
      .map((name) => {
        let sizeBytes: number
        try {
          const stat = statSync(join(dir, name))
          if (!stat.isFile()) return null
          sizeBytes = stat.size
        } catch {
          return null
        }
        return {
          id: `loras/${name}`,
          name: name.replace(new RegExp(`${extname(name).replace('.', '\\.')}$`, 'i'), ''),
          fileName: name,
          sizeBytes,
        }
      })
      .filter((item): item is LocalVideoLora => item !== null)
  } catch {
    return []
  }
}

export function importVideoComponent(
  slotId: unknown,
  sourcePath: string,
): {
  fileId: string
  state: LocalVideoState
} {
  const id = typeof slotId === 'string' ? (slotId as VideoSlotId) : null
  const slot = id ? slotDef(id) : null
  if (!id || !slot) throw new Error('未知的视频模型组件')
  if (!sourcePath || !existsSync(sourcePath)) throw new Error('找不到本地模型文件')
  const fileName = basename(sourcePath)
  const ext = extname(fileName).toLowerCase()
  if (!VIDEO_FILE_EXTENSIONS.includes(ext)) {
    throw new Error(`不支持的模型文件格式（支持 ${VIDEO_FILE_EXTENSIONS.join(' ')}）`)
  }
  let stat
  try {
    stat = statSync(sourcePath)
  } catch {
    throw new Error('无法读取本地模型文件')
  }
  if (!stat.isFile() || stat.size <= 0) throw new Error('文件不是有效的模型文件')
  const category = slot.categories[0]!
  const dir = join(videoRootDir(), category)
  mkdirSync(dir, { recursive: true })
  let targetName = fileName
  let target = join(dir, targetName)
  if (existsSync(target) && target !== sourcePath) {
    const stem = fileName.slice(0, -ext.length)
    targetName = `${stem}-local${ext}`
    target = join(dir, targetName)
    let suffix = 2
    while (existsSync(target) && target !== sourcePath) {
      targetName = `${stem}-local-${suffix++}${ext}`
      target = join(dir, targetName)
    }
  }
  if (target !== sourcePath) {
    try {
      linkSync(sourcePath, target)
    } catch {
      copyFileSync(sourcePath, target)
    }
  }
  const fileId = `${category}/${targetName}`
  const config = readVideoConfig()
  config.slots[id] = fileId
  writeVideoConfig(config)
  return { fileId, state: buildVideoState() }
}

export function importVideoLora(sourcePath: string): {
  id: string
  state: LocalVideoState
} {
  if (!sourcePath || !existsSync(sourcePath)) throw new Error('找不到本地 LoRA 文件')
  const fileName = basename(sourcePath)
  const ext = extname(fileName).toLowerCase()
  if (!LORA_FILE_EXTENSIONS.includes(ext)) {
    throw new Error(`不支持的 LoRA 文件格式（支持 ${LORA_FILE_EXTENSIONS.join(' ')}）`)
  }
  const dir = join(videoRootDir(), 'loras')
  mkdirSync(dir, { recursive: true })
  let targetName = fileName
  let target = join(dir, targetName)
  if (existsSync(target) && target !== sourcePath) {
    const stem = fileName.slice(0, -ext.length)
    targetName = `${stem}-local${ext}`
    target = join(dir, targetName)
    let suffix = 2
    while (existsSync(target) && target !== sourcePath) {
      targetName = `${stem}-local-${suffix++}${ext}`
      target = join(dir, targetName)
    }
  }
  if (target !== sourcePath) {
    try {
      linkSync(sourcePath, target)
    } catch {
      copyFileSync(sourcePath, target)
    }
  }
  return { id: `loras/${targetName}`, state: buildVideoState() }
}

export function removeVideoFile(fileIdInput: unknown): LocalVideoState {
  const fileId = typeof fileIdInput === 'string' ? normalizeFileId(fileIdInput.trim()) : ''
  if (!fileId) throw new Error('缺少文件标识')
  const target = managedPathForFileId(fileId)
  if (!target) throw new Error('无效的模型文件路径')
  if (existsSync(target)) rmSync(target, { force: true })
  const config = readVideoConfig()
  for (const [slotId, value] of Object.entries(config.slots)) {
    if (value === fileId) delete config.slots[slotId as VideoSlotId]
  }
  writeVideoConfig(config)
  return buildVideoState()
}

export function removeVideoLora(idInput: unknown): LocalVideoState {
  const id = typeof idInput === 'string' ? normalizeFileId(idInput.trim()) : ''
  if (!id.startsWith('loras/')) throw new Error('无效的 LoRA 文件')
  const target = managedPathForFileId(id)
  if (!target) throw new Error('无效的 LoRA 文件路径')
  if (existsSync(target)) rmSync(target, { force: true })
  return buildVideoState()
}

export function missingVideoComponents(config: VideoConfigFile): string[] {
  const missing: string[] = []
  for (const slot of VIDEO_SLOTS) {
    if (!slot.required) continue
    const fileId = config.slots[slot.id]
    const path = fileId ? managedPathForFileId(fileId) : null
    if (!fileId || !path || !existsSync(path)) missing.push(`${slot.label} 未安装`)
  }
  const vaeId = config.slots.vae
  const taeId = config.slots.tae
  const hasVae = Boolean(vaeId && existsSync(managedPathForFileId(vaeId) ?? ''))
  const hasTae = Boolean(taeId && existsSync(managedPathForFileId(taeId) ?? ''))
  if (!hasVae && !hasTae) missing.push('视频 VAE / TAE 至少需要安装一个')
  return missing
}

export function videoConfigFileForSelection(config: VideoConfigFile): VideoConfigFile {
  return { recipe: config.recipe, slots: { ...config.slots } }
}

export function buildVideoState(runtime?: LocalVideoState['runtime']): LocalVideoState {
  const config = readVideoConfig()
  const missing = missingVideoComponents(config)
  return {
    modelsRoot: videoRootDir(),
    config: videoConfigFileForSelection(config),
    recipes: VIDEO_RECIPES.map((recipe) => ({ ...recipe })),
    slots: VIDEO_SLOTS.map((slot) => buildSlotState(slot.id, config)),
    loras: listVideoLoras(),
    ready: missing.length === 0,
    missing,
    runtime: runtime ?? {
      available: false,
      path: '',
      source: 'missing',
      version: '',
      backend: 'cpu',
      devices: [],
      gpuDevice: null,
      running: false,
      port: 0,
      logTail: [],
      recipeSupported: null,
      recipes: [],
    },
    recommended: {
      recipe: RECOMMENDED_RECIPE,
      slots: { ...RECOMMENDED_SLOTS },
      totalBytes: RECOMMENDED_TOTAL_BYTES,
    },
  }
}

export function catalogFilePath(slotId: VideoSlotId, fileName: string): string {
  const slot = slotDef(slotId)
  const category = slot?.categories[0] ?? 'diffusion_models'
  return join(videoRootDir(), category, fileName)
}

export function catalogFileTarget(file: { slotId: VideoSlotId; fileName: string }): {
  category: string
  path: string
} {
  return catalogTargetPath(file)
}

export function catalogFileByAnyId(componentId: string): ReturnType<typeof catalogFileById> {
  return catalogFileById(componentId)
}

export function allCatalogFiles(): typeof VIDEO_CATALOG_FILES {
  return VIDEO_CATALOG_FILES
}
