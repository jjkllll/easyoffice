import type { GpuInfo, MachineProfile } from './types'

/** Everything the probe needs from the host, so parsing stays testable. */
export interface ProbeDeps {
  platform: string
  arch: string
  cpu(): { model: string; cores: number }[]
  totalMemoryGB(): number
  /** run a command; resolves { ok, stdout } — a missing tool is ok:false, never a throw */
  run(command: string, args: string[]): Promise<{ ok: boolean; stdout: string }>
  diskFreeGB?(path: string): number | undefined
  modelsDir?: string
  now?(): number
}

/**
 * Parse `nvidia-smi --query-gpu=name,memory.total --format=csv,noheader,nounits`.
 * Output is "NVIDIA GeForce RTX 4060, 8188" per GPU (MiB).
 */
export function parseNvidiaSmi(stdout: string): GpuInfo[] {
  const gpus: GpuInfo[] = []
  for (const line of stdout.split('\n')) {
    const [name, memory] = line.split(',').map((part) => part.trim())
    if (!name || !/^\d+$/.test(memory ?? '')) continue
    const mib = Number(memory)
    if (!Number.isFinite(mib) || mib <= 0) continue
    gpus.push({ name, vendor: 'nvidia', memoryGB: round1(mib / 1024), unified: false })
  }
  return gpus
}

/**
 * Parse `Get-CimInstance Win32_VideoController | Select Name,AdapterRAM`.
 * AdapterRAM is a uint32: a card above 4 GiB reports the uint32 maximum, which
 * is reported as "unknown" (0) instead of a wrong 4 GiB.
 */
export function parseWindowsVideoControllers(stdout: string): GpuInfo[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(stdout)
  } catch {
    return []
  }
  const rows = Array.isArray(parsed) ? parsed : [parsed]
  const gpus: GpuInfo[] = []
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue
    const r = row as Record<string, unknown>
    const name = typeof r.Name === 'string' ? r.Name.trim() : ''
    if (!name) continue
    const vendor: GpuInfo['vendor'] = /nvidia/i.test(name)
      ? 'nvidia'
      : /amd|radeon/i.test(name)
        ? 'amd'
        : /intel|arc|iris|uhd/i.test(name)
          ? 'intel'
          : 'unknown'
    const raw = Number(r.AdapterRAM)
    // AdapterRAM is a uint32: a card with more than 4 GiB reports a value at the
    // uint32 ceiling, so that band means "saturated", never a real 4 GiB. A value
    // above the ceiling cannot have come from that field, so it stays meaningful.
    const saturated = raw >= 4_294_963_200 && raw <= 4_294_967_296
    const gib = Number.isFinite(raw) && raw > 0 && !saturated ? raw / 1024 ** 3 : 0
    const memoryGB = round1(gib)
    gpus.push({ name, vendor, memoryGB, unified: false })
  }
  return gpus
}

/**
 * Parse `system_profiler SPDisplaysDataType -json` on macOS. Apple Silicon
 * reports unified memory through the chip entry, so the display rows carry no
 * VRAM of their own.
 */
export function parseMacDisplays(
  stdout: string,
  totalMemoryGB: number,
  appleSilicon: boolean,
): GpuInfo[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(stdout)
  } catch {
    return []
  }
  const rows = (parsed as { SPDisplaysDataType?: unknown })?.SPDisplaysDataType
  const list = Array.isArray(rows) ? rows : []
  const gpus: GpuInfo[] = []
  for (const row of list) {
    if (!row || typeof row !== 'object') continue
    const r = row as Record<string, unknown>
    const name = String(r.sppci_model ?? r._name ?? '').trim()
    if (!name) continue
    if (appleSilicon) {
      gpus.push({ name, vendor: 'apple', memoryGB: round1(totalMemoryGB * 0.65), unified: true })
      continue
    }
    const vram = String(r.spdisplays_vram ?? '')
    const m = /([\d.]+)\s*(MB|GB)/i.exec(vram)
    const mbOrGb = m?.[2]
    const sizeGB = m?.[1] !== undefined && mbOrGb ? Number(m[1]) / (mbOrGb.toUpperCase() === 'MB' ? 1024 : 1) : 0
    gpus.push({
      name,
      vendor: /amd|radeon/i.test(name) ? 'amd' : /intel/i.test(name) ? 'intel' : 'unknown',
      memoryGB: round1(sizeGB),
      unified: false,
    })
  }
  return gpus
}

/** Linux VRAM from sysfs: `/sys/class/drm/card0/device/mem_info_vram_total` bytes as text. */
export function parseLinuxVram(bytes: string | undefined): number {
  const n = Number((bytes ?? '').trim())
  return Number.isFinite(n) && n > 0 ? round1(n / 1024 ** 3) : 0
}

/**
 * Build one machine profile. Every probe is best-effort: a missing driver or a
 * blocked command becomes "unknown" (an empty list / 0), never a failure — the
 * settings page must still render on a machine with no GPU at all.
 */
export async function probeMachine(deps: ProbeDeps): Promise<MachineProfile> {
  const cpus = deps.cpu()
  const logical = cpus.length
  const physical = Math.max(1, Math.round(logical / 2))
  const memoryGB = Math.round(deps.totalMemoryGB())
  const gpus: GpuInfo[] = []
  const isMac = deps.platform === 'darwin'
  const isWin = deps.platform === 'win32'
  const isLinux = deps.platform === 'linux'

  if (isWin) {
    const smi = await deps.run('nvidia-smi', [
      '--query-gpu=name,memory.total',
      '--format=csv,noheader,nounits',
    ])
    if (smi.ok) gpus.push(...parseNvidiaSmi(smi.stdout))
    if (gpus.length === 0) {
      const cim = await deps.run('powershell', [
        '-NoProfile',
        '-Command',
        'Get-CimInstance Win32_VideoController | Select-Object Name,AdapterRAM | ConvertTo-Json -Compress',
      ])
      if (cim.ok) gpus.push(...parseWindowsVideoControllers(cim.stdout))
    }
  } else if (isMac) {
    const profiler = await deps.run('system_profiler', ['SPDisplaysDataType', '-json'])
    if (profiler.ok) {
      gpus.push(...parseMacDisplays(profiler.stdout, memoryGB, deps.arch === 'arm64'))
    }
  } else if (isLinux) {
    const smi = await deps.run('nvidia-smi', [
      '--query-gpu=name,memory.total',
      '--format=csv,noheader,nounits',
    ])
    if (smi.ok) gpus.push(...parseNvidiaSmi(smi.stdout))
  }

  const model = cpus[0]?.model?.trim() || 'Unknown CPU'
  return {
    os: deps.platform,
    arch: deps.arch,
    cpu: { model, physicalCores: physical, logicalCores: logical },
    memoryGB,
    gpus,
    ...(deps.diskFreeGB && deps.modelsDir
      ? (() => {
          const free = deps.diskFreeGB(deps.modelsDir)
          return free === undefined ? {} : { diskFreeGB: round1(free) }
        })()
      : {}),
    probedAt: new Date(deps.now?.() ?? Date.now()).toISOString(),
  }
}

function round1(n: number): number {
  return Math.round(n * 10) / 10
}
