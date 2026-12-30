import { describe, expect, it } from 'vitest'
import { analyzeSkillCompatibility, formatSkillCompatibility } from '../src'

describe('skill compatibility analysis', () => {
  it('recognizes available, aliased and unavailable tool references', () => {
    const skill = [
      '# Video skill',
      'Call `comfy_generate_video`, `canvas_get_node` and `ask_user_question`.',
      'Track progress with todo_write and shell out with bash only if needed.',
      'Then call extract_frame.',
    ].join('\n')
    const out = analyzeSkillCompatibility(skill)
    expect(out.availableTools).toContain('ask_user_question')
    expect(out.mappedTools).toContainEqual({ from: 'todo_write', to: 'update_plan' })
    expect(out.missingTools).toContain('comfy_generate_video')
    expect(out.missingTools).toContain('canvas_get_node')
    expect(out.missingTools).toContain('extract_frame')
    expect(out.missingTools).toContain('bash')
    const note = formatSkillCompatibility(out)
    expect(note).toContain('not available in EasyOffice')
    expect(note).toContain('comfy_generate_video')
    expect(note).toContain('todo_write → update_plan')
  })

  it('maps optional tools when the host enables them and respects MCP tools', () => {
    const skill = 'Use bash and `mcp__web__search` and document_convert.'
    const enabled = analyzeSkillCompatibility(skill, { availableTools: ['run_local_command', 'mcp__web__search'] })
    expect(enabled.mappedTools).toEqual([
      { from: 'bash', to: 'run_local_command' },
      { from: 'document_convert', to: 'run_easyoffice' },
    ])
    expect(enabled.availableTools).toContain('mcp__web__search')
    expect(enabled.missingTools).toEqual([])
  })

  it('stays quiet when no tool names are referenced', () => {
    const out = analyzeSkillCompatibility('Write a concise weekly summary with three bullet points.')
    expect(out.referencedTools).toEqual([])
    expect(formatSkillCompatibility(out)).toBe('')
  })
})