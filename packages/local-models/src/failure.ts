import { LOCAL_ENDPOINT_ID } from './priority'

/**
 * Recognises "the local model is gone" among chat failures, so an editor can
 * offer a one-click switch instead of a dead end. Deliberately narrow: a
 * timeout or a 4xx on a working local model is a different problem.
 */
export function isLocalEndpointFailure(input: {
  endpointId: string | undefined
  error: unknown
}): boolean {
  if (input.endpointId !== LOCAL_ENDPOINT_ID) return false
  const message = input.error instanceof Error ? input.error.message : String(input.error ?? '')
  return /ECONNREFUSED|fetch failed|Failed to fetch|socket hang up|connection refused|connect ECONN|ERR_CONNECTION_REFUSED/i.test(
    message,
  )
}
