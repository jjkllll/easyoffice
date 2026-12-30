import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { defaultAiSettings } from '@easyoffice/ai-provider'
import { resolveLocalModel } from '../src/main/voice-engine'

const roots: string[] = []

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function writeVoiceDir(dir: string, complete = true): void {
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'encoder.int8.onnx'), 'encoder')
  if (complete) writeFileSync(join(dir, 'decoder.int8.onnx'), 'decoder')
  writeFileSync(join(dir, 'tokens.txt'), 'tokens')
}

function localSettings() {
  const settings = defaultAiSettings()
  settings.voice = {
    ...settings.voice!,
    engine: 'local',
    local: { ...settings.voice!.local, modelId: 'paraformer-stream-zh-en', threads: 2 },
  }
  return settings
}

describe('bundled voice model fallback', () => {
  it('uses the bundled model when userData has no copy', () => {
    const root = mkdtempSync(join(tmpdir(), 'easyoffice-voice-bundled-'))
    roots.push(root)
    const userRoot = join(root, 'user')
    mkdirSync(userRoot)
    const bundledRoot = join(root, 'bundled')
    const bundledDir = join(bundledRoot, 'paraformer-stream-zh-en')
    writeVoiceDir(bundledDir)
    const handle = resolveLocalModel(localSettings(), userRoot, bundledRoot)
    expect(handle.dir).toBe(bundledDir)
    expect(handle.setup.online?.paraformer?.encoder).toBe(join(bundledDir, 'encoder.int8.onnx'))
  })

  it('prefers a user-installed copy and falls back when that copy is incomplete', () => {
    const root = mkdtempSync(join(tmpdir(), 'easyoffice-voice-override-'))
    roots.push(root)
    const userRoot = join(root, 'user')
    const bundledRoot = join(root, 'bundled')
    const userDir = join(userRoot, 'paraformer-stream-zh-en')
    const bundledDir = join(bundledRoot, 'paraformer-stream-zh-en')
    writeVoiceDir(bundledDir)
    writeVoiceDir(userDir)
    expect(resolveLocalModel(localSettings(), userRoot, bundledRoot).dir).toBe(userDir)

    const brokenUser = join(root, 'user-broken')
    writeVoiceDir(join(brokenUser, 'paraformer-stream-zh-en'), false)
    expect(resolveLocalModel(localSettings(), brokenUser, bundledRoot).dir).toBe(bundledDir)
  })
})
