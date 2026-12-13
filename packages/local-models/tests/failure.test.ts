import { describe, expect, it } from 'vitest'
import { LOCAL_ENDPOINT_ID, isLocalEndpointFailure } from '../src'

describe('isLocalEndpointFailure', () => {
  it('matches connection failures on the local endpoint', () => {
    expect(
      isLocalEndpointFailure({
        endpointId: LOCAL_ENDPOINT_ID,
        error: new Error('fetch failed: connect ECONNREFUSED 127.0.0.1:18321'),
      }),
    ).toBe(true)
    expect(
      isLocalEndpointFailure({ endpointId: LOCAL_ENDPOINT_ID, error: new Error('socket hang up') }),
    ).toBe(true)
  })

  it('ignores other endpoints and other failures', () => {
    expect(
      isLocalEndpointFailure({ endpointId: 'ep-abc123', error: new Error('ECONNREFUSED') }),
    ).toBe(false)
    expect(
      isLocalEndpointFailure({
        endpointId: LOCAL_ENDPOINT_ID,
        error: new Error('401 Unauthorized'),
      }),
    ).toBe(false)
  })
})
