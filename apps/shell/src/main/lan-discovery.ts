import { createSocket, type Socket } from 'node:dgram'
import { networkInterfaces, type NetworkInterfaceInfo } from 'node:os'

/** UDP port and multicast/broadcast targets for LAN share-node discovery. */
export const LAN_DISCOVERY_PORT = 47891
export const LAN_MULTICAST_ADDRESS = '224.0.0.167'
export const LAN_BROADCAST_ADDRESS = '255.255.255.255'
export const LAN_PEER_TTL_MS = 10_000
const ANNOUNCE_INTERVAL_MS = 2_500

export type LanAnnouncement = {
  app: 'easyoffice-lan'
  protocol: 1
  nodeId: string
  name: string
  port: number
}

export type LanPeer = {
  nodeId: string
  name: string
  /** source address the announcement came from */
  address: string
  port: number
  lastSeenAt: number
}

function ipv4ToInt(address: string): number | null {
  const parts = address.split('.').map(Number)
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null
  return ((parts[0]! << 24) | (parts[1]! << 16) | (parts[2]! << 8) | parts[3]!) >>> 0
}

function intToIpv4(value: number): string {
  return [value >>> 24, (value >>> 16) & 255, (value >>> 8) & 255, value & 255].join('.')
}

/** Broadcast/multicast targets, including each IPv4 interface's subnet broadcast. */
export function lanBroadcastTargets(
  ifaces: NodeJS.Dict<NetworkInterfaceInfo[]> = networkInterfaces(),
): string[] {
  const targets = new Set<string>([LAN_BROADCAST_ADDRESS, LAN_MULTICAST_ADDRESS])
  for (const list of Object.values(ifaces)) {
    for (const info of list ?? []) {
      const family = String(info.family)
      if (family !== 'IPv4' && family !== '4') continue
      if (info.internal || !info.address || !info.netmask) continue
      const ip = ipv4ToInt(info.address)
      const mask = ipv4ToInt(info.netmask)
      if (ip === null || mask === null) continue
      targets.add(intToIpv4(((ip & mask) | (~mask >>> 0)) >>> 0))
    }
  }
  return Array.from(targets)
}

export function encodeAnnouncement(input: LanAnnouncement): Buffer {
  return Buffer.from(JSON.stringify(input), 'utf8')
}

export function decodeAnnouncement(buf: Buffer | string): LanAnnouncement | null {
  let raw: unknown
  try {
    raw = JSON.parse(typeof buf === 'string' ? buf : buf.toString('utf8'))
  } catch {
    return null
  }
  if (!raw || typeof raw !== 'object') return null
  const value = raw as Record<string, unknown>
  if (value.app !== 'easyoffice-lan' || value.protocol !== 1) return null
  const nodeId = typeof value.nodeId === 'string' ? value.nodeId.slice(0, 64) : ''
  const name = typeof value.name === 'string' ? value.name.slice(0, 120) : ''
  const port = typeof value.port === 'number' ? value.port : 0
  if (!nodeId || !Number.isInteger(port) || port <= 0 || port > 65535) return null
  return { app: 'easyoffice-lan', protocol: 1, nodeId, name: name || 'EasyOffice', port }
}

export type PeerTable = {
  upsert(announcement: LanAnnouncement, address: string): void
  list(): LanPeer[]
  get(nodeId: string): LanPeer | undefined
}

export function createPeerTable(
  ttlMs: number = LAN_PEER_TTL_MS,
  now: () => number = Date.now,
): PeerTable {
  const peers = new Map<string, LanPeer>()
  const alive = (peer: LanPeer, at: number): boolean => at - peer.lastSeenAt <= ttlMs
  return {
    upsert(announcement, address) {
      peers.set(announcement.nodeId, {
        nodeId: announcement.nodeId,
        name: announcement.name,
        address,
        port: announcement.port,
        lastSeenAt: now(),
      })
    },
    list() {
      const at = now()
      const out: LanPeer[] = []
      for (const [nodeId, peer] of peers) {
        if (alive(peer, at)) out.push(peer)
        else peers.delete(nodeId)
      }
      return out.sort((a, b) => a.name.localeCompare(b.name))
    },
    get(nodeId) {
      const peer = peers.get(nodeId)
      if (!peer) return undefined
      if (!alive(peer, now())) {
        peers.delete(nodeId)
        return undefined
      }
      return peer
    },
  }
}

export type LanDiscoveryOptions = {
  nodeId: string
  name: string
  port: number
  discoveryPort?: number
  announceIntervalMs?: number
  ttlMs?: number
  onLog?: (message: string) => void
  /** Called only when a previously unknown peer is first seen. */
  onPeer?: (peer: LanPeer) => void
}

export type LanDiscovery = {
  peers(): LanPeer[]
  getPeer(nodeId: string): LanPeer | undefined
  close(): void
}

/**
 * Announce this node over UDP multicast + broadcast and collect peers. Bind is
 * best-effort: when another instance already holds the port or the network
 * blocks multicast, announcements still go out and the host falls back to the
 * QR / typed address. Self announcements are ignored by nodeId.
 */
export function createLanDiscovery(options: LanDiscoveryOptions): LanDiscovery {
  const discoveryPort = options.discoveryPort ?? LAN_DISCOVERY_PORT
  const intervalMs = options.announceIntervalMs ?? ANNOUNCE_INTERVAL_MS
  const table = createPeerTable(options.ttlMs ?? LAN_PEER_TTL_MS)
  const payload = encodeAnnouncement({
    app: 'easyoffice-lan',
    protocol: 1,
    nodeId: options.nodeId,
    name: options.name,
    port: options.port,
  })
  let timer: ReturnType<typeof setInterval> | null = null
  let closed = false
  let socket: Socket | null = null

  const log = (message: string) => options.onLog?.(message)

  const announce = () => {
    if (closed || !socket) return
    for (const target of lanBroadcastTargets()) {
      try {
        socket.send(payload, discoveryPort, target, () => undefined)
      } catch {
        // network switch/changed interface: try again next tick
      }
    }
  }

  try {
    const udp = createSocket({ type: 'udp4', reuseAddr: true })
    socket = udp
    udp.on('error', (err) => log('lan-discovery: ' + String(err?.message ?? err)))
    udp.on('message', (message, rinfo) => {
      const announcement = decodeAnnouncement(message)
      if (!announcement) return
      if (announcement.nodeId === options.nodeId) return
      const known = Boolean(table.get(announcement.nodeId))
      table.upsert(announcement, rinfo.address)
      if (!known) {
        const peer = table.get(announcement.nodeId)
        if (peer) options.onPeer?.(peer)
      }
    })
    udp.bind(discoveryPort, () => {
      if (closed) return
      try {
        udp.setBroadcast(true)
      } catch {
        // ignore
      }
      try {
        udp.addMembership(LAN_MULTICAST_ADDRESS)
      } catch {
        // multicast may be unsupported on this interface; broadcast still works
      }
      // listen on all interfaces (default binding address) for multicast
      announce()
      timer = setInterval(announce, intervalMs)
    })
  } catch (err) {
    log('lan-discovery init: ' + String((err as Error)?.message ?? err))
  }

  return {
    peers: () => table.list(),
    getPeer: (nodeId) => table.get(nodeId),
    close() {
      closed = true
      if (timer) clearInterval(timer)
      timer = null
      const current = socket
      socket = null
      if (current) {
        try {
          current.close()
        } catch {
          // already closed
        }
      }
    },
  }
}
