export interface ScriptTableData {
  columns: string[]
  rows: Array<Array<string | number | boolean | null>>
}

export interface ScriptWorkerOutcome {
  ok: boolean
  result?: unknown
  error?: string
}

/** Parameters that shadow Worker globals inside the user function. */
export const SCRIPT_PARAMETERS = [
  'tables',
  'fetch',
  'XMLHttpRequest',
  'WebSocket',
  'EventSource',
  'importScripts',
  'indexedDB',
  'caches',
  'self',
  'globalThis',
  'Function',
  'postMessage',
  'close',
  'navigator',
  'location',
] as const

/** Local-only analysis code: a dedicated Web Worker with no DOM/Node module access. */
const WORKER_SOURCE = [
  "(function () {",
  "  'use strict';",
  "  const hostPost = self.postMessage.bind(self);",
  "  // The user function runs in this Worker's realm and can reach the real",
  "  // global through a Function constructor even when its parameters shadow",
  "  // fetch/self/globalThis. Remove the network, storage and script-loading",
  "  // entry points from the global and its prototypes first; the host keeps a",
  "  // private bound postMessage in this closure.",
  "  const blocked = [",
  "    'fetch', 'XMLHttpRequest', 'WebSocket', 'EventSource', 'importScripts',",
  "    'indexedDB', 'caches', 'Worker', 'SharedWorker', 'BroadcastChannel',",
  "    'WebTransport', 'RTCPeerConnection', 'RTCDataChannel', 'navigator',",
  "    'location', 'WebAssembly', 'postMessage',",
  "  ];",
  "  for (const name of blocked) {",
  "    let target = self;",
  "    while (target) {",
  "      let descriptor = null;",
  "      try { descriptor = Object.getOwnPropertyDescriptor(target, name); } catch (ignored) { descriptor = null; }",
  "      if (descriptor) {",
  "        try {",
  "          if (descriptor.configurable) delete target[name];",
  "          else if (descriptor.writable) target[name] = undefined;",
  "          else if ('value' in descriptor) Object.defineProperty(target, name, { value: undefined });",
  "        } catch (ignored) {}",
  "      }",
  "      try { target = Object.getPrototypeOf(target); } catch (ignored) { target = null; }",
  "    }",
  "  }",
  "  self.onmessage = async (event) => {",
  "    const data = event.data || {};",
  "    try {",
  "      const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;",
  "      const body = '\"use strict\";' + String.fromCharCode(10) + String(data.script || '');",
  "      const fn = new AsyncFunction(..." + JSON.stringify(SCRIPT_PARAMETERS) + ", body);",
  "      const args = [data.tables || {}];",
  "      for (let i = 1; i < fn.length; i += 1) args.push(undefined);",
  "      const result = await fn(...args);",
  "      hostPost({ ok: true, result });",
  "    } catch (error) {",
  "      const message = error && error.stack ? error.stack : String(error);",
  "      hostPost({ ok: false, error: String(message).slice(0, 4000) });",
  "    }",
  "  };",
  "})();",
].join('\n')

/**
 * Runs a script inside an isolated worker. The script is the body of an async
 * function that receives `tables` ({ [name]: { columns, rows } }) and returns
 * either { columns, rows }, an array of objects, an array of row arrays or a
 * scalar. The worker has no DOM and no Node require/process/file APIs; the
 * host caps execution time and terminates the worker on timeout.
 */
export function runScriptInWorker(
  tables: Record<string, ScriptTableData>,
  script: string,
  timeoutMs = 10_000,
): Promise<ScriptWorkerOutcome> {
  return new Promise((resolve) => {
    let settled = false
    let worker: Worker | null = null
    let objectUrl = ''
    let timer: ReturnType<typeof setTimeout> | undefined
    const finish = (outcome: ScriptWorkerOutcome): void => {
      if (settled) return
      settled = true
      if (timer !== undefined) clearTimeout(timer)
      try {
        worker?.terminate()
      } catch {
        /* already terminated */
      }
      if (objectUrl) URL.revokeObjectURL(objectUrl)
      resolve(outcome)
    }
    timer = setTimeout(() => {
      finish({ ok: false, error: 'Script timed out after ' + timeoutMs + ' ms.' })
    }, timeoutMs)
    try {
      objectUrl = URL.createObjectURL(new Blob([WORKER_SOURCE], { type: 'text/javascript' }))
      worker = new Worker(objectUrl)
      worker.onmessage = (event: MessageEvent) => {
        const data = event.data as { ok?: unknown; result?: unknown; error?: unknown } | null
        if (data && data.ok === true) finish({ ok: true, result: data.result })
        else finish({ ok: false, error: String(data?.error ?? 'Unknown script error') })
      }
      worker.onerror = (event: ErrorEvent) => {
        finish({ ok: false, error: event.message || 'Script worker failed to start.' })
      }
      worker.postMessage({ tables, script })
    } catch (error) {
      finish({ ok: false, error: error instanceof Error ? error.message : String(error) })
    }
  })
}
