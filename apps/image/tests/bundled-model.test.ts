import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { bundledMattingModelPath } from '../src/main/bundled-model'

const roots: string[] = []

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

describe('bundled matting model path', () => {
  it('finds resources/models/matting/u2netp.onnx in a packaged build', () => {
    const root = mkdtempSync(join(tmpdir(), 'easyoffice-matting-bundled-'))
    roots.push(root)
    const resources = join(root, 'resources')
    const expected = join(resources, 'models', 'matting', 'u2netp.onnx')
    mkdirSync(join(resources, 'models', 'matting'), { recursive: true })
    writeFileSync(expected, 'weight')
    expect(bundledMattingModelPath('u2netp', resources, join(root, 'app'))).toBe(expected)
  })

  it('finds the staged dev copy under the shell app build directory', () => {
    const root = mkdtempSync(join(tmpdir(), 'easyoffice-matting-dev-'))
    roots.push(root)
    const appPath = join(root, 'apps', 'shell')
    const expected = join(appPath, 'build', 'models', 'matting', 'u2netp.onnx')
    mkdirSync(join(appPath, 'build', 'models', 'matting'), { recursive: true })
    writeFileSync(expected, 'weight')
    expect(bundledMattingModelPath('u2netp', undefined, appPath)).toBe(expected)
  })

  it('returns null when no bundled weight exists', () => {
    const root = mkdtempSync(join(tmpdir(), 'easyoffice-matting-missing-'))
    roots.push(root)
    expect(bundledMattingModelPath('u2netp', join(root, 'resources'), join(root, 'app'))).toBeNull()
  })
})
