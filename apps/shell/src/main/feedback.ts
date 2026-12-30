import { release as osRelease } from 'node:os'
import { join } from 'node:path'
import { app, dialog, ipcMain } from 'electron'
import type { BrowserWindow } from 'electron'
import { createI18n, isLang } from '@easyoffice/i18n'
import type { Lang } from '@easyoffice/i18n'
import { currentServiceAuthToken } from './service-heartbeat'
import { updateServiceBaseUrl } from './update-policy'
import { feedbackStrings } from '../shared/feedback-strings'
import {
  FEEDBACK_CHANNELS,
  type FeedbackContext,
  type FeedbackResult,
  type FeedbackTarget,
} from '../shared/feedback-api'
import {
  CRASH_STORE_FILE,
  MAX_CRASHES_PER_REPORT,
  RUN_MARKER_FILE,
  appendCrashRecord,
  buildFeedbackBody,
  consumePendingCrashes,
  clearRunMarker,
  detectAbnormalExit,
  formatFeedbackError,
  makeCrashRecord,
  readPendingCrashes,
  sanitizeFeedbackInput,
  writeRunMarker,
} from './feedback-core'

const tFeedback = createI18n(feedbackStrings)

/** Only real renderer crashes count; teardown/kill reasons from normal close are ignored. */
const RECORDED_CRASH_REASONS = new Set([
  'crashed',
  'oom',
  'abnormal-exit',
  'launch-failed',
  'integrity-failure',
])

function feedbackLang(deps: FeedbackMainDeps): Lang {
  const lang = deps.getLanguage()
  return isLang(lang) ? lang : 'en'
}

export interface FeedbackMainDeps {
  userDataDir: string
  appVersion: string
  /** current UI language (a Lang value) */
  getLanguage: () => string
  /** Home/tab kind of the active surface, used as the report's module */
  getActiveModule: () => string
  /** module for a crashing webContents; null ignores invisible/hidden views */
  describeCrashModule: (webContentsId: number) => string | null
  /** true during the app quit path so teardown is never recorded as a crash */
  isQuitting: () => boolean
  isHeadless: () => boolean
  getShellWindow: () => BrowserWindow | null
  /** focus the shell, switch to Home and open the feedback dialog there */
  openFeedback: (target: FeedbackTarget) => void
  /** anonymous install id reused for feedback rate limiting/attribution */
  getDeviceId: () => string
  fetchFn?: typeof fetch
  promptDelayMs?: number
}

function crashStorePath(deps: FeedbackMainDeps): string {
  return join(deps.userDataDir, CRASH_STORE_FILE)
}

function runMarkerPath(deps: FeedbackMainDeps): string {
  return join(deps.userDataDir, RUN_MARKER_FILE)
}

function osVersion(): string {
  return typeof process.getSystemVersion === 'function' ? process.getSystemVersion() : osRelease()
}

function feedbackContext(deps: FeedbackMainDeps): FeedbackContext {
  return {
    appVersion: deps.appVersion,
    platform: process.platform,
    arch: process.arch,
    osVersion: osVersion(),
    uiLanguage: deps.getLanguage(),
  }
}

async function submitFeedback(raw: unknown, deps: FeedbackMainDeps): Promise<FeedbackResult> {
  const input = sanitizeFeedbackInput(raw)
  if (!input) return { ok: false, message: tFeedback(feedbackLang(deps), 'unavailable') }
  if (input.source === 'manual' && !input.message) return { ok: false, message: '请填写问题描述' }
  const base = updateServiceBaseUrl()
  if (!base) return { ok: false, message: tFeedback(feedbackLang(deps), 'unavailable') }
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'X-Device-Id': deps.getDeviceId(),
  }
  const token = currentServiceAuthToken()
  if (token) headers.Authorization = `Bearer ${token}`
  try {
    const fetchFn = deps.fetchFn ?? fetch
    const res = await fetchFn(`${base.replace(/\/+$/, '')}/api/feedback`, {
      method: 'POST',
      headers,
      body: JSON.stringify(buildFeedbackBody(input, feedbackContext(deps))),
      signal: AbortSignal.timeout(15_000),
    })
    const body: unknown = await res.json().catch(() => null)
    if (res.ok) return { ok: true, message: '' }
    return { ok: false, message: formatFeedbackError(res.status, body) }
  } catch {
    return { ok: false, message: tFeedback(feedbackLang(deps), 'unavailable') }
  }
}

/** Register the feedback IPC handlers, run marker and renderer-crash recorder. */
export function initFeedback(deps: FeedbackMainDeps): void {
  ipcMain.handle(FEEDBACK_CHANNELS.getContext, () => feedbackContext(deps))
  ipcMain.handle(FEEDBACK_CHANNELS.submit, (_event, input: unknown) => submitFeedback(input, deps))

  if (deps.isHeadless()) return

  try {
    const abnormal = detectAbnormalExit(runMarkerPath(deps), deps.appVersion)
    if (abnormal) appendCrashRecord(crashStorePath(deps), abnormal)
    writeRunMarker(runMarkerPath(deps), deps.appVersion)
  } catch {
    // crash bookkeeping must never block startup
  }

  app.on('web-contents-created', (_event, contents) => {
    contents.on('render-process-gone', (_event, details) => {
      try {
        if (deps.isHeadless() || deps.isQuitting()) return
        if (!RECORDED_CRASH_REASONS.has(details.reason)) return
        const module = deps.describeCrashModule(contents.id)
        if (!module) return
        appendCrashRecord(
          crashStorePath(deps),
          makeCrashRecord(details.reason, module, deps.appVersion, Date.now(), details.exitCode),
        )
      } catch {
        // diagnostics are best effort and must never make a crash worse
      }
    })
  })
}

/** Clear the run marker only when the app truly reaches a clean quit. */
export function markFeedbackCleanExit(deps: FeedbackMainDeps): void {
  if (deps.isHeadless()) return
  clearRunMarker(runMarkerPath(deps))
}

/**
 * After startup, if unreviewed crash records exist, ask once whether to report
 * them. The batch is consumed either way, so a crash loop never nags forever.
 * Nothing is sent until the user confirms in the feedback dialog.
 */
export function scheduleCrashPrompt(deps: FeedbackMainDeps): void {
  if (deps.isHeadless()) return
  const store = crashStorePath(deps)
  const pending = readPendingCrashes(store)
  if (pending.length === 0) return
  const timer = setTimeout(() => {
    void (async () => {
      try {
        const lang = feedbackLang(deps)
        const t = (key: Parameters<typeof tFeedback>[1]) => tFeedback(lang, key)
        const crashes = pending.slice(-MAX_CRASHES_PER_REPORT)
        const win = deps.getShellWindow()
        if (!win || win.isDestroyed()) return
        const options = {
          type: 'warning' as const,
          title: 'EasyOffice',
          message: t('crashTitle'),
          detail: t('crashBody'),
          buttons: [t('crashReport'), t('crashDismiss')],
          defaultId: 0,
          cancelId: 1,
          noLink: true,
        }
        const result = await dialog.showMessageBox(win, options)
        // consume the whole batch shown at startup, keeping anything recorded since
        consumePendingCrashes(store, pending)
        if (result.response === 0) {
          deps.openFeedback({
            source: 'crash_review',
            module: deps.getActiveModule(),
            crashes,
          })
        }
      } catch {
        // a failed prompt must not disturb startup
      }
    })()
  }, deps.promptDelayMs ?? 2500)
  timer.unref?.()
}

export { feedbackContext as buildFeedbackContext }
