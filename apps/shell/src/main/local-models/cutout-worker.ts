/**
 * CPU matting worker.
 *
 * Runs in a utilityProcess, never on the main thread: a 1024×1024 BiRefNet pass
 * takes ~70 s, and doing it in the main process froze every window ("点击抠图就卡住").
 * The native graph, its session cache and the pixel conversion all live here.
 */
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { existsSync, statSync } from 'node:fs'

interface OrtTensor {
  data: Float32Array
}
interface OrtSession {
  inputNames: string[]
  outputNames: string[]
  run(feeds: Record<string, unknown>): Promise<Record<string, OrtTensor>>
}
interface OrtModule {
  InferenceSession: {
    create(path: string, options?: Record<string, unknown>): Promise<OrtSession>
  }
  Tensor: new (type: 'float32', data: Float32Array, dims: number[]) => unknown
}

let ort: OrtModule | null = null
const sessions = new Map<string, Promise<OrtSession>>()

function loadOrt(base: string): OrtModule {
  if (ort) return ort
  const require = createRequire(join(base, 'onnxruntime-node', 'package.json'))
  ort = require('onnxruntime-node') as OrtModule
  return ort
}

function sessionFor(path: string): Promise<OrtSession> {
  const stat = statSync(path)
  const key = `${path}:${stat.size}:${stat.mtimeMs}`
  const existing = sessions.get(key)
  if (existing) return existing
  const created = loadOrt(ortBase)
    .InferenceSession.create(path, {
      executionProviders: ['cpu'],
      // The combination that makes a 1024² graph fit in 8 GB: no arena pools,
      // no memory-pattern planning, no graph folding, one thread.
      graphOptimizationLevel: 'disabled',
      enableCpuMemArena: false,
      enableMemPattern: false,
      intraOpNumThreads: 1,
    })
    .catch((error: unknown) => {
      sessions.delete(key)
      throw error
    })
  sessions.set(key, created)
  return created
}

let ortBase = ''

interface RunMessage {
  type: 'run'
  id: number
  modelPath: string
  side: number
  rgba: Uint8Array
  mean: [number, number, number]
  std: [number, number, number]
  probability: boolean
}

async function run(message: RunMessage): Promise<Uint8Array> {
  const { modelPath, side, rgba, mean, std, probability } = message
  if (!existsSync(modelPath)) throw new Error('模型文件不存在，请先下载')
  if (rgba.length !== side * side * 4) throw new Error('像素尺寸与模型输入不一致')
  const session = await sessionFor(modelPath)
  const module = loadOrt(ortBase)
  const plane = side * side
  const data = new Float32Array(3 * plane)
  for (let i = 0; i < plane; i += 1) {
    const p = i * 4
    data[i] = ((rgba[p] ?? 0) / 255 - mean[0]) / std[0]
    data[plane + i] = ((rgba[p + 1] ?? 0) / 255 - mean[1]) / std[1]
    data[2 * plane + i] = ((rgba[p + 2] ?? 0) / 255 - mean[2]) / std[2]
  }
  const input = new module.Tensor('float32', data, [1, 3, side, side])
  const result = await session.run({ [session.inputNames[0] ?? 'input']: input })
  const output = result[session.outputNames[0] ?? 'output']
  if (!output) throw new Error('模型没有返回遮罩')
  const raw = output.data
  const mask = new Uint8Array(raw.length)
  for (let i = 0; i < raw.length; i += 1) {
    const value = raw[i] ?? 0
    const p = probability ? value : 1 / (1 + Math.exp(-value))
    mask[i] = Math.round(Math.max(0, Math.min(1, p)) * 255)
  }
  return mask
}

const port = process.parentPort
port.on('message', (event) => {
  // Omit the literal 'run' from Partial<RunMessage>: intersecting it with the
  // message union collapses 'init' out of the type and breaks the check below
  const data = event.data as { type?: 'init' | 'run'; base?: string } & Omit<
    Partial<RunMessage>,
    'type'
  >
  if (data.type === 'init') {
    if (typeof data.base === 'string') ortBase = data.base
    port.postMessage({ type: 'ready' })
    return
  }
  if (data.type !== 'run') return
  const message = data as RunMessage
  void run(message)
    .then((mask) => port.postMessage({ type: 'result', id: message.id, mask }))
    .catch((error: unknown) =>
      port.postMessage({
        type: 'error',
        id: message.id,
        message: error instanceof Error ? error.message : String(error),
      }),
    )
})
