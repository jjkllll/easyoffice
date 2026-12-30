/**
 * Detect NVIDIA CUDA capability from the driver's nvidia-smi. Used only to
 * decide whether the optional CUDA runtime packages are offered; it never
 * affects the Vulkan/CPU defaults. Results are cached briefly because the
 * settings page asks on every status refresh.
 */
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)
const CACHE_MS = 30_000

export interface CudaGpu {
  index: number
  name: string
  driverVersion: string | null
  /** compute capability as an integer: 6.0 -> 60, 8.6 -> 86, 10.0 -> 100 */
  sm: number | null
  memoryMiB: number | null
}

export interface CudaSupportInfo {
  /** true when nvidia-smi answered with at least one NVIDIA GPU */
  supported: boolean
  /** highest CUDA version the installed driver supports, e.g. "13.0" */
  driverCudaVersion: string | null
  gpus: CudaGpu[]
}

export interface CudaArchRange {
  minSm?: number
  maxSm?: number
}

let cached: { at: number; info: CudaSupportInfo } | null = null

export function resetCudaSupportCache(): void {
  cached = null
}

export function parseComputeCapability(value: string): number | null {
  const match = /^(\d+)\.(\d+)$/.exec(value.trim())
  if (!match) return null
  const sm = Number(match[1]) * 10 + Number(match[2])
  return Number.isFinite(sm) ? sm : null
}

export function parseCudaDriverVersion(text: string): string | null {
  const match = /CUDA Version:\s*(\d+(?:\.\d+)?)/i.exec(text)
  return match ? match[1]! : null
}

export function cudaVersionAtLeast(actual: string | null, required: string): boolean {
  if (!actual) return false
  const parse = (value: string): [number, number] => {
    const [major, minor = '0'] = value.split('.')
    return [Number(major), Number(minor)]
  }
  const [actualMajor, actualMinor] = parse(actual)
  const [reqMajor, reqMinor] = parse(required)
  if (![actualMajor, actualMinor, reqMajor, reqMinor].every(Number.isFinite)) return false
  return actualMajor > reqMajor || (actualMajor === reqMajor && actualMinor >= reqMinor)
}

/** Parse `--query-gpu=... --format=csv,noheader,nounits` rows. */
export function parseGpuQuery(text: string, hasComputeCap: boolean): CudaGpu[] {
  const gpus: CudaGpu[] = []
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed) continue
    const cols = trimmed.split(',').map((part) => part.trim())
    if (cols.length < (hasComputeCap ? 5 : 4)) continue
    const index = Number(cols[0])
    const name = cols[1] ?? ''
    if (!Number.isFinite(index) || !name) continue
    const driverVersion = cols[2] ?? ''
    const sm = hasComputeCap ? parseComputeCapability(cols[3] ?? '') : null
    const memoryRaw = hasComputeCap ? cols[4] : cols[3]
    const memory = Number(memoryRaw)
    gpus.push({
      index,
      name,
      driverVersion: driverVersion || null,
      sm,
      memoryMiB: Number.isFinite(memory) ? memory : null,
    })
  }
  return gpus
}

/**
 * Pick the best GPU among those whose compute capability a runtime variant
 * supports. Memory comes first because model weights must fit; a faster
 * compute capability breaks ties.
 */
export function pickCudaGpuVariant<T extends CudaArchRange>(
  gpus: readonly CudaGpu[],
  variants: readonly T[],
): { gpu: CudaGpu; variant: T } | null {
  const matches: Array<{ gpu: CudaGpu; variant: T }> = []
  for (const variant of variants) {
    const min = variant.minSm ?? 0
    const max = variant.maxSm ?? 999
    for (const gpu of gpus) {
      if (gpu.sm === null || gpu.sm < min || gpu.sm > max) continue
      matches.push({ gpu, variant })
    }
  }
  if (matches.length === 0) return null
  matches.sort(
    (a, b) => (b.gpu.memoryMiB ?? 0) - (a.gpu.memoryMiB ?? 0) || (b.gpu.sm ?? 0) - (a.gpu.sm ?? 0),
  )
  return matches[0]!
}

function smiExecutables(): string[] {
  const candidates = ['nvidia-smi']
  if (process.platform === 'win32') {
    const systemRoot = process.env.SystemRoot || process.env.WINDIR || 'C:\\Windows'
    const programFiles = process.env.ProgramFiles || 'C:\\Program Files'
    const programW6432 = process.env.ProgramW6432 || programFiles
    candidates.push(
      join(systemRoot, 'System32', 'nvidia-smi.exe'),
      join(programFiles, 'NVIDIA Corporation', 'NVSMI', 'nvidia-smi.exe'),
      join(programW6432, 'NVIDIA Corporation', 'NVSMI', 'nvidia-smi.exe'),
    )
  } else {
    candidates.push(
      '/usr/bin/nvidia-smi',
      '/usr/local/nvidia/bin/nvidia-smi',
      '/usr/lib/wsl/lib/nvidia-smi',
    )
  }
  return [...new Set(candidates)].filter((exe) =>
    !exe.includes('/') && !exe.includes('\\') ? true : existsSync(exe),
  )
}

async function runSmi(exe: string, args: string[]): Promise<string> {
  const result = await execFileAsync(exe, args, {
    timeout: 5_000,
    windowsHide: true,
    maxBuffer: 1024 * 1024,
  })
  return result.stdout
}

async function probeOnce(): Promise<CudaSupportInfo> {
  for (const exe of smiExecutables()) {
    let gpus: CudaGpu[]
    try {
      const out = await runSmi(exe, [
        '--query-gpu=index,name,driver_version,compute_cap,memory.total',
        '--format=csv,noheader,nounits',
      ])
      gpus = parseGpuQuery(out, true)
    } catch {
      // older drivers have no compute_cap field: retry without it
      try {
        const out = await runSmi(exe, [
          '--query-gpu=index,name,driver_version,memory.total',
          '--format=csv,noheader,nounits',
        ])
        gpus = parseGpuQuery(out, false)
      } catch {
        continue
      }
    }
    if (gpus.length === 0) continue
    let driverCudaVersion: string | null
    try {
      driverCudaVersion = parseCudaDriverVersion(await runSmi(exe, []))
    } catch {
      driverCudaVersion = null
    }
    return { supported: true, driverCudaVersion, gpus }
  }
  return { supported: false, driverCudaVersion: null, gpus: [] }
}

export async function cudaSupport(force = false): Promise<CudaSupportInfo> {
  if (!force && cached && Date.now() - cached.at < CACHE_MS) return cached.info
  const info = await probeOnce()
  cached = { at: Date.now(), info }
  return info
}
