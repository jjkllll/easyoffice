import { BrowserWindow, WebContentsView, app, dialog, ipcMain, type WebContents } from 'electron'
import { existsSync, readFileSync, rmSync, statSync, writeFileSync, createWriteStream } from 'node:fs'
import { basename, extname, join } from 'node:path'
import { rendererUrl } from '@easyoffice/electron-utils'
import {
  MODELS,
  MODEL_HOSTS,
  formatModelSize,
  isUsableModel,
  modelById,
  modelUrl,
  pickModelHost,
  type ModelHost,
  type ModelSpec,
} from '../shared/ai-model'

/** Where the shell's renderer output lives; set once by the shell (or standalone). */
export interface ImageRuntimePaths {
  preloadPath: string
  /** dev server URL (vite); absent in a packaged build */
  rendererUrl?: string
}

let runtime: ImageRuntimePaths = { preloadPath: '' }

export function configureImageRuntime(paths: ImageRuntimePaths): void {
  runtime = paths
}

const IMAGE_EXTENSIONS = ['png', 'jpg', 'jpeg', 'webp', 'bmp', 'gif', 'avif']
/** Accepts anything Chromium can decode; the editor re-encodes to the chosen format. */
const MAX_INPUT_BYTES = 128 * 1024 * 1024

/** File paths granted to each view: open saves and reads only touch these. */
const allowedByWc = new Map<number, string>()

function windowFor(sender: WebContents): BrowserWindow | null {
  return BrowserWindow.fromWebContents(sender) ?? null
}

/** One tab's view. The editor lives in the renderer; this side owns file IO. */
export function createImageView(openPath?: string): WebContentsView {
  registerImageIpc()
  const view = new WebContentsView({
    webPreferences: {
      preload: runtime.preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  })
  // Capture the id now: after 'destroyed' the view no longer exposes usable
  // webContents, and reading .id inside the handler throws on every quit.
  const webContentsId = view.webContents.id
  allowedByWc.set(webContentsId, '')
  view.webContents.once('destroyed', () => {
    allowedByWc.delete(webContentsId)
    dirtyByWc.delete(webContentsId)
    recoveryByWc.delete(webContentsId)
    closeSaveWaiters.delete(webContentsId)
  })
  if (openPath) {
    // The renderer subscribes after mount; deliver once the page has loaded.
    const contents = view.webContents
    contents.once('did-finish-load', () => {
      if (!contents.isDestroyed()) contents.send('image:open-path', openPath)
    })
  }
  void view.webContents.loadURL(rendererUrl(runtime.rendererUrl, 'image'))
  return view
}

let ipcRegistered = false

function registerImageIpc(): void {
  if (ipcRegistered) return
  ipcRegistered = true

  ipcMain.handle('image:open-dialog', async (event) => {
    const win = windowFor(event.sender)
    const result = await dialog.showOpenDialog(win ?? undefined!, {
      title: '打开图片',
      properties: ['openFile'],
      filters: [{ name: '图片', extensions: IMAGE_EXTENSIONS }],
    })
    if (result.canceled || !result.filePaths[0]) return null
    return readImage(event.sender, result.filePaths[0])
  })

  ipcMain.handle('image:read', (event, path: unknown) => {
    if (typeof path !== 'string') return null
    return readImage(event.sender, path)
  })

  /**
   * Save the encoded bytes the renderer produced. The dialog's default file name
   * and filters follow the format the user picked, so a WebP export does not
   * default to .png.
   */
  ipcMain.handle('image:save', async (event, payload: unknown) => {
    const win = windowFor(event.sender)
    const request = (payload ?? {}) as { data?: unknown; format?: unknown; name?: unknown }
    const format = typeof request.format === 'string' ? request.format.toLowerCase() : 'jpeg'
    const ext = format === 'jpg' ? 'jpeg' : format
    const bytes = extractBytes(request.data)
    if (!bytes) return null
    const suggested =
      typeof request.name === 'string' && request.name.trim() ? request.name.trim() : `image.${ext === 'jpeg' ? 'jpg' : ext}`
    const target = await dialog.showSaveDialog(win ?? undefined!, {
      title: '保存图片',
      defaultPath: suggested,
      filters: [{ name: ext.toUpperCase(), extensions: [ext === 'jpeg' ? 'jpg' : ext] }],
    })
    if (target.canceled || !target.filePath) return null
    const { writeFileSync } = await import('node:fs')
    writeFileSync(target.filePath, bytes)
    return { path: target.filePath, size: bytes.length }
  })

  /** Batch: pick many inputs, then a folder to write the converted copies into. */
  ipcMain.handle('image:batch-pick', async (event) => {
    const win = windowFor(event.sender)
    const result = await dialog.showOpenDialog(win ?? undefined!, {
      title: '选择要批量处理的图片',
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: '图片', extensions: IMAGE_EXTENSIONS }],
    })
    if (result.canceled) return []
    for (const path of result.filePaths) allowedByWc.set(event.sender.id, path)
    return result.filePaths
  })

  ipcMain.handle('image:batch-dir', async (event) => {
    const win = windowFor(event.sender)
    const result = await dialog.showOpenDialog(win ?? undefined!, {
      title: '选择输出文件夹',
      properties: ['openDirectory', 'createDirectory'],
    })
    if (result.canceled || !result.filePaths[0]) return null
    return result.filePaths[0]
  })

  /**
   * Write one converted copy into the chosen folder. A name already taken gets
   * "-1", "-2": batch output must never overwrite the originals or each other.
   */
  ipcMain.handle(
    'image:batch-save',
    async (_event, payload: unknown) => {
      const request = (payload ?? {}) as { dir?: unknown; name?: unknown; data?: unknown }
      const dir = typeof request.dir === 'string' ? request.dir : ''
      const name = typeof request.name === 'string' ? request.name : ''
      const bytes = extractBytes(request.data)
      if (!dir || !name || !bytes) return null
      const { existsSync } = await import('node:fs')
      const { extname, join } = await import('node:path')
      const stem = name.slice(0, name.length - extname(name).length)
      const ext = extname(name)
      let target = join(dir, name)
      for (let n = 1; existsSync(target); n++) target = join(dir, `${stem}-${n}${ext}`)
      const { writeFileSync } = await import('node:fs')
      writeFileSync(target, bytes)
      return { path: target, size: bytes.length }
    },
  )

  // ---- AI background removal: the weights are downloaded on demand ----
  ipcMain.handle('image:ai-model-status', (_event, id: unknown) => {
    if (typeof id !== 'string') return MODELS.map((model) => aiModelStatus(model))
    return aiModelStatus(modelById(id))
  })
  ipcMain.handle('image:ai-model-delete', (_event, id: unknown) => {
    const model = modelById(typeof id === 'string' ? id : '')
    try {
      const path = aiModelPath(model)
      if (existsSync(path)) rmSync(path, { force: true })
    } catch {
      // a locked file is not a reason to fail the whole call
    }
    return aiModelStatus(model)
  })
  ipcMain.handle('image:ai-model-bytes', (_event, id: unknown) => {
    // read once per download: the renderer keeps the session, not the array
    try {
      return new Uint8Array(readFileSync(aiModelPath(modelById(typeof id === 'string' ? id : ''))))
    } catch {
      return null
    }
  })
  ipcMain.handle('image:ai-model-download', async (event, id: unknown) => {
    const model = modelById(typeof id === 'string' ? id : '')
    if (aiModelStatus(model).downloaded) return { ok: true, ...aiModelStatus(model) }
    const host = await pickReachableHost()
    const target = aiModelPath(model)
    const partial = `${target}.part`
    try {
      const res = await fetch(modelUrl(host, model), { redirect: 'follow' })
      if (!res.ok || !res.body) return { ok: false, error: `下载失败（HTTP ${res.status}）` }
      const total = Number(res.headers.get('content-length') ?? 0)
      const file = createWriteStream(partial)
      let received = 0
      let lastSent = 0
      for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
        file.write(chunk)
        received += chunk.byteLength
        // throttle: a 200 MB download at one event per chunk would flood the UI
        if (received - lastSent > 2 * 1024 * 1024) {
          lastSent = received
          if (!event.sender.isDestroyed()) {
            event.sender.send('image:ai-model-progress', {
              received,
              total,
              host: host.label,
              id: model.id,
            })
          }
        }
      }
      await new Promise<void>((resolve, reject) => {
        file.end(() => resolve())
        file.on('error', reject)
      })
      const bytes = readFileSync(partial)
      if (!isUsableModel(bytes, model)) {
        rmSync(partial, { force: true })
        return { ok: false, error: '下载的文件不是有效的模型（内容过小或格式不对）' }
      }
      writeFileSync(target, bytes)
      rmSync(partial, { force: true })
      if (!event.sender.isDestroyed()) {
        event.sender.send('image:ai-model-progress', {
          received: bytes.byteLength,
          total: bytes.byteLength,
          host: host.label,
          done: true,
        })
      }
      return { ok: true, ...aiModelStatus(model) }
    } catch (error) {
      rmSync(partial, { force: true })
      return { ok: false, error: `下载失败：${String(error).slice(0, 120)}` }
    }
  })

  /** the renderer reports whether it holds edits that are not exported yet */
  ipcMain.handle('image:set-dirty', (event, dirty: unknown) => {
    if (dirty === true) dirtyByWc.set(event.sender.id, true)
    else dirtyByWc.delete(event.sender.id)
    return true
  })

  /** the close prompt's Export branch finishes here */
  ipcMain.handle('image:close-export-result', (event, ok: unknown) => {
    const waiter = closeSaveWaiters.get(event.sender.id)
    if (waiter) {
      closeSaveWaiters.delete(event.sender.id)
      waiter(ok === true)
    }
    return true
  })

  /** 30s dirty snapshot: the ops stack plus, for untitled work, the opened picture */
  ipcMain.handle('image:write-recovery', async (event, payload: unknown) => {
    const request = (payload ?? {}) as { ops?: unknown; sourceDataUrl?: unknown; name?: unknown }
    if (!Array.isArray(request.ops) || request.ops.length === 0) {
      clearRecoveryCopy(event.sender.id)
      return true
    }
    try {
      const { mkdirSync } = await import('node:fs')
      mkdirSync(recoveryDir(), { recursive: true })
      const body: ImageRecovery = { ops: request.ops }
      if (typeof request.sourceDataUrl === 'string') body.sourceDataUrl = request.sourceDataUrl
      if (typeof request.name === 'string') body.name = request.name
      writeFileSync(recoveryPathFor(event.sender.id), JSON.stringify(body), 'utf8')
      recoveryByWc.set(event.sender.id, '1')
    } catch (error) {
      console.warn('[image] could not write the recovery copy:', error)
    }
    return true
  })

  /** asked once when a picture is opened (or a tab restored) */
  ipcMain.handle('image:read-recovery', (event) => readRecoveryCopy(event.sender.id))

  ipcMain.handle('image:clear-recovery', (event) => {
    clearRecoveryCopy(event.sender.id)
    return true
  })

  ipcMain.handle('image:print', async (event) => {
    const win = windowFor(event.sender)
    if (!win) return false
    win.webContents.print()
    return true
  })
}


// ── Unsaved edits: a dirty flag per view, a close prompt, and a recovery copy ──

const dirtyByWc = new Map<number, boolean>()
/** the file each view is editing, for the recovery copy's name */
const recoveryByWc = new Map<number, string>()
const closeSaveWaiters = new Map<number, (ok: boolean) => void>()

export function imageIsDirty(webContentsId: number): boolean {
  return dirtyByWc.get(webContentsId) === true
}

const recoveryDir = (): string => join(app.getPath('userData'), 'image-recovery')
const recoveryPathFor = (webContentsId: number): string =>
  join(recoveryDir(), `${webContentsId}.json`)

/**
 * Close guard: true means proceed. An image tab has no in-place save (the
 * editor exports a copy), so the prompt offers Export / Don't export / Cancel
 * rather than Save. Untouched tabs pass straight through.
 */
export async function requestImageClose(
  contents: WebContents,
  parent?: BrowserWindow | null,
): Promise<boolean> {
  if (!imageIsDirty(contents.id) || contents.isDestroyed()) return true
  const options = {
    type: 'warning' as const,
    message: '有未导出的修改',
    detail: '关闭这张图片前要先导出吗？未导出的处理步骤不会保留。',
    buttons: ['导出…', '不导出', '取消'],
    defaultId: 0,
    cancelId: 2,
    noLink: true,
  }
  const { response } =
    parent && !parent.isDestroyed()
      ? await dialog.showMessageBox(parent, options)
      : await dialog.showMessageBox(options)
  if (response === 2) return false
  if (response === 1) {
    clearRecoveryCopy(contents.id)
    return true
  }
  // Export: let the renderer run its export flow and report back
  return new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => {
      closeSaveWaiters.delete(contents.id)
      resolve(false)
    }, 120_000)
    closeSaveWaiters.set(contents.id, (ok) => {
      clearTimeout(timer)
      resolve(ok)
    })
    contents.send('image:close-export-request')
  })
}

function clearRecoveryCopy(webContentsId: number): void {
  try {
    rmSync(recoveryPathFor(webContentsId), { force: true })
  } catch {
    /* nothing to clean */
  }
}

export interface ImageRecovery {
  ops: unknown[]
  /** the picture as it was opened, when the original is gone (untitled work) */
  sourceDataUrl?: string
  name?: string
}

function readRecoveryCopy(webContentsId: number): ImageRecovery | null {
  try {
    const raw = readFileSync(recoveryPathFor(webContentsId), 'utf8')
    const parsed = JSON.parse(raw) as ImageRecovery
    return Array.isArray(parsed?.ops) ? parsed : null
  } catch {
    return null
  }
}

/** Where a downloaded weight lives (per user profile, not per install). */
function aiModelPath(model: ModelSpec): string {
  return join(app.getPath('userData'), 'models', `${model.id}.onnx`)
}

export interface AiModelStatus {
  id: string
  downloaded: boolean
  bytes: number
  size: string
  path: string
}

function aiModelStatus(model: ModelSpec = modelById('birefnet-lite')): AiModelStatus {
  const path = aiModelPath(model)
  try {
    const bytes = statSync(path).size
    return { id: model.id, downloaded: bytes >= model.minBytes, bytes, size: formatModelSize(bytes), path }
  } catch {
    return { id: model.id, downloaded: false, bytes: 0, size: formatModelSize(0), path }
  }
}

/**
 * Pick the host to download from: a mirror that answers a tiny HEAD request wins,
 * then HuggingFace. Both serve the same bytes; the mirror is the only workable
 * option for users who cannot reach huggingface.co.
 */
async function pickReachableHost(): Promise<ModelHost> {
  const reachable = { mirror: false, huggingface: false } as Record<ModelHost['id'], boolean>
  await Promise.all(
    MODEL_HOSTS.map(async (host) => {
      try {
        const controller = new AbortController()
        const timer = setTimeout(() => controller.abort(), 4000)
        const probe = MODELS[0]!
        const res = await fetch(`${host.root}/${modelUrl(host, probe).split(`${host.root}/`)[1]}`, {
          method: 'HEAD',
          signal: controller.signal,
          redirect: 'follow',
        })
        clearTimeout(timer)
        reachable[host.id] = res.ok
      } catch {
        reachable[host.id] = false
      }
    }),
  )
  return pickModelHost(reachable)
}

function extractBytes(payload: unknown): Buffer | null {
  if (payload instanceof Uint8Array) return Buffer.from(payload)
  if (payload instanceof ArrayBuffer) return Buffer.from(payload)
  if (Array.isArray(payload)) return Buffer.from(payload as number[])
  return null
}

/** Read one image and hand it to the renderer with a data URL. */
function readImage(
  sender: WebContents,
  path: string,
): { path: string; name: string; mime: string; dataUrl: string; size: number } | null {
  try {
    const bytes = readFileSync(path)
    if (bytes.byteLength > MAX_INPUT_BYTES) return null
    const ext = extname(path).slice(1).toLowerCase()
    const mime =
      ext === 'jpg' || ext === 'jpeg'
        ? 'image/jpeg'
        : ext === 'webp'
          ? 'image/webp'
          : ext === 'gif'
            ? 'image/gif'
            : ext === 'bmp'
              ? 'image/bmp'
              : ext === 'avif'
                ? 'image/avif'
                : 'image/png'
    allowedByWc.set(sender.id, path)
    return {
      path,
      name: basename(path),
      mime,
      dataUrl: `data:${mime};base64,${bytes.toString('base64')}`,
      size: bytes.byteLength,
    }
  } catch {
    return null
  }
}