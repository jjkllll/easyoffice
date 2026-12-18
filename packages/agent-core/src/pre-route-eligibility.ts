/**
 * Shared precondition for the automatic local-decision pre-route. Only a
 * plain-text user turn with no attachments/images/skills, not an internal
 * queue/batch message, and with the displayed text matching the instruction
 * may skip the main LLM. Interfaces without a channel pass nothing for it.
 */
export interface PreRouteEligibility {
  enabled?: boolean
  images?: number
  attachments?: number
  skills?: number
  /** true for internal queue/batch protocol turns */
  internal?: boolean
  /** false when the text shown to the user differs from the instruction */
  displayMatches?: boolean
}

export function preRouteAllowed(input: PreRouteEligibility): boolean {
  return (
    input.enabled === true &&
    (input.images ?? 0) === 0 &&
    (input.attachments ?? 0) === 0 &&
    (input.skills ?? 0) === 0 &&
    input.internal !== true &&
    input.displayMatches !== false
  )
}