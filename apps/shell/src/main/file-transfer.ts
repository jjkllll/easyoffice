import { randomBytes } from 'node:crypto'
import { createWriteStream, mkdirSync, readFileSync, renameSync, unlinkSync } from 'node:fs'
import { basename, join } from 'node:path'
import { hostname } from 'node:os'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron'
import type { OpenDialogOptions } from 'electron'
import { writeJsonAtomic } from '@easyoffice/electron-utils'
import {
  FILE_TRANSFER_CHANNELS,
  type TransferAccount,
  type TransferDownloadResult,
  type TransferGroup,
  type TransferShareItem,
  type TransferShareScope,
  type TransferSnapshot,
} from '../shared/file-transfer-api'
import {
  createTransferServer,
  sanitizeFileName,
  uniquePath,
  type ShareConfig,
  type SharedFile,
  type TransferServer,
} from './file-transfer-server'
import { createLanDiscovery, type LanDiscovery } from './lan-discovery'
import { getServiceAuthStatus } from './service-auth'
import { currentServiceAuthToken } from './service-heartbeat'
import { updateServiceBaseUrl } from './update-policy'

/**
 * Glue for the trusted-LAN share node:
 *  - starts the HTTP share server + UDP discovery while the panel is open
 *  - owns the persisted list of shared local files and their scope
 *  - mirrors group membership from the official account (login token)
 *  - aggregates shares discovered on other LAN nodes
 *  - downloads a peer's shared file into the shared receive folder
 */

type PeerCacheEntry = {
  nodeId: string
  name: string
  address: string
  port: number
  origin: string
  ownerId?: string
  ownerEmail?: string
  shares: TransferShareItem[]
}

const VIEWER_CACHE_MS = 15_000
const REQUEST_TIMEOUT_MS = 5000

let server: TransferServer | null = null
let discovery: LanDiscovery | null = null
let lastError: string | undefined
let queue: Promise<unknown> = Promise.resolve()
let refreshingPeers = false
let accountRefreshPromise: Promise<void> | null = null

const peerCache = new Map<string, PeerCacheEntry>()
const viewerCache = new Map<string, { userId?: string; groupIds: string[]; at: number }>()
let cachedAccount: TransferAccount = { loggedIn: false }
let cachedGroups: TransferGroup[] = []
let cachedContacts: Array<{ userId: string; email: string }> = []

const EMPTY_ACCOUNT: TransferAccount = { loggedIn: false }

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

function sharesFile(): string {
  return join(app.getPath('userData'), 'lan-shares.json')
}

function loadShareConfigs(): ShareConfig[] {
  try {
    const raw = JSON.parse(readFileSync(sharesFile(), 'utf8')) as unknown
    if (!Array.isArray(raw)) return []
    const out: ShareConfig[] = []
    for (const entry of raw) {
      if (!entry || typeof entry !== 'object') continue
      const item = entry as Record<string, unknown>
      if (typeof item.path !== 'string' || !item.path.trim()) continue
      const scope: ShareConfig['scope'] =
        item.scope === 'group' ? 'group' : item.scope === 'contact' ? 'contact' : 'lan'
      if (scope === 'group' && (typeof item.groupId !== 'string' || !item.groupId.trim())) continue
      out.push({
        path: item.path,
        scope,
        ...(scope === 'group' && typeof item.groupId === 'string' ? { groupId: item.groupId } : {}),
        ...(scope === 'group' && typeof item.groupName === 'string' && item.groupName
          ? { groupName: item.groupName }
          : {}),
      })
    }
    return out
  } catch {
    return []
  }
}

function persistShares(): void {
  if (!server) return
  try {
    writeJsonAtomic(sharesFile(), server.shareConfigs())
  } catch {
    // persistence failure must not break sharing for this session
  }
}

function stripShare(share: SharedFile): TransferShareItem {
  return {
    id: share.id,
    name: share.name,
    size: share.size,
    addedAt: share.addedAt,
    downloadCount: share.downloadCount,
    ...(share.downloadedAt !== undefined ? { downloadedAt: share.downloadedAt } : {}),
    scope: share.scope,
    ...(share.groupId ? { groupId: share.groupId } : {}),
    ...(share.groupName ? { groupName: share.groupName } : {}),
  }
}

function snapshot(): TransferSnapshot {
  const account = cachedAccount
  const groups = cachedGroups.map((group) => ({ ...group }))
  if (!server) {
    return {
      running: false,
      urls: [],
      account,
      groups,
      contacts: cachedContacts.map((contact) => ({ ...contact })),
      outbox: [],
      received: [],
      nearby: [],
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
    account,
    groups,
    contacts: cachedContacts.map((contact) => ({ ...contact })),
    outbox: server.outbox().map(stripShare),
    received: server.received(),
    nearby: Array.from(peerCache.values(), (peer) => ({
      nodeId: peer.nodeId,
      name: peer.name,
      address: peer.address,
      ...(peer.ownerId ? { ownerId: peer.ownerId } : {}),
      ...(peer.ownerEmail ? { ownerEmail: peer.ownerEmail } : {}),
      shares: peer.shares.map((share) => ({ ...share })),
    })).sort((a, b) => a.name.localeCompare(b.name)),
  }
}

function extractToken(authorization: string | null): string | null {
  const match = /^Bearer\s+(.+)$/i.exec(authorization?.trim() ?? '')
  return match?.[1]?.trim() || null
}

async function fetchGroupsForToken(token: string): Promise<TransferGroup[]> {
  const base = updateServiceBaseUrl()
  if (!base) return []
  const res = await fetch(base.replace(/\/+$/, '') + '/api/me/groups', {
    headers: { Authorization: 'Bearer ' + token },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  })
  if (!res.ok) {
    await res.body?.cancel().catch(() => undefined)
    throw new Error('HTTP ' + res.status)
  }
  const data = (await res.json()) as { items?: unknown }
  if (!Array.isArray(data.items)) return []
  const groups: TransferGroup[] = []
  for (const raw of data.items) {
    if (!raw || typeof raw !== 'object') continue
    const item = raw as Record<string, unknown>
    if (typeof item.id !== 'string' || typeof item.name !== 'string') continue
    groups.push({
      id: item.id,
      name: item.name,
      role: typeof item.role === 'string' ? item.role : 'viewer',
      lanVisible: item.lanVisible === true,
    })
  }
  return groups
}

async function fetchContactsForToken(
  token: string,
): Promise<Array<{ userId: string; email: string }>> {
  const base = updateServiceBaseUrl()
  if (!base) return []
  const res = await fetch(base.replace(/\/+$/, '') + '/api/me/contacts', {
    headers: { Authorization: 'Bearer ' + token },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  })
  if (!res.ok) {
    await res.body?.cancel().catch(() => undefined)
    throw new Error('HTTP ' + res.status)
  }
  const data = (await res.json()) as { contacts?: unknown }
  if (!Array.isArray(data.contacts)) return []
  const out: Array<{ userId: string; email: string }> = []
  for (const raw of data.contacts) {
    if (!raw || typeof raw !== 'object') continue
    const item = raw as Record<string, unknown>
    if (typeof item.userId !== 'string' || typeof item.email !== 'string') continue
    out.push({ userId: item.userId, email: item.email })
  }
  return out
}

async function fetchIdentityForToken(
  token: string,
): Promise<{ userId?: string; groupIds: string[] }> {
  const base = updateServiceBaseUrl()
  if (!base) return { groupIds: [] }
  const [meRes, groups] = await Promise.all([
    fetch(base.replace(/\/+$/, '') + '/api/me', {
      headers: { Authorization: 'Bearer ' + token },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    }),
    fetchGroupsForToken(token).catch(() => []),
  ])
  let userId: string | undefined
  if (meRes.ok) {
    try {
      const data = (await meRes.json()) as { user?: { userId?: unknown } }
      if (typeof data.user?.userId === 'string') userId = data.user.userId
    } catch {
      // malformed profile response: treat viewer as anonymous for group shares
    }
  } else {
    await meRes.body?.cancel().catch(() => undefined)
  }
  return {
    ...(userId ? { userId } : {}),
    groupIds: groups.map((group) => group.id),
  }
}

async function refreshAccountAndGroupsOnce(): Promise<void> {
  const token = currentServiceAuthToken()
  if (!token) {
    cachedAccount = { ...EMPTY_ACCOUNT }
    cachedGroups = []
    cachedContacts = []
    return
  }
  const status = await getServiceAuthStatus()
  if (!status.loggedIn) {
    if (status.error) return // transient network failure: keep the known state
    cachedAccount = { ...EMPTY_ACCOUNT }
    cachedGroups = []
    cachedContacts = []
    return
  }
  cachedAccount = {
    loggedIn: true,
    ...(status.user?.email ? { email: status.user.email } : {}),
    ...(status.user?.userId ? { userId: status.user.userId } : {}),
  }
  try {
    cachedGroups = await fetchGroupsForToken(token)
  } catch {
    // offline / backend error: keep cached groups so LAN work continues
  }
  try {
    cachedContacts = await fetchContactsForToken(token)
  } catch {
    // offline / backend error: keep cached contacts
  }
}

function refreshAccountAndGroups(force: boolean): Promise<void> {
  if (accountRefreshPromise) {
    // a forced refresh queues one more pass so a just-finished login is picked up
    return force
      ? accountRefreshPromise.then(() => refreshAccountAndGroups(false))
      : accountRefreshPromise
  }
  const run = refreshAccountAndGroupsOnce().finally(() => {
    accountRefreshPromise = null
  })
  accountRefreshPromise = run
  return run
}

function tokenForPeers(): string | null {
  return currentServiceAuthToken()
}

async function refreshPeers(): Promise<void> {
  if (refreshingPeers || !discovery) return
  refreshingPeers = true
  try {
    const peers = discovery.peers()
    const aliveIds = new Set(peers.map((peer) => peer.nodeId))
    for (const id of Array.from(peerCache.keys())) {
      if (!aliveIds.has(id)) peerCache.delete(id)
    }
    const token = tokenForPeers()
    await Promise.all(
      peers.map(async (peer) => {
        const origin = 'http://' + peer.address + ':' + peer.port
        try {
          const res = await fetch(origin + '/api/shares', {
            headers: token ? { Authorization: 'Bearer ' + token } : {},
            signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
          })
          if (!res.ok) throw new Error('HTTP ' + res.status)
          const data = (await res.json()) as {
            name?: unknown
            ownerId?: unknown
            ownerEmail?: unknown
            files?: unknown
          }
          const shares: TransferShareItem[] = []
          if (Array.isArray(data.files)) {
            for (const raw of data.files) {
              if (!raw || typeof raw !== 'object') continue
              const item = raw as Record<string, unknown>
              if (typeof item.id !== 'string' || typeof item.name !== 'string') continue
              shares.push({
                id: item.id,
                name: item.name,
                size: typeof item.size === 'number' ? item.size : 0,
                addedAt: typeof item.addedAt === 'number' ? item.addedAt : 0,
                downloadCount: typeof item.downloadCount === 'number' ? item.downloadCount : 0,
                scope:
                  item.scope === 'group' ? 'group' : item.scope === 'contact' ? 'contact' : 'lan',
                ...(typeof item.groupId === 'string' ? { groupId: item.groupId } : {}),
                ...(typeof item.groupName === 'string' ? { groupName: item.groupName } : {}),
              })
            }
          }
          peerCache.set(peer.nodeId, {
            nodeId: peer.nodeId,
            name: typeof data.name === 'string' && data.name ? data.name : peer.name,
            address: peer.address,
            port: peer.port,
            origin,
            ...(typeof data.ownerId === 'string' && data.ownerId ? { ownerId: data.ownerId } : {}),
            ...(typeof data.ownerEmail === 'string' && data.ownerEmail
              ? { ownerEmail: data.ownerEmail }
              : {}),
            shares,
          })
        } catch {
          // keep the device visible but drop possibly stale/forbidden shares
          const existing = peerCache.get(peer.nodeId)
          peerCache.set(peer.nodeId, {
            nodeId: peer.nodeId,
            name: existing?.name ?? peer.name,
            address: peer.address,
            port: peer.port,
            origin,
            shares: [],
          })
        }
      }),
    )
  } finally {
    refreshingPeers = false
  }
}

async function start(): Promise<TransferSnapshot> {
  if (server) return snapshot()
  lastError = undefined
  const nodeId = randomBytes(8).toString('hex')
  try {
    const initialShares = loadShareConfigs()
    const created = await createTransferServer({
      receiveDir: receiveDir(),
      deviceName: deviceName(),
      nodeId,
      initialShares,
      resolveViewer: async (authorization) => {
        const token = extractToken(authorization)
        if (!token) return { groupIds: [] }
        if (token === currentServiceAuthToken()) {
          return {
            ...(cachedAccount.userId ? { userId: cachedAccount.userId } : {}),
            groupIds: cachedGroups.map((group) => group.id),
          }
        }
        const cached = viewerCache.get(token)
        if (cached && Date.now() - cached.at < VIEWER_CACHE_MS) {
          return {
            ...(cached.userId ? { userId: cached.userId } : {}),
            groupIds: cached.groupIds,
          }
        }
        try {
          const identity = await fetchIdentityForToken(token)
          viewerCache.set(token, { ...identity, at: Date.now() })
          return identity
        } catch {
          viewerCache.set(token, { groupIds: [], at: Date.now() })
          return { groupIds: [] }
        }
      },
      lanGroupIds: () => cachedGroups.filter((group) => group.lanVisible).map((group) => group.id),
      groupName: (groupId) => cachedGroups.find((group) => group.id === groupId)?.name,
      contactIds: () => cachedContacts.map((contact) => contact.userId),
      ownerId: () => cachedAccount.userId,
      ownerEmail: () => cachedAccount.email,
    })
    server = created
    discovery = createLanDiscovery({
      nodeId: created.nodeId,
      name: created.deviceName,
      port: created.port,
      onLog: (message) => console.log('[lan] ' + message),
      onPeer: () => {
        void refreshPeers()
      },
    })
    // 打开局域网共享页面时拉一次账号/组/联系人；之后由用户操作或新节点事件触发，不再定时轮询。
    void refreshAccountAndGroups(true).then(() => refreshPeers())
    return snapshot()
  } catch (err) {
    lastError = '局域网共享服务启动失败：' + String((err as Error)?.message ?? err)
    void stopRuntime()
    return snapshot()
  }
}

async function stopRuntime(): Promise<void> {
  const currentDiscovery = discovery
  discovery = null
  if (currentDiscovery) {
    try {
      currentDiscovery.close()
    } catch {
      // shutting down
    }
  }
  const currentServer = server
  server = null
  if (currentServer) {
    try {
      await currentServer.close()
    } catch {
      // shutting down
    }
  }
  peerCache.clear()
  viewerCache.clear()
}

async function stop(): Promise<TransferSnapshot> {
  lastError = undefined
  await stopRuntime()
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

function cleanScope(raw: unknown): TransferShareScope {
  if (raw && typeof raw === 'object') {
    const value = raw as Record<string, unknown>
    if (
      value.kind === 'group' &&
      typeof value.groupId === 'string' &&
      value.groupId.trim().length > 0
    ) {
      return { kind: 'group', groupId: value.groupId.trim() }
    }
    if (value.kind === 'contacts') return { kind: 'contacts' }
  }
  return { kind: 'lan' }
}

async function ensureGroupAvailable(groupId: string): Promise<boolean> {
  if (cachedGroups.some((group) => group.id === groupId)) return true
  await refreshAccountAndGroups(true)
  return cachedGroups.some((group) => group.id === groupId)
}

async function addSharePaths(rawPaths: unknown, rawScope: unknown): Promise<TransferSnapshot> {
  const paths = cleanPaths(rawPaths)
  if (paths.length === 0) return snapshot()
  const scope = cleanScope(rawScope)
  lastError = undefined
  if (scope.kind === 'group') {
    const available = await ensureGroupAvailable(scope.groupId)
    if (!available) {
      lastError = '工作组不可用：请先在官网登录并加入该工作组'
      return snapshot()
    }
  }
  if (scope.kind === 'contacts' && !cachedAccount.loggedIn) {
    await refreshAccountAndGroups(true)
    if (!cachedAccount.loggedIn) {
      lastError = '请先在「云文件」登录官网账号后再共享给联系人'
      return snapshot()
    }
  }
  if (!server) return snapshot()
  const groupName =
    scope.kind === 'group'
      ? cachedGroups.find((group) => group.id === scope.groupId)?.name
      : undefined
  const configScope: ShareConfig['scope'] =
    scope.kind === 'group' ? 'group' : scope.kind === 'contacts' ? 'contact' : 'lan'
  const configs: ShareConfig[] = paths.map((path) => ({
    path,
    scope: configScope,
    ...(scope.kind === 'group' ? { groupId: scope.groupId } : {}),
    ...(scope.kind === 'group' && groupName ? { groupName } : {}),
  }))
  server.addFiles(configs)
  persistShares()
  return snapshot()
}

async function downloadShare(nodeId: string, shareId: string): Promise<TransferDownloadResult> {
  const peer = peerCache.get(nodeId)
  if (!peer) return { ok: false, message: '该设备已离线或共享已失效' }
  const share = peer.shares.find((entry) => entry.id === shareId)
  if (!share) return { ok: false, message: '共享文件不存在或无权访问' }
  const token = currentServiceAuthToken()
  const dir = join(receiveDir(), '附近共享')
  let tempPath = ''
  try {
    mkdirSync(dir, { recursive: true })
    const res = await fetch(
      peer.origin + '/api/shares/' + encodeURIComponent(shareId) + '/content',
      {
        headers: token ? { Authorization: 'Bearer ' + token } : {},
        // large LAN transfers can take a while; only bound truly stuck requests
        signal: AbortSignal.timeout(30 * 60_000),
      },
    )
    if (!res.ok || !res.body) {
      return { ok: false, message: '下载失败：对方已取消共享或无权访问（HTTP ' + res.status + '）' }
    }
    tempPath = join(dir, '.download-' + randomBytes(6).toString('hex') + '.part')
    await pipeline(
      Readable.fromWeb(res.body as Parameters<typeof Readable.fromWeb>[0]),
      createWriteStream(tempPath),
    )
    // peer-supplied names are untrusted input: never let them pick a path outside dir
    const safeName = sanitizeFileName(share.name)
    const finalPath = uniquePath(dir, safeName)
    renameSync(tempPath, finalPath)
    tempPath = ''
    if (server) server.recordReceived(basename(finalPath), finalPath)
    return { ok: true, message: '已下载到接收文件夹：' + basename(finalPath) }
  } catch (err) {
    if (tempPath) {
      try {
        unlinkSync(tempPath)
      } catch {
        // nothing to clean
      }
    }
    return { ok: false, message: '下载失败：' + String((err as Error)?.message ?? err) }
  }
}

export function initFileTransfer(): void {
  ipcMain.handle(FILE_TRANSFER_CHANNELS.start, () => serialize(start))
  ipcMain.handle(FILE_TRANSFER_CHANNELS.stop, () => serialize(stop))
  ipcMain.handle(FILE_TRANSFER_CHANNELS.state, () => snapshot())

  ipcMain.handle(FILE_TRANSFER_CHANNELS.refreshAccount, async () => {
    lastError = undefined
    await refreshAccountAndGroups(true)
    await refreshPeers()
    return snapshot()
  })

  ipcMain.handle(FILE_TRANSFER_CHANNELS.addPaths, (_event, rawPaths: unknown, rawScope: unknown) =>
    serialize(() => addSharePaths(rawPaths, rawScope)),
  )

  ipcMain.handle(FILE_TRANSFER_CHANNELS.removeOutbox, (_event, id: unknown) => {
    if (typeof id !== 'string' || !id) return snapshot()
    return serialize(() => {
      if (server?.removeOutbox(id)) {
        lastError = undefined
        persistShares()
      }
      return snapshot()
    })
  })

  ipcMain.handle(FILE_TRANSFER_CHANNELS.pickFiles, async (event, rawScope: unknown) => {
    await serialize(start)
    if (!server) return snapshot()
    const scope = cleanScope(rawScope)
    if (scope.kind === 'group' && !(await ensureGroupAvailable(scope.groupId))) {
      lastError = '工作组不可用：请先在官网登录并加入该工作组'
      return snapshot()
    }
    const options: OpenDialogOptions = {
      title: '选择要共享的文件',
      properties: ['openFile', 'multiSelections'],
    }
    const win = BrowserWindow.fromWebContents(event.sender)
    const picked = win
      ? await dialog.showOpenDialog(win, options)
      : await dialog.showOpenDialog(options)
    if (picked.canceled || picked.filePaths.length === 0) return snapshot()
    return serialize(() => addSharePaths(picked.filePaths, scope))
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

  ipcMain.handle(
    FILE_TRANSFER_CHANNELS.downloadShare,
    (_event, nodeId: unknown, shareId: unknown) => {
      if (typeof nodeId !== 'string' || typeof shareId !== 'string' || !nodeId || !shareId) {
        return { ok: false, message: '参数无效' } satisfies TransferDownloadResult
      }
      return downloadShare(nodeId, shareId)
    },
  )
}
