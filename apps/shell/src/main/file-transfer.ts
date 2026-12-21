import { join } from 'node:path'
import { hostname } from 'node:os'
import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron'
import type { OpenDialogOptions } from 'electron'
import { FILE_TRANSFER_CHANNELS, type TransferSnapshot } from '../shared/file-transfer-api'
import { createTransferServer, type TransferServer } from './file-transfer-server'

/**
 * Dialog / lifecycle glue for the LAN file transfer panel. The HTTP server
 * lives in file-transfer-server.ts (pure Node); this module only owns the
 * single active session, the desktop panel's IPC and the phone-visible
 * snapshot. Starting and stopping are serialized so React StrictMode's
 * mount -> cleanup -> mount cannot leave a server running after unmount.
 */

let server: TransferServer | null = null
let lastError: string | undefined
let queue: Promise<unknown> = Promise.resolve()

function serialize<T>(task: () => Promise<T> | T): Promise<T> {
  const run = queue.then(task, task)
  queue = run.catch(() => undefined)
  return run
}

function deviceName(): string {
  return hostname().trim() || 'EasyOffice'
}

function receiveDir(): string {
  return join(app.getPath('downloads'), 'EasyOffice Transfer')
}

function snapshot(): TransferSnapshot {
  if (!server) {
    return {
      running: false,
      urls: [],
      outbox: [],
      received: [],
      ...(lastError ? { error: lastError } : {}),
    }
  }
  return {
    running: true,
    urls: server.urls,
    ...(server.urls[0] ? { primaryUrl: server.urls[0] } : {}),
    port: server.port,
    receiveDir: server.receiveDir,
    deviceName: server.deviceName,
    outbox: server.outbox(),
    received: server.received(),
  }
}

async function start(): Promise<TransferSnapshot> {
  if (server) return snapshot()
  lastError = undefined
  try {
    server = await createTransferServer({
      receiveDir: receiveDir(),
      deviceName: deviceName(),
    })
    return snapshot()
  } catch (err) {
    lastError = '局域网传输服务启动失败：' + String((err as Error)?.message ?? err)
    return snapshot()
  }
}

async function stop(): Promise<TransferSnapshot> {
  const current = server
  server = null
  lastError = undefined
  if (current) {
    try {
      await current.close()
    } catch {
      // shutting down anyway
    }
  }
  return snapshot()
}

function cleanPaths(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  const out: string[] = []
  for (const item of raw) {
    if (typeof item !== 'string') continue
    const path = item.trim()
    if (!path || path.length > 4096 || out.includes(path)) continue
    out.push(path)
    if (out.length >= 100) break
  }
  return out
}

export function initFileTransfer(): void {
  ipcMain.handle(FILE_TRANSFER_CHANNELS.start, () => serialize(start))
  ipcMain.handle(FILE_TRANSFER_CHANNELS.stop, () => serialize(stop))
  ipcMain.handle(FILE_TRANSFER_CHANNELS.state, () => snapshot())

  ipcMain.handle(FILE_TRANSFER_CHANNELS.addPaths, (_event, raw: unknown) => {
    const paths = cleanPaths(raw)
    return serialize(() => {
      server?.addFiles(paths)
      return snapshot()
    })
  })

  ipcMain.handle(FILE_TRANSFER_CHANNELS.removeOutbox, (_event, id: unknown) => {
    if (typeof id !== 'string' || !id) return snapshot()
    return serialize(() => {
      server?.removeOutbox(id)
      return snapshot()
    })
  })

  ipcMain.handle(FILE_TRANSFER_CHANNELS.pickFiles, async (event) => {
    await serialize(start)
    if (!server) return snapshot()
    const options: OpenDialogOptions = {
      title: '选择要发送到手机的文件',
      properties: ['openFile', 'multiSelections'],
    }
    const win = BrowserWindow.fromWebContents(event.sender)
    const picked = win
      ? await dialog.showOpenDialog(win, options)
      : await dialog.showOpenDialog(options)
    if (picked.canceled || picked.filePaths.length === 0) return snapshot()
    return serialize(() => {
      server?.addFiles(picked.filePaths)
      return snapshot()
    })
  })

  ipcMain.handle(FILE_TRANSFER_CHANNELS.openDir, async () => {
    const current = server
    if (!current) return false
    const failure = await shell.openPath(current.receiveDir)
    return !failure
  })

  ipcMain.handle(FILE_TRANSFER_CHANNELS.revealReceived, (_event, id: unknown) => {
    if (typeof id !== 'string' || !id) return
    const item = server?.received().find((entry) => entry.id === id)
    if (item) shell.showItemInFolder(item.savedPath)
  })
}
