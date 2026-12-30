import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const hoisted = vi.hoisted(() => ({ userData: '' }))

vi.mock('electron', () => ({
  app: {
    getPath: () => hoisted.userData,
    getVersion: () => '0.3.19',
    isPackaged: false,
  },
}))

vi.mock('../src/main/local-models/download', () => ({
  imageModelsRoot: () => join(hoisted.userData, 'models', 'image'),
}))

vi.mock('../src/main/local-models/cloud-catalog', () => ({
  cachedCloudImageModels: () => null,
}))

describe('local image text decoder models', () => {
  beforeEach(() => {
    hoisted.userData = mkdtempSync(join(tmpdir(), 'eo-image-text-decoder-'))
    mkdirSync(join(hoisted.userData, 'models', 'image'), { recursive: true })
  })

  afterEach(() => {
    rmSync(hoisted.userData, { recursive: true, force: true })
  })

  it('lists built-in decoders and allows importing/removing a standalone local decoder', async () => {
    const {
      imageTextDecoderFile,
      imageTextDecoderInstalled,
      imageTextDecoderModels,
      importImageTextDecoder,
      removeImageTextDecoder,
    } = await import('../src/main/local-image/text-decoders')
    const initial = imageTextDecoderModels()
    expect(initial.map((item) => item.id)).toContain('qwen3vl-8b-q4')
    expect(initial.map((item) => item.id)).toContain('qwen3vl-4b-q4')
    expect(initial.every((item) => item.installed === false && !item.imported)).toBe(true)

    const source = join(hoisted.userData, 'uncensored-qwen4b.gguf')
    writeFileSync(source, 'local-text-decoder-bytes')
    const after = await importImageTextDecoder(source)
    const imported = after.find((item) => item.imported === true)
    expect(imported).toMatchObject({
      label: '本地 · uncensored-qwen4b.gguf',
      fileName: 'uncensored-qwen4b.gguf',
      installed: true,
    })
    expect(imported?.id).toContain('local-uncensored-qwen4b')
    const file = imported ? imageTextDecoderFile(imported.id) : null
    expect(file).toBeTruthy()
    expect(existsSync(file!)).toBe(true)
    expect(imageTextDecoderInstalled(imported!.id)).toBe(true)

    removeImageTextDecoder(imported!.id)
    expect(imageTextDecoderModels().some((item) => item.id === imported!.id)).toBe(false)
    expect(existsSync(file!)).toBe(false)

    await expect(importImageTextDecoder(source + '.txt')).rejects.toThrow()
  })

  it('replaces the model text encoder argument with a selected standalone decoder', async () => {
    const { imageModelArgs } = await import('../src/main/local-image/models')
    const custom = join(hoisted.userData, 'custom-encoder.gguf')
    const args = imageModelArgs('qwen-image-2.1-q4', custom)
    const index = args.indexOf('--llm')
    expect(index).toBeGreaterThanOrEqual(0)
    expect(args[index + 1]).toBe(custom)
    // The model's vae stays intact while the llm path is replaced.
    expect(args).toContain('--vae')
  })
})
