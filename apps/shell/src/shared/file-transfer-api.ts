export type TransferOutboxItem = {
  id: string
  name: string
  size: number
  addedAt: number
  downloadCount: number
  downloadedAt?: number
}

export type TransferReceivedItem = {
  id: string
  name: string
  size: number
  /** where the uploaded file was saved on this machine */
  savedPath: string
  receivedAt: number
}

export type TransferSnapshot = {
  running: boolean
  error?: string
  /** candidate LAN URLs (newest start; first is primary) */
  urls: string[]
  primaryUrl?: string
  port?: number
  receiveDir?: string
  deviceName?: string
  outbox: TransferOutboxItem[]
  received: TransferReceivedItem[]
}

export const FILE_TRANSFER_CHANNELS = {
  start: 'file-transfer:start',
  stop: 'file-transfer:stop',
  state: 'file-transfer:state',
  pickFiles: 'file-transfer:pick-files',
  addPaths: 'file-transfer:add-paths',
  removeOutbox: 'file-transfer:remove-outbox',
  openDir: 'file-transfer:open-dir',
  revealReceived: 'file-transfer:reveal-received',
} as const
