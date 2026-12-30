import { readFileSync, unlinkSync } from 'node:fs'
import { writeJsonAtomic } from '@easyoffice/electron-utils/atomic-write'
import type {
  FeedbackContext,
  FeedbackCrashRecord,
  FeedbackInput,
  FeedbackKind,
  FeedbackSource,
} from '../shared/feedback-api'

/** Local crash records: kept until the user reviews them on a later launch. */
export const MAX_PENDING_CRASHES = 20
export const CRASH_TTL_MS = 30 * 24 * 60 * 60 * 1000
export const CRASH_STORE_FILE = 'feedback-crash.json'
export const RUN_MARKER_FILE = 'feedback-run.json'
export const MAX_MESSAGE_CHARS = 4000
export const MAX_CONTACT_CHARS = 200
export const MAX_CRASHES_PER_REPORT = 5

export interface RunMarker {
  pid: number
  startedAt: string
  version: string
}

function clip(value: string, max: number): string {
  return value.length > max ? value.slice(0, max) : value
}

/** Accept only the non-sensitive fields we send; drops anything unrecognized. */
export function sanitizeCrashRecord(raw: unknown): FeedbackCrashRecord | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  if (typeof r.at !== 'string' || Number.isNaN(Date.parse(r.at))) return null
  if (typeof r.reason !== 'string' || !r.reason.trim()) return null
  const record: FeedbackCrashRecord = {
    at: clip(r.at.trim(), 64),
    reason: clip(r.reason.trim(), 64),
  }
  if (typeof r.exitCode === 'number' && Number.isInteger(r.exitCode)) record.exitCode = r.exitCode
  if (typeof r.module === 'string' && r.module.trim()) record.module = clip(r.module.trim(), 32)
  if (typeof r.version === 'string' && r.version.trim()) record.version = clip(r.version.trim(), 64)
  return record
}

export function makeCrashRecord(
  reason: string,
  module: string,
  version: string,
  now = Date.now(),
  exitCode?: number,
): FeedbackCrashRecord {
  return {
    at: new Date(now).toISOString(),
    reason,
    module,
    version,
    ...(typeof exitCode === 'number' && Number.isInteger(exitCode) ? { exitCode } : {}),
  }
}

function readStore(file: string): unknown {
  try {
    return JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    return null
  }
}

export function readPendingCrashes(file: string, now = Date.now()): FeedbackCrashRecord[] {
  const raw = readStore(file) as { pending?: unknown } | null
  const list = Array.isArray(raw?.pending) ? raw.pending : []
  const out: FeedbackCrashRecord[] = []
  for (const item of list) {
    const record = sanitizeCrashRecord(item)
    if (!record) continue
    if (now - Date.parse(record.at) > CRASH_TTL_MS) continue
    out.push(record)
  }
  return out.slice(-MAX_PENDING_CRASHES)
}

export function appendCrashRecord(
  file: string,
  record: FeedbackCrashRecord,
  now = Date.now(),
): void {
  const pending = readPendingCrashes(file, now)
  pending.push(record)
  writeJsonAtomic(file, { pending: pending.slice(-MAX_PENDING_CRASHES) }, 0o600)
}

export function clearPendingCrashes(file: string): void {
  try {
    unlinkSync(file)
  } catch {
    // nothing to clear
  }
}

function crashKey(record: FeedbackCrashRecord): string {
  return JSON.stringify([record.at, record.reason, record.exitCode, record.module, record.version])
}

/** Remove exactly the records the user just reviewed; keep any crash recorded meanwhile. */
export function consumePendingCrashes(
  file: string,
  shown: readonly FeedbackCrashRecord[],
  now = Date.now(),
): void {
  const remainingCounts = new Map<string, number>()
  for (const record of shown) {
    const key = crashKey(record)
    remainingCounts.set(key, (remainingCounts.get(key) ?? 0) + 1)
  }
  const remaining = readPendingCrashes(file, now).filter((record) => {
    const key = crashKey(record)
    const count = remainingCounts.get(key) ?? 0
    if (count === 0) return true
    remainingCounts.set(key, count - 1)
    return false
  })
  if (remaining.length === 0) clearPendingCrashes(file)
  else writeJsonAtomic(file, { pending: remaining }, 0o600)
}

export function writeRunMarker(
  file: string,
  version: string,
  now = Date.now(),
  pid = process.pid,
): void {
  const marker: RunMarker = { pid, startedAt: new Date(now).toISOString(), version }
  writeJsonAtomic(file, marker, 0o600)
}

export function readRunMarker(file: string): RunMarker | null {
  const raw = readStore(file) as Record<string, unknown> | null
  if (!raw || typeof raw !== 'object') return null
  if (typeof raw.startedAt !== 'string' || Number.isNaN(Date.parse(raw.startedAt))) return null
  return {
    pid: typeof raw.pid === 'number' ? raw.pid : 0,
    startedAt: raw.startedAt,
    version: typeof raw.version === 'string' ? raw.version : '',
  }
}

export function clearRunMarker(file: string): void {
  try {
    unlinkSync(file)
  } catch {
    // no marker (or already removed)
  }
}

/** A leftover run marker means the previous launch never reached a clean quit. */
export function detectAbnormalExit(
  file: string,
  appVersion: string,
  now = Date.now(),
): FeedbackCrashRecord | null {
  const marker = readRunMarker(file)
  if (!marker) return null
  return makeCrashRecord('abnormal-exit', 'app', marker.version || appVersion, now)
}

function isSource(value: unknown): value is FeedbackSource {
  return value === 'manual' || value === 'crash_review'
}

function isKind(value: unknown): value is FeedbackKind {
  return value === 'bug' || value === 'suggestion'
}

/** Normalize renderer-supplied input before it leaves the app. */
export function sanitizeFeedbackInput(raw: unknown): FeedbackInput | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  if (!isSource(r.source)) return null
  const message = typeof r.message === 'string' ? clip(r.message.trim(), MAX_MESSAGE_CHARS) : ''
  const contact = typeof r.contact === 'string' ? clip(r.contact.trim(), MAX_CONTACT_CHARS) : ''
  const module = typeof r.module === 'string' ? clip(r.module.trim(), 32) : ''
  const crashes = Array.isArray(r.crashes)
    ? r.crashes
        .map(sanitizeCrashRecord)
        .filter((c): c is FeedbackCrashRecord => c !== null)
        .slice(-MAX_CRASHES_PER_REPORT)
    : []
  const source = r.source === 'crash_review' && crashes.length > 0 ? 'crash_review' : 'manual'
  return {
    source,
    kind: isKind(r.kind) ? r.kind : 'bug',
    message,
    ...(contact ? { contact } : {}),
    ...(module ? { module } : {}),
    ...(crashes.length ? { crashes } : {}),
  }
}

/** Request body for POST /api/feedback (matches the server's strict schema). */
export function buildFeedbackBody(input: FeedbackInput, context: FeedbackContext) {
  return {
    source: input.source,
    kind: input.kind,
    ...(input.message ? { message: input.message } : {}),
    ...(input.contact ? { contact: input.contact } : {}),
    ...(input.module ? { module: input.module } : {}),
    ...(input.crashes?.length ? { crashes: input.crashes } : {}),
    appVersion: context.appVersion,
    platform: context.platform,
    arch: context.arch,
    osVersion: context.osVersion,
    uiLanguage: context.uiLanguage,
  }
}

export function formatFeedbackError(status: number, body: unknown): string {
  if (body && typeof body === 'object') {
    const message = (body as { error?: { message?: unknown } }).error?.message
    if (typeof message === 'string' && message.trim()) return message
  }
  return `HTTP ${status}`
}
