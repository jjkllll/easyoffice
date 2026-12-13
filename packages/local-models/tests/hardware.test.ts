import { describe, expect, it } from 'vitest'
import {
  parseLinuxVram,
  parseMacDisplays,
  parseNvidiaSmi,
  parseWindowsVideoControllers,
  probeMachine,
  type ProbeDeps,
} from '../src'

describe('parseNvidiaSmi', () => {
  it('reads one line per GPU in MiB', () => {
    const out = parseNvidiaSmi('NVIDIA GeForce RTX 4060, 8188\nNVIDIA GeForce RTX 3060, 12288')
    expect(out).toHaveLength(2)
    expect(out[0]).toMatchObject({ vendor: 'nvidia', memoryGB: 8 })
    expect(out[1]?.memoryGB).toBe(12)
  })

  it('ignores junk lines', () => {
    expect(parseNvidiaSmi('No devices were found')).toEqual([])
  })
})

describe('parseWindowsVideoControllers', () => {
  it('reads CIM JSON and classifies vendors by name', () => {
    const json = JSON.stringify([
      { Name: 'NVIDIA GeForce GTX 1650', AdapterRAM: 4294967295 },
      { Name: 'AMD Radeon RX 6600', AdapterRAM: 8589934592 },
      { Name: 'Intel(R) UHD Graphics 630', AdapterRAM: 1073741824 },
    ])
    const out = parseWindowsVideoControllers(json)
    expect(out.map((gpu) => gpu.vendor)).toEqual(['nvidia', 'amd', 'intel'])
    // AdapterRAM saturates at 4 GiB: the size is dropped, the name is kept
    expect(out[0]?.memoryGB).toBe(0)
    expect(out[1]?.memoryGB).toBe(8)
    expect(out[2]?.memoryGB).toBe(1)
  })

  it('tolerates a single object and bad JSON', () => {
    expect(
      parseWindowsVideoControllers(JSON.stringify({ Name: 'Intel UHD', AdapterRAM: 0 })),
    ).toHaveLength(1)
    expect(parseWindowsVideoControllers('not json')).toEqual([])
  })
})

describe('parseMacDisplays', () => {
  it('reports unified memory on Apple Silicon', () => {
    const json = JSON.stringify({ SPDisplaysDataType: [{ sppci_model: 'Apple M3 Pro' }] })
    const out = parseMacDisplays(json, 36, true)
    expect(out[0]).toMatchObject({ vendor: 'apple', unified: true })
    expect(out[0]?.memoryGB).toBeCloseTo(23.4, 1)
  })

  it('reads dedicated VRAM on an Intel Mac', () => {
    const json = JSON.stringify({
      SPDisplaysDataType: [{ sppci_model: 'AMD Radeon Pro 5500M', spdisplays_vram: '4 GB' }],
    })
    const out = parseMacDisplays(json, 16, false)
    expect(out[0]).toMatchObject({ vendor: 'amd', memoryGB: 4, unified: false })
  })
})

describe('parseLinuxVram', () => {
  it('converts bytes to GB', () => {
    expect(parseLinuxVram(String(8 * 1024 ** 3))).toBe(8)
    expect(parseLinuxVram('')).toBe(0)
  })
})

describe('probeMachine', () => {
  const deps = (over: Partial<ProbeDeps> = {}): ProbeDeps => ({
    platform: 'win32',
    arch: 'x64',
    cpu: () => [
      { model: 'AMD Ryzen 7', cores: 8 },
      { model: 'AMD Ryzen 7', cores: 8 },
    ],
    totalMemoryGB: () => 31.9,
    run: async () => ({ ok: false, stdout: '' }),
    now: () => 0,
    ...over,
  })

  it('falls back to CPU-only when no probe answers', async () => {
    const machine = await probeMachine(deps())
    expect(machine.gpus).toEqual([])
    expect(machine.memoryGB).toBe(32)
    expect(machine.cpu.logicalCores).toBe(2)
  })

  it('prefers nvidia-smi and keeps the disk free space', async () => {
    const machine = await probeMachine(
      deps({
        run: async (command) =>
          command === 'nvidia-smi'
            ? { ok: true, stdout: 'NVIDIA GeForce RTX 4070, 12288' }
            : { ok: false, stdout: '' },
        diskFreeGB: () => 240.4,
        modelsDir: 'C:/models',
      }),
    )
    expect(machine.gpus[0]?.memoryGB).toBe(12)
    expect(machine.diskFreeGB).toBe(240.4)
  })
})
