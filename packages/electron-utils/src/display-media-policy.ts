/** Shared permission handshake between the voice loopback and Slides screen-recording handlers. */
export interface VoiceLoopbackRequest {
  audioRequested: boolean
  videoRequested: boolean
  frameUrl?: string | undefined
  mainFrame: boolean
}

let policy: ((request: VoiceLoopbackRequest) => boolean) | null = null
let handlerInstalled = false

export function markDisplayMediaHandlerInstalled(): void {
  handlerInstalled = true
}

export function isDisplayMediaHandlerInstalled(): boolean {
  return handlerInstalled
}

export function setVoiceLoopbackPolicy(next: ((request: VoiceLoopbackRequest) => boolean) | null): void {
  policy = next
}

export function voiceLoopbackAllowed(request: VoiceLoopbackRequest): boolean {
  try {
    return policy?.(request) === true
  } catch {
    return false
  }
}
