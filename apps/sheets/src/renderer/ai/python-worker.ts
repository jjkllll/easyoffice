import { loadPyodide, type PyodideInterface } from 'pyodide'

type WorkerScope = {
  onmessage: ((event: MessageEvent) => void) | null
  postMessage: (message: unknown) => void
}
const scope = self as unknown as WorkerScope
const hostPost = scope.postMessage.bind(scope)

let pyodidePromise: Promise<PyodideInterface> | null = null
let globalsHardened = false

/**
 * Python code can reach Worker globals through Pyodide's js module, even
 * though the host only exposes tables/frames/pd. Once the interpreter and
 * pandas are loaded, remove network/storage/script-loading globals from the
 * Worker realm; the host keeps its own bound postMessage above.
 */
function stripNetworkGlobals(): void {
  const blocked = [
    'fetch',
    'XMLHttpRequest',
    'WebSocket',
    'EventSource',
    'importScripts',
    'indexedDB',
    'caches',
    'Worker',
    'SharedWorker',
    'BroadcastChannel',
    'WebTransport',
    'RTCPeerConnection',
    'RTCDataChannel',
    'navigator',
    'location',
    'postMessage',
  ]
  for (const name of blocked) {
    let target: object | null = self as unknown as object
    while (target) {
      let descriptor: PropertyDescriptor | undefined
      try {
        descriptor = Object.getOwnPropertyDescriptor(target, name)
      } catch {
        descriptor = undefined
      }
      if (descriptor) {
        try {
          if (descriptor.configurable) {
            delete (target as unknown as Record<string, unknown>)[name]
          } else if (descriptor.writable) {
            ;(target as unknown as Record<string, unknown>)[name] = undefined
          } else if ('value' in descriptor) {
            Object.defineProperty(target, name, { value: undefined })
          }
        } catch {
          /* a non-configurable host property stays; CSP still limits egress */
        }
      }
      try {
        target = Object.getPrototypeOf(target) as object | null
      } catch {
        target = null
      }
    }
  }
}

async function getPyodide(indexURL: string): Promise<PyodideInterface> {
  if (!pyodidePromise) {
    pyodidePromise = (async () => {
      const py = await loadPyodide({ indexURL })
      await py.loadPackage(['pandas'])
      if (!globalsHardened) {
        globalsHardened = true
        stripNetworkGlobals()
      }
      return py
    })().catch((error) => {
      pyodidePromise = null
      throw error
    })
  }
  return pyodidePromise
}

function buildPython(script: string): string {
  const indented = script
    .split(/\r?\n/)
    .map((line) => '    ' + line)
    .join('\n')
  return [
    'import json, math',
    'import pandas as pd',
    'def __eo_clean(value):',
    '    if isinstance(value, dict):',
    '        return {str(k): __eo_clean(v) for k, v in value.items()}',
    '    if isinstance(value, (list, tuple)):',
    '        return [__eo_clean(v) for v in value]',
    '    if hasattr(value, "item"):',
    '        try:',
    '            value = value.item()',
    '        except Exception:',
    '            pass',
    '    if isinstance(value, float) and (math.isnan(value) or math.isinf(value)):',
    '        return None',
    '    if value is None or isinstance(value, (str, int, float, bool)):',
    '        return value',
    '    if hasattr(value, "isoformat"):',
    '        return value.isoformat()',
    '    return str(value)',
    'def __eo_frame(value):',
    '    return {"columns": [str(c) for c in list(value.columns)], "rows": [[__eo_clean(x) for x in row] for row in value.values.tolist()]}',
    'TABLES = json.loads(__eo_tables_json)',
    'FRAMES = {name: pd.DataFrame(value["rows"], columns=value["columns"]) for name, value in TABLES.items()}',
    'tables = TABLES',
    'frames = FRAMES',
    'def __eo_run():',
    indented,
    '__eo_result = __eo_run()',
    'if hasattr(__eo_result, "columns") and hasattr(__eo_result, "values"):',
    '    __eo_result = __eo_frame(__eo_result)',
    '__eo_result = __eo_clean(__eo_result)',
    'if isinstance(__eo_result, dict) and isinstance(__eo_result.get("rows"), list) and len(__eo_result["rows"]) > 1000:',
    '    __eo_result["rows"] = __eo_result["rows"][:1000]',
    '__eo_result_json = json.dumps(__eo_result, ensure_ascii=False)',
  ].join('\n')
}

scope.onmessage = async (event: MessageEvent) => {
  const data = event.data as { type?: string; indexURL?: string; tables?: unknown; script?: string } | null
  if (!data || data.type !== 'run') return
  try {
    const py = await getPyodide(String(data.indexURL ?? ''))
    py.globals.set('__eo_tables_json', JSON.stringify(data.tables ?? {}))
    await py.runPythonAsync(buildPython(String(data.script ?? '')))
    const json = py.globals.get('__eo_result_json')
    hostPost({ ok: true, resultJson: String(json ?? 'null') })
  } catch (error) {
    const message = error && typeof error === 'object' && 'stack' in error ? String((error as { stack?: unknown }).stack) : String(error)
    hostPost({ ok: false, error: message.slice(0, 4000) })
  }
}

export {}
