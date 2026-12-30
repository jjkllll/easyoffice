import { readFileSync, statSync } from 'node:fs'
import { basename } from 'node:path'
import { BrowserWindow, dialog, ipcMain, shell } from 'electron'
import { updateServiceBaseUrl } from './update-policy'
import { currentServiceAuthToken } from './service-heartbeat'
import {
  SERVICE_FILE_CHANNELS,
  type ServiceFileActionResult,
  type ServiceFileItem,
  type ServiceFilesSnapshot,
  type ServiceFileUploadResult,
  type ServiceStorageUsage,
} from '../shared/service-files-api'

const REQUEST_TIMEOUT_MS = 60_000
const OCTET = 'application/octet-stream'

const MIME_BY_EXT: Record<string, string> = {
  '.txt': 'text/plain',
  '.md': 'text/markdown',
  '.json': 'application/json',
  '.csv': 'text/csv',
  '.pdf': 'application/pdf',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.doc': 'application/msword',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xls': 'application/vnd.ms-excel',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.ppt': 'application/vnd.ms-powerpoint',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  '.zip': 'application/zip',
}

function mimeFor(name: string): string {
  const dot = name.lastIndexOf('.')
  return (dot >= 0 ? MIME_BY_EXT[name.slice(dot).toLowerCase()] : undefined) ?? OCTET
}

function authHeaders(): Record<string, string> | null {
  const token = currentServiceAuthToken()
  if (!token) return null
  return { Authorization: `Bearer ${token}` }
}

function apiUrl(path: string): string | null {
  const base = updateServiceBaseUrl()
  if (!base) return null
  return `${base.replace(/\/+$/, '')}${path}`
}

async function readError(res: Response): Promise<string> {
  try {
    const body = (await res.json()) as { error?: { message?: unknown } }
    if (typeof body.error?.message === 'string') return body.error.message
  } catch {
    // ignore
  }
  return `HTTP ${res.status}`
}

const notLoggedIn: ServiceFilesSnapshot = {
  loggedIn: false,
  storage: null,
  files: [],
}

export async function getServiceFilesSnapshot(): Promise<ServiceFilesSnapshot> {
  const headers = authHeaders()
  const base = updateServiceBaseUrl()
  if (!headers || !base) return notLoggedIn
  try {
    // 先读存储状态：云文档功能关闭时不请求文件列表，直接以空列表返回。
    const storageRes = await fetch(`${base.replace(/\/+$/, '')}/api/me/storage`, {
      headers,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })
    if (storageRes.status === 401) return notLoggedIn
    if (!storageRes.ok) return { ...notLoggedIn, error: await readError(storageRes) }
    const storage = (await storageRes.json()) as ServiceStorageUsage
    if (storage.cloudFilesEnabled === false) {
      return { loggedIn: true, storage, files: [] }
    }
    const filesRes = await fetch(`${base.replace(/\/+$/, '')}/api/me/files`, {
      headers,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })
    if (filesRes.status === 401) return notLoggedIn
    if (!filesRes.ok) return { loggedIn: true, storage, files: [], error: await readError(filesRes) }
    const files = ((await filesRes.json()) as { items: ServiceFileItem[] }).items ?? []
    return {
      loggedIn: true,
      storage,
      files: files.map((file) => ({ ...file, storageLabel: '云存储' })),
    }
  } catch (err) {
    return { ...notLoggedIn, error: String((err as Error)?.message ?? err) }
  }
}

async function uploadFileBytes(fileName: string, bytes: Buffer): Promise<ServiceFileUploadResult> {
  const headers = authHeaders()
  const url = apiUrl('/api/me/files')
  if (!headers || !url) return { ok: false, message: '请先登录账号后再上传文件' }
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        ...headers,
        'Content-Type': mimeFor(fileName),
        'X-File-Name': encodeURIComponent(fileName),
      },
      body: new Uint8Array(bytes),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })
    if (!res.ok) return { ok: false, message: await readError(res) }
    await res.body?.cancel().catch(() => undefined)
    return {
      ok: true,
      message: `已上传到云存储：${fileName}`,
      snapshot: await getServiceFilesSnapshot(),
    }
  } catch (err) {
    return { ok: false, message: `上传失败：${String((err as Error)?.message ?? err)}` }
  }
}

export async function pickAndUploadServiceFile(
  parent: BrowserWindow | null,
): Promise<ServiceFileUploadResult> {
  const headers = authHeaders()
  if (!headers) return { ok: false, message: '请先登录账号后再上传文件' }
  const snapshot = await getServiceFilesSnapshot()
  const storage = snapshot.storage
  if (storage && storage.cloudFilesEnabled === false) {
    return { ok: false, message: '云文档功能未开启', snapshot }
  }
  if (storage && !storage.cosConfigured) {
    return { ok: false, message: '云存储尚未配置，暂时无法上传文件', snapshot }
  }
  const options = {
    title: '选择要上传到云存储的文件',
    properties: ['openFile' as const],
  }
  const picked = parent
    ? await dialog.showOpenDialog(parent, options)
    : await dialog.showOpenDialog(options)
  if (picked.canceled || picked.filePaths.length === 0) return { ok: false, message: '' }
  const filePath = picked.filePaths[0] as string
  const fileName = basename(filePath)
  let size: number
  try {
    size = statSync(filePath).size
  } catch (err) {
    return { ok: false, message: `读取文件失败：${String((err as Error)?.message ?? err)}` }
  }
  if (storage && size > storage.uploadMaxBytes) {
    return {
      ok: false,
      message: `文件超过单次上传上限（${Math.round(storage.uploadMaxBytes / 1024 / 1024)} MB）`,
      snapshot,
    }
  }
  if (storage && storage.usedBytes + size > storage.freeStorageBytes) {
    return { ok: false, message: '超出账号免费容量，请先清理文件', snapshot }
  }
  let bytes: Buffer
  try {
    bytes = readFileSync(filePath)
  } catch (err) {
    return { ok: false, message: `读取文件失败：${String((err as Error)?.message ?? err)}` }
  }
  const result = await uploadFileBytes(fileName, bytes)
  return { ...result, snapshot: result.snapshot ?? snapshot }
}

export async function downloadServiceFile(fileId: string): Promise<ServiceFileActionResult> {
  const headers = authHeaders()
  const url = apiUrl(`/api/me/files/${encodeURIComponent(fileId)}/download`)
  if (!headers || !url) return { ok: false, message: '请先登录账号' }
  try {
    const res = await fetch(url, { headers, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) })
    if (!res.ok) return { ok: false, message: await readError(res) }
    const data = (await res.json()) as { url?: string }
    if (!data.url) return { ok: false, message: '下载地址无效' }
    await shell.openExternal(data.url)
    return { ok: true, message: '已在浏览器打开下载链接（私有桶短期签名地址）' }
  } catch (err) {
    return { ok: false, message: `获取下载地址失败：${String((err as Error)?.message ?? err)}` }
  }
}

export async function removeServiceFile(fileId: string): Promise<ServiceFileActionResult> {
  const headers = authHeaders()
  const url = apiUrl(`/api/me/files/${encodeURIComponent(fileId)}`)
  if (!headers || !url) return { ok: false, message: '请先登录账号' }
  try {
    const res = await fetch(url, {
      method: 'DELETE',
      headers,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })
    if (!res.ok) return { ok: false, message: await readError(res) }
    await res.body?.cancel().catch(() => undefined)
    return { ok: true, message: '文件已从云存储删除', snapshot: await getServiceFilesSnapshot() }
  } catch (err) {
    return { ok: false, message: `删除失败：${String((err as Error)?.message ?? err)}` }
  }
}

export function initServiceFiles(): void {
  ipcMain.handle(SERVICE_FILE_CHANNELS.getSnapshot, () => getServiceFilesSnapshot())
  ipcMain.handle(SERVICE_FILE_CHANNELS.upload, (event) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    return pickAndUploadServiceFile(win)
  })
  ipcMain.handle(SERVICE_FILE_CHANNELS.download, (_event, fileId: unknown) => {
    if (typeof fileId !== 'string' || !fileId) return { ok: false, message: '缺少文件 id' }
    return downloadServiceFile(fileId)
  })
  ipcMain.handle(SERVICE_FILE_CHANNELS.remove, (_event, fileId: unknown) => {
    if (typeof fileId !== 'string' || !fileId) return { ok: false, message: '缺少文件 id' }
    return removeServiceFile(fileId)
  })
}
