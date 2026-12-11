import { describe, expect, it, vi } from 'vitest'
import { BUILTIN_MACROS, parseMacro } from '../../../packages/macros/src'
import { runImageMacro, runOneOp, validateImageMacro } from '../src/renderer/src/macros/host'
import type { ImageSkillHost } from '../src/renderer/src/ai-skill'

/** Image capability: op dispatch, number coercion, dry run, error mapping. */

function macro() {
  const template = BUILTIN_MACROS.find((entry) => entry.file.startsWith('image/'))!
  const parsed = parseMacro(template.text, template.file)
  if (!parsed.ok) throw new Error(parsed.error)
  return parsed.parsed.macro
}

function host(): ImageSkillHost {
  return {
    describeDocument: () => '',
    adjust: vi.fn(async () => ''),
    autoEnhance: vi.fn(async () => ''),
    filter: vi.fn(async () => ''),
    crop: vi.fn(async () => ''),
    rotate: vi.fn(async () => ''),
    flip: vi.fn(async () => ''),
    resize: vi.fn(async () => ''),
    canvas: vi.fn(async () => ''),
    cutout: vi.fn(async () => ''),
    exportImage: vi.fn(async () => ''),
    undo: vi.fn(async () => ''),
    redo: vi.fn(async () => ''),
    reset: vi.fn(async () => ''),
    info: vi.fn(() => ({})),
  }
}

describe('image.rotate-enhance macro', () => {
  it('validates against the image catalog', () => {
    expect(validateImageMacro(macro())).toEqual([])
  })

  it('runs auto-enhance then a numeric rotation', async () => {
    const photo = host()
    const report = await runImageMacro(macro(), { host: photo }, { inputs: { degrees: '90' } })
    expect(report.ok).toBe(true)
    expect(photo.autoEnhance).toHaveBeenCalledTimes(1)
    expect(photo.rotate).toHaveBeenCalledWith(90)
    expect(report.changed).toBe(2)
  })

  it('touches nothing on a dry run', async () => {
    const photo = host()
    const report = await runImageMacro(
      macro(),
      { host: photo },
      {
        dryRun: true,
        inputs: { degrees: '180' },
      },
    )
    expect(report.ok).toBe(true)
    expect(photo.autoEnhance).not.toHaveBeenCalled()
  })

  it('surfaces host errors', async () => {
    const photo = host()
    photo.rotate = vi.fn(async () => {
      throw new Error('canvas is busy')
    })
    const report = await runImageMacro(macro(), { host: photo }, { inputs: { degrees: '90' } })
    expect(report.ok).toBe(false)
    expect(report.stop?.message).toMatch(/canvas is busy/)
  })

  it('rejects an unknown op', async () => {
    await expect(runOneOp(host(), { op: 'explode' })).rejects.toThrow(/unknown image op/)
  })
})
