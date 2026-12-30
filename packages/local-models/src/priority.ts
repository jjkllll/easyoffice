/**
 * Which provider a chat turn should use. Kept pure so the rule can be read and
 * tested without a settings file, an AI process or a window.
 *
 * The rule that makes "local first" safe: it only takes over the *unconfigured*
 * default (the built-in EasyOffice entry, i.e. the user never picked a BYOK
 * provider). A user who explicitly saved Claude/OpenAI/DeepSeek keeps it — an
 * upgrade must never silently move someone's chats onto a local model.
 */

export type LocalPriority = 'cloud-only' | 'cloud-first' | 'local-first' | 'local-only'

export const LOCAL_PRIORITIES: readonly LocalPriority[] = [
  'cloud-only',
  'cloud-first',
  'local-first',
  'local-only',
]

/** Absent in older settings files: today's behaviour, i.e. cloud first. */
export const DEFAULT_LOCAL_PRIORITY: LocalPriority = 'local-first'

export const LOCAL_ENDPOINT_ID = 'local-llama'

export interface ProviderChoice {
  /** the provider the settings file (or its normalizer) resolved */
  saved: string
  priority: LocalPriority
  /** a local model is installed AND the runtime passes its executable check */
  ready: boolean
}

/**
 * Returns the provider to use for this turn, or null to keep `saved`.
 *
 * - cloud-only      : never local
 * - cloud-first     : keep whatever the user saved (today's behaviour)
 * - local-first     : local when ready, but only for the unconfigured default
 * - local-only      : local whenever ready; when it is NOT ready the saved
 *                     choice stands so the chat can still run (and the caller
 *                     shows the reason)
 */
export function resolveProvider(choice: ProviderChoice): string | null {
  const { saved, priority, ready } = choice
  switch (priority) {
    case 'cloud-only':
    case 'cloud-first':
      return null
    case 'local-first':
      if (!ready) return null
      // easyoffice is the built-in default: it is what an unconfigured install has
      return saved === 'easyoffice' ? 'custom' : null
    case 'local-only':
      return ready ? 'custom' : null
    default:
      return null
  }
}

/** Whether that turn has to announce "local is not ready" instead of running. */
export function localOnlyBlocked(choice: ProviderChoice): boolean {
  return choice.priority === 'local-only' && !choice.ready
}
