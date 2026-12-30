/**
 * CPU matting, supervised.
 *
 * The graph itself runs in a utilityProcess (cutout-worker.ts): a 1024×1024 pass
 * takes about a minute, and running it on the main thread froze every window.
 * This side only spawns the worker, forwards requests and settles them.
 */
import { cpSync, existsSync, mkdirSync, readdirSync } from 'node:fs'
import { join, sep } from 'node:path'
import { app, utilityProcess, type UtilityProcess } from 'electron'
import { nativeRuntimeEnv, windowsRuntimeDllDirs } from '../native-env'

interface Pending {
  resolve: (mask: Uint8Array) => void
  reject: (error: Error) => void
  timer: NodeJS.Timeout
}

let worker: UtilityProcess | null = null
let nextId = 1
const pending = new Map<number, Pending>()

/**
 * Where the native runtime lives. Decoupled from the project: the running copy is
 * under <userData>/ort/node_modules, provisioned once from the app's own copy (or
 * node_modules in dev). Deleting it there only means it is copied again — no
 * rebuild, and nothing inside the project tree is required at runtime.
 */
function runtimeBase(): string {
  const target = join(app.getPath('userData'), 'ort', 'node_modules')
  if (existsSync(join(target, 'onnxruntime-node', 'package.json'))) {
    ensureOrtRuntimeDlls(target)
    return target
  }
  const sources = app.isPackaged
    ? [join(process.resourcesPath, 'onnx', 'node_modules')]
    : [join(app.getAppPath(), '..', '..', 'node_modules')]
  for (const source of sources) {
    if (!existsSync(join(source, 'onnxruntime-node', 'package.json'))) continue
    try {
      mkdirSync(join(target, 'onnxruntime-node'), { recursive: true })
      mkdirSync(join(target, 'onnxruntime-common'), { recursive: true })
      cpSync(join(source, 'onnxruntime-node'), join(target, 'onnxruntime-node'), {
        recursive: true,
      })
      cpSync(join(source, 'onnxruntime-common'), join(target, 'onnxruntime-common'), {
        recursive: true,
      })
      ensureOrtRuntimeDlls(target)
      return target
    } catch {
      // a read-only profile falls back to the app copy directly
      return source
    }
  }
  return target
}

/** Copy the bundled Windows VC runtime DLLs beside onnxruntime for existing userData copies. */
function ensureOrtRuntimeDlls(target: string): void {
  if (process.platform !== 'win32') return
  const source = windowsRuntimeDllDirs()[0]
  if (!source) return
  const bin = join(target, 'onnxruntime-node', 'bin', 'napi-v6', 'win32', process.arch)
  try {
    mkdirSync(bin, { recursive: true })
    for (const name of readdirSync(source)) {
      if (!/\.dll$/i.test(name)) continue
      cpSync(join(source, name), join(bin, name), { force: true })
    }
  } catch {
    // the native child still inherits the win-runtime PATH; do not fail inference setup
  }
}

/** The worker script: inside the asar, or its unpacked twin when builder splits it. */
function workerPath(): string {
  const packed = join(__dirname, 'cutout-worker.js')
  if (existsSync(packed)) return packed
  const unpacked = packed.replace(`${sep}app.asar${sep}`, `${sep}app.asar.unpacked${sep}`)
  return existsSync(unpacked) ? unpacked : packed
}

function ensureWorker(): UtilityProcess {
  if (worker) return worker
  const child = utilityProcess.fork(workerPath(), [], {
    serviceName: 'easyoffice-cutout',
    stdio: 'inherit',
    env: nativeRuntimeEnv(),
  })
  child.on('message', (data: unknown) => {
    const message = data as { type?: string; id?: number; mask?: Uint8Array; message?: string }
    if (message.type !== 'result' && message.type !== 'error') return
    const id = message.id ?? 0
    const entry = pending.get(id)
    if (!entry) return
    pending.delete(id)
    clearTimeout(entry.timer)
    if (message.type === 'result' && message.mask) entry.resolve(new Uint8Array(message.mask))
    else entry.reject(new Error(message.message ?? 'CPU 推理失败'))
  })
  child.on('exit', () => {
    worker = null
    for (const [, entry] of pending) {
      clearTimeout(entry.timer)
      entry.reject(new Error('推理进程已退出，请重试'))
    }
    pending.clear()
  })
  child.postMessage({ type: 'init', base: runtimeBase() })
  worker = child
  return child
}

export interface MattingRun {
  modelPath: string
  side: number
  rgba: Uint8Array
  mean: readonly [number, number, number]
  std: readonly [number, number, number]
  probability: boolean
}

/** Run one pass; rejects after ten minutes so a hung graph cannot hang the app. */
export function runMattingCpu(request: MattingRun): Promise<Uint8Array> {
  const child = ensureWorker()
  const id = nextId++
  return new Promise<Uint8Array>((resolve, reject) => {
    const timer = setTimeout(
      () => {
        pending.delete(id)
        // the worker may still be mid-run: recycle it rather than leak the memory
        stopMattingCpu()
        reject(new Error('CPU 推理超过 10 分钟，已取消。建议改用更小的模型。'))
      },
      10 * 60 * 1000,
    )
    pending.set(id, { resolve, reject, timer })
    child.postMessage({ type: 'run', id, ...request })
  })
}

/** Recycle the worker: a cancelled request must not keep its memory. */
export function stopMattingCpu(): void {
  const child = worker
  worker = null
  if (child) child.kill()
  for (const [, entry] of pending) {
    clearTimeout(entry.timer)
    entry.reject(new Error('已取消'))
  }
  pending.clear()
}
