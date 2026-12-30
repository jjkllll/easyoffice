import PythonWorker from './python-worker?worker'
import type { ScriptTableData } from './script-worker'

export const PYTHON_TIMEOUT_MS = 60_000

export interface PythonWorkerOutcome {
  ok: boolean
  result?: unknown
  error?: string
}

export function runPythonInWorker(
  tables: Record<string, ScriptTableData>,
  script: string,
  timeoutMs = PYTHON_TIMEOUT_MS,
): Promise<PythonWorkerOutcome> {
  return new Promise((resolve) => {
    let settled = false
    let worker: Worker | null = null
    let timer: ReturnType<typeof setTimeout> | undefined
    const finish = (outcome: PythonWorkerOutcome): void => {
      if (settled) return
      settled = true
      if (timer !== undefined) clearTimeout(timer)
      try {
        worker?.terminate()
      } catch {
        /* already terminated */
      }
      resolve(outcome)
    }
    timer = setTimeout(() => {
      finish({ ok: false, error: 'Python analysis timed out after ' + timeoutMs + ' ms (includes interpreter/pandas startup).' })
    }, timeoutMs)
    try {
      worker = new PythonWorker()
      worker.onmessage = (event: MessageEvent) => {
        const data = event.data as { ok?: unknown; resultJson?: unknown; error?: unknown } | null
        if (!data || data.ok !== true) {
          finish({ ok: false, error: String(data?.error ?? 'Unknown Python worker error') })
          return
        }
        try {
          finish({ ok: true, result: JSON.parse(String(data.resultJson ?? 'null')) })
        } catch (error) {
          finish({ ok: false, error: 'Invalid Python result JSON: ' + (error instanceof Error ? error.message : String(error)) })
        }
      }
      worker.onerror = (event: ErrorEvent) => {
        finish({ ok: false, error: event.message || 'Python worker failed to start.' })
      }
      worker.postMessage({
        type: 'run',
        indexURL: new URL('pyodide/', document.baseURI).toString(),
        tables,
        script,
      })
    } catch (error) {
      finish({ ok: false, error: error instanceof Error ? error.message : String(error) })
    }
  })
}
