export type ServiceStorageUsage = {
  usedBytes: number
  freeStorageBytes: number
  uploadMaxBytes: number
  fileCount: number
  /** 存储地址展示：云存储（实际在腾讯云 COS 私有桶） */
  storageLabel: '云存储'
  cosConfigured: boolean
  /** 功能管理「云文档」开关 */
  cloudFilesEnabled?: boolean
}

export type ServiceFileItem = {
  _id: string
  name: string
  size: number
  mime: string
  storageLabel: '云存储'
  createdAt: string
}

export type ServiceFilesSnapshot = {
  loggedIn: boolean
  storage: ServiceStorageUsage | null
  files: ServiceFileItem[]
  error?: string
}

export type ServiceFileUploadResult = {
  ok: boolean
  message: string
  snapshot?: ServiceFilesSnapshot | undefined
}

export type ServiceFileActionResult = {
  ok: boolean
  message: string
  snapshot?: ServiceFilesSnapshot | undefined
}

export const SERVICE_FILE_CHANNELS = {
  getSnapshot: 'service-files:get-snapshot',
  upload: 'service-files:upload',
  download: 'service-files:download',
  remove: 'service-files:remove',
} as const
