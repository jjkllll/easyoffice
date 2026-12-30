export type FeedbackSource = 'manual' | 'crash_review'
export type FeedbackKind = 'bug' | 'suggestion'

/** One crash occurrence stored locally; never contains document titles, paths or content. */
export interface FeedbackCrashRecord {
  at: string
  reason: string
  exitCode?: number
  module?: string
  version?: string
}

export interface FeedbackTarget {
  source: FeedbackSource
  module?: string
  crashes?: FeedbackCrashRecord[]
}

export interface FeedbackContext {
  appVersion: string
  platform: string
  arch: string
  osVersion: string
  uiLanguage: string
}

export interface FeedbackInput {
  source: FeedbackSource
  kind: FeedbackKind
  message: string
  contact?: string
  module?: string
  crashes?: FeedbackCrashRecord[]
}

export interface FeedbackResult {
  ok: boolean
  /** localized error reason shown in the dialog when ok is false */
  message: string
}

export const FEEDBACK_CHANNELS = {
  getContext: 'feedback:get-context',
  submit: 'feedback:submit',
  /** main → shell renderer: open the feedback dialog (menu click or crash prompt) */
  openFeedback: 'home:open-feedback',
} as const
