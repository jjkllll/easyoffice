import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { runInNewContext } from 'node:vm'
import { describe, expect, it } from 'vitest'
import { DEFAULT_VOICE_MODEL_ID } from '@easyoffice/ai-provider'

const require = createRequire(import.meta.url)
const shellRoot = resolve(import.meta.dirname, '..')
const repoRoot = resolve(shellRoot, '../..')
const manifest = JSON.parse(
  readFileSync(resolve(repoRoot, 'tools/bundled-models.json'), 'utf8'),
) as {
  matting: { id: string; target: string; bytes: number; sha256: string; urls?: string[] }
  voice: {
    id: string
    targetDir: string
    files: Array<{ name: string; bytes: number; sha256: string; urls?: string[] }>
  }
}

const configModule = { exports: {} as ReturnType<typeof require> }
runInNewContext(readFileSync(resolve(shellRoot, 'electron-builder.cjs'), 'utf8'), {
  module: configModule,
  __dirname: shellRoot,
  process: { platform: 'linux', arch: 'x64', env: {} },
  require: (id: string) => require(id),
})
const config = configModule.exports

describe('bundled models contract', () => {
  it('pins exactly the default matting and speech models with verified hashes', () => {
    expect(manifest.matting.id).toBe('u2netp')
    expect(manifest.matting.sha256).toMatch(/^[0-9a-f]{64}$/)
    expect(manifest.matting.bytes).toBeGreaterThan(0)
    expect(manifest.voice.id).toBe(DEFAULT_VOICE_MODEL_ID)
    expect(manifest.voice.files.map((file) => file.name).sort()).toEqual([
      'decoder.int8.onnx',
      'encoder.int8.onnx',
      'tokens.txt',
    ])
    for (const file of manifest.voice.files) {
      expect(file.sha256).toMatch(/^[0-9a-f]{64}$/)
      expect(file.bytes).toBeGreaterThan(0)
    }
    for (const file of [{ urls: manifest.matting.urls ?? [] }, ...manifest.voice.files]) {
      expect(file.urls?.length).toBeGreaterThan(0)
      for (const url of file.urls ?? []) expect(url).toMatch(/^https:\/\//)
    }
  })

  it('ships both model folders as extraResources on every installer', () => {
    const resources = config.extraResources as Array<{ from: string; to: string }>
    expect(resources).toContainEqual({ from: 'build/models/matting', to: 'models/matting' })
    expect(resources).toContainEqual({ from: 'build/models/voice', to: 'models/voice' })
  })

  it('keeps the beforePack model assertion wired up', () => {
    const source = readFileSync(resolve(shellRoot, 'electron-builder.cjs'), 'utf8')
    expect(source).toContain('assertBundledModels()')
    expect(source).toContain('tools/bundled-models.json')
    expect(existsSync(resolve(repoRoot, 'docs/bundled-models-design.md'))).toBe(true)
  })
})
