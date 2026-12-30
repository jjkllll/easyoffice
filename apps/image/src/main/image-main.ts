import {
  BrowserWindow,
  WebContentsView,
  app,
  dialog,
  ipcMain,
  webContents,
  type WebContents,
} from 'electron'
import {
  existsSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
  createWriteStream,
} from 'node:fs'
import { basename, extname, join } from 'node:path'
import { rendererUrl } from '@easyoffice/electron-utils'
import { createHash } from 'node:crypto'
import { gunzipSync } from 'node:zlib'
import {
  MODELS,
  MODEL_HOSTS,
  formatModelSize,
  isUsableModel,
  modelById,
  modelUrl,
  type ModelSpec,
} from '../shared/ai-model'
import { bundledMattingModelPath } from './bundled-model'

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

/** Whether this webContents belongs to an image editor tab (used to gate local generation). */
export function isImageView(webContentsId: number): boolean {
  return allowedByWc.has(webContentsId)
}

const IMAGE_EXTENSIONS = ['png', 'jpg', 'jpeg', 'webp', 'bmp', 'gif', 'avif', 'svg']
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

/** Tell every image view that a weight changed: cached ONNX sessions must go. */
export function broadcastAiModelChanged(id: string): void {
  for (const contents of webContents.getAllWebContents()) {
    if (!contents.isDestroyed()) contents.send('image:ai-model-changed', id)
  }
}

export function registerImageIpc(): void {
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
      typeof request.name === 'string' && request.name.trim()
        ? request.name.trim()
        : `image.${ext === 'jpeg' ? 'jpg' : ext}`
    const target = await dialog.showSaveDialog(win ?? undefined!, {
      title:
        ext === 'pdf' ? '保存 PDF' : ['webm', 'mp4', 'avi'].includes(ext) ? '保存视频' : '保存图片',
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
  ipcMain.handle('image:batch-save', async (_event, payload: unknown) => {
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
  })

  // ---- AI background removal: the weights are downloaded on demand ----
  ipcMain.handle('image:ai-model-status', (_event, id: unknown) => {
    if (typeof id !== 'string') return MODELS.map((model) => aiModelStatus(model))
    return aiModelStatus(modelById(id))
  })
  ipcMain.handle('image:ai-model-delete', (_event, id: unknown) => {
    broadcastAiModelChanged(typeof id === 'string' ? id : '')
    const model = modelById(typeof id === 'string' ? id : '')
    try {
      const path = userAiModelPath(model)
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
  /**
   * Download one weight. Every host is tried in order (the domestic mirror first)
   * instead of picking one by a HEAD probe: a mirror that answers HEAD but 403s
   * the CDN redirect, or an unreachable origin, used to end up as a bare
   * "fetch failed" with no fallback.
   */
  ipcMain.handle('image:ai-model-download', async (event, id: unknown) => {
    const model = modelById(typeof id === 'string' ? id : '')
    if (aiModelStatus(model).downloaded) return { ok: true, ...aiModelStatus(model) }
    const target = userAiModelPath(model)
    const partial = `${target}.part`
    const failures: string[] = []
    // ordered fastest-first: the domestic npm copy, then the domestic HF mirror,
    // then huggingface (which is often unreachable)
    type Source = { label: string; kind: 'onnx' | 'npm'; url: string }
    const sources: Source[] = [
      ...(model.npmTarball
        ? [{ label: '国内加速', kind: 'npm' as const, url: model.npmTarball.url }]
        : []),
      ...MODEL_HOSTS.map((host) => ({
        label: host.label,
        kind: 'onnx' as const,
        url: modelUrl(host, model),
      })),
    ]
    for (const source of sources) {
      try {
        const res = await fetch(source.url, { redirect: 'follow' })
        if (!res.ok || !res.body) {
          failures.push(`${source.label}: HTTP ${res.status}`)
          continue
        }
        const total = Number(res.headers.get('content-length') ?? 0)
        const file = createWriteStream(partial)
        // an error must reach this promise, or a broken write looks like success
        const errored = new Promise<never>((_, reject) => file.once('error', reject))
        let received = 0
        let lastSent = 0
        const body = res.body as unknown as AsyncIterable<Uint8Array>
        const written = (async (): Promise<void> => {
          for await (const chunk of body) {
            file.write(chunk)
            received += chunk.byteLength
            // throttle: a 200 MB download at one event per chunk would flood the UI
            if (received - lastSent > 2 * 1024 * 1024) {
              lastSent = received
              if (!event.sender.isDestroyed()) {
                event.sender.send('image:ai-model-progress', {
                  received,
                  total,
                  host: source.label,
                  id: model.id,
                })
              }
            }
          }
          await new Promise<void>((resolve) => file.end(() => resolve()))
        })()
        await Promise.race([written, errored])
        if (source.kind === 'npm' && model.npmTarball) {
          // the tarball holds the weight under package/: pull the member out
          const member = readTarMember(readFileSync(partial), model.npmTarball.member)
          rmSync(partial, { force: true })
          if (!member) {
            failures.push(`${source.label}: 压缩包内没有模型文件`)
            continue
          }
          writeFileSync(partial, member)
        }
        const bytes = readFileSync(partial)
        if (!isUsableModel(bytes, model)) {
          rmSync(partial, { force: true })
          failures.push(`${source.label}: 拿到的不是模型文件`)
          continue
        }
        // A short body or a damaged transfer yields a file of the right size that
        // ORT refuses to parse ("protobuf parsing failed"); the digest is the only
        // thing that turns that into "download again".
        if (total > 0 && received !== total) {
          rmSync(partial, { force: true })
          failures.push(`${source.label}: 不完整 ${received}/${total} 字节`)
          continue
        }
        const digest = createHash('sha256').update(bytes).digest('hex')
        if (model.sha256 && digest !== model.sha256) {
          rmSync(partial, { force: true })
          failures.push(`${source.label}: 校验失败`)
          continue
        }
        writeFileSync(target, bytes)
        rmSync(partial, { force: true })
        broadcastAiModelChanged(model.id)
        if (!event.sender.isDestroyed()) {
          event.sender.send('image:ai-model-progress', {
            received: bytes.byteLength,
            total: bytes.byteLength,
            host: source.label,
            done: true,
          })
        }
        return { ok: true, ...aiModelStatus(model) }
      } catch (error) {
        rmSync(partial, { force: true })
        failures.push(`${source.label}: ${String(error).slice(0, 80)}`)
      }
    }
    return { ok: false, error: failures.join(' · ') || '没有可用的下载地址' }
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

/** Read one member out of a gzipped tar (a small, self-contained reader). */
function readTarMember(tgz: Buffer, member: string): Buffer | null {
  let tar: Buffer
  try {
    tar = gunzipSync(tgz)
  } catch {
    return null
  }
  let off = 0
  while (off + 512 <= tar.length) {
    const name = tar.toString('utf8', off, off + 100).replace(/\0.*$/, '')
    if (!name) return null
    const size = parseInt(
      tar
        .toString('utf8', off + 124, off + 136)
        .replace(/\0.*$/, '')
        .trim() || '0',
      8,
    )
    if (name === member) return tar.subarray(off + 512, off + 512 + size)
    off += 512 + Math.ceil(size / 512) * 512
  }
  return null
}

/** Where a user-downloaded/imported weight lives (per profile, writable). */
function userAiModelPath(model: ModelSpec): string {
  return join(app.getPath('userData'), 'models', `${model.id}.onnx`)
}

/** The weight the app reads: a user copy wins over the read-only bundled one. */
function aiModelPath(model: ModelSpec): string {
  const user = userAiModelPath(model)
  if (existsSync(user)) return user
  return bundledMattingModelPath(model.id, process.resourcesPath, app.getAppPath()) ?? user
}

export interface AiModelStatus {
  id: string
  downloaded: boolean
  bytes: number
  size: string
  path: string
  /** true when the working weight is the copy shipped with the installer */
  bundled?: boolean
}

function aiModelStatus(model: ModelSpec = modelById('u2netp')): AiModelStatus {
  const userPath = userAiModelPath(model)
  const bundledPath = bundledMattingModelPath(model.id, process.resourcesPath, app.getAppPath())
  let chosen = { path: userPath, bundled: false }
  try {
    if (existsSync(userPath) && statSync(userPath).size >= model.minBytes) {
      chosen = { path: userPath, bundled: false }
    } else if (bundledPath && statSync(bundledPath).size >= model.minBytes) {
      chosen = { path: bundledPath, bundled: true }
    }
  } catch {
    // unreadable copy: fall through to the user path reported as not downloaded
  }
  try {
    const bytes = statSync(chosen.path).size
    return {
      id: model.id,
      downloaded: bytes >= model.minBytes,
      bytes,
      size: formatModelSize(bytes),
      path: chosen.path,
      bundled: chosen.bundled,
    }
  } catch {
    return {
      id: model.id,
      downloaded: false,
      bytes: 0,
      size: formatModelSize(0),
      path: chosen.path,
      bundled: false,
    }
  }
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
                : ext === 'svg'
                  ? 'image/svg+xml'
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
