import { BrowserWindow, WebContentsView, dialog, ipcMain, type WebContents } from 'electron'
import { readFileSync } from 'node:fs'
import { basename, extname } from 'node:path'
import { rendererUrl } from '@easyoffice/electron-utils'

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
  view.webContents.once('destroyed', () => allowedByWc.delete(webContentsId))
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

  ipcMain.handle('image:print', async (event) => {
    const win = windowFor(event.sender)
    if (!win) return false
    win.webContents.print()
    return true
  })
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