/**
 * The one place that knows whether a local model can serve a request. The main
 * process registers the probe when the local-model IPC is set up; everything
 * else asks here, so no reader has to import Electron or spawn anything.
 */

let probe: (() => boolean) | null = null

export function setLocalReadinessProbe(fn: (() => boolean) | null): void {
  probe = fn
}

/** True when a model is installed and the runtime executable was found. */
export function localReady(): boolean {
  try {
    return probe?.() ?? false
  } catch {
    return false
  }
}
