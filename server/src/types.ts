export type UserStatus = 'active' | 'disabled'

export type UserDoc = {
  _id: string
  /** 顺序注册号（自增，展示与对账用；老数据启动时回填） */
  seq?: number
  email: string
  status: UserStatus
  createdAt: Date
  lastLoginAt: Date
  /** 注册（首次登录）时的 IP，后续登录不会覆盖 */
  registerIp?: string
  lastLoginIp?: string
  loginCount: number
  /** 项目使用次数（登录态心跳的启动次数） */
  usageCount?: number
  /** 项目使用时长（秒，登录态心跳累计） */
  usageSec?: number
  /** 注册/登录密码的 scrypt 哈希（邮箱+密码方式；不对外返回） */
  passwordHash?: string
  /** 最近一次通过密码找回修改密码的时间 */
  passwordChangedAt?: Date
  disabledAt?: Date
}

export type DeviceDoc = {
  _id: string
  userId?: string
  firstSeenAt: Date
  lastSeenAt: Date
  launches: number
  heartbeats: number
  activeSec: number
  lastIp?: string
  lastVersion?: string
  platform?: string
  arch?: string
  osVersion?: string
  boundAt?: Date
}

export type IpBucketDoc = {
  _id: string
  firstSeenAt: Date
  lastSeenAt: Date
  hits: number
  activeSec: number
  lastDeviceId?: string
}

export type LoginCodeDoc = {
  _id: string
  email: string
  codeHash: string
  createdAt: Date
  expiresAt: Date
  tries: number
  ip: string
  /** 验证码用途；旧记录缺省按 login 处理 */
  purpose?: 'login' | 'reset'
}

export type SettingDoc = {
  _id: string
  passwordHash?: string
  updatedAt?: Date
}

export type UpdateChannel = 'stable' | 'beta'
export type UpdatePlatform = 'win32' | 'darwin' | 'linux'
export type UpdateArch = 'x64' | 'arm64' | 'ia32'

export type UpdateChannelPush = {
  enabled: boolean
  latestVersion?: string
  notes?: string
  publishedAt?: string
  rolloutPercent: number
}

export type UpdateForceChannel = {
  minVersion?: string
}

export type UpdateForcePlatformArch = {
  minVersion?: string
}

export type UpdatePolicy = {
  updatedAt: string
  updatedBy?: string
  push: {
    enabled: boolean
    defaultChannel: UpdateChannel
    checkIntervalHours: number
    autoCheckDefault: boolean
    silentInstallDefault: boolean
    channels: Record<UpdateChannel, UpdateChannelPush>
  }
  force: {
    enabled: boolean
    channels: Record<UpdateChannel, UpdateForceChannel>
    platforms: Partial<Record<UpdatePlatform, Partial<Record<UpdateArch, UpdateForcePlatformArch>>>>
    blockedVersions: string[]
  }
}

export type UpdatePolicyDoc = {
  _id: string
  updatedAt?: Date
  updatedBy?: string
  push?: UpdatePolicy['push']
  force?: UpdatePolicy['force']
}

export type FileDoc = {
  _id: string
  userId: string
  /** 原始文件名（仅展示用，不参与对象路径） */
  name: string
  size: number
  mime: string
  /** 腾讯云 COS 私有桶里的对象地址（key），数据表只记地址不存内容 */
  objectKey: string
  /** 展示给用户的存储位置 */
  storageLabel: '云存储'
  createdAt: Date
}

export type FeatureConfig = {
  /** 单次上传大小上限（字节） */
  uploadMaxBytes: number
  /** 每个注册用户的免费容量（字节） */
  freeStorageBytes: number
  /** 是否允许使用云文档（上传/列表/下载/删除） */
  cloudFilesEnabled: boolean
}

export type SessionDoc = {
  _id: string
  userId: string
  deviceId?: string
  createdAt: Date
  /** 历史字段：现在登录态永不过期（除非主动退出/被管理员删除），新会话不再写入 */
  expiresAt?: Date
  lastSeenAt?: Date
  ip: string
  userAgent?: string
  revokedAt?: Date
}

export type PublicUser = {
  userId: string
  seq?: number
  email: string
  status: UserStatus
  createdAt: Date
  lastLoginAt: Date
  registerIp?: string
  loginCount: number
  usageCount: number
  usageSec: number
  isAdmin?: boolean
}
