import { describe, expect, it, vi } from 'vitest'
import { createImageSkill, type ImageSkillHost } from '../src/renderer/src/ai-skill'
import { NEUTRAL } from '../src/renderer/src/adjust'

/**
 * The AI tools must land on the same commands the UI runs. The host double
 * records what each tool asked for, so a tool that silently moves a number in
 * the panel (without an op) fails here.
 */
function host(): ImageSkillHost & { calls: Array<[string, ...unknown[]]> } {
  const calls: Array<[string, ...unknown[]]> = []
  const record =
    (name: string, result = 'ok') =>
    async (...args: unknown[]) => {
      calls.push([name, ...args])
      return result
    }
  return {
    calls,
    describeDocument: () => 'doc',
    adjust: record('adjust'),
    autoEnhance: record('autoEnhance'),
    filter: record('filter'),
    crop: record('crop'),
    rotate: record('rotate'),
    flip: record('flip'),
    resize: record('resize'),
    canvas: record('canvas'),
    cutout: record('cutout'),
    exportImage: record('exportImage'),
    undo: record('undo'),
    redo: record('redo'),
    reset: record('reset'),
    info: vi.fn(async () => ({ width: 10, height: 20 })),
    runCommand: record('runCommand'),
    commandIds: () => ['fit', 'panel-mark'],
  }
}

const call = (name: string, input: Record<string, unknown> = {}) => ({ id: '1', name, input })

describe('the image editor agent skill', () => {
  it('exposes the commands the editor implements', () => {
    const skill = createImageSkill(host())
    const names = skill.tools.map((tool) => tool.name)
    expect(names).toEqual([
      'list_commands',
      'run_command',
      'photo_info',
      'photo_adjust',
      'photo_auto_enhance',
      'photo_filter',
      'photo_crop',
      'photo_rotate',
      'photo_flip',
      'photo_resize',
      'photo_canvas',
      'photo_cutout',
      'photo_export',
      'photo_undo',
      'photo_redo',
      'photo_reset',
    ])
    // filter presets are an enum, so the model cannot invent one
    const filter = skill.tools.find((tool) => tool.name === 'photo_filter')
    const schema = filter?.inputSchema as { properties: { preset: { enum: string[] } } }
    expect(schema.properties.preset.enum).toContain('mono')
  })

  it('routes an adjustment to the named slider', async () => {
    const h = host()
    const skill = createImageSkill(h)
    await skill.executeTool(call('photo_adjust', { param: 'brightness', value: 30 }))
    expect(h.calls).toEqual([['adjust', 'brightness', 30]])
  })

  it('refuses a slider that does not exist', async () => {
    const h = host()
    const skill = createImageSkill(h)
    const execution = await skill.executeTool(call('photo_adjust', { param: 'wobble', value: 3 }))
    expect(execution.isError).toBe(true)
    expect(h.calls).toEqual([])
  })

  it('passes crop geometry and canvas options through unchanged', async () => {
    const h = host()
    const skill = createImageSkill(h)
    await skill.executeTool(call('photo_crop', { x: 1, y: 2, width: 30, height: 40 }))
    await skill.executeTool(call('photo_canvas', { width: 80, height: 60, anchor: 'top-left', fill: '#ffffff' }))
    expect(h.calls[0]).toEqual(['crop', { x: 1, y: 2, width: 30, height: 40 }])
    expect(h.calls[1]).toEqual(['canvas', 80, 60, 'top-left', '#ffffff'])
  })

  it('maps an unknown export format to JPEG and treats quality as a percentage', async () => {
    const h = host()
    const skill = createImageSkill(h)
    await skill.executeTool(call('photo_export', { format: 'tiff', quality: 82, maxSide: 1600 }))
    expect(h.calls[0]).toEqual(['exportImage', 'jpeg', 0.82, 1600])
  })

  it('reports the picture instead of mutating it for photo_info', async () => {
    const h = host()
    const skill = createImageSkill(h)
    const execution = await skill.executeTool(call('photo_info'))
    expect(h.calls).toEqual([])
    expect(execution.mutated).toBeUndefined()
    expect(JSON.parse(execution.output)).toEqual({ width: 10, height: 20 })
  })

  it('turns a host failure into an error result the model can read', async () => {
    const h = host()
    h.crop = async () => {
      throw new Error('no document open')
    }
    const skill = createImageSkill(h)
    const execution = await skill.executeTool(call('photo_crop', { x: 0, y: 0, width: 1, height: 1 }))
    expect(execution.isError).toBe(true)
    expect(execution.output).toContain('no document open')
  })

  it('documents the neutral slider set in the prompt', () => {
    const skill = createImageSkill(host())
    expect(skill.systemPrompt).toContain('photo_adjust')
    expect(skill.systemPrompt).toContain('photo_export')
    expect(Object.keys(NEUTRAL)).toContain('brightness')
  })

  it('run_command reaches a ribbon entry and refuses an unknown id', async () => {
    const h = host()
    const skill = createImageSkill(h)
    const ok = await skill.executeTool(call('run_command', { id: 'panel-mark' }))
    expect(h.calls).toEqual([['runCommand', 'panel-mark']])
    expect(ok.isError).toBeFalsy()
    h.calls.length = 0
    const bad = await skill.executeTool(call('run_command', { id: 'nope' }))
    expect(bad.isError).toBe(true)
    expect(h.calls).toEqual([])
  })

  it('list_commands filters what the model sees', async () => {
    const skill = createImageSkill(host())
    const all = await skill.executeTool(call('list_commands'))
    expect(all.output).toContain('panel-mark')
    const none = await skill.executeTool(call('list_commands', { filter: 'zzz' }))
    expect(none.output).toContain('没有匹配')
  })

  it('photo_resize percent scales both axes of the open picture', async () => {
    const h = host()
    const skill = createImageSkill(h)
    const r = await skill.executeTool(call('photo_resize', { percent: 50 }))
    // the double reports 10x20, so half is 5x10
    expect(h.calls).toEqual([['resize', 5, 10]])
    expect(r.mutated).toBe(true)
  })
})
