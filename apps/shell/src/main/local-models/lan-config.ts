import { app } from 'electron'
import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

/**
 * Shared LAN settings for the two shareable local runtimes: language models
 * (llama.cpp) and image-generation models (sd-server). Only these two kinds can
 * be exposed on or discovered from the LAN; other local model types never are.
 */
export interface LanShareConfig {
  llmShare: boolean
  llmDiscover: boolean
  imageShare: boolean
  imageDiscover: boolean
}

export interface LanLlmService {
  port: number
  apiKey: string
  modelId: string
  alias: string
  context?: number
}

export interface LanImageService {
  port: number
  modelId: string
  label: string
}

interface LanConfigFile extends LanShareConfig {
  instanceId: string
}

export const LAN_SHARE_CHANNELS = {
  get: 'lan-models:get',
  set: 'lan-models:set',
  changed: 'lan-models:changed',
  imageDiscovered: 'lan-models:image-discovered',
  imageDiscoveredChanged: 'lan-models:image-discovered-changed',
} as const

function configPath(): string {
  return join(app.getPath('userData'), 'lan-models.json')
}

function readFile(): Partial<LanConfigFile> {
  try {
    const parsed = JSON.parse(readFileSync(configPath(), 'utf8')) as unknown
    return parsed && typeof parsed === 'object' ? (parsed as Partial<LanConfigFile>) : {}
  } catch {
    return {}
  }
}

function asConfig(raw: Partial<LanConfigFile>): LanShareConfig {
  return {
    llmShare: raw.llmShare === true,
    llmDiscover: raw.llmDiscover === true,
    imageShare: raw.imageShare === true,
    imageDiscover: raw.imageDiscover === true,
  }
}

export function readLanConfig(): LanShareConfig {
  return asConfig(readFile())
}

/** Stable per-installation id, used to recognise our own broadcasts and key peers. */
export function readLanInstanceId(): string {
  const raw = readFile()
  if (typeof raw.instanceId === 'string' && raw.instanceId.trim()) return raw.instanceId
  const instanceId = `eo-${randomUUID()}`
  const path = configPath()
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, JSON.stringify({ ...asConfig(raw), instanceId }, null, 2), 'utf8')
  return instanceId
}

export function writeLanConfig(patch: Partial<LanShareConfig>): LanShareConfig {
  const raw = readFile()
  const next: LanShareConfig = {
    ...asConfig(raw),
    ...(patch.llmShare !== undefined ? { llmShare: patch.llmShare === true } : {}),
    ...(patch.llmDiscover !== undefined ? { llmDiscover: patch.llmDiscover === true } : {}),
    ...(patch.imageShare !== undefined ? { imageShare: patch.imageShare === true } : {}),
    ...(patch.imageDiscover !== undefined ? { imageDiscover: patch.imageDiscover === true } : {}),
  }
  const instanceId =
    typeof raw.instanceId === 'string' && raw.instanceId.trim()
      ? raw.instanceId
      : `eo-${randomUUID()}`
  const path = configPath()
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, JSON.stringify({ ...next, instanceId }, null, 2), 'utf8')
  return next
}
