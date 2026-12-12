import { mkdtempSync, mkdirSync, writeFileSync, existsSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { pruneVoiceModelTree, voiceModelExtractRoot } from '../src/voice-model-files'

const dirs: string[] = []

function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), 'easyoffice-voice-model-'))
  dirs.push(dir)
  return dir
}

function file(root: string, rel: string): void {
  const path = join(root, rel)
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, 'x')
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('voice model archive pruning', () => {
  it('keeps the int8 weights and vocabulary, drops fp32 and test audio', () => {
    const dir = scratch()
    file(dir, 'encoder.onnx')
    file(dir, 'encoder.int8.onnx')
    file(dir, 'decoder.int8.onnx')
    file(dir, 'tokens.txt')
    file(dir, 'test_wavs/0.wav')

    pruneVoiceModelTree(dir)

    expect(existsSync(join(dir, 'encoder.int8.onnx'))).toBe(true)
    expect(existsSync(join(dir, 'decoder.int8.onnx'))).toBe(true)
    expect(existsSync(join(dir, 'tokens.txt'))).toBe(true)
    // fp32 twin removed, its int8 partner kept
    expect(existsSync(join(dir, 'encoder.onnx'))).toBe(false)
    // test audio dropped with its folder
    expect(existsSync(join(dir, 'test_wavs'))).toBe(false)
  })

  it('keeps a lone model file that has no int8 twin (punctuation exports)', () => {
    const dir = scratch()
    file(dir, 'model.int8.onnx')
    file(dir, 'preproc.onnx') // nothing to replace it with, so it stays
    pruneVoiceModelTree(dir)
    expect(existsSync(join(dir, 'model.int8.onnx'))).toBe(true)
    expect(existsSync(join(dir, 'preproc.onnx'))).toBe(true)
  })

  it('drops the fp32 copy when the int8 twin carries the same name', () => {
    const dir = scratch()
    file(dir, 'model.onnx')
    file(dir, 'model.int8.onnx')
    pruneVoiceModelTree(dir)
    expect(existsSync(join(dir, 'model.onnx'))).toBe(false)
    expect(existsSync(join(dir, 'model.int8.onnx'))).toBe(true)
  })

  it('survives a directory that is already gone', () => {
    expect(() => pruneVoiceModelTree(join(tmpdir(), 'easyoffice-not-there-xyz'))).not.toThrow()
  })
})

describe('archive root detection', () => {
  it('returns the single nested folder', () => {
    const dir = scratch()
    mkdirSync(join(dir, 'sherpa-onnx-model'))
    file(join(dir, 'sherpa-onnx-model'), 'tokens.txt')
    expect(voiceModelExtractRoot(dir)).toBe(join(dir, 'sherpa-onnx-model'))
  })

  it('uses the extraction folder when files sit at the top', () => {
    const dir = scratch()
    file(dir, 'tokens.txt')
    mkdirSync(join(dir, 'sub'))
    expect(voiceModelExtractRoot(dir)).toBe(dir)
  })
})
