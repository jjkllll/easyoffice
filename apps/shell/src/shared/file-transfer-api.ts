export type TransferShareScope =
  | { kind: 'lan' }
  | { kind: 'group'; groupId: string }
  | { kind: 'contacts' }

export type TransferShareItem = {
  id: string
  name: string
  size: number
  addedAt: number
  downloadCount: number
  downloadedAt?: number
  scope: 'lan' | 'group' | 'contact'
  groupId?: string
  groupName?: string
}

export type TransferReceivedItem = {
  id: string
  name: string
  size: number
  /** where the file was saved on this machine */
  savedPath: string
  receivedAt: number
}

export type TransferNearbyPeer = {
  nodeId: string
  name: string
  address: string
  /** official account owning that node (when logged in) */
  ownerId?: string
  ownerEmail?: string
  shares: TransferShareItem[]
}

export type TransferGroup = {
  id: string
  name: string
  role: string
  lanVisible: boolean
}

export type TransferAccount = {
  loggedIn: boolean
  email?: string
  userId?: string
}

export type TransferSnapshot = {
  running: boolean
  error?: string
  /** LAN URLs of this node's browser page, primary first */
  urls: string[]
  primaryUrl?: string
  port?: number
  receiveDir?: string
  deviceName?: string
  account: TransferAccount
  /** groups of the logged-in official account */
  groups: TransferGroup[]
  /** contacts of the logged-in official account */
  contacts: Array<{ userId: string; email: string }>
  /** files this device shares to the LAN / a group / contacts */
  outbox: TransferShareItem[]
  received: TransferReceivedItem[]
  /** shares discovered on other LAN devices */
  nearby: TransferNearbyPeer[]
}

export type TransferDownloadResult = {
  ok: boolean
  message: string
}

export const FILE_TRANSFER_CHANNELS = {
  start: 'file-transfer:start',
  stop: 'file-transfer:stop',
  state: 'file-transfer:state',
  refreshAccount: 'file-transfer:refresh-account',
  pickFiles: 'file-transfer:pick-files',
  addPaths: 'file-transfer:add-paths',
  removeOutbox: 'file-transfer:remove-outbox',
  openDir: 'file-transfer:open-dir',
  revealReceived: 'file-transfer:reveal-received',
  downloadShare: 'file-transfer:download-share',
} as const
