import { z } from 'zod'
import { COLLECTIONS, type Database } from '../db.js'
import { sha256Hex } from '../lib/crypto.js'
import { Errors } from '../lib/errors.js'
import type {
  DeviceDoc,
  UpdateArch,
  UpdateChannel,
  UpdateChannelPush,
  UpdateForceChannel,
  UpdateForcePlatformArch,
  UpdatePlatform,
  UpdatePolicy,
  UpdatePolicyDoc,
} from '../types.js'

export const UPDATE_POLICY_ID = 'update_policy'

const CACHE_TTL_MS = 60_000
const PREVIEW_PAGE_SIZE = 1000
const PREVIEW_MAX_SCAN = 5000

const cache = new WeakMap<Database, { policy: UpdatePolicy; expiresAt: number }>()

// ---------- semver ----------

const NUMERIC = /^\d+$/

export type ParsedVersion = { parts: number[]; prerelease: string | null }

export function parseVersion(value: string): ParsedVersion | null {
  const text = String(value).trim()
  if (!text) return null
  const core = text.split('+')[0] ?? ''
  const dash = core.indexOf('-')
  const release = dash === -1 ? core : core.slice(0, dash)
  const parts = release.split('.')
  if (parts.length === 0 || parts.length > 4 || parts.some((p) => !NUMERIC.test(p))) return null
  return {
    parts: parts.map(Number),
    prerelease: dash === -1 ? null : core.slice(dash + 1),
  }
}

function comparePrerelease(a: string | null, b: string | null): number {
  if (a === null && b === null) return 0
  if (a === null) return 1
  if (b === null) return -1
  const left = a.split('.')
  const right = b.split('.')
  for (let i = 0; i < Math.max(left.length, right.length); i++) {
    const x = left[i]
    const y = right[i]
    if (x === undefined) return -1
    if (y === undefined) return 1
    const numericX = NUMERIC.test(x)
    const numericY = NUMERIC.test(y)
    if (numericX && numericY) {
      const delta = Number(x) - Number(y)
      if (delta !== 0) return delta
      continue
    }
    if (numericX !== numericY) return numericX ? -1 : 1
    if (x !== y) return x < y ? -1 : 1
  }
  return 0
}

/** 比较两个 semver；任一非法时返回 null。a < b 为负，相等为 0，a > b 为正。 */
export function compareVersions(a: string, b: string): number | null {
  const pa = parseVersion(a)
  const pb = parseVersion(b)
  if (!pa || !pb) return null
  const len = Math.max(pa.parts.length, pb.parts.length, 3)
  for (let i = 0; i < len; i++) {
    const x = pa.parts[i] ?? 0
    const y = pb.parts[i] ?? 0
    if (x !== y) return x - y
  }
  return comparePrerelease(pa.prerelease, pb.prerelease)
}

export function isValidVersion(value: string | undefined | null): value is string {
  if (typeof value !== 'string') return false
  return parseVersion(value) !== null
}

// ---------- 默认策略与存储规范化 ----------

export function defaultUpdatePolicy(): UpdatePolicy {
  return {
    updatedAt: new Date(0).toISOString(),
    push: {
      enabled: true,
      defaultChannel: 'stable',
      checkIntervalHours: 4,
      autoCheckDefault: true,
      silentInstallDefault: false,
      channels: {
        stable: { enabled: true, rolloutPercent: 100 },
        beta: { enabled: false, rolloutPercent: 100 },
      },
    },
    force: {
      // 默认关闭强更：先发“带策略能力但不启用强更”的版本，由管理员按需开启
      enabled: false,
      channels: { stable: {}, beta: {} },
      platforms: {},
      blockedVersions: [],
    },
  }
}

function isoOrUndefined(value: unknown): string | undefined {
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? undefined : value.toISOString()
  }
  if (typeof value === 'string' && value.trim()) return value.trim()
  return undefined
}

function normalizeString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed ? trimmed : undefined
}

function normalizeChannelPush(raw: unknown, fallback: UpdateChannelPush): UpdateChannelPush {
  const obj = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const latestVersion = normalizeString(obj.latestVersion)
  const notes = typeof obj.notes === 'string' ? obj.notes : undefined
  const publishedAt = isoOrUndefined(obj.publishedAt)
  const rolloutRaw = Number(obj.rolloutPercent)
  const rolloutPercent =
    Number.isFinite(rolloutRaw) && rolloutRaw >= 0 && rolloutRaw <= 100
      ? Math.floor(rolloutRaw)
      : fallback.rolloutPercent
  return {
    enabled: typeof obj.enabled === 'boolean' ? obj.enabled : fallback.enabled,
    ...(latestVersion ? { latestVersion } : {}),
    ...(notes ? { notes } : {}),
    ...(publishedAt ? { publishedAt } : {}),
    rolloutPercent,
  }
}

function normalizeForceMin(raw: unknown): UpdateForceChannel {
  const obj = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const minVersion = normalizeString(obj.minVersion)
  return minVersion ? { minVersion } : {}
}

function normalizePlatforms(raw: unknown): UpdatePolicy['force']['platforms'] {
  const out: UpdatePolicy['force']['platforms'] = {}
  if (!raw || typeof raw !== 'object') return out
  const obj = raw as Record<string, unknown>
  for (const platform of ['win32', 'darwin', 'linux'] as const) {
    const entry = obj[platform]
    if (!entry || typeof entry !== 'object') continue
    const archObj = entry as Record<string, unknown>
    const platformOut: Partial<Record<UpdateArch, UpdateForcePlatformArch>> = {}
    for (const arch of ['x64', 'arm64', 'ia32'] as const) {
      const minRaw = archObj[arch]
      if (!minRaw || typeof minRaw !== 'object') continue
      const min = normalizeString((minRaw as Record<string, unknown>).minVersion)
      if (min) platformOut[arch] = { minVersion: min }
    }
    if (Object.keys(platformOut).length > 0) out[platform] = platformOut
  }
  return out
}

export function normalizeStoredPolicy(raw: UpdatePolicyDoc | null): UpdatePolicy {
  const base = defaultUpdatePolicy()
  if (!raw) return base
  const pushRaw = (raw.push ?? {}) as Partial<UpdatePolicy['push']>
  const forceRaw = (raw.force ?? {}) as Partial<UpdatePolicy['force']>
  const intervalRaw = Number(pushRaw.checkIntervalHours)
  const checkIntervalHours =
    Number.isFinite(intervalRaw) && intervalRaw >= 1 && intervalRaw <= 168
      ? intervalRaw
      : base.push.checkIntervalHours

  const channelsRaw = (pushRaw.channels ?? {}) as Record<string, unknown>
  const channels: Record<UpdateChannel, UpdateChannelPush> = {
    stable: normalizeChannelPush(channelsRaw.stable, base.push.channels.stable),
    beta: normalizeChannelPush(channelsRaw.beta, base.push.channels.beta),
  }

  const forceChannelsRaw = (forceRaw.channels ?? {}) as Record<string, unknown>
  const blockedRaw = Array.isArray(forceRaw.blockedVersions) ? forceRaw.blockedVersions : []
  const blockedVersions = blockedRaw
    .filter((v): v is string => typeof v === 'string')
    .map((v) => v.trim())
    .filter((v) => isValidVersion(v))

  return {
    updatedAt: isoOrUndefined(raw.updatedAt) ?? base.updatedAt,
    ...(raw.updatedBy ? { updatedBy: String(raw.updatedBy) } : {}),
    push: {
      enabled: typeof pushRaw.enabled === 'boolean' ? pushRaw.enabled : base.push.enabled,
      defaultChannel: pushRaw.defaultChannel === 'beta' ? 'beta' : 'stable',
      checkIntervalHours,
      autoCheckDefault:
        typeof pushRaw.autoCheckDefault === 'boolean'
          ? pushRaw.autoCheckDefault
          : base.push.autoCheckDefault,
      silentInstallDefault:
        typeof pushRaw.silentInstallDefault === 'boolean'
          ? pushRaw.silentInstallDefault
          : base.push.silentInstallDefault,
      channels,
    },
    force: {
      enabled: typeof forceRaw.enabled === 'boolean' ? forceRaw.enabled : base.force.enabled,
      channels: {
        stable: normalizeForceMin(forceChannelsRaw.stable),
        beta: normalizeForceMin(forceChannelsRaw.beta),
      },
      platforms: normalizePlatforms(forceRaw.platforms),
      blockedVersions,
    },
  }
}

// ---------- 管理端输入校验 ----------

const rawVersion = z.string().trim().max(64)
const rawDate = z.string().trim().max(64)

const channelPushInputSchema = z.object({
  enabled: z.boolean(),
  latestVersion: rawVersion.optional(),
  notes: z.string().max(4000).optional(),
  publishedAt: rawDate.optional(),
  rolloutPercent: z.number().int().min(0).max(100),
})

const forceMinInputSchema = z.object({
  minVersion: rawVersion.optional(),
})

const platformArchInputSchema = z.object({
  minVersion: rawVersion.optional(),
})

const platformEntryInputSchema = z.object({
  x64: platformArchInputSchema.optional(),
  arm64: platformArchInputSchema.optional(),
  ia32: platformArchInputSchema.optional(),
})

export const updatePolicyInputSchema = z.object({
  push: z.object({
    enabled: z.boolean(),
    defaultChannel: z.enum(['stable', 'beta']),
    checkIntervalHours: z.number().min(1).max(168),
    autoCheckDefault: z.boolean(),
    silentInstallDefault: z.boolean(),
    channels: z.object({
      stable: channelPushInputSchema,
      beta: channelPushInputSchema,
    }),
  }),
  force: z.object({
    enabled: z.boolean(),
    channels: z.object({
      stable: forceMinInputSchema,
      beta: forceMinInputSchema,
    }),
    platforms: z
      .object({
        win32: platformEntryInputSchema.optional(),
        darwin: platformEntryInputSchema.optional(),
        linux: platformEntryInputSchema.optional(),
      })
      .optional(),
    blockedVersions: z.array(rawVersion).max(100),
  }),
})

export type UpdatePolicyInput = z.infer<typeof updatePolicyInputSchema>

function badRequest(message: string): never {
  throw Errors.badRequest('invalid_request', message)
}

function normalizeVersionField(
  value: string | undefined,
  label: string,
  allowEmpty = true,
): string | undefined {
  if (value === undefined) return undefined
  const trimmed = value.trim()
  if (!trimmed) {
    if (allowEmpty) return undefined
    badRequest(`${label} 不能为空`)
  }
  if (!isValidVersion(trimmed)) badRequest(`${label} 版本号格式不正确（示例 0.3.8 / 0.3.8-beta.1）`)
  return trimmed
}

function normalizeDateField(value: string | undefined, label: string): string | undefined {
  if (value === undefined) return undefined
  const trimmed = value.trim()
  if (!trimmed) return undefined
  const parsed = Date.parse(trimmed)
  if (Number.isNaN(parsed)) badRequest(`${label} 日期格式不正确（示例 2026-12-19T00:00:00.000Z）`)
  return new Date(parsed).toISOString()
}

/** 将管理端提交的表单校验并规范化为可存储的策略（不含 updatedAt/updatedBy）。 */
export function normalizePolicyInput(
  input: UpdatePolicyInput,
): Omit<UpdatePolicy, 'updatedAt' | 'updatedBy'> {
  const channelInputs: Record<UpdateChannel, z.infer<typeof channelPushInputSchema>> = input.push
    .channels
  const channels = {} as Record<UpdateChannel, UpdateChannelPush>
  for (const channel of ['stable', 'beta'] as const) {
    const raw = channelInputs[channel]
    const latestVersion = normalizeVersionField(raw.latestVersion, `${channel} 通道 latestVersion`)
    const notes = raw.notes?.trim() ? raw.notes : undefined
    const publishedAt = normalizeDateField(raw.publishedAt, `${channel} 通道 publishedAt`)
    channels[channel] = {
      enabled: raw.enabled,
      ...(latestVersion ? { latestVersion } : {}),
      ...(notes ? { notes } : {}),
      ...(publishedAt ? { publishedAt } : {}),
      rolloutPercent: raw.rolloutPercent,
    }
  }

  const forceChannels: Record<UpdateChannel, UpdateForceChannel> = { stable: {}, beta: {} }
  for (const channel of ['stable', 'beta'] as const) {
    const minVersion = normalizeVersionField(
      input.force.channels[channel].minVersion,
      `${channel} 通道 minVersion`,
    )
    if (minVersion) forceChannels[channel] = { minVersion }
  }

  const platforms: UpdatePolicy['force']['platforms'] = {}
  for (const platform of ['win32', 'darwin', 'linux'] as const) {
    const rawPlatform = input.force.platforms?.[platform]
    if (!rawPlatform) continue
    const platformOut: Partial<Record<UpdateArch, UpdateForcePlatformArch>> = {}
    for (const arch of ['x64', 'arm64', 'ia32'] as const) {
      const rawArch = rawPlatform[arch]
      if (!rawArch) continue
      const minVersion = normalizeVersionField(rawArch.minVersion, `${platform}/${arch} minVersion`)
      if (minVersion) platformOut[arch] = { minVersion }
    }
    if (Object.keys(platformOut).length > 0) platforms[platform] = platformOut
  }

  const blockedVersions: string[] = []
  for (const raw of input.force.blockedVersions) {
    const version = normalizeVersionField(raw, 'blockedVersions', false)
    if (version && !blockedVersions.includes(version)) blockedVersions.push(version)
  }

  // 交叉校验：minVersion 不得高于 latestVersion
  for (const channel of ['stable', 'beta'] as const) {
    const latest = channels[channel].latestVersion
    const min = forceChannels[channel].minVersion
    if (latest && min) {
      const cmp = compareVersions(min, latest)
      if (cmp !== null && cmp > 0) {
        badRequest(
          `${channel} 通道最低版本（minVersion=${min}）不能高于最新版本（latestVersion=${latest}）`,
        )
      }
    }
  }
  const latestCandidates = (['stable', 'beta'] as const)
    .map((ch) => channels[ch].latestVersion)
    .filter((v): v is string => Boolean(v))
  if (latestCandidates.length > 0) {
    let highest = latestCandidates[0]!
    for (const candidate of latestCandidates.slice(1)) {
      const cmp = compareVersions(candidate, highest)
      if (cmp !== null && cmp > 0) highest = candidate
    }
    for (const [platform, archs] of Object.entries(platforms)) {
      for (const [arch, cfg] of Object.entries(archs ?? {})) {
        const min = cfg?.minVersion
        if (!min) continue
        const cmp = compareVersions(min, highest)
        if (cmp !== null && cmp > 0) {
          badRequest(
            `${platform}/${arch} 最低版本（minVersion=${min}）不能高于最新版本（${highest}）`,
          )
        }
      }
    }
  }

  return {
    push: {
      enabled: input.push.enabled,
      defaultChannel: input.push.defaultChannel,
      checkIntervalHours: input.push.checkIntervalHours,
      autoCheckDefault: input.push.autoCheckDefault,
      silentInstallDefault: input.push.silentInstallDefault,
      channels,
    },
    force: {
      enabled: input.force.enabled,
      channels: forceChannels,
      platforms,
      blockedVersions,
    },
  }
}

// ---------- 读写服务 ----------

async function persistPolicy(db: Database, policy: UpdatePolicy): Promise<void> {
  const doc = {
    _id: UPDATE_POLICY_ID,
    updatedAt: new Date(policy.updatedAt),
    ...(policy.updatedBy ? { updatedBy: policy.updatedBy } : {}),
    push: policy.push,
    force: policy.force,
  }
  await db.upsert(COLLECTIONS.settings, doc)
  cache.set(db, { policy, expiresAt: Date.now() + CACHE_TTL_MS })
}

export function invalidateUpdatePolicyCache(db: Database): void {
  cache.delete(db)
}

export async function getUpdatePolicy(
  db: Database,
  options: { fresh?: boolean } = {},
): Promise<UpdatePolicy> {
  const now = Date.now()
  if (!options.fresh) {
    const hit = cache.get(db)
    if (hit && hit.expiresAt > now) return hit.policy
  }
  const raw = await db.get<UpdatePolicyDoc>(COLLECTIONS.settings, UPDATE_POLICY_ID)
  const policy = normalizeStoredPolicy(raw)
  cache.set(db, { policy, expiresAt: now + CACHE_TTL_MS })
  return policy
}

export async function saveUpdatePolicy(
  db: Database,
  input: UpdatePolicyInput,
  updatedBy: string,
): Promise<UpdatePolicy> {
  const normalized = normalizePolicyInput(input)
  const policy: UpdatePolicy = {
    ...normalized,
    updatedAt: new Date().toISOString(),
    ...(updatedBy ? { updatedBy } : {}),
  }
  await persistPolicy(db, policy)
  return policy
}

export type PublishUpdateInput = {
  channel: UpdateChannel
  version: string
  notes?: string
  publishedAt?: string
  rolloutPercent?: number
}

export async function publishUpdate(
  db: Database,
  input: PublishUpdateInput,
  updatedBy = 'ci',
): Promise<UpdatePolicy> {
  const version = normalizeVersionField(input.version, 'version', false)!
  const publishedAt =
    normalizeDateField(input.publishedAt, 'publishedAt') ?? new Date().toISOString()
  if (input.rolloutPercent !== undefined) {
    if (
      !Number.isInteger(input.rolloutPercent) ||
      input.rolloutPercent < 0 ||
      input.rolloutPercent > 100
    ) {
      badRequest('rolloutPercent 需为 0~100 的整数')
    }
  }
  if (input.notes !== undefined && input.notes.length > 4000)
    badRequest('notes 过长（最多 4000 字）')

  const current = await getUpdatePolicy(db, { fresh: true })
  const channelCfg: UpdateChannelPush = {
    ...current.push.channels[input.channel],
    latestVersion: version,
    publishedAt,
    ...(input.notes !== undefined ? { notes: input.notes } : {}),
    ...(input.rolloutPercent !== undefined ? { rolloutPercent: input.rolloutPercent } : {}),
  }
  const policy: UpdatePolicy = {
    ...current,
    updatedAt: new Date().toISOString(),
    ...(updatedBy ? { updatedBy } : {}),
    push: {
      ...current.push,
      channels: {
        ...current.push.channels,
        [input.channel]: channelCfg,
      },
    },
  }
  await persistPolicy(db, policy)
  return policy
}

// ---------- 客户端解析 ----------

export type ClientPolicyParams = {
  channel?: string
  platform?: string
  arch?: string
  currentVersion?: string
  deviceId?: string
}

export type ClientUpdatePolicy = {
  updatedAt: string
  channel: UpdateChannel
  push: {
    enabled: boolean
    checkIntervalHours: number
    autoCheckDefault: boolean
    silentInstallDefault: boolean
    latestVersion: string | null
    notes: string
    rolloutPercent: number
    rolloutEligible: boolean
  }
  force: {
    required: boolean
    minVersion: string | null
    reason: 'below-min-version' | 'blocked-version' | null
    silent: true
    installOnQuit: true
  }
}

function isPlatform(value: string | undefined): value is UpdatePlatform {
  return value === 'win32' || value === 'darwin' || value === 'linux'
}

function isArch(value: string | undefined): value is UpdateArch {
  return value === 'x64' || value === 'arm64' || value === 'ia32'
}

export function isRolloutEligible(deviceId: string | undefined, rolloutPercent: number): boolean {
  if (rolloutPercent >= 100) return true
  if (rolloutPercent <= 0) return false
  if (!deviceId) return false
  const bucket = parseInt(sha256Hex(deviceId).slice(0, 8), 16) % 100
  return bucket < rolloutPercent
}

export function resolveClientPolicy(
  policy: UpdatePolicy,
  params: ClientPolicyParams = {},
): ClientUpdatePolicy {
  let channel: UpdateChannel =
    params.channel === 'beta' || params.channel === 'stable'
      ? params.channel
      : policy.push.defaultChannel
  if (channel === 'beta' && !policy.push.channels.beta.enabled) channel = 'stable'
  const channelCfg = policy.push.channels[channel]

  // 有效阈值 = 通道阈值与平台+架构覆写阈值中更严格（更大）者
  const thresholds: string[] = []
  const channelMin = policy.force.channels[channel]?.minVersion
  if (isValidVersion(channelMin)) thresholds.push(channelMin)
  const platform = isPlatform(params.platform) ? params.platform : undefined
  const arch = isArch(params.arch) ? params.arch : undefined
  const overrideMin =
    platform && arch ? policy.force.platforms[platform]?.[arch]?.minVersion : undefined
  if (isValidVersion(overrideMin)) thresholds.push(overrideMin)
  let effectiveMin: string | undefined
  for (const candidate of thresholds) {
    if (!effectiveMin || (compareVersions(candidate, effectiveMin) ?? 0) > 0)
      effectiveMin = candidate
  }

  const currentVersion = isValidVersion(params.currentVersion)
    ? params.currentVersion.trim()
    : undefined
  let required = false
  let reason: ClientUpdatePolicy['force']['reason'] = null
  if (policy.force.enabled && currentVersion) {
    if (effectiveMin && (compareVersions(currentVersion, effectiveMin) ?? 0) < 0) {
      required = true
      reason = 'below-min-version'
    } else if (
      policy.force.blockedVersions.some((bad) => compareVersions(currentVersion, bad) === 0)
    ) {
      required = true
      reason = 'blocked-version'
    }
  }

  return {
    updatedAt: policy.updatedAt,
    channel,
    push: {
      // 总开关与通道级开关都启用才下发推送（禁用某通道后该通道不再推普通更新）
      enabled: policy.push.enabled && channelCfg.enabled,
      checkIntervalHours: policy.push.checkIntervalHours,
      autoCheckDefault: policy.push.autoCheckDefault,
      silentInstallDefault: policy.push.silentInstallDefault,
      latestVersion: channelCfg.latestVersion ?? null,
      notes: channelCfg.notes ?? '',
      rolloutPercent: channelCfg.rolloutPercent,
      rolloutEligible: isRolloutEligible(params.deviceId, channelCfg.rolloutPercent),
    },
    force: {
      required,
      minVersion: policy.force.enabled ? (effectiveMin ?? null) : null,
      reason,
      silent: true,
      installOnQuit: true,
    },
  }
}

export function summarizePolicyForSite(policy: UpdatePolicy): {
  latestVersion: string | null
  minVersion: string | null
  releaseNotes: string | null
} {
  const channel = policy.push.channels[policy.push.defaultChannel] ?? policy.push.channels.stable
  const minCandidates = (['stable', 'beta'] as const)
    .map((ch) => policy.force.channels[ch]?.minVersion)
    .filter((v): v is string => isValidVersion(v))
  let minVersion: string | null = null
  if (policy.force.enabled && minCandidates.length > 0) {
    minVersion = minCandidates[0]!
    for (const candidate of minCandidates.slice(1)) {
      if ((compareVersions(candidate, minVersion) ?? 0) < 0) minVersion = candidate
    }
  }
  return {
    latestVersion: channel.latestVersion ?? null,
    minVersion,
    releaseNotes: channel.notes ?? null,
  }
}

// ---------- 管理端受影响设备预览 ----------

export type PreviewAffectedParams = {
  minVersion: string
  channel?: UpdateChannel
  platform?: string
  arch?: string
}

export type PreviewAffectedResult = {
  minVersion: string
  channel: UpdateChannel
  platform: string | null
  arch: string | null
  totalDevices: number
  scanned: number
  affected: number
  unknownVersion: number
  missingArch: number
  truncated: boolean
}

/**
 * 按 eo_devices.lastVersion 估算低于 minVersion 的设备数。
 * Database 抽象不支持在 PG 内做 semver 比较，这里分页扫描（上限 PREVIEW_MAX_SCAN 条）并在 JS 内比较；
 * 超过上限时返回 truncated=true 提示估算值偏差。
 */
export async function previewAffectedDevices(
  db: Database,
  params: PreviewAffectedParams,
): Promise<PreviewAffectedResult> {
  const minVersion = normalizeVersionField(params.minVersion, 'minVersion', false)!
  const channel: UpdateChannel = params.channel === 'beta' ? 'beta' : 'stable'
  const platform = params.platform?.trim() || null
  const arch = params.arch?.trim() || null

  let scanned = 0
  let affected = 0
  let unknownVersion = 0
  let missingArch = 0
  let totalDevices = 0
  let truncated = false

  for (let skip = 0; skip < PREVIEW_MAX_SCAN; skip += PREVIEW_PAGE_SIZE) {
    const { items, total } = await db.queryPage<DeviceDoc>(COLLECTIONS.devices, {
      orderBy: [{ field: 'lastSeenAt', direction: 'desc' }],
      skip,
      limit: PREVIEW_PAGE_SIZE,
    })
    if (skip === 0) totalDevices = total
    if (items.length === 0) break
    scanned += items.length

    for (const device of items) {
      if (platform && device.platform !== platform) continue
      if (arch) {
        if (!device.arch) {
          missingArch++
          continue
        }
        if (device.arch !== arch) continue
      }
      if (!isValidVersion(device.lastVersion)) {
        unknownVersion++
        continue
      }
      const cmp = compareVersions(device.lastVersion, minVersion)
      if (cmp !== null && cmp < 0) affected++
    }

    if (scanned >= totalDevices) break
    if (skip + PREVIEW_PAGE_SIZE >= PREVIEW_MAX_SCAN && scanned < totalDevices) truncated = true
  }

  if (scanned < totalDevices && !truncated) truncated = true

  return {
    minVersion,
    channel,
    platform,
    arch,
    totalDevices,
    scanned,
    affected,
    unknownVersion,
    missingArch,
    truncated,
  }
}
