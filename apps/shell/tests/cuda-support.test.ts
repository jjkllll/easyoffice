import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  cudaVersionAtLeast,
  parseComputeCapability,
  parseCudaDriverVersion,
  parseGpuQuery,
  pickCudaGpuVariant,
} from '../src/main/cuda-support'

describe('CUDA support probing helpers', () => {
  it('parses compute capability strings into SM numbers', () => {
    expect(parseComputeCapability('6.0')).toBe(60)
    expect(parseComputeCapability('6.1')).toBe(61)
    expect(parseComputeCapability('8.6')).toBe(86)
    expect(parseComputeCapability('10.0')).toBe(100)
    expect(parseComputeCapability('N/A')).toBeNull()
  })

  it('parses nvidia-smi query rows with and without compute_cap', () => {
    const withCap = parseGpuQuery(
      '0, NVIDIA GeForce GTX 1060 6GB, 580.196.07, 6.1, 6144\n1, Tesla P100-PCIE-16GB, 580.196.07, 6.0, 16384',
      true,
    )
    expect(withCap).toHaveLength(2)
    expect(withCap[0]).toMatchObject({ index: 0, sm: 61, memoryMiB: 6144 })
    expect(withCap[1]).toMatchObject({ name: 'Tesla P100-PCIE-16GB', sm: 60 })
    const fallback = parseGpuQuery('0, Tesla P100-PCIE-16GB, 580.196.07, 16384', false)
    expect(fallback[0]).toMatchObject({ sm: null, memoryMiB: 16384 })
  })

  it('reads the driver CUDA version and compares versions', () => {
    expect(
      parseCudaDriverVersion('| NVIDIA-SMI 580.196  Driver Version: 580.196  CUDA Version: 13.0 |'),
    ).toBe('13.0')
    expect(cudaVersionAtLeast('13.0', '12.8')).toBe(true)
    expect(cudaVersionAtLeast('12.4', '12.8')).toBe(false)
    expect(cudaVersionAtLeast(null, '12.4')).toBe(false)
  })

  it('selects the variant matching the best GPU architecture and prefers the larger GPU', () => {
    const variants = [
      { label: 'legacy', minSm: 61, maxSm: 61 },
      { label: 'portable', minSm: 70, maxSm: 120 },
    ]
    const p100 = parseGpuQuery('0, Tesla P100-PCIE-16GB, 580.196.07, 6.0, 16384', true)[0]!
    const gtx1060 = parseGpuQuery('1, NVIDIA GeForce GTX 1060 6GB, 580.196.07, 6.1, 6144', true)[0]!
    expect(pickCudaGpuVariant([gtx1060, p100], variants)).toMatchObject({
      gpu: { name: 'NVIDIA GeForce GTX 1060 6GB' },
      variant: { label: 'legacy' },
    })
    const rtx = parseGpuQuery('0, NVIDIA GeForce RTX 3060, 580.196.07, 8.6, 12288', true)[0]!
    expect(pickCudaGpuVariant([rtx], variants)).toMatchObject({
      variant: { label: 'portable' },
    })
  })

  it('only offers the image CUDA package on sm_70+ cards', () => {
    const sd = JSON.parse(
      readFileSync(resolve(import.meta.dirname, '../../../tools/sd-runtime.json'), 'utf8'),
    ) as { platforms: Record<string, { cuda?: { minSm: number; maxSm: number } }> }
    const cuda = sd.platforms['linux-x64']?.cuda
    expect(cuda).toBeDefined()
    expect(cuda!.minSm).toBe(70)
    // Pascal sm_60/sm_61 is outside the image package's sm_70..sm_120 range
    const llama = JSON.parse(
      readFileSync(resolve(import.meta.dirname, '../../../tools/llama-runtime.json'), 'utf8'),
    ) as { platforms: Record<string, { cuda?: Array<{ minSm: number; maxSm: number }> }> }
    const legacy = llama.platforms['linux-x64']?.cuda?.[0]
    expect(legacy).toMatchObject({ minSm: 61, maxSm: 61 })
    const p100Only = parseGpuQuery('0, Tesla P100-PCIE-16GB, 580.196.07, 6.0, 16384', true)
    expect(pickCudaGpuVariant(p100Only, [cuda!, legacy!])).toBeNull()
    const p100 = parseGpuQuery('0, Tesla P100-PCIE-16GB, 580.196.07, 6.0, 16384', true)[0]!
    expect(pickCudaGpuVariant([p100], [cuda!])).toBeNull()
  })

  it('ships CUDA variants for both llama.cpp and sd-server plus shared libraries', () => {
    const root = resolve(import.meta.dirname, '../../..')
    const llama = JSON.parse(readFileSync(resolve(root, 'tools/llama-runtime.json'), 'utf8')) as {
      platforms: Record<string, { cuda?: Array<{ sha256: string }> }>
    }
    expect(llama.platforms['linux-x64']?.cuda?.length).toBeGreaterThanOrEqual(2)
    expect(llama.platforms['win32-x64']?.cuda?.length).toBeGreaterThanOrEqual(2)
    const libs = JSON.parse(readFileSync(resolve(root, 'tools/cuda-runtime.json'), 'utf8')) as {
      platforms: Record<string, { sha256: string; minCuda: string }>
    }
    expect(libs.platforms['linux-x64']?.sha256).toBeTruthy()
    expect(libs.platforms['win32-x64']?.minCuda).toBe('12.4')
  })
})
