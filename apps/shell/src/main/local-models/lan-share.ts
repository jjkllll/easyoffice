import dgram, { type RemoteInfo, type Socket } from 'node:dgram'
import { hostname, networkInterfaces } from 'node:os'
import { join } from 'node:path'
import { app, ipcMain, webContents } from 'electron'
import {
  resolveCustomEndpoints,
  sanitizeAiSettings,
  type AiCustomEndpoint,
  type AiSettings,
} from '@easyoffice/ai-provider'
import { restrictFileToOwner, writeJsonAtomic } from '@easyoffice/electron-utils'
import { readSettings } from './endpoint'
import {
  LAN_SHARE_CHANNELS,
  readLanConfig,
  readLanInstanceId,
  writeLanConfig,
  type LanImageService,
  type LanLlmService,
  type LanShareConfig,
} from './lan-config'

/**
 * LAN sharing/discovery for the two shareable local model kinds: language
 * models (llama.cpp) and image-generation models (sd-server).
 *
 * Sharing binds the runtime to 0.0.0.0 (done by the runtimes reading
 * lan-config) and broadcasts a small UDP announcement with the port, model and
 * API key. Discovery listens on the same UDP port; discovered language models
 * become LAN-managed custom endpoints, and discovered image models are offered
 * to the image editor's generation dialog.
 */
export const LAN_DISCOVERY_PORT = 45991
const ANNOUNCE_INTERVAL_MS = 2_000
const EXPIRE_INTERVAL_MS = 1_500
const PEER_TTL_MS = 12_000
const LAN_ENDPOINT_PREFIX = 'lan-llm-'

export interface LanShareProviders {
  llm: () => LanLlmService | null
  image: () => LanImageService | null
}

export interface LanKbPresenceHooks {
  /** whether this node offers/discovers the knowledge base right now */
  enabled: () => { share: boolean; discover: boolean }
  /** display name used in the announcement envelope (signed by the KB manager) */
  name: () => string
  /** signed kb block for an announcement; null when not sharing */
  announcement: () => unknown | null
  /** every valid announcement (kb undefined means the peer stopped sharing) */
  onAnnouncement: (
    kb: unknown,
    context: { instanceId: string; name: string; address: string },
  ) => void
}

export interface LanShareOptions {
  providers: LanShareProviders
  /** called after a share switch flips, so a running runtime can rebind */
  onShareChanged?: (kind: 'llm' | 'image') => Promise<void> | void
  /** knowledge-base presence piggybacks on the same UDP 45991 announcements */
  kb?: LanKbPresenceHooks
}

export interface LanDiscoveredLlm {
  id: string
  name: string
  host: string
  ip: string
  port: number
  modelId: string
  alias: string
  apiKey: string
  context?: number
}

export interface LanDiscoveredImage {
  /** opaque id used by the image dialog/generation request: lan:<instanceId> */
  id: string
  name: string
  host: string
  ip: string
  port: number
  modelId: string
  label: string
}

export interface LanShareState {
  config: LanShareConfig
  discovered: { llm: LanDiscoveredLlm[]; image: LanDiscoveredImage[] }
  addresses: string[]
  own: {
    llm: { port: number; modelId: string; alias: string } | null
    image: { port: number; modelId: string } | null
  }
}

interface Announcement {
  app: 'easyoffice'
  proto: 1
  kind: 'announce' | 'probe'
  instanceId: string
  name: string
  llm?: LanLlmService
  image?: LanImageService
  kb?: unknown
}

interface Peer {
  instanceId: string
  name: string
  ip: string
  lastSeen: number
  llm?: LanLlmService
  image?: LanImageService
}

const peers = new Map<string, Peer>()
let options: LanShareOptions | null = null
let listener: Socket | null = null
let sender: Socket | null = null
let senderReady = false
let pendingPayload: Buffer | null = null
let announceTimer: NodeJS.Timeout | null = null
let expireTimer: NodeJS.Timeout | null = null
let lastStateKey = ''
let kbWasSharing = false

function safeId(instanceId: string): string {
  return instanceId.replace(/[^A-Za-z0-9._-]+/g, '-')
}

function lanEndpointId(instanceId: string): string {
  return `${LAN_ENDPOINT_PREFIX}${safeId(instanceId)}`
}

export function isLanLlmEndpointId(id: string): boolean {
  return id.startsWith(LAN_ENDPOINT_PREFIX)
}

function isObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object'
}

function validLlmService(raw: unknown): LanLlmService | null {
  if (!isObject(raw)) return null
  const port = typeof raw.port === 'number' && Number.isInteger(raw.port) ? raw.port : 0
  const apiKey = typeof raw.apiKey === 'string' ? raw.apiKey : ''
  const modelId = typeof raw.modelId === 'string' ? raw.modelId.trim() : ''
  const alias = typeof raw.alias === 'string' ? raw.alias.trim() : ''
  if (port < 1 || port > 65535 || !modelId || !alias) return null
  if (raw.apiKey !== undefined && typeof raw.apiKey !== 'string') return null
  return {
    port,
    apiKey,
    modelId,
    alias,
    ...(typeof raw.context === 'number' && raw.context > 0 ? { context: raw.context } : {}),
  }
}

function validImageService(raw: unknown): LanImageService | null {
  if (!isObject(raw)) return null
  const port = typeof raw.port === 'number' && Number.isInteger(raw.port) ? raw.port : 0
  const modelId = typeof raw.modelId === 'string' ? raw.modelId.trim() : ''
  const label = typeof raw.label === 'string' ? raw.label.trim() : ''
  if (port < 1 || port > 65535 || !modelId) return null
  return { port, modelId, label: label || modelId }
}

function parseAnnouncement(raw: Buffer): Announcement | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw.toString('utf8'))
  } catch {
    return null
  }
  if (!isObject(parsed)) return null
  if (parsed.app !== 'easyoffice' || parsed.proto !== 1) return null
  if (parsed.kind !== 'announce' && parsed.kind !== 'probe') return null
  if (typeof parsed.instanceId !== 'string' || !parsed.instanceId.trim()) return null
  const name =
    typeof parsed.name === 'string' && parsed.name.trim() ? parsed.name.trim() : 'EasyOffice'
  const llm = validLlmService(parsed.llm) ?? undefined
  const image = validImageService(parsed.image) ?? undefined
  return {
    app: 'easyoffice',
    proto: 1,
    kind: parsed.kind,
    instanceId: parsed.instanceId,
    name,
    ...(llm ? { llm } : {}),
    ...(image ? { image } : {}),
    ...(isObject(parsed.kb) ? { kb: parsed.kb } : {}),
  }
}

function localAddresses(): string[] {
  const out: string[] = []
  for (const list of Object.values(networkInterfaces())) {
    for (const addr of list ?? []) {
      const family = String(addr.family)
      if ((family === 'IPv4' || family === '4') && !addr.internal) out.push(addr.address)
    }
  }
  return [...new Set(out)]
}

function broadcastTargets(): string[] {
  const targets = new Set<string>(['255.255.255.255'])
  for (const list of Object.values(networkInterfaces())) {
    for (const addr of list ?? []) {
      const family = String(addr.family)
      if ((family !== 'IPv4' && family !== '4') || addr.internal) continue
      if (!addr.netmask) continue
      const ip = addr.address.split('.').map(Number)
      const mask = addr.netmask.split('.').map(Number)
      if (ip.length !== 4 || mask.length !== 4) continue
      if (ip.some((n) => !Number.isFinite(n)) || mask.some((n) => !Number.isFinite(n))) continue
      const broadcast = ip.map((n, i) => (n & mask[i]!) | (~mask[i]! & 255))
      targets.add(broadcast.join('.'))
    }
  }
  return [...targets]
}

function discoverable(): { llm: LanDiscoveredLlm[]; image: LanDiscoveredImage[] } {
  const config = readLanConfig()
  const list = [...peers.values()]
  const llm: LanDiscoveredLlm[] = config.llmDiscover
    ? list
        .filter((peer) => !!peer.llm)
        .map((peer) => ({
          id: lanEndpointId(peer.instanceId),
          name: `局域网模型 · ${peer.name} · ${peer.llm!.alias}`,
          host: peer.name,
          ip: peer.ip,
          port: peer.llm!.port,
          modelId: peer.llm!.modelId,
          alias: peer.llm!.alias,
          apiKey: peer.llm!.apiKey,
          ...(peer.llm!.context ? { context: peer.llm!.context } : {}),
        }))
        .sort((a, b) => a.name.localeCompare(b.name))
    : []
  const image: LanDiscoveredImage[] = config.imageDiscover
    ? list
        .filter((peer) => !!peer.image)
        .map((peer) => ({
          id: `lan:${peer.instanceId}`,
          name: `局域网模型 · ${peer.name} · ${peer.image!.label}`,
          host: peer.name,
          ip: peer.ip,
          port: peer.image!.port,
          modelId: peer.image!.modelId,
          label: peer.image!.label,
        }))
        .sort((a, b) => a.name.localeCompare(b.name))
    : []
  return { llm, image }
}

export function lanShareState(): LanShareState {
  const config = readLanConfig()
  const { llm, image } = discoverable()
  const ownLlm = config.llmShare ? (options?.providers.llm() ?? null) : null
  const ownImage = config.imageShare ? (options?.providers.image() ?? null) : null
  return {
    config,
    discovered: { llm, image },
    addresses: localAddresses(),
    own: {
      llm: ownLlm ? { port: ownLlm.port, modelId: ownLlm.modelId, alias: ownLlm.alias } : null,
      image: ownImage ? { port: ownImage.port, modelId: ownImage.modelId } : null,
    },
  }
}

export function findLanImageModel(id: string): LanDiscoveredImage | null {
  return discoverable().image.find((entry) => entry.id === id) ?? null
}

export function lanImageModels(): LanDiscoveredImage[] {
  return discoverable().image
}

function aiSettingsPath(): string {
  return join(app.getPath('userData'), 'ai-settings.json')
}

/** Deep key-sorted JSON so a normalized stored endpoint compares equal to our shape. */
function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>
    return `{${Object.keys(record)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableJson(record[key])}`)
      .join(',')}}`
  }
  return JSON.stringify(value)
}

function desiredLanEndpoints(llm: LanDiscoveredLlm[]): AiCustomEndpoint[] {
  return llm.map((peer) => ({
    id: peer.id,
    name: peer.name,
    baseUrl: `http://${peer.ip}:${peer.port}/v1`,
    apiKey: peer.apiKey,
    model: peer.alias,
    models: [peer.alias],
    api: 'openai-compatible',
    idleTimeoutMs: 120_000,
    compat: { vision: false },
    modelProfiles: [
      {
        id: peer.alias,
        contextWindow: peer.context ?? 16_384,
        maxTokens: 4_096,
        vision: false,
      },
    ],
  }))
}

function syncLlmEndpoints(llm: LanDiscoveredLlm[]): void {
  try {
    const settings = readSettings()
    const existingLan = (settings.customEndpoints ?? []).filter((entry) =>
      isLanLlmEndpointId(entry.id),
    )
    const desired = desiredLanEndpoints(llm)
    if (stableJson(existingLan) === stableJson(desired)) return
    const others = (settings.customEndpoints ?? []).filter((entry) => !isLanLlmEndpointId(entry.id))
    const all = [...others, ...desired]
    let next: AiSettings
    if (all.length === 0) {
      next = resolveCustomEndpoints({
        ...settings,
        customEndpoints: [],
        customEndpoint: undefined,
        providers: {
          ...settings.providers,
          custom: { apiKey: '', model: '', baseUrl: '' },
        },
      })
    } else {
      const active =
        settings.customEndpoint && all.some((entry) => entry.id === settings.customEndpoint)
          ? settings.customEndpoint
          : (others[0]?.id ?? all[0]!.id)
      next = resolveCustomEndpoints({
        ...settings,
        customEndpoints: all,
        customEndpoint: active,
      })
    }
    const sanitized = sanitizeAiSettings(next)
    if (!sanitized) return
    writeJsonAtomic(aiSettingsPath(), sanitized, 0o600)
    restrictFileToOwner(aiSettingsPath())
    for (const contents of webContents.getAllWebContents()) {
      if (!contents.isDestroyed()) contents.send('ai:settings-changed')
    }
  } catch (error) {
    console.warn(
      `[lan-models] sync language endpoints failed: ${error instanceof Error ? error.message : String(error)}`,
    )
  }
}

function broadcastState(): void {
  const state = lanShareState()
  const key = JSON.stringify({
    config: state.config,
    discovered: state.discovered,
    own: state.own,
    addresses: state.addresses,
  })
  if (key === lastStateKey) return
  lastStateKey = key
  for (const contents of webContents.getAllWebContents()) {
    if (contents.isDestroyed()) continue
    contents.send(LAN_SHARE_CHANNELS.changed, state)
    contents.send(LAN_SHARE_CHANNELS.imageDiscoveredChanged, state.discovered.image)
  }
}

function recompute(): void {
  const { llm } = discoverable()
  syncLlmEndpoints(llm)
  broadcastState()
}

function sendPayload(payload: Buffer): void {
  if (!sender) return
  if (!senderReady) {
    pendingPayload = payload
    return
  }
  for (const target of broadcastTargets()) {
    try {
      sender.send(payload, LAN_DISCOVERY_PORT, target)
    } catch {
      // a missing interface must not break announcement to the others
    }
  }
}

function ensureSender(): Socket {
  if (sender) return sender
  senderReady = false
  sender = dgram.createSocket('udp4')
  sender.on('error', () => {
    // keep quiet: a host without multicast support just shares nothing
  })
  sender.on('listening', () => {
    senderReady = true
    try {
      sender?.setBroadcast(true)
    } catch {
      // ignore
    }
    const pending = pendingPayload
    pendingPayload = null
    if (pending) sendPayload(pending)
  })
  sender.bind(0)
  return sender
}

function closeSender(): void {
  const current = sender
  sender = null
  senderReady = false
  pendingPayload = null
  if (!current) return
  try {
    current.close()
  } catch {
    // already closed
  }
}

function kbHooks(): LanKbPresenceHooks | undefined {
  return options?.kb
}

function kbFlags(): { share: boolean; discover: boolean } {
  try {
    const flags = kbHooks()?.enabled()
    return { share: flags?.share === true, discover: flags?.discover === true }
  } catch {
    return { share: false, discover: false }
  }
}

function currentAnnouncement(): Announcement | null {
  const config = readLanConfig()
  const instanceId = readLanInstanceId()
  const llm = config.llmShare ? (options?.providers.llm() ?? null) : null
  const image = config.imageShare ? (options?.providers.image() ?? null) : null
  const kb = kbHooks()
  const flags = kbFlags()
  let kbBlock: unknown
  if (flags.share && kb) {
    try {
      kbBlock = kb.announcement() ?? undefined
    } catch {
      kbBlock = undefined
    }
  }
  return {
    app: 'easyoffice',
    proto: 1,
    kind: 'announce',
    instanceId,
    name: kb ? kb.name() : hostname(),
    ...(llm ? { llm } : {}),
    ...(image ? { image } : {}),
    ...(kbBlock !== undefined ? { kb: kbBlock } : {}),
  }
}

function sendAnnouncement(): void {
  const config = readLanConfig()
  const announcing = config.llmShare || config.imageShare || kbFlags().share
  if (!announcing) return
  const announcement = currentAnnouncement()
  if (!announcement) return
  ensureSender()
  sendPayload(Buffer.from(JSON.stringify(announcement), 'utf8'))
}

function sendGoodbye(): void {
  const instanceId = readLanInstanceId()
  const kb = kbHooks()
  const announcement: Announcement = {
    app: 'easyoffice',
    proto: 1,
    kind: 'announce',
    instanceId,
    name: kb ? kb.name() : hostname(),
  }
  ensureSender()
  sendPayload(Buffer.from(JSON.stringify(announcement), 'utf8'))
}

/** Ask sharing peers to re-announce right away (used when a KB search has no fresh peer list). */
export function probeLanPeers(): void {
  const kb = kbHooks()
  if (!kb) return
  const announcement: Announcement = {
    app: 'easyoffice',
    proto: 1,
    kind: 'probe',
    instanceId: readLanInstanceId(),
    name: kb.name(),
  }
  ensureSender()
  sendPayload(Buffer.from(JSON.stringify(announcement), 'utf8'))
}

function handleAnnouncement(raw: Buffer, rinfo: RemoteInfo): void {
  const announcement = parseAnnouncement(raw)
  if (!announcement) return
  if (announcement.instanceId === readLanInstanceId()) return
  if (announcement.kind === 'probe') {
    const kb = kbHooks()
    if (kb && kbFlags().share) {
      const flags = kbFlags()
      if (flags.share) setTimeout(sendAnnouncement, 20)
    }
    return
  }
  try {
    kbHooks()?.onAnnouncement(announcement.kb, {
      instanceId: announcement.instanceId,
      name: announcement.name,
      address: rinfo.address,
    })
  } catch {
    // a bad KB block must not break model discovery
  }
  const existing = peers.get(announcement.instanceId)
  const hasService = !!announcement.llm || !!announcement.image
  if (!hasService) {
    if (existing) {
      peers.delete(announcement.instanceId)
      recompute()
    }
    return
  }
  if (existing) {
    existing.lastSeen = Date.now()
    if (
      existing.name === announcement.name &&
      existing.ip === rinfo.address &&
      JSON.stringify(existing.llm) === JSON.stringify(announcement.llm) &&
      JSON.stringify(existing.image) === JSON.stringify(announcement.image)
    ) {
      return
    }
  }
  peers.set(announcement.instanceId, {
    instanceId: announcement.instanceId,
    name: announcement.name,
    ip: rinfo.address,
    lastSeen: Date.now(),
    ...(announcement.llm ? { llm: announcement.llm } : {}),
    ...(announcement.image ? { image: announcement.image } : {}),
  })
  recompute()
}
function ensureListener(): void {
  if (listener) return
  const socket = dgram.createSocket({ type: 'udp4', reuseAddr: true })
  listener = socket
  socket.on('error', () => {
    // port conflicts on odd networks simply leave discovery off
  })
  socket.on('message', (message, rinfo) => {
    try {
      handleAnnouncement(message, rinfo)
    } catch {
      // malformed datagrams from the LAN are ignored
    }
  })
  socket.bind(LAN_DISCOVERY_PORT)
}

function closeListener(): void {
  const current = listener
  listener = null
  if (!current) return
  try {
    current.close()
  } catch {
    // already closed
  }
}

function prunePeers(): void {
  const now = Date.now()
  let changed = false
  for (const [id, peer] of peers) {
    if (now - peer.lastSeen > PEER_TTL_MS) {
      peers.delete(id)
      changed = true
    }
  }
  if (changed) recompute()
}

function applySockets(announcingBefore: boolean): void {
  const config = readLanConfig()
  const kb = kbFlags()
  const needListen = config.llmDiscover || config.imageDiscover || kb.discover || kb.share
  const needAnnounce = config.llmShare || config.imageShare || kb.share
  if (needListen) {
    ensureListener()
    if (!expireTimer) expireTimer = setInterval(prunePeers, EXPIRE_INTERVAL_MS)
  } else {
    closeListener()
    if (expireTimer) {
      clearInterval(expireTimer)
      expireTimer = null
    }
    if (peers.size > 0) {
      peers.clear()
      recompute()
    }
  }
  if (needAnnounce) {
    ensureSender()
    if (!announceTimer) {
      announceTimer = setInterval(() => {
        sendAnnouncement()
        broadcastState()
      }, ANNOUNCE_INTERVAL_MS)
    }
  } else {
    if (announceTimer) {
      clearInterval(announceTimer)
      announceTimer = null
    }
    if (announcingBefore) {
      sendGoodbye()
      // let the goodbye leave before the socket closes
      setTimeout(() => {
        const latest = readLanConfig()
        if (!latest.llmShare && !latest.imageShare && !kbFlags().share) closeSender()
      }, 500)
    }
  }
}

/** Re-evaluate KB presence flags after KB settings change. */
export function refreshLanPresence(): void {
  if (!options) return
  const config = readLanConfig()
  const kb = kbFlags()
  // remember the previous KB share state so disabling it sends a goodbye
  const before = config.llmShare || config.imageShare || kbWasSharing
  applySockets(before)
  kbWasSharing = kb.share
  recompute()
  broadcastState()
  if (kb.share) setTimeout(sendAnnouncement, 50)
}

export function registerLanShare(nextOptions: LanShareOptions): void {
  options = nextOptions
  ipcMain.handle(LAN_SHARE_CHANNELS.get, () => lanShareState())
  ipcMain.handle(LAN_SHARE_CHANNELS.imageDiscovered, () => lanImageModels())
  ipcMain.handle(LAN_SHARE_CHANNELS.set, async (_event, key: unknown, value: unknown) => {
    if (
      key !== 'llmShare' &&
      key !== 'llmDiscover' &&
      key !== 'imageShare' &&
      key !== 'imageDiscover'
    ) {
      throw new Error('unknown LAN share setting')
    }
    const before = readLanConfig()
    const nextValue = value === true
    if (before[key] === nextValue) return lanShareState()
    const announcingBefore = before.llmShare || before.imageShare
    writeLanConfig({ [key]: nextValue })
    if (key === 'llmShare' || key === 'imageShare') {
      try {
        await options?.onShareChanged?.(key === 'llmShare' ? 'llm' : 'image')
      } catch (error) {
        console.warn(
          `[lan-models] rebind after share change failed: ${error instanceof Error ? error.message : String(error)}`,
        )
      }
    }
    // re-read after onShareChanged: runtime restarts may have happened
    const now = readLanConfig()
    const announcingNow = now.llmShare || now.imageShare
    if (announcingNow && (key === 'llmShare' || key === 'imageShare')) {
      // the new binding is already up; announce immediately rather than after 2s
      setTimeout(sendAnnouncement, 150)
    }
    applySockets(announcingBefore)
    recompute()
    broadcastState()
    lastStateKey = '' // force the state event for the toggle even if identical
    broadcastState()
    return lanShareState()
  })
  void app.whenReady().then(() => {
    applySockets(false)
    recompute()
    // a running shared runtime might already be up when discovery is enabled
    if (readLanConfig().llmShare || readLanConfig().imageShare) setTimeout(sendAnnouncement, 300)
  })
}